---
title: "Bytecode identity and observable control flow in the JavaScript frontend"
aliases: ["CTK-JS-RESTRUCTURE-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-JS-RESTRUCTURE-001]
tags: [project, compiler-toolkit, javascript, frontend, bytecode, control-flow]
status: complete
---

# Bytecode identity and observable control flow in the JavaScript frontend

The JavaScript application in compiler-toolkit has two ways to obtain bytecode. A source compiler can parse a program and emit instructions itself. A second implementation can read a bytecode listing produced by V8 and recover information the listing leaves out. Both feed the same verifier, translator, host interpreter and profiling code. This arrangement makes it possible to compare frontend behavior while holding the subsequent compiler stages constant.

This chapter examines what those two paths need to agree on, how to represent that agreement in TypeScript, and how to test the consequences of reorganizing the emitter. The worked example returns from inside a protected loop. It exercises the compiler's handling of evaluation order, saved values, exception handlers, iterator cleanup and suspension.

## The input domain and the artifact

The scope of CTK-JS-RESTRUCTURE-001 is the JavaScript syntax, source modes and V8 listing format already accepted by `apps/js`. It includes function bodies, scripts, supported module graphs and functions the source compiler can individually refuse. A source position in an instruction table is an offset in the corresponding file. A register count belongs to a function. A compiler-generated function may follow a suspension convention the host understands even though the corresponding facility cannot be inferred from a listing.

A `Program` owns the root function and a map of functions by address. The address is the reference another instruction or constant uses inside this program. The map preserves the relationships between the root and nested functions. The records hold decoded instructions, a constant pool, protected bytecode ranges, source positions, parameter and register counts, and identity information.

```mermaid
flowchart TD
  S[JavaScript source] --> G[front/generate.ts]
  V[V8 listing and source] --> I[import-program.ts]
  G --> P[Program]
  I --> P
  P --> Q[verifyFunction]
  Q --> T[translate to Ign]
  T --> H[HostRuntime]
  T --> N[Whole-program compiler]
  F[Module files] --> C[compileModules]
  C --> M[ModulePackage]
  M --> U[ModuleSession]
  U --> H
```

Several dependencies in this diagram are type dependencies. Creating a `Program` does not require a runtime object with a dispatch method. `program.ts` supplies the data contract and executable operations such as key ranking. The compiler writes ordinary records and the consumer can inspect them without constructing an emitter.

Two designs would have required less initial editing. We could have kept these records in the listing importer and exported them from a new name. That would retain a path from source assembly to listing recovery every time the generator needed to compute a key. We could also have moved all frontend logic into a single new package. That would leave the dependency inside the new package. Moving the contract and the few shared operations to their own modules solves the dependency problem directly. This subdivision is internal to the JS application.

### Why a constant pool needs more than primitive values

Consider the array literal `[1, , { n: 2 }, value()]`. A hole, a nested object and a slot filled by bytecode after creation have distinct semantics. An explicit `undefined` at index 1 would give a different answer to `1 in array`. A reused object at index 2 would make mutations in one evaluation visible in the next. Calling `value` during compilation would change when effects occur.

The `LiteralValue` union in `program.ts` distinguishes a primitive value, a hole, a computed element, an object and an array. `literals.ts` builds these descriptions. Source recovery can call the same routines after it locates the relevant syntax. The emitter can call them on an AST it already owns. That gives both producers a common interpretation of the constant pool without making the browser read a listing.

## Three identities of a function

A profile recorded on a previous invocation is useful only if the user of that profile can associate its observations with the right bytecode. The application uses three different identifiers.

| Field | Question it answers | Scope |
| --- | --- | --- |
| `address` | Which record does this constant reference? | One program |
| `id` | Which function did the user pick in a listing or trace? | A unique display name in one program |
| `key` | Which bytecode body do these observations describe? | Import, recording and profile matching |

The unranked key concatenates a function name, a hash mark and the first twelve hexadecimal digits of SHA-256 over the bytecode bytes. The length is part of the existing trace-repl convention. The digest is a discriminator for profile exchange. The system does not use it to establish trust in a program.

Imagine that two lexical scopes contain a function named `read` and the two bodies compile to identical instructions. A name and digest pair still occurs twice. `rankKeys` groups equal keys and appends `.1`, `.2` and so on in source order. The listing path recovers the order from positions. A unique key keeps its original spelling. Both producers apply the ranking rule before analysis needs the keys.

This distinction permits a useful regression test. Construct two functions with the same name and identical bodies. Check that two distinct ranked keys survive and that references resolve to the correct bodies. Separately, when the bytes change, the profile consumer must establish applicability again. A test that compares every generated instruction with a historical listing would prevent legitimate changes in emission and miss the question of profile ownership.

## Reducing the state visible to an emitter

The original `front/generate.ts` contained 1,891 lines. The extraction left 639 lines in the entry module. Counts alone cannot establish whether responsibilities became clearer. To see what changed, consider two operations on temporary registers.

1. An expression needs temporary storage for a receiver and a computed property key. The two values have to survive the evaluation of the right-hand side.
2. A control transfer through a `finally` block needs storage for a pending command and possibly its result. Both have to survive the execution of the cleanup code, which can allocate registers itself.

Both operations must allocate from a common sequence. If the implementations each kept a register counter, their live ranges could overlap. If every implementation could directly reset the generator's counter, a handler could accidentally discard a register another handler still needed.

The revised `FunctionGenerator` owns the counter and the maximum used by the function. Domain functions receive narrower TypeScript views of the generator. An iterator routine, for example, can ask for temporaries, emit instructions, bind labels and arrange suspension. It can express its needs without accessing every private field. A type-only import of the generator lets a handler name its required methods without introducing an executable import back to the dispatcher.

| File under `apps/js/src/front` | Responsibility in the emitted program |
| --- | --- |
| `generate.ts` | Function lifetime, recursive dispatch and shared allocation |
| `bindings.ts` | Lexical binding access and scope operations |
| `control.ts` | Abrupt completions, protected regions and deferred commands |
| `iterator.ts` | Protocol operations, stepping and closing |
| `iteration.ts` | Composition of loops, labels and protocol operations |
| `assignment.ts` | References, assignment and destructuring |
| `aggregates.ts` | Literal component evaluation |
| `operators.ts` | Operand evaluation and operation selection |

The simple alternative was a set of mixins on the generator. This would separate files while preserving full access to state through `this`. Passing a typed context makes each handler's dependencies reviewable. A general-purpose builder for AST visitors would add a second vocabulary for emitting the same bytecode. The ordinary TypeScript calls suffice for the tested paths.

## Worked example. Returning from a protected loop

The regression case in `apps/js/test/language.test.ts` runs a form of this function through the compiler and through Node.

```javascript
function first(xs, cleanup) {
  for (const x of xs) {
    try {
      return x
    } finally {
      cleanup()
    }
  }
}
```

Supply an iterator whose `next` method records an event and returns `{ value: 42, done: false }`. Its `return` method records a close and returns a completed iterator result. The cleanup function records an event. Depending on the test case it returns normally or throws the string `cleanup failed`.

The key observation is that computing `x` and completing the return are separate events. The return statement computes a result while the protected region is active. The implementation has to preserve that result until cleanup completes. If cleanup throws, the pending return is superseded.

```mermaid
flowchart TD
  A[Read first iterator result] --> B[Save return command and value 42]
  B --> C[Run cleanup]
  C -->|Normal| D[Continue pending return]
  C -->|Throws| E[Propagate cleanup exception]
  D --> F[Close unfinished iterator]
  E --> G[Close during exceptional exit]
  F --> H[Return 42]
  G --> I[Throw cleanup failed]
```

The diagram assumes that the iterator's close method succeeds, as in the fixture. Other interactions with closing errors are handled by the protocol emitter. In `control.ts`, the generator encounters active control records as it walks outward. A protected region records a command, stores the required result and transfers to the cleanup entry. Once the cleanup finishes normally, the selected command continues through the remaining outer control records. The loop has its own obligation to close the unfinished iterator.

In `iterator.ts`, `closeIterator` checks whether iteration already completed, retrieves the return method, calls it with the iterator as receiver when present and checks the result. A protected bytecode range surrounds the part that can throw. The emitter also accepts a suspension location for asynchronous closing. Register lifetimes therefore span operations that can suspend or resume execution.

The asynchronous version replaces the loop with `for await` and awaits the cleanup. The test compares both the completion and the recorded sequence against Node. The four combinations gave the following observations.

| Loop | Cleanup | Completion | Events in order |
| --- | --- | --- | --- |
| Synchronous | Returns | Value 42 | next, finally, close |
| Synchronous | Throws | Exception `cleanup failed` | next, finally, close |
| Asynchronous | Returns | Value 42 | next, finally, close |
| Asynchronous | Throws | Exception `cleanup failed` | next, finally, close |

A result-only assertion could accept an implementation that returned 42 and forgot to close the iterator. An event-only assertion could accept a compiler that ran the right cleanup and then returned 42 despite its exception. These observations are complementary.

## Reusing compiled modules without sharing execution

The module compiler produces a `ModulePackage`. Its file records describe dependencies, imported names, exported names and the program to evaluate. A host constructs a `ModuleSession` to instantiate them. The session owns its runtime, the map of module instances and the map of supplied libraries.

A module instance contains live cells, a namespace, dependencies, an optional suspended body and an evaluation state. A cell is a function returning the current binding value. Reading it at use time allows an importer to see a later assignment in the exporting module. Copying an export's initial value into the importer would change this behavior. Evaluation state records whether the instance is ready, running, complete or failed.

```typescript
const pkg = compileModules('main.js', files)
const first = new ModuleSession(pkg)
const second = new ModuleSession(pkg)
const a = first.run()
const b = second.run()
```

Here the sessions reuse the file graph. They each allocate their own instances. A second evaluation inside the same session and a first evaluation in another session exercise different behavior. This distinction matters in a workbench where the same input may be run repeatedly while its translated functions remain available for inspection.

## What the measurements establish

The import census followed local runtime dependencies before tree shaking. The original browser entry reached 17 modules. After separating the producers it reached 18, and after extracting the emission handlers it reached 26. The whole-program entry went from 50 to 48 during this work. The source path no longer needed listing parsing or source recovery. The final census found no additional runtime cycle. These counts are measures of dependency structure. They do not measure downloaded bytes or parse time.

The local emission request passed 26 cases with checks disabled and the same 26 with checks enabled. Type checking also passed. The detailed evidence is in `CTK-JS-RESTRUCTURE-001/sources/js-emission4.txt`. At the time of writing, distributed requests `r4990` and `r5002` were still checking broader language and integration coverage. Those results are separate from the local finding. The ticket log records subsequent verdicts.

For a code review start at `d0971e3`, which extracts the shared artifact and the host session. Then read `124a63b`, following the test from `language.test.ts` through `doReturn`, `tryFinally` and `closeIterator`. The remaining question for the optimizer is how the same identities and positions survive specialization, inlining and transfer back into generic execution. That question belongs to CTK-JS-RESTRUCTURE-002.
