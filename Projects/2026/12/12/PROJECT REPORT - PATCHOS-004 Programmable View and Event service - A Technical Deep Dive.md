---
title: "PATCHOS-004 – Programmable View and Event service"
aliases: ["PATCHOS-004 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-004]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Programmable View and Event service

Can a button change state and issue a checked request after the author exits? Consider a counter that increments a field and notifies another service. The renderer knows that a pointer activated a button. It need not know which field to increment, which arithmetic to use or whether the operation should send a message. Those decisions are data in the installed program.

## The operation under study

A finite widget tree describes controls. Event programs compute scalar state and typed sends for the declared handlers. No imported script is executable. Verify references and effects before installation. Interpret a turn against copied state and publish the outbox only on success. Rendering an ordinary React callback per action would hide the operation from inspection.

```text
DOM event → Event program → state and effects → renderer and broker
```

A UI document contains a View and an Event table. Each interactive tuple declares its widget kind, label and handler name. The verifier collects the names and requires the table to have exactly those keys. A passive label instead refers to a field. This distinction prevents a misspelled field from becoming an invocation at run time.

Count starts at zero. Its first step assigns the sum of count and one. The next appends a Ping effect. The interpreter runs these steps against a private record. Arithmetic checks finiteness, and the only numeric control sent to Synth is constrained to the Tone interval. State becomes visible after evaluation. The returned outbox then passes to the trusted caller. Local success and downstream authorization are separate events. A revoked destination may reject a Ping after the counter has advanced.

### A useful language boundary

The numeric compiler returns closures over constants, known field names and arithmetic selected from a closed table. It never compiles source text supplied by an imported document. The recursion depth and node count bound the cost of evaluation because the grammar has no unbounded loops. The same expression form can compute a pitch or a plotted height with a different set of allowed names. Event operations remain specific to UI. The renderer uses ordinary React text nodes and typed inputs.

![A completed Count turn](_assets/patchos-004.png)

A completed Count turn. The rendered counter displays one. Read the inspector from the bottom up to find the outer event and the nested Ping. Several records belong to the same click.

## Reading the implementation

This excerpt from `workbench/os/ui.ts` records the implementation at the PATCHOS-004 milestone. The line range starts at 24. Read it alongside `workbench/os/ui.worker.ts` and `workbench/os/language.ts` and `workbench/os/view.tsx` and `workbench/os/check.ts`.

```typescript
        ['send', 'Ping'],
      ],
    },
  },
  null,
  2,
)
export function verifyUI(text: string) {
  const { view, events } = decode(text, 'ui', ['view', 'events'])
  check(
    Array.isArray(view) &&
      view.length <= 256 &&
      events &&
      typeof events === 'object',
    'Invalid View',
  )
  const state = { tone: 0.18, count: 0 }
  const names = new Set<string>(),
    handlers = new Map<string, Function>()
  for (const widget of view) {
    check(Array.isArray(widget) && widget.length === 3, 'Widget tuple expected')
    const [kind, label, name] = widget
    check(
      typeof label === 'string' &&
        label.length <= 64 &&
        typeof name === 'string',
      'Bad label',
    )
    if (kind === 'label') {
      check(Object.hasOwn(state, name), 'Unknown binding')
      continue
    }
    if (['status', 'surface'].includes(kind)) {
      check(!name, 'Unexpected binding')
      continue
    }
    check(
      ['button', 'slider'].includes(kind) &&
        /^[A-Za-z]+$/.test(name) &&
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm check:os && pnpm os
```

The first Count turn returned tone 0.18, count one and exactly one Ping with a null payload. The kernel delivered the outbox entry and recorded a reply. Replacing Ping with Install failed verification. Packing the UI worker increased the initial document from 816,419 to 818,666 bytes.

## Failure analysis and limits

The negative case fails at the send vocabulary check. It does not require a live broker to reject an operation outside the language. The integration exercise then checks delivery with an actual grant.

This first View is a flat ordered group of widgets with a fixed state schema. The trusted host supplies the transport status. General nested layouts and arbitrary user-defined state are outside this first grammar. Inspect a failed turn for accidental writes before extending it.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 5, 6. The corresponding `PATCHOS-004` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
