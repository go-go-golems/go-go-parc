---
title: 'LUMA-011: How Worlds renders a textbook scene for two eyes'
aliases:
- LUMA-011
- Worlds and the Luma viewer
tags:
- project
- webgl
- stereoscopy
- rendering
- performance
status: active
type: project
created: '2026-12-27'
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# How Worlds renders a textbook scene for two eyes

Open chapter 28 of *Programs that write worlds* and choose the walk called `valley28-4`. You can stand in a valley made with plants and structures from a game called Understorey. Now open the Understorey mouse walk from the collection. You arrive at the entrance to a generated floor, with a hand lamp, a map and paths you can follow. Both views use the same walking controls. Why does G open a map in only one of them?

The game generates a network of routes and records which sections you walk. Its map combines those records. The chapter borrows plants and structures from the game without running its route generator. Drawing the valley from another angle cannot supply the missing records.

Three JavaScript applications supply the content. This report calls each one a *product*. The book supplies individual scene programs. Understorey generates numbered floors of a building. Ninety-Nine generates numbered places called *nights*. Selecting Night 2 changes which place the program builds. Changing the hour within that place is a separate operation.

A *visit* opens one of these places in the Linux viewer for VITURE Luma Ultra glasses. The viewer loads the chosen product’s JavaScript modules and takes responsibility for the visitor’s motion and the display. In a mouse visit the viewer draws one camera view. In glasses mode it draws two views of the same simulated moment and adjusts them as the head moves.

> [!summary]
> The local collection includes the complete 28-chapter reader and both browser games. Eleven selected examples and generated floors and nights also run in the Luma viewer. These visits support a mouse or a tracked stereo display.
>
> In a controlled rotation test on three imported scenes, correcting an existing picture for the newer head direction reduced mean absolute RGB error by 70–78%. We have no matched measurement of how much faster the integrated viewer runs than the originals.

This report describes the December 27 working tree of `/home/manuel/code/wesen/2026-12-17--luma-linux`. The checkout started from `9cc68f3`. That commit alone does not contain the integration. The implementation records are LUMA-011 through LUMA-014. The earlier [[PROJECT REPORT - LUMA-010 - One program for the glasses and for a web page|report on the window and glasses builds]] explains how the original two local walks came to share their controls.

## What one line of the book specifies

A scene program can describe a place without specifying the positions of all the things in it. The author supplies rules that produce instances. An instance is one occurrence of a part, with a transform that places it in the scene. The compiler expands the rules into a graph of these occurrences. The renderer later decides which ones contribute to a picture.

Here is the entire call in `source/book/src/demos/valley28-4.js` in the December 25 archive.

```js
show(bare.valley().in(understorey))
```

The valley specifies roles. The argument to `in` supplies a set of parts that can play them. The source comment says “The plants, tanks and trees of another world, in the same valley.” The identifier `understorey` in that expression supplies the appearance of things. Nothing in the expression selects a floor number, plans a route through a building or creates a record of where a visitor has walked.

This explains a useful result from the first investigation. Running this program with the book’s compiler produced **417 graph occurrences**. Running the Understorey generator with seed 1 produced **48 ways, 33 wonders and 32 finds**. A way describes a route, a wonder is a named destination and a find is something to discover. You cannot subtract these figures from 417. One experiment counted placed parts. The other counted objects in a game’s description of a place.

The distinction becomes observable when the visitor presses G. A map needs the routes and a history of the visitor’s positions. A list of visible triangles would make a poor substitute. Much of a route may be behind walls, and two paths that overlap in a top view may pass on different floors. The visit retains the game’s world description alongside the graph that the renderer uses.

### The simple replacement experiment

The Linux project began with an earlier copy of the book’s engine. The simplest way to obtain the new chapters would have been to replace the old library and keep the display code. Two experiments tested opposite directions of that change.

First, we asked the local library to run the new source programs. For each successful compilation, the experiment visited the graph in order and fed the instance name and matrix into a SHA-256 digest. A matrix here is the array of numbers specifying the placement of an instance. The experiment ran before the session advanced any behavior. The essential part of `LUMA-011/scripts/02-scenes.mjs` is short.

```js
graph.each(c => {
  n++
  hash.update(JSON.stringify([c.name, Array.from(c.matrix)]))
})
```

A matching count alone would allow every tree to move. Including the matrices detects that change. The digest still omits materials, sound, simulation state and the final pixels. These omissions are useful when isolating placement from rendering.

| Example | Earlier local engine | December book engine |
|---|---|---|
| `basin-4` | 1,962, matching digest | 1,962 |
| `garden-3` | 16,283, matching digest | 16,283 |
| `garden23-1` | 1,316, matching digest | 1,316 |
| `valley` | 6,634, matching digest | 6,634 |
| `brook24-1` | `part() has no .voice` | 1,009 |
| `first25-1` | `visit is not a function` | 135 |
| `storey26-1` | `deck is not defined` | 2,460 |
| `chair28-1` | `reed is not defined` | 503 |
| `valley28-4` | `bare is not defined` | 417 |

The same four old source files were present byte for byte in the archive. Their placement results made them useful controls. The five failures occurred before a picture could be drawn. Changing the graphics settings would have no effect on a missing `deck` binding. The new engine and the way it loads names used by the book were both part of the input to the successful runs.

Next, we tried to build the existing display code against each incoming library. In all three cases the bundler stopped at imports of `hidden` and `torn` in `worlds/luma/eyes.js`. These are implementation details of the local stage, the object that manages cameras, materials and drawing. They let the fork treat some rendering work differently for the two eyes. A library can successfully compile all the old examples and still lack the facilities the viewer needs to draw them.

There were just two locally changed library files relative to the recorded import at `b84a28a`, namely `press.js` and `stage.js`. A trial three-way merge against the book found nine conflicts in `stage.js` alone. They included shader outputs, shadow handling and drawing. Across all three incoming libraries, 232 paths were common and only 134 had identical contents. A common filename gave little assurance that two implementations made the same decisions.

The original guide proposed reconciling the engines in stages. The delivered implementation shares a smaller part of the system. Each product keeps the code that interprets its programs. Each product supplies a stage that can draw the current scene from a specified camera. The viewer chooses the two camera positions, schedules the two drawings and stores their results in separate images. It adjusts the last completed pair for the latest head position and orientation. These operations can be shared even when two stages use different materials or simulation rules. This decision preserved the existing local walks and let the new chapters use their own language. It also left some of the fork’s optimizations specific to the old engine.

## Which program opens when you follow a link?

There are two ways to use the imported material. To edit a listing or play through a whole game, open the supplied browser application. To take a listing or a generated floor into the glasses, open a visit. Each visit runs in its own browser document.

The distinction matters even on an ordinary laptop. The library’s **Take the lift** link opens the supplied Understorey game. The **Mouse** link beside Understorey opens the walking view. The second page uses the new display loop and the Luma journal. The first has the game’s own story, progression, tools and saves. Comparing their frame rates without accounting for those differences would compare different work.

```mermaid
flowchart TD
  Z[Verified December archive] --> R[Ready browser releases]
  Z --> S[Product source modules]
  R --> B[Book with added chapter links]
  R --> G[Full browser games]
  B --> M[Mouse visit]
  S --> V[Product selected for this document]
  V --> M
  V --> H[Glasses visit]
  L[Local walking and display code] --> M
  L --> H
  L --> O[Single file with original landscapes]
```

*Figure 1. The book links into the mouse viewer. Both viewing modes load product source modules independently of the supplied game pages.*

The installer `worlds/collection/import.py` checks the archive digest before reading the programs. It copies the ready applications and inserts links into eight chapters. Separately, it installs the three source libraries under `worlds/web/build/visits/`. The chapter table associates eleven names with their chapter numbers. The installer copies just those listings from the 607 JavaScript files in the book’s demo directory. A chapter can contain more than one listing.

The browser build has two entry points, `world.js` and `visits.js`. Both resolve Three.js to the same module URL. Three supplies the scene objects, cameras, matrices and WebGL renderer. With one module instance, objects constructed by a product and those created by the display code share the same class definitions. The offline build still embeds Three in a single HTML file for the original landscapes. The new collection needs an HTTP server for the additional modules.

### From a chapter link to a running scene

Take the relative address `walk/visit.html?scene=valley28-4&mouse=1` on the reader server. The HTML selects a visit and enables the window controls. The code in `world.ts` creates a `Pilot`, which maintains the visitor’s position and orientation. It asks `visit(params, pilot)` in `visits.js` to construct the selected world. A session advances the rules for the placed parts as time passes. The following pseudocode names the callback supplied to the book `recordShow` to distinguish it from the stage method. It omits loading messages and optional compiler arguments.

```text
choose book when product is absent
load that product's engine and initialize its compiler
look up scene in the installed chapter table
read the named source
find and load the extra bindings needed by this listing
evaluate it with those bindings and show = recordShow
    recordShow stores the part, the place and any options
compile the part using the seed, ground and habitat of the place
construct a stage and a session for that graph
stage.show(graph) prepares scene objects for the cameras
return a walkable land and its starting position
```

There are two operations named `show` here. The function passed to the source records the author’s request. The later call `stage.show(graph)` puts an already compiled graph on a stage. The listing can successfully record its request and still fail during compilation. Even a prepared stage has yet to produce a pixel. The viewer later requests an eye image with `stage.world(i)`. That is why a compiler test and a browser test answer different questions.

The example program executes as JavaScript. The loader uses `later.missing` and `later.fetched` to obtain extra definitions, then binds the exported names, the late definitions and `show` with `new Function`. A lexical block permits the example to declare local names. This is execution of trusted installed code. The chapter table limits which file a query can select. It does not isolate JavaScript or make arbitrary editor input safe. The editor stays in the supplied book, away from the bridge that can save journal files.

A visit offers the existing viewer a `Realm` with one current land. A land supplies a stage, ground, a start, points of interest and a time step. Within the original six landscapes the viewer can switch lands in the same document. Switching imported visits navigates to a new document. That avoids retaining two products’ module state, workers and audio objects together. It also means the next visit must initialize its engine and graphics programs again. A fast steady walk can still have a long wait between visits.

## What changes when the visitor takes one step?

Suppose the visitor moves toward a folded paper boat in `game28-1`. The view changes as the head moves, but the game also has to decide when the boat has been picked up. The session is the part of the engine that advances rules over time. The stage renders the resulting state. That division gives a precise requirement for stereo. If a boat changes from lying on the ground to being carried, both eyes must see it in the same state.

The listing assigns behavior to two roles called `guest` and `trace`. The guest is the participant whose position the rule observes. Each trace is an object that can be taken. The rule asks whether a guest is within 1.4 metres. If so, it sets `taken` to one plus the number already taken. Another rule uses this number to place the object above the guest. The same rules work with different parts in `game28-2`.

In the book the user can direct the guest by clicking. In the walk the guest’s location comes from the visitor. For the two collecting examples, the viewer finds the node for the guest, starts the visitor there and sets `session.guest` from the visitor’s position and heading. The script that tests proximity stays intact. This change affects what the rule observes without rewriting the rule.

The browser test moves directly to `x = −0.6, z = 54.2`, one of the listed locations, and waits for a trace with a truthy `self.taken`. It observed a pickup in both variants. The test does not identify which trace was picked up or verify that all traces were untaken before placement. It does not prove that a person can walk to every collectible, that every object has the correct appearance or that collection state survives reloading.

### A generated floor needs its own movement calculations

A floor has more structure than a terrain height at each horizontal coordinate. A person may be underneath a bridge or standing on it. During a jump the person may be above either surface. The system needs the previous height and the direction of movement to determine the next legal position.

The two game products each provide `floorcode.js`, `ownplan.js`, `wander.js` and `feet.js`. The viewer selects one product before importing these modules. A normal request for `understorey/floor-2` uses the floor parser, obtains the generation options and calls `islandOf(given)`. After `world.prepare` finishes, `Host.make` constructs the graph, session and stage. A separate experiment ran each product’s `atlas` generator in Node to inspect what the planner produced. A grown layer groups generated content. A draw call is a command to the graphics processor to render geometry. One layer may contain many instances, and the camera may see none of them.

| Product and input | Ways | Wonders | Finds | Grown layers | First wonder key |
|---|---:|---:|---:|---:|---|
| Understorey, seed 1 | 48 | 33 | 32 | 404 | `hull` |
| Understorey, seed 2, shape `any` | 21 | 20 | 23 | 295 | `hull` |
| Ninety-Nine, seed 1 | 12 | 18 | 31 | 108 | `train` |
| Ninety-Nine, seed 2, shape `any` | 5 | 12 | 28 | 73 | `train` |

The first wonder key remained `hull` even as the number of ways fell from 48 to 21. Checking only that the hull was present would miss most of that change. The second input changed the seed and supplied a shape option, so this is a check on two requests the product uses. It does not isolate the effect of changing just the seed. To measure rendering cost we need the work that remains after visibility testing.

The visitor starts at the arrival view when one exists. The floor’s designated start supplies the fallback. The first wonder in the table describes content, and its centre need not be a safe place to stand.

Movement crosses a boundary between the local pilot and the product’s `Feet` object. The pilot receives the controls and rotates the requested velocity into world coordinates using the head direction. `Feet.go` integrates that velocity over elapsed time while accounting for the ground, solid objects, water and overhead clearance. The pilot uses the returned horizontal position and smooths the eye height. On a land without this movement method, the pilot retains its earlier constrained stepping algorithm.

```text
on a display refresh
    get desired velocity from keys and heading
    smooth the velocity
    if the ground supplies advance
        feet.go(elapsedSeconds, eastVelocity, southVelocity)
        apply the night corridor displacement if requested
        use feet.x and feet.z as the new body position
    otherwise
        move in short steps constrained by the local land
    approach the current floor height plus eye height
```

The two branches are exclusive. Integrating the displacement in both would apply the movement twice. Even a zero horizontal velocity must reach `Feet.go` because a jump can continue after the visitor releases the keys. The unit test in `worlds/test/input.test.ts` supplies a ground whose alternative movement function throws and checks both a stationary and a moving step.

The map uses a second representation of the same world. `Net` indexes points on ways. `Been` records footsteps and sections of ways visited near the walker’s height. `MapSheet` draws the plan and the trail on separate canvases. On G the viewer composites them onto the board also used by the journal. The sheet measures its element to choose a drawing size, so the visit temporarily attaches the element to the document while painting. Calling the drawing routines on a detached element can leave the trail with zero available width.

There are two independent records of this walk. The product’s `Been` data stores explored paths locally by code. The Luma journal saves notes and photos at locations. Neither record contains the complete internal state of a running game. The supplied game remains the appropriate entry point for a full playthrough.

## Why the display can update more often than the world

Consider a 60 Hz display. A refresh is available every 16.67 milliseconds. Updating the simulation, drawing one eye, drawing the other and presenting both views can require more time. The renderer has two different kinds of new information. A change in a boat’s position requires new scene content. A change in head direction can often be represented by changing how existing content is projected.

A **pose** consists of a position and an orientation. The viewer stores the pose used to draw a picture. Each time it presents that picture it can read a newer pose. **Reprojection** is the calculation that places samples from the old picture where they should appear for the newer pose. The method is approximate because the old picture contains only the surfaces visible when it was made.

The code separates the simulation step, the drawing of a complete pair and the presentation of the latest finished pair. The basic order in `worlds/luma/turns.ts` is `step → left → right`. The viewer keeps two sets of eye buffers. While it writes a new pair it continues showing the previous complete pair. The first pair is a special case. The page runs the necessary jobs together before it can show anything.

| Refresh in the basic schedule | Job performed | Pair available for presentation |
|---|---|---|
| 1 | Advance from simulation state A to B | A, adjusted for the latest head pose |
| 2 | Hold a camera pose and draw B’s left eye | A, adjusted again |
| 3 | Draw B’s right eye and exchange the buffer sets | B, with both eyes complete |
| 4 | Advance from B to C | B, adjusted again |

If that schedule runs without missing a refresh, a 60 Hz display can receive 60 presentations and 20 newly drawn pairs per second. The scheduler can join jobs when there is time. The table illustrates the basic case, rather than a guaranteed rate. In mouse mode one eye completes the picture, so there is no waiting for a second eye.

```mermaid
sequenceDiagram
    participant P as Pilot
    participant S as Simulation
    participant D as Drawing stage
    participant V as Display
    P->>S: Visitor position and elapsed time
    S->>D: State B
    P->>D: Hold predicted pose for B
    D->>D: Render left eye of B
    P->>V: Latest pose
    D->>V: Present completed A again
    D->>D: Render right eye of B
    D->>D: Publish completed B
    P->>V: Latest pose
    D->>V: Present B
```

*Figure 2. A glasses visit can present A again while only the left eye of B is ready. A mouse visit publishes B after its single drawing.*

The simulation does not run between those two drawings. The predicted pose used for the pair stays fixed even if fresher sensor readings arrive. The presentation code still uses those readings. A separate foreground pass places menus, text and the camera frame at the current pose. If the menu were part of the older picture, moving the selection could require redrawing the landscape.

The new product stages inherit the shared operations through `binocular(Stage)` in `worlds/luma/binocular.js`. The function returns a subclass of the stage it receives. The original local `TwoEyes` class supplies additional optimizations on top. A small naming change resolved a substantive interface collision. The incoming stage already had a `ready(...)` method for preparing rendering programs. The local viewer had used `ready` as a boolean indicating a finished pair. The viewer now tests `pairReady`. Reading a method without calling it returns the function itself. JavaScript treats that value as true. The following two expressions explain how the old check could skip the first drawing on an imported stage.

```js
Boolean(stage.ready)     // true when the warmup method exists
Boolean(stage.pairReady) // false until the viewer publishes a picture
```

### Where the two pictures come from

The distance between the centres of the eyes is the interpupillary distance, abbreviated IPD. With the default value of 63 mm, the left and right cameras are each 31.5 mm from the head centre. The offset follows the **local** horizontal axis of the head. When the head rolls, the line between the eyes rolls with it. Adding a fixed offset to the world’s X coordinate would only work for particular head orientations.

Write the head centre as $p$, its orientation as a rotation $R$ and the IPD in metres as $d$. The camera centres are

$$
p_L=p+R(-d/2,0,0),\qquad p_R=p+R(d/2,0,0).
$$

The distance between those points tests only the camera placement. A renderer could get that distance right and still project the wrong depth. The viewer uses a reference plane at four metres. At that distance a point straight ahead should have the same horizontal position relative to each half of the display, before any personal calibration. Nearer and farther points shift in opposite directions.

For a centred point at distance $Z$, the horizontal displacement magnitude for one eye follows from perspective projection. A lateral offset $d/2$ projects to $f d/(2Z)$ pixels for a focal length $f$ in pixels. Subtract the displacement at the reference plane $Z_0$ to find the signed shift for one eye. The other eye gets the opposite sign.

$$
\Delta x = f\frac{d}{2}\left(\frac{1}{Z}-\frac{1}{Z_0}\right),
\qquad f = \frac{\sqrt{w^2+h^2}}{2\tan(\theta/2)}.
$$

Here $w$ and $h$ are the width and height of **one eye** in pixels, and $\theta$ is its diagonal field of view. The local optics test uses 960 by 600 pixels per eye and 52 degrees. With $Z=1$ m, $Z_0=4$ m and $d=0.063$ m, the predicted left shift is 27.42 pixels. The test locates a rendered ball in each half of the output.

| Distance | Expected left shift | Measured left | Measured right |
|---|---:|---:|---:|
| 1 m | +27.42 px | +27.41 px | −27.41 px |
| 2 m | +9.14 px | +9.16 px | −9.16 px |
| 4 m | 0 px | +0.06 px | −0.06 px |
| 60 m | −8.53 px | −8.56 px | +8.71 px |

The change of sign across four metres is especially useful. Swapping the eyes would preserve the separation and produce two different pictures, yet reverse the depth cue. The ball test would show that reversal. This test ran on the original local renderer with the shared optical code. The imported scene checks examined separation and image differences. They did not place this calibration ball in every imported scene or measure a wearer’s perception.

### How a completed image changes with the head

A pixel has a direction in the old eye’s coordinate system. If the eye rotates about its own centre, the direction can be expressed in the new coordinate system without knowing how far away the surface was. Translation changes the calculation. A nearby surface shifts farther across the picture than a distant one under the same sideways motion.

The renderer saves a coarse description of the picture’s depth. It divides the image into 160 by 100 rectangular cells and assigns an inverse depth to each corner. Inverse depth is the reciprocal of distance along the camera’s forward axis. The camera also draws beyond the edges of the intended view, so a small rotation can bring samples from this margin into view. Why store a reciprocal?

Let $r$ be the old viewing ray scaled to have forward depth one. Let $z$ be the positive depth of the surface along the camera’s forward axis. Its position in the old eye’s coordinates is $zr$. Let $Q$ rotate vectors from the old eye into the current one and $t$ be the old eye’s origin expressed in the new eye’s coordinates. The point becomes $Q(zr)+t$. Perspective projection divides by depth, so multiplying all three coordinates by the same positive number preserves the projected position. Dividing by $z$ gives

$$
Qr + t/z.
$$

The function `carry` in `worlds/luma/binocular.js` computes $Q$ and $t$ from the two eye poses. With those quantities and the viewing ray, the shader needs just one depth value at a vertex, $1/z$. For distant scenery the translation term approaches zero. The real test of a translation correction is a foreground object against a background at a different depth.

At depth discontinuities the sampling code can choose a nearer surface to preserve a foreground edge. During presentation the vertex shader moves the grid vertices according to the equation above and the fragment shader samples the finished picture.

No margin can recover the part of a wall previously hidden behind a moving foreground object. The grid can stretch neighbouring colours across a newly exposed region. A fresh pair eventually supplies the missing information. For that reason a high presentation rate and a high rate of new world pictures remain independently useful. [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now|The earlier reprojection study]] examines this operation in the local engine.

## What the imported renderer actually reuses

The product stages normally draw a final styled image for a browser canvas. The Luma viewer needs to keep that image while the next one is being drawn. The importer changes the final output destination to a WebGL render target when an eye is active. A render target is an image the graphics processor can draw into and sample later. Sending the result straight to this target avoids a trip through a visible canvas and a subsequent upload.

The product still chooses how the image is made. For example, its print code can determine the outlines and treatment of colour. Here a style is a print preset controlling how the renderer converts colours and surface information into the finished picture. The local viewer normally sets `stage.settings.style` from its menu on every simulation step. It skips that assignment for visits. Otherwise the imported program could load correctly and lose its authored appearance on the first update.

The generated stage also uses a camera that encloses both eyes’ views for its main visibility test. This is a conservative way to discard objects outside the view. If only the left camera determined visibility for the pair, an object visible at the right edge of the right eye could disappear. The test can retain a few additional objects in return for avoiding that error. Each eye still renders from its actual centre.

For reflections the importer takes `mirrored` from the fork’s `lib/stage.js`. The method reflects the camera transform across the water plane and accounts for the change of orientation. Reconstructing a view from a target and a fixed world-up vector loses head roll. The local tilted-head test measured mean image differences of 2.095 with correction and 18.711 without it. The local test provides a reason to reuse the method. It gives no separate numeric result for water in a generated night.

The stage edits are narrow checked source substitutions against a pinned archive. Each required substitution must match once. This makes a changed source layout visible during installation, even if the upstream behavior is unchanged. The simpler alternative of keeping three manually edited copies in the project would make it difficult to tell what came from the archive. If these forks begin changing regularly, I would move the output-target and camera choices into explicit stage methods maintained in their respective sources.

| Operation | Local landscapes | Imported stereo visit |
|---|---|---|
| Schedule the simulation and hold one pose per pair | Shared viewer | Shared viewer |
| Select resolution and present using the latest pose | Shared viewer | Shared viewer |
| Update sun shadows | Local scheduled sun job | Product draw logic with periodic work gated for the pair |
| Draw the hand lamp shadow and measure print exposure | Depends on the local material | Second eye skips the imported lamp pass and exposure measurement |
| Reuse opaque left-eye shading in the right eye | Optional | Disabled |
| Substitute noise lookups and stagger distant animation through local `TwoEyes` | Available | Not inherited by the product stage |

The last two rows explain why “uses the optimized renderer” is too imprecise. The original fork can reuse part of the left eye’s work while drawing the right. That operation needs access to intermediate colours and depths, must identify surfaces hidden from one eye, and has rules for transparent objects. The new products generate different shaders. A finished left picture alone does not establish which of its colours are safe to reuse.

The visit code consequently draws both eyes independently while sharing the presentation operations. The existing technique is documented in [[PROJECT REPORT - LUMA-009 - Taking the right eye's picture from the left one|the study of right-eye reuse]]. An experiment that turns it on for the imported engines would need a comparison against the independent right eye, especially around foliage, water, glass and moving light sources. A faster picture with a missing object is a failed result.

## Measuring the correction on the new scenes

The first regression result came from `worlds/test/eyes.mjs`. On a local forest scene the difference from a freshly drawn picture fell from 22.342 to 1.324 after correcting for a changed direction. That is a 94.1% reduction in mean absolute colour error for that specific test. Nothing in that measurement involved the new chapter 28 scene. To find out whether the correction also worked on the imported stages, I ran a separate experiment for this report.

### What stayed fixed

The browser opened the generated visits for `valley28-4`, `garden23-1` and `game28-1`. Each had already completed its first pair. Inside a single synchronous browser evaluation per scene, the experiment suppressed the foreground, kept the head centre at the initial position and made the drawing calls without an intervening simulation step. It used a 1,920 by 600 output, 960 by 600 per eye, a 63 mm IPD and a fixed drawing scale of 0.6, the initial setting in `Budget`.

Pose A looked straight along the camera’s default direction. Pose B rotated the head about the vertical axis by 0.035 radians, approximately two degrees. This uses the yaw difference in the earlier optics test. The new test isolates that rotation component. Because the eyes are offset from the centre, rotating the head also moves each eye slightly. The earlier forest test used different orientations, a different scale and a different rendering path. Its percentage is not a baseline for ranking these scenes.

```text
draw a complete pair at A
old       = present that pair at A
corrected = present the same pair at B
draw a complete pair at B
fresh     = present that pair at B
draw another complete pair at B
repeat    = present that pair at B

compare old, corrected and repeat separately to fresh
```

Each presentation reads the full output buffer. For each red, green and blue channel it takes the absolute difference between the two byte values. Alpha is excluded. The arithmetic mean covers $1920 × 600 × 3 = 3,456,000$ channel samples. A value of zero means every compared byte matched. The maximum possible mean is 255.

| Scene | Old vs fresh | Corrected vs fresh | Repeat vs fresh | Relative reduction |
|---|---:|---:|---:|---:|
| Chapter 28 valley | 24.287 | 7.026 | 0 | 71.1% |
| Chapter 23 garden | 20.296 | 4.498 | 0 | 77.8% |
| Chapter 28 collecting game | 11.451 | 3.423 | 0 | 70.1% |

For the valley, the numerator is the error removed, $24.287 - 7.026 = 17.261$. Dividing by the error of the old presentation gives about 0.711. The corrected view is closer to the new drawing by this measure. The zero repeat error shows that immediately drawing B again produced the same RGB bytes in the test. It rules out a changing reference image in that immediate repeat. It tells us nothing about deterministic playback across machines.

![The valley before and after reprojection with absolute colour differences](_assets/luma-011-valley.png)

*Figure 3. The left column shows the original left-eye image above and the same image adjusted for the new direction below. Each panel on the right shows absolute channel differences from a fresh drawing at B. Black means agreement. The panels are reduced for display, with no amplification of the differences. The table uses the full resolution of both eyes.*

Follow the bright yellow cap near the bottom of the valley. In the upper difference image it appears twice, once at the old location and once at the new one. After correction the two outlines nearly coincide. Some fine horizontal marks on the slope remain visible in the lower difference image. The correction moves an existing set of marks, while a fresh render computes the marks again.

A whole-image mean can conceal an error on a small but conspicuous surface. A narrow band along a handrail contributes few samples even if it is distracting to a wearer. The experiment sampled one location and turn per scene, with no physical display or human observer. It did not examine walking past an occluder, animated changes between pairs or the two complete games. Zero WebGL errors were reported by the final check in each evaluation.

Most importantly, the experiment forced reads from the graphics processor after presentation. Those reads alter the timing of the work. **This comparison measures the effect of the correction on the image. It cannot measure its speed advantage.**

### How to read the timing records

The original six-land regression used a simulated head and a 3,840 by 1,200 viewport. The walking sample recorded 59 refreshes and 20 world updates per second, a median refresh interval of 16.7 ms and a 99th percentile of 33.3 ms. The eye and simulation fields were 8.6 and 9.1 ms. The test explicitly reported that the machine was busy and skipped its smoothness judgment.

The eye and simulation fields cover different jobs. Adding them and declaring that every refresh costs 17.7 ms would ignore the schedule. `Stopwatch` also tracks CPU submission and GPU elapsed time separately when the timer extension is available. Its main reported duration takes the greater of two medians. These figures are not all samples of one serial interval.

The chapter journal test captured an eye reading of about 608 ms on entry to `game28-1`. The same status record showed zero completed worlds per second. That record includes startup. The first pair can include expensive program preparation. The run did not isolate compilation, drawing and resource allocation, so assigning the whole 608 ms to any one of those operations would be speculation.

The records answer three increasingly demanding questions.

- Did the imported programs produce eye images? For all eleven selected listings the left buffer contained varying RGB values and the right buffer differed from the left. The check does not independently test variation in the right image.
- Did adjusting the last pair improve its agreement with a new view? Yes, for the three rotations measured above.
- How much sustained speed did the integration add over the supplied games? The recorded runs cannot answer this. They lack matching source and integrated runs performing the same work.

### The performance experiment I would run next

The practical question is whether a change gives the viewer more time for new world pictures while preserving the display’s response to head motion. I would begin with the current independent-eye path as a reference. For the browser comparison I would select the same product, generation code, camera trajectory, simulation times, print and internal image dimensions in both implementations. A mouse visit compared to a stereo visit measures the additional work of stereo under those conditions. It does not isolate a particular optimization.

The existing `worlds/test/split.mjs` separates CPU and GPU measurements on the long walk. Its route and stop selection are specific to that walk. The first change would be to let it select a visit URL and a recorded path instead. I would record the following intervals separately.

| Interval | Observation | What I would change if it dominates |
|---|---|---|
| Request to prepared world | Generation, loading and graph construction | Split generation from graphics warmup and profile the slow phase |
| Prepared world to first complete pair | First program use and target allocation | Check which materials first compile during the visible draw |
| Warm simulation step | CPU time for session, walking, agent and audio updates | Measure repeated agent work before trying the fork’s staggered animation |
| Left and right draws | Per-eye GPU time and visible work | Compare shadow, reflection, geometry and print passes separately |
| Presentation | Refresh gaps, new pairs, pose age and scale | Check the scheduler against the slower eye and the measured display period |

There is a concrete assumption to test in `world.ts`. Its comment says “The left eye is the longest job and decides how sharp the pictures are.” That is plausible when the right eye borrows work. Imported stages draw a complete right eye. Record both distributions at fixed scale first. If the right eye repeatedly determines missed refreshes, feed the slower measurement into the resolution decision and repeat the same path. If both eyes fit and simulation work dominates, lowering resolution would sacrifice detail without addressing the limiting work.

Only after that comparison would I test an individual optimization, keeping the other settings fixed. For each candidate, save the pair rate, refresh interval distribution and chosen scale together. Then restore automatic resolution and repeat. A stable display rate at a higher internal resolution is a possible improvement that a display FPS counter alone cannot reveal.

## Returning to a location after the document is gone

A visit can be reconstructed from an address, but the address needs to express what the visitor expects to recover. A photo in a generated building must identify the product, generation options and floor elevation. Otherwise two different visits can share the same horizontal position and lead to different places.

The Luma journal stores a region such as `book/valley28-4` or `understorey/floor-2`. The product and code select the world. Coordinates `x` and `z` locate the visitor horizontally. `turn` records the heading, and `floor` records the supporting height for visits using `Feet`. The last two parts of `understorey/floor-2` and `floor=2.5` have entirely different meanings. The former selects a generated world. The latter supplies a height in metres within it.

An early implementation added the height to the journal address, then reconstructed the arrival object with just `x`, `z` and `turn`. That discarded the height after parsing it correctly. The delivered `enter` preserves the additional fields as it substitutes constrained horizontal coordinates. The URL round-trip test in `wander.test.ts` uses the example height 2.5. A physical return to two overlapping decks in a game still needs its own check.

The mouse page keeps journal data in IndexedDB. The glasses page can use the tracking bridge’s file service under `kept/`. The two stores are separate. To verify the cross-document behavior, `worlds/test/visit-journal.mjs` starts a simulated bridge with a temporary journal, writes “At the water” in the valley and reads back the saved file. It selects the next visit, waits for steady tracking in `game28-1` and opens the note through J and E. The valley loads again. The test checks that both restored horizontal coordinates equal the values in the file.

This test exercises a real HTTP connection and the simulated pose stream. The test selects the menu action programmatically. It establishes neither the ease of aiming at a menu in glasses nor the ability of a physical tracker to hold its calibration through the transition.

## Sources and reproduction

The primary sources are the project programs, the December archive and the recorded experiments. The project directory date is December 17, 2026. The earlier engine import was recorded on December 23. The incoming archive describes a December 25 workspace. The following paths are relative to the project root unless explicitly identified as archive paths.

| Question | Source to inspect |
|---|---|
| Which releases were used? | `worlds/SOURCE.md` and `worlds/collection/import.py` record the archive digest, source paths, chapter table and checked changes. |
| What made replacement fail? | Under `ttmp/2026/12/27/LUMA-011--bring-the-worlds-library-and-games-to-luma/`, see `scripts/01-compare.py` through `04-link.mjs` and `various/comparison.txt`, `scenes.txt`, `games.txt` and `link.txt`. The original intern guide is in `design-doc/01-integrating-worlds-with-luma-an-intern-guide.md`. |
| What did the author specify? | In the archive read `source/book/src/demos/valley28-4.js` and `game28-1.js`, then the selected product’s `site/lib/session.js` and, for the games, `wander.js`, `feet.js` and `been.js`. |
| Which program executes a visit? | `worlds/build.mjs`, `worlds/web/visit.html`, `worlds/luma/visits.js` and `worlds/luma/world.ts` connect the selection, simulation and display. |
| Who owns a view and its timing? | `worlds/luma/binocular.js`, `worlds/luma/eyes.js`, `worlds/luma/turns.ts` and `reverie/luma/{pilot,schedule,stopwatch}.ts` implement pose, imaging and scheduling. |
| What was exercised? | Under `ttmp/2026/12/27/`, LUMA-012 covers the reader. LUMA-013 contains `various/eyes.txt`, `page.txt` and `visit-journal.txt`. LUMA-014 contains `various/complete.txt`, `pair.txt` and `navigation.txt`. The new comparison uses LUMA-011’s `scripts/06-reproject.mjs` and `various/reproject.txt`. The figure run in `various/figure-run.txt` reproduced all three sets of numbers. |

### Try the distinction yourself

Use the integrated working tree with the December 25 archive at `~/Downloads/worlds-workspace.zip`. The generated collection is deliberately excluded from Git. From the project root, with Python 3, Node, pnpm and Chrome installed, build it and start the reader if it is not already running.

```sh
cd worlds
pnpm install --frozen-lockfile
pnpm collection
tmux new-session -d -s worlds-reader 'pnpm reader'
```

Open [chapter 28](http://127.0.0.1:8080/book/#chapter-28) and follow the link to `valley28-4`. Compare it to [the mouse visit to Understorey](http://127.0.0.1:8080/walk/visit.html?product=understorey&mouse=1). Press G in each. The generated floor can display its plan and your trail. The chapter example supplies a valley assembled with the same family of parts. Its controls do not include a game map.

For the image comparison, leave the reader running. From `worlds/` run the following command.

```sh
node ../ttmp/2026/12/27/LUMA-011--*/scripts/06-reproject.mjs
```

Read the `repeat` field first. If a second fresh image differs substantially from the first, investigate what changed before interpreting the correction. Then compare `corrected` with `old` for the same scene. To run a tracked visit with a simulated head, start `./luma.sh --sim --book=game28-1`. Omitting `--sim` selects the physical glasses workflow.

One final prediction follows from the projection equation. Keep the head orientation fixed and translate sideways instead. A foreground post and a distant hillside should move by different amounts. Removing the translation term would affect the nearby post more strongly. Testing that prediction at an occluding edge would extend this report beyond the small rotation it measured. It would also show precisely where a newly rendered pair supplies information the previous picture never contained.
