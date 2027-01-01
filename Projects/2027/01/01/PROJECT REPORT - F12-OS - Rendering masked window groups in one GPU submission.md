---
title: Rendering masked window groups in one GPU submission
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 02a80caff56251d5d1b0c84717e59b9bd74b0d73
ticket: F12-COMPOSITOR-NATIVE
---

# Rendering masked window groups in one GPU submission

Glimmung is an operating system for the Framework Laptop 12. Its Classic desktop can display a live drawing, HTML controls over the drawing and an independent view of the complete application inside another window. This report describes the GPU implementation of opacity, masks and blend modes for those window groups. The key question is which color the renderer should use as the background at a point covered by two children of the same group.

## Group semantics

Consider the actual inputs of the [panel test](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/05-groups.py). A gray background has channel values (64, 64, 64). An opaque red drawing (200, 0, 0) has an opaque green control (0, 200, 0) over its right half. The user sets opacity to one half for the entire application.

Outside the control, averaging the red drawing and gray gives (132, 32, 32). Inside the control the application's color is green, so averaging it with gray gives (32, 132, 32). An implementation that first blends the red drawing into the background and then blends green into the result produces (66, 116, 16). Measuring the red channel under the control distinguishes the two implementations.

An XRGB picture has three color channels and an unused fourth byte. Each covered point in such a picture is opaque. This makes the topmost covering child the only child that contributes to the group color at that point. A separate mask can vary the opacity of the application as a whole.

## Converting the layout into drawing operations

Browser resolves the application rectangle and its component pictures. Each source identifies a specific allocation, picture slot and published revision. A slot is the storage for a picture. Draw calls `acquireSet` to reserve the selected storage for the submitted job. The [kernel](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/kernel/surface/surface.c) prevents the producer from writing the held slot until the job retires. Reusing the same desktop image for the control and mask requires only one such read.

The [layout decoder](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/user/browser/scene.h) accepts an optional ninth placement field after the clip. That field indexes the transaction’s source list. It selects one image with no nested parts, resolved to the same allocation and revision used by the rest of the transaction. The mask uses that source's red channel as coverage. In the fixture the source has full red on the left and a value of 128 on the right. The placement is scaled from 64 to 128 columns, then clipped to columns 8 through 119. Coverage must follow the original placement through that clip.

The [executor](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/user/browser/scene_executor.h) converts the visible portions into an ordered list of picture operations. A flat source with ordinary opacity still uses the earlier single-image path. An effect that reads the background, a mask or a translucent group of overlapping parts invokes the new group operation.

## One temporary image

A straightforward implementation would paint all the children into a temporary image, then combine that image with a copy of the background. For opaque children we can reduce the number of temporary images. Keep the original destination unchanged until every child of this group has been evaluated.

```text
copy the clipped destination into temporary storage
for each opaque child in paint order
    sample the original destination and the child
    evaluate the selected blend and mask
    replace the covered pixels in temporary storage
copy the resolved region back to the destination
```

Copying the destination first preserves any gap between children. Replacing pixels in the temporary image means a later control discards the result computed for the body underneath. Each child samples the same original destination. A subsequent group sees the resolved result of the previous group.

The [Draw service](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/js/services/draw/service.js) generates a shader using the existing execution-unit compiler. For each normalized channel, let D be the background, C the child color and t the product of placement opacity and mask coverage. Without a mask, coverage is one. The result is D + t × (B − D).

| Mode | B |
|---|---|
| Normal | C |
| Difference | absolute value of D − C |
| Multiply | D × C |
| Screen | D + C − D × C |

With half opacity and the partial mask, t equals 64/255. Green under Normal consequently contributes about 34 units above the original green level of 64. The red and blue levels fall to about 48. The panel returned `#306230`, or (48, 98, 48).

## Storage lifetime and cancellation

The fixture needs 112 × 48 × 4 = 21,504 temporary bytes. Draw reserves the largest clipped extent required by any one group in a job. Where the remaining render pool is smaller, it processes horizontal bands. Each band's source coordinates still refer to the original rectangles. All groups share the reservation in command order. The [render driver](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/js/drivers/render.js) inserts synchronization when sampling a previous render target.

In `compose`, the calls to `groupPass` append to one command list. The single `list.run` submits all its passes. This is a property of the code, not a measurement of hardware scheduling. The application receives no surface identifier for intermediate data. A command cache entry includes the temporary memory's address and size as well as the resolved input bindings. Each request independently acquires the input revisions before looking up cached commands. The serialized Draw request releases the pool reservation after the list finishes or fails.

The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/book/kern/devloop/host/mixedtest.mjs) supplies a 4,096-byte pool to a job with two 32 by 64 groups. Each needs 8,192 bytes and therefore two bands. It pauses the simulated submission, checks the outstanding reservation, rejects completion and checks that no output was published. A retry builds the commands and a further request reuses them. This test exercises service accounting with a stub engine. It does not inject a hardware reset.

## Evidence from the Framework

The [first test](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/notes/hw-runs/2027-01-01-cycle56-group-colors.txt) failed before it could compare pixels. Its setup ran in a temporary evaluation process which exited and lost its surface. A [small probe](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/notes/hw-runs/2027-01-01-cycle56-group-probe.txt) confirmed that the existing development service could retain the producer between requests. The corrected fixture kept that producer alive until cleanup.

The [generation 5 log](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/notes/hw-runs/2027-01-01-cycle56-group-colors-2.txt) records the following panel samples. The mask changes only the right sample.

| Mode | Exposed drawing | Control without mask | Control with partial mask |
|---|---|---|---|
| Normal | `#842020` | `#208420` | `#306230` |
| Difference | `#644040` | `#406440` | `#405240` |
| Multiply | `#392020` | `#203920` | `#303d30` |
| Screen | `#8b4040` | `#408b40` | `#406640` |

Changing the body from red to blue advanced its revision from 254 to 266. The exposed sample changed to `#202084`. The covered sample stayed `#306230`. The fixture also checks points outside the clip and waits for the requested display label before capture. [QEMU](https://github.com/wesen/2026-12-24--f12-os/blob/02a80caff56251d5d1b0c84717e59b9bd74b0d73/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/group-guest.txt) passed 55 checks including submission of all four masked modes. The hardware color experiment covers selected interior and exterior points on one laptop.

## Scope and next step

In Classic, choose **Scenes → Overlap** with two ordinary HTML tiles. Set opacity below 100% and change Effect. The captured frames report `stagedBytes: 0` and `uploadBytes: 0` for Browser in each case. These counters do not measure the difference in frame time against the previous code. It still reads and writes temporary pixels, and it assumes opaque children. A source with its own per-pixel transparency would require composition of child alpha before applying the group mask. The next problem is upstream of blending. An exported HTML application can still execute its paint commands once for the desktop and again for the independent picture.
