---
title: Compiling a Common Lisp program when it is first called
aliases: [CTK-CL-RET6]
tags: [article, project, compiler-toolkit, common-lisp, native-code, runtime, benchmarks]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Compiling a Common Lisp program when it is first called

Restoring a small application with its system loader caused the compiler to open 1,043 native images. Two calls to the application's saved function used one of those images. The process exited without invoking generated code in the other 1,042.

This observation suggests an experiment. Supply the restored world with the verified programs it needs to execute, and let a call into a program initiate native compilation. If the application spends most of its time in a small part of the system, perhaps only that part needs to be compiled. The experiment must account for two consequences. A caller that previously received a ready function may now have to wait for compilation. A recursive call can make generated code available while an earlier invocation of the same program is still executing its bytecode.

This chapter explains the decision, runtime protocol and measurements in CTK-CL-RET6. It follows the implementation of resumable native functions in [[CTK-CL-016]] and the analysis of service requests in [[CTK-CL-RET5]]. It examines an application loaded through ASDF, the Common Lisp system definition and build facility, and restored under six compilation policies.

The large improvement was in the time required to restore an application and obtain its first result. Eager native compilation took a median of 72.055 seconds in the comparison, and compilation on entry took 2.387 seconds. The virtual machine returned that answer in 2.158 seconds. A cold source build gave a substantially different result. Understanding that difference requires following a program from installation through its first call.

## 1. Choose the unit of compilation by observing the unit of execution

A top-level Common Lisp form can define several functions. An outer function can construct closures that refer to local variables, constants and other functions. The compiler has to preserve these relationships when it saves the definitions and restores them in a new process.

The implementation uses four related objects.

| Object | Information owned by the object | Representative operation |
| --- | --- | --- |
| Core program | Resolved bindings, lambda bodies and source locations | Analyze a definition and its nested lambdas |
| Bytecode program | Functions, verified instruction streams, binding descriptors and literals | Execute one operation on the VM |
| Installed unit | A program associated with one world's literal pool and an optional native target | Offer the program for backend compilation |
| Activation frame | A particular invocation's arguments, slots, program counter, packets and control context | Resume this invocation after a call |

The word *program* here denotes one compiled unit in a running world. An ASDF system can contain many such programs. A unit can contain several callable functions, each addressed by an index within the unit. Index zero is the initializer. A Lisp closure identifies a function by its program pool and index and carries its captured values.

A single source file therefore has several useful counts. It can produce a certain number of installed units, contain a larger number of declared lambdas and cause yet another number of actual native calls. None of these counts can be recovered just by counting `DEFUN` forms in the source text.

### Observe the existing native interface

The compiler already accepts an operation that links a Mid program into an executable target. Mid is the general-purpose intermediate representation used by this backend. The operation receives the program and the number of machine words used for the activation of each function. The returned target has a byte count and two operations, `invoke` and `close`.

The measurement in `scripts/01-observe.mjs` uses that interface. It retains the assembly observed at the `window.target` stage and the requested vector of frame widths. This comparison is deliberately strict. It identifies repeated emission of the same observed assembly and layout. It cannot find every program that computes an equivalent result. The experiment links every request and never executes through a reused mapping.

```text
when a link is requested:
    observe the assembly produced by the actual native backend
    form a comparison key from the frame widths and assembly
    record whether another instance with the same key is still live
    create one record for this request

when the target is invoked:
    increment the request's invocation count
    record the function index in this request's set
    invoke the original target

when the target is closed:
    check that it has not already been closed
    mark this request closed and reduce the live count for its key
    close the original target
```

For an example of why lifetime matters, suppose a program is installed in two sessions. With both sessions alive at once, identical mappings might be candidates for simultaneous sharing. If the first session was closed before the second began, the second request would require keeping something alive beyond the first session's lifetime. That is a different resource management decision.

The following counts come from the unclocked application census. A used function denotes a pair of link request and function index with an observed generated invocation. A request serviced entirely by the machine can enter an installed program without invoking its generated target.

| Workload | Links | Declared functions | Used functions | Links without an invocation | Active duplicates |
| --- | ---: | ---: | ---: | ---: | ---: |
| One copy of the earlier application set | 22 | 53 | 33 | 0 | 1 |
| Two overlapping sessions | 44 | 106 | 66 | 0 | 11 |
| Two successive sessions | 44 | 106 | 66 | 0 | 2 |
| Repeated and changing arithmetic | 64 | 64 | 64 | 0 | 33 |
| Source boot of ASDF and the sample | 2,276 | 4,640 | 2,140 | 423 | 120 |
| Restore followed by two application calls | 1,043 | 3,372 | 1 | 1,042 | 35 |

The two session experiments contain the same number of links and the same number of distinct assembly keys. Only the duration of simultaneous ownership changes. The repeated arithmetic case shows that shared compilation can be worth investigating for some clients. It is a poor predictor of the restored application.

The restored sample linked 16,265,888 bytes of native files. The mappings corresponding to the 35 active duplicates accounted for 482,256 bytes of that total. The requests with no generated invocation accounted for 16,252,112 bytes. These groups overlap. Adding the two numbers would double count some mappings. Even considered independently, avoiding preparation of unused units is a much larger opportunity here.

A global map of the observed assembly keys would also have retained substantial data. In the cold ASDF experiment the UTF-8 encodings of the distinct keys alone occupied 17,528,014 bytes. That measurement excludes JavaScript object overhead. The exact keys were a way to study duplication. They were never a proposed permanent representation of a compiled application.

## 2. Place the decision before backend work

Consider three points at which a compiler could postpone work.

1. A linker can delay opening the generated native file. At that point the compiler may already have constructed the control-flow maps, selected specialization sites, emitted Mid and run the optimizer.
2. A backend can delay all of that work until a function is entered. For this it needs to distinguish the first entry of an invocation from the continuation of an earlier invocation.
3. The loader can postpone the entire program, including processing of the definitions. This can change the meaning of a subsequent form if the earlier form creates a package, defines a macro or initializes shared state.

The second choice addresses the measured problem and preserves the way ASDF establishes its definitions. The Lisp machine already knows when a call constructs a new frame. It has the program, knows the function index and can retain the inputs a backend needs. The decision therefore belongs to the installation and invocation protocol of the language.

The rest of the compiler continues to use the standard toolkit stage graph. The Lisp frontend supplies Core and verified bytecode. The native backend adds its analyses and lowering stages to that graph. A backend can also decline to produce a target. In that case the verified bytecode is sufficient to continue.

```text
                       source, file or restored image
                                      │
                             Core and bytecode
                                      │
                            install a program pool
                                      │
                 ┌────────────────────┼────────────────────┐
                 ▼                    ▼                    ▼
           no backend            eager backend         entry plan
                 │                    │                    │
                 │               compile now          save decision
                 │                    │                    │
                 ▼                    ▼                    ▼
              VM frame        available executable    choose on a call
                                                           │
                                                 VM or generated frame
```

The choice applies to the whole installed unit. Compiling a single lambda at a time could further reduce the cost of units with many unused siblings. It would also require decisions about cross-function references, code layout and separate lifetimes inside a program. The original census already isolated 1,042 unused whole links in the restored process. Changing the unit representation was unnecessary to test that observation.

## 3. Write a policy and inspect it before a program runs

The entry plan wraps the existing `Backend` interface. Here is a session that defers compilation of a restored entry to its first invocation.

```ts
import { Session, native, onEntry, restore } from '@go-go-golems/ctk-common-lisp';
import { nativeWindow } from '@go-go-golems/ctk-run/window';

const producer = new Session();
producer.evaluate(
  '(defparameter *count* 40) (defun next () (incf *count*))',
  'counter.lisp',
);
const image = producer.image().entry('COMMON-LISP-USER', 'NEXT').save();
producer.close();

const plan = onEntry(native(nativeWindow));
const receiver = restore(image, s => s.use(plan));
try {
  console.log(receiver.describe().native.linked); // 0
  const [answer] = receiver.start();
  console.log(receiver.world.heap.integerValue(answer)); // 41n
  console.log(receiver.describe().native.linked); // 1
} finally {
  receiver.close();
}
```

The file or image establishes what a program means in the receiving world. Code addresses and the host callback are choices of that world. Writing the image on a host that has a native backend does not require the receiving process to have the same target. The test suite also saves a second image after activation and opens it in a VM session. The saved counter continues to advance.

The program-entry callback receives a source span, a function index and an entry count. A policy can make its decision from these facts, using ordinary TypeScript functions for the parts specific to an application.

```ts
import { native, onEntry, type ProgramEntry } from '@go-go-golems/ctk-common-lisp';
import { nativeWindow } from '@go-go-golems/ctk-run/window';
import { mid } from '@go-go-golems/ctk-mid';

const application = (e: ProgramEntry) =>
  e.file === '46-protocol.lisp' || e.file.startsWith('/sample/');

const target = native(nativeWindow).plan(mid.standard);
const plan = onEntry(target)
  .when(e => e.id !== 0 && application(e))
  .doc(({ params }) => ({
    summary: params.filtered
      ? 'Compile application functions on first use.'
      : 'Compile at the first program entry.',
  }));

console.log(plan.describe());     // { filtered: true }
console.log(plan.help().summary); // Compile application functions on first use.
```

The two inspection operations do not execute the predicate. A callback that produces help can read the current settings without running any Lisp code. The entry selector runs at an actual invocation. The backend's own site selector, when configured, runs during compilation. A native region observer runs later, after generated code has published its request. The three callback times are separate properties of the API.

The predicate in this example recognizes the files of the measured sample. An application deployed under other paths must identify its own source set. The identities are taken from the program's source spans and survive the file and image round trips exercised here.

An entry count of one can refer to two different operations.

- In a fresh installation, the initializer can be the first entry into the program. A filter rejecting index zero receives a second offer when the function is called.
- A restored world reconnects the definition without executing its initializer. A call to the restored function can therefore be the first offer, with a nonzero index.

The count belongs to the installed program across its functions. Two independent receivers of the same compiled file count their own calls. An entry selector captured by an existing installation remains the same when the author changes the plan's `when` predicate for future installations. The backend object remains available to the pending decision. Its compilation settings are observed when the decision is accepted. A test in `apps/common-lisp/test/entry.test.ts` distinguishes these two forms of configuration.

## 4. Keep the activation decision attached to the frame

The main runtime change concerns the point at which a function invocation acquires an executable. Before activation can call author code, the current application must already be visible to the collector. The function's arguments and captures can be the last references to live Lisp objects.

The relevant implementation is `Machine.invoke` in `apps/common-lisp/src/world/machine.ts`. A closure supplies its pool and function index. The machine locates the program and its code, copies captured slots into the frame, checks the supplied arguments, constructs the frame and pushes it onto the machine's stack. An installed pending decision can now run with those values visible as roots.

The installation record and the frame have different lifetimes. The record can acquire a target after any qualifying call. A frame that has already begun interpreting remains an interpreted frame until it returns or unwinds.

### A transition during recursion

Take this example, reduced from the actual regression test. The special variable `*bias*` starts at one. Each invocation establishes a new dynamic binding, and an `UNWIND-PROTECT` records the state visible during cleanup.

```lisp
(defparameter *trace* nil)
(defparameter *bias* 1)

(defun walk (n)
  (let ((*bias* (+ *bias* 1)))
    (unwind-protect
        (if (zerop n)
            (values 1 *bias*)
            (multiple-value-bind (v b) (walk (1- n))
              (values (* n v) b)))
      (push (list n *bias*) *trace*))))
```

The test chooses the third offer because it puts the transition inside the first recursive call. For an application calling `(walk 3)`, the relevant sequence is as follows.

| Offer | Operation | Chosen execution for the new frame |
| ---: | --- | --- |
| 1 | Install WALK and run initializer zero | VM |
| 2 | Enter WALK with argument 3 | VM |
| 3 | Enter WALK with argument 2 | Compile the program and use its executable |
| No further offer | Enter WALK with argument 1 | Generated code |
| No further offer | Enter WALK with argument 0 | Generated code |

At the third offer the frame with argument 3 is suspended. It owns a pending call, a dynamic binding and a cleanup record. The generated program exposes resumptions at specific instruction positions. A frame that began in the VM can have a continuation outside those positions. Even when the numeric positions happen to agree, consulting the program's latest execution mode would implicitly assert that every suspended activation had the required state.

The implementation records the chosen executable on the new frame after the entry decision. The dispatch loop reads `frame.executable`. A missing executable means that this invocation steps through its verified bytecode. The frame with argument 3 therefore resumes in the VM after receiving the two values produced by the nested call.

The observed results are 6, 5, `((3 2) (2 3) (1 4) (0 5))` and 1 when the test collects the function values, the list of cleanup observations and the original dynamic value. The most recent cleanup is at the head of the list because the source uses `PUSH`. The initial execution has three generated function entries. The second execution adds four. Both executions use the same linked program.

This choice also handles a nested function that performs a nonlocal transfer. The runtime still owns the control records. It can unwind across a generated frame, run cleanup in an interpreted caller and resume at the selected destination. The implementation introduces no second representation of those dynamic records.

### Re-enter a program while it is being compiled

A selector, an instrumentation callback or a linker can trigger collection or re-enter Lisp through an active host call. The dispatch loop must not start a second installation of the same program while the first is being considered.

The implementation uses ownership of the pending decision to express that state.

```text
activate(unit, functionIndex):
    take the pending decision from the unit
    try
        if there is a predicate and it declines this offer
            return the decision to the unit
            finish this invocation in the VM

        supply the unit's existing Core and bytecode to the graph
        ask the backend to compile the graph
        if the backend produces an executable
            publish it on the unit and account for the mapping
    on an exception
        return the decision to the unit
        propagate the exception through the ordinary call machinery
```

A nested call that arrives while the decision is absent and no executable has been published can already use the bytecode. It has its own frame. It does not attempt another compilation. A selector declining an offer leaves the decision available for a later call. A backend that has been called and returns no executable finishes the decision for this installation.

The distinction between an exception and a declined offer is observable. The tests interrupt selection and linking separately before execution of a function that increments a counter. The first call reports the exception. The next two calls return one and two. The machine has released the interrupted frame and has not replayed its effects. A separate reentrancy test invokes the function from the callback and from the original call. It observes exactly two effects and one link.

### Reuse the program without retaining the entire source graph

A fresh frontend graph can refer to the reader, expansion context and other temporary compiler state. Keeping that graph in every restored unit would increase the amount of storage retained by the deferred policy. The backend contract only requires the existing program and verified bytecode.

```ts
const graph = fromCore(unit.core)
  .set('core', unit.core)
  .set('bytecode', unit.program);
this.link(unit, graph, backend);
```

This internal fragment uses the toolkit's existing operation for supplying a completed stage. The backend extends the graph in the ordinary way. An instrumentation test reads both nodes in a backend and confirms that activation does not run `cl.verify-bytecode` a second time. A real file receiver has already checked the input before installing it. The delayed decision does not relax that check.

Both eager and delayed paths use `Machine.link`. A successful target increments the cumulative link and byte counts and the number of live native bytes. The program pool supplies the lifetime. Collection can retire an unreachable pool. A retained closure continues to reference its older pool after another definition replaces the public function binding. Machine shutdown releases all remaining targets. The resource test checks ownership in each state and every measured worker also checks that its live byte count reaches zero on close.

## 5. Compare the six compilation policies on one saved world

The measurement uses ASDF 3.3.7.3, the sample package and the worker protocol from the system integration work. The program installs three application source files, PACKAGE, OPS and READER. A function named NEXT returns the next value of a persistent counter. A separate program drives repeated calls to NEXT from inside Lisp.

A timing process that builds and immediately reuses its own image can introduce differences between policies before the application has begun its measured work. For instance, the builder can create a different sequence of temporary objects or cause collections at different times. This study used one VM producer and the same saved bytes for every restored worker. The cold source workers each started with a fresh directory and a new process.

| Name in the data | Decision |
| --- | --- |
| `vm` | No backend. Run bytecode in the machine. |
| `native` | Compile each installed program immediately. |
| `entry` | Compile on first entry, including initializer zero. |
| `functions` | Compile on the first entry with a nonzero index. |
| `selected` | Eagerly compile programs with source spans in the sample application or protocol driver. |
| `application` | Compile on a nonzero entry from those same files. |

The separate source filter is important. Comparing only the VM with eager native compilation would reveal that the latter incurred substantial work. It would provide no evidence about how much a caller could avoid by naming the desired source files. Comparing the two filtered policies isolates the additional effect of choosing a later compilation time within that source set.

### Verify the state of the computation

The producer started NEXT at 40 and obtained 41 and 42. It saved a 4,545,159-byte image. The driver checked the SHA-256 digest of the image before and after each receiving worker. The saved digest is in `sources/clret6-units.jsonl`.

Each receiving process followed the same sequence.

1. Open the image under the selected policy and report readiness.
2. Invoke the saved entry twice. The answers must be 43 and 44.
3. Invoke the independent batch driver once. The answer must be 45.
4. Double the number of calls in a calibration batch until the measured batch takes at least 100 ms. In this protocol a 1 ms scheduling disturbance would then contribute at most one percent of the calibration interval.
5. Execute a fresh batch of the calibrated length. Record wall time, CPU time and runtime counts separately.
6. Ask ASDF for the already loaded sample system and check that the action lists contain no source compilations or file loads.
7. Close the session and check the mapping counts.

Calling the batch driver during calibration advances the counter. Comparing every measured batch with the same expected total would silently assume that the earlier calls had no effects. Let the counter be `a` at entry to a batch of length `n`. The program sums the next `n` consecutive integers.

$$
S(a,n) = na + \frac{n(n+1)}{2}.
$$

The expected next value of the counter is `a + n`. Starting from 45, the auditor recomputes the expected result for every calibration and then for the measured batch. The observed batch size is checked against the number of doubling steps. The action lists are checked independently. A correct arithmetic answer alone cannot show that a restored system avoided unnecessary work.

The experiment used six rotations of the policy list. Each policy occupied each of the six order positions once during restoration and once during the cold experiment. A worker ran exactly one of the two workloads under one policy. That gives 72 measured workers plus the separate image producer. The transcript contains 948 records including calibration phases.

### Identify the reported costs

All measurements below come from Gate timing request r9121 on uu, CPU 15, tree `fc63dee64c47c789`, with Node v24.18.0. The same experiment also ran without timing on both x86-64 and AArch64 to check values and ownership. The wall-time estimates are medians over the six rotations on the timing host. Process CPU includes the program's lifetime in that worker. Peak resident memory is the process high-water mark returned by the host. It includes runtime and compiler memory in addition to linked files.

For restoration, the interval through first answer is the sum of launch through readiness and the first application call within a worker. The values for each worker are summed before taking the median. The median of paired ratios is computed within each order rotation before aggregating. It can differ from a quotient of two column medians.

| Restore policy | Through first answer, s | First call, ms | Links before → after first call | Links after final ASDF request | Peak MiB |
| --- | ---: | ---: | --- | ---: | ---: |
| VM | 2.158 | 6.51 | 0 → 0 | 0 | 301 |
| Eager native | 72.055 | 16.59 | 1,052 → 1,052 | 1,053 | 1,408 |
| First entry | 2.387 | 196.98 | 0 → 1 | 176 | 434 |
| Nonzero entry | 2.446 | 195.43 | 0 → 1 | 175 | 435 |
| Selected files, eager | 3.199 | 6.55 | 11 → 11 | 11 | 318 |
| Selected files, nonzero entry | 2.364 | 193.35 | 0 → 1 | 2 | 310 |

The first-entry policy used a median of 3.293 percent of the eager through-first-answer time. The six paired ratios ranged from 3.177 to 3.366 percent. The difference is large and consistent across all six order positions. The policy also moved work into the first call. Its median first-call interval was approximately 197 ms. The eager source filter made 11 links before that call, and its median first-call interval was 6.55 ms. A service that can prepare a restricted set of functions before accepting application requests has a different choice from a utility whose total time to its first answer matters most.

The number of programs in this experiment differs slightly from the unclocked census in section 1. The timed image includes the measurement protocol and its additional definitions. The census describes 1,043 linked programs in the earlier sample. The correct eager comparison for the timing experiment is 1,052 links before the first call.

### Follow the cost into the later ASDF request

All six policies observed the same empty build action lists when the loaded system was requested again. The host costs of determining that no work was necessary differed substantially.

| Restore policy | ASDF repeat, s | Repeat CPU, s | Process CPU, s | Steady μs per counter operation |
| --- | ---: | ---: | ---: | ---: |
| VM | 0.538 | 0.535 | 3.31 | 39.52 |
| Eager native | 0.885 | 0.815 | 72.61 | 51.22 |
| First entry | 13.615 | 11.096 | 16.48 | 52.65 |
| Nonzero entry | 13.580 | 11.097 | 16.59 | 53.06 |
| Selected files, eager | 0.557 | 0.554 | 4.23 | 50.24 |
| Selected files, nonzero entry | 0.816 | 0.579 | 3.81 | 51.68 |

The first-entry policy compiled one unit for the saved function and a second for the batch driver. The repeated ASDF request increased that count from two to 176. The source-filtered entry policy stayed at two. It executed the loader in the VM. A build system can perform no source recompilation while the runtime performs 174 additional native compilations on its behalf.

All native policies made approximately 11 generated invocations per counter operation in the long batch. The VM used about 68 bytecode instructions. The two counts describe different units of work. A generated invocation can perform several direct instructions before the next machine service. The VM recorded a median of 39.52 μs per operation. Source-filtered activation took 51.68 μs. Its six paired ratios to VM ranged from 1.117 to 1.530. No new policy in this experiment made this steady counter faster than the VM.

## 6. Test the prediction on a fresh source build

The initial census measured the restored world. A source build is a necessary second experiment because it exercises initializer zero. A first-entry policy that accepts initializers has a reason to compile every newly loaded top-level program. If it does, waiting until entry cannot eliminate those compilations.

| Cold policy | Through first answer, s | ASDF bootstrap, s | Sample load, s | Links through first answer | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| VM | 25.93 | 24.40 | 0.613 | 0 | 446 |
| Eager native | 141.71 | 139.35 | 1.509 | 2,291 | 732 |
| First entry | 144.34 | 141.59 | 1.780 | 2,291 | 733 |
| Nonzero entry | 75.81 | 60.50 | 14.333 | 453 | 610 |
| Selected files, eager | 27.14 | 25.30 | 0.960 | 24 | 445 |
| Selected files, nonzero entry | 26.34 | 24.01 | 1.379 | 9 | 445 |

Both unfiltered eager and first-entry policies linked exactly 2,291 units in every cold worker. The paired first-entry to eager ratio was 1.017 with a range of 0.934 to 1.127. There is no clear speed advantage for either policy in this comparison. In particular, the substantial improvement seen during restoration does not transfer to the cold source build.

Rejecting initializer entries reduced the number of links to 453. The sample load then took a median of 14.333 seconds. A substantial set of the system loader's functions was being entered for the first time during that operation. Selecting both the source and entry reduced the total to nine links and brought the median cold through-first time to 26.34 seconds. Its within-rotation median ratio to VM was 0.9998, with values between 0.954 and 1.076. The sample does not establish a cold speedup over the VM.

## 7. Use the policy within its measured scope

The VM remains the default. A backend passed directly to a session still means that the caller wants compilation at installation. The `onEntry` operation gives a caller control over the first opportunity to prepare a program. On the measured image, combining a source predicate and a nonzero function index retained the application in native code while avoiding compilation of the system loader. A production policy also needs an application where running the resulting code justifies that choice.

This distinction changes which compiler experiment should follow. An application with little recurring arithmetic and many calls back to the host can remain expensive after preparation costs have been reduced. A promising next experiment is to identify loops where the compiler can keep direct lexical values inside one generated invocation while preserving ordinary execution whenever a guard fails. The frequency of host transitions in this study supplies an observable quantity for that later experiment.

The work did not add cross-session sharing, migration of suspended frames, asynchronous compilation or an automatically chosen threshold. Those alternatives each require additional ownership or state-translation rules. Whole-program demand already isolates the dominant source of unnecessary work in the measured restored world. Another language client would need its own evidence about the appropriate installation unit before a generic scheduling abstraction could be justified.

### Reading the code and reproducing the results

The implementation is commit `d1d11ad` of `compiler-toolkit`. The frame diagnostic correction is `681dc7e`. The measured study and archived observations are in `4b04a4f`.

| Repository file | What to examine |
| --- | --- |
| `apps/common-lisp/src/world/backend.ts` | `ProgramEntry`, `EntryPlan`, `onEntry` and the ordinary backend contract |
| `apps/common-lisp/src/world/machine.ts` | `installPool`, `invoke`, `activate`, `link`, frame dispatch, pruning and release |
| `apps/common-lisp/src/world/session.ts` | Installation of a deployment policy |
| `apps/common-lisp/src/world/image.ts` | Reconnection to the receiving world |
| `apps/common-lisp/test/entry.test.ts` | Recursive transition, visible effects, ownership, exceptions and independent image receivers |

The checkpoint r9123 executed all 366 items, including 812 Common Lisp tests in both checking modes on each architecture. Request r9265 exercised the independent census, both forms of the ASDF application and the activation tests. The historical observer originally looked up an executable from the unit, reproducing the assumption that the new implementation had removed. After correction, the two direct observer reruns passed. The final historical replay, r9537, executed all 155 requested items with the corrected input handling described in [[CTK-CL-RET7]].

To inspect the data without rerunning the measurement, use the ticket directory in the repository root.

```sh
t=ttmp/2026/12/16/CTK-CL-RET6--review-native-compilation-units-and-ownership-across-compiler-clients
python3 "$t/scripts/05-summary.py" "$t/sources/clret6-units.jsonl"
```

The auditor checks the workload order, counters, application actions and checksum identities before printing medians and ranges. The individual CPU and wall times, batch lengths, live bytes and memory counts are retained in `sources/05-summary.tsv`. For a new timing use the ticket's `gate/52-measure.ts` with the repository's `tools/bench/uu.sh` and a new label. The diary gives the exact submission and host details.

The central result can be reproduced without any assumption about compiler speed. Restore the application without invoking an initializer. Observe one installed program acquire an executable on its first application call. Invoke a second program. Then ask the loader to inspect the same system again and count which other units acquire targets. That sequence identifies precisely which work a proposed compilation policy can remove and which work it merely defers.
