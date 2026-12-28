---
title: "F12-OS - Who may start a waiting thread"
aliases: [F12-SMP-RUNQUEUE]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who may start a waiting thread?

The Framework Laptop 12 can run two browser helpers on different logical processors. If one finishes early, the other may still have work waiting. What would it take to let the idle processor execute that work?

In generation 52 of Glimmung the scheduler moved 76,043 waiting assignments in a four-second stress test. The mean delay before CPU0 resumed a returned thread increased. These observations describe different parts of execution. Following a single thread through a transfer explains why one result does not predict the other.

## What a processor receives

A program has an address space and one or more threads. Each thread has its own saved registers and kernel stack. A logical processor executes a single instruction stream at a time. On this machine some physical cores have two such processors. We attach a run queue, a collection of threads ready for execution, to each eligible secondary logical processor.

Processor zero, called CPU0 in the code, handles most kernel services and owns the table of threads. At a point where a user thread can safely resume on a different processor, the scheduler checks its program's placement rule and the available processors. It can then mark the thread AWAY, prepare storage for local page faults and offer its saved execution state to a worker. The worker can resume from that state. All of this occurs before the application executes another user instruction.

Some system calls can complete on the worker itself. Other calls require CPU0. To return, the worker switches to its own scheduler stack, saves state and leaves the program's address space. Only then can it mark the assignment returned. CPU0 collects it, charges its execution time and accounts for the pages it used. CPU0 may still have to resume the thread before it can complete the call.

A queue entry therefore has a longer lifetime than the time the thread spends waiting for the processor. It remains occupied while the worker runs and until CPU0 collects the result.

| Assignment phase | Who can act |
|---|---|
| Waiting | Worker or CPU0 can claim the publication |
| Claimed | The successful claimant decides its next step |
| Running | Only the worker may execute the saved state |
| Returned | CPU0 may collect the result |
| Collected | CPU0 can reuse the slot |

## Why the old pair needed a new state

Generation 51 had two slots per worker. A could run while B waited. When A returned, the worker could start B even if CPU0 had yet to collect A. Once CPU0 offered work, only that worker could execute it. Alternating between two slots was sufficient for local selection.

Generation 52 uses three entries per worker. The standard storm workload creates six helper threads. With two eligible secondary processors, three entries per processor can accommodate all six helpers. This establishes a useful experimental size. It leaves open which queue depth is best for a particular browser workload.

Consider this possible state. Letters identify threads and numbers identify publications of a waiting thread.

```text
CPU2     A running       B waiting 16       C waiting 17
CPU3     D returned      free               free

CPU0 collects D and successfully withdraws publication 17

CPU2     A running       B waiting 16       free
CPU3     C waiting 18    free               free
```

The newer assignment moves while B keeps its earlier place. CPU0 changes the destination recorded in C and gives the same thread to CPU3. The thread keeps its original scheduling deadline and its private pages. CPU0 will eventually retire those pages once.

The old protocol lacked a way to distinguish an assignment that CPU2 had already selected from one that could still move. A zero start timestamp would be inconclusive. CPU2 could have selected C and then paused before writing the timestamp.

## The decision that permits movement

The publication word in `book/kern/devloop/kernel/seat.h` describes an entry. The first three values have fixed meanings. Higher values are sequence numbers allocated by CPU0.

| Word | Meaning | Possible next operation |
|---:|---|---|
| 0 | Empty | CPU0 publishes a new sequence number |
| 1 | Claimed | The winner executes, cancels or moves the thread |
| 2 | Returned | CPU0 collects and clears the slot |
| Above 2 | Waiting | Worker or CPU0 attempts a claim |

A compare-and-exchange compares a memory location with an expected value and writes a replacement only on equality. The comparison and conditional write constitute one atomic operation. Here both sides attempt to replace 17 with 1. Only one succeeds.

If CPU2 wins, CPU0 cannot move the thread. CPU2 resumes C or responds to a recall. If CPU0 wins, it withdraws C. CPU2 cannot start it. The worker reads the payload only after its claim succeeds. CPU0 publishes with release ordering after filling the fields. The successful acquiring comparison makes those earlier writes visible.

Why keep the number? Suppose CPU2 sees 17, then CPU0 moves C and publishes E in the same slot with number 19. A comparison against a single waiting bit would succeed even though CPU2 selected a different publication. The expected value 17 now fails. The worker scans the queue again.

Read each row as a step, from top to bottom. The cases start from the same waiting publication.

| CPU2 | CPU0 |
|---|---|
| Reads 17 and chooses C | Observes 17 |
| Has not attempted the claim | Changes 17 to 1, moves C, reuses the slot for 19 |
| Fails to change 17 to 1 and scans again | Leaves 19 available |

| CPU2 | CPU0 |
|---|---|
| Reads 17 and chooses C | Observes 17 |
| Changes 17 to 1 before storing its start time | Fails to change 17 to 1 |
| May begin execution | Abandons the move |

If CPU0 needs C back for shutdown, losing this race requires sending a recall and waiting for the return. A failed load-balancing attempt alone does not require a recall.

The host test in `host/seattest.c` forces a stale selection after reuse and checks the reverse case where withdrawal follows a successful worker claim. In a separate concurrent part it completed 1,000,001 handovers including 37,002 inter-queue transfers. It also simulated 32,296 mapping replacements and 5,328 recalls. No checks failed. This tests the production handoff operations with host threads. The simulation of translations cannot validate the laptop's hardware translation caches.

## Where scheduling remains central

Each worker calls `seat_next` to claim the oldest waiting publication it observes. CPU0 checks for idle workers during `spread_turn` in `kernel/spread.c`. When another queue has more than one live assignment, `steal_for` attempts to move its newest waiting publication. The current implementation performs this work stealing on behalf of the idle processor.

Direct peer migration would require a protocol for changing the owner in the thread table while CPU0 removes mappings, stops a processor or terminates a program. Keeping those operations on CPU0 gives them a common execution order. It also means redistribution can be delayed while CPU0 handles other work.

A program can lose access to a memory page even while one of its threads is waiting. The kernel must account for that thread becoming active during the change. For the translation invalidation protocol, both waiting and claimed entries count as assigned. CPU0 waits for an acknowledgement or the return of the relevant assignment. On entry a worker also checks the address-space generation before using cached translations. These rules are why changing the ownership word required checking the memory path.

## Read the measurements separately

The test used the same storm seed, four-second duration and large-processor placement in generations 51 and 52. Both trials followed the Noise playback measurements with GPU mode closed. One run allowed a single secondary, then a second run allowed two. Each row below aggregates all eligible processors in that run.

| Generation | Workers | Fresh grants | Starts beside an uncollected result | Third-slot admissions | Transfers | Mean CPU0 resume wait |
|---|---:|---:|---:|---:|---:|---:|
| 51 | 1 | 180,841 | 120,138 | — | — | 9.19 µs |
| 52 | 1 | 227,484 | 160,080 | 59,478 | 0 | 9.17 µs |
| 51 | 2 | 389,045 | 161,633 | — | — | 7.67 µs |
| 52 | 2 | 555,968 | 214,094 | 47,691 | 76,043 | 9.17 µs |

The first check is conservation of assignments. Add the two processors’ returns for central calls, faults and recalls. In generation 52 they sum to the fresh grants. A transfer changes the destination without creating an extra grant. The exercise below shows how to reproduce that calculation.

The entries come from differences between snapshots of `bench.spread().seats`. The field `deep` counts publication beside two live entries. The receiving CPU increments `steals` for an inter-queue transfer. The program's threads and the eligible processors are different populations. All six helpers compete even in the single-secondary trial.

A start beside an uncollected result increments `localNext`. With two secondaries this increased from 161,633 to 214,094. Dividing by fresh grants reverses the direction, from 41.5% to 38.5%. This ratio describes the frequency of that particular observation per grant. A worker can also choose its successor just after CPU0 has collected a result.

The mean resume wait divides the sum of waitNs by the sum of resumed. It begins when the assignment finishes on a secondary and ends when CPU0 resumes that thread. The system completed a different mix of operations in each run. The program recorded 578,305 calls in generation 51 and 605,863 in generation 52 with two secondaries. These trials do not isolate the cost of stealing because both capacity and redistribution changed together.

## Playback and startup

In Noise, with the entire browser eligible on two large processors, the three consecutive Sleep intervals took 20.670, 20.547 and 19.593 ms per visible reply in generation 51. In generation 52 the corresponding times were 19.334, 18.983 and 17.843 ms. The middle interval of each sequence also enabled an earlier check for a display reply. Each matched decrease exceeds the project's 1 ms threshold. The third interval in each sequence also improved over the first with the same display setting. A repeated, interleaved comparison would be needed to separate a scheduler effect from changes over time.

During each six-second interval the audio stream's missed count stayed constant. At the first sample it was already 53 in generation 51 and 16,944 in generation 52. A zero change after sampling starts says nothing about startup quality. The cause of that difference is outside the measured windows. The follow-up in F12-FRAME-SCHED captured misses even before starting Sleep. Examine the gpu and play samples in notes/hw-runs/2026-12-28-frame-sched-control.txt before attributing the first count to a run queue.

## Check a conservation rule

Start in the repository root, at implementation commit 2531afe and hardware evidence commit 632ed6e.

```sh
ticket=$(echo ttmp/2026/12/28/F12-SMP-RUNQUEUE--*)
logs=notes/hw-runs/2026-12-28
python3 "$ticket/scripts/04-compare.py" \
    "$logs-frame-sched-two-slot.txt" "$logs-runqueue.txt"
```

For the two-secondary run in generation 52, add the returns for central calls, page faults and recalls. The counts are 475,660, 57,986 and 22,322. Their sum is 555,968, exactly the number of fresh grants. Adding the 76,043 transfers would count some assignments twice. The equality checks aggregate accounting across the measured interval. It cannot establish that each individual stack was used correctly. That separate property is what the atomic claim protocol and the host's per-thread state checks address.
