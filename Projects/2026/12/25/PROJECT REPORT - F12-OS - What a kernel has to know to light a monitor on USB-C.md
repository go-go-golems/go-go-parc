---
title: "F12-OS: What a kernel has to know to light a monitor on USB-C"
aliases:
  - F12-OS monitor on USB-C
  - DisplayPort link training in a small kernel
  - A monitor from nothing in 54 milliseconds
tags:
  - project
  - operating-systems
  - hardware
  - display
  - displayport
  - usb-c
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a kernel has to know to light a monitor on USB-C

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. This report describes how its kernel learned to drive a second screen: first with a picture of its own on a link that the firmware had set up, then from nothing, then each time that somebody puts the plug back in, and at last on a start on which nobody had lit the monitor before.

> [!summary]
> - A monitor that the firmware has lit needs one register for a picture of its own. A monitor that is dark needs 22 steps. Both are worth having: the first never flickers, the second survives a pulled cable.
> - On this laptop the board agrees on DisplayPort with the monitor. The kernel has to ask whether it has happened. The answer is in an unexpected bit.
> - From nothing to a proven picture takes 54 ms. More than half of that is waiting for two whole frames.
> - "From nothing" has to be tested on a start on which nobody else has lit the monitor. Until then a missing step could be hidden by what the firmware left.
> - A check after a write has to ask for the value that was just written. One of the 22 steps accepted an older value, and equal times in three runs gave it away.
> - The laptop's own panel shares clocks, buffers and power switches with the monitor. A list of permitted *bits*, not registers, protects it. During 20 times off and on every frame of the panel had the same checksum.
> - A test failed after ten minutes because of its own time limit, while the thing it tested was in order. A limit that has never been reached has not been tested.

**Status.** 25 December 2026, afternoon. One monitor of 1920 × 1080 points at 60 Hz, two USB-C ports, one laptop. In the morning the monitor was lit from nothing 24 times on one port, three of them after its plug had been pulled and put back. In the afternoon the kernel lit it on the other port, after a start on which the firmware had lit none, and again after the plug had been turned round. A person read four of four random words on it in the morning. Not shown yet: a word read after the turned plug, a film on both screens, a test picture for the colours and edges, and the monitor after a sleep.

## 1. One plug, four fast pairs

A USB-C cable has four pairs of wires for fast signals, a pair for USB 2, two slower wires named SBU, and one named CC, over which the ends talk about the plug itself. With **USB Power Delivery**, the protocol on CC, they can agree that the fast pairs carry something other than USB. That is an **alternate mode**. The one for DisplayPort has the number FF01h.

DisplayPort sends a picture over one, two or four **lanes**, each of them one fast pair. The **pin assignment**, a letter, says which pair carries what. C gives all four pairs to the picture. D gives two and leaves two for USB 3. This monitor runs with C, and that has a visible consequence: the USB hub inside it works at 480 Mbit/s, the speed of USB 2, because no fast pair is left for it.

## 2. Who switches the cable

When the kernel started, the monitor already showed a picture. Three observations say who had arranged that.

- The firmware lights the monitor before any operating system runs.
- Under Linux the list of alternate modes says "active no" for the monitor's, while its picture is there. So Linux has not switched it on either.
- The **embedded controller**, a small computer on the board that also looks after the battery, answers a question about each port with 14 bytes. The last one was 81h for the monitor's port.

The meaning of 81h took a look into the controller's source, which is public. DisplayPort should be bit 1. A comment there says that because of a fault in another part it arrives in bit 0 on ports without Thunderbolt. Whoever reads the specification alone would conclude that DisplayPort is off.

There was a further witness. The hub in the monitor has a **billboard**, a USB device that exists only to say which alternate modes were tried and how that ended. It said "entered" for FF01h. But the word beside it offered the pins C and D, while the word that Linux had got over CC offered C and E. By the standard they should be the same word. One of the monitor's two tables is wrong, and nothing on the outside says which. C stands in both, and C is in use.

So on this laptop a kernel needs no code for the agreement. On other machines the operating system takes part in it.

## 3. A picture of its own needs one register

The display engine in the processor has several **pipes**. A pipe reads a picture from memory, point by point, and sends it to a port. With two screens lit, the firmware let both pipes read the same picture.

The address of the picture is in a register of each pipe. Writing another address into the second pipe's register gives the monitor another picture from the next frame on. Nothing else has to change: the link, the clock and the timing are the firmware's.

Taking over is therefore the best thing to do at the start of a kernel, and this kernel does it at each handover to a newer version of itself. It reads the registers, and only if it finds a mode and a link that it could have set itself does it take them over, without a write.

One assumption nearly spoiled the later steps. Linux had used 1.62 Gbit/s for each lane, and the plan said the same for the firmware. A register that holds the ratio of the picture's clock to the link's clock read 0.55. For 1.62 Gbit/s it has to be 148.5 ÷ 162 = 0.917. For 2.7 it is 148.5 ÷ 270 = 0.55. The firmware used the faster rate.

## 4. The order of the parts

After a plug has been pulled, there is nothing left to take over. The order of the steps follows from what each part needs.

```text
nothing works without     power for the port's side channel, and for its lanes
a lane needs              a clock: the PLL
the monitor needs         a signal from which it can recover that clock
the pipe needs            a link that accepts points
the plane needs           a running pipe, and a share of the buffer
```

The part of the chip that drives the wires, the **PHY**, has more than one user. The USB controller needs the same wires. A microcontroller in the processor assigns them, and the driver has to claim them with a bit. It also has to give them back. A comment in Linux's driver explains why this matters after a plug is pulled: until the port is switched off, the firmware does not report changes on certain other ports. Switching off a monitor that is no longer there is part of a driver's work.

These were the times of the first run on the laptop:

| Part | Time |
|---|---|
| Ask the monitor for its description again, 128 bytes or more in small questions | 10.5 ms |
| The PLL: 38.4 MHz × 2 × 105.47 = 8,100 MHz, then ÷ 3 ÷ 2 | 0.03 ms |
| Clocks and power for the lanes | 0.02 ms |
| Wake the monitor | 1.4 ms |
| Train the link | 8.3 ms |
| Timing, buffer, pipe, picture | 3.1 ms |
| Wait until two whole frames have been sent | 30.8 ms |

The kernel has a single loop for all of its work, so no step may wait. Each step is a function that returns "done", "not yet" or a sentence that says what is wrong. The loop calls the present step once per turn. The longest turn during 21 runs was 3.4 ms, and it is the painting of a picture.

```c
struct step {
    const char *name;
    const char *(*run)(void); /* 0: done; NOT_YET; or what is wrong */
    u32 ms;                   /* how long "not yet" is acceptable */
};
```

The table serves as documentation at the same time. The name of the present step goes into the log, onto the web page, and into a test that stops the kernel after each step in turn.

## 5. Training

A lane of 2.7 Gbit/s has no wire for a clock. The receiver has to recover the clock from the edges of the signal, and a cable weakens the edges. How much, the sender cannot know. So the sender begins at the lowest level and asks the monitor, over the slow side channel, how the signal arrives.

The kernel records each write to the display engine with its time. The training is these lines of the record:

```text
 0.0 ms   the first pattern, at level 0 on all four lanes
 2.5 ms   level 2 on all lanes: the monitor has asked for it
 5.0 ms   every lane has the clock: the second pattern
 7.8 ms   every lane finds where its words begin: idle
 8.3 ms   pictures
```

Level 2 is also what the firmware had left on this cable. The kernel had not been told so. Two programs that were written independently asked the same receiver and got the same answer, which is a good sign for both.

The four lanes then carry 4 × 2.7 × 0.8 = 8.64 Gbit/s of data, because ten bits on the wire carry eight. The picture needs 148.5 MHz × 24 = 3.564 Gbit/s, 41 % of that.

## 6. How to protect the other screen

Most of what the monitor needs is its own. A few registers are shared: in one of them, bit 13 is the monitor's clock, and the lowest bits connect the laptop's panel to its own. A wrong value there would darken the screen on which the error message stands.

A list of permitted registers is not enough for that. The kernel's list has a mask for each register, the bits that may change:

```c
int monitor_takes(u32 at, u32 now, u32 then) {
    const struct may *m = find(at);
    return m && !((now ^ then) & ~m->bits) && m->fits(then & m->bits);
}
```

The function compares the present value with the new one. If any other bit differs, nothing is written and the sequence ends. A test on the build computer goes through all addresses of the block and counts what passes. On the laptop, in all 806 writes until then, nothing was refused.

The proof that the panel is undisturbed is a checksum that the engine calculates over each frame that it sends. While the monitor was switched off and on 20 times in 2.2 seconds, the panel showed a picture that stands still. The rule, written down before the run: one checksum, no frame missing, no line that came too late, and 28 registers of the panel unchanged. All of that held, and a person who watched saw no flicker.

The choice of the picture mattered. In the first version of the test it was almost black. A person could not have distinguished it from a panel that has gone dark, which is the fault that the test looks for. The version that ran shows a bright square on blue.

## 7. A test that failed on time

After the runs the monitor was to receive its picture for ten minutes. DisplayPort receivers count wrong symbols for each lane, so the test sets the counters back, sleeps for ten minutes, and reads them. It reported:

```text
FAIL monitor.steady: the script was ended: its time is over
```

The system ends every script after 600,000 ms, so that a forgotten one does not run for ever. The test slept for 600,000 ms and was ended before its last question. Its author had written a limit of eleven minutes into the test. That limit existed, but on another level: it governed how long the test runner waits, not how long the script may live.

The counters had gone on counting. Read by hand 10 minutes and 17 seconds after they had been set back, they were at 0 on all four lanes. So the result was good and the test was wrong, and both statements belong into the record. The limit now reaches the script. To prove it without waiting ten minutes, the general limit was lowered to 3 seconds and a test of 16 seconds was run: with the repair it passes, and without it the test is ended after 3.

## 8. The plug, three times

A bit in the display engine says that something on the port wants a picture. The kernel reads it every 10 ms. When it appears, the kernel waits 100 ms, because the contacts of a plug bounce, and then begins with the 22 steps.

| Time out | From the bit to a lit monitor | Of that, the steps |
|---|---|---|
| 10.0 s | 157 ms | 52 ms |
| 11.4 s | 157 ms | 52 ms |
| 6.2 s | 156 ms | 52 ms |

The person at the laptop said that it took "about 4-5 seconds or so". Only a small part of that is the kernel's. The bit itself comes at least 0.9 to 1.1 seconds after the first sign of the monitor's USB hub, because the agreement over CC takes its time. The rest is probably the monitor, which has a signal and does not show it yet. That last part is a conclusion from what is left over, not a measurement.

## 9. What a rule is good for afterwards

The rule for the plug had been written before the first line of code: three times, once with the plug turned round, a new word each time, within five seconds. The three plugs worked. The rest of the rule could not be judged:

- Nobody noted whether the plug was turned. The record has a field called "pins", which reads 3 each time. It means the assignment C, and it is the same either way round. The controller's answer has a byte for the orientation, and nobody had asked for it at that moment.
- Four words were read correctly. The record does not say which of them after which plug.
- Five seconds were estimated, not measured.

It is tempting to change such a rule when the result looks good. The rule stayed. The kernel now writes the orientation into its log whenever the monitor is lit, and in the afternoon the plug was turned: the controller's byte was 1 before and 0 after, and the monitor came back in 52 ms. Nobody read a word after it, so one clause of the rule is still open.

The driver does nothing special for a turned plug. The four fast pairs arrive on the other side of the socket, and some part between the socket and the display engine sorts them. Linux's code for these ports has no line about it either. Which part it is has not been looked up.

The general lesson: an instruction to a person needs a line in the log that shows it was followed. That line has to be planned together with the instruction.

## 10. A start on which nobody had lit it

At midday the monitor stayed dark. The laptop had been started without it, and it was plugged in later. Two faults were behind that, and each would have been enough:

- The kernel lit a monitor by itself only after a command. That had been a precaution until the cable was tried. The cable had passed three hours before, and the precaution was forgotten.
- The driver knew one port, the one on which the monitor had hung when it was written. Now it hung on another. The numbers of a port are a table today, with a line for each.

Two faults that hide each other have one symptom. After the repair of the first, the screen would have been as dark as before.

The more interesting question was a third one. All 24 lightings of the morning had happened on a machine on which the firmware had once lit the monitor. If the 22 steps needed something that only the firmware had switched on, no test so far could have found it. A comparison with Linux's order showed nothing missing, but that is reading and not measuring.

So the kernel was made to write 13 registers into its log on a start without a monitor. The answers:

| What | Found | Consequence |
|---|---|---|
| The bus between the picture buffer and the pipes | not joined for the panel alone | half of the buffer is free for a second screen |
| Looking for plugs | on for all four ports | the driver has nothing to set |
| Power for the port's side channel | off | step 3 has to switch it on, and does |
| The state of the wires | "ready", with nothing plugged in | "ready" does not mean "in use" |

Then the plug went in. 179 ms after the display engine had noticed it, the monitor was lit: 100 ms of waiting for the contacts and 72 ms for the steps. No write was refused, and no step was missing.

## 11. Twenty milliseconds too many

After a pulled plug the same list takes 52 ms. At the first light it took 72. The steps show where the difference lies:

| Step | After a pulled plug | First light |
|---|---|---|
| what both screens share | 0.002 ms | 3.44 ms |
| the plane | 3.61 ms | 16.78 ms |
| two frames | 30.24 ms | 33.71 ms |
| the other 19 | 18.5 ms | 18.6 ms |

The first line is honest work. The kernel checks once that the graphics' page table leads to the monitor's two pictures. These are 4,608 entries of two words, and each read from the device takes 0.37 µs.

The next two lines differ by 16.65 ms together, one frame at 60 Hz. The **plane** is the part that reads the picture from memory, and it takes a new address at the next frame. The first explanation was therefore chance: the address had just missed the end of a frame. But after the three plugs of the morning the step had taken 3.607, 3.609 and 3.610 ms. Chance does not repeat itself to a few microseconds.

The step waits until the plane's register for "the address in use" names one of the monitor's two pictures:

```c
static int ours(void) {
    u32 at = display_shown(PIPE_B);
    return at >= PICTURES * PICTURE_STEP && at < ALL_PICTURES * PICTURE_STEP;
}
```

That register keeps its value while the pipe is off. After a pulled plug it still names the old picture, which is also one of the two. The answer is yes before the plane has done anything, and the step ends when the painting ends. At the first light the register names nothing of ours, so the step does wait for the frame.

The fault had no consequence, because the next step waits for two whole frames and then asks the monitor whether it receives them. It is a fault all the same: a check that cannot fail. The repair is to compare with the address that was just written. It is not made yet.

Both sections have the same subject. What somebody left behind can answer in place of what was just done. In section 10 that somebody was the firmware, and in this one it was the kernel itself.

## 12. What holds elsewhere

- **For any DisplayPort link:** the monitor's registers, its description, the training loop, the counters of wrong symbols. The loop is about 60 lines of C, and it would work behind any graphics chip.
- **For any driver at its start:** what the firmware has lit can be taken over with very little. It should be done only if every value has been understood.
- **For any shared register:** permit bits, not registers. Compare with the present value before each write.
- **For any check after a write:** ask for the value that was written. Find out which registers keep their value while the part behind them is off.
- **For any driver that runs after a firmware:** test it on a start on which the firmware has done nothing for the device.
- **For any test with a person:** the picture on the screen must look different from the fault.
- **For this laptop:** who makes the agreement on the cable, the odd bit in the controller's answer, and the numbers of all registers. Those for the PHY differ from one processor generation to the next.

## 13. What is open

- A word read on the monitor after a turned plug.
- The repair of the check in section 11.
- Both ports in one session, with the driver that knows both. The first port was lit in the morning by the driver before it.
- The monitor after a sleep to memory, in which the display engine loses its power. Before such a sleep the kernel gives the port back. On this laptop the sleep did not begin in three runs in which a pipe was still sending to a port without a plug, and it began when the pipe had been switched off.
- A test picture with a frame at all four edges, eight colours and sixteen greys, judged by a person.
- A film on both screens, with at most one late frame in 100.
- A handover to the next kernel in the middle of the 22 steps. It passes in the model after each step, and has not been tried on the laptop.
- The other two USB-C ports, larger pictures, two monitors on one plug, the faster rates. The kernel refuses what it has not been written for.

## 14. Where to look

In the repository: `book/kern/devloop/kernel/monsteps.c` (the steps), `kernel/monguard.c` (the list), `kernel/monports.c` (a line for each port), `kernel/monitor.c` (the plug and the questions to the monitor), `kernel/monfake.c` and `host/monitortest.c` (the model and its test), `js/drivers/monitor.js`, `js/services/monitor/`; the ticket F12-MONITOR with its guide; the records `notes/hw-runs/2026-12-25-run34-gen29-*` `…-gen30-monitor-cable.txt` and `2026-12-25-cycle49-gen0-monitor-from-nothing-TC1.txt`; sections 14.8 and 17.6 of the book.

Outside:

- Linux 7.3, [`drivers/gpu/drm/i915/display/`](https://github.com/torvalds/linux/tree/v7.3/drivers/gpu/drm/i915/display): `intel_ddi.c` for the order, `intel_tc.c` for the PHY and its owners, `intel_dp_link_training.c` for the training, `intel_dpll_mgr.c` for the PLL.
- Linux 7.3, [`include/linux/usb/typec_dp.h`](https://github.com/torvalds/linux/blob/v7.3/include/linux/usb/typec_dp.h): the words that the two ends exchange, with the pin assignments.
- USB Implementers Forum, *Billboard Device Class*, revision 1.2.2.

Related notes: [[PROJECT REPORT - F12-OS - What has to come back when a cable does]], [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]], [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]].

## 15. 26 December 2026: a second monitor, built and not yet lit

The first fourteen sections describe one monitor. This one describes what changes when there are two, together with the laptop's own panel: three screens, three pictures. The code is written and tested against a model. **It has not run on the laptop.** Every statement below says what it rests on.

### 15.1 What has to exist twice

A display engine of this family is built from stages. A *plane* reads a picture from memory. A *pipe* joins its planes into one stream of points. A *transcoder* gives the stream the rhythm of a screen, and a *port* sends it. Two screens with different pictures need two of each. This engine has four pairs of pipe and transcoder, A to D (Linux 7.3, `intel_display_device.c`, lines 1161 to 1175). The panel uses A, the first monitor B, the second one now C.

The port belongs to the socket. With it go the PLL, the PHY, the channel over which the monitor is asked, and their power. So the driver's state falls into two halves, and the second monitor is a new pairing of a pipe with a port:

| Belongs to the pipe | Belongs to the socket |
|---|---|
| timing, ratio of the clocks, training pattern | the lanes and their strength |
| planes, watermarks, share of the buffer | PLL and clock of the port |
| the two pictures in memory | the EDID and the state of the link, asked over the cable |

The registers of pipe C are those of pipe B at another place, mostly 1000h further on. The driver has one list of steps that uses pipe B's addresses as *names*. One function turns a name into a place for the pipe in use. The guard, which decides on every write, judges the name. In outline:

```c
static const char *set(u32 name, u32 value) {
    if (!guard_allows(name, value))            /* one list for both pipes */
        return "that is not in the guard's list";
    write(place(name, now->pipe), value);      /* the only line that knows */
    return 0;
}
```

So a review of the list for one pipe is a review for both, except for the values that must differ. There are two of them, and both come from what the pipes share.

### 15.2 What all screens share

**The buffer.** The engine keeps points in a buffer, because the memory may answer late. It has 4,096 blocks of 512 bytes, in four slices. Linux has a table for each set of running pipes (`skl_watermark.c`, line 1045). For A, B and C, the panel gets slices 1 and 2, and B and C share slices 3 and 4. Two pictures of the same width get half of that each, 1,024 blocks.

How long does this last? 1,024 blocks hold 131,072 points of 4 bytes, or 68 lines of 1,920. A line of a picture with 1,920 x 1,080 points at 60 Hz takes 14.8 microseconds with its pause. So the memory can be silent for 1.0 ms. The deepest watermark in use asks for 49 blocks. The share is ample.

The danger is in the numbers of the two shares. If they overlap by one block, two planes write into the same place. The firmware had given pipe B exactly the first half, which was read on the laptop: `03FF0000h`, last block 1,023, first block 0. Pipe C gets `07FF0400h`, last block 2,047, first block 1,024. Nothing that is running has to change. In the general case the order matters: the share that shrinks goes first, then a frame passes, and only then may the other one grow.

One thing about this half is not known yet. It is the fourth slice, and each slice has a power switch of its own. Pipe B used only the third one, so its good picture says nothing about the fourth. The driver will read that switch before it lights pipe C, and refuse if the slice is off.

*Added later the same day.* The answer was in the records already. Two starts by the firmware, one with a monitor and one without, have left all four switches on, with `C040C000` in each register: bit 31, somebody has asked for the slice, and bit 30, it is on. In the start without a monitor no code of this system had written such a switch before. The first step of the driver's list had also looked at bit 30 of all four from the beginning, so pipe C would not have been lit on a slice without power. But the refusal came after the trial had begun, and it did not say which slice. Now the kernel asks for both bits before it changes anything, and names the slice in its answer. Linux switches on what a new arrangement needs before it touches a pipe, and switches off the rest after the planes have changed (`intel_display.c`, lines 7601 and 7667). If a firmware ever leaves the fourth slice off, that is the order to follow. A further start without a monitor, the one of run 50, was read a day later with the new question: all four slices answer "asked for, on". The reading was made 147 kernels after that start, and none of the run's records shows one of the two moments at which this system writes a slice itself, a deep sleep or the display's core switched off.

**The bus to the buffer.** Each pipe may have a number of requests under way, its *credits*. The firmware gives pipe B twelve of one kind. Linux gives each pipe eight, however many are on. With two pipes on the same slices the driver does as Linux.

**The clock.** The engine handles two points in each tick, and each pipe has its own logic. So the fastest pipe decides, and not the sum: 148.5 million points a second need 74.25 MHz, and the slowest clock found on this laptop is 179.2 MHz.

**The memory.** Here the sum counts: 640, 594 and 594 million bytes a second. A cautious estimate leaves 7.7 thousand million for the display. That is an estimate. The measurement is made by the engine itself: a pipe that had no point to send says so in one bit, and the driver reads the bit of all three pipes ten times a second for as long as two monitors are on trial.

### 15.3 Which monitor gets which pipe

Two monitors can change their sockets while the kernel runs. A driver could try to recognize this as one event. It is simpler not to. The kernel sees a plug that goes and a plug that comes, on each of two ports, and needs two rules:

1. A monitor keeps its pipe until its plug goes.
2. A free pipe takes a port that wants a picture and to which no other pipe sends.

A swap consists of four events, and there are four orders in which they can happen: both plugs have to be out before either finds its new socket free, so two pulls in either order are followed by two plugs in either order. The model goes through all four.

Both lists of steps run side by side, one step of each in a turn of the kernel's loop. A monitor that answers slowly does not hold up the other one.

### 15.4 A trial that ends by itself

A second pipe is a change that could disturb a screen that works. It is off after each start, and a person switches it on for 30 seconds. If nobody confirms, it goes off again. If a pipe had no points, it goes off at once and is refused until the next start. Neither needs a screen on which a question could be read.

There is also a way to test the pipe with a single monitor: pipe C takes it, and pipe B rests. This was planned because the second monitor was missing. It turned out to have another use.

### 15.5 Equal devices hide a mistake

In the scripts' language both monitors have the same words. `monitor.link()` asks the first one over its cable whether every lane works, and `monitor.second.link()` the second one. In a simulator with two equal monitors both gave the right sentence.

Both sentences came from the first monitor. In the function that asks, one name was still fixed. As both monitors were equal and both links were good, the answer was correct, and nothing in it showed who had given it. The mistake came to light only in the mode with one monitor on pipe C, where the first pipe has none: the question ended with an error.

This holds for every pair of equal devices. A test that uses both at once shows that somebody answers. To show *who* answers, it needs a case in which only the second device is present, or one in which the two must answer differently.

The driver in C had been tested in the other direction, too. A script puts twelve mistakes into copies of it, one at a time: overlapping shares, a port that counts as free although the other pipe uses it, a trial without an end. The test, 2,057 checks against a model of the registers, notices each of the twelve. It could not notice the one above, because that was in another language, above the part that the test knows. A number of faults found says how good a test is for the code that it covers, and nothing about where the cover ends.

### 15.6 What the laptop has to show

The rules were written before the first run. One monitor on pipe C: lit within five seconds, every lane good, no pipe without points for a minute, the panel unchanged. Two monitors: three pictures for ten minutes, where the number of frames of each pipe agrees with its clock to one frame. One plug pulled while the other monitor goes on, without a lost frame there. Both plugs exchanged. A new kernel while both are lit.

Whether the laptop's two other USB-C sockets can carry a picture is open as well. The firmware's table lists them as DisplayPort outputs. A script that only reads will tell, once somebody has put a monitor's plug into each.

In the repository: the ticket's second guide, `design-doc/02-two-monitors-at-once-and-both-plugs-swapped.md`, with its scripts 07 to 11, and the part "A second monitor" in section 17.6 of the book.
