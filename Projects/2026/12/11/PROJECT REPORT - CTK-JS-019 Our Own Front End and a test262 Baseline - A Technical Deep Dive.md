---
title: "CTK-JS-019: apps/js's own front end (source to V8 12.4 bytecode) and a test262 baseline"
aliases:
  - CTK-JS-019 report
  - apps/js front end report
date: 2026-12-11
created: 2026-12-11
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-019
branch: ctk-js-019/front-end
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/78
tickets: [CTK-JS-019]
tags: [compiler-toolkit, javascript, front-end, bytecode, test262, project-report]
status: active
---

# CTK-JS-019: our own front end, and a test262 baseline

Until this ticket, apps/js could not read JavaScript. Every program reached the engine as **V8's bytecode**: node 22.23.5
ran the program with `--print-bytecode`, and apps/js parsed the printed listing back into instructions. That made the
engine faithful to V8 by construction, but it had three costs. Node had to be present for every program. A function was
only available if node happened to compile it during the run (lazy compilation leaves uncalled functions out). And
several constants (non-integral numbers, long strings, object-literal boilerplates) are not in the listing at all, so
`source.ts` recovered them from the source text by matching candidates.

CTK-JS-019 (roadmap step 12) adds a **front end of our own**. It takes source text through acorn's syntax tree, a scope
analysis and a bytecode generator modelled on V8's `BytecodeGenerator`, and produces the same `Program` the listing
importer produces. Everything downstream is unchanged: ign's interpreter, tjs, mid and the native backend. The ticket also
adds a **test262 baseline**, so that the front end's coverage is a number that can only go up.

> [!summary]
> - `npm run js -- run prog.js --whole --engine native` now compiles a program from source with no node in the loop.
>   Every function is compiled, and every constant is exact.
> - What ign cannot run (generators, async functions, classes, `with`, direct eval, BigInt, …) is refused **per
>   function**, with a reason. The rest of the program still runs.
> - Programs compiled by the front end print node's output: the corpus (56/56 on ign, 55/56 native), the package ladder (7/7 on both,
>   React included) and the 11 real programs (11/11 native).
> - test262 `language/`: of the tests that execute, **5,416 of 13,957 pass on ign (38.8%)** and **632 of 1,748 in the
>   native sample (36.2%)**. The totals, 9,688 of 18,229 and 1,163 of 2,279, include syntax-error tests that acorn
>   decides.
>   Classes and generators account for 6,900 of the failures.

## 1. Vocabulary

| Term | Meaning here |
|---|---|
| **listing** | the text node prints with `--print-bytecode`: one block per function compiled, with its bytecodes, constant pool and handler table |
| **ign** | apps/js's bytecode interpreter: V8 12.4's bytecode translated to SSA, evaluated over the host's values |
| **whole program** | the compile of every function, the runtime (written in rtq) and a heap image into one module, run natively or as Wasm |
| **register operand** | V8 encodes `r0` as -7 (`rN` = -7-N); `a0` is 3 (the receiver at 2); `<context>` is -1 and `<closure>` -2 |
| **context slot** | a variable a closure captures lives in a heap-allocated context, not a register; slots start at index 2 |
| **TDZ** | the temporal dead zone: a `let` read before its declaration runs throws; V8 stores *the hole* and checks for it |
| **refusal** | a `FrontEndError` raised while compiling a function; the function is left out and its closure becomes a stub that names why |

## 2. Why the bytecode, and not something of our own

The first design decision (D2 in the ticket's design doc) is that the front end produces **V8's bytecode**, byte for
byte in V8's encoding, and not a simpler IR of our own. Everything apps/js has built since CTK-JS-001 reads that bytecode:

- the translator to SSA (`translate.ts`), which reads handler tables, register files and feedback slots;
- the speculation layer, which keys profiles by feedback slot and recognises callees by immutable context loads;
- `trace-repl`, which joins our compile stages with V8's own records by the SHA-256 of the bytecode.

A new IR would have meant a second path through all of that. Emitting the same bytecode means the front end is
*checked* by everything that already exists: the assembler decodes what it encoded with the importer's own decoder, and
runs the same `verifyFunction` an imported function passes. It also means a function compiled both ways can be
compared, instruction by instruction, as a diagnostic.

The **checking rule** is not bytecode equality. The gate never asks for identical bytecode, only for node's output. For
`sum` in the example below, V8 uses 64 instructions in 13 registers and we use 71 in 14, and both print the same thing.

## 3. The pipeline

```mermaid
flowchart LR
  src[source text] --> acorn[acorn: ESTree]
  acorn --> scopes[scopes.ts: declare, resolve, allocate]
  scopes --> gen[generate.ts: one FunctionGenerator per function]
  gen --> asm[assembler.ts: layout, encode, decode, verify]
  asm --> prog[Program: functions by address]
  prog --> ign[translate: ign SSA]
  ign --> interp[interpreter]
  ign --> whole[compileWhole: tjs, mid, native or Wasm]
  style prog fill:#dfe
  style gen fill:#eef
```

### 3.1 Scopes

`scopes.ts` walks the tree twice. The first walk **declares**: `var` and function declarations are hoisted to the
function scope (with Annex B.3.3's function-in-block rule), while `let`, `const` and `class` go into their block. The
second walk **resolves** each identifier to a `Variable`, or to `null` for a global. Then it **allocates**:

- a variable an inner function reads gets a **context slot** (from index 2, since slots 0 and 1 hold the scope info
  and the previous context);
- a parameter that stays local keeps its argument operand;
- everything else gets a register.

Two facts recorded here matter later. `holeChecks` marks the reads that may happen before initialisation, so the
generator emits `ThrowReferenceErrorIfHole` only where it is needed. `assigned` marks bindings ever written after their
declaration. A never-reassigned `const f = function…` is loaded with `LdaImmutableCurrentContextSlot`, which is exactly
the signal `speculate.ts` uses to treat a callee as known.

### 3.2 The generator

`generate.ts` has one `FunctionGenerator` per function, following V8's `BytecodeGenerator`. Its structure mirrors
V8's: a prologue (create the function context, copy captured parameters into it, set up `this`, `arguments` and the
callee, run parameter defaults and patterns, initialise lexical bindings to the hole, hoist function declarations), then
statements, then an implicit `return undefined`.

The parts that took the most care are the ones where JavaScript's semantics are intricate:

- **Per-iteration bindings.** `for (let i …)` creates a fresh binding for each iteration. When `i` is captured, V8
  copies the context at the end of each iteration (`copyIteration`). Without this, `fs.push(() => i)` in a loop
  prints `3,3,3` instead of `0,1,2`.
- **try/finally.** V8 lowers `finally` with two registers, a *token* and a *result*. Each way out of the `try` block
  (fall-through, `return`, `break`, `continue`, a throw) is a **deferred command** with its own token. The finally
  block runs once and then dispatches on the token with `SwitchOnSmiNoFeedback`: token -1 falls through, token 0
  rethrows, the others jump to their targets. A `break` out of three nested `try/finally` blocks visits all three.
- **for-of and iterator closing.** The loop keeps a `done` flag and wraps the body in a try/finally that calls the
  iterator's `return()` unless `done` is set. `break` simply leaves `done` false, and the finally closes the iterator.
- **Destructuring order.** ECMAScript evaluates the *target* reference before it steps the iterator or reads the
  property: in `[o[f()]] = it`, `f()` runs before `it.next()`. test262 caught that we did it the other way round; the
  fix is a `prepare(target)` step that evaluates the reference and returns the store to run later.

### 3.3 The assembler

`assembler.ts` collects instructions with symbolic labels, then lays them out. A jump's operand width depends on its
distance, and its distance depends on the widths of the instructions in between. So the layout iterates: start with
every jump narrow, widen any that does not fit (a `Wide` or `ExtraWide` prefix), and repeat until nothing changes. The
encoded bytes are then decoded with `decodeAll`, and checked by `verifyFunction`, exactly as an imported function is.
A function's key is its name and the SHA-256 of its bytes, the same key profiles use.

## 4. A worked example

```js
function sum(xs) {
  let total = 0;
  for (const x of xs) total += x;
  return total;
}
```

`npm run js -- bytecode ex.js sum` prints our bytecode. The start of the for-of loop:

```
     7  GetIterator r2, [0], [1]                  xs[Symbol.iterator]()
    11  Star3                                     the iterator
    12  GetNamedProperty r3, [0], [2]             its next method
    16  Star4
    17  LdaFalse
    18  Star5                                     done = false
    22  LdaTrue
    23  Star5                                     done = true while next() runs
    24  CallProperty0 r4, r3, [3]                 iterator.next()
    29  JumpIfJSReceiver [7]  -> 36
    31  CallRuntime [ThrowIteratorResultNotAnObject], r6-r6
    36  GetNamedProperty r6, [1], [4]             result.done
    40  JumpIfToBooleanTrue [25]  -> 65
    ...
    61  JumpLoop [39], [1], [7]  -> 22
    65  LdaSmi [-1]                               fall-through token for the finally
```

Three details are worth noticing. The `done` flag is set to true *before* `next()` is called, so that if `next()`
throws, the finally does not call `return()` on a broken iterator, which is what the specification requires. The
token `-1` at offset 65 is the fall-through deferred command of §3.2. And the operands in brackets are feedback slots,
allocated as V8 allocates them, so a profile recorded on this bytecode has the same shape as one recorded on V8's.

## 5. Refusals: a function at a time

ign has no bytecode for generators, async functions or classes; nor does the compiled runtime support `with`, direct
`eval`, or BigInt. The front end does not fail on such a program. It refuses **the function** that contains the
construct (D6). The function is left out of the program, and its closure becomes a stub named
`gen (not compiled: a generator function)`. Calling that stub raises an error that carries the reason.

This decision is what makes the ladder and test262 informative. A bundle of a real package has hundreds of functions,
and one generator in a corner should not hide whether the other 300 work. test262's summary counts the reasons
directly, so the list of failures is a ranked to-do list (§7).

One refusal from the first design was reversed during implementation (D7). The plan was to refuse a function with its
own `"use strict"` inside a sloppy program. But esbuild bundles put `"use strict"` into nearly every module function,
so the ladder would have lost most of its code. Such functions are now compiled in the program's mode, as the listing
path already did. This costs test262 34 tests about the `this` of a strict function in a sloppy script, a precise and
cheap follow-up (a per-function mode in ign).

## 6. Results

| Check | ign | native |
|---|---|---|
| corpus (`tools/front-check.ts`, gate suite `front/js`) | 56 / 56 | 55 / 56 |
| package ladder (columns `front`, `front-native`) | 7 / 7 | 7 / 7 |
| real programs (bench-js build `ours-front`) | | 11 / 11 |
| test262 `language/`, all | 9,688 / 18,229 (53.1%) | 1,163 / 2,279 (51.0%, sample) |
| **test262 `language/`, the tests that execute** | **5,416 / 13,957 (38.8%)** | **632 / 1,748 (36.2%, sample)** |

The last two rows differ by the *parse-negative* tests, which ask only that a text be rejected with a `SyntaxError`.
All 4,272 of them pass on ign, because acorn rejects the text before any of our code runs. The native column records
its 531 as passed without compiling anything. The row of tests that execute is the one that measures the front end.

The native corpus failure is `conversions.js`, which uses BigInt; the compiled runtime has none, and the listing path
does not compile it whole either. The ladder runs ms, fast-deep-equal, cookie, semver, picomatch, acorn and React's
`renderToString`. The real programs are five Octane benchmarks (richards, deltablue, navier-stokes, splay, crypto),
acorn parsing its own source, React server rendering, three package workloads and a startup program. They compile from
source in 13–77 s each.

### 6.1 test262 per area (ign, totals)

| Area | Pass | Total | |
|---|---:|---:|---:|
| asi, keywords, punctuators, (future) reserved words, import | 225 | 225 | 100% |
| block-scope | 144 | 145 | 99.3% |
| types | 104 | 113 | 92.0% |
| literals | 489 | 536 | 91.2% |
| identifiers | 208 | 268 | 77.6% |
| function-code | 130 | 217 | 59.9% |
| expressions | 4,812 | 8,911 | 54.0% |
| statements | 3,212 | 6,879 | 46.7% |
| arguments-object | 59 | 203 | 29.1% |
| eval-code | 40 | 295 | 13.6% |

## 7. What is out of reach, and why

The failures on ign, counted by reason, are almost entirely constructs ign does not have yet:

| Reason | Tests | Why |
|---|---:|---|
| a class | 5,517 | ign has no class bytecodes (`DefineClass`, private names, `super`) |
| a generator function | 1,400 | no `SuspendGenerator`/`ResumeGenerator` in ign |
| a direct eval | 553 | eval would need the front end at run time, with the caller's scopes |
| a with statement | 258 | object environment records are not in ign |
| a BigInt literal | 167 | no BigInt in the runtime |
| `import.meta`, `import()` | 137 | no modules |
| tagged templates, `using`, mapped arguments, super, new.target | 146 | not in ign yet |
| real failures | ~280 | per-function strictness (34), indirect eval's global declarations, `arguments` details, tail calls |

Two directories, `expressions/class` and `statements/class`, hold most of the class tests. Supporting classes and
generators in ign is therefore worth up to 6,900 tests (each is counted under the first thing that stopped it): the order of the follow-ups is decided by this table.

Natively, 632 of the 655 sampled tests that execute and pass on ign also pass. The 23 that fail:

- 7 hit a runtime abort ("a feature this build does not support yet");
- 5 call `eval`, which the compiled runtime does not have;
- 3 use typed arrays the runtime lacks;
- 4 fail an assertion;
- 2 do not compile (`bit_constant has no mid value`, a lowering bug);
- 2 use regular expressions with the `u` flag.

The ticket's `scripts/04-test262-failures.mjs` gives these counts from a run's records, and `scripts/08-test262-what-passes.py` the split in §6.

## 8. What test262 found

The corpus and the ladder (on ign) passed before test262 ran. test262 still found five real bugs in its first full run
(the real programs and the native ladder first ran after the fixes):

1. **Accessor pairs.** `{ get x() {}, set x(v) {} }` defines the setter with `DefineAccessorPropertyUnchecked(o, x,
   null, setter)`. ign passed `get: undefined` and erased the getter. The fix leaves the null half alone, except when
   the property is still a boilerplate's placeholder. The corpus caught the first version of the fix: `inspect.js`
   printed `[Getter/Setter]` for a getter alone.
2. **Destructuring target order** (§3.2).
3. **Compound assignment on a null base.** `base[prop()] *= expr()` must throw TypeError for a null base *before*
   converting the key, and must convert the key once for both the read and the write.
4. **`return` at the top of a script** must be a SyntaxError. Our parser options allow it, for the corpus drivers;
   test262 compiles with `{ script: true }`.
5. **`using` declarations** parsed but were compiled as `let`. They are refused now.

## 9. The test262 harness

`tools/test262.ts` fetches test262 at a pinned commit (380d42b73e4b), never vendored. The first plan was GitHub's
archive of the commit, checked by its SHA-256. The download stalled at 5.8 MB after two minutes, so the fetch became a
shallow, sparse git fetch (`--depth 1 --filter=blob:none` of `harness/`, `test/language/` and `LICENSE`, about 55 s).
An archive's hash cannot pin a checkout, so the pin is a SHA-256 over the sorted lines `<path> <sha256 of the file>`.

Two engineering problems shaped the runner:

- **ign runs on the host's objects.** A test that replaces `Array.prototype[Symbol.iterator]` changes the worker
  process for every test after it, and for the runner itself (the first symptom was `msg.paths is not iterable` in
  the worker's own message handling). Each worker snapshots the host's built-ins, using index loops only so the
  snapshot cannot be fooled by what it guards, and exits after any test that changed them. The parent then respawns
  it and requeues the rest.
- **A whole compile costs 20–35 s,** whatever the program, because the runtime is part of every program. Native runs
  batches of 40 tests as one program (each test a function, its outcome printed), split in halves when a batch does not
  compile. Even so, all ~9,600 tests that pass on ign would take hours of CPU. Native therefore runs **every eighth
  test**: 2,279 items, about 7 minutes at 7 jobs. `--native-every 1` runs them all.

## 10. Testing, and what it cost

The brief asked to "move swiftly with targeted tests … assessing midcourse how well the testing is going". The diary
records the cost at each step:

| Check | Wall time | Found |
|---|---|---|
| corpus on ign | 3 s per run | the empty-argument-list spread bug (29 failures, one cause), natives syntax, `[...x]` |
| corpus native | 3 min, once | nothing new (one expected BigInt failure) |
| ladder front column | 8 s (ign), 3.5 min (native) | nothing: right first time |
| test262 subsets | 13–36 s | five real bugs (§8) |
| test262 full, ign | 3 min | the baseline, the bug list |
| test262 full native, unsampled | ~25 min, abandoned | that a whole compile has a 20 s floor |
| real programs | 2.5 min | nothing: right first time |

Two lessons are recorded in the diary. test262 found the most bugs per minute; the corpus found the bugs that break
everything. And a long run should be judged by its throughput after its first minutes, not waited on: the abandoned
native run would have shown its rate at minute five. It had executed 392 tests in 57 worker-minutes, partly because of a
grouping bug that gave some tests a compile each.

## 11. The gate

`.gate.d/46-js-front-end.ts` adds two suites and a fetch:

- `front/js` expects ign 56 and native 55;
- `test262/js` expects ign 9,688 and native 1,163, failures allowed (a baseline whose count must not fall);
- `js-test262` is the pinned fetch.

`ladder/js` gains the keys `front` and `front-native` (7 each), and `bench-js-programs` gains `ours-front` (11). Both
new suites join `test` only. A first version also joined `checkpoint`, since a join to `test` does not carry over, but
that took a checkpoint past tools/gate's bound on its share of a `pr` (`plan.test`). A narrowed checkpoint names them
instead.

**Verdict.** The change reaches no shared compiler code, so the final verdict is a narrowed checkpoint, x86-64 only and
native only, to keep testing minimal. AArch64 was not run.

- **r4321:** 646 of 650 items passed: `test/apps/js`, the ladder with both front columns, `bench-js` and
  `bench-js-programs` with `ours-front`, `stress/js-gc` and `front/js`. The 3 failures were gate-configuration slips:
  the recorded plans, that checkpoint join, and the pin file missing from `test262/js`'s declared inputs.
- **r4494, the final verdict, passed:** it reran only those two suites after the fix; `test/tools/gate` and `test262/js` passed. On uu, test262 gave **ign 9,688** and
  **native 1,163**, exactly the laptop's counts.

The gate's failures in this ticket were undeclared inputs, a test's list of builds, recorded plans and one fetch that
GitHub cut off. None was in the front end.

## 12. What comes next

1. Generators and async functions in ign: suspend and resume, about 1,400 tests.
2. Classes and `super`: about 5,500 tests.
3. A per-function strict mode in ign.
4. Eval: direct eval through the front end with the caller's scopes, and indirect eval against ign's globals.
5. Native: `eval`, typed arrays, the regexp `u` flag, the runtime aborts, the `bit_constant` lowering failure.
6. test262 `built-ins/`, which would measure the runtime library rather than the front end.

## 13. Where to look

- Front end: `apps/js/src/front/{scopes,generate,assembler}.ts`
- Checks: `apps/js/tools/front-check.ts`, `apps/js/tools/test262.ts`, `apps/js/test/front.test.ts`, the ladder's front
  columns in `apps/js/ladder/ladder.ts`, bench-js's `ours-front` in `tools/bench-js/js.ts`
- Gate: `.gate.d/46-js-front-end.ts`
- Ticket: `ttmp/2026/12/11/CTK-JS-019--apps-js-our-own-front-end-scanner-parser-scopes-bytecode-generator-and-a-test262-baseline/`
  (design doc, diary, `sources/test262-baseline-380d42b73e4b.json`)
- PR: https://github.com/go-go-golems/compiler-toolkit/pull/78
