---
title: "F12-OS: What a finished Linux program relies on without asking"
aliases:
  - F12-LINUX-APPS report
  - Unchanged Linux programs on Glimmung
  - A Wayland server inside the program it serves
tags:
  - project
  - operating-systems
  - linux
  - system-calls
  - wayland
  - testing
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a finished Linux program relies on without asking

Glimmung is a small kernel for the Framework Laptop 12, written to explain the laptop's hardware. It has services instead of processes, and none of its system calls is one of Linux's. On 26 December 2026 it ran five program runs of the distribution Alpine Linux on the laptop, from files of which no byte had been changed, and each wrote the same bytes as on Linux. A calculator with a window followed half an hour later: its picture agrees with the one from Linux in every point.

A list of the system calls of a program can be recorded in a minute. It says what the program *asks* of its system. This report is mostly about what that list does not show: what a program *relies on* while it asks. The stack it stands on, the texts of its own arguments, and the order in which a thread gives its memory back were each found by a program that failed.

> [!summary]
> - A system call can be answered by a library in the same address space. The kernel only has to send it there. This way costs 97 ns on the laptop, and the kernel needs to know no number of Linux.
> - The library that answers must not use the program's stack. A thread of the C library musl makes its last call after it has given its stack back.
> - A server for windows with the Wayland protocol is 1,090 lines if it lives inside the program that it serves. No memory has to be shared, because there is only one address space.
> - Comparing pictures point by point with Linux gave a clear answer where looking would have given an opinion.
> - The most serious mistake was in what had worked before, and the test that finds it already existed. It had been put off.

**Status.** Programs without a window and the calculator's window are proven on the laptop. Of the ten rules that were fixed beforehand, one was checked on the development computer (that the files are unchanged), and one is not complete: the browser has not been started with the repaired library. There the calculator's picture was fetched and compared by a script; nobody has used it by hand yet, so keys, pointer and touch through the desk are open. The code is in a private repository, and short excerpts are shown here.

## 1. The task and its border

The question was whether programs for Linux can run directly as services, without a Linux beside them. The [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux|earlier report about V8 and Blink]] describes the start of the answer. There the engines were available as object files. They were linked together with a library of ours that begins the program, and that answers its calls. Here the programs are finished files of a distribution, and nothing can be linked to them.

Four were chosen after recording seven runs with `strace`:

| Program | Why this one |
|---|---|
| `busybox.static` | one file without shared libraries, at a fixed address |
| `sqlite3`, `jq` | a loader and shared libraries; files are written and read again |
| `weston-simple-shm` | the smallest program with a window that a distribution has |
| `galculator` | an ordinary desktop program: GTK 3, 57 libraries, five threads |

The seven runs use 62 different calls. Our library had an answer to 45 of them, one is the start of the program itself, and 16 were missing.

What is outside of the border is as important. A program that starts other programs cannot run this way, since a service has one address space. The newest GTK shows how near that border is: its picture library decodes each icon in a process of its own. Therefore the older Alpine 3.22 was used, whose version reads pictures by itself.

## 2. The way of a call

On this processor a program asks its system with the instruction `SYSCALL`. The number of the call is in the register RAX, the arguments are in six others. The processor writes the address of the next instruction into RCX, the flags into R11, and jumps to the kernel. It leaves the stack pointer RSP as it was.

Our kernel looks at one thing: where the call came from. A service has told it beforehand where the library lies. Calls from there are for the kernel. All others go back into the same program, to the library's entry.

```c
if (p->hand && (f->rip < p->hand_from || f->rip > p->hand_end)) {
    f->rip = p->hand;
    f->vec = 0;              /* return with IRETQ: RCX keeps its value */
    if (t->hand_stack) {
        f->r11 = f->rsp;     /* the program's stack pointer */
        f->rsp = t->hand_stack;
    }
    return;
}
```

```mermaid
sequenceDiagram
    participant P as program (unchanged)
    participant K as kernel
    participant L as library, same address space
    P->>K: SYSCALL, RAX = 1 (write)
    Note over K: RIP is outside of the library
    K->>L: IRETQ to linux_entry_own, RSP = the library's stack
    L->>L: save registers, answer in C
    opt only if memory, time or sleep is needed
        L->>K: SYSCALL with our own number
        K->>L: SYSRET
    end
    L->>P: jump to RCX, RAX = the answer
```

The cost of the way alone was measured with a program that asks `getppid` a million times, five rounds. The rule had been written before: at most 1 µs on the laptop. The middle round gave 97.1 ns for one call, the others 96.4 to 100.1. Linux itself needs 86 ns for this call on the development computer, which has another processor, so the two numbers may not be divided by each other.

For whole programs this is small. `gzip` made 38 calls in 5.3 ms, which is 4 µs for the ways.

*Another way* would be to replace each `SYSCALL` in the program by a jump. The instruction has two bytes, a jump to a far address needs more, and one cannot tell with certainty which bytes of a file are instructions. The measured cost gave no reason to try.

**Is this a wall?** No. The library lies in the program's own memory, and the program could write into it. It protects nobody from the program. The border is the one between services, and it is the kernel's: a program that wrote to address 0 ended its own service, and the service beside it went on.

## 3. What no list of calls shows

### 3.1 Arguments that are changed

A program finds its arguments on its stack: their count, then addresses of texts, then the environment, then pairs of numbers about the system. In the first version the addresses pointed to the texts where they already were, in a part of our image that can only be read. `gzip` worked. `awk`, from the same file, ended with a page fault while writing. It takes its arguments apart by writing into them. Linux copies the texts onto the stack, where that is allowed, and now our library does so too.

### 3.2 A thread without a stack

Alpine's C library is musl. When a thread of musl ends that nobody waits for, it gives its own stack back to the system and then ends:

```asm
mov $11, %eax ; syscall      /* munmap: the memory that RSP points to */
xor %rdi, %rdi
mov $60, %eax ; syscall      /* exit */
```

Between these instructions no memory is touched, so it is correct on Linux, whose kernel has a stack of its own for each thread. Our library used the program's stack at first. Its first instruction would have been a push, at an address that no longer exists.

The library therefore needs a stack for each thread, and has to find it before it may change any register. All registers hold values of the program, and saving one needs an address, which would have to be in a register. The library cannot solve this alone. The kernel can: it stands between the two, knows the thread, and changes the registers anyway. It exchanges RSP, and hands the old value over in R11, which `SYSCALL` has destroyed already. That is the inner `if` above. It is the only change that the kernel needed for calls. A second one allows a program to lie at a fixed address, where `busybox.static` demands to be.

### 3.3 The memory below the stack pointer

The calling convention of Linux on this processor lets a function use 128 bytes below RSP without reserving them. Whoever interrupts a function and uses its stack has to leave them alone. For linked programs our library goes 128 bytes down first. For unchanged ones the question has gone away, since their stack is not used at all.

## 4. A window

### 4.1 Why a server with finished pictures

Programs of a Linux desktop open windows through X11 or Wayland. An X server draws on behalf of the program and must know fonts, lines and colours. A Wayland server receives finished pictures: the program paints its window into memory and says which rectangle is new. Glimmung's screen already takes finished pictures from programs, so Wayland fits without translation.

Wayland runs over a socket, and hands memory over by sending a file descriptor through it. Two services of Glimmung share no memory. The solution was to put the server into the same service, behind the calls `connect`, `sendmsg` and `recvmsg`. When the program sends "this buffer is my picture", the server reads the buffer where it lies.

```mermaid
flowchart LR
    subgraph service["one service, one address space"]
        A["galculator and GTK, unchanged"] -->|sendmsg| W["way.c: the protocol"]
        W -->|"the changed rectangles, copied once"| M["the window's picture"]
        M --> H["first thread: one picture under way"]
    end
    H -->|surface.show| K["kernel: puts the screen together"]
    K -->|"it has been seen"| H
    H -->|frame done| W
    D["the desk: keys, pointer, size"] --> H
```

### 4.2 One file that knows no system

`way.c` makes no system call. Bytes go in and bytes come out, and memory and time are given to it by functions. So it could be tried on Linux first, at a real socket, with the unchanged programs. `galculator` opened its window there, its menus went up and down, and "12*34" gave 408. An error in the protocol and an error in our kernel look the same from outside, a window that does not come. With the first half proven, only the second was left when the window stayed away on Glimmung.

### 4.3 The pace

A Wayland program that wants to paint again asks for a word when the time is right. Our server says it when the kernel reports that the last picture has been seen on the screen. If nobody sees the window, the word comes about once a second, so that a covered program does not work in vain. This also decided a question about the test: a script that looks at a window that nobody sees has to wait longer before it compares.

At rest the calculator does nothing: in ten seconds no picture and no system call, and 5 µs of processor time on the laptop.

## 5. How the result was judged

Ten rules were written into the design document before anything ran. "Linux" in them is the same unchanged file with the same input on the development computer.

| Rule | Result |
|---|---|
| the same bytes as Linux, five programs, five rounds | passed on the laptop |
| a call without an answer ends the run and is named | passed on the laptop: `no answer to system call 1000(…)` |
| a fault stays in its service | passed on the laptop: a wild write, an endless loop, too much memory, too many threads |
| at most 1 MiB of the kernel's memory missing afterwards | laptop 712 KiB, passed; simulator over 2 MiB, failed, of which a service that keeps the log held 1,988 KiB |
| one call at most 1 µs | 97 ns on the laptop |
| `sqlite3` at most 1.5 times as long as in a Linux guest on the same laptop | passed: 1.044 times, middle of five pairs (1.002 to 1.094) |
| `galculator` at most 80 MiB | 39,964 KiB on the laptop |
| the picture the same as on Linux | passed on the laptop: no point differs, before the calculation and with 408 |
| nothing at rest | passed on the laptop: no picture, no call and 5 µs in ten seconds |
| nothing broken that worked before | failed first, see section 6; then passed on the laptop |

![The unchanged calculator after "12*34" and Enter, from the simulator; the one from the laptop is the same](_assets/f12-linux-calculator-408.png)

The rule about the picture turned out to be the most useful one. The first comparison said that 1,138 points differ. By eye the picture was a good calculator. It showed "1", because it had been saved before the other keys were painted. Two further pictures differ on purpose: a second window lies elsewhere, because on Linux the test server chooses its place and here the desk's rules do. For those only the eye was left, and the report of the test says so.

### What the quotient of 1.044 says

`sqlite3` ran as a service and in a Linux guest on the same laptop, in turn, five pairs of rounds with 20 runs each. One clock measured both sides, Glimmung's, from outside of the guest. One run took 34 to 37 ms on either side.

It does not follow that a service is 4 % slower. The five rounds of the service lie 8 % apart from each other, and the middle difference is about half of that. There is also a limit in the measurement itself: a round of the guest begins and ends with a word on its console, and by the guest's own clock its rounds were 11 to 26 ms longer than by ours, out of about 690. With that clock the middle quotient would be 1.01. All five quotients are above 1, which would happen by chance once in 16 times if both sides were equal. So there may be a small difference, and this measurement cannot say what it consists of. One part can be excluded: 377 calls at 97 ns are 0.1 % of a run.

The comparison has a narrow subject. It is one program that calculates and sorts in memory, with about eleven calls in a millisecond. Programs that ask more often, or that wait for a disk or a network, were not compared. Nor was Linux without a monitor around it: a guest pays for a second set of page tables, while a service pays for the way of each call, for copying the program at each start, and for messages.

## 6. Mistakes

**A structure that grew.** The library saves the program's registers in a fixed order, and a C structure describes it. The new entry saves one more value, the old stack pointer, so the structure became 8 bytes longer. An older function made the first stack of a new thread by going back one structure from its end. The new thread then began with a stack pointer 8 bytes too low. Compiled code relies on a multiple of 16 at certain points, and the first instruction that needs it, `movaps`, ended the program with a general protection fault.

The five new programs use the new way and noticed nothing. The browser on the laptop had been linked earlier and noticed nothing. The next browser to be linked would have failed at its first thread. The older test `threads` finds it at once. The rule "nothing broken" had named this test, and it was run only after the change had been merged, because the new programs worked. A rule that is written down protects only when its test is run before the merge.

**An answer that was a wake-up.** A thread of the Linux program wakes the service's first thread when there is something to send. The first thread can be in the middle of asking the kernel for something. The kernel's wait then returned 0, meaning "somebody woke you", and the code read it as "refused". It appeared once, when the window was given another size.

**A page that never started its program.** Each service has a page in the desk. The page of these programs sent its question as a line of JavaScript into the service, but a service in C runs none. All tests until then had started the program from outside, by the same call, and passed. A check that opened the page itself found it on the first try.

**A test that would have disturbed the person.** The test for the window placed it on the screen by itself. The call for that replaces the list of all windows, so on the laptop it would have taken away what was open. That was found by reading, before it was sent.

## 7. What holds elsewhere

- **On other kernels.** Any kernel that can change the registers of a caller can send system calls back into the program. What it needs is a border by address and a stack for each thread.
- **For whoever stands in for a system.** The list of calls is the smaller part. Record it, then run real programs, and expect the rest in what they take for granted: writable arguments, the 128 bytes, an answer that needs no stack.
- **For tests.** Compare with the original where the original can be run. A checksum or a count of differing points ends the discussion, also when the answer is unwelcome.
- **Only here.** The 97 ns belong to this processor and this kernel, and the numbers from the simulator say nothing about the laptop's speed.

## 8. Open questions

- How does the window behave in a person's hands: fingers, keys, and tiles of changing size?
- Is there a real difference in speed for `sqlite3`, and where? That would need longer rounds, more pairs, and the service's own count for every run. And how do programs compare that make many calls?
- Programs with glibc, the C library of most distributions, need no other design; the browser is one. None has been tried unchanged.
- A folder of the memory card for such programs, and copy and paste between windows, are not there.

## Where it is in the repository

- The guide with the rules and results: `ttmp/2026/12/26/F12-LINUX-APPS--…/design-doc/`; the diary with all errors beside it, in `reference/`.
- The library: `book/kern/devloop/user/linux/`; loader, server and window: `book/kern/devloop/user/linuxapp/`.
- The script that makes a service from a distribution's files: `book/kern/devloop/host/linuxpack.mjs`. Packages are not in the repository, only their names, versions and checksums.
- The run on the laptop: `notes/hw-runs/2026-12-26-cycle50-linux-programs-as-services.txt`.

## Related

- [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]]
- [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]]
- [[PROJECT REPORT - F12-OS - What a compiled file from a stranger may do]]
