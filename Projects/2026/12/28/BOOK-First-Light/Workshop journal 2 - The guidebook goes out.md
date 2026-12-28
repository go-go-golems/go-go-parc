---
title: 'Workshop journal 2: the guidebook goes out'
aliases:
- First Light journal 2
tags:
- book
- art-direction
- worlds
- process
status: active
type: article
created: '2026-12-28'
---

# Workshop journal 2: The guidebook goes out

The [[Workshop journal - every adjustment|first journal]] ends with a finished chapter and the first version of a guidebook. It had 22 entries, and all of them were about one place.

This second one is about what happens when that knowledge leaves the workshop. Others read the book. Others build with it, in parts of the world where we have never worked. As before, each adjustment gets an entry, with pictures and with everything that went wrong.

> [!summary]
> - Two critical readers found about forty places where a newcomer has to guess.
> - Often the best repair was not a better explanation but a simpler tool.
> - Three people with different professions now build something with nothing but the book.

---

## 1. Two readers

**What we did.** We gave the first version of the guidebook to two readers. Both were the language model DeepSeek, each time with a different task. The first one got only the text. It was to read it twice, as an environment artist who does not program, and as a programmer who knows nothing about art direction. The second one got only ten of the pictures. For each of them, it had to say what it sees *before* it read the caption.

We asked both for the same thing: do not praise, and quote every passage where you had to guess.

**What went wrong before it even began.** Three times we got an empty answer, after five minutes each. We first thought that the model was slow. Then we asked it which colour grass has, and it answered within four seconds. Our own call had been wrong: the program was waiting for some input that nobody ever sent. *If something does not answer, ask it something very small.*

**What the reader of the text found.** The list was long, and nearly all of it was right. This was the most important point:

> "Turning to the left is positive here", with `-20` described as right. [But] sun `turn: -36` "has moved to the left". The map sign convention is therefore opposite or unstated.

It is true. In our camera, a positive number turned to the left, and everywhere else to the right. We had worked with that for two days and had not noticed it any more. Everybody who is new would have lost an hour there.

Our first thought was to write a good explanation. Then we changed the camera. It took two lines. *If you need a paragraph to explain why something is the wrong way round, turn it round.*

We went through the whole list with this question: is this a fault of the book, or of the thing that it describes?

| What the reader could not do | We could have explained it. Instead: |
| --- | --- |
| find out in which direction to turn | Right is now positive everywhere |
| convert the heights of a waterfall | `fall('lower fall', [183.6, -14.8], [183.8, -12.2])` finds them by itself. The old recipe had five lines, and three of them were arithmetic. |
| find a ledge | `cut.mjs` draws the wall in letters and writes "a ledge" next to it |
| know which colours a model has | `catalogue.mjs --colors greattree` lists them |
| begin a list for the sun without a jump | `sky.mjs 440` prints the line to copy |
| open an SVG file | The plans are pictures now |
| let plants grow in *part* of a chapter | The new rules hold where the land is composed, and the old ones everywhere else |

For the last one we tried it out, once more in the open pasture:

![](_assets/k01-second.jpg)
*420, 470, 486 and 600 metres. The new ferns only grow in the two middle pictures, where the land is composed. Before and after them, everything is as it was.*

**What the reader of the pictures found.** This one was even more useful to us, because one's own pictures always seem clear. Three examples:

- *Six typical faults.* "Several faults are subtle at this scale, and 'burnt meadow' could pass for dark planting." So now there is a red ring in each picture, and the repaired version next to it.

![](_assets/k01-faults.jpg)

- *The crown of the tree.* "The comparison is uncontrolled: sun position, sky and composition change, so the leaf effect is confounded." We had put a picture from the morning next to one from the evening, and ten other things had changed in between. Here is the honest comparison. The effect is smaller than we had claimed, and one sees much better what it does:

![](_assets/k01-leafy.jpg)

- *The numbers of the sun.* "Power and mist are only tiny definitions, with no visual scale." Now they have one:

![](_assets/k01-air.jpg)

**A mistake that we found ourselves on the way.** For the new light plans we wrote a label under each one: *in the shade*, *in the sun*. At 172 metres we wrote "in the shade", since our journal said so. But in the photograph from 172 metres, the trail is bright orange.

So we calculated it. Up to 172 metres the visitor stands *in the sun*, which falls through the open end of the gorge. The shade begins at 176 metres and ends at 210. The numbers in entry 6 of the first journal are wrong by a few metres. We had read them off a picture instead of calculating them.

![](_assets/k01-light.jpg)

And we found something that we had not known. While one walks through the gate, the sun turns, and the light comes *down* the tree. At 164 metres only the crown is lit, and the trunk still stands in the shade. At 172 metres the light reaches the ground. Nobody planned that. It happens within eight steps, just when the tree comes into view.

*Before you write "here is shade" under a picture, look at the picture.*

**What next.** Reading is one thing, and building is another. At this moment, three people sit in three copies of the world: an environment artist in the forest, a lighting artist in the red basin, and a programmer at our pond. They have the book, a task, and nobody to ask.

---

## 2. Spikes at the foot of the rock

**What we saw.** While the three were building, we took strips of six more places in First Light, all the way round. At 150 metres, looking back to the left, green spikes stood at the foot of the wall. They were as tall as a person, and only eight steps away. We had photographed this place more than twenty times, always straight ahead.

![](_assets/k02-strip.jpg)
*150 metres, all the way round. The spikes are on the left, below the sunny part of the rock.*

A little later we saw the first pictures of the two artists. They had the same spikes, in a green forest and in a red basin.

**What we first suspected.** In the first journal, a wedge of rock had come from the coarse ground that lies below the fine one. We thought of that again. But these spikes were soft on one side, so they were no edge of a surface. It was only the *colour* that had teeth.

**What it was.** The graphics chip decides for each point whether it is grass or rock. It asks how steep the ground is there. But the ground is a net with corners one metre apart, and the slope is only known at these corners. In between it is guessed.

On a gentle hill nobody notices that. At a wall that rises by three metres on one metre of floor, a small error to the side becomes a large one in height. Forty centimetres become more than a metre. And where the wall crosses the net diagonally, the error goes to and fro from corner to corner. Those are the teeth.

**What we changed.** The land knows something better than the slope: how high a place lies *above the floor*. On every wall, this number has the same value along a straight, level line. So each corner now carries its height, and grass ends 25 centimetres above the floor.

![](_assets/k02-spikes.jpg)
*144 metres, looking to the left. Before and after.*

We needed three attempts:

1. The first one broke four other parts of the library. They replace exactly the line of the shader that we had changed. So we looked for a place where the number could travel without a new line. The ground already carries two numbers for the footprints, and these only matter within three metres of the trail. Farther away, nobody reads them. There they now say something else.
2. The second one left a green crack in the rock at 86 metres. The composed land begins there, and our number jumped from "not known" to "five metres". On the way it passed through "ten centimetres", and that means grass.
3. The third one painted a green heart behind the waterfall. The ledge comes down to the pool there, and grass grew along all of it. Now grass only grows on ledges that are level.

As a present, all ledges now have a fine green line. It looks as if somebody had planned it.

*An error that you find in your own place is in all other places too, if it comes from the tools. So look there first.*

---

## 3. Twelve colours, and one picture

**What we did.** Somebody asked us what the big plan for the art direction is. We wanted to give a good answer, so we first photographed the whole walk, each of the twelve chapters once, and put everything on one sheet.

![](_assets/k03-twelve.jpg)
*From left to right and from top to bottom: the Hollow, First Light, the Open Pasture, the Moss Cathedral, the Hanging Gardens, the Opal Shallows, the Long White, the place where the large ones lay down, the Dark, the Night Bloom, Thirty Doors, the Shore.*

**What we saw.** Twelve strong colours. And, except for First Light, always the same picture: a trail in the middle, a plain to its left and right, and something that stands on the horizon.

In none of the 23 entries so far had we looked at the world as a whole. One place had become good, and because of that we had not noticed how empty all others were.

**What we decided.** Every chapter gets *one picture that stays with you*, and land and light are built around it. The Hollow: one small lamp in the blue. The Long White: a harp, alone. The Dark: the tall one bends over the lamp.

And then came the sentence that changed our order of work:

> "This world feels so empty right now, but you know how to fill it: ecosystem, rules, vegetation, interest. It's all there."

It was. We had only looked at the wrong place.

---

## 4. The ecosystem moves in

**Where it was.** *Worlds* is also a book, with 28 chapters and more than three hundred scenes. Its library lies in our own project, and we had taken single plants from it. We had never looked at how the book fills a whole wood. Here is what its scenes look like:

![](_assets/k04-book.jpg)
*Scenes from the book. Look at the last one: leaves right in front of you, reeds behind them, then living arches, and crowns as large as clouds.*

**What we did wrong until then.** Our own list of plants worked like this: "150 tufts on 1,000 square metres, 26 curls, 16 parasols". Each kind was scattered on its own, and none of them knew of any other. That gives you a lawn with things on it. It never gives you a wood.

**How the book does it.** It calls it a *biotope*. A biotope is a list of layers, from large to small. The large ones take their place first, and the small ones look for the large ones:

```js
const forest = biotope('Forest')
  .giants(great,     { apart: 12.5, dense: .92 })                                  // old trees, 12.5 metres apart
  .rocks(rock,       { apart: 7,    dense: ({ foot, trunk }) => … })                // stones at walls and at trunks
  .trees(fernpalm,   { apart: 3.6,  dense: ({ shade }) => .15 + .8 * shade })       // likes the shade
  .bushes(thicket,   { apart: 3.4,  dense: ({ way }) => ease(3.2, 7, way) })        // not close to the trail
  .herbs(fungi,      { around: 'greattree', within: 1.3 })                          // mushrooms at the foot of the trees
  .herbs(blooms,     { apart: .75,  patches: 7, share: .2 })                        // flowers, in patches of seven metres
  .herbs(light,      { apart: 7,    dense: ({ shade }) => shade < .5 ? .5 : .04 })  // where the crowns leave a gap, light falls in
```

Read it once more. These are not numbers of plants but *relations*. Ferns grow on the backs of the ledges. Ivy hangs over every edge. A tree gives shade, and the shade decides what grows below it. Move one tree, and its mushrooms go with it.

There is a biotope for nearly every one of our chapters: `gorge`, `meadow`, `forest`, `hanging`, `shore`, `steppe`, `night`, `moor`, `marsh`. As if somebody had known.

**What we had to build.** The book lets a scene grow once, and then it stands there. Our walk is 3.7 kilometres long, and it has to grow while somebody walks. So the land is now cut into squares of 64 metres. Each square grows with a margin of 18 metres around it. The dice of a plant belong to its *place*, so two squares that are neighbours find the same plants in their common margin, and one sees no seam. The large plants of a square come first. Its moss only comes when you are near.

Three things stay in the hands of the artists, because they are composition and not nature:

- **Thick and open take turns** along the trail, about every thirty steps.
- **Landmarks keep their room.** Before them, the land opens.
- **Three windows for each landmark.** From 92, 58 and 30 metres before it, nothing grows into the view.

**What came of it.** We changed nothing else. The same land, the same light, the same colours, the same places:

![](_assets/k04-before-after-1.jpg)
*The Hollow, the Moss Cathedral, and the Hanging Gardens, before and after.*

![](_assets/k04-before-after-2.jpg)
*The Open Pasture, the Opal Shallows, and the Night Bloom, before and after.*

In the Hollow, one is suddenly small: a mushroom reaches to your chest, and leaves hang over the trail like roofs. In the Night Bloom, the light comes from the ground.

**What is wrong with it.** Do not let the first joy blind you. We put all twelve pictures next to each other once more and found four things:

1. The same brown grass stands in six chapters. It is called `oats`, and the biotopes of the book like it. In a book, one scene has it. In a walk, one sees it for two kilometres.
2. The pasture is chest-high now. One was supposed to see *everything at once* there.
3. The old trees with their huge roots are gone from the forest. The new ones are slimmer.
4. In the Long White, brown tufts stand in the snow. There, nothing should have been added at all.

*First let it grow. Then cut.*

---

## 5. What the three have built

**The rules of the game.** Each of the three had their own copy of the world, the guidebook, a task and nobody to ask. All three are the same language model, DeepSeek, each with a different profession and a different past. They could look at their own pictures.

![](_assets/k05-first-pass.jpg)
*From top to bottom: the environment artist, the lighting artist, the programmer.*

**The environment artist** was to build a clearing in which somebody has left something behind. They took a sun hat. "The hat is the person's absence," they wrote in the report, "and a figure would have pulled the eye off it." One walks through a dark corridor between old trees, and then it opens.

**The lighting artist** had this sentence: *The last sun of the day touches only the bones, and everything else is already blue.* They cut two side gorges into the rock, each 360 metres long, so that the low sun reaches the two ribcages and hardly anything else. In front of the first one they put a pool that shows it a second time. We would not have had this idea.

**The programmer** was to give the artists a new word for low mist over water. It works, it is right for both eyes, and it comes with a recipe.

**What they stumbled over.** All three kept a list, as we had asked. It has 33 entries. Two of the three lost time at the same place: the guidebook said that a mood changes "every other colour in the world". It did not. Sky and light changed, and the ground stayed orange. The lighting artist tried it for two rounds before they looked into the program.

We did not correct the sentence. We corrected the program. Now a mood does what the sentence had promised all along. *If two people understand you in the same wrong way, they are right.*

**Then we compared.** Their work next to ours, without excuses:

![](_assets/k05-review.jpg)
*Strips all the way round. From top to bottom: the clearing, the ribs, and our own pond in First Light. In all three, about half of the picture is bare ground.*

The third strip is ours. We had photographed this pond again and again, and had never noticed it.

The differences to the best pictures of the walk were always the same four:

1. **Nothing stands close to you.** One looks at the place as at a stage.
2. **There is only one colour.** All green, or all blue.
3. **It is too shy.** The mist is correct, and nobody sees it. The hat is as yellow as the lawn.
4. **They had no picture to aim for.** We had the scenes of the book in front of us. They had only rules.

None of these was a lack of skill. Three of the four were not in the guidebook. The first one was there, but nobody could check it.

---

## 6. A number for "too empty"

**The idea.** One can say "put something close to the eye" ten times. It helps more if something tells you right after each picture whether you have done it. The engine knows for each point of the picture how far away it is. So `look.mjs` now prints a line below each picture:

```text
2326   bare ground 50  rock 36  water  0 | near  0  middle  1  far  3 | sky 10 %   blue 91, violet 8      the blue basin of the lighting artist
2998   bare ground 21  rock  0  water  0 | near 16  middle 19  far 14 | sky 30 %   violet 41, blue 33, …  our Night Bloom
```

*Near* is everything closer than 4 metres. We measured the six places that open the guidebook, and they lie close together: 21 to 29 percent of bare ground, 5 to 16 near, 12 to 22 in the middle. The empty ones lie far away from that. Before we measured, we had only had a feeling.

**Where the emptiness comes from.** We let the same wood grow six times, each time with one more layer:

![](_assets/k06-layers.jpg)

Look at the percentages. The giants change the *mood* of the picture, but hardly its emptiness. The largest step comes with the *bushes*, with everything between the knee and the head. That was the layer that was missing in the clearing, in the basin, and at our pond.

**First Light gets it too.** We were afraid of this one, because the place was good. In the first attempt we did too much:

![](_assets/k06-rash.jpg)
*184 metres, looking to the left. Fungi and cracks, evenly spread over the rock, look like a rash. On the right the cracks are fewer. We took the fungi out altogether after this picture.*

A wall that carries light needs large, calm surfaces. Now there are a few lush places on it, and calm between them. The flowers turned from coral to pale rose, because coral belongs to the old tree and to the one who lives there.

![](_assets/k06-first-light.jpg)

**All twelve.** Every chapter except the Long White now has its own mixture of plants, small finds along the trail, and most have patches of moss, straw or leaves on the ground:

![](_assets/k06-twelve.jpg)

**One more thing that we changed for others.** A new layer in the middle of the list used to throw all plants below it again. One adds a flower, and a tree wanders to the other side of the trail. Now the dice belong to the *name* of a layer. Another name throws exactly this one again.

**What is still wrong.** At the shore and in the shallows, 40 percent is still bare ground, and hardly anything is near. Both need new land, and not only plants.

---

## 7. From the beginning, once more

The guidebook has a third version now. It begins with six pictures and their numbers. It has new rules: *Fill the place from large to small. Plants have neighbours. Let a second colour answer the first. Make it too strong first, then take half of it back.*

Whether it is better, we cannot decide ourselves. So three new people have begun, an environment artist, a lighting artist and a programmer, with the same tasks, word for word. Their book tells them that three others came before them, and what was missing in that work, since this is part of what the third version teaches. But it does not show what those three built: from their copies we removed the pictures, and the story about the hat.

If the book has become better, one should see it in the pictures. If not, we will write that here.

---

## 8. The Dark, and the step out of it

**The sentence.** *It is the gorge of the morning once more, without a sun. And at its end one steps out into a light that comes from the ground.*

In the story of the walk, this is the lowest point. A tall one stands in the way and puts out the lamp of the small animal that has come along since the morning. From there on, one is alone. Then the night opens, and nobody was ever alone.

**What was there.**

![](_assets/k08-dark-before.jpg)
*2570 to 2830 metres, before. The tall one stands in the third picture. Can you find it?*

It was dark, and nothing else. Rock, ground and sky were the same black. We had thought that darkness makes itself.

**The one idea that this place needed.** In the dark one does not see things. One sees their *outlines*, against something that is a little lighter. So we did not make the things lighter. We made the *air* lighter: the haze in this gorge is now a pale violet, lighter than anything that stands in it. What is near is black. What is far away sinks into the haze and gets lighter with every metre.

```js
gloom: { of: 'The Dark', colors: { sky: '262452', haze: '5a5698', … }, … }
```

That is all. It is the rule of the dark frame (rule 10 of the guidebook), turned inside out.

![](_assets/k08-dark-after.jpg)
*The same gorge. The tall one, a fallen trunk, the first flower, and the gap.*

**The land.** We took the numbers of First Light and made them narrower: 11 metres to each side at the entrance, then 7, then 4, then a little more than 3. Only where the tall one stands is there some room, because one has to be able to look at it from its feet to its head. Two fallen trunks lie across, as in the morning. There one could see the bark. Here they are two black beams.

At 2790 metres the way turns. The narrowest place lies exactly in this turn, and that is no accident: the rock hides what comes, until the last step.

**The way out.** In the first version one came out of the gap and stood on an empty lawn. The Night Bloom only began about 35 metres later. The best moment of the whole walk was a lawn.

Three changes:

1. **The bloom begins right behind the gap.** For this, artists have a new word, `grows`. It says what grows where, if it is not what the chapters say.
2. **A sill.** The trail climbs to 5.6 metres and then goes down to 1.6. So one does not stand *in front of* the field, but above it.
3. **Clear air.** On the sill, the mist goes away within a few steps. Only then does one see the great flower, straight ahead, 220 metres away. In First Light, the same trick showed us the wheel.

![](_assets/k08-out.jpg)
*In the gap, on the sill, a few steps on, and from the sill to the left.*

The numbers say the same as the eye. In the Dark, near and middle together have between 9 and 19 percent, and everything is blue. On the sill, near and middle have 34 percent, and there are four colours.

**What a test found.** One of our tests walks along the whole way and checks at every metre that the light does not change too fast. It found two faults. The air on the sill cleared a little too quickly, and that was easy. The other one was worse: at 2850 metres our list ended, and the usual mist of this place came back in a single step, from .5 to 1.26. No picture had shown it, because no picture was taken there.

*A list has two ends. Look at both.*

**What is still missing.** The pictures are taken without the story. The glow under each step, the lamp that goes out, and the nine hundred that rise are there when somebody really walks. We still have to look at all of it together.

---

## 9. A picture that was not the same

**What we wanted.** Each of our rounds begins with a photograph, and each photograph had become slow. Before a single picture, the stage prepared all 286 kinds of plants of the walk, in all their colours. One place needs only a small part of them. So now a kind is prepared when something of it grows for the first time. For the same three pictures, loading took 24 seconds before and 8 seconds after.

**What went wrong.** We took the same three pictures before and after this change and compared them point by point. Two were the same, except for a few points. In the third one, a shadow lay on the grass at 130 metres that had not been there before.

![](_assets/k09-shadow.jpg)
*Before the change, after it, and where they differ. Look at the grass on the right side of the trail.*

**What it was.** Our first suspicion were the far hills. Their shade comes from a map of its own, and perhaps this map remembered where one had been before. We walked along the way in a program and compared it with a new map every ten metres: no difference anywhere. So that was not it.

It was the grass. Grass throws no shadows in this world, because nobody would see them and they cost a lot. But the very first map of shadows contained everything once, to have it ready. The sun stands at 5 degrees there, so each blade threw a shadow that was eleven times as long as itself. The old stage drew this first map 700 metres away, where no one looked.

It is repaired where it began, and the pictures are the same again, except for one point in a thousand.

*When you make something faster, take pictures before and after, and let a machine compare them. The eye would have believed both.*
