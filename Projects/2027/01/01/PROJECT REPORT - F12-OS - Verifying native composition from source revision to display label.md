---
title: Verifying native composition from source revision to display label
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 9025967f2d8fdd4bc39596141757da2bcbdcae69
ticket: F12-COMPOSITOR-FINAL
---

# Verifying native composition from source revision to display label

On a Framework Laptop 12 running Glimmung, a compositor output had accumulated 2,271 publications. Its display receipt still had label zero, and the window was marked unseen. [The live observation](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-layers.txt) identified a real ownership failure during the last stage of a graphics refactor. It also illustrates a problem in performance measurement. Counting submissions says little about which work a person can see.

This report covers F12-COMPOSITOR-FINAL A through F. It follows the local Classic desktop, its two live producers Pattern and Shaders, native streams in Paper, and the display mechanisms they share. All hardware data come from cycle 56. A boot through the updated loader restarted the live kernel generation counter at zero. The generation 16 baseline therefore precedes generations 5 and 6 in this article.

## Architecture after the cutover

The desktop has separate responsibilities for constructing an image, selecting a version of it and writing an output. Their timing differs. A GPU command can finish after another version of its input arrives. The panel can read an older frame after a submission has succeeded.

| Component | Decision and retained state |
|---|---|
| Desk and the local Browser | Desktop policy, HTML layout, painting and the geometry to export |
| Native [Compositor](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/user/compositor/main.c) | Stream deadlines, output credit, scene layout, selected revisions, hit geometry and transition progress |
| [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/js/services/draw/service.js) | Prepare and submit programs, retain GPU resources and bind exact input versions |
| Native [Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/user/presenter/main.c) | Choose among offered turns, compute visible spans and repair the destination slot |
| Kernel [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/kernel/surface/surface.c), [Screen](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/kernel/screen/scanout.c) and [Engines](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/kernel/gpu/graphics.c) | Authenticate grants and slots, pin readers, check display loans, submit device work, recover and retain Text access |

Merging Presenter into Compositor would remove a message. It would also give the scene interpreter writable mappings of display memory. Presenter receives a short-lived ticket and enough data to repair one authorized destination. Keeping those permissions separate is useful even on a single-user experimental OS.

The original proposal placed every picture choice in Compositor. The implemented system separates selection of the input revisions for a scene from selection among already published turns at the display. Presenter owns the latter under the shared [cadence policy](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/user/graphics/cadence.h). Surface freezes eligible offers and validates the returned token. Capture still needs protected reads, and the kernel still resolves the device addresses for copy commands.

Draw accepts retained plans and inline work through `submit`. JavaScript still constructs commands and binds parameters for some operations. Weather runs native replay after setup. Poster retains its incremental CPU rasterizer. Browser exports and the independent web Page remain separate clients with different authority. There is no claim that every image goes directly from a producer to a display plane.

## Placement during activation

The earlier [failed run](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-cost.txt) contained source publications but lacked consecutive complete copies. Browser could submit a normal list of application windows before receiving the reply that activated a composed desktop. A second writer could replace a valid composed layout with the ordinary list. The observation alone could not establish the exact order of instructions. The code admitted this ordering and the host fixture now exercises it explicitly.

The [placement implementation](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/user/compositor/desktop.h) serializes both decisions. Browser supplies the latest normal geometry. Compositor can decline ordinary placement while a composed scene is active. On detach it drops the composed output and restores the current geometry. A [kernel check](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/kernel/surface/rpc.c) restricts modification of the list to the current built-in compositor.

```text
Browser           Compositor              Surface
 layout     ----> bind output
                  place composed list --> accept
                  show output         --> pending
 place      ----> active, reply false
 detach     ----> release and restore --> ordinary list
```

The arrows describe logical message order. The [regression test](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/host/streamtest.py) inserts the placement before the pending show receipt and checks that an independent Page cannot make the request. The [build inventory](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/host/graphics_imports.py) also checks literal service calls, Page grants and transitive private headers. A source inventory helps detect drift. Runtime sender and resource checks enforce permissions.

## Measuring a frame without a Browser request

After the placement fix, the [next run](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-both.txt) failed with `output identity mismatch`. In this case the panel was advancing. Browser had logged only two requests while the retained compositor continued reacting to source publications. In one later half-second interval Browser logged no request at all.

A source revision identifies one publication. A job identifies an attempt to render an output. A serial identifies the resulting scene picture. A slot identifies storage that will eventually be reused. A question number joins a particular publication request to its display feedback. These identifiers cannot substitute for one another.

Consider [an actual sequence from the initial trace](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-i-both-keep0.json). Job 12614 held Pattern revision 11924 and Shaders revision 11926. It wrote slot zero of output 11010. The publication under question 228099 carried serial 5134. A subsequent read of the active plane reported that same serial. After slots one and two had been used, job 12623 requested slot zero for serial 5137. An input had changed. The job was cancelled and the next successful job, 12624, reused slot zero for serial 5138. A missing serial can therefore be explained by cancellation without inferring a missed refresh.

[The analyser](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/host/displaysync.py) takes the following steps for the two-producer strip.

1. Record the writer lease, slot and serial for each job. Keep cancellations separate from completed jobs.
2. Join each recorded read to the source and revision held by Surface. Exclude the Browser base from the two producer histories.
3. Check the submitted output identity and slot. Use the question number to verify the observed active display label against the serial.
4. Compute age from the source submission to the estimated target boundary. Split the first observed use of a revision from a consecutive reuse.

The first output may already have been drawn when sampling begins. Each final capture excludes one such leading output. An unexplained missing interior job fails the analysis. [The replay](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/36-strip.py) also corrupts the active label, writer slot and read revision independently. All three mutations are rejected.

## Cadence and source age

[Three native traces and three earlier traces](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/f-traces.txt) use the same two applications. Each window lasts approximately half a second. The age rows show the range of three per-capture medians. The counts are totals across the three intervals for each generation. The earlier captures include complete Browser requests whose writer leases began before sampling. The additional native identity check requires a complete writer lease.

| Metric | Earlier Browser-owned scene | Native composition |
|---|---:|---:|
| Complete outputs analysed | 94 | 92 |
| Cancelled attempts between labels | 3 | 9 |
| Skipped or duplicated target intervals | 0 | 0 |
| Pattern first-use age, median | 40.87–40.92 ms | 43.73–43.96 ms |
| Pattern repeated age, median | 57.46–57.57 ms | 60.53–60.69 ms |
| Shaders first-use age, median | 42.19–42.63 ms | 42.95–43.02 ms |

In [the first new capture](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-i-measured-keep0.json), Pattern was surface 11779 and Shaders was 11524. Pattern repeated an input 14 times. At approximately 16.67 ms per refresh, one extra interval accounts for the separation between its first and repeated ages. The data show regular output and a roughly 3 ms increase in Pattern first-use age. They do not identify a cause. The estimated boundary and active display register also cannot measure physical input-to-light latency.

The new median work measure is 6.02–6.12 ms. Its 95th percentile is 7.86–8.07 ms. It sums the writer lease duration and the measured handoff through the flip request. The archived series starts earlier, at the Browser request. Subtracting these numbers would manufacture a speedup. A zero receive wait in the new trace records asynchronous delivery. The output can still wait nearly a refresh for its target.

Sampling every four million active core cycles produced 351 observations in the earlier runs and 332 in the new ones. Browser accounted for 56 and 14 respectively. The kernel accounted for 136 and 158. These short samples show where to investigate. They are too sparse to attribute the age change to a particular routine.

## Power and recovery

The [loaded measurements](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-measured.txt) use ten-second intervals on AC at approximately 49 percent panel brightness. Package energy is the difference of the wrapping hardware energy counter, scaled by its unit and divided by actual elapsed seconds.

| Workload | Package power |
|---|---:|
| Classic Pattern and Shaders | 6.23 W |
| Classic Log | 2.70 W |
| Visible sweeping Clock | 5.00 W |
| Face unbound | 2.38 W |
| Noise Room | 6.52 W |
| Weather | 3.45 W |
| Poster | 3.10 W |

Weather and Poster each produced 200 pictures during measurement. The desktop panel counter remained unchanged because they used a temporary fullscreen lease. The saver counter measured that path. The battery was full with zero discharge current, so these measurements cannot establish battery life.

The driver now releases its wake request when the engines drain, even while a program retains a session. [Four generation 6 controls](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-idle.txt) in closed, open, open, closed order gave 2.705, 2.663, 2.700 and 2.706 W. GPU idle residency was approximately 100 percent throughout. The difference is below the project's 0.1 W decision floor. The [first stage's loaded strip](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-fa-loaded.txt) already used 6.24 W. Later ownership changes preserved that result within the same floor.

[Clock](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-finalclock.txt) recovered after independent replacements of Draw and Compositor without restarting Browser. [Room](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-finalroom.txt) retained the same canvas identity while its label advanced after replacement. [Page](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-page.txt) published six different revisions on one allocation. [Capture and Text](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-text.txt) exercised a photo, recording and two 24-picture transitions. The final [card installation](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-install.txt) verified generation 6, CRC `ee9eb817`. The loaded trials used generation 5. Generation 6 includes the larger diagnostic buffer needed to preserve a film-placement refusal. A cold boot of the saved set remains unverified.

## Simulator failure analysis

The old 18 failure lines had three explanations. An enabled vertex stage stopped the simulator at word 255. Its persistent diagnostic produced fourteen additional complaints including one on the original test and displaced the expected diagnostic in a deliberate corruption test. Two independent clock checks failed because a poll could retire multiple commands with the same observed time. The [device model](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/book/kern/devloop/kernel/sim/gpu/gfxfake.c) now uses the scheduled completion time bounded by the sampled clock.

[The broad run](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/f-model.txt) passed 459 C checks and 524 JavaScript checks. Eight explicit skips include enabled vertex shaders and HEVC. [Physical indexed drawing](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/notes/hw-runs/2027-01-01-cycle56-ff-context.txt) passed 23 checks. The real register after context retirement is logged as an observation. The model retains its deterministic assertion. The two guest groups passed [90 graphics checks](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/f-checked.txt) and [28 scene checks](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/f-stream.txt). No physical external monitor was connected. The [26 monitor checks](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/e-text.txt) cover software behavior only.

From the repository root, reproduce the comparison without the laptop.

```sh
python3 -B ttmp/2027/01/01/F12-COMPOSITOR-FINAL--*/scripts/36-strip.py
```

[A second replay](https://github.com/wesen/2026-12-24--f12-os/blob/9025967f2d8fdd4bc39596141757da2bcbdcae69/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/f-offers.txt) compared the production C selector with 482 recorded choices. It required a complete publication history and writer record in both generations. All choices matched. Each offer had exactly one eligible candidate, so this result cannot distinguish different policies for choosing between competing candidates.

The next performance investigation should measure how long Pattern waits between being ready and being selected. It should preserve the revision and label checks above, vary one scheduling decision at a time and report first use separately from repeats.
