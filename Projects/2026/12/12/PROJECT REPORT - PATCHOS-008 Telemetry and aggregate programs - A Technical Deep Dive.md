---
title: "PATCHOS-008 – Telemetry and aggregate programs"
aliases: ["PATCHOS-008 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-008]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Telemetry and aggregate programs

How can an observer compute statistics without recursively observing itself? A successful request produces three records. An observer that increments a counter for each of them will report three times the number of successful operations. A useful telemetry language must let a user specify what constitutes an observation.

## The operation under study

An authorized observer reads bounded metadata about service messages. Aggregate programs update private numeric cells. Use a reducer over a sequence-numbered stream with a bounded history. Filter the observer path before delivery. Counting React renders would answer a different question from counting requests.

```text
Kernel events → filtered records → aggregate state → inspector
```

The default reducer selects an array cell by destination service. It computes the increment from a numeric predicate called dispatch. A queued message contributes zero, a dispatch contributes one and a reply contributes zero. Changing the increment to the constant one asks how many records were observed instead. A rejected message can have a queue record and a denial without an intervening dispatch, so dividing a total by three is incorrect.

The broker publishes a metadata copy to the trusted subscriber. The subscriber removes diagnostic text and skips destinations belonging to Telemetry. This exclusion has to precede buffering. Suppose a reduction of an empty queue caused a new Reduce request and its records were enqueued. Every tick would have new material even after the user stopped the instrument. A queue length bound would limit memory but would still permit a permanent cycle.

### Committing a batch

The interpreter copies its current cells once for a batch. It checks integer indices and additions before assigning the completed array. A rejected index cannot leave partially accumulated state visible. The producer retains a bounded queue and counts evictions separately. The consumer accepts only one outstanding batch. These rules keep slow inspection independent of worklet execution.

![Aggregate source beside unfiltered traffic](_assets/patchos-008.png)

Aggregate source beside unfiltered traffic. Include feeds exposes Snapshot and Reduce requests in the ledger. Visibility in the ledger and eligibility for a second reduction are separate decisions.

## Reading the implementation

This excerpt from `workbench/os/aggregate.ts` records the implementation at the PATCHOS-008 milestone. The line range starts at 1. Read it alongside `workbench/os/aggregate.worker.ts` and `workbench/os/rack.ts` and `workbench/os/kernel.ts`.

```typescript
import { decode, integer, expressions } from './language'
import { policy, requireThat as check, type RecordRow } from './kernel'
export const services = [
  'UI',
  'Synth',
  'Audio',
  'Graphics',
  'Counter',
  'Inspector',
]
export const aggregate = JSON.stringify(
  {
    dialect: 'agg/1',
    slots: services.length,
    index: 'service',
    increment: 'dispatch',
  },
  null,
  2,
)
export function verifyAggregate(text: string) {
  const p = decode(text, 'agg', ['slots', 'index', 'increment'])
  const slots = integer(p.slots, 1, policy.counters)
  const e = expressions([
    'service',
    'dispatch',
    'reply',
    'denied',
    'seq',
    'root',
  ])
  const index = e.compile(p.index),
    increment = e.compile(p.increment)
  let values = Array(slots).fill(0)
  return {
    work: e.work(),
    reduce(rows: RecordRow[]) {
      check(rows.length <= policy.history, 'Trace batch too large')
      const next = values.slice()
      for (const r of rows) {
        const env = {
          service: services.indexOf(r.to),
          seq: r.seq,
          root: r.root,
          dispatch: +(r.phase === 'dispatch'),
          reply: +(r.phase === 'reply'),
          denied: +(r.phase === 'denied'),
        }
        const i = integer(index(env), 0, slots - 1)
        next[i] = integer(next[i] + increment(env), 0, Number.MAX_SAFE_INTEGER)
      }
      values = next
      return values.slice()
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

A three-record synthetic request gave one dispatch and three total records in the Audio bucket. In offline Chrome the canvas received pixels, and the UI showed [0,2,3,3,0,0] after Play and Stop. The three Audio dispatches were Prepare, Activate and Stop. Comparing the trace across three further telemetry intervals after settling found no additional records.

## Failure analysis and limits

No failure appeared in the focused check. The actual trace did include Reduce records, which are useful for diagnosis. Only their delivery back into the aggregate input is suppressed.

The number of graphics snapshots varies with browser scheduling. Test the relation between dispatch records and counters on a captured run. Avoid expecting a fixed visual frame count. Counters reset on a new reducer installation.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 10. The corresponding `PATCHOS-008` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
