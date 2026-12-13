---
title: "PATCHOS-023 – Following an asynchronous application from JSX to a file service"
aliases: ["PATCHOS-023 report", "PatchOS Text Lens"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-023, CTK-JS-ASYNC-001, CTK-JS-MODULES-001, CTK-JS-CLASSES-001, CTK-JS-ASYNC-ITER-001]
tags: [project-report, patchos, javascript, compiler-toolkit, ipc]
---

# Following an asynchronous application from JSX to a file service

Inventory's Load button performs two operations. It resolves a filename to a file identifier and uses that identifier to request text. In a recorded run the broker assigned request 38 to the lookup and request 39 to the read. Both belonged to process 30 and action root −9. This is a useful test for an operating system that executes application code through its own compiler. The first operation had to finish, the original function had to resume and the second operation had to retain the authority and accounting of the first.

![Two distinct Inventory requests grouped under root −9. The selected request shows the file identifier supplied as input.](_assets/patchos-023-inventory-load.png)

The workstation now executes these operations as written with `await`. A second application, Text Lens, extends the example across three source files. Its entry module imports storage functions, consumes asynchronous directory pages and loads a preview class on demand. The inspector can navigate from a recorded suspension to the source line, the encoded instruction and the corresponding intermediate representation.

## 1. What a window receives

A PatchOS application has an outer package definition and an executable for each programmable window. The outer definition calls the PatchSDK builder. It declares the application identifier, the windows, the required services and their permitted methods. The builder runs in an author worker. It produces a data structure that the desktop can inspect before it starts a component.

In `workbench/workstation/apps/text-lens.ts` the window declaration supplies the entry filename and a map of source strings. The following excerpt omits the source strings themselves.

```js
.react("main", {
  entry: "main.jsx",
  files: {
    "main.jsx": main,
    "storage.js": storage,
    "preview.js": preview
  }
})
```

| File | Responsibility | When its statements run |
| --- | --- | --- |
| `main.jsx` | Define the React component and the asynchronous open handler. | When the window starts. |
| `storage.js` | Supply directory pages and build a sorted list of text files. | As a static dependency of the entry. |
| `preview.js` | Construct a model with private line storage and filtering methods. | On the first dynamic import after a file read. |

The host supplies React as a declared library. The component receives its own `os` object as a prop. Text Lens asks for `list` and `readText` on a directory chosen at launch. The application can display files from that scope. Its manifest grants no write operation.

![Text Lens reads the local Welcome.md and filters the seven source lines to the single line containing Paint.](_assets/patchos-023-text-lens.png)

The observed file contained 208 bytes, seven lines and 34 words. Searching for Paint displayed one line and retained its original line number, 5. The preview model performs the search locally. Refreshing the directory initiates a new set of service requests.

## 2. Compiling an executable that can survive storage

The JSX compiler worker runs Sucrase separately on each file. Sucrase transforms JSX into calls to React and leaves the JavaScript language constructs intact. CTK parses the transformed sources and emits bytecode and module linkage records. Static dependencies, names and positions are available before the UI server creates a single live closure.

```mermaid
flowchart TD
  A[PatchSDK application definition] --> B[Author worker]
  B --> C[JSX compiler worker]
  C --> D[Sucrase per file]
  D --> E[CTK compileModules]
  E --> F[Executable with bytecode and ordered binding records]
  F --> G[Package verification and registry]
  G --> H[UI mount]
  H --> I[Window ModuleSession]
  I --> J[React component with scoped os]
```

CTK uses maps for module records. The desktop also stores packages as JSON. A plain JSON serialization of a Map omits its entries. The codec in `workbench/bytecode.ts` writes the imports and exports as ordered arrays of pairs. The decoder reconstructs the maps. Order matters because an instruction reads a binding by slot. Sorting the imports for display before writing them could change which variable the instruction reads.

Each function has an identifier qualified by its defining file. The encoder calculates a source line table from the transformed code for that file. It retains a triple of byte offset, character position and line number at each recorded position. JSX transformation preserves line breaks in this configuration. This enables line navigation in the original text. Precise original columns would require a richer mapping.

The desktop recompiles stored application sources before accepting the recorded executable. It compares the resulting wire data to the submitted program. This detects compiler drift and inconsistent program data. It does not make arbitrary JavaScript safe. Application methods still run in the desktop's React realm. The service broker limits access through the capabilities it supplies.

## 3. The unit of execution and the unit of accounting

A **function** describes reusable compiled code. An **activation** identifies one invocation that can suspend. A **request** is a message delivered to one service method. An **action root** groups the service work initiated by a single action and owns its remaining request budget. A single activation can make multiple requests. A single action can also contain several nested activations.

The distinction becomes observable in a simplified version of Inventory's load handler.

```js
async function load() {
  const entry = await os.call("storage", "resolve", {
    base: "root", path: "Inventory.json"
  })
  const file = await os.call("storage", "readText", {id: entry.id})
  setRows(JSON.parse(file.text))
}
```

The application's source uses the alias `storage`. The manifest binds that alias to the directory service. The broker therefore prints `files.resolve` and `files.readText` in the request list. Both calls originate from `local.inventory`. The second consumes data returned by the first. This data dependency does not mean that the directory service sent the second request.

`workbench/workstation/ReactSession.tsx` installs the activation observer before evaluating the application body. The observer uses the runtime's current activation and the parent's identity to retain the correct turn. A turn holds the owner, cancellation signal and shared root. The following pseudocode omits diagnostics.

```text
on enter
    inherit the running parent's turn or create one
on suspend
    retain the turn under the activation object in a weak map
    remove it from the running table
on resume
    recover the saved turn and mark it running
on service call
    send with the running activation's turn
on leave
    remove the running and saved associations
```

Only synchronous execution slices own the current activation. Leaving one mutable current turn installed throughout a promise wait would allow another click to use it. A separate test ran two overlapping loads. It observed resolve operations on roots −3 and −4 followed by read operations on roots −3 and −4. Negative numbers come from the workstation's decreasing action-root counter. They are ordinary identifiers.

The weak map matters for a generator whose caller stops retaining it. A table holding every suspended activation strongly could retain discarded iterators until the window closed. The session's history stores compact event records separately. It uses the kernel's existing history and wire limits. Closing the session removes the observer, clears its history, aborts its signal and stops its subscriptions.

## 4. Reading a trace across source files

Open **System Inspector → Live UI**, choose Text Lens and select **Activity**. Pressing a root number filters the table to that action. The trace below comes from refreshing a window after opening Welcome.md. It contains 26 events for root −5. The newest event appears first.

![Activity filtered to a single refresh. The open handler awaits storage.readText and the preview import. The parent and child IDs appear alongside the file-qualified function names.](_assets/patchos-023-activity.png)

The outer `main.jsx:open` invokes `storage.js:listTexts`. That function iterates over `pages` with `for await`. The generator executes a storage call, awaits the reply and yields the rows. A caller can stop at any of these boundaries. The trace distinguishes the promise wait from the point at which the producer waits for a consumer.

![The JSX source selector opens storage.js at line 5, where the generator delivers the page of rows.](_assets/patchos-023-source.png)

Source line 5 reads `yield page.rows`. Selecting byte offset 91 reveals a detail that the single source line cannot express. The compiler needs to await the yielded value and then deliver it to the requester. Both operations can suspend.

![The listing selects offset 91. Offset 82 is a second suspension associated with the same source line.](_assets/patchos-023-bytecode.png)

| Byte offset in `storage.js:pages` | Source line | Meaning |
| ---: | ---: | --- |
| 65 | 4 | Suspend while waiting for the directory call. |
| 70 | 4 | Resume with its result or raise its rejection. |
| 82 | 5 | Await the value to be delivered by the async generator. |
| 87 | 5 | Resume with that value. |
| 91 | 5 | Yield the page and wait for the next consumer operation. |

The identifier of the function belongs in every lookup. Offset 91 in another function could designate a completely unrelated operation. Selecting the function opens `ign`, CTK's intermediate representation of the JavaScript control flow. The representation exposes the frame writes and restore operations introduced by compilation.

![The ign listing for the selected generator exposes the saved state used by the host interpreter.](_assets/patchos-023-ign.png)

## 5. Reproducing the result

The PatchOS implementation commits are `ca478c1` for compiler adoption, `183a7bc` for package and session handling, and `764b993` for the applications and inspector. CTK is pinned locally at `5a93168` on `ctk-js-async-001/async-await`. The build now uses the browser entry directly and asks the Wasm backend to retain origins through its public option. This removed two source-rewriting hooks.

From `workbench`, `pnpm typecheck`, `pnpm check:workstation` and `pnpm workstation` completed successfully. The check measured 31 functions and 91,767 wire bytes for Text Lens. Inventory went from 24 functions to 19 when its promise callbacks became async handlers. That count describes emitted functions. It provides no latency measurement.

The standalone HTML measured 2,143,899 bytes. The browser walkthrough at `ttmp/2026/12/12/PATCHOS-023--run-multi-file-ctk-javascript-apps-and-inspect-async-service-calls/scripts/01-text-lens.cjs` accepts the Playwright module path and an optional page URL. The direct file run exercised matching, refresh, activation filtering, all three program views and the Inventory save, remove and reload sequence. The browser reported no page or console errors in that run.

## What remains

App Studio can build a named package through its JavaScript builder. A separate editor tab for each file would make changes to those programs easier. The inspector records activity and supports navigation. It does not stop execution or preserve every local value. The next useful join is a direct link from a service call to its broker request and reply. For now, select the common root in the two views.

The stored HTML is self-contained. Reproducing the Git checkout on another machine requires the compiler commit to be available there. The consumer test and the longer upstream compiler checkpoint measure different things. The latter was still running when this report was written.

## Related chapters

- [[PROJECT REPORT - CTK-JS-ASYNC-001 How an async function resumes in CTK - A Technical Deep Dive|How an async function resumes in CTK]]
- [[PROJECT REPORT - CTK-JS-MODULES-001 How JavaScript modules share state within one window - A Technical Deep Dive|How JavaScript modules share state within one window]]
- [[PROJECT REPORT - CTK-JS-ASYNC-ITER-001 When an asynchronous loop may leave its producer - A Technical Deep Dive|When an asynchronous loop may leave its producer]]
