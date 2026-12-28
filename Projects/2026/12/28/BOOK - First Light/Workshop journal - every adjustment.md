---
title: 'Workshop journal: every adjustment'
aliases:
- First Light journal
tags:
- book
- art-direction
- worlds
- process
status: active
type: article
created: '2026-12-28'
---

# Workshop journal: every adjustment

The chapters of [[00 - First Light - A workbook for the next artist|this book]] explain what we know in the end. This journal shows how we got there. It has one entry for each adjustment, in the order in which they were made, with the wrong ones among them. Each entry answers the same questions: what did we see, what did we think was the cause, which number did we change, what came of it, and what next.

"96 m" always means: after 96 metres of the way.

---

## 1. A narrower floor

**What we saw.** The gate stands in plain sight from 96 m on, 68 metres before one reaches it. Something that is always visible cannot be discovered.

**What we thought.** The gorge is too wide. If its floor is half as wide, its bend will hide the gate.

**What we changed.** In `luma/valley.js`, in the line of the chapter: `wide: 8` → `wide: 4`. Nothing else.

![](_assets/02-try-narrow.jpg)

**What came of it.** The guess was wrong. Half of the gate still shows at 96 m, and at 120 m all of it does. The gorge has become a trough: turf climbs up its sides, and the trunks of the gate sink into them.

**Why.** The land goes up from the edge of the floor to the full height of the side within `10 + 0.7 × wall` metres. With a `wall` of 24 that is 26.8 metres, less steep than most stairs at first, and never like a wall. `wide` says only where the side *begins*.

**What we took from it.** We were missing a control, not a value. The change went back.

---

## 2. A ground that can be composed

**What we saw.** One number for the width, one for the height, the same for 240 metres. A walk through a tube.

**What we thought.** A gorge is a story about width. Narrow, narrower, and then suddenly wide: this can only be told if the width can change along the way. So before we could shape anything, the tool for it had to be built.

We first drew what we wanted, as a plan from above, and looked at what the way itself already offers. That was worth more than any idea we brought along. Between 110 and 145 m the way turns to the left by 47 degrees. A steep rock on the inside of that turn would hide the gate until about 125 m. We did not have to invent a reason for a surprise. The path had been bending there for weeks.

**What we changed.** A new file, `luma/compose.js`. It holds lists that one can read like a table. Each line belongs to one place along the way, and the land goes over smoothly from one line to the next.

```js
//        m   left right rise wall  low rough
floor: [[  98,  5,    6,  11,  19,  .8, .5],
        [ 112,  3.4,  5,   8,  23,  .6, .3],      // the narrowest part
        [ 128,  3,    5.5, 8,  25,  .55, .25],
        [ 156, 12,   13,   9,  25,  .8, .4],      // the trunks of the gate need room
        …
```

- `left` and `right` say how far the floor reaches to each side. Two numbers, because a gorge that is equally wide on both sides looks like a street.
- `rise` is the number that was missing in the first entry. It says within how many metres the side goes up. It was 26.8 everywhere, and here it is 8 in the narrow part.
- `ledges: 3` lets the rock go up in three steps. Each has a ledge on which something can grow later.
- `rooms` opens round spaces beside the way, and `pools` holds places with water.

For the gate we measured what it covers on the ground before we built rock around it. Its trunks stand 10.5 metres to each side of the trail, and the roots reach 17 to 19 metres. So the floor has to be at least 12 metres wide on each side there.

![](_assets/j02-plans.jpg)
*The gorge from above, before and after. The white line is the trail with its metres. Orange is the direction of the sun, and the two thin lines show how wide its disc is.*

**What came of it.**

![](_assets/j02-cleft.jpg)

At 96 m one stands in a canyon. At 120 m half of the gate looks round the corner. The layers in the rock were always there, in the program that colours steep ground. The old slopes were not steep enough to show them well.

**How we know that nothing else changed.** Before the change, a script wrote down the height of the land at 4,725 places along the whole walk. Afterwards 4,438 of them were the same to the last digit. All others lie in or beside the gorge.

**Still wrong.** A pile of stones with a note stands in the new strip of water at 132 m. The crown of the gate shows above the rock at 96 m. We decided to leave that one: a hint is not an answer.

---

## 3. The sun moves into the gate

**What we saw.** The light came from the left, over the wall. No picture was about the light.

**What we thought.** Two numbers lay beside each other by accident. The sun of this world is drawn very large, 8.6 degrees wide. The opening of the gate is 5.6 metres wide and 7.2 metres high. From 35 metres away, an opening of 5.6 metres is 9 degrees wide. The sun would fill it almost exactly.

So we asked from which places one would see that. A few lines of code gave the direction from each place on the trail to the gate.

| Walker at | Direction to the gate | Distance |
| --- | --- | --- |
| 122 m | 16.1° | 41 m |
| 130 m | 11.3° | 34 m |
| 140 m | 7.7° | 24 m |
| 150 m | 7.6° | 14 m |

During the whole approach the gate lies in nearly the same direction. If the sun stands at 11 degrees, it stays in the opening for thirty metres of walking.

And there was a present. We drew the line backwards, from the sun through the gate and on into the narrow part. It hits the rock on the outside of the bend, between 116 and 129 m. That is where somebody looks who comes out of the dark. Before one sees the gate, one will see its light on the stone.

**What we changed.** The direction of the sun was −52 degrees, and it is now 11 at the gate. Its height was 13 degrees, and it is now 5. Afterwards it turns to the left and rises slowly, until it is the sun of the next chapter. A test of the project says that the sun may not turn by more than 2.2 degrees for each metre that one walks. We kept that.

**What came of it.**

![](_assets/j03-sun-in-gate.jpg)

It is the right idea and a bad picture. The sun is there, and one cannot see it. It is white on white.

**Why.** The palette of the chapter is a bright morning: a pale blue sky, and pale peach at the horizon. The light around the sun is *added* to the sky. Where the sky is almost white already, there is no room for anything brighter. If the sun is to shine, everything else has to be darker than it.

![](_assets/j03-sheet.jpg)
*All twelve places after the first three adjustments.*

**What next.** Colour. And from now on a rule: before you make something brighter, look at what stands beside it.
