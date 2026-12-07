---
title: "Wasm on AArch64: a third backend on an NVIDIA GB10 — both spec suites passing, NEON for all 236 SIMD instructions, displacements hoisted out of loops, and 1.15 times clang against wazero's 2.10"
aliases:
  - CTK-012
  - apps/wasm AArch64 backend
  - Wasm on the GB10
  - compiler-toolkit PR 12
tags: [project, compilers, webassembly, aarch64, arm64, neon, simd, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-012/arm64
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-012]
pull_request: https://github.com/go-go-golems/compiler-toolkit/pull/12
code_revisions: [0f5bacb, 93acc38, 7240ab4, 7209250, ae3a728, 9d90725]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm SIMD and a Loop Vectorizer - 236 Instructions on Three Backends, 52,811 Spec Assertions, PIE Measured and Declined, and 1.150 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
---

# Wasm on AArch64: a third backend on an NVIDIA GB10

`apps/wasm` is a WebAssembly compiler built on `@go-go-golems/compiler-toolkit`. The earlier reports follow it from benchmarks and baselines ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|phase 0]]) through a front end whose IR executes ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|phase 1]]), an x86-64 backend ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive|phase 2]]), an optimizer ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|phase 3]]) and a 32-bit RISC-V backend for the ESP32-P4 microcontroller ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|phases 4]] to [[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive|6]]). This report covers ticket CTK-012, the third native target: 64-bit ARM (AArch64) on Linux, written by one agent under a coordinating agent in one day, run and measured on an NVIDIA GB10, a machine on the local network named `bling`, and merged as pull request #12.

The results lead. On one Cortex-X925 core of the GB10, the thirteen benchmarks compiled by the new backend take **1.15 times the time of clang `-O2`** (geometric mean over the benchmarks; 1.150 to three digits), **0.956 times the time of clang without auto-vectorization**, the fair native reference for scalar WebAssembly, and **0.547 times the time of wazero's arm64 compiler**, which is at 2.10 times clang. The build that checks every memory access explicitly runs at 1.17 times clang. The backend passes what the x86-64 backend passes: both versions of the official spec suite, 18,830 commands of WebAssembly 1.0 and 52,811 of 2.0 with the SIMD proposal, with zero failures in both builds; `npm test` with every native test running AArch64 code; every benchmark checksum against clang's. The 128-bit SIMD proposal maps onto NEON, ARM's vector extension, with a rule for each of its 236 instructions. The measurement was also unusually clean: two runs of the same code agree to a median of 0.02 % per cell.

The sections run as follows. Section 1 gives the results in full: speed, coverage, and the three backends side by side. Section 2 describes the machine and the protocol. Section 3 follows one small function through the backend and compares it with the x86-64 listing from phase 2. Sections 4 to 9 take the backend apart: its structure, its calling convention and frames, instruction selection, immediates and addressing (the one part that needed new ideas rather than translation), bounds checks, and SIMD. Section 10 reports the tests and everything that failed along the way, including the bug the automated PR review found. Section 11 explains the measurements benchmark by benchmark, section 12 what changed after the timing when the branch was merged with main, and section 13 compares the design decisions of the three backends.

> [!summary]
> - **1.15 times clang `-O2`, 0.96 times clang without vectorization, 0.55 times wazero.** Measured on one pinned Cortex-X925 core, median of 9 calls, smallest of 2 runs per cell, every checksum equal to clang's. The first measurement of the same backend was 1.27; the difference is section 7's addressing work.
> - **Coverage equal to x86-64's.** Spec v1 18,830 and v2 52,811 passed, 0 failed, with and without explicit bounds checks; `npm test` 264 of 264 natively on AArch64 at the merged commit; 3,370 modules from ctk-c, the toolkit's C compiler, compile and assemble in both builds. After the merge, the benchmark runner's check on the GB10 passes 130 of 130 cells, including ctk-c's builds of the benchmarks.
> - **The new idea is about constants, not instructions.** AArch64 instructions are 32 bits wide, so no load can carry a 32-bit displacement and no ALU instruction an arbitrary 32-bit constant. The backend puts large displacements into registers (`kbase`), shares addresses between accesses, and hoists both out of call-free loops under a register-pressure budget. jacobi2d's stencil went from 24 and 28 instructions per point to 12.
> - **NEON fits WebAssembly's SIMD better than SSE does.** min and max with WebAssembly's NaN rules, saturating truncation, swizzle and `q15mulr` are single instructions on NEON and sequences of 3 to 9 on x86-64. The NEON table is 530 lines against x86-64's 739.

**A note on the name.** The earlier reports number phases of CTK-006's plan (phases 0 to 3) and of CTK-007's RV32 work (phases 4 to 6). CTK-012 is a separate ticket with its own phases, A1 to A5, and nothing in it calls itself phase 7. This report therefore uses the title "Wasm on AArch64" and refers to the ticket's own phase names.

## 1. Results first

### 1.1 Speed

![Per-benchmark time relative to clang -O2 for our AArch64 backend, clang without vectorization and wazero](_assets/ctk-a64-ratios-vs-clang.png)

The table gives every cell of the final measurement. Each time is the median of nine calls of `bench_run(n)` after one warm-up call, in a fresh process per engine and benchmark, pinned to CPU 7 of the GB10 (a Cortex-X925 at 3.9 GHz). Two runs of the same code were combined by taking the smallest median per cell, because a slower median can only mean interference, never faster code. All columns except the first are times relative to native clang 18.1.3 `-O2`; lower is faster.

| benchmark | n | clang ms | clang, no vectorization | gcc -O2 | wazero | wazero, SIMD modules | **ours** | ours, checked | ours, SIMD modules |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| fib | 1,000 | 350 | 1.04 | 0.71 | 2.09 | 2.09 | **0.91** | 0.93 | 0.91 |
| sieve | 32 | 324 | 1.41 | 1.41 | 1.95 | 1.58 | **1.29** | 1.31 | 1.08 |
| matmul | 140 | 218 | 3.02 | 1.42 | 7.25 | 4.05 | **2.18** | 2.19 | 1.09 |
| nbody | 11,000,000 | 322 | 1.18 | 1.05 | 1.91 | 1.47 | **1.29** | 1.30 | 1.11 |
| mandelbrot | 96 | 327 | 1.00 | 0.98 | 1.24 | 1.24 | **0.99** | 0.99 | 0.99 |
| fannkuch | 30 | 289 | 1.01 | 0.98 | 1.44 | 1.45 | **0.97** | 1.00 | 1.03 |
| sha256 | 7,500 | 349 | 1.00 | 1.74 | 1.64 | 1.76 | **1.22** | 1.22 | 1.28 |
| chacha20 | 22,000 | 383 | 1.00 | 1.12 | 1.43 | 3.68 | **1.04** | 1.05 | 3.03 |
| crc32 | 17,000 | 501 | 1.00 | 1.00 | 1.46 | 1.46 | **1.00** | 1.00 | 1.00 |
| quicksort | 34 | 304 | 1.01 | 1.03 | 1.71 | 1.73 | **1.03** | 1.06 | 1.04 |
| xorshift64 | 200,000,000 | 154 | 1.00 | 1.00 | 2.16 | 2.17 | **1.00** | 1.00 | 1.00 |
| jacobi2d | 2,250 | 250 | 2.09 | 0.98 | 8.49 | 4.29 | **1.75** | 1.75 | 1.40 |
| binary_trees | 10 | 407 | 1.00 | 0.38 | 1.44 | 1.44 | **0.85** | 0.91 | 0.85 |
| **geometric mean** | | | **1.20** | **1.00** | **2.10** | **1.99** | **1.15** | **1.17** | **1.15** |

The numbers that matter, and what they mean:

- **Against clang `-O2`, ours is 1.150.** Eight of the thirteen benchmarks are within 4 % of clang or faster. The other five are matmul (2.18), jacobi2d (1.75), sieve and nbody (1.29 each) and sha256 (1.22), and section 11 explains each.
- **Against clang without vectorization, ours is 0.956.** The benchmark modules were compiled to WebAssembly without SIMD, so no WebAssembly engine can use vector instructions on them, while clang vectorizes matmul and jacobi2d natively. Against scalar clang, which is the same comparison phase 2 called fairer, our code is faster on average. On x86-64 the same ratio is 1.02 (section 1.3).
- **Against wazero, ours is 0.547**, and faster on every benchmark. wazero is the pure-Go WebAssembly runtime that phase 0 chose as the competitor; this is its arm64 compiler, v1.9.0.
- **The checked build costs 1.5 %** (1.167 against 1.150). Section 8 explains why it is so cheap here.
- **On the modules compiled with `-msimd128`**, ours runs at 1.15 times clang and 0.58 times wazero on the same modules. matmul falls from 2.18 to 1.09 and jacobi2d from 1.75 to 1.40; chacha20's SIMD module is about three times clang in both engines, for a reason in LLVM's code (section 11.5).
- **gcc `-O2` averages 1.00 but is not a second clang.** It is 0.38 on binary_trees and 1.74 on sha256. It is a second native reference, not a better one.

![Geometric means of every build on the GB10](_assets/ctk-a64-geomeans.png)

### 1.2 Coverage

Speed claims are only worth what the correctness evidence behind them is worth. The AArch64 backend was checked by the same suites as x86-64, run on the GB10 itself through one command, `scripts/05-suite.sh`.

| check | what runs | result |
|---|---|---|
| spec suite v1 (WebAssembly 1.0) | every command, compiled to AArch64, plain and `--checked` | 18,830 passed, 0 failed (430 skipped, 1 refused with another message) |
| spec suite v2 (2.0, with SIMD) | the same | 52,811 passed, 0 failed (1,112 skipped, 2 refused with another message) |
| `npm test -w apps/wasm` | all unit tests; every native test runs AArch64 code on the GB10 | 247/247 after A4, 248/248 after the corpus fix, 263/263 after merging main, 264/264 at the review fix, in both test modes |
| benchmark checksums | 13 benchmarks and their SIMD modules, both builds, against clang and gcc | all equal |
| ctk-c's corpus | 3,370 modules from ctk-c's corpus (its compiled GCC torture and c-testsuite programs, in the script's description), compiled to AArch64 in both builds and assembled with `aarch64-linux-gnu-as` | 3,370 ok, 0 throw in each build (after a crash it found was fixed) |
| x86-64 and RV32 unaffected | on `uu`, the repository's gate machine, at 27c1701: npm test, spec v1/v2 on five engines, c-testsuite, GCC torture | 0 failures; c-testsuite 216 / 217 / 217, torture 1,455 on three engines |

The skipped commands belong to modules written in the text format, which the front end does not parse; the three refusals with another message are the ones x86-64 has as well (`elem:353`, `bulk:221`, `select:324`), where a trap or a validation error carries a different message text. Before the NEON lowering existed, the scalar backend already passed v2's 28,159 non-SIMD commands; the 24,652 SIMD commands in 56 scripts were reported as unsupported until phase A4.

What has *not* run on AArch64 is as important. ctk-c's corpus was compiled and assembled, which catches every emitter error and every crash in the backend, but its programs were not executed there: running them needs ctk-c's harness and C-library host on the GB10, and the ticket's stretch phase A5 left that open. GCC torture and c-testsuite therefore pass on x86-64 and RV32 but are not yet *run* on AArch64.

One part of ctk-c's output does run on AArch64. After the merge, CTK-016 replaced the benchmark scripts with one runner, `tools/bench`, whose `check` command runs every build of every kernel once and compares checksums. On an AArch64 machine its host engine measures the host target, so on the GB10 it runs our AArch64 backend. Its builds include `ctkc` and `ctkc-checked`: the thirteen kernels compiled by ctk-c to WebAssembly, then by our backend to AArch64. CTK-016's diary records `check: 130 of 130 cells equal clang's results (13 workloads × 10 builds)` on the GB10, and CTK-015 repeated it on the final tree of PR #14, together with spec v1 and v2 at zero failures and npm test 257 of 257. So the C compiler's code runs correctly on this backend for the kernels, though not yet for the torture suite.

### 1.3 Three backends side by side

The numbers of the three backends come from three machines, three native compilers and three protocols, so the table compares the *shape* of each result rather than declaring a winner.

| | x86-64 (phases 2–3) | **AArch64 (CTK-012)** | RV32 (phases 4–6) |
|---|---|---|---|
| machine | Intel i7-1165G7, shared | NVIDIA GB10, one Cortex-X925 at 3.9 GHz, pinned | ESP32-P4 at 360 MHz, PicoCalc board |
| native reference | clang `-O2` | clang 18.1.3 `-O2`, `-ffp-contract=off` | gcc `-O2` from ESP-IDF 5.4.2 |
| ours / native | 1.13 | **1.15** | 0.993 |
| ours / scalar native | 1.02 | **0.96** | — |
| checked build / native | 1.18 | **1.17** | every access is checked |
| competitor / native | wazero 2.18 | wazero **2.10** | WAMR AOT 1.60 (phase 4) |
| ours / competitor | 0.52 | **0.55** | 0.62 (phase 6) |
| run-to-run noise | about ±10–15 % per row | median 0.02 %, worst 7 % | below 0.1 % |
| bounds | 8 GiB guard region | the same runtime | explicit, pinned registers |

The x86-64 numbers are CTK-006's two-run combination (its coordinator diary, Step 9), which the phase 3 report's addendum gives as the better figure than its title's 1.11; the RV32 numbers are phase 6's board table. Two things stand out. On AArch64, as on RV32 after phase 6, our code is faster than scalar native code on average, where on x86-64 it is at 1.02. And clang's vectorizer is worth more on the GB10 than on the i7: native-novec is 1.20 times vectorized clang here against 1.11 there, so the distance between ours and vectorized clang is mostly the distance between scalar and vector code, which the SIMD modules close (section 11.2).

## 2. The machine and the method

### 2.1 The GB10

The coordinator probed the machine before any code existed. It runs Linux 7.0.0-1019-nvidia on an NVIDIA GB10 with twenty cores of two kinds: ten Cortex-X925 at 3.9 GHz (logical CPUs 5–9 and 15–19) and ten Cortex-A725 at 2.8 GHz (CPUs 0–4 and 10–14). The agent's diary calls the X925 "very wide"; the A725 is the smaller design, at a lower clock. `/proc/cpuinfo` lists `asimd`, `sve2`, `i8mm`, `bf16` and LSE atomics but not `cssc`, the extension that adds a scalar population count, so `i32.popcnt` has to go through NEON's byte-wise `cnt` (section 6). The machine had node v26.8.1, gcc 13.3.0, clang 18.1.3 and Go 1.26.6 (at `~/.local/go`, not at the path the brief named), and no wazero, which the agent fetched as a Go module.

The GB10 is shared: the same machine runs compiler-workbench's CUDA checks, whose timed GPU runs hold a lock file `~/irwb-cuda/.gpu.lock`. Everything CTK-012 did there lives under `~/ctk-arm64/`, and the division of cores follows from the two core types. Builds and tests run on the A725 cores 0–3, which keeps them off the core that is timed; timing runs on CPU 7, an X925, alone.

### 2.2 The workflow between two machines

The agent wrote code on the x86-64 workstation and ran it on the GB10 through seven ticket scripts. The development loop is one command, `scripts/05-suite.sh`, which syncs the worktree, runs every correctness check there and prints a line per step.

```mermaid
flowchart LR
  subgraph local["x86-64 workstation"]
    wt["worktree ctk-012/arm64"]
    as["aarch64-linux-gnu-as:<br/>every spec module assembled<br/>(test/a64.test.ts)"]
    wasm["bench .wasm built once<br/>(LLD 20.1.5)"]
  end
  subgraph bling["GB10 (bling)"]
    ct["~/ctk-arm64/ct<br/>own npm ci, Go module cache"]
    a725["CPUs 0-3 (A725):<br/>npm test, spec v1/v2 plain and checked,<br/>bench build, checksums"]
    x925["CPU 7 (X925):<br/>timed runs under flock,<br/>load below 1.5, GPU lock free"]
  end
  wt -- "01-bling.sh: rsync (no node_modules, .git, ttmp)" --> ct
  wasm -- "copied, so every engine runs the same bytes" --> ct
  ct --> a725
  ct --> x925
  x925 -- "results/*.json, *.state.txt" --> wt
  style x925 fill:#eef
  style a725 fill:#efe
```

Two decisions in this picture deserve their reasons. The benchmark `.wasm` files are built on the x86-64 machine and copied, because the GB10's linker (rust-lld 23.1.5) links different bytes from the same object files than the workstation's (LLD 20.1.5), for all 26 modules. Copying keeps every engine on the GB10 on the exact bytes the x86-64 results were measured on. And the x86-64 machine assembles every spec module's AArch64 text with a cross assembler inside `npm test`, so an emitter error (an immediate out of range, a malformed operand) fails on the workstation before anything reaches the GB10.

### 2.3 The timing protocol

`scripts/04-bench-timed.sh` is the whole protocol, and each line is there for a reason.

```bash
exec 9>"$HOME/ctk-arm64/.timing.lock"
flock 9
until awk '{exit !($1 < 1.5)}' /proc/loadavg && { [ ! -e "$HOME/irwb-cuda/.gpu.lock" ] || flock -n "$HOME/irwb-cuda/.gpu.lock" true; }; do
  echo "waiting: $(state)"; sleep 30
done
echo "before: $(state)" | tee "${out%.json}.state.txt"
engines=native,native-novec,wazero-compiler
[ -n "${SIMD:-}" ] && { engines=$engines,wazero-compiler+simd; simd=(--simd); }
taskset -c 7 node bench/run.ts --no-build --engines "$engines" "${simd[@]}" \
  --extra gcc=bench/out/gcc --extra ours=bench/out/ours --extra ours-checked=bench/out/ours-checked --out "$out" "$@"
echo "after: $(state)" | tee -a "${out%.json}.state.txt"
```

The lock keeps the agent's own builds from overlapping a timing run; the wait keeps other people's GPU jobs and a busy machine out; `taskset -c 7` pins every engine's process, which inherits the affinity, to one X925 core; and the recorded state (load average, governor, CPU 7's frequency, the GPU lock) makes every run auditable afterwards. All four runs recorded the `performance` governor and CPU 7 at 3,900,000 kHz before and after, and start loads of 0.48, 0.95, 1.04 and 1.08.

Two build flags were needed for the native references to compute what WebAssembly computes. AArch64's base instruction set has a fused multiply-add, and clang contracts `a*b+c` into it by default; WebAssembly rounds after the multiply and again after the add, so the native f64 checksums would differ. `bench/build.ts` adds `-ffp-contract=off` on arm64 hosts only. And gcc `-O2` recognizes the loop inside the benchmarks' own `memset` as a memset and replaces it with a call to `memset`, which is itself, so gcc's sieve and matmul crashed with a segmentation fault until the gcc build got `-fno-tree-loop-distribute-patterns`. phase 4 met the same gcc behaviour on the ESP32-P4.

**How quiet the measurement is.** Across the 117 cells of the final two runs, the median difference between run 1 and run 2 is 0.02 %, the 90th percentile 0.40 %, and the worst 7.1 % (jacobi2d in the checked SIMD build, 446 against 481 ms). On the shared x86-64 laptop of phases 2 and 3, rows of byte-identical code moved by 10 to 15 % between tables. Differences of a few percent in the table above are therefore real, which the x86-64 tables could not claim.

## 3. One function through the backend

The benchmark `fib` has a driver loop that phase 2's report used to show the x86-64 backend; the same function on AArch64 shows most of what is different. This is the code that was timed, compiled from the tree of commit 7240ab4 for this report.

```asm
__ctkw_f0:
  stp x30, x19, [sp, #-32]!      ; save the link register and x19, allocate 32 bytes
  str x20, [sp, #16]
.L__ctkw_f0_0:
  cbnz w0, .L__ctkw_f0_2         ; n != 0: one compare-and-branch
.L__ctkw_f0_1:
  mov w0, wzr
  b .L__ctkw_f0_5
.L__ctkw_f0_2:
  mov w19, wzr                   ; acc = 0
  mov x20, x0                    ; count = n
.L__ctkw_f0_3:                   ; the loop
  and w0, w19, #0x1              ; a bitmask immediate
  add w0, w0, #27                ; argument = (acc & 1) + 27, directly into w0
  bl __ctkw_f1                   ; fib
  eor w1, w0, w19
  movz w0, #0x79b1, lsl #0       ; 0x9E3779B1 in two halves
  movk w0, #0x9e37, lsl #16
  mul w0, w1, w0                 ; h = (fib(...) ^ acc) * 0x9E3779B1
  eor w19, w0, w0, lsr #16       ; acc = h ^ (h >> 16): the shift is an operand
  sub w20, w20, #1
  cbnz w20, .L__ctkw_f0_3
.L__ctkw_f0_4:
  mov x0, x19
.L__ctkw_f0_5:
  ldr x20, [sp, #16]
  ldp x30, x19, [sp], #32        ; restore and free in one post-indexed load pair
  ret
```

Set against phase 2's x86-64 listing of the same function, five differences are visible, and each leads to a later section.

- **No instruction is two-address.** x86-64's `xor eax, ebx` overwrites an operand; `eor w1, w0, w19` writes a third register. The x86-64 backend tied results to operands and needed copies when an operand stayed live; this backend ties nothing (section 6).
- **A shift is part of the operand.** `eor w19, w0, w0, lsr #16` is x86-64's `mov`, `shr`, `xor`. Logical and arithmetic instructions take a shifted (and, for logical ones, rotated) second operand, and selection folds single-use shifts into them.
- **The 32-bit constant costs two instructions.** x86-64's `imul eax, eax, -1640531535` carries it inside the instruction; AArch64 builds it with `movz` and `movk`, 16 bits at a time, every iteration. This loop contains a call, and section 7 explains why the hoisting pass leaves loops with calls alone.
- **The frame is a store pair with pre-indexing.** There is no `push`. The first `stp` both stores the link register `x30` with `x19` and moves `sp` down by the whole save area; the epilogue mirrors it (section 5).
- **Compare-and-branch against zero is one instruction.** `cbnz w20, …` tests and branches, so the counter's update and test are two instructions where phase 2's x86-64 listing has three (`lea`, `test`, `jne`).

The recursion `__ctkw_f1` shows a small inefficiency phase 4 also found on RV32: `mov w19, wzr` appears twice, once before the base-case test and once in the loop's preheader. It costs one instruction per call, and fib still runs at 0.91 times clang.

## 4. The structure

`apps/wasm/src/backend/a64/` mirrors `x64/` file for file, so the two can be read side by side. At the merged commit it is 2,809 lines in eight files; the x86-64 backend is 3,237 lines in nine and the RV32 backend 3,367 in sixteen (without its legalization and `packages/rv32`). The target-independent part, `backend/common/` (register allocator, edge copies, block layout, slot coalescing), is 1,167 lines and did not change.

| file | lines | what it holds |
|---|--:|---|
| `abi.ts` | 50 | registers: arguments, pinned, scratch, callee-saved, the allocator's order |
| `imm.ts` | 104 | which constants an instruction encodes: add/sub, logical bitmasks, `movz`/`movn`/`movk`, `fmov`, load/store offsets |
| `ir.ts` | 232 | the machine IR: one op per instruction or short fixed sequence, three-operand, on virtual registers |
| `target.ts` | 42 | the allocator's view: register classes `g` and `v`, clobbers, early-clobbers, in four variants |
| `select.ts` | 842 | Wasm IR to machine IR with `tk.lower`, and the machine-IR passes `shareAddresses` and `hoistInvariants` |
| `emit.ts` | 812 | allocated machine IR to GNU assembler text: frames, branches, jump tables, trap stubs |
| `module.ts` | 197 | the module: functions, entries for the runtime and for C, the descriptor (shared with x86-64), data |
| `simd.ts` | 530 | the NEON lowering of every SIMD instruction |

The pipeline is x86-64's with a branch at selection. `compileWasm(bytes, { target: 'a64' })` selects the AArch64 path; everything before selection (decode, validate, translate, the optimizer, the optional bounds-check legalization) is shared.

```mermaid
flowchart TD
  A[".wasm"] --> B["decode, validate, translate<br/>(wasm IR, SSA on block parameters)"]
  B --> C["opt: unroll loops<br/>(after the merge also hoistConstants, vectorizeLoops)"]
  C --> D{"--checked?"}
  D -- yes --> E["boundsChecks + checkOpt<br/>(mem.check, mem.checks, inbounds)"]
  D -- no --> F
  E --> F{"target"}
  F -- x64 --> G["x64/select.ts"]
  F -- a64 --> H["a64/select.ts: tk.lower,<br/>then shareAddresses, dce, hoistInvariants"]
  H --> I["per function: split critical edges,<br/>pinPays? allocate (common/regalloc.ts)"]
  I --> J["a64/emit.ts: GNU as text"]
  J --> K["cc -shared + libctkwasm.so<br/>(native/runtime.c, AArch64 branch)"]
  style H fill:#eef
  style J fill:#eef
```

The shared code changed in seven small places: `compile.ts` gained the `target` option; `native/runtime.c` reads the program counter and stack pointer from AArch64's signal context; `native/build.ts` gained `hostTarget()`; `spec/native.ts` and `spec/main.ts` gained `--a64` and a default of the host's target; `native/bench.ts` skips a module a target refuses; `bench/build.ts` gained the arm64 flags. `x64/module.ts` only *exports* helpers it already had (`descriptor`, `entryFunctions`, `checksInLoops`, `spillCost`, and others) so that `a64/module.ts` can share the module descriptor. Outside the ticket's directory, the PR adds 3,097 lines and removes 34.

The change with the largest effect is one line in `native/build.ts`:

```ts
/** the target this machine runs: AArch64 on arm64 hosts, x86-64 elsewhere (what the system C compiler links) */
export const hostTarget = (): NativeTarget => (process.arch === 'arm64' ? 'a64' : 'x64');

export function compileToSo(bytes: Uint8Array, so: string, libDir: string, opts: CompileOptions = {}): Compiled {
  const c = compileWasm(bytes, { target: hostTarget(), ...opts });
```

Every test that runs native code goes through `compileToSo` and `runScriptNative`. Making their default target the host's turned every existing native test, including the lane-wise SIMD differential tests written for x86-64, into an AArch64 test on the GB10, without a second copy of any test file. That is why "npm test passes on the GB10" is a strong statement: it is the whole native test suite, not a selection written for the new target.

## 5. Registers, calls and frames

### 5.1 Registers

The allocator sees two classes. Class `g` holds integers and references: x0–x15 (caller-saved, preferred first because a leaf function pays nothing for them) and x19–x27 (callee-saved, each costing one save and restore per function), 25 registers. Class `v` holds f32, f64 and v128 values alike: v0–v7 and v16–v30 caller-saved, then v8–v15, 31 registers in functions without v128 values and 30 with them. The registers the allocator never sees each have a reason.

| register | use | why it is withheld |
|---|---|---|
| x16, x17 | the emitter's scratch (addresses, large constants, the context's address) | AAPCS64 names them IP0 and IP1: a linker veneer or PLT stub may clobber them, so they can never hold a value across a call anyway |
| x18 | unused | the platform register |
| x28 | linear memory's base, pinned for the whole function | x86-64's r15 |
| x27 | memory's size, in checked functions where pinning pays | x86-64's r14 (section 8) |
| x29, x30, sp | frame record, link register, stack pointer | |
| v31, and v30 in functions with v128 values | vector scratch for shuffles, bitmasks, conversions | NEON's `tbl` needs a consecutive register pair (section 9) |

### 5.2 The calling convention

Calls between compiled functions use AAPCS64's register assignment (integer arguments in x0–x7, float and v128 arguments in v0–v7, one result in x0 or v0) and x86-64's conventions for the rest: further arguments in 8-byte stack words, a v128 taking two; several results in a results area whose address the caller passes in x8, which AAPCS64 calls the indirect result register. The runtime and the objects in memory (the context, function objects, tables, trap codes) are x86-64's unchanged, because they were 64-bit already; the same `runtime.c` serves both targets, with one `#if` in its signal handler.

One rule has no x86-64 counterpart. AAPCS64 makes v8–v15 callee-saved, but only their low 64 bits. A function that keeps a v128 value in v12 across a call would get back the low half and lose the high half. `target.ts` therefore has a "wide" variant for functions with v128 values, in which a call clobbers v8–v15 as well:

```ts
/** what a call clobbers: the caller-saved registers (the scratch ones included) */
export const CALLER_SAVED: readonly string[] = [...range('x', 0, 17), ...range('v', 0, 7), ...range('v', 16, 31)];
/** in a function with v128 values, a call clobbers v8-v15 too: the callee preserves only their low halves */
export const CALLER_SAVED_WIDE: readonly string[] = [...CALLER_SAVED, ...CALLEE_SAVED_V];
```

Together with "x27 pinned or not", this gives four target variants, built once and chosen per function. Under System V on x86-64 no XMM register is callee-saved at all, so the question did not arise there.

### 5.3 Frames

AArch64 has no `push`, saves the return address in a register (x30) rather than on the stack, and AAPCS64 requires `sp` to be a multiple of 16 whenever it addresses memory. The backend uses GCC's shape: the callee-saved registers (and x30, if the function calls) are stored in pairs, the first pair with a pre-indexed `stp x30, x19, [sp, #-S]!` that also allocates the save area; then `sub sp, sp, #R` allocates outgoing arguments, results areas and spill slots (8 bytes each, 16 in functions with v128 values, which spill vector registers whole). A function's incoming stack arguments are then at `[sp, #R+S+8k]`. The epilogue mirrors this and ends with `ldp …, [sp], #S` and `ret`.

### 5.4 Reaching the context, and entering from C

The context, the per-instance block of globals, table pointers and the memory size, is a local symbol in the module's `.bss`. x86-64 reaches it with one RIP-relative operand. AArch64 needs two instructions, `adrp x17, __ctkw_ctx+off` (the 4 KiB page of the address) and `ldr w0, [x17, :lo12:__ctkw_ctx+off]` (the offset within the page).

The plain C entry that the benchmark driver calls starts with an instruction that looks redundant:

```asm
bench_run:
  mov w0, w0                     ; AAPCS64 leaves bits 32-63 of a 32-bit argument undefined
  stp x28, x30, [sp, #-16]!
  adrp x17, __ctkw_ctx
  ldr x28, [x17, :lo12:__ctkw_ctx]
  bl __ctkw_f0
  ldp x28, x30, [sp], #16
  ret
```

The compiled code keeps every i32 value zero-extended in its 64-bit register. That invariant is free on AArch64, because every instruction that writes a W register clears the upper half, and it makes `[x28, x1]` a correct address for an i32 index without an extension. A caller in C owes no such guarantee: AAPCS64 leaves the upper half of a 32-bit argument undefined. `mov w0, w0` establishes the invariant at the boundary.

## 6. Instruction selection

### 6.1 Folding into three-operand instructions

Selection is a `tk.lower` from the Wasm IR to the a64 machine IR, one case per Wasm op. Because nothing is tied, the selector's work is mostly folding: putting constants, shifts and multiplies into the instruction that uses them. A sample, Wasm on the left, from the reference document and the code:

| Wasm | AArch64 | why |
|---|---|---|
| `i32.add x (i32.const 0x123000)` | `add w0, w1, #0x123, lsl #12` | add/sub take 12 bits, optionally shifted by 12 |
| `i32.add x (i32.shl y 3)` | `add w0, w1, w2, lsl #3` | shifted second operand |
| `i32.add z (i32.mul x y)` | `madd w0, w1, w2, w3` | multiply-add (integer; exact, unlike the float one) |
| `i32.and x (i32.const 0x00ff00ff)` | `and w0, w1, #0xff00ff` | a bitmask immediate (section 7.1) |
| `i32.and x (i32.xor y -1)` | `bic w0, w1, w2` | likewise `orn`, `eon` |
| `i32.xor x (i32.rotr y 13)` | `eor w0, w1, w2, ror #13` | logical ops take a rotated operand |
| `i32.rotl x 7` | `ror w0, w1, #25` | there is no rotate-left |
| `br_if (i32.and x (i32.const 16))` | `tbnz w1, #4, L` | test one bit and branch |
| `select a b (i32.lt_u x y)` | `cmp w3, w4; csel w0, w1, w2, lo` | conditional select instead of a branch |
| `i32.trunc_sat_f32_s x` | `fcvtzs w0, s0` | AArch64's conversions saturate and give 0 for NaN, exactly WebAssembly's `trunc_sat` |
| `i32.popcnt x` | `fmov s31, w0; cnt v31.8b, v31.8b; addv b31, v31.8b; fmov w0, s31` | no scalar `cnt` without `cssc` |

The add case shows the order of preference, from the cheapest form to the general one:

```ts
case 'add': {
  if (ky !== null) return addK(b, x, ky, w);
  if (kx !== null) return addK(b, y, kx, w);
  if (fold) {
    const py = product(v.arg(1), y, w),
      px = product(v.arg(0), x, w);
    if (py) return b.madd(py[0], py[1], x, { w, o: 'madd' });
    if (px) return b.madd(px[0], px[1], y, { w, o: 'madd' });
    const sy = shiftedOperand(v.arg(1), y, w),
      sx = shiftedOperand(v.arg(0), x, w);
    if (sy) return b.alu(x, sy.x, { w, o: 'add', sh: sy.sh, amt: sy.amt });
    if (sx) return b.alu(y, sx.x, { w, o: 'add', sh: sx.sh, amt: sx.amt });
  }
  return b.alu(x, y, { w, o: 'add' });
}
```

`addK` turns a constant into an immediate add, an immediate subtract when its negation fits, or a register add of a materialized constant. `product` and `shiftedOperand` accept a multiply or shift only when it has a single use, because folding a value that is also used elsewhere would compute it twice.

### 6.2 Traps that AArch64 does not raise

On x86-64, `idiv` faults on a zero divisor and on `INT_MIN / -1`, and phase 2 only had to tell the two apart. AArch64's `sdiv` and `udiv` never trap: dividing by zero gives 0 and `INT_MIN / -1` gives `INT_MIN`. WebAssembly requires a trap in both cases, so the checks are explicit:

```ts
emit(`cbz ${B}, ${trapLabel(TRAP.divByZero)}`);
const op = signed ? 'sdiv' : 'udiv';
if (rem) {
  // INT_MIN rem -1 is 0: sdiv gives INT_MIN without trapping, and msub then gives 0
  const Q = R('x17', w);
  emit(`${op} ${Q}, ${A}, ${B}`);
  return emit(`msub ${D}, ${Q}, ${B}, ${A}`);
}
if (signed) {
  // B = -1 and A = INT_MIN: A - 1 overflows exactly then
  emit(`cmn ${B}, #1`);
  emit(`ccmp ${A}, #1, #0, eq`);
  emit(`b.vs ${trapLabel(TRAP.overflow)}`);
}
emit(`${op} ${D}, ${A}, ${B}`);
```

The overflow test is worth reading slowly, because it is two compares and one branch for a condition on two registers. `cmn B, #1` computes B + 1 and sets the Z flag exactly when B = −1. `ccmp A, #1, #0, eq` is a conditional compare: if Z is set it compares A with 1, computing A − 1, which overflows (sets V) exactly when A is the most negative value; if Z is clear it sets all flags to the immediate `#0`, so V is clear. `b.vs` then branches only for `INT_MIN / -1`. The remainder needs no overflow test at all: `sdiv` returns `INT_MIN` without trapping, and `msub` computes A − Q·B = INT_MIN − INT_MIN·(−1), which is 0 modulo 2³², WebAssembly's result.

Trapping float-to-integer conversions use a related idea. A conversion to i32 converts at 64 bits, where `fcvtzs` saturates only far outside the i32 range, and then checks that the result is the sign extension of its own low half: `fcmp s0, s0; b.vs trap; fcvtzs x0, s0; cmp x0, w0, sxtw; b.ne trap`. The first compare catches NaN (a NaN is unordered with itself); the last catches both bounds at once.

### 6.3 Details that are easy to get wrong

- **Compares with negative constants.** `i32.lt_s x (i32.const -5)` becomes `cmn w1, #5`. The agent's diary records why this is right even for unsigned conditions: the carry of x + k equals the not-borrow of x − (2³² − k) for k ≠ 0, and k = 0 always uses `cmp`.
- **Float compares and NaN.** `lt` maps to `mi` and `le` to `ls`, not `lt` and `le`, because after `fcmp` the conditions `mi` and `ls` are false when the operands are unordered, as WebAssembly requires.
- **The reach of `tbz`.** `tbz`/`tbnz` branch at most ±32 KiB. Selection uses them only in functions under 2,000 Wasm values (`TBZ_LIMIT`) and otherwise emits `tst` and `b.ne`. The diary flags the limit as a heuristic: a function under the limit could still exceed the reach with very long expansions, in which case the assembler refuses the text rather than miscompiling it.

## 7. Immediates and addressing

This section is the one place where the AArch64 backend is not a translation of x86-64's. Every AArch64 instruction is 32 bits wide, so no instruction can carry an arbitrary 32-bit constant or a 32-bit address displacement. On x86-64 `[r15 + rax*4 + 0x201400]` is one operand; on AArch64 the `0x201400` has to come from somewhere.

### 7.1 What an instruction can encode

`imm.ts` answers, for each kind of instruction, which constants it can hold.

- **add/sub** take an unsigned 12-bit value, optionally shifted left by 12; a negative constant flips add into sub.
- **Logical operations** take a *bitmask immediate*: an element of 2, 4, 8, 16, 32 or 64 bits, repeated across the register, whose bits form a single rotated run of ones. `0x00ff00ff` qualifies (the 16-bit element `0x00ff` repeated); `0x12345678` does not; 0 and −1 never do.
- **Any other integer** is built with `movz` (or `movn`, for values with many ones) plus up to three `movk`, 16 bits each, or with one `orr` from the zero register when the value is a bitmask immediate.
- **Float constants** fit `fmov` when they are ±(16 + m)/16 · 2^e with m in 0..15 and e in −3..4, an 8-bit encoding; otherwise they come from `movz`/`movk` into x16 and `fmov`, or from a literal pool.
- **Load and store offsets** are an unsigned 12-bit count of access-size units (scaled) or a signed 9-bit byte offset (`ldur`).

The bitmask test is the most intricate of these, and it is short:

```ts
export function logicalImm(value: number | bigint, w: number): boolean {
  const mask = w === 64 ? MASK64 : (1n << 32n) - 1n;
  let x = BigInt.asUintN(w, BigInt(value));
  if (x === 0n || x === mask) return false;
  // the smallest element the value repeats
  let size = w;
  while (size > 2) {
    const half = size / 2;
    const m = (1n << BigInt(half)) - 1n;
    if ((x & m) !== ((x >> BigInt(half)) & m)) break;
    size = half;
  }
  const m = (1n << BigInt(size)) - 1n;
  x &= m;
  return contiguous(x) || contiguous(~x & m);
}
```

It halves the element while both halves agree, then asks whether the element (or its complement, which covers a run that wraps around the element's edge) is one contiguous run of ones. `contiguous(x)` adds the lowest set bit to x: the sum clears the whole run, so ANDing it with x is zero exactly when x has one run. The memory-offset rule is used by the emitter and, after the review fix, by the module's array entries:

```ts
export function memImm(off: number, size: number): 'scaled' | 'unscaled' | null {
  if (off >= 0 && off % size === 0 && off / size < 4096) return 'scaled';
  if (off >= -256 && off < 256) return 'unscaled';
  return null;
}
```

### 7.2 The problem the first measurement showed

The first timed run put the backend at 1.27 times clang, and the generated code of the worst benchmarks showed one main cause. jacobi2d averages five values around a point of one grid, four of them loaded and one carried in a register from the previous point, and writes the result into the other grid. Its grids are global arrays at linear addresses 0x1400 and 0x201400, and clang leaves the array's address as an `i32.add` before each load rather than folding it into the load's offset field. This is the loop from the timed A1/A4 code, compiled for this report from commit 93acc38, sweeping from the grid at 0x201400 into the one at 0x1400:

```asm
.L__ctkw_f0_22:
  add w7, w2, w4
  movz w5, #0x1408, lsl #0
  add w6, w7, w5                 ; store address
  movz w5, #0x1400, lsl #0
  movk w5, #0x20, lsl #16        ; 0x201400
  add w5, w7, w5
  ldr d1, [x28, x5]
  fadd d1, d0, d1
  movz w5, #0x1410, lsl #0
  movk w5, #0x20, lsl #16        ; 0x201410
  add w5, w7, w5
  ldr d0, [x28, x5]
  fadd d2, d1, d0
  …                              ; the same for 0x202408 and 0x200408
  adrp x16, .LCf0                ; the constant 0.2, from the literal pool,
  ldr d1, [x16, :lo12:.LCf0]     ; every iteration
  fmul d1, d2, d1
  str d1, [x28, x6]
  add w4, w4, #8
```

Each neighbour costs `movz`, `movk`, a 32-bit `add` and the load, and the constant 0.2, which `fmov` cannot encode, is loaded from the literal pool on every iteration. In the compiled listing this sweep is 28 instructions per point and the opposite sweep, whose loads need only `movz`, 24; the diary's "26 per point" is their mean. clang's scalar code, by the diary's count, has 12. The same loop on x86-64, from the same tree, has 9, because every displacement fits inside the instruction:

```asm
.L__ctkw_f0_16:
  lea r8d, [rcx + rsi]
  addsd xmm0, QWORD PTR [r15 + r8 + 5120]
  movsd xmm1, QWORD PTR [r15 + r8 + 5136]
  addsd xmm0, xmm1
  addsd xmm0, QWORD PTR [r15 + r8 + 9224]
  addsd xmm0, QWORD PTR [r15 + r8 + 1032]
  mulsd xmm0, QWORD PTR [rip + .LCf3]
  movsd QWORD PTR [r15 + r8 + 2102280], xmm0
  lea esi, [rsi + 8]
```

crc32 had the same problem in smaller form: its table lookup was `and`, `lsl #2`, `movz #0x4400`, `add`, `ldr`, and each buffer load `movz`, `add`, `ldrb`, 20 instructions per two bytes. sha256 wrote Σ0 and Σ1 as separate rotates and XORs and `~e & g` as `mvn` plus `and`. matmul (2.75) was mostly vectorization: against clang without vectorization, ours was already at 0.91.

### 7.3 Folding what does not wrap

The first step is to see the displacement at all. `memOperand` in `select.ts` looks through the index of an access for an `i32.add` of a constant and an `i32.shl` by 1 to 4, and folds them into a displacement and a scale, but only when phase 3's range analysis proves the add does not wrap modulo 2³². The condition matters: WebAssembly's `i32.add` wraps, while an AArch64 address computed as x28 + index + displacement in 64 bits does not, so folding an add that can wrap would access a different byte.

```ts
} else if (p.kind === 'alu' && p.attrs.w === 32 && p.attrs.o === 'add' && !p.attrs.sh && (p.args[1] as V).kind === 'imm') {
  // x + k with k no add immediate takes: the displacement, which a kbase register carries (shareAddresses)
  const k = Number(BigInt.asIntN(32, BigInt((p.args[1] as V).attrs.value))),
    r = rangeOf(p.args[0]);
  if (r && r.lo + k >= 0 && r.hi + k < 2 ** 32 && k + offset >= -(2 ** 31) && k + offset < 2 ** 31) ((index = p.args[0]), (disp = k));
}
```

This branch was new in 7240ab4. In A1, `memOperand` folded only an add whose constant the selector had made an immediate, as the x86-64 rule does. On AArch64 0x201400 is no add immediate, so the selector had made it a register add of a materialized constant, and the fold never saw it. Now the access carries `disp = 0x201400` and an index, and the question becomes how to address it.

### 7.4 Displacements in registers: `kbase`, `ea` and `eab`

The answer is to put the displacement into a register once, as part of a base. Two machine ops new in 7240ab4 do this, next to A1's `ea` (x28 plus a scaled index, shared by several accesses). `kbase {disp}` is x28 + disp; an access with `base: 'kb'` then addresses `[kbase, index, lsl #s]`, one instruction. `eab` is a kbase plus a scaled index, a shared effective address built on a kbase. The pass `shareAddresses` decides per block:

```mermaid
flowchart TD
  A["accesses of one block with displacement != 0<br/>or a scale other than 1 and the access size"] --> B["group by index value, then by scale"]
  B --> C{"two or more<br/>in the group?"}
  C -- no --> K["each: kbase = x28 + disp<br/>access [kbase, index, lsl #s]"]
  C -- yes --> D{"every displacement fits<br/>a load offset as it is?"}
  D -- yes --> E["ea = x28 + index*scale<br/>each access [ea, #disp]"]
  D -- no --> F{"fits after subtracting<br/>the lowest displacement?"}
  F -- yes --> G["eab = kbase(lowest) + index*scale<br/>each access [eab, #disp - lowest]"]
  F -- no --> K
  style K fill:#eef
  style G fill:#eef
```

The core of the pass, at the merged commit:

```ts
for (const byScale of groups.values())
  for (const [scale, members] of byScale) {
    // the index as it is now: rewriting an earlier group may have replaced it (a load used as an index)
    const ix = members[0].args[0] as V;
    if (members.length >= 2) {
      const lo = Math.min(...members.map(u => u.attrs.disp as number));
      const fits = (off: (u: V) => number) => members.every(u => memImm(off(u), accessSize(u)) !== null);
      const b = fn.builder(members[0]) as unknown as B;
      if (fits(u => u.attrs.disp)) {
        const ea = b.ea(ix, { scale });
        for (const u of members) rebase(u, { scale: 1, base: 'ea' }, ea, null);
        continue;
      }
      if (fits(u => u.attrs.disp - lo)) {
        const ea = b.eab(b.kbase({ disp: lo }), ix, { scale });
        for (const u of members) rebase(u, { scale: 1, base: 'ea', disp: u.attrs.disp - lo }, ea, null);
        continue;
      }
    }
    for (const u of members) {
      if (u.attrs.disp === 0) continue;
      const kb = (fn.builder(u) as unknown as B).kbase({ disp: u.attrs.disp });
      rebase(u, { base: 'kb', disp: 0 }, null, kb);
    }
  }
```

A kbase made inside the loop still costs two or three instructions per iteration. The gain comes from the second pass.

### 7.5 Hoisting out of loops, within a budget

`hoistInvariants` moves kbases and costly constants (an `imm` other than 0, an `fimm` other than +0) out of loops and into the loop's preheader, one value per distinct key, so the loop pays nothing for them. It runs on the machine IR rather than on the Wasm IR, for two reasons. kbases exist only there. And only after selection is a constant's cost known: an `imm` survives selection only when no instruction could take the constant as an immediate, so every `imm` left in a loop is one the loop really pays for. The RV32 backend hoists constants on the Wasm IR before selection (phase 5), where that information does not exist yet.

Hoisting has a cost the pass must respect. A hoisted value occupies a register across the whole loop; hoist too many and the register allocator spills values the loop needs, which costs more than the constants did. The diary records the failure that set the rule: the first budget counted the loop header's parameters and the values coming from outside, against 22 and 28 registers, and it raised chacha20's spills from 2 to 18 and fannkuch's from 0 to 4. The pass now measures each loop's pressure with a liveness analysis, the most values of each class live at once in any of its blocks, and gives each loop at most what that leaves free:

```ts
for (const cls of ['g', 'v'] as const) {
  const budget = Math.max(0, Math.min(HOIST_MAX, REGS[cls] - most[cls]));
  const all = [...byKey.entries()].filter(([, e]) => e.cls === cls).sort((x, y) => y[1].weight - x[1].weight);
  all.forEach(([key, e], n) => {
    if (n >= budget) {
      for (const { v, level, cost } of e.vs) add(v, level + 1, key, cls, cost); // to the next loop inside, if any
      return;
    }
    const h = (b as any)[e.vs[0].v.kind]({ ...e.vs[0].v.attrs }) as V;
    taken[cls]++;
    for (const { v } of e.vs) {
      v.replaceUses(h);
      v.erase();
    }
  });
}
```

`REGS` is 24 for `g` and 30 for `v`, one less than the allocatable counts in the common case, and `HOIST_MAX` is 8. Values go to the outermost call-free loop first, the most costly (cost weighted by loop depth) first; what a loop cannot take is offered to the next loop inside it. With this budget chacha20 and fannkuch were back at 2 and 0 spills, and the spill counts of all 26 benchmark modules in both builds were unchanged or lower.

Loops that contain calls keep their constants, which is why fib's driver in section 3 still builds 0x9E3779B1 inside its loop. The pass's comment gives two reasons. A value live across a call needs a callee-saved register or a stack slot, so hoisting into such a loop is rarely free. And a kbase is x28 plus a displacement, which would be stale if a callee grew memory and the memory moved. In today's native runtime a memory does not move (`memory.grow` is an `mprotect` inside the 8 GiB reservation), so the second reason guards the ABI's generality more than a current behaviour. The backend still treats x28 as call-sensitive: after a call through a function object it reloads x28 from the context, as the x86-64 backend reloads r15, and after every call it reloads the memory size if x27 holds it.

### 7.6 After

The same sweep after 7240ab4, compiled from that tree. The kbases of the four loads and the store are in x5 to x9, made once in the outer loop's preheader, and 0.2 is in d1:

```asm
.L__ctkw_f0_22:
  add w13, w2, w4
  ldr d2, [x5, x13]
  fadd d2, d0, d2
  ldr d0, [x6, x13]
  fadd d3, d2, d0
  ldr d2, [x7, x13]
  fadd d3, d3, d2
  ldr d2, [x9, x13]
  fadd d2, d3, d2
  fmul d2, d2, d1
  str d2, [x8, x13]
  add w4, w4, #8
```

Twelve instructions per point, in both sweeps. crc32's loop went from 20 to 12 instructions per two bytes, its table lookup now one `ldr w8, [x7, x8, lsl #2]`; a sha256 round from 28 to 23, through `bic` and rotated operands (`eor w4, w4, w3, ror #18`).

![Ours relative to clang before and after the addressing work](_assets/ctk-a64-before-after-addressing.png)

| benchmark | ours before | ours after | ours-checked before | after |
|---|--:|--:|--:|--:|
| jacobi2d | 3.29 | 1.75 | 3.30 | 1.75 |
| matmul | 2.75 | 2.18 | 2.76 | 2.19 |
| crc32 | 1.29 | 1.00 | 1.29 | 1.00 |
| sha256 | 1.28 | 1.22 | 1.28 | 1.22 |
| mandelbrot | 1.03 | 0.99 | 1.03 | 0.99 |
| **geometric mean** | **1.266** | **1.150** | **1.282** | **1.167** |

Both columns are two runs each, combined the same way, of code that the report verified: the first measurement combines one run at A1 (0f5bacb) and one at A4 (93acc38), and their AArch64 text for the 13 scalar modules is byte-identical in both builds; the final runs used 7240ab4's code, which is byte-identical to the merged fix 7209250's for all 13 modules.

The time did not fall in proportion to the instructions. crc32 lost 40 % of its loop's instructions and went from 1.29 to 1.00; jacobi2d lost more than half of its stencil's instructions, and its ratio fell by less than half, from 3.29 to 1.75. The X925 is a very wide core, and jacobi2d is bound by its loads and its chain of dependent `fadd`s, not by how many instructions it issues. The diary draws the general conclusion for this machine: instruction counts overstate some losses, and only timings decide.

### 7.7 What is still not folded

crc32's buffer loads, even after the fix, are `add w8, w3, w5; ldrb w9, [x28, x8]`: a 32-bit add of the constant 0x4401 (now kept in w5) before the load. The index w3 counts from −16384 up to 0, so as an unsigned 32-bit value w3 + 0x4401 *does* wrap, and the unsigned range analysis correctly refuses to fold it. nbody has the same shape for its struct fields, from the compiled 7240ab4 code:

```asm
  add w2, w3, #104
  ldr d9, [x28, x2]
  add w2, w3, #56
  ldr d28, [x28, x2]
```

Here the add cannot be folded without a proof that it does not wrap. A signed range analysis could prove that the *signed* sum stays in range, and AArch64 has an addressing form for exactly that case, `[xbase, wM, sxtw]`, which sign-extends a 32-bit index. CTK-013 added signed ranges to the shared optimizer during the same day, for x86-64; the AArch64 backend does not use them yet.

## 8. Bounds checks

The default build relies on the guard region phase 2 built: the runtime reserves 8 GiB of address space per memory, maps the current size read-write and leaves the rest inaccessible, so an i32 index plus a u32 offset always lands either in the memory or in the inaccessible rest, where it faults. The signal handler turns a fault inside a reservation, at a program counter inside compiled code, into WebAssembly's out-of-bounds trap. The only AArch64-specific part is where the handler finds the program counter and stack pointer:

```c
#if defined(__x86_64__)
  uintptr_t pc = (uintptr_t)uc->uc_mcontext.gregs[REG_RIP];
  uintptr_t sp = (uintptr_t)uc->uc_mcontext.gregs[REG_RSP];
#elif defined(__aarch64__)
  uintptr_t pc = (uintptr_t)uc->uc_mcontext.pc;
  uintptr_t sp = (uintptr_t)uc->uc_mcontext.sp;
#else
#error "runtime.c: x86-64 or AArch64 only"
#endif
```

The checked build (`--checked`) inserts phase 3's explicit checks: `boundsChecks` puts a `mem.check` before every access, and `checkOpt` removes what the ranges prove, merges checks on one index into one `mem.checks`, and hoists checks out of loops by versioning. On AArch64 a check computes the access's end in x16 and compares it with the memory size: `add x16, x1, #end; cmp x16, x27; b.hi trap`. A merged check takes one compare on the fast path and an out-of-line slow path that finds the first failing access.

Whether the size lives in x27 is decided per function by allocating twice and comparing:

```ts
function pinPays(f: Fn<any>): boolean {
  const lp = tk.std.loops(f);
  let checks = 0;
  for (const v of f.values() as AnyValue[]) if (CHECKS.has(v.kind)) checks += weight(lp, v);
  const pinned = cloneFn(f),
    free = cloneFn(f);
  allocate(pinned, a64Target(true, !!f.meta.v128));
  allocate(free, a64Target(false, !!f.meta.v128));
  return spillCost(pinned) - spillCost(free) <= checks / 2;
}
```

A check against a register instead of the context saves two instructions (`adrp`, `ldr`). The function is allocated both ways, and pinning wins when the extra spill cost of having one register fewer is at most half the number of checks, each weighted by its loop depth. The rule is x86-64's, reused through the exported helpers.

The checked build costs 1.5 % over the default here, against 4 % on x86-64 in phase 3's combined runs and 22 % in phase 2, before the optimizer existed (1.52 against 1.25 times native). The reference document's explanation is that most checks are removed by the value ranges or hoisted out of loops before the backend sees them, and that x27 holds the size where checks remain in loops. One exception shows the limit: jacobi2d's checked *SIMD* build runs at 1.79 against 1.40 for the plain SIMD build, because its v128 accesses keep explicit checks in the loop.

## 9. SIMD on NEON

### 9.1 One rule per instruction

`simd.ts` has a rule for each of WebAssembly's SIMD instructions: 234 in its table, plus `v128.load` and `v128.store`, which are plain `ldr q` and `str q` in the emitter, 236 in all. A one-off script checked that every name in the opcode table has a rule. Each rule gives a result class, an optional tied operand or early-clobber flag, and an emit function. Because NEON is three-operand, most rules are one instruction.

| Wasm | NEON | on x86-64 (SSE4.1, `x64/simd.ts`) |
|---|---|---|
| `i32x4.add`, `f64x2.mul`, `i8x16.min_u` | `add v0.4s, …`, `fmul v0.2d, …`, `umin v0.16b, …` | one two-address instruction each |
| `f32x4.min`, `f32x4.max` (NaN-propagating, −0 below +0) | `fmin`, `fmax` | both orders of `minps` (`maxps`) merged, NaN lanes made canonical: 8 and 9 instructions |
| `i32x4.trunc_sat_f32x4_s` | `fcvtzs v0.4s, v1.4s` | 8 instructions around `cvttps2dq` (NaN lanes to 0, overflow lanes fixed) |
| `i8x16.swizzle` | `tbl v0.16b, {v1.16b}, v2.16b` (an index ≥ 16 gives 0 in both) | `paddusb` with 0x70 so that `pshufb` zeroes indices ≥ 16: 3 instructions |
| `i16x8.q15mulr_sat_s` | `sqrdmulh` | `pmulhrsw` plus a fix for its one overflow: 4 instructions |
| `i8x16.narrow_i16x8_s` | `sqxtn`, `sqxtn2` | `packsswb` |
| `i8x16.popcnt` | `cnt` | nibble lookups with two `pshufb` |
| `i32x4.shl x n` (n in a register) | `and w16, n, #31; dup v31.4s, w16; ushl` | the count masked, then `pslld`; i8x16 shifts built from wider ones |
| `i64x2.mul` | 7 instructions from 32-bit partial products | three `pmuludq` and their combination |

The x86-64 column is read from `x64/simd.ts` at the merged commit. The [[PROJECT REPORT - compiler-toolkit - Wasm SIMD and a Loop Vectorizer - 236 Instructions on Three Backends, 52,811 Spec Assertions, PIE Measured and Declined, and 1.150 Times Native - A Technical Deep Dive|SIMD and vectorizer report]] covers the proposal on all three backends, including this NEON table, and CTK-013's vectorizer. NEON implements WebAssembly's semantics more directly, and the table shows in the code size: `a64/simd.ts` is 530 lines, `x64/simd.ts` 739.

### 9.2 Shuffles

`i8x16.shuffle` takes 16 lane indices into the 32 bytes of two vectors, and a general shuffle is expensive. NEON has a family of fixed permutations, `zip1/zip2/uzp1/uzp2/trn1/trn2` in four lane sizes, `ext #k`, `dup` and `rev16/32/64`, and many shuffles that compilers emit are one of them. `shufflePlan` enumerates every such pattern as its 16 indices and compares:

```ts
export function shufflePlan(lanes: readonly number[], operands: number): { how: string; swap?: boolean } {
  if (lanes.every((l, i) => l === i)) return { how: 'none' };
  if (operands === 1) {
    const p = onePattern(lanes);
    if (p) return { how: p };
    // a two-operand pattern on (a, a)
    for (const q of PATTERNS) if (q.lanes.every((l, i) => l % 16 === lanes[i])) return { how: q.ins };
    return { how: 'tbl1' };
  }
  for (const q of PATTERNS) {
    if (q.lanes.every((l, i) => l === lanes[i])) return { how: q.ins };
    if (q.lanes.every((l, i) => (l + 16) % 32 === lanes[i])) return { how: q.ins, swap: true };
  }
  return { how: 'tbl2' };
}
```

Everything else is `tbl` with the 16 indices as a constant. A two-operand `tbl` reads a *consecutive* pair of registers, `{v30.16b, v31.16b}`, which the allocator cannot be asked to provide, so the rule copies both operands into the two scratch registers first. The diary notes a consequence: since the operands are read before the result is written, the result may share a register with either operand, and the shuffle needs no early-clobber constraint.

### 9.3 Bitmask, and the overflow it avoids

`i8x16.bitmask` returns a 16-bit integer whose bit k is the sign bit of byte lane k. The NEON sequence isolates each sign bit as 0 or 0xff (`sshr #7`), ANDs it with the weight 2^(k mod 8), and sums across lanes. A plain `addv` over sixteen bytes would sum into a byte and overflow past 255, so the rule first interleaves the high eight bytes with the low eight, making each 16-bit lane one (low byte, high byte) pair, and sums halfwords:

```ts
R['i8x16.bitmask'] = gx((e, d, a) => {
  e.i(`sshr v31.16b, ${B16(a[0])}, #7`);
  e.k('v30', weights(1));
  e.i('and v31.16b, v31.16b, v30.16b');
  // bytes 0-7 weigh 1..128 and bytes 8-15 likewise: interleaved, each 16-bit lane is (low byte, high byte)
  e.i('ext v30.16b, v31.16b, v31.16b, #8');
  e.i('zip1 v31.16b, v31.16b, v30.16b');
  e.i('addv h31, v31.8h');
  e.i(`umov ${W(d)}, v31.h[0]`);
});
```

`i64x2.mul`, which NEON lacks, is built from 32-bit products: `rev64` and `mul .4s` compute both cross products, `addp` adds them, `shll #32` moves the sum into the high halves, and `umlal` adds the full product of the low halves. It is the same decomposition phase 4 used for i64 multiplication on RV32, done here two lanes at a time.

### 9.4 Result

The first run of the whole v2 suite with the NEON table passed 52,811 commands with zero failures, plain and checked, x86-64's counts exactly. `npm test` went from 237 of 247 (the ten failures all SIMD tests) to 247 of 247. Every SIMD benchmark module computes clang's checksum in both builds.

## 10. Testing, and what failed

### 10.1 The ladder

| rung | where | what it catches |
|---|---|---|
| immediate encoders against hand-worked values | `test/a64.test.ts`, any machine | wrong encodability decisions |
| every spec module's AArch64 text, both builds, assembled with `aarch64-linux-gnu-as` | `test/a64.test.ts` on the workstation | emitter errors: an immediate out of range, a malformed operand |
| the spec suites, natively | the GB10 | wrong semantics in selection, allocation, emission, runtime |
| `npm test`, natively | the GB10 | the same tests that test x86-64, now on AArch64 |
| benchmark checksums | the GB10 | larger programs, against clang and gcc |
| ctk-c's corpus, compiled and assembled | the workstation | crashes and emitter errors on 3,370 real C programs' modules |
| x86-64 and RV32 output | `scripts/02-x64-rv32-identity.ts` | whether a shared change touched the other targets |

The last rung changed meaning during the ticket. At first it was a pass/fail gate: x86-64's and RV32's output for the 26 benchmark modules had to stay byte-identical, and the A1 commit did. Then the user changed the repository's rule: "the output of the program should stay correct, but the binaries themselves can change anyway we want." The script stayed as a cheap way to see *whether* a shared change touched the other targets, and so whether their suites and timings need a rerun.

### 10.2 Failures, in order

Every failure below is quoted from the agent's or the coordinator's diary.

- **Initialization order.** The first compile of the benchmarks stopped with `ReferenceError: Cannot access 'bcc' before initialization` (and `hex`, `cmpImm`): `emit.ts` ran its block loop before `const` helpers further down the function were initialized. The loop now runs after them.
- **A sync script that deleted its target.** The first `01-bling.sh` went up five directories instead of six and rsynced `ttmp/` with `--delete` over `~/ctk-arm64/ct`, reported as `cd: /home/manuel/ctk-arm64/ct/apps/wasm: No such file or directory`. Only the agent's own copy was affected, `node_modules` survived as excluded, and the next correct sync restored the tree.
- **Scratch register exhaustion.** v2 found `simd_address:104 module: simd_address.1.wasm: addConst: no scratch for x16 = x16 + 65521`: `addConst` used x16 as its temporary when both the destination and the base were x16. It now takes x17 unless the base or destination is x17. Two commands had failed.
- **gcc's self-calling `memset`.** `Segmentation fault` in gcc's sieve and matmul; `objdump` showed `bl 2c0 <memset>` inside `memset` (section 2.3).
- **The environment does not cross ssh.** `SIMD=1 scripts/01-bling.sh bash …` timed the scalar modules, because ssh does not pass the environment. The run became a useful second scalar run (`base-run1`); SIMD runs use `scripts/01-bling.sh env SIMD=1 bash …`.
- **A crash only real programs found.** The corpus run on 7240ab4 gave 464 failures of one kind: `/…/corpus/libc-c3/bare.wasm  a64: THROWS %28 (load) was erased`. `shareAddresses` grouped accesses by their index value and rewrote groups in order. When the index of one group was itself a load that an earlier group had rewritten (erased, its uses replaced), the later group still held the old value as its map key and built its `ea` from it. The fix reads the index from the group's first member at rewrite time (the comment "the index as it is now" in section 7.4). The diary records a second lesson: the first regression test, a single load used as an index, did not reproduce the crash, because a lone access already reads its index from its own updated operand; the test that does uses a load as the index of *two* accesses that share an `ea`. After the fix, 3,370 of 3,370 modules compiled and assembled in both builds, and the timed benchmark code did not change (verified for this report: identical output for all 13 modules).
- **The hoisting budget** (section 7.5): spills of chacha20 from 2 to 18 under the first budget.

### 10.3 The review: a v128 argument no load could reach

PR #12 was opened on 27c1701, after both machines' gates passed. The automated Codex review found one real bug, rated P2, in `a64/module.ts`. Exports are called through an *array entry*, `void entry(uint64_t *slots)`, which loads each argument from its 8-byte slot into the right register. For an export with 33 i32 parameters and then a v128, the v128 sits at byte 264 of the slot array, and the entry emitted `ldr q0, [x19, #264]`. A scaled `ldr q` needs a multiple of 16, and 264 is not; the unscaled `ldur` reaches only −256 to 255. The reviewer reproduced it with `compileWasm(…, { target: 'a64' })` and clang's AArch64 assembler, which rejected the text: a valid WebAssembly signature could not be built.

The array entry was the one place in the backend that wrote a load immediate without asking `memImm`. The fix makes it ask:

```ts
// a load of `size` bytes from slot k: an immediate offset when one encodes it (memImm, as emit.ts: scaled, or
// unscaled as ldur), else the address in x16. A v128 at an odd slot past 255 bytes has neither: after 33 i32
// parameters it is at [x19, #264] (PR #12 review). x16 is no argument register, and each use is self-contained.
const slotLoad = (d: string, k: number, size: number): string[] => {
  const off = 8 * k;
  const how = memImm(off, size);
  if (how === 'scaled') return [`ldr ${d}, [x19, #${off}]`];
  if (how === 'unscaled') return [`ldur ${d}, [x19, #${off}]`];
  return [...movImm('x16', off, 64), 'add x16, x19, x16', `ldr ${d}, [x16]`];
};
```

The copies of stack arguments use the same helper, which removed an older limit, `array entry: too many parameters`. The new test builds a module with two exports: `wide`, with 33 i32s, a v128 at slot offset 264 (materialized address), an i32 and a v128 at 288 (scaled `ldr q`); and `narrow`, with an i32 and a v128 at 8 (`ldur`). It asserts the text no longer contains `ldr q0, [x19, #264]`, assembles it, and runs a hand-written spec script with v128 arguments on the interpreter and natively in both builds. The test fails on the old code. On the GB10, `npm test` then passed 264 of 264 in both modes, the new test running natively; spec v1 and v2 again passed with zero failures, plain and checked. PR #12 was merged as 9d90725 on 2026-12-06.

## 11. The measurements, benchmark by benchmark

### 11.1 Faster than clang: fib and binary_trees

fib (0.91) and binary_trees (0.85) run faster than clang. For binary_trees phase 2 gave the structural reason, which holds here too: a tree node with two child pointers is 8 bytes in wasm32 and 16 natively, so the WebAssembly tree occupies half the memory. That this explains the whole difference was not measured separately. For fib no explanation was investigated. gcc is faster still (0.71), which suggests that clang's code for this recursion leaves room rather than that ours is unusually good, but nobody has compared the listings.

### 11.2 Vectorized by clang: matmul and jacobi2d

matmul (2.18) and jacobi2d (1.75) are the largest ratios, and clang's auto-vectorizer accounts for most of them. Against clang without vectorization, ours is at 0.72 on matmul and 0.84 on jacobi2d, faster than scalar native. The SIMD modules, compiled by clang with `-msimd128` and lowered by our NEON table, take matmul to 1.09 and jacobi2d to 1.40. What remains of jacobi2d's gap in the SIMD build is not analyzed in the diaries.

### 11.3 nbody and sieve

nbody (1.29; scalar clang 1.18) pays for the field accesses of section 7.7, an unfoldable 32-bit add before each load, and the compiled 7240ab4 code still loads at least one float constant from the literal pool inside a loop; why the hoisting budget left it there was not examined. sieve (1.29) is at clang's scalar level or better (scalar clang 1.41): clang vectorizes it, and the SIMD module brings ours to 1.08.

### 11.4 sha256: byte swaps written by hand

sha256 (1.22) converts between little- and big-endian words. The C code does it with shifts and masks, and the compiled code stores each byte separately:

```asm
  lsr w9, w2, #24
  strb w9, [x1, #1312]
  lsr w9, w2, #16
  strb w9, [x1, #1313]
  lsr w9, w2, #8
  strb w9, [x1, #1314]
  strb w2, [x1, #1315]
```

On AArch64 this is `rev w9, w2; str w9, [x1, #1312]`, two instructions for seven. Recognizing the pattern is listed as future work. gcc is far slower on this benchmark (1.74), so clang's code is not the only possible native result.

### 11.5 chacha20's SIMD module

chacha20's scalar module runs at 1.04 times clang. Its SIMD module runs at 3.03, and wazero's at 3.68. The diary traces this to LLVM's `-msimd128` code for the benchmark, which moves single lanes between vector and general registers in every round (`mov w12, v4.s[2]`, `mov v0.s[1], w9`), a cost that, in the diary's words, no backend can undo. The diary had noticed the symptom earlier at small n (13 ms for the SIMD module against 5 ms for the scalar one).

### 11.6 Where gcc differs

gcc `-O2` matches clang on average (1.005) while ranging from 0.38 to 1.74 times clang on single benchmarks: 0.38 on binary_trees ("gcc's malloc-free build inlines differently", in the diary's words), 0.71 on fib, 1.42 on matmul, 1.74 on sha256. This is a reminder that "native" is a range, not a number, and that the comparison above is with one compiler's choices.

## 12. After the timing: the merge with main

Between the timed runs and the merge, main gained CTK-013's work: signed value ranges with a sign-extended i32 addressing form on x86-64, and a loop vectorizer, `opt/vectorize.ts`, that turns scalar WebAssembly loops into v128 code on the Wasm IR. The coordinator merged main into the branch twice; the one conflict, in `native/bench.ts` (main's `vectorize` option next to arm64's skip of unsupported modules), was resolved by git's recorded resolution (`rerere`).

The PR description says the vectorizer "runs on x86-64 only, so it doesn't affect these numbers." The second half is right; the first is not quite. `compile.ts` at the merged commit applies `vectorizeLoops` on the Wasm IR before selection, for both targets, and the AArch64 backend lowers its v128 output through the NEON table. Compiling the 13 scalar modules at the PR head with the vectorizer on and off, for this report:

| benchmark | NEON lines, vectorizer on | off |
|---|--:|--:|
| jacobi2d | 18 | 0 |
| matmul | 17 | 0 |
| sha256 | 11 | 0 |
| chacha20 | 1 | 0 |
| the other nine | 0 | 0 |

With the vectorizer off, the merged backend's text is byte-identical to the timed 7240ab4 code for all 13 modules in both builds. So the published numbers describe exactly the merged backend without the vectorizer, and the merged default differs from them on four benchmarks, whose AArch64 time has not been measured. The vectorized code is correct as far as the gates go: the benchmark build of `05-suite.sh` at 27c1701 and ae3a728 uses `native/bench.ts`, whose vectorizer is on unless `--no-vectorize` is given, and its checksums matched; the later `tools/bench check` runs (130 of 130 on the GB10) include both `ours` and `ours-novec`.

After PR #12, PR #13 (CTK-016's cleanup) replaced wazero's Go checkout as the source of the spec tests with a pinned download and replaced the per-ticket benchmark scripts with `tools/bench`, and PR #14 (CTK-015) moved the IR into a shared package. CTK-012's `05-suite.sh` no longer fits that tree; CTK-015 wrote an equivalent, `06-a64-suite.sh`, and on the final tree of PR #14 it passed: npm test 257 of 257 in both modes, spec v1 and v2 with zero failures plain and checked, `tools/bench check` 130 of 130.

## 13. What differs from x86-64 and RV32, and why

| | x86-64 | AArch64 | RV32 (ESP32-P4) |
|---|---|---|---|
| operands | two-address (result tied to the first) | three-operand, nothing tied | three-operand |
| integer constants | 32-bit immediates in most instructions | 12-bit add/sub, bitmask logicals, `movz`/`movk`; costly ones hoisted out of call-free loops on the machine IR | 12-bit; `lui`+`addi`, hoisted on the Wasm IR |
| memory operand | `[r15 + idx*s + disp32]`, one instruction | `[x28, idx, lsl #s]` or `[base, #imm]`; large displacements in kbase registers | base + 12-bit offset |
| flags | set by most ALU instructions | only by compares and `s` forms; fused into `b.cond`, `csel`, `cbz`, `tbz` | none: compare-and-branch |
| context | RIP-relative, one instruction | `adrp` + `ldr` | a pinned register |
| vector registers across calls | none callee-saved | the low 64 bits of v8–v15 | — |
| float to int | `cvttsd2si` plus range checks; saturation by hand | `fcvtzs`/`fcvtzu` saturate as `trunc_sat` | `fcvt` saturates; NaN by hand |
| integer division | `idiv` faults; checks tell the cases apart | never traps; explicit checks | never traps; explicit checks |
| SIMD | SSE4.1, xmm0–15, 739 lines | NEON, v0–31, 530 lines | Espressif's PIE |
| bounds | guard region | guard region (same runtime) | explicit checks, pinned registers |

Most of the backend was a transcription of x86-64's, and that was a deliberate choice: one machine IR per target, the same file structure, the same descriptor and runtime, the shared allocator unchanged. It kept x86-64's output untouched, and it let the AArch64 backend pass the full suites after fixing the two bugs its first runs found. What could not be transcribed is the list the reference document gives, and each item follows from the instruction set: the immediate encoders and the choice of instruction form by encodability; kbase and shared-address addressing with loop hoisting, because there is no 32-bit displacement; frames without push or pop, with a link register and an always-aligned `sp`; the rule that v8–v15 are clobbered in functions with v128 values; `mov w0, w0` at C entries; and the native build flags that make clang and gcc compute what WebAssembly computes.

The register allocator needed no change for a third target, which phase 4 had already observed for the second. Its interface, register classes and per-instruction ties, clobbers and early-clobbers given as data, was enough to describe a three-operand machine with a partially callee-saved vector file.

## Inconsistencies in the sources

Reading the diaries, the reference document, the PR, the result files and the code against each other, and compiling the code that was timed, turned up these discrepancies. None changes a number in the results tables.

- **The vectorizer on AArch64.** The PR description says CTK-013's vectorizer "runs on x86-64 only". At the merged commit it runs for both targets and changes the AArch64 code of jacobi2d, matmul, sha256 and chacha20 (section 12). The timed numbers predate the merge and are unaffected.
- **Vector registers.** The reference document gives class `v` as "v0-v29 and v8-v15, 30 registers". `abi.ts` allocates v0–v7, v16–v30 and v8–v15: 31 registers in functions without v128 values and 30 with them, v30 being the second scratch only in the latter.
- **jacobi2d's instruction count before the fix.** The diary says 26 instructions per point. The compiled A4 code has 24 in one sweep and 28 in the other; 26 is their mean. After the fix both sweeps have 12, as the diary says.
- **nbody's quoted instruction.** The diary quotes `add w2, w3, #104; ldr d10, [x28, x2]`; the compiled 7240ab4 code has `ldr d9, [x28, x2]` after the same add. The difference is only the register.
- **The reason kbases stay out of loops with calls.** The pass's comment and the diary say a kbase would be stale after a callee grew memory. In the native runtime of this PR, `memory.grow` is an `mprotect` inside a fixed reservation and the base does not move; the rule is still sound, and register pressure across calls is reason enough (section 7.5).
- **The ticket's index page** says "Current status: **active**" in its body, while its frontmatter and changelog record it as complete (closed by CTK-016). The body is docmgr's template text.
- **"x86-64 for context: ours 1.13×".** The reference document's x86-64 figure is CTK-006's two-run combination, the corrected figure the phase 3 report's addendum gives; the phase 3 report's title says 1.11.

## Open questions

- How fast is the merged default on AArch64? jacobi2d, matmul and sha256 now get vectorized code from our own compiler; they were 1.75, 2.18 and 1.22 times clang without it. One `tools/bench` run on the GB10 with `ours` and `ours-novec` would answer it.
- Does the X925's width hide enough that further instruction-count work on AArch64 pays less than on the P4? crc32 and jacobi2d suggest that load and dependency chains, not counts, bound the remaining gaps.
- How much of nbody's 1.29 is the unfoldable field adds, and how much the float constant left in a loop? Signed ranges with `sxtw` addressing would answer the first; the hoisting budget's decision in that loop is unexamined.
- Why is fib faster than clang (0.91) and gcc faster still (0.71)? Nobody has looked at clang's code for it on this machine.
- Should the array entry's last limit go too? An export with 511 or more 8-byte stack words of arguments still throws `array entry: stack arguments too large`, because the entry allocates them with one `sub sp, sp, #n`, whose immediate has 12 bits.
- When will ctk-c's torture and c-testsuite programs *run* on AArch64? Compiling and assembling found one real crash; execution would test the semantics.

## Near-term next steps

- Time the merged default and `ours-novec` on the GB10 with `tools/bench`, under the same pinning and locks (CTK-016's list has "timing on arm64 with the new runner").
- Use CTK-013's signed ranges in `a64/select.ts`: fold signed-safe adds into `[xbase, wM, sxtw]` (nbody, crc32's buffer loads).
- Recognize byte swaps as `rev` (sha256).
- Run ctk-c's harness on the GB10 (phase A5).

## Key points

- The AArch64 backend runs the thirteen benchmarks at 1.15 times clang `-O2`, 0.96 times clang without vectorization and 0.55 times wazero's arm64 compiler, on one pinned Cortex-X925; two runs agree to a median of 0.02 % per cell.
- It passes x86-64's correctness bar: spec v1 and v2 with zero failures in both builds, the whole native test suite run as AArch64 tests through `hostTarget()`, every checksum, and 3,370 ctk-c modules compiled and assembled; after the merge, ctk-c's kernel builds run correctly on it too.
- AArch64's fixed 32-bit instructions cannot carry 32-bit displacements or constants. Putting displacements into kbase registers, sharing addresses within a block, and hoisting both out of call-free loops under a liveness-based register budget took the geometric mean from 1.27 to 1.15.
- Hoisting has a measurable cost in spills; the first budget raised chacha20's spills ninefold, and only a per-loop pressure count made hoisting safe.
- NEON matches WebAssembly's SIMD semantics more closely than SSE4.1; the lowering is 530 lines against 739 and passed v2's 52,811 commands on its first run.
- The one review finding was the one place that computed a load offset without the shared encodability rule; the fix routes it through `memImm`.

## Project files

- `apps/wasm/src/backend/a64/`: `abi.ts`, `imm.ts`, `ir.ts`, `target.ts`, `select.ts` (`memOperand`, `shareAddresses`, `pressure`, `hoistInvariants`), `emit.ts` (frames, `emitDiv`, `addConst`, checks), `module.ts` (`arrayEntry`, `slotLoad`, `cEntry`, `pinPays`), `simd.ts` (`shufflePlan`, the bitmask rules).
- `apps/wasm/test/a64.test.ts`: encoders, every spec module assembled, the addressing regression test, the array-entry test of the review.
- Shared changes: `apps/wasm/src/backend/compile.ts`, `src/native/runtime.c`, `src/native/build.ts` (`hostTarget`), `src/spec/native.ts`, `src/spec/main.ts`, `src/native/bench.ts`, `bench/build.ts`.
- CTK-012 ticket, `ttmp/2026/12/06/CTK-012--apps-wasm-an-aarch64-backend-run-and-measured-on-an-nvidia-gb10-cortex-x925/`: `reference/01-the-aarch64-backend.md`; `log/01-diary.md` (coordinator), `log/02-diary-aarch64-backend.md` (the backend agent, Steps 1–7), `log/03-diary-vault-report.md` (the diary of this report); `scripts/01-bling.sh` to `07-compile-corpus-a64.ts`; `various/results/` (`a1-run1`, `base-run1`, `s6-run1`, `s6-run2`, each `.json`, `.md`, `.state.txt`); `various/identity-base.txt`.
- PR: https://github.com/go-go-golems/compiler-toolkit/pull/12 (head ae3a728, merge 9d90725).
- After the merge: CTK-016 `log/01-diary-cleanup.md` Steps 5 and 8, CTK-015 `log/02-diary-phase1-packages-mid.md` Steps 3 and 5 and `scripts/06-a64-suite.sh`; `tools/bench/README.md`.
- Figures: `_assets/ctk-a64-ratios-vs-clang.png`, `_assets/ctk-a64-geomeans.png`, `_assets/ctk-a64-before-after-addressing.png`, drawn from the result files (smallest median per cell over each pair of runs).
