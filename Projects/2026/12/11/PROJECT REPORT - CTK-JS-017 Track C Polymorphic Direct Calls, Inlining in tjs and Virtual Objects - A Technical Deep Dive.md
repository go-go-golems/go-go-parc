---
title: "Polymorphic direct calls, inlining in tjs, direct construction and virtual objects: CTK-JS-017 Track C"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-017c
branch: ctk-js-017/track-c
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/66
tickets: [CTK-JS-017]
tags: [compiler-toolkit, javascript, inlining, escape-analysis, inline-caches, project-report]
status: open
---

# Polymorphic direct calls, inlining in tjs and virtual objects

apps/js compiles JavaScript ahead of time. With a profile from a training run under node, it compiles each function
*speculatively*: the profile says which shapes and types a site saw, the compiled code assumes them behind guards, and
a failed guard *bails out* into a generic copy of the same function that assumes nothing. Before this work, two of the
JS kernels stood far from node even with a profile: props (24.6 times node's time on uu) and sched (16.6 times). The
reason was the same in both. Their hot loops are made of small methods and constructors, and the compiler called each
of them as a separate function: a call through `CallFunction` when a site had more than one target, a direct but
not inlined call otherwise, and a heap allocation for every object a constructor or a literal made, even when the
object never left the loop.

CTK-JS-017 Track C adds four mechanisms to apps/js, all in tjs, its typed JavaScript IR: calls dispatch on up to four
profiled targets (D3); hot calls are inlined by copying the callee's tjs, measured in bytes of bytecode as V8 measures
them (D4); `new F` allocates its object inline and calls F directly (D6); and objects that do not escape become one
SSA value per property, made real only at a bailout that needs them (D7). A smaller change (D5) removes a path from
own-field inline caches. Two findings of the measurements changed the build: inlining is restricted for Wasm, because
V8 does not replace a running Wasm function with its optimized version; and sched needed one more change, an inline
`ConvertReceiver`, before it moved at all.

This is the fourth report of the CTK-JS-015/016/017 line. CTK-JS-015
([[PROJECT REPORT - compiler-toolkit - ctk-js Unboxed Doubles and String Fast Paths - Boxes Owned by Their Fields, Elements That Hold float64, Built-ins Called Behind a Compare, and No Division in Number to String - A Technical Deep Dive]])
named sched's calls and props' allocations as the next targets. CTK-JS-016
([[PROJECT REPORT - CTK-JS-016 Real Programs and a Native Compile Linear in Function Size - A Technical Deep Dive]])
added the real programs whose sizes and compile times this report tracks. Track B of the same ticket
([[PROJECT REPORT - CTK-JS-017 Track B Branches on Combined Conditions - A Technical Deep Dive]]) changed the native
backends; Track C touches apps/js only.

> [!summary]
> - **Performance (uu, profiled native build, before → after):** props 7671 → 5732 ms (0.75; 24.57 → 17.94 times
>   node), nbody 3704 → 2794 (0.75; 11.30 → 8.14), closures 179 → 130 (0.73), sched 4827 → 4292 (0.89; 16.55 → 14.55).
>   Geometric mean over the 16 kernels: 0.950 profiled native, 0.975 profiled Wasm, 1.016 unprofiled native.
> - **Coverage:** two new corpus programs, `polycalls.js` and `virtual.js`; corpus coverage 438/97/142 → 498/103/152
>   (functions / int32 / generic).
> - **Cost:** profiled real programs grow, mostly in cold resume blocks: splay's binary 2.36×, deltablue 1.84×, crypto
>   1.54×, richards 1.29×, react-ssr 1.06×; compile time up to 3.3× (laptop).
> - **sched** gained nothing from calls and inlining alone (1.01): its loop is property accesses on long-lived
>   objects. Its 0.89 comes from lowering `ConvertReceiver` inline. The next step is the accesses themselves.
> - **Gates:** narrowed checkpoint on x86-64: r3785 (03c19a9) passed every reached suite except one new test failure, fixed in the test, and bench-js-programs, which runs out of memory on main as well; r3821 (14d79a7) passed test/apps/js, 541 + 648 tests.

## 1. Vocabulary

- **tjs** is apps/js's typed IR: SSA on blocks with parameters, with JavaScript operations still named
  (`named_load %o.x`, `named_store`, `construct_js`, `call_direct`) and values in representations (`int32`,
  `float64`, `bit`, `tagged`). It is lowered to mid, the toolkit's IR, and from there to Wasm or native code.
- **Speculative and generic region.** A profiled function has both in one tjs function. The speculative region
  assumes what the profile saw; the generic region is the unassumed code (CTK-JS-012, CTK-JS-014).
- **Guard, bailout state, resume block.** A guard (`untag_int32 %v, %state`) checks an assumption. Its *bailout
  state* lists the values live at that point; on failure, control goes to the state's *resume block*, which takes those
  values as block parameters and jumps into the generic region. A bailout never returns to the speculative region.
- **Inline cache (IC) site.** A property access in compiled code is a site with entries in a feedback vector, filled at
  run time: each entry holds a map (the object's hidden class) and a handler. The map and the offset are run-time
  data (CTK-JS-007 D4), so after lowering, no compiler pass can tell which field a site reads.
- **Profile.** node's feedback after a training run, written by `npm run js -- profile`: per site the maps seen, per
  call the targets and counts, per function the invocations and back edges.
- **Liftoff** is V8's baseline Wasm compiler; **TurboFan** its optimizing one. V8 compiles a Wasm function with Liftoff
  first and replaces it with the TurboFan version once it is hot, at the function's next entry.

## 2. The running example: props

props (`apps/js/bench/props.js`) is short enough to follow through every pass:

```js
function Point(x, y) { this.x = x; this.y = y; }
function make(i) { return { x: i & 255, y: (i >> 8) & 255, z: i & 7 }; }
function step(p, q) { p.x = (p.x + q.x) & 1023; p.y = (p.y + q.y) & 1023; return p.x + p.y; }
function sumX(o) { return o.x + o.y; }
function run(n) {
  const acc = new Point(1, 2);
  let t = 0;
  for (let i = 0; i < n; i++) {
    const a = make(i);
    const b = new Point(i & 15, i & 31);
    t = (t + step(acc, a) + step(acc, b) + sumX(a) + sumX(b) + a.z) | 0;
  }
  return t;
}
```

Per iteration the loop makes two objects, `a` and `b`, reads them through `step` and `sumX`, and drops them. V8's
TurboFan inlines all four functions and removes both allocations. Before this work, ours made `make`, `step` and `sumX`
direct calls that were not inlined (477–1 838 hot mid values each, against mid's inlining limit of 160), allocated both
objects on the heap, called `Point` through `CallFunction` with its arguments on the root stack, and wrote the literal
through one IC site per key.

mid cannot remove these allocations itself: by the time the code is mid, a store `this.x = x` is a compare of the
object's map with a map loaded from the vector and a store at an offset decoded from a handler loaded from the vector.
Escape analysis needs to know which field each access touches. In tjs, before the IC sites are lowered, it still does:
`named_store %o, %v.x`. That is why every pass of this track runs in tjs, and why inlining had to move there as well.

## 3. D5: own-field sites without the holder path

An own-field load site was compiled with two paths per IC entry: an own-field path (the property is in the object)
and a holder path (the property is in another object, a prototype or a dictionary-mode receiver's property store).
The design said: give the holder kind only when the profile saw a `dictionary` receiver.

That rule was wrong here. Every built-in object of apps/js's image (Math, console, JSON, the constructors) has a
dictionary map, while node's objects, which the profile records, have ordinary ones; the profile of `Math.abs` names
`object:Object.prototype [abs:2, acos:2, …]`. As built, `mayBeDictionary` (`src/whole.ts`) keeps the holder kind when a
path has a `dictionary` root, a `function:` root, or a property that is not a plain enumerable writable data property
(the built-ins' methods are not enumerable). An object outside the rule is still correct: its entry misses and the
miss handler serves it.

Mid values after mid's optimizer (laptop, training profiles at N = 200, `scripts/03-hot-calls.ts`):

| function | before | after |
|---|---:|---:|
| sched Task.take#direct | 792 | 620 |
| sched Task.ready#direct | 314 | 191 |
| sched Scheduler.send#direct | 2 616 | 2 159 |
| sched Worker.run#direct | 3 042 | 2 558 |
| props step#direct | 2 417 | 1 732 |
| props sumX#direct | 760 | 470 |

## 4. D3: dispatch on profiled targets

sched's `t.run(this)` saw three targets in training: `Worker.run` 67 times, `Handler.run` 67, `Sink.run` 66. The
old `callTarget` returned a target only for one; with three the call went through `CallFunction`.

`callTargets` (`src/narrow.ts`) returns up to four targets when the site is not megamorphic, every target is a
function of the program, and every call the profile counted went to one of them. Four is also the caches' entry
bound. The design proposed one op, `call_targets`. As built, the dispatch is plain tjs control flow, so the arms are
ordinary `call_direct` ops that D4 can inline without undoing anything:

```text
  %9 = closure_is Worker.run %callee        ; IsClosureOf with Worker.run's SharedFunctionInfo
  br %9, arm0(), next0()
arm0:
  %r0 = call_direct Worker.run %callee, %t, %this -> int32
  jump join(%r0)
next0:  … the same for Handler.run and Sink.run …
fallback:                                    ; cold
  %g = call_js %callee, %t, %this
  %u = untag_int32 %g, %state              ; the join's representation; a failure bails out
  jump join(%u)
```

A callee that matches none of the targets takes the local `call_js`, not a bailout: an unseen target should cost one
cold call, not the rest of the function in generic code. The fallback's result is untagged to the join's
representation; `Task.ready` returns a boolean, which needed a third untag, `untag_bit`. `check_closure`, the old
monomorphic guard, is gone.

## 5. D4: inlining in tjs

### 5.1 Which calls

`src/inline.ts` runs in `speculateWhole` after translation. A `call_direct` marked `hot` (a D3 arm, or a known callee
the profile saw at least 10 times) is replaced by a copy of the callee when the callee:

- has at most 460 bytes of bytecode, and the caller stays within 920 bytes inlined in all (V8 12.4's
  `max_inlined_bytecode_size` and `max_inlined_bytecode_size_cumulative`, applied to the same bytecode, which the
  translator records as `fn.meta.bytecodeSize`);
- is not in the caller's strongly connected component of the call graph (no recursion);
- has no exception handler, and the call's block does not end in a `catch_branch`.

Callees are processed first (SCC order), so a callee is copied with the calls it inlined itself. The measure is
bytecode, not mid values, because mid values measure the IC policy: a three-line method with a three-map site was 711
hot values, most of them the entries' decoding.

### 5.2 What a copy's bailouts do

The copy is the callee's whole function: speculative region, resume blocks and generic region, each block renamed. The
callee's parameters become the call's arguments. A `ret` of the copy's speculative region jumps to the block after the
call. The design said a `ret` of the copy's *generic* region would rejoin there as well. As built it does not: it
continues in the caller's generic region, at the resume block of the call's own bailout state (named by the `resume`
attribute of `call_direct`), with the returned value in the call's place.

```mermaid
flowchart TD
  A[caller, speculative] --> C[copy of g, speculative]
  C -- ret --> K[continuation after the call, speculative]
  C -- guard fails --> R[copy of g, resume block]
  R --> G[copy of g, generic region]
  G -- ret --> CR[caller's resume block for the call]
  CR --> CG[caller, generic region]
  style K fill:#dfd
  style CG fill:#fdd
```

The point of this choice is the continuation's predecessors. With a rejoin, the block after the call would be reached
from generic code too, and a value of the caller that D7 keeps virtual would have to exist as a real object there.
Without it, the continuation is reached only from speculative code. An invocation that bails out inside the copy goes
on generically to the end of the caller, as one that bails out in the caller's own body does.

After copying, `simplify` folds what the copy made redundant: `untag_int32(int32_to_tagged y)` → `y` and the float64
and bit pairs, `construct_result` of a value that is not an object, and unused pure values. Each copy of an IC site is
a value of its own, so it gets entries of its own: a site in a callee inlined into two callers stays monomorphic in
each.

On the laptop, sched inlines 11 calls (869 bytes of bytecode) into `Scheduler.schedule`, leaving no call in its
speculative region; props inlines 5 (184 bytes).

## 6. D6 and D7: objects that never exist

### 6.1 `new F` called directly

A `construct` whose callee and `new.target` are the same value, with profiled targets, dispatches as D3 does. Per
target: `closure_is`, `new_receiver(F)` (F's initial map, created by the runtime's `InitialMap` if F has none yet; the
object allocated and initialized inline), `call_direct` with that object as `this`, and `construct_result(c, o)` (the
call's result if it is an object, else `o`). The fallback is `construct_js` followed by a new terminator, `deopt`,
which enters the generic region after the op. The fallback does not join the arms: a join would pass the arm's object
through a block parameter, which D7 counts as an escape.

### 6.2 Virtual objects

`src/virtual.ts` runs after inlining. Its candidates are the new objects of a speculative region: `empty_object` (a
`{}` or a literal of at most four properties) and `new_receiver`. A candidate stays virtual when its only uses are
stores into it, loads of keys it has, and bailout states. Anything else is an escape and keeps it real: passing it to
a call that was not inlined, storing it into another object, returning it, comparing it, passing it through a block
parameter, or loading a key it does not have (a prototype lookup). This is the whole-function rule of Choi et al.
(OOPSLA 1999), not Graal's partial escape analysis: an object that escapes on one path is real on all of them.

The pass follows each candidate forward over the blocks its allocation dominates and tracks its keys in order. A
definition (a literal's) or an assignment of a new key adds the key; an assignment of a present key overwrites it. The
keys must be the same on every path that reaches a use. A load of a key becomes the value last stored there, as a
tagged SSA value; `simplify` then folds the load's guard against the store's box.

An assignment that adds a key is only an addition if nothing on the prototype chain intercepts it (a setter, a
read-only property). The IC itself adds a field inline only under that condition, checked through an entry valid at
the current epoch (CTK-JS-007 §5.4). Every new object of a speculative region is therefore followed by an
`addition_guard` whose bailout state lies *before* the allocation; the pass writes the added keys into it, or erases it.
Lowered, the guard checks one IC entry per key and on a miss calls a new runtime builtin, `CheckAddition` (runtime
`ics.rtq`: the map is extensible and not a dictionary, the chain allows the addition), which fills the entry. When it
says no, the function bails out before the allocation and the generic region does everything. The path from the
allocation to each addition must be straight (one predecessor per block) and run no JavaScript, so nothing can change
the chain between the guard and the addition.

Here is props' `run` after the passes (`npm run js -- tjs props.js run --whole --engine native --profile …`, laptop;
`arg` lines and some resume blocks cut). `make(i)` is inlined, and its literal is gone: `%299`, `%304`, `%307` are the
values of `a.x`, `a.y`, `a.z` as tagged values of the int32s `%298`, `%303`, `%306`:

```text
make:b0.i1:
  %298 = int32_and %3, %297              ; i & 255
  %299 = int32_to_tagged %298            ; a.x
  …                                      ; %304 = a.y, %307 = a.z
construct_target':                       ; new Point(i & 15, i & 31), target Point
  %506 = bailout_state run@53 to resume5 (%5, %23, %3, %505, %4, %36, %38, %40, %299, %304, %307)
  addition_guard [x,y] %36, %506         ; Point may add x and y to its initial map
  jump Point:entry.i2()                  ; Point inlined; b is virtual too
step:b0.i3:                              ; step(acc, a) inlined; acc (%23) is real
  %343 = named_load %23.x [1/1x1]
  %345 = untag_int32 %343, %902
  %349 = int32_add %345, %298            ; q.x is %298: no load, no guard
  …
  named_store %23, %352.x [1/1x9]
```

`acc` stays real: it is made before the loop and carried across iterations in a block parameter. The resume blocks are
where the objects come back. Each bailout state inside the loop holds the virtual objects' field values, and its resume
block makes them again before entering the generic region:

```text
step:resume1.i3:
  %906 = new_receiver %905                         ; b, from Point's initial map
  %908 = runtime_call JSDefineOwn %906, "x", %903
  %910 = runtime_call JSDefineOwn %906, "y", %904
  %582 = empty_object                              ; a
  %584 = runtime_call JSDefineOwn %582, "x", %579
  …
  jump step:generic_b0_….i3(…, %582, %906)
```

The design planned a `MaterializeObject` builtin; defining the keys in order through `JSDefineOwn` reaches the same
maps and field representations through the runtime's own paths, so the builtin was not needed.

Counts from the pass's statistics (laptop): props 2 of 4 candidates virtual (the loop's two; the others escape by
`ret` and through a call that is not inlined), sched 0 of 6, polycalls 0 of 27, virtual.js 8 of 14 (escapes: `call_js`
3, `ret` 1, `generic_compare` 1, different keys where paths join 1).

**A limitation.** An object of `new F` materialized at a bailout is made from F's initial map *at the bailout*. If the
program assigns `F.prototype` between the allocation and the bailout (a call while the object is virtual), the object
gets the new prototype where node's has the old one. Loading the prototype at the allocation and carrying it in the
state would fix it; no corpus program does this, and it is left open.

## 7. Wasm cannot tier up a running loop

The first uu timing after D4 (94263fe, r3659) showed the native profiled build gaining and the profiled Wasm build
losing: nbody 2104 → 6066 ms (2.88), sched 1.76, crypto 2.21, splay 1.84; geometric mean of ours-pgo-wasm 1.202.

On the laptop, nbody's profiled `.wasm` ran 1922 ms from the base tree and 4263 ms from the branch, but 1954 and 2007
ms with `--no-liftoff`. The cause is V8's tiering for Wasm. V8 has no on-stack replacement for Wasm: a function
compiled by Liftoff is replaced by its TurboFan version only when it is next *entered*. nbody's loop lives in a
function entered once; before inlining, the loop's work was in callees entered millions of times, which tiered up
early. After inlining, the whole loop was in the function entered once, and it ran at Liftoff for the whole program.

The rule: for Wasm, no inlining into a caller that training entered fewer than `HOT` (10) times. The decision uses
the profile's invocation count, not its back edges. Applied to every engine (5bf8f5d), the rule cost the native build
most of D4 and D7: props inlined nothing ("caller entered rarely": its loop is in `run`, entered once) and made no
object virtual, and its native profiled build measured 0.94 instead of 0.82 (r3729). So the rule became a property of
the engine, `WholeOptions.tierUpOnEntry` (07547e6), set for Wasm only. A profiled program is now compiled once per
engine: tools/bench-js compiles it twice, and `npm run js -- run --whole --engine wasm` sets the option.

## 8. sched

The design expected sched to fall from about 21 times node to 8–12. On 94263fe, with D3 and D4 in place, its profiled
native build measured 4827 → 4898 ms: no change. The build agent read the profile and the loop's tjs to find out why.

sched's profile: `Scheduler.schedule` entered once with 200 back edges (the loop), `Task.ready`, `Task.take` and
`Scheduler.send` 200 calls each, `Packet.append` 200, the three `run` methods 66–67 each; the constructors once each.
Its six objects (the scheduler, the four tasks, the packets) are made once in `run` and live for the whole program.
Nothing is allocated in the loop, so D7 has nothing to remove. D3 and D4 did their part: `t.run(this)` dispatches on its
three targets, and all eleven hot calls are inlined into `schedule`, with no call left in its speculative region.

What remained in the loop (`npm run js -- tjs sched.js Scheduler.schedule --whole --engine native --profile …`): 116
named loads and stores, and 14 `runtime_call ConvertReceiver`. A sloppy-mode function converts its `this` on entry
(undefined becomes the global object, a primitive is wrapped), so every inlined sloppy method began with a runtime
call: three to four per scheduling step, for a receiver that is always an object. 03c19a9 lowers it inline:

```text
if isSmi(x)                                   -> convert (cold)
else if instanceType(map(x)) in receiverRange -> x
else                                          -> convert (cold): ConvertReceiver(x)
```

With it, sched's profiled native build is 4292 ms (0.89; 16.55 → 14.55 times node) and its profiled Wasm build 0.93.
The rest of the gap is the property accesses: `t.queue` sites with three maps, tested entry by entry, and a map check
on every access even where an earlier access in the same inlined body has already checked the same object's map. The
next step points there: one map check per object per inlined body, and polymorphic sites dispatched once.

## 9. Measurements

### 9.1 Kernels on uu

uu (AMD Ryzen 9 3950X), `tools/bench-js/uu.sh`, the timing CPU 15, 5 rounds, node 22.23.5. Before: r3622
(`ctk-js-017c-uu-before-k`, the base 3b0b671, origin/main 80a7cd2 plus the ticket's documents). After: r3794
(`ctk-js-017c-uu-final3-k`, 03c19a9). Wall time of a process, median ms, startup included; `~` marks a cell whose
rounds spread over 10 % of its median. Table made by the ticket's `scripts/11-track-c-uu-compare.py`.

| kernel | ours | ours-pgo | ours-pgo-wasm | ours-pgo ÷ node |
|---|---|---|---|---|
| arrays | 2203 → 2208~ (1.00) | 880 → 913 (1.04) | 818 → 829 (1.01) | 2.44 → 2.46 |
| closures | 251 → 250 (0.99) | **179 → 130 (0.73)** | 282 → 265 (0.94) | 2.52 → 1.70 |
| collatz | 576 → 577~ (1.00) | 223 → 216~ (0.97) | **488 → 264~ (0.54)** | 0.81 → 0.76 |
| fib | 174 → 177 (1.01) | 178 → 178 (1.00) | 321 → 329 (1.02) | 0.48 → 0.48 |
| gcd | 539 → 542 (1.01) | 341 → 342 (1.00) | 424 → 449 (1.06) | 0.59 → 0.59 |
| loop | 176 → 176 (1.00) | 175 → 175 (1.00) | 281 → 291~ (1.03) | 0.36 → 0.36 |
| mandel | 18 → 18 (1.03) | 17~ → 17~ (1.01) | 61 → 65~ (1.07) | 0.36 → 0.35 |
| nbody | 9759 → 9712 (1.00) | **3704 → 2794 (0.75)** | 2104 → 2083 (0.99) | 11.30 → 8.14 |
| numstr | 1242 → 1397 (1.12) | 1062 → 1088 (1.02) | 1145 → 1161 (1.01) | 1.32 → 1.32 |
| primes | 1062 → 1063 (1.00) | 1031 → 1028 (1.00) | 1083 → 1084 (1.00) | 1.00 → 0.99 |
| props | 7470 → 7519 (1.01) | **7671 → 5732 (0.75)** | 7256 → 7036~ (0.97) | 24.57 → 17.94 |
| sched | 6822 → 6646 (0.97) | **4827 → 4292 (0.89)** | 4315 → 4005 (0.93) | 16.55 → 14.55 |
| series | 23 → 24 (1.05) | 22 → 23 (1.01) | 59 → 65 (1.09) | 0.42 → 0.38 |
| strbuild | 578 → 594 (1.03) | 447 → 494 (1.11) | 592 → 600 (1.01) | 3.76 → 3.87 |
| strsearch | 522 → 524 (1.00) | 601 → 612 (1.02) | 379 → 383 (1.01) | 1.97 → 1.95 |
| trycatch | 43 → 45~ (1.03) | 43 → 43~ (1.02) | 93 → 99~ (1.07) | 0.02 → 0.02 |
| geometric mean | 1.016 | **0.950** | **0.975** | |

The same comparison at the three trees the build passed through shows what each step did to the profiled builds:

| tree (uu run) | props ours-pgo | nbody | closures | sched | geomean ours-pgo | geomean ours-pgo-wasm |
|---|---:|---:|---:|---:|---:|---:|
| 94263fe (r3659): D3–D7, no caller rule | 0.82 | 0.75 | 0.73 | 1.01 | 0.990 (24) | 1.202 (24) |
| 5bf8f5d (r3729): caller rule on every engine | 0.94 | 0.75 | 1.04 | 1.02 | 1.003 (21) | 1.068 (21) |
| 03c19a9 (r3794): rule for Wasm, ConvertReceiver inline | 0.75 | 0.75 | 0.73 | 0.89 | 0.950 (16) | 0.975 (16) |

(The first two rows' means include the real programs measured in the same runs; the last is the 16 kernels.)

Two cells rose and are not explained. numstr's unprofiled build (1.12) has no profile, so nothing of this track runs
in it, and none of its functions uses `this`; it read 1.00 on 5bf8f5d. strbuild's profiled build (1.11) inlines on
this tree, but read 0.98 on 94263fe with the same inlining. During r3794, uu ran 10 cores of other work beside the
timing CPU (load 12–15).

bling (AArch64, GB10), measured on 5bf8f5d, the caller rule everywhere, and not with the gated timing protocol: ours-pgo
geometric mean 0.992 and ours-pgo-wasm 0.956 over the 16 kernels; collatz's profiled Wasm 302 → 132 ms.

### 9.2 Real programs: size and compile time

Real programs are timed once at integration, on the combined branch: the user cut this branch's real-program timing
on 2026-12-11. What was measured here is size and compile time (laptop, one program per process, the profiled native
build; compile times measured beside other work, indicative only).

| program | `.so` base → 03c19a9 | × | compile ms base → 94263fe | × |
|---|---:|---:|---:|---:|
| splay | 875 656 → 2 067 592 | 2.36 | 7 139 → 23 673 | 3.32 |
| deltablue | 1 388 696 → 2 551 960 | 1.84 | 10 937 → 22 832 | 2.09 |
| crypto | 3 399 240 → 5 226 056 | 1.54 | 24 422 → 43 717 | 1.79 |
| richards | 1 110 056 → 1 429 544 | 1.29 | 8 522 → 11 526 | 1.35 |
| react-ssr | 3 297 568 → 3 510 560 | 1.06 | 28 496 → 30 950 | 1.09 |
| navier-stokes, cookie-many, picomatch-many (94263fe) | | 1.00–1.02 | | 1.01–1.06 |

The compile times are from 94263fe, which inlines natively as 03c19a9 does (the binaries match within 0.6 %); a rerun
on 03c19a9 compiled the Wasm build as well and ran on a busy laptop. With the caller rule on every engine (ace79d3) the
binaries were smaller: splay 1.93×, deltablue 1.74×, crypto 1.44×, richards 1.21×. acorn-parse's profiled build runs
out of memory at node's default heap, at the base as well (4.44 GB peak, "Ineffective mark-compacts near heap limit"),
so it has no row; register allocation is most of its growth (14.7 → 64.9 s with a 12 GB heap on 94263fe).

**Where the growth is.** splay's tjs has 2 438 values at the base, 2 501 on the branch with inlining switched off,
and 5 784 with it, 3 435 of them cold. 1 028 of the cold values are block parameters: each resume block takes the
values live at its guard, the caller's and the callee's together, and with virtual objects their fields as well (the
props excerpt in §6.2). 397 are jumps. The copied generic regions are the smaller part. A *resume entry* per callee was
tried: one tjs function per callee holding its generic region once, called from each copy's resume blocks. It saved
little (splay 5 784 → 5 440 values, deltablue 16 063 → 16 364, the slots' zero constants), and its shared signature
took values that do not dominate every bailout point: crypto's build failed with "select-x64: %5873 (call) in
montReduce:resume1.i27 uses %5 before it is lowered". It was reverted. Fewer values per resume block, or fewer guards,
would shrink the programs.

**Wasm and size.** On 5bf8f5d (r3725), the profiled Wasm build of the real programs still lost (crypto 1284 → 2412
ms, deltablue 2947 → 3940, splay 1061 → 1928) while the native one did not (deltablue 2998 → 2916, crypto 603 → 618,
richards 1403 → 1380). crypto's `.wasm` grew from 2 197 060 to 2 953 766 bytes; V8 compiles a Wasm module inside the
timed process (Liftoff, then TurboFan for the hot functions), so a larger module costs run time there, where the native
build compiles it ahead of time.

## 10. Failures on the way

- **The baseline ran out of memory.** One `bench.ts build` process for all 27 workloads died training acorn-parse
  ("FATAL ERROR: Ineffective mark-compacts near heap limit"), on uu and bling. The baseline was split into four
  requests per host. The same limit makes the bench-js-programs suite fail on origin/main (r3628); a 16 GB heap
  commit (5bf8f5d) was reverted (1c65722) because another agent fixes it on main.
- **Builder misuse.** `f.builder(block)` appends after the terminator: "TkError: block mkB:entry.i13 already ends with
  jump". `f.builder(v)` inserts before `v`.
- **Addition guards not found.** In props all four candidates first reported "no addition guard": the guard's bailout
  state and the placeholder constants stand between allocation and guard. `guardOf` skips both.
- **A stale state map.** "a bailout before the allocation reaches a use": the map from resume blocks to states kept a
  state that the previous object's materialization had replaced.
- **Liveness missing.** "Cannot read properties of null (reading 'before')" on sched: a construct arm in a function
  that had not computed liveness. Every function without an exception handler of a profiled program now computes it.
- **Strict mode in the corpus.** node runs a corpus file as a module, so assigning past a read-only prototype property
  throws; `virtual.js` uses an accessor instead.
- **The engine default.** `npm run js -- run … --whole` runs on Wasm by default; runs first recorded as native were
  Wasm runs. The guarded tests are the native ones.

## 11. Coverage and tests

The two new corpus programs were captured under node 22.23.5. `polycalls.js` has call sites with 1, 2, 4 and 5
targets (5 is megamorphic), targets returning int32, double and objects, a target that throws, bound functions and
built-ins at profiled sites, and guards failing inside inlined copies. `virtual.js` has literals and constructed objects
that stay virtual and ones that escape through a call, a return, a store, `===` and a prototype lookup, a setter
installed after training, and bailouts with virtual objects live. Corpus coverage: **438/97/142 → 498/103/152**
functions / int32 / generic; tjs.test's count 97 → 103.

While building, only focused tests ran (the user, 2026-12-10: "minimize test burden"): `test/guards.test.ts` (dispatch
counts per site, the profile with each multi-target site's last target cut, with and without `--bail all`; no hot call
left in `sumOne…`, no allocation left in `sumVec…`), guarded-right, guarded-wrong and guarded-bailouts over polycalls,
virtual, shapes, closures and profiles, and sched, props, polycalls and virtual.js against node with and without
`--bail all` on both engines.

## 12. Gates

The user's rule for this round: "minimize test burden … things will be tested in full at integration time, and
tests really should be focused on the work at hand". The change reaches apps/js only, so its verdict is a checkpoint
narrowed to the suites the planner says it reaches, not `pr`; and, as the coordinator's brief asked, on x86-64 alone
and natively. The checkpoint command has no architecture filter: a ticket gate script, `gate-track-c/95-x64-only.ts`,
linked for these requests and unlinked before the pull request, keeps the x64 column of each reached suite.

```text
npm run gate -- checkpoint --base origin/main --detach \
  --suites test/apps/js,test/tools/bench-js,typecheck/apps/js,typecheck/tools/bench-js,ladder/js,bench-js,stress/js-gc,bench-js-programs
```

**r3785, on 03c19a9: FAIL after 54 min**, 455 items: 365 passed, 2 failed, 88 not reported.

| suite (x86-64, uu) | result |
|---|---|
| test/tools/bench-js | pass, 6 |
| typecheck/apps/js, typecheck/tools/bench-js | pass |
| ladder/js | pass: interp, mid, wasm, native 7 each |
| bench-js | pass: 8 builds × 17 workloads |
| stress/js-gc | pass, 126 |
| test/apps/js | 1 failure in each checks mode: `profile.test.ts` |
| bench-js-programs | killed: "Ineffective mark-compacts near heap limit … JavaScript heap out of memory" |

bench-js-programs builds every real program in one node process; it fails the same way on origin/main (r3628) and on
this branch's base tree (r3713), and another agent is fixing it on main.

The `profile.test.ts` failure was new. The test gives `square` a stale profile entry and expects its tjs to equal the
unprofiled compile's. Since C3–C5, a profiled compile runs inline.ts's `simplify` on every function, and `simplify`
drops an unused `runtime_call FunctionContext`, which the unprofiled compile keeps. The two functions differ by one dead
call; neither has a guard. Bisected on scratch checkouts, the test passes up to 65f1bfa and fails from be5b6e1 on. No
earlier verdict had reported it: r3715 was superseded before it ran test/apps/js, and why r3650 (94263fe) did not
list it is not resolved. The fix is in the test (14d79a7): it compares with the unprofiled function after `simplify`.

**r3821, on 14d79a7: PASS after 22 min**, test/apps/js alone: 541 tests with checks on (14 skipped), 648 with checks
off. Between the two trees only that test file and the ticket's `ttmp/` changed.

GitHub Actions on the pull request (`test`, about 50 minutes, and `gb-firmware`) were still running on the head, 58956e6, when this report was written; the commits after 14d79a7 change only the ticket's diary.

## 13. Compatibility breaks

The user's rule: "we can break any backwards compatibility that would make the design more elegant / streamlined /
composable / consistent".

- tjs: `check_closure` is removed. New: `closure_is`, `untag_bit`, `new_receiver`, `construct_result`,
  `addition_guard`, the terminator `deopt`; `call_direct` gains `hot` and `resume`. `callTarget` → `callTargets`;
  `hotCall` accepts constructions; `NumberTypes.guardedCallees`; `WholeSpeculation` gains `inlined` and `virtual`.
- apps/js no longer sets mid's HOT_CALL (mid keeps the attribute; Track A removes it).
- With a profile, every function without an exception handler computes liveness and has a speculative region.
- runtime: `CheckAddition` (ics.rtq).
- `WholeOptions.tierUpOnEntry` makes a profiled compile engine-specific.
- Inlined copies of an IC site have their own vector entries; own-field sites get the holder kind only for receivers
  that may be dictionary-mode.

## 14. What is open

- **sched's accesses.** One map check per object per inlined body, and polymorphic sites dispatched once (§8).
- **Resume blocks.** They are most of the growth (§9.2). Fewer live values per guard, or fewer guards, would shrink
  splay and deltablue.
- **Partial escape analysis** (design Q5). The whole-function rule leaves objects real that escape on one path only;
  sched's are real for a different reason (they are long-lived).
- **`new F` and a reassigned prototype** (§6.2).
- **Profiled Wasm and module size.** The real programs' profiled Wasm builds lose run time to V8 compiling a larger
  module in process (§9.2); untimed on the final tree.
- **numstr and strbuild** rose by 11–12 % in the final run (§9.1), unexplained.
- **Real programs** are timed at integration.

## 15. Where to look

- The passes: `apps/js/src/inline.ts` (D4), `apps/js/src/virtual.ts` (D7); dispatch, construction, guards and the
  ConvertReceiver lowering in `apps/js/src/whole.ts`; `callTargets` in `apps/js/src/narrow.ts`; `lowerNewReceiver`
  and `lowerAdditionGuard` in `apps/js/src/ics.ts`; `CheckAddition` in `apps/js/runtime/ics.rtq`.
- Corpus: `apps/js/corpus/polycalls.js`, `apps/js/corpus/virtual.js`; tests `apps/js/test/guards.test.ts`.
- The ticket: `ttmp/2026/12/10/CTK-JS-017--…/` in the repo: design-doc/01 §3, §4 (with "as built" paragraphs), §10;
  `log/04-track-c-diary.md` (the build), `log/05-track-c-finish-diary.md` (verdict, timing, PR);
  `scripts/11-track-c-uu-compare.py`; `sources/track-c/timing/uu/` and `bling/`.
