---
title: "PATCHOS-010 – Project lifecycle and offline distribution"
aliases: ["PATCHOS-010 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-010]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Project lifecycle and offline distribution

What survives an export when authority and browser resources must stay local? The identity of a live voice depends on its browser context, a private worker connection and a particular kernel table. None has a portable meaning. A saved project must instead carry the information needed to reconstruct an equivalent installation.

## The operation under study

Portable JSON carries versioned source data, logical bindings and selected controls. Imported data is inert until explicit provisioning. Validate before changing the application. Create fresh owners, stop existing audio on teardown and release workers. Serializing the runtime store would retain stale identities and unportable references.

```text
Export → decode → validate → explicit provisioning → silent project
```

Export enumerates four fields. The version selects the project grammar. The programs map holds five independently decodable strings. The ordered connection list describes the fixed topology. Tone records the selected scalar. A half-written draft is deliberately absent. This means a user can save the audible program even while the editor contains a syntax error, provided the installed revision is also the one running.

A file is checked before reading when its size is known, and again as UTF-8 before parsing. The outer object must have the exact expected fields. The shell verifies each program through its owning service in preview mode and displays the requested connections. Approval creates a fresh application owner and new workers. The previous owner cancels pending calls, closes its player, releases polling timers and terminates its workers. This sequence uses local verification plus explicit provisioning instead of trusting a saved verified flag.

### Testing the meaning of fresh authority

A simple reload is a weak test. Revoking the old Synth grant before importing makes the distinction observable. Play after import must use a newly granted endpoint. It should also require an explicit user action even when the file was exported during playback. A new namespace may allocate the same small integer labels. Authority depends on object identity inside the new kernel.

![Project import awaiting approval](_assets/patchos-010.png)

Project import awaiting approval. The old voice is still active while the header lists the proposed grants. Install silently creates a new owner. A later Play starts its audio.

## Reading the implementation

This excerpt from `workbench/os/project.ts` records the implementation at the PATCHOS-010 milestone. The line range starts at 1. Read it alongside `workbench/os/main.tsx` and `workbench/os/rack.ts` and `workbench/os/README.md`.

```typescript
import { fields, policy, requireThat as check } from './kernel'
import { between } from './language'
export const programNames = ['ui', 'score', 'pulse', 'frame', 'aggregate']
export const connections = [
  'UI → Synth',
  'UI → Counter',
  'Synth → Audio',
  'Audio → Graphics',
  'Inspector → Telemetry',
]
export const projectBytes = 2 * 1024 * 1024
export type Project = {
  version: 'patchos/1'
  programs: Record<string, string>
  connections: string[]
  tone: number
}
export function parseProject(text: string): Project {
  check(
    new TextEncoder().encode(text).length <= projectBytes,
    'Project exceeds 2 MiB',
  )
  const data = JSON.parse(text)
  check(
    fields(data, ['version', 'programs', 'connections', 'tone']) &&
      data.version === 'patchos/1',
    'Expected patchos/1 project',
  )
  check(
    JSON.stringify(data.connections) === JSON.stringify(connections),
    'Unsupported connections',
  )
  check(fields(data.programs, programNames), 'Expected five programs')
  between(data.tone, 0.01, 1)
  for (const t of Object.values(data.programs))
    check(
      typeof t === 'string' &&
        new TextEncoder().encode(t).length <= policy.wire,
      'Invalid program length',
    )
  return data
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

Chrome 138.0.7204.168 in offline mode exported Tone 0.44 with exactly the four documented fields. The test revoked Synth, imported silently, played again and applied a new Glass score. Destroy reported zero workers. Reset returned to five live workers, zero recorded events and stopped audio. The subsequent build with lifetime cancellation produced 1,039,204 bytes before agent integration.

## Failure analysis and limits

The first Playwright text assertion timed out after 4500 ms. Browser output showed Tone and 0.44 separated by an input element. Scoping the locator to the widget label and matching its value fixed the check. The injected grant case was rejected by the project parser.

A valid project may still request surprising Play behavior from a permitted widget. Inspect its handlers before granting access. The export format preserves installed programs rather than stale runtime handles or an exact recording of the current audio history.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 13, 14, 15, 16. The corresponding `PATCHOS-010` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
