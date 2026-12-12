---
title: "PATCHOS-009 – Desktop and linked studios"
aliases: ["PATCHOS-009 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-009]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Desktop and linked studios

How can a user explain one sound from a specific click? In the running instrument, select a Prepare record. The inspector restricts its display to that request’s causal root. The associated program selector opens Pulse. Select fmul in the JSON and then Wasm. The highlighted f32.mul in the capture belongs to the filter, while the nearby integer multiplies compute addresses.

## The operation under study

The desktop shows one running patch, editable service programs and trusted diagnostics. Selection belongs to an accepted revision. Reuse the dock, CodeMirror and Pulse stage listings. Join causal records to the current service and revision. Keep Verify separate from Apply so editing a failed draft leaves the accepted artifact accessible.

```text
Patch Studio → IR Studio → System Inspector → selected program
```

![Tracing a live PatchOS request to a floating-point multiplication](_assets/patchos-trace.png)

The lower left panel records a sequence of requests. The number shared across Event, Play, Prepare and Activate identifies their causal root. Each request also has its own request number. A reply belongs to one request. The number attached to a service shows the installed revision observed at that boundary. A later observation of the same service is not evidence that it processed the same request.

The central editor keeps a draft per dialect. Verify records its result alongside the dialect and the exact text that was checked. Changing a character removes Apply eligibility until another verification. The compiler graph can still display the installed processor after a rejected edit. Pulse inspection uses the actual CodeMirror JSON positions, CTK objects and instruction contributor rows. The interpreted services instead expose summary data such as work or widget count.

### Separating inspection from execution

Clicking a trace record selects the associated current program only when the recorded revision matches. The trace cannot reconstruct a discarded historical program. Pinning a value records a selection for comparison. Revision identity matters because dense numeric IDs are meaningful only within one compiler report. The profile command renders the accepted phrase in a separate instance so it cannot change the audible filter state.

## Reading the implementation

This excerpt from `workbench/os/studio.tsx` records the implementation at the PATCHOS-009 milestone. The line range starts at 147. Read it alongside `workbench/os/rack.ts` and `workbench/os/kernel.ts` and `workbench/Trace.tsx` and `workbench/Editor.tsx`.

```typescript
    focusRow(-1)
    show(null)
  }
  const ctx = {
    report,
    bytes: a.bytes,
    measurement: metrics?.a === a ? metrics.value : null,
    choose,
    fn,
    setFn,
    focus,
    related: linkedRows(report, focus),
    matches: [],
    open,
    pin,
    setPin,
    sites: {},
    values: r.ui.state,
    id: a === r.compiled ? r.revisions.pulse : 'draft ' + result.id,
  }
  const live = r.voice.live
  const score = JSON.parse(r.programs.score)
  const patch = async (next) => {
    try {
      const s = JSON.stringify({ ...score, ...next }, null, 2)
      await r.apply('score', s)
      if (kind === 'score' && text === JSON.stringify(score, null, 2)) draft(s)
    } catch (e) {
      r.error = String(e)
      refresh()
    }
  }
  async function run(apply = false) {
    if (busy) return
    const ac = new AbortController()
    job.current = ac
    install(apply)
    setBusy(true)
    try {
      const next = apply
        ? await r.apply(kind, text)
        : await r.verify(kind, text, ac.signal)
      if (!ac.signal.aborted) {
        show({ kind, text, a: next, apply, id: performance.now() })
        focusRow(-1)
        setFn(next.report?.rows.find((x) => x.op === 'p.fmul')?.fn ?? 'process')
      }
    } catch (e) {
      show({ kind, text, error: String(e) })
    } finally {
      setBusy(false)
    }
  }
  async function measure(profile) {
    try {
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm os
```

The Chrome script in PATCHOS-009 started playback, changed Tone to 0.44, installed Bars as frame revision two, followed Prepare to Pulse and selected the multiplication before opening Wasm. An empty object failed Pulse verification. After Stop and revocation, Play gave Authority denied. The final screenshot shows the earlier active phase of that run.

## Failure analysis and limits

The first instrument grid used the class patch. The browser measured a 1,020-pixel minimum content width in a 546-pixel tile. Existing styles made the right-hand controls inaccessible without scrolling. Renaming the class to instrument and using an explicitly shrinkable grid restored the sixteen steps in the visible pane.

The diagnostic trace retains compact rows, not a snapshot of every previous source. The selected revision describes the observed installation. Reconstructing a complete historical build after multiple replacements would require an explicit retention policy.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 11, 12. The corresponding `PATCHOS-009` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
