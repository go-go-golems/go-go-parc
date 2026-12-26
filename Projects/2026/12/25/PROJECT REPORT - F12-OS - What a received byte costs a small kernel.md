---
title: "F12-OS: What a received byte costs a small kernel"
aliases:
  - F12-NET report
  - TCP for a browser on Glimmung
  - Fast and busy are two questions
tags:
  - project
  - operating-systems
  - networking
  - tcp
  - performance
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a received byte costs a small kernel

Glimmung is a small kernel for the Framework Laptop 12, with network code of its own, about 1,500 lines with TCP. On 25 December 2026 it was to carry a browser: some 100 connections at once, and a film of 10 Mbit/s that arrives while other programs draw. The first measurement said that TCP was already as fast as the cable. It also said that the processor had nothing left. This report describes what was changed, how native programs got their connections, and what the measurements prove and do not prove.

> [!summary]
> - Speed and cost are separate questions. The kernel received 877 Mbit/s with 3 % of the processor at rest, and after the change 932 Mbit/s with 81 %. A test that prints only Mbit/s would have reported a gain of 6 %.
> - The work that went away was: an acknowledgment for each segment, a turn of the program for each 3.4 KB, copies made byte by byte, and a send buffer whose rest moved at every acknowledgment.
> - A byte's place in memory follows from its sequence number. Memory is taken when bytes arrive, so 200 connections may each offer a window of 2 MB, and a connection that waits has no page.
> - Native programs get six calls, none of which waits, and one number in their own memory that changes when something can be done.
> - The two worst numbers of the laptop's run came from a second test, started by the same person on the same other computer.

The state on the evening of 25 December: it runs on the laptop. Still open is the comparison with Ubuntu on the same machine.

## 1. The measurement that decided

A script on the laptop took zeros for four seconds from a Linux computer in the same house, over a gigabit adapter on USB. The kernel's account of its loop said where the time went.

| One connection | Speed | Programs | Kernel | Rest |
|---|---|---|---|---|
| to the laptop, before | 876.5 Mbit/s | 44.4 % | 52.2 % | 3.4 % |
| to the laptop, after | 932.5 Mbit/s | 8.7 % | 9.9 % | 81.4 % |
| from the laptop, before | 838.6 Mbit/s | 33.9 % | 65.9 % | 0.2 % |
| from the laptop, after | 881.9 Mbit/s | 10.4 % | 5.2 % | 84.4 % |

One run each. A line of 1 Gbit/s carries at most 949 Mbit/s of data in segments of 1,460 bytes, because each occupies the line for 1,538 bytes.

Before the change 313,520 segments arrived in 4.006 s, one every 12.8 µs, and the processor was busy for 96.6 % of the time: about 12 µs for each segment. After it, about 2.4 µs.

The other side's Linux keeps its own account for each connection (`struct tcp_info`). It said that it had waited for our window all the time. On this path that made little difference, because an answer took less than half a millisecond. On a longer way it is the whole answer. A sender may have one window on its way, so a window of 64 KiB and a round trip of 20 ms allow 26 Mbit/s, whatever the cable can do. A test in one's own house cannot show this.

## 2. Keep it or replace it

Existing code was allowed. The candidate was lwIP 2.2.1. Its source supports large windows. It can send selective acknowledgments, off by default, but it does not use those that it receives: the function that reads options knows five kinds, and this one is not among them. The measurement gave no reason to replace a TCP that filled the cable, and the replacement would have had to be joined again with two interfaces, with sleep, and with a test that knows 74 difficult situations. So the kernel's own TCP stayed. A need for IPv6 would open the question again.

## 3. A place for each byte

A receiver that offers 2 MB to each of 200 connections promises 400 MB. It cannot set that aside. But it also must not take a promise back: RFC 9293, section 3.8.6, asks receivers not to shrink a window, because the bytes may be on their way.

Each direction of a connection has a table, one page of 512 addresses. A byte's place follows from its sequence number:

```text
sequence number   …… | 9 bits: entry of the table | 12 bits: place in the page
```

- A page is taken when the first byte for it arrives, and given back when its last byte has been read.
- A segment that arrives before the ones in front of it is written to its final place at once. A list of ranges remembers what is there, and the same list is what selective acknowledgments report.
- If there is no memory for a segment, it is treated as lost. The peer sends it again. No promise is broken in the protocol's terms.
- When all connections together hold half of the memory that they may, new promises become small. Old ones stay.

The same structure serves the sending side, where an acknowledgment now only moves a number and gives pages back. Before, it moved the rest of a 64 KiB array to the front.

## 4. Do things once for what came together

The kernel has one loop that looks at devices, answers questions and gives programs their turns. When it looks at the network adapter, several frames are usually there. The old code finished each one completely: an acknowledgment, and a wake-up for the reader. The new code has two steps.

```text
for each frame that is there:
    put its bytes in place; note how much is owed

for each connection:
    something owed?             one acknowledgment
    something worth a turn?     wake the owner
```

"Worth a turn" means that the sender has marked the end of what it had to say (the PSH flag), or 64 KB are there, or half a millisecond has passed since the first byte. The first condition keeps short exchanges fast: 64 bytes there and back took 0.10 ms before and 0.11 after. The last condition is the guard for senders that set no mark.

One rule must stay outside this scheme. A segment that arrives behind a hole is acknowledged at once, because the sender recognizes a loss by these repeated messages.

The run had 95,085 acknowledgments for 317,910 segments, before 313,491 for 313,520. The reader was woken 9,501 times, before 127,892 times.

The first version of the new code had a mistake of the same family. A reader takes its bytes page by page, and after each page the kernel told the sender that there was room again. For 64 KB these were 16 messages. In the simulator eight connections fell to 136 Mbit/s. Now it speaks when an eighth of the window is free that the sender does not know of, and they reach 629.

## 5. A copy function that nobody had read

The kernel's `memcpy` moved one byte in each turn of a loop. It served the network, the screen and the messages between programs. It was correct, so no test had failed. In an ordinary program the compiler or the C library replaces such a loop with vector instructions; a kernel is usually compiled without them. On processors that report it, `REP MOVSB` does the work in larger pieces, and that is one line of assembly.

How much of the gain belongs to this line is not known. All changes went into one kernel. A separate run with only this change would have been cheap and was not made.

## 6. Connections for native programs

A browser engine compiled for this kernel has one thread that serves many connections. It needs calls that never wait, and one place to sleep.

```c
long net_open(unsigned kind, unsigned ip, unsigned port);
long net_read(int s, void *to, unsigned long cap);      /* 0: the end */
long net_write(int s, const void *from, unsigned long n);
long net_end(int s, unsigned how);                      /* said all, or close */
long net_state(int s, struct net_info *);
long net_watch(unsigned *at);
```

`net_watch` names a number in the program's own memory. When something can be done, the kernel adds 1 to it and wakes whoever sleeps at that address. The program's loop is:

```c
for (;;) {
    unsigned seen = news;        /* before looking */
    int did = work_on_all();     /* each until it says "not now" */
    if (did) yield(); else park(&news, seen, until);
}
```

`park` sleeps only if the number is still `seen`. If something arrived between looking and sleeping, the number is another one and `park` returns at once. So the usual race of such loops cannot lose an event.

A connection counts again only after a read or a write on it has said "not now". So a program that is busy is not called for each segment.

There is no POSIX layer and no `select`. The browser's network code needs only one class of its own over these calls, and nothing else on this kernel would have used the rest.

On the laptop, a test program took 936 Mbit/s with 18 ms of its own processor time in four seconds. It then opened 100 connections at once and sent 1 MB through each, different bytes in every one, to a computer that returns everything. All 102,400 KB were back and right after 1.95 s.

The long test sent 10 GB through one connection and got them back at the same time, in 96.8 s: 826 Mbit/s in each direction, every byte right. TCP's sequence numbers have 32 bits, so they passed zero at least twice. The program made 11.8 million system calls for it, about one for each 1,700 bytes that went either way. A likely reason is that a full send buffer had room again after each acknowledgment, and the kernel took these few bytes at once. It now says "not now" until there is room for all of a piece or for 128 KiB. In the simulator this made no difference, and on the laptop it has not been measured.

## 7. What the numbers prove

- The house has a short path without losses. For a long one with losses there is a calculated path between two ends of the same code. With 40 ms, a line of 100 Mbit/s and 20 MB, it gave 77.8 Mbit/s. With one segment in 1,000 lost it gave 16.6, and 8.4 with selective acknowledgment switched off. The two lossy runs did not lose the same segments, so the factor is not exact. The real internet has not been measured.
- With eight connections one result was 654 Mbit/s, below the rule that had been fixed before the run, and more than a hundred segments were sent again. At that time a second test was using the other computer's cable. A repeat two minutes later, without it, gave 885 and nothing sent again. That the second test was the cause follows from the times. It was not measured.
- A test of refusals failed because the same second test had its listener at the port where nobody should have been. Repeated nine minutes later, with nobody there, it passed.
- A result of 974 Mbit/s was more than the line can carry. The sender had counted what it handed to its own TCP, and with a larger window more of that still waits at the end. The script now counts at the receiver. The first table's numbers for "to the laptop" have the same error, small before the change and larger after it. The native program's 936 Mbit/s were counted at the receiver.

## 8. What to take along

1. Print the processor's rest beside every speed.
2. Count events, not only bytes: acknowledgments, wake-ups and transfers for each segment. A count near one is the place to look.
3. Before measuring, write down which results would make you take the change back.
4. A path in one's own house says nothing about windows. Calculate window divided by round trip for a long one.
5. Let the receiver count.
6. Ask for the test partner, too: a measurement needs the other computer and its cable for itself.
7. Read the kernel's `memcpy`.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/kernel/net18.c`, `tcpbuf.c` | TCP, and the pages of a connection |
| `book/kern/devloop/kernel/netcall.c`, `ucall.h` | the calls for native programs, 1070 to 1075 |
| `book/kern/devloop/user/net.c` | an example and test with 100 connections |
| `book/kern/devloop/host/nettest.c` | TCP on the development machine, with the calculated path |
| `notes/hw-runs/2026-12-25-net-speed-1.txt`, `…-cycle49-gen28-net-speed.txt`, `…-net-speed-8-again.txt`, `…-native-net.txt` | the runs |
| `ttmp/2026/12/25/F12-NET…/` | the guide with the rules, the diary, the scripts |
| `notes/diary/2026-12-25-90-twelve-microseconds.md`, `book/src/ch18.html`, section 18.3 | the same subject for a reader, and in the textbook |

Documents: [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293), TCP, sections 3.8.6 and 3.8.6.3; [RFC 7323](https://www.rfc-editor.org/rfc/rfc7323), section 2, window scale; [RFC 2018](https://www.rfc-editor.org/rfc/rfc2018) and [RFC 6675](https://www.rfc-editor.org/rfc/rfc6675), selective acknowledgment; [RFC 6937](https://www.rfc-editor.org/rfc/rfc6937), how fast to send during a recovery; [lwIP 2.2.1](https://github.com/lwip-tcpip/lwip/tree/STABLE-2_2_1_RELEASE), `src/core/tcp_in.c`; Intel's Optimization Reference Manual, 248966-051, section 3.7.6.

Related: [[PROJECT REPORT - F12-OS - An encrypted connection as a function from bytes to bytes]], [[PROJECT REPORT - F12-OS - What has to come back when a cable does]].
