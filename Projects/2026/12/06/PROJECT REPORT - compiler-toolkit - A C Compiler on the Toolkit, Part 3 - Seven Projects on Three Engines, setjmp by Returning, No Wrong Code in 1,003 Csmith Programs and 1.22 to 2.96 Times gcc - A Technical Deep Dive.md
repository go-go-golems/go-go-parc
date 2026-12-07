---
title: "A C compiler on the toolkit, part 3: ctk-c on real-world C — CoreMark, Embench, cJSON, zlib, SQLite, Lua and QuickJS on three engines, setjmp and longjmp by returning, a larger C library, a Csmith campaign, and 1.22 to 2.96 times gcc -O2"
aliases:
  - CTK-011
  - ctk-c on real-world C
  - compiler-toolkit PR 11
tags: [project, compilers, c, webassembly, wasi, libc, fuzzing, benchmarks, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-011/realworld (merged into main as 5a721c7)
package: "@go-go-golems/ctk-c (private, apps/c)"
tickets: [CTK-011]
pull_request: https://github.com/go-go-golems/compiler-toolkit/pull/11
source_revision: fef66eb
code_revisions: [9020325, 474539c, fc87c11, 247d8cf, f3c73b5, fd2c1b1, 865d019, e8e99bc, cdb0b4e, 26be527, bd4f010, 05c4489, 8b7d3e7, 8f13515, d71bdf2, 204f594, 316f0b6]
related:
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 2 - C on RV32 and the ESP32-P4, Passes Written for the Backend, and 1.027 Times Clang's Cycles - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
---

# A C compiler on the toolkit, part 3: ctk-c on real-world C

ctk-c is a compiler for C11, written in TypeScript on `@go-go-golems/compiler-toolkit`, that produces WebAssembly modules. The [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive|first report]] described the language, a C library written in C and WASI on three engines; the [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 2 - C on RV32 and the ESP32-P4, Passes Written for the Backend, and 1.027 Times Clang's Cycles - A Technical Deep Dive|second]] put its modules on RV32 and the ESP32-P4 and brought their cycles to 1.027 times clang's on thirteen small benchmarks. Both reports measured ctk-c on programs of a few hundred lines, test corpora (c-testsuite, GCC's torture tests) and its own library tests. None of those is a program somebody uses.

This report covers ticket CTK-011, which asked the obvious next question. The user's words were: "Ok, now I want to test it on real world stuff with like, multiple C files and stuff. How would you approach that?" The answer became a *ladder* of real C projects, each one harder than the last, and a harness that downloads each project at a pinned version, builds it with ctk-c and with clang, runs it on every engine and judges the output. Seven rungs were climbed: CoreMark, Embench-IoT, cJSON, zlib, SQLite with its `speedtest1` benchmark, Lua 5.4 with its official test suite, and Fabrice Bellard's QuickJS. To get there ctk-c needed `setjmp` and `longjmp`, which WebAssembly has no instruction for; its C library needed files, directories, time, signals and a thin POSIX layer; and the compiler needed four fixes that only programs of this size exposed, one of them a wrong-code bug in the default `-O1` pipeline. A fuzzing campaign ran beside the ladder to look for the bugs real programs had not yet hit.

The work was done on 6 December 2026 by a coordinating agent and five agents working in parallel (harness, setjmp, fuzz, SQLite and Lua, QuickJS), each with its own diary in the ticket. The ticket's first commit is from 10:57 and the review fixes from 18:10 (UTC−5). It was merged as pull request #11 (merge 5a721c7, head fef66eb): 98 commits, 212 files, 24,149 lines added and 411 removed. This report describes the tree at fef66eb. `main` has moved since: a later ticket (CTK-016) removed the harness's own `time` step and the wazero engine, so a few files quoted here no longer exist on `main` in this form.

> [!summary]
> - **Seven real projects pass on three engines.** CoreMark (5 configurations), Embench-IoT (19 programs), cJSON (22 test programs), zlib (5 programs), SQLite 3.54.1 with `speedtest1` and a 71-statement SQL test, Lua 5.4.9 with its official test suite ("final OK !!!") and QuickJS 2026-06-04 with its own tests all give the expected output on apps/wasm's interpreter, its x86-64 backend and its RV32 backend on an emulator. Where clang can build the same program for wasm32, the outputs equal clang's, and the native gcc builds made for checking and timing agree with them.
> - **ctk-c's code runs at 1.22 to 2.96 times gcc -O2's time.** On a reserved core, with both WebAssembly modules compiled by the same x86-64 backend: CoreMark 2.00, Embench 1.71 (geometric mean), zlib 1.41, SQLite `speedtest1` 1.58, four Lua scripts 1.22 to 2.63, QuickJS 2.22 on the toolkit's own tests and 2.96 on its microbenchmarks. clang's wasm32 modules on the same backend take 0.88 to 1.70 times gcc, so the gap that belongs to ctk-c alone is 1.11 (zlib) to 1.99 (Lua's spectral norm). It is widest on interpreters' dispatch loops.
> - **`setjmp` and `longjmp` work on every engine by returning, not by jumping.** A `longjmp` sets five globals and returns; every call that may unwind is followed by a two-instruction test; the function holding the `setjmp` lands in its basic-block dispatch. A whole-program analysis gives the tests only to calls that need them, so 4,432 of 4,442 corpus modules are byte-identical to the modules before the feature. The cost on a call-heavy program is 8.4 % more instructions on the P4 model.
> - **Real programs found compiler bugs the corpora had not, and fuzzing found the rest.** SQLite exposed a constant folded into a load's offset across a 32-bit wrap (wrong code at `-O1`) and a dispatch so large that the x86-64 backend's register allocator ran out of `Set` capacity. QuickJS exposed an identifier lookup that found `Object.prototype.constructor`. A thousand Csmith programs found no wrong code; a rule checker for the optimizer found a wrong-code bug in tail-recursion elimination, and targeted generators reproduce three wrong-code bugs that Csmith cannot reach.

Section 1 is the ladder itself: what passes where, and how fast. Section 2 explains the harness and its three oracles. Section 3 covers files for a WASI program and the larger C library. Section 4 explains `setjmp` and `longjmp` from the WebAssembly constraint up. Section 5 takes the compiler bugs that real programs found, section 6 what RV32 needed, section 7 the fuzzing campaign, and section 8 the pull request's review. Sections 9 and 10 give the gates at the merge and how the work was divided; the report ends with the inconsistencies found in the sources, open questions and next steps.

## 1. The ladder

### 1.1 What passes where

A *rung* is one real project at a pinned version, with one or more *programs* built from its sources and one or more *runs* of each program (arguments, input files, expected output). A run *passes* on an engine when the project's own check holds (an exit code, a verification line, a checksum) and, where a reference build exists, its output equals the reference's. The three engines are those of the earlier reports, minus one:

- **interp** — apps/wasm's reference interpreter, written in TypeScript. It is the slowest engine and the most direct statement of WebAssembly's semantics.
- **native** — apps/wasm's x86-64 backend compiles the module to a shared object, which `ctkc-wasi`, a WASI host written in C, loads and runs.
- **rv32emu** — apps/wasm's RV32 backend compiles the module to an RV32 image, which runs on `packages/rv32`'s emulator with the interpreter's WASI host. This is the code the ESP32-P4 would run.

A fourth engine, wazero, was in the harness at the start. The user dropped it mid-ticket ("we can stop with the wazero at this point"), and the final campaigns ran on the three above. The *reference* is clang's build of the same sources for wasm32, linked with ctk-c's own C library and run natively; section 2 explains why it links ctk-c's library and not another one.

| rung | project and version | programs (runs) | interp | native | rv32emu | clang → wasm32 reference |
|---|---|---|---|---|---|---|
| 1 | CoreMark 1.01 | 5 configurations | 5/5 | 5/5 | 5/5 | agrees |
| 2 | Embench-IoT 1.0 | 19 benchmarks | 19/19 | 19/19 | 19/19 | 17/19 (two do not link) |
| 3 | cJSON 1.7.18 | 22 test programs | 22/22 | 22/22 | 22/22 | agrees |
| 4 | zlib 1.3.1 | 5 programs (7 runs) | 6/6 | 7/7 | 6/6 | 7/7 |
| 5 | SQLite 3.54.1 + `speedtest1` | 2 programs | 3/3 | 4/4 | 4/4 | 5/5 |
| 6 | Lua 5.4.9 + its test suite | 3 programs (`lua`, `lua-T`, `lua-nothrow`) | 33/33 | 8/8 | 33/33 | 5/5 (`lua-nothrow` only) |
| 8 | QuickJS 2026-06-04 | `qjs` (8 runs) | 8/8 | 8/8 | 8/8 | 8/8 |

Sources: the harness diary (02, Step 9) for rungs 1–4, the SQLite and Lua diary (05, Step 12) for rungs 5–6, the QuickJS diary (06, Step 12) for rung 8. Rung 7 (chibicc) was planned and not started.

The run counts differ by engine because the manifests say where each run goes. A run that takes minutes natively takes hours on the interpreter, so SQLite's large `speedtest1` run (`--size 5`) is native-only and the interpreter and rv32emu get `--size 1`; zlib's `roundtrip full` run, over two of zlib's own source files, is native-only. Lua is the clearest case. Its test suite is 27 files. On the interpreter and on rv32emu each file is its own run (on rv32emu they take 49 to 219 s each); natively the whole suite runs in one process through `all.lua`, which prints `final OK !!!` at the end (6.60 s). The native column therefore has fewer runs that each cover more. The program `lua-T` is Lua built with the suite's internal test library `ltests`, which turns on the C API, opcode and garbage-collector tests that print "testC not active" otherwise; it also prints `final OK !!!`, in 10.76 s.

Lua is also the one rung without a full reference. Lua's error handling is `setjmp`/`longjmp`, and clang cannot compile `setjmp` for wasm32 without WebAssembly's exception-handling proposal, which apps/wasm does not implement. The harness therefore builds a third program, `lua-nothrow`, from the same sources with a configuration header of ours in which a Lua error calls `abort()`:

```c
/* apps/c/realworld/lua/nothrow.h (ours): Lua's error handling without setjmp */
#define LUAI_THROW(L, c) abort()
#define LUAI_TRY(L, c, a) if (1) { a }
#define luai_jmpbuf int
```

Both compilers build `lua-nothrow`, and it carries the reference comparison and the clang timing. The real `lua` has two other oracles instead: the test suite's thousands of assertions, and a native gcc build.

QuickJS needed one configuration file of the same kind. QuickJS chooses its interpreter's dispatch from the platform: computed `goto` (which ctk-c refuses) and the `Atomics` object (threads) natively, a `switch` and no atomics under Emscripten. Rather than edit `quickjs.c`, the manifest compiles it through a three-line file that selects QuickJS's own wasm32 configuration for that translation unit only:

```c
/* apps/c/realworld/quickjs/quickjs-wasm32.c (ours) */
#define __EMSCRIPTEN__ 1
#define CONFIG_STACK_CHECK 1
#include "quickjs.c"
```

`quickjs-libc.c` and `qjs.c` do not see `__EMSCRIPTEN__`, so `os.platform` stays `"linux"`, as in the native build. The clang reference compiles the same file. No source file of any of the seven projects was edited.

### 1.2 How fast, against gcc, clang and clang → wasm32

Correctness came first; then the user asked for speed in plain terms: "we do want native performance measurements". Every rung with a workload was built four ways and timed on uu.local (a Ryzen 9 3950X) on one reserved core, CPU 15, through the project's timing lock `19-uu-timed.sh`:

- **gcc -O2**, native, with glibc: the baseline, 1×.
- **clang -O2**, native, with glibc.
- **clang --target=wasm32 -O2**, linked with ctk-c's C library and compiled by apps/wasm's x86-64 backend.
- **ctk-c -O1**, the same library and the same backend.

The third build is the instrument that matters most. The two WebAssembly builds share the C library, the WASI host and the backend that turns WebAssembly into x86-64; only the compiler from C to WebAssembly differs. Their ratio is therefore the cost of ctk-c itself, with the cost of WebAssembly and of apps/wasm's backend divided out.

![Every timed workload: clang native, clang to wasm32 and ctk-c to wasm32, each as a ratio of gcc -O2's median run time](_assets/ctk-c-realworld-time-vs-gcc.png)

| workload | gcc -O2 (median) | clang -O2 | clang → wasm32 | ctk-c → wasm32 |
|---|--:|--:|--:|--:|
| CoreMark, 100,000 iterations | 3,438.2 ms | 1.23 | 1.29 | **2.00** |
| Embench-IoT, geometric mean of 19 | — | 0.88 | 1.02 (17) | **1.71** |
| zlib `zbench`, 8 MiB × 5 | 1,599.7 ms | 1.01 | 1.27 | **1.41** |
| SQLite `speedtest1 --size 50 --memdb` | 2.025 s | 1.02 | 1.22 | **1.58** |
| Lua `fib(35)` | 0.703 s | 1.05 | 1.29\* | **2.36** |
| Lua `spectral(600)` | 0.717 s | 1.19 | 1.43\* | **2.63** |
| Lua `tables(400000)` | 1.044 s | 0.95 | 0.88\* | **1.22** |
| Lua `strings(200000)` | 0.386 s | 0.99 | 1.02\* | **1.36** |
| QuickJS, the toolkit's four test bundles | 1,928 ms | 0.98 | 1.28 | **2.22** |
| QuickJS `microbench.js`, geometric mean of 67 tests | — | 1.01 | 1.70 | **2.96** |

Ratios are medians over gcc's median: 5 runs each for CoreMark, Embench and zlib (diary 02, Step 9), 3 for SQLite and Lua (diary 05, Step 9) and QuickJS (diary 06, Step 11). \* For Lua the clang → wasm32 build is `lua-nothrow`, a different build of Lua; the ctk-c column is Lua with its `setjmp`, as the test suite runs it. ctk-c's own `lua-nothrow` takes 2.24, 2.85, 1.19 and 1.37 times gcc on the four scripts, within ±8 % of the `setjmp` build in both directions.

Every timed run was checked before it counted. `speedtest1` prints the same `Verification Hash: 16501741 bd1c69f4…` in all four builds; the Lua scripts print the same checksums (`fib(35) = 9227465`, `spectral(600) = 1.274224131`, and so on); CoreMark's CRCs, Embench's `verify` and `zbench`'s round trip held in all 84 timed runs of rungs 1–4, apart from the two clang wasm32 builds that do not link. The protocol's own records show it held: the other reserved cores were under 3 % busy during each run, and CPU 15's clock moved by at most 7 MHz.

Some ratios mean less than they appear to, because the native builds differ from the WebAssembly builds in more than the compiler:

- **Different C libraries.** The native builds link glibc's `malloc`, `libm` and `stdio`; the WebAssembly builds link ctk-c's. Lua's `tables` script is mostly allocation, and there clang's wasm32 build beats native gcc (0.88): that is ctk-c's `malloc` against glibc's, not code generation.
- **Different interpreter configurations.** Natively QuickJS dispatches with computed `goto`, uses a 16-byte `JSValue` struct and 64-bit pointers; on wasm32 it dispatches with a `switch` and NaN-boxes values into a `uint64_t`. Part of the 1.28 and 1.70 of clang's wasm32 build is that.
- **`long double`.** ctk-c's `long double` is `double`, and its `libm` is not glibc's; Embench's `cubic` uses `long double` and takes 5.62 times gcc.

### 1.3 The gap that belongs to ctk-c

Dividing ctk-c's time by clang's wasm32 time on the same backend gives the cost of ctk-c as a producer of WebAssembly:

![ctk-c's run time divided by clang to wasm32's, both on the same x86-64 backend](_assets/ctk-c-realworld-producer-gap.png)

| workload | ctk-c ÷ clang → wasm32 |
|---|--:|
| zlib `zbench` | 1.11 |
| SQLite `speedtest1` | 1.30 |
| Lua `strings`, nothrow | 1.34 |
| Lua `tables`, nothrow | 1.36 |
| CoreMark | 1.56 |
| Embench-IoT, geometric mean of the 17 that both link | 1.58 |
| QuickJS, toolkit test bundles | 1.74 |
| QuickJS `microbench.js`, geometric mean | 1.74 |
| Lua `fib(35)`, nothrow | 1.74 |
| Lua `spectral(600)`, nothrow | 1.99 |

The SQLite, QuickJS and Lua ratios are the diaries' own (or their medians divided); the Embench geometric mean over the 17 programs both compilers link (1.58) and the CoreMark and zlib ratios are computed for this report from the timings JSON in diary 02.

The ordering is informative. zlib, whose time is in tight loops over byte arrays, is closest. The code furthest behind is an interpreter's main loop: Lua's `fib` and `spectral` scripts spend their time in `luaV_execute`, and QuickJS's microbenchmarks in `JS_CallInternal`; the QuickJS agent's per-test table puts `empty_loop`, `array_pop` and `math_min` at 2.0 to 2.2 times clang, and `sort_bench` (mostly in C library code) at 1.29. Lua's `tables` and `strings`, which spend their time in the allocator and the string functions both builds share, sit at 1.35.

Interpreter loops are where ctk-c's *basic-block scheme* is used. ctk-c compiles most C functions to WebAssembly's structured control flow directly, but a function with `goto` (or `setjmp`, or a `case` label inside a nested statement) cannot always be expressed that way. Such a function is compiled as a loop around a `br_table` that dispatches on a state variable, one block per basic block of the C function. `luaV_execute`, `JS_CallInternal` and SQLite's `sqlite3VdbeExec` are all compiled this way, and section 5.2 shows what that costs at the scale of SQLite. LLVM's WebAssembly backend turns the same functions into nested structured control flow instead: clang's `sqlite3VdbeExec` has 75 loops and `br_table` targets numbering 271, ctk-c's (as first measured, before section 5.2's fix) one loop and 1,602. The QuickJS agent's diagnosis points at exactly this: "That points at JS_CallInternal's code: the basic-block scheme with its br_table dispatch, against clang's structured switch."

### 1.4 Embench, program by program

The Embench geometric mean hides a wide spread, which matters more than the mean for deciding what to work on next.

![The 19 Embench-IoT programs: ctk-c and clang to wasm32, each as a ratio of gcc -O2](_assets/ctk-c-realworld-embench.png)

| program | gcc -O2 (ms) | clang -O2 | clang → wasm32 | ctk-c | ctk-c ÷ clang → wasm32 |
|---|--:|--:|--:|--:|--:|
| crc32 | 1,111.1 | 1.00 | 0.99 | 1.03 | 1.04 |
| ud | 400.3 | 1.07 | 1.16 | 1.17 | 1.02 |
| edn | 679.8 | 0.71 | 0.85 | 1.23 | 1.44 |
| aha-mont64 | 394.0 | 1.73 | — | 1.27 | — |
| minver | 80.8 | 1.00 | 0.98 | 1.27 | 1.29 |
| nettle-sha256 | 403.7 | 1.00 | 1.19 | 1.33 | 1.12 |
| statemate | 302.7 | 0.89 | 0.88 | 1.43 | 1.61 |
| matmult-int | 427.3 | 0.49 | 0.68 | 1.44 | 2.12 |
| nbody | 10.3 | 1.13 | 1.04 | 1.44 | 1.38 |
| huffbench | 492.3 | 0.79 | 0.98 | 1.47 | 1.50 |
| nettle-aes | 416.4 | 0.93 | 1.29 | 1.48 | 1.14 |
| qrduino | 1,044.4 | 0.85 | 1.03 | 1.53 | 1.49 |
| picojpeg | 548.9 | 0.64 | 1.29 | 1.66 | 1.28 |
| sglib-combined | 641.0 | 0.91 | 1.14 | 1.74 | 1.53 |
| slre | 396.3 | 1.12 | 1.63 | 1.92 | 1.18 |
| st | 29.3 | 1.04 | 1.02 | 1.95 | 1.91 |
| nsichneu | 665.0 | 0.54 | 1.04 | 2.29 | 2.21 |
| cubic | 34.6 | 1.05 | — | 5.62 | — |
| wikisort | 102.0 | 0.55 | 0.64 | 6.17 | 9.68 |

The medians are those of diary 02's JSON at `CPU_MHZ=2000`, 5 runs each; the ratios are recomputed from it. Two programs do not link in clang's wasm32 build: `aha-mont64` needs `__multi3` (128-bit multiply) and `cubic` needs `__extenddftf2` (`long double` conversion), neither of which ctk-c's library provides for clang.

Two programs dominate the mean. `wikisort` takes 6.17 times gcc and 9.68 times clang's wasm32 build on the same backend; since clang's module is fast there, the cause is ctk-c's code, and it is the clearest single target in the ladder. `cubic` is the library (`long double` as `double`, and a different `libm`). Without those two, ctk-c's geometric mean over the remaining 17 is 1.48 times gcc, and without `wikisort` its ratio to clang's wasm32 build over 16 programs is 1.41 (both computed for this report). `nsichneu`, a large state machine of `if` statements, and `matmult-int` are the next two above 2 times clang. The harness agent listed `wikisort` and `nsichneu` as follow-ups; they were not investigated in CTK-011.

### 1.5 Compile time and module size

ctk-c compiles these projects at a few seconds per ten thousand lines, slower than clang but in the same order. The harness counts the lines each program reads (its sources and the headers it includes) and the time of ctk-c's whole pipeline:

| project | lines read | ctk-c compile | per 1,000 lines | ctk-c module bytes | clang → wasm32 bytes | ratio |
|---|--:|--:|--:|--:|--:|--:|
| CoreMark (5 configurations) | 9,695 | 3,665 ms | 378 ms | 101,784 | 140,583 | 0.72 |
| Embench (19 programs) | 26,181 | 5,500 ms | 210 ms | 185,974 | 196,230 | 0.95 |
| cJSON (22 programs) | 154,505 | 14,783 ms | 96 ms | 553,316 | 710,993 | 0.78 |
| zlib (4 programs) | 93,091 | 14,035 ms | 151 ms | 330,065 | 344,913 | 0.96 |
| SQLite `speedtest1` | 289,297 | 20,548 ms | 71 ms | 821,052 | 1,224,839 | 0.67 |
| Lua `lua-nothrow` | — | — | — | 216,101 | 292,013 | 0.74 |
| QuickJS `qjs` | 82,113 | 53,589 ms (loaded uu) | 653 ms | 691,440 | 1,071,799 | 0.65 |

Rungs 1–4 come from the harness's first `report.md` (laptop, commit b0465be), which had four zlib programs; the fifth, `zbench`, was added for timing afterwards. SQLite, Lua and QuickJS come from diaries 05 and 06. The per-1,000-line figure for SQLite is this report's division. The cJSON line count is high because the Unity test framework is compiled into each of 22 programs; the same QuickJS build takes 17.5 s through ctk-c's command line on the laptop, and `clang -O2 --target=wasm32` compiles the same eight files in 20.2 s there.

ctk-c's modules are smaller than clang's in every case, 0.65 to 0.96 times; the diaries record the sizes but do not analyse the difference. A smaller module is not a better one here, as section 6.3 shows: on RV32, ctk-c's *machine code* for SQLite is 2.8 times clang's, because the WebAssembly that ctk-c produces for the basic-block scheme turns into many spills once a register allocator meets it.

## 2. The harness

The ladder is only as good as the machinery that climbs it. A result like "SQLite passes on rv32emu" has to mean the same thing next month, on another machine, after another compiler change, and it has to be cheap to produce again. The user put the requirement in one sentence at the start: "make a script though so the whole thing can be reproduced including downloading thirdparty". The harness in `apps/c/realworld/` is the answer, and `scripts/01-reproduce.sh` in the ticket runs it from a fresh clone.

### 2.1 A project is a manifest

Each rung is a directory `apps/c/realworld/<project>/` holding a `manifest.json` and the files that are ours: configuration headers, port layers (SQLite's VFS, Lua's `nothrow.h`, QuickJS's `quickjs-wasm32.c`), test scripts, benchmark scripts. The project's own code never enters the repository; it is downloaded into `$CTK_THIRD_PARTY` (by default `_third_party` beside the repository). Adding a rung is therefore mostly data. An excerpt of SQLite's manifest shows the shape:

```json
{
 "name": "sqlite", "rung": 5, "version": "3.54.1",
 "archives": [
  { "url": "https://sqlite.org/2026/sqlite-amalgamation-3540100.zip",
    "sha256": "0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9" },
  { "url": "https://sqlite.org/2026/sqlite-src-3540100.zip",
    "sha256": "387e7f6cad4797b17848c07d453dc6606917bb356a6cfe5a3abafd38c240c71b" }
 ],
 "defines": { "SQLITE_OS_OTHER": "1", "SQLITE_THREADSAFE": "0", "SQLITE_OMIT_LOAD_EXTENSION": "1" },
 "programs": [
  { "name": "speedtest1",
    "sources": ["1/sqlite-src-3540100/test/speedtest1.c", "0/sqlite-amalgamation-3540100/sqlite3.c", "ours:vfs.c"],
    "runs": [
     { "name": "memdb", "args": ["--verify", "--size", "5", "--memdb"], "engines": ["native"],
       "check": { "exit": 0, "reference": true, "stdoutContains": ["Verification Hash: "],
                  "ignoreLines": ["^ *[0-9]+ - .*\\.\\.\\. *[0-9.]+s$", "^ +TOTAL\\.+ *[0-9.]+s$"] } },
     …
```

A source path starts with the archive's index (`0/`, `1/`) or `ours:`. A run names its arguments, input files, environment, the engines it runs on, a timeout and, for the long RV32 runs, an instruction budget (`rv32Steps`). Its `check` says what passing means: an exit code, text the output must or must not contain, output files to compare, and whether stdout must equal the reference's after dropping the lines that `ignoreLines` matches (here, `speedtest1`'s timings). A program with `each` is stamped once per name, so Embench's 19 benchmarks and cJSON's 21 Unity test programs are one entry each. A manifest can also record *workarounds*, each with what it changes and why, and the report prints them; Lua's `lua-nothrow` and QuickJS's configuration file are recorded that way.

### 2.2 Fetch, build, run, judge

`realworld.ts fetch|build|run|report|all` goes from the manifests to `results.json` and `report.md`:

```mermaid
flowchart LR
  M["manifest.json<br/>+ our files"] --> F["fetch<br/>https only, sha256 first,<br/>extract into a fresh directory"]
  F --> B1["build with ctk-c -O1<br/>module.wasm"]
  F --> B2["build with clang --target=wasm32 -O2<br/>+ ctk-c's C library (rust-lld)<br/>ref.wasm"]
  B1 --> R1["run on interp, native, rv32emu<br/>each run in a fresh root directory"]
  B2 --> R2["run the reference natively"]
  R1 --> J["judge<br/>the project's check, then stdout,<br/>exit code and output files against the reference"]
  R2 --> J
  J --> O["results.json<br/>report.md"]
  style J fill:#e8f0fe,stroke:#257de0
  style O fill:#fff4e5,stroke:#f47230
```

Each stage has a reason for its shape.

**Fetch treats archives as untrusted.** `fetch.ts` downloads with `curl --proto =https,file --proto-redir =https --max-redirs 5`, checks the SHA-256 before anything else reads the file (a mismatch deletes the archive and stops), extracts with `tar --no-same-owner --no-same-permissions` or `unzip` into a new empty directory, and removes symbolic links that point outside the extraction. Nothing from an archive is ever executed on the host; the harness only parses and compiles it. The two downloads used by the side scripts, Emscripten 7.0.2's tests and Csmith's runtime headers, are pinned the same way.

**The reference links ctk-c's C library.** The reference build compiles ctk-c's library once with clang (`-O2 -fno-builtin`), compiles each project source with `clang --target=wasm32 -mbulk-memory -nostdlib -nostdinc -isystem libc/include -O2`, and links with rust-lld, passing the library between `--start-lib` and `--end-lib` so that it behaves as an archive (only the members a program needs are linked). Using ctk-c's library on both sides means that a difference in output is a difference between the two compilers, never between two C libraries' `printf` or `strtod`. It also means a bug in ctk-c's library would show up in both builds and pass the comparison, which is why there is a third oracle (below).

**Every run gets a fresh directory.** A run executes in `<work>/<project>/<program>/<run>/<engine>/root`, with the manifest's input files copied in (links dereferenced and checked to stay inside). A program that writes files cannot see another run's files, and the files it writes can be compared with the reference's. The interpreter and rv32emu runs happen in a child process that loads the directory into an in-memory file system and writes it back at the end (section 3); the native runs get the directory itself.

**The judge reports the first difference and a class.** After all runs finish, each is matched with its reference run by the key `project/program/run/engine`, so the pool can run engines and references in any order. A failing run is put into one of ten classes (refused feature, missing library function, compiler crash, link error, compile error, wrong output, trap, timeout, engine error, reference build failed), and `report.md` shows the first differing line. A campaign then reads as a table per project and engine, which is the table of section 1.1.

### 2.3 Three oracles

A test is only as strong as what it compares against, and each oracle here has a blind spot that another covers:

| oracle | catches | misses |
|---|---|---|
| the project's own checks (CoreMark's CRCs, Embench's `verify`, Lua's assertions and `final OK !!!`, QuickJS's tests, `speedtest1`'s verification hash) | wrong results the authors anticipated | output that is wrong in a way no assertion looks at |
| clang → wasm32 with ctk-c's library | any difference in output between the two compilers | bugs in ctk-c's C library (both builds share it); programs clang cannot build for wasm32 (Lua's `setjmp`) |
| a native gcc build with glibc | bugs in ctk-c's library, and anything wasm32-specific in both compilers | nothing by itself, but it legitimately differs from wasm32 (64-bit `long` and pointers, glibc's formatting); where it does for that reason, the wasm32 reference decides |

The third oracle was not in the original plan, which treated downloaded code as something to compile, never to build or run on the host. The user changed that midway, relayed by the coordinator: "you can build and run it, it's vetted source. that's ok". The pinned, checksummed releases could from then on be built natively in their own directories, never in the repository and with nothing installed system-wide. SQLite's verification hashes were then checked against gcc's build (with the same VFS), Lua's benchmark scripts printed the same checksums under gcc's Lua as under ctk-c's, and QuickJS's own Makefile tests passed natively before ctk-c's build was compared with them. On rv32emu, the database files that SQLite's file runs write are byte-identical to the reference's.

### 2.4 The timing protocol

Timing moved twice during the ticket. It started on a benchmark VM on another host and moved to uu.local after the user's instruction "move all tests from pve to uu which is beefy beefy". On uu, throughput work (builds, campaigns, fuzzing) runs on most cores, and timed runs take a lock and run on reserved cores (CPU 15 for these numbers) through `19-uu-timed.sh`, which records the load, the busy fraction of the other reserved cores and the clock of the timing core before and after. Each command runs once untimed with its output checked against gcc's, then 3 or 5 times timed, each in a fresh process; the medians are reported, with the minimum. The diaries hold the results JSON of every timed run in full, so every ratio in this report can be recomputed from them, and the figures above were.

## 3. Files, and a larger C library

The C library of the earlier reports could print, allocate, format and parse numbers, and do arithmetic. A program could not open a file. SQLite and Lua's test suite open many, QuickJS's `os` module lists directories, and almost every real program reads its input from somewhere other than stdin. The first part of the ticket's library work was therefore a file system in each WASI host.

### 3.1 One preopened directory, named "/"

WASI preview 1 has no global file system. A host *preopens* directories and hands the program a descriptor for each; every path the program opens is resolved relative to one of them (`path_open(dirfd, path, …)`). ctk-c's design keeps this as simple as WASI allows: every host preopens exactly one directory, as descriptor 3, and names it `/`. The C library's `open`, `fopen`, `stat`, `unlink`, `mkdir` and so on resolve absolute and relative paths against it (the working directory is `/`, and `chdir` only to the root). A program sees a small Unix-like tree; the host decides what is in it.

Each engine's host implements that directory differently:

| engine | the directory `/` | confinement |
|---|---|---|
| interp, rv32emu | an in-memory file system (`memFS` in `src/wasi.ts`), loaded from a host directory before the run and written back after it (`src/memdir.ts`) | nothing outside the loaded tree exists for the program |
| native | a host directory given with `--dir`, used directly | the kernel: every open goes through `openat2` with `RESOLVE_BENEATH` |

The native host is where a mistake would matter, since it touches the real file system. Every name it opens goes through one function:

```c
/* apps/c/native/wasi-host.c: openat2 beneath the directory descriptor:
   no absolute paths, no `..` out of it, no symbolic links */
static int open_beneath(int dirfd, const char *path, uint64_t flags, uint64_t mode) {
  struct open_how how = {.flags = flags | O_CLOEXEC, .mode = mode,
                         .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS};
  long r;
  do r = syscall(SYS_openat2, dirfd, path, &how, sizeof how);
  while (r < 0 && errno == EINTR);
  return (int)r;
}
```

The kernel, not the host's string handling, refuses absolute paths, `..` that would leave the directory and symbolic links. Calls that act on a name inside a directory (`unlinkat`, `mkdirat`, `renameat`) first open the parent directory the same way and then pass only the last component, which cannot leave it. `test/wasi-fs.test.ts` checks the refusals.

### 3.2 stdio on descriptors

With descriptors in place, `stdio.c` was rebuilt as buffered streams over them: `fopen`, `fdopen`, `freopen`, `fseek`/`ftell` and their `o` forms, `getline`, `tmpfile`, `remove`, `rename`. One design detail is there because of the board rather than the ladder. Moving a descriptor back over input that was read ahead needs WASI's `fd_seek`, and the ESP32-P4 firmware's WASI has no `fd_seek`. A WebAssembly module imports every host function it references, so a library that called `fd_seek` from `fflush` would make every program that prints import it and fail to link on the board. The library therefore calls it through a pointer that only the functions which open streams set:

```c
/* apps/c/libc/src/stdio.c */
static void (*seek_back)(int fd, long long back);
static void seek_back_fd(int fd, long long back) { __ctk_lseek(fd, -back, SEEK_CUR); }
```

`fopen`, `fdopen`, `freopen` and `tmpfile` assign `seek_back = seek_back_fd`. ctk-c generates only the functions a program reaches, so in a program that only prints, or only reads stdin, `seek_back_fd` is never generated and the module imports no `fd_seek`; `fflush(stdin)` in such a program drops the buffered input without moving the descriptor.

### 3.3 What the projects needed beyond files

Each rung then asked for its own slice of POSIX. The library grew from 13 headers and 3,711 lines of C in 14 files (on `main` before the merge) to 29 headers and 5,383 lines in 29 files at fef66eb (counted for this report with `git show REV:FILE | wc -l`). The sixteen new headers are `dirent.h`, `dlfcn.h`, `fcntl.h`, `fenv.h`, `locale.h`, `malloc.h`, `poll.h`, `pthread.h`, `signal.h`, `sys/ioctl.h`, `sys/stat.h`, `sys/time.h`, `sys/types.h`, `sys/wait.h`, `termios.h` and `unistd.h`. The rule for each function was: make it work where WASI can, and fail the way POSIX allows where it cannot.

| need | who needed it | what the library does |
|---|---|---|
| files, `stat`, `unlink`, `ftruncate`, `fsync`, `pread`/`pwrite` | SQLite's VFS, Lua's `io` and `os`, zlib's `minigzip` | through `path_open` and WASI's descriptor calls |
| `strftime`, `mktime`, `asctime`, `ctime`, `setlocale`, `localeconv`, `signal`, `raise` | Lua's `os.date` and `os.time`, its suite | implemented; local time is UTC |
| `opendir`/`readdir`, `realpath`, `setenv`/`environ`, `clock_gettime`, `nanosleep`, `poll` with a timeout | QuickJS's `std` and `os` modules | implemented over WASI's calls |
| one-thread `pthread.h` (mutexes, `once`, keys; no `pthread_create`) | QuickJS | implemented for one thread |
| `fork`, `exec*`, `pipe`, `dup`, `popen`, `waitpid`, `dlopen`, `tcgetattr`, `ioctl` | QuickJS's `os` module | fail with ENOSYS, ECHILD, a `dlerror` or ENOTTY |

Rather than replace QuickJS's `quickjs-libc.c` with a smaller one of our own, the QuickJS agent compiled the real file, so the library grew the headers it includes. Lua's suite has a documented switch for platforms without processes: run with `_port=true` and `main.lua` skips the tests that start the stand-alone interpreter through `os.execute` and `io.popen`.

Writing these functions found one bug worth recording. A test of the new `signal.h` against glibc's output printed `raise 0 got 0` where glibc printed `got 10`: the signal had been ignored. ctk-c's `SIG_IGN` was `(__sighandler_t)1`, the conventional value. In WebAssembly a function pointer is an index into the module's function table, and ctk-c gives the first address-taken function index 1, so the test's handler *was* `SIG_IGN`. `SIG_IGN` is now `(__sighandler_t)-2`, which no table index can be. The same class of assumption, that small integers are not valid function pointers, holds on every native platform and fails here.

SQLite did not get POSIX file locking. Its `os_unix.c` needs `fcntl` locks, `mmap`, threads and more; the SQLite agent wrote a VFS of about 230 lines over the calls the library has, with locks always granted, temporary files deleted on close, and a fixed xorshift sequence for SQLite's randomness so that every build makes the same choices. The same `vfs.c` goes into ctk-c's build, clang's and gcc's, so `speedtest1` is the same program in all of them. Two of its first bugs were about where `/` is: it made relative names absolute by prefixing `/`, which is right under WASI and wrong natively, so `xFullPathname` now prefixes `getcwd()` (which is `/` under ctk-c).

Two resource limits showed up in Lua's suite. `cstack.lua` overflowed the default 64 KB *shadow stack* (the region of linear memory where ctk-c keeps locals whose address is taken; WebAssembly's own stack is not addressable) in recursive `gsub` matching; Lua's runs use `--stack-size 1048576`. A shadow-stack overflow currently runs into the static data below it before anything traps; a guard that would make it a clean error is listed as not done. And `files.lua` asserts that `os.getenv("PATH")` is a string, so the manifest gives Lua's runs a `PATH`.

## 4. setjmp and longjmp by returning

### 4.1 The constraint

`setjmp(env)` records "where we are" in a `jmp_buf` and returns 0. A later `longjmp(env, v)`, from any depth of calls below, abandons every frame in between and makes that `setjmp` return again, this time with `v`. Native implementations save and restore registers: the stack pointer, the program counter and the callee-saved registers. Lua raises every error this way (`luaD_throw`), and many C libraries recover from errors this way; cJSON's test framework Unity uses it to abort a failed test.

WebAssembly cannot do either half. A module has no access to its own call stack, no way to name a return address and no instruction that leaves several frames at once. WebAssembly's exception-handling proposal adds the last of these, and clang uses it to compile `setjmp` for wasm32, but apps/wasm's engines implement WebAssembly 2.0 without that proposal, and ctk-c's modules must run unchanged on all of them and on the ESP32-P4's firmware. So `setjmp` and `longjmp` have to be built from ordinary instructions. The setjmp agent's design, written down in the ticket's reference document "setjmp and longjmp in ctk-c", does it with one idea: **a `longjmp` does not jump; it returns.**

### 4.2 The state: five globals and a 16-byte `jmp_buf`

A module that uses `setjmp` or `longjmp` gets five globals after the stack pointer (0) and the heap base (1):

| global | name | meaning |
|---|---|---|
| 2 | `$jtok` | the token of the activation a `longjmp` is unwinding to; 0 when no unwinding is under way |
| 3 | `$jsite` | the landing site: the entry in the target function's dispatch where the `setjmp`'s statement continues |
| 4 | `$jval` | the value `setjmp` returns there (never 0) |
| 5 | `$jsp` | the shadow stack pointer at the time of the `setjmp` |
| 6 | `$jctr` | the last token handed out |

A *token* identifies one activation of a function that contains `setjmp`. Such a function takes a fresh token from the counter in its prologue (`$jctr + 1`), so two activations of the same function, for example in recursion, have different tokens. The `jmp_buf` holds the token, the site and the stack pointer; the header is ours and short:

```c
/* apps/c/libc/include/setjmp.h */
typedef struct __ctk_jmp_buf { unsigned long __token, __site, __sp, __reserved; } jmp_buf[1];
#define setjmp(env) __builtin_setjmp(env)
_Noreturn void longjmp(jmp_buf env, int val);
```

and the library's `longjmp` is the compiler's builtin (`void longjmp(jmp_buf env, int val) { __builtin_longjmp(env, val); }`).

### 4.3 Three pieces of generated code

Take a small program, the reference document's own example:

```c
#include <setjmp.h>
static jmp_buf b;
static void thrower(int x) { if (x > 3) longjmp(b, x); }
static int middle(int x) { thrower(x); return x + 1; }
int main(int argc, char **argv) {
  int r = setjmp(b);
  if (r) return r;
  return middle(argc);
}
```

**The `longjmp` stores the target and branches to its function's pad.** In `thrower`, `__builtin_longjmp` reads the `jmp_buf`, sets the globals, and branches to the *pad*, a labelled block at the end of the function that returns (with a zero result, which nobody will read):

```ts
// apps/c/src/codegen.ts: __builtin_longjmp(env, v)
return b.seq(
  this.set(env, this.gen(e.args[0])),
  this.set(v, this.gen(e.args[1])),
  b['global.set'](word(JB_SITE), { global: G_JSITE }),
  b['global.set'](word(JB_SP), { global: G_JSP }),
  // longjmp(env, 0) makes setjmp return 1 (C11 7.13.2.1p4)
  b['global.set'](b.select(this.get(v), this.i32(1), this.get(v)), { global: G_JVAL }),
  // a jmp_buf no setjmp has filled (token 0) gets a token no activation has: the unwinding reaches the entry point
  this.set(t, word(JB_TOKEN)),
  b['global.set'](b.select(this.get(t), this.i32(-1), this.get(t)), { global: G_JTOK }),
  b.br({ label: this.pad() }),
);
```

**Every call that may unwind is followed by a test.** `middle` calls `thrower`, which may unwind, so right after the call it reads `$jtok` and, if an unwinding is under way, branches to its own pad and returns. On the left is `middle` in a program with no `longjmp` anywhere; on the right the same function with it (`ctk-c --wat`):

```wat
;; no longjmp in the program               ;; with longjmp
(func $middle (param i32) (result i32)      (func $middle (param i32) (result i32)
  local.get 0                                 block                 ;; the pad
  call $thrower                                 local.get 0
  local.get 0                                   call $thrower
  i32.const 1                                   global.get 2        ;; $jtok
  i32.add                                       br_if 0             ;; unwinding: to the pad
  return)                                       local.get 0
                                                i32.const 1
                                                i32.add
                                                return
                                              end
                                              i32.const 0           ;; the pad: return
                                              return)
```

On RV32 the test is two instructions after the call, `lw a0, 60(s9)` (the global, through the backend's context register) and `bnez a0, pad`.

**The function with the `setjmp` lands instead of returning.** `main` is compiled in the basic-block scheme of section 1.3: a `loop` around a `br_table` on a `state` local. The `setjmp` ends a basic block. Its code stores the activation's token, the site number and the current stack pointer into the `jmp_buf` and sets the local that holds the `setjmp`'s value to 0; the rest of the statement (`r = …`) starts a new block, the *landing block*, which reads the value from that local. In ctk-c the split is `sjSplit`:

```ts
// apps/c/src/codegen.ts: a statement with a setjmp is split at it
const env = this.newLocal('i32');
const k = this.i32(0); // the landing block's index, known after the layout (cfgBody)
const bb = this.newBB();
this.sjSites.push({ bb, site: k });
this.emit(
  b.seq(
    this.set(env, this.gen(site.args[0])),
    b['i32.store'](this.get(env), this.get(this.tokLocal), { offset: JB_TOKEN, align: 2 }),
    b['i32.store'](this.get(env), k, { offset: JB_SITE, align: 2 }),
    b['i32.store'](this.get(env), b['global.get']({ global: 0 }), { offset: JB_SP, align: 2 }),
    this.set(this.sjvLocal, this.i32(0)),
  ),
);
this.startBB(bb);
```

The pad of a function with `setjmp` sits inside its dispatch loop. When an unwinding reaches it, it compares `$jtok` with its own token. If they match, this activation is the target: it takes the value, restores the stack pointer, clears `$jtok`, sets the state to the landing site and branches to the dispatch, which enters the landing block. If not, it returns and the unwinding continues:

```ts
// apps/c/src/codegen.ts: padLoop
const land = b.if(
  this.op('i32.eq', b['global.get']({ global: G_JTOK }), this.get(this.tokLocal)),
  b.seq(
    this.set(this.sjvLocal, b['global.get']({ global: G_JVAL })),
    b['global.set'](b['global.get']({ global: G_JSP }), { global: 0 }),
    b['global.set'](this.i32(0), { global: G_JTOK }),
    this.set(state, b['global.get']({ global: G_JSITE })),
    b.br({ label: L }),
  ),
  b.seq(),
  { label: this.label(), type: '' },
);
return b.loop(b.blk(acc, { label: this.padLabel, type: '' }), land, this.unwindAction(), { label: L, type: '' });
```

The whole sequence for `main → middle → thrower` with `argc` above 3:

```mermaid
sequenceDiagram
  participant M as main (has setjmp, its token say 7)
  participant D as middle
  participant T as thrower
  M->>M: setjmp(b) stores token 7, site 1 and sp in b, value 0
  M->>D: call middle(argc)
  D->>T: call thrower(x)
  T->>T: longjmp(b, x) sets $jsite = 1, $jsp = sp, $jval = x, $jtok = 7
  T-->>D: br pad, return
  D->>D: global.get $jtok is 7, br_if pad
  D-->>M: return
  M->>M: global.get $jtok is 7, br_if pad
  M->>M: pad sees $jtok equal to its token, value = $jval, SP = $jsp, $jtok = 0, state = $jsite
  M->>M: br to the dispatch, which enters the landing block, r = x, return r
```

Two details make the landing correct. The stack pointer is restored because the frames in between have returned normally and given their shadow-stack space back, but a function that called `alloca` in the target, or the `setjmp`'s function itself after the `setjmp`, may have moved it; one of GCC's torture tests (`pr64242.c`) checks exactly that. And the landing goes through the dispatch, which is why the function must be in the basic-block scheme: WebAssembly's structured control flow cannot branch into the middle of a block from outside it, but the dispatch can enter any block it lists.

### 4.4 Which calls get the test

Testing after every call in the program would cost every program, including the 4,442 modules of the existing corpora that never call `longjmp`. ctk-c instead decides over the whole program, C library included, which functions *may unwind*: those containing a `longjmp`, those calling a function that may, and those making an indirect call whose signature is the signature of an address-taken function that may. The last rule is needed because the C library's `qsort` may call a comparator that `longjmp`s, and an indirect call of another signature would trap before it got there.

```ts
// apps/c/src/codegen.ts: ModuleGen.unwindAnalysis, the fixpoint
for (const [s, it] of info) if (it.longjmp) this.unwinds.add(s);
for (let changed = this.unwinds.size > 0; changed; ) {
  changed = false;
  for (const s of this.unwinds)
    if (this.tabled.has(s)) {
      const t = this.sig(s.type as CType & { k: 'func' });
      this.unwindTypes.add(`${t.params.join(',')}>${t.results.join(',')}`);
    }
  for (const [s, it] of info)
    if (!this.unwinds.has(s) && (it.direct.some(d => this.unwinds.has(d)) || it.indirect.some(k => this.unwindTypes.has(k)))) {
      this.unwinds.add(s);
      changed = true;
    }
}
```

Only calls to functions in `unwinds` get the test. A program that never reaches a `longjmp` gets no globals, no tests and no pads, and compiles to the module it compiled to before the feature. The setjmp agent checked that claim with module hashes over every corpus at every optimization setting: of 4,442 modules, 4,432 were byte-identical before and after, and the 10 that differed were five GCC torture tests that use `setjmp` themselves, at two settings, which had been compile errors before. Because the 13 benchmarks' modules are byte-identical, their RV32 images and P4 cycle counts are unchanged by construction.

The analysis also finds the *entry points*: exported functions that nothing in the module calls and whose address is not taken, in practice `_start`. An unwinding that reaches an entry point has no target left; there the pad calls the library's `__ctk_longjmp_lost`, which prints "longjmp: the jmp_buf's setjmp is not active (its function has returned, or setjmp was never called)" and aborts with status 134. C calls such a `longjmp` undefined behaviour; ctk-c makes it a clean error instead of a jump into a dead frame.

### 4.5 What it costs, and the evidence that it works

The costs are local and countable: two WebAssembly instructions after each call that may unwind (two RV32 instructions), a pad per function with such calls, and for each function with `setjmp` a token prologue of five instructions, three stores and a local per site, the landing code, and the basic-block scheme for that function. To measure the worst case, the setjmp agent wrote `callheavy.c`, a program that is almost nothing but calls to tiny functions that may raise (a recursive Fibonacci, a tree walk through a function pointer, and a small VM whose instructions are functions), in two versions: one whose error path calls `exit`, one whose error path calls `longjmp`. Counted on the P4 cycle model at `-O1`:

| build | wasm bytes | flag tests | RV32 code bytes | retired instructions | cycles | against the `exit` build |
|---|--:|--:|--:|--:|--:|--:|
| error path exits | 11,034 | 0 | 30,724 | 5,991,192 | 7,772,031 | |
| error path longjmps | 11,672 | 18 | 31,652 | 6,494,631 | 8,662,633 | +8.40 % instructions, +11.46 % cycles |
| exits, a `setjmp` per VM run (as `lua_pcall`) | 11,124 | 0 | 31,032 | 6,064,651 | 7,857,933 | |
| longjmps, a `setjmp` per VM run | 11,947 | 19 | 32,192 | 6,734,099 | 9,017,707 | +11.04 % instructions, +14.76 % cycles |

That is about 2 instructions and 3.5 cycles per executed call to a may-unwind function (503,000 extra instructions for about 250,000 such calls). On real programs the cost is smaller than on this worst case: Lua with its `setjmp` and `lua-nothrow` through ctk-c differ by at most 8 % in either direction on the four timed scripts (`fib` 5 % slower, `spectral` 8 % faster), which the SQLite and Lua agent attributed to layout noise as much as to the tests. ctk-c's `lua` module is 232,343 bytes against `lua-nothrow`'s 216,101.

The correctness evidence comes from code nobody on the project wrote:

- **Emscripten's tests.** Emscripten 7.0.2's `setjmp`/`longjmp` tests (pinned by SHA-256, fetched into a fresh directory, judged by Emscripten's own `do_run` rule: the expected text contained in the output, plus the asserted exit code) pass 18 of 20 on every engine and configuration: interp, native and rv32emu (and wazero, still present then), each at `-O1`, `-O0` and `--goto-all`. `test_setjmp_many` runs 1,000 `setjmp` calls on one `jmp_buf`. Of the two failures, one runs JavaScript through `emscripten_run_script`, and the other uses `intptr_t` without including `<stdint.h>` (musl's headers expose it, ctk-c's do not); with the include added it gives the expected output.
- **GCC's torture tests.** The six execution tests that use `setjmp` or `__builtin_setjmp` (excluded from the 1,455 of the earlier reports because they require `indirect_jumps`) pass 5 of 6 everywhere; the sixth contains inline assembly, which ctk-c refuses.
- **Lua's test suite**, which raises and catches errors constantly, and **cJSON's Unity tests**, whose manifest still runs them without `setjmp` (see the inconsistencies section).
- **The project's own test matrix** (`test/sjlj.test.ts`): 149 tests, each program compiled once per configuration and run on every engine, among them `optimizer.c`, which checks that values cached in locals across may-unwind calls, loop-invariant expressions in loops around calls that `longjmp`, and tail recursion with a `longjmp` at the bottom all survive an unwinding.

### 4.6 What C leaves undefined, and what ctk-c does

The design makes some choices where C allows several. A non-volatile local of the `setjmp`'s function that was changed between the `setjmp` and the `longjmp` is *indeterminate* in C11 (7.13.2.1p3); in ctk-c it has its latest value, because locals are never restored, while gcc and clang at `-O1` often give the old one (torture's `pr60003.c` checks the latest value, and passes). `longjmp(env, 0)` makes `setjmp` return 1, as C requires. `setjmp` may stand anywhere in a statement where it is evaluated before everything else (`x = setjmp(b)`, `f(setjmp(b))`, `setjmp(b) && f()`), which is more than C11 7.13.1.1 promises; after `&&`, `||` or a comma, in an arm of `?:`, or twice in one statement it is a compile error with a message that cites the standard. A `longjmp` cannot unwind through a host function, which is not a restriction in practice because no host here calls back into the module. And the token counter is 32 bits: after 2^32 activations of functions with `setjmp` it wraps, and a stale `jmp_buf` could then match a new frame.

The optimizer had to respect the unwinding as control flow. The test is part of the call node and the pad an enclosing labelled block, so the passes see a branch from every such call. Common-subexpression elimination never reuses a value computed before a landing block inside it, and never reuses a load across a call; loop-invariant code motion never moves a call; the inliner takes only straight-line leaf functions, which cannot unwind; and tail-recursion elimination renames a call's pad label with the rest of the labels it copies. A check in the optimizer's tree validator (`checkTree`) verifies after every pass that each call's pad is an open label.

## 5. What real programs found in the compiler

The earlier reports gated ctk-c on c-testsuite (216 to 217 of 220 passing), GCC's 1,455 torture tests and its own programs, and fuzzed nothing. Real programs differ from those corpora in size, in idiom and in the C features they lean on. Four compiler bugs and two small missing features surfaced in the projects themselves; each was fixed in a commit of its own with a regression test.

### 5.1 `constructor` is not a keyword

The first compile of QuickJS stopped in `quickjs.h` with a message that gave the cause away:

```
quickjs.h:1030:18: error: expected an identifier or '(' before 'function Object() { [native code] }'
```

Line 1030 is `JSCFunction *constructor;`. ctk-c's parser looked identifiers up in a plain JavaScript object mapping GNU keyword spellings (`__inline__`, `__typeof__`, …) to keywords, and `constructor` found `Object.prototype.constructor`, a function, which the parser took for a keyword. The fix (e8e99bc) asks for the object's own properties only. Lua's `lparser.c` has a function named `constructor` too, so the fix went in as a commit of its own and was cherry-picked to the other agents' branches. A compiler written in JavaScript has this class of bug wherever a plain object is used as a map from source names; the commit names `constructor`, `toString` and `__proto__` and adds a regression test.

### 5.2 A dispatch that listed every block

ctk-c compiled SQLite's amalgamation and `speedtest1` at the first attempt: 821,005 bytes in 31.7 s with no source change. The native engine then crashed after 445.51 s and 3,960,288 KB of memory:

```
RangeError: Set maximum size exceeded
    at Set.add (<anonymous>)
    at Round.addEdge (apps/wasm/src/backend/common/regalloc.ts:528:17)
    …
    at emitModule (apps/wasm/src/backend/x64/module.ts:166:11)
```

The x86-64 backend's register allocator had tried to put more entries into one JavaScript `Set` than V8 allows; the SQLite agent put the interference graph at more than 2^24/2 edges. The SQLite agent's function statistics showed which function, and why it was ctk-c's doing rather than the backend's:

| `sqlite3VdbeExec` | instructions | locals | blocks | loops | `br_table` targets |
|---|--:|--:|--:|--:|--:|
| ctk-c | 16,945 | 547 | 1,702 | 1 | 1,602 |
| clang | 22,509 | 47 | 1,088 | 75 | 271 |

`sqlite3VdbeExec` contains `goto`, so ctk-c compiles it in the basic-block scheme, and that scheme's dispatch `br_table` listed every basic block. For an engine, every entry of a `br_table` is a successor of the loop's head, so every one of the 1,600 blocks could follow every other through the loop. A local that some block reads before writing it is then live around the whole loop, and with 547 locals the interference graph exceeded the `Set`.

Most blocks never need the dispatch. A forward jump is a `br` out of nested blocks, which structured control flow expresses directly; only a *backward* jump has to set the state and go back to the loop's head. The fix (05c4489) makes the dispatch list only three kinds of block: the entry (state 0), the targets of backward jumps and the landing blocks of `setjmp` sites, numbered as they are found:

```ts
// apps/c/src/codegen.ts: cfgBody
// The dispatch enters only the blocks that need it: the entry (state 0), the targets of backward jumps and the
// landing blocks of setjmp sites, numbered in the order they are found. A br_table over every block would make
// every block a successor of the loop's head for the engines, which then see every local that some block reads
// before writing it as live around the whole loop: sqlite3VdbeExec (1600 blocks, 547 locals) made apps/wasm's
// register allocator exceed the size of a JavaScript Set with its interference graph.
const entries = [0];
const entryOf = new Map<number, number>([[0, 0]]);
const enter = (j: number): number => {
  let k = entryOf.get(j);
  if (k === undefined) {
    entryOf.set(j, (k = entries.length));
    entries.push(j);
  }
  return k;
};
for (const { bb } of this.sjSites) enter(index.get(bb)!);
const jump = (from: number, to: BB): Node | null => {
  const j = index.get(to)!;
  if (j === from + 1) return null;
  if (j > from) return b.br({ label: X[j] });
  backward = true;
  return b.seq(this.set(state, this.i32(enter(j))), b.br({ label: L }));
};
```

After the fix the native engine compiled the module in 52 s with 2,264,024 KB of memory, and later, with the other fixes in, in 39 s and 1.5 GB. The change also changed what a `setjmp` site stores: `$jsite` is now the site's entry number in the dispatch, not its block index. The crash itself is a backend weakness (a huge function should make the allocator degrade, not throw), noted for apps/wasm's owner.

### 5.3 A constant folded into an offset across a wrap

With the dispatch fixed, `speedtest1`'s test 140 trapped with "out of bounds memory access" on both the interpreter and the native engine, and so did a one-line SQL script, `SELECT printf('%.1f', 3.14159);`. Two engines agreeing on a trap pointed at the module, not an engine. The SQLite agent bisected first over passes (the program is correct with `reassoc` off), then over functions with a temporary hook that ran `reassoc` only in a listed half of them, and arrived at SQLite's `powerOfTen`, which reads `aScale[g + 13]` with `g` between −13 and 12.

WebAssembly's loads and stores have a constant *offset* immediate, added to the address operand without wrapping: `i32.load offset=o (x)` reads at `x + o` computed in more than 32 bits, and traps if that is past the end of memory. ctk-c's peephole rule moved a constant `c` from an address `x + c` into the offset, turning `load(x + c)` into `load(x) offset=c`. That is exact only if `x + c` does not wrap in 32 bits. For `aScale[g + 13]`, `reassoc` had rewritten the address as `(g << 3) + (aScale + 104)`, the peephole then moved `aScale + 104` into the offset, and for negative `g` the access went to 2^32 + aScale + 104 + 8g, far past memory. Reduced, `buf[i + 1]` with `i = −1` trapped at `-O1` even without `reassoc`, because another peephole rule already gathers `i + (buf + 1)`. This is wrong code in the default pipeline for any program that indexes a global array with a negative partial index.

The fix (8b7d3e7) folds only when the sum provably cannot wrap, and the argument is in the code:

```ts
// apps/c/src/opt.ts
/**
 * whether load(x + c) offset o may become load(x) offset o + c (c ≥ 0). The program accesses A = r + o with
 * r = (x + c) mod 2^32; with c in the offset, wasm accesses x + c + o computed without wrapping (x taken as unsigned),
 * which is A unless x + c ≥ 2^32, and that happens exactly when r < c. An access the program may make is to an
 * object, so A ≥ LOWEST_OBJECT and r ≥ LOWEST_OBJECT - o: when o + c ≤ LOWEST_OBJECT, r ≥ c and the fold is exact.
 * Otherwise c is (or holds) a global's address, or o is a large field's offset, and the rest of the sum may be
 * negative […] So then x must be known to lie in [0, 2^31) (nonNegBound): with c < 2^31 (a non-negative i32 constant),
 * x + c < 2^32 and nothing wraps.
 */
const foldable = (x: Node, c: number, offset: number): boolean =>
  c >= 0 && offset + c <= 0xffffffff && (offset + c <= LOWEST_OBJECT || nonNegBound(x) !== null);
```

`LOWEST_OBJECT` is 1024: ctk-c places static data from address 1024, the shadow stack above it and the heap above that, so no object lives below 1024. A small constant, such as a field offset under 1024, therefore cannot make a valid access wrap, and stays foldable unconditionally; a large one (a global's address) folds only when a small range analysis, `nonNegBound`, proves the rest of the sum non-negative. The argument depends on the memory layout, and the code says so; a layout that put the stack below the data would break it.

The cost was counted rather than timed, on the thirteen small benchmarks: nine are unchanged, and four grow by 2 to 10 instructions (`nbody` +2, `fannkuch` +9, `sha256` +10, `jacobi2d` +7) because a few offsets above 1024 are no longer folded. The regression test `neg-index.c` runs `buf[i + 1]`, `tab[g + 13]`, `words[i + 3]` and a store at `-O0`, `-O1` and `-O1` without `reassoc` on every engine. The same question, when an address fold is exact, was answered for apps/wasm's own backend in [[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|Wasm phase 3]]; this was the producer's side of it.

Why had nothing caught it? c-testsuite's and torture's baselines were measured with the bug in place, so none of their programs reaches the failing case at run time. Csmith generates only programs without undefined behaviour and keeps array indices in range by construction; it never forms `a[e + k]` where `e` alone is negative and only the sum is a valid index. The fuzz agent then wrote a generator for exactly that shape (section 7.3), which finds the bug in 384 of 768 cases before the fix and in none after it.

### 5.4 A dense `switch` in the basic-block scheme

In the basic-block scheme a `switch` was lowered as a chain of compares and `br_if`s, one per case: about 190 in SQLite's VDBE and 83 in Lua's VM, paid before every bytecode instruction. ctk-c's structured lowering already used one `br_table` for a dense switch. The fix (8f13515) does the same in the basic-block scheme when the switch is on an `i32`, has at least 4 cases, a range of at most 4,096 and at most 3·cases + 4 (the structured lowering's rule), and every case block and the default come after the switch's block, so that each target is a forward branch out of nested blocks. A Lua loop of 100,000 iterations on the interpreter went from 28.2 s to 13.2 s (wall time on the laptop, not a timing run). A switch whose default lies before it keeps the chain.

### 5.5 Smaller additions

- **`_Atomic(T)` and `<stdatomic.h>`.** `quickjs-libc.c` writes `atomic_fetch_add((_Atomic(uint32_t) *)ptr, v)`. ctk-c already dropped the `_Atomic` qualifier; `_Atomic(T)` as a type specifier now means `T`, and ctk-c ships a `<stdatomic.h>` whose operations are plain loads and stores in statement expressions, which is exact for a single thread (cdb0b4e).
- **`__builtin_frame_address(0)`** returns the shadow stack pointer (`global.get 0`), which is what QuickJS's `CONFIG_STACK_CHECK` compares against its stack limit; other levels are refused.
- **A program's variable may share its name with a library function** (a0f7eb4): Embench's `statemate` has a variable named `time`.

## 6. RV32: frames, far branches and the size gap

The rv32emu column of the ladder runs the code the ESP32-P4 would run. Getting SQLite and QuickJS into it took two changes to apps/wasm's RV32 side, and measuring them exposed the largest remaining gap in the project.

### 6.1 Two stacks, and QuickJS's recursion

A ctk-c program has two stacks. The *shadow stack* lives in linear memory and holds the locals whose address is taken (arrays, structs passed by address, anything `&`-ed); the engine's *machine stack* holds the frames the backend makes, including the spill slots of its register allocator. A recursion can exhaust either. QuickJS guards against deep JavaScript recursion with `CONFIG_STACK_CHECK`, which compares `__builtin_frame_address(0)` against a limit; under ctk-c that is the shadow stack pointer, so QuickJS sees only one of the two stacks.

The QuickJS agent measured recursion depth for a simple recursive JavaScript function on each engine:

| engine | ctk-c's `qjs` | clang's `qjs` |
|---|---|---|
| native x86-64, 8 MiB machine stack | 5,250 levels, then a trap ("call stack exhausted") | 4,350 levels, then QuickJS's `InternalError` at 4,400 |
| interpreter | 5,400 levels, then `InternalError` at 5,500 | 4,300 levels, then `InternalError` at 4,400 |
| rv32emu, 1 MiB machine stack | 330 levels, then a trap | 1,660 levels, then a trap |

Per level ctk-c uses less shadow stack than clang (192 bytes against 240) and slightly more x86-64 machine stack (1.59 KB against 1.46 KB), so natively the machine stack runs out before QuickJS's shadow-stack check fires, and the program traps where clang's throws a catchable JavaScript error. On RV32 the difference was far larger: 3.17 KB of machine stack per level against clang's 0.63 KB. The frame of `JS_CallInternal` alone was 3,104 bytes against clang's 624.

The cause was the RV32 backend's spill slots. apps/wasm's x86-64 backend already *coalesced* them (two spilled values that are never live at the same time share a slot); the RV32 backend gave every spilled value its own. The coordinator connected the existing coalescing to the RV32 backend (949378e, cherry-picked onto the ladder as d71bdf2), and the QuickJS agent measured again on the same modules:

| | before | after coalescing |
|---|--:|--:|
| `JS_CallInternal` RV32 frame, ctk-c | 3,104 B | 752 B |
| `JS_CallInternal` RV32 frame, clang | 624 B | 608 B |
| `lre_exec_backtrack` RV32 frame, ctk-c | 2,416 B | 912 B |
| rv32emu recursion depth, ctk-c | 330 | 1,380 |
| rv32emu recursion depth, clang | 1,660 | 1,700 |
| P4 (256 KiB machine stack), estimated depth, ctk-c | about 78 | about 335 |

Why ctk-c's frames suffered so much more than clang's is not measured separately in the diaries; it is consistent with the basic-block scheme giving its functions many more locals than clang's (547 against 47 in `sqlite3VdbeExec`), since more locals mean more spilled values, and without coalescing every one of them costs a slot. The native-trap behaviour remains: a frame address that sees the machine stack, so that QuickJS's check would fire first on every engine, was proposed and not built.

### 6.2 Branches beyond ±1 MiB

The first full campaign on rv32emu failed for SQLite before running anything:

```
Error: jal to 1136446 bytes away is out of range
```

RV32's `jal` reaches ±1 MiB and its conditional branches ±4 KiB (the assembler already relaxed the latter through an inverted branch over a `jal`). `sqlite3VdbeExec` compiled to more than 1.1 MB of RV32 code, and its stack-limit check branched to the function's own trap stub at its end. The coordinator asked for general far branches rather than moving the stubs, and the SQLite agent added them to `packages/rv32`'s assembler as an opt-in option, `farScratch`, naming a register the assembler may clobber:

- a conditional branch becomes the inverted branch over `auipc s, %hi(target); jalr zero, %lo(target)(s)` (12 bytes, 10 after a compressed `c.beqz`/`c.bnez`);
- `j target` becomes `auipc s; jalr zero` (8 bytes);
- `jal rd, target` becomes `auipc rd; jalr rd` (8 bytes, no scratch needed).

The RV32 backend passes `t5`, which its register allocator never assigns. A scratch register is only safe if nothing reads it at the far branch's target, so the assembler now proves that: `checkFarScratch` runs a backward liveness analysis of the scratch over the section (successors: the next line, the branch target, the jump-table labels after an indirect jump) and fails with "a far branch to FAR would overwrite t5, which is live there" if it is live at any far target. The far form is chosen only where the old long form would be out of range, so every image below 1 MiB stays byte-identical. The test assembles a 1.2 MB function with five far forms and runs it on the emulator with compressed instructions on and off.

After the slot coalescing of section 6.1 was merged in, SQLite's image had no far branch left, because `sqlite3VdbeExec` shrank from 1,136,684 bytes to 200,184. The fix stays for the next function over 1 MiB.

### 6.3 The size gap

The far-branch work produced the clearest measurement of where ctk-c's RV32 code stands. Function sizes from SQLite's RV32 image, against clang-18 compiling the same sources directly to RV32 (`--target=riscv32 -march=rv32imafc -O2` with ctk-c's headers):

| function | ctk-c → wasm → RV32, before coalescing | after | clang RV32 -O2 | ratio after |
|---|--:|--:|--:|--:|
| `sqlite3VdbeExec` | 1,136,684 | 200,184 | 39,006 | 5.1 |
| `yy_reduce` | 43,500 | 43,460 | 9,998 | 4.3 |
| `sqlite3Pragma` | 78,236 | 38,620 | 16,456 | 2.3 |
| `sqlite3Select` | 36,100 | 29,388 | 11,478 | 2.6 |
| `sqlite3WhereCodeOneLoopStart` | 54,976 | 25,608 | 8,882 | 2.9 |
| `sqlite3_str_vappendf` | 73,236 | 21,844 | 13,010 | 1.7 |
| all text | 3,473,390 | 2,312,148 | 835,930 (`sqlite3.c` only) | 2.8 |

After coalescing, `sqlite3VdbeExec` has 27,338 machine values and 3,446 spill slots coalesced to 508, in a 2,080-byte frame. Before, its frame of about 13.8 KB was beyond RV32's 12-bit load and store offsets, so most spill accesses needed an extra `li t5; add t5, t5, sp` first; the agent named that as the likely cause of the 1.1 MB without measuring it instruction by instruction. The wasm module is two-thirds of clang's size, and the machine code nearly three times. The size gap is the same finding as the speed gap of section 1.3 seen from another side: one dispatch loop with hundreds of locals is cheap to express in WebAssembly and expensive for a register allocator. It became the subject of a follow-up ticket, CTK-014.

### 6.4 What keeps these programs off the board

Nothing in the ladder ran on the ESP32-P4 itself. Two things stand in the way, both recorded rather than fixed. First, the firmware's WASI implements `fd_write`, `fd_read`, `proc_exit`, the argument and environment calls and `clock_time_get`, but none of the file calls that SQLite, Lua and QuickJS import (`path_open`, `fd_seek`, `fd_pread`/`fd_pwrite`, `fd_filestat_*` and others; QuickJS imports 12 the firmware lacks), so those modules do not link there. Second, the firmware's code arena is 1 MiB: Lua's RV32 image (986,520 bytes) fits, SQLite's (2.77 MB after the coalescing) does not. Lua would also need a 1 MB shadow stack, and its suite peaks at 32.5 MB of Lua heap without the suite's `_soft` switch.

On the emulator, the long runs needed bigger budgets. The emulator stops a run after 2·10^9 instructions by default; Lua's `math.lua` and QuickJS's `test_builtin` hit that limit, so a run can now raise it (`rv32Steps`: 10^11 for 31 of SQLite's and Lua's long runs, and for `test_builtin`). SQLite's four rv32emu runs took 357 to 504 s and Lua's suite files 49 to 219 s each, all equal to the reference. The emulator running RV32 code is faster than the interpreter running WebAssembly on Lua's suite (`locals.lua` 202 s against 519 s).

## 7. Fuzzing

The ladder tests ctk-c on the programs that happen to be on it. The fuzz agent's job was to look for the bugs those programs had not hit, by generating programs. It built three tools, ran a thousand-program campaign, and found that the generic tool found no wrong code while the specific ones did.

### 7.1 Csmith, differentially

Csmith generates random C programs that are free of undefined behaviour by construction and print a checksum of their global state. The driver (the ticket's scripts 40 and 41) runs each program through several builds and compares checksums:

- **gcc natively** is the reference, at `-O0` and `-O2` and once more at `-O0` with `-fsanitize=undefined,address`. A program is discarded if the sanitizers report anything (Csmith's packed structs produce misaligned loads, for example), if `-O0` and `-O2` disagree, or if it is too slow.
- **ctk-c at `-O0` and `-O1`**, on the interpreter, natively (the x86-64 compile in a child process with a 60 s cap), and on rv32emu for every tenth seed.
- **clang `--target=wasm32`** is the *arbiter* when ctk-c differs from gcc. gcc is LP64 (64-bit `long` and pointers) and ctk-c is ILP32; a program whose checksum depends on that is discarded when clang's ILP32 build differs from gcc exactly as ctk-c does.

Batch b1, seeds 100 to 1099, ran for about three hours on uu with 12 jobs:

| outcome | programs |
|---|--:|
| generated | 1,000 |
| discarded: gcc -O0's binary runs over 2 s (the interpreter would need minutes) | 138 |
| discarded: a sanitizer report | 32 |
| discarded: ILP32 against LP64, confirmed by clang wasm32 | 4 |
| **agreed with gcc on every engine and level** | **803** |
| **differed (wrong code)** | **0** |
| crashed in apps/wasm's backends (register allocation did not converge) | 8 |
| timed out (13 of them the RV32 emulator) | 15 |

With three programs run on the laptop before the batch, 1,003 Csmith programs went through the driver; none produced a different checksum from gcc's. The eight crashes are apps/wasm's: some occur at `-O0`, where no ctk-c optimization runs, and each module runs correctly on the interpreter. 95 programs were skipped natively because the x86-64 backend took more than 60 s to compile them. The seed directories were kept on uu for the backend's owner.

### 7.2 A rule checker for the optimizer

Csmith tests whole programs, so a wrong optimizer rule is found only if a random program happens to reach it with values that expose it. The fuzz agent's second tool tests the optimizer's rules directly. `apps/c/test/rulecheck.ts` covers every rule of the peephole and reassociation rule sets and the passes `fold`, `combine-stores`, `cse`, `licm`, `sr`, `tre` and `inline`: it builds random trees with effects, runs them on its own interpreter of ctk-c's tree IR before and after the rewrite, and compares the value, the locals, the globals, memory, the log of host calls and traps. Purely random trees found an evaluation-order bug (the if-select bug that another pull request had just fixed) only 14 times in 2,000 cases, so the checker adds *effect-order probes*: for each ordered pair of a pattern's variables, one writes a place the other reads. Those find it every time.

The long run checked 67 rules and passes with 5,000 cases each in 168.6 s: 316,276 firings, 313,733 identical, 0 different, and 2,543 excused by preconditions. The checker then joined `npm test`. It found two problems in ctk-c itself. One was a crash of `combine-stores` under the toolkit's checked mode (865d019). The other was wrong code at `-O1` in tail-recursion elimination, reduced by hand to a C program:

```c
static int f(int n) {
  int i = 0;
again:
  i++;
  if (i < 2) goto again;
  if (n <= 0) return 0;
  return i + f(n - 1);
}
int main(void) { printf("%d\n", f(3)); return 0; }
```

gcc prints 6, ctk-c at `-O0` prints 6, and ctk-c at `-O1` printed 9. The function has a backward `goto`, so it is compiled in the basic-block scheme, whose `state` local was never initialized: codegen relied on WebAssembly zeroing locals at a call. Tail-recursion elimination turns the recursive call into a jump back in the same activation, where `state` still holds the previous iteration's value. The fix (f3c73b5) sets `state` to 0 on entry. The checker's lesson is in its preconditions: "a function reads no local before writing it" holds for C variables (otherwise the program is undefined) but not for locals that ctk-c makes itself, and a pass may assume it only where codegen keeps it. c-testsuite and torture had not caught it because it needs a backward `goto`, no frame and accumulator recursion in one function.

The checker had also *shown* the offset-fold bug of section 5.3 before SQLite found it, and the fuzz agent recorded that in a correction to its own diary. Every `*-offset` rule had produced differences, and the agent had excused them under a precondition called `addr-wrap`, justified as "C's pointer arithmetic stays inside an object". The justification was wrong: C keeps the whole address `buf + 4*i + 4` inside `buf`, but once the constants are moved out, the `x` of `x + c` is `4*i` alone, which is negative for `i = −1`. The tool saw the trap; the person filing it excused it.

### 7.3 Targeted generators

Two of the bugs found during the ticket could not be reached by Csmith at any setting. A review of an earlier pull request had reported that GNU `a ?: b` evaluated `a` twice (`int i = 4; int a = i++ ?: 9;` gave `a = 5, i = 6`) and that compound assignment to a narrow unsigned bit-field computed in the declared type instead of `int` (`unsigned x:3 = 6; x /= -2` gave 0 instead of 5). Csmith has no GNU extensions, and it writes `/=` and `%=` as calls to its safe-division helpers, whose arguments are promoted like any call's. The fuzz agent wrote `46-narrow-ops.ts`, a systematic generator over 24 kinds of lvalue (bit-fields of widths 1 to 31, `unsigned long long` fields of 33, 40 and 63 bits, `_Bool`, the char and short types) and every compound operator with right-hand sides chosen to stay defined. Of 8,520 cases at `-O0` and `-O1`, 414 differed from gcc and clang, all in exactly those two families (including `%=`, which the review had not mentioned); 28 more differed from gcc as clang does, on bit-fields of `unsigned long long` type, whose behaviour C leaves to the implementation.

For the offset fold, `47-neg-index.ts` generates `G[e + k]` with `e < 0 ≤ e + k` over five element types, global, static, struct-member and 2-D arrays, and several index shapes. On the tree before the fix (05c4489) 384 of its 768 cases differ from gcc and clang; on the fix (8b7d3e7), none do.

### 7.4 Slow is not wrong

Two Csmith seeds were slow rather than wrong, and one of them was worth a fix. Seed 2 at `-O1` took 274 s on the interpreter: loop-invariant code motion had hoisted 1,125 values out of one loop of Csmith's dispatch function, and the x86-64 register allocator then built an interference graph over 1,125 values live across a loop. The hoisting was correct and the result was worse. `licm.ts` now hoists at most 8 expressions per loop, the most used first (`MAX_HOISTS = 8`, fd2c1b1); seed 2 then ran in 14 s on the interpreter, against 131 s for the same pipeline without the bound, and none of the 88 loops in the 13 benchmarks has more than 6 candidates, so their modules stayed byte-identical. Seed 446 ran in 127 s at `-O1` against 73 s at `-O0`; switching off each pass in turn changed nothing, so the agent left it as a performance note.

The campaign's conclusion is in the fuzz agent's own words: "After f3c73b5 and fd2c1b1, and with PR #7's fixes merged, a thousand Csmith programs at default options find no wrong code in ctk-c. The bugs found since came from the rule checker (tre, combine-stores) and from targeted generators (46: PR #5's two bugs; 47: the offset fold), not from Csmith." A generic generator explores a language subset; the bugs were outside it.

## 8. The review of pull request #11

An automated reviewer raised three findings on PR #11, at 60db6f6. All three were real, and each was fixed with a test that fails on the old code (316f0b6).

**Writing a MemFS back deleted symbolic links (P1).** After an interpreter or rv32emu run, `saveDir` removed the whole host directory and wrote the in-memory file system out again. `loadDir` loads only regular files and directories, so every symbolic link, device or socket in the directory was lost, entries the program could not even see. `saveDir` now *syncs*: it removes only regular files and directories the program removed, writes only files whose contents changed, makes each directory on the way a real directory by checking each path component with `lstat` (Node's `mkdirSync(…, {recursive: true})` would follow a link), and removes a link rather than following it when the program created a file of the same name; writing through it could have left the directory. The coordinator's note: "An empty-looking directory in the MemFS can hold invisible entries on the host. Deciding what to remove has to work on the host's tree, not the MemFS's."

**`atomic_compare_exchange_*` skipped `desired` on failure (P2).** The macro evaluated its third argument only in the branch that stores it, so `desired` with a side effect (`d++`) happened only when the comparison succeeded. A C11 generic function evaluates all its arguments. The fixed macro evaluates it first:

```c
/* apps/c/include/stdatomic.h (ctk-c's branch; clang uses its __c11_atomic_* builtins) */
#define atomic_compare_exchange_strong(obj, expected, desired) \
  ({ __typeof__(obj) __ctk_p = (obj); __typeof__(expected) __ctk_e = (expected); \
     __typeof__(*__ctk_p) __ctk_d = (desired); /* evaluated either way, as a function's argument is */ \
     _Bool __ctk_ok = *__ctk_p == *__ctk_e; \
     if (__ctk_ok) *__ctk_p = __ctk_d; else *__ctk_e = *__ctk_p; __ctk_ok; })
```

The weak and `_explicit` forms expand to this one. The test `atomics.c` now prints `0 6 1 7 6`, as gcc with glibc's header does.

**`fdopen(fd, "a")` did not append (P2).** `fdopen` ignored the append mode, and underneath it `fcntl(F_SETFL)` and both hosts' `fd_fdstat_set_flags` were silent no-ops. Now `fdopen` sets `O_APPEND` on the descriptor, as glibc and musl do:

```c
/* apps/c/libc/src/stdio.c, fdopen */
if (sflags & __F_APPEND) {
  int fl = fcntl(fd, F_GETFL);
  if (fl < 0 || (!(fl & O_APPEND) && fcntl(fd, F_SETFL, fl | O_APPEND) < 0)) return 0;
}
```

`fcntl(F_SETFL)` calls `__wasi_fd_fdstat_set_flags` (WASI keeps only the append flag), the TypeScript host sets the descriptor's `append`, and the native host sets or clears `O_APPEND` on the host descriptor with `fcntl`, except on descriptors 0 to 2, which belong to the host process. The reviewer's own case (`abc`, seek to 0, `fdopen(fd, "a")`, write `d`) now gives `[abcd]`, the same as gcc and glibc.

## 9. The gates at the merge

The user merged PR #11 at 18:22 (UTC−5) while the gates on its final tree were still running; they passed, so `main` holds a gated tree. On fef66eb, on uu:

| gate | result |
|---|---|
| `npm test`, every workspace, in both modes | 0 failures in 11 runs |
| WebAssembly spec tests, v1 and v2 | 18,830 and 52,811 passed, 0 failed, on interp, native, native `--checked`, rv32 and rv32-emu |
| c-testsuite | 216 (interp), 217 (native), 217 (rv32emu) of 220 |
| GCC torture tests | 1,455 on interp, native and rv32emu |

These are the baselines of the earlier reports, unchanged: the ladder's work added features and fixed bugs without moving any corpus result. The interpreter's 216 is c-testsuite's eight-queens program exceeding the interpreter's 120 s timeout, as before; the three compile errors are a variable-length array, a label in a statement expression and `_Generic`.

## 10. How the work was divided

The coordinator wrote the plan (the ladder, the oracles, the reproduction script) and ran five agents, each on its own branch and worktree with its own diary:

| agent | diary | built |
|---|---|---|
| coordinator | 01 | the plan, the merges, the gates, the PR, the review fixes |
| harness | 02 | the WASI file system in three hosts, stdio on descriptors, the harness, rungs 1–4, their timing |
| setjmp | 03 | `setjmp`/`longjmp`, the may-unwind analysis, Emscripten's and torture's tests, the overhead |
| fuzz | 04 | the Csmith driver, the rule checker, generators 46 and 47, the `tre`, `licm` and `combine-stores` fixes |
| SQLite and Lua | 05 | rungs 5–6, the dispatch, offset-fold and `switch` fixes, the time functions, far branches |
| QuickJS | 06 | rung 8, the `constructor` fix, `_Atomic(T)`, the POSIX layer, the frame and depth measurements |

Fixes that more than one branch needed (the dispatch, the offset fold, `constructor`, the timing-wait switch) were committed alone and cherry-picked, which is why several appear twice in the history under different hashes (05c4489 and 65d80f5, 8b7d3e7 and 5c01e60, 8f13515 and 378e970, e8e99bc and 5af99c0). Three decisions of the user changed course mid-ticket: native builds of the pinned sources became allowed, native timing was wanted, and wazero was dropped as an engine. Timed runs moved from a benchmark VM to uu's reserved cores, and builds, campaigns and gates moved to uu's other cores.

## Inconsistencies in the sources

- **What `$jsite` holds.** The ticket's reference document "setjmp and longjmp in ctk-c" describes `$jsite` as "the setjmp site to resume at (a block index in the target's dispatch)". Since the dispatch fix 05c4489 it is the site's *entry number* in the dispatch, as the comment in `codegen.ts` says ("the landing site: the block's entry in the target's dispatch"). The reference document's goal paragraph also still names four engines including wazero.
- **`dirent.h` in the README.** `apps/c/README.md` at fef66eb lists `dirent.h` (`opendir`/`readdir` over `fd_readdir`) in its library table, while its "Known gaps" item 2 still says "no `dirent.h` yet". `tasks.md` keeps `dirent.h` as an open follow-up too. QuickJS's POSIX layer (26be527) added it.
- **The library's size.** The same README says the library is "about 3,700 lines"; that was its size before the merge (3,711 lines of C in `libc/src`). At fef66eb it is 5,383 lines of C plus 1,186 lines of headers (counted for this report).
- **cJSON's workaround.** cJSON's manifest still defines `UNITY_EXCLUDE_SETJMP_H`, with the reason "ctk-c has no setjmp/longjmp yet (CTK-011 P2 adds them)". P2 landed in the same pull request, so the workaround is no longer needed, and cJSON's tests do not exercise ctk-c's `setjmp`.
- **`tasks.md` lags the work.** Done items left unchecked include "PR #7's three review fixes gated, pushed, merged" (diary 02 Step 6 records the merge), "setjmp/longjmp on all engines; tests; Emscripten's setjmp/longjmp tests", "P5 SQLite + speedtest1", "P6 Lua and its test suite" and the headline of rung 8 (QuickJS), whose sub-items are checked.
- **clang's `sqlite3VdbeExec`.** The coordinator once quoted it as 38,998 bytes of RV32; the SQLite agent corrected it to 39,006 (a misreading of `0x985e`).
- **zlib's program count.** The harness's first `report.md` (b0465be) has four zlib programs; the manifest at fef66eb has five, `zbench` having been added for timing.
- **The spec-test count.** The gates at 1ebc820 report 27,343 v2 spec tests and those at 1460c6d and fef66eb 52,811. The difference is the SIMD tests merged from `main` in between, not a regression.

## Open questions

- **Why is `wikisort` 9.68 times clang's wasm32 build?** It is the largest single gap on the ladder and was listed as a follow-up without investigation. `nsichneu` (2.21) and `matmult-int` (2.12) are next.
- **What part of the interpreter-loop gap is the dispatch, and what part the locals?** The SQLite and Lua agent named the basic-block scheme's locals as "the next suspect" after the `br_table` fix. A producer that turned `goto` functions into nested structured control flow, as LLVM's WebAssembly backend does, would remove both; whether ctk-c should do that or the backends should cope with a large dispatch is open, and is CTK-014's subject.
- **What should `__builtin_frame_address(0)` mean on a machine with two stacks?** QuickJS's stack check sees only the shadow stack, so on the native engine ctk-c's `qjs` traps where clang's throws `InternalError`. The QuickJS agent proposed a frame address that sees the machine stack and did not build it.
- **Does Csmith's silence mean ctk-c is right, or that Csmith cannot reach its weak spots?** Every wrong-code bug found during the ticket was outside Csmith's subset (GNU `?:`, compound `/=` on bit-fields, negative partial indices, `goto` with recursion). YARPGen was evaluated and not built; Csmith with `--no-packed-struct` and larger `--max-funcs` was proposed.
- **How should apps/wasm's register allocators fail on very large functions?** They throw on `sqlite3VdbeExec`'s original graph and do not converge on 8 of 1,000 Csmith programs, some at `-O0`.
- **Is the 32-bit token counter enough?** After 2^32 activations of functions with `setjmp` a stale `jmp_buf` could match a new frame. No program on the ladder comes near, but a long-running interpreter that calls `pcall` in a loop would.

## Near-term next steps

From the sources, in their order:

- **CTK-014: the gaps.** ctk-c's 1.30 times clang's wasm32 build on `speedtest1`, 1.7 to 2.0 on Lua's VM-heavy scripts, and the RV32 code size (`sqlite3VdbeExec` 5.1 times clang's); CTK-015 (a mid-level IR) follows.
- **A board session.** The firmware's WASI file calls (`path_open`, `fd_seek`, `fd_pread`/`fd_pwrite`, `fd_filestat_*`) and a code arena larger than 1 MiB for SQLite's 2.77 MB image.
- **The fuzzing follow-ups.** Run 46 and 47 once the `?:`, bit-field and offset-fold fixes are on one branch (expecting 0), narrow the rule checker's `addr-wrap` precondition, and hand the eight non-converging Csmith seeds to apps/wasm's backend owner.
- **Library gaps.** A shadow-stack guard, so that an overflow is a clean error instead of running into static data; `gmtime` for years outside `int`.
- **The rest of the ladder.** Rung 7 (chibicc and its self-compile), rung 9 (MicroPython, which needs a mode that keeps pointers visible to a conservative collector), and the proposed series: zstd and xz, Tcl (then SQLite's own Tcl tests), doomgeneric on the PicoCalc's screen, TinyCC, CPython, and rung 15, the fixpoint, in which ctk-c running on its own QuickJS compiles QuickJS to the same module as ctk-c on Node. The first step toward it is done: the toolkit's own test bundles (36 tests) pass on ctk-c's `qjs`.

## Key points

- A real-world ladder needs three oracles, because each misses something: the project's own checks miss what nobody asserted, a clang build sharing ctk-c's library misses library bugs, and a native build differs legitimately from wasm32. Together they judged seven projects on three engines without a single source edit to any project.
- ctk-c's code runs at 1.22 to 2.96 times gcc -O2's time on these workloads, and at 1.11 to 1.99 times clang's wasm32 code on the same backend. The gap is widest where an interpreter's dispatch loop is compiled through ctk-c's basic-block scheme, and the same scheme makes `sqlite3VdbeExec` five times clang's size on RV32.
- `setjmp` and `longjmp` can be built on WebAssembly 2.0 by returning: five globals, a two-instruction test after each call that may unwind, and a landing through the basic-block dispatch. A whole-program analysis confines the cost to programs that use it; 4,432 of 4,442 corpus modules did not change.
- Programs of real size find bugs that corpora do not: an identifier lookup that found `Object.prototype.constructor`, a dispatch that made one function's interference graph too large for a JavaScript `Set`, and a constant folded into a load's offset across a 32-bit wrap. The last was wrong code at `-O1`, fixed with a soundness argument written into the code.
- Generic fuzzing found no wrong code in 1,003 programs; the bugs came from tools aimed at specific rules and shapes. A rule checker had even shown the offset-fold trap, and a wrong precondition excused it.

## Project files

- `apps/c/realworld/`: `realworld.ts` (command line, `campaign`), `manifest.ts`, `fetch.ts`, `build.ts`, `run.ts` (`judge`), `classify.ts`, `report.ts`; the projects `coremark/`, `embench/`, `cjson/`, `zlib/`, `sqlite/` (`vfs.c`, `sqltest.c`, `known.sql`), `lua/` (`nothrow.h`, `bench/`), `quickjs/` (`quickjs-wasm32.c`), each with `manifest.json`. (`time.ts` existed at fef66eb and was later moved to `tools/bench` by CTK-016.)
- `apps/c/src/codegen.ts`: `unwindAnalysis`, `sjSplit`, `longjmp`, `padLoop`, `unwindAction`, `cfgBody` (the dispatch), `switchTable`; `apps/c/src/opt.ts`: `LOWEST_OBJECT`, `nonNegBound`, `foldable`; `apps/c/src/licm.ts` (`MAX_HOISTS`); `apps/c/src/wasi.ts` (`memFS`, `fd_fdstat_set_flags`); `apps/c/src/memdir.ts` (`loadDir`, `saveDir`).
- `apps/c/native/wasi-host.c` (`open_beneath`, `parent_beneath`); `apps/c/include/stdatomic.h`; `apps/c/libc/include/setjmp.h`, `apps/c/libc/src/setjmp.c`, `stdio.c`, `fd.c`, and the new POSIX headers and sources.
- `packages/rv32/src/asm.ts` (`farScratch`, `checkFarScratch`, `farJump`) and `packages/rv32/test/far.test.ts`; `apps/wasm/src/backend/rv32/module.ts` (`farScratch: X.t5`).
- Tests: `apps/c/test/realworld.test.ts`, `sjlj.test.ts`, `wasi-fs.test.ts`, `negindex.test.ts`, `rules.test.ts` and `rulecheck.ts`, `compile.test.ts` (dispatch, `switch`, LICM bound), `programs/neg-index.c`, `programs/atomics.c`, `programs/tre-goto.c`, `libc/timefmt.c`, `libc/posix.c`.
- Ticket CTK-011 (`ttmp/2026/12/06/CTK-011--apps-c-on-real-world-c-coremark-embench-cjson-zlib-sqlite-and-lua-with-setjmp-longjmp-and-a-larger-c-library/`): `design-doc/01-plan-…`, `reference/01-setjmp-and-longjmp-in-ctk-c.md`, `tasks.md`, the diaries `log/01-diary.md` (coordinator), `02-diary-harness.md`, `03-diary-setjmp.md`, `04-diary-fuzz.md`, `05-diary-sqlite-and-lua.md`, `06-diary-quickjs.md`, and `07-diary-vault-report.md` (this report's sources and computations); `scripts/01-reproduce.sh`, `22-emscripten-sjlj.ts`, `23-torture-sjlj.ts`, `24-sjlj-overhead.ts`, `40-csmith.ts`, `45-rule-check.ts`, `46-narrow-ops.ts`, `47-neg-index.ts`, `55-native-perf.sh`, `61-quickjs-timing.sh`, `65-frames.ts`.
- Pull request: https://github.com/go-go-golems/compiler-toolkit/pull/11 (merge 5a721c7, head fef66eb, base 5e861f4).
