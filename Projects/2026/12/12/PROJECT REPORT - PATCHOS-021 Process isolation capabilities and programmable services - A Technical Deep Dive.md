---
title: "PATCHOS-021 – Process isolation capabilities and programmable services"
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-021]
tags: [project-report, patchos, typescript, browser, compiler-toolkit]
status: active
---

# Process isolation and resource ownership in PatchOS Workstation

Open Counter, Inventory and Synth Studio. Start the synthesizer. In System Inspector, select **Processes** and terminate Synth Studio. The active audio resource disappears, Inventory keeps watching its directory, and the next Increment updates the existing Counter. Then select **Permissions** and revoke Inventory's file grant. Inventory remains open, its stream count falls to zero, and Save reports that access was denied.

These two operations distinguish process termination from capability revocation. Termination ends an execution and releases all its resources. Revocation withdraws a particular authority. A useful operating system must distinguish both operations from closing a presentation or uninstalling a package. This chapter examines the implementation of those distinctions in the single-file browser workstation.

![Three application workers and the host Inspector. The synth owns a playing voice.](_assets/patchos-021-processes.png)

The implementation spans commits `90424ad`, `d13e2e2` and `7e2dec9`. Paths are relative to `workbench/workstation/`. The earlier article on [registry, desktop and UI services](https://parc.yolo.scapegoat.dev/note/projects/2026/12/12/project-report-patchos-020-registry-desktop-and-ui-service-lifecycle-a-technical-deep-dive) describes the launch protocol. We will start with the consequences of moving the model to a separate execution thread.

## 1. What belongs to a process

PatchOS gives an owner to each launch. The kernel tracks the owner's grants, scheduling credits, pending jobs and liveness. The desktop associates windows with that owner. A package can declare several windows and models. Each mounted model gets a dedicated Web Worker, so the process count and worker count can differ. A trusted native application also has an owner and grants. Its React code runs in the host realm and contributes no persistent model worker.

A grant records a specific owner, service and set of permitted methods. A handle identifies a resource or subscription under those rights. A file ID can be stable across sessions, while the right to read its contents belongs to a particular launch. This is why a saved workspace can contain a file ID without authorizing a restored application to open it.

| Object | Established by | Lifetime |
|---|---|---|
| Installed package | `registry.install` or boot registration | Until replaced or removed from storage |
| Owner | `runtime.ts:connect` | Launch through last window or explicit termination |
| Window | `desktop.openWindow` | Until release |
| Model worker | `process.ts:startProcess` | Mounted model |
| Grant | `../os/kernel.ts:Kernel.grant` | Until revoked or owner destruction |
| Stream attachment | `runtime.ts:listen` | Until replacement, unsubscribe, revocation or shutdown |
| Audio generation | `instrument.ts:play` | Until superseded, stopped or released |

Inspect the PID column alongside the window number in the figure. They come from separate allocation mechanisms. A user can launch Counter repeatedly under one installed ID. Each launch receives a fresh owner, state record and handler environment. The process table groups windows by owner and presents valid grant targets. It derives a playing indicator from the audio service's active generation.

## 2. Where the code executes

Building an application and running it involve separate workers. During authoring, `author.worker.ts` executes the trusted JavaScript builder and publishes data. The host validates that package. At launch, `desktop.ts` passes the selected bundle, model and input to `process.ts`. The latter uses `../os/host.ts:spawn` and `call` to construct a worker from the offline document and exchange messages on a MessageChannel.

```text
page                                               model worker
registry.launch
  desktop.openWindow
    ui.mount           ─── mount(spec) ─────────→  analyze expressions
                                                   mountModel
                       ←── frame + analysis ────  evaluate View

React control
  ui.event             ─── event(path, data) ───→  resolve active binding
                                                   execute Action
                       ←── frame + effects ─────  commit revision
    files.write
                       ─── reply(id, value) ────→  run continuation
                       ←── frame + effects ─────  publish status
```

`model-compiler.worker.ts` owns the interpreter, current bindings, timer callbacks and continuation table. A frame contains the resolved tree, widget inventory, state, transition, diagnostic and revision. The renderer can display this data without evaluating the package. The worker never receives the host's grant object, AudioContext or DOM node.

An effect descriptor carries a local continuation ID, an import alias, a method, arguments and a program name. Suppose the alias is `storage`. Only the supervisor knows which live grant was issued to this launch for `storage`. It resolves the alias and invokes the kernel under the captured owner. Supplying a different number inside the arguments cannot change that owner. The local ID lets the worker settle the correct Promise even if several requests finish out of order.

The worker uses a batch per incoming turn. After settling a reply, it yields one microtask so the interpreter's registered continuation can stage its effects before the batch is returned. A timer has no inbound reply port. In that case the worker schedules an unsolicited publication at the end of the turn. The supervisor accepts increasing frame revisions. This prevents an older delivery from replacing a newer presentation.

### State and external effects

The Action interpreter validates a candidate state before publishing it. It also checks the package's declarations and limits the number of outstanding worker continuations. Live kernel admission occurs on the host. A grant can disappear between the turn and the dispatch. Consequently a valid state commit does not imply a successful external write. Inventory's Saved status is set by the success continuation. Its error continuation reports a failed operation. The distinction matters for every application that reports progress before an asynchronous effect completes.

An event's parent context stays in the host closure. The supervisor forwards the same root budget when a reply triggers another effect. Mount, signal and timer turns can also initiate work, so `runtime.ts:newTurn` establishes a host root for a batch without an incoming event. A fresh budget per reply would let a continuation chain evade the bound. The existing kernel limits nested calls, pending jobs and request duration. Worker isolation by itself would provide none of this accounting.

## 3. The CTK pass and its exact scope

Open **Live UI**, select Counter and choose **CTK**. The YAML report lists graphs by program name. For Counter the View graph reads the count and formats it. The Action graph for `up` describes the assignment.

![Counter's expression report, with a View read and the start of the Increment handler](_assets/patchos-021-ctk.png)

```text
id   operation    type      inputs    detail
 0   read         u32       []        count
 1   constant     number    []        1
 2   add          number    [0,1]
 3   write        u32       [2]       count
```

`analysis.ts` constructs a CTK IR with the edges fragment. The graph builder emits a CTK operation and a small display record for each expression. The display record stores input node numbers instead of compiler objects, so the result can be cloned into the Inspector. `../pulse/src/ctk-validation.mjs:acyclicTypedSSA` runs CTK's SSA verifier and checks graph reachability, acyclicity and block signatures. The workstation pass supplies the domain knowledge for numeric operands and assignments.

A minimal experiment verified a read-and-add graph using this existing Pulse pass. The module did not expose the expected `functions.length` property in that probe. Recording display nodes during construction avoided a dependency on that internal representation. The focused test in `check.ts` now asserts the four operations above. It replaces the right operand with text and requires a diagnostic containing `add needs two numbers`. The arithmetic check is performed in the workstation graph builder. The structural pass alone cannot determine what addition means for an application field.

The limits are significant. The pass runs at model mount. It represents expression dependencies in a straight-line graph per program. Branch bodies and loop expressions are visited for analysis. Actual conditional execution and repetition remain in the bounded Action interpreter. Dynamic record access, collection contents and reply values still require runtime evaluation. The CTK report certifies the expression graph within those limits. It does not establish full static typing, prove control flow for the whole application or emit UI WebAssembly. The existing Pulse and Brush compilers do emit executable WebAssembly.

## 4. A directory subscription from source to revocation

Inventory's source in `apps/examples.ts` declares a storage import with a watch right. On mount it requests `files.watch`. Its reply handler binds a signal. The following excerpt shows the essential program structure.

```js
form.on("watching", act.reply("directory/1", "watch", t.unit)
  .run(b => b.subscribe(b.result, {
    key: "directory",
    handler: "changed"
  })))
  .on("changed", act.signal(t.unit)
    .run(b => b.set("changes", b.get("changes").add(1))))
```

The kernel supplies the issuing grant ID in the service context. The watch endpoint returns a descriptor identifying the grant and operation. On receipt of the subscribe effect, `listen` checks the owner, validity, permitted method and registered producer. It also applies the existing per-owner outstanding-work limit to stream attachments. The key belongs to this model. Rebinding the same key detaches the previous producer.

The file producer computes a snapshot of visible metadata using the same ancestry check used by file operations. When storage changes, it compares the new visible metadata with the previous snapshot. A change outside the selected directory should not trigger a signal about another user's files. The producer sends a unit value. It does not broadcast the contents of changed documents.

![Inventory received a directory signal and a successful save reply](_assets/patchos-021-watch.png)

A unit signal is an invalidation notice. The supervisor retains the latest pending value while a previous delivery is running. Multiple mutations can therefore result in a single notification. The displayed count measures deliveries. Applications needing an authoritative view should list or read the directory again. The current metadata comparison scans entries on changes and is appropriate for the small demonstration workspace. An indexed change feed would be a useful improvement for large directories.

![After file revocation Inventory retains its UI and dialog grants and has no active stream](_assets/patchos-021-revoked.png)

The kernel's revocation callback detaches streams whose grants are no longer valid. In the browser exercise the Inventory worker remained alive. Its stream count fell to zero and Save produced a permission diagnostic. This is stronger evidence than disabling a Save button. The operation still reached the point where authority had to be presented.

## 5. Audio and graphics have different delivery requirements

The scope has a continuous source of samples. `instrument.ts` owns the active player and obtains the latest time-domain data. A scope subscription publishes 128 samples, matching the Frame program's input, along with the rate, module size and block count. The existing presentation and statistics policies run at 30 and 10 updates per second respectively. `Scope.tsx` consumes these values and evaluates the drawing program. The audio worklet continues independently. Its processing rate is not the display refresh rate.

The synth retains a generation number. Replacing or stopping a voice invalidates outstanding preparation. On process termination the host stops the active and pending players, detaches the scope and terminates the model worker. The process experiment observed three persistent workers before termination, two afterward and zero after all package windows closed. These are lifetime measurements. They do not measure playback latency, processor utilization or acoustic quality.

Drawing has a different requirement. Dropping intermediate points can change a line. `apps/Paint.tsx` gathers positions until an animation frame and submits them in order. It flushes the batch before finishing a stroke. The graphics service resolves the caller's surface using the owner from the request. The DOM binding stays in the host. `graphics.open` obtains compiled brushes, sets up the layers and returns names. `start`, `points`, `finish`, `undo`, `redo` and `png` operate on the existing surface.

![The graphics service rendered colored strokes and exported Phase.png](_assets/patchos-021-paint.png)

The exercise cancelled an initial stroke with Escape and drew the colored curves. Saving encoded the composited canvas as a PNG Blob. A separate file request committed it under Pictures. The drawing program and the encoder do not need to know which application will open the image next.

![Markdown resolving the saved image inside Session.md](_assets/patchos-021-note.png)

The Markdown editor inserted the image into `Session.md`. Browser then requested `patch://workspace/Documents/Session.md`. The hypertext service delegated resolution and text reading under the browser owner's grants. The preview resolved the image reference with the document directory as its base. This exercise covers the file namespace, document base and image lifecycle across three applications.

![The local Browser rendered the saved Markdown document and its image](_assets/patchos-021-browser.png)

## 6. Delegated services and observation

Terminal obtains installed Pipe programs with `registry.programs`. The Pictures button starts `workflow.run`. The service retains one cancellable job per Terminal owner and delegates directory calls through `runtime.ts:delegate`. That function looks up the issuing owner's sender and supplies the parent context. The nested file operation is subject to its own grant and shares the request root. Cancellation is checked during traversal. The service returns ordinary result data and any requested file to open, leaving window creation to the desktop.

![The workflow root includes the directory listing and a bounded Pipe plan](_assets/patchos-021-workflow.png)

The test runs Pictures before it saves the drawing. An empty result is expected in that order. Select the workflow request and trace the root to distinguish an empty successful directory read from a request that never reached storage.

Inspector subscribes to `telemetry.watch`. The producer samples process, permission, program, instrument and request state at the existing half-second UI interval. A producer can deliver new snapshots without issuing another inspection request for every refresh. Body capture excludes telemetry and UI inspection replies to avoid retaining copies of diagnostic state inside its own history. Body recording is optional and can expose local text. Disable it and clear the buffer after a debugging session.

## 7. Restoring a workspace in another browser profile

The final experiment created a directory named Studio Desk and installed an edited Art Tools package as New Toolkit. The test closed its windows before exporting from Settings. The archive contained ten filesystem nodes and one installed package. The original page had no remaining model workers. The archive still contained enough data to reconstruct the application.

![New Toolkit launched in a fresh offline profile, with the restored directory behind it](_assets/patchos-021-restore.png)

The test flipped the last byte of a copy and required a hash mismatch. It restored the original archive into a fresh offline profile, queried the directory by name, launched New Toolkit and waited for its content. Integrity checking detects corruption of this kind. It does not authenticate the publisher. Importing a data package and executing author JavaScript remain separate actions.

## 8. Reproduction and engineering limits

From `workbench/` run `pnpm typecheck`, `pnpm workstation`, `pnpm check:workstation` and `pnpm check:os`. The offline exercise is `scripts/01-browser.cjs` in PATCHOS-021. Run it with Node from the repository root, passing the installed Playwright module path. It opens the packed file in Chrome with networking disabled. The recorded version was Chrome 138.0.7204.168. The final single document measured 1,451,941 bytes, up 55,481 bytes from the preceding service milestone.

For a source review, start with `desktop.ts` and `process.ts`. Follow one event into `model-compiler.worker.ts`, then examine `presentation.ts` and `runtime.ts`. Inspect `catalog.ts` for trusted application rights and `main.tsx` for the remaining host integrations. Cross-check the worker definitions in `build.mjs`. A missing worker in the packed document can be invisible in a source-only review.

This is a browser-hosted OS prototype. The kernel, storage transactions, service dispatch, trusted React utilities, canvas adapter, browser permissions and Web Audio context remain on the page. Model workers isolate application execution. They do not provide a native process security boundary for arbitrary author JavaScript. Host tools still execute trusted code, and a long host-side operation can affect the desktop. The browser supplies scheduling, storage, hardware access and audio execution. Those limits define what the experiments establish and where further engineering would have to begin.
