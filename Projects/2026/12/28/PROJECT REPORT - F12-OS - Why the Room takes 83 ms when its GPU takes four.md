---
title: "F12-OS - Why the Room takes 83 ms when its GPU takes four"
tags: [project, graphics, glimmung, measurement]
type: project
status: experimental
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why the Room takes 83 ms when its GPU takes four

On the Framework Laptop 12, open Paper, then Noise. Each figure is a
musical instrument. The screen shows what the instrument is doing, so
a drawing that interrupts the sound has failed even if every line is
in the right place. The three instruments in this experiment moved around
the room while the browser played the Sleep movement.

> [!summary]
> One full picture took the graphics engine about four milliseconds.
> Sending an already prepared picture and waiting for its presentation
> took about 83 ms. The largest measured cost was preparing and submitting
> drawing commands. Keep Fluid on for normal playback.

## What changes when the room moves?

Consider the small radio in front of the figure at the left. Its pen
defines paths in coordinates local to a body part. The program changes
the path with time and with the energy of that layer of the sound. Then
the pose places the strokes relative to the feet. Walking, turning and
depth change that placement. Sliding a cached image across the floor
updates placement while leaving the needle and outline at their old time.

Fluid exploits that distinction. It staggers pose refreshes and reduces
the backing grid. Our full-detail comparison used 875 by 983 pixels.
Fluid used 656 by 737. The GPU experiment kept the larger grid and
evaluated every pose on every submitted frame. It allowed only one
submission at a time. A busy renderer therefore skipped whole instants
of animation. Full spatial resolution does not imply smooth movement.

## How a path becomes triangles

The compiler in `book/kern/devloop/host/noise-draw.mjs` already produces
executable drawing programs. The extra step is a different destination
for their pen. `js/services/desk/ui/room-mesh.js` collects lines and
closed outlines. Stroke width is applied before transforming into the
room. This matters when a creature faces the other way or breathes.

A filled mouth can bend inward. Joining every edge to a common centre
can colour pixels outside that mouth. Instead, split the outline into
horizontal bands wherever an edge begins, ends or crosses another.
Within one band the edges have a fixed left-to-right order. Walk them,
adding one for an upward edge and subtracting one for a downward edge.
A nonzero sum marks the interior. Each interval of interior sweeps out a
trapezoid. Two triangles cover it.

The edge of an ink line uses a different construction. At the inner row
of vertices the opacity is that of the line. At the outer row it is
zero. The processor interpolates these values inside the triangle.
Multiply the red, green and blue channels by opacity before interpolation.
For example, a black floor line with opacity 0.32 on white leaves about
0.68 of the white. Later paper fills cover it in drawing order.

    generated pen -> transformed triangles -> local browser
                                                   |
                                              draw service
                                                   |
    desktop <- surface.show <- free picture <- graphics engine

This uses the existing vertex colour shader of Glimmung's own render
driver. No Vulkan commands or per-creature GLSL compilation occur. The
experiment tests whether sending geometry to that driver helps. It does
not establish how a different graphics interface would perform.

## What a frame costs before a pixel changes

Three RGB colours take nine bytes. Each vertex uses two signed coordinates
in eighths of a pixel, one palette index and one opacity byte. Each triangle
therefore takes 18 bytes. Base64 encodes those 18 bytes as 24 characters.
One frozen request including its placement occupied 1,394,725 characters.
The service expands every vertex into seven floats. That costs 84 bytes
per triangle before commands, shaders or surface descriptors.

The first hardware attempt reported “no room for 25737 corners”.
The list has one MiB. Subtract 256 KiB for tables and 64 KiB for entries
that have to be near their base. The rest also holds the shader and
clear operation. Reserving a page for these allowed the picture to finish
in several batches. Only the first clears. They all target the same
back picture, which the browser presents exactly once. The browser owns two picture slots. While slot 0 is on screen,
the service can write slot 1. A submitted picture can be hidden behind
another window. The browser cannot infer from visibility alone that the
old slot is free. Only the returned list of free slots authorizes reuse.

## Does compositing explain the delay?

Compositing combines the program picture with the rest of the desktop.
To keep this work nearly constant, the test retained the same visible
surface, camera, palette and placement. It captured one frame, stopped
fresh submissions and replayed either the entire geometry or one triangle.
The order was full, tiny, tiny, full to expose changes during the trial.
All forty replies recorded a visible picture on surface 1282.

| Ten submissions each | Median reply ms | Mean draw service ms | Mean engine ms |
|---|---:|---:|---:|
| Full | 83.40 | 56.30 | 4.01 |
| One triangle | 16.65 | 3.99 | 2.19 |
| One triangle | 16.50 | 3.04 | 2.19 |
| Full | 83.30 | 51.95 | 4.01 |

The engine measurement is inside the service measurement. Subtracting
their means leaves 48 to 52 ms per full request within the service.
The interval covers vertex expansion, list construction, submission and
waiting outside the measured engine work. It excludes the page's path
generation. The counters come from differences of rounded cumulative
averages. Small differences are approximate.

An empty-looking frame still waits for presentation. A display refreshing
60 times a second has 16.67 ms between refreshes. The small request fits
that interval. The full request takes about five intervals. We cannot
subtract one median from a mean to recover an exact compositor time.
Nor did we isolate the cost of decoding from memory copies.

## The decision in a moving room

In the live GPU interval, 45 newly seen pictures in 6.346 seconds give
7.1 presentations per second. The browser main thread used 3.02 CPU
seconds and draw used 2.00. The sound stream's missing-frame counter
advanced by 175,372. The adjoining Canvas measurements showed no increase
within their sampled windows. Those windows had different worker and
motion histories. Browser picture counters also include unrelated changes
to the desktop. These are diagnostic observations, not a synchronized
animation benchmark.

The package power samples during GPU playback ranged from 15.79 to
19.66 W. Fluid settled near 14.9 W. The changing workloads and missed
audio prevent an equal-output energy comparison. The captures also showed
that the first opaque layer covered the creature labels and Room controls.
We added their rectangles to desktop composition. Fixed-point coordinates,
bounded joins and polygon edges can still differ from Canvas.

## Reproduce the distinction

Read `F12-NOISE-IR/design-doc/03` and the ticket's `scripts/13-present.py`.
In the repository root, give `scripts/14-times.py` the file
`notes/hw-runs/2026-12-28-isolate.txt`. The two small rows should approach
one display interval. Compare the service mean with the engine mean.
To improve the result, measure a buffer that the driver can consume
directly. Repeating the same geometry through another interface would
still leave the expansion cost if it retained this representation.

## Follow-up on 28 December 2026 · What can stay in graphics memory?

An experiment can remove the largest measured cost and still leave a
slow application. Consider two triangles forming a rectangle. The old
service visited six corners, converted six coordinate pairs to floats,
and calculated a premultiplied color six times. Each output record
held seven floats, so the drawing consumed 168 bytes of vertex data.
The new representation stores four positions with colors and six small
integers. Each integer selects a position and its color. The graphics
engine reads 48 bytes of vertex records and 12 bytes of indices for
that rectangle. A second drawing of the same rectangle can use both
arrays where they already lie.

### What the engine reads

In `book/kern/devloop/js/drivers/render.js`, the mesh step supplies
two element descriptions. The first fetches X and Y as two 32-bit
floating point numbers. The hardware supplies zero for depth and one
for the fourth coordinate. The second fetches four bytes beginning at
offset eight. A normalized byte is converted to a number between zero
and one. For a red value of 240 and an opacity byte of 128, the page
stores round(240 × 128 / 255) = 120 in the red channel. The engine
supplies 120 / 255 to the existing shader. Rounding costs at most half
a byte level per channel before interpolation.

The driver sets the indexed access bit on the draw command. The engine
now uses the next 16-bit integer in the index buffer to locate each
12-byte record. The service checks index bounds before submitting the
command. The page never supplies a graphics address. The ordinary
nonindexed draws keep their previous layout.

### Why the first cache missed

I tried sharing all corners with equal coordinates and equal paint.
This saved the most space on the first frame. Two distinct points can
round to the same eighth-pixel coordinate. Moving them together by a
fraction of a pixel can separate their rounded values. If that happens
near the beginning, every later index can change.

The next version shares a point when the construction of the outline
uses the same endpoint twice. Two neighboring triangles in a stroke
have this property. So do two adjoining trapezoids along a continuing
edge. Translating 54 poses by a third of a pixel then preserved all
1,249,920 index bytes. The coordinate lookup preserved only 159,624
bytes of complete index arrays. That experiment holds the shape fixed.
The playing instruments also bend, change size and emit new marks.

### A second copy inside the service

On generation 13, 21 live requests omitted 426,708 index bytes. Only
248,532 bytes of writes to graphics memory disappeared. The service
packed vertex and index arrays consecutively. If the first instrument
grew, the second index array moved. The browser could omit it from the
request while the service still had to write it in another place.

Commit `5e7babc` gives each section a fixed index address. Fifteen
slots of 128 KiB cost an additional 1,920 KiB when Room uses the engine.
Here a section is an ordered group of triangles for a layer or part
of an instrument. Its header specifies how many leading pairs of indices still
match. If six indices survive, the new write begins twelve bytes into
the slot. Only checked indices are eligible for reuse. After the engine
sleeps, the service restores the arrays from ordinary memory. Vertex
records still occupy a packed region. Growth ahead of a static vertex
array can require a local copy.

### The result in a moving Room

Each row covers four polls during three-instrument Sleep on the F12.
The CPU columns measure accumulated execution time over the interval.
The browser column follows the busiest individual browser thread by
its identifier. A missed frame here refers to stereo audio.

| Generation | Seconds | Seen | FPS | Draw CPU s | Busiest browser CPU s | Missed audio frames |
|---|---:|---:|---:|---:|---:|---:|
| 10, expanded | 6.346 | 45 | 7.09 | 1.998 | 3.018 | 175,372 |
| 12, rounded lookup | 6.256 | 57 | 9.11 | 0.463 | 4.464 | 116,819 |
| 13, shared points | 6.233 | 65 | 10.43 | 0.607 | 4.235 | 138,457 |
| 14, stable slots | 6.263 | 66 | 10.54 | 0.616 | 4.203 | 135,674 |

The drawing service spent about 31% of its former CPU time over a
similar interval. The busiest browser thread used more CPU time.
Generation 14 presented one more picture than generation 13 in a
slightly longer interval. The observations support no separate claim
of faster animation from the slot change alone. Movement and worker
activity differed between runs. An energy saving remains unproven.

The traffic experiment sampled another 21 requests. Their arrays totaled
18,769,836 bytes. The page omitted 1,126,960 bytes of indices and no
entire vertex arrays. The service wrote exactly the remaining 17,642,876
bytes into graphics memory. This accounts for every omitted byte, but
only 6% of the total qualified for reuse during motion.

For a controlled check, replay the very same generation 14 picture
through the same surface. The full request contained 1,098,181 bytes
and wrote 823,476 bytes of geometry. The retained request contained
229 bytes and wrote zero geometry bytes. The two full groups had
median replies of 33.3 ms each. The retained groups measured 16.70
and 16.75 ms. All forty submissions were seen. The engine took about
3.5 ms either way. Comparing with the original 83 ms run is useful for
scale, although the old capture had a different pose and size.

### How to check the result

Read F12-NOISE-IR guide 04. From the repository root, run its
`scripts/14-times.py` with `notes/hw-runs/2026-12-28-gen14-indexed.txt`.
The retained rows should each report zero upload bytes. Then use
`scripts/18-live.py` on that file to recover the 66 presentations.
The first check excludes pose generation. The second includes it.
A further investigation should time the browser's path construction,
encoding and transfer separately. Leave Fluid on for playback while
audio still drops out.
