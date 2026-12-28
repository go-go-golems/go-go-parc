---
title: "F12-OS - When a moving instrument can reuse its image"
type: project
status: experimental
tags: [project, glimmung, graphics, performance]
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a moving instrument can reuse its image

The drawing service uploaded 108,984 bytes to display a figure that
moved one pixel. On the same laptop we reduced that to 1,524 bytes by
saving a transparent picture of the figure. Then we played the music
and observed 2,210 decisions about whether to save a picture. Every
decision was negative. How can both measurements be correct?

> [!summary]
> The first experiment froze time and translated a rigid drawing. The
> second let the instruments play and walk. The graphics processor could
> reuse a saved image, including after a rebuild when graphics memory was
> released. Our rules for preserving the appearance of the live drawing
> found no opportunity to use that operation. We removed the experiment
> from the product. The live application continues to draw triangles.

## What the application asks the laptop to draw

Glimmung is an experimental operating system on a Framework Laptop 12.
Its desktop runs local applications in a browser. Noise is one such
application. In its Room view, moving figures represent instruments.
Choosing Sleep starts a musical passage. As notes sound, parts of each
instrument change shape. A figure can also walk while its components
move relative to one another.

The graphics path in [[PROJECT REPORT - F12-OS - How a binary request brought Noise to 20 FPS]]
sends the drawing service a binary description of triangles. A vertex
holds a position and a color. Three indices select the vertices of a
triangle. A section groups vertices and indices so that a later request
can refer to arrays the service already has. The service uploads changed
data into memory the graphics processor can read. The processor determines
which pixels each triangle covers and combines their colors with those
already drawn. This conversion into pixels is rasterization.

Where could we avoid work? Reusing indices saves the list of connections
between points. Reusing vertices also saves their positions, which usually
change when a figure moves across the screen. Reusing an image saves
the rasterized result, provided we can identify a part of the drawing
whose pixels are still correct. It could also let the page omit the work
of generating those triangles in the first place.

The relevant unit in Noise is a **band**, one group of strokes drawn
together in an instrument. The test trio has thirteen bands. A whole
instrument would be cheaper to describe but a single moving detail would
invalidate every part. Drawing selected bands separately also lets us
place them in the same sequence as the original strokes. Two overlapping
translucent colors usually give different results if we reverse them.

## Which motion preserves an image?

Consider a vertical edge at horizontal coordinate 400.25. Moving it to
401.25 preserves the fraction of each edge pixel covered, one column
farther right. Moving it to 401.50 changes that fraction. Rounding the
new position to the next integer loses motion. Filtering an existing
picture at a fractional offset can soften fine strokes. We chose to
preserve the original fractional position, called the pixel phase.

The page maps local coordinates to the drawing surface with a two by two
matrix and an offset. The matrix captures rotation and scale. The offset
has integer and fractional parts. For a negative offset of −0.25, taking
the floor gives −1 and leaves a fraction of 0.75. The same decomposition
works when a figure crosses the left edge.

A match requires the same instrument instance and band, matrix, fractional
offsets, opacity, colors and inputs to the drawing routine. The time step
of the pen matters because even a quiet stroke can vary with time.
An integer offset is the one value we intentionally allow to change.

```text
for each band in drawing order
    if the band can change internally or its pose is unsupported
        draw directly
    else if the previous band has the same identity and drawing inputs
        refer to its arrays and send the current image position
    else
        generate the triangles and find their bounds
        if they fit one section and one picture
            subtract the integer origin from each vertex
            send these local triangles and the origin
        else
            keep the direct drawing
```

An admission means the page tries the image path. A definition supplies
a new drawing. A service hit means the stored picture can be sampled
without drawing that definition again.

The page computes bounds from the actual vertices, including stroke
width. If a thick line extends two pixels beyond its endpoints, using
only the endpoints would cut off part of it. A saved displacement between
the integer offset and the corner of the bounds lets the next request
move the picture without generating vertices again.

## A retained description and a disposable picture

Two independent decisions determine whether this saves work. The browser
can recognize unchanged inputs and omit geometry. The service must also
know whether the corresponding pixels still exist. The following diagram
shows the experimental path in commit b42e235.

```text
Noise page                              Drawing service
noise.js chooses a band
room-mesh.js writes a section    ---->  roomPacket reads flags and position
                                        paintRoom selects a picture slot
                                          |
                      same arrays, count and slot with image present?
                             /                              \
                           yes                               no
                            |                       clear transparent
                            |                       draw local triangles
                            +-------------------------------+
                                            |
                               blend over Room at (x,y)
                                            |
                               continue in original order
```

Bit 17 in the section flags introduces one extra 32-bit word. It packs
two signed 16-bit coordinates. The service checks the placement against
the Room coordinate bounds. It chooses a picture slot in request order.
The page cannot supply an address in graphics memory. If bands exchange
slots, the service checks the retained arrays and rebuilds as needed.

The graphics driver already supports switching the destination image.
The operation used on a miss is approximately

```js
batch.to(picture).clear(0).mesh(vertices, indices, count)
batch.to(room).over(picture, {x, y})
```

Only the second line is needed on a hit. The transparent background has
zero opacity and zero color. For each color channel the stored value is
already multiplied by opacity. With that convention the result of drawing
a source over a destination is the source value plus the destination
value multiplied by one minus the source opacity. The untouched parts
of the picture leave the room unchanged. Saving intermediate colors at
limited precision introduces a possible extra rounding step.

### How much memory can remain occupied?

A picture uses 512 × 1,024 × 4 bytes, exactly 2 MiB. The trial reserved
room for at most four pictures in a 16 MiB pool. The budget below uses
4,096-byte pages. Its purpose is to bound the trial before admitting
another picture.

| Use | Pages |
| --- | ---: |
| Planning allowance based on the service’s small pool | 320 |
| Three MiB of vertices and 23 index regions of 128 KiB | 1,504 |
| Four pictures | 2,048 |
| Total before other allocation costs | 3,872 of 4,096 |

The allowance is conservative. The service opens the large pool for Room
and does not separately allocate another small pool.

The index count starts at fifteen. Each new picture can separate a
direct section at both ends, so four attempts can add eight sections.
A host test caught an incorrect count in the initial expected size.
The device reported 9,564,160 free bytes before picture allocation,
7,467,008 after one and 5,369,856 after two. Those readings verify the
incremental cost for the first two pictures. We did not fill all four
on the laptop.

The service releases its graphics pool during inactivity. In the test
we held one request before it reached the native browser for 2.5 seconds.
The service reported a closed engine and a pool size of zero. When we
released the request, the wake count rose from three to four and the
picture draw count rose from 65 to 66. The service still had the triangle
arrays and could recreate the missing image. A restart of the whole
service would also lose those arrays and would require a new definition.

## Control experiment on a single instrument

We froze the page clock and fixed the pose, then alternated the body
between horizontal positions 400 and 401 at height coordinate 800.
The shadow remained separate so it could move across the floor. This
control asks what happens when the exact reuse condition is satisfied.

| Warm interval | Direct | Saved body |
| --- | ---: | ---: |
| Drawing requests | 64 | 67 |
| Service picture hits | 0 | 67 |
| Mesh request bytes during motion | 109,024 | 1,580 |
| Geometry upload bytes per request | 108,984 | 1,524 |
| Estimated GPU time per request | 2.474 ms | 2.539 ms |
| Estimated total service time per request | 3.396 ms | 3.513 ms |

The first byte count measures the mesh message without placement JSON.
The second counts geometry written to graphics memory. Request headers
explain the difference. The remaining moving geometry includes the
shadow. When movement stopped, the existing direct protocol needed only
40 bytes for an unchanged mesh. The saved version needed 56.

To recover interval timing from cumulative service averages, multiply
each average by its request count, subtract the starting product from
the ending product and divide by the number of new requests. Rounding
in the reported averages makes the results estimates. The 98.6 percent
reduction in uploads did not produce a meaningful reduction in graphics
time. Reading and blending a large picture still costs time.

Separate process samples measured 0.358 browser CPU seconds over 2.023
seconds for direct rendering and 0.161 over 2.130 for the saved body.
Drawing service CPU use was 0.047 and 0.053 seconds respectively.
The browser result warrants studying repeated geometry generation.
These samples have different boundaries from the service counts. Dividing
one by the other would give a misleading per-request cost.

## Did the picture change?

The browser places its drawing surface inside a larger desktop. The
screen capture API returns a scaled view of that desktop. Its coordinates
differ from those used to rasterize the triangles.

We captured 960 by 600 screen images and compared the displayed Room
rectangle from (90, 80) up to but excluding (536, 544). Each comparison
covers 206,944 pixels. A pixel counts once if any red, green or blue
channel differs. Peak is the largest absolute channel change on a scale
from zero to 255.

| Pair | Pixels changed | Peak |
| --- | ---: | ---: |
| Direct and saved | 6 | 1 |
| Direct and saved after translation | 5 | 1 |
| Saved before and after engine release | 0 | 0 |
| Direct and saved at the clipped left edge | 2 | 1 |
| Two overlapping bodies | 15 | 1 |
| Bodies with lateral positions exchanged | 17 | 1 |
| Direct at 400 and direct at 401 | 2,686 | 122 |
| Full Canvas and direct GPU | 10,691 | 206 |

The direct movement comparison shows the crop can detect the intended
one-pixel displacement. The small differences on saved images are
consistent with rounding, though the captures cannot establish their
cause. The much larger Canvas difference is already present before saving
an image. Agreement with the direct GPU path cannot certify agreement
with Canvas.

On the first attempt at the overlap test the browser restarted before
the first two-body picture. The host failed to decode the reply and the
diagnostic recorded a breakpoint at 0x43a16a8. Reopening Paper, the
desktop application hosting the test, allowed the comparison to finish.
Exchanging lateral positions did not test every change of drawing order.
We retained both logs and have no diagnosis for the restart.

## What happened during Sleep?

The laptop ran generation 20 with browserarch 89e31c89, tracing disabled
and temporary multicore placement. Both windows used the same saved
composition and an 875 by 983 drawing surface. The direct mode and the
experimental mode shared the same kernel.

| Live sample | Direct | Admission rules enabled |
| --- | ---: | ---: |
| Seconds | 6.202 | 6.209 |
| Visible pictures | 124 | 132 |
| Pictures per second | 19.99 | 21.26 |
| Browser CPU seconds | 5.307 | 3.793 |
| Drawing CPU seconds | 0.542 | 0.571 |
| Missed stereo frames | 847 | 1,670 |

CPU seconds measure time executing across threads. A stereo frame is one
left and one right audio sample due together. Misses count missing sample
pairs, so their unit differs from a visible picture.

The page counted the first failing condition on each visit. These
counters include warmup. Across 170 evaluations of thirteen bands,
850 visits failed the test for a design capable of holding still.
Another 981 had voices or residual activity. The remaining 379 had
walking patterns the conservative policy excluded. That accounts for
all 2,210 visits. Neither the page nor the service created a picture
during this playback.

It would be easy to report the additional eight pictures as a gain.
The operation under study never ran. The processor power samples also
varied between these short windows. The four direct readings were 20.33,
19.85, 18.31 and 17.53 W. The trial gave 16.10, 17.43, 17.49 and 14.93 W.
Power was already falling during the first window. A single ordered pair
with zero hits cannot establish an energy benefit from caching. Both windows missed audio frames.

Relaxing the walking rule alone would admit at most 379 visits to the
next test. Across all bands, counters recorded 1,704 placement changes
and 1,704 changes in phase or scale. Equal totals do not establish that
each pair of events coincided. A separate stationary figure produced
52 definitions and no hits before a note. The pen can change seven times
a second. Recording which field of the key changed would distinguish a
pen update from other causes of missed reuse.

## What to test next

The project looks for a repeatable benefit of at least 1 ms or 0.1 W
before retaining extra complexity. Commit 36bbdaf restored the direct
path. We stopped before production restart recovery, concurrent close,
long power runs and wider catalog qualification. The negative result
applies to this admission policy and workload. It does not rule out
sharing smaller parts of moving instruments.

The next question is whether local points stay fixed while the screen
coordinates change. Record the local points of each stroke before applying
the pose. Compare consecutive drawings and count how many vertex bytes
could stay in graphics memory if the processor applied the transformation.
This preserves the ability to rasterize a fresh edge at a fractional
position. Pursue it only if those counts justify changing the renderer.

## Reproduce the analysis

The F12-GRAPHICS-CACHE ticket contains the full captures, scripts and
guide. From the F12-OS repository root, with Node, Python and Pillow
available, run the following commands. The host test reads the experimental
files from Git so the checkout can stay on the direct implementation.

```sh
ticket=ttmp/2026/12/28/F12-GRAPHICS-CACHE--reuse-instrument-images-in-a-moving-room
node "$ticket/scripts/02-tiles.mjs"
python3 "$ticket/scripts/06-results.py"
python3 "$ticket/scripts/04-pixels.py" 90 80 536 544
```

Read the prototype with `git show b42e235`. Under
`book/kern/devloop/js/services`, start at `desk/ui/noise.js` for the
eligibility rules, then `desk/ui/room-mesh.js` for the placement word
and `draw/service.js` for the picture lifetime. The device harnesses
are scripts 03 and 05. The original evidence is in
`notes/hw-runs/2026-12-28-cache20-*.txt`. The failed first overlap
attempt is in cross.txt and the completed comparison in cross2.txt.
