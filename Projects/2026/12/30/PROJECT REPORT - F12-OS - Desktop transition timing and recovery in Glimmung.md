---
title: Desktop transition timing and recovery in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 5dd23b3c71e73162d06eed413895cf2cd9cf9157
ticket: F12-COMPOSITION
---

# Desktop transition timing and recovery in Glimmung

Glimmung is a prototype operating system running on a Framework Laptop 12. It has three desktop environments. Text uses the Tiles service to draw a grid of service information. Classic and Paper run in a local browser. In the capture and timing records, “desk” means the graphical destination shared by Classic and Paper. “Desk” as a service name refers to the desktop management service. Switching environments changes which program receives input. It can also start a short animation between two captured images. The animation has a first-picture budget for an ordinary switch because the display continues to show the old image until the first result arrives.

This article follows one such switch through the operating system. It explains why the time spent waiting for a rendering request matters, how to reverse an effect without replacing its inputs and how to release the display if the animation fails. In the final laptop trial all six timed switches completed. In one earlier trial the Growth transition consumed over 31 ms of its 50 ms budget before the renderer received the request.

Phase G extended the existing input routing, paint tickets and timeout machinery with a shared timeline, capture identity checks, a guard on submission and deferred status polling. See F12-COMPOSITION commits `864ac8b` and `a56f371`. Source paths below are relative to `book/kern/devloop`. The [ticket](https://github.com/wesen/2026-12-24--f12-os/tree/a56f371/ttmp/2026/12/30/F12-COMPOSITION--a-unified-retained-graphics-and-composition-architecture) contains the experiments. Start with `host/compositortest.mjs` to see how a deterministic sequence of frame numbers produces a reversal. The laptop measurements use a separate clock and real graphics hardware.

## System overview

A surface is an allocation containing one or more pictures. For a transition, the kernel gives the registered drawing service access to a captured pair of screen-sized pictures. A prepared graph specifies which of those pictures a shader samples and where intermediate results go. A timeline supplies a progress value between zero and one. Only the final drawing is a candidate for presentation on the panel.

There are four distinct decisions in a switch.

| Decision | Owner | Primary source |
|---|---|---|
| Select an input destination and publish its revision | Kernel canvas with Desk selection requests | `kernel/canvas.c` |
| Choose the effect and advance its timeline | Compositor | `js/services/compositor/service.js` |
| Prepare programs, capture inputs and submit drawings | Draw | `js/services/draw/service.js` and `js/drivers/player.js` |
| Accept the picture or release the held display | Kernel passage code | `kernel/passage.c` |

An effect is a program such as Growth that computes an intermediate picture from the two inputs. A turn is one reversal of direction during playback. The word *passage* in this code denotes a transition. A *hold* lets the display retain an image during an input change. The kernel can end a hold independently. Placing the only timeout in Draw would leave the display dependent on the service whose failure the timeout must handle.

## Environment selection and capture

The kernel publishes the selected environment, a revision and a paint ticket. The revision orders environment changes. A request from a browser button includes the last revision it observed. A delayed request from the previous environment cannot supersede a newer choice. The ticket answers a more specific question. Has the browser prepared the requested destination for capture?

Consider a change that requires the browser to install a new view. The page may still be importing Paper. A capture at that instant could reproduce the previous environment on both sides of the effect. The browser waits across two animation callbacks in `js/www/desktop/main.js` and acknowledges the ticket if the selection is still current. A callback can observe that Blink has committed a frame. It cannot establish when the panel emitted light.

```text
Select destination and route input
    ├─ view change needed → WAIT_VIEW → matching paint ticket
    └─ destination available directly
                             ↓
                      RUNS with pair number
                             ↓
             capture sides → sample → draw → show
                               ↑               │
                               └── frame id ───┘
                             ↓
              finish or expire → release hold
```

The wait for the browser has its own bound of 500 ms. When the view becomes ready the kernel starts the animation budget. In an ordinary uninterrupted run, Draw has 50 ms to submit the first picture and 500 ms total, measured from the start of the animation phase. The first interval is part of the second. A reversal during playback adjusts the deadline in `passage_goes`. These numbers cannot be read as a universal bound on the time from a physical keypress to the end of a sequence of reversals.

## Pair identity and prepared rendering

A pair number identifies a capture. A new capture receives a new nonzero number. A reversal after capture keeps that number. The kernel checks the drawing service and number at the sides, show and completion operations. If an earlier render finishes after the next capture has started, its completion cannot end the new hold.

The player lowers the selected motion program into the same graph representation used for prepared drawings. During a frame, `schedule` chooses the passes whose results are needed. Growth provides a useful example. Its vein pattern is constant for a prepared program. Propagation times depend on the captured images. The final pass samples those results at the current progress. Keeping the pair on reversal lets the renderer retain the propagation times.

The service interface now has one place to choose the effect. Compositor asks Draw to prepare it. During playback Draw requests progress for its current pair. The callback checks the local Draw identity. The design rationale is that giving Draw a second independent policy for choosing time would require reconciling two timelines when frames were missed. The single timeline adds a measurable call per decision, which the laptop experiment below includes.

## Advancing the timeline

The initial request uses frame zero to start the sequence. Draw supplies a period in nanoseconds and a duration in milliseconds. Compositor converts the period to milliseconds once. After each successful submission, Draw uses the display frame number returned by the kernel in its next request.

The service keeps the original direction in `origin`. The current destination is `goal`. A difference means the effect is moving back toward its initial picture. This permits the shader to keep the same interpretation of its two inputs. The arithmetic in `js/grammar.js` advances by the elapsed number of periods and clamps the result to the closed interval from zero to one.

The host test chooses a period of 10 ms and an 80 ms duration. Each step is exactly one eighth, which has an exact binary representation. These are test inputs, independent of the laptop refresh rate.

| Frame supplied to the callback | Goal | Progress returned | Explanation |
|---|---|---|---|
| 0 | desk | 1/8 | First sample |
| 41 | desk | 2/8 | First display reply establishes a frame reference |
| 44 | desk | 5/8 | Two skipped periods plus one new step |
| 45 | text | 4/8 | Reverse with the same sampler orientation |
| 49 | text | 0 | Three skipped periods and one reverse step |
| 50 | text | 0 | The previous sample reached the endpoint, so finish |

The unsigned 32-bit difference from frame 41 to 44 is three. The service advances over the two missed intervals before it considers drawing the next sample. If those intervals already reach the endpoint it can finish immediately. Replaying obsolete frames would prolong the animation. The test also covers a difference of three across counter wrap, from `0xfffffffe` to 1, an unauthorized caller and a superseded pair.

## First-picture latency

The first submission includes message delivery, the wait for previous Draw work, resource activation, capture, the timeline request, command preparation, execution and the request to show the result. The measurements span different portions of this work.

- `came` measures elapsed time from the start recorded in the kernel request to Draw receiving it.
- `first_us` measures from the same start through the first accepted show. When there are zero accepted pictures, the timing script prints `none`.
- `ticksUs` accumulates elapsed time inside progress calls. Dividing by the number of accepted pictures charges the terminal decision to that run as well. This includes scheduling and message time.
- `whole_us` extends through release of the hold.

A generation identifies a running kernel installation on this laptop. A leg is a single timed switch in one direction. In [generation 14](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g2.txt), the request for Growth toward Text took 31,243 µs to arrive. The remaining budget was 50,000 − 31,243 = 18,757 µs. No picture was accepted. Letters also timed out in that direction. Globe produced a different symptom. The kernel accepted a first picture and recorded 50,624 µs in `first_us`. The kernel loop could process a submission before its next expiry check. The new guard in `passage_show` checks the current deadline before entering the display operation. Its timestamp after that operation can still include the time spent inside it.

In the same run, Growth reached Draw in 521 µs toward Desk, compared with 31,243 µs toward Text. This difference suggested looking at what starts when Text becomes active. Ticket script `21-first.py` collects active CPU samples from the first 50 ms of a profiled switch. In [the profile](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g3.txt), Globe took 29,382 µs to reach Draw. The trace includes Tiles activity and kernel samples in the embedded controller and system management bus paths. The corresponding addresses are in `sources/g-ips.txt`. These samples identify concurrent work. They do not assign the entire delay to one device.

## Scheduling the Text status queries

The Text grid already has a picture. Previously, its activation requested fresh status from many services, including hardware-backed panels, just as Draw needed to capture the pair. The change in `js/services/tiles/service.js` defers the passive refresh while an animation is running. Explicit menu and keyboard actions still take effect immediately. The optional `draw.finished` notification can resume a deferred refresh. The normal periodic poll covers a lost notification.

The first trial of this change produced excellent timings and failed a functional check. Tiles declared a listener on Draw without declaring the dependency required by that form of subscription. The service failed to start. [The service diagnostic](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g5.txt) explains why generation 15 was discarded. Making Text depend on Draw would weaken recovery when graphics are unavailable. The corrected service uses the existing optional listener facility. Ticket script `19-timeline.py` times both directions and now requests the tile list before measurement and after every pair.

## Laptop results

[Generation 16](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g6.txt) ran each of three effects toward Text and back. The table reports time to request delivery, to the first accepted show and to hold release, all in µs from a common start. A missed refresh is a frame between the first and last accepted pictures without a new picture. The kernel computes this as the inclusive frame count minus accepted pictures. The Inspector counts gaps in consecutive frame replies as skipped periods. The last column is elapsed progress-call time divided by accepted pictures, rounded to microseconds.

| Effect | Destination | Delivery | First accepted | Release | Pictures | Missed | Clock, µs per picture |
|---|---|---:|---:|---:|---:|---:|---:|
| Letters | Text | 182 | 21,435 | 434,336 | 26 | 0 | 137 |
| Letters | Desk | 514 | 34,180 | 450,594 | 26 | 0 | 220 |
| Growth | Text | 2,871 | 21,835 | 425,222 | 26 | 0 | 389 |
| Growth | Desk | 554 | 25,008 | 442,046 | 26 | 0 | 412 |
| Globe | Text | 3,807 | 20,359 | 400,430 | 24 | 0 | 380 |
| Globe | Desk | 555 | 20,808 | 404,188 | 24 | 0 | 364 |

For Growth toward Text the new delivery time was 2,871 µs. Subtracting that from 21,835 µs leaves 18,964 µs after receipt. The entire earlier remaining budget was smaller than this interval. This comparison illustrates the importance of delivery latency. It does not assume that the two runs performed identical work after delivery.

All six legs met both deadlines. The longest took 450,594 µs, leaving 49,406 µs. The result is consistent with reduced contention. The submission guard, inspector instrumentation and service checks changed as well, so this comparison cannot isolate the effect of deferring the poll. A separate Globe reversal completed with one turn, 26 accepted pictures and a duration of 427,196 µs. The cost of the progress call stayed below one millisecond per picture on average for each leg. Averages can hide individual slow calls. Six legs establish feasibility on this laptop. A tail-latency estimate would require many more samples with controlled competing work.

## Verification and operational limits

The host graph comparison in `host/graphtest.mjs` covered 20 transitions containing 38 shader programs. It evaluated five progress samples in each direction per transition. The 200 synthetic frames at 64 × 40 pixels gave 512,000 output pixels for comparison. It executed 282 passes and skipped 98 cached passes. The display model passed 83 checks in each of two display configurations, including missing acknowledgements, renderer loss, late pictures and console recovery. These tests exercise arithmetic and control flow. The measured laptop effects are the three in the table.

The environment test initially tried to serialize an absent DOM property while Paper was importing. Interrupting that test left the page and panel reporting different environments. The test now returns a JSON null and waits for activation. After a page reload, the [environment and graphics checks](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g8.txt) passed. A separate [external selection check](https://github.com/wesen/2026-12-24--f12-os/blob/a56f371/notes/hw-runs/2026-12-30-composition-hw-g9.txt) observed revisions 23 and 24 in the requested order. The interrupted cleanup sequence remains unexplained.

To reproduce the timing table without changing the laptop, run the following from the F12-OS root on main with the final ticket scripts.

```sh
python3 ttmp/2026/12/30/F12-COMPOSITION--*/scripts/22-timing.py \
  notes/hw-runs/2026-12-30-composition-hw-g{2,6}.txt
```

On the laptop, open Classic’s Inspect workspace and expand the Compositor tile. After a switch, read **Last transition sample**. It identifies the effect, pair, destination, progress, turns and skipped refreshes. A sample describes the timeline decision. To determine whether the display accepted work, compare the kernel record in `await services.compositor.passage()`. Measuring physical input-to-light latency would require an independent observation of the panel.
