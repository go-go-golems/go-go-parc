---
title: "GLIMMUNG-OS - Initial boot and physical memory"
aliases: ["From the first instruction to memory that can be trusted", "Glimmung OS labs 1 to 4", "Which memory is free"]
tags: [project, operating-systems, glimmung, uefi, x86-64, memory]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T13:37-05:00
commit: b10f3fa
code: https://github.com/go-go-golems/glimmung-os/tree/b10f3fa
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 8b4edf5d-7621-4ca6-b947-59728318dfbf
---

# Initial boot and physical memory

A kernel gives out memory: for a stack, for a table, later for programs. Each time it has to choose a piece that nobody else uses. A wrong choice causes no error at that moment. Two owners write into the same place, and something fails much later, far away from the mistake.

When a kernel executes its first instruction, it has not chosen anything yet. It is told which memory exists, where it lies itself, and what is already in use. How can it notice that something it was told is wrong?

This report follows that question through the first four labs of Glimmung OS, an operating system for the Framework Laptop 12 that we build from an empty directory. It begins before our first instruction and ends with a kernel that has compared what it was told with a second source, and that reports a forbidden write with the line of the source code. Everything here ran in a simulated computer: QEMU with 512 MiB of memory and a firmware that follows the same standard as the laptop's. Nothing has run on the laptop yet.

This is the log of the run that supplies most of the numbers below. It was made with the tag `lab-09` of 28 December 2026 and four processors.

In the whole report, addresses and the contents of memory and registers are hexadecimal. Numbers of bytes, frames and milliseconds in the text are decimal.

```text
loader: Glimmung OS
loader: nucleus.elf, 28680 bytes, goes to 1bddc000 and starts at ffffffff80000000
nucleus: build e959cb110d9bc5e6
nucleus: boot 1, start 1, 4 processors, 37 ms after the loader began
nucleus: 121205 of 126816 frames are free, 473 MiB
trial memory: 121205 of 121205 frames kept what was written, 121205 are free again
nucleus: end of run
```

The second line has two addresses for the same byte. The next two sections explain why.

> [!summary]
> - The kernel's page tables show which memory it occupies. They are made by other code than the list of used memory, so comparing the two finds an entry that is missing from the list.
> - One page of 4096 bytes goes through this whole report: it is copied, mapped, listed, compared, and finally protected.
> - Four of our beliefs on the way were wrong, and none of them showed itself as an error.

## Eight bytes and where they lie

The **firmware** is the software in the computer's flash chip that runs first. It follows a standard called UEFI, finds a program on the disk, and starts it. That program is our **loader**. The loader reads a second file, `nucleus.elf`, puts it into memory and jumps to it. This second program is our kernel, the **nucleus**. The firmware ends most of its work before that jump. The loader leaves a structure in memory for the nucleus, the **boot record**, with everything that the nucleus cannot find out by itself: the firmware's list of memory, what the loader has put where, and the settings.

The file `nucleus.elf` contains a number that identifies this build. The linker calculates it from the finished kernel. Its first eight bytes are `e9 59 cb 11 0d 9b c5 e6`, and the nucleus prints them. In the file they are at place `5aec`.

Where are they in memory? The file has a list of its parts, and each part says where it wants to be:

| In the file | Address | Bytes in memory | Rights |
|---|---|---|---|
| `1000` | `ffffffff80000000` | `3eab` | read, run |
| `5000` | `ffffffff80004000` | `b00` | read |
| `6000` | `ffffffff80005000` | `1e5e0` | read, write |

Our number is in the second part, `aec` bytes behind its beginning. So its address is `ffffffff80004aec`. We chose these addresses when we linked the kernel. They are at the upper end of what the processor can address, and there is no memory there.

The real place is decided at every start. The loader asks the firmware for free memory and gets an answer such as `1bddc000`. It copies the parts there and keeps the distances between them. Our number is then at `1bddc000 + 4aec = 1bde0aec`. This is a **physical address**: it counts the bytes of the memory itself. The address in the file is a **virtual address**. The processor translates every virtual address into a physical one, for each access.

Before it copies anything, the loader checks the file. A copy that was interrupted is the most likely damage, and it leaves the list of parts intact while the end of the file is missing. We cut the file after 6000 bytes to try this:

```text
loader: nucleus.elf, 6000 bytes: the end of the file is missing
loader: there is no kernel to start. Nothing is started.
```

## One address through four tables

The processor translates in units of 4096 bytes. Such a unit is called a **page** when we mean the virtual address, and a **frame** when we mean the physical memory. The lowest 12 bits of an address say where in the page a byte lies. They stay the same. The bits above select an entry in each of four tables, 9 bits for each:

```text
ffffffff80004aec
  bits 39-47   511     entry in the first table
  bits 30-38   510     entry in the second
  bits 21-29     0     entry in the third
  bits 12-20     4     entry in the fourth
  bits  0-11   aec     place in the page
```

Each table is a page itself, with 512 entries of 8 bytes. The register CR3 has the physical address of the first one. We stopped the machine after the run above and read the four entries from its memory:

| Table at | Entry | Contents |
|---|---|---|
| `1be15000` (from CR3) | 511 | `000000001be17023` |
| `1be17000` | 510 | `000000001be18023` |
| `1be18000` | 0 | `000000001be19023` |
| `1be19000` | 4 | `800000001bde0021` |

The middle of each entry is the address of the next table, and in the last one the address of the frame: `1bde0000`. Adding `aec` gives `1bde0aec`, and there are the bytes `e9 59 cb 11 0d 9b c5 e6`.

An address of a page ends in 12 zero bits, so an entry uses these bits, and its highest one, for other things. Bit 0 says that the entry is valid. Bit 1 allows writing. Bit 63 forbids running instructions from there. The processor sets bit 5 when it uses an entry. The last entry, `8000…021`, has bit 63 set and bit 1 clear: this page can be read, and neither changed nor executed. The loader took these rights from the list of parts.

These two facts about the frame `1bde0000` return later: it is in use, and it must not be written.

## The instruction after the switch

The loader writes these tables into ordinary memory while the firmware's own tables are in use. The firmware translates each address to itself, which the UEFI specification demands (version 2.10, section 2.3.4). Our tables take effect when the loader writes their address into CR3.

The next instruction is the difficult one. The processor reads instructions from memory like everything else, so their addresses are translated as well. This instruction still belongs to the loader, which lies at a low address, where the firmware has put it. From this moment that address is looked up in *our* tables. If they do not contain it, the processor cannot read the instruction. We removed the low addresses to see what happens. The log ends with the loader's last line, and the machine restarts.

But we do not want low addresses in the kernel. A null pointer is the address 0, or a small number if the program wants a field of a structure. If low addresses are translated, a write through a null pointer changes some memory and nobody notices.

So the loader builds two sets of tables. Both show the kernel, its stack, and all memory once more at a high address. Only the first set also has the low addresses, and gives back the same number for each: `1be15000` is at `1be15000`. The loader changes to the first set and jumps. The nucleus changes to the second as one of its first acts. The kernel of our earlier project has one set for itself, in which the low addresses of the firmware's remaining functions are translated as well (`vm_build()` in `kernel/mm.c`). We keep them apart, and use the first set again only when the nucleus has to call the firmware.

## A rule that no run would have shown

Between building the tables and changing to them, the loader has to make the firmware give up the machine, with a call named `ExitBootServices`. It may fail, because the firmware wants proof that the caller knows the newest list of memory. Then one reads the list again and repeats the call.

The first version of our loader would have printed a message if the firmware had refused for good. While looking up something else, I read this sentence in section 7.4.6:

> A UEFI OS loader should not make calls to any boot service function other than Memory Allocation Services after the first call to ExitBootServices().

Printing is such a function. The mistake could not show itself, because the first call has succeeded in every run. For the same reason the repetition has never been tried. The loader now sets a variable before the first call, and from then on its function for messages prints nothing.

## Registers are written as a whole

The processor has registers that switch its abilities on and off. The firmware has set them, and a kernel can read one, change a single bit, and write it back. Our first version did this.

It keeps everything else that the firmware had set. If the kernel needs one of those bits, it works, and nobody learns that it needs it. The earlier project had such a case. A bit in the register CR0 decides how errors of the old floating-point unit arrive. The simulator's firmware sets it, and the laptop's does not. A comment in its source (`kernel/kmain.c`) records that only the laptop showed the mistake.

The nucleus now writes four registers completely: EFER, CR3, CR4 and CR0. In the stopped machine CR0 is `80010033`, CR4 is `60`, EFER is `d00`, and each bit that is set has a name in `arch/x86_64/processor.c`. One of them matters for our frame: if bit 16 of CR0 is 0, the missing right to write holds only for programs, and a kernel may write to the page anyway. We set it to 1.

There was one more thing from the firmware that we used without knowing. The processor takes the privileges of the running code from a **segment**, an entry in a table called GDT. In lab 1 the register CS, which names this entry, contained `38`. We had never chosen that number. The table was the firmware's, and it lay in memory that our own list called free. The memory trial of lab 2 had overwritten it. Nothing happened, because the processor keeps a copy of the entry that it uses. It reads the table again at the next error, and there had been none. The nucleus now has a table of its own before it does anything else with memory.

## Counting the free frames by hand

Now the nucleus can look at memory. The firmware has left a list of ranges, each with a type. In this run it has 139 entries. These types may be used once the firmware is gone:

| Type | Frames |
|---|---|
| free | 109,567 |
| used by the firmware only until the kernel starts | 6,541 |
| used by the loader | 5,176 |
| together | 121,284 |

The third row needs care. The specification allows a kernel to take the loader's memory, because the *firmware* does not need it. But our kernel is in there. The frame `1bde0000` with our eight bytes belongs to a range of 5,157 frames of the type "loader data". The firmware cannot know what the loader has put there.

The loader knows, so it writes a second list into the boot record:

| What | First frame | Frames |
|---|---|---|
| a place where further processors begin | `9c000` | 2 |
| the nucleus | `1bddc000` | 36 |
| its stack | `1be00000` | 16 |
| the boot record, the firmware's list, the settings | `1be10000` | 5 |
| page tables | `1be15000` | 15 |
| together | | 74 |

The nucleus remembers the state of each frame in one bit, with 1 for "taken". It does this up to the end of the highest range that it may use. These are 126,816 frames. The bits are kept in groups of 64, so they need 1,982 groups of 8 bytes, or 15,856 bytes. That fills 4 frames more. (The other 5,532 of the 126,816 may not be used: the firmware keeps them, or there is no memory at these addresses.) The frame at address 0 is never given out, because 0 means "none". This gives

```text
121,284 − 74 − 4 − 1 = 121,205
```

and the log says 121205. When I did this calculation for the first time, in lab 2, my result was 3 too high. I had counted one frame for the bits instead of four. The machine was right.

The order in which the bits are set is chosen for the case that a list is incomplete. At first all frames are taken. Then the ranges that may be used are opened. Then everything that is known to be in use is closed again. A range that the firmware forgets to mention stays closed.

## The second source

This order does not help if the *loader's* list is incomplete. Suppose that somebody extends the loader and forgets the entry for the stack. The nucleus opens those 16 frames, since the firmware calls them usable, and closes only what it finds in the list. Every entry in the list is correct. A list does not contain the information that something is missing from it.

But the nucleus is running, so its page tables have to be right. They say which frame is behind each address of its code, its data and its stack. They were written by `map()` in `boot/image.c`. The list was written by other lines of code.

```mermaid
flowchart LR
    A[the firmware's list] --> C[one bit for each frame]
    B[the loader's list] --> C
    D[page tables] --> E{is every frame of the<br/>kernel marked as taken?}
    C --> E
    E -->|yes| F[give out memory]
    E -->|no| G[say which frame, and stop]
```

The nucleus goes through all its tables at every start. For each page of the kernel it asks whether the frame is taken, and it asks the same for each table on the way. Our frame is one of them: entry 4 of the table at `1be19000` leads to `1bde0000`, this is frame 114,144, and its bit has to be 1.

The same source file runs on the workstation in a test. There, a block of 64 MiB plays the part of the machine's memory. The test removes one entry of the list after the other:

```text
ok      missing entry 0: "the page at 2000000 is in use as a part of the kernel, but the boot record calls it free"
ok      missing entry 1: "the page at 2024000 is in use as the kernel's stack, but the boot record calls it free"
ok      missing entry 2: "the page at 2034000 is in use as the boot record, but the boot record calls it free"
ok      missing entry 3: "the page at 2038000 is in use as a page table, but the boot record calls it free"
```

The comparison has a limit. The boot record lies in no part of the kernel. The nucleus reads it through the high addresses at which all memory appears once more, used or not. The tables do not mark it as special, so there is a line of code that asks about it, and another one for the firmware's list. Nothing asks about the settings or about the two frames at `9c000`. If the loader forgot them, the nucleus would not notice.

We also believed that a trial in the whole simulated machine would find this kind of mistake. It takes every free frame, writes into it, and reads it back. It passes with a missing entry for the stack, and it even passes while it destroys the stack. How that happened, and what else reported success wrongly, is told in [[PROJECT REPORT - GLIMMUNG-OS - How a stopped kernel names its own line after the restart|Crash records across a restart]].

## A write to the page that we have followed

So far we have only *read* that our page must not be written. In lab 3 the nucleus learned to report such an attempt. The constants of one trial lie in the same page as the build's number. The trial writes to one of them, at `ffffffff80004ad0`, 28 bytes before our eight bytes:

```text
nucleus: page fault at ffffffff800032d4: writing to ffffffff80004ad0, which this page does not allow
```

The nucleus lay at the same physical place in this run, so the translation ends at the same frame, `1bde0000`. The last entry says that writing is not allowed, and the processor does not carry out the instruction. It looks for a function that handles error number 14, which is called a *page fault*. The addresses of these functions are in a table of 256 entries, the **IDT**. This is entry 14, read from the running machine in groups of 4 bytes:

```text
00080100 80008e00 ffffffff 00000000

function   ffffffff 8000 0100     in three pieces
segment    0008
own stack  0
kind       8e                     valid, for the kernel only
```

The processor puts the address of the instruction and some more values on the stack and goes on at `ffffffff80000100`. An error code tells our function that the page exists and that the attempt was a write. That is enough for the sentence in the log. A tool on the workstation finds the place in the source:

```text
$ tools/where e959cb110d9bc5e6 ffffffff800032d4
ffffffff800032d4 trial_constant, nucleus/trials.c:43
```

This line depends on everything before it. The rights come from the file, through `map()`, into the entry. Bit 16 of CR0 makes them count for the kernel. The segment `0008` has to exist in our own GDT.

### When there is no room to report

The report needs the stack. What if the stack is the problem? It has 16 pages, from `ffffffffbfff0000` to `ffffffffc0000000`, and it is used from its upper end downwards. The page below it is left out of the tables on purpose. One trial calls itself without end, and each call needs 288 bytes. The 227th call writes to `ffffffffbffeff90`. This is 112 bytes below the lowest page of the stack, in the missing page. The write fails with a page fault. The processor wants to put its values on the stack, at that same place, and fails again.

This is a *double fault*, error number 8, and it needs a function that can work. Its entry in the IDT differs from the one above in one digit: `80008e01` instead of `80008e00`. The 1 names a second stack, and the processor changes to it before it writes anything.

```text
nucleus: double fault at ffffffff8000342c: the stack is full
```

Without this digit the machine restarts silently. This was experiment 2 of lab 3.

## What the fourth lab adds

A report on the serial port helps only where somebody reads it, and the laptop has no serial port. In lab 4 the nucleus stores the facts of a crash in the firmware's flash chip and restarts the machine, and the loader prints them. For this it returns to the first set of page tables for a moment. The other report describes this part: [[PROJECT REPORT - GLIMMUNG-OS - How a stopped kernel names its own line after the restart|Crash records across a restart]].

## What we believed, and what corrected it

| We believed | What corrected it |
|---|---|
| The loader may print a message when the firmware does not let go. | Reading the specification for another reason. |
| Changing one bit of a register is the careful way. | A mistake of the earlier project that only the laptop had shown. |
| We use nothing of the firmware's after the jump. | The segment number `38` in a list of registers. |
| A trial that writes to every free frame finds a frame that is not free. | Removing an entry on purpose. The trial passed. |

In all four cases our system ran, and its log looked right. Running it once more would not have helped. What helped was reading, a value that nobody had asked for, the experience of another machine, and breaking something on purpose.

## Where the result differs from the plan

- **Two sets of page tables.** The plan only said "first page tables". The second set came from the wish that a null pointer should fail.
- **The comparison runs at every start.** The plan asked for a test on the workstation in which a missing entry is caught. It did not say how. As soon as the comparison existed, the nucleus could run it as well.
- **The loader measures the processor's clock, not the nucleus.** The firmware has a function that waits for a given time, and only the loader can call it. Our first measurement took 20 ms once. It was right in this milestone and wrong in the next one, when several simulated machines ran at the same time and it came out more than twice too long. Now the smallest of ten short measurements counts.
- **The number of frames for page tables.** In lab 2 the loader reserved 512 frames for tables, whatever was needed, and the nucleus had 120,713 free frames. Today it takes them one by one and enters what it has taken: 15. The change came with the second kernel, which has to place a nucleus with the same code.
- **The laptop.** The plan ends there. That step is open.

At the end of lab 4 (tag `lab-04`) the loader and the nucleus together have 1,948 lines, tests and tools not counted.

## What this does not show

The laptop's list of memory is unknown to us. It may contain types and holes that the simulator's list does not have. The comparison would notice a contradiction with the kernel's own pages. It would not notice if the firmware called a range free that it still uses.

The first set of tables shows the first 4 GiB completely, because the firmware's functions may use any address there. The registers of devices are in this range, and our entries treat them like ordinary memory. The processor has other registers that should correct this for devices. We have not checked that on the laptop.

The trial with all frames shows that they keep what is written for a moment, while one processor writes. It says nothing about devices that write to memory by themselves. No such device was in use here.

## If we began again

We would keep the two sets of tables and the comparison. The comparison takes about 40 lines. It has not changed since lab 2, although the loader's list has.

We would write the functions for errors before the list of free frames. We did it the other way round, and a trial that destroyed its own stack ended in a silent restart.

We would also print the registers at the first instruction of the first kernel and explain each value before going on. The number `38` was visible from the first day. It would have led to the firmware's table before we overwrote it.

What may be useful elsewhere is this: **to check a statement, compare it with something that was produced in a different way.** It holds for a list of used memory, and equally for a list of files that a backup should contain or of customers who should get an invoice. Going through the list finds entries that are wrong. Only a second source finds what is not there. To try it, delete one entry from such a list and see whether anything notices.

## Try it

It needs Linux with KVM, QEMU with the OVMF firmware, clang and lld.

```text
$ tools/build.sh
$ tools/qemu.sh trial=memory
$ tools/qemu.sh trial=constant
```

The first run prints the number of free frames. Yours will differ, because the firmware reserves other amounts for other numbers of processors: with one processor we got 121,230. The second one prints the report of the forbidden write.

Then remove the entry for the stack: in `place_kernel()` in `boot/image.c`, replace `!use(boot, USE_STACK, stack, record)` by `0`, and build again. Before you start it, write down what the nucleus will say. With the comparison in place it refuses to go on and names the first frame of the stack.

## Where to read on

- `handbook/01-the-first-line.md`, `02-which-memory-is-free.md` and `03-when-an-instruction-fails.md`: the labs, with experiments and links to the sections of the manuals
- `boot/image.c`: checking the file, `map()`, and what goes into the list
- `nucleus/memory/frames.c`: the bits, and `frames_agree()`
- `arch/x86_64/processor.c` and `traps.c`: the registers and the tables for errors
- `tests/memory.c`: the test on the workstation
- [[PROJECT REPORT - GLIMMUNG-OS - Holding, reading and replacing a running kernel|Stopping, inspecting and replacing the nucleus]] and [[PROJECT REPORT - GLIMMUNG-OS - A second kernel that answers over the network|The monitor: a second kernel with USB networking]]: what comes after these four labs
