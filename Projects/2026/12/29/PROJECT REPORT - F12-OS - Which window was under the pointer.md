---
title: Which window was under the pointer
aliases: [Glimmung Classic Scenes]
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which window was under the pointer?

Pattern draws into memory owned by a C program. Shaders uses a separate drawing service. Tests is a page painted by Blink. To show these three windows in a moving overview, we need an image of each, a way to put those images together and an answer to a question that can arrive late. Which one occupied a particular point on the display?

> [!summary] Try it on the Framework Laptop 12
> [Generation 81](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-keep81.txt) is on the card with browserpipe version 31. In Classic choose the Scenes arrangement. Press Play in Pattern, then Scenes in the header. Overview moves the windows into a grid. Thumbnails shows a large window alongside its live miniature. Overlap changes the opacity of one window over another. Embed places one inside the other. Switch Base and Above and try Difference, Multiply and Screen. Done restores the original placements.

This work extends [[PROJECT REPORT - F12-OS - When a completed drawing may be shown]]. A completed drawing gives the next operation permission to read pixels. Completion alone tells us little about when a person can see those pixels.

## Follow one real picture

In [the overlap test](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-modes81.txt) scene 126 has two sources. Surface 1026 supplied revision 960. Surface 771 supplied revision 966. The editor's opacity was 0.65. The browser had read the number 125 from the panel just before submitting 126. The last recorded input stamp was still 94.

A surface is a set of image slots belonging to a producer. Its handle includes a generation. A revision here is the submission order of the front picture the kernel selected. Orders advance across producers. To count skipped pictures we would need the submission and display histories of each producer. The gap of six includes other producers. A scene serial identifies one output layout with its own collection of input revisions. The two producers advance independently. Each copy is stable for the draw. The two copies can come from different instants. The compositor publishes a single output picture after resolving the whole layout.

The browser knows where the editor is. A [program window](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/js/services/desk/ui/programs.js) supplies the position of the independent drawing within it. Reading the HTML pixels alone would miss that drawing. Reading back the entire desktop would include the previous overview. Instead the browser copies the original page for each visible tile. The kernel supplies the independent rectangles. The browser restores any page controls that belong above the drawing.

The owner opts into sampling when opening a multi-slot XRGB surface. In [surface_sample](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/kernel/surface.c) the kernel validates the owner, front, grants for every contributing part and the browser's own storage. It copies the front into single-slot scratch storage during one kernel turn. The browser gets no foreign address. It packs the clipped rows with opaque alpha into storage it retains until drawing finishes. This costs memory bandwidth. Sharing an address directly would also require holding the foreign slot until every reader retired. The simpler copy has a measured cost below.

Blink's [Classic controller](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/js/services/desk/ui/scenes.js) selects visible tiles of one arrangement. Private tiles prevent opening the view. Unavailable or ungranted program images leave the underlying page. The interface lets any two eligible tiles exchange roles. Embedding here is a live view, with four anchor corners and adjustable size. Selecting it focuses the original tile. There is no forwarding of arbitrary clicks into a scaled application, no capture of hidden tabs and no sharing grant to Internet scripts. Mesa was absent from the laptop. The moving tests used Pattern and the rectangle shader renderer.

## One source, two views

The [Viz bridge](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/user/browser/echo.cc) registers a tightly packed bitmap for each selected tile and makes it a child surface. The root pass references a child more than once when displaying thumbnails. Each reference supplies its own translation, scale and opacity. The frontend describes paint order from bottom to top. Viz reads the quads in reverse order. A separate pass for the blended child preserves the operation against the destination.

For a red background and cyan inset, the [Chromium test](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/sources/viz3.txt) checked the center, an uncovered point, a repeated miniature and the padding outside the output. Replacement yielded cyan. Difference and Screen yielded white. Multiply yielded black. These checks exercise the software renderer in the host build. The laptop runs check which scene was submitted and which producers advanced. Measuring the colors emitted by the panel would require a separate experiment.

## Why the first moving picture stopped

In [the initial run](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-first.txt) both images arrived. When we [looked again](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-alive.txt) Shaders had closed. It stops after a minute of receiving invisible replies. Once the composite covered the originals the kernel correctly stopped copying them directly to the panel. The producer still needed to know somebody was reading its work.

The fix makes the viewer relationship explicit. The visible composite counts for pacing. A direct flip remains separately accounted. A source change requests another scene. Browser damage in the tile area can request one too. A subscription can start before the first front exists. Otherwise a still picture that publishes only once could be missed. The next scene drops unused subscriptions. Process exit detaches them even if a buffer outlives its owner. [The host checks](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/sources/build3.txt) exercise both lifetime boundaries.

The [stationary pair](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-idle81.txt) stayed at scene 666 for four seconds, with no frame observer running during the wait. Done removed the scene output. This measures repeated scene production only. Other programs and the desktop can still consume time.

## When an input arrives

[console.c](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/kernel/console.c) carries the output serial onto the panel buffer selected for the flip. [The display driver](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/kernel/display.c) clears a reused buffer's previous label and reads the Intel plane's live address. [message.c](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/kernel/message.c) stamps the event when publishing it to the local browser. The historical rectangles matter because a newer picture may already exist in memory.

In [the coordinate test](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/host/scenehit.cc) point (20, 20) belongs to window 2 in scene 41 and window 1 in scene 42. Retaining the old rectangles allows a delayed press to select window 2. The history holds 64 layouts, matching the message queue depth. Queue depth does not bound delay. An expired pick is consumed without opening a different window.

In the first [mixed-window test](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-mixed81.txt) I assumed the middle window would be the second iframe. Classic reused the Tests frame and its document position was first. My test selected Pattern. The [corrected script](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/scripts/08-mixed.py) found the key of the HTML tile and invoked the selection callback with stamp 810. [The result](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-mixed-key81.txt) shows Tests selected and both browser surfaces gone.

| Check | Evidence | Limit |
| --- | --- | --- |
| Published motion | The touchpad service generated a circle through the F12 event queue. | The events began in software. |
| Choice during movement | The host ran the same point against two saved layouts. | This isolates the hit test. |
| Activation | The F12 callback used the HTML tile key and stamp 810. | The script supplied the key directly. |

One check remains open. Press a moving thumbnail on the laptop and confirm the selected tile. The plane address describes the active buffer at event publication. Sensor acquisition, row scanout and optical response are separate measurements.

## Spending time on the next picture

The [profiler](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/scripts/04-profile.py) samples browser callbacks and scene counters. It reads CPU0 ownership and the processor's package energy counter over two periods of Pattern's two-second status display. The energy unit is bits 12 through 8 of MSR 0x606, as used by the [power service](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/js/services/power/service.js). The watt figures include other package activity. Each row is a short observation. The median and nearest-rank p95 describe the sampled callback intervals.

| Thumbnail workload | Serials/s | Interval p50 / p95 ms | Package W |
| --- | ---: | ---: | ---: |
| [Pattern, two copies](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-strip-before.txt) | 29.88 | 33.4 / 36.3 | 9.30 |
| [Pattern, packed once](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-strip-after.txt) | 29.98 | 33.3 / 37.2 | 7.97 |
| [Pattern, overlap](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-pipe-first.txt) | 30.63 | 32.4 / 52.6 | 8.42 |
| [Two producers, serialized](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-pair80.txt) | 30.00 | 33.2 / 37.0 | 9.92 |
| [Two producers, overlap](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-pipe-pair.txt) | 47.27 | 19.1 / 33.2 | 12.14 |
| [Two producers, generation 81](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-profile81.txt) | 50.47 | 18.7 / 31.1 | 12.34 |

Compare within each workload. In the first three rows Pattern is enlarged and the editor has no native producer. In the last three Shaders is enlarged and both programs publish. Packing opaque rows during the original copy reduced median preparation from 16.46 to 11.92 ms in the first comparison. The browser still spent a median 17.269 ms submitting and waiting for completion.

The separate [CPU0 trace](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-trace80.txt) recorded 2,169 events without loss. Request 108089 reached the flip request in 1.630 ms and took another 10.851 ms to return. A serialized loop leaves that time unavailable to the next drawing.

The [three-slot implementation](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/book/kern/devloop/user/browser/scene.h) draws into a reserved third slot while one replacement is pending and the front is still visible. Before submitting again it collects the outstanding reply. The kernel's list of free slots can include the one being drawn. The browser excludes it when reserving the next spare. There is only one outstanding show.

This choice favors two moving applications. It cost an additional 2.22 package watts on generation 80. Dividing package power by throughput gives roughly 331 and 257 millijoules per submitted scene. Pattern by itself defaults to 30 pictures per second and gained little. Its p95 interval worsened. The number of tiles alone cannot predict update frequency. Damage already determines when work begins.

On generation 81 all 205 pre-submit samples reported the preceding serial as live. This measures submission cadence with a panel check. The earlier serialized runs queried the panel after waiting. The [final kernel trace](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/notes/hw-runs/2026-12-29-windows-trace81.txt) shows two distinct requests and their individual waits. Neither serial rate nor reply time measures end-to-end touch latency.

The median kernel sample took 1.472 ms inside 1.742 ms of total sampling IPC. Viz setup took 0.056 ms, aggregation 0.035 ms and software drawing 9.798 ms. Accelerating aggregation alone cannot save a millisecond in this scene. The next experiment worth running is to accelerate the scaled drawing while keeping the same input stamps and resource lifetime checks.

The [ticket guide](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/design-doc/01-from-a-lent-window-to-a-displayed-scene-and-its-input.md) gives the run order. The [investigation diary](https://github.com/wesen/2026-12-24--f12-os/blob/ef21314f39b4f4b1166e154de202874128b84b51/ttmp/2026/12/29/F12-WINDOWS--compose-live-windows-across-applications-in-classic/reference/01-diary.md) records the failed attempts, service versions and checks.
