---
title: "F12-OS: What a film of a screen says about time"
aliases:
  - F12-OS screen recorder
  - A recorder that asks and is not told
  - Recording a screen in a small kernel
tags:
  - project
  - operating-systems
  - graphics
  - video
  - microkernel
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a film of a screen says about time

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. Its largest kernel runs a desk, Glimmung, on the laptop's own screen. This report describes how that desk got a screen recorder: for one window, for a rectangle, or for the whole screen. The recorder is small. What makes it interesting is a promise that is easy to give and hard to keep: every picture in the film was on the screen, at the time that the film says, and the recorder has not changed what it filmed.

> [!summary]
> - The recorder's memory is treated like one more picture of the screen that nobody sees. The kernel marks what is out of date in it, and copies only that, at the moment when the recorder asks.
> - The recorder asks when it is ready. So a slow recorder holds nobody up, a still screen costs next to nothing, and what it was too slow for is counted and not invented.
> - Each picture is a JPEG file made by the video engine, with its own time. Measured for 1920 × 1200 points: 1.6 ms to copy, 4.5 ms to convert the colours, 8.5 ms to encode, 406 KB.
> - The film ends with the newest picture once more, because a player has to know how long it was seen. The first version repeated a picture that had been replaced ten times since. A sum of pictures found the mistake.
> - A program may watch the screen only if one word in its first line says so, and a red disc that the kernel paints is on the screens all that time.

**Status.** 26 December 2026. Single pictures and the first four films have been made on the laptop, and another computer has decoded every picture of them (section 9). Sound in the film, a tile that is followed and hidden windows have been tested on the laptop too (notes in section 10). Films with a modern codec are a later step.

## 1. When is there something to copy?

The panel has 1920 × 1200 points of 4 bytes, 9.2 MB. A recorder that copies all of it 60 times a second moves 553 MB a second and then has to compare, encode and store it. On a desk where somebody reads a page, all of these copies are equal.

Two things are therefore needed from whoever puts the picture on the screen: *what* has changed, and *when* it was seen. In this system the kernel knows both. Programs own the content of their windows, and the kernel alone copies points into the memory that the display engine reads. The report "Who owns a picture that several programs paint" describes how.

The display engine reads one picture while the kernel prepares another. After they are exchanged, the older one is out of date in some places. The kernel keeps **marks** for each picture: one bit for 16 points in a row, set when the newest content is missing there. Before a picture is shown, the marked pieces are copied and the marks are cleared.

A recorder has the same problem as such a picture. Its copy is out of date in some places, and should be brought up to date at a certain moment. So it gets the same treatment.

## 2. The watch: one more picture that nobody sees

A program that wants to record opens a **watch**. It names a source (the panel, the monitor, or a window, and a part of it) and a piece of its own memory of the same size. The kernel then keeps marks for this memory too.

```text
a program paints a rectangle     the marks of every watch on it are set
a frame shows it                 the kernel notes the frame's time for the watch
the recorder asks: next()        the marked points are copied, the marks cleared
                                 answer: time, rectangles, how many states passed
```

If nothing is marked, the question stays open until something is, or until a time that the recorder has given is over. The kernel does nothing meanwhile.

The answer has three parts, and each one keeps a part of the promise:

- **The time** is that of the first frame that showed this content. It is the display engine's time, not the moment of the copy.
- **The rectangles** say what is new. A copy compares each point with what was there. A program that paints the same thing again marks a place, but no point changes, and then there is no new picture.
- **The number that passed** counts the states that were on the screen between two questions. They are lost for the film, and the film knows it.

There were two other ways. The kernel could have given the recorder the window's own memory to read. That saves a copy. But a program with two pictures paints into the older one again as soon as it may, so the recorder would have to hold it back, and then it disturbs what it records. Or the kernel could have sent an event for each new picture. Then events arrive at the pace of the painter and have to be kept somewhere, and a slow recorder fills memory. With a question there is never more than one open answer.

> [!important]
> A recorder that is asked for 60 pictures a second and manages 40 has to choose what is wrong: the pace of the programs, the memory it needs, the time it states, or the number of pictures. Only the last one can be written into the film without a lie.

## 3. A window, and a place on the screen

A window with memory of its own is filmed from that memory. Another window above it is not in the film, and it does not matter whether the window lies half outside.

Most tiles of this desk have no memory of their own. They are parts of one large picture that the browser engine draws. The recorder can film the place on the panel where such a tile lies, and then everything that covers it is filmed too. The page of the recorder says so in a sentence. It would be easy to leave that out, and a person would find it out from a film that shows more than it should.

A window can change its size during a film. The kernel sees that the source no longer has the size of the watch, answers with the new size, and writes nothing. The recorder completes the file. It waits until the size has been the same for half a second, since a person pulls an edge through a hundred sizes, and begins a second file.

## 4. From points to a file

Each new picture goes through four steps.

1. **Copy.** The kernel brings the recorder's memory up to date.
2. **Colours.** JPEG stores brightness for every point, and two colour values for four points together. The processor computes them, only inside the rectangles that are new, and writes them in the order in which the video engine reads.
3. **Encode.** The video engine makes a JPEG file. The program that owns the engine is a different one, a service that also plays films. The recorder lends it the memory, so the points are not sent.
4. **Write.** The file format is Matroska, and the service that owns the memory card writes it.

One picture of each kind, on the laptop, at quality 90:

| Picture | Bytes | Copy | Colours | Encode, with the way there and back | of it the engine |
|---|---|---|---|---|---|
| panel, 1920 × 1200 | 405,950 | 1.59 ms | 4.5 ms | 8.48 ms | 5.91 ms |
| window, 400 × 250 | 7,323 | 0.085 ms | 0.35 ms | 22.47 ms | 0.26 ms |
| part of it, 201 × 99 | 4,100 | 0.024 ms | 0.07 ms | 0.99 ms | 0.07 ms |

The middle row was the first picture after the program's start. The engine worked 0.26 ms of the 22. A likely explanation is that the service had to wake the engine and to load the encoder's driver. In the simulator the first picture took 38 ms, the next 3, and a third one after five seconds of rest 19. That supports it, and does not prove it for the laptop.

To judge the points, a program painted a window from a formula, and the decoded JPEG was compared with the formula. A limit for the error in brightness was set before: a mean square of 10. The results were 0.2, 0.8 and 0.4. For the colours such a limit would have been wrong. JPEG keeps one colour for four points, so a sharp edge between two colours has a large error, whoever encodes it. There the test compares with the error that the library libjpeg makes on the same picture: 51.2 against its 51.1.

## 5. A format that survives the end of its writer

A recorder can be stopped by a full card, a crash or an empty battery. The common format MP4 keeps a table of all pictures, which is usually written at the end. Without the table the pictures are there and nobody finds them.

Matroska is a sequence of elements, each with a number, a length and a content. A length may be given as "unknown", and then the element ends where the next one of its level begins. The recorder writes the film as groups, called clusters, that begin with a time. Each group holds the pictures of a second at most, and each picture has its distance from the group's time. Nothing has to be corrected later, and nothing refers to a place further on.

A test on the host cuts a film of 100 pictures at 1,000 random places and asks `ffprobe` what it finds. Each time it finds every picture whose element was complete. While a film is being made, its file has the ending `.part`. If the recorder ends in the middle, its next start gives the file its proper name.

Times are kept in units of 0.1 ms. The usual unit of 1 ms would be enough for a person. But the display's frames are 16.67 ms apart, and with whole milliseconds a reader could not tell a rounded time from a wrong one.

## 6. The last picture

A player shows each picture until the next one comes. For the last one there is no next. So the recorder writes the newest picture once more, with the moment at which the film ended.

A test showed that this can be false. A window showed 60 pictures in one second. The film was allowed one picture every 200 ms. The kernel's count says how many states passed, so the pictures in the film and those that passed must be all that were seen:

```text
FAIL film: R5: 5 pictures and 45 passed, of 60 seen
```

Ten were missing, and they were the last ten. The film was stopped shortly before its next picture was due. It repeated the picture that it had, with the time of the end, and so it said that this picture had been on the screen until then. It had been replaced ten times.

The recorder now asks once more when it is stopped. That is not enough by itself. When the end comes, a question is usually open, and the kernel may be answering it at that moment. An answer clears the marks. If the program throws the answer away because it is ending, the points are copied and nobody has converted them. So both answers count, the open one and the last one. Then the sum was right: 6 pictures and 55 that passed are 61, which is the 60 and the state before them.

No look at the film would have shown this. The times of all pictures were right to 0.1 ms, and the last picture looked like a picture of the window. A sum that has to come out even found it.

> [!note]
> A repeated picture with a new time is a statement about the screen, like any other picture. "No invented pictures" holds for it too.

## 7. Sound on the same clock

A film can also have what is being played. The recorder asks the service that owns the sound device, in the same way as it asks the kernel for pictures. A piece of 0.2 seconds is given when all of it has gone to the codec, together with the moment at which its first sample was heard. Pictures and sound are measured on the same clock, so nobody has to align them afterwards.

A test wants a window to turn white at the moment of a beep, five times, and reads both from the finished file. Its first two results were wrong, each for a reason worth knowing.

**The beeps were not there.** They had been written with an amplitude of 8,000 and lay in the film with 253. The recorder had taken the samples from the device's buffer, and in it they are already as quiet as the person has set the volume. That was even the design. A film that is as quiet as the room was is of little use elsewhere, and a mute laptop would have made a silent film. Making the samples louder afterwards does not repair it, because 5 of their 16 bits are gone. The program that mixes all streams now does it a second time without this volume, for as long as a recorder asks.

**Then the beep was 30.0 ms early, five times the same.** A busy computer makes errors that vary. An error that is always equal is one wrong number, used five times. The test had asked once where its stream was, and had calculated from the answer when the first sample had been heard. The simulator's sound device tells its position late, in steps. Forty answers in a row lay 25.75 ms apart. A late position can only make the calculated moment later, so the earliest of many answers is the best. With it white comes 6 ms after the beep, and 40 ms were allowed. The remaining 6 may be the same effect in the recorder's own reading. That has to be measured on the laptop.

## 8. Who may look

Until now no program of this system could read what another one shows. The recorder is the first exception, and the exception is one word. The first line of a program says how much memory it may use and which rights it has. With `watches` in it a program may open a watch, and the page about this program shows the word. Without it the kernel answers in a sentence which word is missing.

The right is only half of it. A person should also see that somebody looks. While a watch is open for a film, a red disc is at the upper right of both screens.

- The kernel paints it, and not the desk. The desk's page would miss it over a film that fills the screen, over the text screen, and after a crash of the desk.
- It is painted into the pictures for the display engine after everything else. The watch copies from the sources of these pictures, so the disc is in no film.
- It belongs to the watch, and the watch belongs to the program. When the program ends, in whatever way, the kernel closes its watch, and the disc goes.

The desk can also name rectangles that are grey for every watch, such as a page with passwords. Only the desk can do that, and it counts only while the desk is seen. This protects films. It does not make the system safe against a person who can reach its web interface, which has no protection yet, and the documentation says so.

## 9. The film on the laptop

**Expected**, written down before the first run. The steps come one after the other. For 1920 × 1200 points that are all new: 1.6 + 4.5 + 8.5 = 14.6 ms, and 406 KB at the card's 48.5 MB/s take 8.4 ms. Together that is 23 ms.

| Changes a second | Time between them | Expected in the film |
|---|---|---|
| 30 | 33.3 ms | all of them, or nearly |
| 60 | 16.7 ms | 30 to 43 a second, and the others counted |

**Measured** in the night of 26 December. The milliseconds are means for one picture.

| Film | In the film | Passed | KB each | Copy | Convert | Encode | of it the engine | Waiting for the card |
|---|---|---|---|---|---|---|---|---|
| all new, 30 a second | 301 | 0 | 562 | 2.19 | 3.91 | 7.55 | 5.78 | 0.59 |
| all new, 60 a second | 562 | 39 | 539 | 2.18 | 3.86 | 7.72 | 5.76 | 2.01 |
| the panel in ordinary use, 10 s | 21 | 1 | 421 | 0.19 | 1.34 | 8.01 | 5.91 | 0.14 |

At 30 nothing was passed, as expected. At 60 the film has 53.5 pictures a second, more than the 43 that seemed possible. The expectation was wrong in one term: it added the time in which the card writes. The recorder has two buffers, and the card writes one of them while the other one fills. So the card costs time only when it is slower than everything else. The design said so from the beginning. The calculation did not use it.

The pictures and the passed ones are as many as the window had: 301 of 300 and 601 of 600, where the one more is the picture that was in the window before the test began. FFmpeg on another computer decoded all of them without an error, 130 a second.

At 60 one picture takes 15.8 ms and a frame of the screen 16.7. The mean fits, and still 39 were lost, because single pictures take longer than the mean. During 5.8 of the 15.8 ms the engine works and both programs wait. The next step would use this time: copy and convert the next picture while this one is encoded. Then encoder and card count alone, about 10 ms. It needs a second picture in the engine's format, and a list of what is out of date for each of the two. With one list for both, every second picture would show old points.

The other result is the size. A window that changes completely 30 times a second fills 997 MB in a minute, and the laptop's card of 29 GB in half an hour. The desk in ordinary use needed 52 MB in a minute. So the page of the recorder says while a film runs how long the card would last at the pace of the last ten seconds. It does not use the mean of the whole film: after ten still minutes that would promise hours to somebody who has just started a video.

## 10. What is known, and what is not

- **Measured on the laptop:** single pictures and four short films, their points, their times, their sizes. One laptop, one night, and no film longer than ten seconds.
- **Seen in the simulator:** films with times that are 0.1 ms off at most; the count of pictures; a second file after another size; the disc, and that it goes when its program is ended by force; sound beside the pictures; 3,000 pictures, after which neither program held more memory than after 1,000.
- **Tested on the host:** the file format, cut at 1,000 places, and a film of an hour.
- **Not known:** whether a film that plays is disturbed by a recording. Both use the same engine; the player goes first by design, and the test for it is written.

> [!note] Added on 26 December 2026, 05:10
> The test has run, and "the player goes first by design" was not true. A decoder that keeps no picture in reserve was late by 3.7 s after 20 s of film while a recording ran. The design let the encoder go ahead after 16 ms of waiting, and it only looked at what was waiting, not at what would come next. An engine that cannot be interrupted has to be asked another question: will this list be done before the film needs the engine again? The service now answers it from the beat of the film's questions, the time that its pictures take, and the number of pictures that the player has in reserve. If there is no time for both, the recording does without its picture and counts it. In a test with an invented engine the film is as punctual as without the recorder. The laptop has not confirmed it yet.
>
> The test itself had two mistakes. Its film was not compressed, 1.4 MB for each picture, so that it was late in half of the cases without any recorder. And a window was painted beside it only while the recording ran, so the cost of the painting cannot be told from that of the recording. The next run has both: a compressed film, and a time with the painting alone.
>
> A film of the pattern, 30 pictures a second, was not disturbed: none left out in 60 s, at 6.4 % of one processor for the recording. A still desk needed 45 MB in a minute, because a clock changes 190 points once a second and each time a whole picture is stored.

> [!note] Added on 26 December 2026, 05:35
> The laptop has confirmed the order for a real film. A compressed film of 1280 × 720 points, 60 pictures a second, decoded by a program that keeps no reserve: none of 1,200 pictures late, alone, beside a window that is painted, and while that window is recorded. The slowest took 14.5 of the 16.7 ms that it may take. The recording has 598 of 600 pictures. Each waited for the gap behind a picture of the film.
>
> The uncompressed film of the first test has no room. It is late by up to 521 ms beside the painting alone, and by 624 ms beside painting and recording. That misses the limit that was set before. The recording gave way, with 8 pictures in 20 s, and one run cannot say whether it caused the difference. But the painting explains only half a second of the first 3.7 s, so most of that came with the recorder. The imitation of the engine did not predict it: it knows nothing of the memory and the processor, which both programs share as well.
>
> The other tests of that run: a window that is marked as private was in none of 44 pictures of the screen while it moved, and the same window without the mark was found in 37 of 43. A film of one tile showed its neighbour in none of 12 pictures. Sound had not been measured on the laptop at that time; the next note has it.
>
> For the still desk there is a trial on another computer. H.264 has a word for "this block is as before" and one for "here are the points, uncompressed". A film of only these two needs no video engine and has 4.3 MB a minute instead of 50, for the same pictures. FFmpeg decodes it exactly.

> [!note] Added on 26 December 2026, 05:46
> The sound has been measured on the laptop. In the file each white picture stands 2.0 to 2.1 ms before its beep, five times, and 40 ms were allowed. So most of the 6 ms in section 7 belonged to the simulator. The 2 ms that are left are no error of the recorder: a picture can only appear when the panel begins a frame, and the painting program was told the same 2.09 to 2.16 ms.
>
> These numbers grow by 0.018 ms with each beep. That looks like two clocks that part, but it is the panel, whose 30 frames take 499.98 ms and not 500. In a long film the difference goes through half a frame early and half a frame late, again and again. A test of a long film therefore has to compare with the moment at which the picture was really shown.
>
> Sound and picture do not drift apart on this laptop. Each picture and each piece of sound has its own time from one clock, the processor's, and the clock of the sound device comes from the same crystal: over eight seconds the two differed by less than 10 parts in a thousand million. For ten minutes that is less than 5 µs. This is calculated; no film of ten minutes has been measured. A loudspeaker on USB has a crystal of its own. If it were off by 100 parts in a million, that would be 60 ms in ten minutes.
- **Seen in a browser that stands for the panel:** a rectangle drawn by hand on a picture of the source, a film that follows a tile without memory of its own, and a window with private things that is grey in the film.
- **Not built:** drawing the rectangle on the desk itself, the next picture while this one is encoded, and a codec that stores differences. With JPEG each letter that somebody types costs a picture of some 400 KB. That is the price for an encoder without foreign firmware that worked on the first evening.

## 11. What holds elsewhere

Three things do not depend on this kernel.

- Whoever composes the screen knows what has changed and when it was seen. A recorder that has to find that out by comparing pictures does the work twice and gets the time wrong by up to a frame.
- If the reader asks, a slow reader costs quality. If the writer tells, a slow reader costs memory or holds the writer up.
- A counter of what was left out makes a recorder testable. Without it, "some pictures are missing" and "the recorder is wrong" look the same.

The code is in `book/kern/devloop`: `kernel/watch.c` for the marks and the copy, `js/film.c` for the colours, `js/drivers/matroska.js` for the format, and `js/services/record/service.js` for the loop. The design is in the ticket F12-RECORD.
