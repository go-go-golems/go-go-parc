---
title: "F12-OS: How to try a change that can darken the screen"
aliases:
  - F12-OS cursor plane
  - A pointer without painting
  - Forty pictures a second on a fixed-clock panel
tags:
  - project
  - operating-systems
  - hardware
  - graphics
  - display
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How to try a change that can darken the screen

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. An [earlier report](<../25/PROJECT REPORT - F12-OS - When a display engine reads the picture.md>) describes how its kernel shows only finished pictures. This one is about four things that the display engine can do between the picture in memory and the panel: move a pointer, send fewer pictures, change the colours, and enlarge. Each of them is a handful of registers. The larger part of the work was the question of what happens when one of those registers is wrong.

> [!summary]
> - A pointer that is painted into the picture costs a new picture for each movement. The engine's cursor plane needs two register writes instead, and the second one, the unchanged address, is the one that makes the first take effect.
> - A panel with one fixed clock can still be sent 40 pictures a second instead of 60: the pause between two pictures grows from 60 to 690 lines. The link needs no new training.
> - Planes share a buffer of 2,048 blocks. A share may change hands only across a frame: one plane gives, a frame begins, the other takes.
> - A change that can leave a person before a dark screen is only tried. After ten seconds the kernel itself restores the old values, unless somebody has confirmed the change.
> - A test that passes says little until it has failed for the right reasons. Ten faults were put into the code on purpose; the first version of the test found nine.

**Status.** 26 December 2026. The code is written, builds without warnings, and passes its tests on a desk computer. **It has not run on the laptop.** Everything below about registers comes from Intel's manuals and from Linux 7.3; everything about order and timing was checked against a small model of the engine, written by the same hand as the code.

## 1. What a painted pointer costs

The picture of the screen is an array of 1920 × 1200 pixels, 9,216,000 bytes. The display engine reads it 60 times a second. If the pointer is part of that array, a movement by one pixel means: note two rectangles as changed, copy into a hidden picture whatever has changed since that one was shown last, blend the pointer at its new place, and give the engine the address of this picture.

The work is small, but it has a deadline. It has to be complete before the next frame begins, every 16.7 ms, on a processor that other programs may occupy. A late picture leaves the pointer where it was for one more frame.

## 2. The cursor plane

A **plane** is the part of the engine that reads one picture from memory. Each group of planes, called a pipe, has five general ones and a cursor above them. The cursor reads a square of 64, 128 or 256 pixels with an opacity for each pixel.

```text
CUR_CTL      70080h   size and format; 0 in the low bits is off
CUR_POS      70088h   y « 16 | x, each with its own sign bit
CUR_BUF_CFG  7017Ch   its share of the engine's buffer
CUR_BASE     70084h   the address of the square; written last
```

These registers have two stages. What is written goes into the first; the engine works with the second. At the start of a frame the second takes over the first, if the address has been written since. Therefore a movement consists of `CUR_POS` and then `CUR_BASE` with the same address as before. If the second write is missing, the pointer does not move, and nothing reports an error.

The signs are unusual too. The register holds a sign bit and the plain distance, not a two's complement. The place x = −71, y = −30 is `801E8047h`.

### A share of the buffer

Memory can take 158 µs to answer when it has been asleep, and the panel wants a row every 13.2 µs. Each plane therefore reads ahead into a common buffer of 2,048 blocks of 512 bytes. The laptop's firmware gives all blocks to the one plane that it uses. Intel's manual forbids that a block belongs to two planes in any frame.

A row of the 128-pixel cursor takes one block, plus one because it need not begin where a block begins. With the engine's rounded length of a row, 158 µs are 13 rows, so 13 × 2 + 1 = 27 blocks, and with a tenth more 30. The kernel gives it 32.

```text
switch on:   plane 1 gives 32 blocks away
             wait until the number of the frame has changed
             the cursor takes them, with its address

switch off:  the cursor stops
             wait until the number of the frame has changed
             plane 1 takes them back
```

Without the wait, one of the two registers can take effect a frame before the other.

### Where the square lies

A new shape must not be painted into the square that the engine is reading. So there are three: one is read, one waits for its frame, one can be painted. Each takes 65,536 bytes at a multiple of 65,536. The kernel already had checked graphics addresses for its pictures, one every 9,437,184 bytes. A picture ends after 9,216,000 of them, and the 221,184 bytes behind it hold three squares.

## 3. Forty pictures a second with a fixed clock

A screen on which nothing moves does not need 60 pictures a second. There are two ways to send fewer.

The first is a slower pixel clock. Every row then takes longer. This panel's description, its EDID, allows 40 to 60 pictures a second, but gives one single rate for the rows: 76 kHz. A slower clock leaves that range.

The second keeps the clock and makes the **vertical blank** longer, the pause after the last visible row. A picture has 1,200 visible rows. With 1,260 rows in total there are 60 pictures a second, with 1,890 there are 40.

$$\frac{161.79\ \text{MHz}}{2140 \times 1890} = 40.0\ \text{Hz}$$

Three registers change: the total, the end of the blank, and the place of the sync pulse, which moves with the total so that its distance to the next picture stays the same. Linux knows this as low refresh rate and does it while the screen is lit. Intel's page for the register of the total says both that it is double-buffered and that it must not be changed while the transcoder is on. The two statements do not fit together, and the kernel follows Linux.

The kernel slows down after one second without movement, in steps of at most 30 rows a frame, and returns to 60 at the first movement. A blinking caret does not count as one. That a slow change is better than an abrupt one is a guess.

## 4. Colours and size

Behind the blending of the planes the pipe can multiply each pixel by a matrix of nine factors. Factors of 1.00, 0.78 and 0.52 on the diagonal turn white into the light of a body that glows at 3,400 K. The factors have a format with a three-bit code for the power of two and nine bits of value. Two examples in Intel's manual, 0.7152 = `0B70h` and 0.2126 = `2D98h`, serve as a check on the conversion.

The matrix is one of the two ways to make a screen unreadable with correct registers: nine zeros are black. So the kernel refuses factors below zero, rows with a sum above one, and any matrix that leaves white less than 30 % of its light.

For enlarging, the plane reads a smaller part of the picture and a **scaler** produces the full size. Here the difficulty is the first pixel. The centre of the first small pixel has to lie over the centre of the large one, so for twice the size the scaler starts at a phase of ¾, not at 0. With 0 the picture is shifted by a fraction of a pixel.

## 5. A trial instead of a switch

A panel may refuse the longer pause. A wrong share of the buffer leaves the pipe without pixels. A person who sees nothing cannot type the command that undoes it. So there is no plain switch:

```js
display.pointer.on()          // for ten seconds
display.pointer.on().keep()   // until the next start
display.extras.off()          // all of them, at once
```

The rules behind these lines are few:

- **The old values are saved before the first new one is written.** They are read from the registers, not assumed.
- **The kernel ends the trial.** No program has to be alive for it.
- **The engine is asked too.** It has a bit that says that a pipe ran out of pixels. If it is set, all four go off and stay off until the next start.
- **A crash restores without waiting.** The kernel's last action puts the saved values back. One frame may then be wrong.
- **Each start begins with everything off.**
- **At rest the code does nothing.** It reads no register and no clock while all four are off.

The setting in the desk's page follows the same rule. Warmer colours that are chosen for the first time last ten seconds, and the second choice keeps them. Dialogs that change a monitor's mode have protected people in this way for a long time. The kernel applies the rule one level lower, so that it also covers scripts.

## 6. What the tests could and could not say

The test runs the four files against a small engine: registers with two stages, and a frame that may begin between any two accesses. In each frame it asks whether a block belongs to two planes, whether plane and scaler fit each other, and whether the frame's length changed by at most one step. 52,291 checks pass.

To learn what the test was worth, ten faults were put into the code, one at a time. Nine were found. The missed one was the most important: the cursor took its blocks without waiting for a frame. The test looked for shared blocks only while the cursor was visible, and at that moment it is not yet. With the question moved to every write, all ten are found.

The tests also found three faults that nobody had put in. The guard let three registers through while everything was off, with the values that they already had. A calculation in the design used 12 rows where the kernel's rounded number gives 13. And a neighbouring test, about something else, failed because the new code asked for the time on every turn of the kernel's loop while it was off.

None of this shows that the laptop's engine wants this order. The model was written from the same manuals by the same hand, and an earlier part of this project had two faults that code and model shared.

## 7. What is still open

- Whether the laptop's engine accepts all this. The first run needs a person nearby, and its rules were written beforehand: the frame counter has to grow by 400 in ten seconds at the low rate, and a still picture has to keep its checksum.
- How much power 40 pictures a second save.
- Whether the pointer follows the finger better under load. The program that reports its place still has to get a processor.
- Photos of the screen lack the pointer, because it is in no picture any more.

## Where to look

In the repository, under `book/kern/devloop`:

| File | What it holds |
|---|---|
| `kernel/extras.c` | the trial, the end of it, and the way back in a crash |
| `kernel/pointer.c` | the cursor plane, its squares and its share |
| `kernel/rate.c` | the longer pause, and when |
| `kernel/colour.c` | the matrix and what it refuses |
| `kernel/enlarge.c` | plane and scaler |
| `host/extrastest.c` | the model and its checks |

The design with all registers and permitted values is guide 02 of the ticket F12-DISPLAY. Sections 17.2 and 17.3 of the book teach the subject.
