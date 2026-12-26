---
title: "F12-OS: What a 3D engine asks of a kernel without a graphics driver"
aliases:
  - F12-OS 3D engine
  - The first triangle without Mesa
  - Pictures in tiles, from the render engine to the panel
tags:
  - project
  - operating-systems
  - hardware
  - graphics
  - gpu
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a 3D engine asks of a kernel without a graphics driver

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor, whose graphics device is on the same piece of silicon. This report describes how the kernel got its 3D engine to draw, with a driver of its own and without loading firmware. It covers the path from numbers in memory to colours on the panel, drawing into the windows of other programs, two faults whose first explanations were wrong, and measurements that decided how pictures are moved.

> [!summary]
> - One triangle needs a list of 68 commands. 42 of them only switch things off or set them to a plain value, because the engine remembers what its last user has set.
> - The same rectangle, a whole screen, takes 5.8 ms or 1.0 ms. The only difference is the order of the points in memory.
> - An imitation of the engine reproduced a fault of the laptop word for word, with a wrong cause built into it. A model that reproduces a number shows that the arithmetic fits, and not that the cause is right.
> - A film's picture of 1920 × 1080 is converted and scaled in 2.0 ms at a clock of 200 MHz, as calculated before from two other measurements.
> - For small copies the fixed price of asking an engine, 80 µs, is what counts. Handing work to an engine pays only if the processor does something else meanwhile.
> - A film's picture of 640 × 360 gets from its memory into a window of 1280 × 720 and onto the panel's next picture in 1.89 ms. The decisive step was not a faster engine. It was that the processor's caches need not be asked for points that no processor has written.
> - A test that compared two pictures failed in up to 11 of 40 rounds, and nothing was wrong with either way of making them. The picture used as the reference had been changed by a third party.

**Status.** 25 December 2026. Triangles, smooth edges, textures, mixing, films' pictures, drawing into windows of other programs, a service that draws for them, and the way to the panel work on the laptop. Stopping a program that runs for a whole second or without an end has been tried in the imitation only. The power that the engine needs has not been measured. OpenGL is a plan. All measurements come from one laptop on one day, with the engine at 200 MHz.

## 1. What a 3D engine does

A **render engine** draws triangles. It gets three corners with some numbers at each, for example a colour. A fixed circuit, the rasterizer, finds out which points of the picture lie inside. For each of them a small program runs on one of many small processors, the **execution units**, and decides the point's colour. The program sees the numbers of the corners, mixed according to where the point lies between them. Another circuit writes the colour into memory, or mixes it with what is there.

Which points are inside is decided with whole numbers. For each edge from (x₀, y₀) to (x₁, y₁) there is a function

$$E(x, y) = (x_1 - x_0)(y - y_0) - (y_1 - y_0)(x - x_0)$$

whose sign says on which side a point lies. If all three have the right sign at the middle of a point, the point belongs to the triangle. For a middle exactly on an edge there is a rule, so that two triangles with a common edge draw each point of it once: left edges and upper edges count, the others do not.

A triangle with the corners (1, 1), (7, 2) and (3, 7) in a picture of 8 × 8 points gets 18 points by this rule. The laptop drew these 18, two of them with their middle exactly on an edge. All 54 parts of colours were the exact values, rounded to the nearest whole number.

![A scene drawn by the laptop's 3D engine: a triangle with a colour at each corner, rays, a disc, a ring, a thin line, a hexagon, and a small checkerboard enlarged in two ways](_assets/f12-3d-engine-first-scene.png)

## 2. What has to be in memory

The kernel already gave work to the device's copy engine. It has a page table for the addresses that a program's lists use, a **context** in which an engine saves its state, a ring with the kernel's own commands, and a **fence**, a number that the engine writes into memory when a list is done. The 3D engine is one more engine of this kind. What is new is the amount of state.

A copy command contains everything that it needs. A drawing is described by many objects that refer to each other:

```mermaid
flowchart LR
    L[list of commands] --> B[base addresses]
    L --> V[corners: place and values]
    L --> P[program for the points]
    L --> T[table of pictures]
    L --> M[how to mix]
    T --> D0[description 0: the target]
    T --> D1[description 1: a picture to read]
    D0 --> O[points of the target]
    D1 --> S[points of the source]
    P -. "writes to picture 0" .-> T
    P -. "reads picture 1" .-> T
```

The program never names an address. It says "picture 0", and a small table leads to a description of 64 bytes: where the picture lies, how wide it is, how long a line is, in which order the points lie. This makes programs reusable, and section 5 shows what it costs when a number gets a new meaning.

The list for one triangle has 68 commands in 296 words. 42 of the commands switch something off or set it to a plain value: depth, stencil, dashed lines, four further kinds of programs. The engine keeps its state between lists, and after waking up nobody knows what is in it. A second triangle with the same program needs only its three corners.

**The programs** consist of 128-bit instructions, and ours work on eight points at once. The driver has an assembler for the few instructions that it needs, checked byte by byte against Mesa's, and a small language on top in JavaScript. This is a part of the program for a point of a film's picture (section 7):

```js
shader("film")
  .takes("u", "v") // from the corners, mixed
  .same("across", "aside", "down", "light", "redCr", …) // the same for all points
  .code((s, f) => {
    const [y] = s.sample(f.u, f.v), // picture 1
      [cb, cr] = s.sample(s.mad(f.aside, f.u, f.across), s.mul(f.v, f.down), 2);
    …
```

A message to another circuit, such as "read this picture here", runs on by itself, and the next instruction does not wait for it. So each instruction has to say for what it waits. Older generations found this out in hardware. Here the assembler does it.

## 3. An imitation that is allowed to refuse

We know of no simulator that contains this engine. So the tests first ran against an imitation: some 1,000 lines of C that read the same list, walk through the same page tables, execute the instructions and draw. It is slow and strict. What it does not know it refuses, with a sentence. A list with an unknown bit does not run "approximately".

A test suite can agree with itself. Therefore a script plants mistakes, one after the other, into the kernel, the driver, the assembler and the imitation, and at least one test has to fail each time. There are 76 now. In the first round seven were noticed by no test, and four of these showed real gaps: no test had read a picture, drawn into it, and read it again in the same list.

The rules for passing were written down before the first line of code: no point too many and none too few; colours at most 1.0 of 255 away from the exact value; a fence within 10 ms. A rule that is written afterwards tends to describe what one has got.

## 4. How it is stopped

A list for a copy engine ends by itself, because each command ends. A program for the execution units can contain a loop. The kernel has these means:

1. **A time limit.** It tells the caller, and stops nothing.
2. **Putting the list away.** The engine can change to another context, but as the kernel uses it only between two commands. A loop is inside of one.
3. **Resetting this one engine.** The kernel stops it, asks whether it is ready, waits until the other engines are at rest, and writes one bit. On the laptop this took between 0.35 and 0.53 ms, and during the first of these resets the display showed every picture.
4. **Giving it up.** If it never says that it is ready, the memory that it may still use is given to nobody any more, and only a restart of the machine brings a new kernel.

The tests climb these steps, each only if the one before has passed. A reset that has never run is not a safety net.

The context has a trap of its own. The engine writes its state into memory when it stops, and nobody asks how much room there is. Linux reserves 14 pages for this generation. The page behind them belongs to nobody in our kernel and is filled with a pattern, which is looked at after each list. The laptop wrote 11,780 bytes, not quite three pages. That is a fact about one chip and one kind of work, so the page with the pattern stays.

## 5. An explanation that explained everything and was wrong

Eleven tests passed on the laptop at once. The twelfth drew a small picture into a second one of 50 × 40 points, and that one into a third of 160 × 120 at the place (21, 9), all in one list. The imitation drew the 2,000 points of the last step. The laptop drew 899.

The number gives a hint. If nothing could be drawn at x ≥ 50 or y ≥ 40, there would remain (50 − 21) · (40 − 9) = 899 points. So something still had the size of the first target.

There is a command that sets such a limit, `3DSTATE_DRAWING_RECTANGLE`, and the list had one for each target. The explanation: the engine ignores the second one. It fitted. When it was built into the imitation, the imitation printed the laptop's failing line, word for word. Mesa avoids changing this value in a list, too.

Then a test asked only this question, in twelve different orders, and the laptop obeyed the newest value each time. The explanation was wrong.

What was the mistake? All reasons supported "something cuts at 50 × 40". None of them supported "*this command* cuts at 50 × 40" in particular. The imitation could not tell, because it had been told which part does the cutting. The next test repeated the failing drawing and changed one thing at a time:

| What is different | Points drawn, of 2,000 |
|---|---|
| nothing | 899 |
| the first drawing is smaller than its picture | 899 |
| a number is written after the first drawing, so that it has certainly arrived | 899 |
| the first picture's *description* says 160 × 120, although the picture is smaller | 2,000 |
| one more command between the two drawings: flush the cache for colours, and wait until no point is under way | 2,000 |

Both targets are "picture 0" for the program. The conclusion is that the engine kept the width and height that belonged to number 0, and did not notice that 0 now meant another description. Intel's manual requires the additional command in this case, in the paragraph about a bit that the driver was already using. Only the first half of that paragraph had been read.

What remains useful is the shape of the second test. It repeats the failing case and changes one thing in each row. A test that can only confirm the favoured explanation does not find the right one.

## 6. The order of the points

The first complete measurement was disappointing. A screen of 1920 × 1200 points in one colour took 5,811 µs. The copy engine needed 4,345 and one core of the processor 4,640. At 200 MHz that was 1.98 points in each clock, where Intel's table for Tiger Lake says 8 to 24.

Each suspect predicts something that can be measured:

| Suspect | Prediction | Measured | Verdict |
|---|---|---|---|
| the program | a longer one is slower | 5 and 9 instructions: 5,811 and 5,818 µs | no |
| too few threads | fewer than 448 at the same time | about 459, calculated from loops of two lengths | no |
| the memory | mixing, which also reads, takes twice as long | 4 per cent longer | no |
| the order of the points | another order is faster | **11.65 points in a clock** | yes |

In **lines**, the points of a line follow each other. In **tiles**, 4,096 bytes that follow each other hold a square of 32 × 32 points. The engine works on small squares. In tiles such a square lies in few neighbouring pieces of memory, and in lines it is spread over many. Which circuit is slow with lines is not known. That the order is the cause is known, because two bits of the description were the only change.

The display shows our pictures in lines. It could read tiles as well, but would need a page table of its own for that, by Linux and by Intel's manual for a related chip. There is a simpler way: draw everything in tiles, and copy once at the end. The copy engine has two commands for that, and the choice matters more than expected:

| 1920 × 608 points, by the copy engine | Time | Points in a clock |
|---|---|---|
| `XY_SRC_COPY_BLT`, lines to lines | 4,838 µs | 1.21 |
| `XY_FAST_COPY_BLT`, lines to lines | 476 µs | 12.27 |
| `XY_FAST_COPY_BLT`, tiles to lines | 582 µs | 10.02 |

The first two copy the same points to the same places.

## 7. A film's picture

Films store light and two colours: a value Y for each point, and one Cb and one Cr for each four points. Turning this into red, green and blue is a matrix, and fitting it to a window is a mixture of neighbours. The engine does both in one drawing. Each plane gets a description of its own, one byte or two bytes a point, and the program reads both pictures at the same relative place. In whole numbers, for a film after BT.709 with the usual limited range:

$$R = 1.1644\,(Y-16) + 1.7927\,(C_r-128)$$
$$G = 1.1644\,(Y-16) - 0.2132\,(C_b-128) - 0.5329\,(C_r-128)$$
$$B = 1.1644\,(Y-16) + 2.1124\,(C_b-128)$$

Three conventions can be missed without any error message: which matrix, which range, and where the colour samples lie. The first Cb usually belongs to the first point of a line, and not to the middle between two. Without a correction of a quarter of a colour sample all colours lie half a point beside their light.

The expected time was written down first, as a range. One colour took 0.085 clocks for a point, and a picture 0.140, so a reading costs 0.055 more. If two readings simply add up, a point takes 0.195 clocks, and 1920 × 1080 points take 2.0 ms at 200 MHz. If they take turns at the speed of whole drawings, it is 2.9 ms.

| Film, onto 1920 × 1080 in tiles | Two planes in tiles | Three planes in lines |
|---|---|---|
| 1920 × 1080 | 1,999 µs | 3,081 µs |
| 1280 × 720 | 1,969 µs | 2,380 µs |
| 640 × 360 | 1,877 µs | 1,848 µs |

The readings add up. The points of the window decide, and hardly the size of the film. The third plane costs a millisecond with a large film and nothing with a small one, which the calculation does not explain.

## 8. From the engine to the panel

The display shows one of several pictures in the graphics' own memory, and the kernel fills a hidden one. The copy from the program's picture in tiles to the hidden one in lines is started by the kernel and not by the program, because it needs addresses that a program must not have. It uses a second page table, which contains the program's memory and the hidden pictures, and a list in pages of the kernel.

```text
show(picture, what is new):
    mark what is new as lacking in every one of the display's pictures
    if the last picture came from another source: everything is lacking
    k = a hidden picture
    list = one copy for each rectangle that k lacks
    give the list to the copy engine, with the second page table
    wait for its number
    k lacks nothing now
    write the address of k into the display's register
```

Two things could not be known before trying it. Would the copy engine reach the display's pictures by a table of this kind? And would the points arrive in memory, where the display reads them, or stay in a cache? The page entries say "cached" for everything on this laptop. The engine has a setting of its own for the kind of memory, which the kernel sets to "not cached".

The answer came from the display engine, which can calculate a checksum over each frame that it sends to the panel. 60 pictures were put together from small copies and shown, and then painted by the processor and shown again. None of the 60 had a different checksum.

## 9. The price of asking

| What is new | The whole call | The points alone, calculated |
|---|---|---|
| the whole screen, 1920 × 1200 | 1,215 µs | 1,152 µs |
| a twentieth, in one piece | 135 µs | 58 µs |
| 40 pieces of 16 × 8 points | 165 µs | 3 µs |
| one piece of 16 × 8 | 80 µs | 0.1 µs |

Each further piece costs 2.2 µs, in which the engine could copy 4,400 points. So it is better to join rectangles generously than to cut them exactly. And the first piece costs 80 µs, whatever its size. About 24 of these pass between handing over a list and its answer, beside the list itself. The rest is not divided yet; the kernel now notes the parts for the next run.

This leads to a sobering comparison. The processor puts a window of 1280 × 720 points into the screen in 569 µs. By the measured rates the copy engine would need 456 to 540 µs. If the kernel waits for it, nearly nothing is gained. The gain can only be the processor's time: hand over the list, do something else, and exchange the pictures in a later turn. That needs rules for everything that can happen in between, such as a window that is closed while the engine still reads it. They are written down in the ticket, together with the condition for success, and not built.

This comparison assumed that the processor has painted the window. If the 3D engine has drawn it, the balance is another one. The next three sections are about that case.

## 10. Drawing into somebody else's window

A window's points belong to the program that shows it, and the program with the engine is usually another one. The engine knows nothing of programs. It knows addresses and a page table, and this table contained only the memory of the program that draws. Every other address led to a spare page where nothing matters.

The kernel therefore enters the pages of a window into the engine's table, behind the memory that is there already, up to eight windows of 64 MiB each. The owner has to have allowed it. The engine draws straight into the window, and no picture is copied between the programs.

Entering is easy, and taking the pages back is not. When a window is closed, its pages go to whoever asks for memory next. The first version waited until the engine was at rest, or stopped its list, and then gave the pages away. "At rest" says that no list is running. It does not say that every point has arrived. The engine keeps colours in caches of its own, and a command at the end of each list empties them. A list that was stopped has not reached that command.

Intel's volumes say what is saved when a list is put away, and we found no sentence there about the caches. Linux does not rely on it either: it frees memory only after the number that stands behind the emptying of the caches has come. So our kernel now gives the engine an empty request after a stopped list, with the same page table and with the command that empties the caches. Only when its number has arrived do the entries lead to the spare page and the memory goes back.

```text
take back the pages of window w:
    if a list runs and does not end within 20 ms:
        order the engine to put it away, or reset the engine
        give it an empty request through the same table        # empties the caches
        wait for its number; if it does not come: keep the pages for ever
    let the entries for w lead to the spare page
    give the pages back
```

The general rule is about any device that writes into memory by itself. "It has stopped" and "its last write has arrived" are two facts, and memory may be used again only after the second.

## 11. Two ways onto the glass

The processor remembers memory in its caches. When an engine has written a window, these copies may be old, and the processor must drop them before it reads: 64 bytes for each instruction, 57,600 instructions for 1280 × 720 points, 1.0 ms. After that it copies the window into the screen's hidden picture. The drawing itself takes 0.9 ms. So more than half of the time went into bringing points to a place where the processor could see them, although no program wanted to see them.

The copy engine reads memory directly. The kernel now keeps one bit for each picture of a window: an engine has written it, and the processor has not touched it since. The way onto the screen depends on that bit.

| The picture was written by | It is brought by | The processor's caches |
|---|---|---|
| the processor | the processor | are right already |
| an engine | the copy engine | are not asked |
| an engine, while the copy engine is busy, asleep or lost | the processor | the pieces are dropped first |

Both write into the same hidden picture. That must not depend on who comes first, so the kernel cuts the rectangles for the engine exactly at the edges of what is seen of each window, and no point is written twice. Two details follow from the hardware. The fast copy command begins only at a multiple of four points, so up to three points at the left edge of a piece remain for the processor. And the arrow of the touchpad has half transparent edges: for these the processor reads the points below it, from the window's memory and not from the screen.

| A film of 640 × 360 onto 1280 × 720, in tiles | Time |
|---|---|
| the film's picture out of the caches | 106 µs |
| drawing | 917 µs |
| the note that an engine has drawn | 6 µs |
| the screen's next picture put together, by the copy engine | 862 µs |
| together | 1.89 ms |

The limit, written down before, was 2.0 ms. A second limit was missed: the processor was to be kept for less than 0.8 ms, and it is 0.97, because the kernel waits for the copy.

For windows whose points lie in lines instead of tiles, the last step first took 4.3 ms. The kernel used the older of the unit's two copy commands there, because it can begin at any point. It moves 242 points in a microsecond, and the fast one about 2,000. Both rates had been measured hours before, and the calculation used the wrong one. Now the fast command does both, with the processor for the one to three points at the left edge, and the step takes 0.85 ms on average, 1.53 at most. The limit for the average was 1.0 ms.

The processor alone copies such a window in 0.80 ms, after 1.03 ms for its caches. So the copy engine is not the faster copier. It saves the detour through the caches.

## 12. A reference that moved

The rule for this step was strict: windows drawn by the engine, at random places and one over the other, have to give the same checksum of the display's output as the same windows painted by the processor. In the imitation all rounds were equal. On the laptop 3 of 40 were not, then 11, then 4.

The first two explanations concerned the hardware. Zeros from the opening of a window might wait in a cache and overwrite the drawing later; reading the code showed that the caches are emptied before. Small pieces might be copied wrongly; Linux avoids the same command for certain small heights on an older generation. A test with all 400 sizes up to 20 × 20 points found no wrong point.

Then the kernel got a function that compares the screen with the windows. In 14 of the last 15 wrong rounds it found nothing at all. But in 7 of them the windows *painted by the processor*, shown once more, had another checksum than before. The number that everything was compared with had not been the checksum of the windows.

The laptop's desk was in use during the test. Its page notices every change in itself, about once a second for the state of the machine, and then tells the kernel where its windows are, twice, 150 ms apart. The kernel has one list of windows, and the last one counts. The desk's list did not contain the windows of the test, so for a moment they were gone.

```text
test    place drawn ...... checksum A    place painted ...... checksum B
desk             list                          or here: list
```

If the desk's list came before A, the first picture was wrong, and it was right when shown again. If it came before B, the reference was the empty desk, and three correct pictures were called wrong in a row. Both patterns were in the log.

This was a conclusion from the code. Two experiments followed. In the simulator, where no desk had been running, a loop with the same habit brought the same failures: 12 of 16 disturbed rounds differed, and none of the 24 others. On the laptop the kernel counts now who calls, and a round counts only if nobody else has. Three runs had 40 equal rounds of 40. Beside them 26, 26 and 31 rounds did not count, and 14, 14 and 13 of those differed. This measures that rounds fail only when somebody else has called. That the caller is the desk is what its code says, because the kernel counts calls and not callers.

One thing did not fit. By calculation two lists a second should disturb 13 to 23 rounds, fewer than there were. So the test was made to print how often somebody else had called. The answer of the next run was 30 lists in 10.1 s, three a second, and the pointer had not been set once. The desk sends its lists in pairs, so these are fifteen changes in ten seconds: ten from the state of the machine, and five from something with a rhythm of two seconds. One page of the system has it, a test picture that sets the number of its window again every two seconds, even if it is the same. With that page open, the desk alone on a development machine sends 30 lists, and without it 20. That is a sufficient cause. Whether the page was open on the laptop was not looked at.

A comparison of two things should begin by comparing each with itself. A test that had shown the reference twice would have pointed away from the engine at its first failure. Linux's documentation is careful in a similar way about these checksums: all a program can do is ["to compare the reported CRCs of frames that should have the same contents"](https://docs.kernel.org/gpu/drm-uapi.html).

## 13. One engine and many programs

An engine has one owner at a time. Films, the desk and a drawing program would all like to have it. In Linux each program gets a context and page tables of its own, and the kernel decides whose list is next. Here one service has the 3D engine, and other programs send it requests that name windows: a film's picture with its matrix and range, or a list of shapes. They never send lists of commands, because a foreign list could run for ever.

A film's picture, small enough that the drawing hardly counts, takes 369 µs from the request to the answer in the asking program. Waking the engine takes 20.6 ms. So the service keeps it awake between the pictures of a film, and gives it back after two seconds without a request.

## 14. And OpenGL?

OpenGL is an interface for programs, and a **driver** turns it into lists like the ones above. On Linux that is Mesa, a library inside of each program. The ticket compared three ways:

| Way | Size | What it gives |
|---|---|---|
| an interface of our own with prepared programs | about 2,000 lines of JavaScript at first | what a desk and a screensaver need |
| Mesa's driver as a program of this system | 17 to 20 MB, partly built and partly guessed | existing programs, and shaders as text |
| calculating every point on the processor | from a simple interpreter to a compiler | the interface without the engine |

For one triangle with a texture, Mesa made 116 requests of 19 kinds to Linux's kernel. The kernel's part of a graphics driver is small. The large part is the driver in the program, with its compiler. The first way is built. The second becomes worthwhile when a browser is to draw with the engine.

## 15. What holds elsewhere

- **For any engine with state:** the first list has to set everything, also what it does not use. What the last user left is not visible.
- **For any number that stands for an object:** when it gets a new meaning, ask who has kept something under the old one. Here it was a picture's size.
- **For any model:** it can show that a cause would be sufficient. Whether it is the cause, only an experiment decides in which the cause is present or absent and nothing else changes.
- **For any test on a system in use:** count who else can change what is measured, and let a round count only if nobody has.
- **For any device that writes into memory:** having stopped is not the same as having arrived.
- **For graphics units in general:** the order of the points decides about the speed, and a picture in tiles looks scrambled if it is read line by line.
- **For any accelerator:** compare the whole call with the processor, and not the rate. Then ask what the processor does meanwhile.
- **For this laptop only, as far as we know:** the times, the size of the context, and the three registers for known errors of the chip, two of which do not have the value that Linux writes.

## 16. What is open

- Stopping a program that runs for a second, and one that never ends, on the laptop. Somebody has to be beside it.
- The power: does the engine save anything against a core that draws the same?
- What 50 of the 80 µs are, and why the third plane of a large film costs so much.
- The kernel waits while the copy engine works. Going on meanwhile would free 0.8 ms of the processor for each picture of a film.
- Whether the page that would explain the additional lists of windows was open on the laptop.
- The clock. The engine runs at 200 MHz because nobody asks for more. How it is asked is written down, and nobody has done it.

## 17. Where to look

In the repository: `book/kern/devloop/js/drivers/render.js` (commands, tables, the words for drawing), `js/drivers/eu.js` (assembler and small language), `js/tests/render.js`, `js/services/draw/service.js` (the service), `kernel/graphics.c` (contexts, reset, memory of others, the way to the screen), `kernel/surface.c` (who brings which window), `kernel/gfxfake3d.c` (the imitation); the ticket F12-GL with the guide, whose rules were fixed beforehand; the records `notes/hw-runs/2026-12-25-cycle49-*render*` and `…cycle50-*windows*`; chapter 23 of the book, with a triangle to try out point by point.

Outside:

- Intel, Tiger Lake programmer's reference manual, [volume 2a, commands](https://cdrdv2.intel.com/v1/dl/getContent/703042) and [volume 2d, structures](https://cdrdv2.intel.com/v1/dl/getContent/703050). We have found none for the processor in this laptop. Linux and Mesa treat its graphics as a relative of Tiger Lake's, and the differences were looked up there.
- Mesa 26.3.3, [`src/intel`](https://gitlab.freedesktop.org/mesa/mesa/-/tree/mesa-26.3.3/src/intel): the same tables as XML, the compiler, and the workarounds.
- Juan Pineda, "A Parallel Algorithm for Polygon Rasterization", SIGGRAPH 1988: the edge functions.

Related notes: [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - What a unit that multiplies waits for]].
