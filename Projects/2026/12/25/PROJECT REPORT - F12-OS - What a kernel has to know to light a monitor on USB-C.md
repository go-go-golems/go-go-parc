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

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. This report describes how its kernel learned to drive a second screen: first with a picture of its own on a link that the firmware had set up, then from nothing, and at last each time that somebody puts the plug back in.

> [!summary]
> - A monitor that the firmware has lit needs one register for a picture of its own. A monitor that is dark needs 22 steps. Both are worth having: the first never flickers, the second survives a pulled cable.
> - On this laptop the board agrees on DisplayPort with the monitor. The kernel has to ask whether it has happened. The answer is in an unexpected bit.
> - From nothing to a proven picture takes 54 ms. More than half of that is waiting for two whole frames.
> - The laptop's own panel shares clocks, buffers and power switches with the monitor. A list of permitted *bits*, not registers, protects it. During 20 times off and on every frame of the panel had the same checksum.
> - A test failed after ten minutes because of its own time limit, while the thing it tested was in order. A limit that has never been reached has not been tested.

**Status.** 25 December 2026. One monitor of 1920 × 1080 points at 60 Hz, one port, one laptop. The monitor was lit from nothing 24 times, three of them after its plug had been pulled and put back. A person read four of four random words on it. Not shown yet: that a plug which is turned round works as well, a film on both screens, and a test picture for the colours and edges.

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

It is tempting to change such a rule when the result looks good. The rule stays, and one more plug will complete it. The kernel now writes the orientation into its log whenever the monitor is lit. The general lesson: an instruction to a person needs a line in the log that shows it was followed. That line has to be planned together with the instruction.

## 10. What holds elsewhere

- **For any DisplayPort link:** the monitor's registers, its description, the training loop, the counters of wrong symbols. The loop is about 60 lines of C, and it would work behind any graphics chip.
- **For any driver at its start:** what the firmware has lit can be taken over with very little. It should be done only if every value has been understood.
- **For any shared register:** permit bits, not registers. Compare with the present value before each write.
- **For any test with a person:** the picture on the screen must look different from the fault.
- **For this laptop:** who makes the agreement on the cable, the odd bit in the controller's answer, and the numbers of all registers. Those for the PHY differ from one processor generation to the next.

## 11. What is open

- One plug that is turned round, with the orientation in the log and a word read after it.
- A test picture with a frame at all four edges, eight colours and sixteen greys, judged by a person.
- A film on both screens, with at most one late frame in 100.
- A handover to the next kernel in the middle of the 22 steps. It passes in the model after each step, and has not been tried on the laptop.
- Other ports, larger pictures, two monitors on one plug, the faster rates. The kernel refuses what it has not been written for.

## 12. Where to look

In the repository: `book/kern/devloop/kernel/monsteps.c` (the steps), `kernel/monguard.c` (the list), `kernel/monitor.c` (the plug and the questions to the monitor), `kernel/monfake.c` and `host/monitortest.c` (the model and its test), `js/drivers/monitor.js`, `js/services/monitor/`; the ticket F12-MONITOR with its guide; the records `notes/hw-runs/2026-12-25-run34-gen29-*` and `…-gen30-monitor-cable.txt`; sections 14.8 and 17.6 of the book.

Outside:

- Linux 7.3, [`drivers/gpu/drm/i915/display/`](https://github.com/torvalds/linux/tree/v7.3/drivers/gpu/drm/i915/display): `intel_ddi.c` for the order, `intel_tc.c` for the PHY and its owners, `intel_dp_link_training.c` for the training, `intel_dpll_mgr.c` for the PLL.
- Linux 7.3, [`include/linux/usb/typec_dp.h`](https://github.com/torvalds/linux/blob/v7.3/include/linux/usb/typec_dp.h): the words that the two ends exchange, with the pin assignments.
- USB Implementers Forum, *Billboard Device Class*, revision 1.2.2.

Related notes: [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]], [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]].
