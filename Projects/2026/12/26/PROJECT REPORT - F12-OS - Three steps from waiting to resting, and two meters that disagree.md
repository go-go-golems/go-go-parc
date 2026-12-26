---
title: "F12-OS: Three steps from waiting to resting, and two meters that disagree"
aliases:
  - F12-LOW-POWER report
  - Tickless kernel and sleeping memory on Glimmung
  - Where the watts of an idle laptop went
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - power-management
  - c-states
  - rapl
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Three steps from waiting to resting, and two meters that disagree

On the afternoon of 25 December 2026 a Framework Laptop 12 ran on its battery. Its desk was open on the lit panel, a portable monitor and a network hub hung on two of its USB-C ports, and nobody touched it. It took 19.6 W. Of these, 7.0 W went into the processor's package, although the processor had nothing to do for more than nine tenths of the time.

Its operating system, Glimmung, is a small kernel written to explain this laptop's hardware. An [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake|earlier report]] found by single tests which parts keep the package awake. In those tests the rest of the system stood still. This report is about the next step: the same rest in a running system, with some sixty services, a network and a screen. Three changes brought it, two in the afternoon and one in the following night. Together they lowered the package by 2.6 W and the whole laptop by 3.6 W, each measured in turns against the state before.

The second subject is the measuring itself. The laptop has three meters for its power. For most steps they agree. For two they do not, and in the second of them one meter says 1.31 W and the other 0.28 W about the same event. The decision whether a further piece of work is worth doing depends on which of them is right.

> [!summary]
> - The last processor that only waits is the expensive one. To let seven of eight rest deeply saved 0.3 W, and the eighth one about 1 W more, because only then may the package rest too.
> - A kernel without a periodic tick has to know when each of its parts must be asked again. Glimmung asks all of them before each rest, and a cap of 100 ms covers whatever is missing from the list. The laptop wakes 110 times a second instead of 870.
> - The memory can sleep between two pieces of a picture that is on the screen. This was the largest single step for the laptop, 1.81 W, twice what the package's counter shows. It still has to be asked for by hand.
> - The counters of the package and of the whole laptop contradict each other by 0.35 W in one step and by 1.03 W in another. Until a third meter has decided, a saving counts only as far as the laptop's counter shows it.
> - Beside the package there remain some 8.5 W, the lit panel among them, and most of them have no name yet.

**Status.** The deep rest and the kernel without a tick are how every kernel begins since the evening of 25 December. The sleeping memory is built, was measured, and ran for ten minutes; it is off until somebody has watched both screens for an hour. Everything here is from one laptop, one firmware version (03.09) and two days.

## 1. Three meters, and what each one sees

| Meter | What it contains | How fast | Where it can mislead |
|---|---|---|---|
| Package, register `611h` | the cores, the graphics, and what they share: cache, memory controller, display engine | a counter of energy: two readings give the mean power between them | it does not see the memory chips, the regulators, or anything on the board. On this processor the counter for the memory, `619h`, reads 0 |
| Laptop, register `64Dh` (Psys) | everything that the laptop takes, including what its USB ports give away | the same | the value comes from a circuit at the charger. On the battery it read about 10 % more than the battery did |
| Battery, voltage times current from the embedded controller | everything, if the charger is out | slow: the current is an average that follows within tens of seconds | in short measurements it still shows the state before |

The first two are read with one instruction and can be compared over ten seconds. The third is the only one that does not come out of the processor. In five minutes on the battery, 32 readings gave 14.23 W for the laptop's counter and 12.95 W for the battery (run 42). So the absolute numbers of `64Dh` in this report are probably somewhat high, and differences between two states are safer than either state alone.

There is a second reason to trust differences only. The state of the laptop changes from run to run: whether the monitor is plugged in (4.1 W), whether the charger is, whether a screensaver paints. So each of the three steps was measured within one run, in turns: old, new, old, new. Two rules decide:

- Both readings of the old state lie on the same side of both readings of the new one.
- The difference is at least three times as large as the difference between two equal phases.

Turns are needed because a laptop changes by itself while one measures. It gets warmer, and its fan follows. With only one pair, such a drift looks like a result.

## 2. What a waiting processor costs

A processor with nothing to do executes `HLT` or `MWAIT` and stops until an interrupt comes. With `MWAIT` the kernel says how deep the rest may be. In the state C1 only the core's clock stops, and it continues after one to three microseconds. In C6 and below its voltage goes away, and coming back takes about 60. The package, which holds everything that the cores share, can rest only when *every* core rests deeply. It rests no deeper than the lightest of them allows.

This last rule makes the final waiting processor different from the others. Four measurements of the morning show it, with the monitor lit and the display as the firmware had left it:

| The seven others | The first processor | Package | of it the cores | Laptop | Package at rest |
|---|---|---|---|---|---|
| `HLT` | `HLT`, but awake every millisecond | 6.97 W | 1.94 W | 21.86 W | never |
| `HLT` | `HLT` | 6.45 W | 1.36 W | 20.66 W | never |
| deep (`MWAIT 0x60`) | `HLT` | 6.14 W | 0.96 W | 20.08 W | never |
| deep | deep | 5.16 W | 0.26 W | 19.71 W | 99.9 % in C2 |

The first line is how the kernel waited until then. The first three lines are from run 34, generation 1, and the last one from generation 29 of the same morning. So the step from the third to the fourth crosses two kernels, and is less certain than the others.

Seven processors that go from C1 into deep rest save 0.30 W together. The eighth one saves 0.98 W, three times as much as the seven before it. About 0.70 W of that is counted for the cores, and 0.28 W for what they share. With all cores deep, the package leaves its state C0 for the first time. The laptop's counter saw only 0.37 W of this step, which fits the uncertainty of comparing two kernels, or the doubt of section 6.

Two consequences follow for a kernel:

- **A half solution brings little.** Letting only the unused processors rest deeply leaves most of the possible saving with the one that is still used.
- **A forgotten processor is expensive.** After a reset, the firmware leaves the seven others in a loop of its own, which is not a deep rest. A kernel that never starts them must therefore still start and stop each of them once, so that they wait in *its* loop. Glimmung does this at every cold start; it takes about 80 ms.

The parked processors wait with `MWAIT` in a small page that has the same bytes in each kernel. The laptop changes its kernel often without a restart, and the successor must find the seven where the predecessor left them. That they can still be woken from C10 was checked in run 49, generation 3.

The same effect appeared again in the night, in another place. With the feature that [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs|lends further processors to programs]], a film cost 3.67 W above the idle laptop with one small core lent, and 4.08 W with four, for the same work. The kernel lets each lent processor wait in C1, so that it can answer quickly. Three more that wait in C1 are the likely cause of the 0.41 W. This is a conclusion from the code; the states of the single cores were not recorded.

## 3. Step one: rest deeply, although there is still a tick

Until then the kernel looked at everything a thousand times a second, and waited in C1 in between. The first change left the tick alone and only changed the depth: C6 for the first processor, C10 for the others.

| | Package | Laptop | Wakes a second | Package in C2 |
|---|---|---|---|---|
| all in C1 | 7.05 and 7.04 W | (16.64) and 19.64 W | 980, 988 | 0 % |
| C6 and C10 | 6.08 and 6.08 W | 18.23 and 18.26 W | 870, 873 | 76 % |

*Test `power.resting`, run 49, generation 1. The value in brackets does not count: the monitor's plug was pulled during that phase.*

The step brought 0.96 W for the package and 1.39 W for the laptop. A millisecond is long enough for C6. For the laptop there is only one valid reading of the old state, so its spread is not known.

## 4. Step two: no tick

Each wake costs energy, 1.0 to 1.5 mJ in the measurements of that day. A thousand of them are more than one watt. The work of the kernel's look-round is usually nothing at all: no packet has come, no timer has passed.

Removing the tick is easy, and knowing what then goes wrong is not. An interrupt announces a packet or a key. But some parts of a kernel wait without an interrupt. TCP must send a segment again if no answer comes. A USB port that was reset must be looked at after a fixed time. Text for the screen is collected for 2 ms and painted at once. With a tick, all of them are asked anyway. Without it a forgotten one does not fail; it is late now and then, and nobody sees why.

So each part has a second function, `due()`, that answers one question: if no interrupt comes, when must you be asked again? The kernel asks all of them anew before each rest. Nobody sets or cancels an alarm, so none can be forgotten.

```c
u64 loop_until(u64 now) {
    if (wakes_came() != begun) return 0;       /* 1 */
    u64 to = programs_wake();
    for (each part) {
        u64 due = part->due();                 /* a time, 0 or NEVER */
        if (due <= now) {
            if (due > turn_began && !again)
                return 0;                      /* 2 */
            due = now + 1 ms;                  /* 3 */
        }
        to = min(to, due);
    }
    return min(to, now + 100 ms);              /* 4 */
}
```

*Shortened from `kernel/loop.c`.*

1. *The gap between looking and resting.* An interrupt can come after the parts were asked and before the processor rests. The kernel counts all interrupts. If the count has changed since the turn began, it does not rest and takes one more turn. No part needs a mark of its own for this.
2. *A moment that falls into the turn.* A part's time can come after it was asked and before the timer is set. Then nobody has asked it, and one more turn follows at once. Two such turns never follow each other, or a part that always answers "now" would keep the processor awake.
3. *A part that wanted to be asked by now, and has been.* It waits for something that it cannot name. It is asked again after a millisecond. Without this line the loop would turn without any rest, everything would work, and only the watts would show it.
4. *The cap* covers whatever is missing from the list. Ten wakes a second cost about 0.01 W.

How deep the rest should be depends on how long it will last. C6 pays from 0.38 ms on and C10 from 3.14 ms, by the firmware's table. The kernel expects the smaller of two numbers: the time until the next known moment, and twice the mean of the last rests. The second one is needed because interrupts from outside come before the known moment.

| | Package | Laptop | Wakes a second | Package in C2 |
|---|---|---|---|---|
| tick of 1 ms, C6 | 6.11 and 6.07 W | 18.27 and 18.21 W | 868, 874 | 76 % |
| no tick, C10 | 5.34 and 5.31 W | 17.84 and 17.80 W | 111, 109 | 91 % |

*Test `power.tickless`, run 49, generation 1.*

The package takes 0.77 W less and the laptop 0.42 W less. The prediction had been 25 to 45 wakes a second. It was made for a laptop without a browser. The browser that draws the desk looks about sixty times a second whether there is something to paint.

### How to find a wrong answer before it does harm

The dangerous mistake is a part that says "not before 40 ms" and then does something after 3. The question can be asked while the tick is still there. Before each rest the kernel calculates until when it *would* sleep, and sleeps for a millisecond as before. If a part then acts earlier than it had said, and no interrupt came in between, its name goes on a list.

The list caught the network twice. That was point 2 above, which the first version did not have. A TCP segment that comes a millisecond late harms nobody. But a list of errors is only useful if its normal state is empty.

## 5. Step three: the memory sleeps while the screen is lit

After the second step the package was in its state C2 for 91 % of the time and never deeper. What held it there was the picture. A screen is sent again 60 times a second, and the display engine reads it from memory. But the engine has a buffer and fills it in bursts, so there are pauses. During a pause the memory can refresh itself and stop its clock, which is the package state C3. The engine needs registers, called *watermarks*, that say how early the memory must be woken. The firmware leaves them off. The [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake|earlier report]] calculates them and shows the first test.

That test held every other part of the system still. In a running system there are two new difficulties. The watermarks are right for one state of the screens only, and a wrong one shows wrong points. So the rule is simple: whoever is about to change a screen switches them off first. Once a second a small part of the kernel looks whether they may come back, and at the same time whether a pipe has reported an empty buffer. After a single report they stay off until the next kernel.

| Memory may sleep | Package | Laptop | C2 | C3 |
|---|---|---|---|---|
| no | 5.64 and 5.46 W | 15.49 and 15.53 W | 88 % | 0 |
| yes | 4.71 and 4.63 W | 13.80 and 13.60 W | 35 % | 53 % |

*Test `power.memory`, run 50, generation 47, 26 December, 00:18. The monitor was dark, and nobody was there.*

The package takes 0.88 W less, the laptop 1.81 W less. Both are far beyond the spread of equal phases, 0.18 and 0.20 W. Work of the processor alone raises the laptop's number by 1.20 to 1.22 times the package's, because the regulators between them lose some. That explains 1.06 of the 1.81 W. The remaining 0.75 W fit memory chips that refresh themselves, which the package's counter does not see. No meter here can confirm it.

Ten more minutes followed without an empty buffer. For the first three the laptop took 12.3 to 12.4 W and the package 3.8 W. Then the screensaver began, and it was 13.1 and 4.3 W. These are the lowest numbers of this system with a lit panel so far.

The step is not the default yet, because no register can say whether a person sees a flicker.

## 6. Two meters that contradict each other

The last case comes from another question. A video engine in the graphics part of the processor decodes films, and [[PROJECT REPORT - F12-OS - What a video engine has to be told about a film|in one film]] it cost more than the processor doing the same work. A script then took the way apart into steps (run 50, 26 December, 02:05). One of them only held the engine awake, without giving it work:

| From one state to the next | Package | Laptop |
|---|---|---|
| at rest to awake without work | +1.27 and +1.35 W | +0.17 and +0.39 W |
| awake to decoding 60 pictures a second | +0.81 W | +1.11 W |

The package is a part of the laptop. If it takes 1.31 W more, the laptop must take at least 1.31 W more, unless another part takes less at the same moment. The laptop's counter shows 0.28 W. In the very next step it shows more than the package's counter, as it should.

![](_assets/f12-low-power-steps.png)

*Change in power by the two counters. Each pair is from one run with the states in turns. In the two rows where the upper bar is longer, the counters contradict each other. For the first three rows it is a decrease, for the last two an increase.*

The chart shows that this was not the first time. When the tick went away, the laptop also saved less than its package, by 0.35 W. There are three explanations, and none is proved:

- *The package's counter estimates.* It could add a fixed amount when a unit is awake. The 1.31 W consist of 0.64 W for the graphics and 0.64 W for the cores. The same number twice, and a graphics part that takes the same 0.64 W whether it decodes or not, speak for this explanation.
- *The laptop's counter is wrong in light load.* It was compared with the battery in one state of rest only.
- *Some part outside the package really takes less.* Nobody knows of one.

The consequence is practical. To let the engine sleep between two pictures of a film would save 1.31 W or 0.28 W, and only the first is worth the work. So the rule was written down before the next measurement: the sleep will be built only if the package shows at least 0.5 W *and* the battery, with the charger's cable out, confirms at least 0.3 W. That run has not happened yet.

A related doubt concerns the target. Ubuntu on the same laptop showed 1.36 W for the package at rest, and 3.09 W for the whole laptop, with a monitor connected that alone takes about 4 W from the port. The second number is hardly possible. It suggests that this counter cannot be believed in the deepest states, and those are where the work is going.

## 7. Every step in one table

The columns are what the two counters said before and after. Only within one row may numbers be subtracted. The bold rows were measured in turns; most of the others are one state after the other. The rows are not a chain, since monitor, charger and screensaver differ from run to run.

| Step | Package before → after | Laptop before → after | Difference | Run |
|---|---|---|---|---|
| Seven processors into deep rest, the first in `HLT` | 6.45 → 6.14 | 20.66 → 20.08 | −0.30 / −0.58 | 34, gen. 1 |
| The first one too *(two kernels compared)* | 6.14 → 5.16 | 20.08 → 19.71 | −0.98 / −0.37 | 34, gen. 1 and 29 |
| The memory may sleep, single test | 5.16 → 4.01 | 19.71 → 17.65 | −1.15 / −2.06 | 34, gen. 29 |
| **Deep rest in the running system, with the tick** | 7.05 → 6.08 | 19.64 → 18.25 | **−0.96 / −1.39** | 49, gen. 1 |
| **No tick** | 6.09 → 5.33 | 18.24 → 17.82 | **−0.77 / −0.42** | 49, gen. 1 |
| **The memory sleeps in the running system** *(on request)* | 5.55 → 4.67 | 15.51 → 13.70 | **−0.88 / −1.81** | 50, gen. 47 |
| What the screensaver adds, before its repair | 6.78 → 9.37 | 20.34 → 23.44 | +2.59 / +3.10 | 36, gen. 0 |
| What it adds, after | 7.34 → 7.95 | 22.13 → 23.08 | +0.61 / +0.95 | 42, gen. 4 |
| Hidden tiles behind the desk no longer ask their services | 5.57 → 5.32 | 15.64 → 15.40 | −0.25 / −0.24 | 50, gen. 47 |
| The monitor's picture and its supply off | 6.81 → 6.65 | 20.41 → 16.23 | −0.16 / −4.18 | 36, gen. 0 |
| A film of 720 lines by the processor instead of the engine *(one after the other, not in turns)* | 13.48 → 10.50 | 25.15 → 21.83 | −2.98 / −3.32 | 50 |
| *Costs:* the feature for several processors, switched on and unused | | | +0.005 ± 0.008 / not judged | 50, 01:11 |
| *Costs:* Wi-Fi, from ready to joined | | | +0.53 / +1.15 | 49, gen. 2 |

*All values in watts, means of the phases that count. A minus sign means that the laptop takes less.*

The three bold steps add up to 2.6 W for the package and 3.6 W for the laptop. This is a sum of two runs, not a measurement of its own.

## 8. What remains, and what each next step should bring

With the memory asleep the laptop takes about 12.3 W, of which 3.8 W are the package. So 8.5 W are outside it. The panel's light accounts for about half a watt at the usual 25 %, and a joined Wi-Fi card for about 0.8 W more than a sleeping one. The panel's own electronics, the memory, the SSD, the regulators and the embedded controller share most of the rest, and nobody has separated them.

| Next step | Expected | On what the number rests |
|---|---|---|
| The memory sleeps by default | −1.8 W for the laptop | measured; it needs an hour, both screens and a pair of eyes |
| The USB-C controller sleeps when its ports are empty, so that the package may reach C6 | package at 2 to 3 W | a guess from Ubuntu, which reaches C6 on the same lit screen. This controller as the only obstacle is an inference from the data sheet |
| The SSD rests when nobody asks it | about −0.3 W | measured: 0.27 and 0.28 W in its two states of rest |
| Wi-Fi sleeps between two beacons of its network | at most −1.15 W | the whole cost of being joined |
| The video engine sleeps between two pictures | −0.28 or −1.31 W during a film | section 6 |
| The browser stops looking 60 times a second | about −0.06 W | calculated from the energy of one wake |

The deepest package state, C10, is out of reach with a lit screen here. It needs a panel that keeps its picture by itself, and Ubuntu reports that this one cannot. So the lit laptop has a floor that better software does not remove.

For comparison, [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep|asleep with its memory refreshed]] the laptop takes at most 0.69 W, by the battery.

## 9. Mistakes, and what found them

- **A rule that the old state passed too.** An early test asked that the package be in C2 and C3 together for half of the time. The state before the change fulfilled that with C2 alone. The rule asks for C3 now. A rule should be tried on the comparison first.
- **A prediction for another laptop.** The 25 to 45 wakes a second did not include the browser. The test failed, and it was right to fail: afterwards it listed who had woken the processor.
- **The error list accused an innocent part.** It named the log six times. The log had made no promise; the kernel had taken its own guess, the millisecond of point 3, for one. A detector needs a test of its own.
- **The screensaver as an unnoticed load.** A picture that is meant to appear when nobody works cost 3.1 W, more than any step above has saved. The repair keeps the 20 pictures a second and paints only what has changed. The idea of asking the processor for a lower speed during this work changed neither watts nor speed. By the code, only one of the eight processors had asked. All of them can ask now, but this is switched off until it has been measured.
- **Comparisons with somebody at the plug.** One of eight phases in run 49 is unusable, since the monitor's cable was turned round at that moment. It was noticed only because the time had been written down.

## 10. What holds elsewhere

*For most x86 laptops:* the package rests only as deeply as the least resting core; `MWAIT` hints and the residency counters are Intel's. The firmware's picture comes without power saving, as Intel's manual says, and a kernel that takes it over must do this itself. The structure of the loop does not depend on this hardware. Linux solves the same problem differently, with one ordered structure of timers and a periodic tick that stops when a processor is idle. That scales to thousands of timers, where asking fifteen parts in turn would not.

*For this laptop only:* every number of watts, the 0.38 and 3.14 ms, the watermarks, the missing self-refresh of the panel, the monitor's 4.1 W, the 10 % between counter and battery, and the contradiction of section 6. Another model with the same processor can differ in each of them.

## 11. Limits and open questions

- Which counter is right about an awake engine, and where are the 0.35 W of the step without a tick (0.34 in the earlier report, rounded differently)? Both need the battery as the witness, with phases of a minute.
- What does Ubuntu take in the same state, on the same day, by the battery? It is the target, and it has not been measured properly.
- Does the sleeping memory hold for an hour, with two screens, and with sound? The sound has a buffer of its own that must be filled in time.
- Three times a second a rest ends without a counted interrupt. The firmware's own interrupts are not the cause: their counter stood still. It costs about 3 mW.
- The feature for several processors was found to cost nothing when unused, but only with the package in C2. When deeper states come, this has to be measured again. How deeply lent processors should wait between two pieces of work is not decided.

## 12. Working rules

- Measure both states in one run, in turns, and write the rule for judging before the run.
- Believe a saving when the meter of the whole machine shows it. A part's own meter only explains it.
- If a part takes more than the whole, one meter is wrong. Do not take the mean and do not choose the pleasant number; find a third meter.
- Write down what is plugged in, whether the charger is connected, and what the screen shows. Without that a number of watts cannot be compared with anything.
- Give a new way of resting a detector, a cap and a way back, in this order, and only then make it the default.

## Sources

In the private repository:

- Tickets F12-LOW-POWER (guides 01 and 02, diary), F12-POWER, F12-SMP (rules P1 and P2), F12-VIDEO (guide 02, sections 8.11 to 8.13), F12-SAVER.
- Code: `book/kern/devloop/kernel/loop.c`, `resting.c`, `parked.c`, `memsleep.c`, `watermark.c`; the tests in `js/tests/power.js`. The chart is made from the logs by the ticket's `scripts/06-steps-as-a-figure.py`.
- Book, sections 19.3 to 19.5.
- Logs in `notes/hw-runs/`:
  - section 1: `2026-12-25-cycle42-sleep-S3-battery.txt`, `2026-12-25-cycle36-gen0-power-budget.txt`
  - section 2: `2026-12-25-run34-gen1-power.txt`, `2026-12-25-run34-gen29-package.txt`, `2026-12-25-cycle49-gen3-deep-rest.txt`, `2026-12-26-cycle50-P2-a-film-on-several-processors.txt`
  - sections 3 and 4: `2026-12-25-cycle49-gen1-power-idle.txt`
  - section 5: `2026-12-26-cycle50-memory-sleeps.txt`; for the factor 1.20 to 1.22 also `2026-12-25-run33-gen10-power.txt`
  - section 6: `2026-12-26-cycle50-where-the-watts-of-a-film-go.txt`, `2026-12-25-ubuntu-sleep-s2idle.txt`
  - section 7 also: `2026-12-26-cycle50-a-film-with-and-without-compiled-javascript.txt`, `2026-12-25-cycle42-gen4-pace.txt`, `2026-12-26-cycle50-tiles-rest-behind-the-desk.txt`, `2026-12-26-cycle50-P1-the-long-form.txt`, `2026-12-25-cycle49-gen2-watts-of-the-radio-and-of-charging.txt`
  - section 8: `2026-12-25-cycle35-bench0.txt`, `2026-12-25-cycle49-gen1-power-light-and-picture.txt`, `2026-12-25-cycle48-gen1-sleep-S3-20-minutes.txt`, `2026-12-25-ubuntu-root.txt`

## Related notes

- [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]: the states of rest, the first tests, the calculation of a watermark.
- [[PROJECT REPORT - F12-OS - Which program takes the watts when no meter sees a program]]: how time and wakes are charged to programs, and the parts outside the processor.
- [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]: how the seven others are used and returned.
- [[PROJECT REPORT - F12-OS - What a video engine has to be told about a film]]: the engine of section 6.
- [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep]]: the state in which nothing runs at all.
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]]: the measurement of the bursts.
