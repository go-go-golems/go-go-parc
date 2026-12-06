---
title: "A C compiler on the toolkit, part 2: ctk-c phase C3 — C programs on RV32 and the ESP32-P4, passes written for the backend that compiles the module, and 1.027 times clang -O2's cycles"
aliases:
  - CTK-008 C3
  - ctk-c on RV32
  - ctk-c module quality against clang
tags: [project, compilers, c, webassembly, risc-v, rv32, esp32-p4, optimization, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-008/c
package: "@go-go-golems/ctk-c (private, apps/c)"
tickets: [CTK-008]
source_revision: 376ac3e
code_revisions: [c6cac21, 003ee4b, 4fb07b9, b97a8a5, 84320e9, 8725591, 8de96e5, 80a5618, 2f26564, 7986fbb, 95238ce, a380364, 376ac3e]
related:
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
---

# A C compiler on the toolkit, part 2: ctk-c phase C3

ctk-c is a compiler for C11, written in TypeScript on `@go-go-golems/compiler-toolkit`, that produces WebAssembly modules. The [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive|first report]] described its phases C1 and C2: the language, a C library written in C, WASI, and three engines that run the modules (apps/wasm's interpreter, apps/wasm's x86-64 backend and wazero). It ended with a third phase in progress. This report covers that phase, C3 of ticket CTK-008.

C3 did two things. First, it put ctk-c's programs on RV32: on the RISC-V emulator of `packages/rv32`, and on the ESP32-P4 of a PicoCalc. Both run code that apps/wasm's RV32 backend compiles from ctk-c's modules; that backend was built in the WebAssembly compiler's phases [[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|4]] and [[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive|5]]. Second, it measured how good ctk-c's modules are once that backend has compiled them, against the modules clang -O2 makes from the same sources, and then changed ctk-c until most of the difference was gone. On the board, ctk-c's thirteen benchmark modules took 1.178 times the cycles of clang's before C3 (geometric mean) and 1.027 times after it.

The phase belongs to the request the previous report quotes: "oince all  of this is done, implement a C compiler to the best of your abilitiesm as a separate branch.ticket/etc... stretch goal". One agent, named "c3" in the board's lease, did the work in the early morning of 6 December. Its first gates ran from 04:27 to 04:32, and its last commit is from 06:49. It shared the board with the agent of the WebAssembly compiler's phase 6 (CTK-007 R5) through a lease. C3 left 13 commits on `ctk-008/c`, from the merge c6cac21 to 376ac3e, which is the revision this report describes.

> [!summary]
> - **C programs run on RV32, on the emulator and on the board.** A fourth engine, `rv32emu`, runs a WASI command through apps/wasm's RV32 backend on `packages/rv32`'s emulator, with the interpreter's WASI functions. The firmware gained eight WASI functions of its own. The library's 14 test programs give glibc's output on both. c-testsuite passes 217 of 220 on rv32emu, as natively, and GCC's torture tests pass 1,453 on rv32emu against 1,455 natively. The two extra failures, 20021120-1 and pr55875, make the RV32 backend throw at every ctk-c setting, -O0 included. A separate fix is in progress.
> - **Module quality was measured with the engine fixed and without timing noise.** ctk-c's modules and clang -O2's modules were compiled by the same RV32 backend and run on the deterministic P4 cycle model and on the board. On the model, ctk-c's modules took 1.181 times clang's cycles before C3 and 1.029 times after it. On the board the figures are 1.178 and 1.027. Against native gcc on the board, clang's modules take 1.089 times native's cycles and ctk-c's 1.119 times. The clang figure, and chacha20's ratio, very probably carry a backend regression; section 6 gives the details.
> - **Six passes and three related changes were written for what the backend does with a module.** apps/wasm turns locals into SSA values and removes bounds checks per address value, but it has no common subexpression elimination or general loop-invariant code motion. ctk-c now shares arithmetic and loads, moves constants to the top of address sums, hoists invariant expressions, turns accumulator recursion into loops, walks pointers, places small data first and orders a call's arguments so a base case needs no frame. Each change is exact for C on WebAssembly, and each was checked by the tests, the corpora and the checksums.
> - **A rewrite that is cheaper in isolation can be dearer for the backend.** The first version of strength reduction made sha256 12 % slower. Its pointers had no range that the backend's check removal could use. The shipped version leaves alone any loop that reads the index anywhere other than in the index's own update and in the addresses.

Section 1 places C3 after C1, C2 and the RV32 backend. Section 2 follows a C program from source to the board and gives the conformance results on RV32, including the two backend crashes. Section 3 explains the two instruments, the P4 cycle model and the board, and why the noisy x86-64 laptop was not one of them. Section 4 explains, from first principles, what the backend does with a module, which is what the passes are written for. Section 5 takes the changes one at a time, each with a before-and-after listing from ctk-c and its effect on the model. Sections 6 and 7 give the board table and the gates, and section 8 lists what remains.

## 1. Where C3 starts

### 1.1 What C1 and C2 left

At 088134c, where the first report stops, ctk-c compiled C11 to wasm32 modules that three engines ran alike. Its optimizer had three passes run to a fixed point (constant folding, peephole rules and the combining of byte stores) and an inliner for small straight-line functions (first report, §3.5). The README listed what it lacked: "no common subexpression elimination, no loop-invariant code motion, no unrolling and no promotion of address-taken scalars to locals" (first report, §11, item 8). The benchmarks had been compared with clang's only by static instruction counts, and nothing had been timed (first report, §10).

The first report also left an open question about the target: would apps/wasm's RV32 path accept `memory.copy`, `memory.fill` and the saturating float-to-integer conversions, which ctk-c emits and clang's default CPU does not? C3's diary does not discuss it. The answer follows from what ran, and the inference is mine. ctk-c's code generator emits `memory.copy` for struct copies and the `memcpy` and `memmove` builtins, `memory.fill` for the `memset` builtin and for zeroing partly initialized aggregates, and `trunc_sat` for every conversion of a float to an integer (`codegen.ts`). The library's tests, c-testsuite and the torture tests all ran on rv32emu with the same results as on the other engines (section 2.4). The RV32 backend also passes the version 2.0 specification suite, which contains both features.

### 1.2 The backend C3 merged

The RV32 backend lived on CTK-007's branch `ctk-007/rv32-r4`, which carried the WebAssembly compiler's phase 3 optimizer and the RV32 work R2 to R4 (phases 4 and 5). C3 merged it into `ctk-008/c` (c6cac21). Git merged it without a conflict: 141 files, 30,311 lines added and 48 removed. Before committing, C3 ran CTK-007's gate script `80-gates.sh`. It runs the repository's tests and the WebAssembly specification suite on five engines: the interpreter, the x86-64 backend in its default and its checked build, the legalized RV32 IR on the interpreter, and the RV32 machine code on the emulator. Every engine passed 18,830 commands of version 1.0 and 27,343 of version 2.0, with none failing.

The tree C3 measured is therefore R4's backend plus one change from C2: the register-allocator fix 8f0b862 (first report, §9.1). `git diff --stat` between R4's branch tip (076053c) and 376ac3e, restricted to `apps/wasm/src` and `packages/rv32/src`, shows `regalloc.ts` and two files of exports, nothing else. The phase 6 work (R5), which ran in parallel on `ctk-007/rv32-r5`, is not in C3's tree. Every RV32 number in this report comes from phase 5's backend with that one fix. Section 6 returns to what the fix appears to cost.

### 1.3 The commits

| commit | time | what |
|---|---|---|
| c6cac21 | 04:32 | merge of `ctk-007/rv32-r4` (the RV32 backend, phase 3's optimizer) |
| 003ee4b | 04:47 | `rv32emu`, a fourth engine; the `@go-go-golems/ctk-wasm/rv32` export; scripts 20 (images) and the corpus runners |
| 4fb07b9 | 04:47 | the eight documentation fixes the first report's writer found; malloc's `NBINS` from 160 to 152 |
| b97a8a5 | 04:57 | WASI functions in the firmware (`w wasi`, `w wasi-in`); C programs on the ESP32-P4 |
| 84320e9 | 05:24 | CSE, constants outward, LICM, accumulator recursion elimination; `_Generic` refuses what it cannot tell apart |
| 8725591 | 05:32 | CSE of loads, with CSE walked in evaluation order; README and tasks for C3 |
| 8de96e5 | 05:39 | the first iteration of an accumulator loop peeled |
| 80a5618 | 05:54 | board session 3; GCC torture on rv32emu (1,453) with a reproduction of the two backend failures |
| 2f26564 | 06:13 | strength reduction of addresses (`sr.ts`) |
| 7986fbb | 06:17 | board session 4 |
| 95238ce | 06:35 | static data smallest first |
| a380364 | 06:48 | TRE computes the new arguments first |
| 376ac3e | 06:49 | README: the library's tests run on four engines |

In `apps/c/src`, C3 added 968 lines and removed 18. The four new pass files, `cse.ts`, `licm.ts`, `tre.ts` and `sr.ts`, have 691 lines together.

## 2. C programs on RV32

### 2.1 The path from a C file to the board

A ctk-c program reaches RV32 in two compilations. ctk-c compiles C to a WebAssembly module, as in C1 and C2. apps/wasm's RV32 backend then compiles that module, with `compileRv32Image`, to an **image**: relocatable RV32 machine code plus JSON metadata describing the module's imports, exports, memories, tables and data (phase 4, §5.4). An image runs in one of two places. The emulator runtime (`EmuRuntime`, in the backend's `emu.ts`) loads it on `packages/rv32`'s instruction-set emulator, optionally with the P4 cycle model attached. The firmware's runtime (`wasmrt.c`) loads it on the ESP32-P4 itself, after the host has uploaded it over the serial console (phase 4, §7).

A hosted C program is a **WASI command**: a module that exports `_start` and imports its system interface from the module `wasi_snapshot_preview1` (first report, §7.1). Whatever runs the image must therefore supply those imports. Before C3, neither the emulator runtime nor the firmware had them. C3 added a host for each.

```mermaid
flowchart LR
  C["prog.c + libc (C)"] -->|ctk-c| W["wasm module<br/>imports wasi_snapshot_preview1"]
  W -->|compileRv32Image<br/>apps/wasm RV32 backend| I["RV32 image<br/>code + JSON metadata"]
  I --> E["EmuRuntime on packages/rv32<br/>(optionally the P4 cycle model)"]
  I -->|serial upload| F["wasmrt.c on the ESP32-P4"]
  E --- WE["WASI: wasi.ts<br/>(the interpreter's host)"]
  F --- WF["WASI: wasmrt.c section<br/>'w wasi' instance"]
  style W fill:#eef
  style I fill:#efe
```

### 2.2 The fourth engine: `rv32emu`

`apps/c/src/rv32emu.ts` (100 lines) defines `runRv32Emu(bytes, opts)`. It compiles the module to an image, creates an `EmuRuntime`, resolves every `wasi_snapshot_preview1` import to a host function, and calls `_start`. The CLI selects it with `--engine rv32emu`.

The design choice is that there is one WASI host for two engines. The interpreter's WASI functions in `wasi.ts` were already the reference that the native and wazero engines agree with (first report, §7.2). Only their access to linear memory was specific to the interpreter. C3 changed `wasiHost` to read memory through a callback. `bind(inst)` sets the callback for the interpreter (`() => inst.mem0().u8`), and the new `bindBytes(fn)` sets it for any other engine. The emulator's memory is the byte array `inst.mem.region.bytes`.

The remaining difference is how values cross the boundary. The interpreter's host functions take an `i32` as a JavaScript number and an `i64` as a `bigint`, both signed; the emulator's `hostFunc` passes and expects raw bit patterns as `bigint`s. A small adapter converts in both directions:

```ts
// apps/c/src/rv32emu.ts
const adapt = (type: FuncType, f: (a: unknown[]) => unknown[]) => (args: bigint[]) =>
  f(args.map((b, i) => (type.params[i] === 'i64' ? BigInt.asIntN(64, b) : Number(BigInt.asIntN(32, b))))).map((v, i) =>
    type.results[i] === 'i64' ? BigInt.asUintN(64, v as bigint) : BigInt((v as number) >>> 0),
  );
const inst: Instance32 = rt.instantiate(out.image, (module, name) => {
  const h = module === 'wasi_snapshot_preview1' ? host.funcs[name] : undefined;
  return h ? { kind: 'func', value: rt.hostFunc(h.type, adapt(h.type, h.f)) } : undefined;
});
```

Two outcomes need no special code. `proc_exit` throws `WasiExit` from inside the host function, and an exception thrown there leaves `EmuRuntime.call` through its unwind path. `runRv32Emu` catches it and returns its code. A trap arrives as `Trap32`, which becomes `wasm trap: MESSAGE` on stderr and exit code 134, as on the other three engines.

The engine has four options. `compile` passes options to the backend. `model` runs on the P4 cycle model, with the board's memory map (code in PSRAM from `0x4b000000`, memories from `0x48000000`), and returns cycles and retired instructions. `romF64` charges the board's measured costs for the `f64` helpers (section 3.3). `checks` turns on the emulator's checks of the ilp32f calling convention at every call and return: stack-pointer alignment, callee-saved registers and return addresses. They are on by default and off on the model. C3 kept them on for C programs because the corpora are a new source of code shapes for the backend.

The first program C3 ran, which prints doubles, allocates, writes to stderr, reads argv and exits with 3, gave the right output at once. On the model it executed 32,498 instructions in 81,755 cycles.

### 2.3 WASI in the firmware

The firmware already had host functions: R3 used them for the specification suite's `print` functions. A host function is a function object whose code is the stub `ctkw_host_entry`. The stub saves the argument registers and calls a dispatcher in C, which receives the arguments as 64-bit values (phase 4, §7.5). Imports are resolved on the host. The host names each import as a reference `INSTANCE:EXPORT-INDEX` in the `w inst` command (phase 4, §7.3). C3's section of `wasmrt.c`, "WASI preview1 for ctk-c's commands", adds a new command that creates an instance whose exports are eight WASI functions:

| function | signature | what the firmware does |
|---|---|---|
| `fd_write` | `iiii:i` | fd 1 and 2 to the console as `#O FD TEXT` lines; any other fd returns 8 (`badf`) |
| `fd_read` | `iiii:i` | reads the bytes that `w wasi-in HEX` supplied before the run |
| `proc_exit` | `i:` | `ctkw_trap_c(WASI_EXIT, code)`, with `WASI_EXIT = 100` |
| `args_sizes_get`, `args_get` | `ii:i` | the arguments given to `w wasi` |
| `environ_sizes_get`, `environ_get` | `ii:i` | an empty environment |
| `clock_time_get` | `iIi:i` | `esp_timer_get_time()` microseconds, times 1,000, as nanoseconds |

In the signatures, `i` is an `i32`, `I` an `i64`, and the colon separates parameters from results.

Four details make these functions work in the firmware's structure:

- **Which memory.** A host function runs with the host's context, which has no linear memory, so a WASI function must be told whose memory it serves. `cmd_call` sets the static `wasi_cur` to the instance it is about to call. Calls from the host never nest, so one variable suffices. Every pointer a program passes is checked against that memory's size (`wasi_mem`), and an out-of-range pointer traps with code 5, "out of bounds memory access".
- **Arguments through the console.** `w wasi xHEX…` takes each argument as an `x` followed by the argument's bytes in hex. Empty arguments and arguments with spaces then survive the console's tokenizer.
- **Output as tagged lines.** `fd_write` prints at most 192 bytes per line, as `#O FD TEXT`. Printable ASCII appears as itself; every other byte, and the backslash, appears as `\xHH`. The host decodes the escapes, so the output arrives byte for byte.
- **Exit as a trap.** `proc_exit` does not return. It unwinds through the trap path that every runtime function in C uses, which abandons the compiled frames up to the innermost `ctkw_enter` (phase 4, §7.5). `w call` recognizes trap code 100 and prints `#EXIT CODE` instead of `#TRAP`. Nothing on the C side holds a resource across the call.

The WASI functions live in a separate instance instead of being added to the existing `spectest` instance. R3's specification engine predicts instance ids and `spectest` export indices on the host, and a separate instance changes neither. The host side, `apps/wasm/p4/host/wasi.ts` (99 lines), speaks only the protocol; the caller compiles the image. The sequence, with illustrative ids and arguments:

```mermaid
sequenceDiagram
  participant H as host (runWasiOnBoard)
  participant F as firmware (wasmrt.c)
  participant P as compiled program
  H->>F: w reset
  H->>F: w wasi x70726f67 x…   (argv, hex)
  F-->>H: #WASI 1
  H->>F: w wasi-in HEX…          (stdin, if any)
  H->>F: w up N / w put OFF BASE64…   (the image)
  H->>F: w inst 1:0 1:2 …        (each WASI import → 1:k)
  F-->>H: #I 2 …
  H->>F: w call 2 _start
  F->>P: ctkw_enter(_start)
  P->>F: fd_write (host function, wasi_cur = instance 2)
  F-->>H: #O 1 hello\x0a
  P->>F: proc_exit(3)
  F-->>H: #EXIT 3
```

### 2.4 What ran, and what it gave

**The library's tests.** The 14 hosted programs of `test/libc/` (printf, scanf, strtod, string, stdlib, malloc, stdio, files, math, exit status, builtins, regressions and two small ones) compare their stdout, stderr and exit code with what gcc and glibc produce (first report, §8.3). On rv32emu all 14 pass. `test/rv32emu.test.ts` runs them in CI with one more test, a trap on the cycle model. On the board all 14 pass as well, and script 21 also ran each image on the emulator and found the same output. In the first board session the slowest program was printf.c. It wrote 51,065 bytes through `#O` lines and took 4,840 ms, including the console output. Uploads took 1 to 15 seconds, for images of 9 to 129 KB. Because the library itself is compiled by ctk-c, every new pass also changed the library's code, so C3 reran the 14 programs on the board in sessions 1 to 5. Each run passed.

**The benchmarks.** The 13 benchmarks of apps/wasm, compiled by ctk-c at the P4's sizes and then by the RV32 backend, give the host's checksum on the board in every session, and clang's checksum on the cycle model in every configuration.

**c-testsuite** (`scripts/12-c-testsuite.ts --engines rv32emu --jobs 4`) passes 217 of 220 on rv32emu. The three failures are the same as native's and wazero's: 00207 declares a variable-length array, 00213 puts a label inside a statement expression, and 00219 asks `_Generic` to tell `const int *` from `int *`. Since C3, all three are refusals with an error (section 2.5). The interpreter still passes 216, because 00040 needs more than its 120-second limit.

**GCC's torture tests** (`scripts/13-gcc-torture.ts --engines rv32emu --jobs 4`, from 05:40:04 to 05:46:23) pass 1,453 on rv32emu:

| of the 1,644 tests that apply | native (x86-64) | rv32emu |
|---|--:|--:|
| pass | 1,455 | 1,453 |
| wrong exit code: the RV32 backend throws | – | 2 |
| `abort` | 4 | 4 |
| trap | 1 | 1 |
| refused: an unsupported feature | 172 | 172 |
| other compile errors | 11 | 11 |
| needs GCC's optimizer | 1 | 1 |

The five failures common to both engines are the ones the first report explains (§8.5). `builtin-types-compatible-p` has moved from the `abort` row to "other compile errors", which is why that row now has 11 entries and the failures number five rather than six (section 2.5).

### 2.5 00219: a refusal instead of a wrong answer

The first report recorded c-testsuite's 00219 as ctk-c's one silently wrong result: `_Generic(ptr, int *: 1, int * const: 2, default: 20)`, with `ptr` declared `const int * const`, printed 1 instead of 20, because ctk-c's types carry no qualifiers. The coordinator had suggested a refusal until qualifiers are part of the types (first report, §8.4). C3 implemented that suggestion. It did not implement qualifiers.

`sema.ts` now records, for every typedef, variable and parameter, whether its declaration has a qualifier below the top level (`innerQuals`), and for typedefs also a top-level qualifier. A controlling expression's inner qualifiers are known only syntactically (`qualsKnown`). The expression must be a variable declared without inner qualifiers, a cast to such a type, or a string literal. `_Generic` then applies three rules:

- An association whose type has a top-level qualifier is skipped. Under C11 with defect report 481, the controlling expression undergoes lvalue conversion, which removes top-level qualifiers, so such an association can never match.
- A matching pointer association is refused if it, or the controlling expression, has or may have qualifiers below the top level.
- A `default` chosen because nothing matches even with qualifiers ignored is exact.

00219 now stops with `error: _Generic on pointer types whose pointed-to qualifiers matter ('int *' against 'int *'): ctk-c's types do not keep qualifiers below the top level, so it cannot tell 'const T *' from 'T *'`. `__builtin_types_compatible_p` refuses a type with inner qualifiers in the same way. The rule is conservative: `qualsKnown` is false for member accesses, calls and dereferences, so `_Generic(s->p, char *: …)` is refused even when `p` is a plain `char *`.

### 2.6 Two programs that crash the backend

The torture run on rv32emu was the first time the RV32 backend compiled 1,600 small and unusual C programs. Two of them make `compileRv32Image` throw an exception:

- **20021120-1:** `Error: foo: no register left for a value that cannot be spilled (%3520)`, in `Round.assignColors` (`regalloc.ts:670`), called from `emitModule` (`rv32/module.ts:156`). The register allocator runs out of registers for a function under heavy register pressure.
- **pr55875:** `TypeError: Cannot read properties of undefined (reading 'erase')`, in `versionOne` (`opt/checks.ts:210`), on the line `for (const v of hoisted) copy.values.get(v)!.erase();`, called from `prepareRv32` (`rv32/prepare.ts:69`). Loop versioning (phase 3) clones a loop so that one copy can run without bounds checks. It expects every hoisted check to have a copy in the cloned loop, and for this program one does not. C3's diary offers a cause, a check in a block outside `cloneLoop`'s traversal, and labels it "a guess, not verified".

These are backend bugs, not ctk-c bugs, by the following argument. Both programs compile with ctk-c and pass on the interpreter and natively. Both throw at -O1, at -O1 with every C3 pass turned off, and at -O0, so no ctk-c optimization produces the triggering shape. The x86-64 backend compiles the same modules. `scripts/26-rv32-backend-failures.ts` compiles both tests in the three configurations. For each it runs the interpreter, which exits 0, and rv32emu, which throws. The script exits with 1 while either test still throws, so it serves as the regression test for the fix. C3 left both bugs to the backend's owner. A separate fix is now in progress.

## 3. Measuring a producer with the engine fixed

### 3.1 What is compared

Two programs take part in running a C benchmark on the board through WebAssembly. A **producer** compiles C to a WebAssembly module; here that is ctk-c or clang. An **engine** turns the module into machine code and runs it; here that is apps/wasm's RV32 backend with its runtime. C3's question was about the producer: given the same engine, how good are ctk-c's modules?

The comparison holds the engine fixed. Both producers compile the same 13 benchmark sources at the same P4 sizes (the `-D` values of `apps/wasm/bench/p4.ts`). clang's modules are those of `p4.ts wasm-build`, the same files that phases 4 and 5 ran as "clang → ours" (`clang --target=wasm32 -O2 -nostdlib`, linked by rust-lld). ctk-c's modules are built freestanding by `scripts/20-bench-images.ts`. The same `compileRv32Image`, with the same options (every optimization on, bounds checks on), turns both into images. The ratio of cycles, ctk-c's image over clang's, then measures only what the producers did. Over the 13 benchmarks it is summarized by the geometric mean, the **geomean**, so that a benchmark at 1.2 and one at 1/1.2 cancel.

### 3.2 Why the x86-64 laptop was not an instrument

ctk-c's modules also run natively through apps/wasm's x86-64 backend, and timing them there would have been the obvious first measurement. C3's brief excluded it ("the brief forbids x86-64 timing", diary Step 5), and the earlier phases explain why. The x86-64 machine is a laptop shared by several agents. Phase 2 found single ratios there noisy by about ±10 % ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive|phase 2]], §12). [[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|Phase 3]] measured about ±15 % per row even with alternating runs, and saw byte-identical code change its time by 11 %. The changes C3 had to judge move a benchmark by 1 to 20 % and the geomean by 1 to 4 %, which is at or below that noise.

C3 used two instruments without that problem: the P4 cycle model for every change, and the board for groups of changes. A second reason favours them. The passes turned out to depend on RV32 details, such as the 12-bit immediate (section 4.3), so the target being measured is also the target that matters.

### 3.3 The P4 cycle model

The **cycle model** of `packages/rv32` executes an image instruction by instruction on the emulator and charges cycles for each step. It charges for instruction fetch through a simulated instruction cache, operand interlocks (load-use, multiply-use, divide), the store-then-load penalty, data accesses through a simulated L1 and L2, branches through models of the branch history table, target buffer and return-address stack, and retirement (phase 4, §5.5). It is deterministic: the same image and argument give the same count of cycles on any host, at any load. A difference of 0.3 % between two images is therefore a real difference in the images.

The model is also **calibrated** against the board. Phase 4 compared it with the board on the nine benchmarks without `f64` arithmetic and found a geomean of the ratios of 0.999, with a mean absolute error of the logarithms of 2.8 % (phase 4, §10.6). The four `f64` benchmarks were predicted too high, because RV32 computes `f64` through soft-float helper functions, and the board's helpers come from the P4's ROM. Phase 5 therefore measured each ROM helper's cost on the board. The model now replaces the helpers with hooks that compute the result in JavaScript and charge the measured cycles per call (phase 5, §10). `runRv32Emu`'s `romF64` option and CTK-007's `81-model-bench.ts --rom-f64` apply those costs.

C3 ran the model with `81-model-bench.ts` at an eighth of the board's argument `n`, except sieve and binary_trees, which run at `n = 1`. Three worker processes took a few minutes for all 13 benchmarks. The results are the JSON files of the ticket's `various/c3-model/`, and `scripts/25-model-table.py` divides each configuration by clang's run. The n/8 runs scale the instruction mix exactly but not the cache behaviour, a limitation C3's diary notes.

C3's own record shows how well the model predicted the board. For every configuration measured on both, the geomeans agree within 0.3 %:

| configuration | model, ctk-c / clang | board, ctk-c / clang |
|---|--:|--:|
| before C3 | 1.181 | 1.178 |
| CSE, constants outward, LICM, TRE | 1.076 | 1.074 |
| + load CSE, peeling | 1.052 | 1.054 |
| + SR | 1.043 | 1.046 |
| + small data first | 1.037 | 1.040 |
| + TRE arguments first | 1.029 | 1.027 |

Per benchmark they agree within about 5 %, with one exception, fib between the peeling and the change of argument order (model 1.066, board 1.132), which section 5.9 explains.

### 3.4 The board

The board is the PicoCalc's ESP32-P4, chip revision v1.3, running at 360 MHz, with linear memories in PSRAM behind a 256 KB L2 cache (phase 4, §7.4). `scripts/22-board-bench.ts` uses the method of `p4.ts ours-suite` (phase 5). For each benchmark it sends `w reset`, uploads the image, instantiates it and sends `w bench ID bench_run n W R`. The firmware makes W untimed calls and R timed ones, reads `mcycle` on core 1, and reports the median. The host compares each checksum with a host build at the same size and `n`. On this board the timed calls of a benchmark differ by under 0.1 % (R3's runs), so C3 used 3 timed calls in the first session and 5 in the others.

The board belongs to several agents. Each session took the lease (`tools/board-lock.sh acquire c3 1`), flashed C3's "engines" firmware to the app partition only, and released the lease at the end. At 04:36:40 the lease was free and was taken by R5 in the same second, so C3's first session waited until 04:47. The six sessions:

| session | lease held | what ran |
|---|---|---|
| 1 | 04:47:37–04:57:01 | the 14 library programs; all 13 benchmarks from clang, ctk-c before C3, with CSE, and with CSE and constants outward (3 timed calls) |
| 2 | 05:15:52–05:23:43 | the library programs; clang and ctk-c with the first four passes |
| 3 | 05:46:35–05:53:10 | the library programs; clang and ctk-c with load CSE and peeling |
| 4 | 06:13:37–06:16:27 | the library programs; quicksort and fib with SR |
| 5 | 06:31:47–06:34:45 | the library programs; binary_trees and crc32 with small data first |
| 6 | 06:37:20–06:38:13 | fib with TRE's arguments first |

From session 4 on, only the benchmarks whose images changed were run. C3 compared each new image set with the previous one by bytes (`cmp`) and measured clang's module again next to each changed one in the same session.

### 3.5 The baseline, and where it lost

C3's first measurement compiled the 13 benchmarks with both producers, without any C3 pass, and ran them on the model at n/8 (diary Step 6):

| benchmark | clang, Mcycles | cycles, ctk-c / clang | instructions, ctk-c / clang |
|---|--:|--:|--:|
| fib | 40.96 | 1.491 | 1.488 |
| sieve | 1375.04 | 1.036 | 1.285 |
| matmul | 170.86 | 1.094 | 1.890 |
| nbody | 39.07 | 0.992 | 0.969 |
| mandelbrot | 94.03 | 1.018 | 0.975 |
| fannkuch | 121.57 | 1.728 | 1.717 |
| sha256 | 42.18 | 1.444 | 1.448 |
| chacha20 | 54.63 | 0.935 | 0.987 |
| crc32 | 46.40 | 1.137 | 1.136 |
| quicksort | 52.65 | 1.365 | 1.397 |
| xorshift64 | 43.75 | 1.029 | 1.029 |
| jacobi2d | 57.19 | 1.067 | 1.669 |
| binary_trees | 725.96 | 1.279 | 1.400 |
| **geomean** | | **1.181** | **1.305** |

Every checksum equalled clang's. The listings explained the largest ratios:

- **fannkuch, 1.73.** Its flip loop, which reverses a prefix of an array by swapping `a[i]` and `a[j]`, was 26 instructions with four bounds checks in ctk-c's code and 14 instructions with two in clang's. ctk-c computed `i << 2` and `j << 2` twice each. The backend did not recognize the store to `a[i]` as covered by the load from `a[i]`, because the two addresses were different values. clang walks two pointers instead.
- **fib, 1.49.** clang turns `fib(n - 1) + fib(n - 2)` into a loop around one call with an accumulator.
- **matmul and jacobi2d** execute 1.9 and 1.7 times clang's instructions but only 1.09 and 1.07 times its cycles, because the `f64` helpers dominate their time.

## 4. What the backend does with a module

A producer that wants fast code from an engine must know what the engine will do with its module. Every change of section 5 was motivated by one of the following properties of apps/wasm's RV32 backend at R4. This section states them before the changes use them.

### 4.1 Locals become SSA values, and nothing else is shared

apps/wasm's front end translates each function into SSA form on block parameters (phase 1). A WebAssembly local disappears in that translation. Each `local.get` becomes the value most recently assigned to the local on that path. Two `local.get $t` with no `local.set $t` between them are therefore the same SSA value, and the backend sees one computation used twice. Two separate computations of `a + (i << 2)` are two values, even though they compute the same number. The backend has no common subexpression elimination that would merge them, and no loop-invariant code motion that would move an expression out of a loop. The README states both facts. The one exception is constants, in section 4.3.

### 4.2 Bounds checks, and the analyses that remove them

Every load and store of a WebAssembly module must trap if it reaches past the end of linear memory. The RV32 backend implements the check as one unsigned compare against a register that holds the memory size minus 7, `bgeu i, s10, slow`, before an access at index `i` (phase 4, §6.4). Phase 3's check passes, which run in the RV32 pipeline since phase 5, remove many of these checks (phase 5, §3):

- **Merged and dominated checks.** A check is redundant when an earlier check of the same base value, with a constant at least as large, is guaranteed to have run. The pass finds the base with `splitAddress` (`opt/checks.ts`). It splits an address into a base value and the constant at the top of a chain of `i32.add`s. A constant buried inside a shift, as in `a + ((j + 1) << 2)`, is invisible to it.
- **Ranges and loop versioning.** A range analysis derives the possible values of an index that a loop's condition bounds, such as `i` in `for (i = 16; i < 64; i++)`. An access whose range is provably in bounds needs no check. Otherwise loop versioning can test the range once before the loop and run a copy of the loop without checks (phase 3).

Both analyses work on the shape of the address. Two accesses share a check only if their addresses are the same SSA value plus constants, and an index keeps a range only if the loop's condition bounds that index itself.

### 4.3 Immediates, large constants and the backend's hoisting

An RV32 load or store, and an `addi`, carries a 12-bit signed **immediate**, a constant from −2,048 to 2,047 encoded in the instruction. A constant outside that range must first be built in a register, usually with `lui` and `addi`. The memory's base address is kept in `s11`, so an access to a constant address below 2,048 is one instruction, `lw rd, c(s11)` (phase 5, §5). Beyond that it needs a `lui`, an `add` and the access.

The backend does move large constants out of loops: `rv32/hoist.ts` (phase 5, §4, commit 437cb38, in C3's tree) moves each `i32` constant outside the immediate range to the preheader of the outermost loop that contains no call. Two cases escape it, and the second is my inference from the listings in C3's diary, not something the sources state:

- **Loops with `f64` arithmetic contain calls.** On RV32, `f64` operations are calls to the soft-float helpers, and `hoist.ts` counts helper calls as calls. matmul's and jacobi2d's loops are therefore not call-free.
- **A large constant in a load's or store's offset field is not an `i32.const` value.** The diary's listings show crc32's table address rebuilt in every iteration as `lui t6,4; addi t6,t6,1024` in ctk-c's code, where clang's module keeps it in a register. ctk-c's peephole had folded the address constant into the access's offset (first report, §3.5).

### 4.4 What a producer should therefore emit

These properties translate into concrete requirements on ctk-c's modules:

- An address used by several accesses should be computed once into a local, so the accesses share one SSA value and its checks merge. This is CSE (§5.1, §5.5).
- Constants should sit at the top of an address, `(a + (j << 2)) + 4`, not inside it, so `splitAddress` sees one base for `a[j]` and `a[j + 1]`. This is the reassociation of §5.2.
- Expressions that do not change in a loop, and large constants the backend cannot hoist, should be computed before the loop into a local. This is LICM (§5.3).
- An index that a loop's condition reads should stay an index, so its range survives. This constraint shaped strength reduction (§5.7).
- Small, frequently accessed data should live below address 2,048 (§5.8).

### 4.5 Exact rewrites

Every change in section 5 is **exact**: for every execution of the program that C defines, the rewritten module gives the same output, exit code, traps and memory contents as the original. There are two kinds of justification.

- **Exact for WebAssembly.** The rewrite preserves the module's behaviour on every input. Examples are sharing an expression of locals that cannot trap, or using an identity of wrapping 32-bit arithmetic.
- **Exact for C.** The rewrite preserves behaviour on every execution without undefined behaviour, and relies on C's rules for the rest. The C1 peephole that moves `x + c` into a load's offset is the precedent. WebAssembly computes `x + offset` without wrapping, so the fold differs only when `x + c` wraps past 2³², which the address of an access to a C object cannot do (first report, §3.5).

One behaviour is outside both: running out of call stack. WebAssembly traps when the engine's stack is exhausted, a limit that C does not define. A pass that removes calls can turn such a trap into a finished run. TRE does that (§5.4).

### 4.6 The pipeline

At -O1, `optimize` in `opt.ts` now runs the following, per function. At -O0 it runs none of it.

```mermaid
flowchart LR
  A["fixpoint, ≤ 20 rounds:<br/>fold · peep · reassoc · combine-stores"] --> B["inline small leaves,<br/>fixpoint again, prune"]
  B --> T["tre.ts<br/>(with peeling,<br/>arguments first)"]
  T --> L["licm.ts"]
  L --> S["sr.ts"]
  S --> C["cse.ts<br/>(arithmetic and loads)"]
  style A fill:#eef
  style C fill:#efe
```

`sr.ts` states the reason for its place: it runs after LICM because the base `X` of an address that SR reduces is often a local that LICM made, such as a global array's address, and before CSE. The reasons for the rest are my reading. TRE comes first because it creates a loop, which LICM can then work on, and CSE comes last, where it shares whatever repeated expressions the others leave. Each step can be turned off through `CompileOptions.passes` (`PassOptions`: `reassoc`, `tre`, `licm`, `sr`, `cse`, `loads`), which `scripts/20-bench-images.ts` takes as `CTKC_OPT='{"cse":false}'` for A/B runs. The data layout and TRE's peeling and argument order have no switch.

Section 5 takes the changes in the order C3 added them, which differs from this pipeline order. The model figures are cumulative in that order.

## 5. The changes, one at a time

The model's geomean of ctk-c's cycles over clang's, as each change was added (diary Step 19, the README's table, and my recomputation from `various/c3-model/`):

| step | model geomean | the benchmarks it moved most (ctk-c / clang) |
|---|--:|---|
| start | 1.181 | |
| CSE | 1.138 | fannkuch 1.728 → 1.381, sha256 1.444 → 1.283, quicksort 1.365 → 1.294 |
| reassociation | 1.123 | sha256 1.283 → 1.131, quicksort 1.294 → 1.241; matmul 1.088 → 1.109 (worse) |
| LICM | 1.100 | crc32 1.137 → 0.964, matmul 1.109 → 1.037 |
| TRE | 1.076 | fib 1.491 → 1.210, binary_trees 1.269 → 1.178 |
| load CSE | 1.063 | sha256 1.131 → 1.051, binary_trees 1.178 → 1.095 |
| peeling | 1.052 | fib 1.210 → 1.066 |
| SR | 1.043 | quicksort 1.241 → 1.106 |
| small data first | 1.037 | binary_trees 1.087 → 1.004 |
| TRE arguments first | 1.029 | fib 1.066 → 0.971 |

Each subsection below follows the same pattern: the loss that motivated the change, what the change does, why it is exact, a listing, and the effect. The listings are real ctk-c output. I compiled small C files of my own from a `git archive` copy of the compiler, with the pass in question turned off and on (CTK-006 `scripts/23` to `25`, section "Project files"). The module header is omitted, and `;;` comments are mine.

### 5.1 Common subexpressions of local arithmetic (`cse.ts`)

**The loss.** fannkuch's flip loop computed each address twice (§3.5), so the load and the store of `a[i]` used two SSA values and both kept a check.

**The pass.** A **candidate** is a tree of integer operations (`add`, `sub`, `mul`, `and`, `or`, `xor`, the shifts and rotates, `wrap`, the extensions) over `local.get`s and constants, with at least one operation and one local. Such an expression reads no memory and cannot trap. The pass works on **regions**: a function body, the body of a `blk` or `loop`, or an arm of an `if`, with the statements of label-less `seq` nodes counted as part of the region. It walks each region in evaluation order, operands before their operation and left to right, keeping a table of **available** expressions keyed by their structure (`keyOf`: kind, attributes and operands). An occurrence of an available expression is recorded with it. A `local.set` or `local.tee` of a local ends the availability of every expression that reads that local. A nested region is walked separately, and once the walk passes it, it ends the availability of whatever it may write. After the walk, every expression with two or more occurrences is shared. The first occurrence becomes `local.tee $t` of a fresh local and the others become `local.get $t`.

The pass works in rounds, at most eight. A round shares the largest expressions first and skips any expression whose occurrences lie inside one already shared in that round. The next round then finds the nested one: `w + (i << 2)` inside `w + (i << 2) - 60` occurs both in the new `local.tee` and elsewhere.

**Why it is exact.** Within one execution of a region, a statement runs only if every earlier statement ran. A branch either leaves the region or restarts a loop's body, where the table starts empty again. When a reuse runs, the first occurrence has therefore been evaluated, and no local it reads has been written since. The expression cannot trap or have an effect, so evaluating it once instead of twice changes only the count of operations.

**The listing.** A C function that reverses an array:

```c
void flip(int *a, int n) {
  for (int i = 0, j = n - 1; i < j; i++, j--) { int t = a[i]; a[i] = a[j]; a[j] = t; }
}
```

The loop body without CSE, then with it (`$0` is `a`, `2` is `i`, `3` is `j`):

```wasm
;; cse off                                ;; cse on
local.get 0                               local.get 0
local.get 2                               local.get 2
i32.const 2                               i32.const 2
i32.shl                                   i32.shl
i32.add                                   i32.add
i32.load align=4        ;; t = a[i]       local.tee 5          ;; a + (i << 2), kept
local.set 4                               i32.load align=4
local.get 0                               local.set 4
local.get 2                               local.get 5          ;; a[i] = …, same value
i32.const 2                               local.get 0
i32.shl                                   local.get 3
i32.add                                   i32.const 2
local.get 0                               i32.shl
local.get 3                               i32.add
i32.const 2                               local.tee 6          ;; a + (j << 2), kept
i32.shl                                   i32.load align=4
i32.add                                   i32.store align=4
i32.load align=4                          local.get 6          ;; a[j] = t, same value
i32.store align=4                         local.get 4
local.get 0                               i32.store align=4
local.get 3
i32.const 2
i32.shl
i32.add
local.get 4
i32.store align=4
```

After CSE, the backend sees each store at the same SSA value as the load before it, so its dominated-checks pass removes the store's check.

**What did not work at first.** The first version looked only at the direct children of `seq`, `blk` and `loop`. sha256's three loads of `w[i - 15]` sit inside expression `seq`s that the inliner leaves (`(seq (local.set 27 (load …)) (rotl …))`), and they were not shared. Looking through label-less `seq`s fixed that.

**The effect.** Model geomean 1.181 → 1.138. fannkuch 1.728 → 1.381, sha256 1.444 → 1.283, quicksort 1.365 → 1.294, jacobi2d 1.067 → 1.042, chacha20 0.935 → 0.900, binary_trees 1.279 → 1.262. The model column is CSE in rounds, measured on its own after the fact (`05-ctkc-cse-only-div8.json`). The first board session measured an earlier version: 1.178 → 1.144, with fannkuch from 850.2 to 705.5 Mcycles.

### 5.2 Constants outward (`reassoc` in `opt.ts`)

**The loss.** ctk-c computed `a[j + 1]` as `a + ((j + 1) << 2)`. The constant is inside the shift, so `splitAddress` sees a base different from `a[j]`'s, and CSE finds no common part. sha256's message schedule reads `w[i - 15]`, `w[i - 2]`, `w[i - 16]`, `w[i - 7]` and `w[i]`: five bases, five checks.

**The pass.** A `tk.rules` set of its own, `reassoc`, runs in the fixed point after `peep`:

| rule | from | to |
|---|---|---|
| `sub-const` | `x - c` | `x + (−c)` (not for c = 0 or −2³¹) |
| `shl-add-const` | `(x + a) << k` | `(x << k) + (a << k)` |
| `mul-add-const` | `(x + a) * c` | `x * c + a * c` |
| `add-const-out-right` | `x + (y + c)` | `(x + y) + c` |
| `add-const-out-left` | `(x + c) + y` | `(x + y) + c` |

The existing offset peephole then moves a non-negative constant at the top of an address into the access's offset field.

**Why it is exact.** All five are identities of 32-bit arithmetic modulo 2³². A left shift by k is a multiplication by 2^k modulo 2³², and multiplication distributes over addition modulo 2³², so the shift and multiply rules hold for every value, including those that wrap. Addition modulo 2³² is associative and commutative. The guard on `sub-const` excludes −2³¹, whose negation does not fit in 32 bits. The rewrite would still be exact, because −2³¹ is its own negation modulo 2³², but the guard is simpler. Moving the constant into the offset is exact for C, as in §4.5.

**The listing.** `for (int j = 0; j < n; j++) a[j] = a[j + 1] - a[j];`, the loop body, without and with the rules (CSE on in both):

```wasm
;; reassoc off                            ;; reassoc on
local.get 0                               local.get 0
local.get 2                               local.get 2
i32.const 2                               i32.const 2
i32.shl                                   i32.shl
i32.add                                   i32.add
local.tee 3            ;; a + (j << 2)    local.tee 3          ;; a + (j << 2)
local.get 0                               local.get 3
local.get 2                               i32.load offset=4 align=4   ;; a[j + 1]
i32.const 1                               local.get 3
i32.add                                   i32.load align=4     ;; a[j]
local.tee 4            ;; j + 1           i32.sub
i32.const 2                               i32.store align=4    ;; a[j]
i32.shl                                   local.get 2
i32.add                                   i32.const 1
i32.load align=4       ;; a[j + 1]        i32.add
local.get 3                               local.tee 2
i32.load align=4       ;; a[j]            local.get 1
i32.sub                                   i32.lt_s
i32.store align=4                         br_if 0
local.get 4
local.tee 2            ;; j = j + 1, shared
local.get 1
i32.lt_s
br_if 0
```

With the rules, all three accesses use one base value, and `a[j + 1]` is that base with `offset=4`. Without them, CSE found a different common part: `j + 1`, shared between the address and the loop's increment. C3's diary sums up the lesson: "Shapes that are equal for the arithmetic are not equal for the engines: the check passes match on the shape."

**The effect.** Model geomean 1.138 → 1.123. sha256 1.283 → 1.131: its schedule now uses the single base `w + (i << 2)` with constants −60, −8, −64 and −28. On the board, sha256 went from 439.2 to 378.8 Mcycles, against clang's 335.6. quicksort improved from 1.294 to 1.241 and fannkuch from 1.381 to 1.351.

One benchmark got worse. matmul went from 1.088 to 1.109 on the model, and on the board from 337.9 to 343.3 Mcycles. The constant base of `C[i][j]`, `0x24400`, moved into the store's offset. That is too large for an immediate, so the backend rebuilt it with `lui` and `addi` in every iteration. LICM, the next change, fixed it.

### 5.3 Loop-invariant code motion (`licm.ts`)

**The loss.** In matmul's inner loops, the row offset `i * 768` (an `addi` to build 768 and a `mul`) and the arrays' addresses (`lui` and `addi` each) were computed in every iteration. crc32's byte loop was 13 instructions per byte against clang's 11.5. The difference was `lui t6,4; addi t6,t6,1024`, the table's address `0x4400`, which clang's code keeps in a register (`scripts/23-pc-profile.ts`).

**The pass.** An expression is **invariant** in a loop if it is a tree of the candidate operations of §5.1 over constants and locals that the loop does not write (`writesOf(loop)`, which includes nested loops). The pass visits loops innermost first, in two steps per loop:

1. **Regroup.** The terms of every maximal `i32.add` tree keep their order, except the invariant terms, which move to the end, where they form one subtree. `(i * 768 + (j << 3)) + 0x24400` becomes `(j << 3) + (i * 768 + 0x24400)`. A load's or store's offset above 2,047 counts as one more invariant term (the offset becomes 0), which undoes, inside loops, the peephole that had folded it in. A small non-negative constant goes back into the offset.
2. **Hoist.** Every maximal invariant subtree that is **worth a register** is computed once into a fresh local, set just before the loop: the loop becomes `seq(local.set h …, loop(body))`, and the occurrences become `local.get h`. An expression is worth a register if it has two or more operations, an operation with two non-constant operands, or a constant outside the immediate range. `x + 4`, `x << 2` and small constants are cheaper to recompute than to keep.

What an inner loop hoists lands in the outer loop's body, so the outer loop's turn can move it further out.

**Why it is exact.** An invariant expression has the same value in every iteration as before the loop, because it reads only locals the loop does not write. It cannot trap or have an effect. Computing it before the loop, even when the loop's body would not have reached it, therefore changes nothing observable. Turning an offset back into an address term carries the caveat of the peephole it undoes, which is exact for C (§4.5).

**The listing.** A matrix product over three global 96 × 96 arrays of doubles (`A` at 1024, `B` at 74,752, `C` at 148,480 = `0x24400`), the `j` loop's body and the `k` loop inside it:

```wasm
;; licm off                                   ;; licm on
loop                    ;; j loop             local.get 7          ;; 74752, hoisted from the i loop
  f64.const 0                                 local.set 5
  local.set 2                                 local.get 0
  i32.const 0                                 i32.const 768
  local.set 3                                 i32.mul
  block                                       local.get 8          ;; 148480, hoisted from the i loop
    local.get 3                               i32.add
    i32.const 96                              local.set 6          ;; C's row: i * 768 + C
    i32.ge_s                                  loop                 ;; j loop
    br_if 0                                     f64.const 0
    loop                ;; k loop               local.set 2
      local.get 2                               i32.const 0
      local.get 0                               local.set 3
      i32.const 768                             block
      i32.mul                                     local.get 3
      local.get 3                                 i32.const 96
      i32.const 3                                 i32.ge_s
      i32.shl                                     br_if 0
      i32.add                                     local.get 1
      f64.load offset=1024 align=8   ;; A[i][k]   i32.const 3
      local.get 3                                 i32.shl
      i32.const 768                               local.get 5
      i32.mul                                     i32.add
      local.get 1                                 local.set 4      ;; (j << 3) + B, hoisted from the k loop
      i32.const 3                                 loop             ;; k loop
      i32.shl                                       local.get 2
      i32.add                                       local.get 0
      f64.load offset=74752 align=8  ;; B[k][j]     i32.const 768
      f64.mul                                       i32.mul
      f64.add                                       local.get 3
      local.set 2                                   i32.const 3
      …                                             i32.shl
    end                                             i32.add
  end                                               f64.load offset=1024 align=8   ;; A[i][k]
  local.get 0                                       local.get 3
  i32.const 768                                     i32.const 768
  i32.mul                                           i32.mul
  local.get 1                                       local.get 4
  i32.const 3                                       i32.add
  i32.shl                                           f64.load align=8               ;; B[k][j]
  i32.add                                           f64.mul
  local.get 2                                       f64.add
  f64.store offset=148480 align=8  ;; C[i][j]       local.set 2
  …                                                 …
                                                  end
                                                end
                                                local.get 1
                                                i32.const 3
                                                i32.shl
                                                local.get 6
                                                i32.add
                                                local.get 2
                                                f64.store align=8  ;; C[i][j]
                                                …
```

The hoisting happened in three stages, innermost loop first. Out of the `k` loop went `(j << 3) + 74752`, `B`'s column address. Out of the `j` loop went `i * 768 + 148480`, `C`'s row base, and the constant 74,752 that the first stage had left there. Out of the `i` loop went the two large constants. The copy `local.set 5 (local.get 7)` that the last stage leaves is harmless, because both locals become the same SSA value.

The listing also shows a case the pass leaves alone, which is my observation rather than the diary's. `i * 768` for `A[i][k]` is still computed in the `k` loop. `A`'s offset, 1,024, fits an immediate, so it is not an invariant term, and `i * 768` alone is a single operation with a constant operand. That is not worth a register by the rule above, yet on RV32 it costs a `li` and a `mul` per iteration. The benchmark's matmul is written in i-k-j order (`C[i][j] += a * B[k][j]` with `a = A[i][k]` loaded outside the `j` loop), so this shape does not occur in its inner loop.

**The effect.** Model geomean 1.123 → 1.100. crc32 1.137 → 0.964, matmul 1.109 → 1.037, jacobi2d 1.033 → 1.012, chacha20 0.893 → 0.880. On the board after the first four passes, crc32 ran faster than clang's module (0.962).

C3's diary records two further points. A first idea, folding the constant into the offset and relying on the backend to hoist it, could not work for these loops (the diary says the backend has no constant hoisting; section 4.3 and "Inconsistencies" qualify that). The pass also sets no limit on how many values it hoists. The benchmarks' loops are small, but a loop with many invariants could run out of registers and spill.

### 5.4 Accumulator recursion elimination (`tre.ts`)

**The loss.** fib took 1.49 times clang's cycles. clang, through LLVM's TailRecursionElimination, turns `return fib(k - 1) + fib(k - 2)` into a loop around one call.

**The idea.** A call is a **tail call** if its result is the function's result, with nothing left to do after it. `fib(k - 2)` in `fib(k - 1) + fib(k - 2)` is not a tail call, because an addition follows it. It is a tail call "but for an addition", and that addition can be moved. Write the function's value as X + f(a), where X is the rest of the sum. Instead of calling f(a) and adding X afterwards, the function can add X to an **accumulator**, replace its parameters by `a`, and jump back to its start. Every return then adds the accumulator to the value it returns. For fib:

```text
acc = 0
loop L
  return acc + (k < 2 ? k : (acc = acc + fib(k - 1); t = k - 2; k = t; br L))
```

One call per level remains, instead of two.

**The pass.** It applies to a function that has no frame, has one `i32` or `i64` result, and has a value in every `return`. A **site** is a tail position whose value is a sum whose last non-constant term is a call of the function itself. Tail positions are a `return`'s value, the last expression of a `seq` or of a typed `blk` in a tail position, and the arms of a typed `if` in one. Constants added after the call are allowed. They can be added before it as well, and ctk-c's peepholes write binary_trees' `1 + check(l) + check(r)` as `(check(l) + check(r)) + 1`. The rewrite:

- every `return v` becomes `return acc + v`;
- each site becomes `acc = acc + X; tmp_i = arg_i; param_i = tmp_i; br L`, where the temporaries make the parameter assignment simultaneous, because an argument may read a parameter that an earlier assignment would have changed;
- the body becomes `seq(acc = 0, loop L (old statements), unreachable)`.

**Why it is exact.** Integer addition in WebAssembly wraps, so it is associative: acc + (X + f(a)) = (acc + X) + f(a) for every value. The order of evaluation is kept: X first, then the arguments, then the body of f, which the jump starts again. The restriction to functions without a frame matters. A function with a frame has address-taken locals in linear memory, and a recursive call could receive a pointer into the caller's frame, which a jump that reuses the frame would overwrite. The one behaviour that changes is stack exhaustion (§4.5). A test function `tri(100000)` exhausted the interpreter's call stack at -O0 (`wasm trap: call stack exhausted`) and finished at -O1.

**The listing.** fib, `int fib(int k) { return k < 2 ? k : fib(k - 1) + fib(k - 2); }`, without TRE and with it as committed in 84320e9 (local 1 is the accumulator, local 2 the temporary):

```wasm
;; tre off                     ;; tre (84320e9)
local.get 0                    i32.const 0
i32.const 2                    local.set 1             ;; acc = 0
i32.lt_s                       loop
if (result i32)                  local.get 1           ;; acc + (…)
  local.get 0                    local.get 0
else                             i32.const 2
  local.get 0                    i32.lt_s
  i32.const -1                   if (result i32)
  i32.add                          local.get 0
  call 0        ;; fib(k - 1)    else
  local.get 0                      local.get 1
  i32.const -2                     local.get 0
  i32.add                          i32.const -1
  call 0        ;; fib(k - 2)      i32.add
  i32.add                          call 0              ;; fib(k - 1)
end                                i32.add
return                             local.set 1         ;; acc = acc + fib(k - 1)
                                   local.get 0
                                   i32.const -2
                                   i32.add
                                   local.tee 2         ;; t = k - 2
                                   local.set 0         ;; k = t
                                   br 1                ;; to the loop
                                 end
                                 i32.add
                                 return
                               end
                               unreachable
```

`k - 1` appears as `k + -1` because of `sub-const` (§5.2). The `local.tee 2; local.set 0` pair is emission's rewrite of `local.set 2; local.get 2`.

**The effect.** Model geomean 1.100 → 1.076. fib 1.491 → 1.210, binary_trees 1.269 → 1.178. binary_trees matched only after trailing constants were allowed; the first version required the call to be the last term of the sum.

### 5.5 CSE of loads, in evaluation order (`cse.ts`)

**The loss.** CSE's first rule for ending availability was per statement: an occurrence in a statement that writes one of its locals was never reused, even if the write came after it. That was too coarse for loads. sha256's macro `S0(x)` mentions `x` three times, so `S0(w[i - 15])` loads `w[i - 15]` three times.

**The pass.** CSE now walks each region in evaluation order and ends availability exactly where something changes. A `local.set` or `local.tee` ends the expressions that read that local. A store, a `call`, a `call_indirect`, or a `memory.copy`, `memory.fill` or `memory.grow` ends every available load. A load is a candidate when its address is a local, a constant or an arithmetic candidate. A nested region inside an expression, such as a statement expression's `blk`, is walked later, but its effects end availability at the point where it runs.

**Why it is exact.** A reused load reads the same address as the first evaluation. That evaluation did not trap, and memory only grows, so the reuse would not trap either. No store, call or memory operation has run in between, so memory holds the same value. There is no alias analysis: every store ends every load, even one to an unrelated array. One gap is documented. `volatile` is not part of ctk-c's types, so two reads of a `volatile` object can become one. In WebAssembly nothing outside the program can change linear memory between them: there are no memory-mapped devices, no signals and no shared memory here. The README lists this under the known gaps.

**The listing.** The schedule loop `w[i] = S0(w[i - 15]) + w[i - 16]`, without and with load CSE (SR is on in both and does not apply, as §5.7 explains):

```wasm
;; loads off                            ;; loads on
local.get 0                             local.get 0
local.get 1                             local.get 1
i32.const 2                             i32.const 2
i32.shl                                 i32.shl
i32.add                                 i32.add
local.tee 3           ;; w + (i << 2)   local.tee 3          ;; w + (i << 2)
local.get 3                             local.get 3
i32.const -60                           i32.const -60
i32.add                                 i32.add
local.tee 2           ;; &w[i - 15]     i32.load align=4
i32.load align=4      ;; load 1         local.tee 2          ;; w[i - 15], loaded once
i32.const 25                            i32.const 25
i32.rotl                                i32.rotl
local.get 2                             local.get 2
i32.load align=4      ;; load 2         i32.const 14
i32.const 14                            i32.rotl
i32.rotl                                i32.xor
i32.xor                                 local.get 2
local.get 2                             i32.const 3
i32.load align=4      ;; load 3         i32.shr_u
i32.const 3                             i32.xor
i32.shr_u                               local.get 3
i32.xor                                 i32.const -64
local.get 3                             i32.add
i32.const -64                           i32.load align=4     ;; w[i - 16]
i32.add                                 i32.add
i32.load align=4      ;; w[i - 16]      i32.store align=4    ;; w[i]
i32.add
i32.store align=4     ;; w[i]
```

The listing also shows the earlier changes at work. The rotate peephole turned `ROTR(x, 7)` into `rotl 25`. Reassociation put every access on the base `w + (i << 2)`. CSE of arithmetic shared the address `w + (i << 2) - 60` among the three loads before load CSE shared the loads themselves.

**The effect.** Model geomean 1.076 → 1.063. sha256 1.131 → 1.051, binary_trees 1.178 → 1.095, chacha20 0.880 → 0.871. Five images changed: binary_trees, chacha20, crc32, nbody and sha256.

**What did not work.** quicksort's insertion sort was the reason C3 tried this, and it did not change. Its inner loop's condition, `j >= lo && v[j] > x`, puts the load of `v[j]` in an `if` arm, a region of its own. The body's second load of `v[j]` would have to reuse a value across the loop's back edge. clang gets that reuse from loop rotation.

### 5.6 Peeling the first iteration (`tre.ts`)

**The loss.** After TRE, fib still took 1.21 times clang's cycles. C3's diary located the difference. clang's code tests `k < 2` before the prologue, so a third of the calls return without saving any register. In ctk-c's code the test sat at the loop header, after the prologue.

**The change.** For a body of at most 80 nodes, `tre.ts` runs the first iteration as a copy before the loop. In the copy the accumulator is still 0, so `return acc + v` becomes `return v` and `acc = acc + x` becomes `acc = x`. A site's `br L` in the copy leaves the copy's block and enters the loop. The copy's labels are renumbered, which removes any question of duplicate label ids. The limit of 80 nodes bounds the growth of the code: fib's image grew from 976 to 1,056 bytes of code.

**The listing.** fib at 8de96e5, where peeling was added:

```wasm
i32.const 0
local.set 1                ;; acc = 0
block                      ;; the peeled first iteration
  local.get 0
  i32.const 2
  i32.lt_s
  if (result i32)
    local.get 0            ;; return k, without acc
  else
    local.get 0
    i32.const -1
    i32.add
    call 0
    local.set 1            ;; acc = fib(k - 1), without acc +
    local.get 0
    i32.const -2
    i32.add
    local.tee 2
    local.set 0
    br 1                   ;; leave the block: on to the loop
  end
  return
end
loop                       ;; as in §5.4
  …
end
unreachable
```

**The effect.** Model geomean 1.063 → 1.052. fib 1.210 → 1.066, binary_trees 1.095 → 1.087. On the board (session 3), however, fib took 1.132 times clang's cycles. The model and the board had agreed on fib before (1.210 and 1.214). §5.9 resolves the disagreement.

### 5.7 Strength reduction of addresses (`sr.ts`)

**The loss.** quicksort spent 64 % of its instructions in the partition. Its scans, `do i++; while (v[i] < pivot);`, cost 7 instructions per iteration in ctk-c's code, because every iteration computes `v + (i << 2)` with a shift and an add. clang walks a pointer instead.

**The idea.** An **induction variable** is a variable that a loop changes by a constant on each iteration, such as `i` in `i++`. An address `X + (i << k)`, with X invariant in the loop, then also changes by a constant, `c << k`, on each iteration. **Strength reduction** replaces the address by a pointer that is updated with that one addition, in place of the shift and the add.

**The pass.** In a loop, an `i32` local i qualifies when:

- the loop writes it exactly once, by `i = i + c` with a constant c, and not inside an inner loop, where it would move once per inner iteration;
- the loop contains at least one address `X + (i << k)` with X invariant and k from 1 to 3, the element sizes 2, 4 and 8; for k = 0 there is nothing to gain;
- **the loop reads i nowhere except in that write and in those addresses.**

For each distinct pair (k, X), the pass makes a fresh local p. The write becomes `i = i + c; p = p + (c << k)`, and each address becomes `local.get p`. p must be set to `X + (i << k)` before the loop. The pass sets it before the **scope**: the outermost loop around this one in which the write is still the only write of i and every X is still invariant. Inside the scope, every occurrence of the address is replaced, not only those in the inner loop. `srOnce` reduces one variable of one loop, then the pass starts again on the new tree, until nothing qualifies.

**Why it is exact.** Before the scope, p = X + (i << k). Inside the scope, the only write of i is the rewritten one, and p's update follows it at once. Shifting and adding are linear modulo 2³², so after both, p = X + ((i + c) << k) again. Nothing can run between the two writes, since `i + c` neither branches nor calls. Everywhere else in the scope, p therefore equals `X + (i << k)`, and X has the same value as before the scope. i itself is kept, because the program may read it after the loop or in a test, as quicksort's `if (i >= j)` does.

**The listing.** A Hoare partition:

```c
int partition(int *v, int lo, int hi) {
  int pivot = v[(lo + hi) / 2];
  int i = lo - 1, j = hi + 1;
  for (;;) {
    do i++; while (v[i] < pivot);
    do j--; while (v[j] > pivot);
    if (i >= j) return j;
    int t = v[i]; v[i] = v[j]; v[j] = t;
  }
}
```

The outer loop, without and with SR (`$0` is `v`, `4` is `i`, `5` is `j`):

```wasm
;; sr off                                ;; sr on
                                         local.get 0
                                         local.get 4
                                         i32.const 2
                                         i32.shl
                                         i32.add
                                         local.set 7          ;; p = v + (i << 2), before the scope
                                         local.get 0
                                         local.get 5
                                         i32.const 2
                                         i32.shl
                                         i32.add
                                         local.set 8          ;; q = v + (j << 2)
loop                                     loop
  loop                                     loop
    local.get 4                              local.get 4
    i32.const 1                              i32.const 1
    i32.add                                  i32.add
    local.set 4         ;; i++               local.set 4          ;; i++
    local.get 0                              local.get 7
    local.get 4                              i32.const 4
    i32.const 2                              i32.add
    i32.shl                                  local.tee 7          ;; p += 4
    i32.add                                  i32.load align=4     ;; v[i]
    i32.load align=4    ;; v[i]              local.get 3
    local.get 3                              i32.lt_s
    i32.lt_s                                 br_if 0
    br_if 0                                end
  end                                      loop                 ;; the j scan, with q -= 4
  loop                  ;; the j scan        …
    …                                      end
  end                                      local.get 4
  local.get 4                              local.get 5
  local.get 5                              i32.ge_s
  i32.ge_s                                 if
  if                                         local.get 5
    local.get 5                              return
    return                                 end
  end                                      local.get 7          ;; the swap reads p and q
  local.get 0                              i32.load align=4
  local.get 4                              local.set 6
  i32.const 2                              local.get 7
  i32.shl                                  local.get 8
  i32.add                                  i32.load align=4
  local.tee 7                              i32.store align=4
  i32.load align=4                         local.get 8
  local.set 6                              local.get 6
  local.get 7                              i32.store align=4
  local.get 0                              br 0
  local.get 5                            end
  i32.const 2
  i32.shl
  i32.add
  local.tee 8
  i32.load align=4
  i32.store align=4
  local.get 8
  local.get 6
  i32.store align=4
  br 0
end
```

The scan loops reduce i and j. The outer `for (;;)` reads i in `i >= j`, but that read does not block anything: the read restriction applies to the loop being reduced, the scan, and the scope only requires the outer loop to contain no other write of i. The swap therefore reads the pointers, and the setup runs once per call of `partition`, not once per round.

**Three versions, and the 12 % that sha256 lost.** The shipped rule is the third version. The diary records the first two:

1. **Version 1 had no read restriction, and its scope was the loop itself.** It applied to seven benchmarks. Against the previous images on the model: quicksort 0.969, jacobi2d 0.983, matmul 0.994, fannkuch 1.002, chacha20 1.013 and sha256 1.116, 12 % slower. In sha256's hot function, the count of `bgeu` instructions, the backend's bounds checks, went from 0 to 14 (`grep -c bgeu` on the profile of `scripts/23-pc-profile.ts`). The cause is the range analysis of §4.2. The schedule loop `for (i = 16; i < 64; i++)` bounds i, so the backend knew the range of every `w[i - 2]`, `w[i - 15]` and so on and had dropped all their checks. A pointer walked in their place has no range the analysis can derive, so the checks came back. The cheaper address arithmetic cost more in checks than it saved.
2. **Version 2 added the restriction**, that the loop read i only in its write and in the addresses. sha256's loop reads i in its condition and is now left alone, as the load-CSE listing of §5.5 shows. Only quicksort changed, and only to 0.989 of version 0. The scans went from 7 to 6 instructions, but the pointers' setup ran once per partition round, 652,454 times at 4 instructions.
3. **Version 3 added the scope.** The setup moved out of the partition's loop, and the swap read the pointers instead of computing `slli; add` twice. quicksort fell to 0.891 of version 0.

A variant that also accepted writes in inner loops was wrong for speed, though not for correctness: quicksort's outer loop got a second pointer equal to the first, both moved in the scan. The README describes the restriction as "a loop whose condition reads i is left alone". The code's condition is broader, as stated above: any read of i in the loop other than its write and the addresses excludes the loop.

**What it does not reach.** fannkuch's flip loop has no `X + (i << k)` to match. Its addresses are `i << 2` with the array's address, 1,064, in the offset field. Its condition `i < j` also reads both indexes.

**The effect.** Model geomean 1.052 → 1.043; quicksort 1.241 → 1.106. On the board, session 4, quicksort went from 1.187 to 1.072, a larger gain than the model's.

### 5.8 Static data, smallest first (`codegen.ts`)

**The loss.** With time left after the passes, C3 compared the profiles of binary_trees and found the largest difference in `bottom_up`, not in `check`. ctk-c's `bottom_up` executed 418.4 million instructions against 355.8 million in clang's, and `check` 185.5 million against 172.5 million. binary_trees allocates its nodes from a bump allocator: `static uint8_t arena[8 MB]` followed by `static size_t arena_top`. ctk-c placed data in declaration order (strings, initialized globals, zero-initialized globals), so `arena_top` lived at `0x800000 + 1024`. Each load and store of it was `lui t6,0x800; add t6,s11; lw` or `sw`. clang's module has it at 1024, `lw a2,1024(s11)`. That is four extra instructions per node allocated, and 9.9 million nodes at n/8.

**The change.** String literals and globals now go into one list, which is stably sorted by size and then placed from address 1024. Among objects of equal size the old order remains: strings, then initialized globals, then zero-initialized ones. Undefined-reference errors still come in the old order, and no test depends on an address.

**Why it is exact.** C gives distinct objects no order in memory. Comparing the addresses of two distinct objects with `<` is undefined, so a program with defined behaviour cannot observe the change. A program that does compare such addresses can now behave differently, which the diary marks for review.

**The listing.** A bump allocator with a 1 MB arena, before the change (7986fbb) and after it:

```c
static unsigned char arena[1 << 20];
static unsigned arena_top;
void *alloc(unsigned n) { void *p = arena + arena_top; arena_top += (n + 7) & ~7u; return p; }
```

```wasm
;; 7986fbb: declaration order          ;; 376ac3e: smallest first
i32.const 0                            i32.const 0
i32.load offset=1049600 align=4        i32.load offset=1024 align=4     ;; arena_top
local.tee 2                            local.tee 2
i32.const 1024                         i32.const 1028
i32.add                                i32.add                          ;; arena + arena_top
local.set 1                            local.set 1
i32.const 0                            i32.const 0
local.get 2                            local.get 2
local.get 0                            local.get 0
i32.const 7                            i32.const 7
i32.add                                i32.add
i32.const -8                           i32.const -8
i32.and                                i32.and
i32.add                                i32.add
i32.store offset=1049600 align=4       i32.store offset=1024 align=4
local.get 1                            local.get 1
return                                 return
```

The offset 1,049,600 needs `lui` and `add` on RV32; 1,024 is an immediate. The listing also shows load CSE: `arena_top` is loaded once and its value reused for the `+=`.

**The effect.** Model geomean 1.043 → 1.037. binary_trees 1.087 → 1.004 on the model and 1.092 → 1.007 on the board (session 5). crc32 moved from 0.964 to 0.965 on the model and stayed at 0.962 on the board. The other images were byte-identical. C3's diary draws the conclusion: "one global in the wrong place cost binary_trees 8%".

### 5.9 TRE computes the new arguments first (`tre.ts`)

**The loss.** After peeling, the model predicted fib at 1.066 of clang's cycles and the board measured 1.132. The profiles of both images showed the reason. The backend's **shrink-wrapping** (`rv32/emit.ts`, phase 5, §8) places the prologue, which saves registers and builds the frame, only before the first block that needs it. Blocks before that run without a frame. clang's fib tests `k < 2` at the entry, before any block that needs the frame, so its base case returns with no saved registers. ctk-c's entry block executed `mv s0,a0`. At each site, `k - 2` was computed after the call `fib(k - 1)`, so k was live across the call and had to sit in a callee-saved register from the entry on. A block that writes a callee-saved register needs the frame, so the entry block needed it, and every call paid for the prologue, base cases included.

**The change.** At each site, `tre.ts` now computes the new arguments before the other terms when that is safe. The condition (`early`) is that every argument is **pure**, an expression of the candidate operations over locals and constants, and that no other term writes a local the arguments read. Then `tmp_i = arg_i` comes before `acc = acc + X`. In fib, `k - 2` is computed before `fib(k - 1)`, and k dies before the call.

**Why it is exact.** The moved arguments read only locals. X cannot change them, because X has no `local.set` or `local.tee` of them and a call cannot write the caller's locals. The arguments cannot trap, so computing them earlier gives the same values and the same behaviour.

**The listings.** fib's WebAssembly at 376ac3e: the site now sets the temporary first, in the peeled copy and in the loop:

```wasm
else
  local.get 0
  i32.const -2
  i32.add
  local.set 2            ;; t = k - 2, first
  local.get 0
  i32.const -1
  i32.add
  call 0                 ;; fib(k - 1)
  local.set 1            ;; acc = fib(k - 1)   (in the loop: acc = acc + fib(k - 1))
  local.get 2
  local.set 0            ;; k = t
  br 1
end
```

The RV32 code the backend makes of it, at the start of the function, before (8de96e5) and after (376ac3e), from `scripts/25-ctk-c-rv32-listing.ts`:

```asm
;; 8de96e5                                  ;; 376ac3e
0:  lw     t6,20(s9)    ; stack limit       0:  c.li   a1,2
4:  c.addi sp,-32                           2:  blt    a0,a1,0xa4   ; k < 2: to c.jr ra
6:  bltu   sp,t6,0xa0   ; stack exhausted   6:  lw     t6,20(s9)    ; the prologue, only now
a:  c.swsp ra,0(sp)                         a:  c.addi sp,-32
c:  c.swsp s0,4(sp)                         c:  bltu   sp,t6,0xa6
e:  c.swsp s1,8(sp)                         10: c.swsp ra,0(sp)
10: c.swsp s2,12(sp)                        …
12: c.swsp s3,16(sp)                        a4: c.jr   ra           ; the base case returns k in a0
14: c.mv   s0,a0        ; k, live across the call
16: c.li   a0,2
18: blt    s0,a0,0x90   ; k < 2, after five saves
```

Before the change, a base case executed the stack check, five saves, a move of k, the test, a move back and an epilogue with five restores. After it, a base case executes three instructions. The full listings, not shown, contain four calls where the module has two; my reading is that this is the backend's inlining of one level of direct recursion (phase 5, §7). The [[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive|phase 6]] backend solved the same problem from the other side: it splits values defined in the entry block at the entry's branch (phase 6, §4). That work is on R5's branch and not in C3's tree. C3 reached the same shape for ctk-c's modules from the producer.

**The effect.** fib 1.066 → 0.971 on the model and 1.132 → 0.970 on the board (session 6). The profile showed 36.50 million instructions against clang's 38.58 million, at n/8. The model geomean went from 1.037 to 1.029. The diary's explanation of the earlier disagreement is that the model charged ctk-c's prologue stores and loads less than the board does. With the frame gone from the base cases, the difference disappeared.

### 5.10 The table per benchmark

The model's ratio of ctk-c's cycles to clang's, at n/8, as each change was added (the README's table, which my recomputation from `various/c3-model/` reproduces). The last column is the ratio of retired instructions, before and after.

| benchmark | clang Mcycles | start | CSE | reassoc | LICM | TRE | loads | peel | SR | data | args | instructions |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| fib | 40.96 | 1.491 | 1.491 | 1.491 | 1.491 | 1.210 | 1.210 | 1.066 | 1.066 | 1.066 | 0.971 | 1.488 → 0.946 |
| sieve | 1375.04 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.036 | 1.285 → 1.285 |
| matmul | 170.86 | 1.094 | 1.088 | 1.109 | 1.037 | 1.037 | 1.037 | 1.037 | 1.037 | 1.037 | 1.037 | 1.890 → 1.345 |
| nbody | 39.07 | 0.992 | 0.992 | 0.992 | 0.992 | 0.992 | 0.993 | 0.993 | 0.993 | 0.993 | 0.993 | 0.969 → 0.972 |
| mandelbrot | 94.03 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 1.018 | 0.975 → 0.975 |
| fannkuch | 121.57 | 1.728 | 1.381 | 1.351 | 1.351 | 1.351 | 1.351 | 1.351 | 1.351 | 1.351 | 1.351 | 1.717 → 1.335 |
| sha256 | 42.18 | 1.444 | 1.283 | 1.131 | 1.131 | 1.131 | 1.051 | 1.051 | 1.051 | 1.051 | 1.051 | 1.448 → 1.062 |
| chacha20 | 54.63 | 0.935 | 0.900 | 0.893 | 0.880 | 0.880 | 0.871 | 0.871 | 0.871 | 0.871 | 0.871 | 0.987 → 0.923 |
| crc32 | 46.40 | 1.137 | 1.137 | 1.137 | 0.964 | 0.964 | 0.964 | 0.964 | 0.964 | 0.965 | 0.965 | 1.136 → 0.964 |
| quicksort | 52.65 | 1.365 | 1.294 | 1.241 | 1.241 | 1.241 | 1.241 | 1.241 | 1.106 | 1.106 | 1.106 | 1.397 → 1.077 |
| xorshift64 | 43.75 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 | 1.029 → 1.029 |
| jacobi2d | 57.19 | 1.067 | 1.042 | 1.033 | 1.012 | 1.012 | 1.012 | 1.012 | 1.012 | 1.012 | 1.012 | 1.669 → 1.105 |
| binary_trees | 725.96 | 1.279 | 1.262 | 1.269 | 1.269 | 1.178 | 1.095 | 1.087 | 1.087 | 1.004 | 1.004 | 1.400 → 1.030 |
| **geomean** | | **1.181** | **1.138** | **1.123** | **1.100** | **1.076** | **1.063** | **1.052** | **1.043** | **1.037** | **1.029** | **1.305 → 1.072** |

Three rows did not move: sieve, mandelbrot and xorshift64. sieve executes 1.285 times clang's instructions but spends its time in PSRAM misses, and the other two were within 3 % from the start. matmul and jacobi2d still execute a third and a tenth more instructions than clang's code, but spend most of their cycles in the `f64` helpers, so their cycles are within 4 %.

## 6. On the board

The final board table, from the README, which my recomputation from `various/c3-board/` reproduces. It is Mcycles at 360 MHz, the median of 5 timed calls at the full P4 `n`, with both modules through the same backend with bounds checks. Native is gcc -O2 from R3's run (`apps/wasm/bench/results/2026-12-06-picocalc-p4.json`). Each row's two producer columns come from one session: fib from session 6, quicksort from session 4, binary_trees and crc32 from session 5, the others from session 3.

| benchmark | native | clang → ours | ctk-c → ours | ctk-c / clang |
|---|--:|--:|--:|--:|
| fib | 365.5 | 306.7 | 297.6 | 0.970 |
| sieve | 1538.9 | 1566.6 | 1614.5 | 1.031 |
| matmul | 317.2 | 315.1 | 318.8 | 1.012 |
| nbody | 350.3 | 360.3 † | 354.2 | 0.983 † |
| mandelbrot | 391.0 | 373.5 | 393.9 | 1.054 |
| fannkuch | 392.3 | 489.6 | 674.9 | 1.379 |
| sha256 | 355.0 | 335.6 | 352.1 | 1.049 |
| chacha20 | 357.3 | 441.8 † | 380.0 | 0.860 † |
| crc32 | 352.9 | 371.0 | 357.0 | 0.962 |
| quicksort | 360.0 | 450.4 | 482.7 | 1.072 |
| xorshift64 | 361.3 | 351.3 | 361.3 | 1.029 |
| jacobi2d | 363.5 | 366.8 | 373.2 | 1.017 |
| binary_trees | 365.4 | 705.9 | 711.2 | 1.007 |
| **geomean, over native** | 1.00 | **1.089 †** | **1.119** | **1.027** |

Every checksum equalled the host's. Over the phase, the board's geomean of ctk-c over clang went from 1.178 before C3 to 1.144 with CSE and 1.121 with constants outward (session 1). It reached 1.074 with the first four passes (session 2), 1.054 with load CSE and peeling (session 3), 1.046 with SR (session 4), 1.040 with the data layout (session 5) and 1.027 with TRE's argument order (session 6). By that measure ctk-c's module is the faster one for fib, chacha20, crc32 and nbody.

> [!warning] † A probable backend regression in the clang → ours column
> The coordinator found that C3's backend runs two of clang's modules slower than R4's backend did. In the phase 5 report's table (R4, §12.1), clang → ours takes 362.7 Mcycles for chacha20 and 357.4 for nbody. C3's sessions measured 441.8 and 360.3, which is 21.8 % and 0.8 % more. The other 11 benchmarks are identical to within 0.1 Mcycles. The only backend code that differs between R4's branch and C3's tree is `regalloc.ts`, changed by C2's register-allocator fix 8f0b862 (section 1.2). The coordinator infers that 8f0b862 very probably costs chacha20 on RV32. That is an inference from the two tables, not a measurement, and a separate agent is checking it while fixing the allocator. Three consequences follow:
> - The ctk-c / clang ratios compare two producers through the same backend, so they remain valid as a comparison of producers.
> - chacha20's 0.860 carries the regression. Whatever 8f0b862 does to clang's chacha20 module it may do differently, or not at all, to ctk-c's, so the ratio on R4's backend is not known. nbody's 0.983 carries the smaller difference.
> - The over-native figures of the clang column carry it too. With R4's values for chacha20 and nbody, clang → ours would be 1.072 times native rather than 1.089, which is phase 5's figure.
>
> The same caveat applies to C3's other board tables, including session 1's, and to the statement that ctk-c's module beats clang's on chacha20.

## 7. The gates

C3's brief required every change to be checked for wrong code before it counted. The gates, as the diary records them:

- **apps/c's tests in both modes.** `npm test` runs every test file twice, once normally and once with `TK_CHECKS=1`, which turns on the toolkit's internal checks. There were 124 tests, and 126 from SR on. The new test program `test/programs/passes.c` (85 lines) exercises the shapes the passes rewrite, each with an edge where a wrong rewrite would show. For TRE it has fib, `tri`, and a 64-bit `tri64` with `+ n + 1` after the call. For SR it has a Hoare partition and sort, an index read after its loop, a negative step over `short`s, and a step of 3 over `double`s (k = 3, `p += 24`). LICM and CSE get a stencil over a two-dimensional array, and load CSE a store between two loads of one address. Its expected output comes from clang (`scripts/02-expected-from-clang.ts`). Like all of C1's programs, it runs structured, with `--goto-all` and at -O0.
- **c-testsuite**, natively and, from the commit of the first four passes on, on rv32emu: 217 each.
- **GCC's torture tests**, natively, with 1,455 required to pass, and from 80a5618 (Step 16) on also on rv32emu, at 1,453.
- **The checksums.** Every model run compares each benchmark's checksum with clang's, and every board run compares it with the host's.
- **The library on the board**, 14 of 14, in sessions 1 to 5.

| change | apps/c tests | c-testsuite | torture | other |
|---|--:|---|---|---|
| merge (c6cac21) | (in `80-gates.sh`) | – | – | spec suites on five engines |
| CSE (Step 7) | 124 | native 217 | native 1,455 | |
| reassoc, LICM (Steps 9, 10) | 124 | – | – | |
| TRE (Step 11) | – | – | – | a test program, same output at -O0 and -O1 on three engines |
| the four passes and the 00219 refusal (84320e9) | 124 | native 217, rv32emu 217 | native 1,455 | builtin-types-compatible-p: abort → refused |
| load CSE (8725591) | 124 | 217, 217 | native 1,455 | |
| peeling (8de96e5) | 124 | 217, 217 | native 1,455 | the TRE test program on three engines |
| torture on rv32emu (80a5618) | – | – | rv32emu 1,453 | the two backend crashes |
| SR (2f26564) | 126 | 217, 217 | 1,455, 1,453 | `passes.c` added |
| data layout (95238ce) | 126 | 217, 217 | 1,455, 1,453 | |
| TRE arguments first (a380364) | 126 | 217, 217 | 1,455, 1,453 | |

One gate run had to be thrown away. The corpus runners' child processes compile from the live sources, and `tre.ts` changed while the run of Step 13 was going. C3 stopped the run (`TaskStop`, then `pgrep -af` showed nothing left) and restarted it on the final code. For the same reason, load CSE was written in a scratch copy while a gate run used the tree, and installed afterwards.

## 8. What remains

C3's diary ranks the remaining work by expected gain (Steps 19, 21 and 23):

1. **fannkuch, 1.379.** The flip loop is 20 instructions in ctk-c's code against 14 in clang's. The rest is the backend's, in C3's reading. For each check it computes the bound of a fixed offset, `s10 - 1060`, again, although that bound does not change in the loop. For the store after a load it computes the machine address `s11 + x` again. SR does not apply, since the condition reads both indexes (§5.7). Phase 6's backend work, "native addresses as machine values" and "checks implied by an earlier fast test", addresses this kind of cost and took clang's fannkuch module from 1.25 to 1.03 times native (phase 6). It is on R5's branch and was not measured with ctk-c's modules.
2. **quicksort's insertion sort, inside 1.072.** It loads `v[j]` twice an iteration. Reusing the load across the loop's back edge, which clang gets from loop rotation, would remove one (§5.5).
3. **The two RV32 backend crashes,** 20021120-1 and pr55875, with `scripts/26-rv32-backend-failures.ts` as their test (§2.6). A separate fix is in progress.
4. **Qualifiers in ctk-c's types.** They would make `_Generic` and `__builtin_types_compatible_p` exact instead of refusing (§2.5), and would let CSE and the byte-store rewrites respect `volatile`.

Two further gaps from the diary are smaller. mandelbrot (1.054) and sha256 (1.049) are the next largest ratios, and the sources do not analyse them. LICM does not limit how many values it hoists (§5.3). fib and binary_trees, which the diary's Step 19 still listed, are now at or below parity.

## Inconsistencies in the sources

- **Constant hoisting in the backend.** C3's diary, Step 10, says "apps/wasm does not hoist anything out of loops" and "the backend has no constant hoisting". C3's tree contains `apps/wasm/src/rv32/hoist.ts` (R4's 437cb38, an ancestor of 376ac3e), which moves `i32` constants outside the immediate range out of call-free loops (phase 5, §4). The diary's examples are consistent with that pass's limits rather than with its absence: matmul's loops contain `f64` helper calls, and crc32's constant sat in an access's offset field. Section 4.3 gives this reading, labelled as mine.
- **clang's board figures against R4's.** The diary, Step 8, says the board's cycle counts for clang's modules "equal R4's last session to 0.1 Mcycles (sha256 335.6, fannkuch 489.5), so the numbers are comparable with R4's table". That holds for 11 benchmarks, but chacha20 (441.8 against 362.7) and nbody (360.3 against 357.4) differ (section 6).
- **SR's restriction.** The README and `tasks.md` describe it as applying to "loops whose condition does not read the index". `sr.ts` (and its header) excludes any loop that reads the index anywhere other than in its single write and in the reduced addresses, condition or not.
- **The "CSE" column of the model table.** The README presents CSE as the first cumulative step (1.138). That column was measured at Step 13 with the final, round-based CSE of arithmetic (`05-ctkc-cse-only-div8.json`), not with the version that was current at Step 7 (sha256 1.311 there against 1.283 in the column). The board's session-1 "+cse" set (1.144) was that earlier version.
- **The coordinator's diary.** The brief lists it as a source for C3, but at 376ac3e it has only Steps 1 to 3, which end before C3. It mentions C3 only as the plan.

## Open questions

- Does 8f0b862 cost chacha20 on RV32, and why would a fix for jumps that pass many spilled values change a module that compiled correctly before? If it does, what is ctk-c's chacha20 ratio on the fixed backend?
- How much of fannkuch's 1.379 does phase 6's backend (R5) remove for ctk-c's module? R5's changes target exactly the costs C3 found there, but nobody has run ctk-c's images on R5's backend.
- Should LICM hoist `i * c` with an immediate-sized c on RV32, where the multiply needs the constant in a register? The worth rule treats it as cheap.
- Could the read restriction of SR be relaxed when the backend's range analysis would not have removed the checks anyway? The rule is a proxy for "the backend bounds this index", and it costs nothing only as long as the two coincide.

## Near-term next steps

From the sources, in their order:

- the backend: fannkuch's check bound and machine address (in R5's work), and the two crashes;
- load reuse across a loop's back edge, for quicksort's insertion sort;
- qualifiers in ctk-c's types.

## Key points

- A C program reaches the ESP32-P4 through two compilers, ctk-c to WebAssembly and apps/wasm's backend to RV32. Each place that runs the result needs a WASI host. The emulator reuses the interpreter's host through a memory callback, and the firmware has eight WASI functions in an instance of their own.
- To measure a producer, hold the engine fixed and use an instrument without noise. The deterministic cycle model judged every change, and the board checked groups of them. The two agreed within 0.3 % on every geomean measured on both.
- A producer's passes should be written for what the engine does with its module. apps/wasm makes locals into SSA values, so a shared expression becomes a shared value and checks merge. Its check passes match addresses by shape, so constants belong at the top. Its range analysis needs indexes, so a pointer walk must not replace an index the loop's condition bounds.
- Every rewrite was exact, for WebAssembly or for C, and was gated by the tests in both modes, c-testsuite, the torture tests on two engines, and the checksums on the model and the board. The one behaviour that changed, stack exhaustion under TRE, is outside what C defines.
- Small producer choices outside the passes mattered as much as the passes did. One global placed after an 8 MB array cost binary_trees 8 %, and the order of two independent computations decided whether fib's base case needed a frame.

## Project files

- `apps/c/src/`: `rv32emu.ts` (`runRv32Emu`, `BOARD_LAYOUT`), `wasi.ts` (`wasiHost`, `bindBytes`), `cli.ts` (`--engine rv32emu`), `opt.ts` (`reassocRules`, `PassOptions`, `optimize`), `cse.ts` (`cseFunction`, `cseRound`, `keyOf`, `eraseOrphans`), `licm.ts` (`regroup`, `hoist`, `invariant`, `loopsOf`), `tre.ts` (`treFunction`, peeling, `early`), `sr.ts` (`srOnce`, `reduce`), `codegen.ts` (static data, smallest first), `sema.ts` (`innerQuals`, `topQualified`, `qualsKnown`, `_Generic`).
- `apps/c/test/rv32emu.test.ts`; `apps/c/test/programs/passes.c` with `passes.expected`.
- `apps/wasm/src/index-rv32.ts` (the subpath export `@go-go-golems/ctk-wasm/rv32`); `apps/wasm/p4/firmware/main/wasmrt.c` (section "WASI preview1 for ctk-c's commands", `cmd_wasi`, `cmd_wasi_in`, `cmd_call`); `apps/wasm/p4/host/wasi.ts` (`runWasiOnBoard`).
- `apps/c/README.md`: "Passes", "On RV32, against clang (C3)", "Known gaps".
- CTK-008 ticket (`ttmp/2026/12/05/CTK-008--…`): `log/04-diary-rv32-path-and-module-quality.md` (C3, Steps 1–23); `tasks.md` (section C3); `scripts/20-bench-images.ts`, `21-board-wasi.ts`, `22-board-bench.ts`, `23-pc-profile.ts`, `24-board-table.py`, `25-model-table.py`, `26-rv32-backend-failures.ts`; `various/c3-model/` (model runs 00–10) and `various/c3-board/` (board sessions, files 01–12).
- CTK-007's `scripts/80-gates.sh`, `81-model-bench.ts` and `72-r3-firmware.sh`, and the R4 table in `apps/wasm/bench/results/2026-12-06-picocalc-p4-ours-r4.md`.
- This report's own scripts, in CTK-006 (`ttmp/2026/12/05/CTK-006--…/scripts/`): `23-ctk-c-scratch-c3.sh` (ctk-c from a `git archive` copy that includes `packages/rv32`), `24-ctk-c-pass-listing.ts` (a listing with chosen passes off), `25-ctk-c-rv32-listing.ts` (the RV32 code of a ctk-c module). Its diary is `log/10-diary-c-compiler-report-part-2.md`.
