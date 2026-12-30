---
title: How one tick a second kept the GPU awake
aliases: [F12-IDLE, Glimmung idle measurements]
tags: [project, f12-os, performance, graphics, power]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How one tick a second kept the GPU awake

Paper Clock delivered ten pictures in ten seconds. The GPU spent zero seconds in its low-power state. This looked surprising because the clock was still for almost the whole interval. The explanation lay in a timer which began again whenever the drawing service got another request.

Open **Classic → Power → Idle** on the Framework Laptop 12. Read across the same ten seconds. CPU 0 active describes time on one logical processor. GPU RC6 gives the fraction of time the graphics hardware spent in its low-power state. Package C2 and deeper states describe the whole processor package. Expand **Woken** for the sources that ended waits on CPU 0. These measurements overlap. The processor can run code while the GPU rests.

## Why we repeated the earlier test

We had tried letting the two workers rendering Noise Room choose deeper waits instead of always using the shallow C1 state. In [the earlier run](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-28-energy-sched-warm.txt) the package drew 15.87, 14.90 and 14.96 W. The first interval hit a sustained power limit. The last two differed by 0.06 W. A counter can resolve a difference that small even if the next run reverses it.

We kept the 15 W sustained and 40 W short limits and the same two workers. After a single warm-up we ran eight six-second intervals. Read each line as adaptive minus C1. Divide the energy of an interval by its own number of visible acknowledgements before subtracting. A negative number means adaptive used less.

| First policy in pair | Package W | mJ per acknowledged picture |
|---|---:|---:|
| C1 | −0.365 | −7.759 |
| Adaptive | +0.039 | −2.548 |
| Adaptive | +0.193 | +2.560 |
| C1 | +0.684 | +23.119 |

The median difference was +0.116 W and +0.006 mJ per picture. The two medians answer different questions because the delivery rate changed. The last pair delivered 2.481 fewer pictures per second with adaptive waits. Four adjacent pairs on one machine cannot resolve a small underlying effect. They rule out using the original observation as a reliable tuning target. No measured interval added an audio miss or a failed drawing. The warm-up had audio misses and was excluded by position. See [the worker log](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-worker.txt) and [pair calculation](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/ttmp/2026/12/29/F12-IDLE--where-the-laptop-spends-the-time-between-pictures/scripts/02-pairs.py).

## Where the energy went between ticks

The display ran at 60 Hz on AC power with the lamp at 16.9%. We took two counter snapshots around each ten-second interval after two seconds of settling. This spans ten tick periods. We checked display settings, drawing failures, saver activity and event loss. Here are individual measurements from [the clock run](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-clock.jsonl).

| Paper | Clock acknowledgements | Package W | Graphics W | GPU RC6 | Package C2 | CPU 0 wakes/s |
|---|---:|---:|---:|---:|---:|---:|
| Clock hidden | 0 | 4.865 | 0.000 | 100% | 83.31% | 152 |
| Tick | 10 | 5.697 | 0.624 | 0% | 0% | 158 |
| Sweep | 599 | 6.319 | 0.714 | 0% | 0% | 814 |
| Sweep | 600 | 6.351 | 0.718 | 0% | 0% | 816 |
| Tick | 10 | 5.743 | 0.630 | 0% | 0% | 159 |

Graphics watts are included in package watts. The graphics energy counter reports zero in the first interval to the displayed precision. Nothing here measures leakage separately. The package never reached C3 or deeper in these windows. This experiment cannot identify the remaining blockers.

[The drawing service](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/book/kern/devloop/js/services/draw/service.js) amortizes opening the engine by keeping it for 100 times the opening time, bounded between 100 and 2,000 ms. A 12.1 ms opening bought a 1,210 ms hold. A new tick arrived after 1,000 ms. It refreshed the timer before the engine could close.

We temporarily imposed each existing endpoint of the policy in the order long, short, short, long and restored the service. Each interval delivered ten ticks.

| Hold | Package W | Platform W | RC6 | C2 | Opens |
|---|---:|---:|---:|---:|---:|
| 2 s | 5.672 | 13.88 | 0% | 0% | 0 |
| 100 ms | 4.961 | 13.57 | 87.64% | 72.50% | 10 |
| 100 ms | 4.979 | 13.57 | 87.74% | 72.52% | 10 |
| 2 s | 5.672 | 13.87 | 0% | 0% | 0 |

The package estimate fell by 0.702 W on average. The platform estimate fell by about 0.31 W. Their disagreement matters when predicting battery life. Reopening the engine cost about 10 ms per tick according to [service timing](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-hold.txt). We declined to put that much work on the request path given a 1 ms tolerance. Physical key-to-light delay remains unmeasured. The [paired run](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-clock-hold.jsonl) suggests an untested next step. Can we keep prepared resources while letting the GPU rest?

## What if we simply wake less often?

During sweep the kernel often woke to see whether a render had finished. We [spaced later checks farther apart](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/ttmp/2026/12/29/F12-IDLE--where-the-laptop-spends-the-time-between-pictures/sources/poll-trial.diff), retaining the initial 200 µs check. The [two trial windows](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-poll.jsonl) recorded 272 and 269 graphics wakes per second, down from 663. Package power was 6.465 and 6.368 W. The largest gap between display requests was 32 ms compared with 27.5 ms before. Both trial readings exceeded both baseline readings. The two builds ran on separate boots. A single worst gap says little about latency, and we saw no power saving worth pursuing. We restored the original schedule.

## The other eight watts

A [live inventory](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-budget.txt) read 13.74 W platform minus 5.13 W package, or 8.61 W. The first estimate comes from the charger’s platform energy counter (PSys, register 64Dh), the second from the processor (611h). The remainder includes measurement disagreement. In [section 19.5](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/book/src/ch19.html) a previous battery test found 14.23 W from PSys against 12.95 W at the battery. Applying that difference as a fixed calibration would require evidence we lack.

We changed the lamp alone in Classic. At 16.9% duty the platform readings were 13.77 and 13.80 W. Between them, at the panel minimum of 2.35%, they were 13.34 and 13.33 W. Package readings stayed between 5.136 and 5.153 W. The [lamp test](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-lamp.jsonl) attributes about 0.45 W to the extra brightness. Even at minimum the panel was lit and the residual averaged 8.20 W.

Two USB-C ports each reported 5 V and 3 A. Multiplying and adding would give 15 W per port and 30 W total, more than the entire platform reading. The [controller driver](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/book/kern/devloop/js/drivers/controller.js) reads the port agreement. In Framework EC revision 9a482641, board_host_command.c lines 491–503 return stored values populated by cypress_pd_common.c lines 1503–1544 from Type-C or negotiated current. These tell us how much power a device may take.

For a direct reading, put an inline USB meter between the laptop and one peripheral. To learn what removing the peripheral saves across the system, unplug it alone and reconnect it after the Power service has compared stable intervals. Its [budget calculation](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/book/kern/devloop/js/services/power/service.js) tracks platform minus package around changes. Also check whole-platform power, since removing a device can reduce CPU work. Keep the boot card and charger connected. Memory, panel electronics, radio, storage, peripherals, conversion losses and counter error remain possible contributors.

### What happened when Manuel unplugged Ethernet

The laptop continued recording locally while the network cable and hub were away. The service compares five two-second samples on each side after skipping three settling samples. [Removal](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-hub.txt) saved 1.44 W outside the package. [After reconnection](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-hub-back.txt) the two-direction average was 1.68 W outside and 0.18 W inside. The second outside change was therefore about 1.92 W. The displayed ±0.24 W covers half the range of the two observations. It gives no statistical confidence level. A single disconnect and reconnect estimates a system cost of 1.86 W including network processing. Link activity and power states can change across reconnection.

Use the [later snapshot](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-settled.txt) to reconcile the tile. Start with 14.20 W, subtract 5.11 W package, 1.68 W outside for the hub and 0.51 W for the lamp. That leaves 6.90 W unexplained. The 0.18 W is already inside the package figure. The lamp row scales the measured slope to 16.9% assuming linearity down to zero. The earlier 8.61 W was a different window before these estimates were available.

## Reproducing the measurements

Use the [ticket scripts](https://github.com/wesen/2026-12-24--f12-os/tree/748a924ad95b70ed72241944608a0438082a219c/ttmp/2026/12/29/F12-IDLE--where-the-laptop-spends-the-time-between-pictures/scripts) from the repository root. The workers script drives the existing Room experiment. Run 02-pairs.py on the worker log. Run 04-rest.py on any of the clock, hold, lamp or polling JSONL files. The latter uses energy change divided by elapsed time, accounting for 32-bit wrap. It counts event 14 at the request to change the display. That event gives no physical scanout timestamp.

The [Power implementation](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/book/kern/devloop/js/services/power/service.js) reads register 138108h on the existing two-second timer. Divide the unsigned difference times 1.28 microseconds by elapsed microseconds. The raw endpoints are sequential, so the replay occasionally shows 100.03% RC6. The tile omits out-of-range readings after rounding. Script 05-counter.mjs checks wrap and missing observations.

Generation 3 [passed card readback](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-installed.txt) with CRC 091d6d2e. The CRC verifies the installed bytes. The [live tile check](https://github.com/wesen/2026-12-24--f12-os/blob/748a924ad95b70ed72241944608a0438082a219c/notes/hw-runs/2026-12-29-idle-tile.txt) found GPU RC6 and CPU 0 activity next to nine wake sources. C1, engine retention and polling defaults remain as before. The transferable lesson is to measure completed work, power and time together. A smaller interruption count alone could have led us to ship a change with no demonstrated energy benefit.
