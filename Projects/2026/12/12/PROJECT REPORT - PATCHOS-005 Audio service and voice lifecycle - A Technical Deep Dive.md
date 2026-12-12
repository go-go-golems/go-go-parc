---
title: "PATCHOS-005 – Audio service and voice lifecycle"
aliases: ["PATCHOS-005 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-005]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Audio service and voice lifecycle

When is a new audio processor safe to hear? Preparing an instrument involves at least two asynchronous operations. The compiler must finish, then Web Audio must load the processor and acknowledge initialization. A click on Stop may arrive during either operation. The observable question is whether the old job can start sound after that click.

## The operation under study

An authorized session prepares verified Pulse/1 and a bounded mono phrase. A live voice consumes 128-frame blocks. A stopped or superseded job must never replace it. Use installCTK and inspect in the compiler worker. Reserve a candidate, then confirm activation against the current generation. A single mutable module would let late compilation replace a newer voice.

```text
Prepare → verified candidate → activation → worklet ready → live controls
```

At preparation the service validates the plan, invalidates previous preparation and remembers a serial. It compiles the inert Pulse text in a dedicated worker. The worker constructs the module from its own verifier and obtains the control layout from verified regions. The client supplies a desired value and never supplies its memory address.

Activation creates a player with a muted master gain. A successful readiness message is one condition for activation. The service must still own the same candidate and pending player, and the request must remain live. Only then does it retire the previous player and raise the new master gain. An aborted request closes its pending player. The candidate deadline covers a client that prepares successfully but never returns to activate.

### Why cancellation has two jobs

Stopping a computation releases resources. Invalidating its right to publish a result is a different operation. A worker can finish after a cancellation request. A serial comparison handles that late response even if the compiler could not interrupt its current synchronous pass. A control message checks the active token so a delayed change cannot alter a replacement program.

![Profile during playback](_assets/patchos-005.png)

Profile during playback. The right pane reports the offline render and worklet information separately. The offline computation includes buffer copies. It cannot tell us how much processor time the browser reserved for the live audio thread.

## Reading the implementation

This excerpt from `workbench/os/voice.ts` records the implementation at the PATCHOS-005 milestone. The line range starts at 42. Read it alongside `workbench/os/compiler.worker.ts` and `workbench/audio.ts` and `workbench/pulse/processor.worklet.mjs` and `workbench/os/check.ts`.

```typescript
  constructor(
    k: Kernel,
    public compile: Function,
    public url: string,
    public changed: Function,
    public create = (options: any) => new Player(options),
  ) {
    k.endpoint('Audio', {
      Prepare: {
        check: prepared,
        run: async (p, c) => {
          this.cancel()
          const token = this.serial
          const artifact = await compile(p.wire, c.signal)
          check(
            token === this.serial && !c.signal.aborted,
            'Superseded preparation',
          )
          const candidate = { ...p, artifact, token }
          this.staged = candidate
          const expires = setTimeout(() => {
            if (this.staged === candidate) this.cancel()
          }, policy.timeout)
          this.staged.expires = expires
          return token
        },
      },
      Activate: {
        check: Number.isSafeInteger,
        run: async (token, c) => {
          const a = this.staged
          check(a && a.token === token && !this.pending, 'Stale candidate')
          const p = this.create({
            id: token,
            controls: a.artifact.report.controls,
            initial: [],
            sequence: a.plan,
            values: { tone: a.tone },
            stats: (data) => {
              if (this.live?.player === p) this.stats = data
            },
          })
          this.pending = p
          const stop = () => {
            if (this.pending === p) this.cancel()
          }
          c.signal.addEventListener('abort', stop, { once: true })
          try {
            await p.start(
              url,
              a.artifact.module,
              null,
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os && pnpm os
```

A controlled promise held compilation open until after the broker delivered Stop. Resolving the promise left both live and staged empty. Two independent Wasm instances executed process, with 128 bytes for Gain and 241 bytes for Average / 4. The packaged page with compiler and processor reached 941,905 bytes.

## Failure analysis and limits

The delayed compiler returned an artifact after Stop by construction. The preparation rejected that obsolete result. A malformed empty Pulse document also failed installation. The test does not require speakers or timing assumptions.

The unit check covers the compilation race. An AudioContext can still be suspended by browser policy. Test actual readiness and output on a mounted page before drawing conclusions about sound. The service is scoped to one installed project and one live voice.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 8, 13. The corresponding `PATCHOS-005` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
