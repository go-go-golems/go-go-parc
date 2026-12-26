---
title: "F12-OS: A browser engine on a kernel that knows no call of Linux"
aliases:
  - F12-V8 report
  - V8 and Blink on Glimmung
  - Handing system calls back to the program
tags:
  - project
  - operating-systems
  - virtual-memory
  - threads
  - v8
  - blink
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A browser engine on a kernel that knows no call of Linux

Glimmung is a small kernel for the Framework Laptop 12. It is written to explain the laptop's hardware, and on purpose it has no files, no users and no system calls of Linux. Its pages, which show the running system, open in a browser on another computer. To see them on the laptop itself, an engine for web pages has to run there. The one at hand is Chromium's: V8, which runs JavaScript, and Blink, which lays out and paints a page. They were written for Linux and other large systems.

This report explains how both came to run on 25 December 2026, with about 900 more lines in the kernel and not one call of Linux among them. The kernel learned five general things: the base of a register, memory that a program arranges itself, calls that go back to the program, threads, and program files that are too large for a message. Everything that is particular to Linux is in a library of 1,490 lines inside the program.

> [!summary]
> - Reserving addresses is a matter between a program and itself. The kernel is needed only when memory may be used, and it can note that in the page table entry of a page that is not there yet. No second table is needed.
> - A kernel can run programs for Linux by handing each call that it did not expect back to the program. The place from which the call was made decides, not its number.
> - A thread that wants to sleep has to tell the kernel what it saw. Comparing and falling asleep must be one step, or a wake is lost.
> - The proof was one number, written down before anything ran: the MD5 of the picture that Blink paints on Linux. On the laptop it came out twice of twice.
> - A page seemed to cost 20 µs at its first touch. It costs 0.9. The rest was the time of other programs, and the kernel's count of processor time showed it.

**Status.** All five steps pass their tests in the simulator. On the laptop both engines have run, twice each. Some tests of the details have not run there (section 9). The picture has not been on the laptop's screen yet; from this work only its checksum left the program. The code is in a private repository, and short excerpts are shown here. The two engines had been taken out of Chromium by a colleague, who linked each into a single static file and recorded its behaviour on Linux.

**A warning about the engine.** It is Chromium 122, without the security fixes that came later. It gets only documents from this project, never a page from the Internet.

## 1. What an engine asks for

Before the design came a recording. The colleague ran both test programs on Linux under `strace`, a tool that lists every system call.

| | V8's test | Blink's test |
|---|---|---|
| what it does | runs one script with 300,000 objects | lays out and paints one page with JavaScript |
| the file | 35 MB as we link it | 125 MB |
| calls in one run | about 2,100 | about 3,700 |
| different calls | 21 | 50 |
| threads | one is enough | four |
| largest reservation of addresses | | 64 GiB |

Two thirds of V8's calls read one file, the tables of Unicode. Nearly all others are about memory. So most of what looked like "Linux" was in truth three needs: addresses, a file that never changes, and the time.

Both engines were told not to make machine code while they run (V8 calls this *jitless*). Glimmung gives no program memory that can be both written and executed, or written first and executed afterwards.

## 2. Addresses without memory

V8 keeps its objects in blocks of 256 KiB that begin at multiples of 256 KiB. From the address of any object it finds the block by setting the last 18 bits to 0. `mmap` promises only multiples of 4 KiB, so V8 asks for 508 KiB of addresses that nobody may use, gives back what lies before and behind the block, and then makes the block writable. Blink reserves much more: 32 and 64 GiB, of which it uses little.

Linux keeps a tree of all ranges of a program in the kernel. Glimmung does not need it, for a simple reason: a range that is only reserved concerns nobody but the program itself. No other program sees these addresses, and the kernel has nothing to do for them. So the table of ranges is in the program, and the kernel has two calls:

| Call | What it does |
|---|---|
| `access(at, pages, how)` | these pages may be read; or read and written; or neither, and their memory goes back |
| `forget(at, pages)` | their memory goes back, and the next read finds zeros |

One question remains. After `access`, a page may be used, but there is no memory for it yet; it comes when the program touches the page. Where is it written that it may come? In the page table entry itself. If bit 0 of an entry is 0, the processor ignores the other 63 bits (Intel SDM, volume 3A, section 5.5.4). They belong to the kernel:

```text
0                       the program may not use this page
bit 10, maybe bit 1     it may read it, or also write it; memory comes at the first touch
bit 0, 2, maybe 1       the page is there
```

The page fault handler looks at one entry and knows everything. There is no list that could disagree with the page table.

What does this cost? A test reserves 64 GiB and writes 4,000 pages scattered in it. The kernel then counts 4,502 pages: 4,000, and 502 for page tables. The rest of the 64 GiB costs nothing and counts against no limit. The limit of 128 MiB for a program applies to what `access` has promised, and to the page tables.

### The right that the processor did not know of

The first version ended a correct program. A page was writable, became read-only, became writable again, and the next write was a page fault. The entry in the page table was right.

The processor remembers translations in the TLB, together with the right to write. When a page *loses* a right, everybody removes the old translation, because otherwise the program could still write. Here a page *gained* one, and that seemed harmless. It is not: the processor may use the old translation, refuse the write, and raise a page fault for something that is allowed. The SDM calls it a spurious page fault (volume 3A, section 5.10.4.3). A kernel either removes the translation at every change of a page that is present, or looks at the entry again in its handler and returns. Glimmung does the first:

```c
u64 was = *e;
*e = (was ? was & ~PTE_W : PTE_SOON) | w;
if (was & PTE_P && *e != was) invlpg(a);
```

A page that was not present needs nothing, because the TLB keeps no translation of what is absent. And `INVLPG` on one processor is enough here only because Glimmung runs all programs on one. A kernel that runs a program on several has to tell the others, and wait for them, before a page goes back.

## 3. Calls that go back

A program for Linux puts a number into RAX and executes `SYSCALL`. There were three ways to answer:

| Way | What it means here |
|---|---|
| the kernel learns the 50 calls | files, descriptors and Linux's structures in ring 0, for one program |
| the C library is ported | changes all over a library that somebody else develops, and again for each version |
| **the kernel hands the call back** | one rule in the kernel, and a library that answers in ring 3 |

The third one won. The library is linked into the program. At its start it tells the kernel three addresses: where its own code begins, where it ends, and where calls should go. Then this is the kernel's whole part:

```c
if (p->hand && (f->rip < p->hand_from || f->rip > p->hand_end)) {
    f->rip = p->hand;
    f->vec = 0;      /* return with IRETQ */
    return;
}
```

`f->rip` is the address behind the instruction `SYSCALL`. If it lies in the library, the call is one of Glimmung's own and is treated as always. If not, the kernel changes only where the program goes on.

```mermaid
flowchart LR
    A["C library: SYSCALL"] --> K{"kernel: where was<br/>the call made?"}
    K -->|"outside the library"| L["the library's entry,<br/>in ring 3"]
    L -->|"file, descriptor, lock"| A
    L -->|"SYSCALL from inside:<br/>memory, clock, output"| K
    K -->|"inside the library"| S["Glimmung's own calls"]
    S --> L
    style L fill:#dfe8c9
    style K fill:#e6dff5
```

Why does the place decide, and not the number? Glimmung's own calls have numbers too, and both systems use the number 1. A number says what somebody wants, and not in which language.

One detail of the return is a trap. `SYSCALL` stores the return address in RCX, and `SYSRET` takes it from there. The library needs that value to find the way back into the program. So the kernel must not return with `SYSRET`, which would jump to RCX. It uses `IRETQ`, which takes the address from the stack and leaves RCX alone.

Linux has nearly the same mechanism since version 5.11, *Syscall User Dispatch*, made for programs like Wine. There the kernel sends the program a signal. Glimmung has no signals and does not need them for this.

**What the library does not know ends the program.** It could answer "not supported", as Linux does. Then the program would often go on and fail much later, somewhere else. The end comes at once, with the number of the call in the log. That is how a missing `time()` was found. It was not in the recording, because Linux answers it in a small library of its own that it maps into every program, the vDSO, without entering the kernel. A recording of system calls shows what a program asked *that* kernel, and not all that it needs.

**A call inside a call.** The library has tables, and since the threads came it has a lock. A test function runs when a file is closed: it calculates the MD5 of the picture and prints it. If it used `printf`, that would call `write`, the kernel would hand `write` back to the library, and the library would wait for the lock that it holds itself. So whatever runs inside a call uses Glimmung's calls directly.

## 4. The register that no table shows

The first thing that a C library does is to set the *base* of the register FS. Variables of a thread, such as `errno`, are addressed relative to it. The base is 64 bits wide and lives in a register of its own (MSR C0000100h). It is not part of the selector that a kernel saves at each switch.

So the kernel stores a base for each thread, and writes it after the selector has been loaded, because loading a selector can change the base. "Can" is the difficult word. What happens to the base when an empty selector is loaded depends on the processor. Intel's clear it as far as is known; Linux relies on it, and one processor was measured for this project. AMD's newer ones clear it and say so in CPUID; for older ones AMD's manual calls the result undefined in one section and unchanged in another. A kernel that trusts the empty selector leaks the base of one program to the next on such a machine. The remedy costs nothing on the usual path: write the register whenever the old *or* the new program has a base.

## 5. Threads, and the wake that came before the sleep

A thread needs its own stack, registers and place in the scheduler. Everything else belongs to the program. Glimmung has one table for both. Each entry has a field `lead` that points to the entry of the program's first thread, and whatever the program owns, such as page tables, limits and messages, is reached through it. For a program without threads it points to the entry itself.

The hard part is waiting. The simple idea is one call to sleep at an address and one to wake whoever sleeps there:

```text
thread A                              thread B
reads the word: 0, not ready
                                      writes 1 into the word
                                      wakes everybody who sleeps there: nobody
sleeps, for ever
```

Between looking and sleeping is a gap that no care in the program can close. So the call to sleep takes one more argument, the value that the thread saw, and the kernel looks again:

```c
if (copy_from_user(&now, at, 4)) return -EFAULT;
if (now != value) return -EAGAIN;
cur->parked = at;
```

Nothing comes between these lines, because interrupts are off and programs run on one processor. Elsewhere it takes a lock that the waker takes as well. A test makes the gap 5 ms wide and plays the scene with and without the value. Both times the wake finds nobody. With the value, the thread does not go to sleep. Without it, it sleeps until its time runs out. Linux calls the operation *futex*, and every contended mutex there ends in it.

Two more rules came with it:

- **A thread must not announce its own end.** If it writes "I am gone" and its turn ends before it has really stopped, somebody frees the stack on which it still stands. The kernel writes the word, after the last instruction of the thread.
- **Who falls asleep should hand its turn on.** After each turn, Glimmung's kernel looks after its devices. Two threads that woke each other therefore needed 33 µs for a change. Now a thread that falls asleep gives the *rest of its turn* to a ready thread of the same program, and a change took 1.2 µs in the simulator and takes 0.5 µs on the laptop. The turn ends when it would have ended anyway, so nobody else waits longer.

All threads of a program share one processor. They bring order and no speed, and for this page that is enough: three of Blink's four threads sleep nearly all the time.

## 6. A program of 125 MB

The kernel's own file may have 16 MiB, and a message 4 MiB. So a large program comes over the network in pieces of 2 MiB into memory that the *kernel* owns, and a CRC-32 over the whole decides whether it may run. Three properties follow from that:

- **It can be repeated.** Each answer says how many bytes are there. A piece that comes twice is passed over, so an interrupted transfer goes on where it was.
- **It outlives the kernel.** On a working day Glimmung is replaced many times by a newer build without a restart. The next kernel gets the address, the length and the CRC of each file.
- **It is shared.** What a program only reads or executes is mapped from this one copy, also into several programs at once. Of Blink's 30,543 pages, 2,146 are copied for each program that starts.

## 7. How do we know that it is right?

A picture that looks right proves little. The rule for the last step was written into the design before anything ran: the file with the picture has the MD5 `416f6612af39fb2d9a4e8699306e7f24`, as on Linux, and no other picture passes.

This works because nothing from outside takes part. The program brings its fonts, its tables and its page, and the processor calculates every dot. If one dot had another shade, the number would be another one. What the number tests is everything *below* the picture: that each page of memory had the right contents, that no thread disturbed the registers of another, and that no answer to a system call led the program another way.

| Step | Checks in the simulator, all passed |
|---|---|
| the base of FS, and memory | 21 |
| the library, with C and C++ programs that print the same on Linux | 14 |
| V8 | 11 |
| one service on two JavaScript engines, with the same answers | 24 |
| threads | 16 |
| Blink | 6, and the MD5 in nine runs of nine |

The third step compared V8 with QuickJS, the small interpreter on which Glimmung's services run. Without machine code made at run time, V8 calculates about as fast, and takes three to four times the memory. So it changes nothing for the services. It is here for the pages.

## 8. On the laptop

| | Laptop | Simulator, on a busy computer |
|---|---|---|
| Blink's picture | the right MD5, twice of twice | nine times of nine |
| from the start until Blink is ready | 14 ms | 59 to 152 ms |
| the first picture | 1 ms | 5 to 14 ms |
| its memory, and its processor time | 16 MiB, 31 ms | 16 MiB |
| V8's test script | 132 ms | 0.6 s to more than 2 s |
| its memory | 77 MiB | 64 MiB, in a run that ended before its end |
| one thread wakes another | 515 ns | 1.2 to 3.9 µs |
| changing the right of a page, or taking it back | 47 to 52 ns | |

Between the start and the end of these tests every program gave back exactly the pages that it had taken. The number of free pages in the whole machine was the same before and after V8, and one lower after one of Blink's two runs. 35 services were running beside it. Which of them has the page was not looked for.

### The page that cost 20 microseconds

One line of the log looked alarming. Touching a page for the first time makes the kernel find a free page, fill it with zeros, and enter it:

| Pages | By the clock, for each |
|---|---|
| 64 | 913 ns |
| 1,024 | 20,513 ns |
| 16,384 | 5,371 ns |

Zeroing, the search for a free page, or a pause of the scheduler? The first two are work, and work is counted. The kernel noted 19 ms of processor time for this program, from its start to its end. By the clock, the first touches alone had taken 109 ms. Subtract the other rows of the test, 2.7 ms, and divide by all 17,472 pages: 0.93 to 0.99 µs for each, in agreement with the first row.

The other 90 ms belonged to somebody else. A second test and an upload of 35 MB were running at the same time, as the same log shows. A turn is 1 ms long. 64 pages fit into one turn. 1,024 pages need about 0.95 ms, so the turn ended in the middle, and the clock went on while others had theirs. In the simulator the effect could be switched on and off: 5 to 6 µs with nothing beside it, 14 to 42 with a busy program, 15 to 27 during an upload, and no change for 64 pages in eight of nine tries.

A clock measures how long something took. Whether it was *slow* is another question, and on a system with more than one program only the count of processor time answers it.

## 9. What is not done, and what is not known

- The laptop has run only a few modes of the test programs, and none of the refusals: pages used against their right, the limit of memory, a fault in a thread. They pass in the simulator.
- Programs run on one processor. With several, section 2 needs messages between processors, and section 5 a lock.
- The page has no pictures and no input, and it is painted once. A window that stays, takes a pointer and is painted again is being built in another ticket.
- An image comes from another computer after each start. Keeping it on the laptop's microSD card is the next step.
- 35 MB arrived at 11.4 MB/s and 125 MB at 7.3 MB/s. Why the larger file was slower is not known.

## 10. Working rules

- Record what the program asks before designing what the kernel gives. Then ask which of these calls are needs, and which are habits: 1,544 of the 1,652 files that Blink opens belonged to a search for the time zone, which one variable in its environment ended.
- Keep in the kernel only what a program cannot do for itself. Reserving addresses is not such a thing. Changing a page table is.
- Put a fact where the hardware will look for it, and there is no second copy to keep in step.
- A right that grows also needs the TLB.
- Let the unknown fail at once, with its name.
- Fix the number that counts as success before the first run.
- Before asking why something is slow, ask whose time it was.

> [!note] Added on 26 December
> The programs' files are now kept on the laptop. The service `images` writes them to the memory card, and what "written" has to mean for that is the subject of [[PROJECT REPORT - F12-OS - What has to be true before a database may say saved]].

## Sources

- Intel 64 and IA-32 Architectures Software Developer's Manual, volume 3A: sections 5.5.4 and 5.7 (entries and page faults), 5.10.4.3 (spurious page faults).
- AMD64 Architecture Programmer's Manual, volume 2, version 3.42: sections 4.5.1 and 4.5.3 (the base of FS and an empty selector).
- Linux 7.3, `arch/x86/kernel/process_64.c` and `arch/x86/kernel/cpu/common.c`, for the same question.
- Linux, *Syscall User Dispatch*: <https://docs.kernel.org/admin-guide/syscall-user-dispatch.html>.
- man-pages 6.7: futex(2), clone(2), vdso(7).
- Ulrich Drepper, *Futexes Are Tricky*, version 1.6: <https://www.akkadia.org/drepper/futex.pdf>.
- In the private repository: ticket F12-V8 with its guide and diary, the reader's entries 43, 57 and 59, and the log of run 43.
- Related: [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]], [[PROJECT REPORT - F12-OS - What a language model needs to look into a running system]].
