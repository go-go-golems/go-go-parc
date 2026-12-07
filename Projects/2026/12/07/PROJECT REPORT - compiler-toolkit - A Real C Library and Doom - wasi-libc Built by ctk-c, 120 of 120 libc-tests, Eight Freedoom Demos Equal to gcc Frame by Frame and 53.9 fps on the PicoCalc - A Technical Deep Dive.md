---
title: "A real C library and Doom: wasi-libc built by ctk-c, 120 of 120 libc-tests, eight Freedoom demos equal to gcc frame by frame, and 53.9 fps on the PicoCalc"
aliases:
  - CTK-018 and CTK-019
  - PR #17 compiler-toolkit
  - ctk-c on wasi-libc
  - Doom on ctk-c
tags: [project, compilers, c, libc, musl, webassembly, doom, risc-v, esp32-p4, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-018/libc-doom (head e952f1d; code at 2ac88e4, gated on 885a23c), against main 0e7a9fa
pull_requests: ["#17 (CTK-018 + CTK-019; open)"]
tickets: [CTK-018, CTK-019]
code_revisions: [c67603c, 5fdbda5, a2a44f5, 590716c, b1f6acd, 78b9839, 7f59887, db481d3, e91a240, bc4a62c, fdad32b, 80d832a, aef90fe, fdb346f, 8b15cde, 43133df, d534688, 8b70c19, af9a75d, 4c14cee, 6f2985c, e1cca0f, 73ee21f, ed4f3e3, 20d6fc2, 2ac88e4, 885a23c, e952f1d]
related:
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 2 - C on RV32 and the ESP32-P4, Passes Written for the Backend, and 1.027 Times Clang's Cycles - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
---

# A real C library, and Doom

The [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive|first C report]] described ctk-c, the toolkit's C compiler, together with "a C library in C": about 6,500 lines of `stdio`, `stdlib`, `string`, `math` and friends, written for ctk-c and sufficient for the programs on its ladder at the time. [[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive|Part 3]] took that compiler and library through seven real projects, and [[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive|One IR Under C]] (PR #16) moved ctk-c onto the shared SSA IR `mid` and gave it an optimizer. That report ended by naming the next pull request: a real C library, and Doom.

This report covers **PR #17**, which carries two tickets. **CTK-018** makes ctk-c compile **wasi-libc**, the C library of the WebAssembly project's `wasi-sdk` (musl's C library over a WASI system-call layer, with dlmalloc as `malloc`), from a pinned release, and link it the way a linker links a static archive. The hand-written library is deleted. **CTK-019** builds **Doom** (doomgeneric, a portable form of Chocolate Doom, with Freedoom's free game data) with ctk-c, proves the build correct by hashing every frame of eight recorded demos against a gcc reference, and then makes it playable in a browser, natively under SDL2, and on the PicoCalc handheld's ESP32-P4. The two tickets were built on separate branches and merged onto main after PR #16, where Doom was moved onto the new library.

> [!summary]
> - **Coverage.** ctk-c compiles all 884 member sources of wasi-libc `wasi-sdk-34` with none refused; the library defines every symbol of the release's check file except 10 that exist only for a real `long double`. wasi-libc's own test list passes **120 of 120** natively, the pass list clang has in wasi-libc's CI. The gate's minimums rose: GCC torture 1455 → **1518**, c-testsuite 218 → **219**, apps/c's tests 174 → **197**, and Doom became rung 12 of the real-world ladder with gated counts (8 runs, 9 in the reference).
> - **Doom, proven and playable.** All eight Freedoom demos produce gcc's frame digests natively and on V8, every frame compared exactly except the 0.3-1.4 % that Doom draws from memory it never defined, which an instrumented reference build lists mechanically. The same module plays in a browser, in an SDL2 window, and on the PicoCalc.
> - **Performance.** ctk-c's 21 real-world programs are **2.14 % faster** as a geometric mean on wasi-libc than on main (cubic −48.8 %, nettle-sha256 +11.1 %). Doom's timedemo natively takes **1.20× clang's time**. On the PicoCalc it went from **16.9 to 53.9 fps**: most of the 41 ms of "game" per frame at the start was a per-pixel colour conversion inside the module, which 8-bit frames converted once by the firmware removed, and the panel's SPI push moved to the other core. The game's own work is 15.0-16.2 ms a frame against gcc's 9.6.
> - **Correctness.** The full gate on the final tree passed: 38 jobs on uu and bling, 434,145 passed, 9,316 skipped, 6 min 43 s. Csmith: 336 programs agreed with gcc, 0 differed. On the way, the switch found a hole in mid's interpreter facts, two scope bugs in the new variable-length arrays, and seven places where ctk-c's WASI hosts differed from wasmtime.

Section 1 gives the results, coverage first. Section 2 introduces the concepts the rest depends on. Sections 3 to 6 are CTK-018: compiling musl, the library mechanism, the hosts, and what the switch found. Sections 7 to 11 are CTK-019: the oracle, Doom's undefined behaviour, the three hosts, the PicoCalc's frame rate, and ctk-c against gcc. Section 12 covers the integration, section 13 the npm package. The report ends with open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

### 1.1 Coverage

A C library is measured by two questions: is all of it built, and does it work. CTK-018's design doc made each question an oracle taken from the release itself. "All of it" means every source file wasi-libc's own CMake build compiles for `wasm32-wasip1`, and a set of defined symbols equal to the release's `expected/wasm32-wasip1/defined-symbols.txt`. "Works" means wasi-libc's own test list, with the pass list it has under clang in wasi-libc's CI.

| Measure | Before (main 0e7a9fa) | After (PR head) |
|---|--:|--:|
| wasi-libc members compiled by ctk-c | — | 884 of 884, 0 refused (2 excluded with reasons) |
| defined symbols against the release's list (1399) | — | 1389, the other 10 long-double-only |
| wasi-libc's test list (`libc-test/native`, a new gate suite) | — | 120 of 120 |
| GCC torture, native (gate minimum) | 1455 | 1518 |
| c-testsuite, native (gate minimum) | 218 | 219 |
| apps/c's own tests (gate minimum) | 174 | 197 |
| Doom's real-world rung (native / reference) | not on main | 8 / 9, gated |
| Csmith on the final tree (native, against gcc) | — | 336 agreed, 0 differed |

The "before" column of the gate rows is main's minimums in `tools/gate/suites.ts`, not counts re-measured on main. The torture count rose because constructs that ctk-c refused before (variable-length arrays, `asm("")`, complex types) now compile; three tests were lost the other way, because wasi-libc defines no `tmpnam` (section 6.4). c-testsuite's one new pass, 00207, is a variable-length array.

The real-world ladder kept every project at its counts on the new library: cjson 22, CoreMark 5, Embench 19, Lua 8, QuickJS 8, SQLite 4 and zlib 7, each with its clang reference, plus Doom's 8. Lua and QuickJS needed port files for what wasi-libc leaves out (section 6.4); Doom needed one function.

### 1.2 Performance

All timings below come from `tools/bench/uu.sh` on uu (a Ryzen 9 3950X) on reserved CPU 15, five rounds, with the clock and the load of the other reserved CPUs recorded (3790-3796 MHz; at most 0.7 % busy). The comparison is main 0e7a9fa against the PR head, both measured for this PR.

![Change in ctk-c's median time for each of the 21 real-world programs, main against the PR head: cubic −48.8 %, CoreMark −4.9 %, nettle-sha256 +11.1 %, geometric mean −2.14 %](_assets/ctk-libc-programs-change.png)

Across the 21 programs (CoreMark, 19 Embench programs, zlib's zbench), ctk-c's builds are 2.14 % faster as a geometric mean. As ratios over clang -O2 native, the geometric mean went from 1.547 to 1.504. Two programs moved by more than 5 %:

- **cubic, −48.8 %** (98.2 → 50.3 ms). Its time is in `acos`, `cos`, `pow` and `sqrt`, which are now musl's.
- **nettle-sha256, +11.1 %** (471.8 → 524.3 ms). CTK-018 measured +16 % here and proposed a cause: musl's `memcpy` uses `memory.copy` only above a size threshold and copies short blocks with a C loop, where the old library always used `memory.copy`. That hypothesis was never profiled.

clang's modules on our backend (the `ours` build) moved by +0.38 % over 19 programs; CoreMark's +5.8 % there was traced in CTK-018 to the module's layout, since its functions disassemble identically once call indices and constants are masked.

Doom's timedemo, natively, is a new workload: ctk-c 1052 ms against clang 877 and gcc 840 (section 11). The PicoCalc numbers are in section 10.

Linking musl has a cost at build time. A hello world now takes 44 of the library's members, and its module has 96 functions instead of 44; its first compile in a process went from 0.78 s to 2.23 s and a second compile from 0.22 s to 0.61 s. SQLite's speedtest1 builds in 16.0 s instead of 12.5 s. Building the library's index the first time costs about 12 s, once per machine (section 4.4).

![Left: the L1 member-check rounds, from 358 of 885 members compiling to 884 of 884. Right: build times before and after: hello 0.78 → 2.23 s first and 0.22 → 0.61 s again; SQLite speedtest1 12.49 → 15.96 s](_assets/ctk-libc-members-and-build-time.png)

### 1.3 What the numbers do not say

- **Undefined behaviour in musl is not looked for.** The user's decision during the PR, "native only by default", took mid's interpreter (the engine that checks the IR's facts and raises `UBError`) and the RV32 emulator out of the default runs. The gates compare outputs, which catch undefined behaviour only when it changes a result.
- **AArch64 sees wasi-libc only indirectly.** bling's suites in the full gate are apps/wasm's tests, the spec suites and the kernels; none of them links the C library.
- **The board's numbers are single runs.** Each PicoCalc configuration was measured once; the integration's rerun of the 60 MHz asynchronous configuration gave 53.90 fps against CTK-019's 53.40, which is the size of the run-to-run variation.

## 2. The concepts, in dependency order

Several terms recur through the rest of the report. They are defined here in the order they depend on each other.

- **The wasm32 ABI.** ctk-c compiles C to a WebAssembly-shaped program: 32-bit pointers (ILP32), one linear memory, and system calls as imported functions. That program runs on mid's interpreter, on the toolkit's x86-64, AArch64 and RV32 backends, and on any browser's WebAssembly engine. Nothing in this PR changes the execution model.
- **WASI preview 1.** The system-call interface those imports implement: several dozen functions in the import module `wasi_snapshot_preview1` (`fd_read`, `path_open`, `clock_time_get`, …). Each engine has a host that implements them: `apps/c/src/wasi-host.ts` (the interpreter, V8 and the browser), `apps/c/native/wasi-host.c` (the native backends), and `wasmrt.c` in the P4 firmware.
- **wasi-libc.** wasi-sdk's C library. Its "top half" is musl's source plus wasi-libc's replacements; its "bottom half" implements POSIX calls (`open`, `stat`, `opendir`) over WASI, derived from cloudlibc; `malloc` is dlmalloc on `sbrk`, which grows memory with `memory.grow`. Because it talks only to WASI, one compiled library serves every target ctk-c has.
- **A member, and a static archive.** wasi-libc's build compiles each source file to an object, a *member*, and collects them in archives (`libc.a` and a few smaller ones). A linker that takes an archive does not link all of it: it takes only the members that define symbols the program still needs, transitively.
- **The overlay.** Five files of ctk-c's own (`libc/overlay/`) that come before wasi-libc's: `setjmp.h` and `setjmp.c` (ctk-c implements `setjmp` by returning, as Part 3 described, where wasi-libc's needs Wasm exception handling), `tgmath.h`, the overflow helper, and C11 Annex G's complex multiplication and division helpers.
- **The oracle.** An independent result a test compares against. For the library, it is the release's symbol list and test list; for Doom, a gcc build's frame hashes.
- **doomgeneric and `ctk_dg`.** doomgeneric reduces Doom's platform to six functions (`DG_Init`, `DG_DrawFrame`, `DG_SleepMs`, `DG_GetTicksMs`, `DG_GetKey`, `DG_SetWindowTitle`). CTK-019 implements them twice: a headless layer that hashes frames for the oracle, and a playable layer whose functions are imports from a host module named `ctk_dg`.
- **The PicoCalc.** A handheld with an ESP32-P4 (two RISC-V cores at 360 MHz, 32 MB of PSRAM), a 320×320 ST7365P panel on SPI, a keyboard behind an I²C controller, and an SD card. Its firmware runs the RV32 backend's images ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|Wasm phase 4]]).

```mermaid
flowchart LR
  P[program .c] --> FE[ctk-c front end]
  OV[overlay: setjmp, tgmath, Annex G] --> FE
  WL[wasi-libc members<br/>musl + bottom half + dlmalloc] --> IDX[(index: defs and refs<br/>per member, on disk)]
  FE --> SEL[selectMembers<br/>wasm-ld's archive rules]
  IDX --> SEL
  SEL --> LNK[link.ts + lower to mid<br/>program and members together]
  LNK --> OPT[mid optimizer]
  OPT --> W[Wasm: V8, browser]
  OPT --> X[x86-64 / AArch64 native]
  OPT --> R[RV32: emulator, P4 firmware]
  style IDX fill:#eef5fd
  style SEL fill:#fdf0e8
```

## 3. Compiling musl: what the front end needed

### 3.1 Taking the source list from the release's own build

CTK-018's design doc had guessed that wasi-libc's build was a Makefile. It is CMake, and evaluating its globs, `list(REMOVE_ITEM)` calls and per-target definitions by hand would have been fragile. The agent instead let CMake evaluate itself: a clang build of the pinned source with `CMAKE_EXPORT_COMPILE_COMMANDS=ON` produced the exact list of objects for `wasm32-wasip1`, and its symbol output reproduced the release's `defined-symbols.txt` exactly. A ticket script turned `compile_commands.json` into `apps/c/libc/members.json`, which ctk-c reads; building ctk-c's library therefore needs neither cmake nor clang.

The list has 886 members. `libc.a` has 862 (bottom half 90, top half 761, the default printf/scanf 6, bulk-memory 3, dlmalloc 1, fts 1). musl's six printf/scanf sources are compiled twice more with different definitions, into `libc-printscan-long-double.a` and `libc-printscan-no-floating-point.a`. The rest are the two start files, the four emulation libraries (signal, process clocks, getpid, mman), `libdl` and `libsetjmp`. Two are excluded: `__cabi_realloc_wrapper.S`, an empty file whose clang object defines no symbols, and `libsetjmp`'s `rt.c`, the runtime of LLVM's setjmp lowering with Wasm exceptions, which ctk-c replaces. That leaves 884.

### 3.2 Phase L1: one group of errors at a time

"Compiles" in L1 meant preprocessing, parsing, analysing and lowering every function of a member, then verifying the SSA form and mid's invariants; nothing was linked or run yet. The first check compiled 358 of 885 non-assembly members. Grouping the errors by message, with names removed, turned each round into one feature; the rounds went 358 → 800 → 815 → 875 → 884 → 884 of 884 with the exclusions. No file of wasi-libc was edited: every gap was closed in ctk-c.

| Construct | Members it blocked | What ctk-c gained |
|---|--:|---|
| a lone `'` in a skipped `#ifndef __wasm32__` group (`#error … doesn't yet support wasm64`) | 173 | the lexer makes an unterminated quote an `other` token; the preprocessor fails only if one reaches the output |
| `stddef.h`'s `__need_wchar_t` / `__need_wint_t` / `__need_max_align_t` protocol | 107 | `include/stddef.h` rewritten in clang's protocol |
| `__attribute__((weak, alias("…")))`, musl's `weak_alias` | 94 | `weak`, `alias`, `constructor(prio)`; aliases resolved after tentative definitions; constructors sorted into a synthesized `__wasm_call_ctors` |
| `_Complex` | 63 | complex types as two-part aggregates, GNU imaginary constants, C11's conversions and arithmetic, `__mul[sd]c3` / `__div[sd]c3` calls |
| an extern variable defined in another member | 42 | a member compile keeps undefined variables unresolved |
| `_Thread_local` | 34 | one thread, an ordinary object |
| builtins (`__builtin_wasm_min_f64`, `isfinite`, typed `__builtin_umull_overflow`, …) | 12 | the classification builtins, NaN-propagating wasm min/max, the typed overflow family, the `f`/`l` forms |
| variable-length arrays (`pselect`, `ppoll`, a pointer to one in `lsearch`) | 5 | run-time-sized arrays allocated below the stack pointer (section 6.3 for what the gate found) |
| `asm`: an empty barrier, and reading `__stack_pointer` | 2 | exactly those two templates; any other `asm` is still refused |

Each feature has a test in `apps/c/test/gnu-c.test.ts`. The agent's first expected values for those tests were worked out by hand, and three were wrong: the VLA program prints `4579422`, not `4594500`; `fpclassify` with the given arguments gives `1432`, not `43210`; and `__builtin_umull_overflow(0x10000ul, 0x10000ul, …)` overflows only where `unsigned long` is 32 bits. Every expected value in that file now comes from gcc's run of the same program. A fourth mistake was in ctk-c itself: a weak-function test returned 11 instead of 22 because constant folding treated the address of any symbol as true, so `if (weak_fn)` was always taken. The address of an undefined weak symbol is now unknown to the folder.

### 3.3 `long double`, decision 1

clang makes `long double` on wasm32 IEEE binary128, computed in software by compiler-rt. ctk-c has always made it `double`. The design doc recommended keeping that: musl's sources handle `LDBL_MANT_DIG == DBL_MANT_DIG` by turning the long double functions into wrappers of the double ones, and the pinned tree already contains the right header, musl's `arch/arm/bits/float.h` (`LDBL_MANT_DIG 53`, `LDBL_MAX_EXP 1024`). The consequence is recorded: ctk-c's wasm32 `long double` differs from clang's, which matters only if ctk-c ever links objects clang compiled.

The decision had one visible casualty. `strtod("0x1.0000000000000801p0")` gives `0x1p+0` instead of `0x1.0000000000001p+0`, because musl's `hexfloat` keeps 13 fraction digits when `LDBL_MANT_DIG` is 53 and its sticky tail then lands exactly on half an ulp, so a tail just over half rounds to even. The ticket's script 05 transcribes musl's steps with `double` and gets the same result under gcc: this is musl's behaviour on any target whose long double is double, not a miscompile.

### 3.4 Three failures that were ctk-c's

The first programs linked against the library exposed problems the member check could not see:

1. **`__sync_val_compare_and_swap` undefined.** musl's wasm32 atomics are GCC's `__sync` builtins; the member check had lowered them as calls to undefined functions. ctk-c now implements the family as plain operations (one thread), and the check reports every name nothing defines.
2. **Hello world trapped.** `printf("%.3f")` hit `wasm trap: out of bounds memory access`. Members are compiled with `-I libc-top-half/musl/arch/wasm32`, whose `bits/float.h` (binary128) was found before the sysroot's arm one, so musl's long double code had been built for a 16-byte type. The member resolver now takes `bits/float.h` from the system directories first.
3. **A NaN whose sign depended on the compiling machine.** Without `__GNUC__`, musl defines `NAN` as `(0.0f/0.0f)`. ctk-c folded that division in JavaScript, and `0/0` on an x86 host is the hardware's default NaN, which is negative. `pow(1, -nan)` and `strtod("nan")` printed `-nan`. Folded NaNs now get C's sign (a new NaN is positive, as clang makes it; negation flips it). The first fix, "always positive", broke `signbit(-__builtin_nan(""))`.

## 4. The library mechanism

### 4.1 Archive semantics

A program must not compile all of wasi-libc each time it is built, and must not contain members it does not use. ctk-c therefore links the library with the rules a static linker applies to an archive. Once per library build, every member's front end runs and the *index* records the external symbols it defines (strong or weak) and those it references without defining. Per program, selection starts from the program's undefined symbols and repeatedly takes the member that defines one, adding that member's own references, until nothing more can be found. The core is short (`apps/c/src/archive.ts`):

```ts
export function selectMembers(lib: Library, units: TUnit[], main: Sym | null): number[] {
  const definer = new Map<string, number>();
  lib.index.forEach((m, i) => {
    for (const [n] of m.defs) if (!definer.has(n)) definer.set(n, i);   // first in archive order wins
  });
  const defined = new Set<string>();
  const taken = new Set<number>();
  const want: string[] = [];
  const take = (i: number) => {
    if (taken.has(i)) return;
    taken.add(i);
    for (const [n] of lib.index[i].defs) defined.add(n);
    want.push(...lib.index[i].refs);
  };
  for (const u of units) {
    const s = unitSymbols(u);
    for (const [n] of s.defs) defined.add(n);
    want.push(...s.refs);
  }
  if (main) {
    if (lib.wasiMain) defined.add(wasiMainName(main));
    for (const i of lib.start) take(i);                                  // crt1-command
  }
  while (want.length) {
    const n = want.pop()!;
    if (defined.has(n)) continue;
    const i = definer.get(n);
    if (i !== undefined) take(i);
  }
  return [...taken].sort((a, b) => a - b);
}
```

The rules are wasm-ld's, and the comment at the top of the file states them:

- A member is taken only for a symbol that is still undefined. A definition in the program, strong or weak, or in a member already taken, takes nothing.
- A weak reference (a declaration with `__attribute__((weak))` and no definition) takes nothing: it stays null unless something else brings a definition. `unitSymbols` leaves weak references and functions with an `import_module` (the host's) out of a member's references.
- Of several members that define a name, the first in archive order is taken.
- A name no member defines is left for the linker to report, or to import if it is a WASI function.

After selection, `link.ts` merges the program and its members as it always merged translation units, with two additions: a strong definition beats a weak one, and an alias that wins becomes its target. Then the whole program is lowered to mid, so the optimizer can inline `memcpy` or `strlen` into the program. The program's `main` is linked as `__main_void` or `__main_argc_argv`, the names clang uses on wasm, which `crt1-command`'s `_start` calls after `__wasm_call_ctors`.

One rule differs from wasm-ld on purpose. When a program defines a symbol that a member taken for some other name also defines, wasm-ld reports a duplicate; ctk-c keeps the program's definition, a leniency the old linker had. A program that defines `malloc` but not `free` therefore gets dlmalloc's `free`. The design doc records this as an open point.

The counts show why selection matters: `return 3` takes 9 members, `puts` 33, a hello world with `%d %.3f %s` 44, the library's file test 114, of 879 members in the search order.

### 4.2 The search order

`libc/library.ts` defines what a program links by default:

1. the overlay's sources, first, so they win over any member of the same name;
2. `c-printscan-long-double`, before `c`: musl's printf and scanf with long double conversions, which cost nothing where long double is double;
3. `c` (`libc.a`);
4. the four emulation libraries, with their `_WASI_EMULATED_*` macros defined for the program.

The last item is a choice the user is asked to confirm: wasi-sdk's default is off. ctk-c has no `-l` option, wasi-libc's `<signal.h>` is an `#error` without `_WASI_EMULATED_SIGNAL`, Lua's `lua.c` calls `signal`, and the old library had `signal`, `getpid` and `clock`. Because `libc.a` references none of the emulation libraries' names, a program that does not use them links the same members either way.

### 4.3 The overlay and `<tgmath.h>`

musl's headers test `__GNUC__` in about a dozen places, and ctk-c does not define it. Most of the time that only selects a portable form (`NAN` as `0.0f/0.0f`, section 3.4). `<tgmath.h>` is different: musl's type-generic macros give `sqrt(2.0f)` the type `float` only under `__GNUC__`, where they cast the result with `__typeof__`. Without the casts every call has the type the conditional chain converts to, and libc-test's `tgmath.c` found that `sizeof pow(2.0, 0.5)` was 16. The overlay's header defines `__GNUC__` around musl's, and only while it is read:

```c
#include <math.h>
#include <complex.h>
#ifndef __GNUC__
#define __GNUC__ 4
#define _CTK_TGMATH_GNUC
#endif
#include_next <tgmath.h>
#ifdef _CTK_TGMATH_GNUC
#undef __GNUC__
#undef _CTK_TGMATH_GNUC
#endif
```

That needed a real `#include_next`, which ctk-c's preprocessor had treated as `#include`; it now searches after the directory of the including file. The same test also found that `?:` with a null pointer constant took the type `void *` instead of the other operand's (C11 6.5.15p6), although ctk-c already had the predicate for a null pointer constant.

### 4.4 The index on disk

Building the index runs the front end on every member, about 12 seconds. The index and the laid-out headers are kept in a directory `ctk-c-libc-<key>/`, where the key hashes everything they depend on: the pinned release's name, the member list, the overlay, and ctk-c's own front end (`src/`, `include/`, `libc/*.ts`). The paths in the hash are relative to the package, so a shipped index stays valid wherever ctk-c is installed (section 13). A member's analysed form is built the first time a program needs it and kept for the life of the process; members are not stored as mid, because lowering them with the program is what lets the optimizer see across the boundary.

## 5. The hosts become wasmtime's

wasi-libc reaches WASI functions the old library never called: `poll_oneoff` behind `nanosleep` and `poll`, `clock_res_get`, `fd_renumber`, the link calls, the socket calls. Comparing wasi-libc's `__import_name__` list with each host's table gave 15 missing functions, now implemented in both the TypeScript host and the native one. `poll_oneoff` with no descriptors waits for the earliest clock: `clock_nanosleep` natively, `Atomics.wait` in TypeScript.

The test list came from CMake again: a configure-only run with tests on, then `ctest --show-only=json-v1`, joined with the compile commands. That gave 119 tests (38 from libc-test, the rest wasi-libc's own), plus `setjmp.c`, which wasi-libc's CI registers only for clang > 20 but which ctk-c can run because it lowers `setjmp` itself: 120. The first run passed 112. One failure was the front end (`tgmath.c`, section 4.3). The other seven were places where ctk-c's hosts did not behave as wasmtime does, and wasi-libc's tests assert wasmtime's choices rather than POSIX's:

| Test | Failure | What the hosts do now |
|---|---|---|
| `access.c`, `fcntl.c` | `faccessat(dirfd, tmp, W_OK, 0) == -1 failed`; `F_GETFL` wrong | `fd_fdstat_get` returns wasmtime's rights: all, minus read or write as the descriptor was opened; inherited = base; a directory read-only except the preopen |
| `fadvise.c` | `posix_fadvise` on a directory must be `EBADF` | `fd_advise` needs a file |
| `fallocate.c` | `posix_fallocate(fd, 6, 5) == ENOTSUP failed` | `fd_allocate` is `ENOTSUP` (it had been implemented an hour earlier; wasmtime does not implement it) |
| `file_nonblocking.c` | `fcntl(1, F_SETFL, O_NONBLOCK) == -1 failed` | `fd_fdstat_set_flags` works on files only, refuses the sync flags, keeps nonblock |
| `open_relative_path.c` | opening `"\xff\xff"` must fail | a path that is not UTF-8 is `EILSEQ` |
| `readlink.c` | `symlink(tmp, tmp1) == 0 failed (errno = 58)` | symbolic links beneath the directory are created and followed |

The last row changed a security property's wording. Since CTK-011 the native host had never followed a symbolic link. It now opens paths with `openat2` and `RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS`, dropping `RESOLVE_NO_SYMLINKS`: a link inside the directory is followed, a link that leads out is still refused by the kernel. Every call that resolves a path either goes through `openat2` or acts on one name in a parent opened that way without following it. The second run passed 120 of 120 natively in 92 s.

## 6. The switch, and what it found

### 6.1 A reference built with the same library

The test programs' expected outputs had come from gcc and glibc. After the switch they would have compared musl against glibc rather than ctk-c against a reference. `libc/reference.ts` therefore builds wasi-libc with clang from the same pinned source, using wasi-libc's own CMake build, and links programs with rust-lld in ctk-c's archive order. clang refuses `-mlong-double-64` for wasm32 (`unsupported option '-mlong-double-64' for target 'wasm32-unknown-wasip1'`), so the reference keeps binary128, and `libc.a` then needs 19 soft-float helpers that no installed package provided. The reference builds 145 of compiler-rt 18.1.8's builtins. LLVM publishes no digest for those assets, so the agent verified the archive's GPG signature against LLVM's release keys in a throwaway keyring before pinning its sha256.

The same reference became the real-world harness's clang build, so both sides of every comparison now link one library and the comparison measures the compilers. A side effect: Embench's aha-mont64 and cubic now build on the reference side, which at main failed with `undefined symbol: __multi3`.

### 6.2 The interpreter's facts had a gap

The first test run on the switched tree passed 159 of 193. One failure was `UBError: i32.load8_s: operand 0 is poison` in `builtins.c`, on the interpreter, at -O0 too. Small programs narrowed it down: `strlen` of an `alloca`'d buffer failed only after a `printf`. mid's facts model each stack slot as an object; `alloca` moves the stack pointer with `global.set`, not with a slot operation, so the slots of `printf`'s returned frames were still listed inside the region `alloca` now owned. musl's `s++` in `strlen` is an in-bounds pointer step, it crossed one of those stale ends, and the fact checker produced poison. The fix (bc4a62c, in `packages/mid/src/facts.ts`) prunes the objects below the old stack pointer when the stack pointer is set lower. The old library's frame layout had hidden this; any C program with `alloca` after a deep call could have hit it.

The other first-run failures were expected: wasi-libc's `abort` is `__builtin_trap()`, so a program that aborts now prints `wasm trap: unreachable` and exits 134; and the test programs used things wasi-libc removes (`sys/wait.h`, `termios.h`, `tmpfile`, `dlopen`), which were made library-agnostic. Where ctk-c must differ from the clang reference, the one `strtod` line of section 3.3, the generating script writes ctk-c's line with its reason and fails if the reference stops printing the line it replaces.

### 6.3 The gate found two VLA bugs that L1 had introduced

The first affected gate failed in two ways. Every native real-world suite failed in the reference's build: uu's CMake is 3.22.1 and wasi-libc requires 3.26. The agent built CMake 3.28.3 from a signature-verified source archive into `$CTK_THIRD_PARTY`, without touching uu's tools for other agents.

The second failure mattered more. GCC torture natively had 13 traps where the README listed six, and all seven new ones were tests that compiled only since L1's new features. A refusal had become a wrong answer, which is a regression even when the pass count rises.

- **20040811-1 and vla-dealloc-1** jump with `goto` back before a VLA's declaration a million times. L1 gave a VLA's stack back where its block ended and on `break` or `continue`, but a `goto` restored nothing, and the stack ran out (`wasm trap: out of bounds memory access`). Now each declaration saves the stack pointer before it allocates, the chain of declarations in scope replaces the per-block values, and `goto`, `break` and `continue` restore it for every declaration they leave. A static pre-pass (`vlaScopes`) records the chain at each label and refuses a `goto` into a VLA's scope (C11 6.8.6.1p1) and a `case` label inside one whose `switch` is outside (6.8.4.2p2), as clang does.
- **Four tests with VLA members in structs** (a GNU extension) had been laid out as flexible array members, so `sizeof` was 0 and `test(123) != 123`. clang refuses them ("variable length array in structure' extension will never be supported"), and ctk-c now does too.

A new test covers both: with the old `lower.ts` swapped in it traps, with the fix it passes. Torture went from 1516 to 1518.

### 6.4 The ports, and what wasi-libc does not have

The second affected gate passed everything but Lua and QuickJS, on both their suites and on both compilers. Both had used parts of the old library that wasi-libc leaves out. The fixes live in the projects' port files and are listed in their manifests' workarounds, because a port that works with clang + wasi-libc works with ctk-c + wasi-libc:

- wasi-libc **declares** `mkstemp`, `tmpfile`, `tmpnam` and `system` but defines none of them. `realworld/wasi/missing.c` now provides `mkstemp` (an `O_EXCL` file named by a counter), `tmpfile`, and a `system` that reports no shell. GCC torture's fprintf-2, printf-2 and user-printf need `tmpnam` and are lost: clang + wasi-libc cannot link them either.
- QuickJS's `quickjs-libc.c` needed `popen`, `termios`, `sys/wait.h`, `fork`, `kill` and others; clang's `-fsyntax-only -ferror-limit=200` with empty placeholder headers listed them in one pass, and the port stubs them as POSIX permits.
- Lua's suite failed `literals.lua:298` because musl's `setlocale("pt_BR")` succeeds and the decimal-comma test then runs. The suite's runs now make `os.setlocale` answer nil for anything but C, POSIX and "", glibc's answer for a missing locale.
- Then `attrib.lua:33`: `fopen("")` opens the current directory, because wasi-libc passes `"."` to the `*at` calls for an empty relative path. Lua's `loadlib.c` is compiled through a wrapper whose `fopen` refuses an empty name.

The reference had a problem of its own: wasi-libc's `<setjmp.h>` is an `#error` unless Wasm exception handling is enabled. `-mllvm -wasm-enable-sjlj` lets clang 18 compile it.

## 7. Doom: an oracle that compares every frame

### 7.1 The headless layer

CTK-019 started from the user's question: "if i wanted to build a real doom that I can play, instead of just hashed timedemo, what would you need? linker? real libc? is there a libc we could compile?" The answer for Doom alone was that the compiler needed nothing new; what it needed was a platform layer per host, and an oracle to trust the build before putting it on a screen. A wrong frame on a screen is hard to diagnose; a wrong hash is not.

The headless layer (`doomgeneric_ctk_headless.c`) uses only WASI, so it runs on every engine and in the gcc reference. Two decisions make its output comparable across builds:

- **The frame hash.** Each `DG_DrawFrame` computes 32-bit FNV-1a over the 64,000 pixel values, `h = (h ^ pixel) * 16777619` from 2166136261. Each step is a bijection of `h`, so two frames that differ in exactly one pixel always hash differently. The frame hashes are folded into a running digest printed every 100 frames and at the end (`final 2702 a565931c`), so a short run's last digest is a line of the full run's output.
- **The clock.** `DG_GetTicksMs` returns `1000 + frames*1000/35 + slept` and nothing sleeps for real. doomgeneric's `I_GetTime` treats a first reading of 0 as "no base yet", hence the 1000. The screen wipe's loop and the timedemo's result line, `timed 2664 gametics in 2703 realtics (34.495007 fps)`, come out the same on every engine.

Freedoom 0.13.0's demo lumps are vanilla v1.9 demos, which doomgeneric plays: four in each WAD, 2,664 to 7,117 tics. Contact sheets of dumped reference frames show the player moving through the levels, picking up a shotgun and a keycard, and fighting, so no demo of the project's own was needed.

### 7.2 The reference disagreed with itself

The first gcc -O2 reference run printed `final 2702 3e0dc524`. Three more runs of the same binary printed `d2716ab8`, `85c4ba8c` and `503926a5`. An oracle that differs from itself is not an oracle, and the next part of CTK-019 was finding out why.

The first 28 frames differed because the first screen wipe melts from `I_VideoBuffer`, which is allocated from Doom's zone and never cleared: it contained zone headers with pointers in them, and ASLR changed those. The layer now clears the buffer at the first `DG_GetKey`. After that, one frame, 2112, still varied, in one pixel at (302, 99), with values 24, 114 and 170 in three runs. And ctk-c's build differed from gcc's in 25 frames of the same demo, and from clang's wasm32 build in 2.

The explanation is that Doom draws some pixels from memory it never defined. The diary identifies four kinds:

1. **Columns past their texture.** `R_DrawColumn` reads `dc_source[(frac >> FRACBITS) & 127]`, up to 127 bytes from a column's start whatever the texture's height; near the end of a patch lump that is past the block.
2. **Sprite posts.** At frame 162, pixel (200, 157) is drawn by a sprite column whose first `frac` is −24, so the index is `-1 & 127 = 127`, past the sprite lump. gcc's build had 30 there, ctk-c's 0.
3. **Composite holes.** Where no patch covers a composite texture's rows, the bytes keep what the zone held (STEP4 at frame 2112: the ASLR-dependent pixel).
4. **One past a table.** r_segs.c:257 reads `finetangent[4096]` of a 4096-entry table, whatever the compiler placed after it.

No two builds with different memory layouts can agree on those pixels, so an exact oracle must leave out the frames that contain them, and the list must not be chosen by looking at which builds happened to differ.

### 7.3 The probe that lists the excluded frames

`scripts/02-overread-probe.c` is an instrumented gcc build that finds those frames from where Doom reads, without editing Doom. It renames four functions at compile time (`-DR_DrawColumn=R_DrawColumn_doom` and likewise for `R_GetColumn`, `Z_Malloc` and `W_CacheLumpNum`), so the callers bind to the probe's wrappers. The wrappers remember the block of the last column or lump fetched; the `R_DrawColumn` wrapper replays the loop's indexes and reports any read past the block's end; the `Z_Malloc` wrapper fills each new block with 0 in one run and 255 in another; and all files are built with `-fsanitize=bounds` with the probe's own `__ubsan_handle_out_of_bounds`, because libubsan reports each source location only once and every occurrence is needed. The list for a demo is the frames the probe flags with either fill, plus the frames whose hashes differ between the fills.

The first version of the probe missed eight of DEMO1's 25 differing frames, which is how the sprite-post kind was found. Its final lists exclude 13 to 88 frames per demo, 0.3-1.4 %; every frame on which any two of the four builds (gcc, clang native, clang wasm32, ctk-c) differed is in a list, and every frame outside the lists is compared exactly. The headless layer's `-ctkskip FILE` prints those frames as `frame* …` and leaves them out of the digest.

| demo | frames | excluded | gcc's final digest | gcc's timed line |
|---|--:|--:|---|---|
| freedoom1 demo1 | 7155 | 87 | 02d42f92 | 7117 gametics in 7156 realtics |
| freedoom1 demo2 | 7127 | 23 | 7dde899d | 7089 gametics in 7128 realtics |
| freedoom1 demo3 | 6080 | 88 | 983ecf57 | 6042 gametics in 6081 realtics |
| freedoom1 demo4 | 3174 | 13 | b9589880 | 3136 gametics in 3175 realtics |
| freedoom2 demo1 | 2702 | 57 | a565931c | 2664 gametics in 2703 realtics |
| freedoom2 demo2 | 5482 | 29 | 157cb595 | 5444 gametics in 5483 realtics |
| freedoom2 demo3 | 2781 | 33 | f629b718 | 2743 gametics in 2782 realtics |
| freedoom2 demo4 | 4700 | 52 | 555c5364 | 4662 gametics in 4701 realtics |

The rung's eight runs check exit 255, gcc's `final` line on stdout and gcc's `timed` line on stderr, natively and on V8, plus the harness's own comparison against the clang wasm32 build. The diary names the limit of the method: a kind of undefined read the probe does not model, for example a sprite drawn by `R_DrawTranslatedColumn` in a co-op demo, would appear only as a difference. None does on eight demos and four builds.

## 8. Doom's undefined behaviour

ctk-c compiled all 69 engine files on the first try, and the module ran the whole demo natively. Undefined behaviour showed in three places. The method was CTK-015's: find the operation, confirm it with a sanitizer where one can check it, and compile the program the way its authors meant rather than edit it.

- **An exit trap.** Every Wasm engine ended with `wasm trap: indirect call type mismatch` after the timed line. d_main.c registers `I_AtExit((atexit_func_t) G_CheckDemoStatus, true)`, a `boolean (void)` function called through `void (*)(void)`; clang's `-fsanitize=function` confirms it. In WebAssembly an indirect call checks the signature, so the call traps. No compiler flag defines this call. The layer instead registers two exit functions of its own after Doom's (exit functions run newest first), which end the program as Doom would, before the mismatched call runs.
- **Signed overflow.** mid's interpreter stopped at `i32.mul {"nsw":true} [536870912,6]` in `P_SpawnPlayer`: `mobj->angle = ANG45 * (mthing->angle/45)`. gcc's UBSan reports the same line (`p_mobj.c:833:25: runtime error: signed integer overflow: 6 * 536870912`). Flag: `-fwrapv`.
- **Pointers before an array.** Then `ptr.add {"inbounds":true} [286334,-2]` in `R_StoreWallRange`: `ds_p->sprtopclip = lastopening - start` points before `openings[]` and is indexed from `start` on (C11 6.5.6p8, which UBSan does not check). Flag: `-fwrapv-pointer`.

The interpreter's `UBError` carries no C position, so the agent found each operation by patching the toolkit's interpreter locally to print the operation that first produced poison, and restored the file afterwards. Both flags and the exit functions are workarounds in the manifest, with their evidence, and the gcc reference is built with the same flags. Under the user's "native only by default" decision the interpreter and rv32emu run only a 300-frame part of one demo when asked; the full demo takes about 50 minutes on the interpreter.

## 9. Three hosts for one module

### 9.1 The `ctk_dg` interface

The playable layer (`doomgeneric_ctk.c`) turns doomgeneric's six functions into imports of the module `ctk_dg`, declared with `__attribute__((import_module("ctk_dg"), import_name(…)))`, the mechanism wasi-libc uses for WASI. One module serves every host.

| Import | Wasm type | What a host does |
|---|---|---|
| `init(w, h)` | `(i32, i32) -> ()` | opens a window, canvas or screen |
| `set_palette(colors)` | `(i32) -> ()` | 256 XRGB8888 words, sent when Doom's palette changes |
| `draw_frame(pixels, w, h, tic)` | `(i32, i32, i32, i32) -> ()` | shows w×h palette indices; `tic` feeds a host's counter |
| `sleep_ms(ms)` | `(i32) -> ()` | sleeps (the browser returns at once) |
| `ticks_ms()` | `() -> i32` | a monotonic millisecond clock |
| `get_key()` | `() -> i32` | `(pressed << 8) \| doomkey`, or −1 |
| `set_title(ptr, len)` | `(i32, i32) -> ()` | the window title |

`set_palette` and the fourth argument of `draw_frame` were added on the PicoCalc (section 10); the first version passed XRGB8888 frames.

### 9.2 The browser

A browser must not block its event loop, and Doom's `main` loops forever. doomgeneric's `D_DoomLoop` returns after setup and the platform calls `doomgeneric_Tick` in its own loop, so the module exports `doom_start` (which reads the arguments with WASI's `args_get`, as `crt1` does, and creates the game) and `doom_tick` (which runs one iteration when Doom's clock has moved). The page (`apps/c/realworld/doom/web/`) calls `doom_tick` from `requestAnimationFrame`, with the WAD in the TypeScript host's in-memory file system. The host is the same `wasi-host.ts` the interpreter and the V8 engine use, served with TypeScript types stripped; CTK-019 split it out of `wasi.ts` so a browser can load it without the interpreter.

Playwright checked it: the title screen's attract demo at 35.0 tics/s, E1M1 where holding ArrowUp moved the player from x = −27262976 to −10176468 (fixed point, 16.16), Control firing (ammo 50 → 49), Escape opening the menu, and a timedemo running to Doom's own `timed` line. In later runs the shared browser window was throttled to one animation frame a second, which shows as a tic rate of 5.0; that is the browser's scheduling, not the module, and it means the page's loop plays at whatever rate `requestAnimationFrame` gives it.

### 9.3 Native, with SDL2

`ctkc-doom` is ctk-c's native WASI host linked with `ctk_dg_sdl.c`. Rather than copy the host, CTK-019 gave `wasi-host.c` two weak hooks: `ctkc_host_lookup`, asked first for every import, and `ctkc_host_exit`, called by `proc_exit` before `_exit`. `ctkc-wasi` itself is unchanged and does not link SDL, and the host's guarantees (pointer checks, `openat2` beneath the run directory) hold for Doom too. The exit hook exists because the first statistics output used `atexit` and printed nothing: the host ends the process with `_exit`. Tests run with SDL's dummy driver, play a timedemo to its end, and replay a key script in which the player moves, turns and fires.

### 9.4 The PicoCalc firmware

The board runs the RV32 backend's images on apps/wasm's firmware (`wasmrt.c`), which had stdio only. Doom's 28.8 MB WAD cannot sit in PSRAM next to Doom's own memory, so it stays on the SD card and Doom reads lumps on demand. Rather than a second firmware, the existing one gained a build option, `-D P4_DOOM=1`, which adds one component (`apps/c/realworld/doom/p4/ctkdoom`) with gb-riscv32's LCD, keyboard and SD drivers and the `ctk_dg` module. The runtime itself gained what any WASI command could use: file calls confined to a directory (`path_open`, `fd_seek`, `fd_close`, the rename and unlink calls, with absolute paths and `..` refused), host modules, and loading an image from the card. The upload command writes each block to the card as it arrives instead of collecting the file in PSRAM, which holds at most 16 MB for gb-riscv32's version. At 4 Mbaud the WAD took 257.7 s once.

The first timedemo on the board printed `timed 2664 gametics in 5507 realtics (16.931179 fps)`, the same 2664 tics as every other engine.

## 10. From 16.9 to 53.9 fps on the PicoCalc

### 10.1 What the user saw, and where the time went

The user played the first build and reported it "slow or something", "i think choppy but it's kind of hard to tell without a reference", then read 18 fps on an on-screen counter added for the purpose: "i feel a doom engine should run faster than that on a 360 mhz CPU lol". The firmware was instrumented to split `draw_frame` into the colour conversion and the wait for the SPI transfer, and to print the CPU's clock (360 MHz, confirmed). Board session 1 gave:

| configuration (ctk-c, no optimizer, XRGB8888 frames) | fps | ms/frame | in draw_frame | of it: convert / SPI wait | the rest ("game") |
|---|--:|--:|--:|--:|--:|
| panel off | 24.10 | 41.5 | 0 | — | 41.5 |
| panel on, 60 MHz, synchronous | 16.86 | 59.3 | 18.28 | 3.77 / 14.26 | 41.0 |

The panel cost 18.3 ms a frame, close to the 17.4 ms estimated from the SPI clock. But the rest of the frame, 41 ms, was more than twice that, so the frame rate was mostly the module's own code.

![The board's milliseconds per frame per configuration, split into game work and time inside draw_frame: XRGB sync 16.9 fps (41.0 + 18.3 ms), 8-bit async 52.1 fps, PR head 53.9 fps (16.2 + 2.4 ms), gcc panel off 104.6 fps (9.6 ms)](_assets/ctk-doom-p4-frame-time.png)

### 10.2 The conversion inside the module

In the first build, the module handed the host XRGB8888 frames, which is doomgeneric's default. Doom renders 8-bit palette indices, so doomgeneric's `I_FinishUpdate` converts each of the 64,000 pixels every frame, in `cmap_to_fb` (`i_video.c`, GPL-2.0; an excerpt of the path taken):

```c
for (i = 0; i < in_pixels; i++)
{
    c = colors[*in];  // R:8 G:8 B:8
    if (s_Fb.bits_per_pixel == 16) { /* RGB565 path */ }
    else if (s_Fb.bits_per_pixel == 32)
    {
        pix = (c.r << s_Fb.red.offset) |
              (c.g << s_Fb.green.offset) |
              (c.b << s_Fb.blue.offset);
        for (k = 0; k < fb_scaling; k++) {
            *(uint32_t *)out = pix;
            out += 4;
        }
    }
    ...
}
```

`colors` is an array of `struct color { uint32_t b:8, g:8, r:8, a:8; }`, so each pixel also extracts three bit-fields. Board session 2 isolated the cost by building the same program with doomgeneric's `CMAP256` option, under which `I_FinishUpdate` copies the 8-bit frame and keeps the palette: with the panel off, the rest of the frame fell from 41.5 ms to 15.71 ms. About 26 ms a frame, roughly 145 cycles per pixel at 360 MHz, had been this loop and the 256 KB it writes to PSRAM.

The diary's explanation is that the loop reads `s_Fb`'s fields and the `colors[]` bit-fields for every pixel, with no optimizer to hoist them; session 1 ran ctk-c before phase 4a's optimizer. The C source shows why an optimizer would not have removed all of it either. The loop stores through `uint32_t *`, and C's aliasing rules allow a `uint32_t` store to modify any `uint32_t` object and any `int` (the signed counterpart of `unsigned int`, which `uint32_t` is on wasm32). `s_Fb.bits_per_pixel`, the three `offset` fields and `fb_scaling` are exactly such objects, and `out` is a function parameter, so unless the compiler can prove that `out` never points into `s_Fb`, it must reload all five after every store. The XRGB path was never measured on the board with the optimizer, so how much of the 26 ms the optimizer alone would have recovered is not known; the 8-bit path made the question moot.

The point CTK-019 draws is that this cost was invisible natively, where x86 converts 64,000 pixels in well under a millisecond, and dominant on the board, where a host interface that moves less data mattered more than the compiler. With `CMAP256`, the module passes palette indices and a `set_palette` call when the palette changes. The firmware converts once, through a 256-entry RGB565 table with the bytes pre-swapped for the panel, one 16-bit store per pixel, straight into the SPI's DMA bounce buffers: 1.49 ms a frame. The SDL and browser hosts use a 256-entry table too. No Doom file changed, and the headless oracle still builds without `CMAP256`.

### 10.3 The asynchronous push

With 8-bit frames and a synchronous panel the board ran at 29.8 fps: 15.8 ms of game and 17.7 ms in `draw_frame`, almost all of it waiting for the SPI. The ESP32-P4 has two cores and Doom uses one. The asynchronous mode keeps three RGB565 frame buffers in PSRAM and a task on core 0 that pushes the newest finished frame to the panel; `draw_frame` converts into a free buffer and returns. A frame that a newer one replaces before it is pushed is counted as dropped.

| configuration (freedoom2 DEMO1, 2664 tics) | fps | ms/frame | draw ms | game ms |
|---|--:|--:|--:|--:|
| ctk-c, no optimizer, 8-bit, panel off | 63.65 | 15.71 | 0 | 15.71 |
| ctk-c, no optimizer, 8-bit, sync 60 MHz | 29.82 | 33.54 | 17.74 | 15.80 |
| ctk-c, no optimizer, 8-bit, async 60 MHz | 52.12 | 19.19 | 2.37 | 16.82 |
| ctk-c, optimizer, 8-bit, panel off | 65.80 | 15.20 | 0 | 15.20 |
| ctk-c, optimizer, 8-bit, async 60 MHz | 53.40 | 18.73 | 2.38 | 16.35 |
| ctk-c, optimizer, 8-bit, sync 80 MHz | 34.86 | 28.69 | 13.44 | 15.25 |
| ctk-c, optimizer, 8-bit, async 80 MHz | 53.90 | 18.55 | 2.31 | 16.24 |
| **PR head (wasi-libc), async 60 MHz** | **53.90** | **18.55** | **2.39** | **16.17** |
| PR head (wasi-libc), panel off | 66.60 | 15.02 | 0 | 15.02 |
| gcc -O2 in the firmware, sync 60 MHz | 36.56 | 27.35 | 17.72 | 9.63 |
| gcc -O2 in the firmware, panel off | 104.65 | 9.56 | 0 | 9.56 |

Asynchronously, `draw_frame` costs 2.3-2.4 ms (the conversion into PSRAM), and the game slows by about 1 ms because the other core's push competes for PSRAM. At 60 MHz one push takes 17.8 ms, and the panel showed 2525 of the 2703 frames in the PR head's run (178 were replaced before they were pushed); at 80 MHz a push takes 13.5 ms and the panel showed 2688 of 2703. gcc with the synchronous panel (36.6 fps) is slower than ctk-c with the asynchronous one. 80 MHz stays a measured option rather than the default, because gb-riscv32 recorded an unconfirmed report of ghosting at that clock on this panel.

In play, Doom runs catch-up tics to stay at 35 a second, so a slow frame rate shows as choppiness rather than slow motion, which is what the user described. On the PR head the counter read `dg: FPS 52.3 TIC/S 34.6 … MS/FR DRAW 2.4 REST 16.7` steadily in MAP01.

Two mistakes of the agent's own are recorded in session 1. A zsh loop over `"" "--lcd-hz 80000000" …` passed each option string as one argument, because zsh does not split an unquoted `$args`, so the "80 MHz" run ran at 60 MHz again; and the agent rebuilt the image's import list while a board command was still reading it, which failed with `the module has 22 imports, 23 given`. Session 2 used bash arrays and froze the images before starting.

## 11. ctk-c against gcc and clang

![Left: Doom's timedemo on uu, whole process: gcc 840 ms, clang 877, clang wasm32 through our backend 1050, ctk-c 1052 (1.20× clang), ctk-c before phase 4a 1686 (1.90×). Right: game ms per frame on the board, panel off: gcc 9.56, ctk-c 15.71 without the optimizer, 15.20 with it, 15.02 with wasi-libc](_assets/ctk-doom-vs-gcc-clang.png)

On x86-64, Doom's timedemo (the whole process: start-up, WAD, 2702 frames) takes ctk-c 1052 ms, clang 877 ms and gcc 840 ms: 1.20× clang. CTK-019's first measurement, before phase 4a's optimizer and on the old library, was 1686 ms, 1.90× clang in that run. The more telling comparison is the third column: clang's own wasm32 build, run through the same backend, takes 1050 ms. ctk-c's front end and mid optimizer now produce Doom code that the backend runs as fast as clang's; the remaining 20 % to native clang is the Wasm-shaped backend's.

On the board the gap is larger. With the panel off, ctk-c's game work is 15.02 ms a frame on the PR head against gcc's 9.56 ms, 1.57×; it was 1.59× on the old library and 1.64× before the optimizer, which gained 3 % here (15.71 → 15.20 ms). The gcc build is ESP-IDF's gcc 14.2 at -O2, compiled from the same manifest's sources into the firmware itself as a second component and driven by the same `ctk_dg` palette, present and key functions. It is native RV32 code without the bounds checks and memory window of the Wasm model, so the comparison measures the whole pipeline (front end, mid, the RV32 backend and the sandbox), not ctk-c's front end alone. Fitting it into the firmware needed its BSS moved to PSRAM with a linker fragment of its own; the obvious sdkconfig option has a different name in ESP-IDF 5.4.

wasi-libc costs Doom nothing measurable on the board: 15.02 ms of game against 15.20 on the old library, within run-to-run variation. The next step the diary names is to profile the RV32 code of the renderer's inner loops, `R_DrawColumn` and `R_DrawSpan`, against gcc's.

## 12. The integration: Doom onto wasi-libc

CTK-018 and CTK-019 were built on separate branches from phase 4a's b6ffacb. After PR #16 merged, an integration agent merged both onto main 0e7a9fa, together with the docs branch. Most conflicts were mechanical. One was not: CTK-019 had moved the TypeScript WASI host out of `wasi.ts` into `wasi-host.ts`, while CTK-018 had changed that host inside `wasi.ts`. Resolving the conflict hunks would have lost CTK-018's edits, so the agent took CTK-019's files and replayed CTK-018's diff of `wasi.ts` onto `wasi-host.ts` with the path rewritten (`git apply --3way`: applied cleanly).

Doom then failed to link on both sides for one name: `undefined reference to 'system'` from ctk-c and `rust-lld: … undefined symbol: system` from the reference. doomgeneric's `i_system.c` asks the shell whether zenity is installed before showing an error box. `realworld/wasi/missing.c` already defined `system` for Lua, so Doom's program now compiles that file too, recorded in its manifest. With that, all eight demos printed gcc's digests natively and on V8, and Doom's rung received the gate minimums it had never had: CTK-019's suites had run with an empty expectation, so their counts had been reported but not gated.

Doom's wasi-libc image imports two WASI functions the firmware lacked, `fd_fdstat_get` and `fd_fdstat_set_flags` (musl's stdio and `fcntl`). The firmware now keeps each descriptor's mode itself (read, write, append, nonblock) and implements append as a seek to the end, because ESP-IDF's FAT layer does not reliably support `fcntl(F_GETFL/F_SETFL)`. The first board session after flashing stopped at once: the SD card did not initialize (`sdmmc_init_ocr: send_op_cond (1) returned 0x107`) and `kbd: the keyboard controller does not answer` repeated. Following the board rules, the agent released the lease and asked for a power cycle. After the user power-cycled the PicoCalc, the second session ran the timedemo at 53.90 fps and played MAP01 at 35 tics a second.

The first Csmith campaign of the integration shared its uu copy with the timing script, which rewrites that copy with `rsync --delete` while Csmith spawns a node process per program. The agent stopped the campaign at 375 of 400 before its results could be trusted and restarted it with its own copy: 400 generated, 64 discarded, 336 agreed, 0 differed.

## 13. The npm package ships the library

CTK-018 left one question for the user: should ctk-c's npm package ship the built library, or build it on first use? The coordinator asked the user "what do you recommend?", recommended shipping it, built from the pinned source when the package is built, and the user answered "ok". The integration implemented it:

- `libc/pack.ts`, apps/c's `prepack`, copies into `libc/dist/` exactly the files of the release the library is made from: the licences, what the sysroot reads, every member's source, and every file a member's preprocessing reads. The first version copied whole include directories, 3,068,375 bytes in 1257 files including headers the sysroot removes; the precise list is 2,668,284 bytes in 1168 files.
- It builds the index in fresh processes from the full extraction and from the copy, requires the two `index.json` files to be equal, and then compiles a hello world with an empty `$CTK_THIRD_PARTY`, requiring that nothing was written there. The comparison matters because `__has_include` and include probing test for files, so a subset of the release could in principle change what a member compiles to.
- ctk-c looks for the library in `$CTK_WASI_LIBC_DIR`, then `libc/dist/`, then `$CTK_THIRD_PARTY`.

`npm pack --dry-run` reports 1423 files, 1.05 MB packed and 3.89 MB unpacked, of which the library is 3.18 MB. apps/c stays `"private": true`. Publishing has a separate obstacle that is not the library's: a published package would run TypeScript from `node_modules`, which node's type stripping refuses, so it needs a compiled `dist/` first.

## 14. What failed, and how each was found

| Failure | Found by | Fix |
|---|---|---|
| `bits/float.h` for binary128 compiled into musl's long double code | hello world trapping in `%.3f` | the system directory's header first (section 3.4) |
| folded NaNs negative on x86 hosts | `pow(1, -nan) = 1` in a test program's output | C's sign for folded NaNs |
| stale frame objects after `alloca` in mid's facts | `UBError … poison` in `builtins.c` on the interpreter | prune objects when the stack pointer is lowered (bc4a62c) |
| VLA stack not given back on `goto`; VLA members laid out as flexible arrays | GCC torture in the first affected gate (13 traps against 6) | declaration-level save and restore; refusal as clang (fdb346f) |
| seven host behaviours unlike wasmtime's | wasi-libc's test list, 112 of 120 | rights, flags, `EILSEQ`, `ENOTSUP`, links beneath (b1f6acd) |
| uu's CMake too old for wasi-libc | every native real-world suite in the first affected gate | a pinned CMake 3.28.3 (8b15cde) |
| Lua: `setlocale` succeeds, `fopen("")` opens `.` | Lua's suite, `literals.lua:298`, `attrib.lua:33` | port wrappers in the manifest |
| Doom's reference differs from itself | four runs, four digests | clear the video buffer; the probe's excluded frames |
| `G_CheckDemoStatus` called through the wrong type | `indirect call type mismatch` on every Wasm engine | exit functions registered after Doom's |
| the gate's self-test counted seven real-world projects | the full gate on the Doom branch: `41 !== 37` | count the projects from the suite table |
| a Csmith campaign sharing a directory with `rsync --delete` | noticed by the agent at 375/400 | a separate copy |

## Open questions

- **Emulation libraries on by default?** wasi-sdk's default is off; ctk-c links them because it has no `-l` option. A program that uses none of their names links the same members, so the cost is in what the headers allow rather than in size.
- **"User beats library".** ctk-c keeps a program's definition where wasm-ld would report a duplicate. Is that leniency worth keeping now that the library is a real one?
- **nettle-sha256's +11 %.** The `memcpy` small-copy hypothesis has not been profiled. If it holds, the fix is in how ctk-c lowers musl's C loop, since the loop is wasi-libc's code.
- **Should ctk-c define `__GNUC__`?** musl's headers branch on it in a dozen places, and the overlay's `tgmath.h` defines it locally. The question reaches beyond this PR to the whole corpus.
- **The panel's clock.** 80 MHz shows all but 15 of 2703 frames against 178 dropped at 60 MHz, but the reported ghosting has not been checked by eye.

## Near-term next steps

- **Profile Doom's RV32 code on the board** against gcc's, starting with `R_DrawColumn` and `R_DrawSpan` (15.0 against 9.6 ms of game per frame).
- **Phase 4b, the backends**, as One IR Under C listed it; Doom's 1.20× clang natively is now the backend's gap.
- **A function-pointer-cast option** like Emscripten's `EMULATE_FUNCTION_POINTER_CASTS` would make Doom's exit functions unnecessary.
- **Build time:** members kept lowered or optimized rather than as front ends, if a hello world's 0.6 s matters.
- **Sound and the mouse** for Doom (optional); a page loop in the browser that does not depend on `requestAnimationFrame`'s rate.
- **CPython**, rung 14 of the ladder, which CTK-018's design doc names as the reason a real C library was needed.

## Key points

- A complete C library is a front-end test in itself: musl's 884 members needed complex types, VLAs, weak aliases, constructors, `#include_next`, two `asm` forms and a dozen builtins, each closed in ctk-c with wasi-libc's files untouched.
- Taking the source list and the test list from the release's own CMake evaluation, and the symbol list from its own check file, made "all of it" and "it works" questions with exact answers.
- Archive semantics let a hello world take 44 of 879 members while the whole program, library included, still goes through one optimizer; the price is build time, 0.6 s for a hello world compiled again.
- New front-end features turned refusals into wrong answers until the gate's torture suite found them; a pass count that rises can hide a regression.
- An exact frame oracle for Doom is possible once the frames drawn from undefined memory are listed mechanically, from where Doom reads, rather than from which builds happened to differ.
- On the PicoCalc the largest gain was not the compiler's: moving the colour conversion out of the module and the panel push onto the other core took Doom from 16.9 to 53.9 fps, while the optimizer gained 3 % of game time.

## Inconsistencies in the sources

- **The release's symbol count.** The PR body and CTK-018's diary Step 1 say `defined-symbols.txt` has 1398 symbols. The file has 1399 names; `wc -l` prints 1398 because its last line has no newline. Diary Step 5's figures (1389 defined plus 10 long-double-only) add up to 1399, which this report uses.
- **The WAD's size.** The PR body and CTK-019's diary Step 7 say 28.6 MB. `freedoom2.wad` is 28,787,748 bytes (the upload's own `"bytes":28787748`), 28.8 MB, as CTK-019's Step 1 and design doc say.
- **ctk-c's game time on the board.** The range "15.2-16.2 ms against 9.6" in the brief mixes the old library's panel-off run (15.20) with wasi-libc's asynchronous run (16.17). On the PR head the range is 15.02 to 16.17 ms; on the old library 15.20 to 16.35 ms.
- **The old library's size.** CTK-018's design doc §1 says "about 5,400 lines"; the deletion (80d832a) removed 58 files and 6569 lines.
- **Frames shown at 60 MHz.** CTK-019's Step 11 says the panel at 60 MHz "shows about 47" of the 53 frames a second. Its own record (2526 of 2703 pushed in the 53.40 fps run) gives about 50 a second, and the counter in play on the PR head read 51-53 shown a second. This report gives the pushed counts.
- **cubic's gain.** CTK-018's Step 11 gives −68 % and the PR −48.8 %; the baselines differ (b6ffacb against 0e7a9fa, whose cubic had already fallen from 159 to 98.2 ms). Both are correct for their baselines.

## Project files

- Tickets, on `ctk-018/libc-doom` (and on `ctk-docs/coordinator`): `ttmp/2026/12/06/CTK-018--ctk-c-compiles-wasi-libc-musl-a-real-c-library-for-every-target-replacing-ctk-c-s-hand-written-libc/` (design doc, diaries `log/01-diary-wasi-libc.md` and `log/02-diary-libc-doom-integration.md`, records in `various/`) and `ttmp/2026/12/06/CTK-019--doom-on-ctk-c-doomgeneric-and-freedoom-timedemo-frame-hashes-as-the-oracle-then-playable-in-the-browser-natively-and-on-the-picocalc/` (design doc, `log/01-diary-doom.md`, `various/oracle.tsv`, `various/p4-measure.log`, `scripts/02-overread-probe.c`).
- The library: `apps/c/src/archive.ts`, `apps/c/libc/{library,members,sysroot,fetch,reference,pack,test}.ts`, `apps/c/libc/members.json`, `apps/c/libc/overlay/`; front end `apps/c/src/{sema,lower,pp,resolve,link}.ts`; tests `apps/c/test/{gnu-c,archive,wasi-libc}.test.ts`.
- The hosts: `apps/c/src/wasi-host.ts`, `apps/c/native/wasi-host.c`, `apps/wasm/p4/firmware/main/wasmrt.c`; mid's fix `packages/mid/src/facts.ts`.
- Doom: `apps/c/realworld/doom/` (`manifest.json`, `doomgeneric_ctk_headless.c`, `doomgeneric_ctk.c`, `undefined/`, `web/`, `native/ctk_dg_sdl.c`, `p4/ctkdoom/doom_p4.c`, `p4/gccdoom/`, `p4.ts`, `play.ts`), `apps/c/realworld/wasi/missing.c`.
- The gate: `tools/gate/suites.ts`; the PR body `tools/gate/out/pr17-body.md` in the worktree `compiler-toolkit-wt/libc-doom`.
- Figures: `_assets/ctk-doom-*.png` and `_assets/ctk-libc-*.png`, made by `ttmp/2026/12/06/CTK-018--…/scripts/14-vault-report-pr17-figures.py` (on `ctk-docs/coordinator`) from the records above.
