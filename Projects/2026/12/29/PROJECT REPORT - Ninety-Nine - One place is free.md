---
title: 'Ninety-Nine: One place is free'
aliases:
  - Ninety-Nine
  - One place is free
  - The white night
  - A valley for every night
tags: [project, project-report, game, webgl, threejs, horror, procedural-generation, art-direction, testing, viture]
status: active
type: project
created: '2026-12-29'
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux-ninety-nine
branch: ninety-nine
---

# One place is free

A train stops at night, and one gets off. The valley outside is white: white ground, white sky, thin black lines. Forty-five meters from the platform lies a rice field under water. In it stand 89 people in eight rows, up to their shins, with their backs to whoever comes from the train. A thin ring lies on the water around each of them. One person stands between two others, where the row has no room for anybody, and has an arm that reaches down to the water. In the row behind this person lies a ring with nobody in it.

Whoever walks into this ring, stands still for three seconds and walks on sees nothing happen. Eight meters later, as soon as the ring is out of sight, somebody is standing in it. The eyes of this figure are as high as those of the player. It wears a coat, and has an arm that reaches down to the water. From then on it looks wherever the player looked 1.2 seconds before.

Every district of this valley has something like the ring and something like the arm. In the words of the project, the ring is the *free place* of the rice field, and the arm is its *wrong measure*.

![The same place twice: on the left the ring at the lower edge is empty, on the right somebody in a black coat stands in it](_assets/ninety-nine-ring.jpg)

*The same place twice. On the left, the ring in the middle of the lower edge is empty. On the right, somebody has stayed in it. The black mountain is called the Heap. The two closed eyes in the sky are from the first makers of the valley, and one takes them for a cloud.*

This is the central mechanism of *Ninety-Nine*, a walk through a valley that is laid out anew for each of ninety-nine nights. There is no score, no list and no puzzle, and nobody attacks. The report explains how the place works. It also follows four beliefs with which the work began: that two changed lines make a white valley, that one remembers places, that one finds mistakes by looking, and that the same number always gives the same valley. Each of them was reasonable, and none of them held.

> [!summary]
> - On the white paper of this valley, things fade with distance and people do not. Whatever is black far away is somebody. The look rests on this one rule, and it needed two more: one for black in front of black, and one for faces that are too small for the pen.
> - Every district has one wrong measure and one free place. The free place is a small state machine that announces nothing. How long the ending takes depends on how many of these places somebody has stood in.
> - The stairs of the valley contained smooth bodies up to twelve meters long. We saw one of them, because it was black. The others were white on white. Several of them were in our photographs, nobody noticed them, and a program found them.
> - Twenty of the ninety-nine nights were other valleys in Firefox than in Chrome, because `Math.hypot` and `Math.sin` do not have the same last digits everywhere. The game now brings its own arithmetic, and all 99 are the same in both.

## What runs today

*Ninety-Nine* is a web page. It is 7.5 megabytes large, and 2.8 of them go over the network. No program runs on a server. The browser takes the number of a night, plans a valley from it, builds what stands there, and lets one walk with keys, with the mouse or with a finger. The same code runs in VITURE Luma Ultra glasses, where the paper surrounds the wearer, who looks around with their own head.

On 29 December 2026 the page had passed its tests in Chrome 138 and Firefox 135 on Linux. At 10:55 on the same day it went online: [wesen.github.io/2026-12-17--luma-linux/ninety-nine](https://wesen.github.io/2026-12-17--luma-linux/ninety-nine/). Nobody had walked through the finished valley with the glasses yet, and nobody had listened to its sounds. The photographs in this report come from the version for the glasses, drawn in a browser without them.

Three words come up again and again. A *night* is a number between 1 and 99. It decides the shape of the valley and the place of everything in it. A *district* is an area with an idea of its own, such as the rice field, a school, or a row of red gates. There are ten kinds. The first night has all ten, and every other night has seven to nine of them. A *way* is a line along which one can walk. One of them is a ring between 1.5 and 2.9 kilometers long that leads past all districts and back to its beginning. The others branch off from it.

## Four beliefs from the first evening

The valley is older than this project. Its first makers had built it around one sentence: a horror is an ordinary thing and one operation. An operation gives an umbrella eyes, or lets hair grow out of a chest. Its strength followed the light. "In the light of the lantern it is 0, an ordinary thing; in the dark it grows", says their brief. So that valley was black, and the lantern decided what one saw in it.

Then the owner of the project saw eight drawings that had been made with the same program, and said: "This is my favourite aesthetic." They show ordinary people, black on white paper, and with most of them one measure is very wrong. The new task was to make the whole valley look like that.

![Eight drawings of people, black on white. One has legs and arms as high as a house, one an arm with six elbows, one is folded into a suitcase](_assets/ninety-nine-favourites.jpg)

*The eight drawings. Everything in the valley is measured against them.*

We began on the evening of 28 December with a handoff document and a plan. *We* means an art director, which is a large language model, and a changing group of smaller ones that draw and build. Both documents contain beliefs that can be checked today.

**"Two lines change it."** The handoff said this about the black valley, and about the paper it was right. The last step of the program turns the three-dimensional scene into a drawing with lines and flat areas. We call it the print. One of the two lines tells the print that the paper is always white. The other keeps everybody from falling asleep in so much daylight. The upper row of the next picture shows what the valley looked like with these two lines. The hills are light gray shapes, the roofs are patterns of dots, and there is nobody. We took ten photographs that evening, one for each district. In none of them is a person like those in the drawings. The color had been the smaller part of the task. The larger part was that nobody lived there.

![Upper row: the rice field, the village and the gorge on the first evening, gray and without people. Lower row: the same districts one night later, with black figures](_assets/ninety-nine-first-and-now.jpg)

*Above: the Black Fields, the Village and the Throat on 28 December at 21:44. Below: the same districts on the next morning. The camera does not stand in the same place. The rice field with the people belongs to the Black Fields, and the Heap rises behind it.*

**One remembers a thing or a place.** The first plan had one sentence for every district that says what stays with one: a waterfall that is hair from nearby, desks in rows in the rain, a shadow behind a paper door. Five of the ten sentences have been replaced since. In three of the new ones somebody stands who had not been in the valley before: a head that looks over a roof, six people across the way in the gorge, a line of people of whom each is smaller than the one behind.

**One finds mistakes by looking.** The studio was built for it. A drawing takes one or two seconds, a photograph of any place in the valley about five, and all of them hang on a page with a verdict. Later in this report comes a mistake that was on this page in several photographs, and that nobody had seen.

**"Each night is a number, and grows from it."** This sentence is in the handoff, too. For 79 of the 99 nights it was true. The other 20 also grew from the browser.

## White paper, and who may be black

On white paper everything is drawn with black lines: hills, houses, people. If every line were equally black, nobody could tell what is near. So the program lets the color of every point fade, the more the farther away it is. A hill at the end of the valley becomes one flat gray shape without a line in it.

At first people faded as well. At 22:27 on the first evening we photographed two people with very long legs who stood far out in the dry river and fished. In the picture before, they had been as pale as the bridge behind them, and one hardly noticed them. We took the fading away from them, and only from them. The verdict under the new picture says: "whatever is black far away is somebody." Since then this has been a law for the whole valley. A player who sees a black stroke on a gray slope knows that it is somebody, long before an arm or a head can be made out.

![A white dam leads to a small gray station. On the dam stands a black figure with an umbrella](_assets/ninety-nine-black-is-somebody.jpg)

*The dam that leads to the station. The hills and the station are gray at this distance. The person under the umbrella is not.*

The law binds everything else. A roof may be black from nearby, but at the other end of the valley it has to be gray. One thing is black at every distance, and it is the largest one: the Heap in the middle, where everything lies that was ever thrown away here. It keeps the law. From one place in the valley the Heap opens its eyes.

The law also creates a problem. Somebody in black who stands in front of the black Heap cannot be seen. The obvious remedy is a white outline around everybody, and it destroys the drawing, because the line is as wide as a finger and wider than a hair. So the program first asks what is behind somebody:

```mermaid
flowchart LR
  P[a point at the edge<br/>of a person] --> Q{is something dark there,<br/>just outside of the edge<br/>and farther away?}
  Q -- no --> D[no line]
  Q -- yes --> W[a thin white line]
```

For every point at somebody's edge it looks at eight points around it, about one stroke of the pen away. For each of them it knows the distance and the color. In front of white paper the answer is no, and every hair stays. The photograph of the rice field shows the other case. All those black coats have a white edge where another black coat is behind them.

Faces needed a rule of their own. From three meters on, lids and lips ran together into gray smudges, and calm people looked like skulls. The cause was that a line in a face was allowed to become thinner than a pixel, and then it was mixed with the white around it. Now a stroke is never thinner than the pen. Where there is no room for a stroke it is left out, and the skin stays white. So a face far away is empty, and never gray.

## One wrong measure

The eight drawings have something in common that is easy to miss. Hardly anybody in them is wrong in two ways. The guide for our artists gives the reason for the size of the mistake: "An arm that is a little too long looks like a mistake. An arm that comes around the corner is somebody." We made this the rule for whole districts. In nine of the ten there is exactly one wrong measure, everybody strange who lives there has it, and nobody has it anywhere else in the same way. In the tenth nothing is wrong with those who live there, and that is on purpose.

| District | The wrong measure | What one sees |
| --- | --- | --- |
| The Last Stop | the direction of the head | six people in a waiting room sit with their faces to the wall, and all six look at one |
| The Black Fields | one arm | the one person too many has an arm that reaches down to the water |
| The Combed Wood | the hair | the hill is somebody's head, single hairs stand as high as trees, and the way is the parting |
| The Village | the neck | somebody stands behind a house, and the head looks over the roof into the lane |
| The Throat | the width | six people stand across the way. From the side they are ordinary, from the front they are a black line with a face |
| The Red Gates | the height | twenty-six people stand in line, each a tenth smaller than the one before |
| The Heap | the folding | somebody lies in a suitcase, in a drawer, in a washtub, very neatly |
| The School | the hair, without anybody | six satchels hang in a corridor that never ends, and the fourth has a little more hair each time one passes it |
| The Dry River | the slices | a boat, a piano and a house lie there in slices, sorted by size |
| The Thousand Who Wait | none | small figures of stone, all as they should be |

![Six photographs: the waiting room, a head as large as a hill with an ear, the lane with the long neck, the gorge with six people, the line under the red gates, and somebody with very long legs in the dry river](_assets/ninety-nine-measures.jpg)

*From the top left: the Last Stop; the Combed Wood, where the hill is somebody's head from behind; the Village; the Throat, where the six stand in the middle; the Red Gates, with the tallest of the twenty-six on the right; the Dry River.*

What these people do is ordinary as well. They wait, they fish, they measure how tall they are. In the Throat the six turn sideways, one after the other, to let the player through, and look past them, because that is polite.

The last row of the table is the exception, and the others need it. On the slope of the Thousand somebody with legs as long as trees comes up behind the player, a little nearer each time the player looks away. The small stone figures always stand between the two. It is the only district where one is among people with whom nothing is wrong.

## One place is free

The sentence is older than the white valley. Its first makers had given every district a saying. In the Dry River everything lies cut into slices and sorted by size, and the saying there is: "All taken apart, and in order. One place is free." On the first evening we took it literally. In a drawing from 22:32 the two who fish catch a shadow and lay it, in five slices, into the only gap in a row. A few minutes before, we had asked two artists to leave a place free in their drawings as well: a ring in the rice field, and a hook among the school bags.

The rice field was drawn by a small model in the role of a photographer who has taken group pictures for thirty years. Its task had been the one person too many. In its report it missed a word for "a place that is somebody's without being occupied", and wrote that with such a word the free place and the person too many "could be one fact instead of two". We made a law of it for all districts. In each of them there is one place that nobody has taken: a hook between school bags, a seat on the bench in the waiting room, a stool with a comb on it, an empty suitcase at the top of the Heap. Nothing points to these places.

The rule behind them is the same everywhere. In five districts one small program carries it out, `stays.js`. The School, the Village, the Red Gates and the Thousand have versions of their own, because something else happens there as well: in the line under the gates, for example, everybody moves up by one place. In the Dry River the two who fish come and lay down the shadow of the player, and that is the one case in which the player sees it happen. The program is asked once for every picture and knows three states:

```mermaid
stateDiagram-v2
  [*] --> empty
  empty --> stood: the player has stood still in it<br/>for three seconds
  stood --> taken: the player is more than 8 meters away<br/>and the place is outside of their view
  taken --> [*]: kept in the browser,<br/>for this night
```

In the state *stood* the program knows two numbers: how high the player's eyes were above the ground, and where they looked. In the state *taken* a figure stands in the place, with its eyes at that height, in a coat, and with the wrong measure of the district. Here is the center of it. Names are spelled out, and the smooth turning of the head is left out:

```js
// for every picture, for each free place
if (!taken) {
  if (distance < 0.62 && player.stillFor > 0.5) {
    since += dt
    if (since > 3) { stood = true; high = player.eyes - ground; looks = player.direction }
  }
  if (stood && distance > 8 && outsideOfView(place)) take(place, { high, looks })
  return
}
figure.size = high / 1.6                              // somebody of 1.7 meters has their eyes at 1.6
figure.head = turnedTo(player.directionBefore(1.2))   // seconds
```

Two decisions in it matter more than the rest. The first is that **nobody sees the figure come**. `outsideOfView` means that the place lies outside of everything the player could see at this moment. A wall in between makes no difference. There is no animation of somebody who appears. Whoever looks back finds the figure standing there and cannot say since when. An earlier version made an exception for distances of more than 45 meters. In the black valley, where fog hid everybody, that would have been right. On white paper somebody 45 meters away is still a black stroke more than thirty pixels high, and one could have seen it appear. This assumption about the old valley had survived in one condition of the new one until the morning of 29 December.

The second is that **nobody is told**. The game keeps a list for itself, because the end needs one. But the plan forbids showing a list, a number or a reward, and even a sentence about it in the player's journal. A list has a length, and whoever knows the length begins to collect. The price is real: somebody can walk through a whole night and never learn that these places exist. We do not know how many people will, because nobody outside of the project has played it yet.

## The time of a sound

A district is also heard. The plan forbids music that says when to be afraid, and gives the ear the same rule as the eye: something ordinary, and one thing about it is wrong. We chose the time. At the Last Stop a loudspeaker plays three friendly notes, and then somebody breathes in for eleven seconds. In the Village a sliding door is closed, then a second one, and the third takes fourteen seconds. In the School the bell for the lesson has four notes, and the last one gets longer each time the corridor begins again.

The models that made these sounds read code and look at pictures. They cannot listen. So a program walks through the real page, records everything that would come out of the loudspeakers, and draws it:

![Two strips. In each, a line shows the loudness, and below it a gray picture shows which tones can be heard](_assets/ninety-nine-sounds.jpg)

*Eight districts of the first night, the School three times. Time runs to the right. The line shows the loudness, and the gray picture below it the tones, with high ones at the top.*

In the part *LastStop* there are three short strokes: the three notes, the second a little lower than the first, and the third higher than both. After them stands a gray block with straight edges, and that is the breath. In *School1* to *School3* there are four strokes each time, and the last and lowest one is longer each time. In *Gates* 26 knocks follow each other, each a little higher and quieter than the last, because the people in the line are smaller and smaller.

A picture like this answers questions that can be measured. Is the sound there? Is it cut off? Is it louder than the rain? For the bell of the School the last answer was no, and it has been made louder since. Whether eleven seconds of breath are frightening or merely long, the picture does not say. For that somebody has to listen.

## The ride gets longer with everybody who has stayed

The train with which one has arrived leaves empty after forty seconds. When it has been gone for 45 seconds and the player is more than 120 meters away, it is there again, with light in its nine windows. Behind eight of them sit people from the districts. The ninth is free, and its light lies on the platform. Whoever stands still in this light and looks at the window gets on. The player sees this as a cut: one has just looked in, and now one looks out. On the platform, in the light, somebody stands in one's own coat.

The train goes into a mountain. It is dark outside there, so the window is a mirror, and in it one sees oneself from behind.

![Four pictures of the dark window: somebody from behind, then with others who look at one, then all the others without the person in the middle, then a white strip that comes in from the left](_assets/ninety-nine-pane.jpg)

*The view through the window in the mountain. Above: alone, and after the first joint of the rails. Below: after the fifth joint, and where the mountain ends and white light comes in from the left.*

What happens in this window is timed by the rails. A rail is 9.24 meters long. Wherever one ends, first the front axle knocks and then the rear one, and between the two knocks the light is out. When it is back, more people are in the window, and all of them look at the player. The train is slowing down, so each of these intervals is longer than the one before: 1.5, 1.7, 2.0 and 2.4 seconds in the first night. At the fifth joint one is gone oneself, and the others still look at the place that is free now.

Behind the mountain is an endless white plain. There stand all who have stayed in free places during this night, in the order in which the player left them, and at the end the one from the platform. So the length of the ride is not a constant. It is computed from the list of those who have stayed:

```js
const FIRST = 24, EVERY = 9.5                                // meters
const order = [...stayed, 'the one from the platform']
const placeOf = who => FIRST + EVERY * order.indexOf(who)    // along the rails
const end = FIRST + EVERY * stayed.length                    // the train stops before the last one
```

If nobody has stayed, the train stops after 24 meters in front of a single figure. If somebody stands in all ten places, it glides past a row of ten and stops after 119 meters. They look away over the plain and turn round when the train is close. For the first time that night one sees their faces, and all of them have the same one.

Each of them has kept the wrong measure of the district, so not all of them can simply stand there. The one from the Village has a neck that goes straight up out of the picture; the head comes down again in front of the window and travels along with the train for a few meters. The one from the Red Gates is small enough to stand under a gate that is not much taller than a child. The one from the Thousand is a stone with a bib. The one from the Dry River has nothing wrong about them except a shadow in five slices.

![Six pictures from the window of the train. Above: somebody in a black coat with a white neck that leaves the picture at the top, and a head on the other end of it, further and further along. Below: a small figure under a black gate, a small stone figure with a yellow bib, and somebody with a shadow in slices](_assets/ninety-nine-plain-four.jpg)

*Above: the one from the Village, three times, while the train goes past. Below: the ones from the Red Gates, from the Thousand and from the Dry River. During the ride everything that is red elsewhere is printed in the yellow of the train, so the bib is yellow here.*

![Left: somebody with hair down to the ground sits on a white plain in the yellow light of the train. Right: the last figure, who has lifted an arm](_assets/ninety-nine-plain.jpg)

*Left: somebody who stayed in the Combed Wood, on the stool from there, with hair down to the ground. Right: the last one, who waves.*

## A mistake that was white

At 03:22 we looked through photographs of the way down from the Heap in night 4. In one of them there was nothing but black. The ground was the first suspect, and it was innocent. The next suspects were the piles of things that lie on the Heap. Some of them did stand in the way in other nights, but not here. In the end we let the running game hide one drawn object after the other until the picture became white. The object was a block of stairs.

The game pours everything that stands still within a square of 24 meters into one object, because the graphics card draws one large object faster than many small ones. If this object contains a thick crowd of leaves, a smooth body is put into the middle of the crowd, so that a bush stays dense from far away. A stair consists of many small pieces of the same kind, close together. The program had taken it for a bush.

On the Heap everything is black, so there this body was a black wall. Everywhere else it was white. In the first night alone there were 32 of them. A series of photographs along the whole way through that night had been on our page since 03:04, and several of these stairs are in it. Nobody had written under any of them that a stair was missing.

![Above: a smooth white slope and a black lump. Below: the same two places with stairs](_assets/ninety-nine-stairs.jpg)

*Two stairs before and after the repair. In the upper left picture one sees a white slope, and a white slope is nothing unusual in this valley.*

By then 1,517 pictures lay in our working folder. Their number had not helped, and this case shows why. A picture shows a mistake only where the mistake looks different from what one expects there. On the black Heap a wall across the way does. On white paper a white body in front of white ground does not, and what it hides is not in the picture either.

So we wrote programs that do not look, but ask one question each:

| Question | How it is asked | What it found |
| --- | --- | --- |
| Does the player's eye get inside of something? | A point goes along every way at the height of the eyes. It is tested against the triangles that the graphics card draws. | the bodies in the stairs, piles of things on the ways up the Heap, one post of a rope bridge, and later the girders of a low bridge |
| Does one get on everywhere? | Somebody with the feet of the game follows every way in both directions. Whoever does not come on for three seconds is stuck. | in 58 of the 99 nights one got stuck somewhere, mostly at a post of the red gates |
| Is the station a station? | Is the ground under the train level, has the platform the right height, do the rails lead into a mountain? | in 36 of the nights from 13 to 99 the station lay in a slope, or a post stood on the way |

A night that fails gets another shape of valley. That has happened to 59 of the 99 so far. The number of repairs is not the point, though. The three questions had to be asked at all, and each of them came from one picture in which something looked odd. And none of these programs would have reported the faces that looked like skulls. Looking and calculating found different mistakes here, and we needed both.

The ending had a mistake of the same kind. The train goes past those who have stayed, but only if their district has told the ending what they look like there, and whoever is not known is left out without a message. Four of the ten districts had never done that: the Village, the Red Gates, the Dry River and the Thousand. We found it while checking the sentence about the 119 meters for this report. The first three of these free places were older than the plain with its people, which has been in the game since 02:57. We had photographed the plain that night and approved the pictures. A plain on which somebody is missing looks like a plain, and the train simply stops a little earlier. Now all ten are known. A program goes to every free place on foot, stays there, and counts at the end how many people the train goes past.

Then we put the same question to the other 98 nights, with a second program that needs no browser. It took less than two minutes, and it found that 55 of the 85 Villages had no house with the lit window. That house stands on the highest ledge, and in other nights this ledge often lies in a mountain or in a lake. Where the ground is not as planned, the game leaves a house out. That is right for any of thirty houses, and wrong for the one with the free place in it. In twelve more nights a free place lay under water or on a slope that is too steep to climb. We had judged all these valleys before, but only by the three questions in the table, and none of them asks about the free places.

Now the house takes the place of another one in such nights. Eleven of the twelve nights have another valley, and in the twelfth we moved the free place itself. This last repair showed where the new program ends as well. In eleven nights the stool of the Combed Wood stood on the face of a cliff, and the program had passed all eleven, because one still got near enough to it. It asks whether somebody can get there. It does not ask whether anybody would put a stool there. We noticed it when we measured the ground in all nights before we moved the stool in one of them.

![Six photographs from night 3: the backs of many people in the rice field, somebody on a stool between red flowers, black houses with yellow windows, somebody at the end of a row of red gates, somebody in a suitcase, and somebody in a black coat in front of the window of the train](_assets/ninety-nine-night-3.jpg)

*Night 3, photographed by the program that walks to the free places. From the top left: in the ring in the rice field; one has stayed on the stool in the Combed Wood; the house with the lit window, in the middle, in the place of another house; one has stayed at the end of the line under the red gates, and in the suitcase on the Heap; the one from the platform, seen from the train.*

The first of the three questions had a weakness as well. In 13 nights its program had reported one short place where the eyes are inside of something, and we had allowed that, because we took it for a post that one brushes against. Then we looked at the one in night 3, and the whole picture was black. A way leads under the rails of the last train there, and the girders of the bridge were exactly as high as the eyes. The program had asked at the points of which a way consists. They are one meter apart, and a girder is thirty centimeters thick. When it asked every twenty centimeters, it named 32 places in 17 nights. Now such a bridge has its girders at the sides of the rails. The same question, asked for the chest instead of the eyes, then found the ends of boards over the way up the Heap in 15 nights.

![Four views in night 3, before and after. Before: a stone pier in the middle of the planks, a black picture, and a stair that ends below the rails. After: the way is free, and through the opening of the bridge one sees many people in the rice field](_assets/ninety-nine-low-bridge.jpg)

*The same four views in night 3, before (above) and after (below). In the second one of the upper row the eyes are inside of the girder. Behind the bridge stand the people of the rice field.*

## The last digit

The planning of a valley uses chance, but a fixed one: from the same number follow the same dice. Whoever enters night 64 should therefore see the same valley as everybody else. We had tested this in Chrome and in Node. Both use the same engine for JavaScript. At 05:11 we compared all 99 nights with Firefox, and 20 of them were other valleys.

The reason is a gap in the definition of the language. It says exactly what plus, minus, times, divided and the square root have to give, down to the last of about sixteen digits. For `Math.sin`, `Math.hypot` and similar functions it only asks for a good approximation. So every browser has its own. We gave 20,000 numbers to each function and counted how many results differ from those of Node 24:

| Function | Firefox 135 | Chrome 138 |
| --- | ---: | ---: |
| `Math.hypot` of two numbers | 7,111 | 0 |
| `x ** 3` | 5,028 | 0 |
| `Math.hypot` of three numbers | 1,460 | 0 |
| `Math.sin` | 205 | 654 |
| `Math.cos` | 212 | 642 |

No difference is larger than two units of the last digit. Nobody could see it if the number were a place in the valley. But the planner also uses such numbers to decide. `Math.hypot` gives the distance between two points, and the planner adds up distances to find the shorter of two ways. Over flat ground two ways are often equally long. Then the last digit decides, and everything that comes afterwards follows from this decision.

![Two plans of night 64 side by side. The station is in the north on the left plan and in the west on the right one, and the ways are different](_assets/ninety-nine-night-64.jpg)

*Night 64, planned twice with the version from before the repair. For the right plan, the last digits of `sin`, `hypot`, `pow` and similar functions were changed by chance. All districts have moved a quarter of the way around the Heap.*

Nobody had ever judged the 20 valleys in Firefox, neither by eye nor with the three programs. One could write a rule for ties at every comparison in the planner. But one has to find all of them, and a forgotten one is noticed only when a night goes wrong. We replaced the functions instead. `samemath.js` builds them from the five operations that are exact everywhere. Most of it is a translation of fdlibm, a library that Sun Microsystems published in 1993. All functions except `pow` give the same digits as Node. `pow` sometimes gives another one, but the same one in every browser. We compared the plans of all 99 nights from before and after the change, and not one had become different.

We tested this in three steps. First, 6.5 million results were compared with those of Node. Then all 99 nights were planned in Chrome and in Firefox and compared. The third test needs no second browser: it changes the last digit of about half of all results of the browser's own functions by chance, and plans all nights again. Before the repair, 25 nights changed in the first such run and 20 in the second. After it, five runs with different chance changed none.

The price is 0.6 seconds for each night on this laptop, 2.7 instead of 2.1. Nearly all of it goes into `pow`. Safari has not been tested. Since only the exact operations are left in the planning, we expect the same valleys there, but that is a conclusion and not an observation.

## Four mistakes in one flower

The last mistakes were found because we wanted to see the page as somebody with a slow computer sees it. At the lowest quality, the farthest red flowers in a row were black. In a valley where black means somebody, that is the worst thing that can happen to a flower.

![Three pairs of pictures. Before: stems beside their flowers, a gray flower, black flowers far away. After: all of them red and on their stems](_assets/ninety-nine-flowers.jpg)

*Left before, right after. From above: the stems in the wind, the one gray flower at the back on the left, and the far flowers at the lowest quality.*

Four things were wrong, and each had its own cause:

1. **The stems leaned away from their flowers.** The wind asks every corner of a plant how far along the plant it is, and bends the tip more than the foot. The stems had used the same number for the pattern on their surface. So the wind bent them seven times as far as the flowers on them.
2. **Far flowers were black.** To save work, some members of a crowd of leaves disappear far away, and their neighbors grow a little to cover the gap. The program took petals and stems for one crowd. The petals disappeared, and the black stems grew.
3. **One flower was gray.** Every plant draws a number between 0 and 1, by which the print tells it from its neighbors. The ground has the number .021, and the print takes everything from .0195 to .0225 for ground. This flower had drawn such a number, and it was printed like a puddle. That happens to three in a thousand plants.
4. **The edge of the red was pale.** The edge of a color lies beside the thing, so it took over the fading of the hill behind it.

Our first guesses were the white outline, the smooth body in a crowd, and petals that had grown too large. All three were wrong. What helped was to change the last line of the print for one run, so that it no longer showed the color but its own numbers: is this point colored, how much has it faded, how far away is it? In this picture the gray flower was colored, near and not faded, and still it came out gray. So one of the later steps had to paint over it, and there was only one that does that.

Soon afterwards the number .021 was to blame once more. At the lowest quality there was a light gray patch on the black side of the Heap. This time we did not guess. A new tool, `whatis.mjs`, hides one half of all drawn objects after the other, until only one is left that makes a difference at a given point of the picture. Out of 1,115 objects it named a house that somebody has thrown away. A thing that has become smaller than a line on the screen gets the number of the ground, so that no line is drawn around it. The Heap is black up to 1.4 meters above its surface for ground, and up to 5 meters for things. The house stands out almost three meters. As a thing it was black, and as ground it belonged to some hill in the distance and was gray.

## Who made it

The first commit is from 28 December, 21:39. The complete ending was in the valley at 02:46, and the version described here is from 29 December, 09:18.

Ten artists drew it. They are small language models that see their own pictures. Each gets a page with a role, such as a school doctor who has measured children every April for twenty-six years, and a task that names one wrong measure and leaves the rest open. Together they made 368 pictures in 53 rounds between 22:11 and 02:43. We took over the work of nine of them and set one aside. Three larger models built the School, the slope of the Thousand and the web page, each in its own copy of the program. The art director wrote the briefs, judged the pictures, and built the rest of the valley. Every picture of this night, with what was wrong in it and what was done about it, is in the [[ARTICLE - Ninety-Nine - Workshop journal of one night|workshop journal]].

Some of the most important ideas in this report were in no plan. The saying about the free place came from the first makers. That the free ring and the person too many belong together is from an artist's report. That all villagers turn their heads with whoever stands in the ring, so that one never sees a face, was "an accident of the idea", as our note of 22:46 says. We had planned that their heads would follow only a little.

## Where the valley differs from its plan

- **Arms.** The plan says: "One lifts an arm, and at the other end of the valley somebody lifts an arm that is too long." In the valley the figure only turns and bows its head. Neither the page nor the glasses knows anything about the player's hands.
- **The nights do not know each other.** "So the valley gets fuller with every night", says the plan. In fact every night remembers only those who stayed in that night. Whoever returns to it finds them. In a new night all places are free again.
- **The Throat exists in the first night only.** The planner for the other nights leaves the gorge out, because its ways cannot lead through a gorge yet. This was known to the first makers and stands in an error message. We noticed it while counting districts for this report.
- **The lantern has almost nothing to do.** In the black valley it decided what one saw. In the white night one still carries it, and it does not burn. In its light the endless corridor of the School has two ends. Apart from that, nobody has decided yet what it is for.

## What we would keep, and what is open

If we started again, we would keep the order: first one sentence that everything obeys, then the inhabitants, then the ways. We would write the three programs that check the ways before the first valley was finished, and not in the sixth hour. And we would compare two browsers before judging 99 valleys, because the judgement holds only for the valley that was judged.

Three things should still be useful in five years, outside of this valley:

- **If a number is supposed to decide everything, then everything between the number and the result has to be the same everywhere.** That includes the last digit of a sine. Changing the last digits by chance shows within minutes whether a result depends on them, and one computer is enough.
- **Ask of every kind of mistake what it would look like here.** If the answer is "like everything else", looking will not find it, and it needs a program.
- **Before the third guess, let the program answer.** It can show its own numbers instead of the color, and it can hide its objects until it is clear which one is seen.

Open are the questions that only people can answer. What is the valley like with the glasses, where black is transparent and somebody in black is a hole through which one sees one's own room? Are the sounds right? Does somebody who has not read this report find a single free place? The Throat in other nights, Safari, and phones in real hands are open as well.

## A check to try

Make the page and open it, from the folder `worlds` of the repository:

```sh
nine/ship.sh /tmp/ninety-nine                                  # any new, empty folder
python3 -m http.server 8400 --bind 127.0.0.1 --directory /tmp/ninety-nine
```

1. Open `http://localhost:8400/#night-1` in a private window, press "Take the last train", and wait until the train has stopped.
2. The rice field is in front of the platform, on the right. Leave the platform at its right end and walk to the people in the field from behind. That takes about twenty seconds. In the fourth row, between two of them, there is a ring with nobody in it.
3. Stand still in this ring for four seconds. Nothing should happen.
4. Turn round and walk away for at least eight meters. Then look back. Somebody in a coat should be standing in the ring. Turn your head to the side: a little more than a second later the figure should do the same.
5. Load the page again and go back to the ring. The figure should still be there. In night 2 no place should be taken.

`node nine/game/checks/stays.mjs <folder>` does the same with real key presses in Chrome and in Firefox. We run it on a second computer, with `studio/far.sh nine/game/checks/stays.mjs ../tmp/<folder>`. On 29 December it passed in both browsers. `everyplace.mjs`, in the same folder, goes to the free places of all ten districts and then takes the last train. What neither the program nor you can find out this way is what happens to somebody who does not know about the ring.

## Related

- [[ARTICLE - Ninety-Nine - Workshop journal of one night|Workshop journal of one night]]
- [[ARTICLE - Ninety-Nine - Workshop journal of the day after|Workshop journal of the day after]]: the plain fills, and what the first tests on phones found
