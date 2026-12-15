---
title: Bootstrapping a Common Lisp Library with Relocatable Compiler Stages
aliases: [CTK-CL-014D]
tags: [article, project, compiler-toolkit, common-lisp, compilation, lisp, language-design, conformance]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Bootstrapping a Common Lisp Library with Relocatable Compiler Stages

A library written in Common Lisp gives the compiler a second client. The first client presents a program and asks for its values. The second presents a sequence of definitions, some of which must already exist when the next form is compiled. It then asks to use the resulting program in a different session. The distinction matters even for a short definition such as LAST. Its name must refer to the destination package's public symbol, its private helper must be callable there, and the code must survive destruction of the session that compiled it.

The Common Lisp application in `compiler-toolkit` now prepares three Lisp modules and links them into each public session. Seventeen functions in the standard package have Lisp implementations in those modules. The same change added iteration planning, structure layouts, load-time initializers, compiler operations and additional standard macros. These features exposed three separate costs in the application. Resolution and lowering were repeated when a file was loaded, collection could occur immediately after constructing a session, and elementary control flow in an expanded loop executed on every iteration.

This chapter develops the implementations in the order needed to understand those costs. The experimental results refer to the branch through `995fe07`. The preceding study, [[CTK-CL-014C]], established the stream and formatting operations used by the program examples and the independent comparisons. The evidence in this chapter concerns the live compiler and its bytecode machine. It makes no claim about the performance of native code.

## What a library definition installs

A world owns the Lisp objects of a running program. A word designates an immediate value or an object in its managed heap. The package system assigns a distinct symbol to a name with a particular home package. The binding of a function belongs to that symbol's function cell. This arrangement means that calling a function by name can observe a subsequent definition. It also allows two worlds with the same package names to have different definitions.

Consider these two forms from separate source files. The second file contains other functions, omitted for clarity.

```lisp
(defpackage #:ctk.library (:use #:common-lisp))

(in-package #:ctk.library)
(defun last (list &optional (n 1))
  (values (split-tail list n)))
```

The package uses COMMON-LISP. LAST is inherited, so the reader finds the existing external symbol. SPLIT-TAIL is private to CTK.LIBRARY. A caller in the initial user package can invoke LAST without importing any support functions. Inside the definition the call to VALUES selects the primary result of SPLIT-TAIL. The helper has a second result which is useful to NBUTLAST. Returning both values accidentally would be observable through MULTIPLE-VALUE-LIST even though a simple call in an argument position would look correct.

Three artifacts describe the installation.

1. `apps/common-lisp/lib/manifest.json` lists the modules in order. The package module has no prerequisites. Both the list and tree modules require the package. Each module declares the public definitions it is responsible for.
2. `scripts/embed-library.ts` in the application reads those sources and creates `src/world/library-sources.ts`. The embedded inputs allow construction without an asynchronous filesystem operation or a particular working directory. A test regenerates the representation and compares it with the checked-in source.
3. `src/world/library.ts` compiles each module in the preparation session, loads it, checks the promised function or macro cells and retains the compiled file. Runtime calls can refer to later definitions. A macro needed to expand the next module must already be installed.

The order is explicit because it is part of the program. In particular, a macro might expand into syntax in the package established by its predecessor. Importing every name before compilation would erase this ordering property. The preparation procedure checks for missing prerequisites and duplicate names. The checks on cells are necessary but incomplete. A cell that already had a definition could satisfy a presence check even if a source file omitted its intended definition. The tests also execute the installed functions, inspect the callable objects and exercise independent redefinition.

```mermaid
flowchart TD
    Sources["Package, lists and trees"] --> Prep["KernelSession for preparation"]
    Prep --> Compiler["Compile and load in source order"]
    Compiler --> Files["Private compiled files"]
    Files --> A["Link into world A"]
    Files --> B["Link into world B"]
    A --> A1["Function cells and objects in A"]
    B --> B1["Function cells and objects in B"]
```

`KernelSession` supplies the language operations needed to compile the library. It is an internal class. `Session` adds the installation of the prepared files. This separation determines where recursion ends during initial construction. Preparing the first module by creating a public session would ask that session to prepare the first module again. Preparation finishes by closing the compiler session. Its objects should then be unnecessary.

## A compiled file has two kinds of identity

A source expression can contain a graph of literal objects. A quoted vector, for example, can contain two references to one cons. A later top-level expression may contain the same cons. Copying each edge into a distinct literal would change EQ. A self-reference would make a recursive copier fail to terminate. The simplest solution is to assign a number to an object before inspecting its outgoing references.

There is also identity in a compiled program. A global SETQ target, a function name, a keyword in a lambda list and a constant instruction can all refer to the same symbol. The resolver produces a representation called Core, in which lexical references identify bindings and the context of each expression specifies how its values are consumed. The bytecode compiler emits an instruction stream. The two representations have to agree about those symbol references after relocation.

The implementation in `src/world/unit.ts` uses a file-wide expression of identity. Within the two supported stages, a bigint leaf represents a word. Ordinary numbers describe such quantities as instruction indices. During capture, the compiler replaces each word with the bigint representation of its literal slot. During loading, it replaces each encoded slot with the corresponding target word. The rule depends on the known representation of these two stages. A future stage containing a bigint machine immediate would require a different field description.

```text
capture graph for one unit
    obtain Core and bytecode in the compiler world
    for each word in both stages
        if the word has no slot
            assign one and put its object on the pending list
        replace this occurrence with its slot
    for each pending object, including newly discovered objects
        describe its contents using the same slot assignment
    append the two stage templates to the file
```

The point at which bytecode is obtained matters. Lowering can introduce NIL where the source did not name it. If lowering took place after Core words had been replaced by slots, the bytecode would contain both a live word and slot numbers, all encoded with the same host type. Resolving both stages before conversion gives the mapping a single domain.

A linked unit receives fresh copies of both stages. The linker builds a toolkit graph with `fromCore(core).set('bytecode', bytecode)`. A client can inspect Core or obtain bytecode without repeating the lowering. A client that changes the supplied Core must also invalidate the supplied bytecode to request recomputation. The original templates remain private. In particular, a visitor that changes its own copy of the instructions cannot change what the next session loads.

The file loader operates incrementally. A definition unit may create a package that a later literal needs. Loading the entire literal table before executing any code would try to look up that package too early. The map from slot to target word is shared across visits. Whenever the loader encounters a compound literal, it allocates a shell, records the shell in the map and queues its fields. It fills the fields before calling the visitor. The map is registered as a source of heap roots throughout this process, including the allocations made by the visitor.

```typescript
const file = session.compile(source, 'module.lisp')
const summary = file.describe()
const values = destination.load(file)
```

The lower-level operation is `file.instantiate(destination.world, visit)`. The visitor receives a form graph. For a unit which initializes a later literal it also has to supply the packet of returned values. The public load path supplies the visitor through the ordinary machine. This implementation uses trusted in-process stages. A byte stream from an external producer has different validation requirements, to be addressed in [[CTK-CL-017]].

## A result produced at load time

LOAD-TIME-VALUE makes the distinction between code and a particular execution visible to the program. Consider an ordinary mutable list created inside a function definition.

```lisp
(defun counter-cell ()
  (load-time-value (list 0)))

(defun increment-counter ()
  (incf (car (counter-cell))))
```

If the initializer ran on every call, successive increments would both return one. If it ran only while compiling the source file and the compiler transferred a live pointer, the list would belong to the wrong heap. The relevant event for the file is a load. The initializer creates one list for that occurrence, and later calls in that loaded definition obtain the same list. The [specification of LOAD-TIME-VALUE](https://www.lispworks.com/documentation/HyperSpec/Body/s_ld_tim.htm) also separates the initializer's lexical environment from that of its consumer.

The implementation gives an initializer an ordinary compiled unit and a destination. During resolution, the session compiles the initializer under a new lexical environment. A fresh symbol serves as a private key during the compilation of the consumer. The builder reserves the destination after capturing the initializer. A subsequent use of the key encodes the destination slot. Loading the initializer stores its primary result in that slot. A packet of zero values supplies NIL. A closure produced by an initializer is a value created in the destination. It has no need for a saved representation of a live closure in the source file.

```mermaid
sequenceDiagram
    participant R as Resolver
    participant F as File builder
    participant L as Loader
    participant M as Machine
    R->>F: Append initializer with destination k
    R->>F: Append consumer referring to k
    F->>L: Compiled file
    L->>M: Run linked initializer
    M-->>L: Return values
    L->>L: Root primary value in k
    L->>M: Run consumer linked with that value
```

A form that runs at both compilation and load time requires one more distinction. The compiler must be able to use its own live result immediately. `KernelSession.process` keeps a map from private key to current value for this purpose. It links a copy for immediate execution and retains the file's destination for the later execution. The two executions can create genuinely different objects. The reader's ability to evaluate text with `#.` is a separate capability. The session enables read-time evaluation only when requested for trusted input.

## List and tree algorithms in the hosted language

Two algorithms illustrate what the library can now express. The first operates on the successive CDRs of a list. The second uses both CAR and CDR, so its traversal needs a representation of suspended work.

### Finding the final cells

SPLIT-TAIL takes a list and a nonnegative integer N. It advances a leading cursor by at most N conses. It then moves that cursor and a trailing cursor together until the leader reaches the terminating atom. When the list contains at least N conses, the trailing cursor then points at the suffix with N conses. Otherwise it still points at the original list. Its predecessor is also available. In pseudocode the operation is as follows.

```text
lead = tail = list
previous = NIL
while lead is a cons and n is positive
    lead = cdr(lead)
    n = n - 1
while lead is a cons
    lead = cdr(lead)
    previous, tail = tail, cdr(tail)
return values(tail, previous)
```

For the list `(A B C D)` and N equal to two, LAST returns the cons whose CAR is C. NBUTLAST can set the CDR of its predecessor to NIL. BUTLAST can copy the prefix ending just before that same suffix. No pass computes the length, and even a bignum count costs at most one initial advance per cons. The number of live cursors is independent of the length of the input. For N equal to zero the final atom matters. The implementation treats this case separately where copying or mutation would otherwise alter a dotted ending.

LDIFF and TAILP share a scan which compares each possible tail with the requested object. The copying variant accumulates a private prefix in reverse order. When the requested tail is absent it reinstates the original terminating atom during reversal. A comparison of printed element values alone would miss a substitution of an equal but distinct tail.

### A traversal that survives large depth

SUBST visits a node before deciding whether to descend into it. On a successful match the entire subtree is replaced. A recursive implementation that traverses both children before asking the predicate would run user code at additional nodes. The key and test can have side effects, making this order observable.

There are two independent result questions. Did the test succeed, and what is the replacement? A replacement of NIL is valid. `lib/trees.lisp` therefore uses an association as the result of a successful match. A missing entry represents a miss. The CDR of a present entry is its replacement, including NIL. SUBLIS can use the selected association directly. The predicate-based variants can share a single association holding the requested value.

The implementation stores unfinished parents on a Lisp list. During a CAR visit the top of the stack is the parent cons. After obtaining the left result it saves the result and a NIL marker above that parent and visits the CDR. A parent is always a cons, so the marker is unambiguous. On return, the traversal examines the saved left result and the newly returned right result. It can retain an unchanged parent, modify the parent for a destructive operation or construct a new parent. Pending nodes remain ordinary traced Lisp references.

A probe of a directly recursive traversal first failed at depth 65,536 in a doubling experiment. That number identifies the failing input in the experiment. It is not a bound on recursion in other hosts. The revised substitution and tree comparison both completed on the same skewed tree. This outcome provides a reason for the explicit stack independent of any speed comparison. The library's separate predicate and key arguments also exercise calls from compiled Lisp to other live functions under collection.

## Iteration as a small compiler

The effect of a step is apparent in a swap. These two loops differ in the visibility of an assignment made during the step.

```lisp
(do ((a 1 b) (b 2 a) (n 1 (1- n)))
    ((zerop n) (values a b)))

(do* ((a 1 b) (b 2 a) (n 1 (1- n)))
     ((zerop n) (values a b)))
```

The first loop uses the previous values of both A and B. It returns 2 and 1. The second assigns A before evaluating the expression for B and returns 2 and 2. The macro implementation emits LET and PSETQ for the parallel case, LET* and SETQ for the sequential case. A nested TAGBODY contains the user's tags. The expansion can use its own control labels without making the user body responsible for the end test.

Extended LOOP has more independent decisions. A group of drivers can establish bindings together. A later group can see earlier names. An accumulation clause can introduce a named target and a termination clause can select normal finalization. Parsing these clauses directly into a growing list of executable forms would make the source ranges, scope boundaries and chosen iteration order difficult to inspect independently.

```mermaid
flowchart LR
    S["syntax"] --> C["clauses"]
    C --> P["plan"]
    P --> E["expansion"]
    E --> R["Ordinary resolver"]
    R --> B["Core and bytecode"]
```

The application declares this graph with `tk.graph` in `src/world/loop.ts`. The `clauses` stage records half-open operand ranges. The `plan` stage describes binding groups, drivers, body, accumulation targets and final forms. The `expansion` stage produces a Lisp word under the current syntax scope. Each stage has documentation available through the toolkit. Planning is an application of the ordinary graph interface. Its internal values contain live symbols from one world, so retaining the graph beyond the invocation would also require an explicit lifetime for those references.

A useful optimization follows from the schedule. In a single arithmetic driver the step can be placed after the body, immediately before the jump back to the loop head. The initial entry skips the step without testing a flag. Moving every driver's step to that position would be incorrect. An earlier driver's termination test might have stopped the loop before a later driver's update, and the later update can have effects. The `advance` function in `loop-lower.ts` permits the move only when there is no preceding test or previously scheduled update on that edge.

The measurement compared a hand-written DO with this extended LOOP.

```lisp
(loop for i below n sum i into total
      when (oddp i) collect i into items
      finally (return (values total items)))
```

A returned cons occupies three arena words. After defining the function, the destination used in the experiment had capacity for 4,096 words. To ensure that the newly returned pairs alone exceeded that capacity, the experiment chose the smallest even N satisfying this condition, twice the quantity `floor(4096 / 3) + 1`. At N equal to 2,732 each version had to return 3,730,546 and a list of 1,366 odd integers in order. An earlier attempt used the compiler session's capacity, which was different from that of the target. It failed to force the intended collection.

| Program | Conses in expansion | Instructions in function | Executed instructions | Calls | Allocations |
| --- | ---: | ---: | ---: | ---: | ---: |
| DO | 61 | 79 | 125,701 | 12,298 | 1,368 |
| LOOP before moving the step | 121 | 97 | 129,806 | 13,662 | 1,368 |
| LOOP with the revised schedule | 110 | 88 | 116,140 | 13,662 | 1,368 |

The scheduling change eliminates 13,666 instruction executions. The optimized LOOP still makes 1,364 more calls than DO. Equal allocations, different call counts and different instruction counts are three separate findings. A reduction in instruction count alone gives no elapsed-time result. This is a useful example of a pass that is most easily expressed at a high level, while the identities and ordering of the drivers are explicit.

## Structures from definition to loaded literal

Consider a structure with an immutable field and a child that adds a color.

```lisp
(defstruct point (x 0 :type integer) (y 1 :read-only t))
(defstruct (colored-point (:include point)) color)
(point-x (make-colored-point :x 7 :color :blue))
```

A parent accessor must work on the child. A read-only slot must retain that property in the applicable layout. A shallow copy must preserve the actual instance's fields. In an ordinary structure, the first two record fields describe the nominal type name and the class identity. User fields follow in the inherited layout order. The identity check prevents another record with similar fields from satisfying that representation accidentally. A definition with a specified sequence representation instead uses the selected list or vector operations and their element restrictions.

The implementation divides the work between `structure-macros.ts` and `structures.ts`. The macro interprets slot options, constructors and include clauses and emits code for creation and access. A by-order-of-arguments constructor must evaluate initializers in the scope of the arguments that precede them. The runtime resolves the descriptor and checks access to the actual layout. The reader and the printer share this description when handling `#S` literals. [DEFSTRUCT](https://www.lispworks.com/documentation/HyperSpec/Body/m_defstr.htm) specifies the source operations and the compile-time information needed by later forms.

A file can contain a structure literal whose fields refer to the structure itself. The file builder records the name, the names of its ancestors, the declaring owner and type of each slot, the read-only property and the references for the values. The loader resolves the target descriptor after the definition has run, checks its shape and reserves the shell with the target's class identity. The pending field writes begin after the two metadata fields. A slot type can itself be a compound form, so comparison of such a type waits until the pending references have been filled.

Replaying an ordinary constructor would run its defaults again. It would also leave no object to which the loader could resolve a self-reference while computing arguments. The shell algorithm preserves both the evaluation history and the graph shape. This distinction will reappear for custom object construction and initialization in [[CTK-CL-015]].

## Separating preparation, linking and the first useful call

Session startup has observable costs outside the compiler. A library containing many live definitions can leave little space in an initially small heap. A collector which compacts the live objects and then allocates the next object may collect again almost immediately. A timing of the constructor alone will miss the resulting cost of the first expression.

The experiment in `scripts/06-startup.mjs` constructs a heap, a world and a session for every observation. It records the heap statistics at the end of startup. For the two implementations of the full library, the first expression is the same.

```lisp
(values (last '(one two three) 2)
        (subst 'a 'x '(x (x . b)))
        (ldiff '(1 2 3) nil))
```

The three printed results must be `(TWO THREE)`, `(A (A . B))` and `(1 2 3)`. Inspection runs perform a separate collection to measure the retained word count. A kernel-only observation evaluates `(+ 1 2)` and measures the lower-level constructor without the library. The kernel observation does different work, so it cannot establish the speedup of the library.

An early attempt to simplify copying still left the linked session with a median first-call time of 13.396 ms. The observed capacity was 2,048 arena words with 1,940 retained after collection. The allocator in `heap.ts` now compares the free space after an allocation-triggered collection with the amount it just traced. If the remaining space is smaller than the live set and the caller's budget permits it, the allocator grows the arena. The intent is to permit at least as much allocation between collections as the amount traced in the last one. Growth remains subject to the maximum heap size.

The next measurement on that workload used 4,096 words of capacity. The median startup time rose from 15.531 to 21.526 ms, while the median first call fell to 1.409 ms. The median measured from construction through that call fell from 28.928 to 22.658 ms. This is a space tradeoff. A caller with many live worlds has a reason to care about the extra reserve. These early runs and the later graph experiment represent different development revisions.

The next experiment kept the distinction between preparing source and linking a file. Saving only Core required repeated bytecode construction and produced a median warm startup time of 21.876 ms. The final graph experiment on uu measured the following observations with both stages available. The timed phase used two forward and reverse pairs after a warm-up, following the measurement convention of the preceding library tickets.

| Measurement | Compile each session from source | Link the prepared stages |
| --- | ---: | ---: |
| Warm construction, median | 32.568 ms | 9.402 ms |
| Warm construction, observed range | 18.105–45.514 ms | 6.721–22.985 ms |
| Construction through first result, median | 34.527 ms | 17.064 ms |
| Allocations during startup | 2,745 | 849 |
| Arena capacity at startup | 8,192 words | 4,096 words |
| Retained after explicit collection | 1,964 words | 1,964 words |

The first public session in the process took 125.090 ms to construct and 133.702 ms through the first result. This observation includes the initial preparation and differs from a warmed process in other ways, including host compilation. A long-running service can reuse the prepared code across later sessions. A process that exits immediately after its first call incurs the preparation cost once. The four warm observations per variant have substantial variation, and the host memory for retained templates lies outside the Lisp heap counters. The reported medians characterize this experiment. They do not predict the distribution in another application. In particular the median of the measured totals is generally different from the sum of the component medians.

## Counting the results of a language implementation

The question “how much Common Lisp works?” has at least three meanings. A package may have the expected names, the corresponding operations may be callable in the intended roles, and particular programs using those operations may produce the required values. The difference is measurable. The baseline inventory already contained 978 public names. The program comparing those names with SBCL found the following binding counts.

| Role | Before | After | Reference roles |
| --- | ---: | ---: | ---: |
| Function | 554 | 580 | 636 |
| Macro | 60 | 76 | 91 |
| Constant | 56 | 61 | 62 |
| Special operator | 25 | 25 | 25 |

A single name can appear in more than one row. The absence of a global macro binding also requires interpretation when the operation is defined locally inside another macro. LOOP-FINISH is one example. The inventory is useful for locating missing protocols. It is unsuitable for adding points to the conformance results.

The behavioral evidence uses a fixed set of 21,829 registered test names. For the standard library campaign, the source selector records a decision for each reviewed body and identifies the fixtures it requires. The campaign compares the original expectation, an independent implementation and the toolkit machine where the observations can be paired. Tests generated by structure definitions have separate provenance. Repeated names retain their prior history and count only once in the union.

- Earlier work supplied 8,812 distinct paired registrations.
- Of 6,227 original bodies reviewed in this campaign, 6,165 produced eligible pairs. There were 2,164 repeats, giving 4,001 additional registrations.
- The generated structure campaign supplied a further 1,186 distinct registrations. A set intersection check excludes overlap with either earlier group.
- The resulting count is **13,999 of 21,829**, leaving **7,830** outside the paired set.

The 62 original bodies outside the intersection deserve separate examination. Fifty-four matched their archived expectations without satisfying the full pairing rule. LOOP.1.40 through LOOP.1.43 and FORMAT.F.5, FORMAT.F.8 and FORMAT.E.6 agreed with the observed reference results but differed from the recorded expectations. In PRINT-STRUCTURE.1 the unescaped name read back in a different package caused an assertion on both systems. None of these eight observations disappears from the result table. A failure shared by two implementations is still information about the test, the setup and their interpretation.

Across the historical union, iteration now contributes 831 paired names out of 841 and structures contribute 1,299 out of 1,394. The large remaining groups include 1,825 printer registrations and 805 object registrations. Their absence from the paired set does not by itself establish a language defect. Some require additional harness definitions, a controlled environment or an independent observation of behavior. Each cause needs an explicit disposition before release qualification.

## Reproducing the investigation

The ticket directory is `ttmp/2026/12/15/CTK-CL-014D--common-lisp-standard-library-and-bootstrap` in `compiler-toolkit`. A reader can follow the results from the code outward.

| Investigation | Code or script | Recorded output |
| --- | --- | --- |
| Definition cells | `scripts/01-roles.mjs` and `01-roles.lisp` | `sources/01-before.tsv` and `01-after.tsv` |
| Program construction and linking | `src/world/session.ts` and `unit.ts` in the application | `test/library.test.ts` and `test/unit.test.ts` |
| Scheduling of iteration | `scripts/10-work.mjs` | `sources/10-capacity.txt` and `10-backedge.txt` |
| Literal and generated structures | `scripts/20-structures.mjs` and `21-generated.mjs` | `sources/20-actual.json` and `21-results.tsv` |
| Skewed trees and places | `scripts/30-library.mjs` and `32-places.mjs` | `sources/30-corpus-log.txt` |
| Source selection and evaluation | `scripts/40-language.mjs`, `41-select.mjs` and `40-ansi-standard.mjs` | `sources/40-results.tsv` |
| Distinct reviewed identities | `scripts/42-evidence.py` | `sources/40-coverage.tsv` |
| Time and storage | `scripts/06-startup.mjs` and `07-report.py` | `sources/cl-library-graph.csv` and the individual observations in JSONL |

The two-host checkpoint r7240 passed all 283 scheduled items, including 562 Common Lisp tests in each check mode on x86-64 and AArch64. Gate reported five skips in its own tool suite. The historical replay r7247 passed all 53 items on their declared hosts. The client lost its connection during that replay. Fetching the verdict with `gate wait r7247` recovered the completed request from the scheduler. The report in `sources/d14-all-wait.txt` identifies the same request and tree.

For a fresh run on this revision, invoke `bash ttmp/2026/12/15/CTK-CL-014D--common-lisp-standard-library-and-bootstrap/scripts/05-replay.sh` from the repository root with the configured hosts. The script supplies the ticket configurations for the request. The timing measurements use the separate uu timing queue. The execution logs identify which comparisons used SBCL. The application tests ran on both processor architectures. The reference comparisons ran on the x86-64 host.

## Consequences for generic dispatch

A global function call, a structure access and an initialized literal already depend on identity across time. A generic call adds a choice among methods determined by the arguments and the current class graph. The function cell must continue to identify a callable object. The applicable methods must remain alive during their execution. A method added during one call must be visible to a later selection, and a cached decision must account for the changes that could alter it.

The practical starting point for the next chapter is the existing type and structure machinery. CLASS-OF, TYPEP, method ordering and class replacement must agree on which class an object belongs to. The unit loader must continue to resolve definitions in the receiving world. The evidence for the resulting design should include a call already in progress during redefinition, a collection during a method, an old instance used after a new layout has been installed and the measured cost of searching for methods with and without reuse.
