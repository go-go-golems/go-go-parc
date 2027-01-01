---
title: Desktop base publication and panel repair in a userspace presenter
type: project
status: active
tags: [project, f12-os, graphics, kernel, compositor]
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 40111fa4c5cba320e776e1e1ee8d665762eb8500
ticket: F12-KERNEL-GRAPHICS
---

# Desktop base publication and panel repair in a userspace presenter

Glimmung draws a desktop from a browser document and a set of independently updated images. A video or a GPU drawing can change while the surrounding HTML remains idle. A single frame therefore has two separate correctness requirements. The browser must supply a complete background, including the pixels under each window. The display service must reconstruct the visible result in the particular output buffer available this refresh.

This report covers B3 of F12-SKIA-BROWSER and K4 of F12-KERNEL-GRAPHICS. It follows one label through occlusion, explains how to move repair decisions across a protection boundary and documents the limits of the simulator evidence. The preceding report, [[PROJECT REPORT - F12-OS - Painting a browser page directly into a protected surface slot]], describes the CPU paint lease reused here.

## Components and ownership

The local Browser runs Blink and paints the desktop. The separate Page program displays external documents. Only the local program can request the desktop role. Desk controls the choice of view. Surface stores images and tracks readers. Screen controls view tickets and display loans. Presenter is a native service with an event loop, a selection algorithm and a panel painter. The copy engine can move rectangular image regions without running the software pixel loop over those regions.

| State | Authority | What it identifies |
|---|---|---|
| View ticket | Screen | Which environment may publish a desktop |
| Allocation | Surface | Storage that remains the same across successive paints |
| Paint lease | Surface | Temporary write permission for one spare slot |
| Front revision | Surface | The accepted contents from a publication |
| Layout epoch | Surface | An ordered snapshot of roots and their local parts |
| Output slot and display generation | Display | A physical destination within one configuration |
| Present ticket | Screen | One bounded transaction involving that destination |

A slot number can repeat after two or three intervening frames. Its meaning depends on the allocation or display generation. Software that remembers only the slot cannot distinguish a newly allocated blank image from a previously repaired one.

## Browser publication

[Window in glimmung.cc](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/user/browser/glimmung.cc) decodes the allocation description. Before painting, Browser asks Screen for a lease on a spare slot. The target given to Blink includes an address, a byte stride and the damage still missing from that slot. A repeated paint into an older slot may therefore cover more area than changed in the document itself.

The simplest way to preserve the background would be to copy each accepted paint into a separate desktop canvas. That would leave two independently updated storage histories. For example, a dirty rectangle that suffices for the browser’s newest slot may omit pixels missing in an older canvas that skipped an intermediate update. Each would need its own repair accounting. Instead, [canvas.c](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/kernel/screen/canvas.c) retains the last accepted allocation until the new front is ready. A change of front within one allocation can reuse output history. A replacement or change of display geometry invalidates it. An empty paint returns its lease.

The order matters on a view switch. Text can receive input while a previous browser operation is still outstanding. A later publication must prove that the lease still belongs to the selected environment. Screen checks this before installing the front. The input switch does not wait for an application paint. Browser also paints during startup, which is why checking only for a fully started service incorrectly rejected the first paint during development.

## Occlusion and pitch

In [the host exercise](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/host/surfacetest.c), the base has 65 usable pixels per row. Its allocation reserves 80 words per row and the output reserves 96. A 16-pixel window covers the left part of the image. Browser publishes the value 91 at columns 12 and 18 in row 1. The window contains 77.

| Coordinate | Base index | Destination index | Initially visible | After moving the window to column 32 |
|---|---:|---:|---:|---:|
| (12, 1) | 92 | 108 | 77 | 91 |
| (18, 1) | 98 | 114 | 91 | 91 |

These values are test words. The visible result at index 108 must change even if no producer paints at the time of the move. Using the output stride to index the base would fetch word 108 instead of 92. The [recorded test](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/base-host.txt) also checks that the last loan preserves storage across owner loss.

## From a source update to output damage

A placement gives the position, size and clipping rectangle of an image. Children use coordinates relative to the root. A child that restores part of its parent can put an HTML control above a native drawing. [cover_layout](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/shared/graphics/cover.c) intersects each child with its parent and constructs horizontal bands of constant visibility. Within a band, a lookup returns both the chosen image and the first column beyond the current span.

The kernel binds dimensions to real allocations. It still uses the shared geometry for visibility notifications, protected recording and validating patch clips. Presenter derives its own visible spans from the immutable layout. Only an active panel recorder needs an independent projection of movement damage in the kernel. A recorder can request a private-region mask or a window independently of which output buffer is available. Its pending changes accumulate between recording requests, whereas Presenter retires repairs on output acceptance. Extracting the recorder is a separate K5 task.

There are three sources of repair work.

1. Base changes arrive in a bit set. Each bit covers 16 four-byte pixels on one row. A base change can include a region subsequently covered by another producer.
2. Surface accumulates the local rectangles of every skipped turn through the selected turn. More than eight rectangles for one allocation expands the request to the full source, matching the publication limit. Presenter projects them through the current visible spans.
3. When the layout epoch changes, Presenter compares the old and new coverage. This includes a window's previous position. An unchanged source can become visible there.

The resulting logical delta is added to every output's outstanding damage. [marks.c](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/shared/graphics/marks.c) implements the actual bit operations. The kernel uses `marks_note` for a desktop delta. Presenter uses `marks_add` to distribute it across physical outputs.

```text
if the mode, dimensions or display generation changed:
    mark every output incomplete
collect base, movement and source damage
add the result to each output's debt
repair all debt of the selected output
save its identity and cursor area before returning the mapping
on acceptance:
    clear only that output's debt
    remember the area hidden under the software cursor
on refusal:
    invalidate the history
```

The explicit invalidation on refusal allows the implementation to update its working history in place. It avoids maintaining a second complete speculative history. Rotation and the firmware display path use freshly allocated staging storage and require full repair each time.

## Copy planning and authorization

[Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/user/graphics/panel.c) intersects visible bands with the output's debt. For GPU-drawn sources, cached CPU data can be stale. The plan specifies either a CPU cache operation or a copy for the aligned portion of a span. For example, a span starting at column 5 reaches the next four-pixel boundary at column 8. With a compatible source origin the CPU handles columns 5 through 7. The blitter can copy the rest. The existing 32,768-pixel crossover is inherited policy. The [F12-GL diary](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2026/12/25/F12-GL--the-3d-engine-from-javascript-a-triangle-and-the-way-to-opengl/reference/01-diary.md) records the 80 µs request cost for a 400-pixel pointer and the reasoning for the cutoff. See also [run 49, generation 24](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/notes/hw-runs/2026-12-25-cycle49-gen24-windows.txt). QEMU timings cannot calibrate this hardware choice.

```mermaid
sequenceDiagram
    participant P as Presenter
    participant S as Screen
    participant A as Surface
    participant G as Copy engine
    P->>S: acquire
    S->>A: Pin current base and source fronts
    S-->>P: Ticket and mapped descriptor
    P->>P: Resolve layout, damage and copy rectangles
    opt Drawn source needs CPU or device access
        P->>S: patch(ticket, batch)
        S->>A: Validate and resolve source indices
        opt Device copy
            A->>G: Submit and wait for completion
            G-->>A: Completion status
        end
        S-->>P: Accelerated source mask or rejection
    end
    P->>P: Repair remaining spans and cursor
    P->>S: present(ticket, pieces)
    S->>S: Revoke loans and submit
    S-->>P: Frame receipt
```

[The wire contract](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/shared/graphics/panel.h) has an eight-byte mask header followed by at most 800 ten-byte records, using the existing rectangle budget. Each record contains a source index and four destination edges. [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/kernel/surface/surface.c) derives the source coordinates from the admitted origin. It checks bounds, pitch-derived storage access, clipping, alignment, aggregate area and the shared device address space. The process supplies no bus addresses. A single batch amortizes the service call over the spans.

The caller already has a writable hidden output. These checks protect other allocations and the copy engine. They cannot guarantee that a faulty Presenter draws an aesthetically correct or even meaningful desktop.

The host [fault injection](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/host/surfacetest.c) makes the device unavailable in rounds 250–319 and returns an error before copying in rounds 320–399. CPU repair after cache maintenance is safe in this model because those requests never started. This test does not establish the real driver’s behavior on a partially executed list or stress every possible batch size. A lost engine may still be writing. [Scanout](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/kernel/screen/scanout.c) quarantines that destination and revokes the job. The descriptor itself is a loan. Reading the selected slot from it after `screen.present` would dereference a revoked address.

## Verification and limits

| Exercise | Evidence |
|---|---|
| Host replay with recording disabled | [1,229 patches in 129 rounds, zero differing points and zero bad patches](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/layout-console.txt) |
| Rotation, pointer and console | [24,017 checks in the same host run](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/layout-console.txt) |
| View replacement and Text takeover | [89 checks each with one and two simulated displays](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/base-view-local.txt) |
| Normal and simulator builds, real guest Browser and Page, revocation, rendering, display and loss | [72 guest checks, zero failures](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/layout-sim.txt) |

The guest's `render.windows` test compares drawn windows against CPU-painted equivalents. A correct result could still come from a permanent CPU fallback. [The harness](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/book/kern/devloop/host/rendertest.py) also queries `presenter.plans`. The observed cumulative counts at that point were 48 requests, 46 accelerated, two CPU and zero rejected. CPU includes requests for cache maintenance alone. These counts describe requests, while the host replay counts individual rectangles. The two totals have different units.

To repeat the work in the project build environment, run [the host script](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/25-console.sh) from the repository root, followed by [the guest script](https://github.com/wesen/2026-12-24--f12-os/blob/40111fa4c5cba320e776e1e1ee8d665762eb8500/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/23-panel-sim.sh). The guest script expects both linked browser programs on the build machine. It records their hashes and builds the normal kernel before enabling the simulated devices. Inspect the base revision, panel counters and free-page checks before interpreting the final total.

The F12 was powered off. This establishes software results for the observed fixtures. It leaves physical input-to-scanout latency, display tearing, cache coherence on Intel hardware and energy consumption unmeasured. The browser has eliminated a separate publication copy on this path. Rendering the final panel, updating an older slot and rotating a display can all still move pixels.
