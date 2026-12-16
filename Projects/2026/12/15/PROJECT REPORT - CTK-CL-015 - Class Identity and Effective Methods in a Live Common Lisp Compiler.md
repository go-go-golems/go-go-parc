---
title: Class Identity and Effective Methods in a Live Common Lisp Compiler
aliases: [CTK-CL-015]
tags: [article, project, compiler-toolkit, common-lisp, object-systems, compilation, garbage-collection, performance]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Class Identity and Effective Methods in a Live Common Lisp Compiler

A call to a Common Lisp generic function can have two different results on successive evaluations of the same source with the same arguments. Someone can define a more specific method between calls. A class can acquire another superclass. A method combination can acquire a different definition. An implementation that remembers the answer to an earlier method search must identify exactly which of these changes could invalidate it. The executing call also needs an independent account of what to do when one of its methods calls the next method.

This chapter examines the implementation in CTK-CL-015 of `compiler-toolkit`. It covers standard classes, the generic function protocol, methods defined in Lisp, custom method combinations, object reconstruction and the measurements used to choose a dispatch policy. It assumes familiarity with functions and lexical scope. The earlier chapter [[PROJECT REPORT - CTK-CL-014D - Bootstrapping a Common Lisp Library with Relocatable Compiler Stages|Bootstrapping a Common Lisp Library with Relocatable Compiler Stages]] describes the library and the file compiler used here.

## A call with two results

The following program is a useful starting point because its two calls vary only the second argument. The first class declares a local amount and a shared unit. A subclass adds a local offset. Both methods for numerical scales return two values. A third method handles a particular symbol.

```lisp
(defclass reading ()
  ((amount :initarg :amount :accessor amount)
   (unit :initform :ms :allocation :class :reader unit)))
(defclass corrected (reading)
  ((offset :initform 1 :accessor offset)))

(defgeneric measure (sample scale))
(defmethod measure ((sample reading) (scale number))
  (values (* (amount sample) scale) (unit sample)))
(defmethod measure ((sample corrected) (scale number))
  (multiple-value-bind (n u) (call-next-method)
    (values (+ n (offset sample)) u)))
(defmethod measure ((sample corrected) (scale (eql :raw)))
  (values (amount sample) :raw))

(defparameter *sample* (make-instance 'corrected :amount 8))
(measure *sample* 3)
(measure *sample* :raw)
```

The first call returns `25` and `:MS`. The second returns `8` and `:RAW`. The first call selects both numerical methods. The corrected method receives the two values `24` and `:MS` from the less specific reading method. It adds one to the first and returns the second unchanged. The specializer `(eql :raw)` restricts a method to arguments that satisfy EQL with the recorded object. A different keyword has the same class but fails that test.

Three identities participate in the example. The symbol MEASURE names a function in the function namespace. The generic function is a callable object with its own methods. Each method has an identity that can be passed to REMOVE-METHOD and a body that can retain a lexical environment. The separation becomes visible if a caller retains the old generic function, or if one of the bodies captures the continuation of a particular invocation.

## The compilation path

The public entry point is `Session`, exported from `apps/common-lisp/src/index.ts`. Each session uses a World, a heap and a Machine. A world owns package bindings, symbols, type information and function cells. A Word is the runtime representation of a Lisp value. For allocated objects a Word identifies a handle. The heap can change the object's physical location during collection without changing the handle stored by callers. Every live owner of a handle must participate in tracing.

When the session reads a definition, syntax retains source positions. The macro implementation expands defining forms in their lexical and compilation environments. Resolution identifies local variables, captured variables and references to global definitions. The Core representation expresses these operations and the required number of results. Lowering selects storage for bindings, emits explicit control operations and produces executable bytecode. Verification checks the program before it runs. A method body can therefore use the same closures, nonlocal exits and condition handlers as an ordinary function.

```text
Lisp text
    |
reader and syntax
    |
expansion and resolution ------> definitions available during compilation
    |
Core with binding and value information
    |
bytecode emission and verification
    |
linked functions in the receiving world
    |
Machine ----> ordinary call or generic selection
                                 |
                         effective method
                                 |
                          returned values
```

This is the path used for the results in this chapter. The separate arithmetic backend accepts a proved numerical fragment and can lower it to the shared Mid representation. None of the thirteen paired program measurements used that backend. The runtime cache described below operates while calling a function. It does not transform the emitted bytecode.

## From a name to an object

The name of a class has an association in the world. `FIND-CLASS` follows that association. The identity of an existing class persists if its name is removed from the table. Existing instances retain the class object, and existing method specializers continue to refer to it. Constructing a new class under the freed name produces a different identity. This gives a direct test of any implementation that accidentally uses a symbol as a class key.

The ordering operation in `apps/common-lisp/src/world/types.ts` computes the class precedence list. Each subclass precedes its superclasses. The direct superclass order contributes local constraints. When several positions are possible the Common Lisp tie-breaking rule resolves the choice. The result determines both the search for declarations that contribute to one slot and the ordering of applicable methods for one argument. Two independent ordering algorithms could disagree about the same object. Both clients use the type service here.

A slot is one named part of an instance. A direct slot definition comes from one class declaration. An effective slot describes what an instance of a particular class sees after inheritance. The implementation in `class-layouts.ts` visits the declarations of each name in precedence order. The most specific declaration determines the allocation. The first applicable initializer supplies the initial form. Initializer keywords accumulate, and each supplied type constraint applies when storing a value. A lexical initial form is a callable value, so evaluating the form later can still refer to the environment of the definition.

```text
for each slot name in the ordered declarations:
    definitions = declarations for that name, most specific first
    location = shared cell of first definition or next local index
    keys = union of declared initialization keywords
    checks = all declared slot types
    init = first defined initializer
    record effective slot(name, location, keys, checks, init)
```

The slot named UNIT in the example belongs to READING. Two instances inheriting that declaration see the same value. A subclass that introduces its own shared declaration has a separate owner. The amount and offset live in the local vector. A private sentinel encodes an unbound local slot. A bound slot containing NIL remains distinguishable from an unbound slot in SLOT-BOUNDP, when copying a record, and during initialization.

A standard instance record contains a private tag, the class identity, a layout owner and the local vector. Including the record header and vector header, this requires six arena words plus the number of local slots. The layout itself has a separately accounted owner. A condition object currently uses a different representation in `condition-classes.ts`. It stores a type and alternating names and values for local slots. At this revision its record needs two words plus twice the number of local slots. These counts exclude class metadata and JavaScript storage. They set up a measurable question for the next runtime review.

## Changing a definition while instances exist

The operation DEFCLASS can revise the definition associated with an existing class. The runtime computes the affected layouts, including descendants. The instance keeps the layout under which its current vector was allocated. Each obsolete layout refers to the next layout. An operation using a stale instance follows this sequence and invokes the update protocol.

Consider an instance with a bound local slot X. Revision two removes X. Revision three introduces X with a new initializer. The instance is unused between revisions one and three. Copying by equal names directly from the first layout to the last would preserve an obsolete value. The intermediate removal discards the old value and can make it available to user code during that step. The reintroduction makes a new slot available for initialization.

```text
instance ----> layout A ----> layout B ----> layout C
                X bound         no X          X added
                  |              |               |
                value 7      discarded 7     initializer
```

`Classes.ensure` in `classes.ts` calculates the added and discarded slot names and the bound values of discarded local slots. Each list is rooted while the next is being constructed. The implementation installs the next representation before calling UPDATE-INSTANCE-FOR-REDEFINED-CLASS. The callback can inspect the instance, perform further allocation and invoke user code. The next iteration reads the object's layout again. The update guard prevents a recursive inspection of the same instance from starting the same transfer again.

CHANGE-CLASS operates on a particular instance. The previous-state argument of UPDATE-INSTANCE-FOR-DIFFERENT-CLASS needs the old view, while the original object must acquire the new class. The implementation creates a rooted record referring to the old local vector, then assigns the new vector and layout to the original object. An existing alias still denotes that object. The previous-state view has the old slots for the duration of the update.

The distinction affects memory use. A class retains its current layout. An untouched instance can retain the chain leading to that layout. In a workload that changed the ancestry of one class 4,864 times, collection retained 9,728 extra arena words before the final slot query. That is exactly two words per owner cell. The first subsequent slot operation took the object through the updates. After collection the measured excess was zero. This experiment establishes where the arena retention occurs. It gives no direct estimate of the space used by the host maps associated with those owners.

## Ordering methods across arguments

The generic function contains its current set of methods and an argument precedence order. A required argument in a method can have a class specializer or an EQL specializer. An unspecialized argument has the general class T. Applicability requires every specializer to accept the corresponding argument. Among the applicable methods, the first argument position at which two methods differ decides the relative order. The generic function determines the sequence of positions to compare.

The implementation computes a vector of ranks for each applicable method. Zero is the class at the head of a precedence list. The index increases as the classes become less specific. A matching EQL specializer uses a rank of minus one, preceding every class rank. Failure to find the class or to match the value removes the method from consideration.

```text
order = generic.argument_precedence_order
classes = precedence lists for the required arguments
candidates = []

for method in generic.methods:
    ranks = []
    for position in order:
        specializer = method.specializers[position]
        if specializer is EQL:
            reject this method unless its object matches the argument
            append -1 to ranks
        otherwise:
            find specializer.class in classes[position]
            reject this method if absent
            append the class index to ranks
    append (method, ranks) to candidates

return candidates sorted lexicographically by ranks
```

For `(measure *sample* 3)` the corrected method has first rank zero. The reading method has first rank one. Both accept NUMBER in position two. The :RAW method is inapplicable. A custom argument order can give the second position priority when the relative specificity differs between positions. Qualifiers determine how a combination uses the ordered methods.

Optional arguments, rest parameters and keywords impose additional checks. An applicable less specific method can declare a keyword absent from the most specific method. The implementation calculates the allowed set from the applicable methods and the generic signature. It validates the current arguments on a selection hit. A prior successful invocation therefore does not authorize an arbitrary new keyword. The regression case in `test/generic-cache.test.ts` accepts :OTHER declared by another applicable method, rejects :ABSENT and separately checks explicit permission for additional keys.

## An effective method and its lifetime

An effective method is the executable computation formed by combining the applicable methods. With standard method combination, around methods can invoke the remaining computation. Before methods run in most-specific-first order. The most specific primary can call the next primary. After methods run in the opposite direction after a normal primary return. The primary computation's multiple values have to survive the after methods. A nonlocal exit and an ordinary return can therefore require different continuations.

```text
around A
   |
   +-- call-next-method
          |
          +-- before A, before B
          +-- primary A
          |       +-- call-next-method --> primary B
          |       +-- return packet
          +-- after B, after A
          +-- restore packet
```

An invocation has a shorter and more specific lifetime than a method definition. A direct implementation could store the current argument vector in a field on the method. A recursive call would overwrite that field. Dynamic scope alone also falls short because the user can retain a lexical function that refers to CALL-NEXT-METHOD and call the function after the enclosing method returns.

`MethodCalls.token` creates a traceable record for an invocation. It retains the generic, method handles, captured values and arguments. The VM entry receives the token as a hidden argument. A lexical closure can capture that argument. The accompanying host map contains the method continuation. When the heap reclaims the token, the retirement callback removes the map entry. Replacing a method on the generic affects future selections. A previously retained continuation still has the method data that it needs.

An explicit argument list to CALL-NEXT-METHOD requires an additional check. The implementation computes the ordered applicable methods for the replacement arguments and compares the sequence of method identities with the original. If the sequences agree, keyword validation applies to the replacement arguments and the continuation can use them. With no arguments the original invocation supplies the argument vector.

The VM supports a redirect from a callable to a target function and arguments. Method dispatch can return a redirect to the caller in the machine. The machine can then enter the new function on its own explicit stack. This matters for deep method chains. The method test exercises 32,771 simultaneous VM frames through the auxiliary method path. A method dispatch implemented as nested host calls would introduce a second stack limit.

### User-defined method combination

A short combination can reduce method results with a specified operator. A long combination can group methods by qualifier, inspect the groups and construct the form that invokes them. The compiler must retain lexical references while compiling the generated form. A combination's definition can also change after a generic function has been created.

In `method-groups.ts` the groups select applicable methods and enforce their requirements. `method-effective.ts` constructs the lambda that uses the invocation context. `method-combinations.ts` evaluates the generated work through the same compiler and machine as other Lisp code. The generated program has an object lifetime even when its text came from the combiner. A valid dispatch entry can keep that program alive. Once the entry becomes obsolete its edges should no longer participate in marking.

The recursive construction test covers an easily missed case. A combination can call the same generic function while the outer call is still compiling its effective method. The nested calls can consume and replace both cache slots. The outer compilation must still finish against its original selection. The implementation reuses the evicted key array as scratch storage and gives the new selection its own object. The still-running compilation can safely publish its result to the old selection without changing the new one.

## Reusing a search result

The direct search computes precedence ranks on every call. The application now also retains a bounded number of selections per generic. Its smallest sufficient key consists of the classes of the required arguments and the identities of matching EQL specializers in the positions where they exist. The class tuple alone cannot distinguish two symbols of the same class when one matches a specializer. Recording every actual argument instead could retain large transient objects and destroy reuse.

An argument that matches no specializer at a position contributes a common absent value. When a match exists, the key uses the specializer's object. This is significant for equal numeric values represented by separate allocations. The specializer already has a lifetime determined by the method. A test passes fresh strings through an identity specializer, removes the last reference to a nonmatching string and forces collection. The nonmatching string is collectible while subsequent calls still use the cache.

```text
select(generic, arguments):
    entry = lookup by generic identity
    if the generic, class graph or combination version changed:
        discard the obsolete entry
        prepare positions and candidate EQL objects
    build the probe from argument classes and matched candidates
    if a saved key matches:
        move the hit to the most recent position
        return the selected methods and any reusable plan
    result = ordinary method search
    insert result, evicting the least recent slot if needed
    return result
```

A revision on the generic covers edits to its methods. A version on the class graph covers changes to ordering and ancestry. A version on the method-combination definition covers a different computation for the same group of methods. The class graph version is conservative. An unrelated class edit can invalidate a selection. A more selective scheme would need to retain enough information to determine which precedence lists influenced the search, including a method that was previously inapplicable.

The following three operations use the same public control object. Choosing a policy changes subsequent calls and clears existing entries. Reading evidence produces counts. Resolving help runs the optional documentation callback. Neither inspection operation executes a method.

```ts
const dispatch = session.dispatch()
const before = dispatch.describe()
dispatch.policy('direct')
dispatch.doc(({ params }) => ({ summary: 'Policy is ' + params.mode }))
const evidence = { help: dispatch.help(), stats: dispatch.describe() }
```

### A controlled experiment

The ticket's `scripts/06-dispatch.mjs` defines eight workloads and their checksums. It constructs the definitions once and invokes compiled functions. Direct search, retention of the last selection and retention of two most recent selections occupy each position in all six possible orders. Each workload uses equal iteration counts for the three policies. Gate ran the timing command on an isolated CPU on uu. The wall times below are medians in milliseconds per complete sample.

| Workload | Iterations | Direct | Last | Two |
|---|---:|---:|---:|---:|
| Single method | 13,568 | 240.196 | 223.494 | 234.877 |
| Same class pair | 12,544 | 228.626 | 226.546 | 214.957 |
| Twenty-nine candidates | 12,288 | 211.214 | 194.243 | 193.846 |
| Alternating classes | 13,312 | 256.479 | 273.799 | 246.770 |
| Alternating EQL match | 12,544 | 243.088 | 259.277 | 234.424 |
| Class edits | 4,864 | 285.910 | 280.987 | 283.100 |
| More computation in body | 2,816 | 241.416 | 238.929 | 237.932 |
| Addition combination | 8,192 | 4,717.151 | 270.472 | 264.424 |

The one-entry policy retained the wrong selection on every alternating call. It paid for a lookup and replacement in addition to the search. Two entries recorded 13,310 hits in 13,312 class alternations and 12,542 hits in 12,544 EQL alternations. The method-body case recorded 2,815 hits and yielded only a 1.020 median paired speedup over direct search. Computing the body accounted for much of that workload. The addition combination reused an executable plan, retained five extra arena words and achieved a paired speedup of 17.888. These paired figures come from ratios taken within each round.

Two entries cover the smallest working set that defeated the first experiment. A cyclic sequence of three keys still evicts the next needed key. A third slot has a cost on each affected generic and lacks a demonstrated benefit in these applications. Two became the default in `791f3fd`. The direct policy remains a way to isolate selection cost in a profile.

## Compiling an object that has to exist in another world

A macro can return a form containing a literal instance. In a live evaluator, the current heap already contains that instance. In file compilation the program may be loaded by a world whose packages, class definitions and heap were created independently. A saved handle from the compiler has no meaning to that loader.

MAKE-LOAD-FORM returns code that constructs the object and optionally code that initializes it. An application can use MAKE-LOAD-FORM-SAVING-SLOTS to describe the local slots in terms of the existing protocol. Shared slots continue to belong to the receiving class. The compiler reserves a literal destination before processing the supplied forms. Finding the same instance again returns the same destination. This permits a generated form to refer to the instance that it initializes.

The effects of ordering become clear with two objects. Suppose constructing A only requires knowing its class. Its initializer sets a field to B. Constructing B requires the same information about its own class and its initializer points back to A. Both creations can run before either initializer. If each creation itself needs the value produced by the other creation, there is no legal first step.

```text
create A ----> initialize A
   |                ^
   |                |
   |             create B
   |                |
   +----------> initialize B
```

The orderer in `unit.ts` treats existence as a required dependency. Finishing the initialization of an already created object before a different form inspects it is a preferred dependency where possible. It uses `tk.std.scc` on a graph view of the steps. The first traversal finds groups with cyclic preferences. The second considers the required edges within such a group. The resulting order preserves creation constraints, allows cycles formed through initializers and diagnoses circular creation requirements. The existing graph implementation in the toolkit supports both traversals.

The receiver evaluates a creation unit and places its primary value into the reserved destination, substituting NIL for an empty return. Subsequent units link their literals through this receiving table. Repeated loads create fresh tables and independent object graphs. A file containing a pair of mutually referring instances can therefore establish identical paths within each load and distinct objects between loads. The tests also cover a reference through a vector and an initializer containing a further load-time computation.

## Generic output and observable identity

A printer can inspect a cons or vector to determine whether a later reference needs a label. An arbitrary PRINT-OBJECT method can choose the next object dynamically and can have observable effects. Invoking it twice to discover and then print a graph would repeat those effects. This problem becomes visible when a method writes the object currently being printed.

The stream and layout code reserves a position for the potential label when a value first appears. A later encounter can fill the earlier position with a definition and place a reference at the current position. A recursive method writing itself can produce `#1=<#1#>`. A method rendering a shared object twice can produce `(#1=<:OK> #1#)`. The numbering belongs to the output traversal. The inserted characters also count toward a FORMAT field's width. Deferred labels and field padding must be resolved in an order that respects nested fields.

The reference study compared seventeen specific output observations after the corrections. Additional exploratory work in the instance maintenance diary describes a formatting difference involving fresh lists created inside a method. Creating a fresh list on every execution changes which identity a second traversal can observe. The archived paired cases use a persistent object when the test requires repeated identity. The larger question of agreement across all pretty-printing choices remains open.

## Comparing compilation with execution

The paired study ran a separate compiler process, consuming process and repeated-use process for each engine in each round. On the same x86-64 host CTK used Node 24.18.0 and SBCL reported 2.1.11.debian. A Python parent measured wall time over a command and its response. Each runtime reported its own CPU and collector counters. Process peak resident size came from the operating system after child exit.

| Median of four rounds | CTK | SBCL |
|---|---:|---:|
| Compiler process ready | 650.25 ms | 10.25 ms |
| Compile and write | 42.66 ms | 20.99 ms |
| Compile and write CPU | 40.82 ms | 20.85 ms |
| Recompile | 38.62 ms | 19.95 ms |
| Load | 15.01 ms | 1.21 ms |
| Reload | 7.64 ms | 0.92 ms |
| First uniform invocation, one item | 1.58 ms | 2.72 ms |
| Compiler peak resident memory | 127.4 MiB | 39.5 MiB |
| Program peak resident memory | 277.7 MiB | 88.1 MiB |

The program compiler in CTK produced 1,457 bytecode instructions. Its file was a private serialized snapshot containing the compiled units, file identity and literals. The receiving process deserialized only data supplied by this benchmark. This file occupied 246,832 bytes. SBCL produced a 19,586-byte FASL. Their different contents and loading contracts limit the interpretation of that size comparison. The experiment established that the second process could use its compiler's output. A stable, validated interchange format remains a separate implementation problem.

The steady measurements use a batch of 256 items, the complete unsigned byte domain exercised by the vector case. The parent lengthened each workload by doubling the batch count until the preceding warm request took at least one hundred times the typical protocol round trip and at least one hundred millisecond ticks. That limits the expected contribution of a single typical round trip or one tick to about a percent. A collection preceded each measured sample. Both engine orders ran twice. The independent formulas for the checksums are in `scripts/47-compare.py`.

| Kernel | Checksum per batch | CTK µs/item | SBCL ns/item | CTK / SBCL | CL instructions/item |
|---|---:|---:|---:|---:|---:|
| sum | 32640 | 7.51 | 3.74 | 1994× | 38.1 |
| integer | 32881 | 13.86 | 78.75 | 172× | 46.1 |
| closure | 2796160 | 12.75 | 6.21 | 2052× | 59.2 |
| list | 32640 | 10.38 | 14.97 | 690× | 38.2 |
| vector | 32640 | 19.44 | 2.93 | 6651× | 86.2 |
| hash | 32640 | 35.87 | 87.18 | 412× | 87.2 |
| transfer | -128 | 12.43 | 8.24 | 1508× | 55.1 |
| format | 658 | 29.51 | 117.81 | 250× | 46.1 |
| uniform | 768 | 26.98 | 14.20 | 1900× | 59.1 |
| alternating | 1152 | 36.33 | 17.57 | 2069× | 78.6 |
| eql | 1280 | 26.31 | 14.51 | 1814× | 63.6 |
| combination | 2048 | 54.74 | 15.13 | 3625× | 88.1 |
| new | 32640 | 51.20 | 20.71 | 2459× | 46.1 |

All thirteen results matched across four rounds. The geometric mean of the median paired ratios was 1,305.56. The two implementations perform quite different work for one source operation. For example the integer sum in CTK retires just over 38 bytecode instructions per element. A single bytecode can invoke a runtime operation, allocate a value packet or change a dynamic binding. The set of measurements establishes the elapsed cost and instruction count. It cannot apportion that cost among interpreter dispatch, argument preparation and primitive implementations without further experiments.

Peak resident memory includes the host. CTK's separate per-item allocation counter counts eight bytes for each arena word allocated, obtained by adding the change in used words to the change in reclaimed words. A zero allocation count for the sum does not exclude allocations by V8. SBCL's counter uses bytes consed in its Lisp runtime. The [SBCL manual](https://www.sbcl.org/manual/#GC-Introspection-and-Tuning) describes its collection measurements. The measurement domains need to stay explicit when comparing a compiler change in one implementation to results from the other.

## Establishing correctness

A reference implementation supplies observations. The language definition supplies the requirement when they disagree. The instance transition study exercised 42 cases across redefinition and CHANGE-CLASS. It compared local, shared and missing slots with bound and unbound starting states where meaningful. CTK matched the specified results in all 42 cases. The separate local SBCL 2.2.9.debian run agreed on 41.

In the remaining case, an unbound shared slot stayed shared while a replacement definition supplied a new initializer. The original shared slot still existed. Under [the class redefinition rules in section 4.3.6](https://www.lispworks.com/documentation/HyperSpec/Body/04_cf.htm) its unbound state persists. CTK returned `(:UNBOUND :OBSERVED)`. That reference run returned `(:FRESH :OBSERVED)`. Both results remain in `scripts/11-records.tsv`. The discrepancy is specific to that operation and runtime version.

The larger conformance campaign counts distinct registered cases. It joined observations to the pinned inventory by identity. The additional object and documentation cases overlap earlier work on structures.

| Cohort | Registered | Paired observations | Previously counted | Added |
|---|---:|---:|---:|---:|
| Objects | 805 | 805 | 0 | 805 |
| Structures | 1,394 | 1,394 | 1,299 | 95 |
| Class clients | 84 | 84 | 0 | 84 |
| Documentation | 58 | 57 | 0 | 57 |

The result is 1,041 new identities and 15,040 of 21,829 in the combined historical ledger. The 6,789 still outside that union include DOCUMENTATION.FUNCTION.T.9. Its program enumerates standard functions and first encounters an unavailable APROPOS binding. A separate check lists 26 unavailable ordinary functions in that input. The observation remains explicitly unresolved. Twenty-eight additional long-combination programs are useful evidence independent of the pinned denominator.

Gate checkpoint `r7401` completed 286 items. Both x86-64 and AArch64 ran 632 Common Lisp tests in each of the two check modes. The historical replay `r7407` completed 79 items on the declared hosts. Retrying the wait operation after a lost connection recovered the scheduler verdicts for the same trees. The following paths make the study reproducible from the compiler repository.

| Question | Implementation or experimental record |
|---|---|
| What does a class revision own? | `apps/common-lisp/src/world/class-layouts.ts` and `classes.ts` |
| Which methods apply? | `generic-dispatch.ts`, `generic-cache.ts` and `generics.ts` in the same directory |
| How does a next method survive? | `method-call.ts` and `apps/common-lisp/test/generic-cache.test.ts` |
| Which literal is created first? | `unit.ts` and `apps/common-lisp/test/object-load.test.ts` |
| What did the selection policies cost? | `scripts/06-dispatch.mjs` and `sources/cl15-three-policies.csv` in the ticket |
| How were compiler and program results separated? | `scripts/47-compare.py`, `scripts/48-compare.py` and `analysis/01-ctk-and-sbcl-compiler-and-program-benchmark-report.md` |
| Which observations count toward coverage? | `scripts/42-evidence.py` and `sources/42-coverage.tsv` |
| How can the campaign be repeated? | `scripts/05-replay.sh` from the repository root, with the scheduler available |

The ticket directory is `ttmp/2026/12/15/CTK-CL-015--common-lisp-object-system-and-generic-dispatch`. The default and its API are in `791f3fd` and the paired study is in `801f441`.

## Implications for the next implementation

The class protocol gives the compiler several distinct invariants. Class identity survives a change of name. Slot locations depend on layout revision. The validity of a reusable selection depends on definitions. The lifetime of a next-method invocation depends on the references held by the caller. The object compiler has to preserve these conditions simultaneously when a collection or user callback occurs.

The next review can measure the cost of repeated field lookup in conditions and the retention associated with obsolete layouts. A more direct representation is useful only if it retains the distinction between an unbound field and a bound NIL, permits class changes where the protocol requires them, and exposes every strong reference to the collector. A native compiler will also need to publish the live arguments, result packet and method context of a suspended frame. Those are concrete obligations for the runtime interface, even when the generated instructions for the body perform only integer arithmetic.
