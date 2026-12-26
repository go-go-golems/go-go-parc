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
> - When the count does reach zero, the laptop's firmware takes the processor from the kernel and keeps it. The reset follows 2.4 seconds later. So a kernel has one countdown and not two, and our settings had been twice as long as the truth (sections 13 and 14).
> - Two numbers that fitted well were wrong: a step of the timer is 0.586 s and not 0.6, and one measured time was the difference of two clocks (sections 15 and 16).
> - The watchdog does not end every stop. Twice the laptop stopped inside the firmware's part of the way into sleep, with the timer armed, and stayed there until somebody held the power button (section 18).

**Status.** Updated on 26 December 2026. The timer counts on the laptop, it resets a kernel that has stopped, and it is measured what happens in between. Sections 1 to 11 were written before any answer was known, and only a few remarks were added to them. Section 12 is from the evening of the first day and tells why the timer had stood still. Sections 13 to 17 are from the second day and tell what happens at zero. Section 18 is from the third day and discusses two stops of the second. All observations come from one laptop on two days.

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

(This is what the simulator does, and what our code assumed. On the laptop the second round is short: section 14.)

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

What remains is the last step of the chain. The kernel stopped the timer in an orderly way at the end of the run. Nobody has seen the count reach zero on the laptop, and by working rule 2 the reset is therefore still an assumption. It takes one more run that hangs on purpose. (It was made the same evening: section 13.)

The order of events is worth keeping. Two experiments had narrowed the question without answering it, a sentence in a header file named a mechanism, and a few lines of code in an unrelated run confirmed it.

## 13. The first resets, and they came too early

The next deliberate hang ended as it should. The laptop restarted by itself, and nobody touched the button. But the reset came at most 16.8 seconds after the kernel's last line, and the kernel had promised 30.

More resets followed, each after a crash:

| Steps written | The kernel had promised | The reset came after the last line |
|---|---|---|
| 25 | 30 s | 16.8 s at the most |
| 50 | 60 s | 29.5 s, give or take one |
| 50 | 60 s | 30 s, give or take two |

Twice the steps take twice the time, so the timer did it. And it is always about half of what was promised. The kernel had divided by two because the reset takes two rounds. It looks as if there were only one.

Linux has been through this. Its driver for the same timer changed its mind four times. In April 2017 it began to halve the number, because "all versions count down twice". In September the change was taken back, after a report of early resets. In May 2021 it was tried again, only for machines whose firmware is not called at the first zero. In October that was taken back as well: a reset after twice the time "is still better than a watchdog reset after half the configured value".

The reason for this back and forth is the interrupt of section 4. At the first zero the chipset can call the firmware, and what the firmware does then decides how long the second round lasts:

| At the first zero | The second round | 50 steps mean |
|---|---|---|
| nobody is called | as long as the first | 60 s |
| the firmware loads the smallest number and waits | about two seconds, and the kernel does not run | 31 to 33 s |
| the firmware resets the machine in its own way | none | 30 s |
| the firmware clears `TIMEOUT` and returns | the next zero is a first one again | never |

The second row is what Intel asked for in 2002, in its application note AP-725: the handler "is expected to set the TCO_TMR register to its minimum allowable value, write to the TCO_RLD register and then stall". The last row is what coreboot's ordinary handler does. A driver for all machines cannot know which row it is on. A driver for one machine can find out.

The kernel was corrected the next morning. It reads the register that enables these interrupts. If the firmware will be called, it reckons with one countdown, and otherwise with two. This was enough for daily work. It did not say which row was the right one, and a crashed kernel cannot tell.

## 14. A kernel that watches its own end

The deciding test is the opposite of a hang. The kernel stops reloading the timer and stays healthy.

```text
reload the timer with 50 steps, one last time; t0 = now
until the machine is reset, or 70 s are over:
    read count, TCO1_STS, TCO2_STS, number of SMIs
    if a status or the number of SMIs changed, or a second has passed,
       or the count is below 3 and has changed:
        print the time since t0 and all four
    keep the network running; wait 1 ms
if 70 s are over: print FAIL, restart in the ordinary way
```

Before the run it was written down what each explanation predicts:

| Explanation | Last line | Then |
|---|---|---|
| A: the firmware keeps the processor | at the first zero | a silence of a second or more, cause "watchdog" |
| B: the firmware returns, the chipset's second round is short | after the first zero, with a small count going down | reset at the end of that count |
| C: the firmware resets by a way of its own | at the first zero | reset at once, another cause |
| D: the first zero is enough | at the first zero | reset at once, cause "watchdog" |

The test ran on the laptop once, with its owner beside it. These are lines of its log:

```text
watchdog: 0.740 s: count 49, TCO_STS 0000 0000, SMIs 145
...
watchdog: 27.850 s: count 2, TCO_STS 0000 0000, SMIs 145
...
watchdog: 28.435 s: count 1, TCO_STS 0000 0000, SMIs 145
...
watchdog: 28.935 s: count 1, TCO_STS 0000 0000, SMIs 145
```

The count was due to be zero at 29.02 s. No line about it came, nor any other. The processor began again 2.40 s after that moment, and the chipset named its watchdog as the cause, and nothing else. This is explanation A. B would have printed for two more seconds. C and D have no two seconds.

```mermaid
sequenceDiagram
    participant K as Kernel
    participant T as TCO timer
    participant F as Firmware (system management mode)
    K->>T: last reload, 50 steps
    Note over K,T: 29.0 s: the kernel works on and prints the count
    T->>F: first zero, TIMEOUT, SMI
    Note over K: the kernel has lost the processor
    F->>T: probably: 4 steps, reload
    Note over F: waits and does not return, 2.3 s
    T->>K: second zero: the chipset resets the machine
```

The chipset's name for the cause is "reached zero for the second time". That looks like a contradiction to a log with one countdown. It is none. Both rounds took place, and the kernel was present at the first one only.

One detail stays open. Four steps, the smallest number that Linux's driver accepts, are 2.34 s and leave 0.06 s for the reset itself. This fits a firmware that does what AP-725 asks. It would also fit a chipset whose second round is short by itself, while the firmware only waits. The data sheet of the laptop's own chipset calls the second timer "hard-coded" and gives no length. Seen from the kernel, the two are the same.

The simulator differs from the laptop in one more place. It shows the count 0 for a whole step before it sets `TIMEOUT`. The laptop calls the firmware as soon as the count becomes 0. A program that waits to read "0" works in the simulator and waits in vain on the laptop.

## 15. Measuring two seconds across a reset

The time between the last line and the reset separates A from D. No ordinary clock of the kernel survives a reset, because the processor's own counter, the TSC, starts at zero again. The battery-backed clock goes on, but it shows whole seconds only.

The solution is to look for the moment when that clock *changes*. It can be found to a few milliseconds by reading the clock in a loop. Each side writes this moment down in ticks of its own counter:

```text
edge():
    s = seconds of the battery's clock
    loop: read the seconds until they differ from s
    return (new time, TSC now / TSC rate)       # "17:07:51 was 43.136 s after my reset"

began = new time - TSC time                     # when this start of the machine began
```

| Who | The clock changed to | After its own reset | So its counter began at |
|---|---|---|---|
| the kernel, before its end | 17:07:51 | 43.136 s | 17:07:07.864 |
| a program in Linux, afterwards | 17:09:45 | 83.314 s | 17:08:21.686 |

The last reload was 42.397 s after the first of these starts, at 17:07:50.261. The zero 29.021 s later was at 17:08:19.282, and 2.404 s remain until the new start.

### 15.1 The same calculation, done wrongly

Earlier on the same day a kernel had frozen by accident, with 100 steps. I took the arrival of its last line from the clock of the computer that receives the log, and the new start from the laptop's battery-backed clock. The result was 59.9 s. The setting was 60 s, so this looked like a precise confirmation, and it went into the textbook.

The laptop's clock was 0.8 to 1.4 s behind the other one. The true time was 60.7 to 61.3 s. This is one countdown of 58.0 to 58.6 s plus the 2.4 s of the firmware, which nobody had measured at that point. The wrong number agreed better with the wrong expectation than the right one would have.

## 16. A step of 0.586 seconds

The rules for the run said that the last line would come between 29.4 and 30.6 s. It came at 28.935 s. By the letter of the rules, the run decided nothing.

The window had been reckoned with 0.6 s a step. The data sheet says "approximately 0.6 seconds". The log can say it better, although each line contains only a whole number. If the count goes from 50 to 49 at a time *p* and then falls every *s* seconds, a reading of *n* at the time *t* means

> p + (49 − n) · s ≤ t < p + (50 − n) · s

Two readings remove the unknown *p*. A reading *n* at *t* and a later one *m* at *u* give

> (u − t) / (n − m + 1) < s < (u − t) / (n − m − 1)

The upper bound needs readings that are at least two steps apart. The 40 lines form 780 pairs, and together they leave 0.5833 s to 0.5864 s. 0.6 is excluded.

The ACPI timer runs at 3.579545 MHz, and 2²¹ of its ticks take 0.58587 s. This lies inside the bounds, and the two timers stop together (section 12), so the one is probably derived from the other. No document that I found says so.

Changing a rule after the result is known is a way to fool oneself. Here it is defensible for one reason: the length of the step comes from the lines before the zero, and the verdict comes from what happened after it.

The kernel goes on reckoning with 0.6 s. A test that asks for 30 s gets 28.7 to 29.3. The rule for its users, more than the longest wait and never less than 25 s, has room for that.

## 17. Asking the chipset why

A restart destroys the evidence in memory. The chipset's power management controller keeps a note: a register whose bits name the cause of the last reset, among them bit 6, "Host TCO watchdog timer reached zero for the second time". Our kernels now print this register at every start, and a small program for Linux does the same.

The note was right each time, and it was still misread once. After somebody had pressed the power button, the register said "by software". No software of ours had done that. Another bit in the same controller tells whether the memory kept its power through the last restart. After an ordinary restart and after the watchdog it was 1, and this time it was 0. So this had been no plain reset. Switching a machine on is not a reset in the sense of the register, and so it may leave an older note standing.

Three rules follow for reading such registers:

- Read them before arming the watchdog, because arming clears its status bits.
- Read them in the first system after the reset, because the next reset overwrites them.
- Read something beside them that tells whether the last start was of a kind that writes a note at all.

The firmware leaves more behind. After each reset by the watchdog there is a record in the ACPI table for boot errors, about 3,300 bytes long. Its identifier is the one that coreboot gives to Intel's CrashLog, the state that the processor and the chipset save from their units in a crash. Linux finds the record and skips it, because it is longer than what Linux prints. Its contents have not been read.

## 18. Two stops that it did not end

Until here the report could be read as "the watchdog now works". What had been tried was one kind of stop: the kernel hangs while the machine is awake. In the afternoon of the second day the laptop stopped twice in another place.

### 18.1 The last step into sleep belongs to the firmware

To send a PC into S3, the sleep in which only the memory keeps its power, a kernel writes the number of the state and a bit called `SLP_EN` into a register of the chipset. On this laptop a second register has the bit `SMI_ON_SLP_EN` set. The write then does not start the sleep. It raises a system management interrupt, SMI. The processor runs a program of the firmware, in a mode that the kernel can neither see nor interrupt, and that program is expected to write `SLP_EN` once more, this time with effect.

```text
kernel:    reload the timer; write the state; empty the caches; write SLP_EN
firmware:  its own preparations; SMI_ON_SLP_EN := 0; empty the caches; write SLP_EN; wait for ever
chipset:   takes the power away
```

Twice the kernel's last line was "now SLP_EN", and nothing followed. The picture stood still and the power light did not pulse. The cause was found the same day: the display engine went on sending to a port whose plug had been pulled out. The timer had been armed with 50 steps, and reloaded a few instructions before the write. The first of the two stops lasted eleven minutes, until the button was held.

### 18.2 What it was not

| Explanation | Why not | How it is known |
|---|---|---|
| The kernel had halted the timer | For S3 it only reloads it. (In an earlier stop, and before every power off, it does halt it.) | read in the code of that day |
| The timer could not reset the machine | 50 steps, "never reset" clear, its clock switched on, each read back | in both logs |
| The first zero calls the firmware, and that is locked | True, but the second zero needs no program at all | data sheet 743845, 31.1.5 |
| A processor in system management mode holds the reset back | In the run of section 14 it was in that mode from the first zero on, and was reset 2.4 s later | the time is measured; the mode follows from the silence |
| A processor that does not answer holds the reset back | The chipset waits four seconds for its answer and then resets everything | data sheet 763122, 22.1.11 |

During the firmware's program the first zero cannot be served, since a processor in that mode takes no further SMI. The second countdown may then be a full one. Two full countdowns of 50 steps are 58.6 s. Eleven minutes are more than eleven times that.

### 18.3 What is left

| | Who stopped the timer | What speaks for it |
|---|---|---|
| 1 | an earlier program of the firmware | a few seconds before each sleep the kernel itself calls one, to receive the events of the power button. Nobody had looked at the timer after it |
| 2 | the firmware's program for `SLP_EN` | Linux's driver leaves the timer on before S3, because it "will be stopped by the platform firmware before the state is entered" |
| 3 | the chipset, as soon as `SLP_EN` is written | Intel's note of 2002: the timer "only counts down in an S0 state", and the platform "is assumed to go to a sleeping state when the SLP_EN bit is set" |
| 4 | nobody: the reset came and was dropped | the chipset does that in the deeper sleeps S4 and S5. Nothing is written about S3 |

The second is the most probable and is not proved. The firmware of this laptop is not public. A search through 91 files of published firmware code for system management mode, from Intel and from coreboot, found no line that halts, reloads or forbids the timer.

The first line of the table corrects a sentence of ours. The project's notes said that the timer "was counting" at the second stop. What the logs show is that it had been armed when the kernel started. Between the two moments a foreign program had run. The kernel now prints the state of the timer after that program and once more just before the write, so that the next sleep, for whatever purpose, says whether explanation 1 is out. In the simulator the line is there and the timer runs.

A longer test is written down with its rules and has not been run. The kernel can clear `SMI_ON_SLP_EN` and do the last step by itself. If the laptop then sleeps in the same state, the firmware's program was what waited, and what stopped the timer. If the processor goes on, two readings five seconds apart must differ by eight or nine steps, or the chipset does not count in this state.

### 18.4 What it means for a kernel

A table of the states in which one relies on a watchdog, each with the run in which it was tried, says more than the sentence "armed". For this laptop it reads: awake, yes; with the processor package resting lightly, yes; from one kernel to the next, the timer runs on; before a kernel has armed it, no; at the last step into sleep, no; on the way to power off, no, because the kernel halts it itself. Where it does not reach, the cause of a stop has to be removed. The kernel now gives the display's port back before every sleep.

Linux has no net under this step either. For hangs there it can write the last step into the clock on the battery and read it after the next start.

## 19. What is still open

- Whether the firmware or the chipset makes the second round short. No observation from the kernel can separate the two.
- What holds the timer at the last step into S3 (section 18).
- What the CrashLog of a stopped kernel says, and whether it names the place where it stopped.
- Whether the timer counts while the processor package is in its deepest idle states. In the two lighter ones, C2 and C3, it does: with all processors resting for three seconds, five and six steps passed.
- Another version of this laptop's firmware may behave differently, and other laptops certainly do. The test takes half a minute and one restart.

## 20. Working rules, continued

9. To learn what happens after an event that stops a kernel, let a healthy kernel run into it.
10. A data sheet's "approximately" is a tolerance that somebody has to measure before a rule is built on it.
11. Subtract two times only if one clock gave both.
12. Be as careful with a number that fits as with one that does not. The 59.9 s were never questioned, because they were so close to 60.
13. A safety net is worth what has been tried. Try it in each state in which you will rely on it.
14. A setting that was read back at the start may be gone later, if a program that is not yours has run in between. Read it again.
15. When a prediction fails on a side issue, say so before drawing the conclusion, and say which part of the evidence the conclusion rests on.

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
| `book/kern/devloop/kernel/watchdog.c` | The test of section 14 |
| `book/kern/devloop/kernel/why.c`, `host/whyreset.c` | The cause of the last reset, in the kernel and in Linux |
| `notes/hw-runs/2026-12-25-cycle38-*.txt` | The run of section 14 |
| `ttmp/2026/12/25/F12-WATCHDOG…/design-doc/01-…guide.md` | All observations, the explanations, and the rules fixed before the run |
| `ttmp/2026/12/25/F12-WATCHDOG…/scripts/02-run-38.py` | Every number of sections 14 to 16, computed from the logs |
| `notes/hw-runs/2026-12-25-cycle44-gen0-stopped-at-SLP_EN.txt`, `…-cycle47-…` | The two stops of section 18 |
| `ttmp/2026/12/25/F12-WATCHDOG…/scripts/04-who-touches-the-timer.py` | The search through published firmware code |

Documents:

- Linux 6.8, [`drivers/watchdog/iTCO_wdt.c`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/watchdog/iTCO_wdt.c), with [the SMI option](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/watchdog/iTCO_wdt.c#L524-L532).
- Intel's firmware package for Raptor Lake, [`FspsUpd.h`, `EnableTcoTimer`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/vendorcode/intel/fsp/fsp2_0/raptorlake/FspsUpd.h#L2636-L2642).
- coreboot, [`fsp_params.c`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/soc/intel/alderlake/fsp_params.c#L948-L959) and [`pmc.h`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/soc/intel/alderlake/include/soc/pmc.h#L107-L108), for the Alder Lake family, to which the laptop's chipset belongs.
- Intel, [*700 Series Chipset Family Platform Controller Hub Datasheet, Volume 2*](https://cdrdv2.intel.com/v1/dl/getContent/743845), document 743845, sections 4.3.84 and 31.1; for sections 14 to 17 also 4.3.1 and 4.3.88 to 4.3.90.
- Intel, [*Using the Intel ICH Family Watchdog Timer (WDT)*](https://www.uefi.org/sites/default/files/resources/Watchdog%20Descriptor%20Table.pdf), application note AP-725, 2002, pages 16 to 20.
- Intel, [*700 Series Chipset Family On-Package Platform Controller Hub Datasheet, Volume 1*](https://cdrdv2.intel.com/v1/dl/getContent/763122), document 763122, chapter 4: the "hard-coded" second timer.
- Linux, the four changes of mind: [1fccb73011ea](https://github.com/torvalds/linux/commit/1fccb73011ea), [fc61e83a2930](https://github.com/torvalds/linux/commit/fc61e83a2930), [cb011044e34c](https://github.com/torvalds/linux/commit/cb011044e34c), [6e7733ef0bb9](https://github.com/torvalds/linux/commit/6e7733ef0bb9).
- Linux, [commit f321c9cbf3bb](https://github.com/torvalds/linux/commit/f321c9cbf3bb), 2015, and [`drivers/base/power/trace.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/base/power/trace.c#L23-L60), for section 18; document 743845, section 4.2.4, for `SMI_ON_SLP_EN`; document 763122, table 62; AP-725, pages 16, 17 and 21.
- coreboot, [`cper.h`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/include/cper.h#L512-L514): the identifier of a CrashLog record.

With this report: the readings in [watchdog-count-simulator.txt](_assets/watchdog-count-simulator.txt) and [watchdog-count-laptop.txt](_assets/watchdog-count-laptop.txt), and [watchdog-figures.py](_assets/watchdog-figures.py), which draws the figure.

Related: [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]], about the network connection that carried these logs, and [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]], about the program in which the code and its diary can be read. The run of section 12 is the subject of [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]].
