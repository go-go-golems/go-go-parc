---
title: "No exception poll where none can be pending: imports that cannot throw, checked at link time, and ours back to 0.998 of pre-EH main"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-039/exn-poll
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/38
tickets: [CTK-039, CTK-032, CTK-042]
tags: [compiler-toolkit, wasm, exception-handling, native-backend, runtime, benchmarks, performance, project-report]
status: open
---

# No exception poll where none can be pending

PR #38 (CTK-039, branch `ctk-039/exn-poll`, head c66259a) removes a slowdown that PR #35 introduced. PR #35 added WebAssembly exception handling to `apps/wasm` and lowered it to ordinary control flow: after a call that can end with an exception pending, the caller tests whether one is pending and, if so, branches to its handler. Natively that test is a call into the runtime library. PR #35 placed it after every `call_indirect` and after every call that can reach an import, in every module, whether the module uses exceptions or not. The benchmark programs throw nothing, yet micropython-nothrow executed 101,887,829 of these tests per run and became 1.53 times slower, and the `ours` build as a whole slowed by a geometric mean of 1.038 over 39 workloads.

The PR makes two changes. The first lets the embedder, the program that compiles a module and supplies its imports, state at compile time that none of the module's imports can throw (`importsThrow: false`). The translator then places a test only where the module's own `throw`, `throw_ref` or `rethrow` can reach. A module that throws nothing gets no test at all, and its functions compile to the code they compiled to before PR #35. The statement is recorded in the compiled module, and the native runtime refuses to link such a module to any function that is not a host function, so a wrong statement becomes a link error instead of a lost exception. The second change removes garbage-collector root stores from micropython-nothrow, a program that never collects. PR #35's last commit had added them, and they were the 11 % that remained once the tests were gone. Against pre-EH main 9f3b7f5, the branch's `ours` build now has a geometric mean of 0.998 over 39 workloads, and clang, the control, 0.998 over 40.

The PR has nine commits. Two change the compiler, runtime and build configuration (a9f96c6 and 6232b43), one changes a comment (f311346), and the other six add the ticket's design document, diary, scripts and timing results. Outside `ttmp/` it changes 20 files (+290 −47). It was opened at 01:39 UTC on 2026-12-09 and is not merged.

Section 1 defines the terms. Section 2 explains what the pending-exception test is and why it cost what it cost. Section 3 follows the investigation that confirmed the cause. Sections 4 to 6 present the design, the change to micropython-nothrow's build and the API change. Section 7 explains why the alternative PR #35 had proposed, an inlined test, was not built. Sections 8 and 9 give the gates and the speed measurement, and section 10 lists what is left.

**Headline numbers:**

| | |
|---|---|
| the slowdown (PR #35, r1454 over r1379) | `ours` geometric mean **1.038** over 39 workloads, clang 1.009; micropython-nothrow 1.534, embench/wikisort 1.343, chibicc 1.190, embench/picojpeg 1.116 |
| tests executed per run, counted | micropython-nothrow 101,887,829; chibicc 18,243,561; picojpeg 16,573,391; wikisort 7,203,610 |
| time lost per test | 4.6, 4.8, 4.9 and 3.3 ns in those four programs |
| experiment with the tests removed (r1545 over r1538) | `ours` 1.025 over 7 workloads; every workload 1.000 to 1.031 except micropython-nothrow, 1.113 |
| after this PR (r1672 over r1661, 40 workloads, 5 rounds) | `ours` **0.998** over 39, clang 0.998 over 40; micropython-nothrow 0.988, wikisort 0.975, chibicc 1.013, picojpeg 0.996 |
| `pr` gate | r1607 PASS after 19:13: 5,989 items, 5,979 run (5,834 passed, 145 known failures), 10 already proven; native only |
| `test` gate | r1595 PASS after 6:41: 803 items |
| runtime ABI | 3 → 4; descriptor feature bit 2, `CTKW_F_NOTHROW_IMPORTS` |
| what is left | `micropython/micropython`, the one timed workload that throws: `ours` 6,350 ms against clang's 1,972 ms (3.22×), 305,032,994 tests in one untimed run |

> [!summary]
> - **The test after a call was a runtime call.** PR #35 lowered exceptions so that a callee leaves an exception pending in a thread-local variable and returns normally, and the caller tests that variable. Natively the test is `call ctkw_exn_pending@PLT`, which clobbers every caller-saved register, and it cost about 4.6 to 4.9 ns per execution in three unrelated programs.
> - **Most of those tests were unnecessary.** Whether an import can throw depends on what it is linked to, which the translator cannot see, so PR #35 assumed every import could throw. ctk-c's WASI host links only C functions, which cannot throw.
> - **The embedder now says what the translator cannot see, and the runtime checks it.** Under `importsThrow: false` only the module's own throws seed the analysis, and `ctkw_instantiate` refuses to link a function of another compiled module. A wrong statement fails at link time.
> - **micropython-nothrow lost root stores that protected nothing.** It never collects, so the `-fgc-roots` stores that PR #35's last commit gave it only cost time. The flag now applies to the two MicroPython programs that do collect.
> - **The result is the pre-EH code.** The benchmark programs compile, function for function, to what they compiled to on 9f3b7f5, and `ours` measures 0.998 of it.

The report on PR #35 explains the exception-handling lowering in full, and its section 10 is the measurement this PR starts from: [[PROJECT REPORT - compiler-toolkit - Wasm Exception Handling Lands - Final and Legacy Forms on Three Engines, Exception Records Reclaimed Mid-Call, and a Poll Cost Still to Pay - A Technical Deep Dive]]. The gate's job database, which recorded the killed timing jobs of section 9.2, is described in [[PROJECT REPORT - compiler-toolkit - gated's Job Database - Every Job's CPU and Memory in SQLite, and Jobs That Use a Third of the Threads They Are Given - A Technical Deep Dive]]. The scheduler change requested together with this ticket, overcommit in the gate (CTK-040), is in [[PROJECT REPORT - compiler-toolkit - gated Overcommit - Jobs Charged Their Measured Bursts, Memory Planned, and Quiet Timing That Follows the Measurement - A Technical Deep Dive]].

## 1. The vocabulary

- A WebAssembly **module** declares **imports**, the functions, tables, memories, globals and tags it receives when it is instantiated, and **exports**, the ones it offers. The **embedder** is the program that compiles the module and supplies its imports. ctk-c's WASI host is an embedder that supplies only its own C functions.
- A **host function** is an import implemented by the embedder in C. The alternative is a function exported by another compiled module. In the native runtime both are `ctkw_func` objects; a host function's `inst` field is null, and a compiled function's points to the instance it belongs to.
- **mid** is the toolkit's SSA intermediate representation. `apps/wasm/src/translate.ts` translates Wasm into mid; the interpreter evaluates mid, and the x86-64 and AArch64 backends in `packages/backend` compile it to machine code linked against the runtime library `libctkwasm.so` (`apps/wasm/src/native/runtime.c`).
- A **pending exception** is an exception that has been raised and not yet caught. The native runtime keeps it in a thread-local pointer. The **poll**, or pending-exception test, is the test of that pointer after a call; this report uses both names.
- The benchmark **builds**: **clang** is a C program compiled natively by clang -O2; **ours** is the same C compiled by clang to wasm32 and then by apps/wasm's backend; **ctkc** is the C compiled by the toolkit's own C front end (ctk-c) to mid and then by the same backend. Only `ours` passes through `translate.ts`, so only `ours` carries polls.
- **Timing** runs through tools/bench on uu, an AMD Ryzen 9 3950X, measuring on its reserved CPU 15 for five rounds. Each workload's figure is the median of its rounds, and two runs are compared by the **ratio of medians**, later over earlier, per workload, summarized by the geometric mean. clang's binaries are the same on every tree, so clang's ratio measures how the machine moved between the runs; it is the **control**. A cell's **spread** is how far its rounds range, relative to its median.
- A **gate request** (`r1607`) is a request to gated, the gate server on uu and bling; a request is carried out by one or more **jobs** (`j1662`). A `test` request runs the tests a change reaches, a `pr` request every gate a pull request must pass, and a `timing` request one tools/bench run.

## 2. The pending-exception test

### 2.1 Why the lowering needs one

A native implementation of exceptions must decide how control gets from the frame that raises to a handler several frames above it. One design records, for every range of instructions, how to restore its frame and where its handler is, in unwind tables, and a runtime walks the stack with them when something is thrown. The other design, which PR #35 chose, stores the exception in a variable and has each frame leave by an ordinary return. A function whose exception is not handled locally returns from its `uncaught` block with placeholder results, and the exception stays pending.

The second design has a requirement the first does not. The caller cannot tell from the return itself whether the call completed or an exception is pending; the returned values are the same placeholders either way. It must therefore read the pending state after every call that could have ended with an exception, and branch to its own handler, or to its own `uncaught` block, if one is there. A call that is not tested but could leave an exception pending would continue as if it had returned normally, use a placeholder as its result, and lose the exception. The design is correct only if every such call is tested, and it costs time in proportion to the number of tested calls executed.

### 2.2 The poll in mid and in machine code

The translator emits the test with `checkCall` (`apps/wasm/src/translate.ts`), unchanged by this PR:

```ts
checkCall(): void {
  const b = this.b;
  const noException = b['ref.is_null'](b['exn.pending']());
  const next = this.ssa.newBlock('call_ok');
  b.br(noException, next.to(), this.exceptionTarget().to());
  this.ssa.edgesOut();
  this.ssa.seal(next);
  b.at(next);
}
```

The call's block ends with a conditional branch: to a new block `call_ok` when the pending exception is null, and otherwise to the exception target, the innermost handler's `dispatch` block or the function's `uncaught` block. Both native backends select `exn.pending` as a call into the runtime, with the same line in `packages/backend/src/x64/select.ts` and `a64/select.ts`:

```ts
op('exn.pending', (_v, b) => rtcall(b, 'ctkw_exn_pending', [], 'g'));
```

The function it calls does one load:

```c
static __thread ctkw_exception *pending_exception;

ctkw_exception *ctkw_exn_pending(uint8_t *ctx) {
  (void)ctx;
  return pending_exception;
}
```

### 2.3 What the call costs

The work of `ctkw_exn_pending` is a single load; the cost is in calling it. The diary lists what the generated code does around it, and the design document adds the runtime side:

- **The call goes through the PLT.** `libctkwasm.so` is a shared library, so compiled code calls `ctkw_exn_pending@PLT`, an indirect jump through the procedure linkage table into the library.
- **The variable is thread-local in a position-independent library.** `pending_exception` is a `static __thread` of a library built with `-fPIC`; the design document describes the access as general-dynamic TLS.
- **Every caller-saved register is clobbered.** Under the calling convention, a callee may overwrite the caller-saved registers (on x86-64 System V: `rax`, `rcx`, `rdx`, `rsi`, `rdi`, `r8` to `r11` and every `xmm` register). The poll immediately follows another call, whose result arrived in a caller-saved register. That result, and every other value live across the poll, must therefore sit in a callee-saved register or a stack slot.
- **The pinned memory size is reloaded after it.**
- **The block is split.** The conditional branch ends the block and starts `call_ok`, so the code after every polled call begins a new block.

None of this depends on whether an exception was ever raised. The cost is paid on the normal path, by every polled call that executes.

### 2.4 Which calls PR #35 polled

Polling every call would charge every call. PR #35 narrowed the set with a walk of the call graph, `throwingFunctions`, which before this PR read:

```ts
/** Follow direct calls backwards from functions that may originate or import an exception. */
function throwingFunctions(m: WasmModule, imports: number): Set<number> {
  const callers: number[][] = Array.from({ length: imports + m.codes.length }, () => []);
  const work = Array.from({ length: imports }, (_, i) => i);
  m.codes.forEach((code, i) => {
    const func = i + imports;
    for (const ins of code.body) {
      if (ins.op === 'call' || ins.op === 'return_call') callers[ins.x!].push(func);
      else if (ins.op === 'call_indirect' || ins.op === 'return_call_indirect' || ins.op === 'throw' || ins.op === 'throw_ref' || ins.op === 'rethrow') work.push(func);
    }
  });
  const result = new Set<number>();
  for (let i = 0; i < work.length; i++) {
    const func = work[i];
    if (result.has(func)) continue;
    result.add(func);
    for (const caller of callers[func]) work.push(caller);
  }
  return result;
}
```

The walk starts from its **seeds**: every imported function, because an import might be another module's function that throws, and every function containing an indirect call or a throw. It then adds, transitively, every function that calls a marked function directly. A direct `call` to a marked function is polled, and every `call_indirect` is polled, because a table entry can name a function the walk cannot see.

For a WASI program, the seeds catch almost everything. Its I/O goes through imports (`fd_write` and the like), so every function from which a chain of direct calls reaches I/O is marked. Every function that calls through a function pointer is a seed itself, and every function that calls it directly is marked in turn. The diary counted what the translation produced for the benchmark modules with `scripts/02-count-polls.ts`, which decodes, validates and translates a module and counts calls marked `eh`, `call_indirect`s and `exn.pending` values:

```
chibicc/chibicc/ours.wasm: 401 functions, 17 imported; tags 0, throws 0, uses EH false; calls 3406 (eh 1704), call_indirect 44, exn.pending 1748
coremark/coremark-2k-performance/ours.wasm: 105 functions, 8 imported; tags 0, throws 0, uses EH false; calls 330 (eh 134), call_indirect 14, exn.pending 148
doom/doom/ours.wasm: 842 functions, 18 imported; tags 0, throws 0, uses EH false; calls 4397 (eh 2875), call_indirect 75, exn.pending 2950
embench/huffbench/ours.wasm: 33 functions, 3 imported; tags 0, throws 0, uses EH false; calls 51 (eh 13), call_indirect 0, exn.pending 13
embench/picojpeg/ours.wasm: 41 functions, 3 imported; tags 0, throws 0, uses EH false; calls 78 (eh 35), call_indirect 49, exn.pending 84
embench/wikisort/ours.wasm: 41 functions, 3 imported; tags 0, throws 0, uses EH false; calls 60 (eh 18), call_indirect 4, exn.pending 22
micropython/micropython-nothrow/ours.wasm: 1602 functions, 23 imported; tags 0, throws 0, uses EH false; calls 6631 (eh 5591), call_indirect 354, exn.pending 5945
zlib/zbench/ours.wasm: 120 functions, 10 imported; tags 0, throws 0, uses EH false; calls 360 (eh 113), call_indirect 28, exn.pending 141
```

Every module has no tag and no throw, and every module has polls. In micropython-nothrow, 5,591 of 6,631 direct calls are polled, and with its 354 indirect calls that makes 5,945 polls in the code (no handler exists, so no `dispatch` block reads the pending exception). The same script found zero polls in all thirteen kernels.

## 3. Finding the cause

### 3.1 The slowdown as PR #35 measured it

PR #35 timed its branch against main before merging: r1379 on 9f3b7f5 and r1454 on 9fb10f8, 40 workloads in the builds clang, ours and ctkc, five rounds each. clang moved by 1.009, ctkc by 1.006 and `ours` by 1.038. The report on PR #35 called the poll the likely cause and noted that no profile had isolated its share. CTK-039's brief set the goal: `ours` back within noise of 9f3b7f5, exception handling exactly as correct as before, and the gates run natively only (no interpreter, no RV32 emulator).

The ticket's `scripts/01-compare.py` (ratios of medians per build, and their geometric mean) reproduces the measurement from the two result files:

```
$ python3 scripts/01-compare.py results/eh-base-9f3b7f5.json results/eh-final-9fb10f8.json --show 0.03
clang: geomean 1.009 over 40 workloads
ctkc: geomean 1.006 over 40 workloads
ours: geomean 1.038 over 39 workloads
    1.534  micropython/micropython-nothrow               880126781.0 1350315107.0   spread 0.01 0.01
    1.343  embench/wikisort                              68964054.0 92611334.0   spread 0.05 0.03
    1.190  chibicc/chibicc                               458890176.0 545894936.0   spread 0.01 0.03
    1.116  embench/picojpeg                              702088111.0 783237013.0   spread 0.01 0.05
    1.078  embench/nbody                                 13052175.0 14068937.0   spread 0.11 0.11
    1.062  embench/huffbench                             467195095.0 496195077.0   spread 0.01 0.05
    1.053  kernel/fib                                    808174820.0 850751487.0   spread 0.12 0.13
    1.043  doom/doom                                     1084259237.0 1131109306.0   spread 0.00 0.00
```

The two numbers after each workload are the medians in nanoseconds, earlier then later. `ours` has 39 cells instead of 40 because `micropython/micropython` failed on both trees (section 9.1).

### 3.2 What else PR #35 changed on the `ours` path

Before measuring anything, the diary read `git diff 9f3b7f5 7f56903` for everything that could cost time in a module that throws nothing, and found four candidates:

1. **The poll**, as section 2 describes it.
2. **The `eh` attribute on calls**, which stops mid's inliner (`inline.ts` skips a call with `v.attrs.eh`). This does not apply to `ours`: `compileMid` runs legalize, hoist, vectorize, unroll and retdup and never `optimizeMid`, so no inlining happens to clang's modules.
3. **GC root stores in MicroPython's `ours` build**, which PR #35's last commit, b9110ee, introduced (section 3.5).
4. **Array entries** for every `ref.func` and element-segment target, and the descriptor's tags: code size, not time.

The kernels settled one question without timing. They have no polls, and their generated assembly differs between 9f3b7f5 and 7f56903 only in the descriptor's data (the ABI version 1 → 3, the C-exports bit, the tag fields). Their code is byte-identical, so their movement in r1454 against r1379 (kernel/fib 1.05, kernel/matmul 1.04) is noise.

### 3.3 Counting the polls a run executes

A static count says where the polls are, not how often they run. To count executions without changing the compiler, the diary interposed `ctkw_exn_pending` with `LD_PRELOAD` (`scripts/03-count-pending.c`):

```c
static unsigned long long polls;
void *ctkw_exn_pending(uint8_t *ctx) { (void)ctx; polls++; return 0; }
__attribute__((destructor)) static void report(void) {
  if (!polls) return;
  const char *out = getenv("COUNT_PENDING_OUT");
  FILE *f = out ? fopen(out, "a") : stderr;
  ...
  fprintf(f, "%llu polls: %s\n", polls, cmd);
```

Compiled code reaches `ctkw_exn_pending` through the PLT, which the dynamic linker binds to the first definition it finds; with `LD_PRELOAD` that is the interposer's. The interposer counts and returns null, meaning no exception is pending. That is correct only for programs that never throw, which the benchmark modules are. The first version wrote its count to stderr and printed nothing, because the benchmark runner captures the programs' stderr; the second appends a line to the file `$COUNT_PENDING_OUT`. One untimed `bench.ts check` run on the laptop produced:

```
268 polls: ctkc-wasi …/coremark-2k-performance/ours.so coremark-2k-performance
5 polls: ctkc-wasi …/embench/huffbench/ours.so huffbench
16573391 polls: ctkc-wasi …/embench/picojpeg/ours.so picojpeg
7203610 polls: ctkc-wasi …/embench/wikisort/ours.so wikisort
148 polls: ctkc-wasi …/zlib/zbench/ours.so zbench 8192 5
18243561 polls: ctkc-wasi --env SOURCE_DATE_EPOCH=0 …/chibicc/chibicc/ours.so chibicc -cc1 -Isys
101887829 polls: ctkc-wasi …/micropython/micropython-nothrow/ours.so micropython-nothrow perfbenc…
check: 16 of 16 cells equal clang's results (8 workloads × 2 builds)
```

Doom wrote no line, possibly because it ends with `_exit`, which skips destructors; the diary did not pursue it, since Doom's slowdown was 1.04.

If the poll is the cause, the time a workload lost should be its poll count multiplied by one cost per poll. Dividing the time lost (r1454's median minus r1379's) by the count gives that cost:

| workload | polls per run | time lost | per poll |
|---|---:|---:|---:|
| micropython-nothrow | 101,887,829 | 470 ms | 4.6 ns |
| chibicc | 18,243,561 | 87 ms | 4.8 ns |
| picojpeg | 16,573,391 | 81 ms | 4.9 ns |
| wikisort | 7,203,610 | 24 ms | 3.3 ns |
| coremark, zbench, huffbench | 268, 148, 5 | noise | |

Four programs that share nothing but the compiler (an interpreter, a C compiler, a JPEG decoder and a sorting benchmark) lost between 4.6 and 4.9 ns per poll in three cases and 3.3 ns in the fourth. wikisort's figure is the least precise: its medians are 69 and 93 ms, and its rounds spread 5 % on 9f3b7f5. A cost that is constant per poll across unrelated code indicates that the poll explains the time lost. CoreMark, zbench and huffbench execute so few polls that their cost is below the measurement's resolution.

### 3.4 The experiment: the polls removed

The counts make the attribution plausible; removing the polls tests it. The diary made an uncommitted change to `translate.ts` that emits no `eh` call and no poll in a module for which `usesExceptionHandling` is false, the effect `importsThrow: false` would later have on these modules. `02-count-polls.ts` on wikisort and micropython-nothrow with the change reported `eh 0` and `exn.pending 0`. Three timing requests were then submitted back to back on the same narrow selection (`--workloads micropython/micropython-nothrow,embench/wikisort,chibicc/chibicc,embench/picojpeg,embench/huffbench,coremark,zlib/zbench --builds clang,ours --rounds 5`):

| request | label | tree |
|---|---|---|
| r1538 | `ctk039-x-base` | 9f3b7f5, pre-EH main |
| r1543 | `ctk039-x-main` | 7f56903, main with PR #35 |
| r1545 | `ctk039-x-nopoll` | 7f56903 with the uncommitted change, reverted after the upload |

All three passed, in 3.5, 7.4 and 11.0 minutes including their wait in the queue; each timed run took about 2.5 minutes (146, 154 and 151 s by their state files) on CPU 15 at 3797 MHz. The comparison script on the result files gives the following; clang's seven per-workload lines are elided (`…`) here and appear in the table after it:

```
$ python3 scripts/01-compare.py results/ctk039-x-base.json results/ctk039-x-main.json --show 0
A: ctk039-x-base 9f3b7f5  B: ctk039-x-main 7f56903+
clang: geomean 1.002 over 7 workloads
…
ours: geomean 1.176 over 7 workloads
    1.673  micropython/micropython-nothrow               878041120.0 1468924113.0   spread 0.01 0.01
    1.342  embench/wikisort                              67109467.0 90040732.0   spread 0.02 0.02
    1.204  chibicc/chibicc                               453088472.0 545674472.0   spread 0.01 0.03
    1.117  embench/picojpeg                              697967894.0 779833481.0   spread 0.01 0.00
    1.052  embench/huffbench                             465826549.0 489933196.0   spread 0.01 0.01
    1.008  zlib/zbench                                   1914306509.0 1929285167.0   spread 0.01 0.02
    0.974  coremark/coremark-2k-performance              4539427221.0 4422118759.0   spread 0.01 0.01
$ python3 scripts/01-compare.py results/ctk039-x-base.json results/ctk039-x-nopoll.json --show 0
A: ctk039-x-base 9f3b7f5  B: ctk039-x-nopoll 7f56903+
clang: geomean 1.004 over 7 workloads
…
ours: geomean 1.025 over 7 workloads
    1.113  micropython/micropython-nothrow               878041120.0 977559227.0   spread 0.01 0.01
    1.031  embench/wikisort                              67109467.0 69218917.0   spread 0.02 0.06
    1.020  chibicc/chibicc                               453088472.0 462161388.0   spread 0.01 0.01
    1.007  coremark/coremark-2k-performance              4539427221.0 4572016306.0   spread 0.01 0.01
    1.004  embench/picojpeg                              697967894.0 700635874.0   spread 0.01 0.03
    1.002  embench/huffbench                             465826549.0 466762706.0   spread 0.01 0.01
    1.000  zlib/zbench                                   1914306509.0 1913800649.0   spread 0.01 0.01
```

Side by side, as the design document tabulates them (clang's two numbers are the main run's and the experiment's, each against the base run):

| workload | clang (control) | `ours` main | `ours` without polls |
|---|---:|---:|---:|
| micropython-nothrow | 1.008 / 1.005 | 1.673 | 1.113 |
| wikisort | 1.006 / 1.006 | 1.342 | 1.031 (spread 6 %) |
| chibicc | 1.001 / 1.020 | 1.204 | 1.020 |
| picojpeg | 0.995 / 0.998 | 1.117 | 1.004 |
| huffbench | 1.002 / 1.002 | 1.052 | 1.002 |
| zbench | 1.004 / 0.999 | 1.008 | 1.000 |
| coremark | 1.000 / 1.001 | 0.974 | 1.007 |
| geometric mean | 1.002 / 1.004 | 1.176 | 1.025 |

Without polls every workload returns to within noise of 9f3b7f5 except micropython-nothrow, which is still 11 % slower. The polls were the cause of everything else.

### 3.5 The 11 % that remained: root stores

micropython-nothrow was 1.534 in r1454 but 1.673 on main in r1543. `git log 9fb10f8..7f56903` shows what came between: b9110ee, PR #35's last commit. It compiles tools/bench's `ours` programs through `referenceModule`, the function the real-world ladder uses, so `ours` MicroPython now gets the manifest's `-fgc-roots=gc_collect`.

Root stores exist because MicroPython's collector is conservative: it finds live objects by scanning memory, including the shadow stack in linear memory, for words that point into its heap. clang keeps most values in Wasm locals, which are not in linear memory, so the collector cannot see an object referenced only from a local. `-fgc-roots` runs mid's `keepGcRoots` pass, which stores every value live across a call that may reach the collector into the shadow-stack frame, where the scan finds it. b9110ee fixed a real bug: without the stores, `micropython/micropython` on `ours` freed live objects and trapped (r1454's failed cell). Before it, `ours` micropython-nothrow had no root stores, while ctkc's build of it had them.

micropython-nothrow never collects. Its port's `main.c` turns automatic collection off under `MPY_NO_COLLECT`:

```c
#if defined(MPY_NO_COLLECT)
// no collection unless the program asks (gc.disable() from the start): for a build whose roots the scan cannot see
// (clang's wasm32 module keeps them in Wasm locals); a heap too small fails with MemoryError, never with a wrong
// result. micropython-nothrow, the design doc §5
MP_STATE_MEM(gc_auto_collect_enabled) = 0;
```

Its two runs, `hello.py` and the perfbench, never call `gc.collect()` (`grep gc.collect` finds nothing in `bench/perfbench.py` or upstream's `tests/perf_bench`). Its root stores keep nothing alive in either build; they only cost the stores. Section 5 describes the change.

## 4. The design: imports that cannot throw

### 4.1 What the translator cannot see

The analysis of section 2.4 has to answer one question: can this call end with an exception pending? For a call into the module's own code, the answer follows from the module: it can if a chain of calls reaches a `throw`. For a call to an import, the answer depends on what the import is linked to. A host function written in C cannot throw; a function exported by another compiled Wasm module can. The translator runs before linking, so it cannot know which, and PR #35 correctly assumed the general case.

The embedder does know. ctk-c's WASI host links only its own C functions, and tools/bench's kernel driver instantiates its modules with no imports at all. The design therefore lets the embedder state the fact the translator lacks, and has the runtime verify it at the one point where both the statement and the actual imports are visible: when it links. The design document states four principles:

1. **A module pays for exceptions only where one can be pending.** A module that cannot see an exception (it throws none and nothing it calls can throw one) runs the code it ran before exceptions existed.
2. **Never skip a test where an exception can arrive.** What the compiler cannot see is stated by whoever can see it, the embedder, and checked by the runtime when it links. A wrong statement fails the instantiation; it never loses an exception.
3. **The default is the general case.** Without a statement, imports may throw; the spec suites link several modules together, and they keep every poll.
4. **One statement, one check.** A single module-wide statement, which the runtime can check exactly, rather than a description per import whose mistakes nothing would catch.

### 4.2 The statement

The statement is a field of the translation's options (`apps/wasm/src/translate.ts`):

```ts
/** what the translation assumes about the world around the module */
export interface TranslateOptions {
  /** false: the target has no exception handling or tail calls (RV32, the structurizer); a module using them is refused */
  unwind?: boolean;
  /**
   * false: no import of the module can throw, which its embedder states. Calls are then tested for a pending exception
   * only where the module's own throws can reach; a module that throws nothing gets no test at all. Natively the
   * runtime checks the statement when it links (only host functions, which cannot throw: ModuleMeta.importsThrow); the
   * interpreter, whose host functions are JavaScript and can throw, takes the embedder's word. Default true.
   */
  importsThrow?: boolean;
}
```

### 4.3 Which calls are polled under the statement

The statement changes the seeds of the backward walk. With it, imports are no longer seeds; functions that throw still are; and a function that calls indirectly is a seed only if an indirect call can reach something that throws.

| seed | `importsThrow` (default) | `importsThrow: false` |
|---|---|---|
| every imported function | yes | no: a host function cannot throw |
| a function with `throw`, `throw_ref` or `rethrow` | yes | yes |
| a function with `call_indirect` or `return_call_indirect` | yes | only if indirect calls can throw |

When can an indirect call throw under the statement? A table entry is one of the module's own functions unless a function reference entered from outside. If the module throws somewhere, any of its functions in a table might reach that throw, so the design treats every indirect call as possibly throwing (in the design document's words, "a precise answer would iterate, a refinement left for when a module that throws is timed"). If a function reference can enter from outside, another module's function can land in a table, and the runtime cannot check a table's future contents at link time. `referencesEnter` lists the ways a reference can enter:

```ts
function referencesEnter(m: WasmModule): boolean {
  const fts = funcTypes(m);
  const gts = globalTypes(m);
  for (const { desc: d } of m.imports)
    if (d.kind === 'table' || (d.kind === 'global' && isRef(d.global.type)) || (d.kind === 'func' && m.types[d.type].results.some(isRef))) return true;
  return m.exports.some(e => e.kind === 'table' || (e.kind === 'global' && isRef(gts[e.index].type)) || (e.kind === 'func' && fts[e.index].params.some(isRef)));
}
```

An imported or exported table, an imported or exported global of reference type, an imported function that returns a reference, and an exported function that takes one: each is a path by which a function of another module can reach this module's tables. The new walk combines the two conditions:

```ts
function throwingFunctions(m: WasmModule, imports: number, importsThrow: boolean): Throwers {
  const indirect = importsThrow || referencesEnter(m) || m.codes.some(c => c.body.some(i => throwing(i.op)));
  const callers: number[][] = Array.from({ length: imports + m.codes.length }, () => []);
  const work = importsThrow ? Array.from({ length: imports }, (_, i) => i) : [];
  m.codes.forEach((code, i) => {
    const func = i + imports;
    for (const ins of code.body) {
      if (ins.op === 'call' || ins.op === 'return_call') callers[ins.x!].push(func);
      else if (throwing(ins.op) || (indirect && indirectCall(ins.op))) work.push(func);
    }
  });
  ...
  return { functions, indirect };
}
```

It returns both the marked functions and the flag `indirect`, and the translator uses the flag where it used to poll every `call_indirect` unconditionally:

```ts
const eh = !!this.throwers?.indirect;
const call = b.call_indirect(...args, i, { sig: ins.x!, table: ins.y!, ty: t.results.join(','), ...(eh ? { eh } : {}) });
if (eh) this.checkCall();
```

The decision for one call, under either setting:

```mermaid
flowchart TD
  C["a call in function F"] --> K{"which kind?"}
  K -->|"call or return_call to G"| M{"is G marked by the backward walk?"}
  M -->|yes| P["eh attribute and a poll after the call"]
  M -->|no| N["no attribute, no poll"]
  K -->|"call_indirect or return_call_indirect"| I{"can an indirect call throw?<br/>importsThrow is true, or<br/>the module has a throw, or<br/>a function reference can enter"}
  I -->|yes| P
  I -->|no| N
```

The benchmarks' WASI programs import only functions and export only their memory, `_start` and, for MicroPython, the `i32` global `__stack_pointer` (`scripts/04-interface.ts`). No reference can enter, none throws, so under `importsThrow: false` nothing is marked: no poll, no `dispatch` block, no `uncaught` block. Tail calls need no special case. A `return_call` to an import is not a seed when imports cannot throw, and a `return_call_indirect` is a seed exactly when a `call_indirect` would be.

### 4.4 A worked example

The new test file `apps/wasm/test/imports-throw.test.ts` builds two small modules and counts what the translation polls: the callers and callees of direct calls marked `eh`, the marked `call_indirect`s, and the `exn.pending` reads.

The first module throws nothing. `f0` is the import `env.f`; `f1` calls `f0`; `f2` calls `f1` directly and again through its table. With the default, `f0` is a seed because it is an import, `f2` is a seed because it calls indirectly, and `f1` is marked because it calls `f0`. Under the statement, nothing is a seed:

```ts
assert.deepEqual(polled(translated(m)), { direct: ['f1->f0', 'f2->f1'], indirect: 1, pending: 3 });
const closed = translated(m, false);
assert.deepEqual(polled(closed), { direct: [], indirect: 0, pending: 0 });
assert.equal((closed.meta as ModuleMeta).importsThrow, false);
```

The second module throws. `f0` is the spec host's `print_i32`; `f1` throws the value 7 and sits in the table; `f2` calls the import; `f3` calls `f2` and then `f1` through the table; `f4` catches what `f3` lets out; `f5` does not. Under the statement, `f2` reaches only the import and is not marked, so neither its call to `f0` nor `f3`'s call to it is polled. `f3` is still a seed, because the module throws and its indirect call may reach `f1`, so the calls to `f3` keep their polls:

```ts
// a poll after each marked call, and f4's dispatch reads the pending exception once
assert.deepEqual(polled(translated(m)), { direct: ['f2->f0', 'f3->f2', 'f4->f3', 'f5->f3'], indirect: 1, pending: 6 });
// f2 reaches only the import, so neither its call nor the call of it is tested; the throw's paths still are
assert.deepEqual(polled(translated(m, false)), { direct: ['f4->f3', 'f5->f3'], indirect: 1, pending: 4 });
```

The same test runs the module on the interpreter, compiled with `importsThrow: false`, and checks that `catch` returns `[7]` and `uncaught` throws a `WasmException` with payload 7: the exception still unwinds through a direct and an indirect call.

### 4.5 Recording the statement in the compiled module

A statement made at compile time must reach the runtime, which links at load time. It travels through three layers:

1. **mid.** `ModuleMeta.importsThrow?: boolean` (`packages/mid/src/ir.ts`): false when the module was translated for imports that cannot throw, absent otherwise. `translate` sets it with `if (!importsThrow) meta.importsThrow = false;`.
2. **The backend.** `compileMid` passes `(ir.meta as ModuleMeta).importsThrow` to the emitter as `EmitOptions.importsThrow`, and the descriptor, the static data a compiled module hands the runtime, sets bit 2 of its `features` word:

   ```ts
   q((opts.features.bulkMemory ? 1 : 0) | (opts.cExports ? 2 : 0) | (opts.importsThrow === false ? 4 : 0)),
   ```

   The descriptor is shared by x86-64 and AArch64, so both targets record it.
3. **The runtime header.** `runtime.h` names the bits, replacing the literal `1` and `2` that `runtime.c` tested before:

   ```c
   enum { CTKW_F_BULK_MEMORY = 1, CTKW_F_C_EXPORTS = 2, CTKW_F_NOTHROW_IMPORTS = 4 };
   ```

`ABI_VERSION` in `packages/backend/src/abi.ts` and `CTKW_ABI_VERSION` in `runtime.h` both go from 3 to 4. A runtime built for ABI 3 does not know bit 2 and would link a compiled function to a module with no polls after its import calls. `ctkw_instantiate` refuses any module whose version differs from its own (`module ABI version %llu, runtime %d`), so the bump makes such a pairing fail instead.

### 4.6 Checking the statement at link time

`ctkw_instantiate` already checked each function import's type. This PR adds one condition after that check:

```c
if (f->typeid != ctkw_type_id(type)) FAIL(CTKW_LINK_ERROR, "incompatible import type: function %.*s", (int)im->name_len, im->name);
// compiled code can throw, and this module would not see it: its code has no test after a call to an import
if ((m->features & CTKW_F_NOTHROW_IMPORTS) && f->inst)
  FAIL(CTKW_LINK_ERROR, "import %.*s.%.*s is a function of a compiled module, which can throw; this module was compiled for imports that cannot throw (host functions only)",
       (int)im->module_len, im->module, (int)im->name_len, im->name);
```

The check is exact because of how exceptions are created. A host function is C code with no instance context. An exception is made only by compiled code: `ctkw_exn_new` takes the calling instance's context and the index of one of its tags. A host function therefore has no way to raise one. A host function that calls back into Wasm does so through `ctkw_call`, which saves the pending exception, clears it, runs the call and restores the saved state, so an exception raised inside the callback cannot be pending when the host function returns. A host function that is re-exported through another instance is still the host's object, with a null `inst`, and links.

The native test exercises both outcomes with the spec host. It loads a module `M` of compiled code, registers it under the name `M`, and compiles one module that imports `M.f` twice, once with the statement (`closed`) and once without (`open`):

```ts
assert.deepEqual(out.slice(0, 5), ['ok', 'ok 7', 'exception', 'ok', 'ok']);
assert.match(out[5]!, /^link import M\.f is a function of a compiled module, which can throw; this module was compiled for imports that cannot throw/);
assert.deepEqual(out.slice(6), ['ok', 'ok 2a']);
```

The first five lines are the throwing module of section 4.4, compiled natively with the statement and linked to the host's `print_i32`: it instantiates, `catch` returns 7, `uncaught` reports an exception, and `M` instantiates and registers. The sixth is `closed`, refused with the message naming the import. The last two are `open`, which links and returns 42 (`2a`).

The statement's path from the embedder to the runtime:

```mermaid
sequenceDiagram
  participant E as embedder (apps/c compileNative)
  participant T as translate.ts
  participant B as packages/backend
  participant R as runtime.c ctkw_instantiate
  E->>T: compileToSo(bytes, so, dir, importsThrow false)
  T->>T: throwingFunctions seeds only the module's own throws
  T->>B: mid module with meta.importsThrow = false
  B->>B: descriptor features bit 2, ABI version 4
  Note over R: at load time, for each function import
  R->>R: inst set (compiled code): CTKW_LINK_ERROR naming the import
  R->>R: inst null (host function): link
```

### 4.7 Who makes the statement

Only embedders that link nothing but host functions make it. Everything else keeps the default.

| caller | statement | why |
|---|---|---|
| apps/c `compileNative`, for a Wasm binary | `importsThrow: false` | ctk-c's WASI host links only its own C functions |
| the real-world ladder's `nativeModule`, both paths (with and without GC root stores) | `importsThrow: false` | the same host; this covers the ladder's reference builds and tools/bench's `ours` programs, which compile through `referenceModule` |
| tools/bench's kernel builds (`kernels.ts`) | `importsThrow: false` | the driver instantiates a kernel with no imports (`ctkw_init_standalone`) |
| the spec runners, the CLI | default | the spec scripts link modules to each other's functions |
| the interpreter | default | its host functions are JavaScript and can throw |

`compileNative` also compiles ctk-c's own mid programs. For those the option has no effect: `compileToSo` passes `importsThrow` only to a binary's translation, and ctk-c's mid never passes through `translate.ts`, so it has no polls and no statement in its descriptor.

### 4.8 The interpreter

The interpreter accepts `importsThrow: false` through `compile(bytes, features, opts)` but does not check it: its host functions are JavaScript and can throw, and nothing at instantiation distinguishes one that does. Commit f311346 changed only the `TranslateOptions` comment, to say that the native runtime checks the statement and the interpreter takes the embedder's word. No embedder of the interpreter makes the statement.

## 5. micropython-nothrow without root stores

Commit 6232b43 moves `-fgc-roots=gc_collect` in `apps/c/realworld/micropython/manifest.json` from the project's flags to the two programs that collect, `micropython` and `micropython-gcstress`. Afterwards the manifest's `flags()` gives `micropython ["-fgc-roots=gc_collect"]`, `micropython-gcstress ["-fgc-roots=gc_collect"]` and `micropython-nothrow []`. The manifest's note on micropython-nothrow now reads, in part, "Its runs raise no exceptions and never collect, so it has no GC root stores", and apps/c's testing guide says the same. b9110ee's rule stays: every runner compiles the reference as its manifest says, through `referenceModule`.

The manifest's flags apply to both ctk-c's build and the clang reference build of a program, so ctkc's micropython-nothrow loses its root stores too. The two builds keep doing the same work, which is what makes them comparable, and ctkc's number for that workload moves (faster). It was not timed: the final run measured clang and `ours` only (section 9.1). The PR body states the option plainly: "If you would rather keep the stores, drop this commit."

The design document rejected two other ways of handling the 11 %:

- **Keep the stores and report the 11 % as the cost of b9110ee's rule.** The rule stays either way. The stores protect nothing in a program that never collects, and before PR #35 `ours` did not have them.
- **Drop the stores from tools/bench's builds only.** That reintroduces the divergence between the ladder and tools/bench that b9110ee removed, the divergence that let `micropython/micropython` trap.

The change was a design change made mid-ticket, so it went into the design document (its summary, section 6 with the experiment's table, the two alternatives) before the code. apps/c's `test/gcroots.test.ts` passed, 8 tests.

## 6. The API change

The translation took a positional boolean for unwinding; it now takes an options object, and the compile functions that sit above it take one more field.

| function | before | after |
|---|---|---|
| `translate` (apps/wasm) | `translate(m, features, unwind = true)` | `translate(m, features, opts: TranslateOptions = {})` |
| `compile`, the interpreter's (apps/wasm) | `compile(bytes, features, unwind = true)` | `compile(bytes, features, opts: TranslateOptions = {})` |
| `compileWasm` (apps/wasm) | `compileWasm(bytes, opts: CompileOptions)` | `compileWasm(bytes, opts: WasmCompileOptions)` |
| `compileToSo` (apps/wasm native) | `opts: CompileOptions` | `opts: WasmCompileOptions` |
| `ModuleMeta` (packages/mid) | | `importsThrow?: boolean` |
| `EmitOptions` (packages/backend) | | `importsThrow?: boolean` |

`WasmCompileOptions` is the backend's `CompileOptions` with `importsThrow`. `apps/wasm/src/index.ts` exports the types `TranslateOptions` and `WasmCompileOptions`. The callers of the old positional form were updated in the same commit: `roundTrip` in `compile.ts` now passes `{ unwind: false }`, as do `rv32/compile.ts` and `rv32/engine.ts`. The project's rule for refactors applies here: the old form is replaced, not kept beside the new one. `apps/wasm/README.md` gains a paragraph, "Imports that cannot throw". The published package, `packages/toolkit`, is not touched.

## 7. Alternatives

### 7.1 The poll as an inline load

PR #35 proposed two remedies: make the test an inlined load of the thread-local variable instead of a call, and skip it where nothing can be pending. This PR does only the second. The inline load would be, on x86-64, `mov rax, [rip + pending@GOTTPOFF]; mov rax, fs:[rax]; test; jne`, and the corresponding `tpidr_el0` sequence on AArch64, with the runtime's variable exported in the initial-exec TLS model.

It would make every poll cheaper, in modules that throw as well, but not free: a load, a test and a branch after every polled call, and the split block. The design document estimates the remainder for micropython-nothrow: at even half a nanosecond per poll, its 101.9 million polls would keep about 50 ms of the 470 ms it lost, "about 6 %, outside noise". The goal for a module that throws nothing is no poll at all, and only the statement achieves that.

The inline load also adds an assumption to two backends: that `libctkwasm.so` uses static TLS. That holds for the hosts that link the library at startup, not for every embedder. Finally, no timed workload that throws has a number from before PR #35 to compare with. The only one, `micropython/micropython`, failed on 9f3b7f5 with `malformed section id`. The inline load is left for when a module that throws is what needs to be fast (section 10).

### 7.2 The other alternatives

| alternative | why not |
|---|---|
| Decide from the module alone, with no statement: a module with no imports and no table import or export cannot see a foreign exception | true, but every WASI program imports functions; it would cover only the kernels, which have no polls anyway |
| Recognize WASI by its import module name | the compiler would assume something about hosts from a naming convention, and nothing would check it |
| Drop polls in every module that throws nothing, and have the runtime refuse a raising import | the runtime cannot tell a compiled function that throws from one that does not, so it would refuse every compiled function; the spec suites link modules to each other's functions, and their counts would drop |
| A statement per import (`nounwind` on chosen imports) | more precise and more to get wrong; no embedder needs it |
| Propagation by unwinding (setjmp at handlers and longjmp at throws, or unwind tables) | no poll anywhere, but a redesign of PR #35's lowering rather than a fix of its cost |

## 8. Tests and gates

### 8.1 Tests

`apps/wasm/test/imports-throw.test.ts` has four tests:

- A module that throws nothing is polled after its import-reaching and indirect calls by default, and nowhere under `importsThrow: false`; the meta records the statement only when it is made.
- Each of six ways a function reference can enter a module (an exported table, an imported table, an imported funcref global, an exported funcref global, an import returning a funcref, an export taking a funcref) keeps the `call_indirect`'s poll and adds no direct poll.
- A module that throws keeps the polls its throw needs, and its exception still unwinds through a direct and an indirect call, on the interpreter and natively.
- Natively, a module compiled with the statement links a host function and is refused against another compiled module's function, with a message naming the import; compiled without the statement, the same module links.

All four passed on their first run. As a mutation check, the diary made `referencesEnter` return false; the second test then failed with `AssertionError [ERR_ASSERTION]: an exported table`. apps/wasm's `npm test` on the branch, in both check modes, gave `tests 278, pass 278, fail 0` twice. The type-checks of packages/mid, packages/backend, apps/wasm, apps/c and tools/bench were clean.

### 8.2 The `test` gate, r1595

The brief named `npm run gate -- affected`, which does not exist in this tree's gate; its events are test, checkpoint, pr, integrate, timing, sweep and campaign. The agent's event while working is `test --base`. `npm run gate -- plan test --base 7f56903` planned 11 demands: the package tests of mid, backend, apps/c and apps/wasm (on x64 and arm64) and tools/bench, the workbench's type-check, and spec/native and bench on both hosts.

```
PASS  test ctk-039/exn-poll (r1595) on tree 2d43017eb1a4c9f4 after 6:41: 803 items, 803 run, 0 shared, 0 already proven
pass  test/packages/mid @x64               uu        checks-off 63, checks-on 63
pass  test/packages/backend @x64           uu        checks-off 12, checks-on 12
pass  test/apps/c @x64                     uu        checks-off 223 (1 skipped), checks-on 223 (1 skipped)
pass  test/apps/wasm @x64                  uu        checks-off 276 (2 skipped), checks-on 276 (2 skipped)
pass  test/apps/wasm @arm64                bling     checks-off 278, checks-on 278
pass  test/tools/bench @x64                uu        checks-off 4
pass  typecheck/apps/workbench @x64        uu        ok 1
pass  spec/native @x64                     uu        v1 18830 (430 skipped), v2 52811 (1112 skipped), eh 205 (9 skipped)
pass  spec/native @arm64                   bling     v1 18830 (430 skipped), v2 52811 (1112 skipped), eh 205 (9 skipped)
pass  bench @x64                           uu        clang 13, … ours 13, … ctkc-rt 13
pass  bench @arm64                         bling     clang 13, … ours 13, … ctkc-rt 13
```

`eh 205 (9 skipped)` is the exception-handling conformance count PR #35 established. The spec runners make no statement, so those 205 assertions ran with every poll in place.

### 8.3 The `pr` gate, r1607

`npm run gate -- pr --base 7f56903 --detach` on 57ed1bf (tree 289c6c148605abbd):

```
PASS  pr ctk-039/exn-poll (r1607) on tree 289c6c148605abbd after 19:13: 5989 items, 5979 run, 0 shared, 10 already proven
pass  spec/native @x64            v1 18830 (430 skipped), v2 52811 (1112 skipped), eh 205 (9 skipped)
pass  spec/native @arm64          v1 18830 (430 skipped), v2 52811 (1112 skipped), eh 205 (9 skipped)
pass  spec/native-checked @x64    … eh 205 (9 skipped)        (and @arm64 the same)
pass  corpus/c-testsuite/native @x64       native 219 (1 known failures)
pass  corpus/torture/native @x64           native 1518 (126 known failures)
pass  libc-test/native @x64                native 120
pass  realworld/lua/native @x64            lua/native 8, lua/ref 35
pass  realworld/micropython/native @x64    micropython/native 387 (4 known failures), micropython/ref 386 (5 known failures)
pass  realworld/xz/native @x64             xz/native 20, xz/ref 20
… (every realworld and realworld-rt project, bench on both hosts, every package test in both modes: pass)
ledger: 5979 required items: 5834 passed, 145 known failures (suites that allow them); 10 recommended or diagnostic
```

The counts are PR #35's: its r1421 had 5,989 items and 145 known failures, with Lua ref 35, xz ref 20 and MicroPython ref 386. The `ref` runs are the clang reference builds, which the ladder now compiles with the statement. They include programs whose `setjmp` lowering throws (PR #35 made them runnable by adding exception handling), so their unchanged counts show that exceptions still reach their handlers under the statement. The gates ran natively only, as the brief asked: no interpreter and no RV32 emulator. The commits after 57ed1bf change only ticket files, so r1607 covers the PR's final code. A Codex review of d3528a0, triggered when the PR was opened, completed with no findings.

## 9. Speed

### 9.1 The runs

The final timing used r1379's configuration, 40 workloads (`--workloads kernels,programs`) for five rounds, on uu's CPU 15. Three requests were submitted back to back: r1661 on 9f3b7f5 (`ctk039-full-base-9f3b7f5`), r1663 on the branch, and r1665 on main, each with `--builds clang,ours,ctkc`. The user then changed the plan, as the coordinator relayed: cancel r1665 (main) and resubmit the branch with `--builds clang,ours`, leaving r1661 to finish. The reasons given were that the runs share uu's one timing CPU one after another, that main's slowdown was already measured (r1454, and this ticket's narrow r1543), that the slowdown concerns only `ours`, and that clang is the control for the machine's drift. r1663 and r1665 were cancelled after 33.6 and 33.5 minutes with no item run, and the branch was resubmitted:

```
npm run gate -- timing --label ctk039-full-branch-57ed1bf-co --detach -- --workloads kernels,programs --builds clang,ours --rounds 5
```

as r1672, on c8cef7d, whose code is 57ed1bf's. `npm run gate -- wait r1661 r1672` returned r1661 `FAIL … after 56:07` (its timed run 1,831 s, exit 1) and r1672 `PASS … after 64:35` (1,158 s, including its wait for r1661). The FAIL is expected. r1661's one failed cell is the one r1379 had, `micropython/micropython` on `ours` with `malformed section id`: 9f3b7f5 cannot decode a tag section. r1379's timed run, with the same failed cell, also ended with exit 1, and r1672's, with all 80 cells, ended with exit 0. Every other cell of r1661 has its numbers. Both ran on CPU 15 at 3797 MHz with the other reserved CPUs at most 0.2 % busy; their rounds began at 00:30 and 01:21 UTC on 2026-12-09.

### 9.2 The 20-minute timeout

Each of the two timing requests ran twice. The gate's timed family of suites had a 20-minute timeout, and a full run (40 workloads, 3 builds, 5 rounds) takes about 36 minutes, about 5½ to build the benchmarks and about 30½ to measure them. CTK-042's design document (branch `ctk-042/two-timing-cpus`) records what the job database shows:

> the timed family's timeout is 20 minutes, so every full run was killed once and given a second, longer run. The job database shows it four times: r1379 (j1380 20 min, j1420 36.5), r1454 (j1455 20, j1456 36.8), r1661 (j1662 20, j1671 36.1) and r1672 (j1673 20, then j1695).

For this PR that means r1661's first job, j1662, was killed after 20 minutes and its second, j1671, took 36.1; together they make up nearly all of r1661's 56:07. r1672's first job, j1673, was likewise killed after 20 minutes, and j1695 produced the result. The measurements come from the second jobs and are unaffected, but each request spent 20 minutes on a job that produced nothing. CTK-042 raises the timed family's timeout to 60 minutes (its commit 6ce458b, not yet in a pull request), together with a second timing CPU in its own L3 group.

### 9.3 Results

```
$ python3 scripts/01-compare.py results/ctk039-full-base-9f3b7f5.json results/ctk039-full-branch-57ed1bf-co.json --builds clang,ours --show 0.025
clang: geomean 0.998 over 40 workloads
    1.059  zstd/zbench                                   554973795.0 587932513.0   spread 0.00 0.01
    0.950  embench/nbody                                 13574582.0 12892817.0   spread 0.10 0.05
ours: geomean 0.998 over 39 workloads
    1.056  embench/nettle-sha256                         480566256.0 507715542.0   spread 0.02 0.00
    0.975  embench/wikisort                              70535881.0 68772309.0   spread 0.03 0.05
    0.953  embench/nbody                                 13821073.0 13166289.0   spread 0.09 0.03
```

The summary against PR #35's measurement:

| build | workloads | branch / base (r1672 / r1661) | PR #35's slowdown (r1454 / r1379) |
|---|---:|---:|---:|
| clang (control) | 40 | **0.998** | 1.009 |
| ours | 39 | **0.998** | 1.038 |

The workloads PR #35 slowed, with clang on the same workload beside each:

| workload | `ours` branch / base | clang branch / base | `ours` r1454 / r1379 | clang r1454 / r1379 |
|---|---:|---:|---:|---:|
| micropython-nothrow | 0.988 | 0.993 | 1.534 | 1.012 |
| embench/wikisort | 0.975 | 0.984 | 1.343 | 1.033 |
| chibicc | 1.013 | 1.001 | 1.190 | 1.003 |
| embench/picojpeg | 0.996 | 0.995 | 1.116 | 1.004 |
| embench/huffbench | 1.003 | 1.003 | 1.062 | 1.003 |
| doom | 0.998 | 1.000 | 1.043 | 1.001 |
| embench/nettle-sha256 | 1.056 | 0.997 | 1.005 | 1.004 |
| embench/nbody | 0.953 | 0.950 | 1.078 | 1.098 |

In milliseconds, `ours` micropython-nothrow went from 893.9 on the base tree to 883.0 on the branch in this pair of runs, against 880.1 and 1,350.3 in PR #35's pair. The four workloads that slowed most are back at 0.975 to 1.013. embench/nbody moves with its control (both about 0.95, with spreads of 9 and 10 % on the base run), and zstd/zbench's 1.059 is clang's alone, so neither concerns `ours`.

### 9.4 The one `ours` cell outside ±3 %

embench/nettle-sha256 is 1.056 on `ours` with clang at 0.997, and it was 1.005 in PR #35's pair. The diary built it on the laptop on both trees (`bench.ts build --workloads embench/nettle-sha256,embench/wikisort,chibicc/chibicc --builds ours`) and hashed the text between `__ctkw_text_start` and `__ctkw_text_end` of its `ours.s`: the md5 is 8063fab20c41 on 9f3b7f5 and on the branch. The two runs executed the same machine code, so the difference is noise. The same comparison for wikisort and chibicc found text that differs only by array entries (`__ctkw_a<N>`, PR #35's entries for functions in tables, placed after the bodies); their function bodies hash the same on both trees (bbc3fe02377e and 61d124e87040). An untimed laptop check on the branch also found 0 calls to `ctkw_exn_pending` in the `ours.s` of micropython-nothrow, wikisort and chibicc, and `check: 16 of 16 cells equal clang's results`. For these programs, `ours` emits, function for function, the code it emitted before PR #35, which is the outcome principle 1 asks for.

## 10. What is left

- **`micropython/micropython`, the one timed workload that throws.** It is the regular MicroPython build, whose clang reference lowers `setjmp` and `longjmp` to legacy Wasm exception instructions, so it keeps its polls under the statement: 5,797 in its `.s`, and 305,032,994 executed in one untimed laptop run. On the branch it takes 6,350 ms on `ours` against 1,972 ms for clang, 3.22×. It has no number on 9f3b7f5, where it failed to decode. This is where an inline-load poll (section 7.1), or exceptions without polls, would matter next.
- **ctkc's micropython-nothrow without root stores** (6232b43) is untimed, because the branch run measured clang and `ours` only.
- **ctk-c's own modules** have no polls but do not record `importsThrow: false` in their descriptor. They could, which would let the runtime check what is already true of them.
- **The interpreter does not check the statement.** Its host functions are JavaScript and can throw; no embedder of the interpreter makes the statement.
- **Indirect calls in a module that throws** are all polled under the statement. Following which functions the tables can hold would poll fewer of them.
- **AArch64 speed** was not measured; every timing in this PR ran on uu (x86-64). The gates ran on both architectures.
- **The PR is open.** Its body leaves one choice to the reviewer: drop 6232b43 to keep micropython-nothrow's root stores.

## Sources

- PR #38: https://github.com/go-go-golems/compiler-toolkit/pull/38 (open; head c66259a; nine commits; 59 files, +15,730 −47 including the ticket's result files; its body is the source of the gate summary, the speed tables and the list of what is left)
- PR #35's report: [[PROJECT REPORT - compiler-toolkit - Wasm Exception Handling Lands - Final and Legacy Forms on Three Engines, Exception Records Reclaimed Mid-Call, and a Poll Cost Still to Pay - A Technical Deep Dive]] (the lowering, the root stores of its section 6.3, the r1379/r1454 measurement of its section 10)
- CTK-039 in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/exn-poll`, `ttmp/2026/12/08/CTK-039--the-pending-exception-poll-s-cost-on-modules-without-exceptions-an-inline-load-and-no-poll-where-none-can-be-pending/`:
  - `design-doc/01-design-the-cost-of-exception-handling-on-modules-that-throw-nothing.md` (the per-poll table, the principles, the seed table, the interfaces, the alternatives, the experiment's table, the final measurement)
  - `log/01-diary-the-exn-poll-slowdown.md` (entries 1–14: the brief, the diff reading, the static and executed counts, the experiment, the implementation, the root stores, the gates r1595 and r1607, the user's decision on the full timings, r1661 and r1672, the text hashes)
  - `scripts/01-compare.py` (ratios of medians and geometric means; every ratio here was computed with it or from the same JSON cells), `02-count-polls.ts`, `03-count-pending.c`, `04-interface.ts`, `05-table.py`
  - `results/`: `eh-base-9f3b7f5.*` (r1379), `eh-final-9fb10f8.*` (r1454), `ctk039-x-base.*` (r1538), `ctk039-x-main.*` (r1543), `ctk039-x-nopoll.*` (r1545), `ctk039-full-base-9f3b7f5.*` (r1661), `ctk039-full-branch-57ed1bf-co.*` (r1672); the `.state.txt` files for timed durations, CPU clock and the other reserved CPUs' load
- Code, range 7f56903..c66259a: `apps/wasm/src/translate.ts` (`TranslateOptions`, `referencesEnter`, `throwingFunctions`, `checkCall`), `apps/wasm/src/native/runtime.c` (`ctkw_exn_pending`, `ctkw_instantiate`, `ctkw_call`), `runtime.h`, `apps/wasm/src/compile.ts`, `native/build.ts`, `runtime.ts`, `index.ts`, `README.md`; `packages/mid/src/ir.ts`; `packages/backend/src/abi.ts`, `compile.ts`, `x64/module.ts`, `x64/select.ts`; `apps/c/src/run/native.ts`, `apps/c/realworld/run.ts`, `apps/c/realworld/micropython/manifest.json`, `port/main.c`, `apps/c/docs/testing.md`; `tools/bench/kernels.ts`; `apps/wasm/test/imports-throw.test.ts`
- CTK-042 in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/elastic`, branch `ctk-042/two-timing-cpus` at 6ce458b: `ttmp/2026/12/08/CTK-042--two-timing-cpus-on-uu-a-second-l3-group-reserved-two-timed-runs-at-once/design-doc/01-two-timing-cpus-design-and-implementation-guide.md` (§1: the killed jobs j1662/j1671 and j1673/j1695, the 36-minute full run; §3.5: the 60-minute timeout) and `log/01-diary.md`
