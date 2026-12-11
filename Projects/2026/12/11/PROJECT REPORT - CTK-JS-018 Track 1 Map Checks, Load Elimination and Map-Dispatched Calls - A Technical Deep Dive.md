---
title: "Map checks, load elimination and map-dispatched calls: CTK-JS-018 Track 1"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-018t1
branch: ctk-js-018/track-1
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/74
tickets: [CTK-JS-018]
tags: [compiler-toolkit, javascript, inline-caches, load-elimination, speculation, project-report]
status: open
---

# Map checks, load elimination and map-dispatched calls

apps/js compiles JavaScript ahead of time. With a profile from a training run under node, it compiles each function
*speculatively*: the profile says which object shapes and types each site saw, the compiled code assumes them behind
guards, and a failed guard *bails out* into a generic copy of the same function that assumes nothing. Before this
work, every named property access in that speculative code went through an *inline cache*: the access compared the
receiver's map with an entry in the feedback vector, read the entry's handler, and decoded from the handler where the
field lives, at run time, on every access. Nothing the compiler learned about an object at one access carried over to
the next one.

CTK-JS-018 Track 1 replaces that with what TurboFan does. A profiled access becomes a *map check* followed by loads and
stores at offsets known at compile time (R1); a forward dataflow removes the checks and loads that repeat what is
already known, and moves loop-invariant ones out of loops (R2, R2c); and a method call whose receiver saw several maps
dispatches on the map and calls each map's method directly, where the inliner can see it (R3). The three JS kernels
that measure property access went from 1,619 to 428 instructions per unit (sched), 865 to 381 (props) and 15,120 to
8,630 (nbody), below every estimate the design made.

This report follows the CTK-JS-017 line. The comparison of V8 with apps/js on the same three kernels
([[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive]]) named the per-access
inline-cache work as the largest remaining difference; Track C of CTK-JS-017
([[PROJECT REPORT - CTK-JS-017 Track C Polymorphic Direct Calls, Inlining in tjs and Virtual Objects - A Technical Deep Dive]])
built the inlining and virtual objects that this track's checks and loads now flow through. Track 2 of CTK-JS-018
(closure tests and the write barrier inline, retyping after inlining) is built beside this one and is not covered here.

> [!summary]
> - A named access the profile and a model of the runtime's object layout can place becomes `check_maps` plus
>   `load_field` / `store_field` at a constant offset. The run-time half is a *map cell*: the runtime validates a map
>   against what the compiled code claims before the code relies on it.
> - `maps.ts` is load elimination: facts about objects' maps and fields flow forward; repeated checks and loads go,
>   and loop-invariant ones move to the loop's entry with a bailout state of their own.
> - In speculative code nothing runs JavaScript outside a known call: every slow path bails out (the user's decision,
>   Q3), which is what lets the facts survive from one access to the next.
> - sched 1,619 → 428, props 865 → 381, nbody 15,120 → 8,630 instructions per unit (callgrind); node: 150, 84, 1,064.

## 1. Vocabulary

- **Map.** The runtime's description of an object's layout: which keys it has, in which order, where each field lives
  (in the object, or in a separate *properties store*), and whether a field holds a double (*Double* representation)
  or any value (*Tagged*). Two objects with the same keys added in the same order share a map.
- **Map path.** The profile's name for a map: the object's root (the prototype it was made with), its keys in the order
  they were added, its elements kind, and, new in this ticket, how it was made (`made`: `new:F`, `literal:n`,
  `create`). The compiler never sees run-time maps; it sees map paths.
- **Speculative region / generic region.** Each compiled function has both. The speculative region assumes what the
  profile says; the generic region assumes nothing. A *bailout state* lists the values the generic region needs to go
  on at one bytecode; a failed guard jumps there with them.
- **Claim.** What compiled code relies on about one map path: per key, that it is an own field at a given place and
  representation, or a prototype's constant that is a given function, or absent, or that adding it is a given
  transition.
- **Map cell.** A group of words in an image array: a map, the epoch it was filled at, the claim, and one word per
  claim entry (a constant, a transition's target map). The runtime fills a cell only with a map it validated against
  the claim.
- **Epoch.** A global counter the runtime increments when something compiled code may rely on about prototypes changes.
  A cell whose claim depends on prototypes is valid only at the epoch it was filled at.
- **tjs.** apps/js's typed JavaScript IR, between the bytecode (ign) and mid. Every pass of this ticket works on tjs.

## 2. The running example: nbody's inner loop

```js
for (let j = i + 1; j < n; j++) {
  const b = bs[j];
  const dx = a.x - b.x;  const dy = a.y - b.y;  const dz = a.z - b.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  const mag = dt / (d2 * Math.sqrt(d2));
  a.vx -= dx * b.mass * mag;  /* … vy, vz */
  b.vx += dx * a.mass * mag;  /* … vy, vz */
}
```

Every one of the loop's property accesses was, before, an inline-cache access: a Smi test, the receiver's map loaded
and compared with the vector's entry, the handler loaded and decoded into an offset and a properties bit, the field
loaded, and for a Double field a box read. The object `a` does not change inside the loop, and neither do its `x`,
`y`, `z` or `mass`. After this track, the tjs of the inner loop's entry and body is:

```
  b14:                                         ; the outer loop's body, entering the inner loop
    %134 = keyed_load %a0, %4, …, bail=1       ; a = bs[i]
    check_maps %134, %1481 {m10}               ; hoisted, with the inner loop's entry state
    %1482 = load_field %134.x @24 double
    %1483 = load_field %134.y @32 double
    %1484 = load_field %134.z @40 double
    %1485 = load_field %134.mass @72 double
    jump b26(%140)
  b33:                                         ; the inner loop's body
    %158 = keyed_load %a0, %6, …, bail=1       ; b = bs[j]
    check_maps %158, %180 {m10}
    %1447 = load_field %158.x @24 double
    %191 = float64_sub %1482, %1447            ; a.x is %1482, read before the loop
    …
```

`m10` is the map path of objects made by `new Body(…)` with seven Double fields. `@24` is the byte offset in the
object, known at compile time because the layout model (§3.2) knows how many in-object slots a `Body` gets. The rest
of this report explains how each of these lines comes to be and why each is safe.

## 3. R1: map checks and constant-offset fields

### 3.1 Why a check needs a run-time half

The compiler cannot put a map in the code. Maps exist only at run time, made in the order the program adds properties,
and the image the compiler writes holds none (Q9). What it can put in the code is a reference to a *cell*, and a claim
the cell's map must satisfy. The check is then:

```
check_maps o, state {P}:
  if o is a Smi: bail out to state
  if o.map == cell(P).map (and, for a claim on prototypes, cell(P).epoch == epoch): continue
  i = FillMapCell(o, cells-of-this-check)      ; cold
  if i < 0: bail out to state
```

`FillMapCell` (`runtime/ics.rtq`) validates o's map against each cell's claim: an own field by its descriptor (a data
field, its place, representation and attributes), a prototype constant by walking the chain (no accessor on the way,
the holder's field not *mutable*, its value a function with the expected SharedFunctionInfo), an absent key by the walk
reaching null, an addition by the transition (made when missing) and its field's place. It fills the first empty or
stale cell whose claim holds and returns its index. It never overwrites a valid cell (Q8): a second map that satisfies
the same claim bails out, and S7 (failed guards counted back into the profile) leaves the site on inline caches at the
next compile.

The *mutable bit* is new: the first store into a field of a prototype map sets it and increments the epoch. A
prototype's method that is never reassigned is a constant for good; one that is reassigned stops being one, and every
cell that relied on it refills once. Prototype maps are now made when an object becomes a prototype (`InitialMap`,
`Object.setPrototypeOf`), so validation never has to change a map.

### 3.2 The layout model

`layout.ts` answers, from the profile alone, where field f of a map path lives:

| `made` | in-object slots n |
|---|---|
| `new:F` | F's expected properties (its `this.x =` stores, and those of a `G.call(this, …)` it delegates to), clamped to 4..32 |
| `literal:m` | m, clamped to 4..32 |
| `create` | 4 |
| unknown | 4, and fields at index ≥ 4 are not placed |

Field f < n is in the object at `header + 8f`; otherwise it is slot `f − n + 1` of the properties store. A field is
Double when every value the profile saw stored or loaded there was a number. If the model is wrong, `FillMapCell`
refuses the map and the code bails out: a wrong model costs speed, never a wrong value.

R1d, the `G.call(this, …)` rule, had a gap the measurement found: sched's `Worker` calls `Task.call(this, …)` with
`Task` read from a context slot, not a global. Following a context slot every store to which is a closure of one
function raised Worker's, Handler's and Sink's in-object slots from 1 to 7, and their fields moved out of the
properties store.

### 3.3 The plan and the split

The translation (`whole.ts`) computes a *plan* per named site from the profile and the layout: per receiver map, the
access kind (own, store, const, absent, add), the place and the representation. The op keeps it as an attribute. After
inlining and virtual objects, `access.ts` splits each planned op:

```mermaid
flowchart LR
  A["named_load o.x<br/>plan: m10 own @24 double"] --> B{"ways"}
  B -->|"one"| C["check_maps o {m10}<br/>load_field o.x @24 double"]
  B -->|"several"| D["map_dispatch o {m7;m9}<br/>one arm per way, else deopt"]
  D --> E["arm m7: load_field @24"]
  D --> F["arm m9: load_field @p8"]
  E --> G["join"]
  F --> G
```

A Double field's load gives a float64. The uses that expected a tagged number and immediately unboxed it are rewritten
to use the double, so the box that the inline-cache path had to read is never made.

### 3.4 Speculative slow paths bail out

A map check followed by a raw load is only half the gain. The other half is what later passes may assume between two
accesses, and a call that may run JavaScript forgets everything. Before this ticket, the speculative region still
called generic code on slow paths: a keyed access that missed, `Math.sqrt` called on something that is not
`Math.sqrt`, a string addition of non-strings, an access the training run never reached, a call target the profile
had not seen (D3's fallback). With the user's decision (Q3: "Bail out"), every one of these bails out for the rest of
the invocation instead. The speculative region then contains no op that runs unknown JavaScript, except the calls the
profile named and the compiler inlined or called directly.

One more site turned out to matter. In nbody, `Math.sqrt` is a named load of `sqrt` from `Math`, an object made by the
runtime's image with 45 non-enumerable properties, which the layout model cannot place. It stays on its inline cache,
and an inline-cache miss calls `GetProperty`, which may run a getter. That made the load a kill-all op in the middle of
the inner loop. A load whose every profiled receiver had the key as an own data property now misses into
`LoadICDataMiss`, which fills the entry and reads the value by a walk that never calls a getter (an accessor gives the
hole, and the hole bails out). The load no longer forgets anything.

## 4. R2: load elimination

`maps.ts` runs over each function's blocks in reverse postorder. The state on each edge holds three kinds of facts:

- **maps(o)** is the set of map paths whose claims o's map satisfies. A `check_maps` either is covered (its paths
  include every known path) and goes, or narrows the set.
- **field(o, place, representation)** is the value the field holds, from a load or a store.
- **constant(path, key)** is a `cell_constant` already read.

The rules are TurboFan's `LoadElimination`, restated for tjs:

| op | effect on the state |
|---|---|
| `check_maps o {P}` | removed if maps(o) ⊆ P; else maps(o) := maps(o) ∩ P |
| `map_dispatch o` | a jump when one arm's paths cover maps(o); each arm's edge knows its paths |
| `load_field o.f` | replaced by the known value; else becomes known |
| `store_field o.f = v` | forgets field f of every object that may be o; then knows v |
| `store_transition` | as a store, and forgets the maps of every object that may be o |
| arithmetic, conversions, guards, allocations, bailing slow paths | nothing |
| anything else (a call, a generic op) | forgets everything |

Two values may be the same object unless their known map sets are disjoint or both are distinct allocations of the
function. A join keeps a map fact when every incoming edge knows one (the union of the sets) and a field fact when
every edge knows the same value. A loop header starts from the entering state less what the body can change: fields
at offsets the body stores, the maps of objects it transitions, everything if it has a kill-all op. No fixpoint is
needed.

The pass also folds `ConvertReceiver` of an object whose maps are known (a sloppy function's `this` is already a
receiver) and `closure_is f, F` of a cell constant, including through a block parameter whose every incoming value is
one function's constant: that is how an R3 dispatch's arms reach a call that no longer needs a callee test.

The first version had one bug with a large effect: block parameters (`arg` ops) were classified as kill-all, so every
loop header forgot everything before its first op. sched's `Scheduler.schedule` kept 14 checks and 5 dispatches; with
the fix, 10 and 2. Under `CTK_JS_MAPS_DEBUG=1` the pass prints each block's entering facts and each op that forgets
everything, which is how this was found.

## 5. R2c: hoisting with loop-entry states

A check inside a loop needs a bailout state to bail out to, and the states the translation makes are all at
bytecodes inside the loop. To move a check to the loop's entry, the translation now puts a `loop_entry state` op at
each loop header of the speculative region: the state at the header's first bytecode, whose values are the header's
parameters. `maps.ts`'s `hoistInvariants` then works per loop:

1. It requires one entering edge, from a block that ends in a jump to the header, and a body with no kill-all op and
   no transition.
2. It makes the entry's state: the header state with the header's parameters replaced by the entering edge's values.
3. For each check in the body of an object defined outside the loop, it puts a copy with the entry's state in the
   entering block, then copies of the loads of that object's fields the body never stores.
4. Load elimination runs again, and the copies in the loop, now covered, go.

A hoisted check runs even when the loop runs zero times. If it fails then, the bailout is unnecessary but correct: the
generic region runs the loop from its header with the entering values, zero times. The fixture `zero-trip.js` calls
the hoisted function with zero trips on an object of another map. TurboFan peels the first iteration instead; the
design kept peeling as the alternative if unnecessary bailouts show up (Q4).

The first version hoisted nothing in that fixture: the test "defined outside the loop" asked for the value's block,
and a function's parameter has none. A parameter is now outside every loop.

## 6. R3: map-dispatched method calls

A method call `o.run(x)` whose profile saw three receiver maps, each with `run` a constant on its prototype, is made
by the call in the translation (sched's `Scheduler.schedule`):

```
  map_dispatch %6 {m37;m38;m40}
  method_map:    %823 = cell_constant {m37}.run = Worker.run ; jump method(%823)
  method_map':   %824 = cell_constant {m38}.run = Handler.run ; jump method'(%824)
  method_map'':  %825 = cell_constant {m40}.run = Sink.run ; jump method''(%825)
  no_method:     deopt (the state before the load)
  method:        call_direct Worker.run %6, …   ; inlined by inline.ts
```

Each arm knows its receiver's map, so inside the inlined method the receiver's checks are covered and its field loads
are constant-offset loads with no check at all. An unseen fourth map bails out (Q3). The constants come from cells
whose claims say "`run` is, on this path's prototype chain, the closure of this function"; if a program reassigns
`B.prototype.run`, the store sets the field's mutable bit and increments the epoch, the cell goes stale, and
validation refuses it from then on. The fixture `dispatch.js` does both: a fourth task kind, and a reassignment inside
the hot loop at a site training never reached.

## 7. Measurements

### 7.1 Instructions per unit (callgrind, laptop)

The measure is ours-pgo's instructions per kernel unit under callgrind, two sizes and their difference
(`scripts/06-track1-counts.sh`, and `08-counts-snapshot.sh` on a copy of the worktree).

| step | sched | props | nbody |
|---|---:|---:|---:|
| base (9762d61) | 1,776.7 | 928.0 | 15,365.0 |
| base merged with main (b546bbc) | 1,619.0 | 865.1 | 15,120.0 |
| R1 | 1,060.8 | 626.1 | 12,203.8 |
| R2, first version | 566.4 | 381.1 | 9,061.8 |
| R2 loop fix, R1d through contexts, R3 | 428.1 | 381.1 | 9,061.8 |
| R2c, data-only misses, dead paths | 428.1 | 381.1 | 8,629.7 |
| design's estimate after R1–R3 | ~550–700 | ~590 | ~10,600 (~10,200 with R2c) |
| node 22 (analysis/01) | 150.3 | 84.1 | 1,063.5 |

R1 alone took a third off sched and props and a fifth off nbody. R2's first version took about half of what remained
in sched and props: most of their checks and field loads repeated an earlier one in the same iteration. R3 moved sched
only, as expected (props' calls are monomorphic, nbody has none in its loops). R2c moved nbody only: its inner loop is
the one place among the three where an object stays the same across iterations.

### 7.2 Time on uu

Timed runs on uu (AMD Ryzen 9 3950X, the gate's `timing` request, CPU 15, three rounds, median run time in ms; before
is b546bbc, request r4055; after is 0671452, request r4081):

| kernel | node | ours-pgo before → after | ours-pgo-wasm before → after |
|---|---:|---|---|
| sched | 263 | 4,147 → 1,124 (0.27) | 4,425 → 1,490 (0.34) |
| nbody | 300 | 3,116 → 1,747 (0.56) | 2,020 → 1,924 (0.95) |
| props | 286 | 4,944 → 4,377 (0.89) | 7,010 → 6,351 (0.91) |
| arrays | 330 | 874 → 799 (0.91) | 752 → 670 (0.89) |
| strbuild | 92 | 424 → 392 (0.92) | 584 → 508 (0.87) |
| collatz | 245 | 209 → 274 (1.31) | 223 → 223 (1.00) |
| fib | 339 | 178 → 197 (1.11) | 286 → 286 (1.00) |

Over the 15 kernels (startup excluded) the geometric mean of after/before is 0.902 for ours-pgo and 0.909 for
ours-pgo-wasm; the unprofiled builds, which none of this work reaches, read 1.009 and 1.002. sched is now 4.3 times
node's time, down from 15.8.

Three cells need explaining. props gains 0.89 where its count says 0.44: at the timed size (4·10⁷ iterations) the
accumulator `t` overflows int32 once, a guard the training size (2·10⁴) never fails, and the rest of `run` goes on in
its generic region on both trees; only the iterations before the overflow, and the compiled `step` and `sumX` the
generic region calls, are faster. collatz has no property access, and callgrind counts the same work on both trees
(131,244,009 and 131,147,473 instructions at 10⁵ starts), so its 1.31 is not in the executed instructions; code
placement is the remaining candidate, and it is reported, not explained. fib (1.11) and numstr (1.07) are in the same
position.

### 7.3 Two slow paths the first timed run found

The first "after" run (r4050, on 52c552d) had props at 7,754 ms, slower than before. The count disagreed, so the cause
had to be in what the count did not cover: the code after the overflow bailout. `--count-bailouts` at 8·10⁶
iterations showed `step@5 check_maps x3339412` and `sumX@0 check_maps x3339412`: once `run` was generic, every call of
the compiled `step` with a literal `{x, y, z}` failed its check, called `FillMapCell`, was refused, and bailed out.
The layout model had said the literal's fields are Double, because the profile saw only numbers stored there. The
runtime disagreed: its literal is built by defining each computed property `undefined` first and then its value, and a
field whose first value is not a number is Tagged. The training run's own literal shows the same structure, a
placeholder (attributes 8) on each computed key in the path before its definition (`[x:8, y:8, z:8] made literal:3`),
so `layout.ts` now makes such fields Tagged. The same run showed strbuild's `hash` bailing out on every call:
`charCodeAt` on a cons string built by `+=` is outside the inline path, and that slow path bailed out. The built-in
runs no JavaScript there, so it is now called, and only another callee, receiver or a non-integer index bails out.

Both are instances of one rule of this design: a speculation that is wrong costs a bailout, and a bailout in a hot
function that the next compile cannot see (here, a generic region reached only at the timed size) costs it on every
call.

## 8. Tests and gates

- Twelve adversarial programs in `apps/js/test/fixtures/maps/`, each with a training variant whose hot functions are
  the same bytecode but which never makes the change (accessor-shadow, dict-holder, dispatch, field-generalize,
  freeze-mid-loop, global-getter, map-change, proto-swap, rep-mismatch, store-forward-alias, two-constructors,
  zero-trip). Each runs with the training profile, and with a shuffled profile (`profile wrong maps:18`) plus guards
  failing by a seed under the collector's stress mode. Native 12 of 12, Wasm 12 of 12.
- `passTests` asserts what the passes did, since a lost optimization changes no output: zero-trip's `sum` has one
  check, hoisted; dispatch's `step` has a three-way `map_dispatch`.
- guarded-right, guarded-wrong, guarded-bailouts, ics, ics-setters and ics-profiles: 49 of 49, native, on the
  laptop before the checkpoint.
- The narrowed checkpoint: PASS, r4109, 913 of 913 items, on x86-64 (uu) and AArch64 (bling): apps/js's tests
  (checks-off 663, checks-on 556 with 14 skipped), its type-check, the package ladder (7 packages on each of the
  interpreter, mid, Wasm and native), the 17 kernels and 11 real programs against node on every build, and the
  collector's stress mode (126). Narrowed, as the repository's rules say for a change that reaches no shared compiler
  code: the plan reached only apps/js's suites. An earlier checkpoint (r4068) failed in one test file, `guards.test`,
  for two reasons this work caused: loop headers kept bailout states no guard used after `loop_entry` was erased, and
  a test counted D3's closure tests at a call that R3 now dispatches by map.

## 9. Compatibility breaks

1. The profile's map paths carry `made`, so objects of one shape made differently are different paths; per-receiver
   `holder` and `constant` are new. `ctk-js-profile/1` stays; older profiles compile with fewer sites split.
2. Prototype maps are made when an object becomes a prototype.
3. The first write to a field of a prototype map sets its mutable bit and increments the epoch.
4. Speculative slow paths bail out: unreached named sites, in-bounds keyed accesses that miss, `known_call`,
   `char_code_at`, `string_add`, global getters, D3's fallback, and own-data named loads whose miss would run a getter.
5. The fused narrowed named load is gone; `load_field` replaces it.
6. New tjs ops: `check_maps`, `map_dispatch`, `load_field`, `store_field`, `store_transition`, `cell_constant`,
   `loop_entry`. Scripts that count `named_load` in hot code count differently.
7. RuntimeState has a fifth slot, the map cells. The design put them in the feedback vector; a separate array keeps
   the vector's indices equal to the profile's slot numbers.
8. Constructors that delegate with `G.call(this, …)` get more in-object slots.

## 10. What is open

- props keeps one check per iteration of `run`'s loop. The loop allocates a `Point` whose construction has an
  `addition_guard`, which `maps.ts` treats as a transition of unknown objects (it may mark a prototype), so the loop is
  not clean for R2c. The guard only marks prototypes, which are now marked eagerly; making that precise would let the
  check leave the loop.
- `IsClosureOf` in compiled code and the write barrier are Track 2's (R4).
- What remains between these counts and node's is mostly below tjs: register allocation, moves, and the 32-bit address
  computation at every field (R6).

## 11. Where to look

- `apps/js/src/layout.ts`, `apps/js/src/access.ts`, `apps/js/src/maps.ts`: the layout model, the split, load
  elimination and R2c.
- `apps/js/src/whole.ts`: `planOf`, the translation of named sites, R3's dispatch, `loop_entry`, the lowering of the
  new ops, and the cells (`mapCells`).
- `apps/js/runtime/ics.rtq`: `FillMapCell`, the claims, `LoadICDataMiss`; `apps/js/runtime/maps.rtq`: the mutable bit.
- The ticket: `ttmp/2026/12/11/CTK-JS-018--…/design-doc/01-property-access-as-turbofan-does-it.md` (the design, with
  "As built" notes where the build differs) and `log/02-track-1-build-diary.md`.
