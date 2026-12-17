---
title: "Keeping an HTML editor alive through a storage restart on seL4"
aliases:
  - GENODE-008 Folio and storage recovery on Sculpt
tags: [article, genode, sel4, chromium, blink, javascript, v8, sculpt]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-005, GENODE-008]
---

# Keeping an HTML editor alive through a storage restart on seL4

A note in the editor ended with the sentence “Compare it with the console.” I had typed the sentence and left the caret after the period. The storage process still held the previous version of the note. I opened the Components view in Sculpt, selected the process responsible for the collection, and restarted it.

When I returned to the editor the sentence was present. The Save button was disabled. The editor said that the store was offline. According to the serial console, a new instance of the store had already read its file and answered a request.

![A running copy of Folio on seL4 retains a draft and disables Save even though the new store has answered.](_assets/genode-008-folio-later.png)

All three observations were accurate descriptions of different parts of the system. An HTML document owned the uncommitted characters. A separate JavaScript process owned the saved collection. A third process described the others using a report from their parent. The parent had started a child asynchronously and still described it as incomplete. Changing the time at which the parent recorded a successful start let the same editor finish its work.

This is an account of building and testing **Folio**, a graphical application on Sculpt OS. It runs on Genode with the seL4 microkernel. The application uses Chromium's Blink engine for HTML, CSS and input, V8 for JavaScript and Skia for painting. Four other Genode components run JavaScript using standalone V8. The experiment examines a specific design question. If a program's own JavaScript manipulates its HTML interface directly, how much of that program can continue to operate when an independent service disappears?

The answer depends on the location of each piece of state and on what counts as recovery. We can test the continued existence of particular JavaScript objects. We can count the number of times a service starts. We can trace the requests that caused disk writes. We can even close the virtual machine, examine its disk from the host and load the data in a new machine. Each test answers a different question. By the end of this article we will have used all four tests to follow one edit.

## Define the experiment precisely

The guest in these figures uses an x86-64 QEMU machine with KVM, one virtual CPU, 8192 MiB of RAM and a 1024 × 768 boot display. The firmware and boot loader start seL4. Genode core supplies the initial services used to create components. Sculpt supplies the deployment, drivers, system controls and graphical infrastructure. The guest reports `Genode sculpt-26.10-2-gc0cc72e`. The [guest transcript](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/native-guest.txt) also records a 4096-byte display pitch. The screenshots are complete frames captured through QEMU's monitor. I used a host browser for development tests and kept its captures separate.

There are two distinctions to make before we interpret the result.

First, the application renders a trusted, packaged document. A user can save an address, search the collection, annotate a page, run a local expression and inspect the participating processes. No public website supplies the document. The three addresses in the test were entered through the keyboard. Opening Amazon, implementing a general browser and isolating a website's script belong to the separate Content embedder experiment. A URL in Folio is a piece of data.

Second, we can ask two different build questions. Did the guest load any Qt code as a framework dependency? How were the Chromium object files compiled? I scanned the disk for Qt runtime archives, checked every ELF's dynamic dependencies and compared every binary archive file against local output. The image contained 20 ELF files and the comparison covered 22 files. The deployed program used Genode's GUI session directly. The diagnostic link reused Chromium objects that we had compiled from source in an earlier QtWebEngine build. Their compile configuration included `TOOLKIT_QT`. The [selection script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-006--blink-in-a-native-genode-window/scripts/01-earlier-objects.py) documents that choice. It allowed testing the application and the operating system while a separate GN build compiled the engine with its own target configuration. A successful application test cannot certify that second build.

The local client also uses Genode's libc and C++ runtime. It runs without a Linux guest. Removing the host operating system from the guest and removing every POSIX interface from Chromium are separate engineering tasks. Here `fopen`, `fwrite` and `rename` are still useful interfaces supplied by Genode's libraries. The deployment determines what those interfaces can reach.

![The Library after three public addresses have been entered by keyboard. The selected note belongs to revision 3.](_assets/genode-008-verified-library.png)

The left column selects the work being done. The middle column selects a saved item. The right side contains its address and editable note. A status area at the bottom reports the service's last matching notice and the revision that the reader is seeing. The illustrated landscape comes from an inline SVG in the document. The display remains complete when the guest has no access to the Web.

## Draw the process boundary before writing the interface

In an ordinary JavaScript discussion the word *service* may refer to a function exported by a module, a network endpoint or a distinct operating system process. These meanings correspond to very different restart behaviors. In this deployment a name such as `js_store` refers to an actual child in the Genode runtime. Its parent can replace it while leaving the graphical application running. The JavaScript module inside a child is only part of its implementation.

A **protection domain** is the execution environment in which a component has its own address space and access to the capabilities it has received. A capability authorizes operations on a particular object. A component that needs the GUI, a file system or the state of another component requests a session. Its parent decides where to route the request. The Genode Foundations description of [session routing](https://genode.org/documentation/genode-foundations/26.05/system_configuration/The_init_component.html) explains how a parent can provide a service itself or arrange for another component to supply it.

The six rows on Folio's System screen correspond to the following deployment. The table counts the application group. The OS also has drivers, file servers, a graphical server, clocks and the control processes needed to manage it.

|Runtime name|Executable and work|State that matters here|
|---|---|---|
|`panel`|`blink_window` runs the local document, React and input handling|Selected page, drafts, visible history, pending requests|
|`js_store`|`js_service` runs `store.js`|The collection, its revision and the last request identity|
|`js_console`|`js_service` runs the console role|A persistent evaluation context, variables and the latest collection copy|
|`js_notices`|`js_service` runs the notice role|The message describing the most recent observed change|
|`js_monitor`|`js_service` translates the parent's runtime state|Process names, versions, status and resource usage|
|`js_bus`|Genode's `report_rom` publishes data from one session as a readable ROM|The latest bytes on each configured route|

The previous study, [Running independent JavaScript services on seL4 with Genode and V8](ARTICLE%20-%20Running%20independent%20JavaScript%20services%20on%20seL4%20with%20Genode%20and%20V8.md), describes how to create and package the service executable. This experiment substitutes a graphical client for that study's automated client. The console service and the storage service can still run without any HTML engine. Giving a service a graphical interface is an explicit additional cost.

```mermaid
flowchart LR
  subgraph P["panel · one Genode component"]
    D["HTML document and React"]
    J["Application JavaScript in Blink"]
    B["Native bindings"]
    D <--> J
    J <--> B
  end
  R["js_bus · report_rom"]
  S["js_store · V8"]
  C["js_console · V8"]
  N["js_notices · V8"]
  M["js_monitor · V8"]
  F["Recall file system"]
  T["Runtime state from parent"]
  B -->|request and evaluate| R
  R -->|state, result, notice and metrics| B
  R -->|request| S
  S -->|state| R
  S <-->|collection.json| F
  R -->|evaluate and state| C
  C -->|result| R
  R -->|state| N
  N -->|notice| R
  T --> M
  M -->|metrics| R
```

Two details of this diagram determine the outcome of the restart. Only the store has a connection to the recall directory. Only the panel has the request route that the store reads. The console can compute an edit and return it to the panel. The panel has to construct the actual write request. These facts can be checked directly in [the services option](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/option/js_services) and [the panel option](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/option/folio).

Putting the editor and the store in one process would have been simpler. A change would be an ordinary JavaScript function call. Restarting that process would also destroy the editor, so the arrangement could not answer the question about a surviving draft. Moving every user interface callback into a service would introduce a different problem. React would have to communicate each edit across a process boundary, including the intermediate characters that the user might later discard. Local drafts and a separate store allow the interface to make progress while the service is unavailable.

A good way to read the diagram is to ask what must happen for two of its nodes to disagree. After the first keystroke in an edited note, the document holds newer text than the store. That is intentional. After a successful write, the notice may arrive before the matching collection snapshot. That is an ordinary consequence of the different paths through the diagram. When the monitor says that the store is incomplete after the store has replied, we need to inspect what the parent actually measured.

## Put the application in the document's JavaScript context

Suppose an application has a JavaScript object `store` and a reference to an HTML element `root`. One way to draw the UI is to give the engine a copy of the application's state. Another is to run the application's actual code inside the document, where the code can hold and compare DOM references. Only the latter arrangement lets the application retain `root` across a callback without inventing a way to refer to that element from a different execution environment.

The terms *isolate* and *context* distinguish two levels of this problem. V8 uses an isolate for a VM with a heap. An isolate can support several contexts, each providing an execution environment for scripts. The [V8 embedding guide](https://v8.dev/docs/embed) also describes handles, the references through which native code keeps track of objects managed by V8. Comparing two isolate pointers would give insufficient evidence that both pieces of code ran in the same context.

### Construct the page

The graphical component starts at [`Libc::Component::construct`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/blink/src/app/blink_window/main.cc). It reads a role and an HTML file from its virtual file system. The role selects the panel layout and the Genode sessions it will open. In this profile the local role is `panel`. The application's document has already been compiled into a single HTML file with its scripts, styles and vector artwork.

The native component calls the functions declared in [`document.h`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/blink/renderer/document.h). This small boundary matters during compilation. The Chromium sources carry their own compiler settings and internal types. The Genode component uses Genode's C++ library interfaces and has its own exception policy. Pointers to borrowed bytes, dimensions, lengths and callbacks are sufficient to express the work that crosses the boundary. No application model object has to be reconstituted in C++.

Inside [`document.cc`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/blink/renderer/document.cc), the renderer initializes ICU, reads its resources and starts the Blink and V8 machinery. ICU provides Unicode services. A resource pack contains such items as the default styles used to display HTML elements. The startup code checks for a specific HTML stylesheet. That gives a more useful test of the selected resource pack than a successful file open.

The renderer then constructs a page, a local frame and a frame view. The view has the requested pixel dimensions. The settings enable scripts, disable plug-ins and select software rendering. The client supplies the HTML bytes to `ForceSynchronousDocumentInstall` with the media type `text/html`. This use of Blink's internal frame API gives the trusted document a rendering environment without requiring an ordinary URL load. The API is specific to the Chromium revision under study. A port to a new revision needs to check the frame initialization sequence against that source.

```text
create the scheduler and page
set the fonts, script policy and software rendering policy
create a local frame with our frame client
attach the frame view at the guest's dimensions
initialize the document and install the local HTML
when Blink creates the main script context
    create the genode object in that context
    install log, publish, request and identity functions
    retain the context and object as V8 handles
when the application script runs
    bind the service handler to the real store and root element
    mount React on that element
```

The timing of `DidCreateScriptContext` is important. The application needs `genode` when its inline script executes. An implementation that inserts the property after the entire document has loaded would require another initialization step in the script. The frame client sees when Blink creates the script context, checks that its world ID is the main world and installs the binding there.

The binding belongs to the local component. A browser that visits arbitrary web pages cannot safely give its pages these same methods. The console endpoint accepts JavaScript source for execution in an independent service. The store endpoint accepts edits. Neither facility belongs on a web origin's global object.

### Measure object identity

At startup, [the React entry point](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace/main.tsx) obtains the element named `folio`. It calls `connect(element)` and mounts a root containing the Redux provider. [The connection function](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace/services.ts) calls `genode.identity(store, root)`. Native code checks that the current context equals the saved main-world context, that the first argument is an object and that Blink recognizes the second argument as an element. On the first successful invocation it retains both arguments in `v8::Global` handles.

For each subsequent collection notification, the application calls the same function with its current references. The native code uses `StrictEquals` on the original handles and the new arguments. A newly created Redux store with identical data would fail. A newly created element with the same identifier would also fail. Equality of a serialized JSON representation would miss both changes.

There is a second check on the return path. Native code obtains the handler's creation context and compares it both with the frame's current main-world context and with the saved original. Then it uses `EvaluateMethodInMainWorld` to invoke the method with the retained API object as its receiver. The following pseudocode omits local handle scopes and the exception reporting shown in the source.

```text
deliver a service notification
    get the script state for the frame's main world
    enter that script state
    read the onstate function from the saved API object
    require its creation context to equal the current context
    require the current context to equal the original one
    invoke the handler in the main world
    on a collection snapshot, ask JavaScript to present the store and root
    compare those two references with the retained values
```

The [successful interaction trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/native-guest.txt) contains eight collection deliveries. Their revisions were `0, 1, 2, 3, 4, 4, 4, 5`. Eight checks of the application model and DOM element succeeded. The repeated 4s account for the original edit, a restored collection and a replay of an already processed command. There was one mount of Folio and one initial main-world binding.

These tests establish continuity for two named objects and the callback's context during this run. They do not imply that React retained every descendant element. React can create and discard elements as its output changes. They also say nothing about sharing an object with `js_store`. That process operates on its own copy of a serialized value. The strict identity checks apply inside `panel`.


## Keep the edit separate from the last saved value

The display has to represent two versions of a note at the same time. One arrived in the last collection snapshot. The other has been typed into the editor. A storage service that publishes its entire state on every change can easily overwrite the second version if the document treats each message as a request to initialize its form.

In [`library.tsx`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace/library.tsx) the component maintains a dictionary named `drafts`. Its keys are saved addresses. A key is present when the editor has a local value for that item. The selected record comes from the collection in Redux. The expression used for the value of the text area is small enough to reproduce in full.

```tsx
value={drafts[item.url] ?? item.note}
```

The choice of the nullish coalescing operator matters. Suppose the saved note says “Read the kernel reference” and the writer selects the entire note and presses Backspace. The draft is now the empty string. Falling back on a test of truth would put the deleted text back into the editor. An empty string is a present draft. An absent key permits the application to use the service's copy.

The editor computes whether the draft differs from the saved item. It enables a write only when the service is available, a snapshot has arrived and the current mutation is complete. During submission the note is read-only. A successful reply removes the draft for the submitted address. A rejected request leaves the text in place. This establishes which copy should win when the store delivers one more copy of the last saved collection during recovery.

There is also a lifetime requirement. [`main.tsx`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace/main.tsx) renders Library, Console and System in fixed positions and uses `hidden` to select the visible view. Switching to the process table leaves the component that owns the drafts mounted. React's [description of state preservation](https://react.dev/learn/preserving-and-resetting-state) explains the dependence on a component's position and type. A conditional that replaced Library with System in the same position would discard this state. For a document containing three modest views, keeping the existing component in the tree was the simplest way to preserve the editor and the console's command history. A larger application could retain the drafts in a longer-lived parent while releasing inactive views.

![The text area contains a draft. Revision 4 still describes the last collection published by the storage process.](_assets/genode-008-verified-draft.png)

The dictionary protects a draft through replacement of a different process. Closing `panel` destroys the dictionary. Preserving unsubmitted work through termination of the editor itself would need a separate write policy, including a decision about when an unfinished note becomes persistent.

### Trace the first key press

We found two input defects by typing into the actual guest. The first prevented any shortcut from reaching Folio. The second inserted a digit that the writer had never intended to put in the form. Together they give a useful procedure for investigating keyboard problems on Sculpt.

At the OS level, the PS/2 driver and input filter deliver keyboard events according to the active focus. The [Folio option](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/option/folio) connects the local client to a GUI service. Its label must agree with the [GUI policy](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/gui/default) and the focus rules in the [Sculpt option](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/option/sculpt). This particular deployment has a single desktop client and omits the general window manager. A focus rule for a window manager does nothing for a direct GUI client with a different label. The successful test begins by hiding the Sculpt control view with F12 and typing N. The shift from the empty state to an active form establishes that the keyboard reached the application.

![Pressing N opens the form. The first address, title and note are entered through the virtual keyboard.](_assets/genode-008-verified-add.png)

Inside the application a keyboard shortcut can change focus during the handling of the same key. Folio uses the digits 1 through 3 to select its three views when the writer is outside a text field. Pressing 2 switches to Console. A layout effect in that view focuses the expression input. In an early run the first character in the new input was `2`. The listener had selected the view and the default action of the key was still available to insert text.

The corrected handler checks the target and modifiers. For a recognized navigation key it calls `preventDefault()` before selecting the view. Ordinary typing in an input or a text area has priority over those shortcuts. The same rule proved important later, when a test accidentally sent a shortcut to an editor that already had focus.

![With the shortcut consumed, the newly focused console is ready for its first expression.](_assets/genode-008-verified-command.png)

## Follow one request across a process boundary

A Genode Report session gives a client a place to publish a series of bytes. The `report_rom` component makes the latest value available under a ROM label, where a reader can obtain it and register for changes. If a producer replaces A with B before the reader examines the value, the reader can observe just B. This behavior is convenient for a process display. It requires care for edit commands. Losing the first of two pending writes would leave the corresponding user action without a result.

Folio imposes one outstanding operation per outgoing channel. The two channels serve different purposes.

|JavaScript binding|Report label|Receiving process|Reply observed in the panel|
|---|---|---|---|
|`genode.request(text)`|`request`|`js_store`|`state` with a matching acknowledgment|
|`genode.publish(text)`|`evaluate`|`js_console`|`result` with a matching identity|

The [service definitions](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace/services.ts) implement transport in RTK Query's `queryFn`. This is the extension point for an endpoint with an application-specific asynchronous operation. The [RTK Query documentation](https://redux.js.org/toolkit/rtk-query/usage/customizing-queries) describes this form together with `fakeBaseQuery`. Neither endpoint sends HTTP. The same React component can use the mutation's pending state to make the field read-only and then display an error returned through the native binding.

The client generates a 16-byte identifier when the document starts. It associates that generation with a separate increasing sequence number for each channel. A generation distinguishes a previously mounted editor from a new editor that also starts counting at one. A sequence number distinguishes successive requests from the same editor. A **revision** is different. It counts changes to the actual collection. Repeating a save of an existing address can receive an acknowledgment without changing that number.

The following example abbreviates the text fields and uses an illustrative generation. The command is represented as one JSON string on the request channel.

```json
{
  "generation": "d55ecf2a30eb4c68a1ae2ca96ef88968",
  "seq": 5,
  "action": "edit",
  "url": "https://v8.dev/docs/embed",
  "note": "Trace the call from JavaScript to the native host. Compare it with the console."
}
```

The sender encodes the string as UTF-8 and computes its byte length. The configured report buffer holds 4,096 bytes including the terminating zero. Counting JavaScript string elements would underestimate many non-ASCII payloads. The receiver must also fit the whole resulting collection, including the acknowledgment, into its own report. [`store.js`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/js_services/raw/store.js) checks the size allowing for a maximum-width revision, generation, sequence number and error text. A small operation can still be refused when the collection is full.

```mermaid
sequenceDiagram
    participant P as Folio
    participant R as report_rom
    participant S as js_store
    participant F as Recall
    P->>P: Record the pending generation and sequence
    P->>R: Submit edit on request
    R-->>S: Request ROM changed
    S->>S: Read command and build the next snapshot
    S->>F: Write temporary file and close it
    S->>F: Rename and read back collection.json
    F-->>S: Return stored bytes
    S->>R: Publish state with acknowledgment
    R-->>P: State ROM changed
    P->>P: Match acknowledgment and clear this draft
```

The native [`js_service` host](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/js_services/src/app/js_service/main.cc) owns the file operations. It writes the complete record to `collection.tmp`, checks the number of bytes written and the result of `fclose`, renames the file to `collection.json` and reads back its contents. It compares the result with the serialized record. This small protocol let us check the order in which persistence and acknowledgment occurred. It contains no explicit `fsync`. The later cold boot tests one orderly shutdown and reload. It cannot establish what would happen if power failed between the rename and a physical write.

### Evaluate an expression in the console

The console provides a second way to modify a note. This path is worth examining because it crosses two process boundaries and still preserves a single writer for the collection.

I entered the following four expressions, one at a time, after saving three pages. The [input recording](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/scripts/01-replay.py) contains the exact strings and the state transitions used to pace the experiment.

```js
items.map(page => page.title)
globalThis.first = items[0].url
edit(first, "Check keyboard focus and GUI routing.")
items[0].note
```

The first expression enumerates the copy of the collection visible in `js_console`. The second assigns a variable in the evaluation context. The third uses that variable in a later evaluation, which requires the context to survive across commands. The final expression reads the new value after the collection changes. The console reported four evaluations. The store advanced from revision 3 to revision 4 once.

![The separate console retains a JavaScript variable between expressions and reads the note after the store has changed it.](_assets/genode-008-verified-console.png)

The [console program](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/js_services/raw/console.js) can describe a proposed edit in its response. The panel checks the identity of the response and reconstructs an edit for an existing URL with a string note. It submits that operation through its ordinary request channel and waits for the store's result before displaying success in the transcript. Giving both the console and the panel direct write access to the same latest-value slot would invalidate the single-outstanding-request rule. Routing the edit through the panel preserves that rule and avoids granting the console the file system session.

This is a console for trusted local programs. The experiment does not address resource limits for arbitrary expressions or the execution of programs supplied by websites. The application document and the expressions entered here were under our control.

## Restart the storage process while a note is open

The System view first established a baseline. All four JavaScript processes were running. Folio and the report server were present. The disk held revision 4 with three items and an acknowledgment for the edit proposed by the console.

![The System view before replacement shows the original instance of the store.](_assets/genode-008-verified-system.png)

I selected Library, placed the caret after the last sentence of the V8 note, appended “ Compare it with the console.” and left the field active. At this point the committed record contained 448 bytes. Because I had made no submission, the storage process had no way to recover the new sentence. The only copy was in the graphical program.

Pressing F12 made Sculpt's [Components view](https://genode.org/documentation/articles/sculpt-26-10) visible. I selected `js_store` in its dependency graph and used its restart control. The selection matters. Restarting `panel` would intentionally destroy the JavaScript context under examination. Restarting `js_bus` would change the lifetime of the value being replayed. Rebooting the entire machine would combine both changes.

![The dependency graph shows a distinct process for each service, the report server, Folio and the file system.](_assets/genode-008-verified-graph.png)

![The selected child in Sculpt is js_store. Only this process is replaced in the controlled run.](_assets/genode-008-verified-restart.png)

When the replacement starts, its host reads the saved record. The role checks its revision, items and acknowledgment, then publishes that collection. Separately, `js_bus` can still supply the previous request. The document may therefore receive several snapshots of revision 4 without any new user action.

The service needs enough information to decide whether the request has already taken effect. Consider the protocol used for a single active writer.

```text
read the record containing the collection and the last acknowledgment
read the latest request
if the request generation matches the saved generation
    and its sequence is less than or equal to the saved sequence
        publish the existing record
        return
apply the command to a copy of the collection
increment the revision if the items changed
include the new acknowledgment in the record
persist changed record bytes before publishing them
```

In this run the original store had completed four writes. After replacement the log contained `restore revision=4 items=3` followed by `replay revision=4 items=3`. No write appeared between them. A successful recovery had to leave the disk at revision 4 until the operator submitted the draft. Both the revision and the count of actual writes were checked. An idempotent edit alone could have concealed an unnecessary rewrite.

The scheme remembers one writer generation and the last sequence accepted for it. It relies on the deployment having one writer and one outstanding request on that channel. It provides no general ordering among multiple independent writers. Nor does the store retain the results of every previous request. A larger design that needs to accept concurrent operations must specify how the service orders them and which results it retains for replay.

### The replacement was alive but displayed as incomplete

The first attempt exposed an error outside the storage code. The store restored the expected revision, republished it and handled the replay. The editor displayed the draft, correctly declined to overwrite it and disabled Save indefinitely. The System view showed the replacement as incomplete.

![The store answered, but the parent still reported the replacement as incomplete.](_assets/genode-008-focus-metrics-second.png)

Three parts of the implementation could have produced the disagreement. The monitor might have parsed the wrong field. The document might have retained an old sample. The parent might still have been emitting an old state. To separate these causes I compared the response trace with the state produced for the new child. A subsequent change in the deployment made the original report catch up. This made the timing of the parent's update important.

The relevant code lives in Genode's sandbox library. [`Sandbox::Child::try_start`](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/os/src/lib/sandbox/child.h#L595) initiates the environment sessions the child needs. A session request may complete asynchronously. At the time of the check the protection domain can already have its RAM initialized while the initial thread has yet to run. The method records incomplete dependencies and returns. [The state reporter](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/os/src/lib/sandbox/child.cc#L384) describes the intermediate state as `incomplete`.

Suppose the last environment session completes after that return. The child can now start its initial thread. It can even produce application messages. If the transition to `ALIVE` depends on another pass through `try_start`, the parent can continue to publish `incomplete` until an unrelated configuration change causes that pass. A correct monitor and a correct editor will then display a stale status.

The [change to the thread-start callback](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/os/src/lib/sandbox/child.h#L778) records the transition after the call to start the initial thread. It checks that the child is still in `RAM_INITIALIZED`, changes that state to `ALIVE` and triggers a report update. It leaves other states alone. This makes the reporting event coincide with the operation that gives the component a running thread.

This definition of *alive* is precise and limited. The thread has started. Reading a valid collection and serving the request are later application events. An invalid record could prevent the store from becoming usable after the thread has started. The test therefore requires both an updated process state and evidence of a restored collection.

### Identify which binary executes the changed code

The initial rebuild failed to change the symptom. I had rebuilt `init` and checked that its size had changed. The deployed monitor that managed the runtime linked to `sandbox.lib.so`. Its dynamic dependency on that shared library explained why a build of `init` alone did not install the new implementation.

The [boot comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/restart-matrix.txt) records the sizes printed by the loader. The numbers identify two independent changes to the boot modules.

|Run|`init` bytes|`sandbox.lib.so` bytes|Observed result|
|---|---:|---:|---|
|`ws02`|438,912|580,904|The storage reply arrived while the process view remained incomplete|
|`ws03`|438,944|580,904|Rebuilding init alone reproduced the stale status|
|`ws04`|438,912|580,928|The replacement was reported running and accepted the draft|
|`ws05`|438,912|580,928|The same image on a fresh overlay passed the exact record comparison|

The [profile](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/sculpt/workspace-pc.sculpt) now asks the [Sculpt build](https://github.com/wesen/genode-sculpt/blob/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/run/sculpt.run) to build `lib/sandbox`. The comparison also records the different digests of the local library and the earlier depot library. The combination of a dependency inspection, a boot record and a changed observable result gives stronger evidence than a successful compiler invocation.

![After replacement the editor has kept the uncommitted text and permits a save. The collection is still at revision 4.](_assets/genode-008-verified-recovered.png)

One more failure was instructive. The first successful save after the fix wrote a 478-byte record. The expected content occupied 477 bytes. In the [earlier capture](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/screenshots/native-saved.png) a single extra `e` follows the final period. The replay script had used the keyboard shortcut to refocus the editor. The editor still had focus. It treated that key as text, exactly as an editor should.

I removed the redundant keystroke, started with a fresh overlay and replayed the same expected content. The five write sizes were 212, 332, 451, 448 and 477 bytes. The first three added items. The fourth replaced a note with shorter text. The fifth appended the 29 ASCII bytes of the draft, including its leading space. The arithmetic gives an independent check on the final edit. A comparison of the parsed contents verifies which note actually changed.

![The store acknowledged the fifth operation. The editor now displays the saved value at revision 5.](_assets/genode-008-verified-saved.png)

## Read the resource report

The System view after the save answers two other questions. How much memory does each component use, and which component was replaced? The version column identifies the new store. The other five processes retained their original versions. The record of a single Folio mount and the identity checks supplement the version numbers.

![System after the save shows the replacement store, its peers and the current RAM and capability readings.](_assets/genode-008-verified-replacement.png)

Each memory cell contains two numbers. The first is the RAM the parent reports in use by that child. The second is the quota assigned to it. A mebibyte is 1,048,576 bytes. Each capability cell similarly reports the number of slots used and the number assigned. The capability count describes references to objects such as sessions, threads and dataspaces. Adding it to the RAM measurement would mix units.

|Component in this sample|RAM used in MiB|Capability slots used|
|---|---:|---:|
|Folio|639.1|1,100|
|Library store|33.2|394|
|Console|33.0|387|
|Monitor|33.0|384|
|Notifications|33.0|384|
|Report server|0.9|87|
|Sum of the displayed values|772.2|2,736|

The four independent V8 processes account for 132.2 MiB in this sample. The graphical application costs more than those four processes combined. The difference includes Blink, native process state, graphics buffers, allocator reservations charged by Genode and the application's own objects. The report does not separate these categories. It cannot tell us the live size of the JavaScript heap. The [counter experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-006--blink-in-a-native-genode-window/sources/06-allocation-analysis.md) measured how changing one large allocation affected the charge to an otherwise similar Blink application.

These six rows exclude the service that supplies executable ROMs, the operating system, the drivers, the graphics server and the rest of the machine. They describe one displayed sample rounded to tenths of a mebibyte. The 8192 MiB given to QEMU describes the whole guest. Comparing the two numbers directly would say little about how much memory a second graphical client would need.

## Close the guest and read its disk

The test so far could have succeeded with all the right data in memory. To establish what survived outside the running machine I shut the guest down and used the [readback program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/scripts/03-readback.py) on its closed disk overlay. The base image was kept unchanged for the duration of the test.

1. Check the overlay with `qemu-img check`. Convert the base and overlay together to a temporary raw disk.
2. Read the GPT entry for partition 3. Use its first sector and length to extract the file-system volume. For this image the sector size was 512 bytes.
3. Read `/recall/js_store/recall/collection.json` through `debugfs`. Parse the JSON and compare all three records, including the exact text of each note.
4. Check that the revision and acknowledged sequence are both 5. Validate the representation of the generated writer identifier separately, because a new editor chooses a fresh identifier.

The [disk observation](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/disk-record.txt) records 477 bytes, three items and a SHA-256 digest of `3a2690318b41f33c560448ac95f0d527b44d1e8929b916714a15b989389ae7bd`. That digest identifies this run. Expecting it from every fresh execution would confuse a changing identifier with the content of the saved pages.

I then started a new guest on the same base and overlay. The new instance of the storage service reported revision 5 with three items before the view displayed any saved content. The new document received its first state, and the [cold trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/cold-guest.txt) records the first evaluation of the new console. It was a fresh execution of every participating program.

![A newly booted copy of Folio starts with the three stored items at revision 5.](_assets/genode-008-verified-cold.png)

## Repeat the experiment

The repository contains two sets of files that serve different purposes. The [Genode tree](https://github.com/wesen/genode-sculpt/tree/98beac9cbc377ec15dd0071020ff947dff474e76/repos/gems/experiments/workspace) contains the document and the native deployment. The [experiment directory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/scripts) contains the replay and the exact assertions used in this article. Use the linked revisions to repeat the standalone experiment. A later desktop build also accepts offers from a browser and has a different window geometry.

The commands below assume the source-built seL4 depot, the installed Genode tools, a staged Blink executable and resources, the staged JavaScript services and the bundled Folio document. The [implementation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/reference/01-implementation-diary.md) gives the build and staging sequence. The [diagnostic image check](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/0caf95740d874824a8b9918d97d6707a0396a579/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt/sources/restart-matrix.txt) identifies the actual client, document and sandbox module. Use a new image name, overlay, serial log and capture prefix for each independent replay. Start the guest in a tmux session. Run the monitor commands in a second pane from the same directory, with the same shell variables. The replay used a 900-second operator budget to allow for the time spent inspecting the graph. Readiness depends on the recorded events.

```bash
# From the Genode source root, with research set to the ticket repository.
folio="$research/ttmp/2026/12/17/GENODE-008--the-javascript-desktop-on-sculpt"
blink="$research/ttmp/2026/12/17/GENODE-006--blink-in-a-native-genode-window"
repos/gems/experiments/workspace/stage
./tool/pack-sculpt-image workspace sel4 ../repeat.img
bash "$blink/scripts/03-boot.sh" ../repeat.img repeat ../repeat.qcow2 \
  2>&1 | tee "$folio/sources/repeat.log"
```

The monitor uses QEMU's local control socket to deliver keyboard and pointer events. The replay waits for the actual serial transitions. Its delays between keys reflect the input handling of this test machine. Check that the graph identifies the correct component before using the circular restart control, then hide the control view with F12.

```bash
python3 "$folio/scripts/01-replay.py" repeat "$folio/sources/repeat.log" repeat setup --timeout 900
# Restart js_store in the live graph and return to the document.
python3 "$folio/scripts/01-replay.py" repeat "$folio/sources/repeat.log" repeat resume --timeout 900
python3 "$folio/scripts/02-check.py" "$folio/sources/repeat.log"
```

Once the guest has stopped, run `python3 "$folio/scripts/03-readback.py" ../repeat.qcow2`. For the cold check start the same base and overlay with a distinct guest name and serial log. Supply that name and log, a new prefix, the `cold` phase and the same timeout to the replay, then use `02-check.py` with `--cold`. A passing result requires one startup of each role in the new machine. The preceding interaction run required exactly two starts of the store.

There were remaining warnings. The interaction transcript counted 109 mapping-cache flush messages, six unimplemented `minherit` calls, three nested signal warnings and one failed `munmap` lookup. The cold transcript counted 152, five, two and one respectively. These counts describe the captured intervals. They are not rates. Correct results for these operations do not establish that the same system can handle a long browsing session, every compatibility call or a sudden power loss.

![A new console reads the stored notes after a new boot. The final sentence is visible in the third note.](_assets/genode-008-verified-readback.png)

## What survived

Two different observations at the end of this experiment contain the same sentence. When only the storage service restarted, the sentence survived because the original JavaScript editor still owned it. When the entire machine restarted, the sentence survived because the storage service had accepted the fifth request and the new service had read its record. The first observation concerns the lifetime of an object. The second concerns the persistence of a value.

The distinction gives a concrete division of work for a JavaScript desktop. Keep the live document, its event handlers and its local model in one execution context when their identity matters. Give a separate service responsibility for the data that must survive that context. Specify the order of requests, what constitutes an acknowledgment and which event makes a replacement observable. These choices determine precisely which failures the user can recover from without losing an edit.
