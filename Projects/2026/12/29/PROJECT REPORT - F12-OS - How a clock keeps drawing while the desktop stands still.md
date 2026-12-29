---
title: How a clock keeps drawing while the desktop stands still
aliases:
  - Glimmung programmable compositor
tags: [project, f12-os, graphics, chromium, compositor]
status: active
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a clock keeps drawing while the desktop stands still

In two seconds the hands of a clock on the Framework Laptop 12 moved through 120 visible pictures. The desktop browser painted zero new pictures. The old clock could already do that. What changed on 29 December is who keeps time, who picks the next drawing and what happens when those decisions stop arriving.

> [!summary] Current status
> [Generation 73](https://github.com/wesen/2026-12-24--f12-os/blob/cf0a14d6f46f6a6e8d5e8226e78452be39a2e004/notes/hw-runs/2026-12-29-compositor-keep73.txt) runs the picture chooser and the Paper clock in `svc:compositor`. It is on the card with browser image `browsergraph`, version 26 of the browser service. Chromium Viz composed three independent children in a separate host experiment. The desktop still uses the kernel's rectangle copies.

## One reading of the second hand

Open Paper, bring up Blocks and choose Clock. The local browser lays out the date, buttons and a custom element called `glimmung-surface`. Its box tells the desktop where to put an image. The surface number identifies storage for that image. In [this run](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-72-clock.txt) it was 1538. That number belongs to the mount and can change when the face is replaced.

Inside `book/kern/devloop/js/services/compositor/service.js`, follow `runClock`. The local browser asks to mount a face of a given size. The service opens a surface with two pictures and lends Draw access to it. One picture can remain on display while the other receives new pixels. The stream describes when to ask for another drawing. Sweep follows display opportunities. Tick takes the integer part of local seconds and waits for the next second.

A graph describes the drawing itself. For this face there is one shader and two parameters, time within twelve hours and a night flag. Draw runs the shader. The producer asks to show the completed slot and uses the result to count how many pictures became visible. The browser need not wake to request each hand angle.

| Counter | First reading | Two seconds later |
|---|---:|---:|
| Clock pictures seen since mount | 58 | 178 |
| Chooser selections in the sampled interval | 59 | 120 |
| Browser paints in the sampled interval | 1 | 0 |

Only the first row is cumulative. Subtracting the two browser counts would give a meaningless negative number. This test measures drawing activity. Power and the delay from a mouse click to light on the panel require other measurements.

Stopping when hidden has a circular dependency. A surface needs its first picture before the desktop can show it. Waiting for visibility before drawing would prevent that first picture. The service lets it through, then waits when hidden. In the [hide and reveal test](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-visibility.txt) production held at 1169 and resumed to 1176. Reading the clock again gives the right angle even after a long absence.

## Who chooses what appears next?

A scene groups pictures with positions and clips. The local desktop still projects layout into rectangles. A producer submits a slot, which names physical storage, and the kernel tracks a turn, which identifies a submission. A reused slot can carry a later turn. The kernel offers eligible orders to one service. The answer returns a surface, the token identifying the question and a chosen order.

Consider the offer in `host/compositortest.mjs`. The two orders are 4294967295 and 1. A numeric maximum picks the older picture because the counter wrapped. Subtracting the first from the second and interpreting the low 32 bits as signed gives 2. This comparison assumes nearby pending orders less than half a counter cycle apart. Order zero may belong to another window.

We moved that decision out of Desk. The kernel still knows which earlier rectangles changed, which areas became exposed and which slots have hardware readers. A skipped picture's damage can still matter. A chooser that sees only orders lacks the information to rebuild those areas. Leaving damage and retirement in `kernel/surface.c` lets the chooser stay small.

We [stopped the chooser while Tuner ran](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-72-restart.txt). The kernel recorded three completed surface compositions while the chooser was absent. It calls each composition a join. The first sample after asking for a restart still said inactive. The next run recorded 17 choices before mounting Clock. A deliberately stale token returned false. Desk received “only the compositor can choose pictures”.

Restarting the service while it owns the clock exposed a second problem. On [generation 72](https://github.com/wesen/2026-12-24--f12-os/blob/cf0a14d6f46f6a6e8d5e8226e78452be39a2e004/notes/hw-runs/2026-12-29-compositor-72-remount2.txt) the browser still named surface 1538 but the producer had lost it. Changing Tick to Sweep sent a new mount request and recovered the face. That observation suggested a smaller change than polling. Paper already receives the list of running services. Commit `cf0a14d` compares the compositor’s start time with the previous value and schedules the same mount request on change.

On [generation 73](https://github.com/wesen/2026-12-24--f12-os/blob/cf0a14d6f46f6a6e8d5e8226e78452be39a2e004/notes/hw-runs/2026-12-29-compositor-73-mounted.txt), 514 became 771 without a click. At the first sample the new face had already shown 82 pictures while the chooser was still inactive. The kernel could continue presenting. [Once the chooser returned](https://github.com/wesen/2026-12-24--f12-os/blob/cf0a14d6f46f6a6e8d5e8226e78452be39a2e004/notes/hw-runs/2026-12-29-compositor-73-after.txt), the visible count rose from 346 to 467 over two seconds with zero new browser paints.

## Why a shader can run once

Letters turns the desktop into characters. The two source pictures stay fixed during the trip. Their brightness in each of 238 × 118 cells can be calculated once for that pair. The signs and colours change as time advances. Two colour layers occupy one 238 × 236 image. A new pair invalidates the brightness calculation even at the same dimensions.

The motion compiler already emitted the inputs and outputs of each operation. Commit `b0a3695` uses them to schedule a graph in `js/drivers/player.js`. Growth illustrates a longer lifetime. Its vein pattern survives a new pair while the program is resident. Its propagation times depend on the pair. A successful submission must precede a cache hit. The retry fixture forces the first submission to fail and checks that the retry includes all the work.

The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/book/kern/devloop/host/graphtest.mjs) compared 20 scores, 38 programs and 200 frames of 64 × 40 pixels using the existing CPU arithmetic. All 512,000 pixels agreed. The schedule executed 282 passes and avoided 98. This checks how we reuse the compiler. It cannot detect a numerical error shared by both CPU paths.

On the laptop a [cold trip to text](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-letters-debug.txt) ended after 50,026 microseconds with zero pictures. The 50 ms deadline had passed. The live destination appeared. Explicit playback now rehearses the selected program first. In [generation 72](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-72-room.txt), the two first pictures took 22,358 and 23,394 microseconds. Both trips finished in 26 pictures. Only the warm repeat met the unchanged first-picture deadline in both directions. The warm result says little about the next cold start.

## The failure that only appeared between programs

Draw can also run an effect on two lent pictures and write into a third. For the test we chose 64 × 64 pixels at four bytes each. Each image occupies exactly four 4096-byte pages, leaving no padding between packed sources. Letters and Growth gave the same endpoint hashes and distinct midpoint hashes. That demonstrates two different drawings, without establishing exact GPU colour agreement or testing a window manager animation.

Then we opened Room. It showed no pictures. The [allocation failure](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/notes/hw-runs/2026-12-29-compositor-room-log.txt) tells us why.

| Bytes | Meaning |
|---:|---|
| 16,777,216 | Capacity of the engine allocation used for the transition |
| 5,476,352 | Space left after retained images |
| 9,834,496 | Contiguous storage Room requested |

The log reports sizes. To explain them we inspected `awake` in `js/services/draw/service.js`. Draw had compared capacity with the request. The allocator advanced past the intermediate images and could only supply the remaining space. A transition ending did not release those images. Now switching between these two workloads releases the old allocation and opens the appropriate one. Small drawings can still use either. Repeating the complete sequence produced 32 visible Room pictures and seven visible Tuner pictures in the initial samples, with zero reported failures.

That single repeat establishes recovery for this sequence. Testing each program after a clean boot would have missed this. On another renderer, try workloads in both orders before increasing a memory budget. Measure the bytes still held when the second workload begins.

## The drawing we may discard and the update we must keep

Suppose update 11 changes a vertex and 12 changes only the transform relative to 11. Display may skip picture 11. Applying 12 to geometry 10 would move the wrong shape. Draw keeps a mesh history per live surface and checks the base serial before reuse. The GPU allocation is shared. Switching owners needs a full upload even when two histories have the same serial.

In `host/meshtest.mjs` the test triangle takes 64 bytes, a transform takes 32 and returning from the other stream takes 64. Those byte counts are from a mock upload. The laptop test above exercises a real Room with different geometry.

The browser has a separate obligation. If the pose is skipped, its labels and hit targets should not move. The receiver in `js/services/desk/ui/tuner.js` invokes the callback for a visible reply. The Room code in `noise.js` retains the visible position and ignores older callbacks. The receiver test delivers replies out of order and after close. This prevents the application from advancing controls on submission. An HTML paint can still trail the body. A single display transaction containing both pixels and the matching hit map remains unfinished.

## What Chromium contributed

Could the display resolve a changed child while its parent stays still? F12-VIZ reused Chromium 122.0.6261.171. A small surface client submitted three solid children to a parent. We replaced just the middle child. The [software renderer output](https://github.com/wesen/2026-12-24--f12-os/blob/d8868b21a39e8e7b2d45c3e67f5f0de0ed013ba4/ttmp/2026/12/29/F12-VIZ--aggregate-independent-pictures-with-chromium-viz/sources/link.txt) changed from black, red, white to black, green, white.

Eleven additional Chromium implementation files sufficed for the experiment, including the surface reference implementation missing from the first link. The whole test process used 2.07 ms of CPU including startup and peaked at 7424 KiB. Neither figure estimates the incremental cost of a desktop frame. A solid colour carries no row stride, pixel grant or outstanding DMA reader.

The simpler local element therefore remains a browser custom element with an authorized native bridge. It uses projected browser bounds. It does not yet contribute a Chromium surface quad. The clock, tuner and indexed mesh have registered paths. An application cannot yet submit an arbitrary mixture of these operations as one graph.

## How to check the result

The repository is `/home/manuel/code/wesen/2026-12-24--f12-os`. Start with the six guides under `ttmp/2026/12/29/`, F12-GRAPH, F12-VIZ, F12-SCENE, F12-ELEMENT, F12-GEOMETRY and F12-EFFECTS. Commits `0030b31`, `4d1887e` and `d8868b2` separate the host experiment, live service and final integration.

On a running development laptop, from the repository root, replace ADDRESS with its address.

```sh
python3 ttmp/2026/12/29/F12-SCENE--*/scripts/01-live.py ADDRESS paper wait clock wait sample
```

Leave the pointer still. Expect the seen count to rise while the second browser paint count stays at zero. Switch to Tick and repeat the sample. Fewer pictures should be seen. That establishes independent scheduling. To decide whether Viz should handle an overlapping translucent window, the next useful test is to import a real padded surface, change one child and compare the displayed pixels and presentation latency with the direct copy.
