---
title: "PATCHOS-027 – How PatchOS compiles and debugs its own applications"
aliases: ["PatchOS workstation release", "PATCHOS-027 report", "PatchOS application and service runtime"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: "b273e30fdcf2ab7f04e5541b72886f2b8c535485"
tickets: [PATCHOS-023, PATCHOS-024, PATCHOS-025, PATCHOS-026, PATCHOS-027]
tags: [project, project-report, patchos, compiler-toolkit, javascript, audio, debugging]
---

# How PatchOS compiles and debugs its own applications

I saved a dot in Paint and closed the window. In Terminal I ran `pictures`. The response said that my workspace contained one image, 11,561 bytes long. In System Inspector the request took 3,118.10 milliseconds. The operation that read the directory took 0.20 milliseconds.

Where did the other three seconds go? I had stopped the program five times to examine it. Each stop occurred in a function running in a background service. While that function was waiting, the inspector continued to draw its window, read telemetry and accept instructions. The inspector itself was a program compiled by the same JavaScript compiler as the function I was examining.

This experiment gives us a way to study what PatchOS implements. PatchOS is a browser application that supplies windows, a filesystem, audio processing and a set of services to programs defined by the user. Its compiler turns JavaScript into instructions that can travel with an application. Its runtime associates each executing application with an owner, a set of permissions and a lifetime. Its debugger can stop an asynchronous computation while the rest of the desktop continues to run.

![The selected directory request and its parent. Both belong to root −15. Each call has a different owner.](_assets/patchos-027-child.png)

*Figure 1. The selected request is 59. Its parent is 54. The numbers next to queued, dispatch and reply identify individual entries in the event log. We will use these three sets of numbers to reconstruct the calculation.*

> [!summary] Reading the implementation
> The [live workstation](https://site.slop.yolo.scapegoat.dev/patchos/) runs the compiler, applications and services in the browser. [Pull request 1](https://github.com/wesen/2026-12-13--pulse-ir/pull/1) merged the 26 commits that completed the application migration. Source links in this chapter select revision [b273e30](https://github.com/wesen/2026-12-13--pulse-ir/tree/b273e30fdcf2ab7f04e5541b72886f2b8c535485). Figures 1, 2 and 3 come from one run of the standalone HTML in a fresh Chrome profile. Other figures document separate experiments.

## 1. Reproduce the observation

The program we are about to inspect has one input that matters for this experiment, the set of files visible to its owner. A fresh workspace has a few initial entries. Adding one image lets us predict a change in the result without relying on any particular sample directory. Use a fresh browser profile if you want to compare counts directly. The hosted site and a local file can have different stored workspaces.

1. Open **Paint**, click once on the canvas and choose **Save PNG**. Write down the byte count and close Paint.
2. Open **Terminal**, then **System Inspector**. Enable **Capture bodies**. The inspector retains the arguments and replies for subsequent calls, subject to its memory limits. Use sample documents for this experiment.
3. Under **Debug**, attach to **Picture Summary**. Return to Terminal and click the lowercase **pictures** button. Leave **Pictures · pipe** for the second experiment.
4. Return to Inspector and press **Step** until line 13 of `Pictures.js` is selected. Read the variables in **Locals**. Choose **Previous** once and then **Latest**. Finally choose **Continue**.
5. Under **Requests**, filter by `files.list`, select the call from `service:pictures` and choose **Trace root**. Clear the text filter so both calls are visible. Select the parent and open **Reply**. Compare its byte count with the one Paint reported. Detach the debugger, stop capture and clear the recorded bodies when finished.

The request numbers depend on what else ran. The relationships are reproducible. A request sent by Terminal calls a method named `summarize`. That method issues a second request to list files. The second request names the first as its parent. The owner changes between those calls, but the root identifier stays the same.

## 2. The three programs involved in one command

Start with the smallest piece of application code in the experiment. The following is the complete [Picture Summary module](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Pictures.js). It has a module variable, an ordinary helper and an exported asynchronous function.

```js
let requests = 0
function totals(images) {
  const count = images.length
  const bytes = images.reduce((sum, row) => sum + row.size, 0)
  return { count, bytes }
}

export async function summarize(input, os) {
  const serial = ++requests
  const listing = await os.call('files', 'list', { all: true })
  const images = listing.rows.filter((row) => row.mime.startsWith('image/'))
  const result = totals(images)
  return { serial, ...result }
}
```

Each row contains file metadata. A file has a MIME type such as `image/png` and a size derived from the stored blob. Summing these sizes answers a question about encoded files. The function never opens a PNG, decodes a pixel or reads an audio sample. Its cost depends on the number of directory entries and the metadata returned. The service asks for all visible entries in one response. A large directory would make pagination a useful improvement.

The variable `requests` belongs to the loaded module. Opening Terminal twice does not initialize it twice. Stopping the service and starting another instance does. The variable also increments *before* the first await. If two callers overlap, the serial numbers describe the order in which the calls began. A rejected call can consume a number.

The second program is [Terminal](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Terminal.jsx). Its `run` function recognizes the command and executes `await os.call('pictures', 'summarize')`. Terminal supplies the first name, `pictures`, in its package definition. The host resolves that name to a particular grant when it starts Terminal. A **grant** is an object maintained by the host that associates an owner, a destination and an allowed set of methods. The application gets the ability to call through an alias. The host keeps the grant object.

The third program is [System Inspector](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Inspect.jsx). It observes the first two through a telemetry subscription and issues debugger commands through another grant. A call from the inspector to the debugger has its own request number. Those commands can appear between the events for the two calls we are studying. They do not become children of the computation being observed.

### A service is an application with an exported method

The [service declaration](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/examples.ts) tells PatchOS which module to run and what other services it may use. The builder receives the source map `files` separately. In this application the map has a single key, `Pictures.js`.

```js
const { app } = PatchSDK
publish(app("local.pictures").debug().title("Picture Summary")
  .require("files", {
    iface: "directory/1", source: "builtin:files", rights: ["list"]
  })
  .service("pictures", {
    entry: "Pictures.js", files, methods: ["summarize"]
  }).build())
```

The declaration contains two independent decisions. The service imports `list` from the built-in directory service. It exports `summarize` to its clients. The [Terminal declaration](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/desktop-apps.ts) requests the latter using `source: "service:pictures"` and `rights: ["summarize"]`. Terminal also has file permissions for its other commands. The service uses its own directory grant for the calculation. Giving the caller a narrower directory view would not automatically restrict what a separately authorized service can read.

This distinction matters when designing a service that returns sensitive data. Picture Summary deliberately returns an aggregate over the directory visible to the service. An application that should operate only on the caller's selection could instead accept the selected metadata as input. The two APIs answer different questions about whose files are being counted.

## 3. From an editable project to a running application

The declaration above contains a call to `publish`. Running that declaration constructs a package. Running the package executes a different program. Keeping these operations separate lets the desktop show a permission request, store a package and inspect its instructions before creating a component or registering a service.

A **project** contains the outer JavaScript builder and a map of named sources. A **package** is the serializable result of building that project. Its manifest contains the application ID, version, imports and window or service declarations. Its program table contains named objects with a dialect and a payload called `wire`. A **dialect** identifies the rules that give a program its meaning. For example, `ctk-js/1` identifies a JavaScript executable, `score/1` describes the generation of musical events and `brush/1` describes a pixel calculation.

The compiler used for application JavaScript is part of the compiler-toolkit repository, abbreviated CTK. An intermediate representation, or IR, is a structured form of a program that a compiler or interpreter can process. PatchOS uses several such forms. It stores the CTK JavaScript bytecode with the package. When the program starts, the host translates that bytecode into CTK's `ign` IR for execution. A separate compiler produces WebAssembly for the audio and brush programs discussed later.

```mermaid
flowchart TD
  A["Builder source and named files"] --> B["Author worker runs the builder"]
  B --> C["Manifest, models and program declarations"]
  C --> D["JSX worker transforms each JavaScript entry"]
  D --> E["CTK bytecode, source positions and module bindings"]
  E --> F["Verified application package"]
  F --> G["Review and register a generation"]
  F --> H["Review a temporary preview"]
  G --> I["Allocate an owner and resolve grants"]
  H --> I
  I --> J["Window model and ui.mount"]
  I --> K["Headless service entry"]
  J --> L["CTK module session for React"]
  K --> M["CTK module session with named exports"]
```

*The two lower paths describe JavaScript packages. A declarative View program has its own worker execution path. A headless service has no window and therefore sends no mount request.*

### How the browser builds the package

The [author worker](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/author.worker.ts) supplies `PatchSDK`, a callback that accepts one published result, and the frozen file table. In [author](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/runtime.ts) the host starts the worker, waits for the package, records the original builder text and terminates the worker. For a named project it checks that the supplied files appear with their original contents in the returned program sources. This check catches a particular editing mistake. A developer can create a file in the tree and then forget to pass the file table to the entry declaration.

The [JSX compiler](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/jsx.ts) transforms each source file with Sucrase. JSX is the syntax that lets an author write a React element as `<button>Send</button>` inside JavaScript. The transformation converts those elements into ordinary calls. A single script goes to CTK's `compileSource`. A project with an entry and files goes to `compileModules`. The latter has to preserve the relationship between an imported name and the binding exported by another file. Each path produces an executable with functions, instructions and source positions.

There is an important difference between authoring and importing. Importing an application supplied as JSON should not require executing the outer builder to learn what that builder claims it produced. [checkPackage](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/runtime.ts) verifies the package structure and recompiles each embedded JavaScript program from its own source. It compares the encoded result with the supplied executable. Changing only the instructions while keeping the source unchanged causes the comparison to fail.

What does this comparison establish? It establishes agreement between the included executable and the current compiler applied to the included program source. It cannot establish that the author was trustworthy, that the outer builder would reproduce every manifest field, or that running the component is safe. It also ties the saved bytecode to the compiler version. A compiler upgrade can require rebuilding a saved application.

### Why the serialized program is so large

The [encoder](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/bytecode.ts) stores each instruction as an array with six fields. The first two are its offset and size in the bytecode address space. The other fields identify the opcode, operand scale, operands and symbols. The compiler's opcode table supplies the human-readable instruction name on decode. The position table stores triples of instruction offset, transformed source position and line number. File-qualified function identities distinguish two handlers that happen to have the same name.

Module import and export maps become ordered arrays of entries for JSON transport. Order matters here because the runtime assigns meaning to binding positions. The decoder reconstructs those maps when it links the program. The package also stores the original source for inspection and recompilation. In a named executable the entry text is available both in `jsx` and in the file table.

I compiled six applications twice from the reviewed revision. I held the sources constant and changed only whether the compiler inserted debugger checkpoints. I counted instructions by flattening the function code arrays, summed the instruction size fields and measured the UTF-8 length of the compact JSON for the executable. The first three numeric columns are all from the ordinary build.

| Application | Instructions | Sum of instruction sizes, bytes | Ordinary executable JSON, bytes | Debug executable JSON, bytes |
| --- | ---: | ---: | ---: | ---: |
| Counter | 200 | 414 | 7,439 | 9,063 |
| Picture Summary | 144 | 310 | 7,391 | 15,646 |
| Terminal | 1,442 | 3,103 | 59,487 | 80,542 |
| Files | 2,312 | 5,474 | 101,728 | 134,630 |
| App Studio | 3,462 | 8,068 | 147,308 | 254,249 |
| System Inspector | 11,179 | 26,200 | 469,988 | 667,474 |

Files illustrates why the unit matters. Its instruction sizes add up to 5,474 bytes. Its executable takes 101,728 bytes when serialized. Neither value measures the JavaScript heap occupied by a mounted window. The heap also contains runtime objects, React state and any inspection data the user has requested.

An earlier size check applied a 128 KiB limit to each JavaScript program. That would exclude the ordinary App Studio executable and even the instrumented version of Files. The current verifier applies the 2 MiB package budget to the complete package, including its JavaScript programs. Smaller limits remain for other program dialects and diagnostic storage. Only Terminal and Picture Summary ship with statement probes enabled. In the controlled comparison, enabling the probes added 197,486 bytes to the inspector’s executable alone.

## 4. How a program name turns into a window

The launcher can create two Counter windows from the same package. If both use a program called `@main/react`, how can one display 5 while the other displays 0? The program name selects code within a package. A launch creates new runtime state. We need to distinguish the identifiers used at each stage.

| Identifier | Example | What it selects |
| --- | --- | --- |
| Application ID | `local.counter` | A key in the registry of installed or shipped packages |
| Generation | An integer assigned by `register` | The particular package selected for a launch |
| Model window | `main` | A declared window in that package |
| Program name | `@main/react` | One entry in the bound package's program table |
| Owner ID | `28` in the Terminal trace | The lifetime charged for requests and associated grants |
| Window ID | `2` in the Terminal trace | A visible instance managed by the desktop |
| Activation ID | `2` in the service trace | One invocation inside a particular CTK runtime |

At startup [main.tsx](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/main.tsx) mounts storage, builds the shipped examples and checks locally installed packages. An installed package with the same application ID becomes the registry entry for future launches. The desktop keeps references to the original shipped objects for permission decisions. Copying a shipped ID into a newly built manifest does not transfer the shipped object's status.

The React shell keeps window geometry, focus and visibility in Redux. A separate `active` map holds working objects for each window, including the bound app, its model, the host API and its execution session. These objects contain closures and references to live resources. Keeping them out of the serializable window description also lets the shell change z-order without having to recreate an interpreter.

### Three requests during launch

Read the three handlers in [desktop.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/desktop.ts) together. A user selection becomes a `registry.launch` request. The registry resolves the application ID, compares the generation with the caller's selection, allocates a process and puts it into a temporary map keyed by owner ID. That map establishes which application the desktop is currently allowed to open.

The registry issues `desktop.openWindow` for each declared model. The desktop resolves the model within that pending launch, allocates a window ID and looks up the program whose name equals `model.view`. For a CTK JavaScript component the desktop sends the actual executable in `ui.mount`. The following shortened request shows the structure. The function array and module linkage have been omitted.

```yaml
id: 2
program: "@main/react"
executable:
  name: "@main/react"
  dialect: ctk-js/1
  wire:
    entry: Terminal.jsx
```

The UI service looks up window 2 in the active map. It checks the requested name against the bound model and compares the supplied executable with the program in that model's package. Only then does it start a session. After mounting succeeds the desktop dispatches the visible window to Redux. The registry removes the pending launch entry when its work finishes.

A declarative Counter built from **Counter · View IR** uses the other branch. The message can contain only `id` and `program: "@main/view"`. The active window already identifies the package. The service retrieves the View program and its associated Action programs from that package and starts a model worker. Seeing a short mount message in this case tells us how the receiver resolves the code. There is no global table in which every application competes for the same `@main/view` name.

A headless service supplies no window model. During allocation [startService](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/background.ts) starts the module, validates its named exports and registers methods on an endpoint such as `service:pictures`. The registry has zero windows to open. The service remains in the process list and can receive requests as soon as a client holds the appropriate grant.

### What the UI service actually executes

For a named program, [startProgram](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/ReactSession.tsx) decodes the stored module tables and supplies host libraries to a CTK `ModuleSession`. Those libraries include React and `patchos/ui`, whose exports include the source editor, listings, graph components and file widgets. A component can import a hook from React and use a shared CodeMirror view without requiring the compiler to translate the implementation of CodeMirror.

The module's default export provides the component. Single-script applications can call `publish(Component)` inside the program. This second use of the word `publish` installs a callable in the current session. The outer builder used the same word earlier to return package data to the author worker. The two callbacks have different recipients and run at different times.

The host calls `React.createElement(Component, { os, input })`. React supplies the scheduling of renders and the storage of hook state. CTK executes the application's function bodies. The browser supplies the DOM. This division of responsibility is directly observable in the Counter example.

### Reading one click in three representations

The [Counter source](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/examples.ts) passes `() => setCount(n => n + 1)` to React. There are two functions in this expression. Clicking Increment calls the outer one. The outer one supplies the inner one to React as a state updater. To find the addition, begin with the captured setter and follow the function passed as its argument.

![Counter bytecode with the setter loaded from context slot 2 and the updater closure created at offset 5.](_assets/patchos-027-counter-bytecode.png)

*Counter's second click handler has seven instructions. The labels at the left give byte offsets in that function. A label beginning with L selects the original source line.*

At offset 0 the interpreter reads context slot 2, which holds `setCount`. The next instruction checks that the binding is initialized, and `Star0` saves the value in register 0. Offset 5 constructs a closure targeting `f0`, and `Star1` saves that closure in register 1. At offset 10 the interpreter calls the setter with one argument. No instruction in this handler adds one.

![The translated ign call consumes the setter, an undefined receiver and the updater closure.](_assets/patchos-027-counter-ign.png)

*The same call in ign. The highlighted values show which earlier operations supply the three inputs to the call.*

In the translated representation `%3` is the setter, `%5` is the undefined receiver and `%4` is the closure. The operation `%6 = call %3, %5, %4` makes the dependencies explicit. Following `@f0` reveals the addition. React supplies the previous pending count when it evaluates the updater and stores the new state for the owning component. A second window has its own mounted component, so it keeps its own count.

The [listing implementation](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Data.tsx) indexes source origins and resolves closure links within a program and dialect. An offset such as 10 has meaning only after selecting a function. A captured request can contain more than one program, and those programs can have functions with identical names. The path of the program inside the request is therefore also part of the lookup.

### Which parts of a desktop application moved into CTK

One way to audit the migration is to start with [the desktop package definitions](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/desktop-apps.ts). The imports at the top load the application modules as text. The table `desktopFiles` supplies the named files to the same declarations the user opens in App Studio. An ordinary React import would have given the shell a component it could mount immediately. Loading source gives the compiler an editable program and gives System Inspector an executable whose instructions can be attributed to that program.

Consider opening a WAV from [Files](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Files.jsx). The launch identifies an entry in the workspace. [Music Player](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Music.jsx) uses `input?.id` as its initial selection. Its call to `useFiles(os)` gives it the tracks visible to its own owner. When the user presses Play, the handler reads the selected file with `files.read` and passes the returned blob and current tone to `player.play`. A file chosen directly from disk enters the same handler and skips the workspace lookup. The player's permission to read a file is exercised at the point of use. The selection by itself has no file contents.

That path gives us a useful way to classify the rest of the migration.

| Program | Code compiled with the application | Facilities supplied by the host |
| --- | --- | --- |
| [Browser](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Browser.jsx) | Address entry, navigation state, bookmark interactions | [Workspace navigation and journal operations](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/navigation.ts) |
| [Markdown and Code Editor](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Document.jsx) | Editing, saving, draft handling and close decisions, with a different mode for each manifest | [Shared text editor and preview widgets](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Widgets.tsx), file revisions and dialogs |
| [Paint](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Paint.jsx) and [Image Viewer](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Viewer.jsx) | Tool selection, stroke requests, image selection and save actions | Canvas resources, brush execution, file contents and downloads |
| [Settings](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Settings.jsx) | Choosing a theme or initiating workspace transfer | Coordinating a restore with the running desktop and persistent storage |
| [System Inspector](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Inspect.jsx) | Selection, filtering, presentation and debug commands | Recording events, resolving grants and controlling another process |

This also explains the relevance of the compiler's [server-side React work](https://github.com/go-go-golems/compiler-toolkit/pull/88). A `renderToString` benchmark can finish once it has constructed a string. An interactive component must keep a state setter valid after the initial render, invoke it during future events and accept host objects such as an editor or a file. The pinned compiler includes that optimization work. The workstation uses CTK's host interpreter for these components. A speedup in a closed server rendering test cannot predict the latency of the click we just traced.

## 5. How a request crosses an ownership boundary

We can now explain Figure 1 precisely. An application **owner** is a record in the browser's [kernel](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/os/kernel.ts). It has a numeric ID, a queue, a credit balance and a live flag. A **request** is one operation submitted against a grant. A **root** identifies a related set of operations and carries the amount of work those operations can still submit. A **parent request** identifies the specific operation that caused a child call.

In the recorded interaction Terminal already had a grant to call `service:pictures.summarize`. Its command handler was running in an asynchronous activation. The session found that activation's current turn, the host record containing the owner, root, depth and cancellation signal. The negative root number in the screenshot comes from [newTurn](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/runtime.ts), which decrements a counter when an application initiates work. The broker allocates positive request numbers independently.

```mermaid
sequenceDiagram
    participant T as Terminal PID 28
    participant B as Broker
    participant P as Picture Summary PID 7
    participant F as File service
    T->>B: pictures.summarize, root -15
    B->>P: Dispatch request 54
    P->>B: files.list, parent 54, root -15
    B->>F: Dispatch request 59 for PID 7
    F-->>B: Six metadata rows
    B-->>P: Resolve request 59
    P->>P: Select the PNG and sum its bytes
    P-->>B: Serial 1, count 1, bytes 11561
    B-->>T: Resolve request 54
```

*The arrows show logical delivery. The broker schedules JavaScript callbacks inside the desktop. The service endpoints in this diagram do not require separate browser processes or network connections.*

### What the broker checks

[connect](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/runtime.ts) converts the manifest's import declarations into an owner-specific table of grants. When an application calls `os.call`, the session checks the alias and requested method. The broker then validates the actual grant, the owner, the method, the parent context and the remaining budgets. This second check matters because possession of a JavaScript reference to an old grant cannot establish that the grant is still valid.

An accepted request gets a structured clone of its input and enters its owner's queue. The scheduler visits owner queues in rotation. When it dispatches a job it checks the grant again, resolves the endpoint method and runs it. A promise carries the reply back to the waiting caller. Each job records its phases and removes its timer and cancellation listener when it completes.

The following pseudocode isolates the change of owner at service entry. The implementation also checks the exported method and manages the pending-call count.

```text
on dispatch of request 54
    receiver = the running Picture Summary instance
    inherited = copy the host context of request 54
    inherited.owner = receiver.owner
    enter the exported function with inherited as its initial turn
    give the function the application input and a bound call method
    clear the temporary entry context after invocation returns

when that function calls files.list
    resolve the files grant held by the receiver
    allocate request 59 with parent 54
    preserve the shared root and increase the depth
    charge the receiver for the new request
```

Replacing the owner field is only part of the operation. The copy is shallow, so the root object and its remaining budget are shared. Creating a fresh budget at every service entry would let two cooperating services call each other repeatedly while staying within each individual budget. Carrying the root between owners bounds the whole chain. Charging the new owner separately also lets the scheduler account for the work that service initiates.

The request record therefore has several useful answers to the question “who called?”. Request 59 was sent from the endpoint `service:pictures` to `files.list`. The grant was held by `local.pictures`, PID 7. Its immediate cause was request 54, owned by `local.terminal`, PID 28. Both belong to root −15. A trace that displayed only one application name would lose information needed to explain the directory scope.

### Why the parent survives an await

The host variable that supplies the inbound context is valid during initial entry. The function can return a pending promise almost immediately. Leaving a single process-wide variable set until the promise settles would let an unrelated call overwrite the context while the first call is suspended.

CTK reports four events for an asynchronous invocation. [The host runtime](https://github.com/go-go-golems/compiler-toolkit/blob/d15191e4e420bc666db0993eaec32fa7a174e94a/apps/js/src/runtime.ts) identifies the invocation with an activation object. PatchOS uses a map of running activation IDs and a weak map keyed by suspended activation objects.

| Event | What the session does with the turn |
| --- | --- |
| `enter` | Inherit from the running parent, the inbound service context or a newly initiated action. |
| `suspend` | Remove the running entry and associate the turn with the suspended activation. |
| `resume` | Recover the saved turn and put it back in the running map. |
| `leave` | Remove the association and record whether the function returned or threw. |

The activation carries enough information to resume the JavaScript computation. The turn carries the authority and accounting of its service work. Losing the first would lose local variables. Losing the second could allow a resumed operation to start a new budget or appear under the wrong request. The [session implementation](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/ReactSession.tsx) maintains both associations even when the debugger is off.

One detail makes **Live UI → Activity** useful here. The session supplies an `onRequest` callback in the trusted host context. The broker calls it when it allocates the request number. The activation log can therefore link to the exact request, even when the same function issues two calls with identical input. Inferring that link by comparing names and timestamps would be ambiguous.

## 6. Account for the three seconds

Return to the handler we stopped in the first experiment. Suppose that `listing` contains six entries and `images` contains one. On which line can we first inspect both the image count and the computed byte total? Line 12 calls `totals` and initializes `result`. A stop at the beginning of line 12 is too early. The next statement begins on line 13.

![Picture Summary stopped before returning. The locals show a directory page, a selection of one image and its byte count.](_assets/patchos-027-step.png)

*Figure 2. PID 7, activation 2, immediately before the return. The highlighted line describes what the program will execute next. The values on the right describe the work already completed.*

Here is the sequence of stops for that activation. The distinction between “bound” and “about to be bound” matters when deciding whether a bad value was produced locally or received in a reply.

| Stop | Statement about to execute | What we can establish at this point |
| ---: | --- | --- |
| 9 | Increment `requests` | The handler has received its parameters. |
| 10 | Await the directory listing | `serial` is 1. This invocation has already changed module state. |
| 11 | Filter the rows | `listing.rows` contains six entries. A null cursor indicates the end of this listing. |
| 12 | Call `totals` | `images` contains one element. The other five entries have been excluded. |
| 13 | Return the reply | `result.count` is 1 and `result.bytes` is 11,561. |

The helper ran between the fourth and fifth stops. Its lines 3, 4 and 5 appear in the history, yet Step did not interrupt the helper. The checkpoint pass chooses where the debugger can pause execution.

### How the compiler creates a place to pause

[The checkpoint pass](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/checkpoints.ts) parses the JavaScript that remains after the JSX transformation. It walks the direct statements of each eligible function body. It knows the parameter names and adds local bindings as it passes their declarations. For the first eligible statement on a given line it inserts a call immediately before the statement, on the same line. This preserves the line numbers used to display the original file. Inserted text can move columns.

Here is a formatted version of the insertion at the last stop. The actual insertion occupies part of one line.

```js
if (__patchTrace.enabled) {
  await __patchTrace.hit(
    ["Pictures.js", 13, "summarize", true],
    { input, os, serial, listing, images, result }
  )
}
return { serial, ...result }
```

A synchronous function such as `totals` gets a call without `await`. It records what happened and returns its value immediately. Adding an await there would change its contract with callers. Expression-bodied arrows, generators and directive prologues receive no such stops. The pass does not split an expression or step through each statement inside a loop body. When investigating a compound expression, giving the intermediate result a name on a separate line makes both the position and the value available.

At runtime [the recorder](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/debug.ts) copies scalar values, reports arrays by length and reads the property descriptors of ordinary objects. An accessor is labeled `accessor`. Asking a getter to compute a value during debugging could itself change application state. Nested objects are summarized, so a frame can establish the number of rows without retaining the directory or every React object reachable through a parameter.

The recorder keeps two independent pieces of state. One tells it whether to stop at the next eligible asynchronous call. The other holds the function that will resolve the promise for the current stop. **Step** arms the next stop and resolves the current one. **Continue** disarms and resolves. **Previous** moves the inspector's selection to a recorded frame. Moving that selection back across line 9 leaves `requests` at 1. Repeating a write would require issuing another request.

There is a subtle interaction with timeouts. A request normally has five seconds to finish under [the kernel policy](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/os/kernel.ts). The debugger may need minutes. When the recorder actually blocks, it obtains a release function from `turn.holdDeadline()`. The kernel deducts the elapsed portion of the timeout, holds the parent deadline recursively and counts concurrent holds. On the last release it arms the remaining duration. Closing the debugger releases its waiter. This is why stopping a service can leave the caller pending while other desktop operations continue. A message body has no method for stopping that clock.

### Three intervals with different endpoints

![The outer reply shows serial 1, count 1 and bytes 11561. The directory request is visible in the same trace.](_assets/patchos-027-reply.png)

*Figure 3. Request 54 has completed. Its reply is small because the service reduced the file list before crossing back into Terminal.*

The request number, event sequence and service serial are three different counters. The serial is part of the application's result. One request number groups all phases of a call. The event sequence orders individual observations across the broker, including activity unrelated to this command.

| Request | Caller → method | Queued | Dispatched | Replied | Dispatch to reply |
| ---: | --- | ---: | ---: | ---: | ---: |
| 54 | Terminal → `pictures.summarize` | 67 | 68 | 90 | 3,118.10 ms |
| 59 | Picture Summary → `files.list` | 77 | 79 | 80 | 0.20 ms |

Read down the dispatch column and back up the reply column. The child finished inside the parent's interval. Adding the two durations would count the directory call twice. The gap between sequence 77 and 79 tells us that another event was recorded. It tells us nothing about the duration of that event.

The activation record for `summarize` divided its own lifetime into **2.30 ms active** and **3,114.70 ms suspended**. Together these give 3,117.00 ms. The broker measured 1.10 ms more around the call. Its clock starts at dispatch and ends when the reply is recorded. The activation clock follows entry, suspension, resumption and exit from the function. These observations do not identify which operation accounts for the 1.10 ms difference.

This resolves the opening question. Nearly the entire interval was spent suspended during an interactive debugging session. Suspension also includes ordinary promise waits and the delay before a continuation runs. Active intervals can include time in nested functions. Neither clock measures CPU utilization. For a latency study, detach the debugger and repeat the workload. For a state transition, the five stops supply information that a lower elapsed time could never give us.

### What to inspect when a second call differs

[Request capture](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/capture.ts) associates a call with the latest retained call having the same owner, sender, destination and method. **Changes** compares those exchanges. Run `pictures` a second time without touching the files. The count and byte total stay fixed. The serial advances because the same service instance handled both calls. **Trace root** instead follows one execution across methods and owners. In this experiment it joins 54 to 59. These operations answer different questions even when they start from the same row.

The recorder and request capture both have limits. The capture code describes a blob by type and size and a typed view by type and byte length. It replaces an oversized JSON preview with an omission record above the 128 KiB wire budget. The retained exchanges share a 2 MiB budget and the kernel's history limit of 2,048 entries. Inspection traffic to telemetry and `ui.inspect` is excluded. A missing body can mean capture was disabled or the entry was evicted. Start capture before reproducing the action and read the event log alongside it.

A second experiment isolates the lifetime of the module. In [the service restart test](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-027--inspection-debugging-and-process-supervision/scripts/03-service.cjs), two Terminals saw serials 1 and 2. Restarting Picture Summary changed its owner from 7 to 53. The old Terminal received `Permission denied: pictures.summarize`. A fresh Terminal received serial 1.

[The supervisor](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/supervision.ts) implements restart by stopping the selected owner and launching the application again. [Background process cleanup](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/background.ts) retires the previous endpoint and invalidates the grants targeting it. The new module initializes its own `requests`. The name `pictures` can identify the new endpoint during a fresh launch, but an existing grant cannot silently acquire authority over a replacement. That distinction is observable both in the counter and in the old client's error.

## 7. Rebuild the editor that is running the experiment

Editing the editor gives us a sharper test of package identity than changing Counter. We need to keep an old application alive, build another one with the same application ID, decide which version should open next time, and recover if the replacement is unusable. App Studio is `local.builder`. The music application called Synth Studio is `local.studio`.

### What counts as a project

[The builder service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/projects.ts) accepts a project containing the builder source in `code` and a map of relative paths to source strings in `files`. The builder describes a package. A file in the map can import another file. [App Studio's own component](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Studio.jsx) begins by importing labels from `./labels.js`. A change to that dependency changes the editor even if the component and the builder remain byte-for-byte identical.

Open **App Studio** and select its own project. Locate the caption **Project files** in `labels.js`. Change the caption to **Workspace files**, build, then preview the package. In the newly launched editor, open Counter and inspect the heading above the file list. The change belongs to the editor, so switching the project being edited leaves the new heading in place.

![App Studio preview in front of the existing editor. The new edition reads Workspace files while it edits Counter.](_assets/patchos-027-preview.png)

*Figure 4. The preview has its own window and editor state. The source shown in the foreground is the project the new editor opened. Its altered caption came from a dependency of App Studio itself.*

One useful test during development was to leave the label incomplete. The diagnostic read `labels.js · SyntaxError: Unexpected token (20:24)`. The path tells the editor which file to select. A coordinate in the combined package would require the reader to determine how the compiler had arranged all its inputs. The [editor component](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Data.tsx) also preserves an independent CodeMirror history and cursor for each visited file in the project. Undoing the last change to the labels should leave edits to the main component alone.

### Two different kinds of stale result

During live editing, compilation may finish after the source changes again. Launch may also occur after the installed application changes. These require separate decisions. Studio can decide which diagnostics belong to the text on screen. Only the desktop knows which package is currently installed.

The live build loop keeps a single in-flight request and space for one pending project. Consider typing revisions A, B and C while A is compiling. B can be replaced by C before compilation begins. Even if A compiled perfectly, its result is no longer evidence about the program open in the editor.

```text
on edit
    increment the editor version and clear the displayed bundle
    save a draft containing the complete project
    if live build is enabled, replace the pending request

in the build loop
    take the pending request and clear its slot
    await builder.build(project)
    display the result only if the version still matches
    repeat if another request arrived
```

Discarding a stale result protects the displayed program. Coalescing the pending requests bounds the amount of obsolete work waiting to run. Either measure alone leaves a problem. A queue with no version check can show the wrong diagnostic. Checking versions on an unbounded queue can make the newest edit wait through every intermediate revision.

Preview and install both pass the built package through `checkPackage` and desktop review. Preview can launch the checked candidate directly. Install changes the package selected for future launches. A generation check in [the launch service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/desktop.ts) detects a package change between selection and launch. Existing windows still have their running sessions. The [shell](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/main.tsx) retains a reference to the shipped Studio and offers it separately when the installed entry differs. This gives the user an editor with which to repair the replacement.

[The self-hosting experiment](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-026--self-hosting-multi-file-app-studio/scripts/02-studio.cjs) observed **Project files** in the original and **Workspace files** in both the preview and the installed edition. It also transferred an edited Synth Studio package to an independent offline browser profile and checked its source, executable and requested synth permission. That second check rules out an easy mistake in a same-profile demonstration. The importing editor could otherwise have been reading a draft left by the exporting editor.

The extent of self-hosting is precise. App Studio can edit, rebuild and install the application that implements its own user interface. The build worker, CTK implementation, CodeMirror integration and desktop review code are supplied by the host. Changing those parts still requires rebuilding the workstation.

## 8. When a smaller program can answer the question

Return to Terminal and run **Pictures · pipe** with the same directory selected. The earlier command asked a service to return a total. This command asks a pipeline to return rows. Compare the file names and sizes with the values summarized by the first command. With just one visible image, the size of the first row should agree with the total.

Here is the part of [Art Tools](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/views.ts) that describes the computation.

```js
const images = pipe.program("Pictures")
  .import("dir", t.cap("directory/1"), ["list"])
  .from(b => b.pages("dir", "list", { all: true, limit: 100 }))
  .filter(r => r.field("mime").startsWith("image/"))
  .map(r => ({ name: r.field("name"), bytes: r.field("size") }))
  .take(20)
  .collect({ max: 20 })
  .limits({ maxRows: 10000, maxRequests: 100, maxBytes: 65536 })
```

There is no module variable to initialize. The builder describes a sequence of operations and declares the directory method the program needs. [The runtime verifier](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/runtime.ts) checks the pipeline. [The workflow service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/workflow.ts) executes it with a delegated call from the initiating context. The earlier service acquired the directory through its own process. This difference is observable if the two callers have access to different directories.

The difference in cardinality is just as important. The service calls `files.list` with `{ all: true }` with no limit. [The list implementation](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/files.ts) uses the length of the visible row set as its default limit. That explains the null cursor in Figure 2. The pipeline requests pages of 100 entries, filters the rows and keeps at most twenty images. With twenty-one visible images and sufficient execution budget, the service would include all twenty-one in its sum while the pipeline would display only the first twenty. On a large workspace the single-call approach also requires the service to receive every visible row before it can begin summing.

### How a saved image becomes a row

The small number **11,561** measures the encoded PNG stored in the workspace. To see why that number tells us very little about the cost of painting, follow a stroke through three representations.

1. [The brush compiler](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/brush.ts) builds a CTK Mid function named `pixel`. Its inputs include position relative to the brush center, radius, pressure, opacity and color. It returns four floating-point channels. The compiler verifies single assignment and Mid structure, then emits a WebAssembly module exporting the function.
2. [The drawing service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/graphics.ts) calls that function over a square to create an RGBA bitmap. It reuses the bitmap during the stroke. Before modifying a tile for the first time in that stroke, it copies the original pixels. Undo exchanges the saved pixels with the current pixels. The pixels it just removed are now available for redo.
3. [Paint](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/Paint.jsx) encodes the image for saving. [The file service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/files.ts) tracks its content revision. The listing exposes metadata such as MIME type and byte length, which lets the two programs perform their queries without decoding pixels.

For a 960 × 600 layer at four bytes per pixel, a full copy costs 2,304,000 bytes. The maximum supported brush radius gives the tile side of 64 pixels. One full interior tile therefore costs 64 × 64 × 4 = 16,384 bytes. A small mark can touch several tiles near a boundary. The memory cost depends on how many different tiles it touches, even when it revisits the same spot thousands of times. These calculations cover the pixel buffers alone.

The release experiment sampled the center of a stroke as `[40, 91, 205, 255]`. Undo restored alpha to 0. Redo brought it back to 255. Then a second Paint window saved a new content revision. The first window supplied its previous `expectedRev` and got **Conflict · save a copy or reload**. Undo handles changes to a window's private pixels. The revision check handles competing writes to a shared file.

For moving the whole workspace, [the archive writer](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/archive.ts) records a four-byte manifest length, a UTF-8 manifest and the distinct blobs. Each file refers to its content by SHA-256 digest. Two separate file entries can share the same bytes while retaining separate names and revisions. The manifest also carries installed packages, saved records and theme. Exporting a single application in Studio has a different purpose. It lets a second user examine and install one project without receiving the rest of the workspace.

## 9. From a pitch edit to one block of audio

Synth Studio combines three kinds of computation in one window. A React component handles edits and user gestures. A score program decides which notes to emit and when. A Pulse program processes samples. Each has a different unit of work. Changing a pitch, scheduling a note and calculating a sample require different evidence that the program is correct.

![Synth Studio playing with sixteen independently editable gates and MIDI pitches. The first statistics update has yet to arrive.](_assets/patchos-027-playback.png)

*Figure 5. The button above a pitch enables the step. The numeric field changes its pitch. In this capture the transport has entered Playing and the scope still shows zero blocks. The transport label alone cannot establish that a block of sound reached the output.*

### Calculate one note by hand

[The component](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/examples.ts) stores each step as an ID, a MIDI pitch and an enabled flag. Pressing Play supplies `os.program("line")`, the current notes, waveform, tone and tempo to the audio capability. The [score definition](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/apps/views.ts) iterates over sixteen positions. A disabled step emits nothing and still occupies time. An enabled step at zero-based index `i` emits a note at `i × 240` ticks for 210 ticks.

Set the tempo to 120 beats per minute and the fifth step to MIDI 69. Enable the step and press Play. The score specifies 480 ticks per beat and 3,840 ticks per loop. We can predict the schedule before running the synthesizer.

```text
seconds per beat     = 60 / 120                         = 0.5
loop duration        = 3840 / 480 × 0.5                 = 4 seconds
fifth step onset     = (4 × 240) / 480 × 0.5           = 1 second
note duration        = 210 / 480 × 0.5                  = 0.21875 seconds
oscillator frequency = 440 × 2 ^ ((69 − 69) / 12)       = 440 Hz
```

[The instrument service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/instrument.ts) verifies score parameters and indices, evaluates the score and expresses event position and duration as fractions of a loop. The fifth step starts one quarter of the way through the loop. Increasing the tempo reduces its time in seconds without changing that fraction. The [timing fixture](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/check.ts) exercises the schedule independently of the browser's sound device.

A change to a gate or waveform takes effect when the component submits another score. Tone can be adjusted during playback. Its handler sends `setParam`. The service updates the owner's saved value and passes the change to both a pending player and the active player when present. The worklet writes the control into the module's memory at a block boundary.

### How to read a profile

IR Studio gives us a repeatable signal for examining the effect independently of the score. The compiler service supplies 48,000 samples of a 440 Hz sine with amplitude 0.5 at 48 kHz. The effect receives 128 samples per invocation. We can therefore predict 375 invocations of the entry block. A loop body executed once for each sample should run 48,000 times.

![IR Studio shows the Mid entry block at 375 runs and the sample loop at 48000. The right column links the focused value to the operations that consume it.](_assets/patchos-027-profile.png)

*Figure 6. Both counts match the calculation. This run reported a peak of 0.480 and a 180-byte Wasm artifact. The 16.10 ms number in the footer is the compilation time for this run.*

The [compile path](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/os/compile.ts) produces the executable and inspection data. For a profile, [the measurement code](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/inspection.ts) lowers the verified program again, instruments the Mid basic blocks with `profileMid`, emits a separate WebAssembly module and reads the counters after rendering. The size displayed for the original artifact and the counts collected with instrumentation describe two related builds. In particular, an instrumented run includes work performed by the counters themselves.

For an ordinary timing measurement the code warms the module, resets its memory, restores the initial values and renders complete passes. It measures the smallest observed clock increment and accumulates at least 200 such increments. If each endpoint contributes one increment of uncertainty, two increments out of 200 correspond to one percent of the interval. This addresses clock resolution. It cannot correct scheduling delays, garbage collection or competing browser activity. The elapsed time per pass includes copying samples and writing controls.

Live audio adds a deadline. At 48 kHz a 128-frame block occupies about 2.67 ms. A low average processing time over a second cannot establish that every callback finishes within its individual interval. The [AudioWorklet processor](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/pulse/processor.worklet.mjs) checks for an import-free module with a 65,536-byte memory and a `process` export. Its memory convention is small enough to inspect directly.

| Location | Meaning during one call |
| --- | --- |
| Float32 indices 0 through 127 | Input samples copied from the source, or zero when the input is absent |
| Float32 indices 128 through 255 | Output cleared before invoking `process`, then read by the worklet |
| Control byte offset divided by four | Float32 index for the current parameter value |

The worklet counts processed blocks, clips, non-finite outputs and traps. It substitutes zero for invalid samples and clamps the output to the audio range. A trap stops further calls to that processor and reports the error. This is evidence about the live path. The offline exercise, the live transport test and listening to the physical output each test a different part of the system. The browser release test checked the transport transitions. It did not evaluate a loudspeaker or assess sound quality.

### Why a late Play cannot undo Stop

Compiling the effect and starting a player both take time. Imagine pressing Stop between those two operations. The component increments a transport token and accepts status updates only from the current token. That prevents an old reply from changing the label back to Playing. By itself it would still allow a late player to produce sound.

The audio service keeps a separate serial per owner. Stop increments it and stops pending and active players. Play remembers the serial it acquired, checks it after compilation and checks again after startup. A superseded operation can no longer promote its player to the active slot. This is the same distinction we encountered in App Studio. A check at the point of display protects what the user sees. A check at the point of resource ownership protects what the system does.

## 10. What ships and what runs in the browser

To build this revision, start with [the merged source](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/README.md) and use Git, Node 24 and pnpm 10. The submodule records the [compiler revision](https://github.com/go-go-golems/compiler-toolkit/tree/d15191e4e420bc666db0993eaec32fa7a174e94a) used by the workstation. Run these commands from the repository root.

```sh
git submodule update --init compiler-toolkit
cd workbench
pnpm install --frozen-lockfile
pnpm typecheck
pnpm check:workstation
pnpm workstation
```

Open `workbench/workstation/dist/patchos.html`. The older desktop also generates a file called `patchos.html` under `workbench/dist`. Using the workstation path matters when reproducing the inspector steps. The standalone file used for Figures 1 through 3 measured 2,269,069 bytes.

[The build script](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/workstation/build.mjs) supplies the desktop entry, style sheet, inspectable sources and worker entries to [the document builder](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/workbench/document.mjs). The resulting page carries the code required to compile a project, execute it, draw the desktop and start the audio processor. Slop serves the hosted build as two files, an application manifest and HTML. The release used `slop --server yolo push dist/workstation-slop --store patchos-app` from `workbench`. Slop reported snapshot 4, revision 8.

In a clean guest session on [the hosted workstation](https://site.slop.yolo.scapegoat.dev/patchos/), launching Browser produced request 30 from `desktop` to `ui.mount` with parent 29. The inspector resolved `local.browser`, `@main/react` and the executable compiled from `Browser.jsx`. This observation tests both the deployed artifact and the distinction between a program name in a message and the object resolved by the receiver. The numeric identifiers belong to this particular guest session.

The site does not require a server-side actor to implement the directory, UI or audio services. Files and installed applications live in the browser's storage for that origin. Export the workspace explicitly to move it to a different origin or browser profile. A guest opening the same site in another profile gets a separate workspace.

### Which conclusions the experiments support

PatchOS implements application identity, launch, message dispatch, scoped grants, retained service state, supervision and cooperative debugging inside one browser application. Each of those claims has a visible consequence. A service serial survives its first caller. An old grant fails after restart. A debugger holds the active request deadline. A replacement editor can coexist with the editor that compiled it.

The browser still supplies the execution environment. CTK JavaScript components can reach host objects, and synchronous code can occupy the main thread. Use trusted application code. Capability checks govern calls through the broker. They do not isolate arbitrary JavaScript from the host. The debugger can suspend only at the instrumented asynchronous positions described above. The release checks also leave independent developer acceptance and a complete handbook walkthrough open. Those would tell us how well someone unfamiliar with the implementation can use the public interface.

The opening experiment can now be read in both directions. Starting at the source, we can predict when the directory call will appear, which process will issue it and which local values will exist at the return statement. Starting with the returned 11,561 bytes, we can identify the stored file, the reply containing its metadata, the activation that summed it and the Terminal action that requested it. The shared root, the change of owner and the two clocks each supply a necessary part of that explanation.

## Further reading and reproducible experiments

The earlier reports [[PROJECT REPORT - PATCHOS-022 How message passing works in PatchOS - A Technical Deep Dive|How message passing works in PatchOS]] and [[PROJECT REPORT - PATCHOS-023 Following an asynchronous application from JSX to a file service - A Technical Deep Dive|Following an asynchronous application from JSX to a file service]] develop the broker and compiler interfaces in more detail.

| Question | Implementation record |
| --- | --- |
| How did Browser, Music Player, Files and Markdown move into packages? | [PATCHOS-024 migration diary](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-024--migrate-workstation-applications-to-ctk-js/log/01-implementation-diary.md) |
| Which responsibilities remained in the host after moving Paint, Terminal and Settings? | [PATCHOS-025 graphics and desktop diary](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-025--desktop-graphics-terminal-and-settings-in-ctk-js/log/01-implementation-diary.md) |
| How were imported files, replacement and offline transfer tested? | [PATCHOS-026 editor diary](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-026--self-hosting-multi-file-app-studio/log/01-implementation-diary.md) |
| How were probes, supervision and the public artifact checked? | [PATCHOS-027 debugging and release diary](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-027--inspection-debugging-and-process-supervision/log/01-implementation-diary.md) |

The browser experiments are short enough to read alongside the source. Start with [stepping the service](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-027--inspection-debugging-and-process-supervision/scripts/04-step.cjs), then [a stroke, conflicting save and audio transport](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-027--inspection-debugging-and-process-supervision/scripts/05-release.cjs). The [Signal Probe experiment](https://github.com/wesen/2026-12-13--pulse-ir/blob/b273e30fdcf2ab7f04e5541b72886f2b8c535485/ttmp/2026/12/12/PATCHOS-027--inspection-debugging-and-process-supervision/scripts/06-public-sdk.cjs) follows a separate application through an asynchronous exception. It provides a useful exercise for the reader. Find the last successful reply and the first activation that reports a throw, then explain how both can belong to the same action.
