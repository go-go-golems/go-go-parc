---
title: "F12-OS: Animated ink from touch coordinates to the display"
aliases: [F12-INK report, Glimmung animated brushes]
tags: [project, operating-systems, graphics, animation, touch]
status: active
type: project
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Animated ink from touch coordinates to the display

A finger placed halfway across the display of the Framework Laptop 12 could leave a stroke nine tenths of the way across the drawing. After correcting that error, we received a second observation. Drawing still felt slow, particularly with the Echo brush. An initial measurement of 159 changes to the drawing in 2.61 seconds seemed difficult to reconcile with that observation.

Both results were reproducible. The first required measuring the area used to display a drawing. The second required preparing a drawing with enough existing strokes. This report follows those investigations through the implementation of Ink in Glimmung, the operating system running on the F12.

![The first complete animated sheet on the laptop](../../../../Attachments/f12-ink-live.png)

*The laptop's own 960 × 600 capture from generation 4. The five controls at the left draw samples of their respective brushes. Generation 5 added Clear beside Undo.*

## 1. Locate a point on the panel

The touchscreen controller reports positions in the physical range of the device. The touchscreen service applies orientation. In `user/browser/glimmung.cc`, the function `Fingers` scales a position in millimeters by the ratio of picture width to glass width, and similarly for height. The embedded Chromium engine delivers a pointer event with a position in the browser viewport.

An application also has its own coordinate system. Ink uses 1,440 units across a full sheet. That coordinate system stays fixed when the desktop makes the program smaller. An input handler therefore needs the inverse of the transform that displayed the sheet.

Let the displayed rectangle have origin $(l,t)$, width $w$ and height $h$. A contact at $(x,y)$ in viewport units has drawing coordinates

$$
u = (x-l)\\frac{1440}{w}, \\qquad
v = (y-t)\\frac{846}{h}.
$$

The two fractions require each pair of lengths to be expressed in the same unit. The original sketchpad used CSS zoom on the desktop. The embedded browser reported a viewport of 2,560 by 1,600 and a device pixel ratio of 0.75. The sketchpad's own rectangle still used the dimensions of the design before that zoom.

| Measurement on the original canvas | CSS zoom | Transform from the top left |
| --- | ---: | ---: |
| Left edge | 24 | 42.67 |
| Width | 1,392 | 2,474.67 |
| Fraction at viewport x = 1,280 | 0.9023 | 0.5000 |

A correction by a constant number of pixels would make one point correct and leave a growing error elsewhere. We replaced zoom with a single scale transform in `paper.js`. During the live trial the old resize handler restored zoom when the desktop reopened. That applied both scales and enlarged the Clock. The permanent change removed the old assignment. The new drawing surface on the laptop measured 2,560 by 1,504. The remaining 96 units belonged to the application selector.

We checked the beginning of a straight stroke at three locations at each of three viewport widths, 1,280, 1,440 and 2,560. The brush command rounds coordinates to integers. The browser test allowed a difference of one design unit for pointer placement and rounding. Manuel separately confirmed physical tracking. The program captures the pointer when it begins a stroke. It ignores a second contact for the duration, and drops unfinished geometry on cancellation.

## 2. Store a stroke so that it can move

The supplied design contained a complete geometric description of Ink. It included sample drawings, brush formulas, outlines of letters and the interpolation between pages. We ported that material into the desktop's JavaScript modules. The production page creates its own DOM controls and SVG paths. This keeps the existing page security policy and avoids running the design tool's template interpreter.

A completed stroke contains a brush identifier, a color, a width, its creation time and an array of alternating coordinates. The original stream of pointer samples can have an arbitrary length. Ink interpolates the stream and samples it at 40 positions along the path. A short stroke and a long stroke then have the same number of coordinates. When a page changes, Ink can interpolate between corresponding points. An unmatched stroke starts or ends as a small shape around its center.

![The second sample, reached by interpolating the first drawing](../../../../Attachments/f12-ink-face.png)

*The second sheet in the headless browser using the files served by the F12. The transition between sheets lasts 1.7 seconds.*

The representation also imposes a limit. Forty points can describe a smooth curve well. A very long handwritten stroke with many tight turns may lose detail. That tradeoff comes from the supplied design. The original browser sketchpad stored only painted pixels, which could preserve detail but could not recover the brushes or the order of their points.

### Where the undulation comes from

For a point with index $j$, the offset of its x coordinate in the array is $i=2j$. With time $t$ in seconds, stroke index $k$ and amplitude $a$, the two moving coordinates in `Ink.wob` are

$$
x'_j=x_j+a\\sin(0.5i+2.2t+k),
$$
$$
y'_j=y_j+a\\cos(0.42i-2.6t+2k).
$$

A point farther along the stroke has a different phase. Adjacent points therefore move at different times. The two temporal frequencies differ, so the curve changes shape throughout a cycle. The default amplitude of Echo is 2.4 drawing units per axis. The command field accepts each of these lines separately.

```js
amplitude()
amplitude(0)
amplitude(6)
amplitude(2.4)
```

At zero amplitude the centerline stands still. Echo still draws seven bands with widths proportional to 15.5, 12.6, 9.9, 7.4, 5, 3 and 1.1. Band number $b$ has its width multiplied by $1+0.07\\sin(2.4t-0.9b)$. This second oscillation changes the widths by up to seven percent. The colored bands can therefore appear to move farther than the line itself.

Worm uses a different construction. It estimates a tangent from neighboring samples, rotates it through a right angle and normalizes it. It displaces the body along that normal by a traveling sine multiplied by $0.9$ times the brush width. A second factor, $\\sin(\\pi u)$ for position $u$ between zero and one, makes the displacement vanish at both ends. The two sides of the outline are offsets from the displaced centerline. Eyes places pupils along the curve and changes their direction with the pointer. Drip uses the age of a stroke to grow its hanging trails over 2.6 seconds. Line leaves its coordinates unmodified for precision work.

## 3. Fit letters inside an irregular outline

![The shape editor with lettering and links](../../../../Attachments/f12-ink-shapes.png)

*Notes in the headless browser. A selected shape accepts typed text, a new color, a scale change and a connection to another shape.*

Notes closes a drawn loop and samples its perimeter at 72 points. The shape retains its own coordinates, text, color, identifier and outgoing links. Selection uses a point-in-polygon test from the last shape toward the first, so the topmost containing shape wins. A drag translates the stored points by the displacement from the beginning of the drag.

The lettering is geometry as well. The layout code estimates line breaks from the advance widths of the supplied glyphs. It locates four extremal regions on the contour and uses the arcs between them as the edges of a patch. A point in a letter initially has a horizontal and a vertical fraction inside a rectangle. The patch maps those fractions into the shape by blending positions on opposite edges and subtracting the duplicated contribution of the corners. Each letter contour is rebuilt in the resulting coordinates. This explains why the baseline bends when the shape moves.

The input control keeps the text being edited. The visible letters are paths. An expression beginning with an equals sign can be evaluated by the supplied arithmetic parser. The red shape in the sample holds the expression for 52 minus 45. Its visible value is 7.

## 4. Separate elapsed time, drawing time and presentation

The browser's `Report` function in `user/browser/main.cc` records time spent animating, laying out, comparing and drawing. Calling `services.browser.count()` returns the counters and starts another interval. In one interval with 694 pictures, drawing accounted for 8,999.38 ms and animation for 1,701.94 ms. Dividing each total by the number of pictures gives 12.97 ms and 2.45 ms respectively. At a nominal 60 Hz a frame period is 16.67 ms. Those two components alone used most of that period.

The browser also recorded 99 input samples. The median time from the browser's input accounting to submission was 16.54 ms, the 90th percentile was 19.62 ms and the maximum was 41.69 ms. No touches were counted as left out. This interval excludes part of the path from the physical sensor and ends before scanout. It cannot establish the complete latency a person feels or rule out scheduler delays.

To isolate the brush, the test drew a 40-point wave for the 2.6-second lifetime of a Drip. Each condition used the same moving coordinates. The last condition added eight completed Echo strokes to the sample page. The table reports JavaScript drawing updates divided by the elapsed time of that condition.

| Moving stroke | Generation 4 | Generation 5 |
| --- | ---: | ---: |
| Line | 157 / 2.6151 s = 60.0/s | 162 / 2.6119 s = 62.0/s |
| Echo | 150 / 2.6132 s = 57.4/s | 162 / 2.6120 s = 62.0/s |
| Echo with eight more curves | 101 / 2.6042 s = 38.8/s | 157 / 2.6101 s = 60.2/s |

The result above 60 is possible because the browser permits a drawing opportunity every 16 ms. The panel refresh rate limits how many different pictures become visible. This is a comparison of two implementations on one laptop, with one run of each condition.

The initial renderer grouped Echo curves of the same color and width in a common SVG path. Updating one curve invalidated all seven colored strokes of that path. The revised renderer retains the finished composition and gives the current stroke its own transparent SVG. While the pointer is down it updates only that upper surface. At release it appends the stroke to the sheet, empties the temporary surface and resumes the motion of the complete sheet. The deliberate cost is that earlier curves pause during the gesture. The test shows the benefit under that particular load. Dense sheets can still be expensive when all curves move again.

Clear also acts on the sheet model. It keeps the previous contents of that page. Undo removes subsequent marks first and restores the previous sheet when the current one is empty. A second Clear of a populated page replaces that saved state. The development session transfer script preserved 7, 4 and 7 strokes across the kernel handover. Ordinary reloads do not run this script.

## 5. What the graphics processor can do

The F12 already had a compiler implementation in `user/glsl/glsl.c`. The running system lacked its executable image. We installed the 15,601,568-byte image with CRC 1516123267 and registered its service. After the handover Mesa 26.3.3 reported readiness in 9 ms. The example named echo in Shaders compiled on the laptop to 155 instructions with no loops.

The example defines an analytic sine curve. At each pixel it estimates distance to the tangent of the curve, then compares that distance with seven pulsing radii. Knowing the curve analytically avoids searching through segments. Near a sharp bend this approximation differs from the exact shortest distance. Hand-drawn paths also cross themselves. A GPU implementation of the interactive brush still needs a representation for those segments and a rule for finding nearby ones. The compiler check verifies the example, while the performance table measures the SVG implementation.

## 6. Present the intended desktop

The same work uncovered another timing issue. When returning from text, the transition renderer could draw 23 pictures successfully and still reveal Paper just before Classic appeared. The two graphical desktops share a browser. The kernel selected that browser and copied its pixels before the page had switched views.

The new code in `kernel/passage.c` holds the outgoing panel while the embedded page prepares the requested view. The keyboard event carries a sequence number. The page waits across two animation callbacks, allowing an intervening paint, and reports that number through the desk service. Only the current request can start the transition. An unanswered request expires after 500 ms. Control Shift Escape still reaches text directly.

The host display tests compared the destination pixels after a delayed reply, ignored an old reply and exercised both timeout and immediate escape. They passed 74 checks on each of the one-screen and two-screen configurations. The keyboard test passed 112 checks. These checks establish the simulated behavior. A physical observation of the revised three-way transition remains separate from the drawing tests.

## Reproducing the experiment

In the [F12 source repository](https://github.com/wesen/2026-12-24--f12-os), start with ticket F12-INK. Its scripts 01 through 05 cover the browser checks, animation count, display tests, controlled brush comparison and transfer between development kernels. The logs are `notes/hw-runs/2026-12-27-cycle53-gen4-ink.txt` and `2026-12-27-cycle53-gen5-ink.txt`.

The changes are separated by purpose. Commit `7192639` corrects the coordinate transform. Commit `bc88eff` ports the drawing and lettering code. Commit `aa7f750` adds the presentation handshake. Commit `c8b37d7` isolates the moving stroke, adds reversible clearing and supplies the shader example. See also [[F12-PAPER report]] for the two desktop layouts and the keyboard cycle.

## Follow-up on the F12, 27 December 2026

The panel subsequently completed four physical switches. The kernel counted 24 transition frames in each, zero missed frames and zero timeouts. The intervals from beginning to completion were 413,347, 403,586, 378,358 and 381,621 microseconds. Those counters describe the presentation sequence. They cannot tell whether a particular destination image looked correct to the person watching.

An earlier interval of lost pointer response ended after a desktop change. At the initial inspection no transition had run in that generation. Classic still had its moving class set while Paper was visible. In a headless test, holding a resize separator across the switch reproduced that stale state. Commit `663cf51` cancels drags and releases capture when the view changes. The old desk failed the test with “still dragging” and the new desk passed. The class disables pointer events on frames. Ink draws into the parent document, so this test leaves the cause of the physical incident open.

After enabling compiled JavaScript for [[F12-NOISE report]], we repeated the same workload on generation 7. A crowded sheet produced 160 updates in 2.6048 seconds, compared with 157 in 2.6101 seconds in generation 5. The browser attributed 1,860.45 ms to drawing and 47.2 ms to animation callbacks across the polling interval. The browser integration also changed between runs. These observations support investigating painting next. They do not isolate a JIT speedup. The interactive strokes still use SVG.
