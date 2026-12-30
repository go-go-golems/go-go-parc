---
title: Scheduling visible image streams in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: b7c07cd27219c026921f8ee5dbe3c46daa0f11ec
ticket: F12-COMPOSITION
---

# Scheduling visible image streams in Glimmung

A clock dial can change sixty times per second while its date, buttons and surrounding desktop remain unchanged. A radio scale changes when its application supplies new coordinates. Both need a destination image, an initial drawing, a way to wait for available storage and a rule for suspending work when the image disappears. Glimmung now implements those operations in one service, Compositor.

This third milestone of F12-COMPOSITION covers the sweeping and ticking Paper Clock and the ordinary Noise tuner. On the Framework Laptop 12 a visible sweep produced 121 images in 2.017 seconds with zero new Browser paintings. In a separate interval of the same duration the fully covered ticking clock stayed on frame 192 without a pending clock deadline. This report explains the service protocol, the timer change in QuickJS and how the measurements distinguish an invisible placement from an unused image.

The scheduler handles complete image parameters. Two existing paths retain their own execution rules. The optional Viz Echo filter processes pixels in Browser before display. Noise Room updates its indexed geometry relative to an earlier version, so it still uses ordered pose submissions.

## Components and ownership

Glimmung runs local HTML applications inside a Browser service. In Paper, the clock application owns the HTML date, second-hand control and palette button. Blink computes their geometry and the box occupied by a custom element, `glimmung-surface`. An element identifies an installed drawing program, in this case a fragment shader that computes the colour at each pixel. The page cannot submit a path for the native service to evaluate.

Browser sends Compositor an element key, program name, width and height in physical pixels, scheduling policy and numeric parameters. Compositor checks that the call came from the local Browser. A package factory is the built-in JavaScript function that supplies a graph, input checks and a policy for a program. Its mount method validates the input and constructs a stream. A stream combines a graph describing one image with a policy describing when to produce another.

A graph specifies the image operations and their dependencies. A mount associates one running stream with an element. Its surface is a numbered image target. A placement gives that surface a rectangle and clip on the screen. Multiple placements can refer to the same surface.

Compositor opens a surface with two picture slots and authorizes Draw to write into it. Each slot holds a complete image, so one can be drawn while the other is displayed. The kernel’s show reply identifies which slots the producer may use next. Browser’s start timestamp identifies its running generation. Compositor retires its mounts when that generation disappears. The distinction between a surface and its individual slots is explained in [[PROJECT REPORT - F12-OS - Image ownership and GPU completion in Glimmung]]. The service prepares the graph through the interface described in [[PROJECT REPORT - F12-OS - Preparing a mesh and shader graph in Glimmung Draw]]. A private record in Compositor ties the stream to this element key, surface, owning Browser generation and drawing parameters. The running loop retains the prepared drawing.

```text
Browser layout → mount(key, program, size, policy, inputs)
                     │
                     ▼
              Compositor record ◄──── visibility from the kernel
                     │
                     ├── prepare once ──► Draw
                     ├── draw one slot ─► Draw
                     └── request show ──► kernel
                              ▲             │
                              └─ free slots ┘
```

Browser receives a surface number to place. That response says which image to embed. To learn how many pictures actually completed the service loop, consult `services.compositor.status()`. The mount response can precede the first drawing.

## Three scheduling policies

The constructors live in `js/www/apps/clock/graphics.js` and `js/www/apps/noise/graphics.js` under `book/kern/devloop`. The service uses them through `bench.composition().programs()`.

| Policy | Variable data | Condition for another visible picture |
|---|---|---|
| `refresh` | Fractional local seconds and palette | The preceding presentation reply returns a free slot |
| `second` | Whole local seconds and palette | The next civil second arrives or settings change |
| `change` | Twelve coordinates grouped into three vectors | The package receives a different parameter set |

For a sweep, the previous show reply supplies the next writable slot. The service samples the current local time as the next drawing begins. It does not predict the exact scanout time. If execution stalls, the next sample uses the current time without producing every intervening picture. For a tick, the package takes the integer part of the same local time. The scheduler computes the delay to the next second from wall time. This civil boundary is the next whole second on the clock. The VM waits for the computed duration on a monotonic clock, which continues advancing independently of wall-clock corrections.

The ordinary tuner supplies six points describing the needle and a reference tick. Its package groups these into three four-component shader uniforms. Equal parameters do not request another picture. An accepted change increments the record’s version. A completed show records the version that was drawn. If several updates arrive while drawing, the next iteration uses the latest values. This rule works for complete parameter sets. Room mesh deltas have predecessor requirements and remain on their existing pose path.

## The first image and visibility

Waiting for visibility before producing any pixels can prevent a new window from ever showing its first frame. The scheduler therefore allows the initial drawing. Subsequent work is governed by the kernel's aggregate visibility signal. The service loop in `js/services/compositor/service.js` can be summarized as follows.

```text
while this mount is current
    if a picture exists and the stream is hidden
        wait for a visibility or lifecycle event
    else if a change-driven stream already shows its current version
        wait for a change
    else
        wait for the civil boundary if a tick is due later
        recheck visibility and the version after waking
        sample the current parameters and draw into a free slot
        if still mounted, request presentation
        record the version and select the next free slot
```

The kernel already computes which rectangles are visible after applying the layers above them. In `kernel/cover.c`, `cover_sees` searches the remaining visible pieces for a surface number. In `kernel/surface.c`, `surface_seen` also accounts for a visible viewer and recording demand. It sends a change event to the owner. This distinction matters when one image occurs twice. Covering the first occurrence still leaves work for the second.

Removing every placement suspends new independent work once outstanding operations settle. The surface stays allocated. A hidden tuner keeps the latest parameters. A clock samples the time again when revealed. A change of size or program replaces the surface and retires the old loop, and an unmount request identifies the surface generation to retire. These checks keep a delayed response for the old window from being applied to the replacement.

## Cancelling a pending tick

An ordinary `sleep(ms)` creates a promise and a timer in the service's JavaScript VM. Resolving a separate visibility promise could let the scheduler continue early while the original timer still caused a wakeup. The old whole-program reset would also disturb unrelated operations.

The change in `js/jsvm.c` records the identity of the promise in its existing wait record. Its resolver holds the promise alive. `bench.wakeSleep(promise)` finds the matching pending timer in this VM and marks it due. Message waits are excluded. The usual VM turn resolves the promise and frees the record. The scheduler rechecks the mount before drawing. A visibility event, a palette update and retirement can all interrupt the same wait.

The device test started a one-second timer and a shorter timer, explicitly woke the long one and observed the completion order `early, ordinary`. That check demonstrates early completion. The controlled host test (ticket log `sources/c-schedule.txt`, lines 1–2) also checks that the clock's pending timer is removed on hide, that an update while hidden produces no drawing and that a delayed presentation can finish after unmount without leaking a window.

## Device experiment

The test in `scripts/12-streams.py` records timestamps, Compositor status and Browser's picture counter. In `user/browser/main.cc` the `Report` function clears the Browser counters after each read. Consequently the ending Browser count is the number of new paints in the interval. The Compositor frame count is cumulative for a mount, so it requires subtraction.

| Observation on surface 1794 | Initial frame | Final frame | Result |
|---|---:|---:|---|
| Visible sweep | 63 | 184 | 121 completed frames, zero Browser paints |
| Original dial covered, second placement visible | 190 | 191 | Tick continued |
| Both placements unavailable | 192 | 192 | Hidden for 2,017 ms, deadline absent at both samples |
| Original dial revealed | 192 | 193 | New image and next deadline on the same surface |

These counts measure completed show replies. They cannot establish physical scanout times or energy consumption. In [the generation 8 trace](https://github.com/wesen/2026-12-24--f12-os/blob/b7c07cd/notes/hw-runs/2026-12-30-composition-hw-c4.txt#L1-L12), lines 2–4 give the sweep counts. Line 5 records the three layout rectangles in CSS coordinates. The corrected cover extends from x = 88 to 1,358 and y = 117 to 1,387. Lines 8–9 give the timestamps 1798662333065 and 1798662335082, both with a null deadline and frame 192. Line 10 records the resumed tick.

## Test setup and additional consumers

The first attempt to cover the dial failed. The overlay was a child of a transformed Paper container. Its left edge was at x = 206 while the dial started at x = 90. A portion of the clock remained visible. The corrected test appended the overlay to the document body, verified all four edges and located the additional placement outside the cover on the left. A second setup failure exposed Paper's retained Tick setting. The test now explicitly selects the sweep before sampling. The logs are `notes/hw-runs/2026-12-30-composition-hw-c2.txt` through `-hw-c4.txt`.

The Noise test observed surface 2306 advance from parameter version 3 to 5 with no deadline. Turning on Viz Echo moved the effect to Browser-owned surface 2563. This optional native filter requires CPU access to the drawn pixels before presentation. Switching it off returned to a new scheduled surface 2818. Closing the tuner removed that mount. See [the change and Echo trace](https://github.com/wesen/2026-12-24--f12-os/blob/b7c07cd/notes/hw-runs/2026-12-30-composition-hw-c5.txt#L1-L6). The application can still spend time generating new coordinates. A change-driven compositor has no independent periodic timer for that work.

## Reproduction and scope

Run `node host/streamtest.mjs` from the devloop kit for controlled visibility, coalescing and delayed delivery. On the laptop, use generation 8 with the matching `browserstreams` image. From the repository root run the F12-COMPOSITION ticket scripts `08-desktops.py`, `12-streams.py` and `13-change.py` with the laptop address. They exercise real applications and switch desktop views. Live frame counts and surface numbers depend on timing. Compare the counter relationships, visibility transitions and disappearance of the retired mount.

The next roadmap milestone concerns retaining Classic placement dependencies as windows change. The measurements here concern scheduling on already placed surfaces.
