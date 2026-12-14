---
title: "Reusing compiler stages across JavaScript, Typed and Elixir"
aliases: ["CTK-ROADMAP-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-ROADMAP-001]
tags: [project, compiler-toolkit, architecture, javascript, elixir, compiler]
status: complete
---

# Reusing compiler stages across JavaScript, Typed and Elixir

A programmer changes the inlining budget for a JavaScript function and asks for the resulting optimized code. The source, bytecode, training input and type observations are identical to those of the preceding compilation. Repeating the frontend costs time. Repeating training can also change the observation if execution reads mutable state. The compiler needs to identify precisely which values the new request requires, which values it may reuse and which values it may change.

The ten workstreams in [CTK-ROADMAP-001](https://github.com/go-go-golems/compiler-toolkit/blob/243340e/ttmp/2026/12/13/CTK-ROADMAP-001--composable-compilers-and-elixir/ROADMAP.md) produced a working answer for three clients. JavaScript and Typed use incrementally evaluated graphs. The C and JavaScript workbench presents observations from compilations. Elixir constructs executable programs with the same low-level facilities as the other languages. This chapter examines the interfaces in the integrated implementation at `5490a1b`. The scope is trusted compiler inputs, in-process sessions and the supported sequential subset of Elixir.

## A dependency graph for compiler values

An intermediate representation (IR) describes a program at one stage of translation. In the JavaScript compiler, Ign represents operations derived from bytecode. TJS represents the program after specialization using information such as observed numeric representations. Mid supplies typed operations, explicit control flow, functions and memory for execution and code generation. Each of these representations can describe many functions.

The graph in [whole/session.ts](https://github.com/go-go-golems/compiler-toolkit/blob/5490a1b/apps/js/src/whole/session.ts) answers a different question. Its vertices represent computations that produce compiler artifacts. A vertex depends on every input whose change can invalidate its result. A loop inside a function can produce a cycle in that function's control flow. The graph that computes the function remains acyclic.

```mermaid
flowchart LR
  S[Source] --> I[Ign]
  I --> P[Profile]
  T[Training choice] --> P
  I --> A[Specialized TJS]
  P --> A
  A --> B[Optimized copy]
  O[Optimizer options] --> B
  B --> M[Linked Mid]
  I --> M
```

One could keep a single cache indexed by source text and settings. That solves repeated requests for exactly the same compilation. It gives no way to retain a profile when the settings change. The graph explicitly represents the profile as an input to specialization and omits the inlining budget from its dependencies.

The following excerpt uses the interface exercised in [session.test.ts](https://github.com/go-go-golems/compiler-toolkit/blob/5490a1b/apps/js/test/session.test.ts). The supplied frontend reads a stored V8 listing and its matching source, then translates the imported program to Ign.

```ts
const g = jsCompilation<string>('retype.js', frontend)
  .set('training', 'record')
const original = g.get('optimized')
const reduced = g.set('settings', optimizerOptions({ maxCallee: 0 }))
  .get('optimized')
const restored = g.set('settings', {}).get('optimized')
```

| Computation | Runs after the three requests | Reason |
| --- | ---: | --- |
| Ign | 1 | The source is unchanged |
| Profile | 1 | Both training choice and Ign are unchanged |
| Specialized TJS | 1 | The observations are unchanged |
| Optimization | 3 | Each settings edit invalidates the current result |
| Linking | 0 | No request asks for the linked program |

Restoring the original settings produces a third optimization. The graph retains the current result of each stage. It does not retain all historical versions indexed by settings. The test compares the two configurations with independent compilations, verifies that the specialized representation stays unchanged and interleaves a second session. It then disables training and confirms that specialization runs again while the frontend count stays at one.

### Ownership of mutable representations

Suppose the first optimization inlines a call by replacing its result with the value computed in the callee. A later variant with a zero budget must still see that call. Invalidating the optimization vertex is insufficient if its preceding vertex has already lost the call. The JavaScript client clones `plan.tjs` before calling `optimizeTjs`. Downstream consumers that edit linked Mid must similarly acquire a private copy.

Typed independently exercises the same rule. Its compiler in `apps/typed/src/compiler.ts` retains the project and initial `r0` module, clones the module for the requested pipeline and selects RV32 when requested. Its stages have different names and value types. Both clients use the toolkit graph for dependency management and the pipeline for ordered transformations. A common list of stage names would add a constraint neither needs.

This is the basis for a long-lived compiler service. A process can retain the graph and request a new optimized representation with the same recorded profile. Inspecting an arbitrary earlier pass after the fact requires a saved observation or replay from a retained input. Stage reuse alone supplies no history of mutations inside a pass. The workbench already knows how to request instrumentation when the user needs a trace.

## Translating observable JavaScript behavior

The source generator and the V8 listing importer meet at `Program`. Retaining function identity in that representation lets the frontend associate bytecode sites with the correct source module. A source offset interpreted against another module could point to a syntactically valid but unrelated expression. This is why the browser integration tests include a second module and stale compilation results.

In `apps/js/src/translate.ts` the accumulator and registers become variables in a control-flow graph. Single static assignment form associates each value use with a definition. A join can require a different incoming definition on each predecessor. A loop poses a construction problem because the body may supply one such definition after translation has already reached the header. The shared variable builder defers completion until the predecessor set is known. Mid's `SsaBuilder` uses that algorithm too and specifies how to initialize its typed locals. Ign supplies its own register semantics, including exceptional edges.

A transformation must also preserve which effects have occurred. Consider a getter that increments a counter and returns an unexpected value. A guard after the getter may transfer control to generic execution. Starting again before the getter would increment the counter twice. The relevant implementation is split among `whole/guards.ts`, `whole/resumes.ts`, `whole/liveness.ts` and `whole/optimize.ts`. The tests in `apps/js/test/map-effects.test.ts` exercise the observable outcome. A comparison of generated instructions alone would fail to answer this question.

## From an operation to a browser observation

The workbench worker can retain a module with graph edges, live values and functions. The page needs a stable description that can cross a message boundary. For a concrete case, `Tjs.opNamed('untag_int32')` resolves the operation definition. Its static help describes the conversion. Supplying a real value to `help({ value })` adds the guard site and identifiers for highlighted operands. The session test serializes and reads this result as JSON and verifies the identifiers without running optimization.

`apps/workbench/src/js/compiler.ts` checks whether a result belongs to the current source. The pipeline adapter selects training and settings and records optimized TJS under instrumentation. The C adapter has its own worker entry. Their shared presentation code can display compiler observations without acquiring the ability to mutate a live IR. The resulting distinction matters for comparisons because a pinned observation must remain meaningful after an editor change.

## A shared program interface and different runtimes

Mid program construction in `packages/mid/src/program.ts` allows declaration before definition. Mutually recursive procedures can refer to stable function indices during body construction. The application supplies imports, module data, memory and exports. The executor in `@go-go-golems/ctk-run` can consume a prepared program directly. Decoding a Wasm binary at every boundary would force producers to serialize what they have already built.

The persistent native host now serves JavaScript and Elixir through `ctk-run/instance`. Repeated calls use the same module state until the instance closes. This is a second concrete use of host process management, argument transmission and trap handling. The languages still have different rules for representing heap objects.

The runtime experiment compared direct Mid and the JavaScript runtime construction system, RTQ. Each represented live references across an operation capable of moving an object. In both cases the marked reference returned `a8`. Omitting the mark caused the negative control to trap. The direct route needed three globals and the RTQ route thirteen. The experiment identified a common requirement to preserve live references across allocation and little benefit from making Elixir depend on JavaScript's runtime setup.

Elixir therefore lowers its ordered clauses and matches to Ex, then constructs a Mid program with local term layouts and collection code. A measurement on uu compared two variants of the same implementation. In the demo, specialization reduced allocations from 40 to 38. In a walk of 32,767 iterations it eliminated all 98,301 allocations and 18 collections. A tuple whose fields are immediately projected can disappear. A value that remains observable can still require storage. The two workloads show why the larger improvement cannot be extrapolated to every program.

## Reading the measurements

The integration review committed in `243340e` includes two local selections. The [73-item selection](https://github.com/go-go-golems/compiler-toolkit/blob/243340e/ttmp/2026/12/13/CTK-ROADMAP-001--composable-compilers-and-elixir/sources/handoffs.txt) covered compiler clients, execution, JS lowering and RTQ. The [60-item selection](https://github.com/go-go-golems/compiler-toolkit/blob/243340e/ttmp/2026/12/13/CTK-ROADMAP-001--composable-compilers-and-elixir/sources/public-api.txt) covered public packages, distribution, QuickJS, the workbench, the scheduler and the C client. Both passed. A gate item may run many cases. For example, the RTQ collector item reported 68 cases in each checks mode.

Earlier distributed evidence has a different scope. Request r5162 completed 656 items. Request r5385 passed JS on both hosts, including 126 collection stress cases per host, and failed C and JVM checks. Two earlier x64 JS requests exhausted their deadlines. The merged x64 JS request r5572 completed all 220 items in 117 minutes and 43 seconds. It recorded 769 passing tests with checks off and 662 with checks on, with 14 skips in the latter mode. The longer ticket deadline preserved the test selection. These observations do not establish an all-suite verdict for the combined tree.

The [Test262 audit](https://github.com/go-go-golems/compiler-toolkit/blob/243340e/ttmp/2026/12/13/CTK-COVERAGE-001--measure-language-coverage-against-pinned-upstream-suites/sources/test262.md) provides an example of a different denominator. The pinned suite contains 54,117 JavaScript files. The Ign selection includes 18,229 paths. The native selection samples 2,279. Among these, 531 pass by satisfying frontend negative expectations and 257 fail on Ign before native compilation. Of the remaining 1,491 candidates, 742 passed through the native path and 749 failed during compilation or execution. Describing every successful selection as a successful native execution would overcount by 531.

One measurement points to a useful next experiment. In the recorded native build, register allocation consumed 127,123 of 319,108 milliseconds for Acorn and 61,493 of 153,834 milliseconds for React SSR. That is about 40 percent in both programs. The result motivates measuring register allocation separately on fixed inputs. There is no before-and-after compiler build in that experiment from which to infer a regression.

## Further reading

The reports [[PROJECT REPORT - CTK-ARCH-001 - What a compiler can reuse after an optimization changes|CTK-ARCH-001]], [[PROJECT REPORT - CTK-API-001 - Defining passes and reusing specialization across compiler experiments|CTK-API-001]] and [[PROJECT REPORT - CTK-STD-001 - Sealed block construction and liveness for JavaScript and Mid|CTK-STD-001]] develop the experiments and shared algorithms. [[PROJECT REPORT - CTK-JS-RESTRUCTURE-001 - Bytecode identity and observable control flow in the JavaScript frontend|CTK-JS-RESTRUCTURE-001]], [[PROJECT REPORT - CTK-JS-RESTRUCTURE-002 - Speculative JavaScript compilation with explicit continuation and linking policies|CTK-JS-RESTRUCTURE-002]] and [[PROJECT REPORT - CTK-WB-001 - Following a JavaScript call through two optimizer configurations|CTK-WB-001]] follow a JavaScript program through its consumers. [[PROJECT REPORT - CTK-MID-001 - Building and executing Mid programs across compiler frontends|CTK-MID-001]], [[PROJECT REPORT - CTK-RTQ-001 - Choosing a runtime boundary for JavaScript and Elixir|CTK-RTQ-001]], [[PROJECT REPORT - CTK-ELIXIR-001 - Compiling ordered Elixir patterns into executable control flow|CTK-ELIXIR-001]] and [[PROJECT REPORT - CTK-ELIXIR-002 - Compiling sequential Elixir with a moving heap and precise roots|CTK-ELIXIR-002]] describe the executable program and runtime decisions.
