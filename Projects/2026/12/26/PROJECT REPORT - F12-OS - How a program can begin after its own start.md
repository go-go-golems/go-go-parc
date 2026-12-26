---
title: "F12-OS: How a program can begin after its own start"
aliases:
  - F12-LISP step 1 report
  - A Common Lisp engine whose memory is part of its file
tags:
  - project
  - operating-systems
  - common-lisp
  - elf
  - virtual-memory
  - porting
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a program can begin after its own start

A large language runtime spends its first moments making the language. ECL, an implementation of Common Lisp, makes some 2,000 symbols, the classes, the reader's tables and the functions that are themselves written in Lisp. That takes 24 to 88 ms and about 5 MB of memory, and the result is the same each time. On Glimmung, a small kernel for the Framework Laptop 12, each service is a program with its own memory. With ten services in Lisp, the same work would be done ten times.

This report tells how the engine became a program for this kernel, and how it now begins *after* that work: the memory as it is at the end of the start lies in the program's file. It explains what has to be true so that this is allowed, what must be made new nevertheless, and how one can count which part of such a memory a service really changes. The report [[PROJECT REPORT - F12-OS - What a failed call needs so that it can wait]] came before it and describes the engine without Unix and the stacks for waiting calls.

> [!summary]
> - The memory of a started program can be stored and used again if every address in it stays right. Fixed addresses for the program, a heap directly behind it, and nothing from the system below are enough.
> - The kernel needs no change for this. The result is an ordinary ELF file with one large writable segment.
> - Three things must be made new at each start: the memory limit, the beginning of the clock, and the random numbers.
> - The processor notes in each page's entry whether the page was written (the D bit). Counting these bits tells for any program how much of its memory copies could share. In the simulator a small service in Lisp had written 189 of 1,174 pages.
> - An imitation of the few system calls under Linux finds most mistakes before the first start on the real kernel.

**Status.** 26 December 2026. A service in Common Lisp describes itself, answers calls, tells events, asks another service, keeps its state in its next version and ends an endless loop. All of this has run in the simulator. Nothing has run on the laptop yet, so this report has no times that count.

## 1. What a start leaves behind

A program's memory has two kinds of pages. Code and constants are never written, and the kernel can show the same pages to every copy of the program. Variables and the heap are written, so each copy needs its own. In an ELF file each kind is a *segment*: an address, a length, permissions, and the bytes that lie there at the beginning. For variables these bytes are the values that the source gives them, and what the file does not fill is zero.

Nothing in the format demands that the first values are those of the source. They can be the values after the first 50 ms of work. The program is started once on the build computer, and when the language is complete, it writes all of its writable memory into a file:

```text
 build computer                                    kernel
 ──────────────                                    ──────
 ecl.first starts, made = 0
 makes the language; loads json, grammar, host
 one garbage collection
 made = 1
 writes [first writable page … end of heap] ─┐
                                             │ snapshot.py
 ecl.elf: the same code, and this memory ◀───┘
 as the first values of its variables       ───▶   ecl.elf starts, made = 1:
                                                    goes on behind the start
```

The variable `made` is part of the stored memory. `main()` looks at it first, and so the same program does the long work on the build computer and skips it on the kernel:

```c
int main(void) {
    …
    if (!made) {
        make();          /* the language, and our part of it */
        below_made();    /* sets made, writes the memory */
        return 0;
    }
    strands_main(top - STACK, top);
    again();             /* what each start has to make new */
    …                    /* the life of the service */
}
```

`snapshot.py` has 46 lines. It copies the segments that cannot be written, adds one that can, with the stored bytes, and corrects the table at the beginning of the file. The kernel's loader sees an ordinary program and copies 1,174 pages.

## 2. When this is allowed

The stored memory is full of addresses. A symbol points to its name, a list to its next element, a method table to code. All of them are numbers that were right in the process on the build computer. They stay right under four conditions, and each has cost some work:

| Condition | How it is met |
|---|---|
| The code lies at the same addresses | The program is linked for fixed ones (`-static`, no position-independent code) |
| The heap lies at the same addresses | It is no memory from the system. During the preparation it comes from a large variable at the end of the program |
| The heap can go on | The unused end of that variable is cut off in the file. The kernel's call for more memory gives the pages directly behind the program, which is exactly there |
| Nothing in the memory belongs to the system below | There is no C library, no thread, no open file and no stored time. The program makes three system calls during the preparation: write, exit and read the clock |

The last line is the reason why this was easy here, and why it is hard for a program of an ordinary kind. A C library keeps the address of the vDSO, the thread's own storage, a random value for stack protection, buffers and locks. Each of them would be wrong after the start in another process. The Unix had been taken out of the engine for another reason. It turned out to be the condition for this.

The stack is not part of the stored memory, because the kernel gives each program a new one at another address. That is only right if nothing in the heap points into the old stack. ECL has two places that do: the limits that it compares against, and the first entry of its list of running functions. The first are set again, and the second is a static variable.

## 3. What must be made new

Whatever should differ between two services must not come from the stored memory. The list is short, and it has to be complete:

- **the memory limit**, because the first line of each service gives its own;
- **the beginning of the clock**, from which `get-internal-real-time` counts;
- **the random numbers**. Two services from one file would otherwise draw the same ones. If one of them makes a key from them, the other can calculate it.

The third has a test: two services are started, each draws a number, and the numbers have to differ. A list that somebody has written from memory is a guess about completeness, and a test for each of its lines at least finds the line that was lost later.

## 4. How much of it a service changes

The 1,174 writable pages are 4.6 MB, and today each service gets its own copy. Most of these pages hold the language itself and are never changed again. A kernel can let all services see the same page until one of them writes to it, and only then make a copy (*copy on write*). Whether that is worth a change in the most delicate part of a kernel is a question of numbers: how many pages does a service write to?

The first answer compared the memory before and after some work, inside a test program under Linux. That needs a program that can look at itself, and each engine would need its own. The processor already does the counting. An entry of the page tables has a bit D, *dirty*, that the processor sets when a program writes to the page through this entry (Intel, *Software Developer's Manual*, volume 3A, section 5.8). The kernel's loader copies the file through another address, so it does not set the bit of the program's entry. After the loading, D is 0 everywhere, and each 1 is a write by the program or for it.

The new question to the kernel, `bench.written(pid)`, goes through the entries of one program:

```text
for each page from the program's begin to the end of its heap:
    skip it if it is not there, not writable, or shared with the file
    count it, in its group:       own segments | heap from the kernel
    if D is set: count it as written, in the same group
```

The first numbers, from the simulator on a busy computer, for a small counter in Lisp and its twin in JavaScript:

| | Lisp, idle | Lisp, after 6,000 calls | JavaScript, idle |
|---|---|---|---|
| writable pages of its own segments | 1,174 | 1,174 | 11 |
| of these written | 189 | 423 | 2 |
| pages of new heap | 56 | 333 | 272 |
| memory in all, KiB | 4,992 | 6,100 | 1,208 |

An idle service has written 16 % of its own pages. The JavaScript engine starts from almost nothing and makes its language in new memory, so there is little that copies could share, although it is smaller in all. The number after the calls contains several garbage collections. A collection writes its marks beside each block of memory, and it links the free places of a block into a list. That is a write to pages whose Lisp objects nobody has changed, and probably the reason why the share grows with the work.

The numbers of pages do not depend on the speed of the computer. Whether the change is worth it is decided with the numbers from the laptop, and by a rule that was written down before: if at least half of an idle service's memory is not written.

## 5. First on an imitated kernel

Between the engine and the kernel lie one page with what a service has to know at its start and seven calls: memory, sending, waiting, the description, writing, the clock and the end. A second version of the file with these calls exists that talks to a program in Python on the build computer. The rest of the engine is the same, down to the snapshot. A mistake there is a line in a terminal seconds after a change, and a test can send messages in an order that is hard to get on a real system.

It found nearly all mistakes of this step. The most instructive one was in no list. The functions for `float` and `long double` were missing, and our headers did not name all of them. C had a rule for that: a function that nobody has declared returns `int`. Without a strict option that passes the compiler, and `expl` would have read a whole number from a register in which `scalbnl` had left nothing. The program would have been linked, `nm -u` would have been empty, and an exponential would have been wrong. Since then the build treats an undeclared function as an error.

What the imitation cannot find is what the kernel does. The first start in the simulator ended in the kernel after a second, with a general protection fault at the return from an interrupt. The engine had not even been sent. The build computer has a processor from AMD, and `SYSRET` leaves the privilege bits of the stack segment to the kernel there, while Intel's processors set them themselves. Another ticket had found the same on the same day and written it down, so the cause was known at once.

With that value corrected in the copy for this computer, the first question got its answer at the first try: `add(3)` gave 3.

## 6. What does not work yet

- The stacks of waiting calls lie directly behind each other. The interpreter compares the end of its stack at each call, but functions in C do not. A comparison of two very deep lists could write into the stack of another call. A page that stays closed between two stacks turns this into an end of the program that the kernel can see.
- Errors that wait for a person have run under Linux only. In the service an error still ends its call at once, with a sentence for whoever asked and a line in the log.
- The slowest of 2,000 calls took 3 to 12 ms. The collector stops everything while it works, so it is the likely reason. Nobody has measured it yet.

## 7. What to keep

- A program's first values may be the result of its own start. The format of executable files allows it, and the kernel need not know.
- The question "may I store this memory?" is the question "what in it belongs to somebody else?". Taking the system's parts out of a program answers it on the way.
- Every stored state needs a list of what must differ between two copies, and a test for each entry. Random numbers belong on it always.
- Before a change is made because of a cost, look for a counter that exists. The page tables have counted all writes since the program began.
- An undeclared function in C is no detail of style. Make it an error in every build that brings foreign code to a new system.

## Where to read

- `book/kern/devloop/user/ecl/`: `below.c` (memory, `made`), `host.c` (`make()`, `again()`, `main()`), `snapshot.py`, `strands.c`, `host.lisp`
- `book/kern/devloop/kernel/proc.c`: `written_json()`; `kernel/elf.c`: how a segment is copied
- `book/kern/devloop/host/ecltest.py`: the checks with the imitated kernel
- Ticket F12-LISP: the guide, sections 7.4, 7.5 and 14; the diary, step 6; `scripts/results/09-simulator.txt`
