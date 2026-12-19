---
title: "Running a generated application in its own Sculpt window"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, sqlite, relay]
tickets: [GENODE-046]
---

# Running a generated application in its own Sculpt window

The first version of Observatory starts at 06:00. Its display reads 7 kW. Clicking **Next hour** advances the selected reading to 07:00 and displays 16 kW. The second version starts at 09:00. The same button advances it to 10:00 and displays 40 kW.

This small program lets us investigate three kinds of state on the Sculpt desktop. Its initial hour is part of a saved HTML document. Its current hour lives in a JavaScript variable inside one executing window. The decision to keep that window running belongs to a different process. Replacing the document, changing the hour and closing the window affect different objects.

The distinction matters when a language model supplies the program. Relay is a workbench in which a conversation can contain tools, charts, documents, images and small HTML applications. The Slop implementation calls a complete program of this last kind an *artifact*. Relay can also ask a JavaScript function to calculate a result from the workbench. That function has no user interface. Both operations accept source text, yet they require different capabilities and different rules for termination.

In GENODE-046 we changed where Relay executes these programs. An artifact can open in a dedicated Blink window managed by Atlas, the desktop shell. A calculation can execute in a disposable standalone V8 process. We kept the original application’s tool handlers, version history, diff view, snapshot format and console capture. The changes are concentrated at the points where those handlers request execution.

For this investigation we used a fixed, local [HTML example](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/19/GENODE-046--generated-applications-and-isolated-computation/scripts/observatory.html). The readings represent a simulated day of solar generation. Their predictability gives the experiment an observable answer for each action. The HTML, worker bodies and subagent prompts in the automated checks were selected ahead of time. A model did not need to reproduce the same code twice for the test to be valid.

## What a version contains

An application version in Relay consists of source and a little descriptive state. The source includes the HTML, styles and JavaScript needed to start that version. The workbench associates it with a title, an object ID, its owning conversation and an ordered list of versions. Each version can have a note, creation time and line count.

The original `TOOLS.create_artifact` handler in `apps/relay/js/tools.js` calls `checkHtml`, creates an object in the workbench’s map and inserts a reference into the current reply. It saves the source and the metadata separately. The code for version 1 lives under a key derived from the artifact ID and the number 1. A document that refers to the artifact needs its ID. Repeating the complete HTML in every conversation message would make each referencing message grow with the program.

The validation performed by `checkHtml` has a specific scope. The input must be a nonempty string of at most 200,000 JavaScript string units. It can still contain a syntax error, an event handler that never returns or an unsupported browser feature. Successfully storing the string says little about what will happen at execution time.

Updating an artifact preserves the object ID. `TOOLS.update_artifact` loads the prior source, computes line changes and appends the complete replacement to the version list. Relay can therefore display the code for an earlier version without replaying edits. The storage implementation in GENODE-043 gives Relay a private SQLite-backed document service. That service has its own representation limits. A 200,000-unit string can require more than 200,000 bytes before JSON encoding. Passing the tool’s length check alone cannot establish that its encoded document will fit in storage.

The host exercise changes one line of the document.

```diff
- <time id="hour">06:00</time>
+ <time id="hour">09:00</time>
```

The application uses that initial field to choose the first index in an array of readings. The click handler advances an in-memory number and redraws the display.

```js
let current = parseInt(time.textContent, 10)
document.querySelector('#next').onclick = () => {
  current = (current + 1) % 24
  draw()
}
```

That variable is recreated on every launch. A button click does not invoke the storage service. Closing a preview after the click and reopening version 1 starts at 06:00 again. A durable application that must remember its last selected hour would need an explicit state service and an application-specific grant. This preview receives neither.

![Host Chrome control for version 1 after one click, showing 07:00 and 16 kW](_assets/genode-046-host-v1.png)

The host control above uses the same 800 by 768 viewport as the guest preview role. Below, the operator has selected the second version and clicked the same button. The change in the height and horizontal position of the highlighted bar follows from an entirely new execution of the selected document.

![Host Chrome control for version 2 after one click, showing 10:00 and 40 kW](_assets/genode-046-host-v2.png)

## A document, a service and a desktop window

Sculpt runs applications as Genode components. Each component receives access to services through routes configured by its parent. The operating system can assign a component a RAM quota and a capability quota, create a new instance or withdraw an existing one. These operations are useful for an application that needs to run a program supplied at runtime. They require an explicit account of which component is asking for the new process and what the new process should be able to do.

In this desktop, Fleet is the JavaScript manager responsible for the application set. Its [manager program](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) tracks installed packages, running instances, pending service calls and lifecycle events. A package describes the resources and services a program needs. A running instance records the identity of a particular launch. Fleet publishes a description of the desired set of children to Genode’s nested init component. Init is responsible for realizing those children and routing their sessions.

An ordinary windowed package yields two children. The first runs standalone V8 and contains service logic. The second runs Blink, owns the graphical surface and sends application requests to its companion. Headless packages omit the window. This arrangement already existed for packages such as Notes. We use it for a preview even though a preview’s service has very little work to do.

```mermaid
flowchart TD
  R["Relay window<br/>tools and versions"] -->|Report call| S["Relay service<br/>standalone V8"]
  S -->|private records| D["Records<br/>app-relay.db"]
  S -->|compute| M["Fleet manager"]
  M -->|desired children| I["Nested init"]
  I --> T["relay_task<br/>V8 calculation"]
  I --> P["relay_preview<br/>source delivery"]
  I --> B["relay_preview_ui<br/>Blink"]
  T -->|read and result| M
  B -->|read| P
  P -->|read| M
  B -->|Gui| A["Atlas desktop"]
```

There are two different kinds of edges in the diagram. The desired-child description determines which processes exist. The Report requests carry small application messages between processes that already exist. A generated HTML document travels over the latter path. Fleet never has to parse HTML to decide how many children to create.

The simpler graphical implementation was already present in Slop. Its `artFrame` function returned an iframe with a sandbox attribute and the source in `srcdoc`. That would keep the program inside the editor’s browser window. The desired experiment required a separately observable window with an independent stop operation. Choosing a second Blink component has a tangible resource cost, but it gives Fleet a component lifecycle to manage even if the new document stops processing events.

A separate choice arises for calculations. The existing Relay worker could evaluate an incoming function in the same JavaScript context that issues storage and inference requests. That would make a function that never returns occupy the service loop needed by the user who wants to stop it. The disposable process gives the manager a way to retire the function from outside its JavaScript execution thread.

### Which services each child receives

Genode’s route configuration determines which services a child can request. The [graph generator](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js) constructs these routes from a package description. The calculation and preview descriptions are constructed by Fleet itself, in `computePackage`. They have no database grant, no network grant, no imported application methods and no exported application methods.

| Component | Application-facing routes | Purpose |
| --- | --- | --- |
| `relay_ui` | Gui and a Report call to `relay` | Display the workbench and submit actions. |
| `relay` | Control, private Records calls and an import of `vault.run` among its grants | Keep source and metadata, use the inference service and request execution. |
| `relay_task` | Report control to Fleet | Read its input and return a calculation result. |
| `relay_preview` | Report control to Fleet, and a Report service for its UI | Pass the current document to its window. |
| `relay_preview_ui` | Gui and Report call to `relay_preview` | Render the selected document and receive window input. |

The table lists the application-facing routes. Children also require ordinary platform services such as CPU, protection domain, ROM modules, timers and log facilities. The absence of an application import list should not be interpreted as an absence of all operating-system access. The preview’s ability to create a visible window is itself substantial authority.

The new child identities are reserved by Fleet. Installing an operator package under `relay_task` or `relay_preview` would otherwise let a stored package claim an identity intended for a temporary service. The normal install, stage and reload path rejects those IDs. Temporary packages never enter the installed package map. Restoring a session from the package catalog therefore does not relaunch a previous calculation or regenerate a preview from its old input.

### The cost of a separate window

A quota is an admission parameter in this system. It limits the resources available to a child. It does not tell us how much of the child’s heap currently contains live JavaScript objects. The following arithmetic comes from the package declarations and the graph generator.

| Additional child | RAM quota in MiB | Capability quota |
| --- | ---: | ---: |
| Calculation service | 64 | 1,024 |
| Preview delivery service | 64 | 1,024 |
| Preview Blink window | 704 | 2,048 |
| Preview pair | 768 | 3,072 |
| Preview pair with one calculation | 832 | 4,096 |

The default Fleet parent budget in this build is 5 GiB and 22,528 capabilities. The policy leaves 64 MiB and 1,024 capabilities outside its admission calculation. With a preview and a calculation present, the admitted remainder for other children is 4,224 MiB and 17,408 capabilities. A calculation by itself requires much less space. These numbers explain why the implementation provides one replaceable preview slot and a separate calculation slot. They also show why the acceptance of one more launch depends on what is running on the desktop.

Replacing a preview substitutes an instance in the desired map. It does not require two preview pairs in the planned graph. This is an admission calculation. It cannot tell us how quickly the old component returns its resources during a transition.

## How a request reaches Fleet

Relay runs its original scripts as classic scripts in a shared browser document. Its [build program](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/build.mjs) preserves their order, stages local resources and loads the computational extension after the original tools and views have been defined. This gives the extension a narrow place to change execution behavior. It sets `artFrame` and `runInWorker` while leaving the surrounding version and tool logic intact.

The page’s `artFrame` produces a panel with two actions. **Open in Atlas** submits the selected source. **Stop preview** retires the current preview. A tool response can therefore create an artifact and make its text available to the user without executing the program as soon as the response arrives.

The original agent also needs to know what the user can do with the artifact. Its tool description referred to an embedded sandboxed frame. The new description tells the model to provide a self-contained application and explains how the user opens the separate window. This matters for generated code with a dependency on external scripts. The window has no network grant. The appropriate input is a complete local document with inline scripts and styles.

A JavaScript request such as the following starts a transfer.

```js
const {job, size} = await window.relayCall('compute', {
  op: 'begin',
  kind: 'preview',
  length: code.length
})
```

The [page channel](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/channel.js) encloses it in a request with operation `relay` and target `compute`. The C++ window sends the serialized text over its Report client. The receiving worker invokes [Relay’s service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/service.ts), whose `compute` case forwards the data through the worker’s management session.

Fleet’s handler obtains the source of that session from the native runtime. Its label is of the form `fleet -> relay -> control`. The manager resolves the named running package, checks its current epoch and selects the allowed operation. A field in the submitted document cannot appoint the caller as another service. The manager has the identity information it needs before it reads the computation’s operation.

The distinction between the two sides of this API is central. A request from Relay can initiate work. A child can retrieve only its own input. The task child can additionally submit output. The preview child has no result-submission method.

| Caller | Operation | Effect |
| --- | --- | --- |
| Relay | `begin` | Reserve an input and return its job number and maximum piece size. |
| Relay | `append` | Add the next piece at its exact offset. |
| Relay | `start` | Admit a complete input and publish the desired child graph. |
| Child | `read` | Retrieve one piece of its current input. |
| Calculation | `output`, `result` | Obtain the limits and deliver a sequence of result pieces. |
| Calculation | `failed` | Report an execution or result-transfer failure. |
| Relay | `poll` | Observe an outstanding calculation or obtain result data. |
| Relay | `cancel` | Discard the matching pending input or retire the named job. |
| Relay | `stop` | Retire the current preview. |

## Three numbers identify a run

The artifact version answers which source the person selected. A job number identifies one transfer. A launch epoch identifies one running instance. Conflating those numbers produces the wrong behavior as soon as someone opens the same version twice.

Suppose a user starts version 1, changes the selected version to 2 and starts a second transfer. The original preview stays in the active map while the new input is arriving. A failed transfer need not take down a working preview. When the second transfer is complete, Fleet constructs the replacement package and calls its ordinary lifecycle operation. The new instance gets a fresh epoch. The original instance and its temporary data can now be retired.

A late message from the first instance includes its previous epoch. The manager detects this when it checks the control request. The computation handler also requires the current instance and the Relay epoch recorded when the job began. In the host test, the first preview had epoch 2 and the second had epoch 3. We exercised both an old control request and an attempt to read through a stale instance. Both were rejected. The second source remained available to the current preview.

There is a second race between two cancellation requests. The page might return to an earlier error path after a subsequent job has begun. A cancel operation includes its job number. The manager compares that number to the pending or active job before removing anything. The deterministic manager test exercises this case by issuing a cancellation for the previous timed-out job while its successor is running.

A replacement of Relay itself needs broader cleanup. The parent owns both temporary slots, so retiring that parent clears pending inputs and stops the active children. The order of the lifecycle hook is important. Fleet first updates the running map, then invokes `computeRetire`. Stopping a child publishes another desired graph. If this were done while the old parent was still present in the map, that graph could erroneously contain the parent being retired.

```text
publish graph with the parent change
update the manager's running map
retire temporary state belonging to the previous parent
    clear incomplete uploads
    remove the calculation if present
    remove the preview pair if present
```

The original Fleet supervisor grants ordinary applications a recovery attempt after an exit. A generated program is different. An automatic restart would repeat an execution the operator may have just decided to terminate. The supervisor retires an ephemeral application on an observed exit and leaves the next launch to a new request.

## Sending a program through a bounded channel

A complete artifact can be larger than a Report message. The native [channel definition](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/channel.h) sets a capacity of 16 × 4,096 bytes, or 65,536 bytes. The JavaScript side measures strings in UTF-16 code units. A binary limit in bytes cannot be compared directly to `code.length`. JSON escaping and the containing protocol also affect the number of bytes that will cross the boundary.

The compute path works with a 32 KiB envelope budget inside the native limit. It selects 4,096 code units per piece. The allocation of eight bytes per unit leaves room for JSON expansions and the small outer message. A direct measurement with 4,096 NUL characters yielded 24,644 bytes in a representative page envelope. Each NUL was encoded as six printable characters in JSON. A sequence of isolated high surrogates produced the same length. Typical source text requires substantially less space. In the staged browser exercise the largest observed compute request was 8,298 bytes.

There is a second issue with the unit of transfer. For example, the Unicode compass character occupies a surrogate pair in a JavaScript string. A fixed-length piece can end after the first half of the pair. The page’s upload loop moves that boundary back by a unit if it would end on a high surrogate. Further exchanges use the JSON representation of the JavaScript pieces. JSON serialization escapes isolated surrogates in the tested engines. Reassembling the parsed piece strings before parsing the outer result preserves the pair. Converting an isolated surrogate directly to a raw UTF-8 byte sequence before assembling it would lose the original value.

The native test sends 4,097 compass characters as a document body. The body alone comprises 8,194 UTF-16 units. It cannot fit in two 4,096-unit pieces. The task returns it as part of an array with a numeric answer and the results of three binding checks. The page verifies the complete string before reporting success. An unrelated host exercise returns 20,000 compass characters, or 40,000 units. In both cases the comparison is with the original content, so a change in one reconstructed character would be detectable.

The host manager test uses a different stress case. It puts an eight-unit sentinel in front of 4,087 NULs and a compass character. The high surrogate falls exactly at the end of the first 4,096-unit piece. The test then adds 190,000 plain characters, for a total of 194,097 units. It reads the complete input through the child’s control API and checks every returned frame against the envelope budget. This test deliberately bypasses the page’s boundary adjustment to exercise the receiver.

### Bounding temporary state

Fleet limits the serialized calculation input and result to 1,048,576 string units apiece. At two bytes per unit, a flat two-byte representation of either buffer would occupy 2 MiB before metadata. A complete input and result would then occupy 4 MiB of string storage. In the 64 MiB manager this leaves room for graph construction, runtime state, object overhead and temporary copies. This arithmetic describes the directly represented strings. It is not a peak memory measurement of V8. V8 can share backing data, store one-byte strings and allocate temporary representations.

The page gives the manager the complete input length at `begin`. The transfer has to fit the limit before Fleet accepts a piece. Every subsequent piece specifies the offset of its first unit. The manager requires that offset to equal the accumulated length and checks that appending the text remains within the declared length. The final start operation requires exact length equality.

These rules make a truncated upload observable. In particular, a workspace that is too large for a calculation cannot silently turn into a calculation over only part of the workspace. A repeated or out-of-order piece also fails the exact-offset check. The test deliberately appends at offset 1 to an empty input and separately attempts to start an incomplete input.

An upload and a running preview can coexist while the user opens a replacement. At most one pending input per kind is retained. Once a result is collected, cancelled or timed out, the task entry is removed. Closing the workbench clears the temporary state for both kinds. This sets bounds on the lifetime of the manager’s references. Neither clearing a JavaScript reference nor terminating a component constitutes a claim about the instant at which every physical byte is overwritten.

## What executes inside a calculation

The original `run_js` tool accepts the body of an asynchronous JavaScript function. It builds an object summarizing the workspace, then calls `runInWorker`. Relay already has code for transforming that snapshot into a small query API, recording console messages, invoking the function and serializing a result. The implementation is stored in `WORKER_PRELUDE` in Slop’s `js/tools.js`.

Reusing that prelude preserves behavior that is easy to miss if a port implements only arithmetic evaluation. A program may ask for a document by title, select an artifact by ID, inspect image dimensions or compare summaries of several objects. The shape of each answer affects the next step of the agent’s work.

| Expression in a calculation | Data made available |
| --- | --- |
| `env.artifacts.list()` | Artifact metadata including version count. |
| `env.artifacts.get(key)` | A matching artifact, including its latest source. |
| `env.docs.list()` | Document metadata and section summaries. |
| `env.docs.get(key)` | A matching document, including its Markdown. |
| `env.chats.list()` | Chat IDs, titles, message counts and parent relationships. |
| `env.images.list()` | Image metadata including dimensions. |
| `env.widgets.list()` | Widget identity and kind. |

These are copies of selected fields. Reassigning a field in the child’s copy does not write to Records. The task can nevertheless inspect the text intentionally included in the snapshot. A calculation that returns part of that text can place it in the tool result seen by an agent. For that reason a read-only operation still deserves attention when the workbench contains private information.

Relay’s existing `Run.callTool` policy remains in use. In Ask mode, noninteractive tools wait for a decision. Read-only mode rejects tools marked as writes. Creating or updating an artifact is a write. The calculation tool is marked read-only. Operators should review these permissions with the snapshot contents in mind. The diagnostic program supplies a synthetic snapshot directly to `runInWorker` to perform the guest measurement. A separate host test invokes the full `TOOLS.run_js` entry point on a test workspace and retrieves the artifact title and version count.

### Constructing the worker

The package issued by Fleet contains a fixed factory function. Its source comes from `relayTask.toString()` in the [computation manager](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/compute-manager.js). The user’s code is absent from this package. Once the child has started, the ordinary [worker runtime](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/worker.js) passes it an API containing `compute`. Its background function retrieves the input and parses it inside the disposable process.

A production worker is assembled from a runtime closure and a trusted worker program. The native environment installs a `host` function for controlling the Report channels, requesting alarms and issuing other runtime operations. Exposing that function directly to a generated program would undermine the API boundary. The trusted closure captures the function at the start event. When the package ID is `relay_task` the worker deletes the global property before preparing the task service. The closure retains its private binding.

The task constructs a function with arguments named `self` and `postMessage`. Its body installs the existing Relay worker prelude and returns its message handler. The supplied `postMessage` serializes the result. This reproduces the portion of the browser Worker interface used by the prelude. The prelude itself creates an asynchronous function with `env` and `console` parameters. A function constructed this way resolves free variables in its destination global environment. It does not obtain the local variables of the function that created it.

```text
worker starts and captures its native binding
    delete the task's global host property
    obtain the input using the trusted compute operation
    parse the submitted prelude, body and snapshot
    install the message handler in the disposable worker
    invoke the handler with the body and snapshot
    collect the serialized result
    send sequential pieces to Fleet
```

The guest diagnostic evaluated `typeof host`, `typeof fetch` and `typeof genode` and required each result to equal the JavaScript string `undefined`. It also required a console message, the result 42 and the original document body. The observed success establishes the expected results of these checks in the tested context. The component’s actual routes are an additional control. A check for a few global names alone would be insufficient evidence for a general security claim about arbitrary programs.

A program with invalid JavaScript exercises a different part of the path. In the host test `return (` produced a syntax error. An upstream stack-location approximation reported line 152 for this one-line body. The exception reaches the workbench, though the line annotation is unreliable for this construction failure. The integration check therefore asserts the error type and the ability to perform a subsequent calculation.

### Waiting without blocking cancellation

Each native window has one Report client for application requests. A request that remained outstanding until a calculation finished would occupy the channel needed to cancel it. Relay receives an acknowledgement of launch and asks for progress through short subsequent requests. While the job is pending the page waits 100 ms between polls. That bounds scheduled idle polling to approximately 100 opportunities over the ten-second task interval, apart from the initial request and scheduling overhead. Result pieces are retrieved immediately once available.

The page serializes calculations even though it can have several conversations in progress. This follows from the single `relay_task` identity. The next calculation waits for the prior job’s Promise to settle. When the queue advances it discards its reference to the previous answer. The caller receives the answer separately.

A user can cancel a running calculation through an abort signal. The page checks the signal before upload, between uploads, before launch and before polling. Its error path sends a cancellation for the matching job number and returns the expected unsuccessful result shape. The host test starts an unresolved Promise, requests a stop and then computes six times seven successfully. This is a test of cancellation and slot reuse. It does not involve a timer expiring.

## Enforcing a deadline outside the worker

The original tool imposes a ten-second limit. A child that never produces a result must not own the only scheduling mechanism capable of terminating it. Fleet uses the manager’s native Timer connection and the monotonic microsecond clock exposed by the [service agent](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/agent.h).

When Fleet admits a task, it records the current time plus 10,000,000 microseconds and arms an alarm. A wakeup may belong to a prior launch. The manager therefore checks the current task and recomputes the remaining time. If the current deadline is still in the future, it arms the remaining delay. At expiry it stops the task and remembers the expired job number. A later poll for that number reports a timeout. This last distinction is necessary because a crashed child can also disappear before returning an answer.

```mermaid
sequenceDiagram
  participant P as Relay page
  participant M as Fleet
  participant T as Task
  participant C as Manager timer
  P->>M: Start complete input
  M->>T: Publish task instance
  M->>C: Arm deadline
  M-->>P: Launch acknowledged
  T->>M: Read input
  M-->>T: Program and snapshot
  loop While pending
    P->>M: Poll job
    M-->>P: Pending
  end
  C->>M: Alarm
  M->>T: Remove from desired graph
  P->>M: Poll job
  M-->>P: Timed out
```

The interval starts after publication of the task in the desired graph. It covers the worker’s startup, reading input, execution and collection of the result while that entry is active. It excludes the page’s initial upload to the manager. A calculation returning a large result near the deadline can still time out during delivery. One cannot interpret ten seconds as a guaranteed amount of CPU time available to the submitted function.

The host manager test advances a controlled clock to one microsecond before the deadline. The task still reports pending. Advancing one more microsecond removes it. In the integrated browser fixture the same synthetic clock can reach ten seconds almost immediately. Those tests validate the comparison and the response. The guest test uses a real timer and an unresolved Promise. Its measured interval includes the window’s polling delay and request processing.

## Installing the preview document

A graphical program needs a different initialization sequence. The [preview bootstrap](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/preview.html) is a small, fixed HTML document supplied as a ROM module. The original Relay workbench also arrives as a ROM module. ROM selection happens in the route generator, using the known package ID. A user-selected artifact is delivered later through the child’s own application channel.

On startup, the [Blink window component](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc) reads its role and selects the graphical area. The Relay workbench uses 1,440 by 900 pixels. The preview is an 800 by 768 studio client. The window hosts Chromium’s Blink renderer and the JavaScript engine in that document. It does not need a Qt application shell to render the HTML.

The native [document integration](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/blink/renderer/document.cc) creates an object named `genode` in the main world and retains a native reference to it. The bootstrap uses its `request` function to ask for a piece of the current document. A state callback receives the reply. The next requested offset is the number of code units already assembled.

After the final piece arrives, the bootstrap clears `genode.onstate`, deletes `window.genode` and checks that the property is gone. Only then does it open the document, write the selected HTML and close the parser input. The code holds no workbench service handle. The preview’s parent service accepts its compute read operation and has no direct route to the Relay database.

Replacing the document is a distinct operation from constructing a new window. The native code had already created the window, loaded the fixed bootstrap and attached a JavaScript context. The generated inline script then builds the chart and installs an event listener. A separate page in the browser control verified that the global binding was absent after replacement. In the guest the changing chart and numeric output provide evidence that document replacement and event delivery worked.

### What the operator saw

The following frames are original QEMU display captures. The desktop’s upper bar shows Relay and Relay preview as separate applications. The workbench still has its version selector, Preview, Code and Diff controls. The preview has its own decorated surface. It displays the selected version’s initial reading of 30 kW at 09:00.

![Sculpt in QEMU with the Relay workbench behind an independent Observatory window at 09:00](_assets/genode-046-preview.png)

After an input event on **Next hour**, the application displays 40 kW at 10:00. The selected bar has moved one position to the right. The version selector in Relay remains at v2.

![Sculpt after the click, with the same preview showing 10:00 and 40 kW](_assets/genode-046-next.png)

The pair of images matters because a static display alone would not establish input handling. The numeric change, clock and highlighted bar are updated by one local handler. There is no call to an inference service in that handler. The preview continues executing its own document independently of any subsequent workbench response.

## Images and files cross a second boundary

The application that creates a chart often needs to save it. The original Relay export code can format a conversation or a document as Markdown, generate standalone HTML, create a PDF using jsPDF and save the bytes of an image. These are related user operations, but they start with different kinds of data. The Markdown and HTML are strings. The PDF library returns an `ArrayBuffer`. The image export code decodes a data URL to a `Uint8Array`.

GENODE-043 provides a versioned file tree to Relay. A write creates a revision and moves the file’s current reference to that revision. The page can read the file at that exact revision to verify what it just saved. This is useful for testing because the current file could subsequently be overwritten. In the test harness the storage implementation is the same TypeScript code that runs in the guest. It sends SQL to a native Records process using its own test database.

The [downloads implementation](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/compute.js) receives a filename and its data. It accepts a single path component, disallows navigation components and separators, and checks the existing 200-byte segment limit. It prepends `exports/` before calling the file service. A successful response identifies the new revision. No host filesystem path is required to complete this operation. Files saved here belong to the guest’s private Relay file tree.

The distinction is visible when inspecting a stored value. Reading `exports/energy.md` returns the text itself. Reading `exports/energy.pdf` returns a data URL beginning with a MIME type and a base64 marker. A consumer that wants conventional PDF bytes must decode the part after the comma. A simple check for `%PDF-` verifies the file signature. Rendering all pages and comparing their layout would be a different test.

### An export that worked in Chrome and failed in Sculpt

The first implementation created a Blob from the existing bytes and called `FileReader.readAsDataURL`. In the installed host Chrome, a minimal probe of that operation produced `data:application/pdf;base64,JVBERi0=` for the five bytes of `%PDF-`. The full browser exercise reopened a PDF signature and compared every byte of a saved image successfully.

The first integrated guest measurement produced a different result. Markdown saved successfully. Immediately before the failed PDF and PNG attempts the guest logged the same Chromium platform error. The following lines are abridged from the diagnostic console.

```text
G046 markdown ok revision=1 units=13 ms=81
Unable to access(W_OK|X_OK) /shm: No such file or directory (2)
G046 pdf fail Error ms=84
Unable to access(W_OK|X_OK) /shm: No such file or directory (2)
G046 png fail Error ms=8
```

Chromium’s shared-memory implementation was trying to use a POSIX directory that this component did not have. Both binary formats passed through a common conversion that the string path avoided. The diagnosis suggested a small experiment. We could provide a shared-memory filesystem to this component, or we could remove the need for the file API at this point. Relay already had the bytes in a JavaScript buffer. Encoding that buffer directly let us keep the same file format and the same application routes.

Base64 encodes each three input bytes as four characters. A converter that encodes chunks separately and concatenates them must avoid padding in the middle. We chose a block of 3 × 4,096 bytes, which is a multiple of three and smaller than the 16 KiB spread already used by the Relay agent transport. Only the last block can require padding.

```js
const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
const block = 3 * 4096
const parts = ['data:' + type + ';base64,']
for (let i = 0; i < bytes.length; i += block) {
  const chunk = bytes.subarray(i, i + block)
  parts.push(btoa(String.fromCharCode(...chunk)))
}
return parts.join('')
```

The test for this change writes 24,577 bytes. Two blocks fill exactly, and one final byte requires padding. Reading that revision and comparing the full byte sequence checks a case that a small PNG does not exercise. The number of base64 characters for this input is `4 × ceil(24,577 / 3)`, or 32,772 before the data URL header. The file service has to divide even the encoded text into multiple pieces.

The second guest build used the direct conversion and recovered all three saved revisions. The PDF occupied 4,792 data URL string units and returned the expected `%PDF-` signature. The PNG occupied 366 string units and matched the original canvas data URL exactly. The change required no new filesystem route. A matching edit in the storage ticket allowed uploads to use the image’s data URL directly. Both changes are examples of checking which representation the application already has before adding a dependency on the operating system.

### Preserving the independent HTML reader

The artifact source and a workbench export are different HTML documents. The source is the user’s program. The workbench export contains a reader, the exported data and code for presenting selected parts of the workbench. The original reader expects access to seven JavaScript files. A local ROM document cannot rely on requests to the Slop web server to retrieve them.

The document builder includes the original `core`, `ui`, `chat`, `views`, `images`, `standins` and `viewer` source files in a nonexecuting JSON script element. It escapes literal less-than characters while producing the JSON to avoid accidentally ending the element. The computational extension initializes the existing viewer-source Promise with the embedded array. The existing exporter then creates the download using that array. The PDF library is similarly staged from its vendored source.

In the staged host run the interactive HTML export contained 205,742 JavaScript string units. The test wrote it through the real file service, reopened it and checked its viewer marker and title. A saved reader is a separate document. Its original Slop viewer may use browser features such as sandboxed frames. The independent Atlas execution policy established here applies to previews launched from the live Sculpt workbench.

### What image processing was exercised

The host test called `TOOLS.render_svg` with a complete inline SVG containing a rectangle. The SVG view box has a two-to-one aspect ratio. At 96 pixels wide the rasterized image therefore has a height of 48 pixels. The test asked `TOOLS.analyze_image` to inspect the result and `TOOLS.edit_image` to invert it. It then saved the edited PNG and compared the recovered data URL with the image in the application.

The small diagnostic on Sculpt uses the same output path with a simpler image producer. It draws a filled rectangle into a 96 by 48 canvas, obtains a PNG data URL, decodes the bytes, exports them and reads the resulting revision. This separates the image export question from the support for SVG decoding in the guest’s renderer. It is possible to pass a canvas PNG round trip without having verified every browser image format.

## Concurrent child chats and a single calculation slot

Relay’s `spawn_subagents` tool lets a conversation create child conversations. The tool accepts one to four tasks, each containing a title and a prompt. It creates a chat for each child and records a parent reference. Each chat receives its own session key, a user message and a run. The parent waits for the answers and returns their titles, identifiers, statuses and summaries. The tool list supplied to a child omits `spawn_subagents`, limiting the depth of this operation.

This is a different kind of concurrency from the calculation worker. A child chat is an application-level session sharing the Relay workbench and the agent capability. It does not allocate another Fleet worker or create an additional window. An outstanding agent call can be waiting for model output or for a tool result while the page services another chat. Each individual Report exchange remains serialized.

The original web application inspects a browser navigation record to decide how many sessions to run. Over an HTTP/1 origin, opening several long-lived event streams can consume connections needed for ordinary requests. Its default browser policy therefore schedules only one child at a time unless it sees a multiplexed protocol. A ROM document on Sculpt has no corresponding HTTP navigation. Retaining the default would have imposed that one-child schedule even though the native transport multiplexes operation messages across independent runs.

The port retains the original top-level run budget and assigns two active child slots. The host agent already allows up to two children per parent in its session budget. A third or fourth requested child waits for a free slot. If two child chats both request calculations, the computation queue serializes their `relay_task` jobs while allowing each chat to maintain its own conversation state.

The integration test uses the local agent fixture in GENODE-044 and two prompts, `East` and `West`. It observes session IDs at the service interface, counting from a successful send through the poll that reports completion. The maximum number of outstanding IDs was two. The answers were `Fixture 1 · East` and `Fixture 1 · West`. The first-turn number on both replies is useful because it distinguishes two fresh sessions from two turns in one session. The parent saw both answers and the page ended with no open agent sessions.

A version of the test initially forced the browser’s child budget to two. That proved that the tool handler could run the two jobs. It failed to answer whether the shipped page would actually do so. Removing the override and observing the overlap through the service interface answered the second question. The result is about session lifetime. It does not measure simultaneous token generation on a physical inference accelerator.

## The guest experiment

The QEMU test used the base-hw desktop with two virtual CPUs, KVM and 12 GiB of guest RAM. The boot record identifies `Genode sculpt-26.10-2-gc0cc72e` and reports 12,182 MiB and 64,536 capabilities assigned to init. The application used the project’s locally linked Blink renderer and standalone V8 service. Each diagnostic task identified its engine as V8 12.2.281.28. The independent browser control used the host’s installed Chrome 138.0.7204.168. That difference in engine and runtime environment is one reason to keep the evidence separate.

The diagnostic entry point was inserted into a test copy of the workbench document after the application scripts. It waited for the page’s `__relay.ready` flag, then exercised the operations in sequence. The test does not request model output. Its inputs are a fixed document, a known function body and the supplied HTML. It logs operation names, timings, job metadata and pass or fail markers. It does not print a copy of the workspace or the program text.

The first integrated run, designated `r3` in the desktop experiment, produced the following measurements. These are single observations from the page’s elapsed-time clock. They include the work performed by that particular operation and any time spent waiting for the scheduled guest components.

| Diagnostic | Observed time | What finished |
| --- | ---: | --- |
| Calculation with a synthetic snapshot | 627 ms | Answer 42, expected console output, three absent global names and 8,194 returned string units. |
| Invalid JavaScript | 406 ms | The page received a syntax failure. |
| Unfinished Promise | 10,235 ms | Fleet retired the expired instance and the page observed its timeout. |
| Markdown | 81 ms | The saved revision returned all 13 units. |
| PDF, original file conversion | 84 ms | The operation failed. |
| PNG, original file conversion | 8 ms | The operation failed. |
| Artifact tools | 313 ms | Two source versions appeared and the workbench opened the artifact tab. |
| Preview request | 88 ms | Fleet returned the accepted preview launch with epoch 6. |

The native trace shows calculation launches with epochs 3, 4 and 5. Each produced a standalone V8 startup line followed by readiness and retirement. The worker that produced a syntax error was a different instance from the one that returned 42. The unresolved Promise used a third instance. This sequence establishes repeated process creation and cleanup across three distinct outcomes.

The timeout was observed 235 ms after the nominal ten-second interval when measured from the start of the page’s operation. The clocks cover different intervals. The page includes the initial upload, receipt of the launch acknowledgement and the poll that discovered the expired job. The manager measures from graph publication. Without separate timestamped records for both boundaries, assigning those 235 ms entirely to a late timer interrupt would be incorrect.

There is a similar issue with the preview acknowledgement. In the serial record, `G046 preview ok epoch=6 ms=88` occurs before `Fleet relay_preview ready epoch=6`. The renderer then reports Blink initialization, installation of the bootstrap, an initial frame and a callback in the original main world. That frame can still show the bootstrap. Measuring time to an interactive Observatory chart would require a marker after the generated document has painted or an externally timestamped capture of the correct pixels. The two screenshots establish the visible result and the input response, without assigning them an unsupported startup latency.

### Repeating the test after the export change

The second image, designated `r4`, included the direct binary conversion and other changes to the workbench and desktop. It used a different set of running services. The serial trace records worker epochs 8, 9 and 10, followed by preview epoch 11. The operation log below comes from the same diagnostic function with additional labels for isolated export failures.

| Operation | Elapsed time | Observation |
| --- | ---: | --- |
| Calculation | 839 ms | Answer, data and binding checks passed. |
| Syntax check | 490 ms | The invalid program returned an error. |
| Unfinished Promise | 10,172 ms | The manager reported the expired job. |
| Markdown | 60 ms | Revision 4, 13 string units. |
| PDF | 161 ms | Revision 5, 4,792 string units and the expected file signature. |
| PNG | 68 ms | Revision 6, 366 string units matching the canvas image. |
| Artifact operations | 221 ms | Two versions, with the correct initial hour in each. |
| Preview request | 69 ms | The graph accepted epoch 11. |

The changed outcome of the file checks is the main result of this repetition. Comparing the time to an error with the time to a completed save would not measure the speed of the new encoder. The calculation took longer on the second run, while several other operations completed sooner. These two observations on different images cannot establish a performance trend.

There is a practical consequence for the use of the workbench. A calculation whose arithmetic is simply six times seven still takes hundreds of milliseconds when it launches a fresh process, exchanges a snapshot and returns a result. The isolation boundary is visible to an interactive user. If that cost becomes unacceptable, a useful next measurement would separate graph publication, worker initialization, input transport, execution, delivery and retirement with monotonic timestamps. The current observations do not justify attributing all of the interval to V8 startup.

## Reproducing the measurements

The useful entry point for a reviewer depends on the claim under examination. The manager test is the smallest exercise of job identity, message framing and lifecycle transitions. The browser test adds Relay’s actual application, both directions of the page protocol, a native SQLite fixture and a deterministic agent. A full Sculpt boot is required to observe the native V8 launches, the timer signal, Blink’s platform dependencies and Atlas input.

| Layer | Real implementation used | Controlled or substituted input |
| --- | --- | --- |
| Manager | Fleet graph generator, lifecycle, handlers and compute logic | Native source labels, graph publication and monotonic clock supplied by the test. |
| Browser | Staged Relay HTML, production TypeScript service, worker runtime, upstream tools, jsPDF and native Records helper | Report delivery through Playwright and a local agent fixture. The worker runs in a Node JavaScript context. |
| Guest | Sculpt, base-hw, Genode components, standalone V8, Blink, Atlas and native Records | Synthetic source text, calculation bodies, local data and diagnostic invocation. |
| Interactive window | Guest render and input path, QEMU display capture | A known click and a deterministic chart change. |

The automated host checks use only the fixed sources stored in the ticket. The Node context used to simulate a worker does not provide the process boundary of a Genode child. Do not supply an arbitrary model response to that host test.

### Running the host controls

The following shell commands assume a Genode source checkout with the Sculpt lab changes applied, a local Slop checkout and the ticket directory tree. The working experiment used Node 24.18.0, the workspace’s Playwright dependency and the installed `/usr/bin/google-chrome`. The GENODE-043 helper depends on the SQLite amalgamation and object from the earlier Records build. It creates its own native binary under that ticket’s local output directory.

```sh
cd /home/manuel/code/others/sculpt-lab/source
day=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/19
slop=/home/manuel/code/wesen/slop-computer
scripts=$(realpath "$day"/GENODE-046--*/scripts)
output="$scripts/../sources/local"
mkdir -p "$output"

bash "$day"/GENODE-043--*/scripts/04-test.sh "$slop"
node "$scripts/manager.mjs" "$PWD"
node "$scripts/browser.mjs" "$PWD" "$slop" "$output"
```

The browser script creates a fresh directory for its database and HTML. It loads the ordinary document builder, compiles the TypeScript Relay service with the workspace’s esbuild, attaches a local fixture agent and waits for the normal application boot. The test sends a fixture request to create Observatory while the conversation is in read-only mode. It requires a blocked-tool event and the absence of a new artifact. It then switches to Auto mode, creates the program, updates it and confirms both saved source choices through the original read tool. The source from the test is the only program the execution exercise is intended to launch.

The controls check one deleted line in the Diff tab. They select each version, open the preview, verify the displayed hour, send a button click and check the next reading. A separately initialized preview page acts as the graphical control in this test. No extra browser frame is mounted inside the workbench. Errors reported by the workbench page cause the exercise to fail.

In the archived successful run, the service received 69 compute requests across the complete exercise. This count includes multiple launches, result fragments, control messages and polls. The count varies with the number of polls the runtime needs. The generated payload and first-turn text recorded in `sources/host-test.txt` identify the build and the agent fixture used for the measurement.

### Following a guest run

The shared GENODE-042 build scripts stage the Relay page and the preview document into the Fleet package. The diagnostic variant places the fixed Observatory source in the test program as escaped JSON, adds the integration checks and calls `test46()` once the other workbench steps have completed. This script is for a test disk. An ordinary application launch should not create sample conversations, write exports or run a ten-second watchdog probe.

When reviewing a guest console, find the `G046 start` entry and compare each reported operation with the surrounding Fleet events. For an ordinary calculation there should be a start, a ready event and a retirement for the same epoch. For the preview, follow the service and window separately. Confirm that the manager’s launch acknowledgement is followed by the expected UI role and that the QEMU frame shows the selected artifact. Once the chart is visible, a single **Next hour** should move both the highlighted bar and the displayed time.

The evidence directory for GENODE-046 includes the filtered console transcripts and the unmodified guest frames. The names `genode-046-host-v1.png` and `genode-046-host-v2.png` refer to browser controls. The names `genode-046-preview.png` and `genode-046-next.png` refer to the QEMU display. The diary records the failed binary export attempt as well as the reason for changing the implementation.

## Limits of the current result

The experiment demonstrates a useful separation between a description of an application and a running application. The complete source is a versioned object in Relay. The desktop only has to provide resources for the chosen execution. Stopping the execution releases the temporary identity. The same description can be reopened, changed, inspected or exported independently of whether it is currently running.

The calculation service has a different purpose. Its input is a snapshot containing selected workspace data. Its output is a value, logs or an error. The current implementation supports one calculation at a time, one active preview and complete local HTML programs. It does not promise transparent access to arbitrary websites, durable storage inside the preview or recovery of the preview’s JavaScript heap after a reboot. A calculation’s lack of direct storage routes also does not remove information that was copied into its input.

The strongest evidence is specific. The tests demonstrate a known input reaching a new context, a controlled action changing the program’s behavior, retirement across separate outcomes, an independent deadline and a file export path tested with known bytes. They do not establish a general guarantee about malicious programs, worst-case scheduler latency or resource consumption for arbitrary third-party documents.

### Later

- A second simultaneous preview needs a user-visible identity and an admission budget for another graphical pair.
- Persistent application state would require a reviewed storage grant and a key scoped to a particular application.
- A startup benchmark needs a timestamp for the first completed artifact paint and repeated trials at a controlled desktop load.
- Measuring the behavior of compute-intensive tasks needs CPU accounting beyond the unresolved-Promise watchdog test.
- Direct downloads to a host directory would require an explicit destination and a separate authority to write there.

## Source and evidence guide

The technical references below identify the code paths used for this experiment. The Slop application was read from the local `slop-computer` checkout at revision `8314bd07`. The project’s Genode implementation commits for this ticket are `853f249` for the execution path, `9b6719f` for timeout identity, `fcdfda7` for the native session and preview policy, and `771dd9d` for direct binary encoding. The source links refer to the public Sculpt lab overlay. The local source checkout uses the same paths beginning at `repos/`.

| Subject | Primary reference |
| --- | --- |
| Upstream version and computation behavior | `slop-computer/apps/relay/js/tools.js`, especially `checkHtml`, `TOOLS`, `workspaceSnapshot` and `WORKER_PRELUDE`. |
| UI and agent policy | `apps/relay/js/views.js` at `VIEWS.artifact`, `js/agent.js` at `Run.callTool` and `connectionBudget`, and `js/core.js` at `TOOL_SPECS`. |
| Source storage and export formats | `apps/relay/js/store.js` at `saveCode` and `loadCode` and `js/export.js` at `saveFile`, `viewerSources` and `mdToPdf`. |
| Packaging | [Document builder](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/build.mjs) and [Fleet staging](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/stage.py). |
| Workbench code | [Execution and downloads](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/compute.js), [channel](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/channel.js), [Relay service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/service.ts) and [storage](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/store.ts). |
| Access and lifetime | [Fleet policy](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js), [manager](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js), [computation operations](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/compute-manager.js) and [worker](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/worker.js). |
| V8 and native services | [Runtime closure](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/js/runtime.js), [native agent](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/agent.h), [Report channel](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/channel.h) and [Records](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/database.h). |
| Graphics | [Preview loader](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/preview.html), [window role](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc) and [Blink document integration](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/blink/renderer/document.cc). |
| Agent sessions | [Page agent](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/agent.js) and [host sessions](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/host/sessions.mjs). |
| Test programs | [Manager exercise](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/19/GENODE-046--generated-applications-and-isolated-computation/scripts/manager.mjs), [staged browser exercise](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/19/GENODE-046--generated-applications-and-isolated-computation/scripts/browser.mjs), [guest probe](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/19/GENODE-046--generated-applications-and-isolated-computation/scripts/probe.js) and [Observatory source](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/19/GENODE-046--generated-applications-and-isolated-computation/scripts/observatory.html). |
| Preserved measurements | GENODE-046 `sources/host-test.txt`, `sources/guest-r3.txt` and `sources/guest-r4.txt`. The guest runs use the shared scripts in GENODE-042. |
