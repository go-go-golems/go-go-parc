---
title: "Restoring the Atlas desktop across a cold boot on Sculpt"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt, blink]
tickets: [GENODE-036]
---

# Restoring the Atlas desktop across a cold boot on Sculpt

On the first boot of the desktop, Atlas used window number 7 for an application called Dev counter. The user dragged it from the right side of the display to the left. On the second boot, Atlas assigned number 7 to Files.

That change gives us a useful test of a desktop session. Saving a table of window numbers and positions would have moved the wrong application. Saving a list of window titles would also have been unreliable. The counter's package title was `counter`, the dock displayed `Dev counter`, and the manager knew it as `dev_counter`. The identifier that survived the reboot was the package ID.

In GENODE-036 we taught Atlas to show installed applications, launch a stopped service, review pending packages and save the desktop arrangement. We then shut down the virtual machine and booted a new one with the same writable disk. Nine JavaScript workers reached the ready state. The host supplied no install or start requests on that boot. Tasks had a running service and a working renderer but remained minimized. The desktop came back with the Slate appearance. The frontmost window changed.

The last observation is as important as the first. The saved record contains application membership, placement and visibility. It does not restore the order in which windows overlap. To understand why, we need to separate the state of an installed package, the lifetime of its processes and the lifetime of a window association.

## What the launcher knows

Atlas is the desktop shell in this experimental Sculpt system. Its user interface is an HTML document rendered by Blink in the guest. The application menu, dock, window headers and search controls are React components. Fleet is a separate program that manages installed JavaScript packages. The launcher combines the information each program can observe.

![The Atlas Library shows seven installed applications, five registered windows and one pending review](_assets/genode-036-library.png)

*Figure 1. The first guest session before Monitor was installed. The Library contains seven entries and the window strip reports five windows. The Review tab has one candidate.*

The arithmetic in Figure 1 explains the need for two data sources. Four of the seven installed packages had a graphical view. These were Tasks, Notebook, Files and Developer console. Indexer, Pulse and Web were headless services. Sketch was an existing graphical application outside the Fleet catalog. The dock therefore contained four Fleet views and Sketch. The Library could not have been constructed by enumerating the dock.

The earlier GENODE-035 desktop already persisted a package catalog. Its [recovery script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-035--a-working-javascript-desktop-on-sculpt/scripts/05-replay.py) started applications again from the host. This experiment adds a record of which services were running and gives the guest manager responsibility for bringing them back. The system under test is a single local developer's desktop on one 1920 × 1080 display. A graphical Fleet application has one window. A headless service has none.

### Four identifiers with different lifetimes

A package has a permanent ID within this installation and a release number identifying the installed code. On each start, the manager assigns a worker generation called an epoch. Genode init can then run a service process and, for graphical packages, a separate view process. When the view appears, the window manager supplies a handle that the shell can use to refer to it.

| Identifier | Example | Question it answers |
| --- | --- | --- |
| Package ID | `tasks` | Which application should be opened or restored? |
| Release | 1 | Which installed code is in use? |
| Worker epoch | 11 | Which execution of that package sent this message? |
| Window handle | 9 | Which current client view should receive geometry and focus? |

These values all described Tasks just before the save. After the cold boot, Tasks was still release 1 and had epoch 6. The existence of an application cannot be inferred from the continued validity of its previous window handle. Even the worker epoch counter starts over when the manager restarts.

For a practical example, consider search. The [launcher](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/desktop_shell/ui/main.tsx) compares a lowercased query with the combination of the package title and its permanent ID. Search can therefore find a package before any window exists. Once the user makes a selection, the code performs a separate lookup in the current window stack.

```text
select(package)
    find a registered window labelled "fleet/" + package.id
    if found
        clear its hidden flag
        move it to the front of the current stack
        close the launcher
    otherwise, if the package is stopped
        request a start from the manager
```

A ready headless service yields no window to activate. Its Library row still offers lifecycle controls and details about its permissions. A minimized application retains its registry entry, so selecting it activates a local window without issuing a start request. A stopped package remains searchable, and selecting it sends a command to Fleet.

![Search finds Monitor in the installed catalog before its worker has started](_assets/genode-036-search.png)

*Figure 2. After installation the catalog has eight entries. The query narrows the result to Monitor. Its status is stopped and the dock still contains five windows. Launching the application is a separate operation.*

## From an HTML action to a Genode component

A React click handler cannot construct a Genode process by itself. In this system the shell can ask the manager to make a lifecycle change. The manager checks the package and its dependencies, then generates a new configuration for a nested instance of Genode init. Init creates the components and establishes the permitted connections between them.

```text
Atlas document                               Fleet manager
  React event                               catalog and running map
       │                                           ▲       │
       │ genode.request(JSON)                      │       │ configuration
       ▼                                           │       ▼
Native desktop_shell ── Report "shell -> desktop" ─┘   nested init
       ▲                                                   │
       │ window registry                           ┌───────┴────────┐
       │                                           ▼                ▼
Genode window manager ◄────── Gui ──────── blink_window       js_service
       ▲                                           │                ▲
       │ focus and geometry                        └──── Report ────┘
Native desktop_shell
```

Two operations in the diagram have different completion conditions. A desktop command produces a new catalog snapshot. The window registry changes when a graphical component has established its GUI resources. A caller can receive a reply to the start command before the new window exists. Atlas waits for the registry before including the client in a scene.

The [native shell](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/desktop_shell/src/app/desktop_shell/main.cc) supplies callbacks to the embedded Blink document. The request callback recognizes a JSON object by its opening brace and forwards it through a Report client labeled `desktop`. Existing resize and inspection requests follow the shell's existing structured command path. The [Atlas routing configuration](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/sculpt/option/atlas_wm) directs the desktop session to the manager. The serial log records the resulting session label as `shell -> desktop`.

This label is part of the authorization decision. The [manager's request handler](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) obtains the source attached to the Report session. It accepts desktop operations on that route and handles application control requests on their own labelled routes. A string in the JSON body does not establish the identity of the sender. The desktop is trusted local code with management privileges. The experiment has no mechanism for assigning different desktop privileges to different human users.

A Report session has one outstanding request in this path. The document sets a `waiting` flag before calling `genode.request`. A `fleet` event delivered by the native host clears it and dispatches the returned catalog to Redux. The shell ignores attempts to issue another desktop request while one is outstanding. This simple rule avoids overlapping replies. It also means that rapid repeated clicks need not generate an equal number of operations. There is no durable queue of desktop clicks.

### Reviewing a package before installation

A staged package exists in the manager's pending set. It need not be present in the installed catalog. The Review panel exposes the candidate's identity and the resources it requests. The manager retains the actual package. When a reviewer chooses Install, the manager looks up the pending candidate by ID and verifies its version before applying it. A new installation creates a catalog entry. The new application remains stopped until a launch request or a dependency requires it.

![Review shows a pending Monitor package with distinct service and renderer quotas](_assets/genode-036-permissions.png)

*Figure 3. A later run with the expanded review panel. The worker asks for 64 MiB and 1,024 capabilities. Its graphical companion has a separate 704 MiB and 2,048 capability budget. This screenshot documents the later review UI. The two-boot experiment used the earlier build.*

The quantities in this panel are resource assignments in a configuration. They cannot be read as measurements of the live JavaScript heap. The distinction is particularly useful when planning a session with several independent Blink processes. The [policy function](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js) sums the worker allocations and adds a view allocation for each graphical package before asking init to change the running set.

For the final workload, nine workers at 64 MiB and six views at 704 MiB required a configured 4,800 MiB. The corresponding capability count was 9 × 1,024 + 6 × 2,048 = 21,504. Fleet's parent had 5,120 MiB and 22,528 capabilities. The policy reserves one worker budget for init. That leaves 256 MiB of assignable RAM and **zero additional assignable capabilities** under this policy. A tenth worker at the minimum quotas would fail the capacity check even though the RAM calculation alone would allow it. This is an arithmetic consequence of the configured admission rule. We did not try to launch a tenth worker in the guest.

## How Atlas obtains a window rectangle

The registry contains a current serial number and a list of windows. Each entry gives a handle, application label, width and height. The shell's native code receives this information from a ROM session called `window_list` and supplies a `windows` event to Blink. The Redux reducer removes handles that are no longer present, updates dimensions for retained handles and creates an entry for each new handle.

When there is no saved placement, Atlas assigns the first vacant Fleet slot. On the test screen the client width is 800 pixels. The two columns have a gap of 24 pixels between their facing edges. The left coordinate of the first column is 1920 / 2 − 12 − 800 = 148. The second begins at 1920 / 2 + 12 = 972. The first row has a title origin at (1080 − 768 − 34) / 2 = 139. Subsequent rows advance by one 34-pixel header.

These numbers describe the default arrangement. A user can drag a title bar, and the shell records its new origin without writing to storage during the drag. A saved placement supersedes the default. The reducer bounds the coordinates so that the title remains accessible, leaving at least 140 horizontal pixels available and limiting its vertical coordinate to the area between the 42-pixel dock and the last possible header position.

### The difference between a requested layer and a client view

After each relevant change, Atlas renders the React tree and measures elements carrying a `data-layer` attribute. DOM order determines the order of the resulting rectangles. Layer zero describes a piece of shell content. A positive layer ID identifies an application view. The application pixels remain in the client's GUI buffer. The shell can change a window's position without obtaining a copy of its contents.

The native `Desktop::present` method checks the scene serial against the current registry. It checks dimensions, rejects repeated client handles and verifies that the requested focus target appears in the scene. For a client layer it associates the corresponding view, clips its geometry to the display and sends geometry, offset and ordering commands. A hidden application has no client layer in the current scene. The native shell can drop a previous view association while the program continues to run.

The difference between the two coordinate systems is observable. The launcher saves the upper-left corner of the title bar. The client rectangle begins 34 pixels lower. We used this offset in the host test to check the scene itself, including the new client handle, independently of what a screenshot seemed to show.

## What Save workspace records

The manager knows which workers are running, including services without windows. The shell knows where its windows are and which have been minimized. Neither has all the information required to restore a session. The save operation combines their observations.

The following example is the request captured by the [Playwright test](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/07-launcher.mjs). The test intentionally moved Tasks and minimized Notebook. In the guest experiment described below we moved Dev counter and minimized Tasks.

```json
{
  "op": "desktop",
  "action": "save",
  "theme": "slate",
  "restore": true,
  "layout": [
    {"id":"notebook","x":972,"y":139,"hidden":true},
    {"id":"tasks","x":233,"y":180,"hidden":false}
  ]
}
```

The manager accepts the two implemented appearances, Sage and Slate. It retains finite coordinates for installed graphical packages. It then adds `apps`, the current list of IDs in the manager's running map. Sketch has no Fleet slot, so Atlas excludes it from the saved layout. Headless packages have no rectangles, but they are included in `apps` whenever running.

The manager sends the complete value through the existing Records connection. The [database service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/database.h) maps the manager's session to the `_studio` owner and stores its SQLite data in `app-_studio.db`. A table named `fleet` holds installed packages. A second table named `desktop` has one row for settings. The relevant SQL is short.

```sql
CREATE TABLE IF NOT EXISTS desktop(
    id INTEGER PRIMARY KEY,
    settings TEXT NOT NULL
)
```

```sql
INSERT OR REPLACE INTO desktop VALUES(1, ?1) RETURNING 1
```

The manager awaits the database reply before replacing its in-memory settings and recording `Atlas session saved`. This matters for the experiment. A selected checkbox establishes a preference in an open panel. An acknowledgement from the manager establishes that the database operation returned. Observing the same settings after restarting the machine gives a separate check of persistence.

An alternative would be to persist coordinates after each drag event. That would insert storage operations into an interactive path and would still require deciding when to capture the set of running services. Here the explicit save command defines the moment at which membership and placement are recorded. An unsaved rearrangement remains local.

![The Settings panel confirms the Slate theme, launch at boot and nine saved applications](_assets/genode-036-saved.png)

*Figure 4. The saved guest session. The status text lists Indexer, Notebook, Pulse, Web, Files, Console, Monitor, Dev counter and Tasks. The hollow Tasks indicator at the top records a minimized window. Notebook is in front on the left. The Console displays the project editor on the right.*

## Two independent orders of arrival

The desktop starts receiving information from two producers. Fleet sends snapshots of the catalog and preferences. The window manager reports client registrations. The catalog can arrive while the registry is still empty, or the registry can contain windows before the settings have been read. Applying a saved layout only in one of these handlers would leave the other sequence dependent on startup timing.

The reducers implement a small rule that covers both cases.

```text
on a catalog snapshot
    if this is the first catalog
        place each existing window using its package ID
    remember the snapshot

on a registry snapshot
    keep current placement for every surviving handle
    for each newly registered handle
        construct the default position
        apply any saved placement with the same package ID
```

The condition on the first catalog prevents an ordinary refresh of the Library or Activity panel from undoing an unsaved drag. A new handle, however, receives the saved placement on registration. This is the point where the permanent and transient identities are joined.

The [host fixture results](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/sources/launcher.txt) record two independent executions in headless Chrome. The fixture loads the compiled Fleet document and supplies the `genode` callbacks. It uses actual pointer movement, keyboard input, React controls and the document's emitted scene. Candidate and catalog responses come from the fixture. No simulated desktop results are used as evidence that SQLite or Genode restored the session.

| Test input | Observed result |
| --- | --- |
| Title `Agenda`, ID `tasks` | Both search terms found the same package. Backspace recovered a query with no matches. |
| Headless Pulse | No new dock item or start command followed Enter on the ready service. |
| Stopped Notebook | Enter issued one start. A dock button appeared only after a registry event. |
| Pending Web candidate | Review displayed its network permission and `pulse.next` import. Install issued an apply request. |
| Drag, save, drag again, refresh | The second drag survived the catalog refresh. |
| Registry first on a fresh page | Tasks handle 32 reappeared at client position (233, 214). Notebook stayed hidden. |
| Catalog first on a fresh page | The same client geometry and hidden state were produced. |

Tasks originally had handle 17. Notebook changed from 18 to 31. In both cases the new registry also reversed their order. The resulting Tasks layer was 800 × 768 at (233, 214), exactly the saved title origin (233, 180) plus the header offset. Selecting Notebook from the dock moved focus to handle 31. This test distinguishes restoration by application ID from restoration by the old handle or list position.

## The cold boot

The guest used the x86-64 base-hw kernel, QEMU with KVM, two virtual CPUs and 12 GiB of RAM. The integration reused the previously source-built V8 and Blink artifacts. The native service, shell and window programs were built for this experiment. The first run used the `run1` development image and a writable qcow2 overlay. Both boots used that same overlay.

The first boot reported `Fleet ready packages=0`. The operator installed the initial packages, staged Monitor and launched Web with its prerequisites. Monitor was installed from Atlas and started by search. A local project created in Developer console supplied a ninth worker, `dev_counter`. Its window was originally on the right. A drag moved it to the left. The first serial trace records `DESK JS drop 7` after the registry identified handle 7 as the counter.

Tasks supplied a second identity test before shutdown. It went through two exits and a later start. The Activity tab preserved the sequence of manager events for this boot. Routine RPC timing entries are excluded from this view. It is a bounded in-memory history, so the diagnostic record for the experiment also includes serial output.

![The Activity panel shows Tasks retiring and starting with new worker epochs](_assets/genode-036-activity.png)

*Figure 5. Read the Tasks entries upward. The first exit retired epoch 4, the restart reached epoch 10, and another exit stopped that execution. A later launch assigned epoch 11. The subsequent save included this last execution's package ID.*

The operator minimized Tasks, selected Slate, enabled launch at boot and saved the workspace. The manager acknowledged the save. After shutdown we started a new QEMU process on the same disk. The [recovery phase](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/05-exercise.py) polls the manager's application list until all expected workers are ready. It contains no installation or start operations.

### Which programs can start immediately?

At initialization Fleet reads the installed packages and the settings row. For each saved ID that still resolves to a package, the manager asks its launch planner to visit the package's imports. A provider must declare the imported method. The planner checks the proposed set against the available resources. During launch, a provider that is still starting must report readiness before its consumer can continue.

Restoring unrelated packages can proceed concurrently. The manager schedules these launches without awaiting all of them before it announces the catalog count. Consequently `Fleet ready packages=9` means that nine packages have been loaded. We need the individual readiness reports before concluding that all nine workers have started.

On this boot the initial group included Indexer, Pulse, Console, Monitor, Dev counter and Tasks. Notebook needed Indexer. Web needed Notebook, Pulse and Tasks. Files needed Notebook's `openfile` method. The separate readiness messages and final operator list in the [guest transcript](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/sources/guest.txt) show the resulting executions.

| Package | Release after boot | Epoch before save | Epoch after boot | Last mounted handle before save | Mounted handle after boot |
| --- | ---: | ---: | ---: | ---: | ---: |
| Indexer | 1 | 1 | 1 | — | — |
| Notebook | 3 | 2 | 7 | 2 | 6 |
| Pulse | 1 | 3 | 2 | — | — |
| Web | 1 | 5 | 8 | — | — |
| Files | 2 | 6 | 9 | 4 | 7 |
| Console | 2 | 7 | 3 | 5 | 4 |
| Monitor | 1 | 8 | 4 | 6 | 2 |
| Dev counter | 2 | 9 | 5 | 7 | 3 |
| Tasks | 1 | 11 | 6 | 9 | Minimized |

For Tasks, the second serial log records `Studio view tasks instance=6 version=1 generation=0`. The shell has no corresponding visible mount in this interval. That distinction is expected. A minimized graphical application can have a renderer without requiring an associated view in the visible scene. Assigning a handle by guessing the missing number in the mount sequence would conflate registration with presentation.

![The recovered desktop shows Slate, minimized Tasks, Files in front and the Developer console](_assets/genode-036-recovered.png)

*Figure 6. After the reboot the dock includes all six graphical Fleet applications and Sketch. Tasks remains minimized. Files is now in front on the left. The Console has reopened on its service list. Atlas retained the appearance and the window arrangement without preserving the active editor panel.*

The counter returned on the left with a different handle. Notebook and Files were both present there, but Files now covered most of Notebook. The saved layout array contains the coordinates and hidden flags for each window. During restoration the reducer looks up each entry by ID. It never reorders the stack by the position of the entry in that array. Registration and subsequent activation therefore determine which of two overlapping windows appears in front. A future implementation that promises identical stacking must restore order explicitly after the relevant windows arrive.

## Reproducing the checks

The [image build](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/03-build.sh) compiles the application host and stages the desktop document. The relevant build argument for the shell is `Fleet`. In [build.mjs](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/build.mjs) that mode enables the desktop commands as well as the Studio features. The host fixture consumes the resulting HTML directly. With the prepared dependencies installed, run these commands from the Genode source root. Set `TICKETS` to the lab's absolute `ttmp/2026/12/18` directory.

```sh
scripts=$(echo "$TICKETS"/GENODE-036--*/scripts)
(
  cd repos/gems/experiments/desktop_shell/ui
  pnpm run check
  node ../../workspace/build.mjs Fleet
)
node "$scripts/07-launcher.mjs"
```

The first host check and the two-boot guest experiment used the earlier shell. The [recorded fixture output](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/sources/launcher.txt) comes from the later build with the expanded review panel. Both runs emitted the same restored client coordinates. The integration changes are in Genode revisions `0536a04` for routing and Fleet management, `d1faf0a` for the launcher and `c78bd53` for the subsequent review and lifecycle checks.

The guest test depends on the initial catalog, available display area and sequence of UI actions. The [boot helper](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/02-boot.sh) accepts a guest name, an overlay name and an image stem. The first phase of the [operator script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/05-exercise.py) prepares the starting applications. The [guest editor exercise](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-038--an-in-guest-javascript-development-workstation/scripts/01-editor.py) performs the review, starts Monitor and creates the counter. The [save procedure](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/08-save.sh) collects the prerequisites and input operations for the saved session. Keep the disk overlay and the first serial log when shutting down. On the next boot use the recovery phase alone.

```sh
python3 -B "$scripts/05-exercise.py" desk36 recover
```

A [second recovery check](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/sources/second-boot.txt) also found nine workers and six view processes in init. The Tasks pair had init child IDs 9 and 10. These numbers identify components, independently of the shell's window handles. The file test exported the 180-byte field journal and the HTTP route again returned three samples. Those checks establish that two recovered services performed useful work after reaching the ready state.

The two tests establish different parts of the result. Playwright lets us choose the order of two asynchronous reports and compare exact emitted coordinates. The guest experiment establishes that the manager can persist the choice, run the selected processes and associate newly created views after the old processes have ceased to exist. Together they explain why a durable package ID is sufficient to recover a minimized application and why additional state would be needed to recover exactly which window was in front.
