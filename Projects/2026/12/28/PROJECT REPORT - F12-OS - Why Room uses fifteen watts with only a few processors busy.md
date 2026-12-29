---
title: "F12-OS - Why Room uses fifteen watts with only a few processors busy"
aliases: [F12-ENERGY-SCHED]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why Room uses fifteen watts with only a few processors busy

At one point during the experiment, the Framework Laptop 12 was drawing the Noise application at 52.33 visible pictures per second. The processor package consumed 15.00 watts. With secondary placement disabled, seven of its eight logical processors were parked. The remaining processor spent 98.7 percent of the interval executing instructions at an average active frequency of 4.08 GHz.

That observation explains why counting busy processors gives an incomplete description of power. The operating system decides where threads may run and how idle processors should wait. Hardware decides which clock frequency to deliver and which power states it can reach. There is also a limit on power for the entire processor package. To understand this workload we need measurements at all three levels.

## Start with the work the display receives

Noise is a synthesizer on Glimmung, our operating system for the Framework Laptop 12. Its Room view animates three creatures in the test scene. Pressing the Sleep preset starts a sound stream. The browser prepares geometry, the drawing service submits commands to the integrated graphics processor and the desktop presents the picture. The browser can have two drawings outstanding. A reply with the flag `seen` means the picture was reported visible. Throughout this article, one visible reply counts as one visible picture. The opening 52.33 pictures/s and the warm control’s 56.62 pictures/s use that same measure under different placement policies.

We measured the increase in the visible count over six seconds. Counting draw submissions would also credit pictures that never appeared. We checked the sound stream separately. A stream can exist while its playback counter stands still. The previous [[F12-ROOM-PRESENT]] experiment exposed that problem. Here each interval begins with a fresh press of the preset, and the logs preserve both the number of sound frames heard and the number missed.

The first control recorded 13,470 additional missed sound frames. That window remains in the raw data. We excluded it from the decision and ran the comparison again after warm-up. The cause of those misses is still open. There were no further misses inside the measured windows.

## Four numbers that answer different questions

For comparison, consider a control with secondary placement enabled. The browser could now use two additional logical processors. The measurements came from generation 57, the kernel build containing this experiment.

| Logical processor | Physical location | Active time | Active MHz |
|---|---|---:|---:|
| CPU0 | First performance core | 53.6% | 4209 |
| CPU2 | Second performance core | 33.6% | 4202 |
| CPU3 | Second performance core | 32.1% | 4207 |

The total across all processors was approximately 1.20 logical processors continuously active. The browser could run on two logical processors sharing the same physical execution hardware. Summing active fractions tells us how much logical processor time was occupied. It cannot give the number of independent physical cores consumed.

The Processors service derives active time from the increase in the reference-rate active counter, MPERF, divided by the increase in the time stamp counter. APERF counts cycles at the delivered active frequency. Dividing APERF by MPERF and multiplying by the reference clock gives the active MHz in the table. In the bench API these counters are `done`, `awake` and `at`. The code lives in `book/kern/devloop/js/services/processors/service.js`.

Power is energy divided by time. In this same interval the package averaged 18.43 W. The separate CPU core and graphics counters yielded 12.22 W and 0.85 W. Both domains are included in the package. A program using the GPU can still spend substantial energy preparing work, handling messages and running the browser. The counters cannot tell us how much energy any one function used.

Finally, the energy for each visible picture is the package energy difference divided by the increase in visible replies. The result here was 313.7 millijoules. The energy readings surround the page measurements by a small margin because the host collects them separately. This accounts for small differences when recomputing energy from the rounded watts and display rate.

## Who chose the speed?

CPU0 reported zero in `IA32_PM_ENABLE`. Intel hardware-managed performance states were disabled. The kernel's optional background speed controller, `bench.pace()`, also reported zero changes. CPU0's legacy performance control register read hexadecimal 0C00. Bits 15 through 8 therefore held the ratio 12.

It is tempting to multiply by 100 MHz and predict 1.2 GHz. [Chapter 19 of the local hardware book](http://127.0.0.1:8766/book/#s19-2) describes a direct experiment on this processor. A request of 11 produced 2,169 MHz under the original settings. A request of 12 allowed 4,489 MHz. This machine enters its turbo range at that transition. The inherited request can remain fixed while delivered frequency changes by more than a gigahertz. The request read 0C00 at both ends of all twenty windows. We left that request alone and changed the package budget.

[Intel specifies the Core i3-1315U](https://www.intel.com/content/www/us/en/products/sku/232136/intel-core-i31315u-processor-10m-cache-up-to-4-50-ghz/specifications.html) at 15 W base power and 55 W maximum turbo power. [Framework specifies the 13th-generation Laptop 12](https://frame.work/laptop12?tab=specs) at 15 W sustained and 40 W boost in Performance and Balanced modes, or 20 W boost in Efficiency mode. Firmware had programmed 20 and 55 W on this machine. Glimmung's heat service selected 15 and 40 W on the connected charger. These are different sources of information about the same machine.

The first programmable limit, PL1, applies to a longer average. PL2 constrains shorter excursions. A six-second average of 18.43 W can coexist with a 15 W PL1. We also need to know when the processor actually reported a constraint.

## Read a limit as an event

Intel's [Software Developer's Manual](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html), volume 4, table 2-39, describes the performance limit reasons register. The bench read register 64Fh on CPU0 at the endpoints and once each second between them. The low bits describe the instant of the read. Corresponding bits sixteen places higher record past occurrences.

| Low bits observed | Interpretation |
|---|---|
| 0x1000 | Turbo ceiling for the active cores |
| 0x0400 | Long-term package power limit |
| 0x0800 | Short-term package power limit |

An earlier reading of 0x14020000 had bits 28, 26 and 17 set. It recorded turbo, PL1 and thermal history with none of those reasons active at the instant of observation. It carried no timestamp. During the warm control the low bits read 0x1000 twice, then 0x0400 five times. The following intervals repeatedly reported PL1. This is direct evidence that the processor was power limited during playback. The sparse readings cannot tell us the fraction of all cycles affected or what another core reported.

## Can the scheduler obtain longer rests?

A logical processor in C0 executes instructions. In C1 it has stopped executing and can resume quickly. A deeper state such as C6 permits more hardware to power down. In chapter 19's tests, waking from a shallow processor wait took about one or two microseconds. Waking from deeper waits took roughly sixty to eighty-five. A busy sibling can prevent a deep rest, and hardware may grant a shallower state than requested. The duration of each uninterrupted idle interval determines which choice pays.

The Glimmung scheduler previously gave every selected worker a shallow wait. CPU0 already had a predictor that tracks recent wait lengths. Commit `de846a2` makes the same arithmetic available to workers, with independent history for each. CPU0 also knows the time to its next timer deadline. The worker has no equivalent deadline in this loop.

```text
arm detection of a write to the queue's signal word
check shutdown and inspect all ready slots
if a slot is ready, take it
otherwise:
    predict twice the recent mean wait
    select the deepest supported and permitted state
        whose break-even duration fits
    wait, then measure elapsed time
    recent mean = (7 × previous mean + elapsed time) / 8
```

Arming detection before checking the queue matters. A job can arrive after the last check and before the processor begins waiting. The existing MONITOR and MWAIT sequence protects that interval. The implementation in `kernel/spread.c` preserves this order. The thresholds come from `kernel/resting.c`. A recent mean of 300 microseconds predicts 600 microseconds. That qualifies for the 381 microsecond C6 threshold and falls short of the 3,144 microsecond deepest threshold.

During the warm adaptive interval the workers requested deeper than C1 on 13,531 of 76,454 measured waits. The shared physical core spent just 0.4 percent in C6 and 0.0 percent in C7 at the displayed precision. A sibling still running can prevent deep idle. Hardware can also choose a shallower state. To distinguish those effects we would need the timing of simultaneous idle gaps and the granted states. The number of requests alone cannot establish either.

## The decision

Each row below represents a separate six-second window on the same laptop. The controls flank the intervention in time. They show drift and do not provide a statistical confidence interval. The table uses the warm series, excluding the earlier series with the failed audio control.

| Warm policy | Package W | Visible pictures/s | mJ per visible reply |
|---|---:|---:|---:|
| C1 before | 15.87 | 56.62 | 281.7 |
| Adaptive | 14.90 | 55.61 | 269.8 |
| C1 after | 14.96 | 57.58 | 261.9 |

Comparison with the first control alone suggests a saving of nearly a watt. That control crossed into PL1 enforcement. Against the subsequent control the saving was only 0.06 W and energy per visible reply increased. The design required at least 0.1 W saved and lower energy per visible reply against both controls, with less than 1 ms added per reply and no new sound misses or drawing failures. We kept the adaptive option available and left selected workers on C1 by default.

Changing placement also carried a cost. One large worker reached 59.42 pictures/s at 18.72 W. Two efficiency workers reached 50.90 at 16.39 W. Their energy costs were 316.8 and 324.3 mJ per visible reply respectively. These were exploratory windows at different times in the run. They do not establish a general ranking of the core types.

## Reducing power while executing

By the time the 20 W boost trial ran, PL1 was already binding at 15 W. We therefore tested equal sustained and peak settings to make the short limit observable. Each row below again represents one six-second window. Each reduced budget had a 15 W control on either side. The sampled short-limit bit was set throughout these comparisons.

| Budget | CPU0 active GHz | Visible pictures/s | mJ per picture |
|---|---:|---:|---:|
| 15 W before | 3.77 | 57.43 | 262.8 |
| 12 W | 2.92 | 49.85 | 242.2 |
| 15 W after | 3.77 | 57.22 | 263.4 |
| 15 W before | 3.82 | 57.56 | 261.9 |
| 14 W | 3.54 | 54.34 | 260.3 |
| 15 W after | 3.79 | 57.14 | 264.2 |

At 12 W, package power fell by a fifth and energy per picture fell about eight percent. The time per visible reply rose by about 2.6 ms. At 14 W it rose by 1.032 ms relative to the faster control and 0.904 ms relative to the slower one. The result straddles the decision threshold. A single comparison cannot resolve a 32 microsecond margin. The installed system retains its 15/40 W charger policy.

The next question is which active work can be removed from each visible picture. Cutting active cycles could preserve delivery at a lower clock. The experiments here establish a cost for lowering the budget while keeping the work in place.

## Check the evidence

Ticket `F12-ENERGY-SCHED` is under `ttmp/2026/12/28` in F12-OS. Commit `5d34bc3` contains the measurements. From the project root try the following command.

```sh
python3 ttmp/2026/12/28/F12-ENERGY-SCHED--*/scripts/03-summary.py \
  notes/hw-runs/2026-12-28-energy-sched-warm.txt
```

Find the adaptive row and compare CPU2 and CPU3. Their active shares differ, while their C6 shares agree. Repeat with the file ending in `low.txt` and compare active time with active frequency. At 12 W the processors were active for more of the interval while drawing fewer visible pictures. That check explains why CPU percentages alone cannot predict the cost of the animation. It leaves open which browser and kernel operations account for the most active cycles.
