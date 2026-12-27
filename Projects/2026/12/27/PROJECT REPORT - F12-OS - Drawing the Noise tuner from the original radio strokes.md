---
title: "F12-OS - Drawing the Noise tuner from the original radio strokes"
aliases: [Noise Tuner on Glimmung, F12 ordered paths and radio scale]
tags: [project, glimmung, graphics, performance, browser, operating-systems]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Drawing the Noise tuner from the original radio strokes

In the first experiment, drawing a small radio in JavaScript took 103.3 milliseconds. The browser's built-in Canvas implementation finished the same assignment in 1.6 milliseconds. Both results include converting the output to the pixel format we needed. Even before considering presentation, the new implementation was much too slow.

One part of that implementation turned out to be useful. We could ask the original drawing program for the coordinates of the lines that it was about to paint. That gave us a way to move the work of drawing the radio scale to the Framework Laptop 12's graphics processor while retaining the movement of the original pen.

Open **Paper → Noise → Tuner** and select a sound. Press Play to repeat it. Stop ends the sound. Room restores the normal view, where the creatures can be rearranged and edited. These two views use the same synthesizer and the same selected movement.

![[f12-noise-tuner.png]]

*Lock playing in generation 13, captured from the F12 display. The browser draws the case, speaker grille, text and controls. A separate surface supplies the light rectangle containing the eleven marks and the red hand.*

## 1. Decide which work the measurement should isolate

The sound editor has two independent reasons to run. It has to deliver samples to an audio stream and it has to show the effect of those samples on a drawing. The two tasks compete for processor time. When playback falters, reducing the visual workload is worth investigating even if an individual drawing appears small. The earlier measurements in [[PROJECT REPORT - F12-OS - When drawing the sound room interrupts audio]] describe how to distinguish a late audio delivery from a late picture.

There are two experiments in this chapter.

- Hold the picture and pose fixed. Compare two methods of computing the complete radio image. This tells us whether the experimental renderer is competitive.
- Hold the movement fixed. Change which parts of the application are visible and measure the browser, the drawing service and the sound stream. This tells us how expensive a listening view is relative to the editor.

Only the first experiment can compare implementations of the same artwork. Only the second includes presentation on the laptop. Keeping these questions separate prevents a tempting mistake when interpreting the final table.

## 2. Record the operations that determine the drawing

A *path* describes a line or a boundary using ordered points. A *stroke* gives a line a width and a color. A *fill* colors the interior of a boundary. The order of operations matters. If the red hand crosses a dark mark, painting the hand last leaves the hand visible at the intersection.

The Noise drawings in `book/kern/devloop/js/services/desk/ui/figures.js` share a pen. It transforms points and adds small displacements to them. Ordinarily it sends operations such as `moveTo`, `lineTo` and `stroke` to a Canvas context. A second recipient in `js/www/paths.js` implements just the subset of the pen's drawing operations used by the experiment. It retains each operation as a record. The ordered sequence of records is a *display list*.

Here is a shortened representation before displacement. The actual recorder takes its coordinates after the pen has applied the displacement.

```text
path [(193,39), (193,49)]     stroke width 1.2, dark
path [(198.5,39), (198.5,45)] stroke width 1.2, dark
...
path [p0, p1, p2, p3]         stroke width 2.6, red
```

For the complete radio, the experimental compiler divides the output into rectangular tiles. It assigns a segment to every tile its expanded bounding rectangle touches. The expansion accounts for half the width of the line. A segment center outside the tile can still put ink inside it. Filled contours require the edges needed to decide whether a point lies inside. The implementation retains a contour for that test.

Each tile owns a distinct set of output pixels. Two tiles could execute independently, provided each follows the original order of paint operations. Several segments that belong to the same stroke form one group. At a joint, a sample covered by either segment contributes once to that group's coverage. Treating both segments as separate partially transparent paints would apply the color twice.

The JavaScript experiment runs the tiles serially. Dividing the work exposes independence. It also adds the cost of finding tile membership and iterating through the groups. We measured that implementation before choosing how to present the artwork.

## 3. Check the picture before comparing times

A pixel near the boundary of a stroke is only partly covered. The test renderer estimates the fraction by checking a regular grid inside each pixel. A four-by-four grid can represent seventeen coverage values from zero through sixteen sixteenths.

![[f12-noise-path-comparison.png]]

*The first two rows compare Canvas, the software renderer and absolute channel differences in headless Chromium. The lower crops follow the moving hand. A dark pixel in the difference image means the two channel values are close. This is a development-machine comparison of the complete radio.*

For the silent pose, increasing the grid from two samples per axis to four reduced the sum of absolute opacity differences from 16,958 to 10,561. Yet the count of pixels with any opacity difference rose from 540 to 543. To see why this can happen, imagine one edge pixel with a difference of 20 replaced by two pixels with differences of 2 each. A count records a regression from one to two. Total error records an improvement from 20 to 4. Inspecting both measurements helps distinguish an outline that has disappeared from minor differences in smoothing.

The F12 ran a separate timed test in generation 11. Both implementations produced a 360 by 160 image in XRGB, a four-byte pixel format with an unused component and red, green and blue components. Canvas had to read the pixels back. The software path had to prepare its tiles, calculate coverage and convert the result. A warm-up preceded nine paired poses, and the order of evaluation alternated.

| Subject | Canvas median | Software median | Software coverage median |
|---|---:|---:|---:|
| Red hand alone | 0.6 ms | 1.3 ms | 0.2 ms |
| Complete radio | 1.6 ms | 103.3 ms | 101.1 ms |

At 60 pictures per second there are 16.67 ms between pictures. The fastest full software coverage pass took 67.8 ms. Moving that calculation to a worker could let the browser handle an input event sooner, but a single worker doing the same amount of work at the same speed would still finish too late. The result also explains why optimizing conversion alone would have had little effect. We kept Canvas in the editor.

## 4. Compile the scale into a fixed drawing operation

The scale has structure we can use. Before displacement the eleven marks begin at horizontal coordinates `193 + 5.5 × i` for indices zero through ten. Each starts at height 39. The long marks end at height 49. The others end at 45. The same pair of displacements applies to each of these two-point paths.

So the first mark determines all the other marks. Preserve the coordinates of its two endpoints. Translate by 5.5 units for each step to the right. On indices that are not multiples of five, subtract four from the second endpoint's height. The hand has four displaced points of its own. The complete input consists of six points, or twelve numbers.

The pen still evaluates the original function. Its energy input selects whether the hand moves across the scale. For energy above the original threshold of 0.02, its horizontal position before displacement is

$$
x(t) = 193 + 55\left(0.5 + 0.5\sin(11t + 3\sin(7t))\right).
$$

The inner sine changes the rate of progress of the outer sine. This is why a line driven by a fixed sound can speed up, reverse and then slow down. The sound level selects the active motion. Reading the hand position as an instantaneous amplitude measurement would be incorrect.

The test in `F12-PATHS/scripts/04-scale.mjs` samples the pen on both sides of its next seven-step-per-second displacement change, with silent and active input. All eighteen poses reproduced the four hand points and all eleven marks within the rounding tolerance of the coordinate calculation. This checks the geometry before the browser serializes it.

The drawing service uses a fixed GLSL program. For a pixel center $p$ and a segment from $a$ to $b$, the nearest point lies at a fraction $t$ along the segment. Project onto the line and limit the result to its endpoints.

```text
v = b - a
t = clamp(dot(p - a, v) / dot(v, v), 0, 1)
distance = length(p - a - t * v)
```

For a collapsed segment use the distance to the endpoint. The shader guards the denominator. Taking the minimum distance over the hand's three segments gives round ends and a single coverage estimate at a joint. The stroke radius is 1.3 design units. A narrow transition around that radius softens the edge over approximately one output pixel. The shader draws the marks first and mixes in red last. Its source in `js/services/draw/service.js` also limits the tick search to the closest horizontal index and its neighbors.

This program accepts the geometry of the original scale. It cannot draw arbitrary creatures. The shader checker reported 174 instructions and zero loops. The instruction count describes the compiler result. It supplies no elapsed GPU time.

## 5. Transfer the picture without repainting the room

A *surface* is an object with a size and a set of pictures. The local browser owns one for the tuning scale. It grants the drawing service access to produce pictures there. The display can place the selected picture inside a rectangle independently of the surrounding desktop. The first example of this mechanism was [[PROJECT REPORT - F12-OS - How Paper Clock draws between browser paints]].

```text
Noise iframe     top-level document        local browser        drawing service
    │                     │                      │                     │
    ├─ measure scale ─────┘                      │                     │
    ├─ rectangle, viewport, six points ─────────►│                     │
    │                                            ├─ draw.tuner ───────►│
    │                                            │◄──── draw complete ─┤
    │                                            ├─ surface.show ─────► kernel
    │                                            │◄──── free slot ─────┘
    │◄────────────── surface number, seen ───────┤
    └─ announce placement ► desktop window list
```

Two details determine whether this works when a person switches applications.

First, the editor is in a browser frame that Paper can scale. The frame's apparent width divided by its layout width gives the scale factor. The view transforms both corners into the parent's coordinates. The browser then converts to output pixels, rounding the left and right edges independently. Rounding the width separately can put the last column one pixel away from the compositor's rectangle.

Second, the browser must know which picture is safe to write. It opens two slots. After a drawing finishes, the kernel's reply to `surface.show` identifies the free slot. The browser uses that slot on the next request. The separate `seen` flag tells us whether the surface was visible to the compositor. A picture submitted before the first placement can become visible later. An unseen picture can therefore still be the selected picture.

The local endpoint `/browser/tuner` accepts a rectangle and geometry. The drawing service checks the browser identity, the twelve values and their bounds. Its shader text belongs to the service. The page never supplies a GPU address or program. Clock and Tuner have separate instances of the same native `Dial` implementation, so a reply for a retiring clock cannot complete a Tuner request.

On the laptop the active Tuner surface was 1027. Switching to Clock removed the Tuner placement. Clock recorded 46 completed submissions and 45 seen. Returning to Noise created surface 1539. This exercises retirement and recreation at an actual application boundary.

## 6. Read the processor and stream counters together

The trial used generation 13 on the laptop, with helper dispatch disabled. The selected movement was Lock. The same saved composition played once in each view. The script opened a view, let the initial motion settle, read the starting counters, started playback and waited two seconds before reading them again. The readings are sequential, so the measured intervals differ slightly.

| Counter over interval | Room | Tuner |
|---|---:|---:|
| Elapsed time | 2.059047 s | 2.025999 s |
| Browser thread time | 1,599.077 ms | 155.948 ms |
| Drawing service thread time | 0.123 ms | 65.305 ms |
| Browser passes with changed rectangles | 120 | 0 |
| Browser passes without changed rectangles | 1 | 125 |
| Tuner submissions reported seen | — | 107 |
| Advance of the stream position | 98,876 frames | 97,248 frames |
| Increase in missed frames | 0 | 0 |

To express the charged time as a fraction of one logical processor, add the times for both services and divide by elapsed time in the same units.

```text
Room     (1599.077 +  0.123) / 2059.047  =  77.7%
Tuner    ( 155.948 + 65.305) / 2025.999  =  10.9%
```

The browser still ran 125 passes that returned no changed desktop rectangles. It handled input, evaluated the pen and sent requests. The drawing service used more processor time in the listening view because it now submitted the scale. Neither total includes all kernel work, other services or the time spent inside the GPU.

At 48,000 audio frames per second, 97,248 frames represent 2.026 seconds. This agrees closely with the measured Tuner interval. The stream already had 2,370 missed frames before the trial. The relevant number is the change during the interval. Both observations added zero. This result says little about cold startup, long playback or tail latency under other workloads. It also gives us no basis for claiming the full room now runs at 11% of one processor.

## 7. Where Vulkan enters the experiment

The installed path uses the existing GLSL compiler and Glimmung drawing service to run a fixed program on the Intel GPU. There is a separate question for a prospective Vulkan implementation. Can the same input travel through a compute dispatch with its representation intact?

The host test takes nine positions of the hand. Four points per position give eight coordinates. Each coordinate is rounded to a 32-bit floating point value, then viewed as an unsigned 32-bit word without changing its bits. For example, the first horizontal coordinate in the first pose is approximately 219.23288. The word is `435b3b9e` in hexadecimal. The same coordinate rises to 233.30261 in pose five and falls to 230.92787 in pose eight.

The host client bound two storage buffers and dispatched a SPIR-V identity program in the simulator on the build machine. All 72 words matched, and the source was unchanged. A uniformly zero input would not have exposed many indexing errors. These positions exercise changes across both coordinate and pose boundaries.

The simulator result establishes an input test for another backend. It performs no stroke coverage calculation. To establish rendering equivalence, a later experiment would need to compute coverage, compare images at the same poses and hand the result to a surface with the same ownership rules. Hardware submission and performance would still need a device test. The F12-VULKAN ticket remains open.

## 8. Reproduce the observations

The F12-OS repository contains the following material. Run the JavaScript geometry check from its root. Run the hardware script from `book/kern/devloop` with Noise open in Tuner, Lock selected and the bench connected. The script plays the current sound and changes the visible view.

- **Geometry and coverage.** Under `ttmp/2026/12/27/F12-PATHS--ordered-paths-from-the-noise-pen-to-independent-tiles/`, read `reference/02-radio-comparison-and-browser-surface-integration.md` and run `node` on `scripts/04-scale.mjs`. The paired timing results are in `notes/hw-runs/2026-12-27-cycle53-gen11-paths.txt`.
- **Presentation.** Follow `js/services/desk/ui/tuner.js` through `user/browser/glimmung.cc` and `user/browser/dial.h` to `js/services/draw/service.js` and `kernel/surface.c`. See `js/services/desk/ui/programs.js` for placement.
- **Hardware.** Run the ticket's `scripts/05-tuner.py` with Python 3. Compare the stream identity, movement, helper policy and interval against `notes/hw-runs/2026-12-27-cycle53-gen13-tuner.txt` at commit `8dbb57a`. The installation also exposed the storage allocation problem described in [[PROJECT REPORT - F12-OS - Why seven browser builds stayed in memory]].
- **Vulkan.** Under the 26 December F12-VULKAN ticket, `scripts/18-needle.sh` and `sources/13-host-needle.txt` reproduce the host experiment from commit `ba6c7b7`. The two buffers and the simulator are described in `reference/04-the-noise-needle-through-the-host-vulkan-client.md`.

The next useful comparison holds a complete creature fixed. Select one that has overlapping strokes, retain its original pen records and compare both coverage and total presentation cost with Canvas. The radio results already identify two requirements for that experiment. The implementation must preserve the original order of overlapping paints, and its cost must include the work of producing pixels.
