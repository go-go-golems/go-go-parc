---
title: "GLIMMUNG-OS - Porting the nucleus to AArch64"
aliases: ["The same kernel on another processor", "Glimmung OS on AArch64", "One nucleus on two processors", "Porting the nucleus"]
tags: [project, operating-systems, glimmung, aarch64, x86-64, portability, code-review]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T18:21-05:00
commit: 0a7bc53
code: https://github.com/go-go-golems/glimmung-os/tree/0a7bc53
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Porting the nucleus to AArch64

A colleague had left us a pull request: 20 commits, a kernel for Arm processors, nine chapters of documentation, 28 simulated machines that all did what they should. Git merged it into our system without a single conflict. Then we built it:

```text
ld.lld: error: undefined symbol: process_first
ld.lld: error: undefined symbol: nucleus_lock
ld.lld: error: undefined symbol: processors_start
ld.lld: error: undefined symbol: processes_run
```

While the branch was open, our kernel had learned to run programs. Its first function, which both sides share, now called these four. For Intel they exist, in files that the build for Arm did not know. Git compares lines of text, and no line had been changed on both sides.

Four empty functions would have made it link, and there would have been an Arm kernel without programs. We did something else, and on the same evening the Arm kernel said this:

```text
nucleus: program 2, trouble, has failed: trap 14 at 400030, address 0
init: everybody who misbehaved has ended, and nobody else
nucleus: end of run, 64548 frames are free
```

A program had written to address 0, and was ended. Nobody else noticed. The program, the test that expects "trap 14", and the kernel code that ends it are the same files as on the Intel laptop for which they were written.

This report explains what a kernel really needs from its processor, how small that part is, and why the worst mistake in the pull request is one that no test of ours can show.

> [!summary]
> - A merge without a conflict says nothing about whether two changes fit together. Ours was missing a *list of what a processor has to provide*. The list is now nine header files with 143 lines.
> - Isolated programs need four things: two levels, translated addresses, traps, and an alarm. Both processors have all four, in different forms.
> - The worst mistake in the pull request cannot be seen in our simulator. One processor waited for a word in memory that another had only written into its cache, and the simulator has no caches.
> - Two mistakes that cost us time were described in comments that we had read. Both are checks of the build now.
> - Everything here was seen in a simulator. No Arm processor has run it.

## Who is there

Glimmung OS is an operating system for one laptop, a Framework Laptop 12 with an Intel processor of the kind **x86-64**. It is meant to be read as much as to be used. Its kernel is called the **nucleus**, and it is small: it decides who owns which memory, which program runs next, and who may send a message to whom. Drivers, the web server and JavaScript are programs outside of it. The first program is `init`. It starts all others.

**AArch64** is the other common kind of processor, in phones, in many newer laptops and in Arm servers. A file compiled for one kind is meaningless to the other. The source can be the same, as far as it speaks of things that both have.

Three pieces of software appear in this report:

| Name | What it is |
|---|---|
| nucleus | the kernel. One source, compiled once for x86-64 and once for AArch64 |
| programs | `init`, `trouble`, `client` and others. They are protected from each other |
| monitor | a second, separate kernel for development. It gets a processor of its own in the same machine, and looks at the nucleus from outside. The pull request had a small one for AArch64 |

There is no Arm computer in this story. We used QEMU, a simulator. It reads each Arm instruction and does on our Intel computer what an Arm processor would do. Remember this, because it decides what we may claim at the end.

## What a kernel needs from a processor

Think through what has to happen when a program writes to address 0, and count what the kernel cannot do by itself.

**It must not run at the same level as the program.** If the program could switch off interrupts or change the memory tables, no protection would last. x86-64 calls the two levels ring 3 and ring 0. AArch64 calls them EL0 and EL1.

**The address must be looked up.** Memory is divided into frames of 4096 bytes. A program's address is translated by tables that the kernel has written, one set for each program. If the last table has no entry for an address, the instruction fails. For address 0 there is never an entry.

**Somebody must be called.** The processor stores where it was and jumps to a place in the kernel. This is a **trap**. The same mechanism serves for a program that wants something: it executes `int $0x80` on the one processor and `svc #0` on the other.

**A program that never fails and never asks must be interrupted as well.** So there is a timer, and its interrupt is a trap, too.

That is all. What the kernel then does is about its own records: end the program, give back its pages, tell `init`, choose the next one.

```mermaid
flowchart TD
    P["program: writes to address 0"] --> T
    subgraph own["own code for each processor"]
      T["trap entry: store all registers<br/>in the record of the program"] --> N["say which trap it is: 14"]
    end
    N --> S
    subgraph shared["the same source for both"]
      S["program_stopped: a call, an alarm, or a mistake?"] --> E["process_end: give back pages,<br/>tell init"]
      E --> C["processes_run: who is next?"]
    end
    C --> G
    subgraph own2["own code for each processor"]
      G["program_goes_on: load all registers"]
    end
    style shared fill:#dff0d8,stroke:#3c763d
```

The part in the middle belongs to the folder `nucleus/`, whose shared files have 1,851 lines, with comments. Everything that a kernel needs for one processor is in `arch/`: besides the traps also page tables, timer, serial port and the start of other processors. That is 1,089 lines for x86-64 and 973 for AArch64.

### One entry, twice

The clearest difference is an entry of a table. Suppose the page at `0x40200000` holds a program's data. The program may write there, and must not run it as code.

```text
x86-64    8000000040200007    bit 1 is set:     writing is allowed
AArch64   0060000040200f47    bit 7 is NOT set: writing is not forbidden
```

A kernel that says `entry | WRITE` is already a kernel for one processor. Ours now says what it means:

```c
*entry = page_entry(frame, MAP_WRITE | MAP_NO_RUN | MAP_USER);
```

and each processor has its own `page_entry()`. The one for x86-64 only combines the bits. The one for AArch64 translates.

### Which number does a mistake have?

x86-64 numbers its traps, and 14 is the one for a failed address. AArch64 has no such numbers. It gives a class instead, `0x24`, in a register. `init` compares the number in the report with the one that it expects.

We could have invented numbers of our own. Then somebody with Intel's manual open would have to translate every line of the laptop's log. So the numbers of x86-64 count on both, and the Arm side makes 14 out of `0x24`. The original value is kept beside it.

### The trick with one register

One place in the shared code was tied to x86-64 without looking like it. A waiting program was recognized like this: the number of its call is still in the register RAX. As soon as it has an answer, the answer is there instead.

(The registers of a waiting program lie in its record, so "in RAX" means: at the place for RAX there.) On AArch64 the number is in x8, and the answer comes in x0. The number never disappears, so every program would seem to wait for ever. The function that looks for an answer now simply returns whether there was one. Nobody would have called the old way a mistake. It worked, and only the second processor showed that it had been a trick.

## The list that was missing

The pull request had solved the problem of the two processors where it appeared. Eight shared files had lines like this in the middle:

```c
#if defined(__aarch64__)
#include "../../arch/aarch64/arm.h"
#else
#include "../../arch/x86_64/cpu.h"
#endif
```

Each one was reasonable. Together they had no place where it said what an Arm processor still owes the kernel. When the kernel began to need a timer, a second level and a way to call, nobody on either side could see it.

Now nine headers in `arch/` make that choice, and nothing else does. A test searches the source for such an `#if` in any other file and fails if there is one. Each header begins with the list of what both processors provide, in sentences about the result:

```text
code_ready(from, bytes)   what was written there can be executed
tables_use(tables)        the tables of a program, or the kernel's own
alarm_at(ticks)           an interrupt at this time
```

The order of the work mattered as much as the headers. First, only x86-64 went behind them, and all of its tests ran. Only then did the first line for AArch64 change. If something had failed at the first step, it could not have been the new processor.

## The mistake that no test shows

At the start, nucleus and monitor have to meet. The nucleus begins on processor 0, which starts processor 1 for the monitor, and waits until the monitor changes a word in memory:

```text
processor 1:   ready = 1;
processor 0:   while (!ready) {}
```

This had worked in every run. It would probably not have worked on a real machine.

A processor does not write to memory directly. It writes into its **cache**, a small and fast copy of some memory. The caches of several processors agree with each other by themselves, so usually nobody has to think of this. But a processor begins with its caches off. It switches them on together with its page tables, and each one does that for itself. The monitor did it first, and then wrote the word. Processor 0 was still at the step before, waiting, and its caches were off:

```mermaid
sequenceDiagram
    participant P0 as processor 0, caches off
    participant M as memory
    participant C as cache of processor 1
    participant P1 as processor 1, caches on
    P0->>P1: begin
    P1->>C: ready = 1
    loop until its time is over
      P0->>M: ready?
      M-->>P0: 0
    end
    Note over M,C: what is missing: send this line to memory
```

The value may stay in the cache for a long time. Processor 0 reads memory, finds 0, and gives up in the end.

The repair is one instruction, `dc cvac`, which sends a line of the cache to memory, and a second one, `dsb sy`, which waits until it is there. We found the mistake by reading. DeepSeek, a language model to which we had given the code separately, named the same line. **QEMU cannot show it.** It has no caches, so each write is in memory at once. The test passed before the repair and passes after it, and proves nothing about it.

There were more of this kind. Program code that has just been copied is data for the processor, and has to leave one cache before another one may fetch it as instructions. Nothing in the simulator would ever have missed that step.

So we have two kinds of statements, and we keep them apart. "Programs are isolated, get their turns, and give everything back" was *seen*, in the simulator. "It uses the caches correctly" was *read*, in the manual. The first run on a real Arm processor is where the second kind gets tested.

## A reviewer that is often right

DeepSeek read the pull request in five parts. About half of what it called certain was right, and it found gaps in the tests that we had missed. It was also wrong with full confidence:

- It said that a table of the firmware (SPCR, which describes the serial port) was read four bytes too late, at 44 and not at 40. At 40 begins a structure whose first four bytes say what kind of address follows. The address is at 44. The "repair" would have broken it.
- It said that events become visible before they are complete. That is so, and it does not matter. Each event carries a seal computed from all of its fields, and a half-written one does not match.
- It said that the second processor is never started. It is started, in a file that this part of the review had not been given.

The third shows how such mistakes come about: a missing part of the picture looks like a missing part of the program. We checked each finding against the source or the manual before we changed anything. That took less time than the reading had taken, and it is what made the review useful.

## Comments do not stop anybody

The new half compiled quickly, and then the machine was silent. Five mistakes lay between us and the first line of its log. Two of them had been described in advance.

**An address from the future.** The first code runs before the page tables are on. Until then a variable is found where it lies in memory, for example at `0x40…`. Afterwards it is found at `0xffffffff80…`. A constant in the file that holds an address always holds the second one. The comment at the top of our own file said so. Fifty lines below we wrote

```c
struct text t = { settings, sizeof settings, 0 };
```

and the compiler made such a constant of it. The machine wrote to `0xffffffff800b5000`, where nothing was mapped yet.

**A question to a server.** The build took over 40 seconds and seemed to hang. A tool that finds source lines was asking a server on the Internet about our kernel, once for each of some dozens of addresses. Ubuntu sets this up in a variable. One of our older tools has a comment about it, with the reason. It does not help the next tool.

Neither depends on a comment now. The build looks into the compiled files and refuses such constants. We put the mistake back to see it:

```text
boot/virt/main.c uses an absolute address too early: .rela.rodata …
```

And it removes the variable before it asks for source lines. It takes 1.4 seconds. The rule that we take from it: *if a comment says "never do this", ask whether a program can find out that somebody did.*

The other three were a file that the linker put before the header of the kernel; an object file that was overwritten by another one with the same name; and a simulator that could only be ended by force.

## What came for free

With the processor's part in place, the demonstrations of the kernel each passed at their first start: programs that misbehave, two endless loops that share the time, a server that is replaced 100 times while a client asks it 100,000 questions.

Then we tried something that had not been planned. QuickJS is a JavaScript engine of 82,000 lines, written by others. It compiled for AArch64 without a change:

```text
init: 2n ** 100n -> {"value":"1267650600228229401496703205376"}
init: for (;;); -> {"error":"InternalError: interrupted"}
init: all memory -> {"error":"InternalError: out of memory"} (40), and js goes on with 3636 pages
```

The file of the nucleus was the same before and after, byte for byte. It does not know what a JavaScript engine is. This is the best evidence we have that the line between kernel and programs is drawn in the right place: we crossed to another processor, and everything above the line came along.

## What is missing

No network, no USB and no storage on AArch64. So the services start, and nobody can ask them anything from outside. The monitor observes and cannot yet hold or replace the nucleus. On x86-64 it does both, and most usefully when the nucleus hangs with its interrupts switched off. Intel has a special interrupt that arrives even then. AArch64 got something like it only in a late version, which many machines do not have. So this needs a new idea and not a translation.

And no Arm processor has run any of it.

## Would we do it like this again?

**We would keep** the order: first the old processor behind the new headers, with all tests, and then the new one. We would keep the numbers of x86-64 for both.

**We would change** when it happens. The list of what a processor provides could have been written when there was only one. It would have been a page of text, and the colleague's branch could have been measured against it every day. The trick with RAX would have been visible at once, because it cannot be said without the name of a register.

Three things should still be true in five years:

1. **A merge without conflicts is the beginning of a merge.** Build and run the result before you believe in it. This holds wherever two people extend the same agreement, and most of all where the agreement is not written down.
2. **Know what your simulator leaves out, and list it.** Ours leaves out caches. A passed test says something only about what the simulator has.
3. **A second implementation finds the tricks in the first one.** We had one kernel for one processor, and it was clean, and it held a trick that we had stopped seeing.

## Try it

You need Linux and no Arm computer. The source is public: `github.com/go-go-golems/glimmung-os`.

```sh
sudo apt install qemu-system-arm clang lld llvm python3
python3 tools/aarch64/build.py
tools/aarch64/qemu.sh demo=trouble
```

Six programs misbehave, one after the other (`cases` in `programs/init.c`):

| Program | What it does | Trap on both | What AArch64 says itself |
|---|---|---|---|
| 2 | writes to address 0 | 14 | class `0x24` |
| 3 | reads memory of the nucleus | 14 | class `0x24` |
| 4 | writes to its own code | 14 | class `0x24` |
| 5 | switches interrupts off | 13: not allowed at this level | class `0x18` |
| 6 | uses a device: a port, or here the timer | 13 | class `0x18` |
| 7 | sets its stack to an address without memory, and uses it | 14 | class `0x24` |

Compare the line "… of 327680 frames are free" near the beginning with "end of run, … frames are free" at the end. In our run both say 64548.

Then take a protection away. In `arch/aarch64/paging.h`, let `page_entry()` leave out the line with `PTE_READ_ONLY`, so that every page can be written. Program 4 writes to its own code. Will it get away with it now? Write down your answer, build, and start it again. We expected so, and got this:

```text
nucleus: program 1, init, has failed: trap 14 at 404970, address 404970
nucleus: end of run, 64548 frames are free
```

Not one of the six has begun. `init` failed at its very first instruction. A bit in the control register of the processor (`SYSTEM_CONTROL` in `processor.h`, the part `0x80000`) says that a page which can be written cannot be run. Without the missing line, that is every page. So the mistake that you have just made cannot open a hole here: it stops everything.

What this leaves open is everything about caches. If you have an Arm computer with Linux, `python3 tools/aarch64/run.py --accel kvm` runs the same kernels on its real processor (KVM lets a simulated machine do that). That would be the first time.

## Read on

- [[PROJECT REPORT - GLIMMUNG-OS - Replacing a program while others wait for its answer|Process isolation, message queues and program replacement]] explains the programs and messages that came along here.
- `arch/README.md` in the repository is the list, and says how to add to it.
- `handbook/aarch64/programs.md` follows one call through the Arm code.
- The guide and the diary of this work: `ttmp/2026/12/28/GLIM-TWO-ARCHES--one-nucleus-on-x86-64-and-aarch64/`.
