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
