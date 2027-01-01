---
title: Native scheduling of image streams and reversible transitions
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85
ticket: F12-COMPOSITOR-FINAL
---

# Native scheduling of image streams and reversible transitions

## Scheduling responsibilities

A running Paper Clock needs the current local time, a writable storage slot for the next drawing and a decision about whether anyone can see it. The three answers have different lifetimes. Local time changes while a drawing is outstanding. A target can remain busy after the GPU finishes writing. A panel can cover the clock between submission and completion.

This report covers milestone B of [the compositor project](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/design-doc/). The [native Compositor](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/user/compositor/main.c) now decides when to request a picture and how far to advance a transition. [Desk](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/js/services/desk/service.js) owns the user's choice of effect. [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/js/services/draw/service.js) prepares and runs the program. The kernel owns access to the storage. Browser mounts the face and still controls Classic desktop composition at this revision. The local JavaScript application has no refresh callback for the face. Draw still uses QuickJS to evaluate parameters and submit each job.

## Identity and storage

A mount supplies a client key, a registered program name, physical dimensions, cadence and numeric values. The scheduler accepts mounts from the local Browser or built-in Desk. Internet Page cannot acquire that authority by submitting the same argument list. Compositor checks the caller identity supplied by the kernel and keeps separate key spaces for Browser and Desk. A change of client generation removes its bindings. The surface returned by the mount identifies the storage. A slot is an index within that storage. Replacing the surface makes even the same slot number refer to a different image.

The [Clock package](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/js/www/apps/clock/graphics.js) describes a fragment program with two inputs. The palette comes from the mount. Draw derives the hand position from local time when executing the job. The distinction matters when the renderer is slow. A queue of sampled times would cause the clock to replay stale positions.

```text
Browser or Desk       Compositor             Draw               Surface
mount ----------------> open two slots -------------------------->
                        lend to Draw ---------------------------->
                        prepare -------------->
                        <---------------------- handle
                        frame(handle, slot) -->
                        <---------------------- result
                        show(surface, slot, target) ------------>
                        <---------------------------------------- free slots
```

Each stream may have one unanswered request in this sequence. Other streams can progress. This limit is the stream's credit. The [shared core](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/user/graphics/core.h) tracks a write attempt with its surface, allocation, attempt number and slot. Completion permits a snapshot. Publication consumes the snapshot until the reply retires it. A GPU completion alone cannot authorize overwriting storage being read by the display. Compositor takes the next writer from the free list returned by Surface.

## Cadence and visibility

[The cadence function](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/user/graphics/cadence.h) returns a delay, zero for immediate work or a negative value to wait for an event. A mount receives an initial picture even before it becomes visible. Otherwise the client could wait for a picture before placing the face while the scheduler waits for placement. A hidden stream then waits. A visible stream configured for changes waits for a version change. A ticking clock uses the remainder of the current second. A sweeping clock consumes its next credit as soon as it becomes available.

The refresh target is the first beat boundary after the current time, calculated from the last known beat and period. For example, given a start of 0, period of 100 and current time of 199, the next target is 200. These are synthetic nanoseconds in the test. This value requests a presentation time. Measuring physical scanout requires separate evidence from the display controller.

## Replacement during an outstanding request

The kernel already counts service starts. [The instance query](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/kernel/names.c) exposes this information to the service loop. A services notification causes Compositor to check the generations of Desk, Browser and Draw. Losing a client closes its bindings. Replacing Draw invalidates its prepared handles. A pending write is aborted in the core and Compositor prepares the current version again. A pending publication remains owned by Surface. Compositor matches replies against the current request number so a delayed failure from the old renderer cannot close a new job.

[The host fixture](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/book/kern/devloop/host/streamtest.py) controls the order precisely. It runs the native service with the project's socket transport and substitutes deterministic endpoints for the kernel and Draw. It mounts two streams without Browser, holds the first completion and completes the second. It changes Draw's generation, delivers one late success and one late failure, and checks that neither publishes anything. After the new requests complete, the two counters are 1 and 2. Removing Desk releases the remaining allocation. The fixture also rejects a Page mount. This tests message order and lifetime independently of shader execution.

## Reversal and missed frames

A transition retains its captured pair when the destination changes direction. Compositor keeps elapsed time within that pair. Draw supplies the acknowledged frame number. For an 80 ms transition with 10 ms beats, the first request advances to 1/8. Frame 41 advances to 2/8. Frame 44 advances to 5/8 because the difference is three. Reversing the same pair makes frame 45 return 4/8. Frame 49 reaches zero. Frame 50 terminates the sequence. The endpoint itself therefore gets a chance to render.

Frame subtraction uses unsigned arithmetic. From `0xfffffffe` to 1 the difference is three. A new pair changes the identifier and rejects requests for the old pair. The host test exercises both cases. The existing kernel deadline and emergency console mechanisms remain independent of this progression.

## Hardware results and limits

In [the F12 restart run](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/notes/hw-runs/2027-01-01-cycle56-fb-live-restart.txt), Draw replacement preserved surface 514. Its frame count advanced from 13 before the stop to 25 at the later observation. Replacing Compositor removed that binding. Browser mounted surface 771, which reached 33 frames. Both replacements retained the Browser process. These observations prove resumed production. They give no bound on interruption duration or visible discontinuity.

In [the Letters run](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/notes/hw-runs/2027-01-01-cycle56-fb-live-pair.txt), Draw reported 26 pictures in each direction. The final timeline reached 1, with the desktop selected. [The host suite](https://github.com/wesen/2026-12-24--f12-os/blob/fda2e2fbd9d5abf1e5b2a0a176b89f8e156b4d85/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/b-final.txt) also exercised all twenty motion definitions across 200 synthetic frames. CPU reference comparisons and a hardware picture count answer different questions. Neither measures physical input latency, the cost of QuickJS binding, or hardware memory ordering. The two-stream fixture leaves larger populations and duplicate publication replies untested.

To reproduce the ordering checks, run `tools/far.sh run 'sh host/scenecheck.sh'` from the repository root. Read `streams` and `timeline` in the fixture alongside `received` and `progress` in the native service. Compare the difference between a write held in Draw and a request already sent to Surface. The fixture injects replacement during a write. To check replacement during publication separately, delay the call to `shown` until after changing the generation. Treating that request like a write would return credit before storage is available.

The next ownership transfer concerns the desktop. Classic still chooses its output and stores hit geometry in Browser at this revision. Moving those together is necessary so an input event refers to the exact placement that was visible when the event was labelled.
