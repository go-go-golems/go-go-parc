---
title: "GLIMMUNG-OS - The monitor: a second kernel with USB networking"
aliases: ["A second kernel that answers over the network", "Glimmung OS monitor, construction", "The debug kernel"]
tags: [project, operating-systems, glimmung, usb, networking, x86-64]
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

# The monitor: a second kernel with USB networking

A kernel that crashes can still say so: the processor calls a handler, and the handler writes a report. [[PROJECT REPORT - GLIMMUNG-OS - How a stopped kernel names its own line after the restart|An earlier report]] follows one through a restart. A kernel that *hangs* is a harder case. Here is one, a loop that never ends, in a kernel that has switched off all interrupts. No handler is called, because no instruction fails. No key press and no network message gets through, because the only program that could react to them is the one that hangs.

From another computer we want to ask where it stands. This is the answer of our system to that question:

```text
$ tools/glim freeze
nucleus: build e959cb110d9bc5e6, start 1 of boot 1: held
processor 1 of the nucleus: held
  stands at ffffffff80003410 (trial_hang + 16)  nucleus/trials.c:76
  called from ffffffff800031d4 (trial_start + 276)  nucleus/trials.c:110
  called from ffffffff8000307d (kernel_main + 333)  nucleus/main.c:38
  called from ffffffff80000008 (start + 8)  arch/x86_64/entry.S:8
processor 2 of the nucleus: not started
```

The connection that carried this question and its answer lasted 4.1 milliseconds. "Held" means that processor 1 has been stopped in the middle of its loop and waits until it may go on.

So who has answered? This report explains the program that did, from its first instruction to this message.

Everything that is measured or quoted here comes from a simulated computer, QEMU 8.2.2 with KVM. Nothing has run on the laptop for which it is made. One part, the answer to `ping`, has never run at all.

> [!summary]
> - The debugger is a kernel of its own, on its own processor, in its own memory. The kernel that it watches is the same file with and without it, and does not know that it exists.
> - It has a USB driver, a network and a web server in about 1,600 lines. This is possible because it serves one kind of device, only answers, and has one recovery for everything that goes wrong at the USB.
> - Two of our five wrong turns, and one mistake in our own command, were time limits. Each was reasonable alone, and wrong together with a waiting time somewhere else.

## Why it cannot live in the same kernel

Our kernel is called the **nucleus**. The obvious place for a debugger is inside of it: a function that listens to the network and answers questions. As long as the nucleus works, this is simple and good. It stops working in exactly the case above.

So for everything that both could use, we asked one question: can a mistake in the nucleus take it away from the debugger?

| | Shared? | Because |
|---|---|---|
| Processor | no | an endless loop with interrupts off never gives it back |
| Memory | no | a wrong pointer could hit the debugger |
| Page tables | no | the nucleus changes its own |
| Network adapter and its driver | no | the nucleus's driver may be what is broken |
| Serial port, calls to the firmware | no | two kernels at once would disturb each other |
| Source code | yes | a copy of the code in each kernel is no connection while they run |

What is left over is a second, small kernel. We call it the **monitor**. It gets the first processor and 256 MiB of memory. The nucleus gets the other processors and the rest.

Some things stay shared. A device can write to any memory if somebody gives it the wrong address. And if one processor fails three times in a row while it reports a mistake, the whole machine restarts. The monitor does not survive that.

## The nucleus does not know

It would be easy to build a special nucleus for development, one that leaves room for the monitor. Then we would test one kernel and ship another. Here it is the same file. Both kinds of start print the same build number, `e959cb110d9bc5e6`.

What makes this possible is the **boot record**: a structure in memory that every kernel of ours receives when it starts. It says which memory is free, which processors may be used, and what else there is. In a normal start the loader writes it. With a monitor, the loader starts the monitor, and the monitor writes the record for the nucleus:

| Field | From the loader | From the monitor |
|---|---|---|
| processors | all | all but the first |
| kept back | nothing | all of the monitor's memory |
| serial port | `3f8` | 0: there is none |
| firmware's functions | their address | 0: do not call them |

The nucleus follows these fields and never learns the reason. If it crashes and must not call the firmware, it leaves its report in memory and stops. We searched for the word "monitor". It is not in the nucleus's own source at all. In the code that both kernels share it appears twice, both times in a comment.

The memory that is kept back is not only marked. It is missing from the nucleus's page tables. A wrong pointer into the monitor is a reported mistake at the line where it happens. We tried the opposite. With the monitor's memory mapped, a nucleus that writes into it reached its last line, `nucleus: end of run`, as if nothing had happened.

## Waking a second processor

The loader has used one processor so far. The others wait in a loop of the firmware. The first processor can send them messages, through a small device that every processor has, the **local APIC**. Two kinds are needed. INIT means: stop and forget everything. *Start* means: begin at this page.

The start message has 8 bits for the number of the page. So the page has to be one of the first 256, below 1 MiB. And the processor that wakes up there executes 16-bit instructions and knows no page tables. A piece of code has to lead it from 16 to 32 to 64 bits, and it must lie in such a page. The loader has found one that is free, at `9c000`. The monitor copies the code to its beginning, and behind it the values that this processor will need. This is the page afterwards, read out of the running machine:

```text
9c000  fa fc 8c c8 8e d8 ...   the code, beginning in 16 bits
9c118  0009d000                page tables for the change, below 4 GiB
9c11c  00000001                "I have read everything"
9c120  0000000018fa0000        the nucleus's page tables
9c128  ffffffffc0000000        its stack
9c130  ffffffff80000000        its first instruction
9c138  0000000018f9a000        its boot record
```

The word at `9c11c` was 0 before the start. The code sets it to 1 after it has read its last value. The monitor waits for that, because the next processor will use the same page.

The Intel manual asks for 10 ms between INIT and the start message. Linux leaves this pause out for every Intel processor from the Pentium Pro of 1995 on (Linux 7.3, `arch/x86/kernel/smpboot.c`, `smp_set_init_udelay`). We try without it first, and with it if no answer comes within 100 ms.

### One address, two places

Look at the first instruction in the table: `ffffffff80000000`. The monitor begins at the same address. Both kernels are linked for it, and both run at the same time.

A program uses *virtual* addresses. The processor translates each with the page tables to which its register CR3 points, and each processor has a CR3 of its own. We asked the simulator to translate the address on both processors:

```text
processor 0 (monitor)   ffffffff80000000  ->   8f66000
processor 1 (nucleus)   ffffffff80000000  ->  18f66000
```

Both kernels also map the physical memory a second time, at `ffff800000000000`, to reach any page. In the nucleus's version, the place of the monitor is missing:

```text
processor 0   ffff800018f92000  ->  18f92000      the monitor sees the nucleus
processor 1   ffff800008f66000  ->  Unmapped      the nucleus does not see the monitor
```

This is also how the monitor gets the nucleus's log. It has built the nucleus's first page tables, so it knows where they begin. The nucleus changes entries in them later, and the monitor reads them as they are at the moment of the question. It walks through them itself, step by step, and checks each step. It never loads them into its own CR3, since the nucleus may have damaged them.

## An adapter at the USB

The laptop has no socket for a network cable. An adapter sits at the USB. So before the monitor can answer anything, it needs a USB driver.

The USB **controller** is a device that reads and writes memory by itself. We do not send it bytes. We write orders into memory, such as "fetch 8 bytes and put them there", and look later whether they have been done.

The orders lie in a **ring**: a page with 256 places of 16 bytes, where the first follows the last. We write at one end and the controller reads at the other. There is one ring for each direction of data, and one in which the controller writes its reports, the **events**. How does it know which orders are new? Here are three of ours, from the running machine. Together they ask the adapter "describe yourself, in 8 bytes":

```text
address   word 0   word 1   word 2   word 3
b0f1000   01000680 00080000 00000008 00030841   the question
b0f1010   0b0f0000 00000000 00000008 00010c21   put 8 bytes at b0f0000
b0f1020   00000000 00000000 00000000 00001021   the end
```

Only the second and the third order ask for a report. One bit in their last word says so. These are the two events that came back:

```text
b0eb030   0b0f1010 00000000 01000000 01018001
b0eb040   0b0f1020 00000000 01000000 01018001
```

The first word of an event is the address of the order that it reports, and the `01` at the beginning of its third word means success.

Look at the last bit of word 3 in all five lines. It is 1. This is the **mark**. Memory is zero at the beginning, so an order with a 1 is new, and the controller reads on until it finds a 0. When we have filled the ring once, we begin again at the front and write our orders with a 0. From then on, 0 means new for the controller as well. The places that we have not reached in this round still hold their old orders with a 1. So the controller again stops exactly where we have stopped. In the third round the mark is 1 again, and so on.

The mark is in the last word, and we write that word last. The controller may look at any moment. If it sees the mark, the other three words have to be there.

### Why the driver is new and small

The plan was to port the driver of the earlier project, devloop. At revision `51b1b4a` it has 1,922 lines, and 252 more for the network adapter. It works on the laptop, and it also has interrupts and the steady streams of data that sound needs. The monitor needs a single kind of device. We took the order of the steps at the hardware from devloop, with its waiting times that are in no specification, and wrote new files: 836 lines.

Much of this is saved in one place: the treatment of failures. A transfer can end with an error, the adapter can stop answering, or somebody pulls the plug. A complete driver handles each of these by itself. Ours has one answer: reset the controller and begin from the first step, in the same memory, at most once a second. It takes 111 ms until the adapter is there again, or 461 ms behind a hub. Nothing plugged in yet is the same case. A system with a keyboard at this controller could not do that, because the reset takes everything away. The monitor has only the adapter.

## One question, frame by frame

Now `tools/glim freeze`. It is a small Python program. It first asks for the open page `GET /` to see whether anybody is there, and then sends the real request on a new connection. QEMU's network stands between it and our machine and passes the request on. We recorded every frame at our adapter:

| Time | | Marks | Number | Expects | Bytes |
|---|---|---|---|---|---|
| 0.00 ms | in | SYN | 0 | | 0 |
| 0.01 ms | out | SYN, ACK | 0 | 1 | 0 |
| 1.03 ms | in | ACK | 1 | 1 | 0 |
| 2.05 ms | in | ACK, PSH | 1 | 1 | 142: `POST /freeze HTTP/1.1` … |
| 2.08 ms | out | ACK, PSH, FIN | 1 | 143 | 675: `HTTP/1.1 200 OK` … |
| 3.09 ms | in | ACK | 143 | 677 | 0 |
| 4.12 ms | in | ACK, FIN | 143 | 677 | 0 |
| 4.13 ms | out | ACK | 677 | 144 | 0 |

(The times count from the first frame. The numbers count from the first number of each side, which was 576,001 for one and 2,541,000,601 for the other.)

### The layers of one frame

This is the first frame, up to the end of its contents:

```text
40 54 00 12 34 56  52 55 0a 00 02 02  08 00            Ethernet: to, from, kind
45 00 00 2c 00 13 00 00 40 06 62 a9 0a000202 0a00020f  IP: 44 bytes, kind 6, sum 62a9,
                                                       from 10.0.2.2 to 10.0.2.15
e408 0050 0008ca01 00000000 6002 ffff d1b3 0000        TCP: port 58376 to port 80,
02 04 05 b4                                            number 576001, SYN
```

Each layer has a head of its own and solves one problem. Ethernet names an adapter on the cable. IP names a computer. TCP names a program by its port, and gives every byte a number.

The monitor believes none of this. IP has a sum over its head: if all pairs of bytes are added, and what does not fit into 16 bits is added again at the bottom, the result has to be `ffff`. You can check it: 4500 + 002c + 0013 + 0000 + 4006 + 62a9 + 0a00 + 0202 + 0a00 + 020f = `ffff`. Then it compares the lengths that the heads claim with what has arrived.

### Why only answering is so much less

A normal computer has to find others. It asks for their adapters with a message called ARP, remembers the answers in a table, knows a router, and asks a server for its own address. The monitor never speaks first. The frame with the question says which adapter it came from, and the answer goes back there. So it needs no table, no router and no name service. Its own address is a line in a file. The only question from others that it must answer is ARP's "who has 10.0.2.15?".

It also closes every connection after one answer. The last message of an answer carries the mark FIN, "I have said everything". In the table above the answer fits into one message, so FIN is already there. So the end of an answer is always clear, and nothing has to be remembered for the next one. All of Ethernet, IP, TCP and HTTP has 738 lines.

### Where the time goes

Between the arrival of the request and our answer lie 35 microseconds. In this time the monitor has checked the frame, read the head, compared the key, stopped the nucleus's processor, followed its stack through four functions, looked up their names and written 526 bytes of JSON.

The rest of the 4.1 ms are four steps of about 1 ms each, and they belong to QEMU's network. More about these steps below.

All this work is done by one loop. The monitor has no interrupts and no threads:

```c
for (;;) {
    watch_nucleus();
    keep_network();
    if (usb) usb_look();
    net_look();
    tcp_look();
    routes_look();
    relax();
}
```

An interrupt needs a table of handlers that is always in order, and a program that is prepared to be stopped anywhere. The monitor should depend on as little as possible. It pays with one processor that is always busy.

## Who may ask

Whoever can send a new nucleus owns the machine. So the build script makes up a key of 32 digits, and the machine gets it in its settings file. Every request has to carry it, except for `GET /` and the files of the page behind it, which say nothing about the machine. Without a key in the file, the monitor stays off the network.

The key travels in a header of our own, `Glimmung-Key`. A cookie would be the usual way, and it would be wrong here. A page from the internet that is open in the developer's browser can send requests to addresses on the desk, and the browser adds cookies by itself. A header of our own is never added by itself. If a program in such a page tries to add one, the browser first asks the server whether it agrees, and the monitor does not.

The key is not encrypted. Whoever can listen on the cable has it. For a cable between two computers on a desk we accept that, and for nothing else.

## When messages get lost

On a good network the code for repeating never runs, so nobody knows whether it works. We gave the monitor a setting, `lose=7`, that throws away every seventh TCP message, coming or going. (Only the very first message of a connection from outside is spared.) Then we fetched the nucleus's file, 28,680 bytes in 20 messages. This is the beginning:

```mermaid
sequenceDiagram
    participant W as Workstation
    participant M as Monitor
    W--xM: 2.1 ms: GET /nucleus, lost
    Note over W: waits for 1.35 s
    W->>M: 1351.5 ms: GET /nucleus
    M->>W: 1351.6 ms: bytes from 1, 1461, 2921, 4381, 5841
    M--xW: bytes from 7301, lost
    M->>W: bytes from 8761 and so on
    W->>M: 1352.7 ms: I expect 7301
    W->>M: I expect 7301, twelve times more
    Note over M: at the third repetition: something is missing
    M->>W: 1352.8 ms: everything from 7301 on, again
```

Two losses, two very different costs. The second one cost one millisecond. The receiver confirms every message that arrives, with the number of the byte that it expects next. After a gap this number cannot grow. Twelve more messages arrived behind the gap, so the same number came twelve times more. At the third repetition the monitor goes back and sends again from there. The first loss took 1.35 seconds, because nothing followed the request that could have shown the gap. Only a timer could help, and it was the timer of the other side. Later losses in this connection were repaired like the second one.

To send again, the monitor sets the position of the next byte back to the last one that was confirmed. There is no other code for repeating. This wastes something: it sends everything after the gap once more, also what has arrived. In the other direction we throw away what comes after a gap and let the other side repeat it. With every third message lost (`lose=3`), fetching the nucleus still took 1.5 s, but sending one had not ended after 12 s. We do not know whether it would have ended at all. For a cable on a desk we prefer the shorter code.

We fetched the file three times with `lose=7`, and it was identical each time. A test does the same with 130 KB in both directions and every tenth message lost, and another with 12 MB and every 200th.

## Five wrong turns

### 502 milliseconds, always

The first version that answered needed 502 ms for each request. It was right, and a hundred times slower than it should have been.

Work does not take the same time twice. A number that is always the same comes from a timer. Our own shortest waiting time is 200 ms, so it was not ours. QEMU is a program with a main loop, which sleeps until something happens or one of its own timers ends. Our guess was that a new connection did not wake it, and that the longest sleep ended after half a second.

To test the guess, we gave QEMU another timer that rings every millisecond, and changed nothing else. For this report we repeated the comparison: six requests without it took between 501 and 507 ms, ten with it between 3.5 and 5.0 ms. These are also the steps of 1 ms in the table above. The monitor had never been slow.

### A clock that was measured too long

The test that pulls out the adapter's plug passed many times and then failed. We started three machines side by side. Two needed 1.42 s and 1.06 s to come back. One needed 3.40 s, with the same program.

The monitor has no clock that knows milliseconds. It counts the processor's ticks, and the loader has measured how many there are in a millisecond. It let the firmware wait for 20 ms, once, and counted. In the slow machine, another program had the processor during these 20 ms. The wait ended late, the loader counted too many ticks, and every waiting time of that machine was 2.4 times too long.

We believed that a longer measurement would be a better one. But this error has a direction: a measurement can be too long and never too short. So an average is wrong as well. The loader now measures ten times 2 ms and takes the smallest value. Four machines at once then needed between 1.02 and 1.43 s, where the difference is the hub.

### Ten seconds are not silence

The test with losses failed sometimes. The recording of a failed run showed a request at 24.199 s, and at 34.204 s our message that the connection is over. After 10 seconds without news the monitor had taken the other computer for gone.

It was not gone. QEMU was still repeating what had been lost, and it doubles its pause with every loss. The first pause is above: 1.35 seconds. If the same message is lost again and again, the pauses grow to 2.7, 5.4 and 10.8 seconds, and the last of these is longer than our 10. Now the monitor waits for 30.

### The upload that was forgotten too early

That repair broke something else, and no test noticed. A new nucleus arrives in pieces, and it needs a place in memory. Only one can arrive at a time. If the sender disappears, the place has to become free again. This happened 20 seconds after the upload had begun. A comment beside the number said why this was safe: the connection "is closed by then".

With a limit of 10 seconds for a silent connection, that was the idea. With 30 it was not true any more. The place could be given to a second upload while the first was still alive, and both would have written into the same memory. We found it when we wrote down the answer to a question in the course: "What keeps the next upload from being refused forever?" The answer contained both numbers, and their order was wrong.

Now 40 seconds count, from the last byte that has arrived. A new test sends a second upload while the first is under way. The second is refused with status 413, and the first arrives complete.

### The plug that nobody missed

On paper, the controller reports an error for each transfer that is under way when the plug is pulled. QEMU does not. The monitor waited for frames from an adapter that was not there any more, and looked healthy.

Now it asks the adapter for its status once a second, unless a frame has arrived in the meantime. What the adapter says does not matter. If it says nothing for a second, it is gone. In our runs that was noticed after 1.0 to 1.8 seconds.

## Where it differs from the plan

- **The loader writes one boot record, not two.** The plan was that the loader prepares both kernels. Now it gives the nucleus's file to the monitor. So the first start and every later one go the same way, and this way is used often.
- **New drivers instead of ports**, for the reasons above.
- **A fixed address, and a key.** The plan had said nothing about who may ask.
- **Processors get their messages only through the newer mode of the APIC**, which is called x2APIC. One write to a register replaces a page that would have to be mapped. The laptop's firmware leaves the older mode on, so this is a risk that only the laptop can settle.

What the monitor does with the nucleus once it can answer is the subject of [[PROJECT REPORT - GLIMMUNG-OS - Holding, reading and replacing a running kernel|the next report]]: how it holds a processor that has interrupts switched off, reads its memory, and puts a new nucleus in its place without a restart. How the nucleus itself starts and gets its memory is in [[PROJECT REPORT - GLIMMUNG-OS - From the first instruction to memory that can be trusted|the report on the first four labs]].

## What this does not show

Nothing has run on the laptop. We know from the earlier project which controller and which adapters it has, and that the order of the steps works there. Open are hubs for USB 3, a controller that the firmware has put to sleep, and a unit called IOMMU that may still restrict what devices can reach. The network between the machines was QEMU's, not a cable. The times say nothing about real ones.

The monitor can answer `ping`. This code has never been executed, because QEMU's network does not pass such messages on.

The list of devices that the nucleus must leave alone contains the USB controller. The nucleus has no code for devices yet, so nobody has read that list so far.

## If we began again

I would build the second kernel again before anything else that is difficult. It was running beside the nucleus on the first attempt, because everything that it needs from the nucleus is in a structure that already existed.

I would also keep the single recovery and the setting that loses messages. The setting is a few lines, and it found the limit of 10 seconds, which no good network would have shown.

What I would do differently are the waiting times. Three mistakes have the same form. Ten seconds were too short *for a sender that doubles its pauses*. Twenty were too short *for a connection that lives for thirty*. And `tools/glim` sent its first question while the machine was still starting, and then waited, although QEMU repeats a lost first message only after 6 seconds. Now it asks once a second until somebody answers. Each limit was chosen in one file, with a good reason, and the other half of the reason was in another file or another program.

I think this will still be true in five years, in systems without any kernel in them. **A time limit is a statement about somebody else's behaviour.** When you write one down, write beside it which other limit it has to be longer or shorter than. If both are in your own program, let the compiler compare them. Ours are still two numbers in two files, `PATIENCE` in `tcp.c` and `SILENCE` in `routes.c`, connected by a comment. To test this in a system of your own, take two such limits, and let something happen in the time between them.

## Try it

It needs Linux with KVM, QEMU, clang and lld.

```text
$ tools/build.sh
$ KEEP=1 WAIT=600 PROCESSORS=3 tools/qemu.sh monitor=on trial=hang &
$ tools/glim freeze
```

You should see the answer from the beginning of this report. The numbers behind `trial_hang` can differ, because the loop is held at another instruction.

Then start the machine with `lose=3` as one more word, and fetch the nucleus with `tools/glim file out/back.elf`. How long does it take, and is it the same file as `out/card/nucleus.elf`? Start it again with `PROCESSORS=1`. What should the monitor say, if it has the only processor?

## Where to read on

- `handbook/05-two-kernels.md`, `07-the-first-frame.md` and `08-ask-from-another-computer.md`: the three labs behind this report, with links to the exact sections of the specifications
- `monitor/main.c`: the monitor from its first line to the loop
- `arch/x86_64/launch.S` and `launch.c`: the start of a processor
- `monitor/usb/xhci.h`, then `device.c` and `ethernet.c`
- `monitor/net/tcp.c`: connections, losses and the waiting times
- `ttmp/2026/12/28/GLIM-MONITOR--watch-and-restart-the-nucleus-from-another-computer/`: the plan and the diary
