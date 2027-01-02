---
title: Draw jobs and fullscreen presentation in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f
ticket: F12-COMPOSITOR-FINAL
---

# Draw jobs and fullscreen presentation in Glimmung

## System overview

A drawing operation takes input images and parameters and writes a picture into a particular allocation. An allocation is kernel-tracked storage with an owner and a generation number. Lending gives a named service access to that storage while the owner retains ownership. A slot is space for one image within that allocation. Presentation decides when that picture becomes visible. Glimmung separates these tasks because an application can have a completed picture while an earlier picture is still being read by the display. A third participant, the allocator, must keep the storage valid until both activities finish.

This part of F12-COMPOSITOR-FINAL changes the submission contract on the Framework Laptop 12. It also changes how the desktop embeds a small animated instrument and how temporary fullscreen output is authorized. Three examples exercise different lifetimes.

| Producer | Work that can be retained | Work that changes |
|---|---|---|
| A mesh with a fragment filter | Compiled shader, intermediate allocation and sampler bindings | Geometry, parameters and destination slot |
| The Noise tuner with its optional Viz effect | Two raw image slots and a separate presentation allocation | Needle position, preceding image and free output slot |
| Weather | A GPU command list and source textures | Elapsed time and presentation deadline |

The [Draw implementation](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/js/services/draw/service.js) runs inside a service with a JavaScript runtime. Its native extensions submit Intel command lists and perform timed replay. The [native compositor](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/compositor/main.c) owns stream timing and authorizes temporary scenes. The kernel enforces the identity and lifetime of each writable destination.

## Submission contract

The old API exposed individual execution methods for converting film, submitting shapes, painting GLSL, running compiled programs, executing prepared graphs, starting a transition and computing a preview. Each variation required its own client decoding and capability entry. A separate mesh call carried five positional arguments. The replacement uses a single execution call. A job is either a retained key from prepare or a description of one operation to bind immediately.

```js
const key = await services.draw.prepare(graph, programs, output.surface)
try {
  await services.draw.submit(key, {
    picture: 1, values: { tone: 0.4 }, images: { paper }
  }, sections)
} finally {
  await services.draw.release(key)
}
```

Here `sections` is a byte array. The [RPC transport](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/js/bench.js) separates the last binary argument from the JSON arguments. The client can describe a large mesh without formatting its indices as decimal numbers. The destination was lent to Draw before preparation. The key refers to a particular allocation and service owner. A resized surface may keep its number while replacing the memory beneath it. Draw checks that allocation identity at binding and checks the mapping again during execution.

An inline job avoids a second round trip for an operation with no reusable graph state. For example, `submit({op:"preview",name:"letters",t:0.5,way:1})` produces a small image with a binary pixel payload. Inside Draw, operation-specific binders still exist. A film has matrix and range parameters. A mesh has index and transform constraints. An EU program requires instruction validation. Combining calls requires preserving each of those checks.

The most important permission change concerns Page, the restricted program rendering remote web content. Its old method grant covered film conversion. Giving it an unrestricted generic submission method would also grant shader execution. The [Page manifest](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/browser/page.line) and the receiver now work together. Draw checks the authenticated sender and restricts Page submissions to the film operation. The [handler fixture](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/host/drawjobtest.mjs) checks the color conversion arguments and exercises refusals for five other operations. That unit test substitutes the renderer. A separate [hardware run](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/notes/hw-runs/2027-01-01-cycle56-fd-page.txt) exercised managed Page publication.

## Mesh updates and retained commands

For a three-pass image, the first pass draws an indexed mesh. The second builds a mask. The third reads both previous results and an imported image. Preparation creates two single-slot intermediates owned by Draw. The [mixed graph fixture](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/host/mixedtest.mjs) exercises a mask eight pixels wide with two four-row layers and verifies that intermediates are never lent to another service. Each frame crosses the service boundary once. It still requires multiple GPU operations.

A geometry delta also depends on earlier updates. The [Noise package](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/js/www/apps/noise/graphics.js) checks the base serial (the required previous version), section counts (groups of indexed geometry), byte ranges, retained index prefixes and foreground rectangles. It records pending writes as it decodes. Draw applies them after validation. Invalidating the previous serial before mutating a reused buffer prevents a failed submission from leaving modified data accessible under an old version. [The mesh fixture](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/host/meshtest.mjs) switches between two streams and includes a failed submission.

The native [Intel list writer](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/graphics/intel.h) checks the command and table boundaries. The [runtime binding](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/js/main.c) places those bytes in the current engine allocation. This is a partial implementation of the longer-term native executor design. Graph binding, allocation bookkeeping and some command construction still run in JavaScript. A uniform submission API alone does not establish a reduction in CPU cycles.

## Retaining a previous image for Viz

Let A and B be opaque tuner images. The displayed image for B contains 75 percent B and 25 percent A. On the following frame, if the input remains B, the result should be B. Reusing the last displayed image as the history would leave 6.25 percent A in that third frame.

The previous implementation allocated a packed vector for every result, copied each row and saved the vector. The new [image stream](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/browser/image_stream.h) alternates two original images and publishes into separate output storage. Chromium Viz reads the current and previous originals synchronously. Only after aggregation returns can the older input be reused. The list of slots returned as free after presentation determines which output slot can be written, independently of the input index.

```text
frame    input slot    previous slot    displayed result
1        0 = A         absent           A
2        1 = B         0 = A            0.75 B + 0.25 A
3        0 = B         1 = B            B
```

The row stride is the byte distance between two row starts. The [Viz binding](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/browser/echo.cc) declares a software resource whose storage width is stride divided by four. A tile references just the logical rectangle. This represents row padding without passing it through a packing loop. The shader emits opaque pixels. Other formats would need their own format and alpha analysis.

The [hardware fixture](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/22-echo.py) deliberately used a width of 73 pixels. It recorded the three output images using the window capture interface. Of 2,336 pixels, 276 differed between the two endpoints. The [largest channel discrepancy](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/notes/hw-runs/2027-01-01-cycle56-fd-echo.txt) against the weighted sum was 0.75 on a scale from 0 to 255. The output was offscreen. This tests the blend and resource layout, including padding, without making a claim about the physical scanout time. Viz remains a software renderer here. The two calls to open in the stream implementation establish the extra allocation. I did not measure its effect on peak memory.

## Fullscreen ownership and timing

A temporary fullscreen scene has an owner and a writer. Saver requests a lease through Compositor. For Poster the owner paints on its CPU mapping and publishes the marked regions. For Weather, Draw receives the lease number, dimensions, score and cadence. The kernel checks the writer and active lease before accepting the GPU image. It also validates the GPU allocation against the writer. A lease is a generation identifier. Knowing its numeric value alone does not authorize another service to display pixels.

```mermaid
sequenceDiagram
    participant S as Saver
    participant C as Compositor
    participant K as Screen
    participant D as Draw
    S->>C: fullscreen(gpu)
    C->>K: fullscreen(owner, writer)
    K-->>S: Lease and dimensions via Compositor
    S->>D: submit replay job
    loop Active lease
        D->>K: publish(lease, offset, pitch, wait)
        K-->>D: Frame or revoked
    end
    D-->>S: Completed picture count
```

[Native replay](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/book/kern/devloop/user/js/replay.h) updates the elapsed-time attribute in the rectangle vertices. The initial submission already produced the first picture. On subsequent deadlines the routine resubmits the list and waits for completion. It advances the deadline past missed periods. Battery changes and display events reach a separate control method that can adjust the cadence or stop replay while the execution request is outstanding.

The design reserves Draw's render queue for the duration of replay. Another queued image can wait behind it. This is a significant limit for independent work on a second output. The external monitor retains its existing CPU canvas. Neither this experiment nor the interface change proves concurrent background rendering during Weather.

## Results and interpretation

The [hardware comparison](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/notes/hw-runs/2027-01-01-cycle56-fd-playback.txt) sampled energy counters at the start and end of each interval. The package values include the CPU and GPU domains. Their individual readings must not be added to the package value.

| Panel scene | Seconds | New pictures | JS paint iterations | Package W | CPU W | GPU W |
|---|---:|---:|---:|---:|---:|---:|
| Weather | 10.023 | 200 | 0 | 3.31 | 0.76 | 0.11 |
| Poster | 10.015 | 200 | 200 | 3.07 | 0.75 | 0.00 |

These are single-interval energy differences divided by elapsed time, with no estimate of run-to-run variance. Poster's 200 iterations provide a positive control for the JavaScript counter. A zero count for JavaScript paint iterations is consistent with native replay. The CPU still prepares and submits work and handles completion. Poster updates changed regions and preserves the original runner. These are different pictures. The difference of 0.24 W does not measure the cost of choosing one renderer for identical content. Keeping the existing Poster rasterizer avoids a visual rewrite without evidence of a benefit.

The [guest scene run](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/d-guest.txt) passed 28 checks. The [combined guest run](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/d-output.txt) passed 90, covering desktop scenes, Page painting, rendering, saver interruption and engine release after Weather. It does not inject a delayed publish with a revoked token. The [Room sample](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/notes/hw-runs/2027-01-01-cycle56-fd-room.txt) reached 507 submitted frames with zero reported failures. Reproduction starts with [the host suite](https://github.com/wesen/2026-12-24--f12-os/blob/63db9b2bd4fbe461c52eadd6b041bddf2ad0f39f/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/20-jobs.sh), then the guest, followed by the two hardware scripts for replay and Viz. The guest uses simulated graphics and cannot establish physical power consumption.

The remaining output question is which work must be privileged. A panel read grant and the selected visible region have different purposes. The next step is to let Presenter compute the visible region used for ordinary repair while retaining bounds checks on each protected read.
