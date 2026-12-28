---
title: 'LUMA-015: What one eye can tell us about the other'
aliases:
- LUMA-015
- Stereo rendering cost in Worlds
tags:
- project
- webgl
- stereoscopy
- rendering
- performance
status: active
type: project
created: '2026-12-28'
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# What one eye can tell us about the other

Consider a view at the entrance to an Understorey floor where a column hides part of the wall behind it. Move the camera a few centimetres to the right. The column now covers a different strip of the wall. Some of the wall visible in the second picture was absent from the first.

The Linux viewer for VITURE Luma Ultra glasses makes exactly this change of camera position when it draws the second eye. With the standard setting, the two camera centres are 63 millimetres apart. The viewer stores the first picture and a grid of 160 by 100 cells. At the grid vertices it records inverse depth, the reciprocal of forward distance. It uses those samples to estimate where the visible surfaces belong in the second picture. One cell can cross a boundary between a column and the wall. How much of a second rendering can it avoid? How would we detect the missing wall?

In this experiment we can answer the first question by counting draws and timing the work. We can approach the second by drawing the right eye independently for comparison. We will use these two observations separately throughout the chapter. A reduction in time says nothing by itself about the correctness of the picture.

> [!summary]
> The experimental `reuse` setting draws the world once per stereo pair. For each eye the graphics chip still moves the grid to match that eye’s current camera, samples the saved colour picture and draws the foreground. The ordinary visit continues to draw both views independently. Use it to examine fine detail, nearby objects and reflections.
>
> We timed one operation from the start of a simulation step through both eye jobs, display and a blocking pixel read. At four entrances the combined setting reduced that total time by 25–41%. Those figures compare the means of two trial medians per setting. They measure rendering work in Chrome. We have no measurements of headset refresh rate or wearer comfort.

## Which program are we measuring?

*Programs that write worlds* is a textbook whose examples construct scenes in JavaScript. The same family of libraries supports two games. Understorey generates floors with routes through a building. Ninety-Nine generates places called nights. A particular floor or night can be selected by its code. A *visit* runs a selected example, floor or night inside the Luma viewer. The viewer supplies walking controls, a camera, a journal and the display loop.

The [[PROJECT REPORT - LUMA-011 - How Worlds renders a textbook scene for two eyes|earlier integration report]] describes how to open the book and enter a scene. Here we start with the visits that already worked at commit `a535499`. Their viewer already adjusted resolution, scheduled updates across refreshes and corrected an earlier image for head motion. The two eyes already shared shadow and exposure work and a visibility test that covered both cameras. Our control includes all of that work.

The viewer supports eleven installed book examples and both game engines. We time four starting views. The estimates apply to those views on one machine. The original book editor and standalone browser games have their own display loops. Changing a visit setting leaves them alone.

### Open a control and an experiment

From the repository root, with the pinned December 25 archive in `~/Downloads/worlds-workspace.zip`, install the dependencies and build the collection. The build writes the viewer twice, once under `worlds/web` for the glasses bridge and once under `worlds/collection/ready/walk` for the reader.

```sh
cd worlds
pnpm install --frozen-lockfile
pnpm collection
pnpm reader
```

Open [the valley in a mouse window](http://127.0.0.1:8080/walk/visit.html?scene=valley28-4&mouse=1&tune=base) and walk forward with W. Change `base` to `motion` in the address and reload. The visitor continues to walk at the same speed. A distant animal may now keep its previous visible pose for several updates. A mouse window draws one view, so switching to `reuse` alone has no second draw to save.

To exercise the stereo path, run `./luma.sh --understorey --tune=reuse --sim` in a second terminal in `worlds`. The bridge supplies a simulated head pose. Omit `--sim` for the glasses. The URL parameter `tune` and launcher option `--tune` select the same experiment. `base` is the control, `fast` enables all four changes and the four individual settings isolate their contributions. The name `fast` identifies the combination. Its cost has to be measured for each scene.

## A simulated moment, a pair and a refresh

A stage is the object that maintains the visible scene and renders a camera view. A *step* advances the state of the world. A *pair* holds the pictures and camera information for one such state. A *refresh* is an opportunity to present the latest complete pair to the browser. These are three different events.

Consider the case where each refresh has time for one scheduled job. During the first refresh, the program steps the world. During the second it renders the left eye. The old pair is still available for display. During the third, the program finishes the right job and publishes the pending pair. The display can now use it. The scheduler can group jobs when there is enough time. Their order is the important property. Once published, a pair can supply several refreshes. Each refresh uses the latest head pose, even while the next pair is under construction.

```mermaid
flowchart TD
    A["Step the world once"] --> B["Hold the pose and draw the left eye"]
    B --> C{"Source for the right eye"}
    C -->|Independent| D["Draw the right eye"]
    C -->|Reuse| E["Keep the left source for both eyes"]
    D --> F["Publish the pending pair"]
    E --> F
    F --> G["Latest complete pair"]
    H["Current head pose at each refresh"] --> I["Project each destination eye"]
    G --> I
    I --> J["Draw menus and labels per eye"]
    style G fill:#d8eee2,color:#153923
```

Read the upper part once per simulated moment. Read the lower part every time the browser presents an image. While a new pair is being prepared, the lower part can run several times with the previous pair and different head poses.

`worlds/luma/turns.ts` selects the jobs. In `worlds/luma/world.ts`, `toil` dispatches a job and `show` presents the result. The implementation keeps the right job even in reuse mode. It still publishes the new pair. Omitting the job without moving publication would leave the viewer showing the previous moment.

The two slots in `stage.pairs` are important for a second reason. Imagine that we switch from independent rendering to reuse after drawing the left eye. The right target in a reused pair may still contain a much older view. Reading the current setting at presentation time could make that old texture visible. Instead, `world(0)` records `borrowed` on the pending pair. Both the right job and the display consult that record. The test deliberately changes the setting between jobs even though normal users select it on page load.

## Projecting a visible point into the other eye

Suppose a point has camera coordinates `(X, Y, −z)` for the source eye, with positive forward depth `z`. Divide by `z` to obtain a direction `r = (X/z, Y/z, −1)`. The point is `z r`. Let `Q` rotate vectors from the source camera axes into the destination axes. Let `t` be the source camera centre measured from the destination centre in those destination axes. Then the destination coordinates are

$$
P = Q(zr) + t.
$$

Perspective projection divides horizontal and vertical coordinates by forward depth. Multiplying all three coordinates by the same positive factor leaves those ratios unchanged. Divide the expression by `z` and we can project

$$
P/z = Qr + (1/z)t.
$$

This is the calculation in the vertex shader constructed by `worlds/luma/binocular.js`. The function `carry` supplies the rotation and translation. A stored grid supplies inverse depth. Each vertex of the grid gets a new position, and the triangles between vertices carry the colour texture to the new image.

For a stationary head looking straight ahead the source is to the left of the destination, so the horizontal translation is −0.063 m. At one metre the contribution is −0.063. At four metres it is −0.01575. Those are dimensionless coordinates before the lens transform. The viewer offsets its two projections to align at four metres. A fixed horizontal shift of the whole picture could reproduce the displacement for only one depth.

The implementation samples a grid with 160 by 100 cells. A cell spans about six display pixels in each direction in the 960 by 600 eye used here. A single cell may contain a nearby column and a distant wall. Interpolating the corner positions can stretch the image across that depth change. Even a grid with one vertex per pixel could not recover wall colour hidden in the source. A reflection introduces another discrepancy because the colour itself can depend on viewing direction.

```text
for each destination eye i
    source = published.sides[0 if published.borrowed else i]
    destination = eye at the current head pose with offset for i
    compute rotation and translation from source to destination
    project source colour with its depth grid and the lens of i
    draw the foreground with the camera of i
```

The program separates two kinds of translation. A wearer can disable correction for head translation. Even then, a left source used for the right eye needs a horizontal offset of minus the eye separation. Setting the entire translation to zero in this case would erase the depth-dependent part of the stereo effect. The foreground camera still uses the destination offset, which keeps a menu or a photograph frame independent of errors in the background grid.

## Three changes that also work in a mouse window

Reducing the number of scene draws helps only when there are two eyes. To understand the other choices, follow one step from a changing object to its final colour. An animal has to be posed, a surface has to be shaded, and the illuminated image may be filtered before it is displayed. These operations have different costs and different opportunities for approximation.

### How often must an object change pose?

A single animal can have hundreds of parts. A program may evaluate new positions for many of them without changing the collision or movement rules of the animal itself. In the imported stage, the session advances before the renderer rebuilds the set of objects whose visible transforms must be refreshed.

The `motion` experiment changes the latter decision. The first update is complete. On subsequent updates the stage classifies a branch of the object hierarchy using its horizontal distance and direction from the last held camera. The *owner* is the highest node in that branch immediately below the root. All the parts belonging to that branch use the owner's classification. Otherwise a leg could take one step while the body remained at its previous position.

| Owner location | Interval in simulation steps |
| --- | ---: |
| Within 9 m in any direction | 1 |
| Inside the forward cone and nearer than 14 m | 1 |
| Inside the cone from 14 m to less than 26 m | 2 |
| Inside the cone at or beyond 26 m | 4 |
| Outside the cone at or beyond 9 m | 6 |

These are the existing local viewer's settings. The forward test compares the dot product of the horizontal direction vectors with half the product of their lengths. For nonzero vectors that is a test for an angle smaller than 60 degrees. This is a cheap direction estimate. It has no information about walls that occlude an object.

Each owner gets an integer phase when first encountered. On step `s` the stage updates the owner if `(s + phase) mod interval` is zero. An owner with phase 1 in the four-step band updates on steps 3, 7 and 11. When that owner enters the nearest band the interval becomes one and the next evaluation runs immediately. It reads the current absolute time. Skipped poses are never replayed.

The function `rests(stage, node)` in `worlds/luma/detail.js` caches this answer on the owner for the current step. The importer applies the decision when it filters acting nodes and when it evaluates moving nodes. The session, visitor input and collision logic continue to run. During a quick turn the camera used for classification may be one step behind. A moving object may also appear to jump between poses. Count deferred evaluations as well as elapsed time to determine whether this policy actually ran.

### What does a noise texture replace?

Procedural noise gives a repeatable, smoothly varying value to a surface position. For a two-dimensional position, the original shader identifies the four corners of its unit square. It hashes their integer coordinates into four values, smooths each fractional coordinate with `f²(3 − 2f)` and interpolates the results across the square.

The `noise` experiment computes a 256 by 256 table once with the local viewer's hash. Each entry is one half-precision value, so the data occupies 131,072 bytes before driver overhead. The shader still computes the smoothed fractional coordinates. It adds half a texel to address the centres of entries and asks the hardware to interpolate the four neighbours with one filtered lookup.

Two changes can be visible. A shift of 256 units along either input axis repeats the same table entries. The material sets the scale of these coordinates, so the distance between repeats in metres depends on the surface. A large expanse of ground may show a repeating pattern. Also, JavaScript arithmetic followed by half-precision storage can give different values from the original shader arithmetic. A pattern on a leaf may change, especially where the material discards a pixel based on a threshold. Evaluating fewer arithmetic instructions trades against texture access. A timing comparison must include the materials used by the actual scene.

`worlds/collection/import.py` installs the substitution where each product defines its shader source. It adds the sampler before the stage copies its common uniforms into the water material. A uniform is a value supplied to the shader for a draw. Adding the texture to just one material after construction could leave other materials sampling an unbound texture. `worlds/build.mjs` emits the shared code as `options.js`, which the three generated stage modules import. Rebuild from the pinned archive whenever changing the installer. Hand edits in `web/build/visits` disappear on the next build.

### How much blur is necessary?

The stage extracts bright regions into a texture called `B.a`. One horizontal blur reads it and writes `B.b`. One vertical blur reads `B.b` and writes `B.a`. A complete pair of operations therefore returns the result to the texture expected by later passes.

The original glow filter executes this sequence twice, with factors 1 and 2.2 times the spread clamped to at least one. The `post` experiment keeps the larger factor and both directions. It removes two draws at the glow buffer's resolution per rendered eye when glow is enabled. A halo can change shape because the larger blur no longer receives the output of the smaller blur. The separate light shaft filter, outlines, final print and exposure computation still run. A scene dominated by geometry may show little timing change.

## Measuring a repeatable amount of work

Start with a fixed amount of work because automatic resolution and the scheduler can spend a saving on a sharper picture. `worlds/test/visit-cost.mjs` opens Chrome on an Intel Iris Xe through ANGLE and Mesa. It waits for the first completed pair, stops the normal refresh loop and hides the foreground. The display is 1920 by 600, with a 960 by 600 destination for each eye. Internal scale is fixed at 0.6, the viewer's initial choice. The renderer adds a margin for head motion before allocating its targets.

Four warm-up pairs exercise the periodic sun update. The timed sequence contains 24 steps. Twelve is the smallest number divisible by each of 1, 2, 4 and 6, so the sequence covers two complete animation periods. Each step advances simulated time by 50 milliseconds, the step length of the simple three-refresh schedule at 60 Hz. The camera turns through one sinusoidal cycle with an amplitude of 0.035 radians, about two degrees, following the earlier image experiment. The visitor remains at the entrance.

```text
start timer
advance the land and stage
record step time
hold the camera and execute both eye jobs
present the completed pair
read one pixel from the display
record elapsed time
```

Reading a pixel forces the browser to return a value from the completed rendering. It adds synchronization and changes how much work the processor and graphics chip can overlap. The elapsed time includes that wait. It excludes page construction, user input, audio and the work of the normal refresh scheduler. In particular, dividing 1,000 by this time would give a misleading prediction of the refresh rate in the glasses.

A trial reports the thirteenth smallest of 24 measurements, the upper median. Each setting runs once in the order shown below and once in reverse order on a fresh page. The two control runs bracket the others. For each comparison check the range of the two medians against the control range. Overlap makes the result inconclusive. Disjoint ranges indicate the direction seen here. With only two trials there is no basis for a confidence interval, and a warm graphics chip or changing processor frequency can affect neighbouring trials.

Each cell gives two trial medians in milliseconds, forward order first. The valley is `valley28-4`, the garden is `garden-3`, and the two games use Understorey Floor 1 and Ninety-Nine Night 1. Lower values mean less time for the same scheduled work.

| Setting | Valley | Garden | Floor 1 | Night 1 |
|---|---:|---:|---:|---:|
| base | 24.6 / 29.2 | 60.9 / 77.5 | 56.8 / 59.8 | 26.8 / 32.8 |
| noise | 26.6 / 27.1 | 52.3 / 51.6 | 60.3 / 55.4 | 23.8 / 29.6 |
| motion | 28.2 / 27.7 | 50.6 / 52.0 | 66.6 / 52.5 | 29.7 / 31.6 |
| post | 28.4 / 27.8 | 56.2 / 67.0 | 53.9 / 59.6 | 36.9 / 30.3 |
| reuse | 15.3 / 17.0 | 42.9 / 44.7 | 39.8 / 37.9 | 25.5 / 26.2 |
| fast | 15.5 / 17.4 | 41.8 / 39.9 | 40.4 / 36.7 | 20.6 / 23.9 |

To obtain one descriptive number per comparison, average each pair of medians. In the valley, the control gives (24.6 + 29.2) / 2 = 26.90 ms. The combined setting gives (15.5 + 17.4) / 2 = 16.45 ms. The reduction is (26.90 − 16.45) / 26.90, or 38.8%. The same calculation gives 41.0% for the garden, 33.9% for Floor 1 and 25.3% for Night 1. The range comparison uses the individual medians before averaging.

Only `reuse` and `fast` were consistently below the control range in all four arrivals. The difference between these two settings is itself instructive. On Floor 1 the ranges overlap almost completely. In the garden and on Night 1 both combined trials were faster than either reuse trial. In the valley there is no clear winner between them.

One negative observation deserves attention. On Night 1 the two glow-only trials averaged 33.6 ms against 29.8 ms for the control, an increase of 12.8%. The ranges overlap, so the experiment establishes neither a reliable slowdown nor a saving. Reducing the number of filter passes alone is insufficient evidence for changing the default. Keeping all four experiments selectable preserves a way to distinguish a colour change from an animation or projection problem.

### Why counting skipped work matters

The valley has 143 moving entries at measurement time. Across 24 steps the motion setting deferred 2,574 evaluations. That is three quarters of 3,432 opportunities. Yet the total elapsed medians of 28.2 and 27.7 ms both fall inside the control range. This is a case where a large change in a local operation count fails to establish an improvement in total time.

The garden deferred only 574 evaluations. Its step medians went from 9.4 and 12.5 ms to 4.0 and 4.6 ms. A count of entries gives each entry the same weight. Updating a large hierarchy can cost more than updating a small one, and the step also includes unrelated work. The measurements identify where to investigate further. They do not assign a cost to a particular animal.

The draw count is easier to interpret. Over 24 samples the independent path invoked the stage draw 48 times. Reuse invoked it 24 times. Both paths still ran 24 simulation steps and presented 48 destination views. Combining the four settings cannot be analysed by adding their individual percentage reductions. For example, once the right scene draw disappears, its glow filter has already disappeared with it.

## How much does the right image change?

A flat duplicate is a useful control for the image test. It has all the colours of the left view with none of the displacement. If the projected view has less error against the independent right image, we have evidence that the displacement is useful in this view.

After the timed work, `compareEyes` in `worlds/test/visit-cost.mjs` holds one head pose, draws two complete independent views and reads the display. Then it changes the source selection on that same published pair and presents it again without stepping or redrawing the world. This keeps the lamp, exposure, animation and left texture fixed. In a second part of the test, the normal reuse switch controls publication.

For each pixel, take the absolute difference in red, green and blue between the candidate and the independent right image. Add those differences over the entire eye and divide by three times the number of pixels. An error of 1 means a difference averaging one code value per channel on the 0 to 255 scale. Errors of opposite sign cannot cancel.

| Arrival | Flat duplicate | Depth projection |
|---|---:|---:|
| Valley | 18.94 | 4.39 |
| Garden | 11.10 | 2.97 |
| Floor 1 | 12.44 | 3.32 |
| Night 1 | 5.16 | 1.57 |

At the entrance to Floor 1, using the depth grid reduced the average error from 12.44 to 3.32. The remaining difference is precisely why `reuse` stays optional. All four projected right views differed from the left, while the left view stayed byte-identical in RGB when the source selection changed.

As a separate control, the test sets eye separation and optical offsets to zero. The display then receives equal lens, rotation and translation values for both destinations. An initial test of exact equality across the two display halves failed. The largest observed mean RGB difference at zero separation was 0.00021 in the valley. The two halves have different viewport origins. Even with matching geometry inputs we observed a small residual difference whose exact cause remains unresolved. We therefore check the projection inputs for exact equality and require mean pixel error below a single 8-bit code value. This bound on the mean allows individual pixels to differ by more than one.

With head translation correction disabled at normal separation, the right projection retained a horizontal translation of −0.063 m. The foreground camera finished 0.0315 m to the right of the head centre. These are checks on the camera transforms. They cannot establish visual comfort.

The figure below uses the valley at the end of the same sequence. Read across the top row to compare the independently drawn left and right images. The bottom left shows the right view reconstructed from the left. At bottom right, each colour channel shows the absolute difference between that reconstruction and the independent right image, without amplification.

![Valley stereo source views, projected right view and absolute colour error](_assets/luma-015-valley28-4.png)

*The hanging structure near the upper right of the scene and the branches at the centre leave distinct traces in the error image. Much of the sky is nearly black there. The capture returned the same mean error of 4.39 as the valley trial.*

This measure weights every pixel equally. A doubled edge on a narrow post may occupy only a small part of the frame. A low average error can coexist with a conspicuous defect at that post. It also tells us little about the stability of the edge during motion or how the two eyes combine the pictures.

## Reproducing the evidence

The library selector and the measured trials are in `e59e726`. The implementation is split across `6cb9d40` for the stage changes and `8fd001c` for stereo reuse and the browser probes. The ticket lives in `ttmp/2026/12/28/LUMA-015--measure-and-optimize-the-worlds-visits-renderer`. Its `various/matrix.txt` contains the individual elapsed samples, step medians, draw counts, deferred evaluations, browser renderer and page preparation times. `various/quality.txt` records a separate image run. From the repository root, run `python3 ttmp/2026/12/28/LUMA-015--*/scripts/results.py` to recompute the comparison.

To collect new observations, use a Chrome installation with hardware WebGL support. The test resolves a local Playwright dependency from `worlds`. With the collection built, serve the bridge web directory on loopback. This experiment needs no tracker. If you already have the benchmark server running, reuse it. Otherwise start it in a separate terminal from the client.

```sh
cd worlds
python3 -m http.server 8251 --bind 127.0.0.1 --directory web
```

In another terminal run the following from `worlds`. The first command restricts the experiment to the valley. Omit the final scene name to use all four arrivals. The second command checks just the reuse setting, including its image comparison.

```sh
node test/visit-cost.mjs base,noise,motion,post,reuse,fast,fast,reuse,post,motion,noise,base valley28-4
node test/visit-cost.mjs reuse
```

To regenerate the four-panel figure, run `node test/visit-cost.mjs reuse valley28-4 --figure=/tmp`. The last argument names an existing output directory. Open `/tmp/luma-015-valley28-4.png` to inspect the result at full size.

For functional checks, run `pnpm test` and `pnpm test:eyes`, then `node test/visit-journal.mjs` and `node test/visit-journal.mjs fast`. Both simulated bridge runs saved a note, moved to a new example and restored the original position through the journal with the selected rendering setting intact. The original local landscapes passed their eye checks. The main collection test, `pnpm test:collection`, covers the library links, the installed book examples, map controls, pickups and mouse photography. All 23 cases passed, including mouse photography, a pickup with `fast` and map access in both tuned games.

## A check at the next column

For a manual check, start the bridge with `./luma.sh --understorey` from `worlds` and leave the reader running. With the bridge running, open the library on port 8080. Select **Original** under **Rendering** and open the Understorey **Glasses** link. Repeat with **Reproject the right eye** at the same starting point. Approach a column with a patterned wall behind it. Stop and turn slowly. Compare the right image at the edge where the wall becomes visible. The near edge should move relative to the distant wall in both modes. With reuse, look for a stretched strip or a change in the reflection as the edge moves.

If the difference is hard to see, move closer to the column. The separation term varies with inverse depth. The test can reveal where the approximation fails in a particular scene. Establishing whether a wearer can use it comfortably for an entire visit still requires a session on the intended display.
