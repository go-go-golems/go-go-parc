---
title: "Drawing a world twice on an integrated GPU"
aliases:
  - LUMA-006 report
  - Worlds on the Luma Ultra
  - Six lands for the VITURE Luma Ultra
tags: [project, project-report, viture, stereo, webgl, threejs, rendering, performance, head-tracking]
status: active
type: project
created: 2026-12-23
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: luma-006-worlds-vr
tickets: [LUMA-006]
---

# Drawing a world twice on an integrated GPU

A large animal called a coneback stands eight meters in front of the wearer of a pair of VITURE Luma Ultra glasses. Its back is covered with green plates. To show one of these plates, the program has to decide where the plate is at this moment, draw it from two points 63 millimeters apart, and put both pictures on the display. The display shows a new picture every 16.7 milliseconds. When this project started, the main drawing pass alone needed 38.9 milliseconds for one eye in a dense test scene.

The graphics processor in question is an Intel Iris Xe, which is part of an i7-1165G7 laptop processor and shares its memory and its power limit. The program is a web page in Chrome. The world comes from *Programs that write worlds*, a JavaScript library in which short programs describe plants, animals and landscapes. The library was written for a book that is read on a laptop, with one camera and no deadline.

This report explains how the library came to run in the glasses. It follows the plate on the coneback through the system: how its color is computed, how it gets its depth, how it stays in place while the head turns, and in which cases it is not drawn at all.

> [!summary]
> - Most of the time in the slow pass was spent on colors that something else then covered. Drawing depths first and the sky last reduced the pass from 38.9 to 16.7 ms without changing a pixel in the comparison images.
> - One moment of the world takes three display refreshes to compute. The display still follows the head at every refresh, because the last finished pair of pictures is rotated to the newest head direction.
> - In large lands the work of the processor became larger than that of the shaders. Moving distant animals less often reduced one step from 22.5 to 4.4 ms.
> - Two faults were found by a person wearing the glasses, after all automatic tests had passed. One of the tests had asserted the faulty behavior.

![Six lands: the pasture, the forest, the shallows, the basin, the night and the tundra.](_assets/luma-006-six-lands.jpg)

## 1. What the program does

The wearer walks with the keyboard and looks around with the head. The world consists of six lands, each about 90 meters across. Each has its own ground, light, plants, animals and one landmark. Two arches at the edge of every land lead to its neighbors, so that the six form a ring.

When the wearer's gaze rests on something for a third of a second, its name appears. The key E opens a page with a description. P raises a camera with an adjustable lens. N starts a note, which remains at the place where it was written. J opens a journal with all photos and notes, and the wearer can return from an entry to the place it came from.

There is no goal. The first version did have one: the wearer collected lights and lit six lamps on a small island. After wearing it, the project's owner asked for something else: "i kind of just want to run around biomes and take photos and notes or so. not really solve puzzles." The rules of the game were a separate module that knew nothing about graphics or keys. They could be replaced without touching the renderer, the tracking or the input code.

![A name, a page about an animal, a photo, and a note being written. Each picture shows the left eye.](_assets/luma-006-reading-photo-note.jpg)

### The parts

```mermaid
flowchart LR
    G["Glasses: cameras and motion sensors"] -->|USB| B["viture_bridge.py"]
    B -->|"poses, 120 per second"| W["world.ts, a page in Chrome"]
    K["Keyboard"] --> I["input.ts: wishes"]
    I --> W
    W --> P["pilot.ts: head and body"]
    W --> R["wander.ts: rules"]
    L["regions.js: six lands"] --> E["eyes.js: two pictures of one moment"]
    P --> E
    R --> W
    E -->|"3840 x 1200, left and right"| D["Display of the glasses"]
    W -->|"photos, notes"| B
```

A Python process, the *bridge*, is the only program that talks to the glasses over USB. It sends the page about 120 *poses* per second. A pose is the measured position and direction of the head. To Linux, the display of the glasses is a monitor with 3840 × 1200 pixels. Its left half is visible to the left eye and its right half to the right eye. [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]] describes this hardware in detail.

The page never handles a key directly. The keyboard module turns keys into *wishes* such as `use`, `camera` or `left`, and into a walking direction. A gamepad or a hand tracker would have to produce the same wishes, and nothing else in the program would change. Neither exists yet.

## 2. How the library describes a coneback

In this library a *part* is a description of a thing: its shape, how it is colored, and which other parts grow on it. Writing a part draws nothing. The central operation is `emit`, which says that copies of one part belong at certain places on another.

```js
const post = part('post')
  .shape(tube([[0, 0, 0], [0, 1.7, 0]], .05))     // a pole, 1.7 m tall
  .tint('moss')                                   // a color of the palette
  .emit(kit.lantern(), tip())                     // one lantern at its tip

const scene = part('scene').emit(post, points([[0, 0], [3, 1], [-2, 4]]))
```

The function `compile` walks through such a description and creates a tree of *nodes*. A node is one concrete copy: a 4 × 4 matrix with its place, its colors, and a reference to its part. The three posts above become three nodes, and each has a lantern below it in the tree. The plate on the coneback is a node, too. Its parent is the animal, so moving the animal means computing a new matrix for every plate.

The pasture has 24,561 nodes. Issuing a separate drawing order for each would be far too slow. The library therefore collects all copies of one shape and draws them with a single order, a technique called *instancing*. From the arch at the edge of the pasture, 97 orders draw everything in view. The processor's cost depends mainly on the number of orders. The graphics processor's cost depends on the number of triangles and, above all, on the pixels they cover.

## 3. Why the main pass was slow

A graphics processor draws triangles in the order in which it receives them. For every pixel that a triangle covers, it compares the triangle's distance with the distance stored for that pixel. If the triangle is nearer, a *fragment shader* computes a color, which replaces the old one. The stored distances form the *depth buffer*.

Consider a pixel in the middle of the green plate. The library first drew the sky, so the pixel received a sky color. Then came the shapes, in no particular order. If a tree behind the animal was drawn next, the pixel received a bark color, and finally the color of the plate. The graphics processor computed three colors, and only the last remained visible.

The fragment shader of this library is long. One color takes shadows into account, up to twelve lamps, mist, and pen strokes that follow the surface. Computing it three times for one visible pixel is therefore expensive.

### Depths first, sky last

The comparison happens before the fragment shader runs, provided the shader does not alter the distance. This makes it possible to avoid the wasted work with an additional pass:

```text
depths pass:   for every opaque shape: write only its distance        (a very small shader)
color pass:    for every shape: if its distance equals the stored one,
               compute the color                                      (the expensive shader)
sky:           last, at the greatest possible distance,
               so it is computed only where nothing else is
```

The additional pass sends all triangles to the graphics processor a second time. It is worthwhile because a depth costs very little and a color costs a lot.

Three kinds of surface need special treatment. Glass and beams of light hide nothing behind them, so they must not write into the depth buffer. Torn sheets have holes that only the expensive shader knows about. If the depth pass included them, the holes would hide what lies behind. The library's reflecting water draws the scene a second time from below, and its depth pass has to cut everything off at the water surface exactly as the color pass does.

| Main pass, one eye, dense night forest from the book | 1920 × 1200 | 1152 × 720 |
|---|---:|---:|
| Sky first, shapes in any order | 38.9 ms | 17.7 ms |
| Depths first, sky last | 16.7 ms | 8.2 ms |

### Showing that nothing changed

An optimization of this kind should not alter a picture. A comparison program drew all 492 scenes of the book with the original library and with the changed one. In the final run, 474 were identical in every pixel. Seventeen could not be compared: twelve are intentional mistakes that the book uses as examples, and five refuse to run beside a second copy of the library.

The remaining scene, `flight`, differed. It is an endless landscape that builds as much as it can within four milliseconds, so its content depends on how busy the computer is. The original library, compared with itself, differed there as well. This control was necessary to interpret the result. A test that depends on time needs a comparison of the program with itself.

A comparison that always reports "identical" would be worthless. As a check, all depths were shifted slightly on purpose. The program then reported differences in 56.7% of the pixels.

### Would better compilation help?

The question arises naturally, because the library already contains a compiler that turns some JavaScript functions into faster code. The answer depends on which processor is doing the work.

- **The shaders are already compiled.** The graphics driver translates them into machine code for the graphics processor. A separate, smaller shader for every kind of surface saved about 10% in the old drawing order. In the new order it saved nothing (17.2 against 16.9 ms).
- **WebAssembly runs on the processor.** It cannot make a shader faster. It could speed up the movement of animals and the preparation of drawing orders.
- **A native program would run the same shaders on the same hardware.** Its real advantage is that it could interrupt a long drawing job in order to show a new head position. A web page cannot do that, and section 5 describes the consequences.

## 4. One plate, two eyes

The two eyes see the plate from different points, and the brain derives distance from the difference between the pictures. This difference is called *disparity*.

The glasses are set up so that a point four meters away appears at the same place in both pictures. For a point at another distance `z`, each picture is shifted sideways by

```text
shift = f · e · (1/z − 1/4)
```

Here `e` is half the distance between the eyes, 0.0315 m, and `f` is the focal length in pixels, about 2,321 for an eye of 1920 × 1200 pixels. For the plate at eight meters the result is −9.1 pixels, so the plate moves nine pixels outward in each eye. For a leaf one meter away it is +55 pixels, inward. A test draws a small ball at 1, 2, 4 and 60 meters and measures its place in both pictures. Every ball lies within 0.05 pixels of the computed place. [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]] explains how the wearer adjusts this geometry to their own eyes.

The usual way to produce the shift is an asymmetric camera for each eye. This library computes positions from the depth buffer and assumes a symmetric camera in several places. Changing all of them would have been laborious and prone to errors. Each eye therefore receives an ordinary symmetric camera that sees slightly more than necessary, and the shift is applied when the finished picture is shown. This costs about 2% more pixels.

### What the eyes must share

The two pictures have to agree on everything except the viewpoint. Four things are computed once for both eyes:

| Shared | Reason |
|---|---|
| The moment | An animal that moved between the two pictures would appear at a wrong depth. |
| The visibility check | One check with a camera slightly behind the head covers both eyes and saves processor time. |
| The shadow map | Shadows do not depend on the viewpoint. |
| The measured brightness | Some looks adapt to the brightness of the picture. Two measurements could give the eyes different tones. |

## 5. Keeping the world still while the head turns

One moment of the world requires three pieces of work: moving everything, drawing the left eye, and drawing the right eye. Together they take longer than one refresh. The page performs one piece per refresh:

```text
refresh      1        2        3        4        5        6        7
work         step 2   left 2   right 2  step 3   left 3   right 3  step 4
shown        pair 1   pair 1   pair 2   pair 2   pair 2   pair 3   pair 3
head         newest direction, at every refresh
```

The world therefore changes about 20 times per second, while the display shows 60 pictures per second. If each pair were shown exactly as drawn, the whole world would move along with the head for three refreshes and then jump back. At a turning speed of 100 degrees per second, the plate would be 68 pixels off after a single refresh.

### Rotating a finished picture

For a rotation of the head there is an exact correction. Every pixel of the display corresponds to a direction. If the head has only turned, the light from that direction is already in the drawn picture, at a different pixel:

```text
for each display pixel (x, y):
    d = direction in which the display shows (x, y) now
    d = inverse(head when drawn) · (head now) · d
    color = drawn picture at the pixel where its camera saw direction d
```

All three steps can be combined into one 3 × 3 matrix per eye, so the correction takes about half a millisecond for both eyes. It happens at every refresh, immediately before the picture is shown, with the newest pose from the glasses. The menus, the name tags and the notes are drawn after it, again with the newest pose. They stay sharp even when the world is drawn at reduced size.

The test draws a picture for one direction and shows it for another, about three degrees away. On a scale of 0 to 255, the average pixel differs from a freshly drawn picture by 1.8. Without the correction it differs by 22.8.

The correction does not cover movement. When the wearer steps sideways, a near leaf should move more than a distant tree, and that requires a new drawing. The program reduces the remaining error in two ways. It predicts the head's direction three refreshes ahead when it starts to draw, from the turning speed of the last 40 milliseconds. And it keeps the time per moment short.

### Choosing the size of the picture

Because a web page cannot interrupt a drawing job, every job has to end within one refresh. A small controller receives the measured times once per second. If one eye takes more than 80% of a refresh, it reduces the size of the drawn picture by one step, down to 50% of the display's width and height. If there has been room for several seconds, it increases the size again. When there is room for two jobs in one refresh, it does two. The waiting time prevents it from switching back and forth.

In the six lands the controller chooses 50 to 60%. This is the visible price of the integrated graphics processor: the world is softer than the display could show.

## 6. When the shaders are no longer the problem

The first measurements described one dense scene from the book. The six lands are different. They contain many more animals, and the wearer can see across a whole land. In the first version of the pasture, 889,000 triangles were sent for one eye, and moving the animals once took longer than a refresh.

Animals are expensive for the processor, because each consists of hundreds of nodes. When the coneback takes a step, every plate receives a new matrix. These matrices are computed in JavaScript and then sent to the graphics processor.

### Moving distant animals less often

An animal does not have to move in every step to look alive. The two-eye renderer gives each animal a rate that depends on where it is:

| Position of the animal | Moves in |
|---|---|
| In view or within 9 m, and nearer than 14 m | every step |
| In view, 14 to 26 m away | every second step |
| In view, more than 26 m away | every fourth step |
| Behind or beside the wearer, more than 9 m away | every sixth step |

Every animal also has a number of its own that decides *in which* of the steps it moves. Without it, all distant animals would move in the same step, and that step would be as long as before.

### Leaving out what looks small

The visibility check already visits every copy in order to skip those outside of the view. It now also compares the copy's radius with its distance and skips the copy when the radius appears smaller than about 0.011 radians. A tuft of grass with a radius of 20 centimeters disappears beyond about 18 meters.

A limit that is the same for all would draw a visible circle around the wearer, with grass inside and none outside. Each copy therefore has its own limit between 60% and 140% of the common one, derived from its number. The meadow becomes thinner with distance, without an edge.

This saving has a visible cost. A radius of 0.011 radians corresponds to a thing 1.3 degrees or about 50 display pixels across, which a person can see. Plants consequently appear while one walks towards them. Whether that is disturbing has not been judged in the glasses yet.

### The effect

The two measurements were made directly after each other, with the picture at 55% size. Other programs were using the computer at the time (load about 6), so the absolute numbers are higher than on an idle machine.

| Seen from the arch | Pasture before | after | Forest before | after |
|---|---:|---:|---:|---:|
| Triangles for one eye | 889,000 | 292,000 | 998,000 | 587,000 |
| Drawing one eye, graphics processor | 12.0 ms | 5.4 ms | 17.1 ms | 6.3 ms |
| Moving everything once, processor | 22.5 ms | 4.4 ms | 5.8 ms | 3.0 ms |
| Preparing one eye, processor | 15.1 ms | 6.9 ms | 13.4 ms | 9.5 ms |

After both savings, preparing one eye takes the processor longer than drawing it takes the graphics processor. The answer to "is it the shaders?" has changed in the course of the project. In the book's forest it was the shaders, or rather the order in which they ran. In the finished lands the larger share lies with the processor. For one moment of the pasture, it needs 4.4 ms for the movement and twice 6.9 ms for the two eyes, together about 18 ms. The graphics processor needs twice 5.4 ms, and 3.5 ms for a new shadow map in every second moment, together about 13 ms. The next improvement should therefore reduce the number of drawing orders.

### Why the lands are finite

The library can also grow an endless land around a walking person. In a test walk, 348 of 813 steps took longer than 16 milliseconds, and the longest took 101. Such a step is visible as a jerk of the whole world. A finite land is built completely before it is shown. When a step leads through an arch, the view goes dark, the next land is built in about a second, and the wearer comes out of the corresponding arch. The previous land stays in memory, so the way back takes no time.

## 7. Two faults that only a wearer could see

All automatic tests had passed before a person wore the glasses for the first time. Two faults were then reported within minutes.

### The horizon that tilted

The report was: "when i turn my head the horizon tilts, even though my head is level."

The key Shift+R tells the program that the wearer's present view is straight and level. The first implementation took this literally. It computed the rotation `L` that would turn the present head rotation `q₀` into a level one, and applied it to every later pose from the left:

```text
at Shift+R:    L = turn(yaw of q₀) · inverse(q₀)
afterwards:    q' = L · q
```

Multiplication from the left rotates the whole world. Suppose that the wearer looks 25 degrees down while pressing the key. `L` then tilts the world by 25 degrees around the axis through the wearer's ears. In this direction the result is a level view. After a quarter turn, the same tilt lies along the viewing direction, and the horizon is crooked by 25 degrees.

The error was in the assumption behind the formula. The tracker measures gravity, so it always knows which way is up. Its pitch and roll need no correction. Only its position and its compass direction start from an arbitrary value. The one thing that can be wrong is how the glasses sit on the head: they may be rotated slightly around the viewing direction. That error belongs to the head and turns with it, so its correction is multiplied from the right:

```text
at Shift+R:    T = rotation around the viewing axis by −(roll of q₀)
afterwards:    q' = q · T
```

The existing test had checked that the view was level immediately after pressing the key, and only in that direction. It asserted the misunderstanding. The new test levels the view with the head pitched down and then checks the horizon in all directions.

### The canvas that floated in front of the world

The second report concerned the look called *paint*: "can we remove that fake canvas texture that is in front of everything and follows the glasses?"

A look in this library is a program that prints the finished picture as if with ink on paper. Paper grain, dots and dark corners have fixed places on the sheet. For a still picture in a book this is right. In the glasses the sheet is the display, and it moves with the head. The brain then perceives the texture as a separate pane in front of the world. There is a second effect: the two eyes look at two sheets, so a dot that lies on a stone for one eye lies beside it for the other.

The versions of the looks for the glasses had already been cleaned of paper grain. The brush of the paint look, however, contained a canvas of its own inside the shader, which the cleaning had missed. The general rule is now part of the code and of a test: **no mark may depend on its place on the display.** The test shows the same scene once drawn freshly and once turned from another direction, and reports how much the two differ for each look.

| Look | Difference after a turn, of 255 |
|---|---:|
| paint | 0.4 |
| ink | 0.9 |
| papercut | 1.6 |
| neon | 2.8 |
| gold | 4.2 |
| night | 6.0 |
| woodcut | 13.3 |
| manga | 15.9 |

Paint had 2.7 before the correction. The high values at the end of the table have a different cause. In these looks the distance between pen strokes is measured on the display, so the strokes are arranged anew when the head moves. This remains to be solved.

![Eight looks for two eyes, on a night scene and a day scene.](_assets/luma-006-looks-for-two-eyes.jpg)

One more property of the hardware affects the choice of a look. The glasses add light to what the wearer sees and cannot remove any. A black pixel is transparent. The look *night*, with white lines on black, leaves about 85% of the view see-through in the test scene, so the drawing stands in the wearer's own room. A look with white paper lights up the entire view.

## 8. Things, photos and notes

### What the gaze means

The library gives every node a name, and 31 kinds of plants and animals have field notes in the book. The page collects all nodes whose name has such a note, or one of thirteen additional texts for landmarks and other things. An animal added to a land needs no registration elsewhere.

Several things usually lie near the center of the view. The function `lookedAt` prefers the thing whose center is closest to the gaze, measured relative to its size, and adds a small penalty for large things. A shell in front of a tree can thus be selected, although the tree covers the same direction. Large things can be named from farther away than small ones.

### Why a photo is a new drawing

A photo could simply copy the display. The program instead draws the world once more, with one camera, the chosen lens and 1280 × 800 pixels. It uses the library's original print, with paper and canvas, because those marks are right for a still picture. The drawing takes about 150 milliseconds, during which the display stands still.

A second pure function, `inFrame`, determines what is in the photo and in which order. The names become its caption.

### Keeping files from a web page

A web page cannot write files. The bridge already serves the page over HTTP on the same computer, so it now also accepts photos and the journal when it is started with `--keep FOLDER`. Accepting files requires caution, because any web page open in a browser can send requests to a local server. The bridge therefore enforces four conditions:

- The request must name the bridge's own page as its origin. Requests from other pages receive the status 403.
- The file name must consist of lowercase letters, digits and hyphens and end in `.jpg` or `.json`. A path to another folder cannot be expressed this way.
- The size must be stated and must not exceed 20 MB.
- The content is first written to a second file, which then replaces the old one. An interruption cannot leave a half-written journal.

If the journal exists but cannot be read, the page does not write a new one over it.

## 9. How the program is tested

| Test, in `worlds/` | What it establishes |
|---|---|
| `pnpm test` | The rules, the keyboard, the journal and the order of work, without a browser. |
| `node test/pixels.mjs` | The new drawing order changes no pixel. |
| `node test/eyes.mjs` | Depth, rotation of a finished picture, a tilted head, and what each look does when the head turns. |
| `node test/regions.mjs folder` | Pictures and times for every land, with and without the two savings. |
| `node test/page.mjs folder` | The real page with a simulated head: reading, a photo, a note, all six arches, and the journal after a new start. |
| `node test/profile.mjs` | The time of every pass on the graphics processor. |

Measuring on this hardware requires two precautions. The graphics processor lowers its clock when it has nothing to do, so a single picture followed by a pause appears to take up to twice as long. The profiler keeps the processor busy between samples. Other programs share the same power and memory, so the scripts warn when the load of the computer is above 3.

In the last complete run of the page test, the display received 56 to 61 pictures per second. The 99th percentile of the time between two pictures was between 16.8 and 33.4 milliseconds, depending on the land. In some lands a refresh is therefore missed now and then.

## 10. What is established and what is open

A person has worn the first version, the night island. Tracking, stereo and the page itself worked, and the two faults of section 7 have been corrected since then. The corrected version and the six lands have been tested **only with a simulated head** at the time of writing.

The open questions, in the order in which they should be answered:

- Is the world still, and is walking comfortable in the six lands?
- Does it disturb the wearer that small plants appear while one approaches, and that distant animals move in larger steps?
- Can the strokes of manga, night and woodcut be tied to surfaces alone?
- Can the next land be built while the wearer walks towards an arch? At present this blocks the page for about a second.
- Does the depth pass produce exactly the same distances on other graphics processors? On this one it does. The shading language guarantees it only for positions declared `invariant`, and they are not declared so.

### Next steps

1. Wear the six lands and answer the first two questions.
2. Reduce the number of drawing orders, now the largest cost on the processor.
3. Add a gamepad as a second source of wishes.
4. Add a pinch of the fingers as the wish `use`, while the head continues to point. Hand detection takes 30 to 60 milliseconds per picture, which is sufficient for a pinch and too slow for throwing.

### Working rules

- Measure which processor is busy before choosing an optimization, and measure again afterwards, because the answer changes.
- Compare pictures automatically when an optimization should not change them, and show that the comparison can fail.
- Correct an error in the coordinate system in which it occurs. An error of the head is multiplied from the right, an error of the world from the left.
- Tie every visible mark to a surface in the world. Only still pictures may have paper.
- Let a person wear it early. Both faults took minutes to notice and could not be seen in a screenshot.

## Sources

All paths are relative to `/home/manuel/code/wesen/2026-12-17--luma-linux`, branch `luma-006-worlds-vr`. The branch had not been pushed when this report was written.

| File | Content |
|---|---|
| `worlds/lib/stage.js` | The library's renderer, with `depths`, `colored` and `sift` |
| `worlds/luma/eyes.js` | Two eyes, rotation of a finished picture, photos, and resting animals |
| `worlds/luma/regions.js` | The six lands |
| `worlds/luma/world.ts` | The page and its loop |
| `worlds/luma/wander.ts`, `guide.js`, `journal.ts` | Rules, descriptions, photos and notes |
| `reverie/luma/pilot.ts`, `schedule.ts` | Head and body, and the size of the picture |
| `viture-web3d/bridge/viture_bridge.py` | Poses from the glasses, and files from the page |
| `ttmp/2026/12/23/LUMA-006--a-vr-world-on-programs-that-write-worlds/` | Intern guide and diary, with exact measurements and failures |

Related notes: [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]], [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]].
