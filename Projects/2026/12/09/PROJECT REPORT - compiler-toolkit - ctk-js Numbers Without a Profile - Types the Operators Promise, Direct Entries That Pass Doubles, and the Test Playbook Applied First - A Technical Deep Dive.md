---
title: "Numbers without a profile: types the operators promise, direct entries that pass doubles, and the test playbook applied first"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-013
branch: ctk-js-013/numbers (pushed also as ctk-js/test-playbook, the PR's head)
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/54
merge: 142696c
tickets: [CTK-JS-013, CTK-JS-012]
tags: [compiler-toolkit, ctk-js, javascript, v8, turbofan, unboxing, type-inference, calling-convention, rtq, mid, testing, gated, benchmarks, project-report]
status: merged
---

# Numbers without a profile

apps/js compiles JavaScript ahead of time. node prints the V8 bytecode of a program; apps/js translates that bytecode into its own SSA form (ign), translates ign into a typed IR (tjs), lowers tjs to mid (the toolkit's SSA IR), and links the result with a runtime written in rtq, apps/js's runtime language, into one WebAssembly or native module. Until this pull request, every JavaScript value in compiled code was a tagged 64-bit word, every `+`, `*` and `<` was a call of a runtime builtin, every call of a JavaScript function went through the function table, and every double that was not a small integer was a 16-byte object on the heap. A Mandelbrot kernel's inner loop therefore allocated on every arithmetic operation and saved its live values to the root stack around each builtin call.

CTK-JS-013 removes most of that without any information about how the program behaves at run time. It rests on two facts. The first is a fact of JavaScript together with one of apps/js: most operators have a fixed result type whatever their operands (`a - b` is always a Number, `a | b` always an int32), as long as there is no BigInt, and apps/js has none. The second is a fact of compiling a whole program: a function whose closure is created once, stored once and only ever called can be called by nobody else, so its parameters have the types of its call sites' arguments. From these two facts the ticket derives static number types, chooses an unboxed representation for each value (a double in a floating-point register, an int32, a bit), gives every function a **direct entry** that takes and returns values at those representations, turns calls of statically known callees into direct calls that mid can inline, and boxes a value only where it leaves the code that knows its type. Behind all of this, the generic arithmetic builtins gain a fast path for two Numbers, for the values the types cannot prove.

The same pull request carries the **test playbook** (`tools/gate/docs/playbook-feature-tests.md`): rules for how a feature ticket builds its tests and how much of the gate it uses at each stage. CTK-JS-013 was the first ticket to apply it, and the playbook's change log records what the ticket corrected.

The pull request is [#54](https://github.com/go-go-golems/compiler-toolkit/pull/54), "CTK-JS-013: numbers without a profile (fast paths, direct calls, unboxed doubles) — and the test playbook it applies", head branch `ctk-js/test-playbook` (the ticket's branch `ctk-js-013/numbers`, pushed to both refs), merged to `main` on 2026-12-09 at 23:55:52Z as 142696c. Its range is `142696c^1..142696c^2`: 22 commits, of which 4 are merges (one of the playbook branch into the ticket branch, three of `main`). The net change is 59 files, +12,571 −85. Without the ticket folder (`ttmp/`: the design, the diary, scripts and the recorded timing results) it is 26 files, +3,503 −85, and 1,875 of those lines are the captured bytecode listing of the new corpus program `numbers.js`. The compiler change itself is `src/numbers.ts` (new, 263 lines), `src/whole.ts` (+321 lines changed), `src/tjs.ts` (+60) and `runtime/generic.rtq` (+150). No toolkit, mid or backend code changed.

This report explains, in order: the vocabulary; where the compiled code stood and why; which types are certain without a profile and how the analysis finds them; the representations and the conversions between them; the direct-entry calling convention and why boxing at escapes removes the heap-number traffic; the fast paths in the generic builtins and how they were tested against node; the compiled code that results; the timings on uu and bling; the comparison with TurboFan through trace-repl, including why gcd got slower on x86-64 and faster on AArch64; the playbook, how the ticket applied it, its planted faults, its failed checkpoint and the corrections it made; and what is left. Every timing comes from the ticket's recorded results; no timed run was made for this report. The compiled-code listings in sections 7 and 9 were printed for this report from a copy of the merged tree.

**Headline facts:**

| | |
|---|---|
| static types | `src/numbers.ts`: a lattice ⊥ < int32 < number < any, ⊥ < bool < any; `- * / % ** ++ --`, unary `-` give a Number; `& \| ^ ~ << >>` an int32; `>>>` a Number; `+` a Number only of two Numbers; comparisons a bool; an optimistic fixed point over the whole program |
| closed functions | a function whose one closure is used only as the callee of calls that resolve to it (directly, or through one immutable context slot); its parameters take the join of its call sites' argument types |
| int32 rules | `x + 1` under a dominating `x < m` (m an int32) is an int32; an int32 sum whose every use truncates (`\| 0`, `>>> 0`, …, at most 4 deep) is computed modulo 2^32 |
| calling convention | `f#direct(closure, receiver, a0…)` at the parameters' representations, result at its own; `f#call` (the function table's entry) is an adapter that unpacks, calls `f#direct` and boxes; a closed function with an unboxed parameter has an adapter that aborts |
| boxing | at the use that needs a tagged value, once per block; in mandel the whole program boxes one value: `run`'s result, before `console.log` |
| fast paths | every arithmetic and comparison builtin of `generic.rtq`: two Smis, then two Numbers as doubles, then the generic path (deferred); `Float64Mod`: two positive int32s by integer remainder |
| host tests | `numbers-builtins.test.ts`: 14,360 string/Number checks against node on WebAssembly; `generic-builtins.test.ts`: Numbers and oddballs on mid's interpreter, Wasm and native, both taggings, 16 new fmod pairs |
| uu (x86-64) | geometric mean of run time, ours / node: 4.330 → 1.440; ours / node-sparkplug: 1.146 → 0.376; loop 3213 → 173 ms, mandel 432 → 16.7 ms, gcd 508 → **611** ms |
| bling (AArch64) | ours / node: 4.715 → 1.197; ours / node-sparkplug: 1.470 → 0.376; gcd 376 → 324 ms |
| beside TurboFan | mandel `point` after gvn: 1,064 mid ops → 27; the three findings recorded about main's `point` are gone; collatz needs int32 speculation from a profile (CTK-JS-014) |
| playbook | tiers 0–2 with budgets of 1, 5 and 15 minutes; two planted faults caught at tier 0 and tier 1; the checkpoint r3147 failed on stale corpus counts; ten findings, the playbook corrected in four change-log entries |
| gates | tier 1 r3099 PASS 6:08 (budget 5:00), narrowed r3144 PASS 4:57; checkpoints r3147 FAIL, r3188 PASS (13.4 min, 341 items), r3200 PASS on the final head ce878da (12.9 min, 345 required items: 321 passed, 24 known failures), finished minutes after the merge |

> [!summary]
> - **Most of JavaScript's arithmetic has a type before it runs.** Without BigInt, `-`, `*`, `/`, `%` give a Number and the bitwise operators an int32 whatever their operands are. A whole program also knows every caller of a function whose closure never escapes. Those two facts type the number kernels' hot loops completely; no profile, no guard and no bailout are involved.
> - **A second entry per function carries the types across calls.** `f#direct` takes and returns raw doubles, int32s and bits; `f#call` stays the uniform entry the function table holds. A known callee is called directly, so mid's inliner sees it, and a value is boxed only where a tagged value is required. mandel's `point` becomes 27 mid ops of float arithmetic and is inlined into its caller.
> - **The speedups are large where the types reach, and absent where they do not.** loop, mandel, series, fib and trycatch run 3.6× to 25× faster on uu; string, property and closure kernels change little. gcd's `%` became slower on x86-64 because a saturating double-to-int32 conversion costs three branches there and one instruction on AArch64. collatz needs a profile to keep its variable an int32.
> - **The playbook held where it was concrete and was corrected where it was not.** Its tier-1 template ran one checks mode and named a variable no test read; its compiled-code command refused whole programs; it said nothing about tests that count the corpus, which cost one failed 58-minute checkpoint. Each correction is in the playbook's change log.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Baseline on Numbers - Generic Ops That Call rtq Builtins, Two Versions per Function, and int32 Bailouts That Stay Compiled - A Technical Deep Dive]] (PR #40) explains why every generic operation became a builtin call; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46) built the whole-program compiler and the uniform calling convention this ticket adds a second entry to; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (PR #49) is the collector whose root rules section 5.4 applies; [[PROJECT REPORT - compiler-toolkit - ctk-js The Object Model in Compiled Code - Maps With Transitions, Elements That Change Kind Before They Change, and node's Inspector to the Byte - A Technical Deep Dive]] (PR #50) is the branch this ticket started from; [[PROJECT REPORT - compiler-toolkit - ctk-js A Benchmark Set Against node - Twelve Kernels at V8's Tiers, Run Time Less Each Build's Startup, and a Workspace of Their Own - A Technical Deep Dive]] (PR #51) is the benchmark protocol section 8 uses; [[PROJECT REPORT - compiler-toolkit - gated's Workspace Tests per File and Checks Mode - Grants Up to the Host's Free Cores, Longest Files First, and Job Keys Without Scheduling Fields - A Technical Deep Dive]] (PR #56) is the per-file runner merged into this branch mid-way; [[PROJECT REPORT - trace-repl - V8 as a Second Domain - One Query Grammar for LLVM and TurboFan, Graph Nodes Traced to Their Bytecode, and the Feedback Behind Every Deopt - A Technical Deep Dive]] describes the tool section 9 uses.

## 1. The vocabulary

The rest of the report uses these terms without further explanation.

- **Tagged value.** apps/js represents every JavaScript value in one 64-bit word. With the i64 tagging used here, a **Smi** (small integer) is an integer stored in the word itself, and every int32 fits; anything else is a pointer to a heap object. A Number that is not an int32 (a fraction, −0, NaN, ±∞, or an integer beyond int32) is a **HeapNumber**: a heap object of 16 bytes holding the double.
- **Generic builtin.** A runtime function written in rtq (`runtime/generic.rtq`) that implements one JavaScript operator for any operands: `GenericAdd(a, b)` handles Smis, Numbers, strings and objects with valueOf. Before this ticket, compiled code called one for every arithmetic operator and comparison whose operands were not known to be Smis.
- **ign, tjs, mid.** ign is V8's bytecode in SSA form; tjs is apps/js's typed IR, where each value has a **representation** (`tagged`, `int32`, `float64`, `bit`); mid is the toolkit's machine-level SSA IR (`f64.mul`, `i32.add`, `call`), which the toolkit optimizes (inlining, simplification, global value numbering) and emits as WebAssembly or as x86-64/AArch64 assembly.
- **Uniform entry.** Every compiled JavaScript function `f` has a mid function `f#call(closure, receiver, newTarget, argc, argv)`: the arguments are tagged words in memory (`argv`), and the result is a tagged word. Its address is in the function table, through which every JavaScript call went (`CallFunction`, then an indirect call).
- **Root stack.** The collector of PR #49 moves objects. A tagged value that is live across a call that may collect is stored to a stack in linear memory (the root stack) before the call and reloaded after it, so the collector can update it. These stores and loads are marked `volatile` in mid; section 7 counts them.
- **Profile, feedback, speculation.** V8 records at each bytecode instruction which types it has seen (its **feedback**, e.g. `BinaryOp:Number`, `CompareOp:SignedSmall`). TurboFan, V8's optimizing compiler, **speculates** that the future looks like the feedback: it emits int32 or double operations behind a check and **deoptimizes** when a check fails. A **profile**, in CTK-JS-012's design, is that information recorded from a training run of an ahead-of-time compiled program. CTK-JS-013 uses none of it.
- **Sparkplug.** V8's baseline compiler: it translates bytecode to machine code without speculating. `node --max-opt=1` stops at it. CTK-JS-008 made it the fair reference for a compiler that speculates nothing.

## 2. Where it started

### 2.1 One addition in main's compiled code

The cost of the old policy is easiest to see on one instruction. `zr * zr + zi * zi` in mandel's `point` is the bytecode `Add r4, [1]` at offset 24. trace-repl's write-up for apps/js (`apps/js/docs/trace-repl.md` §6, from PR #55) followed it through main's pipeline:

```json
[{"track": "ign", "stage": "translate", "ops": 1, "calls": 0, "most": ["add 1"]},
 {"track": "tjs", "stage": "speculate-whole", "ops": 1, "calls": 0, "most": ["generic_binary 1"]},
 {"track": "mid", "stage": "lower", "ops": 16, "calls": 1, "most": ["i64.store 6", "i64.load 5", "i64.const 2", "br 1"]},
 {"track": "mid", "stage": "inline", "ops": 143, "calls": 11, "most": ["i64.const 20", "br 16", "i32.const 16", "i64.store 14"]},
 {"track": "mid", "stage": "gvn", "ops": 141, "calls": 11, "most": ["i64.const 20", "br 16", "i32.const 14", "i64.store 14"]}]
```

One ign `add` became one tjs `generic_binary`, which lowered to a call of `GenericAdd` with the root stack saved around it (16 ops). mid's inliner then copied `GenericAdd` into `point`: 143 ops, eleven of them calls on the paths that convert operands (`ToPrimitive`, `ToNumber`, `NumberAdd`, `ToString`, `StringAdd`). For two doubles, `GenericAdd` on main tested for two Smis, failed, and took its deferred path: `ToPrimitive` twice, `ToNumber` twice and `NumberAdd`, which allocated a new HeapNumber for the sum. TurboFan made one `Float64Add` of the same instruction.

The same document (§5 and §7) recorded three findings about main's `point` against TurboFan; a colleague made them with trace-repl, and section 9 returns to each:

1. where V8's feedback said `Number` and TurboFan emitted `Float64` operations, apps/js called a generic builtin that checks its operands at run time;
2. TurboFan computes `zr * zr` and `zi * zi` once each; apps/js computed each twice, because TurboFan's value numbering merges equal multiplies once they are pure float operations, and apps/js's were builtin calls;
3. mid's inliner copied whole generic builtins (comparisons of about 190 ops, additions of about 127) into `point`.

### 2.2 The design it implements

CTK-JS-012 (branch `ctk-js-012/speed-design`, not merged to `main`; its design-doc/01) measured the gap. Before the collector, apps/js's native code took 1.24× Sparkplug's run time and 4.74× full node's on uu, with mandel 42× and series 31× behind full node. It ordered the remedies as tickets S0 to S8, from "generic fast paths and known calls" (S0, no profile) through profiles (S1), guarded int32 code (S2), float64 (S3), calls and inlining (S4), escape analysis (S5) and map-specialized property access (S6). Its §10.1 records the decisions taken on 2026-12-09, after the user grouped the tickets and delegated the choices ("group 3 and 1", "Decisions: you chose what's best"):

| | decided | why |
|---|---|---|
| D1 | ahead-of-time compilation with a training-run profile, static facts first, no JIT tier | Wasm, WASI and the ESP32-P4 cannot generate code at run time |
| D2 | the ign interpreter records the first profiles; V8 is a cross-check | the interpreter exists and is already the oracle |
| D3 | a failed guard jumps into a cold generic region of the same function | no frame reconstruction; inlined callees compose |
| D6 | three tickets instead of nine | "fewer PRs: CI and test churn are the main velocity cost" |

The three tickets are CTK-JS-013 (this one: S0, plus the parts of S3 and S5 that need no profile), CTK-JS-014 (profiles and guarded code: S1, S2, S4, S7 and the rest of S3/S5) and CTK-JS-007 (objects: S6, S8). The phrase "static facts first" in D1 is this ticket's whole method: decide what the program alone proves, and leave the rest to the profile.

### 2.3 What the ticket was asked to do

The coordinator's brief (diary step 1) named four pieces of work: fast paths in the generic builtins, "Smi and HeapNumber first, the generic path behind them", with "error behaviour and results stay node's exactly"; direct calls where tjs knows the callee; unboxed float64 "where types are certain without a profile; box only where a value escapes", following the collector's rules; and toolkit changes, if any, in `packages/` with their own tests. The ticket's "Done when" adds the correctness gate (every corpus program and benchmark kernel prints node's output on every engine, also under the collector's stress mode, and the ladder keeps its rungs), a timed run before the first change and after the last on uu and bling with "each kernel's change explained from its compiled code", a passing narrowed checkpoint, green GitHub Actions, and the playbook's corrections in the same pull request.

## 3. What is certain without a profile

### 3.1 Operators whose result type does not depend on their operands

The ECMAScript specification defines `a - b` as ToNumeric of each operand followed by the subtraction of the two numerics. ToNumeric gives a Number or a BigInt; whatever `a` and `b` are (strings, objects with a `valueOf`, `undefined`), the result is a Number or a BigInt, or the operation throws. The same holds for `*`, `/`, `%`, `**`, `++`, `--`, unary `-`, and for ToNumber itself. The bitwise operators `&`, `|`, `^`, `~`, `<<`, `>>` apply ToInt32 to Numbers, so their result is an int32; `>>>` applies ToUint32, a Number in [0, 2^32). The comparisons give a boolean. Only `+` can give a string.

apps/js has no BigInt: the runtime has no BigInt class, the importer refuses BigInt literals, and no builtin creates one. So in an apps/js program, every operator in the list above gives a Number. This is an assumption about apps/js, not about JavaScript, and the ticket makes it fail loudly on the day it stops holding:

```ts
test('the rules assume no BigInt: the runtime has no BigInt class (CTK-JS-006 must revisit numbers.ts when it adds one)', () => {
  assert.deepEqual([...checkedRuntime().classes.keys()].filter(n => /bigint/i.test(n)), []);
});
```

When CTK-JS-006 adds BigInt, these rules become "Numeric", and an operand not known to be a Number makes the result `any` again (design §1).

### 3.2 The lattice and the rules

`src/numbers.ts` gives every ign value one of five types:

```
        any
       /   \
   number   bool
     |
   int32
       \   /
        ⊥          (no value yet: the start of the optimistic fixed point)
```

`int32` means an integer in [−2^31, 2^31) that is never −0 and never NaN; `number` any Number; `bool` true or false; `any` anything; `⊥` ("none" in the code) a value the analysis has not reached yet. The join of int32 and number is number; the join of bool and a number type is any. Each type picks a representation: int32 → `int32`, number → `float64`, bool → `bit`, any and ⊥ → `tagged`.

The rules are short enough to read in full; `rule` in `numbers.ts`:

```ts
const rule = (v: V): NumType => {
  const k = v.kind;
  const a = (i: number) => of(v.args[i] as V);
  if (k === 'smi') return 'int32';
  if (k === 'num') return isInt32Constant(v.attrs.value) ? 'int32' : 'number';
  if (k === 'oddball') return v.attrs.which === 'true' || v.attrs.which === 'false' ? 'bool' : 'any';
  if ((k === 'add' || k === 'sub') && a(0) === 'int32' && a(1) === 'int32' && truncated(v)) return 'int32';
  if (k === 'add') {
    const [x, y] = [a(0), a(1)];
    if (x === 'none' || y === 'none') return 'none';
    return isNum(x) && isNum(y) ? 'number' : 'any';
  }
  if ((k === 'to_number' || k === 'to_numeric') && a(0) === 'int32') return 'int32';
  if (k === 'inc' && a(0) === 'int32' && below(v, v.args[0] as V)) return 'int32';
  if (NUMBER_RESULT.has(k) || k === 'shr') return 'number';
  if (INT32_RESULT.has(k)) return 'int32';
  if (BOOL_RESULT.has(k)) return 'bool';
  if (k === 'call') {
    const target = callees.get(v);
    return target && direct.has(target) ? results.get(target)! : 'any';
  }
  return 'any';
};
```

Three things are worth noticing. `+` waits while an operand is still ⊥: returning `any` early would be a type that never comes down again, since types only rise. A `call` of a known callee takes the callee's result type, which makes the analysis interprocedural. And a block parameter (an SSA phi) is the join of its incoming values, computed in the fixed-point loop rather than in `rule`.

The pass is an **optimistic fixed point**. Every value starts at ⊥, every parameter of a closed function at ⊥, every result at ⊥. The loop visits each function's blocks in reverse post-order, raises each value to the join of its old type and its rule's type, raises each closed callee's parameters to the join with each call site's argument types, and raises each function's result type with each `ret`. It repeats until nothing changes. Starting low matters for loops: a phi of `0` and `x * 2` starts at int32 from the constant, then becomes number once `x * 2` is reached, and stays there. Starting at `any` would have made every loop variable tagged.

### 3.3 A comparison with one Number

`x < y` where `y` is known to be a Number but `x` is not is typed and lowered as `ToNumber(x) < y` on doubles. The design (§3.2) justifies it from the specification: `<` evaluates ToPrimitive(x, number), ToPrimitive(y, number), compares as strings only if both primitives are strings, and otherwise compares ToNumeric of each. When `y` is a Number, its ToPrimitive is itself, the string case cannot occur, and ToNumber(x) is exactly ToPrimitive(x, number) followed by ToNumber of the primitive: the same calls, in the same order, with the same side effects. `==` is different (`null == 0` is false while `ToNumber(null)` is 0), so equality stays generic unless both sides are Numbers.

### 3.4 Closed functions

A static type for an operator's result is half of what the kernels need. mandel's `point(cr, ci)` uses its parameters in `zr * zr - zi * zi + cr`: the `+` gives a Number only if `cr` is a Number, and `cr` is a parameter. Typing parameters needs every caller, and a whole program has every caller of a function whose closure does not escape.

A function F is **closed** (design §3.4) when

1. F's closure is created at exactly one `closure` op;
2. that op's only use is one `ctx_set` into a `ctx_new` at depth 0 (this is how V8's bytecode stores a top-level function declaration: into a slot of the script's context);
3. every `ctx_get` of that slot that may read that context is used only as the callee of `call` ops that resolve to F;
4. F has a direct entry (it uses neither `arguments` nor a rest parameter).

A closed F is called only by direct calls, so the join of the argument types at its call sites is a sound type for each declared parameter; a missing argument contributes `any` (it is `undefined`). The test file checks the analysis on `corpus/numbers.js`, the ticket's new corpus program, including the functions it must refuse:

```ts
for (const f of ['typed', 'fact', 'point', 'series', 'sub', 'big', 'low', 'down', 'optional']) assert.ok(T.closed.has(f), `${f} is closed`);
// generic escapes through apply; twice is called directly and through apply
for (const f of ['generic', 'twice']) assert.ok(!T.closed.has(f), `${f} is not closed`);
assert.deepEqual(T.params.get('point'), ['number', 'number']);
// optional is called once without its second argument: undefined, so any
assert.deepEqual(T.params.get('optional'), ['number', 'any']);
// sub(o, p): objects; the result is a Number whatever they are
assert.deepEqual([T.params.get('sub'), T.results.get('sub')], [['any', 'any'], 'number']);
```

The last line shows the two sources of types working together: `sub`'s parameters are objects with `valueOf`, so they stay `any`, but `a - b` is a Number regardless, so `sub`'s result is a Number and every caller receives it unboxed.

Building the analysis found one case the existing callee resolution missed (diary step 2). `speculate.ts`'s `knownCallee`, from CTK-038, resolves a call through a context slot when the context is a function's own. numbers.js's top level calls `fact` through `ctx_get %3` where `%3` is the top level's own `ctx_new`, which `knownCallee` does not resolve, so `fact` was first reported not closed. `numbers.ts` now resolves an immutable slot's closure through any context it can identify (a `ctx_new`, or a function's own context when that function is created at one site) and counts only the loads and stores that may refer to that context (`contextOf`, `mayBe`, `slotCallee`).

### 3.5 The two int32 rules

Without a profile, a loop counter `i` in `for (let i = 0; i < n; i++)` is a Number, not an int32: `i + 1` can leave int32 range in general, and the only way to keep it an int32 without proof is to speculate and check for overflow, which needs a bailout (CTK-JS-012's S2). The ticket started with counters as doubles (design §6: "f64 is exact for every int32 sum"). Reading the compiled code of the `loop` kernel (diary step 2) showed the cost: its body `(s + (x & 0xffff) - (i & 7)) | 0` was two f64 additions and a ToInt32 with its range test per iteration. Two rules were added (design §3.7), each a proof rather than a guess.

**A loop counter under a dominating bound.** `x + 1` (an ign `inc`) is an int32 when `x` is an int32 and a branch that dominates the increment has established `x < m` for an int32 `m`, or `x <= c` for a constant `c < 2^31 − 1`. Then `x ≤ 2^31 − 2` and `x + 1 ≤ 2^31 − 1`, which is still an int32. `below` walks the dominator tree from the increment's block upward and looks for a block whose single predecessor ends in a branch on that comparison, entered on its true edge:

```ts
const below = (v: V, x: V): boolean => {
  const d = doms.get(v.fn)!;
  for (let blk: Block | null = v.block as Block; blk; blk = d.idomOf(blk) as Block | null) {
    const preds = blk.preds as Block[];
    if (preds.length !== 1) continue;
    const t = preds[0].terminator as V;
    if (t.kind !== 'br' || (t.edges[0] as { block: Block }).block !== blk || (t.edges[1] as { block: Block }).block === blk) continue;
    const c = t.own[0] as V;
    const [l, r] = c.args as V[];
    if (c.kind === 'lt' && l === x && of(r) === 'int32') return true;
    if (c.kind === 'gt' && r === x && of(l) === 'int32') return true;
    if (c.kind === 'le' && l === x && (r.kind === 'smi' || r.kind === 'num') && r.attrs.value < 2 ** 31 - 1) return true;
  }
  return false;
};
```

The rule is circular in a useful way: `x` is the loop phi, whose type is the join of `0` (int32) and `x + 1`, whose type depends on `x`. The optimistic fixed point resolves it: `x` starts as int32 from the constant, the increment is int32 because of the bound, and the join stays int32. A counter without such a bound stays a double; collatz's `k` in `while (x !== 1) { …; k++; }` is one (section 9.3 shows it as `f64.add %4, 1`).

**A truncated int32 sum.** `a + b` and `a - b` of two int32s are int32s computed modulo 2^32 when every use of the result truncates it to int32 (`|`, `&`, `^`, `<<`, `>>`, `>>>`, `~`) or is another such sum, at most four deep. ToInt32 of the exact sum equals the sum computed modulo 2^32, and four steps of int32 additions stay below 2^35 in magnitude, where doubles are exact, so the wrapped `i32.add` gives the same bits as JavaScript's double arithmetic followed by `| 0`. TurboFan's SimplifiedLowering makes the same deduction for `h * 31 + c | 0` in strbuild's hash (CTK-JS-012 §2.4). `numbers.js` tests the boundary with `wrap`:

```js
function wrap(a, b, c) {
  const s = a + b;
  return ((a + b - c) | 0) + ' ' + ((a + b) >>> 0) + ' ' + ((a - b + c - a) | 0) + ' ' + (s | 0) + ' ' + s;
}
```

`s` is used once by `| 0` and once whole (printed), so `s` is not truncated and stays a double; the other sums are int32s.

## 4. Representations, conversions and boxes

A type chooses a tjs representation, and the translation in `whole.ts` emits an unboxed op where the operand types allow it. The new tjs ops (`tjs.ts`, fragment `tjs-unboxed`) and their mid lowerings:

| tjs op | meaning | mid |
|---|---|---|
| `float64_add`, `_sub`, `_mul`, `_div`, `float64_neg` | IEEE arithmetic, which is JavaScript's | `f64.add`, … |
| `float64_mod` | JavaScript's `%` on doubles | two positive int32s inline (`i32.rem_u`), else a call of `Float64Mod`, cold |
| `float64_lt`, `_le`, `_gt`, `_ge`, `_eq` | comparisons; NaN compares false | `f64.lt`, … |
| `float64_to_bit` | ToBoolean of a double: not 0, −0 or NaN | `x == x && x != 0` |
| `int32_to_float64`, `uint32_to_float64` | exact widening | `f64.convert_i32_s`, `_u` |
| `float64_to_int32` | ToInt32 | `\|x\| < 2^31`: `i32.trunc_sat_f64_s`; else `Rt.float64ToInt32`, cold |
| `int32_to_tagged` | a Smi | a shift; never allocates |
| `float64_to_tagged` | a Number: a Smi when the value is an int32 other than −0, else a new HeapNumber | `Rt.float64ToNumber`; may collect |
| `number_to_float64` | the double of a tagged value the types prove a Number | Smi: convert; else load the HeapNumber's value; no check can fail |
| `to_float64` | ToNumber of any tagged value, as a double | Smi and HeapNumber inline; anything else a call of `ToNumber` (may run valueOf, throw, collect), cold |
| `load_context_slot` | a context slot `depth` contexts out | loads of the FixedArray's elements |
| `call_direct` | a call of a known callee's direct entry | `call f#direct` |

The translation of an operator is a chain of cases from the most specific to the generic, in `wholeFunction`:

```ts
else if ((k === 'add' || k === 'sub') && ty === 'int32') set(b[k === 'add' ? 'int32_add' : 'int32_sub'](i32v(x), i32v(y)));
else if (k === 'add' && isNum(tx) && isNum(ty2)) set(b.float64_add(f64(x), f64(y)));
else if (k in F64_BINARY) set(b[F64_BINARY[k]](f64(x), f64(y)));
else if (k in I32_BINARY) set(b[I32_BINARY[k]](i32v(x), i32v(y)));
else if (k === 'shr') set(b.uint32_to_float64(b.int32_shr_logical(i32v(x), i32v(y))));
else if (k === 'inc' && ty === 'int32') set(b.int32_add(i32v(x), i32(1)));
// …
else if (k in ORDER && (isNum(tx) || isNum(ty2))) condition(v, b[`float64_${ORDER[k]}`](f64(x), f64(y)));
// ---- generic
else if (BINARY_OPS.has(k)) set(b.generic_binary(a(0), a(1), { operator: k }));
```

`f64(x)` converts an operand to a double. If the operand is already a double, nothing happens; if it is an int32, `int32_to_float64`; if it is tagged and its type is a Number type, `number_to_float64` (no check); if it is tagged and may be anything, `to_float64`, which runs ToNumber. That last case is §3.2's "ToNumber of each `any` operand, in operand order": `sub(o, p)` with two objects becomes `to_float64(o)`, `to_float64(p)`, `float64_sub`, and the two `valueOf` calls happen in JavaScript's order. numbers.js checks the order and an exception thrown from `valueOf` through such an operator:

```js
console.log('order', sub(o, p), sub(p, o), sub(1 / 2, o), less(o, 5 / 2), less(5 / 2, p), scaled(o), trace);
```

**Where boxes are made.** A value of an unboxed representation is converted to `tagged` only at a use that needs a tagged value: an operand of a generic op or a runtime call, an argument of a call that is not direct, the result of a function whose result is tagged, or an argument on an edge to a tagged block parameter. `conv` in `whole.ts` caches conversions without side effects per block, so a second use in the same block reuses the box the first made, and a box always dominates its uses:

```ts
// the conversions without effects, made once per block (a box is a new HeapNumber; a later use in the same block,
// which it dominates, takes the same one)
const made = new Map<Block, Map<V, Map<Rep, V>>>();
const conv = (v: V, to: Rep): V => {
  const x = value(v);
  if (repIn(x) === to) return x;
  const num = isNum(T.of(v));
  if (to !== 'tagged' && repIn(x) === 'tagged' && !num) return convert(x, to, num);
  // … look up or make the conversion for this block
};
```

A conversion that may run JavaScript (`to_float64` of an `any` value) is never cached, because each JavaScript use must call `valueOf` again. A value that is never used as a tagged value is never boxed, and a value used as a tagged value only after a loop is boxed once, after the loop. CTK-JS-012 §5.7 calls this "box sinking"; here it needs no pass, because boxes are created where they are needed instead of where values are defined.

The mandel kernel shows the effect on the whole program. Its tjs, printed for this report with `npm run js -w apps/js -- tjs ../../tools/bench-js/out/js/mandel-2.listing --whole` and filtered to calls and boxes:

```text
fn main(%closure, %receiver, %new_target, %argc, %argv) {
    %19 = call_direct run %12, %18, %13 -> float64
    %20 = float64_to_tagged %19
    %21 = call_js %17, %15, %20
fn point(%closure, %receiver, %a0, %a1) {
fn run(%closure, %receiver, %a0) {
    %42 = call_direct point %31, %41, %40, %25 -> int32
```

`run` calls `point` directly and receives an int32; `main` calls `run` directly and receives a double; the program's one box is `float64_to_tagged` of that double, because `console.log` (`call_js`, a call of a value) needs a tagged argument.

## 5. The direct-entry calling convention

### 5.1 Two entries per function

Every function without `arguments` or a rest parameter now has two mid functions (`compileWhole` in `whole.ts`):

- `f#direct(closure, receiver, a0, …, an−1)`: the declared parameters as values, each at the representation of its type; the result at the representation of the function's result type. The body is here.
- `f#call(closure, receiver, newTarget, argc, argv)`: the uniform entry, unchanged in signature, still the address in the function table. It is now an adapter.

The two paths into a function, for `point` as compiled in mandel:

```mermaid
flowchart LR
  A["run#direct<br/>call_direct point(cr: f64, ci: f64)"] -->|"direct call, f64 in registers<br/>(inlined by mid)"| D["point#direct(closure, receiver, f64, f64) → i32"]
  B["any caller of a function value<br/>CallFunction → table entry"] -->|"indirect call, tagged argv"| C["point#call(closure, receiver, newTarget, argc, argv) → tagged"]
  C -->|"non-closed f: unpack argv, call, box result"| D
  C -.->|"closed f with unboxed parameters: abort"| X["trap"]
  style D fill:#dfe
  style X fill:#fdd
```

The adapter, `defineAdapter`, reads the arguments from `argv` (undefined past `argc`), calls the direct entry and boxes its result:

```ts
function defineAdapter(rt: Rt, f: AnyFn, closure: V, receiver: V, argc: V, argv: V): void {
  const reps = (f.meta.reps as Rep[]).slice(2);
  if (reps.some(r => r !== 'tagged')) {
    rt.abort(ABORT.internal);
    return;
  }
  const args = reps.map((_, i) => tagged(rt.argument(argc, argv, rt.int32(i))));
  const r = rt.call(directName(f.name), tagged(closure), tagged(receiver), ...args);
  const result = f.meta.result as Rep;
  if (result === 'tagged') {
    rt.ret(r);
    return;
  }
  const threw = rt.label('threw');
  rt.markCold(threw);
  rt.branchOut(rt.hasPending(), threw);
  rt.ret(tagged(result === 'float64' ? rt.float64ToNumber(r) : result === 'int32' ? rt.numberFromInt32(r) : rt.booleanFrom(r)));
  rt.bind(threw);
  rt.ret(rt.root('exception'));
}
```

A function that is not closed has only tagged parameters in its direct entry (its callers are unknown), but its result may still be unboxed, and its direct callers receive it unboxed. A closed function with an unboxed parameter can only be reached by direct calls, so its adapter **aborts**. The design states the reason (§3.4): a correct analysis never reaches it, and a wrong one fails with an abort instead of printing a wrong number. In mandel's optimized mid, `point#call` is exactly that (printed for this report):

```text
fn point#call(%0, %1, %2, %3, %4) {
  entry:
    %5 = i32.const 6
    global.set %5, 6
    %8 = i64.const 111353
    %24 = i32.const 2
    %25 = i64.const 111609
    call WriteRaw(%24, %25)
    call WriteRaw(%24, %8)
    %28 = i64.const 8937
    call WriteRaw(%24, %28)
    unreachable
}
```

It sets the abort code, writes its message to file descriptor 2 in three pieces and traps. `numbers-code.test.ts` asserts that no closed function's uniform entry calls its direct entry. The ticket's census (section 7) shows the same 10-value adapter for `fib#call`, `gcd#call`, `steps#call` and the others.

### 5.2 Direct calls

A tjs `call` whose callee the analysis resolved (`T.callees`) becomes `call_direct`. Its arguments are converted to the callee's parameter representations; a missing argument is `undefined` (which is only possible for a tagged parameter, since a missing argument joins `any`); an extra argument is still evaluated, for its side effects, and dropped. The callee value loaded from the context slot is passed as `closure`, and the receiver as the call has it:

```ts
else if (k === 'call' && T.callees.has(v)) {
  const target = T.callees.get(v)!;
  const args = v.args.slice(2) as V[];
  if (T.direct.has(target)) {
    const ps = T.params.get(target)!.map(repOf);
    const passed = ps.map((r, i) => (i < args.length ? conv(args[i], r) : r === 'tagged' ? undef() : (() => { throw new Error(`${f.name}: a missing argument of ${target} at ${r}`); })()));
    set(b.call_direct(tagged(x), tagged(y), ...passed, { target, rep: repOf(T.results.get(target)!) }));
  } else set(b.call_direct(tagged(x), tagged(y), ...args.map(tagged), { target, rep: 'tagged' }));
}
```

Lowered to mid, `call_direct` is `call f#direct(…)`: a direct call in mid's sense. mid's inliner inlines direct calls only; before this ticket no JavaScript function was ever inlined, because every JavaScript call was indirect. Now `point#direct` is inlined into `run#direct` (section 7), and fib calls itself as `fib#direct` with an f64 argument.

### 5.3 Exceptions through an unboxed result

A tagged result signalled an exception as before: the function returns the `exception` root, and the pending exception holds the value. An unboxed result cannot be the root, so a function whose result is a double or an int32 signals by the pending exception alone: its propagation block returns 0 (or 0.0) with `pending_exception` set, and every direct call of it tests `hasPending()` after the call:

```ts
if (w.fns.get(target)!.meta.direct) {
  r = rt.call(directName(target), ...args);
  guard(v.rep === 'tagged' ? threwTagged(r) : rt.hasPending());
}
```

The design considered returning a (value, threw) pair (§6): mid supports multiple results, but every backend's calling convention for pairs would have been more work, and the pending test is one load. numbers.js exercises this path with `scaled(bad)`, a function whose result is a double, called with an object whose `valueOf` throws.

### 5.4 Why this removes the heap-number traffic, and what the collector needs

On main, each double operation in a loop did three kinds of work beyond the arithmetic. It called a builtin, and the call required the root stack: every tagged value live across it was stored before and reloaded after, because the builtin may allocate and the collector may move the value. It allocated a HeapNumber for the result, 16 bytes of heap that the next iteration made garbage. And the next operation loaded the double back out of that HeapNumber. With the types, the arithmetic is an `f64` instruction on registers; there is no call, so nothing is live across a call, so there is no root-stack traffic; and there is no result object, so there is no allocation. The direct entry carries this across function boundaries: `point`'s parameters arrive as doubles and its result leaves as an int32, so the call costs no boxes either.

The collector's rules (CTK-JS-005's design §5.3 and §5.9; CTK-JS-012 §5.8) apply as follows (design §3.5):

- **Unboxed values are not roots.** Only values of representation `tagged` are marked `GC_ROOT` when the body is lowered. int32, float64 and bit values, the f64 block parameters of loops included, are never saved to or reloaded from the root stack, and a collection cannot change them.
- **Derived pointers do not live across a call.** The only addresses derived from a tagged value are a HeapNumber's value field (in `number_to_float64` and `to_float64`) and an object's map word. Each is computed and loaded immediately, with no call in between.
- **Boxes and direct calls may collect.** `float64_to_tagged` may allocate, so it is a call that may collect like any other, and the tagged values live across it are saved. A direct call is a call of a function that may collect; `keepCollectorsCalled` finds it through the call graph.

The collector's stress suite (`stress/js-gc`: every corpus program with a collection at every allocation and the heap verified after each) gained numbers.js and ran at every checkpoint: 90 tests on both architectures.

### 5.5 What the compiled code asked for along the way

Four changes were made after reading the compiled code of the kernels, and recorded in the design's §3.7 when they were made:

- **Context-slot loads inline.** `ctx_get` was a call of `LoadContextSlot`, whose `while (depth > 0)` loop mid inlined but did not fold for a constant depth of 0. fib's every recursive call walked it twice. It is now `load_context_slot`, a pair of loads (a Context is a FixedArray with the outer context in element 1). Stores stay calls because they need the write barrier.
- **The int32 rules** of section 3.5, after the `loop` kernel.
- **`%` of two positive int32s inline.** primes' and gcd's `%` called `Float64Mod`, whose integer path was inside the call. The lowering of `float64_mod` now tests for two positive int32s and computes `i32.rem_u` inline, calling `Float64Mod` only on its cold path. Section 9.2 shows what this test costs on x86-64.
- **Unreachable handlers.** A `try` whose throwing ops all became unboxed leaves its handler block with no predecessor in mid. The first whole-program run on Wasm reported it: `verify-ssa: breaking#direct: 1 problem / jump (jump) in b42 uses %3, which does not dominate it`. `compileWhole` now removes the unreachable blocks of the program's functions before the root pass.

## 6. The fast paths in the generic builtins

### 6.1 Three paths per operator

Static types cover the values the program proves to be Numbers. Values it does not prove (parameters of a function whose closure escapes, elements read from arrays, properties) still reach the generic builtins, and most of them are Numbers at run time. CTK-JS-012's S0 asked for a path in each builtin for that case. `generic.rtq` now has three paths per arithmetic operator (design §3.1):

```text
transitioning builtin GenericAdd(a: Object, b: Object): Object {
  try {
    typeswitch (a) {
      case (a: Smi): {
        typeswitch (b) {
          case (b: Smi): return TrySmiAdd(a, b) otherwise goto Floats(SmiToFloat64(a), SmiToFloat64(b));
          case (b: HeapNumber): goto Floats(SmiToFloat64(a), b.value);
          case (HeapObject): goto Slow;
        }
      }
      case (a: HeapNumber): {
        typeswitch (b) {
          case (b: Smi): goto Floats(a.value, SmiToFloat64(b));
          case (b: HeapNumber): goto Floats(a.value, b.value);
          case (HeapObject): goto Slow;
        }
      }
      case (HeapObject): goto Slow;
    }
  } label Floats(x: float64, y: float64) {
    return Float64ToNumber(x + y);
  } label Slow deferred {
    // ToPrimitive of both (no hint); a string on either side concatenates, else the Numbers add
    const pa: Object = ToPrimitive(a, 0);
    …
```

Two Smis add exactly; if the sum overflows the Smi range, they now go to `Floats` instead of `Slow`. A Smi or HeapNumber on each side goes to `Floats`: one f64 operation and `Float64ToNumber`, which returns a Smi when the result is an int32 other than −0 and allocates a HeapNumber otherwise. Everything else goes to `Slow`, which is unchanged and marked `deferred` (laid out out of line). For two doubles, `GenericAdd` went from five calls and an allocation to no call and at most one allocation. `GenericSubtract`, `GenericMultiply`, `GenericDivide` and `GenericModulus` have the same shape (the agent wrote them with a small generator, since each has the same three paths), and the six comparisons have it with a boolean result (`return x < y`; NaN compares false, and −0 equals 0 under `==` on doubles). `GenericIncrement`, `GenericDecrement` and `GenericNegate` get a HeapNumber case.

`Float64Mod`, the rtq implementation of musl's `fmod` that computes JavaScript's `%` on doubles bit by bit, gains an integer prefix:

```text
builtin Float64Mod(x: float64, y: float64): float64 {
  // two positive int32s: the remainder of the integers, which is fmod's (positive, so never -0; CTK-JS-013 §3.1)
  const xi: int32 = TruncateFloat64ToInt32Saturated(x);
  const yi: int32 = TruncateFloat64ToInt32Saturated(y);
  if (xi >= 1 && yi >= 1 && ChangeInt32ToFloat64(xi) == x && ChangeInt32ToFloat64(yi) == y) {
    return ChangeInt32ToFloat64(xi % yi);
  }
  …
```

The condition excludes a zero or negative dividend: `-7 % 3` is −1 and `-6 % 3` is −0 in JavaScript, and the integer remainder cannot produce −0, so those stay with the bit loop.

### 6.2 Tested against the host

The playbook's first principle is "test each property once, at the cheapest level that can show it", and a fast path is a property of one builtin. Two test files check the builtins against node itself, the host process running the test, without compiling a program:

- `generic-builtins.test.ts` (existing, extended) calls every generic builtin on the Number grid of the rtq harness (boxed and unboxed), seeded random values and the four oddballs, on mid's interpreter, WebAssembly and native code, under both taggings, and compares each result with the host's. The ticket added 16 `Float64Mod` pairs at the edges of the integer path and just outside them: `[1, 1]`, `[1, 2147483647]`, `[2147483647, 2147483646]`, `[0, 5]`, `[-0, 5]`, `[-7, 3]`, `[7, -3]`, `[2147483648, 7]`, `[7.5, 2]`, `[4294967296, 3]` and others, each also with a HeapNumber operand. 24.2 s, 8 tests.
- `numbers-builtins.test.ts` (new) checks what the fast path must leave alone: strings. It builds strings in the image harness, so it runs on WebAssembly only. Its values are 15 strings (`''`, `'0'`, `'-0'`, `' 2.5 '`, `'1e3'`, `'0x10'`, `'0b11'`, `'Infinity'`, `'NaN'`, `'12abc'`, `'9007199254740993'`, `'\t\n7\n'`, …) and 15 Numbers (`0`, `-0`, `±2.5`, `2^31 − 1`, `−2^31`, `2^31`, `2^53`, NaN, ±∞, `5e-324`, `1e21`). Every string paired with every value in both orders gives 900 pairs, and 200 seeded random string/Number pairs make 1,100. Thirteen binary builtins over those pairs and four unary ones over the strings give 13 × 1,100 + 4 × 15 = 14,360 checks; the test asserts more than 10,000. Each result is compared with `Object.is` against the host's operator, so −0 and NaN are distinguished.

```ts
for (const [name, host] of BINARY)
  for (const [a, b] of pairs) {
    const got = run.call(name, [make(a), make(b)]);
    const want = host(a, b);
    const where = `${name}(${show(a)}, ${show(b)})`;
    assert.equal(run.global(GLOBAL.pending_exception), BigInt(root('the_hole')), `${where}: threw`);
    if (BOOLEAN.has(name)) assert.equal(got, want ? 1 : 0, where);
    else assert.ok(Object.is(read(got), want), `${where}: ${show(read(got))}, want ${show(want)}`);
    checked++;
  }
```

Both files take a seed from `CTK_JS_RTQ_SEED` (default 20261209) and print it in their test names, so a failure reproduces. Run for this report on the merged tree, the new file took 4.0 s:

```text
✔ the generic builtins on strings and Numbers agree with the host (WebAssembly, seed 20261209) (4014.095136ms)
```

Objects with `valueOf` need functions, so their conversion order is checked whole, in numbers.js (section 4).

## 7. The compiled code that results

### 7.1 mandel's `point`

`npm run js -w apps/js -- mid ../../tools/bench-js/out/js/mandel-2.listing point --whole -O`, the playbook's compiled-code command, printed for this report on the merged tree:

```text
fn point#direct(%0, %1, %2, %3) {
  entry:
    %33 = i32.wrap_i64 %0
    %34 = i64.load %33 offset=31 align=8
    %10 = i32.const 0
    %35 = f64.const 0
    jump b6(%10, %35, %35)
  b6:
    %4 = arg
    %5 = arg
    %6 = arg
    %13 = i32.const 50
    %14 = i32.lt_s %4, %13
    br %14, b13(), b89()
  b13:
    %15 = f64.mul %5, %5
    %16 = f64.mul %6, %6
    %17 = f64.add %15, %16
    %37 = f64.const 4
    %20 = f64.le %17, %37
    br %20, b35(), b89()
  b89:
    ret %4
  b35:
    %23 = f64.sub %15, %16
    %24 = f64.add %23, %2
    %38 = f64.const 2
    %27 = f64.mul %38, %5
    %28 = f64.mul %27, %6
    %29 = f64.add %28, %3
    %30 = i32.const 1
    %31 = i32.add %4, %30
    jump b6(%31, %24, %29)
}
```

The loop's block parameters are `k` (an int32, `i32.lt_s %4, 50`, `i32.add %4, 1`) and `zr`, `zi` (doubles). `cr` and `ci` arrive as doubles in `%2` and `%3`. The body has no call, no allocation and no root-stack access. `zr * zr` and `zi * zi` appear once each (`%15`, `%16`) although the source computes them twice: section 9.1 explains why. The one load in `entry` (`%34`, offset 31 of the closure) is the lowering of the tjs `runtime_call FunctionContext %closure` that every function's translation starts with; `point` uses no context, nothing reads `%34`, and the optimizer left the load in place.

### 7.2 Every kernel, counted

`scripts/01-kernel-census.ts` compiles each benchmark kernel whole, runs mid's optimizer, and counts per function the calls by callee and the root-stack accesses (static counts, cold paths included). The agent ran it on the branch and on a temporary worktree of `main` with the same listings (diary step 4; `sources/ctk-js-013-census-{main,branch}.txt`). The hot function of each kernel:

| kernel | main: function, mid values, root-stack accesses, calls | branch |
|---|---|---|
| fib | `fib#call`: 585, 60; CallFunction×2, ToNumber×8, NumberSubtract×2, NumberAdd | `fib#direct`: 30, 0; `fib#direct`×2 only |
| loop | `run#call`: 570, 124; GenericShiftLeft×2, GenericBitwiseXor×3, GenericShiftRight, GenericBitwiseAnd×2, … | `run#direct`: 29, 0; no calls |
| gcd | `gcd#call`: 131, 7; GenericModulus | `gcd#direct`: 27, 0; Float64Mod×1 on the cold path of the inline `i32.rem_u` |
| collatz | `steps#call`: 363, 38; GenericBitwiseAnd, GenericMultiply, GenericShiftRight, GenericIncrement | `steps#direct`: 69, 0; no calls |
| primes | `isPrime#call`: 632, 49; GenericModulus×2, GenericMultiply | `isPrime#direct`: 59, 0; Float64Mod×2 (cold) |
| mandel | `point#call`: 1064, 205; GenericMultiply×6, NumberSubtract, GenericIncrement, … | `point#direct`: 27, 0; no calls (and inlined into `run`) |
| series | `run#call`: 1929, 394; GenericMultiply×4, GenericDivide×3, … | `run#direct`: 195, 9; GenericAdd×4 and AllocateRawSlow×3, only for the printed results |
| strbuild | `build#call` 840/161, `hash#call` 457/66 | `build#direct` 209/26, `hash#direct` 281/26: the string and property work stays generic |
| numstr | `digits#call` 907/106, `run#call` 1767/348 | `digits#direct` 298/27, `run#direct` 773/140: `String()`, `charCodeAt` stay generic |
| closures | `f0#call` 168/14 … `run#call` 870/196 | `f0#direct` 68/0 … `run#direct` 309/62: the closures escape, calls through CallFunction stay |
| trycatch | `check#call` 119/4, `guarded#call` 379/32, `run#call` 1033/186 | `check#direct` 31/0, `guarded#direct` 185/5, `run#direct` 277/33 |
| strsearch | `text#call` 626/111, `run#call` 1542/363 | `text#direct` 146/12, `run#direct` 620/139: `indexOf` and the strings stay generic |

main's value counts include the inlined bodies of the generic builtins. The table predicts the timing results of section 8 kernel by kernel: the first seven kernels' hot loops lost every builtin call outside cold paths, and the last five kept the calls this ticket does not address (strings, properties, escaping closures).

### 7.3 A test that reads compiled code without running it

The playbook's §4.1 asks a speed ticket to name the compiled-code properties and check them "from the optimized mid in a test, without running anything". `numbers-code.test.ts` compiles numbers.js once, optimizes it, and reads it:

```ts
test('point and series compute in registers: no call, no HeapNumber, no root-stack traffic', () => {
  for (const name of ['point#direct', 'series#direct']) {
    assert.deepEqual(calls(name), [], name);
    assert.equal(volatiles(name), 0, `${name}: root-stack stores and loads`);
    …
```

It also asserts that `fact#direct` calls itself and never `call_indirect`, that `typed#direct`'s only generic calls are `GenericExponentiate` (`a ** 2`) and `GenericAdd` (string concatenation of the printed results), and that no closed function's uniform entry reaches its direct entry. Its first run failed on `GenericAdd` in `typed#direct`; the diary records that the test, not the compiler, was wrong (the `+` was the string concatenation of `show`'s results). The file runs in 8.4 s with checks off.

## 8. The results

### 8.1 How they were measured

The protocol is CTK-JS-008's (see the PR #51 report): twelve kernels, each n repetitions of a fixed unit, run as separate processes; a build's **run time** is its in-process time (for native code, its wall time) minus the same measure of its own empty program, `js/startup`; the median of five rounds; every cell's output must equal node's or the cell fails. The builds compared are `node` (all of V8's tiers), `node-sparkplug` (`--max-opt=1`), `ours` (native) and `ours-wasm` (our WebAssembly on node's engine). The interpreter builds were left out: this ticket compares with neither.

On uu (AMD Ryzen 9 3950X), both runs went through gated as `timing` requests on the reserved CPU 15 with its L3 group idle: the baseline r3052 on the ticket's first commit b2ba1e4 before any code change (the first use of `tools/bench-js/uu.sh` through gated, which worked as its README says: 6:40 wall), and r3182 on e3ec057 after the last compiler change (4:49). On bling (an NVIDIA GB10, AArch64), CTK-JS-008's detached script ran on CPU 7 at 3.9 GHz with the performance governor; bling has no timed protocol, and its reports say "numbers for a look, not for a comparison". Every cell of all four runs printed its expected result.

### 8.2 uu (x86-64)

Run time, median ms (`sources/ctk-js-013-uu-{before,after}.md`):

| kernel | node | node-sparkplug | ours before | ours after | ours-wasm before | ours-wasm after | ours / node before → after |
|---|---:|---:|---:|---:|---:|---:|---:|
| fib | 337 | 1403 | 1150 | 321 | 1586 | 286 | 3.39 → 0.95 |
| loop | 450 | 3042 | 3213 | 173 | 6577 | 245 | 7.12 → 0.38 |
| gcd | 543 | 778 | 508 | **611** | 653 | 568 | 0.93 → 1.13 |
| collatz | 245 | 1552 | 1631 | 915 | 1910 | 709 | 6.63 → 3.74 |
| primes | 1005 | 2147 | 2268 | 1176 | 2406 | 1050 | 2.25 → 1.17 |
| mandel | 17.3 | 220 | 432 | 16.7 | 643 | 22.3 | 23.50 → 0.96 |
| series | 24.2 | 261 | 485 | 20.0 | 1162 | 22.0 | 19.01 → 0.83 |
| strbuild | 89.3 | 632 | 1159 | 857 | 1415 | 1076 | 12.67 → 9.60 |
| numstr | 765 | 2639 | 4043 | 3703 | 4042 | 2852 | 5.19 → 4.84 |
| closures | 41.2 | 351 | 387 | 291 | 580 | 364 | 9.16 → 7.05 |
| trycatch | 1754 | 1084 | 174 | 58.7 | 259 | 57.6 | 0.10 → 0.03 |
| strsearch | 276 | 285 | 1344 | 1398 | 1095 | 1117 | 4.83 → 5.07 |

(The node and node-sparkplug columns are the after run's; the before run's are within 7 % of them.)

### 8.3 bling (AArch64)

| kernel | node | node-sparkplug | ours before | ours after | ours-wasm before | ours-wasm after | ours / node before → after |
|---|---:|---:|---:|---:|---:|---:|---:|
| fib | 292 | 685 | 923 | 189 | 1242 | 216 | 3.16 → 0.65 |
| loop | 294 | 1235 | 2678 | 87.1 | 5021 | 285 | 9.10 → 0.30 |
| gcd | 370 | 504 | 376 | 324 | 460 | 372 | 1.02 → 0.87 |
| collatz | 110 | 700 | 914 | 326 | 1266 | 385 | 8.29 → 2.96 |
| primes | 382 | 985 | 1518 | 409 | 1512 | 731 | 3.98 → 1.07 |
| mandel | 11.9 | 91.6 | 270 | 9.43 | 409 | 16.0 | 22.79 → 0.79 |
| series | 7.71 | 95.6 | 275 | 9.43 | 642 | 14.6 | 36.96 → 1.22 |
| strbuild | 49.1 | 214 | 536 | 405 | 844 | 627 | 11.05 → 8.24 |
| numstr | 293 | 875 | 1887 | 1528 | 2267 | 1754 | 6.49 → 5.21 |
| closures | 23.5 | 161 | 201 | 149 | 369 | 260 | 8.73 → 6.36 |
| trycatch | 782 | 452 | 91.3 | 23.9 | 166 | 36.1 | 0.12 → 0.03 |
| strsearch | 324 | 328 | 654 | 653 | 734 | 726 | 2.02 → 2.02 |

### 8.4 Geometric means

| ratio of run time | uu before | uu after | bling before | bling after |
|---|---:|---:|---:|---:|
| ours / node-sparkplug | 1.146 | 0.376 | 1.470 | 0.376 |
| ours / node | 4.330 | **1.440** | 4.715 | **1.197** |
| ours-wasm / node | 5.830 | 1.456 | 6.957 | 1.787 |

The uu baseline already differed from CTK-JS-008's published 1.241 and 4.744: those predate the collector of PR #49, which made mandel (733 → 432 ms) and series (750 → 485 ms) faster on its own, as CTK-JS-012 §2.2 had warned. The before column here is the honest baseline for this ticket.

### 8.5 Each kernel, from its compiled code

The brief required each change to be explained from the compiled code. The diary's step 5 does so, and the explanations group the kernels into four classes.

- **fib, loop, mandel, series, trycatch: the hot function has no builtin call and no root-stack traffic.** fib's `fib#direct` calls only itself with a double; loop's `run#direct` is `i32.add`s after the int32 rules; mandel's `point#direct` is the 27 ops of section 7.1, inlined into `run`; series' sums are f64 block parameters; trycatch's `check#direct` has no call. mandel and series now run at full node's speed or faster on uu (0.96 and 0.83), and loop and fib faster than node. trycatch was already ten times faster than node (V8's exceptions are expensive) and is now thirty times faster.
- **primes, collatz: the calls are gone, but conversions remain.** primes' `%` is the inline integer test and `div`. collatz's `x` is a double (section 9.3), and each `x & 1` and `x >> 1` converts it to int32 through the ToInt32 range test. collatz is 1.8× faster on uu and still 3.74× slower than node.
- **gcd: slower on x86-64 native, faster everywhere else.** On uu native, 508 → 611 ms; on uu Wasm, 653 → 568; on bling native, 376 → 324. Section 9.2 reads the machine code.
- **strbuild, numstr, closures, strsearch: the number parts are unboxed, the loops are not number loops.** Their time is in `StringAdd`, `GetProperty`, `CallFunction` of escaping closures and `indexOf`, which belong to CTK-JS-007 and later tickets. strsearch is unchanged within noise.

## 9. Beside TurboFan

PR #55, merged into `main` while this ticket was running, added apps/js's `stages` command and trace-repl's apps/js domain: one capture holds V8's feedback and TurboFan's graphs for a program and apps/js's IR at every stage for the same program, joined by a key computed from each function's bytecode (`point#55160ecf8fad@21` is `Mul r1, [3]`). The ticket's `scripts/03-trace-capture.sh` captures one program under node 22.23.5 with V8's tracing flags (not timed) and through two apps/js checkouts, `main` at 82502c2 and this branch; `scripts/02-trace-compare.js` prints, per instruction that has a feedback slot, V8's feedback, TurboFan's typed operations in its last graph, and the number of mid ops after the optimizer that are charged to the instruction on each side, with the calls among them. The tables below are the diary's (step 8); trace-repl was not rerun for this report.

### 9.1 mandel's `point`: the three findings

Stage sizes of `point`, main → branch: lower 267 → 34, inline 1,122 → 38, simplify 1,092 → 30, gvn 1,064 → 27; of `run` after gvn, 1,065 → 93.

| offset | instruction | feedback | TurboFan | main | branch |
|---:|---|---|---|---|---|
| 8 | `TestLessThan r2, [0]` | SignedSmall | Uint32LessThan | 193 ops; ToPrimitive×2, ToNumber×2, StringCompare | 1 op |
| 15 | `Mul r0, [2]` | Number | (merged) | 16 ops; GenericMultiply | 1 op |
| 21 | `Mul r1, [3]` | Number | Float64Mul | 16 ops; GenericMultiply | 1 op |
| 24 | `Add r4, [1]` | Number | Float64Add | 141 ops; ToPrimitive×2, ToNumber×2, NumberAdd, ToString×2, StringAdd | 1 op |
| 30 | `TestLessThanOrEqual r4, [4]` | Number | Float64LessThanOrEqual | 193 ops; … | 1 op |
| 37 | `Mul r0, [7]` | Number | Float64Mul | 16 ops; GenericMultiply | 0 ops (merged with 15) |
| 43 | `Mul r1, [8]` | Number | (merged) | 16 ops; GenericMultiply | 0 ops (merged with 21) |
| 46 | `Sub r4, [6]` | Number | Float64Sub | 69 ops; ToNumber×2, NumberSubtract | 1 op |
| 52 | `Add r4, [5]` | Number | Float64Add×2, CheckedTaggedToFloat64 | 141 ops; … | 1 op |
| 61 | `Mul r4, [10]` | Number | Float64Add (`2 * zr` as `zr + zr`) | 16 ops; GenericMultiply | 1 op |
| 67 | `Mul r4, [11]` | Number | Float64Mul | 15 ops; GenericMultiply | 1 op |
| 73 | `Add r4, [9]` | Number | Float64Add×2, CheckedTaggedToFloat64 | 140 ops; … | 1 op |
| 82 | `Inc [12]` | SignedSmall | Int32Add | 15 ops; GenericIncrement | 2 ops |

Each of the three findings of section 2.1 is gone:

1. **No double operations.** Every arithmetic instruction is one f64 op, and the types came from the program alone; no feedback was read. TurboFan reached the same operations from feedback, behind `CheckedTaggedToFloat64` checks on `cr` and `ci` (offsets 52 and 73), which apps/js does not need because `point`'s parameters are typed by its only call site.
2. **Products computed twice.** `zr * zr` and `zi * zi` at offsets 37 and 43 have no ops left. Nothing was added to merge them: once both multiplies are pure `f64.mul`s of the same operands, mid's existing global value numbering finds them equal, as TurboFan's value numbering does. While they were calls of `GenericMultiply`, a builtin that may call `valueOf`, no value numbering could merge them.
3. **Inlining copies whole generic builtins.** Nothing is inlined into `point` because `point` calls nothing; `point#direct` is itself inlined into `run`, which is what TurboFan does too.

One difference from TurboFan remains in `point`: TurboFan turns `2 * zr` into `zr + zr` (offset 61), and mid keeps the multiply (`%27 = f64.mul %38, %5` in section 7.1).

### 9.2 gcd: slower on x86-64, faster on AArch64

To make TurboFan optimize gcd, the capture used the kernel with N = 20000.

| offset | instruction | feedback | TurboFan | main | branch |
|---:|---|---|---|---|---|
| gcd 1 | `TestEqualStrict a1, [0]` | SignedSmall | CheckedTaggedToTaggedSigned, Int32Constant | 84 ops; StringEqual | 1 op |
| gcd 8 | `Mod a0, [1]` | SignedSmall | CheckedTaggedSignedToInt32×3, CheckedInt32Mod×2 | 8 ops; GenericModulus | 17 ops; Float64Mod (cold) |
| run 17 | `MulSmi.Wide [7919], [4]` | SignedSmall | CheckedInt32Mul | 17 ops; GenericMultiply | 1 op |
| run 23 | `ModSmi.ExtraWide [1000003], [3]` | SignedSmall | CheckedInt32Mod | 17 ops; GenericModulus | 13 ops; Float64Mod (cold) |
| run 60 | `CallUndefinedReceiver2` | MONOMORPHIC | (no typed op) | 37 ops; CallFunction | 9 ops (gcd#direct, inlined) |
| run 68 | `BitwiseOrSmi [0], [1]` | SignedSmall | (no typed op) | 14 ops; GenericBitwiseOr | 20 ops |

gcd's loop body is `const t = a % b; a = b; b = t;`. V8 has SignedSmall feedback for the `%`, so it converts `a` and `b` to int32 once, behind a check, and does `CheckedInt32Mod`. main called `GenericModulus`, whose Smi path is an integer division on the two tagged words: 8 ops and a call. This branch knows that `a` and `b` are Numbers (they start as the call's arguments, which are Numbers, and `a % b` is a Number), but not that they are integers, so they are doubles. Its `float64_mod` lowering must establish at run time that both are positive int32s before it may use `div`. The optimized mid, printed for this report (`mid … gcd-100.listing gcd --whole -O`):

```text
  b6:
    %11 = i32.trunc_sat_f64_s %5
    %12 = i32.trunc_sat_f64_s %4
    %13 = f64.convert_i32_s %11
    %14 = f64.eq %13, %5
    %15 = f64.convert_i32_s %12
    %16 = f64.eq %15, %4
    %17 = i32.and %14, %16
    %18 = i32.const 0
    %19 = i32.gt_s %11, %18
    %21 = i32.gt_s %12, %18
    %22 = i32.and %19, %21
    %23 = i32.and %17, %22
    br %23, ok3(), fmod2()
  fmod2:
    %27 = call Float64Mod(%5, %4)
    jump b0(%27, %4)
  ok3:
    %25 = i32.rem_u %11, %12
    %26 = f64.convert_i32_s %25
    jump b0(%26, %4)
```

Two saturating truncations, two conversions back and their comparisons, two sign tests: the 17 ops of the table. They become very different machine code on the two architectures. `i32.trunc_sat_f64_s` (WebAssembly's saturating conversion: NaN gives 0, values beyond int32 give the nearest bound) has no single x86-64 instruction; `cvttsd2si` returns `0x80000000` for every out-of-range input. The x86-64 backend therefore tests for NaN, the low bound and the high bound before it. `asm … gcd#direct --whole` on the laptop (x86-64), printed for this report, for the truncation of one operand:

```text
.L__ctkw_f411_2:
  ucomisd xmm0, xmm0
  jp .Lx879
  ucomisd xmm0, QWORD PTR [rip + .LCf5]
  jb .Lx880
  ucomisd xmm0, QWORD PTR [rip + .LCf51]
  jae .Lx881
  cvttsd2si eax, xmm0
  jmp .Lx882
.Lx879:
  xor eax, eax
  jmp .Lx882
.Lx880:
  mov eax, 2147483648
  jmp .Lx882
.Lx881:
  mov eax, 2147483647
.Lx882:
  movsd xmm1, QWORD PTR [rsp + 0]
  ucomisd xmm1, xmm1
  …
```

The same function compiled for AArch64 (a scratch script calling `compileMid` with `target: 'a64'`, since `asm` uses the host's target):

```text
.L__ctkw_f411_2:
  fcvtzs w4, d0
  fcvtzs w3, d8
  scvtf d1, w4
  fcmp d1, d0
  cset w1, eq
  scvtf d1, w3
  fcmp d1, d8
  cset w0, eq
  and w2, w1, w0
  cmp w4, #0
  cset w1, gt
  cmp w3, #0
  cset w0, gt
  and w0, w1, w0
  and w0, w2, w0
  cbz w0, .L__ctkw_f411_5
.L__ctkw_f411_3:
  cbz w3, .L__ctkw_f411_trap2
  udiv w17, w4, w3
  msub w0, w17, w3, w4
  scvtf d0, w0
```

AArch64's `fcvtzs` saturates and maps NaN to 0 by definition, which is exactly `i32.trunc_sat_f64_s`. Counting the path one iteration of the loop executes, the x86-64 code runs 56 instructions and the AArch64 code 27. The listings show a second difference. The variable `b` (`%4`) is live across the cold call of `Float64Mod`, so it must survive a call. AArch64's calling convention preserves `d8`–`d15` across calls, and the code keeps `b` in `d8` for the whole loop. x86-64's convention preserves no XMM register, and the x86-64 code keeps `b` in a stack slot, `[rsp + 0]`, loading or storing it five times on the executed path. CTK-JS-012 §5.4 had named this property of x86-64 as a risk for unboxed doubles.

The diary's reading (step 8) follows: gcd's `%` is the loop's only work, and on x86-64 the inline test costs more than main's call of `GenericModulus` did on Smis. The same branch on uu's WebAssembly build got faster (653 → 568 ms), and on bling's native build faster (376 → 324 ms), which is consistent with the cost being the x86-64 expansion rather than the algorithm. Two fixes are named. Without a profile: a cheaper test, one range comparison (`1 <= x < 2^31`) followed by a plain truncation, which needs no saturation and no NaN branch. With a profile: V8's approach, int32 `a` and `b` from SignedSmall feedback behind a guard, with no conversions at all. The ticket left both open because the code was already final for its checkpoint when the after timing showed the slowdown, and the playbook gained a rule from it (section 10.7, finding 9).

### 9.3 collatz: what a profile is for

| offset | instruction | feedback | TurboFan | main | branch |
|---:|---|---|---|---|---|
| 4 | `TestEqualStrict a0, [0]` | SignedSmall | Word32Equal | 86 ops; StringEqual | 1 op |
| 11 | `BitwiseAndSmi [1], [1]` | SignedSmall | CheckedTaggedSignedToInt32, Word32And×2 | 9 ops; GenericBitwiseAnd | 22 ops |
| 23 | `ShiftRightSmi [1], [3]` | SignedSmall | Word32Sar×2 | 9 ops; GenericShiftRight | 21 ops |
| 30 | `MulSmi [3], [5]` | SignedSmall | CheckedInt32Mul×2 | 9 ops; GenericMultiply | 1 op |
| 33 | `AddSmi [1], [4]` | SignedSmall | CheckedInt32Add×2 | 132 ops; … NumberAdd … | 2 ops |
| 40 | `Inc [6]` | SignedSmall | CheckedInt32Add | 8 ops; GenericIncrement | 2 ops |

collatz's `steps(x)` loops on `x = (x & 1) === 0 ? x >> 1 : 3 * x + 1`. The variable `x` is a phi of `x >> 1`, an int32, and `3 * x + 1`, a Number that may leave int32 range. Without a profile nothing proves it stays in range, so the join is `number` and `x` is a double. Every `x & 1` and `x >> 1` then converts it to int32. The optimized mid (printed for this report) shows the conversion inlined twice per iteration, each a range test, a fast truncation, and a cold exact path for values beyond 2^31:

```text
  b9:
    %12 = i32.const 1
    %14 = f64.abs %3
    %15 = f64.const 2147483648
    %16 = f64.lt %14, %15
    br %16, ok3(), to_int322()
  to_int322:
    %20 = f64.sub %3, %3
    …
  ok3:
    %18 = i32.trunc_sat_f64_s %3
    jump int321(%18)
  int321:
    %13 = arg
    %32 = i32.and %13, %12
    br %32, b28(), b21()
  …
  b28:
    %71 = f64.const 3
    %37 = f64.mul %3, %71
    %72 = f64.const 1
    %40 = f64.add %37, %72
    jump b36(%40)
  b36:
    %5 = arg
    %63 = f64.const 1
    %64 = f64.add %4, %63
    jump b2(%5, %64)
```

The counter `k` (`%4`) is a double too: `k++` has no dominating bound of the kind section 3.5 requires. V8 speculates from SignedSmall feedback that `3 * x + 1` stays a Smi (`CheckedInt32Mul`, `CheckedInt32Add`; an overflow deoptimizes), which keeps `x` an int32 register, and `&` and `>>` become one instruction each. That is the work CTK-JS-012 assigns to S1 and S2 (profiles and int32 speculation with an overflow guard), and therefore to CTK-JS-014. collatz is the kernel where the difference between "certain" and "observed" is the whole remaining gap: 3.7× node on uu, 3.0× on bling.

## 10. The test playbook, applied for the first time

### 10.1 What the playbook says

The playbook was written from the JavaScript engine's tickets, where the test load had grown to about 20 minutes per architecture per run (`npm test` in apps/js: about 20 minutes on uu with both checks modes and four workers, 25 on the laptop). Its §1 measures where the time goes: lowering one corpus program with its runtime costs 1–2 s, emitting it for one engine 4 s more, running it 3–8 s; `whole.test.ts` runs every corpus program on three engines, about 6 minutes per checks mode. "Three things multiply: the number of programs, the engines each runs on, and the checks modes." Its principles follow: test each property once at the cheapest level that shows it; let the engines be tested by their own suites; use `TK_CHECKS` (the toolkit's IR validation) where it checks something; compile once and run once; no test file over about 90 seconds; one question per suite; broad tests on the gate, narrow ones on the laptop.

The tiers, with their budgets:

| tier | when | what | budget |
|---|---|---|---|
| 0, inner loop (local) | every edit | the property tests of what changed, two or three whole programs on one engine, by file and `--test-name-pattern` | 1 min |
| 1, `test` (gate) | a coherent step, a few times a day | the ticket's own suite, linked from its folder, narrowed with `--suites` | 5 min wall |
| 2, `checkpoint` (gate, narrowed) | once per milestone or pull request | every suite the plan says the change reaches, with main's configuration, on x86-64 and AArch64 | 15 min wall |
| timing | a speed ticket: before the first change, after the last | the benchmark protocol, never on the laptop | — |

The procedure in §4 asks for, in order: the properties and their cheapest levels written in the design before code (§4.1); tier-0 selectors where a test file lacks them (§4.2); a ticket suite for tier 1 (§4.3); one planted fault (§4.4); each new test file's measured time (§4.5); the suite unlinked before one narrowed checkpoint, and CI checked (§4.6). The playbook also calls itself a working document: "when a ticket finds a rule that does not hold or a step that is missing, the ticket changes this file in the same pull request."

### 10.2 Properties and their cheapest levels

The design's §4 lists ten properties, P1 to P10. Grouped by level:

| level | properties | where |
|---|---|---|
| a runtime builtin against the host | P1: every generic builtin gives node's result on Numbers and oddballs; P2: strings are left to the generic path; P3: `Float64Mod`'s integer path is fmod | `generic-builtins.test.ts`, `numbers-builtins.test.ts` |
| the type pass on ign, no lowering | P4: each rule, the fixed point over loops, closed functions' parameters and results, the refusals | `numbers-types.test.ts` (6 tests, 2.2 s) |
| optimized mid, read and not run | P8: no call, allocation or root-stack access in `point` and `series`; direct recursion; no generic arithmetic in `typed` | `numbers-code.test.ts` (4 tests, 8.4 s) |
| one whole program | P5: typed ops at every boundary value; P6: `valueOf` order and exceptions; P7: direct calls with missing and extra arguments, `this`, recursion, escaping closures | `corpus/numbers.js` |
| whole programs under stress | P9: unboxed values survive collections, boxes are rooted | `stress/js-gc` |
| integration | P10: every corpus program and kernel prints node's output on mid, Wasm and native; the ladder keeps its rungs | `whole.test.ts`, bench-js `check`, `ladder/js` |

`corpus/numbers.js` is the one new whole program. It sends a grid of 18 values (0, −0, ±1, 1/2, −5/2, 1/3, 2^31 − 1, −2^31, 2^31, 2^32, 2^32 + 1.5, 2^53 + 1, NaN, ±∞, 1e308, 5e-324) through every operator twice: through `typed`, a closed function whose parameters are doubles, and through `generic`, an identical function whose closure escapes through `apply`, so it stays generic. It prints both and counts their differences:

```js
for (let i = 0; i < VALUES.length; i++)
  for (let j = 0; j < VALUES.length; j++) {
    const t = typed(+VALUES[i], +VALUES[j]);
    const g = apply(generic, VALUES[i], VALUES[j]);
    if (t !== g) differ++;
    if ((i + j) % 5 === 0) console.log(show(VALUES[i]), show(VALUES[j]), t);
  }
console.log('typed and generic differ', differ);
```

The other sections cover ToInt32 at its edges (`2147483647.5`, `-2147483649`, `4294967301.75`, `1e21`, `-0.75`, …), a variable that meets an int32 and a double, the truncated sums of section 3.5, loop counters at the top of int32, `series` and `point`, the `valueOf` order, direct calls with missing and extra arguments, a named function expression calling itself, an escaping function also called directly, unboxed boolean and int32 results, and ToBoolean of −0 and NaN. Its non-integral values come from computations, because node's bytecode listing prints a constant with six digits only. Captured under node 22.23.5, it runs whole on Wasm in 8 s and matches (run for this report):

```text
twice 0.25 abab cdcd 4.5
results 143 54518 true 255 false
truthy no no no yes yes
concat n=01! n=0.251.25! n=1e+211e+21! n=NaNNaN!
same output as node
```

### 10.3 Tier 0

The playbook expected an engine filter for `whole.test.ts` "like the stress suite's `CTK_JS_GC_ENGINES`"; there was none. The ticket added two: `CTK_JS_WHOLE_ENGINES` (`mid,wasm,native`) and `CTK_JS_WHOLE_PROGRAMS` (`numbers,doubles,…`). When either is set, the file also skips its two tests about the other corpus programs, which are not about the programs named. It added `--whole` to `tjs`, `mid` and `asm`, because the playbook's compiled-code command did not show whole programs (finding 1, below), and a name filter to `npm run corpus`, which had recaptured every program whatever it was given (finding 3; one capture now takes 3.6 s).

The inner loop was then `node --test` on one file and a pattern, `npm run js -- run corpus/numbers.listing --whole --engine wasm --check` (8 s), the same with `--gc-interval 1 --verify-heap` for the collector, and `mid … --whole -O` on a kernel. Measured times of the new and changed files (diary step 3, the laptop):

| file | checks off | checks on |
|---|---:|---:|
| `numbers-builtins.test.ts` | 5.0 s | 6.4 s |
| `numbers-types.test.ts` | 2.2 s | 0.9 s |
| `numbers-code.test.ts` | 8.4 s | 13.6 s |
| `generic-builtins.test.ts` | 24.2 s | 42.8 s |
| `whole.test.ts`, 14 programs, Wasm | 51 s | 195 s (1.4 GB) |
| `whole.test.ts`, 14 programs, native | 54 s | — |

Every new file is far below the 90-second limit. The long pole is a whole-program selection under `TK_CHECKS`, where one program costs about three times as much as with checks off.

### 10.4 Tier 1

The ticket's suite, `gate/45-numbers.ts` in its folder, was linked into the worktree as `.gate.d/45-numbers.local.ts` with `npm run gate -- link <ticket>`. Its final form:

```ts
const FILES = ['test/numbers-builtins.test.ts', 'test/numbers-types.test.ts', 'test/numbers-code.test.ts', 'test/generic-builtins.test.ts', 'test/whole.test.ts'];
// checks off: the programs of design §4 whole on Wasm (native code at the checkpoint); checks on: three of them, since a
// whole program compiled under TK_CHECKS costs several times as much (r3099: 6:08 wall with all 14 on both modes)
const PROGRAMS = 'numbers,doubles,mixed,coercions,overflow,bailouts,bits,numtext,closures,trycatch,fib,gcd,logic,nested';
const CHECKED = 'numbers,doubles,trycatch';
const run = `${NODE.join(' ')} --test --test-concurrency=$CTK_TEST_JOBS ${FILES.join(' ')}`;

export default (g: GateConfig) => {
  g.suite({
    name: 'js/numbers',
    cwd: 'apps/js',
    argv: ['bash', '-c', `CTK_JS_WHOLE_PROGRAMS=${PROGRAMS} ${run}; r=$?; TK_CHECKS=1 CTK_JS_WHOLE_PROGRAMS=${CHECKED} ${run} || exit 1; exit $r`],
    report: 'node-test',
    env: { CTK_JS_WHOLE_ENGINES: 'wasm', CTK_TEST_JOBS: '{jobs}' },
    arch: ['x64', 'arm64'],
    jobs: 4,
    minutes: 4,
    timeout: 15,
    workspaces: ['apps/js'],
    inputs: { own: ['package.json', 'src/**', 'runtime/**', 'test/**', 'corpus/**'], tools: NATIVE_TOOLS },
    expect: { 'checks-off': at(33), 'checks-on': at(22) },
    tiers: ALL,
  });
  g.join('test', { suites: ['js/numbers'], when: 'reached', strength: 'required', why: 'CTK-JS-013 tier 1' });
};
```

`npm run gate -- config` listed it ("1 .local: this worktree's own") and `plan test --base origin/main --suites js/numbers` gave 2 items (x64 and arm64), "about 4 min". The first run, r3099, with all 14 programs on Wasm and native in both checks modes, passed in **6:08**, over the 5-minute budget: the x64 job took 368 s wall and 564 s of CPU at a 2.5 GB peak, the arm64 job 308 s. The cause is the one the per-file times show: `whole.test.ts` runs its programs one after another, so a 14-program selection is one long file, and with checks on each program costs three times as much. The suite was narrowed to the shape above (Wasm only at tier 1, native at the checkpoint; three programs with checks on), and r3144 passed in **4:57**.

### 10.5 The planted faults

The playbook's §4.4 asks for one deliberate fault per ticket, to show that the cheap tests are not empty, "which is what allows running the expensive ones rarely". The ticket planted two at once on the tree after e9172c4 (diary step 2).

**ToInt32's bound.** In `whole.ts`'s `float64ToInt32`, the fast path is taken when `|x| < 2^31`; the fault changed the bound to `2^32`, so values in [2^31, 2^32) are truncated by `i32.trunc_sat_f64_s`, which saturates them to 2^31 − 1 instead of wrapping them modulo 2^32 as ToInt32 requires. At tier 0, `npm run -s js -- run corpus/numbers.listing --whole --engine wasm --check` printed `DIFFERENT from node` in 8.6 s. The fault was reproduced for this report in a scratch copy of the merged tree; 12 of numbers.js's 100 output lines differ, and the first is the grid row for (−0, 2^31):

```text
< -0 2147483648 2147483648 -2147483648 -0 -0 -0 0 2147483647 2147483647 0 0 0 truetruefalsefalsefalsefalsetruetrue 0 -1 f 0 1 2147483647
---
> -0 2147483648 2147483648 -2147483648 -0 -0 -0 0 -2147483648 -2147483648 0 0 0 truetruefalsefalsefalsefalsetruetrue 0 -1 f 0 1 2147483647
```

After the two input values, the fields are `a + b`, `a - b`, `a * b`, `a / b`, `a % b`, then `a & b`, `a | b`, `a ^ b`, …; the two that differ are `a | b` and `a ^ b` with `a = −0` and `b = 2^31`. ToInt32(2^31) is −2^31, so node prints −2147483648 for both; the faulty fast path truncated 2^31 with saturation and gave 2147483647. The other differing lines show the same error where an operand in [2^31, 2^32) reaches a bitwise operator or a shift. The same fault went through tier 1 as r3128 (the gate copies the worktree when the request is submitted, so the fault was reverted as soon as the client printed `submitted r3128`). x64 reported `js/numbers/checks-off on uu: 30 passed, expected at least 33; 3 failed, 2 skipped` and `js/numbers/checks-on on uu: 21 passed, expected at least 22; 1 failed`, with numbers.js's diff in the log, and r3128 was cancelled before its arm64 job ran.

**−0 from a product.** `GenericMultiply`'s Number path was changed from `x * y` to `x * y + 0.0`, which turns −0 into +0. At tier 0, `node --conditions=ctk-source --test --test-name-pattern WebAssembly test/generic-builtins.test.ts` failed twice in 4.4 s: `WebAssembly, i32 tagging: GenericMultiply(0, -0): smi 0, want -0`, and the same for i64 tagging.

Both faults were found by the cheapest test that covers the property: the builtin fault by a builtin test, the lowering fault by one whole program on one engine.

### 10.6 The checkpoints

Before the checkpoint the ticket unlinked its suite (`npm run gate -- unlink`: `removed .gate.d/45-numbers.local.ts`); the new test files live in apps/js's `test/` and run in main's `test/apps/js`. `npm run gate -- plan checkpoint --base origin/main` listed the suites the change reaches: apps/js's tests, tools/gate's tests (the playbook lives there), `ladder/js`, `bench-js` and `stress/js-gc`. No real-world C suite was among them, because no shared compiler code changed.

**r3147 failed.** `npm run gate -- checkpoint --base origin/main --suites test/apps/js,ladder/js,bench-js,stress/js-gc,test/tools/gate` on e3ec057 ran 217 items in 57.7 minutes, of which about 35 were spent waiting for bling, whose cores another ticket held. Everything passed except `test/apps/js` on both architectures: `checks-off: 3 failed (378 passed)`, and no `checks-on` record at all, because the one-job runner of the time stopped after the first mode failed. The three failures were tests that count every program in the corpus:

```text
tjs.test.ts      random arguments: every integer function of the corpus …    77 !== 70
generic.test.ts  coverage of the corpus …        actual: [ 320, 77, 108 ], expected: [ 294, 70, 98 ]
generic.test.ts  generic versions in tjs give what the ign interpreter gives …   108 !== 98
```

Adding `numbers.js` to the corpus added 26 functions, 7 of them integer functions with an int32 version and 10 with a generic version. Neither tier 0 nor tier 1 had run these files, because they are not number tests. The fix, 56cc89f, updated the three counts; `node --conditions=ctk-source --test --test-name-pattern 'random arguments|generic versions in tjs give|coverage of the corpus' test/tjs.test.ts test/generic.test.ts` passed in 32 s with checks off and 2:24 with checks on. No compiled code changed, so the r3182 timing stood.

Two merges of `main` followed, each with a consequence for this branch:

- **#56 (per-file workspace tests, c2ead36).** It recorded the planner's expected plans (`tools/gate/test/fixtures/plans.json`) before #50's suite sizes landed on `main`. Both PRs passed alone, the merge had no textual conflict, and `main` then failed its own `plans.test.ts`. GitHub Actions on `main` shows it: run 48419816246 on c2ead36 and run 48429505849 on 82502c2 both failed with `not ok 125 - the planner's plans are the recorded ones (fixtures/plans.json)`. This branch regenerated the file (`npm run -w tools/gate plans:update`: `19 cases, 131 families`) in 194d7ac, so the failure on `main` ended with #54's merge; the test passes on 142696c (run for this report: `pass 2`).
- **#55 (trace-repl, 82502c2).** One conflict in `whole.ts`: main's `Refusal` now carries the refused op's location (`refuse(v, why)`), and this branch's `wholeFunction` takes the number types; the resolution kept both. And `stages` recorded each function's `f#call`, which on this branch is the adapter. 46ab6af makes it record `f#direct` when a function has one and skip the adapter's steps. `stages.test.ts` had asserted main's code for `point` (a `generic_binary` at offset 21 and a call of `GenericAdd` at 24 that `inline` removes); it now finds `float64_mul` / `f64.mul` at 21, reads the inlined-builtin case from the top level's `LdaGlobal` (LoadGlobal inlined, 9 → 54 ops), and its share of sited ops is 82 %, so its bound became 75 %. 2f7b1cb set test/apps/js's expected counts to 388/387.

**r3188 passed** on 8febad1 (tree 83b598df), with the suites the plan named after #56 (which now also include the type-checks): `checkpoint --base origin/main --suites test/apps/js,typecheck/apps/js,test/tools/gate,typecheck/tools/gate,ladder/js,bench-js,stress/js-gc`, 341 items in 13.4 minutes: test/apps/js 381/380 (1 skipped) on uu and bling, test/tools/gate 266, the type-checks, `ladder/js` (interp 7, mid, Wasm and native 3 each, with 4 known failures each, both architectures), `bench-js` 13 × 6, `stress/js-gc` 90.

**r3200**, the same checkpoint on the final head ce878da after #55's merge, and GitHub Actions run 48433335492 on the same head, were still running when #54 was merged at 23:55:52Z. The last completed verdict at the moment of merging was therefore r3188, on the tree before #55 was merged in. r3200 has since finished: `npm run gate -- status r3200` reports `PASS after 12.9 min checkpoint ctk-js-013/numbers on 5067543afbaed66b (r3200)`, 344 items run and 1 already proven, and its ledger `345 required items: 321 passed, 24 known failures (suites that allow them)`. At the time of writing, the Actions run's `test` job was still in progress (its `gb-firmware` job had passed), and so was the Actions run on `main`'s 142696c. Codex reviewed ce878da on request and found no major issues.

Against the playbook's budgets: tier 1 met 5 minutes after narrowing (6:08, then 4:57); the checkpoint met 15 minutes when it did not queue (13.4 and 12.9 minutes) and took 57.7 when it did.

### 10.7 The findings and the corrections

The diary's last section, "Playbook findings", lists ten. The playbook's change log on `main` has four entries; the corrections, with the finding behind each:

| # | finding | correction in the playbook |
|---|---|---|
| 1 | `npm run js -w apps/js -- mid bench/mandel.js point -O` printed `not compiled: main: … ctx_new is outside the number world`: `mid` showed CTK-JS-002's mixed-mode module, which refuses any program with a context | §4.2 and §5: `tjs\|mid\|asm FILE [FUNCTION] --whole [-O]`, and the kernels' listings in `tools/bench-js/out/js/` (they carry their `const N`) |
| 2 | timing through gated worked as written; where results land was not said | §5: results in `tools/bench-js/out/results/` (ignored by git) belong in the ticket's `sources/`; `--builds node,node-sparkplug,ours,ours-wasm` keeps a speed ticket's run short; bling's commands |
| 3 | `npm run corpus -- NAME` captured every program | fixed in the tool; §4.1 says it captures only the programs named |
| 4 | the tier-1 template ran one checks mode, named `CTK_JS_ENGINES` (no test read it), and passed `jobs` nowhere | the template runs both modes in one `bash -c`, selects with `CTK_JS_WHOLE_ENGINES`/`CTK_JS_WHOLE_PROGRAMS`, and passes `--test-concurrency=$CTK_TEST_JOBS` |
| 5 | tier 1 missed its budget: 6:08 | §1 gains the cost of a whole program under `TK_CHECKS` (about 14 s against 4 s); §4.3 says how to size a selection from it |
| 6 | a ticket suite is one item in the gate's database, so it records no per-file times | §4.3: measure per-file times locally, or use the script form for the per-file runner |
| 7 | reverting a planted fault right after `submitted` is safe | §4.3 says so |
| 8 | two PRs that each pass broke `plans.json` together | §4.6: merge main before the checkpoint, run `plans:update` when `.gate.d/` changed on either side |
| 9 | the gcd slowdown was found only by the after timing; the census counts calls, not the instructions of an inline expansion | §5: read each kernel's hot-loop machine code (`asm … --whole`) before the after run |
| 10 | a new corpus program changes counts in tests that are not the ticket's (r3147) | §4.1: grep the workspace's tests for what enumerates the corpus and run those at tier 0 |

The diary also folded in CTK-JS-014's findings from its own application of the playbook: principle 4 became "compile once, run once" (a property every corpus program must have goes into the loop that already runs each program); the stress suite gained `CTK_JS_GC_PROGRAMS`, since its engine selector alone left the whole corpus's compile as a fixed cost; a new ticket suite's `minutes` should come from the laptop's time (CTK-JS-014's first run took 9:05 without it); and a suite that captures against node needs `fetch: ['node-22.23.5']` and `bench/**` among its inputs. And after #56, the ticket verified locally that a ticket's suite can use the new per-file runner through a `package.json` script (`node ../../tools/gate/node-tests.ts --list-items --script test:numbers` listed 5 items, and two run through `GATED_ITEMS` passed), and wrote that form into §4.3.

Finding 10 is the one with a measurable price. The three tests took 32 seconds to run at tier 0; their failure at the checkpoint cost a 58-minute request and a second checkpoint. The rule the playbook now states is concrete enough to apply mechanically: `grep -ln "PROGRAMS\|corpus" test/*.ts`.

## 11. What is open

- **gcd on x86-64.** A range test and a plain truncation in `float64_mod`'s inline integer test would remove the NaN, low and high branches; the slowdown (508 → 611 ms) stands until then.
- **int32 speculation** for collatz and gcd: CTK-JS-014, as CTK-JS-012's S1 (profiles from the ign interpreter) and S2 (guarded regions, int32 with overflow guards). CTK-JS-014 starts its guarded-region code now that CTK-JS-013 has merged.
- **Numbers through properties and elements, and calls of escaping closures**: CTK-JS-007 (map-specialized access, S6; elements kinds and double fields, S8) and CTK-JS-014's S4 (call-target guards). strbuild, numstr, closures and strsearch are where these show.
- **`2 * zr` as `zr + zr`**: the one difference from TurboFan left in `point`.
- **BigInt** (CTK-JS-006) changes the rules of section 3; the test of section 3.1 will fail first.
- **x86-64 and callee-saved XMM registers.** The gcd listing shows a double spilled for the whole loop because it is live across a cold call. CTK-JS-012 assigns such a toolkit change to S3 or S4 "if measurement shows spills around calls"; this ticket's listing is such a measurement.
- **Code size.** Every function now has an adapter and a direct entry; the design's §7 says module sizes would be reported if they grew notably, and the diary reports none.
- **CI on the final head.** Actions run 48433335492 had not finished when this report was written.

## 12. Observations for a reviewer

- The closed-function analysis is the one place where a wrong answer would silently change program output (an unboxed parameter reached through an untyped path). The aborting adapter turns that into a trap, but only for calls through the function table; the analysis's refusals are tested in `numbers-types.test.ts` (`generic`, `twice`, `optional`'s missing argument), and numbers.js includes an escaping function also called directly.
- The int32 counter rule accepts `x < m` only for an `m` whose type is int32 and `x <= c` only for a constant `c < 2^31 − 1`. `numbers.js`'s `top` tests counters at 2147483640 with `i < m` for m = 2147483647 and `j <= 2147483646`.
- The truncated-sum rule depends on a depth bound of 4 so that the exact sum stays below 2^35; a deeper chain is typed as a double, which is correct and slower.
- Every function's entry still loads its closure's context even when nothing uses it (`%34` in section 7.1). It costs one load per call; mid's optimizer does not remove it.
- `collatz`'s counter `k` stays a double because `k++` has no dominating bound. A rule for counters that only increase from 0 by 1 inside a loop that terminates is not a proof of int32 range on its own (the loop may run more than 2^31 times), so the profile is the right place for it too.

## 13. Key points

- JavaScript's arithmetic and bitwise operators give a Number or an int32 whatever their operands are, once BigInt is excluded; apps/js excludes it and a test pins that assumption.
- A whole program knows every caller of a function whose closure is only stored and called; the join of its call sites' argument types is a sound type for its parameters.
- An optimistic fixed point (everything starts at ⊥ and only rises) types loop phis by their actual inputs; a pessimistic start would leave every loop variable tagged.
- Two int32 rules are proofs, not guesses: an increment under a dominating `< m` cannot overflow, and a sum whose every use truncates is the wrapped sum.
- A second entry per function, `f#direct`, carries unboxed values across calls; the uniform `f#call` stays in the function table, and for a closed function with unboxed parameters it aborts so that an analysis error cannot print a wrong number.
- Boxing at the use, once per block, removes allocations from loops without a box-sinking pass; in mandel the program's only box is the value it prints.
- Pure float operations let mid's existing value numbering merge the repeated products, as TurboFan's does; no new optimization was needed for that.
- The same inline test can be cheap on one architecture and expensive on another: `i32.trunc_sat_f64_s` is one `fcvtzs` on AArch64 and three branches around `cvttsd2si` on x86-64, which made gcd slower on uu and faster on bling.
- The playbook's cheap tiers caught both planted faults in seconds; the expensive tier caught what no tier below it ran, the tests that count the corpus, and the playbook now names them.

## Sources

- Pull request: `gh pr view 54 --repo go-go-golems/compiler-toolkit` (title, description, head `ctk-js/test-playbook`, merge commit 142696c at 2026-12-09T23:55:52Z); `gh api repos/go-go-golems/compiler-toolkit/issues/54/comments` (Codex review of ce878da: no major issues); `gh run view 48433335492` (in progress at the time of writing); `gh run view 48419816246|48429505849 --log-failed` (main's `plans.test.ts` failures).
- Repository: `git log 142696c^1..142696c^2` (22 commits, 4 merges), `git diff --stat 142696c^1 142696c` (59 files, +12,571 −85; without `ttmp/` 26 files, +3,503 −85); diffs of `apps/js/src/{numbers,whole,tjs,stages}.ts`, `apps/js/runtime/generic.rtq`, `apps/js/test/{numbers-builtins,numbers-types,numbers-code,generic-builtins,whole,generic,tjs}.test.ts`, `apps/js/tools/capture-corpus.ts`, `apps/js/corpus/numbers.js`; `tools/gate/docs/playbook-feature-tests.md` on `main` and its diff from its first version d424fba.
- Ticket `ttmp/2026/12/09/CTK-JS-013--apps-js-numbers-without-a-profile-fast-paths-in-the-generic-builtins-direct-calls-unboxed-doubles-no-heap-numbers/`: `index.md`, `design-doc/01-numbers-without-a-profile-fast-paths-direct-calls-unboxed-doubles.md` (§1–§7), `log/01-diary.md` steps 1–8 and "Playbook findings" (the source of every attributed measurement, failure and gate result not run for this report), `gate/45-numbers.ts`, `scripts/01-kernel-census.ts`, `02-trace-compare.js`, `03-trace-capture.sh`, `sources/ctk-js-013-{uu,bling}-{before,after}.{md,state.txt}`, `sources/ctk-js-013-census-{main,branch}.txt`.
- CTK-JS-012's design, branch `origin/ctk-js-012/speed-design` (c842dd0; not on `main`): design-doc/01 §1, §2.4, §2.5, §7.1, §10 and §10.1.
- `apps/js/docs/trace-repl.md` on `main` (PR #55), §5–§7.
- Outputs run for this report, read-only, in a scratch copy of 142696c (`git archive`, with the js-013 worktree's `node_modules` and its benchmark listings) under `/tmp/claude-1000/s/183685462892/scratchpad/report54/`: `mid … mandel-2.listing point --whole -O`, `mid … gcd-100.listing gcd --whole -O`, `mid … collatz-50.listing steps --whole -O`, `tjs … mandel-2.listing [point] --whole`, `asm … gcd-100.listing gcd#direct --whole` (x86-64), the same function for `a64` through a scratch script calling `compileMid`, `run corpus/numbers.listing --whole --engine wasm --check` (with and without the planted ToInt32 fault, reverted after), `node --test` of the three new number test files (11 of 11), `node --test test/plans.test.ts` in tools/gate (2 of 2), `npm run gate -- status r3200 r3188 r3147 r3099 r3144 r3128` and `ledger r3200`. No timed run was made. trace-repl was not rerun; its tables are the diary's.
