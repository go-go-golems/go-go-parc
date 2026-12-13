---
title: "Following a JavaScript call through two optimizer configurations"
aliases: ["CTK-WB-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-WB-001]
tags: [project, compiler-toolkit, workbench, javascript, optimization, compiler-visualization]
status: complete
---

# Following a JavaScript call through two optimizer configurations

A useful compiler workbench can answer two separate questions. What happened to this call as the compiler lowered the function? What changes if the compiler makes a different inlining decision on exactly the same input? The first question requires observations at real pass boundaries. The second also requires a clear account of what the compiler ran again.

CTK-WB-001 connected JavaScript to an existing multi-language workbench and subsequently replaced manually encoded settings with descriptors from the toolkit. This chapter follows a small experiment through the worker, stage graph, IR snapshots and capture reader. It also records two initially incorrect conclusions about the inliner and the evidence that corrected them.

## The boundary between the workbench and the compiler

The workbench has a shared package and a host application. The package in `packages/workbench` defines editor state, project storage, the compiler adapter, trace records, value tracking and the inspection views. The application in `apps/workbench` connects those facilities to concrete compilers. The JavaScript adapter lives in `src/js/compiler.ts`.

The page and compiler use separate execution contexts. The page knows how to render projects and snapshots. A compiler worker can retain live IR values, analyses, a profiling result and runtime layout information. A separate runner executes a trusted program in Ign. Cancelling an execution should not destroy a compiler state that the reader still wants to inspect. Cancelling the compiler itself discards its graph. A new compilation then starts with a fresh worker.

```mermaid
flowchart LR
  UI[Project and inspection views] -->|files and compile options| C[Compiler worker]
  C -->|summary and Ign snapshots| UI
  UI -->|target request| C
  C -->|pass records and listing| UI
  UI -->|explicit Run| R[Ign execution worker]
  R -->|output| UI
  JSON[Read-only capture] -->|validated display data| UI
```

A project in function-body or script mode can request native inspection if its program is supported by the whole-program compiler. A linked module project uses bytecode and Ign. The module session performs linking and instantiation for execution. This is a real difference in compiler capabilities. The choice of mode determines which target controls the page can offer.

A second standalone JS viewer would have been simpler to start. It would also have required separate solutions for source locations, comparison, project persistence, keyboard selection and value tracking. The adapter approach let the new compiler share those operations with C while retaining its own training and execution policy.

## The smallest example establishes the path

Open **Twice** and compile its entry.

```javascript
function twice(x) {
  return x + x
}
return twice(21)
```

The default output is bytecode. Instructions have offsets within a function. The same numeric offset can occur in many functions, so the JS adapter uses a function identifier together with the offset to look up a position. A position remains effective until the next marked instruction in that function. When the adapter translates to Ign, the resulting values retain these locations.

The adapter prints a bytecode listing with instruction notes and links to the Ign values produced from each offset. A source expression can create several values. The data model therefore permits a collection of value identifiers at an instruction. A branch can also point to a target line in the listing.

Choose RV32 for native inspection. In the sample trace the addition appears as `add` in Ign, `float64_add` in TJS and `f64.add` in Mid. The RV32 lowering reaches the double-precision addition helper `__adddf3`. The compiled image includes runtime routines and call entry points in addition to the function body. The source function's direct entry is the useful starting point for studying its arithmetic. A uniform entry can also unpack arguments for calls using the general convention.

The trace test follows this addition from its source through its intermediate representations and verifies the presence of the helper. The test also checks the selected function's symbol range, bytecode links and native instruction notes. It makes no assertion that every future build uses the same register numbers or binary offsets.

### Why recording one call did not produce an inliner experiment

The first browser check expected to see `tjs.inline` after recording a profile of Twice. Both the served and file versions of the page failed that check. The invocation count explained the result. The example calls its function once. The compiler's current policy in `apps/js/src/narrow.ts` uses a threshold of ten for deciding which functions qualify for profile specialization. A profile can be perfectly valid while containing no qualifying code.

The appropriate fix was to keep this small example for the representation change and add another program whose dynamic behavior actually meets the optimization policy.

## A controlled inlining experiment

Open **Inline a hot call**. Its source is in `apps/workbench/projects/js/hot-call/main.js`.

```javascript
function twice(x) {
  return x + x
}

function sum(n) {
  let result = 0
  for (let i = 0; i < n; i++) result += twice(i)
  return result
}

return sum(10)
```

The loop executes the same call site ten times. Its values are twice the integers zero through nine. The expected sum is `2 × (0 + 1 + … + 9) = 90`. This gives us a small input with a known result and the exact number of calls needed for the current policy. It also gives us two functions with distinct roles. The operation being transformed is a call in `sum`, so inspecting the callee `twice` by itself cannot answer the question.

### Run the experiment

1. Open **Settings**, check **Profile once** for this trusted input and inspect the program. Select `sum`.
2. Open **Passes**. Find the first TJS snapshot, labelled `speculate`, and locate the `call_direct twice` instruction marked `hot`.
3. Move to `tjs.inline`. Pin the resulting snapshot. Check the operations copied into the caller.
4. In Settings change **Inline budget** to zero. Check **Profile once** again and inspect. Keep the same entry, source, source mode and traced functions. The stage list should show `reuse profile`.
5. Compare the new output of `tjs.inline` with the pinned snapshot. The hot call survives with a zero budget.
6. As a separate experiment clear **Eliminate redundant loads** and repeat the inspection. The selected pipeline omits `tjs.eliminate-loads`.

The fourth step controls a source of variation. If the entry had side effects or produced input-dependent observations, recording another training run might supply a different set of facts. The session reuses the existing observations for the settings comparison. The saved project retains the budget and load-elimination choice. Training remains an explicit action because it executes code.

### Two incorrect tests of whether the call was inlined

The original regression expected the inlining pass to report no change when the budget was zero. It failed. Reading `apps/js/src/inline.ts` explains why. After considering candidates, the pass removes temporary continuation information from calls left in the graph and simplifies the result. Either operation can change the rendered IR even if no call was copied.

The next test checked that the text `call_direct twice` disappeared completely in the default configuration. That failed too. The optimized function includes a generic continuation. A call corresponding to the same source site can remain there even when the specialized region has already incorporated the callee.

The final test uses a precise observable. It selects the direct call marked hot in the input and checks for that call in the output of the inliner. The normal budget removes it. The zero budget retains it. The test also verifies that disabling load elimination removes that stage. This distinguishes three facts that a UI can easily conflate.

| Observation | What it establishes |
| --- | --- |
| A pass has a step record | The pass ran on the selected function |
| The record contains a changed snapshot | The printer observed a change relative to the previous snapshot |
| The hot direct call disappears | The candidate of interest has disappeared from that region |

The assertions refer to the known input and transformation in this fixture. In a different program dead code elimination can also remove a call. A general explanation of a transformation needs the selected pass, the before and after states and the value's recorded history.

## Reuse inside the compiler worker

A compile request creates the bytecode and verifies it. The worker translates to Ign and records a summary. Native preparation is lazy. The browser can inspect bytecode without executing the training program or allocating a linked native program.

For a successful single-file compile, the adapter retains the entry name, source text, source mode, trace selection, summary and graph. A matching request reuses bytecode and Ign. A change in trace selection also matters because the user may now need Ign snapshots of a function omitted from the previous request. A failed compile or a module project does not enter this single-file reuse path.

During native preparation, `jsCompilation` supplies the stage graph described in [[CTK-API-001 report]]. The settings input determines which optimizer configuration runs. The optimizer receives a private copy of specialized TJS. The trace surrounds the actual optimization of this copy. Mid lowering is a separate stage.

The worker can release the graph's reference to the linked result before optimizing Mid for the current inspection. It retains the prepared Mid artifact for backend requests. Each backend receives its own clone because legalization for one target can change the operations and types that another would see. The browser exercise switches between RV32, x86-64 and AArch64 and checks for the corresponding machine IR and assembly.

The hot-call regression counts the worker messages for two configurations. The bytecode generator ran once. Recording ran once. The later native request reused the profile. Editing the file to contain `return 7` ran the generator again and removed `sum` from the function list. This last check is essential. Reusing the wrong input would also have produced a low run count.

## Generating controls and resolving documentation

At bundle time `build/bundle.ts` obtains the source-mode choice descriptor and the two optimizer descriptors. The page receives data describing labels, types, default values, bounds and help. It can build a selector, numeric input and checkbox without importing all the optimization code into its rendering path. The worker still interprets the submitted values through the compiler's own definitions.

A dynamic description needs a different point of evaluation. A `bailout_state` can report its continuation site and number of saved values. A `call_direct` can identify the selected target and whether the profile classified the site as hot. That information exists on a live compiler value. `packages/workbench/src/trace.ts` resolves the operation's help while printing the function and includes a text description with the line. The follow panel escapes the text before inserting it into the page.

This distinction also determines what a capture can preserve. A JSON file cannot invoke the author's original callback. It can preserve the explanation the compiler supplied for the exact value displayed in that snapshot. The capture reader checks the field as text.

## Reproducing inspection from a file

A Node user can create a read-only capture of the restricted experiment. Run this from the repository root with a new destination filename.

```sh
npm run capture -w apps/workbench -- :hot-call /tmp/hot-call-zero.json \
  --target rv32 --fn sum --train --max-callee 0 --no-eliminate-loads
```

Import the file through **Settings**. Format `ctk-js-workbench/2` records the source, summary, bytecode and native listings, resolved descriptions, target and optimizer settings. A capture contains source text and should be shared only with readers entitled to see the source. The reader projects the fields it uses, checks indices and ranges, and omits executable bytecode objects and native images. The imported project is read-only. Version 1 captures need regeneration because they cannot state the two new settings.

The regression inserts artificial executable fields into a capture and confirms the decoded representation omits them. It also follows a value using the decoded snapshots and compares the sequence with the saved data. This checks both the data boundary and the usability of the trace.

## Evidence and remaining limits

The local workbench gate in `CTK-WB-001/sources/wb-final.txt` passed 31 scheduled items. The shared package passed 28 tests in each toolkit check mode and the application passed 44 in each mode. Both type checks and the Chromium exercise passed. I repeated the same 31-item check on the isolated review branch at `9fbd6b1`. All 31 passed. The browser exercise covers served and standalone file operation. The focused pipeline cases separately exercise the real assembly capture, validation and the hot-call comparison.

The worker holds one active revision. It does not implement a persistent service or cache arbitrary intermediate states from every pass. Recorded help is a description of the observed instruction. It cannot recover information the compiler never recorded. A change in training input, the selected target or the source revision has different consequences, and the stage list makes those distinctions visible.
