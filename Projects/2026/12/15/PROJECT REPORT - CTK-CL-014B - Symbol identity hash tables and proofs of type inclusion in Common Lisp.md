---
title: Symbol identity hash tables and proofs of type inclusion in Common Lisp
aliases: [CTK-CL-014B]
tags: [article, project, compiler-toolkit, common-lisp, compiler-design, type-systems, hash-tables]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Symbol identity hash tables and proofs of type inclusion in Common Lisp

Consider a function that inserts a value in a table and immediately reads it back. The function can return NIL even when it found the correct entry. Changing the caller's current package can change one of its results without changing any code or table keys.

This article examines how these behaviors arise in the interactive Common Lisp compiler in `compiler-toolkit`. The implementation is the subject of CTK-CL-014B. It extends the live bytecode system described in [[CTK-CL-011]] and uses the numeric and array representations in [[CTK-CL-014]] and [[CTK-CL-014A]]. It runs trusted programs with a synchronous machine and a collecting Lisp heap. The independent compiler for a closed subset of Common Lisp has a different execution path.

## A function with four observable results

Evaluate the following forms in order. Each top-level form is read after the preceding form has been processed.

```lisp
(defpackage "MEASURES"
  (:use "COMMON-LISP")
  (:export "LOOKUP"))

(in-package "MEASURES")

(defun lookup ()
  (let ((tab (make-hash-table :test 'equalp)))
    (setf (gethash (list 'sample 1) tab) nil)
    (multiple-value-bind (v present)
        (gethash (list 'sample 1.0d0) tab :missing)
      (values v present (typep tab 'hash-table)
              (eq 'sample (intern "SAMPLE"))))))

(in-package "COMMON-LISP-USER")
(measures:lookup)
(let ((*package* (find-package "MEASURES")))
  (measures:lookup))
```

The first call returns four values in order, `NIL T T NIL`. The second returns `NIL T T T`. These observations were checked against SBCL, first with interactive definitions and then with a compiled file loaded into a fresh Lisp world.

The first value is the data stored by SETF. The second is the presence flag from [GETHASH](https://www.lispworks.com/documentation/HyperSpec/Body/f_gethas.htm). An absent association would have produced `:MISSING NIL`. The third value establishes that TYPEP recognizes the heap object created by MAKE-HASH-TABLE. The fourth compares the symbol denoted by the literal in the source with the symbol currently accessible by the same spelling.

The two keys consist of separately allocated lists. Their first elements are the same symbol. Their second elements are an integer and a double-float that denote the same mathematical value. [EQUALP](https://www.lispworks.com/documentation/HyperSpec/Body/f_equalp.htm) compares these lists recursively and treats the two numbers as equal. Substituting EQL for EQUALP changes both the top-level list comparison and the admissible numeric comparisons. The lists themselves are distinct objects, so an EQL table need not inspect either element to reject the second key.

The last expression in LOOKUP contains a decision at read time and a decision at run time. The reader selected `MEASURES::SAMPLE` when reading the definition. The quote preserves that choice. The call to [INTERN](https://www.lispworks.com/documentation/HyperSpec/Body/f_intern.htm) has no explicit package argument. It consults the current dynamic value of `*PACKAGE*`. When the caller is in COMMON-LISP-USER, the symbol created there differs from `MEASURES::SAMPLE`. A dynamic binding selects MEASURES during the second call. Both references then denote the same symbol.

This distinction applies to an optimizer. Replacing an unqualified call to INTERN on a constant string with the symbol that happens to be accessible in the compiler's package would change a result. The compiler would need evidence about the dynamic binding and about changes to the current package's name resolution.

## The identity of a symbol

The runtime represents a Lisp value by a `Word`. In the TypeScript implementation this is a bigint with an interpretation determined by its tag. The world can use a symbol word to locate a `LispSymbol` record. That record includes the spelling, an optional home package, a variable cell, a function cell and a collection of cells for definitions that the program actually uses. These include macro definitions, type expanders, documentation and the property list. The two principal cells implement separate namespaces for variables and functions.

A package maintains a map of present names to symbol words. It records which present names are external, which shadow inherited names, which other packages it uses and which packages use it. The world maintains a separate index of canonical names and aliases for packages. A nickname is an additional reference to the same package. Renaming a package changes index entries while preserving its identity.

```mermaid
flowchart TB
  W[World] --> N[Package names and nicknames]
  N --> M[MEASURES]
  N --> U[COMMON-LISP-USER]
  N --> C[COMMON-LISP]
  M -->|uses| C
  U -->|uses| C
  M -->|present SAMPLE| X[Symbol X]
  U -->|present SAMPLE| Y[Symbol Y]
  C -->|external INTERN| I[Symbol INTERN]
  X --> F[Function cell]
  X --> V[Variable cell]
  X --> D[Additional definition cells]
```

A name can be present without the package being the symbol's home. IMPORT can establish another present entry for an existing symbol. Inheritance is different again. A package that uses COMMON-LISP can resolve its external symbol INTERN without installing a second present entry. The reverse edge from the used package to its users permits a later export to check whether adding the name would create a conflict.

The operational distinction between absence and a symbol named NIL is particularly important. The first result of `(find-symbol "NIL" "CL-USER")` is NIL, and its second result is `:INHERITED`. Looking up a missing name can also produce NIL in the first position. The second result in that case is NIL. [FIND-SYMBOL](https://www.lispworks.com/documentation/HyperSpec/Body/f_find_s.htm) reports the status of an existing symbol. INTERN can create a new one. Any internal interface returning only a truth value would lose information needed by both procedures.

### Resolving visibility and conflict

The essential lookup rule in `apps/common-lisp/src/world/world.ts` has a finite scope. Only external entries of directly used packages supply inherited names. The same word can be visible through multiple paths.

```text
resolve(package, spelling):
    if package has a present entry for spelling:
        return that entry
    found = absent
    for source in package.directlyUsed:
        if spelling is external in source:
            candidate = source.present[spelling]
            if found is present and found differs from candidate:
                signal a package conflict
            found = candidate
    return found
```

A correct lookup rule alone does not prevent a broken graph. USE-PACKAGE can add several edges at once. An incoming name might conflict with an existing name or with another name in the same proposed batch. `LispPackage.useAll` considers both sources before publishing the edges. It records identities that must remain visible as explicit shadows when a conflict is continued. IMPORT and EXPORT likewise have to account for competing identities. Lisp entry points supply a recovery callback using the condition and restart subsystem in [[CTK-CL-013]].

A package conflict can therefore run arbitrary user code while the operation is in progress. A handler can choose a restart or leave nonlocally. This is one reason to keep package operations attached to a running machine when they need a restart. Pure name lookup in a bare World remains useful to readers and compiler tools.

The implementation checks the reserved package policy on Lisp operations that change package membership, use, names and exports. It permits mutation of ordinary user packages. It deliberately provides no general package-lock extension. The host still has direct access to definition cells. This API is for trusted code and compiler experiments.

### What keeps a definition alive

Every present package entry contributes ownership of the symbol. The first owner publishes its bound cells in the world's root set. A root is a reference the collector must treat as reachable before following references from heap objects. Empty cells need no entry. A definition in a bound cell can retain a compiled closure and all of its captured values.

Removing a symbol from its home does not imply that it is unreachable. A different package may have imported it. Even after the last package entry disappears, the symbol might occur in a quoted list, a table or an executing closure. On the loss of the last owner, `LispSymbol.release` removes direct publication of its cells and registers a tracing function on the symbol word. As long as the symbol remains reachable, the collector traverses its cells. When it becomes unreachable, the corresponding association can be retired.

A package object also has a lifetime distinct from its name. A program can retain the object returned by MAKE-PACKAGE, delete it and inspect the retained object. The tested sequence observes a true PACKAGEP result and NIL from PACKAGE-NAME after deletion. The index no longer resolves the former nickname. Symbols that previously had the deleted package as their home can lose that home.

## How file processing preserves dynamic state

A session reads a form, expands it, resolves bindings, analyzes it and can compile it to a verified bytecode unit. The file compiler has an additional responsibility. Earlier forms can change the interpretation of later source text. In particular, a package definition must be processed before the reader encounters references to the new package.

```mermaid
sequenceDiagram
  participant S as Session
  participant R as Reader
  participant M as Machine
  participant W as World
  S->>M: Bind current package and readtable for this file
  S->>R: Read DEFPACKAGE
  S->>M: Process the applicable compile-time forms
  M->>W: Create MEASURES and export LOOKUP
  S->>R: Read IN-PACKAGE
  S->>M: Assign the current package binding
  S->>R: Read DEFUN using current bindings
  R->>W: Resolve SAMPLE in MEASURES
  S->>S: Capture the executable unit
  S->>M: Restore the outside bindings
```

The compiler cannot safely resolve every literal in a compiled file against the target world before executing the first unit. That world may not yet contain MEASURES. The file loader instantiates each unit immediately before visiting it. An earlier executable definition therefore establishes names that later units can resolve. The integration experiment closes the source session before loading in another world. This catches accidental dependencies on the original heap.

The scope in `Session.fileScope` binds both `*PACKAGE*` and `*READTABLE*` for the file. A readtable records syntax and case conventions used by the reader. An outer file binding spans several invocations of the interpreter. The interpreter may be inactive when the next form is read or when a file literal is relocated. Allocations in that interval can trigger collection.

`Machine.withBinding` retains a mutable binding entry. When the machine is already executing, the existing root traversal covers its dynamic stack. If a host establishes the binding outside execution, a temporary provider exposes the name and the **current** value in that entry. A SETQ can replace the original value with a freshly copied readtable. Retaining only the initial argument would then keep the wrong object alive.

```text
withBinding(name, initial, operation):
    depth = dynamicStack.length
    entry = push(name, initial)
    if the machine is inactive:
        register roots that read entry.value at collection time
    try:
        return operation()
    finally:
        restore dynamicStack to depth
        release any temporary roots
```

Reader callbacks supplied through `Reader.bindings` now have to answer the name requested. A full-application regression test demonstrated this contract. An earlier numeric fixture used a callback that always returned SHORT-FLOAT. It meant to override the default float format. After the reader began consulting the same callback for the readtable, the fixture provided a symbol where a readtable was required. Both native hosts reported the same failure. The corrected fixture selects the requested variable and delegates the remaining lookups to the world. All of the original precision checks remain in place.

## A hash table is governed by a relation

For a selected key comparison `R` and hash function `H`, lookup depends on the following implication.

$$
R(x,y) \;\Longrightarrow\; H(x)=H(y).
$$

The converse is generally false. A collision means two keys have the same hash and must be distinguished by the comparison. Violating the forward implication produces a more serious failure. A key equivalent to one stored in the table can be directed to a different bucket. No comparison inside that bucket will discover the missing entry.

The compiler toolkit installs four standard key policies. `world/equality.ts` provides the final comparisons. `world/hashing.ts` computes the corresponding hashes. The following table describes the choices relevant to this implementation.

| Test | Example of matching keys | Hash input |
|---|---|---|
| EQ | Two references to the same symbol | Stable word identity within the world |
| EQL | Two independently allocated bignums denoting the same integer | Numeric representation and value for numbers, identity for other keys |
| EQUAL | Lists with corresponding equal components, or separate strings with the same characters | Ordered structural contents for the kinds compared structurally |
| EQUALP | The two keys in LOOKUP | Mathematical numeric values, case-folded characters and recursively compared structure |

A table entry retains its key strongly. A program must keep the parts relevant to the comparison stable while the key is present. For example, an array used as an EQUALP key may acquire a different logical value when its fill pointer changes. A table cannot generally discover a mutation performed through a displaced view elsewhere in the program.

### Representation and collection

The record layout is declared in `world/table-storage.ts`. Each reference is a traced Lisp word. The first field identifies the kind of record. The runtime also checks its length. A condition object and a hash table can both be records without supporting each other's operations.

```text
table record
  slot 0   HASH-TABLE
  slot 1   test symbol
  slot 2   count
  slot 3   rehash size
  slot 4   rehash threshold
  slot 5   bucket vector
              |
              +-- bucket i -> [key, value, next, hash]
                                             |
                                             +-- next entry or NIL
```

Insertion computes a hash and searches a single bucket. When it finds a matching key, an assignment changes the value without increasing the count. For a new key, the runtime allocates a node and keeps it alive while it decides whether more bucket storage is needed. A growth step allocates a replacement vector first. The subsequent relinking loop uses cached hashes. It performs no Lisp calls or allocations while it changes the links. Finally the table publishes the replacement vector.

Storing the successor directly in each entry permits removal by changing one field. A search records the owner and index of the field through which it reached the node. The owner is the bucket vector at the start of a chain and a preceding node farther down. REMHASH uses the same operation in either case.

Iteration adds a different lifetime requirement. A [MAPHASH](https://www.lispworks.com/documentation/HyperSpec/Body/f_maphas.htm) callback can remove the association being visited or change its value. The cursor records the next bucket index and the next node **before** it invokes the callback. The heap traces both the bucket vector and the pending node through the cursor. The callback may now perform allocations, call other functions and delete the current association. The same cursor representation supports WITH-HASH-TABLE-ITERATOR.

An implementation that stored a physical address of the next node in an untraced variable would fail under a moving collector. A host array of all keys would retain an additional reference to every key for the duration of the traversal. The cursor avoids that cost for hash tables. Package iteration currently makes a different trade. It captures the visible identities when the iteration begins.

### Equal structures with unequal sharing

Let `x` be the list `(A B)`. One structure can contain two references to `x`. Another can contain two independently allocated copies. The two outer lists are EQUAL. Encoding a reference to an earlier node as a special component of the hash would distinguish them.

The structural traversal instead records the hash of a completed substructure. A subsequent reference uses the completed contribution again. A reference to a node that is still being processed indicates a cycle. The implementation maps such cyclic traversals to a common hash. Structural equality can still examine the arguments with a record of previously compared pairs.

This is a deliberate trade. Equivalent cyclic structures can have different apparent periods. A hash that includes the number of edges traversed before revisiting an address can violate the required implication. The common hash preserves correctness and can produce long collision chains. A workload dominated by cyclic keys can spend linear time in a bucket. Future improvements need to preserve the relation over cycles of different periods.

Tables themselves can be keys in EQUALP tables. The hash uses their test and count. Two differently ordered tables with corresponding entries must have the same hash. Count and test supply a cheap invariant independent of insertion order. They discriminate poorly among many same-sized tables.

Comparing nested tables has an additional complication. When several entries have the same cached hash, the equality operation can tentatively compare one candidate key and discover a difference deep inside it. Its visited pairs belong to the failed comparison. Retaining them as established equalities could make the next candidate appear equivalent incorrectly. `world/equality.ts` keeps a checkpoint for each trial and removes the tentative pairs associated with a rejected candidate. The same explicit worklist handles a nested comparison of table keys and a comparison of ordinary values.

The [SXHASH operation](https://www.lispworks.com/documentation/HyperSpec/Body/f_sxhash.htm) has another constraint. For specified kinds of similar literal objects, the value must be consistent across images of the same implementation. The implementation uses symbol spelling and structural contributions where appropriate. The internal EQ hash can use a word particular to one world. The public hash of a similar symbol cannot depend on that word. A test constructs equivalent literals in independently loaded worlds to exercise precisely this distinction.

## Type specifiers are inputs to two different operations

[TYPEP](https://www.lispworks.com/documentation/HyperSpec/Body/f_typep.htm) asks whether one value is a member of a type. [SUBTYPEP](https://www.lispworks.com/documentation/HyperSpec/Body/f_subtpp.htm) asks whether all members of one type are members of another. A concrete value can be passed to a user predicate. Inferring a universal statement about every possible execution of that predicate is a different problem.

The compiler uses a shared representation of the type expression. A DEFTYPE definition installs an expander in a cell on the defining symbol. The expander accepts syntax and an environment and returns a new specifier. Optional arguments in a type definition use the type language's defaults. The implementation reuses the destructuring machinery from macro expansion. The active machine supplies Lisp calls. At the end of the current machine invocation a scoped restoration reinstalls the earlier type context, including after a nonlocal exit.

```mermaid
flowchart LR
  S[Lisp type specifier] --> E[Expand named definitions]
  E --> N[Normalize under temporary roots]
  N --> M[Membership]
  N --> P[Containment proof]
  N --> A[Storage selection]
  V[Object] --> M
  M --> B[Generalized boolean]
  P --> C[Decision and certainty]
  A --> K[Actual element type]
```

The normalized expression is an internal discriminated union in `world/type-proof.ts`. Its cases include named types, real intervals, complex parts, array shapes, component types of conses, enumerated members, conjunction, disjunction, negation, SATISFIES predicates and signatures. Some cases contain words allocated by an expander. The normalizer protects them within the current root scope. A normalized node cannot safely be cached beyond that scope without giving its fields an independent owner. A cache would also need to track changes to expander definitions.

### A decision and its certainty

The containment routine returns one of three results. `world/type-operators.ts` converts them into ordinary Lisp values.

| Internal answer | Lisp values | Interpretation |
|---|---|---|
| yes | `T T` | Inclusion proved |
| no | `NIL T` | Non-inclusion proved |
| unknown | `NIL NIL` | The implemented rules cannot decide the relation |

The following calls exercise the first two results.

```lisp
(subtypep '(integer 0 9) '(integer 0 (10)))
(subtypep '(integer 0 10) '(integer 0 9))
(subtypep '(array bit (*)) '(array * (*)))
(subtypep '(array bit (*)) '(array t (*)))
```

The exclusive upper endpoint (10) excludes ten. The integers zero through nine satisfy the first relation. In the second relation ten is a counterexample. In the third, the wildcard accepts the actual bit element type and the one-dimensional shape. In the fourth, T requests the general storage element type. The bit array has specialized storage, so the final answer is `NIL T`.

Some logical constructors have a simple proof rule. Every member of a union belongs to a target if each constituent is a subtype of that target. A source is contained in an intersection if it is contained in every constituent. These rules combine partial answers as follows.

```text
allRequired(decisions):
    if one decision proves exclusion:
        return no
    if one decision is uncertain:
        return unknown
    return yes
```

The reverse cases require care. Knowing that a source is contained in neither of two types individually does not establish that it extends outside their union. Different members may belong to different constituents. The proof engine can use an inclusion in one arm, a disjointness argument, or information about explicit members. An inconclusive derivation retains the unknown result.

For `(satisfies oddp)`, membership can invoke ODDP on a particular input. The containment proof avoids executing arbitrary SATISFIES code. Calling a predicate on selected witnesses cannot prove universal inclusion. It might also cause side effects during an operation a caller expected to be a type query.

### Exact bounds and the existence of a witness

`world/type-ranges.ts` partitions the real numbers represented by the system into integer, ratio, single-float and double-float bands. An endpoint can be open or closed. A symbolic power endpoint can represent a byte width without allocating an integer of that width. This matters because the width parameter can itself be a bignum. The comparison routine can often decide a bound by examining the actual integer's bit length.

A separate problem appears when the same decimal spelling denotes slightly different numbers. The nearest binary64 representation of `0.1d0` is exactly

$$
\frac{3602879701896397}{36028797018963968}.
$$

Multiplying the numerator by ten gives a value two greater than the denominator. The binary value is strictly greater than the rational 1/10. The implementation uses exact comparison for the two open bounds in the following expression.

```lisp
(values (typep 1/10 '(real (0.1d0) *))
        (typep 0.1d0 '(real (1/10) *)))
```

Its result is `NIL T`. The tested SBCL build disagreed. The ticket retains that disagreement separately from its paired matches. An independent arithmetic argument establishes which ordering this implementation preserves.

A proof about complex numbers also needs an existence argument. A rational complex number with zero imaginary component reduces to a real number. A part type that admits the integer zero and single-floats can therefore admit a non-floating *part* without admitting an additional rational *complex object*. A putative counterexample based only on the component zero would be invalid. The proof routine now preserves uncertainty when it cannot establish the needed complex instance.

This distinction also corrected a condition constructor. An early selector tested a synthetic record containing a class name before initializing the slots. A user predicate read a slot and encountered an unbound value. The revised code first looks for a named class whose inclusion is definite. When it has only undecidable candidates, it initializes the first such candidate and checks the resulting object. It does not successively run arbitrary constructors in search of a passing value. The policy is explicit because constructors can have side effects. The focused experiment obtained the initialized slot value seven. SBCL accepted a membership test on the initialized object but rejected direct construction using the compound type. These two differences account for the two unpaired observations among fifteen focused type probes.

## Two compiler changes prompted by package tests

Running the original package tests exposed dependencies beyond the package library. One test compares the restarts available inside a condition handler with those available before the operation. Another performs several operations and exits at the first unsatisfied assertion. The first requires a set difference over Lisp objects. The second uses the binding and control semantics of PROG.

The implementation of [PROG](https://www.lispworks.com/documentation/HyperSpec/Body/m_prog_.htm) reuses three forms already understood by the resolver. BLOCK with the name NIL encloses the whole construct, including its initializers. LET binds variables after evaluating the initializers in the outside environment. LET* makes each new binding available to subsequent initializers. TAGBODY gives GO a set of lexical targets.

```lisp
(let ((x 5))
  (values (prog  ((x 7) (y x)) (return y))
          (prog* ((x 7) (y x)) (return y))))
```

The observed results are five and seven. A macro expansion can express this difference completely. The expander separates leading declarations from the tagged statements so that a SPECIAL declaration applies to the variable binding. Placing that declaration inside TAGBODY would lose its intended scope. The bytecode instruction set needs no new control operation.

The list operations motivated a small refactoring. The earlier sequence implementation already performed keyword lookup, primary-value extraction, projection with a key function, comparison by EQL and invocation of a positive or negated test. ADJOIN implemented related behavior separately. The new `world/selection.ts` contains the shared projection and comparison operations. `world/sequences.ts` and `world/list-sets.ts` use them with different argument conventions.

A [MEMBER](https://www.lispworks.com/documentation/HyperSpec/Body/f_mem_m.htm) search projects each candidate and compares it with the original query item. [ADJOIN](https://www.lispworks.com/documentation/HyperSpec/Body/f_adjoin.htm) projects the proposed item too. One returns the original matching tail. The other returns the original list on a hit and extends it on a miss. The test suite checks object identities so a reconstructed list with the same printed contents cannot pass these assertions accidentally.

A list-set procedure can take an asymmetric predicate. Consider [SET-EXCLUSIVE-OR](https://www.lispworks.com/documentation/HyperSpec/Body/f_set_ex.htm) applied to `(2 6)` and `(1 3 4)` with the test <. Two matches exist, from two to three and from two to four. Six matches neither element on the right, and one matches no element on the left. The result therefore contains one and six.

The implementation visits each required pair with the first list's operand first. Exclusive-or records the indices of all matching right operands. Other operations can stop on the first match for a particular left operand. Swapping the lists to obtain the other half of the difference would reverse the predicate. Replacing the scan with a hash-based set would require an equivalence relation that this operation does not assume.

A separate fault appeared in the reference program. It sorted the result of UNION destructively and then reused the inputs to compute INTERSECTION. [UNION can share structure with its inputs](https://www.lispworks.com/documentation/HyperSpec/Body/f_unionc.htm). On SBCL the next intersection unexpectedly contained six, four and two. Sorting a copy of the result restored the intended experiment. The two implementations could legitimately choose different degrees of sharing. The observer needed to respect that freedom.

## A controlled measurement of table sizing

An application may know how many keys it will insert before it begins. The standard external symbol population supplies 978 real keys with varying spellings. The experiment compared the default capacity with an explicit size of 978. Both policies used the same symbol words in a single world. Reconstructing the world between policies could have changed the identity hashes and confounded the comparison.

Each measured lifecycle constructed a new table, inserted all keys, read them, replaced the values through equivalent probes, read the updated entries, removed them and checked every absence. EQ and EQL used the same symbols as probes. EQUAL used separately allocated strings with the same characters. EQUALP used separately allocated lowercase versions. Each lookup verified both its value and its presence flag.

For a population of $n$ keys the first values run from zero through $n-1$ and the replacements from $n$ through $2n-1$. The checksum of the two scans is $n(2n-1)$. For these inputs the checksum is 1,911,990. All 32 measured lifecycles agreed. Occupancy inspection occurred in warm-up runs. The timed region includes calls through the machine and the assertions that check them.

Gate request `r7031` used the timing scheduler on uu. After warm-up, the two policies and four tests ran in forward and reverse order twice. The table gives median milliseconds, followed by the full observed range in parentheses.

| Test | Default | With size hint |
|---|---:|---:|
| EQ | 11.136 (10.803–15.940) | 10.964 (10.709–15.944) |
| EQL | 12.344 (12.287–15.440) | 12.040 (11.399–15.420) |
| EQUAL | 42.720 (40.544–49.158) | 40.905 (40.512–41.371) |
| EQUALP | 69.576 (68.027–69.889) | 68.719 (67.616–69.527) |

The default policy grew ten times and ended with 1,024 buckets. The explicit hint avoided all ten growth operations and retained 978 buckets. Lisp heap allocations fell from 992 to 982. The longest observed chain contained five entries in every case. No collection occurred inside the timed region.

The result establishes the allocation effect for this population. It does not establish a reliable improvement in elapsed time. All four ranges overlap. These samples also say little about workloads with high deletion rates, a large proportion of cyclic keys or frequent collections. The default remains small. A caller with an accurate population estimate can reserve the storage explicitly.

An independent growth test found a more important issue. With a threshold rounded down to zero, inserting one key into an empty table could cause growth on every insertion and removal cycle. A program retaining at most one association could continually enlarge its table. The reservation routine now handles zero occupancy separately. A regression checks the size during repeated churn.

## How to interpret the qualification evidence

There are three distinct sources of evidence. The application tests exercise deliberately constructed programs and representation invariants. The focused SBCL comparisons examine particular semantic decisions, including the file-loading example. The reviewed archive run tests independently captured source expressions with their own expected results. Only the final category contributes to the cumulative count of matched registrations.

The package visibility model exercised 96 operation orderings. The hash-table checks compared 1,444 ordered key and test combinations. The type experiment formed all ordered pairs from 119 specifiers. Among the resulting 14,161 queries, 1,709 returned yes, 10,514 returned no and 1,938 returned unknown. All 10,404 pairs in the mandatory subset of that matrix had definite answers. The experiment also checked 54 concrete witnesses and 16,500 composed positive relations. A finite matrix is useful for discovering contradictions. It cannot prove completeness for arbitrary type expressions.

The four archive chapters contain 2,429 registrations. The runner identified 2,193 original source forms. It executed 1,954 reviewed bodies. The following counts separate agreement with the external reference from agreement with declared upstream expectations alone.

| Chapter | Executed | Paired with SBCL | Upstream only |
|---|---:|---:|---:|
| Symbols | 1,113 | 1,112 | 1 |
| Packages | 305 | 304 | 1 |
| Hash tables | 118 | 117 | 1 |
| Types and classes | 418 | 414 | 4 |
| Total | 1,954 | 1,947 | 7 |

Three unpaired observations involve empty vectors whose element type is NIL. The [definition of STRING](https://www.lispworks.com/documentation/HyperSpec/Body/t_string.htm) includes vector types whose element type is a subtype of CHARACTER. The empty type meets that condition. A vector with zero active elements can supply the empty string without ever reading an element. Earlier comparisons in the array work followed the observed SBCL behavior. Two of those supplemental probes now retain the disagreement explicitly. The other four unpaired archive cases examine the identity of copied lists and strings in EQL and MEMBER type specifiers.

A result is meaningful only when the required definitions are present. Seventeen type tests depended on class declarations earlier in their source file. Eight of their initial answers agreed even without those classes. Removing the entire group from the eligible set was necessary to avoid credit for a missing fixture. These cases belong with [[CTK-CL-015]].

There is also substantial concentration in the symbol chapter. A single helper underlies 978 name and property checks. It uses a TAGBODY implementation of the upstream property walk until the full LOOP library is available. The runner checks for a missing export, an invisible property and two visible indicators in order. Those controls show that the checker can discriminate the relevant cases. Passing the name check for a standard function does not demonstrate that its definition is callable.

Of the 1,947 paired observations, 51 had already been counted. The earlier total was 5,756. The new union therefore contains **7,652 distinct paired matches among 21,829 registrations**. Registration frequency and implementation difficulty are unrelated. This fraction should not be extrapolated to a completion date.

## Reproducing the investigation

The working directory for the ticket is `ttmp/2026/12/15/CTK-CL-014B--common-lisp-symbols-packages-hash-tables-and-types/` in `compiler-toolkit`. The code changes through `730404f` implement the shared selection and control forms. Commit `96eda10` corrects the dynamic reader fixture. Commit `e4fa969` records the reviewed source ledger, reference program and runner.

- The implementation files are under `apps/common-lisp/src/world/`. Begin with `session.ts` and `machine.ts` for phase and lifetime boundaries. Read `world.ts`, `packages.ts` and `package-macros.ts` together for name resolution and mutation.
- For equality, follow a GETHASH call from `hash-tables.ts` to `table-storage.ts`, `hashing.ts` and `equality.ts`. The cursor and collision logic are independently testable.
- For types, start with `type-operators.ts` and follow the normalized representation into `types.ts`, `type-ranges.ts` and `type-proof.ts`. See `condition-classes.ts` for a client of both containment and membership.
- In the ticket, `scripts/01-reference.mjs` exercises 21 observations after either evaluation or file loading. `scripts/03-measure.mjs` and `sources/03-hash-lifecycle.csv` contain the timing protocol and results. `scripts/40-review.py` and `scripts/40-ansi-identity.mjs` define the source selection. `sources/40-results.tsv` and `sources/40-outside.tsv` account for every registration in the four chapters.

The combined replay in `scripts/05-replay.sh` passed all 28 items in `r7033`. The first full checkpoint exposed the reader fixture problem. The corrected checkpoint `r7068` passed 186 items, including 169 newly run and 17 already proved. The Common Lisp application passed 440 tests per checking mode on both native hosts. The x86-64 Workbench consumer passed 56 per mode.

The next implementation, [[CTK-CL-014C]], adds stream identities, pathname operations and formatted output. It has to preserve the same distinction between names and live objects. A dynamic output binding can change the destination during a callback. A stream can remain reachable after it is closed. A pathname can be compared structurally even when no file is open. Each operation needs a precise rule for identity, lifetime and the time at which it resolves a dynamic value.
