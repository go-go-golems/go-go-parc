---
title: Controlling CPU writers and GPU readers for a desktop frame
tags: [project, f12-os, compositor, kernel, qemu]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b
ticket: F12-KERNEL-GRAPHICS
---

# Controlling CPU writers and GPU readers for a desktop frame

A renderer can save a copy by reading an application's picture directly. That choice creates a requirement for the entire interval during which the renderer may read it. The producer must be unable to overwrite that picture until the last read finishes. Checking a version at the beginning of the operation answers which picture was selected. The version alone says nothing about subsequent stores.

This report covers two operations added to Glimmung's Surface service. A producer can request temporary CPU write access to a single picture. Draw can acquire several published images for one rendering job in a single request. The operations address different sides of the same problem. The experiments exercise the underlying mechanisms in a host fixture and in a multiprocessor QEMU guest. The existing browser still has work to do before it can publish its desktop this way.

For the service boundaries and the panel descriptor, see [[PROJECT REPORT - F12-OS - Separating graphics contracts from kernel services in Glimmung]].

## Storage, access and presentation

A surface allocation contains a fixed number of pictures. Each picture starts on a page boundary so that the kernel can change its write permission independently. Presenter is the user-space service that selects images for the display. A producer can be writing one picture while Presenter uses another. The physical storage and the roles it serves therefore have different lifetimes.

| Term | Meaning in the implementation |
|---|---|
| Allocation | The memory backing a surface, identified independently of the handle through a resize |
| Slot | The index of a picture in that allocation |
| Front | The latest picture already selected for this surface |
| Turn | A submitted request to display one of the pictures |
| Lease | A temporary right of the owner to write a particular slot |
| Job | A Draw operation whose output and imported images remain associated through completion |
| Grant | Authority for a particular renderer and output to use the selected sources |

In the managed layout the kernel gives the producer write permission for one acquired slot at a time. Consider an allocation with two such slots. At first there is no front. A producer acquires slot 0, writes its contents and publishes it. Publication removes the producer’s write permission before the queued turn becomes eligible. If the producer requests another slot before selection, slot 0 is still excluded by the waiting turn. Once selected, slot 0 is excluded by the front. The producer may write slot 1. While the front and the queued turn occupy different slots, neither is available. The next acquisition must wait at the application level or be retried.

The [host tests](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/host/surfacetest.c) exercise the case where both slots are queued. They also ask a second owner to use a lease and attempt to use a previous lease after an abort. These cases verify the selection and ownership rules independently of the processor's memory protection.

## A writer in the JavaScript API

The following sequence shows the application-facing operations on linear XRGB storage. The test uses a complete repaint. Damage repair for partially repainted browser frames is a separate problem.

```js
const w = windows.open(1920, 1200, { managed: true })
try {
  w.beginPaint()
  w.clear(0xffffff)
  w.abortPaint()

  const first = w.beginPaint()
  w.clear(0x103050)
  await w.show()

  const second = w.beginPaint()
  w.clear(0x103050)
  w.fill(display.box(200, 100, 900, 500), 0x507030)
  await w.show()
} finally {
  w.close()
}
```

The [window client](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/js/bench.js) selects the managed layout at open, remembers the lease and supplies the chosen slot to the existing painting routines. Its `show` method publishes with the lease. The application still receives the usual presentation reply. The [guest test](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/js/tests/render.js) uses that sequence for the background under a set of GPU and CPU windows and checks that the second acquisition avoided the front.

The choice of layout matters. Ordinary engine destinations and video planes have their own access requirements. The protected CPU contract applies to managed linear XRGB allocations with at least two slots. Existing general allocations retain their previous mapping behavior. A grant attached to an ordinary input cannot retroactively withdraw an existing writable producer mapping.

## From a request to a page permission

The [Surface handlers](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/kernel/surface/rpc.c) carry the caller identity and request number into [the allocation code](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/kernel/surface/surface.c). That code checks the owner and allocation, removes occupied slots from a bit mask and chooses an available one. The kernel computes the range from its own allocation record.

```text
first virtual byte = owner mapping + slot × step
pages              = step / 4096
```

Here `step` is the distance in bytes between adjacent picture starts. A producer cannot choose the number of pages to make writable. The allocation already has a read-only owner mapping. Changing the permission on those pages avoids introducing another virtual address at which write access might survive a later revocation.

Both publication and abort remove write access. Publication first checks that it can allocate a turn. A retry of a waiting request has to look up its original question before checking a new lease. By the time a display reply is available, the lease has already ended. Revalidating that old lease on each visit would cause a successful submission to fail while collecting its answer.

The kernel also has ways to write a surface on behalf of another program. The managed layout excludes general engine mappings, direct producer write grants and the recorder's writable destination path. Imported GPU inputs use read-only device mappings. The restrictions are specific to the paths reviewed here.

## Testing an old translation on a second processor

An x86 processor can cache a translation from virtual to physical memory, including the permission to write. Updating the page table in RAM does not itself tell another logical processor to discard that cached translation. A test confined to a memory allocator can therefore pass even when an application can continue writing on another CPU.

[`proc_lent`](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/kernel/proc.c) changes the permission on borrowed pages, invalidates translations for the current address space and calls [`spread_forget`](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/kernel/spread.c). The latter records that the address space has changed, requests invalidation from processors currently running the program and waits for acknowledgements. A translation that is inactive at the time also needs to be treated as stale when the program next runs.

The [threads fixture](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/user/threads.c) uses two threads of a single process. The controlling thread requests a lease. The worker stores `0x123456` and signals that the store completed. The controller verifies that value, calls `abortPaint` and releases the worker for one final store. The [test driver](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/host/enginetest.py) requires distinct reported CPU identifiers and compares the fault address with the address returned by the allocation.

```text
paint: cpu 2 revoked cpu 1 slot 35184372088832
page fault, a write to 0x200000000000, at 0x40a36e
```

The address comparison matters. A fault on a null pointer would also end the program, yet would tell us nothing about the surface. Here the worker successfully wrote the allocation before the abort and faulted on the same address afterwards. The result demonstrates the architectural behavior observed in this run. The test does not inspect the CPU's translation cache contents or exclude every possible migration between the recorded CPU observations.

## Admission of a multi-image job

Before this change, Draw asked Surface for each direct image separately. A request for image A could succeed and install a device mapping before Surface learned that the requested revision of B was already stale. Correct cleanup depended on the caller reaching its cancellation path.

The [Draw service](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/js/services/draw/service.js) already collected unique inputs before building commands. The [graphics driver](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/js/drivers/graphics.js) now sends the complete set. The first three integers name the job, grant and output. Each following group of four integers is the [image key](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/book/kern/devloop/shared/graphics/image.h), in the order surface, allocation, revision and slot. The reply contains address, slot step, row stride, width and height for each requested key, in the original order.

```text
acquireSet(job, grant, output, keys)
    verify the current Draw instance and reserved destination
    validate every key against a granted, directly readable front
    for each distinct source
        map its selected slot read-only
        if mapping fails, retire all earlier imports
        retain the reader under the output job
    return the ordered descriptions
```

The first loop rules out stale inputs before any mapping is installed. The second loop can still encounter a resource failure. Both error cleanup and normal completion call the existing retirement logic. If a device cannot yet release a mapping, that logic keeps the corresponding read outstanding. An unsuccessful request can withhold all addresses from the caller while physical retirement is still pending.

The implementation uses the device's existing limit on guest mappings and the Surface table's existing job-owned mask. It also retains the first-reader cache flush for CPU-written inputs. Avoiding an intermediate copy and reducing cache maintenance are independent optimizations.

## Publication after drawing

A producer can ask Draw to render a slot and authorize Surface to publish that slot when the write finishes. This saves a separate return to the producer. It creates a second lifetime to track. The request can time out while the renderer still holds resources. Ending the request must revoke permission to publish a late result. Releasing the memory still requires the renderer to finish using it.

In the [linked test](https://github.com/wesen/2026-12-24--f12-os/blob/cd3b148/book/kern/devloop/host/publicationtest.c), the producer chooses surface 42 and slot 1. [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/cd3b148/book/kern/devloop/kernel/surface/publication.c) associates the request with drawing job 99. Job 98 cannot trigger publication. When job 99 completes for the authorized writer, Surface prepares `show` with arguments `[42,1]`. [IPC](https://github.com/wesen/2026-12-24--f12-os/blob/cd3b148/book/kern/devloop/kernel/message.c) forwards the original request number to Surface and starts the second timeout. The producer receives one final answer.

The test alternates completion, premature success, expiry during drawing, writer exit, caller cancellation and expiry during presentation. It runs 257 requests through a table with room for 256 live questions. This exercises reuse and checks that each old authorization disappears. It uses a simulated clock and a fixed authorization check. The separate Surface tests exercise the actual grant rules.

## Failure experiments and evidence

The [host capture](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/wire-linked.txt) includes checks through the real Surface operation table and request parser. The test models caller identity and device mappings. This isolates ordering and rollback from the device implementation.

| Experiment | Observation |
|---|---|
| Stale revision in the last key | The import counter did not advance |
| Inject failure on the second distinct mapping | The first mapping retired and both sources had no reader |
| Supply three references to two images | Two device imports, with the repeated address returned twice |
| Request the operation as the source owner | The renderer-only operation refused the request |
| Use the real request parser with two images | Returned addresses, strides and extents matched the expected order |
| Stop a writer while the device is busy | Retirement retained the reader until the device reported idle |

The [first guest run](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/paint.txt) passed the isolated write fault and failed 34 checks. A [JavaScript syntax error](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/paint-syntax.txt) in my test prevented service startup. I had reused `first` as a name for the initial slot and the initial copy-list count. Renaming the slot and checking the scripts before the build fixed that failure. The [clean guest run](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/lease.txt) passed all 64 checks, including four inside `render.windows` and the cross-CPU store. The [recorder regression](https://github.com/wesen/2026-12-24--f12-os/blob/cff7b25cb749eeeb6f462dbed4f0d00f7a0a216b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/watch-linked.txt) passed separately. Both kernel configurations linked.

To reproduce from the repository root, run the following on the project's configured build host through its wrapper.

```sh
ticket=ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction
bash "$ticket/scripts/17-sets.sh"
bash "$ticket/scripts/19-watch.sh"
bash "$ticket/scripts/18-paint.sh"
bash "$ticket/scripts/20-publication.sh"
```

A useful follow-up is to inspect the first two loops in `surface_acquire_set` and move the validation of the final key into the import loop in a disposable checkout. The stale-input test should now detect an import even if cleanup eventually restores the original state.

The next system-level test is a browser paint with a padded stride, a partially stale destination and a concurrent consumer. It must establish which bytes were repainted, repaired, staged and uploaded. A successful permission test alone cannot show that the browser avoided a full-frame copy. Physical GPU retirement and panel timing also remain open on the F12.
