---
title: What happened between two display requests
aliases: [F12-PROFILE-TIMELINE, Glimmung profile timeline]
tags: [project, f12-os, performance, profiling, graphics, power]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What happened between two display requests

Two small windows kept changing on the Framework Laptop 12. At one point 34.27 milliseconds passed between requests to display a new picture. The operating system recorded fourteen observations of running code in that gap. It also recorded a package temperature of 57 °C. How many watts was the processor using?

The temperature sensor gave us a reading. The energy counter also gave us just one reading inside the gap. Calculating average power takes two. To see why, we will examine a shorter gap where we can calculate power for part of the interval. Both recordings come from generation 89 of Glimmung, our operating system for this laptop. You can repeat the analysis without the machine.

## Select the two intervals

The [timeline profiler](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/ttmp/2026/12/29/F12-PROFILE-TIMELINE--one-clock-for-frames-and-processor-profiles/index.md) is installed on the [development laptop](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-strip-run.txt). Recording is opt-in. For a fresh trace, use a build that matches the running kernel and run `python3 book/kern/devloop/host/cycles.py capture HOST trace.json --timeline` with the laptop’s address. The examples below use saved traces.

From the root of the [F12 checkout](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/README.md), run these commands with Python 3. The recordings contain the names of the functions and the measured counters. Open each resulting HTML file in a browser.

```sh
python3 book/kern/devloop/host/cycles.py flamegraph \
  notes/hw-runs/2026-12-29-timeline-strip.json -o strip.html
python3 book/kern/devloop/host/cycles.py flamegraph \
  notes/hw-runs/2026-12-29-timeline-pair.json -o grid.html
```

Choose **Longest flip gap**. In the upper chart a horizontal distance measures elapsed time. In the lower chart, a flamegraph, a horizontal width counts observations. Read a stack of rectangles from the program at the bottom to the function interrupted at the top. Drag across several updates to recompute the lower chart. Selecting a CPU restricts the sampled calls and the cache counters. The power meter still covers the processor package.

The [Strip recording](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-strip.json) used the GPU to read both producers' pictures directly. The [Grid recording](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-pair.json) used software drawing. I expected the first experiment to exercise the GPU path. The [toolbar log](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-desktop.txt) recorded Grid. The [second test](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/ttmp/2026/12/29/F12-PROFILE-TIMELINE--one-clock-for-frames-and-processor-profiles/scripts/05-strip.py) explicitly selected Strip with Shaders as the base and verified both input pictures were changing. These layouts draw different rectangles. Their power difference cannot establish what switching renderers alone would save.

## What is a flip?

The display engine reads pixels from memory. A flip asks it to read a different picture at a refresh boundary. The [display driver](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/kernel/display.c#L1166-L1195) reads the frame number before and after programming the address. If a refresh began during that operation it checks which address is active. Otherwise it normally targets the next refresh. The timeline records when software issued the request, the target number and the elapsed preparation time.

Strip issued **152 requests for 95 distinct targets** in about two seconds. At 60 Hz two seconds contain about 120 refresh boundaries. We counted 57 repeat requests in total (152 − 95). Some might have programmed an address that another request superseded. The trace alone cannot settle which picture reached the panel. The driver would have to observe the address actually taken at each refresh.

## Why a shorter selection answers more

The processor package includes the CPU cores, integrated graphics and other circuitry. Its energy counter advances in units of 1/16,384 joule on this machine. The kernel reads the exponent from register 606h. Each line below is one measurement. Times are relative to the first recording lane to start.

| Strip time in ms | Package counter | Inside 1053.17 to 1087.44 ms |
|---:|---:|---|
| 1053.05 | 316831402 | Before |
| 1071.73 | 316833562 | Yes |
| 1089.09 | 316836005 | After |

There is one observation inside. Temperature is a reading at an instant. Power is an energy difference divided by elapsed time. Either subtraction would include some work outside our selection. The viewer leaves watts unavailable. It can still show all fourteen stacks. Eight were in the kernel, two in Draw, two in Pattern and one each in Shaders and the browser.

Grid's longest gap starts at 529.06 ms and ends at 556.02 ms. Two readings lie inside. Subtract their original timestamps before rounding anything.

```text
elapsed ns = 49727645351915 − 49727624859752 = 20492163
energy J   = (279846756 − 279843008) / 16384
power W    = energy J / 0.020492163 = 11.16
```

The estimate covers 20.49 ms of the 26.96 ms selection. With several complete spans the viewer divides the sum of energy differences by the sum of their durations. Equal weighting of short and long spans would overrepresent short spans. [The interval calculation](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/host/timeline.js#L115-L157) also reports how much time the cache counters cover. They are read independently on each CPU. Their coverage in this gap sums to 50.29 CPU-ms because several CPUs can count at once.

The stack totals in Grid include 15 browser observations among 24. Nine sampled addresses are in a pixel-gathering routine. This identifies a place to investigate. The power measurement includes concurrent work by other programs and the graphics processor. Apportioning the 11.16 W according to stack counts would assign an energy cost we did not measure.

## Implementation details

A network request starts recording, then the machine runs on its own. The host waits two seconds before asking for a stop. Network latency can lengthen the measurement, so each processor records its actual start and end. [The host](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/host/cycles.py#L55-L128) checks the recording identities when reading frozen pages and verifies the running build. Both paths use the [same clock](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/kernel/timer.c#L18). One stores absolute nanoseconds. The graphics recorder stores offsets, so we add back its origin.

```mermaid
flowchart TD
    A[Cycle counter interrupt] --> B[Time, callers and cache counters]
    A --> C[Occasional package readings on CPU 0]
    D[Graphics submission and display request] --> E[Time offset and IDs]
    E --> F[Host adds event origin]
    F --> G[One saved recording]
    B --> G
    C --> G
    G --> H[Select an interval in the browser]
```

The [first probe](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-probe.txt) filled the ordinary CPU0 event buffer with 4,096 events and dropped another 6,172. Recording only graphics events for this measurement kept the same memory limit. No graphics records were lost in the workload runs. Stacks have their own 4,096-entry limit per logical CPU. A full lane or an early stop makes the aggregate unrepresentative. The viewer refuses such a profile.

Fixed counter 1 interrupts after four million active cycles. While the CPU is halted the counter stops advancing. A quiet CPU may never reach the next sample during the recording. The hardware watchdog keeps fixed counter 2. Two programmable counters record references to the last-level cache and requests that miss it. [The register setup](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/kernel/profile.c#L197-L265) selects event 2Eh with masks 4Fh and 41h in both privilege levels, with thread aggregation disabled. The kernel checks availability on every participating CPU. It declines the run if a prior count cannot be restored exactly with the supported register write. On a [forced topology change](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-desktop.txt), all eight processors reported that they restored the borrowed state.

The counters include speculative activity. Their exact populations can differ between the two core designs. A cache miss need not represent a particular quantity of external memory traffic. Compare intervals on the same CPU before investigating a change in the program.

[The interrupt handler](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/book/kern/devloop/kernel/profile.c#L159-L193) takes cache readings alongside the stack samples. CPU0 also reads the package at the first sample after a nominal panel period since the previous reading. We also read at start and stop. This avoids an additional timer waking an idle processor. The cost is uneven coverage, as in Strip. The reads occur in sequence. Their timestamp labels the group and cannot resolve differences inside the handler.

## How much did observation change the run?

We compared the existing stack recorder with the new counters enabled and disabled. Both conditions recorded graphic events. [The script](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/ttmp/2026/12/29/F12-PROFILE-TIMELINE--one-clock-for-frames-and-processor-profiles/scripts/01-record.py) ran the same Grid workload in opposite orders. Each row covers approximately two seconds.

| Order | Recorder | Samples | Handler µs per sample | Median request gap, ms | 95th percentile, ms |
|---|---|---:|---:|---:|---:|
| 1 | Stacks | 1691 | 1.89 | 24.429 | 25.644 |
| 2 | Timeline | 1699 | 2.23 | 24.339 | 25.097 |
| 3 | Timeline | 1687 | 2.19 | 24.355 | 25.027 |
| 4 | Stacks | 1702 | 1.86 | 24.571 | 25.391 |

The measured handler body took about a third of a microsecond more per sample. Subtracting the matching stacks-only median from each timeline median gives −0.090 ms and −0.216 ms. Neither reached the project's practical one millisecond threshold. The timed handler body excludes interrupt entry and return. This comparison cannot rule out rarer stalls or tell us what recording stacks costs compared with running entirely uninstrumented.

## Where I would look next

Each power value below averages the entire recording. Thus Grid averaged 11.31 W even though we found 11.16 W over the 20.49 ms inside its longest gap. Only Grid and Strip used the eight-CPU scheduling experiment. The other runs had one online sampling lane. The rows describe individual runs with different work and scheduling.

[Replaying the saved rows](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/ttmp/2026/12/29/F12-PROFILE-TIMELINE--one-clock-for-frames-and-processor-profiles/scripts/04-summary.py) gave these [measurements](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/ttmp/2026/12/29/F12-PROFILE-TIMELINE--one-clock-for-frames-and-processor-profiles/sources/measures.txt). C2+ is the fraction of the interval that package residency counters recorded in C2 or deeper idle states. It is a package measure. Individual cores can rest while the package remains awake.

| Workload | CPU samples | Flip requests | Package W | C2+ |
|---|---:|---:|---:|---:|
| Text console | 134 | 6 | 4.83 | 77.63% |
| Classic desktop | 176 | 125 | 5.11 | 60.91% |
| Paper Clock sweeping | 228 | 122 | 6.10 | 0% |
| Noise Room | 752 | 118 | 7.99 | 0% |
| VP9 playback | 208 | 65 | 5.09 | 67.61% |
| H.264 decode offscreen | 264 | 2 | 5.66 | 20.11% |
| Letters round trip | 385 | 54 | 6.39 | 16.46% |
| Grid | 1699 | 95 | 11.31 | 0% |
| Strip | 905 | 152 | 8.14 | 0% |

[The browser playback check](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-playback3.txt) used the built-in silent 640 × 360 VP9 film. Its playback time advanced from 1.02 to 4.09 seconds around the measurement. Those two observations include the time needed to read out the profile. The [profile itself](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-playback.json) spans 2.014 seconds. [Letters and the H.264 decoder](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/hw-runs/2026-12-29-timeline-scenes2.txt) completed 26 pictures in each direction and 60 decoded and released test pictures respectively. The latter had no playback window. These are short observations of different workloads. They establish neither steady-state power nor causal differences.

I would start with the clock. Classic and the sweeping clock issued similar numbers of requests. Yet the package reached C2 or deeper for about three fifths of the Classic run and never did in the clock run. The next experiment should keep the same Paper layout and switch only between sweep and tick. Record GPU completion times and the time left before the next scheduled wake. That would help distinguish frequent wakeups from a device still doing work. For Strip I would also record the live display address at each refresh before deciding whether to coalesce requests.

For the sampling background, see [[ARTICLE - How to read a CPU profile - Six readings and a Glimmung experiment]] and [[PROJECT REPORT - F12-OS - Which callers were running when the counter overflowed]]. The [reader exercise](https://github.com/wesen/2026-12-24--f12-os/blob/ddf2b8c82d0ecf6da2d1cf391c68e5df5da1517d/notes/diary/2026-12-29-287-two-readings.md) follows both selections.
