---
title: "PATCHOS-020 – Registry desktop and UI service lifecycle"
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-020]
tags: [project-report, patchos, typescript, browser, compiler-toolkit]
status: active
---

# From a launcher click to a committed View

A useful way to study PatchOS is to open System Inspector, enable **Capture bodies**, launch Counter twice and click Increment in just one window. The two windows have the same title, source, program names and initial state. Only one changes. What distinguishes them? This chapter follows three different identifiers through the implementation. A package ID selects installed code, an owner identifies an execution with particular rights, and a window ID selects a mounted presentation. Conflating any two of these creates bugs that a single-window demonstration would miss.

This report describes commit `7ba9d35` in the browser workstation. Paths below start at `workbench/workstation/` unless otherwise specified. This version establishes the service contracts. Execution still takes place in the page for the UI model. A request trace establishes the order and authority of calls. It cannot, by itself, establish which thread performed the computation.

## What the author produces

The source in App Studio calls the PatchSDK builders and publishes a package. When the user builds, `runtime.ts:author` creates a temporary builder worker, invokes it over a message port and terminates it. Its result has a manifest, models and named programs. The verifier checks declared imports against public endpoints, checks state defaults against the schema and checks that a widget's handler resolves to an Action. A program reference has meaning within this particular package. The same name in a second package can designate unrelated instructions.

Consider the expression `b.set("count", b.get("count").add(1))`. The builder receives ordinary JavaScript calls during authoring. The stored Action contains a state read, an addition and an assignment. Launching Counter consumes the installed data. Clicking Increment evaluates the assignment against one execution's current state. Editing the original JavaScript cannot change an already mounted instance. Rebuilding and launching a new instance provides a direct experiment for that distinction.

## The launch protocol

The shortest route from a click to a window would be to append an object to the Redux window array. That operation answers where the window appears. To explain how an executable model acquired that window, the workstation now executes the following protocol in `desktop.ts`.

```text
shell       registry.launch(appId, input, directory)
              resolve installed entry
              allocate owner and imports
              record owner in pending
              for each declared model
                desktop.openWindow(owner, window)
                  allocate window ID and presentation record
                  issue event right to application
                  ui.mount(id, program)
                    resolve model and compute initial snapshot
                  publish window
              remove pending entry
              return owner and window IDs
```

![The launch root includes desktop allocation and a UI mount](_assets/patchos-020-launch.png)

To reproduce the figure, select a `ui.mount` request and press **Trace root**. The request ID identifies an individual exchange. Its parent identifies the call that issued it. A root groups related exchanges even when unrelated work executes between them. Adjacent rows in time order need not be related. The root filter lets you answer whether a particular window really mounted a model during this launch.

The registry retains the pending allocation only during launch. The desktop resolves the requested window name in the declared models. The UI checks that its requested program matches that model. A failed mount triggers release, and the registry cleans up earlier windows if a later one fails. The pending table is cleared in a finally block. These steps matter for packages with several windows because allocation happens before the last mount has succeeded.

Native utilities such as Files follow the registry and desktop path with a trusted React renderer. They have no SDK model to mount. An Inspector query that lists a native window with no View is giving a meaningful answer. Fabricating a View for these windows would make the trace inaccurate.

## From program to visible control

`presentation.ts:mountModel` creates a state machine and computes its first presentation. The walk consumes evaluation fuel, resolves hidden and disabled expressions, chooses a conditional branch, expands lists and records active bindings. Its output includes both a render tree and a compact widget inventory for inspection. An enabled widget with a handler gets an entry in a private lookup table. The entry retains the evaluation environment, including any enclosing list row.

This last detail becomes visible in Inventory. Each Remove control is generated from the same node in a list template. A key based only on the template would identify every button as the same button. The presenter extends the path with an encoded row identity supplied by `keyBy`. Duplicate row identities are rejected during presentation. On a subsequent event, the service resolves the current binding for that path. A removed row has no active binding. The client supplies an event value and a name, while the program determines the handler and evaluates the payload.

![Inventory after a save, removal and reload of Phase cable](_assets/patchos-020-inventory.png)

`View.tsx` maps the resulting tree to controls. In the other direction `ui.event` checks that the caller owns the selected window. Knowing another window's integer ID is insufficient. The shell holds the right to mount. An individual application's grant permits event dispatch. This division keeps the subsequent service calls attributable to the correct application.

## What commits during an Action

`runtime.ts:instance` retains the current state, handler table, timer registrations and information about the last transition. For each turn the interpreter checks the input signature where specified, copies the state record, evaluates statements in order and accumulates effects. A later statement can read an earlier assignment in the turn. The runtime checks the resulting record and submission budget before publishing the new state. It records the previous state and the requested methods. The presenter computes a new revision from the committed state.

There are two clocks to keep separate. A presentation revision counts publications and can change when the selected tab changes. A file revision concerns a persistent object and can change because another window wrote it. An updated status label alone cannot establish that a save succeeded. The response handler must have received the file service reply.

The test entered `Phase cable` continuously. In the first run the saved text was `Phase ce`. A controlled input had received an older committed value between two keystrokes. The browser then applied the next edit to that shortened value. The correction in `View.tsx` keeps a draft during outstanding edits. Only completion of the latest issued edit can release that draft. This preserves what the user sees while the application continues to validate and own the committed state. Entering text one character at a time with a pause after every change would have concealed the defect.

## Inventory and the meaning of a reply

Choose a directory when granting Inventory its requested rights. Add a row and select Save. In Inspector choose `files.createFile` and trace its root. The outer event determines which Action ran. The child request determines which operation the application asked the file service to perform. The response determines what the continuation may report.

![The file creation request belongs to the Inventory event](_assets/patchos-020-save.png)

The application expresses its request in terms of an import alias. `connect` binds that alias to a kernel grant for this execution. The grant limits the available methods, and the file service constrains access to the selected directory. These checks answer different questions. A method grant alone cannot establish that an arbitrary file belongs to the chosen subtree.

For an experiment that distinguishes persistence from presentation, remove the row after saving and then press Load. The test waited for the text to disappear before requesting the load. It required both a Loaded status and the original text to return. That establishes a round trip through the service in this workspace. It does not measure crash durability.

## Synth Studio and delegated work

The next experiment increases call depth. Set Pitch to 48, press Play, change Tone while the voice is running and press Stop. Select `synth.play` and trace its root. The compiler request occurs beneath the musical operation. The UI event is the origin of that work. An independent compile initiated from another utility would have a different root.

![A Play event reaches the synth service and compiler](_assets/patchos-020-synth.png)

The interpreter passes the parent context to the effect dispatcher. The synth service delegates compilation while retaining the request ancestry. `../os/kernel.ts` accounts for nested work and schedules asynchronous calls. A dispatcher that waited for the entire application queue to finish before accepting the nested compiler request could leave Play waiting for work that could never run. Admission and completion must be separate operations.

The trace establishes that compilation was requested. The test also waited for Playing and Stopped. Neither observation measures audio quality or latency. For numerical analysis use IR Studio and inspect the Pulse program and its generated module. The UI Action here orchestrates a compiler service. It does not become the DSP module.

## Shared programs and cleanup

Art Tools demonstrates a different lifetime. Its package makes the Cross brush and Pictures pipeline available to consumers. Close the Art Tools window, open Paint and select Cross, then run Pictures in Terminal. The test found zero records in the fresh workspace. The installed programs remained discoverable after their explanatory window closed. An installed package must outlive one of its executions.

![Only Inspector remains after closing the applications](_assets/patchos-020-cleanup.png)

The exercise finishes by maximizing and closing Files. The live inventory then contains only Inspector. The observed session recorded 189 events and 61 captured bodies with no outstanding calls or workers at the end. Counts depend on typing and focus activity. Captured bodies can include user content. Enable them for a specific experiment and clear them when finished.

## Reproduction and review

From `workbench/` run `pnpm typecheck`, `pnpm workstation` and `pnpm check:workstation`. The packed file measured 1,396,460 bytes in this build. Open `workstation/dist/patchos.html` offline. The repository ticket contains `scripts/01-browser.cjs`, which accepts the Playwright module path as its first argument when run with Node from the repository root. It records the five observations above.

For a code review, start at `main.tsx` for the allocation and release hooks, then follow `desktop.ts`, `presentation.ts`, `runtime.ts` and `View.tsx` in that order. Check each transition against the Inspector data. The remaining architectural question is what happens when an application occupies its execution thread or needs to be terminated independently. PATCHOS-021 addresses that question by moving model execution behind the service boundary and assigning explicit lifetime to resources.
