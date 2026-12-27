---
title: "F12-OS - The cost of drawing a moving outline"
aliases: [F12 canvas reuse report, The cost of drawing a moving outline]
tags: [project, graphics, canvas, performance, glimmung]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# The cost of drawing a moving outline

Three illustrated creatures walk in a room. The walls stay in place. No text changes, and no buttons are added. Yet the browser reports more than eight milliseconds of *layout* for a picture. What was the processor calculating?

On the Framework Laptop 12, asking the browser for the color of one pixel reduced the reported layout interval from 8.77 to 0.83 milliseconds. The request itself took about seven milliseconds. This experiment tells us something about when a browser performs a drawing operation. It also tells us why an optimization based on a profiler label alone can miss the expensive work.

This report follows the investigation in Glimmung's F12-CANVAS ticket, from the first measurement through a change running on the laptop. In a quiet but animated room the browser subsequently used **83.5% of one logical processor**, down from **92.3%**, and produced more pictures. The last section examines whether the same artwork can be rendered by a compiled drawing program.

![Noise with three illustrated creatures and the movement controls](_assets/f12-canvas-room.png)

*The default scene in a desktop Chromium check. The measurements below used the laptop's saved composition. The instruments on the right are HTML controls. The creatures and walls on the left share a drawing surface.*

## 1. Identify what the timer measures

Noise is an embedded document in Paper, one of the Glimmung desktop views. A canvas is a rectangular array of picture elements, or pixels. A script accesses it through a drawing context. The Canvas2D context accepts operations such as tracing a path, outlining the path with a stroke and filling its interior.

In a browser, layout normally means computing positions and dimensions of elements. A changing drawing can fit inside the same element throughout its life. Resizing the canvas every frame would be a reason to investigate the geometry. In this application draw checks whether the dimensions actually changed before assigning them.

The first useful source was the code that named the timer. In this article, kit paths start at `book/kern/devloop`. Read `user/browser/blink/document.cc`, function PaintFrame. On the local desktop path the sequence is approximately

```text
run the page animation callbacks                 animate
update Blink through post-lifecycle steps        layout
compare recorded drawing regions                compare
replay changed drawing into destination pixels  draw
```

Blink is the browser's page engine. Its lifecycle update can include style, geometry, preparing paint, recording commands and acquiring a picture of the canvas. The operating system's field name spans all of this work. A geometry calculation is only one possible contributor.

A canvas can retain commands until another operation needs the current pixels. Converting geometrical descriptions to the colors of pixels is called **rasterization**. A recorded instruction to draw a line needs much less information than the coverage of every pixel along it.

### Moving one operation across a timer boundary

In the original probe we queued a microtask from the canvas clear. A microtask runs once the current synchronous JavaScript work yields. By then the drawing commands for the frame had been submitted. We tried two reads in this position. Reading the document body's height requests current geometry. Reading one pixel through getImageData requests the result of drawing.

| Intervention | Animate | Lifecycle | Draw |
|---|---:|---:|---:|
| Original | 2.22 | 8.77 | 4.56 |
| Read height | 2.13 | 8.24 | 4.60 |
| Read one pixel | 8.38 | 0.83 | 4.25 |
| Original again | 1.92 | 8.61 | 4.65 |

*Milliseconds of browser thread execution per pass, including passes with no changed rectangles. The comparison phase is omitted from this table.*

The pixel read took 704.8 milliseconds for 95 room draws, or 7.42 per draw. The height read took 23.8 milliseconds for 111 draws. These two measurements use the page clock and their own counts. Browser thread time and elapsed page time need not agree exactly.

The source explains the direction of the change. In the inspected Blink 122 tree, HTMLCanvasElement can request a snapshot during painting. CanvasResourceProvider can finish a recording and call RasterRecord. The pixel read asks the rendering context to finalize pending work earlier. A read can also affect how the browser accelerates a canvas. We can identify deferred drawing as a major cost here without claiming an exact sample count for an individual Skia function.

## 2. Determine which drawing operations matter

A path is an ordered collection of points and segments. A fill colors the interior of a closed path. A stroke colors the region near the line, including its bends and ends. To separate those operations we left path construction in place and temporarily suppressed the final stroke or fill call. A third trial changed the treatment of bends.

| Drawing intervention | Lifecycle ms per pass |
|---|---:|
| Direct drawing | 8.34 |
| Omit outlines | 3.04 |
| Omit fills | 7.06 |
| Bevel joins | 8.25 |
| Direct drawing again | 7.97 |

The initial interval contained 22,542 stroke calls for 87 room draws. That is about 259 strokes per draw. The experiment omitting them visibly changed the drawing. Its value was to locate the work worth preserving between successive pictures. A change to bevel joins would have altered the style with little measured benefit.

## 3. Which time determines a drawing?

Open `js/services/desk/ui/figures.js`. Each part gets a pen. The pen draws polylines, filled shapes and dots. A small perturbation changes the coordinates along a path. In the current source the relevant calculation for point index i is

```js
const f = Math.floor(seconds * 7);
const w = 0.55 * (
  Math.sin(i * 0.37 + f * 1.7) +
  0.6 * Math.sin(i * 0.91 + f * 2.9)
);
```

This is the quiet, moving-ink case. At 2.01 seconds f equals 14. At 2.10 it still equals 14. At 2.15 it equals 15. A quiet drum with fixed proportions needs two outline drawings for those three observations. The position of the entire drum can change at every observation.

Several quantities in the real drawing have different clocks. The swarm body uses continuous time to move its individual strokes. The puff head has a continuously changing curve in silence. Walking legs receive energy from the step phase. A sounding creature can react to an earlier level of the audio signal. A single zero amplitude reading cannot establish that an echo is over.

![The close-up view with individual drawing bands](_assets/f12-canvas-close.png)

*The close-up view exposes a head, two bodies and legs. The joint between two parts is another drawing. The editor can display parts on either side of the current selection as it scrolls.*

### A cache at the lifetime of a band

A cache associates a computed result with the inputs that determine it. In commit `7234988` we implemented two kinds of reuse.

1. A quiet design has a fixed sequence of pen calls. For the 14 audited part functions, outline records those calls once, with the points and paint arguments. Reusing them avoids regenerating the same curves. New part functions remain live until their inputs have been examined.
2. A band on a particular creature owns one replaceable transparent bitmap. The bitmap includes the pen perturbation for the current step, the projected scale, the height of the band, the line weight and the palette. Each refresh overwrites the old picture.

The first object can be shared by several creatures. The second belongs to a runtime record held through a WeakMap. Removing the creature makes that record eligible for collection once nothing else refers to it. Saved compositions, undo records and sound exports contain no bitmap data.

The drawing loop in `noise.js` still determines the visible order and sets the translation, rotation and facing direction. The following pseudocode describes the decision inside that loop.

```text
for each visible band in the existing order
    if in the room, no retained voice, stable projection,
       no drag, zero band energy and an audited design
        if the slot no longer describes this picture
            clear the slot and draw its paths with the ordinary pen
        copy the slot under the current transform
    otherwise
        draw the part directly
draw the joints
```

Here stable projection means a stationary or pacing creature. Circling and wandering can change depth every frame. The program keeps those creatures on direct drawing, even if a particular moment would admit reuse. The close-up transition stays live too. Applying opacity to a combined image can differ from applying it separately to overlapping paths.

### Why a tile needs more than the nominal box

The design grid for a part is 360 by 160 units. Some paths extend beyond it. The code inspects the actual extrema of path points and retains the largest stroke radius. The wobble bound follows from the fact that each sine has magnitude at most one. Its largest possible horizontal contribution is 0.55 × (1 + 0.6) = 0.88 design units. The vertical contribution is smaller. We include the projected radius, that displacement and one backing pixel for edge coverage.

The stored image records its origin relative to the band. At creation, the code accounts for the fractional position of the projected origin. This avoids an unnecessary fractional translation for a stationary drawing. Moving, mirroring and rotating an image can still change its sampled edges.

In a headless browser test we compared 14 designs at four states, including repeated use within a step and reduced motion. At unit scale and integer placement we observed up to 13 differing alpha samples in one comparison. No fully opaque sample became transparent. This checks a specific clipping failure. It does not establish exact color equivalence at arbitrary angles. The integration test also saw reused tiles and live upper-body movement during a sound. We explicitly excluded the walking legs from that assertion.

## 4. Count the result in two ways

A browser pass may find nothing new to draw. A changed picture is a pass that returned a changed rectangle. In the first laptop experiment all passes returned changed pictures. We measured the sum of animation, lifecycle, comparison and final drawing time, divided by the number of passes.

| Trial in order | Thread ms per pass | Changed pictures per second |
|---|---:|---:|
| Direct | 14.786 | 60.53 |
| Reuse eligible parts | 12.592 | 61.13 |
| Also reuse the room | 12.580 | 60.90 |
| Reuse eligible parts | 13.310 | 60.96 |
| Direct | 15.241 | 59.54 |

The room trial retained the straight lines and door handle while continuing to draw the moving curve in the framed picture. One additional full-size RGBA image requires about 3.44 MB at 875 by 983 pixels. The first parts interval differed from the room interval by 0.012 ms, far below the variation between the two parts intervals. We removed that experiment from the application. The ticket keeps its probe.

The two direct intervals averaged 15.01 ms per pass. The two parts intervals averaged 12.95 ms. This is a reduction of about 14%. The most expensive pass during the second parts interval still took 21.667 ms of elapsed time. A 60 Hz panel has 16.67 ms between refreshes. A favorable mean does not guarantee a picture on every refresh.

### How much of a processor?

For the second test we used the kernel's cumulative execution counter for each browser thread. The set of thread IDs stayed fixed. We subtracted starting values from ending values and summed over all threads. The order was reuse, direct, direct, reuse. Each interval lasted approximately two seconds.

| Quantity | Direct | Reuse |
|---|---:|---:|
| Elapsed seconds | 4.058001 | 4.059722 |
| Main thread seconds | 3.700869 | 3.360542 |
| All browser thread seconds | 3.745940 | 3.388254 |
| One-core equivalent | 92.31% | 83.46% |
| Changed pictures | 235 | 246 |
| Changed pictures per second | 57.91 | 60.60 |

The difference is about 89 milliseconds of processor time per elapsed second. Multiplying the earlier two-millisecond saving by a fixed 60 pictures would give a different answer. The actual output rate changed, and the kernel counts work beyond the four paint timers. Neither test measured electrical energy. The audio context was inactive.

## 5. A drawing program for continuously changing paths

The supplied ctk-fx example compiles JavaScript pixel functions into WebAssembly. Its CRT effect reads an existing image. Noise must first produce that image. Applying a filter after every outline has been stroked would leave the main cost in place.

The second guide proposes retaining the pen as the artist's interface and extending Glimmung's existing sketch command list with paths. The list records geometry, paint and order. A later stage identifies disjoint rectangles of output pixels, or tiles, and gives each tile an ordered list of relevant drawing operations. A tile can run independently because only its owner writes those pixels. Within a tile, a white fill following a black line can cover the line. Order must be retained.

In a small source experiment the silent radio body produced 33 strokes and 372 segments. Testing every segment at every pixel of its 360 by 160 design grid would require 21,427,200 tests. Assigning conservative segment bounds to 16-pixel tiles gave 718 references and 183,808 candidate tests. At eight pixels the counts became 1,161 and 74,304. Smaller tiles exchange additional list work for less arithmetic. These are geometry counts, not timings against Canvas2D.

A compiler experiment with CTK Mid emitted a 74-byte WebAssembly module that computed squared distance for a cap. The exported function returned 25 for offsets 3 and 4. The full rasterizer, the GPU implementation and their presentation path are design work. [[PROJECT REPORT - F12-OS - How Glimmung runs two browsers|How Glimmung runs two browsers]] explains where the completed picture would go.

## Current status and reproduction

The running F12 received the desk archive in memory. Updating it returned the desktop to Classic. We reopened Paper and Noise with the saved composition. A reboot can discard the live archive. The source and regenerated development kit contain the optimization.

In the repository named above, start with `docs/performance-measurement.md` and the two guides in `ttmp/2026/12/27/F12-CANVAS--reuse-noise-canvas-artwork-during-animation`. The evidence for cycle 53 generation 9 is in `notes/hw-runs/2026-12-27-cycle53-gen9-noise-canvas.txt` and `2026-12-27-cycle53-gen9-canvas-reuse.txt`.

Run the ticket's `scripts/02-check.cjs` and `06-segments.cjs` from the repository root with Node. The browser check is `01-art.js` through `tools/browse.mjs`. For the hardware comparison run `03-frames.py cpu` from the kit with the room visible, the screensaver off, no other counter reader and no playing voices. The script switches eligibility temporarily and restores it.

The most important unanswered question concerns a warmed musical performance. When every creature has an active voice, the cache deliberately does less. Measure sound deadlines, input latency and total system CPU with the same movement before choosing another implementation.

## 27 December follow-up — which version survives a reload?

Installing the UI archive also replaced the desk service. The kernel rejected that instance's display acknowledgements because it accepts them only from its built-in desk. We returned to the built-in service while retaining the running document and verified that the studio still had its optimized cache. A fresh document on this generation will fetch older assets. For a repeatable installation, build the kernel with the revised UI included. The recovery and the measured three-view keyboard cycle are in [[PROJECT REPORT - F12-OS - How Glimmung runs two browsers|How Glimmung runs two browsers]].
