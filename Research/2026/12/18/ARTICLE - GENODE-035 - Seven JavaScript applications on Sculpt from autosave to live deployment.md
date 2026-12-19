---
title: "Seven JavaScript applications on Sculpt from autosave to live deployment"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-035]
---

# Seven JavaScript applications on Sculpt from autosave to live deployment

The first document contained the sentence “At violet station”. A search for *violet* found the document, although its title was *Field notes*. I stopped the process responsible for full-text search, replaced the sentence with “The jasmine garden opens at noon.” and read the document back. The new sentence was present at revision 2. The search service was still absent.

This is a useful point at which to examine the system. The writer has received a successful save. One process has disappeared from the desktop's process report. An application with a working editor has temporarily lost a feature. What information has to remain on disk so that the feature can return without a second edit?

The implementation in GENODE-035 records two revision numbers per document. One identifies the latest text. The other identifies the revision acknowledged by the search index. When the indexer became available again, the writer's background routine found the difference and supplied the new text. The test verified that *jasmine* produced a result and that *violet* no longer did. The two checks establish different properties of the update.

![Monitor and the restored Notebook displaying a body-only match after the second boot](_assets/genode-035-post-search.png)

*Figure 1. A later observation of the same desktop. The second document, Garden journal, was typed through QEMU keyboard events. The left window reports twelve children and a sample taken 61.1 seconds into the manager's lifetime. The right window displays the match for greenhouse after reboot.*

The desktop ran on x86-64 Sculpt with Genode's base-hw kernel, two virtual CPUs, 12 GiB of guest RAM and KVM. The application set contained five graphical clients and two headless services. Each had its own standalone V8 worker. Each graphical client also had its own Blink process. This article follows the data through those programs and explains which observations support the results.

## 1. What the desktop is running

The relevant unit for a user is an application. The relevant unit for Genode's process accounting is a child of a particular parent. The distinction becomes important as soon as an application has more than one independently scheduled part.

In the preceding Fleet experiment, the manager published a configuration document to Genode init. This document describes the children to start, their resource assignments and the services they may request. A graphical application contributes two child declarations to the configuration. The first starts the shared `js_service` executable with a particular JavaScript package. The second starts `blink_window` with access to that worker. Indexer and Web need only the first declaration.

| Package | Work performed in the worker | Presentation or external interface |
| --- | --- | --- |
| Notebook | Document revisions, guarded saves, pending index work | Editor and search results |
| Tasks | Task titles, completion state, aggregate queries | Independent checklist |
| Files | Directory selection and metadata presentation | Read-only guest filesystem browser |
| Monitor | Access to the manager's observation record | Live child and RPC table |
| Console | Service descriptions and release selection | Developer controls |
| Indexer | FTS5 row replacement and match queries | Typed service calls |
| Web | Selected counters from Tasks and Notebook | HTTP on the host loopback interface |

A second group of processes supplies the common infrastructure. Records owns SQLite and the persistent mount. The manager owns the installed package catalog and the running service registry. Atlas places the windows and handles focus. Sculpt provides the network and storage services used by the deployment. The twelve children in the screenshot exclude that second group. Even the window displaying the number twelve depends on programs outside the set it measures.

```text
Linux host
  studio process ── private operator socket ─────────┐
  HTTP client ───── port 8082 ───────────────┐      │
                                              │      │
Sculpt                                        │      v
  persistent filesystem <── records <───┐     │   manager
                                         │     │   │    ^
                       Report sessions ──┘     │   │    │ child state
                                               │   v    │
                                               │  nested init
                                               │    │
     graphical workers                         │    ├─ five workers
       notebook, tasks, files, monitor, console│    ├─ five Blink clients
                                               └──> ├─ web
                                                    └─ indexer
     Blink clients ── Gui sessions ──> Atlas
```

The drawing identifies the ownership boundaries. Init starts processes and arranges routes. The manager implements application-level dispatch. A request from Web to Tasks reaches the manager through Web's control session. It is dispatched into the pending receive operation of the Tasks worker. The two application processes do not share a JavaScript heap.

### A first observation at startup

The following frame was captured during installation. Only the Tasks and Files windows had appeared. The list of files already contained separate SQLite databases for the package catalog, the indexer and Tasks. Notebook had yet to create its application database.

![Tasks and Files during the early part of the first boot](_assets/genode-035-startup.png)

*Figure 2. Files initially reported four entries. Later in the run it reported five. The independent Sketch program belongs to the surrounding desktop and is outside the Fleet count.*

There is a second distinction visible here. A user who closes or obscures a window has changed the presentation. An administrator who stops a Fleet application removes children from the nested init configuration. An administrator who activates a compatible release changes the executable JavaScript in the running worker and view. These operations have different effects on the child report, even when their immediate visual effects are similar.

The implementation can be followed in the [route generator](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/fleet/policy.js), the [manager](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) and the [worker](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/fleet/worker.js). The route generator is the place to check whether an application has a path to a native service. The manager is the place to check whether it can invoke a method on another JavaScript worker.

## 2. How an edit becomes a committed revision

An editor has several representations of a document in flight. At any instant the DOM can contain text that React has just received, the component can hold a draft, the worker can be processing a previous version, and the database can contain an older committed version. An autosave implementation has to identify which representation a particular reply describes.

The React component owns the editable title and body. Its local version counter advances on edits. The database revision advances on successful writes. These counters have different purposes. Several keystrokes may produce one database revision. An unchanged form may receive a new snapshot because some other part of the service was observed. Using the database revision to count keystrokes would lose the distinction between those cases.

### The request path

The editor schedules a save after a pause of 666 ms. The value was chosen as an initial interaction setting using the duration of a previous release experiment. That earlier observation measured a different operation. An editing study would be needed to establish an optimal delay. In this run the setting was long enough to group a sequence of keyboard events and short enough for an idle save to appear during the test.

The action passes through the shared React and Redux client. The local transport sends a JSON request over a Report session to the worker. The action carries the worker instance associated with the rendered view. This prevents a stale view from submitting an old action into a newly activated instance. The worker serializes its own actions and broker jobs, then passes the parameterized database operation to Records.

```text
writer              React                 worker                Records
  | edit               |                     |                      |
  |------------------->| draft changes       |                      |
  |                    | wait for pause      |                      |
  |                    | save(draft) ------->|                      |
  |                    |                     | UPDATE ... --------->|
  | edit again         |                     |                      |
  |------------------->| draft changes       |<------ result -------|
  |                    |<-- new snapshot ----|                      |
  |                    | retain newer text   |                      |
  |                    | save again -------->|                      |
```

A new document has no assigned row ID. Its first write inserts a row and obtains an ID. For an existing document, the SQL update checks both the ID and the earlier revision. An abbreviated version of the statement in the [Notebook service](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/notebook/service.ts) is shown below.

```sql
UPDATE docs
   SET title = json_extract(?1, '$.title'),
       body = json_extract(?1, '$.body'),
       revision = revision + 1
 WHERE id = json_extract(?1, '$.id')
   AND revision = json_extract(?1, '$.revision')
 RETURNING id
```

The storage API binds a JSON value to one SQL parameter. The owner of the database comes from the caller's session label. The document ID in the JSON selects a row inside the authorized database. Those two decisions should be made independently. Accepting a database owner from the same JSON object would allow an application to claim a different storage identity.

When an update affects no row, Notebook detects the absence of a returned ID and reports a revision change. The editor retains the draft. A user can retry a failed submission or discard the draft and return to the observed document. This protocol detects a stale update. It does not merge concurrent edits by multiple authors.

### A race that is easy to miss

Suppose the user begins with an empty document, types a title and pauses. The first save starts. While the reply is delayed, the user adds a sentence. A simplistic editor replaces the entire draft with the first returned snapshot. The sentence disappears. A different implementation preserves all fields of the newer draft, including its unassigned ID. That implementation may insert a second document on the next save.

The editor needs information from both versions. It must take the assigned ID and acknowledged revision from the reply while preserving any newer title or body. The existing client commits the returned snapshot to Redux before completing the action promise. The view keeps the latest committed document in a reference, so the continuation of the earlier action can see the new identity.

```text
submitted = local_edit_counter
send draft and wait for the acknowledgement
if the operation succeeded
    copy the returned ID and revision into the draft
    keep the draft title and body
    dirty = local_edit_counter differs from submitted
if dirty
    allow another autosave after the next editing pause
```

The [host browser test](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/04-browser.mjs) delays the first acknowledgement deliberately. It runs the compiled Studio document in Chrome and the bundled service code against Node's in-memory SQLite implementation. It waits until the first action has actually entered the delay, changes the text to “Violet station at noon”, releases the acknowledgement and requires a single row at revision 2. It then submits an out-of-date revision and verifies rejection.

![The isolated host browser test after a delayed acknowledgement](_assets/genode-035-host-notebook.png)

*Figure 3. This is the host Chrome fixture. Its deterministic delay tests the editor's ordering behavior. It does not exercise the Genode session transport, the guest filesystem or guest rendering.*

The fixture initially timed out waiting for the title field. The standalone Studio document starts reading when the native watch announces a change. The fixture installed a request function but supplied no initial event. Delivering the same initial `changed` event as the native client allowed the first read to proceed. Adding a delay before the first locator would not have supplied the missing event.

### Why an idle browser needed a timer

The native embedding drives Chromium's pending tasks through `blink_pump()`. The implementation calls `base::RunLoop().RunUntilIdle()`. Processing the currently available work and arranging to wake up when future work becomes due are separate responsibilities. Input and painting supplied frequent opportunities to run pending work while the user was active. Autosave becomes due after the user stops typing.

The [native window implementation](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc) now gives Studio an opportunity to process pending work every 250 ms. This is one quarter of Monitor's nominal sampling period. A tick by itself requests neither a snapshot nor a paint. A due callback can start a read, and a returned snapshot can cause a paint. The effective delay depends on the phase of the native timer and scheduling load in addition to the JavaScript delay. The source constants alone do not establish an end-to-end bound.

The guest test supplied a separate check. Using the QEMU monitor, I moved the pointer to the New document button, selected the title and body fields, and entered “Garden journal” and “Winter light in the greenhouse”. I left the editor idle without pressing a save command. Reading row 2 over the operator socket returned the complete title and body at revision 2.

![A native Notebook editor after keyboard entry and autosave](_assets/genode-035-writing.png)

*Figure 4. The cursor is in the native editor. The status line shows revision 2 and a current index. This earlier view used a plus character missing from the guest font set. The second Notebook release uses a text-only button.*

## 3. Separating storage from indexing

A full-text index contains information that can be reconstructed from a document. In the earlier Notebook application, SQLite triggers updated an FTS5 table in the database containing the source rows. That approach makes transactional consistency straightforward. It also ties the availability and execution time of index maintenance to the writer.

The new workload explicitly includes a headless JavaScript service. The [Indexer worker](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/indexer/service.ts) owns a private SQLite database containing an FTS5 table. Notebook has the authoritative text and a record of the revision for which Indexer has acknowledged an update. The responsibility for identifying unfinished work stays with the writer. Indexer accepts a document, updates the posting information and returns the revision number supplied with that document.

```text
app-notebook.db                      app-indexer.db
docs                                 terms using fts5
  id ────────────────────────────────> rowid
  title ─────────────────────────────> title
  body ──────────────────────────────> body
  revision
  indexed
```

The two revision fields represent a small amount of durable scheduling information. A document needs work exactly when `indexed < revision`. No independent queue insertion is required after a successful edit. If the worker exits between the database commit and its next scheduling action, the later worker can identify the outstanding row by inspecting the same condition.

### One turn of background work

The native service agent already owns a Genode Timer connection. The worker can now arm a one-shot alarm. The resulting signal enters the JavaScript event handler and schedules a turn on the worker's existing serialized queue. That queue matters because the database client supports one outstanding call. Executing an independent asynchronous query from the timer callback could race an ordinary action using the same client.

```text
take the first document whose indexed revision is behind
if there is no document
    stop scheduling work
otherwise
    send the record to indexer.index
    compare the returned revision with the submitted revision
    update indexed only where the source revision still matches
    request another turn
```

The worker requests work on startup, after activation and after actions and method calls. Once the routine finds no work it leaves the timer disarmed. A later observation of Notebook can cause another empty check. If delivery fails, the worker schedules another opportunity after one second. The retry is deliberately simple. A permanent storage failure would also cause repeated attempts, so this implementation needs a more discriminating policy before unattended use.

Indexer uses `INSERT OR REPLACE` with the source document ID as the FTS row ID. Consider a failure after the index write and before the source acknowledgement. The next delivery writes the same row. There is still one indexed document with that identity. This argument depends on the single serialized writer used here. The indexer does not maintain an independent history of versions or arbitrate between independent writers.

### Observing the outage

The first boot supplied the following sequence. The table gives the logical state of document 1. The two database fields in the intermediate states follow from the update statements and the pending count. The replay independently observed the body, the count, the process state and the query results.

| Event | Revision | Indexed revision | Observation |
| --- | ---: | ---: | --- |
| Save the first text and wait for indexing | 1 | 1 | A body-only query for violet returns Field notes |
| Stop Indexer | 1 | 1 | The child with ID 1 leaves the report |
| Save the replacement sentence | 2 | 1 | Read returns the jasmine sentence and one row is pending |
| Restart Indexer | 2 | 1 until delivery | The replacement child has ID 13 |
| Finish the deferred operation | 2 | 2 | Pending falls to zero, jasmine matches and violet does not |

The worker recorded `Background deferred unknown export` while the provider was absent. That message comes from the broker's provider lookup. It is possible to diagnose the interruption without interpreting a rendering symptom. The [event excerpt](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/events.txt) records the affected service and its new epoch. The [two-boot transcript](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/evidence.txt) records the assertions and returned values.

### What the query means

The search service accepts a literal phrase. It doubles embedded quotation marks and wraps the phrase in quotation marks for the FTS5 query language. It passes the result through the parameterized database API. SQL parameter binding and FTS expression quoting solve separate problems. The SQL engine interprets the outer statement. FTS5 interprets the value supplied to MATCH.

The query searches both the title and body, orders matching documents by rank and returns the first eight summaries. The unfiltered document browser pages through the collection in groups of eight. A search that returns eight hits should be refined to narrow the results. The selected document is read from the source table so that the editor shows the authoritative revision even if the displayed match came from a slightly older search snapshot.

### Two meanings of background execution

The term background can describe a program that runs without a window. It can also describe an operation that can finish after the initiating user action returns. The indexer has both properties in this deployment, through different mechanisms. Its manifest omits the window. Notebook separately schedules the delivery of committed work. Removing the window alone would not remove index maintenance from the editor's acknowledgement path.

## 4. Files and the meaning of a guest filesystem

The path `/data` needs a qualification in a component system. A process sees the filesystem configured for that process. In this deployment the native records component has a persistent filesystem mounted under `/data`, a temporary filesystem under `/tmp` and device entries under `/dev`. Its root can be enumerated. A browser showing this namespace should say which component supplied it.

The [Files worker](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/files/service.ts) maintains a selected path, requests a directory listing and sorts the result for display. The authority to enumerate directories is checked in the [native storage implementation](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/services/include/database.h). The existing call route identifies the caller. When the owner is Files, the endpoint accepts a directory operation in place of the normal application SQL request. It accepts only the mount points used in this experiment.

The native implementation opens the selected directory, iterates the directory entries and obtains metadata with `lstat`. It skips the two special entries for the current and parent directories. The path passed to the metadata call is composed of the approved directory and the entry returned by the filesystem. A request for `/data/..` is rejected at the directory selection step. The program does not read the contents of arbitrary files or open the devices listed under the device directory.

![Tasks and the refreshed Files window showing separate databases](_assets/genode-035-storage.png)

*Figure 5. The storage namespace after both documents had been written. Files lists five entries. The database containing the package catalog is visible as metadata. The view has no operation that reads the catalog contents.*

The directory changed between Figures 2 and 5. Five entries were visible after the second live deployment.

| Entry | Bytes in Figure 5 | Interpretation |
| --- | ---: | --- |
| `app-_studio.db` | 53,248 | Installed application catalog |
| `app-indexer.db` | 24,576 | Derived full-text index |
| `app-notebook.db` | 8,192 | Document rows and revision markers |
| `app-tasks.db` | 8,192 | Independent task list |
| `notes.db` | 28,672 | Existing database opened by the native records program |

The last row is particularly easy to misinterpret. The native storage component still initializes its original notes database. The new Fleet Notebook uses its own owner-derived file. Seeing a file named `notes.db` therefore tells us little about which application supplied the visible document. A session label, the database routing code and a successful read through the selected worker identify the data more precisely.

File sizes have a similar limitation. An 8,192-byte SQLite file can hold a short document and substantial unused space. Adding a second short document need not change its file length. Querying the application is a stronger test of the number of documents. The file browser has a different use. It establishes which files are present in the component's namespace and shows how the allocation changes over time.

## 5. Tasks as an independent control application

A test of program replacement is more informative if a second program continues to do useful work. In this run Tasks served two purposes. Its stable data set gave us a simple way to check persistence, and its small view provided a visible target for live deployment.

The original [Tasks service](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/tasks/service.ts) already maintained a private checklist with add and toggle actions. The experiment exposed completion through a typed method for replay and added an aggregate query for Web. The three tasks were “Measure the guest”, “Review the search index” and “Deploy the new Tasks view”. The first was marked complete. The release changed the heading from *My tasks* to *Release checklist*. It did not change the task table.

![The new Tasks view and the second Notebook release after a body-only search](_assets/genode-035-full-search.png)

*Figure 6. The left view is running Tasks version 2 and shows one completed task. The right view is running Notebook version 2. Searching for greenhouse finds Garden journal, whose title contains no matching token.*

It would be possible to implement this desktop as a single JavaScript application with a route for each screen. That design would permit common state and would eliminate several process launch costs. It would also remove the particular property under investigation. Here the task service can keep its own database, worker and rendering process while the indexer is removed and recreated. The cost of this arrangement is visible in the resource measurements.

## 6. How the developer console deploys a release

The operator begins with a local source directory. The same package builder used for installation compiles the service and the view. The manifest names the application, its release number, resource requirements, imports, exports and access to the database and network. Package construction also checks the size of the serialized message against the Report envelope.

The new `stage` command sends a candidate through the existing private operator socket. The manager validates the package and checks the proposed version and permissions. For an accepted candidate it records the package in a map keyed by application ID. The candidate remains in manager memory while awaiting a decision. Staging alone does not update the stored release or the active view.

![Developer console displaying Deploy v2 alongside Notebook](_assets/genode-035-console-stage.png)

*Figure 7. The operator has staged a candidate. Console still reports Tasks v1 and offers Deploy v2. The latest log entry records the staging operation. The earlier Notebook build appears on the right.*

The console gets its data through a restricted request to the manager. The manager obtains the session's source label using the native request token, looks up the worker and compares the supplied epoch to the current instance. The caller name embedded by the routing path determines whether the worker may observe the graph or request activation. Console receives service descriptions and recent activity. Monitor receives the narrower observation record. The operating assumption is that the local operator controls which trusted packages occupy these names.

### Why the selection includes a version

There can be a delay between observing a candidate and clicking Deploy. If the console sent only an application name, the manager could apply a newer candidate that arrived during that interval. The request includes the selected release number. The manager compares it against the staged entry before entering the existing reload procedure.

```text
operator                     manager                       worker
   | stage candidate ---------->|                              |
   |                            | remember candidate           |
Console                         |                              |
   | observe ------------------>|                              |
   |<------ active and staged --|                              |
   | deploy(id, version) ------>|                              |
   |                            | prepare(candidate) --------->|
   |                            |<----------------------- ready |
   |                            | persist candidate in catalog |
   |                            | activate ------------------->|
   |                            |<----------------------- done |
   |<------ active version -----|                              |
```

Version selection identifies a release number. It is not a content digest. The design assumes the trusted developer assigns a distinct version to distinct candidate contents. It also excludes activation of Console through its own worker. While handling a deployment request that worker would be waiting for a manager reply. Asking the same worker to accept a preparation job as a prerequisite for that reply introduces a circular dependency. The external operator can reload Console directly.

### A negative test before the visible change

The replay first changed Tasks to request network access. The manager returned `incompatible replacement`. It then staged version 2 with the original permissions and the changed heading. This checks the meaning of compatible replacement at the point where the manager has the old and proposed packages available for comparison.

Using the QEMU mouse input path, I clicked Refresh in the console and then Deploy v2. The manager logged `Fleet tasks reload version=2`. The native browser logged `Studio view tasks instance=3 version=2 generation=8`. The [staged report](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/staged.txt) and [activated report](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/activated.txt) contain the same mapping of twelve names to child IDs.

![The developer console following successful activation](_assets/genode-035-deployed.png)

*Figure 8. Console reports Tasks v2. The candidate has been removed, and the log records the reload. The unchanged epoch belongs to the running worker. The release and the process lifetime are separate quantities.*

Four different numbers appear in this part of the system.

| Identifier | Assigned by | Why it changes |
| --- | --- | --- |
| Child ID | Nested init | A child is created within this parent's lifetime |
| Epoch | Fleet manager | An application starts or restarts |
| Package version | Package author | A release is built and installed or activated |
| View instance | Worker | The worker starts or activates a replacement |

The view instance began with the worker epoch and advanced during activation. In the Tasks example the worker epoch remained 2 while the view instance became 3. After a complete reboot a new parent can reuse a numeric child ID. A comparison of IDs across distinct parent lifetimes cannot establish that a process survived the reboot. The recovered package version and persisted task rows answer that question about application state.

## 7. Reading Monitor as a measurement instrument

Monitor combines a sampled state report from init with counters maintained by the Fleet manager. The state report provides the process identities and resource fields. The broker provides the number of calls it delivered, the outcomes and timing for each provider. A renderer child has RAM and capabilities. It has no independent row in the broker's provider registry. Monitor leaves those call fields empty.

The [report parser](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/monitor/report.ts) extracts a child name and ID, converts the RAM suffix to MiB, and reads the capability count. The native report uses values such as `32644K`. Dividing by 1,024 yields 31.87890625 MiB. The view rounds the displayed value to two decimal places. The totals use the parsed values before rounding.

An independent check ran the same TypeScript parser against the saved five-child report from GENODE-030. It returned 380.5859375 MiB and 519 used capabilities. The [measurement script](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/08-metrics.mjs) checks this control case and verifies row and ID counts for the new reports.

### Five windows inside a fixed RAM budget

The earlier deployment reserved 2 GiB per Blink child. Five such assignments would require 10 GiB before any of the standalone services were admitted. The parent had 5 GiB. The earlier measurements showed that a representative renderer was charged about 141 MiB after startup. Reducing the assignment was worth testing, but a steady-state reading alone could not establish how much was needed during launch.

The new run assigned 768 MiB and 2,048 capabilities per view. Each worker retained 64 MiB and 1,024 capabilities. The parent kept 5 GiB of RAM and received 20,480 capability slots. The previous five-child and new twelve-child workloads therefore have an interesting equality.

```text
preceding run       3 × 64 + 2 × 2048 = 4288 MiB
seven applications  7 × 64 + 5 ×  768 = 4288 MiB

new child capability assignments
                    7 × 1024 + 5 × 2048 = 17408
parent difference   20480 − 17408       =  3072
```

The two configurations assigned the same total child RAM. The observed charges were quite different. The number of running renderers increased, and each renderer incurred its own startup and runtime costs. The experiment demonstrates a working allocation for these applications and this workload. It does not determine a safe minimum for arbitrary web content.

| Observation | Children | RAM used in MiB | Capabilities used |
| --- | ---: | ---: | ---: |
| Previous control | 5 | 380.59 | 519 |
| All seven apps ready, first boot | 12 | 940.39 | 1,279 |
| Tasks replacement staged | 12 | 940.88 | 1,283 |
| After deployment and interactive editing | 12 | 948.68 | 1,318 |
| After restarting the VM and launching the installed applications | 12 | 940.52 | 1,280 |

On the first twelve-child sample, the five windows accounted for 712.21 MiB. The seven workers accounted for 228.18 MiB. The windows therefore accounted for about 75.7 percent of the measured child charge. A decision to optimize only the JavaScript service heaps would leave most of this subtotal outside the investigation.

The following per-process figures are from the later [activated report](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/activated.txt). Grouping each view with its worker makes the cost of a graphical application explicit.

| Application | Worker MiB | View MiB | Worker caps | View caps |
| --- | ---: | ---: | ---: | ---: |
| Notebook | 31.88 | 143.09 | 80 | 158 |
| Tasks | 31.88 | 140.77 | 80 | 138 |
| Files | 34.39 | 140.08 | 82 | 137 |
| Monitor | 32.91 | 154.32 | 86 | 176 |
| Console | 31.88 | 141.21 | 79 | 142 |
| Web | 34.52 | — | 89 | — |
| Indexer | 31.75 | — | 71 | — |
| Sum before rounding | 229.21 | 719.47 | 567 | 751 |

The increase between the first and activated observations includes normal initialization, user input, service queries, a new Indexer process and a release change. Assigning the entire increase to reload would require holding the other variables fixed. The cost of the monitor is another example of this problem. Its own view was the largest renderer in the later sample, and it was regularly rebuilding a process table. A longer measurement comparing paused and live operation would help determine whether the charge stabilizes.

### What the IPC counters cover

Fleet records a start timestamp at provider dispatch and an end timestamp when the matching job reply arrives. The difference includes time waiting for another service and time waiting to be scheduled. If Notebook invokes Indexer, Notebook's inclusive interval can contain Indexer's entire interval. Adding all the provider durations does not produce CPU time.

During the first replay, Monitor observed the Tasks completion count at five. An independent call to `tasks.size` returned three. The next sample showed six completed calls. The test repeated the observation after replacement and after reboot. This verifies that the displayed measurement responds to provider traffic. The Files failures shown in the frames include deliberate requests for an invalid directory.

The monitor covers brokered service calls. Direct view actions, storage requests and kernel IPC are different operations. A count of six here cannot be interpreted as six kernel crossings. A kernel event trace would have to be correlated with the application jobs to make a claim about that relationship.

## 8. A web service with a small interface

The host needs a way to observe selected application behavior without moving the developer interface onto the network. Web is a headless worker with the sole network grant in the application set. It imports two read operations. Its [snapshot function](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/genode/repos/gems/experiments/workspace/studio/apps/web/service.ts) asks Tasks for its aggregate values and Notebook for the number of documents and outstanding indexing jobs.

The service issues the calls sequentially. The worker's control connection supports one pending operation. The two numbers are independent observations taken close together. A task or document can change between them. The endpoint is suitable for observing the experiment, while a transaction spanning the two databases would require a different design.

```sh
curl http://127.0.0.1:8082/
```

The second boot returned this JSON.

```json
{
  "id": "web",
  "version": 1,
  "state": {
    "tasks": { "total": 3, "done": 1 },
    "notebook": { "total": 2, "pending": 0 }
  }
}
```

The host port is forwarded to guest TCP port 80. The existing native HTTP handler parses the request, checks the expected authority and passes the accepted route into the worker. The worker selects fields from its two results. The response excludes the note bodies, file listing and deployment controls. The replay also checked that a request for `/deploy` received no application route.

The operator socket has substantially greater authority. It accepts trusted code for installation and deployment. Restricting the public data returned over HTTP does not make it safe to distribute the operator socket. The two interfaces serve deliberately different users.

## 9. Rebooting without reinstalling

A persistent application contains more than its user data. To repeat a particular behavior after a reboot the system also needs the active package, the application identity and the routes that let it reach its data. The manager stores the installed packages in the catalog database. On startup it reads that catalog and reconstructs the installed set. The applications begin in the stopped state.

For the recovery test I terminated the first QEMU process and started a second process with the same writable qcow2 overlay. The replay read the catalog before taking any action on the packages. It required all seven names and required that each package was stopped. It then launched the installed versions. No installation command was issued during this phase.

![The recovered developer console and the document entered on the previous boot](_assets/genode-035-recovered.png)

*Figure 9. The restored Console lists version 2 of Tasks and Notebook. The editor displays the document entered with QEMU keyboard events in the previous VM. The title and sentence were also verified through the worker interface.*

The checks covered several kinds of persistence.

- The task service reported three tasks, and the HTTP summary reported one completion.
- The catalog retained the deployed Tasks release. Its view still used the changed heading.
- The first note retained the sentence written while Indexer was absent. Searching for jasmine returned the expected document.
- The second note retained its full keyboard-entered text. A search for greenhouse returned the same document ID and title.
- The guest exposed separate SQLite files after reboot. The web summary reported two documents with no outstanding indexing work.

This was a controlled restart after the writes had completed. The test does not establish the outcome of power loss during the catalog update, interruption while a database write is in progress, or termination of a worker that holds an outstanding broker request.

## 10. Reproducing and reviewing the experiment

The development checkout already contained the standalone V8 archive, the Blink embedding and the prepared Genode depot. This run rebuilt the relevant native service and window programs and compiled the application packages. It used the existing source-built rendering components. The separate Chromium archive compilation was still under way during qualification. It subsequently completed its 2,384th step, producing `obj/genode_browser/libbrowser.a`. That completion is a build result. The disk tested here did not incorporate that new archive. A dependency check examined 28 ELF files and the depot paths for Qt.

One intermediate disk failed the executable identity check. The new window program finished linking after the packer had selected its input. The readback reported `blink_window: FAILED`. The corrected run put the new executable into a separate disk, compared the installed bytes, ran a filesystem check and reran the image verification procedure. The qualified disk's SHA-256 was `dbd57f5498ae79df88bfd403b5df04aee9488793abc712bfa989c6f70336bbb8`. A filesystem-valid disk and a disk containing the intended program revision are distinct assertions.

The normal [build script](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/01-build.sh) now builds the native window before packaging. The [incremental correction](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/09-refresh.sh) records the procedure used for that intermediate failure. The public source revision is `4e78f03`. Applying its overlay to the pinned upstream tree reproduced the source tree of the development checkout at `cf19161`.

### Procedure for a prepared checkout

Use the Genode root as the working directory. Set `TICKETS` to the absolute path of the repository's `ttmp/2026/12/18` directory. Preserve the adjacent ticket directories because the launchers reuse the image packer, monitor and mouse calibration from the earlier experiments. Use a fresh output directory and an unused overlay for the initial run. The Fleet port and guest name must be free.

```sh
scripts=$(echo "$TICKETS"/GENODE-035--*/scripts)
tmux new-session -d -s build35 "bash '$scripts/01-build.sh'"
```

After the build passes readback, run the first phase. The script uses the launcher's 1920 by 1080 screen and the initial window order. Avoid interacting with the pointer during its input sequence.

```sh
tmux new-session -d -s check35 "bash '$scripts/07-first-run.sh'"
```

The constituent steps were run in phases during development. The [first-run script](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/07-first-run.sh) collects them for repetition. The [replay](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/05-replay.py) contains the programmatic assertions. It uses the private operator socket for administrative actions and a separate HTTP client for the web projection. The [input helper](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/06-input.py) uses the same QEMU mouse and keyboard path as interactive input.

Once the first phase has verified the live release and the document has finished saving, repeat the experiment on the existing disk.

```sh
tmux new-session -d -s recover35 "bash '$scripts/10-recover.sh'"
```

The [recovery script](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/10-recover.sh) preserves the first serial log before starting the second guest. The [initial report](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/boot-initial.txt) and [recovery report](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/boot-recover.txt) provide comparable object sets. The [summary measurements](https://github.com/wesen/sculpt-lab/blob/4e78f03ce16abeebe6a1c15400efbe493555c8df/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/sources/measurements.txt) are derived from those reports and the two observations around deployment.

### Reading the result

The most useful finding is the separation of three kinds of progress. The editor can acknowledge a durable document before indexing completes. The developer can change behavior before replacing a process. The manager can recover installed code before any application has started. In each case the system contains an intermediate state that a user or developer can observe. The desktop becomes easier to inspect when those states have explicit names, independent measurements and a reproducible transition to the next state.
