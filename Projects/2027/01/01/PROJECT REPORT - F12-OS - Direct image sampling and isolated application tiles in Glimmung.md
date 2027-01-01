---
title: Direct image sampling and isolated application tiles in Glimmung
type: project
status: active
tags: [project, f12-os, graphics, browser, compositor]
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 9fa6da485bb3cdae41e350cba5ffa1c935e633ee
ticket: F12-SKIA-BROWSER
---

# Direct image sampling and isolated application tiles in Glimmung

Glimmung's Classic desktop can display a live application inside another window. The same application may also appear in a thumbnail. Two decisions determine whether these views are correct. The renderer needs an image containing the right pixels, and the input handler needs to know which arrangement of those pixels was on the screen when the press arrived.

This article describes milestones B4 and B5. It builds on [[PROJECT REPORT - F12-OS - Desktop base publication and panel repair in a userspace presenter]]. The earlier work gave the local HTML renderer a protected image that supplies the desktop background. B4 lets the graphics service sample that image directly. B5 adds an independent image for one application when a rectangular region of the desktop would include unrelated content. The independent export supports opaque, unblended local HTML frames without native parts. The measurements come from Framework Laptop 12 cycle 56 and cover software and display acknowledgements. Physical input-to-light latency remains unmeasured. Host tests and QEMU exercise the individual contracts.

## Image ownership and placement

Browser renders trusted local HTML with Blink and Skia. Page runs external web content separately. Draw submits graphics commands. Surface is the kernel facility that allocates storage and records which processes can read or write it. Presenter uses the selected windows and desktop to plan updates to a display buffer.

A **surface** has a handle and an allocation of memory. The allocation contains several images of the same dimensions, called slots. A producer can write one slot while an earlier image is being read. A **front** is the currently published slot. Its revision identifies a publication. The same slot can contain different revisions over time.

A **placement** tells Draw where to sample an image and where those samples should land in the output. Two placements can share a front. The source coordinates can describe a region of the desktop or all of an independent image. These choices have different access requirements.

| Operation | Authorized source | Work at a change |
|---|---|---|
| Opaque desktop overview | Browser's current desktop base | Sample the relevant regions of the existing front |
| Independent HTML inset | Private rendering of one eligible child frame | Raster the child when invalidated, then reuse its image |
| Placement motion with unchanged content | Already published source revisions | Draw the changed arrangement and record new hit geometry |

The first operation is sufficient for a preview of an unobscured region within the local desktop. It fails for a covered window. If a sibling covers half the frame, sampling the base reproduces that sibling. A sampling rectangle also provides no protection to a process that can address pixels outside it. The second operation removes the sibling before pixel generation. The implementation confines the intermediate image to a scoped Draw job for its owner's output.

## Direct admission of a drawing job

The [Classic planner](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/js/www/desktop/classic/scene-layout.js) separates sources from placements. It sends a compact request containing the layout epoch and output handle when the geometry is unchanged. These values identify a layout. They cannot identify the current pixels of each application.

The [scene executor](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/user/browser/scene_executor.h) asks Surface for front identities on each execution. The desktop owner scopes its output to the required sources. A scope names the allowed input allocations and the recipient. The recipient for this path is Draw. An image key identifies the surface, allocation, revision and slot. The output job protects a specific destination. Between the time Browser reads an image key and Draw submits work, the producer may publish another image.

```text
resolve the current keys for the accepted layout
reserve a writable output slot
acquire the input set against the output grant
    check the complete set of image keys
    import each distinct accepted front once
submit the placements using the imported addresses
retire the input holds when the hardware finishes
```

The [Surface implementation](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/kernel/surface/surface.c) checks the complete set before making mappings. A stale key rejects the attempt. A failure while mapping releases previous imports. Draw cannot use a writable destination as its own input. Repeated uses of one image share a mapping. A successfully submitted job retains readers until completion, including when its result has been canceled. The [host tests](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/host/surfacetest.c) deliberately change a revision in a set with two identical desktop keys. They check the number of imports before rejection and after correcting the key.

Copying each region to a private CPU buffer would also produce stable input data. The cost would include filling those buffers and uploading their bytes for drawing. Direct admission replaces these transfers with validation and reader lifetimes. It also requires an explicit retry when the chosen front has changed. Browser keeps the previously accepted frame and requests a fresh attempt.

In the [first physical check](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-direct.txt), a 64 × 48 region appeared twice. Both locations read `#67214e`. After an HTML change, both read `#def236`. The Browser counters for staging and uploading were zero on both submissions. Those counters measure specific transfers at the Browser boundary. They exclude Skia rasterization, repairs to rotating slots, cache maintenance, GPU reads and writes, and final presentation.

### Simulator permissions

The first [guest run](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/direct-guest.txt) returned `Classic frame failed`. The [simulated GPU](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/kernel/sim/gpu/gfxfake.c) required write permission when translating a read. This assumption only became visible when a real read-only desktop front reached the simulated execution path. The translation now distinguishes a read from a write, including on a cache hit. Granting write access to the input would have defeated the writer exclusion being tested. The [corrected run](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/direct-read.txt) passed all five checks.

## Independent rendering in Blink

Classic uses [an independent inset](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/js/www/desktop/classic/scenes.js) for an opaque, unblended HTML application with no native parts in Embed mode. Grid and Strip can reuse the desktop directly. Existing paths handle applications with independent graphics parts and effects that require a different renderer. The scope of this experiment is a named, local, same-origin child iframe with a rectangular viewport and translation or scaling.

Blink retains the results of painting as drawing commands grouped into chunks. A chunk has state describing its transform, clip and effects. A clip describes which part of a drawing can contribute pixels. Chunks within an iframe inherit its viewport clip, including through further nested clips. An overlapping sibling has a different ancestor in the clip tree.

[`blink_tile`](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/user/browser/blink/layers.cc) finds the named frame, checks origin and privacy, and verifies the requested rectangle against the iframe owner's layout. The test `clip.IsAncestorOf(state.Clip())` compares nodes in Blink's own paint tree. Two frames may occupy identical rectangles. Each owns a separate viewport clip node, so the sibling's chunks fail this test even when their coordinates match. The security-origin check occurs independently of this geometry test. The selected commands are replayed through the existing paint record conversion into a managed Skia target. Backdrop-dependent effects and foreign layers in those chunks are rejected. On a retained placement, the code rechecks access and geometry. A newly private frame cannot continue serving the cached image.

The target has an opaque white background. It is dedicated to that application. Browser still paints the ordinary document. A changed export therefore has an additional raster cost. The current implementation shares this second raster across placements. Substituting the private surface into the original document stack would require precise reconstruction of foreground content, opacity groups and clipping. That work remains open.

### Memory layout and isolation

The [test application](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/27-tiles.py) occupies 72 × 48 panel pixels. A sandboxed magenta frame sits above the application and covers its left half. This fixture checks pixel isolation. A separate 96 × 48 scene below tests a moving control. The fixture checks that its document is inaccessible from the parent and that the panel actually contains both magenta and blue before composition. It then draws the application twice. The first placement clips away eight pixels on the left. The second scales the entire image to 144 × 96.

| Storage per image | Calculation | Bytes |
|---|---|---:|
| Visible pixels | 72 × 48 × 4 | 13,824 |
| Aligned rows | 320 × 48 | 15,360 |
| Page-aligned slot | 4 × 4,096 | 16,384 |
| Three slots | 3 × 16,384 | 49,152 |

Each row has 288 visible bytes. Surface rounds the pitch up to a multiple of 64. The remaining 32 bytes of each row and the 1,024 bytes after the last row cannot be checked from a screenshot. Surface clears new storage. Browser clears the rows including their padding before replay. A [separate diagnostic build](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/33-audit.sh) checked all words of all three slots. It required the intended solid RGB pattern in painted areas and zero in unused storage. No scan runs in the production draw loop.

The [audit log](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-audit-denied.txt) records blue and then green in both placements. The sample outside the clip remained `#212622`. Asking for the sandboxed frame itself returned `application unavailable`. Closing the scene returned the number of Browser allocations from three to one. The [host RPC test](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/final-host.txt) separately rejects a Page caller for scope, peek, sample and direct admission. The [guest tests](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/final-guest.txt) exercise the real Page paint and resize path separately from the local desktop.

## Publication timing

The first isolated image used the ordinary window publication operation. It waited for a display selection even though Draw was its only consumer. This created two scheduling points for one visible output.

The new [`seal` operation](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/kernel/surface/rpc.c) accepts a private image and a matching CPU write lease. It revokes the writer and sets the new front immediately. Publication creates no read permission. The owner's output must still have a grant naming this image and Draw as the recipient. A held reader prevents replacement. The image cannot be mounted as a layer. Only the composed result competes for a display turn.

These are individual observations across builds. The comparison is useful for checking the removal of a scheduling dependency. It cannot establish a general speedup or typical frame latency.

| Fixture | First preparation | Second preparation |
|---|---:|---:|
| [Window publication](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-tile-css.txt) | 17.269 ms | 10.940 ms |
| [Private image publication](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-sealed.txt) | 0.343 ms | 0.114 ms |
| [Final isolated-frame run](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-tilefinal.txt) | 0.283 ms | 0.115 ms |

Preparation is the first element of `stats`. It measures elapsed time from starting the frame through packing the request, excluding the separately timed sample and unpack intervals. GPU execution and presentation follow. These pairs cover two colors in a small fixture. They establish that the intermediate can be made available without the extra display wait. The runs used different builds and are insufficient for a distribution of application latency.

### Paper geometry

Paper scales a 1,440 CSS pixel page to a 2,560 CSS pixel viewport. At the laptop's configured scale of 0.75 panel pixels per CSS pixel, the Power Lab frame measured 1,920 × 1,128 panel pixels. Projecting an already rounded child clip produced a height of 1,129. A [one-row probe](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-paper-height.txt) reproduced the discrepancy. The fix compares the request with the owner element's bounds before the child clip's rounding. That preserves exact validation. The [unmodified Paper request](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-paper-final.txt) then succeeded and a privacy change refused reuse. Preparation took 9.077 ms for this much larger image. Raster cost still matters.

## Presentation and input

The input event carries the display label sampled by the kernel. Browser keeps a [history of hit regions](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/user/graphics/placement.h) by serial. Each record contains a source key, clipped hit rectangle, unclipped origin and application pose. The [selector](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/user/browser/scene.h) searches the matching snapshot from foreground to background. A clip changes eligibility without changing the origin. When lookup fails inside the active scene, `Desktop::Select` still consumes the press to avoid selecting unrelated content underneath. The host checks lookup after expiry. The laptop test uses live serials.

In the separate 96 × 48 scene, a green 48 × 48 foreground control moves across a blue background. The [moving control test](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/34-picks.py) temporarily uses the touchpad service's measurement verb to emit synthetic taps. It waits for each active display label, reads back the colors and checks the callback. It restores the kernel's own service afterward. The following observations are from the [final F12 run](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-pose-final.txt).

| Display serial | Pose | Foreground origin | Tap at x=12 | Tap at x=60 |
|---:|---:|---:|---|---|
| 4 | 12 | 0 | Green, key 2 | Blue, key 1 |
| 5 | 13 | 48 | Blue, key 1 | Green, key 2 |

Both submissions used the same two surface and revision pairs, `4356/225` and `4613/226`. The second required a different arrangement and a new snapshot. The content stayed unchanged. The [host fixture](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/book/kern/devloop/host/scenehit.cc) also delivers a delayed pick after the second arrangement has been recorded. The physical run covers service delivery through the kernel and Browser. It does not measure the touch sensor or the time at which the panel emits light.

## Reproduction and scope

1. Run [the host checks](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/29-image.sh) from the repository root. Inspect the delayed hit assertions, Page denials and release of the input set after cancellation.
2. With the project Blink worktree prepared, link Browser and Page using [the link script](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/15-base-link.sh). Run [the isolated QEMU suite](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/30-tile-guest.sh). The final run reports 47 checks with no failures.
3. On a development F12 running the matching build, open Classic, choose Scenes and Embed, and select Battery as the foreground application. The [recorded Classic result](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-inset-result.txt) places it over Agent. For the controlled case use the [display readback fixture](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/26-readback.py) and then the isolated frame fixture. The scripts use the lab's configured address.
4. Compare the [local playback check](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-film.txt) with the [card installation record](https://github.com/wesen/2026-12-24--f12-os/blob/9fa6da485bb3cdae41e350cba5ffa1c935e633ee/notes/hw-runs/2027-01-01-cycle56-keep-final.txt). Playback advanced from 34 to 94 frames with zero reported drops. The installer verified the image and saved the running kernel. A cold boot would be a separate check.

## Later

- Replace the duplicate document raster where Blink can substitute the exported image without changing stacking or effects.
- Extend direct rendering beyond opaque supported placements only where the renderer can preserve blend and filter semantics.
- Measure full interaction latency with physical input and display instrumentation. The available timestamps cover software and display acknowledgements.
