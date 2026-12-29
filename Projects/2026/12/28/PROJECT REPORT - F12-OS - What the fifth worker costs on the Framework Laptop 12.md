---
title: "F12-OS - What the fifth worker costs on the Framework Laptop 12"
aliases: [F12-HWP-STUDY]
tags: [project, glimmung, energy, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What the fifth worker costs on the Framework Laptop 12

A fifth busy worker raised the median power of the processor package from 13.544 to 19.050 watts in one experiment. In another it raised it from 6.775 to 7.193 watts. Both experiments added the same worker on the same physical core. All workers executed the same loop. We changed the energy preference from 0 in the first comparison to 255 in the second. The performance ceiling remained at the hardware maximum.

There are two separate questions. How much more power does the package draw while the extra worker is running? How much energy does each completed unit of work cost? On the Framework Laptop 12 even the direction of the second effect depended on the request. This article follows the measurements that led to that conclusion and shows how to inspect them.

The [interactive Power Lab study](file:///home/manuel/code/wesen/2026-12-24--f12-os/ttmp/2026/12/28/F12-HWP-STUDY--characterize-hwp-response-under-controlled-loads/sources/power-lab.html) includes the 544 measured cells, their releases and four short sampled trajectories. It opens offline from the local F12-OS checkout. In the table, select **integer 250ms**, then **CPU 4,5,6,7** and **EPP 128**. Sort by watts. The first result should be run 260. Keep it available for the worked example.

## Establish what the operator controls

Glimmung is our operating system for this laptop. It schedules software threads on eight logical processors. The two large physical cores each provide two hardware threads. The four small cores each provide one. Two software threads can therefore occupy two logical processors without acquiring two complete physical cores.

| Logical CPUs | Hardware identifiers on this boot | Physical placement |
|---|---|---|
| 0, 1 | 0, 1 | First large core. CPU0 also runs the central kernel loop. |
| 2, 3 | 8, 9 | Second large core |
| 4, 5, 6, 7 | 16, 18, 20, 22 | Four small cores |

The operating system requests a range of performance levels. With hardware-managed performance states, abbreviated HWP, the processor chooses the operating point within the available constraints. The energy performance preference, EPP, expresses a preference between performance and energy savings. Its byte value is neither a percentage nor a clock frequency.

We tested three preferences with each processor's full available range. We also tested the performance preference with the maximum constrained to 16, the reported guaranteed level of the large cores on this machine. The large and small cores report different hardware ranges. A ceiling of 16 occupies a different position in each range, and the hardware chooses the actual speed. `book/kern/devloop/kernel/hwp.c` constructs the request and records what each logical processor read back. We checked those bytes for all targeted processors.

## Define a unit of work

The integer job performs dependent updates on a 32-bit value. The packed job adds four 32-bit elements per iteration. The memory job follows a chain of dependent indices within 64 KiB at a stride of 64 bytes. A memory iteration completes one dependent read. This working set does not characterize maximum DRAM bandwidth.

For a steady trial each worker calculates for 250 ms of elapsed time. The fixture introduces a short sleep after half a second of continuous work, so this duration avoids that deliberate pause. A preempted worker can still finish fewer iterations. The experiment measures the service delivered in a time budget.

```
12 placements × 4 HWP requests × 3 bodies          = 144 steady cells
 3 placements × 4 HWP requests × 3 duty fractions =  36 periodic cells
3 independently shuffled blocks × 180 cells       = 540 observations
4 longer sampled probes                            = 544 observations
```

The launcher in `scripts/01-study.py` used seeds 42, 43 and 44 to change the trial order in successive blocks. The arithmetic seed stayed fixed at 42. Varying the order helps distribute effects of previous trials and background activity. Three blocks let us see whether a difference reverses direction and keep one extreme value from determining the median. They cannot support a precise estimate of infrequent deadline failures.

## Verify the record before computing the rate

The first five-worker periodic cell appeared to place a thread on an unknown processor. It produced 60 records. The kernel had split one record while filling a 4,096-byte output page. The beginning contained the lane number. The remaining fields began on another line with another program prefix. That is why the decoder could not find the processor identifiers.

The corrected writer in `book/kern/devloop/user/lab.h` waits for all workers to finish, then emits complete batches of 16 records. The existing conservative allowance of 256 bytes per record keeps a batch within the page. Yielding between batches lets the kernel drain it. We retained the failed generation 66 evidence and started the study again on generation 67.

For every accepted release, the analysis checked the observed start and finish processors against the requested targets. It independently calculated the expected checksum from the completed count. For integer work it composed the affine recurrence by repeated squaring. For the packed loop it added the known increments times the iteration count. For the memory loop it reduced the final index modulo the array length. Endpoint observations cannot exclude every intermediate migration. The earlier [[F12-HWP-LAB]] scheduler trace tested that separate question.

## Calculate one point

Run 260 completed 567,406,000 integer updates. Its rate was 2,131.39 million updates per second at 8.581 W. Its four workers each had a 250 ms budget. The measured package interval was approximately 266.21 ms because it included startup, joining, output and polling. The package consumed approximately 2.284 J.

```
elapsed seconds = counter interval in microseconds / 1,000,000
package watts   = package joules / elapsed seconds
rate            = total completed iterations / elapsed seconds
unit cost       = package joules / completed millions of iterations
```

For run 260 divide 2.284302 joules by 567.406 million updates. The result is approximately 0.004026 J per million updates, or 4.026 mJ. The browser, kernel and other services contribute to the same energy counter. This is a package cost for running the experiment in the live system. It cannot be assigned entirely to the four worker cores.

## Compare four workers with five

Hold the four small workers fixed. Add logical processor 2, one hardware thread of the second large core. The table gives the median of each quantity separately. Compute the cost within each run before taking its median. Dividing two separately reported medians can give a different value.

| EPP | CPUs | Package W | Million updates/s | mJ per million |
|---:|---|---:|---:|---:|
| 0 | 4–7 | 13.544 | 3011.888 | 4.489 |
| 0 | 2, 4–7 | 19.050 | 4031.107 | 4.718 |
| 128 | 4–7 | 9.196 | 2354.930 | 4.026 |
| 128 | 2, 4–7 | 12.497 | 3245.740 | 3.869 |
| 255 | 4–7 | 6.775 | 1481.165 | 4.539 |
| 255 | 2, 4–7 | 7.193 | 1736.543 | 4.090 |

At EPP 0 the added worker increased median throughput by about 34 percent while median power rose by about 41 percent. Its incremental cost per million was positive in all three paired blocks. At EPP 128 throughput increased by about 38 percent and power by about 36 percent. The unit cost fell in each block, although one reduction was only 0.018 mJ per million. At EPP 255 the power differences within blocks were 0.632, 0.418 and 0.027 W. The smallest of those is below our project's 0.1 W engineering threshold.

A ceiling offers a separate experiment. At EPP 0 on five workers, imposing maximum 16 lowered median power from 19.050 to 7.038 W. Throughput also fell from 4031.107 to 1786.146 million updates per second. A policy that minimizes watts alone can select a configuration unable to complete the desired work in time.

## Look for a counterexample

One might expect the two workers on distinct large cores to finish more updates than two workers sharing the first large core. At preference 128 the throughput differences for distinct cores minus siblings were +145.403, −197.766 and −57.787 million updates per second across the blocks. The direction changed. These observations do not support a general rule for placing pairs. A follow-up would measure dispatch time and sibling activity in the same trials.

At full occupancy the preference comparison was more consistent. Moving from EPP 0 to 128 decreased package power and energy per unit in every paired block for all three bodies. The integer loop fell from 21.215 to 15.028 W while throughput fell from 6523.557 to 5530.762 million updates per second. The distinction matters when selecting a request for an application with a minimum throughput requirement.

## Include the cost of a late start

The periodic jobs released work every 20 ms. Each burst ran for 5, 10 or 15 ms. A delay is the difference between scheduled and actual start. A completion overrun occurs when the job ends after its next nominal release time. A job can start less than one period late and still overrun.

| Placement | Releases | Completion overruns | Worst observed start delay |
|---|---:|---:|---:|
| CPU0 | 432 | 24 | 48.865 ms |
| CPU4 | 432 | 0 | 8.979 ms |
| CPU2 and CPUs 4–7 | 2160 | 5 | 13.843 ms |

The five-worker group produced all five overruns at the middle duty fraction. A simple monotonic relationship between utilization and overrun count did not appear. A timed job that starts on schedule but delivers few iterations can also finish within its deadline. Before recommending CPU4 for audio work, we must give it the actual amount of synthesis required per audio buffer.

## Interpret a short thermal trajectory

The four separate all-thread trials lasted two seconds apiece. The nominal sampling interval was 50 ms. Median observed gaps ranged from 50.99 to 52.55 ms. In order, the four probes yielded 41, 41, 40 and 39 intervals. The first probe (EPP 0, no additional ceiling) reached a hottest sampled core reading of 84 °C and a peak interval-average package power of 25.51 W. The low status bits of CPU0's limit register included `0x1000` at the ends of 40 of the first probe’s 41 intervals. That observation alone cannot establish a package power limit. The four probes ran in a fixed order, the workload paused periodically and the cooling system had a history. No steady-state thermal limit follows from this sequence.

Use the trajectory selector above the scatter plot. The green and orange lines have separate scales. Read the numeric values with the slider rather than comparing line heights. The main matrix uses only endpoint snapshots because [[F12-HWP-LAB]] found measurable costs from frequent sampling.

## Reproduce the decision

Ticket F12-HWP-STUDY records the launcher and logging fix in `83d79fd` and the measurements and analysis in `08a6f58`. Run `scripts/02-map.py` against `notes/hw-runs/2026-12-28-hwp-study-raw.txt`. The resulting `cells.csv` uses zero-based indices, so run 260 is index 259. The `medians.csv` file also gives minima and maxima. Use `04-contrasts.py` to inspect the signs of differences within blocks and `05-frontier.py` to list configurations for which no tested alternative delivers at least as much throughput at no greater power with one strict improvement.

That last list ignores delay. For an exercise, select the lowest-power point meeting a desired rate, then inspect its worst observed start delay. Repeat with the actual application's deadline. The experiment leaves the default preference at 128. Our next useful measurement is whether the application can meet its deadline with less energy on a particular placement.
