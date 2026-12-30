---
title: "How to read a CPU profile"
aliases: [Six readings on hardware profiling, The instruction after the flush]
tags: [article, profiling, performance, f12-os, kernel]
status: active
type: article
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How to read a CPU profile

A profiler periodically interrupted a laptop’s CPU while the desktop drew two live window thumbnails. Each time, it saved the address where the processor could resume. **69 samples pointed at an instruction that adds 64 to an address. Just two pointed at the preceding instruction.** Which instruction would you try to make faster?

A CPU keeps recently used data in a small fast memory called a cache. The preceding instruction asks the processor to flush one block of this memory, a 64-byte cache line. [Flushing the line](https://www.intel.la/content/dam/www/public/us/en/documents/manuals/64-ia-32-architectures-software-developer-vol-2a-manual.pdf#page=241) writes back any modifications and invalidates the cached copy. The addition advances to the next line. I’d start by finding **who asked for the flush and how much memory they asked to flush**. The 69 observations alone cannot tell us what the addition cost.

Six readings explain how to choose a measurement and interpret a sample. Two exercises then apply those lessons to energy and to the question of who requested the flush.

The recording comes from Glimmung, an experimental operating system for the Framework Laptop 12. The machine ran kernel build 88, called generation 88 in the logs, on an Intel Core i3-1315U. You can work through the numbers on this page. To repeat the analysis yourself, use Python 3 (tested with 3.13.2) and a checkout of [the F12 repository](https://github.com/wesen/2026-12-24--f12-os/tree/d35900890719c4228600924a0fd0a10b36eb55f3). The saved data includes the function names. No laptop connection, Linux profiler or kernel build is required.

> [!summary] Reading order
> For a first pass, read the book’s [sampling example](https://github.com/dendibakh/perf-book/blob/2.0_release/chapters/5-Performance-Analysis-Approaches/5-5%20Sampling.md) and [the article on misplaced samples](https://easyperf.net/blog/2018/08/29/Understanding-performance-events-skid), then try the replay below. The other readings explain how to collect better evidence when the result matters.

## 1. Decide which quantity would answer the question

A CPU executes instructions. Some take longer than others, and several can be in progress together. A **core** is a physical unit inside the CPU that executes these instructions. A **cycle** is one tick of a core’s clock. The clock can change speed. Counting cycles while a processor is active gives a measure of work and waiting on that processor. Wall time includes intervals when the processor is asleep or another device is doing the work.

Read Denis Bakhvalov and collaborators’ [*Performance Analysis and Tuning on Modern CPUs*, second edition](https://github.com/dendibakh/perf-book/releases/tag/2.0_release). Begin with [chapter 2 on measurement](https://github.com/dendibakh/perf-book/tree/2.0_release/chapters/2-Measuring-Performance), particularly noise and local testing. Then turn to [chapter 5 on analysis methods](https://github.com/dendibakh/perf-book/tree/2.0_release/chapters/5-Performance-Analysis-Approaches). Its section 5.5 starts with something a programmer can already do. Pause the program several times and write down where it stopped. The resulting frequency table answers a question about places in code. To learn the duration of one particular frame you need its start and end.

Apply that distinction to the thumbnails. Each application supplies an image. The graphics processor (GPU) can read an eligible image directly. The CPU may still have newer pixel values in its cache. Some GPU accesses can miss those newer values. Glimmung prepares those pixels for the GPU by flushing the affected storage. We could ask three different questions about this step.

| Question | Measurement | Evidence we would keep |
|---|---|---|
| How much storage did we ask to flush? | Count the bytes requested at each call. | Total bytes and completed submissions over the same interval. |
| Which code occupied the CPU during the run? | Periodically sample the location and the active function calls. | A set of observations grouped by function and caller. |
| Did a flush delay this particular frame? | Trace the ordered events for that frame. | Start and end times for the flush, GPU submission, completion and display, with an identifier tying them together. |

We have the middle measurement. The first and third are proposed checks. Even a complete byte count would tell us the requested range. Some cache lines may already be clean, so the actual traffic to memory remains a different quantity.

A CPU’s **performance monitoring unit** (PMU) contains counters. A fixed counter is dedicated to a particular event, while a programmable counter lets software select the event. A counter can accumulate occurrences of a chosen event with the program running normally. Reading the change from start to finish gives a total. A useful first check is to choose a workload with a predictable answer. In [Glimmung’s counting test](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/counters.c#L44-L72), a loop executes a decrement and a conditional jump per iteration. The count also includes the first counter read, four instructions to save the result and set up the loop, and two instructions preparing the second read. That adds seven. The second read itself lies outside the measured count. For one million rounds the prediction is 2,000,007 completed instructions. The [laptop log](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-25-cycle32-bench0.txt#L336-L359) reports the same excess of seven on both kinds of core, with both a fixed and a programmable counter. That is evidence about this instruction counter and this test. A cache event needs its own check.

## 2. Follow one observation into the flamegraph

Read Brendan Gregg’s [Linux perf Examples](https://www.brendangregg.com/perf.html), starting with the counting and profiling examples in section 2. Look at what changes between `perf stat`, which reports totals, and `perf record`, which saves individual observations. Pay particular attention to `-F`, a requested sample rate, and `-c`, a period measured in occurrences of the selected event. The difference explains why two processors observed for the same time can produce very different numbers of samples.

Glimmung uses a fixed period in active cycles. Each **logical CPU** is one place the operating system can run a thread. Two logical CPUs can share a physical core. Each online logical CPU in this run had its own counter of active cycles and its own storage. The [kernel](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/profile.c#L125-L150) used fixed counter 1 (`IA32_FIXED_CTR1`) in both application and kernel code. Intel calls its event `CPU_CLK_UNHALTED.THREAD` on the [performance cores](https://perfmon-events.intel.com/platforms/alderlake/core-events/p-core/) and also lists `CPU_CLK_UNHALTED.CORE` on the [efficiency cores](https://perfmon-events.intel.com/platforms/alderlake/core-events/e-core/). It counts actual clock cycles while the corresponding thread is active. A faster clock can collect more samples in the same wall time.

The kernel reads the counter width on each CPU. A 48-bit counter, as recorded in the laptop test above, returns to zero after reaching `2⁴⁸ − 1`. The kernel starts it at `2⁴⁸ − 4,000,000` to request an observation after four million active cycles. The rollover requests an interrupt. The handler saves where execution can resume, optionally follows the callers, then prepares the counter for another interval.

This interrupt is a **non-maskable interrupt** (NMI). It can reach code that has temporarily disabled ordinary interrupts. The interrupted program needs no request handler of its own. See [the recording function](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/profile.c#L90-L123) and [the host code that freezes and reads the capture](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/host/cycles.py#L53-L81).

```mermaid
flowchart TD
  A["One CPU counts active cycles"] --> B["Counter rolls over"]
  B --> C["Interrupt handler saves address and callers"]
  C --> D["Append to this CPU's storage"]
  D -->|"Recording continues"| A
  D -->|"After stop"| E["Host reads frozen rows from every CPU"]
  E --> F["Look up addresses in the matching build"]
  F --> G["Group matching paths into a flamegraph"]
```

Here are selected fields from [one saved row](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-flame-workers.json). The first column below is the field name added for readability. In the file the row is an array under `samples["0"]`.

| Field | Observed value | Meaning |
|---|---|---|
| Time | 44,240,185,614,859 ns | Timestamp on the machine’s clock, about 9.35 ms after CPU 0 began recording |
| Saved instruction address | `0xffffffff8003b8b3` | Inside the function `graphics_flush` |
| Privilege level | 0 | Use the kernel’s address map |
| Nearest recorded caller address | `0xffffffff800c2bfa` | Inside `surface_hold`, which prepares a particular application picture for a GPU reader |

CPU 0 began recording at 44,240,176,262,385 ns. Subtracting gives 9,352,474 ns until this sample. To find callers, [the kernel](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/callchain.h#L57-L83) follows frame pointers, links between records that active functions leave on the stack. Each link supplies a saved return address. Looking up the byte immediately before that address locates the call. The kernel keeps the interrupted address itself unchanged. A missing link or a depth limit can truncate the path.

In a profile containing only this row, `graphics_flush` would have one **leaf** sample, meaning the interrupted address is inside it. Its caller `surface_hold` would have one **inclusive** sample, meaning the path contains it. Those two counts describe a single observation.

A **flamegraph** combines paths with the same callers. Read upward from the program to the interrupted function. Width gives the number of observations in the current selection. Left-to-right placement groups related calls. To discover what happened first, go back to the timestamps. Gregg’s [guide to CPU flamegraphs](https://www.brendangregg.com/FlameGraphs/cpuflamegraphs.html) explains the axes.

From the repository root, replay the recording and write a chart you can open in a browser.

```sh
trace=notes/hw-runs/2026-12-29-flame-workers.json
reader=book/kern/devloop/host/cycles.py
python3 "$reader" report "$trace"
python3 "$reader" flamegraph "$trace" -o classic.html
```

The [recorded output](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-flame-workers.txt#L46-L76) identifies profile **4**. The preceding profile 3 in that log is a separate run. Search the chart for `graphics_flush`. Of 925 samples across eight logical CPUs over 2.010 seconds, 94 stopped inside this function. That makes 10.16% of the samples. CPU 0 produced all 94. If you restrict the question to CPU 0, the denominator becomes 416 and the share becomes 22.60%. Both numbers describe the same work.

Here is the full distribution. The [machine’s recorded topology](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-28-energy-sched-play.txt#L5) and [the processor service’s grouping rule](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/js/services/processors/service.js#L24-L30) put CPUs 0 and 1 on one performance core and CPUs 2 and 3 on another. Each efficiency core runs one logical CPU.

| Logical CPU | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Samples | 416 | 0 | 0 | 7 | 146 | 79 | 271 | 6 |

CPUs 1 and 2 contributed zero rows. They participated for the full interval and their counters were restored. A CPU that does less work than one sampling period may contribute nothing. A blank section cannot establish that the CPU did no work.

## 3. Find out why the addition looks expensive

Read Bakhvalov’s [Understanding performance events skid](https://easyperf.net/blog/2018/08/29/Understanding-performance-events-skid). His test counts branch events and finds samples on instructions that do nothing. A branch event attributed to an instruction that cannot branch exposes a problem you would miss in a complicated program.

The delay between an event and the moment the processor records an instruction address can place the observation at a later instruction in the execution sequence. This displacement is **skid**. A different complication arises when the event is a cycle. Several instructions can be in progress during one cycle. The saved address still tells the kernel where to resume execution. It cannot establish how much of the preceding work was waiting for any one instruction.

Try looking at the kernel’s addresses in the same capture.

```sh
python3 "$reader" report "$trace" --program kernel --ips
```

The command prints the busiest addresses. The [complete count for this function and the matching machine code](https://github.com/wesen/2026-12-24--f12-os/blob/d35900890719c4228600924a0fd0a10b36eb55f3/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/reading-replay.txt) let us reconstruct the following table. The addresses shown share the prefix `0xffffffff8003`. The function walks a range in steps of 64 bytes, the size of a cache line on this machine. A line is the unit the cache can flush.

| Address ending | Operation | What it does | Samples here |
|---|---|---|---:|
| `b8b0` | `clflush (%rdi)` | Request a flush of the line containing the current address | 2 |
| `b8b3` | `add $0x40,%rdi` | Advance the address by 64 bytes | 69 |
| `b8c7` | `mfence` | Order memory operations at the end of the flush | 0 |
| `b8ca` | `pop %rbp` | Restore a saved register | 22 |
| `b8cb` | `ret` | Return to the caller | 1 |

The four nonzero entries add to 94. Look also at the end of the function. The 22 observations on `pop` immediately follow the memory-ordering instruction `mfence`. They leave open how much waiting happened before execution could resume at `pop`. Neither 22 nor the difference between 69 and 2 measures a delay or a distance in instructions.

The address report filters the population down to kernel samples. Keep track of both the location being counted and the population it came from.

| Counted location | Sample population | Share |
|---|---|---:|
| Addition at `b8b3` | All kernel samples | 69 / 395 = 17.47% |
| Whole `graphics_flush` function | All samples | 94 / 925 = 10.16% |
| Whole `graphics_flush` function | CPU 0 samples | 94 / 416 = 22.60% |

The pattern is consistent with time spent around cache maintenance. We cannot infer a particular skid distance from it. Shifting each address back by one instruction would invent a relationship the recorder never measured. Instead, read [the loop](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/graphics.c#L760-L770) and [the caller](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/surface.c#L1054-L1075). For a CPU-written image that needs preparation, `surface_hold` requests a flush of the entire picture slot, the reserved region holding one image. That is a concrete reason to measure how much of the slot has actually changed.

## 4. Separate sample frequency from precision

Read [Advanced profiling topics. PEBS and LBR](https://easyperf.net/blog/2018/06/08/Advanced-profiling-topics-PEBS-and-LBR) with two questions in mind. How often do we observe? What can the captured information establish about the cause? A higher rate gives more observations. An event repeatedly attributed to the wrong location can produce a very stable wrong answer.

There is another way to get a stable wrong answer. Imagine a loop whose two phases repeat every 100 active cycles in an idealized example. The first phase always occupies 40 cycles, the second 60. A sample every 100 cycles, starting at cycle 20, always lands in the first phase. After any number of samples the observed share is 100% for a phase that occupies only 40% of the cycles. This synchronization between the measurement and the work is called **aliasing**. The deliberately identical periods make the error visible. Real instruction timing varies.

Gregg explains [why he often tries 99 Hz](https://www.brendangregg.com/blog/2014-06-22/perf-cpu-sample.html) when sampling by time. For a cycle-based sampler, try different event periods and starting offsets across otherwise comparable runs. Inspect both the ranking and the percentage of the paths that matter. Splitting a saved capture into halves is a useful first check for change during the recording. It cannot recover a phase the sampler missed throughout.

Two hardware facilities help answer different questions.

- **Processor Event-Based Sampling (PEBS)** lets the processor write a record into memory for a configured event. Some events support an address identifying the instruction associated with the event. Selected memory events can include the address of the data accessed. The instruction address identifies the code. The data address can help identify the object that code read.
- **Last Branch Records (LBR)** preserve a limited history of recent changes in control flow as source and destination addresses. These can show which branch led into a piece of code. A call stack records functions still active at the moment of sampling. A recent branch history can include a call that has already returned, and it can omit a much older call that is still active.

Glimmung’s recorded chart used the interrupt address and walked the saved function calls. Neither of these two hardware facilities supplied its samples. For the flush example, a precise profile of loads missing the cache could tell us where later reads are expensive. An explicit request to flush a cache line is a different operation. A count of load misses cannot tell us how many lines the flush wrote back.

## 5. Account for the work the profiler does

Read the Linux kernel’s [Perf ring buffer](https://www.kernel.org/doc/html/latest/userspace-api/perf_ring_buffer.html), especially sections 2.2 and 2.3.1 through 2.3.5. A high-frequency recorder faces a practical constraint. The CPU producing the next observation can be faster than the program saving previous ones. What happens when storage fills?

Glimmung’s [current recorder](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/profile.c#L9-L28) allocates space for 4,096 records per participating CPU before recording. Every CPU writes its own array. The host waits for the capture to stop before reading any rows. A processor that reaches capacity stops sampling locally. The other CPUs may continue. In this case the [host reader](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/host/cycles.py#L276-L288) flags the capture as partial and refuses to combine it into a flamegraph. Inspect the per-CPU spans in `report` and repeat with a shorter observation window. A chart that silently combined unequal windows would underrepresent the CPU that filled first.

A **ring buffer** reuses storage as the reader finishes with it. In Linux’s forward, non-overwriting mode the kernel writes records and publishes the position called the head. The reader consumes the published bytes and advances the tail to release space. The ordering matters. Seeing the new head before the corresponding bytes are ready would expose an incomplete record. Advancing the tail too soon would let the writer reuse bytes the reader still needs.

If this buffer fills, incoming records can be lost. The kernel can report their count later when space becomes available. Linux also supports a mode that overwrites old records to preserve recent history. The right choice depends on whether the question concerns a complete interval or the moments preceding a failure. A short, bounded recording like ours needs no concurrent reader. A longer capture at a higher rate needs an explicit policy for capacity and loss.

We can put a number on part of the cost. In the saved run, [the handler](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/profile.c#L93-L122) measured a portion of its own execution. The sum of those durations across all CPUs in the [replay](https://github.com/wesen/2026-12-24--f12-os/blob/d35900890719c4228600924a0fd0a10b36eb55f3/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/reading-replay.txt) lets us calculate the mean.

```text
2,972,011 ns / 925 samples = 3,213 ns per sample, approximately
```

That is about 3.21 microseconds per observation inside the measured part of the recorder. The timer begins after the handler confirms the interrupt source, includes the caller walk and counter reset, and ends before the kernel returns. The sum combines work on CPUs that can run simultaneously. It excludes effects such as disturbing the interrupted program’s cache. Dividing this sum by elapsed time would give a misleading estimate of the slowdown seen by the user.

To measure that slowdown, repeat the same scene with recording off, with addresses only and with callers enabled. Alternate the order to expose warm-up and temperature effects. Record delivered frames, completion delays and energy over matched intervals. If a shorter period changes those outcomes or starts filling the arrays, the extra samples cost something the experiment needs to disclose.

## 6. Check the event definition on the processor that ran the work

Use [Intel’s Software Developer’s Manual, volume 3B](https://cdrdv2-public.intel.com/874250/253669-090-sdm-vol-3b.pdf#page=229), order 253669-090US, February 2026, as a reference. Section 22.2 explains how software discovers the processor’s counter capabilities. [Section 22.9](https://cdrdv2-public.intel.com/874250/253669-090-sdm-vol-3b.pdf#page=379) describes the records the processor can produce. [Sections 22.9.6 and 22.9.7](https://cdrdv2-public.intel.com/874250/253669-090-sdm-vol-3b.pdf#page=393) distinguish precise distribution, which ties the record to the event that overflowed a supported counter, from measurement of load latency. Older articles point to different chapter numbers. Use the named sections in this edition.

A hardware event name only becomes useful once we know what increments its counter. A CPU can break one machine instruction into several smaller internal operations, called micro-operations. A completed instruction is said to have **retired** when its result becomes part of the program’s committed execution. An event can count a whole instruction or the operations within it.

Our [processor inventory](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-25-ubuntu-hardware.txt#L408-L414) gives Intel family 6, model 186, written `BA` in hexadecimal. [Intel’s model map](https://github.com/intel/perfmon/blob/main/mapfile.csv) assigns that model separate event tables for performance cores (P) and efficiency cores (E). Look for `GenuineIntel-6-BA`. The table names include Alder Lake even for this 13th-generation processor. Follow the map to understand the following example. L3 is the third level of cache.

| Table | Event, selector and mask | What gets counted |
|---|---|---|
| [P-core](https://perfmon-events.intel.com/platforms/alderlake/core-events/p-core/) | `MEM_LOAD_RETIRED.L3_MISS`, `event=0xD1, mask=0x20` | Retired load instructions with at least one constituent operation that missed L3 |
| [E-core](https://perfmon-events.intel.com/platforms/alderlake/core-events/e-core/) | `MEM_LOAD_UOPS_RETIRED_MISC.L3_MISS`, `event=0xD2, mask=0x20` | Retired load micro-operations that missed L3 |

Both Intel entries list PEBS support for a precise event instruction address and a data address. The P-core table explicitly lists precise distribution on counter 0 for this event. The E-core entry does not list a precise-distribution counter. Check the exact hardware before relying on that extra property. The selectors tell the hardware which event to count and the masks select a variant. The two rows still count different units. If one instruction generated two qualifying load operations, the first definition would count one instruction and the second would count two operations. This is an illustration of the definitions. The thumbnail run recorded neither event.

For a future cache experiment I would report each kind of core separately and keep the event name, unit, CPU, enabled interval and time actually counted. When several events compete for a counter, software can rotate them. An event active only during a painting phase can give a poor estimate for an entire frame. The Linux [`perf_event_open` reference](https://man7.org/linux/man-pages/man2/perf_event_open.2.html) distinguishes `time_enabled`, when the event was requested, from `time_running`, when it occupied a hardware counter. First try a group small enough to run together. Record more groups in separate runs only if the workload is repeatable.

## Exercise 1. Account for the power readings

Power can test whether an optimization saves energy for a given amount of output. It also illustrates the danger of combining observations with different scopes. Glimmung’s [processor service](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/js/services/processors/service.js#L14-L98) already calculates the fraction of an interval for which each logical CPU was active, an average clock speed while active and a temperature when the sensor reports a valid reading. Logical CPUs sharing one physical core can report the same sensor.

The [energy counters used here](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/parked.c#L19-L33) report a total for the processor package and two components within it, all CPU cores together and graphics. Adding all three would count the components twice. Linux’s [energy driver](https://github.com/torvalds/linux/blob/master/arch/x86/events/rapl.c) calls the CPU group PP0. One watt is one joule per second. For an interval, divide the change in energy by elapsed seconds to obtain average watts. To compare differently paced runs, also divide the change in energy by the number of pictures submitted during that interval.

The [separate timing runs](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/replay.txt#L13-L22) recorded approximately 188–189 millijoules of package energy per submission for the original copy path and 158 millijoules after the GPU could read the image directly, reuse drawing commands and run while the browser continued. These measurements cover two intervals of roughly four seconds per configuration. The original two intervals produced 232 and 233 submissions, the final two 243 each. The results concern the combined changes. Two intervals give too few repetitions to establish the range on another day. The CPU sample percentages cannot divide those joules among functions or physical cores. For a synchronized view, a future capture would timestamp counter readings alongside the samples and compare the same intervals, keeping the aggregate energy series visible as one series.

Take the two intervals labelled `dispatch` in the [raw timing log](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-gpu-batch-paired.txt#L35-L54). In these intervals the browser could continue while the drawing service worked. Subtract each starting counter from its own ending value before combining intervals. The package counter advanced by 615,650 and 615,374 units. The recorded unit register gives 16,384 units per joule. Together the two intervals lasted 8.059636 seconds.

```text
Package    (615,650 + 615,374) / 16,384 / 8.059636 = 9.322 W
CPU cores  (234,634 + 234,432) / 16,384 / 8.059636 = 3.552 W
Graphics   ( 51,057 +  51,043) / 16,384 / 8.059636 = 0.773 W
Remainder  9.322 − 3.552 − 0.773                    = 4.997 W
```

The [replayed power table](https://github.com/wesen/2026-12-24--f12-os/blob/ba1e3136b06aa7bdcd934a05f032c9a6d5f47e50/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/reading-power.txt#L28-L32) leaves almost five watts **unassigned** in this mode. We have no separate meter here for the components sharing the rest of the package. Across all eight timing intervals, the counters for time spent in package sleep states C2 and deeper did not advance. This observation describes how the package rested. It cannot say which component kept it awake or how much of the remainder that component consumed.

## Exercise 2. Compare callers with the same workload

The strongest finding in this example came from looking at who requested each flush. Two recordings used CPU 0 alone for the workload. One used a copy of each application image. The other let the GPU read eligible application pictures directly and reused drawing commands. A third recording enabled additional CPUs and produced the all-CPU chart we started with. Only the first two are a matched before-and-after comparison.

Run the [offline exercise](https://github.com/wesen/2026-12-24--f12-os/blob/d35900890719c4228600924a0fd0a10b36eb55f3/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/scripts/09-reading.py) from the repository root. The [saved results](https://github.com/wesen/2026-12-24--f12-os/blob/d35900890719c4228600924a0fd0a10b36eb55f3/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/reading-replay.txt) also include the machine instructions for the exact build, checked against the recorded size of 8,213,608 bytes and checksum `0xea0acefd`.

```sh
python3 ttmp/2026/12/29/F12-PROFILE*/scripts/09-reading.py
```

Before reading the table, predict which change would tell you more about what the system is doing. Would you look for a smaller percentage in the flush function or for a different caller?

| Recording | Samples in `graphics_flush` | Nearest recorded callers |
|---|---:|---|
| [CPU 0, original](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-gpu-batch-baseline.json) | 82 / 1,249 = 6.57% | 82 from `forget` |
| [CPU 0, revised](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-gpu-batch-reuse.json) | 81 / 981 = 8.26% | 78 from `surface_hold`, 3 from `forget` |
| [All CPUs, revised](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/notes/hw-runs/2026-12-29-flame-workers.json) | 94 / 925 = 10.16% | 70 from `surface_hold`, 23 from `forget`, 1 from `forget_below` |

The percentage went **up** in the matched runs. The numerator changed by one sample while the denominator fell by 268. More revealingly, [`forget`](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/surface.c#L510-L527) prepares memory for the CPU to read pixels drawn by the GPU. [`surface_hold`](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/surface.c#L1054-L1075) goes the other way, preparing CPU-written memory for a GPU reader. The remaining caller, [`forget_below`](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/kernel/surface.c#L664-L678), finds GPU-drawn regions under a rectangle and invokes `forget` for each. The profile identifies a change in the direction of the work. These are counts of observations, so they do not tell us whether the new caller made more calls or made longer calls.

Try a second check. The script splits the all-CPU recording at the midpoint of CPU 0’s time interval. The two halves give 43 of 467 and 51 of 458, or 9.21% and 11.14%. In both halves `surface_hold` remains the largest recorded caller of the flush, accounting for 30 of the first 43 and 40 of the last 51. Those results justify investigating that path. They leave the exact share uncertain, and both halves were collected with the same sampling period.

A practical first experiment is to count requested bytes and calls by direction, relate them to completed pictures and check which bytes the producer writes. One of the two thumbnail applications offers a test case. [Pattern’s painting loop](https://github.com/wesen/2026-12-24--f12-os/blob/987a4dde5f8d67e0d6e6f6eb2bc67efe552f326f/book/kern/devloop/user/pattern/main.c#L98-L117) writes every pixel each time it paints, even when many pixels keep their old colour. Tracking regions written would still cover the whole picture. A small visible change alone cannot justify skipping flushes. For a producer that writes a small region, first establish how it identifies every write to the specific storage slot the GPU will read. That is the evidence needed before changing the loop with the 69 samples.

For the original implementation accounts, see [[PROJECT REPORT - F12-OS - Where the processor was when the counter overflowed]], [[PROJECT REPORT - F12-OS - Which callers were running when the counter overflowed]] and [[PROJECT REPORT - F12-OS - When reusing the drawing saved no work]].
