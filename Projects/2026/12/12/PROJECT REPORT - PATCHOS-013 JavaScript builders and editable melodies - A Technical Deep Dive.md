---
title: "PATCHOS-013 – JavaScript builders and editable melodies"
aliases: ["PATCHOS-013 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-013]
tags: [project-report, patchos, typescript, browser]
status: active
---

# JavaScript builders and editable melodies

How can programs and note edits share a source of truth? A user who clicks the second step wants to hear a note. In the original bass score, the second step fails the hit test. Removing it from a mute list cannot make that predicate true. The same problem occurs when the user wants to raise a single pitch while preserving a repeating rule. The language needs to distinguish the default calculation from a deliberate exception.

## The operation under study

Supported inputs include trusted JavaScript authoring code and verified service JSON. Compile into the existing five languages. Directly evaluating JavaScript in the audio callback would bypass the verifier and retain user code during playback.

```text
JavaScript → AST → verified program → installation
```

An abstract syntax tree describes the operations that a service knows how to execute. For instance, the expression `add(36, mod("i", 4))` builds `["add",36,["mod","i",4]]`. The inner call constructs an array. No remainder is calculated in JavaScript. The score verifier later compiles this array into an evaluator that receives a different index for each step. A lambda passed to pitch runs once at authoring time and can compose expression constructors. A callback passed to use can add several overrides as a reusable fragment.

The UI stores explicit notes by zero-based index. A missing key evaluates the score expression. A key with a null value forces a rest. A number specifies the final MIDI pitch. The mute list suppresses any of those cases without erasing the override. The selected pitch is recovered from the plan using `69 + 12 log2(hz / 440)` and rounded to its originating integer. The inverse relation lets the UI display a note name without expanding the plan that crosses the audio service boundary.

```js
const accents = s => s.note(1, 43).note(3, null)
return patch.score().steps(16).wave("saw").bpm(110)
  .hit(1).pitch(({add, mod}) => add(36, mod("i", 4)))
  .level(0.65).decay(2).transpose(0).mute([])
  .use(accents).doc(s => ({summary: s.bpm + " BPM"}))
```

Frame and Aggregate use the same numeric constructors with different input names. UI offers widget and on methods for ordered controls and handler bodies. Pulse already has block, state, repeat and region access constructors. The printer emits calls to those existing constructors. Reading a project only formats data. Build JSON explicitly creates a Blob worker containing the body, receives the tree over a port and terminates the worker. The editor keeps custom JS locally. From JSON regenerates source when a graphical edit makes that JS stale.

![Editing a playing bassline](_assets/patchos-013.png)

Editing a playing bassline. The pitch cells for E2 and G2 correspond to entries zero and one in the notes object. A null entry holds step four silent. The graph still describes the audio filter.

## Reading the implementation

This excerpt from `workbench/os/author.ts` records the implementation at the PATCHOS-013 milestone. The line range starts at 19. Read it alongside `workbench/os/author.worker.ts` and `workbench/os/Source.tsx` and `workbench/os/Melody.tsx` and `workbench/os/score.ts` and `workbench/os/roundtrip.mjs` and `workbench/os/rack.ts`.

```typescript
}
const functions = Object.fromEntries(
  Object.keys(ops).map((name) => [name, (a, b) => [name, a, b]]),
)
function builder(kind: string) {
  const tree: any = { dialect: (kind === 'aggregate' ? 'agg' : kind) + '/1' }
  const api: any = {
    build: () => tree,
    use(fn) {
      fn(api)
      return api
    },
    doc(info) {
      const d = typeof info === 'function' ? info(tree) : info
      if (d?.summary) comments.push(String(d.summary))
      return api
    },
  }
  for (const field of fields[kind])
    api[field] = (v) => {
      tree[field] = typeof v === 'function' ? v(functions) : v
      return api
    }
  if (kind === 'ui') {
    api.widget = (...args) => {
      ;(tree.view ??= []).push(args)
      return api
    }
    api.on = (event, ...body) => {
      tree.events = { ...tree.events, [event]: body }
      return api
    }
  }
  if (kind === 'score')
    api.note = (i, midi) => {
      ;(tree.notes ??= {})[i] = midi
      return api
    }
  return api
}
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

The offline Chrome exercise changed step two to G2, step one to E2 and step four to a rest. It built a separate 123 BPM square wave program, verified it and applied it while playing. The first pitch read back as MIDI 60. The worker count returned to five. Structural comparisons passed for six projects times five dialects plus seventeen Pulse presets. A unit check inserted MIDI 69 into a rest and measured 440 Hz in the plan.

## Failure analysis and limits

The first browser run reported Invalid Snapshot payload. A queued frame from the previous voice failed its token check after replacement. Keep that check and report the error only while the same voice is active. Chrome also rejected new Function with an EvalError under the offline content security policy. The worker now uses the existing Blob source mechanism. Node's test harness can still compile test bodies directly. A truncated check piped into head produced EPIPE and the full rerun passed.

JavaScript is trusted author code. A worker separates computation from the UI but offers no general security isolation. Only installed trees are exported. Comments, function names, fragments and custom JS bodies cannot be reconstructed from the AST. The pitch selector uses absolute semitone pitches and the transport replaces its voice on each edit.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 1 and 2. The corresponding `PATCHOS-013` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
