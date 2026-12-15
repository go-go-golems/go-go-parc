---
title: When a Common Lisp closure needs a second heap object
aliases: [CTK-CL-RET1]
tags: [article, project, compiler-toolkit, common-lisp, allocation]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# When a Common Lisp closure needs a second heap object

Consider a local function that adds one to its argument. A program can call it before leaving the local scope, or it can return a second function that calls the first one later. In either case the local function must be available when the call occurs. The interesting storage question is whether the program also requires a separate object whose only field contains that function.

```lisp
(flet ((next (x) (1+ x)))
  (lambda () (next 4)))
```

In the initial bytecode machine, the returned function held a reference to a mutable cell. That cell held a reference to NEXT. After the first runtime review, the returned function holds the reference to NEXT directly. The escaped-closure experiment saves this result in a global variable and calls it in a later submission. The call produces 5 under both representations. The change eliminates one managed allocation and removes one memory access from lookup of that binding.

> [!summary]
> Creation order determines whether a local function binding needs a location before it has a value. Mutation determines whether several functions must share later writes. Escape alone establishes a lifetime requirement. These facts give different answers for FLET, LABELS and assigned variables.

## Identifying the owner of a location

The reader constructs a symbol for each accessible name and retains a separate occurrence for each source position. The resolver assigns a binding ID to each declaration. The ID distinguishes the local NEXT from another function of the same name. Every invocation of the enclosing code then creates an instance of the binding. The runtime chooses how to represent that instance.

The function object contains a code index, a reference to a vector of literals and the values needed from its lexical environment. This combination of code and saved environment is called a closure. Its identity is a stable handle. A cell is a separate managed object holding one mutable word. Both have a one-word header in the current heap. The cell occupies two words in total.

```mermaid
flowchart TD
    subgraph Initial
        A["Returned closure"] --> B["Mutable cell"]
        B --> C["NEXT closure"]
    end
    subgraph Revised
        D["Returned closure"] --> E["NEXT closure"]
    end
```

A collector determines reachability by starting at the roots supplied by the program and following fields marked as strong references. In either version, the returned closure has a strong path to NEXT. The collector can move the contents of NEXT because its handle remains stable. The difference is whether reading the captured field produces a callable object directly or requires a second lookup.

## The cases that need indirection

FLET evaluates function definitions in the incoming function environment. The body can refer to the resulting local functions after construction. The local function binding has no assignment operation in this language subset. Once the closure exists, copying its handle into another closure preserves every subsequent observation of the binding.

LABELS has different visibility rules. A function can refer to another definition within the same group. The program below creates two functions that need each other.

```lisp
(labels ((odd (n) (if (= n 0) nil (even (1- n))))
         (even (n) (if (= n 0) t (odd (1- n)))))
  (values (odd 3) (even 4)))
```

Constructing ODD first requires a representation of EVEN before its final function object is available. The converse holds if construction starts with EVEN. The compiler emits a RESERVE instruction that creates both locations. Each closure captures the location for the other function. Once both functions exist, a BIND instruction fills the reserved cells. The computation produces T and T. The cells provide the identities needed during construction.

A variable shared by closures can require a cell for a different reason. If one closure assigns X and another reads X, both operations must refer to the same location. Copying the initial value into both closures would allow them to disagree. The analyzer marks a binding as captured if an inner function needs it and as assigned if an assignment can target it. The conjunction selects a shared location. A variable assigned only by its owning invocation can stay in that frame when it never escapes.

## Moving the choice into bytecode construction

The implementation has an intermediate representation called Core. A Core binding records lexical identity, owner, kind, capture and assignment information. The bytecode backend chooses an initialization sequence for a group of local functions. The information required to choose storage is fully available once that sequence is known. The initial VM used a general predicate that allocated a cell for every local function. The revised bytecode binding contains an explicit `indirect` flag.

```text
for each binding in verified Core:
    copy its facts into the bytecode program
    indirect = assigned and captured

while lowering a recursive group:
    mark each reserved binding indirect
    emit RESERVE for those binding IDs

on a lexical read:
    word = active frame's slot for this instance
    if the binding is indirect:
        read field zero of the cell named by word
    otherwise:
        use word directly
```

The verifier gathers reservations by examining the actual instruction streams. It checks that each reserved binding denotes a function and that every storage flag agrees with the recorded assignments, captures and reservations. Tests change the flag on both a recursive function and a captured variable and expect verification to reject those programs. The check protects a compiler invariant. A file loader accepting arbitrary bytecode would have additional obligations.

This choice belongs to the bytecode backend. A native compiler might represent a known recursive call as a direct branch and avoid constructing a closure. It would still need the lexical facts recorded in Core. Putting the storage flag on the bytecode program leaves those other choices available.

## Measuring the change

The experiment creates a fresh session for each workload, records counters after installation of host procedures, evaluates the forms, collects and verifies the heap, compares all returned values and finally discards the session's last result. The before and after versions run the same driver under the normal allocation policy and with collection before every allocation. Each submission is followed by an explicit collection. This isolates the effects of the changed representation on allocation and compaction.

| Workload | Cells before → after | All managed allocations before → after | Words moved before → after |
|---|---:|---:|---:|
| Direct local call | 1 → 0 | 16 → 15 | 0 → 0 |
| Call through a child closure | 1 → 0 | 22 → 21 | 0 → 0 |
| Escaped closure across evaluations | 1 → 0 | 27 → 26 | 11 → 9 |
| Self recursion | 1 → 1 | 27 → 27 | 0 → 0 |
| Mutual recursion | 2 → 2 | 48 → 48 | 0 → 0 |
| Captured assignment | 1 → 1 | 18 → 18 | 0 → 0 |
| Pending result during cleanup | 0 → 0 | 24 → 24 | 3 → 3 |
| Counter and redefinition | 2 → 2 | 64 → 64 | 22 → 22 |

The two collection policies produced the same differences in this experiment. In the direct and child-call programs the extra cell was dead by the time storage movement mattered. In the escaped case the returned closure survived across evaluations. Removing a live two-word cell reduced the recorded movement from eleven words to nine. The counter workload still needed two locations because separate invocations created mutable captured variables.

The direct call executed sixteen bytecode instructions in both versions. The escaped call executed twenty-three. The storage decision changed the work inside individual operations. Measuring instruction count alone would have missed the difference. The experiment did not measure elapsed execution time and therefore supports no speed estimate.

## Lifetime and reuse findings

The test explicitly releases transient results before counting surviving code pools. Six self-contained workloads retained none. The escaping case retained one through the global variable holding the closure. The redefinition workload retained two, one for the original factory's saved inner function and one for the new factory. These are managed-program observations. The world still owns symbol metadata for its entire lifetime, and a process memory study must count that separately.

Two interfaces also survived the review. Package inspection uses the same ordered Collection as operation and rule inspection in the toolkit. Keyword selection is shared between ordinary Lisp functions and the host's text procedures, where each must honor the first supplied value and the caller's allowance for unknown keys. The former fits the toolkit because its clients require the same ordered selection behavior. The latter stays in the Lisp application because it encodes the language's argument rules.

One duplication warrants a separate change. The closed native Lisp tests encode calls to the host directly to avoid truncating 64-bit values. A numeric backend for live Lisp would need exactly the same scalar representation. The next review can test whether the public runner can support both paths while retaining existing numeric callers.

## Reproduction and next decision

The code change is `7f6ca5a` in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. Read `apps/common-lisp/src/world/bytecode.ts` and `machine.ts` together. The experiment is in `ttmp/2026/12/14/CTK-CL-RET1--review-lisp-runtime-and-compiler-boundaries/scripts/01-storage.mjs`. The ticket contains the original Gate outputs in `sources/before.txt` and `sources/after.txt`.

The local replay guarded all 766 previous matches among 800 reviewed expressions. The narrowed checkpoint r6840 passed 215 Common Lisp tests per mode on x64 and Arm64, both type checks and 87 toolkit tests per mode on x64. A possible refinement is to analyze which LABELS definitions really participate in cycles. The present measurement establishes a benefit for FLET and supplies no evidence that the added dependency analysis would pay for itself. The more conservative recursive representation remains in place.
