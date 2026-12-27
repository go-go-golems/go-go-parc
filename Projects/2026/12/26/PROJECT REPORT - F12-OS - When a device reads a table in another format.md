---
title: "F12-OS: When a device reads a table in another format"
aliases:
  - F12-OPENGL report 3
  - The first evening of a graphics driver on its engine
  - Zero of 4,096 points, and no error
tags:
  - project
  - operating-systems
  - graphics
  - opengl
  - mesa
  - debugging
status: complete
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a device reads a table in another format

Glimmung is a small kernel for the Framework Laptop 12. Mesa's driver for OpenGL runs on it as an ordinary program: it compiles shaders and writes command lists for the laptop's 3D engine. Two earlier reports describe how the driver was taken out of Linux ([[PROJECT REPORT - F12-OS - What a graphics driver asks for when its memory is already there]]) and how its lists were checked without an engine ([[PROJECT REPORT - F12-OS - What can be known about a driver before its device has seen it]]). This one tells what happened when the engine got them.

The first list should fill 4,096 points, and it filled none. An hour later all were right. Then a scene of turning boxes took 44.7 ms for one picture, and in the end 0.86 ms. In neither case did anything report an error. The report explains both faults down to the bit, and it explains the method by which each was found. The method is the part that can be used elsewhere.

> [!summary]
> - One bit of a register chooses the *format* of a table: entries of 16 or of 32 bits. The driver had been changed to work without that bit, and the format had been overlooked. The engine then read half of an entry.
> - The driver, the tool that reads its lists and the model of the engine all followed one person's reading of the manual. A comparison between them could not find a mistake in that reading.
> - After two wrong ideas the search was changed: a script put one group of commands at a time into a list that worked. One group of 20 was enough to break it.
> - All threads of the engine read the same 64 bytes of memory, past the third level of the cache. Allowing that level for data that is only read made one picture 52 times as fast.

## 1. What has to be right for one point

A 3D engine executes a **list** of commands. For a filled rectangle the list says where the corners lie, which program calculates the colour of a point, and which memory holds the picture. The program itself knows no address. It writes to "picture 0", and three pieces of data turn the 0 into an address:

```mermaid
flowchart LR
  L["list: pointer to a table"] --> T["binding table: entry 0"]
  T --> D["description: address, width, height, format"]
  D --> P["the picture"]
```

The **binding table** is a list of places, one for each picture that the program uses. The **description** has 64 bytes. None of this is checked by the engine. If the pointer or an entry is wrong, it reads 64 other bytes and takes them for a description.

In the first list of the driver, the one entry of the table was `003F0080`. That is the distance of the description from a base address, and the description did lie there. A tool from Mesa had printed the whole list with this table in it, and a person had read it.

## 2. A change with a good reason

Mesa sets bit 10 of the register 7008h at the beginning of its lists. In Intel's documentation the bit has the name "HW Binding Table Alignment" (Tiger Lake manual, volume 2c, page 1098). The register keeps its value after the list. On Linux that does no harm, because each program has a context of its own, which the engine saves and loads. This kernel had no such saving at that time. The next program, with tables made in the usual way, would have been read with the bit set, and would have drawn nonsense.

So the bit was taken out of the driver. The manual has a table that says how the 11 bits of the pointer are used, and the driver's pointer was changed to fit:

| Pool | Bit 10 | The pointer's bits 15 to 5 are these bits of the place |
|---|---|---|
| off | 0 | 15 to 5 |
| on | 0 | 16 to 6 |
| on or off | 1 | 18 to 8 |

A **pool** is an area of memory for tables only. A list switches it on by a command, and the pointer counts from its beginning. Mesa does so on this generation of chips. The first version of the change overlooked this, and used the first line where the second was needed. After the first failed run that was found and corrected. The second run failed as well.

## 3. From guessing to dividing

At this point two causes had been thought of, each with an argument, and both runs had shown 0 of 4,096 points. Each run needs a person beside the laptop, because a wrong list can stop the engine. The next step was therefore chosen so that it gives an answer whatever the cause is.

There were two lists with the same purpose: a short one from the kernel's own driver, which drew, and the one from Mesa, which did not. The commands of the second were sorted into 20 groups, such as "corners", "depth" or "table and target". Then the following was done, in one run of a few seconds:

```text
for each group g of the failing list:
    fill the picture with 5A5A5A5A
    draw(working list, with g placed directly before the drawing)
    is the picture drawn?  what do the six counters say?
    draw(working list alone)       # does the engine still work?
```

Three details of this script matter more than its size.

*The picture gets a pattern first.* In the first run it had been 0 before, and it was 0 afterwards. That can mean that nothing was written, or that zeros were written. With `5A5A5A5A` the two cases are different.

*After each step the working list runs alone.* A group may leave a setting behind that breaks all later lists. Without this check every following answer would be worthless. In the first run exactly this had happened: after Mesa's list no list of any program drew anything, until the kernel was started again.

*The counters are read inside the list.* The engine counts corners, shapes, runs of the program and points past the depth test. They divide the way of a point into parts:

| Counter | Working list | Failing list |
|---|---:|---:|
| corners read | 3 | 3 |
| shapes read | 1 | 1 |
| points for which the program ran | 4,096 | 4,096 |
| points past the depth test | 4,096 | 1 |

The program had run for all points. So corners, shape, compiler and program were right, and the fault lay behind them. And of the 20 groups one was enough to stop the working list: the group with the pool, the pointer and the target.

## 4. Sixteen bits of an entry

With the place known, the page of the manual was read again, and this time all of it. Above the table of section 2 stands this sentence:

> "When this bit is set, the format of the binding table is SW binding table format whether Binding Table Pool is enabled or disabled."

There are two formats. Software writes entries of 32 bits. The hardware of this family can also generate tables by itself, and these have entries of 16 bits, which mean bits 21 to 6 of the place (volume 2d, page 619). If the pool is on and the bit is clear, the engine expects the second format.

The entry `003F0080` lies in memory as the bytes `80 00 3F 00`. The engine took `0080`, moved it up by 6 bits, and read a description at 2000h, where there were zeros. Correcting the pointer could not help. It had always led to a table that the engine read in the wrong way.

An explanation that fits all facts can still be wrong, so it was used for a prediction. If it is true, then the bit is not needed at all: the list must also draw without it, as soon as the table has 16-bit entries. And with the bit, 16-bit entries must fail. The four cases were written down with their expected results, and then run:

| Bit 10 | 32-bit entries | 16-bit entries |
|---|---:|---:|
| clear | 0 of 4,096 | 4,096 |
| set | 4,096 | 0 |

The correction removed code. Mesa has its bit and its own pointer again. The reason for the change had gone in the meantime, because the kernel now sets such registers back, and gives the engine a clean state, before it takes a list from another program.

## 5. Why the checks had agreed

Before the first run, every list had been compared with the list of an unchanged Mesa, read by Mesa's own tool, and given to a model of the engine. The earlier report describes how these checks found six mistakes. They could not find this one:

| Check | What it assumed about the entries |
|---|---|
| Mesa's reader of lists | 32 bits, because Mesa always sets the bit and the reader need not ask. It had been changed together with the driver |
| the model of the engine | 32 bits; its author wrote it from the same reading of the manual |
| comparison with unchanged lists | the bit was a wanted difference, and so it was excused |

The third line deserves attention. A comparison with an original is strongest where nothing was changed. The places that were changed on purpose are the ones where it says nothing, and they need another kind of evidence.

Such evidence was available the whole time: the same laptop can start Linux. The same small program ran there with the same version of Mesa, unchanged, and 4,096 of 4,096 points were right. This excluded the chip and Mesa in one step. It would also have been possible before the first run.

## 6. Forty-four milliseconds of waiting

Then the engine drew. Twelve triangles had the calculated colours. Turning boxes with textures agreed with the pictures that Mesa calculates on the processor, within limits set before the run. But one picture of 640 × 400 points took 44.7 ms.

The engine works on eight points at once in a **thread**, and has 64 units with seven threads each. The calculation for a box is short. What each thread does first is to read its **uniforms**: values that are the same for all points, such as the angle of the box. They were 64 bytes, and all threads read the same ones.

Each description of memory also names a line in the chip's **table for caches**. Line 3 of this table means: do not keep this memory in the third level. It had been chosen for everything, as the careful choice. For the picture itself it is right, because the processor and the display read what the engine writes. For uniforms it sends every thread past the third level for the same 64 bytes. The times of three different pictures fitted to about 150 clocks for each reading, if the readings of all threads wait in one row. In that case more units do not help.

The prediction was written down with a limit: if the reading is the cause, line 9, which allows the third level, brings the picture to 25 ms or less.

| Uniforms | Textures | One picture |
|---|---|---:|
| line 3 | line 3 | 44,672 µs |
| line 9 | line 3 | 1,204 µs |
| line 9 | line 9 | 855 µs |

The points of the pictures did not change. The window with this scene went from 16 to 60 pictures a second, which is all that the screen can show.

A cache can also return an old value. The processor writes new uniforms for each picture, often to an address that the engine has read before. Each request therefore begins with a command that makes the engine forget. Intel's manual does not say clearly whether that reaches the third level. A comment in Mesa's source says that it does, with one exception for corners. This was tested for its own sake: 300 pictures with new values at the same addresses, and 3,000 pictures with 3,000 KB of values in turn. No point had an old value.

## 7. From a typed text to a picture

The driver is used by a page on which a person types a shader in GLSL. The text is compiled on the laptop, and its picture is drawn on a rectangle or on the sides of turning boxes. A mistake in the text is shown at its line and column, and the last right picture goes on.

The compiler was judged separately. Eight texts were drawn with 4,096 points each, and every point was calculated a second time from the formula, without the compiler. None was wrong in the end. In the first run one text had 3,200 wrong points. It contained a table of constants, which lies in memory behind the instructions, and only the lower half of its address had been filled in. Mesa keeps its programs in the first 4 GiB and leaves the upper half out on purpose. Here they lie above 4 GiB. This is the same kind of fault as the first one: an assumption that is always true in the original, is written down there in a comment, and is no longer true after the move.

## 8. What holds elsewhere

- *For everyone who removes a setting from foreign code*: read all that the documentation says about the setting, and not only the part that answers the present question. List what else in the code relies on it.
- *For comparisons with an original*: they are silent exactly where something was changed on purpose. These places need a test on the device, or on another system that has the device.
- *For devices that follow pointers*: a wrong place is no error for them. Look for counters that say how far the work got, and fill the target with a pattern that nobody would write.
- *For a search*: after the second wrong idea, stop testing ideas. Take the thing that works and the thing that fails, and exchange parts.
- *For a proof*: find a case in which the explanation predicts something unusual. Here it was that the wrong setting works if the table is wrong in the matching way.
- *For caches*: "do not cache" is not a neutral choice. Decide it for each kind of data by who writes and who reads.
- *For this family of chips only*: the bit, the two formats and the numbers of the lines. Other generations have others.

## 9. What is open

- Why the last counter says 1 and not 0 in the failing case is not known.
- That the readings of the uniforms wait in one row is concluded from times. It was not observed.
- A film and a scene beside each other, each as right and as fast as alone, have not been measured with this driver.
- Hours of drawing, and lists that are stopped on purpose, have not been tried with this driver. The kernel's own lists have been stopped many times.
- The engine ran at its lowest clock. With 0.86 ms for a picture there is no need for a higher one.

The next step of the project is a small Vulkan driver, and later a shader compiler of its own. Both begin with what was learned here: no pool, 32-bit entries, and the third level for whatever is only read.
