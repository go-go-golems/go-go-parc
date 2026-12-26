---
title: "F12-OS: What a compiler needs from the system below it"
aliases:
  - F12-GLSL report
  - Mesa's shader compiler without Unix
  - A GLSL compiler as a service
tags:
  - project
  - operating-systems
  - compilers
  - graphics
  - mesa
  - testing
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a compiler needs from the system below it

Glimmung is a small kernel for the Framework Laptop 12, written to explain the laptop's hardware. Its 3D engine draws triangles, films and windows, with programs that were written in an assembler of our own or compiled on another computer. The aim of this work is that a person types a shader in GLSL on the laptop itself and sees it move. For that the laptop needs a compiler, and the free one for this chip is a part of Mesa.

This report covers the first part: the compiler was taken out of Mesa, shown to give the same bytes as the whole of Mesa, and then freed from everything that belongs to Unix. It now runs as a service inside the kernel's small world of services. The interesting question turned out to be what a compiler relies on. By its nature it reads a text and returns bytes, and needs neither files nor processes. In practice it had used a Unix process for three things that no list of system calls shows.

> [!summary]
> - "It compiles" proves nothing. The reference was the program that the *whole* of Mesa writes into memory for the engine, and 23 of 23 shaders have the same bytes and the same description.
> - The linker says what a library wants from its system. Of 178 names, 47 were real Unix, at 89 of 8,358 places. None of them lies on the way from a text to its bytes.
> - A process gives a program fresh memory, an end that is always possible, and a deep stack. A copy of all variables that is put back after each text replaces all of the first and makes the second one safe.
> - For a usual shader the service needs about a quarter of the processor's time of the version with one process for each text.
> - Two of the project's tests said "ok" while the thing under test was not running.

**Status.** The compiler is proven on two development computers, in a simulator and, since 26 December 2026, on the laptop itself: 23 of 23 shaders have the same bytes there. No program that it made has been drawn by the engine yet. The code is in a private repository, and short excerpts are shown here.

## 1. What comes out of a shader compiler

The execution units of a graphics chip run one small program for each point of a picture, or rather for 8 or 16 points at once. This is a complete one, which makes every point white:

```glsl
#version 330
out vec4 c;
void main() { c = vec4(1); }
```

For Intel's chips of the generation in this laptop it becomes five instructions of 16 bytes:

```text
00030061 7c054660 00000000 3f800000     mov(8)   g124 = 1.0      red
00030061 7d054660 00000000 3f800000     mov(8)   g125 = 1.0      green
00030061 7e054660 00000000 3f800000     mov(8)   g126 = 1.0      blue
00030061 7f054660 00000000 3f800000     mov(8)   g127 = 1.0      alpha
00030132 00000004 58007c24 00c40000     sendc(8) writes the colours, and ends
```

The bytes alone cannot be used. A thread of an execution unit begins with registers that the hardware has filled, and *which* values are there depends on bits that the driver sets: the weights of the corners, the depth of the point, its w. The compiler has assumed one arrangement. So the second half of its result is a description: at which byte the versions for 8 and for 16 points begin, the number of the first register behind the fixed part, how many bytes of parameters the driver has to push into registers, which optional values the program expects.

A mistake in the description has the same effect as one in the bytes. Every calculation starts with a wrong number, and the picture is noise. No error message appears anywhere.

## 2. Something to compare with

Mesa consists of libraries. A *front* reads GLSL and makes a tree called NIR; a *back*, here called brw, makes instructions from NIR. Between them stand the parts that belong to OpenGL, and those set the options of both. Whoever calls front and back directly has to set the same options. An option that is set differently gives a valid program that is a little different.

The first tool was therefore a comparison. A test program lets the whole of Mesa draw with a shader. Below Mesa stands an imitation of the kernel's graphics driver: it accepts the calls, writes down all command buffers, and sends nothing to a device. Those buffers contain the finished program, and also the commands in which Mesa tells the engine about it. A script finds both and compares them with the output of our program.

```mermaid
flowchart LR
    T[a text in GLSL] --> W[the whole of Mesa]
    T --> C[the compiler alone]
    W --> I[imitation of the driver: writes commands down]
    I --> P1[bytes, and the state in the commands]
    C --> P2[bytes, and the description]
    P1 --> E{the same?}
    P2 --> E
```

Early rounds disagreed for several shaders. Two reasons lay in the comparison: Mesa puts one more instruction behind the end, and two different commands can say where the parameters are. The third reason was real. In OpenGL the program for the corners of a triangle and the one for its points are linked together, and Mesa then moves work to the corners, since there are only three of them. An addition such as `uv.y + other[0].y` had moved. In our system no program runs for the corners, so this addition would have been missing from the picture. The compiler now treats each text as *separable*, which in OpenGL is the promise that the other side is not known.

After that, 23 of 23 shaders had identical bytes and identical descriptions. A comparison that never fails says little, so it was also run with one option changed on purpose. It reported a difference from byte 63 on.

## 3. The linker knows what a library wants

The first design ran this program as a Linux program, on a layer that answers Linux's system calls inside our system. It would have worked: while it compiles one shader the program uses 17 kinds of calls, and the layer has an answer to all of them. The project has another rule for the software of others, however. Unix is taken out first, and a layer that imitates it is the last resort.

How much there is to take out can be found without reading a million lines. The parts of Mesa that are reached from the entry point are linked together without any C library. The linker then lists each name that nobody has defined, and the object files say how often each is used:

| What the source calls | Names | Places | What became of it |
|---|---|---|---|
| files | 15 | 30 | dropped |
| settings from the environment | 5 | 14 | dropped |
| a graphics device | 2 | 9 | dropped |
| more threads, signals, priorities | 16 | 24 | dropped |
| processes, users, the system's log | 7 | 9 | dropped |
| the date | 2 | 3 | dropped |
| memory | 10 | 1,087 | replaced |
| the check of the stack at the end of a function | 1 | 2,683 | replaced |
| the end: `abort`, `exit`, exceptions | 12 | 289 | replaced |
| printing a letter, locks, the clock, `errno` and others | 19 | 519 | replaced |
| strings, sorting, mathematics, `printf` into memory | 89 | 3,691 | kept, from the C library musl |

The two ways of asking give different answers, and both are needed. The record of system calls shows what *one run* does. It was dominated by 463 calls of `mmap` and 406 of `munmap` for a single shader, which are simply memory. The linker shows what *any run could* ask for, including the branches that no test reaches.

"Dropped" means that the function exists and refuses, in a way that is legal on Unix as well: `open` fails, `getenv` finds nothing, no thread can be started. Each refusal also writes down its name once, and the service can be asked for this list. While Mesa compiles all 23 shaders there are six names in it: `getenv`, `regcomp`, `getpid`, `sched_getaffinity`, `sysconf` and `open`. They concern options for Mesa's developers, special settings for single games, and the number of processors. If a new version of Mesa asks for something else, either the linker or this list will say so.

The result is one relocatable object of 6.8 MB of instructions and 8.3 MB of tables, with four functions that can be called from outside. It contains no `syscall` instruction.

## 4. What the process had provided

With the names dealt with, the compiler could be called like a function. That is where the less visible part began, because a program that is started anew for each text relies on three properties of a process.

**Its memory is fresh.** Mesa keeps tables from one text to the next: the types of the language, its functions, the registers of the chip. Suppose a strange text leads Mesa to write one number to a wrong place in these tables. In a process this disappears at the end. In a service the *next* text, a correct one, gets a wrong program, and its author looks for a mistake that does not exist.

**It can always be ended.** Mesa calls `abort()` when it finds something impossible. A text can also need more memory than there is, or calculate for minutes.

**Its stack is large.** Linux gives 8 MiB. A program of our kernel has 256 KiB. The parser goes one level down for each bracket, and a text may have as many brackets as somebody likes to type.

The third is easy: the compiler gets a stack of 8 MiB of its own, and every request for memory looks at how much of it is left. The first two have one solution together.

```text
at the start:
    let Mesa make its tables
    copy = all variables + the used part of the heap        8.2 MB

for each text:
    mark this place
    compile
    (abort, no memory, too deep, too long:  jump to the mark, with a reason)
    put the copy back; clear the heap behind it
```

After each text the memory is the same as before it, to the last byte. The answer to a text can therefore not depend on what came before, except through things outside of this memory, and there are none left: no files, no environment, no other threads.

Jumping out of the middle of a large program is normally a mistake. Locks stay taken, lists are half linked, memory is never given back. Each of these is a fact in memory. Since all of the memory is put back afterwards, nobody ever meets the half-finished state. The restore is what makes the jump safe.

Two details matter in practice. First, the few variables of the layer itself, such as the reason for the jump, must not be put back; they are in a section of their own. Second, the heap grows with the most demanding text and would stay that large. After such a text the service returns the pages to the kernel, which gives them again, filled with zeros, when they are next touched. Without this the service kept 121 MiB after the greedy tests; with it, 39.

## 5. The measurement of the difference

Two versions exist, built from the same sources: the program for Linux, with a process for each text, and the service. Both ran in turns on one computer, 40 times for each shader. Others were working on that computer, so the comparison uses the processor's time and not the clock.

| ms of the processor for one text | A process for each | The service |
|---|---|---|
| a mix of two colours | 13.1 | 2.9 |
| moving waves | 14.6 | 3.7 |
| veins of a leaf | 32.4 | 14.5 |
| a loop with up to 96 steps through a volume, 47 KB of instructions | 111.5 | 73.5 |

For small texts the process costs about 10 ms, which is mostly Mesa making its tables again. For the largest text the gap is 38 ms, and the reason for all of it is not known.

In a simulator with the real kernel the time from the question to the answer is between 1.9 and 11.6 ms for 21 of the 23 shaders, and 24 and 58 ms for the two largest. For "moving waves", putting back the memory, the message and its answer take 1.5 ms together. The goal of the project is a picture within one second after the last key.

## 6. Testing that nothing is left behind

The central claim is negative: no text leaves a trace. It was tested by trying to leave one. There are 31 bad texts for the test on the development computer, and 29 of them are also sent to the real kernel. Twenty have ordinary mistakes or ask for things that do not exist here. Others are extreme: nothing at all, 40,000 brackets, 3,000 nested conditions, a chain of functions that amounts to sixteen million calls, loops that never end. On the development computer they come in random order. After each of them a randomly chosen good shader is compiled, and its bytes have to be right.

| Rule, on the real kernel in a simulator | Result |
|---|---|
| the bytes of the whole of Mesa | 23 of 23 |
| the middle of the runs below 100 ms, for the largest text below 300 ms | met: at most 58 ms |
| less than 1 MiB of memory lost after 200 texts | 196 KiB |
| after each bad text the next good one is right | met |
| the memory that a text finds at the end is as large as at the start | 8,225,200 bytes both times |

The chain of sixteen million calls is the most instructive one. As a program for Linux it used 2 GB, took 3.8 seconds, and then wrote to address 0. In the service the limit of 96 MiB is reached after about 90 ms, the function that gives memory does not return, and the answer is a sentence: "this text needs more memory than the compiler has".

## 7. Three mistakes worth keeping

**The service that jumped to address 0.** It had passed every test on the development computer, and its first start on the kernel ended with a jump to 0. The search began with the differences between the two systems. Memory arrives at its first touch in one and not in the other. Thread variables are found by different means. Addresses lie elsewhere. None of these was the reason. A structure that the service hands to the compiler had lost one field. A test job that was still waiting for its turn then linked the new service with the *old* compiler object, which looked for a function pointer 8 bytes too far. The size of the file gave it away: 48 bytes less than the correct one.

What follows from it: a structure that crosses the border between two separately built objects should carry its own size, and the receiver should check it. A job in a queue reads its files when it starts, and not when it was ordered.

**The tests that could not fail.** In that same run, with no service running, two rules were reported as met. One was "shaders that were too slow: none", the other "24 KiB less memory after 200 runs". Both statements were true. They were statements about the empty set. A rule of the form "no x is bad" needs a second half: "and there were n of them".

**A comparison across two computers.** The claim that the service is faster had first been written down from two numbers, one from each version, measured on *different* computers. It happened to be right. Section 5 has the measurement that was missing.

## 8. A loop without an end

A person who types a shader will sooner or later type `while (true)`. The language allows it. The engine would work on it until somebody resets the chip, and whether a reset helps in this state has not been tried on this laptop.

The compiler therefore adds a way out to each loop whose number of turns it cannot determine. All such loops of a program share one counter, since with a counter for each, three nested loops could still reach the third power of the limit. When the limit is passed, the loops are left and the point becomes magenta, so that a person sees where it happened. The limit is chosen so that one filling of all execution units needs at most 37 ms by calculation. Loops that can be counted stay untouched: 22 of the 23 shaders keep the same bytes with the guard as without it.

None of this has met the engine yet. The first program that depends on the guard will run only while somebody sits beside the laptop.

## 9. What holds elsewhere

- *For any library that is brought to a small system*: link it with nothing and read the list of open names. It is complete, it takes minutes, and it is usually much shorter than expected.
- *For any large program that is called as a function*: if its whole memory can be copied and put back, neither its leaks nor its aborts matter. The price is the size of its state, here 8.2 MB for each call.
- *For Mesa on other systems*: front, NIR and brw can be used without a device, a file or a thread. What has to be reproduced are the options that the OpenGL parts set.
- *For this laptop only*: the chip's number and revision, and so the exact bytes. For another chip the same sources give other instructions.

## 10. Open questions and next steps

- Answered on 26 December 2026: the compiler gives the same bytes on the laptop, for 23 of 23 shaders. From the question to the answer it takes there between 1.6 and 6.6 ms for 20 of them, and 42 ms for the largest (the middle of ten runs; the slowest of these ten was 71 ms). After 200 runs the service had 12 KiB less than before, and each of 29 wrong or greedy texts got an answer without ending it.
- Are the pictures right? The imitation of the engine in the simulator does not know most of the instructions that Mesa uses. The laptop's points will be compared with points calculated in JavaScript.
- Does the engine leave a loop by the guard, and can the chip be reset if it does not?
- Then the page: a text on one side, the moving picture on the other, and each error at its line.

Related reports: [[PROJECT REPORT - F12-OS - What a finished Linux program relies on without asking]] for the layer that was not needed here, and [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]].
