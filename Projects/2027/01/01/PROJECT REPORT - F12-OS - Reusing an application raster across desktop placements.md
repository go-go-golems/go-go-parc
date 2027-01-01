---
title: Reusing an application raster across desktop placements
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 3805dc91fcacb4e10b47cf16f043393c8ac1455a
ticket: F12-COMPOSITOR-NATIVE
---

# Reusing an application raster across desktop placements

A browser can present a local application in its usual position and also display a scaled copy elsewhere. The challenge is preserving the application's pixels independently of whatever overlaps its original position. In Glimmung the local desktop is a Blink document. Some applications occupy named child frames. The Browser service can export one of those frames as an image and ask Draw to display it at several positions.

This chapter covers mounted local applications with a contiguous, independently reproducible paint record and opaque rectangular coverage. Initial export still needs a raster if the first desktop picture has already been drawn. The measurement concerns subsequent changes. An eligible change should require one playback of the child's drawing commands. A change to a projection's position should require none.

## Paint order and source isolation

The [test program](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/27-tiles.py) creates a 72 by 48 child at panel position (240,120). A sandboxed sibling covers its left 36 columns in pink. Two other positions display the application, one clipped and the other scaled. The source contains 3,456 pixels, or 13,824 bytes at four bytes per pixel before any row padding.

Cropping the final desktop would put pink into the projection. Drawing the child over the completed desktop would cover the pink at home. A separate application raster in addition to normal playback preserves both colors, but repeats the child's drawing.

Blink records drawing commands in chunks associated with transform, clipping and effect state. In [Locate](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/book/kern/devloop/user/browser/blink/layers.cc), Browser identifies a unique local frame, checks origin access and privacy, verifies the owner rectangle and records a document token. The name identifies a location in the frame tree. Navigation can replace its document while leaving the same name in place. Checking the token prevents the previous binding from silently following that change.

The clip property of each chunk points into a tree. Following its parent pointers must reach the child viewport clip. This includes nested clips inside the child. The transform and effect properties have separate eligibility checks. A rejected request reports the relevant condition, for example `application changed document`. Interleaved records, native layers and backdrop dependencies prevent an independent export. For substitution into the parent the implementation additionally checks for an opaque rectangle covering the application under simple effects and clips. A failure to prove coverage leaves ordinary parent playback in place. That case is outside the single-playback result.

## Image ownership

The [executor](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/book/kern/devloop/user/browser/scene_executor.h) owns the application surface. Blink receives borrowed callbacks during a synchronous paint. For new content the callback obtains a writable slot. Skia wraps that slot with its actual row stride and plays the child record into it. For repair alone the callback supplies the previous image. Skia can wrap the pixels in a read-only image without allocating a second copy of the source.

The desktop paint sequence for each damaged region is

1. Play parent chunks preceding the child.
2. Draw the child image at its original position under the region clip.
3. Resume parent playback after the child's final chunk.

This preserves the sibling's paint order. Browser seals the child lease before publishing the base. Subsequent Draw requests refer to the published source revision. The desktop and projection still have distinct output buffers and presentation operations. Sampling into the desktop writes destination pixels. Neither operation implies that scanout uses the application buffer directly.

## Invalidation and the crash

A damage rectangle describes where the final result might have changed. It does not identify the author of the change. The [first hardware check](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/notes/hw-runs/2027-01-01-cycle56-replay-app.txt) counted two child replays and three samples during a single requested color change. We added a Blink RasterInvalidator for the selected child subset. This allowed the comparison to ignore unrelated changes that happened to overlap the same rectangle.

A second problem appeared under repeated changes. The first version advanced this comparison only when the enclosing paint required the child. Blink can move cached display items from the preceding paint artifact. Keeping a reference to an earlier artifact does not preserve those moved items. The [revised lifecycle](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/book/kern/devloop/user/browser/blink/document.cc) advances active child histories before clearing property changes and before the empty-damage return. A pending change remains recorded until playback.

The [fault record](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/trace-crash.txt) identifies two Browser exits at `0x1be2274`. The disassembly shows `mov 0x8(%rdi),%r8d` at the start of `gfx::Rect::Union`. A read at address 16 implies a destination pointer of 8. The supervisor restored the previous service. The missing caller address limits the diagnosis. Stale comparison state explains the failure pattern and the effect of the fix, but the trace cannot prove the exact sequence of invalid accesses.

## Verification on the Framework

In the [corrected run](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/notes/hw-runs/2027-01-01-cycle56-track-app.txt), surface 26629 advanced from revision 2919 to 2921. Both projections changed to `#45c11b`. At home the left sample remained `#e21a77`. Across the change the counters read `childReplays: 1, childSamples: 1`. The placement-only change reused revision 2921 with both counters at zero. Draw still read the existing source for the projection. Replacing the document invalidated the binding. The sandboxed sibling was denied and Browser returned to its original surface count.

The [repeated trace](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/notes/hw-runs/2027-01-01-cycle56-track-trace.txt) alternated the previous and revised Browser images. The revised image completed 24 updates across Classic and Paper with 24 replays and 25 samples. The extra sample is consistent with desktop repair. The counters do not identify its precise cause. The counters aggregate all mounted children, so this interpretation requires the single-child fixture.

To reproduce the distinction, run [the trace](https://github.com/wesen/2026-12-24--f12-os/blob/3805dc91fcacb4e10b47cf16f043393c8ac1455a/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/09-trace.py) with `--free` on a bench with the named images loaded. Compare the four `TRACE track` records. Then move only the projection in the color fixture. A correct implementation can change the display label without changing the source revision. Timing and CPU cost require a separate comparison with refresh phase controlled.
