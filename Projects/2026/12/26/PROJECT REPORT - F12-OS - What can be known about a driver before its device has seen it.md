---
title: "F12-OS: What can be known about a driver before its device has seen it"
aliases:
  - F12-OPENGL report 2
  - Mesa's OpenGL as a service of a small kernel
  - A large library without Unix, and its lists without an engine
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

# What can be known about a driver before its device has seen it

> [!note] Written before the engine had seen a list
> Everything here was measured on a development computer, in a simulator, and on the laptop with its 3D engine left out. No picture in this report was drawn by that engine. The run took place later on the same day. Its first list drew nothing, for a reason that none of the checks below could find: [[PROJECT REPORT - F12-OS - When a device reads a table in another format]].

Glimmung is a small kernel for the Framework Laptop 12, written to explain the laptop's hardware. It now has a service with the name `gl`: Mesa's driver for OpenGL, about 28 MB that were written for Linux, running as an ordinary program of a system that has no files, no processes and no signals. It compiles shaders, writes command lists for the laptop's 3D engine and gives the kernel 60 pictures a second for a window. They are grey, because the engine is not asked to do anything.

That is on purpose. A wrong command list can stop a 3D engine, and in the worst case the laptop has to be switched off by hand. So the first run needs a person beside the laptop, and it should be used for the one question that only the engine can answer: does it draw what these lists say? Everything else can be settled earlier. This report is about how much "everything else" is:

- what a large library uses of Unix, and what stands in each place now;
- how one can say that a command list is right when nothing executes it;
- three mistakes that an *imitation* of the engine found, although it cannot judge these lists;
- a fourth one, in the claim itself, which was found while this report was written;
- a fifth one, which was found because of a question about one line of the log;
- a sixth one, which every run without an engine had hidden, because such an engine is infinitely fast.

An earlier report, [[PROJECT REPORT - F12-OS - What a graphics driver asks for when its memory is already there]], tells how the driver itself was changed: where its memory lies now, why it sends 2 requests for a triangle and not 116, and how forgotten cache flushes are found. This one begins where that one ends.

> [!summary]
> - Of 256 functions that the driver expects from outside, 94 now refuse, 57 were written again and 100 are kept, because they only calculate. In the test with 23 shaders, 14 of the 94 were asked for.
> - A list is accepted because it is equal to a list that is equal to a list that somebody has read. Each step of this chain is a different comparison, and each can only say "the same as".
> - An imitation that cannot judge the lists still tests everything around them. It found that the end of a list was reported as good when the kernel had stopped it by force.
> - Mesa's lists depend on how fast the engine is. Without an engine, each list is over at once, and nothing showed it. The first real run would have ended at its second triangle.
> - A test that asks "was there an error?" is passed by a list that never ended. "Was its end seen?" is a better question.

## 1. Four words

A **command list** is a piece of memory with commands for the 3D engine: where the corners of a scene lie, which program calculates them, how the points are coloured, "draw 36 corners". The driver writes it, the kernel hands it to the engine, and the engine works through it without the processor.

A **shader** is such a program for the engine. OpenGL gets it as text, in the language GLSL, and the driver contains the compiler.

A **driver** here is not a part of the kernel. It is a library inside of the program that draws. The kernel only decides which memory a list can reach, how long it may take, and who has the engine.

A **service** of Glimmung is a program that answers questions. Such a program can reach nothing but its own memory and a list of kernel calls that its first line names. For `gl` these are ten: four for the engine, six for windows.

```js
await services.gl.draw("boxes", "0,20,59", { dry: true })   // three pictures of a scene, nobody draws them
await services.gl.play("boxes")                             // the scene moves in a window
await services.gl.stop()
```

## 2. What a library takes from Unix without saying so

A library does not say what it needs. But a linker has to know. If one joins all parts of the library that can be reached from its entry points, and gives the linker no C library, it ends with a list of names that nobody has defined. For Mesa with this driver the list has 256 names. For each name the object files also say in how many places it is used.

The list is a complete answer to a question that a test cannot settle. A record of system calls shows what *one* run did. The linker shows what *any* run could ask for.

Each name got one of three answers:

| | Names | Places in the code | Why |
|---|---|---|---|
| it **refuses** | 94 | 335 | the thing does not exist here: files, settings, other processes, other threads |
| it is **written again** | 57 | 9,409 | the thing is needed, and Unix is only one way to have it: memory, the clock, the end of a program |
| it is **kept** | 100 | 5,520 | it was never Unix: comparing strings, sine, `printf` into memory. The code comes from musl, a small C library |

(Five names more than in the compiler alone make up the rest: a variable, a debugging function and three calls that prepare a lock.)

The numbers say something about how such a library is built. Six of ten *places* need something that a small amount of our own code can give. The 335 places that really are Unix are few, and nearly all of them are optional: a cache of compiled shaders on the disk, a file with settings for single games, a variable for developers.

### What a refusal is

A function that refuses exists and fails in a way that is legal on Unix, too. A program for Linux has to live with "there is no such file", so Mesa has a branch for it. One macro makes them all:

```c
#define NONE(name, type, r)                                  \
    type none_##name(void) __asm__(#name);                   \
    type none_##name(void) { return note(#name), (type)(r); }

NONE(getenv, char *, 0)            /* no such setting */
NONE(open, int, -1)                /* no such file */
NONE(pthread_create, int, EAGAIN)  /* no thread can be made now */
```

`note` writes the name down, once. So the service can be asked which things its library has wanted in vain. While it compiles 23 shaders and draws the test scenes, there are 14: `getenv`, `secure_getenv`, `regcomp`, `open`, `stat`, `fstat`, `ioctl`, `drmGetCap`, `drmFreeDevice`, `getpid`, `sched_getaffinity`, `pthread_getaffinity_np`, `pthread_self` and `sysconf`. If a new version of Mesa needs something else, the linker or this list will say so, and nobody has to find it in a crash.

### A refusal is not always neutral

On the laptop the same list has twelve names. That led to a question: what would each of them have been for, and does one of them hide something? A name does not answer that. What a refusal does depends on the caller. So a debugger stopped the program at each refusal and wrote down the argument and who had called. For eleven names the answer was reassuring. `getenv` is asked for about 135 names, all of them switches for developers or settings that a file could change. `drmGetCap` asks whether pictures can be handed to other programs as files. `ioctl` and `stat` look for counters inside of the engine. `sysconf` is asked how many processors there are, and is one of the few that answer: 1. The library believes in one processor, and that is what this service has.

The twelfth name was `regcomp`, which prepares a pattern for searching in text. The library contains a list of programs that need a setting of their own, mostly games, and some are named by a pattern. Shortened, the code is:

```c
if (regcomp(&pattern, its_name) == 0) {
    if (regexec(&pattern, our_name) == REG_NOMATCH)
        ignore = true;                     /* not meant for us: skip the entry */
} else
    warning("invalid pattern");            /* and go on */
```

The stand-in had answered 1, "this pattern is not understood". That is a legal answer. But look at what the second branch does not do: it does not skip the entry. So the settings for a painting program, two games and one engine for games were taken for ours. The log of the calls shows it twice. The library asked for the variable `force_glsl_extensions_warn` a second time, which it does just before it sets a value, and it asked eight times whether somebody wants to read a warning.

Nothing visible followed from it, because the only one of these settings that this driver knows is overwritten later. With the next version of the list it could have been another one. Now `regcomp` answers "understood", and `regexec` "does not fit". The stored numbers of all lists are the same as before.

The rule to take from it: *most callers read a failure as "there is none", but some read it as "go on without the check"*. A list of names says where to look. It does not replace looking.

### What was written again

**Memory.** `malloc` and its relatives are the largest group by far. The driver gets one piece of 96 MiB at the start. A request is rounded up to one of a few sizes, four between each power of two and the next. A piece that is given back waits in the list for its size, and the next request of that size takes it. There is no other bookkeeping. The scene with 201 drawings needs 11.7 MB of it.

**Threads.** Mesa compiles shaders beside the program, in a queue with threads of its own. The queue has a small interface: "do this job", "is it done?". Its replacement does the job at once, in the caller, and answers "yes" to the second question. All locks then have only one user, and taking a lock is a function that returns 0. The price is that the program waits while a shader is compiled: on the development computer 2.1 ms for the middle one of 23, and 78 ms for the largest.

**The end.** `abort` and `exit` end a process, and the kernel cleans up. Here they jump back to the place where the program has called the library, with a sentence that says why:

```text
gl_within(function, time limit):
    if the library has given up before:  return that reason
    remember this place
    call the function on the library's own stack of 8 MiB
    return "fine"

abort, exit, no memory left, too deep, too long:
    keep the reason, and jump to the remembered place
```

A jump out of the middle of a library leaves half-finished work behind. For the compiler alone, which has its own report, this was harmless: all of its memory is put back after each text. A driver has to keep its state from one picture to the next, so nothing can be put back, and whoever has jumped out once may never go in again. The service then answers every question with the reason, and somebody has to start it anew. This hard rule is only acceptable because a start is cheap. Without the engine, it takes 0.35 ms on the development computer from the first line to a finished driver.

**The start.** On Unix, code runs before `main` that nobody sees. Three pieces of it had to be done by hand. C++ has variables that need code for their first value; there is a table of these functions, and the start calls each. The compiler of C expects a pointer in one of the processor's registers, behind which each thread has its own variables. And Mesa's "current table of OpenGL functions" is such a variable with a first value: a table in which every function does nothing. Without it the first call before there is a context goes to address 0.

**The device.** The library asks which chip it runs on, by opening a file of the graphics driver. The linker can lead each call of a function to another function (`--wrap`). For 13 functions of Mesa it does so. Most of them answer from measured numbers of this laptop: the chip's number, its 64 execution units, the speed of its clock. The others switch off what is not wanted here, such as the cache of compiled shaders on the disk. No source file had to be changed for that. What Mesa concludes from the answers stays Mesa's own work.

**Work for the kernel.** Mesa's driver has a structure with ten functions between itself and the graphics drivers of Linux. A third version of it, for our kernel, has nearly nothing to do except "here is a list" and "is it done?".

**Memory of others.** A window is memory that the kernel has made. On Linux it would reach the driver as a file descriptor. Here it is three numbers: where the processor finds it, where the engine finds it, how large it is. The driver makes a texture of them, and the program draws into it like into any other.

```mermaid
flowchart TD
    A[a question to the service] --> G[gl.c: the service]
    G -->|gl_within| L
    subgraph L[the library, one object, no system call]
        M[Mesa: OpenGL, the compiler, the driver]
        M --> R[94 names that refuse and note it]
        M --> W[57 names written again: memory, one thread, the end]
        M --> C[100 names from musl that only calculate]
    end
    L -->|run, done| G
    G -->|ten calls| K[the kernel: engine and windows]
```

## 3. Dry, or with the engine

Suppose the service were finished and somebody asked it for a picture. Its list would be the first one from this driver that the engine has ever seen. If the engine stops, the reason could be Mesa, the changes to Mesa, the 57 replacements, the service, or the memory that the kernel has given to it. It would be a poor experiment.

So the service has two ways to begin. The way is chosen with the first drawing and stays until the service is started anew, because the driver remembers addresses of its memory in many places.

| | dry | with the engine |
|---|---|---|
| the memory that lists live in | 80 MiB of the program's own | the kernel's pool and a surface, seen by the engine |
| "run this list" | the answer is "yes, number 1", at once | goes to the kernel |
| "is number 1 done?" | "yes" | the kernel says |
| the compiler, the lists, the cache flushes | the same | the same |

Everything except the drawing can be tried this way at any time, on any computer. It also gives a precise meaning to the preparation: the lists that the engine will get on the laptop must be *these* lists.

## 4. Which list is right?

Nobody can look at 13,712 bytes and say that they are a correct picture of 201 boxes. And no program can say it either, except a complete engine. What can be said is that a list is *the same as* another one. A chain of such comparisons leads from a driver that millions of computers use to the list on the laptop.

```mermaid
flowchart LR
    A[Mesa as it is, on Linux] -->|1. read and compared field by field| B[Mesa, its memory moved]
    B -->|2. read and compared field by field| C[the library without Unix, on the development computer]
    C -->|3. one number for each list| D[the service, in the simulator]
    C -->|4. the same number, before the engine gets the list| E[the service, on the laptop]
```

**Steps 1 and 2: reading.** Mesa contains a reader for command lists. It prints the name of each command, all of its fields, and what its pointers lead to. Both drivers draw the same scene into files, the same reader explains both, and a program compares the explanations. Addresses count as equal, because each driver has its own places. To keep a pointer to a wrong place from slipping through, the reader also prints a checksum of what lies there. What remains are differences with a name: eight registers that are not written, two commands that belong to a compression that is switched off, another number for the caches, the size of one table. A person can read this list of differences, and has done so.

**Steps 3 and 4: one number.** On the laptop there is no reader, no second driver, and no one who compares 80,000 lines for each picture. But a second fact helps: the library is *deterministic*. The same calls lead to the same bytes at the same addresses of the engine, on any computer. No address of the program and no number of processors is written into a list. So it is enough to compare one number that is calculated from all bytes.

(The first version of this report also said "no clock", and "because nothing of the computer gets into it". That was wrong, and section 7 tells how it came out. It is true of the driver as it is now.)

```text
sum of a list:
    s = the place where it begins
    for each page of the pool that the driver has written:    shaders, tables, state
        s = mix(s, number of the page, its 4,096 bytes)
    for each piece of the list:                               the commands
        s = mix(s, its bytes)
```

For the smallest list, which only fills a picture of 64 × 64 points with one colour and has 1,336 bytes, the number is `ad3744f4edf194ed`. The development computer has printed it. The simulator calculated the same one. On the laptop the script passes it along with the order:

```js
await services.gl.draw("fill", "1", { sums: ["ad3744f4edf194ed"] })
```

The service writes the list, calculates the number itself, and only if both agree does it ask the kernel for the engine. With another number the engine gets nothing. So the first list on the engine cannot be one that nobody has seen, whatever else is wrong.

**What the number contains is a decision.** It is tempting to include all memory. But corners and the angles of the boxes change with each picture, and the engine writes its results into the same region. A number that contains them can be used exactly once. Without them, two runs whose second picture is number 1 or number 20 of the turning boxes have the *same* number there, `e6708ec987dd8e74`: the commands are equal, only the angles differ. This is right for the question "can this list stop the engine?" and not enough for "is this the right picture?". The program keeps two numbers, one with and one without this region, and says which one was compared.

In the simulator all 24 lists of the test had the numbers of the development computer. On the laptop, in the afternoon of 26 December and without the engine, they had them, too. There the driver starts in 0.5 ms, a shader takes 1.5 ms (the middle of 23; the longest 18.7), and a picture with 200 boxes 2.9 ms from the first call to the finished list with its number. The kernel took 60.2 pictures a second for the grey window. (The first version of this report said that the window *moved*, and the test said that the pictures were *seen*. The kernel counts a picture also when its window lies behind something else, so the number shows only that the pictures came in time. The test now asks for both. Its first answer on the laptop was no: the desk had taken the window's place on the screen away again with its next list of windows. Now the test window stands in a page that the desk shows.) Of 23 shaders, 21 became byte for byte what the separate compiler service makes of them. The two others were not waved through. One lacks a safeguard against endless loops that only the compiler service adds; compared with that service's output *without* its safeguard it is equal. The other contains the address of its constants, eight bytes, which the compiler alone cannot know.

## 5. The comparison that had not been made

While writing the last section I wanted to say that Mesa's reader had explained every list whose number goes to the laptop. The script says so in its first lines, and I had reported it. Before writing it here I looked at which scenes the comparison of step 2 contains.

It had four: the fill, one triangle, the twelve triangles, and the boxes. The test on the laptop has two more: a picture that is copied into another one, which is a test for the caches, and the boxes in a window. For these the development computer had printed numbers, the simulator had calculated the same numbers, and nobody had ever read the lists. All checks were green. They said, correctly, "the same as on the development computer". Nobody had asked what the list on the development computer was the same *as*.

The gap was closed on the same day. Mesa on Linux now draws both scenes, too, into pictures that do not belong to OpenGL, as a window's do not.

| Lists | Compared with | Commands | What differs |
|---|---|---|---|
| the copies, 3 | Mesa with its memory moved | 264 | what was known: registers, the number for the caches, one size |
| the same, with another number for the caches | ours before | 240 | this number, in 6 places |
| the window, 61 | Mesa with its memory moved | 60,114 | what was known |

One result had to be looked at more closely. In three of the 61 lists, the reader said "there is no memory" where ours had some. These were 3 lines of 5 million, and they looked like a pointer to nowhere. The reader prints eight entries of each table of pictures, because a list does not say how long such a table is. The shader in question reads one entry, and the strange pointer stood in the next. It led to a piece of 256 lines of 1,024 bytes, and exactly this piece appears in the first list. From there the pattern on the boxes had been sent to the engine. Mesa had since given the memory back, and our driver had not. So the entry was a leftover that nobody reads.

All 67 lists are right in the sense of step 2, and their numbers are the ones that the script already had.

The number was never wrong. The sentence about it was. A checksum passes on whatever is known about the first list, and if that is nothing, it passes on nothing, without a sign.

## 6. Three mistakes that an ignorant engine found

One part was still untested: the branch "with the engine". Its first use would have been on the laptop. But there is a kernel for the simulator whose 3D engine is a program in C. It was written for our own simple driver and knows the commands that this one uses. Mesa's lists use others, so it cannot say whether they are right.

It turned out that it does not have to. The way of a list leads from the service through a kernel call, a queue, an engine that works for some time, and back with an answer. All of this is the same, whatever the list says.

### Every call had a wrong name

The first attempt ended with one line:

```text
STOP at fill: … Error: graphics.open: there is no service with this name
```

In JavaScript one writes `graphics.open()` on this system. But that is the name of a driver in JavaScript. The kernel's own name for the engines is `engines`. Four calls had the wrong name, in a program that had passed each test, because it never uses them when it runs dry.

### A list that was stopped by force counted as good

The second attempt went further and printed this:

```text
ok   errors 0, fault 0, cut ''
     … each picture with its waits: [1002461] us
NOT  … 4096 of 4096 points are not 51, 102, 153, 204
NOT  1 resets …
```

The wrong points were expected, since this engine draws nothing for Mesa. The other two lines contradict each other. The driver says that all is well, and the kernel says that it had to reset the engine. Both are honest. The time explains it: 1.002 s for a picture that takes 4 ms there now.

The driver had called `glFinish`, which means "wait until everything is drawn", without a limit. My function under it turned "without a limit" into one question to the kernel that waits for at most 1,000 ms. The kernel, for its part, stops a list after 1,000 ms. The two clocks began nearly at the same moment:

```text
time    the driver                              the kernel
0       here is a list                          gives it to the engine
0 +     is it done? I wait 1,000 ms
1,000   the wait is over: "not yet"
        the driver leaves glFinish and
        reports what it knows: no error
1,000.1                                         the list has had its time: stop it
1,021                                           the engine is reset, "this list was cut off"
        nobody asks any more
```

On the laptop, the points would have been wrong and the driver would have reported no error. So the search would have begun with the colours, while the engine had in fact been stopped. Only the count of resets, for which the script asks the kernel afterwards, would have led to the reason.

There are two repairs, and the second is the more important one. The function now asks again until the list is done or stopped, if the driver wants to wait without a limit. And the test no longer asks whether there was an error. It asks whether the *end* of each list was seen. An absence of errors is what one also gets when nothing has happened.

The test on the development computer has a case for a stopped list, and it had passed. There, the stand-in for the kernel stops a list at once. Only a kernel in which time passes could show the mistake.

### The third one

When the service gave no list at all, the script on the development computer ended with an error of its own instead of a sentence. It was small, but it would have left the person at the laptop without an explanation.

### Why the imitation stopped the list

That a list hung was itself luck. The imitation keeps a copy of memory as an engine would see it, and it updates this copy when *the kernel* flushes the caches. Mesa's driver flushes by itself, with an instruction that needs no privilege, and the imitation does not notice. So it read zeros. Zero is a command. It means "do nothing, go on". The engine in C went on through nothing until the kernel stopped it.

I had not planned a test for a list without an end in this place. It is now a fixed part of the preparation, together with its opposite. The service can be told to replace the list, after its number has been compared, by one with a single command, "end":

```js
await services.gl.draw("fill", "1", { sums: ["ad3744f4edf194ed"], empty: true })
```

With empty lists the ordinary way is complete. In the simulator 606 pictures went through a window in 10 seconds, each with a list that began and ended, and 2,100 rounds of the test for the caches ran, which correctly said that nothing had been copied. On the laptop the empty list will be the first step, before any command of Mesa's. If that step fails, Mesa is not the reason.

## 7. An engine that was always ready

The rule "a list goes to the engine only with a known number" had been tested on three computers. Then a second program was put beside the window in the simulator, to see how the kernel lets two programs take turns at one engine. The window stopped after seven pictures:

```text
gl: the list was refused: this is not the list that was expected
```

It was the same scene, drawn by the same program with the same calls. Only one thing was new: the imitated engine was busy with the other program, so the lists of the window took longer.

### What a driver does while the engine works

A driver does not wait for the engine if it can avoid it. While the engine draws one picture, the processor writes the list for the next. For this, the driver must not touch memory that the engine still reads. So when it needs a buffer, it looks into its store of buffers that were given up earlier, and asks a question about the first one that fits:

```c
if (iris_bo_busy(cur))        /* is a list that uses it still under way? */
    return NULL;              /* then make a fresh one */
```

*(Mesa 26.3.3, `iris_bufmgr.c`, line 1072, shortened.)* If the last list is over, the buffer is taken again, at its old address. If not, there is a fresh one at another address. The address of a buffer stands in the list. So the next list has other bytes, and another number.

A second place looks at the clock. Buffers that nobody has wanted for two seconds are given back. A slow engine, or a person who pauses, leads to another store and again to other addresses.

Neither of the two is a mistake. All of these lists are right, they draw the same picture, and on Linux nobody compares their bytes. What was wrong is the sentence "the same calls lead to the same bytes".

### Why three computers had agreed

On the development computer, in the simulator and on the laptop, these tests had run without an engine. There a list is over in the moment in which it is given. The question "is it still under way?" was asked thousands of times, and the answer was always no. A path that needs the other answer had never been taken, in any test, on any computer. That the three agreed proved nothing about it, since they all had the same engine: none, and therefore an infinitely fast one.

The imitated engine does take its time. But it had been given the lists with the single command "end", and they were over before the driver asked.

### An engine with a time of its own

The stand-in on the development computer now has a clock that it moves by itself. A list takes a given time, or a time by chance. Whoever waits for it moves the clock on, and whoever only asks before that hears "not yet". Nothing sleeps, so an engine that needs 2.5 seconds for each list can be tested in a moment. Ten scenes were drawn with eight engines, and each list was compared with that of the infinitely fast one:

| A list takes | lists of the twelve triangles that differ |
|---|---:|
| 0 | 0 of 12 |
| 0.3 ms, as on a real engine | 11, from the second on |
| 6, 40, 300 ms or 2.5 s | 11 |
| by chance, up to 20 ms or up to 3 s | 11 |

Over all scenes 2,250 lists differed. The first run on the laptop, with somebody waiting beside the power button, would have ended at the second triangle. The engine would have got nothing, and the message would have named a wrong list where no list was wrong.

### The repair

There were two ways. One could accept more than one number for each list. But then the numbers of all histories have to be known in advance, and their number has no limit. The other way is to take the engine's speed out of the driver's decisions, and it was possible at two places. The driver now waits for each list right after it has given it. It loses the time in which it could prepare the next picture: here that is 0.2 of 16.7 milliseconds. And the age of a buffer is counted in lists instead of seconds.

After that, none of 1,712 lists differed in the same 80 runs, and none was missing. The numbers from before are all still valid, so the comparison with the unchanged driver did not have to be made again.

The word "missing" is in this sentence for a reason. The first run after the repair printed "0 others" in every line, and in its last line "3". Three runs had ended early, and lists that are not there do not differ. The reason was harmless, a limit of time in the test program. But the lines alone would have looked perfect.

## 8. A judge that is ready before the picture

The first pictures of the engine will need a judgement, and a judgement that is thought up after looking at the result tends to fit the result. So it was fixed before.

![The test scene, pictures 0, 20 and 59, calculated by the processor with Mesa's llvmpipe. The laptop's engine has not drawn it yet.](_assets/f12-opengl-boxes.png)

For twelve triangles, a program calculates with fractions, without any rounding, which points belong to each. The rule there is 0 points too many and 0 too few.

For the scene with the boxes that is not possible, since OpenGL leaves some freedom along edges. Instead three drivers that calculate with the processor drew the same pictures: two versions of one, and another one that shares no drawing code with them. The two kinds differ visibly in 2,266 to 2,424 of 256,000 points. The engine may differ in one and a half times as many.

Then the rule itself was tested, with pictures that were damaged on purpose. A shift by one point changes 156,539 points. Exchanged colours change 57,698. Both are seen easily. But the mistake that is most likely here is another one, a forgotten flush, and it leaves old content in blocks of 64 bytes. One such block in every hundred makes 2,560 wrong points, and the rule would have let that pass.

In the layout of these pictures, 64 bytes are a square of 4 × 4 points. The three correct drivers differ from each other along edges and in single points, and *nowhere* in a whole square. So a second rule was added: no square may differ in all of its 16 points. With it, three damaged squares among 16,000 are enough.

A judge should be tried on the mistakes that one expects, before it is believed about the ones that one does not.

## 9. What holds elsewhere

- *For everyone who takes a library out of its system*: let the linker make the list of what is missing. Decide for each name between refusing, writing again and keeping. Let every refusal write its name down.
- *For every stand-in*: "it failed" is an answer, and somebody acts on it. Read each caller once.
- *For libraries that keep a state*: jumping out of `abort` is possible, but the library cannot be used afterwards. Make its start fast, and the rule costs little.
- *For generated commands of any kind*, whether for a graphics chip, a printer or a database: if the generator is deterministic, a careful comparison needs to be made only once, and a checksum carries its result to other places. Write beside each checksum what it was compared with. And test the "if": time, and the answer to every question about time, are inputs, too.
- *For every imitation of a device*: one that answers at once hides all that a program does while it waits. Give the imitation a clock that it moves by itself. Then slow, late and irregular devices cost nothing to test.
- *For timeouts*: two limits of the same length that begin at the same moment are a mistake. One of them has to be the shorter one, on purpose, or the longer one has to ask again.
- *For tests*: an imitation is of use for what lies around the thing that it cannot imitate. And each check needs a case in which it fails: "0 points of the screen are wrong" was also the answer when nothing had been compared.
- *For this laptop only*: the numbers of the chip, the layout of the pictures, and the 64 bytes of a line in this combination.

## 10. What is open

- Whether the engine draws these lists. (Answered since: after one correction it does, see the note at the beginning.) The run is prepared in this order: an empty list, a filled picture that nobody sees, the twelve triangles, the boxes, the test for the caches, ten seconds in a window. After each step the desk's own pictures are checked, because the engine is shared.
- Whether a list depends on time in yet another way. The library still asks for the time, 23 times for the smallest list. Such a list would be refused, which is safe, and a nuisance.
- Reader and driver come from the same authors. A mistake that both share is invisible in every comparison of this report.
- The library contains drivers' code for seven generations of chips and uses one. Nobody has yet tried how much of its 28 MB can go.
- A page on which a person types a shader for turning boxes exists since the evening of 26 December, with lists that were compared in the same way. Its pictures wait for the engine, too.

Related reports: [[PROJECT REPORT - F12-OS - What a graphics driver asks for when its memory is already there]], [[PROJECT REPORT - F12-OS - What a compiler needs from the system below it]], [[PROJECT REPORT - F12-OS - What is left of a language when nothing answers its system calls]].
