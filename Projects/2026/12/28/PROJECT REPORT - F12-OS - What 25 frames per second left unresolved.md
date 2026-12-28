---
title: "F12-OS - What 25 frames per second left unresolved"
aliases: ["F12-NOISE-RENDERER"]
tags: [project, graphics, glimmung, compiler]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What 25 frames per second left unresolved

In one playback interval the Framework Laptop 12 displayed 156 new
pictures in 6.209363 seconds. No stereo audio frames were missed.
The paired WebAssembly renderer reached 25.12 frames per second.
We left the existing Fluid mode selected.

This report follows the measurements behind that decision. Glimmung
is our operating system for the laptop. Its synthesizer, Noise, shows
a Room containing animated instruments. The sound changes their
shape. The browser computes drawing geometry while audio workers
prepare the music. Both activities use CPU time.

## What counts as a frame?

The browser visits instruments in paint order. It constructs paths,
turns strokes and filled regions into triangles, and packs those
triangles into a message. The drawing service checks the destination
and the mesh before it submits commands to the GPU. A completed
request can still be overtaken by a resize or a change of view.

```text
pen calls → outline and fill → positions and indices → request bytes
                                                            ↓
displayed picture ← current surface ← GPU completion ← drawing service
```

In book/kern/devloop/js/services/desk/ui/tuner.js the receiver
increments seen when the service reports a visible result. Closing
the view changes its epoch, a number identifying the active lifetime.
A reply for an earlier lifetime cannot publish to the new view.
The measurement uses differences in seen over a time interval.
Counting animation callbacks would include attempts that never
produced a visible result.

The full-quality trio target was 30 presentations per second.
At that rate the interval averages 33.33 ms. The best observed
interval averaged 39.80 ms. Its GPU lists took about 3.81 ms per
request. A service request and a visible picture are different
units, so subtracting 3.81 from 39.80 would not measure CPU time.

## Changing one stage

The experiment left the drawing service and the wire format intact.
The direct browser code computes screen positions when it discovers
a new vertex. The alternatives queue local points, execute one
compiled loop and place the results beside the original colour
bytes. A new matrix or the end of a section flushes the queue.
The [[PROJECT REPORT - Compiler Toolkit - Why a valid SIMD module drew the first point twice|compiler report]]
explains the distinct input loads required by the paired loop.

One source call may execute hundreds of times. Dust has four source
sites and can draw 520 dots. We therefore replayed whole programs
and compared complete packets. The 27 part and joint programs ran
at five levels apiece. The test included 0.03 and the next larger
JavaScript number because that change enables six strokes in Clunk.
Both alternatives matched the full 8,400,436 bytes generated for
135 fixed poses on the laptop.

That comparison controls the geometry inputs. It cannot predict
the timing of playback. With packing included, the scalar loop's
batch finished in 113.3 and 144.1 ms. Those are the two geometry
measurements of 110.5 and 140.4 ms plus packing of 2.8 and 3.7 ms. The paired alternative took
284.8 and 159.2 ms. Reversing the order changed the magnitude of the
difference. We have no isolated explanation for that variability.

## Playing the saved trio

The device was running kernel build 26, with the browser on the large
cores under the temporary placement policy. Each row uses the first
and last of four polls. The service averages come from its cumulative
counters over an enclosing window and are rounded.

| Path in order | Seen | Seconds | FPS | Missed stereo frames | GPU ms per request | Service ms per request |
|---|---:|---:|---:|---:|---:|---:|
| Direct | 138 | 6.260 | 22.05 | 0 | 3.907 | 8.830 |
| Scalar | 149 | 6.231 | 23.91 | 122 | 3.916 | 8.985 |
| Paired | 156 | 6.209 | 25.12 | 0 | 3.807 | 8.900 |
| Direct again | 139 | 6.188 | 22.46 | 86 | 3.916 | 9.165 |

The first voice call occurred about 1,003 ms after the initial
press. The later windows recorded first calls within 3.4 ms.
A voice call is a scheduling event. It does not measure the first
audible sample. The call counts were three, five, five and seven.
Different animation and sound histories limit the comparison.
The paired window is a useful observation. Claiming a reliable
percentage speedup from those four rows would exceed the evidence.

A missed stereo frame represents one left and right sample pair
that the audio stream needed before it was ready. The missed count
is the change in the stream counter during each measured window.

The paired window used about 28.21 browser thread milliseconds per
presentation, summed across threads. We subtracted each browser thread's start
counter from its end counter and divided their sum by 156. Two threads
can each accumulate a millisecond during the same millisecond of
wall time. It transferred roughly 916,038
bytes to GPU storage per request. Four graphics power samples ranged
from 0.82 to 0.85 watts. Those snapshots cannot establish energy
per presentation. After Hush the audio context suspended in each
rest check. The [[PROJECT REPORT - F12-OS - Which GPU engine was busy|engine monitor report]]
explains why completion times and power measurements have different
sampling boundaries.

## Three ways to check a circle

A triangle fan joins a point on the perimeter to successive pairs
of other perimeter points. The existing Room mesh uses this method
for complete circles. We placed three overlapping circles at two
successive horizontal positions. The direct path supplied final
vertices. The [[PROJECT REPORT - Compiler Toolkit - From a JavaScript line to an Intel vertex program|generated vertex call]]
reused a local perimeter and changed the placement rows.

Both GPU results covered 206 pixels at each position. Canvas
assigned fractional opacity to 66 pixels at each position. Summing
alpha and dividing by 255 gave about 202.84 and 202.86 fully opaque
pixel equivalents. The two triangle paths matched exactly and
neither reproduced the Canvas edges.

The second experiment asked whether the GPU could calculate coverage
directly. A fragment program handles one output pixel. In this test
it checks four locations offset by a quarter pixel horizontally
and vertically. The test uses four because it samples the center of
each quadrant. That rule gives a reproducible reference and makes
no claim about the quality of finer sampling.

- Moving discs accumulate opacity in paint order.
- A quadratic curve is sampled into four straight segments. The
  minimum distance to any segment determines stroke membership.
  Overlapping joins therefore receive the stroke paint once.
- A closed contour adds upward crossings of a ray and subtracts
  downward crossings. Reversing the inner contour cuts a hole.
  A self-crossing contour exercises both signs.

The device rendered two 64 by 64 images. A separate CPU calculation
used the same sample positions and allowed half a channel level for
rounding to eight bits. All 8,192 pixels passed. This result covers
the bounded test drawings. It cannot predict the cost of applying
that program to hundreds of dots across an entire Room.

## A failure after the timing run

The initial test requested the compiler dialog and moved on before
its asynchronous opening finished. The next read failed when the
browser restarted. The kernel log shows a fatal check at
simple_thread.cc line 59. The corresponding Chromium source checks
whether creating a thread succeeded. The ticket's sources/thread.txt
records the build-tree path and the body of SimpleThread::StartAsync.
Compare its CHECK(success) with the fatal line in
notes/hw-runs/2026-12-28-motionfatal.txt. The record identifies a failed
thread creation. It does not identify the exhausted resource or
prove that the dialog was responsible.

On the recovered browser we opened the Program view, entered Tuner,
observed seven visible results and zero failed draws, left Tuner,
checked that its surface was gone and then opened and closed the
compiler dialog. That sequence passed. The earlier failure remains
a reliability issue.

## Repeat the decision

In F12-NOISE-RENDERER use scripts/06-summary.py with
notes/hw-runs/2026-12-28-motionrun.txt and inspect sources/decisions.txt.
Divide 156 by 6.209363 and check both the frame interval and the
miss counter. Compare the same operation with the reversed fixed
batch in motionfixed.txt. For the pixel comparison read motiondispatch
and motionvector in the same directory. The crash evidence is in
motionfatal and the recovery in motionviews.

The experimental factories were loaded only in a disposable page.
Generation 26 keeps the existing Fluid mode. A future comparison
needs the same audio events and pose sequence on every target,
synchronized power measurements and a verified browser thread
budget before a replacement can qualify.

To recover the four playback rows without a laptop, run this from
the F12-OS checkout with Python 3. The script uses the standard
library and reads the archived measurements.

```sh
python3 ttmp/2026/12/28/F12-NOISE-RENDERER--*/scripts/06-summary.py \
  notes/hw-runs/2026-12-28-motionrun.txt
```

The line labelled points is the paired run. Its raw interval has
more digits than the presentation table. Use the raw duration
when recalculating the rate.
