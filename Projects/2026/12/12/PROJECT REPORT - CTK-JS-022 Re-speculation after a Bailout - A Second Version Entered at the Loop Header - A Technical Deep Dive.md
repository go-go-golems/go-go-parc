---
title: "CTK-JS-022: re-speculation after a bailout, a second version entered at the loop header"
aliases:
  - CTK-JS-022 report
date: 2026-12-12
created: 2026-12-12
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/respeculate
branch: ctk-js-022/respeculate
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/82
tickets: [CTK-JS-022]
tags: [compiler-toolkit, javascript, speculation, deoptimization, osr, project-report]
status: active
---

# CTK-JS-022: re-speculation after a bailout

apps/js compiles JavaScript ahead of time. Given a profile of a training run, it speculates: a value the training run
only ever saw as a small integer is computed as an int32, and a *guard* checks that this stays true. When a guard fails,
the function *bails out* into its *generic region*, a second copy of its body compiled without assumptions, and stays
there until the function returns. For a function that is called often this costs little, since the next call starts in
fast code again. For a function that is called once and loops for the whole program, one failure makes the rest of the
program slow. This report explains how that was repaired without any compilation at run time.

> [!summary]
> - A bailout in a long loop now finishes the current iteration in generic code and then enters a **second compiled
>   version** of the function at the loop header, whose int32 assumptions are widened to numbers.
> - **props runs in 0.145 of its time** (3,766 → 545 ms on uu; 13.3 → 1.93 times node). **navier-stokes runs in 0.746.**
>   The other workloads' geometric means are unchanged within 2 %.
> - The real programs mostly suffer from a different problem, found by counting: short functions that bail out on
>   **every** call, 6.2 million times in acorn-parse. This work does not address it.
> - Not merged. The final verdict is the integration run over all open tickets.

## The problem: one overflow, 35 million slow iterations

The benchmark props adds five small numbers to a running total in each of 40 million iterations, and truncates the total
to 32 bits with `| 0`. Its training run has 20,000 iterations, and no partial sum leaves the int32 range. In the timed run,
the first addition overflows at iteration 4,660,587. The overflow is rare: that addition overflows seven times in the
whole run, and the truncation brings the total back into range immediately. But the first of the seven sent the remaining
88 % of the run to the generic region, at 1,624 instructions per iteration instead of about 220.

Counting every failed guard at the timed sizes separated three situations:

| situation | where | cost |
|---|---|---|
| one long call meets one surprise | props, gcd, navier-stokes's loops | the rest of that call |
| a short function fails on every call | acorn-parse 6.2 M, cookie-many 800 k, react-ssr 572 k, semver-many 234 k, deltablue 203 k | part of each call |
| one failure as the program ends | most kernels | none |

## What V8 does

V8 meets the same overflow. Its trace of props shows it compile `run`, fail, and compile again, twice. After a failure
the interpreter continues the loop and records that the addition now produces a *Number* instead of a small integer. The
loop is still hot, so V8 compiles a new version and enters it in the middle of the running call, at the loop header.
That entry is *on-stack replacement* (OSR). The final version adds in float64 and truncates at the end.

Two parts of this carry over to a compiler that cannot run at run time: widen the assumption, and enter at the loop
header. The third does not: V8 learns which assumption failed. We compile the second version beforehand, so it widens
all int32 assumptions.

## How it works

```mermaid
flowchart LR
  A["v1: fast loop, int32 guards"] -->|guard fails| B["generic region:<br/>rest of this iteration"]
  B -->|loop header| C["call run#osr1 with<br/>the loop's live values"]
  C --> D["v2: fast loop, numbers"]
  D -->|guard fails| E["v2's generic region"]
  D -->|loop ends| F["return run's result"]
```

The second version is a **separate function**, and that is the important choice. The optimizations that make speculative
code fast (inlining, removing allocations, load elimination) work on the blocks a function's entry reaches. A second
version entered at the failing instruction would lie outside those blocks and get none of them. A function whose *entry*
is the loop header gets all of them with no change to any pass. In props the second version costs 220.0 instructions
per iteration, the same as the first.

Correctness rests on what is passed. At a loop header the generic region holds exact JavaScript values. The new version
takes them as parameters and converts them: a widening conversion is exact, and a narrowing one is itself a guard, which
continues in the new version's generic region with the values as they were passed. The second version never calls a
third, so a call runs at most two speculative versions.

A loop gets a version when its training run took at least 1,000 iterations per call. One restriction came from building
it. If an inner loop uses a value that its enclosing loop computes, the second version would define that value twice, once
as a parameter and once in the enclosing loop it also contains, with nothing to join them. Such headers are skipped; the
enclosing loop's header serves instead.

## Results

Both builds were timed in one request on uu (3 rounds, run time without startup), before main's latest merges:

| | before | after | after ÷ before | × node, before → after |
|---|---:|---:|---:|---|
| props | 3,766 ms | 545 ms | **0.145** | 13.3 → 1.93 |
| navier-stokes | 514 ms | 383 ms | **0.746** | 3.02 → 2.25 |
| gcd | 338 ms | 324 ms | 0.957 | 0.62 → 0.60 |
| 16 kernels, geometric mean | | | 0.885 (0.998 without props) | 1.26 → 1.11 |
| 10 programs, geometric mean | | | 0.984 (1.015 without navier-stokes) | 5.46 → 5.37 |

closures ran 14 % slower and collatz 17 % faster, steadily, although neither enters its second version. Placement in
the larger binary may be the cause; that was not checked. React's compiled library grew by 4.8 % (2,720,576 → 2,851,824
bytes).

## What the verification found

The ticket's checkpoint failed 21 of 927 items, and neither cause was the new code. Twenty were recorded totals of the
test corpus ("110 functions, expected 109") that had to count the new test program; leaving that program out gives the old
totals exactly. One was a garbage-collector stress test stopped at its 600-second limit. Its program is compiled without
a profile, so it has no second version, and its intermediate code is identical before and after the change. The same test
took 276 to 514 seconds in the day's other runs, which is close to its limit.

## Open questions

- **Failures on every call.** A whole-function second version chosen at the next call, inline-cache fallbacks for failed
  map checks, or feeding the failure counts back into the compile should be compared. The real programs have the most to
  gain here.
- **Which loops deserve a version.** Most kernels now carry one they never enter.
- **The stress test's time limit** needs a decision of its own.

## Where to read more

In the repository, under `ttmp/2026/12/11/CTK-JS-022--…/`: the full design report (`design-doc/01-re-speculation-after-a-bailout.md`),
the diary (`log/01-diary.md`) and every script (`scripts/`). The code is `apps/js/src/whole.ts` (`osrLoops`, `wholeFunction`,
`osrCall`) and `apps/js/src/narrow.ts` (`widenInt32`); the test is `apps/js/test/respeculate.test.ts`.
