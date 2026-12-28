---
title: "F12-OS - How a binary request brought Noise to 20 FPS"
aliases: ["Room transport and GPU motion"]
tags: [project, glimmung, graphics, performance]
type: project
status: experimental
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a binary request brought Noise to 20 FPS

We asked the Framework Laptop 12 to draw the same picture twice. The first request contained 1,059,469 bytes. The second contained 197. Both produced a complete picture. How much of that saving could we keep when the instruments started moving?

Noise is a synthesizer on Glimmung, an experimental operating system. In the Room view each instrument is a figure. Its head, body and joints change with the music. The page has to draw the room, animate the figures and keep sound flowing while someone edits the composition. Sleep is the name of the movement used for these tests. The GPU test button selects an experimental renderer that submits triangles to the graphics processing unit (GPU). Fluid is the usual listening mode.

> [!summary]
> In three-instrument Sleep playback, the installed renderer presented 125 pictures in 6.204 seconds. A fresh run of the previous build presented 75 in 6.331 seconds. Most of the gain came from removing a text conversion in the local browser. Moving the last coordinate calculation to the GPU gave no measurable advantage. With three instruments the sound service still counted 5,499 missing stereo frames, so Fluid remains selected.

## Follow one picture

The [[PROJECT REPORT - F12-OS - How Noise reached 10.54 FPS with indexed geometry|previous experiment with indexed geometry]] let the graphics processor read the page's triangle data directly. A vertex occupies twelve bytes. The first eight are two floating-point screen coordinates. Four more encode red, green, blue and opacity. An index is a two-byte number selecting a vertex. Each group of three indices selects a triangle. Nearby triangles can share vertices.

There are two distinct transfers. The page sends a description of the drawing to a service through the native browser. The service writes the arrays needed for this picture into memory the GPU can read. A smaller browser request can reduce both transfers, but the second also depends on what is still present in graphics memory.

```text
Noise page
  draw paths → form triangles → pack ordered sections
                                      ↓
Native browser                  read placement
                                select a free image
                                      ↓
Drawing service                 validate sections
                                restore or upload arrays
                                      ↓
Graphics processor              clear and draw into that image
                                      ↓
Desktop                         present the image
                                      ↓
Noise page                      receive the result
```

The native browser owns the surface, an area of the desktop with images that may take turns being displayed. A request may finish drawing without the desktop showing that image. The page counts a visible presentation when the reply says `seen`. It also records which geometry the service accepted. The two decisions serve different purposes. A later request can refer to accepted data even when the desktop skipped a picture.

The page allows one outstanding draw. The interval between starting a picture and getting a reply therefore constrains the next start. It includes work outside the graphics processor. It also excludes time spent waiting to start a new picture after a reply.

## Where the time went

We ran each playback window first without timing hooks, then with wrappers around the page's own functions. The hooks recorded times on the browser clock. We could now separate the time inside the synchronous call to `fetch` from the time between its return and resolution of the promise. The second interval includes other programs and scheduling delays. It does not measure GPU execution alone.

The table gives medians in milliseconds from the instrumented three-instrument runs. The generations identify consecutive kernel builds on the same laptop.

| Interval | 14 · text | 15 · binary | 17 · binary and fans |
|---|---:|---:|---:|
| First body pose to start of mesh packing | 8.7 | 8.4 | 7.8 |
| Pack and prepare encoder input | 24.3 | 0.2 | 0.2 |
| Base64 call through return from packing | 2.4 | absent | absent |
| Synchronous submission | 12.6 | 1.9 | 1.9 |
| Submission return to reply | 29.5 | 24.4 | 23.7 |
| Start of walls to reply | 84.7 | 41.4 | 42.35 |

Each interval has its own median. Adding a column would omit some work and combine values from different frames. The final row was timed directly.

The old page produced an array of bytes, converted the bytes into a string, then called `btoa`. Base64 represents three bytes with four text characters. Timing only the encoder would have found 2.4 ms. The earlier interval also included assembling the sections and constructing the string. Removing the text path reduced that interval by 24.1 ms. The binary build still assembles sections. The experiment does not assign a separate cost to every allocation.

### What the browser now accepts

Commit `7f61859` changed the producer, native browser and drawing service together. The page takes a byte view ending at the last occupied word of the mesh. It encodes a small placement description and joins the two in one request. This still copies bytes into the request.

```text
page to local browser     placement JSON | newline | mesh bytes
browser to service        [surface,slot] | zero    | mesh bytes
```

The separators have meaning only at the indicated boundary. A coordinate or paint word may itself contain a zero, a quote or a newline. The native test sends all three and checks the service arguments byte for byte.

The route is compiled into the local browser. The native code limits the placement line to 255 bytes and the mesh to three MiB in complete four-byte words. The service checks the caller, surface and previous frame serial. It budgets the reconstructed arrays, including data omitted from the request, and checks that each index selects an existing vertex. A short request cannot reserve an unbounded amount of memory.

## Why the 197-byte request works

The page divides the picture into sections in painting order. Each section has a vertex array and a list of indices. When the previous section's vertices match exactly, the page can send a flag in place of the entire array. It can also omit the equal prefix of the index list. The prefix length counts four-byte words, each holding two indices.

For the replay we held the camera and geometry constant and sent ten full descriptions, two groups of ten retained descriptions, then ten full descriptions again. All forty were presented.

| Group | Request bytes | Geometry written per request | Median reply |
|---|---:|---:|---:|
| Full | 1,059,469 | 1,059,272 | 33.15 ms |
| Retained | 197 | 0 | 16.60 ms |
| Retained | 197 | 0 | 16.60 ms |
| Full | 1,059,469 | 1,059,272 | 29.10 ms |

Subtracting 197 from 1,059,469 gives exactly the measured geometry write count. Here the surface stayed open and the arrays stayed in place. If the drawing service releases its graphics allocation to let the engine rest, it must restore them from its saved copy. A retained request can then require a full upload.

In a separate moving sample, 22 requests described 12,160,104 vertex bytes and 7,504,736 index bytes. They omitted 767,972 index bytes and **zero vertex bytes**. One changed point defeats the whole-array comparison. This result says nothing about how many individual points remained identical.

## Testing a different coordinate system

When a whole figure moves to the right, every screen x coordinate changes. The same points measured from the figure's origin would keep their values. Generation 16 tested this idea on a complete instrument with Clunk, Glass, Drum and Dust, connected by Shakes and Speaks. Its ground shadow remained separate because it does not follow the body's swing.

The browser supplied local points and six numbers for the final transform. The first four coefficients combine the two input coordinates to apply rotation and scale. The last two, tx and ty, translate the result. For each point the GPU computed

```text
u = a x + c y + tx
v = b x + d y + ty
screen x = floor(8 u + 0.5) / 8
screen y = floor(8 v + 0.5) / 8
```

Rounding to eighths of a pixel reproduces the intended coordinate grid. A point at x = 2 translated by 0.34 lands at 2.375 after rounding. Rounding earlier can give a different answer when a later scale or rotation changes a fractional coordinate.

The existing driver can run a compute program before drawing. In `db34d56`, each invocation read one local point and wrote two screen coordinates into a separate array. Keeping input and output separate prevents a second movement from transforming the first movement's result. The service initialized the paint words and issued the indexed draws after the compute passes in the same batch.

This design makes a rigid move inexpensive to describe. In the test an unchanged rectangle with a new transform took 52 bytes, comprising a 16-byte frame header, a 12-byte section header and six four-byte numbers. The real figure changed internally. Each replacement needed local input and initialized output, and the GPU still wrote the two coordinates. We retained the experiment in history and removed the extra allocation, protocol and dispatch from the installed system.

## A smaller change to Dust

Dust draws 520 dots. The general polygon routine splits a path at edge events and fills spans according to winding. That work handles outlines that cross themselves. The sampled perimeter of a complete circle is convex. From its first point we can connect successive pairs without a search for intersections.

```text
perimeter     0 1 2 3 4
triangles     (0,1,2) (0,2,3) (0,3,4)
```

This is a triangle fan. For n points it needs n − 2 triangles. The host fixture contains 3,944 perimeter points distributed across the dots. Subtract twice the number of dots and multiply by three. The result is 8,712 references. Their arrays occupy 3,944 × 12 + 8,712 × 2 = 64,752 bytes, down from 140,772 for the general fill. The host test checked each reference's rounded position and paint at two sound levels.

The median time inside Dust fell from 1.8 to 0.6 ms in the three-instrument traces. That leaves little time for a special particle shader to recover at this drawing site. We kept the fan and stopped there. The rest of the drawing, including changing outlines, still uses the page's geometry code.

## What a listener gets

These are the plain windows. The time comes from the machine clock. The audio counter measures missing stereo sample frames in one continuous stream. Each stereo frame represents a simultaneous left and right sample. The counter does not tell us whether the gaps occurred together or separately.

| Instruments | Generation | Seconds | Presented | FPS | Missed audio frames |
|---|---|---:|---:|---:|---:|
| Three | 14 · text | 6.331 | 75 | 11.85 | 113,414 |
| Three | 15 · binary | 6.124 | 125 | 20.41 | 10,957 |
| Three | 16 · compute | 6.259 | 125 | 19.97 | 11,018 |
| Three | 17 · fans | 6.204 | 125 | 20.15 | 5,499 |
| One | 15 · binary | 6.128 | 175 | 28.56 | 0 |
| One | 16 · compute | 6.342 | 177 | 27.91 | 0 |
| One | 17 · fans | 6.147 | 188 | 30.59 | 0 |

The refreshed generation 14 control differs from the earlier 10.54 FPS run. Using the refreshed control gives a gain of about 70 percent for three instruments. These short runs do not establish a ranking among the three builds near 20 FPS. The instrumented generation 15 single-figure run stopped advancing partway through. Its cause remains unknown. We excluded that window from timing conclusions.

Browser CPU time across threads present at both endpoints went from 6.135 seconds for 75 presentations to 5.291 seconds for 125. That works out to about 82 and 42 milliseconds of browser CPU time per presentation. Those totals include other browser work such as audio. Threads may run simultaneously. The power samples overlap, and these measurements do not establish an energy saving.

The GPU windows used 875 × 983 backing pixels. Fluid changed the backing dimensions outside the windows. In a separate comparison we held the page clock fixed, turned Fluid off and compared full Canvas with GPU output. The first Canvas capture was blank. After allowing the view to settle, both captures showed the joints, dots, ground shadow and controls. Fine edge coverage differs. These images do not establish pixel equality.

## Reproduce the distinction

The source tree is `/home/manuel/code/wesen/2026-12-24--f12-os`. Use `0c8075c` for the installed code. Under `book/kern/devloop/`, start with `js/services/desk/ui/room-mesh.js` and `tuner.js`, then follow the request through `user/browser/glimmung.cc`, `user/browser/dial.h` and `js/services/draw/service.js`. Ticket F12-NOISE-GPU contains the guide, diary, captures and host checks. Script 06 reads the retired program from its commit and tests the arithmetic on the host. The end-to-end pictures exercise the actual device. We did not read guard words back from graphics memory.

From the repository root, use the saved records without starting another playback session.

```sh
gpu=$(echo ttmp/2026/12/28/F12-NOISE-GPU--*)
ir=$(echo ttmp/2026/12/27/F12-NOISE-IR--*)
run=notes/hw-runs/2026-12-28
python3 "$gpu/scripts/05-results.py" "$run"-profile*.txt \
  "$run"-single*.txt "$run"-group16.txt
python3 "$ir/scripts/14-times.py" "$run-profile17.txt"
```

For the moving sample, add the two logical byte counts and subtract the omitted prefix bytes. Expect 18,896,868 bytes, exactly the service's upload count. Now compare that with the zeroes in the two retained groups. The next useful measurement is how many points change in each moving section. It would tell us whether finer reuse could remove much of that remaining transfer.
