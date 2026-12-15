---
title: Guarded arithmetic in a live Common Lisp compiler
aliases: [CTK-CL-RET2]
tags: [article, project, compiler-toolkit, common-lisp, optimization]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Guarded arithmetic in a live Common Lisp compiler

Consider two expressions that use the same function definition.

```lisp
(defun polynomial (x y)
  (let ((square (* x x)))
    (+ square (* 2 y))))

(polynomial 3 5)       ; 19
(polynomial 1/2 1)     ; 9/4
```

The first call can execute entirely in machine integer arithmetic. The second requires a representation for exact rational numbers. The compiler can determine the operations in the body when the definition is processed. It learns which numeric representations the arguments require only when each call arrives.

A live implementation also permits the name POLYNOMIAL to acquire a new definition. A user can save the original function in a variable and invoke it later. If the compiler associates one optimized module with the spelling of a name, it can execute the wrong version of the function.

The second Common Lisp architecture review addressed these two decisions independently. A compiled unit consists of bytecode for one source form, a vector of its literal values and an optional executable for a specialized function. The unit owns that executable. An individual invocation establishes whether the assumptions behind that executable hold. This article derives the resulting arithmetic checks, follows one call across the native boundary and examines an experiment that removed apparently unnecessary optimization passes.

> [!summary]
> A finite set of 3,600 calls produced the same results as SBCL in nine configurations. Two passes were sufficient to reproduce the standard optimizer's module sizes on the programs used to choose them. One new expression required a later simplification. The example identifies a specific risk in selecting passes exclusively from earlier traces.

## The stages of one definition

A Session reads one source occurrence at a time. The occurrence contains the object that was read and the source positions of its parts. Resolution assigns a distinct identity to each binding. Analysis records captures and assignments. The result is Core, a representation in which a lexical reference identifies its declaration and a global function reference identifies a symbol.

The existing bytecode compiler creates an executable entry for each top-level form. Executing that entry installs the definition. The optional numeric backend extends the same graph with two nodes. The first recognizes a subset of Core and proves a safe input interval. The second emits an integer program in Mid, the toolkit's representation for scalar operations and control flow.

```mermaid
flowchart TD
    S["One source occurrence"] --> C["Verified Core"]
    C --> B["Verified bytecode"]
    C --> K["Kernel slots, dependencies and bound"]
    K --> M["Mid and selected passes"]
    M --> T["Link WebAssembly or native code"]
    B --> P["Compiled unit indexed by its literal pool"]
    T --> P
    P --> D["Call with evaluated arguments"]
    D --> G{"All guards true?"}
    G -->|yes| I["Untag, invoke, encode"]
    G -->|no| V["Bind an ordinary bytecode frame"]
    I --> R["Result packet"]
    V --> R
```

The graph represents one compilation. Inspecting its stages does not execute the top-level entry. This distinction is observable. The global function cell can remain unbound while a tool examines the optimized body. Sharing the occurrence also prevents a second invocation of a user-supplied reader macro.

A kernel is a sequence of operations whose operands refer to previously defined slots. Required parameters occupy the first slots. A literal or an arithmetic operation defines one more. An immutable lexical binding gives an existing slot a new lexical identity. In the example the resulting program has the following shape.

```text
0   input x
1   input y
2   multiply 0, 0      ; square
3   constant 2
4   multiply 3, 1
5   add 2, 4
    return 5
```

The compiler records that this program depends on the original functions denoted by the symbols `*` and `+`. Those identities come from the resolved operator positions. A user package can contain a different function whose printed name is also `+`.

A single binding can be used many times. The test for a chain of 62 successive doublings uses both operands of each addition to reference the preceding result. Substitution of initializer trees would introduce 2⁶² occurrences of the original argument. The compiler emits 62 operations. The length also tests the exact point at which doubling a positive one leaves the representation used for immediate integers.

## Deriving a sufficient guard

A word in the live heap is a signed 64-bit integer. A fixnum is an integer represented directly in that word, shifted left one bit. Its low bit is zero. The remaining signed range for the mathematical integer is

$$
-2^{62} \leq n \leq 2^{62}-1.
$$

Other values include handles to managed objects. For example, the arithmetic procedures can construct a larger integer on the heap. An unguarded machine multiply can wrap before the VM has any opportunity to allocate such an object. Inspecting only the final result can accept the wrapped value.

The kernel analysis chooses one nonnegative magnitude B for every input. Initially each parameter has interval [−B, B]. A constant c has interval [c, c]. Adding intervals adds the two lower endpoints and the two upper endpoints. The smallest difference uses the lower endpoint of the left operand and the upper endpoint of the right. The largest difference uses the opposite pair. The minimum and maximum of the four endpoint products bound multiplication, including when either interval crosses zero.

```text
fits(B):
    give each input the interval from -B to B
    for op in definition order:
        compute its interval using arbitrary precision
        if either endpoint is outside the fixnum range:
            return false
        append the interval to the slot table
    return true
```

The intervals can only widen as B increases. Binary search therefore finds the largest accepted B. A failing intermediate rejects the trial even if multiplication by zero later in the program would cancel it. If the analysis fails even at zero, the definition stays on the ordinary execution path.

For the function that computes the square of its input, the upper bound is B². The largest permitted B is 2³¹−1. The next magnitude has square 2⁶², which exceeds the positive limit by one. The tests use both signs of both magnitudes. A call just beyond the guard returns a heap integer from the VM.

The proof loses information. For the expression `(- x x)` the computed interval is [−2B, 2B], although both operands are identical and the true result is always zero. The resulting guard admits magnitudes up to 2⁶¹−1. The restriction affects selection even if the optimizer later proves that the compiled function can return a constant. Relaxing that restriction would require an argument about the semantics of the original computation, the intermediate representation and any effects that simplification removed.

## The moment of dispatch

The machine first evaluates the function and argument expressions. Their packets remain on the caller's stack while the machine considers a specialized call. In particular, consider the following two calls.

```lisp
(defparameter *seen* 0)
(polynomial (incf *seen*) 2)
(polynomial (incf *seen*) 1/3)
*seen*                         ; 2
```

The increment in the second call has already occurred when the compiler discovers that the other argument is a ratio. The machine must enter the general function with those existing values. Re-evaluating the call expression would increment the counter again.

```text
invoke(closure, evaluated):
    unit = lookup the literal pool referenced by closure
    if this unit has a specialized executable:
        check the function index and arity
        check every referenced primitive's identity
        check each argument tag and magnitude
        if the checks succeed:
            invoke the target once
            return the resulting packet
    initialize a bytecode frame using evaluated
```

The backend API uses `undefined` for a declined call. An empty packet is a successful call returning zero values. This matters when the caller consumes only a primary value, since zero values in that context produce NIL. A target that throws after starting execution follows the machine's ordinary cleanup path. The VM does not repeat it.

There are two distinct questions about redefinition. The first concerns the function being called.

```lisp
(defparameter *old* #'polynomial)
(defun polynomial (x y) (- x y))
(values (polynomial 3 5) (funcall *old* 3 5))   ; -2 and 19
```

The named call reads the new global function cell. The saved closure still holds a reference to its original pool. The machine indexes host metadata by that pool's stable handle. Both executables can therefore be live at once. When the last reference to an old pool disappears, a subsequent collection removes the pool. The machine prunes its metadata after observing a collection and closes any linked instance. An embedding can release the remaining instances explicitly with `session.close()`.

The second question concerns the operations used by the saved function. A test uses the embedding API to replace the multiply cell with the addition function. This is a compiler invalidation experiment using the host's access to the world. It makes no portability claim about programs redefining standard Common Lisp functions. A previously compiled square now returns ten at five. A new square defined during the substitution stays on bytecode. Restoring the original primitive makes the old specialization usable again.

## A shared scalar boundary

Before this review the closed Lisp compiler tests constructed requests to the native host directly. The public wrapper converted integer results through a number representation that could lose high bits. The live arithmetic adapter created a second need for exact transport. The first combined test exposed the mismatch even for the value 19 because the returned JavaScript value had the wrong type.

The native host already accepts hexadecimal words. The revised `NativeInstance.invoke` checks its declaration against the module's exported function type. Signed i64 arguments are represented by bigint in JavaScript, converted to unsigned 64-bit bit patterns for transport, and interpreted as signed values again on return. The other scalar types use number with their individual widths. A mixed result can therefore carry both kinds of value.

```ts
const instance = nativeInstance(program);
const params = Array<'i64'>(arity).fill('i64');
try {
  const [answer] = instance.invoke('run', args, { params, results: ['i64'] });
  // answer is a bigint containing the mathematical integer.
} finally {
  instance.close();
}
```

The example shows ownership for a single use. The session linker keeps the instance open across calls and returns a close callback. The Lisp adapter alone knows where to remove and restore the fixnum tag. The closed compiler still uses its own observation decoder. This separation also keeps the browser-facing application entry free of Node process dependencies.

The runner tests include both signed i64 endpoints, both signs of 2⁵³+1, negative zero, a rounded single-precision fraction and an empty response. A stateful test supplies a mismatched declaration to an increment function and then checks that the next valid call observes the expected counter. The JavaScript application now checks its i32 and f64 signature domain when it needs number results. Elixir's existing typed use required no change.

## Selecting passes from observations

A plan describes ordered occurrences of transformations. The same transformation may occur at more than one position. An observer sees the occurrence, its status and whether the representation changed. In the standard Mid plan the module inliner visits a cleanup sequence inside its own execution. An observed change to that region can come from a child transformation even when the program contains no call to inline.

The first experiment generated every expression of the forms `(outer (inner x y) x)` and `(outer x (inner x y))` where each operator is addition, subtraction or multiplication. That yields eighteen functions. The remaining four cover repeated multiplication, explicit sharing, cancellation and a product with asymmetric intervals. Three definitions had a change under the standard plan. In the repeated product, global value numbering replaced two equal computations with one. In the explicitly shared source the same value already had two uses.

The two leaf occurrences that changed during selection were initial simplification and initial global value numbering. Editing an independent copy of the plan makes a specific hypothesis executable.

```ts
const chosen = new Set(['cleanup/simplify', 'function/initial-gvn']);
const plan = mid.standard.derive('pair');
for (const step of plan.steps()) {
  if (!chosen.has(step.id)) step.disable();
}
const s = new Session().use(numeric(link).plan(plan));
```

The second shortened schedule adds `function/final-simplify` to that set. The empty baseline uses `mid.baseline`. Each trial starts with fresh IR. The instrumented observer counts only events whose status is executed. The following measurements sum the resulting complete WebAssembly modules, one per function.

| Schedule | Visits on 22 selection functions | Bytes on 22 | Visits on 3 new functions | Bytes on 3 |
|---|---:|---:|---:|---:|
| Baseline | 0 | 1,306 | 0 | 192 |
| Standard | 220 | 1,302 | 30 | 173 |
| Two occurrences | 44 | 1,302 | 6 | 181 |
| Three occurrences | 66 | 1,302 | 9 | 173 |

The following held-out expression accounts for the eight-byte difference between the two reduced schedules.

```lisp
(- (* x y) (* x y))
```

Initial simplification sees two separate definitions of the product. Global value numbering assigns a common identifier to equivalent computations when one can supply the other’s result. Here it proves that both refer to the same value. A second simplification can then replace subtraction of a value from itself with zero and remove the dead product. The original module had 62 bytes. The two-occurrence module had 61 and the three-occurrence module had 53. All three computed the same result.

A separate observation qualifies the use of change counters. The asymmetric product had changed IR and still took 65 bytes. A compiler deciding whether to run a pass needs a measure of its objective. A mutation of the IR, a smaller module, lower compile cost and faster execution are different observations.

## Interpreting the correctness experiment

For each function the driver selects zero, both unit signs, both signs of the proved magnitude, both signs of its successor, both fixnum endpoints, their adjacent out-of-range integers and one half. These definitions have twelve distinct coordinate values. The full ordered product gives 144 pairs per function and 3,600 calls for 25 definitions. SBCL evaluates the generated source independently. The script checks the complete printed integer or rational result and records the dispatch counters around every call.

The baseline bytecode VM and four plans on each of WebAssembly and x64 native produced 32,400 observations. The nine configurations share the same 3,600 inputs. Each linked configuration accepted 625 calls and declined 2,975. Five coordinates per argument are intentionally inside the guard, which explains the count of 25 accepted pairs per definition. This sample cannot estimate a production hit rate.

The observer reported 75 executed occurrences for the three-pass configuration and 250 for the standard one. Disabled slots still require scheduling work. The native backend also creates a separate host instance for each eligible definition. The experiment measures neither the cost of that arrangement nor the speed of a compiled call. The implementation retains bytecode as the default execution mode and the standard Mid plan as the default within explicitly selected numeric compilation.

## Cross-host qualification

The arithmetic grid used local Linux x64. The repository's full remote checkpoint r6848 separately exercised native execution on x64 and Arm64. Each host reported 230 Common Lisp, 12 runner and 28 Elixir cases in each checks mode. The JavaScript suites passed on both hosts with their recorded platform skips. The x64 toolkit suite passed 87 cases per mode. The independent replay of 800 selected Lisp expressions still matched 766 observations. None of the generated arithmetic cases contribute to that number.

The checkpoint had one failing item among 2,582. The Game Boy image test reported a block table difference at base 40800000 with checks off. The compressed and uncompressed variants share output names for their intermediate files. A concurrent write is a possible explanation. An unchanged rerun of the suite in r6944 passed all thirteen tests in both modes. The original checkpoint remains recorded as failed.

## Reading and reproducing the implementation

Within `compiler-toolkit`, start at `apps/common-lisp/src/world/kernel.ts` for the interval proof. Read `numeric.ts` and `backend.ts` for the optional graph and linking interface. Follow `Machine.invoke` and `Machine.prune` in `machine.ts` to see where arguments and resources remain live. The executable examples are in `apps/common-lisp/test/kernel.test.ts` and `numeric.test.ts`. The native runner and its tests are in `packages/run/src/native/instance.ts` and `packages/run/test/instance.test.ts`.

The experiment is stored under `ttmp/2026/12/14/CTK-CL-RET2--review-lisp-optimization-and-toolkit-reuse`. The guide describes the local Gate request. The generator in `scripts/02-grid.mjs` records each program, plan, bound, size and changed occurrence. Run `scripts/03-summary.py` with Python to recompute the tables from `sources/ablation.txt`. The implementation commits are `9079ac1`, `2afd7bc`, `04a0d9f` and `7d00043`. Commit `b7024bc` records the experiment.

General native execution still needs a representation for live references at collection points, calls that return arbitrary packets and transfers that cross compiled frames. A correct result on a scalar call tells us little about those operations. The next native design should begin with a function that allocates, calls Lisp code and exits across a cleanup, with the bytecode result available for comparison.
