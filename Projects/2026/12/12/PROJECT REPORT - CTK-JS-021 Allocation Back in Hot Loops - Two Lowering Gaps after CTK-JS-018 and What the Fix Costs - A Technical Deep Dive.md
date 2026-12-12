---
title: "CTK-JS-021: allocation back in the hot loops of navier-stokes and nbody, two lowering gaps, and what the fix costs"
aliases:
  - CTK-JS-021 report
date: 2026-12-12
created: 2026-12-12
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-021-alloc
branch: ctk-js-021/alloc-regression
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/81
tickets: [CTK-JS-021, CTK-JS-018]
tags: [compiler-toolkit, javascript, allocation, speculation, elements-kinds, project-report]
status: active
---

# CTK-JS-021: allocation back in the hot loops

apps/js compiles JavaScript ahead of time, using the profile of a training run to decide which types to expect. CTK-JS-018 rebuilt its property access along the lines of V8's optimizing compiler and made most programs faster ([[PROJECT REPORT - CTK-JS-018 Integrated - Property Access as TurboFan Does It, Merged, Verified and Measured - A Technical Deep Dive]]). Two numeric programs began allocating in loops that had allocated nothing. This report explains the two causes, the fix, what V8 does with the same code, and a slowdown the fix brings to a third program.

> [!summary]
> - **nbody:** a rule that avoids boxing a double that is only stored did not list CTK-JS-018's two new store operations.
> - **navier-stokes:** storing the integer 0 into an array of doubles had become a bailout into unoptimized code, which boxes every double.
> - **Result:** collections return to 1 and 0. Against main, navier-stokes' profiled builds take 0.66× (native) and 0.53× (Wasm) of the time, nbody's 0.57× and 0.48×.
> - **Cost:** crypto's profiled builds become slower, 1.16× native and 1.33× Wasm. This is open.
> - **Update, later on 2026-12-12:** crypto's cause was measured and fixed on a follow-up branch; see the last section. The explanation by code size given below was wrong.
> - **Status:** PR #81 was merged into main on 2026-12-12 (b1550ba) without a passing gate verdict of its own: its checkpoint was cancelled unfinished, and the final verdict comes from the integration run of all open tickets.

## Background

A JavaScript number in apps/js is either a **Smi**, a small integer held directly in a word, or a **HeapNumber**, a 16-byte heap object (a "box") holding a double. Keeping doubles out of boxes is what makes numeric loops fast. New objects go into a 4 MiB space that is collected when it fills, so the collection count measures allocation: nbody's 858 collections over 3,000,000 time steps are about 1,150 bytes, or 70 boxes, per step.

A profiled function has a **speculative region**, which assumes the types the training run saw, and a **generic region**, which assumes nothing and keeps numbers as tagged values. When an assumption fails, the code **bails out** into the generic region and stays there until the function returns.

Arrays have an **elements kind**. Some hold tagged words, others hold raw doubles. Writing a double into an array of raw doubles allocates nothing.

## The two causes

```mermaid
flowchart TD
  A["nbody: a.x += dt * a.vx"] --> B["split by CTK-JS-018 into<br/>check_maps + store_field"]
  B --> C["store_field is not in the<br/>'do not box a stored double' rule"]
  C --> D["a new box for every field store"]
  E["navier-stokes: p[i] = 0<br/>p holds doubles"] --> F["the training run saw only integers stored here,<br/>so a double array is a miss"]
  F --> G["CTK-JS-018 made that miss a bailout"]
  G --> H["the generic region boxes every double"]
```

### nbody: a rule that did not know the new operations

The lowering skips boxing a double whose only uses are stores, and hands the store the raw value. A field that holds doubles already owns a box, and the store writes into it. The rule identified stores by operation name, `named_store` and `keyed_store`. CTK-JS-018 replaced many named stores with `store_field` and `store_transition`, which the rule did not list. Each such store made a box, copied the number out of it, and dropped it.

### navier-stokes: a profile fact that described the wrong thing

Each array access carried a flag saying whether to handle arrays of doubles inline, set when the training run saw a double loaded or stored at that place. `p[i] = 0` only ever stores an integer, so its flag was off, although `p` is an array of doubles. That used to cost a runtime call. CTK-JS-018 turned the miss into a bailout, so the rest of the function ran generic code.

The stored value says nothing about the array it goes into, so the flag could not be right. The interpreter that records the profile has no elements kinds either.

## The fix

- `storedAt` in `apps/js/src/whole.ts` now includes `store_field` and `store_transition`.
- `lowerKeyedLoad` and `lowerKeyedStore` in `apps/js/src/ics.ts` handle every fast elements kind inline, and the flag is deleted.

Real misses, such as an index out of bounds or a hole, still bail out.

## What V8 does

A trace-repl capture of the ticket's test program shows no `Allocate` node in V8's final graph of any of its loops. For `p[i] = 0`, V8's feedback records the array's map, which includes its elements kind, so it emits a store of the double constant 0. For a double field it writes into the field's box. V8 knows the array's kind from feedback. We find it at run time, which is correct, but adds code at every access.

## Results

uu, request r4384, 3 rounds, medians. The earlier columns are CTK-JS-018's own runs.

| profiled build | before CTK-JS-018 | main | CTK-JS-021 | ÷ main |
|---|---:|---:|---:|---:|
| navier-stokes, native | 378 ms | 518 ms | 342 ms | 0.66 |
| navier-stokes, Wasm | 790 ms | 1,637 ms | 863 ms | 0.53 |
| nbody, native | 3,123 ms | 1,748 ms | 996 ms | 0.57 |
| nbody, Wasm | 2,057 ms | 1,879 ms | 896 ms | 0.48 |
| crypto, native | 559 ms | 447 ms | 518 ms | **1.16** |
| crypto, Wasm | 2,270 ms | 2,157 ms | 2,862 ms | **1.33** |

Elsewhere there is no general gain. The profiled builds' geometric means against main are 0.992 (native) and 0.997 (Wasm) over 16 kernels, and 1.032 and 1.042 over 10 programs. Without splay, which slowed in every build including node, the programs are at 0.983 and 1.007. navier-stokes' Wasm build is still 9 % slower than before CTK-JS-018.

**crypto's slowdown is real.** Its native rounds went from 447, 447, 447 to 518, 521, 518 ms on the same CPU, while its unprofiled builds did not move. The likely reason is the double path now present at its integer-array accesses: its binaries grew 2.3 % and 5.2 %. No profile of crypto has confirmed that. acorn-parse (1.13 and 1.21) and deltablue's Wasm build (1.17) also rose, with less certainty.

## Testing

`apps/js/test/inplace.test.ts` runs a small program containing both patterns with a collection at every allocation, so the collection count is the allocation count: 247 with the fix, 40,247 on main.

The branch has no passing gate verdict of its own. The last checkpoint, r4505, was cancelled on purpose with 804 of 927 items passed, none failed, and 123 not run, all of them apps/js tests on x86-64. GitHub Actions passed on the last commit that changed code or tests.

## Open questions

- **crypto.** The candidate is to keep stores inline and send double arrays at untrained *load* sites to a cold runtime call, without a bailout. It has to be measured on crypto, acorn-parse and navier-stokes together, because navier-stokes needed the load change to go from 13 collections to 1.
- **Elements kinds in the profile**, as V8 has them, would give each access only the kinds it saw.

## Lessons

- When a new operation takes over from an old one, every rule that matches the old one by name may miss it. Comparing collection counts per workload found this case.
- A local count on the two affected programs was not evidence about the others. The design had assumed the extra inline code was harmless, and the full timing run showed it was not.

## Project documents

In `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`, under `ttmp/2026/12/11/CTK-JS-021--…/` on the PR's branch: the full design report (`design-doc/01-…`), the diary (`log/01-diary.md`), numbered scripts (`scripts/`) and the timing tables (`sources/timing/`).

## Update: crypto, measured and fixed

Counting instructions showed crypto's profiled native build executing 20 % more with PR #81 (7.46 G to 8.97 G), all in loops over arrays of small integers. Code size was not the reason, and neither were the stores. The cost came from each load's new path for doubles: it allocates a box and then **returns into the loop**. A rare path that leaves the loop, as a bailout does, costs nothing. One that calls or allocates and comes back costs the loop even when it never runs, probably because the compiler must assume memory has changed and reads the array's map, elements and length again.

The fix (5c15b73, branch `ctk-js-021/crypto`) applies to loads that bail out on a miss and whose training run saw no double. If the value is read only as an integer, a double that is a whole number is converted in place and any other bails out, which its integer check would have done anyway. If it is read as any value, a cold runtime call fetches it.

| profiled native build, instructions | before PR #81 | PR #81 | fix |
|---|---:|---:|---:|
| crypto | 7.46 G | 8.97 G | 7.57 G |
| navier-stokes | 8.11 G | 5.84 G | 5.82 G |
| nbody | 25.62 G | 14.39 G | 14.24 G |
| acorn-parse | 26.14 G | 26.14 G | 26.14 G |

acorn-parse's slower time above was therefore not extra work. The fix has been counted on native builds only. Its time, and the Wasm builds, are for the integration run to show.
