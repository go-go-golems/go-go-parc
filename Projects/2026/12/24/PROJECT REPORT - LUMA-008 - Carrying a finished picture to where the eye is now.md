---
title: "LUMA-008: Carrying a finished picture to where the eye is now"
aliases:
  - Positional reprojection for the Long Waking
  - LUMA-008 performance
tags:
  - project
  - vr
  - webgl
  - performance
  - reprojection
  - shaders
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# Carrying a finished picture to where the eye is now

This report explains two changes to a virtual world that runs in Chrome on the graphics unit inside a laptop processor and is seen through VITURE Luma Ultra glasses. The first change makes walking look continuous, although a new pair of pictures is drawn only about 20 times per second. The second change makes each pixel cheaper to compute. The report follows [[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]], which describes the world itself, and [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]], which describes the renderer for two eyes.

> [!summary]
> - A finished picture can be shown correctly from another place if the distance of every pixel is known. Stored as 1/distance, a coarse grid of distances is enough: on flat surfaces the result is exact, not approximate.
> - After 7 cm of walking, half of all points nearer than 6 m used to be wrong by 11 pixels. Now it is 0.0 pixels, and 0.4 for the worst 5% in a meadow. This costs 0.5 ms per refresh.
> - The comparison with truly drawn pictures revealed marks that were attached to the display and not to the world. They had been overlooked for two versions.
> - The largest cost inside the shaders was not what was expected. Procedural noise took up to a third of the time of one eye. A table for the noise, a small picture of distances and a few conditions shortened one eye from 8.0 to 5.6 ms in the meadow.
> - On a quiet computer, late refreshes fell from 39 to 7 % in the meadow and from 44 to 14 % in the forest. When other programs are busy, the processor is the limit, and the gain is small.
> - Three of my own conclusions were wrong until old and new versions were measured in turns. One "optimization" cost half a millisecond, and four did nothing.

**Status.** Both changes are implemented, tested and installed. The whole journey of 3.7 km, the six small lands, the journal and the release of memory pass their tests with a simulated head. Nobody has worn this version yet, and real head tracking was not running during any measurement. The code is on the branch `luma-008-performance`, which is not published yet.

![](_assets/luma-008-moved-and-real.jpg)
*A step of 7 cm to the side. Above: the picture that was really drawn from the new place, and the older picture carried there. Below: the difference to the real picture, three times as bright, if the old picture is only turned (left) and if it is carried (right).*

## 1. Three refreshes for one moment

The display of the glasses shows a new picture 60 times per second, so one refresh lasts 16.7 ms. The graphics unit needed 8 to 13 ms for the picture of one eye at half size. The renderer therefore spreads one moment of the world over three refreshes: it moves everything, draws the left eye, and draws the right eye. A finished pair is then shown three times.

```
refresh      0    1    2    3    4    5    6    7    8
job          S1   L1   R1   S2   L2   R2   S3   L3   R3
shown        -    -    P1   P1   P1   P2   P2   P2   P3
```

The head keeps moving during that time. The earlier version corrected the *direction*: at every refresh, the pair was turned to where the head pointed by then. A change of direction alone moves each pixel by an amount that depends only on its place in the picture. No knowledge of the scene is needed.

A change of *position* is different. When the eye moves by 7 cm, a leaf at 1 m shifts by 4 degrees at most, and a mountain does not shift at all. The earlier version ignored this. The world stood still for three refreshes and then jumped.

| The head moved by | half of all points nearer than 6 m are wrong by more than | the worst 5% by more than |
|---|---:|---:|
| 2.3 cm forward: one refresh of walking | 3.7 pixels | 5.5 pixels |
| 7 cm forward: three refreshes | 11.3 pixels | 16.7 pixels |
| 7 cm to the side | 30.9 pixels | 34.8 pixels |

One degree of the view is about 43 pixels wide. A jump of 11 to 17 pixels, 20 times per second, is visible as stutter.

## 2. The geometry of the correction

Let `d = (x, y, -1)` be the direction of a pixel in the space of the eye for which the picture was drawn. If the thing seen there is at depth `z`, its position is `d * z`. Let `R` be the rotation from the old eye to the new one, and `t` the position of the old eye as seen from the new one. The position relative to the new eye is

```
P = R * (d * z) + t
```

For the display only the direction of `P` matters, and a positive factor does not change a direction. Multiplying by `n = 1/z` gives

```
p = R * d + n * t
```

This form has three useful properties.

1. **The sky needs no special case.** For something infinitely far away, `n` is zero and only the rotation remains.
2. **`n` is linear on planes.** For a plane `a*X + b*Y + c*Z = 1`, inserting `X = x*z`, `Y = y*z`, `Z = -z` gives `1/z = a*x + b*y - c`. In the picture of a plane, `1/z` is a linear function of `x` and `y`, whereas `z` is not.
3. **Therefore `p` is linear too.** `d` is linear in the place on the picture, `n` is, and so is their combination. A graphics unit interpolates linearly within a triangle in exactly these homogeneous coordinates.

The third property decides the design. If the finished picture is attached to a grid of triangles, and `n` is known at each corner, then every pixel within a triangle that shows a piece of a plane arrives at exactly the right place. The ground, which causes most of the visible stutter, needs no fine grid.

The vertex shader consists of three statements:

```glsl
float n = texelFetch(near, corner, 0).r;                                   // 1 / distance
vec3  p = turn * vec3((xy*2. - 1. + drawn.zw) / drawn.xy, -1.) + n * move;
gl_Position = vec4(p.xy * lens.xy + p.z * lens.zw,  -p.z - .16*n,  -p.z);
```

The third component of `gl_Position` controls only which triangle is in front where the grid overlaps itself. With an ordinary projection matrix, `n = 0` would lie behind the far plane, and the sky would be cut off. The expression `w - 2 * 0.08 * n` is linear as well, and it stays inside the allowed range for everything from 8 cm to infinity.

## 3. Edges between near and far

Between a leaf and the ground behind it there is no plane. A cell of the grid that contains the edge connects two very different values of `n`, and it is stretched or compressed when the eye moves. One of the two sides has to give way.

The eye follows the outline of the nearer thing, so the background gives way. A small pass collects the distances at 161 x 101 places. At each place it looks at the surroundings of one cell. If something much nearer is found there, the corner takes that nearer value:

```glsl
o = most - here > .02 + .12*here ? most : here;       // both are 1 / distance
```

Everything within one cell of the leaf then moves with the leaf, and the outline keeps its shape. The stretching happens in the background beside it. The limit has to distinguish a real edge from a floor seen at a flat angle. This is another benefit of `1/z`: on a floor it changes by the same small amount from one corner to the next, at any distance. The depth itself would change by centimeters near the feet and by meters near the horizon.

What was hidden from the old eye cannot be shown. After 7 cm this concerns 1.0 to 3.1% of the points in our test places. They are covered by the stretched background.

The alternative would have been a search. Each pixel of the display follows its line of sight through the old picture until it meets the surface there. This treats edges more precisely, but it needs several texture reads for each of 4.6 million pixels at 60 Hz. The grid needs one read for each of about 34,000 corners.

## 4. Drawing for the right place

A correction leaves fewer traces if it is small. The pose of a pair is fixed when the left eye is drawn, and the pair is shown one, two and three refreshes later. The renderer already asked for the direction the head will have after two refreshes. It now asks for the position as well.

The walking speed is known and need not be estimated. But the speed that the keys ask for is wrong in front of a wall. So `Pilot.walk()` compares the positions before and after each step and stores what really happened. `Pilot.head(ahead)` adds this velocity, and the movement of the tracked head over the last 40 ms, limited to 6 cm.

The body can also turn in steps of 30 degrees. No correction can carry a picture that far. The earlier version tried, and for up to five refreshes most of the display showed its stretched border. Now each pair remembers in which direction the body stood. Until the first pair with the new direction is ready, the old one is shown as if the body had not turned.

## 5. Result of the first change

`test/shift.mjs` draws the world from place A and from place B. It then shows picture A from B. For every point that the real picture B contains, it computes where on picture A this point lies, and compares that with the place that is actually shown.

| The head moved by | meadow, near points: before | after | forest, near points: before | after |
|---|---:|---:|---:|---:|
| 7 cm forward | 11.3 / 16.7 | 0.0 / 0.4 | 10.4 / 15.3 | 0.0 / 0.0 |
| 7 cm to the side | 30.9 / 34.8 | 0.0 / 0.9 | 28.5 / 34.7 | 0.0 / 0.0 |
| 2 cm up | 8.6 / 9.6 | 0.0 / 0.2 | 7.9 / 9.5 | 0.0 / 0.0 |
| 15 cm forward: three refreshes of running | 23.8 / 35.4 | 0.0 / 0.8 | 21.9 / 31.8 | 0.0 / 0.0 |

*Pixels of the display, half of the points / 95% of the points.*

If all points are counted and not only the near ones, 95% are within 1 pixel after 7 cm forward and within 4 pixels after 7 cm to the side. The remaining errors are in the background beside edges, as intended.

Showing a pair takes 1.0 ms instead of 0.5 ms. Collecting the distances first seemed to take 0.02 ms for each eye and really took 0.7 to 1.0 ms. Section 7.3 explains why, and how it became free.

Two things are not corrected. Animals move on in steps, 20 times per second, since the picture does not know how they move. Reflections in water are treated as if they lay on the surface.

## 6. What the comparison revealed

The difference between a carried and a real picture should be close to black. It was, except for the shaded ground, which was covered with small dots. The dots came from a function that scatters points over the *paper*: `loose(gl_FragCoord.xy, ...)`. `gl_FragCoord` is the place on the display. The ground moved below these dots, each new pair placed them on other parts of the ground, and each eye saw them somewhere else.

The world is drawn with a library that was made for printed pages, and on a page this is correct. In glasses, such a mark seems to float in front of the world. An earlier request had been to remove a canvas texture for the same reason, and the dots had been overlooked. A search for `gl_FragCoord` found the others: outlines whose width trembles, and strokes that sway. For two eyes they are now computed from the coordinates of the surface, or left out.

`test/eyes.mjs` turns the head by 2 degrees and measures how much the blurred picture then differs from a freshly drawn one. Marks that are attached to the display appear in this number.

| Look | before | after |
|---|---:|---:|
| ink | 0.90 | 0.62 |
| night | 6.0 | 2.7 |
| manga | 15.9 | 8.8 |
| woodcut | 13.3 | 5.0 |

*Mean difference, of 255 steps of brightness.*

## 7. Where the time of a pixel goes

The second goal was sharpness. The pictures are drawn at half the resolution of the display in each direction, because time is short.

`test/parts.mjs` finds out what a piece of a shader costs by leaving it out. All versions take turns in one browser and in one world. Only the programs are exchanged, through the hooks `onBeforeCompile` and `customProgramCacheKey` of Three.js.

| One eye at 1093 x 672, in ms | meadow | forest | desert |
|---|---:|---:|---:|
| everything | 10.2 | 13.2 | 10.0 |
| saved without procedural noise | 3.0 | 2.3 | 3.3 |
| saved without outlines, dark corners and strokes | 2.0 | 2.2 | 1.9 |
| saved without hills and clouds at the horizon | 0.9 | 0.3 | 1.9 |
| saved without finding the strokes on surfaces | 0.6 | 0.7 | 1.1 |

The plan had been to simplify pen strokes in the distance. The measurement showed a better target. A function `noise(p)` produces a smooth random number for a place. It computes four pseudo-random numbers, one for each corner of a unit square, and blends them. Turf, bark, clouds, hills, trails and strokes all use it, and one pixel calls it 10 to 40 times.

### 7.1 A table instead of a computation

The values at the corners never change, so they can be computed once and stored in a texture of 256 x 256 numbers. The texture unit of the graphics hardware reads four neighbors and blends them in a single operation. The original function blends with a smooth curve and not linearly. This is preserved by bending the coordinate before the read:

```glsl
float noise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f*f*(3. - 2.*f);
  return textureLod(numbers, (i + f + .5) / 256., 0.).r;
}
```

This saves 0.5 to 0.9 ms for each eye. The pattern now repeats after 256 units. For the finest pattern of the turf that is 20 m.

### 7.2 Work whose result is known

Other savings leave the picture exactly as it was:

- An outline is drawn on the nearer side of an edge. The sky is never the nearer side, so its pixels need not ask their eight neighbors.
- A row of hills has a highest possible top. Above it, and where no giant plant stands, the row need not be computed.
- The layers of rock are needed only where the ground is steep, the colors of a trail only near a trail, and the second direction of strokes only for crossed strokes.

Each condition was then removed again by itself, and both versions were timed in turns. The ones above save between 0.05 and 0.2 ms each. Four others saved nothing and were deleted: turf, marks near the wearer, strokes at the edge of shadows, and clouds. A condition helps only if a large connected area of the picture can skip the work, because the graphics unit computes neighboring pixels together.

One condition did harm. Up to twelve lamps light the ground. The loop over them received an early exit after the last burning lamp:

```glsl
for (int i = 0; i < 12; i++) { if (float(i) >= burning) break;  ... }
```

This cost 0.5 to 0.6 ms for each eye. With a fixed number of rounds, a compiler can write out the loop as twelve copies without any jumps. The most likely explanation is that the exit prevented this. The generated machine code was not examined.

Derivatives need attention as well. `fwidth()` is undefined inside a branch that neighboring pixels may not take, so it has to be computed before the branch.

### 7.3 Memory instead of arithmetic

The picture that holds the distances has 16 bytes per pixel. Two passes read it at scattered places: the search for dark corners, with twelve reads for each pixel, and the grid of section 3, with 49 reads for each of its 16,261 corners.

The second number looks harmless. 800,000 reads are fewer than one for each pixel of the display. But the places are 2.3 pixels apart, and with 16 bytes per pixel nearly every read needs another piece of memory. The integrated graphics unit shares its memory with the processor. The pass took 0.7 to 1.0 ms.

A copy of half the size with 2 bytes per pixel solves both cases. Its cost is included in the following numbers.

| Change | saves for one eye |
|---|---:|
| The grid reads the small copy | 0.7 to 1.0 ms |
| Dark corners read the small copy | about 0.2 ms |

The copy keeps every second pixel instead of averaging. A question therefore has to be moved to the center of the pixel that was kept. Otherwise every slope would find itself above its own surface and become darker.

### 7.4 The sum

Old and new version in turns, three rounds, one eye at 1093 x 672, in ms:

| | meadow | forest | desert | 2326 m |
|---|---:|---:|---:|---:|
| before | 8.0 | 11.0 | 8.2 | 8.3 |
| after | 5.6 | 8.7 | 5.5 | 5.8 |

The highest new value was below the lowest old value at every place. The table at the start of this section was measured while the computer was busier, so its numbers cannot be compared with these. The forest gains least. More than half of the time of its scene pass goes into triangles, which none of these changes touch.

## 8. From one eye to the whole page

The previous sections measured single passes. A wearer notices something else: whether a new picture is ready at every refresh. The display asks for one every 16.7 ms. The test `versus.mjs` opens the old and the new page at the same time, lets one of them walk for 2.5 seconds while the other one stands still, and then exchanges them. A refresh counts as late if more than 25 ms have passed since the previous one.

| Late refreshes, state of LUMA-007 and now | before | after | better in |
|---|---:|---:|---:|
| Forest, other programs busy, without section 8.1 | 74.8 % | 64.4 % | 8 of 10 turns |
| Forest, quiet computer | 43.5 % | 13.8 % | 10 of 10 turns |
| Meadow, quiet computer | 39.4 % | 6.8 % | 10 of 10 turns |

The first two rows show the same place. While the computer was busy, the page alone needed 19 ms of processor time per refresh, which is longer than a refresh lasts. A faster graphics unit cannot help then. On the quiet computer the same work took 7.5 ms, the graphics unit was the limit, and the cheaper pixels had their full effect.

### 8.1 Work for the processor that did not have to be repeated

The processor's share was examined by a second program, a Codex agent with the model GPT-6.3-Astra, in a separate copy of the project. It found four places, and it measured each of them alone. None of them changes a pixel.

**Rows that are already on the graphics unit.** Plants of one kind are drawn together. The graphics unit receives the shape once, and for each plant a few rows of numbers: its place, its direction, its size and the distance at which it grows out of the ground. The list of visible plants depends on the head, so it was made again for each pair of pictures, and the rows were sent again each time. But a small movement of the head seldom changes the list. Each group now remembers which plants it sent, in which order:

```js
if (list.length !== mesh.placed?.length ||
    list.some((one, i) => one !== mesh.placed[i] || movesInPlace(one))) {
  mesh.placed = list
  writeRows(mesh, list)          // and mark them for sending
}
```

The comparison is one of identities and not of numbers. That is correct because a plant never changes after it was planted. Two things do move without becoming a new object, a swarm of lights and one hill, and they are always sent.

| Place | Transfers per left eye, before | after | Time on the graphics unit saved |
|---|---:|---:|---:|
| Meadow | 172 | 12 | 0.6 ms |
| Forest | 244 | 8 | 1.2 ms |
| Desert | 152 | 4 | 0.4 ms |
| 2326 m | 100 | 0 | 0.7 ms |

The transfers were counted, so the first two columns are certain. The last column is less certain than the measurements of section 7, because a time query also includes moments in which the graphics unit waits for data.

**Matrices without temporary objects.** Each part of a moving animal has a place relative to its body. To combine both, the library created two matrix objects and three small arrays per part and step. A plain function that multiplies two arrays was already there. In the meadow, where most animals live, the median of a step fell from 5.5 to 4.3 ms.

**A distance with two numbers.** The library replaces `Math.hypot` with its own version, which gives the same result on every computer and accepts any number of arguments. For thousands of plants in every picture, `Math.sqrt(dx * dx + dz * dz)` is enough. The selection of plants became up to 0.7 ms faster.

The agent also tried to skip the lamps for pixels that no lamp can reach, first with one rectangle around all lamps and then by comparing squared distances. The results changed their sign from place to place, and the shader stayed as it was. This agrees with section 7: the loop over lamps resists shortcuts.

### 8.2 What could not be shown

These four changes save time in each part that was measured. Whether they alone reduce the number of late refreshes is a different question. In eight turns at each place, the agent found +0.2 ± 3.8 percentage points in the meadow and −3.4 ± 5.2 in the forest. Both ranges contain zero. My own test of ten turns in the forest gave +2.4 ± 7.4.

Running at three times the walking speed is harder, because new land has to be prepared all the time. In two rounds on a busy computer, 30 and 36 % of the refreshes were late before, and 7 and 21 % are now. The longest gap was 83 ms in both old rounds, and 50 and 100 ms in the new ones. Single long gaps are therefore not solved. They come from the processor, and section 11 returns to them.

The large improvement in the table above therefore belongs to all changes together, and most of it to the cheaper pixels.

### 8.3 The library still draws the same pictures

The library behind this world also belongs to a book with 492 example programs. A comparison of all of them with the original library, pixel by pixel, showed no change: 480 pictures are the same, and 12 examples are meant to fail and fail with the same message. One of the 480, an endless landscape, needed a closer look. It builds as much land as fits into a few milliseconds, so on a busy computer it differs even from itself. When both versions were allowed to finish all their land, every byte was equal.

## 9. Measuring on a busy computer

During the whole project the computer worked on other tasks, with 20 to 32 processes waiting for 8 processor threads. Four rules made measurements possible.

- **Versions take turns.** A first series of measurements had been made after each change, one after the other. It showed 10.2 ms before and 6.9 ms after. When old and new ran in turns, the same state of the program gave 7.8 and 6.7 ms. Two thirds of the apparent gain was the computer becoming less busy. The real gain only reached a third after the harmful changes had been found and removed.
- **Each change is tested by itself.** The sum of all changes was positive all the time and hid the loop that cost 0.5 ms.
- **The graphics unit must never wait.** A time query measures from the first to the last operation of a pass. If the processor delivers the operations slowly, the pauses count. A pass of 9.8 ms once appeared to take 48 ms. With two more pictures already queued, the pauses disappear.
- **Positions are measured, not colors.** The mean difference of colors was 2.76 after a pure turn, which had always been correct, and 2.33 after a carried step. Fine strokes differ slightly each time they are drawn. The distance between where a point is and where it should be has no such floor.

A further observation belongs here. At the first place a tool visited, everything seemed four times as slow, regardless of what was left out. The tool had put sleeping parts of the world into the scene. The suspicion that the real program did the same was checked before anything was changed. It did not.

## 10. Working rules from this project

- Compare a corrected picture with a real one, and look at what remains. The dots on the ground had been invisible in every single picture.
- Measure before choosing what to simplify. The planned simplification of strokes would have saved 0.2 to 0.3 ms at most.
- Compare the total with the sum of the parts. The hidden cost of the grid was visible only as a gap between them.
- Separate changes that keep the picture from changes that alter it. The former can go into the shared library and can be proven there. The latter stay where they were wanted.
- Do not let a slow processor reduce the size of pictures. Only the graphics unit benefits from smaller pictures. The program that chooses the size now looks at the graphics unit alone.

## 11. Open questions

- Does walking look continuous to a wearer? All numbers here come from a simulated head.
- How much time remains with real head tracking, which needs one and a half to two processor cores?
- Animals still move 20 times per second. Their movement is known to the program, so the grid could carry them as well.
- If the processor is late, nothing is shown at all, and no correction can help. Showing pictures from a separate thread would solve this, but in a browser it would need a second connection to the graphics unit.

## Sources

- Ticket with guide and diary: `/home/manuel/code/wesen/2026-12-17--luma-linux/ttmp/2026/12/24/LUMA-008--smoother-walking-and-cheaper-pixels-on-the-integrated-gpu/`
- `worlds/luma/eyes.js`: `carry()`, the grid, `nearest`, `tailor()`, `present()`
- `worlds/lib/stage.js`: the shaders
- `reverie/luma/pilot.ts`: position and prediction of the head
- `reverie/luma/schedule.ts`: the choice of the size
- `worlds/test/shift.mjs`, `worlds/test/parts.mjs`, `worlds/test/spot.js`: the measurements
- `worlds/luma/vast.js`: `Scenery.sift()`, the rows of the plants
- `reference/astra-00-plan.md` to `astra-07-book.md` in the ticket: the reports of the second agent
