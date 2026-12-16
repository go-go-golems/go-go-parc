---
title: Compiling Common Lisp loops as guarded native control flow
aliases: [CTK-CL-022]
tags: [article, project, compiler-toolkit, common-lisp, compiler-optimization, native-code, static-single-assignment, performance]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Compiling Common Lisp loops as guarded native control flow

A Common Lisp function sums the integers from 0 through 9. The arithmetic implementation is already specialized. All eleven comparisons, ten additions and ten increments execute on their intended fast paths. The function still makes 104 requests to its Lisp runtime and enters generated code 66 times. Why does it have so much work left?

The original native backend can resume a Lisp function at many different instructions. A call, binding change, local exit or other service may require a precise activation in the runtime. A compiler can eliminate some of those interactions when it can prove the entire computation is local. Its obligation is to preserve the full Lisp behavior even when the proof depends on an assumption that becomes false halfway through a loop.

The implementation in CTK-CL-022 builds a second control-flow region inside an existing native function. It uses verified Lisp bytecode, a small dataflow analysis, the toolkit's Mid representation and its existing scalar arithmetic emitter. Successful executions reach the end of the function in one native invocation. A failed attempt can use ordinary execution from the original entry. The optimization introduces no alternative Lisp evaluator.

This chapter derives the restrictions needed for that design and tests them with numeric boundaries, changes to function bindings, multiple values and a separately lowered WebAssembly program. The measurements also identify a performance problem the optimization leaves unresolved. The same integer formula can take five microseconds or four milliseconds depending on whether a helper function occurs in the loop.

## 1. Start with transfers and results

Consider this definition.

```lisp
(defun triangle (n)
  (let ((s 0))
    (dotimes (i n s)
      (incf s i))))
```

The function returns 45 on input 10. A different spelling using explicit local control gives the same sum.

```lisp
(defun direct-triangle (n)
  (let ((i 0) (s 0))
    (tagbody
       next
       (when (>= i n) (go finished))
       (setq s (+ s i) i (1+ i))
       (go next)
       finished)
    s))
```

The expressions are equivalent for the ordinary integer inputs under discussion. Their macro expansions and the intermediate programs handled by a compiler can differ. At the beginning of the study, the following variants all produced 45. The observations come from a count-only run through the existing native backend on x86-64.

| Spelling | Fast operations | Requests | Native invocations |
| --- | ---: | ---: | ---: |
| DOTIMES with INCF | 31 | 104 | 66 |
| DOTIMES with SETQ | 31 | 64 | 56 |
| Explicit TAGBODY variant in the probe | 31 | 18 | 14 |
| DO with parallel updates | 31 | 77 | 43 |
| LOOP with SUM | 31 | 24 | 16 |

A **request** tells the runtime to act at a particular program point. A **native invocation** calls the generated target. At an entry where the next instruction already needs runtime help, the transfer analysis can issue a request immediately. This explains why these columns differ. For the first row, 107 Lisp words flowed into native computation and 56 flowed back.

The table also gives a useful experimental control. The arithmetic count is identical. A change confined to the implementation of an addition could affect the cost of those 31 operations, but it would leave the extra transfers, loading of values and reconstruction of frames. We therefore examined whether the implementation could execute more of the function between transfers.

[[CTK-CL-016]] introduces the general native execution mechanism. [[CTK-CL-RET5]] describes the earlier work on transfer demand, and [[CTK-CL-RET6]] explains when a compiled unit becomes available to an activation. The present work changes the computation inside an activated function.

## 2. What the machine has to preserve

An **activation** is the running state of one call. It contains the function, the program counter, arguments, lexical locations, operand stack and control state. An operand stack entry is a **packet**, an ordered sequence of Lisp values. A call may return zero, one or several values. A single-value context takes the first and supplies `NIL` when the packet is empty. Other contexts can use the entire packet or discard it.

A local variable can be private to an activation, shared through an indirect cell captured by a closure, or dynamically bound. Only the first of those representations has the property that a tentative assignment is invisible to any observer outside the computation. The distinction is determined by the compiler's binding analysis.

The preexisting execution path is resumable. In simplified form it does the following.

```text
choose an executable for this invocation
repeat:
    find the entry transfer at the current instruction
    if a machine operation is immediately required:
        return that request to the dispatcher
    pack the needed arguments, lexical words and function cells
    invoke the target on the activation buffer
    publish the modified values and the next instruction
    let the machine perform the requested operation
    continue with the resulting control state
```

A published request must be observable by the rest of the implementation. The debugger may inspect a variable. A condition handler may ask the machine to unwind through a cleanup. A collection may need the last surviving reference to an object. A variable that has no future arithmetic use can still be required at a request. This is one reason why the previous flow analysis keeps both an active set of locations and a separate set of future uses.

The proposed execution has another option at program counter zero.

```text
                                  ┌── checks fail ──► ordinary entry
                                  │                     │
input frame ──► tentative loop ───┤                     └─► resumable execution
                                  │
                                  └── completes ──► publish variables and final packet
                                                                │
                                                          DONE request
```

Consider the induction variable after the ninth iteration. If the tenth iteration fails a numeric check, the machine must still be able to run the entire loop from zero. A partially published value of that variable would be wrong. The attempt must therefore keep its local state separate from the activation buffer until it knows the final result.

## 3. Deciding which functions can attempt the optimization

The Common Lisp frontend has already expanded language forms before this analysis runs. An optimization for a particular surface spelling would miss the equivalent variants in section 1. Instead, `apps/common-lisp/src/world/native-loop.ts` examines one function in the verified bytecode.

The compiler records facts in named stages. `native.ts` adds the native stages through the toolkit's existing form graph.

```text
             Core ───────────────────► arithmetic kernel proof
               │                                  │
               ▼                                  ▼
           bytecode ───► flow ─────────────────► sites
                                                   │
                                ┌──────────────────┴────────────┐
                                ▼                               ▼
                         transfer demand             verification and Mid
                                │                               │
                                └──────────► executable ◄───────┘
```

`flow` gives the stack depth, active locations and ordinary and nonlocal successors of reachable instructions. `sites` proposes candidate optimizations and assigns positions in the native frame. A straight-line arithmetic kernel is already available for some functions. A loop is another kind of candidate. `transfers` determines the inputs required at each resumption. `verifySites` recomputes the required facts before lowering. A caller can select a transformation without providing the proof used by the emitter.

### Parameter and effect restrictions

An eligible loop has a known set of required arguments and directly owned lexical variables. The implementation declines captures, optional and keyword parameters and rest construction for this path. It requires a backward local `GO` and a reachable completion. It permits lexical binding and assignment, literals, local branching, statically identified exits, multiple-value operations of known shape and guarded calls to recognized primitives. A visible heap write, a user callback or a dynamic operation ends the proof.

For example, the following loop increments a shared list element.

```lisp
(defun update (n cell)
  (dotimes (i n (car cell))
    (incf (car cell) i)))
```

A replay after the first writes would add some indices twice. It would be possible to design a different optimization with explicit memory dependencies, alias checks and a continuation at each possible failure. That would require substantially more state. The current implementation leaves this definition on the ordinary path.

### Value counts at joins

Stack depth gives the number of packets. It says nothing about how many words each packet contains. To see why this matters, compare the two branches of `(if flag (values 1 2) (values 3))`. Each can leave one packet on the stack. The first has two words and the second has one.

The additional analysis carries a vector of packet widths. For example `[1, 0, 2]` denotes three packets occupying a total of three value positions. The zero in the middle represents the return of no values. It is distinguishable from a packet holding a single `NIL`.

```text
incoming[entry] = []
for each newly reached program counter p:
    widths = copy(incoming[p])
    apply the instruction's packet and binding rules
    for each possible successful successor q:
        require length(widths) == depth_known_by_flow[q]
        if q has not been seen:
            incoming[q] = widths
            schedule q
        else:
            require incoming[q] == widths
```

An argument or literal pushes a packet of width one. `VALUES k` replaces the last k single values by one packet of width k. `ONE` changes the top packet to width one. `MULTIPLE-VALUE-BIND` consumes a packet, binds available words in order and fills missing positions with `NIL`. A successful recognized arithmetic call replaces the function and its arguments with one value.

On a join, unequal vectors make the optimization inapplicable. The domain is deliberately simple. The first incoming edge assigns the only possible accepted vector. A later edge either confirms it or prevents the optimization. There is no sequence of wider approximations to revisit. A single traversal of newly discovered points and their edges suffices.

### Local exits

A `GO` and a `RETURN-FROM` can leave a nested expression with intermediate operands still on the stack. Their destinations must be statically unique, active and consistent with the declaration of the target. The compiler obtains the destination depth from the verified flow. A `GO` discards the excess packets. A block return also supplies the right number of values to the receiver.

```lisp
(+ 70
   (block out
     (dotimes (i n)
       (+ 123 (if (= i 2) (return-from out i) i)))
     7))
```

For `n = 3` the final answer is 72. The outer pending addition still needs its operand 70. The inner pending addition and its 123 have ceased to be relevant. For `n = 2` the result is 77. Both the retained prefix and the context of the returning value matter. Copying just the last result to the bottom of the stack would be incorrect.

## 4. Building the private computation in Mid

Mid is a representation used by several backends in this repository. It provides labeled control flow, basic blocks, typed scalar operations and an existing builder for static single assignment. The Lisp frontend owns the packet semantics, binding identities and permissible exits. Once those are known, the ordinary Mid components can express the private computation.

In **static single assignment** form, each computed value has a single definition. A source variable assigned in a loop can have a different current value on the entry edge and on the backward edge. A parameter of the loop header selects the value supplied by the incoming edge. In an untagged mathematical description, the triangular sum has the following shape.

```text
entry(n):
    jump header(0, 0)

header(i, s):
    if i >= n: jump done(s)
    jump body(i, s)

body(i, s):
    nextSum = checked_add(s, i)
    nextIndex = checked_add(i, 1)
    jump header(nextIndex, nextSum)

done(s):
    produce one result s
```

A real implementation also has an initial bound, a guard for each primitive and exits on arithmetic failure. `emitLoop` creates a `MidControl` and an `SsaBuilder` on the existing function builder. Three classes of variables enter its private construction.

- A lexical variable is indexed by the resolved binding identity. Two nested variables spelled `i` remain distinct.
- A packet word is indexed by its stack depth and position within that packet. The preceding analysis makes those positions known on each path.
- A remaining-work variable controls the maximum number of backward transfers in one attempt.

The emitter creates labels for the entry and the destinations of branches and local exits. It emits straight-line instructions until another label or a terminating edge is reached. A guard can change the builder's current block. Reads and writes therefore refer to the current block at the point of use. The emitter seals the labels after supplying the backward edges. A remaining undefined scalar indicates a missing definition and prevents successful construction.

The fallback label belongs to the outer resumable emitter. The private builder adopts that block so it can direct failed checks to the existing ordinary code. The existence of this extension point avoided a separate Lisp implementation of static single assignment. The same builder handles loops and partially known predecessors elsewhere in the compiler.

### Why the attempt has a budget

A loop can have a statically reachable exit that is never taken by a particular input. A synchronous native attempt that never returns would prevent the normal runtime from receiving another request. The compiler rejects backward transfers outside the counted local jumps. It decrements a remaining-work variable on each backward `GO`, including a jump to the same instruction.

The current budget equals `#x110000`, the size of the code space traversed by an existing CL-PPCRE character workload. A test checks the exact boundary, one additional jump and a nonterminating source loop with a reachable exit. The last case stops at the first ordinary request after the failed attempt. The budget bounds speculation. Execution of the original Lisp function can still take arbitrarily long. General asynchronous cancellation would require additional runtime support.

## 5. Proving the arithmetic at runtime

### Binding identity

A direct call in source code can still have a changed definition at runtime. Lisp permits tracing, and a program or its host can change a binding after a function has been compiled. The compiler records the identity of a recognized standard operator and its arity. The packed activation supplies the current callable and whether it is still the original primitive.

The guard checks the actual function operand against the packed binding and checks the original-primitive flag. An unbound function encountered during evaluation also returns to ordinary execution. A branch that never reads the changed binding need not fail its attempt. Testing both branches is important. Requiring every function to be bound on every possible path could conceal incorrect evaluation of a dead branch.

One test traces addition and checks that the trace contains exactly one entry and one result. Another substitutes a function that increments a counter and subtracts its operands. A third removes the binding and handles the resulting undefined-function condition. In every case the visible behavior belongs to the ordinary implementation after a declined optimization.

### Signed immediate integers

A word carrying an immediate integer has its low bit clear. For a mathematical integer `x` the stored signed quantity is `2x` in a 64-bit word. The immediate integer range is therefore

```text
−2^62 ≤ x ≤ 2^62 − 1.
```

The optimized implementation checks the input tags before accepting integer arithmetic. It can compare two encoded integers with a signed comparison because multiplication by two preserves order on this range. A predicate supplies the corresponding Lisp truth value. The representation also allows direct addition and subtraction of tagged integers, provided the signed result fits.

Let `X` and `Y` denote the encoded operands and `Z` the low word of an addition. Overflow occurs when both inputs have the same sign and the result has the opposite sign. The sign bit of `(X xor Z) and (Y xor Z)` reports that condition. For subtraction the sign bit of `(X xor Z) and (X xor Y)` performs the analogous check.

Multiplication needs a different rule. Multiplying `X` and `Y` directly would produce a factor of four. The emitter first shifts `X` right by one with sign extension, then multiplies by the still-tagged `Y`. The exact product is the required tagged value. A signed 128-bit result fits a signed 64-bit word exactly when its upper half is the sign extension of its lower half.

```text
raw  = arithmetic_shift_right(X, 1)
low  = multiply_low_64(raw, Y)
high = multiply_high_signed_64(raw, Y)
accept only if high == arithmetic_shift_right(low, 63)
```

The shared emitter in `native-arithmetic.ts` uses total machine operations and combines validity checks for the intermediate values. This applies to every step in variadic arithmetic. The final result can fit even when a partial result exceeds the supported representation. In `(* x y 0)` the mathematical answer is always zero for integer arguments. A large first product nevertheless invalidates this particular private calculation.

### Publication and failure

On success the private emitter writes the final values of every still-active direct lexical location. It publishes the entire packet and selects the last `done` instruction. The runtime performs the ordinary publication checks. An observer can inspect the result after publication and before the pending machine effect.

When a guard fails, the implementation records the outcome and continues with the ordinary path at the entry. It has left the input arguments and operand stack intact. A local variable that was tentatively assigned many times in the private graph has had no external effect. The machine does not need a table giving the partially updated state at every instruction.

The following program tests an especially important case. On the final iteration it exceeds the largest immediate positive integer. Its final difference is small.

```lisp
(defun promote-batch (n)
  (let* ((start (- 4611686018427387903 (1- n)))
         (value start))
    (dotimes (i n (- value start))
      (setq value (1+ value)))))
```

For positive `n` the answer is `n`. The ordinary numeric implementation constructs an exact larger integer along the way. The observation used for this study requires both the correct final answer and one recorded failure of the guarded attempt. Avoiding the computation entirely could get the first observation right while missing the second.

## 6. The configuration interface

The application exposes the selection at the same point as its existing arithmetic specialization. The following example isolates the contribution of whole-function loops. It leaves ordinary primitive call choices and other kernel choices unchanged.

```ts
import { native, onEntry, Session } from '@go-go-golems/ctk-common-lisp'
import { nativeWindow } from '@go-go-golems/ctk-run/window'
import { mid } from '@go-go-golems/ctk-mid'

function deployment(allowLoops: boolean) {
  const target = native(nativeWindow)
    .plan(mid.standard)
    .specialize(candidate =>
      candidate.kind !== 'loop' || allowLoops)
    .observe(event => {
      if (event.kernel) console.log(event.id, event.entry, event.kernel)
    })
  return onEntry(target).when(frame => frame.id !== 0)
}

const triangleDefinition = '(defun triangle (n) (let ((s 0)) (dotimes (i n s) (incf s i))))'
const session = new Session().use(deployment(true))
try {
  session.evaluate(triangleDefinition, 'triangle.lisp')
  const before = session.describe().native
  const { world } = session
  const values = session.call(world.intern('TRIANGLE'), world.heap.integer(10n))
  const after = session.describe().native
  console.log(world.heap.integerValue(values[0]), after.kernelHits - before.kernelHits)
} finally {
  session.close()
}
```

The selector runs during site analysis. A loop candidate exposes the function identifier, number of points, recognized calls and backward edges. It does not expose the private editable proof. A kernel outcome of one denotes a completed attempt. Minus one denotes a failed attempt. Zero means there was no attempt. The counter includes the preexisting whole-function arithmetic kernels, so interpret it together with the selected site.

A stage query such as `target.extend(formGraph, world).stages().describe()` is passive. Asking the graph for a computed node such as `sites` executes its dependencies. Confusing these two operations can cause a supposedly deferred build to run before a measurement begins.

## 7. Testing the guards independently of the program result

The permanent application tests exercise packet widths, empty results, missing multiple values, local returns, parallel assignments, binding changes, saved images, collection during observation, the work budget and structurally inconsistent proofs. The new eleven tests ran with checks both off and on for x86-64 and AArch64. The application ran 823 tests per mode and machine at this checkpoint.

The numerical investigation used a separate finite domain. Take the neighbors on both sides of each immediate endpoint and the neighbors of positive and negative `2^31`. Products near the latter values approach the signed immediate limit. Add the two signs of one and two, and zero. The resulting set has 17 different elements.

Ten functions combine addition, subtraction, multiplication, unary negation, cancellation, step functions and branching comparisons. Each receives every ordered pair drawn from that input set, with zero, one and two executions of its body. The zero case distinguishes returning an untouched object from using it as an arithmetic input. The second iteration can observe a value produced by the first. There are `10 × 17 × 17 × 3 = 8,670` different cases.

Each case returns a numeric answer and a second value encoding its branch history. A host program using arbitrary-precision integers computes both values. It also examines every actual partial arithmetic result to decide whether the private implementation should have succeeded. SBCL executes the same Lisp definitions independently. Each CTK deployment compares the returned packet with the independently calculated answer.

| Selected operation | Accepted attempts | Fallbacks |
| --- | ---: | ---: |
| Addition | 621 | 246 |
| Subtraction | 621 | 246 |
| Product | 500 | 367 |
| Addition followed by cancellation | 635 | 232 |
| Product followed by a zero factor | 547 | 320 |
| Variadic subtraction | 610 | 257 |
| Negation | 709 | 158 |
| Conditional increment or decrement | 736 | 131 |
| Selection with chained comparisons | 597 | 270 |
| Mixed comparisons and zero test | 739 | 128 |
| **Total** | **6,315** | **2,355** |

All cases matched. The status counts agree on both machines under both checking settings and for native standard Mid and WebAssembly baseline Mid. The ordinary VM and ordinary native configurations provided additional answer controls. WebAssembly tests a distinct lowering of the same Mid operations. It still shares the Lisp analysis, which is why the host computation and SBCL comparisons are valuable.

These results cover the stated finite set of inputs, including many cases specifically chosen to defeat checks on only the final answer. They do not constitute a proof of all possible signed computations. The representation argument and the execution checks support different parts of the implementation.

## 8. Measuring the cost of compilation and execution

Suppose a service loads a compiled file and calls one of its functions many times. Two choices can affect the time to obtain an answer. First, the service can generate native instructions when it installs each definition or wait until a call needs them. Second, it can select the loop optimization during generation. The first decision changes when it incurs a cost. The second can change both the cost and the work done during each call.

### 8.1 The experimental units

The source contains an arithmetic helper and seven functions that compute batches of results. A build worker writes a compiled file and exits. Each execution worker reads that file in a separate process. CTK uses one compiled file for all its policies in an experimental round. SBCL creates its own compiled file from the same source. The driver runs the following six policies in rotating order so that each has one turn in each position.

| Policy | Time of generation | Choice of code |
| --- | --- | --- |
| VM | No native installation | Verified bytecode |
| Ordinary | At installation | Existing native operations and kernels, loops deselected |
| Combined | At installation | Existing native choices plus loop candidates |
| Entry | When an activation needs code | Same choices as combined |
| Baseline Mid | At installation | Combined with the baseline Mid pass plan |
| SBCL | At file compilation | SBCL's compiler with its usual policy |

Six rotations give twelve builds and 36 execution workers. Four additional workers collect stage profiles separately because instrumentation can change timing. Each execution worker first evaluates the inline norm for a single element. It then visits the remaining tasks in forward or reverse order on alternate rotations. A first request for a particular input in that sequence can use code already installed for a different input.

The driver calibrates repetitions using the command round trip and timer resolution. It requests a collection, starts a separate measured batch and verifies the answer. CTK makes an invocation through `Machine.call` and extracts an integer in the host on every iteration. SBCL repeats the call in Lisp. The two measurements describe what an application obtains through those interfaces. For a small operation, the cost of entering and leaving Lisp matters considerably.

The measurements used the reserved timing processor on uu, an x86-64 machine. Run `r9877` recorded neighboring processor activity of 2.5% to 9.1% in the same cache group. The repeat, `r9883`, recorded 0.1% to 1.0%. The 256-element inline norm took 6.109 and 5.024 microseconds respectively under the combined policy. For the ordinary policy the corresponding numbers were 3,435.353 and 2,842.84. The following tables describe the quieter repeat. Both complete sets of records remain in the ticket.

### 8.2 Where generation happens

The CTK build took a median of 26.80 ms wall time and 25.03 ms CPU time for a 24,576-byte file. SBCL took 6.62 and 6.51 ms and wrote 5,546 bytes. It is important to examine the contents represented by those numbers. The CTK build has serialized a Lisp program and its literal data. The runtime still needs to lower the program to a specific target if the receiving session chooses native execution.

| Median per worker | VM | Ordinary | Combined | Entry | Baseline Mid | SBCL |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Process startup, ms | 792.35 | 797.05 | 787.54 | 783.46 | 793.27 | 11.88 |
| Load, ms | 13.52 | 768.17 | 983.94 | 13.66 | 1,047.66 | 0.26 |
| CPU during load, ms | 11.78 | 596.86 | 807.74 | 11.94 | 876.04 | 0.23 |
| Load through first result, ms | 14.92 | 769.19 | 984.36 | 282.80 | 1,048.14 | 0.29 |
| Worker peak resident memory, MiB | 148.92 | 195.56 | 267.70 | 236.76 | 270.19 | 43.68 |

Delaying installation reduced the work at load to a level close to the VM. The first result reveals the deferred cost. Obtaining it took 282.80 ms including loading. The process eventually linked eight programs occupying 118,400 bytes of target allocations. Both eager native policies using the standard Mid plan linked nine programs at load. Selecting the loop optimization increased the corresponding allocations from 127,984 to 132,080 bytes.

Where should we investigate compiler time? Across the two separate instrumented loads, time attributed directly to `allocate+emit` increased from 114.75 to 214.10 ms. Self time for `mid` increased from 25.63 to 49.97 ms. Both observations are consistent with compiling extra basic blocks. These samples locate work in the compiler. There is only one instrumented process for each choice, so repeated timings would be needed to estimate the cost of an individual change to a pass.

### 8.3 Where the loop optimization matters

The unit in the table is elapsed microseconds per complete function invocation in a calibrated batch. All time columns show medians over the six rotations.

| Function and argument | VM | Ordinary | Combined | Entry | Baseline Mid | SBCL |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Inline norm, 1 | 19.55 | 21.69 | 3.242 | 2.859 | 2.853 | 0.0158 |
| Inline norm, 16 | 206.85 | 185.70 | 3.324 | 3.357 | 3.456 | 0.145 |
| Inline norm, 256 | 3,204.53 | 2,842.84 | 5.024 | 5.461 | 5.568 | 2.106 |
| Norm with a helper, 256 | 3,670.70 | 3,834.10 | 3,959.44 | 3,613.85 | 3,717.52 | 2.648 |
| Triangular sum, 256 | 1,546.65 | 1,666.92 | 3.723 | 3.529 | 3.940 | 1.296 |
| Nested sum, 256 | 218,058 | 331,622 | 117.111 | 116.946 | 125.785 | 114.462 |
| Line rasterization, 256 | 4,111.28 | 4,719.05 | 5.603 | 5.179 | 5.848 | 2.778 |
| Late integer promotion, 256 | 1,382.26 | 1,884.25 | 1,871.80 | 1,866.33 | 1,814.64 | 1.286 |
| Visible mutation, 256 | 2,821.49 | 4,470.15 | 4,526.79 | 4,838.26 | 4,744.14 | 1.170 |

The nested sum computes the sum of the triangular numbers below its argument. Its inner body executes 32,640 times at 256. Ordinary execution invokes generated code 197,894 times. The combined implementation needs one invocation. The paired median ratio of combined to SBCL time is 1.022, with observed extremes of 0.786 and 1.032. Both implementations spend most of this invocation doing the computation.

The inline norm needs fewer arithmetic operations. Its ordinary implementation takes 1,798 native invocations at 256. The specialized implementation again needs one. Its paired median ratios to SBCL are 209.1, 20.8 and 2.38 for arguments 1, 16 and 256. Much of the difference in absolute time persists as the amount of arithmetic approaches zero. Additional optimizations inside the loop cannot remove the per-call work of entering it.

The last two rows show why it is useful to retain cases in which an optimization either fails its checks or is never selected. The promotion case records one failed attempt followed by 1,287 ordinary invocations. The mutation case gets no attempt. Three of the six rotations in each case recorded some saving relative to the ordinary policy. These measurements provide no consistent reason to pay for the optimization on those cases alone.

### 8.4 Charging compilation to a repeated workload

Within one rotation, let `L` be the extra time to load the module and `S` the time saved by a single steady invocation. Both have to use the same time unit. Suppose all calls in a process are to this one function and we charge it the entire extra load. The smallest number of invocations that recovers this cost follows directly from `k × S ≥ L`.

```text
for each rotation:
    L = load_combined − load_reference
    S = invocation_reference − invocation_combined
    if S > 0:
        report ceil(max(0, L) / S)
    else:
        record that this rotation gives no saving per call
```

The median increment over ordinary load is 209.11 ms when measured within rotations. Subtracting the two load medians would give a different value. The same distinction applies to the calculated crossing counts and ratios.

For the 256-element inline norm the crossing counts against ordinary execution were between 29 and 85, with a median of 69.5. Against the VM they ranged from 277 to 309 with a median of 294.5. At length one, the corresponding comparison against ordinary execution took between 4,070 and 12,841 calls. Every rotation recovered the extra load over ordinary execution with a single nested sum. The model deliberately omits startup, file construction, differences on first use and possible use of other functions in the file. A service with several hot functions would sum the savings from all of them.

## 9. A small source change with a large effect

The most informative control in this experiment uses two source programs that sum the same terms.

```lisp
(defun affine-norm (x y)
  (+ (* x x) (* y y)))

(defun numeric-batch (n)
  (let ((total 0))
    (dotimes (i n total)
      (incf total (affine-norm i (- n i))))))

(defun inline-batch (n)
  (let ((total 0))
    (dotimes (i n total)
      (let ((j (- n i)))
        (incf total (+ (* i i) (* j j)))))))
```

For nonnegative integer `n`, both compute `n(2n² + 1)/3` under the definitions shown. The result at 256 is 11,184,896. The caller that uses the helper makes 2,054 native invocations, even though the helper successfully executes its arithmetic kernel on every one of its 256 calls. The paired median ratio to SBCL is 1,475. The combined configuration saves time over the ordinary policy in only two rotations and over the VM in none.

The reason is a restriction of the proof. An arithmetic kernel describes the body of a particular function. The name `AFFINE-NORM` denotes the current function in a mutable definition cell. Redefining the name need not replace the already compiled caller. A compiler that simply substituted the expression above could silently ignore a new definition, a traced function, or a replacement with an observable side effect.

A subsequent experiment should test whether the caller can reuse the proof for a known definition. The decision has three parts.

1. Recognize an eligible callee using the same evidence the compiler requires when optimizing it by itself. Preserve the order of evaluating the arguments and the treatment of the returned packet.
2. Check that the current definition and every relevant arithmetic operator are still the ones justified by that evidence. A miss must preserve the original call and the effect rules in section 2.
3. Compare transfer counts, changed definitions, late guard failures, compilation cost and measured program time on both spellings. A reduction in the number of helper kernels is ambiguous unless the observations also establish what the caller executed.

The measured effect of choosing baseline or standard Mid for the inline computation is small compared with changing which operations reach Mid together. This result gives a concrete priority to the next investigation. It also explains why a compiler toolkit benefits from exposing selection, lowering and measurement as separate operations.

## 10. Reading the implementation and reproducing the observations

The relevant worktree is preserved in the compiler-toolkit history. The measured implementation is `8599848` with the ticket's measurement files. Commit `c438aa2` retains the follow-up arithmetic investigation. Begin with the following files under `apps/common-lisp`.

| File | Question to answer while reading |
| --- | --- |
| `src/world/native.ts` | Which analyses run before an executable is linked, and when are observers called? |
| `src/world/native-sites.ts` | Which candidate choices become part of an installation? |
| `src/world/native-loop.ts` | Which operations and packet shapes can the region handle? Where are its outputs published? |
| `src/world/native-arithmetic.ts` | How does each arithmetic operation establish that its result fits? |
| `test/native-loop.test.ts` | Which observations distinguish a correct fallback from a successful specialization? |

The evidence directory is `ttmp/2026/12/16/CTK-CL-022--compile-guarded-scalar-control-flow-for-native-common-lisp`. From the repository root, the following checks read preserved results without scheduling another performance run.

```sh
t=ttmp/2026/12/16/CTK-CL-022--compile-guarded-scalar-control-flow-for-native-common-lisp
python3 "$t/scripts/04-summary.py" "$t/sources/cl022-repeat.jsonl" |
  diff -u "$t/sources/04-repeat.tsv" -
python3 "$t/scripts/05-audit.py" |
  diff -u "$t/sources/05-audit.txt" -
```

The workload definitions are in `scripts/03-workload.lisp`. Read `scripts/03-paired.py` alongside the earlier CL-016 worker for the separation between building a file and using it. The ticket's `gate/53-paired.ts` defines an untimed control and the timing request. The arithmetic checks use `gate/54-edges.ts` and `scripts/05-edges.mjs`. Run `r10172` supplies the hardware observations. The ticket diary records the full commands, timing reservations, file hashes and unsuccessful intermediate attempts.

The implementation establishes a useful result within a precise domain. A private, fixed-shape computation can run from its entry to its final packet under explicit arithmetic and control guards. A complete runtime remains available at every declined attempt. Extending the domain now requires evidence about how definitions change across calls and how their effects become visible.
