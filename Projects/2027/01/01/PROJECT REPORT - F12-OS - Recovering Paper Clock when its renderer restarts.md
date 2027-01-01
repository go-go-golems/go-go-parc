---
title: Recovering Paper Clock when its renderer restarts
tags: [project, f12-os, compositor, recovery]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: e7a087e30f6dadf2b31c4331b81d201e9026c121
ticket: F12-COMPOSITOR-CORE
---

# Recovering Paper Clock when its renderer restarts

Glimmung runs its desktop on the Framework Laptop 12. Several services participate in displaying one application. An individual service can stop and start again while the others continue to execute. This report examines which state must survive the replacement of a renderer, how to identify a reply from an obsolete renderer and how to verify recovery while the application remains open.

Paper is Glimmung’s desktop environment for full application views. Browser lays out its clock, Compositor owns the dial surface and Draw is a separate renderer process. During the first run the dial was visible, Draw stopped, Draw came back and the dial remained missing. The display still showed the desktop. The same operation on the revised system continued the original stream on surface 771. A second experiment replaced the owner of that surface. The clock returned on surface 1284.

## Image production and display

The clock combines two kinds of content. Browser lays out HTML for the date, time and controls. A native surface occupies the rectangular area of the analog dial. The [clock component](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/book/kern/devloop/js/www/apps/clock/clock.js) measures that area and supplies the program name, update frequency and palette. A surface is storage for one or more pictures together with the permissions and current display state associated with that storage. A slot is the storage for one of those pictures.

The [Compositor service](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/book/kern/devloop/js/services/compositor/service.js) owns the dial surface. It retains the clock program description and the latest parameters. It also tracks whether the dial is visible and when it should produce another picture. A clock can advance even if the enclosing document has no reason to repaint.

Draw executes the program. Compositor grants Draw access to the destination and asks it to prepare the program. The resulting handle identifies a record in [Draw's table of plans](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/book/kern/devloop/js/services/draw/service.js). To draw a frame, Compositor supplies the handle, the slot it can write and parameters including the current local time. After drawing completes, Compositor offers the picture for display. The reply indicates which slots can be reused. Presenter chooses pictures for the panel and the kernel enforces their storage lifetimes.

| State | Owner | Recovery after Draw exits |
|---|---|---|
| Dial rectangle and controls | Browser | Continue using the existing layout |
| Surface, next writable slot and desired cadence | Compositor | Keep the current stream |
| Permission to draw into that surface | Kernel on behalf of the owner | Grant it to the replacement |
| Prepared executable and handle | Draw | Prepare the retained description again |

The distinction is observable. The handle includes a surface identifier, but the surface identifier alone cannot reconstruct a compiled program. Conversely, the loss of a compiled program gives no reason to release the completed picture currently in use. The [surface code](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/book/kern/devloop/kernel/surface/surface.c) clears a departing drawer's grant separately from releasing an owner's storage.

## Failure analysis

The [first trial](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/notes/hw-runs/2027-01-01-cycle56-g-before.txt) stopped Draw after 14 frames. Immediately after restart, the list returned by `services.compositor.status()` was empty. The user reported using Super+Escape during testing. The logs do not identify the precise timing of those transitions. A [second trial](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/notes/hw-runs/2027-01-01-cycle56-g-control.txt) began with a different dial surface, reached seven frames, and produced the same empty list. Both attempts exhausted the desktop test's existing 15-second wait. That interval bounds the test. It says nothing about normal recovery latency.

The old rendering loop treated a rejected drawing request as a terminal stream error. Its cleanup block removed the mount and closed the window. This behavior is useful when a program cannot be prepared by a healthy renderer. When Draw itself disappears, the same cleanup discards the declaration that the next instance needs.

One possible repair would teach Paper to submit its layout again whenever Draw starts. That would give every application a dependency on the identity of a renderer that Compositor already observes. It would also replace the window unnecessarily. The revised loop handles renderer replacement in Compositor. Paper's existing remount code remains necessary when Compositor itself disappears.

## Ordering between notifications and replies

The service registry identifies a running instance by its start value, `since`. The loop records which instance prepared its current job. A service change updates the shared identity, marks the mounted programs as needing work and wakes their timers or waiting promises. A stopped Draw has no running identity. The loop then waits for an event. As the [change to the loop](https://github.com/wesen/2026-12-24--f12-os/commit/e7a087e30f6dadf2b31c4331b81d201e9026c121) shows, the absent-renderer branch waits on a promise without scheduling a retry timer.

Two messages can arrive in either order. A registry change may reach Compositor before a drawing request returns. Alternatively, the request can fail while the old value is still cached. The following pseudocode omits visibility and deadline calculation to isolate the checks.

```text
instance = current running Draw
if no instance exists
    wait for a change
if the prepared job belongs to another instance
    grant this window and prepare the current descriptor
    verify both mount and instance
ask that job to draw into the retained free slot
on a rejected request
    refresh the running identity from the registry
    retry only if that identity changed
on success
    publish only if mount and instance still match
    take the next free slot from the display reply
```

The check following preparation matters if the replacement itself stops during compilation. The comparison assumes that successive running instances have distinct start values. The experiment verifies that assumption for the observed restarts only.

A late successful reply is particularly important. Its result describes a computation issued before the replacement. The old request can finish without giving the old instance permission to advance the current stream. Checking the mount separately handles a different event, such as the user closing the clock during preparation. The normal frame path compares local values. It only needs the service registry on startup, notifications and errors.

## Verification

The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/book/kern/devloop/host/compositortest.mjs) controls the completion of a pending draw using a JavaScript promise. In one schedule the old instance returns success after the notification. In the other the pending call rejects before the notification. Both schedules require exactly the same sequence of externally visible operations.

```text
lend   prepare 1   lend   prepare 2   show 0   release 2   close
```

A second `show` would expose a stale result. A missing second grant would leave the new renderer without authority to access the surface. The [host log](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/transport-after.txt) also records cancellation and reader retirement checks. These tests control the order of events. They cannot establish that the real desktop reattaches.

The [laptop test](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/11-restart.py) opens the clock, verifies that the second hand is set to advance on each refresh and stops one service at a time. It requires the new instance to have a different start value and Browser to have the original one. The [generation 3 trace](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/notes/hw-runs/2027-01-01-cycle56-g-after.txt) records the following results.

| Service replaced | Surface before and after | Frames before | Frames after | Frames reported seen after |
|---|---|---:|---:|---:|
| Draw | 771 → 771 | 16 | 31 | 30 |
| Compositor | 771 → 1284 | 34 | 16 | 15 |

Draw’s start value changed from 3333290 to 3356390. Compositor’s changed from 3333233 to 3356844. Each status reading includes `seen`, incremented by Compositor when the reply to `show` reports the picture seen.

A frame count belongs to a stream. It starts again when Compositor creates the replacement window. The second row therefore requires two readings of the new stream. It advanced from 14 to 16 frames while visible. The test returned to Classic and checked that no dial remained mounted.

To repeat this work, run [the host checks](https://github.com/wesen/2026-12-24--f12-os/blob/e7a087e30f6dadf2b31c4331b81d201e9026c121/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/10-recovery-host.sh) from the project root. On a development laptop running Glimmung with the bench connected, run the laptop script with the bench address as its argument. It deliberately interrupts Draw and Compositor. Compare the surface numbers, service start values and frame counts in the output.

## Limits

The laptop experiment exercises service termination and replacement. It does not inject an electrical GPU failure or measure the time at which light leaves the panel. The seen counter provides software presentation feedback. The clock is a program whose complete input can be reconstructed from parameters and the current time. A mesh producer that supplies incremental changes also needs a complete geometry revision after loss of resident state. The clock test provides no evidence about that additional requirement.
