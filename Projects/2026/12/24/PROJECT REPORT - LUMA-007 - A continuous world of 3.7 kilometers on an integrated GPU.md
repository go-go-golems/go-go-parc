---
title: "LUMA-007: A continuous world of 3.7 kilometers on an integrated GPU"
aliases:
  - The Long Waking
  - LUMA-007 long world
tags:
  - project
  - vr
  - webgl
  - procedural-generation
  - level-of-detail
  - interactive-narrative
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# A continuous world of 3.7 kilometers on an integrated GPU

This report explains how a walkable world with a way of 3,670 m was planned, generated, drawn for two eyes, given a story and a sound, and shown at about 60 pictures per second by the graphics unit inside a laptop processor. The world runs in Chrome and is seen through VITURE Luma Ultra glasses with head tracking. It follows [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]], which explains the two eyes, the late rotation of finished pictures and the division of work over display refreshes. Those subjects are assumed here.

> [!summary]
> - Every property of the world is a function of one number: how far along the way a place lies. Land, light, plants, story and sound read the same functions, so they always agree.
> - Only the surroundings of the wearer exist. Plants are placed by a random generator that is seeded with the place, so the same land appears again whenever somebody returns.
> - Plants are drawn in three forms with less and less detail. Keeping their shape needed five rules, and every fault was found by looking at pictures and not by reading numbers.
> - The simpler forms save 29% of the graphics time in a meadow, 10% in a forest and nothing elsewhere. A first measurement had suggested far more. Running the old and the new version in turn showed that it was wrong.
> - The longest pauses came from the browser's garbage collection and not from drawing. Storing three values for each piece of a plant, instead of its whole plan, shortened the longest gap between two pictures from 383 to 67 ms.
> - The story is a class without graphics. Tests walk the whole journey in milliseconds. Acting out the scenes in the running page still revealed two faults that no rule test had covered.

**Status on 2026-12-24.** The world is installed and starts with `./luma.sh`. It was checked with a simulated head on a screen. Nobody has worn it yet, and nobody has listened to the sound. All speeds were measured without the tracking software, which needs one and a half to two processor cores of its own.

![](_assets/luma-007-eight-places.jpg)
*Eight of the twelve parts, as the left eye of the simulated wearer sees them. The titles stand at a fixed place in the world and stay behind when somebody walks on.*

## 1. What the program has to do

The request was for "a huge planned out world", "with narrative, with emotion, with contrast", for somebody who wants to wander, take photos and write notes, and who does not want puzzles. Three technical requirements follow from this.

1. **The world is continuous.** The earlier version had six separate lands of 90 m across, joined by arches with a second of darkness in between.
2. **The world is planned.** Contrast needs an order: a loud part means more after a quiet one. Land that is generated at random around the wearer cannot provide that.
3. **The timing is strict.** The glasses show 60 pictures per second for each eye. One picture of the world is computed in three steps on consecutive refreshes: moving everything, drawing the left eye, drawing the right eye. In between, finished pictures are turned to the newest head direction. Each step has 16.7 ms, on the processor and on the graphics unit.

The third requirement had already ruled out an obvious solution. The library that draws this world, "Programs that write worlds", can grow a land around the viewer. In a test with one of its scenes, 4 of 10 steps took too long, and the longest took 101 ms. A new engine was needed, although the library's renderer, plants, animals and landmarks could be kept.

A small example shows what the result has to compute. Somebody stands 860 m along the way and looks ahead. At this place:

- the heights of the ground come from a plan of the whole valley, here with the hills of the forest,
- 41 squares of ground and 132 squares of plants exist, with about 5,000 plants, and nothing else does,
- about 590,000 triangles are sent to the graphics unit for each eye, in 88 orders,
- of 36 places with animals or landmarks, four are near enough to be drawn, and two of these are near enough to be awake,
- the companion, a small animal with a lamp, stands four meters away,
- wind, a chord and a few birds are heard, and each step makes the sound of moss.

The following sections explain where each of these comes from.

## 2. One number describes a place

The world has twelve parts, from a hollow before dawn to a shore at sunrise. `valley.js` stores them in a list. One entry reads:

```js
{ id: 'pasture', horizon: [0.6, 1], prints: 0.12, trail: 0.75, title: 'The Open Pasture',
  palette: 'Spore Reach', at: [170, -440], wide: 125, wall: 15, rough: [2.8, 34], low: 3,
  hour: 8.5, sun: [-46, 28, 1], mist: .5, loud: .9, says: 'Everybody is already up.' },
```

`at` is the middle of the part in meters, `wide` is how far the open land reaches to each side, `rough` holds the height and size of the hills, and `hour` is the time of day. A smooth curve runs through the twelve middles. It is stored as a list with one point every 2 m.

![](_assets/luma-007-map.jpg)
*The plan of the valley, computed from `planned()` and `CHAPTERS`. The line is the way, the white dots are the places with animals or landmarks, and the yellow dot is the giant. The land beyond the walls is faded, because nobody can walk there.*

Two functions connect this curve with the map:

| Function | Input | Output |
|---|---|---|
| `wayAt(meters)` | a distance along the way | position, direction, and `part` |
| `toWay(x, z)` | any position | the nearest point of the way: its distance, side, meters, and `part` |

`part` is a decimal number. 2.45 means: 45% of the way from the middle of part 2 (the pasture) to the middle of part 3 (the forest). All properties that change along the way are functions of `part`, and they all change by the same rule:

```js
const share = part => { const i = Math.min(CHAPTERS.length - 2, Math.floor(part)); return [i, smooth(.3, .7, part - i)] }
```

A value stays constant for the first 30% after a middle, changes smoothly over the next 40%, and is constant again until the next middle. A part therefore has a core with its own character, and the change between two parts is short enough to be noticed.

**A worked example.** For `part` = 2.45 the fraction is 0.45. `smooth(.3, .7, .45)` first computes k = (0.45 − 0.3) / 0.4 = 0.375 and then k²·(3 − 2k) = 0.1406 · 2.25 = 0.316. The hour of the day is a mix of 8.5 (pasture) and 11.5 (forest): 8.5 + 0.316 · 3 = 9.45. The mist is 0.5 + 0.316 · 0.45 = 0.64. The color of the ground, the strength of the wind and the loudness of the birds use the same 0.316.

Two consequences matter for the design. The time of day depends on the place and not on a clock, so nobody has to hurry, and somebody who turns around walks back into the morning. And because light, plants, story and sound all start from `part`, no part of the program has to tell another one that a border was crossed.

## 3. The ground has one height

`planned(x, z)` is the plan of the ground. It combines five terms: the level of the part above the water, hills of the size of the part, a lane along the way that is almost flat, walls at the edge of the valley, and a slope into the sea behind the last part. It calls a noise function many times and finds the nearest point of the way, so it is too slow to be evaluated for every foot and every plant in every step.

The class `Heights` therefore evaluates the plan once per square meter, in squares of 32 by 32 m, when somebody asks for a square, and keeps up to 700 squares. The important decision is that *everything* reads this grid: the drawn ground, the feet of the wearer, the plants, the animals and the camera.

```js
// The same two triangles that are drawn: feet stand on them, and not above.
return p + q <= 1 ? s[k] + (s[k + 1] - s[k]) * p + (s[k + N + 1] - s[k]) * q
                  : s[k + N + 2] + (s[k + N + 1] - s[k + N + 2]) * (1 - p) + (s[k + 1] - s[k + N + 2]) * (1 - q)
```

A square meter of drawn ground consists of two flat triangles. If a foot used the smooth plan instead, it would stand above the drawn surface in some places and below it in others, by an amount that depends on the curvature. With glasses this is visible, because both eyes together show the true distance of the ground.

## 4. Only the surroundings exist

### 4.1 Squares and layers

Plants belong to one of three layers. Small plants such as grass exist up to 44 m from the wearer, middle ones such as ferns up to 95 m, and large trees up to 190 m. Each layer is divided into squares of 16, 32 and 64 m. When the wearer has moved, the program lists the squares that should exist now, sorts them by distance, and drops those that are too far away.

A square is filled by a generator function that can stop after every few plants:

```text
plant(square):
    make the heights below it                                 (stops every 6 rows)
    for each of the two lands that meet here:
        for each row of that land's table:   [kind, how many on 1000 m², options]
            dice = random generator seeded with (land, row, square)
            repeat as often as the density demands:
                draw a position, a turn, a size and a variant from the dice
                skip if it belongs to the other land, lies on the way, in water,
                     or inside a landmark
                put the plant there                           (stops every 8 plants)
```

The seed contains only the place. The same square therefore receives the same plants each time, no matter from which side somebody comes, and nothing about the land has to be stored. Only the wearer's own notes and photos are saved.

The generators run after a picture has been handed to the graphics unit, for at most 1.6 ms per refresh. Before the work was cut into small pieces, the longest one took 27 ms and delayed pictures. Afterwards the longest piece took 5 ms. One further cause was hidden: the colors of a kind of plant in a palette were computed when that palette appeared for the first time. All of them are now prepared while the world loads.

### 4.2 Plants come out of the ground

A plant that appears at full size at a distance of 95 m attracts attention, because the human eye notices sudden changes at the edge of the view. Each copy of a plant therefore stores the distance at which its layer ends, and the vertex shader lowers it below the ground there:

```glsl
w.y -= iRise.w * smoothstep(iRise.z * .80, iRise.z, distance(focus.xz, iRise.xy));
```

`iRise.z` is the end of the range and `iRise.w` the height of the plant. At the end of the range the plant stands completely below the ground, and over the last 20% of the distance it rises. No program on the processor has to keep track of this.

### 4.3 Places sleep

Animals and landmarks are different from plants. They are graphs of parts whose behavior is computed in every step, and each costs time even when nobody sees it. The 36 places have two distances: inside the larger one a place is drawn, and only inside the smaller one its animals move. One object never sleeps: a hill on the horizon. Section 7 explains why.

## 5. One plant, one surface, three forms

### 5.1 Why welding is necessary

In the library a fern is a graph with 252 pieces of stem and leaf. The renderer groups equal pieces, so a single garden may need a few hundred orders to the graphics unit. Each order costs processor time in three.js, in the browser and in the driver. That is acceptable for one garden and too slow for a valley with 58 kinds of plants and objects.

The function `weld()` evaluates the graph of one plant once, transforms all pieces into the coordinates of the plant, and writes them into one buffer. Tint, shade, glow and the sway in the wind are stored in the corners. A plant is now one surface, and all ferns of one form in the view are one order.

### 5.2 Detail that nobody can see

A welded elder tree had about 123,000 triangles. Three of them near the wearer had 368,000 of the 767,000 plant triangles in the picture. At half resolution, one eye's picture is 960 dots wide and covers about 45°, so one dot covers 0.82 thousandths of a radian. At a distance of 11 m that is 9 mm. Details smaller than this cannot be seen there, but each of their corners is still transformed.

Every plant therefore has three forms. The near one is used up to 1.1 r + 7 m, where r is the radius of the plant, the far one up to 2.6 r + 18 m, and the distant one beyond.

### 5.3 Five rules, and the faults that led to them

The first version of the simple forms left out small pieces, and when there were still too many triangles, removed pieces at random and enlarged the others. The library's own setting for detail was used where a plant offered one. Then a second method was added: corners that fall into the same cell of a grid are merged into one. The number of triangles fell as desired. The pictures showed what the numbers did not:

- Fan corals consisted of floating fragments, because branches had been removed like leaves.
- Distant trees were bare and received leaves when somebody came closer, because all leaves were below the smallest allowed size.
- Ferns lost nearly all leaves, because a leaf that is narrower than a cell disappears when its corners are merged.
- Candle plants, whose flames light the garden, had no flames.
- Rosettes grew leaves that were far too long, because their large leaves were enlarged like small ones.

The final rules, in the order in which they are applied:

1. **The frame stays whole.** A piece belongs to the frame if it is a stem or branch, if it carries another piece of its own kind, or if it is larger than 30% of the plant.
2. **Small pieces become fewer and larger.** If a piece is `need` times smaller than the smallest visible size, it is kept with probability 1/need² and enlarged by `need`. The covered area stays the same on average, because an area grows with the square of the length.
3. **Corners that share a cell are merged**, with cells of about one dot of the display. If a piece keeps less than 60% of its area, the cell is made smaller for this piece until it does.
4. **Above the limit, the least important pieces go first.** Groups that cover less than 5% of the plant are removed, such as thorns. Of the others at least 35% remain, and of those that shine at least half.
5. **What sits on a removed piece is removed with it.**

![](_assets/luma-007-three-forms.jpg)
*Three forms of each plant at the same distance: near, far, distant. An elder tree, a candle plant, a fern, and a tree with autumn leaves. In use, the simpler forms are shown only from farther away.*

| Plant | Near | Far | Distant |
|---|---:|---:|---:|
| Elder tree | 32,860 | 8,587 | 3,256 |
| Candle plant | 14,660 | 3,054 | 1,292 |
| Fern | 10,500 | 2,310 | 1,561 |
| Tree with autumn leaves | 8,322 | 6,792 | 2,572 |
| Tuft of grass | 432 | 112 | 60 |

*Triangles per plant, from `test/forms.mjs`.*

A worked example for rule 2: leaves with a radius of 0.12 m, and a smallest visible size of 0.17 m. Then `need` is 1.42. Each leaf survives with probability 1/1.42² = 0.5, and a surviving leaf is enlarged to 0.17 m. Half as many leaves, each with twice the area, cover the same part of the picture.

## 6. What the changes were worth

### 6.1 A misleading measurement

The work on the forms began with a tour through the running page, which showed only 23 to 38 pictures per second at several places. After the work it showed nearly 60. The conclusion that simpler plants had almost doubled the speed was wrong.

To test it, the old and the new version ran in turn on the same computer, twice each, while the simulated wearer walked:

| Place | Old version | New version |
|---|---:|---:|
| Forest, 860 m | 60, 60 | 58, 55 |
| Shallows, 1,500 m | 60, 60 | 48, 59 |
| Red basin, 2,326 m | 60, 60 | 60, 56 |
| Thirty doors, 3,400 m | 60, 60 | 59, 60 |

*Pictures per second in two runs of five seconds.*

The old version was not slow. The first tour had been divided into two halves that ran at the same time, so two pages had shared one graphics unit. The number of pictures per second is also a poor measure here, because it cannot exceed 60. Two versions that both have time to spare give the same result.

### 6.2 The graphics unit

A second comparison measured how long the graphics unit works on one eye, again in turn, in three rounds:

| Place | Triangles, old | Triangles, new | Time, old | Time, new |
|---|---:|---:|---:|---:|
| Pasture, 520 m | 310,000 | 171,000 | 9.4 ms | 6.7 ms |
| Forest, 860 m | 801,000 | 569,000 | 11.8 ms | 10.6 ms |
| Gardens, 1,130 m | 444,000 | 450,000 | 7.6 ms | 7.3 ms |
| Red basin, 2,326 m | 61,000 | 61,000 | 7.3 ms | 7.0 ms |

*Median of three rounds for one eye at half size.*

The simpler forms save 29% in the pasture and 10% in the forest. The other two differences are smaller than the spread between the rounds. In the gardens the triangles moved from one plant to another: distant grass needs 11,000 instead of 82,000, but distant rosettes need 53,000 instead of 16,000, because their shape now survives. In the basin there are few plants, and the time goes into the pixels of sky, ground and outlines.

### 6.3 The processor

A profile of the browser's main thread showed a second cost. Before each picture, the function `updateMatrixWorld` of three.js recomputes the position of every object in the scene. In this world the objects are containers: the positions of plants, ground tiles and animals are stored in buffers with one row per copy, and no container ever moves. The result was the same every time. The engine now switches this off for the scene and updates only the sky, the water and the particles, which follow the wearer.

In four profiles of the old version, this function and the multiplications it calls took 7 to 13% of the time. In four profiles of the new version they do not appear. The thread was idle for 42% of the time instead of 36% on average. Single runs differed by more than that, because other programs were using the computer.

A larger saving was already part of the renderer for two eyes. The list of visible plants is computed once, for a camera that covers both eyes, and the second eye uses the list of the first.

### 6.4 The speed along the way

| Place | Pictures per second | Size | Place | Pictures per second | Size |
|---|---:|---:|---|---:|---:|
| Hollow | 60 | 70% | Long white | 60 | 60% |
| Gorge | 60 | 60% | Red basin | 51 | 50% |
| Pasture | 60 | 60% | The dark | 60 | 60% |
| Forest | 60 | 60% | Night bloom | 60 | 50% |
| Gardens | 60 | 50% | Thirty doors | 57 | 50% |
| Shallows | 60 | 60% | Shore | 60 | 50% |

*One run of six seconds for each part, while walking. The program chooses the size of the drawn picture by itself, so that one eye fits into a refresh.*

When other programs used more of the processor, the same page showed 43 to 56 pictures per second. The tracking software will also need its share. How much of the 60 remains on the glasses is therefore open.

### 6.5 Pauses

An average hides single pauses. A gap of a third of a second hardly changes the average of six seconds, but if the head turns during that gap, the world turns with it. `test/hitches.mjs` therefore looks for every stretch of more than 25 ms in which the main thread did not rest, and names the functions that ran in it.

The simulated wearer ran through fifteen places. The longest gap between two pictures was 383 ms, just after the giant wakes up, and the second longest 133 ms, at the edge of the forest. In both cases most of the time went into the garbage collection of the browser. A complete collection has to visit every object that is still in use. Its duration depends on the number of living objects and not on the amount that is thrown away.

After loading, 201 MB of objects were in use. The finished surfaces of the plants are not among them, because they are arrays of numbers outside of the visited memory. The objects were the plans from which the plants had been built. The function that welds a plant kept a list of its pieces, since the colors for each palette are computed from it. A piece refers to the piece on which it sits and to the pieces that sit on it, so a single stored piece kept the whole plan in memory. The colors depend on only three values of a piece, and the list now stores these:

```js
// before: from.push([node, first, count])
const { tint, shade, fade } = node.paint
from.push([{ paint: { tint, shade, fade }, key: 0, bend: 0, paintSway: 0 }, first, count])
```

| | Before | After |
|---|---:|---:|
| Objects in use after loading | 201 MB | 74 MB |
| Arrays of numbers outside of the visited memory | 240 MB | 179 MB |
| A complete collection, requested by the test | 773 ms | 347 ms |
| Longest complete collection during ten seconds of running | 39 ms | 17 ms |
| Longest stretch of collection at the fifteen places | 357 ms | 44 ms |
| Longest gap between two pictures at the fifteen places | 383 ms | 67 ms |

A checksum of all 330 surfaces, and of their colors in every palette, is the same before and after the change.

The browser divides a complete collection into many steps, some of them beside the main thread. A requested one does everything at once and therefore takes much longer than one that happens during the walk.

Complete collections are rare. In a run of 60 seconds along the way, neither version needed one, and the longest gap was 50 ms in both. They occurred in the test that jumps from place to place, in which every jump creates new surroundings and a profiler runs beside the page. In the game this corresponds to choosing a place in the menu. They are also to be expected on a long walk, because the data of surroundings that were left behind adds up, but no test has run that long.

Single late pictures did not become fewer. Whole runs of the two versions, one after the other, could not decide this. At one place the share of late refreshes was between 1% and 48% before the change and between 5% and 54% after it, depending on what else the computer did. `test/versus.mjs` therefore opens both versions in one browser and lets them walk in alternation, for 2.5 seconds each, while the other one stands still. A program that slows down the computer for ten seconds then slows down both. In twelve such turns at 1,322 m, 26.5% of the refreshes came late before the change and 26.3% after it, with an uncertainty of 3.6 points. With the two versions swapped, the result was 18.8% and 19.3%, with an uncertainty of 4.4 points. The shares are this high because other programs were using the computer. In a quieter moment, 1 of 301 refreshes came late at the same place and pace.

### 6.6 A correction to the late rotation

A finished pair is turned to the newest direction of the head before it is shown. The turn can only use what was drawn, so the picture extends 2.4 degrees beyond the display on each side, and it is drawn for a direction that is predicted from the speed of the head.

The left eye of a pair is started in refresh n, and the pair is shown in refreshes n+1, n+2 and n+3. The program predicted n+3. When a head turns at 100 degrees per second, it moves 1.67 degrees per refresh, so the first showing was wrong by two refreshes or 3.3 degrees. That is more than the margin, and the edge of the picture would have become visible. The program now predicts n+2, the middle. The error then lies between minus one and plus one refresh. A unit test simulates such a head and fails with the old value.

This fault was as old as the first stereo version. It was found when that version's report was written afterwards: [[PROJECT REPORT - LUMA-005 - Serving two moving eyes with a renderer built for one screen]] derives it in section 6. No test with a simulated head could have shown it, because that head turns by at most 31 degrees per second.

## 7. The story is a set of rules

### 7.1 States and marks

The story has one main character besides the wearer: a small animal with a lamp. It wakes up, comes along, loses its light in the dark, and returns. The class `Story` in `story.ts` has five states:

```mermaid
stateDiagram-v2
  [*] --> asleep
  asleep --> leads: somebody comes near, or looks at it, or waits
  leads --> out: a tall figure puts out the lamp
  out --> again: the night opens
  again --> morning: the hill by the sea opens its eyes
```

The method `step(now)` receives the position of the wearer, how far along the way it is, and how long the wearer has been standing still. It moves the animals of the story and returns a list of events. An event has a sound, a title, a text, or several of these. The class contains no graphics and no sound, which has three effects.

- A test can walk the whole way at 1.4 m/s and at 4.2 m/s and check that each event happens exactly once and in order. Both walks together take about 0.1 seconds.
- `place(meters)` can put the story into the state that belongs to any place. The menu uses this to start at any part, and the saved position uses it after a restart.
- The page decides how an event is shown. Titles stand as large letters over the way, at a fixed place in the world. They are not attached to the display, because everything that moves with the head destroys the impression of being in a place.

### 7.2 A hill that is always there

At the end of the way a giant wakes up that was taken for a hill. For this to work, the hill must have been visible during the whole journey. It lies at the coast, 2.3 km from the beginning in a straight line, and at its true size it would be too small to notice for most of the way. The program draws it in its true direction, but never smaller than it appears at 128 m:

```js
const at = Math.min(d, 370), size = this.size * at / this.real        // real = 128
```

At 128 m the enlarged hill and the true giant have the same size, and the program changes from one to the other. The field guide of the game mentions the effect when somebody looks at the hill: "However far one walks, it looks just as large."

### 7.3 Two faults that only appeared when the scenes were acted out

All tests of the rules passed when the scenes were seen in the running page for the first time. A script now places the simulated wearer, walks, waits and takes pictures on cue. It showed two faults.

**The scene in the dark did not go on.** The companion runs towards a tall dark figure, and the figure bends down over the lamp. The rule started the bending when the wearer had come within 13 m. But somebody who sees a tall figure in the dark will probably stop and watch, and then nothing happened. The figure now also bends down three seconds after the companion has reached it, and turning back does not cancel the scene.

![](_assets/luma-007-the-tall-one.jpg)
*The companion with its lamp, and the tall figure in the dark. Seen by the simulated wearer.*

**The giant woke up outside of the view.** The text "You thought it was a hill." appeared at 3,618 m. A calculation shows what the wearer saw. The wearer stood at (85.1, −2199.5), and the way is turned by 9.5° there. The direction ahead is (−0.165, −0.986), and the direction to the right is (0.986, −0.165). The giant lay at (120, −2232), which is (34.9, −32.5) from the wearer. Ahead this is −5.8 + 32.1 = 26.3 m, and to the right 34.4 + 5.4 = 39.8 m. The angle is atan(39.8 / 26.3) = 56°. One eye's picture reaches only about 22° to each side.

The giant now lies at (98.6, −2264.6). The same calculation gives 62 m ahead and 24 m to the right, an angle of 21°, beside the rising sun. A test checks this angle at three places. In addition, the label of the giant said "Drowser" from 91 m away and gave the secret away. Until it wakes up, the label now says "A round hill".

![](_assets/luma-007-the-giant.jpg)
*The giant at the end of the way, after it has opened its eyes.*

## 8. Sound from tones and noise

`sound.ts` uses the Web Audio interface of the browser. There are no recordings. Four seconds of filtered noise supply wind, water, steps and rustling, each through a filter of its own. Oscillators supply chords, single notes, birds, and the voices of the animals. Each of the twelve parts has a row with two chords, the kind of ground under the feet, and six strengths from 0 to 1 for chords, single notes, wind, water, crickets and birds. Between two parts the values are mixed with the same fraction as the light.

Sounds that belong to a place in the world, such as a herd, a choir of plants or the companion, are positioned. The browser computes for each ear how a sound from that direction arrives.

One theme of four notes connects the journey. The companion sings it when it wakes up. In the dark, all music stops, and each step of the wearer plays the next note. A thousand small lights sing it when the night opens, and the giant hums it very slowly.

Nobody has judged this by ear yet. What could be checked is whether loud and quiet parts are really loud and quiet. The class accepts any audio context, so a test renders seven seconds of each part into a file and measures the level:

| Part | Level | Part | Level |
|---|---:|---|---:|
| Hollow | −25.8 dB | Long white | −23.9 dB |
| Gorge | −26.1 dB | Red basin | −30.1 dB |
| Pasture | −22.4 dB | The dark | −29.7 dB |
| Forest | −25.1 dB | Night bloom | −20.4 dB |
| Gardens | −21.6 dB | Thirty doors | −25.3 dB |
| Shallows | −22.1 dB | Shore | −16.3 dB |

The first version failed this test. The dark measured −17.9 dB and was one of the loudest parts, because the notes of the steps were too strong.

## 9. Loading without freezing the picture

Before the first step, 58 kinds of plants and objects are welded in up to three forms, with 1.19 million corners in total, and the 36 places are compiled. This takes 11 to 16 seconds. If it were done in one piece, the picture in the glasses would stand still while the head moves, which is unpleasant. The page therefore shows a title in the dark and works in slices of 24 ms, one per refresh, so the title stays in its place in the room.

One detail belongs to this phase. The first picture draws every plant once, about 3.4 million triangles, although nothing of it is visible yet. The browser copies a buffer to the graphics unit when it is drawn for the first time. Without this step the copies would happen during the walk, whenever a new kind of plant comes into view.

## 10. How it was tested

| Test | What it establishes |
|---|---|
| `test/valley.test.ts`, `story.test.ts`, `wander.test.ts`, `input.test.ts` | The way, the heights, the order of events, the direction of the giant, the prediction of the head. 30 tests without a browser |
| `test/journey.mjs` | The whole way in the running page at 3 m per step. The ground is never missing, all titles appear in order, and a note survives a restart |
| `test/visit.mjs` | Walks, waits and takes pictures at any place, and measures the speed |
| `test/costs.mjs` | The time of the graphics unit for each pass of the renderer |
| `test/hitches.mjs` | Every pause while walking, with the functions that caused it |
| `test/versus.mjs` | Which of two versions is faster, while both walk in alternation |
| `test/memory.mjs` | How much is kept in memory, and how long the cleanups take |
| `test/forms.mjs` | The three forms of a plant beside each other |
| `test/pixels.mjs` | 16 scenes of the library's book still produce identical pictures after the changes to the shared shader |

What these tests cannot establish: whether the world stands still when a real head turns, whether walking for 44 minutes is comfortable, whether the letters can be read, and whether the sound is pleasant. The wearer has to answer these questions.

## 11. Working rules from this project

- **Derive everything from one description of place.** When light, plants, story and sound each have their own borders, they drift apart as soon as one is changed.
- **Seed random generators with the place and not with the order of events.** Then nothing has to be stored, and returning works by itself.
- **Look at simplified shapes beside the original.** The count of triangles was correct in every faulty version.
- **Keep the covered area constant when pieces are removed.** The brightness and density of a tree depend on it more than on the number of leaves.
- **Act out a scene as the audience.** Stand still, look ahead, walk past. A rule can be correct and its scene can still be missed.
- **Search for the longest pause, and not only for the average.** Every part of the way showed 51 to 60 pictures per second, and there were still gaps of up to 383 ms.
- **Let the old and the new version alternate every few seconds.** The first conclusion of section 6 was wrong because the two measurements were made under different conditions. Whole runs one after the other are better, but the load of a computer changes within a minute.

## 12. Open questions

- The world has not been worn. The three questions for the first walk are whether it stands still, whether it is comfortable, and which part is the strongest.
- The red basin at 2,326 m was the slowest place in the last measurement.
- Running creates 56 MB of short-lived objects per second, most of them while plants are sorted and new ground is laid out.
- The way is a single line. Side valleys would need a way with branches, and `toWay()` would have to choose between them.
- A gamepad and hand tracking are designed in LUMA-006 and not built.

## Sources

- Code: `worlds/luma/` in `/home/manuel/code/wesen/2026-12-17--luma-linux`, branch `luma-006-worlds-vr`, commits e1ba546 to 299e8f3 for the world, and 15eb0f2 for sections 6.5 and 6.6.
- Guide and diary: `ttmp/2026/12/23/LUMA-007--one-long-world-a-planned-journey-with-a-story/` in the same repository.
- Earlier reports: [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]], [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]].
