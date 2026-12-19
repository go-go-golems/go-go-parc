---
title: "Running the Slop Desktop Notes actor and tray on Sculpt"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, sqlite, desktop-notes]
tickets: [GENODE-048]
---

# Running the Slop Desktop Notes actor and tray on Sculpt

A user opens Quick note in Atlas, enters *review the solar generation chart at noon*, then submits it. Three things should be true after a reboot. The text should still be present. The card should still be unread. The number beside Quick note should still be one. The first two assertions concern the application's private database. The third concerns what another process can learn about that database.

This experiment runs the Desktop Notes example from Slop Computer on the Genode desktop. The original page renders its notes in Blink. The original actor executes in a separate V8 process. An existing native service called Records opens SQLite on behalf of the actor. Atlas, the desktop shell, receives a number through the application manager. It can show that number without reading the text of any note.

![The Notes card beside a generated application and an Atlas unread count of one](_assets/genode-048-note-badge.png)

*Figure 1. In the QEMU guest, Desktop Notes occupies an 800 × 768 view in front of Relay. The orange card contains the submitted text. The top right of the desktop shows “Quick note · 1”. The Solar generation graph belongs to a separate application.*

## 1. What it means to run the original application

The example occupies a small directory in Slop Computer. Its `app.json` names the HTML page and an actor file. The actor declares three actions, the capabilities they require, and the program to run for each action. The page contains an input form, note cards, a single-note view and a compact input view. A third file, `desktop.js`, declares shell facilities including a tray, templates, file handling and a shortcut. The page and actor have different assumptions about their host.

| Slop source | Behavior retained on Sculpt | Integration code |
| --- | --- | --- |
| `app.json` | Identifies the source page and actor | `desktop-notes/build.mjs` reads the two file names |
| `actor.js` | Executes the original add, mark-read, delete and recount functions | `desktop-notes/service.ts` supplies the synchronous operations used by the actor |
| `index.html` | Renders the form, card styles, status, timestamp and routes | The builder replaces the host-dependent calls in the generated page |
| `templates/*.md` | Provides the text of Idea and Meeting | The builder puts both templates in the HTML ROM |
| `desktop.js` | Defines the source behavior for comparison | Atlas implements Quick note and the count. Page controls implement the other selected commands |

The example is a useful second application after Relay. Both pages use documents, and the underlying SQLite service can be the same. The programming contracts are different. Relay explicitly awaits a read. The Notes actor executes its collection query synchronously and uses the result before returning from an action. Implementing the latter by returning a promise would give the caller an object with no `size` field.

A direct rewrite of the actions in SQL would have left that difference untested. This port includes the actual actor source in the service program. The build encloses its declarations in a function with the parameters `use` and `defineActor`. The wrapper receives the actor's declared actions, and the service invokes them. Build-time replacements in the page check their expected source text. A changed integration point fails the build, which gives the maintainer a place to inspect when updating Slop.

## 2. Two independent processes and a shared route to storage

A package has an application identifier, a worker program, a set of callable methods and a resource grant. For Desktop Notes the identifier is `desktop_notes`. Its manifest requests a private database, a window and no network. The `document` flag selects an application-specific HTML ROM. The page bytes are present in the image. Installing a worker program alone cannot introduce a new HTML document into this image.

```text
                     Atlas desktop
                     │          ▲
           quick(null)          │ package summary and badge
                     ▼          │
                    Fleet manager
                     │          ▲
           quick(null)          │ badge(n)
                     ▼          │
  Blink window  ↔  V8 worker for desktop_notes
   DOM and CSS       │  actor and working set
   input draft       │  query(sql, args)
                     ▼
                    Records
                     │  label from the Genode session
                     ▼
             app-desktop_notes.db
```

The manager handles application lifetimes. The worker owns the JavaScript state during one execution. The page can disappear without destroying the database. A separate manager operation can stop the worker, which destroys its in-memory collection as well. The file remains available to the next worker started with the same application identity and attached to the same persistent volume.

The underlying route is significant. For a query from this worker, Records receives the label `fleet -> desktop_notes -> call`. Its SDK handler constructs the database name using the label. A service call does not accept a file path into another application's database. The host test for the related Relay store created data through the Relay label and queried the same table name through the Notes label. The second connection found zero Relay documents.

## 3. Executing an action with synchronous reads

Consider the operation that creates a note. In the source actor, the action first converts the supplied value to text, removes leading and trailing whitespace and takes up to 2,000 JavaScript string units. An empty string causes the actor to call its failure callback. The actor then constructs a document identifier using the current time and a random component. It saves a record containing the string, a false read flag and a timestamp. Before returning, it executes the equivalent of the following code.

```js
const n = db.collection('notes').where('read', '==', false).get().size
desktop.state('unread').set(n)
return n
```

The query must observe the newly created note. In particular, it cannot rely on a database write that might complete after the action has returned. The service keeps an in-memory collection keyed by document ID. At startup it reads the table in ascending ID order. Each subsequent query starts after the ID of the row just obtained. This allows a collection larger than one Report message while keeping the startup algorithm simple.

For each action the worker constructs a working copy of this map. A note update replaces the corresponding object. This detail matters for the shallow copy of the map. An in-place property mutation of a shared object would also modify the previously committed view. The current actor only needs the operations in the following sequence.

```text
working = copy the current map
run the requested Slop action against working
compute the number of unread rows in working
check the actor's returned count and proposed desktop state
execute the corresponding SQLite mutation
make working the current collection
publish the new count to Fleet
return the action result to the page
```

Fleet queues requests for a worker. Two add operations therefore cannot run simultaneously against the same prior collection. A second requirement is that this worker is the only writer for its own notes table. If another process could independently update a note, this design would require an invalidation protocol.

### 3.1 The durable mutation

The persistent table has two fields. The key is the actor-generated ID and the body is a JSON string. A decoded row might contain the following fields.

```json
{
  "text": "review the solar generation chart at noon",
  "read": false,
  "at": 1797706800000
}
```

The timestamp here illustrates the representation. The live application passes its clock value to the actor. The page uses that value to compute the relative time shown beneath each card.

| Command | Source action | Durable operation |
| --- | --- | --- |
| Add | Insert one unread document and recount | Insert its ID and JSON body |
| Mark all read | Update every unread document and recount | One update selects rows whose read flag is false |
| Delete all | Delete every document and recount | One delete clears the active notes table |

The worker runs the original action to obtain the logical state change. The SQL statements are deliberately specific to these three actions. For example, marking the collection read uses a JSON boolean, which survives the next JSON decode as a boolean.

```sql
UPDATE notes
SET body = json_set(body, '$.read', json('true'))
WHERE NOT json_extract(body, '$.read')
```

This representation avoids an RPC per updated note. It also ensures that opening a separate SQLite connection for each Records call does not split a mark-all action across multiple database transactions. If a future version of the actor starts adding a separate read timestamp, both the durable update and its tests must change.

The source marks Delete all as an administrative action. The private page displays a confirmation panel, and the service requires confirmation before invoking that action. The package exports only the quick method to other services. Confirmation is a user interaction rule. The identity and route checks provide isolation between applications.

## 4. How a tray count reaches the desktop

The count has three representations. The actor computes a proposed integer from a working collection. The service checks it and, after saving, sends the committed count to Fleet. The page also computes a count from the rows it renders. Comparing the page with the desktop provides two observable readings.

The manager binds a badge update to the current execution of `desktop_notes`. It accepts a nonnegative integer and includes it in the summary of the running package. Atlas can display a count when it receives the next summary. The worker recalculates the count on startup. There is no extra persistent integer to keep synchronized with the private documents.

A failure after a database commit and before delivery of the badge can still leave a stale display. SQLite and the desktop are independent recipients. Reconstructing the badge from the current rows at worker startup handles this case on the next launch. A test that only looked at the application immediately after saving would miss that distinction.

### 4.1 The quick command

The Quick note button calls a manager operation that starts Notes if necessary, waits for the worker to become ready and calls `quick(null)`. The method increments a counter. Fleet signals a change to the view. A read from the page includes the counter, so a command that arrives before the page has subscribed can still be observed on the first read.

![Quick entry in the Notes window under Atlas](_assets/genode-048-r3quick.png)

*Figure 2. Quick entry reuses the Notes window. Its compact form shares the same actor and private database as the full list.*

The source includes a dedicated small window and a route called `/quick`. The port uses this route in the existing Notes window. Creating another application would have introduced a second worker identity and therefore another database. The user can enter the route from the Notes toolbar, from the desktop button, or with Ctrl+Shift+N when Atlas has keyboard focus. Ctrl+Enter submits the form in the page. The guest input exercise used the desktop button and the emulated keyboard. That run measures the pointer and keyboard interaction, without establishing the behavior of every host key combination.

![Editing a note through the emulated keyboard](_assets/genode-048-note-entry.png)

*Figure 3. The text is still an editable draft. A draft displayed by Blink and a committed row in Records represent different states.*

## 5. Moving notes across the Report boundary

A fixed-size message can carry one valid note while a valid collection may be arbitrarily larger than that message. The actor's limit is 2,000 UTF-16 units per note. A JSON control escape such as `\u0001` occupies six bytes. Two notes can therefore contribute up to 24,000 bytes of escaped text in a response. The remaining space in a 32 KiB working budget accommodates IDs, field names, timestamps and the envelope. The native channel itself is 65,536 bytes.

The page calls the worker with a starting offset and receives up to two records, a total count, the unread count and the activation counter. It advances the offset by the number of rows received, collects the results and then calls the page's render callback once. In the host run, the largest observed page exchange was 24,200 bytes. The largest request to Records was 18,226 bytes. The test includes control characters and a string combining a CJK character with a supplementary Unicode character.

This method favors simplicity for a small collection. Startup uses one SQL request per row plus a final empty response. Each mutation copies the map, recounts entries and reloads the list. The cost grows with the complete collection. A service intended for thousands of notes should page by a stable key and send incremental changes to the renderer.

## 6. Saving a Markdown snapshot

The source desktop module exports notes in timestamp order, prefixing each note with a dash and joining the entries with a newline. The port uses the same text format. A multiline body remains multiline. The format is intended for reading. It contains neither document IDs nor read flags.

The Export panel displays the text and offers **Save notes.md**. A private revision is saved through the file implementation developed for Relay. The Notes worker restricts this route to the file named `notes.md`. The same SQL tables have independent contents because Records opens `app-desktop_notes.db`. This design permits Notes to start without launching the Files, Notebook and Indexer applications.

The Import panel can reopen the saved file, accept pasted text or use a file input where the host provides one. Selecting a passage lets the user add a portion as a new note. The actor's normal 2,000-unit limit still applies. Deleting active notes leaves a previously requested Markdown snapshot in the private file store. The export can therefore outlive its source notes.

![Host browser displaying the saved Markdown snapshot](_assets/genode-048-host-export.png)

*Figure 4. This capture comes from Chrome on the development host. The test saved revision one, started fresh service and renderer instances, reopened the file and compared every character with the original export. Native guest file dialogs and host clipboard integration were outside that test.*

## 7. Tests at three boundaries

The host harness launches Chrome, loads the generated HTML and runs the compiled service package in the test process. It supplies the native message entry point and records badge updates. SQLite calls use a compiled driver for the actual C++ Records implementation. The guest test adds the Genode session routes, the real worker, the shell, the emulated keyboard and the persistent guest disk.

| Observation | Result | What it exercises |
| --- | --- | --- |
| Empty text and unconfirmed deletion | Both rejected | Original actor validation and local administrative confirmation |
| Quick route and Ctrl+Enter | One additional note | Page routing and the actor command |
| Meeting template, text import, Markdown file input and drop | Four more cards | The host page integration |
| First host restart | Nine notes, eight unread | A new worker recomputes its badge |
| Host restart after Mark all read | Nine notes, zero unread | Durable collection update |
| Host restart after confirmed deletion | Zero notes | Durable deletion |
| First guest session | One card and one unread item | Input, actor, Records and Atlas |
| Guest reboot with the same writable disk | The original card and one unread item | Recovery without the first application processes |

![The recovered Notes card and tray count while Relay is loading](_assets/genode-048-after-reboot.png)

*Figure 5. The second boot recovered the saved text and badge. Relay is still loading its workbench. Opening Notes does not depend on establishing an inference connection.*

The serial transcript gives the page observations on either side of the reboot.

```text
first session
  Notes ready total=0 unread=0
  Notes ready total=1 unread=1

after reboot
  Notes ready total=1 unread=1
```

The guest capture precedes the private Markdown revision controls. Those controls were exercised separately in the host run. Its final source build produced 8,776 bytes of Fleet package data and a 23,025-byte HTML document. These are serialization sizes. The running Blink window, V8 isolate and graphical buffers occupy additional memory.

## 8. Rebuilding and reviewing the experiment

In a prepared development checkout, run the following command from `sculpt-lab/source`. The ticket test expects the lab SQLite object from GENODE-022 and uses the Records driver from GENODE-043.

```bash
tickets=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/19
slop=/home/manuel/code/wesen/slop-computer
bash "$tickets"/GENODE-048--*/scripts/02-test.sh "$slop"
```

To build the application for the guest, supply an output directory to the application builder. The same staged worker must accompany the prepared Notes HTML in the guest image.

```bash
cd repos/gems/experiments/workspace
node studio/desktop-notes/build.mjs "$slop" /tmp/notes-build
```

The resulting `desktop-notes/` directory includes the actor wrapper used by the Studio installer. The generated `desktop_notes.json` is the compiled package. The image assembly in GENODE-042 copies `notes.html` into the Fleet document set under the expected application ID. Starting a new guest with a fresh writable overlay will also create a new application database. Reuse the overlay when testing recovery.

### Source references

- The original Slop Computer example is in `apps/examples/desktop-notes/` at revision `8314bd07`. Read `actor.js` and the template and export declarations in `desktop.js` together.
- The [Notes integration directory](https://github.com/wesen/genode-sculpt/tree/26dd8d6/repos/gems/experiments/workspace/studio/desktop-notes) contains the source builder, original-actor binding, message handler, schema and page controls.
- The [Fleet worker](https://github.com/wesen/genode-sculpt/blob/26dd8d6/repos/gems/experiments/workspace/studio/fleet/worker.js) and [manager](https://github.com/wesen/genode-sculpt/blob/26dd8d6/repos/gems/experiments/workspace/studio/fleet/manager.js) implement message serialization, activation and badge publication.
- The [Atlas shell](https://github.com/wesen/genode-sculpt/blob/26dd8d6/repos/gems/experiments/desktop_shell/ui/main.tsx) displays the unread value. The [Records implementation](https://github.com/wesen/genode-sculpt/blob/26dd8d6/repos/gems/experiments/services/include/database.h) binds the application ID to its database.
- GENODE-048 retains the driver invocation, browser exercise, selected serial lines, captures and implementation diary in its ticket directory.
