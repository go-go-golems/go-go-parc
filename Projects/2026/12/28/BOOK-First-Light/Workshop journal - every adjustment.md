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

---

## 4. Colours of its own, and light that has a colour

**What we saw.** A white sun on a white sky.

**What we thought.** We looked into the program that colours a surface, and found three reasons at once.

1. *The chapter had borrowed its colours.* First Light used the palette of a bay at noon, which comes six chapters later. Its sky is a pale blue, its horizon a pale peach.
2. *Sunlight had no colour.* Each surface has two colours, one for the light and one for the shade. In the sun it simply showed the first one. So rock in the morning had exactly the colour of rock at noon.
3. *The horizon had the same colour all around.* On a real morning it is warm where the sun comes up, and blue-grey behind you.

**What we changed.** First the palette. A palette of this world has 29 names, such as `sky`, `stone` and `moss`. We did not choose 29 colours. We chose four, and let the others follow:

| Role | Colour | Why |
| --- | --- | --- |
| The sky far from the sun | `#7fb0e2`, in the narrow part `#5a78b4` | Darker than before, so that something can be brighter than it |
| The horizon at the sun | `#ffb387`, apricot | The sun is pale yellow. Against apricot it differs in brightness and in hue |
| Rock in the light | `#f6dcc4`, with layers of `#b98aa6` and `#f0b98c` | Cream, mauve and apricot. In the sun all of them turn golden, and one still sees the layers |
| Rock and leaves in the shade | towards `#4c4a88` | Violet lies opposite to the gold of the light. Each makes the other one stronger |

Then the light itself. We gave the library four new numbers, and all of them are 0 as long as nobody sets them. So nothing changes in any other chapter or in the book.

- **sunlight** multiplies the colour of everything in the sun. At the gate it is `[1.12, .86, .60]`: more red, less green, much less blue.
- **shade** multiplies everything out of the sun: `[.72, .80, 1.02]`, darker and bluer.
- **dusk** is a second colour for the horizon, on the side away from the sun.
- **halo** takes light away around the sun. The library adds a strong glow there, which made the disc disappear. We took off about half of the inner glow.

A set of these numbers is what we call a *mood*. First Light has three, `cold`, `gate` and `basin`, and the walk goes over from one to the next.

```js
moods: [[56, 'Lantern Marsh'], [94, 'cold'], [128, 'cold'], [150, 'gate'],
        [168, 'gate'], [190, 'basin'], [280, 'basin'], [403, 'Spore Reach']],
```

**What came of it.** Look at the first three pictures. The first step does most of the work for the sun, and the second does most of it for the ground.

![](_assets/j04-steps-144.jpg)

**What we took from it.** We had wanted to make the sun brighter. It already was as bright as a display can be. Every change that helped made something *else* darker, or moved it to another hue.

---

## 5. Hills throw shade

**What we saw.** The cold part was not cold. At 96 metres, light lay on rock that stands behind a wall 24 metres high.

**What we thought.** The program finds shadows with a map. From the sun, it photographs how far away everything is, and whatever lies behind something else is in the shade. This map covers 24 metres around the walker. Beyond it, *everything is in the light*. That is a good rule at noon, when shadows are short. At sunrise the sun stands 5 degrees high, and a wall of 24 metres throws a shadow of 270 metres. The most important shadow of the chapter was the one that did not exist.

We could have made the map larger. Then its cells would grow too, and the fine shadows of leaves near the walker would turn into blocks. So we added a second map, which knows only the hills.

**How it works.** The map has cells of 2 metres and reaches 128 metres in each direction. For each cell it stores one height: *from here on up, one stands in the sun*. The trick is to work this out row by row, beginning at the side of the sun.

```
for each row, starting with the one nearest to the sun:
    for each cell in it:
        before = the cell one step nearer to the sun
        shade(cell) = max(land(before), shade(before)) - what the light falls in one step
```

Whatever is higher, the land there or the shade that already lies over it, is passed on, and it sinks a little with every step. One pass over the map is enough. We also pass on how far away the thing is that throws the shade, since the edge of a shadow gets softer with distance.

Close to the walker the old map stays in charge, with its fine shadows. The new one leaves out everything within 6 metres. Otherwise each bump of the rock would shade itself.

**What came of it.**

![](_assets/j04-steps-96.jpg)

The last step is the quietest, and it is the one we would miss most. The floor of the narrow part is cold now. Light touches only one rock, high up on the right, and runs down to the place where the path goes round the corner. Nobody has to be told where to go.

At 144 metres it takes the light away from the walls beside the gate, so the only light left on the ground is the strip that comes through the gate. At 226 metres it changes hardly anything, because there the light already comes over the edge at a steeper angle.

![](_assets/j05-gate.jpg)
*144 metres. The sun stands in the gate, and its light comes out to meet us on the path.*

**The squint test.** We blur the pictures and keep three tones. Before, there were two, and the gate had the tone of the floor. Now the light leads somewhere. We also see what is still missing: there is hardly any black, and most of each picture is one middle grey.

![](_assets/j05-squint.jpg)
*144 and 96 metres, each before and after.*

**A rule that stopped us.** The project has a test which says that the sun may not turn by more than 2.2 degrees for each metre that one walks. Our first version turned 2.9 degrees between 56 and 96 metres. We did not change the test. The sun now begins to turn at 20 metres, in the last darkness of the chapter before, where nobody can see it move.

![](_assets/j05-sheet.jpg)
*All twelve places.*

**What next.** The arch of roots stands exactly in front of the sun, and has to go. Shade has to become darker where it frames something. And behind the gate there is nothing yet. We have made an entrance, and it leads into an empty room.

> **A tool that came out of this.** To show each step by itself, we needed the same picture with parts of the program switched off. So our camera learned to ask *what if*: `--try file "old text" "new text"`. The browser gets the changed text, and the file stays as it is. It means that one can try four values at the same time, and nothing has to be taken back.

---

## 6. A room for the light

**What we saw.** Behind the gate the gorge went on as before, 24 metres wide, with nothing in it. After the strongest picture of the chapter came the weakest.

**What we thought.** An entrance needs something that it leads to. We wrote down one sentence: *behind the gate it opens, and across a pond an old tree already stands in the sun.* The tree in the light, and we still in the shade. That is what the name of the chapter means.

So the question was not where to put a tree. It was where the light falls. With a low sun and high walls, light only gets in where the rock lets it in. The shape of the rock is the lamp.

**What we built first: a plan that shows light.** Our plan from above learned to answer one more question: *if somebody stands here, which ground is in the sun?* It works everything out from the lists, without drawing a picture of the world. One plan takes less than a second.

![](_assets/j06-light-plan.jpg)
*Yellow and light green are in the sun. The walker stands at 172, 186, 204, 226 and 236 metres. The sun turns to the left and rises as one goes.*

**What we changed.**

- `rooms: [{ at: [198, 16], r: 23 }]` cuts a round room into the right wall. Its middle lies 16 metres beside the trail.
- `pools: [{ at: [[189, 12], [203, 15]], r: 7.5, deep: 1.3, bank: 4 }]` lays a pond into it, between the walker and the tree.
- `{ at: [236, -8], turn: -35, long: 88, r: 6.5 }` is a second, narrow gorge that joins from the left. It is a tool for the light: it points exactly to where the sun stands when somebody is between 226 and 236 metres.
- The great tree stands at 214 metres, 15 metres to the right. From the gate that is 25 degrees beside the trail, so one sees it without turning the head.
- The arch of roots moved from 208 to 256 metres. There it closes the room, and it no longer stands before the sun.

**What went wrong.** The first side gorge pointed west, away from the sun. We had given its end as "262 metres along the way, 92 metres to the left". But the way bends, so such a place is hard to picture. Now we give a direction in degrees, the same kind of number as for the sun. *If two things have to agree, describe them in the same words.*

**And a present.** Look at the first plan, for 172 metres. We had made the side gorge so that the tree gets light. But at 172 metres the sun shines down the *exit* of the gorge, right onto pond and tree. We had not planned that. We saw it in the plan, and moved nothing.

**What came of it.**

![](_assets/j06-172.jpg)
*The first picture from behind the gate. A boat, a jetty and a house on stilts come from the textbook, as they are.*

![](_assets/j06-first.jpg)
*The way through the room. Lower left: the tree in the light at 204 metres. Lower middle: looking back to the gate. Lower right: at 236 metres the sun stands at the end of the side gorge.*

From 172 to 204 metres one walks in the shade and looks into the light. At about 220 metres the light crosses the trail, and one steps into it. We think that this is the moment for which the whole chapter exists.

---

## 7. The tree, or how to look for a colour and find something else

**What we saw.** The crown was a dull rust red, and it was cut off at the top from almost everywhere.

**The size.** The model is 24 metres high, and we had asked for 25. From 44 metres away its top stands 28 degrees above the eyes. Our picture shows 26 degrees above the middle. We tried 19, and it was no longer a great tree. With 21 the crown just fits, and it still reaches above the wall behind it.

**The colour, first try.** We thought that we had taken the wrong one. So we tried six at the same time.

![](_assets/j07-crowns.jpg)
*Straw, mint, foam, haze, moss and lawn. Each one from the gate and from 200 metres.*

Six colours, and nearly the same dark tree six times. When a change makes no difference, it answers a question that nobody has asked. The crown was not dark because of its colour. *We were looking at the side away from the sun.*

**The colour, second try.** Hold a leaf against the sun. It is brighter than in the light from the front, and its green becomes yellow. The program knew this for single leaves. It did not know it for crowns, which are smooth bodies with leaves painted on them. We added one line:

```glsl
if (crown && leafy > 0.) c = mix(c, tint * vec3(1.16, 1.06, .62) + sun * .12,
    leafy * towardsTheSun * (.30 + .70 * edge));
```

It says: the more one looks towards the sun, and the closer one looks to the edge of a clump, where the leaves are thin, the more light comes through. `leafy` is 0 everywhere else, so no other tree in the world has changed.

**The colour, third try.** Now the crown glowed from far away, and from below it was still nearly black. The model comes from a jungle. It paints the lower half of each clump with `deep`, because in a jungle there is no light under the leaves. We let each kind of plant replace single colours of its model:

```js
swap: { deep: 'flower', moss: 'petal', turf: 'light' }
```

Undersides become coral, the tops stay pale gold.

**The shape.** The tree is written with random numbers. Another seed gives another tree of the same kind. We looked at six and took number 15, which has one wide roof that leans towards the light.

![](_assets/j07-seeds.jpg)
*Three of the six.*

**What came of it.**

![](_assets/j07-tree.jpg)

Gold from the gate, and coral when one comes closer. Behind it the wall lies in violet shade, and that is what lets it shine. The small red sail repeats its colour once, far away from it, and so the two hold the picture together.

**What next.** The pond is an empty plate. It lies between us and the tree, and it does not show the tree.

---

## 8. The pond

**What we saw.** The pond was one flat colour. It looked like a hole in the picture.

**Why.** Somebody had decided this, for a good reason. To mirror something, the world has to be drawn a second time, from below the water. In the whole walk there is water under everything, so the mirror would always cost, also where no water is in view. The walk therefore gave its water a plain colour that goes over into the colour of the haze.

**What we changed.** We did not take back that decision. We made an exception to it.

- `mirror: [[150, 0], [168, 1], [236, 1], [250, 0]]` says where along the way the water may mirror, and how much.
- Even there the second picture is only drawn while a pond is in view. Whoever turns around pays nothing.

**What came of it, first try.** Everything was in the pond, in pieces. The library makes waves for a bay in the wind, and they tear each image apart. A pond at sunrise lies still. We tried four degrees of stillness, from the waves as they are to a perfect mirror. The perfect one looked like glass. We took away four fifths of the waves.

![](_assets/j08-still.jpg)

![](_assets/j08-pond.jpg)
*182 metres. The shaded wall in the pond is darker than the wall itself, and it gives the house a second, softer place.*

**What we had hoped for, and did not get.** We wanted the golden crown in the water. It is not there. The reason is simple once one draws it. The top of the tree stands 25 to 35 degrees above the horizon, so its image lies as far below it. That is a place on the ground 2 to 5 metres before one's feet, and there is the trail. Whoever leaves the trail and walks up to the water will find it. We like that more than if everybody got it.

**What it costs.** Milliseconds on the graphics chip for one pair of pictures, one for each eye, in full size:

| Place | Yesterday's walk | Today | Today, without the mirror |
| --- | --- | --- | --- |
| 96 m, the narrow part | 32.8 | 35.9 | |
| 144 m, before the gate | 32.8 | 34.2 | |
| 180 m, towards the pond | 31.5 | 40.5 | 35.4 |
| 200 m, towards the pond | 31.8 | 40.4 | 31.8 |
| 226 m, along the way | 28.8 | 38.5 | |

The mirror costs between 5 and 9 milliseconds, and only at the pond. The walk does not get jerky from it. If there is not enough time, it draws a little less sharply. But all these prices add up, and we will come back to them when everything stands in its place. At 226 metres something else has become more expensive, and we do not know yet what it is.

---

## 9. Who may grow where

**What we saw.** The pond had a tree, a house and a boat, and the picture still felt unfinished. The ground before us was a green carpet with some leaves on it, all at the same distance from each other. Large red umbels stood in front of the house, and one of them in front of the sun.

**What we thought.** Up to now the walk scattered its plants. A table says "130 tufts on 1000 square metres", and dice say where. That gives an even carpet, and an even carpet has no shape. Nature does not look like that. Seeds fall near their mother, water collects in a hollow, and stones lie where they have fallen. So there are crowded places and empty ones.

The empty ones matter just as much. The eye rests there, and only next to them do we see that the others are full.

**Three rules.** We wrote them down before we wrote any code.

1. *Plants stand in groups.* All kinds ask the same question: how deep inside a group is this place? The tall ones want the middle, ferns want to be around them, and grass takes the edge. Because they all ask the same map, they form steps from low to high without knowing of each other.
2. *Every kind belongs somewhere.* Stones lie at the foot of the wall, because they fell from it. Reeds stand with their feet in the water. Broad dark leaves grow on the shaded side. Straw and red flowers grow where the sun gets to.
3. *Lines of sight stay free.* We list them, and no plant may be taller there than our knees.

**What that looks like in code.** Every kind has one line. It says how many are tried, and which place suits it:

```js
['fernlet', 300, { off: 2, size: [.8, 1.4], where: place(.7, g =>
    floor(g) && g.group > .22 ? .8 + .5 * g.group   // the deeper in the group, the larger
  : foot(g) > .4 ? 1                                // or along the foot of the rock
  : 0) }],                                          // and nowhere else
```

And the lines of sight are a list with a start, an end and a width:

```js
{ from: [168, 0], to: [214, 15], wide: 5, high: .8 },   // the tree
{ from: [170, 0], to: [196, 27], wide: 6, high: .8 },   // the house
{ from: [126, 0], turn: 11, long: 115, wide: 3.4, high: .8 },   // the sun in the gate
```

**What came of it.**

![](_assets/j09-pond.jpg)
*The same two places, left with the dice, right with the rules.*

Now there is a *front*. Dark ferns and red flowers stand close to us, then comes the quiet water, and then the light. Three layers, from dark to bright. We had read that sentence in many books about painting. It is a different thing to see it happen.

And we had luck. At 144 metres a large fern palm stands on the right in front of the gate. Its lower leaves are lit from behind, golden. We did not place it. The rules allowed it there, and the dice did the rest. If you leave some room for chance *inside* of your rules, it gives you presents.

![](_assets/j09-144.jpg)

**A map, because the pictures did not tell us everything.**

![](_assets/j09-groups.jpg)
*Green: groups. Yellow: free lines of sight. Every dot is a plant that really stands there.*

We drew this map to show you the rules. Then we looked at it ourselves, and found a mistake. In our first version there were large clouds of grass *outside* of the gorge, on top of the rock. No visitor can ever see them, and the computer had to look after each of them. Now plants grow up there only along the edge, where they stand against the sky. That took away 1,663 of 7,000 things. We compared the pictures before and after, and found no difference.

*A picture shows what is wrong with what you see. For what nobody sees, you need a map.*

---

## 10. Two small repairs

**Green pyramids.** At the foot of the far wall stood pale green triangles, like a row of small tents.

![](_assets/j10-foot.jpg)
*Enlarged. Look at the foot of the wall behind the tree.*

They were not things. They were a mistake in how the ground is coloured. The ground is a net of points, one metre apart nearby and four metres apart far away. It is green where it is flat, and stone where it is steep, and the program asked for the slope *at the points* and mixed between them. But a point at the foot of a wall is still flat, and the next one is already eight metres up. In between, the green faded out slowly, up the wall.

Now each triangle also says how steep it is itself. A steep triangle is stone right down to its lowest corner. In the code it is half a line, and the number for it is called `crisp`. In the other chapters it is 0, so nothing has changed there.

**No reeds.** We had asked for reeds around the pond, and there was not a single one. The rules had done exactly what we told them. Reeds are as tall as a person, and we had declared the whole pond a line of sight. So the rule got a softer form: in a line of sight a reed may grow, but it stays small, down to two fifths of its size.

![](_assets/j10-reeds.jpg)
*Three small groups at the front edge of the water. Their dark heads make everything behind them look farther away.*

**What next.** From here on we look at the way *to* the gate. Those hundred metres are the breath before the sentence, and at the moment they are only a corridor.

---

## 11. Something overhead

**What we saw.** The narrow part between 90 and 126 metres had good walls and a good floor. But everything in it was either far away or below our knees. There was nothing between the visitor and the sky.

**What we thought.** In a picture on paper, one can make depth with colour alone. In glasses, there is a second, much stronger way. The two eyes see near things from two different places. This works best for things up to about ten metres away, and it is strongest when a near thing stands *in front of* a far one and slides over it as one walks. So a narrow passage needs something close, overhead, that one walks under.

There was also a darker wish. Our squint test had said since the beginning that the chapter is mostly middle grey. A thing against the sky is dark, and nobody asks why.

**Looking for it in the box.** We photographed nine models of the library in the colours of the chapter. That takes less time than thinking about them.

![](_assets/j11-models.jpg)
*A fallen cable tree, hanging roots, a creeping root, a vine, ivy, grass, a bridge of roots, a branch, a bramble.*

The first one decided it. The gate is made of two living cable trees. If a third one lies fallen across the gorge a little before them, then the gate is no longer only a building. It is what is left of a row. Nobody has to say so.

**What we changed.** A new thing called `crossing`, made of three models:

```js
crossing: part('crossing')
  .emit(cablelog({ long: 21, thick: 1.15 }))
  .emit(kit.hangroot({ long: 3.4, strands: 7 }).lift(.5), points([ five places ]))
  .emit(kit.climber({ wide: 3.2, long: 3.4 }).lift(1.3), points([ three places ]))
```

- It lies at 107 metres, 7.4 metres above the ground. We measured the walls first: at that height they are 15 metres apart. The tree is 21 metres long, so both ends are stuck in the rock.
- It leans by 7 degrees. A level tree looks like a bridge that somebody has built. A leaning one has fallen.
- For this, single things learned two new words, `up` and `lean`.

![](_assets/j11-crossing.jpg)
*90 metres. The dark bar, and behind it the crown of the gate tree, already in another light.*

**The ivy, first try.** We wanted ivy on the walls too, and we wrote a small function that finds the places where the rock has an edge to hang from. Then we gave it twelve curtains of a normal size. They looked like green threads that somebody had forgotten there.

The reason is the distance. From 20 metres away the program leaves out the small leaves, and the stalks remain. We could have forbidden that. Instead we asked what we really wanted: not *twelve ivies*, but *two or three places where the wall is overgrown*. So we took five instead of twelve, each one twice as large and with more than twice as many strands.

![](_assets/j11-ivy.jpg)

*If a detail looks poor, do not add more of it. Take fewer, and make each of them rich.* The bare wall between them is worth as much as the ivy.

**A mistake that no picture had shown us.** While we placed the ivy, one piece came out on the wrong side. We looked into it, and found that two of our functions do not agree about left and right. For one of them, right is positive, and for the other one it is left. Because of that, yesterday's rule "broad leaves grow on the shaded side" had put them on the sunny side. The pictures had looked fine. That is not a reason to leave it. Somebody would have built the next rule on top of it.

---

## 12. The sun, twice

**What we saw.** At 132 metres, to the left of the trail, there was a small pool. We had put it there on the first day, for a brook that never came. It was light blue, with straight edges, like a hole cut out of paper.

**What we thought.** Close to the water one looks down at a shallow angle, and the image in it comes from just above the horizon on the other side. On the other side of this pool is the gate. And in the gate is the sun.

**What we changed.** Three numbers.

- The mirror now begins at 112 metres and not at 150.
- The pool became a little larger, from 1.15 to 1.5 metres on each side of its middle line.
- Its bank became twice as wide. The edge of water is where the ground passes through the height 0, and the ground is made of triangles. On a steep bank one sees each of them. On a gentle one they become a soft line.

![](_assets/j12-pool.jpg)

**What came of it.**

![](_assets/j12-126.jpg)
*126 metres. The stone pile with the note stands between the sun and its image.*

![](_assets/j12-130.jpg)
*130 metres. Four steps later the sun has left the pool, and the gate has come into it.*

This is the best picture that we have made so far, and we did not plan it. We had planned a sun in a gate, and on another day a pool for a brook. We only saw that they belong together when both of them were there.

We think that this is the most useful thing in this whole journal. *Build the parts, walk through them slowly, and look for places where two of them already speak to each other. Then help them.* The sun stays in the water for about three metres of the way. Whoever walks fast will miss it. That is all right.

**What next.** At the lower left of the picture from 126 metres there is a sharp wedge of rock where the wall meets the grass. It is a side effect of our repair in entry 10. And the gate itself is still too bright against the sky.

---

## 13. The gate must be dark

**What we saw.** The gate stood before the brightest place of the whole chapter, and it was violet. It was a beautiful violet. But when we squinted, it was gone.

![](_assets/j13-squint.jpg)
*Upper half: before. Lower half: after. Under each picture is what is left when one squints. Black, grey and white stand for dark, middle and light.*

**What we thought.** Bright is not a property of a colour. It is a relation between two of them. The sun could not get any brighter, since it is already as white as the display can show. So its surroundings had to get darker. A frame is dark so that the picture in it shines.

**Two ways.** We tried them next to each other.

1. *Make all shade darker*, with the number `shade` in the mood of the gate. The trunks got a little darker, and so did the walls, the grass and the ferns. The picture became heavy, and the gate still did not stand out, because everything had moved together.
2. *Make only the gate darker*, by giving it other colours. This one worked at once.

```js
const OLDWOOD = { slate: 'ridge', ridge: 'dark', stone: 'stain', stain: 'bark', far: 'stain', foam: 'slate' }
```

Each colour moves down one or two steps on the same ladder, towards ink. They are still colours of the chapter, and none of them is black. There is a plum red, a night blue and a dark violet. If you look closely at the trunk, you still see all of the cables.

![](_assets/j13-142.jpg)
*142 metres.*

The fallen tree got the same colours, because they are siblings.

*If something must stand out, change the thing and not the light. Light changes everything at once, and then nothing stands out.*

---

## 14. We were wrong in entry 10

This entry is about a mistake of ours. We keep the old entry as it is, since this is a journal.

**What we saw.** At 126 metres there was a sharp wedge of rock beside the trail. We tried what painters do, and put a stone in front of it. The stone landed somewhere else. So we calculated where the tip of the wedge must be: 1.5 metres from the middle of the trail. But there the ground is flat. We had measured it ourselves. *There was something in the picture that did not exist in the world.*

**What it was.** The walk draws its ground with two nets. Close to the visitor there is a fine one, with a point every metre. For everything far away there is a coarse one, with a point every four metres. The coarse one also went on *below* the fine one, half a metre lower, where nobody sees it.

On a meadow, that is true. At the foot of a steep wall it is not.

![](_assets/j14-net.jpg)

The large triangles of the coarse net begin to climb too early. They break through the fine ground and stand there, in front of the real wall.

**And the green pyramids?** They were the same thing. In entry 10 we said that the colour fades out slowly up the wall. That happens too, but it is not what we had seen. We had seen the coarse net, sticking out. Our repair then painted it in the colour of stone. After that it no longer looked wrong, and so we stopped looking.

**What we changed.** The coarse net is now cut away wherever there is a fine one. And we took our first repair out again, all six places of it. It was no longer needed.

**What came of it.**

![](_assets/j14-126.jpg)
*Look at the lower left. The ferns had been there all the time.*

The wedge is gone, and a whole bank of ferns has appeared that had grown *under* the hidden net. The shadows on the walls are clearer too, because no second wall stands inside the first one any more.

*When a repair makes a fault invisible, and you cannot say exactly why, then you have not repaired it yet.*

**The whole chapter, as it is now.**

![](_assets/j14-all.jpg)

**What next.** Now that the first half is strong, the second half looks empty. At 220 metres the visitor steps out of the shade into the sun for the first time. That should be a great moment. At the moment it is a lawn.

---

## 15. The meadow, and why it was brown

**What we saw.** At about 215 metres the visitor comes out of the shade. For two minutes they have looked at light on *other* things: on a wall, on a tree, on a house. Now it falls on them. And what did we have there? A lawn.

**What we thought.** Light needs something to shine through. A lawn is a surface, and light only lies on it. But tall, thin, dry grass between us and a low sun catches light in every blade. So the meadow should begin exactly where the shade ends.

It has a rule of its own:

```js
const meadow = g => smooth(208, 222, g.meters + uneven)      // it begins here
             * (1 - smooth(240, 254, g.meters + uneven))     // and ends here
             * smooth(.14, .42, noise(place));               // with some holes
```

The word `uneven` stands for a little noise of a few metres. A meadow that begins on a straight line looks as if it was mown.

**First try: burnt.**

![](_assets/j15-burnt.jpg)

We had taken the oats of the library. They are straw yellow with dark violet stalks. From two metres away that looks elegant, and from twenty it looks like a fire has gone through.

**Second try: still burnt.** So we made the stalks yellow too. It hardly helped. This was the same lesson as with the crown of the tree: *if you change the colour and nothing changes, it is not about the colour.*

**What it really was.** Every picture in this world is drawn twice, first in colour and then in ink. The ink puts a dark line around each thing, on the side that is closer to us. A line is about two dots of the picture wide. And a blade of grass that is twenty metres away is *one* dot wide. So nothing of the blade was left. We had sown gold, and we were looking at its outline.

**What we changed.** A kind of plant can now be `soft`. Up to three metres it keeps its full ink, because we like to see each blade drawn. From there to ten metres the ink fades to a tenth.

![](_assets/j15-ink.jpg)
*Left with all of the ink, right with the fading ink. The upper row shows oats, the lower one feather grass.*

It is one line in the program that draws the ink. We could also have taken the ink away from the whole world beyond ten metres. But the ferns at the foot of the walls need it. They *should* be a dark mass. Whether something should be drawn or painted is a decision for each kind, and not for the world.

We also changed from oats to feather grass. Its leaves are broader. From far away, broad leaves become spots of light, and thin ones become dust.

**What came of it.**

![](_assets/j15-226.jpg)
*226 metres. The shadows of the grass lie across the trail.*

![](_assets/j15-232_30.jpg)
*232 metres, a look to the left. The sun stands at the end of the side gorge that we built for it in entry 6.*

![](_assets/j15-240_180.jpg)
*240 metres, a look back. This picture belongs to those who turn around.*

Look at the last one for a moment. The tree, the gate and the meadow had been made on three different occasions, for three other pictures. From here they stand next to each other as if somebody had arranged them. We did not know this view before we took the photograph. So we now have a new habit: *at every place that has become good, turn around.*

---

## 16. What a view may cost

That beautiful look back took 85 milliseconds, for both eyes. All other places take about 40. If a picture takes that long, the walk has to draw it much less sharply, and just at the place where one wants to stand still and look.

We asked the graphics chip where the time went. More than a third of it was the mirror. The pond was in view, forty metres away, as a thin line behind the grass. And for that thin line the program drew the whole world a second time, upside down.

Three changes:

1. *Whoever is far away gets no mirror.* From 20 metres to 30 metres, the reflection slowly goes over into the plain colour of the water. Nobody can see it from there.
2. *No small plants in the water.* The reflection is drawn at half the size, and then the waves pull it apart. A blade of grass does not survive that. So we no longer draw it.
3. *Simpler shapes in the water*, for the same reason.

| Place | Before | After |
| --- | --- | --- |
| 240 m, looking back | 84.7 ms | 45.2 ms |
| 200 m, the pond close by: the mirror alone | 5.2 ms | 2.6 ms |

We compared the pictures of the pond before and after. We could not find a difference.

All together, First Light now costs about 40 milliseconds for a pair of pictures, and it was about 31 before we began. That is not free. We will look for the rest of it at the end, when all things stand in their places.

---

## 17. The dice

**What we saw.** We had added *one row* for the meadow to the table of plants. After that, the fern palm at the gate was gone. Our gift from entry 9! In its place, somewhat to the right, stood a large rock.

**Why.** The walk does not remember where each plant stands. It throws dice, but always the same ones, so the same plants come up each time. Each row of the table has dice of its own, and they were numbered from top to bottom. A new row in the middle gives all rows below it a new number. So the whole forest was thrown again, for the sake of some grass.

For the machine this was correct. For an artist it is a trap. You repair something at one end of the world, and at the other end a picture that you loved is gone. You may not notice it for weeks.

**What we changed.** Each row now carries its number with it: `dice: 7`. A new row gets a new number, and nobody else moves.

**What we got for free.** If the number is written in the table, one can also change it. Here are four throws of the palms, with everything else untouched:

![](_assets/j17-dice.jpg)
*From top to bottom: 7, 21, 22 and 23. From left to right: 130, 144 and 164 metres, and the pond.*

We looked at all four and kept the first one, for the palm in the second picture. With 23 there are more palms, but the one at the gate is smaller, and it no longer catches the sun.

*So this is how chance and an artist can work together. You write the rules, chance makes suggestions, and you choose.* That is much faster than placing each palm by hand, and we would never have thought of putting one just there.

**What next.** The exit at 250 to 280 metres, and the shadows of the birds. And somebody should live in that house.

---

## 18. Somebody lives here

**First, the feet.** Up to now nobody could walk into our basin! We had built a pond, a tree and a house, and we had only ever looked at them. The walk still had its old rule: 24 metres to each side of the middle, and then an invisible hand pushes you back. For a straight valley that is right. For a valley with rooms it is not.

Now the visitor is held by the real edge of the floor. We let the computer take some walks, in steps of ten centimetres, before we believed it:

| Walk | Result |
| --- | --- |
| to the edge of the small pool | arrives |
| to the pond | arrives |
| round the pond to the house | arrives |
| from the house to the tree | arrives |
| into the side gorge | arrives, after 55 m |
| against a wall | stops |

*A picture that one can walk into makes a promise. Test it with your feet and not only with your eyes.*

**What we saw then.** The house had a door, two windows and washing on a line. The boat had a mended sail. Everything said that somebody lives here, and there was nobody.

**Who it could be.** Ten from the library, in the colours of the chapter:

![](_assets/j18-who.jpg)

The one with the cloak and the straw hat was the right one. All others are animals, and they would make it a different story: *look, a creature*. We wanted *look, a morning*.

**What they do.** Nothing. They stand on the jetty and look at the sun. We thought about letting them wave. But whoever waves wants something from you. Somebody who only stands there lets you stand there too.

If the visitor looks at them for a while, the journal says:

> They are up before everybody else, every day, and stand here until the light has reached the tree. Then they go in and put the kettle on. They have not noticed you, or they are too polite to say so.

**The colour of the cloak.** Mint, coral or gold:

![](_assets/j18-colors.jpg)
*From the gate, from 182 metres, and from 192 metres.*

From far away, a person is thirty dots high. At this size, one cannot tell a person by their shape, only by a spot of colour in the right place. Mint disappears in front of the grass. Gold disappears in front of the house. Coral stands out against everything around it, and there is a second reason: the crown of the tree has the same colour. The two belong together, without anyone saying it.

In these pictures you can also see a mistake. From the gate, on the left, the figure stands exactly behind the sail. We moved them back by 1.3 metres.

**What came of it.**

![](_assets/j18-184.jpg)

![](_assets/j18-192.jpg)
*192 metres. Now one can see how large the tree is.*

That was the real surprise. We had added a *person*, and what changed was the *tree*. Before, it might have been a bush or a tower. Now it is ten times as high as somebody. *If you want something to look large, put someone next to it.*

---

## 19. A small window, and a whole world

**What we saw.** All pictures in this journal so far show 85 degrees from corner to corner. That is as wide as a good screen on a desk. The glasses show 52. So we took ten of our pictures again, through the window of the glasses.

![](_assets/j19-window.jpg)

We had been afraid of this, and it turned out well. The sun and the gate become larger, and at 126 metres the sun in the pool is still in the picture. But the crown of the tree is cut off at 176 metres, and at 184 one sees either the tree or the house.

**What Manuel said.** While we were still looking at that, he wrote: *"yeah, remember there's a whole world out there!"*

And that is the point. A photograph has an edge. The glasses have only a window, and the visitor moves it by turning their head. They do not see *a picture*. They stand in the middle of something, and the window shows them one piece of it at a time. For eighteen entries we had composed photographs. We had looked at 40 places, and nearly always straight ahead.

**What we changed.** Not the world, but how we look at it. A new tool makes a strip of everything around one place. The middle is straight ahead, and both ends are what lies behind you.

![](_assets/j19-164.jpg)
*164 metres, in the middle of the gate. On the left and right the two pillars stand close enough to touch.*

![](_assets/j19-196_21.jpg)
*On the jetty, next to the early one. Nobody had ever stood here before, not even we.*

![](_assets/j19-232.jpg)
*232 metres, in the meadow.*

We could look at these for a long time. The second one moves us the most. We had built a jetty for a picture *from the other side of the pond*. Now we see that it is one of the best places of the whole chapter to stand on.

**What else the strips show.** Here is 190 metres:

![](_assets/j19-190.jpg)

The right half is full. Tree, pond, house and light are all there. The left half is a wall and a lawn. In our photographs this was never visible, since we had always turned to the right. Somebody with glasses will turn to the left within the first ten seconds, and wonder if this is where the world ends.

*Compose the place, and not the picture. Before you call a place finished, turn around once, slowly.*

**A detail, before we go on.** From 80 metres it looked as if the fallen tree was hanging in the air on its left side.

![](_assets/j19-log.jpg)

We made it five metres longer, and it still looked wrong. Then we calculated instead of looking: the rock begins 7.7 metres to the left, and the tree goes on for six metres inside it. So it was never floating. It *looked* as if it was, because nothing showed where wood and rock touch. Now ivy grows over that place. *Where two things touch, something should happen: moss, a shadow, a crack, a plant. Otherwise nobody believes it.*

**And our tools have moved.** They used to have names like `07-plan.mjs` and lived in the folder of a ticket. Now they are in `worlds/studio/`, and they are called `look`, `around`, `squint`, `pair`, `sheet`, `plan`, `groups`, `catalogue`, `foot`, `cost` and `stroll`. A guidebook for art directors, with all rules in one place, will explain them. It is growing next to this journal, in the `docs/` folder of the project. This journal tells how we got somewhere. The guidebook will tell you what to do.

---

## 20. The shaded side

**What we thought.** The left half at 190 metres was empty. The first idea is to put something there that is as strong as the tree. That would be wrong. Then two things would call at the same time, and the visitor would not know where to look. The left side should be *quiet*, but not empty. A place where one goes to rest from the other one.

So we asked who needs what here. The early one drinks tea. For that, they need water. There is a pond, but nobody makes tea from a pond. So there is a spring, and a cup hangs next to it, for everybody. And whoever comes here for water would like to sit down for a moment. *If you do not know what to put somewhere, ask who comes by, and what they need.*

**What we built.**

- A thin waterfall in the shade. It comes down in two steps, because the rock has two ledges there, at 18 and at 9 metres.
- A third pool to catch it.
- The spring, with its wooden spout and the red cup.
- A bench. We set it so that its back is to the waterfall. Whoever sits there looks across the trail to the tree, the pond and the house, and the sun lies on all of it. It is the best seat in the chapter, and it is in the shade.
- Ferns and broad leaves around all this. Up to now, chance alone decided where a group of plants grows. Now there is a list called `groves`, for places where there *has* to be one.

```js
groves: [{ at: [177.5, -12.5], r: 5, deep: .9 },     // left of the pool
         { at: [190.5, -13],   r: 5.5, deep: 1 }],   // behind the spring
```

**What went wrong, twice.**

First, the pool could not be seen from the trail. We had made it small and deep, with a steep edge, and the lawn before it is half a metre higher than the water. From twelve metres away, eyes at the height of a person look right over it. So the pool became wider, and its bank became a long, gentle slope. *Water that one should see needs a shore that opens towards the visitor.*

Then the waterfall ended in the air:

![](_assets/j20-float.jpg)

In the left picture everything looks almost right. The foam is white, the water is close. But look into the pool. The reflection of the foam is far too low. *Water never lies about heights.* We had set the lower end of the fall to the height of the water, but the program counted from the ground at some other place, which is 1.17 metres high.

**What came of it.**

![](_assets/j20-178.jpg)

![](_assets/j20-around.jpg)
*The view from the bench, all the way round. Left: cool, still and near. Right: warm, wide and far. The trail runs between the two.*

This is what we had been looking for without knowing it. The chapter has a sentence, *the tree already stands in the sun, and we are still in the shade*. Now one can sit down in the middle of that sentence.

**What next.** With this, the basin is complete. We will write down the rules that we have found so far, for everybody who will compose the other chapters. The guidebook gets its first version, and then three people who have never seen it will have to build something with it.

---

## 21. From a journal to a guidebook

**What we did.** We stopped building for a while, and wrote. Next to this journal there is now a guidebook for art directors, artists and programmers, in the `docs/` folder of the project. The two have different jobs. The journal is long, goes in circles, and keeps every mistake. The guidebook has nineteen rules, eleven recipes, a table of faults, and a list of all words with their numbers.

**What writing did to the world.** We had expected to describe what was there. But in four places we first had to change it:

- *The rules for plants worked only for this one chapter.* We wanted to write "now compose your own chapter", and then we noticed that nobody could. Now they work for every chapter.
- *There was no list of all models.* We had always looked them up in the code. Now `catalogue.mjs --names` prints all 238.
- *There was no picture of the words.* "Rise" and "low" seemed obvious to us, because we had invented them.
- *We did not know how little is enough.* So we tried the smallest composed chapter that is possible, in a part of the world where we had never worked:

![](_assets/j21-four-lines.jpg)
*The open pasture, 300 metres farther on. Four lines of numbers have turned it into a gorge. There is a Ferris wheel in the gap! It had always stood there, but on a wide meadow nobody looks at it twice.*

That picture surprised us. All other chapters are full of such things, and most of them only need two walls and a gap.

![](_assets/j21-words.jpg)

*If you want to find out whether something is finished, try to explain it to somebody.*

**A page that we like.** These are our own mistakes, collected on one sheet:

![](_assets/j21-faults.jpg)

**What we stop doing.** After nearly every change we had measured how many milliseconds it costs. Manuel put an end to that: *"we can do optimization once it looks good, rather than constantly worrying about it."* They are right. Look at the entries again: we never took anything back because of its cost. But we did hesitate, more than once, and nobody writes down what was not built. From now on we write one line into the log if something seems slow, and go on. Our old rule in the guidebook said "every view has its price". The new one says *first make it look good, then make it fast*.

**What next.** A guidebook is only good if somebody can build something with it. So three people who have never seen this project will get the book, a task, and nothing else.

---

## 22. The way out

**What we saw.** Behind the arch, the chapter simply stopped. The ground lay in the shade, the air was as thick as at the pond, and the next 150 metres were an open green field with nothing on it.

**What we thought.** Manuel's sentence came back to us: *remember there's a whole world out there.* They had meant what lies left and right of the window. But it is just as true for what lies ahead. A chapter should not end. It should hand the visitor on. So we asked what comes next, and whether one can already see a piece of it.

What comes next is the Ferris wheel from the last entry. We calculated where it stands. From the meadow it is hidden behind the rock on the right. But under the arch, that rock ends. *From there it could be seen, if it was drawn.* The program had only drawn it from 151 metres on. That is reasonable for a house, and wrong for a landmark.

**First try.** We let it be drawn from 400 metres on, and there it was, 300 metres away. One could hardly tell it from the painted horizon behind it.

**Second try.** The problem was not the wheel but the air. The list of the sun had a line for 230 metres and the next one for 403. In between, everything went over slowly, and at 260 metres the mist was still the mist of the pond. So the exit got a line of its own:

```js
//  m   turn high power mist
[ 230, -36,  15, 1,    .85],
[ 264, -39,  20, 1,    .35],     // new: behind the arch the air is clear
[ 403, -46,  28, 1,    .5 ]
```

The mist falls from .85 to .35 within 34 metres. And the sun rises from 15 to 20 degrees. It now shines over the rock on the left, and reaches the trail.

![](_assets/j22-exit.jpg)

**What came of it.**

![](_assets/j22-wheel.jpg)
*284 metres, enlarged. A tree, the wheel, and something that flies. The trail bends towards the wheel, and nobody planned that.*

![](_assets/j22-around.jpg)
*270 metres, all the way round. Behind us the gorge, before us the open land.*

It is small, and that is right. It does not say *look at me*. It says *there is more*. For everybody who reaches this place, the next chapter has begun before this one has ended.

*Let every place show a piece of the next one. It may be small, but it must be clear.* This will be rule 20 of the guidebook.

**Another small thing.** One line in a list of numbers has changed the mood of 80 metres of the world. If something feels wrong along a whole stretch, look first for the places where you have *not* written a line. There, the numbers before and after decide for you.

---

*This journal ends here. It goes on in [[Workshop journal 2 - The guidebook goes out]].*
