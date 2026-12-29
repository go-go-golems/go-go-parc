---
title: "F12-OS - Measuring the same work twice with a JavaScript experiment language"
aliases: [F12-EXPERIMENT-DSL]
tags: [project, glimmung, compiler, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Measuring the same work twice with a JavaScript experiment language

One hundred million dependent integer updates took 145.403 milliseconds on the Framework Laptop 12. The next time we ran them at the same processor preference they took 118.721 milliseconds. The operating system charged the program 106 milliseconds of processor time on both occasions. Did the second calculation use less of the processor?

At the resolution of that accounting counter, the answer is no. The 26.682 ms difference in elapsed time was real. To explain the difference we need to know exactly where each clock started and stopped. This article shows how to arrange that measurement, check which work actually ran and repeat it on Glimmung, the operating system we are building for the laptop.

## Start with a job we can check

The question came from a synthesizer called Noise. Its graphics callback sometimes took longer when sound stopped. In one quiet interval the active speed of logical processor 0 fell from about 3.6 to 1.7 GHz as the callback time increased from 3.63 to 14.37 ms. The earlier report [[PROJECT REPORT - F12-OS - Why a quiet animation sometimes takes longer to draw]] explains those measurements. An animation can change the amount of geometry it constructs between pictures. For a controlled experiment we wanted a calculation that does the same work on every invocation.

Choose a starting word of 42. Multiply it by 1664525, add 1013904223 and retain the low 32 bits. Repeat using the result as the next input. The first update gives 1083814273. A later multiplication will exceed what fits in 32 bits. Discarding the high bits defines the arithmetic for every round. Each multiplication depends on the previous result.

On generation 63, the installed Glimmung build, this one-million-round smoke test can be entered in the trusted JavaScript console. Leave automatic power control and other temporary performance requests off during the experiment.

~~~js
const lab = bench.lab()
const chain = lab.workload("integer").iterations(1000000)
const plan = lab.experiment("equal work").seed(42)
  .sweep("epp", [128, 0])
  .build(({epp}) => lab.scenario("one").parallel(chain).hwp(epp))
  .plan()
const rows = await lab.run(plan)
rows.map(r => r.samples[0].checksum)
~~~

Glimmung exposes its experimental controls through a console object called `bench`. Its `lab()` method loads the experiment library and returns the builders and runner. A workload describes the calculation. A scenario groups workers and chooses a scheduling policy. In this example both executions use logical processor 0. Intel Hardware-managed Performance States allow software to give the processor an energy performance preference, abbreviated EPP. A value of zero favors speed. The default on this build is 128, the rounded midpoint of the byte range. Neither setting fixes a frequency.

The sweep supplies each preference to the build function. Each call returns a description of one scenario. The plan is the resulting list of fully specified trials, called cells. The runner starts a new program for each cell. It returns the observed counters and the completed job records. The printed checksums should agree. Matching checksums alone cannot prove that the loop ran the intended number of times. The runner also records completed rounds and the validation script calculates the expected result independently.

## Freeze the input before measuring it

Glimmung already had a JavaScript grammar for device descriptions. Its kind function lets a library define chained methods. Choosing its immutable mode allows a researcher to derive a periodic workload from an existing single job without changing that job. The same mechanism supplies documentation functions, reusable fragments and diagnostics for spelling mistakes.

The planning step evaluates the functions in the experiment and records their results as data. Each additional sweep crosses the existing parameter combinations with its own values. Two preferences, two placement choices and two repetitions would give eight cells. Randomization uses the existing seeded generator from js/chances.js. The plan retains the realized order. A saved JSON file can therefore be replayed even if the original JavaScript captured variables that no longer exist.

~~~text
JavaScript description → ordered cells → native program arguments
                               ↓                     ↓
                          saved plan          worker records
                                                     ↓
                     offline inspector ← counter snapshots and results
~~~

We keep the descriptive language outside the innermost loop. A loop interpreted by QuickJS would include the interpreter's own work in every iteration. A separate handwritten executable for each research question would make result collection and timing conventions depend on which test happened to run.

## Implementation details

The host generator in book/kern/devloop/host/lab-kernels.mjs creates freestanding C functions. The Compiler Toolkit front end lowers these functions into a representation of their values and control flow. Its x86-64 backend allocates registers and emits assembly. We used CTK revision fe3225f. The integer loop includes these two instructions in user/lab.S.

~~~asm
imul eax, edi, 1664525
lea edi, [rax + 1013904223]
~~~

The first produces the low word of the product. The second adds the constant and writes the result into the input register for the next iteration. The brackets are part of the syntax for calculating an address. This instruction does not fetch data from that address. Our first check for unexpected memory references rejected the function because it saw brackets. We corrected the check to allow this arithmetic.

The generator also produces functions with one, two, four and eight independent floating-point chains. Each chain repeats a multiply and an addition. The chains are combined at the end of each batch. A round of the four-chain body therefore has four updates. Treating its round count as directly interchangeable with integer iterations would give meaningless throughput comparisons. For the memory workload the native harness constructs an array of indices and follows each index to obtain the next. The memory addresses belong to that worker's private array.

The normal build assembles the checked-in CTK code and links it with the existing threads program. New experiments select those compiled bodies at runtime. Adding an arithmetic body requires regenerating the assembly and building the system. We verified the assembled functions against independent calculations for zero, one, 999, 1000 and 1001 iterations. The last three cases straddle the runner's batch size.

## Account for three different intervals

For the longer experiment, each integer worker performed 100 million iterations. Its final word was 0x589d2d2a in all four trials. To repeat this longer comparison, change the example to `iterations(100000000)` and add `.repeat(2).randomize()` after the sweep, retaining seed 42. The first two rows form one pair and the last two form another.

**Worker elapsed time** starts when the worker begins its release and ends after the last batch. Waiting to resume after an interruption contributes to this number.

**Program CPU time** comes from the kernel's program listing at exit. In kernel/proc.c, ticks_of sums the charged execution of the program's threads, including workers that have already left. The listing reports whole milliseconds. This includes work outside the calculation. Subtracting this column from worker elapsed time would give an imprecise estimate of waiting. In another test two concurrent workers each ran for about 100 ms. The program accumulated 200 ms of CPU time within 104.560 ms of wall time.

**The outer interval** begins before launch and ends when the caller observes program completion. It includes initialization, log output and the wait between checks. The JavaScript runner polls at 20 ms intervals, following the existing scheduler test. Energy readings bracket this interval. Subtract the package energy counter values modulo 2 raised to the 32nd power, then divide by the hardware's energy units per joule. For the first row, 1.3035 joules divided by 0.147008 seconds gives approximately 8.87 watts. That power includes other activity on the package.

| EPP | Worker elapsed ms | Program CPU ms | Outer ms | Package W | Package J |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 128 | 145.403 | 106 | 147.008 | 8.867 | 1.3035 |
| 0 | 97.823 | 90 | 104.467 | 11.118 | 1.1615 |
| 128 | 118.721 | 106 | 126.474 | 8.426 | 1.0657 |
| 0 | 96.699 | 89 | 104.145 | 11.043 | 1.1501 |

The preference favoring speed used more watts in both pairs. It consumed less energy in the first pair and more in the second. We have a working comparison and a reason to investigate the variation. Four observations cannot establish a preferred operating point. The similar program times at 128 show why a future trace should record the periods when the workload is runnable but another thread is executing.

## Verify which processor actually ran the thread

A scenario can allow workers on the large performance cores or on the smaller efficiency cores. The scheduler decides where to dispatch a thread. The distinction became important when our first build reported CPU 0 at every endpoint of a two-worker test. Both CPU 2 and CPU 3 were active for about 97 percent of the observation.

The original helper read a timestamp instruction's auxiliary register. We expected the register to hold the current logical processor number. In Glimmung the function inplace_here initializes that register on the worker only when a particular waiting feature is enabled. It was off. A zero tag was consistent with missing initialization.

CPUID is an instruction for querying the processor. The existing threads program uses it to read the x2APIC identifier, the hardware number used to address a logical processor for interrupts. The corrected runner maps that number through the processor table in the counter snapshot. On this F12, identifiers 8 and 9 correspond to logical processors 2 and 3. The final two-worker run recorded one worker starting and finishing on CPU 2. The other had distinct endpoints. Matching endpoints could still conceal movement away and back.

## Distinguish a late start from a long calculation

The inspector gives each worker a numbered row called a lane. Lanes and releases are numbered from zero. A release is a scheduled opportunity to begin work. When all workers are ready the coordinator publishes one origin. A worker adds its initial delay, the release index times the period and any seeded jitter. Using this common origin prevents an overrun from permanently shifting later deadlines.

~~~js
const arithmetic = lab.workload("float64").chains(4)
  .every("20 ms").utilization(0.25).releases(12)
const reads = lab.workload("memory").bytes(65536).stride(64)
  .iterations(50000).every("20 ms").releases(12)
  .after("5 ms").jitter("1 ms")
~~~

The first worker requests five milliseconds of elapsed work per period. The second follows 50,000 indices, starting five milliseconds into the period plus a deterministic offset below one millisecond. A delay to the first worker can cause the work to overlap. The requested fraction describes offered work. It does not guarantee measured CPU occupancy.

In the small-worker run the second arithmetic release was due at 20 ms. It started at 22.512623 ms on CPU 4 and ended at 27.513319 ms. The worker checks time after each batch of 1000 rounds. Across the two mixed trials the largest measured excess beyond five milliseconds was 4.312 microseconds. A late start can be much more consequential than the time needed to finish a batch.

## Inspect the evidence

The F12-OS ticket F12-EXPERIMENT-DSL under ttmp/2026/12/28 contains sources/workloads.html. Open it as a local file. It holds four fixed-work trials, the two mixed trials on large and small workers, and the two-worker timed trial. Each includes its plan and raw counter snapshots. Select a row to export that plan or expand its console example. The separate boundary test ran eight workers with sixteen releases apiece. All 128 records had the expected integer results.

The native generator and harness are in commit 75dc075. Commit 8877bb2 adds the builders and corrects processor identity. Commit ef8c858 adds exit accounting and the offline inspector. The authoritative generation 63 log is notes/hw-runs/2026-12-28-experiment-dsl-measured.txt. Scripts 05 through 10 in the ticket cover generation, execution, checking and inspection.

To check your reading, select the small-worker run and find lane 0, release 1. Subtract its actual start from its finish, then subtract the requested five milliseconds. The excess is 696 nanoseconds. Compare that with the 2.512623 ms start delay. The table tells us which part of the schedule needs investigation. Identifying what delayed the worker still requires scheduler evidence.
