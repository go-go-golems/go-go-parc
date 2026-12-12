---
title: "PATCHOS-001 – A programmable audio desktop in one HTML file"
aliases: ["PATCHOS-001 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-001]
tags: [project-report, patchos, typescript, browser]
status: active
---

# A programmable audio desktop in one HTML file

Press Play in PatchOS and a sixteen-step bass phrase begins. The phrase keeps playing while you inspect its source, change the filter or write a new program. The JavaScript that constructed the original application has already exited. Which parts of the system still have to run, and what exactly do they retain?

PatchOS is a browser desktop for studying that question. It separates the instructions for an application from the host code that gives those instructions access to controls, sound, graphics and measurements. The instructions are small programs, each checked and executed by the part of the host responsible for its effects. The current desktop runs one project at a time. Its operating-system functions are local to the page. The browser still schedules the work and controls access to the audio device.

![The application browser showing the score for Glass staircase](_assets/patchos-js.png)

The bass instrument remains active behind the source browser. Glass staircase is selected for inspection. Its program uses an index modulo four to construct four pitches. Selecting Start application replaces the current installation.

## The question a running sequencer poses

Consider three actions on Bass sequence. Move Tone to 0.44, change the second step to G2, then change the word Play to Start. They all begin with a small edit on the screen. They have substantially different consequences. The first changes one floating-point value in an existing processor. The second changes the samples that supply that processor and starts a replacement voice. The third changes the controls that will produce future events. A reader who can predict which objects survive each action has understood most of PatchOS.

A **voice** here is the running combination of a looping audio source, a compiled processor, and the browser audio objects connecting them to the destination. A **service** is a named recipient of requests with a fixed set of methods. A service may delegate computation to a worker, which is a separate JavaScript execution context. The correspondence is deliberately loose. Synth has a method table in the main page and a worker that computes scores. Audio owns browser objects on the page, uses a compiler worker, and executes the processor on the audio rendering thread. Counting workers tells us very little about the number of services.

The design grew out of the Pulse workbench. Pulse already answered a narrower question. Given a signal-processing program, could a browser check it, generate WebAssembly, relate emitted instructions to source, and run the result on audio? A single current program suffices for that experiment. A sequencer adds independently editable state. Replacing a display should leave the filter's previous sample alone. Muting a step should not require the reader to reconstruct the display. A counter should still work when the user has revoked permission to control Synth. These are concrete reasons to separate programs by the resources they operate on.

The code discussed here is the Pulse repository at `baaa211`, in the directory dated 2026-12-13. The vault entry is dated December 12. All source paths below are relative to the repository root unless a section specifies otherwise. The recordings and numbers describe the prototype at that revision.

> [!summary] How to read the experiment
> Follow one click from the installed event handler to a running voice. Then follow one parameter change through that same voice. Finally, compare the work predicted by the compiler with the work measured during a render. The three investigations use different evidence and answer different questions.

### Reading routes

- To understand how application code becomes a button or a phrase, start with [the project and its drafts](#a-project-an-installation-and-a-draft) and [the captured request trace](#a-trace-from-a-running-browser).
- To follow one sample, start with [the score and buffer](#from-a-score-to-a-buffer), then read [the memory layout](#a-concrete-memory-layout) and [the compiler translation](#translating-a-checked-program).
- To reproduce the performance investigation, start with [the measurements](#an-experiment-in-measuring-processor-cost) and use [the executable appendix](#appendix-reproducing-the-numerical-experiment).

## Reproduce the experiment

From the repository root, initialize the linked toolkit and build the desktop.

```sh
git submodule update --init compiler-toolkit
cd workbench
pnpm install --frozen-lockfile
pnpm os
xdg-open dist/patchos.html
```

Use Applications to select Bass sequence. Press Play and change Tone. Select G2 under the second step. In IR Studio select score and JavaScript. The new entry under notes has key 1 and value 43. Choose Auto in the pitch selector to remove that override. The original second step is silent because its hit predicate evaluates to false. This experiment distinguishes the default score, the edit, and the sampled audio result.

![Live score, Play requests and generated processor](_assets/patchos-001.png)

The original integrated desktop before per-step pitches were added. The left pane renders the installed application. The editor contains the score and the graph describes the processor. The event count grows during playback because the scope consumes snapshots.

## A project, an installation and a draft

Read `workbench/os/project.ts` first. A portable project contains a version, a fixed list of logical connections, five strings and a Tone value. The strings contain JSON. The file does not grant access to an audio device. Opening a project validates its envelope and sends the strings to their respective verifiers. The user approves a new set of grants. A new Rack then owns the service workers and the audio controller.

| Program | Repeated input | Observable result |
| --- | --- | --- |
| ui/1 | Named event and widget value | Updated state and ordered effects |
| score/1 | Step index | A rest or oscillator parameters |
| pulse/1 | Input samples and persistent state | Output samples and updated state |
| frame/1 | Sample snapshot and time | Points and a drawing primitive |
| agg/1 | Request metadata | Integer counters |

An installed revision can keep running while an editor contains syntactically incomplete text. Redux retains the JSON drafts by dialect. The JavaScript view can generate a body from a tree, or keep a custom body that contains helper functions. Build JSON executes trusted user code once in a temporary worker. Its reply is a candidate tree. Verify checks this candidate. Apply requests installation. A custom JS draft can become stale after a graphical edit. From JSON explicitly discards the old body and reconstructs it from the tree. Export saves installed trees. Recovering the original comments or function names from those trees is impossible.

### What starts when the file opens

The entry point in `workbench/os/main.tsx` creates the desktop and a `Rack`. The rack groups resources that must be disposed of together when an application is replaced. Its constructor starts with the default program strings or copies them from a project. Its asynchronous `init()` method starts the UI, score, frame, aggregate and compiler workers. Each receives a packed script extracted from the HTML. The trusted host can then create the endpoints whose implementations depend on those workers.

There is no permanent worker evaluating the author's JavaScript. You can see the consequence in the desktop status. After setup the default application uses five dedicated Web Workers. The worker count excludes the main page and the audio rendering thread. Opening the application catalogue displays source without creating a second rack. Building author code creates a temporary sixth worker. Once that worker replies, its script and local variables can disappear. The five workers and the host continue to process events.

The kernel creates an **owner** to account for related requests and permissions. A **grant** is a host-held object identifying an owner, caller, recipient and allowed methods. A connection string in a saved file only names a relationship. To send a message the host needs the corresponding live grant. This distinction makes it possible for a recipient to revoke a relationship and for the user to load the same document later under fresh permissions.

The five program strings also have different lifetimes after installation. The UI worker retains a verified event interpreter with mutable state. Frame retains a function that produces drawing instructions. Aggregate retains counters between batches. The score worker can recompute a plan from a supplied string. The browser's live audio processor owns its own memory. Exporting source and Tone therefore describes how to start another instance. It cannot continue a particular sample of the old loop or recover a previous counter value.

### Building a tree with JavaScript

The term **abstract syntax tree** refers to data that records the operations and their operands. The tree leaves out many details of the source text, including whitespace and the names of temporary JavaScript variables. PatchOS lets ordinary JavaScript construct such a tree, so the author can use functions, conditionals and loops at build time. The receiving service only needs to understand the resulting data.

Select score in IR Studio, choose JavaScript and try this complete function body. It leaves the original rhythm formula in place, inserts G2 on the second step and suppresses the eighth step. Select **Build JSON**, inspect the result, then **Verify** and **Apply**.

```js
const { add, mul, mod, lt } = patch
const editPhrase = score => score.note(1, 43).note(7, null)

return patch.score()
  .steps(16)
  .bpm(110)
  .wave("saw")
  .hit(lt(mod(mul("i", 5), 16), 5))
  .pitch(add(36, mul(mod("i", 4), 3)))
  .level(0.65)
  .decay(2)
  .transpose(0)
  .mute([])
  .use(editPhrase)
  .doc(s => ({ summary: s.steps + " steps at " + s.bpm + " BPM" }))
```

The expression `mul("i", 5)` can be evaluated in JavaScript even though no step index exists yet. It constructs the array `["mul","i",5]`. The enclosing calls create larger arrays. The interesting part of the resulting score is shown below. This excerpt omits the other required fields.

```json
{
  "hit": ["lt", ["mod", ["mul", "i", 5], 16], 5],
  "pitch": ["add", 36, ["mul", ["mod", "i", 4], 3]],
  "notes": {"1": 43, "7": null}
}
```

There are two kinds of repetition here. The author can call `.use(editPhrase)` once to modify the builder. Later, the score evaluator binds `i` to each of sixteen successive integers. Only the latter operation repeats as part of evaluating the score. The build-time callback can close over arbitrary JavaScript values. The installed expression has access only to the input names explicitly permitted by its service.

Look at `expressions` in `workbench/os/language.ts`. A constant becomes a function returning that constant. An allowed name becomes a lookup in the current input. A binary expression recursively compiles its left and right children, then returns a function applying a known numeric operation to their results. The compiler counts tree nodes and multiplies that count by the number of evaluations specified by the caller. The score uses its step count. Frame uses the number of points in a snapshot. The same syntax has a different cost depending on where it runs.

The service-specific entry points supply the vocabulary. `patch.ui()` builds widgets and handler instructions. `patch.frame()` describes geometry. `patch.aggregate()` supplies a slot expression and an increment. `patch.pulse` exposes the existing constructors in `workbench/pulse/programs.mjs` for typed operations, functions, blocks and memory accesses. The latter already represented the necessary structure. Duplicating those constructors in the desktop would have made the two workbenches disagree whenever Pulse acquired a new operation.

`workbench/os/author.ts` implements both the builder and a printer that produces equivalent JS from installed trees. The printer cannot reconstruct the original `editPhrase` function. It can reconstruct its effect. The check in `workbench/os/roundtrip.mjs` makes the distinction precise by parsing both trees and comparing them structurally. It passed for the five programs in each of six applications and for seventeen Pulse presets. This covers 47 comparisons, including repeated defaults shared between projects. It does not establish equivalence for every program that a verifier might accept.

![A score with two edited pitches and a rest beside its generated JavaScript](_assets/patchos-013.png)

*Reading a graphical edit.* The numbers at the top of the grid are one-based. The keys printed in `notes` are zero-based. This capture comes from a different edit than the example above. The first two cells show E2 and G2, and the fourth is a rest. An explicit entry survives changes to the pitch expression. Selecting Auto removes it.

## Which parts of the sequencer are programmable?

Two adjacent controls use different update paths. The Tone slider is a widget in ui/1. The trusted React renderer in `workbench/os/view.tsx` turns that declaration into a range input. Moving it sends a named event to the installed handler. The handler sets local tone and emits SetTone. The grant determines whether Synth can receive that request. A user can edit the widget label or handler and install that change independently of the score.

The row of pitch selectors belongs to the host. `workbench/os/studio.tsx` looks for a widget bound to Play and conditionally mounts `Melody.tsx`. That React component reads the plan and calls a host editing function to apply a score revision. The score controls the number of steps and their musical content. The UI program has no instruction for constructing the grid or handling a pitch selection. The tempo buttons, master gain and bypass also belong to the host. The Pair counter example removes the Play binding and therefore hides the grid. This is a convention in the desktop code, not an instruction in the UI language.

A practical way to see the distinction is to change the label of the Play button while keeping its handler name. The button caption changes, the sequencer remains visible, and the same Play request appears in System Inspector. Then change a pitch. The score revision advances while the UI revision stays constant.

## Following a click across services

```text
Host click → Shell → UI.Event
                       └─ Synth.Play(revision)
                             ├─ score worker → plan + Pulse source
                             ├─ Audio.Prepare → compiler → Wasm bytes
                             └─ Audio.Activate → Player → AudioWorklet
                                                          │
                             Graphics.Snapshot ← analyser ┘

Kernel records → Inspector → Telemetry.Reduce → counters
```

A request carries its own identity and a causal root shared with descendants. This makes it possible to group a UI event, Play and the two Audio operations without guessing which messages were related from their timestamps. The kernel validates the grant at admission and again when it dequeues the job. A copied JavaScript object with the same fields as a valid grant fails the identity check. If a grant is revoked between admission and dispatch, the pending work cannot use it.

One subtle detail concerns the revision attached to a reply. Suppose the service starts handling a job using revision one and installs revision two while waiting for a promise. Looking up the current revision again at completion would misattribute the result. `kernel.ts` records the dispatch identity on the job and reuses it at completion. The regression test increments a revision inside the handler and requires the reply to retain the original value. The inspector can reopen current source for a matching revision. It stores recent metadata, so it cannot recreate an arbitrary historical build.

### A trace from a running browser

I opened the local HTML with networking disabled in Chrome 138.0.7204.168, clicked Play, waited for Playing and set Tone to 0.44. The following records came from the System Inspector buttons. I reversed the newest-first display into chronological order, separated the columns and kept the default filter that hides the periodic feeds. The root numbers are local to this run.

```text
root  caller    recipient   method     revision  phase
  9   Shell     UI          Event         1      queued
  9   Shell     UI          Event         1      dispatch
  9   UI        Synth       Play          1      queued
  9   UI        Synth       Play          1      dispatch
  9   Synth     Audio       Prepare       1      queued
  9   Synth     Audio       Prepare       1      dispatch
  9   Synth     Audio       Prepare       1      reply
  9   Synth     Audio       Activate      1      queued
  9   Synth     Audio       Activate      1      dispatch
  9   Synth     Audio       Activate      1      reply
  9   UI        Synth       Play          1      reply
  9   Shell     UI          Event         1      reply

 18   Shell     UI          Event         1      queued
 18   Shell     UI          Event         1      dispatch
 18   UI        Synth       SetTone       1      queued
 18   UI        Synth       SetTone       1      dispatch
 18   Synth     Audio       Tone          1      queued
 18   Synth     Audio       Tone          1      dispatch
 18   Synth     Audio       Tone          1      reply
 18   UI        Synth       SetTone       1      reply
 18   Shell     UI          Event         1      reply
```

Root 9 contains four requests. Twelve rows arise because each completed request contributes three observations. Queued means that the kernel accepted the request for later execution. Dispatch means the kernel checked the method's input and is about to invoke the implementation. Reply means the implementation's result became available. The interval between two rows can contain substantial work that the kernel does not record separately. For instance, score generation uses a worker call within Synth. The table has no separate kernel destination named Score.

Notice the ordering of the last three replies of root 9. The caller awaiting activation is Synth. Its continuation verifies that this request is still current and announces Playing. Only then can Play resolve and the outer UI event finish. A row labelled Play dispatch therefore provides insufficient evidence that a processor has started. In contrast, root 18 contains no preparation and no activation. It changes a control on an existing voice.

Click a row in System Inspector to restrict the list to its root. Use the request identifier in the row's tooltip to distinguish calls inside the same root. A **sequence number** orders individual observations. A **request identifier** groups phases of one call. A **root identifier** groups the calls descended from the original action. None is a reliable count of musical notes or audio frames. Internal activity can consume identifiers between consecutive gestures, as it did between 9 and 18.

### How a method becomes callable

The complete route of Tone begins with two pieces of data in `workbench/os/ui.ts`. The view contains `["slider","Tone","Tone"]`. Its second string is the visible label. Its third string identifies the event handler. The handler contains these instructions.

```json
[
  ["set", "tone", "value"],
  ["send", "SetTone", "tone"]
]
```

The first instruction evaluates the input named `value` and stores it in UI state. The second reads the updated state to construct an outgoing effect. At 0.44 the effect is `["SetTone",0.44]`. No endpoint object enters the UI worker. Its turn produces a state value and an ordered list of effects. The host copies the new state into the displayed UI and submits the effects. The code uses `Promise.all`, so the order of the list does not force one asynchronous reply to finish before another.

Where does the string `SetTone` acquire meaning? During initialization, `Rack.init` calls the function exported from `workbench/os/synth.ts`. That function has access to the kernel, the current owner, a way to read the installed score and a function that invokes the score worker. It defines an endpoint with a method table. The following excerpt retains the actual SetTone method and omits the longer Play and Stop bodies.

```ts
k.endpoint('Synth', {
  // Play and Stop omitted
  SetTone: {
    check: (x) => !!between(x, 0.01, 1),
    run: async (x, c) => {
      tone = x
      if (active) await k.send(audio, 'Tone', { token: active, value: x }, c)
    },
  },
})
return k.grant(owner, 'UI', 'Synth', ['Play', 'Stop', 'SetTone'])
```

Registration and authorization are separate operations. `endpoint` stores the table under the service name. `grant` creates the object that allows the host to call those particular methods on behalf of UI. The routing code in `rack.ts` selects the counter grant for Ping and the Synth grant for the other permitted UI effects. The kernel obtains the destination from the grant. It looks up the method, evaluates `check(input)` and invokes `run(input, context)`. The callback already exists when the first slider event arrives.

The variables `tone` and `active` belong to the closure established when Synth was registered. With the transport stopped, changing Tone updates the value to use on the next Prepare. During ordinary playback, Synth also sends the active token and value through its own Audio grant. Propagating the request context `c` ties the nested request to root 18. The token identifies the voice. The grant authorizes the method. The context relates the calls. These three values answer different questions.

Audio checks the token against its live voice and checks that the processor exposes a control. It calls `Player.update("tone", x)` in `workbench/audio.ts`. The player posts a message carrying a revision, a control name and a value to the AudioWorklet. The processor ignores messages for another revision. On a matching set message it saves the value for the named slot. At the beginning of each block it copies current slots into WebAssembly memory. The reply in root 18 records that the host submitted the update. The worklet sends no per-sample acknowledgement, so the inspector cannot date the first affected sample from that reply.

### Why a waveform button requires a different operation

A button can already use the UI instruction language to set a fixed tone and send SetTone. These are two additions to a UI builder body. They declare a new widget and its corresponding handler. Add them before returning the builder or append them to the existing chain.

```js
.widget("button", "Bright", "Bright")
.on("Bright", ["set", "tone", 0.8], ["send", "SetTone", "tone"])
```

Running this addition through `verifyUI` and invoking `turn("Bright", 0)` returned state `{"tone":0.8,"count":0}` and one outgoing effect, `["SetTone",0.8]`. The button can set the existing parameter without a new host method.

The same construction with `SetWave` would fail in the UI verifier. Its permitted methods are Play, Stop, SetTone and Ping. Furthermore, the current send instruction only carries a numeric argument for SetTone. Registering a new method in Synth alone would leave the program unable to express the request. Adding a string to the UI vocabulary alone would leave it without an authorized receiver.

There is a physical reason to distinguish the operations. Tone is a scalar read from processor memory for each block. The oscillator shape has already been used to generate the source buffer before the processor sees it. In this implementation a waveform change requires a new phrase. To try it today, select score, replace `.wave("saw")` with `.wave("triangle")`, build the JSON, verify and apply. The next section derives exactly which data changes. A future UI effect for waveform selection would also need an explicit decision about whether the chosen waveform persists in the exported score.

### What revocation can and cannot undo

The source that requests an effect is separate from the authority to carry it out. Start a phrase, open Grants and revoke Synth. A later UI request using that grant fails. The voice already running in Audio can continue. Revocation invalidates permission to submit further calls. It cannot reverse the completed installation of an audio graph. Destroy invokes the owner's teardown and stops the player.

![Grant inspection after revocation](_assets/patchos-003.png)

There is also an observable partial result. The UI worker executes its local instructions before the host submits outbound requests. If a user changes Tone after revocation, the displayed state can advance even though Synth never receives the value. Inspect the denied row before treating a slider value as proof of processor state. Similarly, the project exporter reads the UI tone. Reopening that file under new grants may make a previously denied setting audible.

`workbench/os/kernel.ts` checks that a grant belongs to the kernel's own list, that its owner is alive, and that any parent grant is still valid. It checks validity again when a job reaches dispatch. The repository check copies the fields of a grant into a new object and tries to use it. It also submits through a child grant and revokes its parent before the queue runs. Only the ordinary authorized request reaches the counter. The observed result was one effect, five records and zero pending requests.

The broker also limits the amount of work that can be waiting. Its policy allows sixteen ordinary outstanding calls per owner and replenishes up to 128 credits per second. Descendants share a budget of 64 requests and the maximum nesting depth is twelve. Stop and Cancel can use two additional outstanding slots and bypass the credit check. These are prototype policy settings inherited from the design. They have different purposes. A depth limit alone would allow one handler to issue a very large number of siblings. A rate limit alone would permit a slowly recurring chain to live indefinitely.

The extra slots do not give Stop unconditional priority. A UI Stop button first enters the kernel as a Shell-to-UI Event, which remains an ordinary method. The exceptional handling applies when the method being admitted is literally Stop or Cancel. This distinction matters when reasoning about overload. The normal Stop-during-prepare exercise demonstrates cancellation of a pending candidate. It does not demonstrate that a button press can always enter a saturated queue.

## Deriving the sound

The default phrase uses sixteen eighth notes at 110 beats per minute. Each step occupies 30/110 seconds and the full loop lasts roughly 4.36 seconds. For index i, the hit predicate compares the remainder of 5i divided by 16 against 5. The passing indices are 0, 4, 7, 10 and 13. At index 7, the eighth grid cell, the pitch is 36 + 3 × 3, or MIDI 45. Its frequency is 110 Hz. An explicit pitch replaces the computed MIDI value. A muted step produces no event.

### From a score to a buffer

There are two computations in the score worker's reply. The **plan** describes a phrase. It contains a tempo, a rhythmic division and an array of events. Each event is either null or an object with frequency, level, decay and oscillator shape. The **wire** is the serialized Pulse processor that can transform the phrase. In `workbench/os/score.ts`, `score(text)` evaluates the score and calls `filter()`. The default filter generator takes no arguments. Consequently two different scores can produce identical Pulse source and very different input audio. A custom installed Pulse override takes precedence over the default generator.

Consider the first few steps of the unedited phrase. The score tests the remainder before evaluating the pitch of an ordinary hit. A pitch override bypasses the hit test. A mute suppresses the step before either operation.

| Grid cell | Index i | 5i mod 16 | Default plan | Plan with the example edits |
| --- | ---: | ---: | --- | --- |
| 1 | 0 | 0 | C2, 65.41 Hz | C2 |
| 2 | 1 | 5 | Rest | G2, 98.00 Hz |
| 3 | 2 | 10 | Rest | Rest |
| 4 | 3 | 15 | Rest | Rest |
| 5 | 4 | 4 | C2, 65.41 Hz | C2 |
| 8 | 7 | 3 | A2, 110 Hz | Rest |

Running the JavaScript example through the repository builder and score verifier produced 97.99885899543733 Hz at index one and null at index seven. The difference between missing and null is essential. A property lookup that treated both as a missing value would cause the eighth step to sound again. The implementation uses `Object.hasOwn(notes, i)`. When the property exists, an explicit MIDI number between 24 and 96 is the final pitch, including any decision the author has made about transposition. A computed pitch instead adds the score's transpose value. Both paths use `440 × 2^((midi − 69)/12)` to obtain frequency. Changing transpose is a useful test of which pitches remain governed by the formula.

The plan must still be converted into samples. `phrase` in `workbench/audio.ts` allocates a mono buffer. At a sample rate of 48,000 Hz, one eighth note at 110 BPM requires 48,000 × 30 / 110 samples. The implementation rounds once per step to 13,091 samples. Multiplying by sixteen gives 209,456 samples. That exact length matters when we interpret the profiler later.

For a nonempty step, let j be the sample index within the step and L its length. The following pseudocode reproduces the saw branch. The fractional part is computed with a remainder because the operands are nonnegative.

```text
t         = j / L
cycle     = fractional_part(j × frequency / sample_rate)
wave      = 2 × cycle − 1
attack    = min(1, 40 × t)
envelope  = attack × (1 − t)^decay
buffer[n × L + j] = wave × level × envelope
```

The attack reaches its maximum factor after one fortieth of the step, approximately 6.8 ms in this phrase. The same normalized decay therefore has a different duration at another tempo. Each note starts with j equal to zero, so oscillator phase starts again at each hit. The buffer is allocated with zero-valued samples. Skipping the write for an empty event produces a silent input for that step. The output can still contain the preceding filter response.

The source loops in Web Audio. No JavaScript timer has to issue a note on each eighth-note boundary. The on-screen cursor derives its position from elapsed audio time and tempo. Its update interval and the rounded sample count can make the displayed step differ slightly from the exact sample position. Editing a pitch while playing builds and starts a replacement phrase. That explains why the transport can return to the beginning after an edit.

### From the input buffer to the loudspeaker

`Player.start` connects the buffer source to an input analyser. Two paths carry its output toward the destination. One path includes the processor. The other carries the dry signal. Each has its own gain node, and both converge at the master gain.

```text
looping source → input analyser ┬→ dry gain ───────────────────────────┐
                                └→ worklet → output analyser → wet gain ┤
                                                                      ↓
                                                              master gain
                                                                      ↓
                                                               destination
```

Pressing Wet or Bypassed ramps the two path gains over one render block. The output analyser sits before the wet gain. The scope therefore continues to observe the processed signal when the dry signal is audible. Moving Master can change listening volume without changing the scope. The measurements below use the processor output before these listening gains. An unchanged graph or meter in this situation is consistent with the wiring.

### The recurrence inside the processor

The oscillator phrase supplies the samples. A separate Pulse program updates a one-pole filter for every sample. Let x be the current sample, p the previous output and a the Tone coefficient. The update is

```text
difference = x - p
scaled     = difference × a
y          = p + scaled
last       = y
output[i]  = y
```

The state cell last survives the end of the render block. Changing a changes how much of the difference is applied on the next update. An abrupt input of 1 following a previous output of 0 produces 0.18 at the initial setting. The second output is 0.3276 if the input remains at 1. This arithmetic explains why lowering Tone reduces rapid variation. The generated processor measured 180 Wasm bytes. That figure excludes the phrase, the UI and the compiler.

![A selected multiplication linked through the compiler](_assets/patchos-trace.png)

Select Prepare in System Inspector, then select the multiplication in Pulse and open Wasm. Source locations link the selected operation to compiler products. The score determines which notes sound. The selected instruction participates in filtering each sample of that sound.

## How the compiler establishes what may run

A filter written as a mathematical recurrence leaves several implementation questions unanswered. Where does the previous value reside? How many samples may the loop access? Could a program write over its own input? Can a call recurse? The Pulse verifier answers these questions before the compiler selects WebAssembly instructions. A reader can follow the implementation in `workbench/pulse/src/verify.mjs` and `ctk.mjs`.

### A concrete memory layout

Pulse programs refer to regions by name and index. Every cell in this example occupies four bytes. The verifier places the 128 input samples first, then reserves 128 output samples. It assigns the remaining declared regions in order. These are the region values returned by the verified default processor.

| Region | Permission | Base in bytes | Length in cells | Index in the Float32Array |
| --- | --- | ---: | ---: | --- |
| input | read | 0 | 128 | 0 through 127 |
| output | write | 512 | 128 | 128 through 255 |
| tone | read and write | 1024 | 1 | 256 |
| last | read and write | 1028 | 1 | 257 |

For example, a write to output element seven becomes a store to byte address 512 + 4 × 7 = 540. The host's floating-point view refers to this as element 135. Confusing bytes and cells would cause the host to update a different part of memory from the processor. This is why the worklet writes `mem[c.base / 4]` when applying a control.

The module declares a single fixed WebAssembly memory page of 65,536 bytes. Its exposed state in this example occupies eight bytes. The verifier reports those eight bytes separately from the mandatory input and output regions. The 180-byte measurement describes the encoded module. These three numbers measure three different objects. None of them describes the memory used by the phrase buffer or the compiler workers.

### Verification by following values

The entry function reads tone at index zero and performs a bounded repeat with count 128. Each iteration supplies the helper function `step` with an index, an accumulator and the captured tone value. The helper reads `input[i]`, reads `last[0]`, computes the recurrence, and writes `last[0]` and `output[i]`. It returns the accumulator unchanged. The sample history lives in the region named last. The accumulator exists because the repeat operation has a result.

The verifier checks the type of each operation and the permitted access to each region. It then computes conservative ranges for indices. In this program the iteration index ranges from zero to 127 inclusive. Both the input read and the output write use that range. The state accesses use the singleton range zero. All four statements can be checked without observing an actual audio sample.

A useful negative exercise is to change the repeat count in the default Pulse program from 128 to 129 and choose Verify. The helper can now receive index 128. That address would still be within the physical WebAssembly page. In fact, `input[128]` would begin at byte 512, the first output cell. A processor that relied only on physical memory bounds would allow this cross-region access. The Pulse index check compares the entire inferred interval with the length of the named region, and the interval no longer fits. Running that mutation through `installCTK` produced the diagnostic `bounds: step/entry: read input[0..128] outside [0,128)`. Restore the installed program after examining the diagnostic.

The verifier also limits computation. The default `step` block contains eight ordinary operations and a terminator. Its cost under the verifier's accounting rules is nine. A repeat costs two units of setup plus its count times four units of iteration overhead and the cost of the called function. The process entry also has a constant, a read and a terminator.

```text
step cost     = 8 + 1                         =     9
repeat cost   = 2 + 128 × (4 + 9)             = 1,666
process cost  = 1 + 1 + 1,666 + 1             = 1,669
```

The verifier actually returned 1,669. For a conditional it takes the maximum successor cost, with the call graph and ordinary control-flow graphs checked for cycles. The explicit repeat supplies its own bound. The Pulse profile permits 20,000 abstract work units per invocation. The calculation is a property of the program under this cost model. The benchmark later in this chapter shows why identical costs can coexist with very different elapsed times.

### Translating a checked program

The compiler accepts a locally verified result. `verify` freezes that result and records it in a private WeakSet. `requireVerified` checks membership before graph construction. Copying the same fields into a second object does not reproduce that membership. This is useful inside one JavaScript execution context. Crossing a worker boundary requires a separate decision about what the recipient trusts. In particular, Audio compiles the Pulse string independently of the score worker's earlier processing.

The first compiler representation uses typed values. Each named result denotes one definition, a property known as static single assignment. Operands refer to these definitions. The source operation `fmul` produces the value named scaled from diff and a. Selecting that value in the graph reveals both its inputs and the later addition that consumes it. A sequence of text lines can show their order. Explicit operand relationships explain which values a calculation depends on.

The next representation, called Mid by compiler-toolkit, describes lower-level control flow and memory operations. `lowerToMid` expands a region read into address arithmetic and a typed load. It converts a repeat into a loop with block parameters. The head receives an index and accumulator. It calls the helper, increments the index and compares it with the count. A branch either supplies the next pair of parameters to the head or transfers the result to the exit block.

```text
process.entry
    │  i = 0, acc = initial
    ▼
$repeat0(i, acc) ◄──────────────────────┐
    │  next = step(i, acc, tone)        │
    │  j = i + 1                        │
    ├─ j < 128 ─── pass (j, next) ──────┘
    ▼
$end0(next) → return
```

This explains an apparent discrepancy between the source and the lower-level display. The source language can forbid arbitrary control-flow cycles while the emitted code contains a loop. The compiler introduced that cycle from a checked repeat count. Mid's verifier and the toolkit's assignment checks run on the lowered graph before the backend encodes the module. The current compiler uses a direct lowering with no optional optimization sequence.

### What a highlighted line proves

In the default filter the multiplication has the source site `step/entry/4`. Counting starts at zero. The constant, two reads and subtraction precede it. `buildPulse` attaches this location when creating the operation. `workbench/Editor.tsx` separately finds operation positions in the syntax tree of the JSON document. This lets the editor find the same operation after whitespace changes. Reordering instructions can change a site, which is one reason to associate a view with the relevant revision.

`workbench/inspection.ts` records several relationships. **Inputs** are operand definitions and **users** consume a value. **Incoming** values supply a parameter from a call or block edge. **Origins** connect one compiler representation to the earlier operations that contributed to it. `workbench/toolkit.mjs` applies the repository's backend patch to a scratch copy of the relevant toolkit units so the encoder can report contributors. The build leaves the checked-out submodule unchanged.

These relations answer different questions about scaled. Its arithmetic inputs are diff and a. To learn where a came from, inspect the incoming capture from process. To learn which machine-level operation implements the multiplication, follow the compiler origins toward Wasm. To learn which user action caused a program to be prepared, return to the request root. The implementation has no general source map from an arbitrary JavaScript fragment to each generated audio sample.

## Replacement, observation and cancellation

A request can outlive the state it was intended to change. During live note editing, Chrome exposed this problem with a snapshot from an old voice. A token check correctly rejected the obsolete request. Publishing the resulting error on the new voice obscured its Playing status. The display now checks voice identity before publishing either a drawing or an error. Audio has a related problem with greater consequences. A late compilation must never restart a stopped instrument.

### Who decides whether a candidate becomes active?

There are two independent reasons to reject an apparently successful preparation. The user may have requested another score, or Audio may have discarded the candidate. Synth knows about the first condition. Audio knows about the second. A single boolean named playing would not represent the interval in which an old voice is active and a new voice is being prepared.

`synth.ts` increments a desired generation on Play and Stop. A Play invocation saves its own generation and checks it after asynchronous operations. `voice.ts` maintains a separate serial. Prepare invalidates older staged work, saves the new serial, awaits compilation and then compares the serial again. It can return a token only for the surviving candidate. Activate requires the matching staged candidate and starts a player with zero master volume. After the player reports readiness, the code checks that the same player is pending and the same candidate is staged. It then stops the old live player and applies the configured master volume to the new one.

| Moment in a replacement | Live | Staged | Pending |
| --- | --- | --- | --- |
| Original phrase is audible | A | — | — |
| Compiling the replacement | A | — | — |
| Prepare has returned token B | A | B | — |
| Player B is starting | A | B | Player B |
| Activation succeeds | B | — | — |

Now insert Stop while compilation is suspended. Synth advances the desired generation. Audio advances its serial, cancels any pending player and stops the live one. The old compilation may still complete, but its saved serial differs from the current value. The delayed result cannot become the new staged candidate. The deferred-promise test in `workbench/os/check.ts` exercises precisely this ordering.

This distinction between ending a request and ending work extends to worker calls. `workbench/os/host.ts` creates a MessageChannel for each call. The sender transfers one port to the worker and awaits a reply on the other. On timeout or cancellation it closes the waiting port and removes listeners. Closing the port cannot interrupt synchronous JavaScript already executing in another worker. The authoring path terminates its temporary worker in a finally block. Resident services depend on bounded program evaluation and checks at the point where a result would take effect.

One boundary remains worth investigating. Prepare receives a copy of Tone. A later SetTone updates Synth and, when present, the current live voice. It does not rewrite an already staged candidate. A slider edit during replacement could therefore leave the installed UI value and the newly activated voice out of agreement. This follows from reading the two methods. The normal live-control check did not exercise that interleaving.

### Drawing the signal without delaying the audio callback

The display and the audio processor require different amounts of data. At 48 kHz the worklet processes 375 blocks per second. The scope requests visual updates on a timer with a nominal ceiling of 30 per second. It reads 256 time-domain samples from the wet analyser, keeps every fourth sample and supplies 64 values to the Frame program. If a request is already in progress the next timer invocation returns. A slow display can therefore miss intermediate snapshots without accumulating a queue of old images.

The built-in line program places point i at horizontal coordinate 10i and vertical coordinate 80 + 135x, where x is the selected audio sample. Bars uses 145 − 420x². For x equal to either 0.5 or −0.5, the latter expression produces 40. The renderer draws from a baseline of 150 toward that coordinate. Opposite sample signs give the same height because the expression squares x.

![A Frame program drawing squared samples](_assets/patchos-007.png)

The bars describe a short sequence of samples in time. No frequency transform has been performed. The decimated display can lose detail between samples, so the shape is useful for inspecting amplitude and motion but cannot establish the absence of high-frequency content. The frame's RMS input is computed from those 64 points. The offline benchmark computes RMS over the full rendered sample array. Two different values on the same playing instrument are expected.

### Counting requests without counting the counting operation

Telemetry receives a copy of each eligible record with its detail string removed. The observer discards rows addressed to Telemetry itself. Otherwise the request that reduced a batch would create new rows for the next batch, and an idle desktop could continue scheduling reductions indefinitely. The queue retains up to 2,048 records and counts drops when it has to remove an old entry. The polling period is 100 ms. A count shown immediately after a click can therefore trail the ledger.

An aggregate program computes a slot and an increment per row. The default slot is the index of the destination service. The default increment is one exactly when the phase is dispatch. Taking only root 9 from the captured trace gives one UI dispatch, one Synth dispatch and two Audio dispatches. Root 18 adds one to each of those services. Selecting the Denials example changes the question from how many methods began running to how many requests ended in a denied record.

The reducer in `workbench/os/aggregate.ts` copies its counter array before processing a batch and publishes the new array after the loop. This avoids exposing a partial counter update if a computed index falls outside its permitted slot range. The host has already removed that batch from the queue when it calls the worker. An error therefore leaves the old counts visible and the failed batch is not retried. These counters are suitable for an interactive experiment. They cannot serve as a complete record of every occurrence.

## An experiment in measuring processor cost

The abstract work bound was 1,669 per block. We can now ask a more difficult question. If two renders execute exactly the same number of instructions at the level of the Pulse program, should they take the same amount of time? The default filter permits a controlled experiment because changing Tone changes its operands while leaving its code and input phrase fixed.

### Establish the denominator first

I ran the unedited Bass sequence at 110 BPM in offline Chrome 138.0.7204.168. I selected Perf and used Benchmark at Tone 0.44, 1 and 0.18 in that order. I then used Profile at 0.18. The page reported a sample rate of 48,000 Hz. `measure` in `workbench/inspection.ts` consumes complete 128-sample blocks. Dividing 209,456 samples by 128 gives 1,636 complete blocks and a remainder of 48 samples. The offline trial covers 209,408 samples, approximately 4.3627 seconds. The live looping buffer retains the remainder.

![Offline performance measurements alongside a playing score](_assets/patchos-005.png)

*Perf in the desktop.* This earlier screenshot locates the controls. The following values come from the separate three-setting experiment. The profile counters below provide a way to check the number of samples independently.

| Tone | Passes | Mean ms per phrase | Peak magnitude | RMS | Clips | Nonfinite |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.44 | 4 | 5.550 | 0.602988 | 0.088196 | 0 | 0 |
| 1.00 | 19 | 1.058 | 0.606412 | 0.088935 | 0 | 0 |
| 0.18 | 4 | 5.575 | 0.594145 | 0.086674 | 0 | 0 |

The benchmark warms the instance, resets memory and measures successive passes. It estimates the smallest observed advance of the clock and accumulates at least 200 such ticks. With two endpoint ticks of timing uncertainty, that gives a target ratio of two to 200, or one percent. This controls one source of timing error. It says nothing about background scheduling, processor frequency or runtime compilation. The number of passes is adaptive. Nineteen passes at Tone 1 indicate that more repetitions fit into the observation interval.

Each pass includes copying input, clearing the output area, installing controls, calling the Wasm export and copying the result. The timing excludes source construction, compilation and the final statistics scan. At Tone 0.18, 5.575 ms divided by 1,636 is approximately 3.41 microseconds per block averaged across the offline render. The audio duration of a block is 128/48,000 seconds, or about 2.67 ms. The large difference is encouraging. A mean calculated outside the audio thread cannot certify that every live callback meets its deadline.

Profile builds a separate instrumented module using `profileMid`. The reported counts provide a direct check of the translation from repeat to control flow.

```text
function  block       executions
process   entry            1,636
process   $repeat0       209,408
process   $end0            1,636
step      entry          209,408
```

The head executes 128 times for each process entry. The helper receives exactly one call per iteration. Profile took 5.80 ms for one instrumented pass. Adding counters changes the module, so this is a separate measurement. The four-second, 1,500-block result from the agent fixture used 120 BPM. Its different block count follows directly from the shorter phrase.

### Why was Tone 1 faster?

The browser numbers suggest a hypothesis. During a rest, x is zero. In exact arithmetic the filter reduces to `y = (1 − a)p`. For a value of a strictly between zero and one, the response decreases towards zero. At a equal to one it reaches zero immediately for the finite previous outputs in this experiment. The distinction becomes significant when the response approaches the smallest positive values representable by a 32-bit float.

A **subnormal** is a nonzero floating-point value whose magnitude is smaller than the smallest normal value of its format. For a binary32 sample the boundary is 2 raised to the power −126. The spacing between successive subnormal numbers is 2 raised to the power −149. At these magnitudes a multiplication by a small coefficient can round to zero. Because the emitted expression evaluates the difference, product and sum separately, a nonzero last value can survive many silent samples.

For example, let u be the smallest positive subnormal and suppose last is −2u. With zero input the difference is 2u. Multiplying by 0.18 gives approximately 0.36u, which rounds to zero at this precision. Adding zero to −2u leaves −2u. The next sample can repeat the same calculation. The mathematical real-valued recurrence and the actual sequence of rounded operations diverge in a way that is inaudible but measurable.

### Testing the hypothesis with the actual Wasm

I ran a second experiment under Node 24.18.0 with the repository's `score(bass)`, `phrase` and `installCTK` functions. The input was the same mono phrase at 48 kHz. I instantiated the generated module once and used its verified region layout. Each trial reset memory and set Tone. The treatment cleared only the last state cell when its magnitude was below the binary32 normal boundary at the start of a block. The control left it untouched. Both runs executed the original Wasm bytes.

The only experimental change to the inner loop was the following line immediately before the call to the processor. Here `m` is a floating-point view of the default processor's memory. Index 257 belongs to last in this particular layout.

```js
if (clearTiny && Math.abs(m[257]) < 2 ** -126) m[257] = 0
```

A separate pass counted nonzero subnormal outputs. Keeping the scan outside the timing interval prevents the diagnostic work from dominating the measurement. The appendix contains the complete executable experiment.

I alternated the order of the two conditions across nine pairs at each setting and used the middle observed time. Alternating the order reduces the dependence on which variant runs first. An odd number gives a single middle observation. This small exploratory sample is sufficient to show the observed separation and ranges. It supplies no general estimate of browser performance across machines.

| Tone | Subnormal outputs, original | Subnormal outputs, treatment | Original median ms (range) | Treatment median ms (range) |
| ---: | ---: | ---: | ---: | ---: |
| 0.18 | 142,155 | 417 | 4.938 (4.513–5.829) | 0.953 (0.829–1.144) |
| 0.44 | 143,359 | 341 | 4.670 (4.446–5.038) | 0.908 (0.822–0.971) |
| 1.00 | 0 | 0 | 0.888 (0.814–1.004) | 0.942 (0.816–0.968) |

The final untreated state at 0.18 was approximately −2.8026 × 10⁻⁴⁵, the −2u value from the worked example. At 0.44 it was −u. The treatment still produced some subnormal outputs because the state could enter the subnormal range partway through a block. At Tone 1 there were none, and the treatment gave no timing improvement. This negative control matters. The extra branch alone did not make every render faster.

The experiment supports a link between persistent tiny state and the timing difference in this implementation. It does not identify the precise hardware instruction responsible or establish the floating-point mode of every browser audio thread. The Node loop also omits some copying performed by the desktop benchmark. Its absolute times should only be compared within the Node experiment. Clearing state changes numerical semantics, even at these small magnitudes. The shipped processor remains unchanged.

## Delivery and evidence

`workbench/document.mjs` packs the application and its workers. The final standalone HTML measured 1,085,736 bytes. Pulse still builds independently. The desktop ran in offline Chrome, including application replacement, export, permission renewal, editing and audio activation. These checks observe browser behavior and program results. Physical speaker output was not assessed.

The optional Slop package in `workbench/dist/patchos-slop` contains a separate entry document and manifest. A fixture simulated the host, asserted that only eval was offered, and invoked the actual editor and profiling APIs. The agent proposed a change to 120 BPM. A review step moved the proposal into the editor before installation. No live model call or PatchOS deployment was part of this experiment. The local authoring worker needs no account.

### What the offline document contains

The build script `workbench/os/build.mjs` supplies a page entry, stylesheets and named worker entries to the same document builder used by Pulse. This gives the runtime access to the source of each worker even when the browser opened a local file with no server. `host.ts` unpacks the requested script, creates a Blob URL, constructs a worker and releases the URL. The worklet uses a separate data URL with the processor source. These decisions are visible in the build and in the content security policy.

An early authoring implementation tried to call `new Function` with the editor contents. The offline page rejected dynamic evaluation under its policy. The working path follows the existing evaluator design. On an explicit build, the host appends a function body to the worker script before creating the Blob. The worker invokes the body with the builder API and returns a serialized candidate. Neither selecting an application nor opening a saved project runs the displayed JavaScript. A user who presses Build JSON is choosing to execute trusted code. The temporary worker and its timeout protect responsiveness in common cases. They provide no general sandbox for hostile code.

### Export, import and the limits of a saved project

The export exercise changed Tone to 0.44, saved the project, revoked Synth and then loaded the saved file. The top-level keys in the downloaded document were `version`, `connections`, `programs` and `tone`. In `workbench/os/project.ts`, `parseProject` checks the exact envelope, the supported version, the connection list and the five program names. The file limit is 2 MiB, and each embedded program has its own wire limit. An attempt to add an authority field was rejected in the repository checks.

![The pending project replacement listing the grants to be created](_assets/patchos-010.png)

Before confirmation, the open-file path checks each program with the existing service verifiers. While this takes place the current application still owns its audio. Choosing Install silently resets the draft store and creates a new rack. The previous installation's cleanup aborts work, clears timers, destroys grants, stops the voice and terminates workers. The replacement initially reports Stopped with five workers. Play starts it under the newly issued permissions. The test then applied Glass, destroyed the project and observed zero workers before Reset restored five.

There is a useful consequence for reproducibility. Saving the same file twice can reproduce the same program strings while producing different request identifiers, live tokens and sample histories when loaded. A meaningful comparison starts with the installed data, the chosen sample rate, a defined initial state and the same sequence of inputs. Comparing two unrelated screenshots of a running scope does not establish that two projects differ.

### What the coding agent can observe and propose

The hosted workbench exposes one tool named `eval`. The code in `workbench/os/assistant.ts` constructs an environment for a selected dialect and editor revision. It supplies a snapshot of installed programs, counts, event records, grant descriptions and the current compiler selection. The grant descriptions contain names, method lists and validity flags. The worker receives copies of those descriptions. It cannot submit one of them as a live kernel grant.

Here is the essential operation exercised by the deterministic fixture, formatted as an async tool body with score selected.

```js
lab.draft
  .map(s => JSON.stringify({ ...JSON.parse(s), bpm: 120 }, null, 2))
  .doc({ summary: "Agent tempo" })

const { plan } = await lab.compile()
const { metrics } = await lab.profile()
return { tempo: plan.bpm, blocks: metrics.blocks, requests: lab.os.events.length }
```

`lab.compile()` checks the candidate in the selected dialect. For score, `lab.profile()` uses the candidate plan to render a phrase, then measures an explicit processor override if one exists or the score's generated wire otherwise. This differs from selecting Perf while editing a score draft in the desktop. The desktop's measurement function takes its phrase from the installed plan. It can benchmark an accepted Pulse candidate, but an unapplied score edit alone does not change that plan. When two displays disagree about tempo or block count, identify the plan each one rendered before investigating timing.

![A simulated Slop session reviewing a candidate score](_assets/patchos-011.png)

*Simulated member session.* The fixture checked that only eval was offered and returned `{"tempo":120,"blocks":1500,"requests":0}`. The zero is the number of request records in the supplied snapshot at the time of the call. The proposed edit then passed Compile preview. Applying the proposal to the editor and installing the edited program were distinct actions. This checks the client-side protocol and the actual compilation path. It provides no evidence about the quality of model-generated proposals or access to a live provider.

## A final reading exercise

Begin with the bass playing and hold the phrase constant. Move Tone and locate the new request root. The number of dispatches tells you how many service methods ran. The absence of Prepare tells you the current player received a parameter update. It says nothing about the precise sample that first used the new value. Select a new note next. The score revision changes and the audio path must prepare a replacement even if the graph still contains the identical multiplication. Finally, alter a button label and observe which of those facts remains unchanged.

These operations give a practical way to diagnose the desktop. If the label changes but no request appears, start with the widget binding and event handler. If a request is denied, inspect the grant before examining the oscillator. If activation succeeds but the sound differs from the plan, inspect the selected Pulse override and the dry and wet gains. If the measured block count differs, derive the expected length from tempo, step count and sample rate. Each observation narrows the part of the implementation that can explain the result.

The central result of the project is that a user can change the description of a computation, the right to invoke it and the live state it operates on independently. The most informative failures occurred where these distinctions were incomplete. An obsolete snapshot reported an error on a replacement voice. A reply once inherited a revision that had changed after dispatch. A live slider can move before the downstream request succeeds. The workbench makes these differences inspectable, and the experiments show which claims still require a measurement outside the interface.

## Appendix. Reproducing the numerical experiment

Run this command from `workbench/` after the installation steps above. It uses the same esbuild plugin, score generator, signal generator and compiler as the workbench. The small context object supplies the in-memory mono buffer that `phrase` needs under Node. It has no audio output. The Node function constructor executes the local bundle and is independent of the browser's content security policy.

```sh
node --input-type=module <<'NODE'
import { build } from 'esbuild'
import { toolkit } from './toolkit.mjs'

const program = `
import { installCTK } from './pulse/src/ctk.mjs'
import { bass, score } from './os/score'
import { phrase } from './audio'

const { wire, plan } = score(bass)
const artifact = installCTK(wire)
console.log(artifact.verified.work, artifact.verified.regions)
const { memory, process: run } =
  new WebAssembly.Instance(artifact.module).exports
const m = new Float32Array(memory.buffer)
const context = {
  sampleRate: 48000,
  createBuffer(channels, length) {
    const data = new Float32Array(length)
    return { getChannelData: () => data }
  }
}
const samples = phrase(context, plan.bpm, plan).getChannelData(0)

function render(a, clearTiny, count) {
  m.fill(0)
  m[256] = a
  let tiny = 0
  const start = performance.now()
  for (let i = 0; i + 128 <= samples.length; i += 128) {
    m.set(samples.subarray(i, i + 128))
    if (clearTiny && Math.abs(m[257]) < 2 ** -126) m[257] = 0
    run()
    if (count) {
      for (let j = 128; j < 256; j++) {
        if (m[j] !== 0 && Math.abs(m[j]) < 2 ** -126) tiny++
      }
    }
  }
  return count ? [tiny, m[257]] : performance.now() - start
}

for (const a of [0.18, 0.44, 1]) {
  const times = [[], []]
  for (let n = 0; n < 9; n++) {
    for (const c of [n % 2, 1 - n % 2]) {
      times[c].push(render(a, c, false))
    }
  }
  const range = times.map(xs => {
    xs.sort((x, y) => x - y)
    return [xs[0], xs[4], xs[8]]
  })
  console.log(a, render(a, false, true), render(a, true, true), range)
}
`
const output = await build({
  stdin: { resolveDir: process.cwd(), contents: program },
  bundle: true, write: false, platform: 'node',
  conditions: ['ctk-source'], nodePaths: ['node_modules'],
  plugins: [await toolkit()]
})
new Function(output.outputFiles[0].text)()
NODE
```

The first line of output gives the verified work count and memory layout. For each coefficient, the next two arrays contain the number of nonzero subnormal outputs and the final value of last for the control and treatment. The final pair of arrays gives minimum, median and maximum milliseconds. When I reran this listing, all six sample counts and the final states matched. The medians at 0.18 changed to 7.88 and 1.41 ms. The direction of the effect survived, while the absolute times varied. The sample counts provide a more stable check of a reproduction than a particular timing.

## Chapter guide

Read the reports in order for the implementation sequence. For an editing exercise, start with the last two chapters and return to the score and audio chapters to follow the effect of an edit.

- [PATCHOS-002 · Shared workbench infrastructure](PROJECT%20REPORT%20-%20PATCHOS-002%20Shared%20workbench%20infrastructure%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-003 · Kernel and typed IPC](PROJECT%20REPORT%20-%20PATCHOS-003%20Kernel%20and%20typed%20IPC%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-004 · Programmable View and Event service](PROJECT%20REPORT%20-%20PATCHOS-004%20Programmable%20View%20and%20Event%20service%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-005 · Audio service and voice lifecycle](PROJECT%20REPORT%20-%20PATCHOS-005%20Audio%20service%20and%20voice%20lifecycle%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-006 · Synth score compiler and transport](PROJECT%20REPORT%20-%20PATCHOS-006%20Synth%20score%20compiler%20and%20transport%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-007 · Graphics and Frame programs](PROJECT%20REPORT%20-%20PATCHOS-007%20Graphics%20and%20Frame%20programs%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-008 · Telemetry and aggregate programs](PROJECT%20REPORT%20-%20PATCHOS-008%20Telemetry%20and%20aggregate%20programs%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-009 · Desktop and linked studios](PROJECT%20REPORT%20-%20PATCHOS-009%20Desktop%20and%20linked%20studios%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-010 · Project lifecycle and offline distribution](PROJECT%20REPORT%20-%20PATCHOS-010%20Project%20lifecycle%20and%20offline%20distribution%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-011 · Coding agent and Slop integration](PROJECT%20REPORT%20-%20PATCHOS-011%20Coding%20agent%20and%20Slop%20integration%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-012 · Application browser and runnable problems](PROJECT%20REPORT%20-%20PATCHOS-012%20Application%20browser%20and%20runnable%20problems%20-%20A%20Technical%20Deep%20Dive.md)
- [PATCHOS-013 · JavaScript builders and editable melodies](PROJECT%20REPORT%20-%20PATCHOS-013%20JavaScript%20builders%20and%20editable%20melodies%20-%20A%20Technical%20Deep%20Dive.md)

## Later

- Concurrent project owners would require separate visible transport and grant controls for each application.
- Historical source replay would require storing immutable program snapshots alongside request metadata.
- Live hosted evaluation requires a dedicated Slop application and a member session with a model budget.
