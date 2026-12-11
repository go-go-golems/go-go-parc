---
title: "PROJECT REPORT - slop v3 - Desktop Apps - A Builder Grammar, an App Process and a Live Layer on Slop Desktop - A Technical Deep Dive"
aliases:
  - SLOP-015
  - Desktop JS API
  - slop desktop apps
  - capabilities.desktop
status: active
type: article
created: 2026-12-11
repo: /Users/manuel.odendahl/code/go-go-golems/slop-computer
branch: task/SLOP-014-desktop-app
ticket: /Users/manuel.odendahl/code/go-go-golems/slop-computer/ttmp/2026/12/11/SLOP-015--desktop-js-api-a-fluent-composable-grammar-for-os-level-features-in-slop-apps
tags:
  - article
  - project-report
  - slop
  - desktop
  - electron
  - api-design
---

# slop v3: desktop apps on Slop Desktop

Slop Desktop is the Electron application that runs a slop server on a person's own computer (SLOP-014, reported in [[PROJECT REPORT - slop v3 - Slop Desktop - Packaging a Host-Routed Server as a Desktop App - What localhost Names Resolve To - A Technical Deep Dive]]). Once it existed, a second question followed: an app running on that server can show pages, but it cannot put anything on the desktop itself. A notes app cannot show its unread count in the menu bar, open a small window on a global keyboard shortcut, accept text dropped on its icon, or open a `.md` file that the person double-clicks. SLOP-015 answers that question with a new app capability, `desktop`, and everything needed to run it.

The answer has three parts. The first is a JavaScript API: an app ships a **desktop file** (`desktop.js`) whose default export receives a builder `d` and parameters `p`, and describes tray icons, menus, windows, shortcuts, drop targets and file types as a small closed grammar of components. The second is a runtime in Slop Desktop: each installed app gets its own process that evaluates that file into a plan, keeps the plan's values current as the store changes, and runs the file's event handlers; the main process turns the plan into native objects. The third is a live layer: the app's pages, and agents acting through them, can change those objects at run time, with every change owned by someone and undone when its owner goes away.

This report explains the design and the implementation as built on branch `task/SLOP-014-desktop-app` (seven phases, six commits, about 8,600 added lines outside the ticket folder and generated bundles, and a seventh commit with a second example app and fixes). Two example apps run through it: Desktop Notes and Focus, a timer in the menu bar. The figures show both in the real Slop Desktop. Chapter 1 summarizes the platform the work builds on. Chapter 2 states the constraints, chapter 3 the grammar, chapter 4 the three evaluators of the same library, chapter 5 signals and store state, chapter 6 installations and the app process, chapter 7 the scene and the native adapters, chapter 8 pages and the live layer, chapter 9 files, chapter 10 agent tools, chapter 11 testing, chapter 12 the bugs and deviations, and chapter 13 the rules that generalize.

> [!summary]
> - An app declares `capabilities.desktop {entry, include, features, level}` and ships a desktop file. Its default export builds a **plan**: a graph of nodes from a closed set of kinds (tray, item, menu, menubar, window, shortcut, drop, files, dock, timer) whose properties are literals, **signals** or lambdas, serialized as an IR with a signals table and dependency edges.
> - The same builder library runs in three places: Node (Slop Desktop's app process), goja (`slop desktop plan` in the CLI, no Node needed) and a simulator (`slop desktop kit`, for authors' tests). A golden IR checked from both Node and Go keeps the first two equal.
> - Each installation is a store, a delegate restricted to that store and level, a mount on the live host, and a utility process running the desktop file. The main process keeps a **scene** (plan values plus override stacks per owner) and Electron adapters render it.
> - A page reaches the desktop through slop's shell and a preload that exists only at the top of the live origin. Its changes belong to its view or to a lease and disappear when the page closes; an agent's changes belong to `agent:<name>` and remain until undone.

---

## 1. The platform this builds on

slop hosts apps on **stores**. A store is a durable container (documents, files, SQL tables, a commit log); an **app** is a store whose tree contains `app.json`, and other stores run it. An app has pages, which run in the browser, and optionally an **actor** (`actor.js`), which runs on the server one turn at a time. Every server operation is a **verb** (`docs.get`, `actor.call`, `mount.set`), and one verb table serves the HTTP API, the back office and the CLI.

Four existing mechanisms carry most of the weight in this design.

| Mechanism | What it is | What SLOP-015 uses it for |
|---|---|---|
| Capabilities | Names in `app.json` `capabilities` (`db`, `user`, `agent`, …), parsed by `rt.ParseManifest`; a view of a page is granted a subset by `grantedCaps` | the new `desktop` capability and its options |
| Policy cells | Per app and audience switches for costly or sensitive capabilities (`slop policy set <app> <cap> @member on`) | a `desktop` cell, off by default |
| Delegates | Credentials restricted to stores, a level and an expiry (`slop delegate new --store s --level interact --days 30`) | the credential each installed app uses |
| `log.wait` | A long poll that returns a store's commits after a revision | following the store state the actor writes |

Pages run in sandboxed iframes on per-store origins (`s<label>.sbx.localhost:<port>`); around each sits slop's **shell**, served at the top of the live host (`apps.localhost:<port>`). A page that needs something from the person (saving a download, confirming an action) posts a message to the shell, which shows the dialog. SLOP-014's Slop Desktop window loads these pages with no preload script, so no page can reach Electron.

SLOP-014 also introduced **desktop mode**: the server knows it runs for Slop Desktop, its owner is the only admin, and Slop Desktop signs the owner in with a launch secret. The desktop capability is only ever granted in desktop mode.

---

## 2. Constraints

The design had to satisfy three sets of constraints at once: those of the operating systems, those of slop's security model, and those of keeping app code testable without a desktop.

### 2.1 What the operating systems allow

| Constraint | Consequence for the API |
|---|---|
| A process has one application menu (macOS) | an app's menu bar is shown only while one of its windows has focus |
| A process has one dock icon with one badge | the dock badge is the sum of every installed app's badges |
| File types are declared in the bundle's `Info.plist` at build time | `d.files.associate({ext})` only routes types from a fixed list |
| Global shortcuts can be held by other programs | registration can fail at run time; a `conflict` event and a `fallback` accelerator exist |
| Tray icons accept drops on macOS only | a drop target on a tray is skipped elsewhere, with a warning in the plan |
| Some accelerators belong to the system | Cmd+Q, Cmd+Tab, Cmd+Space, Alt+Tab, Ctrl+Alt+Delete are refused at build time |

### 2.2 What slop's security model requires

Pages are untrusted with respect to the desktop: they are app code, possibly another person's app, rendered on origins that the shell isolates. Three requirements followed. No page code may run where Electron's IPC is reachable. A page's request must be scoped to the store it shows, with no way to name another. And whatever a page changes must not outlive the page unless something explicit keeps it.

The desktop file is a different case. It runs on the owner's computer as a program, by the owner's decision to install it. The design does not sandbox it (the request that started SLOP-015 allowed unsandboxed JavaScript), but it limits what it can do *to slop*: its credential is a delegate for one store at one level. The install dialog states both facts.

### 2.3 What authors need

An author writes the desktop file without a desktop at hand, often on a server that is not Slop Desktop, and needs errors that point at the line that caused them. Two requirements followed: the file must be evaluable outside Electron (in the CLI, and in a test runner with fakes), and misuse must be detected when it happens, not later as a silently wrong menu.

---

## 3. The grammar

### 3.1 A complete small example

```js
// desktop.js
export default (d, p) => {
  const unread = d.state('unread', 0);
  const opacity = p.slider('quickOpacity', { label: 'Quick note opacity', min: 0.3, max: 1, step: 0.05, default: 0.95 });
  const key = p.shortcut('quickKey', { label: 'Quick note', default: 'CmdOrCtrl+Shift+Y' });

  d.tray('notes')
    .icon('icons/tray.png')
    .tooltip(unread.map((n) => (n ? `Notes: ${n} unread` : 'Notes')))
    .badge(unread.map((n) => (n > 0 ? n : null)))
    .menu((m) => m
      .item('Open Notes').on('click', (ev, rt) => rt.open('/'))
      .item('Mark all read').id('markRead')
        .enabled(unread.map((n) => n > 0))
        .on('click', (ev, rt) => rt.actor.call('markAllRead', {})));

  d.window('quick').page('/quick').size(420, 180).alwaysOnTop().opacity(opacity).hideOn('blur');
  d.shortcut(key).global().on('press', (ev, rt) => rt.window('quick').toggle());
};
```

This file is the core of the example app `apps/examples/desktop-notes`. Its page (shown below in the Slop window) and its desktop objects act on the same store: the page writes notes through the actor, the actor writes the unread count into store state, and the tray's badge, tooltip and the enabled state of "Mark all read" follow it. The pill at the top right of the page appears only when the page gets `claude.use('desktop')` (chapter 8).

![Desktop Notes in the Slop window: the page of an installed store, on the desktop](_assets/slop-desktop-apps-notes.png)

The global shortcut opens the quick-note window: the same page at the route `#/quick`, in a 420×180 window that stays on top, hides when it loses focus, and whose opacity is the `quickOpacity` slider.

![The quick-note window opened by the global shortcut](_assets/slop-desktop-apps-quick.png)

The vocabulary is a closed set of **kinds**. Each kind has a fixed set of properties with types, a fixed set of events, and belongs to a **feature** that the manifest must declare:

| Kind | Made by | Events | Feature |
|---|---|---|---|
| tray | `d.tray(id)` | click | tray |
| item, menu, separator | `m.item`, `m.submenu`, `m.separator`, `m.radio`, `m.dynamic` | click (item) | (the parent's) |
| menubar | `d.menuBar(mb => mb.menu(label, fn))` | | menu |
| window | `d.window(id)` | open, closed, focus, blur, message | windows |
| shortcut | `d.shortcut(accel or p.shortcut)` | press, conflict | shortcuts |
| drop | `d.drop(id)` | drop, reject | drop |
| files | `d.files.associate({ext, role})` | open | files |
| dock | `d.dock()` | | dock |
| timer | `d.every(interval)` | tick | timers |
| state, local, param.* | `d.state`, `d.local`, `p.slider`, … | | |

A closed set is a deliberate choice. Each kind maps to native objects that Slop Desktop must render on three platforms; an open set would push that burden onto every app. Extension happens at a different level: **fragments** add methods to existing kinds (chapter 3.4).

### 3.2 Values: literals, signals, lambdas

Every property accepts one of three things, and the builder decides which it got:

- A **literal** is type-checked at once against the property's type (`opacity` is a number from 0.1 to 1; `size` is two positive integers; an accelerator is normalized and checked against the reserved list). A wrong value throws `invalid_value` at that line.
- A **signal** is recorded as a reference (`{"$sig": "sig:2"}`, `{"$param": "quickOpacity"}`), and an edge from the signal to the node goes into the plan's dependency graph.
- A **function** is either an instance lambda (for a window's `page` and `title`, evaluated each time the window opens with the arguments of `rt.window(id).open(args)`), or a build lambda that runs immediately. A build lambda that returns a promise throws `async_build_lambda`, because the plan is built synchronously.

Event handlers (`.on('click', fn)`), `map` functions, `d.runtime` and `d.effect` callbacks are **runtime lambdas**. The builder does not run them; it gives each an id (`λ9`) and records where it is used.

### 3.3 The IR

The builder's output is a JSON IR. For the example app (`apps/examples/desktop-notes`) it has 21 nodes, 3 signals, 8 edges and 16 lambdas. Three nodes show the shape:

```json
{"id": "tray:notes", "kind": "tray",
 "props": {"icon": "icons/tray.png", "tooltip": {"$sig": "sig:1"}, "badge": {"$sig": "sig:2"}},
 "children": ["tray:notes/menu"]}
{"id": "tray:notes/menu/5", "kind": "item",
 "props": {"label": "Mark all read", "ref": "markRead", "enabled": {"$sig": "sig:3"}},
 "on": {"click": ["λ9"]}, "parent": "tray:notes/menu"}
{"id": "window:quick", "kind": "window",
 "props": {"page": "/quick", "title": "Quick note", "size": [420, 180], "position": "center-top",
           "onTop": true, "opacity": {"$param": "quickOpacity"}, "hideOn": ["blur"]}}
```

The signals table defines derived signals by what they are made of (`"sig:3": {"$map": {"of": {"$state": "unread"}, "fn": "λ8"}}`), and the edges list makes the graph explicit:

```
state:unread → sig:1 → tray:notes          (tooltip)
state:unread → sig:2 → tray:notes          (badge)
state:unread → sig:3 → tray:notes/menu/5   (enabled)
param:quickOpacity → window:quick
param:quickKey → shortcut:param-quickKey
```

The builder rejects cycles in this graph. The IR contains no functions; the lambdas stay in the process that built the plan, which is why the plan and the handlers must run in the same process (chapter 6).

### 3.4 Proxies and diagnostics

Every builder object is a JavaScript `Proxy`. The proxy's `get` trap knows the methods of the node's kind, the common methods (`on`, `use`, `attr`, `wrap`), and the methods of active fragments; anything else throws, with a suggestion computed by Damerau-Levenshtein distance:

```
error: tray has no method 'tooltp'. Did you mean 'tooltip'?
  tray methods: attr, badge, icon, label, menu, on, status, tooltip, use, visible, wrap
  at desktop.js:3:10
```

The location comes from a stack trace taken inside the library: the first frame that is not the library itself (`desktop-api/src`, the bundled `desktop-api.js`, the app process, Node internals, `Proxy` frames) is the author's line. Other traps catch other misuse. Assigning to a builder (`tray.badge = 3`) throws `builder_assign`. Using a builder or a signal as a primitive (`'' + d.tray('x')`, `` `${unread}` ``) throws `builder_as_value` or `signal_as_value`, through `Symbol.toPrimitive`. Calling a builder method after the plan is built throws `plan_built`. Reading a signal's value while building throws, because at build time there is no value yet. The `then` property is always `undefined`, so `await d.tray('x')` cannot accidentally treat a builder as a promise.

A **fragment** extends kinds with methods. The example's `confirm` fragment adds `.confirm(message)` to menu items by wrapping their click handlers:

```js
export const confirm = (d) =>
  d.fragment('confirm', {
    appliesTo: ['item'],
    methods: {
      confirm(node, message) {
        return node.wrap('click', (next) => async (ev, rt) =>
          (await rt.confirm(message)) ? next(ev, rt) : undefined);
      },
    },
  });
```

Wraps compose with `reduceRight`, so the first wrap is the outermost. Two active fragments that define the same method on the same kind are an error, and a fragment cannot redefine a core method.

### 3.5 A second example: a timer in the menu bar

Desktop Notes is mostly event handlers bound to store state. The second example, `apps/examples/desktop-focus`, exercises the parts of the grammar that notes does not: a timer node, a local signal set at run time, a radio menu bound to a parameter, a runtime signal that queries documents, and the dock. Its tray shows the time left of a focus session (`14:59`), counting down every second.

```js
export default (d, p) => {
  const endsAt = d.state('endsAt', 0);                 // the actor's start/stop set it
  const now = d.local('now', Date.now());              // set by the timer below
  const minutes = p.choice('minutes', { options: [/* 15, 25, 50 */], default: '25' });
  const seconds = p.toggle('seconds', { label: 'Show seconds in the menu bar', default: true });

  const left = d.derive([endsAt, now], (e, n) => Math.max(0, e - n));
  const doneToday = d.runtime(async (rt) => {          // reruns when endsAt changes, and every 5 min
    endsAt.get();
    return (await rt.docs.query('sessions', { where: [['day', '==', today()]] })).length;
  }, { every: '5m' });

  d.every('1s').on('tick', async (ev, rt) => {
    now.set(Date.now());
    if (endsAt.get() > 0 && Date.now() >= endsAt.get()) { /* actor complete, then notify */ }
  });

  d.tray('focus')
    .label(d.derive([left, seconds], (ms, s) => (ms > 0 ? clock(ms, s) : null)))
    .menu((m) => m
      .item(left.map((ms) => (ms > 0 ? 'Stop' : 'Start focus'))).on('click', toggle)
      .radio(minutes, { 15: '15 minutes', 25: '25 minutes', 50: '50 minutes' })
      .item(doneToday.map((n) => `${n ?? 0} done today`)).enabled(false));
  d.dock().badge(doneToday.map((n) => (n > 0 ? n : null)));
};
```

The timer and the countdown live entirely in the app process: the tick sets the local signal `now`, `left` and the label are derived from it, and the engine sends one patch per second to the main process. Only starting, stopping and completing a session go to the server, as actor calls that change `desktop/state` and add a document under `sessions/`. The radio is sugar. It becomes three items whose `checked` is `minutes.map(v => v === key)` and whose click sets the parameter, so the menu and the owner's settings window show the same choice. The page reads the same state with `db.doc('desktop/state')`.

![Focus in the Slop window: a running session and today's sessions](_assets/slop-desktop-apps-focus.png)

---

## 4. One library, three evaluators

The builder and the runtime engine live in one TypeScript package, `web/desktop-api` (2,035 lines in `src/`: `builder.ts` 1,039, `engine.ts` 475, `kinds.ts` 211, `testing.ts` 177, `errors.ts` 110). The package is evaluated in three places, for three reasons.

```mermaid
flowchart LR
  src["web/desktop-api/src (TypeScript)"]
  src -->|"esbuild, bundled with the app process"| node["Slop Desktop app process (Node)"]
  src -->|"esbuild IIFE, es2017, stamped"| goja["pkg/desktopapi/assets/desktop-api.js → goja"]
  src -->|"esbuild ESM, stamped"| kit["desktop-testing.mjs → node --test"]
  node --> ir1["IR"]
  goja --> ir2["IR"]
  ir1 -. "golden file, compared without src" .- ir2
  style ir1 fill:#e8f0ff
  style ir2 fill:#e8f0ff
```

**Node, in Slop Desktop.** The app process imports the desktop file as an ES module from disk and calls the library's `plan()`, then runs the engine. This is the production path.

**goja, in the CLI.** `slop desktop plan <store>` (or `--folder <dir>`) evaluates the file inside the Go binary, so an author can check a desktop file on any slop server, including one with no Node installed. `pkg/desktopapi` compiles each code file to CommonJS with slop's existing `tscompile` package (esbuild's transform, the `Actor` profile used for actor code), installs a `goja_nodejs/require` loader over the compiled files, loads the bundled library, and calls `SlopDesktop.plan(require('./desktop.js').default, opts)`. A `DesktopError` thrown in JavaScript becomes a Go `*desktopapi.Error` with its code, message, hint and location. A timer interrupts the VM after ten seconds, so `for (;;) {}` in a desktop file fails with "did not finish its plan" rather than hanging the CLI.

**The simulator.** `simulate(entry, options)` runs the plan's engine with a fake `rt` that records calls (`actor.call`, `notify`, `window(quick).toggle`, `dialog.write`) and virtual timers advanced by `tick(ms)`. `slop desktop kit` writes this build into an app folder as `desktop-testing.mjs`.

Two evaluators of one library can drift, because goja is not V8. The guard is a golden file, `pkg/desktopapi/testdata/desktop-notes.ir.json`. A Node test (`web/desktop-api/test/parity.test.ts`) plans the example app and compares with it (or rewrites it with `UPDATE_GOLDEN=1`); a Go test (`TestPlanMatchesNode`) plans the same app in goja and compares with the same file. Source locations are stripped before comparing, because they are the one legitimate difference: goja reports a chained call's location one link early (`.tooltp` on line 4 is reported at `desktop.js:3:10`, the `.icon` call), since esbuild's source map for the transformed chain is coarse. Node reports the exact line.

Both bundles are written with a source stamp (the SHA-256 of the sources) and listed in `TestBuildOutputsFresh`, the repository's test that fails when a committed build output is older than its sources.

---

## 5. Signals and store state

### 5.1 Propagation

The engine holds a value per signal and per bound property. Every signal gets a rank when it is created: base signals (state, local, parameters) rank 0, derived signals rank by creation order, node properties rank 10⁹ and effects 2·10⁹. When a base value changes, the engine marks its dependents and recomputes them in rank order, lowest first. Because a derived signal is always created after its inputs, rank order is a topological order of the acyclic graph, and each dependent is computed once per change with all of its inputs already current.

Property changes are collected into patches (`{node, prop, value}`) and flushed once per microtask, deduplicated. A burst of changes in one turn therefore produces one patch message to the main process. A consequence surfaced in testing: two changes made in different turns (two awaits apart) arrive as two patches, so a test that checks two properties must wait for both.

`d.runtime(async (rt) => value, {every})` is a signal whose value comes from an async function, for example a count read with `rt.docs.query`. The engine records which signals the function read, reruns it when they change or when the interval passes, keeps the old value while a run is in flight, and reruns once more if its inputs changed during the run.

### 5.2 Store state

A desktop file usually shows something the store knows, such as a count of unread notes. The actor computes it; the desktop file must follow it. The connection is one document, `desktop/state`, with one field per state name:

```js
// actor.js
const db = use('db'), desktop = use('desktop');
function recount() {
  const n = db.collection('notes').where('read', '==', false).get().size;
  desktop.state('unread').set(n);   // writes desktop/state {unread: n}
}
```

`d.state('unread', 0)` in the desktop file is a base signal bound to that field. The app process reads the document at start and then long-polls the store's commit log with `log.wait`, starting from the document's own revision. When a commit touches `desktop/state`, it reads the document again and sets each field's signal. The actor module `use('desktop')` exists only in apps that declare the capability; it talks to no desktop, it only writes the document.

The design first placed each state value in its own document, `desktop/state/<name>`. The first test of the actor module failed with `desktop/state/unread is not a document path`: in slop's document model a path alternates collection and document, so it has an even number of segments, and `desktop/state/unread` names a collection. A single document with a field per name is also cheaper to follow, since one read refreshes every state value.

---

## 6. Installations and the app process

### 6.1 What an installation is

Nothing appears on anyone's desktop because an app declares the capability. The owner installs a store in Slop Desktop's settings window, after a dialog that lists each feature in words, the store and the level, and states that the desktop file runs as a program with the owner's permissions. Installing runs these steps, all with the owner's CLI login (made by SLOP-014's `slop auth desktop`):

```mermaid
sequenceDiagram
  participant S as Settings window
  participant M as Main process
  participant CLI as slop CLI (owner)
  participant Srv as slop server
  S->>M: desktop:install(store)
  M->>CLI: app desktop <store>
  CLI->>Srv: app.desktop {store}
  Srv-->>M: {app, snapshot, entry, features, level, files}
  M->>M: consent dialog
  M->>CLI: delegate new --store s --level interact --days 30 --secretFile …
  M->>CLI: mount set apps.localhost:<port> /desktop/<store> <store>
  M->>CLI: policy set <app> desktop @admin on
  M->>M: write files to installations/<store>/code/<app>@<n>/
  M->>M: start the app process
```

The verb `app.desktop` returns the files of the snapshot the store runs that match `capabilities.desktop.include`, with non-text files (icons) in base64. The installation's delegate is the only credential its app process ever holds. It may act on that one store, at the declared level, for 30 days; Slop Desktop renews it after 20 days by minting a new one, swapping the secret file, and revoking the old one. A new snapshot of the app is applied automatically within two minutes if it asks for no more features and the same level; otherwise it waits in the settings window for **Review update…**.

The settings window's Desktop apps section shows each installation. In the figure, three stores are installed. Focus is running, with its three parameters as controls. "Notes (draft)" is a copy of the notes app with `.tooltip` misspelled. Its app process failed while planning, and the card shows the builder's diagnostic, located in the app's own file. Desktop Notes is running version 1 while version 2, which adds the `dock` feature, waits for review. The card also lists `agent:helper` as an owner of live changes, with Undo (chapters 8 and 10).

![The Desktop apps section: parameters, a diagnostic, a pending update and an agent's live change](_assets/slop-desktop-apps-settings.png)

The back office shows the other side of an installation: the store mounted at `apps.localhost:18470/desktop/notes`, and commits made through the owner's CLI login and through the installation's own delegate (`http:dlg_…`).

![The back office: the installed store, its mount and its commits](_assets/slop-desktop-backoffice-stores.png)

### 6.2 The app process

Each installation runs in its own process: an Electron `utilityProcess` in the app, a `child_process.fork` in tests. The process imports the desktop file from `installations/<store>/code/<app>@<snapshot>/`, where Slop Desktop has written a `package.json` of `{"type":"module"}`, plans it, starts the engine, and from then on serves the main process.

The design document said the file would run in a `vm` context. The implementation imports it instead. The process boundary already separates the app from Slop Desktop, so a `vm` context would add no isolation; in exchange, Node's own loader resolves the file's relative imports, and stack traces carry real file names, which the diagnostics depend on.

The two processes exchange messages:

| Direction | Message | Meaning |
|---|---|---|
| app → main | `ready` | the process is up |
| main → app | `start {store, app, snapshot, entry, codeDir, features, port, token, params, platform}` | plan and run |
| app → main | `plan {ir, props}` / `failed {error}` | the plan and its current values, or the diagnostic |
| app → main | `patch {ops}` | property values changed |
| main → app | `event {seq, node, event, payload}` | a click, a press, a drop, an opened file |
| main → app | `instance {seq, lambda, args}`, `dynamic {seq, menu}` | evaluate a window's page lambda; build a dynamic submenu |
| main → app | `param {id, value}` | the owner changed a parameter |
| app → main | `request {seq, op, args}` | `rt.open`, `rt.window`, `rt.confirm`, dialogs |
| both | `done` / `reply {seq, result or error}` | answers, numbered both ways |
| app → main | `live {op}`, `log {level, text}` | a change by the desktop file itself; a log line |

The app process calls the server directly over HTTP (`POST /api/v1/<verb>` with the delegate as a bearer token, to `127.0.0.1` with a `Host` header, since SLOP-014 established that Node cannot resolve `*.localhost` on macOS). Everything that needs the person, or a native object, goes to the main process as a request.

The main process restarts a crashed app process after a second, at most three times a minute.

---

## 7. The scene and the adapters

### 7.1 Values with owners

The main process does not render the IR directly. It keeps a **scene** per installation: the nodes, the plan's current values (updated by patches), and **overrides**. An override is a value set live by someone, and each property holds a stack of them, one per owner:

```
effective(node, prop) =
  top of overrides[node][prop]   if the stack is not empty
  else plan value

set(node, props, owner):   replace owner's entry, push it on top
release(owner):            remove owner's entries everywhere;
                           each property shows what is now on top
```

With this structure, releasing an owner needs no memory of "previous values". If a page sets the tray to busy, an agent then sets a badge, and the page closes, the tray shows the agent's badge and the plan's status. When the agent's changes are undone, the plan shows through. Every `set`, `create` and `release` is appended to a journal, kept in memory and in `installations/<store>/journal.jsonl` (the last 1,000 entries), with the owner and the previous value.

A batch of live changes is validated as a whole before any of it applies. Every node must exist, every property must belong to the kind, and every value must have the property's type. The properties that define structure (`page`, `accel`, `targets`, `ext`) can only be set by the plan.

### 7.2 Applying a plan, rendering a root

Adapters work on **roots**, the nodes without a parent (a tray, the menu bar, a window, a shortcut, the dock). A change below a root, such as a menu item's `enabled`, goes to the root's adapter as a child change. When a new plan arrives (after an update or a restart), each root keeps its native object if its *signature* is unchanged: same kind, same events, same signal bindings, same shape of children. Otherwise it is destroyed and created again. Overrides of nodes that the new plan no longer has are dropped and journaled.

The Electron adapters (`adapters/electron.ts`, 502 lines) translate:

| Root | Native rendering |
|---|---|
| tray | `Tray` with a template image; the title shows label, badge and a status mark; the context menu is built from the item nodes; enabled/checked/visible change the existing `MenuItem`, other changes rebuild the menu; dynamic submenus are refreshed when the menu closes and every minute; `drop-files` and `drop-text` go to drop nodes that target this tray |
| menubar | composed into the application menu, after Slop Desktop's own menus, while a window of that installation has focus |
| window | a `BrowserWindow` created on first open, loading `http://apps.localhost:<port>/desktop/<store>#<route>`; position presets, `hideOn`, remembered bounds |
| shortcut | `globalShortcut` for global ones (with fallback and a `conflict` event), hidden application-menu accelerators for local ones |
| dock | `app.dock.setBadge` with the sum over installations |

Under `SLOP_DESKTOP_TEST=1`, the main process exposes `globalThis.slopDesktopTest`, which reports what the adapters show. It lists tray titles and menu labels, registered shortcuts, windows with their URLs and opacity, the bridge's views and leases, and every scene value. The smoke test reads the desktop's state through it.

---

## 8. Pages and the live layer

### 8.1 The path from a page to the tray

A page of an installed store can change the desktop objects at run time:

```js
const desk = await claude.use('desktop');   // null elsewhere
const lease = await desk.live.lease({ ttl: '30s', label: 'Saving' });
await lease.tray('notes').status('busy');
// … work …
await lease.release();
```

The path crosses four boundaries, and each has a check:

```mermaid
sequenceDiagram
  participant P as page (iframe, sandbox origin)
  participant Sh as shell.js (top of apps.localhost)
  participant Pre as shell preload
  participant B as main: bridge
  participant Sc as scene + adapters
  P->>Sh: postMessage {type: desktop, op}
  Note over Sh: fromFrame(e)? view.caps.desktop?
  Sh->>Pre: slopDesktop.send({store: view.target, view: view.view, op})
  Pre->>B: ipcRenderer.invoke('slop-desktop:send')
  Note over B: senderFrame is top frame and origin == live origin?<br/>store installed? view's store? lease's view? feature?
  B->>Sc: set / batch / create / release (owner = view:<id> or lease:<id>)
  Sc-->>P: {result} or {error: {code, message}}
```

- **The grant.** `grantedCaps` gives a view `caps.desktop` only when the server is in desktop mode, the viewer's audience is admin (in desktop mode the owner is the only admin), the app's `desktop` policy cell is on, and the app declares the capability.
- **The shell.** It forwards the operation with the store and view of the frame that sent it. The page cannot name another store.
- **The preload.** `desktop/src/preload/shell.ts` exposes `window.slopDesktop` only if `location.origin` equals the live origin passed in `additionalArguments`. Electron runs preloads in top frames only (without `nodeIntegrationInSubFrames`), so the app iframes never see it. The only document served at the top of the live origin is slop's shell; actor HTML there is served with `Content-Security-Policy: sandbox`, which gives it an opaque origin, so the origin check fails for it.
- **The main process.** It checks the sender again: the IPC handler requires `senderFrame.parent === null` and `senderFrame.origin` equal to the live origin. It then checks the operation: the store is installed, the view belongs to that store, a lease belongs to that view, and the feature is declared.

### 8.2 Owners and their ends

| Owner | Made by | Ends when |
|---|---|---|
| `view:<id>` | a page's direct `desk.live` call | the shell reports the view closed, or the window that sent it is destroyed, crashes or navigates its main frame |
| `lease:<id>` | `desk.live.lease({ttl, label})` | `release()`, its TTL (1 s to 1 h), or its view ending |
| `agent:<name>` | an agent tool call (chapter 10) | `journal.undo({owner})`, Undo in the settings window, or quitting Slop Desktop |
| `host:<store>` | `rt.live` in the desktop file | the installation stops |

Two independent paths end a view. The shell sends `closed` on `pagehide`, and the main process watches every `webContents` that has called the bridge for `destroyed`, `render-process-gone` and main-frame navigation. Either path alone would leave a gap: a crashed renderer sends no `pagehide`, and a page that is replaced inside the same window keeps its `webContents`. The smoke test checks the property directly. The page in the quick window takes a lease, sets the tray to busy, and the test closes the window and waits for the tray title and the bridge's lease list to return to the plan.

A page can also create windows that exist only as long as their owner: `desk.live.create.window('preview').page('/note/42').size(400, 300).open()` adds a window node with the id `live:view:<id>/preview` to the scene, and releasing the owner destroys it. Desktop Notes uses this for its "Pop out" button on each note card:

![A window created by the page for one note (live.create.window), at the route #/note/<id>](_assets/slop-desktop-apps-note-window.png)

The design document showed live node methods returning the node for chaining (`tray('notes').status('busy').flash()`). The implementation returns a promise from each, because each call is a round trip that can fail with a specific code (`not_found`, `invalid_argument`, `permission_denied`), and a chain would hide where it failed. `live.batch(t => …)` is the way to make several changes at once, validated together.

---

## 9. Files

Files reach desktop apps in three ways: picked in a dialog (`rt.dialog.open`), dropped on a tray or the dock, or opened with Slop Desktop from the system. All three hand the app the same object, a picked file `{kind: 'file', name, size, type, read(enc)}`, whose contents are read only when the lambda calls `read()`. A save dialog returns `{name, write(data)}` for the one path the person chose; the main process writes only to a path its save dialog returned, once.

File types are fixed when the bundle is built (`electron-builder.yml` `fileAssociations`): `md`, `txt`, `json`, `csv`, `pdf`, `png`, `jpg`, `eml`, `ics`, with `rank: Alternate`. The rank is the important detail. If no installed app takes a file, Slop Desktop hands it back to the system with `shell.openPath`; were Slop Desktop the default program for `.md`, that would open the file in Slop Desktop again. With `Alternate`, Slop Desktop appears in "Open With" but is never the default. A desktop file that associates a type outside the list gets a warning in its plan, since that type can never be routed.

Routing a file:

```
targetsFor(path):
  for each running installation:
    a files node whose ext includes the extension      → open event
    else a drop node targeting 'dock' that accepts the type → drop event
  (at most one target per installation)

one target   → dispatch it
several      → ask the person which app
none         → the system opens it
```

On macOS the file that launches an application arrives as an `open-file` event before `ready`, so the handler is registered in `will-finish-launching`. Files wait in a queue until the installations have started. On Windows and Linux files arrive as arguments, at startup and in `second-instance`.

---

## 10. Agents

slop already lets a page run an agent session with tools that execute in the page (`claude.use('agent')`, tools as `{name, description, inputSchema, execute}`). `desk.asTools` produces such tools from the installed plan:

```js
const tools = desk.asTools({ allow: ['window.open', 'tray.status', 'notify'], confirm: ['window.open'], as: 'helper' });
```

The operations are a closed list (`window.open/focus/close/toggle/create`, `tray.set` for label, tooltip and badge, `tray.status`, `notify`). Registering shortcuts, associating files and changing parameters are not offered. Each tool's input schema enumerates the plan's ids, which the bridge returns in its `hello` answer (`ids: {window: ['quick'], tray: ['notes']}`), so the model sees what exists. Every call carries the owner `agent:helper`. Calls listed in `confirm` ask the person in a native dialog of the main process ("The agent (helper) wants to open the window "quick"."), and fail with `declined` on no. The page cannot draw that dialog itself.

An agent's changes deliberately outlive the page that made its tools, since the agent may be acting for the person beyond that page. The settings window lists every installation's owners with live changes, each with an Undo button.

---

## 11. Testing

| Layer | Where | What it shows |
|---|---|---|
| Builder and engine | `web/desktop-api/test` (29 tests) | every kind and diagnostic; propagation order; async runtime signals; wraps; the built kit on the example app |
| goja parity | `pkg/desktopapi/plan_test.go` | goja's IR equals Node's golden IR; error shape; a loop interrupted |
| Server | `pkg/host/desktop_test.go` | `app.desktop` (icons in base64, `have`), the actor's `desktop/state`, the grant across four cases, manifest errors |
| Runtime | `web/runtime/test/desktop.test.ts` | `use('desktop')` against a scripted shell: ops, leases, batches, errors, messages, `asTools` |
| Scene | `desktop/src/main/desktop/scene.test.ts` | create/patch routing, owner stacks, whole-batch validation, plan replacement |
| Host | `desktop/src/main/desktop/host.test.ts` | the real `slop` binary and a real app process: install, follow, click, dynamic menu, parameters, the bridge, files, two installations, delegate renewal, crash restart, uninstall |
| Smoke | `desktop/test/smoke.mjs` (Playwright on Electron) | the real app end to end |

The smoke test is the strongest evidence, because nothing in it is faked except the person's answers to dialogs. Its desktop section, as run:

```
- installed desktop-notes: a tray icon, a global shortcut (registered: true), menu
  ["Open Notes","Quick note…",{"New from template":["idea","meeting"]},{"Recent":[]},
   "—","Mark all read (off)","Delete all notes","—","Import…","Export…"]
- an actor call set desktop/state; the tray shows '1'
- the shortcut opened the quick window (http://apps.localhost:18450/desktop/notes#/quick),
  opacity 0.95, route /quick in the app
- a parameter changed the open window's opacity to 0.6
- the page took a lease and showed busy on the tray; closing its window undid it
- a live change showed busy on the tray; releasing it restored the plan
- Mark all read (a menu click in the app process) cleared the badge
- a .md file opened with Slop Desktop became a note, and the app notified
- Import… read a picked file; Export… wrote the chosen file
- the installation started again on launch; removing it took the tray and shortcut away
smoke: ok
```

For authors, `slop desktop kit` writes the simulator. A test of the example's behavior is a few lines:

```js
import { file, simulate, text } from './desktop-testing.mjs';
import entry from './desktop.js';

const sim = simulate(entry, { features, state: { unread: 2 } });
assert.equal(sim.props('tray:notes').badge, 2);
await sim.click('tray:notes/menu/5');
assert.deepEqual(sim.called('actor.call')[0].args, ['markAllRead', {}]);
await sim.drop('drop:capture', [text('hello')], 'tray:notes');
await sim.open('files:md,txt', [file('a.md', '# A')]);
```

---

## 12. What went wrong, and what differs from the design

Two bugs surfaced while testing delegate renewal, and both would have affected the real app.

**The delegate id was never read.** `slop delegate new -o json` answers `{info: {id, …}, secret, keep, conduct}`, and the installer read `id` at the top level. Every installation therefore had an empty `delegateId`, and **Remove** never revoked the delegate. The renewal test exposed it, since its first assertion compared two empty ids. The id is now read from `info.id` by a function that throws if it is absent. The test's second assertion then failed for a different reason: `slop delegate ls` lists revoked delegates (with `revokedAt`), so the test now checks for that field instead of absence.

**A replaced process's exit was taken for a crash.** `start(store)` stopped the running app process and started a new one. The old process's `exit` event arrived later, after the "stopping" flag had been cleared for the new one, so the handler treated it as a crash of the current process. It removed the new process's scene and scheduled a restart. In the test, that restart fired after the installation had been removed and threw synchronously inside `void start().catch(…)`, which Node reported as asynchronous activity after the test ended. The fix makes every handler of an app process act only if that process is still the store's current one (`this.procs.get(store) === proc`). That single comparison covers stop, restart, update and crash, and it also ignores late patches and plans from a process that has been replaced.

The implementation also departs from the design document in the places listed in its section 16.4:

| Design said | Implementation does | Why |
|---|---|---|
| the desktop file runs in a `vm` context | it is imported from disk | the process boundary already isolates it; Node resolves imports and gives file names in traces |
| store state in `desktop/state/<name>` | one document `desktop/state`, a field per name | document paths have an even number of segments |
| live node methods chain | each returns a promise | each call can fail with a code |
| agent confirmations through the shell | native dialogs in the main process | the page cannot fake them |
| (silent on delegate expiry) | renewal after 20 of 30 days | an installation must keep working |
| testing kit as a package | `slop desktop kit` writes a file | nothing is published to npm |

**What the screenshots found.** Staging the scenes for the figures in this report was an end-to-end review of its own, and it turned up five more bugs, each fixed with a test. Four of them were visible only as wrong text on screen, with every test passing.

- The settings form kept the default port after the first run chose another (SLOP-014).
- A pending update never appeared: `statuses()` returned a cached `pending` that only process state changes refreshed.
- Every event of a page-created window was dispatched to the desktop file, which has no node for it. The result was a log full of `no node live:view:…` errors, and outside test mode a "focus failed" notification each time.
- Diagnostics named `/private/var/folders/…/desktop.js`. On macOS `/var` links to `/private/var`, stack traces carry the real path, and the source root was the unresolved one.
- Log times were in UTC.

Open items: the runtime package's `make runtime` fails at its type check because `tsconfig.json` includes `test/` and the package has no `@types/node` (this predates SLOP-015; the source alone type-checks clean). A packaged app has not yet been smoke-tested (`SMOKE_APP`), so forking the app process from inside `app.asar` and the bundle's `Info.plist` file types are unverified. Windows still show the shell's top bar above the app's page. After a port change, the Slop window keeps the old live origin in its preload argument until it is recreated, which disables the bridge there (it fails closed).

---

## 13. Rules that generalize

- **Give generated UI a closed vocabulary and open extension.** A fixed set of kinds keeps the renderer finite and testable on every platform; fragments let apps add vocabulary (methods, attributes, wrapped handlers) without new native code.
- **Separate the plan from the handlers, and keep them in one process.** The plan is data and can cross processes, be compared in a test, and be printed by a CLI. The handlers are closures and cannot; the process that built the plan must run them.
- **Make misuse fail at the line that caused it.** A `Proxy` on every builder object turns typos, assignments, primitive coercion and use after build into errors with a code, a suggestion and a file location, at the moment they happen.
- **One library, several evaluators, one golden output.** When the same code must run in V8 and in an embedded engine, a shared golden artifact checked from both sides catches drift without making either test suite depend on the other runtime.
- **Attach every live change to an owner whose end is observable.** Stacks of overrides per owner make "undo when the page goes away" a deletion, not a reconstruction, and two independent end signals (the page's own `pagehide` and the window's destruction) cover the cases each misses.
- **Check a sender twice, at the boundary that sees it and at the one that trusts it.** The preload's origin check keeps the bridge out of app frames; the main process's frame check keeps a compromised renderer from claiming to be the shell.
- **When replacing a process, compare identity, not flags.** A message or exit from a process that has been replaced must be recognized by the process object it came from; a per-name flag is overwritten by the replacement.

---

## Project paths

- Repository: `/Users/manuel.odendahl/code/go-go-golems/slop-computer`, branch `task/SLOP-014-desktop-app`, commits `43b69a6a` (phase 1) through `09751834` (phase 7), and `de100a3f` (the focus example, the figures, five fixes).
- Ticket, design guide and diary: `ttmp/2026/12/11/SLOP-015--desktop-js-api-a-fluent-composable-grammar-for-os-level-features-in-slop-apps/`.
- Library: `web/desktop-api/src/` (`builder.ts`, `engine.ts`, `kinds.ts`, `testing.ts`, `errors.ts`).
- Server and CLI: `pkg/rt/manifest.go` (`parseDesktop`), `pkg/doors/pages/views.go` (`grantedCaps`), `pkg/commands/appdesktop.go` (`app.desktop`), `pkg/desktopapi/desktopapi.go` (goja), `cmd/slop/cmds/desktop.go` (`slop desktop plan`, `kit`), `pkg/actor/modules.go` (`use('desktop')`).
- Slop Desktop: `desktop/src/main/desktop/` (`host.ts`, `scene.ts`, `bridge.ts`, `installations.ts`, `files.ts`, `adapters/electron.ts`, `electron.ts`), `desktop/src/appproc/main.ts`, `desktop/src/preload/shell.ts`.
- Pages: `web/runtime/src/desktop.ts`, `pkg/doors/pages/assets/shell.js` (`case "desktop"`).
- Examples: `apps/examples/desktop-notes/`, `apps/examples/desktop-focus/`.
- Figures: staged and captured by `ttmp/…/SLOP-015…/scripts/01-report-screenshots.mjs` (the real app; each window's page rendered at 2x with an emulated viewport, app frames at zoom 2), framed by `02-frame-screenshots.py`; native title bars, tray icons and menus are not captured.
- Help: `slop help capability-desktop`, `slop help desktop-app`.
