---
title: "GLIMMUNG-OS - Crash records across a restart"
aliases: ["How a stopped kernel names its own line after the restart", "Glimmung OS milestone 1", "The record of a crash"]
tags: [project, operating-systems, glimmung, uefi, x86-64]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T13:21-05:00
commit: 3bb747a
code: https://github.com/go-go-golems/glimmung-os/tree/3bb747a
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 8b4edf5d-7621-4ca6-b947-59728318dfbf
---

# Crash records across a restart

A kernel is the program that has the whole processor and all memory. If an ordinary program reads an address that does not exist, the kernel stops it and prints a message. If the kernel does the same, nobody is there to stop it. The kernel can prepare a table of functions, and for each kind of mistake the processor calls one of them. If it finds none, this counts as a second mistake, for which there is no function either. After the third, the processor resets the machine. On a laptop you see the maker's logo and nothing else.

We are building an operating system for the Framework Laptop 12 from an empty directory. This laptop has no serial port, so a kernel cannot write its last words to a cable. The first milestone therefore asks for one ability before all others: **after a crash, the next start says which build crashed and at which line of the source.** It runs in a simulated computer (QEMU with the same kind of firmware). The laptop itself has not run it yet.

This is the complete log of one such crash and the start after it. Register lines are left out.

```text
nucleus: build e959cb110d9bc5e6
nucleus: boot 1, start 1, 1 processors, 25 ms after the loader began
nucleus: 121230 of 126840 frames are free, 473 MiB
nucleus: page fault at ffffffff800032c6: writing to 10, where nothing is mapped
nucleus: called from ffffffff800031d4 ffffffff8000307d ffffffff80000008
nucleus: the record is stored, and the machine restarts

loader: Glimmung OS
loader: the run before this one crashed
loader: nucleus, build e959cb110d9bc5e6, boot 1, 26 ms after it began, crash 1 in a row
loader: page fault at ffffffff800032c6: writing to 10, where nothing is mapped
loader: called from ffffffff800031d4 ffffffff8000307d ffffffff80000008
```

One command on the developer's computer turns the address into a place:

```text
$ tools/where e959cb110d9bc5e6 ffffffff800032c6
ffffffff800032c6 trial_null, nucleus/trials.c:37
```

> [!summary]
> - A record of 512 bytes in a firmware variable is enough, if it has the number of the build. The names stay on the developer's computer.
> - The hard part is the way back: a broken kernel has to become a caller that the firmware accepts.
> - Three of our own checks reported success although something had failed. What they had in common is the most useful result of this milestone.

## Two programs and what lies between them

The **firmware** is the software in the laptop's flash chip that runs first. Ours follows a standard called UEFI. It finds a file on the disk and starts it. This file is our **loader**. The loader reads a second file, our kernel, which we call the **nucleus**. It puts the nucleus into memory, asks the firmware to give up the machine, and jumps.

From then on, most of the firmware is gone. A small part stays and may still be called: the *runtime services*. Two of them matter here. `SetVariable` stores some bytes under a name in the flash chip, where they survive a restart. `ResetSystem` restarts the machine.

```mermaid
sequenceDiagram
    participant F as Firmware
    participant L as Loader
    participant N as Nucleus
    F->>L: start
    L->>F: is there a crash record?
    F-->>L: no
    L->>N: jump
    Note over N: writes to address 10
    N->>F: SetVariable: 512 bytes
    N->>F: ResetSystem
    F->>L: start
    L->>F: is there a crash record?
    F-->>L: 512 bytes
    Note over L: print it, append it to a file,<br/>then erase it
    L->>N: jump
```

Main memory is not a place for the record. The specification promises nothing about its contents after a reset, and the firmware uses it before we do.

## The write that must fail

Here is the mistake. It is planted, so that we know the answer:

```c
static void trial_null(void) {
    struct frames *nobody = 0;
    __asm__("" : "+r"(nobody)); /* the compiler must not know it is 0 */
    nobody->free = 1; /* planted: null */
}
```

The field `free` lies 16 bytes behind the beginning of the structure, and 16 is `10` in hexadecimal. The compiler makes one instruction of it, at `ffffffff800032c6`:

```text
movq  $0x1, 0x10(%rax)      with rax = 0
```

Why does this fail at all? There is memory at the physical address 16. A program does not use physical addresses, however. The processor translates every address with tables that the kernel provides, the **page tables**, in units of 4096 bytes. If the tables have no entry for an address, the access fails. So whether a null pointer is noticed depends on what the tables contain.

Our loader needs low addresses itself. It changes from the firmware's tables to ours with one instruction, and the next instruction is still in the loader, at a low address. If the new tables do not contain it, the processor cannot fetch it. We tried that on purpose. The log ends with the loader's last line, without any error.

The earlier project from which this one learns kept the low addresses in the kernel's tables. We build two sets. Both contain the nucleus at the top of the address space. Only the first one also contains the low addresses. The loader jumps with the first, and the nucleus changes to the second as soon as it runs. From then on, address 16 has no translation, and a null pointer is a reported mistake instead of a silent write.

Changing from one set to the other is a single instruction: it writes the physical address of the first table into the register CR3. We keep the first set in memory and remember this address, because the handler of the crash will need it.

## What the processor hands over

When the translation fails, the processor stops before the instruction has had any effect and takes the function for this kind of mistake from the table. This one is number 14, a *page fault*. The processor puts five values on the stack, among them the address of the instruction. For a page fault it adds a sixth, the error code, which says what was tried. Our first instructions push the number of the mistake and the 15 general registers. That makes 22 values of 8 bytes. The untranslated address is in a register of its own, CR2.

This is all that is needed for "writing to 10, where nothing is mapped". For "called from", the handler needs the functions that were active. The compiler option `-fno-omit-frame-pointer` makes every function begin with two instructions: it saves the register RBP on the stack and then points RBP to the place where it was saved. Directly above lies the address to which the function will return. So the saved values form a chain through all callers:

```text
higher addresses
   | returns to  start + 8          |
   | saved RBP: 0, the end          | <--+
   | ...                            |    |
   | returns to  kernel_main + 333  |    |
   | saved RBP                      | ---+  <--+
   | ...                            |          |
   | returns to  trial_start + 276  |          |
   | saved RBP                      | ---------+
lower addresses      ^
                     RBP while trial_null runs
```

The chain belongs to a broken program, so the handler believes nothing. It accepts only places inside the stack, and each step has to lead to a higher address. With this limit, a damaged chain ends the list and causes no second fault.

## Becoming a caller that the firmware accepts

Now the nucleus wants to call `SetVariable`. The function exists, and we know its address. A plain call would still fail, because the UEFI specification (version 2.10, section 2.3.4) says in which state a caller has to be. The nucleus is in a different one:

| The firmware expects | The nucleus has | So the handler |
|---|---|---|
| its code and data at their physical addresses | no low addresses | changes back to the first set of tables |
| the SSE registers switched on, with given settings | never uses them, off | switches them on and loads two control words |
| at least 4 KiB of stack | perhaps a stack that is full | changes to a stack that is reserved for this |
| the parameters where Microsoft's compilers put them | the convention of Linux | declares the functions with `ms_abi` |

The second line was a surprise. The earlier kernel stores its log in the same way (`kernel/kmain.c`, `crashed()`), and nothing there mentions SSE. It is switched on in another file, `kernel/fpu.c`, because its programs use these registers. The firmware calls work because of that. Copying the call alone would have copied a dependency that is not visible there.

The order inside the handler follows from one question: what still works if the next step fails? The record is filled in first. Then its text goes to the serial port, which only the simulator has. Only after that do the tables change. A variable counts how often the handler has been entered. If this is the second time, the handler itself or the firmware has failed, and it restarts the machine without storing anything.

## What has to be in 512 bytes

```text
 24   magic number, version, checksum, name of the kernel
 24   the build's number, and how many crashes in a row
 16   number of this boot, milliseconds
176   the registers and what the processor handed over
 72   the untranslated address, eight callers
200   the end of the log
```

The most important field is the build's number. The linker calculates it from the contents of the file. `ffffffff800032c6` is `trial_null` in this build, and may be the middle of another function after the next change. The build script keeps the names and line numbers of every build in a file with this number. In one test we changed the source by ten lines after a crash. The old report still led to the right line, because `tools/where` used the old build's file.

This also keeps the record small. It has no names and no text, and the loader makes the sentences with the same C function as the nucleus.

The loader prints the record, appends it to a file on the disk, and erases it, in this order. If the power fails in between, a crash is reported twice. In the opposite order it could be lost.

A kernel that crashes at every start would write the flash chip again and again. With one crash every 15 seconds, a weekend has more than 10,000 of them. So the record has a counter. The loader reads it before it erases the record, and passes it to the nucleus in memory. If the nucleus crashes, it writes this number plus one. If it does not crash, there is no record, and the next start begins at 0. This is from a run of a nucleus that always crashes:

```text
loader: nucleus, build e959cb110d9bc5e6, boot 1, 35 ms after it began, crash 1 in a row
loader: nucleus, build e959cb110d9bc5e6, boot 2, 77 ms after it began, crash 2 in a row
loader: nucleus, build e959cb110d9bc5e6, boot 3, 76 ms after it began, crash 3 in a row
loader: it crashed too often in a row. Nothing is started.
```

The third record is erased like the others. Switching the machine off and on again gives the nucleus three new attempts.

## Three checks that said "good"

Up to here, the plan worked nearly as written. What we had not expected were checks of our own that reported success for something that had failed.

### 120,729 of 120,729

The nucleus has to know which pages of memory it may use. The firmware leaves a list of free ranges. Our loader has put things into some of these ranges: the nucleus, its page tables, its stack. The firmware's list calls these free, too, so the loader writes a second list with what is in use.

What happens if an entry is missing there? We removed the one for the stack and let a trial fill every free page and read it back:

```text
trial memory: 120729 of 120729 frames kept what was written
```

The script that runs the simulator returned success. For a few minutes I believed that a missing entry does no harm here. Then I wanted to look at the overwritten stack, and there was no machine to look into. The trial had overwritten its own return address. It printed the good result, returned to nowhere, and the machine reset.

The result line was true, and the run had failed. The last line of a normal run, `end of run`, was missing, and nothing had looked for it. The script now fails if the machine restarts without leaving a record, and the tests wait for the last line.

The first version of the same trial was worse. It wrote only 16 bytes at the beginning of each page and passed completely, with the machine still running. The stack is used from the end of its page. The trial had touched every page and had missed the mistake in each run.

### A list cannot show what is missing from it

So how should the nucleus notice a missing entry? Checking the list does not help: every entry in it is right.

There is a second source. The page tables also say which memory the kernel uses, and they are made in another way, by the code that maps the nucleus. The nucleus and its stack lie at fixed virtual addresses, so the address tells what a page belongs to. Every page that the tables show there has to be in the list of used ranges. The nucleus compares both at every start. Without the stack's entry it now says:

```text
nucleus: the page at 1c1ef000 is in use as the kernel's stack, but the boot
record calls it free. I stop here.
```

This has a limit. Memory that is used but not mapped as part of the nucleus needs a line of its own in the comparison, and somebody has to think of it.

### The mistake that the compiler removed

We planted seven different mistakes to try the reports. One divides by zero. It ran, and the log said `end of run`. The result of the division was not used, so the compiler had left the division out.

Another one jumps to data as if it were code. It was reported, but the report named the wrong caller. The compiler had replaced the last call in the function by a jump, which is faster and leaves no return address. The kernel is now compiled without this optimization.

In both cases the report looked harmless. A mistake that is not reported looks exactly like a mistake that did not happen.

### What the three have in common

| The check looked for | It did not look for |
|---|---|
| a good result line | the end of the run |
| wrong entries | missing entries |
| no error in the log | the error that was planted |

Each test now expects something that only the right course of events can produce. For a planted mistake it takes the line number from the comment `planted: null` in the source and compares it with what `tools/where` says about the report. If the compiler removes the mistake, no report comes, and the test fails.

The tests themselves had a fourth case. To save time, some of them stopped the simulator as soon as the crash was stored. The record stayed in the simulated flash chip. The next run of the same test found it and skipped its trial, as it should after a crash. So the same test passed and failed alternately, and the first run was always the good one.

## Where the result differs from the plan

- **The end of the log instead of trace events.** The plan was to store the last 16 events of a trace. There is no trace yet. 199 characters of the log already say how far the nucleus had come.
- **A stack only for storing.** The plan did not have it. It matters for a page fault when the stack is nearly full, because the firmware may use 4 KiB.
- **A limit of three crashes.** This came from calculating how often a crash at every start would write the flash chip.
- **The laptop is missing.** The plan ends with the same files on the laptop. That step is open, because the machine is in use for something else.

The system at this point has 1,948 lines, tests and tools not counted. A course goes with it, one lab for each step, whose experiments were run before their answers were written down.

## What this does not show

QEMU's firmware kept every record. This says little about the laptop's. The earlier project has stored variables on the same model, which is a good sign, but its kernel was in another state when it called (SSE is one example). We expect surprises in two places: the laptop's runtime services may touch addresses that our first set of tables does not contain, and the firmware may refuse to write.

A power failure *during* `SetVariable` has not been tried. The checksum notices a damaged record. We flipped each of the 4,096 bits of one, and every change was found.

And a kernel that hangs stores nothing. It does not fault, so nothing calls the handler. That is the next milestone: a second kernel on another processor, which can stop the first one and look.

## If we began again

I would change the order. We built the list of free pages first and the handlers for mistakes second. When the memory trial overwrote its return address, there was no handler yet, so the machine reset without a word. With the handlers in place, the jump to nowhere would probably have been reported as a page fault, and nobody could have read the run as a success. The handlers and the record take about 450 lines and need no memory management.

I would write the check for the *end* of a run on the first day, before any check of a result. It is one line in a script. Its absence cost a wrong conclusion that nearly went into the documentation.

What may still be useful in five years has little to do with kernels. **A check that only looks for bad signs passes when nothing happens at all.** It holds wherever the thing under test can disappear: a job that was never scheduled, a query that found no rows, a test that was skipped. You can try it on any test suite: remove the thing that is tested, run the suite, and count how many tests still pass.

## Try it

It needs Linux with KVM, QEMU, clang and lld.

```text
$ tools/build.sh
$ tools/qemu.sh trial=null
```

You should see the log from the beginning of this report. Then look up the address with `tools/where`, and compare the line with the comment `planted: null` in `nucleus/trials.c`.

For a harder question, start `tools/qemu.sh trial=stack`. A function calls itself until the stack is full. The processor cannot put its five values on that stack any more. Which stack does the report come from? The answer is in `arch/x86_64/traps.c`, and in lab 3.

## Where to read on

- `handbook/01-the-first-line.md` to `04-a-record-that-survives.md`: the four labs of this milestone
- `boot/crash.h`: the record
- `lib/kernel/faults.c`: the handler, from `trap()` on
- `boot/uefi/main.c`: `report_crash()`
- `ttmp/2026/12/28/GLIM-BOOT--boot-and-recover-the-record-of-a-crash/`: the plan, and the diary with every wrong turn
