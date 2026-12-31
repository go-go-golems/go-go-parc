---
title: Rendering desktop images and presenting them on the panel
tags: [project, f12-os, compositor, graphics, scheduling]
status: active
type: project
created: 2026-12-31
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 19bdcf7f4cddfab95e141f76193dcdef4ac63ccf
ticket: F12-COMPOSITOR-CORE
---

# Rendering desktop images and presenting them on the panel

Glimmung's desktop has three distinct operations. A renderer computes an image. A presenter chooses published images and assembles a desktop. A display controller reads the selected output from memory to refresh the panel. A successful return from the first operation says little about when the last one will occur.

This report covers phases E and F of F12-COMPOSITOR-CORE on the Framework Laptop 12. Phase E consolidated desktop rendering and Intel command submission. Phase F gave a native user process responsibility for picture selection and the ordinary desktop pixel walk. The kernel still enforces access, operates the display and runs the accelerated patch path. Generation 29 is on the laptop's boot card.

The preceding report [[PROJECT REPORT - F12-OS - Scheduling live images and retiring GPU reads]] explains how a reader keeps a source revision alive. Here we follow that revision through the last two stages and examine what an observer can infer from a submission.

## System overview

Classic and Paper are desktops in the local browser. They supply geometry and application policy. Both use the panel path described below. The live overview and the timing trials are specific to Classic. A **surface** is an allocation with one or more storage slots. A **revision** identifies published content in one slot. A **grant** authorizes use of particular content. Reusing the same slot for a later revision changes the image that a reader would obtain.

There are two separate composition problems. Classic can combine two live application images in one overview. That overview is itself a surface that needs to appear with the desktop background, other windows and the pointer. The first operation produces a new source. The second produces the image the display can read.

```mermaid
flowchart TD
    C[Classic placements] --> B{Eligible opaque batch?}
    B -->|Yes| D[Draw and Intel submission]
    B -->|No| A[Linked Viz or scalar renderer]
    D --> R[Published surface revisions]
    A --> R
    R --> S[Surface eligibility and storage]
    S -->|Token and eligible orders| P[Native Presenter]
    P -->|Chosen order| S
    S -->|Pinned inputs and hidden output| P
    P -->|Completed ticket| K[Screen and display driver]
    K --> L[Internal panel]
    K -->|Live plane label| I[Input dispatch]
```

The [browser executor](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/browser/scene_executor.h) still interprets Classic requests. [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/js/services/draw/service.js) remains a JavaScript service with native device operations. [Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/presenter/main.c) is a separate built-in C service using the same [freestanding selection core](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/graphics/scene.c) as host replay. The service called Compositor continues to manage the higher-level graphics operations. Presenter has the narrower authority to select and return panel work.

## Rendering a group correctly

The desktop backend interface is specified in [raster.h](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/graphics/raster.h). An ImageView has a local pixel address, byte stride, width and height. Pixels are XRGB8888, written here as 0xXXRRGGBB. The high byte is ignored, so FF0000FF is blue. A placement gives the input index, destination rectangle, opacity and effect. The addresses are meaningful inside the process that resolved the images. They never become cross-process resource identifiers.

When the request enables Draw, the textures fit, every placement is opaque and no placement needs an effect, the executor can send an ordered batch directly. The old path asked Viz to aggregate the scene before reconstructing the batch. Removing that round trip also removes a second interpretation of eligibility. An incompatible direct import must be retried with accessible image views before software rendering.

The structural backend is selected at link time. [echo.cc](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/browser/echo.cc) keeps the Chromium types private. [plain.cc](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/browser/plain.cc) supplies the scalar implementation. Omitting desktop Viz aggregation still leaves Blink's own document rendering in the browser.

### A distinguishing pixel

The [backend test](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/host/aggregate.cc) supplies two images, each two pixels wide with 12 bytes per row. The extra word tests padding. The output has columns 0, 1 and 2. Place two red pixels starting at 0. Place blue and green starting at 1. Repeat blue and green starting at −1, which clips the blue pixel and leaves green at 0. The visible row must now be green, blue, green. Then draw this intermediate onto a background of `#212622` with opacity one half.

At the middle pixel the intermediate is blue. The red below it contributes nothing after the opaque child pass. Applying opacity separately to both children would leave a red contribution of one quarter. That error is much larger than the rounding difference between the implementations.

| Result | Scalar | Chromium Viz |
|---|---:|---:|
| Opaque middle pixel | FF0000FF | FF0000FF |
| Grouped middle pixel | FF111391 | FF101390 |
| Reported staging in this fixture | 0 bytes | 28 bytes |

The exact midpoint of (33, 38, 34) and (0, 0, 255) is (16.5, 19, 144.5). The test accepts the floor or ceiling of each exact channel. Both backends pass. This [small comparison](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/ef-backends.txt) checks a specific operation with identical inputs. It cannot establish equivalence for all effects.

## Native submission and publication

A Render or Copy engine executes a list of commands. Some commands reference state held in tables elsewhere in the same allocation. A table must stay outside the command prefix. [intel.h](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/graphics/intel.h) checks capacity, command limit, offset and remaining bytes before copying. Comparing the byte count with the remaining capacity avoids wrapping an addition.

The [graphics driver](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/js/drivers/graphics.js) reserves the list and dispatches through its engine's submit method. [The native binding](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/js/main.c) writes commands and tables, flushes the modified table cache lines and submits the list to the existing engine interface. The kernel checks the actual engine request. JavaScript can await completion while the service handles other messages. [The primitive encoder test](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/host/intel.c) checks the seven command words, an exact fit and out-of-range offsets.

This is a shared native submission path. The JavaScript drivers still build most state descriptions and handle asynchronous completion. Video matrix and range parameters, mesh preparation, shader compilation requests and transition policy remain above the submission primitive. The change does not establish a completely JavaScript-free rendering loop.

### Completion must identify the write

A question is a request with an identifier Q that survives until its reply or cancellation. The deleted publication code recognized a particular application request. A generic mechanism needs stronger evidence than the method name or a successful RPC reply. The question now specifies the target surface and slot. The service propagates the request identity to the writer reservation. [Message handling](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/message.c) binds it to the writer job. [Surface completion](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/names.c) releases publication only on successful completion of the matching write.

```text
request publication of surface S, slot N with question Q
reserve the authorized writer for S and N
bind Q to writer job J
execute the list and receive its completion
finish J
if the matching write succeeded, continue publication for Q
```

This path avoids waking the browser just to send a second request. A completed write can still wait for selection. Its producer must continue respecting the lifetime of any display or GPU reader.

In the [generation 29 restart test](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/notes/hw-runs/2026-12-31-ef-draw29.txt), Draw's start count rose from one to two. The offscreen source was surface 2818, revision 333, slot 0. A copy to surface 3075 matched all 6,400 pixels. A deliberately changed input failed with `scene source changed`. After idle the service reported two requests, one failed, zero open surfaces and a zero pool. The rejected input accounts for the failure.

## Selection and panel ownership

Screen restricts the desktop select and present calls to the current Presenter service. The independent Text path belongs to the kernel console. If Presenter disappears, the existing display can keep reading its last image and the console can still take over.

One Presenter keeps at most one acquire request outstanding. It waits for a response without periodic polling, handles the returned work, then requests more. The internal panel has one global output loan at a time. A reply is one of two forms.

| Screen reply | Meaning | Presenter operation |
|---|---|---|
| `[surface, token, ...orders]` | Eligible revisions from Surface | Choose an order and return `screen.select` |
| `[0, ticket, address]` | A bounded loan for a panel image | Gather the image and return `screen.present` |

A grant authorizes a rendering client to read a source. A selection token constrains which offered revisions can win. A panel ticket identifies one temporary output mapping. They have different lifetimes. A candidate reply cannot authorize an output write. A completed output does not authorize a new selection. The kernel invalidates stale candidates and checks the submitting process. The removed expiry policy no longer chooses an application revision when Presenter is missing.

### Per-output damage

The panel can be reading one image while another awaits a flip. A third can be available for writing. The [display driver](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/display.c) excludes the last output requested for display, any buffer still read by a pipe, reserved images and the outstanding loan. It never lends the firmware image.

Each destination has its own set of missing pixels. In [marks.c](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/marks.c) one bit covers 16 adjacent 32-bit pixels in one row. Consider two outputs A and B. The clock changes, so both need a repair. Presenter repairs A. A pointer then moves before B is used. Repairing only the pointer on B would restore the older clock. B still owes both updates.

[scan_acquire](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/scanout.c) in the kernel snapshots that destination's repair bits into a read-only job. It lends the base and current surface fronts read-only, pins their lifetimes, and lends the selected output writable. Subsequent changes accumulate separately. The service cannot submit an arbitrary framebuffer address.

The kernel Surface function `surface_bring` still computes and executes eligible GPU patches. [panel_paint](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/user/graphics/panel.c) gathers remaining spans in user space. It skips aligned regions already handled by the engine and composites the software pointer last. A store fence orders writes to the write-combining mapping before the reply. Rotation and a firmware target require a separate staged copy. The receipt counts these full-frame copies and their time. Zero means there was no full-frame staging copy. Both GPU patches and CPU span copies may still have occurred.

### Return, observation and failure

On return, Screen checks the owner, ticket, desktop state and display generation. All source pixels needed for this submission are now in the output. Screen withdraws mappings and unpins sources. During that same serialized kernel operation, the console draws the trusted recording indicator and asks the display driver to flip. No other acquire can intervene. During an animated transition Presenter also assembles the destination snapshot this way, returning it for use by the effect without displaying it first. For recording, the previous background under the indicator and software pointer remains available so each watch can apply its own pointer preference. [Watch](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/watch.c) masks private regions in the observer’s copy. This mask is separate from the indicator drawn on the physical display.

The [late-return test](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/host/scanouttest.c) models a display and two processes. A change of mode invalidates the outstanding loan. An old ticket returned after a restart cannot consume the new loan. A second reply for an accepted ticket cannot cause another flip. The test also delays collection of frame one until after frame two has been submitted. The caller still receives frame one.

On the F12, [stopping Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/notes/hw-runs/2026-12-31-ef-disconnect29.txt) left 715 submissions. Switching to Text advanced console drawing while the desktop count remained fixed. Restarting Presenter allowed the desktop to reach 716. Text was selected through the browser service. This tests the independent console path and leaves the physical emergency key untested.

## Interpreting the measurements

The [generation 29 desktop test](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/notes/hw-runs/2026-12-31-ef-check29.txt) returned this observation through screen.receipt(). This diagnostic combines the last accepted ticket, target frame, output slot and scene label with a sample of the live plane. It also reports the ownership generation, submission count, staged copy count and copy duration.

```text
ticket 670    requested frame 5521605    submitted slot 1
active slot 3    submitted label 0    active label 0
```

Both labels are zero. The physical slot still distinguishes the images. With labelled content, [an earlier live pair](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/notes/hw-runs/2026-12-31-ef-strip28b.txt) returned label 934 for frame 5485519 while the plane reported 933. A separate clock query read frame 5485518. These are consecutive calls. They cannot measure the instant light left the panel. Input dispatch uses the label associated with the live plane because the pending image can have different hit targets.

### Frame work and waits

The comparison used three short Pattern and Shaders traces per implementation. These are independent executions of the same workload. C+D c0, c1 and c2 were the immediate controls in generation 24, interleaved with two delay trials. E+F 28b, 28c and 28d ran consecutively on generation 28 after the generation 27 selection change. The builds were measured at different times without controlling temperature or cache state. [The replay](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/07-panel.py) calls [displaysync.py](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/host/displaysync.py). It joins matching output identities, serials, questions and target frames. One truncated record in each trace was excluded. Work combines elapsed durations for one output, expressed in milliseconds. The browser reads win_now before layout validation or reuse and again on entering Present after rendering. A retry starts its duration again. The browser then issues Surface.show. From that publication the trace measures consecutive intervals on the same CPU using kernel timestamps.

| Interval | Start | End |
|---|---|---|
| Selection | Labelled show | Front chosen |
| Preparation | Front chosen | Patch begins |
| Patch | Patch begins | Patch ends |
| Flip | Patch ends | Display request |

The browser interval precedes these four intervals. The sum omits the gap before show and the refresh wait after submission. It is neither CPU utilization nor total input latency. A publication receipt is the reply to Surface.show. Receipt wait measures from the first targeted receive for that question to collection, or zero for delivery without such a wait. It can overlap the intervals above, so the table keeps it separate from work.

| Build and trace | Matched | Median work, ms | p95 work, ms | Median wait, ms |
|---|---:|---:|---:|---:|
| C+D c0 | 32 | 9.08 | 11.02 | 8.18 |
| C+D c1 | 33 | 9.01 | 11.36 | 8.58 |
| C+D c2 | 32 | 8.72 | 11.33 | 8.65 |
| E+F 28b | 34 | 9.74 | 13.93 | 6.90 |
| E+F 28c | 32 | 9.51 | 11.61 | 8.35 |
| E+F 28d | 32 | 9.63 | 11.23 | 7.97 |

The median of the three work medians rose by about 0.62 ms. All three new medians were higher. The difference falls below the project's 1 ms intervention threshold. At these sample sizes the nearest-rank p95 is the second-largest observation in each run. The first new p95 was higher and the two repeats were closer to baseline. [The replay output](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/ef-timing.txt) shows no skipped target intervals in either group. The observed benefit is clearer ownership. This experiment gives no evidence of a speedup. Timing covers generation 28. Generation 29 added receipt and observer fixes and was verified functionally.

## Validation limits and reproduction

The host console ran 24,017 checks. Passage replay passed 83 checks for each of one and two simulated screens. On the laptop Classic, Paper, Clock visibility, Noise, local film, Text and three transition pairs passed. The [card record](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/notes/hw-runs/2026-12-31-ef-keep.txt) gives CRC 95a382ee.

The full graphics simulator reported **18 failures in 549 checks**. Its [3D model](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/book/kern/devloop/kernel/gfxfake3d.c) requires the vertex program stage to be off and accepts only one instance in the primitive test. The instance fixture enables the stage. The resulting engine fault persists. A fresh process ran only the later video, packet, work, clock, empty and move tests. That subset produced two clock failures in 235 checks. Treat it as a separate experiment because one clock assertion changed between runs. [A matched control](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/09-graphics-control.sh) used identical mock bindings with both the earlier and current drivers. Both failed the same two of 19 clock checks. Both measured a 211 µs fill at 800 MHz and requested 1,250 MHz for the 60 ms case. The [failure excerpts](https://github.com/wesen/2026-12-24--f12-os/blob/19bdcf7f4cddfab95e141f76193dcdef4ac63ccf/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/ef-host.txt) are retained. The control establishes the earlier clock discrepancy. The full simulation remains unresolved, including instancing. No failure has been suppressed in the suite.

Run these commands from the project root. The far wrapper changes to book/kern/devloop on the build host. The backend comparison requires the existing Chromium link workspace on the build host.

```sh
tools/far.sh run 'sh host/scenecheck.sh'
ticket=ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung
tools/careful.sh python3 "$ticket/scripts/07-panel.py"
bash "$ticket/scripts/08-backends.sh"
```

## Later

- Phase G will exercise failures under sustained load and across multiple clients.
- Phase H will test an independent GPU saver without a browser or per-frame JavaScript.
- Phase I will audit remaining paths and measure the final system. Direct application scanout and general plane assignment remain unproven.
