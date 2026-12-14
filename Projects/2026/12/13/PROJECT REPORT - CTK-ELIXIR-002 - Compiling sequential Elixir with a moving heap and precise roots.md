---
title: "Compiling sequential Elixir with a moving heap and precise roots"
aliases: ["CTK-ELIXIR-002 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-ELIXIR-002]
tags: [project, compiler-toolkit, elixir, compiler, garbage-collection, runtime]
status: complete
---

# Compiling sequential Elixir with a moving heap and precise roots

## A computation that must preserve a reference

The source program `Demo.keep_fixture/0` creates a three-element list, saves the tail in a tuple, builds another list cell pointing at the same tail and returns both values. The integer inside the first list cell is easy to check. The more discriminating property is that the returned references still designate the same tail. The [test](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/test/mid.test.ts) checks object identity after the copying collector has moved the tail. It also checks the root stack after every invocation.

This report follows the implementation merged in [PR 104](https://github.com/go-go-golems/compiler-toolkit/pull/104). Its input is a normalized sequential Elixir module with local definitions, pattern matching, guards, integer arithmetic, lists, tuples and anonymous functions. The reference implementation of these operations is described in [[CTK-ELIXIR-001 report]]. Processing an Elixir source file uses the external Elixir parser. Compiling a normalized module needs no BEAM process. Actors, binaries, arbitrary macros and OTP remain outside the implemented language.

## From a decision graph to a calling convention

The frontend expresses clause selection as Ex blocks. Their edges pass the values required at the destination. [Lowering](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/mid/lower.ts) declares the local functions and creates the destination blocks before emitting their bodies. A table maps each Ex value to a Mid definition. Pattern projection becomes a field load after a successful shape test. A failed guard branches to the next row with the original arguments.

The difference between a failed guard and a failed arithmetic operation matters. A guard may select another row. Arithmetic in a function body can raise an observable error. A normal call therefore checks its returned word before continuing. Continuing after failure could evaluate another argument, overwrite the first failure or return a constructed value. A tail transfer can return its callee’s word directly to the original caller.

A closure stores a raw entry identifier followed by its captured terms. A dispatcher for a particular arity checks that the supplied value is a closure, selects an entry with the appropriate arity and tail-transfers the captures and actual arguments to the lifted function. An entry identifier is a scalar. Its low bits can resemble those of a heap reference, so the scanner must skip this field.

## Representing a term

The [representation study](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/terms.ndjson) compared two widths. A header and two fields in each of three objects cost 36 bytes with i32 or 72 bytes with i64. The implemented [layout](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/mid/layout.ts) uses two tag bits and a four-byte aligned heap.

| Low bits | Meaning | Interpretation |
|---|---|---|
| 00 | Immediate integer | Arithmetic shift right by two |
| 01 | Heap object | Subtract one to recover the address |
| 10 | Atom | Unsigned index into the program’s atom table |
| 11 | Empty list or failure | Word 3 is the empty list. Nonzero payloads select failure categories. |

The immediate interval is −536,870,912 through 536,870,911. Two decoded immediates can be added or subtracted in signed i32. A result outside that interval requires wider representation. [The arithmetic helpers](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/mid/integers.ts) encode magnitudes in base 2³⁰ with a separate sign. A digit sum with carry is at most 2 × (2³⁰ − 1) + 1, which is 2³¹ − 1. The intermediate therefore fits. Canonicalization removes unused high digits and restores the immediate representation when possible. In the reference inputs and outputs, 66 of 77 integer occurrences fit the immediate interval. This count does not measure operations inside the computation.

## Collection across a tail transfer

Consider an ordinary call from A to B, followed by a tail transfer from B to C. If C allocates, a reference that A uses after the call must survive. B has no continuation, so retaining B’s own root frame across the transfer wastes space. The distinction is between the lifetime of a frame and the possible effects of the function reached through it.

[Mid root analysis](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/packages/mid/src/opt/gcroots.ts) follows both direct and indirect tail transfers when propagating reachability of allocation. It still releases the outgoing frame. A separate backend change maps those transfers to the Wasm return-call instructions. A regression puts an ordinary caller around the forwarding function and uses the returned value in arithmetic. That addition would be lost if a transform bypassed the caller.

The first page of linear memory stores roots in eight-byte slots. [The collector](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/mid/heap.ts) copies a referenced object once, writes a forwarding address into its old header and visits the destination objects in address order. Copying a child extends the upper bound of the scan. Integer limbs and closure entry identifiers are excluded. In stress mode an allocation first moves the reachable objects and then overwrites the discarded space. A stale address can no longer read the previous field data.

Two equal spaces each default to 65,536 bytes. The initial graph must fit in one. After collection the survivors and next allocation must fit together. A two-cell, 24-byte test allows repeated replacement and rejects retention of a third cell. The default is a page-sized starting configuration. No comparison of alternative sizes was made. The [session boundary](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/mid/session.ts) reconstructs shared results by address. Closures remain inside the program. A native session owns a host process and must be closed.

## Eliminating allocations with use lists

In [Allocation.walk/2](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/examples/allocation.ex), an iteration constructs a tuple, takes it apart, constructs a list cell, selects its head and calls a closure capturing that head. All uses of each object are visible. An Ex tuple whose only users check the correct arity or select valid fields can be replaced by its operands. A closure used only in the callee position at the declared arity can invoke the lifted function with its captures directly. An escaping object retains its representation. The field expressions still execute even when a projection is unused.

The comparison disables this one transformation with `specialize: false`. Both variants then run precise root placement and the shared Mid optimizer. A stress test executes each variant on each of the 33 recorded BEAM outcomes through Mid, Wasm and native x86-64. The [live comparison](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ELIXIR-002--native-elixir-compilation/sources/ex-limits-live.txt) regenerates the fixture and invokes the CLI. This design permits many repeatable runs without starting a reference process for every sample.

| Demo metric | Baseline | Specialized |
|---|---:|---:|
| Dynamic allocations | 40 | 38 |
| Copied objects across collections | 75 | 70 |
| Largest live set at collection, bytes | 60 | 60 |
| Static root stores / reloads | 38 / 43 | 36 / 40 |
| Maximum root reservation per function, bytes | 24 | 24 |
| Whole-module spill slots | 3 | 3 |
| Wasm bytes | 8,265 | 8,057 |

The larger effect occurs in the constructed loop. The largest positive n with n(n+1)/2 inside the immediate interval is 32,767. The sum is 536,854,528. This avoids accidentally measuring the wide integer path. There were 98,301 allocations and 18 collections before specialization and zero of each afterwards. With no retained cells at collection, this workload says little about copying throughput.

## What the timing establishes

[Request r5464](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ELIXIR-002--native-elixir-compilation/sources/ex-timing.txt) used the reserved x64 timing CPU on uu. Two ABBA sequences gave four warm runs per configuration. The median went from 3.718 ms to 2.178 ms. The interval includes reset and host communication. It excludes parsing, compilation, assembly, process creation and the first checked call. There was no comparative BEAM timing. The [raw samples](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ELIXIR-002--native-elixir-compilation/sources/ctk-elixir1.jsonl) and [host state](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ELIXIR-002--native-elixir-compilation/sources/ctk-elixir1.state.txt) are available for inspection.

The same driver tested mutual recursion at 1, 1,024 and 1,048,576 transfers under a 2 MiB stack limit. One million ordinary x64 return addresses alone would occupy 8 MiB. The successful run rules out one retained native return address per transfer at these depths. It gives no exact measurement of peak stack bytes.

The [91-item local selection](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ELIXIR-002--native-elixir-compilation/sources/ex-shared.txt) passed. The broader checkpoint r5466 was still running when this report was written. Its C and JVM comparisons depend on separate host and test-fixture fixes. An AArch64 pass cannot be inferred from the x64 evidence.
