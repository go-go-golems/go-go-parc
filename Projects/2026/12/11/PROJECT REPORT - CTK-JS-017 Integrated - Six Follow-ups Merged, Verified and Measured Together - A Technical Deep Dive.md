---
title: "CTK-JS-017 integrated: six follow-ups of CTK-JS-015/016 merged, verified and measured together"
aliases:
  - CTK-JS-017 integration report
date: 2026-12-11
created: 2026-12-11
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-017i
branch: ctk-js-017/integration-report
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/67
  - https://github.com/go-go-golems/compiler-toolkit/pull/68
tickets: [CTK-JS-017]
tags: [compiler-toolkit, javascript, inlining, gc-roots, division, branches, project-report]
status: active
---

# CTK-JS-017 integrated

CTK-JS-017 was six follow-ups of CTK-JS-015 and CTK-JS-016, built as three parallel tracks. Track A works in shared
compiler code: the precise root stack and division by constants. Track B changes the native backends to branch on
combined conditions. Track C stays in apps/js: polymorphic direct calls, inlining in tjs, direct construction and
virtual objects. Each track ended with a narrowed checkpoint and its own timing. Then, on the user's question ("if
they all build upon each other we can probably merge them all and then wait on a single integration test on main"),
the three tracks and CTK-JS-016's fix for building the bench programs out of memory were merged together as PR #67,
and tested and timed once, on main.

This report is that integration. It gives the combined result first, then what each track contributed, what the
comparison with V8 showed about the gap that remains, and what comes next.

> [!summary]
> - **Correctness:** one full `integrate` verdict on main 874cfa6, r3883, **PASS**: 7186 items on x86-64 and AArch64,
>   including the twelve real-world C programs, the WebAssembly spec suites and the JS ladder. No new failure.
> - **JS kernels:** the profiled native build is **10 % faster** on uu (geometric mean 0.901 over 16 kernels) and 4 %
>   on bling. props 0.65, closures 0.71, numstr 0.81, nbody 0.85, sched 0.85.
> - **Real programs:** mixed. Unprofiled native builds are 2 % faster, but **acorn-parse's profiled builds are 2.4–2.5×
>   slower**, and profiled Wasm builds of splay, crypto and deltablue are 1.3–1.8× slower. These moves arrive with
>   Track C's merge; the cause is not established.
> - **C and compile time:** C is unchanged (0.988 ours, 0.991 ctkc against clang 0.994). React's native compile
>   produces 15 % fewer values and a 23 % smaller `.so`.

## 1. Vocabulary

The tables below use the names of tools/bench-js's builds. They are defined once here.

- **ours** is apps/js's whole-program native build: JavaScript compiled ahead of time to the toolkit's mid-level IR
  (*mid*), optimized, and lowered by the toolkit's own x86-64 or AArch64 backend.
- **ours-pgo** is the same build compiled with a *profile*: a training run on apps/js's interpreter records which maps
  (object shapes), types and call targets each site saw. The compiled code assumes them behind guards. A failed
  guard *bails out* into a generic copy of the function.
- **ours-wasm** and **ours-pgo-wasm** are the same two programs compiled to WebAssembly and run on node's Wasm engine
  (Liftoff, then TurboFan).
- **ctkc** is ctk-c, the toolkit's C front end, through mid and the toolkit's backend. **ours** in the C tables is
  clang's Wasm output compiled natively by the toolkit's backend.
- **tjs** is apps/js's typed JavaScript IR, where speculation, Track C's inlining and its virtual objects happen,
  before lowering to mid.
- A **ratio after ÷ before** below 1 is faster. "÷ node" is a build's time divided by node's on the same run.

"Before" is main at 80a7cd2, which has the same code as 3b0b671, the commit the three tracks started from. "After" is
main at 874cfa6, the merge of PR #67.

## 2. How the parts were combined

```mermaid
flowchart LR
  M0["main 80a7cd2"] --> P65["+ #65 programs-oom<br/>025ff15"]
  P65 --> PB["+ #62 Track B<br/>d69e457"]
  PB --> PA["+ #64 Track A<br/>9931fdd"]
  PA --> PC["+ #66 Track C<br/>6584582"]
  PC --> M1["main 874cfa6<br/>(PR #67)"]
  style M1 fill:#d6f5d6
```

The merge order put #65 first because the others' timing needed it. Before #65, tools/bench-js built every workload
in one node process, and since CTK-JS-015 a single program's profiled build (acorn-parse) exceeded node's default
4 GB heap. #65 builds each workload in a process of its own with an 8 GB heap and frees what no build reads. Three
conflicts were resolved by the coordinator. Tracks A and B had both fixed the same stack overflow in the native
emitters (a function's assembly lines spread into one `push` call); Track A's version was kept. Track C's per-engine
profiled compile was carried into #65's per-workload build. The design doc's compatibility list kept both sides.

Each part had run only a narrowed checkpoint: x86-64 mostly, and real-world C cut to lua and sqlite or left out.
So PR #67 was the first time the shared code changes (mid, both backends, the toolkit) met the full test set together.

## 3. Correctness: one full verdict

The verdict was the gate's `integrate` event over the four parts' head revisions, measured against 80a7cd2 (against
origin/main, which by then *was* 874cfa6, the change would have been empty):

```
npm run gate -- integrate --base 80a7cd2 --parts e990cb2,f3f2a6d,cf50f6d,58956e6 --detach
PASS  integrate ctk-js-017/integrate (r3883) on tree e95d07dac8c47fcd after 107:25: 7186 items, 7120 run, 0 shared, 66 already proven
ledger: 7117 required items: 6972 passed, 145 known failures (suites that allow them); 69 recommended or diagnostic
```

| suite group | x86-64 | AArch64 |
|---|---|---|
| package tests (apps/js 541 + 648, apps/wasm 288/290, mid 84, backend 24, apps/c 223, the gate 266, …) | pass | pass (apps/js, apps/wasm) |
| spec/native, native-checked, rt-native (v1 18 830, v2 52 811, eh 205) | pass | pass |
| ladder/js (interp, mid, wasm, native: 7 each) | pass | pass |
| bench (13 per build), bench-js (17 per build), bench-js-programs (11 per build) | pass | pass |
| stress/js-gc (126) | pass | pass |
| corpus/torture (1518 + 126 known), c-testsuite (219 + 1 known), libc-test (120) | pass | — |
| real-world C, plain and with the runtime: chibicc, cjson, coremark, doom, embench, lua, micropython, quickjs, sqlite, xz, zlib, zstd | pass | — |

The 145 known failures are torture's 126, c-testsuite's 00219, and nine micropython `extmod_vfs_posix_*` tests in
each of its two suites, which fail in the reference clang build as well. Nothing failed that had not failed before.
No fix for a regression was needed. One follow-up from Track A's open list was done during the integration (PR #68,
section 9).

One operational fact shaped the run. `bling.local`, the AArch64 host's mDNS name, stopped resolving on the laptop and
on uu. The gate's server, on uu, starts bling's executor over ssh by that name, so the AArch64 half of the request
waited ("bling unreachable") until the name resolved again, about an hour later. The client's own upload went
through a wrapper `ssh` on the session's PATH that mapped the name to bling's address. A persistent change to the
ssh configuration was not made.

## 4. Performance: JS kernels

The sixteen kernels of apps/js/bench, five builds, timed on one reserved CPU each. On uu (AMD 3950X): 5 rounds,
before on CPU 15 and after on CPU 11; node itself moved 0.993 between the runs. On bling (NVIDIA GB10, one Cortex-X925
core): 3 rounds; node moved 0.994.

| host | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| uu, after ÷ before | 0.966 | **0.901** | 0.975 | 0.940 |
| bling, after ÷ before | 0.969 | 0.958 | 0.990 | 0.935 |
| uu, ÷ node before → after | 1.70 → 1.65 | 1.29 → 1.17 | 2.37 → 2.33 | 1.76 → 1.66 |

The kernels that moved most on uu, with the track that explains each move:

| kernel | build | before → after ms | × | explained by |
|---|---|---:|---:|---|
| props | ours-pgo | 7672 → 4982 | 0.65 | C: the loop's two allocations become virtual, its calls are inlined |
| props | ours-wasm | 9395 → 7897 | 0.84 | A: fewer root-stack stores per call |
| closures | ours-pgo | 180 → 128 | 0.71 | A (root saves) and C (direct calls) |
| strsearch | ours-pgo | 604 → 469 | 0.78 | A (its own run: 608 → 504) |
| numstr | ours-pgo / ours | 1099 → 885 / 1245 → 1137 | 0.81 / 0.91 | A: number formatting divides by 10 and 100 with a multiply |
| nbody | ours-pgo | 3693 → 3122 | 0.85 | B: 1 814 fewer `setcc` in the hot function |
| sched | ours-pgo | 4824 → 4120 | 0.85 | C: dispatch on three targets, eleven calls inlined, ConvertReceiver inline |
| collatz | ours-pgo-wasm | 490 → 263 | 0.54 | C: no inlining into rarely entered callers on Wasm (V8 has no Wasm OSR) |

Track A had reported three unexplained rises in the unprofiled build on uu: fib 172 → 192, strbuild 575 → 621, props
7316 → 7944 ms. In this pair they are fib 1.02, strbuild 0.95, props 1.02. Track A's two runs were on different
timing CPUs at loads 4 and 10, so the larger moves were between-run variation. Track B showed that fib's functions are
byte-identical before and after its change, so fib's remaining 2 % is code placement.

On bling, the two Wasm builds of strsearch rose 1.12–1.13 and gcd's ours-pgo-wasm 1.16. These builds are reached by
neither Track C (strsearch's unprofiled build has no profile) nor Track B (branch splitting is native only). Track A
does reach them: its division rule runs in mid's simplify, before the Wasm emitter. Counting opcodes in the two
modules confirms that the divisions are gone:

| module (numstr; strsearch is the same) | i32.div_s | i32.rem_s | i64.div_u | i32.mul | i64.mul | i64.shr_u |
|---|---:|---:|---:|---:|---:|---:|
| 80a7cd2 | 75 | 68 | 6 | 220 | 210 | 237 |
| 874cfa6 | 0 | 2 | 2 | 287 | 310 | 349 |

A native backend lowers those multiplies to one high-multiply instruction. Wasm has no high multiply, so an i64
quotient becomes four 32 × 32 products, while V8 could reduce the original divisions itself. That would also explain
why numstr gains 0.81–0.91 natively and nothing on Wasm on either host. It is a hypothesis: the two modules were not
timed against each other with the rule switched off.

## 5. Performance: real programs

Ten programs from CTK-JS-016: five Octane benchmarks (richards, deltablue, navier-stokes, splay, crypto) and five
programs over pinned npm packages (acorn parsing its own source, react-ssr, semver, picomatch, cookie). uu, 3 rounds;
node moved 1.013 between the runs. semver-many has no "before": at 80a7cd2 its profiled build overflowed the stack in
the native emitter, the bug #64 and #65 fixed.

| program | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| acorn-parse | 7867 → 8774 (1.12) | **2142 → 5093 (2.38)** | 12949 → 12296 (0.95) | **4611 → 11453 (2.48)** |
| splay | 1048 → 1255 (1.20) | 1067 → 1164 (1.09) | 1220 → 1446 (1.19) | 1226 → 2171 (1.77) |
| crypto | 1573 → 1430 (0.91) | 610 → 560 (0.92) | 1906 → 1841 (0.97) | 1395 → 2436 (1.75) |
| deltablue | 3709 → 3241 (0.87) | 3002 → 2301 (0.77) | 4176 → 4017 (0.96) | 2915 → 3799 (1.30) |
| richards | 1777 → 1590 (0.89) | 1402 → 1161 (0.83) | 1770 → 1781 (1.01) | 1231 → 1267 (1.03) |
| react-ssr | 0.95 | 0.96 | 1.01 | 1.06 |
| navier-stokes, picomatch-many, cookie-many | 0.95–0.98 | 0.95–0.99 | 1.00–1.10 | 1.00–1.15 |
| **geometric mean (9)** | **0.979** | **1.031** | **1.020** | **1.332** |

The Octane programs gain where the kernels gain: deltablue's profiled native build 0.77, richards 0.83, crypto 0.92.
Two moves go the other way, and they are the main open result of this integration.

**acorn-parse's profiled builds are 2.4–2.5× slower**, natively and on Wasm. No track had timed this build after its
change: Track C's acorn-parse runs were unprofiled, because the profiled build ran out of memory before #65. Track
A's A/B measured 2009 → 2199 ms on its own branch. The compile records in the timing output show what changed:

| program | profiled native `.so` bytes | × | profiled native compile | × |
|---|---:|---:|---:|---:|
| acorn-parse | 5 137 504 → 8 451 168 | 1.64 | 76 → 187 s (allocate 102 s) | 2.46 |
| splay | 875 680 → 1 911 968 | 2.18 | 12 → 32 s | 2.65 |
| deltablue | 1 388 720 → 2 220 208 | 1.60 | 22 → 49 s | 2.28 |
| richards | 1 110 080 → 1 265 728 | 1.14 | 19 → 23 s | 1.22 |
| react-ssr, crypto, navier-stokes, picomatch-many, cookie-many | | 0.74–0.92 | | 0.76–1.17 |

Unprofiled builds shrank everywhere (crypto 0.69, react-ssr 0.77, acorn-parse 0.88): that is Track A's root stack.
Profiled builds grew where tjs inlining applies.

**Placing the moves.** A bisection along the integration branch's merges was started and then dropped at the user's
request. Its first three points were timed:

| commit | acorn-parse ours-pgo | acorn-parse ours-pgo-wasm | splay ours | splay ours-wasm | splay ours-pgo-wasm |
|---|---:|---:|---:|---:|---:|
| 80a7cd2, main before | 2142 | 4611 | 1048 | 1220 | 1226 |
| 025ff15, + #65 | 2036 | 3985 | 1013 | 1194 | 1302 |
| d69e457, + #62 (B) | 2071 | 4291 | 956 | 1203 | 1250 |
| 9931fdd, + #64 (A) | 2032 | 3797 | 1061 | 1203 | 1259 |
| 874cfa6, + #66 (C) | 5093 | 11453 | 1255 | 1446 | 2171 |

(The first and last rows come from the program runs, not from bisection requests.) So acorn-parse's profiled
regression and splay's unprofiled one both arrive with Track C's merge. For the profiled Wasm builds the mechanism is
Track C's own finding: V8 compiles the larger module inside the timed process (crypto's profiled `.wasm` grew from
2.20 to 2.95 MB on its branch). Natively, acorn-parse's binary is compiled ahead of time, so module size alone does
not explain a 2.4× slower run. The V8 comparison (section 8) suggests where to look: in functions that tjs inlining
grew past mid's 4 000-value caller limit, small runtime helpers stay calls. splay's *unprofiled* builds have no
profile, so no tjs inlining happens there; what in #66 slows them is open. Neither cause was established here.

On bling, the Octane five behave the same way in smaller form: ours 0.940, ours-pgo 0.939, ours-wasm 0.882, and
ours-pgo-wasm 1.049, with splay 637 → 923 ms (1.45) and deltablue 1.12. Bling's before run of the package programs
and its C pair were still waiting for the machine's load to fall when this report was written.

#65's 8 GB heap per build process held on both hosts: every program, semver-many and acorn-parse included, built
on uu and on bling.

## 6. Performance: C

tools/bench, kernels and programs, clang, ours and ctkc, 3 rounds on uu; clang itself moved 0.994.

| | ours | ctkc |
|---|---:|---:|
| after ÷ before, geometric mean over 40 workloads | 0.988 | 0.991 |
| ÷ clang before → after | 1.21 → 1.20 | 1.31 → 1.31 |

Beyond ±4 %: ctkc's embench/st 0.85, slre 0.92 and nbody 0.94; ours' coremark 0.93, embench/nbody 0.92 and
micropython 0.95; ctkc's coremark and kernel/matmul 1.06. Track B found matmul's assembly identical across its runs
while its time moved, and Track A's runs also moved coremark under ctkc by 1.057. C is unchanged within run-to-run
variation, with small gains. That is the expected result. Track B's branch chains and Track A's root-stack change do
little for C, and clang has already reduced C's divisions by constants before `ours` sees the program.

## 7. Compile time

`bench.ts compile-time --rungs react --ics both --workloads programs` measures the unprofiled native compile of
React's ladder rung and of each program, stage by stage. The two sides ran as one pair in CTK-043's new timing format
(one build job plus one item per workload, over the timing slots), both on CPU 15 at load 10–11. The before side used
main's tools with 80a7cd2's compiler. The counts are deterministic: they match an older run of each side exactly.

| rung/react | caches on | caches off |
|---|---:|---:|
| mid values after optimization | 487 173 → 415 433 (0.85) | 306 332 → 220 078 (0.72) |
| machine values | 463 406 → 392 884 (0.85) | 302 335 → 219 204 (0.73) |
| `.so` bytes | 3 886 168 → 2 985 048 (0.77) | 2 017 712 → 1 321 392 (0.65) |
| compileMid ms | 31 211 → 31 497 (1.01) | 10 656 → 9 912 (0.93) |
| allocate ms | 21 051 → 22 119 (1.05) | 4 588 → 4 099 (0.89) |
| allocate's slope over functions ≥ 1 000 values | 1.45 (48) → 1.65 (37) | |

React's compile does less work (15 % fewer values, a 23 % smaller binary) in about the same time. The register
allocator's time per function grows faster with size (slope 1.65), over fewer large functions. Track A measured 1.55
on its own branch. Every program's counts fall (values 0.70–0.94, `.so` 0.45–0.92 with or without caches). Their
milliseconds scatter between 0.53 and 1.64 at that load, which is why the counts are the reliable column. Track A
had found the same: the same tree's compile took 26 s and 49 s in two runs on a loaded uu.

## 8. What each track contributed

**Track A: the root stack and division** (PR #64;
[[PROJECT REPORT - CTK-JS-017 Track A The Root Stack Without Per-Call Zeros and Division by Constants - A Technical Deep Dive|Track A report]]).
apps/js's precise collector finds its roots on a *root stack*: before each call that may collect, a function stores
its live references there. CTK-JS-016 found that most of a cold inline-cache miss path was this traffic: in React, 90
of 114 thousand cold values were root saves, zero stores and reloads. Track A now zeroes a function's reservation once,
at its entry, instead of zeroing unused words before every collecting call (D1). It also gives each root one home word
and drops saves whose word already holds the value (D2). D1 was redesigned during the track. The first version let the
collector clear above the stack top, up to a high-water mark. It kept garbage alive (acorn-parse copied 5.18 M objects
instead of 2.56 M) and was replaced. Track A's intermediate timings in its `sources/` measure that replaced version.
The track also added `i64.mulh_u`/`i64.mulh_s` to mid and every backend, and a Granlund–Montgomery division-by-constant
rule to mid's simplify, which removed the runtime's hand-written `Div10`.

**Track B: branches on combined conditions** (PR #62;
[[PROJECT REPORT - CTK-JS-017 Track B Branches on Combined Conditions - A Technical Deep Dive|Track B report]]).
Both native selectors fused one compare into a branch, but not an `and`, `or` or `select` of compares: nbody's
program had 627 such branches, each materialized as `setcc`/`cset` and tested again. `splitBranches` rewrites
`br (and c1 c2) T F` into `br c1 B F; B: br c2 T F` (and the duals) before selection, on x86-64, AArch64 and RV32.
AArch64 also learned to redo a compare at its branch, as x86-64 did. nbody's profiled ÷ node went 12.41 → 9.14 on uu.

**Track C: calls, inlining and objects** (PR #66;
[[PROJECT REPORT - CTK-JS-017 Track C Polymorphic Direct Calls, Inlining in tjs and Virtual Objects - A Technical Deep Dive|Track C report]]).
A call site with up to four profiled targets dispatches on them with direct calls and a local generic fallback (D3).
Hot calls are inlined by copying the callee's tjs, within V8's bytecode limits of 460 bytes per callee and 920 per
caller (D4). `new F` allocates inline and calls F directly (D6). Objects that do not escape become one SSA value per
key, made real only at a bailout that needs them (D7). For Wasm, nothing is inlined into a caller entered rarely,
because V8 cannot tier up a function that is already running a loop. props and nbody gained most. sched gained only
after ConvertReceiver was lowered inline, which says that its remaining cost is not calls.

**CTK-JS-016's #65** made the program timing possible at all: one build process per program.

## 9. During the integration

- **Q4, mid's `HOT_CALL`** (PR #68). CTK-JS-014 let apps/js mark hot calls so that mid's inliner took larger callees.
  Since Track C, apps/js inlines in tjs and sets no mark; `git grep` found only the definition, its reader and its
  test. They were removed: 34 lines, no generated code change. `test` r3971 passed on both architectures.
- **The timing protocol changed mid-run.** CTK-043's elastic timing was merged and deployed while the compile-time
  requests waited behind the integrate's jobs. The compile-time pair was redone in the new format, which ran each
  side in 10–19 minutes where an old-format request had queued for 105.
- **Timed runs and a full verdict compete.** A timed run keeps uu to 8 of 16 cores and holds back memory-heavy suites
  (torture, xz, micropython). Nine timed runs queued beside r3883 would have delayed it by hours. They were cancelled,
  and resubmitted once its memory-heavy suites had started.

## 10. What V8 showed about the remaining gap

A separate study compared TurboFan with apps/js on sched, props and nbody, phase by phase, with instruction counts per
unit of work ([[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive|V8 comparison report]]).
After Track C, ours-pgo still executes 11–14 times node's instructions on these kernels. The largest share is the
property access itself. Every named access is a run-time inline-cache probe of about 46 instructions with four
dependent loads: 69 % of sched's hot instructions. TurboFan turns the same feedback into a map check and a load at a
constant offset. Its load elimination then removes most map checks (sched 86 → 24, props 52 → 8, nbody 72 → 6) and
many loads. Allocation is no longer part of the gap: both compilers allocate nothing per unit of work on these
kernels. Two of the study's findings bear on section 5. tjs inlining grew `Scheduler.schedule` to 17 000 values, past
mid's 4 000-value caller limit, so small helpers such as `IsClosureOf` and `WriteBarrier` stay calls. And inlined
bodies keep their callee's representations, because the typer runs before inlining.

## 11. What comes next

- **CTK-JS-018 (in progress)** builds the V8 comparison's recommendations. Track 1 adds map checks against run-time
  map cells with constant-offset fields (R1), load elimination in tjs (R2) and map-dispatched polymorphic calls (R3).
  Track 2 adds inline closure checks and an always-inline write barrier (R4), and retyping after inlining (R5).
  Its reports:
  [[PROJECT REPORT - CTK-JS-018 Track 1 Map Checks, Load Elimination and Map-Dispatched Calls - A Technical Deep Dive|CTK-JS-018 Track 1]],
  [[PROJECT REPORT - CTK-JS-018 Track 2 Inline Closure Checks, an Always-Inline Write Barrier and Retyping after Inlining - A Technical Deep Dive|CTK-JS-018 Track 2]].
- **acorn-parse's profiled regression** needs a cause before more inlining lands. The first measurements are
  instruction counts of acorn-parse ours-pgo at 9931fdd and 874cfa6. Then tjs's inline statistics for acorn-parse,
  calls left in its grown functions, and its spill count. R4's always-inline helpers may be the fix; that has to be
  measured.
- **splay's unprofiled slowdown** with #66 has no candidate yet.
- **The division rule on Wasm**: time numstr's and strsearch's Wasm modules with the rule switched off for that
  target.
- **Bling's C pair and package programs' before run**, still queued, complete the AArch64 tables.

## 12. Where to look

- Ticket: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/10/CTK-JS-017--…/`. The design is
  `design-doc/01`. The diaries are `log/02` (A), `log/03` (B), `log/04` and `log/05` (C) and `log/07` (this
  integration); `analysis/01` and `log/06` (the V8 comparison) are on branch `ctk-js-017/v8-compare`.
- Integration data: `sources/integration/`: the verdict (`r3883-verdict.txt`), the timing tables (`timing/uu-kernels.md`,
  `bling-kernels.md`, `uu-programs.md`, `programs-compile.md`, `uu-c.md`), compile time (`compile-time/ct2-compare.md`),
  the bisection (`bisect/bisect.md`), and the PR #67 comment.
- Scripts: `scripts/12-integration-compare.py` (before/after tables from tools/bench JSON),
  `13-wasm-division-opcount.mjs` (division opcodes in a Wasm module), `14-compile-time-counts.py` (compile-time
  counts).
- The PR #67 comment: https://github.com/go-go-golems/compiler-toolkit/pull/67#issuecomment-7637432737.
