---
title: "LUMA-009: Taking the right eye's picture from the left one"
aliases:
  - Stereo reuse in the Long Waking
  - LUMA-009
tags:
  - project
  - vr
  - webgl
  - performance
  - stereo
  - measurement
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# Taking the right eye's picture from the left one

A stereo renderer draws the same world twice, from two points that are 63 mm apart. The two pictures are almost equal, and yet each of them was computed completely. This report explains how the right picture is now assembled from the left one, why the first version of this idea was correct and saved almost nothing, and what has to change in the schedule before a wearer can notice the gain.

It continues [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now]], which made each pixel cheaper, and [[PROJECT REPORT - LUMA-008 - What the shadows of a walkable world cost]].

> [!summary]
> - The right eye now takes about 98% of its pixels from the left picture. In the same run, it needs 37 to 55% of the GPU time that it needs when drawn alone.
> - Between 1.3 and 2.5% of its pixels differ visibly from a truly drawn picture. The left picture is unchanged to the bit.
> - A first version avoided the color computation and saved little, because most of the time went into triangles and outlines. The version that works also avoids those.
> - A faster right eye alone does not make the world smoother. The time has to be given to another job. Where it fits, the world now moves 24 or 30 times a second in place of 20.
> - All measurements come from a busy computer and a simulated head. On its own, the page has not yet chosen the faster schedule.

**Status.** The code is committed on the branch `luma-009-right-eye-from-left`. It is not installed on the glasses, and nobody has looked at it through them. The menu has a row "Right eye" that switches between "from the left" and "drawn alone".

![](_assets/luma-009-what-is-taken.jpg)
*Left: finished pictures of the right eye. Right: the origin of each pixel. Only the orange pixels are drawn.*

## 1. Where this step belongs

The world runs in Chrome on a laptop with an integrated GPU (Intel Iris Xe). The glasses show two pictures of 1920 × 1200 pixels at 60 Hz, so a refresh lasts 16.7 ms. Several earlier steps reduced the work. Each line below was measured with its own test, so the numbers must not be added.

| Step | Before | After |
|---|---:|---:|
| Distances first and sky last, main pass in a forest of the library's book | 38.9 ms | 16.7 ms |
| Distant animals move less often, one step of the small pasture | 22.5 ms | 4.4 ms |
| Cheaper pixels, one eye in the forest | 11.0 ms | 8.7 ms |
| All of LUMA-008, late refreshes in the meadow on a quiet computer | 39% | 7% |
| All of LUMA-008, late refreshes in the forest on a quiet computer | 44% | 14% |

After these steps the CPU had more than half of its time free on a quiet computer, and the GPU was the limit with 8 to 13 ms for each eye. The largest remaining repetition was the second eye.

## 2. The shift between two eyes

Both cameras point in the same direction and stand side by side. A point of the world therefore appears in the same row of both pictures, and only its column differs. The difference depends on one quantity, the distance `z`:

```text
shift(z) = ipd * h / (2 * tall * z)

ipd    distance between the eyes, 0.063 m
h      height of the drawn picture, 806 pixels at 60% sharpness
tall   tangent of half the vertical angle of view, 0.2895 with the margin around the picture
```

With these values the shift is 87.7 / z pixels.

| Distance | Shift in drawn pixels |
|---|---:|
| 1 m | 87.7 |
| 3 m | 29.2 |
| 10 m | 8.8 |
| 40 m | 2.2 |
| 100 m | 0.9 |
| Sky | 0 |

If the right eye knows the distance of a pixel, it also knows where the left eye has seen the same point. It can look there and compare distances. If they agree, it is the same point, and the finished color can be copied. If they do not agree, something nearer hides the point from the left eye. This is a *gap*, and it has to be drawn.

A common misunderstanding is that only distant things can be reused, because there the pictures look alike. The opposite distinction matters. Near things are shifted by many pixels, but their shift is known exactly. Gaps appear only beside the edges of near things, and in a strip at the right border that the left eye does not see.

## 3. The first version: correct, and hardly faster

The obvious place for the lookup is the shader that colors a surface. It already knows the place of its pixel in the world. If the lookup succeeds, it returns the found color and skips strokes, light, shadows and ground patterns.

The picture was excellent: 0.37% of the pixels in the meadow and 0.39% in the forest differed visibly. The time was disappointing. The scene pass of the right eye fell from 5.4 to 3.8 ms, and the left eye became 1 ms slower, because it had to keep more data.

My first explanation was that a GPU shades pixels in groups, so that one gap slows down its whole group. This can be tested by a lookup that always succeeds. It took the same time, 6.4 against 6.6 ms, so the explanation was wrong. A second experiment replaced the surface shader by simpler ones and drew the same scene in turns:

| What the solid things of the right eye do in the meadow | GPU time |
|---|---:|
| Compute all colors | 4.0 ms |
| Look up the left picture | 3.35 ms |
| Return one constant color | 3.1 ms |
| Every pixel is rejected before shading | 2.5 ms |

The last line is the important one. Even if no color is computed at all, 2.5 of the 4.0 ms remain. They are spent on transforming vertices and on finding which pixels each triangle covers. One round through the scene processes about 204,000 triangles in the meadow and 591,000 in the forest, and there are two rounds: one for distances, one for colors. In addition, the outlines cost 2.3 ms for each eye, and this version did not touch them.

This also refuted an estimate from LUMA-008. It had put the lower limit for a reused eye at 1.0 to 2.1 ms, by treating everything after the first round of distances as coloring.

## 4. The second version: avoid triangles and outlines

Two decisions follow from the experiment.

1. **Take the left picture after its outlines are drawn.** Then the right eye does not need to find the outlines of the copied pixels again.
2. **Do not draw distant geometry for the right eye.** Beyond 40 m the shift is at most 2.2 pixels. The left picture itself contains the distances, and there are only a few candidates to try. Within 40 m there are about 36,000 triangles in the meadow and 252,000 in the forest, plus the land.

```mermaid
flowchart TD
    L[Left eye: distances,<br/>colors, outlines] --> LP[Finished left picture<br/>and its distances]
    R1[Right eye: distances<br/>of things within 40 m] --> T
    R2[Right eye: where are light,<br/>glass and motes?] --> T
    LP --> T[One pass over the<br/>whole picture: take]
    T --> D[Write color, shape and depth<br/>of everything found]
    D --> G[Draw the scene within 40 m.<br/>Taken pixels are rejected]
    G --> S[Draw light, glass<br/>and motes]
    S --> P[Outlines and print.<br/>Taken pixels are left alone]
```

### 4.1 The pass that takes

For each pixel of the right eye, one shader decides where its color comes from:

```text
z = own distance of this pixel, from the round of distances

if z < 40 m:
    x = column + shift(z)
    if the left distance at x agrees with z:  take the left color at x
    else:                                     leave the pixel empty (a gap)
else:
    for k from the largest possible shift down to 0:
        w = left distance at column + k
        if w is far, and shift(w) rounds to k:  take the left color there, stop
    if nothing was found:                       fill from the neighborhood
```

The order of the loop matters. The first version of it began with the background and stopped at the first match. A thin bush at about 40 m lost its branches, because the sky behind a branch matched before the branch itself was tried. Large shifts belong to near things, so trying the largest shift first gives them priority.

If nothing matches beyond 40 m, something near hides that strip from the left eye. No source exists. The shader fills the strip with the picture beside it, mirrored, so that no streaks appear. This is an invention, but it concerns narrow strips of distant background that only one eye can see.

Copied positions rarely fall on whole pixels. The shader therefore interpolates between two neighbors in the row, if both of them belong to the same surface.

### 4.2 How the GPU skips what was taken

The shader writes a depth for each pixel that it takes, and this depth is four of the smallest representable steps nearer than the surface itself. When the scene is drawn afterwards, the depth test finds that something nearer is already there and rejects the pixel before its color is computed. Gaps keep the depth of their surface, pass the test, and are drawn by the ordinary shaders. No material had to be changed.

A depth buffer cannot be read and written in the same pass. The first round of distances therefore goes into a picture of its own, and the taking pass writes the depths into the real one.

The pen, which draws outlines and paper, also has to know what is finished. It works on the whole picture, after the scene. Taken pixels carry an alpha value that is raised by 8, which is more than any glow reaches. The pen checks for it and returns the color as it is.

### 4.3 Light, glass and motes

Transparent things have no single distance. A floating mote stands in front of a hill, and the two eyes see it before different parts of the hill. A finished color that already contains the mote would be copied to the wrong place.

The left eye therefore keeps a copy of its colors from before transparent things were drawn. The right eye marks where its own transparent things lie. Where either picture contains one, the shader takes the earlier color, and the right eye draws its own light and its own outlines over it. Everywhere else it takes the finished color.

### 4.4 Memory

The right eye can no longer reuse the hidden pictures of the left one, because it reads them. Its own pictures, the copy of the colors and the marks add 52 bytes for each drawn pixel. At 1312 × 806 pixels this is about 55 MB.

## 5. What it saves

![](_assets/luma-009-eye-times.png)
*GPU time for the right eye at 60% sharpness, in the look "ink". Two runs at different times.*

| Same run | Meadow | Forest | Desert |
|---|---:|---:|---:|
| Drawn alone, first run | 10.6 ms | 31.6 ms | 12.9 ms |
| From the left, first run | 5.0 ms | 12.5 ms | 7.2 ms |
| Drawn alone, second run | 16.5 ms | 31.8 ms | 13.3 ms |
| From the left, second run | 7.3 ms | 15.8 ms | 4.8 ms |
| Remaining share | 44 to 47% | 40 to 50% | 37 to 55% |

Other programs used the computer during both runs, and in the forest the GPU ran at about half of its speed. The absolute numbers are therefore too high. The comparison is still valid, because both variants took turns within each run. The left eye showed no consistent change: −2.1 to +2.8 ms between the variants, in both directions.

The quality was measured against a truly drawn right eye. A pixel counts as visibly different if its color deviates by more than 12 of 255. As a control, the same comparison was made with the left picture in place of the right one.

| Look and place | Visibly different | Control |
|---|---:|---:|
| Ink, meadow | 1.80% | 17.65% |
| Ink, forest | 2.54% | 26.63% |
| Ink, desert | 1.33% | 13.23% |
| Paint, shore at 2300 m | 0.09% | not noted |
| Night, shore at 2300 m | 11.5% | 37.5% |
| Woodcut, shore at 2300 m | 6.7% | 36.5% |

Night and woodcut have a fine grain, and it is this grain that differs. On a monitor I could not see a difference. Whether two eyes merge the pictures without strain can only be judged in the glasses.

## 6. Saved time has to be given to another job

The renderer does one job for each refresh: move the world, draw the left eye, draw the right eye. A finished pair is then corrected for the movement of the head at every refresh. One complete moment takes three refreshes, so the world changes 20 times a second.

A faster right eye leaves this schedule unchanged. Its refresh simply ends earlier. A comparison of the whole page confirmed it: 78.9% late refreshes before and 78.9% after, on a very busy computer.

The schedule now has three levels:

![](_assets/luma-009-levels.png)
*Level 1 adds the next movement to the right eye's refresh only if no new shadow map is due. Level 2 always adds it.*

Level 1 exists because of a measurement. The first version had only levels 0 and 2. In the meadow, level 2 raised late refreshes from 2.7 to 11.6%, since a movement with new shadows takes much longer than one without.

| Old page / new page, in turns | Late refreshes | Moments a second |
|---|---:|---:|
| Desert, level 2 | 2.4 / 3.5% (+1.1 ± 3.1) | 19.4 / 28.9 |
| Meadow, level 2 | 2.7 / 11.6% (+9.0 ± 2.7) | 19.6 / 26.5 |
| Forest, level 2 | 67.6 / 77.6% (+10.0 ± 10.2) | 10.1 / 13.6 |
| Meadow, level 1 | 62.2 / 52.3% (−9.9 ± 4.7) | 11.9 / 15.5 |

Each row was measured at another time and under another load. Only the two values within a row can be compared.

### 6.1 Choosing a level

Once a second, the page adds what the right eye, a movement and the correction of a pair took. It uses the time that one fifth of the runs exceeded, because the average hides the slow ones. CPU and GPU work at the same time, so each sum has to fit by itself:

```text
load(level) = max(sum of CPU times, sum of GPU times) / 16.7 ms

go up one level    if load(next) < 0.80 and 96% of the refreshes came in time, for some seconds
go down one level  if load(this) > 0.95 or fewer than 92% came in time
after each failure, wait twice as long before the next try
```

**In my tests the page never left level 0 by itself.** It walked for 30 s in the desert and 26 s in the meadow, and only 75 to 95% of its refreshes came in time. The measurements with levels 1 and 2 above were made with a fixed level. Whether the rule is too strict, or only the computer too busy, has to be tested when nothing else is running.

### 6.2 Predicting the head

A pair is drawn for the direction that the head will have in the middle of the time in which it is shown. With three refreshes for each moment, a pair is visible one, two and three refreshes after its direction was fixed, and the middle is 2. With two refreshes it is visible after one and two, and the middle is 1.5. A test with a head that turns 100° a second checks that the error is never more than half the time a pair is shown.

## 7. Working rules

- **Measure the empty case first.** Rejecting every pixel took one line, and it showed how much a cheaper color could save at most. I should have tried it before writing the first version.
- **An explanation needs its own experiment.** The idea about groups of pixels sounded right and was refuted in a minute.
- **A lower limit has to name what it contains.** The estimate from LUMA-008 was wrong because triangles were counted as coloring.
- **Ask which refresh becomes shorter.** Time saved in a job that was not the longest is only useful after the schedule changes.
- **Check that a test reads what it should.** The taking pass took nothing at first, because the picture of marks was black. The renderer multiplies the clear color by its alpha, and the alpha was 0.

## 8. Open questions

- Do both pictures merge comfortably in the glasses, especially beside very near things?
- Which level does the page choose on a quiet computer, and with real head tracking, which needs 1.5 to 2 CPU cores?
- The left eye is now the longest job. It draws all triangles twice. Would one round be faster where few surfaces cover each other?
- Is 40 m the best limit? A shorter one saves triangles, and gives wider strips that have to be invented.

## Sources

- Code: `worlds/luma/eyes.js` (`TAKE`, `colored`, `buffers`), `worlds/luma/turns.ts`, `worlds/luma/world.ts`
- Tests: `worlds/test/lend.mjs`, `worlds/test/versus.mjs`, `worlds/test/input.test.ts`
- Diary and measuring scripts: `ttmp/2026/12/24/LUMA-009--draw-the-right-eye-from-the-left-one/`
