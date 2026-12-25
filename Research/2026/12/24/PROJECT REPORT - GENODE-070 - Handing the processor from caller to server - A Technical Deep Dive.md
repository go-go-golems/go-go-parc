---
title: "Handing the processor from caller to server"
aliases: ["gcap handover", "Patching the Linux scheduler for calls", "GENODE-070"]
tags: [article, project, linux, genode, kernel, scheduler, ipc, measurement]
type: article
status: active
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-069, GENODE-070]
---

# Handing the processor from caller to server

Genode builds a system from many small programs that call each other. A program sends a request, sleeps until the answer arrives, and continues. While it sleeps, the called program works. Only one of the two can make progress at any moment, so one processor is enough for both.

Linux does not know that. It treats the called program as one more task that has become ready, and often starts it on another processor. In our virtual machine this made a call two and a half times as slow. This report describes how we changed the Linux kernel so that a call stays on its processor, why half of the change was removed again, and why most of the gain disappears on a real computer.

> [!summary]
> - **Exporting one existing kernel function is sufficient.** A call that Linux may place freely takes 2.4 µs instead of 6.0 µs in the virtual machine.
> - **Preferring the called program as the next one made calls 10 % slower.** With several callers it cannot improve the average, and a short calculation would have shown this in advance.
> - **Most of the gain is caused by the virtual machine.** It makes a call between two processors 1.8 to 2.7 times as slow, and hardly affects a call on one. On real hardware the result depends on the computer, and this kernel has not been started there.
> - **A profile found a larger mistake in our own module.** It allocated and released memory for each call without need.
> - **The price is 8 to 14 % fewer calls** when six programs call a server that does nothing. This misses one of the criteria that we had set before.

## 1. One call, two switches

The module `gcap` gives Linux processes capabilities and calls. A **capability** is a number that refers to an object of another program and is the permission to call it. The previous report, [[PROJECT REPORT - GENODE-069 - Capabilities and calls in a Linux kernel module - A Technical Deep Dive|Capabilities and calls in a Linux kernel module]], describes how it works. Two operations are needed here:

- `CALL` sends a request to an object, sleeps, and returns with the answer.
- `SERVE` answers a request, sleeps until the next one arrives, and returns with it.

Suppose that a program *Tasks* calls a program *Store*. If both use processor 0 and nobody else does, this happens:

```
time   processor 0
 |     Tasks    CALL: copy the request into the kernel
 |              wake Store
 |              sleep
 |     ------   switch to Store
 |     Store    SERVE returns with the request
 |              ... work ...
 |              SERVE: copy the answer into the kernel
 |              wake Tasks
 |              sleep
 |     ------   switch to Tasks
 v     Tasks    CALL returns with the answer
```

The call needs two system calls and two switches between processes. Separate processes cannot do with less, unless one of them watches memory all the time and occupies a processor.

## 2. Where Linux puts the called program

A sleeping task becomes ready through the function `try_to_wake_up()`. It chooses a processor, puts the task into the queue of that processor, and decides whether the task interrupts what is running there.

The choice of the processor is made for independent tasks. The scheduler looks for an idle processor that shares a cache with the present one, because then both tasks can run at the same time. On a desktop, there nearly always is an idle processor. For a call, the result is this:

```mermaid
sequenceDiagram
  participant A as processor 0
  participant B as processor 2
  Note over A: Tasks sends the request
  A->>B: interrupt: wake up, run Store
  Note over A: idle
  Note over B: Store works
  B->>A: interrupt: wake up, run Tasks
  Note over B: idle
  Note over A: Tasks has the answer
```

Two processors take part, and never at the same time. Each call contains two interrupts to a processor that sleeps.

Before this work, `gcap` already used `__wake_up_sync_key()`, which tells the scheduler that the waker is about to sleep. That is only a hint. The scheduler considers it when it compares two processors, and still looks for an idle one afterwards.

## 3. The change to the kernel

Linux contains a stronger function. `__wake_up_on_current_cpu()` wakes a task on the processor of the waker, if the task is permitted to run there. It was added for `seccomp`, where one process examines the system calls of another and the same problem occurs. Modules cannot use it, because it is not exported. The change is therefore small:

```diff
--- a/kernel/sched/wait.c
+++ b/kernel/sched/wait.c
 	__wake_up_common_lock(wq_head, mode, 1, WF_CURRENT_CPU, key);
 }
+EXPORT_SYMBOL_GPL(__wake_up_on_current_cpu);
```

A second line in a header file lets the module recognize the patched kernel. On other kernels it uses the hint as before.

The function makes a silent demand: the waker must really sleep. If it continues to work, the woken task waits behind it although other processors are idle. In a `CALL`, this is always fulfilled, because the caller waits for the answer. In a `SERVE`, it depends on the queue:

```
SERVE(answer, wait):
    r.state = DONE
    if wait and the queue of requests is empty:
        wake the caller on this processor        # this server sleeps next
    else:
        wake the caller anywhere                 # this server continues
```

The condition matters. We removed it as an experiment and let six programs call one server. The system then completed 456,000 calls per second instead of 698,000.

## 4. A second idea that did not work

Staying on the processor does not mean being next there. If a third program calculates on processor 0, it may run between Tasks and Store. The scheduler has a way to express a preference: each queue has a field `next`, and the task in it is chosen first, provided that it has not used more than its fair share. We wrote a second patch of 38 lines that sets this field for a called program.

It did what it was written for. We ran four pairs of caller and server on one processor and counted how often the called server was the next task. The share rose from 19 % to 67 %. The calls did not become faster:

| Situation | On this processor | And preferred as next |
|---|---|---|
| One pair on one processor | 2.41 µs | 2.67 µs |
| One pair, placed freely | 2.41 µs | 2.66 µs |
| Four pairs on one processor, median | 10.9 µs | 15.0 µs |
| Four pairs on one processor, calls per second | 321,000 | 329,000 |

With one pair there is nobody else to be preferred to. The additional work costs 10 %, and we have not examined which part of it does.

The case with four pairs is more instructive. Each caller starts its next call as soon as the previous one is answered, so there are always four open calls. If a system with four open calls completes 325,000 of them per second, the average call takes

```
4 calls / 325,000 calls per second = 12 µs
```

This relation between the number of open requests, the rate and the average time is called **Little's law**. It holds for every order in which the calls are processed. A preference makes some calls faster and others slower. Only less work per call can lower the average. We should have done this calculation before writing the patch. It is kept as an experiment and is not part of the result.

## 5. What the profile showed

If only less work helps, the question is where the work is. A small program samples which kernel function a processor executes while two programs call each other. The result for our module was unexpected. **43 % of the time was spent on allocating and releasing memory**, in functions such as `__slab_free` and `radix_tree_node_ctor`.

The source was the table of accepted calls. When a server accepts a request, it receives a number, called the **token**, with which it answers later. We stored the open tokens in an `xarray`, the usual structure of Linux for tables with numbers. It allocates memory for its first entry and releases it when the last entry is removed. Most servers have one open call at a time. The table therefore became empty after each call, and was built again for the next one.

The requests are now linked into a hash table with 64 chains. The links are fields of the request itself, so nothing has to be allocated:

```c
struct request {
    ...
    struct hlist_node accepted;  /* in the table of accepted calls */
    u32 token;
};
```

One detail needs care. As soon as a request is in the table, another thread of the server may guess its token, answer it, and thereby release it. The function that inserts the request returns the token, and its caller does not touch the request any more.

| One processor | Median | 99 % of the calls take at most |
|---|---|---|
| Before | 2.67 µs | 4.2 to 4.4 µs |
| After | 2.42 µs | 2.6 to 3.1 µs |

The remaining time is spread widely. The run queue takes 30 %, the switch of the processes 28 %, and the module itself 13 %. Small kernels such as seL4 switch to the called program without using the run queue at all. In Linux this could save the 30 % at most, and it would replace about ten functions that also keep statistics and control groups correct. We decided against it.

## 6. A thread that could not be ended

The most important repair of this work is not about speed. A caller waited in a state in which only a signal that ends the whole process can interrupt it. Genode ends a single thread differently. It sends signal 32 to the thread until the thread does not exist any more, and a handler in the thread ends it. If the thread waits in a call, the handler never runs, and Genode waits forever.

A test reproduced this. Of 100 threads that waited in a call, none could be ended.

The wait must therefore end with any signal. Then the request needs an answer to a new question. It has been sent, and the server may be working on it. Repeating it would execute it twice. Forgetting it would lose the answer. The kernel now keeps it and gives its number to the caller:

```
first CALL:    pending = 0        send the request, wait
               a signal arrives:  keep the request, pending = 5, return EINTR
               the handler runs, and may end the thread here
second CALL:   pending = 5        find the request, continue to wait
```

Three rules complete this. Only the thread that made the call can continue it. If the thread has ended, its request is released when another call is interrupted or when the session is closed. If the process is being killed, the request is released immediately.

Afterwards, 100 of 100 threads could be ended. In a second test, a signal arrived every 150 µs during 1,500 calls. Depending on the run there were 750 to 3,000 interruptions, and the server received each request once and in order.

### Planted mistakes

A test that passes is only useful if it would fail otherwise. We planted nine mistakes in the module and ran the tests with each of them. One mistake was not found: the kept requests were not released at the end of a session. In the test, later interruptions had always released them earlier. The test now ends one more thread as its last action, and the kernel reports the objects that remain. Another planted "mistake" from the previous report passed because the new way of waiting had made it correct. Planted mistakes have to be checked again when the design changes.

## 7. A result that depends on where it is measured

The first measurements were made on a laptop with other programs running. They varied by a factor of two. The benchmark contains a situation that does not use our module at all, two processes that yield the processor to each other. When its time doubled as well, it was clear that the computer had changed and not the module. We moved the virtual machine to a computer without other load. The variation there was 1 to 2 %, and the 10 % loss of section 4 became visible for the first time.

On this computer, one pair behaves as follows:

| One caller, one server | Before | With the patch |
|---|---|---|
| Placed freely, nothing else runs | 6.0 µs | 2.4 µs |
| Each processor also calculates, 99 % of the calls | 6.0 µs | 2.9 µs |
| The server works for 50 µs | 56.1 µs | 52.5 µs |

These are times in a virtual machine. To find out what they mean for a real computer, we used two programs that call each other through shared memory. They need no module and run everywhere. On the hardware of the same computer the order was reversed: **7.0 µs on one processor and 5.5 µs on two.**

The first explanation was plausible. Some protections against flaws of processors clear the branch prediction whenever the kernel switches between processes. We started the virtual machine with this protection, and it showed 7.4 µs and 6.0 µs, almost the numbers of the hardware. The explanation was wrong. If the hardware did this, a switch between two processes would be much slower than one between two threads of a process. The difference was only 0.2 µs.

The decisive experiment was to start the kernel of that computer as a virtual machine on the same processor:

| Kernel | Runs | One processor | Two processors |
|---|---|---|---|
| Ubuntu 6.5 | on hardware | 7.0 µs | **5.5 µs** |
| Ubuntu 6.5 | in a virtual machine | 6.4 µs | **14.8 µs** |
| Ours, 6.18, same protections | in a virtual machine | 4.1 µs | 7.6 µs |
| Laptop with other load, Ubuntu 6.8 | on hardware | 5.0 µs | 7.7 µs |

The first two lines differ only in the virtual machine. The time on one processor hardly changes. The time on two processors nearly triples, because the host takes part in waking a processor. This separates the numbers of this work into two groups:

- Times on one processor can be transferred to real hardware. The improvement of section 5 belongs to this group.
- Times on two processors cannot. The step from 6.0 to 2.4 µs belongs to this group.

On the laptop, one processor is also the better choice on hardware, by about a third. On the other computer, with its present kernel, it is not. What our kernel does on real hardware is unknown until somebody starts it there.

## 8. The balance

Before the implementation, we wrote down five criteria. Three were met and two were missed.

| Criterion | Result |
|---|---|
| A free call takes at most 1.3 times the time on one processor | Met, 0.98 times |
| With load, no value becomes worse | Missed. With eight pairs on four processors, the slowest 1 % of the calls take 33 to 47 µs instead of 24 to 32 µs |
| The share of calculating programs changes by less than 5 percentage points | Met, at most 1.5 |
| Six callers and one server lose less than 5 % of their calls | Missed, 8 to 14 % |
| The debugging kernel reports nothing | Met |

The losses have one cause. Six callers and a server can use several processors at once, since one program prepares a request while another one is served. Keeping them together removes a part of this. The effect is only visible if the server does almost nothing. With 10 µs of work for each call, both variants complete 85,000 calls per second.

We keep the small patch. The behaviour can be changed while the system runs, through `/sys/module/gcap/parameters/handover`.

## 9. Corrections to the previous report

The report on GENODE-069 contains three statements that are not correct:

- **"No design of messages can avoid" the cost of two processors.** The benchmark had tied the two processes to two processors. Without this restriction, the kernel can keep them on one. In addition, a large part of the cost of 4 µs is caused by the virtual machine.
- **Callers wait in the state `TASK_KILLABLE`.** The report presents this as a solution. It makes Genode wait forever when it ends a thread, as section 6 describes.
- **CapRPC and the guide are attributed to another author.** They come from our own project.

## 10. Rules worth keeping

- **Look for an existing function before writing one.** The kernel had solved this problem for `seccomp`. Two lines did more than 38.
- **Calculate the average before changing an order.** With a fixed number of open requests, only the work per request matters.
- **Include a measurement that cannot depend on the change.** It shows when the computer has changed instead.
- **Test an explanation, even if its numbers fit.** Ours fitted within 10 % and was wrong.
- **Do not transfer times that contain an interrupt to another processor from a virtual machine to hardware.**
- **Write down the criteria first, and report the missed ones.**

## Where to find it

All paths are relative to `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/24/`, on the branch `genode-069-kernel-rpc`.

| What | Where |
|---|---|
| Guide for newcomers, with all results | `GENODE-070…/design-doc/01-handing-the-processor-from-caller-to-server.md` |
| Diary, with everything that failed | `GENODE-070…/reference/01-implementation-diary.md` |
| The patch, and the experiment | `GENODE-070…/sources/kernel-patches/` |
| Benchmark and its evaluation | `GENODE-070…/scripts/02-handover.c`, `04-read-handover.py` |
| Profile | `GENODE-070…/scripts/05-profile.c` |
| Comparison of kernels and hardware | `GENODE-070…/scripts/08-switch.c`, `10-kernels-on-host.sh` |
| The module and its tests | `GENODE-069…/sources/gcap/gcap.c`, `GENODE-069…/scripts/07-gcap.c` |

### Open

- Start the patched kernel on a real computer and compare `handover=0` with `handover=1`.
- Let Genode use the module. It does not do so yet, and this matters more for the desktop than another microsecond.

### Related notes

- [[PROJECT REPORT - GENODE-069 - Capabilities and calls in a Linux kernel module - A Technical Deep Dive]]
- [[PROJECT REPORT - GENODE - Moving a browser desktop from Genode to Linux - A Technical Deep Dive]]
