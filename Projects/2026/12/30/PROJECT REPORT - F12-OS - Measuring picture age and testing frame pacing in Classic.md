---
title: Measuring picture age and testing frame pacing in Classic
tags: [project, f12-os, graphics, compositor, profiling]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: fd2fe2c
ticket: F12-FRAME-PACING
---

# Measuring picture age and testing frame pacing in Classic

Classic is a desktop environment in Glimmung, an operating system for the Framework Laptop 12. Its Scenes view can display several running applications at once. The desktop can submit a combined picture for every refresh while one application supplies the same image twice. The frame rate alone cannot tell us how recently each application updated the pixels we see.

This investigation extends the Glimmung system profiler to measure each input's age at the scheduled refresh. It also tests whether delaying composition lets the browser acquire a newer image. Across five recordings with 611 complete outputs, the target counter advanced consecutively within each recording. A 3 ms delay shortened the time spent waiting for the previous publication. It did not reliably make the inputs younger. **Generation 22 ships the age instrumentation and retains the existing scheduling policy.**

## Rendering and publication in Classic

The experiment uses two applications. Pattern writes pixels with the processor and Shaders draws with the integrated graphics engine. Pattern occupies the enlarged preview. Both applications also appear in thumbnails. Three placements therefore need two independent input images.

Each application publishes buffers through a surface. A slot identifies physical storage within the allocation. A producer can eventually write another image into that slot. To distinguish successive contents, the kernel assigns each accepted submission an order. Once selected, that order becomes the front revision. The browser records each pair of surface number and revision in its [import list](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/book/kern/devloop/user/browser/scene_executor.h#L490-L516).

The browser sends the geometry and input references to Draw. It labels the finished output with an increasing serial and requests display through another surface. This request is a question with a kernel-assigned number. When the next output finishes rendering, [the browser](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/book/kern/devloop/user/browser/scene.h#L152-L188) may still be waiting for the previous question's answer to identify reusable slots.

```text
Producer       submit A       submit B
                   |              |
Kernel         select A       select B
                   |              |
Browser            +--- import ---+
                         render N
                         submit N  -----------> kernel selects N
                         render N+1             request display
                         receive reply to N     observe target counter
```

The diagram shows dependencies. In particular the last two events need not happen in that order. The main event loop can collect the reply before the next render ends. If that occurs the targeted receive contributes zero time. A large reduction in the measured receive can therefore mean that the browser arrived at the receive later.

## Defining the age of an imported image

For an imported revision R in an output N, use two timestamps from the kernel's clock.

- A(R) is the time the kernel accepts that submission. It excludes work that produced the pixels before submission.
- B(N) is the estimated beginning of the output's target refresh. It comes from the display counter and time registers, adjusted if the kernel observed the target after another refresh had begun.

We define revision age as B(N) − A(R). The measurement starts after simulation and drawing and ends at an estimated boundary. It cannot determine physical input latency, scan position or pixel response time.

A third timestamp, S(N), marks acceptance of the combined picture. It gives a useful decomposition.

```text
age(R,N) = [S(N) − A(R)] + [B(N) − S(N)]
             before output     after output
             submission        submission
```

The first interval includes any time waiting for the producer's picture to be selected, time until the browser imports it, rendering, and any wait before the next output submission. The second interval is common to both inputs. Adding the two parts for a single picture gives its age. Adding medians of the two distributions does not generally recover the median age.

## Kernel instrumentation and clock reconstruction

The previous synchronization profiler already recorded labelled questions, selected slots, copy calls, target frame numbers and reply delivery. [The new kernel events](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/book/kern/devloop/kernel/surface.c) reuse that recorder and its synchronization filter. Event 22 records the surface and submission order. Event 23 records the output question and the low 32 bits of the estimated boundary in nanoseconds. Each event also carries a timestamp from the recorder.

Using the low word avoids enlarging the existing event records. A 32-bit nanosecond value wraps in approximately 4.295 seconds. The analyser uses the nearest occurrence relative to the event timestamp. For an event at time T with recorded word L the calculation is

```text
offset = ((L − T + 2^31) mod 2^32) − 2^31
boundary = T + offset
```

This reconstruction requires the actual difference to be less than half a wrap. The controlled workload has a one-second browser show timeout. The analyser rejects reconstructed offsets outside that timeout. A low word alone cannot expose an arbitrary number of lost wraps. The frame counter uses a separate modular calculation, because it advances in refresh periods rather than nanoseconds.

[The host analyser](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/book/kern/devloop/host/displaysync.py) uses the output question to look up the boundary. It checks the browser serial, output surface and slot, then looks up the submission time of each imported revision. It rejects event loss, inconsistent identifiers, missing interior revisions and impossible time ordering. Initial revisions already current when recording began can lack a start timestamp. Their ages are omitted and coverage is reported. A revision used twice contributes two measurements.

## Estimated boundary age on the laptop

Open [the baseline profile](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-base.json). Output 134, question 38393, imported Pattern surface 771 at revision 582 and Shaders surface 1028 at revision 585. Output 135, question 38460, imported Pattern 582 again and Shaders 588.

| Quantity | Output 134 | Output 135 |
|---|---:|---:|
| Estimated boundary, boot ns | 17,065,225,437,109 | 17,065,242,103,598 |
| Pattern acceptance, boot ns | 17,065,181,533,225 | 17,065,181,533,225 |
| Shaders acceptance, boot ns | 17,065,197,553,308 | 17,065,217,061,608 |
| Pattern age | 43.904 ms | 60.570 ms |
| Shaders age | 27.884 ms | 25.042 ms |

The boundary advanced 16.666489 ms. Pattern's image aged by that exact interval. The two Shaders submissions were 19.508300 ms apart. Its image therefore became about 2.842 ms younger. The order numbers are global, so the difference between 585 and 588 does not imply that Shaders produced two unused pictures. Counting unused submissions requires checking actual recorded submissions for that surface.

## Scheduling experiment

Classic already coalesces source damage and requests an animation callback. The [experiment](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/ttmp/2026/12/30/F12-FRAME-PACING--measure-picture-age-and-schedule-classic-frames/scripts/01-trial.py) temporarily wrapped the source notification, delaying only the surface-change case. A pending timer collected repeated notifications. Other causes continued through the normal path. The cleanup block restored the callback and forwarded any outstanding notification. No display permission, ownership check or hardware deadline changed.

The baseline median period was 16.666 ms. For each output we summed its browser render time and its interval from output acceptance to flip association, when the kernel links that output to a display flip. The 95th percentile was 10.561 ms. The difference of 6.105 ms is nominal room within one period, excluding dispatch and waiting. We tried half that amount, rounded down to 3 ms, leaving the remainder for scheduling variability. This is a test of a fixed delay. It does not predict the phase of the next hardware refresh.

The [design](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/ttmp/2026/12/30/F12-FRAME-PACING--measure-picture-age-and-schedule-classic-frames/design-doc/01-frame-age-and-refresh-scheduling-in-classic.md) required a median improvement of at least 1 ms for one input against both neighbouring controls without a material regression for the other input or the upper tail, and without increased target misses. The threshold comes from the project's minimum timing improvement worth pursuing. The trial would have to repeat before changing production scheduling.

## Measured results

All recordings used the same output allocation on the internal panel. Each interval was nominally two seconds, with normal CPU placement. The number of matched outputs varies because the timeline includes setup around the active sampling interval. The table reports medians and nearest-rank 95th percentiles in milliseconds. The wait column is the median kernel interval for a targeted receive, including zeros from general message-loop delivery. A reply can arrive before the browser tries to receive it. Shorter waits alone cannot establish faster kernel service.

| Run | Outputs | Pattern median / p95 | Shaders median / p95 | Targeted receive wait |
|---|---:|---:|---:|---:|
| Baseline | 122 | 51.88 / 63.11 | 41.63 / 45.43 | 7.36 |
| [Delay 1](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-delay1.json) | 123 | 46.84 / 63.18 | 28.24 / 29.96 | 3.64 |
| [Control 1](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-return1.json) | 122 | 51.33 / 62.64 | 28.26 / 44.71 | 7.18 |
| [Delay 2](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-delay2.json) | 122 | 46.49 / 62.68 | 28.15 / 30.22 | 3.72 |
| [Control 2](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-return2.json) | 122 | 44.40 / 63.26 | 26.27 / 30.76 | 4.86 |

The [raw summary](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/ttmp/2026/12/30/F12-FRAME-PACING--measure-picture-age-and-schedule-classic-frames/sources/summary.txt) reports median timer intervals of 3.1 and 3.2 ms, including time outside the core capture while the wrapper remained installed. No consecutive matched outputs within a run had a repeated or skipped target number. This observation cannot prove every target reached the panel.

The first delayed run reduced median Shaders age by 13.39 ms relative to the baseline. The next control remained at 28.26 ms. Timing between producers and display refresh, warm-up and trial order could all contribute to this persistent change. The first Pattern trial improved on both neighbouring controls, but the second trial lost to its return control by about 2.09 ms (46.49 − 44.40 using the displayed medians). Shaders also lost to that control by 1.88 ms. The second intervention therefore failed the acceptance rule. The recordings are short and sequential. They establish variability and a failed decision criterion, without identifying a universal optimal delay.

## Interpreting the result

The median interval from combined output submission to its target stayed between 13.71 and 14.45 ms. In the baseline, Pattern had already accumulated 36.77 ms of median age before that submission. Shaders had accumulated 27.68 ms. A scheduler that only shortens the final receive cannot address every contributing interval.

Pattern reused the preceding revision 60 or 61 times per recording. Its 95th-percentile age remained close to 63 ms. The experiment did not identify any intervening Pattern submissions omitted between the first and last measured revisions. This makes producer cadence and the delay before selection useful subjects for the next measurement. An adaptive compositor could use a predicted refresh and recent preparation times, but the fixed-delay trial provides insufficient evidence to adopt such a policy. The next useful timestamps are when the producer starts working and when its submitted revision first becomes selectable.

## Reproduction and deployment

From the repository root, replay a saved recording and the five-run comparison in Bash.

```sh
python3 book/kern/devloop/host/cycles.py sync notes/hw-runs/2026-12-30-frame-pacing-base.json
python3 ttmp/2026/12/30/F12-FRAME-PACING--*/scripts/02-summary.py notes/hw-runs/2026-12-30-frame-pacing-{base,delay1,return1,delay2,return2}.json
```

The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/ttmp/2026/12/30/F12-FRAME-PACING--measure-picture-age-and-schedule-classic-frames/index.md) includes the collector and replay procedure. A new run needs browser import rows in addition to the kernel timeline. The ordinary standalone synchronization capture lacks those browser rows. The [hardware recovery check](https://github.com/wesen/2026-12-24--f12-os/blob/fd2fe2c/notes/hw-runs/2026-12-30-frame-pacing-hw-agekeep.txt) observed both producers progressing after the wrapper was removed. On a static desktop the output remained at serial 6819 over four seconds. Generation 22 was saved on the boot card with the original production scheduler.
