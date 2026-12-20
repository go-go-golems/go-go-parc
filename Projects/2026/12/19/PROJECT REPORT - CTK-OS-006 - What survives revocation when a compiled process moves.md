---
title: "What survives revocation when a compiled process moves"
aliases:
  - CTK-OS-006 report
  - Keys in compiler-toolkit
type: project-report
created: 2026-12-19
date: 2026-12-19
updated: 2026-12-20
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/ctk-os-research
ticket: CTK-OS-006
branch: ctk-os/research
revision: "1d229abe43"
tags: [project, compilers, operating-systems, keys]
status: implemented
---

# What survives revocation when a compiled process moves

The receiving program asks for `read(1)`. We stop it, destroy its WebAssembly instance, and reconstruct the pending call in a new instance. In one execution the call returns 42. In another execution the document service never runs. Both process images occupy 179 bytes. The difference is the order in which the host delivers a request and revokes a grant.

This is a useful result for a system that can move running programs. Serializing a continuation gives us a way to reproduce a question. The right to have that question answered has its own lifetime. Keys makes the distinction observable using two compiled programs and the broker already used by the PatchOS desktop.

> [!summary]
> A local handle survives the move as an ordinary integer. Its interpretation depends on a table retained by the kernel. The broker checks the grant in that table against a live parent chain. Withdrawing the parent can still prevent a queued child operation from reaching the document.

## Two meanings for the number one

Start a program that knows a single integer and ask what it can do with it. Ordinary arithmetic can produce any 32-bit number. If the number by itself were sufficient to identify and access a document, one program could construct the name of another program's document. The host instead interprets the number relative to the calling program.

The two processes in this experiment have exactly the following entries after delivery. An entry is a host reference to a grant. The grant specifies the destination and a set of permitted method names.

| Slot | Sender | Receiver |
| --- | --- | --- |
| 0 | document, read and write | mailbox, take |
| 1 | mailbox, give | document, read |

Before delivery, the receiver has only slot 0. Trying slot 1 at that point encounters an unallocated index. Trying the sender's document index 0 finds a valid entry for a different purpose. The mailbox does not permit a read. These are distinct reasons to reject an operation. They give us two separate experiments for detecting accidental use of a global lookup table.

`Handles.install` appends a grant and returns its position. A revoked entry keeps its slot. That decision means an old integer cannot silently acquire the meaning of a newer grant in this prototype. A long-lived process would eventually need to reclaim entries. Before doing so it would need to distinguish a reference to a retired slot from a reference to its next occupant.

## What moves during a transfer

The producer is a small function that calls an imported operation with two integers. The first identifies the channel. The second identifies the source. The receiving program calls take and uses that result as its argument to read. Both are compiled through the WebAssembly frontend to Mid, the toolkit's intermediate representation. Courier identifies calls that can suspend and generates the functions needed to resume them. Two executions begin at separate exported entries with separate WebAssembly instances.

```mermaid
flowchart LR
  S[Sender slot 0] --> P[Parent grant]
  P --> D[Document]
  S1[Sender slot 1] --> G[Mailbox give]
  G --> T[Mailbox take]
  T --> R[Receiver slot 1]
  R --> C[Child grant]
  C --> P
```

The line from child to parent is a live relationship. The broker requires the child to use the same endpoint, to share the accounting owner and to request a subset of the parent's methods. An accounting owner tracks work and queue limits. Here both guests belong to one accounting domain. Separate tables identify their authority. Equating those two forms of identity would mistakenly grant the receiver every right charged to the sender.

Ordinary payloads undergo structured cloning in PatchOS. The broker recognizes grants by object identity. Copying the fields of the parent into a payload would create an object the broker has never issued. The mailbox therefore resolves the source index in the sender's table, derives a read-only child, and retains that child in a private pending slot. The take method installs the actual reference and returns a fresh index. Only integers cross into compiled code.

## Where execution stops

The receiver's request is a concrete instance of a general continuation problem. Immediately after take, the machine needs its result to produce the next request. Immediately after read, it needs the document word to return from the export. The host can suspend at either point. We choose the latter so that delivery has already happened and use is still pending.

```ts
const image = b.freeze();
b = Process.thaw(target, web, image);
const handle = Number(b.request!.args[0]);
```

The variable b now refers to an instance with no live JavaScript connection to the old engine. The driver still owns the receiver's table. It interprets the pending argument using that table. Moving the image into an unrelated table with an occupied slot 1 would be incorrect. A distributed migration protocol would have to authenticate which table belongs to the resumed process.

The image is small partly because the receiver contains no large changed memory region. Its size here measures a particular compiled suspension. It does not include the document, the broker or the code needed to instantiate the guest. Treating 179 bytes as the cost of sending a working process to a cold remote machine would omit all three.

## Observe the decision at dispatch

The most important measurement is whether the document method executed. The visible word by itself is insufficient. A caller could receive an error after an irreversible service action. We increment a counter in the read handler and compare it with the broker event sequence.

```text
after   give/queued give/dispatch give/reply
        take/queued take/dispatch take/reply
        read/queued read/dispatch read/reply
before  give/queued give/dispatch give/reply
        take/queued take/dispatch take/reply
        read/denied
```

Run `npm run -s demo -w os/keys` from a linked checkout with Node 24. Both runs return the local index 1. The first reports a result of 42 and one read. The second reports a denial and zero reads. A third experiment queues a read and synchronously revokes the parent before the dispatch turn. The pending job rejects with `Revoked` and the counter remains zero. This third observation depends on the broker's cancellation path. A check solely at submission would have allowed the job through.

### What can a dead handle tell us?

Run the same delegation three times and inspect the slot only at the end. In all three runs `receiver.describe()[1].live` was false. To recover the order of events, filter `k.inspect().events` on the running pair for the method `read` and record the handler counter separately.

![Revocation before the call or between queueing and dispatch prevents the read. After a reply, the read has already happened.](_assets/ctk-os-006-keys-revocation.png)

*The first two calls fail at different stages.* Only the middle run has both a queue entry and a denial. The final run returns 42 before the parent is revoked.

```text
revoke point    read phases                  outcome            reads
before call     denied                       Authority denied     0
after enqueue   queued → denied              Revoked              0
after reply     queued → dispatch → reply    42                   1
```

The middle row is reproducible without a timer. Using the pair `k` and the slot `h` returned by `take`, start the call, revoke the parent in the same turn and only then await the promise.

```ts
const pending = k.receiver.call(h, 'read', null)
k.revoke()
const outcome = await pending.catch(error => error.message)
const { events, reads } = k.inspect()
console.log(outcome, reads, events.filter(e => e.method === 'read'))
```

The broker has already accepted the message into its queue when `call` returns. Its dispatch callback has yet to select the job. This interval is the one a submission-only authorization check would miss.

A completed read is a different case. Once 42 is delivered, revocation cannot remove it from the caller's computation. For an asynchronous handler that has started changing the outside world, cancellation would need a protocol with that service. The current synchronous read demonstrates exactly the interval preceding dispatch.

## Reconstruct the policy

A reviewer can reconstruct the experiment from three obligations. The driver chooses the caller table independently of guest data. Derivation can only remove rights. Each use ultimately invokes the live broker. Removing any one obligation produces a different observable failure.

- A caller-selected table would allow a receiver to reach sender slot 0.
- An unchecked derivation would let a read-only recipient pass a writer to another party.
- A value copied at delivery would make the second run disclose 42 even after revocation.

The tests exercise those boundaries, including an attempted derivation of write from the read-only child. The next interesting question is what happens when a receiver has a pending read, the broker restarts, and the new broker has a different grant identity. Persisting slots alone cannot answer it. The parent relationship and the identity of the owning authority have to survive together.

## Reading the implementation

The experiment is in `compiler-toolkit` on `ctk-os/research`. Inspect revision `1d229abe43` with `git show 1d229abe43`. Paths below start at `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/ctk-os-research`. The intern guide and experiment record are in `ttmp/2026/12/19/CTK-OS-006--keys-delegating-and-revoking-authority-between-compiled-processes`.

- `os/keys/src/index.ts` — Handles, the private mailbox and the driver that freezes and restores the receiver.
- `os/keys/test/keys.test.ts` — The two revocation orders, slot aliasing, attenuation and queued cancellation.
- `os/pulse/os/kernel.ts` — How grant validity follows parent links and how revoke ends pending jobs.
- `os/courier/src/process.ts` — The compiled request and reply boundary.
- `os/textbook/lib/os5.js` — The teaching kernel's alternative object versions and revocation gates.
