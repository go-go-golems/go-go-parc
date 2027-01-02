---
title: Desktop placement and labelled input in a native compositor
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 5886857c1502f37640c3472107b2cfa2940063ae
ticket: F12-COMPOSITOR-FINAL
---

# Desktop placement and labelled input in a native compositor

## Ownership of a desktop picture

Classic is Glimmung’s tiled desktop environment. An application in Classic can appear twice in the same composition, once at its normal size and once enlarged. Both placements must sample the same published image. A pointer event delayed by the next layout edit must still select the application under the pointer at the time of the event. Milestone C of [the compositor project](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/tasks.md) puts both decisions in the native Compositor.

An application is rendered in Blink. [Browser](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/browser/scene.h) knows which local frames are eligible for export, their CSS rectangles and whether painting is necessary. It sends a bounded record to [Compositor](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/compositor/desktop.h). Compositor owns the destination surface and the mapping from each output label to the placements used to produce it. [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/js/services/draw/service.js) acquires the requested inputs together, runs the GPU commands and retires the reads. [Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/presenter/main.c) selects a submitted picture for the panel. Screen tracks the hardware observation of the panel slot.

## Layout contract

The local frontend sends `/browser/layout` a description in CSS coordinates. Browser rounds the two edges of each rectangle independently. This keeps adjacent rectangles adjacent when a fractional scale changes the number of pixels. It resolves local iframe names before transmitting the fixed [Layout record](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/graphics/layout.h) as a byte attachment to a service request.

The record contains a panel and destination field, the base surface and allocation, an epoch, and three bounded arrays. There are up to 16 source tiles, 16 regions of those tiles and 32 ordered placements. A placement identifies its source by index. It also carries its destination, clip, opacity, effect and optional mask. Two placements of one source use one reference to the same storage. The current mapping budget permits seven distinct input images alongside a destination.

An epoch identifies one layout revision. A key identifies an application source within the layout. A pose identifies a version of its content and controls. Compositor assigns a serial to each output attempt and uses that serial as the picture label for input. A new layout changes the epoch. A request to refresh an existing layout carries the epoch and output handle. Compositor can reuse the layout and still resolve a different image on every submission. The distinction matters for an application that redraws without moving. The [repair test](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/host/scenehit.cc) changes the allocation while retaining the same handle and revision. Every dependent placement needs repair.

## Authority and revision selection

The [Surface RPC layer](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/kernel/surface/rpc.c) checks the installed service identity for `scope` and `peek`. Browser has lost both operations. Compositor may request an accepted desktop base or a private image of the active base owner. An external Page cannot submit a local layout. The browser's export check independently prevents a private frame from becoming an application source.

A scope describes the set of allocations available to Draw for a specified output. A peek returns a proposed front, including slot and revision. A producer could change that front between the peek and submission. [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/kernel/surface/surface.c) checks all keys again in `surface_acquire_set`. If a front changed, the layout can be retried with fresh identities. One read reservation suffices for two placements of an identical image. The grant allows the entire allocation, so a crop cannot substitute for an independent private export.

```text
Browser              Compositor               Draw             Surface
layout(epoch) ------> scope(output, images) -------------------->
                      peek each distinct input ----------------->
                      sketch(keys, steps) ----> acquireSet ----->
                                               GPU, finish ----->
                      <----------------------- completion
                      label(output, slot) ---------------------->
                      show(output, slot) ----------------------->
hit(label, x, y) ---> retained placements
```

The diagram describes revision 5886857. Draw still receives serialized steps through `sketch`. Converting that operation to the prepared executor is the next milestone. Browser still authors animated layout changes. An ordinary update of a shared source can cause Compositor to redraw a retained layout directly.

## Repair and publication

The output has three slots. One may be read for display, another may have been submitted and the third can be written. A publication reply identifies reusable slots. The writer is excluded even when an earlier reply lists it as free. The first version of the [host fixture](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/host/streamtest.py) returned only the other slot, as for a two-slot clock. That left no spare beside the active writer. The corrected fixture enumerates the free slots of the actual allocation.

Each slot has its own record of damage. [The placement functions](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/graphics/placement.h) mark the destinations that reference a changed part. A redraw also includes later overlapping placements, since repainting a background can overwrite a foreground. An opaque layout can restore uncovered pieces from its previous coverage. For a mask, effect or translucent layer the implementation clears the field and redraws in order. Blending a translucent placement over its own previous result would change its colour on every reuse.

Presenter now supplies a lead to `screen.acquire` in half periods. [Three half periods](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/user/graphics/cadence.h) preserve the previous rule of targeting the next edge with half a period of rounding tolerance. The kernel applies that supplied interval to both wakeup and offer construction. An offered order still has to match the current token. A stale reply cannot select a newly submitted order.

## Delayed input

Consider the native test with two placements of source key 81. In the first layout the second placement starts at x = 50 and has pose 11. In the next it starts at 78 and has pose 12. A point at (55, 20) hits the old placement and misses the new one. A point at (80, 20) on the new label returns pose 12. The service retains the geometry under each submitted serial. It checks in reverse paint order so the upper placement wins.

The kernel supplies the input label. Browser queries that label and dispatches the action locally. The service stores geometry as soon as it sends the publication request. Surface may still be waiting to select that picture. The distinction is visible in the capture where the reply for serial 2 still reports live label 1. The [hardware test helper](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/15-browser.py) follows the existing readback procedure, which waits for the active label before sampling. The [geometry test](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/book/kern/devloop/host/scenehit.cc) separately exercises expiration of the 64-entry history. These are software checks. They do not measure the interval from physical contact to light output.

## Results on the Framework Laptop 12

The [generation 20 capture](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/notes/hw-runs/2027-01-01-cycle56-fc-layout.txt) records an exported tile on surface 1282 and an output on surface 1539. The source occupied 72 by 48 physical pixels. One placement was clipped and the other scaled to 144 by 96. The output field measured 216 by 96. The table describes one sequence with different work on each request. It cannot establish a speedup.

| Serial | Input revision | Placements painted | Child replays | GPU µs | Draw request and reply µs |
|---:|---:|---:|---:|---:|---:|
| 1 | 86 | 2 | 1 | 155 | 27,227 |
| 2 | 91 | 2 | 1 | 138 | 1,642 |
| 3 | 91 | 1 | 0 | 130 | 1,215 |

The initial samples both read `0x117acc`. After changing the application they both read `0x45c11b`. A point outside the clip remained `0x212622`. The third request changed placement alone. The source revision stayed at 91 and no new child raster ran. The first round trip includes service work and waiting. The three observations do not isolate compilation cost or support a general speedup claim.

The same run checked four blend modes with and without masks, a changed covered source, rejection after document replacement and release of the export. The [Room run](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/notes/hw-runs/2027-01-01-cycle56-fc-room.txt) ended at 514 frames, 513 seen and zero failed. The [guest log](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/c-guest.txt) records 25 software checks. Its stream fixture uses solid colours because the model cannot execute the full dial shader.

## Image size and reproduction

The [first hardware build](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/c-build.txt) exceeded the safe boot budget by 13,320 bytes. Each service includes a copy of the freestanding runtime. Compiling that common part for size preserved the optimization level of the service code. The [resulting image](https://github.com/wesen/2026-12-24--f12-os/blob/5886857c1502f37640c3472107b2cfa2940063ae/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/c-candidate.txt) was 8,311,816 bytes, a reduction of 24,576 bytes including alignment. The limit remains 8,323,072 bytes to accommodate older loaders and the sleep reserve.

Run `tools/far.sh run 'sh host/scenecheck.sh'` to exercise the native loop, geometry and grant checks. The historical guest and hardware measurements are tied to the linked Browser and the recorded kernel revision. Read the older and newer slot numbers beside the serials when investigating reuse. The slot recurs while the serial continues to advance.
