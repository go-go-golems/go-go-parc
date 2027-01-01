---
title: Composing translucent Classic windows from held GPU images
tags: [project, f12-os, graphics, composition, gpu]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 3051605af19fb206f59eef34cba05272c36a0b06
ticket: F12-COMPOSITOR-NATIVE
---

# Composing translucent Classic windows from held GPU images

Glimmung’s Classic desktop can place a copy of one application inside another window and vary the opacity of the inset. The underlying application produces a picture. A placement specifies the part of the picture to sample, the destination rectangle, the clip and the amount of the background that should remain visible. Changing the placement can leave the picture itself unchanged.

The first native composition milestone extends the direct GPU route to uniform opacity. On the Framework Laptop 12, both Overlap and Embed produced a Classic scene at half opacity with zero bytes recorded for Browser staging and texture upload. A separate two-color experiment checked the result at the display boundary, including reuse of an output buffer that already contained a blend. This report explains the resource and pixel rules behind those observations.

## Producer and consumer boundaries

Browser hosts the local desktop. Blink computes layout and paint commands. Skia executes those commands into a writable slot of a surface. A surface is an allocation containing one or more pictures, with access controlled by the kernel. Once a picture has been published, consumers can request access to that specific version. Draw uses a grant to acquire a read of a specific source revision. This read reserves the existing storage through completion of the GPU work. It creates no copy of that image. The grant authorizes the read and the hold protects the storage.

There are two useful sources for Classic. Overlap can take two rectangles of an already painted desktop. Both rectangles then refer to the same published version of the same storage. Embed can instead ask Browser to paint the contents of an eligible local iframe into an independent image. A neighboring DOM element cannot appear in the inset merely because it covers those coordinates on the desktop. For a dirty export, `Export::Paint` in the [executor](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/user/browser/scene_executor.h) acquires a destination and calls `blink_tile` to paint the child. That is a code observation. The fixture does not measure the cost of this additional paint.

The [Classic layout builder](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/js/www/desktop/classic/scene-layout.js) produces a list of sources and an ordered sequence of placements. The [native Browser executor](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/user/browser/scene_executor.h) resolves each source and assembles a drawing request. The [Draw service](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/js/services/draw/service.js) acquires the input images for this request and submits the commands. Presenter and Screen then arrange for the completed output to become visible. The application controls do not need to know the GPU address of any input.

```text
desktop front ── crop A ──────────────┐
                crop B or iframe ─────┤
                                      ▼
                       clear, background, foreground
                                      │
                               output slot
                                      │
                             display submission
```

The old route required opaque placements before using direct samples. The alternative for a translucent composition included a software step that assembled source pixels for the renderer. Extending the existing picture operation was enough for a single opaque source. Both the [design guide](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/design-doc/01-native-composition-and-application-image-ownership.md) and the code distinguish the more complicated case where several images first have to be combined into one group.

## Pixel arithmetic

An XRGB picture has three color channels and an unused byte. Its opacity cannot be read from that byte. For a placement with opacity `a` and an opaque background, the required result for each channel is

```text
output = a × foreground + (1 − a) × background
```

The existing [veil shader](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/js/drivers/render.js) samples RGB, multiplies each component by the placement opacity and supplies the opacity as its output alpha. This is premultiplied color. The blend operation adds that shader output to the background attenuated by one minus alpha. Multiplying the shader result by alpha a second time would make a half-intensity foreground contribute only a quarter of its original intensity.

Consider a red source with channel values (200, 0, 0) and a blue source with values (0, 0, 200). At half opacity the result should be (100, 0, 100), encoded as `#640064`. Reversing foreground and background gives the same result at exactly one half. The quarter-opacity case distinguishes those orderings. The expected red channel is 150 and the expected blue channel is 50.

Draw validates the option before acquiring readers. The opacity must be a finite number in the closed interval from zero to one. The direct route rejects smoothing, a separate tint and the alternative input convention in which colors have already been multiplied by a pixel alpha. Nearest sampling avoids interpolation between neighboring texels. The hardware fixture samples interiors and does not test the accuracy of every crop edge.

## Permission and command reuse

A source description includes a surface number, an allocation identity, a picture slot and a revision. A consumer needs all four to identify the intended pixels. A surface can change storage after a resize. A producer can also replace the contents of a free slot without changing the allocation. The scope of the read is tied to the Browser output. A second placement referring to the same revision can reuse the same read.

Draw can retain a GPU command list for a particular output slot. The cache key includes the input address and layout, destination geometry and opacity. A changed opacity changes the commands. A fresh revision at the same address can sometimes use the existing commands. The new request must still acquire its own readers before using the list. The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/host/mixedtest.mjs) exercises repeated opacity values, a change of address, loss of a grant and a failed pending submission. The [result](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/alpha-host-2.txt) records 46 balanced writer jobs.

## Output repair

Suppose slot zero still contains the previous result (100, 0, 100). Applying half-blue again over those pixels gives (50, 0, 150). This would visibly change a stationary scene merely because one storage slot had been reused.

The [executor](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/user/browser/scene_executor.h) clears the full field and redraws the placements in order whenever the scene contains a translucent placement. Fully transparent foregrounds contribute no draw operation. The [layout admission code](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/book/kern/devloop/user/browser/scene.h) also omits those placements from the hit list. A fully opaque scene retains its existing ability to repair selected areas.

A more selective algorithm could reconstruct the background only within damaged rectangles. It would have to account for earlier coverage in each physical slot, changed clips, overlapping foregrounds and every lower layer contributing to a translucent pixel. The simple full-field redraw establishes the expected colors before attempting that optimization. The count of restored pixels measures the extent of that work. It does not isolate the duration of clearing the field.

## Hardware and simulator checks

The [hardware fixture](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/02-opacity.py) paints the two colors in separate parts of the desktop. It first verifies the source pixels. It then requests a 128 by 48 output. The background fills the field. The foreground also spans the field but a clip restricts it to the left 64 columns. After the display reports the requested scene label as active, the test captures two points at x coordinates 12 and 76, both at y coordinate 12.

| Opacity | Inside the clip | Outside the clip | Output slots in order |
|---:|---|---|---|
| 0.50 | `#640064` | `#c80000` | 0, 1, 2, 0 |
| 1.00 | `#0000c8` | `#c80000` | 1, 2, 0, 1 |
| 0.00 | `#c80000` | `#c80000` | 2, 0, 1, 2 |
| 0.25 | `#960032` | `#c80000` | 0, 1, 2, 0 |

All sixteen pairs in the [panel log](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/notes/hw-runs/2027-01-01-cycle56-alpha-colors.txt) matched exactly. Four submissions per case exceed the three output slots. The fourth reading therefore exercises a slot with previous contents. The field contains 6,144 pixels. The restoration counter reported 6,144 for every fractional frame and zero for the opaque sequence where new coverage was complete. The [QEMU run](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/alpha-guest.txt) passed 51 checks across desktop scenes, page painting and rendering. The simulator verifies dispatch and accounting. The color table comes from the laptop.

The [control test](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/04-classic.py) used the six-window Classic Log desktop. [Overlap](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/notes/hw-runs/2027-01-01-cycle56-alpha-ui.txt) held one desktop image. Embed held two inputs including independent image 8452 at revision 553. In each case the field covered 2,142,720 pixels. These single observations establish the route selected under real UI controls. They cannot establish a speedup or a frame-time distribution.

To try the feature, open two ordinary HTML tiles in Classic, select **Scenes**, then **Overlap** or **Embed**. Choose **Normal** and change **Opacity**. The status line identifies Draw. End the scene with Escape.

## Remaining work

A composite source may include a native drawing and an HTML control over it. Applying half opacity separately to both would let the drawing remain visible through a control that should cover it completely. The group must first resolve its internal coverage and then blend as one image. This is the next milestone along with masks and the other effects.

The fixture uses a single translucent foreground and a fixed clip. It does not exercise several translucent foregrounds or moving clip boundaries. The hardware readings describe one Framework Laptop 12.

The counters here cover Browser staging and texture upload for the scene. They exclude the cost of producing the source pictures, GPU reads and output writes, and display scanout. The [installed build](https://github.com/wesen/2026-12-24--f12-os/blob/3051605af19fb206f59eef34cba05272c36a0b06/notes/hw-runs/2027-01-01-cycle56-alpha-keep.txt) therefore demonstrates direct input sampling for the tested operations. Eliminating the additional application paint and measuring full-field work remain separate engineering tasks.
