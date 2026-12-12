---
title: "PATCHOS-022 – How message passing works in PatchOS"
aliases:
  - PatchOS message passing
  - The PatchOS kernel and the CTK React runtime
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: 6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0
tickets: [PATCHOS-022]
tags: [project-report, patchos, typescript, browser, compiler-toolkit, ipc]
status: active
---

# How message passing works in PatchOS

Open Synth Studio, change the first note to MIDI 48 and press Play. The component asks a service called `synth` to play a score, a program that specifies when each note should sound. That service asks a second service called `compiler` to compile an audio effect. The two calls have different senders and the same owner. Understanding why both facts are true explains much of the design of PatchOS.

The core is a TypeScript object called `Kernel`. It keeps track of which application may call which operation, queues work for each application, and resolves a Promise when an operation finishes. The workstation creates a shared instance called `broker`. A service is a table of operations registered on that instance. A process, in the vocabulary of this kernel, starts with an identity that owns permissions, a queue and a budget. The process identifier (PID) displayed by System Inspector is this owner’s number. Several owners can execute on the same browser thread.

> [!summary]
> Start with [Kernel.send](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts#L222-L295) and [Kernel.schedule](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts#L296-L325). These two methods explain how a request becomes a call and how its result reaches the caller.
>
> [connect](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L106-L143) explains where permission comes from. [Synth Studio](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/apps/examples.ts#L118-L161) and [the audio service](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/instrument.ts#L131-L189) show both sides of a real call.
>
> The Compiler Toolkit (CTK) translates the application’s JavaScript for execution. The broker determines which services the application can call through the OS API. Web Workers and the audio worklet have their own message transports.

This report follows the [workstation at revision 6ecc332](https://github.com/wesen/2026-12-13--pulse-ir/tree/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation). The checkout is `/home/manuel/code/wesen/2026-12-13--pulse-ir`. File paths below are relative to `workbench/`.

## 1. Read one request before reading the kernel

The following capture comes from an offline Chrome session. The sequencer had sixteen steps. We changed the first pitch, selected the square waveform, enabled step four and pressed Play. The Inspector recorded the score program and its input values together. This matters when debugging. The program says to read a pitch from the current row. The argument determines which pitch that row contains.

![System Inspector shows the Play call from local.studio, its owner, the instructions of the embedded score and the subsequent compiler request.](_assets/patchos-022-score.png)

The left column contains the following sequence, in chronological order. These are actual request numbers from the figure. They will differ on another run.

| Request | Immediate sender | Destination and method | PID charged | What the call does |
| ---: | --- | --- | ---: | --- |
| 55 | `launcher` | `registry.launch` | 1 | Resolve the selected application and allocate its owner. |
| 59 | `registry` | `desktop.openWindow` | 1 | Create a window for the new owner. |
| 60 | `desktop` | `ui.mount` | 1 | Mount the program bound to that window. |
| 61 | `local.studio` | `synth.scope` | 57 | Ask for a handle to the scope stream. |
| 63 | `local.studio` | `synth.play` | 57 | Start a voice with the supplied score and parameters. |
| 65 | `synth` | `compiler.compile` | 57 | Compile the Pulse effect for that voice. |

The first three calls use desktop grants. PID 1 is the desktop owner. During request 55 the registry allocates PID 57 for the application. A window can therefore belong to PID 57 while the request that creates it is charged to PID 1. When the component later calls a service through its own API, that call uses PID 57's grants.

Three other identifiers appear in the selected row. Request **63** identifies one call. Root **−7** groups that call with work descended from it. Event numbers **94**, **95** and **99** put queueing, dispatch and reply in the order in which the kernel observed them. Those event numbers are global across calls. Work on the compiler request can occur between dispatch and reply of Play.

The body display is another projection of the same request. `$.score` indicates the path inside the input. The listing displays `score.emitNote` and an expression that reads `param.notes`. Select **Other fields** or **YAML** to examine the actual note arguments. The listing is generated for inspection. Editing the presentation would have no effect on the program that ran.

## 2. How the string "audio" becomes permission to send

A package can choose a local name for a service. The Synth Studio builder declares the import below. The component uses the same local name later.

```js
.require("audio", {
  iface: "synth/1",
  source: "builtin:synth",
  rights: ["scope", "play", "stop", "setParam"]
})
```

```js
const args = {
  score: os.program("line"),
  params: { notes, wave },
  tone,
  bpm
}
os.call("audio", "play", args)
```

There are two lookups here. `os.program("line")` retrieves a copy of a named resource in the mounted package. It returns the Score program. `os.call("audio", …)` looks up a service grant. The string `audio` belongs to the application's namespace. The target `synth` belongs to the kernel's endpoint namespace.

A **grant** is a kernel-owned record authorizing an owner to call particular methods of an endpoint. The application cannot acquire that record merely by guessing an integer or passing the string `"synth"`. During package verification the workstation checks that the requested public service and methods exist. When the user allows the launch, [allocate](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/main.tsx#L284-L317) calls [connect](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L106-L143), which creates an owner and puts the grants in a private map keyed by alias.

```text
owner 57      local.studio
  import      audio
  target      synth
  methods     scope, play, stop, setParam
  lifetime    until revocation or destruction of the owner
```

The application receives functions closed over that map. On every call the runtime looks up the alias and checks the method. The kernel then checks that the actual grant object is among its grants and remains valid. A grant derived from another grant must have the same owner and destination and can only narrow the permitted methods. Revoking the parent invalidates the derived grants as well.

A separate mechanism explains why the compiler can run. The trusted audio service uses the kernel to obtain a grant for `compiler.compile` owned by the same process. It keeps that grant in the voice record. The package's alias map still contains only `audio`. Calling `os.call("compiler", "compile", …)` from the component would fail the alias lookup. A nested service request and a grant derived by narrowing another grant are different operations.

## 3. The request algorithm

The service registration code in [runtime.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L72-L99) turns a method table into a kernel endpoint. Each entry has a predicate called `check` and an implementation called `run`. The workstation's generic registration helper checks that the input is defined. Additional checks belong to the service. For example, the score renderer checks pitch, timing, waveform and work limits. The interface name in the manifest is descriptive. It provides no automatic enforcement of a complete payload schema.

Consider what would happen if the button called the audio implementation directly. The application could start the same sound, but the audio code would have to establish the caller’s identity, handle revocation and report progress itself. Now repeat that design for files, dialogs and graphics. The shared broker puts those decisions in one place. The audio code only needs the information specific to playing a voice and the context supplied by the dispatcher.

A request is an internal job containing the grant, method, input, context and a function called `end`. The caller receives a Promise. The job retains the resolve and reject functions through `end`. That closure is how a same-thread service result gets back to exactly one caller. There is no global reply topic to subscribe to.

The following pseudocode condenses the implementation. It omits the event formatting and the special admission rule for Stop and Cancel.

```text
send(grant, method, input, parent)
    owner = grant.owner
    context = fresh request ID, abort signal and current endpoint
    context.root = parent.root if present, otherwise a new budget
    sender = parent.endpoint if present, otherwise grant.from

    check grant, owner, method, cancellation and budgets
    job.input = structuredClone(input)
    record queued
    retain job until end settles its Promise
    link parent abort and arm request timeout
    append job to owner.queue
    schedule a dispatch pass

dispatch pass
    visit each owner in turn
        take the oldest queued job, if any
        recheck the grant and validate the input
        record dispatch
        start endpoint[method].run(input, context)
        connect completion or failure to job.end
    if an owner still has queued work, schedule another pass
```

`Kernel.schedule` schedules a zero-delay timer. A pass takes at most one queued job from each owner it visits. The dispatcher starts a handler and attaches Promise continuations. It can advance while that handler awaits a file read or worker reply. A synchronous handler still occupies the browser thread until it returns.

The completion function has a `finished` guard. It clears the timer, removes the job from the pending set and any remaining queue entry, removes the parent cancellation listener, and records the outcome. On failure it aborts the request signal and rejects the Promise. A later completion cannot settle the same request twice.

### Why the scheduler separates dispatch from completion

Suppose the dispatcher waited for Play to finish before taking the next job for PID 57. Play itself is waiting for a compiler job charged to PID 57. The compiler job would remain queued behind the handler waiting for it. Starting asynchronous handlers without awaiting them inside the dispatch loop is what lets that child request run.

The resulting rule is easy to overlook. A single owner's requests begin in queue order. They can finish in any order. Code that changes a persistent record or replaces a playing voice must decide what to do with late completions.

```mermaid
sequenceDiagram
    participant A as Studio component
    participant K as Kernel
    participant S as synth.play
    participant C as compiler.compile
    participant W as Compiler worker
    A->>K: Send play for owner 57
    K->>S: Dispatch request 63
    S->>K: Send compile with context of 63
    K->>C: Dispatch request 65 for owner 57
    C->>W: postMessage with reply port
    W-->>C: Artifact on reply port
    C-->>K: Resolve compiler job
    K-->>S: Artifact
    S->>S: Check voice generation and start player
    S-->>K: Resolve play job
    K-->>A: Playing, byte count, voice ID
```

The diagram focuses on the compiler dependency. The audio service also loads its worklet module concurrently with the compiler request. The parent waits for both before it can construct the running processor.

## 4. A runnable experiment with the actual kernel

The following experiment needs only the checked-out [kernel file](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts). I ran it at the repository root with Node 24.18.0 using `node --input-type=module` and standard input. The `meter` service is an example created for this experiment. It deliberately reuses one reply object. Its first invocation waits on a Promise that the caller will release after receiving the second reply.

```js
import { Kernel } from "./workbench/os/kernel.ts"

const k = new Kernel()
const owner = k.owner("demo")
const reply = {}
let release
const gate = new Promise(resolve => { release = resolve })

k.endpoint("meter", {
  sample: {
    check: x => typeof x.value === "number",
    async run(x) {
      if (x.value === 1) await gate
      reply.value = x.value
      return reply
    }
  }
})
const grant = k.grant(owner, "demo", "meter", ["sample"])
const input = { value: 1 }
const first = k.send(grant, "sample", input)
input.value = 99
const second = await k.send(grant, "sample", { value: 2 })
console.log("second before release", second.value)
release()
console.log("first after release", (await first).value)
console.log("second after release", second.value)
console.log(k.events.map(e => [e.request, e.phase]))
```

I observed the following output. The event array has been condensed to three lines.

```text
second before release 2
first after release 1
second after release 1
[
  [3, 'queued'],   [5, 'queued'],
  [3, 'dispatch'], [5, 'dispatch'],
  [5, 'reply'],    [3, 'reply']
]
```

Three observations explain different parts of the implementation.

1. **Input is copied on submission.** We changed `input.value` from 1 to 99 before the dispatch timer fired. The first handler still saw 1 and waited on the gate. Changing the original object did not edit its queued copy.
2. **Queue order governs starts.** Both calls used the same grant. Request 3 dispatched before request 5. Request 5 replied first. The explicit gate makes the ordering reproducible without a timing guess.
3. **A same-thread result can be shared.** The second result read 2 at first. After the first handler resumed, the same result read 1. Both handlers returned the same object. `job.end` passes the result directly to the Promise resolver. There is no automatic structured clone on this return path.

For a service author the consequence is concrete. If a reply is intended to describe the state at one instant, construct a fresh value or explicitly copy the relevant state. The kernel cannot infer which service objects are meant to remain live. The capture code serializes a preview at the time of the reply, so a later mutation can also explain why a captured value differs from a retained object.

## 5. Locate the actual thread boundary

The phrase “send a message” describes several operations in this workstation. To identify which one is happening, find the receiver and the code that delivers the result.

| Operation | Where it runs | How the result arrives |
| --- | --- | --- |
| `os.call("audio", "play", args)` | The React handler and the broker run on the desktop thread. | The job resolves a Promise. |
| `broker.send(compilerGrant, "compile", input, c)` | The compiler endpoint starts on the desktop thread. | A second kernel job resolves its own Promise. |
| `call(worker, {wire, trial}, signal)` | The worker executes the Pulse compiler. | A dedicated MessagePort carries the worker reply. |
| `player.update("tone", value)` | The player posts a control update to its audio worklet. | The audio processor reads the update through its port. Audio samples travel through the Web Audio graph. |

[os/host.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/host.ts#L5-L49) creates a worker from a source blob embedded in the offline page. For each call it makes a `MessageChannel`. It retains `port1`, registers the completion handler there, and transfers `port2` to the worker with `postMessage`. [os/service.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/service.ts) receives that port and posts the value or error to it. A dedicated port per request gives each response its destination without a shared request-ID lookup inside the worker.

The audio service awaits a result from [the compiler worker](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/compiler.worker.ts). In this path the worker calls `compilePulse`. The returned artifact includes Wasm bytes. [instrument.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/instrument.ts#L131-L189) calls `WebAssembly.compile` on those bytes and supplies the module to a Player. [audio.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/audio.ts#L139-L180) constructs the audio graph. [The processor](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/pulse/processor.worklet.mjs#L1-L69) instantiates the module and runs the exported process function on audio blocks.

The distinction between control traffic and audio traffic is visible when changing Tone. The component calls `synth.setParam` through its grant. The service updates the active or pending player. The player sends a short `set` message including the voice revision. The worklet accepts the update for the matching revision. There is no broker request per sample, and a Tone change requires no recompile. Editing a note changes local React state. The next Play request contains the revised sequence.

### Who is allowed to finish a Play request?

Stop may arrive while compilation or player startup is still in progress. Cancelling the Promise alone would not prevent previously started work from installing an obsolete audio graph. The voice record in [instrument.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/instrument.ts#L113-L204) maintains a serial number. Play increments it and remembers the number it obtained. Stop advances it again and stops any pending or active player. An older Play must still match that number and have a live request signal before its candidate becomes active.

There is also a component-local transport token in [the JSX source](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/apps/examples.ts#L144-L159). It prevents an earlier completion from overwriting the current status label. The voice serial protects the audio resource. The component token protects the text the user sees. These are separate effects and can complete at different times.

## 6. Why a click sometimes produces no request

A simple diagnostic is to open Counter and press Increment. In the default Counter the callback executes `setCount(n => n + 1)`. React schedules a component update and the CTK interpreter executes the relevant functions. No application service is needed to add one to a local number. A focus change or an Inspector refresh can still produce other traffic.

Earlier PatchOS reports describe a declarative Counter whose click went through `ui.event`. Both implementations can be examined in the current workstation. App Studio includes the declarative variants under names ending in **View IR**. The following table identifies the difference at the point of mounting.

| Question | CTK React component | Declarative View program |
| --- | --- | --- |
| What arrives in `ui.mount`? | A window ID, a program name and the `ctk-js/1` executable. | A window ID and a program name such as `@main/view`. |
| Where does the program come from? | The desktop copies the executable from the bound package. The UI service checks the received value against that binding. | The service resolves the name using the active window and its bound package. |
| Where does the code execute? | CTK's HostRuntime on the desktop thread with the host React instance. | The model worker evaluates the View and interprets Actions. |
| How does a button activate behavior? | React calls the interpreted closure supplied as a prop. | The renderer sends a path, event name and payload through `ui.event`. |
| What reaches React? | A component and its props. | A committed widget snapshot rendered by `View.tsx`. |

![The recorded desktop to UI mount contains a named program and a complete executable in the request input.](_assets/patchos-022-mount.png)

For a component, authoring and execution happen at different times. [The builder](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/sdk.ts#L232-L248) stores JSX inside a package. A [compiler worker](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/jsx.ts) transforms the JSX and calls CTK's JavaScript frontend. [bytecode.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/bytecode.ts) encodes the program using JSON-compatible function records and instruction tuples. The instructions refer to an opcode table supplied by the pinned version of CTK. The host can transfer the program without sending a closure, a DOM node or a permission object.

At launch [desktop.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/desktop.ts#L65-L102) constructs the mount input. [The UI endpoint](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/desktop.ts#L133-L166) obtains the active window, checks the expected name and bound executable, and starts a session. [ReactSession.tsx](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/ReactSession.tsx#L11-L55) decodes the received bytecode, verifies functions and translates them into `ign`, CTK's intermediate representation for JavaScript bytecode. The root function calls `publish(Component)`. The host supplies `os` and the window input as props. Ordinary functions, hook closures and callback state stay inside this session.

The model worker has a different way to request services. [model-compiler.worker.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/model-compiler.worker.ts#L23-L69) assigns each requested effect a local ID and returns a batch of effects with the next UI snapshot. [process.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/process.ts#L42-L96) receives that batch on the host, looks up the real grant and sends the request. It returns the outcome to the worker as a reply carrying the local ID. This ID identifies a waiting continuation inside the worker. The kernel assigns a separate request ID for the service interaction. A trace is much easier to read once those two namespaces are distinguished.

The JS component path interprets ign with host objects. The Pulse path compiles an audio effect to Wasm. Seeing Wasm in the audio inspector says nothing about how a React callback executed.

### Reading a function in the live Inspector

Use the `</>` button on a component window. In **Calls**, select a function to open its ign listing. In **ign IR**, expand an operation that has an origin. CTK reports the function, bytecode offset and bytecode instruction. Switch to **Bytecode**, select the same function and find that offset. Expanding a row marked `L` shows the corresponding JSX line. Positions are recorded against the transformed script. The JSX transform preserves line breaks, so the display can recover a line without claiming an exact original column.

![Synth Studio function counters. The Step function runs for individual sequencer cells.](_assets/patchos-022-calls.png)

![Expanding an ign operation in Counter reveals its originating bytecode instruction.](_assets/patchos-022-ign.png)

![The Bytecode view shows the JSX line that reads React.useState.](_assets/patchos-022-bytecode.png)

The counter records interpreter invocations. For example, rendering a sixteen-step grid can invoke `Step` sixteen times in a single Studio render. A high invocation count is a reason to examine the operation further. It gives neither an elapsed time nor a CPU utilization percentage.

A component with access to native React objects runs in a trusted browser context. The OS grants govern calls through the supplied API. They cannot isolate hostile JavaScript from the page. The workstation asks for trust before launching imported executable packages, even if they request no service methods. The worker-based declarative path has a different execution boundary.

## 7. What a root ID means, and what it misses

A **request context** is the kernel's record of who owns a call, where it is executing, how much descendant work remains and which signal can interrupt it. A handler that passes its context into `broker.send` creates a child request. The child receives a new request ID. It inherits the same root object, which carries a shared remaining-call budget, and records its parent's request ID. The immediate sender becomes the parent's endpoint name.

This explains why the compiler request in the opening figure shows `synth → compiler.compile`. The compiler grant was created with a default sender label of `audio service`. When the handler supplies its context, `Kernel.send` uses `parent.endpoint` first. The grant still supplies the owner and the destination.

The React host begins a fresh request context for each `os.call` using [newTurn](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L4-L14). That helper assigns decreasing negative root numbers and uses zero for the synthetic parent's request number. The first real request therefore has a negative root and no preceding broker request. Requests that the kernel starts without a parent obtain their root from its positive ID sequence. Negative numbers in this display are ordinary identifiers.

The distinction becomes important in Inventory. Its Load button first resolves `Inventory.json`, then reads the text by ID.

```js
os.call("storage", "resolve", {base:"root", path:"Inventory.json"})
  .then(file => os.call("storage", "readText", {id:file.id}))
```

To the user, this is one operation. In today's component API those are two independent turns. The Promise continuation knows the file ID, but the second `os.call` does not receive the first call's broker context. **Trace root** will group Play and its compiler child. It will not automatically join Inventory's resolve and read calls. Use the owner, order and returned file ID to follow that sequence. If gesture-wide tracing becomes a requirement, the host will need an explicit way to carry context across component continuations.

### Subscriptions use a different lifetime

[Inventory](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/apps/examples.ts#L30-L87) also registers an effect that calls `os.watch("storage", "watch", notify)`. The initial call obtains a handle containing a grant ID and method. [listen](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L15-L46) checks the grant against the owner and selects a registered producer using the grant's actual destination. The [file watcher](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/files.ts#L417-L441) compares what is visible under that owner's directory scope. It notifies the callback when the scoped snapshot changes.

![Inventory after creating a file, reloading it and saving with its content revision. The component observed two directory updates.](_assets/patchos-022-inventory.png)

The registration is a broker request. Subsequent notifications invoke the registered callback. Looking for a separate `files.watch` request per directory change will undercount the work. The cleanup function must handle both an established subscription and a watch request that is still awaiting its handle. [ReactSession.tsx](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/ReactSession.tsx#L42-L80) tracks both cases. Closing the window aborts its outstanding calls and stops its subscriptions. Releasing the last window of a process closes the shared client and destroys its owner.

## 8. Failure, cancellation and the limits of the trace

The bounds below are the values used by this [kernel revision](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts#L1-L16). They are useful for interpreting a trace from this build. They are not performance measurements.

| Mechanism | Value and consequence |
| --- | --- |
| Pending calls | An owner can have 16 ordinary calls pending, including calls already dispatched. The stop and cancel spellings recognized by the kernel have two extra slots and bypass the ordinary credit check. |
| Admission rate | The owner begins with 128 credits. Elapsed time replenishes credit at 128 per second up to that capacity. |
| Descendant work | A chain has a shared budget of 64 requests and a depth limit of 12. Siblings consume the same remaining count. |
| Request timeout | The timer starts when the kernel admits the request. Queue time counts toward the 5,000 ms timeout. |
| History | The kernel retains up to 2,048 events. Optional body capture has a separate two-mebibyte history budget. |

The timeout runs on the event loop. A synchronous callback that blocks the desktop can also delay that timer. Revocation invalidates a grant and ends affected pending jobs. Ending a job rejects its Promise and aborts its signal. The handler must still observe that signal before committing an effect. A file already written will not be rolled back by a later rejection.

The Inspector reads two independent records. [Kernel.record](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts#L155-L185) writes routing metadata as requests change phase. [capture.ts](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/capture.ts#L19-L109) optionally records previews beginning at dispatch. It omits telemetry and `ui.inspect` bodies, summarizes binary objects and marks large serialized previews as omitted. **Clear bodies** removes stored payloads. The event log has its own lifetime.

Use the following distinctions when a request appears to be missing.

- If an alias is absent or its method is forbidden, the application client can reject the call before `Kernel.send` receives it. There may be no kernel row.
- A job denied before dispatch can leave failure metadata without a captured input. Conversely, the phase `denied` also covers exceptions raised by a running handler. Read the detail and preceding phases.
- The elapsed time on a captured body starts at dispatch. It excludes the prior queue wait. The 192.90 ms in the opening screenshot is a single observed request duration. It includes waiting for dependencies and is unsuitable as a compiler CPU measurement.
- A child worker message, a React state update, a stream callback and an audio block each have an execution path outside the kernel event log.

## 9. A short source-reading exercise

Use a checkout of [wesen/2026-12-13--pulse-ir](https://github.com/wesen/2026-12-13--pulse-ir/tree/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0) with its [compiler-toolkit submodule](https://github.com/go-go-golems/compiler-toolkit/tree/3d992083636851c43c436425178d47c0ee950d98). Run these commands from the repository root.

```sh
git submodule update --init --recursive
cd workbench
pnpm install --frozen-lockfile
pnpm workstation
```

Open `workbench/workstation/dist/patchos.html`. The built page carries the compiler and worker sources, so the application can run offline. Open **System Inspector → Requests**, enable **Capture bodies**, then open Synth Studio. Play an edited sequence. Select `local.studio → synth.play`, choose **Trace root**, and inspect `synth → compiler.compile`. Return to the parent and compare its Score and parameters with the child's Pulse program. Stop playback and turn off capture. Clear the bodies if the session included private file data.

For the smallest possible reading order, begin at the application's [send function](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/apps/examples.ts#L144-L152). Step into [the host's call method](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/ReactSession.tsx#L52-L56), [the alias lookup](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/runtime.ts#L122-L131), then [the kernel](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/kernel.ts#L222-L325). At dispatch, follow [the synth handler](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/instrument.ts#L131-L189) into [the compiler endpoint](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/workstation/instrument.ts#L225-L227), and only then read [the worker transport](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/workbench/os/host.ts#L14-L49). This order explains why no worker address appears in the application.

The [PATCHOS-022 implementation guide](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/ttmp/2026/12/12/PATCHOS-022--executable-ctk-javascript-windows-for-patchos/design-doc/01-compiling-and-mounting-react-applications-through-ctk.md) covers the bytecode representation and trust decision. The [browser exercise](https://github.com/wesen/2026-12-13--pulse-ir/blob/6ecc33260492dace2b6a0a4ef8ad2da437fd3ed0/ttmp/2026/12/12/PATCHOS-022--executable-ctk-javascript-windows-for-patchos/scripts/01-components.cjs) produced the screenshots in this chapter. For the earlier service and worker implementations, see [[PROJECT REPORT - PATCHOS-020 Registry desktop and UI service lifecycle - A Technical Deep Dive|Registry, desktop and UI services]] and [[PROJECT REPORT - PATCHOS-021 Process isolation capabilities and programmable services - A Technical Deep Dive|Process isolation and programmable services]].

The simplest way to understand a new PatchOS interaction is to identify its owner, find the grant that authorizes the first request, and locate the first place where execution moves to another thread. In the Play example those answers are PID 57, the application's `audio` import and the compiler endpoint's call to a worker. Each answer comes from a different part of the implementation.
