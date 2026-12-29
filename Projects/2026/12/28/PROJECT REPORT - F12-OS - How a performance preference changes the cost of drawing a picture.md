---
title: "F12-OS - How a performance preference changes the cost of drawing a picture"
aliases: [F12-HWP]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a performance preference changes the cost of drawing a picture

Glimmung can now tell each logical processor on the Framework Laptop 12 how strongly to favor fast execution. The setting is called Energy Performance Preference (EPP). In a warm run of the Noise synthesizer, moving from the midpoint of 128 to the performance endpoint of zero raised visible delivery from 56.51 to 59.15 pictures per second. The cost per picture rose from 258.4 to 317.5 millijoules. What did those extra pictures cost, and when would we want them?

To interpret this comparison we need to identify what the operating system requested, what the processor delivered and how much useful work the application completed. Generation 58 of Glimmung, our operating system for the laptop, gives us a way to observe all three.

## Where a performance request takes effect

The i3-1315U has two performance cores, each exposing two logical processors, and four efficiency cores. The operating system schedules eight logical processors. The first, CPU0, runs the central kernel loop. It can lend a browser thread to another logical processor through a slot in the worker's queue. Each processor has a local performance request. Two logical processors on the same core can make different requests while sharing execution resources.

In [[F12-ENERGY-SCHED]] the legacy request on CPU0 held hexadecimal 0C00 throughout twenty windows. The active clock still changed from about 4.2 GHz to 2.9 GHz. The hardware book's chapter 19 explains a peculiarity of this machine. The ratio 12 in this field already permits turbo. The old interface gave us little control over the intermediate range.

Intel's [hardware-controlled performance states](https://cdrdv2-public.intel.com/843857/253669-sdm-vol-3b-dec-24.pdf#page=12), abbreviated HWP, let software describe a range and a preference. EPP occupies one byte. Zero favors fast completion, 255 favors conservation. It specifies neither watts nor a fraction of maximum frequency.

The earlier hardware test in `book/kern/devloop/kernel/speed.c` established that we could enable HWP. That test gave each processor a fixed level to run a calculation. A running desktop needs a different lifetime. It must keep the choice across many thread switches and permit a change while the program continues to run.

## Decode the first request

Before replacing generation 57 we read zero from the enable register. Enabling HWP persists until hardware reset. An ordinary Glimmung kernel replacement can inherit an already enabled processor. We recorded the earlier state because a later kernel cannot reconstruct it from the current enable bit.

Generation 58 checked the processor model and the hardware capability bits. CPU0 then read back 2147498497 from the low part of its request. Convert that decimal number to hexadecimal and separate it into bytes.

| Bits | Value | Meaning |
|---|---:|---|
| 7 through 0 | 01 | Lowest permitted level, 1 |
| 15 through 8 | 3A | Highest permitted level, 58 |
| 23 through 16 | 00 | Hardware chooses autonomously |
| 31 through 24 | 80 | Energy preference 128 |

The highest level on an efficiency core was 33. The corresponding request is 80002101 in hexadecimal. Both processors received the same preference. The local range came from each processor's capabilities. The implementation preserves the upper half of the register and operates only with local control.

## A request can be pending

The important distinction for an operating system programmer is between publishing a request in memory and executing a register write on the intended processor. Each worker owns its local write. CPU0 publishes a single word containing the preference and optional ceiling. The worker compares that word with its last successfully applied value before it takes on another job.

```text
bench.hwp({cpu: 2, epp: 128, max: 40})
    CPU0 publishes the two fields together
    CPU2 receives a job
    CPU2 clips the ceiling to its own range
    CPU2 writes the request and reads it back
    CPU2 runs the job
```

A processor parked in the low-memory wait loop can remain there through a kernel replacement. Its first observation can therefore be missing. Starting every processor just to refresh a status display would disturb the power measurement. The bench reports a pending request until the processor has supplied a matching local observation. A readback still tells us only the request. We need cycle counters for delivered speed.

In the final ceiling test CPU2 received a maximum level of 40. CPU3 retained its full range. CPU2 averaged 3,170 MHz while active and CPU3 averaged 3,661 MHz. These averages describe the cycles observed during each logical processor's own periods of activity. They cannot demonstrate two independent simultaneous physical clock rates.

## Hold the application constant

Noise animates three figures in its Room view while the Sleep sound preset plays. We used GPU rendering and permitted browser work on two large logical processors. The display path returns a flag named seen when a picture was reported visible. We count each seen reply as one presented picture, even if its contents resemble the last. We counted these replies over six seconds and started the sound preset for every interval. Two early windows recorded 111 and 2,398 new missed sound frames, so we repeated the comparison on the warmed application.

| EPP in time order | Visible pictures/s | Package W | mJ per picture |
|---:|---:|---:|---:|
| 128 | 56.51 | 14.52 | 258.4 |
| 0 | 59.15 | 18.61 | 317.5 |
| 128 | 56.69 | 14.32 | 254.1 |
| 64 | 58.95 | 17.85 | 305.0 |
| 128 | 56.86 | 14.76 | 262.6 |

Each row represents one window. Only the midpoint has repeated observations. The other settings need more runs to establish repeatability. No sound misses or drawing failures accrued in these five windows. The package counters cover the cores, graphics and shared hardware. Differencing the energy counter and dividing by the number of visible pictures gives the last column. The host reads the energy counters just outside the page timing interval. The resulting numbers can differ slightly from dividing rounded watts by pictures per second.

The operating system kept its long power limit at 15 W and its short limit at 40 W. A short window can exceed the long average. The faster endpoint gained about two and a half pictures per second and cost about four watts more. The separate 255 window averaged 7.92 W and only 18.51 visible pictures per second. Each picture cost 433.9 mJ. The stream recorded 5,719 missed sound frames. The sound failure makes that window unsuitable for a matched performance comparison.

## How to repeat the observation

Generation 58 uses preference 128 on this machine. A higher performance request remains available for bounded work. The implementation is commit `6b7d33e` and the measured record is `c6c8aa8`. Start with `kernel/hwp.c`, then follow the call from `kernel/spread.c` and the interface in `js/bench.js` under `book/kern/devloop`. The F12-HWP ticket holds the live runner and both data summaries.

From the project root run the following command to check the warm series.

```sh
python3 ttmp/2026/12/28/F12-ENERGY-SCHED--*/scripts/03-summary.py \
  notes/hw-runs/2026-12-28-hwp-warm.txt
```

Compare the second and third rows. The visible interval increases by less than a millisecond when returning to 128. Energy per picture falls substantially. The experiment leaves one decision open. When is the extra performance worth its cost? Answering that requires information about the work the application is doing.
