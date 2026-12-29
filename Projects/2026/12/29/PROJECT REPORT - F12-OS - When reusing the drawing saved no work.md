---
title: When reusing the drawing saved no work
aliases: [Glimmung Classic GPU batches]
tags: [project, f12-os, graphics, compositor, profiling]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When reusing the drawing saved no work

A program can change every pixel in its window without moving the window. With two programs running in Classic Thumbnails on a Framework Laptop 12, the graphics engine saw the same rectangles again and again. We gave the drawing service a place to store the commands for each output buffer. In the first two intervals with reuse enabled and the browser waiting, generation 87 submitted 228 drawings and then 218 in the reverse-order run. That made 446 in all. It reused the instructions zero times.

> [!summary]
> Generation 88 keeps the drawing commands and renews each permission to read an application picture. With the browser free to process messages during drawing, Classic submitted 58.88 and 59.00 pictures per second, up from 56.31 and 56.63 with copies. Whole-package energy per submission fell from 188–189 to about 158 mJ. These are [measurements of two live applications](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-paired.txt) on one laptop.

## What a list remembers

In [[PROJECT REPORT - F12-OS - What it costs to draw a live thumbnail]] we measured a browser that assembled each window into an array, uploaded it to the GPU and asked the drawing service to show it in several places. In [[PROJECT REPORT - F12-OS - When two views can read one published window]] we let the GPU sample an application's published picture directly. That changed the bytes the browser handled. The service was still building the instructions to sample them on each request.

Take [scene 617](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-trial2.txt). The user had selected Shaders as the large view. Shaders was also visible at the lower right. Pattern occupied the other small rectangle.

| Field | Value | Meaning |
|---|---:|---|
| Shaders | 771, revision 2320 | One application picture read twice |
| Pattern | 1026, revision 2319 | The other application picture |
| Output slot | 1 | Where the engine wrote this scene |
| Live serial | 616 | Which scene the display reported during submission |
| Engine time | 3,566 µs | Duration reported by the drawing engine |
| Work | 7,123 µs | Browser interval to a finished image on this attempt |

A slot is a physical storage choice within a surface. A revision names a publication. The address used in a GPU command belongs to the GPU's own virtual address space. Successive revisions may occupy different physical pages at that address. The drawing service can reuse the command after the kernel has mapped the requested pages and the service has checked that the layout is unchanged.

The application has already given the desktop permission to display its window. The [kernel check](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/kernel/surface.c) ties the reader to the current browser output, allocation, revision and front slot. It creates a temporary read-only mapping. A second placement of the same picture uses that mapping again. Draw releases the reader after the engine finishes. Otherwise a producer could paint into a picture while it was being sampled.

## When can a picture change?

The serial is a number the browser assigns to the entire scene. The graphics processor, or GPU, finishes drawing before that number is attached. A later message from the display identifies what it has shown. For scene 617 the sequence was as follows.

```text
Browser observes two revisions
  → Draw requests one temporary reader for each
  → GPU samples the two images in three places
  → Draw retires the readers and reports completion
  → browser labels slot 1 with serial 617 and asks to show it
```

A producer can advance between observation and acquisition. That is when a stale revision forces a retry. Once the temporary reader is in place, [the surface selector](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/kernel/surface.c#L384-L390) defers a new front. The kernel keeps the underlying allocation alive even through a close. [Retirement](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/kernel/graphics.c#L2699-L2716) checks the reader mapping, queued and active work, and whether the engine is at rest before removing the translation. The [surface loop](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/kernel/surface.c#L815-L837) can retry that removal.

The ordinary writable mapping for Shaders is independent of the temporary reader. Draw serializes the two jobs. Keeping the writable mapping saves a later remap, and the command for the thumbnail still refers only to the read-only address. A producer with its own writable memory must obey the free-slot protocol. An application that writes over its front in violation of that protocol could still change the bytes.

## Implementation details

Start with [the list builder](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/js/drivers/render.js). Its existing `.keep()` operation saves the words and state tables constructed at the first run. That is the expensive work we wanted to avoid repeating. In [the driver](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/js/drivers/graphics.js), `handed` still copies the words and tables into the engine's shared execution area. A different request can have used that space since the last thumbnail. Each execution also needs a fresh completion number.

There are three browser output slots. One picture can be visible, another submitted and the third writable. The commands point to a particular target. Keeping just the last drawing would cause the sequence 0, 1, 2, 0 to miss every time. Instead the [service](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/js/services/draw/service.js) remembers the most recent list for each slot. The lookup follows this order.

1. Take a turn in the existing Draw queue. Check that the browser owns the target and its private uploads.
2. Resolve the uploads. Acquire a new temporary read of each distinct application picture. If a producer has already replaced its front, the browser can stage a new snapshot.
3. Compare the destination surface and slot and the ordered instructions. Include each source's identity, actual GPU address, dimensions, stride, tiling and crop. A change of position can also introduce a rectangle that restores part of an old picture.
4. Build or reuse the list, run it, release readers and mark the successful output drawn. An engine close or mapping eviction discards the retained lists.

A [host test](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/host/mixedtest.mjs) delays a simulated engine response. While the promise is pending the test checks that a read remains outstanding. It rejects the promise and checks that the reader was released and the target was never marked complete. This isolates the service's ordering. We tested [retirement and close in the host model](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/host/surfacetest.c). We did not induce an unrecoverable hardware stall.

## Why the first measurement changed the design

The host's first drawing stub never played the role of Shaders. The real service draws **for** Shaders as well as reading its output. Shaders had independently lent Draw a writable mapping. The first implementation discarded that mapping to acquire the temporary reader. Eviction also discarded the retained lists. When Shaders asked for its next drawing, the kernel had to map and flush that allocation all over again.

The [first direct profile](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-after.json) found 139 samples in `map_guest`. The [first timing log](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-initial.txt) showed a second cost. Drawing a full browser background and covering it with an opaque picture took the GPU about 5.41 ms, up from 3.53 ms with assembled textures.

Two corrections went into the next build. We left the existing independent grant resident when there was room. The scene still got only the dedicated reader. We also split the browser background around the first opaque application rectangle. [The browser](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/user/browser/scene.h) now uploads and draws those borders and any controls above the picture. The engine returned to about 3.56 ms. Both changes landed together. The measurements cannot assign a separate whole-system power saving to each.

## Why the shortest wait lost

The local browser normally handles incoming messages by number. It used to ask Draw a question and wait specifically for that answer. The [message loop](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/user/browser/glimmung.cc) now records the outstanding question and continues to dispatch other work. The corresponding browser fetch remains open. A completed drawing can be labeled, associated with the hit boxes for its serial and submitted to the display. A later display acknowledgment releases a spare slot. A canceled request drains the drawing before disposing of its uploads.

The [toolbar](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/book/kern/devloop/js/services/desk/ui/scenes.js) already coalesced damage while one request was in progress. Keeping that limit avoids a queue of older pictures. It also lets the browser own a single set of upload buffers.

In [the test](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/scripts/01-live.py) we ran four modes for about four seconds each, then repeated them in reverse order. We recorded cycle profiles separately. The pairs below retain the order of the observations for each mode. Two intervals per mode show the observed spread. They cannot establish a confidence interval or rule out thermal drift.

| Mode | Median work, ms | p95 work, ms | Submissions/s | Package W |
|---|---:|---:|---:|---:|
| Copy and rebuild | 9.57 / 9.55 | 11.67 / 12.04 | 56.31 / 56.63 | 10.66 / 10.65 |
| Read directly and rebuild | 7.62 / 7.48 | 12.70 / 11.34 | 51.98 / 52.08 | 9.46 / 9.48 |
| Read directly, reuse and wait | 6.68 / 6.73 | 9.33 / 9.52 | 53.36 / 55.26 | 8.94 / 9.09 |
| Read directly, reuse and dispatch | 8.83 / 8.58 | 11.16 / 11.02 | 58.88 / 59.00 | 9.32 / 9.33 |

The quickest individual responses came when the browser waited for Draw. Yet dispatching other messages while Draw worked gave us more submissions per second. We counted 130 intervening messages, 440 list hits and 463 successful direct reads of a scene across 486 submissions. We enabled dispatch for the live strip. Waiting in place used slightly less average package power, while dispatching used less energy per submitted picture. We divided package counter energy by elapsed counter time, then divided those watts by the browser's submission rate. The calculation includes other activity on the processor package.

The work timer ends before waiting for a previous display reply. On the 23 stale-source retries in the dispatch intervals it starts over, measuring only the successful attempt. The browser timestamps and package energy span both attempts. The preceding serial was live for all 1,830 observations. This establishes the order reported by the display. There is no sensor here that tells us when the panel changed brightness.

## Repeat the investigation

Use [the replay script](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/scripts/02-replay.py) with the initial and paired logs. [The saved output](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/replay.txt) includes the counts and the two orders. A [separate pixel check](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-ZERO-COPY--read-published-windows-directly-in-classic-thumbnails/sources/11-pixels.txt) on 25 directly compared pictures found 12,720 differences, all consistent with nearest-neighbour ties. The trial does not establish pixel identity on arbitrary scenes. Closing the scene twice [released the browser surfaces](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-zero-release.txt), while the two producers continued to publish.

Read [[PROJECT REPORT - F12-OS - Which callers were running when the counter overflowed]] for the capture method. In the [generation 88 profile](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-reuse.json), 78 samples end in `graphics_flush` below `surface_hold`. CPU-written pixels can still occupy dirty cache lines. The larger group in `settled` includes display copying. Looking at the callers separates those costs from building the drawing.

The [ordinary Classic chart](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/classic.html) and [second chart with extra worker activity](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/busy.html) are standalone HTML files. Download and open them locally. The second chart includes a deliberate scheduler workload. Only the first describes ordinary Classic activity with the workers enabled. Neither is the run from which the power table was calculated.

The [card record](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/notes/hw-runs/2026-12-29-gpu-batch-keep.txt) identifies the measured kernel and browser. The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/index.md) has the guide, review and reproduction commands.
