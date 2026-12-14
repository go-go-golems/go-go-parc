---
title: "PATCHOS-034 – Running PatchOS applications and services in WebAssembly"
aliases: ["PATCHOS-034 report", "Running PatchOS applications and services in WebAssembly"]
date: 2026-12-13
created: 2026-12-13
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: "9adee314cdb4dc7b49cd86ff57e3a22253992f8f"
tickets: [PATCHOS-034]
tags: [project, project-report, patchos, compiler-toolkit, javascript, webassembly]
---

# Running PatchOS applications and services in WebAssembly

Two Counter windows can use exactly the same compiled instructions. Each must have its own value of `count`, its own setter, its own outstanding requests and its own lifetime. A useful test closes the second window, increments the first again, then asks which module ran. In Chrome the two windows used one compiled 2,447-byte module, two instances and independent state. The surviving window advanced from one to two.

This chapter follows the path from package launch to that second increment. It then examines three cases which exercise different properties of the same mechanism. Inventory saves an edited collection, a service suspends in the middle of a file request, and Service Lab executes a scheduler policy in a separate worker. The measurements and screenshots come from the standalone PatchOS desktop. The agent integration uses a simulated model response so that the application and tool path are reproducible offline.

## 1. The boundary of a PatchOS program

There are several kinds of JavaScript in this system. The browser loads the workstation, its React renderer, kernel, service implementations and bundled compiler workers. An author writes a PatchSDK builder that describes an application. A builder can attach JSX source or a set of modules to a window. These attached programs are the subjects of this chapter. Their portable representation is `ctk-js/1`. The same representation also describes callable background methods and compiled selectors for the scheduler.

The unit of compilation is a translated CTK program containing a collection of named functions. A program can include an entry function, a React component, locally declared helpers and anonymous callbacks. Defining an export for every body matters because the entry function usually finishes before the user does anything. For Counter, the work of a click resides in a closure and its updater. A benchmark or trace limited to initialization would never exercise that path.

The implementation uses the browser-hosted backend from PATCHOS-033. It emits WebAssembly control flow using CTK Mid. Dynamic operations import CTK operations with live JavaScript values passed as `externref`. A small number of arithmetic functions can also use a checked integer export. The browser supplies React and its hooks, object identity, promise scheduling and the filesystem client. The exported bodies execute on the browser thread for UI and background applications. The host itself remains JavaScript.

An independent action-model application takes a separate branch through `startProcess`. A score accepted by the audio service has a separate compiler and execution environment. A model's tool call runs in its own worker. The label **Wasm** in a title bar identifies the executor for the mounted program. It does not describe the implementation language of every object that program can reach.

## 2. Why the mount request still contains bytecode

Start at `workbench/workstation/desktop.ts`. A click on a launcher item causes a registry request containing the application identity and the selected generation. An application can open several declared windows. During the launch, the desktop manager knows the owner, the allowed models and the bundle. The manager looks up each view program and sends the UI server a request with an ID, a program name and, for a CTK application, its executable description.

```mermaid
sequenceDiagram
  participant L as Launcher
  participant R as Registry
  participant D as Desktop
  participant U as UI server
  participant C as Compiler
  participant S as Session
  L->>R: launch(appId, generation)
  R->>D: openWindow(owner, window)
  D->>U: mount(id, program, executable)
  U->>U: verify against bound view
  U->>C: prepare bound wire on first use
  C-->>U: image and reusable native code
  U->>S: link imports and evaluate entry
  S-->>U: React element
  U-->>D: mount result
  D-->>L: window visible
```

The executable in the message is useful even after changing the execution strategy. The request inspector can display source locations, bytecode, closure targets and the program that was bound to a particular window. The equality check in `ui.mount` compares the incoming description with the already bound program. The server then passes the **bound** wire to preparation. An identity-based cache indexed by the cloned message would miss for every new launch.

The input check continues earlier in the system. `runtime.ts` reconstructs imported or restored executable bytecode from the included sources and compares the result. The worker receives a decoded CTK program. The bytes for execution are generated locally, independently of any byte arrays an application author might supply. This distinction matters because the host contains a table of operation attributes indexed by instructions in the compiled module. Those indices must match the session's translated functions exactly.

Shipping a Wasm binary in every mount request would require a contract for that table, native module provenance, import validation and archive storage. The existing request already provides the program needed to generate all of these. The design keeps the native image private to the receiving side.

## 3. The lifetime of a compiled artifact

The public operation in `workbench/workstation/wasm.ts` is `prepareWasm(wire, context)`. It returns a promise for a record containing the image, a browser `WebAssembly.Module` and elapsed preparation time. An image contains bytes, function counts, import counts, the names of integer candidates and reasons for rejected candidates. The browser module is reusable code. An instance binds that code to actual import functions.

The cache is a WeakMap from the checked wire object to a promise. Storing a promise handles the interval in which compilation has started but no result is available. A second request can wait for the same construction. Failure removes the entry. Installing a new generation produces a different object so an edit cannot reuse the old image by application name. No index of every historical application accumulates in a persistent database.

```text
prepare(wire, context)
    task = pending[wire]
    if absent
        task = decode, translate, lower, optimize, emit and compile
        pending[wire] = task
        remove this entry if preparation fails
    hold the enclosing request deadline
    try
        result = await task
        check the caller's cancellation signal
        return result
    finally
        release the deadline hold
```

The worker is packed into the HTML by `workstation/build.mjs`. On the first request, `spawn` obtains its script from the document, constructs a Blob worker and `call` transfers a private reply port. The worker translates the program, checks that translation skipped no function and runs `compileHosted`. The main thread calls `WebAssembly.compile` on the returned bytes. The compiler worker is terminated in a finally block.

A structured-clone experiment established that the decoded program survives a MessageChannel transfer and that a receiving translator can recover both `main` and `Counter`. The live import functions, closures, React components and broker grants are established independently in the owning realm. This is also why the worker's finished result contains bytes and numeric information instead of a live HostRuntime.

### Measuring cold preparation

A cost fixture loaded the same minified browser compiler in a fresh Chrome worker and ran it a second time in that worker. The table gives milliseconds from one observation at each setting. Both rows perform compilation. The warm worker case is different from a repeated application launch, which can reuse the previously compiled module entirely.

| Program and worker | Translate | Lower | Optimize | Emit and encode | Browser compile |
|---|---:|---:|---:|---:|---:|
| System Inspector, fresh | 1034.9 | 438.5 | 572.9 | 988.7 | 6.6 |
| System Inspector, reused | 540.9 | 310.8 | 353.0 | 848.5 | 3.4 |
| Coding Agent, fresh | 717.8 | 322.3 | 316.0 | 788.1 | 8.0 |
| Coding Agent, reused | 416.8 | 230.8 | 232.5 | 625.6 | 1.6 |
| Counter, fresh | 33.6 | 37.5 | 33.1 | 54.7 | 1.9 |
| Counter, reused | 17.5 | 14.0 | 15.2 | 50.2 | 11.5 |

The 79,334-byte Inspector module took about three seconds to produce before native compilation. The small Counter module even had a slower native compile in the second observation. The data justifies separating preparation, native validation, instantiation and application work in further measurements. It does not establish a fixed speedup. The fixture excludes worker start, package authoring, the application's copy of the translation and the first render.

This distinction resolved a real launch problem. The first service trace timed out before Inspector became visible. The kernel's five-second request deadline covered the entire nested launch, including the worker request which already had its own watchdog. The workstation now uses the kernel's existing `holdDeadline` operation while waiting for shared preparation. Its release runs even on rejection. The compiler RPC retains the original timeout and the client still checks cancellation. No timeout value was increased. On a busy cold boot the original batch of independent app builders can also compete for CPU. A timed-out shipped builder gets a separate attempt once the other initial jobs have finished. The evidence includes the original failure logs.

## 4. What belongs to the running session

`ReactSession.tsx` builds the globals and libraries visible to the program. For a linked package, `ModuleSession` manages the module records and owns the runtime. For a single script the host constructs the runtime directly. Both branches converge before entry evaluation.

```ts
const { image, code } = ready
runtime.fuel = policy.work
const wasm = linkHosted(runtime, image, code)
const profile = profileSession(runtime, wasm)
if (modules) entry = modules.run()
else runtime.main()
```

`linkHosted` receives a fresh runtime. It builds imports from the original ign operation definitions, instantiates the module and records the exported functions. The session's private `module.run` now dispatches to those exports. A closure created during execution therefore points at the correct runtime for the lifetime of its window. A second window can use the same native code without gaining another owner's setters, contexts or service capabilities.

For Counter, `onClick#2` obtains the saved setter and constructs a closure for `f0`. The imported call operation invokes the actual React setter with that closure. React supplies the previous count to the updater. When its input and arithmetic satisfy the checked export, the result comes from `i32:f0`. The general `js:f0` export handles ordinary JavaScript values. During a detailed recording the general export provides the per-site information the integer body omits.

A browser fixture observed native module compilation and instance construction independently of the title-bar label. It saw a single Counter module and two instances. The first count was one and the second zero. It closed the second and the first reached two. It then created an Inventory window, added a MIDI controller, saved, closed the window, opened another one and loaded the collection. After a page reload the file still contained three items. This last step establishes a useful boundary. The file belongs to the workspace. A fresh page reconstructs executable code and starts a new runtime.

![Inventory after reading the saved collection](_assets/patchos-034-inventory.png)

## 5. Suspended work, recording and cleanup

Background services have no React window. For these programs the registry prepares the executable named in `manifest.service.program` before registration. `background.ts` exposes only declared methods on the endpoint. Wrapping the function preserves the caller's request provenance while charging execution to the service owner. A pending counter is incremented around the invocation and decremented in a finally block. Results return as cloned data.

Picture Summary is an instructive case because the source performs a request inside an async function. In the captured run the service handled request 39 and issued `files.list` as request 40. Its first execution slice suspended at the call. The promise settled and the same activation resumed. The host retained the frame, the associated turn and the pending message state while WebAssembly was off the stack.

![Captured service call with the corresponding ign operation and source](_assets/patchos-034-service.png)

The profile contains two entries for `Pictures.js:summarize`, 63 metered operations and 24.60 milliseconds of inclusive recorded execution in that run. Two entries represent the invocation and its resumption. To count user requests, inspect the request identifiers. To count guest execution slices, inspect the entry counts. Summing inclusive times across parent and child functions double-counts nested execution. The service activity view reports waiting time separately.

The previous recorder replaced the live module with an instrumented clone. With the compiled executor, that would cause the measurement to change engines. `profiling.ts` now attaches an observer to the existing instance. On entry the observer saves its parent frame, records an entry event and returns a function that restores the parent and records elapsed time. A metered operation increments the counter associated with the original ign site. The same observer records calls to known React state setters and service requests. The identity of a setter is learned at mount so recording can begin after the application is already running.

The debugger exercises a different part of the integration. Attaching to Picture Summary and invoking it again paused at `const serial = ++requests`. Opening the explorer selected line nine. Continuing the request and detaching produced the second response. That check connects a developer-facing source line to code actually executed after the service was registered.

![The paused background request at the first statement of summarize](_assets/patchos-034-paused.png)

### Why close order matters

React can run disposal functions while unmounting a component. Disposal functions may be CTK closures. A minimal browser probe mounted an effect, synchronously removed the component and observed the cleanup before the synchronous call returned. The desktop therefore removes the rendered window inside `flushSync` while its runtime is usable. It then stops recording, clears timers and subscriptions, aborts outstanding operations, closes the instance and releases the owner when no sibling windows remain.

An outstanding promise can still settle later. The activation driver has already restored its frame for that resume. The closed dispatcher completes the abandoned slice without entering application code. A separate check starts an async function, closes its session before the continuation and verifies that a sentinel callback never runs. A direct invocation of an already closed session is rejected. These cases explain why clearing the application's entry from a display list alone cannot manage its lifetime.

## 6. A policy running in another realm

The scheduler accepts JavaScript or a compact policy language that generates a selector. Both reach the same checked program. During simulation the service supplies a copy of the wire and the compiled image to an opaque worker. The worker creates its own runtime, links the image, evaluates the entry and calls the selector on each remaining queue. It returns a permutation of job identifiers along with selector calls and byte size. The service checks that the answer contains every submitted identifier exactly once. The user can inspect a proposal before authorizing a real schedule.

![The compiled scheduler policy, parameter and ordered result](_assets/patchos-034-weighted.png)

The weighted policy produced a 1,053-byte module and three selector calls. With cost weight one it selected mix, render and export. Changing the slider to zero selected render, mix and export. The shortest-job example selected mix, export and render. The test exercised a declined installation, an accepted one, replacement and unload. The same session also exercised the audio service's independent score path.

The Coding Agent fixture supplies a scripted response to the model provider. The actual tool runs a JavaScript program through the agent's existing `eval` interface. It discovers a service, compiles a selector, simulates an order and requests confirmation. The captured output includes the JavaScript language, parameter, selected order and score result. It demonstrates the broker and approval integration without depending on a remote model's interpretation of a prompt.

![Coding Agent performing the service workflow with a scripted provider](_assets/patchos-034-agent.png)

## 7. Reproduction and limits

The host implementation starts at commit `28d60f3` in `2026-12-13--pulse-ir`. The companion evidence commit includes the launch refinement, raw results and screenshots. Use the pinned toolkit source. From `workbench` run `pnpm workstation`, `pnpm typecheck` and `pnpm check:workstation`. The standalone entry is `workstation/dist/patchos.html`. In the browser open Counter, click its source button, choose Explore, then Execution and Record. Increment once and stop recording. The setter, updater and subsequent render are separate entries.

The ticket directory `ttmp/2026/12/13/PATCHOS-034--persistent-wasm-sessions-for-the-patchos-desktop` contains the reproducible evidence. Each Chrome script takes the installed Playwright module path as its first argument and uses the Chrome channel.

- From `workbench` run `01-boundary.cjs` for structured clone and effect order, and `07-cost.cjs` for the phase timings.
- From the repository root run `02-desktop.cjs` for independent instances, reload and storage. Its first click wait includes launcher readiness and Playwright overhead.
- `03-profile.cjs` and `04-service.cjs` cover recording, source correspondence, debugger pause and continuation.
- `05-lab.cjs` and `06-agent.cjs` cover policy simulation, installation and the agent workflow. Their screenshots use temporary browser profiles.

The measurements establish that compiled applications preserve the tested interactions. They do not establish that general dynamic WebAssembly is faster than an interpreter or a browser's native JavaScript implementation. Each imported operation has a cost. The next experiment needs the same program and input, separate measurements for the checked arithmetic path and the dynamic path, and a view of the instructions selected by the actual compiler.
