---
title: "F12-OS - When forty thousand notifications wake a thread once"
aliases: [F12-SMP-IPC]
tags: [project, glimmung, kernel, scheduling, ipc]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When forty thousand notifications wake a thread once

A browser worker finishes a job while the main thread waits for something to do. The two threads share memory. The worker can put a result in an application queue, but it cannot tell from the contents of that queue whether the main thread is asleep in the kernel. What must the kernel remember so that the main thread eventually checks the queue?

This question matters to Glimmung, the operating system we run on a Framework Laptop 12. The main thread of a program is called its leader. Helpers can execute on other processors. Previously a helper asking to wake the leader returned to the first processor, CPU0, to execute the call. Our experiment moved the sending operation onto the processor already executing the helper. CPU0 continues to own the decision to make a sleeping thread runnable.

## Three different observations

On generation 49, two workers posted 20,000 times each. The counters recorded 40,000 local posts, 542 requests for interprocessor interrupts and one wake consumed by the leader. Each number describes a different part of the operation.

The test program maintains a counter in its own memory. Each worker increments the counter before invoking system call 1067, `UCALL_WAKE`. The kernel records whether the leader needs to check for work. It can combine multiple requests into one pending notification. An interprocessor interrupt, abbreviated IPI, prompts another processor to run its scheduler. A second sender can omit the interrupt if the first sender has already requested that action.

The leader waits until both workers have exited before checking the notification. This makes the expected result precise. The application counter should hold 40,000. The first empty wait should return promptly. A second empty wait should reach its deadline. Both waits return zero, so a test that checks only the return value cannot distinguish the two cases.

This operation is a one-bit message between threads of a program. Named messages between separate services in Glimmung have different requirements. They can carry text, name a destination, depend on caller permissions and request a reply. Their central implementation in `kernel/ucall.c` and `kernel/message.c` still owns those responsibilities. The wake path takes no destination pointer from its caller. The kernel already knows which leader owns the calling thread.

## Why we need three states to send one bit

Start with the browser's `win_wake` in `book/kern/devloop/user/browser/glimmung.cc`. It invokes `UCALL_WAKE` without a payload. Before this change CPU0 set the leader's flag and called `proc_wake` directly. When a worker on another processor raises the flag, CPU0 may still have a scheduling action to perform. A second sender needs to know whether that action has already been requested.

The implementation uses the existing `woken` field in the leader's process descriptor. CPU0 initializes the field before a program starts. During execution, the operations that replace its value are atomic exchanges. Each exchange publishes a new value and observes the preceding one as a single operation.

| Value | What an empty wait sees | Scheduling action outstanding |
|---|---|---|
| 0 | No wake | None |
| 1 | Consume a wake | None |
| 2 | Consume a wake | CPU0 should check the leader |

A secondary processor exchanges the field for 2. It requests an IPI unless the value it replaced was already 2. CPU0 can exchange 2 for 1 and process the scheduling request. The leader can also reach a wait before that happens. Its wait exchanges either value for zero and returns. An interrupt arriving late simply requests a further scheduling turn. It carries no pointer into a program that might since have exited.

Suppose CPU0 turns 2 into 1 and another post arrives before the leader consumes the wake. That post turns 1 back into 2 and triggers another interrupt. There is still only one pending bit from the point of view of the program. Each 1 to 2 transition requests another IPI, so 542 IPI requests can accompany one consumed wake. It also explains why the 542 interrupt requests are a measurement of one schedule. They are not a fixed batch size.

## Follow the sleep decision

The leader processes its wait in `kernel/ucall.c`. First it looks for a matching message. A message can satisfy this call while leaving the notification for the next empty wait. If there is no message, the kernel consumes a pending wake or checks the deadline. With neither present it puts the leader to sleep.

```text
CPU0 executing the leader           CPU2 executing a helper

find no matching message
exchange wake for 0, observe 0
                                   exchange wake for 2, observe 0
                                   send VEC_HOME interrupt
mark leader asleep                 return from wake
switch to scheduler
observe 2, change to 1
make the leader ready
resume the wait, consume 1
```

The interval between observing zero and sleeping deserves attention. If a scheduler could run in that interval, it might clear the scheduling request while the leader still appeared to be running. The leader could then sleep with a notification waiting. In Glimmung the wait body and the scheduling scan both execute on CPU0. Interrupts are disabled across the decision and the transition to the scheduler. The IPI handler only requests a scheduling turn. It cannot advance the pending state itself. Moving the wait body or scheduler scan to another CPU would require revisiting this reasoning.

The atomic exchanges use acquire and release ordering. This allows the receiver to observe writes published before a post, including when CPU0 has advanced the field through state 1. The application remains responsible for coordinating concurrent changes to its data structure.

## Why the idle path checks again

There is another interval after the scheduler scans the leader and before CPU0 decides to rest. Consider these seven operations from the ticket's `scripts/02-order.py`.

| Step | Event |
|---|---|
| C | The leader finds no wake and blocks |
| S | The scheduling scan finds no pending notification |
| A | One helper publishes state 2 |
| a | Its interrupt reaches CPU0 and finishes |
| D | CPU0 disables interrupts and computes its next deadline |
| B | The other helper publishes state 2 and observes 2 |
| b | The second helper omits its interrupt |

At D, the first interrupt has finished. The next post will generate no interrupt. If the deadline calculation ignores the pending state, an unrelated event may be needed to restart the scheduler. The fix is in `kernel/proc.c`. During the existing `procs_wake` scan, a pending notification forces an immediate turn. A post arriving after that check can still send an interrupt while CPU0 has interrupts disabled. It remains pending until the processor can receive it.

The three CPU0 operations are consume and block (C), scan the scheduler (S), and check the idle deadline (D). C includes the empty check and sleep transition in the preceding diagram because the scheduler cannot interleave with them. Helpers A and B each publish before deciding whether to interrupt (lowercase a and b). This gives three ordered sequences, CSD, Aa and Bb. Interleaving those sequences gives 7! divided by 3!, 2! and 2!, or 210 orders. Without the deadline check, 12 orders could leave the receiver asleep. With it, zero did. This is an explicit model of one race. It abstracts from unrelated interrupts, timeouts, execution costs and any defect elsewhere in the kernel. Dividing 12 by 210 would give no useful estimate of a laptop's failure probability.

## What the hardware actually did

The live test used the same program first with placement off and then with its helpers eligible for two large logical processors. The application maintains its own independent counter. The kernel records per-processor posts and interrupt requests in the place structures of spread.c. We computed the kernel deltas by subtracting the initial per-processor values reported by `bench.spread().seats` from the final values.

| Processor | localPosts | wakeIpis | Calls returned to CPU0 |
|---|---:|---:|---:|
| 2 | 20,000 | 259 | 1 |
| 3 | 20,000 | 283 | 1 |

The complete burst took 3,992 microseconds with placement off and 2,316 with it on. Timing includes starting and joining the workers, shared counter traffic and both processors' execution. With placement off the calls already ran on CPU0. This comparison changes parallelism as well as the route taken by each call. It cannot isolate the time saved by a single local call.

A separate generation 50 capture in Noise gave a useful qualification. The short trace recorded six local wake events. Every one identified thread 171 and leader 171. In this sample the leader was notifying itself. In each case the next return, fault or wake recorded on that processor was a return for a system call 0.412 to 19.699 microseconds later. Six self-wakes on one thread tell us nothing about the latency of a helper waking its leader. These are gaps between events. They do not measure wake latency. The experiment demonstrates that local notifications work, while leaving their effect on frame time unresolved.

## Repeat the checks

Start at commit 87d729c. In `book/kern/devloop/kernel`, follow `local_call` in proc.c to `spread_notify` in spread.c, then `wake_leader` and `proc_woken` in thread.c. Look at the two scans in proc.c together. The scheduling scan acts on a pending notification. The deadline scan ensures another turn will occur.

From the repository root, run the following checks against the stored evidence.

```sh
ticket=$(echo ttmp/2026/12/28/F12-SMP-IPC--*)
tools/careful.sh python3 "$ticket/scripts/02-order.py"
tools/careful.sh python3 "$ticket/scripts/04-posts.py" \
    notes/hw-runs/2026-12-28-trace-second.txt
```

Compare the output with `sources/order.txt` and `sources/posts.txt` in the ticket. The hardware burst is in `notes/hw-runs/2026-12-28-smp-ipc.txt`. Find the two rows whose counts changed. The measured 542 interrupt requests represent 1.355 percent of 40,000 posts. The next useful measurement is how often a real waiting receiver needs to run, and how long it waits after becoming runnable.
