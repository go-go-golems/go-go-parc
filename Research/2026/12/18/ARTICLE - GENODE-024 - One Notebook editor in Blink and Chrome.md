---
title: "One Notebook editor in Blink and Chrome"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-024]
---

# One Notebook editor in Blink and Chrome

A local desktop application and a web page can share a document without sharing a JavaScript heap. In Sculpt Lab the two views also share their compiled HTML. They differ in how a command leaves the process. This experiment tests the distinction with an actual concurrent edit, then destroys a view and finally powers down the virtual machine.

The subject is Notebook, a plain-text editor with titled documents, folders, full-text search and explicit saves. The desktop runs under Atlas on Sculpt with the base-hw kernel. The remote page runs in host Chrome under Playwright control. The host and guest share no document file. A single SQLite owner in the guest commits each accepted mutation.

![A document created in Chrome and read in Atlas](_assets/genode-024-remote.png)

## Define the unit of sharing

The workspace build invokes esbuild for the React application and its stylesheet. The script and stylesheet are placed inline because the local Blink installation path accepts a complete document. The packaging script copies the result into the raw package of the HTTP component and the raw package of the local window. A byte comparison verifies that both copies contain the same document.

The tested artifact measured 327,557 bytes. Its SHA-256 was `643105b3df7f366684a285926d9bf022faacb4dc4077b57010a1628a35067e07`. This measurement identifies the input to both renderers. Fonts, viewport size, native input and the browser event loop still differ. A matching document hash gives no guarantee of matching pixels.

```mermaid
flowchart LR
    Bundle[One inline HTML document] --> Local[Guest Blink]
    Bundle --> Server[V8 HTTP service]
    Server --> Browser[Host Chrome]
    Browser -->|POST /api| Server
    Local -->|Report connection| App[Application isolate]
    Server -->|Report connection| App
    App -->|One serialized connection| DB[SQLite component]
    DB --> Disk[Private recall filesystem]
```

The local renderer installs a trusted object called genode. The editor uses genode.request for a serialized command and receives the corresponding result through genode.onstate. Host Chrome receives an ordinary page and uses fetch with a same-origin JSON body. Only the native window has a connection to the application service. The host reaches it through the HTTP role, which checks request framing and calls an allowlisted application method.

An earlier plan used a state ROM for desktop updates. In the implemented version, the existing Report session's response signal carries each result back to its requesting view. A separate state broadcaster would have required another component, a policy for matching replies to writers and a second delivery mechanism. The cost of this simpler choice is regular refresh traffic.

## The document contract

A document contains an integer identifier, an integer revision, a title, a folder and a body. The folder is a text field. It participates in search and appears in the sidebar. There is no directory tree or filesystem path in an editor request. The native service limits encoded title, folder and body sizes. The editor computes UTF-8 sizes after JSON quoting so that a visible character such as a quotation mark can occupy more than one byte of the stored representation.

A search returns the total match count and a page of eight summaries. Each summary identifies the document and its latest revision. The client fetches the body separately when it selects a document. A search for connection returned the document titled Session routes because the term occurs inside the body. The other document remained available in the editor during this query.

![Host browser showing a body-only search match](_assets/genode-024-search.png)

The selector and the editor describe different things. The selector reports what matches the current query. The editor reports which document the user is working on. Keeping those concepts separate allows someone to look for another document without losing a draft.

## Three independent states of a save

The Redux slice records a saved document, a working draft and the latest list. The first is the exact base revision the user saw. The second carries edits. The third can advance when another writer saves. An RTK Query mutation submits a copy of the current draft and updates the saved base only after an accepted response. The UI suppresses input while that save is pending. An unrelated refresh cannot acknowledge a write.

The native Report client supports one outstanding command per connection. A Promise chain orders the editor's requests. A second queue at the application orders requests from both editor sessions before calling the database. These queues solve transport contention. They do not tell the database which revision a human edited. Two sequential saves may still carry the same base revision.

```text
when a summary arrives
    replace the list if it belongs to the current query
    if the editor is clean and the saved revision is older
        request the new document
        check selection and dirty state again before installing it

when saving an existing document
    submit the identifier, saved revision and draft fields
    update only the row with that identifier and revision
    if the update succeeds, install the returned document
    otherwise keep the draft and show the accepted revision
```

The second check after reading the new document is essential. The editor can become dirty while the read is in flight. The rendering code commits incoming state synchronously so that the native paint immediately following an event observes the relevant React update. A periodic native timer gives the local page an opportunity to refresh once a second. Chrome schedules its own refresh. The one-second interval is the requested cadence. Scheduling delays, transport time and outstanding work affect the interval observed at the database.

## Reproducing the race

We used two independent forms of input. The host test controlled Chrome through the labeled title, folder, search and body fields. The guest driver issued PS/2 motion, button and key events through QEMU. The guest test therefore covers the Atlas view, GUI input delivery and Blink's handling of actual editing actions.

| Step | Database | Local editor |
|---|---|---|
| Host creates two notes | Two rows at revision 1 | Summaries appear |
| Atlas opens document 2 and types | Document 2 remains at 1 | Draft based on 1 |
| Chrome saves document 2 | Revision 2 | Draft retained |
| Atlas submits its draft | Revision 2 | Conflict shown |
| User chooses Load saved revision | Revision 2 | Remote contents visible |
| User types again and saves | Revision 3 | Accepted locally |

![The list shows revision 2 while the unsaved draft still has revision 1](_assets/genode-024-conflict.png)

The difference between the revision labels in this frame is intentional. The list knows that the database changed. The editor still holds the older base. Updating the draft's revision number when the list arrived would have allowed the next save to overwrite the remote change without review.

The conflict action replaces the draft with the accepted version at the user's request. It does not merge text. The replay typed the local change again, saved it and opened the page in a fresh Chrome process. The host assertion checked both revision 3 and the presence of the text entered in Atlas.

![Host Chrome reading the guest edit](_assets/genode-024-synced.png)

## Which state survived

Closing the Atlas window triggered Sculpt's view recreation policy. The serial log reported a restart, a new view identifier and an open of document 2 at revision 3. This tests the separation between the lifetime of a renderer and the state held by the server.

We then stopped QEMU and booted a new guest using the same writable qcow2 overlay and unchanged backing image. SQLite reported two rows, delete journaling and a successful integrity check. A newly created native renderer opened document 2 at revision 3. A new Chrome instance confirmed the same edit. This second test removes every in-memory participant in the earlier save.

![Notebook after a cold boot with the retained disk](_assets/genode-024-restored.png)

The test does not establish power-loss durability during an in-progress transaction. It establishes recovery of completed edits after a view restart and a separate cold boot. Unsaved drafts live only in the editor. A deliberate reload, view destruction or application crash can discard them.

## Repeating the experiment

The ticket's 01-stage.sh builds and compares the two ROMs and derives a test image from the prepared notebook image. Use a new overlay for the initial run. The 02-host.mjs script accepts seed, edit and synced phases. The 03-atlas.py script accepts the guest name and a sequence of input actions. Run open, seed the host, choose and draft locally, run edit remotely, then save locally. Capture the conflict before reload, draft and save. The synced phase checks the accepted edit from Chrome. Reuse the same overlay when testing the cold start.

The scripts deliberately retain the calibrated 1920 by 1080 guest layout. The screenshots and serial excerpts are the evidence for the individual transitions. The next question is how many operations the two views generate when nobody is editing. Measuring that traffic requires separating application commands, database execution and inspection queries.

## Source and evidence

- [genode/repos/gems/experiments/workspace/notebook/main.tsx](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/genode/repos/gems/experiments/workspace/notebook/main.tsx) — Client state machine
- [genode/repos/gems/experiments/blink/src/app/blink_window/main.cc](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc) — Native event delivery
- [ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/01-stage.sh](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/01-stage.sh) — Identical ROM staging
- [ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/02-host.mjs](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/02-host.mjs) — Playwright phases
- [ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/03-atlas.py](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/scripts/03-atlas.py) — QEMU input
- [ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/sources/replay.txt](https://github.com/wesen/sculpt-lab/blob/9ba9cb5cbdcdf14a3c9cc855c79bf96cdbcfb6be/ttmp/2026/12/18/GENODE-024--multi-client-notes-on-atlas-and-http/sources/replay.txt) — Measured results
