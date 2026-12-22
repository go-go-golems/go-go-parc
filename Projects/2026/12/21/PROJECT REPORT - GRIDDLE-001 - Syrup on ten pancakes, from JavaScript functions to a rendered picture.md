---
title: Syrup on ten pancakes, from JavaScript functions to a rendered picture
aliases: [Griddle, GRIDDLE-001, raytrace-muffin, Griddle workbench]
type: project
created: 2026-12-21
date: 2026-12-21
project: griddle
repo: ~/code/wesen/2026-12-21--raytrace-muffin
tickets: [GRIDDLE-001]
tags: [project, compiler, webgpu, path-tracing, fluid-simulation, sdf, thin-film, typescript]
status: active
---

# Syrup on ten pancakes, from JavaScript functions to a rendered picture

![](_assets/griddle-stack-final.jpg)

This picture was computed. The cakes, the butter, the plate and the marble are mathematical functions, and the syrup on the cakes was simulated. The program that made it is called Griddle. It runs on WebGPU, in a browser or from Node, and a scene for it is an ordinary JavaScript file. The picture took about 20 minutes of rendering at 800 × 1200 pixels.

This report explains how such a picture comes about, and in particular the three problems that decided its quality. The first is speed: a convincing pancake is a formula thousands of shader lines long, and a renderer evaluates it for every ray. The second is correctness: a renderer that loses light still produces a plausible picture. The third is the syrup: a film half a millimetre deep is too thin for the usual way of simulating liquids.

The reader needs to know JavaScript and what a GPU shader is. Distance functions, path tracing, intermediate representations and thin-film flow are introduced where they are first needed. Griddle was built with coding agents in a single day, and its working diary records the wrong explanations as well as the right ones. Several of them are examined here, because each shows a rule that is easy to miss.

> [!summary]
> - A scene's functions are compiled, not executed. Code and numbers are kept apart, so a slider changes numbers and compiles nothing.
> - The costly shapes are sampled in small blocks along their surfaces. In a close-up this took a sample from 3,094 ms to 209 ms. A large part of the gain came from removing the formulas from the ray shader's text.
> - Syrup on a cake is solved as a film with one unknown per place, its depth. Flow grows with the cube of the depth, and that cube explains both the look of syrup and most of the solver's difficulties.
> - Every part is tested against something known: an exact solution, a second method, or a white room in which a correct object is invisible.

## 1. A scene made of functions

### Distance functions

Griddle stores every solid as a *signed distance function*, or SDF. Such a function takes a point and returns the distance from that point to the solid's surface, with a negative sign inside. For a ball of radius `r` around the origin it is `length(p) - r`.

An SDF makes it easy to change a shape by arithmetic. Adding a small, position-dependent number moves the surface in or out at each place, which is called *displacement*. This is a complete scene with a lumpy ball:

```js
export default scene("bumpy", s => {
  const size = s.range("size", { min: 0.004, max: 0.02, value: 0.009 });
  const depth = mm(2);
  const clay = matter("clay").color("#c77b4a").rough(0.6);

  s.put("floor", shape.table());
  s.put("ball", shape.sphere(mm(30))
    .displace(p => depth * noise(p / size))
    .of(clay)
    .on(s.floor));
  s.put("lamp", light.sphere(cm(5)).power(watt(20)).at(cm(-30), cm(40), cm(30)));
  s.camera(c => c.lens(mm(85), 8).frame(s.ball, { up: 0.3, fill: 0.5 }));
});
```

`noise` is a smooth, irregular function of position. `s.range` creates a slider and returns its current value as a plain number. `.on(s.floor)` lowers the ball until its displaced surface touches the floor.

The expression `p => depth * noise(p / size)` is the important one. It has to be evaluated many times for each ray, on the GPU, and it is written in a language the GPU cannot run. It also divides a point by a number, which JavaScript cannot do with arrays. This function is never executed as written. It is compiled.

### Following a ray to a surface

To find what a pixel shows, the renderer sends a ray into the scene and looks for the first surface on it. The distance function allows a simple procedure. At the current position it returns a distance `d`, and no surface is closer than `d`, so the ray may advance by `d`. This repeats until the sign changes. The procedure is called *sphere tracing*.

It is safe only if the function never overstates the distance. Displacement breaks this condition: the value of a displaced shape can change faster than the point moves. If it changes at most `L` times as fast, a step of `d / L` is safe again. `L` is called the *Lipschitz constant* of the function. In the example it is between 1 and about 2. In a pancake with torn sides it is larger, and it differs from place to place. That difference becomes important in section 3.

### The path of a scene

```mermaid
flowchart TD
    A["Scene file in JavaScript"] -->|functions are wrapped| B["Scene data: solids, lamps, camera"]
    B --> C[Each shape and material becomes a kernel]
    C -->|text| D[One shader]
    C -->|numbers| E[One buffer of numbers]
    C -->|costly shapes| F[Samples along the surface]
    B -->|liquids| G[Particle or film solver]
    D --> H[Path tracer]
    E --> H
    F --> H
    G --> H
    H --> I[Picture]
```

A *kernel* is one compiled function. A shape has a kernel from a point to a distance. A material has one from a point to a colour, a roughness and other surface properties.

## 2. Compiling a function that has already been created

### Reading captured variables

The compiler receives `p => depth * noise(p / size)` as a JavaScript function value. `toString()` returns its source text, but not the values of `depth` and `size`. JavaScript provides no way to read the variables that another function has captured.

Griddle therefore changes the text of a scene before running it. Each function is wrapped in a call that registers a second function next to it:

```js
// as written
p => depth * noise(p / size)

// as executed, slightly shortened
__k(7, p => depth * noise(p / size), () => ({ depth, noise, size }))
```

`__k` returns the first function unchanged, so code that merely calls it is unaffected. It also records the syntax tree and the second function, which can read the captured variables because it was created in the same scope. When `displace` receives a function, it looks up this record and compiles it.

### The intermediate representation

A compiler works on an *intermediate representation* (IR), a form of the program that is easier to analyse than text. Griddle's IR is called GK and is defined with [compiler-toolkit](https://www.npmjs.com/package/@go-go-golems/compiler-toolkit). A GK kernel is a flat list of operations without loops or branches. For the ball it reads, with derivatives left out:

```text
%2  = in p:v3             the point
%3  = length %2
%4  = slot 0:f            the radius
%5  = sub %3, %4
%6  = bound %5, %2, lip=1
%7  = slot 1:f            size
%8  = splat %7            as a vector
%9  = div %2, %8
%10 = noise %9
%11 = slot 2:f            depth
%12 = mul %11, %10
%13 = sub %6, %12         the distance
```

Two kinds of input appear here. `in` differs from point to point. `slot` is a number taken from the scene, and the listing contains only its index. The value 0.009 is stored elsewhere. The `bound` line records that the value before it changes at most once as fast as the point does.

### Structure and data

That separation is the central decision of the compiler. The *structure* of a kernel is everything that determines the shader's text. Its *data* are the numbers in the slots. Compiling a large shader can take seconds, and a slider asks for a new picture many times a second. In the example, moving `size` changes 6 of 33 numbers in the buffer and none of the 723 shader lines. Rebuilding the scene takes about 13 ms.

A value that depends only on slots is the same for every point, so it should not be computed for every point. The compiler gives each value a *rate*: constant, once per object, or once per point. Values at the middle rate, such as `1 / size`, are computed on the CPU and become slots of their own.

The separation has one hazard. The material compiler leaves out terms that are zero, so chalk gets no code for metal. That is a decision about structure made from a number, and the cache identified kernels by structure alone. If chalk was compiled first, brass was drawn as chalk. The rule that follows is strict: **a value that influences the code must be part of the cache key, or it must be fixed at compile time.**

### What a compiler can derive

Because the compiler knows what a kernel means, it can derive further kernels from it. Two are essential for rendering.

- **The gradient of the distance is the direction the surface faces.** The usual method estimates it from four or six nearby evaluations. Griddle differentiates the kernel, which gives the exact direction and shares work with the distance itself.
- **Bounds on each value give the safe step length.** The compiler propagates intervals and Lipschitz constants through the operations. These proofs add up worst cases that never occur together, so for complicated shapes the slope is also measured at 700 points, and the smaller number is used. The result is faster, but it is no longer a proof.

## 3. Asking a costly shape

### The measurement that changed the question

The dark stack first appeared as a close-up covered with bright and dark specks. This was treated as a noise problem for some time. The report of the rendering script then turned out to be wrong: it divided the elapsed time by the number of samples requested, not by the number taken. The picture had barely been sampled. The real problem was that one sample took three seconds.

A counter in the shader showed why. The crumb of a cake is a sum of many noise functions, and a single pixel evaluated it 466 times on average and up to 4,800 times. Nearly all of those evaluations were far from any surface, where an approximate answer is sufficient.

### Blocks along the surface

The answer is to evaluate the formula once, in advance, at the places where rays will need it. The box around a shape is divided into cells. If the surface passes through a cell, the cell gets a block of 9 × 9 × 9 samples. If it does not, the cell stores the distance to the nearest cell that has a block.

```text
   a slice through the cells of one shape

   | 2 | 1 | 1 | 1 | 2 |
   | 1 |###|###|###| 1 |     ###  cell with a block of samples
   |###| 1 | 1 | 1 |###|     1 2  empty cell: gap to the next block, in cells
   | 1 |###|###|###| 1 |
```

A block spans 8 steps but holds 9 samples on each axis, so it can be interpolated without reading a neighbour. After sampling, every block is compared with the formula at 64 places, and its own steepness is measured. A ray then asks:

```text
near(object, q):
    if the object is not sampled:
        return formula(q) / steepest slope of the object
    cell = the cell that contains q
    if the cell has no block:
        return its gap, negative inside the object
    return sample(q) / steepest slope of this block
```

For the stack this produced about 92,000 blocks with samples 0.40 mm apart, using 145 MB. Half of the blocks deviate from the formula by less than 0.04 mm. The colour and the direction of the surface still come from the exact kernel, at the one point that was hit.

### The size of a shader

| Version, close-up at 400 × 400 | Time per sample |
|---|---|
| Formula evaluated by every ray | 3,094 ms |
| Blocks, and no costly formulas in the ray shader | 361 ms |
| Blocks and gaps, without the coarse grid described below | 209 ms |

The second row hides an unexpected result. Sampling reduced the evaluations of the formula from 466 to 54 per pixel, but the time only halved. The remaining improvement came when the formulas were removed from the shader's text entirely. In another experiment, restructuring the ray loop so that rays handled together would wait less for each other changed 1,335 ms to 1,201 ms, although it had been expected to matter most.

The measurements show that code in the shader cost time even where it was rarely executed. We did not establish the mechanism inside the driver or the hardware. The practical method was to build altered copies of the renderer, each lacking one component, and to time them before designing anything.

### A ray that gave up

![](_assets/griddle-hole-before-after.jpg)

An intermediate version had a coarse grid of distances for the space between surfaces, and one number for the steepness of that whole grid. In the left half of the figure, rays passed straight through a cake and left a black hole.

Two explanations were tried and both were wrong: missing cells, and cells with the wrong sign. Printing every level of the data along one single ray gave the cause within a minute. All levels agreed on the position of the surface. But somewhere in that cake the formula had a jump, and the measured steepness was 22.7. Every step was divided by this number. The ray used up its limit of 224 steps before it arrived, and the loop reported that nothing was hit.

The coarse grid was removed. The gap between two cells is a geometric quantity. It needs no bound on a slope, so a jump in the formula cannot affect it. The regression test traces a shape with an artificial jump in both ways, with samples and with the formula, and compares the distances pixel by pixel. The test was then run against a copy with the fault put back, to confirm that it fails.

## 4. Light that must not get lost

### Path tracing

Once a ray has found a surface, the renderer needs to know how much light leaves that point towards the camera. *Path tracing* follows light backwards. At each surface it chooses a random direction from which light could have come and continues there, until it reaches a lamp or the surroundings. One path gives a very noisy estimate. The average over many paths converges to the correct value, provided that every choice is divided by its probability.

If that division is wrong, the result is a picture that is slightly too dark or too bright. It contains no visible sign of the error. This is why the tests of a renderer are part of its design.

### The white room

Place an object that absorbs nothing in a room that is evenly white. Every path eventually reaches white, whatever happened before, so a correct renderer shows an empty picture. Lost light appears as a shadow, and light counted twice appears as a glow.

| Object | Deviation |
|---|---|
| Matt | 0.04% |
| Metal, all roughnesses | at most 0.22% |
| Glass ball, glass box, tank | at most 0.07% |
| Bodies that light enters, such as crumb | at most 0.44% |

The last row was missing from the first version of the test, and a white body that light could enter was losing 12%. A test of this kind covers only what has been placed in the room.

After that was repaired, and with the blocks in use, steep shapes still lost 3.1%. The first three explanations were wrong again. The cause was the mirror reflection at the surface. A rough surface is modelled as many small facets, and each facet reflects a share of the light that depends on its own angle. The code for scattering bodies had computed that share once, for the average surface. When light arrives at a shallow angle, this overestimates the mirrored part considerably. Computing it for each facet brought the loss below 0.5%.

### Light that paths cannot find

![](_assets/griddle-caustics.jpg)

The bright curves beside a glass are called *caustics*. They consist of light that was bent or mirrored and then landed on a matt surface. A path that starts at the camera would have to pass through the glass and reach a small lamp by chance, which almost never happens.

Griddle finds this light from the other end. For each sample it emits 131,072 *photons* from the lamps towards objects that bend light, and it stores those that land on something matt. Camera paths then collect the photons near each point. The search radius shrinks as samples accumulate, so the blur disappears with time.

Two methods now account for the same light, and each contribution must be counted exactly once. An early version omitted a case: light that a varnished table mirrored after it had passed through glass. The photon map did not contain it, and the camera paths assumed that it did. In a scene with a varnished floor, 9% of all light was missing. The existing comparison of the two methods had passed, because every scene in it used a matt floor.

## 5. A liquid as particles

### Where the general method works

![](_assets/griddle-particle-inspect.jpg)

For liquids that pour and splash, Griddle uses the *material point method*. The liquid is a set of particles. In every step the particles add their mass and momentum to a grid, the grid applies gravity and walls, and the particles read their new velocity back. The figure shows a cut through such a simulation, with the particles in colour and the grid behind them. It is drawn without tracing any light and takes about 30 ms, which makes it the right tool for judging a simulation.

Each particle interacts with 27 cells. Reading from 27 cells is cheap. Adding to them is expensive, because many particles add to the same cell at the same time and each addition must be protected. The remedy is to sort particles into small groups and accumulate each group in fast local memory. Written by hand, this makes the shader long and fixes the equations to one memory layout.

The solver is therefore compiled from its equations as well. A second IR, the *sweep IR*, describes operations on whole fields, such as "every particle adds to its cells". The equations take about 100 lines of JavaScript, and the compiler chooses the passes, the memory layout and the number formats. On a reference pour with 11,617 particles a step took 127.5 µs instead of the 830 µs of the handwritten version. The handwritten solver was kept as an independent reference for testing.

### Where it stops

The cells of this simulation are about 2 mm wide. Syrup on a pancake is about half a millimetre deep. A film that occupies a quarter of a cell has no resolvable interior, and it was drawn with lumps and holes. Cells four times smaller would need 64 times as many cells in the same volume, and shorter time steps as well.

A different description of the liquid is more effective.

## 6. Syrup as a film

### One unknown per place

A film is thin compared with its extent. Its velocity is zero at the cake and greatest at the free surface, and the profile between the two is known. The state of the film at a place is then fully described by its depth $h$. This is the *lubrication approximation*, and it gives the flow per metre of width as

$$
q = -\frac{h^3}{3\mu}\,\nabla\left(\rho g z - \sigma \kappa\right)
$$

Here $\mu$ is the viscosity, $\rho g z$ is the pressure due to height, $\sigma$ is the surface tension and $\kappa$ is the curvature of the free surface. Syrup flows downwards, and it flows from places with high pressure under a convex surface to places with low pressure under a concave one.

The factor $h^3$ determines the behaviour. Twice the depth carries eight times the flow. A slightly deeper place therefore drains much more syrup than its surroundings, and a film running down a side separates into ribbons. A thin remainder hardly moves at all.

### Flat maps of a stack

The equation has to be solved on the surface of each piece. Every piece of the stack receives a flat map of its own surface, with the side of the cake laid out around its top. On that map the film is an ordinary grid of depths. The solver begins with the topmost piece. Whatever flows over the edge of its map becomes a source on the piece below, until the dish has been reached.

![](_assets/griddle-film-maps.png)

The figure shows three of the twelve maps: the dish, the second cake from the top, and the top cake. Brighter colours are deeper, grey areas are covered by other pieces, and red marks the edge from which syrup drips. The small grey square in the right-hand map is the butter.

For each stretch of edge that drips, the solver records the position, the width and the flow. A formula then draws a funnel, a thread or a tongue at that place. **The film is simulated, but the shapes of the hanging threads are not.** Neither is the falling stream, nor the dome of syrup where it lands on the butter. Those outlines are formulas fitted to a photograph. In a still picture the difference is small. An animation would reveal it.

![](_assets/griddle-dome-over-butter.jpg)

### Why the deepest cell sets the pace

The solver advances in small time steps. If a step is too long, neighbouring cells overshoot each other and the solution oscillates with growing amplitude. For surface tension the longest stable step is

$$
\Delta t = 0.13\,\frac{3\mu\,\Delta x^4}{\sigma h^3}
$$

For the syrup in this scene and cells 1.25 mm wide, that is 14.5 ms at a depth of 0.9 mm and 1.0 ms at 2.2 mm. One deep cell would make the calculation 15 times slower for all of them. The solver therefore treats film deeper than 0.9 mm as if it were 0.9 mm deep when it computes the flow. For tension this is harmless.

For gravity it is not. On an upright side the flow per metre is $\rho g h^3 / 3\mu$. With the depth limited to 0.9 mm, a ribbon 10 mm wide can carry at most about 0.06 ml per second, while the stream delivers about 0.7 ml. The excess accumulated. A test with a cylinder made this measurable: 16 mm of syrup stood on a side where theory predicts an average of 1.1 mm.

The few deep cells now receive additional small steps of their own, in which they move by their true depth. The same test gives at most 2.0 mm.

### Exchange between two cells

These additional steps soon used 46% of the solver's time. They were as short as the deepest cell required, and there was an exact result that made this unnecessary.

Consider two cells whose surfaces differ in height by $d$. The flow is proportional to $d$, and it reduces $d$. The difference therefore decays exponentially, and in a step of any length the amount that crosses is

$$
Q = K\,d\,\Delta t\;\frac{1 - e^{-z}}{z}, \qquad z = K\,\Delta t\left(\frac{1}{A_1} + \frac{1}{A_2}\right)
$$

on level ground, where $K$ is the conductance between the cells and $A_1$, $A_2$ are their areas. The plain method uses $Q = K d\,\Delta t$, which exceeds the correct amount when the step is long. With the exact factor two cells can only approach the same height and never pass it. A cell exchanges with several neighbours in turn, so the whole update is still an approximation, but steps three times as long gave the same volumes to within 2% on every cake that holds more than 1 ml. The film for ten cakes now takes 11.4 s instead of 16.4 s.

### Letting the surface come to rest

The first film copied every bump of the cake below it. A window reflected in it broke into ragged splinters. Real syrup does this less, because surface tension flattens short waves. For a wave of length $\lambda$ the time constant is

$$
\tau = \frac{3\mu}{\sigma h^3 (2\pi/\lambda)^4}
$$

With half a millimetre of this syrup, a wave of 7 mm decays in 0.4 s and one of 14 mm in 6.6 s. Both are short compared with the 52 s of pouring. The solver could not show this, because it uses a deliberately smoothed curvature of the cake to keep the film from tearing. Giving it the true curvature made the picture worse: at a cell size of 1.25 mm the measured curvature is mostly noise.

The solution is a separate step at the end. Syrup moves from convex to concave places until the curvature of the combined surface, cake and film together, is even. What leaves one cell enters another, so the amount is preserved. In a test the step removes 7 mm waves completely under 0.6 mm of syrup and leaves 67% of them under 0.14 mm. Waves of 40 mm remain almost unchanged.

### Fourteen centimetres in one cell

Extending the pouring time produced a column of syrup 14 cm high on the second cake. The map showed the reason. In a gap 0.3 mm high between two cakes, a single cell was open and all of its neighbours were covered. A drop had been assigned to that cell and had no way out.

Such pockets are now closed when the map is made. The first regression test for this passed on the old code as well. Its upper plate lay so low that no cell under it was open, so there were no pockets to find. After the plate had been raised, the old code left 61 of them.

### Checking the film

| Situation | Solver | Theory |
|---|---|---|
| Radius of a spreading puddle after 60 s | 48.4 mm | 46.8 mm |
| The same after 240 s | 57.6 mm | 55.7 mm |
| Depth of a puddle at rest | 1.34 and 1.36 mm | 1.34 mm |
| Film running down a side | at most 2.0 mm | 1.1 mm on average |
| Syrup made or lost in a pile | below 0.2% | none |

The last row had an instructive failure of its own. Pouring is divided into intervals, and a time step that crossed from one interval into the next was assigned entirely to the new one. This created 0.24% additional syrup.

## 7. Approaching a photograph

### Cakes under their own weight

Ten rigid discs do not look like pancakes. Before any syrup flows, every cake is treated as a thin elastic plate whose sag is described by 15 numbers. The energy of the pile has three terms: the weight, the resistance to bending, and the resistance to being pressed into a neighbour. It has a single minimum, which Newton's method finds on the CPU. The 15 numbers then bend the distance function. They are data, so a pile that settles differently needs no new shader.

### Comparing at the same scale

![](_assets/griddle-torn-sides-before-after.jpg)

The scene was developed against a photograph of a similar stack, which is not reproduced here. The most effective change came late. For hours the comparison had been made between whole pictures. When a small part of the photograph and the same part of the render were enlarged side by side, the crumb was plainly wrong: evenly distributed lumps and round orange dots, where the photograph showed a smooth surface with broad folds, shallow pores in groups, and places where a piece had broken away.

The lower half of the figure has these features. They contributed more to the impression of a real cake than the preceding work on the light. The syrup followed without any adjustment, because the film solver reads the same shape and found its way through the new hollows.

### Measured against the photograph

Brightness is given here as the mean of the three colour channels, from 0 to 255:

| Region | Photograph | Render |
|---|---|---|
| Crumb, lit side | 196 | 185 |
| Crumb, middle | 162 | 142 |
| Crumb, shaded side | 119 | 92 |
| Front of the plate | 181 | 180 |
| Marble | 195 | 202 |

The plate and the marble agree well. The crumb is too dark, increasingly so towards the shaded side, probably in part because the new hollows cast shadows. The dome of syrup over the butter is also slightly too red. These differences were left in place when the experiment ended.

A second scene, three griddle cakes seen from above, uses the same film solver. This version is unfinished and has only about a tenth of its intended samples:

![](_assets/griddle-breakfast.jpg)

## 8. Explanations that were wrong

The diary lists many incorrect diagnoses. Placed next to each other, they show a pattern.

| Observation | First explanation | Cause |
|---|---|---|
| Specks in the close-up | Noisy light | Too few samples, hidden by a faulty report |
| A hole in a cake | Missing cells, then wrong signs | One steepness for a whole object |
| Scattering bodies lose 3% | Rays that start inside the body | Mirror share computed for the average surface |
| Ragged reflections | The solver ignores the true curvature | No levelling at the end; the true curvature is noise |
| Levelling fills only 17% of the flutes | The levelling does not work | The test left out the ridges |
| A preset cannot be loaded | The preset is broken | The checking script was broken |

In each case a direct measurement ended the search, and it was usually small: one ray, one ring of cells, one table of counts. In three of the six cases the instrument was at fault and not the program. This is an argument for checking a measurement before explaining it.

Two working rules came out of this and are now part of the repository's instructions:

- **A new test is run against the old code.** Of three new film tests, two proved nothing in their first form, and one of these had passed on both versions.
- **A picture is judged without the noise filter.** The filter removes exactly the fine texture that is under examination.

## 9. Current state and open questions

The workbench, both compilers, both liquid solvers, the path tracer and 68 example scenes exist and run. All tests pass at commit `ca4d732`: 75 for the renderer, the particle liquids and the workbench, and 31 for the compiler, the scene language, settling and the syrup film. The work is on the branch `griddle-workbench` and has not been merged.

The known limits are these:

- **Threads and domes are formulas.** A thread of syrup could be simulated as a line with a varying radius. This would be needed for animation.
- **The film takes 11 s for ten cakes.** It runs on one CPU thread, and changing the amount of syrup repeats the calculation.
- **A sampled shape can miss detail.** The search for surfaces examines 27 places per cell. Something thinner than their spacing could be overlooked.
- **The breakfast scene takes 2.3 s per sample**, three times as long as the stack at the same number of pixels. The reason is unknown.
- **The particle solver leaves loose puddles.** In one scene the drawn liquid occupies 2.8 times the volume its particles represent.
- **Nothing checks the types.** The source is TypeScript, but Node only removes the annotations.

## Key points

- Separating the structure of a kernel from its numbers makes sliders immediate. It also obliges the author to put every value that influences the code into the cache key.
- A bound that holds for a whole object is determined by its worst place. Bounds per block, and gaps between cells that need no bound, confine a defect to where it occurs.
- Shader text cost time in our measurements even where it was seldom executed. Removing rarely needed code can matter more than evaluating it less often.
- Known answers are the strongest tests: a white room, a puddle with an exact solution, a second method for the same light. Each covers only the cases that were placed in it.
- For a thin film, depth is the only unknown and flow grows with its cube. A numerical limit on depth is acceptable for tension and wrong for gravity.
- Comparing an enlarged detail with the same detail in a photograph reveals what comparing whole pictures conceals.

## Where things are

Paths are relative to `griddle/` in the repository.

| Subject | File |
|---|---|
| Reading captured variables | `src/lang/instrument.ts` |
| The kernel compiler | `src/lang/front.ts`, `ir.ts`, `passes.ts`, `program.ts` |
| Derivatives and bounds | `src/lang/grad.ts`, `bounds.ts` |
| Blocks along surfaces | `src/render/bake.ts` |
| Rays, light and photons | `src/render/kernel.ts` |
| The particle solver's equations and compiler | `src/sweep/mpm.ts`, `nest.ts`, `wgsl.ts` |
| The syrup film | `src/api/drench.ts` |
| Cakes, butter and hanging syrup | `src/api/pantry.ts` |
| Settling under gravity | `src/api/settle.ts` |
| The stack in the picture | `presets/scene-dark.scene.js` |

The ticket folder `2026/12/21/GRIDDLE-001--…/` contains an implementation guide for new contributors, a design document for the sweep IR, and two diaries. To open the workbench, run `npm install` and `node scripts/build.mjs --serve` in `griddle/`, then open `http://127.0.0.1:8137/` in Chrome.

Parts of the design were adapted from earlier work. The workbench layout and many scene ideas come from Candela, the path tracer in [go-go-golems/jig](https://github.com/go-go-golems/jig). The technique of running a function on IR values comes from ctk-fx. Related reports in this vault: [[PROJECT REPORT - jigcad - Architecture of a Browser CAD Workbench, from Script to Agent]].
