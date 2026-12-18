---
title: "A JavaScript application on Genode — Saving a note across V8 and Blink process restarts"
aliases: [Notes on Genode]
tags: [article, genode, chromium, blink, v8, javascript]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-018]
---

# A JavaScript application on Genode — Saving a note across V8 and Blink process restarts

The first editor on this desktop had window ID 2. I saved a paragraph, typed another sentence and closed the editor without saving again. The new window had ID 3. It showed the saved paragraph. The last sentence was gone. Closing the editor from the title bar produced ID 4 and the same paragraph.

Three windows appeared during the experiment. The storage process started once. Its log contains a single new commit. Those counts let us distinguish several properties that a screenshot alone cannot establish. A document can survive destruction of its view. A draft can belong exclusively to that view. A request can commit even if its sender never receives the reply. This article examines how each property arises from the implementation and how to test it.

![The local Notes editor in Atlas after saving revision 2](_assets/genode-018-saved.png)

*Atlas supplies the title bar. The Notes process draws the editor and footer. A third process accepted the save and replaced a file.*

## What runs where

Sculpt is a desktop operating system assembled from Genode components. In this experiment it runs on the base-hw kernel inside a QEMU virtual machine with KVM, two virtual CPUs and 8 GiB of guest memory. A **component** has a role, a budget and a set of service connections. The Genode parent decides which providers may satisfy a child’s requests. A component that needs a graphical window requests a Gui session. A component that stores a file needs a route to a file system.

We built one trusted local application with two executable contexts. One runs V8 directly. V8 parses and executes JavaScript and manages the memory of JavaScript objects. The other embeds Blink, Chromium’s document engine. Blink supplies HTML parsing, the DOM, CSS layout and painting. It uses its own V8 context to run the editor. A third component, the Atlas desktop shell, embeds a separate local Blink document to implement window management.

The distinction between the two application contexts is observable. The store runs on an image that contains neither the Notes renderer nor Atlas. It accepts a document from a program with no graphical interface. We can remove the test writer and use a graphical writer with the same domain rules. The graphical deployment also includes Sketch, a separate native drawing application.

```text
                   local application source
                   workspace/notes/model.ts
                       /             \
                      /               \
     service.ts + protocol.js      view.tsx + protocol.js
              |                           |
       js_service ELF              blink_window ELF
       standalone V8               Blink + V8 + React
       notes_store                     notes
              |                           |
              |    ROM request <── Report request
              |           notes_bus       |
              |    Report state ──> ROM state
              |                           |
         File_system                     Gui
              |                           |
          recall_fs                 wm and Nitpicker
              |                           |
    /data/note.json in VFS          visible client area
```

The input to the application is one bounded UTF-8 document. At any instant the deployment allows zero or one writable client. The service owns the latest accepted body and a monotonically increasing revision. The view owns its text selection, scroll position and uncommitted draft. This model deliberately excludes concurrent editing and merging.

The source for Chromium came through the Qt WebEngine source distribution used by the project. Both experiments reuse source-built engine artifacts from the prepared development tree. The headless program links the standalone V8 archive. The graphical program links the local Blink document archive. The application uses no Qt widgets, QML or Qt WebEngine runtime. The image readback inspected 14 ELF files for the headless deployment and 25 for the graphical deployment. The separate GENODE-016 clean build was still compiling when these measurements were taken.

## From TypeScript to two executable programs

A shared JavaScript application can mean either shared source or shared objects. Here the shared unit is source. Each process has its own heap, garbage collector and address space. A reference to a DOM node belongs to the rendering context that created it. Transferring a body means encoding a string in a record and reading a new value at the receiving end.

The [bundle recipe](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/build.mjs) uses the existing Folio workspace and its pnpm lockfile. It includes the small [protocol module](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/js_services/raw/protocol.js) in both outputs. The [model](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/model.ts) checks records, calculates storage limits, constructs commands and applies a candidate edit. The bundler includes the functions used by each entry point.

The service has no Node module loader. Its file is a self-contained JavaScript expression whose final value is the receiver function. The native [js_service host](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/js_services/src/app/js_service/main.cc) reads the package’s role and program, starts a single-threaded V8 platform, creates an isolate and a context, compiles the expression, and retains the result as a V8 function. Later calls enter the same isolate and context.

The host passes a topic and a string to the receiver. The result is empty or a three-element array containing an operation, an encoded value and a diagnostic. For example, `state` asks the host to publish the current value. The operation `commit` instructs it to replace the stored record first. The JavaScript program has no general file-open callback. The C++ host selects the paths. This lets the host share the existing storage code with Folio while keeping the two documents in separate mounts.

The [graphical entry point](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/view.tsx) mounts a React tree and installs a callback in the local document. Blink’s [DidCreateScriptContext](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/blink/renderer/document.cc) installs the native methods in the main world. The [window host](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/blink/src/app/blink_window/main.cc) starts the document before subscribing to state. The subscription schedules an initial read. An already running service can therefore provide the first document without a synthetic keystroke.

## What the service routes enforce

A **Report** session lets a client submit a byte sequence to a server. A **ROM** session supplies a readable module and can notify its reader when the module changes. Genode’s `report_rom` connects the two. In this application a dedicated instance called `notes_bus` serves two policies.

| Reader requesting a ROM | Report selected by policy | Meaning |
|---|---|---|
| `notes_store -> request` | `notes -> request` | One command from the editor |
| `notes -> state` | `notes_store -> state` | The latest authoritative snapshot |

The [deployment](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/sculpt/deploy/notes) also grants the store a writable connection to `recall_fs`. The editor receives a Gui connection and no private file-system session. Neither application endpoint receives a Nic session or an evaluation channel. Other Sculpt services can still initialize networking. Their existence says nothing about the connections available to the editor. This profile contains no public Web client.

An important implementation detail appears in [Rom::Registry::lookup](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/os/src/server/report_rom/rom_registry.h). The comment states, “Enforce invariant that each module can have only one writer at a time.” When registering a second writer would violate that invariant, the registry releases it and denies the session. The module name comes from the routed session label. Putting a different name in JSON cannot create a connection.

Each module represents its latest state. If the writer submits two commands before the reader handles the update signal, the reader can see only the second. The editor therefore allows one unresolved save. While that save is outstanding the text area remains editable. Saving a second time becomes possible when the first request has been reconciled.

The [route audit](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/07-check.py) converts both HID configurations with `tool/hid format --output-xml`, checks the providers and the two policy labels, and substitutes a browser writer in a copy of each configuration. The checker rejected both substitutions. This was a static negative test. The guest experiments exercised the permitted routes.

## Attachment, revision and acknowledgment

Four values appear in a save request. Each answers a different question.

| Field | Assigned by | Question |
|---|---|---|
| `boot` | Native service host | Which service instance published the state used by the client? |
| `generation` | Attached client | Which writer issued this command? |
| `seq` | Client | Which request from that writer is being acknowledged? |
| `baseRevision` | Client, copied from state | Which committed document did the edit start from? |

The original design proposed having the parent issue a generation whenever it replaced a view. The implemented version uses the existing exclusive Report session, a fresh 128-bit service identifier and a writer identifier created by the trusted editor. The test writer has a fixed identity so that its sequence can be followed across service restarts. The native supervisor recreates children through Sculpt’s versioned deployment mechanism. The identifiers correlate messages. The operating system routes grant access.

Consider the first event after a service restart. The request ROM may still contain a save from the previous instance. The service creates a new boot identifier, restores the accepted document and acknowledgment, sets the active writer to the empty string and publishes that state. A retained command has the previous boot identifier. A fresh writer must send an attachment for the new one. Only after it sees its identity in the returned state does the editor enable editing.

The [service receiver](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/service.ts) and the native storage path implement the following sequence.

```text
on startup
    obtain a fresh service identifier
    restore the saved revision, body and last accepted request
    publish the document with no attached writer

on attachment for this service
    record the writer and publish the document

on save from the active writer
    check service, writer, sequence, base revision and body
    if replayed, publish the current snapshot
    if conflicting, return a rejection with the current document
    if too large, return a rejection without changing the document
    otherwise construct the next revision and its acknowledgment
    write the entire candidate to the temporary file and close it
    rename the temporary file over the current file
    read back the committed record and compare it with the candidate
    publish the committed record
```

A rejection identifies the rejected request separately from the last accepted acknowledgment. The client can keep an unsaved draft visible while learning which document is current. A rejected edit leaves the committed file unchanged. A storage failure stops the receiver, so a speculative JavaScript value cannot become the basis for another edit in a failed process.

## How much text fits in a 4,096-byte session?

The Report buffer holds 4,096 bytes, including a terminating zero. JavaScript string length measures UTF-16 code units. A Unicode scalar may take one or two such units and one to four UTF-8 bytes. JSON adds a second source of variation. A line feed becomes two printable characters in the encoded JSON string.

We must check two different sizes. The first is the serialized save command. The second is a snapshot containing the body and enough space for the largest acknowledgment and rejection that the protocol can produce. A note that only just fits with a one-digit revision and a short writer name might otherwise become impossible to publish after another writer attaches.

The [capacity probe](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/09-capacity.mjs) evaluates the built service expression, supplies two 32-character identifiers and tries a first save against revision zero. Each trial starts a fresh receiver. The probe searches for the largest accepted string consisting of repetitions of one character, then checks that one more repetition yields a `full` rejection.

| Repeated character | Accepted repetitions | Command bytes | Committed bytes |
|---|---:|---:|---:|
| ASCII `a` | 3,787 | 3,930 | 3,962 |
| `界` | 1,262 | 3,929 | 3,961 |
| `🌿` | 946 | 3,927 | 3,959 |
| Line feed | 1,893 | 3,929 | 3,961 |

Both byte columns include the terminator. The [measured values](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/sources/capacity.csv) describe these particular serialized records. The single-byte case leaves 134 bytes between the first committed record and the buffer limit. The model reserves space for longer counters and a later rejection. A character count shown to a user would fail to describe this limit for mixed text.

## Interrupting the storage process

A successful write followed by an acknowledgment tells us little about interruption. We need to separate the point at which a new file becomes visible from the point at which the writer learns that the operation succeeded. The [test deployment](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/sculpt/deploy/notes-test) gives an independent V8 process the writer role. Its [probe](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/probe.ts) submits a generated note. The [test entry point](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/fault.ts) asks the native host to exit at one of two positions in the storage operation.

```text
writer             service instance             current file
  |  seq 1 ──────> write temporary file
  |                exit before rename           absent
  |                restart and restore          revision 0
  |  seq 2 ──────> write, rename, read back
  |                exit before publication      revision 1, ack 2
  |                restart and restore          revision 1, ack 2
  |  seq 2 ──────> replay                       revision 1, ack 2
  |  seq 3 ──────> stale base revision 0        revision 1, ack 2
```

The first exit leaves a temporary file. Startup reads the canonical path, so this attempt does not produce an accepted note. The second exit occurs after replacement and readback. This time the writer has no response but the file contains the accepted request identity. Startup republishes revision 1 with sequence 2. Repeating sequence 2 does not increment the revision. Sequence 3 presents an obsolete base revision and receives a conflict.

The concluding probe message in the [headless trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/sources/headless.log) is `NOTES PASS revision=1 saved_seq=2 before after replay conflict`. The test checks the restored body as well as the counters. Its generated document is the only test input. The service logs byte counts, revisions and sequence numbers.

The [Sculpt manager](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/src/app/sculpt_manager/main.cc) observes the designated test exits and increments the deployed child’s version. This starts a fresh component and a fresh isolate. The writer continues running. The normal service package has no test operation for either interruption. These are controlled process exits during a running guest. Storage behavior after sudden loss of power requires a separate test of file-system and device synchronization.

## Attaching a real editor

We retained one headless test run on a disposable qcow2 overlay. The store sees `/data/note.json` through its virtual file system. The corresponding record on the disk was `/recall/notes_store/recall/note.json`. The [fixture script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/05-fixture.sh) copied the 202-byte generated record into a private copy of the graphical image, checked the accepted request identity, compared the bytes and checked the file system.

This is an offline transfer between two deployment profiles. It lets us verify that a different process can consume a record written by the standalone application. It does not measure a live transition between those profiles. The subsequent two editor replacements take place within one continuously running graphical guest.

![The first editor attached to the generated document](_assets/genode-018-open.png)

*The view displays revision 1 before the first keyboard input. The document contains the check mark written by the headless process.*

The GUI test sends PS/2 input through the QEMU monitor. It selects the editor, adds a paragraph and clicks Save. The service writes 271 bytes, accepts sequence 1 from the new writer and publishes revision 2. The sequence decreased from 2 to 1 because the writer changed. The document revision increased from 1 to 2 because a new save succeeded.

The React editor keeps a `draft` separately from its latest `saved` snapshot. An RTK Query mutation represents the pending operation. Suppose a user saves “first” and, before the acknowledgment arrives, deletes the entire draft. The previous committed body was empty. A comparison between draft and old body alone would mark the editor clean. Installing “first” into that apparently clean editor would undo the deletion.

The Redux reducer therefore checks whether a save is in flight when a snapshot arrives. It installs the accepted snapshot and preserves the current draft during that operation. It then completes the pending request only when the acknowledgment or rejection has the matching writer and sequence. On service restart it examines the recovered acknowledgment. An unresolved draft remains visible for review. The [host browser test](https://github.com/wesen/genode-sculpt/blob/730aaabcadeeb40c74cae3d195fd4f0e2ec14287/repos/gems/experiments/workspace/notes/view-test.mjs) delays delivery explicitly and checks this sequence, a duplicate reply, restart on either side of replacement, capacity and reload.

Two guest observations changed the implementation. The first graphical test showed a missing glyph for U+2713. The installed Lato and Vera fonts did not render that character in the editor. We included DejaVu Sans and its license in the Notes package and selected it as a fallback. The first test also displayed revision 2 alongside “Saving…” after the service had already replied. The native window paints immediately after delivering a state callback. The asynchronous completion of the mutation had not updated the label at that point. The editor now updates the visible save state in the same synchronous React flush as the snapshot. The opening figure shows the corrected result.

## Replacing the editor twice

After the first save the test types “Discard this draft.” and leaves it unsaved. The text appears in the editor, the revision remains 2 and the footer reports unsaved changes. This supplies a visible difference for the recovery test.

![The unsaved sentence in the original view](_assets/genode-018-dirty.png)

Ctrl-Q closes the first local document. The manager recreates the view. The new client requests the current state, attaches with a fresh generation and receives revision 2. The test then clicks the title-bar close control. Atlas sends a zero-size request to the native window manager. The view receives the change through `Gui::Connection::info_sigh` and exits. The manager creates the third view.

![A fresh Blink process displaying only committed text](_assets/genode-018-restored.png)

The [filtered serial trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/sources/view.log) identifies the sequence.

| Event | Mounted window ID | Deployed view version | Document revision |
|---|---:|---:|---:|
| First attachment | 2 | Initial | 1 |
| Save | 2 | Initial | 2 |
| Unsaved edit | 2 | Initial | 2 |
| Reopen after Ctrl-Q | 3 | 1 | 2 |
| Reopen after title-bar close | 4 | 2 | 2 |

We compared the 800 × 320 region beginning at screen coordinate (560, 251). It spans the page beneath the toolbar through the final line of text. The mouse pointer rests outside this region in the compared frames. The [image signatures](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/sources/verification.txt) for the saved and both recreated views agree. The draft signature differs. The trace also contains one service startup and one new save. Together these observations distinguish a new client reading committed data from the previous client retaining its draft.

This desktop policy automatically recreates a normally closed Notes window. Minimize hides a running view. The profile has no launch-on-demand controller. Neither closure test forcibly terminates Blink during rendering.

## Reading the memory counters

Sculpt’s runtime report includes the RAM and capability usage of each child’s protection domain. A capability is a reference to an object or service that the component can use. The RAM measurement accounts for resources charged to the domain. The table shows selected observations in the two runs. A mebibyte is 1,048,576 bytes.

| Observation | Bytes charged | MiB | Capabilities used |
|---|---:|---:|---:|
| Standalone store after recovery | 33,320,960 | 31.78 | 60 |
| Headless writer | 33,189,888 | 31.65 | 58 |
| First editor after attachment | 154,832,896 | 147.66 | 140 |
| Editor during the unsaved edit | 157,208,576 | 149.93 | 159 |
| Editor after the first recreation | 155,099,136 | 147.91 | 141 |

The store has a 64 MiB RAM quota and 1,024 capabilities. The editor inherits a 2 GiB quota and 10,000 capabilities from the local Blink package. Comparing a quota with a measurement of actual use would substantially misstate the memory cost. These samples also cannot tell us how many bytes belong to the JavaScript heap, how much host RAM QEMU has faulted in, or which submitted frame used the most memory. The shell, compositor, package ROM provider and other operating-system services have their own accounts.

The serial console still emitted loader warnings for three OpenSSL memory hooks and libc warnings including `minherit`. The exercised document and storage paths completed in their presence. This local test provides no evidence about public-site browsing or TLS behavior.

## Reproducing the results

The installed demo uses a disposable disk and the generated note. From the development machine run the following command in a terminal.

```bash
cd /home/manuel/code/others/sculpt-lab
./try-notes
```

Press **F12** to switch from Sculpt’s management interface to Atlas. Click in the document, add a line and select **Save**. Wait for **Saved**, add an unsaved sentence and press **Ctrl-Q**. The replacement editor should contain the first line and omit the second. Closing QEMU discards the run’s writes. Each launch starts from the generated fixture. This launcher leaves the existing Atlas desktop and UEFI images in place.

The precise source revision is [730aaab](https://github.com/wesen/genode-sculpt/commit/730aaabcadeeb40c74cae3d195fd4f0e2ec14287). The [experiment scripts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/02-build.sh) use the prepared Genode tree, the existing V8 and Blink archives, the Folio package and the Atlas build directory. The following commands run from `sculpt-lab/source`. Run builds and guests in tmux. The profile packer temporarily adjusts the depot reservation, so run one pack at a time.

```bash
tickets=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/18
s=$tickets/GENODE-018--javascript-applications-and-native-service-apis/scripts
logs=$s/../sources/local
mkdir -p "$logs"

# Headless build, model tests and guest with a fresh test overlay
bash "$s/02-build.sh" notes-test
bash "$s/03-boot.sh" notes-test seed18 "$logs/seed.qcow2"
```

Use a fresh overlay for that run. In a second terminal, look for `NOTES PASS` in `seed18.serial` and stop the guest through its QEMU monitor. The headless probe assumes an initially empty volume. Retain the overlay and its original backing image until the fixture has been extracted.

```bash
# From the same prepared source tree
bash "$s/04-relink.sh"
bash "$s/02-build.sh" notes
(cd repos/gems/experiments/workspace && node notes/view-test.mjs)
bash "$s/05-fixture.sh"
bash "$s/03-boot.sh" seeded view18b
```

Run the following in another terminal with the same `s` and `logs` definitions. Start the replay with Sculpt’s management interface visible. The script supplies the F12 keystroke.

```bash
python3 -B "$s/06-replay.py" view18b initial save reopen close
python3 -B "$s/07-check.py" "$logs/seed18.serial" "$logs/view18b.serial"
node "$s/09-capacity.mjs"
```

The [replay driver](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/06-replay.py) uses the Atlas calibration for the 1920 × 1080 display and the PC input filter. The [evidence script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/10-evidence.sh) records selected events and compares the text regions of six captures. The launcher’s [disk preparation](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/05-fixture.sh) and [boot configuration](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/33a01333146fbd03f64aaaa90eda3504c3de00f5/ttmp/2026/12/18/GENODE-018--javascript-applications-and-native-service-apis/scripts/03-boot.sh) are separate so that a developer can reproduce the unseeded and seeded behavior independently.

## What the application model establishes

A JavaScript program can own a persistent document and serve a client without starting a browser. The same application source tree can produce an HTML editor with the same size and revision rules. The two programs communicate using native, explicitly routed services. One process can be replaced without transferring JavaScript objects or granting the graphical program writable file-system access.

There are practical limits. Report and ROM work well for this one bounded record because a complete snapshot fits in a single message. A larger document needs a separate data path and accounting for its storage. Two simultaneous writers would require a concurrency policy and more acknowledgment history. Independent service and view replacement also leave open the question of when a desktop should release a hidden renderer. Those questions are distinct from whether the service can operate without a graphical client. The headless experiment answers that last question directly.
