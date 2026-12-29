---
title: Which path changed the picture?
aliases: [Inside the Classic compositor tile]
tags: [project, f12-os, graphics, chromium, compositor]
status: active
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which path changed the picture?

A clock advances while the desktop stays still. A radio needle leaves a faint trace of its previous position. A creature moves across an instrument room and the user clicks its name. In each case we care about a different event. Did a surface change independently? Which operation made the pixels? Which picture did the user click?

> [!summary] Current status
> [Generation 75](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-keep75.txt) on the Framework Laptop 12 includes the Classic Compositor tile. In Noise, Tuner has an optional Viz echo and GPU test has a Together button. A service can feed an indexed mesh, an imported picture and parameters to a fragment shader. The measurements below come from generations 74 and 75 using the same native browser image, browserviz.

## A number that belongs to two readers

The first version of the experiment asked what had changed since the last request. That worked with one person asking. The existing function `surface_costs` clears the counters after reading. Opening another window would let one reader consume the other's measurement. It also missed changes made by the text console.

Follow [console.c](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/book/kern/devloop/kernel/console.c) to the places where the operating system asks the display to change pictures. The call to `display_flip` is a useful observation point. Each call has one origin, even when the submitted image includes several newly drawn pieces.

| Classic label | Trigger | Requests in the Letters run |
| --- | --- | ---: |
| Desk | New base image, direct drawing or release of a held canvas | 8 |
| Layers | Independent surface update | 0 |
| Effect | Full-screen passage | 52 |
| Text | Console update | 5 |

These are [two snapshots on generation 75](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-classic75.txt). Desk advanced from 845 to 853, Text from 33 to 38 and Effect from zero to 52. Draw reported 26 pictures on the trip to text and 26 on the return. Together the four routes account for 65 requests. Draw’s 52 pictures account for the Effect column alone. Both the direct call to `screen.flow()` and the service call to `services.compositor.read()` saw the increases. Neither read erased anything.

A tile divides the increase by the measured seconds. Each column prints its own count. Its lime area gives that route’s fraction of requests. The numbers can change when the observer paints. They measure the requests handed to the panel, not how many refresh cycles the panel physically completed. The compact page measured 317 by 177 inside a 320 by 180 test frame. The expanded page used all 501 available pixels of width without scrolling sideways.

## Why the last choice can refer to a retired picture

In the [clock run](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-compositor-75-clock.txt) surface 514 went from 59 visible drawings to 181 in two seconds. The browser contributed zero new pictures in that interval. The expanded tile kept the [last decision](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-after-clock.txt) after we returned to Classic.

```text
Retired surface 514 · offer 371 · [371] → 371
Accepted
```

There are three different 371s. The first identifies the question, the second is the only eligible submission and the third is the answer. With two candidates the bracket would contain both orders. The kernel decides whether the reply is still valid. A later release can remove surface 514 from the live list without changing what happened. Keep the generation in that identifier. Looking up a reused storage slot by itself would blame a new owner for an older choice.

This is why the live view separately reports the latest accepted order, the surface's visible and skipped totals, and the display requests. A single rate cannot answer all three questions.

## Follow a triangle through two operations

A graph describes dependencies. The earlier motion player already handled several shader passes. We wanted an ordinary service to combine an indexed mesh with another image without making either operation aware of the next one.

The [laptop fixture](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/ttmp/2026/12/29/F12-MIXED--run-indexed-meshes-through-fragment-graphs/scripts/01-mixed.js) draws a white triangle over black. The next shader takes red from the triangle image, green from a separate granted picture and blue from a parameter. The two sampled locations lie inside and outside the triangle. Full green and blue should yield white inside, cyan outside. Turn green and blue off and only the red triangle should remain.

| Destination slot | Inside | Outside |
| --- | --- | --- |
| 0 | ffffff | 00ffff |
| 1 | ff0000 | 000000 |

The [readback](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-mixed.txt) matched all four samples. The test service owned zero surfaces both before setup and after close. These four values check the channel sources and slot selection. They do not test every pixel.

The new runner in `book/kern/devloop/js/bench.js` prepares intermediate surfaces once and lends them to Draw. It invokes operations in graph order and retains the intermediates between draws. Drawing two successive meshes can require that history because a packet can describe only what changed. An attempt to close a busy graph is rejected. In the first host test a second awaited request allowed the original operation to finish before we tested close. Moving the check before the first yield actually exercised the race.

The supported graph consists of frame-lifetime indexed and fragment passes, shader specifications, parameters and granted surfaces. A consumer cannot sample the destination slot it is simultaneously writing. Motion's program and captured-pair caches still live in the existing player.

## What Chromium did on the laptop

The earlier standalone experiment used solid colours. They require no external pixel memory. Real Tuner pictures have padded rows. Chromium 122.0.6261.171's software resource provider expects packed input. A three-pixel row occupies twelve bytes even when storage reserves sixty-four. Treating the next word as the start of the next row would display padding as colour.

The browser copies visible words into packed inputs, keeping the last unblended Tuner picture. Chromium Viz resolves two children. The current scale supplies the base and the last picture contributes one quarter of the blended result. Keeping the previous blend instead would leave traces of many positions. The renderer writes back to a reserved browser slot using the real output spacing.

The [host fixture](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/ttmp/2026/12/29/F12-VIZ-LIVE--compose-granted-images-with-chromium-viz/sources/host2.txt) checked 18 visible words and 78 padding words across three blends. On the [F12](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-viz.txt) the Tuner kept surface 1282 throughout. Fourteen Viz drawings became visible. When we switched back, the visible count climbed to 58 while the Viz count stayed at 14. No failed request was reported.

We used two versions of one authorized producer inside the local browser. Combining unrelated windows would additionally require grants from both owners and retirement after the last reader. This test gives no reason to start a second desktop scheduler or route an opaque clock through Chromium.

## The cost of moving a button with its picture

In direct mode, an independent Room picture can appear before a browser paint restores its labels. Waiting for the notification avoids advancing a button too early. It leaves a possible interval in which the button is late.

Together changes where the picture is assembled. The browser receives the completed pixels from a private GPU slot. Before the next browser paint, one callback places them in the canvas and applies control positions and click geometry for the same pose. A stale completion cannot update a later mount. The cost is a full image copy even if only a transform changed.

In the [Room run](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/notes/hw-runs/2026-12-29-flow-together.txt), the image was 875 × 983 pixels at four bytes each. That gives 3,440,500 bytes per copy. The copied count rose from 65,369,500 to 206,430,000 in 2.0313 seconds. The difference represents 41 copies, about 69.4 million bytes per second (66.2 MiB/s). Browser commits rose by 40. A copy and its later commit can straddle a sampling boundary. The direct path counted 41 visible pictures over its own sample. Those units differ, so comparing the counts as a speed contest would mislead.

We observed 41 matching poses with no mismatch. At pose 266 Blink located the button at the test point. A synthetic click on Driglamo opened Driglamo. That validates the browser's hit test. To prove agreement with the physical panel we still need to associate an input timestamp with the frame that was actually visible. Until then the direct path remains the default and Together is the selectable browser-frame experiment.

## Where to remove code next

The problem most visible after these runs is how many places must recognize a new application. Clock, Tuner and Room each reach the same small set of rendering operations by a different route. The [service audit](https://github.com/wesen/2026-12-24--f12-os/blob/4b52152be602f6cc215de52e5f0cf3baff655ccf/ttmp/2026/12/29/F12-FLOW--see-what-triggers-a-picture-in-classic/analysis/01-which-graphics-services-should-survive-the-migration.md) gives the cuts in dependency order.

Move the film demonstration into the test suite, combine the browser's placement traversals and move view-switch timing out of Draw. Keep Desk in charge of desktop policy. Keep the chooser responsive while the renderer is busy. Keep the text menu independent of the browser.

The next shared operation should bind a granted destination slot and a particular successful completion to publication. That would let a producer submit a picture without waking the browser to ask for display and without teaching the kernel the name of an indexed mesh call. A mounted stream must also know which generation owns a slot and when all readers have released it. Once Clock and Tuner can declare their inputs through that contract, delete their named Draw calls and matching browser branches in the same change. There is no compatibility requirement.

## Repeat the observation

In Classic open Compositor, expand it and note the Layers total. Switch to Paper, open Clock in Blocks, let it run and return to Classic. Expect Layers to have increased and the latest clock handle to be retired. A still-growing Desk total can include the inspector itself. Try Noise → Tuner → Viz echo and Noise → GPU test → Together separately. The two experiments exercise different dependencies.

The repository is `/home/manuel/code/wesen/2026-12-24--f12-os`. Under `ttmp/2026/12/29` the four investigation tickets are F12-FLOW, F12-VIZ-LIVE, F12-MIXED and F12-ATOMIC. Their scripts and the logs under `notes/hw-runs` distinguish what ran on the host, what the laptop reported and what still needs a display-timing experiment.
