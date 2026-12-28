---
title: "F12-OS - How a secondary processor chooses its next thread"
aliases: ["F12-SMP-SCHED"]
tags: [project, glimmung, scheduling, concurrency]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a secondary processor chooses its next thread

On the Framework Laptop 12, CPU2 selected a new thread 140,398 times in four seconds while the previous thread was still waiting for CPU0 to collect it. The count answers an architectural question. Can a processor start its next user thread independently when another processor still owns the kernel operation requested by the last thread?

Glimmung is an experimental operating system. Its development kernel, devloop, began with a single processor modifying shared kernel state. CPU0 still manages shared lists of ready and sleeping threads, handles communication between programs and makes placement decisions. Secondary processors run user code and a restricted set of kernel operations, including calls that read a thread's identity. A thread that needs a shared operation has to return to CPU0.

Consider two threads. A wants to send a message. B has work to do with data already in memory. If B can run only after CPU0 takes charge of A, time spent waiting for CPU0 also delays B. Yet B's next instruction has no dependency on A's message. This chapter follows the change that lets CPU2 start B when the scheduler has already approved its execution.

## What changes hands

The state that lets a thread continue includes a saved instruction position, registers, a kernel stack and an address space. In devloop, `struct proc` describes a thread, and its `lead` identifies the program to which it belongs. CPU0 can give another processor permission to run that thread. Publishing this permission is a **grant**. A small shared structure called a **seat** records which thread the grant covers. Each seat has an atomic state word.

| State | Who acts next | Action |
|---|---|---|
| EMPTY | CPU0 | Prepare the thread and publish GIVEN. |
| GIVEN | Secondary | Run or return the grant, then publish BACK. |
| BACK | CPU0 | Collect the result and restore EMPTY. |

The processor publishing GIVEN or BACK uses a release store. CPU0 alone reuses an EMPTY seat, so its reset can use a relaxed store. The processor that observes it uses an acquire load. That pair makes writes before publication visible to the observer. For example, the worker has to finish writing its reason for returning before CPU0 reads that reason. The ordering is local to the seat. It gives no permission to modify a different thread's list membership.

With one seat, a secondary cannot receive another grant until CPU0 has processed BACK. Two seats are the smallest number that lets one returned thread coexist with a runnable one. The additional storage also limits how much work can be assigned ahead of execution. Longer queues would require decisions about moving work out of a busy processor's queue when another becomes idle. The experiment did not need that policy.

## A schedule that was previously impossible

In `kernel/spread.c`, CPU0 looks for spare capacity on processors allowed by the program's placement policy. It prefers idle processors and can reuse a thread's previous processor among equal candidates. With only CPU2 available, a second eligible thread can occupy its second seat. Ordinary thread grants use both seats. Guest execution retains a single grant.

```text
Event                                   CPU2 seat 0     CPU2 seat 1
CPU0 grants A                           GIVEN A         EMPTY
CPU2 resumes A                          GIVEN A         EMPTY
CPU0 grants B                           GIVEN A         GIVEN B
A requests a central operation
CPU2 saves A and returns it             BACK A          GIVEN B
CPU2 accepts B and restores its state   BACK A          GIVEN B
CPU0 collects A                         EMPTY           GIVEN B
CPU0 services A while CPU2 runs B
```

BACK A means that CPU0 now owns A. B remains under CPU2’s control throughout the last three rows. The last line is one possible overlap. CPU0 could collect A earlier. The scheduler makes overlap possible, and the counters below test a specific ordering at the point of selection.

`runner` starts its next search at the opposite seat after every selection. If just one seat is ready, the search can still choose it. This alternating order prevents one repeatedly replenished slot from always winning the first check when both are ready. It says nothing about the fairness of CPU0's upstream choice of which threads to grant.

CPU0 can request the return of a thread by setting a flag and sending an interrupt. This request is a **recall**. For an already running thread the interrupt prompts a return. If CPU2 notices the flag before dispatch, it can return the grant without ever entering user mode.

```text
repeat while the processor participates
    wait until either seat is GIVEN or shutdown is requested
    if shutting down, leave the loop
    choose a GIVEN seat, checking the preferred one first
    prefer the opposite seat next time
    if a recall is already pending
        return the grant unused and notify CPU0
        continue
    record whether the other seat is BACK
    install this thread's state and resume it
    on return, save its state and switch to kernel memory
    publish BACK and notify CPU0
```

Preparing a grant and entering a thread now happen at different times. CPU0 calls `range_prepare` before publication to reserve memory for supported local page faults. The secondary calls `proc_given` at dispatch. Calling it at grant time could update processor-specific timing state while A still runs. CPU0 recovers the per-thread reserve through `range_retire` during collection, including for a grant returned unused.

## How a waiting receiver becomes eligible

Suppose a service is blocked waiting for a message. When a sender delivers it, `msg_arrived` in `kernel/ucall.c` can call `proc_wake`. CPU0 makes the receiver ready, records that it has resumed after sleep, and completes the kernel work needed to continue the sleeping call. When the thread can return to user mode, `proc_door` marks this case with `DOOR_WAKE`. Timers can produce the same mark. A count of these starts therefore combines several sources of work.

A newly awakened receiver might be assigned beside a long calculation. Waiting for the calculation's next shared call could make the receiver arbitrarily late. If CPU0 sees the other thread already running, it requests its return by interrupt when granting the awakened thread. Ordinary waiting grants use the existing one-millisecond turn interval. Sometimes CPU0 publishes two grants before observing either start. It cannot yet tell which thread will wait. If it went to sleep indefinitely, the first thread might run without a timely recall. CPU0 therefore schedules another check within a turn when calculating its next wake deadline. These checks determine when to request a return. Interrupt handling and scheduler latency still affect the time of actual execution.

There is a different problem if the processor is idle. Watching only the first seat would let a second-seat publication go unnoticed. In `wait_for_one`, the processor sets up monitoring of a common notification word, then examines both seats before sleeping. The producer updates that word after publication when monitored waiting is in use. The interrupt-based alternative uses the processor's halt instruction. A notification prompts another check of the state words.

## Removing a mapping while B waits

A virtual address can refer to a physical page through a translation cached by a processor. The processor can retain translations tagged with a program identifier, called a PCID on x86, across address-space switches. If CPU0 removes a page while B waits, the previous mapping must be unusable before another program receives the physical page.

In `spread_forget`, CPU0 advances the address space's generation, a version number used to detect cached translations from an earlier mapping. It examines both seats on each participating processor and records requests for the affected program. One notification can cover both seats.

- If A is executing in the affected address space, the interrupt handler processes the request through `seat_heard` and `pcid_forget`. CPU0 waits for the required invalidation or return.
- If B is waiting while another address space runs, the generation check in `pcid_cr3` matters when B is installed. Acknowledging a request while B is inactive cannot by itself establish that cached translations are current.
- If A has already returned, it switched to the kernel address space before publishing BACK. Any later dispatch must still respect the generation.

Stopping a program has a related requirement. `spread_fetch` requests the return of all matching slots before waiting for collection. An interrupt can arrive while A runs even though B is the intended target. The worker checks the recall flag again on selection and can return B with zero time charged. Omitting the second seat from this search would leave a pending right to execute a program being dismantled.

## Reading the laptop results

The generation 46 experiment in ticket F12-SMP-SCHED used `scripts/01-live.py`. It restricted the test to large cores, excluded the browser from secondary placement, allowed the threads test and restored the previous configuration afterward. For each limit on secondary processors it warmed the workers, read `bench.spread()` before and after each workload and subtracted the cumulative per-processor counters. CPU0 remained available throughout.

The storm workload used six workers for four seconds with seed 7. The beside workload paired a thread doing approximately ten milliseconds of work every twenty milliseconds with another requesting a wake three milliseconds after each sleep begins. It ran for one second. Both workloads exited successfully for each placement.

| Workload | Secondary limit | CPU | Grants | queued | localNext | wakeStarts | Recalls |
|---|---:|---:|---:|---:|---:|---:|---:|
| storm | 1 | 2 | 208,014 | 140,238 | 140,398 | 10,973 | 6,759 |
| storm | 2 | 2 | 245,526 | 105,520 | 110,929 | 16,630 | 7,233 |
| storm | 2 | 3 | 251,393 | 108,130 | 111,223 | 17,148 | 7,490 |
| beside | 1 | 2 | 533 | 166 | 161 | 362 | 161 |
| beside | 2 | 2 | 57 | 0 | 0 | 50 | 0 |
| beside | 2 | 3 | 316 | 0 | 0 | 313 | 0 |

Both configurations used two seats per secondary. The experiment varied processor availability. A comparison against a single seat remains future work.

The counter `queued` records CPU0 observing the other seat GIVEN at grant time. The counter `localNext` records the secondary observing the other seat BACK after accepting a grant, just before restoring the selected thread. Their difference in the first row puzzled me until I moved one event at a time in the trace.

1. Delay B's grant until after A returns, then let B start before CPU0 collects A. Only `localNext` increases.
2. Grant B while A runs, then let CPU0 collect A before B starts. Only `queued` increases.

The difference of 160 is a net difference between two observations. Recovering the number of grants that satisfy both conditions would require matching individual events.

The timer case helps interpret a zero. With two secondary processors, 50 starts after sleep occurred on CPU2 and 313 on CPU3. The scheduler could place the two threads separately. No second-seat grants were observed and no recalls were counted. This observation is consistent with the idle-first rule.

## How to check the result

The host test in `host/seattest.c` deliberately withholds collection until both grants execute. Its concurrent stress run recorded 1,000,003 handovers, 78,589 simulated page removals and 16,297 recalls with zero mistakes. The command `tools/far.sh sim spread` exercised the integrated kernel, including local calls, memory revocation and transfer to the next kernel. All 61 checks passed. The ticket stores both transcripts in `sources/host.txt` and `sources/sim.txt`.

Read commit `9489681` with the paths above relative to `book/kern/devloop`. The raw hardware log is `notes/hw-runs/2026-12-28-smp-sched.txt` at the repository root. After that run, commit `286a8ec` made concurrent timestamp samples atomic and aligned the displayed program name with the sampled running thread.

We now have evidence for independent selection of already approved work. CPU0 still admits threads and handles shared message state. More grants can mean more interruptions per unit of useful work. The next performance experiment should fix the amount of application work and the set of processors, vary only the number of seats, and record completion time and wake latency. The current counts alone establish neither a speedup nor a reduction in energy.
