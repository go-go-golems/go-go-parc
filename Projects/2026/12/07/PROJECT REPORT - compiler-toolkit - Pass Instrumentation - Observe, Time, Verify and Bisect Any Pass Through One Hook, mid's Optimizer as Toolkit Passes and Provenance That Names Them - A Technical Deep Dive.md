---
title: "Pass instrumentation: observe, time, verify and bisect any pass through one hook, mid's optimizer as toolkit passes, and provenance that names them"
aliases:
  - PR #25 compiler-toolkit
  - CTK-027
  - tk.instrument
  - ctk pass instrumentation
  - toolkit instruments
tags: [project, compilers, toolkit, instrumentation, provenance, optimizer, debugging, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/instrument
branch: ctk-027/instrument (head 02b1e7d; code at 1f2dcf6), against main at 0f36cec
pull_requests: ["#25 (CTK-027; open)"]
tickets: [CTK-027, CTK-026, CTK-015]
code_revisions: [2591d78, 1f2dcf6, c0be906]
related:
  - "[[PROJECT REPORT - compiler-toolkit - The Compiler Workbench - SQLite and Doom Compiled in the Browser, Every Pass Traced, One 6 MB Page With No Backend - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Doom Off the Page Thread and a Profiler in the Compiler - Melts That Froze the Page 1.17 s, -fprofile on Every Engine, C Names for callgrind and gdb - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
---

# Pass instrumentation in the toolkit

The [[PROJECT REPORT - compiler-toolkit - The Compiler Workbench - SQLite and Doom Compiled in the Browser, Every Pass Traced, One 6 MB Page With No Backend - A Technical Deep Dive|PR #21 report]] described the compiler workbench, a single HTML page that compiles C with ctk-c in the browser and shows a function's IR after every optimizer pass. To get those snapshots, PR #21 added an `observe` callback to each place that runs passes: one in mid's optimizer, one in ctk-c's driver, one in each native backend, one in the Wasm emitter. The user then asked how this worked: "how does the observe work? could we do like a middleware pattern? or would that just be muddying the waters". Then: "ok, add a new ticket for instrumentation".

This report covers **PR #25 (CTK-027)**, the answer. The toolkit now has one hook around every pass application, rule set, lowering and stage: `tk.instrument({ before, after }, f)`. An *instrument* observes a step and may skip it, but never changes the IR. Six built-in instruments sit on that hook: `trace`, `time`, `verify`, `skip`, `only` and `fuel`. They are the toolkit's versions of LLVM's `-print-after-all`, `-time-passes`, `-verify-each` and `-opt-bisect-limit`. For the hook to see anything in ctk-c, mid's optimizer, ctk-c's stages and the backends' remaining hand-written steps had to become toolkit passes and stages. That change also fixes provenance. Before, the toolkit's record of who made each value credited every optimizer change to `user`. Now it names the pass.

> [!summary]
> - **The answer to "middleware or not" is a restricted middleware.** An instrument has the shape of middleware: hooks wrapped around each step, installed in a nested scope, composable in a list. It does not have middleware's power to rewrite. Its one control is to skip a pass, which is what bisection needs, and skipping only produces a shorter pipeline that could also have been written by hand. Everything else is observation. So the pipeline that runs is still the pipeline in the source, minus the passes an instrument skipped.
> - **One function does the work.** Every `Pass.applyTo` (once per function, or once per module for module passes), `Lowering.run`, `tk.stage` and stage-graph node goes through `step()` in `packages/toolkit/src/instrument.ts`. That is the place where the toolkit already pushed the *actor*, the name that provenance records. With no instrument installed, `step()` checks one array's length and then does what it did before.
> - **Provenance now names passes.** For a three-line C program whose loop ctk-c inlines into `main`, the histories of `main`'s values went from `20 created by build, 15 created by user, 6 user: …` to `20 created by lower, 14 created by inline, 4 simplify: …, 2 inline: …, 1 created by simplify`. In the workbench's Lineage view, a `vfprintf` call that read `created by user; user: moved to exit9.r316; user: attr func set` now reads `created by inline; simplify: moved to exit9.r316; dead: attr func set`.
> - **The output did not change, and unused instrumentation costs nothing measurable.** Before and after produce the same Wasm bytes for SQLite's sqltest and Doom, and for speedtest1 across the PR's two code commits. The cost measurements were taken on the laptop and are rough. Unused instrumentation shows no difference above a noise of up to 50% between runs. Tracing every function of Doom (14,051 trace steps) costs about 6–9%. The precise measurement on uu was cancelled after it had waited 50 minutes for the timing lock.

Section 1 gives the results. Section 2 defines the terms the rest of the report depends on. Section 3 answers the user's question in depth, and section 4 compares the design with LLVM and MLIR. Sections 5 and 6 describe `step()` and the places that call it. Sections 7 and 8 describe the users that moved onto it: mid's optimizer, then ctk-c, the backends and the workbench. Section 9 is provenance before and after, section 10 the trace instrument, and section 11 bisection, including a subtlety of `fuel` found while writing this report. Section 12 covers cost, section 13 identical output, section 14 what was deleted, and section 15 how this serves the toolkit's goal. The report ends with what failed, open questions, next steps, key points, and the places where the sources disagree.

## 1. The results

PR #25 has six commits on top of main at 0f36cec (the merge of PR #21): the toolkit half (2591d78); mid, ctk-c, the backends and the workbench moved over (1f2dcf6); a scripts commit (c0be906); and three diary commits. Outside the ticket folder it changes 26 files, with 1,341 insertions and 325 deletions. The largest pieces are the new `instrument.ts` (418 lines), its tests (282 lines) and the guide, whose new section 14 and renumbering account for 245 changed lines.

| measure | before (0f36cec) | after (PR #25) | record |
|---|---|---|---|
| history entries of `main`'s values, `scripts/01` | 20 `created by build`, 15 `created by user`, 6 `user: …` | 20 `created by lower`, 14 `created by inline`, 4 `simplify: …`, 2 `inline: …`, 1 `created by simplify` | reproduced for this report on both trees |
| workbench Lineage of `main` in the `loops` example (121 lines) | 71 `created by build`, 49 `created by user`, 69 `user: moved …`, 16 `build: moved …` | 71 `created by lower`, 43 `created by inline`, 49 `inline: moved …`, 20 `simplify: moved …`, 16 `lower: moved …`, 3 `dead: …` | `scripts/04` on both trees |
| Wasm bytes, sqltest / Doom | `4655a56701374b2c` / `52718ef74528869b` | the same | diary Step 4 |
| Wasm bytes, speedtest1 | `a36acc850db664e0` (at 2591d78) | the same (at 1f2dcf6) | diary Step 2 |
| ctk-c compile, Doom, laptop, no instrument / `trace` of every function | 5,851 and 5,595 ms | 6,223 and 6,121 ms (+6%, +9%) | diary Step 4; rough |
| options deleted | `OptOptions.skip`, `.functions`, `.observe`; `CompileOptions.optimizeSkip`, `.optimizeFunctions`, `.observe`, `CompileObserver`; the backends' and the Wasm emitter's `observe` | none added | diff |

Correctness: the one gate on the final code tree passed. It reads `gate affected: PASS: 50 jobs on uu, bling, 113 records, 435302 passed, 9315 skipped; 31 min 59 s; tree e39cb8f53b1d (HEAD c0be906)`. The toolkit's tests pass 49 of 49 in both checks modes, against `dist/` too, and under QuickJS. mid passes 56 of 56, including a new test that the module's log names `inline`, `simplify`, `gvn` and `licm` and never `user`. The workbench's trace test passes 9 of 9 and its full smoke test passes: SQLite answers `42|xyz` and Doom runs 20 frames.

## 2. The concepts, in dependency order

The rest of the report uses eight terms. Each depends only on the ones before it.

- **Pass.** A toolkit pass is a value made by `tk.pass(name)` with a body: `.each(v => …)` visits each value of a function, `.run(fn => …)` gets the whole function, `.rules(…)` applies rewrite rules, `.module(m => …)` gets the whole module. `pass.applyTo(target)` runs it. Passes compose with `tk.seq`, `tk.fixpoint`, `tk.when` and, new in this PR, `tk.ifChanged`.
- **Lowering.** `tk.lower(from, to)` with cases per op; `lowering.run(module)` builds a new module in another IR. Instruction selection (`select-x64`, `select-a64`, `select-rv32`) is a lowering.
- **Actor.** The name under which IR changes are made. The toolkit keeps a stack of actors (`withBy(name, f)` in `context.ts`). A pass pushes its own name while it runs; outside any pass the actor is `user`, and inside `mod.fn(name, …, body)` called outside any pass it is `build`.
- **Provenance.** Every mutation of the IR records the current actor. `v.history()` lists what happened to a value, oldest first: `created by inline`, `simplify: moved to exit9.r316`. `v.trace()` follows a value's origins back to the source line. The guide's section 13 describes both. Provenance is only as precise as the actors: code that never pushes one writes `user`.
- **Step.** One application of something to a target: a function pass on one function, a rule set on one function, a module pass on a module, a lowering on its source module, or a *stage*. Each step has a name, a kind (`pass`, `rules`, `module`, `lowering`, `stage`) and a target.
- **Stage.** Work that is not a toolkit pass but should still be a step: a parser, a linker, a lowering written by hand with builders, an emitter. `tk.stage(name, f, target?)` runs `f` as one, with `name` as its actor.
- **Instrument.** An object `{ before?(event), after?(event) }`. `before` is called before each step and may return `false` to skip it. `after` is called after each step that ran. `tk.instrument(inst, f)` installs an instrument, or a list of them, while `f` runs.
- **Event.** What the hooks receive. `before` gets `{ name, kind, target, depth, parent }`. `after` gets the same object completed with `changed`, `ms` (nested steps included), `self` (nested steps excluded) and `result`.

One more distinction matters throughout. *Changed* means "this step modified its target". It is the pass's own answer when its body returns a boolean or a count, and otherwise whether the target's revision counter moved. The toolkit already kept a revision per function and per module, so this costs a comparison of two integers.

## 3. Observe, middleware, or neither

### 3.1 How `observe` worked

PR #21 needed the IR of selected functions after every optimizer pass. The optimizer, `optimizeMid` in `packages/mid/src/opt/pipeline.ts`, was a plain function that called `simplifyFunction`, `gvnFunction`, `licmFunction` and the others directly. None of them was a toolkit pass, so there was nothing generic to attach to. PR #21 therefore threaded a callback through each layer:

- `OptOptions.observe(pass, fn)` in mid, called after each pass on each function;
- `CompileOptions.observe(stage, at)` in ctk-c, called after preprocess, parse, analyze, libc, link, lower and dead, and forwarding mid's callback;
- `observe(stage, module)` in packages/backend's `compileMid` and `compileRv32Mid`;
- `EmitOptions.observe(stage, fn)` in the Wasm emitter.

mid's optimizer already had two older options of the same kind. `skip` left named passes out, and `functions: [lo, hi]` ran the per-function passes only on functions `lo..hi-1`. ctk-c exposed both through the environment variables `CTK_OPT_SKIP` and `CTK_OPT_FUNCS`, which CTK-015 used to bisect miscompiles. So there were three options for one idea, "something around running pass P on target T", in four packages. A new compiler on the toolkit would have had to thread them again. The workbench's timing was also imprecise. It timed the gap between two `observe` calls, so whatever ran between two passes was charged to the second.

There was a second, less visible cost. Because mid's passes never pushed an actor, every change they made was recorded as `user`'s. The design document measured this on CTK-026's tree. Section 9 shows the effect on a real function.

### 3.2 What a middleware is, and what it would have allowed

In web servers (Express, Koa) and state containers (Redux), a *middleware* is a function that receives a unit of work and a `next` function that performs the rest of the chain. It can inspect the input, change it, call `next` zero, one or several times, inspect the output, change it, and return something else entirely. A chain of middlewares is a composition of such functions. The pattern is powerful because a middleware can do anything the wrapped code can do.

Applied to passes, a middleware would wrap each pass application with `(pass, target, next) => …`. It could time the pass, print the IR, skip the pass by not calling `next`, run it twice, run another pass first, or patch the IR afterwards. That last group of abilities is the "muddying" the user suspected. Three things would break:

1. **The pipeline would not say what runs.** `tk.seq(gvn, tk.ifChanged(licm, gvn), simplify)` is a complete description of mid's per-function pipeline only if nothing can insert or rewrite work around it. With rewriting middleware, understanding an output requires knowing every middleware installed at the time, and they can be installed far from the pipeline's definition.
2. **Tests could not tell instrumented output from real output.** The workbench shows the IR after each pass. If the tracing layer could change the IR, the page would not show what the compiler does without the page. PR #21 required `observe` to change nothing and tested it. A middleware API would turn that requirement into a convention that each middleware must follow.
3. **Order between middlewares would matter.** If two middlewares can both transform, their order changes the result, and the API has to define and document that order. If they can only observe, the order matters only for the order of side effects such as log lines.

### 3.3 What was built instead

The design keeps the useful part of the middleware shape and removes the dangerous part. Three properties define it.

**Observation plus skip.** An instrument may read the IR, time, count, print and verify. It may skip a pass, a rule set or a module pass by returning `false` from `before`. It may not change the IR. Skipping is allowed because bisection needs it, and because a pipeline with some passes skipped is still a pipeline that could be written down: it is what `tk.seq` would run if those passes were absent. Skipping is refused for lowerings and stages, because a lowering's new module or a stage's result is the input of everything after it. An instrument that tries throws a `TkError` naming the step.

**Scoped like the actor.** `tk.instrument(inst, f)` installs instruments for the duration of `f` and restores the previous set afterwards, the way `withBy(name, f)` scopes the actor. Instruments nest: an inner `tk.instrument` sees the steps of its `f` after the outer instruments do, and nothing outside `f` is reported. One compile in a test, or one compile in a workbench Worker, can be instrumented without affecting any other. The design document rejected a global event bus for this reason: scoping a global bus to one compile is difficult, and the order between its listeners is unclear.

**One call site.** The toolkit already pushed the actor exactly where a pass starts and ends. The hook goes there, in one internal function, `step()`. Every compiler built from toolkit passes gets instrumentation without any code of its own. Section 6 lists the call sites.

The observation-only contract is stated in the guide, in the design document's decisions and in `instrument.ts`. It is enforced by a test for the built-in instruments ("every built-in instrument at once changes nothing in the output") and by the workbench's trace test. It is not checked at run time for user-written instruments. Section 17 suggests a cheap check.

## 4. What is established elsewhere

The design states its precedent directly: LLVM's pass instrumentation. The comparison is useful because it shows which parts are standard and which are specific to this toolkit.

**LLVM.** The new pass manager has a `PassInstrumentationCallbacks` object in which tools register callbacks: before a pass runs, after it runs, after it runs and invalidates its IR unit, around analyses, and a *should-run* callback that can veto an optional pass. Several command-line options are implemented as such callbacks:

- `-print-after-all` and `-print-before-all` print the IR around every pass. `-print-changed` prints it only after passes that changed it, and `-filter-print-funcs=` limits printing to named functions.
- `-time-passes` reports the time per pass. When a pass runs another pass, the outer pass's timer is paused so that time is not counted twice.
- `-verify-each` runs the IR verifier after every pass.
- `-opt-bisect-limit=N` counts the executions of optional passes and skips every one after the N-th. Passes that report themselves as *required* are never offered to the veto, because the pipeline cannot run without them.

LLVM also has *debug counters* (`-debug-counter=…`), which count individual transformations inside a pass rather than whole pass executions. They let a bisection go below the granularity of one pass.

**MLIR.** MLIR's pass manager has a `PassInstrumentation` class with hooks around pipelines, passes (including a hook for a failed pass) and analyses, added with `PassManager::addInstrumentation`. IR printing (`--mlir-print-ir-before-all`, `--mlir-print-ir-after-all`, `--mlir-print-ir-after-change`, `--mlir-print-ir-after-failure`) and timing (`--mlir-timing`) are built on it. The verifier runs after each pass by default. MLIR runs passes on nested operations in parallel, so its pipeline hooks receive information about the parent pipeline and thread. MLIR's instrumentations observe; they do not veto passes.

**Optimization fuel.** Counting transformations and stopping after N to find the one that breaks a program is older than either. Whalley's "Automatic Isolation of Compiler Errors" (ACM TOPLAS, 1994) described it. The Hoopl dataflow library for Haskell (Ramsey, Dias and Peyton Jones, 2010) calls the budget *fuel*, the name this PR uses.

The toolkit's design maps onto these as follows.

| feature | LLVM new PM | MLIR | toolkit (PR #25) |
|---|---|---|---|
| hooks before and after each pass | yes | yes | yes (`before`, `after`) |
| a hook can skip a pass | yes (should-run, optional passes only) | no | yes (`before` returns `false`; passes, rule sets and module passes only) |
| passes that cannot be skipped | required passes | n/a | lowerings and stages (an attempt throws) |
| print after each pass | `-print-after-all`, `-print-changed`, `-filter-print-funcs` | `--mlir-print-ir-after-all`, `…-after-change` | `trace({ fns, print, same })`, which keeps only changed IR |
| time per pass, nested passes excluded | `-time-passes` | `--mlir-timing` | `time()`: `ms` and `self` |
| verify after each pass | `-verify-each` | on by default | `verify(check)`, after each step that changed something |
| bisect by count | `-opt-bisect-limit` (pass executions) | debug counters (`--mlir-debug-counter`) | `fuel(n)` (pass applications that changed something) |
| restrict to some functions | `-filter-print-funcs` (printing only) | n/a | `only([lo, hi])` or a predicate (running) |
| hooks around analyses | yes | yes | no (decided: not needed yet) |
| how instruments are installed | registered on the pass manager | added to the pass manager | a dynamic scope around any code (`tk.instrument(…, f)`) |

The last row is the main structural difference. LLVM and MLIR attach instrumentation to a pass-manager object, and the pass manager is the only thing that runs passes. The toolkit has no pass manager. Passes are values, pipelines are values built with `tk.seq` and friends, and any code may call `pass.applyTo(fn)` directly. mid's inliner, for example, calls its cleanup on each caller from inside itself. Attaching instrumentation to a dynamic scope, rather than to a manager object, is what lets it see those calls too.

## 5. `step()`: the one function

Every step runs through this function (trimmed of comments):

```ts
export function step<R>(name: string, kind: StepKind, target: Fn<any> | Module<any> | null,
                        run: () => R, changed: (r: R) => boolean, actor = true): R | typeof SKIPPED {
  if (!active.length) return actor ? withBy(name, run) : run();
  const insts = active;
  const parent = current;
  const e: Ev = { name, kind, target, depth: parent ? parent.depth + 1 : 0, parent,
                  changed: false, ms: 0, self: 0, result: undefined, inner: 0 };
  let go = true;
  active = NONE;
  try {
    for (const i of insts)
      if (i.before && i.before(e) === false) { go = false; break; }
  } finally { active = insts; }
  if (!go) {
    if (!skippable(kind)) throw new TkError(`an instrument skipped ${kind} ${name}: only passes, rule sets and module passes can be skipped`);
    return SKIPPED;
  }
  const t0 = now();
  current = e;
  let r: R;
  try { r = actor ? withBy(name, run) : run(); } finally { current = parent; }
  e.ms = now() - t0;
  e.self = e.ms - e.inner;
  if (parent) parent.inner += e.ms;
  e.changed = changed(r);
  e.result = r;
  active = NONE;
  try { for (const i of insts) if (i.after) i.after(e); } finally { active = insts; }
  return r;
}
```

Five details in it carry the design.

**The fast path is the old code.** The first line is the whole function when no instrument is installed: one length check, then `withBy(name, run)`, which is what `Pass.applyTo` did before. The `Ev` object, the clock reads and the hook loops exist only under `tk.instrument`.

**Hooks run uninstrumented.** `active` is set to the empty list while the hooks run and restored in a `finally`. A `verify` instrument that calls `tk.std.verifySSA.applyTo(fn)` from its `after` hook therefore does not produce events of its own, and an instrument cannot recurse into itself.

**Instruments are outermost first, and the first `false` wins.** The `before` loop stops at the first instrument that returns `false`. The instruments after it do not see the step, and no `after` is called for it. This is what makes several bisection instruments composable: `skip` and `fuel` together skip a pass if either says so.

**Self time is computed by the core.** Each step adds its inclusive time to its parent's `inner`, and `self = ms - inner`. The self times of all steps therefore add up to the whole, and an instrument such as `time()` needs no stack of its own. If the core did not compute it, a timing instrument would have to keep its own stack, and that stack would become unbalanced whenever an instrument ahead of it skipped a step.

**A step keeps the instrument list it started with.** `insts` is captured at entry, and `tk.instrument` builds a new array rather than mutating the old one. An instrument installed inside a running step's body does not receive that step's `after`.

The event that reaches the hooks has this public shape (`PassEvent` for `before`, `PassDone` for `after`):

```ts
interface PassEvent { readonly name: string; readonly kind: 'pass' | 'rules' | 'module' | 'lowering' | 'stage';
                      readonly target: Fn<any> | Module<any> | null; readonly depth: number; readonly parent: PassEvent | null }
interface PassDone extends PassEvent { readonly changed: boolean; readonly ms: number; readonly self: number; readonly result: unknown }
```

A small instrument written against it, from the guide's section 14, logs each step with its depth and marks the ones that changed something:

```js
const log = [];
const logger = {
  before: e => void log.push(`${'  '.repeat(e.depth)}${e.name} on ${e.target.name ?? 'the module'}`),
  after: e => void (log[log.length - 1] += e.changed ? ': changed' : ''),
};
tk.instrument(logger, () => program().apply(tk.seq(O1, licm)));
// fold on sum / fold on k: changed / peephole on sum / peephole on k: changed / … / licm on sum: changed / licm on k
```

## 6. Where `step()` is called

There are four call sites, all in the toolkit.

| call site | kind | target | `changed` |
|---|---|---|---|
| `Pass._apply` (behind `applyTo`), once per function | `pass` or `rules` | the function | the body's boolean or count, else the function's revision |
| `Pass._apply` for a `.module` pass, once | `module` | the module | the body's answer, else the module's revision |
| `Lowering.run` | `lowering` | the source module; `after` gets the new module as `result` | always true |
| `tk.stage(name, f, target)` | `stage` | the given function or module, or `null` | the revision if there is a target, else true |
| a stage-graph node (`tk.graph`) | `stage`, not an actor | `null` | true |

Two details of this table need explanation.

**Stage-graph nodes are steps but not actors.** The first version pushed each node's name as the actor. The toolkit's example 14 then failed: its documented trace gained a `mini` actor on a value that the node had only built. A node is a unit of work for timing, but what it builds is `build`'s and what its passes change is theirs. `stageStep(…, actor = false)` reports the node to instruments without pushing an actor.

**`Module.fn` now credits the running actor.** Before, `mod.fn(name, params, body)` always recorded `build`. Now it records the current actor when one is running, and `build` only outside any actor. A function that a lowering, pass or stage builds is that actor's. This is why ctk-c's values now read `created by lower`: ctk-c's lowering builds every function with `mod.fn` inside `tk.stage('lower', …)`.

Pass applications also return whether they changed something, which made a new combinator cheap. `tk.ifChanged(pass, then)` applies `then` only when `pass` changed the target. For a toolkit pass it uses the pass's own answer; for a combinator it compares revisions; a skipped pass counts as unchanged. The design document had anticipated the need: "If `tk.seq` can't express 'rerun X if Y changed', add a small combinator rather than leaving the pipeline outside the toolkit."

Figure 1 shows every step of one compile as an instrument receives it. The program is the one `scripts/01` uses: a function `sum` with a loop that calls a static `sq`, and `main` calling `sum`. The x axis is the order of the `before` and `after` calls, so each step spans from its `before` to its `after`. The inliner is a module pass at depth 0. While it runs, it cleans up each function with `simplify` and `tre`, and those six steps are at depth 1, inside it. After it, the per-function passes run on `sq`, then `sum`, then `main`, in module order. `dead` removes the functions nothing reaches.

![[_assets/ctk-instr-step-nesting.png]]
*Figure 1. The 36 steps of ctk-c compiling `scripts/01`'s program, recorded by `scripts/08` on the PR's tree. Blue steps changed their target; gray steps did not. `inline`'s self time (0.90 ms) excludes the 0.84 ms of the six cleanup steps nested in it.*

The same compile under `tk.instruments.time()` gives this table, slowest self time first. The values are milliseconds of a second compile in one process; the program is too small for them to mean more than the shape.

```text
pass          self ms   total ms        %       runs    changed
preprocess       2.98       2.98       28.3          1          1
lower            2.07       2.07       19.7          1          1
simplify         1.16       1.16       11.0          6          3
gvn              0.99       0.99        9.4          5          3
inline           0.90       1.74        8.6          1          1
parse            0.72       0.72        6.8          1          1
analyze          0.69       0.69        6.6          1          1
licm             0.39       0.39        3.7          3          2
…
total           10.52
```

`gvn` ran five times on three functions because `tk.ifChanged(licm, gvn)` reran it on `sum` and `main`, where `licm` hoisted something. The `changed` column shows how often a pass did anything. This information was not available before. The old `observe` reported every pass, changed or not, and left the comparison to the observer.

## 7. mid's optimizer as a pipeline of toolkit passes

Before the PR, `optimizeMid` was about 65 lines of control flow with `skip`, `functions` and `observe` woven through it. After it, each pass is a `tk.pass` value, and the pipeline is two combinator expressions:

```ts
const fnPass = (name: string, f: (fn: AnyFn) => number | boolean) => tk.pass(name).run(fn => f(fn as unknown as AnyFn));
const simplify = fnPass('simplify', f => simplifyFunction(f, opts));
const tre = fnPass('tre', f => treFunction(f));
const gvn = fnPass('gvn', f => gvnFunction(f, opts));
// … licm, idiom, promote, unswitch, sr the same way
const cleanup = tk.seq(simplify, tk.ifChanged(tre, simplify));
let inlined = false;
const inline = tk.pass('inline').module(m => {
  inlined = true;
  inlineCalls(m, { selfLevels: 0, maxCallee: OPT_MAX_CALLEE, after: f => void cleanup.applyTo(f) });
});
const perFunction = tk.seq(
  gvn,
  tk.ifChanged(licm, gvn),
  tk.ifChanged(idiom, simplify),
  tk.ifChanged(promote, tk.seq(simplify, gvn)),
  tk.ifChanged(unswitch, tk.seq(simplify, gvn)),
  tk.ifChanged(sr, gvn),
  simplify,
);
ir.apply(inline);
if (!inlined) for (const f of ir.fns) cleanup.applyTo(f);
// … whole-program escape analysis (opts.globals) …
for (const f of ir.fns) perFunction.applyTo(f);
```

Three decisions keep the output identical to the old code.

**The passes read `opts` when they run, not when they are built.** `opts.globals`, the whole-program escape information, is computed after inlining. The pass values are closures over `opts`, so `gvn` sees `opts.globals` even though it was constructed before it existed.

**The per-function pipeline runs function by function.** `perFunction.applyTo(module)` would apply `gvn` to every function, then `ifChanged(licm, gvn)` to every function, and so on. That is a different order from the old code, which ran the whole sequence on the first function before starting the second. The explicit loop keeps the old order. Since passes such as `gvn` read global facts, the order can affect the output.

**A skipped inliner still cleans up.** The old `skip: ['inline']` ran the cleanup on every function instead. The new code reproduces this with a flag that the inliner's body sets. When an instrument skips `inline`, its body never runs, `inlined` stays false, and the cleanup loop runs.

`OPT_PASSES` lists the names: `inline`, `tre`, `simplify`, `gvn`, `licm`, `idiom`, `promote`, `unswitch`, `sr`. These are now what `tk.instruments.skip` takes, what provenance records and what a trace shows. mid's `OptOptions` lost `skip`, `functions` and `observe`, and the two tests that used `skip: ['inline']` now use `tk.instrument(tk.instruments.skip(['inline']), …)`.

## 8. ctk-c, the backends and the workbench

### 8.1 ctk-c

ctk-c's driver, `compileProgram` in `apps/c/src/index.ts`, now runs each of its own steps under a name:

- `preprocess`, `parse` and `analyze` are stages, once per input file;
- `libc` (choosing the archive members the program needs) and `link` are stages;
- `lower` is a stage that returns the program's module of mid, so that instruments and traces see the functions it made;
- `dead` (removing functions nothing reaches) and `gcroots` (MicroPython's conservative GC roots) are module passes.

ctk-c's lowering returns a `Lowered` record (a module description plus the IR), not a module. The stage therefore assigns the record to a variable in the closure and returns `program.ir`:

```ts
let program!: Lowered;
tk.stage('lower', () => (program = lower(prog, { /* … */ })).ir);
```

`optimizerBisection(env)` used to return compile options. It now returns instruments: `CTK_OPT_SKIP=gvn,licm` becomes `tk.instruments.skip(['gvn', 'licm'])`, `CTK_OPT_FUNCS=lo-hi` becomes `tk.instruments.only([lo, hi])`, and a new variable, `CTK_OPT_FUEL=n`, becomes `tk.instruments.fuel(n)`. The compiler itself still reads no environment, so it runs where there is no `process`. Its node entry points (the CLI, the real-world harness, the corpus runner) compile under `tk.instrument(optimizerBisection(process.env), …)`. The CLI gained two flags: `--time-passes`, which prints `time()`'s table on stderr, and `--verify-each`, which runs `verifySSA` and `verifyMid` after each step that changed something and names the step that broke the IR.

### 8.2 The backends

packages/backend's `compileMid` (x86-64 and AArch64) and `compileRv32Mid` lost their `observe` options, and the Wasm emitter lost `EmitOptions.observe`. Their steps that were not yet toolkit passes became passes or stages:

- `retdup` (mid's `duplicateReturns`) and RV32's `inline` are module passes;
- RV32's legalization and both native emitters' register allocation and emission (`allocate+emit`) are stages;
- the Wasm emitter's `prepare`, `reducible` and `split-edges` are stages on each function.

Instruction selection was already a toolkit lowering, so it needed no change.

### 8.3 The workbench

The workbench's `Tracer` class in `apps/workbench/src/ctk.ts` shrank to a pair of instruments. A timing instrument sums `e.self` per step name and group. `tk.instruments.trace` keeps the IR, printed by the workbench's own `printFunction` and compared by text. A third instrument reports progress (`analyze`, `libc`, `link`, `lower`, `dead`) to the page. The machine IR used for lineage used to come from an `observe('select', …)` call. It now comes from the lowering's `after` event:

```ts
const selected: Instrument = { after: e => void (e.kind === 'lowering' && e.result && irs.set(target, e.result as Module<any>)) };
```

Two visible details changed in the page. The backends' stage names are now the passes' own names (`legalize-mid`, `select-rv32`) rather than the names the old `observe` calls had chosen (`legalize`, `select`). And because the trace instrument records a function's IR the first time it sees it, the Wasm output's trace of a function now begins with a step named `input`: the emitter works on a clone of mid, and to the trace the clone is a new function. Section 10 explains that rule.

### 8.4 Typed, Q1 and Tix

The design asked whether the toolkit's other example compilers needed work. They did not. Typed wraps its passes as `tk.pass`, Q1 uses rules, strategies and a stage graph, and Tix uses `tk.pass`, rules and `tk.seq`. All of them run through `step()` already, so instrumentation reaches them with no change. This is the property the design aimed for: the hook belongs to the toolkit, not to each compiler.

## 9. Provenance before and after

`scripts/01-provenance-histogram.ts` compiles this program with ctk-c at its default optimization and counts the history entries of the values in the final IR:

```c
static int sq(int x) { return x * x; }
int sum(int *a, int n) { int s = 0; for (int i = 0; i < n; i++) s += sq(a[i]) + a[0]; return s; }
int main(void) { int a[8] = {1,2,3,4,5,6,7,8}; return sum(a, 8); }
```

After optimization only `main` is left: `sq` is inlined into `sum`, `sum` into `main`, and `dead` removes both. For this report the script was run again on both trees, and the counts matched the diary exactly. Figure 2 shows them.

![[_assets/ctk-instr-provenance-histogram.png]]
*Figure 2. History entries of `main`'s values. Before, the lowering's values are `build`'s and every optimizer change is `user`'s. After, the lowering, the inliner and simplify are each named. Drawn by `scripts/09` from `scripts/01`'s output on 0f36cec and on 02b1e7d.*

The 20 entries `created by build` became `created by lower` because ctk-c's lowering now runs as a stage, and `Module.fn` credits the running actor (section 6). The 15 entries `created by user` became 14 `created by inline` and 1 `created by simplify`: the values copied from `sq` and `sum` into `main` are the inliner's, and simplify made one new value. The 6 entries `user: …` became 4 `simplify: …` and 2 `inline: …`.

One value shows the difference on its own. The loop counter's initial value in `main`:

```text
before   %18 = i32.const 0      created by user;   user: moved to entry
after    %18 = i32.const 0      created by inline; simplify: moved to entry
```

Before, the history says only that something outside any pass made the value and something outside any pass moved it. After, it says that the inliner made it, as part of the copy of `sum`'s body, and that simplify, the cleanup the inliner runs on each caller, moved it to the entry block.

The workbench's Lineage view reads the same records. Figures 3 and 4 show it for one value of `main` in the workbench's `loops` example: a call to `vfprintf`, which came from an inlined `printf`.

![[_assets/ctk-instr-lineage-before.png]]
*Figure 3. Before (0f36cec): the Lineage view for `%105` in `main` (bottom middle) reads `created by user`, `user: moved to exit9.r316`, `user: attr func set`. Captured by `scripts/07` from `dist/workbench-full.html`, opened from `file://`.*

![[_assets/ctk-instr-lineage-after.png]]
*Figure 4. After (PR #25): the same value reads `created by inline`, `simplify: moved to exit9.r316`, `dead: attr func set`. Three different actors are now visible, where before there was one.*

The third entry is a detail that the old records could not show at all. `dead`, the pass that removes unreachable functions, renumbers the functions after each one it removes, and so rewrites the `func` attribute of every call (`packages/mid/src/opt/dead.ts`). Before, that change was indistinguishable from the optimizer's other changes. Across all 121 lines of `main` in this example, `scripts/04` counted 71 `created by build`, 49 `created by user`, 69 `user: moved …` and 16 `build: moved …` before. After, it counted 71 `created by lower`, 43 `created by inline`, 49 `inline: moved …`, 20 `simplify: moved …`, 16 `lower: moved …` and 3 `dead: …`. The `lower: moved …` entries are moves that ctk-c's lowering itself makes. In this function they are the values of each `for` loop's increment and condition (`i32.const 1`, `i32.add`, `i32.const 100`, `i32.lt_s` and the branch), which the lowering builds and then moves into the loop's block.

## 10. The trace instrument, and how changes are credited

`tk.instruments.trace({ fns, print, same })` records, for each traced function, one entry per step that ran on it: `{ seq, pass, kind, fn, changed }`, plus the printed IR when it changed. `fns` selects functions by name or predicate, `print` turns a function into whatever the tool stores (text by default; the workbench's own `IRSnapshot`), and `same` compares two prints.

A function pass is a step of its function. A module pass, lowering or stage is a step of every traced function in its module; for a lowering, of every function in the new module. If a module pass removes a traced function, the function gets a final step with `removed: true`. This is how the workbench shows that `sum_squares` was inlined everywhere and then removed by `dead`.

The difficult part is attribution when steps nest. In Figure 1, the inliner changes `main` (it copies `sum`'s body into it) and then runs `simplify` on `main` inside itself. A reader of the trace expects to see `inline` change `main`, then `simplify` change it again. A naive trace that snapshots only in `after` would see no change between the previous step and `simplify`'s end except the combined effect, and would credit both changes to `simplify`.

The instrument solves this in `before`. When a step has a parent, `before` quietly snapshots the step's target and credits any change since the last snapshot to the *parent*:

```ts
before(e) {
  // what the enclosing step did to the target so far is the enclosing step's; outside any step, a function seen
  // for the first time is the input, and a change since its last step is the user's (quiet: only a change is a step)
  if (e.parent) at(e.target, e.parent.name, e.parent.kind, true);
  else if (e.target instanceof Fn) snap(e.target, last.has(e.target) ? 'user' : 'input', 'stage', true);
  else if (e.target instanceof Module) for (const f of e.target.fns) snap(f, last.has(f) ? 'user' : 'input', 'stage', true);
},
after(e) {
  at(made(e), e.name, e.kind, false);
},
```

A *quiet* snapshot adds a step only if the IR changed. The same rule applies at the top level: a function seen for the first time gets a step named `input`, and a change made between two steps, outside any step, gets a step named `user`, which matches provenance's use of `user`. Snapshots are cheap when nothing changed, because the instrument stores each function's revision with its last print and does not print again if the revision has not moved.

The workbench's trace of `main` in the `loops` example shows the result: `lower/lower*`, `mid/inline*`, `mid/simplify*`, `mid/tre`, `mid/inline`, `mid/gvn*`, … (an asterisk marks a change). The first `inline*` is the quiet snapshot taken before the nested `simplify` on `main`: the inliner's own change. The second `inline`, unchanged, is the inliner's `after`, which sees nothing new because simplify's change was already credited. Before the PR the same trace had 11 steps; it now has 13, because `tre` and the inliner's closing step are recorded even when they change nothing. The old `observe` reported `tre` only when it had changed the function.

## 11. Bisection: `skip`, `only` and `fuel`

When the compiler miscompiles a program, three questions narrow the cause: which pass, which function, and which single application of the pass.

- `skip(names)` answers the first. Leave passes out until the output is right again. It replaces `OptOptions.skip` and `CTK_OPT_SKIP`.
- `only([lo, hi])`, or `only(fn => bool)`, answers the second. Function passes and rule sets run only on the module's functions `lo..hi-1`; module passes, lowerings and stages run as usual. Halving the range finds the function. It replaces `OptOptions.functions` and `CTK_OPT_FUNCS`.
- `fuel(n)` answers the third. The first `n` pass applications that change something run, and every pass after them is skipped. The smallest `n` whose output is wrong identifies the transformation, and the instrument's `last` field names it. This is new; `CTK_OPT_FUEL` exposes it.

The guide's example bisects with `fuel` on a small pipeline:

```js
const want = String(program().apply(tk.fixpoint(O1)).fn('k'));
for (let n = 0; ; n++) {
  const f = tk.instruments.fuel(n);
  if (String(tk.instrument(f, () => program().apply(tk.fixpoint(O1))).fn('k')) === want) {
    [n, f.last]; // [3, { name: 'dce', fn: 'k' }]
    break;
  }
}
```

`fuel` differs from LLVM's `-opt-bisect-limit` in what it counts. `opt-bisect` counts every execution of an optional pass, changed or not. `fuel` counts only applications that changed something. Bisection over `n` therefore has fewer values to search, and each value corresponds to a real transformation.

**`only` is slightly stricter than the old option.** `OptOptions.functions` restricted only the per-function passes that ran after inlining. `only([lo, hi])` restricts every function pass, including the cleanup the inliner runs on each caller. It is still a bisection over functions, and the PR body notes the change for reviewers.

**A subtlety of `fuel` with nested steps.** `fuel`'s `before` allows a skippable step while `used < n`, and its `after` adds one to `used` for each skippable step that changed something. A module pass that runs other passes inside itself, such as mid's inliner, is allowed as a whole when it starts, and its nested steps then consume fuel before the module pass's own `after` adds one more. A probe written for this report (`scripts/10`) compiled `scripts/01`'s program under `fuel(n)`:

```text
n=1: used=2 last={"name":"inline","fn":null} changing steps that ran:   simplify on sum | inline
n=2: used=3 last={"name":"inline","fn":null} changing steps that ran:   simplify on sum |   simplify on main | inline
n=3: used=3 last={"name":"inline","fn":null} changing steps that ran:   simplify on sum |   simplify on main | inline
n=5: used=5 last={"name":"licm","fn":"sum"}  changing steps that ran:   simplify on sum |   simplify on main | inline | gvn on sum | licm on sum
```

Three consequences follow. `used` can exceed `n`. Two values of `n` (2 and 3) run the same steps, so bisection has plateaus. And `last` names the enclosing `inline` even when the transformation that the last unit of fuel allowed was the nested `simplify on main`. If a miscompile first appeared at `n = 2`, `last` would point at the inliner, not at simplify. The inliner's own work also cannot be cut part-way: it is one step, so `fuel` can allow or skip all of it but not some of its inlinings. None of this produces wrong answers in the guide's examples, which have no nested steps. It matters for ctk-c, where the inliner is the outermost optimizer step. Section 17 lists possible fixes.

## 12. What instrumentation costs

The design's requirement was "cost when unused: one array-length check per pass application". The diary describes what the code actually adds when no instrument is installed. Each step checks `active.length`. mid's passes now also push and pop an actor, which they did not do before. For SQLite that is about 20,000 pushes and pops. Nothing measurable was expected.

The measurement that would establish this precisely was planned for uu, the repository's timing machine, using its reserved CPU and timing lock (`scripts/05-uu-compile-time.sh`: base and head, with and without `trace` and `time`, five rounds each). It never got the lock. After 50 minutes its first timed run was still waiting behind seven other agents' timed runs, and the six runs would then have held the lock for about half an hour. With the user asking whether the agents were testing too much, the run was cancelled and its files on uu were removed. The script remains in the ticket.

The numbers below are therefore from the laptop and are rough. The repository's rules say timing belongs on uu, and the laptop varies by up to 50% between two runs of the same tree.

| run (alternating, median of rounds 2–4) | sqlite/sqltest | Doom |
|---|--:|--:|
| base 0f36cec | 16,227 ms | 6,386 ms |
| head | 13,076 ms | 6,733 ms |
| base 0f36cec | 10,718 ms | 5,848 ms |
| head | 13,389 ms | 7,194 ms |

The same base tree compiled sqltest in 16.2 s and then 10.7 s. A few percent cannot be resolved this way. Timing mid's optimizer alone (`scripts/06`, `optimizeMid` on clones of sqltest's unoptimized mid, seven rounds) removes the front end but not the noise: base medians 7,045 and 6,924 ms, head 8,424 and 6,414 ms. In the second pair the head is faster, and the minimums are 6,220 and 6,284 ms, 1% apart. The conclusion that can be drawn is narrow: no difference above the noise.

With instruments on, Doom on the head, alternating twice:

| instruments | run 1 | run 2 |
|---|--:|--:|
| none | 5,851 ms | 5,595 ms |
| `trace` of every function (14,051 trace steps) | 6,223 ms (+6%) | 6,121 ms (+9%) |
| `time()` | 5,536 ms | 6,190 ms |

`trace` of every function costs a few percent. Its main work is printing a function after each step that changed it; the revision check means an unchanged function is not printed again. The split of the cost between printing and bookkeeping was not measured. `time()` is within the noise.

## 13. Identical output

The PR's rule for itself was that moving mid onto toolkit passes must not change what the optimizer does. The repository's gates do not require identical output; they require correct behavior. Identical output here is a diagnostic: it shows that the refactor did not reorder or drop any pass.

`scripts/03-compile-time-and-hash.ts` compiles SQLite's speedtest1, SQLite's sqltest and Doom, and hashes both the Wasm and mid's text. The Wasm was the same on both sides: speedtest1 `a36acc850db664e0`, sqltest `4655a56701374b2c`, Doom `52718ef74528869b`. The first comparison was between 2591d78 (the toolkit commit, before mid moved) and the final code. The later timing runs compared 0f36cec with the head for sqltest and Doom, again with the same Wasm.

The mid text hashes first differed (`46634aac30442afd` and `d55e65fb22fe755b` for speedtest1) while the Wasm was identical. A diff of the JSON showed only names. Global symbols carry a suffix from sema's process-global `symIds` counter (`stderr.42915` against `stderr.269107`), and `tre` names peeled blocks with a module-level counter (`then1.p17` against `then1.p7`). Both counters depend on what the process compiled before. The baseline had compiled three rounds per program and the check one. With both normalized, the mid of all three programs is identical. The script now normalizes the symbol suffixes. The diary records the counters as a future fix: names should not depend on a process's history.

## 14. What was deleted

The repository's rule for refactors is to replace old paths directly and delete them in the same work, without shims. This PR removed:

| package | removed |
|---|---|
| mid | `OptOptions.skip`, `OptOptions.functions`, `OptOptions.observe` (`packages/mid/src/opt/util.ts`, 10 lines) and their handling in `optimizeMid` |
| ctk-c | `CompileOptions.optimizeSkip`, `.optimizeFunctions`, `.observe`, the `CompileObserver` type, and the `seen(…)` calls in `frontEnd` and `compileProgram` |
| backend | `CompileOptions.observe` in `compileMid`, `CompileRv32Options.observe`, `EmitOptions.observe`, and the `lap(stage, mod)` helpers that called them |
| workbench | the hand-written `Tracer.event`, `Tracer.snap`, `Tracer.start` and the `observer()` adapter |

Each removed option had a doc comment that said the same thing: "It must not change the module; the output is the same with it or without it." That sentence now appears once, as the toolkit's contract for instruments.

## 15. How this serves the toolkit's goal

The user stated the goal of the project as "a powerful compiler toolkit that can support many not just traditional compiler setups (different languages frontends and binary backends), but make it easy to iterate on different optimizations or different IRs or different new compiler architectures". Instrumentation serves each part of that sentence through a specific mechanism.

**Iterating on optimizations.** Writing a new pass is a cycle of running it, checking that the IR is still valid, seeing what it changed and whether it paid for itself. On any compiler built from toolkit passes, those are now `verify`, `trace` and `time`. They need no options threaded through the compiler, and they are available from the first day of a new pass. Trying a pass's effect means running under `skip([name])` and comparing. Finding the transformation that breaks a program means bisecting `fuel(n)`. Before this PR, each of these existed only for mid's optimizer and only as far as someone had threaded it.

**Iterating on IRs.** `trace` takes a `print` function, so an IR with its own printed form, such as the workbench's snapshots or a machine IR, is traced the same way as mid. `verify` takes any pass or function as its check, so an IR with its own verifier gets `-verify-each` by passing that verifier.

**Iterating on compiler architectures.** The architecture of a compiler is the arrangement of its stages: where lowering happens, which passes run before and after it, what is a module pass and what is a function pass. `tk.stage` makes any piece of code a named step, and stage-graph nodes are steps. A different arrangement can therefore be timed and traced stage by stage without new tooling, and provenance names whichever stage built each value.

**Supporting many compilers.** Typed, Q1 and Tix received all of this without a line of change, because they were already built from toolkit passes. The same applies to any future front end or backend. The cost of instrumenting a new compiler is now zero; before, it was one more set of `observe` options.

**Knowing which pass did what.** Provenance was designed to answer "where did this value come from", and it answered with `user` for most of ctk-c's optimized IR. With mid's passes under their own names, the Lineage view and `v.trace()` answer with the pass, the rule or the stage. That is the information a person changing an optimization needs.

## 16. What failed along the way

The diary records these failures:

- **Stage-graph nodes as actors.** The first version pushed each node's name as the actor, and the toolkit's example 14 failed because its documented trace changed: `+ 'mini    %i1 = add %6, %i       mini\n'`. Nodes became steps that are not actors.
- **Two wrong test expectations.** `skip(['select'])` does not throw, because `skip` answers only for passes, so a lowering of that name runs normally. And peephole on `f` produced as many values as before, so a trace that prints the size reported no change. In both cases the code was right and the expectation was wrong.
- **Mid hashes that differed.** As section 13 describes, the cause was two process-global name counters, not the refactor.
- **A lineage probe of an inlined function.** `scripts/04` on `sum_squares` failed with `Error: sum_squares is not in the mid IR`. The function is inlined everywhere and removed by `dead`; `main` is the function whose lineage can be shown.
- **A self-matching wait loop.** A first wait for the gate used `pgrep -f "tools/gate/gate.ts affected --base 0f36cec"`, which matches its own command line and would never end. It was replaced by a wait on the gate's process id.
- **The uu timing.** Section 12 describes why it was cancelled.

While building this report, two more problems appeared, neither in the PR's code. The workbench page and `scripts/04` failed outside the worktree directory with `no wasi-libc-… in …/_third_party: run npm run libc:fetch -w apps/c`, because the C library's sources are found relative to the repository's parent directory. Setting `CTK_THIRD_PARTY` fixed it. And the PR's worktree was in the middle of a merge of main (PR #24) by the coordinating agent, so the builds for this report used copies of 0f36cec and 02b1e7d made with `git archive`.

## 17. Open questions

- **Should the observation-only contract be checked?** It is tested for the built-in instruments and stated for user-written ones. The revision counters would make a check cheap in the toolkit's checks mode: record the target's revision before calling the hooks and throw if it moved. This report suggests it; the PR does not do it.
- **How should `fuel` count nested steps?** Section 11 showed that `used` can exceed `n` and that `last` names the enclosing module pass. Possible fixes include counting only steps with no changing children, setting `last` from the nested step that consumed the fuel, or giving module passes such as the inliner their own finer units of fuel (as LLVM's debug counters do within a pass).
- **Asynchronous code.** `tk.instrument` restores the previous instruments when `f` returns. If `f` is asynchronous, that happens at its first `await`, and later steps are not seen. `withBy` behaves the same way. All current users compile synchronously, so this has not mattered.
- **Analyses as events.** LLVM and MLIR report analysis computations. The design decided this is not needed yet. Revision-cached analyses would make the events infrequent, but timing them would show what each pass pays for its analyses.
- **The `input` step in the workbench's Wasm trace.** The emitter clones mid, and the trace treats the clone as new. A trace that followed clones back to their originals would avoid a step whose IR repeats the last mid step.

## Near-term next steps

- Run `scripts/05-uu-compile-time.sh 0f36cec 3` when uu's timing queue is short, to replace the laptop's rough numbers.
- Make sema's `symIds` and `tre`'s `peeled` counters per module, so output hashes do not depend on what a process compiled before.
- Decide the `fuel` semantics for nested steps and document them in the guide's section 14.
- Check the branch after main (PR #24's profiling) was merged into it. The merge was in progress while this report was written, with conflicts in `apps/c/src/cli.ts` and `apps/c/src/index.ts`, the two files both PRs change; it was committed as ae1a30e, followed by a workbench fix (58d9950). The figures and numbers in this report are from 02b1e7d, before that merge.

## Key points

- An instrument is a pair of hooks around every step. It observes, and its one control is to skip a pass. It never rewrites the IR, so the pipeline that runs is the one written, minus what was skipped.
- One function, `step()`, is the only place passes, rule sets, module passes, lowerings, stages and stage-graph nodes run. It is the place that already pushed the actor. Uninstrumented, it is a length check followed by the old code.
- The core computes self time (`ms - inner`) so that self times add up to the whole and timing instruments need no stack.
- mid's optimizer is now `tk.seq` and `tk.ifChanged` over named passes, run function by function in module order, which keeps its output identical.
- Provenance names the pass: `created by inline; simplify: moved to entry` instead of `created by user; user: moved to entry`.
- `trace` credits a change made by an enclosing step before a nested step to the enclosing step, by taking a quiet snapshot in `before`.
- `skip`, `only` and `fuel` bisect a miscompile to a pass, a function and a transformation. `fuel` counts changing applications, not executions.
- Typed, Q1 and Tix got all of this without changes, which is the reason for putting the hook in the toolkit.

## Inconsistencies in the sources

- **The workbench's Lineage before the PR did not say only `created by build`.** The diary (Step 2) says "before, every line said `created by build`", and the PR body says the view now shows the new names "instead of only `created by build`". Running `scripts/04` on 0f36cec for this report gave 71 `created by build`, 49 `created by user` and 69 `user: moved …` entries among `main`'s 121 lines (section 9). The claim that the view now names passes is correct; the description of the before state is not.
- **The design document's baseline differs from the diary's.** The design document reports, for the same program on CTK-026's tree, "`created by user` 16 times, `user` 5 times and `created by build` twice". The diary's baseline, and this report's rerun on 0f36cec, give 20 `created by build`, 15 `created by user` and 6 `user: …`. The records do not say how the design document's count was taken; the diary's numbers are the ones that reproduce. The PR #21 report quotes the design document's numbers.
- **The speedtest1 comparison was not against 0f36cec.** The PR body says "base (0f36cec) and head produce the same Wasm bytes for SQLite speedtest1, SQLite sqltest and Doom". The diary's comparisons against 0f36cec cover sqltest and Doom (Step 4). For speedtest1 the comparison is between 2591d78 and the head (Step 2). 2591d78 changes only the toolkit, so the claim is very likely still true, but it was not measured as stated.
- **The old trace did not report every pass.** The PR #21 report says of the old hooks: "A pass that changes nothing is reported too." That held for every pass except `tre`: the old `optimizeMid` called `seen('tre', f)` only when `treFunction(f)` returned true. This is one of the two reasons the new trace of `main` has 13 steps against 11 (section 10).

## Project files

- `packages/toolkit/src/instrument.ts`: `step()`, `tk.instrument`, `tk.stage`, and the six built-in instruments.
- `packages/toolkit/src/pass.ts`: `Pass._apply`, `tk.ifChanged`, `changes()`.
- `packages/toolkit/src/lower.ts`, `src/stages.ts`, `src/ir.ts` (`Module.fn`'s actor).
- `packages/toolkit/docs/guide.md` §14 "Instrumentation"; `docs/design.md`'s new decision "Instruments observe; they do not rewrite".
- `packages/toolkit/test/instrument.test.ts` (12 tests).
- `packages/mid/src/opt/pipeline.ts`: the optimizer as toolkit passes; `packages/mid/test/opt.test.ts`: the provenance test.
- `apps/c/src/index.ts`: stages, module passes, `optimizerBisection`; `apps/c/src/cli.ts`: `--time-passes`, `--verify-each`.
- `packages/backend/src/compile.ts`, `src/rv32/compile.ts`, `src/wasm/pipeline.ts`.
- `apps/workbench/src/ctk.ts`: the `Tracer` as instruments.
- The ticket: `ttmp/2026/12/07/CTK-027--pass-instrumentation-in-the-toolkit-…/` with `design-doc/01-pass-instrumentation-design.md`, `log/01-diary-pass-instrumentation.md` (Steps 1–4), `tasks.md`, and `scripts/01`–`06`. This report's scripts are `scripts/07` (the Lineage screenshots), `08` (the step events of Figure 1), `09` (Figures 1 and 2) and `10` (the `fuel` probe), with `log/02-diary-vault-report-for-pr-25.md` (branch commit 34ef0f9).

## Related reports

- [[PROJECT REPORT - compiler-toolkit - The Compiler Workbench - SQLite and Doom Compiled in the Browser, Every Pass Traced, One 6 MB Page With No Backend - A Technical Deep Dive|PR #21: the compiler workbench]], whose `observe` hooks this PR replaced.
- [[PROJECT REPORT - compiler-toolkit - Doom Off the Page Thread and a Profiler in the Compiler - Melts That Froze the Page 1.17 s, -fprofile on Every Engine, C Names for callgrind and gdb - A Technical Deep Dive|PR #24: runtime profiling]], which instruments the compiled program rather than the compiler.
- [[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive|The toolkit in TypeScript]], which describes passes, combinators and provenance as they were before this PR.
- [[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive|One IR under C]], which built the mid optimizer that now runs as toolkit passes.
