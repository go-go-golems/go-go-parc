---
title: Display synchronization and the cost of the Classic timing label
tags: [project, f12-os, graphics, compositor, profiling]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 1863272a85a8610d7865e39265449dfb1aac3d70
ticket: F12-DISPLAY-SYNC
---

# Display synchronization and the cost of the Classic timing label

Glimmung is a small operating system for the Framework Laptop 12. In its Classic desktop, two live applications can share a large preview and two thumbnails. One application, Pattern, produces pixels on the CPU. The other, Shaders, uses the integrated GPU. The compositor combines both pictures and the kernel arranges for the display to read the result. This study examines how much processor time the display path consumes and when that work delays a caller.

A previous [system profile](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/notes/hw-runs/2026-12-30-classic-perf-raw-final.json) contained `surface_bring` in 128 of 637 active-cycle samples (20.1%). That kernel routine assembles the visible portions of graphics surfaces and can submit copies to the GPU. In separate runs, the browser spent a median of 0.079 ms and 7.413 ms publishing a picture. One hypothesis was that the browser was waiting for those copies. Testing it required measuring which copy belonged to each wait.

**Across 362 matched pictures, no targeted receive following publication N overlapped the synchronous patch call for N.** Active CPU samples occurred in the patch path. The measurements do not separate preparation from completion checking. A controlled experiment identified a second source of display work. Classic changed a visible timing label after almost every frame. Sampling that label once per second during steady animation reduced total display requests from 219 to 128 over comparable two-second intervals, with essentially the same number of scene updates.

## Rendering, publication and display

A surface is an allocation that contains one or more image buffers. Each buffer is called a slot. Classic uses three output slots. It can write the next picture while the previous one is being processed. The kernel checks which slots can be reused, and the browser chooses a spare from the free list returned by the kernel. [OutputSlots](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/user/browser/scene_slots.h) also excludes the current writer. A spare cannot become available merely because an observer believes the display is finished.

A **serial** labels the contents of a particular picture. A **question** identifies an asynchronous request and its reply. The **display frame number** comes from the hardware counter. These values serve different purposes. Slot numbers repeat, successive requests can refer to the same display frame, and a picture can have a new serial while still using the same layout.

```text
Browser                                         Kernel
finish picture N and label its slot
send show request Q for N  ------------------>  accept and select the slot
start drawing N+1                               copy the required rectangles
                                                request a display buffer change
                                                observe the target frame number
receive answer to Q        <------------------  report free slots
submit picture N+1
```

The receive may occur before or after the answer becomes available. The browser has two places to collect it. The [main message loop](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/user/browser/glimmung.cc#L1473-L1474) accepts replies during normal dispatch. If the reply is still pending when the next picture finishes rendering, [Desktop::Present](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/user/browser/scene.h#L152-L190) asks for that answer specifically. A queued answer can be collected immediately. An outstanding answer requires the caller to wait.

This ordering determines the correct data join. A publication labelled N can cause a wait in the browser record for **N+1**. Reading the wait field on N would measure the preceding publication. Even a zero wait can contain useful information. It can mean that the main message loop has already handled the reply.

## Kernel events and buffer lifetime

The kernel chooses a published slot and installs it as the current source. In [surface_bring](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/kernel/surface.c), clipping and the set of regions missing from the selected display buffer determine the rectangles to copy. The kernel can use CPU copies, GPU copies or a combination. For a GPU copy the synchronous [graphics_patch path](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/kernel/graphics.c) prepares the command list and checks completion. The measured call includes setup and checking in addition to the transfer itself.

The copy must be far enough along for the destination to be used safely. The kernel also needs to know when it can reuse the graphics context. A hardware completion number alone does not settle every lifetime question. The existing code checks engine state as well and has recovery rules for failed copies.

Once the destination is prepared, [display_flip](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/kernel/display.c#L1167-L1195) requests the next display buffer. The kernel records a panel request. It then links the first copy of a selected visible turn to a frame number in `surface_told`. Here a turn is the kernel record for one offered picture. A later check in `finish_due` reads the display counter and determines whether the target frame has arrived. The reply point marks the decision to return the free list. Serializing, dispatching and collecting that message take additional time.

None of these software events measures light from the panel. The observation time includes any delay before the kernel checks the register. A shorter targeted receive can also result from the caller beginning the receive later.

## Profiler design and the failed first recording

The existing system profiler records CPU stacks and a bounded list of timestamped events on each logical processor. We extended [the same recorder](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/kernel/owners.c) with a synchronization filter. The regular graphics profile retains its previous events. The new filter connects the accepted serial, selected slot, synchronous patch call, flip association, display counter observation, reply and collection through the question number.

Each patch receives a question number only when a single layer has a selected, visible front with the matching slot and revision that has yet to be copied. This avoids assigning an unrelated copy by proximity in time. The diagnostic observes integer identifiers and timestamps. It does not retain a reference to the image.

The [first one-second attempt](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/notes/hw-runs/2026-12-30-display-sync-hw-probe1.txt) filled all 4,096 entries on CPU 0 and lost another 2,615 events. Most entries described unrelated message traffic. The trace also lacked an explicit collection for several labelled pictures whose replies had already arrived. Source inspection revealed the general message-loop path.

The revised [receive instrumentation](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/kernel/ucall.c) follows the one outstanding labelled publication in this workload, recording each targeted queue check and either type of collection. The next one-second trace contained 982 events with zero loss. We then used two-second recordings for comparisons. The three fixed-layout runs contained 1,810, 2,049 and 2,104 events. Each had a final incomplete turn, which we excluded. Each complete chain used one processor. The [analyser](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/host/displaysync.py) rejects event loss and reports unmatched turns separately. Concurrent independent labelled outputs would need additional tracking.

## Worked example for serial 4375

In the [first stable recording](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/notes/hw-runs/2026-12-30-display-sync-steady1.json), question 250579 refers to serial 4375, slot 1 on surface 5122. The kernel copied 1,920 × 1,116 pixels. The patch call lasted 630,441 ns. The first targeted receive check occurred after the copy and flip association. This single turn illustrates how to account for a receive. Its distribution across stages differs from the aggregate.

| Part of the receive | Elapsed time |
|---|---:|
| First check to observation of frame 965398 | 1,173,663 ns |
| Observation to reply point | 21,181 ns |
| Reply point to message collection | 1,286,430 ns |
| Total | 2,481,274 ns |

Serial 4376 recorded 2,489 µs around the browser operation. That wider interval includes the system call boundary and processing the free list. The difference here was 7.726 µs. Integer-microsecond truncation accounts for less than 1 µs of uncertainty. Among the 267 targeted receives on generation 20, the browser measured between 1.825 and 18.025 µs more than the kernel. The other 95 replies had already been collected.

For a stage beginning at A and ending at B, and a receive spanning W to C, the measured overlap is

```text
max(0, min(B, C) - max(A, W))
```

Compute this for each stage of each question before taking statistics. Subtracting two median durations loses the ordering information. The kernel call is synchronous on the same processor, so it can also delay the browser before the browser enters the receive. A result of zero overlap excludes that particular wait mechanism. It does not establish that the copy has no scheduling cost.

## Publication variance on the same layout

A screen interaction changed the layout during the first comparison. We retained those initial logs and repeated the full experiment on one output allocation. [The replay](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/ttmp/2026/12/30/F12-DISPLAY-SYNC--trace-display-copies-and-publication-waits/scripts/04-results.py) checks the serial, surface and slot against the browser log and verifies that the output size and allocation remained constant.

Main loop means the general dispatcher had already collected the reply and the targeted receive contributes zero. Already queued means Present found the answer on its first check. Initially blocked means the first check found no answer. Each median uses every matched picture, including those zero values.

| Enlarged application | Matched | Main loop | Already queued | Initially blocked | Median targeted receive, including zeros |
|---|---:|---:|---:|---:|---:|
| Pattern | 118 | 76 | 0 | 42 | 0.000 ms |
| Shaders | 122 | 19 | 3 | 100 | 7.442 ms |
| Pattern again | 122 | 0 | 3 | 119 | 8.251 ms |

The two Pattern runs alone show why a single median is inadequate. In the first, more than half of the replies had been handled before publication. In the return run, nearly every picture required a targeted wait. This experiment establishes the difference in delivery paths. It does not establish why their proportions drifted.

[The summed intervals](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/ttmp/2026/12/30/F12-DISPLAY-SYNC--trace-display-copies-and-publication-waits/sources/results.txt) show how the targeted checks overlapped each stage. The denominator is the sum of collection time minus first targeted check time over the 267 targeted receives. For each receive, only the portion after that first check counts. Of this total, 88.724% coincided with the interval from flip association to counter observation, 0.297% with the interval from observation to the reply point and 10.978% with the interval from there to collection. The rounded percentages sum to 99.999%. The median patch call was 0.631 ms and the 95th percentile was 0.690 ms.

Separate cumulative surface counters cover a wider interval, including recording setup and retrieval. Across 480 replies they averaged 10.959 ms from the completed display update request to the estimated frame boundary, 0.448 ms from that estimate to observation and 0.047 ms to the reply point. The estimate uses the frame and time registers. These aggregates support refresh pacing as an explanation for much of the delay. They cannot assign the estimated boundary to an individual targeted wait.

## Desktop damage caused by instrumentation

The three recordings contained 382 inclusive samples in `surface_bring` among 2,143 active-cycle samples. Of these, 156 fell inside panel request intervals linked to a new scene turn. Within that group, 149 fell inside explicitly matched patch calls and seven fell outside those matched calls. Looking at the broader [panel request intervals](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/ttmp/2026/12/30/F12-DISPLAY-SYNC--trace-display-copies-and-publication-waits/scripts/05-panel.py) placed the remaining 226 in requests without a newly linked scene turn. These approximate intervals use the display event timestamp and a duration rounded to microseconds. A request counts software work and can share its target refresh with another request.

Classic displays the most recent render duration in the toolbar, rounded to milliseconds. Even with a fixed layout, successive durations can differ. This pattern is consistent with the changed text node causing a desktop repaint while the same scene remains visible. The trace itself records display work, without identifying individual DOM nodes. To test this explanation we [held just that string constant](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/ttmp/2026/12/30/F12-DISPLAY-SYNC--trace-display-copies-and-publication-waits/scripts/06-label.py). The node retained its size and position. The applications kept drawing. The test removed the temporary override in a cleanup block.

| Two-second Pattern run | Total display requests | Linked to a turn | Other requests | Active samples in `surface_bring` |
|---|---:|---:|---:|---:|
| Original label | 219 | 122 | 97 | 135 / 701 |
| Held constant | 125 | 122 | 3 | 52 / 528 |
| Original label restored | 216 | 116 | 100 | 122 / 717 |
| Generation 21 sampled label | 128 | 123 | 5 | 42 / 494 |

The [return control](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/notes/hw-runs/2026-12-30-display-sync-hw-label.txt) is important. Panel work rose again when text writes resumed. The [deployed change](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/book/kern/devloop/js/www/desktop/classic/scenes.js#L151-L166) updates the displayed duration at most once per second while the layout is reused. It shows a new layout immediately and continues updating the underlying per-frame result before applying the display limit. Using the animation timestamp avoids an independent timer. A static scene need not wake just to update a number.

Comparing the original Pattern run with the deployed sampled label, other requests fell from 97 to 5 (94.8%) and total requests from 219 to 128 (41.6%). [The Shaders preview](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/notes/hw-runs/2026-12-30-display-sync-hw-sampled.txt) also produced 128 total requests and five other requests. The static desktop remained at serial 681 over four seconds. In the deployed runs the median receive including zeros was 6.749 ms for Pattern and 7.124 ms for Shaders, with 122 matches each. The largest difference between kernel and browser receive intervals in these additional runs was 284.232 µs at Pattern serial 135. The records leave the cause of this outlier open. No change was made to slot release, display counter checks or recovery. The short recordings do not establish battery savings or end-to-end latency improvements.

## Reproduction and remaining questions

From the repository root, run the following to inspect a saved trace and reproduce the main comparison.

```sh
python3 book/kern/devloop/host/cycles.py sync notes/hw-runs/2026-12-30-display-sync-steady1.json
python3 ttmp/2026/12/30/F12-DISPLAY-SYNC--*/scripts/04-results.py
```

With the matching build on the laptop and Classic showing a live strip, `host/cycles.py capture HOST FILE --sync --seconds 2` from the devloop kit records another trace. The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/1863272/ttmp/2026/12/30/F12-DISPLAY-SYNC--trace-display-copies-and-publication-waits/index.md) includes the browser collector, repeatable label experiment, design, review and diary.

The next measurement should record the age of each source revision at the target refresh. That would distinguish a picture rendered early and held for a refresh from one rendered just in time. An asynchronous copy design would also have to keep every outstanding source and destination valid through completion and recovery. The present measurements justify removing redundant desktop damage while leaving that lifetime protocol intact.
