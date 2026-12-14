---
title: "PATCHOS-031 – Following an update through the PatchOS compiler and runtime"
aliases: ["PatchOS Compiler Explorer", "PATCHOS-031 report", "Profiling CTK JavaScript in PatchOS"]
date: 2026-12-13
created: 2026-12-13
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: "74d54c374429b3c598d31ea7099f2a1e51a72987"
tickets: [PATCHOS-031]
tags: [project, project-report, patchos, compiler-toolkit, javascript, profiling, debugging]
---

# Following an update through the PatchOS compiler and runtime

I clicked **Increment** once. The number in Counter changed from zero to one. The program executed 112 operations in the JavaScript interpreter. Only five belonged to the function that computed the new number.

It is tempting to look for the addition in the button's click handler. Open that handler and you will find a call to a function obtained from an enclosing scope. Follow the argument of the call and you will find another function. That is where the addition occurs. The remaining 107 operations tell us something about how a React program responds to input.

PatchOS is a browser desktop whose applications can be written, compiled, launched and examined inside the desktop itself. The Compiler Explorer added in PATCHOS-031 gives its development tools a common way to answer three questions. What instructions did we compile? Which of them did this instance execute? What evidence connects the instructions to the source we are reading?

> [!summary]
> A single source line can create several functions. A single bytecode can define several values, or none. The explorer keeps the identifiers for those objects separate.
>
> The running application can switch to an instrumented copy of its interpreter program without losing its closures. A measurement belongs to that instance. A comparison of two separate builds has different evidence for matching their instructions.

## 1. Find the computation

The example below comes from the Counter application in `workbench/workstation/apps/examples.ts`. React's `useState` returns the state observed in this render and a function for scheduling an update. The two buttons use different ways of specifying the next state.

```jsx
const [count, setCount] = React.useState(0)

<button onClick={() => setCount(0)}>Reset</button>
<button className="primary" onClick={() => setCount(n => n + 1)}>
  Increment
</button>
```

The expression `() => setCount(n => n + 1)` creates a closure. A closure pairs a function's code with access to the bindings it needs from the scope in which it was created. Here the binding is `setCount`. The button can invoke the handler long after the component function has returned because the closure retains access to that binding.

A function passed as the new state has a special meaning here. It tells React how to compute the next state from the pending one. The identifier `n` is the parameter of this function. Its value comes from React. The click handler can be created without knowing what number `n` will be when the updater executes.

The difference is observable even without an interpreter. If two calls to `setCount(count + 1)` occur inside a single handler, each reads the same captured `count`. If two calls pass `n => n + 1` instead, each updater reads the pending result of the preceding update. To understand what the program means, we must identify the function passed to the setter.

### Read the executable

Launch Counter, use the **</>** button on its title bar and choose **Explore ↗** in System Inspector. The function selector includes `Counter`, `onClick`, `onClick#2` and `f0`. Select `onClick#2`. Look for the load associated with `setCount`, the creation of a closure and the call. Follow the closure link into `f0`.

The function names in this paragraph identify this particular build. Inserting another anonymous function earlier in the source can change their numbering. The durable way to find the updater within a build is to start with the closure instruction. Its constant names a function address. The executable contains the table that relates this address to a function body. Two inferred names that both read `onClick` cause no ambiguity in that lookup.

![Counter's updater in Source, Bytecode, ign IR and Graph](_assets/patchos-031-graph.png)

*Figure 1. Selecting the add highlights the JSX declaration on line 9, the bytecode at offset 2 and the corresponding operation in block b0. The word “declaration” in the status strip describes the precision of the source mapping.*

The lower left pane is short enough to transcribe in full. The bracketed operands belong to the bytecode. The left column is an offset measured from the beginning of this function.

```text
fn @f0 · 0 registers
  0  Ldar a0
  2  AddSmi [1], [0]
  5  Return
```

The bytecode machine has an accumulator, an implicit location in which many instructions read or leave a value. `Ldar a0` copies the first argument to the accumulator. `AddSmi` adds the small integer encoded by its first operand. Its second operand identifies a feedback slot. `Return` returns the accumulator. The header reports zero local registers because this calculation needs no separate local temporary. It still has a parameter.

The upper right pane shows what the compiler toolkit, or CTK, made of these instructions. An intermediate representation is a program expressed in operations chosen for the next phase of processing. The JavaScript frontend calls this representation `ign`. In the PatchOS host runtime these operations are directly interpreted.

```text
fn f0(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = smi 1
    %5 = add %a0, %4, slot=0
    ret %5
}
```

We can calculate the result without referring to the accumulator. Let the argument `%a0` equal zero. Definition `%4` supplies one. Definition `%5` takes zero and one as inputs. The return uses `%5`. The first two operations establish a context and transfer control to the first bytecode block. They count as executed work even though neither performs arithmetic.

This form is called static single assignment, or SSA. Each value has one definition. We can ask for all the places that use `%4` or for all the inputs of `%5`. The **Value** pane answers those questions using CTK's def-use information. The **Graph** pane answers a different question. It shows where control can go next.

### One instruction can have several meanings in the next representation

Select `Ldar a0` at offset zero. The explorer reports that there is no corresponding ign instruction. The translator recorded the current SSA value of the accumulator as `%a0`. It did not need a new operation to copy it. Select offset two and the situation reverses. Both the constant and the add came from this instruction.

| Bytecode | Effect during translation | Operations in the body |
|---|---|---|
| `Ldar a0` | Remember the parameter as the accumulator | None |
| `AddSmi [1], [0]` | Construct the constant and add the previous accumulator | `%4` and `%5` |
| `Return` | End the block with the current accumulator | `ret %5` |

This table explains why the viewer cannot synchronize panes by selecting row number two in every pane. There is no general one-to-one mapping. A selection can identify an offset even if there is no value, and a value can lead to an offset shared by other values.

## 2. Separate the package from its executions

A PatchOS application begins as an outer JavaScript program. It uses PatchSDK to declare a manifest, resource requirements and one or more programs. In the simplest case the argument of `.react("main", source)` is a string containing the component. A larger application supplies an entry filename and a map of modules. The outer program and the text it contains have distinct source coordinates.

The author worker evaluates the outer builder. The JSX compiler transforms the component syntax into JavaScript and CTK compiles it to bytecode. The encoder in `workbench/bytecode.ts` records instructions, constants, function addresses, module linkage and position tables. The result is an executable data structure in a program resource whose dialect is `ctk-js/1`. It contains no running React state.

A launch gives this package an owner. An owner is the identity to which PatchOS assigns permissions, pending requests and cleanup callbacks. The desktop creates each declared window and asks the UI service to mount the program selected by its model. The service compares the supplied executable with the resource bound to that window. A session then establishes the runtime in which closures execute.

```mermaid
flowchart TD
  A["Project files"] --> B["builder.build"]
  B --> C["Package containing CTK bytecode"]
  C --> D["Build receipt for the caller"]
  C --> E["Registry launch and window creation"]
  E --> F["ui.mount verifies the bound program"]
  F --> G["Session with HostRuntime"]
  D --> H["trace.built translates owned bytecode"]
  G --> I["trace.live reads the session module"]
  H --> J["Selected function and CTK snapshots"]
  I --> J
  G --> K["Optional recording of executed sites"]
  K --> L["Runtime pane"]
  J --> L
  J --> M["Source, bytecode, values and graph"]
```

For a single string the runtime uses `decode`, `translate` and `HostRuntime`. For modules, `ModuleSession` links the files, maintains bindings and constructs a host runtime. Both paths give the explorer a module of functions. Both paths also keep application execution separate from static inspection. Looking at the compiled draft of a file manager must not run its startup code or subscribe to changes in the filesystem.

### Which Counter are we looking at?

Suppose a developer opens Counter twice, changes the updater in Studio and builds it. There are now three subjects of interest. The two live windows have different state. The draft may have different instructions. All three can have the same application ID.

| Question | Selection | Lifetime |
|---|---|---|
| Which package is this? | Manifest ID, such as `local.counter` | Across installations |
| Which successful build? | Caller identity and build receipt | While retained by that caller |
| Which running target? | Owner and, where applicable, window ID | Until that session closes |
| Which function? | Program and function ID | Within the chosen executable |
| Which instruction? | Function and bytecode offset | Within the chosen function |
| Which value survived a transformation? | CTK identity and origin information | Within the traced compilation |
| Which service call? | Broker request number | While the relevant events remain available |

The receipt is the request number of the successful build. The number is useful for navigation. Possession of the number alone confers no right to read the build. The service first looks up the calling owner in a weak map. It then tests the requested number against the receipts retained for that owner. The automated check uses a distinct owner object with the same visible fields to verify that the lookup fails.

App Studio retains successive successful builds. Coding Agent establishes a baseline when it loads a project and keeps the draft separate. That distinction matters after several edits. The agent should be able to explain how the current proposal differs from what the user opened. Repeated intermediate builds should not silently move the comparison point.

### A small service interface

The mutable compiler objects remain in the host. Applications ask for ordinary records through the existing broker. The following calls illustrate the interface inside a component whose manifest grants these operations. The Studio and agent packages receive the build operation. The inspector receives the live and profiling operations. The string `trace` in the calls below is the alias declared by the package. For example, in `apps/desktop-apps.ts` the manifest of the inspector includes this requirement.

```js
.require("trace", {
  iface: "trace/1",
  source: "builtin:trace",
  rights: ["live", "profile"]
})
```

For a static example, use the builder and trace permissions from App Studio instead. The caller supplies a project with the outer script in `code` and the named module texts in `files`.

```js
const result = await os.call("builder", "build", project)
if (result.diagnostic) return result.diagnostic

const updater = await os.call("trace", "built", {
  build: result.trace,
  fn: "f0"
})
```

For the running counterpart, obtain `owner` and `windowId` from the observed window. A background service has no window ID. The same live query is useful before, during and after recording.

```js
const target = { owner, windowId }
await os.call("trace", "profile", { ...target, start: true })
// Perform the interaction in the target window.
await os.call("trace", "profile", { ...target, start: false })
const observation = await os.call("trace", "live", {
  ...target, fn: "f0"
})
```

Reading a live trace can disclose application source. Request capture omits the trace service bodies. Telemetry also excludes these diagnostic queries from the ordinary request list. Otherwise opening a large program would immediately create another copy of its diagnostic representation in the data being inspected. The trusted host still executes React components in its own realm. These grant checks govern the service interface. They are insufficient as a general sandbox for hostile JavaScript.

## 3. Construct a navigable function

The key implementation decision is to keep CTK's snapshot format. An `IRSnapshot` includes a function name, a sequence of printable lines and a block table. A line may carry a reference, an identity, source information, help text and a record of how the value was constructed. Each block records its name, its label's line index and its successor names. The existing workbench graph renderer consumes this structure.

The session retains the original module. For a built program the service decodes and translates the resource lazily, caching the module by the retained wire object. Opening a function clones the module and traces the selected function on that copy. Cloning the module costs more than cloning a single function would, especially for a large editor. It uses CTK's existing copy operation and preserves references between functions. Formatting, detailed lineage and the visible comparison are restricted to the selected function.

### Three independent joins

The word “origin” is ambiguous. It might refer to the bytecode that generated an operation, the source that produced a bytecode, or a value from an earlier stage. Each requires a different lookup.

1. CTK's JavaScript translator sets a location such as `f0@2`. Its final numeric suffix identifies the bytecode offset. The function and executable restrict the lookup.
2. The executable maps instruction offsets to positions. Its encoder also records a declaration line where available. In the example, line 9 is a declaration fallback. Position information refers to the transformed code. The JSX transform preserves line breaks here, but this does not establish exact JSX columns.
3. The workbench's `track` function uses value identities and recorded origins to follow one value through a series of snapshots. An earlier row can move while its value remains unchanged.

The distinction also matters in the opposite direction. In Inventory, line 16 declares a nested function called `add`. The enclosing component creates the closure there. A search for the first instruction on line 16 therefore found offset 64 in `Inventory`. A reader clicking the declaration expected to read `add`. The source navigator now checks declarations first. The parent’s bytecode still lets the reader inspect the creation of the closure.

![Inventory's add function and the guard that branches before an update](_assets/patchos-031-studio.png)

*Figure 2. A source declaration selects the nested function. Its guard reads the captured text, obtains trim and tests the result. The branches beneath b0 describe possible continuations. The declaration itself has no instruction at that source line.*

Try selecting a branch in a function with two possible results. The graph can show both successors even if a recording enters only one. This is the distinction between reachability and execution. The workstation check compiles a function that returns `n + 1` for a truthy argument and `n - 1` otherwise. It records the first execution path and invokes the other path on a separate runtime. The add site counted one and the subtract site counted zero in the recorded instance.

### Why a dock belongs inside the applications

A developer may want source and bytecode next to each other while reading a handler, then give most of the window to the activity history while recording. The workbench already provides a dock with split panes, tabs, draggable dividers and saved layouts. Starting its full page would take ownership of the browser document. PatchOS already owns that document and manages several application windows.

The explorer uses the toolkit's `Dock` and a React portal for each pane. A portal renders part of an existing React component into a chosen DOM element. The dock determines where that element is placed. React retains the selection and event handlers. Dragging a tab changes the arrangement without rebuilding the compiler module.

The dock listens for events at document scope. The workstation therefore shares one physical dock between tools. Opening another explorer transfers the dock, dismisses the previous surface and creates fresh destinations for the portals. The implementation avoids accumulating document listeners each time a developer revisits a program. The cost of this choice is that only one docked explorer can be active at once. A saved layout describes pane placement. It contains no application source or measurement data.

## 4. Measure a running program without restarting it

A call counter can tell us that `f0` ran. It cannot tell us which branches of a larger function ran or where to place an execution count in the listing. To answer those questions, give each executable operation a site number. Insert a new operation immediately before the original one that increments the counter for that site. This transformation is a compiler pass. The **Passes** pane shows its effect.

The smallest experiment was to compile `function inc(n) { return n + 1 }` once and save its closure. With the original module installed, `inc(1)` returned 2. With a copy containing five inserted operations, `inc(2)` returned 3 and the counter reached five. After restoring the original module, `inc(3)` returned 4 and the counter stayed at five.

Why did a closure created before the experiment execute the new instructions? In CTK's `apps/js/src/runtime.ts` the closure retains its context and the host runtime. On the interpreted path it calls `rt.module.run(fn, actual, rt)`. Resolving the module at invocation time allows a later invocation to execute a different copy of the same function. React can keep its existing handler. We do not need to unmount the component or recreate its state.

### Count operations, including those without results

An early probe used the result ID as the counter index. The first attempt failed with `patch_hit.index is int, got null`. A jump can execute without producing a value. A return can use a value without defining another one. Any indexing rule that requires an SSA result will miss part of the work.

The implementation assigns a dense site index within each function. It also records the row in the original snapshot and the bytecode offset when there is one. The following pseudocode follows `workbench/workstation/trace.ts`. The line index starts after the signature. Each block consumes a label row before its operations.

```text
line = 1
sites = []
for block in function.blocks:
    line += 1
    for operation in copy_of(block.values):
        if operation.kind is neither arg nor phi:
            site = length(sites)
            sites.append(site, line, offset_of(operation))
            insert patch_hit(site) before operation
        line += 1
```

The copy of the iteration sequence is important. Inserting a probe changes the block. Iterating the modified sequence risks visiting an operation again. CTK's own interpreter binds block arguments and resolves incoming phi values before executing the ordinary operations. The insertion pass skips those two kinds for the same reason.

The op definition lives on the ign dialect. A weak map associates each recording host runtime with its counter callback. If the op definition captured the first application's counters, a second window using the same dialect would update the wrong profile. With the current arrangement the callback is selected by the interpreter context passed to the op's evaluator.

![The real profiling transformation and a value tracked across it](_assets/patchos-031-pass.png)

*Figure 3. The pass inserts five probes in the updater. The definition of the constant moves from displayed row 6 to row 9. Its use by the add remains unchanged. The three preceding insertions account for the shift.*

### A transformation can change the execution limit

The interpreter charges one unit of fuel for each operation it executes in its main loop. Fuel bounds the amount of work in an invocation. If the original path executed `k` charged operations, the instrumented path executes `2k`. Leaving the limit unchanged would cause the profiler to reject a program that previously completed near the limit.

The session doubles its existing fuel while using the paired probes. It restores the original value on stop. This rule follows from the exact insertion pattern. If a later implementation instruments only block entries, the equation will change. Simply retaining the factor of two in that version would allow some programs to do more application work while observed.

A hit occurs immediately before an operation. A count of one at a call establishes an attempted call. A callee that throws still produces a hit. To investigate completion, inspect the subsequent path, any async outcome and the corresponding broker reply.

### How the pass comparison works

For inspection the program runs the transformation inside `tk.instrument` and a named `tk.stage`. A CTK workbench `Tracer` captures the input and changed output of the function, along with history and stage timing. An unchanged step can occur without an additional snapshot. A prototype that assumed every step had an IR attempted to compare the input with an absent second snapshot. The correct operation is to traverse the recorded snapshots, preserving the metadata for stages that ran.

Two kinds of comparison appear in the same pane. For the instrumentation pass the before and after snapshots describe one compilation. The comparator uses identity and origin records. For two independently built drafts the comparator receives `sameCompile = false`. It aligns text. An unchanged name such as `%4` in the second build has no special evidentiary status. Editing an earlier expression might have assigned that number to an unrelated value.

The host runtime goes directly from ign to interpretation. The explorer reports the actual insertion pass and the time taken to perform that inspection. It makes no claim to have run a native optimization pipeline. The existing Pulse audio tools have their own lowering and WebAssembly stages.

## 5. Read the recording as a measurement

In System Inspector choose **Execution**, then **Record**. Return to the running Counter, click Increment once and stop the recording. **Refresh** takes a snapshot if you want to leave recording active. The program list is sorted by work. The events below it are ordered by observation time. These orders answer different questions.

![A recorded click showing the handler, state update, updater and render](_assets/patchos-031-recording.png)

*Figure 4. The upper table sorts the functions by executed operations. The first function to run appears second in that table. The event list below gives the order of execution.*

Here are the counts from the standalone Chrome run. The recording began after the initial mount. The right column divides the work of each function by the sum of all three counts.

| Function | Interpreter entries | Executed operations | Share |
|---|---:|---:|---:|
| `onClick#2` | 1 | 8 | 7.1% |
| `f0` | 1 | 5 | 4.5% |
| `Counter` | 1 | 99 | 88.4% |
| Total | 3 | 112 | 100% |

The event sequence explains the distribution. The handler enters, calls the state setter, and React invokes the updater. The component then runs and reads state through `useState`. The separate browser assertion reads the displayed number. It observed 1. After stopping the recorder, another click produced 2. That last observation checks that the restored program continued from the state reached while recording.

The implementation recognizes a setter by the identity of the function returned by React's `useState`. The runtime observes that return at the call boundary and keeps the setter in a weak set. On a later call it can recognize the same function even if the developer gave it a different variable name. This explains why the recorder can identify a setter that was created before recording began. It does not record the state value, the arguments sent to the setter or the resulting DOM tree.

The denominator, 112, is the sum of the original sites reached across the three functions. Each probe increments exactly one of those sites. The probe instructions themselves are excluded. If we counted the probes as application work as well, merely enabling measurement would double the reported operation count.

The table concerns CTK interpreter work. A call into React counts as one operation at the call site, regardless of how much native JavaScript React runs internally. The cost of updating the DOM and painting pixels is outside the operation count. A conclusion that rendering used 88.4 percent of the CPU would be unjustified.

### Time has a different unit and a different scope

The runtime times each entry into the copied module's `run` method. It saves the previous frame, records the start time, forwards the invocation and restores the frame in a `finally` block. A nested invocation receives a separate counter array. On return the preceding frame becomes current again. This detail is also necessary to attribute a service request made after a nested call.

The displayed durations are inclusive. A synchronous outer invocation that calls another function includes the inner interval. Adding the durations can therefore count time twice. The observer also consumes time. Counts are more useful than small elapsed-time differences when studying the five-operation updater. For an asynchronous request, the distinction between execution and waiting becomes more significant.

The recorder retains event rows under the existing PatchOS history and byte budgets. It discards the oldest rows first. Per-site counts accumulate for the recording. Consequently a long recording can contain more function entries in the totals than are still visible in the event list. Stopping preserves the last sample for inspection. If you stop, click again and refresh, the visible application changes but the recorded counts stay fixed. Starting again creates fresh counters.

## 6. Follow one asynchronous request into another process

Picture Summary is a background program. The Terminal application calls it when a user enters `pictures`. The service asks the file system for a directory listing and calculates the number and total size of image files. The following excerpt comes from `workbench/workstation/apps/Pictures.js`.

```js
export async function summarize(input, os) {
  const serial = ++requests
  const listing = await os.call('files', 'list', { all: true })
  const images = listing.rows.filter((row) => row.mime.startsWith('image/'))
  const result = totals(images)
  return { serial, ...result }
}
```

First determine whose instructions are of interest. Recording Terminal shows the caller. For this experiment select **Processes → Picture Summary → Explore** and start a recording there. Run `pictures` in Terminal. On completion stop the recording and select the `files.list` event.

![Service recording with the files.list call, bytecode offset and source statement](_assets/patchos-031-service.png)

*Figure 5. The recorded call is associated with request 40. The selected operation belongs to the service at bytecode offset 176. The lower source pane shows line 10. Select the request number to inspect the communication.*

In this run there was one invocation of the public service method. Its function entered the interpreter twice and executed 63 operations in total. The first interval ends when the function suspends at the await. The reply provides the input needed to resume the same logical computation. The resumed portion enters the interpreter again. The local variable `serial` is incremented only once.

```mermaid
sequenceDiagram
    participant T as Terminal
    participant B as Request broker
    participant P as Picture Summary
    participant F as Files
    T->>B: pictures.summarize
    B->>P: Invoke service method
    P->>B: files.list
    B->>F: Dispatch directory request
    Note over P: First execution interval ends
    F-->>B: Directory rows
    B-->>P: Resume with listing
    Note over P: Filter images and compute totals
    P-->>B: Summary with one serial number
    B-->>T: Deliver result
```

Two independent identifiers are useful. An activation identifies a logical asynchronous invocation. A request number identifies a single communication with the broker. One activation can issue several requests. A nested request has a parent and causal root. The root allows System Inspector to isolate the related work. A request number alone cannot identify an SSA value.

The association with an instruction is made when the request is issued. The preceding probe recorded a site in the current interpreter frame. The broker assigns a request number and invokes the session's request callback. The profiler records the function, current site, service method and number together. When navigating back from a request, the explorer looks for that recorded event. If there is no precise site it can use available activation metadata, or indicate the absence of a corresponding instruction. It cannot reconstruct a full instruction trace from an old request log.

### Pausing an asynchronous handler

Attach the debugger to Picture Summary and run the command again. The debug build contains statement checkpoints. An asynchronous checkpoint can suspend the computation and let the rest of the desktop continue accepting input. Choose **Explore** on a paused frame. The screenshot shows the statement before the directory request.

![Debugger navigation to the serial assignment in Pictures.js](_assets/patchos-031-paused.png)

*Figure 6. The selected source statement is line 9. The compiled instructions include a read of `__patchTrace`. Debug builds contain code for the checkpoints themselves.*

The debugger and the profiler answer complementary questions. A checkpoint can expose a source statement and a bounded description of locals. A profile can show which instructions executed and how often. An inserted checkpoint contributes operations to a debug build. The earlier recording remains a previous sample until we start another one. The sequence of events from that sample should not be attributed to the new pause merely because the panes appear together.

Press **Back**, continue and detach. The second request returns serial 2. This test checks a lifetime property. Exploring the suspended program did not run it a second time, cancel its pending request or destroy the continuation that the debugger resumed.

## 7. Let a coding agent inspect its own proposal

An agent that edits a program has a specific comparison to make. Did the generated instructions change in the way the user requested? A source diff can establish which bytes the editor modified. A compiler diagnostic can establish that the edit is invalid. A comparison of compiled functions can explain a valid edit in terms of the operations that the runtime will execute.

The PatchOS Coding Agent has one model tool, `eval`. The host executes its JavaScript body in a disposable worker. The project API already offers file reads, edits, a build operation and bytecode queries. This ticket adds `trace` to the same project object. No additional tool registration is required.

```js
const p = await os.apps.open()
p.file('app.js').edit('n + 1', 'n + 3')
const build = await p.build()
if (!build.ok) return build.diagnostic

const t = await p.trace('f0')
return {
  changes: t.changes,
  add: t.lines.find(row => row.text.includes(' = add '))
}
```

The call is specific to this version of Counter. For an unfamiliar program first inspect `(await p.trace()).functions`. The returned selection includes the function's lines, source locations where available, inputs, uses, basic blocks and pass summary. A query after a further edit requires a fresh build. Otherwise the agent could explain an instruction from an earlier draft as if it belonged to the current text.

![The draft changes a constant to three while retaining the add](_assets/patchos-031-draft.png)

*Figure 7. The left panes show the draft and its bytecode. The comparison on the right uses text because the inputs were compiled separately. The green row defines three. The red row defined one.*

The test returned the following two changes. It also identified the inputs of the addition as `%a0` and `%4`, with `ret` consuming its result.

```diff
-    %4 = smi 1
+    %4 = smi 3
     %5 = add %a0, %4, slot=0
```

Searching only for changes in the line containing `add` would miss the entire edit. The operation is the same. A defining operand has changed. This is a practical reason to let a coding tool query dependencies as well as raw listings.

The host checks that the submitted files match the current build before delegating a trace read. The worker cannot supply a live target for this operation. It receives a projection of the selected build, subject to the existing tool result budget. Installation still requires a separate action by the user. The browser exercise supplied a deterministic model response so that the exact edit was reproducible. The approval, worker, compilation, trace lookup, comparison and review UI all ran in the workstation. This verifies the programming interface. It does not measure how reliably a remote model chooses a useful query.

## 8. Reproduce and extend the experiment

The implementation described here is PatchOS revision `74d54c3` with compiler-toolkit `1a6f87b`. The repository is `/home/manuel/code/wesen/2026-12-13--pulse-ir`. The standalone build used Node 24 and the repository's pnpm lockfile. From the project root, run the following commands.

```sh
git submodule update --init compiler-toolkit
cd workbench
pnpm install --frozen-lockfile
pnpm workstation
pnpm typecheck
pnpm check:workstation
```

Open `workbench/workstation/dist/patchos.html` in Chrome. The compiler and the recorder are local. An authenticated model provider is unnecessary for the Counter or Picture Summary experiment.

The source directory for this work is `workbench/workstation/`. The table follows the order in which a new developer might investigate an unexpected selection.

| Question | Start reading here |
|---|---|
| How was the JSX transformed? | `jsx.ts` and `../bytecode.ts` |
| Which program did the window mount? | `desktop.ts` and `ReactSession.tsx` |
| Who can read this trace? | `apps/desktop-apps.ts`, `trace-service.ts` and `supervision.ts` |
| Which lines came from the compiler? | `trace.ts` and CTK's `packages/workbench/src/trace.ts` |
| Which operations ran? | `profiling.ts` and CTK's `packages/toolkit/src/function.ts` |
| How is a request linked to the operation? | `ReactSession.tsx` at `onRequest` and `../os/kernel.ts` at `send` |
| How do the views stay synchronized? | `Explorer.tsx` and CTK's `packages/workbench/src/compare.ts` |
| What can a model return? | `coding.worker.ts` and `coding.ts` |

The ticket directory is `ttmp/2026/12/13/PATCHOS-031--compiler-explorer-for-patchos-developer-tools/`. Its `scripts/01-probe.mjs` isolates the switch between modules. Run it through `node --input-type=module` on standard input from `workbench`. The remaining scripts run from the repository root with the path to the Playwright module as their first argument. `02-explorer.cjs` tests the click and restored execution. `03-agent.cjs` exercises the proposal and the Studio declaration lookup. `04-service.cjs` follows an asynchronous request and a paused service. The scripts write their figures under the ticket's `sources/screenshots` directory.

### What a new execution target would have to supply

Consider a future backend that compiles the updater to machine code. The current record establishes that the interpreter visited the operation at `f0@2`. It cannot establish that an optimized machine program executed a distinct addition. An optimization might combine it with another operation or remove it altogether. Such a backend would need to supply its own stage snapshots, origin records and execution measurements.

The same question arises on a smaller scale in the example we already have. The parameter load at offset zero disappeared during translation. The program still used the parameter. The constant and add at offset two became two definitions. The instrumented program then gained an operation before each. At every step the useful explanation depends on retaining the relation between the two representations and stating what the relation establishes. That is what lets a reader begin with a number on a button and finish with an account of the computation that changed it.
