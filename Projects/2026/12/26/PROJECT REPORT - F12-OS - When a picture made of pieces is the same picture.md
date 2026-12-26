---
title: "F12-OS: When a picture made of pieces is the same picture"
aliases:
  - F12-COMPOSITOR report
  - Chromium's compositor without Chrome
  - Proving a partial repaint
tags:
  - project
  - operating-systems
  - graphics
  - browser-engine
  - compositor
  - testing
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a picture made of pieces is the same picture

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. Its largest kernel runs a desk, Glimmung, whose pages are drawn by Blink, the engine inside Chromium. Somebody opens a long table there and turns the wheel by one step. Of the 800 lines of points in the window, 60 are new and 740 have only moved. The program painted all 800 again: every letter, every border, every background. That took 3.8 ms of processor time, and the next step of the wheel took them once more.

Chromium has a part that avoids this, the compositor `cc`. The port had left it out. This report describes the first step of bringing it in. The code that had to be written for it is small, about 1,100 lines. Most of the work was in two questions. How does one prove that a picture put together from kept pieces is right? And why did it take more time, at first, than painting everything?

> [!summary]
> - `cc` keeps the painted pieces of a page and gives out a list that says where each piece goes. In one thread, without a graphics processor, this now makes complete pages: a table, areas that scroll, animations, a canvas, a film, a form, and frosted glass.
> - Comparing with the old painting was not enough as a test, because the old painting was wrong in one respect. A whole Chromium was the judge for that.
> - The test that found the real mistakes draws each list twice at the same moment, once only where something changed and once completely. No point may differ. 2,802 lists have passed on eight pages, and later 2,282 more at other zooms.
> - Four mistakes were planted to see whether the tests notice them. One was not noticed, because the test pages lacked the one case in which the rule matters. Later it was not noticed again, because a change of the program had made the test compare complete pictures with complete pictures.
> - Putting the pieces together had been estimated at 0.6 ms and took 7.4. The drawing library sampled every point instead of copying lines, because of one switch that Chromium leaves off. With the switch on, and with wider pieces, a step of the wheel costs 1.2 to 1.7 ms instead of 3.8.
> - All of this was measured at a zoom of 100 per cent. At 75 per cent, the usual zoom on the laptop, no list is wrong either, but on two of nine pages the new picture is farther from Chromium's than the old one.

**Status.** 26 December 2026. The first of six steps stands on Linux: `cc` in one thread, with the same sources that run on the laptop, and with two known differences at 75 per cent (section 8). The program also starts on the system itself, in a simulator. All times in this report were measured on a build computer with 32 cores while other programs were running there. Nothing of it has been measured on the laptop yet. The engine is Chromium 122, without the security fixes that came later. Nobody signs in with it.

## 1. A page as pieces and a list

A web page becomes points in three stages. Blink calculates where everything lies. Then it writes down how to draw it, as a list of commands such as "this text here, this box there". Then a drawing library, Skia, plays the list and produces points. The third stage is the expensive one, and until now it was done for the whole window whenever anything in it changed.

`cc` comes between the second and the third stage. It has three ideas.

- **Layers.** Parts of the page that move as a whole get a layer each. On a page with a bar at the top that stands still, the bar is one layer, and the rest, which scrolls, is another.
- **Tiles.** A layer is cut into rectangles, and each is painted once into memory of its own. As long as its content does not change, it is never painted again, wherever it moves to.
- **Quads.** A picture of the window is a list of rectangles, each with a source: this part of that tile goes to this place. For our table and a window of 1280 by 800 points the list has 8 entries. One of them, as the program prints it: `{"kind":"tile", "to":[0,195,1265,254], "from":[0,1,1265,254]}`, each time left, top, width and height. So 254 rows of this tile, without its first one, go to row 195 of the window.

After one step of the wheel the list has the same entries with other places. No command of the page's list is played for it. Only when a new row of tiles comes into view, that row is painted.

The list goes to a second part of Chromium, `viz`, which follows it. In Chrome the graphics processor does this. For computers without one, `viz` has a painter that uses the processor, `SoftwareRenderer`, and the port uses this one.

```text
Blink          layout  ->  commands
cc             commands ->  tiles (kept)      only what is new
               tiles    ->  list of quads     for every picture
viz            quads    ->  the window        only where something changed
```

The second saving stands in the last line. If only a blinking cursor changes, there is no reason to put the whole window together. `cc` therefore sends a **damage rectangle** with each list: outside of it nothing differs from the picture before.

Both savings can fail in the same way. If a tile has changed and nobody noticed, the old tile is shown. If a place in the window has changed and the damage does not cover it, the old points stay. Somebody then sees a stripe or a box from a moment ago, sometimes, until something else paints over it. Such mistakes are hard to find by looking, so the project fixed its tests before the code was written.

## 2. The same as what?

The first test compares the new picture with the old painting of the same page. For the table, the scrolling areas, the animation, the canvas, the film and the form this works. The points agree, or differ by the rounding of a colour.

For the page with effects, 431 squares of 8 × 8 points differed clearly. Most of them were in one place:

![The same page painted by Blink alone, put together by cc and viz, and shown by a whole Chromium 139](_assets/f12-compositor-glass.png)

The pane in the upper left asks for frosted glass: what lies below it should appear blurred. The left picture is the painting that the system had until now. The edges below the pane are sharp. The middle picture comes from `cc`, and there they are blurred.

A comparison of two pictures says that they differ. It cannot say which one is right. For that a third is needed that is independent of both. A complete Chromium, version 139, showed the same page. In 413 of the 431 squares `cc` was nearer to it, and in 11 it was farther. The old painting had never drawn frosted glass, and nobody had seen it, because until that day there had been nothing to compare it with.

For the tests this has a consequence. "As before" is a good rule for a change that should change nothing. It is not the definition of right. So the rule now has a list of named exceptions, and each exception needs the third picture.

## 3. Is a part as good as the whole?

The second test concerns the savings themselves. A picture that was put together only inside its damage must be the same as one that was put together completely. Here both sides come from the same program, so the rule can be strict: no point differs.

The first form of the test took 200 random steps on each page. It scrolled, clicked, typed and changed the window's size. After each step it asked the program for the same picture again, completely this time, and compared.

This found real mistakes. `viz`'s painter expects lists in which some numbers have been corrected by another part of `viz`, the aggregator, which merges the windows of several programs. The port does not have that part. For example, an animated box with a blur changes points outside of its own rectangle, and the damage has to be enlarged for it. This correction is now done in one function of about 60 lines, `Pieces::Damage()`.

Then the test still found one or two differences in 200 steps, always at the edge of a layer that was being enlarged. The cause was in the test. After a picture `cc` gives back tiles of sizes that it no longer needs. While they are still there, it lays them under the new ones, and the edge of the layer is rounded a little differently. The second picture differed from the first because it was the second. Both were right.

The final form of the test asks a narrower question. Each list is drawn twice at the same moment:

```text
for each list that cc sends:
    draw it into the window, only inside the damage     as always
    draw it into a second picture, completely
    every point must be the same
    every point that differs from the window before
        must lie inside the damage that was announced
```

It is the same list with the same tiles, so nothing can change between the two. On seven pages that were about 2,250 lists, and not one point differed. The narrower question does not cover everything: a tile that should have been painted again and was not would be wrong in both pictures. For this the first form of the test is still there, with all tiles thrown away before the comparison, and there the differences at the enlarged edges have a limit in size and number.

## 4. A mistake that no test noticed

A test that finds nothing has two explanations: there is no mistake, or it cannot see one. To tell them apart, mistakes were planted.

| Planted mistake | Noticed on |
|---|---|
| the damage is one point too small on each side | all pages, in more than half of the lists |
| the changed part of a tile is one point too small | six of seven pages; on the seventh a script paints all the content |
| the picture to be completed is older than assumed (possible since a window has three pictures) | all eight pages |
| the rule for frosted glass is left out | **no page** |

The last row was the interesting one. Frosted glass reads the points below it out of the picture that is being made, blurs them, and writes them back. If only a part of the pane is painted, then outside of this part the picture still contains the pane itself from last time. The blur reads a few points beyond the edge of the part, and there it finds points that are blurred already. So the rule is: if a pane is touched at all, it has to be painted completely, and then every other pane that it touches as well.

The rule came from reading Chromium's sources. Without it, 1,100 lists on seven pages were still right. Either the rule was superfluous or the pages were too simple.

Two other places turned out to do parts of the same work. `cc` enlarges the damage if something *below* a pane has changed (`cc/trees/damage_tracker.cc`, line 499). And `viz`'s painter enlarges it for a pane that is touched (`components/viz/service/display/direct_renderer.cc`, line 907). But the painter goes through the panes once, from the front to the back.

From this one can construct the case that is left. Something *above* a pane changes, for example a small box in front of it. `cc` adds nothing, because the pane is not above the change. The painter reaches the pane and enlarges the damage to all of it. Now the damage touches a second pane that lies in front of the first. The painter has passed this one already, and paints only a part of it.

A page with exactly this arrangement was written: four panes that overlap in a row, with a small box in front of each. Without the rule 9 of 212 lists were wrong, and 55,526 points had changed outside of the announced damage. With the rule it was none.

Two hours later the same mistake was planted again, only to write down a fresh number. The program had been changed in between: a window has three pictures now, and a new one is painted into the oldest. The test ran on the same page with the same 80 steps, and found **nothing**. 0 of 212 lists were wrong.

The rule had not become superfluous. The test had become blunt. After each step it asks for complete pictures, to compare with. A complete picture says of itself that everything is new. So each of the two other pictures lacks everything, and whoever paints into it next has to paint it completely, whatever the damage says. From this moment on almost every list was painted completely twice, and the two were compared. They were equal, always.

The test now lets some steps pass without a complete picture, makes the three pictures equal after it, and counts how many lists were painted only in part. This number stands in each line of its output. The nine wrong lists were back. Without any planted mistake the sharp test has now seen 2,802 lists on eight pages. 541 of them were painted only in part, 290 of these into a picture that was older than the last one, and none was wrong.

> [!important]
> When a planted mistake is not noticed, the next question is in which situation it would matter. The answer is either a missing test or a rule that can be deleted. Both are worth more than another thousand random steps.

## 5. An estimate that was wrong by a factor of twelve

With the pictures right, the time was measured. A script turns the wheel 60 times by 60 points, down and up again, and reads the processor time of the program's first thread. For a window of 1,280 × 800 points and the page with the long table:

| ms for each picture | Page: layout, compare | Paint new tiles | Put together | Sum |
|---|---:|---:|---:|---:|
| Painting everything, as before | 1.7 | | 2.1 | 3.8 |
| `cc`, first form | 0.1 to 0.4 | 1.2 to 2.1 | 7.4 to 14 | 8.8 to 17 |

The first column is as hoped, and shows why the compositor exists. The third is not. The design had estimated 0.6 ms for it, with the reason "as fast as a copy". This was a sound argument: the tiles are opaque, they lie at whole points, they are shown in their own size. Putting them together *is* a copy of 1,024,000 points. At 7.4 ms, each point took 7 ns, which is time for more than twenty additions.

To find out where a program spends its time, one can stop it at regular moments and write down where it is. With a stop every 5 ms, three of four stops were in a function of Skia named `gather_8888`. It takes a group of calculated positions and fetches one point from memory for each. This is what a turned or an enlarged picture needs. A copy needs nothing of the kind.

Skia knows the difference. If a picture is drawn in its own size at whole points, it copies lines. But the test for this has a condition: the piece to be drawn must begin in the upper left corner of the picture that it is taken from. For a piece from the middle there is a second path with the same quality, and it is behind a switch in the source, `SK_DRAWBITMAPRECT_FAST_OFFSET` (`src/core/SkBitmapDevice.cpp`, line 490). Chromium does not set it.

Chromium's tiles overlap their neighbours by one point, so that nothing is missing at the edges when a layer is enlarged. The part that is shown therefore begins at the position 1,1 of each tile, except at the page's own edges. None of these parts begins in the corner. So the condition fails for nearly every tile, for a reason that has nothing to do with the tile's content.

With the switch on, putting together takes 0.8 ms, and all points are the same as before.

Why Chromium leaves it off is not written at that place. With a graphics processor this path is not used at all, and that may be the whole reason. This is a guess.

## 6. Why wide tiles are cheaper than square ones

The second column could be improved too. Tiles for the processor are 256 × 256 points in Chromium. In a window of 1,280 points five or six of them lie side by side. When a new row comes into view, each of them plays the part of the page's commands that touches it. A row of a table crosses all six. So its text is prepared six times, its background is set up six times, and each time all but a sixth of the points are cut away.

The same page with other sizes, on the first way down, 60 pictures:

| Tile | Tiles painted | Points painted | ms for each picture |
|---|---:|---:|---:|
| 256 × 256 | 75 | 4.92 million | 1.91 |
| 1920 × 128 | 31 | 5.08 million | 0.90 |
| 1920 × 256 | 15 | 4.92 million | 0.50 |
| 1920 × 512 | 8 | 5.24 million | 0.36 |

The first and the third row paint exactly the same points. The difference of 1.4 ms for each picture, 85 ms in all, is the price of playing the list 60 more times. In this program a tile is never wider than its layer, so the 1920 are an upper limit.

There is a disadvantage. On the page with several small scrolling areas, more is painted in advance that nobody may look at: 12.9 million points instead of 6.0, and 0.35 ms instead of 0.16 for each picture on the first way down. The larger size was still better in sum, and 256 lines were chosen as the height.

Square tiles are a sensible size where a graphics processor puts them together and several threads paint them side by side. When this program gets a painting thread of its own, and later perhaps the laptop's 3D engine, the size has to be measured again.

After both changes:

| ms for each picture | Before | With `cc` |
|---|---:|---:|
| long table | 3.8 | 1.2 to 1.7 |
| areas that scroll by themselves | 2.1 | 1.2 to 1.9 |
| a form with a scrolling page | 0.6 to 0.9 | 0.6 to 1.0 |
| blurred boxes and shadows | 12 | 10 to 12 |

The last two rows belong to the result. A small form costs so little to paint that keeping its pieces saves nothing. And for a page of blurred boxes the blur takes nearly all the time, and it is calculated again whenever its box moves.

## 7. Two explanations that sounded right

The cause of the slow copy was at first explained twice. `cc` states the place of a tile as fractions of its size. It was obvious, or seemed so, that a position such as 253 would come out of this as 252.99998, and that Skia would therefore not see whole points. So the first repair had two parts, the switch and a rounding of all positions, and the time went down to a tenth. Both explanations went into the commit's message.

When this text was being prepared, it needed the real number instead of "such as". A counter was added: of 1,310 positions on the long page, at a zoom of 100 per cent, none differed from a whole number, not by a millionth. A run without the rounding took the same time. The rounding was removed, and with it 40 lines and a false sentence in the design document.

The second case concerned the test. With `cc` the script counted 60 pictures for 60 steps of the wheel, and without it only 31. This looked like a mistake in the program's clock, which might have painted twice. In fact the script sent its next step as soon as the program had been quiet for 5 ms. A cheap picture was ready so early that the next step still arrived before the next picture was due, and two steps were shown as one. An expensive picture never left such a gap. The script now waits 20 ms, longer than the 16 ms between two pictures, and both ways make 60.

In both cases the explanation agreed with everything that was known, and a number that could have been counted in five minutes contradicted it. The cheap check came last because the explanation was so convincing.

## 8. A zoom that nobody had tested

All results above were measured at a zoom of 100 per cent. When the program first ran on the system itself, in a simulator, a script reported that 31,561 points of the screen were wrong after a window had been hidden and shown again. The window was right. To have it painted once more, the script had scrolled one point down and one up, and the page was not where it had been: 60, 60, 58.67. Blink rounds a scroll position to whole points of the *screen*, and the page was shown at 75 per cent. That is the usual zoom of a wide window in this system, and no test had ever used it.

So the tests were repeated at 75, 110 and 125 per cent. Drawing each list twice found nothing: 2,282 lists, 486 of them painted in part, none wrong. The comparison with a whole Chromium gave a less pleasant answer. At 75 per cent the picture made of pieces is nearer to Chromium than the earlier painting on the pages with effects, frosted glass and scaled pictures, and *farther* from it on two others.

| Page at 75 per cent | squares that differ | earlier painting, distance | with `cc`, distance |
|---|---|---|---|
| frosted glass | 2,048 | 19.6 | 1.6 |
| effects | 178 | 14.7 | 3.1 |
| a moving box | 42 | 7.5 | 10.4 |
| a small film with round corners | 14 | 0.0 | 3.8 |

The box that moves shows what 100 per cent had hidden. When its right edge covers three quarters of a point, that point should have 0.75 of the box's colour. It has 0.57. For 0.55 it has 0.31. Both are close to the square of the right value, so the edge is taken into account twice. The list of quads says where. `cc` paints the box into its tile shifted by the same fraction, `"from":[0.75,45,90,45]`, so that the tile's points match the screen's. The last column of the tile is therefore pale already, and `SoftwareRenderer` smooths the edge of the quad again. Why the left edge is right is not explained yet. The same column is too pale at 100 per cent as soon as the box stands between two points. The judge had not reported it, because it compared means over all squares, and the other squares had improved.

At 100 per cent many things are exact by accident: a film shown at half its size, a box on whole points. A comparison should therefore also run at a scale at which nothing comes out even.

## 9. What is still open

- **The laptop.** Its processor and its caches are different, and the price of a copy depends on both. The rule for it was fixed before the first run: at most 70 per cent of today's processor time for a scroll step, or the step has not succeeded.
- **A script that calculates still stops everything.** Everything runs in one thread. Chromium scrolls a page while its scripts are busy, because `cc` has a thread of its own. This is the third step, and the main reason for the project.
- **Films** still pass through the page's picture. In the fourth step they get a picture of their own, which the display engine reads directly.
- **The 3D engine** could put the pieces together. For opaque tiles this is a copy, and the processor now needs 0.8 ms for it, so the engine will have to show that it is worth being awake.
- **The two pages at 75 per cent.** For the film the fourth step should remove the difference, because films are then no longer painted into tiles. The pale column stays as long as `SoftwareRenderer` is used unchanged.
- **Tiles that are given back too early** are a kind of mistake that can only happen with several threads or with the engine. No test for it exists yet.

## 10. What holds elsewhere

- A partial repaint can be tested against a full one inside the program, with the same input and at the same moment. This needs no reference pictures, allows a tolerance of zero, and fits any program that keeps what it has painted.
- A test loses its strength without a sign, because it goes on passing. A planted mistake shows it, if it is planted again after each larger change. So does a count of how often the interesting case occurred.
- A comparison with the previous version finds changes. Whether a change is an improvement needs a judge that shares no code with either side.
- An estimate such as "as fast as a copy" contains an assumption about somebody else's code. It is useful to write the estimate down before measuring, because only then a result such as 7.4 ms is recognized as wrong and not accepted as the price of the method.
- Dividing work into equal squares is not neutral. If each piece has to go through a common list, the number of pieces costs time beside their size.

The code is in `book/kern/devloop/user/browser/blink`: `tree.cc` for `cc`'s layers, settings and memory, `pieces.cc` for the painter, the damage and the double drawing. The switch in Skia is set by `changes.py` beside `engine.sh`. The design, the tests and the planted mistakes are in the ticket F12-COMPOSITOR.
