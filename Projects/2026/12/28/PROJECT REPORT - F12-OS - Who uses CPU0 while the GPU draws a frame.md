---
title: "F12-OS - Who uses CPU0 while the GPU draws a frame"
aliases: ["F12-CPU-OWNER"]
tags: [project, glimmung, graphics, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who uses CPU0 while the GPU draws a frame?

A drawing request took almost 26 milliseconds to reach its surface reply. About 18.5 milliseconds elapsed between a display flip request and the reply. What did it do during that interval?

Before this study we could say how long the request took and how often the processor was awake. We could not assign that time to the browser, a kernel call, an interrupt or desktop composition. In generation 42 of Glimmung, our operating system for the Framework Laptop 12, we added two measurements. One follows the processor for an entire interval. The other follows individual drawings. We can now answer the ownership question over the interval. We still cannot reconstruct every instruction that ran during the 18.5 milliseconds of this particular request.

The largest measured category within the programs was **the browser**. During playback its program category accounted for 48–52% of the entire observation window on the first logical processor. We counted calls and user faults separately. Desktop composition accounted for another 17–19%. Ordinary interrupt handlers took about 0.03%. These numbers change the order in which I would investigate the system.

## Why measure just one processor?

Noise runs in the local desktop browser. Its Room view animates the instruments as music plays. We chose GPU test and played a piece called Sleep. The browser calculates poses and uses a compiled geometry program to produce triangles. A drawing service prepares work for the graphics processor. The operating system must also put the completed picture on the desktop.

A logical processor is a hardware execution context. We call the first one CPU0. In Glimmung it executes the main kernel loop. Application threads can run elsewhere, but they come back to the first processor for ordinary kernel calls. Two services in separate address spaces can therefore compete for a single processor. The distinction matters when considering the service extraction proposed in [[PROJECT REPORT - F12-OS - Which graphics work belongs in the Glimmung microkernel]].

In [[PROJECT REPORT - F12-OS - Why the main processor stayed awake while the GPU drew Room]] we changed how the drawing service waits for the graphics processor. CPU0 remained awake about 86% of playback. The hardware calls this awake state C0. That number includes application instructions, handling device interrupts and busy waiting. The system's program totals also include other processors. Subtracting one from the other would mix different populations.

## One clock, two questions

Consider a thread that runs for two milliseconds, enters the kernel and executes there for half a millisecond. It blocks because it needs a result. The next four milliseconds consist of 3.5 ms spent composing the desktop and 0.5 ms in an interrupt handler that briefly suspends composition. The original thread resumes in its call for half a millisecond. The processor rests for the final three milliseconds.

```text
time in ms      0       2   2.5    3.5    4           6.5   7       10
CPU0            program |call|compose|IRQ|   compose   |call|  rest  |
thread's call           |──────────── elapsed 5 ms ─────────|
```

The call occupied one millisecond of CPU0 execution in five milliseconds of elapsed time. The composer used 3.5 ms. The interrupt handler used 0.5 ms. Add the program's two milliseconds and three milliseconds of rest. The result is exactly ten milliseconds. The deterministic test in the ticket models these proportions with a synthetic clock running from zero to 10,000. It also explains why a high elapsed time alone is insufficient evidence for rewriting a function.

For each change of activity, the kernel stores the current timestamp and adds the interval since the previous change to exactly one counter.

```text
charge(next, now):
    totals[current] += now − last
    last = now
    current = next
```

The timestamp comes from the kernel's existing clock_ns function. All counters are in nanoseconds. The sum must equal the difference between stopping and starting timestamps. This equality detects missing or double-counted time. It would still hold if we charged a whole interval to the wrong owner. The deterministic test therefore checks individual totals and the laptop test compares the result with the independent C0 counter.

## Where to put the accounting hooks

All paths here are relative to `book/kern/devloop`. The code in `kernel/owners.c` maintains one observation window. Ordinary local interrupts are briefly excluded while changing an owner. The routine restores the interrupt state it found. No other processor writes these counters.

- **Dispatch.** In `kernel/proc.c`, change_to selects the next thread. The accounting code groups threads by the program leader. Each row retains the process ID. If a new process takes the same table slot during a window, previous totals move into the retired category.
- **Calls and faults.** When a call or a user fault comes to CPU0, the thread carries a flag indicating that the kernel is executing on its behalf. When the thread blocks, the next owner starts accumulating time. When the thread resumes, its call account resumes. The return path clears the flag before the thread can move to another processor.
- **Interrupts.** The ordinary interrupt branch in `kernel/trap.c` saves the previous category and restores it when the handler ends, before deciding whether to reschedule the interrupted thread. A hardware exception originating in a program follows a different path.
- **Kernel work.** The named operations in `kernel/names.c` may run later than the call that requested them. They have their own category. GPU submission and completion queries share a category with the graphics engine turn. The rest of the screen loop has another.
- **Composition.** In `kernel/console.c`, exchange obtains changed regions, prepares the display image and requests a flip. It temporarily takes ownership from its enclosing category. This measures the whole desktop and includes any synchronous waiting inside that operation.
- **Rest.** The interval around resting_now in `kernel/bench.c` includes the cost of entering and leaving rest. Other unclassified work in the main loop stays in the loop category.

These are software boundaries. The machine instructions before entry to a hook belong to the preceding interval. The program category includes some transition overhead. The interrupt figure covers handler bodies and excludes some entry and exit work. A count of instructions by privilege level would be a different experiment.

## What the two playback windows contained

We enabled the counters twice, between runs with collection disabled. Each run observed about six seconds of silent animation followed by about six seconds of playback. The browser used the same thread placement policy. The poses and mesh sizes varied.

| CPU0 category as a share of the full window | Playback 1 | Playback 2 |
|---|---:|---:|
| All programs outside measured calls | 62.429% | 58.742% |
| Desktop exchange | 17.204% | 19.316% |
| Rest | 13.466% | 15.010% |
| Other named requests | 2.428% | 2.511% |
| Program calls and user faults | 1.924% | 1.752% |
| Remaining main loop | 1.921% | 1.965% |
| Remaining screen loop | 0.386% | 0.454% |
| Engine operations | 0.211% | 0.219% |
| Ordinary interrupt handlers | 0.031% | 0.032% |

The browser is already included in the first row. It used 3,186.113 ms of the first 6,089.945 ms window and 2,925.157 ms of the second 6,103.589 ms window. The drawing service used 383.728 and 416.966 ms outside calls. Using only non-rest time as the denominator, the browser program accounts for 60.46% and 56.39% respectively. These measurements cover browser work on CPU0 only. They do not identify which tab, thread or function was responsible.

The hardware reported C0 of 86.590% and 84.929%. Subtracting the measured rest share from 100% gives 86.534% and 84.990%. The counters have slightly different sampling boundaries. The agreement is reassuring at the scale of the total. The raw accounting sum matched exactly in all four recorded intervals, including silent animation.

## Follow request 65874

The browser asks the kernel to draw into a slot, a writable image belonging to a surface. A surface is an independently updated region of the desktop. The kernel already uses a question number to connect successful drawing to a request to show the resulting picture. We record that number at submission and follow it through `kernel/message.c` and `kernel/surface.c`.

The table follows surface 770, slot 0, in the first playback sample. The display driver returned frame number 3351509 for the desktop flip. That number identifies a display frame. The browser request has its own identifier, 65874. A flip asks the display engine to begin reading a new display image. Its marker comes from the kernel after it has requested the flip.

| Marker | ms since capture began | ms since prior marker |
|---|---:|---:|
| Combined submission | 31.174 | |
| Successful drawing reply | 36.587 | 5.413 |
| Surface accepts request | 36.609 | 0.022 |
| Picture selected | 36.620 | 0.011 |
| Flip marker for frame 3351509 | 38.357 | 1.737 |
| Completed surface turn collected | 56.893 | 18.536 |

The drawing reply includes scheduling and delivery in addition to work on the device. The flip marker cannot tell us when the panel emitted light. **The final 18.536 ms measures elapsed time while the request remained outstanding.** CPU0 could execute other programs, handle interrupts or rest during that interval.

The first 64 completed examples averaged 6.811 ms between the flip marker and the final reply. The example above took much longer. One page of storage holds 64 records, each with four identifiers and six timestamps. The first playback window omitted 202 later submissions and the second omitted 255. The counters measuring CPU time continued throughout. The timing sample describes the beginning of each interval, so its distribution need not represent the whole run.

## What did observation cost?

The first measured playback run reached only 43.87 visible updates per second. It sent about 843 kB per request. The next measured run reached 52.12 with about 626 kB per request. The two disabled playback runs reached 51.70 and 50.97. All four recorded zero missed audio frames. These runs alone cannot establish the cost of recording.

We captured one full mesh, paused animation and submitted the same geometry repeatedly. Every packet occupied 599,188 bytes. Only the serial changed. Both enabled runs were between disabled runs.

| Collection | Mean visible interval | Processor package power |
|---|---:|---:|
| Off | 16.668 ms | 11.197 W |
| On | 16.708 ms | 11.178 W |
| On | 16.704 ms | 11.159 W |
| Off | 16.718 ms | 11.102 W |

The differences between the two means were 0.013 ms and 0.019 W. Both are below the project's investigation thresholds of 1 ms and 0.1 W. Fixed replay approached the display refresh rate. Spare time before refresh could hide additional work. The test also leaves the dormant hooks in both builds. It cannot establish that observation is free.

## What should we change next?

The first playback window recorded 631 desktop compositions and 264 visible Room updates. The second had 683 and 314. Desktop changes can come from other surfaces. A single Room update can also participate in multiple desktop changes. The counts cannot tell us which compositions were necessary.

I would record two more kinds of evidence before changing the scheduler. First, identify the browser thread and its reason for returning to CPU0. Second, tag each desktop exchange with the surfaces and changed rectangles that caused it. This separates time spent gathering pixels from decisions about when a new desktop picture is required. The current evidence makes both worth investigating. It gives little reason to optimize the ordinary interrupt handler bodies first.

## Check it yourself

Generation 42 is installed with collection initially off. In the trusted bench, run the first expression, allow work to proceed, then run the second in a later evaluation.

```js
bench.owners({start:true})
bench.owners()
```

The second operation freezes the measurement. Each program row contains its name, process ID, program nanoseconds and call or user-fault nanoseconds. The third field supplies the programs row of the table. The fourth supplies the calls and faults row. Sum both fields once across all programs. Add the eight counters named compose, rest, request, loop, screen, engine, irq and retired. The last was zero in both runs and is omitted from the table. You should obtain the value of ns exactly. The frame array is independent of this sum.

The implementation is F12-OS commit 93cc910. The ticket is `ttmp/2026/12/28/F12-CPU-OWNER--account-for-cpu0-execution-during-gpu-presentation`. From the repository root, try the recorded experiment.

```sh
T=$(echo ttmp/2026/12/28/F12-CPU-OWNER--*)
python3 "$T/scripts/03-attribution.py" \
  notes/hw-runs/2026-12-28-cpu-owner-on{,2}.txt
```

Look for four zero balances and the row beginning with 65874. The guide describes the live sampler, the fixed replay and the synthetic interrupt test. The installation record ends in cpu-owner-status.txt. It identifies the running kernel and card checksum fe8d399f.
