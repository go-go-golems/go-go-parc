---
title: "CTK-JS-ASYNC-001 – How an async function resumes in CTK"
aliases: ["CTK-JS-ASYNC-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-ASYNC-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# How an async function resumes in CTK

Consider the expression `2 + await x`. JavaScript evaluates the left operand before it asks for the value of `x`. The host may run other code before it finishes the addition. An implementation has to preserve the left operand, remember where to continue and arrange for the addition to run exactly once. This example exposes the main constraint on a compiler for asynchronous JavaScript. A function call may require several separate executions of its compiled code.

> [!summary]
> CTK stores the state of each unfinished call in a private frame. The compiled function specifies where it can stop and where it can continue. The host supplies the next value or exception. This division lets the toolkit's ordinary interpreter execute every individual step synchronously.

## One expression in three coordinate systems

I compiled the following function body with the browser entry. The initial `return` belongs to CTK's script wrapper. Calling `runtime.main()` produces a callable function. Calling that function produces a promise.

```js
return async function total(x) { return 2 + await x }
```

The two instructions below came from `printInstr`. The first column gives byte offsets in the function. Both instructions map to character offset 44 in the source, the beginning of `await`.

```text
 8  SuspendGenerator <closure>, r0-r1, [0]
13  ResumeGenerator  <closure>, r0-r1
```

The zero in brackets is the suspension site number. A site identifies a possible continuation within one function. A byte offset identifies the encoded instruction, whose size can change when the assembler widens an operand. A source offset identifies a location in the original text. An inspector can use the function's `positions` map to join these coordinate systems. It also needs an **activation**, the runtime identity of a single invocation. Two calls to `total` share the listing and have different saved operands.

The instruction names come from the existing V8 bytecode table. CTK assigns a convention to pairs emitted by its own source compiler. The `resumeKind` field identifies functions that follow this convention. Applying it to an arbitrary V8 capture would require understanding the state arrangement used by the captured program.

## What survives a return from the interpreter

The frontend first evaluates the operand of `await` into the accumulator, the implicit value used by many bytecodes. `FunctionGenerator.suspend` records the currently allocated register range. This is a prefix of the local registers, including temporary values needed to finish a larger expression. It can include values whose last use has passed. Computing the smallest possible live set would require a further data-flow analysis.

The host allocates a frame for each invocation. The translator adds it to the internal parameter list and excludes it from the declared parameter count. The source function still has one parameter. The frame carries two kinds of state.

| State | Why the next execution needs it |
| --- | --- |
| Site and waiting flag | Select a continuation and distinguish a suspension from a final return. |
| Context | Preserve the identity of bindings shared with nested functions. |
| Receiver, parameter slots and local registers | Recover values, including partial expressions and handler bookkeeping. |
| Completion mode and input | Deliver a fulfillment or raise a rejection at the source operation. |

The context entry is a reference. If an escaped closure changes a captured variable while the invocation is waiting, resumption must observe that mutation. Copying the contents of every context slot into a fresh scope would break this behavior. In contrast, two separate calls must retain separate local registers even when their promises settle in reverse order.

## Translating the continuation into control flow

CTK translates bytecode into `ign`, its intermediate representation for JavaScript execution. In this representation each computed value has one definition. A fresh execution of the interpreter cannot refer to definitions from an earlier execution. The translator therefore emits reads that define fresh values at the resume block.

```mermaid
flowchart TD
  E[Entry reads frame site] -->|initial| A[Evaluate 2 and x]
  A --> S[Save slots and site 0]
  S --> H[Return x to host]
  H -. promise completion .-> E
  E -->|site 0| R[Restore slots and resume]
  R -->|next| P[Add and return]
  R -->|throw| X[Enclosing handler or rejected promise]
```

There is a subtlety in `src/translate.ts`. The compiler discovers reachable instructions by following successors from entry. If it treated suspension like an ordinary return during discovery, the continuation could disappear as unreachable. During discovery it follows the adjacent resume instruction. During construction the incoming edge originates at the entry switch. The saved block ends in a return. Counting both paths as executable predecessors would leave the builder waiting for an edge that never arrives.

`src/verify.ts` checks that the pairs are adjacent and have matching register counts. A branch cannot jump directly into the restore operation. The instruction pair must remain within the same exception region. A rejection belongs to the try statement that enclosed the original await.

## The host and the exception path

The host invokes one step immediately. A synchronous effect before the first await therefore occurs before the caller regains control. On suspension the driver uses host `await`, including when the operand is a number. The following pseudocode isolates the distinction between errors from the awaited value and errors from executing compiled code.

```text
result = step()
while frame.waiting
    try
        input = await result
    catch reason
        result = step(throw, reason)
        continue
    result = step(next, input)
return result
```

The second call to `step` is outside the try that awaits the input. A throw from the resumed body must propagate according to its own handler table. Reinjecting that throw at the previous await could execute a catch twice. The `frame_resume` operation raises a rejected value inside the compiled exception path. The same machinery already handles exceptions from property reads and calls. Internal compiler errors remain subject to the runtime's existing internal-error policy.

## Reading the evidence

Calling `total(40)` yielded 42. The observer reported the following sequence, with absent fields omitted.

```text
total 1 enter
total 1 suspend 8 await
total 1 resume  8 await next
total 1 leave return
```

The resume event refers to the suspension at offset 8. Its associated restore instruction begins at 13. For an inspector, grouping events by activation ID and using the saved offset for both events pairs the wait correctly. The parent ID records an invocation active at entry. A service request still needs its own request ID. The leave event records the body's completion, which can precede settlement of a promise returned by the body.

The test suite also overlaps two calls with different receivers, captures, rest arguments and loop counters. Their final values are 15 and 11. A second test rejects inside a try, records the rejection in catch, awaits during finally and returns 7. Together these tests distinguish continuation state, observable order and exception handling. The remote typecheck passed in run `r4782`. The optimized execution tiers decline resumable functions pending a representation of suspended state in those targets.

## Reproducing the study

The implementation checkpoint is `c408744` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-ASYNC-001--async-functions-and-await-in-the-ctk-javascript-host-runtime`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-GENERATORS-001 What happens when a generator returns during yield - A Technical Deep Dive|What happens when a generator returns during yield]]
