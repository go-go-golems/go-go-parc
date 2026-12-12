---
title: "PATCHOS-006 – Synth score compiler and transport"
aliases: ["PATCHOS-006 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-006]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Synth score compiler and transport

How does a score produce a real program and a loop of notes? The first audible application begins with a predicate over integers. At step i it sounds a note when the remainder of five times i divided by sixteen is less than five. Evaluating that program gives a predictable test of the complete service path.

## The operation under study

A bounded Score program computes pitch, level and rests on a step index. The first instrument is monophonic. Tempo is structural and Tone is live. Evaluate score expressions into a phrase plan and construct a Pulse filter with the existing builder. Ask Audio to verify and activate it. A list of recorded notes alone could not express a rhythm algorithm.

```text
Play → Score → plan and Pulse → prepare → activate → status
```

The remainder sequence begins 0, 5, 10, 15, 4. Since five and sixteen have no common divisor larger than one, multiplication visits every residue exactly once. Exactly five residues pass the condition. The pitch rule adds three semitones for each increment of i modulo four to MIDI note 36. A step without a hit occupies time in the plan even though it produces no samples. A tempo of 110 gives an eighth note lasting 30/110 seconds.

The score worker returns two distinct products. It emits a plan for the existing phrase renderer and uses the Pulse wire builder to construct a one-pole filter. For input x and previous output p the update is p + a(x − p). A small positive a retains a large part of the preceding value. The processor writes the result to the output and the last-value region. Tone changes a separate scalar region so no filter history is erased. The compiler identifies the tone slot only after the normal region checks.

### The two identities in Play

The score revision chooses an immutable text snapshot from trusted project state. The desired generation belongs to the running synth session. Two Play requests for the same text still need separate generations. An older reply cannot safely activate merely because the editor text is unchanged. Audio issues a candidate token for the same reason. The worker that created the score never receives the control grant.

![The default score in Trace layout](_assets/patchos-006.png)

The default score in Trace layout. Follow the hit and pitch expressions at left, the processing instructions in the middle and the selected multiplication at right. The generated filter and the note plan describe different computations.

## Reading the implementation

This excerpt from `workbench/os/score.ts` records the implementation at the PATCHOS-006 milestone. The line range starts at 1. Read it alongside `workbench/os/synth.ts` and `workbench/os/rack.ts` and `workbench/os/compiler.worker.ts`.

```typescript
import { decode, expressions, integer, between } from './language'
import { requireThat as check, policy } from './kernel'
import * as w from '../pulse/programs.mjs'
export const bass = JSON.stringify(
  {
    dialect: 'score/1',
    steps: 16,
    bpm: 110,
    wave: 'saw',
    hit: ['lt', ['mod', ['mul', 'i', 5], 16], 5],
    pitch: ['add', 36, ['mul', ['mod', 'i', 4], 3]],
    level: 0.65,
    decay: 2,
    transpose: 0,
    mute: [],
  },
  null,
  2,
)
export function filter() {
  return JSON.stringify(
    w.moduleOf(
      [w.state('tone', 'f32'), w.state('last', 'f32')],
      w.fn(
        'process',
        [],
        'unit',
        w.block(
          'entry',
          [],
          [
            w.c('z', 'u32', 0),
            w.read('a', 'tone', 'z'),
            w.repeat('r', 128, 'z', 'step', 'a'),
          ],
          w.ret(),
        ),
      ),
      w.fn(
        'step',
        [w.p('i', 'u32'), w.p('acc', 'u32'), w.p('a', 'f32')],
        'u32',
        w.block(
          'entry',
          [],
          [
            w.c('zero', 'u32', 0),
            w.read('x', 'input', 'i'),
            w.read('prev', 'last', 'zero'),
            w.op('fsub', 'diff', 'x', 'prev'),
            w.op('fmul', 'scaled', 'diff', 'a'),
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

The arithmetic produced hits at indices 0, 4, 7, 10 and 13. CTK emitted 180 bytes. The broker delivered Play, Prepare, Activate, SetTone and Tone. An offline Chrome run of scripts/01-browser.cjs reached Playing, accepted 0.44 and returned to Stopped. No author worker participated.

## Failure analysis and limits

The first Chrome check timed out at Prepare. Extending the observation through the request deadline showed Request timeout. All three workers had handlers. Removing the Wasm module from the MessageChannel result and returning the encoded bytes restored delivery. The trusted host now compiles those bytes asynchronously. This isolates the failing payload change without establishing a browser-wide cloning rule.

The recompilation at the trusted boundary costs an extra compile operation. Recheck browser playback in the integrated desktop. This milestone supports a looped mono phrase and a fixed one-pole generator, leaving custom Pulse replacement to IR Studio.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 7, 11. The corresponding `PATCHOS-006` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
