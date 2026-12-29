---
title: "F12-OS - Drawing the next Room picture before the display answers"
aliases: [F12-ROOM-PRESENT]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Drawing the next Room picture before the display answers

On the Framework Laptop 12, open the Paper desktop and choose Noise, a sound synthesizer. Enter its animated view, Room. Select GPU to draw with the graphics processor and press Sleep, a sound preset. Three animated figures move while a sound stream plays. The browser draws the surrounding controls. A separate drawing service renders the figures into an area that the desktop can display independently. What should the browser do in the interval between finishing one drawing and receiving confirmation that the display has taken it?

A generation identifies a kernel build and its embedded desktop assets. Generation 56 lets the browser send another drawing during that interval. With the temporary browser placement used for development, the display acknowledged 355 visible pictures in just over six seconds. The same application restricted to one outstanding request delivered 331 before that test and 309 after it. With ordinary processor placement, a separate run delivered 327. The distinction matters to anyone trying the installed system.

## Which delay can we change?

A panel refreshing sixty times a second starts a new refresh roughly every 16.67 milliseconds. A picture finished partway through that interval may have to wait. In the earlier [[F12-FRAME-SCHED]] investigation, waiting for a display boundary accounted for 6.2445 ms of a mean 6.7102 ms interval after copying. Checking for due answers more often could recover only a small part of that interval in that sample.

Consider a browser that sends one picture and waits for the answer before sending the next. The display determines when the browser can start the next request. Even if the drawing service is free, it has no new request from this producer. We changed the condition for sending. Once the browser has a free destination and the next geometry is ready, the preceding display answer can remain outstanding.

This change allows three activities to coexist. The controller can read one picture, another picture can await presentation and the drawing service can write a third. Each picture is a distinct region of pixel memory on the same surface, a numbered target that the desktop positions as a unit. At 875 by 983 pixels and four bytes per pixel the third picture adds 3,440,500 bytes before alignment. Both depths in the comparison used the same three-picture allocation. The experiment therefore isolates how many requests the producer can issue with that storage.

## Follow two questions through the kernel

The kernel gives a message expecting an answer a question number. For Room, the kernel carries that number from the draw through the request to show the picture. The browser can associate the final answer with the original page request. The following times in milliseconds share a trace origin on generation 55, surface 1026.

| Question | Picture | Submitted | Draw answered | Display answered |
|---|---:|---:|---:|---:|
| 169442 | 1 | 16.161 | 22.856 | 41.327 |
| 169493 | 2 | 32.019 | 37.849 | 57.824 |

Read down the submitted column and then across the first row. The second question entered the kernel 9.308 ms before the first display answer. By 37.849 ms even the second drawing had finished. The first request still had 3.478 ms to wait. These times demonstrate useful overlap. Subtracting either interval from an average frame time would overstate the evidence for a latency saving. Some of the next picture's work might otherwise have happened before submission, and the display still has fixed refresh opportunities.

The record comes from `kernel/owners.c` under `book/kern/devloop`. The script starts recording with `bench.owners({start:true})`. For each pair of consecutive rows it compares the younger submission time with the older reply time. The stronger test compares the younger draw answer with the older reply. Of 63 adjacent pairs in this sample, 59 passed the first test and five passed the stronger one. On generation 56 those counts were 20 and three. Each trace contains the first 64 submissions after recording starts. They span 1.055 s and 1.065 s respectively within the six-second windows. The page counters cover the whole interval.

## What makes a picture writable?

The browser and the display each know something the other cannot infer. The display knows which picture it took and which indices it can release. The browser knows about drawings it has already submitted that have yet to reach the display. An index can be absent from all display work and already have a writer.

Suppose picture 1 has just become current. The display reports indices 0 and 2 free. The browser has already submitted question 169493 for picture 2. If it accepts both indices, a later writer might overwrite picture 2 while that question is active. In `user/browser/dial.h`, each pending call records the page request identifier, kernel question, picture index and progress through the operation. The browser filters the returned list.

```text
on answer(number, free):
    locate the call for number
    retire that question
    available = indices in free
    for each other unanswered call:
        remove its picture from available
    answer the corresponding page request
```

For the example the returned bits are 101, with picture 0 at the right. Removing 100 leaves 001. A single pending counter could enforce a limit of two requests but could never tell us which index to remove. The two records also let answers arrive out of order. Canceling a page request suppresses its reply. The native surface remains alive until outstanding work drains. The host test exercises closing with two pending calls. The hardware reopen test observed zero pending calls at close.

## Why a second picture still depends on the first

Noise encodes the figures as geometry. The encoder can save bytes by referring to a prefix of the preceding mesh and supplying the changed suffix. The packet identifies its base by serial number. Two different pixel destinations therefore do not make two geometry packets independent.

In `js/services/desk/ui/tuner.js`, the Room receiver admits one encoder at a time. An asynchronous worker can finish the mesh before the receiver copies the packet into a new request body. Once that copy exists, the producer can advance its idea of the preceding mesh. At this point the service has yet to confirm that it can use that mesh. This prediction is what makes early submission possible.

The drawing service in `js/services/draw/service.js` serializes work through its existing promise chain, named `turn`. It checks the base serial and surface before reusing geometry. A missing base cannot be reconstructed from a suffix. A busy response closes the Room path for a fresh start. Failure invokes the page's unavailable handler. Closing changes a generation counter in the receiver, so a late response cannot reinstall the old surface. A new surface starts with one full picture before the second request is allowed.

Simply increasing the number of HTTP requests would leave both the ownership problem and the dependency on the previous mesh unresolved. Adding another drawing worker would require further coordination over that shared base. This experiment keeps the ordered service and overlaps its work with presentation.

## Measuring a visible result

The page counts a reply toward throughput only when the result reports `seen`. A request can complete without becoming visible. The measured quantity is elapsed page time divided by the change in this count. A separate kernel measurement follows each question from submission to its own reply. Neither measurement includes the time from a finger touching the screen to the panel emitting light.

### Why the first comparison failed

The first experiment contained a misleading control. We pressed Sleep once and sampled three six-second windows. In the final window the sound stream still existed, but its heard count started and ended at 352062. Its workload had changed. In a shorter test playback remained active. Two requests took 16.799 ms per visible reply versus 17.684 for the faster control, a difference below the project's one-millisecond floor. We returned to the planned six seconds and started Sleep for each interval. The same stream advanced by roughly 290,000 frames or more per interval at 48 kHz.

### Results with matched playback

| Generation and depth | Visible replies/s | ms per visible reply | Mean kernel request ms | Package mJ per visible reply |
|---|---:|---:|---:|---:|
| 55, one | 53.51 | 18.690 | 14.901 | 342 |
| 55, two | 58.96 | 16.962 | 19.684 | 269 |
| 55, one | 51.86 | 19.281 | 15.840 | 291 |
| 56, one | 54.97 | 18.190 | 13.069 | 341 |
| 56, default two | 59.01 | 16.947 | 15.855 | 320 |
| 56, one | 49.63 | 20.148 | 13.541 | 305 |

The two-request runs on generations 55 and 56 each cleared the project's one-millisecond improvement criterion against both surrounding controls. All completed page replies in these six windows counted as visible. The sound miss counter did not increase in any of them. Startup misses remain unresolved. Generation 55 used 269 mJ per visible reply at depth two, below both controls. Generation 56 used 320 mJ, between its controls. The apparent energy benefit did not repeat consistently. Package counters include work outside rendering and their sample boundaries extend slightly beyond the page counters.

A typical request spent longer in the kernel while the page received more visible replies per second. We allowed a request to enter earlier, extending its measured lifetime while reducing the delay before the next drawing. For an interactive application the next useful measurement is how old the pose is at presentation. A request can wait with a pose that has already become stale.

## Reproduce the result

The ticket is `ttmp/2026/12/28/F12-ROOM-PRESENT--pipeline-noise-drawing-and-presentation-across-three-pictures`. Start with commits `d14b9fc` and `13af214`. The Glimmung reader diary entry `notes/diary/2026-12-28-261-room-present.md` follows the two questions above.

- Run `scripts/02-live.py HOST fresh default open` with Python from the project root using the ticket path. The test starts Room, applies the temporary browser placement, compares one, default and one, then disables the placement.
- Save its output and pass the file to `scripts/03-summary.py`. Compare against `notes/hw-runs/2026-12-28-room-present-default.txt`. Use the sibling file ending in `fresh.txt` to find question 169442.
- With Room still open and GPU off, run `scripts/04-stock.py HOST`. It closes and reopens the surface before measuring with placement off. The observed 54.34 visible replies/s is a single installed-mode measurement. There is no corresponding single-request control in that mode.

The installed card holds generation 56 and the browser service uses image `browserpresent`. To inspect the single-request case manually, set `document.getElementById("cv").dataset.depth = "1"` inside the Noise frame. Delete that property to restore the default. Fluid remains available. The new behavior applies when Room uses the GPU.
