---
title: "F12-OS - How early should Noise prepare the next picture?"
aliases: ["Noise Room submission and display"]
tags: [project, glimmung, graphics, performance]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How early should Noise prepare the next picture?

The browser finished constructing picture 203 at 9435.9 milliseconds.
It was still waiting for the answer to picture 202. If the musician
moved an instrument at this instant, which work could the browser
discard? Which work would it have to finish?

In Noise, a synthesizer on the Glimmung operating system, the Room
view shows each instrument as a moving figure. We measured the time
between visible pictures on a Framework Laptop 12 during playback of
the movement called Sleep. Preparing the next picture early brought
three figures from 20.15 to 24.23 frames per second in two runs.
Letting the browser also *submit* early coincided with 51,344
frames of silence in just over six seconds of playback.
The difference depends on where the system keeps its state.

## What picture 203 needs to know

JavaScript in the local browser computes positions, outlines and colors.
It converts filled shapes into triangles. A section of this drawing
contains an array of vertices, which describe points and their colors,
and an array of indices, which select three vertices for each triangle.
Several triangles can use one vertex.

A drawing service keeps the last accepted arrays. If all the indices
in one section stay the same as the figure moves, the browser can
send just the new vertices for that section and a flag to reuse the
indices. A serial number identifies each submission. Its base names
the submission that supplied the reusable arrays. A base of zero
requests a complete replacement.

The graphics processor draws the triangles into an image in memory.
The browser owns a group of these images, called a surface. It asks
the desktop to present the finished image, then learns which images
it may write again. The answer also tells the page whether the
desktop actually showed this picture. A covered window can still
acquire a new set of arrays. That successful drawing becomes a valid
base even if its presentation contributes zero visible frames.

The first two complete rows in the generation 19 trio trace use
milliseconds from one browser clock.

| Page event | Picture 202 | Picture 203 |
| --- | ---: | ---: |
| Begin walls | 9386.9 | 9424.6 |
| Finish last section | 9398.5 | 9435.9 |
| Return from fetch with a promise | 9400.6 | 9444.7 |
| Resolve the promise | 9442.3 | 9480.0 |
| Base serial | 201 | 202 |

Picture 203 spent 11.3 ms constructing sections entirely within the
wait for 202. It then waited about another 6.4 ms to learn whether
it could use 202. The page still had to parse the reply. Guessing that
202 succeeded would leave the service unable to interpret 203 if it
had been busy.

## Two lists and one pending reply

The previous page waited before starting any part of 203. We changed
the point where it waits. The encoder saves a reference to the list
of submitted sections when it packs 202. The next construction uses
a fresh list. The request already contains a copy of the packed bytes.
An arriving acknowledgement can therefore identify the submitted
sections even though the working list has changed.

```text
page          build 202   post 202   build 203   wait   pack and post 203
service                     draw 202        present 202
reply                                               accept 202
```

A single prepared list bounds the work ahead of the service. A clock
tick leaves a finished list alone. An edit discards it and schedules
fresh construction. After a close, replies from the old lifetime
cannot reinstall its surface. A reopened surface starts with a full
request. The same rule applies after resizing. The test in
`scripts/02-replies.mjs` delays a reply through two edits, drives a
busy response, and exercises close, resize and page hiding against
the real page sender and drawing service parser.

The earlier measurements in [[PROJECT REPORT - F12-OS - Where the next Room frame waits|Where the next Room frame waits]]
motivate a useful calculation. Over 135 adjacent generation 17 pairs,
the mean interval between posts was 50.604 ms. For each pair, subtract
the smaller of the first reply wait and the following construction
time. That removes 13.288 ms on average, leaving 37.316 ms. Even this
calculation exceeds the 33.333 ms budget for 30 frames per second.
It assumes that overlapping work leaves its cost unchanged.

| Plain playback | Seconds | Visible | FPS | Missed audio frames |
| --- | ---: | ---: | ---: | ---: |
| Three, generation 17 | 6.204 | 125 | 20.15 | 5,499 |
| Three, generation 19 | 6.107 | 148 | 24.23 | 57 |
| One, generation 17 | 6.147 | 188 | 30.59 | 0 |
| One, generation 19 | 6.124 | 254 | 41.48 | 0 |

A visible frame counts one positive presentation answer. When the sound service runs out of samples, it supplies
silence. Its missed count advances by one for each such sampling
instant across all channels. See the description of `missed` in
`js/services/sound/service.js`. The experiments used a saved scene and the same large-core
placement policy. These are short windows. The separate generation
18 control reached 21.90 FPS with three figures. Treat the table as
a comparison of observations, with no precise estimate of the effect
on audio reliability. Browser CPU time for the generation 19 trio was
5.831 seconds across threads present at both endpoints, or 39.4 ms
per visible frame. Four processor power readings ranged from 19.06
to 21.79 W. They cannot establish a battery saving.

## Would another image let us submit sooner?

The plain windows use four polls of playback counters. Instrumented
windows add timing hooks to every drawing request and collect extra
rows during startup and input. The per-picture rows cover a longer
interval than the polls, and the hooks themselves can change the
timing.

In a separate instrumented generation 19 run, all 162 adjacent trio
pairs had the next sections ready before the previous reply. The
mean delay between finishing sections and beginning to pack was
17.203 ms. Some of that delay can occur while the earlier draw still
runs. Only part of it might be available for a second draw.

When one image is visible and the other awaits presentation, both
are occupied. We allocated a third image for the next draw. For an
875 by 983 linear image with four bytes per pixel, the kernel rounds
the row to a multiple of 64 bytes and the allocation to whole 4096-byte
pages. The resulting example takes 3520 × 983 bytes rounded to
3,461,120 bytes per image. The native browser computes actual surface
dimensions after window placement and scaling.

The kernel reports the images free of display use. The browser must
also account for outstanding writes. Look at pictures 203 and 204
in the second generation 22 trace.

| Picture | Image | Page posted at | Page received reply at | Kernel free list |
| --- | ---: | ---: | ---: | --- |
| 203 | 1 | 9545.7 | 9593.0 | 0, 2 |
| 204 | 0 | 9578.0 | 9624.7 | 1, 2 |
| 205 | 2 | 9610.5 | 9665.5 | 0, 1 |

The page submitted 204 before learning the result of 203. If image 0
is reserved for 204 when the browser processes the free list for 203,
only image 2 remains available. The prototype permits at most one
active draw and one active presentation. It preserves presentation
order and drains both operations on cancellation. The host test
delivers replies in both orders.

We used full requests in both generation 22 controls. This removes
the dependency on a base that has yet to be acknowledged. Both
controls allocate three images. The second permits early submission
after the first free list arrives.

| Three instruments | Serialized | Early submission |
| --- | ---: | ---: |
| Plain visible FPS | 22.94 | 24.00 |
| Plain missed audio frames | 341 | 51,344 |
| Plain browser CPU seconds | 5.64 | 6.08 |
| Instrumented visible FPS | 24.73 | 22.44 |
| Posts preceding the previous reply | 0 of 180 | 169 of 169 |
| Mean walls to parsed answer, ms | 67.71 | 114.40 |
| One pointer drag to first seen answer, ms | 64.4 | 81.4 |
| Mean native show request to answer, ms | 14.59 | 43.43 |
| Mean kernel handoff to shown, ms | 9.75 | 10.14 |

The kernel's timing covers a smaller interval than the browser's
request and response. Each duration uses one clock. The large
increase at the browser includes time to process the answer. We
cannot assign it to the display hardware. Likewise, the drag timing
includes receiving a reply after presentation. Measuring the panel
directly would require a separate observation.

The browser service recorded 207,516 and later 249,396 KiB across
the two controls. Both readings include the history of the same
process. Hush leaves animation running. After we hid the window,
the two visible counts stayed at 458 and 467 respectively for two
seconds. These checks distinguish stopping playback from stopping
Room drawing.

We kept one prepared picture, one pending request and two images.
The third image allowed earlier submission but gave the browser more
old work to complete. The longer delay from the synthetic drag to the
first visible confirmation and the audio losses outweighed the small plain cadence change.
This remains an experiment in the GPU option. The three-instrument
goal of 30 FPS with continuous sound remains open.

## Reproduce the timing distinction

In F12-OS, start at `ffe2288` under
`book/kern/devloop/js/services/desk/ui/`. Follow `draw` in
`noise.js`, `receiver` in `tuner.js` and `finish` and `accepted`
in `room-mesh.js`. Commit `d49cbd3` contains the experimental
`user/browser/dial.h` and `host/dialtest.cc`. Commit `1d96e8b`
retired the experiment. The kernel allocation and display ownership
rules live in `kernel/surface.c` under `plan`, `surface_open` and
`unused`.

Run this from the repository root.

```sh
python3 ttmp/2026/12/28/F12-GRAPHICS-ASYNC--*/scripts/04-timing.py \
  notes/hw-runs/2026-12-28-async22.txt
```

Find the two lines beginning with `gap`. They measure the next post
minus the previous reply. The median changes from positive 2.7 ms
to negative 29.6 ms. That confirms earlier submission. Now compare
the mean intervals between visible presentations, 40.09 and 43.59 ms.
Which result would you use to decide whether the animation was
smoother? Which measurement is still missing if the question concerns
the exact time a musician sees a dragged instrument move?
