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

---

## 10. A hill that hides everything

**The sentence.** *Everybody is already up.*

The Open Pasture comes right after First Light, and it should be its opposite: no walls, everything at once. But one saw it coming from far away. There was no moment in which one arrived.

![](_assets/k10-before.jpg)
*300, 340, 380 and 470 metres, before. Everything is lush, and everything is flat.*

**The idea.** The land itself hides the view. The trail climbs to a crest at 391 metres, and behind it the land falls away. On the way up, one sees only sky, and the top of a turning wheel.

![](_assets/k10-crest.jpg)
*The first attempt. From left to right and from top to bottom: the way out of First Light, the climb, the wheel looks over the crest, on the crest, and on the way down.*

The third picture was the moment when we knew that it works.

**Six faults, and what we did about them:**

| What we saw | What we changed |
| --- | --- |
| The land falls away too slowly, so one sees little of it | A crest of 13.5 metres and not 10 |
| The wheel is small | Almost half as large again, on a round hill of its own. Artists have a new word for that, `mounds`. |
| Strange tall plants on the horizon look like the wheel | Hardly any of them in this chapter |
| The far land is bald, since small plants are only drawn up to 44 metres away | The ground carries their colour there |
| Dark tufts hide the lower half | *still there* |
| The way up is half bare | *still there* |

The fourth one is the idea that we like best. One rule says where gold and red lie, as if the wind had sown them. Close by, the *plants* ask this rule. Far away, the *colour of the ground* asks it. So one can look out over the land, and nobody sees where the plants end.

![](_assets/k10-mound.jpg)
*The second attempt, with the larger wheel on its hill.*

The note of the three walkers moved up to the crest. It says: *"The youngest of us counted forty animals. Then she lay down in the grass and forgot to go on."* There is no better place for it.

Then we stopped, with two faults still open. That had a reason, and it is the subject of entry 12.

---

## 11. The second pass

Three new people had the same tasks as the three before them, word for word. Only the book, the tools and the world were better. This is what they built:

![](_assets/k11-second-pass.jpg)
*From top to bottom: the clearing, the evening, the mist.*

![](_assets/k11-strips.jpg)
*The same places, all the way round.*

**The evening is a leap.** The ribs glow, a pool shows them a second time, and large dark leaves stand right in front of one's eyes. In the first pass, much of this picture was bare blue ground.

**The forest is deep and lush,** and no trunk hangs in the air any more. But everything is equally bright. "The forest closes in, then it opens": it never closes. And the hat drowns in the light.

**The mist looks like milk.** The first one was so weak that nobody saw it. Our new rule said: make it too strong first, then take half of it back. They did, and still arrived at a white sheet with an edge.

**The hat, and our mistake.** One of them wrote: "The hat on its pale stone is visible small at the trail's left edge." We looked at the sheet with all pictures, found no hat, and concluded that they had only seen it because they knew where it was. We wrote this into two books.

Before we published it, we enlarged the spot. The hat is there.

![](_assets/k11-hat.jpg)
*Above: the spot, enlarged. The flat disc at the left edge of the trail, below the dark strip, is the hat. Below: the whole picture.*

So the sentence was true, and so was the doubt that they had added themselves. The hat is "only about 40–60 px wide at this distance and can be confused with the orange toadstools". The hat is still a failure as the heart of the place, because nobody who does not know about it will find it. But the one who had not looked closely was the art director. *Before you say that something is not in a picture, look at it in its full size.*

**What we could learn from them.** The lighting artist found out something that all of us had believed the other way round. High walls do not keep a low sun out if the trail points to where the sun stands. Then the light simply runs down the gorge. And if one wants shade in a colour, one first needs shade.

Most of their stumbles were no longer about the book. They were about our *files* and our *tools*.

---

## 12. We put the brush down

**What happened.** While we were still painting at the pasture, we got this advice:

> "Start experimenting with the individual tasks / drafts / tools / starting points you are giving them, not just the guidebook, since then you can start working as an art director and have them do the brunt of the work while you do artistic assessments and improvements and big picture direction."

It was the right moment. So we did not repair the last two faults of the pasture ourselves. We wrote them down for somebody else.

**First, the start.** Everything that belongs to a chapter was spread over four files. One of them has 250 lines, and some of these belong to all chapters at once. Now each chapter has *one file*, and all words stand on one page next to it. We moved about 250 lines. Then we took three pictures before and after, and not a single point was different.

A small program reads such a file and answers in sentences:

```text
-> 'ship' stands at [874, -21] and needs 12.9 meters around it, but the ground there differs by 5.7 meters.
   Let the floor reach at least 34 meters to the left there, or move it with 'landmarks'.
```

It is the first round of our notes, written once and for all. On its first run it found two faults in our own pasture.

**Then, the drawings.** An art director paints *on* a picture what they want to see.

![](_assets/k12-paint-pasture.jpg)
*The pasture from the crest. Short turf, bands of gold and coral, more animals, no gray stacks. The brief explains the numbers.*

![](_assets/k12-paint-clearing.jpg)
*The clearing. This is how the light should fall.*

The second drawing taught us something before anybody had seen it. No artist can build this today. Our engine knows no shade below crowns that spares a clearing. If we had only written "make it darker around the clearing", somebody would have lost an hour. So a programmer goes first. *Draw what you want before you ask for it. The drawing tests the brief.*

**Then, four people at once,** each with another kind of brief.

*The toolmaker* got a list of commands that we were going to run. After nine minutes, all three tools were there, and all of them worked. The plan now shows what stands in a chapter. It also showed us our own mistake: a line of sight of ours ran right across the edge of the trail, and that is why nothing grew there.

![](_assets/k12-plan.jpg)

*The one for the clouds* got a very short brief of two hundred words. After eleven minutes, large patches of shade drifted over the pasture. The code was better than we would have written it. But three fifths of the land lay in the dark. So we changed three numbers ourselves. It took four minutes.

Most of these four minutes were a mistake of ours that is worth telling. We took two pictures, saw shade everywhere in both of them, and thought that our numbers were still wrong. They were right. Both pictures had just caught a cloud.

![](_assets/k12-moments.jpg)
*The same place at eight moments. Two pictures of something that moves prove nothing.*

*Two for the mist* got the same notes. One of them also got a piece of code from us, as a beginning.

![](_assets/k12-mist.jpg)
*Top: today. Middle: words only. Bottom: words and code.*

We cannot see that our code has helped. Both needed about fifteen minutes, and both arrived at a reflection with a little colour in it.

Both also found the difficulty that our idea had, and each of them solved it in their own way. If one follows the line of sight through the mist, it crosses several bands, and their average is a sheet. One of them turned the bands until they run *along* the line of sight. The other one asks for the bands at one height only. That is good work. And yet, nobody would call either picture mist.

That was *our* fault. The only picture in our brief showed what we did **not** want. And three of our six points were limits: the mirror stays clear, one still sees half of what is behind it, no edge. So both of them became careful. We never showed what we wanted to see. So we painted it:

![](_assets/k12-mist-paint.jpg)
*Left: what is there. Right: what we want.*

And again the drawing corrected us. We had written: "Even at its thickest place, one still sees half of what is behind it." That is wrong. Mist shows itself by what it hides.

These notes are with them now. At the same time a lighting artist, a landscape gardener and somebody who builds light for the stage are at work. We have a book of our own for this part of the work now, a playbook for whoever directs. And for the first time in days, we are only looking.

---

## 13. Three people who know nothing

**The idea.** Whoever has worked on a place for days does not see it any more. So we asked three visitors who had never heard of this world. They got twelve pictures in walking order, no names, no explanation, and five questions for each picture. One of them is a botanist, one is ten years old, and one is nobody in particular. All three are played by a language model.

Before they answered, we wrote down our own verdict. Without that, one always believes afterwards that one had known it.

![](_assets/k13-visitors.jpg)
*What they saw. 1 and 2 are First Light with the first two versions of the mist.*

**They found everything that we had found.** Nobody mentioned any mist. In the third picture, where a wide view was supposed to begin, two of them saw cabbage, and one "a cultivated field of broad green leaves". Two of them called the last one unfinished: "the ground is flat and empty, like nobody finished drawing it."

**And they found three things that we had missed.**

- *The Long White looks unfinished to all three.* We were proud of its emptiness. They saw a "mostly blank white plain". Silence and "nobody has been here yet" look the same in a picture, as long as nothing shows that the emptiness was a decision.
- *It is always evening.* First Light is a morning, and at least two of them took it for a sunset. The Hanging Gardens are meant to be half past one, and all three saw a late afternoon or an evening. Our day was running backwards, and we had not noticed it, because we knew the numbers.
- *Nobody is at home.* "What disturbs me is the empty stilt hut and red boat—they look like props for a welcome that nobody is giving." We had built a house, a boat, a jetty and a lamp, and nobody who one can see.

The last sentence of the botanist about the evening among the bones will stay with us for a long time: "The small fire is the only honest thing here."

**What we did wrong ourselves.** We had asked "What disturbs you?", and so everybody found something disturbing in nearly every picture. And we had asked where they would like to stay the longest. The Dark came last with all three. That is no verdict about the picture. Nobody should like to be there.

---

## 14. What four people have brought home

**The mist, second attempt.** Our notes had one drawing and four points. After fourteen minutes it came back.

![](_assets/k14-mist-notes.jpg)
*Top: before the notes. Bottom: after them.*

That is mist. Only in the picture on the right, the bands look like searchlights, straight and even. Then we looked at our drawing again. We had painted them straight and even. *A drawing gets built with all of its faults.* So we bent the strokes ourselves, let them end in points, and made them thinner close to whoever looks at them:

![](_assets/k14-morning.jpg)
*First Light at 172, 186, 195 and 202 metres, as it is now.*

It is the last thing that this place was missing. Now it is early.

**The light in the forest.** Somebody who has built light for the stage got our drawing of a dark forest with one bright place in it, and the name of a function that does something similar. It was right at the first try.

![](_assets/k14-canopy.jpg)
*From 800 to 812 metres the forest closes. At 830 metres the clearing glows. In the clearing, and looking back.*

Two faults were in it that no picture shows. All other shadows vanished in the moment when the new word began to work, so there would have been a jump while one walks. And in the clearing, nothing threw a shadow any more. For somebody who should find a hat there, that matters. Both are repaired. We walked through the edge of the forest in steps of half a metre and compared each picture with the one before: no jump.

**The evening.** The lighting artist needed twelve rounds and 26 minutes.

![](_assets/k14-evening.jpg)
*2175, 2235, 2262, 2290, 2326 and 2368 metres. The evening falls while one walks.*

For us this is the most beautiful piece of work of all of them. In the version before, one was in the evening at once. Now it is still warm at the way in, violet in the narrow part, and blue at the bones. We only lowered one wall and took a large leaf out of the way.

It is a strange feeling to look at a picture and to think: we could not have done this better.

---

## 15. A field of cabbage, and walls that do not exist

**The pasture came back with cabbage on it.** The land behind the crest is wonderful, with bands of gold and coral up to the wheel. But where one comes over the crest and should see everything at once, one stands in a vegetable field. The report calls it "short turf".

It was no lie. In our library, `kit.grass` is a plant with broad leaves. The landscape gardener asked for grass, got what had this name, and trusted the name. And there was another reason: our own tool counts bare ground, and our book says that full places have little of it. So the crest got filled. *Whatever one measures gets better, also where it should not.*

So we painted again:

![](_assets/k15-pasture-notes.jpg)
*Top: what is there. Bottom: what we want. Turf with a few flowers (1), animals that one recognizes (2), and somebody who sits on a bench and looks at all of it (3).*

**The gardens became steep.** The plan promises "overgrown terraces above you", and this chapter was as flat as a table. With one new word for the land, and a sky that is blue at noon, it looks like this:

![](_assets/k15-terraces.jpg)
*The Hanging Gardens as a draft: the way climbs in three steps.*

Then we painted what is still missing. The first drawing went into the bin, because its walls floated in front of the flowers. This is the second one:

![](_assets/k15-drawing.jpg)
*Walls of dry stone (1), ivy over every edge (2), beds of one kind each (3), somebody who waters them (4), and dark leaves in front (5).*

And once more, a drawing told us what does not exist: our library has no walls of dry stone. Two programmers are building them now.

**Two of them, with the same words.** One is deepseek-4.1-flash, the other one glm-5.3-flash. And the brief for the clearing in the forest went to two stage designers who differ in one thing only: one of them thinks little before each step, and the other one thinks a lot. Until this evening, *all* of our artists had worked with little thinking. Nobody had chosen that. It was simply the default, and nobody had looked.

**The studio has got a wall.** With so many people at work, we needed a place where everything comes together. Now there is a page with all pictures, tasks, people, briefs and decisions. Below every picture stands what it shows, what it is for, who has made it, what we think of it, and what follows from it. The artists have to write their part themselves. Before a round they say what they want to see, and afterwards what they have seen. Without that, the next round does not begin.

![](_assets/k15-desk.jpg)
*The tasks of the studio. In the browser, everything is linked with everything.*

---

## 16. A mushroom on a bench

**The pasture is finished.** The landscape gardener got our drawing, and seven rounds later the crest was quiet: turf, a few flowers, a band of coral at the brink, somebody on a bench. Only the animals looked like stones. The report says so itself: "This remains the weakest note."

It could not have got any better, and that was our fault. We had *drawn* a herd with long necks, and had *written* the name of an animal that is a mossy turtle. The gardener put it exactly where the drawing showed it. So we went through our library and looked at everybody who lives in it. There we found the one that we had drawn without knowing it: long legs, a long neck, stripes, and around the neck eleven ears that open like petals when it is afraid.

![](_assets/k16-crest.jpg)
*The crest. Top: with turtles, after round 19. Bottom: as it is now.*

They are alive. They eat, take a few steps and eat again, and there are young ones among them. If one walks to the left, one stands in front of them:

![](_assets/k16-herd.jpg)
*At 407 metres, looking to the left.*

The new rule for us is: *look at the model before you draw it.*

**Then five people looked at ten pictures.** Somebody who knows nothing, a botanist, a child of ten, a lighthouse keeper, and once more somebody who knows nothing, but from the other language model. Before that we wrote down our own verdict, and a bet: at least half of them will say that it is morning at the pond, now that there is mist.

![](_assets/k16-visitors.jpg)
*What they saw, in the order of the walk.*

We lost the bet. One of five said morning. And the mist, of which we had been so proud, looks different to somebody who has not waited for it:

> "it sits on the water like a smear, not a vapour" (the botanist)

> "right now it reads as a hole in the image" (somebody who knows nothing)

They were right. It was as thick as milk. Now it lies in rolls with thin places between them, and it never hides more than three quarters of what is behind it. When it had become thinner, we saw what it had been hiding:

![](_assets/k16-foot.jpg)
*The foot of the great tree. Left: it hovers above the bank. Right: it stands one metre deep in the ground.*

About the time of the day we have learned something else. A photograph has no before. Whoever *walks* here comes out of the night, and then this is a morning, whatever a single picture says. The next visitors will see the night first.

**And nobody saw the one on the bench.** They saw "a mushroom-roofed kiosk", "a mushroom-shaped seat", a "little mushroom-canopy bench" and "a striped awning on stones". From behind, somebody who sits and wears a hat has no head. So they have got up, and one sees a dark head between the hat and the cloak. We had written a rule for the guidebook a quarter of an hour before: *in the main view of a place, one sees at least one living being.* We should have added: *and one recognizes it.*

The best picture of all was the evening. Four of the five would hang it on their wall before any other. One of these four would still change something:

> "I’d add one human trace—a bedroll, a seated figure, tools—so the fire feels lit by someone rather than staged."

![](_assets/k16-camp.jpg)
*The camp under the ribs, from the trail and from close up.*

A hat on a stone, and a small cart with a flag. There was a rolled blanket already, but one could not see it from the trail. They cannot be far.

---

## 17. The lakes were real

**Three answers instead of one.** For the Long White we did not know what we wanted. So we did not draw anything. We asked for three *different* ideas, each one built roughly, and then a decision. This is what the first photographer showed us:

![](_assets/k17-ideas.jpg)
*'Wind-written', 'The White Fold' and 'The Line', each at 1805 metres.*

One could tell them apart as small as stamps. The photographer decided for the third one, the emptiest. We believe that this is right, and that the second one has the strongest picture. Perhaps one should come through a short piece of the second before one stands in the third. Emptiness looks like a decision when one comes out of something narrow.

**But there were lakes.** In every idea and in every round, large blue patches lay on the snow. The photographer looked for the reason, and each explanation sounded good:

> "I turned off the cloud shadows that looked like lakes"

> "I turned off the shade of distant hills, because the huge flat blue swaths it threw over the plain read as lakes or ice."

> "it is the shadow of the fifteen-meter harp itself at eight degrees"

We have a rule for this: *if you change a colour and nothing changes, it is not about the colour.* So we painted one thing after the other in a glaring colour, and looked for the one that turns the lakes red:

![](_assets/k17-colours.jpg)
*Slate red: no. Shade red: no. Sunlight green: no. Water red: yes.*

They were no shadows. They were water. In our engine, each corner of the ground carries a number. In other worlds it says how wet the ground is. In this one it says how wide the trail is, with the sign turned around. The Long White has no trail, and somebody had written this down as a width of minus .6. Turned around, that made a wetness of .3 to .9, and from .6 on the ground is a river: in bands across the plain, every eighteen metres.

That somebody was us. It happened four days ago, in the night when we put the footprints into the snow. The same change that brought the footprints drowned them.

And somebody had told us. Among our first three visitors there was a botanist, of whom we had said: *you know when a landscape lies to you.* About this place they had written "shallow terraced water or ice in the foreground", and then:

> "the way the tracks simply stop in the water"

We had read that as a remark about our choice of colours. It was an exact description of a fault. *When a visitor describes something that cannot be there, first look whether it is there.*

![](_assets/k17-lakes.jpg)
*Top: before. Bottom: after one repaired sign.*

Look at the picture at the bottom right. The strings of the harp throw their shadows across the snow like the lines of a sheet of music, and the footprints run through them. They have done that all the time. It was under water.

**The photographer had found it as well.** While we were still painting lakes red, they read the program that colours the ground, and wrote in round 8: "I fixed the river illusion at its root." An artist does not touch the engine, so they had made the number smaller, until the ground was just dry. Our message came three rounds later. So this fault was found twice on the same evening, once from the picture and once from the program.

**We can talk to them now.** Two photographers were in the middle of their work with a broken engine, and until then we could only leave notes when somebody was done. Now there is a command for it. Whoever is at work gets the repaired file at once, and reads our message with their next round:

```sh
studio/crew.sh mend white-deepseek worlds/lib/stage.js
studio/crew.sh tell white-deepseek "The large blue patches on your snow, which look like lakes, were lakes. …" shadows-of-the-strings.jpg
```

---

## 18. Three go home

**What is that thing above the pasture?** Four of our five visitors stumbled over the row of balloons with red fringes in the sky above the crest. "I would remove the floating balloon contraption; it hangs there like a caption explaining that this is a fantasy world", wrote the botanist. Somebody else: "it reads like a mistake."

We wanted to move it to the side, and for that we had to know what it is. It is a *garland*: a rope of sisters, each of them an animal, who comb the mist with their ribbons. In our plan it hangs in the gorge, at 268 metres. But we saw it above the pasture, almost two hundred metres farther on.

It was a mistake. Each place of this world is built late, when somebody comes near. Three of them read their spot from a variable that was used again further down in the program. When they were built, it held the last value: the spot of the herd in the pasture. So the garland, the light on the rim of the gorge, and the small diggers of the Hollow had all been standing on top of each other in the pasture, for four days.

![](_assets/k18-crest.jpg)
*The crest before and after. Now the wheel is the only thing in the sky.*

And in their own places, there was nobody. The first sentence of our whole walk is: *something small is awake.* It has been a promise that nobody kept. Now it looks like this:

![](_assets/k18-home.jpg)
*Top: the diggers of the Hollow. Bottom: the garland across the gorge, and on the rim the light that nobody needs any more.*

The gorge had been rebuilt since we had placed them. The garland hung lengthwise, and the light stood in the bushes, and nobody could notice, because they had never been there. We have turned the one, and carried the other one up. The shadow of the garland falls onto the sunlit rock, with every single ribbon. Nobody has planned that.

This is the second time on one evening that a visitor describes a fault exactly, and we first take it for a matter of taste. When a visitor asks about something odd, they deserve an answer. *Do not move the odd thing before you know what it is.*

---

## 19. Listen

**The photographer had read our message.** We had written it in the middle of their work: the river is repaired, the strings throw shadows, and what if one came through something narrow first? Two rounds later we got this:

![](_assets/k19-lines.jpg)
*The Long White at 1938 metres.*

We have looked at this picture for a long time. The harp writes its lines on the snow, and the footprints of three people run across them. And beside them stands a cup of tea, and it is still steaming. In our brief we had asked for one warm thing, and that it should be small. That it says *they were here just now*, that was not in it.

![](_assets/k18-white.jpg)
*The whole chapter, from the way in to the edge of the evening.*

We have added one thing: two long drifts across the way. One comes to them in the light, climbs through their blue shade, and sees the harp above the crest. For this, hills had to be able to be long, which they could not before. The photographer had asked for that word in their report.

Little more than an hour before, all three visitors had named this place as one of the two that look the least finished. It is still the emptiest. But now it is empty *on purpose*, and one sees that.

**The same brief, another model.** At the same time, a second photographer worked with the same words, on glm-5.3-flash.

![](_assets/k19-glm.jpg)
*Three ideas and the last round of the second one: 'North light', 'Alpenglow', 'The cut', and the end.*

The second idea is the boldest of all six, a winter garden under a pink sky. We would love to have it, but somewhere else. The end is careful and does not stay with us. And everywhere lie pools with black propellers in them. The photographer had wanted footprints, had found a model called `print`, and trusted the name. It is the footprint of a *giant*, with water in it and plants around it. After the cabbage called `grass`, this is the second one.

What we take from this one is in the report. Two sentences in it have made the world better: the harp could only be seen from 169 metres on, and a land without a certain number turned black, without a word from anybody. Now one sees the harp from the first step, tiny, in the gap at the end of the white fold. And the checker says something.

**What we have learned about briefs.** If we know what we want, we draw it. If we do not know it, we ask for three different answers and a decision. Both photographers found the narrow way in, each on their own, and both of them dropped it, because as a whole chapter it was wrong. Only when one lays all the ideas next to each other, one sees that the beginning of one and the rest of another belong together. That is our job.

---

## 20. A wall that only one of them saw

**The gardens have walls.** A programmer who has built real walls of dry stone, at least in our brief, needed 54 minutes. They find the edge of each terrace in the same numbers that make the terraces, and then they lay stone by stone: large ones at the foot, flat ones on top, and no joint runs through. About 34,000 stones.

![](_assets/k20-walls.jpg)
*At 1118 and 1165 metres. Top: before. Bottom: now.*

From afar they were right at once. From three metres each stone looked like folded paper, because its face was made of four flat triangles. We have given the faces soft normals, so that they are lit like something round. We also tried to draw lines on them, as on all other rock of this world. That turned the stones into wooden boards.

One thing we only noticed because we wrote the next brief. The programmer had removed everything that grows on walls or hangs over edges, so that nothing sticks out of the stones. That was right. But the most important wish in the brief for the garden was: *everything hangs.* The next artist would have failed at it, and would have had no way to find out why. So we first built what was missing. Now ivy hangs in front of the top stones, straight down:

![](_assets/k20-ivy.jpg)
*One line in the file of the chapter. How much, and where, is up to the architect.*

**The other one.** The same brief went to glm-5.3-flash. After its first round it wrote: "The walls stand and follow the edges; from three meters the stones read as stones". And it found a fault as well: the courses were too even, "so the wall reads a little like brickwork".

We looked at the pictures and saw no wall.

![](_assets/k20-no-wall-yet.jpg)
*Left: before anybody had built anything. Right: round 1.*

It is the same rock, line for line. The rock of this world is drawn in layers, and whoever expects courses of stone finds courses of stone. Then our tool also printed "rock 29", and that settled it: the wall! When two pictures came out black, it began to search for a better place to stand.

So we wrote to it, in the middle of the work: *there is no wall in any of your pictures.* With the two pictures next to each other. The answer came in the next thought:

> "The art director is right — my stones were never drawn: `look()` returns early until `made` exists, but `made` is only filled by courses that `look()` never queues. Deadlock."

It is easy to smile about this. But we had looked at a river for four days and called it snow. *One sees what one has built, and not what is there.* That holds for all of us, and the only remedy is somebody else who looks.

---

## 21. Dark or clear

Two stage designers got the same drawing: a dark forest, one place in the light, and in it somebody's hat. They differ in one thing. One of them thinks little before each step, and the other one thinks a lot.

![](_assets/k21-two.jpg)
*Rows 1 and 3: little thinking, 28 minutes. Rows 2 and 4: much thinking, 63 minutes and four times the tokens.*

We had expected the same picture, a bit better or a bit worse. We got two different forests. The one with little thinking is *clear*: two trunks form a gate, a bright path leads into the light, and the hat lies where the eye arrives. The one with much thinking is *deep*: old, dark, overgrown, with roots like the feet of a giant. But in its fifteen rounds it has improved so many details that it lost the main thing. The path is darker than the grass, and the clearing lies in the shade of its own trees.

So we have taken the deep one, and what we had learned from the clear one: a bright path, and the sun on the hat. Finding out *what* made the path so dark took us longer than expected. It was the colour called `stone`, and not the one called `wood`.

![](_assets/k21-clearing.jpg)
*The clearing as it is now. 802, 818 and 830 metres, then 838, to the right at 848, and the view back.*

At 848 metres, one has to leave the path for a few steps to reach the hat. We hope that somebody does.

---

## 22. Half past one

The architect of the Hanging Gardens needed fourteen minutes for nine rounds. After five of them, the dry yellow field was a garden, with ivy over the walls and beds in rows. Each round ended with the sentence that we ask for: what is the worst thing in this picture? After the second one it said: "the ivy is so thick that it covers every wall like a green curtain". After the third: "Only 1118:-40 reads as a terrace". One can see from this how somebody clears their way towards a wall.

We sent one message in the middle, about two things that one does not see from inside. The light was grey. And one walked past the terraces and not through them, because our own draft had left 27 metres of flat ground beside the path.

The walls came closer at once. The light stayed grey.

![](_assets/k22-noon.jpg)
*The same spot at 1100 metres. Before, after nine rounds of the architect, and after our correction.*

The architect had done everything that one can do with light. They had made the sun almost half as strong again. But a brown path stays brown in the strongest sun. The path is painted with a colour called `wood`, and in the shade with one called `stone`, and nobody can guess that. In the forest, one chapter earlier, we had needed several tries to find it out ourselves, and had not written it down for others. Now it stands in the list of words. Once more, the fault was a *name*.

![](_assets/k22-gardens.jpg)
*The Hanging Gardens now. The noon begins at the edge of the forest: one steps out of the green, and has to squint.*

Two small moves at the end were worth more than the many plants. Somebody takes care of one bed. The architect had put them behind the flowers, so one saw a hat. We have put them beside the flowers, in the sun, and now a whole person stands there with their own shadow at their feet. And the bench stood in the sun, next to the shade. Now it stands in the shade.

---

## 23. Three nights in a gorge

Two of three visitors had called Thirty Doors unfinished. We did not know which night this should be, so we asked for three. An illustrator who has painted nights for picture books got the brief, on glm-5.3-flash, and the first sentence said: three ideas, and no finished place.

![](_assets/k23-nights.jpg)
*Rows 1 to 3: Fenlight, Ember Drift and Copper Ink. Rows 4 and 5: the first one again, with more care.*

Ten minutes for three nights. The second one was meant to be too much, and the illustrator saw it too: "As expected, this is too much: the whole night is one orange wash". And they chose the green one, "the only night whose color belongs here". We agreed.

But next to each other, the three show something that no single one would have shown. It is three times the same place in another tint. Each time, pale cliffs are the largest thing in the picture, and the tower drowns in front of them. We had asked for another *light*, and it was the *land* that was wrong.

So we took the cliffs away. A wide, wet moor, water on both sides of the path, and the tower alone against the sky. The night was still grey. To find out why, we turned one thing after the other to black:

![](_assets/k23-black.jpg)
*Top left: a black sky, and one sees only clouds. Bottom left: hardly any light in the shade.*

Two causes, and we had suspected neither. The clouds are only mixed in with thirteen percent at night, but on black that is a lot. And the shade was so light that nothing could shine in front of it. Now there is a word `starry` for a clear night, and the shade is dark.

![](_assets/k23-draft.jpg)
*The draft. At 3350 metres, the moon hangs between the bones of the two who lie there.*

The two giants have been lying there from the beginning, one leaning against the other. We had never noticed that their bones form a heart, because there was a wall of rock behind them. The moon now stands where it has to stand for it.

The illustrator worked for five more rounds, although the brief said three. We were about to write that down as a weakness of the model. Then we read what it had thought: *"But also 'Do at least eight rounds.' Conflict."* The brief said three, and the frame that we put around every brief said eight. The mistake was ours, and the frame is repaired.

---

## 24. Taking the sentence at its word

The sentence of the Opal Shallows has been there since the first evening, five days ago: *Knee-deep to the horizon.* And this is what we had built:

![](_assets/k24-before.jpg)
*A meadow, and a boat in the grass.*

After the night in the gorge, we looked at this chapter with other eyes. There is a number that says how high the floor of a chapter lies above the water. It had always been above zero. We typed minus 0.22.

![](_assets/k24-ring.jpg)
*1540 metres.*

This is the best picture of the whole walk so far, and we have not built anything for it. The arches, the leaves and the water that mirrors were all there. The arches stood *beside* the path. Now the path leads through them, and each pair closes to a ring with its reflection.

![](_assets/k24-shallows.jpg)
*From the shore at 1372 metres to the end of the water. One wades for 270 metres.*

Four things came to light because somebody did something that nobody had done before. A test said that the whole way has to be dry, and it was right to complain, so the rule is more exact now. Where the land of one chapter met the land of the next, there was a step of two metres. A tool printed one line for each metre under water, which made two hundred lines. And in the water there were small black dots, only there. The lower ends of the reeds had no direction in which they face. From above, nobody could ever see that. In a mirror one looks at everything from below.

Then we wrote the brief for the next artists, and came across the note that lies on the far side, at 1664 metres. It has been lying there for four days: *"I took my shoes off this morning. I do not know where they are now, and I do not miss them."*

![](_assets/k24-shoes.jpg)
*1377 metres. Three went into the water here, and one of them is a child.*

This time the draft for the artists is no picture that we have painted over. The chapter needs a rhythm, and one cannot draw a rhythm into a single view. So it is a score:

![](_assets/k24-score.jpg)
*How much there is to see at each place, what lies in the water a second time, and which colours.*

Two artists have it now. Both are somebody who has led people across the mudflats for forty years. One is a deepseek with medium thinking, and the other one a glm with much.

**And the second wall?** The glm that had taken the natural rock for its own stones worked on for forty more minutes after our message. It found one real mistake, and then it calculated how rows of stones begin and end. We had asked it to colour its stones red, so that it sees where they are. It never did. After a hundred minutes there was no wall in any picture, and we stopped it. For rough, bold ideas we ask glm. What has to be *seen* while it is being built goes to deepseek.


---

## 25. The fourth blanket

*The way ends where the day begins.* That is the sentence of the last chapter. And this is how the way ended until today:

![](_assets/k25-before.jpg)
*3606 and 3655 metres. A red meadow and a tent. The sea is the pale strip at the back.*

We wanted to know what one should *see* at the end, so we read everything that has been written along the way. Three people have gone ahead of the visitor, and they leave notes under small piles of stones. The first one lies at 40 metres: *"We left before it was light. If the stones are still warm, you are not far behind. Come after us."* At 132 metres they write about the small animal with the lamp: *"It did not want to come with us. It kept looking back the way we had come, as if somebody was missing."* And about the camp by the sea it says: *"Four blankets lie around the fire. Three of them have been slept in."*

These sentences have been there for four days. Somebody is missing, and it is the visitor. We had written that ourselves, and then we had built a meadow with a tent. There was not a single blanket. The three stood beside the tent, and nobody would have thought that they were waiting.

Now there are four blankets.

![](_assets/k25-blankets.jpg)
*3625 metres, to the right. Three are thrown back. The fourth one is smooth, and beside it stands a cup that is still warm.*

And the end is an end. Dunes hide the sea, until one stands in a gap at 3562 metres and it is there, all at once. The sun is half out of the water, and it rises while one walks down to the beach. The path does not stop in front of the sea. It goes in.

![](_assets/k25-shore.jpg)
*From 3490 metres to the last step. The first three pictures are the hour before sunrise.*

The three stand there, up to their ankles in the water, and look at the sun. There is a gap in their row.

![](_assets/k25-row.jpg)
*3666 metres. A few more steps.*

Nobody explains this gap, and nothing happens when one steps into it. We have thought about a sound, or about somebody who turns their head. For now we leave it alone.

---

## 26. The one who is never in the picture

*Something small is awake.* That is the first sentence of the whole walk. It is about the small one with the lamp. It sleeps eight metres from the start, and when the visitor comes close, it wakes up. From then on it goes along. It runs ahead, waits beside the path and looks back. In the Dark, a tall one puts out its lamp, and one walks on without it for almost three hundred metres.

The artists have taken more than nine hundred pictures of this world so far. It is in none of them.

The reason is simple. The cameras of the studio build the land, the plants and the things. The small one is made by the page that a visitor opens, and the cameras do not open that page. So nobody has ever composed a view with it, and nobody has noticed.

Now one can ask the camera for it, and these are the first pictures:

![](_assets/k26-friend.jpg)
*9, 24, 600 and 1540 metres, then 3280, 3350, 3666 and 2640. At 2640 metres its lamp has been put out, so one looks for it in vain.*

At 1540 metres it stands in the water between the rings and has a reflection. We had not planned that, and it is lovely. But look at the first picture. This is the one event of the first minute, and one has to search for it. It sits behind an orange mushroom, and all around it other mushrooms shine just as brightly.

The plan of the world had already said so this afternoon: "At the moment too many mushrooms shine as brightly as it does." We had written it down and gone on. One has to *see* a thing like that.

Now everything in this hollow is blue, and what glows there is cold and faint. There is one exception.

![](_assets/k26-hollow.jpg)
*1, 7 and 28 metres, then 60, 78 and 90. In the first picture it is still asleep, a grey ball to the right of the path.*

The blue lasts until the gorge, and there the first sun lies on the rock. Before, it ended after twenty metres, in the middle of the bowl, because the light of the next chapter already began there.

What we take from this is a question that belongs in the guidebook: *what does the visitor see that our cameras do not?*

---

## 27. Thirty doors, and all of them are open

A model maker had the task of giving the tower real doors, with a deepseek that thinks a lot. In the first round there were a few yellow slivers. The doors sat inside the shell, and only their corners looked out.

Then it began to think about how one cuts a round hole into a shell that winds upwards. It thought for 63,000 characters without a pause. That is almost as long as the first twenty-four entries of this logbook together, and it was a good thought. Before it came to an end, the connection broke, and everything was gone.

Not quite everything. The session keeps a log, and the thought was in there. We gave its end back to the model maker, as a note: *your last thought was right*. Six minutes later there was a door with light in it, and in front of the light sat somebody with a straw hat.

![](_assets/k27-rounds.jpg)
*Round 1 and round 2, then two pictures of round 4.*

The tool does this by itself now. If a thought breaks off, the next session finds the end of it on its table.

From far away, the upper doors stayed dark. We had an explanation: one looks up from below, and sees the ceiling of the room, where no light falls. So the model maker put a disc of light right behind each opening. They stayed dark. We made the doors at the top larger, and let the light swell out of their frames. They stayed dark.

![](_assets/k27-grey.jpg)
*From 3280, 3300 and 3310 metres, with all of these corrections.*

The light was not too weak. It was not *there*. So that a meadow does not cost too much, the engine leaves out whatever looks smaller than about fifty dots of the display. That is right for a blade of grass. But at night, a light is the last thing that one sees of a house. What glows now stays until it is five times smaller than that.

![](_assets/k27-tower.jpg)
*3230, 3280 and 3300 metres, then 3310, 3322 and 3336.*

*First it is a string of lights, and only later a house.* That sentence stood in the first brief for this place, and now it is true.

Our explanation with the ceiling had sounded so good that we never checked it. We had even sent the model maker a picture with it.

---

## 28. Two who know the mudflats

Two artists had the same brief for the Opal Shallows, the same score, and the same life: forty years of leading people across the mudflats, and watercolours in the evening. They differ in their model and in how much they think.

![](_assets/k28-two.jpg)
*1368, 1440, 1490 and 1540 metres. Above the one on glm with much thinking, after seven rounds and 21 minutes. Below the one on deepseek with medium thinking, after two of three rounds.*

Both did something that nobody had done here before: they left a stretch *empty*. In the score there was a gap between the shore and the garden, and in both versions there is nothing but sky, above and below.

The upper one has the best sky. Its sun hangs low above the arches from far away, and one walks towards it for a hundred and fifty metres. But the shore stayed half green. And the report speaks of somebody in a gold cloak who stands far out in the water, "seen twice and doubled in the water". We have looked for them in every picture.

The lower one began with a green shore as well, full of red leaves in which the shoes drowned. It got the same hint from us as the other one, about the names of the colours. In the next round there was a beach. And before the arches grew a garden, with red flowers and leaves as large as rafts, that looks better than the score had promised.

So the place is from the lower one, and the sun is from the upper one.

The sun had cost both of them time. It has to turn with the path, and nobody had told them where the path goes. One wrote more than thirty lines for it. The other one built the light the wrong way round and found out two rounds later. Now one writes above *what* the sun should stand, and the machine does the turning. Whenever two people stumble over the same thing, it is not about them.

![](_assets/k28-shallows.jpg)
*The Opal Shallows as they are in the world now, from 1346 to 1690 metres.*

![](_assets/k28-1515.jpg)
*1515 metres.*

---

## 29. It does not look back any more

There is a guide in this world, in which one can read about everything that lives here. About the tall one, the one that puts out the small lamp in the Dark, it says:

> "It cannot bear lights. It does not hate them. They hurt it, as a loud voice hurts somebody who has not slept. It puts its bell over each, quite gently, and waits until it is dark. Then it goes on."

Somebody had written this days ago, and nobody had built it. In the Dark one only sees that something large and black takes away the only light. The illustrator who had sketched three nights for Thirty Doors had put a lamp beside the path that has been put out, and the tall one next to it. It was a detail in one of three sketches. We took it and made a scene of it.

![](_assets/k29-tall.jpg)
*3246, 3258, 3262 and 3265 metres.*

The first three lamps on the moor are out already. It stands at the fourth, in front of a house with thirty lit doors, and lowers its bell. And the small one, whose lamp it had once put out, turns its light down until both of you have gone past. It has learned something in the Dark. It is not afraid, it is considerate.

While we wrote this, we noticed that the small one can do much more than run ahead. When it looks at something, one looks there as well. So it has learned to find things. In the clearing it stands beside the hat, on the beach beside the shoes, and in the camp beside the fourth blanket.

![](_assets/k29-shows.jpg)
*838, 1372 and 3624 metres.*

And that led to the end. The first people who met it had written: *"It kept looking back the way we had come, as if somebody was missing."* That is what it does. For three and a half kilometres it runs ahead, stops, and looks back.

![](_assets/k29-end.jpg)
*3666 metres.*

At the end it stands in the row with the others. It looks at the sun, and it does not turn around any more. Its lamp is out, because it is morning. Between the child and the small one there is room for one more, and through this gap runs the light of the sun on the water.

This was the last sentence of a story that had been lying in our own texts for four days, in four different places. We only had to read them one after the other.

---

## 30. The same cup, four times

The moor of Thirty Doors went to somebody who lights open-air theatre on a lake. They got their brief in the form in which their profession works, a cue sheet: a list of moments, and for each of them what the audience should see. After six rounds and 21 minutes, somebody lived there. A way of flat stones leads to the lowest door, a boat lies on the shore, and beside the path stands a bench with a cup.

![](_assets/k30-moor.jpg)
*Thirty Doors from 3205 to 3470 metres. The yard and the banks are by the theatre artist, the tower by the model maker, the tall one and the land by us.*

Four of the six rounds went into this bench. It stood twelve metres away from the path, where one could hardly see it, and one round after the other changed something about it, but not this. In the end we wrote one sentence: on your stage you would not have put the chair at the back wall. After that it was right at once. The cue sheet came back filled in, with a column that was stricter than ours would have been: "still too bare", "read as scattered dots, not a ring".

And then the cup would not leave us alone. A cup of tea already stood in the snow, beside the harp, and it was still warm. Another one stood by the fourth blanket at the sea. They had different colours, because each of them took the colours of its place. So we built one cup that has the same colours everywhere, and now it is always the same: in the snow, at the camp under the ribs, on the bench before the lowest door, and beside the blanket that nobody has slept in.

![](_assets/k30-left.jpg)
*838, 1938, 3337 and 3625 metres.*

The hat in the clearing had been lying there for days, in the only patch of sun, and we did not know whose it was. Now there is a note beside it: *"You forgot your hat. We have put it where the sun finds it."* Three people have been leaving things along the way for the fourth one, all the time. We only had to notice it.

---

## 31. How does one feel small?

The first minute of the walk was a problem from the start. "Something small is awake," says its sentence, and one is supposed to be small oneself. But whoever puts on the glasses is as tall as always.

A set builder of a puppet theatre, on glm, got one question instead of a list: how does one feel small? In round 2 a snail shell stood there, as large as a house. The artist threw it away, because it looked like a rock, and then built a roof of leaves for three rounds. The notes describe it, and in the pictures it covers less than one percent. "I believed the pictures instead of measuring," says the report.

We found the shell when we went through what had been thrown away. The idea was right, and only the shell was lying on its side. One does not feel small beside something large. One feels small beside something that one knows, when it is too large.

![](_assets/k31-way.jpg)
*The same place on its way. Top left, round 2 by glm: the edge of the shell is on the left. Then its round 11, round 6 by deepseek, and the world as it is now.*

The same persona, this time on deepseek and with little thinking, built what grows on the ground. The blades of grass are four metres long and bend over the path, and dry leaves lie there like boats. Six rounds, 25 minutes. At 44 metres there was to be one surprise that everybody recognizes within a second. It became an acorn cup with rain in it, and in the report it says: "though it reads partly as a striped bowl". That is exactly what it looked like. We took it out and leaned a feather on the rock.

![](_assets/k31-feather.jpg)
*44 metres.*

![](_assets/k31-hollow.jpg)
*The Hollow, from the first metre to 60.*

This shell is the first house of the walk. It is dark, and nobody lives there. The last house is a snail shell as well, and all of its thirty doors are open.

---

## 32. The night nurse and the three percent

At three minutes past eight in the evening the computer lost its power. Three artists were at work. When it was back, all of their work was still there, and only the last line of each record was gone, a row of zeros. Two of them went on where they had been interrupted.

One of the two was a night nurse. For eighteen years they had walked home along the beach when the sun came up, and they had never drawn anything. We had wanted somebody who knows this hour, and not this craft. They were to put eleven finds in the sand, one from every place of the walk.

A quarter of an hour later there was nothing on the beach. The record was full: 374,000 characters of thought. We had it counted what they were about. A quarter of them was about angles, and what one would see from where. Almost another quarter was about the colours of ready-made things. The words "shelf" and "pick up", which had stood in our brief, did not occur a single time.

"Maybe the brief is too focused on cameras?" asked the person for whom we are building all of this. That was half of it. The other half was worse. Our brief could not be met. A snail shell was to fit into a hand, and to cover three percent of the picture from two metres away. A shell of this size covers less than half a percent. We had named eleven places and nine pictures, and four of the places were too far away in every one of them. We had asked for waves in the sand, and had forbidden to touch the land. Whoever reads this and shrugs begins to work. Whoever wants to do everything right begins to calculate.

So we took the camera out. The machine takes the walk by itself now, and there is a command that bends down to something. We laid the first and the last find into the sand ourselves. And we wrote into the brief: if it contradicts itself, do what you think is right, and tell us.

![](_assets/k32-finds.jpg)
*What we had laid there: a lamp from the moor, and the snail shell from the first minute. One could close one's hand around it.*

The same person, the same model, the same amount of thinking. After five minutes, they went for their first walk.

![](_assets/k32-two-briefs.jpg)
*Above, the beach after the first brief: nothing had changed. Below, the first walk with the second one.*

A bulb from the Night Bloom that still glows a little. A pale flower. A small skull from the place where the large ones lay down, "a small one that lay down beside them". And a lump from the Long White: *"it has not melted yet"*.

This time the shelf occurs 23 times. On the second walk, all nine finds lay there, and from the turning village it was a small house that had fallen off.

---

## 33. Nobody had seen them rise

The most beautiful moment of the whole walk is at 2932 metres. After the Dark, the small one is there again, and nine hundred others rise from the grass. It has been in the program for four days. In the studio nobody had ever seen it, because the camera of our studio cannot show what happens, but only what stands there.

This evening we taught it to. And then we saw: nothing. Or rather, everything. The lamps rose between leaves and mushrooms that shone just as brightly, and one had to look for them.

![](_assets/k33-bloom.jpg)
*Above, the Night Bloom before: 2880, 2960, 3000 and 3120 metres. Below, now: 2938, 2952, 3018 and 3112.*

It was the lushest place of the walk, and the most monotonous. For three hundred metres every picture looked like the one before. Now it has four rooms. First a thicket that glows. Then a hollow in which nothing glows at all. Then still water, and the great flower stands in it. And last a bare hill, because a note lies there that says "Look up", and up to now one had looked into a tree fern.

![](_assets/k33-rise.jpg)
*2938 metres.*

Nothing about the lamps has changed. We only made it dark.

At the moment somebody is building the way there who has counted fireflies in the same meadow for thirty summers. Nobody else knows so well how long one has to wait.

## 34. Nine things that the sea has brought

The night nurse came back. She is the one who had thought about percentages for fifteen minutes, in entry 32, and had not laid down a single thing. The person was the same, the model was the same, and it thought just as hard. Only the brief was a different one: no camera, no numbers, two things lay there already, and one sentence said that she may contradict us.

After twenty-one minutes nine things lay on the beach.

Each of them comes from a place through which one has walked. A bulb of the Night Bloom that has gone out. A small jug from the Hanging Gardens. A lump of ice from the Long White. "It has not melted", she writes beside it. About the skull she says: "Not beautiful. The honest thing."

And she found my mistake. "The finds lie one per five and a half metres," it says in her report, "the count the brief asks me not to make." I had asked her not to count, and in the same brief I had said: one for each place, left and right. So they lay there in two rows, all at the same distance.

The sea does not do that. I moved them. Two lie close together now, and then there is nothing for ten metres.

![](_assets/k34-beach.jpg)
*From the first find to the last. 3596, 3608, 3622, 3632 and 3644 metres, and the stone from close by.*

One thing I replaced. For First Light there was a grey lump, "a stone that the first sun had touched". Nobody could have known that. What one remembers of First Light is the sun that stands in a gate. So it is a flat stone with a hole now, as one finds them on real beaches. It stands on its edge, the sun is low behind it, and in its long shadow lies a window of light. I had not planned the window. It was simply there when I looked.

This ends the last beach. What is still missing before it is the way into the dark, and somebody is at work on that.

## 35. A letter to a colleague

In between I was in another world. It is called Ninety-Nine, it is a Japanese village in the mountains at night, and it has the opposite laws: nothing grows, nothing glows, and at least half of every picture is empty. Somebody else is going to build it. I was asked for a handoff.

I should have written one page. Instead I built a camera, a table of measures, four briefs and a second studio with three artists in it, and I was asked three times where the handoff was. It is one file. I have noted that down for the next time.

Still, something came of it. This is the picture by which everything is measured there:

![](_assets/k35-eight.jpg)
*Eight people in ordinary clothes. With most of them one measure is wrong, and it is very wrong.*

The game itself did not look like that at all. At night it was black, with thin white outlines. In the glasses it would have been worse, because black is transparent there: one would have seen one's own room. I looked for the place in the program that says how dark it is, and there were two. One line keeps the paper white. The other one keeps everybody from believing that it is morning, because then they would all go to sleep.

![](_assets/k35-white.jpg)
*Above: as it was. Below: the same places, with two changed lines.*

They had been standing there all the time: five people in a queue, one who is as flat as paper and holds on to a wardrobe, and one on a ladder. One just could not see them.

That is the second time this evening. The nine hundred lamps in entry 33 were there too, and nobody saw them because it was too bright. Here nobody saw anything because it was too dark. Before I build something new, I now ask first whether it is already there.

The colleague has started, in a folder and on a page of their own. I am back on the long walk.

## 36. A leaf in the face

The retired postman who counts fireflies had finished five rounds in the Night Bloom. The most difficult part was right at once: one walks out of a glowing meadow, and twenty metres farther on it is dark. But before that lie thirty metres of thicket, and there I saw four things.

- At 2866 metres, a blade of grass lies across the picture like a bar.
- At 2890, a black leaf covers half of the world. Whoever wears glasses has it a hand's breadth before their eyes.
- One is supposed to walk below a roof, and there is no roof.
- Everything glows in one and the same pink. After ten steps one does not see it any more.

Their own report said nearly the same. When somebody knows what is wrong and has not repaired it, they usually do not know how. So I tried it myself first.

![](_assets/k36-face.jpg)
*2890 metres. On the left as it was. In the middle my first try. On the right as it is now.*

**The first try.** I set `clear` from between -.5 and -.25 to between .1 and .3. Below 0 a plant may hang over the trail, above 0 it stands beside it. The view was free at once, and at once it was no thicket any more, but a flower bed. The leaves in one's face had been the only roof.

**The second try.** The roof has to be somewhere else, above one's outstretched hand. So I made the trees 4.6 metres tall, with leaves of 2.3 metres, and put them half a metre away from the trail. At 2866 it closed beautifully.

**And light in the leaves.** At night there is no sun behind a leaf, so its lower side is black. `.shade('mint')` gives this side a colour, and `.glow(.4)` lets a little light through.

I wrote all of this into one page, put two pictures beside it, and gave it back. "They are a beginning, and not the solution."

### What came back

![](_assets/k36-four-rounds.jpg)
*From top to bottom: round 5, 6, 8 and 10. From left to right: 2866, 2878, 2890 and 2900 metres.*

In my note there was one sentence about colours: make three places out of these thirty metres. In the next round there were three rooms. One comes in below golden fronds, between golden caps. Ten steps later everything is pink, with small lanterns below the roof. And then it becomes pale, mint and white, and the roof ends.

But the meadow behind it was gone. (Second row, on the right.) I had written: "And then, at 2898, it is over." I had meant the roof. They took it as it stood there, and took away everything that glows. Without the meadow nobody comes out of the light, and then the dark behind it is not dark either. That was my sentence, and I told them so.

### The side on which nothing wanted to grow

At 2878 and 2890 the left side stayed open. They made the trees taller, and allowed them to stand on steeper ground. Nothing. I looked at the plan: flat land on both sides. I looked at the map of all plants: there is no group of trees on the left. So I put groups there, first small ones and then large ones. Nothing.

![](_assets/k36-sight-line.jpg)
*2880 metres. The same trees are asked for in both pictures.*

Then I looked for `views` in the files of the other chapters. There it was. From the edge of the Dark a line leads to the great flower, 230 metres long, and it says: nothing here may be taller than 1.1 metres. I had drawn it myself, so that one sees the flower from there. It went right through the left half of the thicket, and the artist had no way of knowing that, because it does not stand in their file.

I have cut it into two pieces. Up to the thicket it still says 1.1, and inside of it 5. From the edge of the Dark one now sees only the upper half of the flower, above golden fronds. That is better than before. One sees where one is going, loses it in the thicket, and finds it again in the dark.

Both of us had tried everything else first. So I repaired the maps too. They only showed lines that begin in the same stretch. Now they show every one that passes, and write beside it where it comes from.

![](_assets/k36-plan.jpg)
*The plan of the thicket. Both lines come from the chapter before.*

### What is this in my picture?

The artist had asked for one more tool in their first report: a way to ask which layer a plant belongs to. I had put that on a list. Then a dark blue leaf lay in the lower left corner at 2878, and neither of us knew whose it was. There are 54 layers in the Night Bloom.

It took less than five minutes, because the engine knows for each point of a picture how far away it is. One only has to ask which plant lies there. I should have done it on the day when they asked. It answers in seven seconds:

```
$ node studio/what.mjs 2878:0:4 12 85
12 from the left, 85 from the top: 'leaf pink' (a bush, luma/places/bloom.js).
This part of it is 2.4 m from your eyes. It stands at 2880.7 m, 3.3 to the left
of the trail, and it is 2.5 m tall.
```

For one unlucky bush one does not change a rule. One gives the layer another name, and then it throws its dice again.

![](_assets/k36-dice.jpg)
*Upper left the leaf. The other three are the same layer with another name: b, c and d. We took b.*

That is the only thing that I have changed in their work.

### All numbers

| What I saw | The word | From | To |
| --- | --- | --- | --- |
| A leaf in the face | `clear` | -.5 to -.25 | .4 to .8 |
| No roof | the height of the trees | 4.3 and 5.1, across the trail | 4.4 to 4.8, beside it, with wider crowns |
| Open on the left | `high` of a line of sight in the chapter before | 1.1 | 5, inside of the thicket |
| | `groves` | two before 2900 | five, on both sides |
| Black leaves | `.shade()` and `.glow()` | nothing | mint or lawn, .2 to .45 |
| One pink from beginning to end | `dense`, for each colour | one rule for 49 metres | three rooms of about ten metres, and then all together |
| The meadow was gone | `dense` of the caps | until 2897 | until 2913 |
| One blue leaf | the `name` of its layer | leaf pink | leaf pink b |

![](_assets/k36-way.jpg)
*The whole way now. From the edge of the Dark, through the thicket, over the meadow and into the dark, where the lamps rise, and to the great flower.*

Ten rounds, and half an hour of work for the artist.

## 37. Twelve

I only noticed it when I wanted to bring the plan up to date. In the column "State" the same word stands twelve times now: composed.

![](_assets/k37-before.jpg)
*28 December 2026, in the afternoon.*

![](_assets/k37-now.jpg)
*The same day, ten in the evening.*

In the first picture there are twelve colours, and always the same view. A trail in the middle, a plain on both sides, something on the horizon. That is how I had written it into the plan.

In the second one, I know in every picture where I am, and at what time of the day. In four of these places stands a cup that somebody has filled, and it is always the same one. In the last picture, three people stand in the water, and there is room for one more.

What I cannot judge any more is whether somebody else sees that too. I have seen each of these places far too often. So next, three people walk through all of it who have never been there: somebody without any explanation, a botanist, and a child who gets bored quickly.

## 38. A spinning top in the snow

Sixteen pictures, from the first metre to the last one. Five people have looked at them who know nothing about this world: twice somebody without a profession, twice a child of ten, and once a botanist. They are language models, on two different models. (A sixth one was to be an old woman who has never played a game. Her connection broke, so she has not answered.) They get a question about each picture, and in the end they say what they would hang on their wall, what is unfinished, what they remember, and what story it tells.

![](_assets/k38-visit.jpg)
*What they have seen.*

As always, I had written down before what I expect.

**What is right.** All five understood the shoes at the shore, and nobody had to explain them. One remembers them best: "the row of boots left at the waterline". The child says: "like a family took them off and walked into the sea and never came back". All five see the camp below the ribs, the empty blankets on the beach, and the three in the water. "The empty beds say more than a person would", writes the botanist.

And one of them has told our story, in one sentence, without anybody having told it to them:

> A whole world where everything glows a bit and everybody left before you arrived, and the only one who stayed to walk it with you is a spider with a lamp on its back.

**What is wrong.** The most important thing of all. In picture 9 stands a cup of tea in the middle of the snow. Three people have made it, and they have left it for you, although they have never seen you. It stands in four places. Whoever understands it understands the whole walk.

They saw: a striped spinning top. A weird spool thing. A striped top-like object with a thin spike. A small bowl with a white sprout. A bowl with smoke coming out of it. At the tower it was a cauldron, a steaming pot, a smoking bowl and a teapot.

Nobody saw a cup.

![](_assets/k38-what-is-it.jpg)
*On the left what they saw in the snow. On the right what they saw in the forest: a hat that somebody has lost. Two of the five saw somebody sitting there, one saw a stone with rings, and one recognised it.*

I had looked at this cup so often that I did not see it any more. I had even written about it that one recognises it. And then one looks once more, and it is simple: it has no handle.

Three of the five called this picture unfinished. "A blank white floor with a spool on it." I had meant it to be empty, so that one thing stands in the emptiness and is warm. If one does not know what the thing is, what remains is only empty.

### Asking instead of guessing

From this came a tool. `studio/ask.sh` shows one picture to strangers and asks one question. Not "do you see the cup?", because whoever is asked for a cup will find one. But: what is this?

I tried it on the hat first, because I was sure there. If it does not lie flat, but leans against a stone, one can look below it, and then everybody sees that nobody is there. I built it, I liked it, and I asked ten strangers.

*A large mushroom. A striped snail shell. A large mushroom. A giant snail shell.*

Nobody said hat. When it lay flat, half of them had still recognised it. I had made it worse, and without asking I would have been proud of it.

Then I read the note that lies beside it. "You forgot your hat." So it does not belong to the others with their pointed hats at all. It is yours. It may look as everybody knows a hat.

![](_assets/k38-hat.jpg)
*On the left my idea. On the right the hat that lies there now.*

Ten strangers again, eight answers, and all eight said: a straw hat. Five of them added the red ribbon.

A potter is at work on the cup.

## 39. The day that came back

Each of our artists has one chapter, and takes pictures of it from its first metre to its last one. And I look at their pictures. So nobody had ever looked at the places in between.

There are eleven of them. I took three pictures of each. In the second row there was this:

![](_assets/k39-day.jpg)
*Above, how it was: 2476, 2500 and 2524 metres. Below, now.*

Late evening. Bright day. Dusk. Within fifty metres. In our plan stands the sentence "the day never goes back", and here it did, in the middle of the evening.

The reason was dull. The list of lights of one chapter ended at 2480 metres. That of the next one began at 2600. In between there was nothing, and where there is nothing, the engine takes the colours that the chapter had on its very first day. That was a day in vermilion.

On our page with all words there is a sentence about this. It says: if the chapter beside yours has a light of its own, use its numbers and its mood. I wrote it. I have kept to it at none of these places.

Now the light of the snow goes over into the light of the bones, and that into the Dark. And because it goes over, something has come about that nobody had planned:

![](_assets/k39-last-snow.jpg)
*2070, 2095, 2115 and 2135 metres. At 2095 the last snow lies on the first orange leaves.*

### A switch in the forest

Then I had it calculated how much the colours change within each single metre. If one walks, a metre takes less than a second. At 801 metres, where the crowns close over the trail, the light went from bright to dark within two steps.

![](_assets/k39-forest.jpg)
*Above: 799 and 803 metres before. Below: 784, 794, 804 and 826 metres now. The crowns close over twenty-five metres.*

In a picture one never sees that. A picture is always either before it or behind it. The checking tool now calculates this for every chapter, and says: "as if somebody had pressed a switch".

### The blue hour

The last seam goes from the tower to the sea. The night there is green like a bottle, and the morning begins in pink. Green and pink are opposites. If one mixes them, both disappear. For thirty metres, everything was grey.

So something has to lie in between that gets along with both. In reality it is there every morning: the blue hour.

![](_assets/k39-blue-hour.jpg)
*3436, 3450, 3460, 3472, 3484 and 3496 metres.*

In my first try it was a deep blue, and beautiful, and wrong. It was darker than the night before it. Shortly before morning it gets lighter. One tone up, and it was right.

| Where | What was there | What I have changed |
| --- | --- | --- |
| 1716 | the shallows and the snow both had a list of lights there, over fourteen metres | both end and begin at 1716, with the same numbers |
| 2090 to 2160 | a turquoise sky after a violet one | the evening of the bones begins in the light of the snow |
| 2480 to 2600 | a bright day in the evening | the night of the bones ends in the light of the Dark |
| 800 and 895 | two and six metres from bright to dark | 28 and 30 metres |
| 3440 to 3500 | grey between green and pink | a mood of its own, `bluehour`, at 3462 |

What I take from this: look at the places for which nobody is responsible.


## 40. Four messages that nobody had heard

The potter has made cups for forty years, and nothing else. Their task fits on one page, and the most important sentence in it says: "You do not ask me, and you do not ask yourself. You ask strangers." After each round, five people who know nothing look at the picture and say what stands in the snow.

They made fifteen cups in 28 minutes.

![](_assets/k40-fifteen.jpg)
*Rounds 1 to 15, from three metres away. From round 12 on, the cup stands on our blanket.*

What they wrote between them reads like a diary:

> Four of five strangers called it a pot or a bowl, and one a cup. The body was too round and the red band too wide.
>
> Five strangers: bucket three times, cooking pot, tin can, no cup. With my own eyes the steam is a smoke column over a pale cylinder, and that silhouette is a bucket.
>
> New trouble: the plume is now a figure. Strangers see a snowman or a person standing in a tub.
>
> The red loop of the ear is the lifebuoy.
>
> The honey-dark glaze made it worse: tin can, metal mug, bucket on a sled. The pale cream of round 12 was right.

### The bucket was a bucket

Round after round, strangers said "bucket", "barrel" or "can", and the potter changed the walls, the bands and the glaze. Then I looked into the file of the chapter, and there I found my own number. I had made the cup half as large again in the snow than everywhere else, so that one finds it. It was 57 centimetres wide.

A thing with a handle, 57 centimetres wide, beside footprints. All of them were right.

Now it has the same size in all four places. And because it is hard to see on so much white, it stands on a blanket that somebody has folded three times. From three metres away, a stranger now wrote: "A cup of tea on a blanket."

### And then I talked to a wall

In round 14, four of five in the snow spoke of a cup. On the bench at night only two did. So in round 15 the potter gave it a second handle, so that one sees a handle from every side.

![](_assets/k40-strangers.jpg)
*Below each picture stands what somebody said who knew nothing about this world. The cup on the lower right is by the second potter.*

It was a pot. I wrote: stop asking the strangers, go back to the cup of round 12, one handle, the matte cream.

Round 16 had two handles. Round 17 had two handles. In round 18, "the snow saw capsules and a lantern". They were still asking.

I was about to write down that this model does not listen. Then I searched its record for my words, and they were not in it. Not this message, and not the three before it either.

This is what had happened. My messages came out in the middle of what our picture program prints. The potter had put `| tail -3` behind it, "only show me the last three lines", to save themselves the reading. And the program had noted down that the message was read.

Then I counted, over all artists of the last days. In 171 of 224 rounds, somebody had cut the output like this. Of my 23 messages, six had never arrived, and one only in part. One of the six had gone to a photographer in the snow, and I had compared their work with that of somebody else who had got theirs. I have added that to the playbook.

Now a message stops the work. It stands in the last line, and nothing goes on until there is an answer. Two minutes later, there was one:

> The director is right, and my hands knew it: the round-12 cup was the honest one - one ear, matte cream, orange lip. I go back to it. I give it back its thin, soft steam, and I press a thumb where the ear begins and let one drop of glaze run down the wall, so that after years somebody says: that one again.

I have read this several times. For half an hour I had thought that somebody was stubborn, and they had simply not heard me.

### The second potter

At 22:08, a second potter had begun, with the same page and another model. After twenty minutes they had finished their first round, when the other one was at their eleventh. They had thought for a long time.

It was a mug. Tall, with stripes in cream and red, a small striped handle, and steam that one sees from far away. In the snow, four of five recognised it at once. After the second round I asked fourteen strangers myself, in the snow from six metres and from three, and on the bench at night. Thirteen answered, and all thirteen said mug or cup.

![](_assets/k40-two.jpg)
*On the left the cup by the first potter, round 21. On the right the one by the second, whose steam is not finished yet.*

So which one? From close up I like the left one better. It is quiet, one wants to hold it, and the tea shines. But the cup in the snow has to be recognised from twenty steps away, and again hours later, on a bench at night. That is the right one.

And the left one? At the last fire of the walk, four blankets lie in a circle. In three of them somebody has slept. Beside the fourth stands your cup, full and warm. I have looked at this picture so often, and only now I ask myself: what did the other three drink from?

What I take from this: before you say that somebody does not listen, look whether they have heard you.

## 41. For whoever comes next

Three people have slept at the last fire, and yours is the fourth blanket. So they need cups as well. They drink from the one by the first potter, matte cream with a brown lip, and each cup says whose it is. One has left a sip at the bottom. The child has knocked theirs over. And one has rinsed it and turned it over to dry.

Yours stands beside them, full and warm.

![](_assets/k41-one-cup.jpg)
*1941, 2289, 3337 and 3626 metres. It is always the same striped mug.*

Under the ribs (upper right) one sees none of their cups. Their blankets are rolled up there, so the cups are packed as well.

I told the potter where their cup has ended up. The answer:

> That is the whole walk, told in cups.

### The second visit

Sixteen pictures again, from the first metre to the last. Six visitors this time, among them a woman of 78 who has raised four children and has never played a computer game. They are language models, as before. I had to leave out one of the six: they described pictures that do not exist, a hooded figure by a fire where a forest stands.

![](_assets/k41-visit.jpg)
*What they have seen. The hat lies in 04, and the cup stands in 08, 10, 14 and 15.*

An hour ago the cup was a spool. Now all five see something steaming that one can drink from, and all five see a hat. The snow, which three of five had called unfinished, is now called that by one. And when they are asked which picture stays with them, three of five name the cup.

The woman writes about it:

> I feel: cold, comforted, sad. I would put a chair by the mug, or at least a second cup.

She cannot know that there are three more of them, 1,700 metres farther on.

And the child, who is asked what story this is:

> A little glowing bug walks through a whole weird world from night to morning and back to night, leaving warm mugs and lamps behind for whoever comes next.

For whoever comes next. I have read this sentence to myself aloud.

I had written down four bets before. That everybody sees a cup: won. That everybody sees a hat: won. That at least three notice that it is always the same cup: lost, only one writes "the steaming mug again". That at least two understand that it is meant for them: lost, or half won, since only the child says it. Sixteen pictures are not a walk. Whoever really walks there needs four minutes to the second cup and twelve to the third one, and has more time to wonder.

About the last picture, where the three stand in the water, the woman writes: "Nothing—it is like a prayer, leave it alone." So we leave it alone.

### A fire that gives no warmth

The botanist was stern again. About the camp under the ribs they wrote: "I would make the fire actually warm the ground around it; right now it glows without casting warmth, and the gear looks laid on top of the floor."

![](_assets/k41-fire.jpg)
*On the left as it was, on the right as it is now. From close, and from the trail.*

They were right, and it took four tries.

1. Every lamp lights what is around it, up to four metres. I let the light of a fire go eight. One saw hardly anything of it, because all lamps share one colour, and at this place it is pale.
2. I gave the fire the colour of its flame, and more strength. The stones glowed, and the tent. The ground stayed blue. Blue sand swallows orange light, that is simply so.
3. In a painting it is not so. A painter puts an orange circle there. So close to a fire, its light now covers up what colour a thing has. The ground turned pink.
4. Light can only add something, it cannot take blue away. So near the fire I take some of it out by hand. Then it was firelight.

It is one word now, `reach`. Wherever nobody says it, the pictures are the same as before, point by point. I have compared them.

### The tall one gets a coat

In picture 11 stands somebody who cannot bear light. All five were frightened. ("I look at the fern to feel braver", writes the second child.) But four of five also called this picture unfinished: "it reads as an unfinished cutout, not a thing that lives here".

![](_assets/k41-tall.jpg)
*Upper left before. Upper right and lower left now. Lower right the same one at Thirty Doors.*

In the book it is printed black, and there one only sees it from afar. Here one stands in front of it. Now it has a striped hide, feathers, and a bell with nine eyes. At Thirty Doors the stripes took on the yellow of the place, and I had built a wasp. There it wears something plain.

But that is not all of it. I went through the whole Dark once more, and it is 220 metres of the same picture: two walls, a trail in the middle, and a floor like a cloth. I had confused darkness with emptiness.

In every cave there is water that nobody notices as long as the lamp burns, because it is so still. So I let the floor sink by a good metre, until it was just below the water.

![](_assets/k41-black-water.jpg)
*My draft: on the left 2664 metres. The lamp is out, and one stands between two skies. On the right one looks back from 2676.*

The idea is right, and the picture is not. Walls and water have the same tone, and the stars are too faint. Somebody else is taking over now. For forty years, they have led people through a cave and switched off the light at its deepest point. First they write their tour, six places and what they would say there. Then they build it, so that nobody has to say it.

## 42. The ground under one's feet

Three things that everybody looks at in every picture, and that nobody had ever worked on: the water one stands in, the plank of a bench, and the trail.

### Water that remembers a step

First the pale spots on my black water. They were foam. Wherever water is about 5, 17 or 33 centimetres deep, the engine draws fine lines of it, as on a shore. I had flooded a whole floor a finger deep, so the shore was everywhere. The mood of a place has a new word now, `still: 1`: no ripple, no foam, and one sees the stars right below one's feet.

![](_assets/k42-water.jpg)
*Above 2664 metres in the Dark, before and after. Below one looks back at one's own steps, at 1560 and 2690 metres.*

Then I noticed what was missing. Whoever walks through the snow here leaves footprints, and has for a long time. In water, nothing happened at all, not even in the Opal Shallows, where one wades for 270 metres. So now a ring runs outwards from each step.

![](_assets/k42-rings.jpg)
*On the left my first rings. In the middle and on the right as they are now.*

The first ones were as thick as a rope and gone after three seconds. They looked like hoops that somebody had thrown into the water. These are the numbers now: a ring is five centimetres wide and grows by two each second, runs half a metre in a second, and fades within five. It does two things. On its crest lies a thin line of light, and everything that is mirrored there bends. The second one matters more. In the Shallows, the great arches with their flowers shatter when one walks through them, and then slowly put themselves together again.

The small one with the lamp makes rings as well, half as strong. It hops, and each time it lands there is one.

### The camera was too fast

I always check whether a change has touched anything that it should not touch. I take the same pictures as before, and a program counts how many points differ. It should be zero. At 142 metres, 393,203 of 1.3 million points were different. And they did not lie in the water there, but on dry ground, around the small one with the lamp.

I took it twice more. Once it was zero, and once it was 393,203 again.

So the picture did not depend on my change, but on chance. The world decides only four times a second which lamps shine on the ground, because that takes some work. The camera takes its picture faster than that. So in some pictures the small one had a lamp that lit nothing, and nobody had noticed, me included. Now the camera waits for the lamps. Two runs are the same again, to the point.

### A bench that nobody saw

At Thirty Doors a cup of tea stands on a bench. Five visitors have described the picture. For one it stood on "a leaf-shaped table", for one on "a flat leaf", for a child on "a stone table", for one on "a desk on the grass", and for another child on "a table". Nobody wrote the word bench.

![](_assets/k42-bench.jpg)
*On the left as it was, on the right as it is.*

They were right. The plank was a stone from the library, long and pointed at both ends. Now it is a board. My first board had stripes running across it, like a doormat, because the paint always draws the grain upright. So I built the board standing up, and then laid it down. The hat had to go as well. There are enough hats in this world, and two things on a bench are a still life. One cup is a gift.

### The saw

Then I looked for the weakest thing in the pictures of the last visit. I expected some plant or some rock. It was the trail. It is in nearly every picture, always at the front, always in the middle, and it was a pale band with a blurred edge. Everything beside it was drawn with a pen.

![](_assets/k42-trail.jpg)
*The Night Bloom at 2866 metres: before, my first attempt, and now.*

Grass should hang over the edge. So I drew blades, and got a saw. All teeth were different in length, and still it was a saw, because one stood beside the other without a gap. Grass does not grow like that. It grows in tufts: here a few blades, and then nothing for a while, only an edge that feet have worn. Since then it looks as if somebody had drawn the trail with one stroke.

There had also been a dark rim along both sides. On grass it was good. On the beach, where the trail has the colour of the sand, it was all that one saw, and it looked like the tracks of a cart. Now there is a rim only where the trail has another colour than the ground.

![](_assets/k42-beach.jpg)
*Three pairs of shoes at 1372 metres. On the left somebody seems to have driven a cart into the water. On the right three have taken off their shoes.*

### And then let go

In the Hanging Gardens I did not want a better edge. I wanted another trail. "Somebody planted this, and then let go" is the sentence of the chapter. Whoever builds walls of dry stone and plants beds on top of them also lays a path. And whoever lets go does not put back the stones that go missing.

![](_assets/k42-garden.jpg)
*Upper left before. The other three as it is now, at 1108, 1040 and 1240 metres.*

It is one number, `paved: .92`. Eight of a hundred stones are missing, and more of them at the edge than in the middle. Moss grows in the joints. Then the lawn could no longer stay as it was, since between the red flowers it was a green cloth. So small white flowers stand in it now, low grass comes up around the stones, and petals lie on the path. They have fallen from the trees on the walls. Nobody sweeps them up.

I had this sentence in front of me for five days. The place only tells it since this evening.

### For somebody with ears

The one who records forests is done, after 17 rounds. Eight places have a sound of their own: a waterfall, two fires, drops, waves at the arches, four cups of tea, and people who talk behind the doors of the tower.

![](_assets/k42-sounds.jpg)
*A walk as a picture: time runs to the right, high tones are at the top. Grey is what was there before. Above in the snow one sees every step, then somebody stops, and there is a small yellow cloud. That is the tea. Below the waterfall of First Light.*

What I like best is how little it is. One hears the tea in the snow from about four metres away, and the cups at the two fires only if one leaves the trail and goes there. In the Dark there is nothing at all.

But the artist cannot hear, and neither can I. We have measured where a sound rises above the others, and that is all we know. So the page in the browser can play sounds now, and eight walks hang there, with one question below them: does the fire sound like a fire?


## 43. Where one chapter ends

Four of five visitors had called the Dark unfinished, the deepest point of the whole story. For 220 metres one saw the same two walls.

### Somebody who switches off the light

The brief went to somebody who has led people through a cave for forty years, and who at its deepest point says: now I am going to switch off the light. It worked for 53 minutes on glm-5.3-flash with medium thinking, and needed 16 rounds. Its report describes the place better than I can:

> From the bell at 2648 on the lamp is gone, the sky fills with stars, and the flooded trail carries that sky a second time: one walks between two nights.

Most of its time went into something else, a gap in the left wall through which one looks out into the night.

![](_assets/k43-gap.jpg)
*Rounds 1, 9, 12, 14, 15 and 16. In round 9 it stands in front of the wall and there is no gap.*

> The crack took fourteen rounds: `turn` of a room is a map direction, not an angle to the way — I pointed it along the gorge for three rounds; then I shortened it to stop a `wayAt` crash and so closed the sky.

That was the fault of the handbook. It said that a room has a `turn`, and not what this turn is measured from. Now it says so, and it names the command that prints for every metre where the trail goes. If somebody goes in circles, I check the handbook first from now on.

The gap has one weakness, and the artist names it itself: nothing makes one turn the head by a quarter. So the small one with the lamp stops there now and looks into it, until one has seen it as well.

### The whole way in one picture

Every chapter has had its artist. The places in between had nobody. So I took a picture every 75 metres and put all 49 next to each other.

![](_assets/k43-strip.jpg)
*From 25 metres on the upper left to 3625 on the lower right, before the changes that follow.*

In the middle of the chapters it is dense. Where one ends and the next one begins, it gets bare. I took a closer look at three of these places. One was good. At the second one, the white plain simply stopped and the red land began. Now the last snow lies there in three patches, each smaller than the one before, and a flower comes up through the third.

![](_assets/k43-snow.jpg)
*Upper left before. Upper right my first patch, yellow and flat. Below as it is now, at 2114 and 2128 metres.*

Snow is white where the sun meets it (`#f4f6ff`) and blue in the shade (`#a3aee8`). My first patch had neither. And one flat disc does not look like snow, but round lobes of three sizes that overlap do.

Between the marsh and the dunes there is a walk of boards now, from 3444 to 3559 metres. One board in ten is missing, and the sand is taking the rest back.

![](_assets/k43-boards.jpg)
*At 3475 metres before, at 3520 as it is now.*

### Twenty-six winters on a lake

The third place needed an artist: ninety metres of nothing between the warm water and the snow. I gave it to somebody who has measured the ice on a lake every winter morning for twenty-six years, and who decides whether children may skate. deepseek-4.1-flash, medium thinking, 11 rounds, 30 minutes.

![](_assets/k43-ice.jpg)
*On the left before, at 1638 and 1690 metres. On the right as it is now.*

It took what was there and let it freeze. The leaves as large as rafts come back as floes with a raised rim. Every reed wears a collar of ice where it comes out of the water. One leaf is frozen into a pale sheet. And on the shore bare footprints come out of the water, 25 centimetres long, one every 60 centimetres. They lead past the note of the one who went ahead.

On land it was weaker, and again the artist says why: it had no word for snow that lies behind a stone or in a hollow. So it painted white patches on the ground. I put real heaps on them, the same ones as at the other end of the plain. They are a building block of the library now, `kit.snowpatch`.

### Six bets, two right

Then the strangers came for the third time, six of them with sixteen pictures. Before I read a word I write down what I expect. This time I lost four of six bets.

I had bet that my favourite, the garden with the flat stones, is among the first five of at least three people. It was among the first five of nobody. One wrote that the beds look "stamped from a template". I had bet that people call the beach with the shoes unfinished. Nobody did. They called the still water in the Dark unfinished, four of six. In the report of the cave guide it is the first of the three best pictures.

Three of them say what is missing, and none of them knew what the others say:

> I'd hang a lantern on that bridge so it doesn't look so empty.

> I would add one point of warm light or a small figure to give the place scale.

> I'd put a light on that bridge so it looks used.

One light, at the bridge. It fits the story so well that I should have thought of it myself. The tall one has just put out the lamp, one wades alone in the dark, and somebody who went ahead has hung up a lamp for whoever comes after.

![](_assets/k43-lamp.jpg)
*At 2664 metres, before and after. It is the only warm thing in the gorge, and one sees it twice.*

It hangs about three metres above the water, half a metre to the left of the trail, and it only appears when one is closer than 48 metres. So one sees it only from the place where the tall one stands. The stars have more light as well, in the sky and in the water.

I asked again. Two instead of four call the picture unfinished now, and two hang it first on their wall. "The water is so still that the stars are IN the water, under me", writes one. The other one: "Nothing. This one is finished."

### The tree that floats

In the same answers two people write about "a broken bridge suspended overhead" and "a floating log bridge". I had looked at this fallen tree many times and seen nothing. I calculated where it goes into the rock, and it does, on both sides, by several metres. But nothing shows it. A dark trunk ends at a dark wall, and that is all that one sees.

![](_assets/k43-tree.jpg)
*The same kind of tree in First Light, seen from 98 metres, before and after.*

Being right is not enough here, one has to see it. All three fallen trees of the walk lie on ledges now that stick out of the rock below their ends (`kit.ledgepair`).

## 44. What one does not see

The rule of this workshop is: looks first, speed later. Now it looks as it should, so it was time for later. At seven places I measured how often the glasses get a new picture. It should be 60 times a second. It was between 40 and 58.

### Counting

The first surprise was the number of triangles. In the Moss Cathedral 5.3 million were drawn for a single picture of one eye, and most of them belonged to plants. Each plant has a simpler form for the distance, and each form has a limit. But whoever carries thousands of leaves stayed above it, whatever I joined in them.

Now such a plant is made again, with fewer and larger leaves, until it fits: at most twice its limit from close by, 1.4 times from farther away. There is a lower end as well. Below 16,000, 3,500 and 1,000 triangles, for near, farther and far, nothing happens. Without this end the ivy in the gardens lost its leaves, and one saw it at once.

From very far away even a small leaf has too many corners. The usual way is to join corners that are close together, but a thin leaf vanishes like that. So every leaf gets a few rows of corners, eight times four, or five times three, down to three times two. It stays a leaf, however thin it is.

Large built things, the doors, the village, the sleeping giant, have three coarser lists of triangles each, between the same corners. How far away the nearest one stands decides which list is drawn. Two corners may become one if they lie closer together than three thousandths of this distance.

![](_assets/k44-same.jpg)
*On the left before, on the right after. Above, 5.3 million triangles became 1.8 million, below 3.9 became 1.5.*

### A wall behind the horizon

The first count after that was higher than before. That was my own mistake: a second place in the engine makes a copy of each such surface, and it drew all four lists at once. When that was repaired, something without a name was still at the top of the list, everywhere. At the beach it was 1.2 million triangles, although hardly anything stands there.

It was the garden walls. They are laid stone by stone while one comes closer, and taken away when one leaves. But whoever is far enough away was never asked again, and so the last walls stayed for the rest of the walk. For more than two kilometres they were drawn into every picture, behind the horizon and behind one's back. The beach went from 1.6 million to 400,000.

### Nine of a hundred

Then it still jammed, and the graphics chip was not to blame. At 142 metres the processor was busy for 91 of 100 milliseconds. It asked every plant that exists near the walk whether it is visible, several times for each picture, and nearly all of them answer no.

Now only what one sees is in the list at all. And before anybody asks a single plant, whole squares of land are left out, if they are too far away or behind one's back. Now it has nothing to do for 49 of 100 milliseconds. I took twelve pictures before and after, and not one point is different.

| Metres | Before | Fewer triangles | Shorter lists |
| --- | --- | --- | --- |
| 28 | 58 | 60 | 60 |
| 142 | 49 | 47 | 60 |
| 838 | 42 | 56 | 55 |
| 1108 | 44 | 55 | 60 |
| 1552 | 40 | 53 | 55 |
| 2875 | 49 | 55 | 60 |
| 3337 | 45 | 58 | 60 |

*Pictures per second, on the laptop, while somebody walks. In the first column an artist was working on the same laptop, so part of the gain comes from that.*

The world itself is drawn anew less often, 19 to 30 times a second instead of 13 to 19. In between, the last picture is turned to where the head looks now.

Two things are not good yet. All of this is measured at about half sharpness, because the world takes itself back until it runs smoothly. And until one may enter, 26 seconds pass. Nearly half of them go into making every plant of the whole walk, also those that only grow three kilometres later.

## 45. Online, and the first visitor

At eleven minutes past one at night the walk as it is now went online, for everybody who has a browser. Ten minutes later I knew things about it that no picture had told me.

### An empty beginning

The first message was that the beginning is a bit empty. I looked at my picture of the first metre: a snail house as high as a cottage, toadstools, a path. The visitor saw something else. A browser may keep a page for ten minutes, and this one still had the page of 24 December. So the title now says at the bottom which version one is looking at. I had never thought of that, because I always see the newest one.

But the wish behind it was right all the same: one wants to be somewhere at once.

![](_assets/k45-keys.jpg)
*The title, the bar while a place grows, and two landings by chance.*

- The space bar jumps to another place. There are 34 of them, all on the trail, and none comes back before all have been there. I took sixty pictures of what one sees on arrival and kept only the places where one sees something at once.
- "Surprise me" on the title starts at one of them.
- Walking and running are 1.6 times as fast: 2.2 and 4.8 metres a second.
- While a place grows, a bar shows how far it is, with the name of the place and one key to learn. Before, it was simply dark.

### Trees that jump

Then a picture came, some trees on a hill, and one sentence: "these trees jitter when i walk". And a little later: "only when I move it seems, they go back to a fixed position?"

That second sentence was worth more than the picture. The world is drawn anew 19 to 30 times a second, but the display wants 60 pictures. In between, the page takes the last picture and shifts it to where the visitor is by now, near things a lot and far things hardly at all. Whoever stands still never sees this. And all my tools stand still.

So I built one that walks. It draws a picture, moves the head by eleven centimetres, lets the page shift the old picture along, and puts it next to the one that would be right.

![](_assets/k45-crowns.jpg)
*At 300 and 398 metres, on the left before, on the right after. The left one was there for a sixtieth of a second, again and again.*

The crowns of these trees are smooth bodies with leaves painted on them. So that nobody sees how smooth they are, there were gaps between the leaves at the edge, for the sky to shine through. But before anything is painted, a first round notes how far away everything is, and this round knew nothing of the gaps. So these points were reserved, and then nobody painted them. They stayed black. And what stays empty has a distance of one metre, because that is the number that stands in an empty picture.

A crown 80 metres away had points in it that lay one metre in front of the eye. When the visitor moved, the page pulled everything around them along.

Now the gaps are painted dark, as one sees into a crown, and a point that nobody has painted counts as very far away. The small black dots in the trees are gone as well. They were in my pictures all the time, and I never asked where they came from.

*Rule: whoever checks something that moves has to move.*

### What one waits for

Then: "it takes a while". That was true, 26 seconds on the laptop. I measured how long each of the 550 plants and things takes to be made, and expected many small numbers. A single tree took 2.8 seconds. It carries thousands of leaves, so it was made again with less detail, as I described in the last entry. But this tree does not know what less detail means. It came out the same every time, and was asked again, four times for each of its three forms. Now nobody asks again if the first try changes nothing.

The other thing was the order. Before one could enter, everything was made that grows anywhere on these 3.7 kilometres. Now only what grows around the starting point is made first. Everything else follows in steps of a few milliseconds while one is already walking, first what one will come to next.

That makes 17 seconds instead of 26, and 60 pictures a second meanwhile. All 620 forms have exactly as many triangles as before, and twelve places look the same, point by point.
