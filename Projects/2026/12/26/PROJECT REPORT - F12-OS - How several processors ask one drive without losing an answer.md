---
title: "F12-OS: How several processors ask one drive without losing an answer"
aliases:
  - F12-QUEUES report
  - NVMe queue per processor and host memory buffer on a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - nvme
  - smp
  - device-drivers
  - concurrency
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How several processors ask one drive without losing an answer

An SSD that speaks NVMe takes commands from a ring in memory. The rules of that ring assume one writer. A laptop with eight logical processors has up to eight writers, and if two of them take the same place in the ring, one command disappears without an error. This report explains where exactly that happens, the two ways to prevent it, how a program can count that nothing was lost, and why memory that is *lent* to a drive needs more care than memory that a drive only writes to.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. In Glimmung, the kernel meant here, drivers are programs in ring 3, the kernel runs on the first processor only, and the others run threads of programs.

> [!summary]
> - Two processors that read the same tail put two commands into one place. A lock prevents it; a ring for each processor makes the lock unnecessary.
> - After the drive's registers and memory have been given to a program once, its threads need no system call for a read. On this kernel, where a call from another processor costs about 6 µs, that decides whether several processors bring anything.
> - "Nothing lost" is four counters that all have to be 0, and one of them lies unless the buffer is spoiled before each read.
> - Lent memory belongs to the host again when the drive has answered, not when the host has asked.

**Status.** Built on 26 December 2026, reading only. The rings are tested on a desk computer with real threads against a simulated drive, and the whole program in a simulator with four processors. Nothing has run on the laptop, so how many rings its drive grants and what they bring is unknown. Lent memory waits for the owner's explicit yes.

## 1. One place, two commands

To send a command, a processor reads the tail, writes 64 bytes into that place, and writes the next number into the drive's doorbell register.

| Step | Processor A | Processor B |
|---|---|---|
| 1 | reads the tail: 5 | |
| 2 | | reads the tail: 5 |
| 3 | writes its command into place 5 | |
| 4 | | writes its command into place 5 |
| 5 | rings with 6 | rings with 6 |

The drive fetches one command. If the writes in steps 3 and 4 overlapped, it may be a mixture of both. The drive reports no error, because it has done exactly what it was told.

A lock around the three steps is correct. Its cost is that the cache lines of the lock and the tail move to whichever processor comes next, and that everybody waits for the one inside. NVMe allows up to 65,535 pairs of rings, so that each processor can have its own: one writer per ring, nothing shared, nothing to lock. How many a particular drive grants is its answer to Set Features 07h.

## 2. A driver that does not call its kernel

```mermaid
flowchart LR
  K[kernel, first processor] -->|once: registers, memory| P[program]
  P --> T1[thread on processor 1]
  P --> T2[thread on processor 2]
  T1 -->|command, doorbell| S[SSD]
  T2 -->|command, doorbell| S
  S -->|data, answer| M[(the program's memory)]
  M --> T1
  M --> T2
```

The doorbells are mapped into the program. Completions arrive in its own memory, and each has a phase bit that changes its meaning in every round of the ring, so a thread can see a new answer without asking anybody. Interrupts are not used, since they would arrive at the first processor and have to be passed on.

The price is that a thread that looks for answers keeps its processor busy. This is right for a measurement, and wrong for a driver that waits long.

A program that puts addresses into commands can also put wrong ones there. So it refuses to run unless the IOMMU gives the drive a domain that holds only this program's memory. And the function that writes into a data ring has the operation code for *read* as a constant. In a shared ring without a lock, a mixture of two commands is therefore still a read into the program's own buffers.

## 3. Counting that nothing is lost

| Counter | What it counts |
|---|---|
| lost | commands without an answer after 2 s |
| strange | answers for a number that waits for none |
| refused | answers with an error status |
| wrong | blocks whose sum differs from the one read before, with a single ring |

The last one can be fooled. A thread reads a block into a buffer, and later the same block into the same buffer. If the second read never arrives but is answered, the buffer still holds the right contents from the first time. The program therefore inverts the first and the last eight bytes of a buffer before each command. Eight of the blocks are also compared with what the ordinary driver reads, which shares no code with this one.

The same file of source code that runs in the kernel's program runs on a desk computer against a drive that is a thread. The runs there read between 6,000 and 492,000 blocks in 0.15 s, on a computer with much other work, with all counters at 0. With the lock removed, 31 of 1,059 reads were wrong or missing. A script plants twelve mistakes, such as ringing before the command is written, and the test notices all of them. ThreadSanitizer reports no data race.

In the simulator, two threads on two processors read with a ring each and with one for both: 10,000 to 19,000 blocks in each run, all counters at 0, and no write counted by the drive.

These numbers say that the rings are correct. They say nothing about speed on the laptop, because both drives are programs.

The first three starts in the simulator never read a block. The program refused with "a number is missing", although the caller had given all seven. The tool that turns a service's description into the caller's function had left out the first parameter, because it was called `at`, a name that the tool removes for a reason of its own. The caller's function took six arguments, and JavaScript drops a seventh without a word. The cause was visible at once when the refusal quoted the list that had arrived. An error message should say what was there, not only what was wrong.

## 4. Memory that is lent

Flash is not written twice in the same place, so a drive keeps a table that says where each block is now. This laptop's drive has no memory of its own for it and asks for 64 MiB of the host's. It is lent with one command, a list of pieces with address and length, and taken back with another.

Ordinary DMA memory has a simple life: the host prepares a buffer, the drive fills it, the answer ends it. Lent memory differs in three ways:

- The drive may use it at any time, also when no command is under way.
- The host must not write to it, from the answer to the first command until the answer to the last.
- If the driver ends without taking it back, only a reset of the drive ends the loan. The kernel has to reset first and give the pages to somebody else afterwards.

What if the drive does not answer the command? It may have accepted the memory. The driver then leaves the pages with it, and the kernel keeps them from everybody until the next reset.

The specification requires that no data is lost if the memory disappears suddenly. It does not promise that the drive notices a *wrong value* there. A kernel with a stray write could make the drive look for a block in the wrong place. This is why the switch is off after each start, although other systems lend the memory every time.

## 5. The rules for the laptop

They were written before any run:

| Rule | Question |
|---|---|
| Q1 | Does one thread read what the ordinary driver reads? |
| Q2 | Do 1, 2, 4 and 7 processors, each with a ring, lose nothing? How many blocks per second? |
| Q3 | The same with one ring and a lock: what does the lock cost? |
| Q4 | What does lent memory bring for reads all over the drive, against reads in its first 64 MiB? |

If two rings bring less than 1.2 times what one brings, a second ring is worth nothing on this drive, and the book will say so. One processor with 32 commands under way may already ask for all that the drive can give.

## 6. What holds elsewhere

- The race on the tail exists in every ring with one tail: network cards, sound, USB controllers.
- The four counters and the spoiled buffer fit any device that copies data into memory.
- That threads make no system calls matters here because the kernel runs on one processor. A kernel that runs on all of them pays much less for a call, and its driver can be simpler.

## Sources

- NVM Express Base Specification 2.4: chapter 2 (number of queues), 5.2.30.2.3 and 8.2.4 (host memory buffer).
- Linux, `drivers/nvme/host/pci.c`: `nvme_set_host_mem` and `nvme_setup_host_mem`.
- In the repository: ticket F12-QUEUES, `book/kern/devloop/user/queues/ring.h`, `main.c`, `host/queuestest.c`, sections 12.6 and 12.9 of the book.

## Related notes

- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - What a machine writes down about its own mistakes]]
