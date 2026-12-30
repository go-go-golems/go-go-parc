---
title: Image ownership and GPU completion in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 1e51069af9483eb377e2e8b65eccbe867f582d13
ticket: F12-COMPOSITION
---

# Image ownership and GPU completion in Glimmung

Classic, Glimmung’s tiled desktop environment, can display a running application both in a window and in a strip of thumbnails. The GPU reads the same image in two places. Meanwhile the application may finish its next image, resize its window or exit. This report follows the storage through those changes, using a live trace from the Framework Laptop 12 and a controlled test of the kernel.

Glimmung divides this operation across three programs. Browser owns the desktop image. Draw executes GPU work on behalf of producers and Browser. The kernel manages the memory behind each image and decides whether it may be reused. The first implementation milestone of F12-COMPOSITION adds a reservation for the destination of a Draw request and associates the temporary reads of other windows with that request. The desktop structure is described in [[PROJECT REPORT - F12-OS - Desktop environments and retained composition in Glimmung]].

## Interpreting a live surface record

A surface is a numbered object containing one or more same-sized regions of pixels. Each region is a slot. The owner publishes a slot for display, and the kernel records the selected slot as its front. Here are the relevant fields from Shader's surface during the Classic strip trial, recorded by `scripts/05-inspect.py` in F12-COMPOSITION.

| Field | Value | Interpretation at this instant |
|---|---:|---|
| surface | 771 | Handle used to address the window |
| allocation | 771 | Identity of its current storage |
| revision | 697 | Version of the selected image |
| front | 1 | Slot containing that image |
| writeJob | 511 | Active Draw reservation |
| writeSlot | 0 | Destination for that reservation |
| freeMask | 4 | Bit 2 remains set |
| lastJob | 508 | Most recent successful Draw write |

A job is one numbered reservation to write a slot. Slots are numbered from zero, starting at the low bit. Start with the three bits `111`. Removing slot 1 gives `101`. Removing slot 0 gives `100`, decimal 4. This describes slot occupancy. A further check allows just one active Draw writer for the allocation, so a second Draw job cannot immediately start on slot 2. A queued publication also excludes its slot. In the special case of a one-picture window the current image can be repainted after the kernel answers its turn, the request to present that picture. Classic's direct reader requires multiple pictures because only such surfaces can set the desktop sharing flag in `surface_share`.

The equality of 771 and 771 is incidental. In the same sample, Pattern's handle 1026 addressed allocation 1284. In `kernel/surface.c`, `surface_exchange` swaps the names on two records when a replacement image becomes available. A grant and a cached GPU mapping established earlier can therefore describe the previous dimensions and bytes even when the caller supplies the correct window number. Each reservation compares the allocation supplied by the mapping with the current allocation.

## Drawing a Classic frame

The Inspector recorded placement keys `1, 1, 2`. Each placement supplies its own geometry. Draw builds a map indexed by source surface, checks that every occurrence uses the same allocation, revision and picture, then obtains one hold per distinct direct source. A hold pins a published slot for GPU reading. The two placements can use different rectangles while referring to identical bytes.

```text
Browser output                         Direct inputs
    reserve output slot, obtain job J
                                         hold Pattern front for J
                                         hold Shaders front for J
    submit geometry and await GPU
                                         release Shaders
                                         release Pattern
    finish J
    owner can request publication
```

The arrows of authority are important. Browser must own the output and give Draw access to it. The source must permit this viewer. The kernel checks the selected version and the active output writer in `surface_hold`. A caller cannot obtain a read by reporting a remembered revision alone. A successful write marks a slot drawn. The producer still decides when to submit a picture for presentation. For example, the owner can close a finished output before requesting presentation. A count of completed jobs cannot establish how many frames reached the panel.

The outer `request` in `js/services/draw/service.js` brackets the operation with `write` and `finish`. Within it, `classic` releases acquired holds in reverse order even when acquisition stops halfway through. The existing shared-input check also rejects an input used at two revisions in one drawing. Keeping that rule avoids any ambiguity about the pixels shared by the two placements.

## Cancellation and hardware lifetime

A JavaScript exception unwinds the service call. A command already accepted by a GPU can continue accessing memory. Two actions must occur at different times in that case. First remove the dead caller's authority to finish the job. Then return the storage when the engine can no longer access it.

In `kernel/graphics.c` the driver associates mappings and queues with a graphics context called a seat. `quiescent` checks for commands queued or executing and checks hardware rest. The writer check considers the seat holding the destination mapping. This is conservative because unrelated work on that seat can delay reuse. A failed write with unfinished work stays in the draining set. A reader whose mapping cannot be removed stays in the retiring set. `surface_turn` retries both. The kernel retains the backing while either reference exists.

The difference between close and release can be reproduced in `host/surfacetest.c`. Its `selection` case drives the kernel with controlled engine state. It holds slot 0, queues slot 1 and tries to write into both. Both attempts fail. A simulated busy reader delays the front change. After retirement, slot 1 becomes the front. A separate step kills Draw while the writer is busy. The test requires the reservation to survive until the driver reports rest and verifies that cancellation has produced no completed result. Finally the output owner exits during a write. The late completion retires storage and reports the closure to Draw.

This protects coordinated Draw operations. The surface owner still has its ordinary CPU mapping. These tests do not establish protection against arbitrary writes through that mapping, or recovery from hardware that never becomes idle.

## Host evidence

The host log `sources/a-ownership.txt` records job 1 on output 3851 with a read of allocation 3337 at revision 1742. The JavaScript harness reports 22 balanced writer jobs. Each reservation had one matching finish, including failed draws.

## Laptop evidence

An attempt is one request to compose the scene. The live log `notes/hw-runs/2026-12-30-composition-hw-a1.txt` records 168 submitted attempts in the Inspector sample and the disappearance of Browser output 1538 after closure. The live sample caught a writer. The relevant excerpt is `'freeMask': 4, 'writeJob': 511, 'writeSlot': 0, 'lastJob': 508`. The deliberately stalled reader is evidence from the host harness.

## Reproduction

To reproduce the controlled case, run the following in `book/kern/devloop` on the build host. Read the first rejected slot in `selection` before following the delayed retirement.

```sh
clang -O2 -fno-builtin -Wall -o out/surfacetest host/surfacetest.c \
  kernel/surface.c kernel/cover.c kernel/marks.c
out/surfacetest
node host/mixedtest.mjs
```

The real-machine check requires the F12 running the indicated revision and the Classic Scenes setup. Run `05-inspect.py` with the laptop address from the ticket's scripts directory using the repository root as the working directory. The recorded counts depend on timing. Repeated keys, advancing input revisions and removal of the output after exit are the properties to compare.

## Planned work after 1e51069

The next use of this boundary is a drawing whose first result is sampled by a subsequent shader. A private intermediate needs the same answer about memory lifetime even when it has no visible placement.
