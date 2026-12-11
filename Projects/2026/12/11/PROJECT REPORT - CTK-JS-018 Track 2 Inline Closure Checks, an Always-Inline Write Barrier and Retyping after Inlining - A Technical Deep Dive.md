---
title: "Inline closure checks, an always-inline write barrier and retyping after inlining: CTK-JS-018 Track 2"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-018t2
branch: ctk-js-018/track-2
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/73
tickets: [CTK-JS-018]
tags: [compiler-toolkit, javascript, inlining, representation-selection, project-report]
status: open
---

# Inline closure checks, an always-inline write barrier and retyping after inlining

apps/js compiles JavaScript ahead of time, and with a profile from a training run it compiles each function
speculatively: the compiled code assumes what the profile saw, behind guards, and a guard that fails *bails out* to a
generic copy of the function. CTK-JS-017's comparison of V8 with apps/js on three kernels
([[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive]]) found, among larger
costs, two small runtime helpers that stayed calls in the hottest functions (`IsClosureOf` and `WriteBarrier`), and
inlined callees that kept the representation they were typed with on their own, so that a caller boxed a double and
untagged it again as an int32 at every return.

CTK-JS-018 is the ticket that gives apps/js property access as TurboFan does it. Its design has five items, R1 to R5.
Track 1 builds R1 to R3 (map checks with constant offsets, load elimination, map-dispatched calls,
[[PROJECT REPORT - CTK-JS-018 Track 1 Map Checks, Load Elimination and Map-Dispatched Calls - A Technical Deep Dive]]).
This report is Track 2: R4, the closure check and the write barrier inline, and R5, retyping after inlining. Both are
changes to apps/js alone; `packages/mid` does not change.

> [!summary]
> - **R4:** `closure_is` is lowered inline (a Smi test, the map's instance type, a compare of the `shared` word), the
>   `IsClosureOf` builtin is gone, and `WriteBarrier` is marked always-inline where it is defined.
> - **R5:** `retype.ts`, four local rules and one that moves values only bailout states use into the resume blocks:
>   an inlined int32 sum the caller untags becomes a checked int32 add, one it truncates a wrapping add.
> - **Instruction counts (laptop, per unit, origin/main → Track 2):** sched 1,619.0 → 1,536.0, props 865.1 → 716.0,
>   closures 712.6 → 711.6, nbody 15,120.0 → 15,255.0. The design estimated sched −25 (R4 with R3), props −69 to −79.
> - **uu timing does not follow the counts:** props 5,038 → 6,016 ms although 88% of its timed run is a generic region
>   that executes exactly the same 2,156.8 instructions per iteration on both trees; sched's two after-runs of the
>   same code differ by 14%. Q5 holds: React's binary grows 1.1%, its native compile time within noise.

## 1. Vocabulary

- **tjs** is apps/js's typed IR: SSA on blocks with parameters, JavaScript operations still named, values in
  representations (`int32`, `float64`, `bit`, `tagged`). It is lowered to mid, the toolkit's IR, and from mid to Wasm
  or native code.
- **Speculative region, generic region, resume block.** A profiled function has both regions in one tjs function. A
  guard names a `bailout_state`, the list of values the generic region needs; when the guard fails, control goes to the
  state's *resume block*, a cold block whose parameters are those values, which jumps into the generic region. The
  invocation never comes back to the speculative region.
- **Inlining in tjs** (CTK-JS-017 D4) copies a hot callee's whole tjs into its caller, speculative and generic region
  both. mid has its own inliner, which runs later, on mid, with a limit on the caller's size.
- **`closure_is x {F}`** is the guard of a call's dispatch on its profiled targets (CTK-JS-017 D3): whether x is a
  closure of the program's function F. Every closure of F shares F's `SharedFunctionInfo`, so the test is on that.
- **`WriteBarrier(slot)`** marks the card of a field when a tagged value is stored into an object in the image (the
  heap's initial, read-only-to-the-collector part): an unsigned range compare and, inside the range, a byte store.

## 2. R4: two helpers that stayed calls

### 2.1 Why they were calls

Both helpers were tiny and both were inlined by mid's inliner into small functions. They stayed calls in the functions
that mattered because mid's inliner stops growing a caller past `MAX_CALLER = 4,000` values, and sched's hot function
after tjs inlining has about 17,000. analysis/01 counted 6 `IsClosureOf` calls (102 instructions inside them) and 3.33
`WriteBarrier` calls per sched step, and one `IsClosureOf` call per props iteration.

### 2.2 `closure_is` inline

The lowering is in `apps/js/src/whole.ts`'s `lowerWholeBody`, beside the inline `ConvertReceiver` that CTK-JS-017 added:

```ts
else if (k === 'closure_is') {
  const x = a(0);
  const done = rt.label('closure_is', ['i32']);
  const object = rt.label('closure_object');
  const fn = rt.label('closure_function');
  const no = rt.label('closure_not');
  rt.branch(rt.isSmi(x), no, object);
  rt.bind(object);
  const { first, last } = runtimeClass('JSFunction').types;
  const type = rt.loadInt32Field(rt.loadMap(x), fieldOffset('Map', 'instanceType'));
  rt.branch(first === last ? b['i32.eq'](type, rt.int32(first)) : rt.inRange(type, first, last), fn, no);
  rt.bind(fn);
  rt.goto(done, rt.compareTagged('eq', rt.loadTaggedField(x, fieldOffset('JSFunction', 'shared')), rt.taggedConst(sfi)));
  rt.bind(no);
  rt.goto(done, rt.int32(0));
  r = rt.bind(done)[0];
}
```

The instance-type test is not optional. A bound function or a plain object also has a word at the offset
where a JSFunction keeps `shared`; reading it would compare an unrelated value with the SharedFunctionInfo. JSFunction
has no subclass in the runtime, so its type range is one type and the test is one compare. `IsClosureOf`, the rtq
builtin that did the same as a call, had no other caller and is removed from `runtime/values.rtq`.

### 2.3 `WriteBarrier` always-inline

mid's inliner already honours `meta.alwaysInline` (C's `always_inline`) up to `MAX_ALWAYS_CALLER = 40,000` values per
caller. The design put the attribute in `compileWhole`, beside the miss handlers' `noinline`. The build put it where
the barrier is defined, `defineWriteBarrier` in `apps/js/src/rtq/gc.ts`:

```ts
m.define(WRITE_BARRIER, ['i32'], [], (rt, slot) => { /* range compare, card store */ });
m.ir.fns.find(f => f.name === WRITE_BARRIER)!.meta.alwaysInline = true;
```

Every module with a barrier now inlines it, the runtime's builtins included. That is what the user decided for Q5
("always-inline everywhere"), on the condition that React's code size and native compile time grow by no more than
10%; otherwise the barrier would be emitted inline in program functions only, with the image's bounds as late
constants. Section 5.3 has the measurement: the condition holds.

### 2.4 Testing the check

A dispatch has a closure check per profiled target and a fallback. The cases that matter are the ones training did not
see: a bound function (not a JSFunction), a number (a Smi), and a closure of a profiled function made in another
context (the same function, so the check must say yes). `corpus/closureis.js` has all three at one call site:

```js
function maker(k) { return function (x) { return x * k; }; }
function apply(f, x) { return f(x); }
// run: fs = [inc, maker(2), maker(3), inc.bind(null)]; apply(fs[i & 3], i & 1023) in a loop
// a cold caller: safe(5, 1) -> apply(5, 1) throws a TypeError, caught
```

Its own training run sees the bound function and the number at `apply`'s site, and narrow.ts makes no dispatch for a
site whose targets include something that is not a function of the program. `test/closure-is.test.ts` therefore drops
those targets from the profile (and the slot's count with them, since `callTargets` requires the counts to add up),
checks that `apply` then has two `closure_is` (inc and maker's function), compiles, and compares the output with node's
on native and Wasm. The program also joins the guarded tests' list, so a wrong profile and forced bailouts run it too.

## 3. R5: retyping after inlining

### 3.1 The problem in props

numbers.ts types each function alone. `sumX(o) { return o.x + o.y; }` returns a double: an int32 add does not pay
inside it, since nothing in `sumX` truncates the sum (narrow.ts `int32Pays`). Its caller `run` adds the result into an
int32 and narrows the call's value from the profile, which saw only Smis. After tjs inlining, `run` contains:

```
sumX:b0.i5:
    %982 = int32_to_float64 %298        ; a.x, an int32 (a is a virtual object)
    %983 = int32_to_float64 %303
    %471 = float64_add %982, %983        ; sumX's sum, typed float64 in sumX
    %472 = float64_to_tagged %471        ; the copy's return value, boxed
    …
    %812 = bailout_state run@86 to resume13 (…, %472, …)
    %142 = untag_int32 %472, %812        ; the caller wants an int32
```

On x86-64 this is a convert, an add, a box (a Smi when the double is an integer in range, a HeapNumber otherwise),
and an untag with an overflow and a −0 test. TurboFan's typer runs on the graph after inlining and adds int32s.

### 3.2 The rules

`apps/js/src/retype.ts` applies local rules (Q6: rules, not typing each inlined copy again):

| rule | before | after | why it is exact |
|---|---|---|---|
| 1 | `untag_int32(float64_to_tagged x, s)` | `checked_float64_to_int32(x, s)` | both accept exactly the doubles that are int32s and not −0; both bail out to `s` otherwise |
| 2 | `checked_float64_to_int32(float64_add\|sub(int32_to_float64 a, int32_to_float64 b), s)` | `checked_int32_add\|sub(a, b, s) {overflow}` | the sum of two int32s is exact in a double and never −0, so it is an int32 exactly when the int32 add does not overflow |
| 3 | `float64_to_int32(float64_add\|sub(int32_to_float64 a, int32_to_float64 b))` | `int32_add\|sub(a, b)` | ToInt32 of the exact sum is the wrapping sum; not `mul`, whose double product of two int32s is not exact past 2^53 |
| 4 | `float64_to_tagged(int32_to_float64 a)` | `int32_to_tagged a` | an int32 is always a Smi with the i64 tagging |
| 5 | a value only bailout states use, made by a box, double arithmetic or a conversion | its operands in the state, the value computed in the resume block | the generic region receives the same value, made only when a guard fails |

Rules 1 to 4 run until none fires; `simplify` (inline.ts) then folds what they leave, such as
`checked_float64_to_int32(int32_to_float64 y)` → `y`. A rule replaces only the value it matched; an operand with other
uses stays for them.

### 3.3 Rule 5 in detail

After rules 1 and 2, the add is an int32 add, but the box `%472` is still computed on the hot path, because the
untag's bailout state passes it: if the add overflows, the generic region must receive the call's value, the boxed
double. Rule 5 moves that computation to where it is needed. A state is a list of values, and its resume block has one
parameter per value, in order. To move value v out of state s whose resume block is R:

1. Make a new state with v's position removed and v's operands appended (an operand s already passes is not passed
   twice; a constant operand is made again in the resume block instead of being passed).
2. Make a new resume block R' with one parameter per value of the new state; at its start, compute v from the
   parameters (and the remade constants); move R's values into R'; replace each of R's parameters by its new
   counterpart, or by the recomputed v.
3. Replace s by the new state, remove R, and erase v if nothing uses it any more.

The last step matters. The first version left v in the function, unused but present; v's own operands then still had a
use that was not a state, and rule 5 stopped after one level. With v erased, the operands can move next: the box
moves, then the add, then the two conversions, and the state ends up passing the two int32s.

Rule 5 only moves a value out of a state whose resume block that state alone reaches. A resume block can have other
predecessors: when tjs inlines a callee, a `ret` in the callee's generic region jumps to the caller's resume block
with values of its own, and those cannot be rewritten the same way.

### 3.4 The result

On `corpus/retype.js` with a profile of Smis only, `run`'s call of `add(x, y)`:

```
before:
    %47 = bailout_state run@46 to resume3 (%8, %5, %28, %25, %7, %6, %267)   ; %267 = float64_add(…)
    %48 = checked_float64_to_int32 %267, %47
after:
    %337 = bailout_state run@46 to resume3.s3 (%8, %5, %28, %25, %7, %6)
    %305 = checked_int32_add %25, %28, checks=overflow, state=%337
  resume3.s3:
    …
    %336 = int32_to_float64 %332
    %328 = int32_to_float64 %333
    %319 = float64_add %328, %336
    jump generic_b13_9(…, %319)
```

```mermaid
flowchart LR
  A["int32 a, b"] --> C["checked_int32_add a, b"]
  C -->|no overflow| D["int32 result, caller continues"]
  C -->|overflow| R["resume block: int32_to_float64 a, b; float64_add; box"]
  R --> G["generic region"]
  style R fill:#eee
```

### 3.5 Where R5 runs, and how it composes with Track 1

The design orders the passes as translation, inlining, virtual objects, R1's split of accesses, R2's load elimination,
then R5. Until Track 1 lands, `retypeAll` runs right after `virtualizeAll` in `speculateWhole`. Once R2 is in the order,
retype moves after it: in props, `step(acc, a)` returns `acc.x + acc.y` reloaded right after they were stored as
int32s; R2 forwards the stored values, and the reloads become `int32_to_float64` that rules 2 and 3 can use. Without
R2, rule 1 still replaces `step`'s box and untag with a checked conversion, but the add stays a double.

### 3.6 Testing the rules

`corpus/retype.js` puts every rule's edge in hot inlined code: sums and differences near ±2^31 (`x = (i & 1023) | lo`
keeps x an int32; the first draft's `(i & 1023) + lo` made x a double in `run` itself, and rule 2 never applied),
truncations by `| 0`, −0 from a negation, NaN from `div(0, 0)` and `div(k, k)` at k = 0, and a product past 2^53
truncated by `| 0`, which must stay a double product. `test/retype.test.ts` checks the tjs (with Smis only: no double
sum of int32s and no untag of a box in the speculative region, at least five checked int32 adds and subs whose states
pass neither, the sum computed in a resume block; the product a double) and runs the program with its own profile,
with Smis only (a `checked_int32_add`, a `checked_int32_sub` and a `checked_float64_to_int32` fail, counted by
`--count-bailouts`), and with every guard forced to fail, on native and Wasm. Both new programs join the guarded tests;
21 of 21 passed for them and five neighbouring programs.

## 4. Instruction counts

Counted on the laptop with callgrind, as CTK-JS-017's analysis counted: each kernel at two sizes, the difference of
the totals over the difference of the sizes (`scripts/t2-01-counts.sh`). The baseline is origin/main after CTK-JS-017's
merge (874cfa6), whose Tracks A and B already lowered sched and props below analysis/01's 1,776.7 and 928.0.

| kernel, unit | origin/main | R4 alone | R4 + R5 | design's estimate |
|---|---:|---:|---:|---|
| sched, step | 1,619.0 | 1,536.0 | 1,536.0 | −25 (R4, with R3 removing the closure calls) |
| props, iteration | 865.1 | 814.1 | 716.0 | −19 (R4), −50 to −60 (R5) |
| closures, unit | 712.6 | | 711.6 | 0 |
| nbody, advance | 15,120.0 | | 15,255.0 | 0 |

R4 does more than the design estimated because R3 is not there yet: on this branch, R4 also removes sched's six
`IsClosureOf` calls per step, which the design gave to R3. R5 does about twice its estimate on props. callgrind's cache
and branch simulation of props shows where: data references 182.5 M → 99.5 M at N = 1,000,000, writes 49.2 M → 13.2 M
(the boxes, and the spills of the values around them), branches 99.3 M → 87.3 M. The hot loop shrinks from 865 to 716
instructions, its stack accesses from 107 to 26 per iteration.

## 5. Measurements on uu and the laptop

### 5.1 Kernel timing

Two pairs of `tools/bench-js/uu.sh` runs (5 rounds, profiled native build, run time in ms):

| kernel | before r3989 | before r4006 | after r3995 | after r4020 | node |
|---|---:|---:|---:|---:|---:|
| closures | 127 | 128 | 136 | 138 | 43 |
| props | 5,038 | 4,995 | 6,016 | 6,010 | 285 |
| sched | 4,132 | 4,140 | 4,295 | 3,701 | 263 |
| nbody | 3,125 | 3,124 | 2,761 | 2,745 | 300 |

These numbers do not follow the counts, and the reasons are worth stating precisely.

- **sched's two after-runs are of the same code** (423c0a6 and 8c2a878 differ only in the ticket's documents) and
  differ by 14%, each with a spread under 1% over its five rounds. A single uu run of these builds does not measure a
  change of a few percent.
- **props's timed run is mostly a generic region.** At the timed size, N = 40,000,000, the checked add `t + step(acc,
  a)` leaves int32 at iteration 4,660,587 (`scripts/t2-03-props-overflow.js`), the guard bails out, and the rest of
  the invocation runs generically, on both trees. 88% of the timed run is that generic loop. Counted past the bailout
  (N 6,000,000 and 7,000,000), it executes 2,156.8 instructions per iteration on origin/main and 2,156.8 on Track 2.
  The +20% on uu is not executed work; on the laptop (an Intel i7-1165G7) the same builds are as fast or faster.
- **nbody** executes 0.9% more instructions and runs 12% faster on uu.

The remaining suspect is code placement on uu's Zen 2: the generic region's code is laid out after a speculative
region that changed size. That is not established. What the counts establish is narrower: Track 2 removes work from
the speculative code and adds none to the generic code.

### 5.2 Why the instruction counts are the progress measure here

The training run of props is 20,000 iterations, so the profile never sees `t + step(…)` leave int32. S7 (CTK-JS-014)
records the bailout and the next compile leaves that add unnarrowed; the timed benchmark compiles once. The counts at
1,000,000 and 3,000,000 measure the speculative loop that this work changes; the uu time at 40,000,000 measures mostly a
loop it does not change.

### 5.3 Q5: React's code size and compile time

`tools/bench-js/bench.ts compile-time --rungs react --ics on`, on the laptop, alternating base and after, twice:

| | base 1 | after 1 | base 2 | after 2 |
|---|---:|---:|---:|---:|
| mid values after mid's optimizer | 415,433 | 426,647 | 415,433 | 426,647 |
| machine values | 392,884 | 396,697 | 392,884 | 396,697 |
| .so bytes | 2,985,024 | 3,017,792 | 2,985,024 | 3,017,792 |
| native compile (compileWhole + optimizeMid + compileMid + cc), ms | 103,855 | 109,312 | 87,351 | 83,639 |

The binary grows 1.1%; compile time moves +5.3% and −4.2% in the two pairs, whose base runs differ by 16% from each
other. Neither crosses 10%, so the barrier stays always-inline everywhere.

## 6. Gates

The work was tested lightly while it was built (the test files it touched, the guarded tests for the new and
neighbouring programs, native and Wasm runs of the changed programs) and gated once at the end, by a checkpoint
narrowed to what the change reaches: the suites `npm run gate -- plan checkpoint --base origin/main` lists for an
apps/js change, x86-64 only (a ticket gate script keeps their x64 column, linked for the request and unlinked after),
native engines.

The first checkpoint, r4022, failed 11 of 459 items, and none of the failures was in the compiler. The type-check
rejected the two new tests: `fn.values('closure_is')` is typed by the toolkit's op names, and the whole-program and
guard ops come from fragments that type does not list; the tests cast the function, as `guards.test.ts` does. The
other ten were counts: two corpus programs more move the corpus's coverage totals (498/103/152 → 514/109/158 functions
/ int32 versions / generic versions) and, because programs are dealt to the three coverage shares in turn, every
share. After the fix and a merge of origin/main, r4089 passed on tree 4263edf0b4348649 in 68 minutes:

```
pass  test/apps/js @x64          checks-on 558 (14 skipped), checks-off 665
pass  test/tools/bench-js @x64   checks-off 6
pass  typecheck/apps/js @x64     ok 1
pass  ladder/js @x64             interp 7, mid 7, wasm 7, native 7
pass  bench-js @x64              17 kernels × 8 builds
pass  stress/js-gc @x64          checks-off 126
pass  bench-js-programs @x64     11 programs × 8 builds
```

## 7. Compatibility breaks

1. `IsClosureOf` is removed from the runtime; compiled code tests closures inline (the design's break 9).
2. `WriteBarrier` is always inlined, in every module that has one: the runtime's builtins and the program's
   functions are larger, and no compiled code calls `WriteBarrier` (a test may still call it by name from the host).
3. tjs after `speculateWhole` is retyped: listings (`cli.ts tjs --whole`, `stages`) show `checked_int32_add` where they
   showed `checked_float64_to_int32` of a double add, and resume blocks with more parameters and names ending in
   `.sN`. S7's bailout records name the new guard op (`checked_int32_add` instead of `untag_int32`) at the same site.

## 8. What is open

- R5 composes with R2: once Track 1's `maps.ts` is in the pass order, `retypeAll` moves after it, and props's `step`
  returns get rules 2 and 3. The props count is to be taken again then.
- The uu timings of props and sched move without a change of executed instructions; finding the cause (code placement
  on Zen 2, or the timing setup) needs a performance-counter run on uu.
- Rule 2 covers adds and subtracts of two `int32_to_float64`. A sum with an int32 constant, or a chain of sums, is left
  to typing after inlining proper (Q6's alternative).

## 9. Where to look

- `apps/js/src/whole.ts` (the `closure_is` branch of `lowerWholeBody`; `speculateWhole`'s `retypeAll`),
  `apps/js/src/rtq/gc.ts` (`defineWriteBarrier`), `apps/js/src/retype.ts`.
- `apps/js/corpus/retype.js`, `apps/js/corpus/closureis.js`, `apps/js/test/retype.test.ts`,
  `apps/js/test/closure-is.test.ts`.
- Ticket `ttmp/2026/12/11/CTK-JS-018--…/`: `design-doc/01-property-access-as-turbofan-does-it.md` §7–§8,
  `log/03-track-2-diary.md`, `scripts/t2-0*`, `sources/track-2/`.
