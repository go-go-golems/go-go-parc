---
title: "F12-OS: Decoded, drawn, shown and seen"
aliases:
  - F12-OS films
  - A video element without Chromium's player
  - A film beside the page
tags:
  - project
  - operating-systems
  - video
  - chromium
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Decoded, drawn, shown and seen

Glimmung is a small kernel for the Framework Laptop 12. Two of its programs contain Blink, the part of Chromium that turns HTML into a picture: `browser` draws the desktop, and `page` shows a page from the Internet. This report describes how `<video>` works in them. It follows a film from its compressed bytes to the panel, first through the processor and then through the laptop's video engine and 3D engine, where no program copies a point any more. It also describes four measurements that were nearly understood wrongly, and one explanation that was.

> [!summary]
> - Chromium's pipeline for films can be used without its player and without its compositor. What has to be supplied is small and has clear edges: bytes, a loudspeaker with a clock, and a place for the pictures.
> - Decoding by hardware saves little if the pictures are copied afterwards. For a film of 1080 lines in which little moves, the hardware even cost more processor time than FFmpeg, until the film got a window of its own.
> - With that window and films in which everything moves, the three programs of a film need 374 instead of 1401 ms of processor time for ten seconds of 1080 lines. The first version with the engine needed 591 ms, before the JavaScript of its service was made faster.
> - Lending pictures between programs needs three rules: give each back exactly once, reserve the room before asking, and close only after the last one has come back.
> - *Decoded*, *drawn*, *shown* and *seen* are four claims. Our first test printed all four numbers and compared none. In one run, 299 pictures were drawn and nobody could have seen one.

**Status.** 25 December 2026. Films from a file have played on the laptop, H.264 and VP9, decoded by the processor and by the video engine. Pieces through Media Source work on Linux and in the simulator, and a YouTube page has played on the laptop. In one run the video engine decoded about 1,270 pictures of it, 1280 × 720 at 60 a second in VP9, until the page changed to AV1, which our driver does not know. In a later run the page was told that it has no AV1. YouTube then sent VP9 to the end, and the engine decoded all of it: 2,632 pictures of 854 × 480 in 87 seconds, of which 19 were left out. The sound was calculated and timed on the laptop, but not switched on, so no person has heard it. No person has judged the picture either. Whether the engine also takes less power is not measured yet. All times come from one laptop, and most from one run each.

**A warning about the engine.** It is Chromium 122 from February 2024, without the security fixes that came later. Nobody should sign in anywhere with it.

## 1. What a player has to do

A film file is a **container**: it holds compressed pictures and compressed sound in small packets, each with the moment to which it belongs. A **demuxer** takes the packets out. A **decoder** makes pictures or samples from them. A **renderer** decides when each is due. The sound sets the pace, because the ear notices a gap of a few milliseconds, while a picture may come one period of the screen late.

Chromium has all of these, in the directory `media/`. Above them stands a player, `WebMediaPlayerImpl`, with some 4,000 lines. Most of those deal with things that our programs do not have: a compositor in another process, statistics, tabs in the background, television sets, copy protection. We left the player out and kept what is below.

```mermaid
flowchart TD
    E["HTMLMediaElement (Blink)"] --> P["Player: ours"]
    S["Source: ours, parts of a file"] --> D["FFmpegDemuxer"]
    M["Media Source: pieces from a script"] --> C["ChunkDemuxer"]
    P --> S
    P --> M
    D --> R["RendererImpl"]
    C --> R
    R --> A["Speaker: ours"] --> SO["service sound"]
    R --> V["picture for a given moment"] --> W["page, or a window of its own"]
```

Whoever does this again has to supply three things:

1. **Bytes.** "Give me these bytes of the file, and call me when they are there." Our source asks for the file from a position on, and keeps at most 16 MiB before and behind the reader.
2. **A loudspeaker with a clock.** Chromium asks for a callback that fetches the next samples. With each call it wants to know in how much time the first of them will be heard. Its whole idea of the film's time comes from this number.
3. **A place for pictures.** At every period of the screen the program asks which picture belongs to the moment at which this period will be seen.

### A pause that jumped

After a pause, the film's time was 0.4 s ahead. Chromium takes samples that were given to a device as played, because the devices that it knows play on in a pause. Our sound service holds 0.4 s in advance and keeps what was not heard. Neither is wrong. But a clock that is derived from "how much have I written" has to know what becomes of the rest. Two changed places in `audio_renderer_impl.cc` make Chromium's clock stand still during a pause.

### What a build does not contain

The copy of Chromium that we use was configured without H.264 and AAC: with the branding "Chromium" they are left out, and with "Chrome" they are in. The sources of both are in the tree. Turning them on made each program 1.1 MB larger. A page learns of it through `canPlayType` and `isTypeSupported`, whose answers come from the same build flags.

## 2. Shared memory that is not a file

On the laptop, a film from YouTube ended with this message:

    Creating shared memory in /dev/shm/… failed: Too many open files

Glimmung has no such files. Chromium is several processes on a desktop computer, and what is large passes between them through memory that both have mapped. On Linux such a region is a file: created, opened a second time for readers, its name removed, its length set, then mapped.

Here both sides are threads of one program and share all addresses. So a region can be a block from `calloc()`, and mapping it is an addition. The replacement has about 140 lines and is called from four places in Chromium. In two minutes of YouTube's page 189 regions were made, at most 64 existed at once, with 128 MiB together, and none was left at the end.

Two details made this small:

- Chromium's type for "the number of an open file that closes itself" is in the header that nearly all its files read. It stayed. Our numbers begin at 2^30, far above every open file, and the one function that closes a number asks which kind it is.
- The right to read only, which a second handle can have, is checked but not enforced. Between processes it is a wall. Within one program it never was one, because the writer's mapping lies in the same address space.

This removed the message. It was not the reason why the film ended after 40 seconds: that is a story of its own, in [[PROJECT REPORT - F12-OS - A page from outside, a wall, and a film that ended after forty seconds]].

## 3. Why the page is the wrong place for a film

A page's picture is one block of points, and Blink changes only what is new. A film changes all its points 30 times a second. For each picture of 1280 × 720:

1. The decoder writes three planes, brightness and two of colour, 1.4 MB together.
2. The processor calculates red, green and blue for each point and writes 3.7 MB.
3. Whatever lies over the film, such as a caption or a button, is painted again.
4. The changed part is copied into the picture that the kernel shows.

Steps 2 to 4 are the same, whoever has decoded. That showed when the laptop's video engine took over step 1. Processor time of the program for ten seconds of a film in which little moves:

| Lines | FFmpeg, in the program | Video engine |
|---|---|---|
| 360 | 459 ms | 422 ms |
| 720 | 788 ms | 810 ms |
| 1080 | 1,207 ms | 1,317 ms |

The engine calculated the pictures, and fetching them from it cost as much or more. The time of the service that runs the engine is not even in the table.

### Three pictures that change at different times

So the page, the film, and what lies over the film each get a picture of their own.

| Picture | Written by | When |
|---|---|---|
| the page, with a hole | Blink, on the processor | when the page changes |
| the film's window | the 3D engine: converts, enlarges, and lays "over" on top | for each picture of the film |
| "over": captions, buttons, the page outside round corners | Blink, on the processor | when it changes |

"Over" is mixed in by the 3D engine, because the kernel copies whole points and cannot mix. Its colours are already multiplied by their opacity, so one formula is enough for each point: `over + film × (1 − opacity)`.

Chromium does the same with its compositor. We have none, but the door for it is still in Blink. If a `<video>` is given a layer, Blink paints no film and writes an entry into its list of painted things: this layer, in this box. That list goes from the lowest thing to the uppermost, so one walk through it answers what lies where:

```text
for each chunk of the painted page, the lowest first:
    if it holds a film's layer:
        turned, half transparent, or clipped by an odd form?  -> paint with the page
        else remember its box
    else, for each remembered film that it touches:
        does it mix with what is under it?                    -> paint with the page
        else it belongs to this film's "over"
```

"Paint with the page" is the way back. It is taken in the same call, before anything is shown, so a case that we do not handle costs time and shows no gap. This way back made it possible to begin with the easy cases.

On the laptop, a film of 720 lines took 905 ms of processor time in the page, and beside it 296 ms, `page` and `draw` together, with the same decoder.

## 4. Pictures on loan

With the video engine as decoder, one copy was left: from the engine's memory into the program. It goes away if the service `video` does not send points, but the number of a picture in memory that it shares. The 3D engine can read that picture directly.

```mermaid
sequenceDiagram
    participant P as page
    participant V as video
    participant D as draw
    participant K as kernel
    P->>V: decode, compressed bytes
    V-->>P: picture 7 is yours
    Note over P: waits for its moment
    P->>D: draw picture 7 into window picture 2
    D-->>P: done
    P->>K: show window picture 2 at moment t
    P->>V: picture 7 is free
    K-->>P: it was seen, these are free
```

The difficulty lies in who may write into which memory, and when. The service has 16 pictures for a film. Three rules were needed, and each has a mistake or a known danger behind it.

**Give each picture back exactly once.** Chromium passes pictures around between threads, drops some and holds others for a while. There is no single place in our code where a picture is done. So the return hangs on the end of the picture object itself: when the last owner lets go, the message is sent.

**Reserve the room before asking.** A question to the decoder can bring a picture. If all 16 are lent, the service would have to wait, and after 2 s it refuses the film. A paused film would reach that at once. So a question takes one of 16 places *before* it is sent, and the place becomes free when the picture comes back. In the first version only one of two kinds of question did so. The other one asks "is there another picture ready?", and it looked harmless. A film that stood still then held 39 pictures.

**Close after the last return.** Chromium closes a decoder when it wants another one, while pictures of the old one are still on the screen.

## 5. When the hardware says no in the middle

A decoder that is another program can refuse at any time: the service is replaced, or a film asks for more reference pictures than there is memory. Chromium goes on to its next decoder only if the first one fails *before its first picture*. Later, a refusal ends the film.

So our decoder changes over by itself. It remembers the compressed units since the last key picture that has been shown, at most 48 MB. On a refusal it opens the decoder that uses the processor, gives it those units, and drops the pictures that were already shown. It has to start at a key picture because every other picture is built from earlier ones.

The first attempt failed on the second unit. H.264 needs two small headers, SPS and PPS, before a key picture. Chromium inserts them only at the beginning and after a jump. They have to be taken from the head of the file and put in front of the remembered units.

Tested on Linux, with a stand-in that refuses unit 100 of 300: 299 pictures are chosen, none is dropped, and a jump works afterwards. How long the gap is on the laptop has not been measured.

## 6. Four numbers that were nearly understood wrongly

### Drawn 299, seen 0

The first report from the laptop about the way without copies said: 300 decoded, 0 dropped, 299 drawn. Its last number, *seen*, was 0. The kernel counts a picture as seen if the desktop has the panel and some point of the film's window is not covered. The screensaver had started, because nobody had touched the laptop for 300 seconds. A program gets its answers at the usual pace also when nobody can see it, so every other number looked healthy.

The test now sends the screensaver away, compares *seen* with *drawn*, and says "not a watched film" if they differ. It also asks the display engine, which can add up all points of each frame that it sends to the panel into a checksum. While the film stands still, one or two of 60 frames differ from the one before. While it plays, 29 to 31 do. A film with 30 pictures a second should give 30.

While checksums are read, the kernel may not rest, and a kernel that does not rest notices finished work sooner. So this check comes after the timed part and not during it.

### A film with nothing in it

With our first test film the engine seemed hardly worth it: 420 against 458 ms at 1080 lines. The film has a bar that moves over a grey area. A typical compressed picture of it has 163 bytes, and there is nothing to decode. Two new films show a flight into the Mandelbrot set with some noise. Their typical pictures have 10,726 and 21,115 bytes.

| Processor time for ten seconds | `page` | `video` | `draw` | Together |
|---|---|---|---|---|
| 720 lines, FFmpeg | 665 ms | – | 65 ms | 730 ms |
| 720 lines, engine | 97 ms | 355 ms | 75 ms | 527 ms |
| 1080 lines, FFmpeg | 1330 ms | – | 71 ms | 1401 ms |
| 1080 lines, engine | 112 ms | 399 ms | 80 ms | 591 ms |

FFmpeg's time doubles with the number of points. The way through the engine hardly grows, since no program touches the points. The kernel's own time is not in this table. A later version of the service needs less; its numbers are at the end of this section.

### An average since the beginning

The service gave the engine's own time as an average over all pictures since it had started, so every new film changed it only a little. Two such averages and their counts still contain the answer:

    (840 × 2809 µs − 540 × 1584 µs) / 300 = 5014 µs

For 1080 lines the engine worked 5.0 ms on a picture, while 8.1 ms passed until the kernel's answer. The engine writes a number into memory when it is done and sends no interrupt, and a resting kernel did not look there. The kernel now names a moment at which it will look again. For the films with much movement, 0.45 and 0.68 ms remain.

### Where the rest of the time went

`inside`, the time that a unit spends in the service, was still 3.3 to 3.9 ms longer than the engine's part. One reason was found and removed. A second explanation fitted the numbers and did not hold where it was tested.

*Two loops in JavaScript.* The service is written in JavaScript and runs in an interpreter. To find the parts of a compressed picture it looked for the bytes `00 00 01`, one step for about every third byte. With pictures of 163 bytes nobody notices, so the quiet films had hidden this, too. For 21,543 bytes the loop took 0.5 ms on our build computer. `indexOf`, which the interpreter carries out in compiled code, does the same search in 0.012 ms. A second loop took out bytes that H.264 puts in only so that no mark appears by accident. With both changed, reading a whole picture of 1080 lines takes 0.13 instead of 1.20 ms there. The list for the engine is also put together with less work now.

On the laptop, the service then needed 192 instead of 399 ms of processor time for the film of 1080 lines:

| Ten seconds, 1080 lines | `page` | `video` | `draw` | Together |
|---|---|---|---|---|
| FFmpeg | 1330 ms | – | 71 ms | 1401 ms |
| engine, before | 112 ms | 399 ms | 80 ms | 591 ms |
| engine, after | 111 ms | 192 ms | 71 ms | 374 ms |

That is 27 % of FFmpeg's way. Each row is one run, and the last one comes from a later kernel.

*Standing in line: an explanation that did not hold.* The browser sends up to four units at once. We concluded that 2 to 2.5 ms of each picture were time spent behind other units. A comparison seemed to support that: with one unit at a time from a script, 0.08 ms of `inside` had no name, and from the browser 0.73 ms, though with different films. Then the service got a counter for exactly this wait. It starts at the same moment as `inside`, when the service begins with a question. For 186 pictures from the middle of the film it gave:

| ms for a picture, 1080 lines | |
|---|---|
| waiting for other units, or for a free picture | 0.02 |
| reading the headers | 0.10 |
| the list for the engine | 0.58 |
| the engine, with 0.35 until that was noticed | 5.94 |
| without a name | 0.05 |
| `inside` | 6.69 |

While the film runs, a unit waits for next to nothing. The older numbers were means over the whole film with its beginning and a jump, where 16 units arrive quickly. A later run measured that part, too: each of the first 104 pictures waited 2.57 ms, and each of the next 196 waited 0.01 ms. Over the whole film this makes 0.9 ms a picture, less than half of the 2 to 2.5 ms. The rest belongs to a version of the service that no longer runs, and cannot be divided up afterwards.

What went wrong is easy to name. "Fits the numbers" was all that spoke for the explanation, and the control used another film. A counter around the suspected wait took a few lines, and should have come before the conclusion.

### A store that could not fill again

*Added on 26 December 2026. Linux only; the laptop has not run this yet.*

A YouTube video of 635 seconds lost between 1.0 and 2.1 seconds of its sound in its first minute, in each of five runs. Our player had 400 ms written in advance. The page's scripts, its layout and the writing of the sound share one thread, and one script of more than half a second used the store up.

That explains a short gap, but not two seconds. The notes of the player showed what followed. For about two seconds each turn of the thread took 70 to 180 ms, and in each turn the player wrote one block of 20 ms. More was heard than was written, so the store stayed empty long after the long script had ended.

The player now writes 900 ms in advance and up to five blocks in a turn. Three runs had 51, 0 and 30 ms of silence, and one of them was seen to reach the end of the film. On a very busy machine the sound still breaks off for seconds: turns of more than 900 ms empty any store of that size, and five blocks are only 100 ms. A thread of its own for the sound would not depend on the page at all.

The general point: a store in front of a busy thread needs two numbers. One is how long it lasts. The other is how fast it fills again, measured in turns of that thread and not in time.

## 7. What holds elsewhere

- If hardware decodes, count the copies behind it before you expect a gain.
- A film's picture, its page and its captions change at different times. Every system with a compositor or with display planes makes use of that.
- Whoever lends buffers reserves the room before the question, and for every question that can bring one.
- An error path of a library may work only at the beginning. Chromium's change of decoder is an example. Let a stand-in refuse unit 100 instead of unit 1.
- If you suspect a wait, put a counter around it before you conclude. An explanation that fits the total can still be wrong.
- Choose a test film by the bytes in a typical picture, and write that number beside the result.
- Say which claim a test has checked: decoded, drawn, shown at a moment, seen. For the last one there is an instrument on Intel's display engines, the checksum of each frame, and Linux uses it in its own graphics tests.
- In a simulator on a busy computer, a program's time is no measure. Our drawing took between 0.7 and 6 s there with nearly the same code.

## 8. What is open

- **Power.** Less processor time does not have to mean less power, because the engines also need some. A script measures the package and the whole laptop, three times for each way in turn, against a rest just before. The rule for the decision was written before: the engine becomes the default only if both numbers are lower by more than the spread.
- **A person.** Is the picture right, and does the tone fit it? On Linux the tone and its white picture were at most 31 ms apart in the recorded files. On the laptop nobody has listened.
- **A refusal on the laptop**, and how long the picture stands still.
- **Which picture for which moment.** A picture is chosen 33 ms before it is due. The kernel could say more exactly how long the way to the panel takes.

## 9. Where to look

In the repository: `book/kern/devloop/user/browser/blink/` with `media.cc` (player, source, loudspeaker), `video.cc` (decoder, loans, change of decoder), `layers.cc` (what lies where) and `regions.h` (shared memory); `book/kern/devloop/js/services/video/`; the ticket F12-MEDIA with its guide, its rules for passing and scripts 01 to 17; the diary entries 85, "How a picture finds its tone", and 107, "Drawn 299, seen 0". The records of the laptop are `notes/hw-runs/2026-12-25-cycle50-gen16-turns-video-beside.txt`, `-gen17-films-beside-the-page.txt`, `-busy-films.txt`, `-vp9-in-the-browser.txt` and `-busy-film-waiting.txt`.

Outside, all in Chromium 122.0.6261.171: `media/filters/decoder_stream.cc` (when a decoder may be changed), `media/filters/decoder_selector.cc`, `media/renderers/audio_renderer_impl.cc`, `third_party/blink/renderer/core/paint/video_painter.cc`, and `base/memory/platform_shared_memory_region_posix.cc`.

Related notes: [[PROJECT REPORT - F12-OS - What a video engine has to be told about a film]], [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]], [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]], [[PROJECT REPORT - F12-OS - Which sample is being heard now]], [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]].
