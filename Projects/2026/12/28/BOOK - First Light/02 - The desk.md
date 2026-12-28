---
title: '02 - The desk'
tags:
- book
- art-direction
- worlds
- tools
status: active
type: article
created: '2026-12-28'
---

# 2. The desk

After this chapter you know which file decides what in the picture, what the numbers mean, and how to see a change within ten seconds.

## Which file decides what

The walk lives in the folder `worlds/` of the [repository](https://github.com/wesen/2026-12-17--luma-linux). Four files do most of the work.

```text
luma/valley.js    the land: where the way leads, how high the ground is, which light falls on it
      |
luma/cast.js      the cast: what grows where, what stands where, who lives where
      |
luma/vast.js      puts both together around the walker, and lets go of what lies behind
      |
lib/stage.js      draws: surfaces, light, mist, water, sky, and the pen
```

As an artist you work in the first two. We will go into the other two only when the picture asks for something that they cannot do yet.

Places are given in metres along the way, and not as points on a map. `beside(164, 0)` is the middle of the trail after 164 metres, and `beside(304, 19)` lies 19 metres to the right of it. If you think "just after the bend, on the left", you can write it down like that.

## The numbers of a chapter

One line in `valley.js` describes the land and the light of a chapter. This is First Light before the work.

```js
{ id: 'gorge', palette: 'Opal Shallows', at: [46, -165],
  wide: 8, wall: 24, rough: [.9, 12], low: 1.1, trail: 0.6,
  sun: [-52, 13, .75], mist: 1.25, horizon: [0.5, 0.5], hour: 6.2, prints: 0.35, loud: .3 }
```

| Number | What it does to the picture |
| --- | --- |
| `wide` | How many metres of open floor there are on each side of the trail. Small values hide what comes, and large ones show it. |
| `wall` | How high the sides rise. Together with `wide` it decides how much sky one sees, and how much light comes in. |
| `rough` | Height and size of the hills on the floor. |
| `low` | How high the trail lies above the water, which is at 0 everywhere. |
| `sun` | Direction, height above the horizon, both in degrees, and strength. |
| `mist` | How soon the distance grows pale. |
| `horizon` | How high the painted hills on the sky are, and the size of what grows on them. |
| `palette` | A list of 29 colours for everything. |

The light belongs to the *way* and not to a clock. If you stand still, the sun stands still too. Between two chapters all these numbers change slowly into those of the next one.

Plants are rules in `cast.js`. Each names a kind, how many of it stand on 1000 square metres, and conditions.

```js
gorge: [['tuft', 130, { off: 1.9 }], ['boulder', 14, { off: 3.6, size: [.5, 1.8] }], …]
```

`off` keeps them away from the trail, in metres. `size` gives the smallest and the largest one. `clump` lets them gather in groups. Single things have a list of their own, `FIXED`, with a place for each.

## Seeing a change within seconds

The most important tool is a camera that needs no hands. It opens the world in a browser without a window, goes to the places that you name, and photographs them.

```sh
node $ticket/scripts/03-walk.mjs out 96 120 144 164 186 204 226 250 280 310 340 186:180
```

`$ticket` stands for the folder of the work ticket LUMA-017 in the repository, and the command runs in `worlds/`. A place such as `186:180` means: after 186 metres, turned round by 180 degrees. More numbers can follow for the tilt of the head, metres to the right and metres up. With `--glasses` the picture shows as little to each side as the glasses do.

On our computer the world is ready after about 4 seconds, and all twelve pictures are there after 7.5. That number changes how one works. When a try costs ten minutes, one tries what will probably succeed. When it costs ten seconds, one also tries the strange idea.

Two smaller tools help to look and to choose.

- `05-squint.sh out.jpg picture …` makes the three-tone pictures of the first chapter.
- `04-catalogue.mjs` photographs every model of the library in the colours of a chapter, and lists its height, its width and how many triangles it has.

![](_assets/02-catalogue.jpg)
*Part of the catalogue, in the colours of First Light. The very large models look pale here because the camera has to stand far away from them, and mist lies in between.*

The catalogue holds 224 models. The whole walk uses about eighty of them. Until this week it could not use any model that had been added to the textbook later, for a reason that has nothing to do with art. It is told in [[PROJECT REPORT - LUMA-018 - Why a gate from the book could not stand in the walk|the report on LUMA-018]].

Look at the numbers before you fall in love with a model. A single plant of the older kind can have 96,000 triangles, and a great tree of the newer kind, 24 metres high, has 11,000.

## A log for the pictures

Every round has a folder of its own with the same twelve pictures, and a few lines in a log: what we saw, what we changed, what came of it. The folders are in the ticket, under `various/stages/`. This book is made from them.

## What to take along

- **Give places in metres along the way.** A designer thinks "after the bend", and the numbers should say the same.
- **Make the way from a change to its picture as short as you can, before you begin.** It pays for itself on the first day.
- **Know the size and the price of a model before you choose it.**

## Try it

The gate shows itself too early, and a narrower gorge should hide it. So set `wide` of the gorge from 8 to 4, photograph the twelve places, and compare them with the pictures of the first chapter.

Is the gate hidden at 96 metres? And what has happened to the gate itself? Write down your answers before you look at ours.

![](_assets/02-try-narrow.jpg)
*The same twelve places with half the width.*

Half of the gate still shows at 96 metres, and at 120 metres all of it does. The guess was wrong, and the picture says why. The sides do not stand up like walls. They take 27 metres to rise by 24, so a narrow floor turns the gorge into a trough. Turf climbs up its sides, and the trunks of the gate sink into them.

We had thought of `wide` as "how narrow". It only says where the side *begins*. How abruptly it rises is another question, and there was no number for it. We took the change back, and [[00 - First Light - A workbook for the next artist|chapter 4]] adds that number.
