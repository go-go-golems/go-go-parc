---
title: "F12-OS: What a video engine has to be told about a film"
aliases:
  - F12-OS video engine
  - H.264 and JPEG without Intel's firmware
  - Twenty milliseconds in which nobody looked
tags:
  - project
  - operating-systems
  - hardware
  - video
  - gpu
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a video engine has to be told about a film

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. On the same piece of silicon lies a circuit that decodes and encodes films. This report describes how a kernel without a foreign graphics driver, and without loading Intel's firmware, made that circuit decode JPEG, H.264 and VP9, and encode JPEG. It covers what the circuit does by itself, what a driver has to work out for it, how each result was judged byte by byte, and a delay of 20 ms that was explained wrongly twice.

> [!summary]
> - The video engine decodes one picture at a time. Which earlier pictures it needs, in which order they are counted, and when a picture may be shown, the driver has to know.
> - No signed firmware is needed for JPEG, H.264 and VP9. 165 pictures of nine H.264 films and 1,189 pictures of 26 VP9 films are equal to FFmpeg's in every byte.
> - For most compressed pictures no single right result exists. A picture can be built for which there is exactly one, and it tests a decoder and an encoder without any tolerance.
> - An H.264 picture of 1920 × 1080 takes 4.2 to 7.9 ms at a clock of 200 MHz. At 30 pictures a second that is 19 per cent of the engine's time.
> - Drivers for AV1 and HEVC are written and have not run on the laptop. Every word of their lists was compared with the lists that Intel's own driver makes for the same films, 7.4 million words, without any graphics hardware.
> - A picture that took the engine 0.7 ms reached the program after about 20 ms. Two explanations were plausible and wrong. The kernel rested, and nothing told it when to look at the engine.

**Status.** 25 December 2026. JPEG in both directions, H.264 and VP9 work on the laptop, the two film formats also as a service that other programs ask. The browser has played films of both kinds with the engine. The delay of 20 ms is gone. All measurements of times come from one laptop on one day, with the engine at 200 MHz.

26 December 2026: with the charger connected, the engine takes less power than the processor for films of 1920 × 1080 with 60 pictures a second, by 0.51 W for H.264 and 1.12 W for VP9 in the processor's package. With 30 pictures a second the difference was too small to decide. Section 13 is new; nothing in it has run on the laptop.

## 1. Two kinds of work in one film

A second of film in 1920 × 1080 with 30 pictures has 93 million bytes, if each point's brightness is stored and one pair of colour values for each four points. The compressed second that we used has 0.63 million. Two properties of films make this possible. Neighbouring points are similar, so a block of points can be described by few numbers. And a picture is similar to the one before, so most of it can be copied from there.

Undoing this consists of two very different kinds of work.

The first is **work on points**. Read a code of a few bits, multiply, add up patterns, copy a block from another picture, smooth the edge between two blocks. There are 8,160 blocks of 16 × 16 points in one picture of 1088 lines, and every one goes through these steps. A circuit is good at that.

The second is **bookkeeping**. How large is the picture? Which earlier pictures are still needed? Which one does the film mean by "number 2"? May this picture be shown now, or must it wait for another one? That is little work with many cases, and it concerns the film and not a block.

The laptop's engine does the first kind and leaves the second to the driver. It has never heard of a film. It gets a list of commands for one picture, and when the list is done, one picture is in memory.

## 2. Giving it work without the maker's firmware

The graphics device contains several engines: one draws, one copies, one decodes. Each reads commands from memory by itself. The kernel gives an engine a page table that leads to one program's memory only, a page in which the engine keeps its state, and a **fence**: a number that the engine writes into memory when the list is done. The neighbouring report [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]] describes the same mechanism for the engine that draws.

Two small processors in the device run programs that Intel has signed. The **GuC** distributes work among the engines. The **HuC** helps the video engine. Linux loads both on this laptop. We load neither, so two questions had to be answered.

*Can work be handed over without the GuC?* These engines belong to the generation called Tiger Lake. For Tiger Lake itself, Linux hands the lists directly to the engines by default, and its driver contains the same way for later chips. That made it likely, and it had to be tried here. The first list was empty except for the fence. The number was in memory 32.6 µs after the handover.

*Does the decoder need the HuC?* For JPEG and H.264 the points come from another unit, the **MFX**, which is a circuit with commands and needs no program. In H.264 Intel's own driver uses the HuC only to fill the colours of a grey film, and it also contains a way without.

The kernel does not check what a program's list says. It limits what a list can reach. Every address in it goes through the program's page table, where all unused entries lead to one page that belongs to nobody. The engine itself refuses commands that name the table of the whole system. If a list does not end, the kernel takes the engine back after a time limit: first by asking it to put the list away, then by resetting this one engine. The device as a whole is never reset, because the picture on the panel comes from it.

## 3. A picture for which every decoder must give the same bytes

The first compressed picture should be the simplest one that counts. For JPEG the driver reads the tables and the size from the file's header, and the list has about a dozen commands. No earlier picture is involved.

But how does one judge the result? JPEG cuts a picture into blocks of 8 × 8 points and stores each block as 64 numbers, the **coefficients**. Each says how much of one of 64 fixed patterns is in the block. The patterns contain cosines, so the sums are not whole numbers, and the standard does not say how exactly they are calculated. Two correct decoders may differ by 1 at some points. A test that allows differences of 1 also allows a small mistake.

There is a way around this. Four of the 64 patterns consist only of the values +1/8 and −1/8. If a block uses no others, and its four coefficients A, B, C and D are multiples of 8, its points are

$$128 + \frac{A + s(x)\,B + s(y)\,C + s(x)\,s(y)\,D}{8}, \qquad s = +,-,-,+,+,-,-,+$$

and all of them are whole numbers. Take A = 80, B = 16, C = 24 and D = 40. The first point of the first line is 128 + 10 + 2 + 3 + 5 = 148. The second is 128 + 10 − 2 + 3 − 5 = 134. Any decoder whose arithmetic is wrong by less than one half gives exactly these numbers after rounding.

Our program writes such files from the standard, with other values in each block, and calculates the points. Two foreign decoders, libjpeg-turbo and FFmpeg, gave the calculated bytes. Then the engine got them:

| Picture | Bytes in memory | Different | Time |
|---|---|---|---|
| 256 × 192, grey | 49,152 | 0 | 84.4 µs |
| 256 × 192, in colour | 73,728 | 0 | 124.1 µs |
| 317 × 235, an ordinary picture, against libjpeg-turbo | 112,019 | 1,255, each by 1 | 196.5 µs |

The third line shows what the special picture avoids. Of an ordinary picture 1.1 per cent of the bytes differ, always by 1. Whether that is rounding or a slightly wrong table could not be said from this line alone. With the first two it can.

The special picture is blind, too. It says nothing about the other 60 patterns, and a block that is mirrored in itself would not be noticed, because *s* reads the same from both ends. So both kinds of test are needed.

**The order of the bytes.** The engine does not write lines. A page of 4,096 bytes holds a piece of the picture that is 128 bytes wide and 32 lines high, and inside it columns of 16 bytes follow each other. In a plane whose lines are 256 bytes long, the byte at column 200 of line 37 lies at

```text
page     (37 / 32) * 2 + 200 / 128      = 1 * 2 + 1 = 3     3 * 4096 = 12288
column   (200 mod 128) / 16             = 4                 4 *  512 =  2048
line     37 mod 32                      = 5                 5 *   16 =    80
byte     200 mod 16                     = 8                              8
                                                            sum       14424
```

with whole-number divisions. A processor that reads this memory line by line sees the picture scrambled.

## 4. The same file in the other direction

An encoder has a freedom that a decoder has not. It divides each coefficient by a number from a table and rounds, and different encoders round differently. Each result is a valid file. So the question "is this file right?" usually has no answer.

The pictures of the last section give one. Every coefficient is a multiple of its divisor, so the division has no remainder. Behind that step the standard leaves no freedom: one order for the numbers, one code for each, ones to fill the last byte. For these points only one file is right, and we had it already: the one from which the decoder had made them.

The engine got the points, and the compressed data were compared. In grey 7,066 bytes, in colour 10,478, in colour with restart marks 10,476. No byte differed.

This mattered because the sources disagree in four places. The driver had to decide each one before the first run:

| Question | One source | Another source | What the chip does |
|---|---|---|---|
| Is the bit "encode" valid for JPEG? | the manual, at the command: only H.264 and MPEG-2 | the manual's chapter on the JPEG encoder; Intel's driver | valid |
| May the colours come in pairs, one plane for both? | the manual, at the surface: not for JPEG | the manual, at the picture: listed as an input; Intel's driver | works |
| How is the reciprocal of a divisor written? | the manual: "16-bit 1/QM" | both of Intel's drivers: 65,536 divided by it | 65,536 / Q, cut to a whole number |
| Where is the number of bytes written? | the manual: an address of an older chip | Intel's driver | as in the driver |

A mistake in the third line, or rows in the place of columns, would have given a valid file. Every player would have opened it, and the picture would have looked a little rough.

The special picture cannot test the rounding, since it has nothing to round. For this there is a film of 48 painted pictures, 320 × 240, one JPEG after the other in an AVI file. The limit was written down before the run: for each picture, the mean of the squared differences from the original may be at most 1.05 times that of libjpeg-turbo plus 0.02.

![Pictures 0, 16, 32 and 47 of the film that the laptop's video engine encoded, decoded by FFmpeg on another computer. The squares at the top count the pictures in binary](_assets/f12-video-engine-encoded-film.png)

| | Brightness | Blue | Red | Bytes |
|---|---|---|---|---|
| the engine | 0.7460 | 3.1045 | 2.9572 | 519,837 |
| libjpeg-turbo | 0.7096 | 3.0736 | 2.9334 | 512,325 |

All 48 pictures stayed below the limit. The engine needed 203 µs for each. It is a little less exact than the library and writes 1.5 per cent more bytes.

H.264 would give much smaller files, and the engine can encode it. For Intel's low-power way the driver's documentation demands the HuC as soon as the bit rate is to be controlled. With a fixed quality it may work without. That is read and not tried.

## 5. Pictures made from other pictures

H.264 cuts a picture into **macroblocks** of 16 × 16 points. A macroblock may say: take the points at this place of that other picture, and add this small difference. The other picture is a **reference**. An I picture uses none. A P picture takes its blocks from a list of references, L0. A B picture has two lists, L0 and L1, and may mix a block from each.

A macroblock names a reference only by its place in the list. It says "number 1", and the driver has to tell the engine which picture that is. The film does not send the lists. It sends numbers from which they follow, by rules that need 11 pages of the standard for the lists and for the question which pictures remain references.

These are the first six pictures of one of our test films, as our reader sees them. "Picture 4" means the one that is shown as number 4.

| Decoded | Shown as | Kind | Bytes | L0 | L1 |
|---|---|---|---|---|---|
| 1st | 0 | I | 4,353 | | |
| 2nd | 4 | P | 2,412 | 0 | |
| 3rd | 2 | B | 1,368 | 0 | 4 |
| 4th | 1 | B | 1,031 | 0 | 2, 4 |
| 5th | 3 | B | 1,089 | 2, 0 | 4 |
| 6th | 8 | P | 2,089 | 4, 4, 2, 0 | |

Each picture has 115,200 bytes in memory. The table shows what the bookkeeping is about:

- **The order of decoding is not the order of showing.** Picture 4 is decoded second, because 1, 2 and 3 are made from it. Then it waits. The driver must know how long, and it must not wait longer than necessary, because each waiting picture occupies memory and delays the film.
- **For a B picture the nearest reference in time comes first.** L0 begins with earlier pictures, L1 with later ones. For picture 3 the nearest earlier one is 2, then 0.
- **A picture may stand in a list twice.** In the last line, picture 4 is number 0 and number 1. The second one has a correction: 1 is subtracted from each brightness. A macroblock chooses between them by the number.

If the driver exchanges two entries, the engine copies blocks from the wrong picture. It reports no error, because nothing is wrong from its point of view. The picture looks nearly right, the next one is made from it, and the error grows until the film begins anew with a picture that refers to nothing earlier.

## 6. Testing the bookkeeping without the hardware

This part is plain calculation, so it can be tested without the engine. The witness is FFmpeg. A copy of it was changed so that it prints, for each part of a picture, its lists, its numbers, the weights and the bit at which the compressed blocks begin. Our reader had to say the same. The films were FFmpeg's collection of conformance films, which contain the rare cases on purpose.

101 of them are of the kind that we accept: 14,229 pictures. The others are refused with a message, for example interlaced films and films with 10 bits.

At first four films differed, then three, then one. Each time the comparison was wrong and not the reader:

1. Lists were compared by the pictures' numbers in the order of showing. The film can send a command that forgets everything and changes the number of a picture *after* it has been decoded. The lists are now compared by the pictures themselves.
2. For a picture that was announced and never sent, FFmpeg takes a copy of the one before, together with its number.
3. After the command "forget everything", FFmpeg goes on counting from the old low bits, and the standard from zero. All later numbers are then 128 higher. Only differences between numbers are ever used, so both decode the same picture.

The third case is worth a remark. Two programs disagreed about 111 numbers in a row, and both were right about the film. A comparison of intermediate results needs a statement about which differences mean something.

## 7. The list for one picture

With the bookkeeping done, the driver writes the list:

```text
wake the unit; wait
which format, decode, where the filter for edges stands
the picture to be written: size, order of the bytes, where the colours begin
addresses: the new picture, up to 16 references, room for the row above
where the film's bytes lie, and where they end
what the film's headers say
tables of divisors
buffers for motion: one for each reference, and one to be written
for each part of the picture:
    list L0, for B also L1
    weights, if the film sends them
    kind, first macroblock, strength of the filter
    begin and length of the bytes          <- here the work begins
wait; write the unit's own counts into memory
```

Two of these lines ask for memory that no film mentions.

**The row above.** Prediction and filter need the lower edge of the row of macroblocks above the present one. The engine keeps it in memory that the driver provides, 64 to 256 bytes for each macroblock of a row, in four pieces.

**Motion.** A block of a B picture may say that it moves like the block at the same place in the first picture of L1. So the engine writes the motion of each picture into a buffer beside it, and reads it later when the picture is a reference. How large must such a buffer be? The manual and Intel's driver disagree. The larger size was taken, each buffer was followed by a page with a known pattern, and after the film we looked how far the engine had written. For 20 × 15 macroblocks the last byte was 20,416, and

$$(7 \cdot 20 + 19) \cdot 128 + 64 = 20{,}416.$$

The macroblocks lie in pairs, one above the other, with 128 bytes for a pair. So a buffer needs 64 bytes for each macroblock, with the number of rows rounded up to an even one. For 1920 × 1088 points this gives 522,240 bytes, and the engine later wrote exactly as many.

The rules for passing were fixed before the first run. Every byte of every picture equals FFmpeg's, because H.264, unlike JPEG, defines the result exactly. The engine counts macroblocks that it could not read and has replaced by a guess, and this count is 0. The pages behind all buffers are unchanged. The pictures come in the right order, and none is missing.

## 8. The first film has no compression

If the first picture from a new driver is wrong, the cause can lie in any field of any command. So the first film should leave few causes. H.264 allows a macroblock to contain its points uncompressed. A film of such macroblocks uses no codes, no patterns, no references and no filter. If it is wrong, something lies in the wrong place.

It was right. Then came films that each added one thing: compressed blocks, the filter, another kind of code, P pictures, weights, B pictures of two kinds. 70 pictures came out, all equal to FFmpeg's. Five did not come at all.

They were the last pictures of the three films that hold pictures back. The test had this line:

```js
for (const part of [v.work(film), v.rest()])
```

`work` decodes the film, and `rest` returns the pictures that still wait to be shown. JavaScript evaluates the whole list before the loop begins. `rest()` was therefore called before the first byte had been decoded, found nothing waiting, and declared the film finished. The tests in the simulator had only a film that holds nothing back, and there this order makes no difference. Now `rest` begins when somebody asks for its first picture, and the simulator's film also exists in a form that holds its picture back. The next run gave 75 of 75.

## 9. How fast

| Film | I | P | B | Share of the engine at 30 pictures a second |
|---|---|---|---|---|
| 1920 × 1080, 30 pictures | 4.2 ms | 5.2 ms | 7.7 ms | 19 % |
| 640 × 360, 60 pictures | | | 0.8 ms | 2 % |

From the small films 6.6 ms had been calculated for a B picture of 1080 lines. It took 17 per cent longer. The reason is not known.

The engine ran at 200 MHz, which is slow for it. Nothing in our kernel asks for more, and for one film there is no reason to. Whether the engine needs less *power* than the processor for the same film is a different question. The rule for that comparison is written down: two films of 30 seconds, each played three times with each decoder in turn, and the engine becomes the default only for sizes where the whole laptop takes less.

> **Note of 26 December 2026.** The power has been measured since, for one film: 1280 × 720, 60 pictures a second, VP9, from YouTube, with the charger connected. The engine lost. In the same film, one after the other, the processor package took 13.5 W with the engine and 10.5 W without it, and the whole laptop 25.2 W against 21.8 W. So the processor stays the default for this size. Larger films, H.264 and a run on the battery have not been compared.
>
> A second run took the way of a picture apart, without a browser. The numbers are watts of the package above rest, the mean of two rounds:
>
> | Step | W above rest |
> |---|---|
> | the engine is awake and has no work | 1.31 |
> | it decodes 60 pictures a second | 2.12 |
> | the decoding service lends each picture where it lies | 2.29 |
> | the service copies each picture and sends it in a message | 3.10 |
>
> Two things follow. To lend a picture instead of sending it saves 0.8 W. And the largest single step in this counter is an engine that only waits, because our kernel holds it awake for as long as a program has it open. It works for 1.2 of the 16.7 ms that each picture has.
>
> The second conclusion is not safe yet. The counter for the whole laptop, which gets its number from outside of the processor, sees only 0.28 W for the engine that waits, while it sees all the other steps. One of the two counters is wrong there. A measurement on the battery has to decide it before the kernel learns to let the engine sleep between two pictures.

> **Second note of 26 December 2026.** The sentence "the engine lost" describes the way in which that one film was played, and not the engine. Two costs were on the engine's side only. Each picture was copied and sent in a message, which takes 0.8 W more than lending it. And the graphics part of the chip stayed awake for the engine, which the package's counter puts at 1.3 W, while it slept when the processor decoded. Together they explain about the whole difference.
>
> Eight films have been compared since, with the pictures lent in both ways, so that the 3D engine drew them and the graphics were awake on both sides. The numbers are watts above rest, processor package / whole laptop, the mean of two turns with the charger connected:
>
> | Film | the processor decodes | the engine decodes |
> |---|---|---|
> | H.264, 1280 × 720, 30 pictures a second | 2.68 / 2.12 | 2.49 / 2.06 |
> | H.264, 1280 × 720, 60 | 3.71 / 3.60 | 3.41 / 3.30 |
> | H.264, 1920 × 1080, 30 | 3.73 / 3.67 | 2.94 / 2.83 |
> | H.264, 1920 × 1080, 60 | 5.64 / 6.06 | 4.40 / 4.70 |
> | VP9, 1280 × 720, 30 | 2.53 / 2.28 | 2.10 / 1.70 |
> | VP9, 1280 × 720, 60 | 3.42 / 3.29 | 2.70 / 2.41 |
> | VP9, 1920 × 1080, 30 | 3.35 / 3.19 | 2.28 / 1.97 |
> | VP9, 1920 × 1080, 60 | 5.16 / 5.50 | 3.22 / 3.07 |
>
> The engine took less for every film, and the difference grows with the number of points. By the rules that were fixed before this run only one of the eight counts as won, H.264 with 1080 lines and 30 pictures. Six were not judged, because the count of pictures that reached the screen was cut off while the film was playing and could be wrong by one. The count has been repaired for a second round. That round also needs a third way, which is the default today: the processor decodes and paints into the page, and the graphics can sleep.

> **Third note of 26 December 2026.** The second round has compared all three ways for one film, H.264 with 1080 lines and 30 pictures a second. Watts above rest, processor package / whole laptop: 3.68 / 3.61 with the processor and a window for the film, 2.86 / 2.72 with the video engine and such a window, 2.74 / 3.29 with the processor painting into the page. So the engine takes less than the processor when both show the film in the same way. Against today's way the question is open, because the two counters contradict each other, and that happens where one side keeps the graphics awake and the other lets them sleep. A measurement on the battery has to decide which counter is right.
>
> The other films of this round do not count. While the second one was being measured, the film's window was hidden on the desk, and the kernel reported 2700 pictures as shown and none as seen. Both numbers were right. "Shown" says that a picture had its turn in a frame, "seen" that a part of its window was visible. The script had checked the window only at its beginning. It now checks in every step.

> **Fourth note of 26 December 2026.** Two films with 1920 × 1080 points and 60 pictures a second have been compared in the three ways. Watts above rest for the processor package, with the charger connected: 5.72 with the processor and a window for the film, 4.48 with the video engine and such a window, and 4.99 with the processor painting into the page, for H.264. For VP9 they are 5.26, 3.39 and 4.51. The counter of the whole laptop gives the same order between the video engine and the other two. This counter misses up to 1.3 W while the graphics are awake, so the result was checked with the package's counter alone, and there it holds as well. The engine is therefore better for these films, and for a film with 30 pictures a second the comparison is still open.
>
> The browser program can now choose for each film. It looks at the format, the size and the rate, which it calculates from the durations of the first four pictures. It asks the video service for a film only if nobody else uses the engine. If the engine gives up in the middle of a film, the processor begins again at the last key picture and skips what has been shown. This choice is tested on Linux and in a simulator and is switched off, because a rule from before the first measurement asks for the same comparison on the battery.

> **Fifth note of 26 December 2026.** The choice has been tested on the laptop, and each film took the expected way. When the engine was taken away in the middle of a VP9 film, the processor went on, and the longest gap between two pictures was 17 ms, one step of the film. This is one case with a key picture at most two seconds back. A film with fewer key pictures may show a gap.
>
> One detail of the fourth note has changed. The rate is no longer calculated from the durations. A WebM film has one duration for all its pictures, and the browser engine cuts it to whole milliseconds. A film of 60 pictures a second then says 16 ms, which looks like 62.5, and a film of 48 says 20 ms, which looks like 50. For VP9 the program now takes the time from the first to the fourth picture. It finds 60.0 for the first film and at most 48.4 for the second. H.264 may send its pictures in another order than they are seen, so there the durations still count. MP4 files have them with a finer unit.

## 10. A film as a service

A browser and a desk should both be able to play films, and neither should contain a driver. So the driver lives in a service. A program sends the bytes of one picture and gets back the next one that can be shown:

```js
const { id } = await video.open({ codec: "h264", width: 640, height: 360 });
const a = await video.decode(id, 33333, bytes);   // the time in microseconds
```

Two details of this service follow from the bookkeeping.

**A paused film.** After two seconds without a question the service gives the engine back, so that it can sleep. The engine's memory goes with it, and in there lies the motion of the references. Without it the next B picture would be wrong. The service copies the motion away and puts it back when the film goes on. The alternative is to decode everything since the last I picture once more, which can be several seconds of film.

**Pictures that nobody copies.** A picture of 1080 lines has 3.1 MB. In the first version its points went through a message to the program that had asked. In the second one the engine writes into memory that several programs may see. The answer contains only the picture's number, and the program that draws it reads the points there. A program returns each picture when it no longer needs it, and can hold up to 16.

In the browser of this system, a film of 640 × 360 has been played once through this service: 300 pictures in ten seconds, none left out. How the browser came to run at all is told in [[PROJECT REPORT - F12-OS - A page from outside, a wall, and a film that ended after forty seconds]].

## 11. Twenty milliseconds in which nobody looked

The service's first run on the laptop gave every byte right, and one number that did not fit. For a picture of 640 × 360 the engine worked for 0.6 ms. The program that asked got its answer after 19.0 ms on average, and after 51.1 at most. At 30 pictures a second, 33 ms are available for everything.

**The first explanation: the scheduler.** The kernel gives each program a turn of 1 ms. A program that is still calculating at the end of its turn is marked, and a marked program gets its next turn only when no other one is ready, or after 20 ms. A service that needs 1.1 ms would therefore pay 20 ms for the last 0.1. A test in the simulator gave a service 1.5 ms of calculation and let two other programs work beside it without a gap:

| Calculation for one answer | Alone, median | Beside two busy programs, median | At most |
|---|---|---|---|
| none | 0.24 ms | 1.0 ms | 23.5 ms |
| 1.5 ms | 1.85 ms | 22.2 ms | 46.8 ms |

22.2 and 46.8 looked very much like 19.0 and 51.1. The driver was changed: it now pauses after 0.4 ms of calculation, so that its turns stay short. On the laptop the next run gave 22.8 ms. Nothing had improved.

**The second explanation: the copy.** The time inside the service was now measured in parts. And the same film was played without copying any points, with the pictures left where the engine writes them. This took 4.7 to 5.9 ms for a picture instead of 22.8. The conclusion seemed to follow: what makes the difference between fast and slow is the copying, or the program that receives the copies and calculates with them.

Then both ways ran on the same kernel, with two different rules for the order of the programs:

| Points copied, rule | Asked, mean | Inside the service | of that "engine" | of that copy |
|---|---|---|---|---|
| yes, first rule | 21.7 ms | 21.79 ms | 20.00 ms | 0.29 ms |
| yes, second rule | 17.3 ms | 16.90 ms | 14.33 ms | 0.16 ms |
| yes, first rule | 20.7 ms | 20.93 ms | 18.78 ms | 0.26 ms |
| yes, second rule | 28.8 ms | 28.42 ms | 25.84 ms | 0.20 ms |
| no, both rules, four runs | 4.7 to 5.9 ms | 4.75 to 6.01 ms | 2.93 to 3.89 ms | |

The copy takes 0.3 ms at most. The rule for the order makes no clear difference. The time is in the column "engine", although the engine's own clock says that it worked for 0.7 ms.

**What the column "engine" measures.** It begins when the list is handed over and ends when *the kernel has seen* that it is done. The engine writes its number into memory and tells nobody. The kernel looks at three moments: for half a millisecond directly after the handover, when the service asks, and once in each pass of its main loop while the service's question waits.

A picture of 0.7 ms just misses the first of these. The second follows at once and finds nothing either. So everything depends on the third, and there was the gap. When no program has work, the loop lets the processor rest. Before that it asks each part of the kernel when it must be woken: the clocks, the network, the display, the windows. It rests until the earliest of these moments, for at most 100 ms. The graphics engines were not among the parts that were asked.

```mermaid
sequenceDiagram
    participant S as service
    participant K as kernel's loop
    participant E as video engine
    S->>K: run this list
    K->>E: hand over
    Note over K,E: the kernel looks for 0.5 ms
    S->>K: tell me when it is done
    K->>K: which part needs me next?<br/>nobody names the engine
    Note over K: rest
    E-->>E: 0.7 ms: writes its number into memory
    Note over K: still at rest
    K->>K: woken by something else
    K->>E: look: done
    K->>S: done, about 20 ms later
```

The correction is a new row in the table of parts:

```c
u64 graphics_due(void) {
    u64 now = devloop_now_ns(), due = NEVER;
    for (struct engine *e = engines; me.on && e < engines + NENGINES; e++) {
        if (!e->on || !e->busy || e->lost) continue;
        /* whoever asked for it gets the answer in one more turn */
        if (settled(e)) return now;
        u64 rest = (now - e->given) / 4;    /* later: 16 */
        if (rest < 200000) rest = 200000;
        if (now + rest < due) due = now + rest;
    }
    return due;
}
```

While an engine works, the loop looks after 0.2 ms, and later after a quarter of the time that the list has already run. A list of 5 ms gets about a dozen looks. The end is seen at most a quarter late, provided that the processor is free.

The simulator could not have shown this fault. Its imitation of the engine finishes at once, always within the first half millisecond. Now it can be told to begin each list 0.7 ms late. With that, the column "engine" fell from between 15.7 and 33.6 ms to between 7.7 and 12.4. It did not fall to 1 ms, and the computer that ran the simulator was busy with other work. So a new number is reported with each picture: the time between the last look and the one that found the end. It says whether something still keeps the kernel from looking.

The rule for judging the laptop's answer was fixed before the run. If *unseen* is below 0.5 ms and "engine" near 1 ms, the resting processor was the whole cause. If *unseen* is large, something else keeps the kernel from looking, and the correction is only a part. The same film, with every byte right:

| Points copied | Asked, mean | At most | "engine" | of that unseen | Copy |
|---|---|---|---|---|---|
| yes | 2.1 ms | 4.2 ms | 0.85 ms | 0.20 ms | 0.14 ms |
| no | 1.9 ms | 5.0 ms | 0.85 ms | 0.20 ms | |
| yes | 2.3 ms | 6.7 ms | 0.88 ms | 0.23 ms | 0.20 ms |
| no | 2.2 ms | 18.4 ms | 0.88 ms | 0.23 ms | |

From 14 to 26 ms the column "engine" fell to 0.9, and the engine itself works for 0.7 of it. The rest was the whole cause.

The table also explains why the runs without copies had been faster. They no longer are, or hardly. So the copy was never the difference, and something that came with it was. The likely reason is that the kernel noticed the end only when something else woke it, and the two kinds of run woke it differently often. This was not measured, and with the gap closed it cannot be seen any more.

**What remains of the 2 ms.** With each number explained, the next largest part becomes visible. For a picture of 640 × 360 the driver needs 0.39 ms to read the headers and 0.54 ms to write the list and hand it over. Both are JavaScript. The first number had a simple reason. The marks between the parts of a picture were searched for byte by byte in a loop. A search with `indexOf()`, which runs in C, and the same change at a second place made the reader six to nine times faster in a test on another computer. Both versions gave the same result for all 14,456 pictures of the test films.

A larger picture shows the limit of the correction. At 1920 × 1080 the engine works for 5.7 ms, and 1.55 ms passed unseen, because the next look came only after a quarter of the time. The rule is a sixteenth now, by which at most 0.36 ms should pass.

Both changes ran on the laptop later that evening. Two goals had been fixed before, and both were narrowly missed. At 1920 × 1080 the unseen time fell from 1.55 to 0.41 ms, and the goal was less than 0.4. As the calculation allowed 0.36 at most, something else still delays the look a little. It is not known what. For the list, the driver had been changed so that the words that are the same in every command are made only once. For a picture of 640 × 360 whose points stay where they are, this brought 0.38 ms instead of 0.44, and the goal was 0.3. So the constant words were not the largest part of the work. Reading the headers fell from 0.39 to 0.09 ms. With these changes the service needs 192 ms of the processor for ten seconds of a busy film of 1920 × 1080. Before, it needed 399.

**What was wrong with the two explanations?** Each named something that *can* cost 20 ms or that was present in the slow case. The simulator had shown that the scheduler's rule is able to cause such a delay, and the agreement of the numbers did the rest. The comparison with and without copies changed two things at once, the copying and what the asking program did afterwards. What finally helped was no better idea about the cause. It was a measurement that divided the time into parts, and the question what exactly each part's clock measures. The word "engine" had been read as "the engine works". It meant "the kernel does not know yet that it has finished".

An interrupt at the end of each list is the usual solution. The engine has a command for it. It opens five gates between the engine and the processor, one of them shared with the display, and an interrupt that nobody clears comes again without end. For a film it would save a few tenths of a millisecond for each picture, and that is not worth it here.

## 12. VP9

VP9 needs fewer bytes than H.264 for the same picture and is decoded by another unit of the same engine, the **HCP**. The division of work is different.

The driver has less to read. A VP9 frame begins with a short header in plain bits, and everything that the commands need is in it. No lists have to be sorted. The decoder keeps eight places for pictures, and a frame names three of them and says into which places it goes itself.

In exchange there is a new kind of memory between two pictures. The compressed bits are read with about two thousand probabilities, and after each frame these are corrected by what really occurred. The engine does this in memory, in one of four sets of 2,048 bytes. What it does not do are the resets that some frames ask for. A driver that forgets one of them gets a right first picture and wrong ones later. Intel's driver can give this task to the HuC, and does it with the processor otherwise. Ours does the same between two pictures.

The beginning of a key frame shows how plain the header is:

```text
82 49 83 42 00 27 f0 16 7 …

82         1000 0010: a VP9 frame, a key frame, to be shown
49 83 42   the mark of a key frame
0          how the colours are meant
027f       639, the width less one
0167       359, the height less one
```

**What was compared before the first run.** Every field of every header in 26 test films was the one that FFmpeg names. The first probabilities were taken from Mesa and agree with the specification. The place of each field in the commands agrees with Mesa's description, and the sizes of the buffers agree in three sources. An imitation of the engine accepted the lists. It decodes nothing, so its use lies elsewhere: five mistakes were put into the driver on purpose, and it had to notice them. It missed two at first, both about lost probabilities. It then got a counter that says how often a set has been corrected.

**The first run.** All pictures were right at the first try.

| Film | Pictures | Different from FFmpeg | First picture | The others, mean |
|---|---|---|---|---|
| eleven small films, one new thing each | 129 | 0 | | |
| 352 × 288 | 50 | 0 | 0.62 ms | 0.17 ms |
| 852 × 480, with segments | 150 | 0 | 0.93 ms | 0.60 ms |
| 640 × 360 | 300 | 0 | 2.20 ms | 0.35 ms |
| 1920 × 1080 | 60 | 0 | 15.45 ms | 2.59 ms |
| two films of 2 pictures | 4 | 0 | 0.9 and 2.9 ms | 0.3 and 2.5 ms |

For these films FFmpeg's decoder and libvpx, which share no code, had given the same points before. The engine wrote the motion of the largest film up to byte 293,760. This is exactly 576 bytes for each of its 30 × 17 blocks of 64 × 64 points.

The first picture of the last large film took six times as long as the others. It is a key frame of 425,341 bytes, where the film's mean is 12,090. The engine got through about 1.1 bits in each beat of its clock. The first picture of the 640 × 360 film has 66,623 bytes, which gives 1.2 bits. For such frames the reading of the bits seems to decide the time. Two pictures are not many for this conclusion.

**The other ten films** ran later the same evening: 496 pictures, and all of them were right. One contains frames that refer to nothing and are no key frames. For these the rules about resetting probabilities have the most cases, and a mistake there would show only in a later picture. With this all 26 films are right, 1,189 pictures. Of the largest film only the first 60 pictures have been compared.

Through the service a VP9 picture of 640 × 360 takes 1.4 ms from the question to the answer. In the browser a film of ten seconds had 300 of 300 pictures decoded by the engine, and none was left out.

**YouTube** chooses the format from what the browser says it can decode. At first it sent AV1, which our driver does not know, and the processor decoded the film. After the page had been told that there is no AV1, YouTube sent VP9, 854 × 480 with 30 pictures a second. The engine decoded 2,632 pictures in 87 seconds, 19 were left out, and nothing broke. The service used 31 ms of processor time in each second.

## 13. AV1 and HEVC, checked before the first run

A list with a wrong word can stop an engine, and the engine does not say which word it was. For the formats before, an imitation of the engine and a second reader of the film's headers had been enough. Neither can say whether a field of a command means what the driver's author believes. Somebody who knows is needed.

### 13.1 The maker's driver as a witness

Intel's driver for this engine is open and has decoded films on very many machines. On Linux it is a library in the program that plays the film. It asks the kernel for memory, writes the list of commands into it, and hands the list over with a system call. Afterwards it waits for the end of the list. It does not look at the picture.

So the engine can be left out. A small library that is loaded before the C library answers these system calls itself:

```text
the driver asks                     the answer
which device is this?               the number of the laptop's graphics device
give me memory                      ordinary memory
decode this list                    write the list and its memory into a file; "done"
is it finished?                     yes
```

FFmpeg reads a film's headers and gives them to the driver as always. The result is one file for each picture with the words that the engine would have got.

### 13.2 What "equal" means

A second program lets our driver make its list for the same picture and compares the two, command by command. Most words are plain numbers and have to be equal. Two kinds are not:

- **Addresses** differ always. What has to agree is what lies there. If the processor wrote it, the bytes are compared. If the engine would have written it, the program compares which earlier picture it is. A driver that takes the wrong reference picture is found this way.
- **Decisions of a driver**, such as the layout of a picture in memory, may differ. They stand in a table with the reason for each.

The table had a mistake, and it is the most useful result of this work. One entry said that a word may differ if the film has no blocks stored without compression, because nobody reads their sizes then. The sizes are four bits of that word. Three other bits of it say how the colours are stored:

```text
Intel's driver   200005cc     colours: 1, which is 4:2:0
ours             000000cc     colours: 0
```

The program reported that the lists were equal. It had excused the whole word for the sake of four harmless bits. The mistake was noticed while reading the word for another reason. Since then an entry names the bits that it excuses, and all other bits have to agree, also bits for which our driver has no name. All films of all formats were compared again.

| Format | Films | Lists | Words | Beyond the table |
|---|---|---|---|---|
| VP9, as a control | 2 | 60 | 13,690 | none |
| AV1, 8 bits | 29 | 943 | 675,942 | none |
| HEVC, 8 and 10 bits | 180 | 9,297 | 6,766,953 | none |

Mistakes were then put into our drivers on purpose, one at a time, 16 for AV1 and 26 for HEVC. All were reported.

VP9 is in the table because the laptop decodes it rightly. For it, equal lists and right pictures go together. That is one case, and the comparison remains a statement about two readers of the same documents.

### 13.3 What the comparison corrected

- **AV1:** the memory for one of the filters has to be larger than the manual says. Intel's driver adds 4,096 lines, with the remark that this avoids page faults. Our list would have failed with such a fault.
- **AV1:** the command for a tile has seven words on this chip. The manual describes six.
- **HEVC:** the command for the borders of tiles has four words more than in the generation before, for borders beyond 256 blocks.
- **HEVC:** pictures that follow a CRA picture in the file and precede it on the screen still need the pictures from before it. Our driver had dropped them.

### 13.4 Firmware, once more

HEVC is the first format here for which other drivers load Intel's signed program. The reason lies in the interface and not in the engine. Each slice of a picture has a header. Intel's driver can read all headers itself and write a command for each slice; this is the *long format*. Or it says only where the slices lie, and the program in the HuC reads them, the *short format*. Mesa supports only the second, because Vulkan does not hand on the fields of a slice's header. Our driver reads the headers itself, and among the lists of Intel's driver that were recorded in the long format not one uses the HuC.

### 13.5 Who will judge the pictures

HEVC allows a film to carry a checksum of each plane of each picture, and the films of the standard's test suite do. So the kernel can judge its own first run. For AV1 the sums come from two decoders on another computer, which agree.

The order of the first runs follows from what is unknown. HEVC uses the unit that has decoded VP9 since the first day, so only the commands are new. For AV1 it is not known whether the unit is switched on in this chip at all. Its first list is one that Intel's driver itself sends before each film, with one picture of 16 × 16 points. Both runs wait until somebody is near the power button.

### 13.6 What the browser hands on

The lists above were made from films as FFmpeg cuts them. The browser cuts them itself, and it changes the pieces. An MP4 file gives each piece a length, and the engine wants start codes. The parameter sets of HEVC stand once in the file's head, and the engine needs them before each key picture. So the pieces of the browser were written down on Linux, and our driver made its lists for both kinds: 430 lists for HEVC and 399 for AV1, before and after a jump in the film, and no command differs.

The browser also needs a decoder on the processor for every format that it offers to the engine, because each refusal ends there. For HEVC, Chromium has none; it leaves this format to the hardware. FFmpeg's decoder was added to the build. Two omissions gave no error at build time. A switch of FFmpeg, `CONFIG_HEVC_SEI`, was still off, so extra units of HEVC would have been read by the rules of H.264. And Chromium keeps a list of the names of FFmpeg's decoders that it may open, which had one name, H.264.

If the engine refuses in the middle of a film, the processor begins at the last key picture that has been shown, and what lies between is decoded without being shown. With HEVC such a key picture may be a CRA, and the pictures that need the group before it cannot be decoded. They are seen before the CRA, so they have been shown already.

## 14. What holds elsewhere

- **For video hardware of this kind:** the circuit decodes pictures, and the film is the driver's business. Test the bookkeeping by itself, against a second decoder that prints its decisions.
- **For a lossy format:** look for an input for which no rounding occurs. It gives one right answer, and separates wrong tables from different arithmetic. Then test the rounding with ordinary pictures and a limit that comes from another program.
- **For an imitation of a device:** it proves something only about the mistakes that it notices. Plant those that you fear most.
- **For a new driver:** let the first input use as few functions of the device as possible. A film without compression tests only the places in memory.
- **For a comparison that excuses differences:** an excuse has to name the bits that it covers. Everything else has to agree, above all what the comparing program does not understand.
- **For any buffer whose size the documents do not settle:** make it larger, put a pattern behind it, and look how far the device has written.
- **For a kernel that rests:** whoever waits for something that does not interrupt must name the moment for the next look. A system that is busy hides such a gap, because something else always comes by.
- **For measuring:** a time has a beginning and an end, and somebody notices the end. If the notice can come late, the number describes the observer as well.
- **For this laptop only, as far as we know:** the times, and the chip's answers to the questions on which the sources disagree. The layout of the motion buffer probably holds for the whole generation. This is a guess.

## 15. What is open

- What still delays the look at the engine by some tenths of a millisecond, and which part of writing a list takes the time.
- The power of the engine against a decoder on the processor when the laptop runs on its battery.
- The first run of HEVC on the laptop, and after it that of AV1.
- Why a large picture takes 17 per cent longer than calculated from small ones.
- The reset of an engine that stands still in the middle of a decoded picture.
- H.264 as an encoder without the HuC, at a fixed quality.
- AV1. By the sources a third unit decodes it without signed firmware. YouTube prefers it. The driver is written (section 13), and no list has gone to that unit. Intel's manual asks the driver to read first whether the unit is switched off in the chip, and does not say where.

## 16. Where to look

In the repository, under `book/kern/devloop`:

| File | What |
|---|---|
| `js/drivers/jpeg.js`, `encode.js` | JPEG in both directions, and the pictures with one right answer |
| `js/drivers/h264.js` | the reader of H.264: headers, lists, order. No hardware in it |
| `js/drivers/vp9.js` | the same for VP9 |
| `js/drivers/av1.js`, `hevc.js` | AV1 and HEVC, not yet run on the laptop |
| `host/listtest.mjs` | the comparison with Intel's lists; the table of excuses is at its beginning |
| `js/drivers/video.js` | memory, commands, lending of pictures |
| `js/services/video/service.js` | the service |
| `kernel/graphics.c`, `kernel/loop.c` | handing over, the end of a list, and the loop that rests |
| `kernel/gfxfakeavc.c` | the imitation |

The tickets F12-GRAPHICS and F12-VIDEO contain the guides, whose rules were fixed before the runs. The records are in `notes/hw-runs/`, for this report mainly `2026-12-25-cycle49-gen24-video-film.txt`, `…gen29-h264.txt`, `…gen31-h264.txt`, `…gen33-h264-1080p.txt`, and `2026-12-25-cycle50-gen16-video-copied.txt`, `…way-back-video-wifi.txt`, `…vp9-first-time.txt`, `…vp9-in-the-browser.txt`, `…youtube-vp9-by-the-video-engine.txt`, `…finer-look-and-ten-more-vp9-films.txt` and `…busy-film-waiting.txt`. Section 17.7 of the book teaches the same subject with things to try out.

Outside:

- Intel, Tiger Lake programmer's reference manual, [volume 2a, commands](https://cdrdv2.intel.com/v1/dl/getContent/703042) and [volume 11, media engines](https://cdrdv2.intel.com/v1/dl/getContent/705826). We have found no edition for the processor in this laptop.
- Intel's [media driver for Linux](https://github.com/intel/media-driver/tree/intel-media-26.4.5), release 26.4.5, and [Mesa 26.3.3](https://gitlab.freedesktop.org/mesa/mesa/-/tree/mesa-26.3.3/src/intel): both use the same commands, and where the manual is silent or contradicts itself they decided.
- [ITU-T H.264](https://www.itu.int/rec/T-REC-H.264-202108-S/en), edition of August 2021: the order of pictures in section 8.2.1, the lists in 8.2.4, which pictures stay in 8.2.5.
- [ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf), the JPEG standard: the patterns in A.3.3, the codes in annex F.
- [VP9 bitstream specification 0.6](https://storage.googleapis.com/downloads.webmproject.org/docs/vp9/vp9-bitstream-specification-v0.6-20160331-draft.pdf): the frame's header in section 6.2.

Related notes: [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]], [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]], [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]].
