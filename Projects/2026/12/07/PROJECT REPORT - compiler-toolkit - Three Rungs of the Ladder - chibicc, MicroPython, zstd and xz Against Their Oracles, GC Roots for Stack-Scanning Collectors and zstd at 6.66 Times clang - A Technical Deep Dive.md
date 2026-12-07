---
title: "Three rungs of the ladder: chibicc, MicroPython, zstd and xz against their oracles, GC roots for stack-scanning collectors, and zstd at 6.66 times clang"
aliases:
  - PR #22 compiler-toolkit
  - CTK-023 and CTK-024
  - Ladder rungs 7, 9 and 10
  - -fgc-roots
  - MicroPython on ctk-c
tags: [project, compilers, c, webassembly, garbage-collection, micropython, compression, register-allocation, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-023-024/ladder (head 3553905), against main at e822d43
pull_requests: ["#22 (CTK-023 and CTK-024; open)"]
tickets: [CTK-023, CTK-024]
code_revisions: [e401430, 97893a4, a66c922, 2ff3658, 8a79e65, f9fdac8, 8db6d39, 9dc67d7, 5f9895c, ff77ae6, 08e6c30, c6f76e1, 3553905]
related:
  - "[[PROJECT REPORT - compiler-toolkit - The Backends in One Package, the Game Boy Compiler as an App - 38 Commits Imported, 4,074 Modules and 1,728 Regions Unchanged - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive]]"
---

# Three rungs of the ladder: chibicc, MicroPython, zstd and xz

`ctk-c` is the C11 compiler built on the compiler toolkit. It lowers C to the toolkit's shared SSA IR, `mid`, and from there runs on an interpreter, an RV32 emulator, a native x86-64 backend, or as WebAssembly. Since [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive|Part 3]] of the C compiler reports, its correctness has been measured on a **ladder** of real C projects (CTK-011's plan, "The project ladder"): pinned releases, each built by ctk-c, run, and judged by an oracle the project itself does not control. CoreMark, Embench, cJSON, zlib, SQLite, Lua, QuickJS and, with [[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive|PR #17]], Doom were on it. The user's instruction for this round was "start the ladder too", after the coordinating agent proposed "three medium ladder rungs (MicroPython, zstd and xz, chibicc)".

This report covers **PR #22**, which adds those rungs as one pull request from two tickets that ran in parallel. **CTK-023** adds rung 10, two compression libraries (Zstandard 1.6.0 and XZ Utils 5.8.4's liblzma), and rung 7, a compiler as input (chibicc). **CTK-024** adds rung 9, MicroPython 1.29.0. MicroPython brought a problem that no earlier rung had: its garbage collector finds live objects by scanning the C stack, and in code compiled to the Wasm model most live values are not on any stack the program can read. The answer is a new compiler pass, `keepGcRoots`, behind a flag, `-fgc-roots`. Most of this report is about that pass, because it is the one piece of the PR that is a design rather than a port.

> [!summary]
> - **Four projects, each against oracles it does not control, and no ctk-c miscompile.** chibicc built by ctk-c emits the same assembler text as chibicc built by clang, gcc and clang natively, for all 52 inputs. zstd's and xz's compressed bytes equal those of gcc and clang natively (zstd 14/14, xz 20/20), zstd's own CLI agrees on 6/6 files, and xz's 97 test files and 16 tuktest programs pass. MicroPython passes upstream's `run-tests.py` on 210 of 347 tests against gcc's 211 on the same port, and every one of the 15 failures is classified: 13 are missing port features shared with gcc's build, 2 are wasi-libc's string working directory.
> - **`-fgc-roots` makes a class of programs correct, not one program.** A conservative collector that scans the stack cannot see values held in Wasm locals or registers. After the optimizer, the pass stores every value live across a call that may reach the collector into a slot area of the caller's own frame, with volatile stores, and clears the slot words that call does not use. Without it MicroPython under a collection before every allocation fails all 191 stress runs; with it 189 pass, and the 2 failures are the working-directory ones. Two bugs in the pass were found by the rung itself, one of them by MicroPython's weakref tests. The pass costs 14 % on a MicroPython workload.
> - **Performance: chibicc faster than native, zstd 6.66 times clang.** On uu's reserved CPU ctk-c's chibicc takes 0.92 of clang -O2's time, xz 2.28, MicroPython 1.98 (1.42 for a build without setjmp and collection), zstd 6.66. Callgrind shows zstd's gap is inlining: its hottest function is an `always_inline` template specialized by constant arguments, and mid's inliner ignores `always_inline`.
> - **One backend bug, and an honest gate failure.** xz's decoder through the Wasm structurizer made the register allocator fail ("no register left for a value that cannot be spilled"). The fix moves a stuck reload down to its first use, with a generated resumable decoder as its test. The full gate on the merged tree failed on one wrong minimum (212 tests expected on apps/c where uu runs 211 and skips one), which commit 3553905 corrects.

Section 1 gives the results. Section 2 defines the terms the rest depends on. Section 3 explains the oracles and how failures are classified. Sections 4 to 6 cover the rungs: zstd and xz, chibicc, MicroPython's port. Section 7 is the GC-roots pass. Section 8 explains zstd's gap, section 9 the register-allocator bug, section 10 the harness additions, and section 11 the gates and Csmith. Section 12 lists what failed along the way. The report ends with open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

PR #22 has 30 commits on `ctk-023-024/ladder` against main at e822d43. It changes 112 files (18,360 insertions, 56 deletions). Most of the insertions are data: the MicroPython manifest lists its 391 runs one by one, and the two ticket workspaces hold 3,549 lines. ctk-c's sources and tests, mid, the backend and the gate account for 872 inserted lines in 19 files, 212 of them the new pass; the harness's TypeScript changes are counted with the `apps/c/realworld/` data (13,882 lines in 51 files).

**Coverage.** Each row is a project; "native" is ctk-c's build on the native engine, "reference" is clang's wasm32 build on the same engine.

| rung | project | native | reference | other oracles |
|---|---|---|---|---|
| 7 | chibicc 90d1f7f (a C11 compiler) | 52/52 | 52/52 | its assembler text for 41 tests, its 9 own sources, `-E` and a 1,000-function workload equals that of chibicc built by gcc and by clang natively; the patched tree passes chibicc's own `make test` |
| 9 | MicroPython 1.29.0 | 387/391 | 2 (the timing build only) | upstream's `run-tests.py` on the 347 tests with a `.exp`: gcc -O2 211 pass, ctk-c 210, ctk-c under a collection per allocation 209 |
| 10 | Zstandard 1.6.0 | 14/14 | 14/14 | gcc and clang natively 14/14 identical; zstd's own CLI writes the same compressed bytes (6/6); its fuzzer, zstreamtest and decodecorpus at fixed seeds |
| 10 | XZ Utils 5.8.4 (liblzma) | 20/20 | 4/20 | gcc and clang natively 20/20 identical; the 97 files of `tests/files`; 16 tuktest programs; native `make check` PASS 19, SKIP 3 |

The reference columns below the native ones are not failures of ctk-c. clang lowers `setjmp` for wasm32 with the Wasm exception-handling proposal, whose tag section (id 13) the repository's Wasm decoder does not read: "malformed section id". xz's tuktest programs and MicroPython both use setjmp, so their reference builds cannot run. Lua's rung has had the same gap since CTK-011.

**Performance.** `tools/bench/uu.sh` on uu's reserved CPU 15 (3,793–3,797 MHz, other reserved CPUs at most 0.5 % busy), 5 rounds, median milliseconds and the ratio to clang -O2. "clang→wasm32→ours" is clang compiling to wasm32 against ctk-c's wasi-libc, then the repository's own x86-64 backend compiling the Wasm.

| workload | clang -O2 | gcc -O2 | clang→wasm32→ours | ctk-c |
|---|--:|--:|--:|--:|
| chibicc (compiling a 1,000-function file) | 473 | 478 (1.01) | 463 (0.98) | 433 (**0.92**) |
| xz `xzbench 2048 1` | 824 | 860 (1.04) | 1,037 (1.26) | 1,879 (**2.28**) |
| zstd `zbench 8192 2` | 554 | 578 (1.04) | 782 (1.41) | 3,691 (**6.66**) |
| MicroPython perfbench (as tested) | 1,980 | 1,835 (0.93) | cannot run (setjmp) | 3,927 (**1.98**) |
| MicroPython perfbench, nothrow build | 727 | 693 (0.95) | 935 (1.29) | 1,031 (**1.42**) |

![Ratio to clang -O2 per workload and build](_assets/ctk-pr22-timing.png)

Two things stand out. The column "clang→wasm32→ours" isolates the cost of the Wasm model and the repository's backend from the cost of ctk-c's front end and optimizer: on zstd the backend alone gives 1.41 and ctk-c 6.66, so most of zstd's gap is ctk-c's, not the backend's (section 8). On chibicc both Wasm builds are faster than both native ones (section 5).

## 2. The concepts, in dependency order

**The real-world harness** (`apps/c/realworld/`) builds pinned releases. Each project has a `manifest.json`: download URLs with sha256 hashes, the sources and defines of each program, its runs (arguments, input files) and the checks of each run (exit code, stdout, files written). `realworld.ts` downloads into `$CTK_THIRD_PARTY`, builds every program twice, runs every run in a fresh directory, and writes a report. A rule shapes much of what follows: **downloaded code is read and compiled, never run natively by the harness or built by its own scripts.** Native builds of the vetted releases are allowed, but only in ticket scripts, as baselines.

**The two builds.** ctk-c's build runs on an **engine**: the interpreter of mid, the RV32 emulator, or the **native engine**, which compiles mid to x86-64 and loads it into a WASI host (`ctkc-wasi`). The **reference build** is clang `--target=wasm32-wasip1 -O2` against the same wasi-libc, run on the native engine after the repository's backend compiles its Wasm. Because both builds share the engine and the C library, a run where both fail points at the test or the host, and a run where only ctk-c fails points at ctk-c.

**The round-trip twin.** `--roundtrip` runs each ctk-c program after emitting it as Wasm through mid's **structurizer** (the backend that turns mid's arbitrary control flow back into Wasm's structured blocks) and compiling that Wasm with the native backend. The gate runs every project both ways: `realworld/<project>/native` and `realworld-rt/<project>/native`.

**The gate** (`tools/gate`) runs suites on uu (x86-64) and bling (AArch64) and compares each record against a minimum count in `tools/gate/suites.ts`. For the ladder the minimums are per project and per build: chibicc 52/52, xz 20/4, zstd 14/14, MicroPython 387/2.

**mid and the shadow stack.** Values in mid are SSA values. A backend keeps them in registers or native spill slots; the Wasm emitter keeps them in Wasm locals. Only **addressable** locals (arrays, structs, variables whose address is taken) live in linear memory, in a frame on the **shadow stack** that `__stack_pointer` manages, which grows down. mid represents a frame by `frame.enter`/`frame.leave` and its slots by `stack.slot`.

**A conservative, stack-scanning collector** finds the objects a C program still uses by reading every word of the C stack and treating any word that looks like a pointer into its heap as a reference. MicroPython's `py/gc.c` works this way, as does the Boehm collector. It is conservative because an integer that happens to look like a pointer keeps an object alive; that is safe. A real pointer the scan cannot see is not safe: the object is freed while in use.

**setjmp by returning.** ctk-c compiles `setjmp` without stack unwinding (CTK-011): it splits the statement at its `setjmp` call and, after a `longjmp`, runs the statement's remainder again with the new return value. This is why the shape of the expression around `setjmp` matters (section 6.2).

## 3. Oracles and how failures are classified

An oracle here is a source of expected output that does not trust the program under test. A rung is credible when ctk-c's output is checked against outputs that neither ctk-c nor the harness produced. Each project got several, from independent directions:

| oracle | what it rules out | where it applies |
|---|---|---|
| the project's own tests and vectors (`.exp` files, golden files, tuktest, `make test`) | a program that runs but computes the wrong thing | all four |
| the reference build on the same engine | a ctk-c bug, when ctk-c alone fails | chibicc, zstd, xz's round trips |
| gcc -O2 and clang -O2 natively, same sources and defines (`scripts/03-native-oracle.ts`) | a shared bug of the Wasm toolchain (engine, wasi-libc, host) | chibicc, zstd, xz |
| the upstream tool built by its own Makefile (`scripts/02-native-tools.sh`) | a difference that our build configuration introduced | zstd's CLI, xz's `make check`, chibicc's `make test` |
| identical text from a compiler | any change in a 15 MB output | chibicc |

The digest technique lets the gate check gcc's bytes without gcc on the gate machine. zstd's and xz's round-trip programs append every compressed frame to an output file and print a CRC-32 computed by code of their own, so the check does not rest on the code under test. The native gcc and clang builds printed the same digest (zstd's full run `468947ec` over 5,145,093 bytes; xz's `77e75761` over 9,749,776 bytes), and that digest went into the manifest's `stdoutContains`. CTK-023 confirmed, rather than assumed, that these libraries' output does not depend on word size: wasm32 (ILP32) and x86-64 (LP64) builds agree.

**Failure classes.** A run that fails gets a class: wrong output, wrong exit code, crash, timeout, build failure, or, on the interpreter, undefined behaviour (`UBError`). A failure that is understood and not ctk-c's is recorded as a **known failure** with its reason: in the manifest's notes, and as a count in the gate's expectation. The gate's minimums are counts of passes, so a new failure lowers the count below the minimum and fails the gate, while a known one does not.

Every failure in this PR fell into one of four kinds, and the diaries show the same discipline each time: reproduce on both builds, then decide.

- **The test was wrong.** xz's first round trip failed 66 checks on ctk-c *and* on the reference. The program had required the streaming easy encoder and `lzma_easy_buffer_encode` to produce the same bytes; they cannot, because the single-call encoder records the sizes in the block header. CTK-023's diary states the lesson: "The reference shares our engine, so a test bug shows on both columns at once: when ctk-c and ref fail alike, look at the test first."
- **The platform lacks something.** zstd's CLI failed with `Write error : cannot write block : Bad file descriptor` on both builds. zstd 1.6.0 opens the output's directory with `O_SEARCH|O_DIRECTORY` and creates the file with `openat`; under WASI preview 1 the new file inherits the directory's rights, and a directory opened without write access passes no `FD_WRITE` on. The diary checked this against wasmtime's `crates/wasi/src/p1.rs` before deciding: wasmtime answers the same, so the hosts are right. zstd's own switch `UTIL_HAVE_OPENAT=0` takes the plain `open()` path.
- **The port lacks a feature.** MicroPython's REPL tests and `-v` memory report (section 6).
- **The compiler was wrong.** One case: ctk-c's `-D` with parameters (section 10). The register-allocator failure (section 9) was a backend bug that the round-trip path reached.

## 4. Rung 10: zstd and xz

**Zstandard 1.6.0** (the latest release, sha256 equal to the release's `.sha256` asset) has a round-trip program of our own: five generated 100 KB inputs, an empty and a one-byte input, and three files of the source tree; levels −5 to 19; the nine strategies set directly; streaming in 1,234-byte pieces; long-distance matching; a dictionary trained with `ZDICT_trainFromBuffer` and used through a CDict and through `ZSTD_CCtx_loadDictionary`; truncated and bit-flipped frames. Every frame is decompressed one-shot and streaming and compared: `zstd roundtrip: 1612 checks, 0 failed`. zstd's own tests run as programs: `decodecorpus -t -s1 -n200` ("200 tests completed: OK"), the fuzzers `fuzzer -s1 -t1 -i100` and `zstreamtest -s1 -t1 -i200`, the fuzzer's unit tests 0 to 105, and the CLI on the golden compression and decompression vectors.

Unit test 106 fails on both builds, and the run checks that it does: `ZSTD_CCtx_setParameter(cctx, ZSTD_c_nbWorkers, nbWorkers) : Unsupported parameter`. zstd's Makefile builds these tests with `MULTITHREAD_CPP`, and a library built without `ZSTD_MULTITHREAD` refuses workers; WASI preview 1 has no threads. The diary flags the risk this creates: if a later zstd makes the test pass single-threaded, the run's expected failure will itself fail and need updating.

**XZ Utils 5.8.4** rather than 5.8.5: the newer release was four days old, and CTK-023 applied the seven-day release age the user's npm configuration asks of packages, reasoning that "xz's history makes a fresh release the wrong one to take first". The tarball's GPG signature was verified against Lasse Collin's key. liblzma needs a `config.h`; ours was written from the one `./configure` produced for a native build of the same release, diffed by name, with the host-specific entries (CPUID, CLMUL, Landlock, `posix_fadvise`, `getrlimit`) removed. The programs are a round trip (presets 0–9 and 0e–9e with the dictionary capped at 1 MiB, the four integrity checks, the BCJ filters and delta, .xz/.lzma/raw LZMA1 and LZMA2, damaged streams), `xzfiles.c` over `tests/files` (good files must decode, bad and unsupported ones must fail: `xzfiles: 97 files, 0 wrong`), and xz's 16 tuktest programs, three of which exit 77 ("skipped", as natively: threading is disabled). ctk-c's build passed all of them on the first run.

## 5. Rung 7: chibicc, a compiler as test input

chibicc is Rui Ueyama's small C11 compiler. As a test input for ctk-c it has two properties no other rung has. Its output is text, so the oracle is exact: two builds of chibicc must emit byte-identical assembly for the same input, which tests every code path that contributes a byte. And a compiler exercises the parts of C a data library does not: recursive data structures, a hand-written preprocessor, tokenizer and parser, hash maps, string building, and a great deal of `printf`.

**Running it under WASI.** chibicc's driver forks `cc1`, `as` and `ld` with `fork`/`execvp`/`waitpid`; WASI has no processes, so the rung runs `chibicc -cc1 -cc1-input IN -cc1-output OUT` directly. Its inputs are its 41 tests, its 9 own source files, `-E` of `preprocess.c`, and a generated workload: 1,000 functions made by token pasting from one template (loops, a switch with a case range, structs, unions, compound literals, a statement expression, function pointers, doubles). That is 52 runs. The workload compiled natively assembles, links and prints `80486726`; 1,000 functions take gcc's chibicc 0.53 s and 324 MB (chibicc never frees memory), where 10,000 took 5.46 s and 3.3 GB.

**The ILP32 port patch.** chibicc assumes LP64. It holds 64-bit values in `long` (`long addend` in relocations, `long begin, end` in case ranges, `long eval_const_expr` in the preprocessor), prints them with `%ld`, builds masks with `1L << bit_width`, and writes `long double` constants as the host's x87 bytes. On wasm32, where `long` is 32 bits, unpatched chibicc is a different program, and passing an `int64_t` to `%ld` is undefined behaviour (C11 7.21.6.1p9). Its output would then legitimately differ from gcc's chibicc, and the oracle would be useless. The port is a 334-line unified diff, `apps/c/realworld/chibicc/ilp32.patch`, which the harness applies after extraction (section 10). Its typical hunk:

```diff
-    println("  mov $%ld, %%rax", node->val);
+    println("  mov $%" PRId64 ", %%rax", node->val);
...
-      println("  and $%ld, %%rdi", (1L << mem->bit_width) - 1);
+      println("  and $%" PRId64 ", %%rdi", ((int64_t)1 << mem->bit_width) - 1);
```

The long-double constants needed a function. Natively chibicc copies the 80-bit value out of a union. ctk-c's `long double` is `double` (CTK-018's decision), so `x87_bytes()` keeps the union where `LDBL_MANT_DIG == 64` and otherwise computes the 64-bit mantissa and 15-bit exponent from the value, rounded to nearest even:

```c
  int e;
  long double x = ldexpl(frexpl(fabsl(v), &e), 64);
  uint64_t mant = (uint64_t)x;
  long double rem = x - (long double)mant;
  if (rem > 0.5L || (rem == 0.5L && (mant & 1))) {
    if (++mant == 0) { mant = 0x8000000000000000ULL; e++; }
  }
```

The patch also takes the driver out under `__wasi__` and makes `__DATE__`, `__TIME__` and `__TIMESTAMP__` follow `SOURCE_DATE_EPOCH` in UTC, so the output does not depend on when it ran. A header set of 19 declarations-only files (`sys/`, for x86-64 LP64, chibicc's target) gives every build the same system headers, so no run reads the host's `/usr/include`.

**Checking that the patch changes nothing on LP64.** A port patch could hide a bug by changing behaviour. Two checks rule that out: the patched tree passes chibicc's own `make -j4 test` natively, including its driver tests, and upstream's unpatched chibicc built by gcc emits the same text as ctk-c's patched one for 40 of 41 tests. The 41st, `macro.c`, differs only in the `__DATE__`/`__TIME__` bytes (58 `.byte` lines), which is the reproducibility change. Then the oracle: `chibicc gcc: 52/52 the same as ctk-c's`, `chibicc clang: 52/52`. The workload's assembly is 14,935,588 bytes in both. ctk-c itself needed no change for this rung.

**Why ctk-c's chibicc is faster than native.** It takes 433 ms against clang's 473 and gcc's 478, and clang's wasm32 build through our backend takes 463. Both Wasm builds beat both native builds, so the cause is the Wasm model, not ctk-c's code. The diary's explanation is explicitly a guess, not a measurement: chibicc never frees, its 324 MB working set is mostly pointers, and on wasm32 a pointer is 4 bytes instead of 8, so the same data structures are about half the size and put less pressure on the caches. A measurement would compare cache misses (with `perf stat` on a machine where it is permitted; `perf_event_paranoid` is 4 on the laptop, uu and bling).

## 6. Rung 9: MicroPython's port

MicroPython 1.29.0 is the project's own source tarball (160,918,600 bytes, including `lib/`'s submodules). It has no WASI port upstream; the webassembly port uses Emscripten. CTK-024 wrote one in the shape of upstream's `ports/minimal` and `ports/unix`: `apps/c/realworld/micropython/port/`, about 900 lines with the header generator. Its configuration is ROM level EVERYTHING (as unix's coverage variant), nlr by setjmp, arbitrary-precision integers, double floats, VfsPosix mounted at `/`, FAT and littlefs images in memory, and no threads, sockets, select, asyncio, machine, native emitters or SSL. The same port builds natively with upstream's Makefile machinery, and gcc's build of it is the reference.

### 6.1 Generated headers without running the download

MicroPython's build runs Python scripts over the C preprocessor's output to make `qstrdefs.generated.h` (interned strings), `moduledefs.h`, `root_pointers.h` and `mpversion.h`. The harness may not run them. `genhdr.ts` reimplements their algorithms in TypeScript with ctk-c's own preprocessor, reading `makeqstrdata.py`'s tables as text. Checked against upstream's own output from the native build of the same configuration: the qstr lines are identical (592 lines without comments), and the root pointers and modules equal up to whitespace. The harness gained a hook for this (`generate` and `gen:` paths, section 10).

### 6.2 setjmp after a comma

With `MICROPY_NLR_SETJMP`, MicroPython's exception handling is

```c
#define nlr_push(buf) (nlr_push_tail(buf), setjmp((buf)->jmpbuf))
```

and ctk-c refused it: `py/objgetitemiter.c:41:9: error: setjmp is not supported here: it must be evaluated before the rest of its statement (C11 7.13.1.1), not after &&, || or a comma`. The refusal was correct for the general rule. Because ctk-c re-runs the remainder of a statement after a `longjmp` (section 2), a comma's left operand inside that remainder would run again on every `longjmp`, and here that would push a stale handler each time. The fix (2ff3658) lowers the comma's left operand once, before the split. That is exactly C's order, since a comma's left operand is sequenced before its right. A `longjmp` then lands after `nlr_push_tail`, and the handler stack stays balanced. The test, `apps/c/test/sjlj/comma.c`, exercises nested handlers, a raise from two frames down, a re-raise and a loop of 1,000 raises, with expected output from clang -O1 and -O0 natively; before the change the sjlj tests reported `# fail 5`, after it `# pass 41`.

### 6.3 errno, the REPL, and the oracle's runners

wasi-libc numbers errors as WASI does (ENOENT 44, EINVAL 28); MicroPython's tests print Linux's (2, 22). The port uses `MICROPY_USE_INTERNAL_ERRNO` and compiles `vfs_posix.c` and `vfs_posix_file.c` through wrappers that translate `errno` after a failing `open`, `read`, `stat` or `mkdir`. The first run of upstream's `run-tests.py` hung for 20 minutes: its REPL feature probe opens a pty and waits for a banner, and the port read stdin as a script. WASI's `isatty` is always true, so the wrapper that runs the ctk-c build now refuses to start without a file, as the native port does on a terminal.

The oracle has two runners. Upstream's `tests/run-tests.py` (run with `python3 -I` by CTK-024's `scripts/10-run-tests.py`) decides skips by its own feature checks and judges some tests its own way. The harness runs one run per test that gcc's build passes under the harness's stricter judgement (all of stdout equal to the `.exp`, exit 0): 197 tests plus a hello run in `micropython`, the same minus `stress/` (190 plus hello) in `micropython-gcstress`, and 2 runs in `micropython-nothrow`. That is 391 runs.

![MicroPython's tests on three builds, and every failure classified](_assets/ctk-pr22-micropython-tests.png)

| build | pass | fail | skip |
|---|--:|--:|--:|
| gcc -O2 (reference) | 211 | 14 | 121 |
| ctk-c | 210 | 15 | 121 |
| ctk-c, a collection before every allocation | 209 | 16 | 121 |

`scripts/13-classify.py` names the class of every failure (`various/01-oracle-run-tests.md` ends with `unexplained failures: 0`):

- **No REPL (9 tests, both builds).** A WASI command has no terminal.
- **No memory report with `-v` (4 tests, both builds).** The unix port prints `mp_micropython_mem_info` at exit; ours does not.
- **wasi-libc's working directory (2 tests, ctk-c only).** wasi-libc keeps the working directory as a string: `chdir('dir/..')` keeps the `..`, and `getcwd()` does not fail when the directory was removed.
- **64-bit (1 test, gcc only).** `basics/memoryview_slice_size.py` takes a 32-bit branch on wasm32 and passes there.
- **TIMEOUT (1 test, the stress build only).** `stress/recursive_iternext.py` is slow under a collection at every allocation, not wrong.

The 121 skips are run-tests.py's feature checks reporting what the configuration leaves out: 59 native-emitter and viper tests, 47 extmod tests (asyncio, btree, cryptolib, machine, SSL, websocket), and a few others.

## 7. GC roots: `-fgc-roots`

### 7.1 Why a stack scan cannot see a Wasm program's values

MicroPython's collector marks from two sets of roots: the root pointers in its global state, and the C stack. The unix port first copies the callee-saved registers onto the stack with `setjmp` and then scans from the current stack pointer to the recorded top; on a native machine that sees every live pointer, because each one is either in a register (now copied) or in a stack slot.

In code compiled for the Wasm model this argument fails. A function's values are Wasm locals. Once a Wasm module, or mid compiled for any target, runs, those locals are registers or spill slots of whatever executes the module: x86-64, AArch64, RV32 or V8. None of that is linear memory, so the program cannot read it. The shadow stack holds only the addressable locals. An object referred to only by a non-addressable value is invisible to the scan; the collector frees it, reuses its blocks, and the code that still holds the value reads someone else's data.

This is not hypothetical. Compiled by ctk-c without help, MicroPython under a collection before every allocation fails `print("hello", 2**100, …)` with exit 1, and `run-tests.py` cannot even start, because its platform probe crashes: `ValueError: cannot detect platform: b'CRASH'`. Without the stress setting, the failure would merely depend on when the heap fills, which is worse.

### 7.2 Why a compiler needs a flag for this

The user asked why the compiler needs a special flag for a specific program. The answer is that the flag is for a class of programs: those whose memory manager reads the machine stack to find pointers. MicroPython and the Boehm collector are the familiar members; CRuby's collector and Guile, which is built on Boehm's, scan the machine stack the same way. Their correctness depends on a property the C standard never promised: that every live pointer is somewhere in memory the program can read. Native C compilers happen to provide it, because a native stack holds every spilled register and the remaining registers can be copied out with `setjmp`. A compiler that targets the Wasm model does not, so the property has to be restored by the compiler for programs that need it, at a cost that other programs should not pay.

Other Wasm toolchains reached the same conclusion. Binaryen, the optimizer behind Emscripten, has a pass, `SpillPointers`, that spills pointer-typed values live across calls to the C stack so that a Boehm-style collector can see them. MicroPython's own webassembly port avoids the problem with Emscripten's `emscripten_scan_registers`, which uses Asyncify to unwind and spill the Wasm locals. clang has no flag for either. `-fgc-roots` is ctk-c's equivalent of Binaryen's pass, placed in mid so that it covers every engine.

### 7.3 The options

CTK-024's design doc, §3.2, weighed five designs:

| option | what it covers | cost | verdict |
|---|---|---|---|
| keep every pointer-typed local in the shadow stack for its whole life | named locals only; not temporaries (`f(g(), h())`: g's result while h runs), not values the optimizer made | a load or store on every access | incomplete and slow |
| spill at every call (Binaryen's SpillPointers) | every value live across a call | a store per live value per call | complete |
| **spill only at calls that may reach the collector** | the same values, at the only points a collection can happen | stores only where needed | complete, cheaper: **chosen** |
| `MICROPY_GC_SPLIT_HEAP`, explicit root registration | heap areas and globals, not C locals | – | does not address the problem |
| scan the native stack (registers, spill slots) from the host | the native engine only, with the backend's frame layout | engine-specific | not portable to V8 or the interpreter |

The first option fails on temporaries and on values the optimizer creates, which is precisely where the trouble is. The last would work on the native engine but not on the interpreter, the RV32 emulator or a browser. A pass in mid runs before any target, so one implementation covers all of them.

### 7.4 What the pass does

`keepGcRoots` (`packages/mid/src/opt/gcroots.ts`, 212 lines) runs in ctk-c after the optimizer when `-fgc-roots[=F,G]` is given. MicroPython's manifest uses `-fgc-roots=gc_collect`. The pass answers three questions.

**Which calls.** A collection happens only inside `gc_collect`. A direct call *may* reach it when its callee is `gc_collect` or calls it, transitively, through the call graph. An indirect call always may. An import, a call to the WASI host, never does. Without collector names, every call may. The reach set is computed once per module by walking the reversed call graph from the collectors and from every function that contains an indirect call:

```ts
meta.fnNames.forEach((n, i) => collectors.includes(n) && add(i));
for (const i of indirect) add(i);
while (work.length) for (const c of callers.get(work.pop()!) ?? []) add(c);
```

**Which values.** At each such call, the values live *after* the call, computed by a backward liveness analysis over mid's blocks with parameters (a block's live-out is its successors' live-in minus their parameters, and a terminator's edge arguments are uses at the end of the block). Of those, the pass keeps the ones whose type can hold a pointer: `ptr`, `i32` (on wasm32 a pointer may have been converted to an integer), and `i64` (both words are scanned). It leaves out constants, static and function addresses, and the frame's own addresses (`frame.enter`, `stack.slot` and constant offsets from them). Floats and vectors are left out too: C code puts a pointer into one only through memory, which the scan already covers.

**Where.** Into a slot area of a frame the pass enters itself, around the whole function. Word *k* of the area holds the call's *k*-th value, written just before the call by a volatile store; i64 values come first so that every value is aligned to its size. The words the call does not use are cleared. Nothing is reloaded after the call, because MicroPython's collector does not move objects.

```ts
for (const [c, keep] of plans) {
  const b = fn.builder(c) as unknown as AnyBuilder;
  let off = 0;
  for (const x of keep) {
    const n = BYTES[x.type as string];
    if (n === 8) b['i64.store'](area, x, { offset: off, align: 3, volatile: true });
    else b['i32.store'](area, x.type === 'ptr' ? b['ptr.toint'](x) : x, { offset: off, align: 2, volatile: true });
    off += n;
  }
  // the words this call does not use are cleared: an earlier call's value left there would keep its object alive
  if (off < bytes) {
    const zero = b['i32.const']({ value: 0 }) as V;
    for (; off < bytes; off += 4) b['i32.store'](area, zero, { offset: off, align: 2, volatile: true });
  }
}
```

![The shadow stack at a collection with -fgc-roots](_assets/ctk-pr22-gcroots-frame.png)

The figure shows the layout at the moment a collection runs. Every frame of the program is suspended at a call; each frame suspended at a call that may reach `gc_collect` has written its live values into its slot area just before that call. The scan reads every word from `gc_collect`'s frame up to the top that `main` recorded.

### 7.5 Why it is correct

The argument has three steps, and each rests on one property of the pass.

1. A collection runs only inside `gc_collect`. At that moment every frame of the program is suspended at a call, and each of those calls reaches `gc_collect`, because the reach analysis is conservative: it over-approximates direct reach and treats every indirect call as reaching.
2. Every value such a frame will use again was live across that call, so it was stored into the frame's slot area just before the call. The slot area lies between `gc_collect`'s frame and the stack's top, which is the range the port's scan reads. A value that was not live across the call is never used again by that frame, so missing it frees nothing in use.
3. Values in MicroPython's root-pointer section and in the heap are scanned by `gc.c` as before.

The pass must also stay correct through the rest of the compiler. It runs last in ctk-c's middle end, after inlining, GVN, loop-invariant code motion and strength reduction, so none of them can later add a value that is live across a call or move a store. The stores are volatile, so `deadSlots` and GVN never remove them. The targets' pipelines (`legalizeMid`, which lays the slot area out; hoisting, unrolling, return duplication, instruction selection) do not remove stores. After `legalizeMid` the stores lose their `volatile` fact, which the diary notes is harmless for the same reason: no backend pass deletes stores.

### 7.6 The scan's contract

The pass alone is not enough: the collector's scan must meet two conditions as well. They are written into `apps/c/docs/internals.md` and followed by MicroPython's `port/gccollect.c`.

**Where the scan starts and ends.** The pass's frame is entered first in a function, so on a downward-growing stack it lies *above* the function's own locals. A top recorded as the address of a local of a function that itself holds roots would therefore leave that function's slot area outside the scan. The top must be recorded in a function that holds nothing across its call into the program: MicroPython's `main` records it and calls `main_`. At the other end, `gc_collect` first fills its own frame with a zeroed 16-byte array (the stack's alignment), so the scan starts there and no word left by an older, deeper frame is scanned:

```c
void gc_collect(void) {
    volatile uintptr_t here[16 / sizeof(uintptr_t)] = {0};
    gc_collect_start();
    collect_shadow_stack((uintptr_t *)here);
    gc_collect_end();
}
```

**Interior pointers.** `gc.c` marks a root only when it is the exact head of an allocation (`VERIFY_PTR` wants block alignment, then `AT_HEAD`). Upstream relies on C compilers usually keeping the base pointer. Optimized mid may not: an address computed early (`items + 16`) or an induction variable walking an array may be the only live value. The port's scan of the shadow stack therefore maps any word that points into the GC pool to the head of its allocation, walking the allocation table back over tail blocks (2 bits per block, `gc.c`'s encoding), before passing it to `gc_collect_root`. This is more conservative than upstream's scan, never less.

### 7.7 Two bugs the rung found in the pass

**An inlined callee's frame (9dc67d7).** The first version did not make a frame of its own; it put its slot area into the entry block's first `frame.enter`. A new program in the manifest, `micropython-nothrow`, then failed to load: `readMid: mp_reader_new_file_from_fd: value 16 is used before it is defined`. Dumping the function showed why. After mid's inliner, the first `frame.enter` of the entry block was wasi-libc's `read`, inlined *after* the function's first call (`m_malloc`) and left before its last (`mp_raise_OSError`). The pass's stores before that frame existed used an undefined slot; its stores after the frame was left wrote memory that was no longer the frame's. The lesson in the diary: "After mid's inliner, 'the first frame.enter of the entry block' is not 'the function's frame'." The fix is `outerFrame`, which enters a frame before the entry block's first value and leaves it before each `ret`. The regression test is eight lines of C, `apps/c/test/gcroots/inlined-frame.c`, which failed the checked build with `verify-ssa: f: 2 problems … uses %35, which does not dominate it`.

**Stale roots (ff77ae6).** After that fix the harness gave 386 of 391, with one new failure: `basics_weakref_multiple_refs | native | wrong output | … line 3: got "", expected "finalize2"`. This was not a miscompile. A weak reference's object stayed alive because a word of a slot area still held a pointer that an *earlier* call had stored. The slot area is shared by all calls of a function; a call that keeps three values leaves words 4 and 5 untouched, and if an earlier call kept five, words 4 and 5 still point at objects that are now dead. A stale root is safe in the sense that nothing is freed early, but it is observable: a finalizer never runs, a weakref callback never fires. MicroPython's weakref tests check exactly that, so they caught it. The fix makes every call that may collect write the whole area: its values, then zeros.

Building the test for this also exposed a gap in the test program's own contract. `list.c` had recorded the stack's top as a local of `main`, and after inlining `main` itself held roots; the pass's frame for `main` lay above the recorded top, and the run without clearing printed `sink -1118077466 collections 145`, objects freed while live. That was the test violating the scan's contract (section 7.6), not a bug in the pass, but it is why the contract is now written down and why `list.c`'s `main` calls `run()`.

The same weakref behaviour explains one of gcc's own failures: `weakref_callback_exception` fails on gcc's native build because the native conservative scan finds a stale pointer in a register or stack slot, so the callback never runs. ctk-c's scan sees only the values stored as live and passes it.

### 7.8 The stress tests

The brief's requirement was "It must be correct, not lucky: a stress test that fails when roots are missed." There are two.

**`apps/c/test/gcroots.test.ts`** compiles `apps/c/test/gcroots/list.c`, a 138-line mark-and-sweep collector over the shadow stack. Every allocation collects first; a freed block is poisoned (`0xdeadbeef` in every word) and reused first, so an object the scan missed changes under the program. Its workloads keep objects only in locals across calls: a list built and walked while garbage is made, two lists extended in turn, and `dead_freed()`, which drops four objects before a collection made from a call with fewer live values and checks that all four are freed. That last workload is what makes the clearing testable: the four blocks' numbers are kept in a static array, not in live values, so the final collection's live set is smaller than an earlier call's. The test's assertions:

| test | with `-fgc-roots=gc_collect` | without |
|---|---|---|
| interp | `roots kept` (also with every call) | `roots missed` |
| rv32emu | `roots kept` | – |
| native | `roots kept` | `roots missed` |
| store count | fewer stores with a named collector than with every call | – |
| `inlined-frame.c` | prints `122`, passes verifySSA | (fails without 9dc67d7) |

Without the clearing, `dead freed 1 (sink 10)` on interp and rv32emu: three of the four dead objects were kept alive by stale words.

**`micropython-gcstress`** is MicroPython with `MPY_GC_STRESS`, which sets `gc_alloc_threshold = 0`: a collection before every allocation. All 191 of its harness runs fail without the flag. With it 189 pass, and the 2 that fail are the working-directory tests that fail without stress too. Under `run-tests.py` the stress build scores 209 against the unstressed 210, the difference being the one timeout.

A further check covers the pass's effect on program meaning. CTK-011's Csmith script gained `CTK_CSMITH_GC_ROOTS=1`, which compiles every generated program with `-fgc-roots` applied to every call. On the final tree (f0dae72): `400 generated, 60 discarded, 340 agreed, 0 differed, 0 UBError, 0 crashed, 0 refused, 0 timed out`.

### 7.9 What it costs

`scripts/21-uu-gcroots-cost.sh` times ctk-c's `micropython-nothrow` with and without the flag, seven rounds alternating, on uu's reserved CPU. That build never collects, so both variants are correct, and the calls that may reach `gc_collect` are the same because the reach is static; the difference is the stores alone.

![The cost of -fgc-roots on micropython-nothrow](_assets/ctk-pr22-gcroots-cost.png)

The medians are 1,102 ms with the flag and 967 without (ranges 1,088–1,110 and 955–976), identical output: **+14 %**. The clearing contributes to that: the mid output of the three MicroPython programs grew from 113,231 to 130,929 lines (+16 %) when clearing was added. The diary's proposed refinement is a dataflow over the slot area, clearing only words that may have been written since the last full write on every path, and only if the cost justifies it. A second proposed reduction is to skip storing a value that was stored at a dominating call and has not changed since.

The cost is also visible in the timing table's gap between the two MicroPython workloads. ctk-c is 1.98 times clang on the tested configuration and 1.42 times on `micropython-nothrow`. What nothrow removes is setjmp's machinery (ctk-c's "setjmp by returning" adds a test after every call that may unwind, which in MicroPython is nearly every call) and collection; the roots' stores remain in both builds.

## 8. zstd's 6.66 times: inlining

zstd is the rung where ctk-c is slowest, at 6.66 times clang. The Wasm model and the repository's backend together cost 1.41 (clang→wasm32→ours, where clang's optimizer still does the inlining), so most of the gap is in ctk-c's own front end and optimizer. CTK-023 ran both builds under callgrind on the laptop (`zbench 1024 1`; perf is not permitted on any of the three machines). The counts:

![zstd under callgrind: ctk-c's instructions by function](_assets/ctk-pr22-zstd-callgrind.png)

ctk-c's build executes 1,999,726,344 instructions and clang's 606,593,439: 3.3 times as many. ctk-c's hottest functions are `ZSTD_RowFindBestMatch` (33.1 %), `main` (9.4 %, zbench's bitwise CRC, the same work in every build), `ZSTD_count` (7.7 %), `ZSTD_hashPtrSalted` (4.9 %) and `ZSTD_row_getMatchMask` (3.7 %). Mapping callgrind's addresses to C names needed a step of its own: `nm ctkc.so` gives `__ctkw_f<index>`, the index is the program's function index, and the mid file's `module.names.$map` gives the name.

The names explain the gap. `ZSTD_count`, `ZSTD_hashPtrSalted` and `ZSTD_row_getMatchMask` are small `MEM_STATIC` helpers that clang inlines. `ZSTD_RowFindBestMatch` is declared `FORCE_INLINE_TEMPLATE`, which is `always_inline`, and zstd uses it as a template: generated wrappers call it with constant `mls` and `rowLog`, and inlining specializes one copy per pair of constants, after which the constants fold through its loops. In ctk-c's build the helpers stay calls, and there is one generic `ZSTD_RowFindBestMatch` that tests `mls` and `rowLog` at run time. mid's inliner (`packages/mid/src/opt/inline.ts`) decides by size alone and does not honour `always_inline`, although `noinline` has reached it since [[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive|phase 4b]] (PR #18); ctk-c's preprocessor answers `__has_attribute(always_inline)` but nothing acts on it.

The fix is clear and deliberately not in this PR: honour `always_inline` in mid's inliner, inlining regardless of size, as `noinline` is already honoured. It is an optimizer change, which the repository gates with Csmith and a full gate, and it affects every program, so it belongs in its own change with zstd re-timed after it.

## 9. The register-allocator bug xz found

The first affected gate on CTK-023 passed 29 of 30 suites. The one failure was the round-trip twin of xz: every program's module, compiled through the structurizer and then the native backend, failed with `lzma_decode: no register left for a value that cannot be spilled (%20633)`. This is a backend bug, not xz's, and it lives in the allocator the backends share (`packages/backend/src/common/regalloc.ts`; the backends became that package in [[PROJECT REPORT - compiler-toolkit - The Backends in One Package, the Game Boy Compiler as an App - 38 Commits Imported, 4,074 Modules and 1,728 Regions Unchanged - A Technical Deep Dive|PR #19]]).

**Background.** The allocator works in rounds. When a round cannot color a node, it spills; some nodes cannot be spilled further, notably **reloads**, values read from a spill slot just before a use. A jump whose target block has more spilled parameters than there are registers passes its arguments by **edge stores**: each argument is reloaded from its slot and stored into the target parameter's slot, all as one parallel copy at the end of the block. If those reloads are all live at once, the round has more uncolorable nodes than registers. `relieve` is the function that repairs such a round. Its existing strategy moved each stuck reload's store *up*, to just after the reload, so the reload's live range shrank to one instruction. A store may move only past values that neither read nor write its slot.

**The cause.** Instrumentation (not committed) showed a block ending in `jump loop226()`, a loop header whose parameters were all spilled, preceded by a long run of `reload slot=A … spill %r, B`: edge stores from slot to slot. The store to slot B waited for a later reload *of B*, which in turn waited for its own store, and so on down the chain. Moving any store up would have passed a reload of its own slot, so `relieve` moved none, and allocation failed in round 4. lzma_decode's shape produces this. It is a resumable range decoder: a `switch` on a saved state jumps to case labels inside nested loops, which is irreducible control flow, and the structurizer turns it into loops whose headers carry many parameters.

**The fix (5f9895c).** When `relieve` changed nothing else in a round, a stuck reload moves *down* instead, to just before its first use, past values that do not write its own slot. A chain then becomes reload, store, reload, store; a cycle keeps one value live.

```ts
for (const v of done ? [] : reloads) {
  const blk = v.block!;
  const vals = blk.values() as AnyValue[];
  const a = vals.indexOf(v);
  const firstUse = Math.min(...(v.uses as AnyValue[]).map(u => (u.block === blk ? vals.indexOf(u) : vals.length)));
  const slot = SLOT.get(v)!.slot;
  let b = a + 1;
  while (b < firstUse && b < vals.length && !(SLOT.get(vals[b])?.store && SLOT.get(vals[b])!.slot === slot)) b++;
  if (b <= a + 1 || b >= vals.length) continue;
  v.moveTo(blk, { before: vals[b] });
  done++;
}
```

The guard `done ? [] : reloads` limits the change to rounds that would otherwise fail, so every function that allocated before allocates exactly as before. The legality argument is short: moving a reload down is correct while no store to its slot is passed, and spill slots belong to the allocator, so nothing else (calls, memory accesses) writes them. With the fix, the trace reads `RELIEVE lzma_decode round 2 stuck 4050 spilledNodes 354`, then round 3 `stuck 18`, then success.

**The test.** A reproduction had to come from C. Wasm-level generators (a loop permuting 40 locals, shift registers, nested joins with rotations, a loop around a `br_table` state machine) never reached `relieve` at all: the failure needs the structurizer's output for irreducible C control flow. CTK-023's `scripts/04-resumable-gen.py` generates a resumable decoder in lzma_decode's style: a struct holding the state and 24 variables, a `switch (s->state)` whose case labels sit inside nested `for` loops, and 60 resume points of the form

```c
case 13: if (avail == 0) { s->state = 13; goto out; } avail--; v12 = v12 * 33 + *in++ ^ v11;
```

Its first output (`04-resumable-gen.py 1 24 60`) failed the same way: `run: no register left for a value that cannot be spilled (%17892)`. It is committed as `apps/c/test/resumable/resumable.c`, because the generator uses Python's random module and the test must not regenerate it. `native.test.ts` compiles it with ctk-c, through the structurizer, with the native backend, and expects `3943376666`, which gcc -O2 and clang -O2 print (and gcc -O0 under `-fsanitize=undefined,address`, cleanly). Without the fix the test fails; with it it passes in 24 s. A TypeScript port of the generator, using an LCG, produced programs that either allocated fine or took minutes to compile (117 s for one seed), so the Python fixture stayed.

## 10. The harness additions

Four rungs with different needs added six mechanisms to the harness and gate. Each came with a test that fails without it, where it changes behaviour.

- **`patches` in a manifest** (97893a4). Unified diffs in our directory (`ours:` paths), applied with `patch -p1 --batch --forward` in the source tree after extraction and before the extraction is renamed into place. The extraction directory is named `<name>-<version>-patched-<first 12 hex digits of the sha256 of the patches>`, so a changed patch is a new extraction and an old one is never reused by mistake. A patch that does not apply throws and extracts nothing. The gate's data check computes the same name; the diary flags that `suites.ts` duplicates the rule because the gate does not import app code.
- **`generate` and `gen:` paths** (f9fdac8). An `ours:` TypeScript module whose `generate(p)` writes files the build needs into `<work>/<name>/gen` before the programs are built. It reads sources and runs nothing from the download. MicroPython's `genhdr.ts` is the first user; tools/bench's program builds call it too.
- **`stdoutFile` checks** (f9fdac8). All of stdout must equal a file's bytes, here a test's `.exp`. The harness fills `stdoutEquals` from it, and a mismatch reports the first difference.
- **`-fgc-roots` as a manifest flag.** ctk-c gets the option; clang gets nothing, since it has no such mode.
- **A per-project gate timeout** (c6f76e1). xz's round-trip suite compiles liblzma 19 times, once per program, each with `lzma_decode` through the structurizer and the native backend (about 40 s each). It took 14 minutes in an affected gate and over 20 under the full gate with Csmith running beside it (uu's load average 26), which hit the fixed 20-minute timeout: `realworld-rt/xz/native on uu: timed out after 1201 s`. `REALWORLD` entries may now set `timeout`; xz's is 45 minutes. A content cache of native modules, or one liblzma per project, would bring this to about a minute.
- **The reference build compiles in parallel** (97893a4): `buildRef` takes a job count and runs a small worker pool over the source files.

One compiler fix also came from the harness's needs. **A `-D` with parameters** (e401430): zstd's programs call `chown`, which WASI lacks, so the manifest defines `-D'chown(f,u,g)=0'`. ctk-c made that an object-like macro *named* `chown(f,u,g)`, which no source can use, so the call stayed. gcc and clang treat such a `-D` as a function-like macro. `defineText` now lexes a name containing `(` as a `#define` line. The test in `apps/c/test/pp.test.ts` defines `chown(f,u,g)`, `f(a)` and `g()` and expands `chown(p, 1, 2) + f(3)(4) + g()`; before the fix the output was the input unchanged. The native oracle then had the opposite problem, since `-D'chown(f,u,g)=0'` rewrites glibc's own declaration of `chown` (`<command-line>: error: expected identifier or '(' before numeric constant`), so the native oracle script leaves function-like stub defines out of native builds.

## 11. The gates and Csmith

Each ticket passed its own full gate before the merge: CTK-023 on c6f76e1 (`PASS: 49 jobs on uu, bling, 109 records, 434518 passed, 9316 skipped; 18 min 47 s`), CTK-024 on f0dae72 (`PASS: 45 jobs on uu, bling, 101 records, 434996 passed, 9316 skipped; 19 min 04 s`).

The full gate on the merged tree (a9c71c3) **failed**:

```text
failures:
  test/apps/c/checks-off on uu: 211 passed, expected at least 212, 1 skipped
  test/apps/c/checks-on on uu: 211 passed, expected at least 212, 1 skipped

gate full: FAIL: 51 jobs on uu, bling, 113 records, 435314 passed, 9316 skipped, 2 failing verdicts; 14 min 19 s; tree f8fd71c53a1a (HEAD a9c71c3)
```

Every ladder suite passed in this run (chibicc 52/52, MicroPython 387/2, xz 20/4, zstd 14/14, and the round-trip twins the same), as did every other suite. The failure was the minimum the merge itself had set. The merged apps/c has 212 tests; on uu one of them, the SDL2 host test, is skipped because SDL2 is not installed there, so 211 pass. The minimum should have counted passes on the gate machine, not tests. Commit 3553905 sets it to 211, and the one suite re-ran: `gate full --suites test/apps/c: PASS: 1 jobs on uu, 2 records, 422 passed, 2 skipped; tree 6c8c46249e72 (HEAD 3553905)`. The full gate was not re-run on 3553905, whose only change is that number.

The PR body describes this honestly as "my own wrong minimum". It is the kind of failure the gate is designed to produce: a missing result fails, and an expectation that is too high fails loudly instead of silently passing.

**Csmith**, natively against gcc, 400 seeds per campaign:

| campaign | tree | generated | discarded | agreed | differed |
|---|---|--:|--:|--:|--:|
| CTK-023 final compiler | 594aa97 | 400 | 70 | 330 | 0 |
| CTK-024 plain | 8db6d39 + port changes | 400 | 73 | 327 | 0 |
| CTK-024 `-fgc-roots` on every call | f0dae72 | 400 | 60 | 340 | 0 |

No campaign found a UBError, a crash, a refusal or a timeout.

## 12. What failed, and how each was found

| failure | found by | cause | resolution |
|---|---|---|---|
| `chown` still called after `-D'chown(f,u,g)=0'` | zstd's reference build | ctk-c's `-D` made an object-like macro | e401430, pp test |
| `Unsupported parameter` at zstd test106 | zstd's fuzzer unit run | the test needs `ZSTD_MULTITHREAD`; WASI has no threads | the run expects the failure; fuzzers with `-t1` |
| `Write error … Bad file descriptor` | zstd's CLI on both builds | WASI p1 rights inheritance through `openat` (as wasmtime) | `UTIL_HAVE_OPENAT=0` |
| 66 × `FAILED: words easy preset …` | xz round trip on both builds | the test required two encoders to agree byte for byte | test fixed |
| `FAILED: noise raw lzma1` | xz round trip | output bound was the .xz bound; LZMA1 grows noise beyond it | test fixed |
| `undefined reference to 'mkstemp'` | chibicc build | wasi-libc does not declare it; first fix still compiled the call | driver body under `#else` |
| `setjmp is not supported here` | MicroPython build | `nlr_push`'s comma | 2ff3658, `sjlj/comma.c` |
| run-tests.py hung 20 minutes | first oracle run | REPL probe; WASI's `isatty` is always true | the wrapper refuses to start without a file |
| errno 28 where 22 expected | oracle run | wasi-libc's WASI numbering | internal errno and wrappers |
| `value 16 is used before it is defined` | `micropython-nothrow` | slot area in an inlined callee's frame | 9dc67d7, `inlined-frame.c` |
| `got "", expected "finalize2"` | MicroPython's weakref test | stale roots in unused slot words | ff77ae6, `dead_freed()` |
| `no register left for a value that cannot be spilled` | the affected gate, `realworld-rt/xz` | slot-to-slot edge-store chain in `relieve` | 5f9895c, `resumable.c` |
| `timed out after 1201 s` | first full gate | xz's round trip under load | per-project timeout, 45 min |
| `ERR_MODULE_NOT_FOUND` in the Csmith script | Csmith start | CTK-025 moved apps/c/src's engines | imports fixed (0e136fe) |
| `211 passed, expected at least 212` | the merged full gate | minimum counted a skipped test | 3553905 |

Two failures were in the agents' own procedure rather than the code, and the diaries record them. CTK-024 ran CTK-011's Csmith script with `--help` to check its imports; the script has no `--help` and started a 100-seed batch in the shared `_fuzz/csmith` directory. The agent stopped it near seed 36, removed the four seed directories and the 29 verdict lines that named its worktree, and kept a backup of the verdict file. Separately, a Csmith launch line ended in two output redirections, the second of which sent the log to `/dev/null`; the campaign's `summary.json` was still written.

## Open questions

- **Is chibicc's speed-up the halved pointer size?** It is the diary's hypothesis, not a measurement. A cache-miss count of the four builds would settle it.
- **Should `-fgc-roots` clear less?** Clearing is part of the 14 % and part of the +16 % mid output. A dataflow over the slot area could clear only words that may be stale on some path. Whether that is worth its complexity depends on programs other than MicroPython.
- **A collector reached through a host callback** would be missed: the reach analysis treats every import as non-collecting. MicroPython on WASI has no such path. A program that registers a callback with the host and collects in it would need the host import marked as reaching.
- **A reference build for setjmp programs.** xz's tuktests, Lua and MicroPython as tested have no clang reference until the backend decodes Wasm exception handling.

## Near-term next steps

- **Honour `always_inline` in mid's inliner,** then re-time zstd: the clearest optimizer item the ladder has produced so far.
- **Wasm exception handling in packages/backend,** which gives Lua, xz's tuktests and MicroPython a clang reference.
- **A module cache for xz's round-trip suite,** to bring it from 12–18 minutes to about one.
- **MicroPython on the PicoCalc.** The board firmware's WASI table lacks five functions MicroPython imports: `fd_readdir`, `fd_sync`, `fd_tell`, `path_filestat_get` and `poll_oneoff`.
- **A `-v` memory report in the port's `main.c`,** which would close the last four shared cmdline failures.
- **Old ticket scripts** that still import apps/c's pre-CTK-025 paths (CTK-006's 25 and 29, CTK-008's 01, 02, 04, 14, 15, 21, 26, CTK-011's 50).

## Key points

- A rung is credible when its oracles come from outside the program and the toolchain: the project's own tests, a reference build on the same engine, and native gcc and clang builds. When ctk-c and the reference fail alike, the test or the platform is the first suspect.
- A compiler is a strong test input because its output is text: chibicc built by ctk-c and by gcc emit byte-identical assembly for 52 inputs, 15 MB for the workload alone. Making that comparison meaningful required a port patch for chibicc's LP64 assumptions, checked to change nothing on LP64.
- A conservative stack-scanning collector depends on every live pointer being in memory the program can read. Native compilers provide that by accident; a compiler for the Wasm model must provide it on purpose, for the programs that need it. `-fgc-roots` does it in mid, after the optimizer, by storing the values live across collecting calls into the caller's frame and clearing the unused words.
- Clearing is part of correctness as observed by programs: a stale root never frees memory early, but it keeps finalizers and weak-reference callbacks from running, and MicroPython's weakref tests detect it.
- The scan and the pass share a contract: the top must be recorded in a function that holds no roots, and the scan must accept interior pointers because optimized code may hold only those.
- zstd's 6.66 times clang is an inlining gap. The Wasm model and the backend account for 1.41; the rest is `always_inline` templates and small helpers left as calls.
- The register allocator's `relieve` gained a last resort, moving a stuck reload down to its first use, applied only in rounds that would otherwise fail. Its test is generated C with lzma_decode's resumable shape, because only irreducible C through the structurizer reaches the bug.

## Inconsistencies in the sources

- **"One verdict" against "2 failing verdicts".** The PR body says the merged full gate passed "all suites … except one verdict". The gate log's summary says `2 failing verdicts`: one suite, `test/apps/c`, failing in both checks modes. The substance is the same; the count is not.
- **Two timings of the same build.** The PR body gives the cost as "967 → 1102 ms" and tools/bench measured the same nothrow build at 1,031 ms. `02-timing.md` explains that the two numbers come from different harnesses (tools/bench times the child process; script 21 takes `date` around the host process) and should be compared only within one table. This report follows that.
- **The callgrind baseline.** CTK-023's diary says "606,593,439 in clang's" without stating whether that was clang -O2 natively or clang→wasm32. The figure labels it "clang".
- **The harness's test counts over time.** CTK-024's diary Step 4 reports 192 harness tests and 377/381; Step 7 and the final manifest have 197 tests plus hello (198 runs) and 387/391. The difference is the port features added in Step 5. `apps/c/docs/testing.md` gives the final numbers.
- **The `-D` fix's commit.** CTK-023's diary lists the `-D` change "with Step 5's commit" (a66c922); git and the PR body show it as its own commit, e401430.

## Project files

- Tickets (on `ctk-023-024/ladder` and `ctk-docs/coordinator`): `ttmp/2026/12/07/CTK-023--real-world-ladder-rungs-10-and-7-…/` (plan `design-doc/01-plan-zstd-xz-and-chibicc-on-ctk-c.md`, diary `log/01-diary-ladder-chibicc-zstd-xz.md`, `scripts/01-reproduce.sh`, `02-native-tools.sh`, `03-native-oracle.ts`, `04-resumable-gen.py`, `various/ctk023-ladder-1.*`, `various/native-oracle-*.tsv`); `ttmp/2026/12/07/CTK-024--ladder-rung-9-micropython-…/` (design `design-doc/01-micropython-on-ctk-c-release-port-layer-gc-roots-oracle-timing.md`, diary `log/01-diary-ladder-micropython.md`, `scripts/10-13, 20, 21`, `various/01-oracle-run-tests.md`, `02-timing.md`, `ctk024-gcroots-cost-2.txt`).
- The pass: `packages/mid/src/opt/gcroots.ts`; `apps/c/src/index.ts` (`gcRoots`), `apps/c/src/cli.ts`; tests `apps/c/test/gcroots.test.ts`, `apps/c/test/gcroots/{list.c,inlined-frame.c}`; docs `apps/c/docs/internals.md` ("GC roots").
- The rungs: `apps/c/realworld/{chibicc,micropython,xz,zstd}/`, with `chibicc/ilp32.patch`, `micropython/genhdr.ts`, `micropython/port/gccollect.c`; docs `apps/c/docs/testing.md` ("Real-world programs").
- The compiler fixes: `apps/c/src/front/pp.ts` (`defineText`), `apps/c/src/lower/lower.ts` (`findSetjmp`, `sjSplit`), `apps/c/test/sjlj/comma.c`, `apps/c/test/pp.test.ts`.
- The backend fix: `packages/backend/src/common/regalloc.ts` (`relieve`), `apps/c/test/resumable/resumable.c`, `apps/c/test/native.test.ts`.
- The harness and gate: `apps/c/realworld/{manifest,fetch,build,run,realworld}.ts`, `tools/gate/suites.ts`; the merged gate's log `tools/gate/out/ladder-full.log` and `ladder-appsc.log` in the worktree `compiler-toolkit-wt/ladder-a`.
- Figures: `_assets/ctk-pr22-{timing,micropython-tests,gcroots-frame,gcroots-cost,zstd-callgrind}.png`, made by `ttmp/2026/12/07/CTK-024--…/scripts/30-vault-report-pr22-figures.py` (on `ctk-docs/coordinator`) from the tickets' records.
