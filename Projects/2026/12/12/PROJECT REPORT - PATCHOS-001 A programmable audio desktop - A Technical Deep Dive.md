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

What must keep running after the author of an audio application has finished? A user expects the next button press to play a phrase, a filter adjustment to change the sound, and a scope to continue drawing. Each operation depends on persistent state. PatchOS assigns that state to services. The application consists of the verified programs installed in those services. JavaScript can construct the programs and then exit.

The experiment runs in a browser and uses the browser's audio device, rendering engine and worker scheduler. The term operating system here refers to application management within the page. The host creates owners, grants access, routes requests, schedules work and releases resources. The implementation exercises one active project at a time. Its most useful property for a student is that a running application, its source, and the requests it issues can be inspected in the same window.

![The application browser showing the score for Glass staircase](_assets/patchos-js.png)

*Figure 1.* The bass instrument remains active behind the source browser. Glass staircase is selected for inspection. Its program uses an index modulo four to construct four pitches. Only Start application creates a new installation.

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

*Figure 2.* The original integrated desktop before per-step pitches were added. The left pane renders the installed application. The editor contains the score and the graph describes the processor. The event count grows during playback because the scope consumes snapshots.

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

## Deriving the sound

The default phrase uses sixteen eighth notes at 110 beats per minute. Each step occupies 30/110 seconds and the full loop lasts roughly 4.36 seconds. For index i, the hit predicate compares the remainder of 5i divided by 16 against 5. The passing indices are 0, 4, 7, 10 and 13. At step 7 the pitch is 36 + 3 × 3, or MIDI 45. Its frequency is 110 Hz. An explicit pitch replaces the computed MIDI value. A muted step produces no event.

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

*Figure 3.* Select Prepare in System Inspector, then select the multiplication in Pulse and open Wasm. Source locations link the selected operation to compiler products. The score determines which notes sound. The selected instruction participates in filtering each sample of that sound.

## Replacement, observation and cancellation

Preparing an audio candidate can outlive the request that initiated it. `voice.ts` assigns a serial to the candidate. Stop invalidates pending work, and activation is conditional on current ownership. One check deliberately held a preparation promise open until after Stop. Completing it then produced no active voice. This is essential when several changes to pitch or tempo follow each other closely.

Graphics consumes a bounded snapshot from the active voice. A visual update can already be queued when a note edit replaces that voice. This happened in Chrome during the melody experiment. The token check correctly rejected the obsolete snapshot but the stale error obscured the new Playing status. The response path now checks voice identity before publishing either points or an error. Telemetry has a different problem. Its own reductions generate records. Excluding that traffic from the next batch prevents recursive self-observation.

The Perf pane runs an offline phrase through the compiler worker. The agent experiment profiled 1,500 blocks of 128 samples, or 192,000 samples. At 48 kHz that is four seconds of input. The elapsed benchmark time includes buffer handling. It cannot establish a real-time scheduling guarantee. Worklet statistics and the offline benchmark answer different questions.

## Delivery and evidence

`workbench/document.mjs` packs the application and its workers. The final standalone HTML measured 1,085,736 bytes. Pulse still builds independently. The desktop ran in offline Chrome, including application replacement, export, permission renewal, editing and audio activation. These checks observe browser behavior and program results. Physical speaker output was not assessed.

The optional Slop package in `dist/patchos-slop` contains a separate entry document and manifest. A fixture simulated the host, asserted that only eval was offered, and invoked the actual editor and profiling APIs. The agent proposed a change to 120 BPM. A review step moved the proposal into the editor before installation. No live model call or PatchOS deployment was part of this experiment. The local authoring worker needs no account.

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
