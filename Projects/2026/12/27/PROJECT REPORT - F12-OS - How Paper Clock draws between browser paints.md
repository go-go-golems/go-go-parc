---
title: "F12-OS - How Paper Clock draws between browser paints"
aliases: [F12 browser surface report, How Paper Clock draws between browser paints]
tags: [project, glimmung, browser, graphics, performance, memory]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How Paper Clock draws between browser paints

During a little over two seconds on the Framework Laptop 12, a clock presented 121 pictures. The browser reported zero changed pictures. Both counters worked.

To understand how, begin with the question of which pixels have to change. The clock on the left has a red second hand. The date on the right changes once a day. The digital time changes once a minute. Two buttons respond to input. Each of these objects has a position in the document. Only the left square needs a new picture throughout the interval.

![[f12-clock-day.png]]

*Figure 1. A capture of the F12 display in generation 11. The hands, minute marks and colored background of the dial are drawn together. The calendar, digital time, controls and app selector are HTML.*

The distinction between the geometry of a region and its contents gives us a way to update them independently. This report follows one picture from a JavaScript callback through the local browser, a drawing service, the graphics processor and the kernel. It then uses two measurements to establish what work remained. The last section applies the same accounting method to a discrepancy in the memory display.

The experiment is F12-BROWSER-SURFACE. The implementation is in commits `bf842d6` and `c430abf` of F12-OS. The test records and screen captures are in `63431d2`. Paths below start in `book/kern/devloop` unless a repository directory is given. [[PROJECT REPORT - F12-OS - How Glimmung runs two browsers]] introduces the two Chromium embeddings.

## 1. Separate placement from presentation

A browser computes the position of a rectangular element when it lays out a document. A later operation paints the contents of that element. When a program draws into a canvas, the browser must have the current contents available when it produces its picture of the document. Work that was deferred during drawing can become visible in the time measured for that later step. The Noise investigation, [[PROJECT REPORT - F12-OS - The cost of drawing a moving outline]], showed this effect in Glimmung.

Glimmung already has a way to display a program's pictures at a position selected by another program. A *surface* contains a set of equally sized pictures. The program that owns the surface can select a picture for display. The desktop can place the surface at a specified rectangle and say which part of it is visible. A *compositor* combines the visible regions into the picture for the screen.

For Clock we kept the existing interface for placement. The new part is a surface owned by the local browser with permission for one service to draw into it. Two sequences of events now converge in the compositor.

```text
Paper document                         Native browser
  HTML date and buttons ── paint ─────▶ desktop picture ───┐
  dial element ─── bounds and clip ───▶ layer placement ───┤
                                                         ├─▶ composite
  local time and palette ─────────────▶ request to draw    │
                                          │               │
                                         GPU              │
                                          ↓               │
                                     selected picture ────┘
```

Placement can remain constant while the selected picture changes. The diagram also explains a limitation. The page still initiates each drawing. A long-running script on the main thread can delay the next clock update. A separate surface provides independent presentation without providing independent timekeeping.

The simplest implementation would leave the date and time in HTML. The compact clock in a workspace does precisely that job. For the moving dial we wanted to measure the cost of presenting a picture already produced by the graphics hardware. Copying it into a canvas would introduce a second transfer and involve the document in every change. The existing mechanism for program windows already met our placement requirements.

## 2. Follow the first request

The full-screen app creates a permanent element for the dial. The element supplies dimensions and a position. The `paperClock` function in `js/services/desk/ui/paper-clock.js` uses a browser animation callback to read the rectangle and the current local time. It sends a small record to `POST /browser/dial`. This request is handled inside the local embedding program in `user/browser/glimmung.cc`, in `win_request`. It makes no network round trip.

The supported case is one visible square in the trusted local Paper app. The page supplies its viewport width, four rectangle edges, a time within a twelve-hour cycle and a choice of palette. It sends no drawing program. An external site in Glimmung's separate `page` program has no such endpoint.

There are two reasons to carry the edges of the square. First, Paper scales its design to the available space. The measured width in one run was about 1,265.33 CSS pixels. Second, an integral pixel boundary can fall between two document coordinates. Round the left and right edges in the target coordinate system, then subtract.

```text
scale = browser picture width / viewport width
width = round(right × scale) − round(left × scale)
```

For example, take two already scaled edges at 10.4 and 20.6. The integer edges are 10 and 21. The width of the covered interval is 11. Rounding 20.6 − 10.4 would produce 10. An allocation and a compositor using different rules can disagree by a column. The native `Dial::Frame` in `user/browser/dial.h` follows the rule used by `Programs::Take`.

The browser opens two opaque color pictures. The format is XRGB, with a byte for each color component and a fourth byte unused for transparency. It obtains the surface number from the kernel. Only then can it grant the drawing service access.

## 3. Who may change the picture?

The owner of a surface normally controls its contents. In this experiment a different program has the graphics engine and issues commands to it. We need to give that program access while preserving the distinction between this particular operation and its general drawing interface.

The browser calls `surface.lend(id, "draw")`. The kernel resolves the service instance. The grant belongs to a process and is revoked when that process goes away. Merely taking the same name in the future must not inherit the previous instance's authority. Follow the name lookup in `kernel/names.c` and the lifetime of the surface in `kernel/surface.c`.

The second check occurs inside `js/services/draw/service.js`. The service can normally render an arbitrary sketch or read another surface as a texture. If a caller could use those operations with the clock's surface number, the kernel would see the permitted drawing service in each case. It would have no indication that the operation had changed.

The service therefore checks the caller of `dial` and associates the restricted mapping with the fixed operation. A general drawing request cannot use that mapping as a target or as a texture. The critical detail is **when the check runs**. The graphics driver caches mappings. After the first frame a lookup usually finds a mapping that is already present. Checking only during creation would leave all subsequent uses unchecked.

The ticket's `scripts/01-grants.cjs` exercises exactly this sequence. It first draws through the allowed operation, then tries the same surface as an ordinary destination and as an input texture. The host surface test separately checks revocation. These tests isolate the permission checks from the visual result. A correct-looking clock cannot establish that another client was excluded.

## 4. How a shader draws a moving hand

A fragment shader is a program evaluated at positions in the destination picture. For the dial, the output color depends on the position, the picture dimensions, a time and a palette. The service supplies one fixed GLSL program to the existing shader painter. Its compiler check returned 242 instructions and zero loops. Instruction count describes the compiled program. It gives no direct measure of elapsed time on the GPU.

To specify the hand's direction, let `t` be seconds since the last twelve o'clock. For the second hand the fraction of a turn is `t / 60`. For the minute hand it is `t / 3600`. For the hour hand it is `t / 43200`. Taking the sine and cosine of the angle in radians gives a unit vector `v`. A direction of zero turns points up in the shader's coordinate system.

For a sample position `p` measured from the center, the following expression computes the distance to the finite line segment of a hand.

```glsl
float line(vec2 p, vec2 v, float lo, float hi) {
  return length(p - v * clamp(dot(p, v), lo, hi));
}
```

The dot product projects the sample along the direction of the hand. Clamping restricts that position to the endpoints. Multiplication by `v` gives the closest point on the segment. The remaining distance is measured perpendicular to the hand along its length and radially at each end. Choosing all points within a fixed radius produces a stroke with round ends.

The other marks can also be drawn without loops. Compute the sample's angular position in turns, multiply by 60, round to the nearest integer and divide by 60. This selects the nearest minute mark. Repeat with 12 for the hour marks. The shader evaluates a distance to each selected mark. A transition over roughly one pixel at the boundary mixes the two adjacent colors to soften the edge.

![[f12-clock-night.png]]

*Figure 2. The Night control changes the palette of the HTML and the shader. Both captures used surface 771. Changing the palette required no new allocation.*

This is a particularly simple case for parallel execution. The value for one sample can be computed from its coordinates and the shared inputs without consulting its neighbors. A drawing made of overlapping translucent strokes has an additional requirement. Each sample must receive its contributing strokes in paint order. The F12-PATHS experiment studies that case separately.

## 5. A selected picture can be invisible

The two pictures have different roles during a frame. The kernel may still need the selected picture, called the *front*, while the graphics service writes into the other one. To keep the actions in order the browser permits only one outstanding drawing. It receives replies through its event loop.

```text
open two pictures and grant drawing access
choose initial slot 0
for each requested time
    send draw.dial(surface, slot, time, palette)
    when the draw completes
        send surface.show(surface, slot, 0)
    when the kernel replies
        record whether the picture was seen
        take the next writable slot from the returned free list
        report the surface number to the page
```

Consider what happens on the first frame. The kernel has selected picture 0. The page has yet to receive the surface number it needs to add a layer. In this interval there may be no visible part of picture 0 at all. The kernel can report `seen = false` and still require the producer to leave picture 0 alone. When the application supplies the placement, the compositor is entitled to use that picture.

This is why visibility and permission to write are separate fields. The host test checks that a covered front picture remains absent from the free list. In the first device sample 55 drawings had completed and 54 had been seen. That difference is consistent with the initial placement interval. The counters alone do not identify the exact frame.

A second timing problem occurs on close. If the user leaves Clock while the drawing service is busy, a reply may arrive after the HTML element has disappeared. The page uses a serial number to identify the current mount. The browser marks a pending surface for retirement and waits for the outstanding operation before closing it. A cancelled request receives no late callback. See `Dial::Cancel` and `Dial::Answer`, and the delayed-reply cases in `host/dialtest.cc`.

On the F12, opening Blocks removed the dial. Reopening Clock allocated surface 1027. Reducing the width of the element for a test produced surface 1283. Restoring the original width produced 1539. In Classic the element had zero width and no surface attribute. Returning to Paper produced 1795. The last sample had 6,360 completed drawings and zero failed requests. These observations test the application's placement and lifetime rules. They do not by themselves measure the memory freed at close.

## 6. What 121 presentations cost

We need four different measurements. A *completed drawing* is a request for which the native browser has returned a surface after presentation. The *seen* count is the subset for which the compositor reported visibility. A *desktop picture* is a changed picture produced by the browser's regular document rendering path. A check can also finish without producing a changed picture. The browser counts those checks as *empty*.

Finally, processor time measures how long the operating system ran a thread. Summing the thread times of one service over an interval gives its CPU cost. Dividing by elapsed time expresses that cost as a fraction of one processor.

The Clock app was visible on the internal display. Sweep includes fractional seconds and asks for a new picture at the next animation opportunity. Tick uses whole seconds and schedules the next update at the next second boundary. The script took a sample before and after each interval and allowed the control change to settle between them.

| Measure | Sweep | Tick |
| --- | ---: | ---: |
| Elapsed time | 2,046.250 ms | 2,014.510 ms |
| Completed drawings | 121 | 2 |
| Reported visible | 121 | 2 |
| Failed requests | 0 | 0 |
| Changed desktop pictures | 0 | 0 |
| Empty checks | 123 | 4 |
| Browser thread time | 52.291 ms | 8.560 ms |
| Drawing service thread time | 69.583 ms | 1.950 ms |
| Combined share of one processor | 5.96% | 0.52% |

The first column gives 121 / 2.04625 = **59.13 visible replies per second**. The CPU calculation for that same interval is

```text
(52.291 + 69.583) / 2,046.250 = 0.05956
```

The browser alone used about 2.56% of one processor. Its 123 empty checks help explain why its time was nonzero even with no changed desktop picture. The script still ran, requested geometry and sent a message. The drawing service used about 3.40%. Changing to Tick reduced work in both programs. The two intervals are short, and the counters are read in sequence. A minute boundary, a button press or another visible application can change the desktop count.

The result establishes that the machine can continuously present this dial while its desktop picture stays unchanged. It leaves several quantities unmeasured. A reported visible reply is a compositor observation, not an optical measurement of the panel. The processor sum excludes the kernel, other services and the GPU. It cannot establish an energy saving. An input latency measurement would also need the timestamp of an input event and the corresponding displayed result.

We did not run the same clock with a Canvas implementation. Comparing the six percent here to the earlier utilization for Noise would conflate the choice of application with the rendering change. The next useful performance experiment should keep the same drawing, time sequence, resolution and sound workload while changing only the rendering path.

## 7. Why the memory rows were 1,075 MiB short

While testing this build we saw about 1.3 GiB in the Programs category of Tasks. Many of the individual services had only a few MiB each. One possible explanation was memory used by the graphics processor. We can check the discrepancy directly because we know how the two counters are computed.

A *page* here is a block of 4,096 bytes of RAM. A *program image* here is the executable file kept in memory so the loader can start a program. The loader can map read-only code from a single image into several running instances. The file can also remain in RAM after all instances have stopped.

The per-program rows come from `programs_json` in `kernel/load.c`. They count pages charged to the running program and memory retained for the service. The Programs total comes from `procs_pages()` in `kernel/proc.c`. In addition to the process charges, this counter includes pages reserved by `image_new` in `kernel/images.c` for loaded executable files. A snapshot gave the following arithmetic.

| Quantity | Source | KiB |
| --- | --- | ---: |
| All program pages | 351,425 pages × 4 KiB | 1,405,700 |
| Running rows | Sum of `p.kib` | 304,392 |
| Loaded executable files | Sum of page-rounded sizes | 1,101,308 |
| Remainder | Total less both contributions | 0 |

The same result can be obtained at the bench. Round each image up to complete pages before adding.

```js
const b = bench.load();
const rows = b.programs.reduce((sum, p) => sum + p.kib, 0);
const files = bench.images().reduce(
  (sum, i) => sum + Math.ceil(i.size / 4096) * 4, 0);
const total = b.pages.programs * 4;
JSON.stringify({ total, rows, files, remainder: total - rows - files });
```

The machine held seven images of the local browser. Six of them had no current users. Earlier builds had been loaded under different names during development. Together those six occupied about 772 MiB. One can retain an older executable on the card for rollback without needing every experimental version in memory. A list of files stored on the card and a list of executable images currently in RAM answer different questions.

For this snapshot the image allocations explain the entire discrepancy. Graphics buffers also need memory. To measure one of them, first identify its allocator, the number of pictures, the stride in bytes between successive rows and the picture height. Then check whether the allocation has already been counted. The zero remainder here gives no estimate of total graphics memory.

## 8. Reproduce and extend the experiment

Use the local desktop on generation 11 with the stored `browserdial` service. Open Paper, choose Clock and select Sweep. Keep the window visible. From `book/kern/devloop` run the ticket script below. It changes to Tick and returns to Sweep.

```sh
python3 ../../../ttmp/2026/12/27/F12-BROWSER-SURFACE--a-browser-owned-drawing-surface-for-paper-clock/scripts/02-clock.py
```

Read the result beside `notes/hw-runs/2026-12-27-cycle53-gen11-browser-surface.txt` and section 11 of `docs/performance-measurement.md`. The run includes a muted video playback check and a comparison of the installed and rollback kernels with their source files. The laptop took over the new kernel in memory. A cold boot remains untested.

For a further exercise, predict the values of `seen` and `free` when a second window covers the entire dial. Then read `unused` in `kernel/surface.c` and trace the result through `Dial::Answer`. The same distinction will matter for an animated drawing that takes longer than a single refresh interval to finish.

The next application is the moving tuning indicator in Exquisite Noise. Its points are generated by the original drawing code. A path recorder can group segments by the screen regions they touch, preserving their order within each region. Before using that result for the sound room we need to compare edge coverage, processor time and gaps in audio playback. The Clock experiment has established the placement and presentation mechanism that such an experiment can reuse.
