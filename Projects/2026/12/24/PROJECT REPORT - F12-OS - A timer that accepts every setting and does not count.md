---
title: "F12-OS: A timer that accepts every setting and does not count"
aliases:
  - F12-OS watchdog investigation
  - The TCO watchdog on a laptop
tags:
  - project
  - operating-systems
  - hardware
  - debugging
  - watchdog
  - firmware
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A timer that accepts every setting and does not count

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. A kernel under development sometimes hangs. The laptop's chipset contains a timer that should reset the machine in that case. Our kernel set this timer up on 23 runs, read every setting back, found each one correct, and reported the timer as armed. On the 23rd run the kernel hung on purpose, and nothing happened.

This report follows the search for the reason. It contains a suspect that was plausible, had support in the Linux sources, and was wrong. It also shows how an experiment was built that could tell the possible causes apart, and what manuals and firmware sources can and cannot settle about one particular machine.

> [!summary]
> - Reading a register back shows that it was written. It does not show that the hardware acts on it.
> - The first explanation blamed the laptop's firmware for reloading the timer. It predicted three observable events, and none of them happened.
> - The count stood at 25 in all 76 printed readings over 75 seconds. In the simulator the same code counts down and resets the machine.
> - Linux's own driver, started on the same laptop, found the same standstill. The fault is therefore not in our kernel.
> - Intel's firmware package describes a setting that stops this timer to save power. It fits everything observed. A later run read the corresponding switch: it was off. The kernel turned it on, and the timer counted (section 12).
> - The test program had reported the failed run as a success, because it never checked how the laptop came back.

**Status.** Updated on the evening of the same day. The cause is found and the timer counts on the laptop. That the laptop resets when the count reaches zero has not been observed yet. Sections 1 to 11 were written before the answer was known, and only two remarks were added to them; section 12 has the result. All observations come from one laptop on one day.

## 1. Why a kernel needs something outside itself

A program that stops responding can be ended by the operating system. A kernel has nothing beneath it that could do the same. If it waits forever with interrupts switched off, the processor does exactly what it was told, and no code of the kernel runs that could notice.

The help has to come from hardware that does not depend on the kernel's cooperation. A **watchdog timer** counts down and resets the machine when it reaches the end. The kernel must reload it regularly. As long as the kernel works, the timer never gets to the end. If the kernel stops, the reloading stops too, and the reset follows. The kernel therefore never has to report a fault. It reports, again and again, that it is still working, and the missing report has the consequence.

For this project the watchdog has a practical purpose. One command builds a kernel, starts it on the laptop, receives its log over the network and waits until Linux is back. With a watchdog, a kernel that hangs costs a minute. Without one, somebody has to go to the laptop and press the power button.

## 2. The timer in the chipset

Intel chipsets have had such a timer for more than twenty years. It belongs to a block called TCO, for *total cost of ownership*, a name that comes from features for managing many computers. It is controlled through a few registers, which are read and written at I/O port addresses.

| Register | Offset | Meaning |
|---|---|---|
| `TCO_RLD` | 00h | Reading returns the current count. Writing anything reloads the timer. |
| `TCO1_STS` | 04h | Bit 3, `TIMEOUT`: the timer has reached zero once. |
| `TCO2_STS` | 06h | Bit 1, `SECOND_TO_STS`: it has reached zero a second time. |
| `TCO1_CNT` | 08h | Bit 11, `TCO_TMR_HLT`: the timer is halted. Bit 0, on newer chipsets, `NO_REBOOT`: do not reset at the end. |
| `TCO_TMR` | 12h | The value that each reload puts into the timer, in steps of about 0.6 s. |

The reset takes two rounds. When the count reaches zero for the first time, the chipset sets `TIMEOUT`, reloads the timer and lets it count again. When it reaches zero a second time while `TIMEOUT` is still set, the chipset resets the machine, provided that `NO_REBOOT` is clear.

```mermaid
stateDiagram-v2
    [*] --> Counting: reload
    Counting --> Counting: the kernel reloads in time
    Counting --> SecondRound: count reaches 0, TIMEOUT is set
    SecondRound --> Counting: TIMEOUT is cleared and the timer reloaded
    SecondRound --> Reset: count reaches 0 again
    Reset --> [*]
```

The first round exists so that software has a chance to react. The chipset can raise an interrupt at that point, and this detail becomes important in section 4.

To arm the timer for 30 seconds, the kernel divides the time by two rounds and by 0.6 seconds, which gives 25 steps. It clears the two status bits, writes 25 to `TCO_TMR`, clears `NO_REBOOT`, reloads the timer, and clears `TCO_TMR_HLT`. This is the order in which Linux's driver, `iTCO_wdt.c`, does it.

### 2.1 What "armed" meant

The kernel does not trust its writes. Firmware can lock parts of the chipset, and a write to a locked register has no effect and produces no error. So the kernel reads each register after writing it, and gives up with a message if the value did not take:

```c
outw(b + TCO1_CNT, (u16)(inw(b + TCO1_CNT) & ~CNT_TMR_HLT));
if (inw(b + TCO1_CNT) & CNT_TMR_HLT) {
    say(t, "TCO_TMR_HLT cannot be cleared: the block is locked");
    goto undo;
}
```

On the laptop every check passed. The log said:

```text
tco: armed: 25 steps of 0.6 s, so a reset 30 s after the last pet unless the kernel pets it; NO_REBOOT clear
```

("Petting" is the usual word for reloading a watchdog.) The checks answer the question whether the registers hold the intended values. The message claims something else: that a reset will come. The difference between the two went unnoticed because the sentence was true in the simulator.

## 3. The first real test

QEMU, the simulator, has a model of the timer. A special build of the kernel arms the watchdog, prints a last line, switches interrupts off and halts. In QEMU the machine resets on time. But the simulator was written from the same documents as the kernel, and it does not know this laptop. After eight good runs in a row on the laptop, it was time to hang there on purpose.

The last line arrived over the network at 17:03:12. The reset was due 30 seconds later. More than three minutes later the line was still on the laptop's screen. One short press of the power button switched the machine off, and a second one started Linux.

### 3.1 A failure that was reported as a success

When Linux was back, the test program printed its verdict: `OK: 0 checks failed`.

It had checked that the log was complete, that the watchdog had been armed, and that the laptop had returned. All of this was true. It had not checked *how* the laptop returned, because the author, which was me, had considered only two cases: the watchdog resets the machine, or the machine never comes back. A person at the power button produces a third case that looks like the first.

Only the time distinguishes them. The program now compares the interval between the kernel's last line and the first answer from Linux with the time that the watchdog plus a normal start would need. I tested the check in both directions against a stand-in for the laptop: a hang ended by the simulated watchdog passes, and the same hang with an artificially low limit fails.

## 4. A plausible suspect

The first zero of the timer can raise a *system management interrupt*, SMI. Such an interrupt is not delivered to the kernel. It switches the processor into a separate mode in which it runs code from the firmware, in memory that the kernel cannot read. The kernel is suspended meanwhile and is not told. A kernel cannot block these interrupts, and they also arrive when it has switched off all others.

This suggests an explanation. Suppose the firmware's handler clears `TIMEOUT` and reloads the timer each time it reaches zero. Then the second round never ends, and the reset never comes. The idea had support:

- Linux's driver has an option named `turn_SMI_watchdog_clear_off`. The comment in the code reads "Turn off SMI clearing watchdog". Somebody had met firmware that does this.
- For the laptop's kind of chipset, Linux does not switch the interrupt off by default, and our kernel did not touch it at all.
- The power button had worked while the kernel was hung, so something other than the kernel was still reacting.

I wrote this into the notes as "likely, not proven", and named it a suspect in the project's diary. All three points are true. None of them is an observation of the timer.

### 4.1 What each explanation predicts

An explanation can be tested if it says what one would see. Four were possible, and they differ in what the registers would show during the 30 seconds:

| Explanation | Count | `TIMEOUT` | SMI counter |
|---|---|---|---|
| Firmware reloads the timer | falls to zero, then jumps up | set briefly, or never visible | rises by one at each zero |
| The reset is blocked elsewhere | falls to zero twice | set | may rise |
| The timer does not run | does not move | clear | does not rise |
| The timer works, and the hang stopped it | falls, as long as the kernel does not hang | set after 15 s | may rise |

The third column refers to a counter in the processor, model-specific register 34h, that Intel calls `MSR_SMI_COUNT`. It counts system management interrupts since the last reset. The kernel cannot see what happens during such an interrupt, but it can see that one happened.

## 5. An experiment that only looks

The hanging kernel could show none of this, because it had stopped. The next kernel, built with `TCOWATCH=1`, arms the same timer, reloads it one last time, and then reads for 75 seconds without reloading. About a thousand times a second it reads the count, the status registers, the SMI counter and the register that enables SMIs. It prints one line each second, and two more whenever something changes: the values before and after.

```text
arm the timer; reload it once; forbid any further reload
until 75 s have passed:
    now = read count, status, control, SMI counter, SMI enable
    if the count went up, or any status or control bit changed:
        print the previous reading and this one
    else if a second has passed:
        print this reading
    keep the network running; wait 1 ms
stop the timer and end the run normally
```

Two details needed care.

**The reloads were hidden.** The kernel reloads its watchdog wherever it reads the clock, so that every loop with a time limit keeps the machine alive. The network code reads the clock too, and the network carries the output of the experiment. Leaving out the obvious reloads would not have been enough. The function that writes the register therefore got a flag that disables it, and the experiment sets the flag.

**The experiment had to end by itself.** If nothing reset the machine, the kernel would stop the timer after 75 seconds and restart the laptop through the firmware. Nobody would have to press a button to get the result.

### 5.1 Trying both outcomes first

An experiment with two possible outcomes needs a trial of both. In QEMU, the timer's reset can be switched off. This gave two runs:

- With the reset, the log ended at the second zero, after 12 seconds in that configuration.
- Without the reset, the kernel recorded the first zero, the jump of the count from 0 to 24, `TIMEOUT`, and 15 seconds later `SECOND_TO_STS`. It then continued to the end and restarted the machine.

A third trial ran the complete procedure against the stand-in for the laptop, and it started the wrong kernel. The option was called `WATCH` at first. In the shell `zsh`, `WATCH` is a special variable, and exporting it did not pass it on to the build. The option is now called `TCOWATCH`. Without the trial, the laptop would have been restarted for an ordinary run.

## 6. The result

```text
watch: 0 ms: now: count 25, TCO1_STS 0000, TCO2_STS 0000, TCO1_CNT 1000, SMIs 123
...
watch: 75000 ms: now: count 25, TCO1_STS 0000, TCO2_STS 0000, TCO1_CNT 1000, SMIs 123
watch: 75 s passed without a reset; the count went up 0 times
```

![](_assets/watchdog-count.png)
*The count, read once a second, with the same setting of 25 steps. The simulator's curve ends where it would reset the machine.*

All 76 lines have the same values. In the table of section 4.1 this is the third row. The timer does not run.

The suspect is cleared by the same lines. The number of system management interrupts stayed at 123, so the firmware's code did not run once in these 75 seconds. It could not have reloaded anything, and it had no reason to: the interrupt comes when the count reaches zero, and the count did not move.

The register that enables the interrupts did show that the timer's SMI was switched on. That part of the argument had been right. It only described something that would happen later in a sequence that never began.

## 7. Our code, or the machine?

The timer runs in the simulator and stands still on the laptop. Two causes remained. Our kernel might leave out a step that this chipset needs and the simulator does not. Or the timer might not work on this laptop for anyone.

Linux's driver separates them. It was written by others and is used on many machines. If the timer counts under Linux, the difference between the two programs contains our mistake. Ubuntu does not load the driver by itself, so it had to be started by hand, with the risk that it would work and reset the laptop.

It reported version 6 of the TCO block at the same address our kernel had found, and a time-out of 30 seconds. The remaining time stayed at 30. I read it over the network, every five seconds from the 42nd second on, until the driver was stopped 90 seconds after the start. Its state was "active" at every reading before that, and the laptop did not reset.

The driver computes the remaining time from `TCO_RLD`, the same register our kernel reads. So the two observations share one assumption: that this register shows the running count. Intel's register manual confirms it, for the desktop version of the chipset: "Reading this register will return the current count of the TCO timer." The missing reset does not depend on the register at all.

## 8. What the documents say

At this point experiments could not say more without a new idea about the cause. This is where documents help. They cannot tell what a machine does, but they can name a mechanism that one would not have thought of.

**Intel's firmware package.** Computer makers build their firmware from components, and Intel supplies one that initializes the chipset. Its settings are published as a header file. The one for this processor generation contains:

> Enable TCO timer. When FALSE, it disables PCH ACPI timer, and stops TCO timer. NOTE: This will have huge power impact when it's enabled. If TCO timer is disabled, uCode ACPI timer emulation must be enabled, and WDAT table must not be exposed to the OS.

This describes a chipset in which two timers stop together. The *ACPI timer* is a simple clock that operating systems use to measure time. If it is off, the processor's microcode answers in its place. The *WDAT table* is the firmware's way of telling an operating system about a watchdog.

**coreboot**, an open-source firmware, sets this option to 1 for this chipset family. Its comment says that it does the switching itself. Its header names the switch: `ACPI_TIM_DIS`, bit 1 of the register `PCH_PWRM_ACPI_TMR_CTL`, at offset 18FCh.

**Intel's register manual** describes this bit at the same offset: "ACPI Timer is disabled (halted at the current value)". Software can change it, and a reset clears it.

### 8.1 How well it fits, and what is missing

| Statement of the sources | On the laptop |
|---|---|
| The TCO timer is stopped | The count stands still, for our kernel and for Linux |
| No WDAT table may be present | There is none among the laptop's ACPI tables |
| The ACPI timer is replaced by microcode | It appears to count normally, as it would in either case |
| Leaving the timer on costs power | The laptop is a battery-powered device that uses the low-power standby mode |

The explanation fits, and it is still not proven. So did the previous one, in its first form. Three gaps are known:

- The switch has not been read on the laptop.
- The register manual is the one for the desktop chipset. The manual for the version in the laptop needs an account at Intel. coreboot gives the same offset for the laptop's family, which makes a difference unlikely.
- The manual says that the switch stops the ACPI timer. That the TCO timer stops as well is stated only in the firmware package.

The two explanations differ in one respect that matters. The first was assembled from things that can happen on such machines. The second was found after the observation had narrowed the question to "why does this timer not run?", and it answers exactly that.

## 9. What the kernel does now

The obvious next step was another experiment on the laptop. The owner of the laptop asked whether the watchdog was important enough for that. It is a convenience here. A hang costs two presses of a button, by a person who is sitting nearby. On a server in another building, the answer would be different.

So the question was attached to runs that take place anyway. While arming the watchdog, the kernel reads the switch. If the bits that the manual calls reserved are not zero, it assumes that the register is not the expected one and leaves it alone. If the timer is off, it switches it on:

```c
u32 v = *ctl, w = v;
if (v & ~3u)
    what = "reserved bits are set, so this is not that register: left alone";
else if (v & ACPI_TIM_DIS) {
    *ctl = v & ~(u32)ACPI_TIM_DIS;
    w = *ctl;
    what = w & ACPI_TIM_DIS ? "the timer is off and stays off"
                            : "the timer was off; switched on";
}
```

The kernel also no longer infers that the timer works. Before each reload it reads the count and remembers the lowest value. A running timer has moved by then, because reloads are at least one second apart and a step takes 0.6 seconds. At the end of every run the log says one of two things: the timer counts, or it stands still. In the simulator, the lowest count was 8 of 10.

This is the check that was missing from the beginning. It costs one read for each reload. It would have shown the standstill on the first run.

## 10. What went wrong on the way

- **"Armed" was printed for a timer that did not run.** The evidence was a set of correct registers. The claim was about behaviour.
- **The failed run was reported as passed.** The program checked that the laptop returned, and not what had returned it.
- **A suspect was named in the documentation too early.** The words "not proven" were there, but the book, the hand-over notes and the diary all repeated the idea within minutes, and all had to be corrected afterwards.
- **The textbook had promised the automatic reset.** The kit's description said that a bad run could not leave the laptop stuck. It had been true in the simulator only.
- **The experiment's own log was cut off.** The network adapter reports its speed about twice a second even if nothing has changed, and the driver printed each report: 147 lines in 75 seconds. This made the log longer than the 35,000 bytes that are saved in the firmware's variables. The copy sent over the network was complete.

## 11. Limits and open questions

- (Answered in section 12.) The cause is not confirmed. If the switch turns out to be clear, the explanation of section 8 is wrong too, and the standstill is open again.
- (Answered in section 12.) Switching the ACPI timer on may not start the TCO timer. The sources say that turning the setting off stops both. They do not describe the way back.
- One laptop with one version of its firmware was examined. Another version may behave differently.
- If the timer cannot be started, the processor offers another way. A performance counter can raise an interrupt that a kernel cannot switch off, and its handler could save the log and reset the machine. This helps only as long as the interrupt handling itself is intact.

### 11.1 Working rules

1. Check the effect, not the setting. For a timer, the effect is that it moves.
2. A safety mechanism that has never been triggered on the real machine is an assumption. Trigger it once on purpose, with somebody present.
3. Ask of every passing check which failure would also pass it.
4. Before building an experiment, write down what each explanation predicts. If two predict the same, the experiment does not separate them.
5. Try every outcome of an experiment in the simulator, not only the expected one.
6. If your code and an independent driver fail in the same way, stop looking in your code.
7. Use documents to find candidates, and the machine to decide between them.
8. Attach a small question to work that takes place anyway, instead of giving it its own experiment.

## 12. The answer, a few hours later

The next run on the laptop had another purpose: the kernel was to read the battery and the temperatures. The question about the timer came along, as section 9 had planned. The log contains two lines about it, one from the start and one from the end:

```
tco: ACPI_TMR_CTL 00000002, now 00000000: the timer was off; switched on
tco: the lowest count before a pet was 47 of 50: the timer counts
```

Bit 1 of the register was set, so the timer had been switched off. The kernel cleared the bit, and the register read back as zero. This time the evidence is not the register. Between two reloads the count fell from 50 to 47, which is 1.8 seconds at 0.6 seconds a step.

The run settles three of the questions in section 11:

- The switch exists at the expected address on this laptop, although the manual describes the desktop chipset.
- It stops the TCO timer together with the ACPI timer, as Intel's firmware package says and the manual does not.
- Clearing it starts the TCO timer again, which none of the documents had promised.

One doubt was examined. Linux's driver for the timer had been loaded in the session before. It cannot have left the timer running, because the kernel found the switch in the "off" position. A reset clears this bit, so something set it again during the start. The only program that runs before the kernel, apart from the kit's own loader, is the firmware.

What remains is the last step of the chain. The kernel stopped the timer in an orderly way at the end of the run. Nobody has seen the count reach zero on the laptop, and by working rule 2 the reset is therefore still an assumption. It takes one more run that hangs on purpose.

The order of events is worth keeping. Two experiments had narrowed the question without answering it, a sentence in a header file named a mechanism, and a few lines of code in an unrelated run confirmed it.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/kernel/tco.c` | The timer: `tco_arm()`, `timer_on()`, `tco_watch()`, `tco_pet()`, `tco_stop()` |
| `book/kern/devloop/host/devloop.py` | One complete run, and the check of how the laptop came back |
| `notes/hw-runs/2026-12-24-cycle23-*.txt` | The deliberate hang |
| `notes/hw-runs/2026-12-24-cycle24-*.txt` | The 75 seconds of reading |
| `notes/hw-runs/2026-12-24-cycle25-*.txt` | The run in which the timer counted |
| `notes/hw-runs/2026-12-24-linux-itco-wdt.txt` | Linux's driver on the same timer |
| `ttmp/2026/12/24/F12-USB-HUB…/sources/03-tco-timer.md` | The argument of section 8, with line numbers |
| `ttmp/2026/12/24/F12-USB-HUB…/reference/01-diary.md` | The detailed diary, steps 9 to 13 |

Documents:

- Linux 6.8, [`drivers/watchdog/iTCO_wdt.c`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/watchdog/iTCO_wdt.c), with [the SMI option](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/watchdog/iTCO_wdt.c#L524-L532).
- Intel's firmware package for Raptor Lake, [`FspsUpd.h`, `EnableTcoTimer`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/vendorcode/intel/fsp/fsp2_0/raptorlake/FspsUpd.h#L2636-L2642).
- coreboot, [`fsp_params.c`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/soc/intel/alderlake/fsp_params.c#L948-L959) and [`pmc.h`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/soc/intel/alderlake/include/soc/pmc.h#L107-L108), for the Alder Lake family, to which the laptop's chipset belongs.
- Intel, [*700 Series Chipset Family Platform Controller Hub Datasheet, Volume 2*](https://cdrdv2.intel.com/v1/dl/getContent/743845), document 743845, sections 4.3.84 and 31.1.

With this report: the readings in [watchdog-count-simulator.txt](_assets/watchdog-count-simulator.txt) and [watchdog-count-laptop.txt](_assets/watchdog-count-laptop.txt), and [watchdog-figures.py](_assets/watchdog-figures.py), which draws the figure.

Related: [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]], about the network connection that carried these logs, and [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]], about the program in which the code and its diary can be read. The run of section 12 is the subject of [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]].
