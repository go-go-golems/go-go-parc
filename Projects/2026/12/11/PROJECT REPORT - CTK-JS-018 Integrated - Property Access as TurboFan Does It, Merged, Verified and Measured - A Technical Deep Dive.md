---
title: "CTK-JS-018 integrated: property access as TurboFan does it, merged, verified and measured on main"
aliases:
  - CTK-JS-018 integration report
date: 2026-12-11
created: 2026-12-11
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-018i
branch: ctk-js-018/integration-report
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/75
tickets: [CTK-JS-018, CTK-044]
tags: [compiler-toolkit, javascript, inline-caches, load-elimination, speculation, project-report]
status: active
---

# CTK-JS-018 integrated

CTK-JS-018 gave apps/js's speculative compiler the structure TurboFan uses for property access. Before it, every named
property access in profiled code probed an inline cache at run time: it compared the receiver's map with an entry in
the feedback vector, read the entry's handler, and decoded from the handler where the field lives, on every access. No
pass could remove a repeated probe, because nothing the compiler knew at one access carried over to the next. The
ticket's five items replace that. R1 turns a profiled access into a map check and a load or store at an offset fixed at
compile time; R2 is load elimination, a dataflow that removes the checks and loads that repeat what is known; R3
dispatches a polymorphic method call on the receiver's map; R4 inlines the closure check and the write barrier; R5
retypes arithmetic after inlining. Track 1 built R1–R3, Track 2 built R4 and R5, and the coordinator merged both, with
CTK-044's gate changes, as PR #75. This report is the integration: one full verdict on main, one timing of the merged
tree against the main before it, and a reading of the result against what the V8 comparison predicted.

> [!summary]
> - **Kernels, instructions per unit of work (laptop, profiled native build):** sched 1,619 → **363**, props 865 →
>   **222**, nbody 15,120 → **8,600**. Every one is below the design's estimate (450–650, 450–600, 10,000–11,000).
>   node executes 150, 84 and 1,064.
> - **Kernels, time (profiled native build):** sched **0.19×** its earlier time, nbody 0.56, props 0.74 on uu; geometric
>   mean over 16 kernels 0.875 on uu (x86-64) and 0.844 on bling (AArch64). sched went from 14.2 times node to 2.7.
> - **Real programs (profiled native build):** geometric mean **0.780** on uu, 0.727 on bling: richards 0.31, deltablue
>   0.50, acorn-parse 0.66, semver-many 0.73, crypto 0.80. **navier-stokes regresses (uu 1.37 native, 2.07 Wasm; bling
>   1.18, 1.97)**, because its profiled code allocates in its array loops again (1 → 74 collections in the Wasm build);
>   nbody's Wasm build goes from 0 to 858 collections and still gains.
> - **acorn-parse**, CTK-JS-017's 2.4× profiled regression: this ticket recovers about a third of it (uu 4,683 → 3,103
>   ms native, 11,324 → 8,501 ms Wasm); it is still about 1.45× and 1.8× its time before CTK-JS-017 Track C.
> - **Correctness:** one full `integrate` verdict on main, r4168: **all 940 required items pass** on x86-64 and
>   AArch64 (apps/js's tests in both modes, ladder/js, bench-js, bench-js-programs, stress/js-gc). No item failed; the
>   verdict's header reads FAIL only because 56 recommended suites the change does not reach were deferred by the
>   30-minute budget.

## 1. Vocabulary

- **Map.** The runtime's description of an object's layout: which keys it has, where each field lives (in the object
  or in a separate properties store), and whether a field holds a double (Double) or any value (Tagged). Objects that
  received the same keys in the same order share a map.
- **Inline cache.** A small table per access site in the feedback vector: entries of (map, handler). Before this ticket,
  profiled code read the entries at every access and decoded the handler to find the field.
- **Speculative and generic region.** A profiled function is compiled twice into one body. The speculative region
  assumes what the training run saw, behind guards; a failed guard *bails out* to the generic region, which assumes
  nothing, and execution does not return to the speculative region in that invocation.
- **Map check, map cell, claim.** R1's `check_maps o` compares o's map with a *map cell*: a few words in an image array
  that hold a run-time map the runtime validated against the compiler's *claim* (for each key the function uses: an own
  field at offset k with a representation, a prototype constant, an absent key, or a transition). Maps exist only at run
  time in apps/js, so the compiler cannot embed them as TurboFan does; the cell is where a validated map is kept.
- **Load elimination (R2).** A forward dataflow over the speculative region that knows, per object value, which claims
  its map satisfies and, per object and offset, which value the field holds; a check or load that repeats a known fact
  is removed, and one that a loop cannot change moves to the loop's entry (R2c).
- **Instructions per unit.** Executed instructions under valgrind's callgrind at two problem sizes, the difference
  divided by the difference of sizes: the cost of one step of sched, one loop iteration of props, one `advance` of
  nbody. It is a count, not a time, and does not depend on the machine's load.

## 2. What the V8 comparison predicted

CTK-JS-017's comparison ([[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive]])
counted instructions per unit under callgrind for node 22 and for apps/js's profiled build, then read TurboFan's graphs
phase by phase. Its central finding was that the gap on all three kernels is the property access itself:

| kernel | node | ours then | ours ÷ node | largest share of ours |
|---|---:|---:|---:|---|
| sched, one step | 150.3 | 1,776.7 | 11.8 | inline-cache blocks, 69 % of the hot function |
| props, one iteration | 84.1 | 928.0 | 11.0 | inline-cache blocks 42 %; spills 110 |
| nbody, one `advance` | 1,063.5 | 15,365.0 | 14.4 | inline-cache blocks 44 %; 6,123 `mov`s |

TurboFan's load elimination removed 62 of sched's 86 map checks, 44 of props's 52 and 66 of nbody's 72. The report
ranked five findings by their share of the gap and turned them into recommendations R1–R6: split the access (R1),
track maps and fields through the speculative region (R2), dispatch polymorphic calls on the map (R3), keep the small
helpers inline (R4), retype after inlining (R5), and then attack the backend's spills, moves and addressing (R6, a
later ticket). CTK-JS-018's design turned R1–R5 into a cost model (a monomorphic check 9 instructions, a field 2–3, a
Double field read 7) and estimated each kernel's count after each step:

| kernel, unit | before | after R1 | after R1–R3 | after R1–R5 | node |
|---|---:|---:|---:|---:|---:|
| sched, step | 1,776.7 | ~1,000 | ~550–700 | ~450–650 | 150.3 |
| props, iteration | 928.0 | ~720 | ~590 | ~450–600 | 84.1 |
| nbody, advance | 15,365.0 | ~13,200 | ~10,600 | ~10,000–11,000 | 1,063.5 |
| closures, unit | 752.6 | 752.6 | 752.6 | 752.6 | 148.1 |

For the real programs the design expected richards and deltablue (objects and method calls through prototypes, like
sched) to gain most, splay some, navier-stokes and crypto little, and the large package programs (acorn, React, semver,
picomatch, cookie) little, with their code size and compile time to be watched.

## 3. What we got: instructions per unit

The same counting method on the merged tree (Track 2's `t2-01-counts.sh`, laptop, ours-pgo):

| kernel, unit | before | Track 2 alone | Track 1 alone | **integrated** | design estimate | node |
|---|---:|---:|---:|---:|---:|---:|
| sched, step | 1,619 | 1,536 | 428 | **362.9** | 450–650 | 150.3 |
| props, iteration | 865 | 716 | 381 | **222.0** | 450–600 | 84.1 |
| nbody, advance | 15,120 | 15,255 | 8,630 | **8,599.7** | 10,000–11,000 | 1,063.5 |
| closures, unit | 712.6 | 711.6 | — | **700.6** | 752.6 | 148.1 |

("before" is main before the ticket: CTK-JS-017's tracks had already lowered sched and props from the V8 comparison's
1,776.7 and 928.0.)

Three things stand out. First, every kernel landed below the low end of its estimate: sched by 20 %, props by more than
half, nbody by 14 %. The cost model priced the checks that remain after R2 from a simulation of R2 on the old tjs; the
built R2 with loop hoisting removed more of them, and R3's dispatch handed mid's inliner a direct call in each arm.
Second, the two tracks compose better than they add. R5 alone took props from 865 to 716 together with R4. After R1 and
R2, the reloads of `acc.x` and `acc.y` that used to separate the inlined `step`'s int32 sums from the caller's
untagging are gone, so R5's rules match more of the arithmetic: the integrated props is 222, 159 fewer than Track 1
alone. Third, closures does not move: its gap with node is context and closure allocation, as the design said, and no
item touched it.

What remains against node is 2.4× on sched, 2.6× on props and 8.1× on nbody. Those are the parts the V8 comparison put
below mid: spills, moves and the 32-bit address computation at every field access (R6).

## 4. What we got: time

### 4.1 Kernels

Times are medians of five rounds on uu (Ryzen 9 3950X, Zen 2) and three on bling (GB10, Cortex-X925), each workload
timed in one item on one reserved CPU, before (c028429) and after (16787a1). After ÷ before:

| kernel | uu ours-pgo | uu ours-pgo-wasm | bling ours-pgo | bling ours-pgo-wasm |
|---|---:|---:|---:|---:|
| sched | 4,130 → 789 ms (**0.19**) | 0.32 | 1,577 → 329 ms (**0.21**) | 0.37 |
| nbody | 3,123 → 1,748 ms (**0.56**) | 0.91 | 1,287 → 728 ms (**0.57**) | 0.81 |
| props | 5,032 → 3,739 ms (**0.74**) | 0.91 | 2,343 → 1,706 ms (**0.73**) | 0.92 |
| arrays | 0.91 | 0.90 | 0.91 | 0.84 |
| strbuild | 0.93 | 0.89 | 0.90 | 0.94 |
| closures | 0.99 | 0.89 | 0.97 | 0.99 |
| collatz | 1.27 | 1.00 | 0.95 | 1.00 |
| fib | 1.08 | 1.04 | 1.00 | 1.00 |
| strsearch | 1.10 | 1.03 | 1.01 | 1.01 |
| numstr | 1.05 | 1.08 | 1.03 | 1.04 |
| geometric mean (16) | **0.875** | **0.919** | **0.844** | **0.913** |

The unprofiled builds do not move (geometric means 0.997 and 1.022 on uu, 1.000 and 1.004 on bling): every item of
this ticket works on profiled, speculative code. Against node, the profiled native build went from 1.20× node's time
to 1.03× on uu (geometric mean) and from 1.05× to 0.88× on bling.

The time ratios are smaller than the count ratios for props (0.74 against 222 / 865 = 0.26). props's timed size makes
its accumulator `t` leave the int32 range at iteration 4,660,587 of 40,000,000; the training run (20,000 iterations)
never sees that, so the guard fails once and 88 % of the timed run executes the generic region, which this ticket does
not change. That is a property of the benchmark's size against its training size; the speculative loop itself executes
3.9 times fewer instructions.

**The rises on uu are not executed work.** Track 1 had seen collatz 1.31, fib 1.11, strsearch 1.08 and numstr 1.07 in
its own uu runs; they repeat here (1.27, 1.08, 1.10, 1.05). Counted on the laptop, fib executes 1,970,634,476
instructions before and 1,970,634,035 after, and collatz's profiled build 1,306,297,684 and 1,297,301,145. fib's
assembly differs in 43,048 of 93,265 lines, and every difference is of one kind: an image address shifted by 8 to 40
bytes (`cmp eax, 164960` → `164968`) or a runtime function renumbered by one (`call __ctkw_f195` → `__ctkw_f196`),
because the ticket adds runtime functions and image words (map cells, `FillMapCell`). On bling the same builds show fib
1.00, collatz 0.95, strsearch 1.01. The rises are code and data placement on uu's Zen 2, not the compiler doing more.

### 4.2 Real programs

uu, three rounds, after ÷ before:

| program | ours-pgo | ours-pgo-wasm | unprofiled ours | bling ours-pgo | bling ours-pgo-wasm |
|---|---:|---:|---:|---:|---:|
| richards | 1,162 → 365 ms (**0.31**) | 1,283 → 670 (0.52) | 0.95 | 0.25 | 0.52 |
| deltablue | 2,339 → 1,172 (**0.50**) | 3,469 → 2,109 (0.61) | 1.01 | 0.41 | 0.59 |
| acorn-parse | 4,683 → 3,103 (**0.66**) | 11,324 → 8,501 (0.75) | 1.00 | 0.66 | 0.75 |
| semver-many | 12,843 → 9,393 (0.73) | 18,298 → 10,489 (0.57) | 0.96 | 0.66 | 0.61 |
| crypto | 559 → 447 (0.80) | 2,270 → 2,157 (0.95) | 1.01 | 0.79 | 1.00 |
| splay | 0.97 | 0.97 | 0.95 | 0.98 | 1.02 |
| react-ssr | 0.98 | 1.01 | 0.96 | 0.99 | 1.02 |
| picomatch-many | 1.03 | 1.03 | 0.97 | 1.03 | 1.03 |
| cookie-many | 1.02 | 1.02 | 0.99 | 1.00 | 1.03 |
| **navier-stokes** | 378 → 518 (**1.37**) | 790 → 1,637 (**2.07**) | 1.00 | **1.18** | **1.97** |
| geometric mean (10) | **0.780** | **0.880** | 0.979 | **0.727** | **0.886** |

The prediction held where it was specific: richards and deltablue, the two programs shaped like sched, gain most
(richards from 6.4× node to 2.0× on uu, 1.3× on bling). It was too modest for the package programs: acorn-parse and
semver-many gained 27–34 % natively and semver-many 39–43 % as Wasm, where the design expected little. splay, which the
design expected to gain some, does not move. Both hosts agree on every program to within a few percent.

**acorn-parse.** CTK-JS-017's integration found acorn-parse's profiled builds 2.4× slower after Track C's inlining in
tjs (on uu 2,142 → 5,093 ms native, 4,611 → 11,453 ms Wasm), with the cause not established. This ticket takes the
profiled native build 4,683 → 3,103 ms and the Wasm build 11,324 → 8,501 ms on uu, and the same 0.66 and 0.75 on bling.
Against CTK-JS-017's runs before Track C it is still about 1.45× (native) and 1.8× (Wasm) slower on uu, and 1.53× and
1.84× on bling; those are different runs, so the factors are approximate. The cause of the remainder is still open.
CTK-JS-017's other two profiled-Wasm regressions are unchanged by this ticket: splay 0.97, crypto 0.95.

**navier-stokes** regresses on both hosts, and the cause is partly known. Counted on the laptop, its profiled native
build executes 6.65 billion instructions before and 8.11 billion after (+22 %). By function:

| function | before | after |
|---|---:|---:|
| `lin_solve` | 4,196 M | 4,039 M |
| `project` | 588 M | **1,438 M** |
| `advect` | 644 M | 641 M |
| `addFields` | 215 M | **426 M** |
| libc `memset` | — | **317 M** (452 calls from the runtime) |

`project` and `addFields` are loops over plain arrays of doubles:

```js
function addFields(x, s, dt) { for (var i = 0; i < size; i++) x[i] += dt * s[i]; }
// project:
u[++currentPos] -= wScale * (p[++nextPos] - p[++prevPos]);
```

The Wasm builds report the module's collection count, and it gives the reason. navier-stokes's profiled Wasm build
collects **74 times where it collected once**, and nbody's **858 times where it collected never**; no other
workload's count changed. The profiled code of these two programs allocates in its hot loops again, where CTK-JS-015's
in-place boxes had made nbody allocation-free (the V8 comparison counted 0 bytes per `advance`). The `memset` calls in
the native build fit the same picture: the collector clearing space. nbody still gains, because R1–R5 remove far more
work than the allocation costs; navier-stokes has almost no named-property work to remove, so it only pays. Which of
R1's stores, R2's forwarding of loaded doubles or R5's retyping introduces the allocation is not established; the
design's `store_field` makes "a new box when the field holds a Smi and v is another number", which is one candidate
for nbody.

### 4.3 Code size and compile time

React's native compile (the `rung/react` program, inline caches on), uu, one run per side at load 10–17:

| | before | after |
|---|---:|---:|
| optimized mid values | 415,433 | 426,849 (1.03) |
| machine values | 392,884 | 396,844 (1.01) |
| `.so` bytes | 2,985,048 | 3,017,896 (1.01) |
| compileMid, ms | 31,251 | 26,919 (0.86) |
| allocate, ms | 17,352 | 16,958 (0.98) |
| allocate's slope over functions of ≥ 1000 values | 1.54 (37 functions) | 1.58 (37) |

The size grows 1–3 %, from R4's always-inline write barrier, as Track 2 measured (+1.1 % binary, +2.7 % mid values;
the barrier stays always-inline). Compile time does not move beyond a single loaded run's noise. The other programs'
counts grow 0–3 %.

## 5. Correctness

The integrated tree had one `integrate` request, r4168, against c028429 with the three parts' heads, native engines
only, on uu (x86-64) and bling (AArch64):

```
FAIL  integrate ctk-js-018/integration-report (r4168) on tree a572bb685d05ae78 after 88:48: 7188 items, 2168 run, 0 shared, 30 already proven, 4990 deferred (budget)
ledger: 940 required items: 940 passed, 0 known failures (suites that allow them); 6248 recommended or diagnostic
```

Every required item passed on both architectures: apps/js's tests (551 with checks on, 680 with checks off), the JS
ladder (interpreter, mid, Wasm and native tiers, 7 programs each), bench-js (17 kernels per build) and bench-js-programs
(11 programs per build, every build's output checked against node's), stress/js-gc (126), the gate's own tests (279)
and the type-checks. Among the recommended suites, the Wasm spec suites natively on AArch64 (v1 18,830, v2 52,811, eh
205), apps/c's and apps/wasm's tests and the C benchmarks ran and passed.

No item failed. The header reads FAIL because a `pr`-shaped verdict lists each recommended suite it did not reach
within its 30-minute budget as a failure with "0 of N items; N deferred": 56 suites, the other packages' tests, the C
corpora and the twelve real-world C programs. The budget ran out because the timing requests held uu's timing groups
and memory during the verdict, and one apps/js test file (`guarded-wrong.test.ts`, under TK_CHECKS) needed a second
attempt on x86-64 after it reached its time allowance at 1,377 s (it passes in 1,042 s on bling). None of the deferred
suites is reached by this change, which touches apps/js and tools/gate only; the repository's rule is that JS work that
does not change mid or a shared lowering does not need the real-world C suites. GitHub Actions on main after the merge
passed (`test` and `gb-firmware`).

## 6. Prediction against result, item by item

| item | the V8 comparison and the design predicted | measured |
|---|---|---|
| R1 + R2 + R2c | probes replaced by constant-offset fields, most checks removed: sched ~550–700, props ~590, nbody ~10,200 | Track 1 alone: sched 428, props 381, nbody 8,630; below every estimate |
| R3 | sched's 6 `IsClosureOf` calls and the `.run` probe gone, about −150 | no `IsClosureOf` call left per step; part of sched's 428 |
| R4 | sched −25, props −19, closures 0 | Track 2 alone: sched −83, props −51 (without R3, R4 also removes the closure calls); closures −1 |
| R5 | props −50 to −60 per iteration | Track 2 alone −98; after R2, −159 (381 → 222) |
| real programs | richards and deltablue gain most; splay some; navier-stokes and crypto little; packages little | richards 0.31, deltablue 0.50, as predicted; packages gained more than predicted (acorn 0.66, semver 0.73); splay did not move; navier-stokes lost (1.37, 2.07) |
| code size | to be watched; R4 a risk | React +1 % `.so`, +3 % mid values |

The V8 comparison's diagnosis was right: once the per-access probe and the repeated checks were gone, sched's time fell
by a factor of five and its count by 4.5, which is what the 69 % share of inline-cache blocks in its hot function
implied. The comparison could not predict the cost on array code, because none of its three kernels stores doubles into
arrays, and the allocation that came back in nbody does not show in an instruction count of nbody that is still 44 %
lower.

## 7. During the integration

- CTK-044's redeploy of the gate restarted the server a minute after the first `integrate` client connected; the client
  finished its uploads and then waited on a dropped connection. The server's log on uu (`SIGTERM: saving state and
  stopping`) showed it, and the second submission went through as r4168. The new gate's `hosts` line ("CPU wait N % on
  the gate's CPUs (host PSI M %)") was already in place at the start.
- Timing used CTK-043's elastic format on uu: one build job per request and one item per workload, spread over CPUs
  15, 11 and 7. The two kernel requests (17 items each) took 16–17 minutes and the program requests 33. bling has no
  timing slots in the gate, so its runs went through CTK-JS-017's detached script, one after another under bling's
  timing lock; the after-kernels run waited half an hour for the verdict's AArch64 jobs to bring bling's load under 1.5.
- No bisection was run, as the user asked; the navier-stokes and acorn-parse findings are what counts and collection
  counts show.

## 8. What comes next

1. **The allocation in navier-stokes and nbody.** Count allocations per unit on both trees (CTK-JS-017's
   `v8c-09-alloc-count.ts`), find the op in `project`'s and `advance`'s tjs that allocates, and restore in-place
   stores. It is the one regression the ticket leaves.
2. **props's remaining check and its benchmark size.** The virtual `Point`'s `addition_guard` counts as a transition of
   unknown objects in `maps.ts`, so R2c does not hoist props's one check per iteration; and the timed size's int32
   overflow sends 88 % of the run to the generic region (S7: stop narrowing a site after one recompile).
3. **R6, below mid.** The remaining 2.4–8.1× against node's instruction counts is spills, moves and address
   arithmetic, which the V8 comparison located and this ticket did not touch.
4. **acorn-parse's remaining 1.45–1.8×** from CTK-JS-017 Track C.

## 9. Where to look

- Ticket `ttmp/2026/12/11/CTK-JS-018--…/` in the repository: the design (`design-doc/01-property-access-as-turbofan-does-it.md`),
  the diaries (`log/02-track-1-build-diary.md`, `log/03-track-2-diary.md`, `log/04-integration-diary.md`), the timing
  tables (`sources/integration/timing/uu-kernels.md`, `uu-programs.md`, `bling-kernels.md`, `bling-programs.md`,
  `gc-counts.md`), the compile counts (`sources/integration/compile-time/ct-compare.md`), the laptop counts
  (`sources/integration/laptop-counts-integrated.txt`, `timing/laptop-fib-collatz-ir.txt`,
  `timing/laptop-navier-stokes-ir.txt`), and the scripts `scripts/i-01`–`i-04`.
- Code: `apps/js/src/access.ts` and `layout.ts` (R1), `maps.ts` (R2, R2c), `whole.ts` (`speculateWhole`'s pass order,
  R1, R2, then R5; R3's dispatch; R4's `closure_is` lowering), `retype.ts` (R5), `apps/js/runtime/ics.rtq`
  (`FillMapCell`).
- Reports: [[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive]],
  [[PROJECT REPORT - CTK-JS-017 Integrated - Six Follow-ups Merged, Verified and Measured Together - A Technical Deep Dive]],
  [[PROJECT REPORT - CTK-JS-018 Track 1 Map Checks, Load Elimination and Map-Dispatched Calls - A Technical Deep Dive]],
  [[PROJECT REPORT - CTK-JS-018 Track 2 Inline Closure Checks, an Always-Inline Write Barrier and Retyping after Inlining - A Technical Deep Dive]].
