---
title: "F12-OS: What a graphics driver asks for when its memory is already there"
aliases:
  - F12-OPENGL report
  - Mesa's OpenGL driver without Unix
  - OpenGL as a program of a small kernel
tags:
  - project
  - operating-systems
  - graphics
  - opengl
  - mesa
  - testing
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a graphics driver asks for when its memory is already there

Glimmung is a small kernel for the Framework Laptop 12, written to explain the laptop's hardware. Its 3D engine draws rectangles, pictures and films through a driver of our own. The goal of this work is OpenGL: scenes with depth, corners that a program calculates, and shaders in GLSL, drawn in a window of the desk. OpenGL is far too large to write again. The free implementation for this chip is Mesa with its driver *iris*, and it is written for Linux.

Before anything was built, one measurement was made. An unchanged Mesa drew one triangle while a program of ours answered in the place of Linux's graphics driver. Mesa sent 125 requests. Two of them handed over work.

This report explains what the other 123 are for, why nearly all of them disappear when the driver gets its memory once at the start, and how it was checked that the changed driver still writes the same commands. The result is one object file that contains OpenGL ES 3.0 and no system call. For a triangle it asks the kernel two things.

> [!summary]
> - On Linux, 116 requests come before the end of one triangle, in the test that both drivers can run. The driver without Unix needs 2: "give this list to the engine" and "is it done?".
> - The requests about memory exist because Linux decides where memory lies and who may see it. With one fixed range of addresses that is known at the start, a buffer is a number and an address, and the kernel hears nothing of it.
> - A small kernel does not flush caches for a driver, so the driver has to. A forgotten flush is a mistake that appears rarely on hardware. A test with two copies of the memory finds each one at once: it reported 20,168 pages, from one wrong line.
> - "The same commands" was checked with Mesa's own reader of command lists, field by field, for 3,528 commands. Every difference has a name.
> - One harmless-looking register, which any program may write, would have broken the pictures of every *other* program. No test of ours would have found it. A person who read the source did.

**Status.** All of this was measured on a development computer, without any graphics device. No list of this driver has been drawn by the laptop's engine yet. That is the next step. The code is in a private repository, and short excerpts are shown here.

## 1. What lies between a call and a point

A program with OpenGL describes a scene by calls. For one box of the test scene it calls three functions for each picture:

```c
glUniformMatrix4fv(one, 1, 0, m);                         /* where the box is and how it is turned */
glUniform4f(tint, 1, 1, 1, 1);                            /* its colour */
glDrawElements(GL_TRIANGLES, 36, GL_UNSIGNED_SHORT, 0);   /* 12 triangles */
```

None of these lines reaches the graphics chip. The front part of Mesa remembers the 16 numbers of the matrix. At `glDrawElements` it finds out what has changed since the last drawing, and iris writes commands into memory: where the corners lie, which program calculates them, which one colours the points, how the depth is compared, and finally "draw 36 corners".

This piece of memory is called a *list* here (Mesa says *batch*). It grows with each drawing. When the picture is complete, the driver hands the whole list to the kernel, and the kernel gives it to the engine. For a picture with 201 drawings that is one list.

A list is full of addresses. The engine has an address space of its own, with a page table that the kernel writes. A list may name only addresses in this space, so the page table decides what a program can reach. This is the reason why a large foreign library may write lists at all: with a mistake in it the picture is wrong, or the engine stops, but the memory of other programs stays out of reach.

## 2. The 125 requests

Linux offers its graphics driver as a file. A program sends numbered requests to it with the system call `ioctl`. A library that is loaded before all others can take these calls away, answer them itself and write them down. Nothing then reaches a device. For one triangle an unchanged Mesa 26.3.2 asked this:

| What for | Requests | Examples |
|---|---|---|
| who are you | 34 | version, number of execution units, sizes of memory, what the kernel can do |
| memory | 55 | make a buffer, let the processor see it, change who may use it, give it back |
| contexts | 17 | make a place where the engine keeps a program's state |
| waiting | 14 | make an object that is set when a list is done, wait for it |
| work | **2** | take this list |
| not known to the stand-in | 3 | refused, and Mesa went on |

A count alone does not say what is necessary. For each group one has to ask *why* the driver needs an answer from outside.

**Who are you.** The answers are always the same on one computer. Our kernel runs on one kind of laptop, so the driver can carry the description of that chip. Mesa has a table with nearly everything in it, and the rest is a few numbers, such as how many execution units are switched on.

**Memory.** On Linux several programs share the graphics memory, buffers move, and one program can give a buffer to another. So each buffer is an object of the kernel. A program that gets one fixed piece of memory, visible to the processor and to the engine from the beginning, needs none of this.

**Contexts.** The engine keeps state from one list to the next, and Linux stores it for each program while another one draws. Our kernel writes this state anew for every list. The driver therefore has to say everything again each time. Mesa already has a function for it, because after a reset of the engine the state is lost too. Calling it after every list makes a list of the test scene 3 % longer.

**Waiting.** Lists are done in the order in which they were given. So a number for each list is enough, and "is number 17 done?" is the only question.

What remains is the work itself and this one question.

## 3. Moving a driver into 80 MiB

iris assumes a very large address space. An offset in a list has 32 bits, and the engine adds a base address to it. So the driver divides its space into zones of 4 GiB, one for each base: shaders in the first, tables in the second, state in the third, everything else above.

Our kernel gives each program 16 MiB at the address 4 GiB, and behind it pieces of up to 64 MiB that can also be windows. Nothing in the engine demands large zones. They were moved:

```text
 the engine's addresses            iris on Linux             iris here
 0                                 shaders
 4 GiB            16 MiB           tables                    shaders 4, tables 4, state 8 MiB
 4 GiB +  64 MiB  up to 64 MiB                               lists, corners, pictures, depth
 4 GiB + 128 MiB  up to 64 MiB                               the window
 8 GiB                             state
 12 GiB to 2^48                    everything else
```

The scene with 201 drawings in 640 × 400 points needs 16.3 MiB of this at most. The kernel did not have to change.

The first version of this change passed the test and was wrong. The test checked that each buffer lies in the memory that exists and that no two overlap. Both were true. But the *offsets* in the lists still counted from 4 GiB, while the base addresses now lay 4 and 8 MiB higher. Each table would have been looked for in the wrong place. A check of the buffers cannot see this, because it does not follow the pointers. Section 6 describes the check that does.

## 4. Eight questions instead of 256 names

Mesa also uses the C library, and with it Unix. The way to take that out was developed for Mesa's shader compiler and is described in [[PROJECT REPORT - F12-OS - What a compiler needs from the system below it]]: link the library with nothing below it, read the linker's list of open names, and decide for each name. The whole driver has 25,112 functions, about three times as many as the compiler alone, but only 256 open names instead of 251. Files, settings from the environment, threads and processes are refused, memory and time are replaced, and strings and mathematics are kept.

What the finished object still wants from the program around it fits into one structure:

```c
struct world {
    void *(*more)(unsigned long bytes);          /* memory for its own work */
    int (*thread)(void *base);                   /* sets the thread pointer, once */
    unsigned long long (*now)(void);             /* a clock */
    void (*say)(const char *text, unsigned long length);          /* the log */
    void (*written)(const void *at, unsigned long bytes);         /* the caches, section 5 */
    void (*read)(const void *at, unsigned long bytes);
    const char *(*run)(unsigned list, unsigned ms, unsigned *number);    /* the engine */
    int (*done)(unsigned number, unsigned long long ns);
    /* and where the two pieces of memory lie */
};
```

```mermaid
flowchart TD
    P[a program: glDrawElements and others] --> M
    subgraph O[one object, without a system call]
        M[Mesa: OpenGL, compiler, iris] --> K[kernel.c: buffers, lists, waiting]
        M --> S[screen.c: who the chip is, what is switched off]
        M --> N[nounix.c: memory, the end, one thread]
    end
    K -->|run, done| E[our kernel, or a stand-in]
    K -->|written, read| C[the processor's caches]
    N -->|more, thread, now, say| E
```

No file of Mesa was copied. On Linux, iris reaches the graphics driver by a structure with ten functions, and Mesa has two versions of it, for two drivers of Linux. Ours is a third version, in 292 lines. It defines every function that the files of the other two define, so the linker has no reason to take them. Only things that are private inside iris needed a patch: 152 lines more and 109 fewer in 18 files.

The result, for the same scenes with the whole of Mesa 26.3.3 on Linux and with this object:

| Requests to a kernel | A triangle, Linux | ours | 60 pictures of 201 drawings, Linux | ours |
|---|---|---|---|---|
| who are you | 34 | 0 | 34 | 0 |
| memory | 52 | 0 | 65 | 0 |
| contexts | 14 | 0 | 14 | 0 |
| waiting | 11 | 1 | 249 | 61 |
| work | 2 | 1 | 62 | 61 |
| unknown | 3 | 0 | 3 | 0 |
| **together** | **116** | **2** | **427** | **122** |

(The number 125 of section 2 belongs to another program and a slightly older Mesa. That program also read its picture back.)

One should not conclude that Linux is wasteful. Most requests come once, at the start. Those that come with each picture are cheap, and they buy things that this driver does not have: several programs at one engine, buffers that are shared between programs, and more memory than 80 MiB.

## 5. The flush that nobody sees missing

One thing became *more* work. The processor writes corners and lists into its caches, and the engine reads memory. On this chip both share the last cache, and Linux relies on it. Our kernel does not yet. So a program has to write its changes back with the instruction `clflush`, which needs no privilege, for each line of 64 bytes, before it hands over a list.

A forgotten flush is an unpleasant kind of mistake. Usually the cache has written the line back by itself long before, and the picture is right. Once in many pictures the line is still in the cache, and the engine reads an old corner. A test that looks at pictures can run for an hour and prove nothing.

So the stand-in for our kernel has the memory twice:

```text
   the driver writes ──► the processor's copy
                              │ written(from, bytes): copies whole lines of 64 bytes
                              ▼
   run(list):  equal? ◄── the engine's copy
```

Only the call `written` copies from the first to the second. Before each list both copies are compared completely. A page that differs is a flush that is missing, reported with its address, at the first list after the mistake, every time.

The first run with a triangle reported 2 pages. With three pictures of the boxes it was 89, and with sixty 20,168. Two pages were harmless: a note that Mesa writes about itself, and a list that is never sent. Nearly all the others came from one line of the patch. OpenGL lets a program open a part of a buffer and later say "I have filled these bytes". Our patch took these bytes as counted from the beginning of the buffer. Mesa counts them from the beginning of the *opened part*. As long as a part begins at 0, both are the same, and that is why the triangle did not show the mistake.

After the correction there is no such page, over 1, 4 and 61 lists, and also when both copies are filled with the byte A5h beforehand. The second condition matters: memory that is zero hides a missing write of a zero.

The measurement also says what the flushes cost. A picture of the scene changes 66 KB in about 1,200 lines. On the laptop one line takes 17.6 ns, so this is about 21 µs for a picture.

## 6. Do the commands still say the same?

A driver that starts, runs and forgets no flush can still write nonsense. The proof has to compare its lists with those of a Mesa that nobody has changed in this way. The bytes cannot be compared, since every address is different.

Mesa contains a reader for lists. It knows each command of the chip, prints its fields by name, and follows the pointers to tables, shaders and pictures. The stand-ins on both sides write each list and all memory to a file. One program with this reader explains both files, and a second one compares the explanations. Two more precautions were needed:

- *Addresses* are compared as "an address". That alone would accept a pointer to the wrong place. So the reader also prints a checksum of the contents of each buffer and each picture that a pointer leads to. A pointer to wrong contents then shows as a difference.
- *A list that needs no explanation* must not count as equal. The comparison says how many commands it has seen.

For the triangle these were 137 commands, and for four lists of the scene 3,528, with 262,666 lines of explanation below them. The differences:

| Difference | Why |
|---|---|
| eight registers are not written, and two commands are missing that wait for one of them | section 7 |
| another number for the caches, everywhere | the driver flushes, section 5 |
| a smaller size for the pool of tables | the zones, section 3 |
| one jump at the beginning | our kernel expects the list in the first 16 MiB, and Mesa puts it behind them |

Nothing else, in any field, and no checksum.

The comparison has limits that belong to the result. The Mesa beside it had compression, pushed numbers and programs for 16 or 32 points switched off, and it had its memory moved in the same way as ours, because otherwise most commands differ for good reasons. In an earlier step the moved memory had been compared with the unchanged Mesa separately. And driver and reader come from the same authors, so a mistake that both share stays invisible. Only the engine can find that.

## 7. A register that any program may write

A program's list may write a few registers of the engine. Intel's manual has the table, and the engine ignores writes to all others. iris wrote nine. Four of them are not in the table, so on our kernel these writes would do nothing. Three concern compression, which is off. That left two.

One of the two is number 7008h. A bit in it says how the engine reads the place of a table: as bits 5 to 15 of an offset, or as bits 8 to 18. iris chooses the second form, because it allows a larger pool of tables. For this program that is correct. Every test in this report would have passed with it.

But a register belongs to the engine and not to the program. Our kernel writes the state in memory anew for each list and tells the engine not to load registers from it. As far as the sources say, the bit would have stayed. The next list may come from the desk itself, whose driver has never heard of this register and relies on the first form. Its tables would have been looked for in wrong places, without any error message, after the first picture with OpenGL and until the next reset.

The author of our own driver found this by reading iris, before anything had run. The driver now leaves the register alone and uses the first form, which Mesa supports as well. One register remains, and both drivers write the same value into it.

The rule that follows is stricter than the manual's table: a program may write a register if the hardware allows it *and* if every other program expects the same value. The first half protects memory. The second half protects pictures, and at present only the review of the drivers enforces it.

## 8. When a list has to be ended

A shader can contain a loop without an end. The kernel gives each list a time, and when it is over, it stops the list or resets this engine. What does the program hear?

OpenGL has a precise answer, and browsers use it. A program can ask `glGetGraphicsResetStatus`. After such an event it says once "a list of *yours* was the reason". The context is dead: all calls are accepted and nothing is drawn. The program makes a new context and its buffers again.

In the test the stand-in declares the second of the lists to be endless. The driver reports the reason once and then "nothing new", hands over nothing more, and a new context draws its two pictures. So the word of the kernel arrives at the program. Whether the engine can in fact be stopped in every such case is a question for the laptop.

## 9. What holds elsewhere

- *For a small system that wants a large driver*: count its requests by group and ask for each group why the answer has to come from outside. The number of kinds of requests, here 20, says much less than the reasons behind them.
- *For any driver whose device does not see the processor's caches*: keep two copies of the memory in the test and let only the flush copy. It turns a mistake that appears once in a thousand pictures into one that appears always.
- *For every comparison by reader*: add checksums of what the pointers lead to, and the number of things compared.
- *For Mesa on other systems*: iris can be used without a file, a thread or a system call. The border is a structure with ten functions, a few questions about the chip, and a few functions for waiting.
- *For this laptop only*: the zones, the registers and the number for the caches are for graphics of generation 12.

## 10. Open questions and next steps

- Does the engine draw these lists? First a list that only fills a picture, then the triangle, compared with points that the processor has calculated, and then the boxes. These runs need a person beside the laptop.
- Can the flushes go? The chip's table for caches suggests that the engine could see the processor's last cache. A test will write without a flush and look.
- How fast is it with 8 points at once and without the third-level cache? Nobody has measured it.
- Several programs at one engine: a window with OpenGL beside a film needs a waiting line in the kernel. Its design exists.

Related reports: [[PROJECT REPORT - F12-OS - What a compiler needs from the system below it]] for the same method with Mesa's compiler, and [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]] for what page tables of devices protect.
