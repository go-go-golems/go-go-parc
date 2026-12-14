---
title: "Specializing Scheme calls and measuring the cost of native tail transfers"
aliases: ["CTK-SCHEME-006 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-SCHEME-006]
tags: [project, compiler-toolkit, scheme, sicp, optimization, mid]
status: complete
---

# Specializing Scheme calls and measuring the cost of native tail transfers

The source program `(let loop ((n 100)) (if (= n 0) n (loop (- n 1))))` names one procedure. A Scheme compiler can represent that procedure as a heap object, read its entry number and select the corresponding body on every iteration. Here it can also prove at compile time which body will run. The recursive call then becomes a branch carrying the next value of `n`.

CTK-SCHEME-006 applies this distinction to the compiler in `apps/scheme`. In 55 selected SICP programs the original implementation emitted 487 Mid switches in aggregate. The new implementation emits none. These programs still contain **1,570 static indirect call or tail-call instructions**. The compiler has removed the shared procedure dispatcher while retaining dynamic procedure selection where the source requires it.

## The original call and its obligations

The original compiler at `802c1f9` represented an invocation as a state in a common apply function. An ordinary call entered that function. A tail call could transfer arguments to another case without adding a caller frame. The design made proper tail recursion explicit. It also required a code selection step even when a lexical binding established the target.

A correct replacement has several independent obligations. Evaluation of the operator and operands must observe the same mutable locations in the same order as the existing implementation. A procedure returned from a factory must still refer to that factory invocation. A tail transfer must preserve the return destination of the current procedure. An arity mismatch cannot turn into an accidental read of an unrelated parameter. These are the reasons a search for syntactic calls to a name is insufficient.

The implementation uses the existing Mid program builder, function table, typed direct and indirect calls and block arguments. The initial probe created a function that adds one and a forwarder that makes an indirect tail transfer. Both Mid and Wasm returned 42 for input 41. This checked the 64-bit result path before any Scheme-specific changes.

## Two decisions at different points in the compiler

The compiler first expands syntax and resolves lexical bindings. When the program captures continuations, `src/continuations.ts` rewrites calls to carry the return procedure and recomputes lexical ownership. Only then does [planCalls](https://github.com/go-go-golems/compiler-toolkit/blob/1f643dc/apps/scheme/src/calls.ts) analyze the procedures the backend will actually see.

The analysis asks two questions. At an application, can the compiler determine which function body to invoke? At a creation site, must it construct a first-class procedure value? The second answer can be yes even when the first answer is also yes.

| Situation | Callee selection | Representation |
| --- | --- | --- |
| Exact calls to an immutable operator-only lambda | Direct | Captured words and explicit arguments |
| Known lambda also returned as data | Direct at the known site | Tagged closure with a table slot |
| Rest arguments or a spread at a known site | Direct | Closure and general argument convention |
| Computed operator or binding written by `set!` | Typed table lookup | The evaluated procedure value |
| Known self call in tail position | Entry block | Simultaneous incoming arguments |

The identity used in the analysis is a resolved `Binding` object. A local variable that shadows another variable of the same spelling has a different identity. A single assignment invalidates the proof for calls through that location, even if the assignment occurs in a nested procedure. A read outside operator position marks the procedure as observable. Multiple creation sites for shared generated procedures conservatively retain closure objects.

There is also a timing condition on recursive initialization. In a recursive binding group a non-lambda initializer can execute code that reaches a later binding before its value has been installed. The planner therefore specializes the initial uninterrupted sequence of lambda initializers. It leaves later bindings available through their original cells. Named `let` retains the outer lexical resolution of the initial arguments, even though the expanded application now lies inside the recursive scope.

## Propagating the environment after removing a binding

Consider the following source, adapted from the regression suite.

```scheme
(define (make x)
  (define (read-x) x)
  (define (next)
    (set! x (+ 1 (read-x)))
    (read-x))
  (lambda () (next)))
```

A closure produced by `make` can outlive its activation. Calls to `read-x` and `next` have known code. If both bindings are removed, the escaping lambda needs a path to the mutable location for `x`. Passing the value of `x` would lose later assignments. Passing a new cell for every call would separate reads from writes.

The lexical free sets computed by expansion describe the source. The lowering plan constructs a separate set for the environment after eliminating bindings. It starts with the lexical set minus omitted bindings. A procedure that creates another procedure needs to supply that procedure's captures. A procedure that directly invokes a lifted sibling must also supply the sibling's captures. Both relations contribute edges to the following computation.

```text
pending = all procedures
while pending is nonempty
    remove a procedure f
    for each creator or lifted caller p of f
        for each capture b of f
            if p owns b or already captures b, continue
            add b to the captures of p
            schedule p again
```

This terminates because each set only grows and the program contains finitely many bindings. Revisiting a caller is necessary when mutually recursive functions learn about a capture in different iterations. An owned location terminates propagation because the caller already has it. The example creates two factories initialized with 10 and 19. Calling the first, second and first procedures in order produces `(11 20 12)`. The regression checks both the returned values and elimination of the two internal procedure bindings.

## Constructing the executable functions

[src/lower.ts](https://github.com/go-go-golems/compiler-toolkit/blob/1f643dc/apps/scheme/src/lower.ts) declares all functions before defining their bodies. A lifted function receives its captured words followed by the Scheme parameters. Each word is an `i64`. A captured mutable binding carries the address of the cell. A direct call therefore has exactly the inputs demanded by that function.

Procedures that still require an object share one table signature. Its first argument is the tagged closure. Next come an `i32` prefix count, an `i64` list tail and a fixed number of argument words. The largest fixed arity among boxed procedures determines the width. The prefix count distinguishes missing arguments from values whose bits happen to be zero. The tail carries additional arguments or the unconsumed suffix of an `apply` list. The callee checks its fixed arity or reconstructs the remaining arguments for a rest parameter.

For a computed operator, lowering evaluates the procedure expression before its operands. A test deliberately replaces that binding while evaluating the first operand. The first call must still invoke the original procedure. A subsequent call sees the replacement. After evaluation, the procedure tag guards the table lookup. The code slot selects a body while the tagged closure selects an environment. Two closures created from the same source site can consequently share code and still have independent state.

## Tail position, re-entry and captured continuations

A self transfer passes all new operands as block arguments. This implements simultaneous reassignment, which matters for a loop that exchanges two parameters. Re-entry installs fresh cells for mutable parameters. A closure saved on the preceding iteration therefore continues to observe the old location. For another known procedure the compiler emits `tail.call`. A dynamic procedure uses `tail.call_indirect`. The enclosing ordinary call retains its own return destination.

The execution regression in `test/engines.test.ts` checks mutual recursion, a dynamic self argument and a parameter swap at depth 65,537, the depth already used by the repository's mutual recursion example. All three computations contribute to one result. It is checked through Mid, Wasm and native x64 with repeated invocations on the latter two. A second regression captures a continuation, updates a lexical location from 1 to 40, resumes with 2 and checks that the result is 42.

## Measuring the change

The ticket contains [the baseline](https://github.com/go-go-golems/compiler-toolkit/blob/802c1f9/ttmp/2026/12/13/CTK-SCHEME-006--specialize-known-scheme-calls-and-eliminate-redundant-closures/sources/baseline.jsonl) and [the measurement program](https://github.com/go-go-golems/compiler-toolkit/blob/1f643dc/ttmp/2026/12/13/CTK-SCHEME-006--specialize-known-scheme-calls-and-eliminate-redundant-closures/scripts/calls.mjs). Each program is separately compiled. Its result must match the stored Guile observation before a measurement is accepted. A separate run invokes Guile 3.0.9, Mid, Wasm and the x64 host. All 55 programs match, including the Chapter 5 compiler and simulator computing 720.

| Metric summed across programs | Original | Specialized |
| --- | ---: | ---: |
| Core procedure definitions | 3,695 | 3,695 |
| Mid switches | 487 | 0 |
| Bytes allocated in the arena | 303,544 | 157,224 |
| Wasm module bytes | 1,349,655 | 979,553 |

The planner identifies 14,073 known applications and omits 2,769 bindings. A total of 926 procedures still need table slots. These are static counts across separate compilations, including repeated library code. They cannot establish the fraction of executed calls that are direct.

The allocation measurement subtracts the initial arena cursor from its value after one invocation. It counts all dynamic allocations in that range, including pairs and numeric objects. It excludes fixed storage and page rounding. Every program allocated fewer bytes. The total reduction was 48.2 percent. Wasm size decreased 27.4 percent across the corpus. The `register` program grew from 2,748 to 2,932 bytes, although its allocation fell from 320 to 216 bytes. Ten of its fifteen procedures still require slots. A separate function body and a general call interface have a cost even when fewer values are allocated.

## Native execution

The native experiment compiles each input to a shared object before timing. The existing specification host instantiates the module once per batch and repeatedly invokes `main`. The timer includes process launch, protocol traffic and execution. It stops before decoding and validating every returned word. Doubling the batch until the pilot takes at least 100 times the observed launch time limits the estimated launch contribution to one percent of that pilot. The table gives the median of three batches divided by their respective invocation counts.

| Program | Original µs | Specialized µs | Change | Ordinary-call control µs | Direct tails | Indirect tails |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| fib | 12.24 | 11.64 | −5.0% | 11.49 | 0 | 0 |
| prime-stream | 21.16 | 35.69 | +68.7% | 16.89 | 181 | 119 |
| metacircular | 21.59 | 43.77 | +102.8% | 14.99 | 471 | 80 |
| compile-factorial | 189.46 | 487.06 | +157.1% | 126.59 | 2,627 | 3,452 |

The first measurements ran separately on uu as r5578 and r5651. The host was busier during the second measurement. To reduce that source of uncertainty, r5694 compiled three variants in one job and rotated their order across the three rounds. Each variant received the same batch size for a given program. The ordinary-call control kept self loops and changed the remaining tail transfers into ordinary calls. It produced the same answers on these four finite inputs. It can overflow the stack on deeper inputs and is excluded from the application.

The last two columns come from a separate, untimed run with Mid's `profileMid` block counters. The instrumented program reserved its observed memory high-water mark before placing the counters. This prevented the Scheme allocator from overwriting the observations. Each count is the sum of visits to blocks containing the corresponding instruction, weighted by the number of those instructions in the block.

The native path in `packages/run/src/native/runtime.c` packages each transfer into a request with slots for arguments and results. `prepare_tail` calls `calloc`. The driver in `ctkw_tail_invoke` executes the next entry after the current function returns. It discards finished requests and copies the final result. The backend also emits a wrapper for functions that can make a tail request. These costs are outside the Scheme arena. They explain how reducing the number of Scheme allocations can coincide with more native work.

For `compile-factorial`, the difference between the specialized and ordinary-call variants is about 360 microseconds per program, or roughly 59 nanoseconds per measured transfer. This includes wrapper entry, argument marshalling, request allocation, dispatch and return. The comparison cannot attribute the difference to any one of those operations. The largest individual sample was also slower than the median in two of the three variants. The measurements identify a performance issue on this host and workload. They are insufficient to predict a general speedup from any proposed repair.

The corrected workspace passed 82 tests per checks mode and typechecking. Distributed checkpoint r5672 confirmed all 25 items, including those 82 tests in each mode on both x64 and AArch64. Both modes checked all 1,240 Chibi events independently and in one original-source Mid program. [PR #111](https://github.com/go-go-golems/compiler-toolkit/pull/111) also added a regression for an unused variadic initializer. A procedure with no callers still has a compiled body. Its rest parameter must be supplied even when no application could have triggered the arity check during planning. The fix classifies variadic procedures at declaration time.

The paired experiment and the dynamic transfer counts are recorded under `ttmp/2026/12/13/CTK-SCHEME-006--specialize-known-scheme-calls-and-eliminate-redundant-closures/sources` in `scm-paired.jsonl` and `transfers.jsonl`. CTK-RUN-001 follows the runtime issue across Scheme, Elixir and the native Mid clients.

## Boundaries of the result

The planner uses lexical proofs. It does not speculate about a parameter that usually receives one function. Such a specialization would need evidence about the target distribution and a correct path for every other procedure. Inlining would require a separate study of module growth. Tail transfer also leaves the lifetime of allocated data unchanged. A computation that allocates an unbounded list still needs a reclamation policy.

See [[CTK-SCHEME-005 report]] for the Chibi oracle and [[CTK-SICP-001 report]] for how the textbook programs were selected.
