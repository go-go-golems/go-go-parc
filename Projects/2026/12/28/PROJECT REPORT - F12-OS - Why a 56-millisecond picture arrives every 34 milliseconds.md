---
title: "F12-OS - Why a 56-millisecond picture arrives every 34 milliseconds"
aliases: ["F12-ROOM-FRAME"]
tags: [project, graphics, glimmung, compiler]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why a 56-millisecond picture arrives every 34 milliseconds

Noise is a synthesizer running on the Framework Laptop 12 under Glimmung. In its Room view, three illustrated instruments move as notes play. During a performance of Sleep, the operating system acknowledged 176 visible pictures in 6.0272 seconds. A picture took 55.84 milliseconds on average from the beginning of geometry to the acknowledgement.

Dividing 1,000 by 55.84 predicts fewer than 18 pictures per second. The measured rate was 29.20. Both observations are consistent. To find where the application can gain time, we need to know which work on two consecutive pictures happens concurrently.

## What counts as a picture?

The browser gives the drawing service a surface, a rectangular area with two slots for pictures. The graphics engine can write one while the desktop displays the other. Once the drawing service finishes, the native browser asks the kernel to show the new slot. The answer identifies a slot safe to use again. A surface entirely covered by other windows can release a slot without contributing any visible pixels. A separate field called `seen` says whether the surface was visible.

Consider what happened when we opened a test window containing two prefilled pictures. Alternating them removed geometry, the drawing service and all per-frame graphics submissions. In six seconds the kernel answered 361 requests. Only 21 answers reported a visible picture. The arrangement of desktop windows could change while the test was running.

We repeated the test with an explicit placement before each request. All 360 answers then reported visibility in 6.001 seconds. That intervention also changed the desktop workload, which recorded 790 composition operations. The experiment demonstrates a route to 60 visible acknowledgements per second. Its composition cost cannot be transferred directly to Noise. Neither test measures light emitted by the panel.

For the live experiment we used the page's visible count. In the first sample it was 264. In the last it was 440. The timestamps came from the same browser clock.

```text
elapsed       15400.3 − 9373.1 = 6027.2 ms
visible       440 − 264        = 176 pictures
mean interval 6027.2 / 176     = 34.245 ms
rate          176 / 6.0272     = 29.20 FPS
```

## Follow two pictures through the receiver

A JavaScript program chooses the instrument parts, reads the sound state and places the shapes. Compiler Toolkit (CTK) compiles C routines into WebAssembly executed by the CPU. The routines convert curves and strokes into triangles, assemble a mesh and encode a message for the drawing service. The earlier [[PROJECT REPORT - F12-OS - Compiling the whole path with CTK C|geometry study]] explains the representation.

The receiver permits one outstanding request. Suppose A has been submitted. While the graphics engine works on A, the page can start building B. When B's final section is ready, the receiver can keep it until A is acknowledged. A further animation callback can update the rest of the interface while skipping a new mesh.

Why wait before packing B? The encoder may omit data that the service already holds. To reference A safely it must know that the service accepted A. The call to `accepted()` establishes the new reference. The receiver can then call `finish()` for B.

```text
time increases to the right

request A   submit ─── drawing ─── show ─── reply
build B             start ── last section ──┘
request B                                   pack → submit ─── …
```

The timing hooks kept separate records for the mesh being built and the one already submitted. The following means cover the 174 pictures whose entire recorded lifetime lay inside the sampling window. A picture can cross either boundary, which explains why the number of complete records differs from the visible count.

| Interval for one picture | Mean ms |
| --- | ---: |
| Begin mesh through final section | 5.448 |
| Final section through entry to packing | 16.245 |
| Pack the mesh | 0.109 |
| Prepare the request body and enter fetch | 0.277 |
| Enter fetch through acceptance | 33.761 |
| **Total latency** | **55.841** |

In 173 of those 174 records the previous request was still outstanding at the final section. The mean overlap between the ready interval and the preceding request was 16.189 ms. The remaining 0.056 ms is the mean time from the later of the final section and the prior acknowledgement to entry into packing. It includes dispatching the pending frame. A change that shortens geometry might simply increase this wait if the request path stays the same.

For throughput, start at A's acknowledgement. The page submitted B an average of 0.502 ms later. B's own request took 33.761 ms. Their sum, 34.263 ms, closely predicts the 34.245 ms obtained from the visible counter.

This is a change from the earlier [[PROJECT REPORT - F12-OS - Where the next Room frame waits|frame admission study]]. That study observed a substantial delay before the next drawing callback. Here the next mesh was usually ready by the time the previous reply arrived. The old diagnostic browser hooks were retired after generation 18. We cannot assign their historical measurements to generation 29.

## What happens during the 33.761 ms request?

The native browser first calls the drawing service, then asks the kernel to show the completed slot. We added totals to the existing status interfaces. Reading cumulative counters at the beginning and end avoids allocating a log record inside every service request. An average of rounded historical averages would lose precision.

### Drawing in a separate service

The local browser sends the surface identifier, slot and binary packet. The service checks the sender, validates the drawing grant and serializes requests to the engine. It reconstructs the packet against the acknowledged mesh and checks indices before issuing graphics work. The checks matter even when the CPU program generating geometry is trusted. A stale packet could otherwise refer to a different allocation.

| Drawing service stage | Mean ms |
| --- | ---: |
| Queue, activation and target preparation | 0.025 |
| Reconstruct and validate the mesh | 4.063 |
| Prepare the batch and write geometry | 0.278 |
| Submit the batch and await completion | 5.863 |
| **Total** | **10.229** |

The graphics engine accounted for 3.942 ms **inside** the 5.863 ms interval. Decoding and checking the packet took slightly longer than the engine itself. The average packet held 971,949 bytes. The service's upload counter advanced by about 971,870 bytes per completed batch. The packet includes headers that never reach graphics memory. Conversely, a retained vertex array can require a new write if its address changes. The upload counter advances before the batch finishes, so one boundary can also split a request. These counters cannot establish physical memory bandwidth.

### Selection and release in the kernel

A surface turn is a pending request to display a slot. On entry the kernel records `handed`. When the desktop selects that picture, the kernel records `taken`. The caller receives a reply once the turn completes. We accumulate both intervals using the same nanosecond clock.

```text
on collecting a completed turn with a display timestamp
    replies    += 1
    select_ns  += taken − handed
    release_ns += clock_at_reply − taken
```

A newer picture can supersede an older one before selection. The older turn has no display timestamp and contributes to neither interval. We checked this case with a deterministic clock in `host/surfacetest.c`. A hidden picture can still receive a display timestamp. Keep the separate visibility check.

On surface 514 the mean selection interval was 0.096 ms. The subsequent interval to slot release was 9.645 ms. That interval includes desktop composition, waiting for the display cycle and returning the result. The desktop separately reported 517 joins at 1.936 ms per join. A join combines visible surfaces into a screen picture. Other windows can trigger joins. Adding that average to the release time would count overlapping work again.

### The unresolved interval

The service and surface snapshots enclosed 178 batches and 178 replies. Their means can explain the scale of the browser interval. They do not provide an exact partition of each browser record.

```text
request mean                         33.761 ms
less drawing service                 10.229 ms
less selection and release            9.741 ms
remaining estimate                   13.791 ms
```

The analysis script gives 13.792 ms from unrounded counters. Browser transport, scheduling, native dispatch, result delivery and page work remain together. Nothing in this subtraction determines the cost of a particular memory copy.

The browser threads accounted for approximately 0.71 CPU cores and the drawing service for 0.14 during the interval. These are summed thread times divided by elapsed time. Threads that ended before the last snapshot may escape accounting. The render engine was active about 11.6% of elapsed time. The package averaged 16.06 W. Its energy divided by visible updates was about 554 mJ per picture, including unrelated activity. The audio stream advanced by 291,581 frames without an increase in the missed counter.

## What happened between the replies?

A completed drawing can wait for the browser to ask for presentation. To measure that wait, we need the time when the drawing service finished and the time when the browser handled its answer. The residual includes page work, message preparation, travel to the receivers and reply handling. The first study counted different populations of requests at each boundary. Its original 13.792 ms cannot be reconstructed request by request. We repeated the experiment with an identifier for each request.

The browser's native message handler, `Dial`, remembers a pending request by number. It sends two messages during one page request. We associated both numbers with the same page operation and recorded entry and exit at each receiver. Here is request 1124, in milliseconds. Each row begins where the previous one ends.

```text
Page starts POST → drawing service enters        2.889
Drawing service runs                            8.410
Service exits → browser handles reply            7.414
Browser starts presentation → kernel enters      0.676
Kernel selects picture and waits for release    11.470
Kernel returns → page accepts answer             0.240
                                               ------
                                               31.099
```

The page measured 31.100 ms. The difference comes from rounding. Subtract 8.410 and 11.470 from the page measurement and 11.220 ms remains. The first reply interval alone accounts for 7.414 ms. A timer around the call that sends the message would be misleading. The receiver can start while the sender is still inside that call.

The native browser and kernel use time since boot. The page uses its own origin. For an immediate answer, native entry must follow the page's start and native delivery must precede the page reading the body. Each observation therefore gives two bounds on the difference between the clocks. Intersecting those bounds, allowing for 0.1 ms page clock resolution, left a range 0.088 ms wide. Both ends of the long reply interval above use the same native clock.

We could match 171 of 187 observations across every boundary in the run labelled `phase`. The table gives means over those same 171 requests.

| Interval | ms |
|---|---:|
| Page edges including parsing and acceptance | 1.241 |
| Native setup and travel to drawing service | 1.320 |
| Drawing service | 10.525 |
| Service exit to browser handling its reply | 8.852 |
| Handoff to kernel presentation | 0.381 |
| Kernel selection and slot release | 9.845 |
| Kernel return to browser handling its reply | 2.062 |
| Native queue and event delivery | 0.069 |
| Total from unrounded times | 34.297 |

The residual was 13.926 ms. Other runs gave 5.553 to 11.235 ms. The diagnostic adds a header, copies a body before the timer starts and records timestamps. This run reached 28.48 frames per second. Treat its numbers as a description of a particular execution.

### Which work overlapped the wait?

We marked the start and end of each phase of the browser's main loop in `user/browser/main.cc`. For each reply we counted only time shared by the phase and the reply interval. The browser presents its own desktop through `win_show`. This operation is distinct from the kernel request that presents the Room surface.

| Browser activity | During draw reply | During Room presentation reply |
|---|---:|---:|
| Page animation and painting | 6.557 ms | 0.969 ms |
| Desktop submission | 1.871 ms | 0.764 ms |

Together these intervals cover 10.161 ms, about 73% of the residual. The scheduler recorded roughly 0.27 ms of runnable browser waiting across both reply intervals. Its millisecond reporting precision limits that estimate. A phase measures wall time and can include blocked time. Moving a phase could delay the next frame, so the overlap cannot predict a saving.

The name `blink_paint` hides an important detail. In `user/browser/blink/document.cc` the browser also advances page animations there. We timed the Noise callback separately in a second run, `calls`. Across 185 complete requests, the first reply interval averaged 7.144 ms. Within that interval, 5.188 ms overlapped painting, including 3.160 ms in the Noise callback and, within that callback, 2.685 ms generating geometry. Adding those three measurements would count the geometry three times.

### How expensive was moving the bytes?

We sent empty messages and messages carrying one mebibyte, reversing the order after 60 observations per variant. These are medians over 120 observations per variant in the phase run.

| Receiver | Empty | 1 MiB |
|---|---:|---:|
| Immediate browser answer | 0.10 ms | 1.00 ms |
| Drawing service echo | 0.20 ms | 2.30 ms |

The large echo's 95th percentile was 15.60 ms. In a separate run its median reached 13.40 ms. A large message can encounter the same scheduling delays as a real picture.

We also compared two ways of giving the kernel access to a 512 × 512 surface with four bytes per pixel. Sending a copy took 1.90 ms at the median. Sending a descriptor identifying an already populated surface took 0.15 ms. Populating it once cost 1.70 ms. The receiver sampled bytes to check the mapping. This tested one browser-to-kernel transfer. A live drawing service would still need permission to read the data and a rule for when the writer can reuse it.

## Changing the message while keeping the picture

A mesh section contains vertices and indices. A vertex holds two coordinates and a colour. An index identifies one vertex. A complete packet carries all this data. A retained packet says which data to reuse from the previous accepted picture.

The frame header names the background colour, number of sections, base serial and new serial. Each section header gives two counts and a reuse field. Its low bit retains the vertex array. The upper bits count matching initial words of indices. In one capture the mesh contained five sections. The frame header occupies four 32-bit words. Each section adds three header words. Retaining every vertex and index leaves 4 × (4 + 5 × 3) = 76 bytes. The service still draws the same triangles. We checked that the geometry upload counter stayed unchanged.

The first experiment paused the producer and replayed a 926,576-byte capture through the existing browser endpoint. We awaited each reply and kept the same visible surface. We reversed the order of the controls to check whether an apparent improvement depended on running second.

| Paused producer, generation 28 | First FPS | Reverse order FPS |
| --- | ---: | ---: |
| Send all geometry | 54.54 | 54.84 |
| Retain all geometry | 59.73 | 60.03 |
| Draw one triangle | 59.88 | 59.55 |

The full request averaged 14.52 and 14.14 W. The retained request averaged 9.86 and 9.85 W. These are package readings for fixed replay. Sound and changing shapes would alter both the work and its timing. With a scheduled animation callback the full replay gave 54.18 FPS. Adding desktop window notifications gave 55.01 FPS. Neither control reproduced the live slowdown.

### Keeping the producer active

Pausing the producer also removes the cost of evaluating instrument programs, updating the page and competing for CPU time. To keep that work, we let the normal frame callback construct a new mesh through packing, then substituted a fixed picture immediately before transmission. The screen remained visually frozen while the application computed new geometry. We tested full transmission, retention and full transmission again.

| Run | Full FPS | Retained FPS | Full FPS again |
| --- | ---: | ---: | ---: |
| Generation 28, 775,020-byte capture | 34.44 | 55.39 | 32.77 |
| Generation 29, 824,304-byte capture | 32.20 | 40.17 | 33.28 |

The direction repeated. The size of the benefit varied substantially. The captures and scene state differed between rows. A different captured mesh changes triangle count, packet size and the time at which work reaches the next display cycle. Compare modes within a row.

On generation 29, retaining the mesh cut average drawing service time from 9.13 and 8.99 ms to 5.25 ms. Engine time stayed near 3.77 ms. Package energy per visible update fell from 468 and 483 mJ to 344 mJ. The first full interval took 31.06 ms per update. The retained interval took 24.90 ms. The service saving explains part of the difference. The measured average kernel show interval also changed from 14.10 to 10.95 ms. A request that finishes earlier can reach a different part of the display cycle.

## Can real geometry move while staying resident?

A rigid part preserves the relative positions of its vertices. A translation can therefore be represented by a small set of numbers. The existing graphics API accepts an affine transform in eight floating-point slots. We compared a precomputed vertex array at each of two positions against the same local vertices plus a new transform. Both cases reused their indices.

The Clunk head had 1,307 vertices. The ordinary draw uploaded 1,307 × 12 = 15,684 vertex bytes. The instanced draw updated 32 bytes. Moving the head by one pixel changed 2,685 output pixels. Comparing the two methods at each position found zero mismatches. The changed pixels guard against a test that accidentally displays the same pose twice.

The smaller upload produced no meaningful speedup in isolation. Ordinary draws averaged 1.22–1.23 ms and instanced draws 1.26 ms. Both used about 307 microseconds of engine time. The experiment ran off screen with precomputed inputs. It deliberately excludes the large browser message and service reconstruction that made retention useful in the full application.

## Which change should come next?

The fixed compiler comparison also changed our assessment. Over 135 poses, CTK took a median 30.55 ms, Clang 30.45 ms and JavaScript 110.50 ms. All 8,400,436 output bytes matched. The earlier 13% Clang advantage did not reproduce. A compiler switch has little evidence behind it for this workload.

The next implementation should keep stable sections in graphics memory and send a placement update for a rigid part. Rebuild a section when its internal geometry or paint changes. Start with the existing acknowledged serial, surface ownership rules and index checks. A new surface or expired allocation needs a full definition. A changing silhouette is the decisive test because it may invalidate enough geometry to remove the benefit.

### What could the compiler schedule?

The following scheduling proposals are untested. Start with a smaller runtime experiment. When the drawing reply for A is ready, handle it and request presentation before starting another expensive page paint. Keep the kernel's slot release condition unchanged. This directly tests the longest observed reply interval.

For Room geometry computed entirely from an immutable snapshot of pose, time and voice state, CTK could also identify work that can run ahead. The boundary is visible in `host/noise/mesh.mjs` and the mesh producer's `finish` and `accepted` operations. A section can be computed independently if its inputs are known. Choosing which changed bytes to send depends on which previous picture the receiver actually accepted.

```text
snapshot B → compute local sections B ──────────┐
                                              ↓
present A → acknowledge serial and free slot → pack B → submit B
```

The compiler could record which inputs each section reads and which buffers it writes, then generate a worker function for independent sections. A hand-written worker for one section would first establish whether the transfer and scheduling cost is worthwhile. The runtime owns the worker, the service messages and the free slot. If A has yet to return, B needs separate scratch storage. Writing directly into a slot still on display can corrupt the picture.

Compare identical animated poses and voice schedules. Check pixels, visible acknowledgements, input latency, audio misses and package energy. Shortening one reply while postponing the next picture would fail the throughput test.

## Current status and reproduction

After the diagnostic run we restored the generation 29 production code (CRC `92570d56`). Playback reached 31.09 FPS with zero audio misses. Commit `10495df` contains the diagnostic hooks and `b5f9ce0` removes them. Paper → Noise → Room → GPU test → Sleep runs the live path. Fluid remains selected for ordinary listening. The new production capability is timing through `services.draw.status().roomCost` and the per-surface fields in `windows.list()`.

In F12-OS, commits `309bd4a` and `a457a97` contain the service counters, control scripts, kernel measurements and host tests. Start with `book/kern/devloop/js/services/desk/ui/tuner.js`, `user/browser/dial.h`, `js/services/draw/service.js` and `kernel/surface.c` under the same devloop directory. The intern guide, diary and analysis are in F12-ROOM-FRAME.

Try the following from the repository root without connecting to the laptop.

```sh
ticket=$(echo ttmp/2026/12/28/F12-ROOM-FRAME--*)
log=notes/hw-runs/2026-12-28-room-frame
python3 "$ticket/scripts/04-summary.py" "$log-timing.txt"
python3 "$ticket/scripts/04-summary.py" "$log-transfer.txt"
python3 "$ticket/scripts/11-transit.py" "$log-phase.txt"
python3 "$ticket/scripts/11-transit.py" "$log-calls.txt"
```

Look for 176 visible updates in Sleep. Then compare the upload field for the three transfer windows. The middle one should read zero while engine time remains near 3.77 ms. That combination shows that the GPU rendered reused geometry. It leaves open how often a real performance can reuse it.
