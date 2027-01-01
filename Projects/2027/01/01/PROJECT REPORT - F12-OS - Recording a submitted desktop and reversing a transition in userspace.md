---
title: Recording a submitted desktop and reversing a transition in userspace
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 506a5d338f400e5931f4432f6e1bd97ba44b372b
ticket: F12-KERNEL-GRAPHICS
---

# Recording a submitted desktop and reversing a transition in userspace

Glimmung runs the local HTML desktop in Browser. Presenter assembles the panel image from the desktop and independently published images. Screen, the kernel interface to the display, can take the panel back to show the text console. Three operations use this arrangement differently. Recording consumes an image after composition. Pointer movement can change a plane separately from the desktop. A transition temporarily holds an image while input has already switched to the destination.

This report covers K5 of [the graphics kernel project](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/tasks.md). The implementation separates decisions about when to render from the checks needed before another program may read or display pixels. The examples use one physical Framework Laptop 12 running generation 10 and reproducible host tests.

## Recording cadence and image identity

Consider an application that wants at most one new film frame every 100 ms. The policy belongs with the encoder. The recorder may also need to write a pending frame, stop on request or abandon a frame when its source tile moves. A kernel deadline for the next permitted read duplicated part of that scheduling problem.

[Record](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/js/services/record/service.js) now computes the next permitted read from the timestamp of the last selected state. It converts nanoseconds to milliseconds, rounds the remaining wait upward and takes the earlier of that deadline and its next housekeeping deadline. A stop signal can end the wait. During the delay [Watch](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/kernel/screen/watch.c) accumulates changed regions. Once eligible, Record requests changes with a timeout. A static source consequently needs no stream of identical JPEG images.

The boundary is visible in a [hardware trace](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/notes/hw-runs/2027-01-01-cycle56-k5-live.txt). The test observed panel ticket 114 just before asking for a photograph. The actual 160 × 96 JPEG carried ticket 115. Both belonged to generation 3. Presenter submitted another image between the two operations. A separate receipt query can therefore race with capture. The ticket is returned in the result object alongside the JPEG data. It is not embedded in the JPEG file.

| Field | Meaning in the capture |
|---|---|
| Generation | Panel configuration under which the image was submitted |
| Ticket | Presenter acquisition accepted for that panel image |
| Label | Producer correlation value when available, zero here |

[Scanout](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/kernel/screen/scanout.c) publishes the identity when accepting the Presenter result. Watch attaches it during the same operation that reads the panel. Record retains the identity of the last settled film frame. A window capture or console image without a Presenter ticket has no such identity. It is evidence of submission. Measuring which scanline was visible at a particular instant would require additional instrumentation.

The same run changed a small HTML rectangle while recording in memory. The film contained two pictures in 0.9 seconds and reported one intervening state passed over. This tests delivery and stopping under rate limiting. It gives no estimate of maximum encoding throughput.

## Privacy across transformed images

A protected rectangle in desktop coordinates can occur at a different location in a scaled copy. Graying only the original coordinates can disclose pixels. A producer label cannot establish whether the frame contains such a copy. The kernel instead records whether a [pinned input](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/kernel/surface/surface.c) has a composition grant. A direct window read cannot use that output to bypass the panel restrictions.

For a projected frame with private content, Watch conservatively grays the entire captured panel region. A coordinate map precise enough to preserve other regions would have to cover every projection and remain valid until all readers finish. The present implementation gives up that detail. It also retains protection when a mask is withdrawn while the old projection remains readable.

[The regression](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/host/watchtest.c) uses a one-pixel mask and inspects a point outside it. It accepts projected ticket 7, installs and removes the mask before the next read, then checks that the point is gray. Acceptance of the first unprojected image, ticket 8, triggers restoration. Removing the mask alone leaves ticket 7 protected. The host assertion samples one point and does not constitute a physical full-panel test. Changes in either direction mark the full capture dirty. Otherwise a consumer applying incremental updates could retain stale pixels. The [host results](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k5-watch.txt) also exercise movement, closure and replacement of the destination allocation.

## Transition ownership and time limits

The [kernel passage mechanism](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/kernel/screen/passage.c) retains the captured pair identifier, checks the destination view ticket and enforces the held-picture deadline. A request goes to the built-in Compositor. [Compositor](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/js/services/compositor/service.js) stores the original direction and latest target. Only a new pair starts [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/js/services/draw/service.js). A direction change for the same pair updates the existing timeline.

For a concrete example, the [timeline test](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/host/compositortest.mjs) uses an 80 ms effect and a 10 ms refresh period. Each refresh advances one eighth. A jump from frame 41 to 44 moves progress from two eighths to five eighths. A reversal before frame 45 moves it back to four eighths without exchanging textures. An obsolete pair cannot advance the replacement timeline.

The first picture has a 50 ms budget once the destination is ready. The animation has 500 ms. Reversing the existing pair does not restart that budget. A failed renderer can leave work incomplete, but the kernel can release the held picture independently. Failure release was exercised in simulation. The [two simulated display configurations](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/k5-policy.txt) each passed 89 checks.

| Physical Globe run | First picture | Total duration | Pictures | Missed |
|---|---:|---:|---:|---:|
| Desktop to Text | 18.408 ms | 393.504 ms | 24 | 0 |
| Text to desktop | 24.279 ms | 402.161 ms | 24 | 0 |

These are two completed passages in one [device trial](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/notes/hw-runs/2027-01-01-cycle56-k5-live.txt). Reversal and frame-counter wrap were tested separately on the host.

## Pointer placement and verification

[Browser](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/user/browser/pointer.cc) submits the shape, upper-left coordinate and hotspot. The hotspot identifies which pixel represents the input position. For an origin of (497, 403) and a hotspot of (6, 1), the reported position is (503, 404). The experimental kernel placement switch was deleted. [The remaining measurement code](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/book/kern/devloop/kernel/hand.c) correlates trusted input sequence numbers with the submitted update. Plane programming and software cursor repair retain their separate hardware and Presenter roles.

To repeat the checks, run [the pointer suite](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/27-pointer.sh) and [policy suite](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/26-policy.sh) from the repository root on the configured build network. The [device script](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/28-live.py) changes a test rectangle, records it in memory and switches to Text and back. The [installed image](https://github.com/wesen/2026-12-24--f12-os/blob/506a5d338f400e5931f4432f6e1bd97ba44b372b/notes/hw-runs/2027-01-01-cycle56-k5-keep.txt) has CRC `78accaee`. A physical pointer latency comparison remains unmeasured.
