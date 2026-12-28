---
title: "F12-OS - Moving twelve thousand vertices with 32 bytes"
aliases: ["Glimmung vertex placement"]
tags: [project, glimmung, graphics, performance]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Moving twelve thousand vertices with 32 bytes

Move one instrument in the Noise synthesizer one pixel to the right.
Which bytes have to cross from the CPU to the GPU? The answer on the
Framework Laptop 12 was 152,484 with the existing renderer and 32 with
the experiment. The same experiment increased drawing service time
when we played three instruments together. To explain both results we
need to follow the lifetime of a drawing across two frames.

## What the browser knows

Noise runs inside the browser of Glimmung, our operating system.
Its Room view draws each instrument as a creature. The drawing program
can change a contour in response to sound. It can also move the entire
creature across the screen. These operations become difficult to
distinguish once the browser has computed screen coordinates.

The browser turns filled regions and wide strokes into triangles.
This operation is called tessellation. Each triangle refers to three
entries in a table of vertices by their integer indices. Adjacent
triangles can share vertices. In one capture the largest creature
section had 51,774 indices describing 17,258 triangles.

| Stored field | Count | Bytes per entry | Total bytes |
|---|---:|---:|---:|
| Position and colour | 12,707 | 12 | 152,484 |
| Index | 51,774 | 2 | 103,548 |
| Placement | 1 | 32 | 32 |

Each position consists of two single-precision numbers. Four more
bytes hold red, green, blue and opacity, with the colour channels
already multiplied by opacity. When a move changes every position,
the existing path rewrites the interleaved colours too. The indices
can stay because each triangle still joins the same three vertices.

## Computing a position during drawing

An affine transformation expresses translation, rotation, scaling
and shear with six numbers. Two rows of four floats hold those six
coefficients and two unused fields. The GPU can now apply the same
transformation to every vertex. One use of a mesh with a particular
pair of rows is an instance.

```text
local vertex    (x, y) and colour       advances per vertex
placement       (a, c, tx, 0)           advances per instance
                (b, d, ty, 0)

screen_x = a × x + c × y + tx
screen_y = b × x + d × y + ty
snap(p)  = floor(8 × p + 0.5) / 8
output   = (snap(screen_x), snap(screen_y), 0, 1) and colour
```

The rounding operation places coordinates on an eighth-unit grid.
At an exact midpoint it chooses the greater coordinate. Rounding
before translation could produce a different result. For example,
a local coordinate of 0.05 and a translation of 0.05 sum to 0.10,
which rounds to 0.125. Rounding the local coordinate first gives
zero and the translated result rounds to zero again.

Consider Clunk, one of the instruments. At half level the line
starting at (247, 34) moves down by 13 × 0.5 units. With a vertical
origin of 800, the second row becomes (0, 1, 806.5, 0). The first
point lands at (247, 840.5). The compiler fixture computes the
level adjustment first. The device test combines it with the origin.
The two calculations agreed for the nine fixture points. To test
coverage we gave the line a width of two units and a length of 52.
We checked 104 pixels at each of two placements on the laptop.
This connects the two tests at a specific input. The compiler did
not generate the device program used here.

## How the driver supplies the rows

A vertex shader is the program the graphics processor executes to
produce a transformed vertex. We compiled one fixed shader with Mesa
26.3.3 on the build host. The 400-byte result targets the F12's
Intel graphics device. The laptop driver loads these instructions.
It does not run Mesa for each drawing.

The output layout matters as much as the arithmetic. The following
stage expects a header in slot zero, position in slot one and colour
in slot two. The fixed layout met that contract. A separate layout
placed colour in slot five. Inspecting the compiler output before
running it let us reject that configuration.

```text
browser mesh and rows
    ↓ validated drawing request in the trial
drawing service retained copy
    ↓ upload changed ranges
GPU vertex buffer + index buffer + placement buffer
    ↓ indexed fetch with independent stepping
fixed vertex shader → triangles → covered pixels
```

In book/kern/devloop/js/drivers/render.js the operation is
`batch.instances(vertices, ids, count, rows, times)`. The first two
input elements provide the vertex position and colour. Elements two
and three advance together once per placement. The driver restores
ordinary stepping for the next mesh. Otherwise the meaning of the
next draw could depend on which object preceded it.

The 23 device checks on generation 25 include reflected and clipped
geometry, rounding ties, a compute operation between draws and
unchanged memory around the target. The host tests also decode
command words. A picture can look right even if a setting leaks
into the next draw. Checking the following command sequence makes
that mistake observable.

## Which copy survived?

The drawing service owns a copy of the mesh. GPU storage can be
released during inactivity. A small incoming message therefore
does not guarantee a small GPU upload. We recorded both boundaries
while replaying a single frozen creature.

| Operation | Mesh request bytes | GPU bytes written |
|---|---:|---:|
| Direct definition | 256,060 | 256,032 |
| Direct move | 152,512 | 152,484 |
| Instanced definition | 256,096 | 256,064 |
| Instanced move | 64 | 32 |
| Same placement after inactivity | 64 | 256,064 |

The 64-byte request contains 32 bytes of control information and
32 bytes of rows. After 2.1 seconds of inactivity the service had
to restore the two geometry tables as well. The restored picture
matched the preceding instanced picture exactly.

Our first capture included a moving Canvas underneath the GPU
surface. It produced 1,478 changed Room pixels on wake. We stopped
the callback and cleared the underlying image. With that correction
the CPU and GPU versions still differed at three pixels in the
original 960 by 600 image and two after translation. The largest
channel difference was 13 levels. The direct move itself changed
7,756 pixels. Floating-point evaluation order could explain the
small discrepancies. We did not isolate their cause.

## What happened when the sound changed?

We ran the same saved trio in both orders. Each frame-rate sample
covers about six seconds. Service times are estimates per request
from rounded cumulative counters over a slightly wider interval.
A request and a displayed frame are different units.

| Order | Path | FPS | Bytes per draw | GPU ms | Service ms |
|---|---|---:|---:|---:|---:|
| First | Direct | 21.34 | 907,306 | 3.912 | 9.222 |
| Second | Placed | 20.48 | 927,565 | 3.888 | 12.889 |
| First, warm | Placed | 20.00 | 963,629 | 4.024 | 13.195 |
| Second, warm | Direct | 18.78 | 1,011,964 | 4.002 | 9.869 |

The first direct run spent 962 ms starting sound. The subsequent
starts took about one millisecond. Even the warm runs had different
animation histories. The frame-rate ordering reversed. Service time
rose by 3.667 and 3.326 ms with placement. Neither pair supports
a claim of a repeatable frame-rate gain or a power saving.

The browser still generated triangles for live creatures. Changes
to shape or colour invalidated retained vertices. Splitting a frame
into sections also introduced work to validate ranges and transforms.
The timing includes all of these costs and does not separate them.
The frozen test establishes what a rigid move can save. The live
test establishes how little of that saving survived this integration.

## The decision and the next experiment

Commit `7e5bb70` preserves the trial. Commit `e8c43fe` removed the
browser and service changes. The driver operation and its tests
remain available. The next experiment should begin where the program
still distinguishes shape, paint and placement. See
[[PROJECT REPORT - Compiler Toolkit - Which parts of a drawing change with the sound|the drawing compiler]].
For each path that survives a sound change, count both the CPU
tessellation skipped and the GPU bytes avoided. Compare the same
sequence of poses with and without reuse. This would remove the
animation-history difference from the comparison.

## Checking the result

Start with ticket F12-GPU-VERTEX. Its scripts directory contains
`10-room.vert` and the build scripts. Compare the compiler layout in
`sources/compiler-fixed.txt` with `sources/driver-words.txt`.
Run the following from the repository root with the ticket path
assigned to T.

```sh
node "$T/scripts/08-clunk.mjs"
node "$T/scripts/02-packet.mjs"
```

The packet test retrieves the trial from Git. Live replay with
`04-live.py` and `05-rigid.py` requires the trial build. The raw runs
are in `notes/hw-runs/2026-12-28-gen25-{instances,static,live,warm}.txt`.
Compare them with `sources/pixels.txt` and `sources/windows.txt`.
The separate [[PROJECT REPORT - F12-OS - Which GPU engine was busy|GPU activity report]]
explains how to measure engine time between readings on generation 26.
