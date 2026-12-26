---
title: "F12-OS: What a moving picture costs when nobody looks at it"
aliases:
  - F12-SAVER report
  - A screensaver that paints only what has changed
  - Damage tracking and buffer age in Glimmung
tags:
  - project
  - operating-systems
  - graphics
  - power-management
  - damage-tracking
  - rapl
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a moving picture costs when nobody looks at it

On the morning of 25 December 2026 a Framework Laptop 12 lay on a table, and nobody touched it. A program read the processor's energy counters and wrote down 19.4 W for a laptop at rest. The laptop was not at rest. Ten seconds before the first reading its screensaver had begun, a poster with turning rays and a running figure. The processor painted this poster, all 2,304,000 points of it, twenty times a second.

It runs Glimmung, a small kernel written to explain this machine's hardware. This report describes how its screensaver became cheap. Measured at noon that day, it added 3.1 W to what the whole laptop took. An hour and a half later it added 1.0 W, with the same poster at the same twenty pictures a second. Most of the report is about the one idea that did this, about a trap behind it, and about how the result was checked. The rest is about three ideas that did not help or were not tried, because they say as much about where the energy goes.

> [!summary]
> - Two thirds of the work painted what was already there. Now what stands still is painted once, the turning rays are repaired only where an edge has passed, and what repeats is painted once for each of its positions. A picture went from 108 to 27 million instructions, and on the laptop from 8.85 ms to 2.30 ms.
> - A screen has several pictures that take turns, and the hidden one that is filled next lacks more than the newest change. The kernel keeps a list for each picture of what it lacks. Without that, the changed places would flicker.
> - The watts followed the time: the processor's package takes 0.6 W more with the poster instead of 2.6 W, the whole laptop 1.0 W instead of 3.1 W.
> - Asking the processor for a lower speed changed nothing. Only one of the eight processors had asked.
> - The 3D engine draws nothing of this poster. The comparison is designed and its rule is written down, but it has not been made. At most 0.6 W is left to win.

**Status.** 26 December 2026. The cheaper screensaver has been in every kernel since noon of 25 December, and the laptop's owner has looked at it and accepted it. Two pieces of code around it wait: the low speed is corrected but has not been measured again and is off, and a second plane of the display engine has only run against an imitation. The rule for the energy is met by the numbers so far, but the measurement did not have the form that the rule demands (section 6).

## 1. The poster, and what it cost at first

After five minutes without a key the laptop shows the poster. It has a title in thick letters, 24 turning rays, a disc with the last sixty seconds, a bar with a few numbers about the machine, and a figure that runs faster when the processor has more to do. A service called `saver`, written in JavaScript, says what the shapes are. Code in C, the *brush*, fills them: it calculates for each point how much of it a shape covers, and mixes the colours at the edges.

The kernel then copies the finished picture into a piece of memory that the display engine reads. The brush never paints there directly. Mixing colours means reading them first, and that memory is not cached, so each read would be slow.

The first version was built on the evening of 24 December. One of its mistakes was found the same day. The dark outline around the letters had been made of several hundred small discs, and a picture took 29.6 to 36.2 ms in a simulator at 1280 × 800. An outline can also be calculated as one shape, by moving the edge of the letter to the side. That has a tenth of the edges, and a picture took 12.0 to 12.4 ms there.

On the laptop's own panel, 1920 × 1200 points, the processor was then busy for 24.3 % of the time while the poster ran. Nobody asked what that meant in watts until the next morning, when it was noticed by accident.

| When | What was measured | Result |
|---|---|---|
| run 33, generation 9, 07:16 | the laptop "at rest", in truth with the poster | 19.4 W, the first processor awake for 29 % of the time |
| run 33, later | the share of each service, over 20 s | `saver` 19.6 % of one processor, all others together 2.8 % |
| run 33, generation 10, 07:54 | the laptop without the poster | 15.8 W |
| run 34, generation 0, 08:11 | both states of one kernel, one after the other | 2.9 W more for the laptop, 2.2 W for the processor's package |

*The third row had led to a first estimate of 3.7 W, the difference between two kernels. It was too large. Only the fourth row compares like with like.*

The *package* is the processor's chip with everything on it. It counts its own energy, and the laptop's charging circuit reports the power of the whole machine. Both numbers appear throughout this report.

The first remedy was not to paint less but to paint more seldom: twenty pictures a second for one minute, then one a second. The owner saw it an hour later and asked why the animation was so slow. That was a fair question while the charger was plugged in, so since then the poster becomes slow only on the battery. This remedy saves energy by showing less. The question of the ticket was whether the same poster could be had for less.

## 2. Rules before the code

A proper measurement was made at 11:37, on the battery. Each state had 5 s to settle and was then measured for 12 s:

| State | One processor | Package | Laptop |
|---|---:|---:|---:|
| nothing | | 6.78 W | 20.34 W |
| the poster on the panel | 17.7 % | 9.37 W | 23.44 W |
| the poster on panel and monitor | 35.7 % | 11.71 W | 26.57 W |
| nothing again | | 7.03 W | 20.74 W |

*Run 36, generation 0. A monitor was connected and lit in all four rows.*

17.7 % of a processor at twenty pictures a second are 8.85 ms for each picture. Compared with the reading before it, the poster added 2.6 W to the package and 3.1 W to the laptop. Compared with the mean of the readings before and after, it is 2.5 and 2.9 W. The records use the first form, and so does this report.

Before any code was changed, the guide of the ticket fixed five rules:

| Rule | What has to hold |
|---|---|
| S1, the same picture | old and new program run for 1,200 pictures with the same clock and the same numbers; no point may differ by more than 8 of 255 in any colour |
| S2, all of it arrives | the display engine's checksum is the same whether a picture is shown in parts or as a whole |
| S3, the time | at most 3 ms a picture after the first step, at most 2 ms after the second |
| S4, the energy | at most 0.8 W more in the package, measured without, with, and without the poster, as in the table above |
| S5, the eye | the owner sees no difference |

S1 is the one that made the work possible. "The same poster, but cheaper" can only be tested if somebody has said beforehand what "the same" means.

## 3. Where 8.85 ms went

A small program ran the real service on another computer, with the real interpreter and the real brush. Its clock moved only when the service slept, so two versions of the service could be given exactly the same moments. That computer was busy with other work and slower than the laptop, so only shares were taken from it:

| Part | Share of the painting | How often it changes |
|---|---:|---|
| the title, 24 shapes | 32 % | never |
| the rays | 29 % | in every picture, but only along their edges |
| the disc with its rings | 16 % | twice a second at most, in parts |
| the ground in one colour | 8 % | never |
| the figure, 36 shapes | 8 % | in every picture |
| the bar and its numbers | 7 % | once a second |

*Measured on the development machine, with the first brush. The poster had 183 shapes in all; the brush took 90 % of the time and the script 10 %.*

Two thirds of the work painted what was there before. The rays are the interesting part, because they do change in every picture. They turn by 0.15 degrees. At 1,000 points from the centre that moves an edge by 2.6 points. All 48 edges together pass over some 76,000 points between two pictures, 3 % of the screen, by calculation. The rest of the ground keeps its colour.

![](_assets/f12-saver-what-changes.png)

*Left: a picture of the poster. Right: the same picture, pale, and in blue every piece of 16 points in which at least one point differs from the picture before. In this pair 3.3 % of the points differ, and 11.7 % of the pieces contain one. Painted for this report on the development machine; the bar at the bottom is cut off.*

## 4. Three layers, and a repaired ground

The poster is now a *scene* of three layers, from below to above.

1. **The ground** is one colour and the rays.
2. **What stands still** is the title, the disc and the bar. It is painted once into memory of its own. Each point there has a fourth byte that says how much of the ground it hides. When a number changes, only its own rectangle is painted again.
3. **What moves** is the figure, the stars beside it, and the star that goes around the disc.

For the ground the program needs to know which points can have changed. A point of a turning shape changes only if an edge has passed over it. Between two pictures an edge has two end points in the old position and two in the new one. The smallest convex shape around these four covers everything that the edge can have touched. So for each row of points the brush looks for the stretch in which this shape cuts the row, adds one point on each side for the smooth edge, and calculates the ground anew there and nowhere else.

```text
for each edge of the rays:
    hull := the convex shape around its 2 old and 2 new end points
    for each row that the hull touches:
        note the stretch from its leftmost to its rightmost point

for each row:
    for each noted stretch:
        calculate the ground, from the new position alone
        lay the still layer over it
```

*The method, simplified from `paint_ground` and `sweep` in `js/paint.c`.*

"From the new position alone" matters. If the brush had corrected the old colour by a difference, small rounding errors would add up over thousands of pictures. Here each point is calculated afresh or left alone, so nothing accumulates.

The figure's shoes, arms and hands repeat with each step. A step was divided into 64 positions, so that no part is more than 2 points from its exact place. Each position is painted once, when it is first needed, and kept. Afterwards it is laid over the picture without calculating any edges.

In the program the scene looks like this:

```js
const poster = scene(screen.canvas())
  .ground(LILAC)
  .turning(rays, LIME, (t) => matrix(t))
  .still("title", { box: [80, 80, 1040, 450], paint: letters })
  .still("clock", { box: [70, 1100, 300, 60], when: time, paint: digits })
  .moving("legs", { same: () => step, box: LEGS, paint: legs });
while (poster.show()) await sleep(50);
```

*Shortened from the head of `js/scene.js` and the ticket's guide.*

`when` is a function whose value changes when a part has to be painted again. `same` says which of the repeating positions is due. The author of a picture says these two things, and the scene derives everything else from them. The file knows nothing about this particular poster.

Together with the scene the brush itself was replaced. The old one sorted the crossings of every row; the new one adds up exact areas and sorts nothing. The two changes reached the laptop in one kernel, so **their separate gains on the laptop are not known**. On the development machine the whole went from 108 to 27 million instructions for a picture, 26.3 million of them for the parts in this list:

- the rays: 13.4 million, half of what is left;
- the figure: 5.9 million, 22 %;
- everything else: 7.0 million.

## 5. The trap: a hidden picture is older than it seems

When only a small part of the picture is new, it would be a waste to copy all of it. A copy of the whole screen costs about 1 ms, which mattered little beside 8.85 ms and matters a good deal beside 2.

So the brush leaves **marks**. For each row there is one bit for every 16 points, and the brush sets it when it writes there. Sixteen points are 64 bytes, one line of the processor's cache and one of the buffers through which it writes to the screen's memory. A smaller unit would save nothing. For the whole panel the marks need 19,200 bytes. In 1,200 pictures on the development machine, 18 % of these pieces were marked on average. That is more than the 11.7 % in the figure, because the brush marks what it has painted, and some of what it paints turns out equal to what was there.

A list of rectangles would be the usual way. For a desk with a few windows it is shorter, and the kernel accepts one too. The rays, however, leave up to two dozen short stretches in each of more than a thousand rows.

The kernel then copies what is marked. The question is where to. It has several pictures. The display engine reads one of them, the kernel fills another that nobody sees, and then tells the engine to change over at the next frame. The hidden picture was last filled two or more changes ago. It lacks the newest change, and the ones before it as well:

| Change | Painted since the last one | Goes into picture | Which was last filled | So it lacks |
|---:|---|:---:|---|---|
| 1, 2, 3 | everything, then A, then B | 0, 1, 2 | never | everything |
| 4 | C | 0 | at change 1 | A, B and C |
| 5 | D | 1 | at change 2 | B, C and D |

*With three pictures that take turns, from section 4.4 of the project's book.*

A kernel that copied only C at change 4 would show a poster without A and B. One change later they would be there again. The screen would flicker, just in the places where something moves.

The remedy is one set of marks for each picture, of what *it* lacks. New marks are added to all sets, and only the set of the picture that is being filled is emptied:

```c
int marks_add(struct marks *m, u64 *bits) {
    u32 n = marks_words(m->width, m->height);
    u64 any = 0;
    for (u32 i = 0; i < n; i++) {
        /* the program can write there too: so each word is read once */
        u64 v = bits ? *(volatile u64 *)&bits[i] : ~0ULL;
        if (!v) continue;
        any = 1;
        if (bits) bits[i] = 0;
        for (int k = 0; k < MARKS_PICTURES; k++) m->lacks[k][i] |= v;
    }
    return any || !n;
}
```

*From `kernel/marks.c`.*

The comment in the loop points to a second concern. The marks lie in memory that belongs to the program, and the program can write there while the kernel reads. So the kernel reads each word once, and uses it for nothing but the choice of lines to copy. No length and no address comes from there. A program that marks too little shows an old picture of its own, and does no other harm.

## 6. What the laptop said

The new kernel ran at 12:35, one hour after the measurement of section 2.

| | Before | After |
|---|---:|---:|
| a picture on the panel, painting and showing | 8.85 ms, the mean | 2.30 ms, the middle one of 200 |
| the slowest of these 200 | not measured | 16.01 ms |
| the share of `saver`, poster on both screens | 35.7 % (run 36); 52 % (run 34) | 8 % |
| the first processor's work altogether, both screens | 60 % (run 34) | 14 % |
| the same without the poster | 6 % (run 34) | 4 % |

*After: run 40, generation 1. The two older runs disagree about the share of the same service, 52 and 35.7 %. The reason was not looked for, so a comparison with run 34 alone could make the gain look larger than it is.*

**S1 and S2 passed.** In 1,200 pictures, at two sizes, no point differed by more than 3 of 255. On the laptop 60 pictures were shown in parts and then as a whole, and the display engine's checksum was the same all 60 times.

**S3 was missed.** The aim was 2 ms, and it took 2.30. The aim was left as it stood. The estimate from the counted instructions had been 2.2 ms, much better than any time taken in the simulator. The 16.01 ms are probably one of the first pictures of a minute, in which the figure's positions are painted for the first time. That is a guess.

**S5 passed, with one remark.** The new brush counts an area twice where the outline of a stroke overlaps itself. The inner curve of the title's letter G is therefore a little harder than before. Between the two brushes 8,165 points of a picture differ by more than 8 of 255. S1 does not see this, because for S1 the old program was given the new brush too. The owner looked at the G and accepted it.

**S4** came a little later, at 13:15:

![](_assets/f12-saver-watts.png)

*Each bar is the reading with the poster less the reading before it. Runs 36, 42 and 50. The three runs differ in more than the program: battery or charger, monitor or not, and how deeply the machine rests between two pictures.*

| | Package | Laptop |
|---|---:|---:|
| run 36, everything painted, on the battery | +2.6 W | +3.1 W |
| run 42, generation 4, only what changes, on the charger | +0.6 W | +0.9 to 1.0 W |
| run 50, 26 December, the memory may sleep between two bursts of the display | +0.5 W | +0.8 W |

The limit was 0.8 W for the package, and 0.6 W is below it. The rule also asked for a reading without the poster afterwards, and for the battery. Both are missing in run 42, and run 50 has no reading afterwards either. So the rule counts as open, although nothing suggests that it would fail.

These numbers allow one more check. The guide had assumed that the watts follow the time in which the processor works. Before, the package took 2.5 W more for 177 ms of work in each second, which are 13.9 J for a second of work. Afterwards it took 0.63 W more for 46 ms, which are 13.7 J. The two agree, so the assumption was good enough for this program. It is no general factor: a different program on another kernel needed 7.4 J for a second.

## 7. What did not help, and what was not tried

### 7.1 A lower speed

Nobody waits for a picture of a screensaver. 4 ms of the 50 between two pictures would do as well as 2. A processor that runs more slowly can use a lower voltage, and needs less energy for the same work. So a program can now say that it has time, with `bench.unhurried()`. While only such programs have work, the kernel asks the processor for a low speed.

Run 42 tried it on the laptop, four times in turns:

| Low speed | Laptop | Package | Speed while awake |
|---|---:|---:|---:|
| off | 23.12 W | 7.99 W | 3,684 MHz |
| on | 23.02 W | 7.92 W | 3,602 MHz |
| off | 23.07 W | 7.95 W | 3,648 MHz |
| on | 23.09 W | 7.95 W | 3,605 MHz |

*Run 42, generation 4.*

The rule asked for at least 0.1 W less in the package. It got 0.00 to 0.07 W, and the speed had not changed either. So the idea had not been refuted. It had never been carried out.

The reason was in the code. The kernel sent its request to "all processors", by a loop over those that run the kernel. Outside of a test that is one. The other seven are parked in a halt instruction, and each had kept the request with which the firmware had left it. A test of the same run had measured this very case: with one processor asking for 800 MHz and the others not, it ran at 4,489 MHz.

The test on the development machine had not noticed, because its imitated machine had eight running processors. It tested a laptop that does not exist. It has one running and seven parked processors now, and the old code fails 22 of its 54 checks.

In the corrected version the parked processors ask for the low speed too, before they are parked. Whether a parked processor's request counts is likely but not known. It has not been measured since, so it is switched off. The planning figure behind the idea, half the energy at half the speed, has been withdrawn as well: it came from a comparison with a rest that was itself measured at another speed.

### 7.2 A second plane

The display engine can lay a small picture over a large one while it reads both. The figure could be such a *plane*. A step would then be a new address and a new place, and the poster beneath it would not have to be repaired.

The calculation says that little can be gained. The figure is 22 % of a picture's work, 0.5 ms of 50. The rays cost more than twice as much, and no plane can turn them, because planes rotate by quarters only. The figure's 64 positions do not fit into the graphics memory, so each step would still need a copy. And the engine would read the second plane sixty times a second, also when nothing moves. The estimate is 0.1 W or nothing.

The code was written anyway, as a test of the hardware for the book. It passes 139 checks against an imitation of the display engine. On the laptop only the plane's registers have been read, in run 42. **No second plane has ever been shown there.**

### 7.3 The 3D engine

The laptop's 3D engine works in this system. It draws the pictures of films into their windows, and the short passages between the text screen and the desk. **It draws nothing of the poster.** The processor paints all of it. This is worth stating plainly, because the 3D engine is the first thing that one would think of.

An engine is not cheaper by being an engine. These are times for one whole screen, the first three for filling it with one colour:

| Who fills 1920 × 1200 points | Time |
|---|---:|
| a processor | 4.64 ms |
| the 3D engine, into a picture that is stored row by row | 5.81 ms |
| the 3D engine, into a picture that is stored in tiles | 0.98 ms |
| and then the copy engine, from tiles into rows | 1.15 ms |

*The first two rows: run 49, generation 4. The others: run 49, generation 16, measured for 608 rows and calculated for 1,200. The engines ran at 200 MHz.*

With tiles and a copy the engine could paint the whole poster twenty times a second. For only the changed parts it would need about 0.1 ms, by calculation, where the processor needs 2.30. In time it would win clearly. But the question is energy, and there the engine brings a cost of its own: its part of the chip has to be awake, and in this kernel it would stay awake for as long as the poster runs. What an engine takes that is awake and has nothing to do is not measured on this laptop.

What can be won is known. The poster costs the package 0.6 W, so no way of drawing can save more. The rule for the comparison is written down already: processor, engine, processor, 60 s each on the battery. The engine wins only if it saves at least 0.1 W, and at least three times as much as the two processor phases differ. If the engine takes more than 0.3 W while it is only awake, the simple form, in which it stays awake all the time, will not be used.

The cheaper way of painting also makes the comparison harder for the engine. With everything painted by the processor there were 2.6 W to save. Now there is a quarter of that, and the cost of an awake engine is the same as before.

Three more pictures can take the poster's place since this night, called questions, sand and embers; the processor paints them too, and their watts belong to another report.

### 7.4 Less memory

*Added in the afternoon of 26 December.*

The figure's positions are painted once and kept (section 4). Somebody noticed what that takes: the service had 40 MiB more after the poster had begun. The canvas is 8.8 of them, and what stands still another 8.8. The rest were kept layers. Are they worth their memory? The comparison on the development machine can answer that, because it can leave out one group after the other:

| Not kept, but painted in every picture | Time for a picture | Memory that is saved |
|---|---:|---:|
| nothing | 2.66 ms | |
| arms | 2.88 ms | 1.9 MiB |
| hands | 2.85 ms | 2.3 MiB |
| body | 2.99 ms | 6.7 MiB |
| legs | 3.06 ms | 8.1 MiB |
| all of them | 3.83 ms | 19.3 MiB |

*1,200 pictures at 1920 × 1200 for each row. The times are those of the development machine and not of the laptop.*

They are worth it. Without them each picture takes 44 % more, and time is what the energy follows. But the first count had said 29.4 MiB and not 19.3, for the same layers. Ten were waste, for two reasons.

**The smallest piece that fits.** A layer is painted on a sheet as large as its box, and then only the part with points in it is copied into memory of its own. The sheet is free again after that. A new layer took the smallest free piece that was large enough, and took it whole. So the sheet of the body, 0.4 MB, went to a hand that needs 35 KB and keeps it for ever. The next position of the body found no sheet and got a new one. The rule "smallest that fits" is good when the sizes are alike. Here large and small requests took turns, and the small ones stayed. Now there is one sheet for all layers, and a free piece is cut to the size that is asked for.

**The same picture under two names.** Arms and hands swing, and pass every place twice, once on the way there and once on the way back. The program had named a position by the time within a step, which gives 64 names for 33 pictures.

Over 1,200 pictures, no point of the new version differs from the old one. On the laptop, 60 pictures painted in parts had the same checksums as the whole ones.

### 7.5 A dark screen

The poster also went on while the laptop had switched its panel off, twenty pictures a second for nobody. The program could not notice: exchanging two pictures works as before when the panel is dark, and the call answers with the number of a frame. The part of the system that switches the panel off now says so to all who want to hear it, and the poster waits for the next such word. This has passed in the simulator, and has not been tried on the laptop yet.

### 7.6 Fewer pictures

The simplest way to work less is to paint less often. Three paces were compared on the laptop, 25 s each, with the still screen before and after every one of them. The limits were fixed before the run. The still screen may differ by at most 0.2 W between two readings, and the first pace is measured a second time at the end. A slower pace is worth a question to the owner only if it saves at least 0.15 W.

| Pace | Pictures a second | Processor's package | Whole laptop |
|---|---|---|---|
| everything 20 times, as it is | 19.9 | +0.63 W | +0.81 W |
| the rays 10 times, the rest 20 times | 19.9 | +0.51 W | +0.72 W |
| everything 10 times | 10.0 | +0.33 W | +0.54 W |
| everything 20 times, again | 19.9 | +0.64 W | +0.91 W |

The still screen differed by 0.03 W at most, and the first and the last row by 0.01 W in the package, so a difference of 0.1 W means something here. Slower rays save 0.12 W, too little to ask about. Half of the pictures save 0.30 W.

The numbers also check the assumption of section 6 once more. Twenty pictures take 50 ms of each second and 0.64 W, which are 12.7 J for a second of work. Ten take 26.5 ms and 0.33 W, 12.5 J.

## 8. Mistakes, and what found them

| Mistake | What found it |
|---|---|
| 19.4 W for a laptop "at rest", with the poster running | a list of the services' work, an hour later. The proof, 29 % awake, had been in the first output |
| 3.7 W for the poster, from two different kernels | one kernel that showed both states |
| The box around the figure's legs was estimated, and in some positions a shoe reached out of it: 532 points were wrong, by up to 230 of 255 | the comparison of S1. A script now calculates the box over all 64 positions |
| The search for swept stretches marked the first 16 points of every row by accident. That hid a second mistake: edges to the left of the screen were lost | the correction of the first. A mistake planted on purpose now makes the comparison fail |
| The comparison itself said that 681,354 points differ | both programs had painted into the same memory |
| The low speed was asked for by one processor of eight | the laptop. The test had imitated eight that run |
| The laptop's screen said `FAIL saver.time`, although the poster was right and only the aim of 2 ms was missed | the owner, who asked about the word |

The last one changed the test and not the poster. A missed aim and a broken machine are two different messages. The test now writes down the time and the aim and adds that nothing is broken. It fails only when a picture comes too late for the next one.

## 9. What holds elsewhere

*For any program that paints:* a picture that changes a little should be painted a little, and the author of the picture knows best what stands still. That a moving edge can only change the points it has passed over is geometry, and holds for every shape. Whoever exchanges pictures has the trap of section 5. In OpenGL the program has to solve it itself: the extension `EGL_EXT_buffer_age` tells it how many exchanges ago its next picture was filled. In Glimmung the kernel solves it, and a program marks only what it has painted since its last picture.

*For x86 processors:* a piece of 64 bytes is a sensible unit for marks, because the caches and the write buffers use it. On this laptop one processor's request for a low speed had no effect while the others asked for more. Whether that is so on another model has to be measured there.

*For this laptop only:* all milliseconds and all watts. They also depend on what else was connected, and that differs from run to run.

## 10. Limits and open questions

- The energy rule has to be judged in its proper form: without, with and without the poster, on the battery. The readings before and after the change come from different states of the machine, one on the battery and one on the charger.
- The gains of the scene, the repeated positions and the new brush are known only together.
- How much of the remaining 0.6 W is calculation, and how much is the loss of deep rest because somebody wakes the processor twenty times a second? With half as many pictures both are halved (section 7.6), so that comparison cannot tell them apart.
- The low speed, with all eight processors asking.
- The second plane on the laptop: whether it works, and to how many bits the display engine rounds when it mixes. Its use for this poster is doubtful.
- The 3D engine, by the rule of section 7.3. The energy of an awake engine at rest comes first.
- Would ten pictures a second be enough? They save 0.30 W (section 7.6). At the edge of the screen a ray would then move by six points at a time instead of three. No meter can say whether that looks good.
- On the battery the poster changes to one picture a second after a minute. What it takes in that state has not been measured.

## 11. Working rules

- Show that an idle machine is idle before you write down what it takes at rest.
- Ask first which part of the work repeats what is there. Make the work faster after that.
- Fix what "the same picture" means before you change the painter, and compare every point of many pictures.
- Compare watts only within one run. If they come from two, name everything that differed.
- When a remedy has no effect, check whether it was applied at all. Here the speed showed that it was not.
- Judge a new engine against the best version of the old way, and count the energy of keeping it awake.
- Before you give up a cache because of its size, count what is in it. A third of this one was empty.

## Sources

In the private repository:

- Ticket F12-SAVER: the guide with the rules S1 to S6 and P1 to P5, the diary, and the scripts. `scripts/06-what-a-picture-changes.py` and `scripts/07-the-watts-as-a-chart.py` made the two pictures of this report.
- Tickets F12-BENCH (the first screensaver), F12-POWER (the first watts), F12-LOW-POWER (the script of the low speed), F12-GL (guide, sections 13.7 to 13.9), F12-MOTION (the other savers).
- Code in `book/kern/devloop/`: `js/scene.js`, `js/paint.c`, `js/services/saver/service.js`, `kernel/marks.c`, `kernel/pace.c`, `kernel/above.c`; the tests `host/savertest.c`, `host/markstest.c`, `host/pacetest.c`, `host/abovetest.c`, `js/tests/saver.js`.
- Book, section 4.4 (painting, copying, marks) and the part of 17.3 about a second plane. The calculation of 13.9 J is in the report on tasks, named below; that of 13.7 J was made for this report.
- Measurements:
  - section 1: ticket F12-POWER, `sources/02-watts-at-rest.txt` and `04-watts-by-the-service.txt`; the 24.3 % are from the diary of F12-BENCH and section 4.4 of the book
  - section 2: `notes/hw-runs/2026-12-25-cycle36-gen0-power-budget.txt`
  - sections 3 to 5: ticket F12-SAVER, `various/2026-12-25-savertest-1200.txt`
  - section 6: `notes/hw-runs/2026-12-25-cycle40-gen1-saver.txt`, `2026-12-25-cycle42-gen4-pace.txt`, `2026-12-26-cycle50-memory-sleeps.txt`; the shares of run 34 are from the ticket F12-TASKS
  - section 7: `2026-12-25-cycle42-gen4-pace.txt`, `2026-12-25-cycle42-gen4-speed-timers.txt`, `2026-12-25-run42-gen4-plane-2-at-rest.txt`, `2026-12-25-cycle49-gen4-render-time.txt`, `2026-12-25-cycle49-gen16-render-tiles.txt`, `2026-12-26-cycle50-saver-paces.txt`

## Related notes

- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]: the kernel in which the first screensaver was built.
- [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]: the morning on which the load was found, and the states of rest.
- [[PROJECT REPORT - F12-OS - Which program takes the watts when no meter sees a program]]: how a service's share is counted, and why shares are not watts.
- [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree]]: the rest of the laptop's energy, and run 50.
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]]: the pictures that take turns.
- [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]]: marks for windows, and the desk.
- [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]]: the engine of section 7.3.
