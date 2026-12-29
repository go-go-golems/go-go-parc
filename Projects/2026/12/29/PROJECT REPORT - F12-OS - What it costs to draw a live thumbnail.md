---
title: What it costs to draw a live thumbnail
aliases: [Glimmung GPU thumbnails]
tags: [project, f12-os, graphics, compositor, profiling]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What it costs to draw a live thumbnail

In a live test on a Framework Laptop 12, the graphics engine spent about 3.5 ms scaling three pictures. The software renderer had taken nearly 10 ms to draw the scene on the CPU. Those two measurements cover different amounts of work. When we put the graphics engine into the live desktop, the next picture took longer to prepare. This report follows the extra time into the browser and then into the instructions it used to write memory.

> [!summary]
> Classic now uses Draw for live opaque thumbnails. In the [shipping build](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-final.txt) median preparation fell from about 14.9 to 9.6 ms. Processor package power fell from about 12.4 to 10.5 W. The browser still takes private copies of the applications' pixels. How it writes the second copy changed the outcome.

## Reading the measurements

A surface is a numbered allocation holding one or more pictures. The producer publishes a revision when a new picture is ready. A view specifies where that picture appears. Chromium Viz combines the views into a drawing plan. Draw is the Glimmung service that translates a list of commands, called a sketch, into GPU work. A serial identifies a submitted scene. Each submission can contain several revisions and several views of one revision.

## What a window publishes

In Classic open the Scenes arrangement with Shaders and Pattern. Shaders renders on the graphics engine. Pattern supplies a separate changing picture. Choose Thumbnails and make Shaders the large tile. It appears again at the right. Both placements must use the same revision.

Take serial 119 in the [final log](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-final.txt#L27). Surface 2819 supplied revision 5496, surface 3074 supplied 5493. The browser sampled each once, merged it with the corresponding HTML and used the Shaders image twice. Sampling through [surface_sample](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/kernel/surface.c) checks the desktop grants on the window and its parts. The producer can now move on to a different picture.

Chromium Viz resolves each embedded surface to a list of drawing operations. The resource identifiers in the result are local to the compositor. [Batch](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/user/browser/echo.cc) looks up the child surface behind each identifier and checks the order, geometry, clip, sampling and opacity against the placements. An exact match means the browser can issue those placements as one sketch to the existing Draw service. This requires one pass with an opaque background. A group using a blend effect takes the software route.

This distinction decided how much of Chromium we needed to change. [Earlier timings](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-windows-profile81.txt) put the median cost of resolving a scene at 35 µs. Software rendering took 9,798 µs. We kept the first operation and measured a replacement for the second.

## Moving an image to the engine

The CPU can read a packed row of pixels at any address. Draw needs an allocation it can map into the graphics engine's address space. A row there may have padding. The browser uses a private surface per input. It grants access only to Draw. The [request queue](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/js/services/draw/service.js) checks the local browser's identity, each owner's name, separate input and output handles and the restricted grants. A cached GPU address cannot substitute for permission. The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/host/mixedtest.mjs) changes ownership after one successful submission to exercise that case.

The simplest implementation copied the rows, then called surface.fresh to flush the allocation. Some engine reads can bypass the CPU cache. The [kernel routine](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/kernel/graphics.c) visits every cache line to ensure the written bytes have reached memory.

In the [first live comparison](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-abba.txt) the two median upload times were 5.214 and 5.249 ms. Preparing a frame took 15.888 and 15.836 ms, against 14.767 and 14.693 ms for software. The offscreen setup had prepared the inputs once before timing began. A live drawing must replace them on every change.

In the [browser source](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/user/browser/scene.h), Upload writes into the texture, Draw passes its handle, and Compare reads the output and the separate packed inputs. This path needs no CPU read of the upload buffer. That is the property that made a cheaper implementation possible. We removed cached stores to the buffer after the initial flush. The [new loop](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/book/kern/devloop/user/browser/scene.h#L159) uses an SSE2 streaming store to write four pixels at a time. At an incomplete group, it supplies zeros for the unused bytes inside that row's padding. A store fence orders the completed writes before the request to Draw. The request returns after the engine finishes. Only then may the browser replace those bytes.

This choice depends on the laptop's memory layout and the observed CPU and GPU behavior. A port needs its own cache and ordering checks. The test below would catch many stale pictures, but cannot prove coherency under every interleaving.

The output has a different lifetime. One of three buffers can still be on the display while another waits to be shown. The browser paints the free one. It remembers which rectangles occupied that particular buffer and restores the background under vacated placements before painting the new foreground. An unchanged layout needs no background clear. The cost of clearing alone in the [offscreen control](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-windows-opus-strip.txt) was 5.409 ms on the engine. After a software frame, the first GPU use of that buffer also flushes it. An already cached mapping would otherwise skip the initial flush.

## How we measured it

The [live harness](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/ttmp/2026/12/29/F12-LIVE-DRAW--measure-gpu-drawing-of-live-classic-scenes/scripts/03-live.py) watches completed scene requests in the real toolbar. It captures samples in memory and downloads them after each interval. The test uses the same two producers, 1920 × 1116 output, 60 Hz panel and browser executable within each comparison. Four seconds covers two Pattern status periods. The [first streaming trial](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-stream-abba.txt) started and ended with software. After the extra handoff flush we reversed the order. Here is the final sequence on generation 83.

| Route | Samples | Submissions/s | Median prep ms | p95 ms | Package W | mJ/submission |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Draw | 222 | 54.15 | 9.596 | 11.512 | 10.425 | 192.5 |
| Software | 208 | 50.92 | 14.943 | 17.685 | 12.428 | 244.1 |
| Software | 204 | 50.25 | 14.886 | 18.002 | 12.387 | 246.5 |
| Draw | 227 | 55.79 | 9.544 | 11.879 | 10.580 | 189.6 |

Package power comes from the energy counter delta and its unit exponent over elapsed time. Dividing watts by submissions per second estimates joules per submission. The counters cover the processor package, including unrelated activity. They cannot tell us battery life. No temperature set point was imposed. Reversing the order helps expose drift, but adjacent frames share the same machine state. Reading each block separately is more informative than treating all 861 frames as independent trials. These short intervals show a repeatable direction in this workload. They give little evidence about thermal equilibrium or a different set of applications.

The [CPU0 accounts](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/ttmp/2026/12/29/F12-LIVE-DRAW--measure-gpu-drawing-of-live-classic-scenes/sources/results.txt) show the browser's share falling from 61.9–62.7% to 24.9–25.0%. Draw's share rose from 4.9% to 9.3–9.4%. Upload now took 674 and 675 µs. For scene 119 the call to Draw took 4,729 µs, which already includes 4,533 µs in the service and 3,545 µs on the engine. Summing the three values would count part of the interval three times.

Only one of 449 GPU preparations exceeded a 60 Hz period, compared with 32 of 412 on the CPU. Yet the desktop still submitted fewer than 60 scenes per second. Preparation excludes the wait for a previous display request, and the browser can also be busy between callbacks. The hardware-reported live stamp was one serial behind at every sampled pre-submit check. In a [separate trace](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-default.txt) 2,562 CPU0 events arrived with no loss. Question 40121 took 4,167 µs to the kernel's flip marker and 10,896 µs more to its reply. A requested flip, a reply, the active buffer and light emitted by a panel are distinct observations.

## Why the pixel comparison failed at first

Nearest sampling looks up the input pixel closest to the center of an output pixel. Scale a two-pixel row to three. The middle output center lands on the common edge of the two input pixels. Either color is equally close.

For input width S, output width D and local output column x, the exact source coordinate in pixel-edge units is (2x + 1)S / (2D). An integer result means a tie. The browser checks both axes and the colors of all eligible neighbors in the topmost tile. This provides a precise boundary without choosing an arbitrary color tolerance.

The verification run rendered the same packed revisions twice, once with each renderer. All 116,918 differences in 63 final strip frames had both colors among equally near samples. The 29 grid frames, including the move into overview, matched. No exposed background differed. Equal colors can occur in more than one pixel, so the test cannot infer which memory address was read. Applications needing bit-identical scaling would require a common tie convention.

## What to try

Use **Scenes → Thumbnails** with Pattern playing. Look for **Viz + Draw**. Switch to Overlap and look for **Viz**. Close the scene. In the [idle and teardown checks](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-default.txt), the static scene remained at serial 488 throughout the four-second wait. The [final close](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/notes/hw-runs/2026-12-29-live-draw-finish.txt) left no test surfaces.

The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/bb13f47/ttmp/2026/12/29/F12-LIVE-DRAW--measure-gpu-drawing-of-live-classic-scenes/index.md) includes a replay that works without the laptop. It also records how to run another paired test. From the project root, run the following command to recompute all three comparisons without touching the device.

```sh
tools/careful.sh python3 ttmp/2026/12/29/F12-LIVE-DRAW--*/scripts/06-results.py
```

Look for 222, 208, 204 and 227 submissions in the final group, then the tie checks for the two streaming builds. The implementation still pays for private sampling, the packed CPU image and the final upload. Before introducing cross-process GPU reads, separate the remaining preparation time from the wait for the previous display submission. This experiment showed how much of a frame can be spent outside the operation we first set out to accelerate.
