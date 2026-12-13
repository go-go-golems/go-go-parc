---
title: "What a compiler can reuse after an optimization changes"
aliases: ["CTK-ARCH-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-ARCH-001]
tags: [project, compiler-toolkit, architecture, optimization, javascript, intermediate-representation]
status: complete
---

# What a compiler can reuse after an optimization changes

Changing an inlining policy changes which function bodies the optimizer copies into their callers. It leaves the text of the program unchanged. Does it also leave the collected profile valid? Can the compiler reuse the same intermediate code when it produces two different machine programs? These questions have different answers because they involve different kinds of state.

Compiler Toolkit (CTK) is a TypeScript library for defining intermediate representations, building functions, transforming them and recording where the results came from. A compiler built with it can describe its successive computations as a directed graph. An edge from computation A to computation B means that B reads A’s result. A compiler can then answer the reuse question by following the edges, provided that each dependency has been declared and that consumers respect the ownership of the values they receive.

The architecture experiments in CTK-ARCH-001 tested these conditions with two compilers. Typed compiles a small statically typed language to RISC-V. The JavaScript compiler can run an input under an interpreter, collect observations about that execution and specialize a program using those observations. The difference matters. In JavaScript, repeating an apparently innocent computation can execute user code a second time.

## One edit and two observations

Consider a Typed program computing the greatest common divisor of 1,071 and 462. Its result is 21. The frontend constructs an initial representation called `r0`. A selected pipeline transforms that representation, after which the compiler selects RISC-V instructions, emits machine code, constructs an image and prints a listing.

The interesting observation is how often each computation runs when the reader changes the pipeline. A correct result alone would be consistent with rebuilding everything. A cache hit alone would be consistent with returning the old optimized program. We need independent observations of both the result and the work performed.

```mermaid
flowchart LR
  P[Typed project] --> R[Initial IR]
  R --> O[Optimized IR]
  S[Selected pipeline] --> O
  O --> I[RV32 selection]
  I --> M[Machine code]
  I --> B[Image]
  M --> B
  B --> L[Listing]
```

The graph in `apps/typed/src/compiler.ts` declares both inputs of the optimized stage. The following shortened excerpt shows the critical dependency.

```ts
tk.graph('typed -> rv32')
  .node('project', () => project)
  .node('pipeline', () => pipeline)
  .node('r0', ['project'], p => compile(p))
  .node('optimized', ['r0', 'pipeline'], (m, p) => optimize(m, p, opts))
```

The experiment requested a listing, changed the pipeline to O2 and requested another listing. Evaluation gave 21 under both policies. The counters below are cumulative. A count of two means that a computation ran once for each request.

| Computation | First listing | After O2 |
|---|---:|---:|
| Project | 1 | 1 |
| Initial IR | 1 | 1 |
| Optimized IR | 1 | 2 |
| RV32 selection | 1 | 2 |
| Machine code | 1 | 2 |
| Image | 1 | 2 |
| Listing | 1 | 2 |

This distinction between replacing an input and evaluating a dependent stage is essential to interactive use. The user may change several options before asking for a listing. A stage graph can invalidate the old result immediately and defer reconstruction until a consumer actually asks for it. A second invalidation mechanism in the workbench would have to keep precisely the same dependency information.

## A training run is an input to optimization

JavaScript adds a complication. The operation `x + x` may add two numbers or concatenate two strings. An interpreter can record which cases it observed during training. An optimizer can use those observations to choose a fast implementation, provided it checks its assumptions and can continue correctly on other inputs.

In CTK, source compilation produces a register-based bytecode program. Translation turns registers into values in Ign, an intermediate representation in static single assignment form. In this form each value has one definition. A profile describes observations at operations in that program. TJS is the typed representation in which the compiler specializes operations. Mid expresses the lower-level operations consumed by the backends.

The experiment placed `tierUpOnEntry` on a separate input of the graph. This option changes whether a cold caller can inline a hot call. It does not set the maximum size of an inlined function. The experiment kept the source and training workload fixed.

```mermaid
flowchart TD
  S[Source] --> P[Program]
  P --> I[Ign]
  I --> R[Recorded profile]
  I --> W[Whole compilation]
  R --> W
  T[Entry policy] --> W
  W --> A[Wasm]
  W --> B[Native]
```

After a policy change, the next Wasm request repeated whole compilation and Wasm production. The frontend, Ign translation and recording stages retained their results. The target stages call `runWhole`, so the reported interval includes execution. A subsequent request for the native target needed only that backend. Reversing the order of the targets gave the same program output, 9,900. The reversed experiment addresses a specific hazard. If the first backend rewrites a shared input during legalization, the second backend may see a program already adapted to the first target. Each mutating backend needs a private copy of the retained input.

This experiment established reuse at a stage boundary. The entire whole-program computation still ran after changing the policy. Restarting from a particular transformation inside it requires a finer boundary and all the state read by that transformation. A printed IR snapshot can describe a value without retaining the mutable graph, the analysis results or the runtime declarations needed to continue compiling it.

## What the measurements establish

The experiment ran each request sequence in a cold Node process on the x86-64 gate host. A fresh sequence constructed a new graph per request. A session reused a single graph throughout the sequence. Each pair used the same workload and checked observable results against Node. Times below sum reported stage intervals in seconds. Peak resident memory is the process high-water mark in MiB.

| Workload | Fresh seconds | Session seconds | Fresh peak | Session peak |
|---|---:|---:|---:|---:|
| Twice loop, six requests | 34.609 | 28.348 | 2,723 | 1,829 |
| React server rendering, 20 rows | 67.557 | 65.596 | 5,184 | 5,104 |
| Acorn parsing the pinned React input | 166.098 | 156.910 | 7,952 | 7,916 |

For React, the retained Ign module had 304 functions. The two policies produced 309 and 304 TJS functions and 1,171 and 1,166 Mid functions. These counts distinguish a reused input from an output that actually changed. The edited whole compilation and Wasm target stage still consumed 30.303 seconds. Reducing frontend work has little effect on computations downstream of the changed option.

The Acorn row needs a qualification. The first experiment asked Acorn to parse its own distribution. The fresh sequence exhausted the 8 GiB V8 heap. That run lacked the stage observations needed to identify the allocation responsible. The successful experiment used the pinned React production source as parser input. Its result cannot establish that the larger workload fits. The failure on the fresh path also precludes attributing the failure to session retention.

These are individual observations. Process warmup, garbage collection and code generation contribute to them. The stage counts answer the dependency question more directly than elapsed time can. For a performance claim, repeat the sequences under the same timing protocol and report their variation. For a memory claim, distinguish the process peak from the sizes of reachable graphs at a particular instant.

## Why a lowering rule needs an exit policy

There is a second reuse question inside the compiler. A lowering translates operations from one representation into another. An integer addition needs mapped operands and a target builder. A property read can invoke a getter, which can mutate an object or throw. An integer conversion after the read may discover that the getter returned a fractional number. Which operation should the generic implementation execute next?

The probe used real TJS operations and a small target that makes their effects observable. The source sequence included `named_load`, `frame_state`, `untag_int32`, `int32_add` and `ret`. A frame state records enough information to identify a continuation and the values it needs. The probe arranged three outcomes.

| Getter behavior | Observed effect | Control transfer |
|---|---|---|
| Returns 21 | One getter invocation | Arithmetic returns 42 |
| Throws | One invocation | The same exception reaches the caller |
| Returns 2.5 | One invocation | Resume at program position 1 with 2.5 |

The third case explains why the continuation includes the result. Repeating the read could call the getter twice. Resuming before a read is valid when the speculative path rejected the access before performing the effect. Resuming after a completed read requires forwarding its value. The dispatcher can supply a target builder, mapped operands and provenance. The JavaScript implementation must decide whether an effect has happened.

A direct handler table and the toolkit lowering driver both preserved origins for the five operations. A separate block-argument fixture exposed a limit. The driver required an explicit jump case for `jump(resume.to(value))`. An operation that splits control can also change the outgoing block. This gives a concrete condition for generalizing the driver. Demonstrate argument transfer and outgoing block selection on real lowerings before moving the policy into a shared interface.

## What an inspector can safely retain

A browser view needs a description of an operation even before a function is selected. After selection it may also need the actual input values and a location to highlight. The help experiment resolved the signature `untag_int32(tagged, frame) -> int32` and the current inlining budget. The command-line process read a default of 460 bytes. A worker resolved the description again with a budget of 459 bytes. Plain records survived a JSON round trip.

This arrangement lets the compiler own contextual documentation. A worker can resolve a callback against the current function and return a signature, text and references. The UI need not hold a second compiler graph to render the result. The distinction also explains why importing a saved trace is useful even when that trace cannot support further optimization.

The original experiment preceded the merged native workbench. At that revision bundling whole compilation encountered Node-specific proxy and file operations. The subsequent implementation separates browser host behavior and supplies runtime sources at build time. In the merged workbench, `apps/workbench/src/js/pipeline.ts` retains backend inputs and clones the IR for target selection. The compiler built for native streaming has a different lifetime. It declares all functions, translates and emits one generic body at a time, then completes shared image data. Keeping every intermediate body for an inspector would change that algorithm’s memory requirements.

## A reproducible review

Start with the Typed example. Record the initial IR count before and after editing the pipeline. Then repeat the experiment with a new source and predict which counts should change. In JavaScript, inspect the profile dependency separately. A changed policy can reuse the recording for unchanged input. A changed training workload requires new observations even when the source text is identical.

The experiments and their original measurements are in `ttmp/2026/12/13/CTK-ARCH-001--architecture-experiments`, committed with the roadmap in `5a1ba7a`. The measurements refer to the earlier `39f7e27` baseline. To examine the evidence without re-running the expensive workloads, read the following files in that directory.

- `scripts/02-session.mjs` defines the requests, dependencies and output checks. `sources/ctkarch1.jsonl` and `sources/ctkarch2.jsonl` contain the per-request observations.
- `sources/ctkarch1-failure.txt` records the unsuccessful self-parse. It documents the different input in the first experiment.
- `scripts/03-architecture.test.ts` and `sources/arch3-results.txt` give the lowering, Typed, documentation and term-layout probes from gate r4877.
- `design-doc/02-measured-decisions-for-lowering-sessions-browser-inspection-and-terms.md` records the original interpretation and reproduction commands.

A reusable compiler session has two obligations. It must identify which computations depend on a changed input, and it must protect reusable results from later mutation. The graph experiment demonstrates the first obligation. The reversed target sequence and the getter experiment explain why ownership and the point of control transfer belong in the design as well.
