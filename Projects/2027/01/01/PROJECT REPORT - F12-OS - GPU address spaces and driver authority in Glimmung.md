---
title: GPU address spaces and driver authority in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 3104b5924e60008517bfedf1d95a8cfa3ecdbacb
ticket: F12-KERNEL-GRAPHICS
---

# GPU address spaces and driver authority in Glimmung

Glimmung runs its desktop compositor, rendering programs and display service outside the kernel. They still share a physical device. This report examines three decisions in the Framework Laptop 12 graphics stack. Who decides when a screensaver starts? Who determines which memory a GPU program can access? Who can change a register during recovery? Each question requires different information and a different kind of authority.

## Request authorization

A service call crosses two boundaries. The [system call dispatcher](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/ucall.c) checks the caller's permitted service and operation names in `may`. For a caller with a list, the end of each method name must match. An empty list means unrestricted access at this layer. This convention matters when evaluating claims about isolation. This audit covers the enforcement mechanism. It does not establish a restrictive permission list for every installed service.

The operation must then identify a valid object. For example, the [engine RPC handlers](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/rpc.c) pass the calling program's identity to the driver. Opening the device establishes a seat, the driver's term for a record containing the owner's identity, its command memory, the engines it can use and the images it has borrowed. The driver locates the record using the identity supplied by the kernel. A client cannot select another seat by including its index in a submission.

The [capability inventory](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k6-authority.txt) records the requester, the resource, completion and recovery for each path considered here. In particular, a service can own a picture without owning the right to change panel timing or reset a shared device.

## A decision that can leave the kernel

A manual request for the saver should start it immediately. Someone watching a film should normally see the film continue. The panel should still turn off after an unattended interval. These rules draw on the same input history.

Previously Saver called a kernel timeout predicate with four billion seconds to determine whether a manual request existed. It could then ask the same question with two shorter intervals. A tap between observations could change the input history under evaluation.

[Screen](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/screen/canvas.c) now returns the manual flag and elapsed whole milliseconds in one [RPC](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/screen/rpc.c). [Saver](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/js/services/saver/service.js) evaluates the following rule. The age of the last media notification is local to the service.

```text
if requested: start
if elapsed_ms <= 300000: wait
if last_media_age_ms > 300000: start
if elapsed_ms > 14400000: start
otherwise: wait
```

This preserves the existing five-minute threshold and four-hour ceiling to millisecond resolution. [Display](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/js/services/display/service.js) uses elapsed time alone. [Tiles](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/js/services/tiles/service.js) can reduce its refresh frequency immediately upon a request. The kernel still handles dismissal by input. A stalled service must not control whether the console can regain the display.

## GPU page tables

The GPU uses virtual addresses in command lists. The driver constructs tables translating those addresses into physical pages. A pool is memory allocated to the caller. A guest is memory lent to that seat by another component. The distinction affects the permissions on each final translation.

Consider an import of 513 pages. Each table holds 512 entries of eight bytes. [The mapping code](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/address.c) allocates two table pages. It writes 512 translations into the first and one into the second. The remaining 511 entries lead to a designated sink page. The padding therefore does not expose the memory following the imported buffer. A read import omits `ENTRY_WRITE`. A writable mapping includes it. The driver publishes the table contents before installing the parent entries.

A process can disappear before the GPU has finished reading its tables. In [the engine driver](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/graphics.c), `at_rest` examines engines using a seat, including the copy engine. During a kernel copy there can be no client seat on the engine itself. The display table can still point at a client pool. The [uses check](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/graphics.c#L1551-L1553) compares that table’s source with the seat being retired. A lost engine or one that cannot settle or put away its work makes `at_rest` return false. The address module's `gt_out_of` can unlink the borrowed range once the caller has established that outstanding access has ended. It redirects the parent entries to the sink hierarchy, flushes the changed table and frees the translation pages. Removing ownership metadata alone would leave hardware able to follow the old addresses.

## Register validation and device state

[The guard](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/guard.c) has no device pointer. It validates register ranges, fields and allowed values. For instance, the low word of a queue entry can be cleared or set to the supplied context descriptor. The engine driver knows which engines are enabled and supplies the expected descriptor. It also checks the current reset request and clock ownership. Keeping these facts in the driver avoids copying mutable recovery state into the validator.

These checks govern CPU register accesses. They do not prove the safety of arbitrary shader programs. The private [memory layout](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/address.h) and [register definitions](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/kernel/gpu/guard.h) remain internal driver contracts.

## Verification and limits

The [host run](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k6-driver.txt) passed 455 driver checks, 32 selected rendering checks and the scene contracts. The separate [timeout fixture](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/book/kern/devloop/host/saverpolicy.mjs) runs the actual service predicate at each threshold and checks that each decision takes one observation. The [QEMU run](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k6-idle.txt) exercised the policy change before the driver split, including key dismissal and service failure. All 28 checks passed. The combined hardware run below did not repeat the forced service failure or wait for the four-hour timeout.

The combined kernel [booted as generation 14](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/notes/hw-runs/2027-01-01-cycle56-k6-boot.txt). A [physical capture and transition run](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/notes/hw-runs/2027-01-01-cycle56-k6-live.txt) recorded panel content and produced 24 pictures in each direction with no reported misses. A [manual Weather request](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/notes/hw-runs/2027-01-01-cycle56-k6-saver.txt) returned `requested: true` at 1,800 ms. After dismissal the observation was false at 350 ms and the desktop was visible to the system. These runs test integration. They establish neither a power saving nor general isolation against malicious command buffers.

To repeat the host checks, run [31-driver.sh](https://github.com/wesen/2026-12-24--f12-os/blob/3104b5924e60008517bfedf1d95a8cfa3ecdbacb/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/31-driver.sh) from the repository root with the project build host available. For a focused review, trace `graphics_import` to `map_guest` and then trace `graphics_retire` back to the engine checks. The two directions explain why translation and execution can occupy separate files while their lifetimes remain coupled.
