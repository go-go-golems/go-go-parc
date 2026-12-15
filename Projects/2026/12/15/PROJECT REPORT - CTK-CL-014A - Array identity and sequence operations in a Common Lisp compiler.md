---
title: Array identity and sequence operations in a Common Lisp compiler
aliases: [CTK-CL-014A]
tags: [article, project, compiler-toolkit, common-lisp, arrays, sequences, memory-management]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Array identity and sequence operations in a Common Lisp compiler

A Common Lisp vector with four elements can have a length of two. A write to its fourth element can change a different array. Adjusting that other array can move the storage without changing the identity of either object. These properties determine what a compiler may assume about a vector access.

Consider this expression in the compiler toolkit's interactive Common Lisp implementation.

```lisp
(let* ((base (make-array 6 :initial-contents '(10 20 30 40 50 60)
                           :adjustable t))
       (v (make-array 4 :displaced-to base
                        :displaced-index-offset 1
                        :fill-pointer 2)))
  (setf (aref v 3) 90)
  (values (length v) (array-total-size v)
          (elt v 1) (aref base 4)
          (vector-push 70 v) (length v)))
```

The values returned, in order, are **2, 4, 30, 90, 2 and 3**. Each result describes a different part of the same computation. The first and last values record a change in the length of `v`. The second records its capacity. The third reads an active element. The fourth observes the earlier write through the other reference. The fifth identifies the position where a push has just stored a new element.

CTK-CL-014A added ranked arrays, displacement, adjustment, fill pointers and sequence algorithms to the persistent Lisp machine. The implementation reached 3,679 matching results in the array and sequence chapters of the pinned ANSI test suite. A separate measurement on the x86-64 timing host found that reading a million elements through two displaced views still took more than twice as long as reading the adjustable owner. Understanding both results requires following the definitions through the compiler, the heap and the observation code.

## Array shape and active length

An array has a **rank**, the number of dimensions. Its shape is the ordered sequence of dimension lengths. If an array has rank $r$ and dimensions $d_0,\dots,d_{r-1}$, its total number of elements is

$$
N = \prod_{j=0}^{r-1} d_j.
$$

The product over zero dimensions is one. A rank-zero array contains one value, selected with no subscripts. A rank-three array of shape $(2,0,0)$ contains no values. Both examples are useful tests of an array implementation. An implementation that infers the rank from a flattened buffer cannot distinguish all empty shapes. An implementation that initializes the product to zero loses every scalar array.

A **vector** has rank one. The dimension gives the number of physical positions that can be indexed. A vector may also have a **fill pointer** whose value $p$ is in the closed interval from zero to the dimension. In that case the active positions are the half-open interval $[0,p)$. Without a fill pointer the entire vector is active. This definition applies to general vectors, strings and bit vectors.

In the opening program, the displacement of one means that position $i$ of `v` uses position $i+1$ of `base`. The active positions of `v` initially have indices 0 and 1.

| Owner index | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---:|---:|---:|---:|---:|---:|
| View index | | 0 | 1 | 2 | 3 | |
| Initial owner | 10 | 20 | 30 | 40 | 50 | 60 |
| After SETF | 10 | 20 | 30 | 40 | 90 | 60 |
| After VECTOR-PUSH | 10 | 20 | 30 | 70 | 90 | 60 |

The [array accessor](https://www.lispworks.com/documentation/HyperSpec/Body/f_aref.htm) can address view position 3 while the fill pointer remains 2. The [push operation](https://www.lispworks.com/documentation/HyperSpec/Body/f_vec_ps.htm) writes to position 2 and increments the pointer. It returns the old position. There are now three active elements. Position 3, holding 90, remains available through `aref`.

A primitive must select a bound before resolving an address. The choice has consequences beyond indexing.

| Operation | Observable extent |
|---|---|
| `AREF`, `ROW-MAJOR-AREF`, `BIT` and `CHAR` | The declared shape |
| `TYPEP` against a vector with an explicit size | The physical dimension |
| `ELT`, `LENGTH`, `COPY-SEQ` and ordinary iteration | The active length |
| `MAP-INTO` | Destination capacity and active input lengths |
| Bit-array Boolean functions | Every position in the shape |
| String comparison and vector comparison by `EQUALP` in this implementation | The active elements |
| Garbage collection and compiled literal capture | All reachable storage, including inactive elements |

This last distinction is essential. A program may lower the fill pointer, allow a collection to take place and then retrieve the old element with `aref`. The old value is still reachable.

## From a place to a store

The interactive compiler reads a source expression into an occurrence tree. An occurrence pairs a Lisp value with a source range and child occurrences. Macro expansion and lexical resolution transform the tree into the compiler's analyzed expression representation, Core. The bytecode compiler selects instructions for Core operations and verifies their operand and control flow. A `Machine` runs those instructions in a `World` containing the symbol definitions and the heap.

```mermaid
flowchart TD
    A["Reader and occurrences"] --> B["Macro expansion and place expansion"]
    B --> C["Lexical resolution and Core"]
    C --> D["Verified bytecode"]
    D --> E["Active Machine"]
    E --> F["Ordinary array procedures"]
    E --> G["Sequence procedures"]
    G -->|"Lisp callback"| E
    G --> H["Logical row-major access"]
    F --> H
    H --> I["Heap handles and storage"]
```

A **place** is a form whose location can be read and assigned. The assignment in the opening example calls the mechanism developed in [[CTK-CL-012]]. The expansion must preserve evaluation order even when every argument has side effects. Consider a more explicit case.

```lisp
(setf (aref (choose-array) (next-row) (next-column))
      (compute-value))
```

The relevant expansion is equivalent to the following pseudocode. Each temporary represents a distinct lexical binding.

```text
array  = choose-array()
row    = next-row()
column = next-column()
value  = compute-value()
return invoke(function named (SETF AREF), value, array, row, column)
```

The writer receives the value first even though the source program evaluates the value last. The distinction prevents a compiler from evaluating `compute-value` before the subscripts. The same function identity must also be available to a program that obtains `#'(setf aref)` and calls it indirectly.

The existing place protocol already represented these bindings. The missing part was the ordinary procedure that accepted every valid number of subscripts. In `src/world/arrays.ts`, `installAccessors` now registers corresponding readers and writers together. The machine translates a registration such as `SETF:AREF` into the internal symbol for the compound function name. Rank-zero access requires one argument to the reader and two to the writer. The shape determines the remaining arity.

No new bytecode instruction is necessary. This decision keeps array identity and the semantics of calls in one execution path. A later native specialization can replace a call when the optimizer can prove the required conditions. The bytecode implementation establishes the behavior to preserve.

## The addressing calculation

Common Lisp uses row-major order. For a valid subscript tuple $s_0,\dots,s_{r-1}$, the final position is

$$
i = \sum_{j=0}^{r-1} s_j \prod_{k=j+1}^{r-1} d_k.
$$

The runtime evaluates this expression without allocating a stride vector. Each multiplication incorporates the next dimension.

```text
i = 0
for every dimension d and subscript s in order:
    check 0 <= s < d
    i = i * d + s
return i
```

For shape $(2,3)$ and subscripts $(1,2)$, the intermediate positions are 1 and 5. A bounds check on the final position alone would admit $(0,3)$ as position 3. That position belongs to $(1,0)$, a different coordinate. Every subscript therefore has to be checked against its own axis.

The runtime introduced in [[CTK-CL-014]] supports integers larger than the host's exact floating-point integer range. `bounds.ts` compares the mathematical integer with the implementation limit before conversion to a host index. Construction checks all dimensions even if one dimension is zero. It computes their product using exact integers. This permits large prefixes followed by an empty axis without introducing a spurious overflow into the total.

The rank limit is exclusive and equals 256, following the existing bound on nested reader structure. The exclusive dimension and total-size limits are both `0x1ffffffe`. The previous string storage format already accounted for one header and alignment in an unsigned 32-bit byte space with eight bytes per tagged word. The common limit preserves that representation across element kinds. A session's configured heap budget can be smaller. A valid dimension alone does not establish that enough memory is available.

## Physical representation and the collector

An immediate Lisp value or an object reference fits in a signed 64-bit `Word`. A heap object has a stable handle. The heap table translates that handle into a kind, an offset and a length in the current arena. Moving a payload during collection changes the table entry. A value stored in a Lisp variable continues to name the same object.

Simple one-dimensional arrays already had direct representations. A general vector stores tagged words and the collector follows every element. A string stores immediate characters. A bit vector stores the tagged integer values zero and one. This implementation gives each bit a word. Compact bit packing remains a potential change to the leaf representation.

Other shapes and capabilities require a descriptor. Its heap kind is `array`. Every position contains a tagged word, including the flags and dimensions. A distinct kind prevents the nominal type service from treating a descriptor as a class instance whose first slot names its class.

```mermaid
flowchart LR
    V["V<br/>dimension 4<br/>fill 2<br/>offset 1"] -->|"immediate target"| B["BASE<br/>adjustable<br/>dimension 6"]
    B -->|"owned storage"| S["Simple vector<br/>10 20 30 40 50 60"]
    T["Heap table"] -->|"stable handles"| V
    T --> B
    T --> S
```

The descriptor contains the target, an element code, flags, an offset, the fill-pointer word or NIL, and the inline dimensions. Adjustment preserves rank, so the dimension fields always fit in the original descriptor. The public metadata function returns detached dimensions. Mutating the returned host array cannot change the shape of the Lisp object.

For an undisplaced descriptor the target identifies its private storage. For a displaced descriptor the target identifies the immediate logical array. [ARRAY-DISPLACEMENT](https://www.lispworks.com/documentation/HyperSpec/Body/f_ar_dis.htm) must recover that second relationship. A view of a view can have its own offset. Keeping only the sum and the final storage handle would discard the intermediate identity.

The access procedure therefore visits the current chain. It checks the position, adds the current relative offset and obtains the next target. At the direct leaf it performs an indexed heap operation. There is a second reason to preserve this indirection. Adjusting an owner can replace its private storage. The old leaf can remain a perfectly valid heap object while no longer containing the elements of the owner.

## Preserving coordinates during adjustment

The phrase “preserve the old contents” needs a precise definition when a dimension changes. For the [ADJUST-ARRAY](https://www.lispworks.com/documentation/HyperSpec/Body/f_adjust.htm) operation with retained contents and fresh storage, the retained positions are tuples valid in both shapes. For each axis $j$ the retained indices are

$$
0 \leq s_j < \min(d^{old}_j,d^{new}_j).
$$

Change a two by three matrix to a two by two matrix. The materialized values in row-major order are initially `A B C D E F`.

```text
source                 destination
(0,0) A    (0,1) B     (0,0) A    (0,1) B
(0,2) C                discarded column

(1,0) D    (1,1) E     (1,0) D    (1,1) E
(1,2) F                discarded column

source offsets 0,1     destination offsets 0,1
source offsets 3,4     destination offsets 2,3
```

A prefix of four elements would give `A B C D`. The correct result is `A B D E`. Both candidates have the same length and element type. A test that checks only the dimensions and the first row misses the defect.

The function `retain` evaluates the two linearization formulas together. For every common prefix of coordinates, it computes the next starting position with the corresponding dimension in each shape. The last axis is contiguous. The heap can transfer the resulting span with one operation.

```text
copy(axis, oldPrefix, newPrefix):
    width = minimum(oldDimension[axis], newDimension[axis])
    start = oldPrefix * oldDimension[axis]
    destination = newPrefix * newDimension[axis]
    if axis is the last:
        heap.copyStorage(source, offset + start, target, destination, width)
        return
    for k in [0,width):
        copy(axis + 1, start + k, destination + k)
```

There are two special cases. An empty extent requires no transfer. A scalar has no final axis, so the implementation transfers one element directly. The allocator initializes fresh storage before retention. The constructor then fills in the descriptor. An adjustable object keeps its original handle. A caller adjusting an arbitrary array must use the returned object.

The interval between resolving the old array and completing the copy contains no call into Lisp and no Lisp heap allocation. A stable source handle and offset suffice for that interval. The heap checks the storage kinds and ranges, translates handles through the current table and performs `BigInt64Array.copyWithin` on its own arena. The array operation has no direct access to the arena. This division places the byte layout and the bounds checks under one owner.

## Sequence algorithms and calls into Lisp

The sequence interface in `sequences.ts` represents both a finite proper list and a rank-one array. A list has a linear chain of cons cells. The procedure walks the chain once and records the cells in order. Repeated indexing, reverse scans and updates then use an array of handles. This choice costs $O(n)$ temporary host references on a list of length $n$. A forward traversal that never revisits an element could use less memory.

A vector retains its logical handle. Reads and writes resolve the current owner. An instruction to process the next element can follow a Lisp call which changed that owner. In particular a predicate can invoke `adjust-array`, trigger a collection or leave by a nonlocal transfer. Treating the source and destination as two host buffers for the entire traversal would be unsound.

Three examples illustrate the resulting implementation rules.

### Selecting the correct extent

For [MAP-INTO](https://www.lispworks.com/documentation/HyperSpec/Body/f_map_in.htm), let $C$ be the destination capacity and $L_i$ the active length of input $i$. The number of produced elements is

$$
m = \min(\{C\} \cup \{L_i\}).
$$

With no input sequences the function receives no arguments and runs once per destination slot. A destination with a fill pointer of zero can therefore receive an entire collection. When the destination is also an input, its active length participates in the minimum.

```text
m = destination.capacity
for each input:
    m = minimum(m, input.length)
for index in [0,m):
    arguments = read each input at index
    value = primary value of calling function with arguments
    destination.write(index, value)
if destination has a fill pointer:
    destination.fillPointer = m
return destination
```

Each callback is a nested `Machine.call`. This preserves the caller's dynamic bindings, handlers and nonlocal control targets. The first return value is selected by the operation. An empty return packet supplies NIL. A different sequence function, `SOME`, can terminate immediately with a non-NIL value. Returning a Boolean in its place would lose information.

### Handling aliases

Two different displaced vectors can select overlapping parts of the same storage. In `REPLACE`, a forward copy to a higher index can overwrite the value required for the next read. Checking whether the arguments are EQ catches only one instance of the problem. The current procedure collects exactly the selected source words before beginning the writes. The same routine implements assignment to `SUBSEQ`, with a different return value for the writer.

The temporary buffer costs $O(k)$ for $k$ copied elements. In a future optimization a proven common leaf with known offsets could select a safe traversal direction. The preconditions would have to exclude any change of owner while the offsets are in use.

### Protecting callback results

A host variable holding a Lisp word does not register that word as a garbage collection root. A key function can allocate a new list and return it. Computing a second key can allocate enough to trigger a collection before the first key is compared. Both projected keys must remain reachable throughout the comparison.

The [MERGE contract](https://www.lispworks.com/documentation/HyperSpec/Body/f_merge.htm) provides a useful exercise in this rule. Given two candidates, the implementation obtains their projections and asks whether the left precedes the right. If necessary it asks whether the right precedes the left. With neither relation true, the left takes precedence. This preserves the order of ties.

```text
within a temporary root scope:
    protect the right element
    leftKey = protect(project(left))
    rightKey = protect(project(right))
    if predicate(leftKey, rightKey): choose left
    if predicate(rightKey, leftKey): choose right
    choose left
```

An early implementation tested only the reverse direction. The observed SBCL predicate traces used that same shortcut. Both versions returned the expected sorted examples. Recording the actual argument pairs exposed a difference between the shortcut and the specified argument order. The final implementation follows the operation's stated comparison order and includes a test with allocating projections.

`REDUCE` has a different lifetime. Only the current accumulator must survive the next projection. A root provider enumerates its current value. A `finally` block releases that provider on every exit. The number of live accumulator roots is constant regardless of the number of elements. A separate test interrupts a traversal with a transfer to a handler in the calling machine.

The code does not promise rollback of a partially executed destructive operation. In one diagnostic a predicate left `DELETE-IF` on the second call. The toolkit still exposed `#(1 2 3)` while SBCL exposed `#(2 2 3)`. Both retained fill pointer 3. These temporary contents reflect the point at which each implementation performs its stores. The experiment is recorded separately from the required result comparisons.

## Reading and loading array constants

[Ranked array syntax](https://www.lispworks.com/documentation/HyperSpec/Body/02_dhl.htm) specifies a rank and nested contents. A reader can infer each extent by descending the first branch. That inference alone does not establish a rectangular shape. Every branch must contain the number of elements required at that dimension. The implementation uses the constructor's initial-contents traversal for this check.

There are two distinct resource questions. A shared row referenced many times can expand a short input into a large array. The reader charges implicit expansion to its existing per-form allowance. In the opposite direction, an array with zero total elements can describe an enormous number of empty rows. The printer accounts for those branches before emitting nested output.

A compiled unit must preserve more than the visible contents. It stores an object graph. During loading the unit allocates the identities and then reconnects the fields. A test in `test/unit.test.ts` uses an owner and two displaced views with a reference cycle through an inactive slot. Reading the visible elements after loading would be too weak a test. The test can observe which references are shared, access the inactive data and check that the graph survives collection in a fresh world.

## A measured change to the storage algorithm

The initial version constructed a detached description of the shape during repeated access and retained old values one at a time. Two changes followed. Commit `a05d2e1` made the descriptor size calculation work directly on the existing fields. Commit `3b8ca2c` introduced the checked storage transfer used by `retain`. The experiment compares the two changes together.

Each append batch starts with an empty adjustable vector and appends the integers from 0 through 1,023. The checksum is the sum $1024 \times 1023 / 2 = 523776$. Two policies reach the same final dimension. Extending by one requires copying the previous contents at every step. The total number of retained elements is the same sum, 523,776. Geometric growth copies $1 + 2 + 4 + \dots + 512 = 1023$ elements.

Each separate read batch scans 1,024 elements 1,024 times, giving a checksum of 536,346,624. These measurements exclude vector construction. One case reads an adjustable owner and another reads through two levels of displacement. Each case had one warm-up and two forward and reverse pairs on CPU 15 of uu under the Gate timing scheduler.

| Operation | Original median in ms | Revised median in ms | Original range in ms | Revised range in ms |
|---|---:|---:|---:|---:|
| Append with extension of one | 492.55 | 33.24 | 483.25–506.22 | 28.15–51.95 |
| Append with geometric extension | 3.82 | 2.39 | 3.12–5.62 | 1.94–3.88 |
| Read owner | 770.63 | 422.17 | 761.66–872.66 | 408.83–460.30 |
| Read displaced view | 2,181.17 | 988.13 | 2,149.74–2,186.98 | 972.17–1,004.12 |

The direct transfer improved the configuration with repeated copying substantially. Even after this change, appending with unit growth took about fourteen times the median time for geometric growth. The two ranges for geometric growth overlap. This experiment does not establish a reliable speed improvement for that case. It supports retaining geometric extension as the implementation's default.

The difference between a direct read and a read through views remains substantial. Each additional descriptor introduces more field accesses and address resolution. A compiler could hoist this work out of a loop containing only proven read operations. For an unknown call in the loop it would need to recompute the location or prove that the call cannot adjust a relevant array. These are useful conditions for a later optimization pass. The present experiment measures the storage procedures on one host. It provides no estimate for a future native compiler.

## Evaluating the evidence

An implementation can pass a value comparison and still lose aliasing, return the wrong number of values or retain a dead object. Several forms of observation cover different aspects of the implementation.

- A model indexed by tuples checked 170 adjustments, 518 writes and 482 reads. The model retained the intersection of coordinates. It was independent of the runtime's linearization formula.
- Sequence tests covered 330 pairs of ranges. The cases included empty intervals and reversed searches. Fresh allocations during callbacks stressed the root protocol.
- Fifteen small programs were compared with SBCL both through interactive evaluation and after separate compilation and loading. The observable packet includes the number of returned values. A sixteenth example taken from the application README subsequently passed the same checks on local x86-64 Gate.
- The reviewed upstream bodies exercise combinations that are tedious to reproduce in individual unit tests. Their identities, helper choices and exclusions appear in the ticket's review ledger.

The upstream array and sequence chapters contributed 4,643 registered names. Source verification succeeded for 4,402. Of these, 3,682 entered the comparison, and 3,679 matched. The three outstanding bodies use the `#P` pathname syntax scheduled for [[CTK-CL-014C]].

| Classification | Registrations |
|---|---:|
| Matched array results | 1,031 |
| Matched sequence results | 2,648 |
| Attempted with a remaining pathname dependency | 3 |
| Outside the comparison | 961 |
| Total | 4,643 |

The 961 include 461 directly dependent on `LOOP`, 241 missing verified source and one failure to obtain a reference observation. A test called `COPY-SEQ.19` attempts to copy an empty vector with element type NIL. A bounded rerun found the SBCL process still in `SB-KERNEL:VECTOR-SUBSEQ*`. The VM returned an empty NIL vector in a separate test. With no reference packet the registration remains outside the comparison.

Some successful observations depend on a documented specialization of a helper. The upstream macro `DO-SPECIAL-INTEGER-VECTORS` uses `LOOP` at expansion time to construct a fixed list of integer type specifiers. The SBCL runner expanded the original helper and verified all 64 positions against a saved literal. The toolkit used that literal and executed the original runtime iteration over fill state, adjustment, requested type and displacement. The 38 affected registrations exercised $38 \times 2 \times 2 \times 64 \times 2 = 19456$ combinations. Several requested types can upgrade to the same physical representation. These executions demonstrate neither 64 different representations nor general support for `LOOP`.

Other substitutions concern helper functions for condition checks. Twenty-six additional probes verified the offending destination and its missing fill pointer. The broad upstream check that some error occurred would have accepted unrelated errors. These focused controls strengthen the evidence without adding registrations to the count.

Earlier work had already matched 98 of the 3,679 names. Deduplication by registration therefore adds 3,581 to the prior 2,175, producing **5,756 distinct matches among 21,829 registrations**. The fraction measures the reviewed executable set, including the disclosed fixture changes. It cannot be interpreted as a percentage of implemented language semantics.

## Reproducing the study

The project is `compiler-toolkit` on the `ctk/common-lisp-world` branch. The paths below are relative to its root. Begin with the library code under `apps/common-lisp/src/world/`.

| Question | Files and entry points |
|---|---|
| How is an access checked? | `bounds.ts`, `arrays.ts` at `rowIndex`, `installAccessors` and `rowMajorRef` |
| What does the heap trace and move? | `heap.ts` at `filled` and `copyStorage`, `arrays.ts` at `build` and `retain` |
| Which procedures can invoke Lisp? | `sequences.ts` at `installSequenceCalls`, `machine.ts` at `call` |
| How is a type selected? | `types.ts` at `arrayType` and `arrayElement`, `sequences.ts` at `resultKind` |
| How are values compared and printed? | `array-text.ts`, `bit-arrays.ts`, `equality.ts`, `printer.ts` |
| How are literals reconstructed? | `reader.ts`, `unit.ts` and `apps/common-lisp/test/unit.test.ts` |

The ticket is `ttmp/2026/12/15/CTK-CL-014A--common-lisp-arrays-and-sequences/`. In its `scripts/` directory, `05-replay.sh` submits the combined evidence through Gate. The reviewed bodies are recorded in `sources/30-results.tsv`. The excluded names and individual reasons are in `sources/30-outside.tsv`. Read the technical note under `reference/` for the helper definitions and their scope. The timing suite uses `gate/91-array-timing.ts`, `scripts/03-measure.mjs` and `scripts/04-timing-report.py`. Raw observations and medians are under `sources/`.

Request `r6999` passed all 21 combined evidence items. Checkpoint `r7021` passed all 166 items. Each native host ran 391 Common Lisp tests in each checking mode. The x86-64 Workbench consumer ran 56 tests per mode. A final change exposed the array dispatch entry through readtable inspection. Request `r7027` repeated the two-host application tests and type check with all 149 items passing.

The next implementation in [[CTK-CL-014B]] has a direct dependency on this work. A table using EQUALP must locate equivalent keys even when their active contents reside in different array representations. Hashing an address or reading inactive storage could send equivalent keys to different buckets. The precise extent and equality decisions made here become requirements on every lookup in that table.
