---
title: "PATCHOS-012 – Application browser and runnable problems"
aliases: ["PATCHOS-012 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-012]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Application browser and runnable problems

How can a reader inspect the source of another application while the current one is playing? The application browser separates reading source from installing it. To observe the distinction, start the bass sequence and inspect the counter. The transport continues to advance while the reader studies a completely different event program. Starting the counter then releases the audio resources and creates fresh service state.

## The operation under study

The browser accepts installed PatchOS projects and a bundled set of complete projects. Each project has five programs and a Tone value. The connection list is fixed. Reuse the project representation in project.ts. A dropdown of score presets could demonstrate different melodies, but a problem about permissions requires different telemetry and a problem about counting requires different controls. A project makes those choices together.

```text
Applications → project strings → read-only Editor → Start application → new Rack → IR Studio
```

A programmer can ask three distinct questions about source. What is installed? What have I typed? What would another project install? The browser reads the first and third directly from program strings. IR Studio retains the draft separately in Redux. A draft may contain an incomplete expression, so silently substituting it for installed source would misrepresent the active program.

A second problem concerns resource ownership. A naive preview could construct a second Rack and render its controls. That would allocate workers and authorize connections merely to show text. Here the only new state is a selected item and program name. The native dialog handles focus. CodeMirror renders the selected string with read-only state and an uneditable content surface. Dismissing the dialog releases the view without changing the owner.

Consider Pair counter. Each press computes count plus two and emits one Ping. After two presses the displayed total is four and the dispatch count to Counter is two. Clear tally changes local state without sending a request. This experiment distinguishes three quantities that are easy to conflate in the inspector. A widget event can change state, emit a request and cause several trace records. No single count measures all three.

Glass staircase changes both the pitch calculation and the canvas program. Its repeating four-note pattern and bright filter make it possible to study modular arithmetic by listening. The Signal energy project instead fills every step and changes the decay to keep the waveform visible between attacks. In both cases the application is defined entirely by the checked strings and a parameter.

![Glass staircase in the application browser](_assets/patchos-012.png)

Glass staircase in the application browser. This milestone shows the JSON preview during bass playback. PATCHOS-013 adds a JavaScript view and keeps the same trees available under View JSON.

## Reading the implementation

This excerpt from `workbench/os/applications.ts` records the implementation at the PATCHOS-012 milestone. The line range starts at 1. Read it alongside `workbench/os/ApplicationsBrowser.tsx` and `workbench/os/main.tsx` and `workbench/os/studio.tsx` and `workbench/Editor.tsx` and `workbench/os/check.ts`.

```typescript
import { controls } from './ui'
import { bass, filter } from './score'
import { scope, bars } from './frame'
import { aggregate } from './aggregate'
import { connections, type Project } from './project'

export const defaults = {
  ui: controls,
  score: bass,
  pulse: filter(),
  frame: scope,
  aggregate,
}
function project(programs: Partial<typeof defaults>, tone = 0.18): Project {
  return {
    version: 'patchos/1',
    connections,
    programs: { ...defaults, ...programs },
    tone,
  }
}
const change = (text: string, patch: object) =>
  JSON.stringify({ ...JSON.parse(text), ...patch }, null, 2)
export const glass = change(bass, {
  bpm: 135,
  wave: 'triangle',
  hit: 1,
  pitch: ['add', 60, ['mul', ['mod', 'i', 4], 3]],
  decay: 4,
})
export const denials = change(aggregate, { increment: 'denied' })
const tally = change(controls, {
  view: [
    ['button', 'Add pair', 'Pair'],
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

Chrome opened the native dialog and CodeMirror reported readOnly true in isolated probes. The offline run inspected Glass staircase during playback, started Pair counter, observed Total · 2 and five workers, then started Signal energy silently and reached Playing on request. All six examples passed the program checks.

## Failure analysis and limits

The original single-program example selector could change one draft but could not coordinate a new view, score and scope. A hardcoded bass label also survived a project change. The browser now supplies a title separately from the serialized document.

Starting an example replaces drafts. Export preserves the installed project only. A title is session metadata. Imported projects display a generic title. The catalogue uses the same mono services for every example.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 1 and 2. The corresponding `PATCHOS-012` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
