---
title: Noise Room geometry, foreground pixels and input identity
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 826ef1085b62c5221e1828212d4e18b4130a63fb
ticket: F12-COMPOSITION
---

# Noise Room geometry, foreground pixels and input identity

Noise Room is a local application in Glimmung's Paper desktop. It draws a room containing animated creatures. Each creature has a name and a button whose position follows its projection onto the screen. The application computes the position, the graphics service draws the body, and the browser handles the button. All three operations can refer to different instants.

Phase E of F12-COMPOSITION makes one GPU submission responsible for both the geometry and the visible foreground. It retains the matching input data separately. This report develops the ordering requirements, follows a frame through the implementation and describes exactly what we checked on the Framework Laptop 12. The first reproducible experiment is `node host/receivertest.mjs` from `book/kern/devloop`. It supplies the presentation replies in a controlled order.

## System overview

Glimmung is the operating system. Paper and Classic are two desktop environments. Browser hosts the local applications in Blink, Chromium’s HTML layout and event engine. Noise projects the creatures and constructs geometry. Draw retains the last accepted vertex and index data for each stream, called a resident mesh, and runs GPU batches. The kernel Surface service manages buffers and outstanding readers. Scanout is the display controller’s sequential fetch of pixels for the panel. Its active plane address identifies which buffer supplies those pixels.

## Three independent sequences

A **pose** is the application state used for a particular drawing. Here it includes projected feet, scale, depth, height and the text used to identify the creature. A **mesh serial** identifies a version of the geometry stored by Draw. A **picture label** identifies a submitted image for input lookup. A slot is a physical buffer. The same slot receives many different labels over its lifetime.

| Sequence | Consumer | What skipping a value means |
|---|---|---|
| Simulation poses | Mesh encoder | A pose can be replaced before encoding. |
| Mesh serials | Draw | A delta requires its named base, even if that base never reached the panel. |
| Published labels | Display and input | An unselected picture need never receive input. |

Consider a full mesh with serial 10. A translation produces 11 and a second translation produces 12. The latter packet describes changes relative to 11. Selecting 12 directly after displaying 10 is legal once the renderer has applied both translations. Applying the last translation to 10 produces a geometrically different image.

The earlier implementation could put the body in its own surface and restore rectangles from the desktop on top. This copied the areas containing the HTML controls back over the GPU result. For example, copying the name from pose 12 above the body from pose 11 displaced the apparent control. An optional mode copied the complete GPU result into an HTML canvas and updated the controls in a browser animation callback. This coupled painting at the price of transferring and converting the body. Both paths have been removed from GPU Room. The application still has its separate Canvas renderer.

## Building the foreground

The local Blink application computes a map from creature identities to projected geometry. In `js/www/apps/noise/noise.js` the bottom of each button is anchored to the projected feet. The width is the larger of 72 CSS pixels and 190 times the projected scale. The height is the larger of 90 and the scaled creature height. The same map supplies the name and depth order. The original HTML buttons remain available to the browser for focus, keyboard operation and accessible names.

In `js/www/apps/noise/tuner.js` the receiver measures the visible labels and pills relative to the drawing canvas. It paints small, transparent Canvas images and caches each by text, size, scale and style. Moving a label changes its destination. It can reuse the rasterized glyphs. This is an explicit rendering of the controls. It does not reproduce every CSS detail, such as the original asymmetric corner radii or separately styled arrow.

The foreground is captured before waiting for the mesh encoder. The receiver checks the layout generation and the measured output rectangle again when the worker returns. Changing the layout invalidates pending work. An encoder can also have a single waiting pose. Keeping the controls alongside that pose matters because a later request can replace it.

```text
simulation and projection
    ├── indexed sections and mesh base
    ├── transparent control patches in paint order
    └── saved control positions and identities
                │
    submit geometry + patches under a label
                │
    Draw completes the batch → Surface can select it
                │
    input carries a scanout label → restore matching positions
```

## Packet layout and GPU execution

After the section records the packet carries zero or more rectangles. Each starts with signed x and y and unsigned width and height, all in 32-bit words. It then contains width times height tightly packed pixels. The existing three MiB message bound remains in force. The five-creature limit and the wall, add and hush controls account for eight possible patches. Draw checks dimensions, offsets, counts and remaining lengths before mutating reused geometry.

Canvas returns straight RGBA. A translucent red sample of intensity 200 and alpha 128 has a stored red value of round(200 × 128 / 255) = 100. On this little-endian machine the four bytes in memory are blue, green, red and alpha (premultiplied BGRA). For a single channel the blend operation is

```text
stored = round(source × alpha / 255)
result = stored + destination × (1 − alpha / 255)
```

Multiplying the stored red by alpha a second time would darken the edge. Copying the texture without mixing would erase the room in the transparent part of the rectangle. `js/drivers/render.js` selects the existing source-one and inverse-source-alpha factors for these pictures.

In `js/services/draw/service.js`, `paintRoom` puts indexed sections into a batch, then appends the foreground pictures. It uses page-aligned slices of existing graphics storage. The scratch budget includes a maximum request and one possible alignment page per patch. The CPU history for a resident mesh discards the views into the request once their bytes have been staged. Only successful completion installs the next mesh serial. This saves the return trip for the body. Control pixels still travel with each submitted pose.

## Input ordering

The native bridge reserves a free slot and calls `surface.label` before submitting to Draw. Labelling later would allow publication to win the race. The display records the scene label on the scanout buffer. At input delivery the kernel reads the active internal plane address, finds its label and records it in the Browser event. The supported Room configuration has one labelled surface in the desktop layer list. Ambiguous or unavailable identity yields no eligible action.

In `user/browser/glimmung.cc` a pointer, touch or pen down queues the selection callback before Blink dispatches the down. The callback looks in a history of 64 entries, matching Classic's retention depth. It checks that the creature identities and control text remain valid and restores the saved hit rectangles. A missed lookup blocks the press. A finite history limits memory and also limits how late input can arrive. The implementation cannot claim that the label describes the exact instant the finger contacted the device. It samples the display when the kernel delivers the event.

## Hardware and failure evidence

The [edge experiment](https://github.com/wesen/2026-12-24--f12-os/blob/ef6b6c5/ttmp/2026/12/30/F12-COMPOSITION--a-unified-retained-graphics-and-composition-architecture/scripts/15-edge.py) drew an antialiased disk into an 8 by 8 transparent Canvas. Blink composited it over RGB (32,32,32). A mesh drawing placed the same coverage at (48,24) in a 64 by 40 target. A test-only read retrieved the resulting RGB channels. All 192 channel values agreed. This isolates placement and blending for a known input. A comparison of every styled control would require separate reference images.

The [first run](https://github.com/wesen/2026-12-24--f12-os/blob/ef6b6c5/notes/hw-runs/2026-12-30-composition-hw-e1.txt) also records a failure. The touchpad diagnostic console rejected `emit`. Its restricted evaluator could not inject an input event. A [later sample](https://github.com/wesen/2026-12-24--f12-os/blob/ef6b6c5/notes/hw-runs/2026-12-30-composition-hw-e3.txt) showed 2,259 visible replies, 586 paired submissions, five patches in the last packet and zero draw failures. Calling the lookup directly selected an older pose, 2281, and rejected label zero. The automated evidence covers the lookup and the separate GPU path. It leaves a physical press during motion to be checked independently.

For a review, start with `host/meshtest.mjs` for serial dependencies, `host/receivertest.mjs` for delayed input and `host/dialtest.cc` for slot reuse. Then follow `ImageStream::Frame` into `kernel/surface.c` and the input event in `kernel/message.c`. The next boundary to examine is the authority a native renderer needs to read another producer's picture.

## Investigation of flicker outside the drawing

The observer saw a whitish flicker surrounding the stable canvas. The symptom cleared after leaving GPU Room. Screenshots reconstructed from sources showed a stable mean blue channel of 223 outside the canvas on a four-pixel sample grid. A [separate comparison](https://github.com/wesen/2026-12-24--f12-os/blob/826ef10/notes/hw-runs/2026-12-30-composition-hw-e8.txt) checked the last panel buffer against the expected sources in bands of at most 64 rows. Over three passes, no band reported a difference. These comparisons cannot exclude a transient fault during physical scanout.

A separate source of avoidable work was visible in the browser paint records. The covered HTML buttons moved every time the program prepared a pose. The revised implementation keeps those anchors stationary. It adds the difference between the projected feet and the last installed position to the measured label coordinates. On input, it can still restore the actual hit rectangles. The [generation 12 run](https://github.com/wesen/2026-12-24--f12-os/blob/826ef10/notes/hw-runs/2026-12-30-composition-hw-e10.txt) recorded seven browser pictures in one second with both reported paint regions starting at x = 1112, beside the Room. It passed the subsequent tuner and environment switches. The change removes unnecessary updates. The cause of the reported flicker remains unresolved, and the panel still needs visual confirmation during active use.

## Reproduction and limits

The initial experiment and input code are in ef6b6c5. Revision 826ef10 adds the stationary anchors, the updated desktop test and the follow-up logs. From the repository root use the configured remote builder with Node and a C++20 compiler. It runs these commands in `book/kern/devloop`.

```sh
tools/far.sh run 'set -e; node host/meshtest.mjs; node host/receivertest.mjs; g++ -std=c++20 -Wall -o out/dialtest host/dialtest.cc; out/dialtest'
```

Expect successful checks of the missing base, skipped pose and labelled publication. On the Framework with matching kernel and local Browser, start in Classic and supply its reachable address as the first argument to each Python script. From the repository root run `15-edge.py` and then `08-desktops.py` in the ticket’s scripts directory. The second opens Paper, launches Noise and reads the reset-on-read browser counters over a one-second interval, then checks Tuner and returns to Classic. The corresponding text logs are under `notes/hw-runs/2026-12-30-composition-hw-e*.txt`. These checks cover one panel and a known patch. Neither physical input latency nor the absence of flicker follows from them.
