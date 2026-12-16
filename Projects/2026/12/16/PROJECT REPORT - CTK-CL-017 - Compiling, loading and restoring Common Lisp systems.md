---
title: Compiling, loading and restoring Common Lisp systems
aliases: [CTK-CL-017]
tags: [article, project, compiler-toolkit, common-lisp, systems, runtime, serialization, native-code, benchmarking]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Compiling, loading and restoring Common Lisp systems

A small Common Lisp application increments a private counter. Two calls to the freshly built program return 41 and 42. A new process has the same source, the same compiled files and the same compiler. What should its next call return?

The answer depends on what the second process accepts as its input. Loading the compiled files executes the program's initialization code. The next call returns 41. Restoring a saved image of the first process preserves the initialized counter. The next call returns 43. If a macro provider has changed, a third possibility arises. The consuming file can require recompilation even though its text has not changed at all.

The Common Lisp application in the compiler toolkit now supports all three operations. In CTK-CL-017 we implemented a versioned compiled-file format, ported UIOP and ASDF, added portable and host stream operations, exercised a synchronous foreign interface with SQLite and implemented restoration of an installed Lisp system. We also measured the compiler and the deployed programs on real inputs. The largest successful native system test entered generated code more than a billion times in a single run. A different execution history had previously exhausted the host heap.

This chapter follows the counter through the compiler, explains why a system builder needs evidence about both data and execution, and uses the larger failures to examine the lifetimes of generated programs and host resources. It describes the CL-017 implementation and its explicitly named artifact revisions. See [[CTK-CL-016]] for the native calling convention and [[CTK-CL-RET5]] for the earlier study of activation slots and resumption.

## 1. Execution during compilation

The unit of work in a source-based Common Lisp system is often a file. Its meaning depends on definitions established before it was read, while it was being compiled and while its compiled products were being loaded. Consider the following three files and the system definition that orders them.

```lisp
;; sample.asd
(asdf:defsystem "sample"
  :serial t
  :components ((:file "package") (:file "ops") (:file "reader")))

;; package.lisp
(defpackage #:sample (:use #:cl) (:export #:next))

;; ops.lisp
(in-package #:sample)
(defmacro advance (place) `(incf ,place 1))

;; reader.lisp
(in-package #:sample)
(defun next ()
  (advance (car (load-time-value (list 40) nil))))
```

The **reader** converts the characters of a source file into Lisp objects. A symbol read under `IN-PACKAGE` has the identity assigned by the selected package. The reader therefore depends on the package established by the first component. The **expander** invokes `ADVANCE` to obtain a form containing an increment by one. Changing the macro definition to increment by two changes the executable expression in the last component. The compiled consumer need never invoke `ADVANCE` at runtime.

The second argument to `LOAD-TIME-VALUE` permits a mutable result here. Evaluating `(list 40)` while loading the function allocates one list. Every invocation reaches that same list. Evaluating the expression at every call would return 41 indefinitely. Evaluating it once in the compiler and transporting the resulting process address would leave the second process with a reference into a different heap.

The desired order can be described as a set of actions.

```text
read system definition
  └─ compile package → load package
                         └─ compile ops → load ops
                                            └─ compile reader → load reader
                                                                    └─ call NEXT
```

An action pairs a component with an operation. `COMPILE-OP` compiles the file. `LOAD-OP` installs the resulting definitions. `TEST-OP` asks the system to run the test operation declared by its author. A system can delegate that operation to a test system with additional dependencies. Our task was to retain those semantics when the implementing compiler and runtime are CTK.

## 2. What can be transferred between processes?

### A compiled file

In the compiler, names, literals and closures refer to a particular **world**. A world owns its heap, packages and established bindings. The host represents a Lisp value as a word. A word can hold an immediate value or designate an object that the world owns. A printer can display the object referenced by a word because it has access to the same world.

The compiler has another kind of identity. Lexical binding identifiers in its Core representation describe which local variable an occurrence refers to. Those identifiers remain meaningful inside a transferred unit. They require neither a heap lookup nor a new package search. Preserving them while relocating literal references gives the receiver enough information to reconstruct a program.

At the CL-017 revision, the compiled file has the outer format `CTK-FASL/1` and the Core runtime revision `ctk-cl-core/2`. The distinction matters when changing a compiler. It is possible for a decoder to understand the outer envelope while lacking the rules needed to install the particular program inside it.

```text
compiler process                                      receiving process
----------------                                      -----------------
source
  │                                                   check envelope and limits
  ├─ macro execution                                           │
  ├─ resolved Core → unit descriptions ─┐              validate typed graph
  ├─ literals ─────► numbered records ──┼── bytes ──────────────┤
  └─ deferred initialization ───────────┘              reconstruct literals
                                                              │
                                                      install units in order
                                                              │
                                                       VM or native program
```

The literal table is a graph. Two fields can point to the same object. Objects can refer to earlier or later records, and certain values contain cycles. A recursive encoding that writes the complete child each time would both duplicate shared state and fail to terminate on a cycle. The encoder assigns indices. The receiver can allocate a destination before following its outgoing references. It can also delay work whose result requires a package or definition established by a previous top-level action.

The file reader has several independent responsibilities.

- `apps/common-lisp/src/world/artifact.ts` checks the envelope, declared extent, checksum and resource limits. It decodes the text under the format's rules.
- `world/unit-wire.ts` accounts for the literal work, checks record fields and graph references, and validates relations such as array displacement and the ordering of load-time destinations.
- `world/core-wire.ts` handles the structured program. Maintaining a single Core representation allows the receiving compiler to select an execution strategy using its own services.
- `world/unit.ts` owns the compiled file and installation process. In particular it can run a deferred initializer when its dependencies have been installed.

A test that merely truncates a file exercises the first boundary. A stronger test changes a graph reference, recomputes the enclosing checksum and asks the decoder to process the resulting bytes. The second test can fail only if a deeper check detects the inconsistency. Both cases belong in the file tests.

The following embedding example shows the process boundary without introducing a filesystem. The source defines a single function, so it needs none of the system registry setup used later.

```ts
import { Session, CompiledFile, printer } from '@go-go-golems/ctk-common-lisp'

const producer = new Session()
let bytes: Uint8Array
try {
  const source = '(defun total (a b) (+ a b))'
  bytes = producer.compile(source, 'total.lisp').encode()
} finally {
  producer.close()
}

const consumer = new Session()
try {
  consumer.load(CompiledFile.decode(bytes))
  const { world } = consumer
  const x = world.heap.integer(20n)
  const y = world.heap.integer(22n)
  const values = consumer.call(world.intern('TOTAL'), x, y)
  console.log(values.map(v => printer(world).print(v)))
} finally {
  consumer.close()
}
```

A Lisp call returns an ordered packet of values. The packet in this example contains the number 42. A zero-value return and a single returned `NIL` have different packet lengths. Transport tests should compare the whole packet. Printing a single primary value can conceal a defect in a secondary value such as the position at which reading stopped.

### A live image

Loading the compiled files of SAMPLE recreates the initialized list. To resume a counter that has already advanced, the runtime must record the list as it exists at the time of export. An image also contains the symbols pointing to cells, functions referring to literal pools and closures referring to earlier bindings. The export traverses the reachable data and describes those identities together.

The CL-017 image revision is `CTK-IMAGE/2`. Study `world/image.ts` and `world/image-arena.ts` with the object-specific readers in `class-wire.ts`, `generic-wire.ts` and `stream-wire.ts`. A useful review technique is to label every item by its owner and ask whether that owner can survive a process change.

| Item | Saved observation | Work on restoration |
| --- | --- | --- |
| List and captured cells | Object identity, contents and references | Allocate new handles and restore the relationships |
| Symbols | Names, package membership, imported identities and cell contents | Reconstruct package indices and protections |
| Function | Code and literal references, captured data | Install the pool and apply the receiver's execution policy |
| Generic function | Methods, qualifiers and specializers | Rebuild lookup state when needed |
| Registered host operation | Identity required by the saved program | Supply the receiving implementation |
| Connection to SQLite | Must already have been released | Open a fresh connection for the next request |

A saved Lisp object and a native executable have different requirements. The Lisp function must continue to see the list that it previously modified. The receiver can choose to execute that function in the VM. It can instead generate instructions for its own processor. Neither choice should cause the program to execute its list initializer a second time.

## 3. Running the system manager

ASDF is the system definition and build facility used by the test applications. UIOP is the portability library that supplies operations used by the system manager. The implementation runs the pinned Lisp programs with a small explicit CTK port. The original upstream concatenation of the header, 15 UIOP files and 24 ASDF files has a known digest. `src/systems.ts` reads the ordered groups specified in the upstream recipe. `src/asdf.ts` applies the implementation choices at identified locations. This lets a reviewer distinguish an upstream dependency change from a port change.

We provide the source directories, artifact root and compiler revision through the host interface. The directory below is an example of a prearranged, trusted filesystem containing the unpacked ASDF sources and SAMPLE.

```ts
import { Session } from '@go-go-golems/ctk-common-lisp'
import { nodeFiles } from '@go-go-golems/ctk-common-lisp/node-files'
import { systems } from '@go-go-golems/ctk-common-lisp/systems'

const files = nodeFiles('/srv/private-build')
const session = new Session().readEval()
try {
  const app = systems(session, files)
    .sources('/sample')
    .artifacts('/cache/', 'ctk-cl-017')
    .doc(({ params }) => ({ summary: params.sources.join(', ') }))

  const history = app.actions()
  console.log(history.describe())
  app.load('sample')
  const compiled = history.filter(a => {
    const e = a.describe()
    return e.operation === 'compile-op' && e.outcome === 'done'
  })
  console.log(compiled.map(a => a.describe().component))
} finally {
  session.close()
  files.close()
}
```

This caller illustrates three different times at which the host can participate. The builder records configuration. `app.load` boots ASDF and invokes the system operation. The action collection permits inspection without rerunning a component. The initial history is empty. The later filter returns the three completed compilations in the cold build. A caller monitoring events at execution time can attach an observer through `app.observe`.

The host must explicitly permit read-time evaluation for these trusted inputs. A source file can execute Lisp during reading and macro expansion, long before the application receives its first business request. Artifact checks preserve structural invariants. The decision to run source, compiled modules and foreign libraries remains a separate host responsibility.

## 4. Deriving the validity of a previous build

Consider an edit that changes the literal increment in OPS from 1 to 2 while preserving its file modification time. A validity rule based solely on timestamps misses the change. A rule based on the consumer's source digest also misses it. The dependency is an execution of the macro in a particular compilation environment.

ASDF provides the component graph and the current action plan. CTK's `SystemFacts` gathers evidence against the graph chosen for this operation. For the compilation of READER in the sample, the input list includes the system definition, the package and macro sources, the two installed producer artifacts and the source of READER. Producer artifacts matter because a new compiler policy can change their behavior while leaving their sources untouched.

The **key** identifies the proposed compilation. A separate **record** describes the actual product and the conditions in which it can be used. The following pseudocode omits the encoding details.

```text
inputs = [(path, digest(read(path))) for path in plan.dependencies]
policy = digest(registry, port, host_revision)
key = digest(runtime_revision, policy, operation, component,
             reader_settings, inputs, output_path)
if record matches key and the world restriction permits this receiver
   and digest(read(output_path)) matches record:
    permit artifact reuse
else:
    require a new compilation
```

Several less obvious dependencies occur in practice.

1. `*FEATURES*` controls which conditionally read expressions enter the program. A feature acquired while loading a dependency can change the next compilation.
2. Readtable case, base and default float format can change the objects produced from identical text.
3. A macro can compute a constant by reading some other file. A reader can ask whether a file exists. The absence of a file can therefore be part of the evidence.
4. A compile-time-only form may establish state required by another component. Reusing a compiled object in a fresh process cannot reproduce an effect that was never part of its load-time work.

An explicit host revision covers other inputs under the deployment's control. Without a suitable revision the implementation restricts reuse to the originating world and its images. The revision is a claim by the engineer supplying the compiler configuration. Assigning an arbitrary constant to it does not make arbitrary compilation reproducible.

The choice to publish an object and its record as separate files also matters. Atomic replacement can give an ordinary reader a complete object. It cannot make the two publications one atomic update. Rechecking the record against the actual object lets the next reader reject a mismatched pair. The supported workflow keeps source inputs stable during the plan and uses separate output roots for independent writer policies.

### A counterexample to narrower invalidation

Could we reduce rebuilding by recording only the macro definition used by a consumer? A concrete experiment answers the question. A function named `AMOUNT` is compiled in a different file from the macro that invokes it.

```lisp
(defun amount () +base+)

(defmacro advance (x)
  (+ x (funcall (symbol-function 'amount))))

(defun value ()
  (+ (advance 40) #+bonus 10 #-bonus 0))
```

In one edit the system changes an unused prerequisite. The current graph policy recompiles the unused prerequisite and its declared consumer. A more selective rule that records only direct expansion providers would save the second compilation. In a different edit, `AMOUNT` changes to add one to the old base. The consumer and macro sources remain identical. The archived consumer that passes the narrow check returns 41. A fresh compilation returns 42.

This example establishes two facts. The conservative graph can cause unnecessary work. The proposed narrower rule permits an incorrect result. The current implementation keeps the transitive inputs. A future selective design would have to account for the definitions reached by executing the macro, including indirect function lookup, reader operations and other observations. The experiment is preserved in `scripts/22-edges.mjs` with the trace in `sources/22-edges.txt`.

### Effects in a live world

An output may be reusable yet absent from the current Lisp world. Conversely, a repeated request in a live world can have no component actions. The ASDF completion state and the key for the installed version decide which definitions are already present.

| Experiment | Compilations | Result of the next two calls |
| --- | --- | --- |
| First build | PACKAGE, OPS, READER | 41, 42 |
| Existing artifacts, new session with the same policy | None for SAMPLE | 41, 42 after loading |
| Image saved after the first two calls | None for SAMPLE | 43, 44 |
| Increment changed to 2 after restore | OPS and READER | 42, 44 |

The last row resets the list because the program is installed again with a new definition. Applying an incremental change while preserving the previous list would require a different application-level definition of update.

## 5. Running actual library systems

The integrated workload boots ASDF and loads two libraries used by the event-reporting sample. Alexandria contributes general sequence and numerical operations. CL-PPCRE compiles a regular expression into a scanner. A Lisp stream implementation in turn depends on Gray Streams, the generic protocol for user-defined stream operations. Flexi Streams uses those operations to translate between octets and characters.

### A result that exercises the whole packet

```lisp
(cl-ppcre:scan "(a+)(b)?" "xxaaab!")
```

The four returned values are `2`, `6`, `#(2 5)` and `#(5 6)`. The match occupies the half-open interval from position 2 to position 6. The final two vectors hold the start and end positions of both captured groups. A second check omits the optional group. The corresponding string capture is `NIL`. A third check reuses a single scanner across three inputs. Together they test match selection, the shape of returned data, absence and closure reuse.

Alexandria's own test operation runs two passes. Inventorying the printed case names revealed the same 250 distinct names in each of 16 CTK passes across the two machines, backends and check settings. That gives 4,000 observations of 250 different cases. SBCL includes an additional implementation-conditional case.

CL-PPCRE's upstream operation runs several groups. The Perl input contains 1,629 forms. Five cases are skipped by the upstream test program itself. A second input file supplies 80 simple cases. A complete pass therefore checks 1,704 file cases. The files are read through the actual stream stack. The port edits the CTK implementation branches of the lower stream provider in a private source copy.

A third group generates character predicates at five probabilities and compares six implementations across the representable characters. CTK has 1,114,112 code positions in this range. The surrogate interval accounts for 2,048 excluded positions. Following the full upstream loops implies

```text
(1,114,112 − 2,048) × 5 × 6 = 33,361,920 comparisons
```

The harness requires completion of the optimized character group, the success summary and the ASDF completion event. The computed count describes the workload implied by those loops. Incrementing a host counter on every individual comparison would produce a substantially different measurement.

The direct operation completed for the VM and native execution on both x86-64 and AArch64, with the toolkit checking option off and on. In each operation ASDF compiled and loaded 43 source components. Native x86-64 recorded 1,128,655,594 and 1,131,008,376 generated invocations in the two modes. AArch64 recorded 1,128,187,339 and 1,131,792,505. These intervals include the build and the probes. An invocation is one entry into generated computation. One Lisp call can cause many such entries.

### A failure during a second build

An earlier test had explicitly loaded the test system before requesting the complete test operation. The new feature settings affected the next validity calculation. The second operation compiled the components again. The x86-64 process reached the Perl group and exhausted the JavaScript heap. AArch64 ran out of memory during the second load.

A smaller experiment held a generated executable after releasing the compilation graph. Weak references still found two copies of its Mid program. The issue occurred in the host code that constructed the callable executable. Methods created in a scope that also owns the compiler's data can retain substantially more state than is visible in a public result.

The correction in `packages/run/src/native/window-image.ts` constructs the public object in a separate function. The function receives the native owner and the code size it needs. The caller keeps the temporary compiler values.

```text
compile task                       published object
  original Mid graph                 byte count
  temporary lowered program          invoke through native owner
  code allocation ─────────────────► release through native owner
```

The diagnostic weak references cleared on both machines. We then repeated three loads without requesting host garbage collection between them. The sequence of compiled file counts was 43, 43 and 0. The scanner returned the expected match and captures after each load. After an explicit collection at the end, the x86-64 worker had about 235 MiB of used host heap and 15,924,792 live executable bytes. The AArch64 worker had about 233 MiB and 45,629,080 live executable bytes. Peak resident sizes remained substantial at 1,742,920 and 1,911,120 KiB respectively.

There are two distinct positive results at this revision. The repeated-load study exercises all three installations and scans. The separate direct test operation executes the complete upstream tests on both machines. Repeating the full operation after the extra eager load is a separate experiment in CTK-CL-023. A successful test of each component in isolation cannot establish that their combined peak memory fits.

## 6. Crossing a foreign interface

SQLite provides a useful second integration case because control can return to Lisp while an operation is active in C. The application registers the trusted module, loads its Lisp definitions, then runs an ASDF component that opens a private database and receives query rows through a callback.

```lisp
(ctk-sqlite:with-database (db)
  (ctk-sqlite:exec
    db "select 42 as answer"
    (lambda (fields names)
      (print (list names fields))
      nil)))
```

The callback receives a vector of nullable text fields and a vector of column names. A true return stops the current batch. The wrapper reports `:COMPLETE` or `:STOPPED`. The macro establishes an `UNWIND-PROTECT` around the body and stores the original resource separately. Rebinding the user's variable does not change which resource must be closed.

```text
Lisp caller  →  registered host call  →  SQLite
   ▲                                      │
   │                                      ▼
   └── apply selected exit  ←  C returns  ←  Lisp row callback
```

There are several simultaneous lifetimes. The connection belongs to its enclosing scope. The callback must remain reachable during the foreign operation. A Lisp nonlocal exit may have to wait for the intervening C operation to return. Its saved values need protection even when a collection occurs during that interval. `src/world/host-call.ts`, `src/node-foreign.ts` and `src/foreign/` define the relevant protocol.

An activity counter can establish that no call remains in progress. It cannot establish that the callback is collectible. We introduced a negative control by deliberately omitting a detach operation in a separate experiment. The activity counters returned to zero, but five objects were still reachable. The normal implementation released the observed objects after a completed call, an early stop, `THROW`, a function return and an error. A separate control deliberately kept strong references so the probe could detect retention.

The saved application closes the connection and releases outstanding callback registrations before image export. The new process supplies the registered native module during restoration. It opens its own database when the restored entry runs. The restored ordinary Lisp state is observable independently of that new connection.

## 7. Measuring the compiler and the resulting program

Two measurements address different engineering decisions. One follows the startup and repeated use of a system. The other measures a program that repeatedly crosses the foreign interface. The experiments ran through the timing scheduler on uu. They describe these workloads and runtime versions. They do not rank implementations for arbitrary Lisp programs.

### System build, restoration and steady execution

The first measurement rotated four configurations through all four positions in execution order. Each position used fresh process roles for the cold build, reuse with an existing cache and restoration. The 48 processes produced 920 records. The report verifies action histories, program versions, counter results and the sum of every timed batch before calculating medians. The CTK host was Node 24.18.0. The independent reference was SBCL 2.1.11.debian with ASDF 3.3.7.3.

The selected policy leaves the system manager on the VM and directs native compilation at the application and its driver. The eager policy requests native compilation much earlier. Both policies use the same application.

| Median | CTK VM | CTK eager native | CTK selected native | SBCL |
| --- | ---: | ---: | ---: | ---: |
| Cold process to first answer, s | 29.040 | 149.992 | 28.904 | 1.586 |
| Bootstrap of manager and driver, s | 27.423 | 147.430 | 26.961 | 1.487 |
| First application build and load, ms | 671.53 | 1,425.62 | 1,030.92 | 87.53 |
| Component compilation CPU, ms | 96.21 | 246.23 | 165.21 | 5.13 |
| Component loading CPU, ms | 56.07 | 208.85 | 160.93 | 0.72 |
| Repeat with no component actions, ms | 427.10 | 665.07 | 367.48 | 2.06 |
| Provider edit to rebuilt system, ms | 409.89 | 1,025.72 | 685.23 | 5.41 |
| Start with image to first answer, ms | 2,201.82 | 67,420.28 | 3,215.71 | 5.92 |
| Steady restored increment, ns | 39,310 | 52,428 | 58,321 | 7.645 |
| Peak resident memory on restore, KiB | 310,622 | 1,444,350 | 326,518 | 31,488 |

The compiler CPU columns are intervals inside the longer system operation. A median of the sums need not equal a sum of medians. A warm request with no component actions still invokes system planning and validation. The measurement therefore distinguishes three sources of delay that would otherwise be grouped under loading.

On eager restoration the runtime linked 1,054 program pools and retained 16,426,576 executable bytes. The selected policy linked 11 of the same 1,054 installed pools and retained 160,880 executable bytes. This is a useful explanation of the different startup costs. The files containing the compiled application occupied 4,901 bytes in all three CTK configurations. The program delivered to the receiver did not need to grow to support the two native configurations.

For the steady increment, the worker runs a loop with an indirect `FUNCALL`, the mutable counter and an independent checksum. The driver amortizes one request and reply over a calibrated batch. The VM executes about 68 bytecode instructions per increment. Both native policies make approximately eleven machine entries per increment. On this small stateful program the VM was the fastest CTK configuration, and all three were considerably slower than SBCL.

A different question would be whether the native backend can produce efficient instructions for an entire arithmetic computation that needs no intervening runtime services. A result about the stateful counter cannot answer that question. The experiments in [[CTK-CL-RET6]] and CTK-CL-022 separately examine activation policy and the size of a region that can run independently.

### Foreign calls

The second rotation ran nine fresh processes and recorded 228 packets. Each worker used the SQLite 3.54.1 amalgamation with the same connection policy. The setup includes a fresh C build, which contributed substantially to the first phase. The short operation opens, queries and closes a database. The transaction includes a commit, an intentionally interrupted batch and a rollback.

| Median | CTK VM | CTK native | SBCL |
| --- | ---: | ---: | ---: |
| C build, startup and binding, s | 28.61 | 28.24 | 27.53 |
| Lisp load, ms | 102.52 | 1,559.36 | 10.15 |
| Short operation, µs | 225.39 | 324.24 | 30.85 |
| Transaction with 258 callbacks, ms | 41.97 | 65.53 | 6.03 |

The native configuration makes about 8,237 generated invocations in a transaction. Only 258 are specified callback visits in the workload. A profile aimed at the other runtime transitions is therefore worth investigating. Dividing the total time by the callback count would incorrectly attribute transaction processing, control transfers and SQL execution to the callback itself.

## 8. Deployment scope and reproduction

The CL-017 work is a controlled integration of the pinned Lisp systems, application file formats, synchronous host services and the two native processor families. The host selects trusted source and cache directories and installs the named modules. The Linux file provider operates from an open directory and uses the local filesystem facilities described in `apps/common-lisp/src/node-files.ts`. Its assumptions include control over the mount layout and the relevant paths. Open foreign resources and live file descriptors cannot simply be reopened by deserializing Lisp object data. Cross-thread callbacks and migration between incompatible images remain outside this deployment.

The source records are in the `compiler-toolkit` repository at the integration revision `835cf24`. Begin in

```text
ttmp/2026/12/15/CTK-CL-017--common-lisp-system-loading-and-platform-integration/
```

The following paths are relative to that directory.

| Question | Source and record |
| --- | --- |
| How does the builder choose reuse? | `reference/01-how-ctk-runs-asdf-and-validates-a-lisp-build.md` and `scripts/22-edges.mjs` |
| How do the two different histories of TEST-OP compare? | `scripts/25-test-op-evidence.sh` and `sources/25-test-op-counts.txt` |
| Was native code retained after reloading? | `scripts/49-window.mjs`, `scripts/49-reload.mjs` and `sources/49-reload-*.txt` |
| Is a callback collectible? | `scripts/39j-release.mjs` and `sources/39j-verified-objects.txt` |
| Can the system reopen its database after restoration? | `scripts/48-query.mjs` and `sources/48-results.txt` |
| How were the timings reduced? | `scripts/47-summary.py`, `sources/47-summary.txt`, `sources/39i-method.md` and `sources/39i-results.md` |

The checkpoint in request `r8535` ran 2,719 items. Common Lisp executed 767 tests per checking mode on each host. The shared Run package executed 25 per mode. A separate historical replay, `r9302`, ran all 155 inherited items. We excluded an earlier passing replay because an audit traced 23 reused results to different declared inputs. [[CTK-CL-RET7]] describes the client correction that makes that distinction observable.

The key design consequence is that each retained object needs an explicit interpretation at the next operation. A compilation record is evidence about a product. Installation is an effect in one world. An image is a representation of the live state of that world. Generated code and host handles have lifetimes chosen by their current owners. Keeping those decisions separate made it possible to test source edits, process changes, native compilation and database callbacks using the same application.
