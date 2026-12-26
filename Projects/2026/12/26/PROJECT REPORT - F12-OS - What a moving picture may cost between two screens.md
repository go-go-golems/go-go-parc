---
title: "F12-OS: What a moving picture may cost between two screens"
aliases:
  - F12-OS passages
  - Transitions between text and desk
  - The price of a reading in a full-screen shader
tags:
  - project
  - operating-systems
  - graphics
  - gpu
  - shaders
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a moving picture may cost between two screens

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. Its largest kernel, Glimmung, has two faces: a text screen, where the kernel writes its log and takes typed lines, and a desk with windows, drawn by a browser engine. Two keys change from one to the other. This report describes how that change became a moving picture of a third of a second, how the start of the system and its screensavers got pictures too, and what each of them costs.

The pictures are the smaller part. The larger one is a set of promises: a key never waits for a picture, the right screen is there afterwards whatever happens, the start does not get longer, and a resting screen costs nothing. The most useful result came from a failure. The first version of one picture took more than three times as long as planned, the explanation for it fitted all the numbers, and it was wrong.

> [!summary]
> - A transition is a function of the place on the screen and of the progress, without memory. So a missed picture does no harm to the next one, and turning round halfway needs no extra code.
> - The kernel owns the change, and a program only draws it. After 50 ms without a picture, or 500 ms in all, the kernel shows the new screen by itself. 100 double presses of the keys: the wrong screen 0 times.
> - First round on the laptop: 22 of 120 transitions without a missed frame. Second round: 119 of 120. The cause was one missing moment in the kernel and not the speed of drawing, as two kernels that differ in one line showed.
> - In a shader for the whole screen, what costs is waiting. Three readings of a picture that are sent together cost little more than one, and three in a row cost three times as much (section 11). Readings that lie far apart cost up to 30 times as much as readings of neighbours.
> - The start shows what the kernel knows: each service, what it waits for, when it is ready. There is no bar, because nobody knows how much is left.
> - Two of the new screensavers take less power than the desk that they cover. That says something about the desk.

**Status.** 26 December 2026. Three transitions, one picture for the start and three new screensavers run on the laptop. The transitions meet their rule. All measurements come from one laptop in one night, with the graphics engine at 200 MHz. What is open is listed in section 9. Section 11 was added at midday and extended in the afternoon: there are twenty transitions now, all of them have run on the laptop, and the measurement of the twenty corrected the prices of section 6. The gain from another order of the instructions was foretold first and measured later that afternoon.

## 1. The task

The laptop's panel shows 1920 × 1200 points, 60 times a second. Without a transition, one frame has the text and the next one the desk. The laptop's owner asked for something to look at in between, and for the start, and for the screensaver.

The rules were written before any code:

| | Rule |
|---|---|
| Smooth | 19 of 20 transitions of each kind miss no frame, and the first picture is there at most 50 ms after the key |
| Right | after 100 double presses at different times, the screen that was chosen is there |
| Exact | the first picture is point for point the old screen, the last one the new screen |
| Start | the times to the desk, with and without a picture, overlap in three starts each |
| Watts | a screensaver takes at most 0.5 W more of the processor's package than the desk |

A person knows what they want when they press the keys. So the keyboard belongs to the new screen at once. Only what the panel shows takes 0.3 to 0.42 s to follow.

## 2. A picture as a function

A transition is written as a function. It gets the place of a point and the progress s, from 0 for the old screen to 1 for the new one, and gives a colour. The simplest one is a fade:

```text
colour(x, y, s) = old(x, y) · (1 − s) + new(x, y) · s
```

The graphics engine is built for this. It runs a small program, a **shader**, for every point of a picture, on many points at the same time. The function does not know which picture came before. This has two consequences:

- If a picture is missed, the next one is still right, because it is calculated from s alone.
- If the person presses the keys again halfway, s runs back. Nothing else is needed.

In a fade all points do the same at the same moment. The transition *Letters* gives each cell of 8 × 10 points, the size of a character, a delay of its own:

```text
delay = 0.82 · distance from the pointer + 0.18 · chance
own   = limit((s − 0.5 · delay) / 0.5)        limit: not below 0, not above 1
```

At s = 0 every cell has 0, and at s = 1 every cell has 1, whatever its delay is. This is what makes the first and the last picture exact. In between, a cell shows characters. To let the text become the desk, a dark piece of the desk needs a character with much ink, and a pale one a character with little. The 95 characters of the system's own font were counted and sorted by their set dots, and the average colour of each piece of the desk chooses among them.

![The transition Letters at 45 per cent, from the text to the desk. Drawn by a browser from the same definition that the laptop uses.](_assets/f12-passage-letters.jpg)

*Growth* takes its delays from a net of lines, the borders between scattered points. The lines come first, and the areas between them close. *Beam* presses the old screen together to a bright line and opens the new one from it.

![A part of the transition Growth at 45 per cent](_assets/f12-passage-growth.jpg)

One definition in JavaScript is translated three times: into instructions for the laptop's graphics engine, into GLSL for a browser, and into ordinary JavaScript for tests. The page on which the owner chooses therefore shows the real transitions. The translation is also a second opinion, and it was needed: a test found that the engine's version of *Beam* subtracted a colour's red part from its green and blue. In the browser's version it was right. Whoever had judged by the page would have found nothing wrong.

## 3. The kernel does not trust the picture

The drawing is done by a service, a program of its own, which owns the graphics engine. A program can hang, crash or be replaced at any moment. If the change of the screen depended on it, a mistake in a decoration could lock a person out of their desk.

So the kernel makes the change, and lends the panel for a short time:

```text
the keys are pressed
    the keyboard belongs to the new screen
    is a drawing program ready, and does the panel show one of the two screens?
        no:  show the new screen; done
        yes: hold the panel, and ask the program for pictures
             first limit: 50 ms from now
             last limit: 500 ms from now

at each turn of the kernel's loop
    a limit has passed, or the program has ended, or it says "over",
    or something else needs the panel:
        show the new screen, as it is now
```

Every way out ends with the same last step, and this step is the ordinary change that had been in use before. The program cannot make it wrong, only late, and at most half a second late.

The program needs to read both screens. The kernel copies them for it once, when the keys have been pressed, into memory from which only this program reads. Only the program that came with the kernel may ask for this, not one that somebody has sent to the machine later. Otherwise a transition would be a way to read what is on the screen.

A test with the kernel's own files and an imitation of the display ran 602 changes, with programs that are in time, too slow, give up, end in the middle or leave a copy behind that never finishes. Then four mistakes were put into the kernel on purpose. The test found three. The fourth was invisible, because the imitated slow program was so slow that it never got a picture onto the panel. After a change of the test it is found within three rounds.

## 4. The first round

A frame lasts 16.7 ms. The plan had calculated 7.4 ms for a picture of *Letters*. The laptop measured 24.4.

| Transition | Without a missed frame, of 20 to the desk and 20 to the text | Drawing one picture |
|---|---|---|
| *Beam* | 9 and 8 | 8.2 ms, at most 13.1 |
| *Growth* | 4 and 1 | not noted |
| *Letters* | 0 and 0 | 24.4 ms |

The other rules were met at the first try: 0 of 100 at the wrong screen, and 0 wrong points of 145,920 at both ends.

There were two different failures here. *Letters* could not be in time at all. But *Beam* was drawn in time, even at its slowest, and still missed frames.

The reason for *Beam* was found by reading. A picture that is finished before the display has taken the previous one has to wait for the next frame. The kernel sleeps when it has nothing to do, and each part of it names the moment at which it wants to be woken. This part named only the end of the transition. The beginning of the next frame was not among its moments, so the kernel woke for it only if something else happened to wake it.

## 5. An explanation that fitted, and was wrong

For *Letters* the question was which part of the calculation had been too low. A test on a small screen, of 480 × 304 points, had given times without the display. The three programs have these sizes:

| Transition | Instructions for a point | Readings of a picture for a point | Small screen |
|---|---|---|---|
| *Beam* | 56 | 3 | 312 µs |
| *Growth* | 76 | 4 | 434 µs |
| *Letters* | 152 | 6 | 1,183 µs, with its preparation |

The calculation had used 0.002 clock cycles for an instruction. That is the price if none of the engine's 64 units ever waits: each one finishes eight points in a cycle. With nearly twice that price the three times were met within 6 per cent. There was a reason to believe it, too. In these programs nearly every instruction needs the result of the one before it and has to wait for it. The remaining difference on the large screen was put down to the size of the two pictures that were read, 9.2 MB each.

The second version of the programs did what this explanation asked for, and something more. Values that are equal for a whole cell went into small pictures of 238 × 118 points. A point now reads only the screen that it will show. And what does not change during a transition is drawn once.

| Transition | Instructions, before and after | Readings, before and after | One picture, before and after |
|---|---|---|---|
| *Beam* | 56, 50 | 3, 1 | 8.2 ms, **2.5 ms** |
| *Growth* | 76, 42 | 4, 3 | not noted, **4.9 ms** |
| *Letters* | 152, 50 | 6, 5 | 24.4 ms, **5.65 ms**; the first one 19.2 |

This refutes the explanation. The second *Beam* has 50 instructions, and on the small screen it takes 199 µs, where the high price for an instruction asks for 245. The three programs have nearly the same number of instructions now, and their times are 1 to 2.3. What they do not share is the number of readings.

The three numbers of the first round could not have shown this. Between the three programs, instructions and readings had grown together, so a price could be moved from one to the other, and the sum stayed the same.

> [!important]
> An explanation that meets all measurements is only worth something against another one that would not. The next thing to measure is the case for which the two say different numbers.

## 6. What a reading costs

With the calculated price for an instruction and a fitted one for a reading, five of the six small times are met within 6 per cent. The prices, in clock cycles of the engine:

| | For one point | For the whole screen at 200 MHz |
|---|---|---|
| to write a colour | 0.085 | 1.0 ms |
| to read a picture, when neighbours read neighbours | 0.08 | 0.9 ms |
| an instruction | 0.002 | 0.02 ms |

One reading costs as much as 40 instructions. For a program that fills the screen, the first question is therefore how often it looks at another picture.

> [!warning] Corrected in the afternoon of 26 December
> These prices describe three programs whose readings stand in a row. Twenty programs showed that adding up work is the wrong account, off by up to a factor of two. The explanation that section 5 refutes, "each instruction waits for the one before it", was right, and only the price that had been derived from it was wrong. See "What a unit does while it waits" in section 11.

This still does not explain the 24.4 ms of *Letters*: the prices give 10.7. The missing part was a preparation that seemed too small to matter. For each cell it needs the average colour of the piece of the old and of the new screen behind it, from 20 readings in each. That is 1.1 million readings, a tenth of what the visible picture needs. It takes 13.6 ms, and the first version drew it again for every frame.

The readings in it lie apart. Two neighbouring points of the small picture read places that are 8 points or 10 lines from each other. Each reading costs 2.4 cycles there, thirty times the ordinary price.

*Beam* shows the way from one price to the other, although nobody had planned that experiment. Its program is always the same, and it has one reading. While the old screen is pressed together, neighbouring points read places that lie further and further apart:

| Lines between two readings | Cycles for a point |
|---|---|
| 1 | 0.20 |
| 1.3 | 0.22 |
| 1.7 | 0.24 |
| 2.5 | 0.55 |
| 4.1 | 1.07 |
| 8.2 | 1.5 |

Up to 1.7 lines nothing much happens. The likely reason for the step after that: a reading between points mixes four neighbours, two in one line and two in the next. While rows of the screen come from places less than two lines apart, a row finds one of its lines, or both, where the row before has just read. From two lines on, every row needs lines that have not been read yet. Which of the engine's caches is involved cannot be seen from outside.

A test on a small picture does not show this price, because the whole picture is only 0.6 MB there. The size of the real picture belongs to the measurement.

## 7. The second round

| Transition | Without a missed frame, to the desk and to the text | First picture after the key, at most |
|---|---|---|
| *Beam* | 20 and 20 of 20 | 18.9 ms |
| *Growth* | 20 and 20 | 19.2 ms |
| *Letters* | 20 and 19 | 32.4 ms |

With a graphics engine that was asleep, the first picture came after 43 ms at most. The rule is met.

What had made them smooth could not be said from this round. The programs had become faster, and in the same step the kernel had learned to wake at the beginning of the next frame.

*Added on 26 December 2026, after a third run.* Two kernels with the same fast programs, which differ in this one line, gave the answer. The rule for judging had been fixed before: if the old line misses frames and the new one does not, the line was the cause.

| Without a missed frame, of 20 to the desk and 20 to the text | *Beam* | *Growth* | *Letters* | Together |
|---|---|---|---|---|
| slow programs, old line (first round) | 9 and 8 | 4 and 1 | 0 and 0 | 22 of 120 |
| fast programs, old line | 8 and 3 | 5 and 0 | 6 and 4 | 26 of 120 |
| fast programs, new line | 20 and 20 | 20 and 20 | 20 and 20 | 120 of 120 |

It was the kernel. Faster drawing alone brought next to nothing, because a finished picture was not handed over in time. *Letters* needed both changes: 24.4 ms do not fit into a frame, and 5.65 ms were not enough by themselves.

The one missed frame of the second round was again the kernel's: the picture was ready after 6.7 ms and reached the display 26.7 ms later. By reading, a gap was found. If the kernel looks just when a frame has begun, and the display has not yet taken the previous picture, it waited for the frame after this one. It looks again a tenth of a millisecond later now.

## 8. The start and the screensavers

### A start without a bar

A bar has to say which share of the start is over, and nobody knows it. What the kernel does know is when each of its services began, when it was ready, and which other one it waited for. The picture shows this. Every point is a service, and a thread grows to it from the one that it depends on. A point lights up when its service is ready. How far a thread is before that cannot be known, so it grows more and more slowly, and only "ready" lets it arrive.

![The picture of the start after 1.9 s, with the times of a real start. Drawn by a browser.](_assets/f12-start-threads.png)

To place 50 points without crossings takes longer than the start allows. Each kernel therefore does it for the next one, long after its own start.

| | The desk is there, ms after the order to change the kernel | The middle one |
|---|---|---|
| with the picture | 3521, 3618, 3631 | 3618 |
| with the text | 3577, 3587, 3600 | 3587 |

The two groups overlap, so the rule is met. Three starts of each kind can only show a large delay. The difference of 31 ms between the middle ones may be chance or not.

The record of this run held a sentence that could not be true. Twice the program said that its picture had ended because "a key was pressed", and nobody had been at the laptop. The program had seen that its picture was gone and that the desk was not there yet, and concluded the rest. In fact it had been the browser engine. When it begins, it passes on to the kernel whether the owner prefers the desk or the text, and the kernel took this as a wish to see the desk immediately. Two things follow from it. Passing on a preference and asking for a change need different words. And a program that writes down a reason should write what it has observed, not what it has concluded.

*Added on 26 December 2026.* The kernel now only notes the preference as long as the desk has no picture. In four starts after this repair the desk ended the picture each time. Before it, that was so in one of three.

The picture is seen only for the last 0.65 to 0.86 of 3.6 s, because its program waits for its turn behind most of the other services. It could begin a second earlier. Then the others would wait for it, and the rule for the start has to be measured again.

### Pictures that run for hours

For a transition of a third of a second, power does not matter. For a screensaver it is the main thing. The three new ones are drawn by the processor, and only what is new is drawn. *Questions* shows the services as points and lets a spark run when one asks another. *Sand* lets the letters of the log fall and pile up. *Embers* is a fire in the cells of the text screen.

| Picture | Processor's package, against the desk | Whole laptop, against the desk |
|---|---|---|
| the old one, a poster | +0.46 W | +0.70 W |
| *Questions* | −0.08 W | −0.11 W |
| *Sand* | −0.06 W | −0.10 W |
| *Embers* | +0.11 W | +0.09 W |

Each value is a mean over 20 s, between two readings of the desk that differ by 0.03 W at most.

Two of the pictures take less than the desk. This does not mean that drawing is free. The desk is a page in a browser engine, with clocks and tiles that change, and each change is laid out and painted. When a screensaver covers it, the kernel tells the engine that nobody sees its page. The value is the work of the picture minus this work of the desk. The two parts were not measured separately. For that, an empty screen with a covered desk is needed as a third case.

## 9. What is known, and what is not

- **Measured on the laptop:** four times 120 transitions; both ends point for point, on a small screen; 100 double presses; the watts of four screensavers for 20 s each, with the charger connected; ten starts.
- **Tested elsewhere:** 602 changes with the kernel's own code and an imitation of the display; the programs' translation for the engine against the one for the browser.
- **Fitted, not taken from a manual:** the price of a reading. On the small screen it holds within 6 per cent in five of six cases, on the large one within about a quarter.
- **Concluded:** why readings get expensive from a distance of two lines on.
- **Not known:** the watts of ten transitions a minute; the power of the graphics engine itself, so no screensaver uses it yet; whether scattered readings are cheaper from a picture that lies in tiles.
- **Repaired, with a likely cause:** the gap behind the one missed frame. The kernel with this repair missed none in 120, which fits and is no proof.

## 10. What holds elsewhere

- A decoration between two states should be a function of the progress and own nothing. Then it can be late, turned round, cut off or left out.
- Whoever is responsible for the right state at the end should not be the one who draws the way there. It takes two limits of time and one last step that is always the same.
- In a shader for a whole screen, count the readings before the instructions, and look at how far apart they lie. What stays the same is drawn once. What is the same for many points is calculated in a small picture.
- Three measurements that change everything together have one piece of information, not three.
- A saver of the screen is compared with what it covers. That comparison is a measurement of both.

The code is in `book/kern/devloop`: `kernel/passage.c` for the change and its limits, `js/passages/` for the transitions, one file each, `js/motion.js` for the language in which they are written, `js/savers.js` and `js/threads.js` for the other pictures. Section 23.12 of the book explains the prices, and its test takes them from the logs. The design and the records of both rounds are in the ticket F12-MOTION.

## 11. Twenty of them

*Added on 26 December 2026, midday.*

After the first three the laptop's owner asked for fifteen to twenty. Seventeen more were written. The first six of them went to the laptop with the old three, and the other eleven two hours later. Twenty are a different problem from one, because they share a program's memory, the size of a kernel and a store of names, and because a person has to choose among them.

![All twenty in the middle of their time, from the text to the desk. Drawn by the model of the shaders, not by the laptop.](_assets/f12-passages-twenty.jpg)

### The form that they share

Every one of them is `mix(old(g(p)), new(h(p)), m(p))`. The mask m says which side is seen at the point p, and g and h say from where each side is read. At progress 0 the mask is 0 and g changes nothing, at progress 1 the mask is 1 and h changes nothing. This form is taken from the book "Uncommon Math"; the formulas and the code are our own.

A movement is described forwards and has to be calculated backwards. In *Rain*, a line of letters at the height Y begins to fall at a time that depends on Y, and is `k τ²` lower after the time τ. The engine asks the other question: which line is at the height y now? Solved for τ this is a quadratic equation, so each point needs one root and no simulation. *Globe* needed a formula that is flat and round. A point is placed on a ball of the curvature k, and projected from the ball's far end back to a plane: `u = 2x / (1 + z)`, with `z = √(1 − k²x² − k²y²)`. With k = 0 this gives u = x exactly. The flat screen is a ball without curvature, and the two ends need no case of their own.

### Two pictures with one name

A transition may keep small pictures, for example a table that says for each cell when it changes. The player stored them under their names, for as long as it had the engine. *Growth* had one that was called `turns`, with 240 × 150 points, and *Flaps* had another `turns`, with 20 × 12 points.

As long as a person chose one transition and stayed with it, nothing could go wrong. With "another one each time, by chance", *Flaps* would have drawn with the table of *Growth*, but only if it came within the two seconds before the engine was given back. That is an error that nobody can repeat on purpose. It was found by reading, while the memory was being measured. The stored name now contains the name of the transition. The rule behind it: a store that outlives its first user needs the user in its key.

### Eight megabytes

The service that draws has 256 MB as a program, but its JavaScript has room for 8 MiB. After all nine had been prepared once, it needed 3.44 MB, and 6.4 MB at the highest point, with what waited to be collected. Twenty would have come close to the limit.

It was easy to name a culprit: beside each shader the assembler kept a list with one object for each instruction, which only the tests read. The first note said that this list was most of the memory. The measurement said 0.95 of 2.6 MB. It was still worth removing. A shader now keeps its bits, and makes the list again if somebody asks for it: 2.49 MB after nine, and between 3.0 and 3.5 MB with all twenty. The other half of the answer was not to read what is not needed. The service loads a list with names and sentences, and the file of a transition only when it is chosen. The files of all twenty take 31 KB in the kernel.

The page that shows all twenty as small pictures (below) still filled the 8 MiB in the simulator, with what waited to be collected. Then the kernel gives the program 8 MB more, and it goes on. On the laptop, with all twenty prepared and nothing left to collect, the service held 5.5 MB. It needed 3.2 of them. The other 2.4 MB were empty places: the interpreter cuts blocks of up to 4 KB into small places of one size, and a block goes back only when all of its places are empty. When the page's request failed, at most 6.4 of the 8 MiB were in use, so there was memory left, but not in one piece that was large enough. The first size stays as it is. In daily use the twenty fit, and a page that is looked at once in a while may cost 8 MB more.

| | needed after nine | for each one |
|---|---|---|
| with the lists | 3.44 MB | 0.29 MB |
| without | 2.49 MB | 0.18 MB |

### Does it flash?

A dark screen that becomes bright, dark and bright again is unpleasant, and dangerous for some people. One change of brightness between the text and the desk is the purpose. A second one is a fault. The Web Content Accessibility Guidelines 2.2 describe a flash as a pair of opposite changes of a tenth of the largest brightness. The check draws all 24 frames of each transition with a model, takes the mean luminance of the screen and of 360 fields, and has three limits: the whole screen goes back by less than 0.1; one frame brings at most 25 per cent of the way; fewer than a quarter of the fields flash more than once.

One of the three old ones broke the second limit, with 30 per cent in one frame. It lasts 360 instead of 300 ms now. For the eleven the limits had been fixed before, and all keep them. The limits did not find everything. A draft of *Rain* kept all three and still showed stripes of both sides over the whole screen, which moved. The mean of every field stayed where it was. It showed only when seven moments were drawn side by side and looked at.

### Seventy-four holes

*Shards* breaks the screen into the regions that are nearest to 44 places. For a piece that turns and shrinks, each point has to ask whether the place that it would show still belongs to the piece. The answer is a comparison of two squared distances. At progress 0 it has to be yes for every point.

Two tests said that it was. A model of the shaders in JavaScript had no wrong point. The laptop's own test uses 480 × 320 points, so that it is quick, and there the first nine had passed. Then a browser drew it at the size of the panel, and 74 of 2,304,000 points were missing, all far from the pointer.

The model calculates with 64 bits, the browser and the engine with 32. Near 1,870 two neighbouring numbers of 32 bits are 0.0001 apart. The shader calculates the same distance in two places, and if one ends up a step beside the other, the square of 400 changes by 0.1. The allowance had been 0.05. With 1, which is about a hundredth of a point there, the holes were gone for all three pointers that were tried. A first explanation, rounding in general, did not survive: 15,122 pairs calculated in 32 bits gave no wrong result as long as both were calculated in the same way. Which of the two places differs is not known.

A test has to be small enough to be run and large enough to show the fault. Errors of rounding grow with the distance, so a small picture is the wrong place to look for them.

The opposite happened soon after. *Focus* blurs both sides in a small picture and stretches it over the screen. The small picture was filled for 1920 × 1200 points and for no other size. At the size of the panel it was right; at 512 × 320 the blurred part stood in the upper left corner. The checks of the two ends could not see it, because there is no blur at the ends. It was seen on the page that the next section describes. A program that has only ever run at one size says nothing about the others.

### Choosing

Twenty names in a list say nothing. The service has a page where each transition plays small. Films of them would have been about 800 KB in a kernel of 6.4 MB, and the laptop's browser cannot use the 3D engine by itself. So the page asks for one picture after the other, and the engine draws it with the same program that will play on the large screen. A press plays the transition there, to the other side and back, and leaves the choice as it was. A tick says whether it may come by chance. What is stored is the list of those *without* a tick, so that a transition that comes with a later kernel takes part without being asked for.

The page's own test reported a success that was none. It asked for a transition to be played there and back, and it accepted an error in the simulator, because a simulator without a browser has no desk to go to. So it said "there and back: passed", and nothing had moved. The line in the log beside it told the truth. The test now brings a small desk of its own, one colour and two calls, and asks for both ways. A test that forgives a failure under a condition has to say in its result that the condition was met.

### What a unit does while it waits

All twenty ran on the laptop, ten times each, with the graphics engine at its lowest clock of 200 MHz. None of the 4,710 pictures missed its frame. The limit for a picture had been set at 6 ms, and nineteen kept it. *Shards* took 6.42.

The times did not agree with the prices of section 6. The sum of 0.085 cycles for a point, 0.002 for an instruction and 0.08 for a reading was right for *Growth*: 4.7 ms calculated, 4.9 measured. For *Glass* it was almost twice too high: 5.5 calculated, 2.94 measured. Both programs read three times for each point.

They differ in the order. *Growth* reads a small table that says where to look into the next one, and that one says which side of the transition to read. No reading can be sent before the previous one has returned. *Glass* bends red, green and blue by different amounts and reads the picture behind it once for each colour. The three places are known at the beginning, so the program sends all three readings and waits once.

The engine has 64 units. A unit holds seven threads, each with eight points, and changes to another thread when one has to wait. That hides a wait as long as one of the seven has something to do. A thread of *Growth* has 42 instructions, seven threads have 294, and the unit can start one in each cycle. But a single thread needs about 1,560 cycles from its beginning to its end. For most of the time all seven wait, and then the number of instructions does not matter any more. The time of a picture follows from the time of one thread alone:

```text
threads for the screen     2,304,000 points / 8          = 288,000
at the same time           64 units × 7                  = 448
one after the other        288,000 / 448                 = 643
a picture of Growth        643 × 1,560 cycles / 200 MHz  = 5.0 ms    measured 4.90
```

The time of one thread can be read from the program. The units of this generation do not check by themselves whether a value is ready. Each instruction carries a mark that says for which earlier one it waits, and the assembler has to write it. A short function goes through the list with these marks. A result is ready after 6.7 cycles, a reading after 373, and an instruction starts when what it waits for is ready. Two readings that were sent together are ready together.

The prices are fitted to the twenty times and come from no manual. An account with enough prices fits anything, so the test leaves one program out, fits the prices to the other nineteen, and foretells the missing one:

| Account | Prices | Foretold from the 19 others, off by | Worst |
|---|---|---|---|
| work: a point, an instruction, a reading | 3 | 17.4 % | *Glass*, +52 % |
| waiting: a thread, a result, a reading | 3 | 6.9 % | *Globe*, −23 % |
| waiting, and the bytes that a point needs | 4 | 5.2 % | *Globe*, −15 % |

By this account a unit starts an instruction in 19 to 72 of 100 cycles.

Section 5 had this explanation and gave it up. After the first round, "each instruction waits for the one before it" was the reason given for a price of 0.0036 cycles for an instruction. The second round refuted the price, and the reason was thrown away together with it. A reason and the number that was derived from it need separate tests. It took twenty programs to see that, and among them two that send their readings together, which nobody had written for this purpose.

### The same sums in another order

If waiting is what costs, a program becomes faster by its order, without doing less. The three readings of *Shards* have to stay in a row, because each place comes out of the previous reading. Beside them lay 451 cycles, mostly spent waiting for sums. In many places the program calculated something for the first of two candidates, step by step, and then the same for the second. Now both are calculated side by side. 247 cycles are left, and the program still has 131 instructions and three readings. Of 256,000 points, compared at seven moments, both ways and for two positions of the pointer, one differs, by less than one step of brightness.

Three attempts before that had tried to save a reading. The first sent the reading of the background early, together with another one. That saved a wait and needed 16 bytes for each point instead of 7.2, because many points now read a place that they did not need. By the calculation nothing was won. The two others reduced the bytes and made some points wrong.

The first draft of the new order would not have run at all. It had moved constants out of the program into the numbers that the driver brings with a picture. There were 26 of them then, and the driver brings 20. The model of the shaders, the browser and 220 tests accepted the program, because none of them has this limit. The simulator, which runs the engine's own instructions through the laptop's own driver, refused it. The limit is checked now where a transition is written, and the message names the transition and its numbers.

The two accounts disagree about the new version: 5.6 ms by waiting, and 6.8 by work, as before, since the work is the same. The rule was written down before the run: between 5.3 and 5.9 ms the account of waiting holds, and from 6.3 on it is refuted.

The laptop took 5.95 ms. The limit of 6 is kept, by 0.05. By the rule the account of waiting is neither confirmed nor refuted, because the time lies between the two bounds. The account of work is refuted: it gives two programs with the same work the same time, and the second one is 0.47 ms faster, or 7 per cent. Two transitions that were measured twice with the same number of instructions and readings differed by less than 1 per cent.

The forecast was 5.6 per cent too low. The account is off by 5.2 per cent on average, so this is an ordinary error of it, and the mistake was in the rule. Its bounds lay 5 per cent to each side of the forecast, closer than the forecast is good. A rule for a forecast has to start from the forecast's usual error. The gain itself was foretold as 0.66 ms and measured as 0.47, about two thirds.

### A translator that finds the order

What was done by hand for *Shards* can be done for every program, because the translator from JavaScript words to instructions knows which value is made of which. It noted the values in the order in which the words were written, and gave out registers and instructions in that order. *Growth* shows the cost. Its second reading needs nothing of the first one, but it stood behind the first instruction that waits for it. So the thread waited twice where one wait would do.

The translator now looks for a better order itself, by list scheduling. For each value it adds up the longest row of waits from there to the end of the program. Then it goes through time in cycles, and of all values whose needs are met it takes the one with the longest row. A value may overtake at most 128 others, and it may only begin if there is a register for it. If the registers do not suffice, the old order is used, so every program that could be translated before still can be. No sum is grouped in another way, because with 32 bits (a + b) + c is not always a + (b + c). Programs that write memory keep their order, because two names can mean the same place.

A comparison of points would have been the wrong test. The tool that had compared two versions of *Shards* works with the definition of a transition and never sees an instruction, so for this change it would always have reported that nothing differs. The programs have no loops, and that allows a proof. A second program goes through the finished bytes and notes for each register which sum lies in it: which operation, on which earlier sums. Equal sums get equal numbers in both programs, whatever registers they use. If the four colours at the end are the same sums, the pictures are equal in every bit for every input. This holds for all 38 programs of the twenty transitions, for a screensaver, and for 200 programs made by chance. To show that the check can fail, it exchanges neighbouring instructions: 7 of 41 pairs depend on each other, and exactly these 7 are reported. Mesa's assembler, an independent reading of the same bytes, agrees with every instruction.

Two measurements on the way were wrong or incomplete. The first comparison of the time that translation takes gave a ratio of 1.00 for each of twenty transitions, which no measurement does. Both sides had used the same translator through a table that they shared. The corrected one gave 1.27, and it showed something older: every program had been translated twice, the first time only to learn whether it returns a colour or one number. The first pass now stops as soon as that is known, and with sorting included the translation takes 0.79 of its former time.

By the account of waiting, all twenty transitions together should take 9.6 ms less, and three of them more than a millisecond each. The rule for judging it was written before the run, and with the lesson of the previous section: from 0.6 of the foretold gain on the account is a good guide for the order, up to 0.3 it is refuted, and these bounds lie three usual errors of the account apart.

The laptop drew every transition in both orders, in turn, in one run:

| | Won by calculation | As written | In the new order | Won |
|---|---|---|---|---|
| *Arcs* | 1.74 ms | 4.61 ms | 3.09 ms | 1.51 ms |
| *Screens* | 1.37 | 3.93 | 2.78 | 1.15 |
| *Growth* | 1.33 | 4.90 | 3.71 | 1.19 |
| all twenty together | 9.6 | 81.1 | 72.8 | 8.3 |

0.87 of the foretold gain came, so the account holds as a guide for the order. None became slower, and the checksums of 17,160 pieces of the pictures, 64 KiB each, are the same in both orders. For a single transition the foretold gain is off by 0.12 ms (the root of the mean square). It can tell a gain of a millisecond from one of a tenth, and not a tenth from three tenths. The discount of a third, which *Shards* had suggested, was too large. It had been one case.

### What the forecast did not contain

The largest gain was in no forecast. *Letters* needs the average colour of each of its 28,084 cells, on both sides, and makes them in a small picture before its first large one. Each average is made of 20 readings, and the program had them in a loop, so each reading waited for the previous one. With its small pictures *Letters* took 20.0 ms as written and 10.2 in the new order. The account of waiting gives these small pictures 0.8 ms. They had taken 14.3, and take 5.0 now.

The account was fitted to programs that read neighbouring places. The averages read places that are spread over all 1,200 lines of two pictures, 18 MB together, and there a reading costs far more than its wait. The gain shows that this extra cost depends on the order as well. One possible reason lies in the caches. Four readings that follow each other in the loop need the same two lines. As long as each of them waits, the other 447 threads of the engine read elsewhere in between, and what they bring may replace these lines. When the readings are sent together, the lines are still there. This has not been tested, and it does not explain everything: *Blocks* makes its averages with the same pattern and won an eighth.

These small pictures are drawn once in each transition, in its first picture. They do not depend on the windows of the desk, because the kernel hands over two complete pictures of the screen. The gain therefore shortens the time from the key to the first change: for *Letters* from 29.8 to 21.3 ms. It also ended the violation of a limit that nobody had noticed. The design allows the first picture 19 ms of the engine. The test only judged the 50 ms from the key on.

### Two mistakes in the script, and one in a sum

The script that judges the rules ended twice on the laptop without a measurement. It stopped a service and began it again in one line. The kernel accepted the second request while the service was still ending, reported success, and then ended both. This was repaired by waiting for each state. Behind it was a second mistake: the script looked for the numbers in the answer of the test, but a test writes them into the kernel's log. The script had been reviewed by reading and had never run against a kernel. One run in the simulator takes two minutes and would have shown both.

The time to prepare "all twenty" fell from 245 to 198 ms. In both lists *Shards* has 2.0 ms, although it takes longer than any other in the simulator, 85 ms. The service chooses a transition by chance when it begins and prepares it at once, and very likely this was *Shards* both times, which happens in one of twenty cases. The comparison is valid for the nineteen others. If chance had chosen two different ones, the sums would have differed by some 35 ms for no other reason, and the result would have looked equally plausible. A sum over a fixed list should check that each entry was measured under the same conditions.

### What holds, and what is open

- **Measured on the laptop for all twenty:** both ends, point for point, on the small screen; no missed picture among 4,710; the first picture 13 to 30 ms after the call; 2.5 to 5.7 ms of the engine for a picture at 200 MHz, and 6.42 for the first version of *Shards*. With the translator's own order 2.5 to 6.0 ms, again no missed picture among 4,710, and the first picture after 13 to 21 ms.
- **Measured for its second version:** 5.95 ms, with 1 of 239 pictures missed. So all twenty keep the limit. The forecast had been 5.6.
- **Decided in part:** the account of waiting is a good guide for the order of a program that reads neighbouring places. For the time of a single program it is off by 5 per cent, and for scattered readings it does not hold.
- **Foretold, then measured:** what the translator's own order wins, 9.6 ms by calculation and 8.3 on the laptop, of 81.1 for all twenty together. That both orders give the same colours is proved from the bytes, and the checksums on the laptop agree.
- **A guess:** why averages from scattered places became almost three times as fast in the new order.
- **Not explained:** on a small picture of 480 × 320 points the account of waiting is 8 to 26 per cent too low, with the right order. For *Globe* it is 15 per cent too low on the large screen as well. At a higher clock the prices will be different, because the memory does not become faster with the engine.
- **Not judged:** whether they are pleasant on the laptop's own screen. Its owner has seen the first nine in a browser, and has not looked at all twenty yet.
- **Elsewhere:** a set of small programs that share one store, one memory and one name space needs the tests of a set, and not twenty tests of one. Most errors of this round lay between two of them, between two places in one, or between two sizes of the screen.
