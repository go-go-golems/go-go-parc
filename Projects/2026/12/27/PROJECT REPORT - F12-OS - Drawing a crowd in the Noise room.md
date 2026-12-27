---
title: "F12-OS - Drawing a crowd in the Noise room"
aliases: [Fluid animation in Exquisite Noise, F12 Room rendering]
tags: [project, glimmung, performance, browser, graphics, audio]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Drawing a crowd in the Noise room

A moving figure can keep walking even when its outline has yet to be drawn again. To implement that distinction we need to specify which information belongs to the figure's current position and which information belongs to its most recent drawing. An error in that division can leave a button where the figure used to be, delay the first visible response to a sound or make a limb disappear at the edge of a stored picture.

In Paper on the Framework Laptop 12, open Noise with several creatures in the Room. The **Fluid** button selects a way of drawing the whole group. Turn it off to see the same scene at the original resolution with live paths on every active frame. Open a creature to edit it. The editor uses the full display grid in either case.

![[f12-noise-fluid.png]]

*The three-creature test composition playing Lose on Glimmung. The walking figures, their joints, the particles, room, timing strips and sound buttons remain in the scene.*

## 1. Use a workload that includes the expensive parts

The previous experiment, [[PROJECT REPORT - F12-OS - Drawing the Noise tuner from the original radio strokes]], measured a single instrument on a separate surface. That test answered a useful question about presentation. It could not tell us whether we could animate three full creatures at an interactive speed.

The experiment here starts from a saved composition. One creature circles the room while humming. Two others wander. One snaps and the other mutters. There are thirteen bands in total. One drawing has 520 separate particles. The score, instruments, initial positions and sound parameters are saved. Wanderers choose new destinations while running, so successive frames and separate runs need not coincide pixel for pixel.

The initial measurements in generation 13 produced 79 changed pictures in 2.058524 seconds and 72 in 2.062759 seconds. The first interval charged 1,861,345 microseconds to browser threads. Dividing by 79 gives 23.56 milliseconds of processor time per changed picture. At 60 Hz the display has 16.67 milliseconds per refresh. Even perfect pacing would leave us short of time on one processor.

The audio stream also recorded 527 and 648 new missed frames. A frame at this boundary contains one simultaneous sample per channel. At 48,000 such frames per second these differences represent about 11 and 13.5 milliseconds of inserted silence. The counter alone cannot establish how many interruptions occurred.

## 2. Attribute the time to an operation

The browser reports four phases. The animation phase includes the page's callback. The lifecycle phase, labeled `layout`, includes the completion of Canvas operations. The comparison phase identifies changed regions. The draw phase replays desktop paint records. The exact locations in `book/kern/devloop/user/browser/blink/document.cc` matter because a JavaScript drawing command can be executed well after the call that issued it.

One diagnostic replaced the main context's `stroke` function with an empty operation. The line work disappeared, but the JavaScript generating the coordinates continued to execute. The test returned 118 changed pictures in 2.054 seconds. Its lifecycle phase consumed 504.21 milliseconds, or 4.27 milliseconds per picture. A control after restoring the outlines spent 850.57 milliseconds on 82 pictures, or 10.37 milliseconds per picture.

This suggests two separate changes. Reduce the number of lines that a renderer has to process, and reduce the number of times it must process a complete drawing. For the first change we can check geometry numerically. For the second we have to check the motion over time.

## 3. Bound the movement of an individual line

Every figure uses the pen in `js/services/desk/ui/figures.js`. The displacement of point number $i$ includes a slow wave shared across strokes during one step of the pen clock. The voice contributes a second displacement. Its amplitude changes with the sound, but the two factors multiplying the amplitude depend only on $i$. The implementation retains the slow values until the next step and reuses the index-dependent factors across steps.

After displacement, consider three successive points $a$, $b$ and $c$. A straight segment from $a$ to $c$ can replace two segments if $b$ is sufficiently close. Testing distance to the infinite line would accept a reversal that extends beyond an endpoint. The projection must lie inside the segment.

```text
v = c - a
u = b - a
if dot(v,v) > 0 and 0 <= dot(u,v) <= dot(v,v)
    accept when cross(u,v)² <= tolerance² × dot(v,v)
```

The accepted replacement ends the pair. Further simplification of an already simplified segment could increase the error. Closed filled contours retain their original points. The tolerance is a quarter of a source pixel, adjusted for the breathing transform at the instant of drawing. That is half the distance from a pixel center to the closest cell edge. Filtering and later transformations introduce separate differences.

The test used silent and active inputs on both sides of a pen clock change. Across 27 drawing routines it counted 63,706 stroke vertices and omitted 7,019. The largest measured distance for an omitted point was 0.249833 pixels. The Tuner projection tests still passed for all eighteen poses.

Puffs have a different cost. They come from a grid in which each bubble contributes to nearby samples. To draw the boundary, the renderer inspects each cell's four corners. A modified sample at column $i$ can affect cells $i$ and $i-1$. The same rule applies to rows. We keep a left and right limit for each affected row and visit those cells in their original order. A regression test compared the resulting path commands with the original dense scan for overlaps, disjoint bubbles, borders, an empty field and a resize. They agreed exactly.

## 4. An opaque canvas can cost more

The paper in the room has an opaque background. It seemed reasonable to request an opaque backing store and fill it with that color at the start of each drawing. On the laptop this combination gave an unexpected result. Generation 14's two warm measurements spent about 7.31 milliseconds per picture on final desktop drawing. A previous trial with the transparent canvas and nearest sampling had taken about 3.56 milliseconds there.

Several changes separated those trials. The comparison cannot identify a single browser optimization responsible for the difference. It was enough to reject the combination. The next experiment restored transparent clearing and retained the CSS background.

## 5. Decide when a picture must change

The per-creature runtime object already holds walk phase, facing direction and the active voices. It now also owns one replaceable local picture. The origin of that picture is the point between the creature's feet. This lets us apply the current placement after drawing its internal bands.

```text
each Room update
    advance motion and collisions
    compute projected positions and sort by depth
    draw the room and the current sound field
    for each creature in depth order
        translate to its current feet and paint its shadow
        apply the gait, facing and current breathing transform
        if its stored pose needs refreshing
            rasterize the bands and joints around a local origin
        place the occupied portion of the stored pose
    place hit targets from the current projection
    update the timing strips
```

With three creatures, normal successive frames renew the first, second and third in turn. With two they alternate. For four and five the period stays at three updates, so one update can contain more than one renewal. A fresh voice, a palette change or an absent picture triggers immediate work. An elapsed interval of one pen step also forces refresh. A held creature is drawn directly. A transition into editing or Tuner releases the pose. These rules prevent an obsolete pose from persisting while callbacks are infrequent.

The resulting rates have different meanings. At 51 pictures per second a figure can move 51 times while its internal outline is renewed about 17 times. The gait, position, breathing transform, depth order, puffs and hit targets are recomputed on the faster schedule. The trade is visible in rapidly moving internal details. This is why the studio includes a control for the choice.

## 6. Account for transparent pixels

Generation 15 confirmed that a frame was reusing the intended drawings. A probe observed 285 image placements during 95 frames. The three source canvases measured 404 by 780, 404 by 780 and 404 by 959. The combined rectangle area was over a million pixels. Even when much of each rectangle was transparent, transforming and sampling the rectangles cost time.

Removing all three transfers temporarily gave 123 changed pictures in two seconds. Copying only the center half of the width and bottom half of the height gave 108. Restoring the full rectangles gave 89. The partial pictures were deliberately incomplete. Their purpose was to test whether a smaller source area was worth computing.

The solution accumulates bounds while the pen emits displaced vertices. A dot contributes its radius. The extrema expand by the largest round stroke radius plus one pixel for edge coverage. The renderer rounds outward, grows the backing store and repeats the drawing if necessary. The nine-argument form of `drawImage` then maps the occupied source rectangle to the corresponding destination around the local origin. Reusing a canvas large enough for a closer creature no longer requires sampling that entire allocation.

Generation 16 returned 88 changed pictures in each warm interval with the larger backing grid. That left one more decision.

## 7. Choose a sampling grid for the crowd

A CSS pixel is a unit of page layout. A backing pixel stores one sample of the drawing. Here the canvas occupies 656 by 737 CSS pixels and projects to a grid of 875 by 983 backing pixels when drawn at full display density. Using the first grid reduces the number of samples from 860,125 to 483,472. The display rectangle and the coordinates used for pointer events remain the same.

The first trial on the smaller grid used nearest sampling. Thin diagonals had visible steps. Ordinary filtered sampling softened those edges. It also cost more time to paint the desktop. The filtered trial in generation 16 produced 106 changed pictures in each interval. Allowing secondary browser threads one small processor produced 105 and 100. The measurements do not justify changing the global scheduling policy for this workload.

The final choice applies to groups. One creature, a close-up and a reduced-motion view retain the original projection. Fluid caps the group and timing diagrams at one backing sample per CSS pixel. It starts on in Glimmung and can be switched off during use. Changing the resolution clears the stored poses. A switch back to full detail must compute the new drawing before reusing any previous samples.

## 8. Measure the installed control

Generation 17 runs the same executable in both cases. We toggled the real control, used the same Lose movement and stayed on audio stream 1. The table combines two warmed intervals per setting. The browser CPU total is the sum of changes in the running times of its threads. The picture counter counts changes to the desktop bitmap. It supplies no direct count of panel refreshes.

| Quantity | Full detail | Fluid |
|---|---:|---:|
| Backing grid | 875 × 983 | 656 × 737 |
| Elapsed seconds | 4.136683 | 4.130001 |
| Changed pictures | 165 | 199 |
| Changed pictures per second | 39.89 | 48.18 |
| Browser CPU seconds | 3.764079 | 3.708165 |
| Browser CPU ms per picture | 22.81 | 18.63 |
| Fraction of one CPU | 91.0% | 89.8% |
| Increase in missed stream frames | 182 | 0 |

Fluid increased throughput by about 21% while reducing browser thread time per picture by about 18%. The browser used much of the time it saved to produce more pictures. This is why the processor display can still be near 90% when the drawing is visibly smoother. We have yet to reach 60 pictures per second on this scene. The two warm samples with Fluid reached 49.6 and 46.8 pictures per second. Changes in creature positions, contacts and other work affect the result.

A first measurement following reload was much worse. Even after the script's two-second lead-in, that interval returned only 55 pictures in 2.064 seconds and lost 9,779 audio frames. That is about 204 milliseconds of inserted silence in total. The following interval returned 106 pictures and lost 41 frames. Reporting only the warm pair would hide this startup problem. We need a trace that correlates initial synthesis completion, availability of browser threads and stream delivery before attributing the loss to any one cause.

The final interaction check opened a creature and found a backing width of 875. Returning to Room brought it back to 656. Tuner obtained its own surface and completed seven requests with six seen and no failures. The next return to Room removed that placement and preserved three hit targets. These checks used the browser's control handlers. Physical finger tracking was outside the run.

## 9. Repeat the investigation

F12-OS commit `f84405f` contains the installed control. The ticket is `ttmp/2026/12/27/F12-ROOM--faster-full-room-animation-in-exquisite-noise`. Its design guide includes the original hypothesis and the revisions motivated by the hardware runs.

- From the repository root, run `node` on the ticket's `scripts/02-pen.cjs` and `scripts/03-field.cjs`. The latter obtains the earlier field routine from commit `9a1d12d`. The pen test covers path geometry, paint order and styles independently of the desktop.
- Open Paper and Noise on the laptop. From `book/kern/devloop` run the ticket's `scripts/01-room.py` with Python and the argument `load`. This replaces the composition with the fixture. Keep that first result. Then run with `detail` and `fluid`, in that order. The script plays sound.
- Read `notes/hw-runs/2026-12-27-cycle53-gen17-room.txt` for the four warm observations and the card readback. The corresponding logs for generations 13 through 16 include rejected configurations. The first screenshot during active playback missed some overlay labels. We held the studio's animation callbacks for the illustration and restored them afterwards. The timing intervals used normal animation.

The most useful next measurement is the startup trace. For a comparison with the browser's other rendering paths see [[PROJECT REPORT - F12-OS - How Glimmung runs two browsers]]. Fluid still uses Canvas 2D. The independently drawn Tuner and the host Vulkan work answer different questions about how a future renderer might produce those pixels.
