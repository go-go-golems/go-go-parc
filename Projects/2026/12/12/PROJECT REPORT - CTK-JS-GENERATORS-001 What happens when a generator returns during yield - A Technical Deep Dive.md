---
title: "CTK-JS-GENERATORS-001 – What happens when a generator returns during yield"
aliases: ["CTK-JS-GENERATORS-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-GENERATORS-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# What happens when a generator returns during yield

A caller can ask a generator to return 9 and receive the string `"cleanup"` with `done: false`. The return value survives. The next call receives 9 with `done: true`. This behavior follows from the interaction between a suspended computation and a finally clause. Implementing it in CTK required the compiler to preserve a pending return across another suspension.

## A short program with four distinct pauses

A generator function produces an iterator. Calling `next` on the iterator runs the body until it yields a value or completes. Each operation returns an object whose `done` field tells the consumer how to interpret `value`. A value with `done: false` is an intermediate result. A value with `done: true` can be the final result of the computation.

I compiled this function body with the CTK browser entry. The first line returns the generator function from CTK's script wrapper.

```js
return function* notes(){try { yield 60; yield* [67, 71] } finally { yield "cleanup" }}
```

The following table records the observed operations. Constructing the iterator executes the parameter prologue. The caller then requests two values and terminates the sequence before it reaches 71.

| Operation | Value | Done | State after operation |
| --- | --- | --- | --- |
| `it = notes()` | iterator | — | Waiting to start the body |
| `it.next()` | 60 | false | Paused in the try block |
| `it.next()` | 67 | false | Delegating to the array iterator |
| `it.return(9)` | cleanup | false | Paused inside finally |
| `it.next()` | 9 | true | Completed |

The call to `return` supplies a new control-flow decision at a suspended expression. Exiting the try statement requires executing its finally clause. The pending decision and its argument must remain available until that clause finishes. An implementation that immediately marks the iterator complete on entry to `return` would suppress the cleanup effect.

## What the compiler saves

CTK emits adjacent suspension and resumption instructions. Each pair records the range of registers that may contain partial computations. A private frame holds their values, the current lexical context, the receiver and the formal parameters. On the next invocation of the interpreter an entry switch selects the continuation for that frame. The generator and async function drivers use the same `HostRuntime.activation` method to perform a step.

The listing for `notes` provides a way to check which state is active. I joined the instructions to the source positions emitted by the frontend.

| Site | Purpose | Suspend byte | Resume byte | Source offset | Local register range |
| --- | --- | ---: | ---: | ---: | --- |
| 0 | start | 4 | 9 | 7 | r0 |
| 1 | yield | 34 | 39 | 31 | r0–r4 |
| 2 | yield* | 71 | 76 | 41 | r0–r4 |
| 3 | yield | 115 | 120 | 69 | r0–r4 |

The first pause separates parameter initialization from body evaluation. A default parameter can call a function. In the native probe this effect occurred when the iterator was created, even when an immediate return prevented the first statement of the body from executing. CTK performs the initial step in the generator constructor and leaves the frame waiting at site zero. The first normal input has no source expression that consumes it.

## Delivering an operation to the suspended expression

An ordinary yield is an expression. In `const n = yield 4`, the value 4 travels out of the generator. The argument to the following `next` travels in and becomes the value assigned to `n`. The driver supplies a mode with the incoming value. The compiled code decides what control flow that mode implies.

```mermaid
flowchart TD
  I[Iterator operation] --> R[Restore registers]
  R --> M{Completion mode}
  M -->|next| V[Value of yield expression]
  M -->|throw| T[Exception at the yield site]
  M -->|return| D[Compiler return path]
  D --> F{Enclosing finally}
  F -->|yes| S[Save result and command]
  S --> C[Execute cleanup]
  C -->|yield| I
  F -->|no| E[Complete iterator]
  C -->|finish| E
```

The implementation divides this work between `frame_resume` in `src/ir.ts` and `FunctionGenerator.suspend` in `src/front/generate.ts`. The operation raises an injected exception where the original handler table applies. For an ordinary value or a return it supplies a small completion record. The generated branch for a return uses `doReturn`, which already understands nested finally clauses.

The frontend reserves a register for the deferred command and another for its result. In this example the result is 9. When cleanup yields, its saved register prefix includes those registers. Restoring that prefix lets the end of finally execute the pending command. A new abrupt completion in cleanup can itself change the result. Reusing the compiler's return logic keeps these decisions in one place.

## Delegation and ownership

The expression `yield* iterable` delegates requests to an iterator. The outer generator must keep that iterator between calls. Recreating it on every request would repeatedly yield the first element. CTK retains a native delegating generator for this purpose. The host handles the iterable protocol, including the case where the consumer injects an exception and the delegate lacks a throw method.

```text
if a delegate is active
    forward the operation with the supplied value
    if it yields, return its iterator result immediately
    if it throws, deliver a throw at the outer yield* site
    if it completes normally, use its completion value
resume the outer frame with the resulting operation
```

The distinction between a delegated yield and a new outer suspension matters when reading traces. Several values can come from one `yield*` site without the outer bytecode running again. In this run the outer activation resumed at offset 71 in return mode, suspended at offset 115 and resumed there in next mode. The value 71 in the input array and the byte offset 71 are coincidental.

## Tests that expose incorrect implementations

The focused test constructs two iterators from the same function. Their default parameters record separate effects. Advancing the first through cleanup leaves the second ready to yield its own first value. Injecting an exception into the second reaches its catch. Another example sends 7 into a nested yield, receives 8 as the completed delegate's result and verifies that the outer catch observes a missing throw method on an array iterator.

There are two distinct constraints on callers. A synchronous iterator cannot execute another request recursively while a step is running. A completed iterator has no continuation to resume. The driver handles both conditions before it enters compiled code. The host still owns the JavaScript iterator object. Full native generator prototype reflection and optimized machine-code continuations lie outside this implementation.

## Reproducing the study

The implementation checkpoint is `11f504d` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-GENERATORS-001--generators-and-yield`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-ASYNC-001 How an async function resumes in CTK - A Technical Deep Dive|How an async function resumes in CTK]]
- [[PROJECT REPORT - CTK-JS-MODULES-001 How JavaScript modules share state within one window - A Technical Deep Dive|How JavaScript modules share state within one window]]
