---
title: "F12-OS: Who keeps the processor of an idle laptop awake"
aliases:
  - F12-POWER report
  - F12-OS speed, rest, energy and heat
  - Package C-states and display watermarks in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - power-management
  - c-states
  - rapl
  - display-engine
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who keeps the processor of an idle laptop awake

A Framework Laptop 12 stands on a table. Its screen is lit, nobody touches it, and the small operating system that runs on it has nothing to do. It takes 15.8 W. Its battery holds 50 Wh, so without the charger it would be empty after a little more than three hours. On the same laptop, with its screen lit, Ubuntu let the whole processor rest for about four of its first five minutes. Under our kernel, the counters for that rest still read 0 after hours.

F12-OS is a set of small kernels, written for this laptop and explained in a textbook. One of them, Glimmung, has a core in C and its services in JavaScript. On the morning of 25 December 2026 it learned to read what the machine takes, to ask for a speed, and to put its processors into the states of rest that the firmware offers to Ubuntu. This report follows the watts from the cores outwards: what a core saves, what it cannot save, and which part of the machine, far away from the cores, decides about the rest.

> [!summary]
> - The processor counts its own energy, and a circuit beside the battery's charger measures the whole laptop. When the first one says that work takes 7.4 W or 17.1 W more, the second one says 1.20 and 1.21 times as much. This is the evidence that both can be believed.
> - The cores are not the problem. All eight processors together take 1.0 to 1.4 W at rest. What the cores share, the large cache, the memory controller and the regulators, takes 4.2 W and stays on as long as anything keeps the *package* awake.
> - A core that is asked for 800 MHz runs at 2,084. The reason is a mechanism called Race to Halt. With one bit changed, the same request gives 798 MHz.
> - The display kept the package awake. The firmware leaves the display's *watermarks* for a sleeping memory switched off, and a kernel that takes over the firmware's picture takes over this as well. With calculated watermarks the package was in the state PC3 for 63 % of three seconds, without them never, and it took 1.15 W less.
> - The prediction for that run was fixed before it. One of its sentences was wrong, one of its rules would have been fulfilled without any effect, and one check failed although the hardware had done nothing wrong. Section 8.2 is about these three.

**Status.** Speed, rest, energy and the readings of heat and limits were measured on one laptop, in four runs of one morning. The test `package`, which shows the rest of the whole processor, ran once, with a person watching the screens. The comparison with the battery's own current has not run.

## 1. A processor that counts its own energy

Energy is power times time: one watt for one second is one joule. Intel's processors add up the joules that they use, in registers that only the kernel can read, the *model-specific registers* or MSRs. The group of counters is called RAPL. Another register, 606h, gives the unit, which is 1/16,384 J on this laptop.

| Register | What it counts | Where the number comes from |
|---|---|---|
| 611h | the *package*, that is, everything on the processor's module | the processor |
| 639h | the cores | the processor |
| 641h | the graphics engine | the processor |
| 64Dh | the *platform*, the whole laptop | a resistor beside the battery's charger |

Two readings of the first one, with the clock beside them, are enough for a power. The clock went on by 5,021,173,946 ticks, which are 2.012 s, and register 611h by 317,263 steps, which are 19.36 J. So the package had taken 9.6 W.

A counter that a processor keeps about itself needs a witness. The usual one is the current of the battery, but this laptop was on its charger, where that current is 0. The fourth counter does the job, because it is made elsewhere. A charger chip, an ISL9241, measures the current through a resistor and hands the value to the processor as an analogue signal called Psys. If the package takes 10 W more, the laptop has to draw at least 10 W more, and a little beyond that, since the regulators between the two lose a part. The rule for passing was fixed before the measurement: from rest to work, the laptop's growth is between 1.0 and 1.5 times the package's.

| From rest to work | The package grows by | The laptop grows by | Factor |
|---|---|---|---|
| one large core | 7.36 W | 8.81 W | 1.20 |
| all eight processors | 17.06 W | 20.66 W | 1.21 |

In the second run, with a monitor on a USB-C port, the factors were 1.21 and 1.22. A counter that was wrong would hardly give the same factor four times.

The same run shows what the fourth counter sees and the first one does not. With the monitor the idle laptop took 6.7 W more, and the package 0.9 W more. The monitor gets its supply from the port. This is a conclusion from two runs. Pulling the cable while the counter is watched would prove it.

### 1.1 The number that was a picture

The first reading of the morning said 19.4 W for a laptop that nobody touched. As a value for an idle laptop it was wrong. The output of the same program also said that the first processor had been awake for 29 % of the time. That was written down and not questioned.

An hour later a list of the services' work had the answer. The screen saver had used 19.6 % of a processor, all other services together 2.8 %. The saver begins after five minutes without a key, and the first reading had begun ten seconds after that. The picture was computed twenty times a second and cost 2.9 W.

The rule that came out of it is short: whoever measures an idle machine has to show that it was idle. The service that reads the counters now shows, beside the watts, the share of time in which the first processor was awake.

## 2. Four ways to wait

A processor without work could run round in a loop. Kernels do better and execute `HLT`, which stops the core until an interrupt comes. That is the shallowest of several states, the *C-states*. In C1 the core's clock stops. In C6 the core has also emptied its own caches, stored its registers in a small memory and given up its supply. A deeper state takes less, and the core needs longer until it can go on.

`HLT` leads to C1. For the others there is a pair of instructions. `MONITOR` names an address, and `MWAIT` waits until somebody writes there, or until an interrupt comes. A number in a register, the *hint*, says how deep the core may go. The firmware's table for this laptop has three entries, with the hints 0x00, 0x21 and 0x60, and promises that a core is back after 1, 127 and 1,048 µs.

The test `rest` lets one processor rest while another one waits a moment, reads the clock and wakes it. The one that was woken reads the clock before it does anything else. Each core also has counters for its time in C6 and C7, so the test learns whether it got the state that it had asked for.

| Way to wait | A large core goes on after | It had been in |
|---|---|---|
| `HLT` | 3.1 µs | C1, for 99 % of the time |
| `MWAIT` with 0x00 | 1.3 µs | C1, for 99 % |
| `MWAIT` with 0x21 | 65 µs | C6, for 98 % |
| `MWAIT` with 0x60 | 65 µs | C7 or deeper, for 98 % |

*Middle values of ten wake-ups each, one run.*

Two checks failed in the first run, both for `HLT`: it took 3 µs, and the rule had allowed 2, from the firmware's 1 µs and one for the measurement. The rule was wrong. The firmware's table says which instruction its number belongs to, and that is `MWAIT` with 0x00, where the promise holds. `HLT` reaches the same state and leaves it by a longer way. An interrupt has to arrive, and its handler has to run, before the program goes on. `MWAIT` simply ends when the watched line of memory is written.

The last line needs a remark. The firmware allows 1,048 µs for 0x60, and the core needed 65. The package never rested in this test, because the processor that did the waking was awake. When the whole package rested too (section 8), the first processor was back 118 µs after its time in one rest and 102 in another. That is more than 65 and still far from 1,048, which may cover deeper states than the ones reached here.

## 3. Where the watts are

The test `energy` held six situations for a quarter of a second each. The package's own number is divided here into the cores and what they share, and the last part is the laptop without its processor.

![The power of the cores, of what they share, and of the rest of the laptop, in six situations](_assets/idle-laptop-watts.png)

| What the eight processors do | Cores | Shared parts | Rest of the laptop | Together |
|---|---|---|---|---|
| all wait in `HLT` | 1.4 W | 4.2 W | 8.4 W | 14.0 W |
| seven in the deepest state, one in `HLT` | 1.0 W | 4.2 W | 8.1 W | 13.2 W |
| the same, but one wakes every ms from `HLT` | 1.7 W | 4.1 W | 8.8 W | 14.6 W |
| the same, but it wakes from C6 | 1.1 W | 4.2 W | 8.3 W | 13.6 W |
| one large core computes | 8.5 W | 4.5 W | 9.9 W | 22.8 W |
| all eight compute | 18.1 W | 4.5 W | 12.0 W | 34.7 W |

*One run on the laptop, without a monitor, on the charger, 250 ms for each line. The figure is drawn from `_assets/idle-laptop-watts.txt`.*

The second line is the important one. Seven of eight processors are as deep in rest as they can be, and the package takes 0.4 W less. The cores are down to 1.0 W, and 4.2 W are left. They feed what the cores share: the last cache, the ring that connects the cores to it, the memory controller, clocks and regulators.

These parts have states of rest of their own, the *package C-states*, PC2 to PC10. A kernel cannot ask for one. It asks for core states, and the processor works out the rest. The package goes no deeper than the least deeply resting core, and then only as deep as the graphics, the display and the devices allow. Seven counters say how long it was in each state. After hours under our kernel, all seven read 0.

The third and fourth lines are about a habit. Our kernel looks round a thousand times a second. Waiting in `HLT` in between costs the laptop 1.4 W more than not waking at all. Waiting in C6 costs 0.3 W, and it delays the answer to an interrupt by some 60 µs.

## 4. A request that was not obeyed

There is a second way to save energy in a core: work more slowly. A core needs less voltage at a lower speed, so every step takes less energy. A kernel asks for a speed with a number in register 199h, in steps of 100 MHz. The first run asked for 8, which is 800 MHz, and a large core ran at 2,069.

The same run also tried six numbers, and the laptop knew only two answers. A later run set one more bit:

| Number in 199h | As the firmware left the machine | With bit 20 of 1FCh set |
|---|---|---|
| 4 | 1,833 MHz | 399 MHz |
| 8 | 1,895 MHz | 798 MHz |
| 11 | 1,895 MHz | 1,097 MHz |
| 12 | 4,489 MHz | 4,489 MHz |
| 20 | 4,489 MHz | 4,489 MHz |
| 45 | 4,489 MHz | 4,489 MHz |

*A large core. A small one gave 1,901 to 1,951 MHz for the first three numbers without the bit, and 399, 797 and 1,096 with it. For the last three it gave 3,230 to 3,281 in both cases.*

**The upper half is Race to Halt.** Intel's description of its firmware's settings for this generation says it in two sentences: "RTH will dynamically increase CPU frequency in order to enter pkg C-State faster to reduce overall power. (RTH is controlled through MSR 1FC bit 20)". Below a certain speed the processor runs faster than asked, so that everything can rest sooner. The bit was 0 here, which leaves the mechanism on. The rule for the proof was fixed before the scene existed: with the bit set, 800 MHz to one percent. The answer was 798 MHz on both kinds of core.

**The step from 11 to 12 is the border of turbo.** Register 64Ch holds the *turbo activation ratio*, the highest number that still means a speed. It reads 11 here. Every larger number means "as fast as heat and power allow", which is 4.5 GHz for one large core. The firmware asks for 12. By the data sheet 12 is this processor's base frequency, 1.2 GHz, and a reader of the register would expect a slow machine. Between 1.1 GHz and everything there is no request at all in this register. The manual describes the field and does not say what a request above it does. Linux has it in code: it takes 64Ch as the end of its range without turbo.

### 4.1 The newer way of asking

Newer Intel processors can choose their speed themselves. The kernel names a range of *levels* and a preference, and the processor does the rest: hardware-controlled performance states, or HWP. Only a reset switches it off again, so its test came last in a session. It gave each core one level as both ends of the range:

| Level | 5 | 10 | 15 | 20 | 30 | 40 |
|---|---|---|---|---|---|---|
| a large core, level × 78.741 MHz | 394 | 787 | 1,181 | 1,575 | 2,362 | 3,150 |
| it ran at, in MHz | 399 | 698 | 1,097 | 1,496 | 2,294 | 3,092 |

Here the speeds between 1.1 and 4.5 GHz exist, and no Race to Halt raises a request: the processor keeps to the maximum. The factor 78.741 comes from Linux. The test had expected 787 MHz for level 10, give or take 60, and two of its 16 checks failed. A core runs only at whole multiples of its 100 MHz clock, and between two of them a large core takes the lower one. Whoever needs at least 800 MHz has to ask for level 11.

## 5. Is it better to hurry?

Slow work takes less energy for each step but lasts longer, and everything that must stay awake is paid for longer. The opposite plan is to hurry and then rest. The comparison needs a core that is really slow, so it became possible only with the bit from the last section. The same 20 million steps of work, each time followed by rest until 150 ms have passed:

| Speed | Work | Energy of the work | Rest | Energy in 150 ms |
|---|---|---|---|---|
| 798 MHz, as asked | 150.3 ms | 1,012 mJ | none | 1,012 mJ |
| 2,084 MHz, the processor's own choice | 57.6 ms | 439 mJ | 92.8 ms | 1,033 mJ |
| 4,489 MHz | 26.7 ms | 361 mJ | 123.6 ms | 1,152 mJ |

*One run. Work and its energy are measured. The last column adds the rest at the 6.4 W that the idle package took in the same run.*

*(Note of 26 December 2026: the 6.4 W were measured while every processor asked for full speed. Section 13.2 says what that does to this table, and 13.6 has a better one.)*

The energy of the work alone favours the fastest run, and that is where a careless comparison would end. But the package goes on taking 6.4 W afterwards, and so hurrying loses here.

The result depends only on the power of that rest. Two of the lines cross at 2.5 W and at 6.2 W. If the package took less than 2.5 W between two pieces of work, the fastest run would be the cheapest. Above 6.2 W the slowest one is. Between the two it is the speed that the processor had chosen by itself. The name of the mechanism says which case it is made for: Race to Halt pays when the halt is deep. Under our kernel it is not.

Both ways of saving, resting and working slowly, end at the same place. The package has to rest.

## 6. The same laptop, another kernel

It was possible that this laptop's package could not rest at all with a lit screen. Then Ubuntu ran on it, with the panel and a monitor lit, the same two screens on which Glimmung had shown its pictures. About five minutes after its start, its counters said:

| State | Ubuntu | Glimmung |
|---|---|---|
| PC2 | 41.5 s | 0 |
| PC3 | 21.1 s | 0 |
| PC6 | 188.0 s | 0 |
| PC7 to PC10 | 0 | 0 |

So a lit laptop can rest for most of the time. This comparison is worth more than any single measurement here. It takes the hardware, the processor's generation and the screens out of the list of possible reasons, and leaves the kernel.

What does the package wait for? Each state needs the next part of the machine to be ready:

```mermaid
flowchart TD
  C["cores: all eight in C6 or deeper"] --> P["package: PC2, then PC3 and deeper"]
  P --> M["memory: refreshes itself, nobody can read it"]
  M --> B["display buffer: enough points until the memory is awake"]
  B --> W["watermarks: how many points are enough"]
  C -.- c1["Glimmung: the first processor waits in HLT, C1"]
  W -.- w1["Glimmung: levels 1 to 5 off, as the firmware left them"]
  style c1 fill:#f7d9dc,stroke:#c0392b
  style w1 fill:#f7d9dc,stroke:#c0392b
```

The first link is known from section 3. The graphics engine is not in the way: a status register says that it is in its own state of rest, although our kernel has no driver for it. The memory is the interesting one. In PC3 it refreshes itself, and nobody can read it. And one part of a resting laptop reads it all day.

## 7. What a lit screen needs

The display engine sends the panel 162 million points in a second, four bytes each, also when the picture has not changed for an hour. It does not fetch them one by one. It has a buffer of 1 MiB for the panel, enough for 137 rows. Another part of the project has watched how it is filled, by painting single rows at a chosen moment of a frame and looking whether the panel still got the old ones. Rows 0 to 140 were fetched within 40 µs of the frame's beginning, the next ones after 2.79 ms, row 540 after 6.83 ms. The engine fills its buffer in a burst about every 2 ms, and in between it does not need the memory.

In these pauses the memory could sleep. But it needs 54 to 158 µs to wake up, depending on how deeply it slept, and the panel does not wait. So the engine has to be told how much must be left in the buffer at the moment when it calls for more. That number is a **watermark**. There is one for each depth of the memory's sleep, called a *level*. Level 0 belongs to a memory that is awake, levels 1 to 5 to a sleeping one. A level can be switched off, and then the memory may not sleep that deeply. It must be on for every picture on every screen, or it does not count.

The firmware writes level 0 and leaves the others off. Intel's manual asks for that, as simple settings for the time before the operating system, and adds: "This will not allow package power saving states". A driver for the display calculates the levels. A kernel without one, which paints into the firmware's picture, gets a working screen for nothing and pays for it all day. Glimmung had even read and logged these registers, hours before, and nobody had asked what they meant.

Intel has published no such manual for the graphics of this processor. The one used here is for Alchemist, a graphics card. Linux gives both the same display version, 13, and that is the reason to trust it. The next two sections show how the trust was tested.

### 7.1 Calculating a level

Take level 1. The memory needs 54 µs, the picture has 1,920 points of four bytes in a line, and the panel gets 2,140 points for a line, pause included, at 161.79 MHz.

```text
a line on the panel     2140 / 161.79 MHz     = 13.23 µs
lines in 54 µs          54 / 13.23 = 4.08       rounded up: 5
a line in the buffer    1920 x 4 / 512        = 15 blocks, and one more,
                                                since it may begin inside a block: 16
level 1                 5 x 16 + 1            = 81 blocks, 5 lines
the register            on | 5 << 14 | 81     = 80014051h
```

A level needs a tenth more than it says, and it must fit into the picture's share of the buffer, 2,048 blocks here. There is one more condition. In the pause between two pictures, 794 µs on this panel, the engine has to fill the buffer from the beginning. A line for the start, the time of the memory and the lines of level 0 must fit into the pause. If a level does not fit, it stays off, and so do all deeper ones.

This is the core of the function, simplified for a picture that is not stored in tiles:

```c
for (u32 i = 0; i < WM_LEVELS; i++) {
    /* what happens in this time, in points */
    u64 points = up((u64)us[i] * s->khz, 1000);
    u32 lines = up((u64)us[i] * s->khz, s->line * 1000);
    u32 blocks = lines * (up(s->width * s->bytes, 512) + 1) + 1;
    if (!i) first = lines;
    fits = lines <= 255 && blocks + up(blocks, 10) < s->share &&
           (!i || (1 + first) * s->line + points <= s->pause * s->line);
    if (!fits) break;
    values[i] = 1u << 31 | lines << 14 | blocks;
}
```

The times cannot be calculated. They belong to the memory and the board, and Linux asks the processor's power controller for them. We took the ones that Linux had printed on this laptop.

### 7.2 Three witnesses before the first write

A level that is too low lets the buffer run empty in the middle of a line, and the panel gets a wrong point. So the function was compared with three independent results before anything was written:

- With Ubuntu's kind of picture it returns the four values that Linux had written into this laptop's registers, two for the panel and two for the monitor.
- With our picture it returns the level 0 that the firmware had set, 80004011h.
- With 38 µs it returns 8000C031h. The firmware keeps that value in a register behind level 5. It is the firmware's own watermark for the moments in which the memory changes its speed.

The third one had not been looked for. It turned up when the registers behind the levels were read to make sure that nothing there was in the way.

### 7.3 The next holder

By the data sheet, Glimmung will not reach PC6 even with the right watermarks. It has a table for the USB-C controller inside the processor: while that is switched on, in the state D0, the package goes to PC3 at most. Under our kernel it is switched on, and in the run of section 8 the package did stop there. This line corrected a prediction that had already been sent out, "Ubuntu's C6 will come as soon as all cores rest". It had been made before the display's manual and this table had been read.

## 8. A test that may show wrong points

The test `package` does two things that no other test does. It lets all eight processors rest at once, without a guard among them, and it writes the watermarks. Both can go wrong in ways that a program does not notice, so most of the design is about the way back.

**Who wakes the machine?** The first processor's own timer should. A bit in the processor says that it goes on counting in deep states, but nobody had tried it here with a resting package. Behind it is a second alarm, a timer in the chipset, whose interrupt comes from outside. Behind that is the watchdog, which resets the laptop. The test reads the watchdog's count before and after the rest, and so it also answers a question from another part of the project: does the watchdog go on counting while the package rests?

**In which order are the registers written?** The engine stores the written values and uses them only from the next frame on, after the picture's address has been written once more.

```text
1  compare: our own level 0 and the time of a line must be what the firmware set,
   and the buffer must be shared as the calculation assumes; otherwise stop
2  Intel's repair: four bits in register 46434h
3  erase the engine's old notes about an empty buffer
4  levels 1 to 5, from the lowest up, for every screen that is on
5  the address, with the value that it has already
6  if a screen stands still after that: the way back at once

back: levels 5 to 1 off, the address, one frame of waiting on every screen;
      the four bits stay until the next reset
```

The second step was missing at first. Intel publishes a list of known mistakes in its display engines, and one entry concerns the moments in which the memory changes its speed: an addition there does not work, and software shall switch it off with four bits when it starts the display. The program had only checked for these bits and would have refused without them. On the laptop they were not set. The firmware leaves the memory awake, so nobody had noticed. Linux sets them at every start. The bits are the one thing that the test does not put back. Until every screen has begun a new frame the old levels still count, so clearing the bits would need the right moment, also after a crash; and Linux never clears them. Whoever copies the watermarks from another system has to look for what that system wrote before them.

The way back is also taken at the end of the kernel, when a screen is unplugged, and as the first act after a crash. The function that guards the display's registers accepts exactly two values for a level, the one that was found and the one that was calculated, and only while the test runs.

**What counts as a success?** The rules were written down before the first run on any machine:

- With the firmware's watermarks, the package is never in PC3 or deeper. The prediction beside this rule said: moments of PC2 at most.
- With ours, it rests for at least half of three seconds, in PC2 and PC3 together.
- The engine notes no empty buffer. The checksum of the picture is the same before, after, and in each frame of one second, in which the first processor wakes every millisecond to collect them.
- The watchdog's count falls by four to six steps of 0.6 s in both rests.

A person beside the laptop looks for flicker, because the checksum is calculated in the engine and not on the glass.

In the simulator, 22 of the 23 checks pass. The levels were written into an imitation of the display engine, 59 frames had the same checksum, the firmware's values came back, and the watchdog's count fell by five steps both times. The check that fails there is the rest itself, because a virtual processor has no package states. That is exactly the one that matters.

### 8.1 What the laptop answered

The test ran once, with the panel and a monitor lit:

| The first processor; the other seven rest in `0x60` | Watermarks | PC2 | PC3 | Package | Laptop |
|---|---|---|---|---|---|
| rests for 3 s | the firmware's | 99.9 % | 0 | 5.16 W | 19.71 W |
| rests for 3 s | ours | 37.0 % | 62.9 % | 4.01 W | 17.65 W |
| is up every millisecond, for 1 s | ours | 47.7 % | 33.4 % | 5.47 W | 19.00 W |
| is up every 10 ms, for 0.5 s | ours | 38.6 % | 59.2 % | 4.14 W | 17.84 W |

The conclusion was right. Between the first two lines only the watermarks and the four bits of Intel's repair have changed, and PC3 went from nothing to 63 % of the time. The checksum was the same in 59 frames, no buffer had run empty, and the person beside the laptop saw no flicker. The watchdog went on counting in both rests.

The memory has to wake up whenever a buffer is filled. The panel's part of the buffer holds 137 rows of 13.23 µs and the monitor's 68 rows of 14.81, so there are 1.54 fillings in a millisecond. The 37 % in PC2 are then 0.24 ms for each. This is a calculation from one number, and nobody has measured a single filling.

The last two lines show what a kernel pays for looking round. A hundred times a second costs 0.13 W more than resting, a thousand times 1.45 W: 1.3 and 1.5 mJ for each time. A kernel with a tick of a millisecond loses more by it than the watermarks save.

The laptop's own numbers cannot be split further. It took 2.06 W less with the watermarks, and the regulators explain only 1.2 times the package's 1.15. The memory chips, which the package's counter does not see, may explain a part of the rest. But from the second line to the third the package takes 1.45 W more and the laptop only 1.35, so something else changed by some tenths of a watt in the meantime. To separate the two, the first two lines would have to be measured in turn, several times.

### 8.2 Three things that were wrong with the test

**The prediction.** PC2 was not a matter of moments. The data sheet describes three ways into this state, and the second is a stay: everything rests, but "constraints" forbid every deeper state. The prediction had been built on the first one alone.

**A rule that both sides pass.** "In PC2 and PC3 together for at least half of the time" was the rule for our watermarks. The rest with the firmware's would have passed it as well, with 99.9 %. If the watermarks had had no effect at all, the test would have reported success. What proves the effect is PC3 alone, and the test asks for that now. The question to ask of each rule in advance is which result of the comparison would break it.

**A check that asked who rang.** 22 of 23 checks passed. The one that failed said that the first processor's own timer had not woken it. It had counted the interrupts on the line of the second alarm, the HPET, and found at least one. But the processor was back 0.1 ms after its time in both rests, and the HPET was set to 300 ms after it. So the timer had worked, and something else had used the line. An input of the I/O APIC is a wire that several devices can share, and the chipset's data sheet advises against an edge-triggered HPET there. What rang is not known: the test had written down neither how often nor when. It asks for the delay now, and logs the rest.

The search for the reason showed something worse. The function that switches the second alarm off also closes its input, and nobody opened it again for the next scene. So three of the four scenes had no second alarm, only the watchdog. No simulator run had shown it, because the alarm is needed only if the first one fails. So the first timer was broken on purpose, in a copy of the kernel in the simulator, and the repaired alarm failed again: it rings once, but a scene has more than one rest. Now the processor stays awake after it was needed, and the broken copy comes through. A second alarm has to be tested by itself, with the first one switched off.

## 9. Mistakes, and what found them

| The mistake | What found it |
|---|---|
| 19.4 W for an "idle" laptop, with a screen saver at work | a list of the services' work, an hour later; the proof had been in the first output |
| the firmware's 1 µs applied to `HLT` | the failed check, and then the firmware's own words beside the number |
| "asked for 800 MHz, it runs at 800 MHz" as a rule | the failed check; a second scene with one bit changed turned the guess about the reason into a result |
| "moments of PC2 at most", and a rule for success that the comparison would have passed too | the run on the laptop, and reading the data sheet's table to its end |
| three of four scenes without the second alarm | reading the code for the reason of another failed check |
| level 10 of a large core expected at 787 MHz | the failed check, and the other five levels of the same run |
| "the package will reach C6 when all cores rest" | the display's manual and one line of the data sheet, both read after the sentence had been sent |
| after the way back, the guard still let the watermark values pass | the full form of a test on the development computer, which tries all values for each register; its quick form had passed |
| "a screen that stops after the writes leads back" had a check that stopped the screen before the first write, so nothing was tested | a new expectation in the same check, which failed |
| the pixel clock came out wrongly on a loaded computer, because the program took six frames for four | the simulator; the kernel refused to write, as it should when its own numbers do not fit the firmware's |

Several were found by a check or a rule that was itself wrong. In each case the old rule stands in the design document beside the new one, with the measurement that changed it. A rule that is changed silently after a failure would be worth nothing.

## 10. Heat, limits and other people's tables

The same ticket read what the machine says about its limits. The processor's registers say 20 W for a long time, 55 W for a short one, and 100 °C, and Ubuntu reads the same. A PCI device inside the processor repeats these limits in its memory, for software that must not read registers of the processor. Under Glimmung both places agree. Under Ubuntu the device says 15 and 40 W, and the registers still 20 and 55. So these are two places and not one with two addresses. Which of them the processor obeys when they differ, none of the sources says.

A second device gives access to telemetry, thousands of bytes of counters. No description of their layout was found for this processor; Intel publishes one for later ones. Three words could be named by comparison: a register was read, then the area, then the register again, and the word had to lie in between. Two of them are the laptop's and the package's energy. The same method could name more of them.

The processor can also describe its own cores. The *hardware feedback interface* writes a table into memory with a speed and an efficiency for each processor, for four kinds of programs. For code without vectors the large cores have 58 and the small ones 33. Two of Intel's kernel developers have shown the arithmetic behind such numbers for an earlier processor, and with this laptop's highest clock it gives the four speeds of our large cores exactly.

## 11. What holds elsewhere

- **RAPL** is not Intel's alone. AMD's processors have counters for the package and for the cores with register numbers of their own; Linux reads both kinds in one driver, `intel_rapl_msr.c`. The platform counter works only if the board supplies the signal, so compare it with the package before trusting it.
- **A request for a speed is a wish.** Race to Halt, the turbo activation ratio and hardware-controlled speeds all come between the request and the clock. The actual speed has to be measured, with the pair of counters APERF and MPERF.
- **Package states need everybody.** The question "why does it not rest" is answered by going through the list of the parts that may object. The counters of the package say how far it gets.
- **Watermarks are not Intel's alone either.** The blocks and levels described here are those of Intel's processors since Skylake; that is how far back this file of Linux goes. AMD's display engines have, by the names of their registers, a watermark for entering the memory's self-refresh and one for leaving it. The numbers differ, the reason does not.
- **A firmware's simple settings are made for the time before an operating system.** Whoever keeps using a device as the firmware left it should read what the firmware was told to leave out.

## 12. Limits and open questions

- All numbers come from one laptop and one or two runs, with 250 ms for each situation in the table of watts. They are good enough to tell 4 W from 1 W, and not for small differences.
- What Ubuntu takes at rest was not measured. Its package rests, but how many watts that saves on this laptop is unknown. A script for it is ready and needs the owner's password.
- `package` ran once, with two screens and in one order of its scenes. What rang on the second alarm's line is unexplained.
- HWP was tried with fixed levels only. How the processor chooses inside a range, and what the preference changes, was not measured.
- The comparison of the platform's counter with the battery's own current needs the charger's cable pulled for half a minute.

### 12.1 What should follow

The kernel's way of waiting can change in four steps, each with its own proof. First, the first processor waits for its next millisecond in C6 and not in C1. Second, the processors that have no work rest in the deepest state and not in `HLT`. By the measurements of the second run these two together would save 0.7 W in the package and 1.5 W in the laptop. Third, the watermarks stay on and are calculated again whenever a screen comes or goes, and the USB-C controller is switched off while nothing is plugged in. Fourth, the kernel gives up its thousand looks round in a second and sleeps until the next timer or interrupt. That saves the most, but only after the other three, and everything that the kernel notices by looking has to get an interrupt first.

### 12.2 Working rules

- Show that a machine is idle before writing down what it takes at idle.
- Give every counter a witness that does not come from the same circuit.
- When hardware does not obey a request, collect candidates for the reason, choose the one that can be switched off, and fix the expected result before switching it.
- Compare with another system on the same machine. It excludes more possible reasons than any test of one's own.
- Before writing a calculated value into a device, let the calculation reproduce values that somebody else has written there.
- Write a prediction down before the run, and leave it there when it was wrong.
- Ask of each rule for success whether the comparison would fail it. If not, the rule shows nothing.
- A check that counts events should also write down when they came.

## 13. Added on 26 December 2026: requests, a wrong zero, and two things that are built

This section continues the report. The first two parts are measurements of the afternoon of 25 December that belong to sections 4 and 5. The last two describe what was built on the morning of the 26th. That has not run on the laptop, and each part says so.

### 13.1 One processor's request changes nothing

Section 4 asked all eight processors for the same speed. A program that wants to work slowly, such as one that paints a screensaver, would rather ask for its own processor alone. Does that help? The test got a scene for it. Processor 0 asks for 800 MHz, the seven others go on asking for everything, and the pair of counters APERF and MPERF says how fast processor 0 really runs:

| Who works beside processor 0 | Processor 0, which asks for 800 MHz |
|---|---|
| nobody; the seven others rest in HLT | 4,489 MHz |
| the other half of its own core | 4,489 MHz |
| another large core | 4,190 MHz |

The request has no effect, even in the first row, where nobody else has any work. A resting processor still holds the request that was written into its register last, and it still counts. Section 2 has the reason why this is possible: in the state C1, which HLT enters, the clock of a core stands still and nothing else changes. That its request goes on counting is an inference from the table. Whether a core in C6, which has given up its voltage, loses its say was not measured.

The practical consequence is a rule for kernels. A low speed is a decision for the whole processor. Somebody who sees all programs has to take it and write it on every processor. In Glimmung this is a function of the kernel now, and a program asks for it instead of writing a register. It is switched off until somebody has measured what it saves.

The same run measured how long a change takes, by writing the request and then reading the present ratio in register 198h until it differs, ten times in each direction. From full speed down it takes 36 to 52 µs, and back up 64 to 82 µs, on both kinds of core. During such a change the reading processor could not look at its register for up to 51 µs. That fits a clock that stands still while voltage and frequency change, but the test cannot prove it.

### 13.2 946 millijoules that were called zero

The log of that run contains this line, shortened:

```text
a small core, asked for 800: 798 MHz; 150367 us for the work;
meanwhile the processor took 946 mJ, 0 more than at rest
```

A core that works for 150 ms and costs nothing is impossible. The arithmetic was right, and one of its two numbers was measured in the wrong situation.

The test had measured rest once, at its beginning: 6,416 mW. At that time every processor asked for full speed. In 150.4 ms such a rest takes 965 mJ, which is more than the 946 mJ that the package took while a core was working. The program cut negative differences off at 0, and so the line says 0.

The explanation follows from the same property of C1 as in 13.1. The clock stands still and the voltage stays. The voltage belongs to the speed that is asked for. So a package rests more cheaply when everybody asks for little, and rest under one request may not be subtracted from work under another one. This is the likely explanation and has not been measured directly.

The mistake had already done damage. An earlier run gave 47 mJ for the same slow work, and the textbook said that a step costs four times as much at 4.5 GHz as at 0.8. The next run gave 6 mJ. Both are differences of two numbers near 1,000, measured under different conditions. The sentence is gone, and the price of slow work alone is unknown until the repaired test has run. It measures the rest again after each change of the request.

What remains of the table in section 5? The totals in its last column consist of measured work and a calculated rest at 6.4 W. The first row has no rest, so its 1,012 mJ stand. The third row's rest belongs to a request for everything, which is how it was measured. The middle row is the doubtful one. Its processors asked for 800 MHz, so its rest was probably cheaper than 6.4 W, and its total of 1,033 mJ is an upper limit. The slow run and the processor's own choice were only 21 mJ apart. Which of the two is cheaper is therefore open. That the fastest run is the most expensive of the three is not touched by this.

Two rules come out of it. A difference needs both of its numbers from the same conditions. And a program that replaces an impossible negative number by 0 hides the only sign of such a mistake. The test now prints how much *less* than rest the work took.

### 13.3 Waiting for microseconds without the kernel

*Built on 26 December, and switched off. This section was written before the first run on the laptop; section 13.7 has the measurements.*

Sections 2 and 6 are about processors that have nothing to do for milliseconds. Programs also wait for much shorter times. A thread wants a lock that a thread on another processor holds, and gets it back after a microsecond or two. It can read the lock's word in a loop, at full speed. Or it can ask the kernel to be woken. In Glimmung the kernel runs on the first processor only, so a thread elsewhere needs a trip for each question: 5.2 µs from a small core, 3.3 µs from a large one.

Intel's processors since the 12th generation of Core have three instructions for the time in between. `UMONITOR` watches the 64 bytes around an address. `UMWAIT` rests until somebody writes there, until a given time, or until an interrupt. `TPAUSE` does the same without watching. Programs may use them without a system call. The order matters:

```text
end = now + 5 us
do:     umonitor [word]                      watch
        if (word != value) return CHANGED    look
        umwait(end)                          rest
until   now >= end
ask the kernel to sleep until somebody wakes this word
```

If the program looked first and watched afterwards, a write between the two would be missed: the look came too early for it, and the watching too late.

The 5 µs are the price of the trip. A thread that waits as long in place as the other way costs never pays more than twice what the better choice would have cost, whatever the wait turns out to be. For words whose waits are always long, such as a decoder's wait for the next picture, a small table remembers failures: after each one, the next 1, 3, 7 and up to 63 waits at that word go to the kernel at once.

The kernel contributes three things. It limits a single rest with register E1h, to 100,000 ticks or 40 µs, which is Linux's value too. It writes the processor's number into a register that the instruction `RDTSCP` returns together with the time, so that a thread on the first processor knows, without a call, that it must not wait there. And it says in a page that every program can read how long waiting in place is allowed. That number is 0 until the measurement has shown that all of this is worth it.

The rules for that measurement were written before the code: the limit has to end a rest after 40 µs and has to say so in the carry flag; the thread has to go on within 1 µs after a write from the lighter rest and within 2 µs from the deeper one; and the package has to take less than with a loop, by more than three times what two equal phases differ. If the first rule fails, nothing else is tried.

### 13.4 Fewer watts before the processor brakes itself

*Built on 26 December and switched off. The temperatures are measured, the hour of load is calculated. The rule in its present form has passed its first test on the laptop; ten minutes of full load are still to come.*

At 100 °C the processor lowers its speed by itself, and no software can prevent that. A kernel that lowers the power limit earlier adds no safety. It decides how the processor becomes slower: a watt at a time, and not in jumps.

A record of one minute of full load, second by second, shows what such a rule has to respect. When a limit of 15 W took hold, the package went from 21.4 to 14.7 W, and the temperature fell from 84 to 77 °C within three seconds. So about one degree for each watt follows at once. The rest, which the heat pipe and the case store, follows over minutes. A rule that reacts every second would lower the limit several times before it could see the effect of the first step, and would then have to take the steps back.

| Condition, looked at every 500 ms | Action |
|---|---|
| 90 °C or more, and the last step was 5 s ago | one step down |
| 96 °C or more, and the last step was 1 s ago | one step down |
| below 83 °C for 20 s without a break | one step back |
| otherwise | nothing |

The first step makes the limit for short times equal to the one for long times. Each further step takes one watt from both, down to 8 W.

Whether such a rule swings can be calculated. The kernel's real code ran on another computer against a small model of the laptop, with three parts that store heat, fitted to two measured runs at six moments to within 3 °C. With the firmware's 20 W the calculated temperature passes 100 °C within an hour. With the steps it reaches 90.2 °C, the limit changes five times in the first ten minutes and not at all in the following fifty, and the package takes 16.0 W in the mean. The model is made from two minutes of measurement. It supports the statement that the rule comes to rest, and it does not say how hot the laptop gets.

The model itself contained a mistake that its checks could not find. It had first been fitted to "60 to 77 °C in the first second". No run did that: one went from 60 to 72, another one from 65 to 77, and the sentence had joined the beginning of the first with the end of the second. All checks passed, because they compared the model with the same wrong number. It was found when the sentence was written a second time, for the textbook, with the record open beside it.

**A peak is not heat (added on 26 December, early afternoon).** The rule above compared each single look with its borders, and on the laptop it failed. The test sets the borders just above the temperature at rest and lets one processor calculate. The limit went down two steps, as it should. Then the program ended, and the limit went on down for six more steps, to 8 W, with nobody calculating. The kernel's log showed looks of 66 to 73 °C between looks of 58 and 59.

The temperature was then recorded every 100 ms, 1,200 looks for each kind of work:

| Work | Lowest | Middle | 95 of 100 below | Highest |
|---|---|---|---|---|
| none | 57 °C | 59 °C | 60 °C | 74 °C |
| one processor calculates | 64 °C | 73 °C | 75 °C | 84 °C |
| seven calculate | 74 °C | 76 °C | 81 °C | 87 °C |

The register tells the temperature of the hottest place of the chip at that moment. This place is small and follows its own watts within milliseconds. At rest there were eight peaks, nearly all in a single look, and the time between any two was a multiple of five seconds: some program works for a moment. In the high ones the package had taken 1.6 J more than usual, which is what one busy processor takes in about 0.2 seconds. So the peaks are real, and they say nothing about the heat of the laptop.

The record made it possible to compare rules without the laptop. Each rule got one look of every five, from five different beginnings:

| What is compared with the borders | Wrong steps at rest | Wrong steps with one processor at work |
|---|---|---|
| one look | 1 to 2 in two minutes | 1 to 8 |
| the mean of the last four | 0 | 0 to 1 |
| the middle one of the last five | 0 | 0 to 8 |
| the lowest of the last four | 0 | 0 |

That the middle one of five can fail has a reason worth knowing. Something else on this laptop also happens twice a second, and with one processor at work every fifth look is 1.3 to 1.5 °C higher than the others in the mean. A rule that looks at a fixed distance can meet this moment each time. The lowest value is the one that such a coincidence disturbs least.

The kernel now compares the lowest of the last four looks, which means: the processor has been so hot for two seconds without a pause. In the model with the recorded peaks laid on top, the old rule changes the limit 100 times in fifty minutes, and the new one never. The model of the first version could not show the mistake, because its temperature was smooth: it contained what its author had thought of. In the afternoon the new rule passed the test that the old one had failed: two steps down at 66 and 67 °C while one processor calculated, none after the work had ended, and both steps back at 58 and 57 °C.

### 13.5 What is open

- The price of slow work was the first point of this list. Section 13.6 has it since the same day.
- Whether a processor in C6 still has a say in the speed of the others.
- Every number about `UMWAIT` and `TPAUSE` on this processor. Intel gives none.
- Taking single processors out of work and bringing them back while the others go on, and pages of 2 MiB for programs that use much memory. Both are planned and not built. The first has become cheap: since a run of 26 December the kernel starts all seven other processors in 62 µs, or 107 µs after a rest of 3 ms, and a hundred times in a row none of them needed a second try.
- Whether a watt less in time leaves more work for the same heat than the processor's own brake.
- Whether the text screen can be had for nothing. The record of section 13.4 also has the energy of each tenth of a second, and once a second the package took 0.33 J more, 0.33 of the 5.18 W at rest. The first guess was the clock on the desk, which changes only once a minute. The second was a small curve on the desk that is painted anew each second. A run of the afternoon compared them: 4.67 W with the desk, 4.65 without the curve, and 4.97 with the text screen, which alone has the rhythm. Both guesses were wrong. The first record had been made with the text on the panel, and it could have told so, because it lists the services that were busy: three of them work only for the text screen. The cause is a service that asks some thirty others for their state once a second, and one of these looked for the longest path through a start that was over hours ago. Both are changed.
- **Measured on the same afternoon:** with somebody at the keys the text screen takes 0.25 W more than a screen without tiles, and 0.04 W after a minute without a key, when it is painted every five seconds. One painting costs 0.24 J, which explains both numbers. The services calculate for only about 40 mJ of it, and who takes the rest is not known. The test nevertheless ended with "failed" by its second rule, which compared the highest of ten looks with the second highest and called the second one chance. For noise alone that ratio is 1.4, calculated from 20,000 random phases, and the rule allowed 1.5. It would have refused one quiet run in four. The verdict was not changed afterwards; later runs have another rule.

### 13.6 The price of slow work, measured (26 December, noon)

The repaired test has run. It did 120 million cycles of work at three speeds on each kind of core, and measured rest again after each change of the request:

| Speed | Energy of the package | More than at rest |
|---|---|---|
| large core, 798 MHz | 894 mJ | 77 mJ |
| large core, 2,239 MHz, the processor's own choice | 371 mJ | 80 mJ |
| large core, 4,489 MHz | 339 mJ | 191 mJ |
| small core, 798 MHz | 862 mJ | 46 mJ |
| small core, 2,478 MHz, the processor's own choice | 356 mJ | 92 mJ |
| small core, 3,289 MHz | 342 mJ | 138 mJ |

So a step of work costs a large core 2.5 times as much at full speed as at 798 MHz, and a small one three times. The test also did a quarter of the work at six speeds. Four times those numbers differ from the table by up to 14 mJ, and that is how good such a difference is.

Rest took 5.27 to 5.41 W while everybody asked for a low speed and 5.50 to 5.59 W while everybody asked for a high one. The direction is the one that 13.2 expected, but the size is smaller. It explains 26 of the 65 mJ that were missing in the line with the 946. For the remaining 39 there is no explanation yet.

Section 5 can now be answered as well. Over the same 150 ms the slow run took 894 mJ, and the processor's own choice with the rest behind it took 371 + 523, which is 894 too. They are equal in this run, because its rest of 5.4 W lies exactly on the border between them. The fastest run took 1,019 mJ.

A reader of the log can be misled here, and one was. It has two rows "asked for 800" for each kind of core, one with 2,239 MHz and one with 798. Between them the test switches Race to Halt off, and the rows did not say so. Now they do.

### 13.7 Waiting without the kernel, measured (26 December, noon)

The three instructions of section 13.3 have run on the laptop. They wake a thread 25 to 50 times as fast as the kernel does. For as long as the wait lasts, they cost 1.4 W on a small core and 3.8 W on a large one. They are a price for speed, and right for waits of a few microseconds only.

The table has two measurements. "Later" is how long after the write the waiting thread went on, the median of 2,000 waits. The watts are the package's while a thread waits for a word that another thread writes once a millisecond, the mean of two phases of twelve seconds:

| Way to wait | small core: later | small core: package | large core: later | large core: package |
|---|---|---|---|---|
| a loop | 108 ns | 10.02 W | 19 ns | 14.59 W |
| a loop with `PAUSE` | 122 ns | 9.95 W | 44 ns | 12.92 W |
| `UMWAIT`, state C0.1 | 107 ns | 9.26 W | 89 ns | 12.94 W |
| `UMWAIT`, state C0.2 | 104 ns | 9.27 W | 190 ns | 11.78 W |
| the kernel | 5,437 ns | 7.84 W | 4,490 ns | 7.97 W |

Intel's manual says that C0.2 saves more than C0.1 and takes longer to leave, and gives no numbers. On this laptop that is true for the large core only. There C0.1 takes as much as a loop with `PAUSE` and wakes later, so it has no use, and C0.2 saves 1.1 W for a tenth of a microsecond. On the small core the two states are equal in both respects. The kernel's way takes least, because a core that sleeps in the kernel leaves C0 altogether. The limit in register E1h works as described: a rest without an end of its own lasted 40.09 µs on a small core and 40.17 on a large one, and the carry flag said that the limit had ended it.

**One rule failed, and it was a useful result.** Two threads handed a word to each other 100,000 times. The prediction was that a turn takes half the time when the waiting thread does not go to the kernel. It took 2.4 µs with the waits in place, and 2.4 µs without them.

The explanation is in the program and not in the processor. After its turn a thread writes the word and then calls the kernel to wake the other one:

```text
A:  word = B;  wake(word) ---- 5 us, to the first processor and back ---->  the word says A: go on
B:      sees it;  word = A;  wake(word) ---- 5 us ---->                      the word says B: go on
```

The call is a trip, and it is made whether the other thread sleeps or not. While A is on its trip, B sees the word, has its turn, and gives the word back. When A returns, its next turn is there already. So neither of them sleeps, with or without the new instructions, and there was nothing to save. The number had said so from the beginning: 2.4 µs is less than half of what a real wake-up through the kernel costs in the table above. This explanation is read from the program and fits the times. The number of calls for each turn, which would prove it, is counted in the next run.

The consequence is a change in how a thread wakes another one. The kernel counts the threads that sleep at a word, in a page that the program can read and not write. A thread that has written the word reads the counter and calls the kernel only if it is not zero:

```text
wait, in the kernel:                    in the program, whoever writes the word:
  count += 1                              word = new
  if word is still old: sleep             fence
  count -= 1                              if count != 0: wake(word)
```

No wake-up is lost, because each side writes first and reads afterwards. Either the writer of the word sees the counter, or the kernel sees the new word when it compares, and then the thread does not sleep. The fence is necessary. An x86 processor may complete a load while an older store to another address still waits in its store buffer, and without the fence both sides could read the old value. A test with Linux's threads made three million turns on each side and lost no wake-up. It does lose one when the counter is read before the word is written, when the sleeper is counted after the comparison, and when a sleeper is not counted at all.

In the first version each thread counted itself. A review found that this holds only as long as every thread does it: one that calls the kernel in its own way would sleep for good. The same review found two more weak places. The kernel ends a thread that calculates for two seconds without a pause, and a wait in place is no pause, so each thread must go to the kernel now and then. The program noted for each thread when it had slept last, and told threads apart by six bits of the address of their stack. Two stacks at a distance of 4 MiB shared one note, and a thread that never slept could look rested. And a thread that did ask the kernel for a sleep, but found the word changed each time because its partner was quick, had not paused either. All three have the same cause: the program guessed what only the kernel sees. Now the kernel writes both facts down, and the question for a sleep counts as a pause. None of the three was seen on the laptop; they were found by reading.

With the counter in the kernel the same test ran again an hour later:

| Two threads hand a word over 100,000 times each | Off, before | 5 µs in place | 10 µs | 20 µs | Off, after | Calls for each turn |
|---|---|---|---|---|---|---|
| on two small cores | 2,407 ns | 115 ns | 201 ns | 194 ns | 3,700 ns | 1.007 off, 0.000 on |
| on the two halves of a large core | 2,623 ns | 29 ns | 215 ns | 73 ns | 2,823 ns | 1.012 off, 0.000 on |

The last column is the proof of the explanation. Without waiting in place there was one call for each turn, which is the wake-up for nobody; a pair that had really slept would have needed two. With it there is none. The time alone would not have proved that, because a shorter time can have many reasons. How long the wait may last makes no difference here: each answer comes long before 5 µs are over. Why the numbers within a row differ is not measured. They fit a mixture of two cases: a thread that finds its answer at once goes on after 20 to 30 ns, and one that has begun to rest needs 100 to 190 ns to wake.

**A second rule failed because of an address.** One test hands over addresses that no kernel may accept, and expects an error for each. With waiting in place the program was ended by a page fault instead. The wait reads the word before the kernel is asked, and so it was the first to touch an address that is not the program's. The protection of memory held; what was broken was the contract of the call, under which a wrong address is an error and not the end. There were three ways to repair it. The contract could be changed. The program could compare the address with the limits of its own memory, which it does not know exactly. Or the program waits in place only at words that the kernel has accepted before. The third one is built: the first wait at each word goes to the kernel, which checks the address as always, and its answer is remembered. It costs one trip for each word, and the contract stays as it was.

A last measurement says less than it seems. While one half of a large core waited in any of the five ways, the other half did at least 99.5 % of its usual work, even beside a loop. But the calculation in this test is a single chain in which each step needs the result of the one before it. It leaves most of the core's units idle, so a neighbour can take nothing from it. A second calculation makes sixteen chains that need nothing from each other. Beside a loop it kept 94.5 % of its work, beside a loop with `PAUSE` 91.6 %, and beside the two rests 98.1 and 98.9 %. Two equal phases differed by up to 4.6 %, so the loss beside the loops is shown, and the one beside the rests is not.

**A film, and no watt less (26 December, afternoon).** The last question was a real program. A film of 1080p was decoded by the processor, with two helpers on small cores, and the same half minute was played four times:

| Waiting in place | Package | Whole laptop | Pictures lost | Trips to the kernel, each picture |
|---|---|---|---|---|
| off | 8.53 W | 18.29 W | 0 | 24.6 |
| 5 µs | 8.54 W | 18.39 W | 0 | 12.1 |
| 5 µs | 8.57 W | 18.43 W | 0 | 12.2 |
| off | 8.66 W | 18.50 W | 0 | 23.9 |

Half the trips are gone, and not a watt with them. The package took 0.04 W less, the whole laptop 0.02 W more, and two equal phases differ by up to 0.13 and 0.21 W. The calculation agrees. Twelve trips less for each of 30 pictures are 360 in a second; at 5 µs each they are 1.8 ms, or 0.2 % of one processor, and some 7 mW. So for a film the wait in place saves trips between processors and no power. What it saves elsewhere is time: a turn between two threads takes 29 to 215 ns instead of 2.4 µs, and a waiting thread goes on after 0.1 to 0.2 µs instead of 5. It saves power only in comparison with a loop, which was never the other choice here.

### 13.8 A processor that leaves while the others work (26 December, noon)

Does it help the battery to switch processors off? To answer that, the kernel must be able to take a single one away without a pause for the rest. Until now it started and stopped all seven at once.

A processor that works owns four things: a thread, translations of addresses, a few registers that were set for programs, and the interrupts that others send it. Each of them needs an answer before the processor may go. It is marked first, so that it gets no further thread. A thread that is there is called home by an interrupt, and another processor continues it. The registers get the firmware's values back. Then the processor leaves paging, which empties its translations, and rests in a small page of its own. On the way back it receives INIT and a start-up message, runs the start-up code, and its clock is compared with the first processor's.

The difficulty is not in these steps. It is in every other loop of the kernel that addresses all processors and waits for their answers. Thirteen loops had to learn that one may be missing. One that is forgotten does not show in a test that only takes processors away. It shows later, for example when somebody reads the counters of all processors: the kernel asks each one and waits, and the one that is away never answers.

The test therefore has work on all the others. Six threads calculate, take locks, allocate and return memory, sleep and wake each other in random order, and check every result. Meanwhile each of the seven processors leaves and returns a hundred times.

| 700 departures and returns | In the middle | 99 of 100 | At most |
|---|---|---|---|
| the first processor is busy with a departure | 5.2 µs | 8.9 µs | 19.7 µs |
| ... and with a return | 12.4 µs | 44.7 µs | 53.9 µs |

No result was wrong, no page was lost, and no processor needed a second start. The predictions had been 10 to 20 µs and 20 to 40, both too high in the middle.

Then the energy. For ten seconds each, and in both orders, the seven rested lightly at their places, rested deeply at their places, or were away:

| The seven others | First phase | Second phase | Mean |
|---|---|---|---|
| light rest | 6.86 W | 6.29 W | 6.58 W |
| deep rest, still in use | 5.35 W | 5.53 W | 5.44 W |
| taken away | 5.29 W | 5.24 W | 5.26 W |

The step from light to deep rest is worth 1.1 W. The step from deep rest to "away" shows 0.18 W, and the two phases of deep rest differ from each other by just as much, so nothing may be concluded from it. The guide had predicted this before the run: a processor in its deepest state has already given up its voltage and its caches, and it makes no difference to it whether the kernel still counts it. Switching processors off is useful for repairs, for tests, and for the way back from sleep. It is not a way to save energy on this laptop, as long as the others rest deeply.

### 13.9 Fewer walks through the page tables, and a test that had tried nothing (26 December, afternoon)

Every address that a program uses has to be translated into a place in memory. The translation is read from four tables, one after the other, and the processor keeps the results in a small cache, the TLB. Two situations make it read the tables again and again. A change from one program to another empties the TLB. And a program that uses much memory needs more translations than fit: 64 MiB are 16,384 pages of 4 KiB.

The processor has a remedy for each. **A process-context identifier (PCID)** is a number of 12 bits in the register that points to the tables. Translations are marked with it, so that those of several programs can be kept side by side. And an entry of the third table may point to **a page of 2 MiB** directly, so that one translation covers what 512 did. Both are built, and the laptop has judged them at 16:30: both are right, no web page loads faster with either, and both stay off. The numbers are at the end of this section. What comes before them is in the order in which it happened, and its measurements are from the simulator, under KVM on a desktop processor of the 11th generation, unless they say otherwise.

**When is a kept translation still true?** This is the question on which PCIDs depend. A thread reads a page on processor 3 and sleeps. Another thread gives the page back on processor 0, and the kernel gives it to somebody else. It asks all processors that run the program now to forget, and processor 3 is not one of them. When the thread wakes up there, processor 3 still has the old translation under the program's number.

The kernel counts the changes of each program's tables, with one counter for the whole system, and each processor remembers for each program the count up to which it has forgotten:

```text
change of a table:   program.tlb = ++counter
return of a thread:  if seen[processor][program] == program.tlb: keep the translations
                     else: forget them, and seen[processor][program] = program.tlb
```

**The test that passed.** A program tried exactly this story, 2,000 times, on several processors, and never saw an old page. All other tests with threads passed as well. The rule of this project is that a test must also be seen to fail, so a mistake was planted: a program whose changes are not counted. The test passed again.

Two new counters explained it. The other processors had kept translations 0 times and emptied them 0 times. They had never used the numbers. The function that switches them on first stops the other processors, and then gives each processor a table for `seen`. It asks the kernel how many processors there are, and while the others are stopped the answer is one. A processor without a table goes on without numbers. That is the right behaviour when memory is short, and here it hid the error, because nothing reported it.

After the repair the planted mistake shows the old page in 1,986 of 2,000 rounds, and the correct kernel in none, in nine settings. The test now also fails if the other processors have kept nothing.

What follows for other tests: a passed test should say how often the thing under test has happened. A count of zero is then visible at once, and no planted mistake is needed to find it.

**What the two bring in the simulator:**

| Measured | Without | With |
|---|---|---|
| walks for each turn of two programs that read 64 pages in turn | 68 | 7, with PCIDs |
| the same with 256 pages | 261 | 16, with PCIDs |
| walks for 100 random steps through 64 MiB | 101 | 1.3, with pages of 2 MiB |
| the first touch of 64 MiB | 15.4 ms | 4.7 ms, with pages of 2 MiB at the first touch |

The walks go away as expected. A second run an hour later gave the same: 68 and 4 walks at 64 pages, 261 and 17 at 256. It was needed, because a part of the kernel that watches for a standstill had stopped all counters for a moment each time it ran, and might have cut the first counts short. It does so no longer, and each count of walks now comes with the number of instructions that were counted beside it.

The time says nothing yet. In one run a turn differed by less than 2 % with and without the numbers, in the other by up to 20 % in both directions, because the desktop computer had other work. 250 walks are a few microseconds, and a turn takes about 50 there. So PCIDs may turn out to be right and not worth their risk. The laptop will say so, by rules that were written down before.

One start gave 101 walks for 100 steps with pages of 2 MiB as well, on the same kernel. Why is not known, because the test did not say whether the program had got any page of that size: a kernel that finds no free block takes small pages, and says nothing. It was the same gap as with the numbers, one test further on. The test counts the large pages now and fails if they are missing.

**How a program gets a page of 2 MiB.** Programs ask for memory in small steps. If the whole block is promised, the kernel sets 512 pages side by side aside at the first touch, and writes their addresses into entries that are not present yet; the processor ignores such entries. When enough of them have been touched, the rest is filled with zeros and one entry of the table above replaces the 512. The table with the 512 entries is kept, complete and correct, so that the block can be split again without new memory. FreeBSD reserves its large pages in the same way, and Linux also keeps a table for each of them.

**On the laptop the control failed (26 December, 15:18).** The test found no old page in its nine correct settings, and it found none with the planted mistake either: 0 of 2,000, where the simulator had shown 1,986. So the nine correct results prove nothing about this machine, and both switches stay off.

The small core had been asked 8,000 times to keep its translations. The word "asked" is the point. Bit 63 of the value that is loaded into CR3 tells the processor that the translations of the new number may stay. When a thread leaves a processor, the kernel loads its own tables there, which have number 0, and this load had bit 63 clear. The programmer means by that: forget number 0. The manual allows the processor to do more: such a load "may invalidate TLB entries and entries in the paging-structure caches associated with PCIDs other than the PCID it is establishing" (volume 3A, section 5.10.4.1). A processor that does so forgets the program each time the kernel steps in between, and the program's own load with bit 63 set comes too late.

```text
thread leaves:    CR3 = kernel tables | number 0            bit 63 clear: number 0 is emptied,
                                                             and perhaps every other number
thread returns:   CR3 = program tables | number 7 | bit 63  "keep", but nothing may be left
```

No test of correctness can find this, because a TLB that is emptied too often is always right. It costs only what the numbers were meant to save. It also hides real mistakes from the tests, and that is how it was noticed. The kernel now sets the bit for its own number, too. That needs an answer to a question that the old load had made unnecessary: which of the kernel's translations are not global, and who removes each of them when it changes? There are four kinds, all rare, and each has an owner.

That the laptop's small cores really do this is a conclusion from the manual. A new test in ring 0 will measure it on each processor: it reads an address under one number, goes to number 0 and back in eight ways, changes the table meanwhile without telling anybody, and counts how often the old page is found. On the desktop processor under KVM the page was found in 1,000 of 1,000 tries with the bit and without it, so the simulator could not have shown the fault. After a rest of 3 ms in C1 it was found in 67 of 90 tries, and after one in C10 in 1 of 90, which confirms for that processor what Linux assumes about deep rest.

What follows for other kernels: a counter that says "kept" counts a request. Whether the hardware has kept anything can only be seen from outside, by a page walk that does not happen or by an old page that is still found.

**The laptop's answer (26 December, 16:30).** The conclusion was right. The same test ran on all eight processors, and those of a kind agree:

| Between the two reads | Large cores | Small cores |
|---|---|---|
| INVLPG, or back with bit 63 clear | 0 of 1,000 | 0 |
| number 0 and back, bit 63 set in both loads | 1,000 | 1,000 |
| number 0 with bit 63 clear, back with it set | 1,000 | 0 |
| 3 ms in C1 | 30 of 30 | 30 |
| 3 ms for which C10 was asked | 0 of 30 | 0 |

The small cores remove the translations of all numbers when one is loaded with bit 63 clear. The large cores of the same chip do not. After the repair the planted mistake showed the old page in 2,000 of 2,000 rounds on both kinds, and the correct kernel in none. The last line refuted a prediction: a large core was expected to keep its TLB as long as its second thread is awake. The second thread was busy, and the translations were gone.

**What the two are worth on the laptop:**

| Measured | Without | With |
|---|---|---|
| a turn of a program that reads 64 pages | 3,090 ns, 68.5 walks | 2,885 ns, 0.3 walks, with PCIDs |
| the same with 256 pages | 3,710 ns, 260.7 walks | 2,996 ns, 0.5 walks, with PCIDs |
| the first touch of 64 MiB | 11.3 ms | 5.2 ms, with pages of 2 MiB at the first touch |
| a web page of 578 KiB, the middle of 15 loads | 389 ms | 410 with PCIDs, 388 with large pages, 398 with both |

Single loads of the web page took between 342 and 754 ms, so its four numbers do not differ by more than chance.

The reason can be calculated. A walk costs 3 ns on this machine, a fifth of what was expected before, because the entries of the tables are in the first cache. The kernel's counter gives some 700 changes of program for one load of the page, and hardly more than 4,000. At 0.7 µs saved for each, the most that was measured, 4,000 changes save 3 of 389 ms. The large pages have another limit. A block of 2 MiB can become one page only if the program may write all of it, and the browser engine allows its memory in small pieces with forbidden pages between. Of its 91,722 pages 3 % lay in whole blocks.

**A measurement of the wrong thing.** Random steps through 64 MiB needed 50 times fewer walks with large pages, and each step took longer, 97.5 ns instead of 55.0. The program read one line in each page of 4 KiB, line number `page % 64`. A cache chooses the set for a line, the few places where it may lie, by some bits of the physical address: in the L2 cache of a large core these are bits 6 to 16. Within a page of 2 MiB they are the same as in the program's own address, and there the lowest 17 bits had only 64 different values. So 16,384 lines had to share 64 sets with room for 640 of them. On the desktop computer under Linux the same steps with large pages take 76.6 ns with these lines and 8.3 ns with a line by chance in each page. The test now scatters its lines. Its rule was not changed. At 17:23 the laptop ran the new form and passed: 3.5 ns for a step with large pages and 15.3 ns with small ones, with 0.10 and 98.5 walks for 100 steps. The same run counted the changes of program while one web page loads: between 500 and 1,007, with a median of 794. At 0.71 µs saved for each at most, that is 0.6 ms of about 400, so both switches stay off.

What follows for other measurements: a change of the page size also changes which physical addresses are used together. Whoever compares page sizes compares two layouts in the caches as well, and has to choose the addresses so that both fill all sets.

## Sources

Files are in the project's repository, `/home/manuel/code/wesen/2026-12-24--f12-os`.

- **Design and diary**: ticket F12-POWER in `ttmp/2026/12/25/`, the guide in `design-doc/`, with the rules in section 8, and `reference/01-diary.md`.
- **Code**, in `book/kern/devloop/kernel/`: `rest.c` (`rest`, `energy`, `package`), `speed.c` (`speed`, `hwp`, `feedback`), `watermark.c`, `display.c`; the readings in `js/tests/power.js` and the service in `js/services/power/`.
- **Logs**, in `notes/hw-runs/`: `2026-12-25-run33-gen10-power.txt`, `2026-12-25-run34-gen1-power.txt`, `2026-12-25-run34-gen2-power-iommu.txt`, `2026-12-25-run34-gen2-when-rows-are-read.txt`, `2026-12-25-run34-gen29-package.txt`, `2026-12-25-ubuntu-root.txt`, `2026-12-25-ubuntu-power.txt`. For section 13: `2026-12-25-cycle42-gen4-speed-timers.txt` and `2026-12-26-0558-f12-heat-E0-E1-E2-E3.txt` and `2026-12-26-cycle50-gen131-starts.txt`, for 13.6 `2026-12-26-cycle50-gen133-speed-with-rest-measured-each-time.txt`, and for 13.7 the three of 26 December that end in `-f12-low-power-wait-in-place.txt`.
- **For sections 13.3 and 13.4**: ticket F12-LOW-POWER, guide 03 with all rules; `kernel/inplace.c`, `user/inplace.h`, `user/waits.c`, `kernel/cool.c`, `host/cooltest.c`; for 13.8 guide 04, `kernel/smp.c`, `kernel/spread.c` and the log `2026-12-26-1244-f12-low-power-a-core-leaves.txt`; for 13.9 guide 05, `kernel/pcid.c`, `kernel/large.c` and `js/tests/pages.js`; Intel, the same manual, volume 3A, sections 5.10.1 to 5.10.4, FreeBSD 15.0.0, `sys/vm/vm_reserv.c`, and Linux 7.3, `arch/x86/mm/tlb.c` and `mm/pgtable-generic.c`; Intel, *Software Developer's Manual*, volume 2B, `TPAUSE`, `UMONITOR` and `UMWAIT`; Linux 7.3, `arch/x86/kernel/cpu/umwait.c`.
- **The book**, chapter 19: 19.2 for speeds, 19.3 for core states, 19.4 for the package and the watermarks, 19.5 for energy; section 3.6 for the feedback table.
- Intel, *Software Developer's Manual*, order number 325462, version 093US: volume 3, chapter 17, and volume 4 for the registers.
- Intel, *13th Generation Core Processors, Datasheet, Volume 1*, revision 015: section 3.2.5 for package states, tables 8 to 10 for what they need, 4.1.1.2 for Psys.
- Intel, *700 Series Chipset Family On-Package Platform Controller Hub, Datasheet, Volume 1*, 763122, revision 001: section 5.1.3 for the HPET's interrupts.
- Intel, *Programmer's Reference Manual for Alchemist (Arc A series)*, March 2023: volume 12, page 248 for the firmware's simple settings, pages 118 and 361 to 364 for the calculation; volume 2c, part 2, for the registers.
- Linux 7.3: `skl_watermark.c`, `intel_pstate.c`, `intel_hfi.c`, `intel_rapl_msr.c`, `dcn10_hubbub.h`.
- Intel, the same manual, volume 14, page 3, and the one for DG1, volume 14, page 18: the display's mistake 14011508470. Linux 7.3, `intel_display_power.c`, line 1887.
- Intel's firmware interface for Raptor Lake, `FspsUpd.h`, line 3778, for Race to Halt.

## Related notes

- [[PROJECT REPORT - F12-OS - Where the right answer comes from when a kernel tests its processor]]
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]]
- [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree]]
- [[PROJECT REPORT - F12-OS - What a limit in watts takes and what it gives]]
- [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]
