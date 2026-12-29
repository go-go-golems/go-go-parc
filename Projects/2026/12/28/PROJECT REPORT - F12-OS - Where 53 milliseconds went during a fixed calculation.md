---
title: "F12-OS - Where 53 milliseconds went during a fixed calculation"
aliases: [F12-HWP-LAB]
tags: [project, glimmung, energy, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where 53 milliseconds went during a fixed calculation

The Framework Laptop 12 completed a job in 115.640 milliseconds, then took 168.682 milliseconds for the same job. The operating system charged both invocations 106 milliseconds of processor time. If we divided the number of operations by elapsed seconds and called the result processor speed, we would attribute a substantial performance change to the hardware. We can test that interpretation by measuring exactly when the operating system allowed the calculation to run.

Glimmung is the operating system we are developing for this laptop. It hosts a browser, a collection of services and a JavaScript console that can launch native programs. Our earlier [[F12-EXPERIMENT-DSL]] experiment reported a 26.682 ms spread and lacked a record of intervening activity. We cannot reconstruct those missing events. Generation 64 of Glimmung adds the observations needed to investigate a new instance.

## Three definitions of time

The calculation updates one 32-bit integer 100 million times, starting with 42. The next integer is the previous value times 1664525 plus 1013904223, keeping the low 32 bits. Each iteration depends on the preceding result. The output checksum gives us a practical check that the same input led to the same final state. The hardware-managed performance (HWP) request held its energy preference at 128, a unitless byte from 0 (favor performance) to 255 (favor energy savings).

The native worker reads a monotonic clock before and after the loop. This **elapsed interval** includes any interruption. The operating system also keeps a **process charge** in whole milliseconds. That total includes the coordinating thread, which starts the worker, releases it and waits for completion. Finally, a **dispatch interval** starts when the scheduler gives a processor to a thread and ends when the recorded owner changes. One job can occupy many such intervals.

```
launch       release                                    exit
               |<--------- elapsed time --------->|
CPU0           worker   browser   worker   loop   worker
               |----|             |----|          |---|
               add the three worker portions for dispatch time
```

The diagram is schematic. In practice hundreds of events may occur during the job. Interrupt entry alone does not establish a new dispatch owner. Handler time can remain inside an interval charged to the interrupted thread. Our measurements therefore describe scheduler ownership, with no claim to count only user instructions.

## Identify the thread before counting

The runner in `book/kern/devloop/js/lab.js` prepares a native invocation. A lane is the index of a worker in that invocation. It remains meaningful across repetitions. A thread identifier is allocated by the kernel and lasts for one thread. Mapping the two is essential when several workers have the same program name.

```js
const {scenario,workload,experiment,run} = bench.lab()
const plan = experiment("one").seed(42).build(() =>
  scenario("fixed").cpus(0).hwp(128).trace(true)
    .parallel(workload("integer").iterations(100000000))).plan()
const [row] = await run(plan)
```

The mode and seed already occupy two argument positions. A full workload group consumes 62 characters in a 63-character argument. The three one-byte fields and seven four-byte fields use two hexadecimal characters per byte. Another byte here would be truncated. We append target digits to the seed. For two lanes on logical processors 0 and 4 the string is `0000002a15`. The first eight digits give the hexadecimal seed. The remaining digits encode processor number plus one so an unbound lane has a representation too.

The worker program passes the target in the fourth argument to the thread creation call. In `kernel/spread.c` a selected secondary processor must match the target. A second check keeps work stealing from moving that thread. CPU0 also has a path that gives the remaining part of a turn to another thread in the same process. The local shortcut must respect a pending targeted offer while still permitting kernel service. Disabling the pool must allow progress. The release decoder checks observed start and end locations. The trace analysis additionally rejects a worker dispatched elsewhere during the measurement.

We verified simultaneous placement with eight workers using a packed addition instruction. Each worker adds 1, 3, 5 and 7 to its four independent 32-bit elements on each iteration. After 10,000,001 iterations we can compute the four final values directly and check their exclusive OR against the native report. All eight passed.

## Reconcile the clocks

The worker reports offsets from the instant the coordinator released the group. The kernel recorder uses another origin taken before launch. Both clocks refer to the same time base. Let A be the absolute release origin, B the trace origin and s and f the worker offsets. The job lies in the trace interval from A + s − B to A + f − B.

For each processor retain dispatch, service and return events in timestamp order. If the job occupies [L,R) and the recorded owner occupies [a,b), charge that owner the following duration.

```
max(0, min(R,b) - max(L,a))
```

The raw trace has bounded storage on each processor. Read the stopped pages and verify the session identifier, offsets, event order and loss counts. A dropped boundary might extend a thread's apparent ownership until the next recorded boundary. Rejecting incomplete intervals prevents that error from entering the result.

| CPU0 interval, ms | Run 6 | Run 11 | Difference |
|---|---:|---:|---:|
| Worker dispatched | 106.411 | 106.473 | 0.062 |
| Other threads dispatched | 7.636 | 58.473 | 50.837 |
| Loop or return | 1.435 | 3.230 | 1.795 |
| Kernel service | 0.157 | 0.506 | 0.349 |
| Elapsed | 115.640 | 168.682 | 53.042 |

Rounding each row separately accounts for the small discrepancy in the sum. We next grouped other threads by program leader and joined their identifiers to the program list captured on the same boot. Dispatch time for the browser program increased from 6.052 to 48.501 ms. That increase explains about 80 percent of the elapsed difference. The tasks program alone occupied 5.310 ms in run 11. The trace identifies the program but does not distinguish JavaScript, layout and painting inside it.

## Measure the instrument

A first script gave each trial a mode name but discarded the new builder returned by `trace` and `sample`. Names appeared in the log even though the corresponding captures were absent. The corrected script checks the returned evidence for each mode.

| Eight trials each | Median elapsed ms | Range width ms |
|---|---:|---:|
| Ordinary polling | 116.971 | 5.447 |
| Scheduler recorder | 118.351 | 53.042 |
| Recorder and 5 ms polling | 126.688 | 42.474 |

The 8.337 ms median difference between the last two groups matters for experimental design. Sampling wakes parked processors, changes the polling frequency and consumes time in the service. These short groups do not isolate each cost. The study plan will require matching work, verified placement and restored policy. It will retain two endpoint measurements for the main matrix and use frequent snapshots for dedicated time series.

## Reproduce the analysis

Open F12-HWP-LAB at commit `5add8b0`. The file `notes/hw-runs/2026-12-28-hwp-lab-capture.txt` contains rows and raw pages. Supply it and an existing output directory to `scripts/02-account.py`. Open `run-11.json` in Perfetto. Select the worker interval and compare its contents to `run-6.json`. Pass the companion PID snapshot and both traces to `scripts/03-other.py` to recover the program totals.

As an exercise, compute the increase that remains after removing the browser contribution. Then subtract the other dispatches and service time. After all other categories, the worker difference is 0.062 ms. It is smaller than the resolution of the whole-process counter and may include interrupt time. It cannot establish a change in hardware speed.
