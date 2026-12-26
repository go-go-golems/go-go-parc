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
> - An encrypted Ubuntu from a test disk has its login 13.3 s after its start on the laptop, a small desktop has a window, and the laptop's own drive refuses the guest. In a simulator only, so far: the password reaches nobody but the guest (section 10).
> - On another processor than the desk's, a guest that calculates takes 1 % of the desk's processor instead of 95. It is itself 7 % slower there, and each exit costs 5 to 7 µs more. A typed letter seemed to be late there; the clock of the test was, and a second run has confirmed it (section 10.8).
> - Not done: the installed Linux on the laptop's own drive, more than one processor.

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

## 10. A disk that has to stay as it is

*On 26 December the laptop ran the central part of this section: the refusal of its own drive, an encrypted Ubuntu from a disk that we had made for the test, and a desktop in a window. In the afternoon it ran the guest on another processor (10.8). The planted mistakes and the search for the password have only run in a simulator.*

The purpose of the guest is to run the Linux that is already installed on the laptop's drive. Its owner uses that system, so it must be exactly the same afterwards. But a system that starts also writes: it plays back the journal of its file system, counts the mount and writes logs.

### 10.1 An overlay, and its table

The guest gets the whole drive with its partition table, and each read of a block that it has not written goes to the drive. Each write goes into the monitor's memory, the **overlay**, and stays there until the guest ends.

The first overlay had a table with four bytes for each block of 4 KiB of the disk. For a disk of 1 GiB that is 1 MiB. For a drive of 1 TB it is 954 MiB, before anything was written. A hash table needs room only for what may be written: 8 MiB for 2 GiB of writes. In one life on the laptop the test system read 80.2 MB, wrote 105.8 MB, of which 104.9 were our own test file, and kept 25,827 blocks.

| Since the start, on the laptop | First life | Second life |
|---|---|---|
| asks for the passphrase | 1.9 s | 1.9 s |
| has refused a wrong one | 5.2 s | not tried |
| login | 13.3 s | 10.1 s |

The second life asks for its passphrase as if the first had never been. That is the purpose of the overlay, seen from the inside.

### 10.2 Showing that something does not happen

"No write reaches the drive" can be true today and false after the next change. So several independent parts refuse it. The kernel lets the monitor ask the driver only two questions, and none of them writes. The driver answers only if a constant in its text allows it, and for the laptop's own drive it says no until the owner has decided. All commands of the driver go through one function that lets only the read command pass.

Each of these was tried with a mistake on purpose:

| Mistake on purpose | What happened |
|---|---|
| a monitor that also asks six questions which it may not ask, twice | twelve refusals with the name of the question in the log; the disk's file has the same SHA-256 |
| a driver with eight commands that change something | eight refusals; no change |
| the same driver without its last check, one write | the file changed, and the drive's own counter went from 0 to 1 |

The third row is the control. In its first run that day the file did *not* change, although the drive had written: the file was the one from the day before, and it already held the same bytes. A test that compares needs a fresh object, or "equal" means nothing.

### 10.3 The kernel that the disk itself names

There is no firmware and no boot loader in this computer. What the boot loader would find out stands in a text file on an unencrypted partition: which kernel, which initial files, which words. The monitor reads it with some 300 lines for the file system ext4, through the same function that serves the guest's own reads.

One property of such initial files made our first attempt hang. dracut, which makes them, puts in only what "this computer" needs. We had made ours in a place where nothing was encrypted, so the part that opens an encrypted partition was missing, and the start waited for ever. The disk hung in the same way in plain QEMU. This is why it had to start there first: what fails in both places is not the monitor's fault.

### 10.4 Who hears the password

On the usual way a key passes the keyboard's driver, the desk's queue, the browser, the page, the web server and the monitor. For a password the kernel now **lends** the keyboard to the monitor for one line. Nobody else gets the keys, the driver's record of recent bytes stays empty, and the kernel paints a blue disc over everything in the corner of the screen. A page can imitate a question for a password. It cannot paint this disc.

The test types an invented password on the simulated keyboard, ends the guest, and searches all of the simulated machine's memory for it, in seven forms: letters, two-byte letters, keyboard codes, queued keys, and each half alone. It was nowhere in 1.7 GB. Typed on the usual way, the same search found it four times. While the guest runs, one copy exists. It is gone at the end because the kernel fills the pages of such a guest with zeros.

That test finishes its line. What stays if the line is *not* finished is a different question, and reading the source with it in mind found three places. Half a password would stay at the guest's question, in front of the next attempt. A buffer for 4,096 letters kept each letter after it had been read. A machine that is put to sleep in the middle of a line would keep the keys in the kernel's queues as long as it sleeps. Nobody had seen one of them go wrong. All three are closed, and a second test now gives up in the middle in each way that there is, sleep included: nothing of the half is left in 1.9 GB, and the same half typed on the usual way is found ten times. For every secret in a program it is worth asking what happens to it if the next step never comes.

Another test found a real mistake by doing nothing. The loan is to end after 60 s without a key, and it ended after 19. The monitor's question waited for 20 s, and its patience was 20 s as well, so chance decided which ended first. A test that typed at once could not see that.

### 10.5 A window

For the picture the guest has a virtio graphics device without 3D. Linux says where in its memory the picture lies and which rectangle is new. The standard has two steps, "transfer" into the device's own memory and "flush" to the screen. The monitor sees the guest's memory anyway, so "transfer" only gets an answer, and "flush" copies the rectangle straight into the picture of our window. Keys and pointer go back as two virtio input devices; the pointer sends places and not steps, so the guest's pointer is where the desk's is.

All of this reads numbers that the guest has chosen. The same source files were therefore compiled for a PC with the compiler's checks for each access to memory, and got three million commands, many of them wrong on purpose. No access went astray. Whether such a test can see anything has to be shown, too. The first mistake that we planted was harmless, because a later line cut the rectangle to the window. The second one was dangerous and stayed unseen, because our lying guest never named memory near the end. After that was changed, two planted mistakes were found within seconds.

On the laptop, 1280 × 800 random points painted by a guest and read back from our picture were all equal, and Weston, a small desktop, had its shell 1.4 s after the start and followed five changes of its window's size.

### 10.6 A rule that failed, and an explanation that was a guess

One rule for the end of a guest had been written before any test: *as many free pages as before*. It failed. The first life of a guest left 3,589 pages of 4 KiB behind in the simulator, the second one 126. The rule was then changed to compare the second life with the first, which asks whether the loss *grows*. That can be the better question, but a rule that is changed after a failure proves less than one that was passed. So both verdicts are kept: as written, failed; as changed, passed.

There was also an explanation, that the pages were the tables of the guest's memory. It was plausible, it was written down, and nobody had looked. Then the laptop said 690 for the same guest. The same test on another morning, with 3,290 pages missing, counted them by name:

| Pages that are gone after the first life | |
|---|---|
| the monitor | 1,857 |
| a service that measures how the machine started, and was itself still starting | 1,223 |
| others | about 210 |

Of the monitor's 1,857, its source explains 1,811: 1,026 for tables, one for each 2 MiB of the guest's 2 GiB and two above them, 528 for sixteen windows onto the disk, 257 for a buffer. The other 46 are not explained. On the laptop another guest had been there before and had left 384 tables and all the buffers, which leaves 640 tables for this one; that fits the 690, but it is a calculation.

The calculation did not last a day. The next run on the laptop printed the names. A guest of 1 GiB had been there before, so at least 512 tables should have been missing for the 2 GiB of this one, and the monitor grew by 361 pages in all. A table is only made when somebody touches one of its 2 MiB, and all of them had been counted. How many a starting Ubuntu touches is not known.

The next guest uses the pages again, so nothing is lost. The lesson is about the explanation. It was half right, and half right is the kind that survives, because every later look finds something that agrees with it. The count by name took ten lines of a script.

### 10.7 A guest that leaves the first processor to the desk

The kernel and the desk work on one processor, and a guest took turns with them there. A calculation of our own that needs 0.29 s beside a guest at rest needed 0.71 to 0.79 s beside a guest that calculated. Now a turn of the guest may run on another processor: the kernel hands it over, the other processor enters VT-x, runs the guest until something needs the monitor, leaves VT-x, and the turn comes back. The same calculation then takes 0.36 s, and the guest's share of the first processor falls from 89 % to 0.5 %.

Two details decide whether this is safe and whether it is fast.

- **A processor in VMX root operation ignores INIT** (Intel SDM, volume 3C, section 26.8), and INIT is how the next kernel starts the other processors. If the kernel crashes while a guest is elsewhere, that processor has to leave VMX operation before it is stopped, or the next kernel never gets it.
- **A page that is missing is a trip home.** Only the first processor may give out memory. A Linux that starts touches its pages one after the other, so the first version made 17,827 trips and started in 8.6 s and not in 1.5. When each trip brings the sixteen pages around the missing one, 1,095 trips are left, and the start takes as long as at home.

These numbers are from the simulator and only compare one with the other. The laptop's are in 10.8.

Two results on the way were none, and both teach the same thing.

- **A test passed without its condition.** The disk and the network of a guest elsewhere were tested, everything passed, and it was written down. Then the script was made to say how many turns the guest had had elsewhere: 0. Its description allowed it to leave, and the kernel's switch was off. The test now fails if the guest was not where it should have been. With the switch on it had 62,759 turns elsewhere and passed.
- **A test failed without a fault.** One stage gave no result for 400 s, which looks like a guest that is lost between two processors. The source was read for a wake-up that gets lost, and six more runs were watched. The kernel had ended the *test*, because it calculated for 1.8 s without a rest on a busy day; the service then began anew, and nobody was left who could have answered.

A test has to show that its condition was there, and that the one who should answer was still there.

### 10.8 The same guest in both places, on the laptop

At 15:58 on 26 December the laptop ran the same guest beside the desk and elsewhere, in one test of two minutes. "Large" is the second large core of its Core i3-1315U, "small" one of the four small cores.

| | Beside the desk | Elsewhere, large | Elsewhere, small |
|---|---|---|---|
| the first processor's time for the guest | 95 % | 1 % | 1 % |
| a calculation of our own on the first processor; 228 to 236 ms while the guest rests | 452 to 462 ms | 242, 255 ms | 235, 243 ms |
| a calculation in the guest | 27.1 ms | 29.0 ms | 38.9 ms |
| start of Linux up to its shell | 231 to 273 ms | 255, 257 ms | 338, 348 ms |
| one exit for a port, with all that belongs to it | 8 µs | 14 to 15 µs | not measured |
| a typed letter and its echo, median | 9.08 ms | 10.02 ms | 10.04 ms |
| a question to the monitor, median | 1.02 ms | 0.055 ms | 0.056 ms |

The guest calculated right in all three places: 25 checksums of 20 MB, and 25 programs that watched their vector registers while the guest was called home and sent away.

Three rules that had been written before the run were missed. Each for a different reason.

**The guest's speed.** The rule asked for 95 % of the speed at home on a large core, and it was 93. The factor between the two times is 1.072. The processor may run at 4.5 GHz while one large core is awake and at 4.2 while two are, a factor of 1.071, and the first processor was awake because the test works there. So the likely reason is the clock, and the rule asked for something that this machine does not offer. The clock itself was not read during this test.

**A work that is nothing but exits.** It took 1.8 times as long, where 1.5 were allowed. The monitor stays on the first processor, so each exit is a way home and out again. For real work this is small: the Linux kernel that was compiled in a guest needed 1.4 million exits in 221 s, and 6.5 µs more for each would be 9 s, or 4 %. That is calculated.

**The echo.** Here the test was wrong, and its mistake is worth a closer look, because it can hide in any comparison of two arrangements.

Begin with the last line of the table. Why does a question need a millisecond beside the desk? A program of this kernel may calculate for 1 ms before another one has its turn, and the guest's time belongs to the turn of its monitor. The monitor answers the question at once. Then it has nothing more to do and lets its guest run for the rest of the turn. Whoever has asked gets the processor after that, and finds an answer that has been there for almost a millisecond. Elsewhere the guest leaves, the first processor is free, and the answer is found at once.

Now the test of the echo. It types a letter, waits for the echo, wipes the letter out, sleeps for 10 ms and types the next one; its clock runs from the typing to the echo. The monitor does not report every letter at once. It waits for 20 ms after the first new one and reports all of them together. After the wiping out the guest writes something as well, and this is the first new letter. So the next letter's echo arrives 20 ms after the *wiping out*. Let `T` be the moment when the monitor takes the wiping out, in milliseconds:

| | Beside the desk | Elsewhere |
|---|---|---|
| the test has the answer to its wiping out | T + 1.0 | T + 0.05 |
| it has slept, types and starts its clock | T + 11.0 | T + 10.05 |
| the report with the echo comes | T + 20 | T + 20 |
| the clock shows | 9.0 | 9.95 |
| measured | 9.08 | 10.02 |

The echo arrives at the same time in both cases. Beside the desk the clock starts later. In six rows of measurements the echo's difference and the question's difference agree within 0.04 ms. One step of the calculation was taken from the question and not from the wiping out itself. A second run measured it, further below.

Before that, three other reasons had been looked for in the simulator, whose numbers scatter by more than a millisecond: the order in which programs get their turns, the price of a way home, the guest's answer to a key. The laptop's numbers were so steady that two differences of the same size, with opposite signs, stood in one table. *If a measurement compares two arrangements, each step of the measuring has to take as long in both, or be measured itself.*

**The rule for the echo has had three forms,** and a "passed" says little without the form. Written before the first run: a letter at most 0.5 ms later than at home, and none takes 20 ms. It failed every time, and its second half could never hold, since the monitor waits for 20 ms on purpose. Changed after the failure: the same for a question to the monitor. It passed, but it does not touch the guest, and whoever is elsewhere wins it by a turn. The third form lets the test rest for 45 ms before each letter, so that the 20 ms begin with that letter in both places. It was written before its first run. In the simulator it passed in four rows of five.

**The second run,** 55 minutes later, had a prediction: the letter that is typed after a rest takes 20 to 22 ms in both places, and the answer to the wiping out about 1 ms beside the desk and less than 0.1 elsewhere. If one of the two were wrong, so would be the explanation. Medians of five rounds, in microseconds:

| | Beside the desk | Elsewhere | Difference |
|---|---|---|---|
| a letter's echo, as in the first form | 9,076 to 9,086 | 10,027 to 10,039 | +942 to +961 |
| the answer to the wiping out | 1,021 to 1,022 | 24 to 29 | −992 to −998 |
| a letter after 45 ms of rest | 20,157 to 20,240 | 20,157 to 20,174 | −79 to +14 |

The third form passed in all five rounds, and nothing in the explanation is inferred any more.

**What stays missed, and what it costs.** The rules as they were first written are still not kept, and the second run said so again: 93.3 % of the speed, 1.6 to 1.8 times as long for a work of nothing but exits, 0.95 ms more for the echo. For somebody who works with such a guest they mean different things:

- *The speed* costs 7 % of every calculation in the guest: 64 s instead of 60. In exchange the desk keeps 99 % of its processor and not 4.
- *The exits* cost 5 to 6 µs each. A build of the Linux kernel with its 1.4 million exits would take 7 to 8 s longer, 3 to 4 %, and together with the lower speed about a tenth. This is calculated.
- *The echo* costs nothing, because the letter is not later. The 20 ms themselves are a matter of their own. The monitor collected what the guest wrote for so long, even a single letter after a long rest. (An earlier version of this line said that every typed letter pays that. It is so only while something calculates in the guest, as in this test. When a guest halts, the monitor sends what it has.) The monitor now sends the first letter after a rest at once and collects only what follows. In the simulator, with a calculating guest, a letter is back after 1.2 to 2.6 ms instead of 21.5, and `yes`, which writes without a pause, still makes at most 48 or 49 messages a second. The laptop has not run it yet.

The test's own summary had said PASS under these lines, because it only counted the rules as they are judged now. It names the missed ones now. A reader who looks at the last line alone should learn that there is more above.

## 11. What is missing

- **On the laptop itself:** the password on a real keyboard, the desk beside a guest that paints without a pause, and a crash of the kernel while a guest is on another processor.
- **The Linux that is installed on the laptop's drive.** It waits for its owner's decision.
- **More than one processor for a guest.** A build uses one of eight today, wherever that one is.
- **Sound, and pictures drawn by the graphics engine.** The guest paints with its processor.
- **A guest does not survive** a change of the kernel. It ends as after a power cut. A sleep in which all programs stay in memory keeps it in a simulator, unless it was given a password; on the laptop that has not been tried.
- **No protection against side channels.** A guest with hostile code could try to guess what the kernel holds. For our own Linux this was accepted.

## Where things are

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/kernel/guest.c`, `guestrun.S`: the part in ring 0
- `book/kern/devloop/user/guest/`: the monitor; `boot.c`, `acpi.c`, `cpu.c`, `apic.c`, `clock.c`, `virtio.c`, `disk.c`, `ext4.c`, `screen.c`, `input.c`, `secret.c`, `net.c`
- `book/kern/devloop/js/drivers/machine.js`: the interface in JavaScript that describes and starts a machine
- `ttmp/2026/12/25/F12-GUEST…`: the design guide with the rules, the diary, the scripts, the sources
- `notes/hw-runs/2026-12-25…`, `2026-12-26-cycle50-linux-guest-step-3.txt`, `2026-12-26-cycle50-gen132-ubuntu-from-a-test-disk.txt`, `2026-12-26-cycle50-gen150-guest-elsewhere.txt`, `2026-12-26-cycle50-gen152-guest-elsewhere.txt` and `2026-12-26-cycle50-guest-elsewhere-again.txt`: the records of the laptop
- section 22.9 of the book: the first guest, of twelve instructions, and what a Linux, a disk, a password, a window and another processor add to it

The build of Glimmung inside such a guest has a report of its own: [[PROJECT REPORT - F12-OS - A kernel that is built on the machine it runs on]].
