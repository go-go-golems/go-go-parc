---
title: Object Identity and Slot Assignment Across Lisp Callbacks
aliases: [CTK-CL-RET4]
tags: [article, project, compiler-toolkit, common-lisp, runtime, garbage-collection, generic-functions]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Object Identity and Slot Assignment Across Lisp Callbacks

What happens when an initializer changes the layout of the object it is initializing? The answer depends on the identity of the object, the identity of the selected field, and the lifetime of the code that implements the initializer. These three quantities can change independently. This chapter uses an observed incorrect assignment in the compiler toolkit's Common Lisp implementation to derive precise rules for storage, garbage collection and method selection.

> [!summary]
> A field offset is meaningful for a particular layout. A call into Lisp can change the receiver's layout before returning.
>
> Conditions retain the names of their allocated fields. Standard instances have a sequence of layouts and an update protocol. Both can use the same calculation of effective declarations.
>
> The class precedence lists used during method selection identify which edits can affect a saved plan. In the measured repeated-edit workload, validating those lists avoided 9,726 of 9,728 method searches.
>
> The Common Lisp and Scheme collectors passed the same graph observations with different physical representations. The shared test requires both reachability and identity.

## A store to the wrong field

Consider an instance with two fields called `PAYLOAD` and `SPARE`. The program allocates the instance without running its initializers, writes `:UNTOUCHED` to `SPARE` and requests initialization of `PAYLOAD`. An initializer executes ordinary Lisp code. In this example it changes the order of the two fields and reads `SPARE` before returning.

```lisp
(defvar *picked* nil)

(defun ret-init ()
  (defclass ret-probe () (spare payload))
  (slot-value *picked* 'spare)
  (list :changed))

(defclass ret-probe ()
  ((payload :initform (ret-init)) spare))

(setq *picked* (allocate-instance (find-class 'ret-probe)))
(setf (slot-value *picked* 'spare) :untouched)
(shared-initialize *picked* '(payload))
```

The call to `ALLOCATE-INSTANCE` creates storage. The distinction between an unbound field and a field containing `NIL` matters immediately. Reading an unbound field can signal a condition, whereas reading a bound field containing `NIL` returns a value. The observation below records both the state and the value of each field. It does not depend on a printer's representation of the instance.

```lisp
(let ((a (slot-boundp *picked* 'payload))
      (b (slot-boundp *picked* 'spare)))
  (list a (and a (slot-value *picked* 'payload))
        b (and b (slot-value *picked* 'spare))))
```

The old implementation returned `(NIL NIL T (:CHANGED))`. The initializer had completed, and the new list was reachable through the object. The initializer's intended destination was still unbound. The updated implementation returns `(T (:CHANGED) T :UNTOUCHED)`.

The failure can be derived from the two successive layouts. In layout A the compiler's runtime assigned index 0 to `PAYLOAD` and index 1 to `SPARE`. During the call to `RET-INIT`, `DEFCLASS` published layout B. Standard instances in this runtime migrate at the next access. The read inside the initializer forces this migration. It copies the value of `SPARE` to index 0 and leaves `PAYLOAD` unbound at index 1. The original assignment still has the integer 0.

| Point in execution | Layout | Element 0 | Element 1 |
|---|---|---|---|
| After allocation | A | unbound | unbound |
| After the explicit write | A | unbound | `:UNTOUCHED` |
| After the nested read | B | `:UNTOUCHED` | unbound |
| Old store to index 0 | B | `(:CHANGED)` | unbound |
| Correct store to the field named `PAYLOAD` | B | `:UNTOUCHED` | `(:CHANGED)` |

The last two rows describe alternative executions starting from the same preceding row. The array index was in bounds in both executions. A range check would have accepted the erroneous write. The missing fact was the correspondence between the current layout and the field named by the pending operation.

The experiment also used a second way of entering Lisp. A declaration of the form `(payload :type (satisfies ret-accept))` asks a predicate to examine a proposed value. In CTK that check can redefine the class and force exactly the same migration. The two forms exercise separate source paths. An explicit `SETF` can encounter the problem even when no initializer runs.

### An independent observation when two implementations agree

The local SBCL 2.2.9.debian run omitted the predicate in the typed assignment and preserved both fields. With the explicit initializer it ran the callback once and wrote the neighboring field, reproducing the old CTK result. These are observations about this particular executable and program. The [Common Lisp description of shared initialization](https://www.lispworks.com/documentation/HyperSpec/Body/f_shared.htm) explains the selection of fields. The [description of class redefinition](https://www.lispworks.com/documentation/HyperSpec/Body/04_cf.htm) explains updates to instances. The experiment combines these operations during an active initialization. We use it to define and test a CTK behavior without inferring an ANSI compliance verdict from the discrepancy.

The invariant is local and independently checkable. If the callback completes, the same named field still exists and accepts the value, the assignment stores that value there. A field untouched by the callback and the assignment preserves its old value. The test also records the callback count. Computing the initializer twice to recover from a stale descriptor would violate this last observation.

## The identities maintained by the runtime

The implementation distinguishes names, objects and storage. A Lisp symbol is an object. Two symbols with the same printed name can belong to different packages. A slot name is therefore a word representing a particular symbol. A class is another object. A program can remove a name's association with a class while existing instances and methods still refer to the original class.

A word in the running implementation is a signed 64-bit value. It can denote an immediate value or a heap allocation. The garbage collector can move an allocation and update a table indexed by its stable handle. A handle can continue to denote the same allocation after its bytes move. Conversely, keeping a number in a TypeScript variable does not make that allocation reachable to the Lisp collector.

For a standard instance the heap record holds a private marker, the class identity, a layout owner and a separate vector of local values. The owner is a traced heap object. It provides access to host metadata containing effective slot declarations. The class retains its latest layout. An old instance retains the layout that currently describes its vector.

```mermaid
flowchart LR
  C[Class] --> B[Layout owner B]
  I[Older instance] --> C
  I --> A[Layout owner A]
  I --> V[Vector in order A]
  A -->|successor| B
  A --> FA[Effective fields A]
  B --> FB[Effective fields B]
  FA --> E[Initializer closure]
  E --> X[Captured values]
  style A fill:#fce7c6,color:#1c2533
  style B fill:#cbe9dd,color:#1c2533
```

A layout owns a description of local positions and references to shared cells. A field with `:allocation :class` uses a shared cell rather than an index into the individual object's local vector. Its value can be visible through several instances. Replacing an effective declaration can change the location category, the set of initargs, the type constraints or the initialization function. Even an offset that happened to remain numerically equal after a revision would establish very little.

The forward link from one layout to the next has an observable purpose. Suppose an instance remains untouched across two revisions. The first removes a field. The next restores a field with the same name. Connecting the instance directly to the last layout and copying equal names would preserve a value that should have passed through the removal protocol. The implementation walks each transition. The update hook can inspect added fields, discarded fields and the previous bound values of discarded fields.

The relevant implementation is in `apps/common-lisp/src/world/class-layouts.ts` and `classes.ts`. `Layouts.move` publishes a replacement vector. `Classes.ensure` performs pending transitions. During an update the instance is already associated with the replacement. A reentrant read of that same instance can see the new state without recursively starting the same transition. Once the hook returns, the runtime checks whether a subsequent revision is pending.

The arrangement has a measurable retention cost. A sequence of 4,864 edits on a class with a stale instance retained 9,728 words of layout history. The first subsequent access consumed those transitions. The ordinary method experiment returned to its baseline. A combined method kept five additional words for its valid plan. A design that considers only the latest descriptor would miss both the necessary history and the event that releases it.

## Implementation details

### Computing effective fields once

A direct declaration gives the options written in a single class or condition definition. An effective field describes the result after combining declarations of the same name across the class precedence list. This list orders a class and its ancestors by specificity. The most specific class comes first.

Consider an ancestor that supplies a type, an initializer and an initialization keyword. A subclass can add another accepted keyword, impose another constraint and change which allocation it uses. Merely copying the subclass's declaration would lose parts of the ancestor's declaration. Copying the ancestor after the subclass would discard the new choices. Each option has a specific rule.

The function `fields` in `class-forms.ts` receives a sequence of direct definitions in precedence order. It computes the shared result without running the initializers. An excerpt of the algorithm is given below.

```text
for declaration in precedence order
    for direct field in declaration order
        if its name has no effective field
            allocate a descriptor using this declaration's allocation
            if local, give it the next local index
        let field be the descriptor for this name
        if field has no initializer, take the one supplied here
        include this declaration's type constraint, when present
        include every initialization keyword for this name
    keep the first default form supplied for each keyword
```

The descriptor records both the ordered calculation and the set of acceptable keyword names. A second operation, `suppliedValue`, scans the supplied keyword map in call order. This preserves the selection of the leftmost matching argument even when multiple spellings name the same field. A lookup that iterates accepted keyword names instead could select an argument based on definition order.

A condition has a report function and a different lifetime protocol from a standard instance. Both use the calculation above. Each still decides when an initializer runs, what should remain reachable and what happens to an existing object after a revision. The previous boundary offered a separate interface for foreign records. The two real clients now meet at the computation of their effective declarations. The general slot functions ask the owners of standard objects, conditions and structures for their respective storage.

This division also makes testing more precise. An inheritance error can be reproduced with a sequence of direct definitions. An allocation error requires the heap. An initialization error may require the complete evaluation environment, including dynamic bindings and method callbacks. Giving each operation only its required inputs makes the smaller experiments possible.

### Condition storage across revisions

Earlier conditions stored alternating names and values after the type. For `n` local fields, this requires one heap header, the type word and `2n` additional words. Because the names travel with every record, the old representation could recover the name associated with an existing value after a revision. It also repeated the same ordering information for every instance.

The new representation retains the order of the local field names at allocation time. It treats empty and singleton layouts separately. Empty records need the type alone. A singleton can store the symbol itself. With two or more fields, a vector of symbols can be shared by all records created under that order.

| Local fields | Record payload | Extra order storage per realized revision |
|---|---|---|
| 0 | type | none |
| 1 | type, name, value | none |
| 2 or more | type, name vector, values | one vector header and one word per local field |

On a current object the name vector agrees with the order of the current effective fields. Once lookup has selected a local field, its index determines the offset. An older object can retain a previous order. In that case `ConditionClasses.offset` looks up the name in the stored order. A field introduced after allocation may lack a storage location in that object. A shared field uses the current shared cell. The runtime avoids making an obsolete condition retain all old initializer closures just to interpret its local words.

Assume `n` is at least two and exactly `k` instances are simultaneously live under one order. The old representation takes `k(2 + 2n)` words. Counting the single shared vector, the new representation takes `k(3 + n) + (1 + n)`. Subtracting gives the saving `k(n − 1) − (n + 1)`. The first object costs two extra words. Each subsequent object saves `n − 1` words.

The experiment measured the first instance separately and then held 256 additional instances. This distinction affects the arithmetic. At width eight the expected saving for the additional batch is `256 × 7 = 1,792` words. The observed retained storage fell from 4,608 to 2,816 words. At width four it fell from 2,560 to 1,792 words. Empty and singleton batches stayed at 512 and 1,024 words. Those figures describe arena storage. They exclude the TypeScript objects used for the definitions and the rest of the Node process.

A second experiment followed the descriptor lifetime explicitly. Two four-field records and their common order consumed `2 × 7 + 5 = 19` words. Keeping both records across an edit added five words for the latest order. Another edit left the same retained total. Releasing the two records recovered 19 words and left the latest order. Closing the session cleared the recorded eleven definitions and the one current effective layout. The same deltas were observed on x86-64 and AArch64.

The most informative negative test replaced the historical lookup with the current definition's index. Three tests failed, including a case where both offsets were legal and the two inherited values changed places. A test that exercised only the length of the record would have missed that failure.

### Completing a pending assignment

The most direct correction to the opening example is to resolve the destination after the initializer returns. That still leaves the type predicate. It also leaves a loop that may retain obsolete initializer handles. The implementation addresses all three events.

```mermaid
flowchart TD
  P[Retain original names and keyword associations] --> K[Choose next named field]
  K --> Q{Supplied value?}
  Q -->|yes| V[Obtain supplied word]
  Q -->|no| F[Read current initializer and bound state]
  F -->|selected and unbound| L[Run initializer and retain its result]
  F -->|skip| K
  L --> R[Resolve field in current layout]
  V --> R
  R -->|missing| M[Invoke SLOT-MISSING]
  R -->|present| T[Check current type constraints]
  T --> D{Same effective field?}
  D -->|no| R
  D -->|yes| W[Store into current cell or vector]
  style L fill:#fce7c6,color:#1c2533
  style T fill:#fce7c6,color:#1c2533
  style W fill:#cbe9dd,color:#1c2533
```

The diagram follows a single selected field. In `Classes.shared`, the runtime performs a pass over supplied arguments first. It then considers initializer forms for selected, still unbound names. A scope retains the owner of the original plan throughout the two passes. A callback can change the effective declaration of a later name, so the second pass consults the current descriptor for that name. An old closure that ceased to be reachable had previously produced the observed error `unknown heap handle` under stress collection.

The assignment is now divided between the lookup in `Classes.access`, the validation in `Classes.assign` and the final store in `Layouts.write`. The latter can run without calling Lisp. When a selected field has type constraints, validation can run a `SATISFIES` predicate. On return, the class protocol first applies any pending migrations. If the effective field differs, the assignment reenters the name-based protocol with its already computed value. A change to a shared integer field therefore checks the new constraint. If `CHANGE-CLASS` removed the name altogether, the ordinary `SLOT-MISSING` method receives the instance, name, operation and value.

This factoring admits a useful optimization. A known current field without constraints cannot execute a user predicate during its assignment. Its descriptor can be used directly until the next possible callback. The original correction took the entire lookup path on every assignment and queried the layout for every candidate in the initialization loop. The measured alternatives show which part of that work justified special treatment.

| Standard construction | Full lookup | Refresh after callbacks | Checked field assignment | Checked assignment repeated |
|---|---:|---:|---:|---:|
| Four local fields | 1.12 | 1.13 | 1.02 | 1.05 |
| Eight local fields | 1.14 | 1.09 | 1.01 | 1.00 |

Each entry is the median elapsed-time ratio against the same initial baseline. Smaller values indicate less time. Simply moving the layout lookup out of the loop improved the eight-field case while the four-field case remained slower. The last design lets a constructor reuse its known field and still routes all writes through the same validation. The recorded four-field cost remains visible.

For eight-field conditions the two integrated runs gave ratios of 0.70 and 0.69 for construction, 0.70 and 0.69 for reading and 0.69 and 0.67 for writing. The operation that revises a class and constructs a condition measured 1.07 and 1.02. A frequently edited, sparsely instantiated definition can spend much of its time creating new descriptions. The storage equation predicts why the number of objects per revision matters.

## Reusing method selections across class edits

The standard object protocol distinguishes method applicability from field location. Consider these definitions from the dispatch experiment.

```lisp
(defclass low () ())
(defclass high () ())
(defclass anchor (low high) ())
(defclass receiver (anchor) ())
(defclass neighbor (low high) ())

(defgeneric value-of (x))
(defmethod value-of ((x low)) 3)
(defmethod value-of ((x high)) 5)

(defgeneric score (x) (:method-combination +))
(defmethod score + ((x low)) 3)
(defmethod score + ((x high)) 5)
```

A call to `VALUE-OF` on a receiver chooses the most specific applicable primary method. Reversing the parents of `ANCHOR` changes their relative precedence, so the result changes from 3 to 5. The combined method `SCORE` adds both results. It continues to return 8 in either order. That invariant makes the two functions useful together. A stale selection can preserve the sum and still give the wrong answer for ordinary dispatch.

Order also matters for methods with side effects. Changes to a receiver's ancestors can affect the ordered list of `:around`, `:before` and `:after` methods and the remainder visible through `CALL-NEXT-METHOD`. These are properties of the selected effective method. A second selection during an active method call can observe a new definition even though the ongoing invocation still has its previous method sequence.

### Which facts did the search use?

A cached selection can depend on the classes of the required arguments and on matches for `EQL` specializers. An `EQL` specializer restricts a method to a particular object or value. Knowing only the class of an argument cannot decide that match. The generic also has a revision, and a named method combination has a definition whose version can change. The two-entry policy retains recent selections for each generic along with these facts.

The class subsystem already computes ordered arrays of class identities while resolving precedence. The new implementation records the arrays used during a successful method search. `NominalTypes.currentOrder` compares the array object with the one currently stored for its first class. This is an identity comparison against cached information. It avoids computing a new precedence list during heap tracing.

```text
valid(generic, entry)
    require the same generic revision
    require the same version of the method combination
    for each retained selection in this entry
        for each precedence array used by the search
            require the class cache still contains this exact array
    accept the entry
```

Why keep the precedence arrays for the classes that participated in the search? A method applicable only after an edit cannot appear in the old list of successful methods. An edit can make an ancestor newly applicable, or reorder two methods that were already applicable. The search depends on what the argument classes could reach and in which order. Recording only the methods in the result would omit this dependency.

When `defineStandard` finds the same class identity and the same direct superclass identities in the same order, it preserves the precedence information. The surrounding class definition code still publishes the new field information. If a direct edge changes, the type system discards cached orders containing the affected class. New bindings and changes with broader nominal effects conservatively clear the order cache. The dispatch cache takes a second conservative step. If one of its retained selections used a discarded order, it invalidates the entry for that generic.

A valid selection may retain compiled Lisp code implementing a method combination. The tracer therefore needs the same validity test as the caller. In `generic-cache.ts`, `references` yields the compiled plans only while the entry is valid. `describe` uses the same predicate to count retained selections. Neither inspection nor tracing starts a new method search or increments the hit counters. This arrangement avoids making a report on a session change its performance statistics.

### Measuring the cost of unrelated edits

The experiment included two classes of edits that should preserve method selection. One reverses the parents of `NEIGHBOR`, which is outside the precedence order of `RECEIVER`. The other adds and removes a slot on the receiver while preserving its ancestry. Both programs have to publish their edits. Rebuilding the effective method for `SCORE` on every iteration had a separate cost.

| Workload | Original median ms | Selected median ms | Paired speed factor |
|---|---:|---:|---:|
| Ordinary stable calls | 199.650 | 214.723 | 0.965 |
| Stable combined methods | 278.337 | 262.559 | 1.020 |
| Edit the neighboring class | 3,133.939 | 344.376 | 9.006 |
| Edit the receiver's slots | 3,418.618 | 345.754 | 9.762 |
| Change the receiver's ancestor, ordinary methods | 406.453 | 367.420 | 1.087 |
| Change the receiver's ancestor, combined methods | 3,443.489 | 3,675.464 | 0.948 |

Here the last column uses baseline time divided by candidate time. It is the median of the paired ratios in four matched rounds. The separate time columns are medians of each series, which explains why dividing the displayed columns can produce a different answer. Alternating traversal direction gives each program positions at both ends of a sweep. The observations come from the timing scheduler on uu. They describe these workloads in the live CTK VM.

The counter changes help explain the large differences. The neighboring-class workload performs 4,864 redefinitions and 4,864 calls to `SCORE`. Each redefinition also invokes the generic function `MAKE-INSTANCES-OBSOLETE`. Under the original global invalidation rule the combined count was 9,728 misses and zero hits. The selected guard recorded two misses and 9,726 hits. Allocations dropped from 476,672 to 43,865. The checksum remained 38,912.

The last row is an important control. Changing the actual ancestor forces a new combined method. Both versions recorded 481,536 allocations. The selected version measured a smaller speed factor than one, with overlapping observed ranges. The guard makes the decision more selective. It still has a cost. A version of the algorithm that retained a separate global generation alongside the array checks showed no reliable advantage. The implementation removed that extra counter.

An independent program exercised a method that changed a peer object's class during a nested invocation. It combined class and `EQL` specializers, auxiliary methods, shared mutation and multiple results. All ten observation packets matched SBCL across three interleaved CTK worlds under forced collection. This is a check on method order, identity and state. The timed sum by itself could not have detected all of those errors.

## What two collectors can share

Scheme in this repository compiles a heap and copying collector into generated code. The Common Lisp heap maintains stable handles in a host-managed table. In Scheme, copying a live object requires finding references to its old location and rewriting them. In the Common Lisp implementation a live handle continues to resolve through the updated table. The systems have a common question that can be answered without treating their representations as equal. Given a directed graph with a specified root set, which vertices and identities are observable after collection?

Represent three vertices by three vectors. For each ordered pair `(i,j)`, the slot at position `j` of vector `i` either refers to vertex `j` or has no edge. Self references are allowed. Nine binary edge choices give `2^9` graphs. Three root bits independently select `2^3` initial sets. Their product is 4,096 cases. This small complete space contains disconnected cycles, shared targets, empty root sets and cycles entered through just one vertex.

```text
reached = roots
repeat
    previous = reached
    for every vertex i in previous
        reached = reached union outgoing[i]
until reached equals previous

collect with only the selected roots published
walk from every surviving root
check reached indices and outgoing edges
check equal references to the same index
check distinct identities for different reached indices
release the roots and check the remaining storage
```

In Common Lisp the test publishes handles through `Heap.roots` and checks equality through its registered Lisp primitive. In Scheme the caller keeps the selected roots in a vector. A call triggers collection while that caller is suspended. The accuracy of the generated caller roots is therefore part of the observation. The experiment ran both the direct and checked Scheme lowerings to WebAssembly. Each of the three execution paths collected within every specified interval.

| Number of vertices reached | Cases per path | CL live graph words | Scheme bytes in latest copy |
|---:|---:|---:|---:|
| 0 | 512 | 0 | 424 |
| 1 | 384 | 4 | 464 |
| 2 | 768 | 8 | 504 |
| 3 | 2,432 | 12 | 544 |

The CL vectors added four eight-byte words per vertex. Scheme added 40 bytes per vertex on top of 424 bytes of retained data, including the root vector. Its extra word stores the vector's length. This detail determines where the collector starts scanning. In the CL vector the first payload word can be the sole reference to a vertex. A trace range starting after a length field would miss that edge.

All paths counted 9,216 reached vertices, 10,752 repeated references verified by equality and 8,064 pairs required to have different identities. The team then deliberately replaced a destination in case 259. The masks still matched. The number of distinct pairs fell from three to two. This experiment shows why the comparisons include identity even when every edge mask looks correct.

A separate pressure experiment allocated 4,096 unreachable self-cyclic pairs while retaining one other pair. The active heap budget was 512 bytes. The Common Lisp heap collected 204 times and reclaimed 97,920 bytes before the explicit final collection. Each Scheme path collected 1,025 times and reclaimed 98,304 bytes. The Scheme copy space and shadow stack are outside that active budget. The two runtimes schedule collections differently. Comparing these counts alone would give no defensible ranking of throughput.

The reusable result is a set of observations and counterexamples. The memory scanner in `packages/mid/src/trace.ts` already serves generated code working with memory offsets. Requiring the host-managed heap to adopt the same address and forwarding scheme would couple it to a representation it does not use. The graph cases can remain common as additional execution tiers develop.

## Implications for native compilation

The assignment bug is an example of an invalid optimization across a call. A compiler may have correctly proved the layout and offset at one program point. The proof must still apply when generated code uses the offset. A compiler that moves the lookup out of a loop has to account for every possible call between the lookup and the store.

Three separate facts are involved in the opening program.

1. The instance is live during the callback. Its handle must be reachable from the suspended activation.
2. The symbol naming the field and the computed value must remain live through any additional calls made during resolution or validation.
3. The relationship between the field and its physical location must be established in the current layout before the actual write.

Root publication addresses the first two questions. The class protocol addresses the third. A method dispatch guard can still hold when an offset has become invalid. Conversely, unchanged storage says little about whether a new method or a changed function cell should be called.

A generated function can transfer control to a shared runtime service and then resume at a designated continuation. The continuation must preserve which effects have already occurred. After an initializer returns, a failed layout check can require another lookup. Reentering the initializer would repeat any user-visible writes, the class redefinition and the callback count. The location of the continuation therefore determines what the compiler can safely do after an invalid assumption.

The active implementation reviewed here executes verified bytecode in a JavaScript machine, with an existing bounded arithmetic pilot for selected definitions. The next deliverable, CTK-CL-016, concerns general compiled execution. These observations establish tests for that work. A high rate of correct method-cache hits is evidence about method selection. It supplies no measurement of the throughput of future native Lisp programs.

## Reproducing the review

The repository is `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. Code references in this chapter are relative to that root. The starting application commit was `235f3ad`. The selected application code is at `0a88cf6` and the integrated guide and verdicts are at `05a018a`. The ticket directory is `ttmp/2026/12/15/CTK-CL-RET4--review-lisp-runtime-representations-and-object-protocols`.

| Question | Implementation | Evidence inside the ticket |
|---|---|---|
| How are identities observed through collection? | `apps/common-lisp/src/world/heap.ts`, `apps/scheme/src/heap.ts` | `scripts/10-graphs.mjs`, `sources/10-results.txt`, `sources/10-graphs.csv.gz` |
| Which declarations and cells are shared? | `class-forms.ts`, `condition-classes.ts`, `class-layouts.ts` in the Common Lisp world | `scripts/20-lifetime.mjs`, `sources/20-lifetime.jsonl` |
| How much did the assignment changes cost? | `classes.ts` | `scripts/20-slots.mjs`, `scripts/20-compare.mjs` and the `20-pairs-*.csv` series |
| What invalidates a method selection? | `nominal-types.ts`, `generic-dispatch.ts`, `generic-cache.ts` | `scripts/30-selections.mjs`, `sources/30-results.csv`, `scripts/31-holdout.mjs` |
| What happened to the neighboring field? | `apps/common-lisp/test/classes.test.ts` | `scripts/32-reentrant-slots.mjs`, `sources/32-second-failure.log` and `sources/32-observations.log` |

The data reducers below read completed observations. They do not time programs. Run them from the repository root.

```sh
ticket=ttmp/2026/12/15/CTK-CL-RET4--review-lisp-runtime-representations-and-object-protocols
node "$ticket/scripts/20-compare.mjs" assign
node "$ticket/scripts/20-compare.mjs" assign-repeat
python3 "$ticket/scripts/30-compare.py" base orders plain
```

The two qualification runs had different scopes. Checkpoint `r7540` passed 319 of 319 scheduled items, including 644 Common Lisp tests and 103 Scheme tests per check mode on each of the two hosts. It also ran 56 workbench checks per mode on x86-64. Replay `r7549` passed 407 of 407 scheduled items. It included the earlier inventories and language comparisons, the new runtime probes and the two application suites. Use `bash "$ticket/scripts/05-replay.sh"` in the configured Gate checkout to submit the replay.

These totals overlap. The previously reviewed standards ledger still accounts for 15,040 distinct observations out of 21,829 registered names. Running a second collector or host establishes another property of a program already observed. It cannot supply the result of a registered program that has yet to run.

## Related notes

- [[PROJECT REPORT - CTK-CL-008 - Collecting a Persistent Common Lisp Heap|Handles, roots and object lifetimes]]
- [[PROJECT REPORT - CTK-CL-013 - Condition handling and restart selection in a live Common Lisp machine|Conditions and suspended invocations]]
- [[PROJECT REPORT - CTK-CL-015 - Class Identity and Effective Methods in a Live Common Lisp Compiler|Class identity and method combination]]
- [[PROJECT REPORT - CTK-CL-RET2 - Guarded arithmetic in a live Common Lisp compiler|The earlier arithmetic experiment]]
