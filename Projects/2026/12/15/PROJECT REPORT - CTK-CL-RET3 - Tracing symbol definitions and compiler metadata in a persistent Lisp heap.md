---
title: Tracing symbol definitions and compiler metadata in a persistent Lisp heap
aliases: [CTK-CL-RET3]
tags: [article, project, compiler-toolkit, common-lisp, garbage-collection, compiler-architecture, performance]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Tracing symbol definitions and compiler metadata in a persistent Lisp heap

A submission to a persistent Common Lisp system can produce the right answer, execute every cleanup, release its compiled code and still leave behind a growing number of symbols. Recording only the number of objects in the Lisp heap misses instances of this problem. In this implementation a symbol has an immediate integer representation and its definition occupies a separate record in JavaScript memory.

This chapter examines the ownership rules established in CTK-CL-RET3, the compiler and runtime review after [[CTK-CL-012]] and [[CTK-CL-013]]. The review concerns execution in a live `World`. The separate closed-program backend has a different representation. All source paths beginning with `src/` or `test/` are relative to `apps/common-lisp/` in the `compiler-toolkit` repository.

## An expression that retains its own definition

Consider an evaluation of the following form in a session that has already interned all of its source identifiers.

```lisp
(let ((x (gensym)))
  (set x (list x))
  (1+ 41))
```

`GENSYM` creates a fresh symbol with no package. The variable `x` is a lexical binding whose value is that symbol. `SET` evaluates its first argument, obtains the symbol and stores a one-element list in the symbol's value cell. The list contains the symbol itself. The result of the complete form is the integer 42. The returned value carries no reference to the list or to the symbol.

We can state the expected postcondition for this program precisely. Once the machine has returned, the executable for the form has no remaining use and the session's result has been replaced by a scalar, a complete collection should recover both the symbol record and the pair. This expectation relies on the absence of a listener, retained host handle or other program action that deliberately saves either value.

The old implementation kept a set of every bound definition cell. The collector treated every entry in the set as a root. The assignment introduced a path from that root set to the list. Removing the lexical binding at scope exit could never remove this path. A second issue made the first harder to see. The world's registry of symbols retained every record, including the ones whose cells contained no heap values. A program using generated lexical variables could therefore accumulate host records while the number of pairs and closures remained stable.

The distinction between **lookup** and **ownership** is central here. Lookup answers which record describes a given identity. Ownership determines whether there is a future operation allowed to use that identity. The registry needs to answer the first question for live symbols. Its mere possession of an entry supplies no evidence for the second.

## What a word represents

`src/world/heap.ts` defines a `Word` as a bigint representing a signed 64-bit value. An even word encodes an immediate integer. Other bit patterns distinguish characters, symbol identities and arena handles. A handle indexes an entry giving the object kind, length and current offset in a compactable array. Compaction moves an object's fields and updates its offset. The handle held by the caller remains unchanged.

A layout describes which parts of a payload are strong Lisp references. A pair has two strong fields. A closure has a raw code index followed by traced fields. Integers beyond the immediate range use raw limbs. Examining every integer payload as if it might denote a reference would keep unrelated objects alive. Conversely, ignoring host metadata would lose names that are still needed by live code.

`src/world/world.ts` represents a symbol with a JavaScript object. The object exposes independent cells for variables and functions. More cells are created when a definition needs a property list, macro, compiler macro, symbol macro, place expander or a link between a reader and its SETF writer. A cell tracks boundness independently of its value. A bound cell containing NIL is distinct from an unbound cell. Its version advances on mutation, so clients can invalidate a decision that depended on the earlier definition.

```mermaid
flowchart LR
    P[Package entry] --> S[Symbol record]
    S --> C[Value cell]
    C --> H[Pair handle]
    H --> O[Pair in arena]
    O --> S
    R[Retained host word] --> H
    F[Live closure] --> V[Literal pool]
    V --> D[Bytecode names]
    D --> S
```

The arrows denote possible ownership paths. In the opening example all three external sources in the diagram are absent. In a different program any one of them can be sufficient to retain the entire cycle. A host variable holding a bigint does not inform the Lisp heap about that variable. The embedding API provides a handle for the caller who needs to extend the lifetime of a result.

```ts
const [word] = session.evaluate("(let ((x (gensym))) (set x (list x)) x)")
const saved = session.world.retain(word)
try {
  session.evaluate("(values)")
  session.world.heap.collect()
  const item = session.world.symbol(saved.get())
  const pair = item.value.get()
  console.log(session.world.heap.get(pair, 0) === saved.get())
} finally {
  saved.release()
}
```

That program prints true. The retained handle accounts for the difference from the original example. Once the owner releases the handle, a subsequent collection can retire both records if no new path has been created.

## Extending the mark set

The heap already had an operation for registering roots. Each registration supplies an iterable of words when the collector needs to enumerate live state. A temporary `heap.scope` installs such a provider, gives its body a function named `keep` and unregisters the provider in a `finally` block. A session uses a longer-lived provider to protect its last result.

The additional operation introduced in commit `172573b` is `Heap.attach(owner, edges, retire)`. An attached provider is consulted when its owner is in the mark set. The optional retirement callback updates host bookkeeping when the owner is unreachable. Both callbacks execute during collection and must not allocate Lisp values. The later indexed implementation returns a function that removes this particular registration.

For the opening cycle we attach the symbol's definition fields to the symbol word. If the symbol is marked, the collector visits the value cell and discovers the pair. If the pair is marked first, visiting its first field discovers the symbol. When neither is reachable, neither enters the mark set.

```text
mark(word)
    if word is an arena handle or has attached fields
        insert word in the pending set

for each registered root and allocation argument
    mark(word)

for each word in the set, including entries added during traversal
    for each attached edge of word
        mark(edge)
    if word has an arena layout
        for each strong field in that layout
            mark(field)

resolve weak references against the finished set
compact surviving arena objects
retire unreachable metadata
```

Each distinct word is processed at most once in the work set. Multiple incoming paths can still cause multiple lookups and attempted insertions. This distinction is important for measurement. The number of words yielded by edge providers can exceed the number of objects reached by a considerable factor.

A weak slot offers another useful test. During construction the argument must survive allocation of the weak object itself. Once construction is complete the weak field cannot keep the target alive. The collector decides whether to clear the slot before discarding the metadata that identifies collectible symbol words. As a result, a weak reference to a private symbol becomes NIL when the last strong path disappears. A weak reference to a permanent immediate value remains valid.

## Preserving generated names between compiler stages

The first tracing experiment failed on a valid client of the compiler. The following sequence reduces that failure to a single demand boundary.

```ts
const input = reader(world, "(let ((x 7)) (incf x))", "stage.lisp")
try {
  const graph = bytecodeCompiler(world, input.read()!)
  const resolved = graph.get("resolved")
  world.heap.collect()
  const names = resolved.bindings.map(b => world.symbol(b.name).name)
  const code = graph.get("bytecode")
  console.log(names, code.bindings.length)
} finally {
  input.close()
}
```

A generalized place describes how to read and write a location while evaluating its subexpressions in the required order. Expanding `INCF` introduces a private name for the value to be stored. In this example the binding names include X and NEW. The reader owned the occurrence of X. NEW was created after the read and belonged to the resolution procedure's temporary root scope. The graph cached the resulting binding record as a JavaScript value. When the temporary scope ended, collection retired NEW. The next attempt to resolve its name reported `unknown symbol 50333` in the recorded run. The number is incidental to that execution.

The repair uses an existing lifetime in the public API. The reader promises to preserve its current form until the next top-level read or until it closes. Each occurrence privately carries a reference to the words held for that read. In the low-level graph path `src/world/resolve.ts` records generated syntax in the same set. The session path already provides an enclosing compilation scope. The regression suite forces collection both before bytecode generation and after invalidating the resolved stage. A separate test advances the reader and checks weak references to the old binding names.

An executable that escapes compilation has another owner. A function closure holds its literal pool, and `src/world/machine.ts` attaches a provider for the names used by that program to the pool's handle. It visits bindings, function names, keyword specifications and instruction operands. Saving a function can therefore keep a private global name alive even when there is no quote of that name in its constants. Releasing the last closure allows the pool and the attached edges to disappear. Closing a native executable remains the machine's responsibility outside the collector.

## Reducing work for package entries

The simplest correct implementation registers a metadata provider for each symbol and enumerates every present package entry at the start of collection. Each new world includes 978 external symbols in COMMON-LISP. Many have no definition. The first measurement showed more than a thousand metadata callbacks per collection in a session executing a single increment.

There are two necessary properties of a package entry. Its symbol identity must remain available through the registry and its definitions must remain reachable. For a symbol with at least one such entry, both properties hold independently of any other references. We can therefore handle these names by directly indexing their bound cells and leaving their records registered for lookup. The collector only needs conditional tracing for symbols whose last entry has gone away.

The transition depends on the number of package entries with that identity. Consider two packages, A and B. B uses A. A exports X. The following sequence records an important distinction between inheritance and presence.

| Operation | Where X is present | Home of X | Definition ownership |
|---|---|---|---|
| A imports a fresh X and exports it | A | A | Direct roots |
| B finds X through inheritance | A | A | Direct roots |
| B exports the inherited X | A and B | A | Direct roots |
| A removes X | B | None | Direct roots |
| B removes X | None | None | Conditional edges |

Counting home pointers would choose the wrong representation on the fourth line. Counting successful calls to `export` would also be wrong. Exporting the same present symbol twice leaves a single entry. In `LispPackage.install` the increment occurs only on a new presence. `remove` releases precisely one entry. NIL and T have additional owners for the lifetime of the world.

```mermaid
stateDiagram-v2
    [*] --> Detached: Private symbol
    [*] --> Present: Intern a new name
    Detached --> Present: First package entry
    Present --> Present: Another entry or removal with entries left
    Present --> Detached: Last entry removed
    Detached --> Detached: Marked by a live path
    Detached --> Retired: Unmarked at collection
```

The transitions affect all of a symbol's existing cells. A definition created after the transition must use the current policy as well. `LispSymbol.definition` gives each new cell the symbol's current root set. `Cell.publish` migrates a bound definition without changing its version. This avoids making a compiler believe a function was redefined when a package simply gained or lost an import. The SETF writer and its accessor use the same cell mechanism as other definitions.

## Measuring the retained state

A meaningful retention experiment needs a closed set of lasting definitions. A program that interns a new global on every evaluation can legitimately increase the size of the registry. The ticket driver creates a fresh session for each workload, defines its helpers, executes the complete series once to install names, then repeats the series twice. Each round has ten distinct input values, one for each behavioral family in the experiment. The program checks the result of each call and the cleanup and macro invocation counts. Before taking a sample it replaces the session result with a scalar, collects and verifies the heap.

The table gives the difference between successive samples. The original implementation is the instrumented baseline at `ef1c9da`. The two correct implementations are `172573b` with providers on all symbols and `c5658f8` with the cell index. Both correct implementations returned to the same live counts after each round of every workload.

| Workload | Baseline additional symbols | Baseline additional arena objects | Additional symbols and objects after the change |
|---|---:|---:|---:|
| Direct evaluation | 0 | 0 | 0 |
| Macro with private variable | 10 | 0 | 0 |
| Compiler macro returning its argument | 0 | 0 | 0 |
| Place expansion | 10 | 0 | 0 |
| Handler selection | 30 | 0 | 0 |
| Restart transfer | 40 | 0 | 0 |
| Interrupted computation with cleanup | 20 | 0 | 0 |
| Cycle through the value cell | 10 | 10 | 0 |
| Cycle through a property | 40 | 30 | 0 |
| Compile and load | 20 | 0 | 0 |

The three distinct outcomes in the first two columns explain why the counters are useful together. A declining compiler macro can perform observable work without generating a name. A successful place expansion leaves a metadata record even though its arena storage is recovered. A self-referential property can retain both. For the last case involving a cycle, the additional 30 arena objects occupied 90 words. The measurements make no statement about the capacity of the underlying typed array or the memory that the JavaScript runtime has reserved.

### Counting provider work

The second experiment compares the two correct implementations. An instrumented heap records how often an attached provider runs and how many words come from root and metadata providers. Counting both sources prevents a change in where the work occurs from being mistaken for its elimination. The measurement includes the final consistency check, which enumerates root providers again. It excludes native arena scans.

In the stressed restart workload the collector ran 1,295 times in the first measured round. The all-symbol implementation invoked metadata providers 1,431,418 times. The indexed implementation invoked them 98,863 times. The totals for root and metadata words fell from 2,370,045 to 998,010. Repeating the calculation over the direct workload gave 99,370 and 40,940 words in 55 collections. The allocation and collection counts agreed for corresponding rounds. The instrumented comparison therefore isolates an actual change in the work requested from host providers.

### Timing on a reserved core

Fewer provider calls may still be offset by extra work in the common case of defining or updating a cell. The timing comparison tested this question with the regular heap and the same program in separate worktrees. Each job used Gate's timing facility on CPU 15 of the x64 host. The timing protocol isolates the other processors sharing that cache group. The recorded states report no other scheduled cores in use at either job boundary. The raw observations include the host clock and sibling activity.

Each batch performed 978 operations, using the size of the initial language vocabulary as a reproducible batch size. Each case received a warmup batch. The driver then evaluated the cases in forward order and reverse order twice. Each table entry is the median of four batches, followed by the observed minimum and maximum. The two versions ran as separate jobs. These intervals describe sample spread.

| Batch | All symbols, ms | Bound index, ms |
|---|---:|---:|
| Construct a session, inspect the language package, close | 5,515.78 (5,482–5,569) | 2,308.98 (2,265–2,352) |
| Evaluate an increment | 58.55 (48–62) | 47.11 (32–60) |
| Evaluate a handler and restart transfer | 809.05 (791–864) | 690.82 (628–747) |
| Evaluate an increment and collect explicitly | 496.43 (466–510) | 172.09 (165–175) |

The direct workload had only 48 collections per batch. Its ranges overlap. A claim about the cost of ordinary calls would require a longer comparison controlling for compiler warmup and job order. The explicit-collection case ran 978 collections. Its median decreased by 65.3 percent. The restart workload ran 325 collections and its median decreased by 14.6 percent. Bootstrap measured the whole cost of constructing, inspecting and closing a session. That includes installation of hundreds of functions and collection during installation. The 58.1 percent reduction describes the complete operation. An isolated measurement of symbol creation would answer a different question.

## What the compiler toolkit can share

The review also asked whether the toolkit needs an additional concept for observing compiler work. There are three events a user might want to count when a compiler macro is involved. A stage can execute. A compiler macro can be called. The call can return a replacement for its original form. The same input need not produce all three events.

The cross-language study used a compiler macro for TWICE. It returned a computed result for literal integers and the original form for other arguments. TICK returned 21 and recorded calls. The Lisp hook counted attempts, `Session.observe` recorded accepted replacements and the graph's stage collection recorded actual executions of the producer functions.

| Input | Compiler macro attempts | Rewrites | TICK calls | TWICE calls |
|---|---:|---:|---:|---:|
| `(twice (tick))` | 1 | 0 | 1 | 1 |
| `(twice 21)` | 1 | 1 | 0 | 0 |
| Both forms in one VALUES | 2 | 1 | 1 | 1 |
| `(funcall #'twice (tick))` | 1 | 0 | 1 | 1 |
| First input with NOTINLINE in scope | 0 | 0 | 1 | 1 |

The hook counted all five calls, including three calls that returned their original input. A naive attempt counter based on successful replacements would omit every decline. Repeating the study with observation disabled preserved the invocation counts and the returned values.

The Scheme comparison used the same stage inspection API. Invalidating an intermediate stage named L2 changed which producers ran when the checked route was next requested. An unaffected direct route could still use its earlier result. Invalidating the common expansion stage caused both routes to recompute their dependent stages. In Lisp, invalidating resolution caused resolution, Core analysis and bytecode generation to run on the next bytecode request. Merely describing the graph ran no producer in either application.

These results locate a useful boundary. The shared graph can describe dependencies, cache results, record producer execution and invalidate a downstream set. The Lisp application has the information required to distinguish a compiler macro declining a call from a macro choosing a replacement. It also owns the lifetime of generated Lisp objects. Scheme associates introduced identifiers with expansion scopes and source origins. Neither experiment requires the shared graph to interpret language-specific names.

## Qualification and remaining questions

The final application checkpoint, r6952, ran all 126 selected items. The x64 and AArch64 executors each ran 319 Lisp tests in both checking modes. The x64 executor ran 56 Workbench tests per mode and both type checks. A separate local x64 Gate request repeated the 800 execution cases and 866 additional condition and typed-failure cases selected earlier. All matched. The earlier articles describe the helper specializations in these selections. They represent a measured subset of the pinned registry.

One ownership choice merits another measurement when the system loader is available. A closure currently keeps the complete pool for its compiled unit. A single surviving small function can retain names and literal data needed only by larger functions in that unit. Measuring retained words by reachable function on representative loaded systems would establish whether dividing pools by function can justify additional per-function metadata. The same concern applies to method caches planned for the object system. A cache owner must have a documented lifetime, and strong and weak references must be distinguishable.

### Reproduction and source references

The review ticket is `ttmp/2026/12/15/CTK-CL-RET3--review-lisp-expansion-control-and-toolkit-boundaries`. Its guide includes the exact experimental populations and its diary includes failed runs and the full Gate commands. Commit `a034eef` contains the two-host measurements.

- Start with `test/ownership.test.ts`, then read `src/world/heap.ts` at `compact` and `src/world/world.ts` at `Cell.publish` and `LispSymbol.acquire`. Trace the last removal of X through `LispPackage.remove`.
- Read `src/world/reader.ts`, `resolve.ts`, `syntax.ts` and `machine.ts` together. Compare the lifetime of a borrowed syntax occurrence with the lifetime of a pool held by a saved function.
- In the ticket, `scripts/01-owners.mjs` produces the retention series. `scripts/03-scan-counts.py` compares the retained data from two checkouts. `scripts/02-stages.mjs` contains both stage examples.
- `gate/91-collection-timing.ts` and `scripts/04-measure.mjs` define the timed workloads. `scripts/05-timing-report.py` verifies the checksums and counts in the downloaded samples before reporting medians. The JSON lines and machine-state files are under `sources/`.
