---
title: "F12-OS - How Glimmung runs two browsers"
aliases: [F12 browser infrastructure report, How Glimmung runs two browsers]
tags: [project, browser, chromium, graphics, scheduling, web-audio]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How Glimmung runs two browsers

On the Framework Laptop 12, both of these expressions succeed in the same document.

```js
document.createElement("canvas").getContext("webgpu").constructor.name
// "GPUCanvasContext"

typeof navigator.gpu
// "undefined"
```

The first expression creates an object that can represent a canvas destination. To use that destination, a program needs a device. An ordinary WebGPU program starts by asking `navigator.gpu` for an adapter, the object representing a choice of graphics hardware and driver. The second expression tells us exactly where this program stops. We have learned something about Blink's bindings and nothing about the speed of the graphics processor.

A similar question arises when an animation consumes most of one processor while a second processor appears idle. Which part of the browser can use that second processor? To answer, we will follow a sound and a picture through Glimmung. We will also follow a picture that failed to appear in time during a desktop switch.

This report describes the Chromium 122.0.6261.171 port in the F12 tree at `030c1c7` and observations from the laptop on 27 December 2026. Source paths below begin in `book/kern/devloop` unless they begin with `notes` or `ttmp`. A feature check describes the two running documents. A successful application run provides stronger evidence. Proposed designs appear in the last sections.

## 1. What runs when we open Paper?

Glimmung calls a program that answers named requests a *service*. A service can have a user interface. Its JavaScript and styles can be served to a browser even if the service itself runs in a separate address space. The program that displays the interface then owns its document, event callbacks and pixels.

```text
                                 desk service
                                  ↑ requests
local browser program  ── Blink document with Classic and Paper
                                  └─ Noise frame
                                      ├─ main JavaScript and Canvas 2D
                                      ├─ engine.js worker
                                      └─ Web Audio graph → sound service

external page program  ── Blink document for a web origin
                                  ├─ browser interfaces implemented locally
                                  └─ Chromium networking → dns and net services
```

Classic and Paper belong to **one document in the local browser**. Switching between them can keep a frame alive. Opening Noise puts the studio in a frame owned by that browser. Glimmung's second browser is called `page`. It loads external documents. A change to the external browser's compositor therefore has no automatic effect on Noise.

Read `user/browser/link.sh` to see how the programs differ. Both use `main.cc` for the outer loop and `glimmung.cc` for communication with the operating system. The local link includes `libdocument.a`. The external build selects `OUTSIDE`, links `page.a` and includes extra fonts. Both use the system call implementations in `user/linux`. The shared source contains conditional compilation. A function with a working implementation in one executable may have an empty body in the other.

### Who answers a request from Blink?

Blink implements the document model, style, layout and much of the web platform. V8 executes JavaScript and WebAssembly. A number of Blink operations expect another component of Chromium to answer a message. Mojo supplies typed message channels. The *interface broker* is the object from which a client requests a channel for a particular interface.

Start with `FrameClient::GetBrowserInterfaceBroker` in `user/browser/blink/frames.cc`. The external program supplies local receivers for selected interfaces normally answered elsewhere in a browser. The local program uses an empty broker here and has specialized paths for its own needs. In the same file, `DispatchDidClearWindowObjectInMainWorld` controls which names survive when a new JavaScript global object is installed. The navigator allowlist omits `gpu`. Removing that restriction would still leave device creation, scheduling and presentation to implement.

Consider a script fetching its own source files. The local path in `blink/door.cc` issues requests to the `web` service and obtains the response through operations including `request`, `more` and `close`. The external path in `blink/network.cc` contains Chromium HTTP, TLS, cookie and cache handling. It delegates name resolution and network transport to Glimmung. These choices also determine which requests a worker can make.

An *origin* identifies a web security principal by scheme, host and port. An external document can contain a frame from another origin. Storage and messaging must use the correct identity even when the same executable runs both frames. The existence of the executable supplies no such separation by itself.

| Operation | Implementation and lifetime |
| --- | --- |
| Synchronous web storage | `blink/storage.cc` has a thread that can answer while the caller waits. The desktop keeps local values in memory. External persistent values use the cookies service. Session values remain in memory. |
| IndexedDB | `blink/databases.cc` provides the external implementation. Transactions work on records in memory with a separate persistence path. |
| Cache Storage | `blink/caches.cc` holds responses by origin in memory. This store is distinct from the HTTP cache. |
| BroadcastChannel | `blink/channels.cc` routes messages using the channel's identifying key. |

There is a useful difference between reloading a frame and restarting a program. When the desktop service was replaced during the canvas test, the visible view returned to Classic. Reopening Paper and Noise recovered `localStorage.exquisite3`. The browser was still alive. The result establishes continuity for that operation. A stronger test for the external database appears in `notes/hw-runs/2026-12-26-cycle50-gen152-page-workers.txt`. It includes a 1,000-record workload of about 0.9 MB, a 74 ms observation, a read after restart and a separate cross-site frame worker test. The restart and isolation checks each answer a question the timing cannot answer.

### What did the running programs expose?

I passed `F12-CANVAS/scripts/08-browser.js` to `services.browser.run` and `services.page.run`. Each context request used a new canvas. Once a canvas has acquired one kind of context, requesting a different kind on that same canvas can itself produce null.

| Probe | Local desktop | External page |
| --- | --- | --- |
| Secure context / cross-origin isolated | yes / no | yes / no |
| Worker, AudioContext, AudioWorkletNode | functions | functions |
| WebAssembly and indexedDB | objects | objects |
| OffscreenCanvas with a 2D context | succeeded | succeeded |
| Allocate a four-byte SharedArrayBuffer | succeeded | succeeded |
| WebGL and WebGL2 on separate canvases | both null | both null |
| WebGPU canvas / navigator.gpu | context / absent | context / absent |
| WebSocket, BroadcastChannel, navigator.locks | absent | present |
| SharedWorker, navigator.serviceWorker, RTCPeerConnection | absent | absent |

Both WebGL constructor names existed. The failed context requests explain why checking a global name alone can give the wrong answer. Similarly, the four-byte allocation leaves worker transfer and synchronization untested. The isolation result deserves particular care when reasoning about shared memory. These are observations of this port, not a security certification. The older port and its custom origin handling should be treated as experimental.

## 2. From a JavaScript job to a processor

A *job* is a unit of application work. A *thread* holds an execution state that the kernel can stop and later resume. A *processor* in the measurements is a logical CPU on which a thread can run. An application can submit many jobs to one worker, while the browser uses additional threads that the application never created.

In `js/services/desk/ui/player.js` the studio creates `new Worker("engine.js")`. A message identifies the request and the work to perform. The studio can count jobs performed by the worker separately from jobs performed by a timer on the page. The first local check reported three worker jobs and zero page jobs. That observation rules out the fallback for those jobs. It says nothing about where the kernel ran the worker.

`user/browser/blink/document.cc` disables `PlzDedicatedWorker`, a Chromium path that expects browser-side worker startup. `blink/workers.cc` supplies worker support. For the desktop, `frames.cc` checks the frame and its top-level document and `storage.cc` handles the local script request through `DeskScripts`. The installed service UI path supports a restricted GET. The worker runs its own JavaScript and sends results to the page. The page still owns the DOM and still executes its animation callbacks.

### Generated code and scheduling are independent decisions

`MayRunItsOwnCode` in `user/browser/main.cc` tries an executable mapping of 4,096 bytes and releases it. Startup selects V8's `--jitless` flag when that permission is unavailable. With the launch permission and a successful probe, V8 can generate native instructions. This matters for JavaScript optimization and WebAssembly in this build. It cannot distribute a sequential drawing loop across processors.

Thread creation takes another route. Look up `clone3` in `user/linux/linux.c`, then `thread_begin` in `user/linux/threads.c` and `UCALL_THREAD`. A waiting thread can check an atomic value and park through the futex implementation. A corresponding wake makes a waiter eligible to run. There are synchronization primitives beneath the browser. There are also compatibility calls whose return values give a misleading picture of scheduling. The affinity query describes one bit and the setter can succeed without pinning a thread. The scheduler's own measurements are the useful evidence.

The worklet brought out a third case. A request for special scheduling reached system call 144, `sched_setscheduler`. The initial unsupported call stopped the program. Reporting `EPERM` allowed ordinary thread execution to proceed. A working audio graph consequently supplies no evidence of real-time priority.

### Why CPU 4 spent so much time in C1

In `kernel/spread.c`, CPU 0 handles ordinary kernel work. Selected threads can run user instructions on a helper. A system call, fault or recall brings execution back for handling. The measured configuration selected one small helper, CPU 4, for eligible browser threads. The main browser loop remained on CPU 0. Inspect the thread deltas before attributing activity on CPU 4 to audio. The scheduler has no rule that every instruction there belongs to sound.

An idle state describes how a processor waits. In `wait_for_one` the helper monitors a memory location, checks again for work and enters `MWAIT`. The second check covers work arriving while the monitor is being set up. The scheduler assigns selected helpers hint zero, corresponding here to shallow C1. Other processors receive the idle hint from the power policy. Seeing C1 as the dominant state is consistent with almost no useful computation.

This is a policy choice. `kernel/resting.c` gives wake estimates of roughly 1–3 microseconds for shallow choices and 58–85 for deeper ones on this machine. A useful experiment would let an unused helper return to the ordinary idle policy and measure both package energy and the time from dispatch to execution of the next job. Repeat with a sound playing and inspect missed samples. The screenshot alone cannot establish an energy saving or an audio penalty.

## 3. A sound can stall even when the worker has finished

An AudioContext maintains a graph of connected audio operations. An AudioWorklet runs processor code in the audio rendering environment. A dedicated worker can prepare a movement in advance. Neither step guarantees timely delivery to a loudspeaker. Follow the samples beyond the graph.

```text
movement prepared by engine.js → page schedules the graph
    Blink renders samples → Sound / Speaker queue
    → callback on the browser's main thread → win_sound
    → sound.open / write → mixer → HDA output → codec
                        ← completion
```

`AppPlatform::CreateAudioDevice` in `blink/document.cc` connects Blink to `blink/media.cc`. At the configured rate of 48,000 sample frames per second, the target lead of `kRate / 10` is 4,800 frames, or 100 ms. A transport block of 960 frames spans 20 ms. A frame here contains the channel samples for one instant. A transport block describes how samples travel to the service. It does not define the graph's rendering quantum or how long the composer intended a note to last.

The speaker limits outstanding work. Replies free capacity for further writes. `win_sound` in `glimmung.cc` handles the exchange with `js/services/sound/service.js`. The mixer and hardware path follow. If there is no output stream, a silent clock can advance. A change in `currentTime` is thus only one observation. Record the same stream's heard and missed counters, and check audible output separately.

A particularly instructive failure appears in `notes/hw-runs/2026-12-27-cycle53-gen9-noise-workers.txt`. In 5,643 ms of wall time the graph advanced 139 ms. The page received 247 animation callbacks, spending 894 ms in them. Animation was progressing while sound barely advanced. Another run with a delay advanced 5,597 ms over 5,592 ms. Those were separate interactive observations. Adding delay happened to allow progress, which made the order in which the program serviced pending work worth inspecting.

After a synchronous drawing operation the browser could remember a wake. Returning immediately from `win_next` on every such wake deprived already waiting replies of attention. The change made the receive nonblocking by setting the wait deadline to zero while still trying the receive. This distinction matters whenever one thread participates in more than one protocol. A poll that skips the receive cannot discover a completed write.

### A placement experiment with the same warm movement

The player had reached eleven worker jobs before the measured Think movement and stayed there. During each interval it was reusing prepared material. The experiment changed the placement policy while sound and graphics competed for time.

| Configuration | Pictures | Graph seconds | Increase in missed frames | Equivalent audio time |
| --- | ---: | ---: | ---: | ---: |
| Small helper, restricted placement | 205 | 4.92 | 3,096 − 2,390 = 706 | 14.71 ms |
| Large helper, wider placement | 167 | 4.96 | 6,062 − 3,096 = 2,966 | 61.79 ms |

Divide the increase by 48 to obtain milliseconds. The aggregate duration cannot tell us whether the misses were contiguous. The intervals lasted about five seconds, and both eligibility and core choice changed. This result gives us a reason to retain the first policy while investigating. It cannot rank core types in isolation. A faster compiler for synthesis would have had no new movement jobs to accelerate in these intervals.

The earlier implementation accounts are [[PROJECT REPORT - F12-OS - Web Audio and V8 JIT inside the Glimmung desktop]] and [[PROJECT REPORT - F12-OS - When drawing the sound room interrupts audio]].

## 4. What does a browser picture cost?

The outer loop in `main.cc` requests animation work on a cadence with a 16 ms minimum. The local drawing path calls `PaintFrame` in `blink/document.cc`. Its counters describe intervals on the executing thread. The interval labelled `layout` continues beyond the calculation of box positions. It can include preparing paint and obtaining the current contents of a canvas. The cost of executing recorded drawing commands may become visible when Blink needs their result.

In the Noise room, leaving the targets fixed and hiding the canvas changed the layout total from 806.99 ms across 87 pictures and nine empty passes to 189.30 ms across 123 pictures and one empty pass. The total fell while the number of pictures increased. Hiding the canvas also removed the artwork we needed. The next test had to retain it.

[[PROJECT REPORT - F12-OS - The cost of drawing a moving outline|The cost of drawing a moving outline]] follows the resulting experiment. The implementation retains images of qualifying silent parts while continuing to position them each frame and redraw sound-responsive parts. In the quiet room, the sum of browser thread time divided by elapsed time fell from 92.31% to 83.46% of one processor. Throughput rose from 57.91 to 60.60 pictures per second. These are short intervals on the F12, with the same artwork and no active AudioContext. They establish neither a power saving nor the cost of a sounding close-up.

### What can we take from the external page?

A compositor combines independently retained pictures into the final view. In the external build, `blink_compositor("1")` selects Chromium's compositor by default. `blink/tree.cc` maintains the layer tree on the Blink thread. `pieces.cc` manages work in tiles, the small rectangular regions of a picture. `viz.cc` uses software rendering. A page can move retained pixels during scrolling without drawing every glyph again. Replacing the contents of the same large canvas each frame can exhaust that advantage.

The earlier F12-WEB assessment predates the F12-COMPOSITOR work. `notes/hw-runs/2026-12-26-cycle50-compositor.txt` records a long document at 1,896 × 1,016 over 120 pictures per run. The two direct observations were 5.97 and 6.59 ms per picture, versus 1.40 and 1.41 ms with the compositor. Tiles took about 17.3 MiB and the comparisons recorded pixel differences. The next comparison should include text and clipping inspection as well as timing. Applying the scrolling ratio to the Noise canvas would be unjustified.

Two other facilities have narrower uses.

* `win_paper` can select a reusable picture for direct painting when the compositor and pointer conditions permit it. A reused buffer may be missing changes since it was last displayed. Tracking those rectangles lets the program repair them without copying every pixel.
* `blink/ahead.cc` can use a V8 interruption to let `Meanwhile` advance scrolling during certain long scripts. It excludes the animation callback and long layout cases relevant here. Its useful test is a scroll during busy script execution.

### What video already does

A video decoder produces an image with an owner and a lifetime. The browser still needs to crop the image, scale it and often convert luminance and chroma samples into display colors. These operations make video the closest existing example of an independently produced picture inside a document.

Read `blink/video.cc`, `blink/layers.cc` and `user/browser/films.h`. The specialized path has eligibility checks including codec, resolution and rate, with a case for H.264 or VP9 at 1,920 × 1,080 and 50–60 frames per second. Automatic selection is off in `main.cc`. The external callbacks and the desktop stubs differ. A muted WebM reaching 10.007 seconds in the earlier log proves playback of that sample. It does not establish use of this path.

1. Obtain a decoded surface or arrange a CPU copy of the source.
2. Choose a destination that is neither being displayed nor still being written. If all are occupied, skip that opportunity.
3. Ask `draw.film` to convert, crop and scale, with an optional overlay. Completion tells the client the producer has finished.
4. Submit the picture for display. A separate indication that the display has seen a picture governs when the old picture can be reused.

`kernel/surface.c` supports combining same-owner parts. The kernel also has lending and device access operations. A broad lending flag does not express permission for one named producer to write just one destination for a limited lifetime. For a local drawing surface I would keep ownership with the browser, grant the producer bounded access and reuse the completion and display sequence. A CPU copy into Canvas 2D is the simplest way to check pixels. Measuring it separately would show whether that copy consumes the time saved by parallel drawing.

### A failed desktop transition identifies another boundary

The latest F12 observation shows why a completed image and permission to start a transition are different events. `kernel/keys.c` sends `keys.paper` with a requested view and a ticket. The desk service relays it. `js/services/desk/ui/desk.js` changes the view, waits across two animation callbacks and calls `painted(ticket)` if the request still applies. The service issues `screen.view`. Only the matching ticket releases `WAIT_VIEW` in `kernel/passage.c`. The shader's first-picture timer begins after that release.

In the last fifteen records of `services.draw.passage().kernel`, all ten destinations labelled `desk` ended with “the desk did not paint in time” after about half a second. Each produced zero pictures. The five transitions to text produced 20, 21, 22, 24 and 24 pictures. The records group both graphical destinations together. They localize the timeout to the wait for readiness. To distinguish a missing event from a callback delay or rejected reply, trace the same ticket at each step before changing the shader.

A concurrent console error has an independent arithmetic explanation. At 118 rows and 238 columns, Tiles planned 63 panels in eleven rows of tiles. Adding the heading, contents and borders gave 103 reserved text lines. That leaves 15 lines, enough for the service's 14-line allowance. `s_split` in `kernel/names.c` rejects a top value above 100 before `con_split` in `kernel/console.c` tests the geometry. The periodic redraw repeats the error. No evidence links that check to the missing acknowledgement.


I checked that explanation by changing only the Tiles service (`8310144`). The layout now admits whole rows within `min(100, rows − 14)` and uses the same budget for the menu. Previously `give` cleared the search state before the failing repaint, leaving the old menu visible. On the laptop the sequence `menu()`, `key("a")`, `focus()` returned focus to the shell and listed 60 panels. The next log check contained no new split errors. This exercised the operation invoked by Escape. Physical key delivery and the graphical transition remain separate checks.

## 5. Where shaders, Vulkan and the browser meet

A shader is a program invoked repeatedly on data such as the points of a picture. A compiler needs a representation of those operations. A graphics API also needs buffers, synchronization, submission and ownership. A web API adds document lifetimes, asynchronous results, isolation and validation of untrusted requests. We can identify which of these functions already exist by tracing two routes that end on the same execution units.

```text
GLSL source → Mesa compiler → NIR → Intel instructions
SPIR-V subset → Glimmung translator → EU assembler → instruction check
other supported SPIR-V → Mesa SPIR-V reader → NIR → Intel instructions
                                      ↓
                     draw service and graphics hardware

proposed browser route
WGSL → Dawn / Tint → Vulkan backend → driver → device
                          ↑
         Blink must also obtain a device and present its output
```

GLSL and WGSL are source languages. SPIR-V is a standardized binary intermediate representation. NIR is Mesa's internal representation used for transformations before target code generation. The execution units, abbreviated EU in the source, run Intel instructions. Vulkan describes the interface by which programs create resources and submit operations. A compiler can target those same execution units through a different interface.

Glimmung already accepts work through `js/services/draw/service.js`. The service serializes requests to the engine. Its operations include sketches, shader programs, transitions and films. Submitting one request per segment of a creature would impose serialization on the caller even if individual pixels were evaluated in parallel. An ordered list of paths in a single submission preserves paint order while allowing disjoint regions to be evaluated independently. The second guide in F12-CANVAS specifies the grouping rule for segments belonging to one painted path.

The port described in `user/glslc/README.md` uses Mesa 26.3.3. A second route in `js/drivers/spirv.js` handles a subset with eight lanes, register allocation, assembly and instruction checks. The Mesa route remains available through `services.glsl.spirv`. See `notes/hw-runs/2026-12-26-cycle51-our-own-compiler.txt` for constant and gradient cases and thirty generated programs up to 22 instructions with matching results. This is evidence about those operations on this target. It does not establish a Vulkan implementation.

### Three related experiments with distinct inputs

* **CTK-FX.** In the supplied archive, `fx/src/examples.ts` includes the brick breaker CRT effect. An effect program transforms pixel data. The checked representation and WebAssembly path make it a useful controlled input for comparing the same display with an effect enabled or disabled.
* **[Compiler Toolkit change 148](https://github.com/go-go-golems/compiler-toolkit/pull/148).** At the reviewed revision `feb4eacd` the proposed shader work accepts restricted maps of unsigned 32-bit values through source and builder inputs. It includes SPIR-V 1.3 validation, Vulkan-oriented output, WGSL and an experimental Gen12 SIMD8 path. An input word array and an expected output array make correctness observable without a browser or a screen.
* **The supplied F12 compute patch.** I checked applicability with `git apply --check`. I did not apply the patch. Its `host/vkmap.c`, `user/vk/compute.c` and `kernel/gfxfake3d.c` describe a directly linked simulated path over 256 words with separate buffers and a shader-write to host-read barrier. The barrier specifies when the result becomes available for reading. The simulated command stream is outside the domain of a laptop hardware test.

The patch's captured Dawn lookup test reports zero missing global functions out of four, 12 missing instance functions out of 23 and 90 missing device functions out of 122. The first missing name is `vkGetPhysicalDeviceFormatProperties`. Even with those names supplied, the described profile has no graphics queue, lacks robust buffer access and advertises only 2 KiB storage buffers. A lookup test cannot establish that a command performs the specified operation. There is no new GPU timing result here.

### The earlier Dawn study is still useful

Read `F12-VULKAN/reference/02-handover-dawn-in-our-browser.md` from 26 December. The investigation at `5aa290e` found Blink WebGPU types compiled, `USE_DAWN` false, Dawn native absent from the build and the Vulkan backend disabled. A recipe for Tint's SPIR-V writer was present. The study explicitly recorded that it had built nothing. Today's canvas probe is consistent with that source inspection.

The first integration question is whether a pinned Dawn native build can create a suitable device independently of Blink. The simple alternative of exporting more JavaScript names would only move the failure. The port needs the Vulkan functions and capabilities required by that build, a way to resolve them, and a way to drive asynchronous work to completion. Device access must validate buffer ranges, resource ownership and shader inputs at the boundary where an untrusted document can reach the driver.

On the browser side, the handover traces `WebGPUInterface` and `APIChannel` to a table of Dawn procedures. A native implementation must supply the graphics context provider, answer the synchronous policy inquiry `Are3DAPIsBlockedForUrl`, and arrange for completion callbacks to run while the event loop continues. Mapping a buffer for reading and importing a completed picture into a canvas require separate demonstrations. A process-local native table is a plausible first experiment with trusted inputs. Exposing it to arbitrary sites also requires resource isolation and handling loss of the device and document.

## 6. A sequence of experiments that can change the design

Start with the outstanding transition trace. An invisible or stale destination would invalidate any comparison of drawing backends. Then use a small number of applications for which the expected behavior can be stated in advance. The names in the first two rows are proposed tickets. The remaining rows build on existing research.

| Work | First visible or observable result | Decision the result supports |
| --- | --- | --- |
| F12-BROWSER-SURFACE | Put a shader-drawn dial beside the existing Paper Clock digits. Retain HTML controls. Touch, clip, resize, cover and switch away during production. | Check picture ownership and stale replies. Compare CPU time, input delay and missed pictures with a copied image before generalizing the video path. |
| F12-PATHS | Draw one radio indicator, then an Ink Echo stroke, then a warm Noise Think movement. | Compare joins, overlaps and paint order at native scale. Include construction, submission and presentation in CPU and elapsed costs. Count missed sound frames on the same stream. |
| F12-VULKAN | Check the supplied word map in simulation. Separately bring up native Dawn, write and copy four distinct words, await mapped readback, then display a triangle. | Four distinct words expose order and offset errors in a minimal copy. A triangle adds the first graphics and presentation requirements. Distinguish simulation from hardware at each step. |
| F12-WEB and F12-MEDIA | Scroll a long page over playing video, toggle the CRT effect, then load an unmodified WebGPU example when device creation works. | Test occlusion, clipping and color. Run the applicable conformance cases and record which operations still need browser support. |
| F12-SMP and F12-LOW-POWER | Compare the quiet room, warm playback and the first interaction after idle. Change helper idle depth independently of eligibility. | Relate package energy to dispatch delay and missed samples. Keep browser CPU time separate from helper occupancy. |

The small surface can use the existing shader service while Vulkan work proceeds independently. The first two applications establish whether a general path renderer has a second user and whether presentation dominates the cost. If the copied image already meets the application's timing needs, record that result before adding shared writable memory. The broader goal of running ordinary websites still requires the browser interfaces those sites request.

### Reproducing the observations

The source ticket is `ttmp/2026/12/27/F12-CANVAS--reuse-noise-canvas-artwork-during-animation`. Start with `scripts/08-browser.js` and the recorded results in `notes/hw-runs/2026-12-27-cycle53-gen9-canvas-reuse.txt`. For timings, `scripts/03-frames.py` expects the local Paper studio and the same saved room. Record the backing dimensions, visible size, audio state and browser configuration first. Take differences of cumulative counters over a common interval and keep the stream identifier with the audio samples.

When reading a result, ask which operation completed. A canvas context can exist without a usable device. A worker can finish while a sound stalls. A shader can be ready while the display waits for a document. Each observation identifies the next boundary at which to measure progress.

## 27 December follow-up — why the graphical transitions timed out

A call through the running page's own `/ui.js` separated browser timing from caller identity. I asked the desk to execute `painted(0)`. The kernel skips zero when allocating tickets, so this call could exercise authorization without releasing a pending view. The first result was “only the desk can announce its picture”.

The running service was named desk. Its JavaScript source matched the kernel's copy exactly. The distinguishing field was its origin. I had posted the whole service archive to install the canvas changes. In `kernel/service.c`, `service_from_kernel` returns the service name only when the executing text came with the kernel. The uploaded version fails that check in `s_ready_view` before the kernel considers the ticket number. The animation timeout was a consequence of the rejected call.

I restored the built-in desk with `bench.remove("desk")`. For a service supplied with the kernel, this operation starts the original copy. A one-time `onRestart` handler kept the existing document and its loaded studio alive. The same inactive call then succeeded in 1 ms. A real keyboard cycle established that valid replies worked as well.

| Destination | Ticket | Shader pictures | First picture in µs | Whole transition in µs |
| --- | ---: | ---: | ---: | ---: |
| Classic | 30 | 24 | 25,175 | 395,141 |
| Paper | 31 | 24 | 8,563 | 385,533 |
| Text | 0 | 22 | 15,723 | 360,335 |

All three completed. The display retained its existing timeout and caller check. The first-picture counter belongs to the transition machinery. It does not measure the entire interval from key press to panel response. The temporary listeners were removed. The final section of the generation 9 canvas log records the callback times and kernel observations.
