---
title: Scheduling live images and retiring GPU reads
tags: [project, f12-os, compositor, graphics, scheduling]
status: active
type: project
created: 2026-12-31
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: b36eeb019b15c092bb96d9fabeba9672f22b018a
ticket: F12-COMPOSITOR-CORE
---

# Scheduling live images and retiring GPU reads

Glimmung runs on the Framework Laptop 12. Its desktop can show a clock whose hands move while the browser paints nothing. It can also combine two independently animated programs into a single picture. These cases require a decision about when to start work and a separate decision about which stored images the GPU can safely read.

This report covers phases C and D of the [compositor project](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/tasks.md). The preceding report, [[PROJECT REPORT - F12-OS - Replaying compositor decisions on the Framework Laptop 12]], explains how we recorded decisions at the boundary between the kernel and the compositor. Here we changed the running system and used those observations to reject one scheduling policy.

> [!summary]
> A drawing job now owns every input it reads. Its completion or cancellation initiates retirement of those reads. We copied a real Clock into an offscreen destination owned by the compositor and verified all 6,400 RGB pixels. On the live desktop, waiting for newer inputs reduced one producer's median age by approximately 13 ms but made the other producer older. We kept immediate admission.

## System boundaries

Our examples use the Paper desktop's Clock, the Tuner and Room views of the Noise application, and two animated Classic applications called Pattern and Shaders. Classic uses Viz, Chromium's graphics composition library, for some layouts. Its grid transition moves windows into a tiled overview. Generations 24 and 25 identify successive kernel boots on the laptop. The display configuration generation is a separate counter within each boot.

An application runs code that produces pictures. A surface is the kernel object holding storage for a sequence of pictures. A slot is a physical region of that storage. A producer writes a free slot, then submits it. The system can accept that submission before it chooses the slot as the current picture, called the front. The compositor can place that front several times, for example in a large preview and a thumbnail.

The relevant calls run in four places.

| Participant | Decision or enforcement |
|---|---|
| Browser | Measures the layout and submits Classic scenes. Delivers actions to the application. |
| Compositor | Runs Clock and Tuner, observes visibility and selects eligible submissions. |
| Draw | Reserves a destination, builds GPU commands and reports execution results. |
| Kernel | Checks the caller, storage, grants and hardware use. Still controls final panel composition and scanout. |

The [shared placement code](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/user/graphics/placement.h) and [timing functions](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/user/graphics/cadence.h) use caller-owned state. Neither needs a browser, allocator or service runtime. Linking the small timing functions directly into Browser and the JavaScript runtime avoids a service round trip to decide whether a producer can sleep. The functions do not have display authority.

## Geometry and image identity

Consider a Clock that has just been inserted into a desktop. Blink can calculate its box before Draw has produced a single pixel. The box may survive hundreds of updates to the dial. A scene that is about to be rendered has a stronger requirement. Every reference to that dial must describe the same version.

The [JavaScript grammar](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/js/grammar.js) implements both operations. The first version of the change required an exact picture during layout. The host desktop test failed with `expected an exact picture`. The failure identified the point at which the required information becomes available.

1. `project` intersects each placement with its clip and the desktop. [Desktop placement](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/js/www/desktop/placement.js) uses this result for live handles.
2. `scene` uses that geometry and records an exact key for every visible source. It rejects conflicting versions of a surface and freezes the copied result.
3. Draw requests access to the actual slot. Surface rechecks that the version is still available. Freezing a JavaScript object cannot keep a physical slot alive.

Here is the key from the [generation 25 offscreen test](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-offscreen.txt).

| Field | Value | Why it matters |
|---|---:|---|
| Surface | 770 | Identifies the source window. |
| Allocation | 770 | Identifies the backing storage. A resize can preserve the window handle while replacing this allocation. |
| Revision | 1 | Identifies the publication selected as the front. |
| Slot | 0 | Locates the pixels within that allocation. |

The two occurrences of 770 are intentional. New storage starts with its surface number. The [exchange test](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/host/surfacetest.c) replaces the backing allocation while an old reader remains active. An implementation that checked only the window number could submit commands for the wrong memory.

## Job lifetime and revocation

The source owner first marks a window as shared with the desktop. The [kernel call handlers](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/kernel/names.c) limit scope changes to the current local Browser instance and the current built-in Compositor instance. Either may nominate another service's shared desktop window for an output it owns. The kernel checks the caller's process identity before reading the list. Surface validates the entire set, including the components of flattened windows, before changing membership. A valid replacement assigns a new grant number. The number identifies the current authorization for this output. Knowledge of the number alone confers no access.

The following sequence omits serialization and the GPU command encoding. The owner can be Browser or Compositor for this local scene path. User programs outside those two services cannot select arbitrary shared desktop sources through the same entry point.

```text
Owner                    Draw                        Surface
scope(output, inputs) -----------------------------> validate and rotate grant
peek(input, output) -------------------------------> return current key
sketch(grant, keys) ---> write(output, slot) -------> reserve job and slot
                         hold(job, grant, key) -----> check grant, bind on first read
                         submit GPU commands
                         finish(job, success) ------> retire all admitted reads
                         if deferred, wait --------> observe retirement
```

[Draw](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/js/services/draw/service.js) checks that the submitting service owns both the destination and its private uploads. Direct inputs can belong to other services. [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/kernel/surface.c) checks that the built-in Draw instance has the output write, that the source belongs to its scope, and that allocation, revision and slot still match. A cached command list must pass the same admission checks.

Previously, Draw accumulated a second list of release keys. Partial admission was particularly awkward. If the first read succeeded and the second failed, cleanup needed to remember the first read even though no picture was produced. The output reservation already identified the job. We added a bit per admitted source on the destination and stored the job number on each source. A single finish now handles both success and cancellation. This removes a release request per admitted input.

Passing a grant in the request proposes which permission to use. Reserving the destination does not bind it. The first implementation fixed the grant at write reservation. The restart test failed. A replacement Draw instance can reserve an output before the owner has rebound its sources. We moved the binding point to the first successful read. Additional reads must agree with both that grant and the current authorization. Revoking access prevents new reads while an existing hardware reader remains protected.

Cancellation can precede the last hardware access. The privileged code attempts to retire each mapping. If the engine is busy, Surface retains the job identity and retries from its normal processing loop. Draw can wait for the condition through `surface.retired` when finish reports deferred cleanup. The [host harness](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/host/surfacetest.c) forces this branch with a busy engine, then clears it. A pending replacement advances only after the old reader releases the front.

This implementation bounds direct reading to one current reader job per source. The producer still has CPU access to its own storage. The guarantee concerns reuse through the publication protocol. It does not establish protection against deliberate CPU stores through an existing mapping.

## Presentation and delayed input

Classic supports 16 input parts and 32 placements. One input can occur in several placements. The shared code records affected placements in a 32-bit mask per destination slot. Changing a source marks every slot because a slot returning from display may contain an older scene.

For example, the [placement test](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/host/scenehit.cc) puts the same source at positions 0 and 2. Its initial mask is 5. Placement 3 overlaps position 2 and is painted later, so it must be restored. The resulting mask is 13. Position 1 touches an edge without overlapping. It needs no work. Taking the mask for one writer leaves the other slots' obligations intact.

A second test asks what a tap at (20, 20) means. In serial 41 a small rectangle covers that point. In serial 42 the rectangle has moved to the right. The same coordinates select key 2 in the first picture and key 1 in the second. [Browser](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/user/browser/scene.h) retains the job's action rectangles under the submitted serial. Input carries the sampled serial. The 64-entry history follows the input queue depth. Expired picks select nothing.

Noise Room still uses its application pose records. The [laptop check](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-apps.txt) exercised a retained and an expired label programmatically. It tested action lookup, without measuring the physical delay from a finger touching the panel.

## Producer scheduling

The application specifies whether an update depends on a parameter change, a civil-time second or a refresh. The [stream loop](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/js/services/compositor/service.js) uses the same timing code as the native Classic animation continuation. It supplies visibility, pending changes, cadence and a time sample.

| Situation | Action |
|---|---|
| First picture | Render immediately so the first placement has a picture to display. |
| Last visible placement disappears | Cancel the timer and park following work. |
| Visible and changed | Render once using the latest parameters. |
| Stationary Tuner | Wait for a change. |
| Tick Clock | Wait for the next integral wall-clock second. |
| Sweep Clock | Use the available slot and request the next display boundary. |

A production credit means a slot that can safely be written. After a producer submits a slot through the show call, Surface replies with the outcome and a list of slots available for writing. Each iteration consumes one credit and uses the current time. A hidden Clock therefore accumulates no queue of missed ticks.

There are two clock domains. Civil time determines the position of the hands. The monotonic panel clock determines when a picture becomes eligible. [Display timing](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/kernel/display.c) samples the frame counter on both sides of the register reads and retries if the frame changes. The read-only `screen.beat()` call exposes that frame, an estimated start time, the period, a current timestamp and a configuration generation. On an inactive display it only supplies the generation.

For a start time B, period P and current time T at or after B, the next target is

```text
next = T + P - ((T - B) mod P)
```

At an exact boundary this selects the following boundary. A late producer skips elapsed periods in one calculation. For a real [sample](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-probe.txt), B was 88,364,202,491,588 ns and P was 16,695,000 ns. T fell inside the same interval. The computed next boundary was 88,364,219,186,588 ns. These are estimates from display timing registers.

[Classic](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/js/www/desktop/classic/scenes.js) coalesces damage while a request is outstanding. During the grid transition the native reply specifies the next delay. New damage can interrupt the timer. Once motion finishes and nothing changes, no animation callback is needed. The [Still test](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-still.txt) read output serial 5236 twice, four seconds apart. In a separate sweep test the Clock produced 122 frames in 2.024 seconds while Browser reported zero paints. Covering only one of two placements preserved updates. Removing the final visible placement stopped them.

## Experiment on the timing of composition

The Classic strip displays Pattern and Shaders together. Pattern produced approximately one image per 33 ms and Shaders one per 17 ms. Starting composition later can admit a newer input but leaves less time for the rest of the work. We measured the age of each source separately.

For each completed output the [analysis](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/book/kern/devloop/host/displaysync.py) joins the browser serial to an output submission and its estimated display target. It looks up the submission of each imported revision. Age equals the target time minus that source submission time. The first measured use of a revision contributes one observation to the table. Later uses count as repeats. A source already present when capture began may have no timestamp and is excluded from timed samples.

We trained on a previous control recording. The cost is the browser's measured work plus selection, preparation, patch and flip time for the same frame. The empirical 95th percentile was 10.561 ms. We subtracted that estimate from each calibration duration and took the 95th percentile of the differences. It was negative, so we added zero extra time. The estimate was exceeded by 1 of 122 jobs on one held-out recording and 2 of 33 on another. A percentile cannot guarantee completion.

The [experiment script](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/04-cadence.py) temporarily intercepted surface damage. It estimated the next refresh from the measured 16.666 ms spacing in the training trace. The line-time register's rounded 16.695 ms period would drift if extrapolated across many refreshes. We aligned browser time with the panel by sampling browser time between two kernel readings and choosing the narrowest bracket. We delayed admission only if the remaining time exceeded the cost. Otherwise the callback ran immediately. The wrapper was removed after each trial.

### Results on generation 24

The entries are median and p95 first-use age in milliseconds. Each capture requested half a second to stay within the synchronization event buffer. Counts are paired as Pattern / Shaders. Each output contributes at most one observation per source, even when the scene places that source twice. Repeats count consecutive uses of an unchanged revision, including uses without a known submission time.

| Run | Outputs | First uses P / S | Pattern median / p95 | Shaders median / p95 | Repeats P / S |
|---|---:|---:|---:|---:|---:|
| Immediate C0 | 32 | 15 / 29 | 41.58 / 45.74 | 42.05 / 45.17 | 15 / 1 |
| Predicted P1 | 33 | 16 / 31 | 44.53 / 48.87 | 28.90 / 30.52 | 16 / 1 |
| Immediate C1 | 33 | 16 / 29 | 42.38 / 48.17 | 42.99 / 44.80 | 16 / 2 |
| Predicted P2 | 34 | 16 / 30 | 43.23 / 48.80 | 29.01 / 44.72 | 16 / 3 |
| Immediate C2 | 32 | 15 / 28 | 41.46 / 46.70 | 42.87 / 45.00 | 16 / 2 |

Within each run, consecutive completed outputs had consecutive display targets. Some individual source revisions were skipped. See the [full results](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/cd-results.txt) for producer intervals and the [trial log](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-trials.txt) for clock brackets and timer observations.

We required both median and p95 first-use age for an affected source to improve by at least 1 ms against each adjacent control in both trials. An increase of at least 1 ms in either statistic for the other source, or additional missed targets, would also disqualify the policy. Shaders improved by more than 13 ms in median age in the first trial. Using the unrounded observations, Pattern became 2.951 ms older relative to C0 and 2.144 ms older relative to C1. In the second trial the Shaders p95 improved by only 0.08 ms against C1 and 0.28 ms against C2. Pattern also became 1.77 ms older than in C2. The rule failed. The running system keeps immediate admission. A larger experiment could characterize the distributions more precisely. These short trials already gave a reason to decline added complexity.

### Capture boundaries

A strict replay check initially rejected the recordings. Each began with a picture label whose reads occurred before tracing started. One also began with the selection of an earlier submission as the current front. We retained that rejection in the strict replay tool. A narrower check compared every subsequent label's observed reads with the browser's declared revisions, discarding cancelled attempts. Of 169 labels, 164 had complete read sets and all 164 matched.

The timing analysis independently found 164 completed outputs. Equal counts do not mean equal populations. A frame can have a recorded target and incomplete read history at the beginning, or a complete read history but missing completion at the end. The observations describe submission age at a target, not light output or physical input latency.

## Verification and remaining work

The [offscreen script](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/05-offscreen.js) runs in the development compositor. It prepares the registered dial shader, renders 80 by 80 pixels, grants the current front to output 1027, copies it and compares each RGB channel with the source using the respective strides. Revoking the scope and resubmitting the unchanged request produced `scene source changed`. This checks permission on reuse even when command geometry stays identical.

The first attempt ran before the GLSL service had started. The [boot log](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-finalboot.txt) records that failure. The successful test used generation 25, which also restricted uploads to the submitting owner. The [live verification](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-final-live.txt) recorded serials 133 and 194 with two direct sources. After the checks and save finished, I mistakenly tried to call the host helper bench.keep from JavaScript. This extra call failed. It was outside the verification procedure. The independent [kernel status](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/notes/hw-runs/2026-12-31-cd-health.txt) confirmed generation 25 on the boot card with CRC 42159c3e.

To repeat the timing analysis from the repository root, run the following command without a laptop address. The [host checks](https://github.com/wesen/2026-12-24--f12-os/blob/b36eeb019b15c092bb96d9fabeba9672f22b018a/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/cd-checks.txt) cover the graphics grammar, cancellation, repeated projection, stale versions and scheduling boundaries.

```sh
tools/careful.sh python3 ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/04-cadence.py
```

## Later

- Phase E consolidates native Draw and Viz execution. Classic still assembles backend-specific requests.
- Phase F transfers final panel composition and selection. The kernel still performs that work.
- Phase G exercises recovery across whole service failures. The current tests cover individual release, restart and cancellation cases.
- Phases H and I cover the independent saver and final removal of superseded paths.
