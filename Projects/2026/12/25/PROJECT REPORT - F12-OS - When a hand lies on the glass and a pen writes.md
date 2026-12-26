---
title: "F12-OS: When a hand lies on the glass and a pen writes"
aliases:
  - F12-DRAW report
  - F12-OS drawing with the pen
  - Palm rejection as a function over events
tags:
  - project
  - operating-systems
  - input
  - graphics
  - latency
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a hand lies on the glass and a pen writes

A person who writes on a tablet lays the hand on the glass. The glass reports the hand as fingers. The program has to draw a line that follows the tip closely enough, and it has to ignore a hand that it cannot recognise with certainty. The two problems have little in common, and an application is useless if either of them is not solved.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. In one of them, Glimmung, everything above the kernel is a *service*: a program with a name and with calls that others can use. This report is about three of its parts: the driver of the touchscreen, the program `ink` that paints, and the service `notebooks` that keeps the pages.

> [!summary]
> - Ink may be painted into the picture that is being shown. It does not move, so nothing can tear that matters, and no exchange of pictures costs time. On the laptop half of the pen's reports were in the picture 0.2 ms after they had been read.
> - A palm cannot be told from a finger by its report alone. The time and the place in relation to the pen decide. The judgement belongs into the driver, because every program needs the same one.
> - A tap that is over cannot be taken back. So a touch that is shorter than any real tap is reported 50 ms late, and real taps wait for nothing.
> - A touch that was refused by a guess must not be evidence against the next one. The first version refused eight real taps in a row.
> - A page is a list of strokes. Undo, enlarging, files and saving follow from that.

**Status.** One person has drawn with it on the laptop for two minutes, on 25 December 2026: 62 strokes, 6,223 reports of the pen. The notebooks run there since the same evening. Turning pages, two fingers, export and the behaviour after a power cut were tried only in a simulator, with an invented pen. The delay up to the light of the panel has not been measured.

## 1. From the tip to the picture

The glass has a controller that reports over I²C. While the pen touches, a report comes every 3 or 4 ms by the controller's own clock, about 260 in a second. In recordings the tip moved at more than 131 mm/s half of the time. At that speed each millisecond of delay is 0.13 mm between the tip and the line, and one frame of a panel with 60 Hz is 2.2 mm.

```mermaid
flowchart LR
    G[glass: report] --> W[wire: interrupt] --> D[driver reads 66 bytes]
    D --> J[judgement: pen, finger, palm] --> I[ink: paints a small box]
    I --> S[copy into the shown picture] --> P[panel reads it]
```

Two decisions make the way short.

**No detour.** The desk of this system is drawn by a browser engine. A pen event could go through it to a page and come back as a picture. `ink` is a program in C that receives the driver's events itself.

**No exchange of pictures.** Usually a program paints into a second picture and has the display engine change over at the next vertical blank. Then no frame is a mixture of old and new. The price is a wait of up to 16.7 ms. The mixture is visible when something *moves*, because its old and its new place are seen together. A line that grows has no old place. A frame with half of the new piece shows a line that is a little shorter. So `ink` copies only the changed rectangle, straight into the picture that the panel is reading.

The limits were fixed before the measurement:

| in ms, on the laptop | half | 99 of 100 | worst | limit for half / 99 of 100 |
|---|---|---|---|---|
| from "the driver has the report" to the picture | 0.2 | 0.7 | 3.62 | 1 / 4 |
| from the wire's signal to the picture | 2.2 | 4.7 | 10.48 | 4 / 7 |

The second row contains about 2 ms for reading the report over the bus. No report was lost, and the longest gap within a stroke was 8 ms.

What the clock of the system cannot see is what the controller needs before its signal and what the panel needs afterwards. A film of the tip with 240 pictures a second would show it. Prediction of the next points is built in and switched off, until that film says that it is needed.

## 2. What the glass knows about a hand

A contact has a place, a width and a height, and a bit with which the device says that it is sure. Three recordings with 60 touches showed how far this goes:

| | sizes, in the device's unit | is the device sure? |
|---|---|---|
| 37 touches by fingers | up to 2,047 | always |
| 23 touches by a writing hand | palms from 10,018 on, smaller parts 525 to 4,560 | not of seven |

The large palm is recognised by either sign. The smaller parts of the hand look like fingers in every field. So the decision needs what surrounds the touch.

The rules are one function, `hand()`, in the driver. It takes events and gives events:

1. While the pen is near, and for 600 ms afterwards, a new touch is a palm.
2. When the pen comes near, touches that are there already become palms.
3. A touch of which the device is not sure, or a very large one, is a palm.
4. A touch beside a refused one belongs to the same hand.
5. A palm stays one until it is lifted.

An event for a palm is not suppressed. It is passed on with `palm: true`, and that means *cancel*: what this touch has begun did not happen. A program that has moved something puts it back. If the driver fell silent instead, that program would wait for a finger that never lifts.

**Why in the driver.** The first thought is to do it in the drawing program. But the hand lies on the whole glass, and the desk beside or behind it has buttons as well. With one judgement below all programs, each gets the same answer. The price is that a mistake there affects all of them, and section 4 has an example.

## 3. An event that is over

Both times that the hand was laid down before the pen came, small contacts arrived first. The first of them:

```text
   0 ms   a touch of a finger's size, the device is sure of it
  18 ms   it is lifted
  37 ms   9 mm beside it a palm, eleven times as large
```

For a program, the first two lines are a complete tap. When the palm arrives, a button has been pressed, and that cannot be cancelled.

One can only report it later. To delay every tap by 50 ms would make every button of the system slower. The recordings offered a better criterion: the shortest tap of a finger took 71 ms, and the three suspicious contacts 18, 37 and 46 ms. So only a contact that ends within 60 ms is held back for 50 ms, and it is dropped if a palm comes beside it.

This has a consequence for the function. It was pure: the time is contained in the events, so a recording gives the same result at any time on any computer. Now something has to happen when *no* event comes. A clock inside would have ended that property. Instead the function returns the moment at which it wants to be called again. In outline:

```js
const { events, due } = judge(event);   // due: a time, or nothing
// the driver's loop waits for the wire, but not longer than until "due"
if (now() >= due) emit(judge.tick(now()));
```

The limit of 60 ms rests on one person and one evening. Every recording is kept as a test, and the tool that makes them is part of the project.

## 4. A guess as evidence for the next guess

After the first drawing Manuel wrote that opening the menu had been "a bit weird". The recording had the reason. After a stroke, eight taps on the same small mark had been refused within 2.3 s:

```text
  517 ms after the pen    tap 1: refused by rule 1, too soon after the pen
  421 ms later            tap 2: refused by rule 4, beside tap 1
  474 ms later            tap 3: refused by rule 4, beside tap 2
  ...                     and so on, until a pause of 1.5 s
```

Rule 1 is a guess from the time, and it was wrong here. That costs one tap. But rule 4 treated the refused tap as a proven palm, and the next one as well. Each mistake was the ground for the next.

The repair separates two kinds of palm. A contact that is large, or of which the device is not sure, is a palm *by itself*. It speaks for its neighbours, also for a while after it was lifted. A contact that was refused because of the time or because of a neighbour says nothing once it is lifted. With this, the taps count from the second on, and the earlier recordings give the same result as before.

The general form: when a classifier uses its own earlier results as input, each result needs a mark that says whether it was observed or inferred. Otherwise a single mistake can keep itself alive.

## 5. Three tools

A stroke is painted as a row of small prints, *dabs*, along a smooth curve through the points. Pressure p, tilt and speed give each dab its size and its darkness.

The paper is a fixed pattern of 256 × 256 heights. A dry tool touches the hills first, and the harder it is pressed, the farther down it reaches. With the reach g, a point of height h takes `smooth((h − (1 − g)) / s)` of the colour, where s is the softness of the edge. All grain comes from this one line. The pencil has a finer pattern than charcoal, and both become broad when they lean.

Two details decide whether it looks right:

- **Within one stroke the darkest dab counts, and not the sum.** Dabs overlap many times. With sums, a slow line would be darker than a fast one. Two strokes over each other do add up, towards a limit that depends on the tool.
- **The pattern belongs to the paper.** Two strokes leave the same valleys white. When the page is enlarged, the hills are enlarged with it.

## 6. A page is a list

A point takes 10 bytes: place in 1/100 mm, pressure, two tilts, and the time since the point before. The first sheet has 6,192 points, or 62 KB. Its picture would have 2.3 MB and could not be undone or enlarged.

`ink` must never wait, and a database on a memory card sometimes does. So `ink` holds one page in memory, and `notebooks` holds all pages in SQLite. The two copies are brought together with two numbers that `ink` keeps:

- `stamp` counts all changes;
- `same` says how many strokes, from the first on, have not changed since the last saving. Undo can lower it, and a new stroke does not raise it.

```text
fetch:  read stamp, same, and the strokes from "same" on
        in one transaction: delete the rows from "same" on, insert these
        tell ink: saved, as of stamp
        ink: if its stamp is still this one, same = number of strokes
             otherwise "false", and it is fetched once more
```

A power cut costs what is not saved yet: the last 1.5 s, or 5 s while somebody writes without a pause. In the simulator the machine was killed after 62 saved strokes and one that was not. The 62 were there after the start, equal point by point.

**Memory that outlives a program is a file format.** The page in `ink` lies in memory that survives a new version of the program and even a new kernel. For `notebooks` its form had to change. The new version recognised its own form by a mark and would have cleared everything else, including the only copy of the first drawing. This was noticed when somebody asked how to save it, and not by a test. The new version now converts the old form.

## 7. Files

PNG needs a packer for *deflate*. The one here has about 180 lines with the rest of the format. It uses the fixed codes and looks for a repetition at three distances only: one byte, one row, and the last place with the same three bytes. The first sheet takes 239 KB and 24 ms, on another computer than the laptop. zlib at level 6 makes 185 KB from the same rows.

A PDF accepts rows that are packed for PNG without any change (`/Predictor 15`), so a notebook becomes a PDF by writing objects around the PNG's bytes. An SVG keeps the strokes as lines and loses the grain.

## 8. What went wrong on the way

| Mistake | How it was found |
|---|---|
| The limit for short touches was 40 ms, chosen from one recording | the second recording had a touch of 46 ms |
| Refused taps refused their neighbours | the user, and then the recording |
| The service did not save by itself: it listened to an event under a wrong name | the first test in the simulator |
| Two services were called `draw`, in two branches | the merge |
| The pace of moving was given for a screen of 1920 × 1200, and the simulator has 1280 × 800 | a black edge in a picture |

## 9. Open

- The film of the tip, for the delay that a person sees.
- A minute of writing with the hand on the glass, as a test of all rules at once, by more than one person.
- Hands that hold the edge of the glass while the laptop is folded to a tablet. Their touches count as fingers today.
- A page with a thousand strokes needs seconds to be painted anew after it was enlarged. That has to be done in pieces.

## Where it is

In the repository `/home/manuel/code/wesen/2026-12-24--f12-os`:

- `book/kern/devloop/js/drivers/input.js`: `hand()` and its numbers; `host/handtest.mjs` and `host/hands/`: tests and recordings
- `book/kern/devloop/user/ink/`: `ink.c` the tools, `main.c` the program, `png.c` the files
- `book/kern/devloop/js/services/notebooks/`: pages and export
- `ttmp/2026/12/25/F12-DRAW…/`: the design, with the rules that were fixed before the measurements, and the diary
- the book, sections 15.6 and 17.3

Related: [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]].
