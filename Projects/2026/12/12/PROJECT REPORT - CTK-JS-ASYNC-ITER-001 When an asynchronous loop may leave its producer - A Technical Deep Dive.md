---
title: "CTK-JS-ASYNC-ITER-001 – When an asynchronous loop may leave its producer"
aliases: ["CTK-JS-ASYNC-ITER-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-ASYNC-ITER-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# When an asynchronous loop may leave its producer

An application stops reading a stream as soon as it finds the first record it needs. The producer has a finally clause that releases its subscription. Can the application assume that the release is complete when execution reaches the statement after the loop? In CTK the answer depends on the producer's return method. If it returns a promise for cleanup, the compiled loop waits for that promise on an early exit.

## An observed order of effects

This program combines an asynchronous generator, an early break and a second loop over a synchronous array. The order of writes to `log` is the quantity of interest.

```js
return (async function collect() {
  const log = []
  async function* values() {
    try {
      yield 1
      yield 2
    } finally {
      log.push(await "closed")
    }
  }
  for await (const x of values()) {
    log.push(x)
    break
  }
  log.push("after")
  for await (const n of [Promise.resolve(3)]) log.push(n)
  return log
})()
```

The compiled result was `[1, "closed", "after", 3]`. Each element tests a separate property. The first request reached the body. The early exit reached the producer's finally clause before the next consumer statement. The second loop extracted a number from a promise provided by a synchronous iterator. The absence of 2 shows that leaving the first loop did not request another ordinary element.

## Two levels of promise handling

An iterator supplies a `next` method. Its result describes whether iteration has ended and, when appropriate, supplies a value. The asynchronous iterator protocol allows `next` to return a promise for that result. The value inside the result is a distinct field.

`src/ir.ts` implements the acquisition operation `async_iterator`. It first reads `Symbol.asyncIterator`. When present, the method is called with the source as receiver. If the method is absent, CTK obtains a synchronous iterator and adapts its results. The difference can be seen using a single promise `p = Promise.resolve(1)`.

| Source | What the iterator supplies | What the loop variable receives |
| --- | --- | --- |
| A synchronous array containing `p` | A result object with `value: p` | The number 1 |
| A custom asynchronous iterator | A promise for a result object with `value: p` | The original object `p` |
| An async generator executing `yield p` | A promise for a result whose value has already been awaited by the producer | The number 1 |

The middle row is easy to lose. An unconditional second await on the result's value would change the program. A native probe confirmed object identity in this case. The focused test checks that exact promise object in the log. The synchronous fallback alone unwraps the value it receives from the synchronous protocol.

## The control flow of break

The frontend already compiled ordinary `for...of` loops with a protected region. A flag tells the cleanup code whether the iterator is active. The compiler also associates a pending control transfer with the finally block. That transfer might request a break, a return from the enclosing function, or propagation of an exception.

The new code in `src/front/generate.ts` keeps this structure. It adds suspension after calling `next` and after calling `return`. The source position for each wait is the loop that requested it. This is a simplified listing of the resulting decisions.

```text
mark iterator inactive during advance
result = await iterator.next()
check that result is an object
if result.done, finish normally
read result.value
mark iterator active
bind the loop variable and execute the body
on early exit from an active iteration
    retain the pending transfer
    if return exists, await iterator.return()
    finish the pending transfer
```

Normal exhaustion has already established that the producer is done. A failed advance also leaves the body unentered. A continue targeting the same loop requests another result without leaving the protected region. Locating the flag updates on either side of the advance keeps these cases separate. When cleanup itself fails, the compiler uses the same exception and deferred-command code as synchronous iteration.

## A trace with two suspended activations

The runtime observer reported the following suspension events for a compact spelling of the example. Byte offsets are relative to each function. They are useful for finding instructions in this build, while the purpose identifies the kind of wait.

```text
values    1 start
values   31 await
collect  48 await
values   40 yield
collect 134 await
values  135 await
collect 243 await
collect 243 await
```

The generator first waits for a consumer. An ordinary yield in an asynchronous generator awaits its operand, even when that operand is the number 1. The consumer then waits for the result of its request. The suspension at offset 134 belongs to the call that closes the iterator. Offset 135 belongs to the producer's cleanup. They are in different functions. The last two events share one offset because the second loop makes one advance for the element and one for normal exhaustion.

```mermaid
sequenceDiagram
  participant C as collect
  participant Q as Iterator queue
  participant V as values
  C->>Q: next
  Q->>V: resume
  V-->>Q: yield 1
  Q-->>C: value 1
  C->>Q: return on break
  Q->>V: resume in return mode
  V->>V: await and append closed
  V-->>Q: complete
  Q-->>C: done
  C->>C: append after
```

## Several requests can exist for one frame

A caller can issue a second `next()` while the first is waiting on a promise. The generator has only one current program position. Resuming both requests against that position would give both operations access to the same writable register state. The runtime associates a queue with each iterator. Each record contains the operation, its argument and the resolve and reject functions for that request.

`HostRuntime.generator` implements a driver called `advance`. Its internal yields communicate pending waits to `drain`. A source-level yield, in contrast, produces an iterator result for the current caller. The queue removes its head only after the request has a result or an error. A rejection delivered at a source await or an implicit await inside yield can be caught by the surrounding compiled try statement.

The overlapping-request test submits two advances, a return carrying a promise for 8 and another advance. It observes 2 and 4, followed by a final value of 8 and an exhausted result. Cleanup runs once. A separate test injects rejection through a yielded promise and verifies that a later uncaught throw rejects its own request while the following advance still observes completion.

The loop can only wait for cleanup the producer actually initiates. If the consumer is indefinitely waiting for an external event, a queued return may itself wait. A service that needs immediate shutdown must also expose cancellation of its outstanding operation. That contract belongs to the service and its owner.

## Reproducing the study

The implementation checkpoint is `b71daa6` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-ASYNC-ITER-001--async-iterators-and-for-await`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-CLASSES-001 Compiling JavaScript classes that React can construct - A Technical Deep Dive|Compiling JavaScript classes that React can construct]]
- [[PROJECT REPORT - CTK-JS-TEMPLATES-001 Why a tagged template needs an identity in the compiler - A Technical Deep Dive|Why a tagged template needs an identity in the compiler]]
