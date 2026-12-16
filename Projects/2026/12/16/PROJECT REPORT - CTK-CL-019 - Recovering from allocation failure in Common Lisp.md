---
title: Recovering from allocation failure in Common Lisp
aliases: [CTK-CL-019]
tags: [article, project, compiler-toolkit, common-lisp, runtime, garbage-collection, benchmarks]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Recovering from allocation failure in Common Lisp

An array with no elements still requires one word in the Common Lisp heap. In a test of the compiler toolkit, a program asked for that array after retaining exactly 8,148 words of live data. Its handler constructed a list and selected an exit through a host callback. The program then ran a cleanup that constructed another list. The caller received two values. This complete recovery required 36 additional words. The heap had a hard limit of 8,192 words.

Calibration showed that handlers, transfers and cleanup needed up to 44 words. Protecting those words inside the limit gave the program space to respond. When an experimental handler occupied all 8,192 words, the next allocation failed without invoking the handler again.

CTK-CL-019 implements this policy for initialized Lisp sessions whose host gives them a finite object budget. The JavaScript host must still be able to run code and allocate its own data. We will derive the allowance, trace a transfer across a collection and measure the cost on successful calls.

## 1. What a successful recovery must preserve

Start with a smaller program from `apps/common-lisp/test/storage-pressure.test.ts`. The variable `*scope*` has a global value of `:OUTER`. The `LET` gives it the dynamic value `:INNER` while the protected expression runs. A function called during that time can observe the inner value.

```lisp
(defparameter *scope* :outer)
(defparameter *cleaned* nil)

(defun protected-call ()
  (restart-case
      (let ((*scope* :inner))
        (handler-bind
            ((storage-condition
               (lambda (c)
                 (let ((value (list *scope* (type-of c))))
                   (collect-here)
                   (invoke-restart 'return-small value)))))
          (unwind-protect
               (progn (pad 0) (make-array 0))
            (setf *cleaned* (list *scope* :done))
            (collect-here))))
    (return-small (v) (values v *scope* *cleaned*))))
```

The host function `PAD` retains a vector to leave the specified number of ordinary words after collection. `COLLECT-HERE` collects and checks the heap. Both the handler and restart must already be installed before `PAD` fills the heap.

A *condition* is a Lisp object describing a situation to which the program may respond. `HANDLER-BIND` associates a function with a condition type for the duration of its body. The function runs in the signaling context. Here it constructs a list from the dynamic value and the condition type. Simply returning that list would let the condition search continue.

The program supplies that choice through a *restart*. `RESTART-CASE` establishes an operation named `RETURN-SMALL` that accepts one argument. Calling `INVOKE-RESTART` selects it and initiates a transfer out of the inner computation. As control leaves the `UNWIND-PROTECT`, its cleanup writes the second list into `*cleaned*`. Only after the cleanup and the end of the dynamic binding can the selected clause read the outer value.

Printing the three values returned by `Session.call` gives this result.

```text
(:INNER STORAGE-CONDITION)
:OUTER
(:INNER :DONE)
```

The first value survived collection in the handler and again while the transfer was suspended. The third shows that cleanup saw the inner binding. The second shows that the receiving clause ran in the outer context. Catching a host exception after discarding the Lisp frames would lose this dynamic information.

A store performed before a failed allocation must remain visible. Retrying the entire call could repeat it. The tests count stores, handler visits and cleanups separately.

## 2. What the word limit measures

The application in `apps/common-lisp` represents a Lisp word as a signed 64-bit value. Runtime source filenames in this chapter are relative to `apps/common-lisp/src/world`. Some words directly encode a value, such as a small integer. Others are *handles* that identify objects. A handle table records an object's current location, kind and length in a `BigInt64Array` called the arena. The object has one header word and a payload. A pair occupies three words, a simple vector with `n` elements occupies `n + 1` and an empty vector occupies one.

The collector preserves objects reachable from *roots*. These include the persistent state of a Lisp world, the active computation and temporary owners registered by the embedder. Compaction moves their contents together in the arena and updates the offsets in the handle table. A program can keep the same handle across a move. A handle in an arbitrary JavaScript local is invisible to the Lisp collector unless the runtime has registered an owner.

The host specifies the limit when constructing a heap. Here `source` defines a function named `RUN`, and `request` is its integer argument.

```ts
import { Heap, Session, World } from '@go-go-golems/ctk-common-lisp'

const heap = new Heap({ maxWords: budget })
const world = new World(heap)
const session = new Session(world)
try {
  session.evaluate(source, 'application.lisp')
  const { recoveryWords, heap: stats } = session.describe()
  const ordinaryLimit = stats.maxWords - recoveryWords
  const values = session.call(world.intern('RUN'), heap.integer(BigInt(request)))
  consume(values, ordinaryLimit)
} finally {
  session.close()
}
```

Three quantities in `Heap.describe()` answer different questions about space.

- `usedWords` is the occupied length of the arena. Between collections it includes objects that have become unreachable.
- `capacityWords` is the length of the current backing array. It may grow when the live data and the next object require more space.
- `maxWords` is the configured ceiling. Every successful allocation fits within this limit.

`session.describe().recoveryWords` gives the configured allowance. During ordinary execution the ceiling is `maxWords - recoveryWords`. A default session reports zero. A finite session also owns a two-word condition object counted in `usedWords`.

The budget must accommodate the world, library, program and initial live data. Recovery requires an active execution. During bootstrap, image restoration or calls by the host directly on the heap there may be no Lisp handlers to invoke.

The handle table, JavaScript stack, compiler data, mapped native code and any resources owned by foreign libraries have their own storage requirements. Even growing a backing array can temporarily require both the old and new arrays. Multiplying `maxWords` by eight gives a bound on the size of one arena's words. It gives no bound on total resident memory.

## 3. Measure what a handler needs

The earlier release experiment in CTK-CL-018 kept 3,269 words live in a 4,096-word arena in one native run. An array request for 828 elements exceeded even the 827 words left before charging a header. The host reported `92-budget.lisp:339: heap word limit exceeded`. The cleanup recorded the state it observed, and a following call succeeded. The Lisp storage handler had never run.

A request for a hash table at an excluded bucket count reached the handler. The preflight check in `hash-tables.ts` signaled a `STORAGE-CONDITION` before allocating the buckets. The handler had been installed correctly.

Would classifying the allocator’s failure the same way suffice? On revision `8df03f6` the next test retained 8,192 words, verified the full arena by collection and tried three paths.

| Operation with zero words remaining | Last marker reached | Result |
|---|---|---|
| Allocate an empty array | Start of the protected operation | Host diagnostic |
| Reject a hash table size before allocation | Start of the protected operation | Host diagnostic |
| Signal a condition constructed in advance | Entry to the handler | Host diagnostic |

In the third row the handler received a real condition but could not allocate even its first pair. Cleanup also lacked space. How much space lets the program complete the chosen transfer and deliver its result?

### An accounting identity

Comparing the initial and final occupied lengths can understate the cost. Collections can remove previously unreachable objects and intermediate results of the handler.

The heap already records `reclaimedWords`, the total number of words discarded by collections. Let `U` denote occupied words and `R` the cumulative reclaimed count. An allocation of `s` words increases `U + R` by `s`. Reclaiming `k` words reduces `U` by `k` and increases `R` by the same amount. Relocation leaves both unchanged. Therefore the charge for an interval is

```text
charge = (U_after + R_after) - (U_before + R_before)
```

A failed reservation can trigger a collection while adding zero to this charge. An accounting control allocated a pair and a two-word object, discarded them and checked that the cumulative charge still increased by five. Another checked that a rejected allocation incremented neither this sum nor the successful allocation count.

The charge measures total allocation demand. The maximum additional space occupied simultaneously can be smaller. Measuring the charge over a complete recovery gives a conservative estimate for that execution, even when collections during the experiment free intermediate objects.

### Choosing 44 words

The calibration program in `scripts/02-demand.lisp` calls an installed host function named `STAMP` at the start of the protected operation. Further calls mark the handler, callback or debugger, cleanup, receiving clause and result construction. A final observation precedes any formatting or another submission.

Twelve paths covered ordinary cleanup, five exits with both prepared and checked failures, and a declining handler. Each ran on the bytecode virtual machine (VM) and native code, with internal checks on and off, with two collection schedules, on x86-64 and AArch64. This yielded 192 observations.

The two-element cleanup witness cost six words. The longest path with a prepared condition cost 36. The checked failure cost 44, including eight words already charged on entry to the handler. Those eight include all preparation work before handler entry.

Every configuration had a maximum charge of 44. Protecting that allowance and retaining 8,148 words let both the prepared and checked paths complete. An application handler that compiles a function or builds an arbitrarily large diagnostic can exceed this measured demand.

## 4. From an allocation request to a Lisp condition

`Heap` determines whether an object fits. `Machine` maintains the current execution, including the information needed to leave a computation. `Conditions` constructs and signals Lisp objects using the active handlers and debugger.

When a bounded `Session` finishes loading its standard library, `Conditions.prepareStorage` allocates a slotless `STORAGE-CONDITION` through `ConditionClasses.allocate`. Its payload is the class name. A header and that payload account for the two words mentioned earlier. The session’s temporary root reader includes its handle, so the collector can find it even when no program variable refers to it. The service also creates a distinguished host-side `LispFault` that requests delivery of this condition.

A *drive* is one invocation of the execution loop in `Machine.drive`. An outer drive installs a reservation with the heap. A nested execution, such as a handler calling another Lisp function, shares it. Let `M` denote the hard limit, `B` the protected allowance and `N = M - B` the ordinary limit. For the calibration program these are 8,192, 44 and 8,148 words respectively.

The order of decisions in `Heap.make` determines when delivery is possible.

```text
allocate(kind, fields):
    size = 1 + length(fields)
    if stress or backing array full for size or ordinary limit at risk:
        collect while protecting references in fields

    consider rearming after a completed recovery
    end = occupied + size
    if armed and end > N:
        phase = delivering
        raise the distinguished fault
    if end > M:
        raise the host diagnostic
    grow the backing array if necessary within M
    write the header and payload
    publish the handle and increment allocation counters
```

An object ending exactly at the applicable limit fits. Compaction happens before the final decision about an ordinary refusal. A reachable initial element passed to a vector constructor must survive this collection even if the element has no other owner. The same requirement applies to the referent of a weak reference during construction. After publication, the ordinary weak-reference rules apply. The implementation reuses the existing layout information that distinguishes references from raw numeric words.

The allocator changes phase before raising the distinguished fault. Dispatch can now spend the protected words. The machine receives the fault after compaction finishes, with no handle published for the failed request.

```mermaid
flowchart TD
    A["Request an object"] --> B["Collect when space is at risk"]
    B --> C{"Fits ordinary limit?"}
    C -- Yes --> D["Publish the object"]
    C -- No --> E["Allow recovery up to the hard limit"]
    E --> F["Machine recognizes the distinguished fault"]
    F --> G["Signal the retained condition object"]
    G --> H["Handler selects an exit"]
    G --> I["Search continues to the debugger"]
    I --> H
    I --> J["No selection, report and unwind"]
    H --> K["Run cleanup and reach the destination"]
```

The diagram starts in the armed state. While delivery is in progress the hard check still applies. The runtime identifies the special delivery request by object identity. A host operation that throws an ordinary exception with the text `heap word limit exceeded` stays a host failure. An independent Lisp storage fault, such as the hash table size check, still uses the regular condition constructor.

`Conditions.signal` searches the active handler groups using the world's type relation. In `nominal-types.ts`, `ERROR` and `STORAGE-CONDITION` are separate children of `SERIOUS-CONDITION`. The calibration program installs a handler for `ERROR` as a negative control. The exact storage handler and the parent handler are applicable. The error handler must remain silent. During a handler call the runtime temporarily disables that group and more recent groups, preserving the usual rules for a condition that arises in a handler.

## 5. Follow a restart across a host callback

We can now reconstruct the successful run at the beginning of the chapter. The longer test program adds a lexically captured list `(:SAVED)`, a host callback and a final result constructor to the smaller example. The Lisp expression `(demand :callback :arena)` asks for the ordinary array failure inside a callback. The selected restart is named `USE-SMALL`.

Lisp passes a closure to the synchronous host operation `THROUGH-HOST`. The host invokes it while the Lisp caller is suspended. The closure attempts the empty array allocation. The handler chooses a restart in the suspended caller.

```ts
s.platform().install(world.intern('THROUGH-HOST'), 1, ([fn], context) => {
  const invoke = context.callback(fn, () => [])
  assert.equal(invoke(), 1)
  mark('PENDING')
  return [world.nil]
})
```

A nonzero callback result alone cannot identify the selected exit. In `host-call.ts` the invocation retains the actual cause separately. A *packet* is the ordered collection of Lisp return values. `transferRoots` protects references in the pending packet so collection at `PENDING` preserves the Lisp restart argument.

Host finalization releases borrowed resources and propagates the saved cause. `Machine.unwind` walks the active control records. At an `UNWIND-PROTECT` it saves the transfer on a Lisp frame and starts the cleanup. The frame’s root enumerator owns the result references until the original transfer can continue.

```mermaid
sequenceDiagram
    participant L as Outer Lisp call
    participant H as Host operation
    participant C as Callback into Lisp
    participant M as Execution machine
    L->>H: Supply closure
    H->>C: Invoke closure
    C->>M: Allocation refused
    M->>C: Signal storage condition
    C-->>H: Select outer restart
    H->>H: Retain pending cause and packet
    H-->>M: Finish host work and propagate cause
    M->>L: Execute protected cleanup
    L-->>M: Resume pending transfer
    M->>L: Enter receiving clause
```

The x86-64 VM trace in `sources/34-hardware-raw.txt` uses ordinary collection scheduling. The charge is cumulative. Occupied space includes garbage since the last collection.

| Marker | Charged words | Occupied words | Observable action |
|---|---:|---:|---|
| `BEGIN` | 0 | 8,148 | The test has collected with all padding retained |
| `HANDLER` | 0 | 8,148 | The handler has received the prepared object |
| `DETAIL` | 6 | 8,154 | The two-element restart argument exists |
| `PENDING` | 14 | 8,162 | The host retains the selected transfer |
| `CLEANUP` | 20 | 8,168 | The witness contains the inner dynamic value |
| `SELECTED` | 24 | 8,117 | Execution has reached the receiving computation |
| `RESULT` | 36 | 8,129 | The final four-element list exists |

Between `CLEANUP` and `SELECTED` the charge increased by four while the occupied count fell by 51. The accounting identity implies that collection reclaimed 55 words in that interval. Measuring only the initial and final occupied lengths would have yielded a change of negative 19 words for a computation that allocated 36.

The two values in the final packet were

```text
((:SAVED) (STORAGE-CONDITION :INNER) (:INNER :CLEANUP) :OUTER)
:OUTER
```

The saved list establishes that the lexical reference survived. The next element came from the handler, the third from cleanup and the last from the receiving computation. Repeating the experiment with collection at each allocation and observation exercised the same transfer with a different sequence of moves.

## 6. Failure before a function starts

A call can allocate before it has an active callee frame. Consider this definition and call.

```lisp
(defun take-rest (&rest args)
  (stamp :entered)
  args)

(take-rest :one :two)
```

`Machine.arguments` constructs a two-element list for `ARGS`. With 8,145 words occupied and an ordinary limit of 8,148, one three-word pair fits. The second pair triggers collection and then refusal. The transient list must survive collection while construction is in progress. The callee body never runs.

In the exact-handler experiment `BEGIN` recorded 8,145 occupied words and `HANDLER` recorded 8,148. Three words had been charged. The complete path charged 32 words, giving 29 after the refusal. The marker `ENTERED` was absent. The caller's condition machinery was already live when the callee failed to start.

The same issue arises in the runtime's own attempt to explain an ordinary fault. With no ordinary space left, `(car 1)` detects a type violation. The ordinary condition service starts to build a Lisp type-error object. Its allocation can be the operation that fails. `Machine.dispatchFault` therefore handles both a direct refusal and the distinguished refusal raised during delivery of a different fault.

```text
dispatch(cause):
    if cause is not a classified Lisp fault:
        propagate cause
    if cause is not the distinguished refusal:
        try ordinary condition delivery
        on exit other than the distinguished refusal:
            propagate that exit
    try delivery with the prepared condition
    if this produces a nonlocal exit:
        remember the selected transfer
    propagate the resulting exit
```

The second attempt occurs once. A hard failure during the prepared path propagates without starting another delivery. Both the initial invocation of a direct primitive and subsequent frame execution use this routine. A regression calls `MAKE-ARRAY` as a primitive from the host and observes one debugger visit. A second primitive throws an unrelated host error with identical text, producing no additional visit.

An intermediate service can change the meaning of a failure. The reader previously converted literal construction exceptions to `READER-ERROR`. A test reads a valid hexadecimal integer with a leading one and 704 zero digits, representing two raised to the power 2,816. It costs 46 words. The protected `READ` call has only 44 left.

The original runtime reported a reader error. `Reader.literal` now preserves the typed storage refusal. The constrained program receives `STORAGE-CONDITION`. With the retained padding released it reads the exact integer, and a malformed `#xQ` still produces `READER-ERROR`. These controls attribute the original failure to insufficient arena capacity.

## 7. When to protect the next allowance

The lifecycle extends beyond the handler call. Consider a handler that selects an outer `CATCH`. A protected cleanup starts before control reaches that catch. Inside cleanup the program executes `(catch :local (throw :local nil))`. The local throw has completed successfully, but the outer transfer is still pending. Restoring the ordinary allocation limit at the first successful catch could interrupt the rest of the cleanup.

The machine tracks the identity of the transfer chosen during storage delivery. A `Crossing` carries this transfer when an exit must leave a nested execution. `Machine.unwind` compares both the destination control record and the transfer object. Reaching the selected destination makes the reservation eligible to arm again. Another exit handled locally has no such effect.

The heap uses three phases during a drive.

| Phase | Applicable limit | Transition |
|---|---:|---|
| Armed | `M - B` | A refusal after collection opens delivery |
| Delivering | `M` | Arrival of the selected transfer permits a later rearm |
| Eligible | `M` until rearmed | An allocation observing `usedWords ≤ M - 2B` arms the reservation before checking its size |

Why two allowances? The selected clause may need to construct its result. Restoring the ordinary limit as soon as the live set fits under `M - B` could leave zero words for that clause. Requiring another `B` words gives the continuation the same space as the measured recovery path. A large live set can prevent rearming before another hard failure. Likewise, if a different transfer supersedes the selected exit, the reservation remains open until this drive finishes.

Two successive `HANDLER-CASE` forms in one `PROGN` test that a completed recovery can be followed by a second one. A stronger test performs four constrained recoveries in a single drive. It reaches a block, a catch, a `TAGBODY` target via `GO` and then another block. The program drops the previous padding and collects before filling the ordinary area again.

In the negative control, cleanup releases its padding, completes the local throw and fills the arena to `M`. In one x86-64 VM run the occupied count fell to 3,346 and then reached 8,192. If the local catch had armed the reservation, that last allocation would have failed at 8,148. The *next* empty array request reached the hard limit. A second negative control filled the arena during the handler itself.

Across the sixteen combinations of hardware, engine, checks and collection schedule, this test produced 96 completed transfers and 32 hard failures. Each attempt made one observed store, visited the handler once and ran cleanup once. A successful independent call followed each hard failure. The outer drive detaches its reservation during finalization.

## 8. What survives collection and restoration

Suppose a handler stores its condition in `*REMEMBERED*`. The Lisp program now has a reference to an ordinary object. A later refusal in this session can deliver the same instance again. Its identity cannot serve as a unique identifier for a failure event. The retained object has no fields recording an earlier source position or request size.

Should a saved image include this object? An image serializes the persistent Lisp world. The heap can traverse persistent roots separately from runtime owners, including active frames and host references.

The image test in `storage-pressure.test.ts` gives the answers in four steps.

1. Store the delivered condition in `*REMEMBERED*`, collect and check that the object is reachable from the image roots. Save the image.
2. Restore the image into a new bounded world that collects on every allocation. The value of `*REMEMBERED*` is still a `STORAGE-CONDITION`.
3. Trigger a refusal in the new session. The newly delivered object is distinct from the remembered value. The session prepared its own record after installing the restored world and its classes.
4. Clear the Lisp reference and collect. The new record is absent from the persistent image traversal but still has the expected type in the running process. Close the session and collect again. The handle is now unknown.

A temporary owner is sufficient to keep the runtime's preparation alive. Persistent program state determines what is serialized. The destination session chooses its own budget.

## 9. Testing the common execution path

The native compiler in [[CTK-CL-016]] returns to the runtime for operations that require its services. [[CTK-CL-RET5]] describes how the compiler determines which values a generated region needs on entry. Here the opposite direction matters. The live frames on return must support the same handler search, root traversal and control transfers as the VM.

The experiment at the ordinary limit exercised three triggers with six recovery policies in each of the sixteen configurations. The triggers were an empty array, partial rest-list construction and allocation during preparation of an ordinary type error. The table groups all 288 attempts by policy. The cost column excludes the pair already allocated in the partial rest-list case.

| Policy | Attempts | Additional charged words |
|---|---:|---:|
| `HANDLER-CASE` for `STORAGE-CONDITION` | 48 | 29 |
| `HANDLER-CASE` for `SERIOUS-CONDITION` | 48 | 29 |
| Restart with a Lisp argument | 48 | 36 |
| Restart through a host callback | 48 | 36 |
| Debugger selecting a restart | 48 | 36 |
| Decline, enter debugger and report | 48 | 12 |

The debugger chose the restart by its identifier at the active stop. It passed a keyword into the clause. In the decline case no selection was made and the host received a diagnostic after cleanup. An observed visit counts separately from a successful exit. Of these attempts, 240 completed a selected recovery and 48 tested declining behavior.

Every native configuration recorded 999 invocations of generated regions across the eighteen calls. The corresponding number was zero for the VM. This counter distinguishes actual native execution from simply setting a backend option. The maximum sampled occupation was 8,168 words in the ordinary schedule and 8,162 with collection at each allocation and mark. A sampled maximum cannot prove an upper bound between observations. The hard-limit check in the allocator enforces that bound.

In the original release test the declining handler leaves the host diagnostic and source location unchanged. Counting visits shows that the storage handler and debugger now each see the failure once. The original store and cleanup remain visible and a following request succeeds.

## 10. What does recovery cost on a successful call?

The experiment varied two factors independently, the implementation revision and the presence of a finite budget. Initially each outer drive prepared its own reservation.

| Variant | Application revision | Budget |
|---|---|---|
| A | `8df03f6` | Default |
| B | `8df03f6` | 32,768 words |
| C | `c07e5ea` | Default |
| D | `c07e5ea` | 32,768 words |

Each worker imported the public package, checked its resolved path and verified a private copy of the application’s 148 files against a digest derived from Git. Heap capacity stayed at 16,384 words throughout.

Two Lisp functions sum the integers from zero through 255. One uses arithmetic with zero charged heap allocations. The other builds 256 pairs, reverses the list and reduces it. A third workload calls the `CONS` primitive directly from the host, reads the first element and adds it to the checksum. All three must produce 32,640 per group. Every list or direct group allocates exactly 768 words. The application functions run through both execution engines. The direct host case has no generated Lisp body.

The measurements used a reserved timing CPU on the x86-64 worker uu. A block consisted of one fresh Node process per variant for the selected engine. Four blocks ran in orders `ABDC`, `BCAD`, `CDBA` and `DACB`. Each variant occupied each position once. Every ordered adjacent pair appeared once. To estimate the cost of enabling the finite limit in the first implementation, calculate `100 × (D / C - 1)` within each block and take the median. The revision comparisons at fixed budgets are `C / A` and `D / B`.

The initial measurement used a first call, one warm-up batch and one sample. All twenty paired comparisons, including the `B / A` control, changed sign across the four blocks. The native list sample took roughly 1.4 times its warm-up in each configuration. A second measurement recorded six batches after warm-up, retaining every observation. The table reports the late median of batches four through six within each process, paired across the four independent blocks. Positive numbers indicate longer elapsed time.

| Workload | Enable finite limit, D / C | Default revision change, C / A | Finite revision change, D / B |
|---|---:|---:|---:|
| VM arithmetic | −4.74% | +2.30% | −0.97% |
| VM list | −0.52% | −0.62% | +2.62% |
| Direct `CONS` | +5.26% | −1.31% | +10.92% |
| Native arithmetic | −0.81% | −5.95% | −1.58% |
| Native list | +3.44% | −8.06% | −4.84% |

The paired effect of enabling the finite budget changed sign across the four blocks for every workload. For example, the VM list ranged from −17.18% to +26.28%. The four blocks provide little precision about a small effect. Of 96 samples each, 77 VM list batches and 65 native list batches fell below the 100-millisecond calibration target. The native list median per call across configurations fell from 8,551 microseconds in batch one to 4,046 in batch six. Process history matters even after the initial warm-up. Repeated batches in the same process do not provide independent evidence about variation between processes.

One result merited a separate experiment. For the direct primitive, `D / B` was positive in every block, ranging from +1.81% to +22.11%. The shorter measurement had given a median of −1.07%. Both had run the arithmetic and list functions before the direct calls. A third experiment loaded the same application and ran only direct calls, now with 1,048,576 applications per measured batch. The fastest observed call in the preceding experiment took 1.8417 microseconds. The selected count was the first doubling of a 256-call group that predicted at least one second of work at that rate.

### Separating configuration from activation

The isolated comparison in Gate request `r9698` showed a consistent penalty. A bounded call in D took 2.1322 microseconds at the late median. In B it took 1.8611 microseconds. All four paired finite revision changes were positive. Their median was +13.97%.

`Machine.drive` constructed a reservation, computed its limits and created its release operations on every outer entry. The session's heap limit, allowance and refusal identity were constant throughout those calls. The lifetime of that configuration was different from the interval during which the heap should apply it.

Revision `01ccbcf` prepares one reservation with the condition service after session initialization. The outer drive calls `enter()` to arm and attach the reservation. Its finalization code calls `leave()` to detach it. Nested callbacks share the same state. The heap applies no reservation while idle. The machine can discard its previous field for an independently created active reservation.

The repeated isolated runs kept the timing worker, caller, fixture and four balanced orders unchanged. Only the application inventory in C/D changed. The table compares paired medians within each measurement. Each run included 96 timed batches of direct calls on Node v24.18.0 with toolkit checks disabled. All charged 3,145,728 words per batch and completed 245 collections.

| Reservation setup | D / C | C / A | D / B | B / A |
|---|---:|---:|---:|---:|
| Per outer drive, `r9698` | +12.36% | +1.50% | +13.97% | −0.68% |
| Per session, `r9879` | +8.55% | +4.20% | +16.98% | −4.04% |
| Per session, `r9881` | +11.68% | +0.93% | +12.54% | −0.03% |

During `r9879` the other logical processors sharing the timing CPU’s cache group showed 2.8–9.4% activity. Even B/A ranged from −13.99% to +3.83%. Repeating the measurement on the same CPU with 0.1–0.2% sibling activity gave a B/A median near zero. In that repetition D/B ranged from +10.36% to +14.87%. The simpler lifetime removed duplicate state, yet the direct-call cost remained.

### What does an additional collector registration cost?

A finite session retains the prepared condition even between calls. In revision `01ccbcf` it did so with `World.retain`. That operation adds a reader to the same set used for temporary roots. Every direct `CONS` call adds and removes one reader for its arguments and another for its active machine frames. Only collection needs the readers’ values. Every invocation still updates the set.

A test subclass counted those updates while delegating each registration to `Heap.roots`. The unlimited session had six idle readers and eight during the call. The finite session had seven and nine. Both returned to three world readers after close. Retaining the existing symbol `NIL` in the unlimited session reproduced the finite counts and cost zero Lisp words. This suggested a controlled experiment.

The timing used the original, uninstrumented heap. In both application revisions, the experiment compared an unlimited session with the same session configuration holding one additional reference to `NIL`. That reference remained live across all timed calls. Neither group activated an allocation allowance. The original four orders, the `CONS` calls and the checksum were unchanged.

With the earlier implementation, `8df03f6`, the extra reference increased elapsed time by a paired median of 10.87%. The four increases ranged from 10.13% to 12.89%. On `01ccbcf` the median was 11.07%, ranging from 8.21% to 12.21%. The earlier implementation had no storage reservation code. Adding this one registration was sufficient to reproduce most of the measured cost. This result establishes a sensitivity to the additional registration for this workload. It cannot identify an internal mechanism in the JavaScript engine.

### Sharing the session reader

Revision `6d2adb3` stores the condition, distinguished refusal and reservation together. The session already has a temporary root reader for its current result. When the collector asks for those roots, the reader now includes the prepared condition. Replacing the current result leaves the condition reachable. A bounded session has the same six idle readers as the default session.

Sharing the reader requires care at shutdown. A host can own a resource with a disposal function that collects and then throws. Closing the session must invalidate new submissions and clear the current result before invoking that disposer. The old implementation kept its condition alive until after disposal. The revised session detaches the reader in a `finally` clause at the same point. A test observes the condition during the disposer’s collection, checks that the intended exception reaches the caller and verifies reclamation on the next collection. It runs on both fresh and restored sessions.

The next measurement restored the original budget comparison. In `r9933`, D/B was −4.24% and D/C was −8.88%. The timing wrapper waited two minutes for the processor group to become quiet and then issued a warning. Other CPUs sharing its cache showed 6.8–9.7% activity during the run. The earlier B/A control was now +3.62%, with every block positive. This result is insufficient evidence for a speedup.

An independent repetition, `r10176`, used the same processor and verified workers with 0.1–0.3% activity elsewhere in its group. At the finite budget the revision change D/B was +1.24%. The four increases were +1.13%, +1.58%, +0.26% and +1.35%. Enabling the budget on the consolidated revision gave a paired median of +0.67%, with changes from −1.87% to +4.17%. We kept the single session reader. The original +13.97% direct-call penalty was substantially reduced. A small positive cost remained in every finite revision pair in this repetition. The measurements do not establish a general application speedup.

## 11. Verifying the evidence

Each branch checkpoint ran all 366 planned items afresh. The initial revision passed 807 Common Lisp tests on each worker in each checks mode. The session-owned version passed 809. The consolidated reader passed 810 in `r9897`. All three checkpoints passed Workbench and the two x86-64 typechecks. The constrained tests and timings are separate ticket experiments.

The ticket directory is `ttmp/2026/12/16/CTK-CL-019--recoverable-common-lisp-heap-pressure`. Its `scripts/09-assess.py` checks the constrained observations. `scripts/10-costs.py` compares each timed record with an independently qualified worker fingerprint covering the driver, Lisp input, application inventory, budget and execution profile. That check caught a stale qualification during development. Request `r9523` reused earlier logs containing one sample per workload. Including the workload digest in the job command produced nine fresh jobs in `r9524`, with all six expected sample positions. Only the matching records were used.

To check the archived results without reserving another timing CPU, run the following in a tmux session at the repository root.

```sh
ticket=ttmp/2026/12/16/CTK-CL-019--recoverable-common-lisp-heap-pressure
(
  set -e
  npm run -s gate -- link "$ticket/gate/74-records.ts" "$ticket/gate/75-costs.ts"
  trap 'npm run -s gate -- unlink 74-records.local.ts 75-costs.local.ts' EXIT
  npm run -s gate -- test --here --base 8df03f6 --no-supersede \
    --suites cl/storage-records,cl/storage-replay,cl/storage-constrained,cl/storage-costs,cl/storage-late,cl/storage-direct,cl/storage-reused,cl/storage-repeat,cl/storage-inert,cl/storage-session-cost,cl/storage-final
)
```

The central constraint on recovery is the continuing availability of the computation that can choose an exit. The allocator can recognize a failed request and preserve space. The language runtime knows which handlers, bindings, cleanup operations and return values must survive. Keeping those decisions with their existing owners allows both execution engines to recover under the same measured limit.
