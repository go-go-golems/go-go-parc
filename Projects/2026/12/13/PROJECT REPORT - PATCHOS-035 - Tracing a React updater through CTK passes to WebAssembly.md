---
title: "PATCHOS-035 – Tracing a React updater through CTK passes to WebAssembly"
aliases: ["PATCHOS-035 report", "Tracing a React updater through CTK passes to WebAssembly"]
date: 2026-12-13
created: 2026-12-13
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: "d4d714f9aade7bc0eb68b60a70d1ed750e97765e"
tickets: [PATCHOS-035]
tags: [project, project-report, patchos, compiler-toolkit, javascript, webassembly]
---

# Tracing a React updater through CTK passes to WebAssembly

The most informative line in the Counter application is the setter call on line nine. In a single expression React receives a closure, a lexical binding is read and an addition is deferred until React supplies the previous state. A compiler can specialize that addition even when the surrounding event handler needs the full dynamic environment.

```jsx
<button className="primary" onClick={() => setCount(n => n + 1)}>
  Increment
</button>
```

A developer inspecting the running program needs to establish four facts. Which function performs the addition? Which instructions did the compiler generate for it? Did the running session take the checked integer path? What does a timing observation for the updater tell us about the application? This chapter uses the implemented PatchOS compiler explorer and two small execution experiments to answer those questions.

The results are specific to the browser-hosted CTK backend, the applications in the local workstation and the recorded Chrome version. React and the browser provide objects and effects. The compiled module contains the control flow of the application functions and imports operations for dynamic JavaScript behavior.

## 1. Reproduce one state update

Open the locally built workstation, launch Counter and press Increment once. Open the source control in the title bar and choose **Explore ↗**. Select `f0`, the anonymous updater for the Increment button, and choose the **Compiler** layout. Select the checked integer body and the TJS input. Click the `i32.add` instruction in the bottom-right pane.

![The same addition selected in JSX, ign, typed JavaScript and the emitted Wasm](_assets/patchos-035-updater.png)

The source pane selects line nine. The original ign pane selects `%5 = add %a0, %4, slot=0`. The typed JavaScript pane selects the checked addition. The Wasm pane identifies the emitted `i32.add` and additional instructions with the same origin. The summary records a single entry and one integer completion. This last observation matters because the existence of a specialized export alone says nothing about how often the dispatcher selects it.

Several numbering systems appear together. A source line belongs to a file. A bytecode offset is local to a function. A value reference such as `%5` belongs to a particular intermediate representation. An instruction index in the Wasm pane identifies a position in the emitter's body array. A file offset would instead count bytes from the beginning of the binary module. Keeping these units explicit lets a reader check the mapping independently.

| Observed coordinate | Interpretation |
|---|---|
| `main.jsx` line 9 | JSX expression containing the updater |
| `f0@2` | Bytecode position shared by the immediate constant and the addition |
| ign `%4` | Constant one |
| ign `%5` | JavaScript addition |
| TJS `%3` | Checked signed integer addition |
| checked Mid `%2` | Machine-level addition with an integer result |
| Wasm body index 3 | Emitted `i32.add` instruction |
| 2,447 bytes | Size of the complete encoded module |

The updater receives its argument from React. The event closure `onClick#2` obtains the saved setter and constructs the updater. It does not read a numerical counter value and store an incremented field itself. Following the closure target in the bytecode listing distinguishes these roles. The same distinction is visible in the refusal reason for the event handler.

![The event closure reads an outer variable and retains the general body](_assets/patchos-035-callback.png)

## 2. Two exports can implement the same expression

The hosted backend in `workbench/ctk-js-wasm/compile.ts` constructs a CTK runtime module. The general lowering accepts reference-valued arguments and emits control flow directly in Mid. Dynamic operations use typed function imports. A constant site number identifies the attributes recorded for the original operation. The linker constructs the corresponding site table from the verified program.

The general body for the updater includes calls to obtain a constant, perform addition and charge control-flow operations. The explorer resolves function indices against the module's import section. For this build, `call 30` resolves to the host implementation of addition. The number is an index in this module. Another build can assign a different index, so the inspector derives its label from the actual import table.

The speculative compiler can additionally represent this body as typed JavaScript, abbreviated TJS. Its input assumes signed integer arguments and introduces an arithmetic check. CTK lowers that function into a second Mid body in the same module. The checked export takes numerical arguments and returns a numerical result. It can avoid a reference conversion and host operation at every original ign site.

```mermaid
flowchart TD
  A[React supplies previous state] --> B[CTK closure dispatch]
  B --> C{Eligible bounded leaf and valid arguments?}
  C -->|No| G[General js export]
  C -->|Yes| D{Detailed recording active?}
  D -->|Yes| G
  D -->|No| E[Checked i32 export]
  E -->|Overflow trap| G
  E -->|Success| R[Result to React]
  G --> R
```

The signed integer check protects a JavaScript property that is easy to overlook. The expression `2147483647 + 1` has the numerical result `2147483648`. A wrapping signed i32 addition alone would produce a negative number. In the checked listing, arithmetic and sign tests surround the sum. When the result cannot be represented on this path, the checked body traps. The dispatcher repeats the operation through the reference-valued Wasm body.

Repetition is permissible because specialization is restricted to effect-free leaves. A body that sent a service message before trapping could duplicate an effect on restart. The backend also excludes loops and nested integer calls from this bounded specialization. Those functions use the general body with per-operation fuel accounting. Non-integer inputs take the general path directly. They do not contribute to the arithmetic bailout counter.

![The general implementation and its dynamic operation imports](_assets/patchos-035-general.png)

The downloaded Counter module contains five general application exports, an extra checked updater, and the runtime exports `memory`, `abort` and `gc_count`. Browser validation succeeds. Executing it requires the matching host imports and site data. The standalone desktop already supplies those imports. The downloaded binary by itself is suitable for binary inspection and validation.

## 3. What a compiler pass can tell us

Earlier versions of the explorer cloned an ign function and inserted instrumentation operations. The comparison remains useful for checking where an execution counter belongs. It now lives under **Changes**, together with the comparison against a previous build. **Passes** uses CTK's instrumentation around the actual hosted compiler.

A pass visit and a new snapshot are different events. The optimizer may examine a function and decide that the current representation already satisfies its goal. CTK's `Tracer` records the visit, compares the rendered function with its preceding form and retains another snapshot when the representation changes. The pass selector shows unchanged visits and presents the preceding snapshot when one is selected. Initial inputs for separate dialects appear as explicit entries.

For the checked updater the recorded selector contains nineteen entries. Three are associated with TJS, including its input, check elimination and dead-code elimination. Sixteen belong to Mid, including its input, verification, optimization, legalization and preparation for emission. The checked Mid input had thirteen listing rows. Simplification left eleven. Legalization produced fifteen. These lengths include labels and function delimiters. They describe the text presented to the user and cannot be substituted for executable instruction counts.

![The Mid representation after simplification, alongside the final checked instructions](_assets/patchos-035-simplify.png)

This example also explains why the reader should avoid treating every reduction in row count as an improvement. Legalization has to express the checked operation in the target instruction set. The additional sign tests and trap are necessary for the overflow case described above. Retaining a row count without the original semantics would leave the reason for those operations unspecified.

The **Timings** control displays self time aggregated across the instrumented module. A pass can visit multiple functions and run repeatedly. The values belong to a replay with observation enabled. They exclude uninstrumented work outside the stages CTK reports. The preparation duration shown near the binary size is a different measurement, taken when the application first obtained its module. Execution recording, in turn, times calls made after the session starts. None of these measurements is a CPU utilization percentage.

## 4. How a Wasm instruction finds its source

The first browser test exposed a small but consequential error. Selecting `i32.add` led to the correct line of JSX and the wrong ign value. The constant and addition both had the bytecode position `f0@2`. Choosing the first operation with that position selected `%4 = smi 1`.

The compiler already preserved more precise data. `emitModule` accepts `keepOrigins` and records the Mid contributors of emitted instructions. CTK's workbench `identify` function returns an identity and the transitive identities of values from which the current value was derived. `printFunction` uses the same identifiers in listing rows. The inspector can join the two sets of data inside a single compilation.

```text
inputRows = printFunction(selectedIgnFunction)
for each row with an identity
    index[row.identity] = row.number

for each emitted instruction
    origins = all ancestor identities of its Mid contributors
    matches = distinct input rows indexed by those origins
    if matches contains exactly one row
        attach that row to the instruction
    preserve the recorded bytecode location when unambiguous
```

For the specialized addition, the saved origin probe recovered Mid `%2`, TJS `%3` and ign `%5` in succession. For the general imported add operation, Mid `%9` linked directly to ign `%5`. Both variants can therefore lead to the same original application operation. A synthetic local access without an original contributor remains visible without a fabricated source target. Where only a bytecode position is available, the explorer can still navigate to the recorded position.

The numeric identities are allocated within the compilation. An identity allocated in the browser worker cannot be compared to an arbitrary value ID created in the desktop realm. The worker resolves identity to a row in the original function while all the relationships are available. The explorer receives an ordinary record containing text, contributor references and any resolved row or offset. The final browser assertion checks the selected operation in both ign and TJS, in addition to checking the JSX line.

## 5. Keeping a trace consistent with a running program

Always storing all intermediate functions would increase launch work and memory consumption for every process. Instead, opening the Compiler layout requests a replay for a specific function. `workstation/wasm.ts` sends a decoded program and a function name to the hosted compiler worker. `ctk-js-wasm/inspect.ts` selects the original name and its two potential export names in a Tracer. The whole module is still compiled, preserving the context of optimization and import assignment. Observation is limited to selected functions.

When the application or policy already has a prepared image, `compilerTrace` checks length and each byte against the image before returning a verified result. The most recent detail per executable is retained for refresh. The computation can be shared, but a live session's call counters are read separately. A new interaction does not require another compilation merely to update the display.

The browser fixture saved the full Counter module and validated it using `WebAssembly.validate`. Its SHA-256 digest was `d08ee25481b02d6e198d9af2194cb7dffb069e3922d5fccddeb30e42bd36574d`. The earlier standalone fixture from PATCHOS-033 produced the same digest. This comparison checks the specific binary used in the experiment. It makes no claim about reproducibility across future compiler revisions.

Three service paths supply the input.

- A live trace resolves the running owner and window, checks that the caller can inspect the target and reads the existing session. It checks the same target again after the worker returns.
- A build trace resolves an owner-scoped receipt for the project. It can compile a draft without mounting it. A second lookup confirms that the requested receipt is still available.
- A policy trace resolves the current scheduler build and compares the replay against the prepared program used for simulation.

Each path returns copied data. A client does not receive a live reference to the cached code or statistics. The ordinary trace query remains available without backend replay. This keeps source navigation, lightweight agent queries and recording independent of expensive compiler inspection.

![An uninstalled Coding Agent draft with the constant three in its checked body](_assets/patchos-035-draft.png)

The draft test supplied a scripted agent response through the model interface. The actual tool edited `app.js`, changed the updater to add three and requested a build. The compiler pane showed `i32.const 3` and labeled the program as a draft. The revision view reported removal of the immediate one and addition of the immediate three. The application remained available for review before installation.

The policy example used the scheduler's weighted selector. Its module matched the prepared bytes and had four functions and eighteen imports. The compiler kept the selector general because the function created a lexical context. Service Lab can display this result with the same explorer component that inspects an installed React program.

![Service Lab inspecting the scheduler selection function](_assets/patchos-035-policy.png)

A second cold-launch timeout appeared during this work. PATCHOS-034 separated the broker's waiting time from the worker's own watchdog. The worker could still exceed its five-second allowance while completing translation, lowering, optimization and emission together. The compiler RPC now allows one existing five-second budget for each of those four measured phases, for a total limit of twenty seconds. This is a single watchdog for the combined request. A separate timeout per phase would require additional progress messages. The change is local to the compiler call. The broker, policy execution and other workers retain their previous limits.

## 6. A controlled measurement of two closures

The experiment in `scripts/02-compare.cjs` isolates call execution from program preparation. It uses the actual Counter source. A minimal React fixture captures the updater passed to the setter and invokes that closure with the previous count 41. A second program implements `function read(row) { return row.count + 1 }` and receives an object with `count` equal to 41. Both return 42. Neither timing includes DOM reconciliation or the latency of dispatching a browser event.

The interpreter baseline uses a separate CTK HostRuntime with its original dispatcher. The general Wasm control uses the same compiled module description with the checked exports omitted from the export section in the fixture. The normal execution mode receives the full emitted module. This distinction prevents the cost of a recording observer from being included in the general control. The object reader has no integer export, so it requires only the first two cases.

Before timing, each mode processes the signed overflow input and must return 2147483648. Calibration then doubles the common batch length until the fastest observed batch meets a duration target. The smallest initial positive clock step observed in this run was about 0.1 milliseconds. Allowing one step of rounding at each endpoint gives a nominal 0.2 millisecond interval error. Dividing by a one percent target gives twenty milliseconds. Calibration is approximate. The actual timed object batches include a 19.3 millisecond observation.

Each contender takes each position in the execution order once. The full raw data is saved, including the invocation count, accumulated sum, duration and derived nanoseconds per call. Every batch checks its sum against 42 times the iteration count. Timings below are medians of the observations in Chrome 138.0.7204.168 on the recorded machine.

| Body and executor | Calls per batch | Observed batch durations in ms | Median µs per call |
|---|---:|---|---:|
| Updater, original ign | 65,536 | 298.0, 305.5, 270.5 | 4.547 |
| Updater, general Wasm | 65,536 | 65.9, 105.9, 65.2 | 1.006 |
| Updater, checked dispatch | 65,536 | 53.6, 50.4, 30.6 | 0.769 |
| Object reader, original ign | 16,384 | 78.5, 79.1 | 4.810 |
| Object reader, general Wasm | 16,384 | 19.3, 19.9 | 1.196 |

The checked session recorded 327,680 entries including the initial overflow case and calibration. Of these, 327,679 completed in the integer export. The single bailout used five metered operations in the general body. The general-only control recorded 1,638,400 metered operations for 327,680 entries, exactly five per entry. These counts independently establish the execution mechanism behind the two timing series.

The checked median is approximately 5.9 times faster than the interpreter median for this updater. The object reader also improved with general Wasm. Neither observation isolates the cost of a single import. The general dispatcher changes control-flow execution, argument handling and the cost of traversing the IR. A particularly slow general batch and the spread among the checked batches show the limits of a short run. These measurements support further investigation of repeated application work. They provide no estimate of complete application speed or sustained CPU load.

## 7. Reproduction map

The implementation and browser evidence are committed at `d4d714f` in `2026-12-13--pulse-ir` with the compiler-toolkit submodule at `1a6f87b`. The workstation builds with `pnpm workstation` in `workbench`. The two TypeScript targets and `pnpm check:workstation` passed. The output is the single file `workbench/workstation/dist/patchos.html`.

The scripts and raw captures live under `ttmp/2026/12/13/PATCHOS-035--inspect-ctk-compiler-passes-and-measure-webassembly-execution`. The browser scripts accept the local Playwright module path as the first argument. Use a fresh checkout or copy the result directory before replacing measurements.

| Script | Working directory | Result |
|---|---|---|
| `01-origins.cjs` | workbench | Compilation equality, stage names and emitter contributors |
| `02-compare.cjs` | workbench | Browser timings and aggregate path counters |
| `03-explorer.cjs` | repository root | Live source selection, download, validation, recording and screenshots |
| `04-draft.cjs` | repository root | Private edited build and revision comparison |
| `05-policy.cjs` | repository root | Scheduler build and prepared-image comparison |
| `06-lineage.cjs` | workbench | Exact ancestry for both addition implementations |

For code review, begin with `ctk-js-wasm/inspect.ts`, follow `workstation/wasm.ts` into `trace-service.ts` and `programs.ts`, then examine `Explorer.tsx` and `Compiled.tsx`. This order distinguishes the evidence obtained from the compiler, the authority to obtain it and the interaction that makes it useful to a developer.
