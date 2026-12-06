---
title: "Wasm phase 0: thirteen benchmarks, four engines, and what wazero's amd64 code pays for"
aliases:
  - CTK-006 phase 0
  - Wasm benchmark baselines
  - wazero amd64 code analysis
tags: [project, compilers, webassembly, benchmarking, wazero]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-006/wasm
tickets: [CTK-006]
code_revisions: [ff227e2, d5c8c45, 6568baf, d490214, daac4b5]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# Wasm phase 0: thirteen benchmarks, four engines, and what wazero's amd64 code pays for

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`, x86-64 first, and measures it by
the speed of the code it produces. The user put it this way: "i don't care about compile time so much at first but
about the speed of the result". A claim about speed needs a baseline before it needs a compiler. Phase 0 built that
baseline:

- thirteen benchmarks written in freestanding C;
- a build that turns each benchmark into a native shared object and a WebAssembly module;
- harnesses that time the same entry point under four engines and check that all of them compute the same result;
- one command that runs everything and writes a results file.

The same phase answered a question the design had left open: does wazero, the competitor, check every memory access
explicitly, or does it use a guard region as our design does? The answer decides how much of any speed difference comes
from code generation and how much from the memory design.

Phase 1, the front end, ran in parallel and is described in
[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|the phase 1 report]].
This report proceeds in four steps:

- Section 1 defines what is measured.
- Sections 2 and 3 cover the benchmarks and the harnesses.
- Sections 4 and 5 give the results and how far they can be trusted.
- Sections 6 and 7 analyse wazero's generated code and what it means for our compiler.

> [!summary]
> - **wazero's optimizing compiler runs the benchmarks 2.21 times slower than clang `-O2`** (geometric mean over thirteen benchmarks), and 1.97 times slower than clang with vectorization off. It reaches native speed on `xorshift64`, a loop that lives in registers, and is 10.9 times slower on `jacobi2d`, a loop of five loads and a store per point.
> - **wazero checks every memory access explicitly.** It has no guard region and installs no signal handler, because linear memory is a Go slice. A check is skipped only for a repeated access through the same SSA value in straight-line code, and nothing is hoisted out of loops. In jacobi2d's inner loop, 25 of the roughly 67 instructions executed per point are bounds-check code.
> - **The rest of the gap comes from a minimal optimizer and register allocator.** wazero reloads the memory base and length at every loop header, passes two context pointers that get spilled, checks the stack in every prologue, rematerializes constants in loops, and does no loop-invariant code motion, value numbering, constant folding or strength reduction.
> - **The suite is reproducible at the level of geometric means, not of single ratios.** On a shared machine with the `powersave` governor, the spread of nine calls reached 40 % of the median for some engines. Two full runs agree on the geometric means within about 3 %, and an independent rerun matched all checksums.

## 1. What is measured

The quantity is the time of one call of an exported function, `bench_run(n)`, after the module has been compiled,
instantiated and warmed up by one untimed call. Compilation and instantiation are recorded separately and excluded. This
is the time a program spends running, which is what the user asked to optimize. Each engine makes nine timed calls, and
the result is their median.

Four engines run every benchmark:

| Engine | What runs | Why it is in the table |
|---|---|---|
| `native` | the C source, compiled by clang 18 `-O2` for x86-64, as a shared object | the upper bound |
| `native-novec` | the same, with `-fno-vectorize -fno-slp-vectorize` | the fairer upper bound: the Wasm modules contain no SIMD instructions, so a compiler from Wasm cannot vectorize, and the scalar build shows what scalar code can reach |
| `wazero-compiler` | the `.wasm` module, on wazero v1.9.0's optimizing compiler ("wazevo", its default in compiler mode) | the competitor |
| `wazero-interpreter` | the `.wasm` module, on wazero's interpreter, at a smaller `n` | a sanity reference, scaled to the full `n` |

The machine is an 11th-generation Intel Core i7-1165G7 (4 cores, 8 threads, AVX2 and AVX-512), with Ubuntu 24.04, kernel
6.8.0, the `intel_pstate` driver and the `powersave` governor with `balance_performance`, and turbo enabled. The results
file records all of these, with the load average at the start and at the end of the run and every tool's version, so a
later run can tell whether it is comparable.

## 2. The benchmarks

Each benchmark is one C file that includes `bench.h` and exports `bench_run`. The set is chosen so that every property
that decides a Wasm compiler's speed is exercised by at least one benchmark:

| Benchmark | What it exercises |
|---|---|
| `fib` | calls and returns: doubly recursive Fibonacci |
| `sieve` | byte stores over 8 MiB, beyond L2 |
| `matmul` | f64 multiply and add, streaming rows (256×256, i-k-j order) |
| `nbody` | register-heavy straight-line f64 code with `sqrt` and division |
| `mandelbrot` | latency-bound f64 chains with a data-dependent exit |
| `fannkuch` | short loops over 9-element arrays, variable indices, many branches |
| `sha256` | 32-bit rotates, shifts and big-endian loads |
| `chacha20` | sixteen words of state in registers: register allocation under pressure |
| `crc32` | a table lookup in a serial dependency chain through memory |
| `quicksort` | unpredictable branches and swaps over 256 Ki integers |
| `xorshift64` | 64-bit shifts, xors and multiplies in a serial chain |
| `jacobi2d` | a 5-point f64 stencil over two 512×512 grids |
| `binary_trees` | bump allocation in a static arena, then pointer chasing |

The rules for the sources follow from the requirement that the same C code be compiled three ways and compute the same
result each time.

- **No libc.** A Wasm module built with `clang --target=wasm32 -nostdlib` has no C library. The native build therefore
  also uses `-nostdlib -Wl,-z,defs`: any call to a library function that is not defined in the benchmark fails at link
  time instead of reaching glibc. `bench.h` provides hidden definitions of `memcpy`, `memmove` and `memset`.
- **No allocator.** `binary_trees` allocates from a bump allocator in a static arena. That makes allocation part of the
  measured code in every engine, not a call into different runtime libraries.
- **A checksum.** `bench_run` returns a 32-bit value, or a 64-bit one for `xorshift64`, that depends on all of the work.
  The runner requires the checksums of all engines to agree.
- **Self-tests.** A `-DBENCH_SELFTEST` build checks each algorithm against a known answer. Examples are the RFC 8439
  ChaCha20 test vector, CRC-32's check value, fannkuch's results for sizes 7, 9 and 10, and nbody's energy before and
  after 1,000 steps.

`xorshift64` is the shortest source and shows the form:

```c
/* xorshift64: i64 shifts, xors, multiply and add in a serial chain. Vigna's xorshift64* generator ... */
#include "bench.h"
BENCH_EXPORT uint64_t bench_run(uint32_t n) {
  uint64_t x = 0x9E3779B97F4A7C15ull ^ n, acc = 0;
  for (uint32_t i = 0; i < n; i++) {
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    acc += x * 0x2545F4914F6CDD1Dull;
    acc ^= acc >> 29;
  }
  return acc;
}
```

Three details of the C-to-three-targets discipline came up during the phase. Each is easy to get wrong.

1. **The compiler introduces library calls.** The fannkuch self-test failed to link with
   `undefined reference to 'memmove'`. clang had recognized the loop `perm1[i] = perm1[i + 1]` as a `memmove` once the
   size was variable. The hidden `memmove` in `bench.h` fixed it, and `objdump` confirmed that its loops did not compile
   into a call to itself.
2. **Unused helpers were in every module.** `bench.h` first marked its `mem*` functions `used`, which the Wasm linker
   honours, so every module carried them. The second baseline drops them. This does not change call times, but it
   makes the modules the size of their benchmark.
3. **Native and Wasm do not touch identical memory.** In `binary_trees` a node holds two pointers, which are 8 bytes
   each natively and 4 bytes in wasm32. The native build therefore touches twice the memory. The README records this
   so that the benchmark's ratio is read with it in mind.

The native build also uses `-fno-math-errno`, which is wasm32's default. Without it, `sqrt` is a library call with an
`errno` path natively and a single instruction in Wasm.

## 3. The harnesses

```mermaid
flowchart LR
  c["src/&lt;bench&gt;.c"] --> wcc["clang --target=wasm32 -O2 -nostdlib -c"]
  wcc --> lld["rust-lld -flavor wasm<br/>--no-entry --export=bench_run"]
  lld --> wasm["&lt;bench&gt;.wasm"]
  c --> ncc["clang -O2 -fPIC -shared<br/>(-fno-vectorize for novec)"]
  ncc --> so["&lt;bench&gt;.so"]
  so --> drv["bench-native<br/>(dlopen, clock_gettime)"]
  wasm --> wz["bench-wazero<br/>(compile, instantiate, call)"]
  ours["our compiler's &lt;bench&gt;.so<br/>(phase 2)"] -.-> drv
  drv --> json["one JSON line per run"]
  wz --> json
  json --> run["run.ts: checksums agree?<br/>results/&lt;date&gt;-&lt;host&gt;.json + .md"]
  style ours stroke-dasharray: 5 5
```

**The build** (`apps/wasm/bench/build.ts`) compiles each benchmark three ways. No system `wasm-ld` is installed, so
the Wasm link uses the copy of LLD that rustup ships, found under `~/.rustup/toolchains/*/lib/rustlib/…/rust-lld`.
Outputs go to an ignored `out/` directory.

**The native driver** (`driver/native.c`) loads a shared object with `dlopen(RTLD_NOW)`, makes the warm-up calls, then
times each call alone with `clock_gettime(CLOCK_MONOTONIC)` and prints one line of JSON with the checksum, every time,
the median, the minimum and the maximum. It accepts any shared object that exports `bench_run` with the SysV ABI. That
is the contract for phase 2's output: our compiler produces `<bench>.so` with the same symbol, and optionally an
`int bench_init(void)` that instantiates the module once before timing. `node apps/wasm/bench/run.ts --extra ours=DIR`
then adds a column. The contract was checked end to end with a stand-in object.

**The wazero harness** (`wazero/main.go`) is a Go program in its own module, built offline from the Go module cache
(`GOFLAGS=-mod=mod GOPROXY=off`). For each module and each of the two engines, it does the following, in this order:

1. compile, and record the time;
2. instantiate, and record the time;
3. look up `bench_run`;
4. make the warm-up call;
5. time each timed call with `time.Now()`.

It prints the same JSON shape as the native driver.

**The runner** (`run.ts`) builds, runs every engine on every benchmark one at a time, and refuses a result whose
checksum differs from native's. It writes a JSON file with everything (machine, tools, flags, every call's time) and a
Markdown table. A full run takes about 7.5 minutes, most of it in wazero's interpreter.

## 4. Results

The second full run (`apps/wasm/bench/results/2026-12-05-f-2`) has nine timed calls per engine after one warm-up, with
times in milliseconds. A ratio is the engine's time divided by the reference's, so lower is faster. The interpreter ran
three calls at a smaller `n` and is compared with native at that `n`.

| Benchmark | native | novec | wazero | novec / native | wazero / native | wazero / novec | interpreter / native |
|---|--:|--:|--:|--:|--:|--:|--:|
| fib | 543 | 577 | 1551 | 1.06 | 2.86 | 2.69 | 88 |
| sieve | 637 | 675 | 1244 | 1.06 | 1.95 | 1.84 | 89 |
| matmul | 614 | 1088 | 3726 | 1.77 | 6.07 | 3.42 | 434 |
| nbody | 590 | 646 | 1720 | 1.09 | 2.91 | 2.66 | 167 |
| mandelbrot | 552 | 556 | 676 | 1.01 | 1.22 | 1.22 | 54 |
| fannkuch | 493 | 531 | 816 | 1.08 | 1.66 | 1.54 | 75 |
| sha256 | 582 | 614 | 1222 | 1.05 | 2.10 | 1.99 | 147 |
| chacha20 | 542 | 537 | 1067 | 0.99 | 1.97 | 1.99 | 187 |
| crc32 | 512 | 508 | 701 | 0.99 | 1.37 | 1.38 | 45 |
| quicksort | 562 | 556 | 843 | 0.99 | 1.50 | 1.52 | 44 |
| xorshift64 | 471 | 469 | 471 | 1.00 | 1.00 | 1.00 | 63 |
| jacobi2d | 603 | 1158 | 6583 | 1.92 | 10.91 | 5.68 | 348 |
| binary_trees | 550 | 552 | 910 | 1.00 | 1.65 | 1.65 | 82 |
| **geometric mean** | | | | **1.13** | **2.21** | **1.97** | **106** |

wazero compiles each module in 0.2 to 1.1 ms. The table supports three readings.

**Vectorization matters natively for two benchmarks only.** matmul (1.77) and jacobi2d (1.92) are the loops clang
turns into SSE2. Elsewhere the scalar build is within the run's noise of the vectorized one. Comparing our compiler
with `native-novec` removes an advantage that no Wasm-to-native compiler without SIMD input can have.

**wazero is at native speed where nothing touches memory or calls.** `xorshift64`'s loop holds its state in registers:
it has no loads, no stores and no calls, so there is nothing to check and nothing to reload, and wazero's code is as
fast as clang's. mandelbrot (1.22) and crc32 (1.37) are close for similar reasons. Each has a short dependency chain
that bounds the loop's speed in either compiler.

**wazero is furthest from native where every iteration loads and stores.** jacobi2d (5.68 against the scalar build)
and matmul (3.42) are the two loops with the most memory accesses per arithmetic operation. Section 6 shows where their
instructions go.

## 5. How far the numbers can be trusted

The machine was shared during both runs. The load average was about 1.5, and the CPU governor scales the clock. The
spread of the nine calls of one engine reached 40 % of the median for some engines (sieve under `native-novec`: 39.6 %).
The outliers are one-sided, slow calls caused by interference, so the median is a stable estimate. Where the vectorized
and scalar builds run the same code, they differ by up to ±4 % (mandelbrot 1.01, quicksort 0.99 in this run, 0.98 and
0.96 in the first), and that is the noise floor of a single ratio.

The two full runs agree on the geometric means: wazero against native is 2.16 in the first and 2.21 in the second, and
against the scalar build 1.96 and 1.97. Per benchmark they agree within about 5 %, with one exception. fib under wazero
measured 2.33 in one run and 2.86 in the other. The phase's diary records the search for the cause. The nine call times
of the two runs were:

```text
run 1:  1149 1144 1148 1153 1293 1426 1427 1461 1292
run 2:  1244 1301 1764 1740 1551 1358 1371 1934 1786
```

Two explanations were tested and refuted.

1. **The stack moves between calls, and the 8-byte spills at 4-byte-aligned offsets sometimes split cache lines.**
   wazero's call engine allocates a 10 KiB stack once and reuses it for every call (`call_engine.go`, `callEngine.init`),
   so the stack does not move.
2. **Go's asynchronous preemption signals interrupt the code.** A script repeated fib under wazero with
   `GODEBUG=asyncpreemptoff=1`, and the slow phases appeared there too (`1333 1515 1403 …`), while a default run at a
   load average of 0.85 had none.

The remaining explanation is interference from other work on the machine. wazero's call-heavy code is more sensitive to
it than native code, and on a quiet machine fib under wazero is 2.0 to 2.05 times native. The conclusion for later
phases: compare geometric means, treat single ratios that differ by less than about 5 % as equal, and repeat the
decisive comparisons on a quiet machine.

Before writing this report I reran three benchmarks under all four engines (`--only jacobi2d,xorshift64,sha256 --runs 5`,
load average 1.4). All 12 checksums equal the committed ones. The times were 557/558/1122 ms for sha256 (committed
582/614/1222), 472/495/460 for xorshift64 (471/469/471) and 631/1135/7078 for jacobi2d (603/1158/6583), within about 7 %.

## 6. What wazero's amd64 code pays for

The CTK-006 design asked whether wazero's optimizing compiler uses a guard region on amd64. Phase 0 answered by reading
wazero's source in the module cache (`internal/engine/wazevo/`). It then confirmed the reading with a disassembly of the
code wazero actually generated, obtained without modifying wazero: the `perfmap` build tag makes wazero write its
generated blocks' addresses, and a probe copies the code out of the process's memory (`scripts/03-wazero-disasm.sh` in
the ticket). The full analysis is the ticket's reference document,
`reference/01-how-wazero-s-amd64-code-differs-from-native.md`. Its findings follow.

### 6.1 Every access is checked

wazero is written in pure Go. Linear memory is a Go `[]byte`, and wazero installs no signal handler; the only mention of
signals in the module is a warning about the Go runtime's own handler. A fault in generated code could not become a Wasm
trap, so explicit checks are the only option. `memOpSetup` in `frontend/lower.go` builds the check for every load and
store:

```text
ceil      = constOffset + operationSizeInBytes
ext       = uextend(baseAddr, 32 -> 64)
memLen    = getMemoryLenValue()
oob       = icmp ult memLen, ext + ceil
ExitIfTrueWithCode(execCtx, oob, ExitCodeMemoryOutOfBounds)
address   = memBase + ext
recordKnownSafeBound(baseAddr, ceil, address)
```

A check is skipped when an earlier check of the same SSA value proved a bound at least as large. That knowledge flows
through single-predecessor chains and, at a merge, only as the intersection of all predecessors' bounds. A loop header's
back edge has not been lowered when the header is, so nothing survives into an iteration. The knowledge is also keyed by
the value, not by the address expression: `a[i]` and `a[i+1]` come from two separate `i32.add`s and are checked twice.

On amd64 the check is a compare and a conditional jump with the condition inverted, so the in-bounds path is the
**taken** branch. The jump goes over an inline exit stub of nine instructions (38 bytes), which saves the stack
pointers and the exit code into the execution context and returns to Go.

### 6.2 Everything else

- **The memory base and length are reloaded in every loop iteration.** wazero caches them only along linear paths
  (`FindValueInLinearPath` stops at a merge), and a loop header is a merge. Both are also reloaded after every call,
  because the callee may have grown memory, together with every mutable global. clang's `__stack_pointer` is a mutable
  global, so it is among them.
- **Two context pointers in every function.** The execution context arrives in `rax` and the module context in `rbx`,
  following Go's internal register order. They are ordinary values to the register allocator, so they are spilled and
  reloaded under pressure, and every bounds check copies the execution context into a temporary.
- **Every prologue sets up a frame pointer and checks the stack** against the execution context, again with a taken
  branch. wazero runs Wasm on a stack it allocates and grows itself, so the check cannot be omitted.
- **A minimal optimizer.** The SSA passes are dead-block elimination, redundant-phi elimination, nop elimination,
  dead-code elimination and layout. A comment in `ssa/pass.go` lists "Copy-propagation. Constant folding. Common
  subexpression elimination. Arithmetic simplifications." as not yet implemented. wazero relies on the producer of the
  Wasm (clang `-O2` here) to have optimized it, and adds instruction selection and register allocation.
- **What the backend leaves behind,** observed in the listings:
  - jacobi2d's constant `0.2` is rematerialized with `movabs` and `movq` in every iteration;
  - a remainder by 17 becomes a stored, reloaded, zero-tested `div`;
  - loop branches end in `cmp; setne; movzbq; test; jne`, where native has `cmp; jne`;
  - a loop's back edge goes through a separate block that reloads four spilled values and jumps back, which makes two
    taken branches per iteration.

### 6.3 jacobi2d's inner loop, three ways

The stencil computes `B[i][j] = 0.2 * (A[i][j] + A[i][j-1] + A[i][j+1] + A[i+1][j] + A[i-1][j])`. clang's Wasm is
the input to wazero, and phase 2's input too. It computes each address as an `i32.add` of a constant and then uses
`f64.load` with offset 0, because clang 18 does not fold the add into the unsigned offset without proof that it does not
wrap. It carries the value loaded at `j+1` into the next iteration in a local:

```text
local.get 7; local.get 6; i32.add; local.tee 5; i32.const 2102280; i32.add      ;; &B[i][j]
local.get 9; local.get 5; i32.const 5120; i32.add; f64.load 0; f64.add
local.get 5; i32.const 5136; i32.add; f64.load 0; local.tee 9; f64.add
local.get 5; i32.const 9224; i32.add; f64.load 0; f64.add
local.get 5; i32.const 1032; i32.add; f64.load 0; f64.add
f64.const 0x1.999999999999ap-3; f64.mul; f64.store 0
local.get 6; i32.const 8; i32.add; local.tee 6; i32.const 4080; i32.ne; br_if 0
```

The scalar native loop is ten instructions with one taken branch. It uses addressing modes for every load, keeps `0.2`
in `xmm0` and carries the reused value in a register:

```text
1340: addsd  -0x18(%rbx,%r15,8),%xmm1
      movsd  -0x8(%rbx,%r15,8),%xmm2
      addsd  %xmm2,%xmm1
      addsd  0xff0(%rbx,%r15,8),%xmm1
      addsd  -0x1010(%rbx,%r15,8),%xmm1
      mulsd  %xmm0,%xmm1
      movsd  %xmm1,0xff0(%r11,%r15,8)
      movapd %xmm2,%xmm1
      inc    %r15
      jne    1340
```

wazero's loop occupies 114 instructions, 45 of them in the five inline exit stubs. It executes about 67 per point, with
seven taken branches. The first access shows the pattern, abridged:

```text
L13:  mov  %r10,%r12 ; add %r9d,%r12d ; mov %r12,%r13 ; add $0x201408,%r13d     ; addresses
      mov  %r12,%r14 ; add $0x1400,%r14d ; mov %r14d,%r14d
      mov  0x10(%rbx),%eax                ; memory length, reloaded every iteration
      mov  %r14,%rcx ; add $0x8,%rcx      ; address + 8
      mov  %r15,%rdx                      ; copy of the execution context
      cmp  %rcx,%rax ; jae ok1            ; bounds check 1 of 5 (taken)
      <9-instruction exit stub>
ok1:  mov  0x8(%rbx),%rcx                 ; memory base, reloaded every iteration
      movsd (%rcx,%r14,1),%xmm1 ; addsd %xmm1,%xmm0
```

| | instructions per point | taken branches per point | time per point |
|---|--:|--:|--:|
| native, vectorized (two `mulpd`, 4 points per iteration) | — | — | 0.53 ns |
| native-novec | 10 | 1 | 0.99 ns |
| wazero compiler | about 67 | 7 | 5.55 ns |

(The times are the first baseline's medians, 616, 1164 and 6500 ms, divided by 2250 × 2 × 510² points.) Of wazero's
roughly 67 instructions per point, 25 are bounds-check code: the length reloads, the address-plus-size computations, the
copies of the context, the compares and the jumps. Five of its seven taken branches are the checks' in-bounds paths.

## 7. What this means for our compiler

The analysis splits the gap between wazero and the scalar native build into parts that have different remedies:

| Source of the gap | Remedy in our design | Where |
|---|---|---|
| explicit bounds checks on every access | the 8 GiB guard region: no checks in compiled code | phase 2 runtime |
| memory base and length reloaded per iteration and per call | the base pinned in a callee-saved register; no length needed without checks | phase 2 calling convention |
| context pointers as spillable values, a stack check per prologue | a pinned base and a fixed context; how stack exhaustion is detected is phase 2's choice | phase 2 |
| no LICM, GVN, constant folding or strength reduction | the middle end | phase 3 |
| unfused compare-and-branch, rematerialized constants, spills in loops | selection with tiles, constants hoisted, a better allocator | phases 2 and 3 |

The first rows are design decisions, not optimizations, so part of our expected advantage over wazero will come from
the memory design rather than from code generation. To keep the two apart, phase 2 builds every benchmark twice: once
with the guard region (`ours`), and once with an IR pass that inserts explicit checks (`ours-checked`). The difference
between the two columns is the memory design's share. `ours-checked` against wazero isolates the code generator's.

The checked build also previews the RV32 target. A 32-bit index already spans the whole address space of a 32-bit
machine, so the ESP32-P4 cannot have a guard region, and every access there needs a check or a proof that none is
needed. wazero's per-value, straight-line-only check removal is a lower bound on what is possible. The RV32 plan (ticket
CTK-007) adds three techniques:

- removal of checks below the memory's declared minimum size, which is safe because memory never shrinks;
- dominance-based removal that survives calls, for the same reason;
- loop versioning, which tests a loop's whole index range once at its entry.

## 8. The tools and their limits

Several tools did not do what was expected. Each failure shaped how the evidence above was obtained.

- **`perf` is unavailable.** `/proc/sys/kernel/perf_event_paranoid` is 4, so sampling profiles cannot be recorded.
  Instruction counts per point come from reading the listings, not from counters.
- **`llvm-objdump` 18 misreads the linked modules.** On `jacobi2d.wasm` it decoded the real `bench_run`, then a second
  `bench_run` with hundreds of `invalid_type` locals. On `quicksort.wasm` it ran for over two minutes and was stopped.
  The phase used a small reader of the `name` section instead, and the front end's decoder now prints instructions too.
- **A cleanup command killed its own shell.** `pkill -f "llvm-objdump -d out/quicksort.wasm"` matched the command line
  of the shell running it, which exited with code 144. Nothing else was affected. A pattern given to `pkill -f` also
  matches the shell that runs `pkill`.
- **Interpreter sizes.** One unit of fannkuch at size 10 took 15.2 s in wazero's interpreter, so the benchmark runs size
  9: about 1.5 s per interpreter call, with the same character.

## Open questions

- The fib noise needs a quiet machine to settle, and phase 3's decisive comparisons should be repeated on one.
- Why wazero does not fuse its loop compare with the branch was not confirmed. Its `MatchInstrOneOf` refuses the
  `icmp`, but seeing why requires wazero's SSA printer, which is a source change.
- The Wasm side of `binary_trees` touches half the memory the native side does (4-byte pointers). This favours the Wasm
  engines slightly on that benchmark.

## Near-term next steps

- Phase 2, which started after this phase was verified and merged (`daac4b5`): the x86-64 backend, the runtime with the
  guard region, the spec suite run natively, and the first table with `ours` and `ours-checked`.
- Phase 3: the optimizer, measured against this baseline after every change.

## Key points

- A baseline must define what is timed. Here that is the median of nine calls of `bench_run` after compilation,
  instantiation and a warm-up, on four engines whose checksums must agree.
- The scalar native build is the fairer upper bound for a compiler whose input has no SIMD. It differs from the
  vectorized build on two of thirteen benchmarks.
- wazero is 2.21 times slower than native and 1.97 times slower than scalar native (geometric means). The gap is
  largest on loops dominated by memory accesses and absent on a loop that lives in registers.
- wazero has no guard region, so a share of our expected advantage is the memory design. The `ours-checked` build
  measures that share.
- On a shared machine single ratios are reliable to about 5 % and geometric means to about 3 %. Decisive comparisons
  belong on a quiet machine.

## Project files

- `apps/wasm/bench/src/*.c`, `bench.h`: the benchmarks.
- `apps/wasm/bench/build.ts`, `run.ts`: the build and the runner.
- `apps/wasm/bench/driver/native.c`: the native driver.
- `apps/wasm/bench/wazero/main.go`: the wazero harness.
- `apps/wasm/bench/results/2026-12-05-f.{json,md}` and `2026-12-05-f-2.{json,md}`: the two baselines.
- `apps/wasm/bench/README.md`: the methodology and the plug-in contract.
- Ticket `ttmp/2026/12/05/CTK-006--apps-wasm-a-webassembly-compiler-on-the-toolkit-x86-64-first-measured-against-wazero/`:
  - `reference/01-how-wazero-s-amd64-code-differs-from-native.md`;
  - the diary `log/02-diary-benchmarks-and-baselines.md`;
  - the scripts `scripts/01`–`04`, including the disassembly probe.
