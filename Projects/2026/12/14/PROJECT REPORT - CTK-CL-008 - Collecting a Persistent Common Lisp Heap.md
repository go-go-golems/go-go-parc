---
title: "Collecting a Persistent Common Lisp Heap"
aliases:
  - CTK-CL-008
  - Compiler Toolkit Common Lisp Heap
tags:
  - article
  - compiler-toolkit
  - common-lisp
  - garbage-collection
  - typescript
status: active
type: article
created: 2026-12-14
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Collecting a Persistent Common Lisp Heap

Suppose a Lisp variable contains a pair. Its first field holds the string `"A"` and its second field points back to the pair. Repeated evaluations can read the variable, change the string and follow the cycle. When the last path from a live variable to the pair is removed, both objects become candidates for reclamation. This example lets us specify object identity, reachability and storage reuse separately, then check all three against the Common Lisp implementation in Compiler Toolkit.

A **heap** is the storage for objects whose lifetimes can extend beyond the function that constructed them. The Lisp runtime keeps one heap per executing world. A **collector** recovers storage from objects that are no longer needed. A **root** is a value held outside that storage which the collector must preserve. A **strong reference** is a field that keeps its target alive as long as its owner remains reachable. A heap object is **reachable** if a root refers to it directly or through a sequence of strong references. The set of reachable objects determines which storage the collector can reuse. The object can move to a different storage location while retaining its identity.

> [!summary]
> - A stable handle identifies each allocated object. The collector can move the object by changing a single table entry.
> - A TypeScript local holding a handle keeps an object alive only when the runtime publishes it as a root or another live object refers to it.
> - A test converting 256 cells into a list reclaimed the same 512 words in all three runs. Changing when collection occurred changed the amount of data moved by a factor of up to 212.5.

## 1. Tracking one pair through a collection

A Lisp **word** occupies 64 bits. TypeScript code holds it as a `bigint`. The runtime encodes some values directly in the word. The integer 21, for example, becomes the even word `42n`. The empty list, NIL, is the symbol word `1n`. A reference to a pair or string carries a **handle**, a word that identifies an entry in a table owned by the heap.

The following example reproduces the first test in `apps/common-lisp/test/heap.test.ts`. A **cell** holds one mutable value. The example deliberately loses the handle to the first cell so it can demonstrate movement on the next collection. A pair has two indexed fields, traditionally named car and cdr.

```ts
import { Heap } from '@go-go-golems/ctk-common-lisp'
import type { Word } from '@go-go-golems/ctk-common-lisp'

const h = new Heap({ initialWords: 7, verify: true })
h.allocate('cell', [42n])
const pair = h.cons(1n, 1n)
const name = h.string('A')
h.set(pair, 0, name).set(pair, 1, pair)
const release = h.roots(() => [pair, pair])
const stats = h.collect()
```

The heap stores objects consecutively in an **arena**, a `BigInt64Array`. One header word stores the object's handle. Its payload follows immediately. The cell occupies two words, the pair three and the string two. The seven-word arena therefore holds all three allocations without triggering an earlier collection. Two external references name the same pair, which also points to itself.

```mermaid
flowchart LR
  A["First root"] --> P["Pair P"]
  B["Second root"] --> P
  P -->|car| S["String A"]
  P -->|cdr| P
  C["Cell holding 21"]
  style C fill:#fce0dc,stroke:#933,color:#222
  style P fill:#d7eee8,stroke:#276,color:#222
```

The collector first discovers P. Repeated references add no new work once P has been marked. Visiting the car discovers the string. No strong path reaches the cell. The collector then moves the two survivors toward the start of the arena.

| Object | Original word indices | Final word indices | Payload |
| --- | --- | --- | --- |
| Cell | 0–1 | Freed | Encoded integer 21 |
| Pair P | 2–4 | 0–2 | String handle, P |
| String | 5–6 | 3–4 | Character A |

The first move overlaps the old range at index 2. The implementation uses `copyWithin` to preserve this value during the move. The table entry for P now records offset zero. Calling `h.get(pair, 0)` looks up this entry and reads the word at the new offset plus one, skipping the header. Every stored copy of P, including its cdr, still identifies the same object. The test checks that five words moved, two words were reclaimed and the cycle still resolves to the original handle.

Calling `release()` removes the external references. The next collection frees the pair and the string even though the pair points to itself. If a later allocation reuses the same offsets, it gets a fresh handle. Attempting to dereference the old one reports `unknown heap handle`.

## 2. Publishing the right words

The heap can enumerate its arena and the roots supplied by the application. It has no access to the local variables of an arbitrary TypeScript function. This creates a specific hazard during argument evaluation.

```ts
const h = new Heap({ stress: true })
const left = h.string('left')
const right = h.string('right')
h.cons(left, right)
```

Stress mode collects before each allocation. The second string allocation sees no registered root for `left` and reclaims it. The call to `cons` then encounters a stale handle. Writing both string constructors inline as arguments to `cons` would produce exactly the same evaluation order.

A temporary scope provides a way to retain each value as soon as it is produced. A persistent root provider can take over responsibility for the result before the scope exits.

```ts
const constants = new Map<string, Word>()
const detach = h.roots(() => constants.values())

h.scope(keep => {
  const left = keep(h.string('left'))
  const right = keep(h.string('right'))
  constants.set('names', h.cons(left, right))
})

h.collect()
```

The heap invokes the registered provider during collection to obtain the current values of the map. Calling `detach()` removes that registration. The temporary scope uses the same registration mechanism and releases its own roots in a `finally` block. If `cons` itself needs to collect, allocation protects the two words it has already received.

These lifetimes appear at several points in the implementation. `Reader.read` in `apps/common-lisp/src/world/reader.ts` registers the values of the current input form. Closing the reader removes the registration. `World` in `world.ts` publishes the contents of bound definition cells and offers `retain` for code that needs ownership beyond the next operation. A compiler retaining only a literal from a form must arrange its own root before the reader releases that form.

## 3. What makes the collector precise?

A word whose bits resemble a handle can be part of an ordinary number. Following every such bit pattern would retain unreachable objects and could also produce lookups for handles that never existed. The runtime therefore interprets fields according to their declared layout.

The low bits identify the word category. An even word represents a signed integer shifted left once, giving the integer range $-2^{62}$ through $2^{62}-1$. The two low bits `01` identify symbols. A character has low nibble 11. The remaining low nibbles 3, 7 and 15 identify pairs, strings and other allocated objects respectively. Heap handles use an increasing serial shared by the heaps in the module. Four tag bits and a zero sign bit leave 59 bits for the serial.

The table entry contains the offset, length and object kind. The `layouts` declaration in `apps/common-lisp/src/world/heap.ts` specifies the first field that can carry strong references. Every later field in the object follows the same rule. This works because the implementation places a closure's code number before its captured values.

| Kind | Fields followed during tracing |
| --- | --- |
| Pair, cell, record and vector | All fields are tagged values. |
| Closure | The collector skips the fixnum code identifier at index zero and visits the captures. |
| Ratio and complex number | Both components can refer to other numeric objects. |
| Multiword integer and float | Raw numeric words have no outgoing references. |
| String and bit vector | Only characters or encoded bits can occur in the payload. |
| Weak reference | Its referent does not participate in strong reachability. |

A test constructs the number `(1n << 64n) | pair`. This value needs multiple 64-bit units, called **limbs**. Its least significant limb contains exactly the pair's handle. Only the number is rooted. After collection the test checks that the number still decodes exactly and the pair has disappeared. The same distinction applies during allocation, since a raw limb must never become a temporary root merely because it is being copied into the arena.

### Exact values across several allocations

A ratio uses two tagged words. Constructing it can require three allocations when both reduced components need multiple limbs. The implementation divides the numerator and denominator by their greatest common divisor and makes the denominator positive. A denominator of one yields an integer. Otherwise it protects the numerator while allocating the denominator and protects both components during allocation of the ratio.

When one component of a complex number is floating-point, both components must use the common floating format. Converting an exact ratio through a JavaScript number first can lose information. Consider the rational value

$$
x = (2^{100} + 2^{76} + 1) / 2^{100} = 1 + 2^{-24} + 2^{-100}.
$$

The nearest binary32 values on either side are $1$ and $1 + 2^{-23}$. The value lies just above their midpoint. Rounding first to binary64 loses the last term and yields the midpoint exactly. A second rounding to binary32 chooses the lower even significand. Direct rounding must choose the upper neighbor.

The function `rounded` first obtains a binary exponent from the bit lengths of the numerator and denominator and adjusts it by comparing their magnitudes. It chooses the scale of one representable step, accounting for the minimum spacing near zero. Integer division at that scale gives a quotient and remainder. Twice the remainder determines whether the value is below, above or exactly on the midpoint. At equality the quotient's low bit resolves the tie. The rounded significand now fits in the host number. A test checks this example, the exact midpoint, values near zero and a ratio with both components larger than the largest finite binary64 integer.

## 4. Marking, weak references and compaction

The collector's work begins with the current roots and the arguments of the pending allocation. An insertion-ordered Set records every newly discovered object once. JavaScript Set iteration visits entries added during traversal, so the same structure also holds the work that remains to be processed.

```text
live = handles from current roots and pending tagged arguments
for each handle in live, including newly added entries:
    read the corresponding table entry
    for each strong field:
        add its handle to live if it refers to a heap object

write = 0
for each table entry in allocation order:
    if its handle is absent from live:
        remove that table entry
        continue
    if it is weak and its allocated target is absent from live:
        store NIL as the target
    copy the header and payload to write if the offset changed
    set the entry's offset to write
    advance write by one plus the payload length
```

Marking must finish before deciding whether a weak target survives. A weak reference can be visited before another object that strongly refers to its target. The weak-reference test constructs exactly this case. After the strong path is removed the next collection clears the weak field, even though its former target points to itself.

The slide relies on an ordering invariant. Objects are appended in table insertion order. Deleting records and updating survivor offsets preserves that order. When an object is visited, the total length of all preceding survivors cannot exceed the old length of all preceding objects. Its destination starts at or below its old offset and never overlaps a later object. Sorting by offset is unnecessary.

A verifier checks that the table describes consecutive objects, headers match their handles, fields respect the layout and the final boundary matches the recorded word count. Disabling the weak-field clearing branch deliberately produced the following diagnostic in both test modes on tree `41fda0a7b59b09e5`.

```text
weak reachability is decided only after all strong paths are traversed: unknown heap handle
```

The verifier encountered a stale handle in the surviving weak object immediately after the slide. The same early integration run also reported missing reader and world modules under development. All these failures were absent after restoring the branch and integrating those files.

### Code metadata outside the arena

A virtual machine can keep compiled code in a host map indexed by a Lisp vector of constants. If two closures share that vector, removing one closure must still leave the other able to read those constants. Registering every map key as a root would retain the code forever.

The `alive` query checks whether the table still contains an allocated handle. The VM can discard entries for absent keys after each collection. A newly unreachable object may remain allocated until collection runs, so this query cannot predict which objects the next collection will reclaim. The heap test exercises both sides of the transition with two closures, one vector and a literal. Executing frames must independently publish any vectors they still require.

## 5. Measuring the cost of a collection schedule

A controlled experiment converts a table of cells into a list containing every unsigned byte value. Each of the 256 cells occupies two words. The program drops each old cell immediately before allocating a three-word pair with the same value. The resulting list occupies 768 words. The implementation validates all 256 decoded list elements under each schedule.

The first arena holds all allocations, including garbage, until a final collection. Its capacity is 256 × (2 + 3) = 1,280 words. The second arena has room for exactly the finished list and collects when the next allocation would overflow it. The third has the same capacity and collects before every allocation. All schedules include an explicit final collection.

| Schedule | Capacity in words | Collections | Reclaimed words | Moved words |
| --- | ---: | ---: | ---: | ---: |
| Deferred | 1,280 | 1 | 512 | 768 |
| Bounded | 768 | 13 | 512 | 8,690 |
| Stress | 768 | 513 | 512 | 163,200 |

The stress result can be derived from the program. When the next pair has index i, counting from zero, the dropped cell leaves a gap before 255 − i remaining cells and i already constructed pairs. The slide therefore moves 2 × (255 − i) + 3 × i words. Summing from zero to 255 gives 163,200. Deferred collection moves each surviving pair only once.

Reducing arena capacity by 40 percent increased relocation work by a factor of about 11.3 even with ordinary pressure-triggered collection. Stress multiplied it by 212.5 relative to deferred collection. These counts measure words moved during compaction. They exclude tracing, arena growth, host memory overhead and elapsed execution time. The result establishes a workload where the smallest feasible arena has a substantial cost. It does not establish a universal choice of initial capacity.

## 6. What the evidence covers

The graph tests enumerate all nine possible directed edges among three objects, including self-edges. Each of the 512 resulting graphs is tested with all eight root subsets. Two expansions of each root subset suffice to compute expected reachability because a shortest simple path between three vertices has at most two edges. This independent calculation checks every surviving field, every missing object and the storage count in all 4,096 cases. A separate list containing every unsigned 16-bit value checks traversal through 65,536 pairs without host recursion.

The narrowed local x64 gate on tree `be590646c7d5ec2f` passed 21 requested items. The Common Lisp suite ran 158 tests with toolkit checks disabled and 158 with checks enabled. The 14 heap tests and the application's TypeScript check passed. The request excluded AArch64 and unrelated toolkit work. The command from the repository root was

```sh
npm run -s gate -- test --here --base 6c90fb0 \
  --suites test/apps/common-lisp,typecheck/apps/common-lisp --no-supersede
```

The source repository is `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. Ticket `ttmp/2026/12/14/CTK-CL-008--precise-common-lisp-heap-and-collection` contains the design guide and the captured evidence. `sources/weak-fault.txt` records the injected defect. `sources/heap-evidence.txt` preserves the schedule counters in both modes. `sources/metadata.txt` records the gate verdict after the membership query was added.

The implementation covers a synchronous host runtime. Persistence here means retaining objects between operations on one world in memory. The existing generated image in `apps/common-lisp/src/atoms.ts` uses tagged byte addresses in linear memory. A stable host handle cannot be dereferenced as one of those addresses. Generated code introduces a further requirement. A compiler must identify every live reference across a call that can collect and make those references visible to the runtime. The existing analysis in `packages/mid/src/opt/gcroots.ts` addresses generated frame liveness. Connecting its output to this heap requires a separate integration test in which a value survives an actual collecting call and remains accessible after the frame resumes.
