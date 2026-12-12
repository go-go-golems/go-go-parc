---
title: "PATCHOS-011 – Coding agent and Slop integration"
aliases: ["PATCHOS-011 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-011]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Coding agent and Slop integration

How can a model investigate and propose changes without holding kernel authority? The Pulse agent could already propose an edit to a processor. A desktop poses an additional question. Which program is being edited, and should that edit affect the application immediately? In PatchOS the answer is determined by the selected dialect, an immutable draft snapshot and a separate installation decision.

## The operation under study

A hosted signed-in session uses a single eval tool with a snapshot of workbench data. Offline use remains independent of Slop. Reuse the existing session, approval and evaluation UI. Add a PatchOS-specific workbench API over snapshots and reviewed proposals. Giving a model direct access to ports would bypass normal installation.

```text
Slop session → approved eval → detached snapshot → reviewed changes → verifier
```

The host shares the Slop conversation component and asynchronous evaluator with Pulse. It supplies a distinct session namespace, a manual for the current API, checks for draft validity and an implementation of compile and profile. A request for the recent Play records can be expressed as `return lab.os.events.filter(e => e.method === 'Play').slice(-4)`. The object contains cloned records, program texts, revision numbers and descriptive grant labels. Copying a label cannot create a grant.

Suppose a person asks to increase tempo to 120. The agent maps the draft string through JSON.parse, changes bpm and serializes the result. The test host invokes the Score verifier, obtains a new plan, and renders that plan through the Pulse worker. The output reports what the candidate would do. The installed instrument still has the earlier tempo. The user can inspect the changed lines, compile the proposal separately and apply it to the editor. The ordinary Verify and Apply controls then decide installation.

### Revisions and cancellation

The request captures an editor identity. Changing dialect, source or installed revision invalidates it. A worker returning after a project has closed cannot acquire the replacement project merely because the next editor happens to show the same program name. The host keeps direct parameter changes and navigation disabled in this environment. A single tool can express many computations, so the approval control matters more than the number of tool schemas.

![Simulated Slop session](_assets/patchos-011.png)

Simulated Slop session. The deterministic fixture invoked the real eval tool and produced a tempo edit. Compile preview succeeded, but the proposal still requires a separate editor action. This capture demonstrates the client protocol without contacting a model provider.

## Reading the implementation

This excerpt from `workbench/os/assistant.ts` records the implementation at the PATCHOS-011 milestone. The line range starts at 18. Read it alongside `workbench/agent.ts` and `workbench/AgentPanel.tsx` and `workbench/evaluate.ts` and `workbench/eval.worker.ts` and `workbench/os/studio.tsx`.

```typescript
  async function test(action: string, candidate: string, options, signal) {
    check(valid() && !r.closed, 'Draft changed')
    const result = await r.verify(kind, candidate, signal)
    if (action === 'compile') {
      const { bytes, module, ...report } = result
      return report
    }
    check(
      kind === 'score' || kind === 'pulse',
      'Measure a score or pulse draft',
    )
    const plan = result.plan ?? r.plan
    const wire =
      kind === 'pulse' ? candidate : (r.score.override ?? result.wire)
    const rate = r.voice.live?.player.ctx.sampleRate ?? 48000
    const samples = phrase(
      new OfflineAudioContext(1, 128, rate),
      plan.bpm,
      plan,
    ).getChannelData(0)
    const values = { tone: between(options.tone ?? r.ui.state.tone, 0.01, 1) }
    const { metrics } = await r.rpc(
      'compiler',
      { wire, trial: { rate, samples, profile: action === 'profile', values } },
      signal,
    )
    return { metrics }
  }
  return {
    namespace: 'patchOS1',
    manual,
    language: kind,
    edit,
    valid: () => !r.closed && valid(),
    test,
    preview: (source, signal, done) =>
      test('compile', source, {}, signal)
        .then(() => done('Verified · ' + kind))
        .catch((e) => done(String(e))),
    snapshot: () => ({
      bank: Object.entries(r.programs).map(([name, code]) => ({ name, code })),
      os: {
        kind,
        programs: r.programs,
        revisions: r.revisions,
        counts: r.counts,
        events: r.k.events,
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm build && pnpm os
```

The offline fixture opened the actual hosted document and injected a simulated signed-in session. It asserted exactly one tool named eval, approved the code and measured 1,500 complete blocks at 120 BPM. Sixteen eighth notes last four seconds at this tempo. At 48 kHz dividing 192,000 frames by 128 predicts 1,500. The captured request count was zero before installation. After review the score advanced to revision two with playback stopped. The Pulse fixture still compiled its Gain example to 144 bytes.

## Failure analysis and limits

No failure was observed in the two fixture runs. The fixture bypasses authentication, backend routing and provider selection. A successful preview cannot establish that a real model will select a valid edit.

The worker is appropriate for trusted local experiments. It is not a security boundary for hostile JavaScript. The signed-in service can receive the current source and tool results. No model credentials are present in the build. The standalone page remains independent of Slop and displays the API documentation offline.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 2, 12, 16. The corresponding `PATCHOS-011` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
