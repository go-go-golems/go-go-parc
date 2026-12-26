---
title: "F12-OS: When a display engine reads the picture"
aliases:
  - F12-OS display engine
  - Page flips proved by a checksum
  - The vertical blank is not the time without reading
tags:
  - project
  - operating-systems
  - hardware
  - graphics
  - display
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a display engine reads the picture

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. Until this work, the kernel painted straight into the picture that the firmware had left on the screen. This report describes how the kernel learned to show only finished pictures, how that was proved without anybody looking at the screen, and what the same method found out besides: the display engine does not read the picture when it sends it.

> [!summary]
> - Copying into the visible picture mixed two pictures in 598 of 599 frames. Painting aside and giving the engine a new address mixed them in none of 599.
> - The proof is a checksum that the display engine calculates over each frame. A single changed pixel changes it, so a program can tell which picture a frame showed.
> - The common advice "copy during the vertical blank, nothing is read then" is wrong for this engine. It has a buffer of 1 MiB per pipe and fills it in bursts. The first burst, 140 rows, comes at the *start* of the vertical blank.
> - A model that is written by the same hand as the code repeats the code's mistakes. Two faults of a lab kernel had survived all tests that way, and the laptop's registers showed them.
> - The firmware's table about the board's screens is byte for byte the file that coreboot publishes for this board, so it can be studied without the laptop.

**Status.** 25 December 2026. All 13 tests that a program can run pass on the laptop, with a second monitor attached. With the panel alone, only the reading of registers has been done, and the exchange was tested in the simulator. What a person sees has not been tested yet: a moving bar in one piece, and the change of brightness. All measurements come from one laptop on one morning.

## 1. A picture is read sixty times a second

The picture on the screen is an array in memory. Each pixel takes four bytes. For 1920 × 1200 pixels that makes 7,680 bytes in a row and 9,216,000 in the picture. The **display engine**, a part of the graphics device, reads the array again for every frame and sends the pixels to the panel, row by row.

The rate follows from three registers. A line takes as long as 2,140 pixels, of which 1,920 are visible. A frame takes as long as 1,260 lines, of which 1,200 are visible. The pixel clock is 161.79 MHz, more precisely 270 MHz × 314,165 ÷ 524,288, the ratio that the firmware wrote into the link's registers. So one frame lasts

$$\frac{2140 \times 1260}{161.79\ \text{MHz}} = 16{,}666.05\ \mu s$$

and there are 60.00222 frames a second. Measured against the kernel's own clock over one minute, the rate was 60.00227, a difference of 0.8 parts in a million. A small difference like this is worth having: it says that the registers have been understood, down to the ratio of the link.

The 60 lines that are not visible are the **vertical blank**, 794 µs. No pixel is sent during that time.

## 2. Why copying into the visible picture goes wrong

A kernel with one picture copies a new one over it. On this laptop the copy of 1,080 rows takes about 1.02 ms, 8.1 GB in a second. A frame that is on its way at that moment gets some rows from the old picture and some from the new one. This is called **tearing**.

An animation painted as fast as possible makes that the normal case. In ten seconds a test copied 6,047 pictures into the visible one, and 598 of 599 frames contained parts of more than one.

There is a well-known remedy without a second picture: wait for the vertical blank and copy then. Section 6 shows what this engine makes of it. The usual remedy is another one: paint into a picture that nobody reads, then tell the engine to read that one.

## 3. A register with two stages

The part of the engine that reads the array is a **plane**. Its registers give the size, the format, the distance from one row to the next, and the address of the picture, `PLANE_SURF`. The write to `PLANE_SURF` has a second effect. It arms all registers of the plane that were written before, and at the start of the next vertical blank they take effect together. A second register, `PLANE_SURFLIVE`, always gives the address that is in use.

An exchange of pictures is therefore one write. It can happen at any time of the frame, and it takes effect between two frames.

```text
show(canvas):
    k = a picture that no pipe shows and that does not wait for its turn
    copy canvas to picture k
    sfence                              # the processor's write buffers are emptied
    PLANE_SURF = address of picture k   # takes effect at the next vertical blank
```

The fence matters. The kernel maps the picture memory "write-combining": the processor collects neighbouring writes in buffers and sends them later, without a fixed order. Without the fence, the engine could be told to show a picture whose last pixels are still inside the processor.

How many pictures are needed? One is being read. A second one may have been handed over and wait for the vertical blank. If a program has the next one ready at that time, it needs a third, or it would have to wait for up to 16.7 ms. This kernel answers everything from one loop, so waiting there would stop the network too. With three pictures one is always free.

A second monitor changes the count. The firmware shows the same picture on both screens, but by two **pipes**, each with its own plane and its own frames, which do not begin at the same moment. After an exchange one pipe may have the new picture while the other still reads the old one. If a further picture waits, three are in use, and the kernel needs a fourth. In this kernel the fourth is the firmware's own.

```mermaid
flowchart LR
    C[canvas, ordinary memory] -->|copy, then sfence| H[hidden picture]
    H -->|PLANE_SURF| A[plane of pipe A]
    H -->|PLANE_SURF| B[plane of pipe B]
    A -->|at A's next vertical blank| P[panel]
    B -->|at B's next vertical blank| M[monitor]
    P -.->|SURFLIVE| Q{which pictures are read?}
    M -.->|SURFLIVE| Q
    Q -.->|a free one| H
```

## 4. A witness that does not come from our code

A flip lasts a moment, and a kernel that says "the flip has worked" only repeats what it has written. The display engine has a better witness. It can calculate a 32-bit checksum over all pixels of a frame as they leave the pipe. Linux uses it for its own graphics tests ([`intel_pipe_crc.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/gpu/drm/i915/display/intel_pipe_crc.c)).

The first thing to test is the witness. A still picture must give the same checksum in each frame. A picture with one different pixel must give another one, and the old one must come back when the pixel is put back:

| Picture | Frames | Checksum |
|---|---|---|
| dark, still | 60 | `a2edff61` in all of them |
| the same with one white pixel | 60 | `b7ef05e8` in all of them |
| the pixel black again | 60 | `a2edff61` in all of them |

With that established, the claim "no frame is torn" can be tested. The program paints 16 different pictures, one after the other, and notes the checksum of each. Then it shows them in turn as fast as it can for ten seconds and compares the checksum of every frame with the 16. A frame made of two pictures has none of them.

| How the pictures reach the screen | Pictures | Frames | Frames with an unknown checksum |
|---|---|---|---|
| painted aside, then exchanged | 6,057 | 599 | 0 |
| painted into the visible picture | 6,047 | 599 | 598 |

The second row belongs to the test as much as the first. A test that finds nothing wrong proves something only if it has been shown to find the fault when it is there.

Two more details were needed. The first checksums after switching the unit on cannot be trusted; Linux leaves them out as well. And a program that asks for the checksum once in a while would miss frames. So the kernel's loop fetches it in every frame and keeps the last 1,024 together with their frame numbers.

## 5. A second use for the witness

A driver that knows which frame contains which change can ask a new question. At what time does the engine read a given row from memory?

No register tells that. But the checksum can. Take a still picture and change one row at a known time after the start of the vertical blank. If the checksum of that frame is the new one, the row was read after the change. If it is the old one, it had been read before. Halving the interval finds the moment:

```text
lo, hi = before the frame, after the frame
while hi - lo > 12 us:
    t = middle of lo and hi
    write the changed row at time t of the frame
    if checksum(frame) is the new one:  lo = t     # seen: it was read later
    else:                               hi = t     # not seen: it was read earlier
```

A copy is not instantaneous, so the time of a write is known to about 23 µs. Ten to 25 pictures are enough for a row.

## 6. The engine reads ahead, in bursts

![When each row is read from memory, and when it is sent to the panel](_assets/f12-display-when-rows-are-read.png)

The orange line is the stream to the panel, one row every 14.7 µs. (The picture had 1,080 rows in this measurement, stretched over the panel's 1,200 by the pipe's scaler.) The blue dots are the measured times of reading.

| Row | Read, after the start of the vertical blank | Sent to the panel |
|---|---|---|
| 0 | 0.02 ms | 0.79 ms |
| 140 | 0.03 ms | 2.85 ms |
| 145 | 2.80 ms | 2.93 ms |
| 270 | 2.80 ms | 4.76 ms |
| 540 | 6.83 ms | 8.73 ms |
| 810 | 10.94 ms | 12.70 ms |
| 1,079 | 14.97 ms | 16.65 ms |

The dots stand in columns. At the start of the vertical blank the engine reads about 140 rows at once. Then it reads nothing for 2.8 ms. The next column contains rows 145 to 270, and further ones follow about every 2 ms. The measured rows lie in six columns; from their distances there should be eight in a frame.

The reason is a buffer. Pixels must arrive at the panel at a fixed rate, but memory answers sometimes sooner and sometimes later, because processors and other devices use it as well. A display engine therefore keeps a stock. The firmware has given this pipe 2,048 blocks of 512 bytes, which is 1 MiB or 136.5 rows. The engine lets the stock run down to a few rows and then fills it in one go.

Now the advice "copy during the vertical blank" can be judged. It assumes an engine that fetches a row at the moment when it sends it. For this engine the start of the vertical blank is about the worst moment for a change in the upper rows: they have just been read. The time in which any row could be written safely lies *before* the vertical blank, from 14.97 to 16.67 ms. All rows of the frame have been read by then, and none of the next.

What is measured here is this engine with the firmware's settings, one size of picture and two screens. Other settings of the buffer move the bursts. That is the practical reason to use an exchange of pictures: it is right whatever the engine reads ahead.

## 7. The bursts and the power

Between two bursts the lit screen needs no memory for almost 2 ms. In that time the memory, and with it a part of the processor, could rest. The engine allows it only if the driver has calculated how full the buffer must be before the memory may take its time to wake up again. These numbers are called **watermarks**, one for each depth of sleep. The laptop's firmware sets the first one only, and leaves those for deeper sleep off. Intel's manual for a related chip says of this setting that it does not allow the package's power saving states. An operating system that wants a long battery life has to calculate the others. That work has begun in another part of the project.

## 8. Who may touch this device

The kernel runs drivers as ordinary programs, in JavaScript, and gives them access to the registers of their device. The graphics device is an exception. Its page table, which translates the addresses in `PLANE_SURF` into places in memory, lies in the same region as its registers. A program that can write there can direct the engine to any page of memory. Other engines in the same device can also write to memory.

So no program gets that region. The kernel has a table of 484 registers that may be read, out of 4,194,304, and of six that may be written, each with the values that it accepts. `PLANE_SURF` accepts the addresses of the kernel's own pictures and nothing else. A test asks for every register once and counts what passes. The most sensitive neighbour is the panel itself, which is reached over a slow channel with small messages. The kernel sends only the three kinds of messages that read.

The device also must never be reset. Most devices are reset when their program ends, so that nothing goes on writing into memory that has been given away. Here a reset would switch off the panel, and with it the message that explains a crash. Instead, every end puts the firmware's picture back: the end of the program, the start of the next kernel, and a crash. In a crash it is the first write, before a single letter of the message is painted, because the message goes into the firmware's picture.

## 9. A watchdog inside the measurement

An exchange should cost almost nothing, and the rule for passing was 20 µs. The kernel's own statistics had a worst case of 29.7 µs. So 5,000 more were measured one by one. Half took at most 1.58 µs, 99 of 100 less than 1.90, and six took about 29.

The times of these six gave the answer: 272.94, 1273.68, 2274.23, 3274.25, 4274.33 and 5274.31 ms. They are one second apart. Nothing in a display engine has a period of one second. The kernel's clock has: when somebody asks it for the first time in a second, it feeds the watchdog timer, and that takes two slow accesses to the chipset. The measurement began by asking the clock.

The kernel now asks the clock twice and counts from the second answer. The general lesson is to look at *when* the slow cases occur before looking for a reason. A regular distance points to something that runs by the clock.

## 10. Two mistakes that a model could not find

The textbook has a small kernel for this chapter, with a model of the laptop's display, so that readers can test their code without the laptop. While its text was compared with the laptop's registers, two faults appeared.

**The rest after switching off.** A panel that has lost its power needs 500 ms before it may get power again. The hardware guarantees this with a field that counts in units of 100 ms. The kernel wrote 5. Intel's manual says that the field takes the delay divided by 100 ms, *plus one*, and the laptop's firmware and Linux both write 6. So the kernel had asked for 400 ms.

**"Not yet."** The panel describes itself in 128 or 256 bytes, the EDID, which are read with small questions. A panel may put a question off. The laptop's panel puts off each of the 17 questions once. The kernel took this for a refusal and would have reported a laptop without a panel.

Both had passed all tests. The model read the field without the "plus one" too, and it never put off a question of this kind. Kernel and model had been written from the same understanding, and a test between them can only show that they agree. A model needs facts from outside: a register dump of the real machine, a second driver, a sentence in a manual. After the repair the model does both things as the laptop does them.

## 11. What the firmware knows

The display engine cannot find out how a board is wired: which port leads to the panel, how the lamp is controlled, in which order things must be switched on. The firmware leaves a table with these facts in memory, the **VBT**. On this laptop it has 8,727 bytes. Compared with the file `data.vbt` in coreboot's directory for this board, not one byte is different, although the laptop runs its maker's firmware and not coreboot. Anybody can therefore study the table without the machine.

It does not contain the panel's timing. It has 16 stock entries for sizes such as 1024 × 768 and points to one of them, which is not this panel's. The timing comes from the EDID. The two sources complement each other, and a driver needs both.

## 12. What holds elsewhere

- **For any display engine with a buffer of its own:** the time at which a row is sent does not tell when it is read. Exchange pictures instead of relying on the pause.
- **For any test that finds no fault:** show in the same run that it finds the fault when it is there.
- **For any model:** state where its facts come from. What it shares with the code under test, it cannot test.
- **For this laptop, and possibly only for it:** the bursts of 1 MiB every 2 ms, the panel that puts off each question once, the watermarks that are left off, and the table that is the same as coreboot's.

## 13. What is open

- Whether a person sees the difference. A page on the laptop shows a moving bar eight times. A random choice decides how it is painted, and the person says each time whether it was broken.
- The brightness. The lamp is on for 24,094 of 96,000 steps, 25.1 %, 200 times a second. No program changes it by itself; it waits for a person who presses a key.
- Why the distance between reading and sending shrinks from 134 rows at the top of the frame to 115 at the bottom.
- The way back to the firmware's picture in a crash with two screens. It has been shown with the model and not on the laptop.
- Lighting a panel that is dark, for example after a sleep. This work changes only planes. Power, clocks and the training of the link are a piece of their own.

## 14. A picture that stands on its side (added on 26 December)

The laptop's hinge goes all the way round. A person can then hold it with any of the panel's four edges up, and the picture should follow. The copy that turns was written and tested on desk computers first; its first run on the laptop is in the correction in 14.2. The reasons are worth recording because they follow from how the engine reads.

### 14.1 Why the engine cannot turn it by a quarter

Each plane has a two-bit field for the rotation: 0°, 90°, 180°, 270°. For display engines from version 13 on, Linux 7.3 offers only 0° and 180° ([`skl_universal_plane.c`, lines 2999 to 3004](https://github.com/torvalds/linux/blob/v7.3/drivers/gpu/drm/i915/display/skl_universal_plane.c#L2999-L3004)). This laptop has version 13.

A panel receives its first line first. In a picture that is turned by 90° that line is a column: 1,920 points in 1,920 different rows, 4,800 bytes apart. Memory is read 64 bytes at a time, so the engine would fetch sixteen times the bytes that it sends. Older engines did it only with pictures stored in tiles, in which neighbouring rows lie close together.

So the turned picture has to be in memory already. The design leaves everything that paints as it is: text, desk and windows go on painting an upright picture, and only the last copy, from there into the picture that the engine reads, puts each point elsewhere. With the panel's right edge up, the point (u, v) goes to x = 1919 − v, y = u. A finger on the glass needs the opposite calculation.

### 14.2 The order of the writes decides the time

The obvious program takes one point after the other. It is correct, and for a whole picture it took 7.9 ms on a desk computer with an Intel i7-1165G7 and 19 ms on one with an AMD Ryzen 9 3950X. A plain copy takes about half a millisecond on both.

The cause is the kind of memory. Pictures for the display are mapped *write combining*: writes go past the caches, and the processor collects them in buffers of 64 bytes, each for one line of memory. A copy along a row fills such a buffer and sends it once. A turned copy goes down a column, so each point opens another line, and every line is sent sixteen times with 4 bytes in it.

The remedy is a different order. The copy takes blocks of 16 × 16 points. It reads sixteen short rows into a table of 1 KiB, already turned; the table stays in the cache. Then it writes sixteen pieces of 64 bytes, each a whole line.

| A whole picture, 1,200 × 1,920 points | Intel i7-1165G7 | AMD Ryzen 9 3950X |
|---|---:|---:|
| copied as it is | 0.42 to 0.45 ms | 0.48 to 0.58 ms |
| turned, point by point | 7.9 ms | 19 ms |
| turned, in blocks | 0.9 to 1.3 ms | 1.0 ms |

The programs were compiled without vector registers, because the kernel does not use them. For the laptop this gives 2.6 to 3.7 ms, calculated from its own plain copy and the factor above. The rule for the first run allows 5 ms.

> **Corrected on 26 December 2026, after the first run on the laptop.** The calculated 2.6 to 3.7 ms are wrong for two of the three turned positions. Every point was right, 15,000 of 15,000 looked at for each edge, but the times were these:
>
> | The panel's edge that is up | Measured on the laptop | Compared with not turned |
> |---|---:|---:|
> | top, not turned | 1.42 ms | 1 |
> | bottom | 1.32 ms | 0.93 |
> | right | 27.03 ms | 19.0 |
> | left | 27.16 ms | 19.1 |
>
> So the rule of 5 ms has failed, by more than a factor of five, and a page that scrolls cannot be shown this way in every picture, because one picture lasts only 16.7 ms.
>
> The table says where the cause is not. The position "bottom" goes through the same code, reads the same blocks and writes the same whole lines of 64 bytes, and it is as fast as a plain copy. What differs is where the next block goes. For "bottom" it lies beside the last one, in the same sixteen rows. For "right" and "left" it lies sixteen rows further, 122,880 bytes away. The remedy of this section, whole lines, is needed but not enough; the order of the blocks counts as well.
>
> The mistake in the calculation was to carry over a factor. It had been measured on computers that wrote into ordinary memory, and nothing had shown that the display's memory behaves in the same way for a pattern of writes that jumps. The laptop's own plain copy was calculated from a measurement in the same memory, and that number, 1.42 ms, was right. Why the jumps are so expensive there was not known at that time. The next paragraphs have the answer.

**The cause (26 December 2026, a second run on the laptop).** Three places between the program and the memory chip can charge for a jump to another page: the processor's own page tables, the memory chips, which open one of their rows at a time, and the graphics device. The kernel reaches these pictures only through that device, by a range of addresses called the *aperture*, and the device looks up in a page table of its own where each page lies. The test let the same copy write into four places, chosen so that each cause predicts another pattern. The rule was written before the run: the time for "right" or "left" divided by the time for "bottom" is *dear* above 5 and *cheap* below 2.5.

| If the cause is | display, pages of 4 KiB | display, 2 MiB | ordinary memory, 4 KiB | ordinary memory, 2 MiB |
|---|---|---|---|---|
| the processor's page tables | dear | cheap | dear | cheap |
| the rows of the memory chips | dear | dear | dear | dear |
| the way through the device | dear | dear | cheap | cheap |
| **measured: bottom** | 1.48 ms | 1.56 ms | 0.84 ms | 0.82 ms |
| **measured: right** | 24.68 ms | 24.65 ms | 0.89 ms | 0.89 ms |
| **measured: left** | 24.79 ms | 24.87 ms | 0.92 ms | 1.04 ms |

The first column is the control, the slow case of the first run, and it was slow again. The pattern is that of the device. Each line that lies in another page than the last one takes 161 ns more on this way. What the device does in that time was not measured; that it reads the entry of its table from memory each time is a guess.

**The remedy.** The two pictures lie across each other, so either the writing jumps or the reading. The repaired copy goes along the rows of the panel's picture, writes without jumps, and reads the block that belongs there from the upright picture, which lies in ordinary memory with caches. A whole picture now takes 2.50 ms for "right", 3.18 ms for "left" and 1.40 ms for "bottom", and the rule of 5 ms has passed, again with every point right. Into ordinary memory the first order is the better one, 0.9 ms against 2. Which of the two pictures may be read or written in jumps depends on where it lies.

**What this means elsewhere.** The 161 ns belong to this device. The method does not: a set of cases in which every suspected cause predicts a different pattern, one of them the known slow case as a control, and the rules written before the run. A guess that fits the first observation is not yet an explanation; two of the three causes fitted it as well.

### 14.3 A wrong cause, and a right one with a wrong size

The kernel's version of this copy was correct in every point and took 2.5 ms on the AMD computer, not 1.0. The first explanation was its general loop, which serves all four edges with variable steps. Four loops with constant steps were written, and the explanation went into a comment, with the word "measured". The next measurement gave 2.5 ms again. Only the slowness had been measured, not its cause.

The cause was the test's memory. The C library's `calloc` returned a picture that began 16 bytes behind a page. Each piece of 64 bytes then falls on two lines, 48 bytes on one and 16 on the other, and no buffer is ever full. With a picture that begins at a page, as in the kernel, both versions are equally fast, and the shorter one was kept.

The size of the effect was the second lesson. On the AMD computer it is a factor of two to four. On the Intel computer it is between a tenth and a third. A statement about speed needs three parts: what was measured, compared with what, and on which processor. And no test of the points can find such a fault, because every point is right.

### 14.4 The processor, not the 3D engine

The 3D engine can turn a rectangle without extra work, since it only gets the corners of the picture in another order. The decision against it rests on energy. An engine that is awake and does nothing took 1.31 W in a measurement on this laptop, and it stays awake for two seconds after its last list. A processor takes about 1.6 W while it copies, and it copies for some milliseconds. For one changed letter the engine would need 2.6 J and the processor a few thousandths of a millijoule. The engine would win only if turning kept a processor busy for four fifths of the time. The 1.31 W was measured with the video engine; that the 3D engine takes as much is a guess, and a test for it is ready.

Where the engine is awake anyway, it should turn: a film is drawn by it, and drawing it turned costs no more.

*Added on 26 December 2026, with measured times:* a page that scrolls over the whole screen needs a copy into the upright picture (at most 1.4 ms) and a turned one (2.5 to 3.2 ms), where an upright screen needs one plain copy of 1.4 ms. That is 2.5 to 3.2 ms more for each picture, and at 60 pictures a second and 1.6 W for a busy processor 0.24 to 0.31 W (calculated), against 1.31 W for the engine. The decision stands. With the first order of the blocks it would have been different: 27 ms are more than a picture lasts, and for anything that moves the engine would have won. Such a comparison is only worth as much as the times of the code that is there, measured on the machine where it runs.

## 15. Where to look

In the repository: `book/kern/devloop/kernel/display.c` (guard, exchange, ends), `kernel/dispfake.c` (the model), `js/drivers/display.js` and `js/tests/display.js`; the ticket F12-DISPLAY with the rules that were fixed before the first measurement; the records `notes/hw-runs/2026-12-25-run34-gen2-*.txt`; chapter 17 of the book.

Outside:

- Linux 7.3, [`drivers/gpu/drm/i915/display/`](https://github.com/torvalds/linux/tree/v7.3/drivers/gpu/drm/i915/display): `skl_universal_plane_regs.h` for the planes, `intel_pps.c` for the panel's power, `skl_watermark.c` for the watermarks.
- Intel, Arc A-series (Alchemist) programmer's reference manual, [volume 12, Display Engine](https://cdrdv2.intel.com/v1/dl/getContent/774520), and [volume 2c, part 2, Registers](https://cdrdv2.intel.com/v1/dl/getContent/774482). Intel has published no such volumes for the processor in this laptop. The Alchemist engine is a close relative, and each register was compared with Linux and with the laptop.
- coreboot, [the directory of this board](https://github.com/coreboot/coreboot/tree/main/src/mainboard/framework/sunflower).

Related notes: [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]], [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]].
