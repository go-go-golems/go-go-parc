---
title: "GLIMMUNG-OS - UEFI boot, USB, network and storage on AArch64"
aliases: ["No interrupt ever came, and it worked anyway", "Glimmung OS devices on AArch64", "USB and network on Arm", "The ITS that read the wrong page"]
tags: [project, operating-systems, glimmung, aarch64, interrupts, drivers, kvm, debugging]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T21:06-05:00
commit: f901c97
code: https://github.com/go-go-golems/glimmung-os/tree/f901c97
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# UEFI boot, USB, network and storage on AArch64

On the evening of 28 December our operating system answered over the network on an Arm processor for the first time. It was a simulated one. The driver for the USB controller found the network adapter, the web server answered, a counter written in JavaScript counted to 41. The driver said that it was woken 15 times in five seconds, so interrupts worked. That was even true. Driver, web server and counter were the ones that we had written for an Intel laptop. New was only what lies below them, in the kernel.

Then we ran the same files on a real Arm processor. They worked there, too. A browser would have shown the same pages. But one of our tests lets the USB driver end every 700 ms, in the middle of its work, and `init` starts it again. Meanwhile it asks questions without a pause for 25 seconds and counts the right answers:

| Where | Right answers in 25 seconds |
|---|---|
| Intel, five earlier runs | 2,380 to 3,465 |
| Arm, real processor | 3 |

Three. No wrong answer, no error message, nothing in the log. On this processor not a single interrupt of the USB controller had ever arrived. The system worked anyway, by accident, and slowly.

This report follows one network packet to the place where it was left lying. Then it follows an alarm that was switched off by mistake, and that let one start of forty sleep for ever. Both mistakes were ours, and the simulator showed neither.

> [!summary]
> - AArch64 now starts by the computer's firmware, reports a crash after the restart, and has USB, network and storage. Web server, store and services did not change by a line.
> - A device that has news for its driver interrupts the processor. On Arm a separate unit decides which interrupt that is, by a list that the kernel gives it. Ours looked for this list in the wrong page of memory, found nothing usable, and never complained.
> - A counter of all reasons to wake up said 50, and we concluded that interrupts arrive. The number of interrupts among them was 0.
> - The shared code relied on something that was written down nowhere: an alarm stays set, even if the interrupt of the one before it arrives late. On Intel it does. On Arm our own code switched it off.
> - We rejected the right explanation once, because both sides of our comparison were running the same old kernel.

## Who is there

Glimmung OS is a small operating system. Its kernel, the **nucleus**, decides who owns which memory and which program runs next. Drivers are ordinary programs outside of it. Four of them matter here:

| Program | What it does |
|---|---|
| `usb` | drives the USB controller, and through it a network adapter and a card reader |
| `http` | the web server. It exchanges packets with `usb` through shared memory |
| `store` | keeps settings on the memory card |
| `init` | starts the others, and starts them again if they end |

The nucleus is compiled for two kinds of processor, **x86-64** (Intel) and **AArch64** (Arm). [[PROJECT REPORT - GLIMMUNG-OS - The same kernel on another processor|The previous report]] tells how it came to the second one. It says "no Arm processor has run any of it". That has changed: a computer with Arm cores of the types Cortex-X925 and Cortex-A725 was available.

We did not start that computer with our system, because somebody uses it. Instead there are now two ways to run the Arm version, and the difference between them is the subject of this report:

| | Simulated | Real processor |
|---|---|---|
| Who executes our instructions | the program QEMU, one by one, in software | the processor itself, inside a virtual machine. Linux calls this **KVM** |
| Who imitates the USB controller | QEMU | QEMU |
| Who imitates the interrupt controller | QEMU | the Linux kernel |

The last line will turn out to be the important one.

## A start with firmware

The first Arm version was placed into memory by QEMU and simply began. A real computer does not do that. Its firmware (**UEFI**) loads a file from a disk and starts it, and it leaves tables behind that describe the machine. Without these tables a kernel does not know where anything is. So the first step was our own loader for Arm. It says what it found:

```text
loader: 1 processors, GIC at 8000000 and 80a0000, timer 27, PSCI by HVC
loader: PCI at 4010000000, SMMU at 9050000, ITS at 8080000
```

The numbers are addresses. GIC is Arm's interrupt controller. SMMU and ITS are explained in the next section, because the packet meets both.

The firmware is useful for a second thing. It keeps variables across a restart. The nucleus had always stored a record of its own crash in one of them, on Intel. On Arm this worked with the same code as soon as there was a firmware to ask. After a crash the machine restarts, and the loader reports it:

```text
loader: the run before this one crashed
loader: page fault at ffffffff80004ff8: writing to 10, where nothing is mapped
```

## How a packet wakes a driver

A packet arrives at the USB network adapter while the driver sleeps. What has to happen until the driver reads it?

The driver has prepared memory for packets beforehand. The controller writes the packet there **by itself**, without the processor. Then it writes a short note, called an event, into another piece of the driver's memory: "something has arrived". Now somebody has to wake the driver. For this the controller does a third write, of one number, to an address that it was told at the beginning. This third write is the interrupt.

A device that can write to memory by itself can also destroy memory. The nucleus does not trust drivers, so it must limit the device. Intel has one unit for this. It checks where a device writes, and which interrupts it causes. Arm has divided the work:

- The **SMMU** stands between devices and memory. It translates each address that a device uses with tables that the nucleus has written for this device. An address that is not in the tables is refused.
- The **ITS** receives the writes that are meant as interrupts. It sees which device wrote, and which number. In its own tables it looks up which interrupt that is, and which processor gets it. If it finds nothing, nothing happens.

```mermaid
flowchart TD
    C["USB controller"] -->|"1. the packet<br/>2. an event"| S["SMMU: may it write there?"]
    C -->|"3. the number 0"| S
    S -->|"1 and 2"| M["the driver's memory"]
    S -->|"3"| I["ITS: which interrupt is this?"]
    I --> P["processor: interrupt 8193"]
    P --> N["nucleus: wakes the driver"]
    N --> D["driver reads the event and the packet"]
    M --> D
```

The ITS belongs to Arm's interrupt controller, the GIC. Its other parts deliver interrupt 8193 to the processor. They are left out of the picture, because they worked.

In our repository each unit has a file, `nucleus/aarch64/smmu.c` and `its.c`, with 236 and 151 lines. They sit behind the header that Intel's unit already had. The rest of the nucleus asks for "memory for this device" and "an interrupt for this device" and does not know which processor it is on. The programs `http`, `store`, and all services stayed exactly as they were. In the driver for the USB controller, a few lines changed, about the way in which it reaches a register.

It was easy to check that the first unit works. The driver has a setting for tests, `usb=foreign`, with which it gives the controller an address that belongs to somebody else:

```text
nucleus: device 00:01.0 was refused the address 10002000
```

For the second unit we had a counter. The driver can say how often it was woken. In the simulator, while nobody asked the machine anything, it said 15 times in five seconds, and we wrote "interrupts work" into our notes.

## Where the packet lay

With the real processor and its three right answers in front of us, we measured a single question. In the simulator an answer took 4 ms. On the real processor it took 600 ms, nearly every time.

Our first thought was that interrupts were missing. The driver's counter seemed to exclude it: while we asked, it was woken 50 times in five seconds. And 600 ms, always in steps of 200, suggests that a packet is lost and sent again. So we recorded all packets between the adapter and the outside. The times are seconds of the clock:

| Time | What the recording shows |
|---|---|
| 49.0209 | the connection is confirmed |
| 49.0219 | the question arrives at the adapter |
| 49.2217 | our side repeats an earlier message, because it has not heard anything for 200 ms |
| 49.2218 | our side sends the answer |

Nothing was lost. The question arrived, and for 200 ms nobody looked at it. Then the *web server* woke up, because its own clock for repeated messages had run out. It wanted to send something and gave the driver a sign. The driver woke for that, looked into its memory, and found the question.

So the driver had been woken 50 times, but by whom? The counter counts every reason: signs of other programs, the driver's own clock, and interrupts. We made it count the third reason by itself:

```text
usb: woken 50 times in 5006 ms, 0 by the controller
```

In the quiet simulator, 10 of the 15 had been interrupts. Here there were none, and the total was higher, because we were asking and the web server gave signs all the time. A number that is meant to prove something has to come out differently when the thing is false. The total did not, and we had believed it.

## A ring in the wrong place

The third write of the controller had to be somewhere. We followed it from one end to the other, and excluded one place after the next:

1. The controller had been told the right address. A trace of all writes to its registers showed that.
2. The controller did write, 164 times in one run, and the SMMU let it through.
3. QEMU passed each write on to the Linux kernel, which imitates the ITS. The message was right in every part: address `8090040`, number 0, device 8.
4. The kernel answered each one with 0. Linux is open source, so we could read what this means: the guest has no interrupt for this number.

But we had told the ITS about this interrupt. This is how one tells it something: the nucleus reserves a piece of memory for **orders**, 32 bytes each, and writes the address of this memory into a register of the ITS. An order says, for example, "number 0 of device 8 is interrupt 8193". When the last place is used, it goes on at the first, so the piece is called a ring. Two more registers hold a position in the ring. In one of them the nucleus says up to where it has written. In the other one the ITS says up to where it has read.

Both positions were equal. We took that for "it has understood all orders". It only means that it has walked past them.

QEMU can stop a virtual machine and show its memory. We looked at the page that the ITS read its orders from. There were no orders in it. There was machine code of one of our programs.

Our orders were one page further. The nucleus had put the ring at `40d61000` and had written this address into the register. When the register is read back, it says `40d60000`:

| | Address of the ring | What the ITS keeps |
|---|---|---|
| Real processor (Linux's ITS) | `40d61000` | `40d60000` |
| Simulated (QEMU's ITS) | `40d61000` | `40d61000` |

The ITS wants the ring at a multiple of 64 KiB, that is, at an address that ends in four zeros. Ours began at a page of 4 KiB. Linux's ITS does not refuse such an address. It ignores the digit that must be zero, and reads what is there. Machine code makes no sense as an order, so each one is skipped. And then it reports, correctly, that it has read everything. QEMU's ITS does not have this rule, takes the address as it is, and works.

The repair is small: 16 pages instead of one, aligned to their size. We added a check that is worth more. The nucleus reads the address back, and if it differs, says so and gives no interrupts to anybody.

| | before | after |
|---|---|---|
| One answer, the middle of 100 | 601.9 ms | 4.1 ms |
| Right answers in 25 seconds, while the driver ends again and again | 3 | 3,038 |

The two different addresses had been in our own printout for a while, a few lines apart. We had compared the two processors and written that everything looked right on both.

## One start of forty

After this repair we ran all device tests on the real processor again. All passed but one, the test for storage. It starts a machine, changes a setting, cuts the power, and starts again. The second machine came up, and its USB driver never said a word. When we started such machines 30 times by hand, nothing was wrong with any of them.

A failure that comes so rarely cannot be examined by trying once more. So we let machines start for a minute, eight at a time, from copies of the same card: 160 starts, 4 of them silent. When a debugger looked into a silent one, all three processors were asleep. The driver had asked to be woken at a certain time. That time was four seconds ago.

Waking somebody at a time is the task of the **alarm**: each processor has a timer that causes an interrupt when its time has come. The nucleus sets it for the next thing that has to happen. Setting it costs time, so the nucleus remembers what it is set for. If the alarm is already set for the right moment, it leaves it alone.

The timers of the two processors behave differently when their time has come. Intel's timer asks for an interrupt **once**. After that it is quiet until it is set again. Arm's timer asks **as long as** its time is over. If nobody makes it quiet, the same interrupt comes again and again. So the Arm version of the nucleus switches the timer off whenever its interrupt arrives.

We let the nucleus write down every alarm, every interrupt of the timer, and each look at the clock. Here is processor 0 of a silent machine. T is the time at which the driver wants to be woken:

| Time before T, in nanoseconds | What happened |
|---|---|
| 3,437,040 | for this time the alarm *before* was set |
| 2,882,479 | the nucleus sets the alarm for T |
| 2,882,111 | an interrupt of the timer arrives, and the nucleus switches the timer off |
| 2,880,719 | the nucleus looks what is next: T. The alarm is set for T already. Nothing to do |
| 0 | nothing |

The third line is the odd one. The timer interrupts 368 nanoseconds after it was set for a time that is nearly 3 *milliseconds* away. This interrupt does not belong to the new alarm. It belongs to the one before, whose time had passed half a millisecond earlier. Inside the nucleus a processor hears no interrupts. So this one had to wait, and in the meantime the nucleus set the next alarm.

The late interrupt switched off the new alarm. The part of the nucleus that decides about alarms is shared by both processors, and a comment in it says "An alarm that comes too early does no harm". On Intel that is true: the nucleus looks at the clock, finds that it is too early, and the new alarm is still set. On Arm it is no longer set, and the nucleus does not know.

If this happens on one processor, another one still wakes up in time. If it happens on all three, nobody does. That would explain why it was rare.

The timer has a bit that says whether its time is really over. Now only such a timer is switched off:

```c
if (timer & OVER) WRITE(cntv_ctl_el0, 0);
```

## How we rejected the right explanation

We had this explanation early, from reading the code. We tested it with two versions of the nucleus. Version A had the mistake and reported each late interrupt. Version B was repaired. Both ran for 75 seconds. The result: one silent machine in A, one in B, and not a single report of a late interrupt. The explanation was dead, and we said so, and went on to look for another one.

It took until the first line of a log caught our eye: `nucleus: build 3fc0900532693c11`. That was the build from before the experiment. The machines started from the image of a memory card, and we had made that image before we changed anything. We had compiled both versions and copied both, and neither had ever run.

With new cards the same comparison gave late interrupts in 59 of the 79 machines of version A that came up, one silent machine, and none in 161 starts of version B. One thing remains that we cannot explain: this one silent machine had reported no late interrupt. The detailed recordings that we made afterwards show them on all three processors.

At the end there was a better test than counting. It is part of the nucleus now, and starts with the setting `trial=late`. It sets an alarm, lets its time pass while the processor hears no interrupts, sets the next one, and waits for it:

| | Old code | Repaired |
|---|---|---|
| Real processor, three runs each | "the second alarm never came", 3 times | "the second alarm came, after 1 late interrupts", 3 times |
| Simulated | not tried | "the second alarm came, after 0 late interrupts" |

A mistake of 1 in 40 had become one of 1 in 1. The last line says why the simulator had never shown it: there is no late interrupt.

## What is still open

- **Slow restarts.** On the computer with the Arm processor, a part of the restarts after a crash takes 20 seconds and more. The processor is reset by then, and QEMU has not reported the end of the reset. Of 24 restarts that were ordered from outside, none was slow. We excluded the stored record, the disk, and the way we observe. With an older QEMU on another computer the tests pass. We do not know the reason.

  *Added later on 28 December 2026:* the reason is a sleeping QEMU. The order to restart arrives, and the main thread of QEMU 10.2.1 sometimes sleeps until something else wakes it. Any question to QEMU did that, even the one for its version, and the restart followed within 10 ms. So each of our looks at a slow machine had ended what we wanted to see. A timer that wakes QEMU every 100 ms is in `tools/aarch64/qemu.sh` now: 12 of 50 restarts were slow without it, and none of 50 with it. Why QEMU misses the order is still not known.
- **Caches.** On this processor KVM can keep all memory of a virtual machine in the cache. So a missing instruction for the cache still shows nowhere. Only a start without Linux below us will tell.
- **The monitor**, our second kernel for development, still only observes on Arm. On Intel it can stop and replace the nucleus.

## Would we do it like this again?

**We would keep** the order of the work: first the simulator, then the real processor on the same evening. The simulator found the coarse mistakes in seconds. We would keep the USB driver, too. A driver for QEMU's own network card would have been shorter, and it would have been of no use on a real computer.

**We would change** two habits. Every address that is written into a device is read back once. And each comparison of two versions begins with the build numbers from both logs.

Three things should still be true in five years:

1. **Ask of each measurement what it would show if you were wrong.** "Woken 50 times" fits a driver with interrupts and one without. "0 by the controller" fits only one of them.
2. **Two imitations of a device differ in what they forgive.** A driver that works with one has been tested against that one. This holds for two chips of different makers as well.
3. **A sentence like "this does no harm" is an agreement.** It belongs where the next implementation will read it. Ours was in a comment in the shared part, and the new code for Arm was written without it.

## Try it

You need Linux. The source is public: `github.com/go-go-golems/glimmung-os`.

```sh
sudo apt install qemu-system-arm qemu-efi-aarch64 mtools unzip clang lld llvm python3
python3 tools/aarch64/build.py
UEFI=1 KEEP=1 WAIT=600 RUN=arm tools/aarch64/qemu.sh network=on usb=count &
RUN=arm tools/glim services
RUN=arm tools/glim js 'const c = await use("counter"); await c.increment(1)'
```

The last command prints 41. In `out/run/arm/serial.txt` the driver says every five seconds how often it was woken and how often by the controller. While nobody asked anything, we saw 15 and 10.

Now put our mistake back. In `nucleus/aarch64/its.c`, in the function `start`, change `frames_take(&the_frames, ALIGNED)` for the ring `q` into `frame_take(&the_frames)`. Write down what you expect, build, and start it again. With the simulated processor we saw no difference: 16 and 10. On a computer with an Arm processor, `qemu.sh` uses KVM by itself, and there it said:

```text
nucleus: the ITS reads its orders elsewhere
init: FAILED: it does not work, so there is no network
```

That is the line that we would have liked to read at the beginning. If you have no such computer, the experiment still shows you something: a change that breaks the system on real hardware, and a simulator that has no objection. What neither of the two tells you is whether a third ITS, in a real chip without Linux in between, has yet another rule.

## Read on

- [[PROJECT REPORT - GLIMMUNG-OS - The same kernel on another processor|Porting the nucleus to AArch64]] explains what a kernel needs from its processor.
- [[PROJECT REPORT - GLIMMUNG-OS - An interrupt is a write to memory|Message-signalled interrupts and interrupt remapping]] is about the same third write, on Intel.
- `arch/README.md` in the repository lists what differs between the two processors.
- The designs and diaries: `ttmp/2026/12/28/GLIM-ARM-UEFI--start-on-aarch64-by-uefi-and-report-a-crash-after-the-restart/` and `ttmp/2026/12/28/GLIM-ARM-DEVICES--usb-network-and-storage-on-aarch64-with-the-same-drivers/`.
