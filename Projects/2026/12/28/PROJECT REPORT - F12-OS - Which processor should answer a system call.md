---
title: "F12-OS - Which processor should answer a system call"
aliases: [F12-SMP-KERNEL]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which processor should answer a system call?

Consider a thread running on processor 2 of a Framework Laptop 12.
It needs its program identifier. The identifier is an integer in
memory. Processor 2 can read it, and the thread already has to enter
the kernel on processor 2 to make the request. Why was processor 0
answering it?

In Glimmung the first processor originally ran almost all kernel
operations that changed program state. This let us write code that
could inspect a thread, change a queue or rearrange an address space
without competing with another kernel thread doing the same thing.
Other processors could run user instructions. When a thread needed
the kernel, its state returned to the first processor.

Our test machine can load a new kernel without a firmware reboot.
Each such replacement advances a generation number. Placement means
the choice of which programs and threads may run on secondary
processors. The browser is the program that paints the local
desktop, including the Noise music application. During playback
of the Sleep movement, JavaScript in the browser builds an animated
scene while a drawing service uses the GPU.

This design required frequent transfers. In the generation 44
browser experiment with the whole browser eligible for secondary
processors, 26,732 returns were attributed to system calls and
226,573 to exceptions during a Sleep playback interval. The larger
category deserves its own memory investigation. Here we study the
smaller one because a simple call gives us a way to test the
ownership rules before touching page tables.

On generation 46, two secondary processors answered 160,024 calls in
a four-worker test. We can derive the last 24 from the source and
check them against the laptop's counters. The work also shows why
putting operations on separate processors can increase the cost of
communication between threads.

## What changes when a thread enters the kernel?

The source paths below start at `book/kern/devloop` in the F12-OS
repository. Read `user/lib.h` first. Its getpid() wrapper uses call
number 39. The program places this number in the RAX register and
executes SYSCALL. The processor transfers control from ring 3, the
program's privilege level, to ring 0, where kernel code executes.
The processor number has not changed.

SYSCALL itself leaves the caller's stack pointer in place.
The assembly in `kernel/uentry.S` must now find two things. It
needs a safe stack on which to save registers and a way to identify
the calling thread. The instruction SWAPGS activates the kernel's
GS base. Through that register the assembly can address a private
record for this processor. It saves the user's stack pointer at
offset 16 and loads the current thread's kernel stack top at offset
8. These offsets are an agreement between the assembly and the
layout of `struct cpu` in `kernel/kernel.h`.

After saving the registers in a frame, assembly calls
`syscall_dispatch` in `kernel/proc.c`. The frame holds both the
request and the place for the result. A successful getpid writes
the program number to the saved RAX. The assembly can restore the
updated frame immediately if all required work has finished.

## Identifying a thread on a secondary processor

Suppose program 51 has started thread 73. On processor 2, call 39
must return 51. Glimmung's native UCALL_THREAD (1063) with entry address zero must return 73.
Both operations read a number from a thread record, and choosing
the wrong record can still give a plausible answer.

The variable `cur` identifies what CPU0 is executing. A request
from CPU2 must use `spread_here()` instead. It locates the assigned
thread of the active slot, called a seat. Each thread points to its
program's first thread, called the leader. Reading the caller's PID
gives 73. Following the leader pointer before reading the PID gives
51. Passing a nonzero entry to call 1063 requests creation of a new
thread. That operation still needs CPU0 to allocate a record and
change scheduling state.

```text
CPU2                           CPU0
running thread 73              running an unrelated program
  SYSCALL 39
  save frame
  spread_here() -> thread 73
  thread 73 -> leader 51
  saved RAX = 51
  return to thread 73          continues its own work
```

This example assumes that neither record can be reused before
the read. The seat protocol supplies that guarantee. CPU0 stores
the thread pointer and publishes GIVEN with release ordering.
The worker's acquire load makes the earlier writes visible to it.
When the worker has finished using the stack and registers, it
publishes BACK. CPU0 collects the seat before reusing the thread.
The exit path `finish` calls `spread_fetch` to wait for the
program's outstanding threads before freeing their records.

Imagine that teardown skipped this wait. The worker could obtain
the pointer to thread 73, be overtaken by CPU0 freeing the old
records, then read a newly assigned PID through exactly the same
pointer. With the wait, reusing a leader requires collecting its
worker first. Collecting the worker requires BACK. The worker
cannot publish BACK while still running the handler. That excludes
this sequence even if CPU0 initiates teardown at the very first
instruction of the call.

The ordering matters even on a processor with interrupts masked.
Masking an interrupt on CPU2 cannot prevent CPU0 from writing shared
memory. The agreement about who may write each record supplies
that protection.

## A setter makes the ordering visible

The FS base is a register value that a program can use to locate
data specific to this thread. Call 1060 changes the base. It has to
modify two values. The processor must use the new base immediately,
and the thread must retain that base across its next dispatch.
Changing only the live register would appear to work until the
thread moved. Changing only the saved record would leave the
current instructions reading from the old location.

Consider a recall arriving while the secondary processor executes
the setter. CPU0 records the request and sends an interrupt. A
normal system call has interrupts masked while updating the saved
FS base and the register. It can finish these bounded changes, then
allow delivery of the interrupt when returning to user code. CPU0
waits for BACK before treating the state as its own.

A global lock needs care here. If CPU0 held it while waiting for a
recall, and the worker waited for that lock to finish its system
call, neither could advance. Keeping the worker's operations
independent of CPU0 avoids this cycle. A global lock could work with
a different recall protocol.

The other setter, call 1079, saves an alternate stack top for the
program's system call handler. It checks the address limit and
16-byte alignment. Zero clears the alternate stack. The kernel
records an address without accessing the bytes at that address.
By contrast, a clock-reading call writes a result through a user
pointer. A missing mapping can fault during the copy.
The companion F12-SMP-MEMORY work handles a subset of user faults
locally. It does not grant the same privilege to kernel copies. We leave that
operation on CPU0 until the copy and mapping protocol can support it.

## How the dispatcher decides

The implementation in commit d00b72d added one helper,
`local_call`, shared by the first processor and the workers. The
following pseudocode omits dispatch accounting details.

```text
caller = assigned thread or CPU0 current thread
if the program redirects this call:
    prepare the user handler's frame and return
save the original call number
try the four thread-owned operations with caller
if unfinished on a worker:
    transfer the calling thread to CPU0
record the request under the original number
if completed on a worker:
    increment this processor's localCalls and return
if unfinished:
    perform the ordinary CPU0 operation
finish CPU0 dispatch
```

The return value of the helper answers whether the operation has
finished. It is distinct from the result written into the user's
registers. An invalid alternate stack is a completed operation that
returned an error. A sandbox denial uses the existing permission
check on CPU0. The local helper declines the disallowed operation
before changing the thread.

There is one shared write even when two callers request independent
operations. Both update their leader's total call count. A plain
load followed by an increment and a store could lose the other
thread's increment. We use atomic increments and corresponding
atomic reads. Relaxed ordering suffices for these statistics because
none of them publishes a thread or authorizes use of its stack.
Contention on the leader's cache line remains a possible cost.
The code also records each thread's request category and each
secondary processor's cumulative local completions.

## Deriving 160,024

The test in `user/threads.c` starts four workers and waits for all
four to reach the same point. Each has its own stack. Each asks
for its thread number, then tests three stack requests. These use a
misaligned value, a valid stack top and zero. The worker changes its
FS base to a second record, checks the address it reads through FS,
yields to force a scheduling boundary and checks again before
restoring the original base. It then checks both identifiers and
the original FS record 20,000 times.

| Operation | Per worker | Four workers |
|---|---:|---:|
| Initial thread identifier | 1 | 4 |
| Alternate stack requests | 3 | 12 |
| Change and restore FS | 2 | 8 |
| Thread and leader identifiers in the loop | 40,000 | 160,000 |
| Total | 40,006 | 160,024 |

The program leader remained on CPU0 during this test. Only its
workers were eligible for the two selected large logical processors.
The per-seat counters include earlier requests. We read them before
and after the test and subtract.

| Processor | Before | After | Local completions | Calls sent to CPU0 |
|---|---:|---:|---:|---:|
| 2 | 20,000 | 100,012 | 80,012 | 5 |
| 3 | 0 | 80,012 | 80,012 | 6 |

Processor 2 already had 20,000 local calls from the preceding timing
test. Adding the last readings without subtracting that initial
value gives the wrong answer. The observed difference matches the
predicted 160,024. The entire program issued 160,053 calls, including
work done on CPU0. The eleven returns in the last column cover only
calls that started on the two workers. A call made by the program
leader on CPU0 requires no return.

The counters are per processor. They do not carry the caller's
identity. An unrelated program on the same processors could add to
them. We ran this test before the browser benchmark, disabled browser
placement and verified the expected total. The matching count
supports the assignment without providing a per-call trace.

## Measuring time on the laptop

Generation 46 ran first with placement off and then with helpers
eligible on two large logical processors. The timings are elapsed
times in the program. A logical processor is a hardware execution
context. Two such contexts can share one physical core.

| Measurement | All on CPU0 | Two workers eligible at once |
|---|---:|---:|
| getpid loop, mean time per call | 51 ns | 56 ns |
| Four-worker identity workload including creation and join | 9,223 µs | 5,455 µs |
| Alternating park and unpark workload, time per turn | 713 ns | 2,973 ns |

The getpid loop measures the cost of reading the program number in
the current kernel. The two placements had similar costs in this
run. Both used the new handler. We did not compare against an older
image under controlled conditions.

The four-worker workload took about 41 percent less elapsed time
with helpers eligible. The alternating test went the other direction.
Two threads took turns updating a word, using park to wait and unpark
to wake when required. Both kernel operations still use CPU0.
A turn includes checking the word, any wait and the work needed to
resume a partner. Its cost cannot be assigned to a single instruction.
These are individual samples with different scheduling conditions.
They make no prediction about browser frame rate or power.

## Reproducing the result

The F12-SMP-KERNEL ticket lives under `ttmp/2026/12/28`. Its
`scripts/01-local.py HOST` runs the timing and identity checks
against a newly booted machine. It uses `bench.program` to start
threads, polls `bench.programs()` for completion, reads the program
log and restores placement settings. Use the repository root as
the working directory and supply the path to the ticket script.
The original result is in
`notes/hw-runs/2026-12-28-smp-kernel.txt`.
The ticket's `scripts/02-count.py` checks the exact arithmetic
offline.

The combined threads and CPU accounting simulator groups passed
21 checks. The spread group passed another 61, including the
identity test with different concurrency limits, worker recall and
kernel handover. The logs are in F12-SMP-KERNEL
`sources/sim-cpu0.txt` and F12-SMP-SCHED `sources/sim.txt`.
Simulator timings are unsuitable for estimating the laptop's
performance.

For the next operation, write down every object touched by the
handler. Include counters and error paths. Identify which processor
may modify each object while a thread is assigned, what the other
processors must wait for, and whether the handler might itself have
to wait for them. The next example, resolving a fault in a promised
memory region, adds page ownership and translation invalidation to
this argument. See [[F12-VM-PROFILE]], [[F12-SMP-MEMORY]] and
[[F12-SMP-SCHED]].
