---
title: "F12-OS: What happens between a store and a running thread"
aliases:
  - Glimmung scheduler and shared-memory threads
  - How park and unpark work in Glimmung
tags: [project, operating-systems, scheduling, shared-memory, atomics, threads]
status: active
type: project
created: 2026-12-24
updated: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 8ca3cb8bda3ecb0aff2283a8d9ca4759405f3356
---

# What happens between a store and a running thread

Twice on the Framework Laptop 12, one thread changed a word from 0 to 1 and asked the kernel to wake another thread. Twice the kernel said it had woken nobody. The first time the other thread went on immediately when it tried to sleep. The second time it waited for a tenth of a second.

```text
threads: threads: with the value: 0 woken, park said -11
threads: threads: without the value: 0 woken, park said -110
```

These are consecutive lines in `notes/hw-runs/2026-12-25-cycle43-v8-and-blink.txt:32–33`. Both results are correct. The difference is **which value the waiting thread remembered**. Understanding why also explains how the same kernel can spend almost a second answering a button press even when no thread misses a wakeup.

This is a second look at [[PROJECT REPORT - F12-OS - Who gets the processor next, and how threads wait for each other]]. I followed the implementation in `/home/manuel/code/wesen/2026-12-24--f12-os` at `8ca3cb8b`. Source paths below start at `book/kern/devloop/`; logs and diary paths start at the repository root. The measurements are from the named runs, not a new boot of this revision. The numbered examples below are worked schedules unless identified as measurements.

> [!summary] Four different decisions
> A program decides whether there is work. An atomic operation decides which thread owns a shared object. The kernel records which threads are waiting. The scheduler decides when an eligible thread executes. None of these decisions implies the next one.

## 1. Which value should a thread remember?

A thread is a sequence of instructions with its own registers and stack. Two threads of a program can read and write the same memory. Suppose a worker wants to proceed when `whose` becomes 1. It reads 0, decides it must wait, and gets interrupted. The producer writes 1 and calls `unpark(&whose, 1)`. There are no registered waiters. Does the worker now have to sleep?

`threads late` makes this interval deliberately long. In `user/threads.c:248–253,1011–1023` the worker saves `saw = whose`, announces that it has done so, then sleeps for 5 ms. The program's first thread, called the *lead*, changes `whose` and calls `unpark`. The worker tries one of two calls, with a deadline 100 ms in the future:

| Argument to `park` | Value compared by the kernel | Result in the log |
|---|---|---|
| `saw`, the 0 that justified waiting | 1 differs from 0 | `-11`, `EAGAIN` |
| `whose`, freshly read as 1 | 1 equals 1 | `-110`, `ETIMEDOUT` |

The second call asks to sleep **while the desired state already holds**. Passing a more recent value made the program less correct. The first call ties the decision to sleep to the observation that justified it. No notification needs to survive the interval.

Here is a more useful example from the same program. Its test service starts three workers. A request contains a message number and an argument. The lead writes both into `jobs[given % 256]` and advances `given`. A worker takes the next entry and advances `taken`. The condition for work is `taken != given`. This condition, called the *predicate*, involves two variables. The kernel accepts just one address. How can that suffice?

```text
worker                                      lead
remember saw = given                        receive request
acquire lock                                acquire lock
if taken != given:                          jobs[given % 256] = request
    copy jobs[taken % 256]                  given++
    taken++                                 release lock
release lock                                unpark(&given, 1)
if no job: park(&given, saw, forever)
repeat
```

These are two independent procedures, not synchronized rows. The source is `worker` and `serves`, `user/threads.c:445–524`. Consider `taken = given = 17`. A worker remembers 17, finds no job and releases the lock. The lead fills slot 17 and increments `given` to 18. If the worker has not registered yet, the comparison with 17 fails. If it has registered, the wake can find it. Either way it eventually examines the queue again, assuming it gets processor time.

A third worker might already have taken job 17 by then. That is why a successful wake does not authorize reading slot 17. Only the check under the lock does. Remembering `given` **before** checking the queue can cause an unnecessary retry, but moving that read **after** releasing the lock can reproduce the 100 ms failure with an infinite deadline.

This is the algorithm as implemented for this target. One detail matters if you reuse it: `given` is a volatile word sampled outside the lock while another thread can increment it inside the lock. The lock protects the job fields, but not that initial sample. For portable concurrent C, use atomic accesses consistently for the counter or capture the empty-queue value while holding the lock, before releasing it.

This use of a changing count works because every insertion advances it. It does not record an unlimited history: a 32-bit count can wrap. A flag that changes `0 → 1 → 0` before comparison likewise cannot tell a waiter that a transition took place. If every event must be delivered, preserve the events in a queue and specify what happens when it fills. The test's 256 slots alone do not establish that property for arbitrary producers.

## 2. What the threads actually share

The worker needs to see the same slot 17 as the lead, but it must return from `take()` to its own caller. Both facts follow from how Glimmung creates a thread.

`begin_at` initializes a `struct self` containing a pointer to itself, the function to run, an argument, an `alive` word set to 1 and a stack address. It asks for a writable stack and calls `thread(first, stack + STACK, s)`. On x86-64 the stack grows toward lower addresses. The last argument supplies the base address used for FS-relative memory references. Thus `mov %fs:0` in `first` reads the self-pointer of the worker now executing. FS provides a way to find the record, not protection from another worker that knows its address (`user/threads.c:98–139`).

The kernel allocates another entry in `procs[]`. The assignment that makes slot 17 the same memory in both threads is `t->cr3 = lead->cr3` in `kernel/proc.c:479–504`. CR3 identifies the root of the page tables, which translate virtual addresses to physical pages. The assignment `t->lead = lead` answers a different question: which program owns this thread? The scheduler and `unpark` both use that pointer.

| Shared by the program | Separate for each thread |
|---|---|
| Page tables, job array, lock, messages, scheduling account `lead->had` | Thread number, instruction and stack pointers, FS base, saved floating-point state, kernel stack, `parked`, `ticket`, `cpu`, `paused` |

A stack is separate by allocation and convention. It is still mapped in the common address space. This matters when freeing it.

### The first return and the last return

`switch_to` in `kernel/start.S:151–156` pushes six registers, saves the old stack pointer, loads a different one, pops six registers and executes `ret`. That last instruction takes its destination from the **new** stack. An existing worker resumes inside its earlier call to `change_to`. A new worker has never made such a call. `sys_thread` constructs the stack that `switch_to` expects:

```text
new saved kernel stack pointer
    six initial register values       consumed by the pops
    address of ret_to_user            consumed by ret
    saved user frame                  RIP = first, RSP = stack top,
                                      RAX = thread number, RFLAGS = 0x202
```

`change_to` also arranges the address space, FS base, processor state and stacks for the next interrupt and system call (`kernel/proc.c:519–548`). Switching just the stack pointer would leave the new worker using the old worker's `self`.

When the worker finishes, `first` asks the kernel to `leave(&s->alive)`. Why not write zero in C and then call `leave`? The lead could see zero and unmap the worker's user stack while the worker still needs it to issue the call. Instead `sys_leave` clears the word from the kernel, wakes all waiters there and calls `thread_over` without returning to that user stack. `join` loops until it sees zero, then releases the stack. This establishes when that memory can be reclaimed. It is a separate question whether a particular language runtime needs additional ordering for arbitrary result data.

`kernel/thread.c:16–56,110–119` also resolves a counting ambiguity in the earlier report. `threads_of` counts **all non-free entries pointing to the lead, including the lead itself**. `MOST = 16` means at most 15 additional workers. The independent `left <= SPARE` test reserves 16 table entries and can stop creation earlier. Run 50 recorded `15 beside the first, then -11` (`2026-12-25-cycle50-programs-on-several-processors.txt:106` under `notes/hw-runs/`).

## 3. How a worker can be ready and still parked

The native calls are numbered in `kernel/ucall.h:93–116`: `thread` 1063, `leave` 1064, `park` 1065, `unpark` 1066 and `wake` 1067. The names of the last two suggest a similarity that does not exist for early notifications. `wake()` sets a bit for the lead's message wait. If no such wait is in progress, the next one consumes it. `unpark` records no such bit for a future waiter.

For an ordinary kernel wait, the key is **(lead, virtual address)**. Two programs using the same numeric address cannot wake one another this way. Even two different addresses mapping the same physical storage would not match. The expected value controls admission to the wait; it is not part of the key.

Here is the essential order in `kernel/thread.c:58–109`, omitting for now the count used to avoid calls:

```text
park(at, expected, deadline):
    reject null or misaligned at                         -EINVAL
    copy four bytes from user memory, or fail           -EFAULT
    if copied value != expected: return                 -EAGAIN
    current.parked = at
    current.ticket = next ticket
    while current.parked != 0 and clock_ns() < deadline:
        sleep until deadline or made ready
    timed_out = current.parked != 0
    current.parked = 0
    return -ETIMEDOUT if timed_out else 0
```

The call compares the user word **once**, before registration. The loop subsequently reads a kernel field. In particular, a plain store to a word does not end a registered kernel wait. A producer has to arrange the wake as well.

`proc_sleep` sets a deadline, changes the thread's state to `ASLEEP` and switches to entry zero, the kernel loop. The call to `park` is still in progress. It can remain in progress for seconds while other system calls complete. The part that must not be interrupted by a competing `unpark` is the comparison through registration and the change to sleeping, not the entire lifetime of the call.

| Instant | Scheduler state | `parked` | What happens next? |
|---|---|---|---|
| The worker has blocked | `ASLEEP` | `&given` | It cannot run. |
| The scheduler notices its deadline | `READY` | `&given` | It may run, but has not finished `park`. |
| An `unpark` selects it before it runs | `READY` | `0` | Its suspended call will return success. |
| Alternatively, it resumes first with the deadline passed | executing on the first processor | cleared by the worker | Its call returns `-ETIMEDOUT`. |

The last two rows are alternatives. Expiry permits the worker to run; it does not itself remove the registration. `unpark` deliberately considers non-free entries even when they are not `ASLEEP`. A wake can therefore win after the nominal deadline but before timeout cleanup. This is a consequence of the code, not a measured frequency. An unrelated early resumption with `parked` still set simply sleeps again if time remains.

For each wake requested, `unpark` scans the table for the matching entry with the smallest ticket, clears its registration and makes it ready. The return value counts registrations removed, not workers dispatched. Waking many threads repeats the scan. The order is first registered, first selected; it guarantees neither execution order nor ownership of a lock.

### Exactly where serialization helps

A worker may execute user instructions on a different processor. For the ordinary `park` and `unpark` calls, `syscall_dispatch` brings it back to the first processor before `call(f)` (`kernel/proc.c:1690–1712`). The kernel runs the critical parts of these calls there with interrupts disabled. A producer on another processor can write `given` during comparison, but its kernel `unpark` cannot scan halfway through registration.

For the single change from 17 to 18, suppose the producer always calls `unpark` after storing 18. If the scan completes before comparison, the worker finds 18 and declines to sleep. If comparison finds 17, registration completes before the scan can pass it. This argument requires the writer's store, the right address and a matching wake. It does not prove that an arbitrary sequence of stores constitutes an event queue. Nor does it apply unchanged if two processors start running the kernel's wait-table operations concurrently.

## 4. What makes the queue lock work?

Suppose two workers both load `taken = 17`, copy the same job and store 18. Even indivisible loads and stores would permit this execution. The transition from observing a free lock to claiming it must itself be indivisible. An *atomic read-modify-write* performs such a transition and reports what it found.

The service uses this lock from `user/threads.c:192–207` (formatting shortened):

```c
static void take(void) {
    u32 had = 0;
    if (__atomic_compare_exchange_n(&lock, &had, 1, 0,
                                    __ATOMIC_ACQUIRE, __ATOMIC_RELAXED))
        return;
    while (__atomic_exchange_n(&lock, 2, __ATOMIC_ACQUIRE))
        park(&lock, 2, ~0UL);
}

static void give(void) {
    if (__atomic_exchange_n(&lock, 0, __ATOMIC_RELEASE) == 2)
        unpark(&lock, 1);
}
```

The fast path replaces 0 with 1 only if it finds 0. A failed comparison has obtained no rights to read protected data, so its failure order can be relaxed. The slow path always writes 2. If it replaced 0, it acquired the lock. If it replaced either 1 or 2, somebody else owns the lock and it tries to sleep.

Why retain 2 even on a successful slow acquisition? Follow three workers:

| Step | Operation | Word afterward | Registered sleepers after the step |
|---|---|---:|---|
| 1 | A succeeds in changing 0 to 1 | 1 | none |
| 2 | B exchanges 2 for 1 and parks | 2 | B |
| 3 | C exchanges 2 for 2 and parks | 2 | B, C |
| 4 | A releases and wakes the oldest | 0 | C |
| 5 | B runs, exchanges 2 for 0 and owns the lock | 2 | C |
| 6 | B releases and wakes one | 0 | none |

If B wrote 1 on step 5, its release would not wake C. Conversely, remove C from the example and B still writes 2. Thus 2 means **release must attempt a wake**, not a count or even proof of a current sleeper. At step 4 a newcomer could acquire the free lock before B runs. B must retry the exchange. A ticket orders wake selection, not lock acquisition.

The exchange to zero is a *release*: it orders prior operations on the job data before giving up ownership. A successful *acquire* that observes that release orders the next owner's protected reads after acquisition. The lock therefore both excludes concurrent owners and publishes the data. `unpark` is not the operation that publishes the job. After an uncontended fast acquisition, releasing the lock itself requires no `unpark`. The lead still calls `unpark(&given, 1)` to notify workers of a new job. These are distinct addresses and distinct reasons to wait.

`threads lock` runs four workers, each adding one 100,000 times. The log reports 400,000 (`notes/hw-runs/2026-12-25-cycle43-v8-and-blink.txt:29`). In `race` the code deliberately separates the load from the store with a delay and omits the lock. Losing an update is possible even on one processor if the timer intervenes. The test expects a loss; a particular interleaving is not guaranteed. In portable C, conflicting unsynchronized non-atomic accesses also constitute a data race. The `volatile` in this test does not give them acquire/release semantics.

## 5. Who runs after the wake?

Return to the job queue. The lead calls `unpark(&given, 1)` and the kernel selects worker B. How long until B takes the lock? There are two ways B can next run on the first processor, and only one involves comparing all programs' accounts.

A *turn* is the interval the scheduler grants a program before reconsidering the other ready programs. The scheduler starts a turn with `end = begun + 1,000,000 ns`. Suppose the lead spends 180 µs handling the request and then blocks waiting for another message. If B is ready, `sibling` can select it to use the **remaining** 820 µs. The deadline does not change. If B blocks after a further 120 µs and no eligible sibling remains, the turn ends after roughly 300 µs, not 1 ms. The actual charge includes elapsed overhead. This shortcut applies when the outgoing thread sleeps or goes away to another processor and time remains. Waking B alone does not force the lead to relinquish control.

The other route is the outer selection in `procs_turn` (`kernel/proc.c:817–825,843–938`). For an ordinary full selection, ignoring remote returns for a moment:

1. Starting after the previous selection, scan the process table circularly. Process ended entries and make expired sleepers ready.
2. For each eligible thread, examine its lead's account `had`. Raise an excessively old account to `least - ahead_ns` if it is below that value.
3. Choose the smallest resulting account. A strict comparison preserves the first encountered candidate on a tie. Advance `least` if the observed minimum is greater.
4. Run the selected thread and any eligible siblings within the turn. Add `at - begun` to the lead's account, where `at` is the time returned by `held_turn`.

The millisecond is a scheduling target, not a fixed charge or a hard upper bound on elapsed time. The code charges elapsed time once for the group. Six workers do not get six independent accounts. Nor does the account measure total utilization across all processors.

### A numerical example of the sleep allowance

Use milliseconds for readability. Let `least = 100`, the active program's `had = 100`, and a waking program's old `had = 20`. With `ahead = 45`, the old account rises to 55. The waking program can consume about 45 ms before reaching 100 if only those two compete and the other account stays fixed. It cannot retain the entire 80 ms difference. A new program instead starts at `least` (`kernel/proc.c:413`).

`least` is a nondecreasing reference, not always the current minimum. The kernel also adds time spent resting when nobody wants the processor (`kernel/bench.c:447`, `procs_rested`). Consider a periodic program using 1 ms and then leaving the machine idle for 3 ms. Its own account grows by the 1 ms it used. Counting idle time lets the reference advance even when no second ready program is driving it. Otherwise the periodic program can be the most active one and repeatedly lack the allowance enjoyed by a much less frequent competitor.

An additional pass in `kernel/bench.c:550–557` can call `procs_turn(1)` while servicing requests. That pass skips ordinary candidates marked `more` for exhausting their turn and does not advance `least` from the partial selection. The outer loop limits the number and duration of these passes so it can return to devices. Describing every selection as simply choosing the smallest account misses this distinction.

### Why a menu took 972 ms

The former `classes` policy distinguished a thread that remained ready after consuming a whole turn from one that had not. The former could wait about 20 ms behind the latter. When six workers repeatedly blocked and continued in one another's turns, another worker often remained eligible for preference. The desk painted for 1 ms, exhausted its turn, then waited again. For roughly 45 ms of work, `45 × 1 + 44 × 20 = 925 ms` is already close to a second before other costs. Equal sharing among seven independent threads would instead suggest about 315 ms. The difference identifies which explanation is plausible.

These are the two sets of medians on **one processor**, not the fastest results picked from different processor configurations (`notes/hw-runs/2026-12-26-cycle50-gen146-how-fast-is-the-desk-2.txt:143–147`; interpretation in `notes/diary/2026-12-26-178-one-millisecond-in-twenty-two.md`).

| Work beside the desk | Classes, ms | Shares, ms |
|---|---:|---:|
| None | 47.9, 46.9 | 47.8, 48.0 |
| Six-thread `storm` | 972.2, 961.9 | 94.6, 95.4 |

This comparison changes the selection rule. A **different experiment** varies the allowance. If an answer requires `W` ms alone, starts `A` ms ahead and then shares equally with one busy program, the simple prediction is `W + max(0, W − A)`. For `W = 35.3`, the model gives approximately 65.6, 50.6 and 35.3 ms at 5, 20 and 45 ms ahead. Generation 174 measured 64.4, 49.0 and 34.9 ms. The other program waits longer during the initial interval. A continuously active participant in the same test got 51%, not a permanent preference.

That run ends with `[174,{"rule":"shares","ahead":45},[]]` (`notes/hw-runs/2026-12-26-cycle50-ahead-45-from-the-start.txt:1–27`). The source initializes `shares = 1` and `AHEAD_MS = 45` in `kernel/proc.c:47–77`. The earlier report's closing recommendation to enable 45 ms had already been carried out.

## 6. Shared memory on more than one processor

With `spread` enabled, eligible threads may execute user code on other logical processors. `proc_door` marks a point at which the kernel has finished its work for the thread. `spread_turn` looks for eligible entries and available processors, preferring a thread's previous processor when available. This selection is distinct from the first processor's `had` comparison (`kernel/spread.c:486–555`). The kernel has to coordinate two different kinds of shared state.

### Who may use this saved stack?

Each additional processor has a `struct seat`. Its atomic word says who may act on a particular saved execution context. The program's data remains shared; the right to resume **one thread's** stack and registers must be exclusive.

```text
first processor                   other processor
write thread pointer and state
release-store GIVEN        ───►   acquire-load GIVEN
                                  run, then save context
acquire-load BACK          ◄───   release-store BACK
collect thread; set EMPTY
```

The release publishes the preceding writes to the processor that acquires the new state. `EMPTY` can be stored with relaxed ordering by the collector: the other processor needs to observe the next `GIVEN` before using the new pointer. See `kernel/seat.h:29–97` and `kernel/spread.c:269–304`.

The collector adds remote time to `t->cpu`, not to `lead->had`. A returning thread needing kernel service can temporarily take precedence over the local candidate. `behind` records when a different local choice first lost out. After a turn's duration the special preference no longer displaces that choice. This bounds one preference, not total wake latency. The first processor is still responsible for choosing among ready threads and servicing devices.

### Which physical page does slot 17 refer to?

A processor caches recent virtual-to-physical translations in its translation lookaside buffer (TLB). Changing a page-table entry does not by itself tell another processor to discard its cached translation. An atomic operation on the contents of a page cannot correct a stale address translation.

`spread_forget` first marks the address space changed for future users. For processors currently using it, it publishes a numbered `ask`, sends an interrupt and waits. The remote handler invalidates translations before publishing `done`. The first processor accepts either the matching acknowledgement or evidence that the processor has relinquished the context. In the latter case it no longer uses those translations and must account for the change before reusing them (`kernel/spread.c:600–618`, `kernel/seat.h:56–94`).

The `stale` test writes 1, discards the page, checks for zero and asks another thread what it reads. The reader keeps touching the address between rounds. Run 50 deliberately omitted the remote requests and then restored them:

```text
without the questions: exit 1
with them: exit 0
threads: threads: 2000 of 2000 times the old page was still seen
threads: threads: 0 of 2000 times the old page was still seen
```

Source: `user/threads.c:306–322,876–892`; log excerpts: `notes/hw-runs/2026-12-25-cycle50-programs-on-several-processors.txt:70–78`. The first result matters as much as the second. It demonstrates that this experiment actually exercised an old translation. The lock test reaching 400,000 could never establish that.

## 7. Avoiding a system call changes the correctness argument

A remote worker that calls the kernel must come back for service. The optional in-place path tries to avoid two calls: the wait when the value will change soon, and the wake when nobody has registered. Each requires a different check.

### Waiting without registering

`wait_in_place` in `user/inplace.h:118–145` declines on processor zero, where occupying the processor might prevent the producer from running. It also declines if disabled, misaligned, not previously accepted by the kernel, or past the processor's published allowance. For a suitable word the loop is:

```text
arm UMONITOR on the address
read the word again
if it still equals expected: UMWAIT until a write, interrupt or time limit
repeat within the short budget, then check the word again
```

Arming after reading would allow the producer to write in between. Arming first and checking again covers that interval. A write nearby can also end the hardware wait; the value, not the instruction's return, determines success. If the value differs, the wrapper returns `-11` without a kernel call. Otherwise it falls back to ordinary `park` with the original expected value and absolute deadline. An unsuccessful attempt causes the next 1, 3, 7, up to 63 attempts for that word to skip the optimization. The 256-entry prediction table is separate from the kernel's waiter counts.

The distinction matters for time limits. `UCALL_PARK` calls `paused()` **even on a mismatch** (`kernel/proc.c:1669–1672`). Timer preemption does not reset that baseline. The uninterrupted-computation check is per thread: normally 2 s, or 10 s when the lead's `code` flag is set. Crossing it can end the program. Waiting entirely in user mode does not reset it. `proc_given` therefore publishes a cutoff based on one fifth of this limit less time already charged since the pause (`kernel/proc.c:590–625`). It is a check before starting a short wait, not a timer forcing a switch at that exact instant. The helper also does not receive the caller's deadline; very short timed waits can spend time here before the kernel checks expiry.

### Skipping a wake safely

The kernel maps a per-program start page read-only to user code (`kernel/proc.c:341–343`). It contains 64 counters indexed by `((address >> 2) ^ (address >> 8)) & 63` (`kernel/start.h:16,45,90–92`). These are counts of **kernel wait attempts in progress**, not an exact list of sleeping threads. The count increases before the comparison and falls after the call completes, even on mismatch. Colliding addresses can cause unnecessary calls; the actual wake still checks the full address and lead.

For job 17, the relevant operations are:

```text
worker entering the kernel                 producer in user mode
A  increment bucket, seq_cst              C  store given = 18
B  compare given with 17                     seq_cst fence
                                           D  read bucket; if nonzero, unpark
```

With the optimization enabled, the dangerous result would be B reading 17 **and** D reading zero while the waiter is registering. The intended machine ordering puts A before B and C before D. For that single persistent change, missing the store would require B before C; missing a still-outstanding increment would require D before A. Together these require `A < B < C < D < A`. The locked increment and the writer's store-to-load fence are essential to this argument. If the count has already fallen because the wait finished, there is no outstanding registration to wake.

This is an ordering argument for the target implementation, not a proof that all the accesses are C sequentially consistent atomics. `nobody_sleeps` reads through a volatile start-page pointer. `park` uses `copy_from_user`, which reaches `rep movsb` in `kernel/uentry.S:88–106` via `kernel/proc.c:239–245`. A four-byte copy is not written as one atomic 32-bit load. The 17-to-18 example changes only one byte. I would not infer from it that a comparison racing a multi-byte change always observes one complete old or new word. The same distinction applies to the generic copy used to clear `alive`, although the example there changes only 1 to 0.

That is a limit on the claim, not evidence of a missed wake on this laptop. A useful follow-up would compare alternating patterns such as `0x0000ffff` and `0xffff0000` from a remote writer, instrument the value copied at admission, and look for values never stored. A negative result on one processor model would still not specify the ABI. If a single-copy comparison is required, make that explicit and review the fault-handling path along with the load.

## 8. Where to look when a thread does not run

The Go port is a small independent example of why these distinctions matter. `netpollBreak` changes `netpollWoken` from 0 to 1 with an atomic compare-and-swap, then requests one wake. The waiting code compares against **0**, not a fresh sample, and clears the flag after the wait. Repeated calls while the flag is 1 coalesce. That is appropriate for a request to reconsider a timer, not for counting jobs. The port converts a relative duration into an absolute `nanotime() + ns` deadline, with all bits set for an indefinite wait (`user/go/port/netpoll_glimmung.go:20–32`, `os_linux.patch:25–89`). The runtime decides which goroutine has work. The kernel decides when the underlying thread can execute.

For a stalled worker I would first record the predicate, the remembered value and the exact address. Then I would separate these cases:

| Observation | Next question |
|---|---|
| `unpark` returned zero | Did the worker compare against the original value, or resample after the change? Was it waiting in user mode? |
| `park` returned zero but the queue is empty | Did another worker remove the job before this one acquired the lock? |
| A worker is `READY` with `parked` nonzero | Has its deadline passed without the worker resuming to clear the registration? |
| A worker is ready for many milliseconds | Which program used the first processor? Was the worker returning from another processor? |
| Threads disagree after a page is discarded | Did every active processor acknowledge the translation change or return the context? |

**Current status.** The source selects shares with a 45 ms allowance. Remote execution and in-place waits have separate controls; neither follows from using threads. The initial configurations in `kernel/spread.c:62–67` and `kernel/inplace.c:39–57` do not enable them. That does not establish a running laptop's current settings. The run logs above distinguish the configurations where the distinction affects the result.

**What to try next.** Read `threads late` and predict both returns before running it. Then trace the three-worker lock example again with C removed. Does B's release still call the wake wrapper? Yes: the prior word is 2. Does that require a kernel call? Only if the optional skip cannot rule out a waiter. Does it mean another worker ran? No. Those three answers are the difference between the lock protocol, the wait protocol and the scheduler.

For the processor handoff in more detail, see [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]. For the runtime side, see [[PROJECT REPORT - F12-OS - What a language asks of a kernel when it brings its own scheduler]]. The corresponding project investigations are F12-V8 (thread calls), F12-SMP (dispatch and shared mappings) and F12-LOW-POWER (in-place waits).
