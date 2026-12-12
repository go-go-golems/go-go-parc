---
title: "PATCHOS-007 – Graphics and Frame programs"
aliases: ["PATCHOS-007 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-007]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Graphics and Frame programs

What can a visualization compute from an audio signal without receiving the live voice? At 48 kHz the audio callback executes 375 times per second. A display updating thirty times per second has no use for a queue of all those buffers. It needs an observation of the current signal with an explicit upper bound on computation.

## The operation under study

Frame programs read compact authorized sample snapshots and draw bounded geometry into a designated surface. Use a worker to interpret numeric expressions for each sample. Keep only the newest pending input, and draw a checked display list. A fixed waveform widget would make the visualization algorithm part of the host.

```text
Analysis snapshot → Frame interpreter → primitives → canvas
```

The host reads 256 time-domain values from the output analyser and takes every fourth value to form a 64-element vector. It computes the square root of the mean of the squared selected samples. This RMS describes the snapshot. It is independent of the offline RMS over the full render. A single transient between the selected points can be absent from this view.

A Frame program has two scalar expressions, a color and a primitive type. At point i the interpreter binds the index, sample, RMS and time. The default horizontal coordinate is ten times i. With a sample of one half, the line has height coordinate 80 + 135 × 0.5 = 147.5. The second program squares the sample and uses 145 − 420 × 0.25 = 40. The visual difference therefore comes from both the mathematical operation and the drawing primitive.

### The lifetime of a frame

The broker checks the active voice token before dispatch. The request handler owns a private worker connection. During a slow evaluation the host skips further observations. When the result returns, the host checks the current voice again before drawing. Rejecting stale replies at that point prevents a delayed image of the old voice appearing over a replacement. The renderer receives geometry and never gives the program a Canvas context.

![Bars installed as the second Frame revision](_assets/patchos-007.png)

Bars installed as the second Frame revision. Each column samples the waveform at a distinct time. The squared sample determines its height. These columns are time-domain measurements, not frequency bands.

## Reading the implementation

This excerpt from `workbench/os/frame.ts` records the implementation at the PATCHOS-007 milestone. The line range starts at 1. Read it alongside `workbench/os/frame.worker.ts` and `workbench/os/surface.tsx` and `workbench/os/rack.ts`.

```typescript
import { decode, expressions, between } from './language'
import { requireThat as check } from './kernel'
export const scope = JSON.stringify(
  {
    dialect: 'frame/1',
    shape: 'line',
    x: ['mul', 'i', 10],
    y: ['add', 80, ['mul', 'x', 135]],
    color: '#00a582',
  },
  null,
  2,
)
export const bars = JSON.stringify(
  {
    dialect: 'frame/1',
    shape: 'bars',
    x: ['mul', 'i', 10],
    y: ['sub', 145, ['mul', ['mul', 'x', 'x'], 420]],
    color: '#dd693a',
  },
  null,
  2,
)
export function verifyFrame(text: string) {
  const p = decode(text, 'frame', ['shape', 'x', 'y', 'color'])
  check(
    ['line', 'bars'].includes(p.shape) &&
      typeof p.color === 'string' &&
      /^#[a-f0-9]{6}$/i.test(p.color),
    'Unknown primitive or color',
  )
  const e = expressions(['i', 'x', 'rms', 'time'], 64)
  const x = e.compile(p.x),
    y = e.compile(p.y)
  function render({ samples, rms, time }) {
    check(
      Array.isArray(samples) && samples.length === 64,
      'Expected 64 samples',
    )
    const points = samples.map((n, i) => {
      const env = { i, x: between(n, -1, 1), rms, time }
      return [between(x(env), -640, 1280), between(y(env), -640, 800)]
    })
    return { points, color: p.color, shape: p.shape }
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

A constant half-scale vector generated exactly 64 positions in each case. At index one the points were [10,147.5] and [10,40]. Counting expression nodes across the vector gave work estimates of 512 and 640. A name outside the Frame environment failed verification.

## Failure analysis and limits

The negative test replaced the index with an unknown binding. There was no runtime exception in the accepted examples. A coordinate computed from a large but finite expression is still subject to a runtime range check.

Taking every fourth sample is a display approximation. It can miss peaks and introduce aliasing. The demo offers a bounded visualization rather than a precision waveform editor. The inspector must label this feed separately from full-buffer measurements.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 9. The corresponding `PATCHOS-007` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
