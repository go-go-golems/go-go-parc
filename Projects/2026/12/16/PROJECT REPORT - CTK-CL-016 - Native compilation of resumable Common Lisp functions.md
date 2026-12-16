---
title: Native compilation of resumable Common Lisp functions
aliases: [CTK-CL-016]
tags: [article, project, compiler-toolkit, common-lisp, native-code, runtime, benchmarks]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Native compilation of resumable Common Lisp functions

A Common Lisp function can return several values, call a newly defined method, or transfer control to an enclosing handler. A callback can reenter the function while its previous invocation is suspended. This chapter describes a compiler that generates x86-64 and AArch64 machine code for such functions. We will follow one closure through compilation, call, suspension, collection, and resumption. We will then use measured compiler costs and execution counts to decide where the generated code is useful.

The implementation in CTK-CL-016 preserves an existing execution model. It compiles the verified instruction schedule into regions of direct computation. At the end of a region the generated function publishes its values and a program counter. The runtime performs the indicated operation, possibly entering another function. It selects the next region using the actual control state. Thus the same runtime can link compiled and interpreted functions, and a compiler pass can change the amount of work done in a region without acquiring responsibility for the entire language.

The distinction between correctness and performance is particularly important here. The native path executed the general corpus on both architectures. Guarded calls improved it on every matched workload and round. The combined native path still took **2.18 times the VM duration** across the eight programs measured on uu. The bytecode VM remains the default. The evidence below explains both the engineering value of the native backend and the cost that a subsequent compiler design must remove.

## 1. A closure with three ways to leave

Consider this program, taken from the relocation test in `apps/common-lisp/test/native-machine.test.ts`.

```lisp
(defun make-counter (n)
  (lambda (notify)
    (incf n)
    (unwind-protect
         (values n (funcall notify n))
      (note-finish n))))

(defparameter *seen* nil)
(defun note-finish (x) (push x *seen*))
(defparameter *next* (make-counter 40))
```

A function is a callable value. A closure also retains the lexical locations that supply its free variables. The lambda refers to `n`, a parameter of the enclosing function. Every call to the returned closure increments the same location. Replacing the definition of `MAKE-COUNTER` changes the function obtained by a future lookup of that name. It leaves the contents of the existing closure in `*NEXT*` intact.

The expression `(values n (funcall notify n))` requires two evaluations in order. The primary result of the first evaluation must survive the second. The second evaluation can allocate, call arbitrary code and transfer control out of the caller. On a normal return the protected expression produces a packet of two values. The cleanup must run before the caller receives them. On a transfer the runtime must preserve the transfer, including its destination and values, while running the cleanup.

We compile the definitions in a first session, close it and load the resulting unit in a second session. This procedure rules out a compiler accidentally using cells and function identities from the producer. The consumer requests native compilation, installs an observer that collects at each service boundary, then changes the selection for new submissions. The original procedure remains linked.

| Invocation | Action of the callback | Values observed outside the protected call | Cleanup history |
|---|---|---|---|
| First | Allocate a list and return its first element, one greater than the argument | `41` and `42` | `(41)` |
| Second | Throw the current value and `:STOP` to a surrounding catch | `42` and `:STOP` | `(42 41)` |
| Third | Invoke an enclosing restart with a fresh list | `(43)` and `(43 42 41)` | `(43 42 41)` |

Between the first and second calls the test replaces the constructor with one that closes over a different computation. The second call still increments the old cell. The third call selects native compilation for the enclosing expression as well. These observations exercise binding identity, state mutation, the lifetime of an object across a callback and the number of times each operation occurs.

The trace contains three entries to the closure at program counter zero, three applications of `resume` and one application of `cleanup`. This result often causes confusion. The instruction called `cleanup` records the packet obtained by ordinary completion and starts the cleanup body. A transfer starts that body from the unwinder with a pending destination already selected. All three paths reach `resume`. The application calls `NOTE-FINISH` three times. An assertion that counted only executions of the instruction named `cleanup` would reject the correct trace.

## 2. A minimal native session

At the ticket revision the following caller selects the native linker provided by the Run workspace. It uses the monorepo source condition `ctk-source` and requires the native toolchain available on the Linux workers.

```ts
import { Session, native } from '@go-go-golems/ctk-common-lisp'
import { nativeWindow } from '@go-go-golems/ctk-run/window'

const session = new Session().use(native(nativeWindow))
try {
  session.evaluate('(defun square (x) (* x x))')
  const [result] = session.evaluate('(square 19)')
  console.log(session.world.heap.integerValue(result))  // 361n
  console.log(session.describe().native)
} finally {
  session.close()
}
```

A session owns a Lisp world, its execution machine and the linked resources still reachable in that world. The elements of the returned packet are Lisp words. A word must be interpreted by its owning world. The example converts the returned integer before ending the session. An application that keeps a value over another submission must also respect the lifetime of the returned packet and register any longer-lived host reference with the heap.

The configuration object separates the selection of an optimization from observation of an execution. The first callback below is called during selection of eligible sites. The second runs once the mutable state of a stopped region has been published. This separation makes a controlled comparison possible.

```ts
import { mid } from '@go-go-golems/ctk-mid'

const stops = new Map<string, number>()
const target = native(nativeWindow)
  .plan(mid.standard)
  .specialize(site => site.kind === 'call')
  .observe(event => {
    stops.set(event.op, (stops.get(event.op) ?? 0) + 1)
  })

const configuration = target.describe()
const explanation = target.help()
```

The plan selects the Mid pipeline. The filter retains eligible call-site guards and declines whole-function integer specialization. A filter that always returns false is useful because it requires the ordinary generated path to handle every supported instruction. The configuration and help queries do not submit a form. Likewise, reading the copied request histogram in `session.describe().native` does not expose the mutable counter table owned by the machine.

`Session.use()` without an argument selects bytecode for new work. The compiled units already associated with existing definitions can still be called. This detail enables the relocation test and matters for a live environment in which a programmer changes compilation policies between submissions.

## 3. Where the two execution paths separate

The frontend has already assigned binding identities and described the value context of each expression when it produces Core. The scheduler converts Core into instructions for functions with explicit entries, literal references, lexical operations, packet operations and control records. Verification computes which instructions are reachable and checks the state required at each one. A single small-step machine can execute the result. The native backend uses that same verified order as a compiler input.

```mermaid
flowchart TD
    S["Source or relocated compilation unit"] --> C["Core with lexical identities"]
    C --> B["Verified Common Lisp bytecode"]
    B --> V["VM instruction dispatch"]
    B --> F["Flow, packet depth and nonlocal edges"]
    C --> K["Optional integer proof"]
    F --> P["Frame layout and guarded sites"]
    K --> P
    P --> M["Checked Mid functions"]
    K --> M
    M --> N["Machine code for one architecture"]
    N --> R["Publish a service request"]
    R --> D["Language machine"]
    V --> D
    D --> V
    D --> N
```

The graph is explicit in `apps/common-lisp/src/world/native.ts`. The backend receives a stage graph with `core` and `bytecode`. The node `flow` consumes the schedule. The node `kernel` independently checks the source computation for a restricted arithmetic specialization. The node `sites` combines the two results with the policy. The node `mid` checks the selected facts and emits the target-independent low-level program. A caller that inspects flow does not have to produce a shared object.

This separation also explains the role of Mid. The application needs lexical scope, restart destinations, multiple values and late function lookup. A low-level integer operation cannot recover those facts after the source has been erased. The Lisp stages decide how to represent each of them before asking Mid to transform blocks, loads and arithmetic. A different client can construct Mid from a different representation or use another backend. The reusable parts here are the dependency graph, the checks and transformations over low-level programs, and the fixed-memory execution interface.

### The verifier's state at a point

A `NativePoint` describes the instant immediately before the instruction at its PC. An entry has an incoming packet depth, ordinary successors, possible nonlocal successors, active lexical identifiers, lexical demand and an effect classification. The function separately records a sorted set of legal resumption PCs.

The two lexical sets answer different questions. A binding may have no more uses along the ordinary computational path, yet remain visible to a debugger. It can also be needed after an exceptional transfer into cleanup. The active set follows the extent of bindings. The live set follows possible uses along outgoing edges. Substituting one for the other can produce a plausible answer on normal calls while losing a binding during inspection or recovery.

A simplified description of the dataflow follows. The implementation additionally records when bindings are created, overwritten or removed on an edge.

```text
for each reachable point p
    determine ordinary successors from the checked schedule
    determine possible transfers from the enclosing control records
    record incoming packet depth and active lexical identifiers

repeat until no demand set changes
    for each point p visited backwards
        demand = union of live inputs at successors of p
        carry = bindings available before p whose old values survive p
        live[p] = reads[p] union (demand intersect carry)
```

Program counters refer to scheduled operations. A branch can reach two different successors. A call can return to the instruction after it or transfer to an older active destination. When a binding group requires an indirect cell or a dynamic special binding, the group is handled together. Separating individual writes from the effectful part of the group could make a partially initialized environment visible to Lisp.

`verifyNativeFlow` checks the information inferred for the scheduled functions. `verifySites` recalculates the structural facts needed by the emitter. An extension can replace graph nodes before resolution. The lowering must reject a changed packet layout or a guard attached to an unrelated call. Replaying the policy callback in the verifier would introduce a second decision and allow a stateful callback to select different sites. The verifier checks the selected sites against the program and the proof already supplied.

## 4. A complete calling convention for one region

The compiler classifies each scheduled operation in `native-abi.ts`. A direct operation can finish using local values and the memory made available to generated code. A guarded operation can finish directly when its checks succeed. A service requires the execution machine. This decision determines what must be published before crossing the boundary.

| Scheduled operation | Treatment | Reason |
|---|---|---|
| Literal, argument, supplied flag, branch, jump | Direct | The data or destination is already available |
| Read or assign an ordinary lexical location | Direct | The activation has a known field for its value |
| Read a captured cell or bind a special variable | Service | Indirection or a dynamic binding changes the ownership requirements |
| Form values, select the primary value, drop a packet | Direct | The schedule determines packet use |
| Retrieve a named function or call a recognized primitive | Guarded | A current definition can invalidate the specialization |
| Create a closure, enter a protected region, invoke a restart or return from a function | Machine operation | The managed world owns allocation and dynamic control |

### A typed view of the state

The machine represents an activation by a PC, the supplied arguments, a map of lexical slots, restoration order and a stack of value packets. The native code receives fixed locations within a signed 64-bit memory view. The layout is computed once per scheduled function. It uses distinct representations for fields even when all occupy the same physical width.

| Location | Contents | Interpretation |
|---|---|---|
| Header | `pc`, `exit`, `steps`, `fast`, `misses`, `kernel` | Raw control and accounting fields |
| Argument | Lisp word and supplied flag | Distinguishes omission from an explicit NIL |
| Local | Lisp word and modified flag | Allows publication of changed or newly bound locations |
| Function dependency | Current callee word and original-definition flag | Enables a comparison at the point of use |
| Value packet | Count and a statically determined number of words | Retains either a new result or a reference to the unchanged incoming packet |

The header offsets run from zero through five. Its values are machine metadata. The Lisp collector must never follow the integer PC as a pointer. In the owning world a tagged word can designate an immediate value or an object through a stable handle. The handle remains meaningful when the collector moves the object's storage. It still has to be reachable. An unreachable object can be reclaimed even though a copy of the numerical handle remains in an untracked buffer.

The compiler assigns offsets to each field in `native-frame.ts`. For one linked unit the application creates a `BigInt64Array` large enough for the maximum width over its functions. Each invocation can use the declared prefix for its own function. The following sequence explains why one buffer is sufficient even with recursion.

```mermaid
sequenceDiagram
    participant M as Lisp machine
    participant F as Frame codec
    participant N as Native entry
    participant S as Machine service
    M->>F: Pack the selected activation
    F->>N: Invoke with the temporary view
    N-->>F: Return the service PC and modified values
    F-->>M: Publish slots and packets
    M->>M: Record source location and notify observer
    M->>S: Execute the selected operation
    S->>M: Return values, transfer, or enter a nested call
    M->>F: Pack the activation now selected
```

At the point where the observer or service can reenter Lisp, the previous native entry has returned and the frame has been updated. The next invocation can reuse the scratch words. An implementation that invoked arbitrary callbacks from the middle of a region would invalidate this reasoning. In particular, a recursive entry could overwrite data still needed by its caller. The linker deliberately supports a synchronous computation with no such host calls.

### Multiple values without an arbitrary packet limit

Consider the two expressions below.

```lisp
(multiple-value-list (values))
(multiple-value-list (values nil))
```

The first result is NIL. The second is a one-element list containing NIL. Reading the primary result in an ordinary argument position gives NIL in both cases. Keeping only the primary result across a suspension would destroy information needed by `MULTIPLE-VALUE-LIST`, `MULTIPLE-VALUE-CALL` and a protected return.

A scheduled function may receive a packet whose total length could not be inferred when compiling the caller. An untouched incoming packet is represented by the count `-1` and a primary word, or NIL if the packet is empty. The full packet remains in the machine frame. An operation that needs the entire packet can return control to the machine. A newly formed packet has a nonnegative count, with zero representing no values. Since the number of operands of each explicit packet constructor is known, the compiler can bound the capacity required for newly written values at each stack depth.

This convention also allows store elimination. Suppose an expression generates an intermediate packet and immediately consumes it within the same basic block. The compiler can retain its operands as Mid values. When control reaches an observable edge, the compiler writes the information needed by that edge. A successful guard can publish the newly computed result. A failed guard must provide the original arguments and evaluated function to the machine operation that will now perform the call.

Six sample modules gave a concrete check of the transformation. Under the standard Mid plan the initial lowering contained 244 stores. Deferring writes gave 196 stores and preserved the aggregate 82 loads. The sizes of the corresponding Wasm programs fell from 4,843 to 4,421 bytes. These are static measurements of another representation of the same programs. They do not measure native execution time. A deliberately incorrect experiment omitted the writes on a failed guard. Seven tests failed, giving evidence that the suite exercises that path.

## 5. Dynamic control and the point of publication

The return from a native entry reports a service PC. The codec checks that this is an allowed stop, reads the current slot modifications and reconstructs each newly published packet. The service itself has yet to run. The driver then performs the operation recorded at that PC.

```text
while the driver has an active frame above its caller
    frame = currently selected frame
    if the frame owns a linked executable
        entry = frame.pc
        request = executable.resume(frame.id, frame)
        service = instruction at request.pc
        set the frame continuation after this service
        record service and source coordinates
        notify the observer with entry and request
    else
        fetch the next VM instruction and advance its PC
    execute the selected machine operation
    account for a return, a new call or an unwind
```

The program counter selected for ordinary continuation is provisional. A callback can signal a condition, transfer to a restart or throw to an enclosing catch. The driver must use the resulting dynamic stack to choose the next operation. Returning blindly to the instruction following the call would execute abandoned code.

A particularly useful failure in the control-flow analysis occurred inside a cleanup. The first transfer had already begun leaving a destination. A second `RETURN-FROM` referred lexically to the same destination, but that destination was no longer available for a normal transfer. The resulting control error could invoke a handler and continue at an enclosing catch. An independent observer recorded a transfer from PC 23 to PC 28 that the earlier analysis had missed. Looking up the lexically nearest matching name was insufficient.

The corrected analysis considers whether a pending transfer changes the validity of a lexical target. A service can also be interrupted by its observer. Even an operation that would normally only establish a scope may have to run a protected cleanup if the observer leaves nonlocally. The preceding published state, including the old cleanup's demand, must support the transfer. See `native-flow.ts` and the control cases in `test/native-flow.test.ts`.

Each of the following checks catches a different fault.

- Compare the actual activation with the statically described packet depth and set of active lexical identifiers. This can expose a missing binding restoration even when the final result was correct.
- Force collection while the application is suspended. This can expose a handle that exists only in the temporary native view.
- Replace a function after it has been evaluated as a callee and before the call is performed. This distinguishes the evaluated function from the present contents of its global cell.
- Allow the observer to interrupt an operation. This tests the recovery path before the service has taken effect.
- Count entries and the observable cleanup history. A restarted computation can produce the same numeric answer and still have duplicated a mutation.

## 6. Guarded calls and whole-function proofs

A resolved call contains a useful static fact. The compiler can sometimes identify a global symbol and a plausible primitive operation. A live Lisp program can redefine a function, and evaluating an argument can itself call Lisp. Therefore the static fact permits the compiler to generate a check. It does not establish which function the caller actually obtained.

For an eligible arithmetic call, the relevant comparisons include the evaluated function, the current cell and the identity of the original primitive. If the relevant values and representation checks agree, the generated operation can execute. When an exact result cannot be represented by the selected fixed-width operation, the general machine operation has to handle it, including any bignum allocation. A failed check returns to the same call with the already evaluated arguments. Re-evaluating the argument expressions would be visible to programs that mutate state.

The second optimization examines a complete arithmetic expression in Core. The analysis in `kernel.ts` propagates intervals through its supported operations. For multiplication it examines all four endpoint products. For a proposed magnitude bound, every intermediate interval has to fit the representation. A final result in range does not establish that an earlier multiplication could not overflow.

For example, the numerical benchmark includes the following definition.

```lisp
(defun affine-norm (x y)
  (+ (* x x) (* y y)))
```

If both arguments have magnitude at most B, each product has magnitude at most B² and the sum has magnitude at most 2B². An independent interval analysis may admit negative lower endpoints for the product of two occurrences of the same argument. Such a conservative bound may lose precision, yet remains usable when all the resulting intervals fit. The compiled function checks its dependencies and input range on entry. If a check fails it can still run the ordinary generated function.

The arithmetic grid compared 3,600 input results with SBCL in nine configurations. In each of eight compiled configurations, 625 entries used the bounded computation and 2,975 took the out-of-interval path. The remaining configuration was the VM. All answers matched. The size of this input set is 3,600. Repeating the same cases through another engine measures agreement across engines without increasing the number of different inputs.

## 7. Why the linker lives in the Run package

The language compiler knows where a lexical binding or packet belongs. It need not know how to assemble a translation unit, load an ELF shared object or check a typed-array view passed to a Node extension. The Run package owns the lower-level interface in `packages/run/src/native/window-image.ts` and `window.c`.

The linker accepts a restricted Mid module. It checks that the module has the required memory structure, that the indexed functions have the required empty scalar signatures, and that the offset and width of each permitted memory operation fit the corresponding declared prefix. The native module has no Lisp imports. The target-specific lowering can introduce operations of its own, so the implementation checks the relevant representation around preparation as well. The loader and the generated code are trusted components of this process. A fixed view bounds the intended data exchange. It does not make executing arbitrary native code safe.

A transport experiment preceded this choice. The existing process runner communicated scalar results over a line protocol. Two alternative calls operated in the same process, one using scalar lanes and one using fixed memory. The experiment used widths from the counter, warmed the implementations, balanced all six possible orders and checked the neighboring words. Each measured batch had 4,864 crossings, the size of the earlier repeated-edit measurement. Build and link time were excluded.

| Words | Scalar process, ns per call | In-process scalar, ns | In-process fixed memory, ns |
|---:|---:|---:|---:|
| 1 | 16,910.89 | 103.01 | 98.50 |
| 2 | 15,618.97 | 101.89 | 97.08 |
| 4 | 16,802.61 | 103.63 | 100.68 |

These are the medians of the repeat run r7672. The first run had concurrent activity on adjacent cores. Both observations were kept. The difference between the two in-process forms is small compared with the process cost. Fixed memory also permits different functions to require different amounts of state without changing the native call signature. That structural property justified the choice. The approximately 100 ns in the last column applies to the transport measurement. It excludes preparing a real frame, entering Lisp services and most work in an actual application.

## 8. Compiler cost, execution cost and the reference implementation

There are two independent questions in a comparison with SBCL. What work is required before a function can run? How much work remains on each call to a ready function? The answer to the first question depends on what the file compiler places in its artifact. An intermediate representation that is inexpensive to save can leave a substantial amount of code generation to the loader.

### Experimental design

The shared source is `scripts/40-program.lisp` under the ticket. The study used a squared integer norm, a counter with protected cleanup, a recursive generic visitor and an expression parser during development. Four further programs exercised bignums with ratios, nonlocal jumps with cleanup, a vector of unsigned bytes and optional parameters with keywords. These four formed the held-out set.

A program batch uses 256 inputs so that the byte-oriented case covers the entire unsigned octet domain. The harness calibrates the number of repetitions separately for each workload and configuration. It doubles the work until command overhead or a millisecond of timer granularity contributes approximately one percent or less. The measurement then uses fresh work. Each configuration runs in its own process, and the six configurations rotate through the six positions. Source compiler and workload order also change. Every reported batch has an expected checksum.

The configurations are the bytecode VM, general native code, native code with call guards, the combination of call guards and integer entry proofs under standard Mid, the same combination under baseline Mid, and SBCL. All five CTK consumers in a round load the same private intermediate artifact. SBCL compiles its own file from the shared source. These are the file paths and formats present when this ticket was measured. The subsequent durable file implementation is a separate change.

The timing job r7737 ran on CPU 15 of uu. The environment record shows activity of at most 0.1 percent on another logical CPU in its cache group. The six rounds, compilation and profile records produced 600 rows in total. Counts include a separate instrumented run, so the number of rows does not give the number of independent elapsed-time samples in any one cell.

### Cold operations

The compiler plus writer took a median 48.35 ms for CTK and 21.23 ms for SBCL. The experiment-specific CTK file occupied 237,468 bytes and the SBCL FASL occupied 20,055 bytes. The CTK file preserved reloadable intermediate programs. The native configuration constructed its target code during load. Comparing the two write times alone consequently omits part of the CTK compiler.

| Consumer | Startup, ms | Load, ms | First measured call, ms | Reported RSS, KiB |
|---|---:|---:|---:|---:|
| VM | 712.74 | 10.56 | 1.43 | 198,422 |
| General native | 714.65 | 1,034.82 | 22.28 | 281,840 |
| Native with call guards | 715.46 | 1,334.14 | 1.19 | 292,370 |
| Combined with standard Mid | 714.22 | 1,361.66 | 1.11 | 289,936 |
| Combined with baseline Mid | 714.87 | 1,282.57 | 1.11 | 288,406 |
| SBCL | 10.33 | 0.74 | 0.02 | 82,890 |

The combined consumer generated 22 native shared objects with an aggregate ELF file size of 320,320 bytes. ELF file size includes headers and metadata. RSS accounts for the process, including Node and its own managed heap. Neither is a measurement of the number of bytes occupied by Lisp instructions alone.

In a separate profile the Mid stage took 382.13 ms including verification. Target preparation and code generation took 485.03 ms. Assembly took 281.21 ms. Building the host loader once took 76.91 ms, while opening the 22 libraries took 2.31 ms. Several stage counters are nested. Instrumentation also contributes work. The appropriate measurement for end-to-end load time is the outer clock in the table.

The practical implication is that eliminating the cost of opening a file alone could recover very little of the observed load duration. Avoiding repeated assembly or repeated generation of an equivalent function would address substantially larger measured components. An experiment with code reuse would have to show that reused code could still read the receiving world's distinct literal values and definitions.

### Ready-program execution

Each cell gives the median wall duration in microseconds per batch. The last column is the independently compiled Common Lisp implementation running the same workload.

| Workload | VM | General native | Combined native | SBCL |
|---|---:|---:|---:|---:|
| Integer norm | 4,285 | 13,216 | 5,907 | 2.64 |
| Counter and cleanup | 6,284 | 23,180 | 18,161 | 4.16 |
| Generic visitor | 77,764 | 171,033 | 144,260 | 19.05 |
| Expression parser | 157,718 | 478,199 | 416,413 | 132.10 |
| Large integers and ratios | 8,275 | 19,864 | 16,110 | 248.77 |
| Nonlocal jump and cleanup | 1,930 | 6,487 | 3,928 | 1.47 |
| Octet vector | 5,153 | 21,451 | 16,415 | 0.85 |
| Defaults and keywords | 5,492 | 16,350 | 11,521 | 3.30 |

For a relative comparison the reducer forms the numerator and denominator from the same round and workload. It takes the median of those six ratios per workload and then the geometric mean across the eight workloads. A workload with a slow parser thus receives the same weight as one with a fast numeric loop. Dividing two displayed medians and averaging those quotients would compute a different statistic.

- General native execution took 3.0678 times the VM duration.
- Call-site guards gave a ratio of 0.7287 against general native execution. The guarded variant won all 48 pairs.
- Adding the arithmetic proof gave a ratio of 0.8150 on the integer norm. Across the held-out programs it was 1.0024. This experiment supports a benefit on the eligible expression and gives little evidence of one elsewhere.
- Combined native under standard Mid took 2.1818 times the VM duration. Baseline Mid took 2.1596 times the VM duration. Neither configuration beat the VM in a matched pair.
- The VM took 1,231 times the SBCL duration, and the combined native path took 2,677 times the SBCL duration, rounded to the nearest whole ratio. These figures describe the chosen programs and implementations on this host. They do not predict the relative time of an arbitrary Common Lisp application.

### Connecting the time to the implementation

The service counts suggest where to investigate. For the parser, the combined path entered 19,329 functions and executed 181,646 generated regions in one batch. It copied 1,583,645 input words into the window and published 114,182 output words. Dividing the region count by the function entry count gives approximately 9.4 regions per call. The program has many small calls, and each region has a fixed cost in addition to the instructions it executes.

A function-entry count can conceal this effect. The nonlocal jump workload entered one function but used 2,184 regions under the combined policy. The integer norm had 257 entries and 2,830 regions, including 256 successful uses of the integer proof. The large-number workload recorded 256 rejected kernel entries. A counter of generated functions alone supplies none of these distinctions.

The appropriate next measurement is a controlled change in the number of service boundaries or in the transfer work per boundary. One can hold the incoming program, target, initial session and expected packet fixed, select one proposed change and collect the same region, word and time measurements. A reduction in stores or a larger percentage of eligible guards is supporting evidence only. The criterion for changing the default is measured improvement of complete programs under equivalent behavior, including the cost of obtaining executable code.

## 9. Verification and reproduction

The application-level observer followed 17 cases with direct and relocated definitions and four library modules. The represented programs contained 210 functions and 3,838 reachable points across 102 program instances. The VM trace contained 3,943 steps. The generated trace recorded 1,365 service stops, 2,562 direct steps and two successful bounded computations. It recorded zero VM instruction dispatches for this probe. The difference in step totals is expected when an arithmetic proof replaces a schedule. The observations were repeated on uu and bling.

The first full checkpoint left 60 x64 JavaScript items unresolved after a timeout. The other 2,595 obligations passed. A proposed change to the scheduling allowance invalidated the fingerprints of previously completed work. That experiment was cancelled. Request r8518 used the original configuration, reused the 2,595 results and ran the remaining 60 successfully. The ledger contains **2,655 passed obligations**. Most of its 86 minutes and 34 seconds was queue time. The cumulative replay r7792 separately completed **42,612 items**. A Gate item may be an execution profile, a test file or an entire corpus. These counts are unsuitable as a denominator for language conformance.

For reproduction, use the compiler-toolkit source revision associated with CTK-CL-016. The core backend work and timing harness are present through `ff32cdc`. Later work changes the shape of both the executable and the persisted artifact. The ticket is `ttmp/2026/12/15/CTK-CL-016--general-common-lisp-native-compilation/`. Start at the following files.

| Question | Source or evidence |
|---|---|
| Which language operations can stop? | `apps/common-lisp/src/world/native-abi.ts` and `native-flow.ts` |
| How are cells, function dependencies and packets represented? | `native-frame.ts`, `native-sites.ts` and `native-mid.ts` in the same directory |
| What can be observed before an operation? | `machine.ts`, `backend.ts` and `apps/common-lisp/test/native-machine.test.ts` |
| How does a host open and release code? | `packages/run/src/native/window-image.ts`, `window.c` and `packages/run/test/window.test.ts` |
| How do I reproduce the correctness run? | `scripts/43-replay.sh` and `gate/86-native-evidence.ts` in the ticket |
| How do I recompute the reported numbers? | `scripts/42-summary.py` with `sources/cl16-paired.jsonl`, the 600 raw records |
| Where can I inspect unsuccessful attempts? | `log/01-implementation-diary.md` and the separate control, lowering and transport diaries |

The analysis command below operates on the archived timing data and does not submit another measurement.

```sh
cd ttmp/2026/12/15/CTK-CL-016--general-common-lisp-native-compilation
python3 scripts/42-summary.py cl16-paired
```

The implementation demonstrates that a Lisp-specific control representation can preserve late binding, multiple values and nonlocal transfers while using the same machine-code infrastructure as other languages. The resource and time measurements identify a more demanding problem. The compiler now has to retain more computation between suspensions and reduce repeated compiler work without losing the precise state that makes reentry and recovery possible. The next architectural review examines which of these obligations belong to a language and which justify a shared compiler component.
