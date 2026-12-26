---
title: "F12-OS: What a limit in watts takes and what it gives"
aliases:
  - F12-HEAT report
  - Power limits and heat on Glimmung
  - Fifteen watts instead of twenty
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - power-management
  - rapl
  - thermal
  - measurement
status: active
type: project
created: 2026-12-26
repo: 2026-12-24--f12-os
---

# What a limit in watts takes and what it gives

In the night of 26 December 2026 a test loaded all processors of a Framework Laptop 12, and a watching script ended it: 106 °C, where the processor's limit is 100. The laptop ran Glimmung, a small operating system written to explain this machine's hardware. The alarm was false. The number came from a thermometer that counts from the wrong end, and it was 10 degrees too high. Looking for the reason led to a second finding: Glimmung let the processor take 20 watts for as long as it liked, while the laptop's maker specifies 15.

This report explains how a processor limits its own power, how a kernel can lower that limit without being able to raise it, and what the lower limit costs. The measurement followed the design by two hours, with the rules for passing written down before. With 15 W instead of 20, a calculating load was 10 °C cooler after a minute and did 91 % of the work. The second number is correct and misleading, and the report shows why 89 % is the one to use.

> [!summary]
> - An embedded controller that computes `110 - distance` for a processor whose limit is 100 shows 10 degrees too many. It has no number at all at the limit itself.
> - The long power limit, PL1, holds for a running average over 28 seconds. A lower PL1 took effect 16 to 24 seconds after a load began, and does nothing for a short one.
> - The same limits exist in a processor register and in the memory of a PCI device. They are two limits, and the lower one holds.
> - 15 W instead of 20 W cost 11 % of the work once the limit held, and saved 25 % of the package's power.
> - A comparison over one minute contains the free seconds at its beginning. For long work they have to be left out.

**Status.** The kernel can lower the limits, for one piece of work or for always. The permanent use is switched off until the laptop's owner has decided. All measurements are from one laptop with a Core i3-1315U and one firmware version. The hour-long behaviour at 15 W has not been measured.

## 1. Two thermometers with one source

The processor has a thermometer in each core. It does not report a temperature, but the distance below its own limit, which Intel calls TjMax. On this processor TjMax is 100 °C, and software can read both numbers: a distance of 40 means 60 °C.

The laptop has a second computer, the embedded controller. It runs the fan, and it asks the processor for its temperature over PECI, a connection made for this purpose. The answer is again a distance. The controller's firmware is public, and its conversion is short:

```c
*cpu_temp = ((*cpu_temp ^ 0xFFFF) + 1) >> 6;
if (*cpu_temp >= CONFIG_PLATFORM_EC_PECI_TJMAX)
    return EC_ERROR_UNKNOWN;
*cpu_temp = CONFIG_PLATFORM_EC_PECI_TJMAX - *cpu_temp + 273;
```

The constant is 110 in the build for this laptop. The true limit is 100. So a processor at 60 °C, with a distance of 40, becomes 70. At rest, 20 pairs of readings showed a mean difference of 11.2, between 10 and 13. Under full load it was 10.3 to 11.0 in the mean of each run. The remaining degree is probably rounding and the time between the two readings; that is a guess.

The function has a second property, and it matters more. At the limit the distance is 0. The conversion turns 0 into 1,024, which is not below 110, and the function returns an error. The sensor has no number exactly when it would be needed. This is read from the source and was not provoked.

Two consequences hold for any system that reads such a controller:

- A sensor needs a name and a known origin before its number may stop anything. Glimmung now corrects this one in its driver, by the sensor's name and only for a known firmware.
- Two readings that come from the same sensor are no two witnesses. During the night the test's own record of 93 °C had first been taken as support for the script's number. Both had asked the same controller.

## 2. What protects the processor without anybody's help

Before a kernel is given anything to do with heat, one question has to be settled: does safety depend on it? For this processor Intel's datasheet says no. At TjMax a circuit lowers speed and voltage step by step. It "does not require any additional hardware, software drivers, or interrupt handling routines", and it "is always enabled" (743844, section 4.1.3.1). Far above that, at about 130 °C, the processor stops by itself. The board's controller has thermometers of its own and its own thresholds.

So the kernel got no emergency brake of its own. A second one would have needed a sensor, a threshold and a test, and it would have guarded against a failure that nobody has seen. What remained was comfort and measure: a cooler case, a quieter fan, and comparisons with other systems at equal limits.

## 3. A limit for an average

The processor counts its energy, computes averages of its power, and lowers its speed when an average is above its limit. Two of these limits stand in the 64-bit register `610h`, `MSR_PKG_POWER_LIMIT`:

| Bits | Meaning | The firmware's value | With 15 and 40 W |
|---|---|---|---|
| 14:0 | PL1, the long limit, in eighths of a watt | `0A0h`, 20 W | `078h`, 15 W |
| 15, 16 | switched on; may go below the requested speed | 1, 1 | unchanged |
| 23:17 | time constant of the average, tau | 28 s | unchanged |
| 46:32 | PL2, the short limit | `1B8h`, 55 W | `140h`, 40 W |
| 47, 48, 55:49 | the same three for PL2 | on, tau 2.4 ms | unchanged |
| 63 | lock until the next reset | 0 | never written |

In the unit of eighths the whole change is `004281B8 00DD80A0` to `00428140 00DD8078`.

A limit in watts has an advantage over a lower clock speed. The same speed takes different watts for different work, and heat follows the watts. With a limit the processor finds the highest speed that fits, by itself and all the time, also when the kernel has stopped.

There is a second copy of these limits in the memory of a PCI device, `00:04.0`, at offset `59A0h`. Under Ubuntu this laptop shows 20 and 55 W in the register and 15 and 40 W in the device. Intel states for the desktop processors of this generation that the two "are evaluated separately" (743846, section 3.3.29). Then both have to be met, and the lower one decides.

## 4. A function that can only lower

A mistake in code that writes such a register should make the laptop slower, never hotter. In Glimmung this is a property of one function, and no other code writes the register:

```text
lower(one, two):
    now = read(610h)
    if now is locked: do nothing
    if now is not what we wrote last: say so in the log
    one = max(one, 8 W)                 less than the laptop needs at rest is no use
    one = min(one, firmware.PL1)        this comes last, so it wins
    two = min(max(two, one), firmware.PL2)
    want = firmware's word with these two numbers
    write(610h, want); read it back; compare
```

The word is built from the firmware's word each time, and not from the present one. Errors cannot add up, and the switches and time constants can only be the firmware's.

Programs do not call this function. They state a wish, and the lowest wish holds:

```js
await bench.cool({ watts: 12 }).during(() => sh("threads storm 60"));
bench.cool({ watts: 12, for: "10 min" });
```

The kernel holds a wish together with the program that made it and an end in time. It is gone when the block ends, when the time is over, or when the program ends, also by a crash. A wish without an end is an error: `cool: how long? Add for: "10 min", or .during(…)`. Before a kernel hands over to the next one, the firmware's word is written back. A test on another computer imitates the register and checks each write for a changed bit outside of the two numbers.

## 5. The measurement

The rules were fixed before the first run. The most important ones:

- The two runs with 15 W take 15 W ± 1 in their last 20 seconds, and the runs with 20 W more than 17. Otherwise the register alone does not decide.
- They are at least 5 °C cooler than the others.
- After a program with a wish is ended by force, the old word is back within one second.
- A run stops at 97 °C twice in a row, at 99 once, when a sensor is silent, or when the fan stands. The program that watches runs on the laptop, so that a broken network cannot prolong the load.

The load was seven threads that only calculate and count their steps. The order was A, B, B, A, with 20 W in A and 15 W in B, because a laptop that slowly warms would otherwise favour whatever came first. Each run began at 65 °C or less.

![Four runs of a minute: watts of the package and the processor's temperature](_assets/f12-heat-minute-at-15-and-20-watts.png)

| Run | Package, last 20 s | Temperature, last 20 s | Steps in the minute | PL1 held from second |
|---|---|---|---|---|
| A1, 20 W | 21.9 W | 87.5 °C | 203.1 million | never |
| B1, 15 W | 15.0 W | 77.2 °C | 185.6 million | 24 |
| B2, 15 W | 15.0 W | 75.2 °C | 182.3 million | 16 |
| A2, 20 W | 20.3 W | 87.5 °C | 201.3 million | 44 |

All rules passed. The device's memory went on showing 20 W during the runs B, and the package held 15. So on this mobile processor, too, the two places are separate limits, and a lower register decides. The opposite case, which Ubuntu uses, was not tried.

### 5.1 Why the limit comes late

In B1 the package took 21 W for 23 seconds, although 15 were allowed. In a last run with a wish for 12 W nothing changed for 16 seconds; then the power fell to 11.8 W within two. This is how PL1 is defined. The average starts low, because the laptop has rested, and it has to rise to the limit first. Until then only PL2 holds, and 55 or 40 W are more than this load ever takes.

For an exponential average with the constant tau, a load of `P` after a rest at `R` reaches the limit after `tau * ln((P - R) / (P - PL1))`:

| PL1 | Load before the limit | Calculated, `R` = 6 W, tau = 28 s | Seen |
|---|---|---|---|
| 12 W | 21.3 W | 14 s | 17 s |
| 15 W | 21.3 W | 25 s | 24 s, 16 s |
| 20 W | 21.7 W | 62 s | 44 s |

The formula gives the order of size. It does not give the seconds, and the second run with 15 W is far off. Letting the average continue through the pauses between the runs makes it worse: 9 seconds instead of the 16 that were seen. Intel's datasheet speaks of an exponential average in one section, and in a note of control "via PID algorithm with this Tau". The algorithm is not published. The resting power is taken from an earlier measurement and was not recorded between these runs.

For a kernel this has a practical meaning. PL1 makes long loads cooler and leaves short ones alone, which is usually what a person wants. Who needs fewer watts from the first second has to lower PL2 as well.

### 5.2 Which number describes the cost

B did 91.0 % of A's steps, and "nine percent" was the first answer. The picture contradicts it. In the first 16 to 24 seconds B ran as fast as A, and in a run of 60 seconds this is a third of the time. In an hour of building it is less than one percent.

Only the seconds in which a limit held describe long work:

| | Package | Steps in a second | Steps for a joule of the package |
|---|---|---|---|
| no limit reached (A1) | 21.4 W | 3.39 million | 158 thousand |
| 20 W holds (A2) | 19.9 W | 3.28 million | 164 thousand |
| 15 W hold (B1, B2) | 15.0 W | 2.91 million | 195 thousand |

At 15 W the load does 89 % of the work that it does at 20. The power falls by 25 % and the work by 11, because a lower speed also needs a lower voltage. Work that waits for memory or a drive should lose less; this was not measured.

The unlimited load takes only 22 W on this laptop. So 20 W is hardly a limit at all for seven threads, and 15 is the first one that is felt.

### 5.3 What a minute cannot show

The processor's temperature follows its power within seconds. The heat pipe and the case need minutes. In both runs A the temperature was still rising slowly at the end. A longer test of the same morning, with the firmware's limits and a changing load, showed 90, 97 and 98 °C at the ends of its 2nd, 7th and 12th minute for the same mixture of work, and was ended at 100 °C in the 13th. In the runs B the temperature stopped rising as soon as the limit held. Whether it stays there for an hour is open.

One reading has no explanation. After A1, the processor's own note "has been at the limit" was set, although it had been cleared before, none of 60 readings had shown more than 89 °C, and the register that records why a core was slowed had no note about heat. After A2, equally hot, the note was not there.

### 5.4 The other thirteen watts

While the package took 15 W, the laptop took 27. The processor has a counter for the whole platform as well, fed by the charger's circuit. Over 260 seconds with loads between 11 and 22 W the two counters fit a straight line, never more than half a watt beside it:

```text
laptop = 9.7 W + 1.16 × package
```

The first number belongs to everything that does not follow the load: the lit screen, the memory, the radio, the fan at 5,600 turns a minute. How it is divided is not known. The factor contains the loss in the voltage regulators, and whatever else grows with the load. That is a conclusion from the shape of the line. According to the datasheet the battery's charging is not included.

It follows that a watt saved in the package is worth 1.16 at the socket, and that for the whole laptop the same work at 15 W needs about 8 % less energy than at 20, and not 16.

## 6. What to keep for other machines

- **Read a sensor's source before its number.** A temperature that is computed from a distance carries the assumption of a limit. The assumption may belong to another processor.
- **Look for every place that holds a limit.** On Intel's recent processors the register, the device's memory and the embedded controller can each have their own. The lowest decides, and a tool that shows only one of them shows only a part.
- **Let code that touches limits be unable to raise them.** Build the word from the firmware's value, change two fields, never write the lock, and read back.
- **Tie a wish to its owner.** A limit that outlives the test that wanted it falsifies the next measurement.
- **Plot every second before quoting a ratio.** The mean over a run mixes the time before a controller acts with the time after. For running averages with a constant of 28 seconds, a minute is short.

## 7. Added at noon: the decision, and an hour of work under a limit

**The decision.** The laptop's owner read the numbers of section 5 and decided on the same morning: 15 W is the normal limit, also with a strong charger, and 40 W for a short time (35 W on the battery). This is what the maker specifies, and what Ubuntu uses on this machine. The mechanism needed no change. The service that watches the heat has a setting, and its first value is now "the laptop's limits" instead of "the firmware's". One line gives the 20 and 55 W back. Until this service has started, some seconds after the kernel, the firmware's limits hold.

The change reaches further than the processor. Every measurement of speed or power from before 09:57 on 26 December was made under other limits. A comparison across this moment has to say which limit held, or it measures the decision and not the program.

**What an hour says.** Section 5.3 ends with what a minute cannot show. Between 07:00 and 07:51 the first long load under a limit ran, for another purpose: a test of programs on several processors, 48 times 60 seconds of calculation with a few seconds between them ([[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]). The script set a limit before each minute and wrote down what followed.

| | limit | highest temperature in a minute | package, mean of the minute |
|---|---|---|---|
| twelve minutes, at 05:45 | the firmware's 20 W | 98 °C at the end of a minute; then a guard ended the run at 100 | not recorded |
| the first minute, at 07:00 | 15 W | 91 °C | 17.1 W |
| the 47 minutes after it | 12 W | 71 to 85 °C, median 80 | 12.1 to 12.4 W |

Three things follow.

- **A limit holds over an hour as it does over a minute.** The package took what the register allowed, with a deviation of at most 0.4 W, in all 47 minutes.
- **The temperature stops rising.** The mean of the highest values is 79, 81, 80 and 79 °C for the four quarters of the 47 minutes. A laptop whose cooling cannot follow would show a rise from one quarter to the next.
- **A limit for an average does not bound the highest temperature.** The one minute at 15 W reached 91 °C and ended at 79. Section 5.1 explains how this can be: for the first 16 to 24 seconds PL1 does not act, and only PL2 stands above the load. That the 91 °C fell into these seconds is likely and not recorded, because the log has one highest value for each minute and no time for it.

The first open question below is answered in part only. The hour ran at 12 W, because the script lowers the limit when it sees 90 °C. A quarter of an hour at 15 W has still not been measured.

Evidence: guide of ticket F12-HEAT, section 6.2; diary, step 4; ticket F12-SMP, guide, section 17; logs `2026-12-26-054424-f12-smp-storm-60-minutes.txt` and `2026-12-26-070035-f12-smp-storm-60-minutes.txt`.

## Open questions

- The end temperature at 15 W, after a quarter of an hour and in a warmer room.
- Who writes 15 and 40 W into the device's memory under Ubuntu.
- Where the values can be read that the embedded controller sends over PECI. They do not appear at `59A0h`.
- What set the note about the limit in run A1.

## Where things are

- Design, rules and results: ticket F12-HEAT, `design-doc/01-…guide.md`, sections 4, 6 and 8.
- The function and its test: `book/kern/devloop/kernel/cool.c`, `host/cooltest.c`. The words for programs: `js/drivers/cool.js`. The service: `js/services/heat/service.js`.
- The measurement: the ticket's `scripts/03-heat-runs.py`; the numbers of section 5 `04-when-a-limit-bites.py`; the picture `05-picture.py`. The record: `notes/hw-runs/2026-12-26-0558-f12-heat-E0-E1-E2-E3.txt`.
- The book: sections 13.7 (the controller's thermometer), 19.2 and 19.5 (the limits).
- Related reports: [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree]], [[PROJECT REPORT - F12-OS - Which program takes the watts when no meter sees a program]].
