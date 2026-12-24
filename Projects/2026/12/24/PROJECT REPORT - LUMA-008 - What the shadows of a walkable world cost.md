---
title: "LUMA-008: What the shadows of a walkable world cost"
aliases:
  - Shadow maps in the Long Waking
  - LUMA-008 shadows
tags:
  - project
  - vr
  - webgl
  - performance
  - shadows
  - measurement
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# What the shadows of a walkable world cost

This report explains how shadows are computed in a virtual world that runs in Chrome on a laptop with an integrated GPU, what they cost, and which ideas for making them cheaper are supported by measurements. The questions came up one after another: Is shadow work done by the CPU? Could a compiler specialize it while the wearer walks? Would a different memory layout help? The first answers were partly wrong, because they were measured on a busy computer. The corrected answers, and the reason for the error, are the main content of this report.

It follows [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now]], which describes the performance work as a whole. [[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]] describes the world.

> [!summary]
> - Shadows need both processors. The CPU chooses what can throw a shadow and issues the drawing commands. The GPU draws a map of distances from the sun, and later reads that map eight times for each visible pixel.
> - On a quiet computer, shadows take about 11% of the CPU time and 6 to 8% of the GPU time of the running game. They are not the first thing to optimize.
> - The same CPU work took 1.2 ms in a test loop, 3 to 5 ms in the running game, and 6.5 ms while another program was busy. About half of the gap between loop and game comes from the pauses between jobs.
> - Compiling the shadow shader again cannot help, because it is one tiny program without branches. A compiler can help with a different question: which things depend on time.
> - A struct of arrays made the choice of plants up to twice as fast. That saves about 0.03 ms.
> - Keeping a saved map of everything that stands still would save an estimated 2 to 3% of the GPU time.

**Status.** Four measures are in place: one map for both eyes, a new map only for every second state of the world, simpler shapes for shadows, and a map that moves in whole cells. The saved map, the bundled drawing commands and the second thread described below are designs, not code. All measurements used a simulated head. Real head tracking needs 1.5 to 2 CPU cores and was not running.

![](_assets/luma-008-shadows-with-and-without.jpg)
*The same moment with and without the shadow map. In this drawing style, shadow also decides where pen strokes appear.*

## 1. How a shadow map works

A point lies in shadow if something else stands between it and the sun. Testing this directly would mean searching the whole scene for every pixel. A *shadow map* replaces the search with one additional drawing pass and a lookup.

1. **Drawing the map.** The scene is drawn from the direction of the sun. Colors are not needed. For each cell of the map, the GPU keeps only the distance from the sun to the nearest surface.
2. **Reading the map.** When the picture for an eye is drawn, each visible point is converted to map coordinates. This gives a cell and the point's own distance from the sun. If the map contains a clearly smaller distance, something nearer to the sun covers the point, and it is in shadow.

The two steps have different costs. Drawing depends on how many things can throw a shadow. Reading depends on how many pixels an eye has.

```mermaid
flowchart TD
    A[Move the world] --> B{Every second<br/>state?}
    B -- yes --> C[CPU: choose what<br/>can throw a shadow]
    C --> D[CPU: issue 70 to 90<br/>drawing commands]
    D --> E[GPU: write distances<br/>into the shadow map]
    B -- no --> F[Keep the last map]
    E --> G[Left eye: read the map<br/>8 times per pixel]
    F --> G
    G --> H[Right eye: read<br/>the same map]
```

### 1.1 The space that the map covers

`castShadow()` in `worlds/lib/stage.js` uses an orthographic camera, because sunlight arrives in parallel rays. The covered space is a box: 48 m wide, 48 m high, and 89 m deep along the light. The map has 2048 × 2048 cells, so one cell is 2.3 cm wide.

![](_assets/luma-008-shadow-space.png)
*The box from the side, drawn to scale for a sun 28° above the horizon.*

A low sun stretches the box over the ground. At 28° it covers 102 m along the direction of the light, and a cell is 5 cm long there. Everything outside of the box counts as lit.

The center lies 6 m ahead of the wearer, because what lies behind is not visible. As the wearer walks, the box has to follow. If it followed continuously, each edge would fall into a slightly different part of its cell each time, and all shadow edges would appear to crawl. The code therefore rounds the movement to whole cells:

```js
const cell = 2 * r / 2048
const off = v => { const q = look.dot(v); return Math.round(q / cell) * cell - q }
c.position.addScaledVector(x, off(x)).addScaledVector(y, off(y))
```

### 1.2 What is in the map

![](_assets/luma-008-shadow-maps.jpg)
*Shadow maps at three places, seen from the sun. Darker means farther away from the sun.*

The colors were added for this report by drawing the map three times: with the ground only, with everything that stands still, and with everything. Three observations matter later.

- **Most of the map stands still.** Moving things fill 4.0% of the cells in the meadow, 1.2% in the forest and 0.0% in the desert.
- **The largest moving shadow is not an animal.** In the meadow it is a wheel with hanging houses. The stripes across the path in the first picture are the shadows of this wheel and its legs.
- **The meadow has a gray strip at the lower edge.** There the map contains nothing. When the sun stands lower than about 28.6°, ground at that edge lies closer to the sun than the near plane of its camera and is cut off. Moving the near plane back reduced the empty part from 4.5 to 0.2%. The strip is about 50 m from the center, so its missing shadows are hardly noticeable.

### 1.3 Reading the map

The function `sunlit()` runs for every pixel of a surface. Reading a single cell would give hard, stepped edges. The function reads eight cells within a radius of 5.3 cm and returns the lit fraction.

```glsl
for(int i=0;i<8;i++){
  float r=.0011*sqrt((float(i)+.5)/8.), b=a+float(i)*2.4;
  vec2 u=q.xy+r*vec2(cos(b),sin(b));
  sum+=step(q.z-.0012,texture(shadowMap,u).r);
}
return sum/8.*sunPower;
```

The number `.0012` is a tolerance of 11 cm along the light. Before the conversion to map coordinates, the point is also moved 3 cm away from its surface, so the setting is called 0.14 m. Without a tolerance, a flat surface shades itself: the neighboring cells hold slightly different distances, and some of them are always a little nearer to the sun. Section 6 shows where this tolerance is too small.

## 2. What the two processors do

The world is drawn in *moments*. One moment consists of three refreshes of the display, 16.7 ms each: one to move the world and one for each eye. A new shadow map is part of every second moment.

| Work | Processor | How often | What determines the cost |
|---|---|---|---|
| Choose what can throw a shadow | CPU | every second moment | number of plants and other shapes |
| Issue the drawing commands | CPU | every second moment | number of commands, not of plants |
| Draw distances into the map | GPU | every second moment | triangles and covered cells |
| Read the map | GPU | in both eyes | visible pixels |

Choosing means testing each plant against the six sides of the box and against its greatest visible distance. Plants of the same kind, form and color are then drawn with a single command. This is why 1,560 plants in the meadow need only a few dozen commands. For the map, plants always use one of their two simpler forms, because the difference is not visible in a shadow.

### 2.1 The measured cost

These values come from the running game on a quiet computer, walking, at 60% picture size. The shadow map values are medians per map. The totals are means per moment.

| | Meadow, 520 m | Forest, 860 m | Desert, 1322 m |
|---|---:|---:|---:|
| Shadow map, CPU | 4.7 ms | 2.8 ms | 3.8 ms |
| Shadow map, GPU | 2.0 ms | 2.3 ms | 1.7 ms |
| Everything in one moment, CPU | 21.7 ms | 12.9 ms | 16.6 ms |
| Everything in one moment, GPU | 25.1 ms | 29.3 ms | 25.9 ms |

Since a map serves two moments, half of its cost belongs to each. That is 1.4 to 2.4 ms of CPU time, or about 11%. On the GPU it is about 1 ms. Reading the map adds 0.3 to 0.6 ms per eye, measured earlier by removing the function from the shader. Together, shadows account for 6 to 8% of the GPU time.

The remaining GPU time goes almost entirely into the pixels of the two eyes. An optimization that removed the shadow map completely, together with all shadows, would shorten a moment on the GPU by about as much as drawing the eyes 10% faster.

## 3. The same work, four different times

The first measurements said that a shadow map takes 6.5 ms of CPU time. This led to the recommendation to start optimizing there. The recommendation was withdrawn later the same day.

![](_assets/luma-008-shadow-four-readings.png)
*One shadow map on the CPU. The code is the same in all four cases.*

Two influences are visible. The first is **another program**. During the first measurements, a different project was running its tests on about four of the eight hardware threads. That program ended by chance before the measurements were repeated, and all CPU times fell to between a third and three quarters of their previous values.

The second influence is the difference between the **loop and the game**. It remained on the quiet computer: 1.2 ms against 3 to 5 ms. Four versions of the test narrowed down the cause.

![](_assets/luma-008-shadow-pace.png)
*The same work without pauses, and once every six refreshes as in the game.*

With the game's pauses, the work takes about twice as long. If an empty loop fills the pauses, it is as fast as without them. The additional time is therefore not additional work. It is caused by the state in which the CPU resumes after a pause.

The likely mechanism is the clock. This computer uses the `intel_pstate` driver with the `powersave` governor, and its clock can vary between 0.4 and 4.7 GHz. The clock was not recorded during the test, so other effects of a sleeping core are not excluded. Pauses explain a time of 1.5 to 2.7 ms. The rest, up to 2 ms in the running game, is still unexplained.

> [!important]
> A time from a test loop is suitable for comparing two versions of the same code. It does not predict how long the code takes in a program that rests between its jobs. Both need to be measured, and the load of the computer belongs next to every number.

### 3.1 A conclusion that did not survive

On the busy computer, choosing seemed to take 1.9 ms, more than half of the work. This had two causes. The measured interval also contained switching to the map and clearing it, and the load stretched everything. Separated and repeated, the parts are:

| Median, in a loop, quiet computer | Meadow | Forest | Desert |
|---|---:|---:|---:|
| Choose | 0.5 ms | 0.5 ms | 0.5 ms |
| Switch to the map and clear it | 0.2 ms | 0.2 ms | 0.2 ms |
| Send everything | 0.4 ms | 0.6 ms | 0.5 ms |
| Send only what moves | 0.2 ms | 0.1 ms | 0.1 ms |

## 4. Can a compiler help?

The library contains a compiler, `ctk`, that translates suitable JavaScript functions into JavaScript, WebAssembly or shader code. The idea was to let it produce faster shadow code while the wearer walks, selected by rules of thumb about the surroundings. The answer depends on what is compiled.

### 4.1 The shader: no

All things that throw shadows share one program. Its vertex shader places a copy, lets it sway in the wind and applies the camera. Its fragment shader writes a constant. There are no cases to separate, so a specialized version would be the same program.

There is also evidence for the much longer shader that computes colors. Giving each material its own smaller program saved nothing once the drawing order was right: 17.2 ms against 16.9 ms. Compiling a shader while the wearer walks would add a risk, because a compilation in the wrong moment delays a refresh. Chrome offers `KHR_parallel_shader_compile` to wait for a compilation without blocking, but without a gain there is no reason to take the risk.

### 4.2 The scene: yes, with a limited gain

A compiler does not only produce code. It also knows what an expression depends on. A compiled function, called a *kernel* in this library, already answers the question of whether it needs the time. The renderer uses this for the ground: `me.needs().includes('t')` decides whether the ground has to be computed again for every picture.

The same question divides the shadow map. What does not depend on time can be drawn once and kept. What does depend on time is drawn on top of a copy.

```
when a new shadow map is due:
    if the box, the sun or the still things have changed too much:
        draw everything that stands still into the map STILL
    copy STILL into the map
    draw everything that moves on top
```

The GPU time of the parts shows what this could save:

| Median, GPU | Meadow | Forest | Desert |
|---|---:|---:|---:|
| Everything | 1.34 ms | 1.89 ms | 1.29 ms |
| Only what stands still | 1.16 ms | 1.87 ms | 1.21 ms |
| Only what moves | 0.29 ms | 0.10 ms | 0.11 ms |
| Empty map | 0.10 ms | 0.09 ms | 0.02 ms |

The difference between the first and the third row is 1.1 to 1.8 ms per map, or 0.5 to 0.9 ms per moment. This is an upper limit of 2 to 3% of the GPU time. The copy of the map and the occasional new drawing of `STILL` have to be subtracted, and neither has been measured.

Four details make the design harder than the pseudocode suggests:

- **The box moves when the head turns.** Its center lies 6 m ahead in the direction of view, so turning around moves it by 12 m. A saved map needs a larger box, or a box that is centered on the wearer.
- **The sun moves.** Its direction is constant along 58% of the way. Elsewhere it changes by up to 0.6° per meter, and the saved map has to be renewed while the wearer walks.
- **Still things sway.** The wind is part of the vertex shader, so the shadows of plants move a little today. In a saved map they would stand still, or move in steps.
- **New land appears.** Plants are added ahead of the wearer and rise from the ground at the edge of their visible distance. Both change the saved map.

No elaborate heuristics are needed. Three conditions are enough to renew the saved map: a distance walked, an angle of the sun, and a change in the list of still things.

## 5. Does the memory layout help?

An *array of structs* stores one object per plant, with all of its values together. A *struct of arrays* stores one array per value: all x coordinates, all radii, and so on. An *entity component system* organizes a whole program around such arrays. The second layout can be faster when a loop reads only a few values from many objects, since the CPU then loads fewer unneeded bytes and follows fewer references.

The choice of plants has this structure, so it was tested with the real plants. The third version additionally sorts the plants into squares of 12 m and rejects whole squares at once.

| Mean time to test all plants once | Meadow | Forest | Desert |
|---|---:|---:|---:|
| Number of plants | 3,937 | 4,134 | 2,832 |
| List of objects, as today | 0.066 ms | 0.065 ms | 0.040 ms |
| Struct of arrays | 0.045 ms | 0.039 ms | 0.027 ms |
| Struct of arrays in squares | 0.038 ms | 0.031 ms | 0.022 ms |

All three versions chose exactly the same plants, which the test compares before it measures. The new layouts are up to twice as fast. The saving is 0.02 to 0.03 ms of a map that costs over 1 ms in the same kind of loop.

Two further results complete the picture:

- **Moving animals did not benefit.** For the 651 moving parts in the meadow, multiplying the matrices took 0.042 ms with separate arrays and 0.065 ms with one flat array. This was a simple version of the flat loop. Both times are small compared with a complete step of 1.2 ms, so the layout of the matrices is not what makes animals expensive.
- **The data for the GPU already has this layout.** Each matrix row has its own array, and these arrays are only sent again when the list of plants has changed.

The layout becomes important under one condition: **a second thread**. Threads can share the memory of typed arrays, but not JavaScript objects. If choosing or animation moves to a worker, flat arrays are a requirement, and their own speed is a side effect.

## 6. A fault found along the way

A comment in `sunlit()` derives the tolerance for a sun at 15° and a map 28 m wide. The long world uses a map 48 m wide, and the sun goes down to 7°. Along 26% of the way it stands below 17°, which is roughly where the calculation predicts that the tolerance becomes too small.

The test let only the ground throw shadows and compared the picture with one without any shadows. On open ground the two should be the same.

| Darker pixels in the lower half of the picture | Sun at 28° (520 m) | Sun at 7° (3571 m) | Sun at 7° (3640 m) |
|---|---:|---:|---:|
| No tolerance, as a control | 89.8% | 88.4% | 86.1% |
| 0.14 m, as today | 0.0% | 1.7% | 2.4% |
| 0.28 m | 0.0% | 0.4% | 0.0% |

The fault is real but faint. On average, the ground is about 1 of 255 brightness levels too dark. It has not been changed. A tolerance of 0.28 m under a low sun would remove it, but it would also let more light through directly behind thin things, and this should be looked at first.

The first version of this test reported identical values for all tolerances. The setting had been changed in a place that the shader does not read again. The control without tolerance was added afterwards. It has to show the fault, otherwise the test proves nothing.

## 7. What to do next

| Idea | Evidence | Decision |
|---|---|---|
| Specialize or recompile the shadow shader | It has no cases. Separate color shaders saved nothing. | Do not build |
| Struct of arrays on the main thread | Saves 0.02 to 0.03 ms per map | Do not build for speed |
| Saved map of still things | At most 2 to 3% of GPU time, with visible side effects | Later, if the GPU limit is close |
| Fewer drawing commands with `WEBGL_multi_draw` | An eye needs 130 to 200 commands. Issuing them takes about 1.3 to 2.2 ms per eye in a loop. Chrome supports the extension here. The gain is not measured. | Test if the CPU is the limit |
| Animals and choosing on a second thread | The CPU has time left on a quiet computer | Decide after measuring with head tracking |
| Cheaper pixels in the eyes | 8 to 13 ms per eye on the GPU | First target |
| Start the left eye earlier | The GPU has little to do while the world moves | Second target |

The order depends on which processor is the limit. On a quiet computer it is the GPU. With another busy program it was the CPU in the meadow and the desert. Head tracking also needs 1.5 to 2 cores, so the next useful measurement is a walk with the glasses.

### 7.1 Working rules

- State the share before the saving. Making 0.06 ms twice as fast is a correct result and does not change the program.
- Measure on a quiet computer and on a busy one. If they lead to different decisions, write down both.
- Separate the intervals before interpreting them. "Choosing" was too expensive only because it included clearing the map.
- Look at the data as a picture. The colored maps showed that the main moving shadow in the meadow is a wheel and not an animal, and that a part of the map was empty.
- Give each test a control that must fail.

## 8. Open questions

- What causes the remaining difference between 1.5 to 2.7 ms at the game's pace and 2.8 to 4.7 ms in the running game?
- Does head tracking slow the shadow work down, because it uses cores, or speed it up, because it keeps the clock high?
- How much does a copy of a 2048 × 2048 depth map cost on this GPU?
- Is the self-shading at sunrise visible in the glasses?

## Sources

All paths are relative to `/home/manuel/code/wesen/2026-12-17--luma-linux`.

- `worlds/lib/stage.js`: `castShadow`, `depths`, `sift`, and the shader function `sunlit`.
- `worlds/luma/vast.js`: `Scenery.sift` chooses plants for the map and for the eyes.
- `worlds/luma/turns.ts`: decides which moment gets a new map.
- `worlds/lib/kernel.js`: the kernels and what they depend on.
- `worlds/test/split.mjs`: divides the time of the running game between CPU and GPU.
- `ttmp/2026/12/24/LUMA-008--smoother-walking-and-cheaper-pixels-on-the-integrated-gpu/`: the diary, steps 7 to 10, and these scripts:
  - `scripts/02-what-a-shadow-costs-the-processor.mjs`: the parts of a shadow map.
  - `scripts/03-objects-or-arrays.mjs`: the memory layouts.
  - `scripts/04-why-shadows-take-longer-in-the-game.mjs`: the pauses, and the GPU time of still and moving things.
  - `scripts/05-pictures-of-shadows.mjs` and `scripts/06-figures-about-shadows.py`: the figures.
  - `scripts/07-does-flat-ground-shade-itself.mjs`: the tolerance.
