---
title: "LUMA-019: A recorded world with a living page beside it"
aliases:
  - The Long Waking path traced, all twelve chapters
  - LUMA-019 living page
  - LUMA-019 follow-up
tags:
  - project
  - vr
  - path-tracing
  - procedural-generation
  - animation
  - collision
status: active
type: project
created: 2026-12-31
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# A recorded world with a living page beside it

The Long Waking is a walk of 3.7 kilometers through twelve landscapes. A web page is its home: JavaScript programs in it grow the plants, the land and the animals, and the browser draws them with ink lines. In this report, *the page* always means this original. Since 30 December 2026 the walk has a second renderer: a native program for an NVIDIA RTX Spark laptop, which follows light through the scene with ray tracing hardware, still draws with a pen, and shows the result in VITURE Luma Ultra glasses.

The first report about this renderer, [[PROJECT REPORT - LUMA-019 - Following light through a drawn world]], ended with three gaps. The animals stood still. One could walk through trees, and not farther than 26 meters from the trail. And only 530 of the 3,670 meters could be walked in one piece. This report explains how the three gaps were closed, what went wrong on the way, and what is known about the result. It can be read without the first one.

> [!summary]
> - Everything in the walk was sorted by one question: does it ever change? Land and plants do not. They are recorded once and read from a file. Animals do. Where they are comes 30 times in a second from the page, which runs beside the walk in a hidden browser and draws nothing.
> - An animal is made of stiff parts that are only moved. At the busiest of 17 places that were measured, 5,187 parts moved at once, beside up to 450,000 plants and stones that stood still. This measurement decided the design.
> - Three barriers looked finished and were not. A limit in a search structure had made 946 large trees and rocks smaller than they are, a rough rule of the page let one walk into the heads of animals, and walls of dry stone had never been exported.
> - An old fault of the page came to light: three people at the end of the walk had been moved into the visitor's own head.
> - Standing still, the twelve chapters run at 18 to 49 pairs of pictures in a second, in a window on the laptop. Nobody has worn the complete walk yet.

**Status on 2026-12-31.** All twelve chapters can be walked in one piece, with living animals, and one may leave the trail. Tested in a window on the laptop with a simulated head, because the glasses were not plugged in. There is no sound, and the words of the story are missing. The code is in [pull request 7](https://github.com/wesen/2026-12-17--luma-linux/pull/7).

![A large scaled animal, green and orange, walks through yellow grass, with red birds above it](_assets/luma-019-walk-herd.jpg)
*A coneback of the herd at 456 meters, 24 meters beside the trail. It eats, turns and walks on, and the birds circle above it. Every part of it is placed by the web page and lit by the native program.*

## 1. System overview

### The parts

Four words have a fixed meaning in this report.

| Word | Meaning |
|---|---|
| the page | the original world, a web page in Chrome. It decides where everything stands and what everybody does |
| copy | one plant, stone or part of an animal: a form that is stored once, and twelve numbers that say where it stands, how it is turned and how large it is |
| pair | one finished picture for the left eye and one for the right eye |
| place | something that was composed by hand and has a name, such as the herd, the porter or the wheel with its cabins. There are 43 |

Three programs work together. One of them runs only once.

```mermaid
flowchart TD
  A["record.mjs, once<br/>eight browsers with the page"] --> B[("scenes/walk, 1.5 GB<br/>all that never changes")]
  B --> C["loader thread<br/>brings what is near,<br/>drops what is far"]
  C --> D["painter thread<br/>light, denoising, pen"]
  E["the page in a hidden browser<br/>moves animals, Wick and sparks,<br/>draws nothing"] -- "30 times in a second:<br/>what has moved" --> D
  D -- "where the head is" --> E
  D --> F["display thread<br/>60 times in a second"]
  F --> G["glasses or window"]
  style B fill:#fde68a,color:#111
  style E fill:#fbcfe8,color:#111
  style D fill:#bfdbfe,color:#111
```

The painter follows one path of light for each pixel at half the size. A neural network of NVIDIA (DLSS Ray Reconstruction) makes a clean picture out of it, and then the pen draws on top. The first report explains this part, and it has hardly changed.

### What is different from the first report

| | 30 December, evening | Now |
|---|---|---|
| Walk in one piece | 530 m, one chapter and its surroundings | 3,670 m, twelve chapters |
| Animals, Wick, sparks | stood where the recording had found them | alive, and they notice the visitor |
| Leaving the trail | up to 26 m, through trees and walls | up to 100 m. Trees, walls, animals, steep slopes and deep water stop the visitor |
| Going to another chapter | separate places, one at a time | the keys N and B, inside the same walk |
| Recording | 156 MB | 1,503 MB |

Wick is the small companion with a lantern on its back. It walks ahead, waits, and looks back at the visitor.

### From nothing to the first step

`./glasses.sh` starts everything. It builds the program, and then looks for the file `scenes/walk/complete`. If it is not there, it runs `record.mjs` first, which writes that file at the very end, when all eight browsers have finished without an error. So a recording that was interrupted is made again at the next start. I tried this in a fresh copy of the code without any recording: it was made in 62 seconds, and then the walk opened. After that, it opens within about a second, and the hidden browser starts beside it. Ten seconds later the page has grown its own world around the visitor, and the animals begin to move.

## 2. What moves in this world

### Three ways to bring animals to life

The first report described how a recording had replaced a live connection between the page and the native program. That worked because each plant is placed by dice which depend only on its place. A square of land looks the same no matter who comes by, or when. An animal is the opposite. Where it stands depends on time, on chance, and on the visitor.

There were three ways to go on:

1. **Record the movement as well**, some seconds of it, and repeat it. This is the simplest one to run. But nobody would look at the visitor, Wick could not walk along, and the story could not go on.
2. **Write the animals again** in the native program. Then there would be two versions of every animal, and they would drift apart.
3. **Let the page run beside the walk**, and send what it moves. This keeps one author. Its price is a browser that runs all the time, and a stream of data whose size nobody knew.

### The measurement

So the size was measured first. A script stood at 17 places along the trail for 2.5 seconds each, let the page run, and compared the numbers of all copies from one step to the next. These are the most copies that changed in a single step, at ten of the 17 places:

| Meters | Chapter | Copies that move at once | Most of them belong to |
|---:|---|---:|---|
| 142 | Gorge | 179 | the diggers in the Hollow (85), two waterfalls (48) |
| 500 | Pasture | 3,876 | the herd (1,989), animals that carry rain (1,260) |
| 838 | Forest | 254 | a ship that trees have lifted (136), and those who live in it (80) |
| 1,160 | Gardens | 980 | a floating garden on ropes (433), the mother of the gourds (301) |
| 1,552 | Shallows | 2,751 | long-legged waders (2,000), a walking ferry (450) |
| 1,932 | White | 209 | a harp as high as a tower, and birds (171) |
| 2,640 | Dark | 38 | Wick (14), and notes that visitors have left (24) |
| 3,018 | Night Bloom | 142 | the giant flower (104) |
| 3,330 | Thirty Doors | 588 | doors (302), two sleepers who breathe (205) |
| 3,640 | Shore | 5,187 | a sleeping island (3,509), a herd (1,157) |

This is a sample and not a limit. Something rare that happens somewhere else, or after more than 2.5 seconds, is not in it. For the choice of a design the size was enough: thousands, and not hundreds of thousands. For comparison: at the twelve stops of section 8, between 11,000 and 450,000 copies are in the table of the native program.

The second result was as important as the first. During the whole measurement, no form changed its shape, and no part appeared or disappeared. Only the twelve numbers of a copy changed, and here and there how strongly it glows. An animal in this world is a set of stiff parts: a thigh, a shin, a scale. It walks because these parts are placed anew.

This makes the arithmetic short. A moving copy needs 15 numbers of 4 bytes: two for its name, twelve for its place, and one for its glow. At the pasture this is 3,876 × 60 bytes = 233 kilobytes for a message, or 7 megabytes in a second. That is little for one computer that talks to itself. The third way was chosen.

![Four pictures of the same meadow. The animal is seen from behind first, and then from the side](_assets/luma-019-walk-herd-turns.jpg)
*The herd in the native program, a picture every four seconds. The animal shows its back, turns to the side, and reaches out with a front leg.*

## 3. A page that draws nothing

### Stopping the picture and keeping the life

The page normally asks the browser before each picture whether it may draw, moves everybody a little, and draws. Drawing is the expensive part, and nobody would see it. `life.js` takes the loop apart and keeps the other half:

```js
window.requestAnimationFrame = () => 0   // the page's own loop ends here

for (;;) {
  land.step(dt, visitor, yaw, view)      // where everybody goes, the story
  stage.tick(clock, dt)                  // the new place of every part
  // compare with what was said last time, collect what is different
  visitor = await send(changes)          // the answer: where the head is
  await untilNextStep()                  // 30 times in a second
}
```

One round takes 2 to 4 ms of one processor core. The first attempt stopped at once with an error inside of the page. The page wants to know in which direction the visitor looks, and it had only been told where the visitor stands. An animal that looks back needs both.

The browser is started by the native program and ends with it. It was looked for after several runs, and no browser was left.

### A name that both sides understand

The message says "row 41 of mesh 7 of place 8 is here now". For this to mean something, the recording and the running page have to count in the same way. A mesh here is a list of copies that share a form. So the recorder writes two numbers beside every part of a place: which place it belongs to, and which mesh there. Then the page can name every part, and the loader knows in which row of its large table that part lies at this moment, if it is loaded at all.

It may not be loaded. The loader brings and drops surroundings while the page keeps talking. So the native program remembers the newest place of every part, loaded or not. When a herd comes into the table later, it gets what the page said last, and not what the recording knows.

Some things belong to no place: the sparks that gather around the visitor, and a giant that is seen as a hill on the horizon. The page has a fixed list of them, about 900, most of them unused at any moment. The recorder writes down this list, with the form of each entry and without a position. The native program keeps one row for each entry from the start, and leaves it empty. When the page says "entry 12 is here now", both sides mean the same spark, because both count the same list in the same order. The number of entries never changes while the page runs.

![Four pictures of a purple night meadow. In the last two, turquoise lights float above the flowers](_assets/luma-019-walk-sparks.jpg)
*At 2,990 meters in the Night Bloom, a picture every four seconds. Turquoise sparks rise out of the flowers. This belongs to the story, and the page decides when it happens. The yellow light at the lower edge is Wick, who has come up from behind.*

### From 30 messages to even motion

The page speaks 30 times in a second, and pairs are drawn whenever one is ready, for example 22 times in a second. If the painter simply took the newest message, a leg would sometimes make one step between two pairs and sometimes two. The eye sees this as a stutter.

So the painter shows the world 50 milliseconds late, and always finds a message before that moment and one behind it. An example with one hoof, which moves along x:

| | Clock | x of the hoof |
|---|---:|---:|
| message A | 10.000 s | 4.00 m |
| message B | 10.033 s | 4.06 m |
| a pair is drawn at 10.070 s, so it shows the moment | 10.020 s | 4.00 + .06 × 20/33 = 4.036 m |

The delay has to be larger than the time between two messages, or there would be no message B yet. 50 ms leaves room for one that comes 17 ms late. This number was chosen and not measured. If the page is later than that, the animal waits for a moment at the last place that is known.

A part that is more than three meters away from where it was in the last message is not moved evenly. It has been put somewhere else on purpose, and nobody should see it fly there.

There is a third place to remember. The network that cleans the picture reuses the pictures before it, so it has to know for each pixel where that spot was one pair ago. For a plant in the wind this can be calculated. For an animal it cannot, so each of its rows also keeps where it was *drawn* last. Without this, a walking animal would leave a smear behind.

![A porter with a high load on long legs, a gourd on tall legs, long legs in shallow water, and a machine with a tree on its deck](_assets/luma-019-walk-animals.jpg)
*Some of the others. The porter with its load and lamp in the forest at 964 meters. The mother of the gourds in the gardens. Waders in the Shallows, whose bodies are above the picture. The ferry, a machine that sleeps in the water with a tree on its deck.*

## 4. Three people inside the visitor's head

### The symptom

From 3,580 meters on, close to the end of the walk, both the export and the traced pictures had shown broad bands of color in front of everything. It was an open question on the task list whether this was a fault of the page or of the export.

### The cause

![Left, straw-colored bands fill the picture. Right, a beach with three small figures at the water](_assets/luma-019-walk-hat.jpg)
*Left: the last meters of the walk before the repair. These are not bands in the sky. One looks at a straw hat from inside. Right: the same place in the page afterwards. The three people sit at the water.*

Animals in this world notice travelers. A coneback lifts its head when a part called `traveler` comes near. The visitor has no body, so the page puts an invisible traveler where the visitor is. It finds this part by its name and moves it along with the head:

```ts
guests: placed.graph.find('traveler')
```

At the shore, three people sit and wait for the sunrise. They were made from the same part, because animals should notice them too. So the search found them as well, and the page moved all three to the visitor, hats and all.

The repair is one condition: only a traveler without a form of its own goes along.

```ts
guests: placed.graph.find('traveler').filter(g => !g.lines?.length)
```

Guessing from pictures did not lead there. Two lists did. The first one named everything around the eye at 3,630 meters: two large parts of the place called "others", both of them hats. The second one named everybody whom the page moves along with the visitor, for all 43 places. Only in "others" did these travelers have a body. This fault also existed in the browser, and the repair in `worlds/luma/long.ts` helps both renderers.

![Three figures with hats in front of a rising sun, a tent with a fire, an island with trees, and a field of lamps](_assets/luma-019-walk-shore.jpg)
*The shore now. The three at the water, and two waders behind them. A camp, with Wick in front of it. The island, which is an animal that sleeps with trees on its back. And the field of lamps before the shore, at 3,500 meters.*

## 5. Recording 3,670 meters

### The recorder

`record.mjs` opens the page, goes along the trail in steps of 8 meters, waits until everything around has grown, and writes down each square of land that it has not seen before. For the whole walk three things were added.

**Eight browsers at once.** Each one takes an eighth of the trail. The whole recording takes 62 seconds.

**Lines beside the trail.** Small plants are only grown within 44 meters of the visitor. Somebody who stands 80 meters beside the trail would stand on bare ground if the recorder had only followed the trail. So it also visits stops 55 and 110 meters to both sides, every 40 meters.

**Each place once.** The 43 places are visited one after another, so that everybody in them wakes up and is written down.

| In the files | Entries | Copies in them | MB |
|---|---:|---:|---:|
| forms | 11,485 | | 1,111 |
| pieces of land | 2,167 | | 305 |
| squares of plants | 5,854 | 1,085,260 | 70 |
| map of where one may walk | 1 | | 15 |
| parts of places, and walls | 1,180 | 14,911 | 2 |

Eight browsers do not know of each other, so everything near the border of two parts is written twice. The loader takes only the first one. Without the doubles there are 6,336 forms, 4,402 squares and 798,001 plants. Nearly half of the forms in the files are doubles, so the files could be a good deal smaller. It has not been worth the work so far.

### Is everything there?

A missing plant leaves no error behind. The loader can only miss what it knows about. So `check.mjs` compares the recording with something that was made in another way: 27 places that had been exported one by one for earlier pictures. For each copy within 40 meters of the visitor there, it looks for one at the same spot in the recording.

The first answer was alarming. At the pond with the flower, 2,397 of 6,848 copies had no partner in the recording, most of them grass. But the page lets small plants sink into the ground at the edge of what one sees, so their *height* depends on where the visitor stands. When only the place on the ground has to agree, 66 copies without a partner remain at the flower. At four of the 27 places nothing remains, at eight it is exactly 14, and right beside the herd it is 1,549. The question is then what these remaining ones are.

A rest that is explained too quickly is worth a second look. I first wrote that the rest was "only animals". But the list also had blossoms, branches, doors and window frames in it, and these do not sound like animals. So a second script looked at where each of these parts stands:

| What was at another spot | What it is |
|---|---|
| 14 parts at most places: legs, eyes, a lantern | Wick |
| blossoms and branches, about ten meters up | the tree on the deck of the ferry, which stands up and walks |
| doors, windows, gourds, 20 to 24 meters up | the cabins of a big wheel that turns |
| 14 strokes at a waterfall | falling water |
| hair, scales, claws, wings | animals |

All of it moves, so it stood somewhere else when the recording was made. When these are taken out, nothing remains: no plant and no landmark is missing at these 27 places. This says nothing about the kilometers between them, except that they were recorded in the same way.

![61 small pictures in order, from dark blue over green, turquoise, white, red and violet to a pink sunrise](_assets/luma-019-walk-all.jpg)
*The whole walk, a picture every 60 meters, from the Hollow before dawn to the sunrise at the sea. The animals were switched off for this tour.*

## 6. Where one may walk

### The map

The page keeps the visitor inside of a border that was drawn for each chapter, between 8 and 96 meters to each side. In some spots this is narrow. In the glasses, somebody who sees a hill will want to walk up. So the rule was made wider:

```
allowed = ( inside of the page's own border
            or ( slope at most 40 degrees  and  trail at most 100 m away ) )
          and water at most 55 cm deep
```

The recorder writes the answer as a map with one number for each square meter: below zero is allowed, above zero is not, and the farther above, the more it is forbidden. "Or" becomes the smaller of two such numbers, and "and" the larger one.

The page's border may be in the middle of a meadow. Then one can go on, as the slope is gentle. It may also follow a cliff, and then it stays. The map has 66.7 hectares on which one may walk. The 40 degrees and the 100 meters were chosen, and perhaps one can see the back of the scenery somewhere.

![A winding band in twelve colors with a white line in its middle, and dark lines where one cannot walk](_assets/luma-019-walk-map.jpg)
*Where one may walk, computed from the recording. White is the trail. Every color belongs to the nearest of the twelve stops of the keys N and B, so the borders between the colors are only roughly those of the chapters. Dark lines are walls and steep slopes: the gorge on the left, the terraces of the gardens, the canyon of the Dark.*

Along an edge of this map one slides instead of getting stuck. The program asks in which direction the number of the map rises, takes this part out of the step, and keeps the rest.

![Four views away from the trail: grass, night plants, red flowers in shallow water, and large roots](_assets/luma-019-walk-beside.jpg)
*Away from the trail, about 17 to 28 meters: the pasture, the Night Bloom, the Shallows, and the forest with the roots of its trees.*

### The trees that were too small

Trunks and rocks are circles that push the visitor out. The page has one radius for each kind of plant, and the recorder writes it beside every copy. Five test walks went straight away from the trail. One ended at a garden wall and one at a slope, and I wrote into the diary that trees stop the visitor.

None of the five walks had met a large tree. A later one, at 964 meters, was meant to meet an animal, and two of its four pictures were black. The walker was inside of a trunk.

![Two plans of the same trees. Left, a blue line passes through two legs of a tree. Right, it ends in front of the first leg](_assets/luma-019-walk-trees-plan.png)
*The trees at 964 meters, seen from above and computed from the recording. Black: where bark crosses the height of one meter. Red: what pushes the visitor out. Blue: the walk of the test, calculated with the same rule. These trees stand on a ring of legs. Before, the walker went through two of them.*

The recording was right: the page gives this tree a radius of 7.3 meters. The largest ones in the whole recording have 8.6. The mistake was in the search. To find the circles near the visitor quickly, they are sorted into square cells of 4 meters by their middle, and the search looks into the visitor's cell and the eight around it. A circle that is larger than a cell can touch the visitor although its middle lies two cells away. The code answered this problem in the wrong place:

```cpp
void stop(float x, float z, float r) {
  solid[cellOf(x, z)].push_back({x, z, std::min(r, 3.8f)});
}
```

With `std::min`, the search never misses a circle, because no circle is larger than what it can find. It also makes each giant tree half as wide, and says nothing about it. 946 trunks and rocks in the recording are larger than 3.8 meters, most of them in the forest. Now a circle goes into every cell that it touches, and the visitor's own cell is enough for the search.

Even the true circle is not enough. As the plan shows, some legs reach out of it, by up to 3.4 meters among the trees here. So the bark is cut through at a height of one meter when the walk is loaded, and small circles of 15 centimeters stand along the cut wherever it leaves the large circle.

![Left, a tree on many legs at some distance. Right, green bark fills most of the picture](_assets/luma-019-walk-tree-stops.jpg)
*The same walk afterwards: on the way to the tree, and at its end, 6.9 meters beside the trail. The walker stands in front of the leg and keeps pushing.*

More circles could also block the trail itself. So the program walks the whole trail once in its head when it starts, in steps of half a meter, and notes how far it is pushed. At 9 of 7,340 spots something pushes, by 46 centimeters at most. If it is ever more than 80, the program says so.

### Animals that are longer than their circle

The next picture that was wrong showed green skin and nothing else. This time it was the head of a coneback. The page has one circle for each large animal too, around its middle. These are the numbers, with the true size measured between 40 centimeters and 2.1 meters above the ground:

| Animal | Radius in the page | Reaches forward and back | To each side |
|---|---:|---:|---:|
| coneback | 1.7 m | 5.5 m | 2.1 m |
| coneback, the oldest one | 1.7 m | 6.9 m | 2.7 m |
| porter | 1.3 m | 2.9 m | 1.5 m |
| young coneback | 1.7 m | 1.6 to 2.8 m | .9 m |

So one can walk into the head of a coneback in the page as well. With glasses on this is unpleasant: one's own head is inside of an animal.

`life.js` now measures conebacks and porters once, when they wake up. Then it sends a row of circles from head to tail in the direction in which the animal stands, instead of the single one. The page itself still has the single circle. Waders and the mother of the gourds keep the page's circle, because one walks between their legs.

![Four pictures on the way to a scaled animal. In the last two, its scales fill the picture](_assets/luma-019-walk-coneback-stops.jpg)
*Walking straight at the herd. Between the third and the fourth picture the distance to the trail hardly changes any more: the walker stands in front of the animal and keeps pushing.*

### Walls that did not exist

The gardens have terraces with walls of dry stone. In the native renderer there were none, in no picture so far, and I had not noticed. The page keeps them in a list of their own, beside plants, land and places, and the exporter did not know this list. It was found while I went through everything that the page does not let one walk through.

## 7. Light for twelve chapters

### Comparing with the page

Each chapter has a line of numbers for its light: how strong the sun is, how much light the sky sheds, how thick the mist is. They had been set by looking at one place in each chapter. A chapter is 300 meters long, and the light in it changes. So the page and the native program were both photographed every 60 meters, 61 times, and laid side by side.

Three chapters were clearly wrong somewhere, and so was the dusk between two of them.

![Three views of a forest, above dark and below brighter with more haze](_assets/luma-019-walk-light-forest.jpg)
*The forest at 680, 740 and 800 meters. Above: before. Below: now, with three times as much light from the sky and more haze in the distance. Traced light reaches the ground of a dense forest only through a few holes. The page has no such problem, since it does not ask where its light comes from.*

![Two views of snow, above gray and below clearly blue](_assets/luma-019-walk-light-snow.jpg)
*Snow at 1,820 and 1,880 meters. The author of the page chose a blue for the shaded side of snow. The native program had used only half of it, as it does everywhere, so that shade is not counted twice. On snow, this blue is the whole picture, so here it counts completely.*

![Above, almost black plants and dark cups. Below, blue plants and white cups that shine](_assets/luma-019-walk-light-dark.jpg)
*Above: before. Below: now. Left, dusk at 2,480 meters, where the light of the next chapter came too early. Right, the white cups in the Dark at 2,720 meters, each with a small lamp inside.*

The cups took three attempts. First I thought that leaves need more glow of their own, then that footsteps wake them, as they wake other flowers there. Both ideas were tested and changed nothing. The look at the numbers of the plant settled it: the cup has no glow at all, only the pearl in it has. In the page, the twelve nearest lamps light everything around them, also through the wall of a cup. A traced lamp does not get through. Now pale cups with a lamp shine as if they were thin, in this chapter only. It is painted, and not computed.

### Footsteps

The page remembers where one has walked. In the Dark, steps wake the small white flowers, and in snow and sand prints stay for a while. The native program does this by itself, without asking the page, with the last 24 steps, 74 centimeters apart. A print fades between 6 and 26 seconds after the step.

![Four views of a dark canyon. One or two small flowers near the visitor shine white, all others are gray](_assets/luma-019-walk-flowers-wake.jpg)
*Walking backwards through the Dark. The flowers beside the trail are lit where somebody has just walked, and asleep farther away.*

### From chapter to chapter

N goes to the next chapter and B to the one before, to a spot in each from which one sees something at once. Everything there has to be loaded first, up to 450,000 copies. Until then the old place stays in view, for six seconds at most, instead of an empty one.

## 8. Speed and memory

### Pairs in a second

Measured in a window on the laptop, with animals, with nothing else on the graphics chip, standing still at the twelve stops of N. Each number is the middle one of three lines of the log, two seconds each.

| Chapter | Pairs/s | Place all copies | Light | DLSS | Pen | Copies in the table |
|---|---:|---:|---:|---:|---:|---:|
| Hollow | 20 | 3.5 ms | 27.1 ms | 6.1 ms | 11.3 ms | 395,000 |
| Gorge | 22 | 3.2 | 23.9 | 6.2 | 10.8 | 329,000 |
| Pasture | 29 | 4.2 | 13.7 | 6.1 | 8.3 | 451,000 |
| Forest | 19 | 3.8 | 29.1 | 6.3 | 11.6 | 421,000 |
| Gardens | 22 | 3.8 | 21.7 | 6.3 | 10.4 | 433,000 |
| Shallows | 34 | 1.7 | 12.9 | 6.4 | 6.6 | 29,000 |
| White | 49 | .5 | 5.1 | 6.2 | 6.8 | 11,000 |
| Basin | 28 | 2.3 | 17.8 | 6.1 | 8.3 | 232,000 |
| Dark | 28 | 1.0 | 17.6 | 6.3 | 8.3 | 20,000 |
| Night Bloom | 18 | 4.0 | 29.7 | 6.4 | 11.9 | 445,000 |
| Thirty Doors | 30 | 3.6 | 11.5 | 6.4 | 8.0 | 384,000 |
| Shore | 47 | .9 | 6.4 | 6.1 | 6.0 | 27,000 |

Two rows are worth reading together. The Dark has 20,000 copies and needs 17.6 ms for its light. Thirty Doors has 384,000 and needs 11.5. So the number of things in the table does not decide how long light takes. The pass that places all copies does grow with it, and it is the cheapest one. What makes the light slow has not been examined yet. Leaves that let light through and mist are the suspects.

An earlier version of this table had 11 pairs in a second for the Basin and for Thirty Doors. That was the loading after the jump and not the place. Six seconds were too short, and the clue was in the table itself: light and pen together took 22 to 25 ms there, and that does not fit to 11 pairs in a second.

The glasses show a new picture 60 times in a second. Between two pairs, the newest one is moved to where the head is by then. How 18 pairs in a second feel, only somebody who wears them can say.

### A walk of 3.4 kilometers

One test walked from 3 to 3,365 meters without a stop, at 13 meters in a second, about ten times as fast as a person walks. It took 5.5 minutes. The program ended normally, no browser stayed behind, the chip reached 82 °C, and four times something came late: the loader found something missing that should have been visible already.

The graphics memory grew all the time:

| At | Graphics memory |
|---:|---:|
| start | 2.1 GB |
| 1,043 m | 5.6 GB |
| 1,779 m | 9.0 GB |
| 3,097 m | 12.1 GB |
| 3,365 m | 12.9 GB |

Copies and land are given back when they are far behind. Forms of plants are not: once a form is on the chip, it stays. This was no decision. In the first 530 meters, with 2,245 forms, it had not been noticed. It ends when all 6,336 are loaded, and this laptop has 120 GB for processor and graphics together. So it is on the list and not urgent. On a graphics card with 12 GB, the walk would probably not reach the shore.

## 9. What I believed, and what turned out

**Animals need a connection with rules for everything that can go wrong.** The design document had planned this for the whole world: a shared clock, numbered messages, restarts. For 5,000 parts that only change their place, a message with the time and the new numbers was enough. Both programs run on the same computer, where messages arrive in order and none is lost. And the hard part had been taken out of the connection before: no square of land has to be complete before it may be shown, since all of them come from the file.

**Trees stop the visitor.** Plausible after five walks, and written down as a fact. But the walks had been chosen by chance, and large trees are rare. The recording could have named the best test: one of the largest trees, with 8.6 meters, stands at 685 meters, only 36 meters beside the trail.

**The page knows how large its animals are.** It has one number for each kind, written by hand. I took the number over without comparing it with the animal, although both were there to be measured.

**The rest of the comparison is animals.** It was animals, a wheel, water, and a tree on a machine. In the end nothing was missing. But if a part of the wheel that does not turn had been on the list, the sentence would have hidden it.

**The bands of color come from the export.** They came from the page, and had been there before.

## 10. What would be kept, and what would be done differently

*Keep: split the world by whether it changes.* The first half became a file and the second a small stream. Each of the two is much simpler than one mechanism for everything. The condition is that the border between them is clear, and here the page draws it: whatever belongs to a place may move, and nothing else does.

*Keep: measure before choosing.* The script that counted moving copies is short, and its answer decided between three ways.

*Differently: choose test walks from the data.* The widest trunk, the longest animal, the steepest slope, the narrowest gate. `check.mjs` asks whether everything has been recorded. A second script should ask whether everything that is recorded also stops somebody.

*Differently: write files into the project.* The pictures and helper scripts of this work lay in a folder that lives in memory, and the laptop was started again before this report was written. The scripts could be found in the log of the session. The pictures had to be taken again.

For somebody who builds something similar in five years:

- **Ask of every part of a world whether it changes, before asking how to send it.** The test is a script that compares all numbers from one step to the next. It fails if something changes only rarely, so it has to run where rare things happen.
- **If a data structure has a limit, solve it in the structure and never by changing the data.** `min(radius, 3.8)` made the search correct and the world wrong. A check for this: put in the largest thing there is, and ask at its edge.
- **A test that passes says something about the cases that it met.** Look at which ones it did not meet.
- **When a comparison leaves a rest, name every item of it.** A summary such as "only animals" is a guess about the rest.
- **Two things with the same name will be found by the same search.** The three people at the shore and the invisible visitor were both called `traveler`, and each was right on its own.

## 11. Twelve chapters

One picture from each chapter, all of them made for this report with the settings of commit `59122b6`.

![Huge mushrooms in dark blue light](_assets/luma-019-walk-01-hollow.jpg)
*1. Hollow, 20 m. Before dawn, under mushrooms that are larger than houses.*

![A gate of woven roots in front of a pale sun](_assets/luma-019-walk-02-gorge.jpg)
*2. Gorge, 140 m. A gate of woven roots, and the sun behind it.*

![A large wheel with red cabins on a green hill](_assets/luma-019-walk-03-pasture.jpg)
*3. Pasture, 440 m. A wheel with cabins for a village.*

![A green forest with hanging moss, and a small creature with a yellow lantern](_assets/luma-019-walk-04-forest.jpg)
*4. Forest, 800 m, with Wick. The two lights in the background belong to a ship that is stuck between the trees.*

![Red umbrella-shaped flowers over bright green leaves](_assets/luma-019-walk-05-gardens.jpg)
*5. Gardens, 1,040 m.*

![Two rows of striped bent necks over turquoise water](_assets/luma-019-walk-06-shallows.jpg)
*6. Shallows, 1,520 m. Two rows of bowed heads in the water. They open one after the other, from the entrance to the end.*

![A curved horn with many strings behind a slope of blue snow](_assets/luma-019-walk-07-white.jpg)
*7. White, 1,880 m. A horn as high as a tower, with strings to the ground. Nobody knows who has tied them.*

![Blue leaves and bottle-shaped trees in front of a low sun](_assets/luma-019-walk-08-basin.jpg)
*8. Basin, 2,300 m. The last sun of the day.*

![One yellow lamp and its mirror image between dark cliffs](_assets/luma-019-walk-09-dark.jpg)
*9. Dark, 2,660 m. One lamp over black water.*

![Orange, pink and turquoise mushroom caps under a purple sky](_assets/luma-019-walk-10-bloom.jpg)
*10. Night Bloom, 2,900 m. Caps that shine from inside.*

![A spiral tower with many lit doors under a green sky](_assets/luma-019-walk-11-doors.jpg)
*11. Thirty Doors, 3,260 m. A tower like a snail, with thirty lit doors.*

![A low sun over the sea, and a field of lamps](_assets/luma-019-walk-12-shore.jpg)
*12. Shore, 3,560 m.*

## 12. Checks that a reader can try

This needs an RTX Spark laptop, or at least an NVIDIA chip with ray tracing, but no glasses. `setup.sh` fetches the tools that are not in the repository, such as Chrome and a shader compiler. It has not been tried from an empty folder yet. The first start records the walk, which takes about a minute.

**A tree stops the walker.** This looks to the left at 964 meters and walks straight ahead:

```sh
cd /home/manuel/code/wesen/2026-12-17--luma-linux/pathtraced
./glasses.sh sim=1 window=1 still=1 at=964 turn=89 forward=1
```

Every two seconds a line in the terminal says how far beside the trail one is: `At 964 m, 4.6 m beside the trail`. The number has to rise to 6.9 and stay there, while bark fills the picture. If it goes on rising, the walker is inside of the tree. In the first seconds one may see something striped from very close. This is the load of the porter, who stands beside the trail here and is not awake yet.

**An animal stops the walker, and it is alive.** Now let the page talk as well:

```sh
LIVING_SAY=1 ./glasses.sh sim=1 window=1 still=1 at=456 turn=-87 forward=2
```

After about ten seconds the terminal says that the animals are awake. In my run, the number then rose to 20.9 and stayed between 20 and 22 for almost 20 seconds. Then the animal had walked out of the way, and the walker went on. It is a little different each time.

With `forward=4` this check fails, and I found out only while I tried the commands for this report. The walker then reaches the herd one second before the page is awake, walks into an animal that stops nobody yet, and comes out on its other side. So the gap of ten seconds after the start is real, and somebody who runs can meet it.

**The whole trail is free.** With `LIVING_SAY=1`, one of the first lines says `the trail: something pushes at 9 of 7340 spots, at most 0.46 m aside`. After a change to the world, this line shows whether something has grown over the trail.

These checks say nothing about comfort in the glasses, and nothing about obstacles that no walk has met yet.

## 13. Open questions and next steps

- Nobody has worn the complete walk. The first thing to find out is whether 18 to 22 pairs in a second are pleasant in the Night Bloom, the forest, the Hollow, the gorge and the gardens.
- What makes the light slow in a chapter with few copies?
- Give forms back when nobody needs them. Then a graphics card with less memory could do this as well.
- Sound and the words of the story. The page has both, and it already runs beside the walk.
- For about ten seconds after the start, the animals stand still and stop nobody. The recording knows where they stand during this time, so it could stop the visitor until the page takes over.
- A visible shaft of light in the forest, as the page has it, and stars over Thirty Doors.
- How warm does the laptop get in half an hour? It was 82 °C after five and a half minutes.
- Is there a spot within 100 meters from which one sees the back of the scenery?

## 14. Where things are

All files are in `/home/manuel/code/wesen/2026-12-17--luma-linux`, on the branch `luma-019-night-bloom-path-traced`, commit `59122b6`.

| File | What it does |
|---|---|
| `pathtraced/record.mjs` | records the walk in parts, and draws the map of where one may walk |
| `pathtraced/sender.js` | runs in the page and writes the messages. The first lines explain each kind |
| `pathtraced/life.js`, `living.mjs` | the page without drawing, and the browser around it |
| `pathtraced/living.hpp` | starts the browser and listens |
| `pathtraced/stream.hpp` | the table of copies, `live()` for motion, `keep()`, `stop()` and `roots()` for barriers |
| `pathtraced/chapters.txt` | the light of each chapter |
| `pathtraced/check.mjs` | compares the recording with places that were exported one by one |
| `worlds/luma/long.ts` | the page. Here the three people at the shore were repaired |

The diary (steps 16 to 19), the measurements and the small scripts are in `ttmp/2026/12/30/LUMA-019--night-bloom-path-traced-on-the-rtx-spark-and-in-the-glasses/`.

## Related notes

- [[PROJECT REPORT - LUMA-019 - Following light through a drawn world]]
- [[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]]
- [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now]]
- [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]]
