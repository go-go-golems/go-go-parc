---
title: "PATCHOS-003 – Kernel and typed IPC"
aliases: ["PATCHOS-003 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-003]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Kernel and typed IPC

How does a service know which program is speaking and what that program may do? A Play message names a method. It also has a sender, an owner who pays for the work, and a target that may act on the request. A string supplied in a project can describe only the first of these facts. Trusted installation must establish the others.

## The operation under study

Trusted host code provisions owners, endpoints and scoped grants. Installed data refers to imports by name. Messages and replies are bounded structured data. Use registered handler closures, per-owner queues and one broker-owned trace. Recheck rights at dispatch, correlate replies, invalidate descendants on revocation and release pending operations on destruction. Direct calls would bypass the check when messages wait in a queue.

```text
Caller → scoped endpoint → fair queue → checked delivery → correlated reply
```

Consider a client granted Ping on a test endpoint. Provisioning creates an object in the kernel table. Deriving a second grant checks the owner, destination and method subset. Even a field-for-field copy of the original fails the identity check. This matters because serialized project contents can reproduce numbers and names exactly.

A grant can change between enqueue and dispatch. Suppose the parent is revoked immediately after the child has queued Ping. Revocation walks pending jobs, checks the complete parent relation and settles the outstanding promise. The dispatch loop checks the grant again before entering a handler. A late completion sees the closed request and cannot deliver a second reply. Cancellation propagates through the signal attached to a caller. Effects already committed to an external resource still need an explicit Stop operation.

### Why local verification cannot bound a conversation

A program that sends just one message per invocation can cause an unbounded sequence if another service responds with another request. The kernel assigns a common causal root to nested sends. Its remaining count decreases across branches. Depth separately bounds a chain. A token bucket per owner accounts for traffic initiated by distinct roots. A round visits at most one queued job per owner before yielding to another browser task. Two reserved pending positions accommodate Stop and Cancel during ordinary saturation. These are demo policy choices from the handoff. They provide no real-time guarantee.

![Revoked Synth grant](_assets/patchos-003.png)

Revoked Synth grant. Compare the denied status above the desktop with UI → Synth in the lower left. Audio has its own grant. Revoking the former prevents a subsequent Play request from reaching Synth.

## Reading the implementation

This excerpt from `workbench/os/kernel.ts` records the implementation at the PATCHOS-003 milestone. The line range starts at 107. Read it alongside `workbench/os/check.ts`.

```typescript
  ) {
    requireThat(
      this.owners.includes(owner) &&
        owner.live &&
        methods.every((k) => Object.hasOwn(this.endpoints.get(to) ?? {}, k)),
      'Invalid provision',
    )
    if (parent)
      requireThat(
        this.valid(parent) &&
          parent.owner === owner &&
          parent.to === to &&
          methods.every((m) => parent.methods.includes(m)),
        'Cannot amplify grant',
      )
    const g = {
      owner,
      from,
      to,
      methods: [...methods],
      id: ++this.serial,
      parent,
      live: true,
    }
    this.grants.push(g)
    return g
  }
  valid(g: Grant): boolean {
    return (
      this.grants.includes(g) &&
      g.live &&
      g.owner.live &&
      (!g.parent || this.valid(g.parent))
    )
  }
  private record(j: Job, phase: string, detail = '') {
    const { ctx, grant: g, method } = j
    const row = {
      seq: ++this.seq,
      owner: g.owner.id,
      root: ctx.root.id,
      request: ctx.request,
      from: g.from,
      to: g.to,
      method,
      phase,
      detail: detail.slice(0, 180),
    }
    this.events.push(row)
    if (this.events.length > policy.history) this.events.shift()
    this.observe({ ...row })
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check:os
```

The test made one successful call, tried an object copy and revoked a parent before delivery of another call. It observed one effect, five trace records and zero pending operations. The unknown object never acquired a trace identity. The successful call contributed queue, dispatch and reply. The revoked job contributed queue and denial.

## Failure analysis and limits

No failure was observed in the focused probe. The important negative result is that reconstructing the grant from its fields could not invoke the handler.

The kernel trusts endpoint implementations. Each service must associate its own installation with the owner and react to cancellation. The broker cannot undo a side effect already performed by a service. A useful adversarial exercise is to delay a preparation past Stop and check both the resource and pending counts.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 3, 4. The corresponding `PATCHOS-003` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
