---
title: 'LUMA-018: Why a gate from the book could not stand in the walk'
aliases:
- LUMA-018
- One library for the walk and the book
tags:
- project
- webgl
- javascript
- stereoscopy
- performance
status: active
type: project
created: '2026-12-28'
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# Why a gate from the book could not stand in the walk

One repository holds two programs that draw landscapes. The first is an interactive textbook, *Programs that write worlds*. Its examples are short programs in JavaScript, and each one draws a scene in the browser. The second is a walk of 3.7 kilometres for VR glasses, from before dawn to the next morning. Below they are called *the book* and *the walk*.

Chapter 28 of the book contains the model of a gate: two trees made of cables that have grown together over a path. We wanted it to stand in the walk. Both programs use a library with the same name and nearly the same files, so the obvious experiment is to build the gate with the book's library and to hand it to the walk. It ends with this message:

```text
Cannot read properties of undefined (reading 'name')
```

At the end of 28 December the gate was standing in the walk. This report explains what had to be understood before that worked, and which of our first explanations were wrong. Four of them were, and each had looked reasonable.

> [!summary]
> The two programs had loaded two copies of one library, and each copy marked its objects with a private key of its own. The walk now runs on the newer copy, with its changes for two eyes merged in. Its pictures stayed the same up to small rounding differences, and no slowdown could be measured.
>
> The more general results concern the tests. A comparison of old content cannot find faults that only new content reaches. A difference of 11% between two programs disappeared when both took turns inside one browser.
>
> Nobody has looked at the result through the glasses yet.

## Two copies of the same code are two different programs

The library builds scenes from *parts*. A part is a description, such as "a trunk, 35 metres high, with ten limbs". A second function, `compile`, turns the description into a list of placed pieces. To read a part, `compile` has to find the description inside the object. It is stored under a key that no other code can use by accident:

```js
const STATE = Symbol('state')
```

`Symbol('state')` returns a new and unique value on every call. The text in brackets is only a label for people. In JavaScript a module runs once for each address from which it is loaded. If two folders hold a copy of `core.js`, that line runs twice and gives two keys.

Two small files reproduce the whole fault. Save this as `part.mjs`:

```js
const STATE = Symbol('state')
export const part = name => ({ [STATE]: { name } })
export const nameOf = p => p[STATE].name
```

And this as `try.mjs`, in the same folder:

```js
const walk = await import('./part.mjs?walk'), book = await import('./part.mjs?book')
console.log(walk.nameOf(walk.part('lamp')))
console.log(walk.nameOf(book.part('gate')))
```

The question mark makes two addresses out of one file. `node try.mjs` prints `lamp` and then stops with the message from above. The file is identical both times. The gate has a name, but it lies under a key that the first copy has never seen.

Our plan of the same morning said that models of the book would have to be rebuilt by hand for the walk. That was the first wrong explanation. For one test we replaced the keys in both copies by `Symbol.for(…)`, which returns the same key for the same text everywhere. A scene of chapter 28 takes its models from two collections, called kits. All 31 models that it asked for could then be read at once. The descriptions had been compatible all along.

## Choosing one library

Sharing the keys would have been a change of three lines. It would also have shipped the library twice, and the walk would still have lacked everything that the book's renderer can do. So the walk had to move to the newer copy. The difficulty was that our copy contained changes of our own. Glasses need two pictures of every moment, one for each eye. Drawing everything twice takes too long, so we had changed the renderer to share work between the two pictures. That work must not get lost.

| | Copy in the walk | Copy in the book |
| --- | --- | --- |
| Date | 23 December | 25 December |
| Files | 89 | 298 |
| Special strength | two pictures per moment, 3.7 km | plants that follow rules, stories, sound |

[[PROJECT REPORT - LUMA-011 - How Worlds renders a textbook scene for two eyes|An earlier study]] had tried to replace the walk's folder with the book's. The program did not start, because our additions were missing. The study counted nine places in the renderer where both sides had changed the same lines, and kept the copies apart. The number nine says how often two edits touch. It does not say whether they contradict each other. Reading the nine places answered that: each side had added something, and all additions could stay.

Such a merge needs a common ancestor. We had one, because the first import had been committed without any change before our work began. Git compares each side with that ancestor and combines what does not touch.

```mermaid
flowchart LR
    A["First import, unchanged"] --> B["Our changes for two eyes"]
    A --> C["Library of 25 December"]
    B --> D["Three-way merge"]
    C --> D
    D --> E["Walk on the new library"]
    style A fill:#d8eee2,color:#153923
```

The new state keeps this property. Commit `5bfa46f` holds the delivered files and nothing else. Commit `9cad6f3` holds our changes. The next release can be merged with the first of them as its ancestor.

### Replacements that fail without a word

One part of our work was invisible to Git. For the glasses, some lines of the shaders are replaced while the program starts. A shader is a small program on the graphics chip. In print, an outline may tremble depending on its position in the picture. In glasses that pattern would stay fixed to the display and slide over the landscape when the head turns. So these lines are searched for and exchanged:

```js
text = text.replace(/vec2 wob=[^;]*;/, 'const vec2 wob=vec2(0.);')
```

If the library writes that line differently one day, `replace` finds nothing and returns the text unchanged. There is no error, and the fault can only be seen by a person who moves. The program now records which replacements took place and stops when one is missing. Our first version of this check stopped every start, because it ran before the outline shader had been built. The check has to run when a shader is rewritten, not when the stage is created.

## What the old pictures could not show

We drew one picture in each of the twelve chapters with both libraries. The largest difference in any colour channel was 7 of 255. The unit tests and the test of both eyes passed as well. That result was correct, and it was easy to conclude too much from it. All those pictures contain only the plants that the walk already had. As soon as something from the book was drawn, three faults appeared that no earlier picture could have shown.

**A name that one side did not know.** One picture needs the scene several times: seen from the sun for the shadows, from below for the reflection in water, and from the eye. Each of these is called a pass and has a name. Before a pass, the renderer makes a list of the plants that are visible in it. In the walk there is one more pass. The right eye takes most of its pixels from the left picture and draws only what the left eye could not see. Our code calls this pass `gaps`. The book's plant renderer keeps its lists under the names `eye`, `mirror` and `sun`. It looked up `gaps`, found nothing and crashed. A method `groupOf` now says which list serves a pass.

**Trees without crowns.** A tree that is far away needs fewer triangles. So the walk asks each model for simpler versions of itself, with 30% and 12% of the detail, and the model decides what it leaves out. The gate returned with torn crowns. We first suspected that our renderer lacked the book's shader for painted leaves. This was the second wrong explanation. With the merged renderer, which has that shader, the crowns were just as torn. When we asked for full detail, they were whole. The model has a middle form of its own, and asking for at least half of the detail selects it:

| Request for the far views | Triangles, far | Triangles, very far | Crowns |
| --- | ---: | ---: | --- |
| 30% and 12% | 1,905 | 1,806 | torn |
| at least 50% | 8,816 | 5,545 | whole |
| 100% | 18,157 | 9,439 | whole |

We had already designed a new switch for such models. It was not needed.

**Colours that were left behind.** A plant may consist of hundreds of pieces, and placing them all while somebody walks would take too long. So the walk joins them into one surface before it starts. We call this welding. The welding code copied positions, directions and one colour per piece. The gate is a single large piece with twelve colours, some of which glow, stored at its corners. Welding dropped them without an error. A colour is stored as a name such as `slate`. Each chapter of the walk has a palette that says what `slate` looks like there. So the corner colours are now mixed when a palette is prepared, in `inksOf` in `worlds/luma/vast.js`.

![The gate in First Light: from 40 metres before it, and below both eyes from 24 metres](_assets/luma-018-gate-in-first-light.jpg)

The two small pictures at the bottom are the left and the right eye. The glowing lines on the posts are the colours that had been lost.

## Eleven percent that were not there

The third wrong explanation was a measurement. We timed how long the graphics chip needs for one eye in the chapter Night Bloom, and started the two versions one after the other, four times each:

| Version | Time per eye, ms |
| --- | --- |
| Old library | 7.37, 7.37, 7.55, 7.79 |
| New library | 8.08, 8.23, 8.45, 8.75 |

Every run of the new version is slower than every run of the old one. It looks like a clear result, and it went into the design guide as "about 11%". There was even a plausible cause: the new shader contains code for painted leaves that the walk never uses.

We removed that code and measured again, in a session with four runs of each variant. The new library now took 7.40 to 7.82 ms, and the old one 7.55 to 7.69. There was nothing left for the removal to improve. We do not know what had slowed down the first four runs. Each run starts a new browser, and the chip can change its speed and other programs can start in between. Eight runs that follow each other within a minute can share such conditions, so they are not eight independent observations.

The next experiment removed that weakness. Both versions are open in one browser and draw in turns, one picture each, 40 times. Each pair gives one difference. A control runs the old version against itself, to show how large a difference can be when there is none.

| Place | New minus old, ms | Old minus old, ms |
| --- | ---: | ---: |
| Night Bloom | 0.02 | 0.08 |
| Moss Cathedral | 0.07 | -0.24 |
| First Light | 0.38 | 0.04 |

Each number is the median of 40 differences. In the Moss Cathedral the control alone gives a quarter of a millisecond. In First Light the new library was slower in 24 of 40 pairs, which is close to what chance gives. So we can say that no slowdown was measured. A cost of a few tenths of a millisecond cannot be excluded.

## What stands there now

The gate stands over the path, 164 metres from the start. The plan had put it beside the path, for fear that somebody would get stuck in it. We let a point walk through the opening ten times, up to 1.5 metres beside the middle and in both directions, with the obstacles of the real program. It was pushed aside by at most 5 centimetres and always came through. Over the path, the gate frames an arch of roots behind it. From the first step of the walk its outline can be seen in the mist, which nobody had planned.

A simulated visitor walked the whole 3.7 kilometres on the new library, and the first 1.25 kilometres again with the gate. No error appeared. The gate costs at most about 0.2 ms per eye.

Three things are unfinished:

- Nobody has worn the glasses. The right eye borrows most of its picture, and 1.7 to 2.6% of its pixels near the gate differ clearly from a picture drawn in full. Whether one notices that is a question for a person.
- The book's own scenes, which can also be visited in the glasses, still use a separate copy of the library.
- The walk received one model. The book's rules for planting whole places expect a finished plan for the place, while the walk creates and removes its surroundings as one moves. Joining the two is a project of its own.

## What we would do again, and what we would change

We would again commit a foreign library untouched before the first change. It cost nothing, and it turned the merge into nine readable places.

We would read conflicts before counting them. The earlier study had the number and drew the cautious conclusion. The nine places themselves supported the opposite one.

We would draw something new on the first day. The fourth wrong explanation was our belief that twelve equal pictures meant a finished move. One picture with one foreign model would have shown all three faults.

And we would compare speeds only in turns and with a control. The rule holds wherever conditions change slowly compared with one measurement: on laptops that get warm, on shared servers, on phones. It does not help if one version disturbs the other, for example by filling the same memory. Then separate runs are needed, in random order and many of them.

## Try it

The small example with `part.mjs` needs only Node. Change the first line of `part.mjs` to `Symbol.for('state')` and run it again. Both names appear. Then ask what you would have lost: any other program on the page can now read and write what the key was meant to protect.

To see the gate, build the walk from the branch `luma-018-book-library`:

```sh
cd worlds
pnpm install --frozen-lockfile
pnpm build:page
```

Open `dist/the-long-waking.html` in a browser and add `?at=120` to the address. Press Enter at the title. You should see two violet trees over the path, with thin glowing lines on their posts. Whether those lines stay on the posts when you turn your head in the glasses is what this report cannot tell you.
