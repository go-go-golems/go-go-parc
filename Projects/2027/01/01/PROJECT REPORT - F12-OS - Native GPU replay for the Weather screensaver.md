---
title: Native GPU replay for the Weather screensaver
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: f951ac5e180c6c23aa817de349b3a7d39625b959
ticket: F12-COMPOSITOR-CORE
---

# Native GPU replay for the Weather screensaver

A continuously animated screen needs a clock, a rendering program and a destination. Glimmung already had a language for writing GPU effects. It also had a temporary panel canvas that yields to the text console or desktop on input. Core milestone H joins these mechanisms in the Saver service. Weather can keep rendering with Browser stopped and the other operating system services available.

The most important result for a user choosing a screensaver is the measured power difference. The new producer draws a changing picture independently, but the existing incremental poster consumed substantially less package power at the same frame rate. The poster remains the default. To try Weather on a lit internal panel, run `await services.saver.show("weather")`. A key or `await services.saver.hide()` ends it.

## Program preparation

The [Weather definition](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/savers.js) samples a continuous field to decide how much ink to draw in each text cell. A texture supplies the field. A second texture varies the choice of symbol and a glyph atlas maps each choice to a small bitmap. The GPU evaluates the color at each output pixel. A single fullscreen rectangle supplies the positions and a common elapsed time in seconds.

Three numbers formerly computed by JavaScript now follow directly from that time in the shader. The east and south offsets multiply elapsed seconds by 0.0016 and 0.0007. A third value selects a different phase every two seconds. Moving these expressions into the program leaves one changing input. The [host compiler run](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/h-motion.txt) reports 112 instructions and five reads of three pictures.

The first physical attempt produced zero pictures. A [short probe](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-debug.txt) showed that the compiled Weather program requested `noise`, `grain` and `letters`. Only the latter two had been packaged for the laptop. The browser version already had a [generator](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/motion-pictures.js). Generating the missing 257 × 257 texture once took [211.88 ms on this machine](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-noise-probe.txt). Saver retains the resulting points for later activations. Startup latency and steady rendering cost therefore require separate measurements.

## Native execution and ownership

The [motion player](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/drivers/player.js) prepares the program, textures and a tiled output in Saver's own graphics allocation. [Render](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/drivers/render.js) already describes each vertex with a position followed by groups of attributes. The [graphics driver](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/drivers/graphics.js) finds the group and position of `t` in that description and computes the location of its first copy. The vertex stride gives the distance between subsequent copies. A change to the order of attributes therefore does not require a fixed address in the native scheduler.

The first submission runs through the existing JavaScript driver. It initializes the command list and renders time zero. The service then awaits one promise until the animation ends. [Native replay](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/user/js/replay.h) participates in the process's existing message wait. It can wake for the next deadline or for incoming work. A replay iteration performs the following operations.

1. Compute elapsed seconds from the monotonic clock and update the corresponding float at each vertex.
2. Make those CPU writes visible to the graphics engine.
3. Resubmit the prepared list, wait for completion and check the engine response.
4. Submit the tiled result through `screen.drawn` on the temporary canvas.
5. Advance the deadline past any elapsed intervals. A late iteration does not generate catch-up submissions.

The screen mechanism still copies a completed tiled output to an available panel image. This is a GPU-rendered effect with native CPU scheduling and a display copy. It is not direct scanout of a shader target. The [service](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/book/kern/devloop/js/services/saver/service.js) retains activation, power policy and display events. The existing poster and the event-driven CPU scenes remain available. The replay interface currently supports one fullscreen time-dependent pass on the panel. A drawing with changing geometry or multiple dependent passes would require more bindings.

## Evidence for independent operation

[The standalone test](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/17-standalone.py) stopped Browser, checked its state, started Weather and read checksums from the panel controller. It rechecked Browser before dismissal and restarted the desktop afterward. Across [60 consecutive refreshes](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-alone.txt) there were 20 distinct checksums. The first three values were 3439568822. The fourth was 1164899985. This demonstrates changing display output with Browser stopped. It does not verify every pixel against the shader reference.

[QEMU](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/h-guest-noise.txt) exercised initial submission, reuse with an updated time and cleanup without an engine fault. The separate [host engine suite](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/h-engine.txt) had 18 failed checks out of 549. The first rejection occurred at word 255, the 3DSTATE_VS command that enables the vertex program for indexed instances. Subsequent checks reported the same uncleared engine error. The 18 failures need not be independent. Weather's fullscreen draw does not exercise that program. The wider simulation issue remains separate from the passing replay test.

## Power and reduced cadence

[The measurement script](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/13-saver.py) subtracts 32-bit energy readings modulo 2³², divides by the reported energy unit scale and then by elapsed seconds. Each interval lasted approximately ten seconds. Browser was running in both power trials. The checksum experiment with Browser stopped was separate.

| Measurement | [CPU poster](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-before.txt) | [GPU Weather](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-measured.txt) |
|---|---:|---:|
| Submitted pictures per second | 19.95 | 19.94 |
| Package power | 2.96 W | 5.74 W |
| CPU cores combined | 0.72 W | 1.00 W |
| Graphics | 0.00 W | 0.63 W |
| Saver-attributed wakes per second | 18.65 | 18.84 |
| First processor rest entries per second | 68.42 | 423.00 |

Each column is one observation. The two effects differ in covered area, memory traffic and computation. The counters do not attribute the rest of the package difference. These data justify keeping the incremental default. They do not establish a general CPU versus GPU efficiency ratio.

The normal battery rule changes the interval from 50 to 200 ms after the first minute. The first [forced trial](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-calm.txt) still drew 40 pictures in about two seconds. The live battery event had replaced the test's initial value. A [corrected trial](https://github.com/wesen/2026-12-24--f12-os/blob/f951ac5e180c6c23aa817de349b3a7d39625b959/notes/hw-runs/2027-01-01-cycle56-h-battery-event.txt) fixed both policy inputs and recorded 11 submissions over 2.052 seconds. The counter stayed at 19 after kernel dismissal. This tests the slow policy and release on a powered machine. No battery discharge measurement was made.
