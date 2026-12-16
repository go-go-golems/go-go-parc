---
title: Stable slots and native call boundaries in Common Lisp and Scheme
aliases: [CTK-CL-RET5]
tags: [article, project, compiler-toolkit, common-lisp, scheme, garbage-collection, native-code, compiler-optimization, benchmarks]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Stable slots and native call boundaries in Common Lisp and Scheme

A single native execution of a parser required 181,646 requests to its Lisp runtime. The compiler initially invoked a machine-code function for every request. An analysis of the possible entry points showed that 85,640 of those invocations performed no direct computation. A separate analysis found that the code read only a fraction of the arguments supplied by the runtime. Together the two changes reduced the median duration of that batch from 789 to 489 milliseconds. The bytecode virtual machine completed the same batch in 209 milliseconds.

These observations raise two compiler design questions. Which data must be available when generated code begins to run? Which state must remain available to the rest of the program when it stops? Those questions have different answers even at a single program point. The answer also depends on the implementation of the language. A Scheme procedure may have to reload the address of an object after a collection. A Common Lisp method may have to show the debugger a lexical variable that the next arithmetic operation never reads.

This chapter presents the fifth Common Lisp architecture review in the compiler toolkit project, CTK-CL-RET5. The work produced a shared storage assignment algorithm in Mid, a set of corrections to the treatment of tail calls, a checked memory-copy operation in the native execution package, and two changes to the Common Lisp native compiler. We will derive each decision from an observable program and examine the measurements that limit what we can conclude.

## State at a Common Lisp call

The compiler in [[CTK-CL-016]] starts with an instruction schedule verified by the Common Lisp implementation. A VM activation contains the function's position, arguments, active bindings and stack of multiple-value packets. A packet can be empty. It can contain a single Lisp object whose value is `NIL`. A caller can distinguish these two results with `MULTIPLE-VALUE-LIST`.

The optional native compiler translates regions of the schedule into Mid, the toolkit's intermediate representation for typed instructions and control flow. The backend generates Linux x86-64 or AArch64 code. A synchronous invocation receives a fixed prefix of a signed 64-bit array. The array is scratch storage. The caller keeps the Lisp activation and the roots required by the garbage collector. The generated code completes a region and returns control to the caller before a service can allocate, reenter Lisp, or transfer to another dynamic context.

Consider the following part of the visitor exercise in the review. A primary method reads a value before invoking a user function and reads the next link afterward. The method around it counts entries and exits.

```lisp
(defmethod visit-r5 :around ((item item-r5) callback)
  (incf *enters-r5*)
  (unwind-protect
       (call-next-method)
    (incf *exits-r5*)))

(defmethod visit-r5 ((item item-r5) callback)
  (let ((x (slot-value item 'weight)))
    (funcall callback item)
    (let ((child (slot-value item 'next)))
      (values (+ x (if child (visit-r5 child callback) 0))
              :visited))))
```

The input consists of two objects with weights 3 and 4. A call with an empty callback returns `7` and `:VISITED`, and both counters equal two. The next call changes the class of the leaf from inside the callback on the root. A more specific method adds ten to the leaf's primary result. A dispatch decision made too early could silently repeat the first answer.

The third callback throws two values from the leaf. The first is a newly allocated list. The second is `:STOP`. The runtime must keep the list reachable during both cleanups. The outer `CATCH` receives the exact packet. Neither cleanup replaces it with the result of `INCF`. The exercise continues with a class redefinition, a reordered layout, an additional slot, a replacement method and a recursive invocation from inside the callback.

| Operation | Observable packet | Entries | Exits |
|---|---|---:|---:|
| Visit the original tree | `(7 :VISITED)` | 2 | 2 |
| Change the leaf's class before descending | `(17 :VISITED)` | 2 | 2 |
| Leave from the child callback | `((:SAVED 4) :STOP)` | 2 | 2 |
| Redefine the class and multiply by the new field | `(23 :VISITED)` | 2 | 2 |
| Use a nested visit to update the leaf | `(123 :VISITED)` | 3 | 3 |

The source in `scripts/46-visitor.lisp` also exercises an exit with zero values. The driver in `scripts/46-visitor.mjs` runs the VM, the general native compiler and its specialized form. An observer explicitly collects at each native request. In the recorded specialized run the observer ran 881 times. The generated entry point was invoked 471 times. Those counts describe distinct actions and both are checked independently.

This exercise makes the division of responsibility precise. An active binding is part of an activation. Whether a particular region needs its current value is an independent property of the generated code. The activation also remains responsible for restoring a suspended computation after an arbitrary callback.

## Eliminate an unnecessary invocation

A **resumption point** is a program position where the host can enter generated code. Each has a known stack depth and a known set of active bindings. Some begin with an operation that always needs the host. For example, a global lookup may require the current dynamic binding and may signal an unbound variable. In that situation the previous protocol copied state into the array and entered generated code just to receive the same position back as a service request.

The new analysis classifies every valid resumption point. The predicate `needsService` in `apps/common-lisp/src/world/native-abi.ts` is shared with native lowering. Sharing this decision matters when a new operation is specialized. An independent list of service operations in the caller could cause a valid specialization to become unreachable.

```text
for each function
    for each valid resumption point
        if a specialized function entry must be attempted
            prepare the values its entry can inspect
        else if its first operation must request the machine
            record an immediate request for the same program position
        else
            record the physical inputs needed from the activation
```

The immediate request is immutable and contains zero steps, invocations and transfer counts. The machine still sees the operation and invokes its observer in the ordinary order. It still owns dynamic binding lookup, condition handling and the decision about where to continue. This preserves the point at which a user callback can observe the frame.

There are two interesting exceptions to a simplistic classification by opcode. A direct call can run an optimized implementation if its binding is unchanged and the actual values have the required representations. A complete arithmetic function can attempt a specialized computation at its initial entry. A miss on a previous invocation proves nothing about the next one. The function can be rebound, and arguments vary between calls. Both cases can require the generated guard to run.

The compiler materializes its decisions in the `transfers` stage. At execution time `transferAt` checks the position, stack depth and number of active slots. A precomputed request can then be returned directly. The alternative invokes the normal packing, code execution and publication operations. One path handles each kind of entry.

```text
            verified instructions
                     │
             flow and site facts
                     │
          ┌──────────┴───────────┐
          │                      │
    transfer plans          Mid lowering
          │                      │
    active position          native image
          │                      │
    immediate? ── no ──→ pack → invoke → publish
          │                                │
         yes                               │
          └───────────→ machine ←──────────┘
                           │
                  service and next state
```

## Determine the inputs a region can read

An arithmetic region can overwrite a local before reading its earlier contents. A conditional can select either successor. A direct call can use a guard and may need access to the original function identity. These observations define a backward dataflow problem.

Give each physical argument, local pair, function pair and packet a bit. Each program point has an input set. For an instruction `p` with successors `succ(p)`, the outgoing set is the union of the input sets of all its possible successors. A direct instruction removes locations that it defines and adds the locations that it reads. A mandatory service ends this propagation because the machine will supply a new set of inputs when generated execution resumes.

```text
OUT(p) = union of IN(q) for q in succ(p)

IN(p)  = empty                               at a mandatory service
       = READ(p) union (OUT(p) - WRITE(p))   for a direct instruction
```

Consider a simplified instruction sequence that binds a lexical variable from a literal and then takes a branch on an argument. The two branches either read that lexical or read a second argument. Both ultimately construct a returned packet.

```text
      literal 3 → bind x → read a → branch
                                      │
                         ┌────────────┴───────────┐
                       read x                   read b
                         └────────────┬───────────┘
                                  return value
```

The union at the branch includes both `x` and `b`. The earlier binding kills demand for the old contents of the slot assigned to `x`. The literal supplies the value for the binding. The region therefore needs `a` and `b` at its initial entry. It must inspect `a`, and a possible continuation reads `b`. A computation of demand that considers only the path taken on the previous call could omit `b` on an invocation that needs it.

The real analysis in `native-transfer.ts` uses the toolkit's backward dataflow solver. Physical locations correspond to positions in a fixed layout. A machine request reads its operands from the activation. A native operation that creates multiple values reads all relevant operand positions, including one it is about to overwrite. A call also needs its function identity. A specialized arithmetic entry contributes all required arguments and its dependency cells. The analysis includes those inputs explicitly.

The convergence limit follows from the finite set of bits. After an initial visit to each node, each incoming fact can be propagated along a given edge at most once. There are no more distinct bits than there are words in the layout. If the graph has `V` nodes, `E` edges and a layout of `W` words, `V + E × W` bounds those visits. The implementation can reject a failure to converge without stopping an arbitrarily large but valid function after a fixed number of iterations.

At a resumption point the compiler converts the resulting set into lists of source identities and destination offsets. This avoids rescanning the program during execution. The runtime copies the selected inputs, invokes the code and publishes its results. An unselected slot can contain stale data in the scratch array. Correctness requires that no generated instruction read the stale data before assigning a new value. The activation's original copy remains available to the debugger and the collector throughout.

Input demand, lexical scope and garbage collector liveness thus describe three different sets. A binding that is still in scope can be absent from the current transfer. A temporary that must survive the next allocation can be absent from the source-level lexical environment. A compiler must choose the set that answers the question at hand.

## Assign stable storage to disjoint lifetimes

A second opportunity appeared in both Common Lisp and Scheme. Each client had already computed sets of values that must coexist at particular program points. Each needed a stable assignment from value identity to a small integer. Their representations of a value differed.

In Common Lisp one physical local consists of a tagged value and a modification indicator. The activation layout also contains headers, arguments, function references and packets. A debugger can inspect every active lexical binding, so binding visibility, including a captured variable with no later read, constrains reuse. Scheme saves tagged roots across calls where the collector can run. Its caller can reuse a home that already contains the right root. Assigning the same logical root a different slot at each call would complicate that reuse.

The common operation is `assignSlots`, exported by `@go-go-golems/ctk-mid`. It consumes an iterable of simultaneous requirements. The output is a fresh map from the original identities to zero-based slots. The function does not need a controller object, execution callbacks or references to either language implementation.

```ts
import { assignSlots } from '@go-go-golems/ctk-mid'

const sites = [['a', 'b'], ['b', 'c']]
const first = assignSlots(sites)
const second = assignSlots([...sites, ['a', 'c']])

console.log([...first])   // a 0, b 1, c 0
console.log([...second])  // a 0, b 1, c 2
```

The second assignment illustrates why allocating space for the largest single set can fail. Every site requires two values. Each of the three identities conflicts with both others. A consistent assignment needs three different slots. The runtime must use the width of the assignment. The empty map requires zero slots.

The algorithm visits identities in order of first appearance. For each site it records the length of the consecutive occupied prefix starting at zero and a sparse set of occupied slots above that prefix. The next identity starts at the largest prefix among its sites. A lower slot must be unavailable at one or more of those sites. The algorithm advances past any sparse exception, then records the chosen slot at every affected site. Filling a hole can extend a prefix through several previously recorded exceptions.

```text
for value in order of first appearance
    sites = all sites containing value
    slot = maximum occupied prefix among sites
    while any site has a sparse exception at slot
        slot = slot + 1
    assign value to slot
    update the prefix and exceptions at every site in sites
```

This is a greedy algorithm. It guarantees a conflict-free assignment for the supplied groups. It makes no claim of minimum width. The grouping decision remains the responsibility of the caller. A missed simultaneous use can produce an invalid assignment even when the algorithm satisfies every group it received.

In the Lisp implementation, a direct edge preserves the active prefix of bindings. A bind can extend the prefix. Leaving a scope passes through the machine. A guard miss publishes the preceding state before the machine can perform a nonlocal transfer. These facts make it safe to use the physical slot offsets in the input analysis. A future lowering that removes or replaces an active binding within an uninterrupted region would require that argument to be examined again. The verifier in `native-sites.ts` checks the edited site description against the result of deriving the layout again.

### Measure the contribution of the shared operation

The footprint study examined 197 Lisp functions, 4,124 sites and 87 linked units. Sixteen functions allowed reuse. The results on the two architectures agreed.

| Lisp storage in this corpus | Distinct locations | Shared assignment | Saved |
|---|---:|---:|---:|
| Lexical storage | 9,504 bytes | 8,624 bytes | 9.26% |
| Aggregate scratch capacity | 24,256 bytes | 23,376 bytes | 3.63% |

The number of input and output bytes in this particular placement experiment remained unchanged. A smaller layout and fewer copies are different optimizations. The separate input experiment above addressed the latter.

Scheme already used a placement algorithm. Its direct route required 23,960 bytes with the old policy and still required 23,960 bytes with the shared implementation. A comparison to a hypothetical distinct assignment of 32,384 bytes measures the value of placement itself. It would misstate the improvement attributable to this refactoring.

The cost of the analysis also depended on the previous implementation. In a repeat timing run with all neighboring CPUs in the group idle, the old Scheme assignment took 7,505.80 microseconds across 1,656 functions. The sparse implementation took 3,121.10 microseconds. In Lisp the earlier distinct rule took 170.24 microseconds and the shared assignment took 205.50 microseconds. The extra 35.26 microseconds bought a smaller layout in the Lisp corpus. The same implementation reduced analysis time in the Scheme corpus. Both comparisons are necessary for a fair assessment of the change.

## Scheme must repair moved references

A Scheme object reference in this implementation can contain an address in the module's linear memory. During a collection, the runtime in `apps/scheme/src/heap.ts` copies survivors into a temporary region, updates references and returns the compacted objects to the heap. If a procedure keeps a pointer in a register and then reads the original register after a collecting call, the pointer can address discarded storage.

A **root** is a reference from which the collector begins tracing. A **home** in this implementation is an addressable slot the collector can inspect and rewrite while the owning procedure is suspended. The compiler has to ensure that every live reference crossing a collecting call has a valid home. It must then use the possibly updated value after the call.

```text
caller             root area                callee or collector
save v ───────────→ slot H = old address
call ──────────────────────────────────────→ use heap, collect
                   slot H = new address ←─── update live references
return ←──────────────────────────────────── complete
reload H ←──────── slot H
use new value
```

The pass `keepGcRoots` in `packages/mid/src/opt/gcroots.ts` receives a procedure and the client's description of collecting operations and roots. It uses liveness over the control flow graph, including block arguments. It constructs groups of simultaneous roots and assigns storage. It inserts volatile stores and reloads where necessary. The use reached by the reload can be in a later block with several predecessors. The transformation has to reconstruct a valid static single assignment representation there. A reload inserted in one predecessor cannot be assumed to dominate the uses reached through the other predecessor.

Tail transfer introduces another case. A callee can inherit control without returning to the immediate caller. The immediate caller's root frame can then be released, but an earlier caller can still be suspended. The callee has to preserve the registration of all such frames. Self recursion that becomes a local jump can retain its active frame. These distinctions matter even when the source program always returns the same integer.

### Observe publication during collection

The Scheme study used eleven programs compiled through both the direct and checked routes. Each route ran on x86-64 and AArch64. For each of those 44 combinations the driver ran an ordinary and an instrumented version on a WebAssembly engine and a persistent native instance, giving 176 executions of `main`. The observer was applied to a private copy of the optimized IR. The verifier ran on the instrumented representation as well.

A pressure configuration reserved 1,024 bytes for roots and a 4,096-byte active heap, following the existing root pressure and cyclic-graph fixtures. The collector's stress option fills discarded bytes with `0xff`. The tests counted roots whose contents actually changed, since a collection in which every reference happens to remain valid can fail to exercise a missing reload.

| Tail route with 129 transfers | Collections | Changed root words | Peak root bytes | Dynamic saves and reloads | Clearing stores |
|---|---:|---:|---:|---:|---:|
| Self recursion | 130 | 135 | 56 | 523 each | 7 |
| Direct call to another procedure | 130 | 135 | 56 | 523 each | 523 |
| Indirect call | 130 | 135 | 64 | 653 each | 653 |

The direct transfer executed 516 more clearing stores than self recursion, or 4,128 bytes of logical writes. Removing those stores would need a proof. At every possible collection, each exposed slot must have been initialized with a valid value. It is insufficient to show that the procedure eventually assigns every slot. A collection between registration and that assignment can inspect the old contents. The instrumentation establishes the amount of work and identifies a possible subsequent analysis. It establishes no execution-time benefit from removing it.

The division of responsibility is now clear. Two clients can share the assignment of stable integer slots. Scheme still needs its moving-root protocol and SSA repair. Common Lisp still needs an activation, stable Lisp handles and a publication protocol for pending control transfers.

## A tail transfer remains a reference to a function

The review also found an inconsistency inside the common IR. Several transformations needed to determine which functions an instruction named. Treating only an ordinary call as a reference can incorrectly make a function reachable solely by a tail call appear dead. Removing an earlier function then changes the integer index of every later definition.

Suppose a module contains a public caller, an unused procedure and a worker at indices zero, one and two. The caller transfers directly to the worker. A dead-code elimination pass deletes index one. The worker now has index one and the transfer must name that new index. If the transfer is absent from the reachability walk, the pass can remove the worker as well. If it is present during reachability but absent during remapping, the program can retain a reference to index two.

The rules are centralized in `packages/mid/src/functions.ts`. An ordinary or tail direct call names a function. Address formation and `ref.func` also name functions. An indirect transfer uses a signature and table in their own index spaces. Substituting the new function number into the table number would be a different error. Constant function references can appear in element and global initializers. Exports, the start index and debug name metadata also need consistent treatment.

```text
determine which definitions remain
construct old index → new index
update function declarations and their types in the owning pass
renumber function bodies and direct references
renumber exports, constant function references and start
rebuild names for retained functions
verify the module
```

The same operation is needed in the opposite direction when profiling inserts an import before the existing definitions. The test suite includes both insertion and removal, a function reachable only through a reference, and a mixed cycle containing ordinary and tail calls. The cycle matters to the inliner. Memory effects matter to alias analysis as well. An ordinary caller of a function that tail-transfers to a memory writer must include the writer's effects in its own call analysis.

The result is a small shared definition of what a particular operation means in Mid. This is a stronger reason for sharing than a resemblance between two higher-level language mechanisms. Every transformation that handles these indices has the same obligation.

## Read a native Scheme result through an owned copy

An integer result is easy to compare across engines. A Scheme result can also be a list of rational numbers. In that case the scalar return value identifies a structure in memory. A check on the scalar alone cannot establish what a reader will find in its fields.

The persistent host in `packages/run` already owns a module instance, including the memory that can grow between calls. The added `snapshot(offset, length)` operation returns a `DataView` backed by its own bytes. The caller can continue to inspect those bytes after further calls, memory growth or instance closure.

```ts
const instance = nativeInstance(program)
try {
  const [tagged] = instance.invoke('main', [], {
    params: [], results: ['i64']
  })
  const bytes = instance.snapshot(0, prefixLength)
  return decode(tagged, bytes)
} finally {
  instance.close()
}
```

The example assumes a Scheme decoder that treats references as absolute offsets and a known sufficient prefix. The host checks that the instance exposes the requested memory and that the entire remaining range lies within its current size. The client allocates its result after the first successful reply. Each reply transfers at most one WebAssembly page of 65,536 bytes. Advancing the offset after a partial reply is essential. A deliberately altered implementation that requested the original offset again on the next page decoded a list as `(0 . 0)`. The scalar call had succeeded. The cross-page test failed in both checking modes.

The transfer experiment used a Scheme expression with the exact result `(1/3 1/1180591620717411303424 5/2)`. The decoder read 28 distinct eight-byte fields within an observed span of 2,088 bytes. Four strategies were measured on uu. The figures include a new invocation, transfer and decoding. Each implementation route had four measured batches after warmup.

| Result representation | Direct route, µs per operation | Checked route, µs per operation |
|---|---:|---:|
| Complete memory | 1,319.8 | 1,303.3 |
| Prefix through the highest field | 702.8 | 665.3 |
| Observed span | 68.2 | 63.3 |
| Guest-produced UTF-8 | 64.1 | 65.1 |

The span was observed for this input. An arbitrary later call can allocate a different graph. Using this particular range as a general bound would be unsound. The UTF-8 representation supplies an explicit length but loses object sharing and incurs the cost of formatting inside the guest. On these measurements the ordering of the two compact methods reverses between routes. The supported common operation is the checked copy. A client that knows the representation can use that information to determine the range.

## Isolate the cost of the Common Lisp changes

Two changes that both reduce data transfer can perform some of the same work. Comparing the old compiler with the final compiler cannot identify their individual contributions. The review therefore used a factorial experiment. An immediate request could be handled directly or sent through the generated entry. A real invocation could receive every input or just the projected set. The resulting four combinations and the VM ran the same eight programs.

The workloads exercise numeric arithmetic, a stateful counter, a recursive visitor, a parser, wide packets, escaping closures, byte processing and default arguments. A batch of 256 iterations includes every octet value. The driver compiles one source unit and checks independent answers for every implementation. A shorter run checks logical service effects separately. The diagnostic controls are private to the experiment.

Each of the five choices occupied each position in a rotation once. Eight programs, five choices and five rotations yielded 200 observations per reservation. For each program and rotation the analysis divided the duration of one choice by the duration of its matched control. It then took the median of the five ratios for each program and the geometric mean of those eight medians. Thus the long parser did not determine the aggregate simply by running longer.

| Wall time ratio | First reservation | Repeat | Faster pairs in the repeat |
|---|---:|---:|---:|
| Immediate handling / original crossings | 0.8476 | 0.8133 | 38 of 40 |
| Projected inputs / original crossings | 0.7263 | 0.7328 | 39 of 40 |
| Combined / immediate handling alone | 0.7632 | 0.7519 | 38 of 40 |
| Combined / projection alone | 0.8547 | 0.8298 | 37 of 40 |
| Combined / original crossings | 0.6287 | 0.6161 | 40 of 40 |
| Combined / VM | 1.7170 | 1.6919 | 3 of 40 |

The repeat, Gate r8212, used the reserved CPU 15 on uu. Its clock readings were 3,796 and 3,790 MHz. The busiest other CPU sharing the group was active for 0.3% of the interval. The last two ratios for CPU time were 0.6162 and 1.6921, respectively. The comparison supports both changes even after controlling for the other change. It also explains the choice to keep bytecode as the default.

For the parser, the number of input words fell from 1,583,645 to 190,087. Published output remained 114,182 words. Logical service requests remained 181,646, while actual invocations fell to 96,006. Reducing input copies further would still leave those invocations and the underlying services. The only workload in the repeat with a median paired ratio below one against the VM was the numeric program, at 0.9904. A result this close to parity on one program provides little evidence for a general change of execution policy.

### Compilation and execution establish different costs

A separate comparison in r7960 included six implementations and 600 records. The combined native strategy used 1.6985 times the VM execution time by the aggregate measure. Its ratio to SBCL was 2,763.62, with substantial variation between programs. The measurement includes very small repeated programs. It does not identify the contribution of individual SBCL optimizations. The ratio applies to these programs and this protocol. It cannot be used to predict the execution time of a different application.

The load medians were 12.807 milliseconds for CTK bytecode, 1,953.363 milliseconds for the combined native strategy and 1.065 milliseconds for SBCL. A developer choosing an implementation for a short-lived process must account for the cost paid before a single application request completes. For a persistent service, the relevant comparison also includes how often it must compile or relink definitions.

If loading native code costs an additional `L` units of time and each subsequent call saves `S` units, a positive `S` requires more than `L / S` calls to recover that cost. When the native path is slower per call, increasing the number of calls cannot recover a positive initial penalty. On the measured corpus the remaining work includes both reducing the cost of code creation and increasing the amount of useful computation per real invocation. A global activation threshold would have little justification from these observations.

## Review the implementation and reproduce the evidence

The review's functional replay, r8054, ran 155 items. The development checkpoint, r7994, accepted all 2,655 items on the same Gate tree, `59e2805933770bff`. It executed 2,638 items and reused 17 existing proofs. Among the checks were 686 Common Lisp tests, 105 Scheme tests and 23 Run tests in each checking mode on each architecture. The shared Mid suite ran 113 tests per mode on x64. The native specification groups, language applications, GC stress cases and representative C applications were included. The checkpoint retains the individual skips in the relevant external specifications. These results say what was exercised at this revision. They do not establish complete language conformance.

The implementation and evidence can be followed in this order.

| Engineering question | Source location |
|---|---|
| When does execution need a host service? | `apps/common-lisp/src/world/native-abi.ts` |
| What must be copied on the next invocation? | `native-transfer.ts` and `native-frame.ts` in the same directory |
| Which slots can share storage? | `packages/mid/src/opt/slots.ts` and `apps/common-lisp/test/native-homes.test.ts` |
| How are moved references made usable? | `packages/mid/src/opt/gcroots.ts` and `apps/scheme/src/heap.ts` |
| Which operations refer to a function index? | `packages/mid/src/functions.ts` and `packages/mid/test/tail-references.test.ts` |
| What survives an instance close? | `packages/run/src/native/snapshot.ts` and `packages/run/test/instance.test.ts` |

The review directory is `ttmp/2026/12/15/CTK-CL-RET5--review-native-runtime-and-compiler-toolkit-reuse`. The following commands operate on archived observations and can be run there without repeating the timing reservations.

```sh
python3 scripts/13-root-summary.py sources/14-scheme-roots-direct.txt sources/14-scheme-roots-checked.txt
python3 scripts/23-summary.py
python3 scripts/47-paired.py ret5-repeat
```

The most useful result for a compiler author is the precise scope of each abstraction. A stable assignment needs identity and simultaneous requirements. Function renumbering needs the representation's exact reference rules. A native memory copy needs an instance, an exported range and ownership of the returned bytes. The language implementation still decides how to publish its live state, how to resume a method and which observations a debugger can make. These distinctions allowed the review to remove duplicated compiler work while preserving the behavior of two different runtimes.
