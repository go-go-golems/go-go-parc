---
title: Graphics driver cleanup and failure recovery
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af
ticket: F12-KERNEL-GRAPHICS
---

# Graphics driver cleanup and failure recovery

A GPU reset, a restarted compositor and an exhausted picture queue can each interrupt an animation. Each leaves different state behind. The Glimmung kernel cleanup examined the recovery mechanism for each case and removed experimental operations that changed state outside the requesting program.

## Kernel operations and authority

Glimmung gives a program a local view of a shared graphics engine. Its seat records its command memory and outstanding work. The device has a single physical set of registers. Two development calls allowed a program to change the driver's behavior on later resets or subsequent engine openings. A decision made by one caller could therefore affect a later client.

The original experiments answered specific questions. Would restoring the values observed at first use recover firmware settings after reset? Would two bits in registers `0xe4f4` and `0xe48c` change rendering behavior? A search for `graphics.known(` and `graphics.mend(` in the JavaScript tree at `3104b59` found a single caller in the `render.known` experiment. The production drawing path requested neither experiment. Leaving the switches disabled by default still allowed callers with access to the service to change that default.

The [engine methods](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/kernel/gpu/rpc.c) no longer register those calls. Their JavaScript wrappers, test-only dispatch, mutable flags and special register write permissions were deleted as well. A service can submit a drawing and ask about its completion. The kernel still controls engine recovery. Its internal C function `mend` visits engines in the `WAITS` state and calls `reset_alone`. This function remains independent of the deleted `engines.mend` RPC, which enabled rewriting registers.

## Register state across a reset

Two sets of register values mattered in [the driver](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/kernel/gpu/graphics.c). The first, `own`, records firmware settings when the 3D engine first becomes available. After a reset the driver compares the hardware with this record and logs changes. The second, `shared`, records state that may have been modified by an earlier program. Some registers take a mask specifying which bits a write may change. Restoring state across programs still requires those masks.

My first edit removed the mask field in both tables. The [host compiler](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k7-host.txt) and [guest compiler](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k7-combined.txt) rejected the shared table accesses. Restoring the second table preserved its original semantics. The distinction is useful during review. Restoring a later client's expected device state and enabling an optional experiment after reset are separate operations.

The [host fault fixture](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/host/graphicstest.c) places the simulated engine in `FAKE_STUCK` and submits work. It checks that the request ends through reset, the driver reports the lost firmware value and the next list completes. It observes attempted register writes during recovery and checks allowed words at the two registers. The old test suite included successful activation of the experiments. The removed assertions covered enabling and disabling bits, repeating changes at the next opening and restoring a register on demand. The replacement checks denial and forward progress. The net driver total fell from 455 to 445. The [result](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k7-inventory.txt) also covers 32 selected rendering checks. The forced stall took place on simulated hardware.

## Shared cursor ownership

Browser owns the local desktop and Page renders external content. Both can use graphics. Only the current local Browser should set the panel's shared cursor. A shortcut previously allowed two coordinates to move the current image without supplying its dimensions or movement identity.

The [Surface RPC table](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/kernel/surface/rpc.c) now checks the calling process against the service registry and requires explicit dimensions. The normal Browser request carries position, size, hotspot, pen information and a movement number. The driver can reuse the existing pixels if the shape has not changed. The [Surface fixture](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/host/surfacetest.c) calls the table with a Page identity, a two-coordinate request from Browser and a complete Browser request. The first two are rejected. The third reaches `hand_said`, the kernel function that updates the cursor and acknowledges movement, with movement number five.

## Build verification

A source move can quietly reintroduce privileged dependencies. The [build](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/build.sh) invokes the existing [dependency audit](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/host/graphics_imports.py) on user graphics, shared geometry and Presenter. Clang expands indirect includes. Only the public start and system call headers are accepted within the kernel directory for these sources. The [negative fixture](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/host/scenecheck.sh) deliberately reaches the private scanout header through a second header.

The [manifest selector](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/host/kernel_sources.py) also rejects retired paths and incorrectly conditioned simulator sources. The [combined guest link](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k7-guest.txt) reported 8,351,796 bytes of text, 44,272 of data and 8,024,736 of zero-initialized storage. The [linker](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/book/kern/devloop/kernel/kernel.ld) checks the actual span against 16 MiB. A file size alone omits zero-initialized memory. The guest completed 90 checks spanning desktop composition, Page paint, rendering, saver behavior and native Weather.

## Hardware recovery

[Generation 15](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/notes/hw-runs/2027-01-01-cycle56-k7-boot.txt) used an 8,291,288-byte kernel file. The tests deliberately interrupted live services.

- [Paper Clock](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/notes/hw-runs/2027-01-01-cycle56-k7-clock.txt) resumed after Draw replacement and again after Compositor replacement. The test required the original Browser process and exactly one live stream after each restart.
- [Noise Room](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/notes/hw-runs/2027-01-01-cycle56-k7-room.txt) retained surface 1795 across Compositor replacement. Its visible label advanced from 2147483656 to 2147483665 and the failure counter stayed at zero.
- [A two-slot producer](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/notes/hw-runs/2027-01-01-cycle56-k7-pressure.txt) selected slot zero and queued slot one for a future display time. A third paint attempt had no storage. Once presentation released slot zero, the next lease could use it. The receipt reported `seen: false`. This case establishes storage accounting without claiming the test image appeared on the panel.

To reproduce the first two layers of verification, run the ticket's [host](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/31-driver.sh) and [QEMU](https://github.com/wesen/2026-12-24--f12-os/blob/28ba0ebacd19de0f0bcfa5a444bb35b3e66a64af/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/32-combined.sh) scripts from the repository root. They use the project build host. Device evidence remains necessary for panel behavior. Service replacement on the laptop does not demonstrate every possible physical GPU fault, and the import check covers the named translation units rather than every program installed on the machine.
