---
title: "From a Slop actor to a native macOS widget"
aliases:
  - SLOP3-051 report
  - WidgetKit in Slop Desktop
  - An Electron application with a native widget extension
type: project-report
created: 2026-12-17
date: 2026-12-17
project: slop-desktop
repo: /Users/manuel.odendahl/code/go-go-golems/slop-computer
branch: task/slop3-051-widgetkit
tickets: [SLOP3-051]
revisions:
  base: "1a652532"
  plan: "6ebd7104"
  host: "e255b6a2"
  native: "f409aa55"
tags: [project, project-report, slop, electron, macos, widgetkit]
status: active
---

# From a Slop actor to a native macOS widget

When Desktop Notes records an unread note, three different times matter to the person looking at the Mac. The server commits the note. Slop Desktop observes the new unread count. Finally, macOS displays a new widget entry. A test that waits for the first event cannot establish the other two. Even a test that sees a new count in the menu bar has established only the second.

WidgetKit is Apple's framework for publishing a time-stamped view of application data. A widget extension supplies entries for that view. The operating system chooses when to render them. Electron runs the desktop program in a separate process, so a change to a JavaScript variable cannot directly redraw a WidgetKit view.

SLOP3-051 adds a way for an installed Slop app to describe a compact native summary. The app author writes JavaScript. Electron collects the evaluated fields of all approved summaries. A single SwiftUI extension reads those fields and lets the user select one summary for each widget on the desktop or in Notification Center. Placing two widgets for different notebooks does not require building two native applications.

> [!summary]
> - A widget declaration participates in Slop's existing dependency graph. The same state change can update a tray badge and a native summary with different display rules.
> - Electron writes a catalog of display values into an App Group. A click carries a stable ID back to the host, where the current installation determines the destination.
> - The real desktop smoke test exercised the actor, catalog and navigation. The native test compiled the extension and crossed the JSON boundary. System discovery and refresh still require a signed Xcode installation test.

This account follows the implementation through `f409aa55` in `/Users/manuel.odendahl/code/go-go-golems/slop-computer`. The earlier [[PROJECT REPORT - slop v3 - Desktop Apps - A Builder Grammar, an App Process and a Live Layer on Slop Desktop - A Technical Deep Dive]] explains the desktop API on which this work depends.

## 1. What owns the unread count?

A Slop **store** holds an app and its data. Two stores can run the same version of Desktop Notes while containing completely different notes. Each store has an **actor**, server-side JavaScript that implements the operations available to callers. Desktop Notes uses the actor to add notes, mark all notes read and delete them. An **installation** is the owner's local decision to run a particular store's desktop program and grant its declared features.

Read `apps/examples/desktop-notes/actor.js`. The critical function is short enough to inspect as a whole.

```js
function recount() {
  const n = db.collection('notes').where('read', '==', false).get().size;
  desktop.state('unread').set(n);
  return n;
}
```

Suppose a notebook contains four documents. Three have `read: false`. The actor records `{"value":3}` at `desktop/state/values/unread`. The three matching documents may contain private notes. Nothing in this operation requires the widget to read any of their text.

The count is derived data. This distinction matters for correctness. A new action that changes a note's read status must also maintain the count. An accurate widget can faithfully display a stale actor value. If a newly implemented action updates the list but leaves the widget unchanged, the first useful observation is the state document in the store.

The desktop program reads that document through an installation **delegate**, a credential for one store and access level. The extension receives no credential. Its data requirement is the result of a query the actor already implements.

## 2. How one state value acquires two presentations

Slop runs the store's desktop entry in an Electron utility process. Its default export describes a **plan**. A plan is a graph of named objects and the values or dependencies of their properties. A **signal** is a reference to a value whose changes the runtime observes. Creating a signal and reading the current value of that signal are separate operations.

In `apps/examples/desktop-notes/desktop.js` the two relevant declarations reduce to the following code. The tray menu and input handlers are omitted.

```js
const unread = d.state('unread', 0);

d.tray('notes')
  .icon('icons/tray.png')
  .badge(unread.map(n => n > 0 ? n : null));

d.widget('unread')
  .title('Desktop Notes')
  .families('small', 'medium')
  .content(w => {
    w.heading('Unread notes');
    w.metric(unread);
    w.link('Open Notes', '/');
  });
```

Consider the transition from one unread note to zero. For the tray, clearing the badge is useful. For the widget, showing the number zero distinguishes a known empty count from a card with no metric. The tray uses a derived signal. The widget uses the original signal. Applying the tray transformation in the actor would discard a distinction needed by the other consumer.

| Actor value | Tray badge property | Published metric |
| --- | --- | --- |
| 3 | 3 | `"3"` |
| 1 | 1 | `"1"` |
| 0 | `null` | `"0"` |

The zero has a second possible interpretation. The desktop program also declares zero as its initial value. If the initial document query fails or the document does not exist, this example can show zero before it has read a confirmed count. An application that must distinguish unknown from zero needs a separate representation, such as an explicit loading state. Formatting a number differently cannot recover information the producer discarded.

### The callback builds fields once

The callback supplied to `content` executes while building the plan. Inside it, `w.metric(unread)` records a property reference. It does not execute the callback for each screen refresh. For a dashboard with several rows, `w.list(rows)` accepts an array of strings or a signal producing one. Repeating a setter replaces the field. The native view determines layout.

The distinction can be checked without launching Electron. The intermediate representation in `pkg/desktopapi/testdata/desktop-notes.ir.json` contains this property and this edge, shown as separate excerpts.

```json
{ "metric": { "$state": "unread" } }
```

```json
["state:unread", "widget:unread"]
```

The field names and the edge are sufficient to evaluate the change. No Swift closure crosses the process boundary. The plan also needs to run under goja, the JavaScript interpreter embedded in the Go CLI. The Node parity test and `pkg/desktopapi/plan_test.go` compare their results against the same file after stripping evaluator-specific source locations.

A build failure exposed one additional consumer. Tests for the authoring kit import the generated `desktop-testing.mjs`. When the new manifest reached the old kit, the kit rejected the feature as unknown. The Make target now generates the embedded library and authoring kit before running the tests that import them. The dependency is visible in the order of the commands.

## 3. Follow one change across processes

The utility process starts by importing the desktop file, building the plan and reading the store's current revision. It then loads the values used to start the engine. Finally it follows the store's commit history from the revision it read. The order of the two reads prevents a specific lost-update problem.

```text
Time       Store                       Utility process
 t0        revision 27, unread 2        read revision 27
 t1        revision 28, unread 3
 t2                                    query values -> 3
 t3                                    wait after 27 -> sees 28
 t4                                    query values -> 3 again
```

The second observation of three is harmless for a scalar. Reverse the startup reads and the program could query two, then read revision 28, then wait for a change after 28. It would miss the commit that established three. In `desktop/src/appproc/main.ts`, the order appears in `begin`, while `follow` decides when to query the state collection again.

I measured the behavior that makes a repeated scalar inexpensive. The ticket's `scripts/01-scene.mjs` uses the actual engine and a recording tray adapter. With synchronous patches, an initial zero and inputs 3, 3, 0 generated the following observations.

```text
tray:notes { icon: 'i.png', badge: 0 }
tray:notes { icon: 'i.png', badge: 3 }
tray:notes { icon: 'i.png', badge: 0 }
removed
```

There were two updates for three calls to set the base value. This experiment isolates the engine's treatment of equal scalars. It does not measure the frequency of changes to arrays or the timing of WidgetKit updates.

### The scene is where installation identity becomes available

Electron main owns a **scene**, which keeps the current desktop objects of each installation. `Scene.apply` installs a plan. `Scene.patch` changes its properties. An **adapter** turns a root object in the plan into an effect outside the engine. The tray adapter makes a native tray icon. The widget adapter maintains a record in a map.

```text
       actor writes one state document
                      |
       utility process follows the log
                      |
          Engine evaluates dependencies
                /              \
            badge              metric
                \              /
             Electron main scene
              /                \
      tray adapter         widget adapter
          |                      |
     native icon        catalog of all stores
                                 |
                         Swift publication
```

The utility process has authority to speak for one running installation. The host rejects messages from an obsolete process by checking the current process identity before it applies them. The widget adapter obtains the store from the scene environment, checks the approved feature list and selects the display fields. Accepting a store field supplied by the widget declaration would remove the association that the host has already established.

Each call to `create` returns a key even if an input is not yet available. This detail affects future updates. The scene stores a handle only when the adapter returns a value. An early return with no handle would leave an incomplete widget unable to receive its later valid metric.

## 4. What exactly crosses into Swift?

The native extension runs on a schedule chosen by macOS. It must be able to enumerate choices without a running renderer or an open page. The data structure that satisfies both enumeration and lookup is a JSON array of cards. The file is shared through an **App Group**, a directory available to participating signed executables with matching entitlements.

The native test's producer built this 191-byte UTF-8 document, formatted here for reading.

```json
[
  {
    "id": "a13716d42c410d0165b6e481c26403bca23147cd2fec1f5329b903e60098a529",
    "store": "notes",
    "title": "Notes",
    "metric": "3",
    "label": "Open",
    "list": ["café", "東京"],
    "families": ["small", "medium"]
  }
]
```

The test uses a small synthetic declaration to exercise Unicode rows. The shipped Notes app publishes the count and heading without publishing note contents. Observe that the card has a link label and no route. The host stores the route locally beside the card and serializes only the card. It also converts a finite number to a string once, so Swift decodes a single optional string type.

The display limits approximate what a medium card can fit. The host takes up to three rows, and each text field is capped at 128 UTF-16 units, allowing roughly two lines of 64 narrow glyphs as a storage allowance. SwiftUI limits each displayed field to a single line. It avoids leaving a high surrogate at a truncation boundary. This is not grapheme-aware wrapping. Complex emoji and composed text can still be truncated. The small layout gives the metric priority when a list is also present.

### Why a single file needs a single writer

Suppose two stores both publish a summary named `unread`. If independent processes read a file, change their own card and write back their copy, each could erase the other's most recent update. Atomic replacement alone would not prevent that. It prevents a reader from observing a partially written file. It does not arbitrate two competing writers.

Slop keeps the authoritative map in Electron main, keyed by the SHA-256 digest of the store name, a colon and the full plan node ID. The test input is `notes:widget:unread`. A title change keeps the identity. A second store gets a different key. Reinstallation under the same store and node names reuses the identity. That last property is why an old key cannot by itself authorize a click.

```text
create or update -> replace map entry
destroy          -> remove map entry
                         |
                 queue one microtask
                         |
           serialize current display records
                         |
          equal to last successful write?
                    /           \
                  yes            no
                   |              |
                 return      publish bytes
                                  |
                           record success
```

The microtask reads the map when it runs. In the scene test, setting a count to one and then two in a single synchronous turn produces one new catalog with two. Updates delivered in separate turns can produce separate writes. This distinction matters when using rapidly changing metrics.

A failed write is logged without advancing the remembered successful JSON. A subsequent flush can retry. There is no periodic retry loop. During orderly shutdown the catalog clears its map and synchronously flushes the empty state. The closed flag then prevents a previously queued callback from overwriting a later host's data. A crash can leave the last file in place, and macOS can retain an older rendered view even after a successful removal.

## 5. Native publication and native presentation

`desktop/widgets/Addon.c` exposes a single Node-API method called `publish`. It accepts a JavaScript string, asks Node for the UTF-8 byte length, copies the bytes into a buffer and calls the Swift function exported as `slop_publish`. The string's UTF-16 length would be an incorrect allocation size for the Japanese characters in the fixture. The synchronous C call also gives the buffer a precise lifetime. Swift creates its own Data value before the C caller frees the allocation.

`desktop/widgets/Publisher.swift` separates file replacement from its completion action. The substantive part is small.

```swift
func replaceCatalog(_ data: Data, at url: URL, reload: () -> Void) throws {
    try data.write(to: url, options: .atomic)
    reload()
}
```

The ordering has a direct test. The callback reads the destination and checks that the new count is visible. A second write replaces the data with an empty array. A third uses a regular file as the parent directory, forcing an error. The callback count remains two. This verifies the ordering of file operations independently of Apple's scheduler.

In the containing application, the callback invokes `WidgetCenter.shared.reloadTimelines(ofKind: Catalog.kind)`. The kind is `SlopSummary`, shared by every placed instance. [Apple's API](https://developer.apple.com/documentation/widgetkit/widgetcenter/reloadtimelines%28ofkind%3A%29/) addresses the kind as a whole. Asking for a reload says nothing about the moment at which any particular display will change.

### Selecting data independently for each instance

`SlopWidgets.swift` defines the extension's selection, data provider and UI. Their responsibilities follow the lifecycle of a placed widget.

1. **Configuration.** The system calls `Summaries.suggestedEntities` to obtain choices. Names include the store, which disambiguates two installations with identical titles. The selected App Entity supplies an ID to `ChooseSummary`.
2. **Resolution.** The system can ask for saved identifiers later. `entities(for:)` searches the current catalog. It never substitutes the first item when a requested record disappears.
3. **Timeline.** The provider reads the selected ID again and obtains the current card. An entry records the data for one rendering. A generic preview uses synthetic values. The real timeline contains a single entry and relies on publication-triggered reloads.
4. **Presentation.** SwiftUI chooses the layout from the widget family. A missing card produces configuration instructions. A card restricted to the other family displays size guidance. The view marks personal content as privacy sensitive and associates the card with a URL.

Configuration controls which summary to display. Reading an entry determines what it says now. A configured entity containing the count captured on the day of installation would become stale even if every reload request worked.

## 6. A click is a request to navigate

The URL has the form `slop-widget://open/<64 lowercase hexadecimal digits>`. Another program can send the same URL. Treat the digest as a public identifier. The handler accepts exactly that form and rejects suffixes, queries and arbitrary destinations. It resolves the key against the current map, rechecks approval and asks the existing host to open the installed page.

For the sample store, the host constructs a URL of the form `http://apps.localhost:<current-port>/desktop/notes#/`. The port comes from the running installation. Saving a complete URL in a card would let a port change break existing widgets. The fragment comes from the approved plan. It cannot be selected through a query supplied by the caller.

Cold startup has another ordering constraint. macOS may deliver the URL before Electron is ready. The main process registers the event early and keeps the most recent pending key for Slop's single application window. It waits for both initial sign-in navigation and installation startup. Waiting only for sign-in would leave the map empty. Waiting only for the map could allow initial navigation to replace the requested page.

The desktop file itself remains trusted local code. It runs in Node with the owner's permissions. The widget feature introduces explicit publication consent, a restricted display schema and a limited navigation operation. These properties do not turn an arbitrary desktop file into sandboxed JavaScript.

## 7. What the build proves

Slop's ordinary package remains available through `make desktop`. The new `make desktop-widgets` target adds the Apple-specific build. The distinction is material because the standalone command-line SDK can link a Swift program but lacks the Xcode step that extracts configurable intent metadata.

```text
Slop Desktop.app/Contents/
  Info.plist                        group and URL scheme
  Resources/
    bin/slop                        Go server
    SlopWidgets.node                C and Swift in Electron
  PlugIns/
    SlopWidgets.appex/Contents/
      MacOS/SlopWidgets             system extension
      Resources/Metadata.appintents system configuration
```

The extension and host use separate entitlement files. Both name the same team-prefixed Mac App Group. The extension enables the App Sandbox. The Electron host retains its existing runtime permissions. The build signs the extension before packaging the containing application and checks the resulting signatures. The two relevant Apple references are [App Group access on macOS](https://developer.apple.com/documentation/xcode/accessing-app-group-containers) and [configurable widgets](https://developer.apple.com/documentation/widgetkit/making-a-configurable-widget).

### Evidence from the implementation

| Check | Observation | Boundary still outside the check |
| --- | --- | --- |
| `make desktop-api` | 32 tests passed, including plan and kit tests. | Electron and Swift execution. |
| Go parity and desktop host checks | The embedded evaluator agreed with the example fixture. | Native UI rendering. |
| `make desktop-test` and `make desktop-smoke` | The actual actor changed the card, a synthetic URL opened Notes, restart preserved the ID and uninstall emptied the catalog. | The smoke test substitutes a recording sink for the production App Group. |
| `make desktop-widget-test` | Swift decoded the scene, verified replacement ordering and linked the widget. Node loaded a universal arm64 and x86_64 addon. | An entitled application calling WidgetCenter. |
| Unsigned packaging probe | Electron-builder copied the addon and an extension fixture to their expected locations and registered the scheme in the plist. | Metadata extraction, valid signatures, gallery discovery and installation. |

The development Mac provided Swift 6.1.2 and SDK 15.5 with Command Line Tools. Full Xcode and the App Intents metadata processor were unavailable. The outstanding test is to build with the signing team, install the result, choose two different stores in the system gallery, and verify the display and click behavior across shutdown, restart and removal. The report makes no timing claim about refreshes. [WidgetKit's update policy](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date/) is a separate constraint from the speed of the desktop engine.

## 8. Locating the first incorrect observation

A useful diagnostic procedure follows from the separation of responsibilities. Suppose the widget still shows three after **Mark all read**. Inspect the state document. If it still says three, investigate the actor. If it says zero, inspect the scene's metric. A correct tray and incorrect widget metric narrow the investigation to the two plan bindings. If the metric is correct, check the serialized card and then the entry for the selected ID. Only after these agree does presentation timing become the most plausible next question.

The same procedure explains the limits of this design. It suits an unread count, a short task list or the latest result of a completed operation. Continuous interaction belongs in a page. The widget can take the person directly to that page without granting it a new route for privileged actions.

The implementation guide, experiment and investigation log are in `ttmp/2026/12/17/SLOP3-051--native-macos-widgets-for-slop-desktop`. The author-facing contract lives in `pkg/doc/topics/32-capability-desktop.md`, and the release checklist is in `desktop/README.md`.
