---
title: Recovering an interrupted desktop frame in Glimmung
tags: [project, f12-os, compositor, graphics, qemu]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: fde284ed48bbd001d4a9150e29abe283107148ec
ticket: F12-COMPOSITOR-CORE
---

# Recovering an interrupted desktop frame in Glimmung

Glimmung is an operating system for the Framework Laptop 12. Its desktop programs produce images independently. A native service called Presenter chooses images, draws the desktop into a hidden output buffer and asks the kernel to display it. If Presenter stops in the middle of a frame, the replacement has to find the outstanding work and decide which parts of the output it can still trust.

This report covers the software recovery work in F12-COMPOSITOR-CORE G and the simulator changes in F12-KERNEL-GRAPHICS. A host test now interrupts a panel transaction and completes it through a replacement process model. A separate guest test exposed a real instance of Presenter repeatedly stopping during composition. Repairing two memory-model errors took the QEMU render group from 23 unsuccessful checks out of 35 to zero. The laptop was off throughout.

## Ownership during presentation

An application draws into one physical storage location, called a slot. A publication makes a version of that image available to a consumer. A consumer can hold the slot while reading it. The display has output slots of its own. An output may contain parts of several application images, plus the desktop background, controls and a pointer.

These two sets of slots have different reuse conditions. The renderer can release an input after its last device read. The display may continue to read the composed output through another refresh. The kernel needs a record of both obligations even if the submitting process disappears.

[Presenter's request loop](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/user/presenter/main.c) normally has one acquisition outstanding. The kernel can answer with a choice of eligible source publications or with a panel job. A panel job lends the process a read-only description, readable input memory and writable access to a hidden output. A ticket identifies this instance of that loan. The program cannot return a different ticket and expect it to release the current loan.

```text
Producer               Screen and Surface              Presenter
   | publish                    |                          |
   |--------------------------->|       acquire            |
   |                            |<-------------------------|
   |                            |       offer              |
   |                            |------------------------->|
   |                            |       select             |
   |                            |<-------------------------|
   |                            |       acquire            |
   |                            |<-------------------------|
   |                            |       loan and ticket    |
   |                            |------------------------->|
   |                            |       present            |
   |                            |<-------------------------|
   |                            | revoke mappings          |
   |                            | submit panel slot        |
```

Submission is distinct from observing the display's active address. The previous report, [[PROJECT REPORT - F12-OS - Rendering desktop images and presenting them on the panel]], describes how the slot and its label are observed. This investigation concentrates on the earlier interval in which work has been assigned but has yet to produce a usable output.

## Preserving the outstanding request

The original host test called a convenience function to obtain a job for the replacement Presenter. The helper first queued work and then requested it. That was adequate for testing a stale ticket. It could also conceal a lost request, because the new queue operation supplied the event the test needed to detect.

In the revised [panel test](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/host/scanouttest.c), the original owner holds a ticket and an outstanding application question numbered 35. The test disconnects it. The replacement calls acquisition directly. No new producer publication or queue operation occurs.

| Observation | Reason to require it |
|---|---|
| Previous mappings, source pins and hidden-slot reservation are gone | The old process must have no residual access |
| Question 35 still waits | An interrupted copy produced no valid picture |
| A replacement can acquire immediately | The original request survived |
| Repair is required | The failed writer may have changed arbitrary output pixels |
| The old ticket cannot submit the new loan | A delayed message must not complete another job |
| The reply names frame one even after frame two is submitted | The outstanding caller receives its own result |

The same fixture refuses the base, output and descriptor mappings in turn. It also fails source acquisition after recording a pin. At each boundary it checks that the partial loan is gone and work remains queued. [The implementation](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/scanout.c) separates retiring access from releasing bookkeeping. This matters because the descriptor contains the addresses needed to remove the mappings.

The host fixture uses production loan code with simulated processes and memory operations. It proves the sequence of calls and the resulting counters. It does not execute processor page-table invalidation or an actual service restart over the message transport.

## Repair after abandoned rendering

Damage records what changed in the desired scene. Repair records what a particular output lacks. Even when all outputs have identical dimensions their repair sets can differ, because each was last used at a different time.

The [freestanding scene core](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/user/graphics/scene.c) represents placements with bits. These are small logical masks used by the scheduling tests. The panel separately uses pixel blocks. At snapshot time, the core takes the pending repair into a field named `painting`. Later scene changes can accumulate in `repair` while the draw is busy.

Consider [events 24 through 29](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/host/scene.events). The slot enters drawing with three placement bits set. An additional placement changes while it is busy. A cancellation for an earlier serial arrives first.

```text
time  operation                  drawing     pending
25    snapshot serial 207          0111        0000
26    move from 0100 to 1000       0111        1100
27    abort serial 206, stale      0111        1100
28    abort serial 207             0000        1111
29    snapshot serial 208          1111        0000
```

The move damages both the previous and current placement. After the executor stops using the canceled slot, the original repair obligation is combined with intervening damage. The next snapshot therefore requests mask 15. Replacing the pending mask would lose the new placement. Keeping only the pending mask would lose earlier changes.

This algorithm assumes the executor is finished touching the output before it reports an aborted draw. Sending a cancellation request to a GPU does not satisfy that condition. The [Surface retirement code](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/surface.c) retains imported backing until the device can release it. The host suite exercises that case with a simulated busy reader. A separate test detaches a source and replaces its allocation while a completion is outstanding. The old completion cannot install its image in the new source.

The native service currently uses the core for offer selection. The broader event replay tests scheduling semantics. The production panel still uses its own loan and damage machinery. A passing replay alone would overstate integration.

## Why a host rendering test passed and the guest failed

A graphics command references tables describing how to sample and combine pixels. One such table describes blending. The simulated engine rejected its contents with `a way to mix that is not known (0)`. It subsequently stopped at a primitive command. Most of the later failed checks were dependent skips.

The host version of the same reset and fill tests passed nine checks. The critical difference was between the two ways of submitting a table.

- The [host bridge](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/host/graphicstest.mjs) writes table bytes and asks the engine endpoint to make that range fresh.
- The [native guest bridge](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/user/js/main.c) had issued the processor's cache-line flush instruction directly.
- The [simulated graphics device](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/gfxfake.c) maintains separate arrays for the CPU view, device view and the last contents on which the two agreed.

A processor instruction can affect physical cache state. It cannot update a distinct array supplied by the device model. The problem arose before the blend decoder interpreted the table. Relaxing its validation would have made invalid data harder to diagnose.

The QEMU render tests boot with the software graphics engine enabled and drive the real service message path. The window case asks Draw to produce an image, publishes it through Surface and waits for Presenter to consume it. The correction in `66e9f67` calls `engines.fresh` for each table under `GFXFAKE`. That operation copies the specified bytes into the simulator’s device-visible memory. The byte offset is the start of the engine reservation plus the table's local offset. Ordinary hardware keeps the native cache instructions. Synchronizing only the touched ranges preserves the model's ability to expose other missing transfers.

After this change the [guest run](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/table-flush.txt) reached window composition. It passed 33 checks. The remaining two unsuccessful results were a window timeout and a dependent service skip.

## Locating the repeated Presenter failure

The window producer reported `surface.show: nobody took it in 5000 ms`. The [guest log](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/presenter-fault.txt) showed the same instruction address in successive Presenter instances. The watchdog stopped each after two seconds of processor time without a pause.

Resolving `0x405024` against the unstripped Presenter executable from that build located `piece` in the marks implementation. Disassembly showed `rep movsq`, a repeated copy of machine words. This established where execution stalled. It did not establish whether the copy count, input or output address was responsible.

The kernel's display code used a slot spacing of 9 MiB for the Intel plane. The simulated plane also uses this spacing to identify a slot in the register model. The virtual card stores frames consecutively in its own memory. The two calculations give different offsets for the same slot.

| Quantity for the guest mode | Value |
|---|---:|
| Pixels per row | 1,280 |
| Rows per frame | 800 |
| Bytes per pixel | 4 |
| Bytes in a virtual card frame | 4,096,000 |
| Offset of virtual card slot two | 8,192,000 |
| Offset given by twice the Intel spacing | 18,874,368 |

The [virtual display driver](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/dispfake.c#L168-L181) checks the end of a frame against `16 << 20`, or 16,777,216 bytes. The last value is outside it. A legal slot identifier had been translated using the wrong layout.

[The display loan](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/display.c) now resolves the physical address of the selected mapped picture in the simulated guest. [The Screen loan](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/book/kern/devloop/kernel/scanout.c) uses the same write-back memory type as the simulated driver's view. Physical Intel output retains the write-combining mapping. Both address and memory type changed in the same trial. The stall disappeared. This run cannot tell us which correction sufficed to remove it.

## Results and replication

| QEMU render group | Unsuccessful checks out of 35 | First problem |
|---|---:|---|
| [Static-cache control](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/render-control.txt) | 23 | Blend state |
| [Table visibility corrected](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/table-flush.txt) | 2 | Window publication timed out |
| [Output mapping corrected](https://github.com/wesen/2026-12-24--f12-os/blob/fde284ed48bbd001d4a9150e29abe283107148ec/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/panel-memory.txt) | 0 | None observed |

The final run passed three checks in `render.windows` and seventeen in `render.service`. The group also stopped a program with an unfinished rendering operation and successfully executed a subsequent fill. These are functional observations under QEMU. There is no measurement here of Intel throughput, physical display latency or power.

To repeat the software checks on the project's configured build host, use the repository at `fde284e`. The guest script builds in a separate directory and requires KVM and the project's simulator firmware on the host.

```sh
tools/far.sh run 'sh host/scenecheck.sh'
T=$(echo ttmp/2027/01/01/F12-KERNEL-GRAPHICS--*)
bash "$T/scripts/12-panel.sh"
```

As a small exercise, inspect the expected action at time 29 and predict the effect of dropping `painting` on cancellation. Only mask 12 would remain. The replay expects 15 and should fail. The guest test answers a separate question about execution across the user/kernel boundary. Neither experiment establishes that a physical device has stopped reading a page after a service dies. On the laptop, interrupt Presenter with a copy outstanding and record the engine completion, the active panel address at each refresh and the first reuse of the source and output. Check the two lifetimes separately.
