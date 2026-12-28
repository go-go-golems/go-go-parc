---
title: "F12-OS - Why the main processor stayed awake while the GPU drew Room"
aliases: ["F12-ROOM-SUBPATH"]
tags: [project, graphics, glimmung, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why the main processor stayed awake while the GPU drew Room

The GPU spent about four milliseconds drawing each picture. Why was the first logical processor awake more than 92 percent of the time?

We found an explicit instruction from the drawing service to the kernel. After submitting work, spend up to two milliseconds checking whether it has finished. We changed one argument, repeated the experiment and saw the awake fraction fall to about 86 percent during music playback. Visible updates rose from roughly 45 to 49 per second. The awake counter alone cannot tell us which tasks used the remaining 86 percent.

Two changes led to this experiment. We first reduced geometry traffic. We then held that change constant and varied the initial wait. A generation identifies one boot of Glimmung. A mesh build produces the triangle data for a single drawing. We count a visible update each time the surface reports a new picture. This measures presentation progress, without measuring the physical panel response.

## What the screen measures

Glimmung is the operating system we run on a Framework Laptop 12. Noise is a music application in its local browser. Each animated instrument in Room responds to the piece being played. In this experiment we enabled GPU test and played Sleep. Here Sleep is a musical selection. The laptop stayed on.

The Processors page gets its measurements from two readings of hardware counters. A logical processor is one execution context the operating system can schedule independently. While it is awake it occupies the processor state called C0. For logical processor zero, the calculation in the processors service is equivalent to

```text
awake share = (awake at end − awake at start) / (ticks at end − ticks at start)
```

The state called “works” in the user interface includes the kernel and programs that run on that processor. A browser task, a call to the kernel and a loop waiting for hardware can all increase the numerator. The label describes who may run there. An attribution of elapsed execution time to individual programs requires a different measurement.

## First find the work that reaches the GPU

The browser samples a pose and describes curves. Compiler Toolkit (CTK) produces the WebAssembly program that expands the painted curves into triangles. Each vertex has a position and a color. Three indices name the vertices of a triangle. A group of triangles drawn with the same placement is a section. The browser sends these groups in the order in which they should appear.

In [[PROJECT REPORT - F12-OS - Why smaller meshes still took three milliseconds to decode]] we had already made the three arrays independently reusable. A complete position array could stay in graphics memory if every point moved by exactly the same displacement. No entire section met that condition in the earlier live sample. We wanted to see whether smaller parts did.

A contour starts with a move and contains connected points. One path can contain several contours. The compiler visits each one in the paint loop, before the vertices of many contours are combined into a section. Generation 39, a research build of the system, recorded the starting and ending vertex numbers there.

For every completed build the probe compared each contour with the one at the same ordinal position in the preceding build’s corresponding section. It compared the ordered vertices after rounding to eighths of a pixel. It also checked whether a contour used any vertex from outside its span. The sample covered 280 builds including warm-up. It excluded 106 contours crossing a capacity boundary. Matching by ordinal can lose a match when an earlier contour disappears.

| Measurement | Observed or calculated count |
|---|---:|
| Nonempty contours within sections | 567,661 |
| Stationary matches | 13,530 |
| Translated matches | 93,369 |
| Position bytes represented by translated matches | 2,525,680 |
| Projected additional draws if all matches were isolated | 138,841 |

To estimate extra draws we counted one draw per match plus one per remaining contiguous group of unmatched contours, then subtracted the original section count. A single isolated match in the middle can turn one draw into three. This explains why the projected increase exceeds the number of matches.

Dividing 2,525,680 by 93,369 gives about **27 bytes per translated contour**. The existing vertex program takes two placement rows, each with four 32-bit numbers. Just the placement costs 32 bytes per independently translated contour. A new section would also need a 24-byte packet header. The latter crosses the browser boundary, while the placement is written into GPU memory. The costs apply to different transfers.

We rejected the proposal to give every matching contour its own draw. Selectively retaining unusually large contours remains an open possibility. This experiment measured potential matches. It did not submit the projected 138,841 extra draws.

## Keep the first positions in place

The same trace found 3,966,336 bytes of identical positions at the beginnings of sections. We can preserve them without another draw. If two triangles have distinct vertices and only the second triangle changes, the first three positions stay in place. Each pair of signed coordinates occupies four bytes.

```text
byte offset       0    4    8   12   16   20   24
old positions     A    B    C    D    E    F
new positions     A    B    C    G    H    I
write starts                      ↑
```

The encoder already sent the number of unchanged leading colors in a 32-bit word. At most 65,535 vertices can occur in one section because the section has at most that many index references and every emitted vertex has a reference. Either count fits in 16 bits. The high half now holds the count of unchanged starting positions and the low half still holds the color count.

One subtle case determines whether a match is usable. Suppose A has x coordinate 10 in graphics memory and the last placement added one pixel. The compiler remembers 11 for the displayed point. If the next drawing keeps that point at 11 while deforming the rest, the comparison of logical coordinates succeeds. Reusing the stored 10 after resetting the placement to zero would move A one pixel left. The producer tracks whether its reference may still be displaced. The service independently checks the displacement before accepting a partial prefix.

Across 275 fixed examples the packet total fell from 10,704,460 to 10,424,992 bytes, a reduction of 2.61 percent. The comparison checked 876,185 vertices against the original encoder. The test on the laptop wrote only the final twelve bytes in the example above. The moved triangle changed 220 pixels, and every pixel matched a full upload. A separate worker test matched 270 packets and checked abandoned previews and reopening.

## What happens when the service submits a draw?

The prefix change was present on both sides of the next comparison. The drawing service previously called the batch interface with a waiting budget expressed in microseconds. The batch also has a separate timeout expressed in milliseconds. Setting the initial budget to zero preserves the timeout.

```text
paintRoom → batch.run → graphics_run → start engine if available
                                        │
                if this request started and budget is positive
                                        ↓
                   test completion, pause and repeat until budget expires

service asks for result → g_done → WAIT when incomplete
                                    ↓
                  kernel checks progress in graphics_due
                                    ↓
                        report completion to service
```

In kernel/graphics.c the function `settles()` calls `pause()` between checks. On this processor the PAUSE instruction leaves the caller running. A request queued behind someone else skips the initial spin. A short request can complete early. At 46 immediately started submissions per second, using all two milliseconds each would request 92 milliseconds of waiting per second, or about nine percent of one logical processor.

Generation 41 asks for zero initial spin on the Room path. The kernel can run other work or become idle while the service awaits the answer. The existing completion machinery still checks the engine periodically. This experiment leaves the kernel scheduler and interrupt delivery unchanged.

## The paired runs

Each generation ran two approximately six-second playback intervals. Each was preceded by an interval of animation without playback. The measurements use visible surface updates. Processor samples immediately surround the frame measurement and include a little extra time. The engine timestamps in the four playback summaries span 3.78 to 4.29 ms per request. Energy per update divides the change in the package energy counter by the visible count. For example, the first interval measured 18.023 W over 6.076 seconds of processor sampling for 278 updates, or about 394 mJ each. Dividing watts by FPS would use the slightly shorter display interval. The first two runs used generation 40 and the last two used generation 41. We used the same browser and encoder throughout.

| Sleep run | CPU 0 awake | Visible FPS | Mean interval | Package W | mJ per visible update |
|---|---:|---:|---:|---:|---:|
| 40 poll | 92.13% | 46.11 | 21.69 ms | 18.02 | 394 |
| 40 poll repeat | 92.22% | 43.57 | 22.95 ms | 15.08 | 349 |
| 41 defer | 85.38% | 48.99 | 20.41 ms | 18.40 | 379 |
| 41 defer repeat | 85.91% | 49.49 | 20.20 ms | 15.74 | 321 |

Every playback interval recorded zero missed audio frames. Average main-processor awake time fell by **6.53 percentage points**. Mean visible interval fell by about two milliseconds. This is consistent with removing a costly wait, although the live poses varied and we did not measure the precise time spent in the loop.

Two observations limit the conclusion. First, average package power rose slightly in both comparisons. More visible updates per joule can coexist with higher watts. Second, silent animation reached 49.55 and 53.65 FPS with polling, then 43.41 and 53.70 with deferred completion. The first deferred silent trial regressed. We selected deferred completion for the measured playback workload.

## What still occupies the processor?

The kernel participates in presentation. In kernel/console.c, filled brings GPU surfaces into a display picture and gathers changed regions. The exchange function requests a display flip. The release of a writable image is a separate event from the end of GPU drawing. The first deferred playback interval included 659 composition operations averaging 1.719 ms each. They can include changes to other surfaces. These are elapsed durations and can include waiting. Adding them to GPU time and browser thread time would count overlapping work more than once.

A useful next trace would assign an identifier to each submitted frame, record when its producer is running or blocked, and associate composition, display flips and release with that identifier. It should separately account for application execution, kernel entry, interrupts and idle time on each processor. Those results would tell us which work can profitably move to a compositor service and which waits remain on the critical path.

## Reproduce the result

The F12-OS ticket is `ttmp/2026/12/28/F12-ROOM-SUBPATH--measure-and-retain-rigid-geometry-inside-room-sections`. The probe is in af1f8c4. Commit 25141f5 adds prefix reuse. Commit dea40d9 removes the initial spin for Room.

- Start at `book/kern/devloop/host/noise/mesh.c` in `paint()` and `pack()`, then read `roomPacket()` and `paintRoom()` in `book/kern/devloop/js/services/draw/service.js`.
- Follow the submission through `js/drivers/graphics.js`, `kernel/names.c` and `kernel/graphics.c` under the same devloop directory. Compare the processor calculation in `js/services/processors/service.js` with the labels in its ui/page.js.
- Read the raw logs beginning with `notes/hw-runs/2026-12-28-room-subpath-`. The trace and pixels logs cover geometry. Append `spin.txt`, `spin2.txt`, `deferred.txt` or `deferred2.txt` for timing. The keep log records generation 41 and the matching running and stored kernel checksum dd165128.
- For a direct check, set ticket to the path above and run `python3 "$ticket/scripts/03-cpu.py" HOST open` from the repository root. Replace HOST with the laptop address. The open argument opens Room after boot. For a repeat omit open. The first C0 reading is for silent animation, the second for playback. Check the missed audio count and the visible counter before interpreting C0. The reading alone cannot identify which program kept the processor awake.
