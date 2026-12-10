---
title: "Profiles and guarded code: training-run profiles checked against V8, guards that resume in a cold generic copy, and built-ins a program cannot reach left out"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-014
branch: ctk-js-014/profiles
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/57
merge: 369a3a1
tickets: [CTK-JS-014, CTK-JS-012]
tags: [compiler-toolkit, ctk-js, javascript, v8, profile-guided-optimization, speculation, deoptimization, inlining, dead-code-elimination, mid, x86-64, benchmarks, project-report]
status: merged
---

# Profiles and guarded code

apps/js compiles JavaScript ahead of time. node prints the V8 bytecode of a program; apps/js translates that bytecode into its own SSA form (ign), translates ign into a typed IR (tjs), lowers tjs to mid (the toolkit's SSA IR), and links the result with a runtime written in rtq, apps/js's runtime language, into one WebAssembly or native module. The previous ticket in this line, CTK-JS-013 (PR #54), gave compiled code the types that are certain without running the program: `a - b` is always a Number, `a | b` always an int32, and a function whose closure is only ever called has the types of its call sites' arguments. With those types, doubles stopped being heap objects in the number kernels' loops. What CTK-JS-013 could not do is decide that a value is a *small integer* when nothing in the source proves it. In `gcd`, `a % b` is a Number by the language's rules; only a run of the program shows that it is always an int32, and only an int32 lets the remainder be one integer division instead of a call of `fmod`.

CTK-JS-014 supplies that knowledge from a **training run**. The ign interpreter, which already runs every program for the tests, records what each operation saw (operand and result kinds, call targets, receiver shapes, how often it ran) into a **profile**. A later compile reads the profile, narrows the values it says are always small integers or always numbers, and **guards** each narrowed value where it is defined. A guard that fails does not stop the program: it jumps to a **resume block**, which converts the values live at that point and continues in a **cold generic copy** of the same function, compiled from the static types alone. Calls whose training run always reached one function get a guard on the callee and a direct call, which mid's inliner may then inline; guards that failed in a compiled run are counted and written back into the profile, so the next compile does not narrow them again.

The same pull request carries two compile-time fixes requested part-way through by the user and the coordinator, which matter beyond this ticket. Every whole program had carried the entire runtime, because every built-in function sat in the function table and the table is a root for mid's dead-function removal; the program now leaves out the built-ins it cannot reach, and a wrong analysis aborts loudly instead of computing something else. And mid's optimizer now runs once per program instead of once per engine, which revealed that the native tests had been running unoptimized code all along.

The pull request is [#57](https://github.com/go-go-golems/compiler-toolkit/pull/57), "CTK-JS-014: profiles and guarded code for compiled JavaScript; whole programs without unreachable built-ins, optimized once", head branch `ctk-js-014/profiles` (head 8101289), merged to `main` on 2026-12-10 at 03:39:52Z (22:39 local) as 369a3a1. Its range is `369a3a1^1..369a3a1^2` (142696c..8101289): 35 commits, of which 3 are merges (CTK-JS-012's design branch, then `main` twice, for #55 and #54). The first four commits are CTK-JS-012's speed design, which this pull request brings to `main`. The net change is 131 files, +22,428 −278; without the two ticket folders under `ttmp/` it is 47 files, +3,546 −278, of which 578 lines are the bytecode listing of the new corpus program `profiles.js`. The compiler changes are `src/profile.ts` (new, 831 lines), `src/whole.ts` (+728 lines changed), `src/narrow.ts` (new, 150), `src/prune.ts` (new, 105), `src/numbers.ts` (+66) and `src/engines.ts` (+27). Three toolkit changes are separate commits with their own tests: `packages/mid/src/opt/simplify.ts`, `packages/mid/src/opt/inline.ts` and `packages/backend/src/x64/emit.ts`.

This report explains, in order: the vocabulary; where the work started; what a profile records and how it was checked against V8's own feedback vectors; the guarded-code design (two type maps, guards at definitions, resume blocks, the generic region) on gcd's actual tjs and assembly; call-target guards and profile-weighted inlining; failed guards fed back; testing with deliberately wrong profiles; the three toolkit changes; the compile-time fixes; the measurements, with gcd, collatz and closures explained from their compiled code; the two review findings; the gates and what was not run; and what is open.

**Provenance of figures.** Every timing comes from the ticket's recorded results (`sources/timing/`, made by the ticket's agent through the gate's `timing` requests on uu and by CTK-JS-008's detached script on bling); every compile-time figure and test count is quoted from the diary (`log/01-diary.md`) or the PR description, and says which. No timed run was made for this report. The tjs, mid and assembly listings, and the one forced-bailout run in section 6, were printed for this report from a scratch copy of the merged tree (369a3a1) with the js-014 worktree's `node_modules` and the ticket agent's training listings and profiles; they are marked *printed for this report*. Estimates are marked as such.

**Headline facts:**

| | |
|---|---|
| profiles (S1) | the ign interpreter records per feedback slot: operand and result kinds (`smi`, `heapnumber`, `string`, `oddball`, `bigint`, `symbol`, `receiver`), Smi overflow, call targets by function key, receiver map paths, holders, keyed-access bounds and holes, invocations and back edges; format `ctk-js-profile/1`; keys `name#sha256[:12]`, the same as trace-repl's; runs merge by union |
| recorder cost | ign with the recorder against without, at the kernels' ign sizes: ×1.04 (fib) to ×1.87 (strbuild) (diary step 2) |
| against V8 | 165 slots with V8 feedback: 152 agree, 7 below ours only because V8 logged early, 1 unexecuted by both, 5 differ (integral doubles kept as HeapNumbers by V8; V8's two string maps) |
| guarded code (S2) | T0 = static types, T1 = the same fixed point with the profile; a narrowed value guarded once at its definition; a failed guard jumps to a resume block, which converts the live values and continues in a cold generic copy of the function made only for the ign blocks a resume block reaches (decision D3); signatures stay T0's |
| where an int32 pays | only where a value is a remainder or reaches a bitwise op, a remainder or a keyed access; otherwise a Smi-only value becomes a double |
| calls (S4) | a slot that saw one function of the program gets `check_closure` and a direct call; a call that ran at least 10 times is marked `HOT_CALL`, whose callees mid inlines up to 4 × the usual limit |
| feedback loop (S7) | `--count-bailouts`: a counter per guard, printed at exit; `withBailouts` adds them to the profile; the next compile narrows nothing at those sites |
| wrong profiles | `adversarialProfile` (Smis only, doubles only, seeded mix) and forced bailouts; every one of 42 corpus programs × 3 test files: 126 of 126 print the unprofiled compile's output (diary step 8) |
| toolkit | mid: `x * 2.0` → `x + x`; mid: `HOT_CALL` callees up to `maxHotCallee`; x86-64: signed `trunc_sat` in one `cvttsd2si` with the edge cases only on the integer indefinite |
| pruning | built-ins kept when reachable code names their key, uses their function object, or they are enumerable; all kept when a keyed load may have a string key or descriptors are reachable; a pruned slot runs `PrunedBuiltin` (Abort 8). fib 411 → 206 functions; the kernels 407–427 → 202–225; six corpus programs keep everything |
| optimize once | one `optimizeMid` per program, shared by mid, Wasm and native; native had run unoptimized functions before |
| compile time | fib, one program on three engines (laptop): 12.4 s → 5.1 s checks off, 35.7 s → 13.2 s checks on; uu, `whole.test.ts`: 892 → 515 s (off), 1136 → 760 s (on) |
| uu (x86-64) | geometric mean of run time, ours ÷ node: 1.432 → 1.367; ours-pgo 1.148; ours-pgo-wasm 1.298. gcd 610 → 394 ms (pgo), collatz 915 → 228 ms, closures 291 → 215 ms |
| bling (AArch64) | ours 1.177 → 1.186; ours-pgo **0.996**; ours-pgo-wasm 1.497 (bling's runs are not on a reserved CPU) |
| review | Codex P1 (a closed function as a stale profile's call target typed the call's result) fixed in 4c2deff; P2 (recording ran Proxy traps) fixed in 7ef340b |
| gates | `test --base origin/main` r3329 PASS on 0ca7284, 1129 items, x86-64 and AArch64; no checkpoint on the final head (the user waived further tests); the review fixes ran locally only |

> [!summary]
> - **A profile is a record of what each bytecode operation saw, keyed so that a later compile and V8 can both find it.** The ign interpreter already runs every program on host values, so the recorder is a wrapper around the evaluation of the ops that have a feedback slot. Checked slot by slot against V8's own feedback vectors through trace-repl, 152 of 165 agree, and each difference has a cause in how V8 represents numbers or strings.
> - **A guard is a conversion at a definition, and its failure is a jump inside the same function.** The static types (T0) stay the facts and the signatures; the profile's types (T1) narrow single values. A failed guard reaches a resume block that widens the live values back to T0 and continues in a cold copy of the function compiled from T0. No frame is rebuilt and no runtime is involved, so mid's optimizer and every backend see ordinary SSA.
> - **Narrowing pays only where integers are cheaper than doubles.** After CTK-JS-013 a double computes without calls, so an int32 guard is worth its cost only at a remainder, a bitwise op or a keyed access. gcd's `%` becomes `idiv`, collatz's loop becomes int32 arithmetic with overflow guards inlined into its caller, closures' calls become guarded direct calls; fib, mandel and series do not change, by design.
> - **The compile-time fixes came from asking what keeps a function alive.** The function table held every built-in, so dead-function removal kept the whole runtime; pruning by property keys halves most programs, and a slot found unreachable aborts if it is ever called. Optimizing once per program instead of per engine cut test time by about 40 % and showed that the native tests had not been testing the code the benchmarks ship.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Numbers Without a Profile - Types the Operators Promise, Direct Entries That Pass Doubles, and the Test Playbook Applied First - A Technical Deep Dive]] (PR #54) is the first of the speed design's three tickets and the base this one builds on: its static types are T0 here, its direct entries carry the calls, and its section 9.3 ends with collatz needing a profile; [[PROJECT REPORT - compiler-toolkit - ctk-js Baseline on Numbers - Generic Ops That Call rtq Builtins, Two Versions per Function, and int32 Bailouts That Stay Compiled - A Technical Deep Dive]] (PR #40) built the two-version scheme whose bailouts this ticket replaces; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46) built the function table that section 9 prunes; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (PR #49) is the collector whose stress mode the wrong-profile tests use; [[PROJECT REPORT - compiler-toolkit - ctk-js A Benchmark Set Against node - Twelve Kernels at V8's Tiers, Run Time Less Each Build's Startup, and a Workspace of Their Own - A Technical Deep Dive]] (PR #51) is the benchmark protocol of section 10; [[PROJECT REPORT - trace-repl - apps-js Beside V8 - One Key per Bytecode Instruction, Sites Followed Through Origins, and Guides Whose Every Output Is Checked - A Technical Deep Dive]] (PR #55) is the tool the V8 cross-check and the two-variant comparisons use; [[PROJECT REPORT - compiler-toolkit - gated's Workspace Tests per File and Checks Mode - Grants Up to the Host's Free Cores, Longest Files First, and Job Keys Without Scheduling Fields - A Technical Deep Dive]] (PR #56) is the per-file test runner the gate ran these tests with.

## 1. The vocabulary

The rest of the report uses these terms without further explanation.

- **Tagged value, Smi, HeapNumber.** apps/js represents every JavaScript value in one 64-bit word. A **Smi** (small integer) is an int32 stored in the word itself; anything else is a pointer to a heap object. A Number that is not an int32 (a fraction, −0, NaN, ±∞, or an integer beyond int32) is a **HeapNumber**, a 16-byte heap object holding the double.
- **Representation.** In tjs every value has one: `tagged`, `int32`, `float64` or `bit`. **Unboxed** means int32 or float64 in a register rather than a tagged word.
- **Feedback slot.** V8's bytecode gives each type-dependent operation (arithmetic, comparisons, calls, property accesses) a slot number, printed as `[n]` in the listing; ign keeps it as the op's `slot` attribute. V8's interpreter records what the operation saw in that slot of a **feedback vector**; TurboFan speculates from it.
- **Profile, training run.** A profile is apps/js's record of what each slot saw during one or more runs of the program on the ign interpreter; the run that produced it is the training run. A **training size** is the input size of that run, which in the benchmark is never the timed size.
- **Function key.** A function's name, `#`, and the first 12 hex digits of the SHA-256 of its bytecode bytes (`gcd#5e49917f9e73`); trace-repl names functions the same way. A **site key** is a function key, `@`, and a bytecode offset (`gcd#5e49917f9e73@8`).
- **T0 and T1.** T0 is CTK-JS-013's static number types (a lattice ⊥ < int32 < number < any). T1 is the same fixed point computed with a profile, in which some values are **narrowed**: an `any` or `number` the profile says was always a Smi becomes `int32`, an `any` that was always a number becomes `number`.
- **Guard.** An operation that checks a narrowed value's assumption where the value is defined (`checked_int32_mod`, `checked_float64_to_int32`, `untag_int32`, `check_closure`). If the check fails, the guard **bails out**.
- **Speculative region, generic region, resume block.** A function compiled with narrowed values has two regions in one mid function: the speculative region (computed with T1) and the generic region (a copy computed with T0). A bailout jumps to a resume block, which converts the values live at the guard from T1's representations to T0's and jumps into the generic region at the same point of the program. Both the resume blocks and the generic region are marked **COLD**: mid's backends place them last, and mid's inliner does not count them toward a callee's size.
- **Direct entry, uniform entry, closed function.** From CTK-JS-013: every compiled function `f` has `f#call(closure, receiver, newTarget, argc, argv)` (the **uniform entry**, the one in the function table) and possibly `f#direct(closure, receiver, a0, …)`, which takes parameters at their representations (the **direct entry**). A **closed** function is one whose closure is created once and used only as the callee of calls that resolve to it, so its parameters take the join of its call sites' argument types.
- **Function table, built-in.** Every JavaScript function value in compiled code holds an index into one WebAssembly-style function table, and `CallFunction` calls through it. A **built-in** is a runtime function installed as a property of an image object (`Math.max`, `String.prototype.charCodeAt`); the **image** is the set of heap objects the compiler builds ahead of time and links into the module.
- **ours, ours-wasm, ours-pgo, ours-pgo-wasm.** The benchmark's builds of apps/js: native and WebAssembly (run on node's V8), each without and with a profile from a training run. **node** is full node 22.23.5 (TurboFan); **node-sparkplug** is node limited to V8's non-optimizing baseline tier.

## 2. Where it started

### 2.1 The design and its decisions

CTK-JS-012 is a design, not an implementation: "Compiled JavaScript at V8's speed: training-run profiles, guarded versions, unboxed doubles, inlining and map-specialized access" (its design-doc/01, about 1,240 lines, written on 2026-12-09 and brought to `main` by this pull request). Its starting point, quoted from its §1, was that apps/js's native code took 1.24× the run time of Sparkplug and 4.74× that of full node in geometric mean on uu, because of the policy it compiled with: "speculate nothing". Every value was a tagged word, every operator a runtime call, every call indirect, every double a heap object.

The design compares three strategies (§3): ahead-of-time compilation guided by a training-run profile (A), a JIT tier (B), and static type inference alone (C). It recommends A with C as a complement, and the user delegated the remaining choices ("Decisions: you chose what's best", §10.1). The decisions that shape this ticket:

| | decided (§10.1) | why |
|---|---|---|
| D1 | ahead-of-time compilation with a training-run profile; static facts first; no JIT tier | Wasm, WASI and the ESP32-P4 cannot generate code at run time |
| D2 | the ign interpreter records the first profiles; training builds of compiled code follow with CTK-JS-007's feedback vectors; V8 is a cross-check | the interpreter exists and is already the test oracle |
| D3 | a bailout is a jump into a cold generic region of the same function | no frame reconstruction, and inlined callees compose |
| D6 | three tickets instead of nine | fewer pull requests: CI and test churn are the main velocity cost |

D6 grouped the design's nine steps S0–S8 into CTK-JS-013 (S0 and the profile-free parts of S3 and S5: PR #54), CTK-JS-014 (S1 profiles, S2 guarded regions and int32, S4 call-target guards and inlining, S7 the feedback loop, and the parts of S3/S5 that need a profile: this PR), and CTK-JS-007 (objects: map-specialized access). The coordinator's brief ordered the work: S1 first, then stop and wait until PR #54 merged, because #54 was rewriting the same tjs, mid and runtime code that guarded regions would be built on. The diary records the wait: S1 was reported at step 3 and resumed at step 5, after #54 merged as 142696c.

### 2.2 What CTK-JS-013 left: gcd's loop

The clearest picture of what the static types could not do is gcd after CTK-JS-013. The kernel:

```js
function gcd(a, b) {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}
```

compiles, without a profile, to this tjs (*printed for this report*, `tjs …/gcd-10000.listing gcd --whole`):

```text
fn gcd(%closure, %receiver, %a0, %a1) {
  entry:
    %6 = runtime_call FunctionContext %closure
    jump b0(%a1, %a0)
  b0:
    %4 = arg float64
    %5 = arg float64
    %7 = int32_constant 0
    %8 = int32_to_float64 %7
    %9 = float64_eq %4, %8
    br %9, b24(), b6()
  b6:
    %10 = float64_mod %5, %4
    jump b0(%10, %4)
  b24:
    ret %5
}
```

`a` and `b` are doubles because `%` gives a Number and gcd is closed with Number arguments. `float64_mod` lowers to an inline test (are both operands int32s that make an integer remainder exact?) and otherwise a call of the runtime's `Float64Mod`. On x86-64 that inline test used a saturating double-to-int32 conversion, `i32.trunc_sat_f64_s`, which the backend emitted as three compare-and-branch pairs around a `cvttsd2si`; the #54 report's section 9.2 traces how that made gcd *slower* on x86-64 after CTK-JS-013 (508 → 611 ms) and faster on AArch64, where the conversion is one `fcvtzs`. The coordinator's resume message assigned both remaining number kernels to this ticket: gcd, and collatz, whose loop variable stays a double phi in the static types.

## 3. Profiles (S1)

### 3.1 What a profile records

A profile is a JSON document of format `ctk-js-profile/1`. For each function, by key, it holds the hotness (invocations, and back edges taken by its loops) and a `SlotFeedback` per feedback slot. The kinds are value classes chosen so that the compiler can act on them and V8's states can be mapped onto them (the head comment of `src/profile.ts`):

```ts
export type Kind = 'smi' | 'heapnumber' | 'string' | 'oddball' | 'bigint' | 'symbol' | 'receiver';

/** the kind of a host value (see the head of this file) */
export function kindOf(x: unknown): Kind {
  switch (typeof x) {
    case 'number':
      return (x | 0) === x && !(x === 0 && 1 / x < 0) ? 'smi' : 'heapnumber';
    case 'string':
      return 'string';
    ...
```

A Smi is an int32 other than −0, which is what both node 22's V8 (32-bit Smis) and apps/js's i64 tagging can store in a word. Per slot kind, the profile records:

| slot kind | what it records |
|---|---|
| binary, unary (`add` … `shr`, `inc`, `neg`) | operand kinds, result kinds, and `overflow` when Smi operands gave a non-Smi result (V8's SignedSmallInputs) |
| compare, test (`lt`, `strict_eq`; `to_boolean`, `typeof`, `not`, which have no slot and are keyed by bytecode offset) | operand kinds |
| call, construct | the targets by function key (or a built-in's name) with counts, `closures: one` or `many`; more than four targets: `megamorphic` |
| load, store, define (named) | the key, receiver **map paths** with counts, the holder (`own`, a prototype's name, `absent`), and a constant when a prototype load always gave the same function |
| keyed-load, keyed-store | receiver maps, key kinds, whether an out-of-bounds index or a hole was seen |
| per guard (from a compiled run, S7) | bailout counts under the guard's site key |

A map path names an object's shape independently of addresses and of the engine: a root (`object:Object.prototype`, `object:<function key>.prototype` for instances of a program's function, `dictionary` past 128 keys), the own keys in insertion order with CTK-JS-004's attribute bits, and the elements kind. The same path can be computed from a host object, from a V8 map, and later from apps/js's own maps, which is what makes the three recorders comparable. Map paths are recorded now but not yet used: map-specialized property access is CTK-JS-007's.

The text form (`npm run js -- profile show`) is what a person reads. gcd's training run at n = 10000 (`sources/s1-kernel-profiles/gcd-10000.profile.txt`, recorded by the ticket's agent):

```text
ctk-js-profile/1, V8 12.4.254.21, recorded by ign, 1 run (js/gcd n=10000)
gcd#5e49917f9e73  invocations 10000, back edges 117230
  /0    compare strict_eq  smi  (127230)
  /1    binary mod  smi -> smi  (117230)
run#9ac4b932a624  invocations 1, back edges 10000
  /0    compare le  smi  (10001)
  /1    binary bitor  smi -> smi  (10000)
  /2    binary add  smi -> smi  (10000)
  /3    binary mod  smi -> smi  (10000)
  /4    binary mul  smi -> smi  (10000)
  ...
  /8    call call  gcd#5e49917f9e73 x10000  -> smi  (10000)
  /10   unary inc  smi -> smi  (10000)
```

Slot 1 of `gcd` is the `%`: 117,230 runs, Smi operands, Smi results. That one line is the fact the static types could not provide.

### 3.2 Where the interpreter tells the recorder

The recorder needed no change to the toolkit's interpreter. The toolkit's `Module.run` passes each value's own `attrs` object to its op's `eval`, and no two values share one, so an object keyed by `attrs` identifies the op being evaluated without a function stack. `src/ir.ts` wraps the `eval` of every op with a feedback slot (and the three slotless tests) when the runtime has a recorder:

```ts
for (const n of FEEDBACK_OPS) {
  const f = Ign.opNamed(n).spec.eval!;
  Ign.extend(n as any, {
    eval: (args: unknown[], attrs: any, rt: Rt | undefined) => {
      const fb = rt?.feedback;
      if (!fb) return f(args, attrs, rt);
      const h = fb.before(n, attrs, args);
      const r = f(args, attrs, rt);
      fb.after(h, r);
      return r;
    },
  });
}
```

`after` is called only when the op returns, not when it throws, so an exception caught by a handler is not recorded as an undefined result. Back edges are counted by wrapping ign's `jump` control. Without a recorder the cost is one property read per op. With one, the diary's step 2 measured the interpreter's slowdown on six kernels at their interpreter sizes: fib ×1.04, loop ×1.35, mandel ×1.12, series ×1.27, strbuild ×1.87, closures ×1.28. All twelve kernels trained in 7.0 s of wall time, each run printing node's output (diary, step 2).

Two first-run failures show where V8's slot model is not one op per slot. `interp.test.ts`, which now records every corpus program it runs, failed on 4 of 87 programs:

- `ProfileError: ops#3803f2e835fa@139: a test to_boolean in one profile, a test not in the other`. V8's `ToBooleanLogicalNot` becomes two ign tests at one bytecode offset; the site is now the first, the one on the bytecode's operand.
- `postfix#598e627d00b2/0: a unary to_numeric in one profile, a unary inc in the other`. A postfix `x++` is one V8 instruction with one slot, which ign splits into `to_numeric` and `inc`. A slot now unites the ops of one kind (`op: "inc|to_numeric"`), as V8's slot does.

### 3.3 Keys, staleness and merging

A profile entry must find its op in a later compile of the same program, and must be joinable with V8's data. Both needs are met by the function key. `program.ts`'s `functionKey` computes `name#sha256(bytecode)[:12]`, ranked `.k` when a name and digest repeat, exactly as trace-repl's `pkg/v8/model.go` does over the same listing bytes. The diary checked this on mandel: `point`'s key is `point#55160ecf8fad`, the id trace-repl's guide shows for the same function. apps/js's own function names (`f0`, `point#2`) are never keys, because they change when functions are added.

A function whose bytecode changed gets another key, so its old entries go unused and it compiles as if it had never run. The compiler reports the match (`profile: 3 of 3 functions profiled`, *printed for this report* for gcd with `--stats`). Merging is a union of kinds, targets, maps and holders, and a sum of counts; a call or property slot with more than four targets stays megamorphic.

The training size matters, and the design knew it from V8 (CTK-JS-012 §2.4): series' `(k + 1) * (k + 1)` leaves int32 at k + 1 = 46341, and V8 deoptimized there. The profiles record the same thing. Slot 10 of series' `run` is `smi -> smi` when trained at 40000 and `smi -> smi|heapnumber (Smi inputs overflowed)` at 50000, and `profile merge` of the two keeps the overflow (diary, step 3). The benchmark trains every kernel at a `train` size of its own (`tools/bench-js/js.ts`: gcd 10,000 against a timed 3,000,000; collatz 1,500 against 1,000,000; series 50,000 against 5,000,000), so a profiled build is never trained on the input it is timed on.

### 3.4 Checked against V8's feedback vectors

The coordinator asked, once trace-repl for apps/js (PR #55) had merged, for the profiles to be cross-checked against V8's own feedback. `scripts/01-v8-feedback.sh` captured the twelve training programs under node 22.23.5 into one trace-repl archive and printed each logged feedback slot; `scripts/02-compare-feedback.ts` mapped each recorded profile slot to the V8 state its kinds imply and compared, by slot key. The result (`sources/s1-v8-compare.txt`, quoted):

```text
agree: 152, DIFFER: 5, both unexecuted: 1, V8 logged earlier (below ours): 7
DIFFER     numstr    digits#af612773384d/0   GetNamedProperty a0, [0], [0]  V8 POLYMORPHIC        ours MONOMORPHIC ( -> smi; 66114 runs)
DIFFER     numstr    digits#af612773384d/3   GetNamedProperty a0, [1], [3]  V8 POLYMORPHIC        ours MONOMORPHIC ( -> receiver; 56114 runs)
DIFFER     numstr    run#343bace5b575/15     GetNamedProperty r2, [2], [15] V8 POLYMORPHIC        ours MONOMORPHIC ( -> smi; 5000 runs)
DIFFER     numstr    run#343bace5b575/29     TestEqualStrict r5, [29]       V8 CompareOp:Number   ours CompareOp:SignedSmall (smi -> ; 5000 runs)
DIFFER     trycatch  guarded#60710ea22869/3  BitwiseOrSmi [0], [3]          V8 BinaryOp:Number    ours BinaryOp:SignedSmall (smi -> smi; 15000 runs)
V8 logged earlier (below ours)  series  run#a9dce0301c7a/10  Mul r7, [10]   V8 BinaryOp:SignedSmall  ours BinaryOp:Number (… overflow; 50000 runs)
...
```

Of 165 slots with V8 feedback, 152 agree. The other thirteen fall into four groups, each with a cause:

| group | slots | cause |
|---|---:|---|
| V8 logged earlier | 7 | V8 writes a feedback vector to its log when TurboFan compiles the function, before the run ends. series' multiplication had not yet overflowed, and the five operations after the loop had not yet run (`BinaryOp:None`) |
| both unexecuted | 1 | a slot neither run reached |
| integral doubles | 2 | V8's kinds follow representations: `-0 + 1` and `0.125 * 8` are HeapNumbers holding 1, so a later `\| 0` or `===` records Number. The interpreter's values are host numbers, and the recorder calls any int32 a Smi |
| string maps | 3 | V8 keys a string receiver by its map (sequential, cons, sliced, one- or two-byte) and saw two; the recorder sees one primitive kind |

The integral-double difference had a consequence for the guards. apps/js's runtime boxes doubles as V8 does (a double result of a generic addition is a HeapNumber even when its value is 1), so compiled code meets HeapNumbers where the profile says Smi. The decision recorded in CTK-JS-012 §8.1: `untag_int32`'s cold path accepts a HeapNumber whose value is an int32 before it bails out, which is what V8's CheckedTaggedToInt32 does for Number feedback. That makes the value-based kinds of the interpreter sound to speculate on. The string-map difference is left to CTK-JS-007, whose string access will check the instance type, not one map.

The first comparison reported eight more differences, and they were in the comparison, not the profile: V8 records `SignedSmallInputs` only for Div and Mod, and records Number for an Add, Sub, Mul, Inc or Negate of Smis that overflowed. The diary's step 4 says so, and §8.1 now documents V8's encoding as "not a disagreement". The same section records an observation for whoever joins deopts to sites later: the bytecode offset in a deopt trace is where execution resumes, not always the failing instruction (series' overflow at `(k + 1) * (k + 1)` was reported at offset 13, the loop header's `TestLessThan`), so such a join should keep both offsets.

## 4. Guarded code (S2)

### 4.1 Two type maps

CTK-JS-013 landed static number types and direct entries before any guard was written, and that changed three choices of the original design. The diary's step 5 records them, and the memory note on design changes asked for them to be written into CTK-JS-012 §5.9 ("As built") before code, which they were (commit 1c10568).

`numberTypes` now runs twice. T0 is CTK-JS-013's fixed point; its types are facts. T1 is the same fixed point given a `narrow` function from the profile (`src/narrow.ts`), which may return a narrower type for an ign value whose T0 rule gives `number` or `any`:

| ign value | narrowed by |
|---|---|
| an op with result feedback | its result kinds: only `smi` → int32 where an int32 pays (section 4.2), else number from `any`; only `smi` and `heapnumber` → number (from `any` only) |
| a declared parameter, or a context slot's value | the operand kinds of its uses that have operand feedback, followed through the block parameters it is passed to, when at least one such use ran |
| a block parameter | never; it takes the join of its incoming values, as in T0 |
| a site that bailed out (S7) | never |

Only functions worth it are narrowed: those whose invocations plus back edges reach `HOT = 10`, and that have no exception handler (a guard splits a block, and the part before it would lose the handler edge). The set of narrowed values is what needs a guard. Because T1 ⊑ T0 holds value by value, every conversion from the speculative region to the generic one widens: int32 to float64 or tagged, float64 to tagged.

### 4.2 Where an int32 pays

The first full version narrowed every Smi-only value to int32, and fib showed why that was wrong. Reading fib's compiled code with its profile (diary, step 6): a guard at entry, two result guards and four conversions per call, where the static types' code is all doubles with no check at all. After CTK-JS-013 an unboxed double already computes without calls; `n - 1`, `n < 2` and `fib(n-1) + fib(n-2)` cost the same in float64 as in int32. A guard only pays where an int32 makes an operation cheaper. `narrow.ts` states the rule as a reachability question:

```ts
/** the ops an int32 operand makes cheaper than a double: the bitwise ones (no ToInt32), the remainder (an integer
 * division, not fmod), a keyed access's key */
const INT32_USES = new Set(['bitand', 'bitor', 'bitxor', 'shl', 'sar', 'shr', 'bitnot', 'mod', 'get_keyed', 'set_keyed']);
/** the ops through which an int32 stays one (the speculated arithmetic, a block parameter) */
const INT32_CARRIERS = new Set(['add', 'sub', 'mul', 'inc', 'dec', 'neg', 'to_number', 'to_numeric']);

function int32Pays(v: V): boolean {
  ...
  if (v.kind === 'mod' && !(v.args as V[]).some(a => a.kind === 'call')) return true;
  const reaches = (x: V, depth: number): boolean => {
    if (seen.has(x) || depth > 8) return false;
    seen.add(x);
    for (const u of x.uses as V[]) {
      if (INT32_USES.has(u.kind)) return true;
      if (INT32_CARRIERS.has(u.kind) && reaches(u, depth + 1)) return true;
      for (const e of (u.edges ?? []) ...)   // through the block parameters it is passed to
        ...
    }
    return false;
  };
```

A value pays when it is a remainder, or reaches through arithmetic and block parameters (at most 8 steps) a bitwise op, a remainder or a keyed access. A Smi-only `any` that does not pay becomes a double, whose untag is as cheap as an int32's. With this rule fib keeps its static code, and gcd, collatz and primes keep their integer loops.

The exception for a remainder of a call's result came from a gate failure (section 7.3): `squares`' `square(k) % 1000` was narrowed even though `square`'s result is a double by its signature, so the remainder was computed as `fmod`, then guarded to int32, then converted back to a double for `s +=`. Such a remainder now pays only through its uses.

### 4.3 Guards at definitions, signatures from T0

The original design (§5.2) placed checks on operands at each use. As built, each narrowed value is guarded once, where it is defined, and every use after that sees the narrow representation. A loop phi of a parameter and an int32 would otherwise convert on every iteration.

| what | the guard | bails out |
|---|---|---|
| an arithmetic op whose T1 operands are int32 and whose result is narrowed to int32 | the checked op itself (`checked_int32_add`, `_mul`, `_mod`, with overflow, zero and minus-zero checks) | before the op, with its operands |
| any other narrowed op | the op as T0 computes it, then `checked_float64_to_int32`, `untag_int32` or `untag_float64` | after the op, with its result |
| a narrowed declared parameter | the same conversion, at the function's entry | to the generic region's entry |

Every guard takes a `bailout_state {to, site}` value, which lists the values live at the guard and names its resume block. It replaces the old `frame_state {mode: resume}`, whose target would have been an interpreter frame.

A direct entry's parameter and result representations stay T0's. The design's first proposal gave fib an int32 parameter and an int32 result in its signature; §5.9 explains why that is unsound here. A caller's generic region passes T0 values, and it has nowhere to bail out to, so it must not have to guard an argument; a callee's generic region returns T0 values. What T1 knows about a call crosses the boundary as guards instead: the callee narrows its parameters at its entry, and the caller narrows the call's result after it, from the call slot's result kinds.

### 4.4 Resume blocks and the generic region

The decision D3 is that a bailout is a jump within the function. With a profile, gcd compiles to this tjs (*printed for this report*, `tjs …/gcd-10000.listing gcd --whole --profile …/gcd-10000.profile.json`):

```text
fn gcd(%closure, %receiver, %a0, %a1) {
  entry:
    %6 = bailout_state gcd#5e49917f9e73@entry to resume1 ()
    %7 = checked_float64_to_int32 %a0, %6
    %8 = checked_float64_to_int32 %a1, %6
    %9 = runtime_call FunctionContext %closure
    jump b0(%8, %7)
  b0:
    %4 = arg int32
    %5 = arg int32
    %10 = int32_constant 0
    %11 = int32_eq %4, %10
    br %11, b24(), b6()
  b6:
    %14 = bailout_state gcd#5e49917f9e73@8 to resume2 (%4, %5)
    %15 = checked_int32_mod %5, %4, checks=zero,minus_zero, state=%14
    jump b0(%15, %4)
  b24:
    %16 = int32_to_float64 %5
    ret %16
  resume1:
    jump generic_entry()
  resume2:
    %12 = arg int32
    %13 = arg int32
    %19 = int32_to_float64 %12
    %20 = int32_to_float64 %13
    jump generic_b6(%19, %20)
  generic_entry:
    %21 = runtime_call FunctionContext %closure
    jump generic_b0(%a1, %a0)
  generic_b6:
    %17 = arg float64
    %18 = arg float64
    %24 = float64_mod %18, %17
    jump generic_b0(%24, %17)
  generic_b0:
    %22 = arg float64
    %23 = arg float64
    %25 = int32_constant 0
    %26 = int32_to_float64 %25
    %27 = float64_eq %22, %26
    br %27, generic_b24(%23), generic_b6(%22, %23)
  generic_b24:
    %28 = arg float64
    ret %28
}
```

Five things in this listing are the design:

- **The signature is T0's.** `%a0` and `%a1` arrive as doubles, because `gcd#direct`'s parameters are typed by its call sites without a profile. The profile narrows them at the entry, with `checked_float64_to_int32` and one shared bailout state whose site is `gcd#5e49917f9e73@entry`.
- **The remainder is the guard.** `checked_int32_mod` with `checks=zero,minus_zero` is the narrowed op itself: its operands are int32s, its result is narrowed to int32, so it bails out *before* the op (with the operands `%4, %5`) when the divisor is 0 or the result would be −0 (a negative dividend with a zero remainder).
- **The result converts back.** `b24` returns `int32_to_float64 %5`, because the result representation is T0's `float64`.
- **A resume block converts and jumps.** `resume2` takes the live values at their T1 representations (`int32`), widens them to T0's (`float64`) and jumps to `generic_b6`, the generic copy of ign block `b6` from the resume point on. `resume1`, for the entry guard, has nothing to convert: the parameters are still the T0 doubles.
- **The generic region is the static code.** `generic_b0`, `generic_b6` and `generic_b24` are the blocks of the no-profile listing in section 2.2, with the same `float64_mod`. Once a guard has failed, the rest of the call runs as CTK-JS-013 would have compiled it.

```mermaid
flowchart TD
  E["entry: a0, a1 (float64, T0 signature)"] -->|"checked_float64_to_int32 ok"| L["b0 / b6: int32 loop<br/>checked_int32_mod"]
  E -.->|"fails"| R1["resume1 (cold)"]
  L -.->|"divisor 0 or result -0"| R2["resume2 (cold): int32 -> float64"]
  L --> RET["b24: ret int32_to_float64"]
  R1 -.-> G0["generic_entry (cold)"]
  R2 -.-> G6["generic_b6 (cold): float64_mod"]
  G0 -.-> GB["generic_b0, generic_b24 (cold): T0 code"]
  G6 -.-> GB
  style R1 fill:#eee
  style R2 fill:#eee
  style G0 fill:#eee
  style G6 fill:#eee
  style GB fill:#eee
```

Two details of the generic region are not visible in gcd but matter in larger functions.

**Every block of the generic region takes its values as block parameters.** A generic block is an ign block "from one op on": from its start, with its own parameters plus every ign value live into it; or from a resume point, with the values live there. All are at T0's representations, and constants are made again. The region therefore never relies on dominance from the speculative code. The alternative the design considered, a generic region in dominance form sharing the speculative region's values, fails because a resume edge enters the region in the middle, where a value of a dominating block may never have been computed on that path. Liveness (`ignLiveness`) is what tells each resume block and each generic block which values to take.

**Each op appears in the generic region at most once.** The first version translated, for each resume block, the rest of its ign block. A long block with many guards was then copied once per guard, which is quadratic. It was found by a wrong profile (section 7): under a profile of Smis only, the corpus program `doubles.js`'s top level became hot and full of guards, and the x86-64 emitter failed with `RangeError: Maximum call stack size exceeded` at `packages/backend/src/x64/module.ts:237` (`text.push(...body)`), one function's assembly too long to spread into an array push (diary, step 6). The fix makes every resume point a **cut**: the generic copy of an ign block is split at its resume points, each piece runs to the next cut and jumps to the next piece, and a resume block only converts and jumps. collatz's `steps` shows the cuts (*printed for this report*, the generic half of its tjs with a profile):

```text
  resume2:
    %18 = arg float64
    %19 = arg int32
    %33 = int32_to_float64 %19
    jump generic_b28_1(%18, %33)
  resume3:
    %23 = arg float64
    %24 = arg int32
    %36 = int32_to_float64 %24
    jump generic_b28_3(%23, %36)
  ...
  generic_b28_1:
    %31 = arg float64
    %32 = arg float64
    %38 = int32_constant 3
    %39 = int32_to_float64 %38
    %40 = float64_mul %32, %39
    %41 = int32_constant 1
    jump generic_b28_3(%31, %40)
  generic_b28_3:
    %34 = arg float64
    %35 = arg float64
    %42 = int32_constant 1
    %43 = int32_to_float64 %42
    %44 = float64_add %35, %43
    jump generic_b36(%44, %34)
```

ign block `b28` computes `3 * x + 1` with two guards, the checked multiply (resume point 1) and the checked add (resume point 3). Its generic copy is two pieces, `generic_b28_1` and `generic_b28_3`; `resume2` enters at the multiply, `resume3` at the add with the product already computed. The first piece falls through into the second, so `3 * x` and `+ 1` each appear once in the generic region however many guards resume in that block.

### 4.5 What lowering makes of a guard

In whole.ts's lowering, a guard's check is a value `c`, and `bailIf` branches on it:

```ts
const bailIf = (c0: V, state: V): void => {
  const c = w.forced?.(w.guards.n++) ? rt.int32(1) : c0;
  const cont = b.block(`ok${++conts}`) as Block;
  if (COLD.has(b.current as Block)) COLD.set(cont, true);
  const resume = start.get(f.block(state.attrs.to as string))!.to(...(state.args as V[]).map(of));
  if (w.counters === null) b.br(c, resume, cont.to());
  else {
    // S7: the state's counter incremented on the way to its resume block
    ...
  }
  b.at(cont);
};
```

The `forced` hook is how tests make guards fail on purpose (section 7). A checked double-to-int32 conversion tests that the double converts to an int32 and back exactly, and is not −0:

```ts
/** 1 when the double d is not the int32 i (NaN, a fraction, out of range, or -0) */
const notInt32 = (d: V, i: V): V =>
  b['i32.or'](b['f64.ne'](b['f64.convert_i32_s'](i), d), b['i32.and'](b['i32.eqz'](i), b['i64.lt_s'](b['i64.reinterpret_f64'](d), b['i64.const'](0n))));
```

The x86-64 code of `gcd#direct` with its profile (*printed for this report*, `asm … 'gcd#direct' --whole --profile …`, 200 lines) shows both halves. At the entry, each parameter goes through the new one-instruction `trunc_sat` fast path (section 8.3) and `notInt32`:

```asm
  cvttsd2si esi, xmm0          ; a0 truncated, or the integer indefinite
  cmp esi, 1
  jno .Lx309                   ; not the minimum: done
  ...                          ; NaN or out of range (cold side)
.Lx309:
  xorps xmm2, xmm2
  cvtsi2sd xmm2, esi           ; back to a double
  ucomisd xmm2, xmm0
  setne cl                     ; differs: a fraction or out of range
  ...                          ; or 0 from a negative double: -0
  test ecx, ecx
  jne .L__ctkw_f206_8          ; bail out to the generic region
```

The loop itself is integer code with one `idiv`:

```asm
.L__ctkw_f206_3:
  mov rsi, rcx                  ; a = b
  mov rcx, rdx                  ; b = t
.L__ctkw_f206_4:
  test ecx, ecx                 ; while (b !== 0)
  jne .L__ctkw_f206_6
  ...                           ; return a as a double
.L__ctkw_f206_6:
  test ecx, ecx                 ; checked_int32_mod: divisor zero?
  je .L__ctkw_f206_11           ;   bail out
.L__ctkw_f206_7:
  mov rax, rsi
  ...
  cmp ecx, -1
  jne .Lx313
  xor edx, edx                  ; x % -1 is 0 (idiv would trap on INT_MIN)
  jmp .Lx314
.Lx313:
  cdq
  idiv ecx
.Lx314:
  test edx, edx                 ; minus-zero check: remainder 0 and a < 0
  sete al
  ...
  jne .L__ctkw_f206_11          ;   bail out
  jmp .L__ctkw_f206_3
```

Two inefficiencies are visible and not fixed: the divisor is tested for zero twice (the loop condition and the remainder's own check; mid's simplifier does not yet use the dominating `b !== 0`), and the function context is loaded at entry although nothing uses it (the #54 report noted the same load).

### 4.6 What is not speculated

Functions with an exception handler are not narrowed, because a guard splits a block, and the ops before the guard would lose their handler edge (a `catch_branch` follows a throwing op in ign). The trycatch kernel is therefore compiled from T0 alone; it is already about 30 times faster than node, because node's exception path is slow. Functions below the hotness threshold of 10 are not narrowed either; the design's question of what threshold suits the package ladder, where most functions are cold, is still open.

## 5. Calls (S4)

### 5.1 Call-target guards

CTK-JS-013 turned calls of statically known callees into direct calls. A call through a value the compiler cannot resolve (a parameter, a closure made in a loop) still went through `CallFunction` and the function table. When the profile says a call slot always reached one function of the program, whether through one closure or many closures of the same function literal, `narrow.ts`'s `callTarget` names it, and whole.ts emits a guard and a direct call:

```ts
else if (k === 'call' && (T.callees.has(v) || (!generic && T.guardedCallees.has(v)))) {
  ...
  const target = known ?? T.guardedCallees.get(v)!;
  ...
  if (!generic && T.hotCalls.has(v)) HOT_CALL.set(c, true);
  ...
  if (!known) b.check_closure(tagged(x), bailoutState(null), { target });
```

`check_closure` lowers to a call of the runtime's `IsClosureOf`, which is true when the value is a JSFunction whose shared function info is the target's; the shared function info is an image object, so the comparison is with a constant. The guarded call's result has the callee's signature type, and the caller narrows it further only from the call slot's own result kinds.

In closures, the training run shows why the guard is on the function literal and not on a closure: `compose(add3, adder(i & 15))` makes a new composed closure on every iteration, and its call `f(i)` sees 15,000 different closures of one literal:

```text
run#b073e8b690c3  invocations 1, back edges 15000
  ...
  /11   call call  #7f06f71eef33 x15000 (many closures)  -> smi  (15000)
  /13   binary add  smi -> smi  (15000)
  /14   call call  #8da8936b63c9 x15000  -> smi  (15000)
```

V8 records the same call as `POLYMORPHIC` with `FeedbackCell[many closures]` (CTK-JS-012 §2.4). The ticket's two-variant comparison of closures' `run` through trace-repl (`sources/two-variants/closures.json`) shows the change per bytecode instruction after mid's optimizer: the call `CallUndefinedReceiver1 r4, r3, [11]` (`f(i)`) grows from 36 to 98 mid ops (the closure guard, the inlined callee's int32 arithmetic and the conversions), `inc()` from 16 to 75, and the function as a whole from 309 to 543 ops after value numbering, the generic copy included.

### 5.2 Profile-weighted inlining

`steps#direct` in collatz and `isPrime#direct` in primes were not inlined into `run` after the first version: each has two call sites, one in the speculative region and one in the generic one, and each was above mid's inlining limit (diary, step 6). The toolkit change 4c94c0a adds a mark, `HOT_CALL`, beside the existing `COLD`:

```ts
/**
 * Calls marked as often run (a front end's profile: apps/js's training runs, CTK-JS-014): the inliner copies their
 * callees up to `InlineOptions.maxHotCallee` values rather than `maxCallee`. Like COLD a hint: a pass that rebuilds the
 * call may drop it, which costs only an inlining.
 */
export const HOT_CALL = tk.attr<true>('mid.hot-call', { follows: 'replace' });
```

The inliner's test becomes `hot > (HOT_CALL.has(c) ? maxHotCallee : maxCallee)`, with `maxHotCallee` defaulting to four times `maxCallee`; the caller's growth limit is unchanged. `{ follows: 'replace' }` means the mark moves to a value that replaces the call. apps/js marks the direct calls of call slots that ran at least `HOT` times in a speculated function. With it, collatz's `steps` and primes' `isPrime` are inlined into `run`'s speculative loop; closures' composed inner function, with its guards, is still above the limit (160 values, diary step 7). The test in `packages/mid/test/opt.test.ts` inlines a 10-step chain at a marked call and keeps it a call at an unmarked one; a 20-step chain stays a call at both.

collatz's `run` with its profile, after mid's optimizer (*printed for this report*, `mid … 'run#direct' --whole -O --profile …`), shows the inlined loop. The guard at `steps`' entry converts `x` (a double, since `(i % 99999) + 1` does not pay as an int32 by itself), and the loop is int32 with overflow-checked multiply and add, each bailing out to the inlined copy of `steps`' generic region:

```text
  steps#direct.b9.i2292:
    %319 = i32.const 1
    %320 = i32.and %292, %319
    br %320, steps#direct.b28.i2294(), steps#direct.b21.i2293()
  steps#direct.b21.i2293:
    %321 = i32.const 1
    %322 = i32.shr_s %292, %321
    jump steps#direct.b36.i2296(%322)
  steps#direct.b28.i2294:
    %323 = i32.const 3
    %324 = i32.mul %292, %323
    %325 = i32.mul_overflow %292, %323
    br %325, steps#direct.resume2.i2298(), steps#direct.ok2.i2295()
  steps#direct.ok2.i2295:
    %326 = i32.const 1
    %327 = i32.add %324, %326
    %328 = i32.add_overflow %324, %326
    br %328, steps#direct.resume3.i2297(), steps#direct.b36.i2296(%327)
  steps#direct.b36.i2296:
    %294 = arg
    %329 = f64.const 1
    %330 = f64.add %293, %329
    jump steps#direct.b2.i2291(%294, %330)
```

This is where D3's claim that "inlining composes" becomes concrete: the inlined callee brought its resume blocks and generic region with it (`steps#direct.resume2.i2298` jumps to `steps#direct.generic_b28_1.i2314`), so a failed guard inside the inlined code resumes in the callee's own generic copy, which returns a T0 value to the caller's continuation. Nothing had to be reconstructed. The counter `k` (`%293`, `%330`) stays a double: it is only incremented and returned, so an int32 does not pay for it.

On x86-64 the diary's step 7 notes a remaining cost: for `i32.mul` followed by `i32.mul_overflow`, the selector emits `imul eax, edx, 3` and then `imul r11d, edx, 3; jo` for the branch, the operation twice, because the backend's branch cannot define a value. That is left open.

## 6. Failed guards fed back (S7)

An ahead-of-time compiler has no later chance to recompile a function whose guard keeps failing. The offline form of V8's deopt-and-recompile loop is a counter per guard. With `countBailouts`, whole.ts allocates an image ByteArray with one 32-bit counter per bailout state, and `bailIf` increments it on the way to the resume block (the `else` branch above). At exit, the runtime's `DumpBailouts` prints each nonzero counter as `ctk-js-bailout <i> <count>` on standard error; `bailoutCounts` turns those lines into profile `bailouts` under each guard's site key, and `withBailouts` adds them to the profile. At the next compile, `narrow.ts` narrows nothing at a site that bailed out.

The diary's step 6 shows the loop on series before the int32 rule of section 4.2 existed: trained at 40,000 and run at 50,000, `bailout run#a9dce0301c7a@65 checked_int32_mul x1`; recompiled with the fed-back profile, no bailout and the same output. A forced bailout shows the counting on gcd (*printed for this report*, `run …/gcd-10000.listing --whole --engine native --profile … --count-bailouts --bail 3`):

```text
70566
bailout gcd#5e49917f9e73@entry checked_float64_to_int32 x10000
```

`--bail 3` seeds the choice of guards that always fail; here it chose gcd's entry guard, so all 10,000 calls ran in the generic region, and the output is still node's (70566).

## 7. Testing with wrong profiles

### 7.1 Why a right profile is not enough

The generic region runs only when a guard fails, and with the program's own profile almost no guard fails. Code that runs only on rare paths hides bugs, so CTK-JS-012 §9.1 required, from S2 on, **adversarial profiles**: compile every corpus program with profiles that are wrong on purpose, and with guards that fail on purpose, and require node's output every time. `adversarialProfile` in `profile.ts` rewrites a profile's operand and result kinds:

```ts
export function adversarialProfile(p: Profile, kinds: Kind[] | { seed: number }): Profile {
  let h = Array.isArray(kinds) ? 0 : kinds.seed >>> 0;
  const pick = (own: Kind[] | undefined): Kind[] | undefined => {
    if (Array.isArray(kinds)) return kinds;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) + 0x9e3779b9;
    h >>>= 0;
    const choices: (Kind[] | undefined)[] = [['smi'], ['heapnumber'], ['smi', 'heapnumber'], own];
    return choices[h % 4];
  };
  ...
  for (const [k, fp] of Object.entries(p.functions)) {
    ...
    functions[k] = { ...fp, invocations: Math.max(fp.invocations, 1000), slots };
  }
```

Every function is made hot (at least 1,000 invocations), so every function is speculated, and every slot claims Smis only, doubles only, or a seeded mix. Forced bailouts (`WholeOptions.bailouts`, the CLI's `--bail all|SEED`) make every guard, or a seeded third of them, fail unconditionally.

### 7.2 The test files

The variants are split over three files so that the gate runs them side by side (`test/guarded.ts` holds the shared harness):

| file | variants |
|---|---|
| `guarded-right.test.ts` | the program's own profile; the same under the collector's stress mode (a collection every 7 allocations) |
| `guarded-wrong.test.ts` | Smis only; doubles only; a seeded wrong profile |
| `guarded-bailouts.test.ts` | every guard failing; seeded failures under the collector's stress mode (every 5) |
| `guards.test.ts` | the cheapest level: narrowing, liveness and the regions' shape over tjs only, without running; 7 s (diary, step 5) |

By default they run 12 corpus programs whose numbers a profile narrows, natively only (WebAssembly under `TK_CHECKS`), because each variant is a separate compile. The diary's step 5 measured one variant of gcd at about 2.1 s to compile, 3.4 s on mid's interpreter, 5–6 s natively and 5.4 s as WebAssembly, "almost all of it the runtime's", since every whole program carried the whole runtime at the time. That measurement is the seed of section 9.

With `CTK_JS_GUARDED_PROGRAMS=all`, every corpus program runs, with the program compiled without a profile as the reference (some corpus programs print an uncaught error where node does not, because they use library features apps/js lacks). The diary's step 8 quotes the run: "ℹ tests 126 … ℹ pass 126 ℹ fail 0 … ℹ skipped 0", 1083 s, natively with checks off. Every one of the 42 corpus programs compiles whole and prints the unprofiled compile's output under its own profile, its own profile with a collection every 7 allocations, Smis only, HeapNumbers only, a seeded random profile, every guard failing, and seeded failures with a collection every 5.

### 7.3 What the wrong profiles found

Three faults were found by this testing, none of which a right profile showed:

- **The quadratic generic region** (section 4.4), found under a profile of Smis only on `doubles.js` and `mixed.js`.
- **A parameter narrowed but not guarded.** `doubles.js` with a profile of Smis only printed `1 -1` for `remainder(half(11), 2), remainder(-7, half(5))`, where node prints `1.5 -2` (diary, step 5). `numberTypes` narrowed a parameter lazily, when a rule first read it; nothing in `remainder` read it before `wholeFunction` collected the set of narrowed values, so the parameter had no guard and its use converted an unguarded double with ToInt32. Every declared parameter's narrowing is now computed before the fixed point. This is the one fault in the ticket that printed a wrong number rather than failing loudly, and only a wrong profile could reach it.
- **Stale corpus counts and a stale test.** Gate r3260 failed 14 of 1129 required items on both hosts: `generic.test.ts` and `tjs.test.ts` count the corpus's compiled functions (`117 !== 108`, `86 !== 77`), and `profiles.js` added 19 functions; and `profile.test.ts`'s stale-entry test expected `square` to differ with a profile, which it no longer did under the int32 rule. Looking at `squares` under its own profile then led to the call-result rule of section 4.2.

The ticket also planted two faults deliberately, as the test playbook asks (§4.4): recording overflow only for unary ops (two failures in `profile.test.ts`, "arithmetic kinds, and Smi inputs that overflowed" and the series training-size test), and, for the toolkit's `trunc_sat`, a wrong maximum (`t32(2) = [7ffffffe]` in `apps/wasm/test/trunc-sat.test.ts`). Both were caught and reverted.

## 8. Three toolkit changes

Each is a separate commit in `packages/` with tests in both checks modes, and each is general rather than apps/js-specific.

### 8.1 `x * 2.0` as `x + x`

mandel's `point` computes `2 * zr * zi`; TurboFan's code for it is an addition. mid's `simplify` now rewrites a float multiplication by the constant 2.0 (f64 or f32, either operand order) into an addition of the other operand to itself:

```ts
// x * 2 as x + x: both are the exact double of x rounded once (NaN, the infinities and -0 alike), an addition in
// place of a multiplication (apps/js's mandel: 2 * zr, CTK-JS-014)
if ((k === 'f64.mul' || k === 'f32.mul') && v.args.length === 2) {
  const [x, y] = v.args as V[];
  const two = (c: V): boolean => c.kind === `${w}.const` && c.attrs.bits === TWO[c.kind];
  if (two(y) || two(x)) {
    const z = two(y) ? x : y;
    return make(v.fn.builder(v) as unknown as AnyBuilder, `${w}.add`, [z, z]);
  }
}
```

The rewrite is exact: multiplying by 2 and adding a value to itself both compute 2x rounded once, and agree on NaN, the infinities and −0. The constant is compared by its bits, so `-2.0` and `2.5` stay multiplications, which the test checks. This closes the one difference from TurboFan that the #54 report's section 11 left in `point`.

### 8.2 `HOT_CALL`

Section 5.2.

### 8.3 Signed `trunc_sat` in one instruction on x86-64

WebAssembly's `i32.trunc_sat_f64_s` truncates a double to an int32, saturating out-of-range values and giving 0 for NaN. x86-64's `cvttsd2si` truncates and gives the **integer indefinite** (the minimum, 0x80000000) for NaN and for every out-of-range value. The backend used to test NaN, the low side and the high side before converting: three compare-and-branch pairs on every conversion. The new sequence converts first and looks at the edge cases only when the result is the minimum:

```ts
// signed: cvtt*2si gives the truncation, or the integer indefinite (the minimum) for NaN and out of range. `cmp d,
// 1` overflows exactly for the minimum, so only then are NaN (0) and the high side (the maximum) told apart; a
// value that truncates to the minimum, or is below it, keeps it
convertInRange(w, from, fs, false, d, a);
emit(`cmp ${R(d, w)}, 1`);
emit(`jno ${done}`);
emit(`ucomi${fs} ${a}, ${a}`);
emit(`jp ${zero}`);
emit(`ucomi${fs} ${a}, ${bound(from, 0)}`);
emit(`jb ${done}`);
emitImm(d, w, w === 32 ? 0x7fffffff : 0x7fffffffffffffffn);
```

`cmp d, 1` computes d − 1, which overflows (sets OF) for exactly one signed value, the minimum. On the common path the conversion is `cvttsd2si; cmp; jno`, one conversion and one predicted branch. On the rare path, NaN becomes 0, a value at or above the upper bound becomes the maximum, and a value below the lower bound (or one that truncates to the minimum exactly) keeps the minimum, which is already the saturated result. The guards' `checked_float64_to_int32` and `float64_mod`'s inline test both use this conversion in hot loops; section 4.5's gcd entry shows it. `apps/wasm/test/trunc-sat.test.ts` checks the edges (NaN, the infinities, −0, fractions, each side of both ranges) natively against the reference interpreter, in both builds.

## 9. The compile-time fixes

### 9.1 Why every built-in was kept

Mid-way through S2, the coordinator relayed the user's request: stop S2/S4/S7 at a clean point and implement two compile-time fixes first, "1. Prune unreachable functions before mid's optimizer. … 2. Optimize once per program, not once per engine." S2 was at a clean point (everything committed and pushed at 0eeebae; gate r3312 PASS).

whole.ts already ran mid's `removeDeadFunctions` after the collector's root pass; its roots are the module's exports, its start function and its table segments. The diary's step 9 asked what kept every runtime function alive in fib, with 411 functions and 2 imports in the module: from `_start` alone, 71 functions are reachable through calls; the table's one segment has 174 entries, and with them all 413 (functions and imports) are reachable. The table holds every built-in function of the image, because `installBuiltins` asks `image.tableIndex(builtin)` for each method, getter and constructor of every built-in object (172 of the 174 entries; the rest are the program's adapters and stubs). An image JSFunction's code *is* its table index, and `CallFunction` calls through the table. There were no `func.addr` uses in reachable code, no `ref.func` globals and one exported function. So the table was the only reason: 342 functions were reachable only through built-in functions' table slots.

```mermaid
flowchart LR
  S["_start"] --> P["the program's functions"]
  P --> RT["runtime: generic ops,<br/>collector, console.log"]
  T["function table<br/>(a root)"] --> B1["every built-in:<br/>Math.max, charCodeAt,<br/>Array.prototype.map, ..."]
  B1 --> RT2["what only they call"]
  S -.->|"71 reachable"| RT
  T -.->|"with the table: all 413"| RT2
```

### 9.2 The pruning rule

`src/prune.ts` runs before the root pass and dead-function removal, and decides which built-ins a program can reach. A program reaches a built-in function only:

- by a property key its reachable code names: `Math.max`, `s.charCodeAt`, `new Array`, a getter such as `size`, or the runtime's own lookups (`toString` in ToPrimitive, `next` in iteration). A key is a constant of the code that reads it, an image string, so the keys a program can use are the image strings its reachable code (its own and the runtime's) contains;
- by the image JSFunction itself, a constant of reachable code (`rt.imageObject('ErrorConstructor')`);
- by enumerating properties, which only sees enumerable ones; none of the image's built-ins are enumerable, and one that were would be kept.

Two conditions make every built-in stay: a keyed load whose key may be a string (`o[k]`, where the static type of `k` is not a number; `speculateWhole` reports it as `dynamicKeys`), and a reachable `Object.getOwnPropertyDescriptor(s)`, which hands out the values of non-enumerable properties. The walk is a worklist over mid functions that follows calls and, for each `i64.const` in reachable code, asks the image whether the constant is a built-in function object or a string key:

```ts
for (const v of ir.fn(name).values() as Iterable<{ kind: string; attrs: { func?: number; value?: bigint } }>) {
  if (v.kind === 'call' || v.kind === 'func.addr') work.push(v.attrs.func!);
  else if (v.kind === 'i64.const') {
    const t = Number(v.attrs.value);
    const fn = image.builtinFunctions.get(t);
    if (fn !== undefined) want(fn);
    const s = image.stringAt(t);
    if (s !== undefined && !keys.has(s)) {
      keys.add(s);
      for (const b of byKey.get(s) ?? []) want(b);
    }
  }
}
```

Wanting a built-in adds its function to the worklist, so the runtime code it calls is walked too, and the keys that code names are added in turn. The rule is deliberately coarse: a key keeps *every* built-in under that key on any object (`map` keeps `Array.prototype.map` and `Map`'s and any other `map`), because the analysis does not know receivers.

**The failure mode is loud.** The table slots of built-ins found unreachable are not removed; they are pointed at one stub, and `removeDeadFunctions` then removes the built-ins and whatever only they called:

```text
// a built-in function whole.ts found no way for the program to reach (prune.ts): its table slot runs this, which
// stops the program, so that a wrong analysis is loud
builtin PrunedBuiltin(closure: Object, receiver: Object, newTarget: Object, argc: int32, argv: int32): Object {
  Abort(8);
}
```

If the analysis is wrong and the program does reach a pruned built-in, it aborts with "a built-in function the build found unreachable was called" instead of calling some other function. That property paid for itself one pull request later: when CTK-JS-011's library (PR #58) was merged with this one, five library programs aborted this way, because the runtime's iteration and regular-expression code reads built-ins by well-known symbol (`@@iterator`, `@@replace`), which are not image strings. The fix there, `image.stringAt(t) ?? image.symbolKeyAt(t)`, is one line in the code above; [[PROJECT REPORT - compiler-toolkit - ctk-js The Library in Compiled Code - Symbol Keys, Ordered Hash Tables With Forwarded Iterators, and Every Ladder Rung Compiled - A Technical Deep Dive]] (PR #58) tells that part.

### 9.3 How much it removes

Function counts, everything kept → pruned, on this branch's runtime (diary, step 9; the coordinator's figure of 504 functions was measured on CTK-JS-011's larger tree):

| program | functions | built-ins kept |
|---|---|---|
| fib (corpus) | 411 → 206 | 40 kept, 132 left out |
| arrays | 424 → 229 | |
| maps | 414 → 218 | |
| numbers | 481 → 292 | |
| order | 470 → 334 | 76 kept |
| the 13 benchmark kernels | 407–427 → 202–225 | |
| coercions, conversions, forin, machine, strmethods | everything kept | a keyed load with a string key |
| indexed | everything kept | reaches getOwnPropertyDescriptor |

Correctness was checked natively on every corpus program pruned: the 36 in `whole.test.ts`'s list print node's output, and the 6 others print exactly what they print unpruned. `whole.test.ts` passed 38 of 38, the benchmark check 52 of 52 (13 workloads × 4 builds), and `prune.test.ts` (new, 3 tests) checks the analysis's own properties without running: fib leaves out more than 100 built-ins and fewer than 60 % of the functions remain, `ConsoleLog` and `PrunedBuiltin` stay, `MathMax` and `StringPrototypeCharCodeAt` go; every built-in under a key a program names stays; and `strmethods` keeps everything because of a keyed load.

### 9.4 Optimize once, and what the native tests had been running

`engines.ts`'s `runWhole` ran mid's optimizer on a fresh copy for mid's interpreter and again for WebAssembly. The request assumed that "the native path optimizes internally again"; reading the code showed otherwise (diary, step 9). The native backend's `compileMid` runs legalization, hoisting, the vectorizer, unrolling and return duplication, but never `optimizeMid`. The native engine in the tests had been given the functions **unoptimized**: native tests ran code that the benchmark's builds, which run `optimizeMid` first, do not ship. Now one `optimizeMid` runs per program, cached in a `WeakMap` on the `WholeProgram`, and every engine takes a copy, native included:

```ts
const OPTIMIZED = new WeakMap<WholeProgram, WholeProgram['ir']>();
function optimizedOnce(p: WholeProgram): WholeProgram['ir'] {
  let ir = OPTIMIZED.get(p);
  if (!ir) {
    ir = p.ir.clone();
    optimizeMid(ir);
    OPTIMIZED.set(p, ir);
  }
  return ir;
}
```

This is a correctness improvement for the test suite as much as a speed one: every native result in apps/js's tests before this commit verified a path the shipped builds did not take.

### 9.5 Measured compile time

`scripts/04-compile-time.ts`, on the laptop, one run each, in milliseconds (diary, step 9; "arrays with checks on ran beside other tests, noisy"):

| program | checks | compileWhole all → pruned | optimizeMid all → pruned | mid | wasm | native | before total → after total |
|---|---|---|---|---|---|---|---|
| fib | off | 1402 → 909 | 2188 → 1315 | 665 → 313 | 1654 → 832 | 2955 → 1774 | 12395 → 5143 |
| arrays | off | 881 → 965 | 2484 → 1393 | 419 → 197 | 1994 → 783 | 3435 → 1591 | 12898 → 4929 |
| strmethods (keeps all) | off | 753 → 947 | 1571 → 2075 | 319 → 380 | 1286 → 1458 | 3582 → 2966 | 8403 → 7826 |
| fib | on | 3745 → 2616 | 9854 → 4646 | 906 → 746 | 3217 → 1776 | 6029 → 3422 | 35655 → 13206 |

"Before total" is the old flow (compile, two optimizer runs, mid, Wasm, native unoptimized); "after total" is compile pruned, one optimizer run, and the three engines on optimized functions. strmethods, which keeps everything, gains only from optimizing once.

On uu, per test file (gate r3312's job before, r3329's after; seconds; "other work on the hosts differed"):

| file | checks off | checks on |
|---|---|---|
| whole.test.ts | 892 → 515 | 1136 → 760 |
| guarded-right.test.ts | 255 → 305 | 693 → 519 |
| guarded-wrong.test.ts | 483 → 441 | 1096 → 741 |
| guarded-bailouts.test.ts | 328 → 333 | 779 → 552 |

The native-only guarded files with checks off got slightly slower or stayed equal, because they now pay one optimizer run they never had; the files that run more than one engine, or WebAssembly under checks, got faster.

## 10. The measurements

### 10.1 How they were measured

CTK-JS-008's protocol (`tools/bench-js/uu.sh LABEL --rounds 5`, a gate `timing` request on uu's reserved CPU 15; on bling, CTK-JS-008's detached script). The run time is the in-process time (native: the wall time) less the build's `js/startup`; the geometric mean is over the twelve kernels' ratios to node. Every cell's output equalled node's in every run. The "before" run is merged `main` after #54 (commit 16c958e, uu job j3212, 23:59 UTC); the "after" runs are at 0eeebae (uu r3325, bling detached), 02:02 UTC. Two caveats: the after runs predate the pruning and optimize-once commits (which change how tests compile; the benchmark builds already ran `optimizeMid`), and bling's report header says "not a timed run (no tools/uu/timed.sh): numbers for a look, not for a comparison".

### 10.2 uu (x86-64)

Run time in ms, median of 5 rounds (`sources/timing/ctk-js-014-uu-{before,after}.md`, measured by the ticket's agent):

| kernel | node | ours before | ours after | ours-pgo | ours-pgo-wasm | ours-pgo ÷ node |
|---|---:|---:|---:|---:|---:|---:|
| fib | 337 | 319 | 298 | 298 | 286 | 0.88 |
| loop | 450 | 172 | 173 | 173 | 245 | 0.38 |
| gcd | 543 | 610 | 588 | **394** | 386 | 0.73 |
| collatz | 245 | 915 | 752 | **228** | 449 | 0.93 |
| primes | 1005 | 1176 | 1067 | 1042 | 1046 | 1.04 |
| mandel | 17.6 | 16.5 | 16.7 | 16.6 | 23.4 | 0.95 |
| series | 24.3 | 19.8 | 20.0 | 19.8 | 21.4 | 0.82 |
| strbuild | 88.9 | 875 | 807 | 708 | 992 | 7.96 |
| numstr | 767 | 4042 | 3514 | 3381 | 2906 | 4.41 |
| closures | 41.2 | 291 | 285 | **215** | 243 | 5.22 |
| trycatch | 1755 | 59.8 | 53.9 | 51.7 | 56.1 | 0.03 |
| strsearch | 276 | 1394 | 1421 | 1459 | 1084 | 5.28 |
| **geometric mean ÷ node** | | **1.432** | **1.367** | **1.148** | **1.298** | |

### 10.3 bling (AArch64)

Geometric mean ÷ node: ours 1.177 → 1.186, ours-wasm 1.782 → 1.766, ours-pgo **0.996**, ours-pgo-wasm 1.497 (`sources/timing/ctk-js-014-bling-after.md`). The profiled native build's run time is, in geometric mean, node's. Per kernel, gcd 324 → 226 ms (node 370), collatz 326 → 116 ms (node 109), closures 148 → 99.0 ms (node 22.4).

### 10.4 Each kernel, from its compiled code

**gcd: 588 → 394 ms (ours → ours-pgo, uu).** The profile narrows the remainder to int32, so the loop is section 4.5's: `test`, `idiv`, the minus-zero test, two moves. Without a profile the loop is `float64_mod` with its inline integer test and a fallback call. On AArch64 the gain is similar in proportion (324 → 226 ms).

**collatz: 752 → 228 ms.** Without a profile, `x` is a double phi: `x & 1` and `x >> 1` each convert the double to an int32 (a `trunc_sat` and the exactness test), and `3 * x + 1` is float arithmetic. With the profile, `x` is an int32 at `steps`' entry, the loop is `i32.and`, `i32.shr_s`, and an overflow-checked multiply and add, and `HOT_CALL` inlines `steps` into `run` (section 5.2). collatz moves from 3.07× node to 0.93×. The ours-pgo-wasm build (449 ms) gains less; the diary does not analyse why, and this report does not either.

**closures: 285 → 215 ms.** Every call in `run`'s loop is now a `check_closure` guard and a direct call whose callee's arithmetic is int32 (section 5.1). closures remains 5.2× node because each iteration still allocates: `adder(i & 15)` and `compose(…)` make a context and a closure object each, which TurboFan's escape analysis removes after inlining (CTK-JS-012 §2.4: "closures are inlined across the closure creation behind a CheckClosure guard"). Escape analysis for closures is open.

**fib, mandel, series, loop: unchanged by design.** fib's values do not reach an op where an int32 pays, so it keeps its static double code (its two-variant comparison shows identical op counts with and without the profile). mandel, series and loop already got unboxed doubles statically in CTK-JS-013. series' profile narrows nothing at either training size: its squares reach no op where an int32 pays, and at 50,000 they overflow.

**The string kernels and trycatch.** strbuild, numstr and strsearch spend their time in property access on strings and in rtq's string builtins; map-specialized access is CTK-JS-007's (S6). strbuild's ours-pgo is 12 % faster than ours on uu (807 → 708 ms); the diary does not explain it. trycatch has an exception handler and is not speculated.

**ours without a profile also got faster on uu**, 1.432 → 1.367, and not on bling (1.177 → 1.186). That pattern matches the one change in this pull request that is specific to x86-64 and applies to every build: the `trunc_sat` fast path. Every double-to-int32 conversion in unprofiled code uses it: collatz's `x & 1` and `x >> 1` (915 → 752 ms), gcd's `float64_mod` test (610 → 588), numstr's `parseInt(a, 10) % 97` and `| 0` (4042 → 3514). This attribution is this report's inference from where the conversions are; the diary does not measure the change separately.

### 10.5 Training-size sensitivity

`tools/bench-js/uu.sh ctk-js-014-uu-series-train40000 --rounds 5 --workloads series --train-n 40000 --builds ours,ours-pgo,ours-pgo-wasm` (r3327): series 19.5 / 19.9 / 21.3 ms, against 19.8 (ours-pgo) and 21.4 (ours-pgo-wasm) trained at 50,000 (diary, step 9). No difference, for the reason above: series' profile narrows nothing either way, so a training run that is too small costs nothing on this kernel. The sensitivity the design anticipated would show only on a kernel whose overflowing value pays as an int32; none of the twelve does.

## 11. The two review findings

Codex reviewed the pull request at 5d1300f and left two findings. The user asked for both to be fixed before merging, each with a test that fails before and passes after, in its own commit, running only the affected test files locally in both checks modes, with no gate request (diary, step 11).

### 11.1 P1: a closed function as a stale profile's call target

The finding: "When a saved profile names a target that is now closed, this rule still assigns the call that target's result type, but `whole.ts` explicitly excludes closed targets from guarded direct calls and emits an unchecked `call_js` instead." A closed function's parameters and result are typed from its own direct call sites alone, so it cannot be what a call through an unknown callee calls. The profile can still name it if it is stale: the program changed so that the function became closed while the calling function's bytecode, and therefore its key, stayed the same. whole.ts then emitted an ordinary generic call, but `numberTypes` typed the call's result with the closed function's result type, so a string result could be treated as an int32.

The fix (4c2deff) makes the two decisions use one set. Once the closed set is known, `numberTypes` removes closed targets from `guardedCallees`:

```ts
// a profile's target that is closed cannot be what a call through an unknown callee calls (a stale profile: its
// closure now reaches only its own direct calls): no guarded call to it, and the call's result is not its result.
// whole.ts guards exactly the calls left here, and the rule below types exactly those
for (const [c, target] of guardedCallees) if (closed.has(target)) guardedCallees.delete(c);
```

and whole.ts's separate closed check is gone. The test in `guards.test.ts` captures a program in which `caller(str)` is trained, rewrites the profile so that the call's target is the closed `num`, and checks that no guarded call goes to `num`, that the call is typed `any`, and that the program prints node's output natively. Before the fix it failed with "AssertionError: no guarded call to a closed function". (The test's first version named its function `main`, which collides with the top-level code's name: "TypeError: module already has a function 'main'".) guards.test.ts: 6 of 6 in both checks modes.

### 11.2 P2: Proxy traps run by the recorder

The finding: recording a property access on a Proxy calls `Reflect.ownKeys`, `Object.isExtensible` and descriptor and prototype operations to compute the receiver's map path, which "invoke user-defined traps and can change program behavior or throw an exception that the original access would not throw." The ign interpreter's values are host values, so a program's `new Proxy` is node's own, and the recorder's map path, holder walk (`hasOwnProperty`, `getPrototypeOf`) and keyed bounds (an array proxy's `length`) all ran traps.

The fix (7ef340b) checks `types.isProxy` from `node:util`: a Proxy receiver makes its slot megamorphic with no map; the holder walk stops at a Proxy and records `unknown`; a Proxy used as a prototype is named `proxy` without reading its descriptor; a keyed access on a Proxy records only the key's kind. The other recording paths (call targets, constants, kinds, operands) read no properties. The test in `profile.test.ts` runs a program that reads, writes and indexes through proxies whose traps log every call, with an `ownKeys` that throws and a proxy used as a prototype. Before the fix: "InternalError: function ownKeys (never compiled) has no IR", the recorder running a trap node never ran. After: the recorded run prints node's output with the same trap calls as the plain interpreter, and the profile records no receivers, holders or bounds through a proxy. profile.test.ts 13 of 13 and interp.test.ts 89 of 89, both checks modes.

Both findings are in code paths that only matter with profiles that do not match the program: a stale profile, or a program the profile's recording itself perturbs. The second is a general property worth keeping: a recorder must not execute code the program would not.

## 12. Gates, and what was not run

| request | on | result |
|---|---|---|
| tier 1 r3175 (`test --base origin/main --suites js/profiles,…`) | S1, 3f4adde | PASS, 34 items, 9:05 against a 5-minute budget (the new suite had no measured time) |
| r3222 → r3248 → r3260 (`test --base origin/main`) | S2, narrowing, HOT_CALL | each superseded; r3260 FAIL, 14 of 1129 (section 7.3) |
| r3302 → r3312 | the test fixes, the remainder rule | r3312 PASS |
| r3325, r3327 | timing (uu) | after timings, series trained at 40,000 |
| r3329 (`test --base origin/main`) | 0ca7284, after the compile-time fixes | **PASS**, 1129 items, x86-64 and AArch64 |

The PR description lists what was not run: a narrowed checkpoint on the final head, and the collector's stress suite after the compile-time fixes (it passed before them on the laptop: 92 pass, 0 fail, 12 skipped, 905 s). The user stopped the after run: "it's fine, no need for tests anymore", then "diary and open PR" (diary, step 10). The two review fixes (4c2deff, 7ef340b) were tested locally on their own test files only, as the user asked. At the time of writing, the GitHub Actions `test` job on the final head 8101289 (run 48463135867) is still pending; the pull request merged before it finished.

The ticket's own gate configuration (`gate/46-profiles.ts`, suites `js/profiles` and `js/guarded`) was unlinked before the pull request. Since #56 the workspace suite runs every test file of apps/js per file and checks mode, and these suites only ran a subset of those files earlier.

The diary also records eleven findings about the test playbook, CTK-JS-013's document, which this ticket applied second. The ones with the widest reach: a property that must hold for every corpus program and costs one interpreter run (recording changes nothing; the profile reads back) is cheapest added to the corpus loop that already runs each program, not to a new file (`interp.test.ts` went from 44 to 49 s); a whole program carries the runtime, so a test of N variants of M programs is minutes even for small M, and "compile once" does not cover variants; a ticket's `.local` gate link makes tools/gate's own tests fail locally and pollutes `plans:update` (7,168 lines of difference), so unlink first; and adversarial inputs found the code-size bug that no right profile showed, so they belong at tier 0 for a speculation change.

## 13. What is open

- **A derived-pointer verifier after mid's optimizer** (the design's §5.8 gap). After the root pass, tagged values are reloaded from the root stack, and telling a derived address from any i32 then needs the precise pass's root sets, which the optimizer does not keep (diary, step 7).
- **Escape analysis for closures.** closures stays 5.2× node on uu because each iteration allocates a context and a closure.
- **x86-64 computes a checked arithmetic op twice** (`imul` and `imul; jo`), because the backend's branch cannot define a value.
- **A remainder of a call's result stays `fmod`** (section 4.2).
- **The redundant divisor test and the unused context load** in gcd's loop (section 4.5).
- **Training builds.** D2's long-term recorder is instrumented compiled code on CTK-JS-007's feedback vectors, which will record apps/js's own representations and string classes and remove both kinds of disagreement with V8.
- **Map-specialized access** (S6, CTK-JS-007): strbuild, numstr and strsearch; the map paths recorded here are its input.
- **Re-entry at loop headers** from the generic region (CTK-JS-012 §9.3, question 3): no measurement has asked for it yet.
- **Code size.** CTK-JS-012 §7.2 asks for module sizes per build, since the two-region shape grows code; the timing reports do not include them.
- **The hotness threshold** for the package ladder's mostly cold functions.

## 14. Observations for a reviewer

- The only fault in the ticket that printed a wrong number (section 7.3, `remainder`'s parameter) was in the interplay of a lazy fixed point and the collection of narrowed values. Its fix computes every declared parameter's narrowing first; the guarded-wrong tests on `doubles.js` are what keep it fixed.
- `PrunedBuiltin` makes the pruning rule's errors loud, but only when the pruned built-in is called. A program that reaches a pruned built-in only on a path no test takes would abort in production; the rule's coarseness (every built-in under a named key, everything on a string-keyed load) is the margin.
- `untag_int32` accepts a HeapNumber holding an int32 before it bails out. Without it, the integral-double difference of section 3.4 would make guards fail on values the profile correctly called Smis.
- Signatures stay T0's. A reviewer tempted to give a profiled function an int32 signature should read §5.9's argument first: the caller's generic region has nowhere to bail out to.
- `int32Pays` is a heuristic with a depth bound of 8. A value that reaches a bitwise op through more than 8 arithmetic steps stays a double, which is correct and slower.
- The benchmark's "after" timings were made before pruning and optimize-once; no timing run covers the final head.

## 15. Key points

- A profile is what each bytecode operation saw in a training run, keyed by a hash of the function's bytecode so that a later compile, trace-repl and V8's logs all name the same function; a function whose bytecode changes simply loses its entries.
- The ign interpreter records profiles by wrapping the evaluation of the ops that have feedback slots; its kinds agree with V8's feedback on 152 of 165 slots, and the differences come from V8 keeping integral doubles as HeapNumbers and distinguishing string maps.
- Static types stay the facts and the signatures (T0); the profile narrows single values (T1), and every narrowed value is guarded once, at its definition.
- A failed guard jumps to a resume block in the same function, which widens the live values to T0 and continues in a cold generic copy; the copy's blocks take all their values as parameters, and each op appears in it once, split at resume points.
- Narrowing to int32 pays only at remainders, bitwise ops and keyed accesses, because doubles already compute without calls; fib keeps its static code for that reason.
- A call slot that always reached one function gets a closure guard and a direct call, and a hot one may inline a callee four times larger; the inlined callee brings its own generic copy, so bailouts compose without frame reconstruction.
- Wrong profiles and forced bailouts are the tests that reach the generic regions; they found the quadratic region and the one wrong-number bug, and all 42 corpus programs pass under seven variants.
- The function table made every built-in a root of dead-function removal; pruning by the property keys reachable code names halves most programs, and a slot pruned by mistake aborts rather than misbehaving.
- Optimizing once per program shared by every engine cut test time by about 40 % and corrected a gap: native tests had been running unoptimized code that no shipped build contains.
- On uu, profiled native code is 1.148× node in geometric mean (from 1.432 for unprofiled main); on bling it is 0.996×. gcd, collatz and closures account for the change, each for a reason visible in its compiled code.

## Sources

- Pull request: `gh pr view 57 --repo go-go-golems/compiler-toolkit` (title, description, head `ctk-js-014/profiles`, merge commit 369a3a1 at 2026-12-10T03:39:52Z); `gh api repos/go-go-golems/compiler-toolkit/pulls/57/comments` (Codex findings 4866892153 and 4866892160 on 5d1300f, and the replies); `gh api …/issues/57/comments` (the Codex summary); `gh pr checks 57` (the `test` job of run 48463135867 pending at the time of writing).
- Repository, after `git fetch origin`: `git log 369a3a1^1..369a3a1^2` (35 commits, 3 merges), `git diff --stat 369a3a1^1 369a3a1` (131 files, +22,428 −278; without `ttmp/` 47 files, +3,546 −278); `git show` of 5dd61ce, 4c94c0a, 7456584 (the toolkit commits); `git diff 369a3a1 968ee80 -- apps/js/src/prune.ts apps/js/src/engines.ts` (the later symbol-key fix and timeout).
- Code read at 369a3a1: `apps/js/src/{profile,narrow,prune,engines,numbers,whole,ir}.ts`, `apps/js/runtime/builtins.rtq` (`PrunedBuiltin`), `apps/js/test/{guarded.ts,guarded-wrong.test.ts,guards.test.ts,prune.test.ts}`, `tools/bench-js/js.ts` (training sizes), `apps/js/bench/{gcd,collatz,closures}.js`.
- Ticket `ttmp/2026/12/09/CTK-JS-014--apps-js-profiles-and-guarded-code-training-run-profiles-guarded-regions-int32-call-target-guards-and-inlining/`: `log/01-diary.md` steps 0–11 and both "Playbook findings" sections (the source of every attributed measurement, failure, gate result and quotation not run for this report), `sources/s1-kernel-profiles/*.profile.txt`, `sources/s1-v8-compare.txt`, `sources/two-variants/{gcd,collatz,closures,fib}.json`, `sources/timing/ctk-js-014-{uu-before,uu-after,bling-after}.md`, `scripts/`.
- CTK-JS-012's design (`ttmp/2026/12/09/CTK-JS-012--…/design-doc/01-…md`, on `main` through this PR): §1, §2.4, §3.6, §4.1–§4.6, §5.1, §5.9, §7.1, §7.2, §8.1, §9.1, §9.3, §10, §10.1.
- Printed for this report, read-only, in a scratch copy of 369a3a1 (`git archive`, with the js-014 worktree's `node_modules`) under `/tmp/claude-1000/s/183685462892/scratchpad/r57tree/`, using the ticket agent's training listings and profiles in `/tmp/claude-1000/s/183685462892/scratchpad/js-014/bench/js/`: `tjs gcd-10000.listing gcd --whole` with and without `--profile gcd-10000.profile.json`; `tjs collatz-1500.listing steps --whole --profile …`; `asm gcd-10000.listing 'gcd#direct' --whole --profile …` (x86-64); `mid collatz-1500.listing 'run#direct' --whole -O` with and without `--profile`; `run gcd-10000.listing --whole --engine native --profile … --stats`, and `… --count-bailouts --bail 3`. Outputs in `/tmp/claude-1000/s/183685462892/scratchpad/report57/`. No timed run was made, and trace-repl was not rerun: its comparisons are the ticket's.
