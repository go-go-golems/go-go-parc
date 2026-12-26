---
title: "F12-OS: What waits for what in the first two seconds"
aliases:
  - F12-BOOT-TIME report
  - Measuring and shortening the start of a small kernel
  - Boot time marks with the TSC
tags:
  - project
  - operating-systems
  - boot
  - performance
  - measurement
  - tsc
  - x86
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What waits for what in the first two seconds

Glimmung is a small kernel for one laptop, the Framework Laptop 12, with a core in C and some sixty services in JavaScript. On the evening of 25 December 2026 it started from the laptop's own microSD card for the first time. Its owner asked whether the kernel could write down times during the start, so that one could find what takes too long.

The log had all lines of the start in their order, and no times. This report explains how a kernel gets times for a period in which it has no clock yet, how a list of durations becomes an answer to "what waits for what", and what eleven measured starts showed. In two rounds of changes the first service began about 370 ms sooner, and then the web server was ready about 300 ms sooner. In the same second round the first picture came 21 to 43 ms *later*. Several explanations that seemed obvious were wrong, and they are part of this report.

> [!summary]
> - The processor's time-stamp counter runs from the reset, before any software. Reading it at the first instruction of the kernel tells how long the machine has been running, although the kernel has set up no clock.
> - A log line says when something has ended. To see what waited, a start needs parts with a beginning, an end, a parent and a list of what they waited for.
> - 400 of the kernel's 1,014 ms went into measuring two clocks whose exact rates the processor states itself. With the stated rates, checked in 10 ms, the kernel's own part takes 634 ms.
> - One USB request stopped the whole kernel for 316 ms, at the moment when all services wanted to begin. The device needs that time; the kernel did not have to wait with it.
> - Reading Wi-Fi's firmware earlier made Wi-Fi ready 0.6 to 0.7 s sooner and delayed the browser by about 0.2 s, because both come out of the same database.
> - The clock of another computer could not show the gain. What it measured varied between 3.7 and 6.0 s for reasons that had nothing to do with the change.

**Status.** Measured on the laptop: two rounds, eleven starts, all of them handovers from one running kernel to the next. Written, and not yet run on the laptop: a quicker way to empty the screen, one shared pause for both USB controllers, two device resets at the same time, a new loader, and translated service texts. All numbers for those are marked as predictions. A cold start has not been measured with the new marks in the loader. The repository is private; short excerpts are shown here.

*Section 8 was added on 26 December: the texts in the kernel are packed now, and what that costs at a start took three explanations.*

**How to read the numbers.** Each start on the laptop has a *generation*, a number that the kernel counts up with every handover. The first round is generations 8 to 13, the second is 18 to 22. All times are in milliseconds after the order to hand over, unless the text says something else.

## 1. A time before there is a clock

### 1.1 The counter that nobody starts

A kernel has several clocks at its disposal: the timer of the interrupt controller, a timer on the mainboard, the calendar clock with its battery. Each has to be found, set up, or compared with another one. Until that is done the kernel has no time, and everything that ran before the kernel is lost in any case: the firmware, the boot menu, the loader.

The *time-stamp counter*, TSC, needs none of this. It is a 64-bit number in each processor. The reset sets it to zero, it counts at a constant rate, and one instruction, `RDTSC`, reads it. On this laptop it makes 2,496,000,000 steps in a second. The first line of the kernel can store its value and go on. What the value means in milliseconds can be worked out later, when the rate is known. So the kernel's table of times holds plain counter values and converts them only when somebody reads the table.

### 1.2 Which moment is zero

The counter's zero is a useful zero for a start only if the start began with a reset. There are four kinds of start:

| Kind | What runs before the kernel | Zero |
|---|---|---|
| cold, after switching on | firmware, loader | the reset |
| warm, a restart | firmware, loader | the reset |
| from S3, a sleep in which only the memory keeps its power | a short part of the firmware | the reset: the processor gets its power back |
| handover, one kernel starts the next | the kernel before | the order to hand over |

In a handover nothing resets the processor. The counter goes on, and its value is the time since some reset, perhaps hours ago. The old kernel therefore notes the counter when the order comes, again when its services have ended, and a last time directly before it jumps. The three values travel in the structure that every kernel gets from its predecessor.

That structure is passed on from kernel to kernel, which creates a trap. If a kernel is started by an older one that writes no times, it finds the times of an *earlier* handover in there. So the number of the generation for which they were written stands beside them, and a kernel accepts only its own:

```c
} else if (bi->times_of == bi->generation && bi->at_order) {
    kind = "handover";
    zero = bi->at_order;
    from_what = "the order to hand over";
```

Generation 8 shows that this is needed. Its predecessor could not write the times yet. Its record says "the kernel's first line" as its zero, and so it is left out of every row below that counts from the order.

Times of different kinds of start must not be compared with each other. The page that shows a start beside "the best one before" looks only for one of the same kind.

### 1.3 A second witness for the time before us

For a cold start, ACPI defines a table in which the firmware writes down its own times, the *Firmware Performance Data Table*, FPDT (ACPI 6.5A, section 5.2.24). On this laptop it is 68 bytes long: a header and two pointers. One of them leads to five times in nanoseconds since the reset. This is what they said about the last cold start, read by every kernel of both rounds with the same result:

| Moment | ms after the reset |
|---|---:|
| the first code of the processor has ended | 539.8 |
| the firmware begins to read our loader | 7,193.7 |
| the loader is started | 7,209.3 |
| the loader asks to take over the machine | 7,498.0 |
| the firmware has let go of it | 7,500.5 |

Almost everything before the kernel belongs to the firmware. The 7.2 s contain a person who chose an entry in the boot menu, and nobody wrote down how long that took. So they say nothing about how fast the firmware could be.

The last row has another use. If the loader reads the counter right after that moment and gets about the same number, then the firmware's clock and ours have the same zero. The rule was fixed in advance: they may differ by less than 10 %, which is the accuracy that ACPI asks for. This has not been tested. The loader of that start did not write any times.

## 2. From lines to parts

### 2.1 What a line cannot say

The first step was a time for every line of the log. The times are stored in a second table beside the text, so nothing that reads the log had to change. Three lines of the third handover with the new kernel, shortened:

```text
    1281.2  usb: an endpoint for bulk data is set up
    1620.8  usb: another one is set up
    1620.9  the loop stood still for 316 ms: a program has asked for claim
```

Between the first two lines, 340 ms are missing. A line is printed when something has ended. It does not say when that began, and it does not say who could not go on in the meantime.

### 2.2 A mark

A *mark* is a part of the start with a name, a beginning, an end, the part that contains it, and the names of what it waited for. For work that runs from top to bottom, the kernel keeps a stack of open marks, and the innermost open one becomes the parent:

```c
void boot_begin(const char *name) {
    u64 now = rdtsc();
    int m = over(now) || depth >= DEPTH ? -1 : add(name, now, 0, inside());
    if (depth < DEPTH) open[depth] = m;
    depth++;
}
```

The stack is kept even when the table is full or its two minutes are over. Otherwise the end of a part that was not recorded would close a part that began earlier, and that one would get a wrong length without any warning.

Services run side by side, so a stack does not fit them. The kernel makes their marks by itself: when a service's program begins, when its text has been read, when the last service that it needs is there, and when it is ready. A service can add a part of its own with one call. `bench.boot()` returns the whole list, 81 to 85 parts in each of the eleven starts.

### 2.3 The path that decides

The list is a graph. Its nodes are the parts. Its edges say "lies in" and "waited for". Many parts overlap, and most of them could be faster without anybody noticing. What matters is found from the end:

```text
path(part):
    before = the part that ended last
             among those that this one waited for,
             or the last one that ended before it, in the same whole
    return path(before) + [part]
```

Begin with the first picture. Ask which of the things that it needed was finished last, go there, and ask again. The parts on this path decide when the picture comes. A service on the laptop, `boot`, keeps each start in the database, calculates the path, and draws all parts as bars, those on the path darker.

One warning about this method, which the second round below confirmed: the path contains the waits that somebody has written down. Two services that ask a third one for something, and have to stand behind each other there, appear as two long parts without an edge between them.

### 2.4 Rules before the first number

Eight rules were fixed before the first measurement. Three of them matter most here:

- **A change counts as an improvement** if three starts before it and three after it, of the same kind, do not overlap: the slowest one after the change is faster than the fastest one before it.
- **Only like is compared with like.** A handover is compared with a handover.
- **Nothing that a device needs is cut short.** Each wait that is changed is compared with its specification and stays at least as long as that asks.

Not every rule was kept. In the first round, two rows have only two starts before the change, because generation 8 has another zero. The second round has two old starts and three new ones. "No overlap" is then weaker evidence than planned. The rule about gaps without a name, at most 50 ms, and the rule about the cost of measuring, less than 1 ms, have no verdict yet. Writing all log lines of a start took 18.6 to 19.1 ms in each, but that is the cost of the log, not of the marks.

## 3. The first round: two clocks and a missing wait

### 3.1 What the first list said

The kernel's own part of generation 10, from its first instruction until the services begin:

```text
kernel                         1014.7
├─ memory                       224.6
├─ the counter's rate           300.0
├─ usb                          350.1
│  ├─ controller 0              102.3
│  ├─ controller 1              104.2
│  └─ the devices at both       about 143
├─ the timer's rate             100.0
└─ the rest                      40
```

The wait that everybody expected is not there. In the first start from the card, before there were marks, the services had begun after 4,254 ms, and about 3 s of that were a wait for the link of the network cable. That wait was removed in this round: the services now begin at once, and the log and the network connect when there is a network. But the mark "waits for the network" reads 0 in generations 8, 9 and 10. These starts went over Wi-Fi without a cable and never had that wait. So the change is right by its reason, and **this round does not show its effect**. That needs a cold start with the cable plugged in.

### 3.2 400 ms for two numbers that are written down

What the list does show is that 400 of 1,014 ms went into measuring two rates. The kernel compared the TSC with a timer on the mainboard, three times for 100 ms, and took the best of the three. Then it compared the timer of the interrupt controller with the TSC for another 100 ms.

The processor states both rates. The instruction `CPUID` with the number 15h returns the frequency of a crystal and a fraction. The TSC's rate is the product:

$$38{,}400{,}000 \text{ Hz} \times \frac{130}{2} = 2{,}496{,}000{,}000 \text{ Hz}$$

The timer of the interrupt controller counts the same crystal. Now the kernel takes both rates from there and measures for 10 ms, only to notice if the statement is wrong. If the two differ by more than 0.1 %, or if a processor states nothing, it measures as before. In three starts the short measurement agreed to within 138 millionths.

| ms | before, generations 8, 9, 10 | after, 11, 12, 13 |
|---|---:|---:|
| both rates | 400, 400, 400 | 20, 20, 20 |
| the kernel's own part | 1015.6, 1014.1, 1014.7 | 634.7, 633.6, 635.5 |
| services begin | -, 1344, 1336 | 982, 962, 958 |
| the web server is ready | -, 2116, 2100 | 1749, 1727, 1726 |
| the first picture | -, 2523, 2482 | 2190, 2140, 2132 |
| a connection to the desk computer, over Wi-Fi | -, 4140, 4007 | 3573, 3561, 3524 |

The kernel's part became 380 ms shorter, and that is exactly the 380 ms of the two rates. The spread inside each group is 2 ms, so there is no doubt here. The later rows have a larger spread, and they gain about the same.

### 3.3 What stood still for 316 ms

The most useful result of the first list was a gap. For 316 ms after the services had begun, not one part of any service ended.

The laptop has a card reader on USB, and the service for it asks the kernel for the device with `claim()`. The kernel then sends the reader a request called SET_CONFIGURATION, which every USB device gets before its first use. This reader takes 316 ms to answer. Our kernel serves all services from one loop, and the code for `claim()` waited for the answer in place. So nothing ran: no other service, no network, no picture.

Nothing was wrong with the reader, and the wait itself cannot be shortened. The mistake was the choice of who waits. All other requests to USB devices already put the asking program to sleep and let the loop go on. `claim()` had remained as an exception from a time when only one program was running.

### 3.4 Two more waits behind it

**Wi-Fi's firmware.** The radio needs two files with a program of its own, 1.7 MB together. They lie in the laptop's database. The service that brings them began to read when the radio asked. In the first round 794 ms passed between the question and the loading.

**The same text, translated 58 times.** Each service is a program of its own with a JavaScript interpreter. Before its own first line can run, each one needs the same 131 KB of our common code, and each one translated it again. No single service looks slow. In the first 232 ms after the services had begun, all 58 used up their first share of time without being finished. Together this is about a quarter of a second of the processor. A repair is written (section 6.1) and has not run on the laptop.

## 4. The second round: a gain and its price

"Step A" contains two changes. `claim()` puts only the asking program to sleep. And the service for firmware reads Wi-Fi's files as soon as the database is open, before anybody asks.

| ms after the order | before, generations 18, 19 | step A, 20, 21, 22 | |
|---|---:|---:|---|
| the kernel's own part ends | 962, 970 | 972, 969, 988 | not changed |
| the display service is ready | 1721, 1733 | 1383, 1385, 1397 | sooner |
| the web server is ready | 1715, 1726 | 1385, 1436, 1401 | sooner |
| the list of the hardware is ready | 2375, 2764 | 2010, 2031, 2030 | sooner |
| Wi-Fi's radio runs its firmware | 3208, 3300 | 2578, 2593, 2587 | sooner |
| the browser begins | 2002, 2024 | 2191, 2201, 2201 | **later** |
| the first picture | 2171, 2184 | 2205, 2213, 2214 | **later** |

![Three starts of the laptop's kernel on one time axis: the end of the kernel before, memory, clocks and USB as coloured parts, then the moments when the web server and the first picture are ready](_assets/f12-boot-three-starts.png)

*Three single starts, one from each stage. The coloured parts run one after the other. After "services begin", some sixty services run side by side. The mark "memory" is mostly the emptying of the screen (section 5.1).*

### 4.1 Which change did what

Both changes ran together, so the table alone does not separate them. Two other observations do. The line "the loop stood still for 313 ms" or 315 ms is in the logs of generations 18 and 19 and in none of the three new ones, and the display service and the web server, which begin right after that moment, gain between 280 and 350 ms. For Wi-Fi, the time from the radio's question to the beginning of the loading can be read directly:

| Generation | 18 | 19 | 20 | 21 | 22 |
|---|---:|---:|---:|---:|---:|
| from the question to the loading, ms | 802 | 871 | 300 | 294 | 291 |

It is not zero, because the radio asks before all of the files have been read.

### 4.2 Why the picture came later

Reading the files takes 431 to 439 ms. Before, this happened after the browser had begun. Now it is in front of it:

| ms after the order | 20 | 21 | 22 |
|---|---:|---:|---:|
| Wi-Fi's files are read, until | 2183 | 2193 | 2194 |
| the browser begins | 2191 | 2201 | 2201 |

The browser's program comes out of the same database, and one service answers for that. In all three starts the browser begins 7 or 8 ms after the last piece of the firmware. That it waits *because of* those pieces is a conclusion from the times, not something that a mark shows. Three such distances in a row are hard to explain in another way.

This is the weakness of the method from section 2.3. Neither of the two services needs the other. What connects them is a third one that answers one question after the other, and no edge says so.

The change stays in the kernel. The picture comes 21 to 43 ms later, and Wi-Fi is ready at least 615 ms sooner. For a person who only looks at the screen this is a small loss. Without the last two rows of the table nobody would know of it, and the report of the change would have been a list of gains.

## 5. Explanations that were wrong

### 5.1 "Memory" was not about memory

The mark "memory" had 224 ms in every start, and its name says what the kernel does there: it takes over the page tables and counts the free pages. That is a plausible reason for a wait, and it was wrong. The first line of the log came 215 ms after the beginning of the part. Before that line the kernel does little more than paint the screen in the background colour, 1920 × 1200 points one by one. That is 93 ns for each write.

This number fits a memory to which every write goes alone. The kernel sets up a better mapping for the screen a few milliseconds later, one in which the processor may combine neighbouring writes. That the loader's mapping is of the slow kind is a conclusion from the 93 ns, not a measurement. The name of a mark is a guess by the person who placed it. Only a time inside it showed what it contains.

### 5.2 A part of another kernel

The mark "its services stop" has 314 to 346 ms, and the log of the ending kernel says "services: stopped in 107 ms" (in one of five starts 125). Both are right. After its services the old kernel resets the drive, which takes 101 ms, and then the radio, 100 ms. Each reset is followed by a pause that the standard asks for. The mark had included them under a name that did not mention them. The two pauses can be one, since each belongs to a device and not to the kernel that waits.

### 5.3 The clock of another computer

A second computer measured each start too: from the end of its request until the new kernel answered over Wi-Fi. In the second round it said 4.8 and 4.8 s before the change, and 6.0, 4.6 and 3.7 s after it. These numbers cannot even say whether the change helped. With the laptop's own log they can be taken apart:

| ms | 18 | 19 | 20 | 21 | 22 |
|---|---:|---:|---:|---:|---:|
| the old kernel waits before the order, at most | 300 | 300 | 300 | 300 | 300 |
| until the laptop has joined the network | 3451 | 3564 | **5059** | 2845 | 2855 |
| until the web server's port is open | 266 | 164 | 330 | 93 | 48 |
| *the laptop could answer* | *4017* | *4028* | *5689* | *3238* | *3203* |
| until the other computer noticed | 780 | 770 | 310 | **1360** | 500 |

The last row is the loop on the other side. It waits up to 0.5 s for an answer, sleeps for 0.1 s, and asks again. So it can notice a laptop that is ready up to 0.6 s late, and later still if a question gets lost. In three of the five starts at least one question failed although the port was open; it does not record them, so the reason is unknown. In generation 20, joining the network failed once, and the service paused for 2 s before its next attempt. Without that start the laptop could answer about 0.8 s sooner than before, which is a real gain that the numbers from outside hide.

### 5.4 An error message about something else

The log gave a reason for generation 20: "the access point has not begun with the keys". It sounds like a wait that has run out. That wait lasts 3,000 ms, and the attempt was over after 232. By the code, only one thing ends it so early while the radio still works: the access point sends a message that we do not belong to its network. The driver then wakes whoever is waiting, and that code reports what *it* lacks. The true reason and its number were lost. The message itself is in no log, so this remains a conclusion from the code and two durations.

### 5.5 A packet that replaced another one

The connection from the laptop to the desk computer sometimes needed a second longer than it should. The reason was older than all of these changes. Before a computer can send to a neighbour in its network it asks for that neighbour's hardware address, with the protocol ARP. Our network code keeps one packet meanwhile, and a newer one replaces it. RFC 1122, section 2.3.2.2, asks for at least that. When the laptop has just got its address, two programs open a connection to the same computer within some milliseconds. The second request throws the first one away, and TCP repeats that after one second.

A small program with the kernel's own network code shows it, with an answer to ARP after 100 ms:

```text
    0 ms  out: ARP, who has it?
  101 ms  in:  the answer to ARP
  101 ms  out: the second connection's request
 1000 ms  out: the first connection's request
```

Generations 18, 20 and 21 look like this. Generations 19 and 22 lost at least one more packet each, and where is not known. The repair is planned: a new connection should wait until the neighbour is known, as a connection whose cable was out already does.

### 5.6 Mistakes of the work itself

- **The kernel for "before" was the kernel for "after".** To build it, the changes had to be taken out again. One was taken out by hand, the version control then refused the others, and its message had been filtered out of the output. An empty list of differences showed the mistake before anybody had measured.
- **A test was reported that had not taken place.** One change gives all other processors a common pause when they are started. It was described as having run in three handovers. But a start does not wake the other processors at all, and the logs have no line about them. The statement was withdrawn. The change has still not run on the laptop.
- **The simulator was asked for times.** On the busy desk computer it got 18 to 27 % of one processor. A limit of three seconds ran out there for something that takes 0.7 s on the laptop. Since then the simulator answers only whether something works, not how long it takes.

## 6. What is written and not measured

### 6.1 Predictions

| Change | Now, measured | Prediction |
|---|---|---|
| the screen is emptied after its better mapping exists | "memory" 224 ms, generations 8 to 22 | about 210 ms less |
| both USB controllers share the pause of 100 ms after a device is attached | 102 and 104 ms, one after the other | about 100 ms less |
| the drive and the radio are reset at the same time | 101 and 100 ms, one after the other | about 100 ms less |
| **the three together: the services begin** | **969 to 988 ms, generations 20 to 22** | **about 560 ms** |
| the list of the hardware does not wait for the names of all tests | ready 615 to 1,038 ms after the tests, generations 8 to 13 | ready together with them |
| common service code is translated when the kernel is built | about 250 ms of the processor in each start | about 200 ms less |

The last column is arithmetic on paper. Section 4 is the reason to call it that: shorter parts can move a wait to somebody else, and neither of the two rows that became worse had been predicted.

### 6.2 Faster became larger

The translated texts made the kernel's file grow, and that led to a limit that nobody had written down in one place. The loader read at most 8 MiB and looked only at the head of the file. It would have started the first part of a larger kernel without a word, which the simulator confirmed. In addition, each kernel keeps a copy of its own file to start itself again after a crash or a sleep. The place for the copy is as large, but its last 64 KiB hold the notes of the sleep code. The true limit was 8,323,072 bytes.

A new loader keeps room for 16 MiB, checks that the file is complete, and otherwise says why and starts the kernel before. The order of the steps matters: first a kernel of the old size that can receive a larger one, then the new loader with a cold start, and only then a larger kernel. Of these, no step with the new loader has run on the laptop.

### 6.3 Open questions

- Do the firmware's clock and the loader's stamps have the same zero? This needs one cold start with the new loader.
- What does the network cable's missing wait bring in a cold start?
- Does each service begin only once after switching on? Services with settings used to start a second time when the database gave them their values. Now they ask first and wait at most 3 s. In the simulator each began once when the computer was not too busy; on the laptop only handovers were measured, where the question does not arise.
- Where do the 107 ms go in which the services stop? The log names the order of their ends and no times. The next step is a time for each end, not a repair.
- Which messages were lost in generations 19 and 22, and why did the access point send the laptop away?

One idea was rejected. Two USB devices at the same controller could be reset at the same time and save another 66 ms. After its reset a USB 2.0 device answers to address 0 until it has been given one of its own. With two of them in that state, both would answer.

## 7. What holds for other kernels and machines

1. **Read the counter first and convert it later.** On x86 the TSC begins at the reset and needs no setup. A table of raw values can be filled from the first instruction on, and the rate may become known afterwards. Other processors have similar counters. Whether they begin at the reset has to be read in their manuals.
2. **A time needs the kind of its start.** After a cold start, a restart, a sleep and a handover, zero means different things. A handover needs the moment of the order from the kernel before, together with a sign for which start it was written.
3. **Look for the rate before measuring it.** Newer Intel processors state the crystal's frequency in CPUID leaf 15h. The field can be zero, and then there is no way around a measurement. A short measurement beside the stated value costs little and protects against a wrong one.
4. **A pause that a standard asks for belongs to a device.** Several devices can share the same 100 ms if the code begins all of them first and waits afterwards. The exception are devices that may not be in the same state together, such as two USB 2.0 devices without an address.
5. **In a system with one loop, ask of each wait who else waits.** A slow device costs its own user its time. If the loop waits, everybody pays, and the cost is largest at the start, when everybody has something to do.
6. **Record waits for shared services as well.** A graph of "needs" does not contain two clients that stand in the same queue. If a part became longer although nobody touched it, look for a third service that both use.
7. **Work that is done early is still work.** Reading ahead helps if the time was free. If it was not, the gain of one client is the loss of the next one in the queue. A report of such a change should list the rows that became worse.
8. **Measure where the thing happens.** A client that asks in a loop also measures its loop and the network. Its number tells what a person experiences. To judge a change of some hundred milliseconds, take the clock of the machine that was changed.
9. **Compare an error message with its duration.** A timeout of 3,000 ms that is reported after 232 ms is not a timeout.
10. **A mark's name is a hypothesis.** If a part is long, put a time inside it before believing its name.

The numbers themselves hold for this laptop only: the 316 ms of its card reader, the 93 ns of a write to its screen, the 7.2 s before its loader.

## 8. Added on 26 December: two megabytes for ten milliseconds

Section 6.2 ends with a limit. A kernel's file may have 8,323,072 bytes, because the loader on the card reads no more and the kernel's copy of itself has no more room. On the morning of 26 December the file had 8,257,352. The 65,720 bytes that were left are less than one more program needs.

### 8.1 What the machine never executes

A large part of this file is text. The services, their pages, their tests and the drivers are JavaScript, and an interpreter reads them once when a program starts. Such text repeats itself: the word `return`, the same call with other arguments, the spaces at the beginning of a line. It can be stored smaller and unpacked when it is needed.

The format is the block format of LZ4. It writes a text as a row of steps, and each step says two things: take the next *n* bytes from here, then copy *m* bytes from what has already been written, beginning *d* bytes back. The reader is one loop with two copies. Deflate, which gzip uses, would make the files a third smaller again. Its reader has to build tables of codes from the file first, which is much more to read and to get wrong inside a kernel.

Programs in machine code stay as they are. They run from the place where they lie, page by page, without a copy. Packed, each would need memory of its own.

The result was 2,129,920 bytes less. Before the code there were rules for judging it, and most of them ask about the reader and not about the size. All 364 files come back byte for byte, and LZ4's own library reads what our packer writes. Of a real file, each of the 1,889 shorter pieces is refused. Each byte of it was changed once at a time: of 481,695 changed files 481,639 were refused, and 56 gave the right text all the same, because a distance can sometimes point to another place with the same letters. The first version of this rule had demanded a refusal in every case, and was corrected before the test ran.

### 8.2 A rule for the time, and three explanations that fell

The sixth rule was about the start: on the laptop, the last service may run at most 10 ms later than before, as the median of three handovers each. The expected cost was small. A start unpacks 780 KB for 52 services, and at the 500 MB/s that had been measured on another computer this takes 1.6 ms.

The laptop said 23.0 ms. The rule had failed, and the first look showed that the comparison was poor. The two kernels differed in more than the packing: one had a service more, and a file that every program reads had grown.

So the same source was built twice, packed and plain. This pair gave 40.7 ms.

**First explanation: the programs unpack three common files.** Each program with JavaScript unpacks 65 KB at its beginning. Side by side, the marks of all parts said no. When 30 of 61 services were ready, the packed kernel was 8.5 ms behind. When 50 and 60 were ready, it was level again. The 41 ms arose later, in a row of eight services that the database brings back one after the other, and those are not packed at all.

**Second explanation: looking for memory.** For each unpacked text the kernel took new pages that lie side by side. It searches for them from the beginning of the memory, one page after the other. With 512 MiB in use before the first free place, a search takes 97 µs on the other computer. For 52 services in a row this would be 5 to 10 ms, which fitted the first 9 ms well. A repair was written that needs no search. It unpacks at one fixed place.

**Third explanation: the order.** The two kernels had always taken turns, so each one had always followed the other.

Nine handovers with three kernels, in an order in which each follows different ones, gave this (median, in ms after the services begin):

| | plain | packed | packed, without the search |
|---|---:|---:|---:|
| 30 services are ready | 389.7 | 399.7 | 399.8 |
| the last service runs | 2439.1 | 2280.1 | 2363.2 |

The first row repeats what the pair had shown: packing costs 10 ms at the 30th service. The repair changes nothing, so the search was not the reason. An explanation that had fitted the numbers was refuted by the first experiment that could contradict it.

The second row answers nothing. By the letter of the rule both packed kernels passed, because they were even earlier than the plain one. But one and the same kernel differed from itself by 184 to 382 ms between its three starts. A limit of 10 ms cannot be seen in that. The 41 ms of the pair did not come again, and nobody knows where they came from.

**What is known in the end:** about 10 ms at the 30th service, measured twice, cause unknown. Arithmetic with the other computer's speed explains at most half of it. The packing stays, because two megabytes are needed and ten milliseconds of a start of more than two seconds are not noticed. The repair stays too, because it made the code simpler. It was decided not to measure a third time.

The mistake was in the rule. "The last service runs" sounds like the end of the start. It is the end of one row that waits for a memory card. The marks of section 2 had shown this one step earlier, and the rule for the nine handovers used the same words again. A quantity that one wants to judge has to be taken before the first part that varies by itself.

### 8.3 A full list that nobody had looked for

The nine starts were slower than the first six in one place. The row at the end took 109 to 437 ms, and before it had taken 40 to 56. In all eight logs that were kept, a large image was being read from the card at the same time, and in the first six starts none was. That the reading makes the others wait is a guess.

Why was it read at all? At a handover the kernel leaves its images in memory for the next one. The log had the answer in a line that nobody had asked for:

```text
devloop: kept: no room for something of source
devloop: kept: for the next kernel: the state of 70 services, 461 MiB of memory
devloop: kept: no room for something of panel
```

The list of what is handed over is one page of memory. An entry has 48 bytes and the head has 24, so there are (4096 − 24) / 48 = 84 places. The states of 70 services take 70 of them, and the rest is needed for images, the last lines of the log and the settings of the screen. Whoever comes last is left out. The second name in the log is the more serious one: the service for the panel hands over a value for the lamp, and without it the next kernel falls back to the firmware's.

Nothing had failed. A message in the log is not an error, and no test reads it. When the list was written, a kernel handed over the state of some 22 services, and 84 places looked like plenty.

The repair has a difficulty of its own, because the two kernels that use the list need not have been built on the same day. A new format would mean that an older kernel finds nothing at all. The head of the list had an unused field that had always been written as 0. It holds the number of the next page now. A new kernel follows it over up to four pages. An older one reads the first page, as it always did, and does not know that there are others. A test on the development computer lets the old and the new version hand over to each other in all four combinations. The kernel's text still only reports a full list, so a list that is full again would again be seen only by somebody who reads the log.

### 8.4 What to add to the working rules

- Judge a change with two builds of the same source that differ in one switch. A comparison with "the kernel before" compares everything that has happened since.
- Before a measurement, look how much one and the same version differs from itself. A limit below that decides nothing.
- Take the point that you judge from before the first wait for a slow device.
- An explanation that fits the size of an effect is a candidate. Build the version in which it cannot act, and measure again.
- A table of fixed size in a growing system needs a test that fails when it is nearly full.

Evidence: guide of ticket F12-BOOT-TIME, section 13, with the rules P1 to P9; diary, steps 10 to 13; logs `2026-12-26-cycle50-a-start-with-packed-texts.txt`, `…-the-same-source-plain-and-packed.txt`, `…-plain-packed-repaired.txt`; `host/pack.py`, `js/unpack.c`, `host/unpacktest.c`, `kernel/kept.c`.

## Where things are

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/kernel/boottime.c`: the times of the lines, the marks, the firmware's table; `host/boottimetest.c` tests it with damaged tables, 22 checks
- `book/kern/devloop/kernel/kmain.c`, `stated_rate` and `tsc_rate`: the rate from CPUID and its check
- `book/kern/devloop/kernel/handover.c`: the three moments that a kernel leaves for the next one
- `book/kern/devloop/js/services/boot/`: the starts in the database, the longest path, the page
- `notes/hw-runs/2026-12-25-cycle50-boot-times.jsonl`: generations 8 to 13; `…-boot-times-step-A.jsonl`: 18 to 22; `…-step-A-network.txt`: their way into the network
- `ttmp/2026/12/25/F12-BOOT-TIME…`: the design guide with all eight rules, the diary, the scripts. `scripts/06-starts.py` prints saved starts side by side, `scripts/07-two-connections-one-question.c` shows the lost packet
- `notes/diary/`, entries 96 and 115
- sections 7.2, 18.1 and 20.10 of the book

The chart's data and its script lie beside it: `_assets/f12-boot-three-starts.txt` and `.py`.

## Related notes

- [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]
- [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]]
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]
