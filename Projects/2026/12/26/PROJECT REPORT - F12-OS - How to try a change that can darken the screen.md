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

## 8. Two older questions about ways back (added on 26 December, noon)

Section 5 is about changes that are tried and taken back. Two questions from the day before belong to the same subject. How long does a way back take? And what should be done with a change that nobody has ever taken back?

### 8.1 How long the way back takes

Each kernel that ends gives the engine the address of the firmware's picture again, so that the next kernel finds the screen as the first one did. That is one write, and it takes effect only when the next frame begins. A kernel that ends before that leaves the engine reading a picture in memory that the next kernel may already be using.

So `display_end()` writes the address and then waits until the engine's second register, the address in use, shows it. The rule from before the first run was: at most two frames, 33 ms. At first the log could only say that the picture was back, and an upper limit of 40 ms followed from the program's own patience. Then one line was changed to say the time:

```text
devloop: display: the firmware's picture is back; it took 11632 us
```

From the logs kept since, 32 different values can be read:

| | |
|---|---|
| shortest | 0.37 ms |
| mean | 10.14 ms |
| longest | 16.66 ms |
| one frame of the panel | 16.67 ms |
| in the first half of a frame | 9 of 32 |

No way back took longer than one frame, and none failed. That agrees with the explanation: the wait lasts for the rest of the frame in which the write happened to fall.

The table also shows something that the explanation does not predict. If the end of a kernel fell anywhere in a frame with equal chance, the mean would be half a frame, 8.3 ms, and about 16 of the 32 values would lie in the first half. A mean as far off as this one comes up by chance in about 3 of 100 such series. So either it is chance, or something that the kernel does before its end is tied to the beginning of a frame. This has not been looked into. It changes nothing about the limit.

The number has a limit of its own. It counts from the write of the address on. The four extras of this report are switched off *before* that, and giving back a share of the buffer waits for a frame too. With an extra on, the whole way back is therefore longer than the line says. How much longer has not been measured, since none of them has run on the laptop.

### 8.2 Four bits that are set and never cleared

Intel publishes lists of known mistakes in its display engines, each with a way around it. One of them, number 14011508470, asks for four bits in register 46434h. [Another report](<../25/PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake.md>) needed them for a test of the memory's sleep, and describes what they are for. Before that test ran, its author asked whether the register may be written while a picture is shown. The only argument for it was that Linux does so.

An argument of the form "Linux does so" is worth as much as the reading behind it. What had to be found out was not whether Linux writes the bits, but *when*. A driver that switches everything off first and then sets them would be no example for a lit screen. The order can be read in the start of Linux 7.3's display driver, `intel_display_driver.c`:

```text
line 237   intel_display_power_init_hw()      ends in the write of the four bits
line 501   intel_modeset_setup_hw_state()     reads which screens the firmware has lit
line 505   intel_initial_plane_config()       takes over the firmware's picture
```

The firmware's picture is taken over after the write, so it was still shown during the write. Nothing between these lines was seen to switch it off, which is an observation and not a proof. With that, setting the bits on a lit screen has an example that runs on many machines at every start.

The other half of the question had the opposite answer. The first version of the test put the four bits back at its end, as it did with the other registers. But in the files of Linux that were read, they are only ever set, and Intel's list calls the way around permanent. So clearing them on a lit screen was a write for which no example had been found, and nothing needed it.

So the bits stay until the next reset, and the kernel says so:

```text
devloop: display: 46434h was 16, and with Intel's repair 14011508470 it reads f000016; it stays so until the next reset
```

The guard accepts one value for this register, the one found with the four bits added, and only after the kernel has read the register.

The two sections lead to a rule that is narrower than "put everything back":

- **Taking a change back is a change too.** It needs a source, an order and a moment, like the first one.
- **If the old value has been in use before the change, going back to it is safe as a state.** That holds for all four extras, and the difficulty is only the order in between.
- **If the old value is a known mistake, leave the new one.** The next reset puts the old state back without anybody's help. Say in the log that the register differs from now on.

A way back can also be the longer of the two ways. For a panel that has been switched off, it is a list of writes with a training of the link in it. That was first tried on the laptop on 26 December and is described in section 8.4 of [the report about sleep](<../25/PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep.md>).

## 9. Whose place it is (added on 26 December, afternoon)

Section 2 ends with a pointer that moves by two register writes. It says nothing about when they are made. In this system one program reads the touchpad, a second one paints the desk and shows its own pictures, and until now the second one also kept the place of the pointer: it added up the movements that it heard of, painted if the page wanted a new picture, and then told the kernel the place. A page that takes 40 ms to paint therefore held the pointer for 40 ms, with the cursor plane or without it.

This is not a question of speed but of ownership. While the pointer is painted into the picture, its place naturally belongs to whoever paints. With a plane of its own nothing is painted for it any more, and the place can belong to whoever is able to write the two registers at once. That is the kernel.

### 9.1 What moves, and what stays

| | The desk keeps the place | The kernel keeps the place |
|---|---|---|
| The program that reads the device | says `dx`, `dy` to everybody | gives `dx`, `dy` to the kernel, which answers with the new place; says all four to everybody |
| The kernel | writes the place that the desk gives | adds, keeps the point on the screen, writes the registers |
| The desk's program | adds, paints, then says the place | takes the place from the event; says only the shape and its hot spot |

Three details decide whether this is right for a person, and not only fast.

**The place of a press.** The desk may read the event of a press 50 ms after it happened, when the pointer has moved on. So the event carries the place of its own moment. A program that asked for the current place would press something else.

**The hot spot.** The kernel knows one point. The image is a square around it: for an arrow the point is the square's corner, for a hand with a raised finger it is the fingertip, six pixels further to the right. When the image changes over a link, the point stays and the square moves. So the hot spot has to arrive together with the image.

**The permission.** Whoever moves the pointer between a look and a press decides what the press means. The kernel takes movements only from four services for input devices, and only if the text of the service came with the kernel. The name alone would not be enough, since anybody at the shell can start a service under any name.

### 9.2 Counting late frames

The kernel knows when a movement was read and when the registers had it. The difference in milliseconds is not what an eye receives; that is frames. So a frame counts as late if a movement had been read 5 ms or more before the frame began and was not in the registers when it began.

At 60 frames a second, a movement that is read 2 ms after the beginning of a frame and written 40 ms later is missing in two frames. If it is read at 11 ms, the same 40 ms make it miss three.

The same count runs in both arrangements, so that they can be compared in one kernel, one minute after the other. For that each movement has a number, and the desk's program says with each place which movement it contains.

The count was tested against a slow calculation that looks at every frame. The two disagreed at first, 4,055 late frames against 3,824, and the error was in the slow one: it had room for 6,000 frames, and the run had more. Nine faults put into the kernel's file on purpose were then found by the test, one of them only after the simulated desk had learned to answer in portions, as the real one does.

### 9.3 A trial that ends by itself, for another reason

This change cannot darken the screen. If it is wrong, however, the pointer does not obey, and then the person cannot press the switch that would bring the old arrangement back. The rule of section 5 applies again, with a longer time: the kernel keeps the place for one minute unless a script asks for more, then the desk has it again from the point where the arrow stands. Each start begins with the old arrangement.

The kernel uses no timer for it. It compares the clock when the next movement arrives; if the time is over, that movement already belongs to the desk. This is possible because the old and the new arrangement differ only when something moves.

### 9.4 What is open

It has not run on the laptop. Whether the painting was the cause of the jitter that was seen is a guess; if the old arrangement passes the same limits under load (at most 1 late frame in 100 with eight busy programs), the new one is not needed. A window that is dragged is still painted by the desk. The pointer no longer waits for that, so it will run ahead of the window.

## 10. Dark on purpose (added on 26 December, evening)

The laptop can now switch its panel off and on again with lists of its own; that was done once on the laptop, and the panel was lit 277 ms after the first write. The next question is who decides. A person who works at a monitor closes the lid, and then the panel should go dark. The code for that is built and tested on a desk computer. **It has not run on the laptop**, and the choice is "never" after each restart.

### 10.1 Two reasons, one place

There was one reason for a dark screen already: nobody has pressed a key for some minutes. It concerns all screens. The lid is a second reason, and it concerns the panel only.

If each reason had its own switch, they would undo each other. The lid is closed, and the panel goes dark. Ten minutes later the monitor goes dark too, for the first reason. A key is pressed on another keyboard, and the first switch lights what it knows, including the panel under the lid.

So one function receives all reasons and returns one of three levels: nothing dark, the panel, everything. One other place compares the level with what is dark now and does the difference. The state records what was switched off and why. The "why" matters when a new kernel takes over: it finds a dark panel and must know that this is intended.

### 10.2 The way back is the lid

Section 5 asked how a person who sees nothing can undo a change. The answer there was a time after which the old values return. Here there is a better signal, because the person who wants to see the panel has to open the lid. Three decisions follow:

- **The way back hangs on few parts.** The service reads the lid from the memory of the embedded controller itself, one bit. It does not ask the service that normally watches the controller, because that service could be ended at the wrong moment. That service's event only makes the reaction faster.
- **Silence means open.** If the controller cannot be read for five seconds, nobody could notice the lid opening any more. Then the panel is lit.
- **The first time is a trial.** Twenty seconds after the panel has gone dark under the lid for the first time, it comes back by itself, with the lid still closed. Only after this has worked once does it stay dark. The person learns that the way back works before depending on it.

If the panel does not light, the choice returns to "never", so that nothing is repeated, and the log on the monitor says what helps.

### 10.3 What planted mistakes said about the test

The test runs the real text of the service in Node, with a clock, a lid, a panel and monitors that are imitated: 55 checks, among them a monitor that is pulled out while the lid is closed, and a new kernel under a closed lid. Then a script put 17 mistakes into the service, one at a time. The first version of the test missed two.

One of them would have mattered. The glass lies on the keys when the lid is closed, so the touchscreen rests. With the mistake it would have begun to feel for fingers again as soon as the monitor went dark as well. A touch counts as a sign of a person, and so the screens would have come on in a closed laptop. The test had looked at what is dark in that situation, but not at who rests.

## Where to look

In the repository, under `book/kern/devloop`:

| File | What it holds |
|---|---|
| `kernel/extras.c` | the trial, the end of it, and the way back in a crash |
| `kernel/pointer.c` | the cursor plane, its squares and its share |
| `kernel/rate.c` | the longer pause, and when |
| `kernel/colour.c` | the matrix and what it refuses |
| `kernel/enlarge.c` | plane and scaler |
| `kernel/hand.c` | who moves the pointer, how late it is, and the end of the trial |
| `host/extrastest.c`, `host/pointertest.c` | the model and its checks |

The design with all registers and permitted values is guide 02 of the ticket F12-DISPLAY; guide 03 is about the pointer's place. Sections 17.2 and 17.3 of the book teach the subject.
