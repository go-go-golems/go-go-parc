---
title: "Capabilities and calls in a Linux kernel module"
aliases: ["gcap", "A kernel layer for Genode on Linux", "GENODE-069"]
tags: [article, project, linux, genode, kernel, ipc, capabilities]
type: article
status: active
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-065, GENODE-069]
---

# Capabilities and calls in a Linux kernel module

Genode is an operating system built from many small programs that may only use what they were explicitly given. It can also run on top of Linux, where each of its programs becomes a Linux process. We tried this with a complete desktop, and it stopped at the sixth application, because one central process had reached the limit of 8,191 open files. No file was the reason for most of them. They were sockets, and Genode uses them because Linux has no better way to represent a permission that can be passed on.

This report describes a kernel module, `gcap`, that gives Linux such permissions and the calls that go with them. It begins with two texts by another author, a guide and a prototype named CapRPC, and explains what running them showed. It then covers why the existing Binder driver of Linux is not sufficient, how the new module works, and how its tests were tested.

Everything ran in a virtual machine. Genode does not use the module yet.

> [!warning] Corrected later
> Three statements in this report are wrong: that the cost of two processors cannot be avoided (section 5), that `TASK_KILLABLE` is a suitable way to wait (section 8), and that CapRPC is by another author. See [[PROJECT REPORT - GENODE-070 - Handing the processor from caller to server - A Technical Deep Dive]], section 9.

> [!summary]
> - **10,000 permissions need no open file.** With sockets, every object that a process creates costs it two.
> - **A call takes 1.8 µs instead of 4.9 µs** when both processes share a processor, and 6.0 µs instead of 10.1 µs when they do not. This counts only the work of the kernel. A complete Genode call took about 15 µs.
> - **Binder almost fits.** It fails at one requirement: a thread with an unanswered call receives no further one, and Genode's central process depends on that.
> - **The scheduler of the prototype passed its tests without having any effect.** One constant had the value of another kernel version.
> - **The tests of the module find planted faults.** All five were detected, two of them only by the debugging functions of the kernel.

## 1. Permissions that can be passed on

A **capability** is a reference to an object that also is the permission to use it. A program that holds the capability of a file service can call the service. A program that does not hold it has no way to name the service at all. Capabilities can be passed on in messages, and this is how a program receives its rights.

A **call** sends a message to the object behind a capability and waits for the answer. Two properties make this secure, and a kernel has to guarantee both:

- **A capability cannot be invented.** A program names its capabilities by numbers. The number is an index into a table that belongs to this program and is kept by the kernel. Any other number leads to an empty entry.
- **The receiver learns which object was called.** The owner of an object gives it a number, called the **badge**. The kernel delivers the badge with each call. The caller neither sees nor chooses it.

One example is used in the rest of this report. A program *Tasks* holds capability 7. It refers to an object of the program *Store*, which gave it the badge 1007. When Tasks calls capability 7, Store receives the message together with 1007 and knows which of its objects is meant.

Linux has something similar. A file descriptor is also an index into a table that the kernel keeps for a process, and it can be sent to other processes through a Unix socket. Genode builds on that.

## 2. How Genode does it with sockets

For each object, Genode on Linux creates a pair of connected sockets. The owner keeps one end and waits for messages there. The other end is the capability. Passing on a capability means sending this descriptor.

```mermaid
flowchart LR
  subgraph T["Tasks"]
    C["descriptor 7"]
  end
  subgraph S["Store"]
    L["descriptor 12"]
    R["descriptor 13"]
    E["epoll: which of my<br/>sockets has a message?"]
  end
  C --- P(("pair of<br/>sockets"))
  R --- P
  P --- L
  L --> E
```

This is a correct implementation. The kernel guarantees that nobody can invent a descriptor, and the socket on which a message arrives identifies the object. It has two costs.

**Open files.** The owner of an object holds two descriptors for it: the end where it listens, and the end that it hands out. *Core* is the central process of Genode. It owns the objects for all memory, threads and sessions of the whole system. With three applications running, it had 5,719 open files:

| Open files in core | Number |
|---|---|
| Sockets | 4,316 |
| Memory files and program files | 1,398 |

A piece of memory that can be shared is a file without a name on Linux, and it needs a descriptor as well. Each piece of memory therefore costs core three. At the sixth application the limit was reached, and core could no longer create anything.

**Time.** The answer also needs a way back. For every call, Genode creates another pair of sockets, sends one end along, waits at the other, and closes both afterwards. The receiver first asks `epoll` which socket has a message, and then fetches it. Together this makes nine system calls for each call.

## 3. The starting point: CapRPC

The guide *Fast local RPC on Linux* and the program CapRPC propose to move this into the kernel. They consist of three parts that can be used separately:

1. **A device `/dev/caprpc`** with a table of capabilities for each process. A process calls, receives and answers through it.
2. **A scheduler** for Linux's `sched_ext` interface, which allows a scheduler to be loaded as a small verified program. It is told that a call is taking place, and runs the called process next.
3. **A shared budget of processor time.** The time that a server spends on a call is charged to the caller.

According to its documentation, neither the module nor the scheduler had ever been run. That was the first thing to change.

A fault in a kernel module can stop the machine or damage its data. All experiments therefore run in a virtual machine without disk and network. It starts a Linux 6.18.71, compiled for this purpose, runs one test program, and ends after some seconds. The processor executes it directly through KVM, so that times are meaningful.

The module worked at the first attempt. The scheduler needed a closer look.

## 4. A scheduler without effect

The test of the scheduler uses one processor and three processes: a caller, a server, and a competitor that calculates without pause. When the caller wakes the server and goes to sleep, two processes are ready to run. The simple rule *first come, first served* chooses the competitor, which then runs for its whole time slice of 2 milliseconds. The scheduler of CapRPC should put the server at the front of the queue.

The test reported success:

```
PASS: live scheduler, nested accounting, quota gating, detach and restart
```

The measurements of the same run did not agree with this:

| Rule | Median of a call | The server ran next |
|---|---|---|
| First come, first served | 2000 µs | 0 of 224 |
| Server first | 2000 µs | 0 of 224 |

The rule *server first* made no difference at all. The test had checked how often the scheduler asked for the front of the queue, and it had asked every time. The kernel had ignored the request.

The reason was one line. A program for `sched_ext` marks this request with a bit named `SCX_ENQ_HEAD`. The source contained its value as a number, bit 4. In Linux 6.18.71 it is bit 16. There, bit 4 belongs to a process that moves to another processor. The kernel accepts the request without an error and does not put anybody first.

The correction does not contain a better number. A kernel can describe its own types and constants in a format called BTF, and the loader can insert the value of the running kernel into the program:

```c
#define SCX_ENQ_HEAD \
    __builtin_preserve_enum_value(*(enum scx_enq_flags___kernel *)SCX_ENQ_HEAD, 1 /* its value */)
```

The second argument matters. With 0, the function answers whether the constant exists, which is 1 for every kernel that has it. My first version had 0 and was as ineffective as the original.

| Rule, after the correction | Median of a call | The server ran next |
|---|---|---|
| First come, first served | 2000 µs | 0 of 224 |
| Server first | 3.7 µs | 180 of 224 |

The remaining 44 cases are intended. After several preferred turns, the competitor must run as well.

The test now demands that the server really runs next in most cases. Applied to the old result, it fails.

This result looks like a reason to use such a scheduler. It is not, as the next section shows.

## 5. Where the time of a call goes

One test program measures seven ways to send 4 bytes to another process and to receive 4 bytes. The row *Genode* repeats the system calls of Genode's own source file, without the rest of Genode.

| Mechanism | One processor | Two processors | One processor with a competitor |
|---|---|---|---|
| Shared memory and futex | 1.6 µs (2.8) | 5.6 µs (10.3) | 1.6 µs (2.7) |
| **gcap** (section 7) | **1.8 µs (2.6)** | **6.0 µs (9.0)** | **1.7 µs (2.7)** |
| CapRPC | 1.8 µs (2.6) | 5.7 µs (8.2) | 1.9 µs (3.1) |
| One kept pair of sockets | 2.1 µs (3.5) | 6.5 µs (11.2) | 2.2 µs (3.5) |
| Genode, kept answer channel | 2.7 µs (3.7) | 7.1 µs (10.0) | 3.0 µs (4.0) |
| Binder | 3.2 µs (4.9) | 8.2 µs (13.9) | 3.5 µs (6.9) |
| Genode | 4.9 µs (7.7) | 10.1 µs (15.4) | 5.3 µs (7.6) |

*Median time until the answer has arrived, 30,000 calls in each of three rounds. The first value is from the run with the least other activity on the laptop, and the value in brackets is the highest of four runs. Differences of a few tenths of a microsecond mean nothing. The order of the rows Genode, Binder and gcap was the same in all runs.*

Three things can be read from this table.

**Most of Genode's additional time is spent on the way back.** *One kept pair* uses the same kind of socket and takes less than half of Genode's time on one processor. The difference is the pair that is created for each answer, the descriptor that travels with the message, and the additional question to `epoll`.

**Two processors are slower than one.** A sleeping processor has to be woken by another one, and this adds at least 4 µs to every mechanism. No design of messages can avoid it.

**The normal scheduler already does the right thing.** The last column has a competitor on the same processor, as in section 4. Most mechanisms become only slightly slower, and none waits for a time slice. Linux gives a process that has slept precedence over one that has calculated all the time. The factor of 500 in section 4 exists only in comparison with the simplest possible scheduler. A scheduler of our own would solve a problem that this desktop does not have, so I left the second and the third part of CapRPC out.

### Keeping the way back

The row *Genode, kept answer channel* is tempting. It needs no kernel module: the caller creates the pair of sockets once and uses it for all further calls. There are two ways to do this, and each has a price.

- **One channel for all servers of a thread.** A server that once received the channel can keep its end. It could later answer a call that the thread has made to somebody else. The new pair for each call prevents exactly this.
- **One channel for each server.** This is safe, but it needs more open files, and these are what the desktop ran out of.

So sockets can be made faster or more economical, and not both without giving up a guarantee.

## 6. Why not Binder

Linux already has a driver for capabilities and calls. **Binder** was developed for Android and is part of the kernel. Its capabilities are entries in a table, and it is used by a great number of devices. If it fits, a new module is a mistake.

I wrote a test with the requirements of Genode as questions. Binder met almost all of them:

```
BINDER yes   the same capability has the same handle again
BINDER yes   a guessed handle is refused
BINDER NO    a thread gets the next call while an earlier one is still unanswered
```

The last line decides. Genode delivers events in the following way. A program calls core with the question *is there anything new?* and waits. If nothing has happened, core does not answer. It remembers the caller and turns to the next call. When an event occurs, perhaps minutes later, core answers the old one. The source of core says this explicitly:

```cpp
_entrypoint.omit_reply();                                                /* no answer now */
...
_entrypoint.reply_signal_info(_reply_cap, context.imprint(), context.cnt());  /* later */
```

Nearly every program has such a call open at any time, and a single thread of core holds all of them. In Binder, each thread has a stack of calls it is working on. While this stack is not empty, the thread gets nothing new, and only the same thread may answer. Core would need one thread for every waiting program.

There is a second difference. Binder gives a call to any free thread of the receiving process. In Genode, an object belongs to one particular thread, and programs rely on the fact that two calls to it never run at the same time.

Both are sensible decisions for Android. They are built into the core of the driver and cannot be configured.

CapRPC does not have these two restrictions, but it holds only one call for each server. If a second program calls in the meantime, it gets the error *busy*. In a test with six callers, 45,347 calls were answered and 10,749,936 were refused. It also transfers exactly 4 bytes and no capabilities.

## 7. The module gcap

`gcap` keeps the three central ideas of CapRPC: the table for each process, the badge, and a number for each open call. It replaces what lies in between. The module has about 700 lines and nine operations.

```mermaid
sequenceDiagram
  participant T as Tasks
  participant K as gcap
  participant S as Store
  S->>K: SERVE(wait)
  Note over S: sleeps
  T->>K: CALL(handle 7, "read", capability 9)
  Note over K: 7 in the table of Tasks is object O.<br/>9 is object X. Both are found here.
  K->>S: badge 1007, token 12, "read", capability 4
  Note over T: sleeps
  Note over S: 4 is X in the table of Store
  S->>K: SERVE(answer 12: "milk", wait)
  K->>T: "milk"
  Note over S: sleeps
```

**Handles are translated.** Tasks sends its capability 9, and Store receives it as 4. Both numbers refer to the same object in the kernel. If Store already had this object in its table, it would receive the number it already has. This gives Genode something it depends on: when a program gets back a capability of its own, it recognizes it by the number.

**The token identifies an open call.** Store may leave call 12 unanswered, accept 13 and 14, and answer in any order. In the test, one thread accepts 50 calls, serves somebody else in between, and answers the 50 backwards.

**One operation answers and waits.** A server does both alternately all the time. Combining them saves one system call in each round, so that a complete call needs two instead of nine. It also helps the scheduler: when the module wakes the caller, it can say that the server is about to sleep.

**Memory becomes an object too.** `GCAP_FILE` places a memory file into the table, and the owner can close its descriptor. A program that wants to use the memory gets a descriptor with `GCAP_OPEN` and can close it after mapping. 2,000 pieces of memory leave the number of open files unchanged.

**A single object can be withdrawn.** All callers that still wait in the queue for it receive an error, and so does everybody who calls it later. The other objects of the server are not affected.

In comparison:

| Requirement of Genode | Sockets | Binder | CapRPC | gcap |
|---|---|---|---|---|
| Capabilities without open files | no | yes | yes | yes |
| Several capabilities in a message | yes | yes | no | yes |
| The owner recognizes its own | yes | yes | no | yes |
| Many callers wait for one server | yes | yes | no | yes |
| An object belongs to one thread | yes | no | yes | yes |
| Calls stay open and are answered later | yes | no | no | yes |
| Withdrawal of a single object | yes | yes | only all | yes |
| Memory without open files | no | no | no | yes |

## 8. Who may touch a message

The difficult part of such a module is not the transport. Caller, server and other threads can do something at the same time, and each of them can be killed at any moment. In a kernel, a mistake here means that memory is used after it was given to somebody else.

Each call is one structure, the **request**. Three parties can refer to it: the caller, the queue of the server, and the table of accepted calls. Each counts as one **reference**. The memory is released when the last reference is given back, regardless of who that is.

```mermaid
stateDiagram-v2
  [*] --> QUEUED: caller fills in the message
  QUEUED --> ACCEPTED: server takes it
  QUEUED --> ABANDONED: caller is killed
  QUEUED --> DONE: object withdrawn, or server ends
  ACCEPTED --> DONE: answer, or server ends
  ACCEPTED --> ABANDONED: caller is killed
  DONE --> [*]
  ABANDONED --> [*]
```

The state determines who may use the message inside of the request. Before `QUEUED` it is the caller, in `ACCEPTED` the server, and from `DONE` on the caller again. At no time are there two, so the message itself needs no lock.

This holds only if the caller sees the complete answer as soon as it sees `DONE`. A processor may make two writes visible to others in a different order. The server therefore writes the state with an operation that guarantees that everything before it is visible first, and the caller reads it with the counterpart:

```c
smp_store_release(&r->state, DONE); /* the caller reads the message after this */
...
wait_event_state(r->wait, smp_load_acquire(&r->state) == DONE, TASK_KILLABLE | TASK_NOLOAD)
```

Three situations need particular care.

**Two threads answer the same call.** The token is removed from the table with `xa_erase()`. This function returns the entry to exactly one caller and nothing to all others. The second answer gets the error *no such call*.

**The caller is killed while the server works.** The request changes to `ABANDONED`, and the caller gives back its reference. The table of accepted calls still has one, so the memory remains valid. The server answers normally and does not notice anything.

**The server ends.** When the last descriptor of its session is closed, the module ends all waiting and all accepted calls with an error. Nobody waits for a process that no longer exists.

### A caller that never wakes

The first version contained a fault in one word. The caller sleeps so that only a deadly signal can interrupt it, because a Genode call does not end early. The function that woke it was `wake_up_interruptible_sync_poll()`. As its name says, it only wakes those who sleep interruptibly. Every call would have waited for ever.

The compiler reported something else in that line, a missing constant. Only while correcting that did I read the line completely.

A second detail of the same sleep appeared later. Linux counts a process that cannot be interrupted as load, because it usually waits for a disk. In Genode, nearly every program has a call to core open all the time. An idle system would have shown a load of several dozen. The flag `TASK_NOLOAD` in the line above prevents this, and a test looks at the state of 50 waiting callers.

## 9. Testing the tests

The test program asks the questions from section 6 and then does what no well-behaved program does. It passes invalid addresses, kills callers and servers in the middle of a call, and lets 18 threads create, pass on, withdraw and drop the same 32 objects for four seconds.

That these tests pass says little on its own. A module that uses released memory often works, since the old content is usually still there. The tests therefore also run on a second kernel with debugging functions. It surrounds memory with forbidden zones and marks released memory (KASAN), checks the order of locks (lockdep), and searches for memory that nobody refers to any more (kmemleak). Calls are about twenty times slower there.

Both modules passed without a complaint. To find out whether a complaint would have appeared, I planted five faults, one at a time:

| Planted fault | Found by |
|---|---|
| The queue does not count its reference | KASAN: `slab-use-after-free in do_call` |
| Capabilities of a message are never given back | kmemleak: `unreferenced object` |
| Memory is requested while a lock is held that forbids sleeping | `BUG: sleeping function called from invalid context` |
| Two answers can get the same request | the test *nobody can answer twice*, then KASAN |
| The caller is not woken, as in the first version | the test does not end |

The third fault showed a gap in the tests. The kernel complained, and the test program still ended with `GCAP_PASS`, because a program does not see the messages of the kernel. The script that starts the virtual machine now searches them and fails if it finds a complaint.

## 10. What this means for Genode

The first part of the plan is done: a module with the required properties, tested in a virtual machine. What follows is the replacement of the sockets in Genode. It is limited to the part of Genode that adapts it to Linux. Applications and services do not change.

| In Genode for Linux | Today | With gcap |
|---|---|---|
| Calling and serving | `sendmsg`, `recvmsg`, `epoll_wait`, a pair of sockets for each call | `CALL`, `SERVE` |
| Creating an object | a pair of sockets, and a message to the thread that waits in `epoll` | `OBJECT`, from any thread |
| A capability | number of a descriptor | handle |
| First capability of a new program | inherited descriptor 100 | inherited session with the parent as its first handle |
| Memory in core | three descriptors | an entry in the table |

The steps are:

1. Two small Genode programs call each other in the virtual machine, once with sockets and once with `gcap`, and must produce the same output.
2. The existing tests of Genode for Linux run with both.
3. The desktop starts in the virtual machine, with more than five applications. Open files and the time of a call are measured again.
4. Only after a review is there a decision about using the module outside of a virtual machine.

Sockets remain the default. The choice is made when Genode is compiled.

**What can be expected.** The number of open files in core should fall from thousands to some dozens, since sockets and memory files were 5,714 of the 5,719. The gain in time is smaller. A complete Genode call took about 15 µs on the laptop, and the module saves about 3 to 4 µs of that on a quiet machine. The rest is work of Genode itself. The first number is a calculation until step 3 has been done.

**What does not benefit.** The same applications also run on Linux without Genode, as described in [[PROJECT REPORT - GENODE - Moving a browser desktop from Genode to Linux - A Technical Deep Dive]]. A request there takes 380 to 470 µs, and the kernel's part of it is a few per cent. The number of open files is not a problem either. That desktop stays as it is.

## 11. Limits

- **The module has only run in a virtual machine.** It has about 700 lines that nobody else has read. A fault in it can affect the complete system.
- **Tests cannot prove the absence of a race.** The debugging kernel reports a fault only if it occurs. A further kernel with KCSAN would find some that have no consequence during the test.
- **A program cannot wait for `gcap` and for ordinary files at the same time.** `poll()` is missing. A program that needs both requires a second thread until then.
- **There is no limit for each program yet,** except for 262,144 handles. The memory is charged to the control group of the process.
- **Linux may get its own solution.** A new version of bus1, which has similar aims, was [proposed for the kernel in 2026](https://lwn.net/Articles/1065881/). Since Genode needs only nine operations, the module could be replaced by it.

## 12. Rules worth keeping

**Check the effect and not the request.** The scheduler asked for the front of the queue every time, and its test counted that. Only the question of who ran next showed that nothing happened.

**Do not copy constants of an interface that is still changing.** `sched_ext` allows its bits to move between versions. If a value can be read from the running kernel, it should be.

**Compare with what is already there.** The factor of 500 against a simple scheduler shrank to almost nothing against the scheduler that every Linux uses.

**Test an existing solution with your hardest requirement first.** Binder answered six of seven questions with yes. The seventh was the one that counted, and it could have been the first.

**Plant a fault before trusting silence.** Planting five faults took a few minutes, and one of them showed that the test script did not listen to the kernel.

**Measure again before explaining a difference.** In the first measurement, the kept answer channel seemed to bring little. I explained a second and better value with other work on the machine, for which I had no evidence. Three further runs showed that the first value was the exception. The absolute times changed by up to half between the runs, and the ratios remained.

## Where to find it

Everything is in the ticket GENODE-069 of the repository `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4`, on the branch `genode-069-kernel-rpc`. The branch has not been pushed.

| Part | File in the ticket |
|---|---|
| Interface and module | `sources/gcap/gcap.h`, `sources/gcap/gcap.c` |
| Tests of the module | `scripts/07-gcap.c` |
| Planted faults | `scripts/09-plant-fault.py` |
| Test of Binder | `scripts/06-binder.c` |
| Measurement of a call | `scripts/02-costs.c`, `scripts/08-read-costs.py` |
| Correction of the scheduler | `scripts/patches/01-head-flag.patch` |
| CapRPC and the guide, unchanged | `sources/caprpc`, `sources/linux-rpc-guide.md` |
| Plan for Genode | `design-doc/01-capabilities-and-calls-between-linux-processes.md` |
| Results of all runs | `sources/runs` |

To repeat it:

```sh
scripts/01-kernel.sh plain              # once, 12 minutes
scripts/04-guest.sh gcap plain          # tests, some seconds
scripts/04-guest.sh costs plain         # measurements
scripts/01-kernel.sh debug              # once, 12 minutes
scripts/04-guest.sh gcap debug
FAULT=twice NAME=fault-twice scripts/04-guest.sh gcap debug    # must fail
```

### Related notes

- [[PROJECT REPORT - GENODE-065 - Running a Genode desktop as Linux processes - A Technical Deep Dive]] describes the desktop that ran out of open files.
- [[PROJECT REPORT - GENODE - Moving a browser desktop from Genode to Linux - A Technical Deep Dive]] describes the same applications on Linux without Genode.
