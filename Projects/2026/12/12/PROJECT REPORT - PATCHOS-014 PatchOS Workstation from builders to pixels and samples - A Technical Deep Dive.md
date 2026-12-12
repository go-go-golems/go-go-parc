---
title: "PATCHOS-014 – PatchOS Workstation from builders to pixels and samples"
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-014, PATCHOS-015, PATCHOS-016, PATCHOS-017, PATCHOS-018, PATCHOS-019]
tags: [project-report, patchos, typescript, browser, compiler-toolkit]
status: active
---

# PatchOS Workstation from builders to pixels and samples

A user opens a program written in JavaScript, changes the pitch of a note, and presses Play. The JavaScript that described the program has already stopped running. The sound comes from a browser audio graph containing a WebAssembly processor. Between the edit and the first audible sample, the workstation checks the edit against a state declaration, sends a request under an explicit permission, constructs a timed sequence, verifies the signal processor, compiles it, and starts a new voice. Each of these operations has a separate representation and a separate lifetime.

This chapter follows that edit. It also examines a second path through the system. A drawing becomes a PNG, a Markdown document refers to the PNG, and an exported workspace moves both files to a fresh browser profile. Both paths involve ownership. The editor owns a draft, the filesystem owns a committed revision, the audio service owns a voice, and a running application owns the permission to ask for work. Confusing any two of these leads to observable bugs, including stale saves and sound that starts after Stop.

![The desktop with its launch menu, recent files and four starting actions](_assets/patchos-v3-desktop.png)

## 1. What runs when the desktop starts

PatchOS is an application operating environment hosted by a browser. The host supplies process isolation, JavaScript execution, persistent storage, audio scheduling and display. PatchOS implements a narrower set of operating-system functions within one page. It schedules requests from application instances, associates permissions with owners, manages windows and files, and provides an installation format. It has no hardware boot sequence or native device drivers. The supported prototype target is desktop Chromium. The same HTML file can run from disk or from a stable local origin. Choose one origin for day-to-day work because the browser chooses storage by origin.

The build starts in `workbench/workstation/build.mjs`. It calls the shared document packer in `workbench/document.mjs`. A packer takes the JavaScript entry point, styles and several independently bundled worker scripts and writes one HTML document. Workers receive their own copies of the dependencies they execute. The resulting page can create the authoring and compiler workers from embedded text without fetching scripts. The audio worklet loads from an encoded data URL. This detail mattered in testing. Chrome rejected the Blob worklet module when the page was opened offline.

The desktop entry point in `workstation/main.tsx` mounts IndexedDB, builds the supplied application examples, verifies saved packages and starts React. Redux Toolkit keeps the ordered window descriptions. Moving an item to the end of the list brings it forward. A separate table holds live service clients, cleanup functions and application models. A browser resource such as an audio node cannot be restored by serializing its JavaScript properties. It therefore has no place in a saved window description.

```text
                         one HTML document
                  ┌─────────────┴─────────────┐
               desktop                    worker sources
          React + window state         author    compiler
                  │                       │          │
           application instance ← inert package      │
                  │                                  │
             request broker ──── audio service ──────┘
                  │                   │
             file service         AudioWorklet
                  │                   │
              IndexedDB          speaker output
```

The desktop contains two kinds of application. Files, Paint, the editors and the inspection tools are trusted React components. Their code ships with the desktop. Counter, Inventory, Art Tools and Synth Studio are packages that the desktop can build again from JavaScript. The manifest of a package declares windows and service imports. Its behavior is stored as data. This distinction is important when evaluating extensibility. A new pitch control can be written in package code. A new host capability, such as access to an additional physical device, requires trusted implementation work.

## 2. Building an application that outlives its author

Open App Studio and choose Synth Studio. The source editor uses CodeMirror through the shared `workbench/Editor.tsx` component. Build and verify starts a temporary worker with the local source, the public `PatchSDK` object and a `publish` function. The worker calls the script once, transfers a bundle and terminates. The script runs as trusted JavaScript. The worker provides a separate execution context and a termination point. It is not a security sandbox for code from strangers. Importing a JSON package follows a separate path that verifies data without executing source.

![App Studio showing the editable JavaScript that declares the score and display](_assets/patchos-v3-studio.png)

An intermediate representation, or IR, is a data structure that records operations for a later execution stage. A builder is an API for constructing that structure. Consider a control that increments a counter. The following expression is taken from the supplied Counter application.

```js
.on("up", act.event(t.unit).run(b =>
  b.set("count", b.get("count").add(1))))
```

The function passed to `run` executes while the application is being built. At that point there is no live counter. Calling `get` constructs a read operation, and `add` constructs an arithmetic operation that refers to the read. Calling `set` records a statement. A simplified representation of its statement array is shown below.

```yaml
- - set
  - count
  - $: add
    args:
      - $: get
        args: [count]
      - 1
```

At runtime, a click selects the event handler. The evaluator reads the current value of count and uses it as the operand of addition. Two windows built from the same source can have different counts because each model instance owns its state. The intermediate representation is common to the two instances.

![Wire view of the Synth Studio package with its declared imports and programs](_assets/patchos-v3-wire.png)

This separation has a practical consequence for data transfer. Symbolic expressions expose JavaScript methods while the builder is active. The browser cannot clone those methods into another worker. The first version of the brush compiler failed with a structured-clone error because it received live builder objects. The public program builder now materializes plain JSON at `build()`. This gives graphics, music and UI programs the same rule for crossing the worker boundary.

## 3. How a request obtains authority

A service is a set of named operations implemented by the host. A grant associates a particular application owner with a service and a list of methods. For example, the Synth Studio package requests the alias `audio` for the built-in synth service. The three methods in the example are `play`, `stop` and `setParam`. Inside a program, `b.cap("audio")` denotes the alias. The corresponding live grant resides in the broker. Copying the string from an exported package does not copy the grant.

![The shell showing the permissions requested by Synth Studio](_assets/patchos-v3-permission.png)

The code runs in three stages. The bundle verifier in `workstation/runtime.ts` checks program references, declared rights, widgets, handler links, state defaults and bounds. The action interpreter prepares changes against a candidate state. Finally, the kernel checks admission and dispatches the authorized operations. Here is a condensed description of one turn.

```text
receive handler name and event
check event against the declared schema
candidate = shallow copy of current state
evaluate statements with a work budget
record requests and check each required grant
check mailbox capacity and resulting state
publish candidate
submit requests
on reply, schedule the corresponding continuation
```

A continuation is the handler that processes a later reply. A failed request does not undo an earlier valid local turn. For example, an application may publish a “Preparing” status while the compiler is running. A later error handler changes that status to the diagnostic. A continuation marked with a latest key checks that no newer request has replaced it. This protects the displayed state. The service separately protects its own resources, as the audio example will show.

The kernel in `workbench/os/kernel.ts` records an owner, root, request number, destination, method and phase. A root identifies the initiating action across requests. A request number identifies one specific operation. Filtering by root distinguishes a chain of related operations from unrelated traffic in another window. A request may be queued before it is dispatched. Dispatch alone says nothing about successful completion.

![System Inspector filtered by the root of an actual request](_assets/patchos-v3-trace.png)

The request list groups phase records by request. The default view keeps metadata. Turn on **Capture bodies** before performing the operation to record its input and reply. The captured values remain in the current page and are excluded from the workspace archive. Capturing can retain text from documents, so the desktop displays a recording indicator. Stop capture to end collection and use Clear bodies to discard the stored snapshots. The history has a two-megabyte budget, equal to the maximum package size. The recorder summarizes binary objects by type and length and omits payloads larger than one allowed program.

Select a `synth.play` call and choose **Trace root**. The request to the synth and the delegated `compiler.compile` call share a root. The synth owns a separate compiler grant bound to the same application owner. This charges the nested request to the initiating application and lets cancellation propagate if the parent ends with an error. The inspector retains the handler name for the jump to the Action program. Opening an application’s **</>** button instead starts on its source. Host sources are text packed at build time. An imported package may omit source, in which case the program data remains available. Treat source supplied with an imported bundle as an annotation. It is not proof that the source produced those instructions.

![The JavaScript source browser with a list of packages and host files](_assets/patchos-v3-source.png)

![The Action program responsible for Play displayed as highlighted YAML](_assets/patchos-v3-handler.png)

The trace covers broker calls. An internal function call inside the audio service does not automatically become its own broker event. Inspect the compiler report for instruction provenance and the scope for processing evidence. Those answer different questions from a request trace.

## 4. The pitch edit as a state transition

The grid in Synth Studio is a list of sixteen records. A record contains a stable identifier, a MIDI pitch number and a Boolean gate. A gate determines whether to emit a note. The two fields are independent. A muted cell retains its pitch when the gate is closed, so a user can edit a rest before enabling it. Each cell contains a button and a numeric input. The package asks the list widget to arrange the cells in eight columns.

```js
const step = t.record({ id: t.u32, midi: t.u32, on: t.bool })
m.on("edit", act.event(step).run(b => {
  b.set("notes", b.get("notes").replace(
    b.event.field("id").sub(1), b.event))
  b.set("status", "Press Play to apply")
}))
```

The handler uses a one-based step identifier and a zero-based array index. It replaces one record in the candidate array. The view uses the stable identifier as a React key, which preserves the identity of the input element across updates. The numeric value changes while the element that owns keyboard focus remains the same.

Play passes the sequence and waveform into a Score program. A score defines events in musical ticks. The example sets 480 ticks per beat and uses an interval of 240 ticks between successive cells. Two cells therefore fit in each beat. Sixteen cells occupy 3,840 ticks, or eight beats. At 112 beats per minute the loop duration is

```text
seconds = 3840 ticks × 60 seconds/minute
          ÷ (480 ticks/beat × 112 beats/minute)
        = 4.285714… seconds
```

Suppose the first step is on and the user enters pitch 48. Its start tick is zero. The program emits a duration of 210 ticks, leaving 30 ticks of silence before the next step. The renderer obtains the oscillator frequency by taking 440 Hz as MIDI 69 and multiplying by two for each twelve semitones. Pitch 48 yields approximately 130.81 Hz. At 48 kHz the first note lasts 22,500 frames. The loop buffer has 205,715 frames because the renderer rounds its total length upward.

![Synth Studio with editable pitches, gate buttons, waveform controls and a live analyser](_assets/patchos-v3-audio.png)

To inspect the data crossing the boundary, enable recording, play once, edit step one from 36 to 48, select square wave and press Play again. Select the second `synth.play` request. **Changes** compares it with the preceding call from the same owner to the same method. The two input differences are `$.params.notes[0].midi` and `$.params.wave`. The note appears at index zero even though the displayed step is one. The Score expression tree did not change. This is a parameter edit. Editing the generator itself in App Studio changes the program carried in the request.

![Two Play requests compared by field path, including the original and replacement values](_assets/patchos-v3-changes.png)

The **Score** view separates that numerical program from the surrounding request. Its first repeat visits each step. The next conditional tests the gate, and the inner statement emits a note using the pitch field. The **Reply** view shows the status, the size of the processor and the generation acknowledged by the service.

![The Score instructions inside the captured Play request](_assets/patchos-v3-score.png)

![The reply after the processor acknowledged the new generation](_assets/patchos-v3-reply.png)

The score interpreter checks ticks, duration, pitch, amplitude, waveform, note count and execution work. A note event contains a normalized start and duration for the shared phrase renderer in `workbench/audio.ts`. Waveform changes require a newly generated phrase. In this implementation, Play applies edits to waveform, tempo, pitch and gates. Tone instead changes a live control in the running processor. That distinction explains why moving the Tone slider has an immediate effect while editing a note changes the status to “Press Play to apply.”

## 5. From a phrase to a running signal processor

The synth host in `workstation/instrument.ts` uses a single AudioContext with separate nodes per owner. Permission approval supplies a browser user gesture that can resume the context. The service compiles the processor in a worker and loads the shared AudioWorklet implementation. A worklet is code the browser invokes during rendering of audio blocks. The processor used here expects a block of 128 mono samples. At 48 kHz this corresponds to about 2.67 milliseconds of audio.

A phrase is a source of samples. Pulse is the language used to transform samples. The example effect stores the preceding output value in a state region called `last` and reads a coefficient from `tone`. For each incoming sample it evaluates

```text
difference = input − last
output     = last + tone × difference
last       = output
```

With `tone = 0.25`, an initial state of zero and a constant input of one, the first three output samples are 0.25, 0.4375 and 0.578125. The state at the end of a block becomes the initial state for the next one. A small coefficient changes the output gradually. A coefficient of one makes it follow the input exactly. The worklet checks a revision on control messages, updates the slot and writes it into the processor's memory before the next block.

```text
Play
  ├─ generate and check score
  ├─ verify Pulse → lower to Mid → emit Wasm
  └─ ensure shared processor is registered
               ↓
        create candidate voice at zero gain
               ↓
        receive processor ready
               ↓
        still the current generation?
            yes → retire old voice and enable new gain
            no  → discard candidate
```

A generation is a counter maintained by the service for one owner. Starting a preparation increments it. Stop increments it again, even if there is no active voice. The compiler may finish after Stop. Checking the generation after asynchronous operations prevents the late result from starting a voice. The old active voice remains available during compilation of a replacement. Changing a continuation key in the UI alone would leave the old request capable of starting sound.

The visual scope uses a lower-rate sample of the analyser output. The Frame program receives 128 points and emits a line segment for each adjacent pair. This creates 127 segments. A builder callback initially recorded its line command in the outer block, where the pair index had no value. The renderer reported a non-finite coordinate. The corrected builder captures the emitted body under the pairs instruction. A direct check counts segments, and the browser check reads both the measured peak and the worklet block counter. These measurements established that samples were processed. They do not establish how a particular speaker or sound card reproduced them.

![Audio counters observed through the System Inspector](_assets/patchos-v3-stats.png)

## 6. What can be learned from an instruction

IR Studio starts with the filter described above. Opening **Inspect Pulse** from a compiler request instead loads the actual input of that call. The editable view uses YAML. CodeMirror assigns separate styles to mapping keys, quoted strings and scalar values. On compile, the editor parses the YAML with alias resolution disabled and serializes the resulting data for the existing Pulse verifier. This preserves the language boundary and keeps presentation syntax out of the compiler. Compile and measure sends the current Pulse JSON and a test buffer to the compiler worker. The verifier checks the Pulse program independently of the author. The compiler then creates an internal graph and lowers it into Mid, the compiler toolkit's representation of functions, values and control flow. The Wasm backend emits a module and records origins. An origin relates a generated instruction to the earlier operation from which it was derived.

![The Pulse program passed to the compiler service](_assets/patchos-v3-compile.png)

![IR Studio editing the selected Pulse program as YAML](_assets/patchos-v3-pulse.png)

The listing, graph and explanation views reuse `workbench/Trace.tsx`. Select an operation and compare its inputs, its users and its origins. An input supplies a value consumed by the operation. A user consumes the result. An origin explains the compiler transformation. These relations need not agree. A single source repeat operation can generate a loop header, induction-variable update and exit branch, each with a separate use of the loop index.

![The Mid listing beside the control-flow graph of the compiled filter](_assets/patchos-v3-graph.png)

The Profile command instruments blocks. The test contains one second of mono audio at 48,000 samples per second. Dividing by 128 yields 375 calls to the processing function. The loop body should execute 48,000 times. Those are the counts visible in the captured Mid profile. A count of 375 for the loop body would indicate that only one iteration ran per block, even if the output contained some nonzero samples.

![Wasm instruction selection and the corresponding value neighborhood](_assets/patchos-v3-wasm.png)

For timing, the measurement code in `workbench/inspection.ts` warms up an uninstrumented module. It repeats a fixed workload long enough to reduce clock quantization error, then divides elapsed time by the pass count. One Chrome run compiled a 180-byte Wasm filter in 73.90 ms and rendered the one-second, 440 Hz test signal in 2.28 ms with peak 0.480. Compilation and rendering are different costs. Dividing 2.28 by 1,000 gives an offline workload ratio of 0.228 percent on that run. The measurement excludes the browser's device scheduling, UI rendering and the rest of the audio graph. It cannot predict underruns or report the CPU usage of a live performance.

The Wasm tab also exposes the emitted bytes and a download action. This provides a useful consistency check. The captured module starts with `00 61 73 6d`, the WebAssembly magic bytes. The executable module used by the audio service comes from verified Pulse compiled in a worker. The workspace archive never grants execution authority to an arbitrary uploaded Wasm binary.

## 7. Which UI program is running?

An installed package is the version the next launch will use. An open window holds the package object it received when it was created. To inspect a live application, select **System Inspector → Live UI** and select its window number. The desktop exposes two read operations to trusted tools. `ui.list({})` enumerates live window IDs, renderers, owners and revisions. `ui.inspect({id})` retrieves a snapshot for one window. Terminal exposes the same operations as `ui` and `ui 1` for window one.

For the baseline implementation, the snapshot is published in a React layout effect after rendering. It carries the state, resolved widgets and the View and Action programs from the mounted instance. The previous state belongs to the most recent transition. Inspecting a native React window returns metadata. Such a window has no declarative View program. Its source appears under Host Source.

![Counter after a local state transition. The previous count and current count are separate values.](_assets/patchos-v3-state.png)

![Resolved Counter widgets with paths, values and event bindings](_assets/patchos-v3-widgets.png)

![Counter View IR. The text binding reads a state field and formats the resulting value.](_assets/patchos-v3-view.png)

![The corresponding Action IR for Increment](_assets/patchos-v3-action.png)

The Counter example reveals an architectural omission. Before the follow-up service work, `open` in `main.tsx` allocates the owner and dispatches the Redux action itself. React creates the model instance. Clicking Increment invokes a local handler, replaces the state and triggers a render. Asking for a snapshot uses the broker. The increment itself creates no service request. A blank trace for Increment is therefore consistent with a changed counter.

## 8. Pixels, files and revisions

The second example begins with a brush function. The author specifies a footprint, or maximum region that a single stamp can affect. For a radius of 12, an inclusive square covers 25 by 25 pixels. A circular brush decides coverage by evaluating the squared distance from the center. Ink returns an opaque sample when the normalized squared distance is at most one. Mist makes the alpha channel fall toward zero at the edge. A package can contribute a new function. Art Tools supplies a cross whose coverage depends on the smaller of the absolute horizontal and vertical offsets.

The brush compiler in `workstation/brush.ts` checks the expression vocabulary and produces a Mid function with scalar inputs and four floating-point results. The results are red, green, blue and alpha. A small probe compiled a four-result function into 51 bytes and returned `[2,2,2,4]` for input 2. The production check evaluates radial coverage at the center, halfway point, edge and exterior. Canvas operations remain with the host. The generated function has no browser imports.

![Phase.png drawn through the Paint pointer path using multiple strokes](_assets/patchos-v3-paint.png)

The first implementation decoded the expression structure for every pixel. Chrome recorded stamp preparation times between 7.8 and 40.6 ms at radius 12 over two runs. Binding the expressions once reduced one run to 2.4–5.3 ms. The final Wasm path recorded 7.9, 3.2 and 0.8 ms for Ink, Mist and Cross. The last run used a different third brush and includes a JavaScript-to-Wasm call per pixel. These results support caching a completed stamp. They do not establish a uniform Wasm speed advantage.

Paint keeps two Canvas layers, saves the pre-stroke pixels for undo and restores them if the gesture is cancelled. Save PNG flattens the current composition. Opening that PNG restores its pixels, not the original editable layers. A per-stroke full-layer snapshot is a simple implementation for small surfaces. At 960 by 600 pixels and four bytes per pixel each entry consumes 2,304,000 bytes. The 64 MiB history cap accommodates 29 such snapshots. Large images would benefit from storing changed tiles.

The file service writes a Blob together with an entry ID, parent ID, name, MIME type and two revisions. Content and metadata revisions distinguish a write from a rename. A client saves with the content revision it read. The service compares that value with the current revision in the same IndexedDB read-write transaction as the update.

```text
editor A reads revision 1       editor B reads revision 1
A writes with expected 1   →    store commits revision 2
B writes with expected 1   →    conflict
B keeps its draft          →    Save copy creates another file
```

This is compare-and-swap. A separate read followed by an unconditional write would allow both editors to succeed, losing one edit. The test opened the same document twice and verified that the second draft remained available. A separate journal uses an editor-specific key to preserve unsaved text on reload. A recovered version opens as a new unsaved document. In the walkthrough, the browser recovered `Session.md` after reload and then saved it. A second tab observed the new `Phase.png` entry after a change notification. The notification tells the other tab to read the committed database.

![The saved note and the preview of the same workspace PNG](_assets/patchos-v3-note.png)

Markdown stores a relative link, `../Pictures/Phase.png`. Resolution starts at the document's parent. The file service checks each path against the authorized root, including the upward step. The preview uses Markdown with raw HTML disabled. It converts resource attributes into inert references before inserting markup and assigns local Blob URLs only after lookup. On refresh or unmount it revokes the old URLs. The local Browser follows the same reference from a saved bookmark.

![After reload, Browser resolves the bookmarked note and its picture](_assets/patchos-v3-browser.png)

## 9. A command and an archive

The Terminal command `ls | mime image/` builds a Pipe program. The listing operation produces pages of file records. The filter retains rows whose MIME type begins with the supplied prefix. The Art Tools package supplies a related fluent program called Pictures, which additionally projects each record to name and size. Both use the evaluator in `workstation/workflow.ts`. The terminal parser accepts a small grammar of commands and quoted arguments. It never evaluates the command line as JavaScript. Cancellation is cooperative between requests and rows. A submitted mutation can complete before the cancellation is observed.

![A Terminal query returning the committed PNG](_assets/patchos-v3-terminal.png)

A separate Reduce program counts completed and denied requests over the retained event interval. The visible count describes that interval, not all operations since boot. Request phases, queue limits, retained history and captured bodies have separate responsibilities. Increasing the history limit would not increase the number of simultaneous calls the broker accepts.

Settings exports a `patchos.workspace/1` document. The first four bytes encode the manifest length as an unsigned big-endian integer. The manifest describes entries, SHA-256 content digests, the ordered blob table, installed packages, theme and recovery records. Each distinct blob follows once. A digest detects a changed blob relative to the manifest. An attacker able to replace the manifest can also replace digests, so this mechanism supplies no publisher authentication.

![Settings after exporting the workspace](_assets/patchos-v3-settings.png)

The importer checks sizes, hashes, duplicate identifiers, graph structure and package schemas. It replaces the nodes, packages and journal together in one transaction. A corrupt copy with the final byte altered failed the hash check. A clean offline browser profile then restored the original archive, including a new directory and a renamed, separately built multi-program application. Launch permissions are acquired again. Installed source remains inert until the user explicitly builds it. Never build source from an untrusted package without reviewing it.

## 10. Service coverage at the baseline

The workstation handbook groups the intended interfaces into ten families. The table records the implementation at the point where the desktop first supported live UI queries. A row can contain a working application while the service contract is incomplete.

| Family | Execution path in the baseline | Outstanding boundary |
|---|---|---|
| Desktop and registry | Local catalog, file associations, Redux window actions | Explicit launch, window and lifecycle requests |
| UI | View and Action interpreted in the page, brokered inspection | Model ownership and event dispatch through a service |
| Files | Brokered operations, directory scope and transactional storage | Per-resource handles and bounded subscriptions |
| Documents | Brokered transforms, file revisions and editor-local drafts | Document sessions independent of the editor |
| Graphics | CTK brush worker, host canvas and Frame interpreter | Revocable surface ownership and resource calls |
| Synth | Brokered Score generation and transport | Independent instrument handles and streams |
| Audio | Shared context, worklet and verified Wasm | Separate voice authority and lifecycle |
| Telemetry | Kernel history, optional capture and Reduce snapshots | Scoped subscriptions and drop accounting |
| Workflow | Local plan executor calling the file service | Owned jobs and explicit cancellation |
| Clipboard and hypertext | Desktop clipboard calls and local link resolver | Brokered navigation. Remote reading is optional |

The table explains why a percentage would be misleading. There is a real kernel with resource limits and revocation. Some applications already send high-level programs, while others directly call trusted functions in the same page. The next useful experiment is to turn Counter into a complete service path and compare the resulting trace against the local baseline. It isolates the modeling question from audio and file complexity.

## Reproducing the observations

Run these commands from the repository root with the compiler toolkit submodule present.

```sh
cd workbench
pnpm install --frozen-lockfile
pnpm typecheck
pnpm check:workstation
pnpm workstation
```

Open `workbench/workstation/dist/patchos.html`. For a stable origin, serve the output directory on loopback. The ticket scripts accept a path to an installed Playwright module. PATCHOS-015 contains the live-window check. PATCHOS-016 exercises competing writes. PATCHOS-017 covers graphics and local navigation. PATCHOS-018 exercises sound and cancellation. PATCHOS-019 includes the transfer, gallery and request-comparison scripts. The gallery uses the stable origin at port 8173, while the other demonstrations use the file build.

The principal design reference is the imported `patchos-workstation.md` in PATCHOS-014. Its service inventory is in §2.2, the authoring and IR contracts in §§3–13, and the acceptance table in §16.2. The implementation and screenshots document specific observations. Independent third-party authoring, exhaustive schema verification and full conformance to that table remain separate acceptance work.
