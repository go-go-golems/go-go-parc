---
title: "F12-OS - Where the next Room frame waits"
aliases: ["Noise frame admission"]
tags: [project, glimmung, graphics, performance]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where the next Room frame waits

At 9516.6 milliseconds the browser had received and parsed the answer to
drawing request 526. At 9536.5 milliseconds the drawing function next
ran. Nearly twenty milliseconds had passed with an image available for
reuse. On a screen updating sixty times per second a complete display
interval lasts about 16.67 milliseconds. Where had that time gone?

Noise is a synthesizer on Glimmung, an experimental operating system
on the Framework Laptop 12. In Room each instrument appears as a figure
that moves and changes shape with the music. The local browser draws
those figures and also participates in producing sound. A listener
cares about the delay after a touch, the spacing between pictures and
the continuity of the music. Each requires a different measurement.

> [!summary]
> In a trace of three instruments playing Sleep the page entered its
> drawing callback 305 times. On 157 occasions it was still waiting for
> the previous drawing. All 148 submissions were reported visible. The
> graphics processor averaged 3.52 ms of execution per submission. The
> mean interval between drawing starts was 45.54 ms.

## What the first measurement could not see

The [[PROJECT REPORT - F12-OS - How a binary request brought Noise to 20 FPS|binary transport experiment]]
removed an expensive conversion from geometry to text. It recorded
timestamps at the start of the walls, when the browser returned a
promise for a drawing request, and when the promise resolved. A promise
allows a program to receive an answer later while other work proceeds.

A fresh analysis of the old three-instrument trace found 135 adjacent
pairs of recorded drawings with the following mean durations.

| Interval | Milliseconds |
|---|---:|
| Beginning of walls through return from fetch | 18.41 |
| Return from fetch through promise resolution | 24.27 |
| Resolution through the next recorded walls | 7.90 |
| Start to start | 50.58 |

Each pair supplies all three intervals, so the means add. Independent
medians would not generally add to the median of the whole.

Parsing the reply might occupy some of the last 7.90 ms. Another
possibility was delay before the next animation callback, the function
the browser runs when the page requests another drawing opportunity.
Our old trace began inside the wall routine. Any visit to the page that
skipped the walls disappeared from the record.

## Which participant may reuse an image?

The native browser owns a surface, an area of the desktop with two
images. Each has a slot number. One can be visible while the other is
filled. The drawing service checks triangles, places the arrays in
graphics memory and submits commands. After that service answers, the
browser asks the kernel to show the completed image. The answer identifies
the slot that can safely be written next.

```text
page       native browser       draw service       kernel
  | request     |                    |               |
  |------------>| draw into slot 0   |               |
  |             |------------------->|               |
  |             |<-------------------|               |
  |             | show slot 0                        |
  |             |----------------------------------->|
  |             |<-----------------------------------|
  |<------------| seen, slot 1 free                  |
```

A vertex stores a screen position and a color. A list of indices
selects three vertices for each triangle. The service can remember
these arrays for the next drawing. The geometry has its own identity. Each accepted drawing has a serial.
A later submission can name that serial as its base and omit unchanged
arrays or prefixes. Request 526 supplied geometry 173 based on 172.
The kernel returned slot 1. Request 528 wrote slot 1 and named geometry
173 as its base. Native request numbers belong to a different sequence.

If the page prepares another picture before the answer, it can already
evaluate the paths. It must preserve the submitted arrays until the
answer determines which base it may use. Otherwise a valid serial can
describe the wrong array.

## Connecting the clocks

Generation 18, diagnostic commit 6d38014, recorded callback entry before
the pending check. The page saved the callback index and view lifetime.
The browser returned the request number, slot, elapsed times and results
of draw and show. The drawing service reported parsing, preparation
and the timing information already collected by the graphics driver.

We computed durations on each originating clock. The page measures
milliseconds. The native clock counts nanoseconds. The driver converts
command ticks to microseconds using its own frequency. Identifying the
same request lets us compare durations without assuming that two clock
origins coincide.

We checked consecutive bases and free slots, page event ordering,
surface identity and packet lengths reconstructed from section counts.
There was no trace overflow. At the stop point 147 replies had arrived.
The last pending request completed during collection, yielding 148.

## Reconstruct request 526

| Page event | Time in ms |
|---|---:|
| Callback 4 entered | 9494.3 |
| Wall construction started | 9494.5 |
| Fetch returned | 9504.5 |
| Reply arrived | 9516.6 |
| Reply parsed | 9516.6 |
| Callback 5 entered | 9536.5 |
| Wall construction restarted | 9536.8 |

The 42.3 ms between wall starts include 10.0 ms through synchronous
submission, 12.1 ms awaiting the promise and 20.2 ms before walls began
again. Parsing finished within the recorded clock tick. The 19.9 ms
delay from parsing to callback entry was the longest in this recording.
No intervening callback ran. We cannot tell what occupied the browser
or scheduler for that entire interval.

The native browser measured 8.978 ms until the draw answer and 3.281 ms
for presentation. Their sum slightly exceeds the page's 12.1 ms wait.
Native processing can start before fetch returns. Those intervals overlap.

The service wrote 641,456 bytes into graphics memory. The mesh comprised
641,520 bytes. There were four sections. The frame header takes sixteen
bytes and each section adds twelve. That accounts for the 64-byte
difference in this example. The equality need not hold after an engine
release or when an array changes address.

## Which delay recurs?

| Observation | Mean ms | Median ms |
|---|---:|---:|
| Wall drawing through submission | 14.465 | 13.350 |
| Waiting for the promise | 23.285 | 22.750 |
| Reading the JSON result | 0.102 | 0.100 |
| Parsed result to next callback | 7.482 | 8.100 |
| Callback entry to wall drawing | 0.207 | 0.200 |

The first, second, third and last rows cover requests. The fourth
needs a following request and therefore has one fewer observation.
The measured mean spacing between wall starts was 45.539 ms. Nearly
the entire recurring delay after a reply falls between parsing and
the next visit to the drawing function. Replacing the reply encoding
would leave very little time to recover.

The native drawing call averaged 12.323 ms. Inside that call the service
recorded 8.735 ms in total. Reconstructing sections took 2.905 ms,
preparing uploads and commands took 0.194 ms and GPU execution took
3.517 ms. The driver reported another 1.199 ms on average from command
completion until software observed it. Elapsed service time also covers
other work. The unmatched part of the native interval includes crossing
the service boundary and waiting for the browser to process the answer.

The native show call averaged 13.059 ms. Kernel selection followed
handoff by 0.188 ms on average. The assigned display time followed
selection by another 10.065 ms. In kernel/surface.c the shown time
comes from the display frame number and period. It is not a stopwatch
around the compositor or a measurement of emitted light.

## What to change first

Every recorded callback that entered while waiting skipped constructing
a new picture. There were 157 such entries.
Several callbacks can occur during the same pending request. Counting
those entries does not tell us how many additional pictures could
have reached the screen. Preparing the next geometry
during some of those callbacks could reduce the delay after presentation.
The experiment must check the first visible response to an edit. A
queue can raise throughput while showing older input.

The compiler has a different opportunity. No complete vertex array
was omitted in any of the 148 requests. The page sent 127,643,616
mesh bytes. Move a rigid figure one pixel to the right. Every x coordinate
in that figure changes, although its outline in local coordinates
is identical. A test of the final array will report a change.
Testing which local shapes remain identical and what it costs to
move an existing image is more informative than expanding this byte
comparison. Section positions change when floor effects appear, so a
section number alone does not identify a particular instrument.

We kept the diagnostic changes at a reproducible commit and removed
them from the active tree. A plain window on generation 17 yielded
135 presentations in 6.165117 seconds, or 21.90 FPS. The generation
18 window gave 135 in 6.139781 seconds, or 21.99 FPS. The 148 traced
requests span a longer interval, beginning before the first poll.
These short runs do not establish that instrumentation is free.

The two streams missed 4,371 and 3,370 stereo audio frames respectively.
A stereo frame contains simultaneous left and right samples. The counts
do not say how many individual interruptions occurred. Each run still
had gaps. Power readings overlapped and no energy saving was established.
Even the window without playback had intentional idle movement.

## Check the conclusion

The repository is `/home/manuel/code/wesen/2026-12-24--f12-os`.
The analysis and reader entry are in bdb5132. For the diagnostic
implementation read 6d38014 under `book/kern/devloop/`. Start at
`js/services/desk/ui/noise.js` and `tuner.js`, follow the submitted
slot in `user/browser/dial.h`, then read `paintRoom` in
`js/services/draw/service.js` and `surface_show` in
`kernel/surface.c`.

```sh
ticket=$(echo ttmp/2026/12/28/F12-GRAPHICS-ARCH--*)
run=notes/hw-runs/2026-12-28-arch
SHORT=1 tools/careful.sh python3 \
  "$ticket/scripts/03-summary.py" \
  "$run-control.txt" "$run-trace.txt"
```

Look for the largest restart gap. Expect native ID 526. Check the
parsed time in its row and the next callback's entry time. Their
difference rules out slow JSON parsing for that delay. Distinguishing
a missed animation opportunity from a long task elsewhere requires
another observation inside the browser scheduler.
