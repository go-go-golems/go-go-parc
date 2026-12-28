---
title: "F12-OS - Choosing pictures in a userspace compositor"
aliases: ["F12-USER-COMPOSITOR"]
tags: [project, glimmung, graphics, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which picture should the screen show next?

In the first silent run of Noise on generation 43, the browser counted 254 visible pictures. The window manager selected 227. Did the kernel bypass the window manager 27 times?

The records show no bypass. First we need to distinguish three events. A program submits a picture. The window manager chooses a submission. Later, the display code reports a frame containing the picture. These events can fall into different measurement intervals. Even counters that describe the same event can disagree if one counts from the start of a program and another counts from the last read.

We moved the second event into the desk service in Glimmung, our operating system for the Framework Laptop 12. Across eight intervals the desk made **2,137 live choices**. No decision reached its deadline unanswered. Each offer on this workload contained exactly one eligible picture. That last observation changes what we should optimize next.

## What moves between processes?

In Noise, the local browser displays a room whose inhabitants move while instruments play. The drawing service produces a picture for a window. The window's storage is called a *surface*. Surface 514 in the first run belonged to the browser. It held two pictures, each 874 by 982 pixels. The surface describes the storage. A *slot* identifies one picture within that storage.

The number of a slot alone cannot say which drawing is there. A producer may use slot zero for one drawing, use slot one for the next drawing and reuse slot zero a fraction of a second later. Glimmung calls a particular request to display a slot a *turn*. The kernel assigns a submission order to each turn. The service can select that order without seeing a single pixel.

Consider this worked example with two pending turns. Each holds a complete image. A small list of rectangles describes the parts that changed since the previous one. This list is called *damage*. It lets the compositor limit the area it copies.

| Turn | Slot | Region changed |
| --- | --- | --- |
| 41 | 0 | upper half |
| 42 | 1 | lower half |

Suppose the display still contains the picture before turn 41. If we choose 42, its slot already contains both changes. Copying only the lower half leaves the old upper half on the display. We must copy the union of the two damage lists from slot one. In general we include every change since the last displayed turn through the chosen one. If we choose 41, we copy the changes through 41 and leave 42 waiting. A choice of picture and a choice of regions to update are distinct operations.

The kernel still handles the geometry of this copy, tracks the images the display engine can read, and updates the affected regions. The desk program runs in its own address space and controls the choice among eligible turns. This is the first part of moving composition policy into userspace.

## When is a turn eligible?

Let the current display frame start at time B, and let P be the interval between refreshes. The next frame starts at B + P, the following one at B + 2P. Their midpoint is B + 1.5P. A requested display time up to and including that midpoint can use the next frame. A later request waits.

For example, with a frame starting at 100 ms and a 16 ms period, the next two starts would be 116 and 132 ms. A request for 123 ms is closer to 116. The 124 ms midpoint is a tie and goes to 116. A request for 125 ms is closer to 132. The kernel can apply this test with its existing display clock. Once at least one turn passes, the kernel records which entries of the eight-turn queue passed together. Only that set appears in the offer.

The sequence below uses illustrative window and offer numbers. The service initiates the first call. The kernel retains that question while the queue is empty. The decision timer starts when the kernel freezes an eligible set, so the time spent waiting for the first picture uses none of the decision period. This arrangement allows the loop that runs the service to keep scheduling other programs.

```text
desk service                      kernel
offer() ------------------------> retain the question
                                  freeze candidates for window 9
         <----------------------- [9, 6, 41, 42]
choose(9, 6, 42) ---------------> check window, offer 6, turn 42
         <----------------------- true
                                  merge the damaged regions
                                  take slot 1 for the next frame
                                  report the frame to the producer
```

A new submission may arrive while the desk considers the first two. The kernel freezes a bit for each eligible turn in an eight-entry queue. Submission 43 cannot join offer 6 after the service received it. The kernel checks membership again when the reply arrives. It also checks that the caller is the current built-in desk. An independent laptop probe received the message `only the desk can request pictures`.

A separate offer number matters even when the window and turn numbers match. If the desk selects turn 41, turn 42 can appear in a later offer. A late reply referring to the first offer has no authority over the second. Replacing a window's storage cancels its live offer. Exiting the desk cancels outstanding offers and lets the existing display path resume.

## How does desk choose?

The desk currently prefers the most recently submitted eligible picture. Storage order has no relationship to age. When a producer reuses a queue entry it can put a newer turn earlier in the array. The comparison must also work when a 32-bit order counter goes from 4,294,967,295 to zero.

```javascript
function newestTurn([surface, token, first, ...others]) {
  let winner = first;
  for (const order of others)
    if (((order - winner) | 0) > 0) winner = order;
  return [surface, token, winner];
}
```

The operation `| 0` converts the difference to a signed 32-bit integer. Subtracting 4,294,967,295 from zero yields a difference whose bottom 32 bits are one. Zero therefore wins. This comparison assumes that the orders being compared span less than half a counter cycle. The kernel already uses that assumption when deciding which damage to include.

We tested the function from the running service's source file against all 255 nonempty subsets of eight orders. For each subset we used forward and reverse order, with starting values near zero, the signed boundary and the unsigned boundary. All 1,530 cases passed.

## Why the deadline is part of scheduling

A retained question by itself does not tell the rest of the kernel when to sleep. Before this change an eligible turn needed immediate attention. If it kept that status after an offer, the main loop could repeatedly wake itself to process a turn while waiting for another process to answer.

The kernel now schedules a fresh pass on creating an offer. While the desk considers it, the surface's next deadline is the instant the offer was created plus one display period. Processing an accepted choice makes the surface immediately due again. A choice processed at or after expiry is stale. If no choice arrived, at expiry the kernel reevaluates eligibility and chooses the newest turn then available. That can include a turn submitted after the original offer. Waiting another period would cost another refresh opportunity.

This deadline bounds the time allowed to decide. Even a prompt answer can miss the next physical refresh when the offer begins near a frame boundary. We measured the decision path and the system's display replies. We did not measure light emitted by the panel.

## What the laptop actually exercised

Generation 43 ran the local room with animation alone and with an instrument playing. The capture names identify processor placement settings. Both threads and helpers allowed browser helper threads to run on secondary processors. All extended that eligibility to the whole browser. Off disabled this distribution. In the raw files the playback label is `sleep`, the name of a sound. The laptop remained awake.

| Capture | Sound | Desk choices | Surface reports | Mean submission to selection (µs) |
| --- | --- | ---: | ---: | ---: |
| threads | silent | 227 | 227 | 249.1 |
| threads | playing | 293 | 294 | 982.7 |
| all | silent | 218 | 218 | 71.2 |
| all | playing | 245 | 245 | 79.8 |
| off | silent | 295 | 294 | 431.4 |
| off | playing | 287 | 287 | 1,144.3 |
| helpers | silent | 241 | 241 | 312.4 |
| helpers | playing | 331 | 332 | 914.9 |

For each interval we divided the increase in `selectUs` by the increase in `replies`. The clock starts when the kernel records a show request and ends when the kernel commits a turn for display. The interval includes eligibility delay, scheduling, service execution and the return trip. It excludes the later wait for a reported display frame. Thread placement varied across captures. GPU work ran concurrently with the decisions. The data cannot isolate the cost of an individual message or establish a speedup from the change.

We can now resolve the discrepancy at the beginning. Reading `windows.costs()` clears its counters. The inner browser readings are cumulative. The first browser reading was 30.

```text
outer sample       6,111.003 ms     desk picks                 227
  inner sample     6,016.900 ms     browser seen    254 - 30 = 224
outer sample                        surface shown   257 - 30 = 227
```

The browser measurements omit about 94 ms of the outer interval. Three more frames in the longer sample are consistent with these different boundaries. In that outer interval the surface itself recorded exactly 227 newly reported pictures. In three other intervals the two outer counts differ by one. A selected picture can be reported across an interval boundary. The aggregate counters do not identify which individual pictures crossed it.

Across all eight intervals, the count of expired offers was zero. So were the counts of stale decisions, superseded turns and offers containing several candidates. The absence of competing turns matters. The deskPicks counter increases when the kernel consumes an accepted decision. A separate deskFallback counter measures expiry. With only one candidate, however, the displayed image alone cannot show that the service could change the outcome.

The controlled-clock test addresses that ambiguity. It submits two eligible pictures and directs the kernel to select the older one. The front slot changes to the older picture. The remaining turn receives another offer. The test also submits a new turn after the offer and attempts to select it early, replays a decision with an expired token and withholds a reply through the deadline. Those checks passed among 67 surface checks on the host. The host proves that the choice is effective. The laptop establishes that real service replies reached the renderer in time during these samples.

## The next experiment

For the measured workload, every message asked the service to select the only eligible picture. A useful experiment would let the desk authorize that case at registration and ask it to choose only when several pictures qualify. Keep the live choice for contested turns and repeat the forced older-picture test. Hold processor placement and drawing input fixed. Compare submission-to-selection time, visible update rate and processor awake time. A smaller selection interval may leave visible update rate unchanged if frame timing dominates.

## Reproduce the analysis

The F12-OS repository is `/home/manuel/code/wesen/2026-12-24--f12-os`. The implementation is commit `c8912c4`. Section 23.7 in commit `7a06ffc` includes a damage exercise.

- In `book/kern/devloop/js/services/desk/service.js`, follow `presentPictures` into `newestTurn`.
- Under `book/kern/devloop/kernel`, inspect the desk check in `names.c` and the offer, decision, damage and deadline paths in `surface.c`. The controlled experiment is `selection` in `book/kern/devloop/host/surfacetest.c`.
- Under `ttmp/2026/12/28`, the F12-USER-COMPOSITOR ticket contains the design, diary and scripts. From the repository root run `python3 ttmp/2026/12/28/F12-USER-COMPOSITOR--*/scripts/04-samples.py`. The other ticket F12-ROOM-FRAME records the sampling order in `scripts/02-live.py`.
- The logs start with `notes/hw-runs/2026-12-28-frame-ownership-`. The suffixes are `integratedboot.txt`, `access.txt`, `threads.txt`, `all.txt`, `off.txt` and `helpers.txt`.

Check the first silent row for 227 selections and 227 new surface reports. Then inspect the races column. Its zeros explain why even a perfect match between those two counts leaves the choice between competing turns untested on the laptop.
