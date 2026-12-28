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
