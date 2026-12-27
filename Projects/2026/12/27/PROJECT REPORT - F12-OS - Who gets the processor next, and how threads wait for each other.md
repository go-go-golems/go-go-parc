---
title: "F12-OS: Who gets the processor next, and how threads wait for each other"
aliases:
  - F12-OS scheduler
  - Threads, park and unpark in a small kernel
  - Waiting for a word of memory
tags:
  - project
  - operating-systems
  - scheduling
  - threads
  - concurrency
  - atomic-operations
  - measurement
status: active
type: project
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who gets the processor next, and how threads wait for each other

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The largest kernel, Glimmung, runs a desk on the Framework Laptop 12: an Intel i3-1315U with two large cores, four small ones and eight logical processors. The kernel itself runs on the first processor only; programs run beside it, and since 25 December 2026 threads of a program may calculate on the other seven — the subject of [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs|an earlier report on lending processors]]. This report is about the two halves that make that useful: **the rule that decides who gets the first processor next**, and **the mechanism by which threads of one program wait for each other** — shared memory, atomic read-modify-write instructions, and the pair of system calls `park` and `unpark`.

Both halves were forced into their present shape by measurements on the laptop, and one of the measurements is the reason the rule exists at all: beside six threads that called the kernel without a pause, the desk's menu appeared after **970 ms** instead of 48. The same press, under the rule that holds today, is answered after **95 ms** (run 50, rule P3). Between those two numbers lies most of this report.

> [!summary]
> - Each program has an *account* of processor time. Of all programs that are ready, the one with the least time gets the next turn of 1 ms. Threads of one program share one account. This replaced an older two-class rule under which a menu could wait 20 ms for every 1 ms of work.
> - A thread is an entry in the same table as a program. Its program — the *lead* thread — owns the memory, so all threads of a program share one address space without any extra mechanism.
> - `park(addr, value, until)` sleeps until another thread's `unpark(addr)` or until a time limit. A kernel-side invariant makes the lost-wakeup race impossible without locks: system calls run on the first processor, one after another, with interrupts off.
> - User programs build locks from atomic instructions on words of shared memory: compare-and-exchange to take, exchange to give, and `park` on the word itself instead of spinning.
> - The kernel counts, in a page shared with every program, who sleeps at which word. A writer counts first, writes, then reads the counter — one of the two sides always sees the other. This is what lets `unpark` skip the system call entirely when nobody sleeps.
> - On the other processors a thread can wait with `UMONITOR`/`UMWAIT` in user mode, without entering the kernel, under a time budget that the kernel publishes per processor.
> - The kernel records who had the processor whenever a ready program got it more than 8 ms late, so the question "who kept whom waiting" has an evidence-backed answer.

**Status.** 27 December 2026. The shares rule is on by default since the afternoon of 26 December ("since 14:30 the program that has had least time"). Threads, park, unpark and the atomic primitives run on the laptop and are exercised by the test program `threads` in many modes (ticket F12-V8, sections 9 and 11). Threads on other processors (`bench.spread`) are built and measured but off by default until Manuel decides; the same holds for waiting in place (`bench.inplace`). Numbers without a source are from run 50 on the laptop, or from the diary entries of 26 December. The repository is private; short excerpts are shown here.

## 1. What waits for the processor, and why the order matters

The kernel has one loop, on the first processor. Everything else — the desk's browser engine, the network stack, a Lisp service, a program that calculates — is a *program* in ring 3, and each one gets the processor in *turns* of at most 1 ms (`TURN_NS`, `book/kern/devloop/kernel/proc.c`). When a program asks the kernel for something it gives the processor away; when it has used up its turn a timer interrupt takes it back. A turn is short so that the answer to a key press does not wait behind a program that calculates for seconds.

Underneath the turns is a limit: no program may calculate for more than 2 s without a pause (`LIMIT_NS`), or 10 s when it runs code that it wrote itself (`LIMIT_CODE_NS`). Both limits end the program, not its turn. They exist so that a runaway program cannot hold the machine.

The order of the turns is the scheduler, and in this kernel it is a single function, `procs_turn`. It is worth reading whole, but its heart is eleven lines:

```c book/kern/devloop/kernel/proc.c:873
int procs_turn(int woken) {
    ...
    for (int i = 0; i < all; i++) {
        /* in a circle: the one after the last one comes first */
        struct proc *p = &procs[(last + i) % all + 1];
        if (p->state == OVER) over(p);
        if (p->state == ASLEEP && now >= p->wake) proc_goes_on(p);
        if (p->state != READY) continue;
        if (shares) {
            if (!woken || !p->more) sooner(&n, p, &low);
            continue;
        }
        ...
```

Everything that is `READY` is a candidate; `sooner` picks among them. What `sooner` compares is the subject of the next section.

## 2. The rule: one account per program, the least goes next

```c book/kern/devloop/kernel/proc.c:866
static void sooner(struct proc **best, struct proc *p, u64 *low) {
    struct proc *lead = p->lead;
    if (lead->had + ahead_ns < least) lead->had = least - ahead_ns;
    if (lead->had < *low) *low = lead->had;
    if (!*best || lead->had < (*best)->lead->had) *best = p;
}
```

Each program keeps an account, `had`: how much processor time it has had. A single number `least` — the least that any ready program has had — only grows. The ready program whose account is smallest gets the next turn, and the turn is added to its account. Because every ready program gains the same 1 ms per turn it takes, all ready programs converge on the same share of the processor, and a program that needs little (a service that wakes for a few microseconds) finds itself in front whenever it has work. That is the whole rule. There are no priorities, no queues, no heuristics about goodness; the kernel knows one number per program and compares them.

Three corrections make it work on a real machine:

**Threads share the account.** The comparison uses `p->lead`, the first thread of the program. A program with six busy threads is one debtor, not six; it gets the same share as a program with one thread. Without this, the six threads of one program could outvote the desk by their number alone.

**Sleep does not accumulate.** A program that has slept — waiting for a message, a key, a film's next picture — has an old, small account and would be in front by everything it did not use. Whoever sleeps for an hour would then own the processor for an hour. The first line of `sooner` prevents that: a program's account is never more than `ahead_ns` behind `least`. In front by at most 45 ms (`AHEAD_MS`, adjustable from 1 to 100 with `bench.turns({ ahead: … })`), and that is the time for which it may calculate alone before it must share again. A picture of the desk takes about 45 ms of calculation, which is why the number 45 was tried at all.

**Idle time counts.** When the kernel's loop runs and no program wants the processor, the clock does not stop: `procs_rested(ns)` adds the rest to `least`, as if one more program had the time. Without it, a program that asks for 1 ms of every 4 would never come to the front — the one that wants everything would move `least` by itself, and the modest one, though it needs a quarter of the processor, would stand still for whole seconds.

The switch `bench.turns()` names this rule `"shares"`; the kernel has kept the older rule and can switch back at run time. The older one had two classes: whoever had not used up its last turn came first; whoever had, came after all others, or after 20 ms (`PATIENCE_NS`).

### 2.1 Why the older rule had to go: 970 ms for a menu

The older rule is where the 970 ms came from, and the diagnosis is written down in the diary of 26 December (entry 178). The desk begins to paint its menu, uses up its 1 ms turn, and falls into the second class. Beside it run six threads of one program that call the kernel and wait for each other all the time. Each of their turns contains a sleep, so a turn ends with the account not used up — first class. The desk waits 20 ms for each of its 45 milliseconds:

```text
desk    1 ms ·········· 20 ms ·········· 1 ms ·········· 20 ms ·········· 1 ms …
others       ████████████████████████████     ████████████████████████████
```

A small calculation from the code gives 936 to 1,024 ms; the laptop measured 972 and 962. Under the shares rule, the six threads share one account, the desk's account is at worst 45 ms behind, and the same press is answered after **95 ms** (run 50). The rule is on since 14:30 on 26 December.

### 2.2 The number in front: 5, 20 and 45 ms

How much a slept program may be in front is a compromise, and its two ends were measured (entry 191; the service does a fixed number of steps, not a number of milliseconds, because the first version of that test measured its own waiting as work — the diary entry tells that mistake):

| in front by | predicted by the rule | measured (simulator) |
|---:|---:|---:|
| 5 ms | 59.6 ms | 66.3 ms |
| 20 ms | 44.6 ms | 48.0 ms |
| 45 ms | 34.6 ms | 34.4 ms |

On the laptop the same question, asked as "when does the menu appear beside a program that calculates": 88 ms with 5 ms in front, 48 and 49 ms with 45 (run 50, generation 167). The larger number has a danger of its own: a program that calculates, waits for an instant, and calculates again would always be in front. The test `turns.ahead` therefore has a second half in which a service asks question after question without sleeping and must not get more than its share.

A large number in front also lets one program keep another from the processor for exactly that long; the danger is bounded and the bound is the knob.

### 2.3 One exception, and its own limit

A thread that has calculated on another processor and comes home for a system call is served first: it did not wait for a turn, it waited for the kernel. But a program that goes out and is back before the next look would otherwise be first for ever, and one program could keep all others from the first processor for more than a second (the diary of the seats report describes this in detail). The exception now ends after 1 ms: `procs_turn` notes when the newcomer first displaced somebody (`behind`) and stops preferring it after `TURN_NS`.

## 3. Threads: more entries in the same table

A thread is not a special object in this kernel. It is another entry in `procs[]`, the same table that holds programs: registers, a kernel stack, a state, a turn. What makes it a thread and not a program is one pointer, `lead`, which points at the first thread of its program. The lead owns everything that belongs to the program as a whole — its memory, its messages, its name — and every other thread points there. This is the entire answer to "how do threads share memory": they share it because none of them owns it separately; there is one address space per program and every thread of the program is inside it.

The call that makes one (ticket F12-V8, guide section 9):

```c book/kern/devloop/kernel/thread.c:33
long sys_thread(u64 rip, u64 rsp, u64 fs) {
    struct proc *lead = cur->lead;
    int left;
    if (!rip) return cur->pid;
    if (rip >= USER_TOP || rsp >= USER_TOP || fs >= USER_TOP) return -EINVAL;
    /* the second stack and the keys belong to the thread that asked for them,
     * and nobody has needed them together with threads */
    if (lead->protect.cr4) return -EOPNOTSUPP;
    struct proc *t = proc_entry(&left);
    /* services can still be replaced, and lines of the shell run */
    if (left <= SPARE || threads_of(lead) >= MOST) return -EAGAIN;
    thread_init(t, lead);
    ...
```

The new thread begins at `rip` with the stack `rsp` and a segment base `fs` of its own. The base is the thread's *self*: a small struct that the thread finds at `fs:0`, holding its function, its number and the address of its stack, so a thread does not need a global variable to know who it is. At most 16 threads exist beside the first (`MOST`), and 16 table entries are held spare for new programs (`SPARE`), so a program cannot fill the machine with threads; the caller gets `-EAGAIN` and may try again later.

Three further rules close the design:

- **A fault ends the program.** A thread that writes to a wrong address does not die alone; the whole program ends, like a signal in the older systems. The test mode `fault` proves it, and so does `exit`: a thread that calls exit ends the program too. There is no way for one thread to leave the others running with half-finished work.
- **A thread that is done writes a word.** `sys_leave` writes 0 to an address the thread chose and unparks whoever waits there. A joining thread parks on that word until it reads 0 — then the stack belongs to nobody and can be given back:

```c book/kern/devloop/user/threads.c
static void join(struct self *s) {
    while (s->alive) park(&s->alive, 1, ~0UL);
    TRY(!release(s->stack, STACK));
}
```

- **Threads ask the kernel in turn.** A system call always runs on the first processor, one after another, with interrupts off. Of two calls, one is over before the other begins. This one sentence carries most of the correctness of the next section.

Whether a thread may calculate on another processor is a property of the program, from its first line: `none`, `threads`, or `all` (`spread_leave` in `spread.c`), and by default only threads, not the lead, may go.

## 4. park and unpark: waiting for a word of one's own memory

Threads that work together need one primitive: *sleep until this word of memory changes, or until a time is over*. Everything else — locks, queues, joins, barriers — can be built from it. This kernel's primitive is a pair of system calls:

```
park(addr, value, until)    sleep if *addr == value, until `until`, or until unparked
unpark(addr, n)             wake up to n threads that park at `addr`
```

`park` does not sleep unconditionally. It reads the word first, and if it no longer holds `value`, it returns `-EAGAIN` at once: whatever was going to happen has happened, and the caller looks again. That is the guard against the oldest race in the book.

```c book/kern/devloop/kernel/thread.c:87
static long park(u64 at, u32 value, u64 until) {
    static u64 ticket;
    u32 now;
    if (copy_from_user(&now, at, 4)) return -EFAULT;
    if (now != value) return -EAGAIN;
    cur->parked = at;
    cur->ticket = ++ticket;
    while (cur->parked && clock_ns() < until) proc_sleep(until);
    now = cur->parked != 0;
    cur->parked = 0;
    return now ? -ETIMEDOUT : 0;
}
```

A sleeper writes its address into its own entry and takes a ticket. When `unpark` clears `parked`, the loop ends and `park` returns 0: woken. When the time runs out first, `-ETIMEDOUT`. The loop looks odd — why sleep *repeatedly*? — until one remembers that another reason can wake a sleeper in between (a message, a `wake` call), and `park` must then check the word again rather than declare itself woken by nobody.

`unpark` walks the table and wakes, among threads of the caller's own program, up to `n` sleepers at that address, **the oldest ticket first**:

```c book/kern/devloop/kernel/thread.c:68
long unpark(const struct proc *lead, u64 at, u64 n) {
    long woken = 0;
    /* parked is 0 in a thread that does not wait here */
    if (!at) return 0;
    for (; n; n--, woken++) {
        struct proc *t = 0;
        for (int i = 1; i < procs_top; i++) {
            struct proc *p = &procs[i];
            /* also one that is awake for another reason and has not run yet */
            if (p->state != FREE && p->lead == lead && p->parked == at &&
                (!t || p->ticket < t->ticket))
                t = p;
        }
        if (!t) break;
        t->parked = 0;
        if (t->state == ASLEEP) proc_goes_on(t);
        t->state = READY;
    }
    return woken;
}
```

Ticket order matters for locks: a lock that passes from thread to thread must not wake a thread that has not asked yet while an older asker stands there, or wakers and takers race. Waking in arrival order is the simplest rule that needs no queue in memory.

### 4.1 Why no wakeup can be lost

The dangerous moment for any "sleep until changed" primitive is between the read of the word and the sleep: the changer writes the word and calls unpark *while the sleeper is still on its way down*. In Linux the futex solves this with a lock on a hash table of wait queues. Here it is solved by an invariant that the whole kernel already obeys:

> A system call runs on the first processor, one after another, with interrupts off.

The word in memory may change while `park` compares it — another processor may run the changer — but the `unpark` that belongs to that change is itself a system call, and system calls are serial. So the unpark comes either entirely *before* this `park` (then the word has changed, `park` returns `-EAGAIN` before sleeping) or entirely *after* it (then the sleeper is registered, and unpark finds it). There is no third case, and the code needs no lock because the design has no interleaving. This is the comment at the head of `thread.c`, and it is the reason a reader should not port the two functions to a kernel with several processors inside it without adding something else.

The test mode `late` checks the same property from the user side: a thread announces, sleeps 5 ms, and only then parks — with the value it saw before the wait, or with the current one. The unpark that came before its sleep must wake nobody, and `park` must say `-EAGAIN`, not sleep for ever.

### 4.2 What a word of released memory may not do

`park` and `unpark` name user addresses, and user memory can be given back. The rule that closes this: whoever waits for a word that no longer exists may be ended; the test mode `wrong` covers the edges (`unpark(0, ~0ULL)` — nobody waits at address 0 — once did not return at all, before 25 December 2026; it now returns 0). A thread may also be *taken* while it sleeps: `sys_leave`'s counterpart is that the thread has no instruction left when its word becomes 0, so whoever waited for that may take its stack away.

## 5. Atomic operations: what a user program builds from them

The kernel gives no lock to a program. A program builds its own out of ordinary memory and three atomic instructions, and the test program `threads` builds a textbook lock with them — one word, three meanings:

```c book/kern/devloop/user/threads.c
/* 0 free, 1 taken, 2 taken and somebody waits */
static void take(void) {
    u32 had = 0;
    if (__atomic_compare_exchange_n(&lock, &had, 1, 0, __ATOMIC_ACQUIRE,
                                    __ATOMIC_RELAXED))
        return;
    while (__atomic_exchange_n(&lock, 2, __ATOMIC_ACQUIRE))
        park(&lock, 2, ~0UL);
}

static void give(void) {
    if (__atomic_exchange_n(&lock, 0, __ATOMIC_RELEASE) == 2) unpark(&lock, 1);
}
```

The word is 0 when free, 1 when taken, 2 when taken *and somebody waits*. Taking is a compare-and-exchange: change 0 to 1, and if that fails, change whatever is there to 2 and park on the lock word itself. Giving writes 0 and, only if somebody had announced itself, unparks one sleeper. The sleeper re-reads the word on waking, as `park`'s `-EAGAIN` path makes it do, so a woken thread that lost the word to a newcomer simply parks again.

The orders are the standard pair: `__ATOMIC_ACQUIRE` when taking, so that what the lock protects is read after the word says *taken*; `__ATOMIC_RELEASE` when giving, so that everything written under the lock is visible before the word says *free*. Both are single locked instructions on this processor; nothing spins except briefly. And the proof that the lock is needed is its own twin: mode `race` runs the same four threads, each adding 1 a hundred thousand times to one 64-bit sum *without* the lock, around a deliberately slow read-modify-write — and something is always lost; mode `lock` proves that with the lock the sum is exactly 400,000.

Atomic operations appear in a second role, without any lock: counters and clocks that several threads read while one writes (`__atomic_load_n`/`__atomic_store_n` in the start page, in the test's shared words), where the atomicity is about not reading a half-written 64-bit number, and the memory order can be *relaxed* because the program checks the value in another way afterwards.

## 6. The shared page: how the kernel and the programs agree on who sleeps

Every program begins with a page that the kernel keeps up to date while it runs: the **start page** (`book/kern/devloop/kernel/start.h`). It holds the two clocks and, among the fields that matter here:

- `in_place` — how many TSC ticks a thread on another processor may wait for a word without calling the kernel; 0 means the feature is off,
- `asleep[START_WORDS]` — how many threads of *this* program sleep in the kernel at words with this number,
- `until[START_PLACES]` — per processor, until when the thread that is there may wait in place.

Words are numbered by their address, hashed to a few bits:

```c book/kern/devloop/kernel/start.h:90
static inline unsigned start_word(unsigned long at) {
    return (at >> 2 ^ at >> 8) & (START_WORDS - 1);
}
```

Two words can share a number; that only makes a later `unpark` cost a call for nobody.

`park` counts the sleeper before it reads the word, with the strongest order there is:

```c book/kern/devloop/kernel/thread.c:99
long sys_park(u64 at, u32 value, u64 until) {
    if (!at || at & 3) return -EINVAL;
    unsigned *n = &cur->lead->start->asleep[start_word(at)];
    __atomic_fetch_add(n, 1, __ATOMIC_SEQ_CST);
    long e = park(at, value, until);
    __atomic_fetch_sub(n, 1, __ATOMIC_SEQ_CST);
    return e;
}
```

And the writer, in the user program, writes first and reads the count after:

```c book/kern/devloop/user/inplace.h
static inline int nobody_sleeps(const volatile u32 *at) {
    __atomic_thread_fence(__ATOMIC_SEQ_CST);
    return start_page()->in_place && !start_page()->asleep[start_word((u64)at)];
}
```

Each side writes its fact first and reads the other's fact second, with a single total order (`SEQ_CST`) between the two. So one of the two always sees the other: either the sleeper is counted when the writer reads, and the writer calls `unpark`; or the sleeper reads the changed word before sleeping and returns `-EAGAIN`. This is the same guarantee as section 4.1, but now *between* a kernel instruction and a user instruction on possibly different processors, where no serial-system-call invariant helps — so here the ordering is explicit, and the fence is the whole mechanism.

Its purpose is the cheapest call in the system: the one that is not made. A user wrapper decides whether to ask the kernel at all:

```c book/kern/devloop/user/threads.c
static i64 unpark(volatile u32 *at, u64 n) {
    if (nobody_sleeps(at)) return 0;
    return SYS(UCALL_UNPARK, at, n, 0);
}
```

A changer of a word wakes whoever sleeps there, and the waking is a system call even when nobody sleeps — a trip to the first processor, on another processor 5.2 µs from a small core. In programs that change shared words all the time and rarely have sleepers (queues, counters, status flags), the `asleep` counter says *before* the call that it would wake nobody, and the call is skipped.

## 7. Waiting in place: UMONITOR, UMWAIT and a budget

On the first processor, a waiting thread sleeps in the kernel and is woken by `unpark`. On the other processors there is a cheaper way, and the processor itself provides it: `UMONITOR` marks an address range, and `UMWAIT` rests — the processor stops, in a state of its own choice — until something writes that range, an interrupt arrives, or a time limit ends. The whole wait happens in the user program, without a system call, without emptying the processor's address translations, without the 5.2 µs.

The user half is `wait_in_place` (`book/kern/devloop/user/inplace.h`), and three parts of it deserve words.

**First watch, then look.** The loop is ordered:

```c book/kern/devloop/user/inplace.h
    do {
        /* first watch, then look: a write in between ends the rest at once */
        umonitor(at);
        is = *at != value;
        if (!is) umwait(DEEP, end);
    } while (!is && tsc() < end);
```

`UMONITOR` arms the watch, then the word is read, then the rest begins. A write between arming and reading ends the rest immediately; a write after the read is seen by the next turn of the loop. Nothing is lost in either order.

**The kernel's permission, not the program's.** `in_place` is 0 unless the kernel turned the feature on, and every wait checks it. A wrong address would end the program, so the first wait at each word goes through the kernel's `park`, which says `-EFAULT` for a bad one; only words the kernel has accepted may be waited on in place (`worth_known` remembers which). A wait that ended *without* the word changing — the time ran out — makes the next 1, 3, 7 … 63 waits at that word go to the kernel instead: the table `words[256]` counts misses and backs off exponentially, because a word that changes nothing is a word the processor should not be watched for.

**A published budget.** Waiting in place is free for the program and expensive for the kernel's accounts: a thread that rests is not paused and not scheduled, and if it rests for ever, nobody notices. So the kernel publishes, per processor, until when the thread that is there may wait in place (`until[]`, written by `proc_given` in `proc.c`): a fifth of the thread's whole limit, minus what it has had without a pause. A thread that waits past the budget takes its next wait to the kernel, and that counts as a pause.

The feature is built, measured (a film loses no picture and needs half the trips between processors, run 50, W6) and **off by default**, because no watt was saved by it; the recommendation is to turn it on for speed between threads, not for the battery.

## 8. Who kept whom waiting

The shares rule makes a promise: a ready program is late only when others had the processor. When the promise breaks, the question is *who had it*. `waited.c` answers it with evidence: whenever a program got the processor more than 8 ms after it was ready (`OVER_NS`), the kernel notes who had the first processor in the turns before, from a ring of the last 256 turns (turns of one program that begin within 1 ms share an entry; the ring is read only when somebody was late). The answer can name the kernel's own loop, a specific program, or the rest; `bench.waited()` shows it. A latency number without an owner is a guess; this is the piece that turns the scheduler from a rule into a measurable one.

The threshold of 8 ms is itself a measured decision: seven programs with 1 ms each are enough to make a picture late, so the ring has to notice sums smaller than any single offender.

## 9. How all of it is tested

The program `threads` (ticket F12-V8, `book/kern/devloop/user/threads.c`) is both a test and an executable specification of everything above. Its modes name the property each one checks:

| Mode | What must hold |
|---|---|
| `turns N` | two threads wake each other N times; each hand-over is one park and one unpark |
| `lock` / `race` | four threads add to one sum: with the lock nothing is lost, without it something is |
| `late` | the unpark before the sleep wakes nobody; `park` returns `-EAGAIN`, not forever |
| `time` | `park` ends when its time is over, and not before (30 ms takes 30 ms) |
| `wake` | `wake()` ends a `wait()` of the first thread, also if it came before |
| `most` | the 17th thread is refused (`-EAGAIN`), no more than 16 beside the first |
| `fault` / `exit` / `spin` | a faulting, exiting or endlessly calculating thread ends the whole program |
| `wrong` | every impossible argument is refused with the right error |
| `send SERVICE N` | four threads ask a service; each answer arrives once, and each thread's questions keep their order |
| `storm SEED SECONDS` | six threads do all of the above in random order for seconds, and check every result |

`storm` deserves a sentence of its own, because it is the mode that found mistakes the single-purpose modes did not: it mixes locks, shared pages, memory that is given back, child threads, floating-point state and timed parks in one random stream, and verifies the invariants at the end — the sum under the lock, each thread's words, each thread's own `self` and pid. A scheduler and a primitive like `park` are correct only until a combination nobody wrote down appears; `storm` writes the combinations for us.

On several processors the same program adds `same` (four threads touch the same new pages at once; every word that was written stays), `stale` and `away` (a page is given back while another thread reads it; the old contents must never be seen again), `clocks` (readings of the two clocks from eight threads never lie about their order), and `beside` (one thread calculates 10 of every 20 ms; another wakes every 3 ms and must not be late by more than 5 ms). Those modes belong to the lending of processors and are described in the earlier report; they are named here because they exercise the same accounts and the same sleeps from the other side.

## 10. What is known, what is guessed, what is next

**Known, with evidence.** The shares rule and its three corrections (one account per program, the bound of `ahead` ms, idle time in the accounts) make the desk answer after 95 ms instead of 970 beside six busy threads, and after 48 instead of 88 beside one calculation, on the laptop, in run 50. `park`/`unpark` lose no wakeups, by design (section 4.1) and by test (`late`, `storm`, `itself`). The `asleep` counter's write-then-read order makes the user-side `unpark` skip safe. Waiting in place works on the laptop and halves the trips between processors (run 50, W6). Who kept whom waiting is recorded above 8 ms.

**Known, and deliberately not on.** Threads on other processors and waiting in place are built and off, until Manuel decides; the numbers that argue for each are in section 7 and in the seats report. The bound of 45 ms in front (`ahead`) is measured better than the 5 it replaces but is not yet the start value, because `procs_rested` (idle time in the accounts) has to be confirmed on the laptop first — in the simulator, without it, a program that needs little and often stood still for 37 ms.

**Guessed, not measured.** What the `asleep` counting costs when words change in thousands per second is folded into the `bench.waited` measurements but has no number of its own. Whether 16 threads per program is the right ceiling has never been argued; it was chosen so that a program cannot fill the table.

**Next, in the order of the roadmap.** Confirm `procs_rested` on the laptop, then make 45 ms the start value (branch `smp-ahead-45`). Then the cost of `bench.waited()` itself, measured by the script that compares kernels before and with it. The queue of sleeps in `unpark` walks the whole process table per sleeper; if programs with many threads and many waiters appear, the walk will be the next thing to measure, and only then to change.

**To read.** In the reader: ticket F12-SMP's guide, sections 17 to 21 (the rules and their measurements) and ticket F12-V8's guide, sections 9 and 11 (threads, park, the tests). The diary entries of 26 December 2026, above all entry 178 (*One millisecond in twenty-two*) and entry 191 (*Waiting that counted as work*). In this vault: [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]] (the seats protocol and the measurements behind section 2.3), [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]] (resting), and [[PROJECT REPORT - F12-OS - A kernel that is built on the machine it runs on]] (how a new kernel reaches the laptop that runs these tests).

Related notes: [[PROJECT REPORT - F12-OS - What a language asks of a kernel when it brings its own scheduler]], [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep]].

> [!note] 2026-12-27 · Corrections from the source and run logs
> See [[PROJECT REPORT - F12-OS - What happens between a store and a running thread]] for the worked examples and evidence. The limit is 16 threads **including** the lead. A turn charges elapsed time, not a fixed millisecond, and siblings can use its remainder. The kernel compares the user word once; after resumption it checks `parked` and the deadline. Lock state 2 requires a wake attempt, not necessarily an actual sleeper. Run 50, generation 174 already started with shares and a 45 ms allowance.
