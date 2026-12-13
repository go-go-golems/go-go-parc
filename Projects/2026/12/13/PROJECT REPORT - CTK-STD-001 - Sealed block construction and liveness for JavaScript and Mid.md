---
title: "Sealed block construction and liveness for JavaScript and Mid"
aliases: ["CTK-STD-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-STD-001]
tags: [project, compiler-toolkit, ssa, liveness, garbage-collection, compiler-toolkit-internals]
status: complete
---

# Sealed block construction and liveness for JavaScript and Mid

A compiler that represents control-flow joins with block parameters has to answer two related questions. While generating a function, which value of a variable reaches this block? During analysis of a finished function, which values must remain available across a particular instruction? The answers depend on the direction in which information moves across edges and on whether the graph is complete.

CTK-STD-001 moves the common algorithms into the standard library of compiler-toolkit. The clients are the JavaScript bytecode translator, the Mid compiler's handling of typed variables, the code that repairs references after collection, the Mid specializer and the JavaScript compiler's recovery machinery. The work also divides the IR implementation into modules that preserve the object identity required by these algorithms.

## What the algorithms accept

A toolkit function using `tk.frag.edges` has basic blocks, ordered block parameters and terminators with explicit outgoing arguments. An edge can carry a different list of arguments from another edge of the same terminator. A block parameter receives the argument at its position on whichever incoming edge execution took. Function parameters are distinct from these block parameters.

The construction algorithm works while a graph is being built. The caller creates blocks, registers incoming edges, reads and writes numbered variables, and tells the builder when all predecessors of a block are known. The repair path starts with a finished graph. Liveness also requires a finished graph and stable operand information for the duration of the analysis.

This scope excludes mutable machine registers and implicit exceptional transfers. TJS has speculative exits from the middle of a block. A consumer that needs those transfers has to model their actual location and operands. The ordinary successors of the terminator cannot express all of that information.

## A join with two edges from one block

Consider the following control flow, using schematic block-argument syntax.

```text
entry(x, y)
  sum = add x, y
  br x, join(sum), join(y)

join(z)
  result = add z, x
  ret result
```

The set of predecessor **blocks** of `join` has one member. Its set of incoming **edges** has two members. If a transformation adds a parameter, it must append an argument to each edge. If it later proves that parameter redundant, it must remove the corresponding argument from each edge without disturbing the existing argument for `z`.

The representation in `packages/toolkit/src/std/ssa.ts` stores a terminator together with the edge index. In this example the two records have the same terminator and different indices. The implementation can therefore use the current edge argument list even after another parameter has been added or deleted.

A predecessor set is still useful. A variable whose last definition is the same at the end of one predecessor block will have the same reaching value on both of its edges. That observation allows the builder to avoid an unnecessary merge. Construction and editing need both views of the graph.

## Building a variable while predecessors are still unknown

Static single assignment gives a value a single definition. A mutable source variable may correspond to many such values. The construction algorithm keeps the current definition by variable number and block. A write updates this association. A read can use the local definition, follow a predecessor or create a block parameter.

Consider a loop that decrements a counter.

```mermaid
flowchart TD
  Entry[Entry writes n] --> Header[Header reads counter]
  Header -->|nonzero| Body[Body writes next]
  Body -->|back edge| Header
  Header -->|zero| Done[Return]
```

When the compiler first processes the header, the body may not exist yet. Choosing the entry's definition immediately would cause every iteration to see the original value. The builder creates a provisional parameter and records the variable it represents. The compiler can emit the condition and the loop body using this value. When the back edge has been recorded, sealing the header fills in the operands for the entry and back edges.

The algorithm uses the following rules.

1. A local definition answers a read immediately, subject to any later forwarding of that definition.
2. A read in an unsealed block creates a pending parameter, with the variable number recorded for completion.
3. A read at the entry without a preceding definition invokes the IR's initial-value policy.
4. A sealed block with one predecessor block can obtain the definition from that predecessor.
5. A join first memoizes its provisional parameter, then reads incoming definitions. Recursion through a loop can now find that parameter.

After construction the builder can discover that each incoming operand other than the parameter itself denotes the same value. The parameter is then redundant. The builder removes the corresponding argument from every edge, replaces all uses and records a forwarding relation. A caller holding a value from the construction period can use `resolve` to obtain its replacement.

### A cascade of redundant parameters

The test in `packages/toolkit/test/blocks.test.ts` creates a branch that enters a join either directly or through another block named `left`. The entry defines the variable as `x`. Reading in the unsealed `left` creates `p`. At the join the compiler sees `x` and `p`, so it creates `q`.

Sealing `left` proves that `p` simply denotes `x`. The join now receives `x` on both edges. Removing `p` must cause a second examination of `q`. The regression checks both saved values, the number of parameters left at the join and the function result. A single pass over parameters in creation order would need another mechanism to handle this dependency.

A separate test starts with an unreachable two-block cycle and a self edge. A predecessor chase can circulate indefinitely when there is no definition and no entry edge to create a join. The implementation tracks the active predecessor chase. A closed unary cycle uses the initial-value policy. The test checks that both shapes yield the same cached initial value.

## The IR supplies the variable policy

The JavaScript translator represents the accumulator, the current context, function arguments and bytecode registers with numbered variables. A read of an unwritten register uses JavaScript's `undefined`. The Mid compiler has a type for every local, so it creates a parameter of that type and emits the corresponding initial value.

```typescript
const variables = tk.std.ssaBuilder(builder, {
  parameter: (b, block) => b.params(block, 1)[0],
  initial: b => b.oddball('undefined')
})
```

Here the builder is an Ign builder. Its concrete value type determines the return type of `readVar`. Using an unqualified value type in the first implementation lost that information. The type checker rejected a subsequent operation that required a value of the original IR. The implementation now uses the toolkit's existing `ValueOfBuilder` type.

The initializer can run long after the entry block has been terminated. The algorithm inserts its instruction before that terminator and restores the builder's previous position. An early design restored only the current block. That would lose the location of a caller inserting code before an existing instruction. The test checks that the next emitted operation still precedes the intended instruction.

The old implementation already existed in Mid. Moving the file unchanged would have preserved the requirement for the JavaScript translator to subclass a Mid type and directly update its internal parameter table. An explicit policy gave both clients the same operations and returned ownership of the bookkeeping to the shared algorithm.

## Repair after a collection

When a moving collector relocates a referenced object, the old machine value cannot be used for every subsequent access. A compiler can save a reference before a call and reload it after the call. If another predecessor of a join did not perform collection, the two predecessors now supply different definitions for the same logical variable.

```text
left:    restored = reload slot
         jump join(restored)
right:   jump join(original)
join(p): use p
```

Mid's repair code knows which values are reloads and where they occur. It orders definitions within each block. The generic mechanism indexes an existing graph with `adoptExisting` and computes reaching definitions. A block containing a local write needs two answers. A use before the first write needs the value at block entry. A use after the last write needs the final local definition.

`readIncoming` allows the repair code to remember a provisional entry parameter separately from the final definition. The GC pass no longer duplicates the edge-editing logic. The policy deciding which references belong to the collector still lives in Mid. A general compiler toolkit has no information about which of an application's integer values represent heap references.

## Liveness is a backward problem

Let `IN[B]` denote values defined outside block B whose contents are needed by B or its successors. Let `OUT[B]` be the union of the successor live-in sets. The toolkit's representation places outgoing edge arguments in the terminator's operand list. The transfer therefore needs to scan those arguments only once.

```text
live = union of successor live-in sets
for each instruction v in reverse order
    remove v from live
    if v is a requested point, record a copy of live
    add each tracked operand of v to live
remove the block's parameters from live
return live
```

The recorded set at an instruction describes values live across it. Its own result cannot be an input that needs preservation through the operation. An argument used for the last time by that operation enters the set only after the recording point. This is why a list of call arguments is an incorrect approximation for GC roots.

Return to the `join(z)` example. The first addition in the join uses `z` and `x`. The values needed immediately before that addition are therefore `{z, x}`. The value needed from outside the block apart from explicit edge arguments is `{x}` because `z` is defined by the block. The entry terminator uses `x` as a condition and `sum` and `y` as edge operands. Immediately before it the live set contains all three. Across the creation of `sum`, the live values are `x` and `y`. The test asserts these sets separately.

### Shared solver, application-specific operands

The implementation in `std/liveness.ts` uses the existing backward dataflow solver and set lattice. A worklist revisits predecessors when a live-in fact changes. The solution keeps facts at block boundaries. A request for `before(block, index)` scans the suffix beginning at the requested operation. A request for `across(points)` scans the participating graph and copies a result only at selected instructions.

| Consumer | Which blocks it covers | Additional policy |
| --- | --- | --- |
| Ign recovery | Reachable from entry | Rematerialize constants, account for fused `typeof` comparisons and omit function parameters available throughout |
| Mid GC | All blocks | Query collecting calls and then classify references, including diagnostics for derived addresses |
| Mid specialization | All blocks | Sort live inputs by value ID for stable argument construction |

The existing dataflow solver initially scheduled reachable blocks only. Adding explicit all-block coverage there allows the Mid clients to analyze disconnected regions. The ordinary entry-based behavior remains available to Ign. A separate solver in each frontend would require each implementation to maintain its own convergence and scheduling logic.

## Measuring the cost of retaining results

The experiment in `CTK-STD-001/scripts/01-live.mjs` translates the workbench's JS insertion sort and compiles its freestanding C example to Mid. For each function it computes one solution, asks for all operation points and then asks only for terminators. Every selected result is compared with its counterpart in the larger collection.

| Input | Blocks | Solver visits | All arrays | References in all arrays | Selected arrays | Selected references |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ign insertion sort | 11 | 14 | 37 | 82 | 11 | 20 |
| Mid freestanding C | 8 | 9 | 26 | 36 | 8 | 2 |

This experiment counts returned arrays and their element slots. It measures neither heap bytes nor elapsed time. Terminators form an easily reproduced subset on both inputs. The actual GC client selects calls. Its savings depend on call density and on the values that span those calls. The result supports providing a selected-point query without retaining a complete per-instruction history in every compiler.

## Where the implementation lives

The initial `packages/toolkit/src/ir.ts` comprised 1,544 lines. The revised `ir.ts` owns fragments and operation definitions. `attributes.ts` holds predicates and side-table registries. `value.ts` owns mutations, use lists and value provenance. `function.ts` owns blocks, functions, modules and analysis lifetime. `builder.ts` checks operations and operands. `cursor.ts` creates a builder from an IR's prepared prototype.

Separating the cursor factory resolves a runtime dependency. A value mutation can need a builder, and a builder uses `instanceof Value` to recognize operands. The factory can use the prepared prototype without importing a second implementation of the value or builder class. All consumers continue to observe the class objects exported from `src/index.ts`.

The earlier architecture investigation supplied the reason to stop at this point. JS lowering can share the generic mapping and cloning facilities, but the handling of failures after visible effects needs application-specific state. The tested clients did not justify a new generic dispatcher for those transfers.

## Verification

The implementation is in `e990150`, `68d35d7` and `f249808`. The combined focused gate in `CTK-STD-001/sources/std-ir-all.txt` passed 49 items. The toolkit ran 72 tests in each check mode and Mid ran 90 in each mode. The request also exercised declaration and distribution checks, QuickJS, the JS profile session, the graph measurement and type checking through backend, Wasm, C, JavaScript, Elixir and workbench clients. The separate native integration checkpoint covers a broader set of applications and is tracked in the ticket.

## Correction from the Mid integration tests

A later test exposed a dependency on the order in which the compiler queries the SSA builder. The first implementation recorded every block in the active predecessor search until the entire recursive call returned. That scope included searches from different edges of a join.

Consider the following complete graph. The entry supplies a value `x`. The body contains no assignment to it.

```text
entry(x) → header → body → latch
              ↑               |
              └───────────────┘
```

Start by reading the variable at the latch. The search passes through the body and reaches the header. The header has two predecessors, so construction stores a provisional parameter `p` before it asks each incoming edge for its operand. The entry supplies `x`. The latch must supply `p`, since traversing the body again now ends at a definition. The operands are therefore `[x, p]`. Removing the self-reference leaves exactly one distinct value. The parameter can be replaced with `x`.

The old search saw the repeated latch in its active set and supplied zero. The resulting operands `[x, 0]` kept a spurious merge and changed the value on subsequent iterations. An SSA verifier can accept that graph. Both operands have legal definitions and compatible types. Checking the value returned by the construction algorithm is necessary.

Commit `328a7b1` limits cycle detection to a single chain of blocks with one distinct predecessor each. The search ends at a definition, an open block, the entry or a join. A repeated block within that chain still identifies a closed cycle. A regression test starting at the latch failed with checks disabled and enabled before the fix. The corrected tree passed 43 focused gate items, including 73 toolkit tests, 91 Mid tests, 33 C cases and 35 JavaScript cases per mode. The native JavaScript case that initially exposed the problem reads UTF-8 across an input boundary with collection on every allocation. It also passed on the merged baseline. The distribution and QuickJS checks passed. The obsolete distributed request was cancelled before any jobs ran.
