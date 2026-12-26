---
title: "F12-OS: What Linux needs to find in a computer that a program plays"
aliases:
  - F12-GUEST report
  - Linux as a guest of Glimmung
  - A small virtual machine monitor in ring 3
tags:
  - project
  - operating-systems
  - virtualization
  - vt-x
  - virtio
  - linux
  - x86
  - testing
status: active
type: project
created: 2026-12-26
repo: 2026-12-24--f12-os
---

# What Linux needs to find in a computer that a program plays

Glimmung is a small kernel for one laptop, the Framework Laptop 12. It is built with clang, a linker and Python, and those are programs for Linux. To build Glimmung on the laptop itself, there are two ways: imitate the system calls of Linux until all these tools work, or run Linux and give it a computer of its own. This report is about the second way.

In December 2026 an unchanged Linux kernel started inside Glimmung on the laptop, in about a quarter of a second. One night later it fetched a compiler over the network and built another Linux kernel in 203 seconds. The part that needs the processor's highest privilege is 607 lines of C and 75 of assembler. The rest, about 3,000 lines, is an ordinary program.

The report explains the design from the first instruction of the guest to its disk and its network. It then follows the mistakes, because most of what we learnt about Linux came from a number that was slightly wrong.

> [!summary]
> - The kernel enters and leaves the guest, owns its memory and ends its turn. Every device is played by a program in ring 3. If that program fails, one program ends.
> - The guest runs inside a system call of its program. So the scheduler needed no change, and a guest that never rests holds nobody up: another service answered in 79 to 122 µs, with and without it.
> - Going to the program in ring 3 costs 1.0 to 2.1 µs. While Linux compiled a kernel, that was 0.9 % of the time. Interrupt controllers in the kernel are not needed at this rate.
> - The guest's network carries no packet to the outside. The program ends each TCP connection itself and opens one of its own.
> - Linux asks for devices that no table names, and keeps memory that it calls free. Both were found by counting what the guest does.
> - Arithmetic is as fast as outside. Steps through 16 MiB in random order are 9 % slower and fail our limit of 5 %. The reason is the second set of tables: with 4,096 pages, a step takes 3.5 ns longer.
> - Not done: the installed Linux on the laptop's own drive, more than one processor, a screen.

**Status.** Run on the laptop: starting, stopping, a shell in a window, disks in memory, the network, a change of the kernel under a running guest, and the build of Linux 7.3. The repository is private; short excerpts are shown here.

## 1. The question

An operating system kernel does not ask for permission. It switches interrupts off, writes page tables, and stops the processor when it has nothing to do. If it ran as a normal program, the first of these instructions would end it.

Processors of today have a mode for this. In Intel's version, VT-x, a **guest** has its own ring 0, its own page tables and its own interrupt flag. A structure in memory, the **VMCS**, says which instructions and events bring the processor back to the real kernel. Such a return is a **VM exit**. It comes with a number for the reason and a few fields that describe it.

Memory is translated twice. The guest's page tables lead from its virtual addresses to what it takes for physical ones. A second set of tables, the **extended page tables** or EPT, leads from there to real memory, and the guest cannot see it.

The hardware thus answers the question of how a second kernel can be kept under control. It does not answer what that kernel should *find*: which memory, which clock, which disk. The program that gives these answers is called a **monitor**.

## 2. Where to draw the border

```mermaid
flowchart LR
  subgraph G[guest]
    L[Linux and its programs]
  end
  subgraph K[Glimmung's kernel, ring 0]
    E[guest.c: enter, leave, memory, turns]
  end
  subgraph P[a program, ring 3]
    M[boot, ACPI, CPUID, interrupt controllers, serial port, virtio]
  end
  L -- VM exit --> E
  E -- reason and registers --> M
  M -- registers and an interrupt --> E
  E -- VM entry --> L
```

Linux's own monitor, KVM, plays the interrupt controllers inside the kernel, because they are used so often. We began with everything outside and fixed a number beforehand: if the trips to the program took more than 5 % of the time while something is compiled, the interrupt controller would move in.

The reason for beginning outside is what a mistake costs. A monitor reads numbers that a stranger has chosen: a port, a length, an address. If the code that handles them fails in ring 3, one program ends, its guest with it. A crash was planted to try it, and the desktop went on.

The kernel offers the program three calls:

| Call | What it does |
|---|---|
| `guest_open(pages)` | the program has a guest from now on, with so much memory at most |
| `guest_run(state)` | the guest runs until something needs the program |
| `guest_drop(address, pages)` | the guest does not use this memory any more |

### 2.1 A turn

`guest_run` is a system call like any other, and the guest runs *inside* it. The scheduler sees a program that has the processor. Its turn is one millisecond, and its account of processor time includes the guest.

```text
guest_run:
  VMX on, load the guest's registers
  repeat
    enter the guest
    an interrupt of this machine?  -> its handler runs at once
    memory without a page yet?     -> put one there
    anything else?                 -> leave the loop with the reason
  until the turn is over
  save the guest's registers, VMX off
```

An interrupt of the real machine is always an exit, whatever the guest has done with its own interrupt flag. So a guest cannot refuse to be interrupted. This was tested with four guests of a few bytes that do nothing but harm; one consists of `cli` and a jump to itself. Beside them another service answered in 87 and 97 µs in the median, against 119 µs without them.

Two exceptions need care. If the handler for an alignment check raises an alignment check, the processor delivers exceptions for ever and never looks at interrupts. KVM turns these into exits for this reason, and so do we.

### 2.2 VT-x only during a turn

VT-x is on only while the guest has its turn. The usual way is to switch it on once. Then everything that ends or suspends a kernel has to know about it: replacing the kernel while the machine runs, sleep, the report after a crash. With the switch around each turn all of these find an ordinary processor.

The price was an estimate of 1 to 3 µs, and the rule allowed 10. The laptop measured 1.2 µs for a turn of 1,000.

## 3. Before the first line

A Linux kernel file, a bzImage, has an entry for loaders that are already in 64-bit mode. Four things have to be there: the processor in that mode with memory mapped to itself, a list of the memory, a command line, and ACPI tables that say what else exists.

Our tables take 580 bytes. They describe one processor, two interrupt controllers and a serial port, and they contain the flag "hardware-reduced", which tells Linux not to look for most of the old parts of a PC.

The first letter that Linux prints is an `out` instruction to port 3F8h, where every PC had its first serial port. In a guest it is exit number 30. The kernel hands over the port, the size and the registers; the program keeps the letter and says "go on behind the instruction".

### 3.1 The clock that no table names

After the first messages Linux seemed to stop. An exit says where a guest is, but not what it is waiting for. So the monitor began to count reads of ports where nothing is. One stood out: port 71h, 18,264 times.

Behind ports 70h and 71h every PC since 1984 has its clock chip. The tables did not name it, and Linux asked anyway. Where nothing is, all bits read as 1, and one of these bits means "I am being changed, wait". Linux waited for a second.

The guest got a clock, and its first date was in the year 2020. The chip can give numbers in two forms, and a bit in one of its registers says which. We gave the year 26 as the number 26, 1Ah, and set the bit. Linux 7.3 reads the bit and ignores it on a PC (`drivers/rtc/rtc-mc146818-lib.c`, line 165). It took 1Ah for two decimal digits: 1 · 10 + 10 = 20.

### 3.2 A guest that never slept

A shell that waits for a key should cost nothing. Ours woke a thousand times a second. Linux distrusts the processor's counter if no second clock watches it, and then keeps a periodic tick. The words `tsc=reliable` end that.

25 wakes a second were left, and our limit was 20. Linux can be asked: its tracing of timers and work queues named one function, `toggle_allocation_gate`. It belongs to KFENCE, which looks for mistakes in the use of memory and wakes every 100 ms. Without it, 6 were left, and an idle guest takes 0.06 % of the processor.

**The general rule:** if a guest is busy without a reason, count its exits by kind, and then ask the guest with its own tools.

## 4. A disk in three descriptions

The serial port costs an exit for each letter. **Virtio** is the agreement that avoids this for larger things. The guest's memory lies in the monitor's address space anyway, so the guest writes down where data are to go, and rings once.

This is a request of Linux to its new disk, as it stood in memory. First a *description* of 16 bytes: an address, a length, flags, and the number of the next one.

```text
80 02 7c 02 00 00 00 00   10 00 00 00   01 00   01 00
address 27c0280h          16 bytes      more    next: 1
```

It is the first of three pieces:

| Piece | Bytes | Written by | Contents |
|---|---|---|---|
| 0 | 16 | guest | "read", sector 2 |
| 1 | 1,024 | monitor | `00 00 01 00 00 00 04 00 …` |
| 2 | 1 | monitor | 0: it went well |

Sector 2 is byte 1,024, where an ext4 file system keeps the structure that describes all others. The answer can be read by hand: 65,536 files at most, and 40000h = 262,144 blocks of 4,096 bytes, which is the gigabyte that the disk was given.

The bell is one write to one register. A request for 131,072 bytes costs the same number of exits as this one.

Every address in these tables comes from the guest. The monitor passes each through one function that knows how much memory the guest has. A chain of descriptions ends after as many steps as the queue has places, because a guest could write one that leads back to its beginning.

### 4.1 An image that cannot be written

A disk begins with an image, which is only read. What the guest writes goes into a second area, the **overlay**, in blocks of 4 KiB. A read looks there first.

The separation is in the types and not in a rule that one has to remember. An image is a structure with a function for reading and none for writing. The one function that stores a block gets the overlay as its argument, and never learns where the image is. When the overlay is full, the guest gets an I/O error, as from a real disk that is full.

This prepares the next step. The laptop's drive has an installed Linux on it, which is to run as a guest one day while the drive is never written.

## 5. A network without packets

The first plan was the usual one: carry the guest's packets to the network card and rewrite their addresses. It would have needed a new way for raw packets through the kernel.

The monitor plays the other computer instead. The guest sends a SYN to some address. The monitor opens a connection of its own to that address, as any program can, and answers the guest when it is open. From then on it carries bytes.

```mermaid
sequenceDiagram
  participant L as Linux in the guest
  participant M as monitor
  participant W as a server
  L->>M: SYN
  M->>W: opens a connection of its own
  W-->>M: accepted, or refused
  M-->>L: SYN and ACK, or RST
  L->>M: bytes
  M->>W: the same bytes
```

This has three consequences:

- **No packet of the guest reaches a cable or the radio.** Nobody outside can see that there is a guest.
- **The rules for programs hold for the guest.** The kernel refuses each program a connection to the laptop itself, so a guest cannot reach the services there. Private addresses need a word at the start.
- **It is not a complete network.** There are TCP to the outside, names, automatic addresses and an answer to `ping` of the monitor. There is no UDP to the world and no way in.

In two runs on the laptop it reached 43 and 28 MB/s, where a program of ours got 54 and 46 from the same place.

## 6. Memory that is free, and yet not

A page of the guest's memory comes at its first touch. A guest that may have 512 MiB and uses 90 costs 90. The way back is harder, since only Linux knows which pages it does not need.

Virtio has a device for this. Linux names free pieces of at least 2 MiB, and `guest_drop` takes them out of both sets of tables. The rule for the test: 200 MiB are written into a file in memory and deleted, and at least 150 come back.

On the laptop 146 came back. In the simulator we asked Linux before and after: it counted 33 MiB fewer free pages, although neither its cache nor its tables had grown. Those pages were free, and in no list of free pieces.

Each processor has a private list of free pages, to hand them out quickly. Linux calculates how long it may become: up to an eighth of the memory, divided among the processors (`mm/page_alloc.c`, version 7.3, lines 100 and 6280 to 6297). With eight processors that is little for each. A guest with one processor may keep much, and the function that names free pieces never looks there.

| 1 GiB, in the simulator | full | 35 s after the deletion |
|---|---|---|
| Linux by itself | 289 MiB | 151 MiB |
| `sysctl.vm.percpu_pagelist_high_fraction=1000` | 283 MiB | 97 MiB |

On the laptop, 296 MiB then fell to 111 within five seconds.

## 7. What it costs

Each limit was written down before the first measurement. Where two numbers stand, there were two runs; the third number for 16 MiB is from five pairs in a run of its own.

| On the laptop | Result | Limit |
|---|---|---|
| start to the prompt, ten times | 235 to 288 ms | – |
| VT-x on and off, registers in and out, for one turn | 1.2 µs | 10 µs |
| an exit, through the program, and back | 1.0 to 2.1 µs | 5 µs |
| an idle guest | 0.06 %, 6.3 wakes a second | 0.5 %, 20 |
| arithmetic, compared with outside | +0.0 %, +0.9 % | +5 % |
| random steps through 16 MiB | **+6.4 %, +13.7 %, +9.2 %: failed** | +5 % |
| random steps through 1 MiB | +2.6 % | +5 % |
| a disk in memory: read | 3,333 and 5,000 MB/s | 200 |
| the same, written | 1,429 MB/s, both times | – |
| network, compared with a program outside | 80 %, 61 % | 50 % |

**The trips to ring 3.** Building Linux took 221 seconds with everything around it, and 1,413,706 exits went through the program, at 1.44 µs each. That is 0.9 % of the time. Nine of ten were writes to registers of the processor, some 6,000 a second. The estimate that had made us begin outside was right, and now it is a number.

**The failure.** Random steps through 16 MiB are slower in the guest than our limit allows. After the first run we had an explanation. A processor remembers recent translations. If one is missing, it reads up to 4 tables outside of a guest and up to 24 inside, because the guest's own tables lie at addresses that need translation too. All our pages have 4 KiB, so 16 MiB need 4,096 translations.

We wrote down what would have to be true then: steps through 1 MiB, which need only 256 translations, are within 1 %, and those through 16 MiB are again about 6 % slower. The second run gave 2.6 and 13.7 %. The explanation failed its test.

But the program *outside* had been 12 % faster in the second run than in the first, and it has no second tables. So something else changed as well, and a better test was needed. It takes five pairs of a new guest and a new program, in turn. It measures pieces of a millisecond and uses the one in the middle. And it takes apart what had been mixed: one place in each of many pages, against as many places side by side in few pages. The first needs the tables, the second only the caches. What each outcome would mean was written down before the run.

| Random steps, ns each | guest | outside | more in the guest, in five pairs |
|---|---|---|---|
| one place in each of 256 pages | 2.7 | 2.7 | 0.0 |
| … of 2,048 pages | 7.2 | 6.4 | 0.7 to 0.9 |
| … of 4,096 pages | 12.0 | 8.5 | 3.4 to 3.7 |
| … of 8,192 pages | 13.3 | 9.1 | 4.0 to 4.3 |
| as many places side by side, all sizes | | | 0.0 |
| 16 MiB, every word | 53.2 | 48.7 | 3.5 to 5.0 |

So it is the tables. The explanation had named the right cause, and its prediction had been too exact. The same program outside of a guest took 46.1 ns in one start and 49.7 in another. Whoever compares one guest with one program can find anything from 3 to 17 %, and we had taken the number of a single comparison for the size of the effect. The 2.6 % for 1 MiB are still not explained.

**The remedy** would be entries of 2 MiB in the second tables. The most that they can bring is the whole difference, 4 ns of 53. They would cost memory, because the first touch of a piece would take all of it, and a second kind of entry in every function that gives memory or takes it back. That is a proposal. Whether a compiler would notice has to be measured first.

## 8. Checks that were wrong

Three failures, two of the last run and one of an earlier one, were not the guest's.

**Nine letters too many.** The guest counted from 8,001 to 12,000, and the text had 26,008 letters where 25,999 were expected. The shell ends each prompt with an invisible question to the terminal: where is the cursor? The console in the web page answered, `ESC[24;10R`. When this arrived, the shell was no longer reading, because the check had already given the next command. Linux shows letters that arrive while a program runs: `^[[24;10R`, nine letters. We reproduced it by sending the answer in the middle of a count. That a page was open on the laptop at that time is an inference. The check and the page were two users of one terminal.

**A limit from another size.** An earlier check reported that pages stayed behind after a guest had ended. The limit had been taken from a guest of 256 MiB and applied to one of 512, whose page tables may be twice as large. The limit is calculated from the size now, and a second test asks for exact equality where Linux lies at the same address each time.

**A kernel that was there.** The build was reported as failed. The check had looked for a line that ends in `bzImage`, and `ls` had written the name in colour, with invisible letters behind it. The check now reads the file: its size, the word `HdrS` at 202h, and its version. The run did not count as passed until it was repeated. The second time the file had the word and called itself 7.3.0.

In all three the rule stayed as it was, and the result stayed written down as a failure. A limit that moves after a measurement would say nothing about the next one.

## 9. What holds elsewhere

1. A monitor can keep every device outside of the kernel, if the trip there costs a microsecond or two and the guest makes some thousands a second. Measure the product of both, not the trip alone.
2. A guest that runs inside a system call of its program needs no scheduler of its own.
3. Linux on a PC reads the old clock chip even when the tables say that the old hardware is absent, and takes its numbers as decimal digits.
4. A guest without a second clock should be told to trust its counter. Otherwise it never rests.
5. Page reporting does not see the processors' private lists. A guest with few processors gives back less than one expects.
6. If programs already have connections, a guest's TCP can end in the monitor. That is less than a network, and it takes nothing new in the kernel.
7. What a program prints for people is a poor thing to test. Colours, questions to the terminal and echoes are all in the same stream.

## 10. What is missing

- **The build of Glimmung itself in the guest,** compared byte for byte with the one from the other computer. This is the next step, and the purpose of all others.
- **The Linux that is installed on the laptop's drive.** It lies on an encrypted partition, will only be read, and waits for its owner's decision.
- **More than one processor for a guest.** A build uses one of eight today.
- **A screen, a keyboard device, sound.** The guest has a console in a window.
- **A guest does not survive** a change of the kernel or sleep. It ends as after a power cut.
- **No protection against side channels.** A guest with hostile code could try to guess what the kernel holds. For our own Linux this was accepted.

## Where things are

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/kernel/guest.c`, `guestrun.S`: the part in ring 0
- `book/kern/devloop/user/guest/`: the monitor; `boot.c`, `acpi.c`, `cpu.c`, `apic.c`, `clock.c`, `virtio.c`, `disk.c`, `net.c`
- `book/kern/devloop/js/drivers/machine.js`: the interface in JavaScript that describes and starts a machine
- `ttmp/2026/12/25/F12-GUEST…`: the design guide with the rules, the diary, the scripts, the sources
- `notes/hw-runs/2026-12-25…` and `2026-12-26-cycle50-linux-guest-step-3.txt`: the records of the laptop
- section 22.9 of the book: the first guest, of twelve instructions
