---
title: "F12-OS - How long a displayed picture waits for a reply"
aliases: [F12-FRAME-SCHED]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How long a displayed picture waits for a reply

A drawing request in Noise spent 5.018309 ms between the kernel recording a desktop copy and preparing the browser's reply. A second request spent 4.720139 ms there. The measurements came from generation 50 of Glimmung on the Framework Laptop 12. A generation number identifies a boot of the kernel. Two boots can run the same image. These two individual requests motivate the experiment. The later averages describe different requests and cannot reconstruct these two examples. Five milliseconds would be valuable in an application trying to present sixty pictures per second. How much of it can a different scheduling decision recover?

In generation 51 we changed when the kernel checks for completion. A request that was ready could receive its answer during a service retry. In a six-second interval the mean time between observing eligibility and preparing the reply fell to sixteen microseconds. The browser still saw about one reply every twenty milliseconds. Understanding that result requires following a picture across two independent sequences of events, the display's refresh cycle and the kernel's passes through its work loop.

## What the browser is waiting for

Noise draws an animated room while playing a sound preset called Sleep. The local browser supplies geometry to the drawing service. That service submits work to the GPU. When it finishes drawing, the desktop still has to choose the window picture to include in the screen image.

A surface is a numbered target for those pictures. A request to show one picture occupies a record called a turn. The record carries a question number which the kernel uses to match later calls to the same request. It also carries the picture index. When the answer arrives, the browser learns which pictures it can use again.

The state transitions in `book/kern/devloop/kernel/surface.c` define the scheduling problem.

| State | Work still required |
|---|---|
| WAITS | The desktop must select this picture or replace it with another. |
| TOLD | A picture was selected. The target display frame must arrive. |
| DONE | The service can collect the result. |
| NONE | The record is available for a new request. |

The ordinary transition is WAITS → TOLD → DONE → NONE. The desktop selection function `take` makes a waiting picture TOLD. The later copy notification `surface_told` records the frame assigned by the display path. The completion function `done` sets DONE, and `surface_show` collects the result and frees the record. A replaced request can go directly from WAITS to DONE with a zero presentation time. A hidden picture can still be paced to the next frame. Counting either alongside copied, visible pictures would make the interval ambiguous. The measurement includes turns with a visible selection, a copy marker, a nonzero presentation time and a completed reply.

## The two clocks

The display advances a frame counter. Its clock register and the timestamp of the most recent frame start allow the kernel to estimate how long the current frame has been running. See `display_beat` in `kernel/display.c`. The driver reads the frame number before and after the timestamp reads. If the number changes during that sequence, the two timestamps might describe different frames. The driver takes another sample.

The difference of the display timestamps is an age in microseconds. Multiplying by 1000 and subtracting from the kernel's nanosecond clock estimates the beginning of that frame in kernel time. If the kernel observes the target several frames later, it subtracts the intervening periods. The estimated period comes from the programmed line time and vertical total.

Selection in `take` sets a target one frame ahead. If the desktop copy finishes late, `surface_told` can advance the target. A predicted time can guide when to read the hardware. The frame counter decides eligibility. For a short wait, subtracting the target number from the current number in unsigned 32-bit arithmetic and interpreting the result as signed handles wraparound. If the target is zero and the current number is 4,294,967,295, the signed difference is minus one. The request must wait.

## How a pending call can finish earlier

The loop in `kernel/bench.c` runs programs and retries kernel service calls before the regular screen pass. In `kernel/names.c`, the window service calls `surface_show`. If the turn is still TOLD, the original service returns WAIT. A later screen pass can mark the turn DONE. Preparing the reply then requires another service retry.

```text
Regular pass
    poll pending request → WAIT
    screen pass observes target → DONE
    poll pending request → answer

Check during retry
    poll pending request
        predicted time reached and copy recorded
        read actual counter
        target reached → DONE → answer
```

The experiment adds the second observation opportunity. Both callers use `finish_due`. A check that is too early updates the prediction and leaves the request pending. A completed turn cannot be completed again. The regular screen pass still handles requests even if their clients are not polling.

The simplest implementation would leave completion entirely in the screen pass. We kept that as the default. Moving the whole screen pass ahead of service execution would change the treatment of unrelated work. An immediate answer at copy time would bypass the target check. The local check lets us test the effect of reply scheduling while preserving the presentation rule.

## Separate the intervals

For every qualifying reply we recorded the time of the copy notification C, the estimated target frame start F, the observation of readiness D, and preparation of the reply R. The display clock and the kernel clock have different precision. A copy can also finish after the target frame began. To measure only the interval after the copy, define E as the target time limited to the interval from C to D.

```text
kernel clock       C                    D        R
                   |                    |        |
display estimate   |          F         |        |
                   |          |         |        |
bounded intervals  C -------- E ------- D ------ R

E = min(D, max(C, F))
time waiting for the display = E − C
time until observed         = D − E
time until answered         = R − D
```

The sum is always R minus C. Estimates later than D increment a separate counter so that clamping cannot hide systematic clock disagreement. We saw none in the measured intervals. This decomposition describes the software's estimate of a frame boundary. It cannot establish when a particular pixel changed on the panel.

Open `windows.list()` in the bench, the developer's JavaScript interface to the running system. In the recorded output for generation 51, find surface 514. The counters are cumulative. Subtract the earlier boundaryNs from the later value, divide by the change in timedReplies, then divide by one million to get the mean display wait in milliseconds. Repeat with observeNs and answerNs.

## One continuous sound stream

The experiment held placement fixed. The browser leader and helpers could run on two additional large logical processors. The Room remained visible while one Sleep stream played. We sampled the original policy, enabled the extra check with `bench.frameSchedule(true)`, and restored the original policy. Each browser observation lasted about six seconds. Each policy had half a second to settle before measurement.

Before the run we chose the project's one-millisecond threshold for a meaningful change in visible spacing against each control. We also divided the change in processor package energy, converted from hardware counter units to millijoules, by visible replies. This ratio includes all work on the package. The controls help detect drift during playback.

| Generation 51 | Regular | Retry | Regular again |
|---|---:|---:|---:|
| Timed kernel replies | 297 | 297 | 311 |
| Completed during retry | 0 | 244 | 0 |
| Mean display wait, ms | 6.2445 | 6.5706 | 6.4690 |
| Mean observation delay, ms | 0.2089 | 0.2714 | 0.2223 |
| Mean answer delay, ms | 0.2569 | 0.0158 | 0.1970 |
| Browser visible replies | 294 | 294 | 308 |
| Browser spacing, ms | 20.670 | 20.547 | 19.593 |
| Package mJ per visible reply | 376.517 | 328.801 | 319.307 |

Why were there 297 timed replies but only 294 browser observations in the middle? The sampler takes the first kernel snapshot, reads the browser count, waits six seconds, reads the browser count again and takes the final kernel snapshot. Replies during either gap between browser and kernel reads count only in the outer interval. The software also counts replies in different places. Mixing denominators would give an inaccurate mean.

In the first interval, 6.2445 of 6.7102 ms elapsed waiting for the reconstructed display boundary. That is about 93 percent of the measured interval. The two short examples from generation 50 are individual observations made earlier. The generation 51 measurements establish the distribution of time across this later workload. They cannot recover missing timestamps for the earlier questions.

The additional check let 244 of 297 turns finish on retry. The mean observation delay rose slightly. Most of the remaining opportunity after observation had already been eliminated. The visible spacing beat the first control by 0.123 ms and trailed the second by 0.954 ms. Our decision rule required a gain of at least one millisecond against both controls. Energy per reply also fell between the controls. We left the regular pass enabled by default.

## What changed with the new queues?

Generation 52 introduced per-processor ready queues. We repeated the same experiment before running scheduler stress tests. The three visible rates were 51.723, 52.679 and 56.043 replies per second, respectively. The middle interval completed 286 of 317 requests during retry. Its mean answer delay fell to 0.0073 ms, with 6.2975 ms still spent waiting for the display. The control at the end was again faster than the middle run. The comparison between boots includes differences in the evolving scene and machine state. These observations do not isolate a queue speedup.

## An audio counter that changed the interpretation

An audio stream counts missing frames when it must supply silence because data arrived too late. The three measured intervals on each of generations 51 and 52 had zero change in that counter. Yet the first observation on generation 52 already reported 16,944 missing frames. At 48 kHz that is 353 ms of accumulated silence. The counter alone cannot say whether those frames were consecutive or whether they coincided with audible program content. Generation 51 began its first interval with 53 misses.

We repeated startup with extra observations. Restarting playback in the existing Room added no misses. On a fresh boot of the same kernel image, generation 53, the counter stayed at zero through the first Sleep click and rose to 2,308 while the stream paused and resumed. In generation 54 we disabled secondary placement after opening Room. The count rose from zero to 213 between opening Room and sampling GPU mode before the click. It stayed there through playback. These are distinct onset times. The observations show that misses can occur with placement disabled too. They do not establish what caused the original 16,944 or exclude a contribution from scheduling. The frame retry was off during the extra startup checks.

## Reproduce the measurements

Commit de56873 contains the kernel changes and controlled test. The scripts under F12-FRAME-SCHED use the existing Room sampler from F12-ROOM-FRAME. From the repository root, run the following commands against recorded inputs.

```sh
ticket=$(echo ttmp/2026/12/28/F12-FRAME-SCHED--*)
prefix=notes/hw-runs/2026-12-28-frame-sched
tools/careful.sh sh "$ticket/scripts/03-check.sh"
python3 "$ticket/scripts/04-summary.py" "$prefix-base.txt" "$prefix-queues.txt"
```

The host test exercises the actual completion and cost functions with synthetic display beats. It checks wraparound, early arrival, duplicate completion, a late copy, a future estimate and hidden pictures. The hardware analysis checks a stable surface and stream identifier, advancing audio and a nonzero population of qualified replies. For a new measurement, run `scripts/01-live.py HOST open` with Python after boot. The script configures browser placement and restores both optional policies to off. Use `scripts/07-start.py` for the additional audio observations.

As an exercise, suppose the desktop finishes its copy at 13 ms, the target frame began at 12 ms, the kernel observes that at 14 ms and prepares the answer at 15 ms. There are two milliseconds to account for. The clamped boundary is 13 ms, leaving one millisecond for observation and one for the answer. Now consider a second request prepared while the first awaits presentation. Suppose picture 0 is still displayed, picture 1 is awaiting its target, and picture 2 is free. Can the browser draw into picture 2 before receiving the reply for picture 1? Inspect the free-picture mask in surface_show and the browser's record of outstanding requests before deciding.
