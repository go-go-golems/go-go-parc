---
title: "Defining passes and reusing specialization across compiler experiments"
aliases: ["CTK-API-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-API-001]
tags: [project, compiler-toolkit, toolkit, typescript, optimization, documentation]
status: complete
---

# Defining passes and reusing specialization across compiler experiments

Consider an experiment on a profile-guided JavaScript compiler. Compile a program with the ordinary inlining budget. Set the budget to zero, examine the typed IR and then restore the original setting. A compiler toolkit can make this experiment precise if it can describe the parameter, name the operation it changes, retain the input to that operation and keep each variant's mutations isolated.

CTK-API-001 extends the existing TypeScript toolkit with these capabilities. This chapter follows the implementation from a parameter declaration to the run counts observed in two interleaved compiler sessions. It also examines the relationship between compiler definitions and the documentation a user sees while inspecting a real operation.

## The supported setting

Compiler authors write trusted JavaScript or erasable TypeScript. Pass callbacks run synchronously. An applicable step receives an existing toolkit function or module. An analysis can depend on that function's revision, and a mutating pass can change the graph. The worker and its host application decide when to execute user programs for profiling. A documentation callback also runs in the compiler's process and has access to the selected live objects.

The scope includes scalar integer, boolean and named-choice settings, ordered pipelines, stage dependencies and inspection of a selected operation. The work introduces no new language parser. TypeScript, ordinary property access and the toolkit's existing diagnostics already provide feedback at the relevant points of use.

Three different operations take place in this design.

| Operation | Example | Lifetime |
| --- | --- | --- |
| Define a parameter and pass | `tk.param`, `tk.pass` | May be shared by many runs |
| Bind a setting or derive a pipeline | `with`, `derive`, `replace` | A particular configuration |
| Materialize and transform artifacts | `graph.get`, `applyTo` | An individual compilation |

Separating them makes an important ownership question explicit. A configuration may be reusable even when the module on which it acts must be private.

## A parameter describes more than a value

The inline pass compares the size of a candidate callee with a budget measured in bytecode bytes. This parameter has an inclusive lower bound, a default and a user-facing explanation.

```typescript
const maxCallee = tk.param('maxCallee')
  .integer()
  .min(0)
  .default(MAX_CALLEE)
  .doc({
    summary: 'Inline budget',
    detail: 'Largest eligible hot callee in bytecode bytes.'
  })
```

The application uses the compiler's existing `MAX_CALLEE` value of 460. It was already the default in `apps/js/src/inline.ts`. The new API makes that policy visible to the caller. Zero is meaningful because it excludes any nonempty callee. The parameter reader checks integer representation and the declared bounds. A boolean has no corresponding numeric range.

A source mode is a different kind of decision. Its legal values form a finite vocabulary, and each choice can explain the consequences of selecting it.

```typescript
const mode = tk.param('mode').choice({
  body: { summary: 'Function body', detail: 'Return a result from the entry file.' },
  script: { summary: 'Script', detail: 'Use script scope.' },
  modules: { summary: 'Modules', detail: 'Link imports against project files.' }
}).default('body')
```

The key set gives TypeScript the union `'body' | 'script' | 'modules'`. The runtime reader checks own properties of the choice map. The descriptor returned by `control()` contains the kind, value, name, help and the applicable constraints or choices. The workbench can generate a selector from this object at build time. A CLI can use the same parameter's reader on the value produced by its argument parser.

The simplest alternative was a function with an optional number argument and separately maintained UI metadata. That is enough for a single caller. Once the JS compiler, capture command and browser all accept the same setting, a default change or new constraint would have to be coordinated across those callers. The definition now carries the information they have in common.

## Binding a pass

A pass defines the relationship between settings and computation. In the JS optimizer, inlining works on a module because it inspects more than one function. The following example leaves out the recording of statistics to make the invocation visible.

```typescript
const inline = tk.pass('tjs.inline')
  .params({ maxCallee })
  .doc(({ params }) => ({
    summary: 'Inline hot callees up to ' + params.maxCallee + ' bytes.'
  }))
  .module((module, settings) => {
    inlineHotCalls(module, { maxCallee: settings.maxCallee })
  })

const restricted = inline.with({ maxCallee: 0 })
```

The parameter map supplies the callback's settings type. The `with` operation checks the parameter names, reads the supplied values and creates a copy with a separate frozen settings object. The original pass still describes the default budget. Asking `restricted.help()` for a summary uses the new setting because the documentation callback receives the bound values.

Function passes can still request analyses. Their body receives the function, analysis results and settings. Existing value and rule machinery remains usable. An ordinary pass can report a change explicitly or allow the toolkit to observe a revision change. `tk.changes` uses the same pass mechanism for clients that need that answer.

Typed provided a useful second consumer. Its pass helper used to rely on shared bookkeeping to communicate the current module and changes. A Typed function already has an owning module. Reading that module from the function and observing each invocation removes the need for a separate mutable current-module variable. Typed's named pipelines now compose the actual passes used by the compiler.

## Derive a named sequence

In a compiler experiment the author often wants to change a single step and hold the rest of the order constant.

```typescript
const baseline = tk.pipeline('profiled', Tjs)
  .use(inline, virtualize, splitAccesses, eliminateLoads, retype)

const small = baseline.derive('zero budget')
  .replace('tjs.inline', restricted)

const keepLoads = baseline.derive('keep loads')
  .remove('tjs.eliminate-loads')
```

In this example the identifiers inside `use` denote applicable passes. The actual optimizer in `whole/optimize.ts` constructs the bound inliner and chooses whether to remove the load-elimination pass. The order lets virtual object analysis see operations introduced by inlining. Retyping then sees the results of the preceding transformations.

The pipeline builder creates a new sequence when an author edits it. An optional IR argument records the IR expected at application time. The ordered runner is shared with the existing sequence primitive. An application can therefore observe an ordinary pass through the same instrumentation whether the call came from a named pipeline or a direct composition.

An array of callbacks would express the order. It would require application code to identify the step being replaced, validate the replacement and propagate observations in the same way as ordinary passes. Building on the existing applicable-step interface keeps timing, trace collection and change reporting consistent.

A derived sequence still mutates its target. Applying the zero-budget sequence to the module already transformed by the ordinary inliner cannot recover a call whose body has been copied and removed. That is a property of the input to the experiment and leads directly to the second half of the design.

## A stage graph separates reuse from mutation

The source of the JS session is `apps/js/src/whole/session.ts`. It uses the toolkit's existing stage graph. Each node specifies its dependencies, and a request for a node materializes those dependencies as needed. The graph records the dependency versions that produced its last value.

```mermaid
flowchart LR
  S[source] --> I[ign]
  I --> P[profile]
  T[training] --> P
  P --> A[specialized]
  I --> A
  A --> B[optimized]
  C[settings] --> B
  I --> L[linked]
  B --> L
```

`training` accepts a supplied profile, an explicit request to record one or the unprofiled setting. `specialized` prepares the typed bodies and their generic continuations. `optimized` clones the typed module and applies the selected passes to the clone. `linked` consumes the resulting plan to build the whole program.

Setting a new budget changes `settings`. The next request for `optimized` observes a different version of this dependency. Neither the frontend nor the profile node depends on the budget. Both can return their previous results. Changing `training` calls for a new profile decision and new specialization. Changing `source` also invalidates translation.

The graph retains the last artifact at each node. It does not retain a history keyed by every value of the budget. Restoring a previous setting therefore performs another optimization. This is useful for the experiment because the final run tests whether an earlier mutation has contaminated the reusable input.

### The controlled experiment

The session test uses `apps/js/corpus/retype.js` and a frontend that translates a fixture. It constructs a second session with the same source so that shared mutable state would be observable. Here is the essential sequence, with the captured fixture lookup represented by `frontend`.

```typescript
const a = jsCompilation('retype.js', frontend).set('training', 'record')
const b = jsCompilation('retype.js', frontend).set('training', 'record')

const first = a.get('optimized')
const variant = a.set('settings', { maxCallee: 0 }).get('optimized')
const independent = b.get('optimized')
const restored = a.set('settings', {}).get('optimized')
```

The first result and the zero-budget result differed. Each agreed with a fresh build for the same profile and setting. The second session and the restored result agreed with the original. A saved rendering of the specialized input remained unchanged.

| Node | Computations in session A after the three requests |
| --- | ---: |
| `ign` | 1 |
| `profile` | 1 |
| `specialized` | 1 |
| `optimized` | 3 |
| `linked` | 0 |

These counts show exactly which work was avoided. Requesting optimized TJS required no native linking. The counts do not predict a particular latency improvement. For example, an experiment dominated by register allocation would require a separate measurement of the time spent in the backend.

The test then removes training. Specialization runs a second time and Ign translation stays at one. Replacing the input with `overflow.js` raises the translation count to two. These two changes test the edges of the graph in the opposite direction from the budget change.

## Documentation that depends on a real operand

A compiler author may know that a particular guard converts a tagged value to a signed 32-bit integer. A reader looking at a failure needs more information. Which continuation will receive control, and which values have been saved for it?

`Tjs.opNamed('untag_int32')` has two inputs. The first is the tagged operand. The second carries the bailout state. The operation's documentation callback reads the selected second operand and can include its site, destination and saved argument count. It also returns the operand identifiers as highlights. Without a selected value it supplies general guidance about fractions, negative zero and the limits of the signed representation.

```typescript
const operation = Tjs.opNamed('untag_int32')
const signature = Tjs.complete(operation.name)
const general = operation.help()
const specific = operation.help({ value: selectedGuard })
```

The completion result has two arguments, no attributes and an `int32` result representation. This comes from the operation definition. There is no separately maintained signature table. Documentation can be static or a function on definitions, fragments, rules, analyses, passes, parameters, pipelines and stages.

An initial inspection test assumed the ordinary profile would produce the desired guard. That assumption was false. A controlled profile restricted to small integer observations produced a real guard for the test. The serialized help then contained its exact site and the identifiers of both operands. The optimization node had still run zero times. This verifies that inspection can use an existing specialized artifact without launching the next stage.

## Retention and boundaries

Initially, invalidation marked the cached result stale while leaving the old value reachable until the next read. This mattered to the worker when it had finished linking and wanted to optimize Mid in place. The graph now drops its own reference immediately on `invalidate`. A consumer that already holds the result can continue to use it. A later graph read recomputes the node. A dependent can retain its own result until that dependent is invalidated or read again.

The test checks the node's actual reference and the subsequent computation count. It supplies no evidence about when a JavaScript engine will collect a particular object. Retention by an external view, an origin chain or a user-held snapshot remains possible. The workbench's deliberate choice of one successful source revision bounds the number of active source sessions per worker.

## Evidence and migration

The breaking API cutover is in `1bbcbdd`, followed by the JS session in `3d121ea` and typed choices and retention in `082f4d5`. The previous pass documentation calls were migrated to `doc` and `help`. The toolkit guide records the public signatures. The application consumers and negative type tests are essential parts of the migration.

The final focused check in `CTK-API-001/sources/choice-release.txt` passed 66 toolkit tests with checks disabled and enabled, the distribution build and its tests, QuickJS, JS type checking, and the two session tests in both modes. The earlier Typed checks covered its existing compiler examples. Browser behavior has a separate qualification in CTK-WB-001. These tests establish the definition and reuse contract for an in-process compiler. Persistent compiler services, cross-process artifact storage and replay from arbitrary points inside a mutating pass remain separate engineering questions.
