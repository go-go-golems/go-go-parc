---
title: "LUMA-019: Following light through a drawn world"
aliases:
  - Night Bloom path traced
  - The Long Waking with traced light
  - LUMA-019 path tracer
tags:
  - project
  - vr
  - path-tracing
  - vulkan
  - dlss
  - procedural-generation
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# Following light through a drawn world

The Long Waking is a walk of 3.7 kilometers through twelve landscapes, made by JavaScript programs and drawn with ink lines in a web browser. One wears VITURE Luma Ultra glasses for it, which follow the head. This report explains how the same world got a second renderer in one afternoon: a native program that follows light through the scene with the ray tracing hardware of an NVIDIA RTX Spark laptop, and still draws with a pen. It covers the way of a plant from the page to the graphics chip, the way of a ray of light, the timing that keeps the world still while the head turns, the light of twelve chapters, and the first stretch of 530 meters that can be walked from end to end.

The world itself is described in [[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]]. An earlier solution for moving heads is in [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now]]. Neither has to be read first.

> [!summary]
> - The page stays the only author of the world. The native program reads finished triangles, and it cuts the rules for painting leaves and bark out of the page's own shader text. So there is one world and not two that drift apart.
> - One path of light for each pixel at half the size, cleaned by a neural network (DLSS Ray Reconstruction), is enough for 41 to 49 pairs of pictures in a second, one for each eye, at the first place that was built: a pond with a giant flower.
> - The world jumped in fast turns because of a number that had been made up. Asking the display when a picture was really seen brought the error from 35 to 51 ms down to less than half a millisecond.
> - Light that is worked out and light that is painted count the same thing twice wherever they meet. Most faults of the day chapters were of this kind.
> - The design wanted two programs that talk to each other. A recording took their place, because every plant is placed by dice that depend only on where it stands.

**Status on 2026-12-30, evening.** Wind, water, spores and jellyfish move. The other animals stand still, and there is no story and no sound in this version. The twelve chapters can be visited one at a time in the glasses. The continuous walk of 530 meters has only been tested in a window of the laptop, with a simulated head. The code is on the branch `luma-019-night-bloom-path-traced`, which has not been pushed.

![](_assets/luma-019-place-mushrooms.jpg)
*The thicket of the Night Bloom. The mushrooms are the lamps here: everything one sees around them is lit by them. The pen decides from the light that arrives where its strokes are dense.*

## 1. System overview

There are three programs, and only the last one runs while somebody walks.

```mermaid
flowchart LR
  subgraph page["The page, in Chrome"]
    A["valley.js, vast.js<br/>grow plants and land"] --> B["stage.js<br/>paints them"]
  end
  subgraph tools["Tools, run once"]
    C["export.mjs / record.mjs<br/>read finished triangles"]
    D["shader.mjs<br/>cuts out the rules for painting"]
  end
  subgraph native["Native program, C++ and Vulkan"]
    E["loader thread<br/>what is around the walker"] --> F["painter thread<br/>light, DLSS, pen"]
    F --> G["display thread<br/>60 times in a second"]
  end
  A --> C --> E
  B --> D --> F
  H["glasses: pose of the head"] --> F
  H --> G
  G --> I["glasses: two pictures"]
  style C fill:#fde68a,color:#111
  style F fill:#bfdbfe,color:#111
  style G fill:#bbf7d0,color:#111
```

- **The page** is the world as it was before. It grows each kind of plant a few times, places thousands of copies, and makes land, landmarks and animals. Nothing in it was changed.
- **The tools** open the page in Chrome, let it build a place, and copy the triangles out of its memory. They also cut pieces of text out of its shaders.
- **The native program** has three threads. The *loader* fetches what comes near. The *painter* draws a pair of pictures, one for each eye, as fast as it can. The *display thread* answers every refresh of the glasses with the newest finished pair, moved to where the head is by then.

Five words have a fixed meaning from here on:

| Word | Meaning |
|---|---|
| pair | one finished picture for the left eye and one for the right eye, drawn for the same moment |
| refresh | the glasses show something new. This happens 60 times in a second, whether a new pair is ready or not |
| chapter | one of the twelve landscapes. They follow each other along one trail. Where two of them meet, light and plants go over from one into the other, over some tens of meters |
| the flower | the first place that was built, at 3,018 meters of the trail, in the tenth chapter, the Night Bloom |
| meters | how far along the trail a place lies |

The rest of this report follows one plant through these programs, from the page to the eye.

## 2. What the laptop can do

The first question was whether this machine can do it at all: an MSI Prestige N16 with an RTX Spark N1X, a processor and a graphics chip that share 120 GB of memory, under Linux on ARM64. The large game engines have no official editor for this combination, so a small renderer of our own was the shortest way. Vulkan offers ray tracing here, and DLSS Ray Reconstruction runs as well.

The first measurements were bad, and I took them for a known fault of the driver. The user remembered full speed from a few days before. They were right, and the reason was the charger:

| | 3 A charger | 5 A charger |
|---|---:|---:|
| clock under load | 845, falling to 676 MHz | 2541, settling near 2490 MHz |
| power of the chip | 5 to 8 W | 79 to 82 W |
| DLSS for both eyes | 23.1 ms | 5.1 ms |
| rays through a test meadow, both eyes | 2.2 ms | 1.1 ms |

With the weak charger, walking would have looked impossible. `cat /sys/class/power_supply/*/current_max` says which one is plugged in, and it belongs before every measurement on a laptop.

## 3. From the page to a triangle

### Forms and copies

A meadow of 30,000 plants is not 30,000 different plants. The page grows perhaps three reeds and places them often. The export keeps this division, because ray tracing hardware needs the same one:

| Word | Meaning | Numbers |
|---|---|---|
| form | the triangles of one material of one plant | 23 for each corner |
| copy | one place where a form stands | 25 for each copy |

| Numbers | For each corner of a form | For each copy |
|---:|---|---|
| 3 + 3 | place, and the direction in which the surface faces | |
| 2 + 2 | how far along the plant and across it, and how fast these two change | |
| 12 | | place, turn and size |
| 4 | which marks are printed on it, how old it looks, how much it glows | the same, if it is one value for the whole copy |
| 9 | three colors: in light, in shade, and at the tip | the same |

At the great flower, the first place that was exported, there are 415 forms and 248,965 copies, together 40.9 million triangles. 30,716 of these copies come from the page. The other 218,249 are tufts of grass and floating spores. The page has neither of them in this form: the native program plants them itself, on the land that it was given. They are never part of an export or a recording. Loading everything takes one to three seconds.

To find what a ray hits, the chip needs a search tree. Vulkan has two levels of them. Each form gets a *small tree* over its triangles, built once. One *large tree* over all copies says where each one stands, and is changed whenever something moves. A copy costs one row in the large tree, no matter how many triangles its form has.

### One painter for two renderers

A leaf in this world has stripes, spots and veins that a shader paints. Writing these rules again for the native program would have made a second painter, and from then on both would have had to be changed together. `shader.mjs` reads the text of `worlds/lib/stage.js` instead, cuts it at fixed words, and puts the pieces into the program for the light:

```js
// from here … to there
const paint = cut(WORDS.SURFACE, 'vec2 q=vec2(vLocal.x', '// #region light')
```

If somebody renames one of these places, the build stops with a message. That is wanted: a silent difference would be worse. The numbers that the page hands to its shaders, such as colors and the direction of the sun, are written into a small buffer.

![](_assets/luma-019-survey.jpg)
*Small photos along the walk, taken by the page, to choose the first two places by eye.*

### The first mistake

In the first pictures, every surface had the same color. The page stores colors as 16-bit numbers, and I had read them as 8-bit ones, so all of them were 257 times too bright and cut off at the top. A wrong picture was the only sign of it, since nothing failed.

## 4. One path of light

The page paints a leaf bright or dark by a formula that looks at the direction of the sun. It cannot know that a mushroom stands beside it. The native program follows light instead. It does so backwards, from the eye into the world, because only that light matters which arrives there.

```
follow(eye, direction):
  carried = white,  found = black
  repeat at most five times:
    where does this ray arrive?                                 (the hardware answers)
    if the mist catches it on the way:  add moonlight at that place, go on in a new direction
    if it leaves the world:             add the sky, stop
    if it is water:                     mirror it or let it in, by the angle
    add what the surface itself sheds   (a mushroom, a lamp)
    ask: can this point see the moon?   if yes, add moonlight
    carried = carried * color of the surface
    go on in a random direction from here
```

A path meets the glowing cap of a mushroom by chance. So one path says little, and the average of hundreds is a picture. A still picture with 900 paths for each of 1920 x 1200 pixels took 28 seconds at the flower.

Water, thin glass, damp ground and leaves that let light through are cases of this loop. The strength of each is chosen by what the page calls the *look* of a surface: a leaf is waxy and lets light through, a cap is moist, the ground has wet hollows in which lamps are mirrored.

![](_assets/luma-019-flower-three.jpg)
*The great flower. Above: the page. In the middle: traced light. Below: traced light and the pen.*

### Where physics is not the palette

Three corrections were needed so that the picture kept the painter's colors:

1. **A lamp sheds a paler light than it shows.** A pink lamp on a pink petal gives red, and after two or three meetings every color drifts towards the extreme.
2. **Only real lamps shed much light.** In the page, many leaves glow a little, because nothing else could light them. If each of them really shone, mint light would drown the forest.
3. **The moon is bluer than measured.**

These are decisions about art and not about physics. They stand together in `light.glsl`, so that somebody can disagree with them.

## 5. The pen

The first traced pictures looked like a very good film, and the ink of the original was gone. The request was to mix the two: "do you think you can kind of mix the comic book one with the raytracing somehow?"

The pen of the page works on its own simple light. Here it works on the light that arrives. For each pixel it does this:

1. **Outlines.** Look at the neighbors. If one of them belongs to another copy and lies farther away, there is an edge.
2. **Tones.** Divide the light by the color of the surface. What remains says how bright this spot is lit. Round it to steps of a little more than a factor of two, as a print has.
3. **Strokes.** Follow the plant: the coordinates *along* and *across* come from the page, so the strokes run the way the page would draw them. The darker the spot, the denser they are, and in the darkest places a second layer crosses the first.

![](_assets/luma-019-thicket-three.jpg)
*The thicket at 2,872 meters. The light gives the large masses, and the pen gives the forms.*

One rule matters for the glasses: a stroke must be tied to the surface and never to the display. A mark that stands still on the display while the head moves seems to float in front of the world. The report on LUMA-008 found several of these in the page, so the pen was built without them from the start.

![](_assets/luma-019-both-ribs.jpg)
*Both looks were kept. A key turns the ink off and on.*

![](_assets/luma-019-both-cathedral.jpg)

![](_assets/luma-019-both-blossom.jpg)
*By day the pen has less to do, as there is less shade. The forest and the Hanging Gardens, with and without it.*

![](_assets/luma-019-compare-page.jpg)
*The page for comparing: one drags the line between two versions of the same picture.*

## 6. From noise to a picture in 22 milliseconds

Nobody can wait 28 seconds while walking. The live version follows one path for each pixel, at half the width and half the height. That is about 1/3600 of the work of the still. The picture shows what is left:

![](_assets/luma-019-steps-mush.jpg)
*What the steps of one picture leave behind. The noise in 1 is all the light there is. 2 to 4 are free of noise, because they do not depend on chance: which way a surface faces, how far away it is, and what color it has. DLSS makes 5 from all of them, together with what it remembers of earlier pictures.*

![](_assets/luma-019-close-mush.jpg)
*A quarter of the width, enlarged. Left: single paths. In the middle: cleaned and twice as large. Right: with ink.*

DLSS Ray Reconstruction is a neural network from NVIDIA. It takes the noisy picture and the clean ones beside it, and it collects light over time. For that it has to know where each spot was in the picture before. This makes one rule: **everything that moves has to say so.** Two faults came from breaking it.

**The wrong sign.** Every picture is shifted by a part of a pixel, a different one each time, so that over time the network sees between the pixels. It has to be told by how much. With the wrong sign, every edge becomes double. A picture with each sign settled which one is right:

![](_assets/luma-019-jitter-sign.jpg)
*Two places, each with both signs.*

**Ripples and stars.** The network took moving ripples for noise and removed them, and stars as well. The ripples became part of the surface, with a motion of their own. The stars are smaller than a pixel of the small picture, so they are drawn afterwards, at full size.

A third fault of these days had another cause, and it ended the program with "device lost". The pen needs to know which copy each pixel shows. So a hidden picture stores the number of the copy, counted from 1, as a 32-bit float. Zero stands for the sky, and 16,777,215, the largest number that 24 bits can hold, stands for water. The pen skips both. Reading such a number back, the program added a half to round safely. For 16,777,215 this does not fit into a float any more: the result is 16,777,216. That is neither sky nor water, so the pen looked up copy number 16,777,216 in a table with 248,965 rows, and the chip read memory that did not exist. No half is added any more.

With two eyes at the flower, one pair takes about 22 ms: 10 for the light, 6 for DLSS, 6 for the pen and the glare. These are averages of the program's own log, with the wearer walking.

![](_assets/luma-019-live-page.jpg)
*The first live version sent its pictures to a browser, so that they could be seen before the glasses were involved.*

## 7. Two eyes and two clocks

### Showing a picture from where the head is now

A pair takes 22 ms and more, and the glasses show a new picture every 16.7 ms. The head does not wait for either. If the display showed a pair only as it was drawn, the world would hang on the head for as long as the drawing takes, and that makes people ill.

So the display thread moves each finished pair at every refresh. The painter hands over two things: the picture, and for every pixel how far away it is. For each pixel of the display, `warp.comp` then asks what one sees there from the new place:

```
guess: 400 meters away
five times:
  the point at this distance along my line of sight
  where was that point in the finished picture?
  how far away does the picture say it is there?      -> the next guess
take the color from there
```

![](_assets/luma-019-shown-from-elsewhere.jpg)
*A test of this step. Upper left: drawn from here. Upper right: the same picture, shown from another place. Lower left: really drawn from there. Lower right: the difference, three times as strong. The head was moved by 6 cm to the side and 5 cm forward and turned by 4.6 degrees. The mean difference fell from 23.2 to 3.4 of 255.*

LUMA-008 had solved the same task in the browser with a grid of triangles, and had set the search aside because of its many reads. On this chip the search takes 1.7 ms for both eyes, so the simpler program won. The choice depends on the hardware and not only on the method.

![](_assets/luma-019-first-in-the-glasses.jpg)
*The first picture kept from inside the glasses, about an hour after the first question. Getting there took a permission for the USB device, and the discovery that I had been talking to the microphone of the glasses.*

Before anybody put the glasses on, the program ran in a window with a head that sways by itself. Most later changes were tried there first:

![](_assets/luma-019-window.jpg)
*A window on the laptop, with a simulated head.*

### The beat of the display

After the first walk came the sentence that mattered most for this part: "it jitters a bit when i move my head rapidly".

The program has to guess where the head will be when a picture is *seen*, and that is later than when it is made:

```
        the correction begins      the refresh begins
                 |                         |
time  -----------+-------+-----------------+-----------+-------------->
                 | 1.7ms |  the desktop    |           |
                 | shift |  takes it over  |           the aim: the middle of this refresh.
                 | the   |                 |           The head is guessed for this moment
                 | pair  |                 |
```

I had written "20 ms ahead" without measuring it. In a turn of 150 degrees in a second, an error of 40 ms is 6 degrees. If that error always had the same size, the world would only lag. It changed from picture to picture, and a changing lag is a jitter.

Two extensions of Vulkan answer the question. `VK_KHR_present_id` gives each pair a number, and `VK_KHR_present_wait` lets a thread wait until the pair with this number is on the display. From these moments the program learns the beat of the display, and it aims at the middle of the next refresh.

![](_assets/luma-019-beat.png)
*Left: three times two seconds with the guess of 20 ms. Right: following the beat. Both were measured in the glasses, one after the other.*

With the made-up number, a pair was seen 35 to 51 ms later than the moment for which the head had been guessed. Now it is .1 to .4 ms later, once the first two seconds have passed. The wearer's answer was "very good." Later it became clear that the desktop needs the pair some time before the refresh. The program notes how long the longest correction of the last seconds has taken, and begins that long before the refresh, plus a reserve. With a reserve of 3.5 ms, 1.8 refreshes in two seconds were late. With 9 ms it was .3. The first number is from two minutes of wearing, and the second from 40 seconds in which the glasses lay on the table.

I had first suspected that the correction has to wait behind the drawing on the chip. The measurement ruled this out: it took 1.7 ms as a rule.

![](_assets/luma-019-after-the-beat.jpg)
*Kept from the glasses with the new timing. A still picture cannot show the difference. The line of numbers that the program writes every two seconds can.*

![](_assets/luma-019-two-eyes.jpg)
*One pair. The far shore lies 34 pixels further right for the right eye. Both eyes meet at a distance of 4 meters.*

## 8. A world that moves

At first everything stood still. Growing a new small tree for every plant in every moment would be exact and far too much work. The page has two numbers for each corner that say how far the wind moves it. The export lays one straight line through all corners of a form:

```
how far a point moves  =  still + lean * its height
```

This line takes the place of the numbers for single corners. So a whole copy leans at once, and leaning is just another matrix. A pass on the chip writes the new place of all 248,965 copies, and the large tree is stretched to fit. This takes .7 ms. Building the large tree anew takes 3.2 ms. At a single place, stretching is enough, because the same copies are there all the time. In section 10 this changes.

Two details decide whether this looks right. For everything that stands on the ground, `still` has to be zero, or its feet slide. And the marks on a leaf have to be painted where the leaf stands *without* wind, or they crawl over it.

![](_assets/luma-019-wind.jpg)
*Two moments, two thirds of a second apart, enlarged.*

The jellyfish of the Night Bloom also pulse and drift around their places. I had told the user that they do this in the page as well, and that was wrong. The page treats those near the flower as plants, and only their threads sway in the wind. Their drifting is a formula of the native program, and it stayed.

## 9. Twelve kinds of daylight

### The evidence

Before planning the rest of the walk, four other chapters were exported and drawn with the settings of the moonlit one. All shapes arrived. All four looked like a dull evening.

![](_assets/luma-019-four-chapters.jpg)
*Left: the page. Right: the same views with traced light and one setting for all.*

### Counting twice

The page paints its light with colors. A shadow in First Light is violet because a painter chose violet for it. The native program works out why a shadow is not black: the sky lights it. If the sky is colored, *and* the color for the shade is used, the color arrives twice, and red rocks turn into neon. Each of these had to be given to one side only:

| What | Who decides now |
|---|---|
| how bright a spot is | the traced light |
| color where the sun arrives | the painter's color for light |
| color of all other light | the painter's color for shade, at the usual brightness |
| color of the light from the sky | almost neutral by day, since the shade has its hue already |
| haze over what is far away | the page's own formula |

The most useful experiment was to switch everything off except the sun. It showed at once that the sunlight was right, and that the light of the sky drowned it:

![](_assets/luma-019-sun-alone.jpg)
*The pasture, lit by nothing but the sun.*

### A painted sky after a darkroom

The last step of the renderer squeezes the endless range of light into what a display can show: a brightness *L* becomes 1 − e^(−1.05 L). A sky that the page painted at .8 would come out of this at .57, grey and dull. So the sky is stretched by the inverse before: *L* = −ln(1 − .8) / 1.05 = 1.53. The darkroom turns 1.53 into .8 again. The sky ends up in the painter's colors, and it still lights the land.

### One line for each chapter

What remains is chosen by eye. A text file has one line for each chapter, and the program reads it again while somebody is wearing the glasses:

```
gorge      sun=7   disc=1.5 sky=.75 mist=.004 glow=4  exposure=1    night=0   …
bloom      sun=3   disc=4.3 sky=2.1 mist=.008 glow=3  exposure=1.4  night=1   …
```

| Number | Meaning |
|---|---|
| `sun`, `disc` | how strong the sun or moon is, and how large. A large one makes soft shadows |
| `sky` | how much light the sky sheds |
| `mist` | how much the air catches light |
| `glow` | how strong lamps and mushrooms are |
| `exposure` | how bright the picture gets |
| `night` | 1: blue moonlight and a dark sky, as in the Night Bloom. 0: the colors of the page |
| `light` | how bright the pen thinks the scene is. A larger number means fewer strokes |

![](_assets/luma-019-page-and-traced.jpg)
*All twelve chapters. Left the page, right the live program.*

![](_assets/luma-019-rocks-and-snow.jpg)
*Rocks and snow came out too dark at first, because the pen drew too many strokes. The number `light` now says for each chapter how dark a spot has to be before the pen begins.*

The forest needed something special. Real crowns let hardly any sunlight through, and the page does not try: a function called `canopySun()` paints flecks of sun on the ground. This function is part of the shader text that `shader.mjs` cuts out, so the native program has it as well, and uses it to decide where the sun comes through. The function only knows places on the ground. A point high up in the mist is therefore moved along the direction of the sun until it reaches the ground, and is lit if there is a fleck:

```
is this point in the mist lit?
  foot = point - sun direction * (height of the point / height of the sun direction)
  canopySun(foot) > 0
```

This puts a shaft of light above every fleck. In theory one should see it. In the pictures no clear shaft can be seen yet, while the page has one there that is simply painted. Why is open.

![](_assets/luma-019-steps-gate.jpg)
*The steps of one picture by day, at the gate of First Light. The noise is far weaker than in the thicket: at almost every point the program can ask the sun directly, and does not depend on meeting a lamp by chance.*

![](_assets/luma-019-close-gate.jpg)
*Enlarged: single paths, cleaned, and with ink. The dark dots on the sun are paths that the mist has caught.*

### No restart between chapters

At first, a change of chapter started the program again. That took 10 to 12 seconds, it reset what "straight ahead" means, and once it got stuck because the glasses were still changing their mode. The reason for the restart was that each place had a program of its own, with its colors written into it as constants. When these numbers moved into a buffer, one program was enough. The other chapters now load while somebody already looks around, and a key goes from one to the next. Still pictures from before and after this change differ by .0000005 on average at the gate of First Light, where the average light is .39.

## 10. Walking through the Night Bloom

### The plan, and what replaced it

The design document planned two programs that run at the same time. The page would go on building the world around the walker and send each new plant to the native program, which would send back where the head is. The document has a list of eleven messages, a shared clock, and rules for the case that one side stops. A review found more than a dozen weak points in it, many of them in exactly this conversation between the two: no shared clock, no restart, no answer to the question when a square is complete.

When it was time to build it, a property of the page made most of this unnecessary. Plants live in squares. The dice for each square depend on the square's own place and on nothing else:

```js
const roll = dice(this.seed, CHAPTERS.indexOf(land), own ?? e, c.i, c.j)
```

So the same square is the same square, whenever somebody comes and from whichever side. **A world with this property can be recorded once.** `record.mjs` opens the page, goes along the trail in steps of 8 meters, waits until everything around it has grown, and writes down each square that it has not seen before. For 530 meters this takes 37 seconds and gives 156 MB:

| What | Entries in the file | Copies in them | MB |
|---|---:|---:|---:|
| forms | 2,245 | | 125.8 |
| plants: which forms one has when it is near, far or distant | 548 | | .1 |
| squares of plants | 552 | 112,638 | 7.2 |
| pieces of land | 150 | 150 | 21.1 |
| parts of landmarks and animals | 1,107 | 14,835 | 1.5 |

The document had listed this choice as a by-product, "for tests and for demonstrations". Its reason against it still holds: a recording has no Wick who walks along, no story and no sound. But these are small and few, and the plants are large and many. The two can be solved separately.

The recording was checked against the export of the flower, without the land and without the grass that the native program adds. Of the 30,674 copies there, 85 were missing. Most of these move: 51 sparks, 19 seeds, and the parts of Wick, the small companion with the lamp.

### What is there around a walker

![](_assets/luma-019-map.jpg)
*The surroundings at 2,940 meters, seen from above, computed from the recording. White: the trail. Pink: small plants, within 44 meters. Green: middle ones, within 95. Violet: large ones, within 190. The pale dots are recorded, and not loaded at this moment. Small plants are missing far from the trail, since the recorder never went there.*

The loader thread looks at the place of the walker every few hundredths of a second. It fetches what comes near, the nearest first, and lets go of what lies 24 meters beyond its limit. The painter only takes over finished pieces, between two pictures.

One table holds all copies. Every row says not only where a plant stands, but also which forms it can have. A pass on the chip visits every row before each pair:

```
for each row:
  distance to the walker
  near, far or distant form?      it keeps the old one until 10 percent beyond the border,
                                  so that nothing flickers
  at the edge of what one sees?   then it sinks into the ground, as in the page
  a tuft of grass?                gone, if its dice is above the density at this distance
  lean in the wind, and write the row of the large tree
```

**Grass** shows why the dice matter. Close to the feet there are 260 tufts on a square meter, and that would be far too many for 45 meters around. If patches changed from dense to thin, one would see it happen. Every tuft has a dice between 0 and 1 instead, and the density falls smoothly with the distance. A tuft shrinks away when the density passes its own number. Each one goes at another moment, and the eye finds nothing to hold on to.

### Three things that went wrong

**The table was full.** 700,000 rows were used up, although about 400,000 were needed. A patch of grass lies in the table as one piece without gaps. When one comes nearer, it needs more tufts, so it gets a new, larger piece, and the old one becomes a hole:

```
[ patch A: 900 ][ patch B: 700 ][ patch C: 800 ]
A needs 950:
[ hole:   900 ][ patch B: 700 ][ patch C: 800 ][ patch A: 950 ]
B needs 740, and takes the hole:
[ B: 740 ][160][ hole:   700 ][ patch C: 800 ][ patch A: 950 ]
```

The rest of 160 rows is too small for any patch. Every patch did this again and again, in steps of two percent. Now a patch knows only four amounts of grass, so it moves seldom, and pieces of the same size fit into each other's holes. Patches are 4 meters wide instead of 8, so less grass counts as near. And a piece takes the smallest hole that fits. Between 360,000 and 480,000 rows are in use since then.

**A bright fog at the mouth of the canyon.** The chapter called The Dark needs a strong factor for its weak moon: 40, against 3 in the Night Bloom. Along the trail, the first one goes over into the second one between about 2,780 and 2,900 meters, and there the factor was mixed. But the page turns its own moon up as well there, from .05 to .36 within 60 meters. A factor that was still high met a moon that was already bright:

![](_assets/luma-019-canyon-mouth.jpg)
*Above: factors mixed, between 2,804 and 2,816 meters, and between 2,829 and 2,844. Below: the light itself mixed.*

Now the program mixes how much light *arrives* in each of the two chapters, and works out the factor from that. This is the double counting of section 9 again, in time instead of color.

**A change that was not there.** One of my edits did not go in, because the text that it looked for was slightly different. The commands after it ran all the same: the build had nothing to do, and the measurement was one of the old program. The message about the failed edit stood right above numbers that were almost the ones from before. Since then, the build only starts if the edit went in.

### The result

![](_assets/luma-019-walk.jpg)
*The mouth of the canyon, the thicket, the meadow, and the way towards Thirty Doors.*

At 9 meters in a second, nearly twice the speed of running, no square was missing when it should have been visible. In a window on the laptop, the program drew 24 to 27 pairs in a second in most places and 18 to 21 in the thicket. While somebody walks, copies come, go and change their form all the time. A tree cannot be stretched to fit that, so it is built anew for every pair now. This and the pass over the table take 2.4 to 4.9 ms.

## 11. Where the result differs from the design

| The design said | What was built | Why, and what is left |
|---|---|---|
| The page runs alongside and sends the world | A recording | Squares never change. Animals, story and sound still need an answer |
| The two distances for the forms come from the page: 7 and 18 meters and more | 28 and 60 meters and more | Traced light shows coarse leaves. There is enough memory |
| A fence tells when a row can be used again | The painter waits for the end of each pair anyway | One pair at a time is simpler. It leaves some of the chip unused |
| Choosing between near and distant forms, and grass that comes along, belong to the step before walking | They came together with walking | They can only be judged while one walks |
| Room for 600,000 copies | 700,000 | A guess in both cases. Now it is known that 480,000 are used |
| At least 40 pairs in a second everywhere | 18 to 27 in the test in a window | Not reached. In the glasses it has not been measured |

## 12. What I believed, and what turned out

**The driver is broken.** Plausible, because others had reported such a fault. The user's memory of a faster run put it in doubt, and a charger was the answer. When a measurement disagrees with somebody's experience, both deserve to be looked into.

**Walking will take 45 to 60 ms for a pair.** It took 22. I had counted as if every step got slower in proportion to the pixels.

**20 ms ahead is about right.** It was never measured. The error was as large as two to three refreshes.

**More realism is better.** The first traced pictures were impressive, and something was missing. The request for the pen came from the user, and both looks were kept.

**The connection between the two programs is the hard part.** It was the hard part of the *design*. The plants did not need it.

**A day is a night with more light.** Moonlight hides whether a color was counted twice. Daylight does not.

## 13. What would be kept, and what would be done differently

Three decisions were worth it and would be made again under the same conditions.

*Read finished triangles, and borrow the paint.* This gave real plants within half an hour. It holds as long as the page can be opened by a script, and as long as its shaders are plain text.

*Look before speed.* Stills of two places decided whether to go on at all, before any work on walking.

*Let the program measure itself.* Every two seconds it writes how late it was, and what took how long. Both the jitter and the full table were found in this line.

Two things would be done differently. The beat of the display belongs into the first version for glasses and not into the second one. And the question "what in this world never changes?" would come before the question how two programs talk.

For somebody who builds something similar in five years, on hardware that does not exist yet, these are the parts that should still hold:

- **If the content depends only on the place, a live connection can become a file.** The test is to visit the same place from two sides and compare. It fails as soon as anything random depends on the order of visits.
- **Aim at the moment in which a picture is seen, and measure that moment.** A constant error is a lag. A changing one is a jitter, and it is much worse.
- **When something painted meets something computed, write down who owns each part of the color.** Whatever has two owners is counted twice. Mix the result and not the factors.
- **Give each thing its own threshold instead of giving groups a common one.** This hides the change of density in grass, and it works for everything that has to become less with distance.

## 14. Seventeen places

These are still pictures with 700 paths for each of 2560 x 1600 pixels. Each one took between 12 seconds and two minutes, without the time for loading. The hours are the ones that the page gives to these places.

![](_assets/luma-019-place-shell.jpg)
*4:36. The shell house, in the Hollow.*

![](_assets/luma-019-place-gorge.jpg)
*6:12. The gate, in First Light. The sun got its glare only for these pictures. Before, it was a flat disc.*

![](_assets/luma-019-place-lake.jpg)
*6:12. The house on the lake.*

![](_assets/luma-019-place-wheel.jpg)
*8:30. The wheel in the Open Pasture.*

![](_assets/luma-019-place-pangolins.jpg)
*8:30. The large ones, grazing.*

![](_assets/luma-019-place-cathedral.jpg)
*11:30. A hat in the clearing, in the Moss Cathedral.*

![](_assets/luma-019-place-blossom.jpg)
*13:30. The Hanging Gardens.*

![](_assets/luma-019-place-striders.jpg)
*15:30. Striders in the Opal Shallows.*

![](_assets/luma-019-place-heart.jpg)
*15:30. The heart in the water.*

![](_assets/luma-019-place-white.jpg)
*16:36. The Long White. Somebody left a cup.*

![](_assets/luma-019-place-ribs.jpg)
*18:18. A camp among the bones, Where the Large Ones Lay Down.*

![](_assets/luma-019-place-lantern.jpg)
*20:30. One lantern in the Dark.*

![](_assets/luma-019-place-flower.jpg)
*23:00. The great flower of the Night Bloom.*

![](_assets/luma-019-place-tower.jpg)
*3:00. The tower under the moon, in Thirty Doors.*

![](_assets/luma-019-place-shore.jpg)
*4:33. The boat on the Shore.*

![](_assets/luma-019-place-lamps.jpg)
*5:21. Lamps before sunrise.*

The seventeenth is the thicket at the top of this report. A small web page shows all of them, with and without ink, to devices on the home network:

![](_assets/luma-019-gallery-page.jpg)
*The gallery on a computer and on a phone.*

## 15. A check that a reader can try

This needs the laptop described in section 2, but no glasses. `setup.sh` fetches the parts that are not in the repository. It has not been tried from an empty folder yet.

```sh
cd /home/manuel/code/wesen/2026-12-17--luma-linux/pathtraced
./glasses.sh walk sim=1 window=1 stroll=4.8
```

The first start records the walk, which takes less than a minute. Later starts use the same file. Then a window opens at 2,770 meters, still in the Dark, and the picture moves along the trail by itself at the speed of a runner, towards the end at 3,230 meters. Watch two things.

1. **The mouth of the canyon**, between 2,782 and 2,812 meters, after three to nine seconds. The light has to change without a flash. A flash would mean that a factor is mixed somewhere, and not the light.
2. **The end of each line in the terminal**: `At 2872 m, 519000 rows, 463000 in use, 0 changes wait, 0 times something came late`. This means: the table is 519,000 rows long, and 463,000 of them are used. The rest are holes. No finished piece is waiting for the painter. And since the last line, the loader has not once found something missing that should have been visible already. This last number should stay 0.

This check does not say how it feels in the glasses. The window also competes with the desktop for refreshes, so the numbers about late refreshes in it mean nothing for the glasses. And it cannot show a plant that the recorder has never seen: the loader only misses what it knows about.

## 16. Open questions and next steps

- Nobody has worn the continuous walk yet. Does the thicket, with 18 to 21 pairs in a second, feel smooth?
- Animals. Wick, the grazing giants and the sparks have a will of their own, and the recording froze them.
- The program holds one within 26 meters of the trail, because little was recorded beyond that. Nothing stops one from walking through a tree.
- The other eleven chapters have to be recorded, and the light between them checked in the way of the canyon.
- White trumpets in the Dark and the ferns of the forest are too dark with traced light. The page lets them glow by themselves.
- How warm does the laptop get in half an hour? After two minutes the chip was at 81 °C.

## 17. Where things are

| File in `pathtraced/` | What it does |
|---|---|
| `light.glsl` | materials, mist, water, sky, and the path of light |
| `live.comp` | the steps of a live picture: light, pen, glare, darkroom, and the pass that places all copies |
| `warp.comp` | shows a finished pair from where the head is now |
| `walk.hpp`, `world.hpp` | Vulkan, DLSS, and the order of the steps |
| `glasses.cpp` | tracking, the beat of the display, and the threads |
| `stream.hpp` | what is around the walker, the table, and the grass |
| `sender.js`, `record.mjs`, `export.mjs` | get the world out of the page |
| `shader.mjs` | cuts the paint out of the page's shaders |
| `chapters.txt` | the light of each chapter |

The diary, the design document with its reviews, and the measurements are in the repository, in `ttmp/2026/12/30/LUMA-019--night-bloom-path-traced-on-the-rtx-spark-and-in-the-glasses/`.

## Related notes

- [[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]]
- [[PROJECT REPORT - LUMA-008 - Carrying a finished picture to where the eye is now]]
- [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]]
- [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]]
- [[PROJECT REPORT - LUMA-018 - Why a gate from the book could not stand in the walk]]
