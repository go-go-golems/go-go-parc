---
title: Compositor command reuse and the power cost of an idle GPU session
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 5059628bbbde516e129a865946cf2e9233205ed1
ticket: F12-COMPOSITOR-CORE
---

# Compositor command reuse and the power cost of an idle GPU session

A program can spend most of its time asleep while keeping the graphics device awake. On the Framework Laptop 12, a Glimmung service holding a graphics session without submitting any work consumed 5.59 to 5.76 W of package power. Closing the session reduced that measurement to about 2.39 W with the same screen access and timer. This distinction matters when designing a compositor that retains resources across frames.

This report covers the final consolidation of the Glimmung compositor, milestone I of F12-COMPOSITOR-CORE. The design keeps the resources needed to draw successive pictures available. The measurements address two separate questions. How much work does retaining the commands save? How much power does the current driver consume between submissions?

## Data flow through the compositor

Consider the Classic desktop showing Pattern and Shaders side by side. Each application produces images independently. A surface is a kernel-managed collection of image buffers. Each physical buffer is a slot. A turn is a request to display a particular version of a slot at an eligible time. A composition serial counts attempts to build a combined image. The identifiers have independent lifetimes. For example, two attempts can read the same Pattern turn while Shaders changes. Overwriting Pattern's slot during either read could mix two pictures in one output.

```text
Pattern slot 0, turn 8 ─┬─► composition 40 ◄─ Shaders turn 11
                        └─► composition 41 ◄─ Shaders turn 12
                                    │
                            published output
                                    │
                       Presenter selects a turn
                                    │
                     Screen validates the ticket
```

The numbers in this diagram are illustrative. The same physical slot can hold a later turn once all dependent reads have ended.

The Browser service renders the local HTML desktop and supplies its base image. Classic describes the placements. The [browser image stream](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/user/browser/image_stream.h) carries that description into execution. Draw acquires the versions the composition requires, prepares the command list and submits it to the graphics engine. The new result can participate in display selection. The separate [Presenter service](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/user/presenter/main.c) receives eligible submission numbers and an offer token from Screen. It applies the [scene selection rule](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/user/graphics/scene.c). Screen checks that the token still names a live offer and that the selected number belongs to it.

The panel operation has a separate lifetime. Presenter receives temporary access to an output buffer, [plans the visible spans](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/user/graphics/panel.c) and returns the ticket and piece count. The kernel enforces access to storage, keeps hardware readers protected and performs the display operation. These distinct stages explain how a direct read of an application image can coexist with a later copy into a display buffer.

## Removing redundant submission paths

The [Noise package](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/js/www/apps/noise/graphics.js) now declares direct handling alongside each program definition. The scale uses the Viz path. The ordered geometry uses the indexed path. In [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/js/services/draw/service.js), `installedProgram` looks up an own property of the registry. An inherited JavaScript property cannot designate a registered program. Direct production and a graph containing an eligible indexed pass call the same `indexedJob` function. The ordered mesh still requires its own packet format and version checks. A skipped display picture does not remove a dependency on a previous geometry update.

The second deletion concerns a diagnostic option. Classic used to be able to force reconstruction of a command batch. This provided a useful control during development. Before deleting the option, we ran five alternating half-second windows on generation 15. The workload kept the same pair of applications visible throughout. Median work in the retained windows was 8.69, 8.68 and 8.51 ms. Forced reconstruction took 10.82 and 11.04 ms. Even the smallest separation exceeded the project's 1 ms decision threshold. Keeping one reuse path removed the option from the desktop, Browser and Draw. The [recorded comparison](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/i-results.txt) remains available after that deletion.

## Trace interpretation

The first measurement tool introduced its own failure. It intercepted the scene callback and tried to read `s.stats.at(-1)`. The object delivered at [serial 136](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-reproduce.txt) had no `stats` field. The exception propagated into the application's error handling and closed the scene. The [revised recorder](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/19-pair.py) reads the existing trace. It leaves the publication callback alone.

A second issue was the meaning of a missing serial. Suppose the trace contains completed labels 40 and 42. If an attempt for the same output was cancelled between these labels, the next successful label can still target the next refresh. A cancellation on another surface cannot explain the gap. The [timing analysis](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/host/displaysync.py) requires matching evidence for the intervening attempts, then counts skipped or repeated targets from the display frame numbers independently. A target advance of one means consecutive refreshes. Zero means a duplicate. An advance of three counts two skipped refresh targets. This metric cannot detect an otherwise unobserved panel fault. The [replay script](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/23-analysis.py) changes the surface of recorded cancellations and verifies that this modified trace fails.

Work time here adds the Browser interval and the selection, preparation, patch and flip intervals. Other waits can overlap those intervals. Adding all reported waits to work would double count elapsed time. First-use age measures the time from a source event to the estimated display target of its first observed use. It excludes subsequent uses of that same version. A target is a timing estimate. The experiments did not measure the physical light output of the panel.

## Comparison with the earlier regular build

Three short captures from December 31 and three on generation 16 used the same Classic strip and single-processor profiling arrangement. One boundary observation per capture was incomplete. The [analysis output](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/i-results.txt) gives the individual trials. The table uses the median of the three trial medians for each timing.

| Quantity | December 31 | January 1 |
|---|---:|---:|
| Complete outputs | 97 | 94 |
| Skipped or duplicate targets | 0 | 0 |
| Work per output | 9.01 ms | 8.70 ms |
| Pattern first-use age | 41.58 ms | 40.89 ms |
| Shaders first-use age | 42.87 ms | 42.45 ms |

The three earlier work medians ranged from 8.72 to 9.08 ms. The final ones ranged from 8.56 to 8.92 ms. We kept every complete observation. These small samples describe the recorded windows and give no reliable estimate of rare stalls.

The earlier regular build already reused commands. The comparison against forced reconstruction therefore answers a different question. None of the three regular-build timing differences cleared 1 ms. Pattern's upper tail got worse in some windows. These observations establish continued operation in this workload. They give little support for a general latency improvement.

All 94 complete final outputs reported reuse. No staged input appeared. The three captures still recorded 63,307,776, 72,523,776 and 63,307,776 bytes of cache maintenance ranges. Those counts describe the ranges submitted for maintenance. They do not measure actual traffic reaching DRAM. A [separate placement experiment](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/21-cores.py) allowed workers across eight logical processors. Of 425 active samples, 185 were in the kernel. Median work in those three trials ranged from 9.16 to 9.57 ms. The experiment restored the preceding placement.

The [host checks](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/i-tests.txt) exercise package selection, mixed graphs, layout, dependencies and retirement. The [guest run](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/i-guest.txt) passed 90 checks. The [F12 tile tests](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-tiles.txt) used the installed Browser candidate. The wider graphics model still had 18 failures in 549 checks in the earlier run recorded in the [ticket diary](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/reference/01-diary.md), beginning with the vertex shader state in `render.instances`. The focused tests do not establish complete simulator coverage.

## Separating rendering cost from session lifetime

On generation 16, the [power measurements](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-energy.txt) ranged from 2.34 W for the unbound Clock case to 6.47 W for the visible clock, 7.27 W for the strip and 7.85 W for Room. The scenes have different contents and update rates. To isolate a cause we used the screensaver, which can run a prepared graphics list independently of Browser.

[Weather](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/js/savers.js) uses noise samples and a glyph lookup to draw clouds. Its [native loop](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/user/js/replay.h) updates time and submits a prepared list. In [console.c](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/kernel/screen/console.c), `con_show_drawn` arranges a GPU copy of the tiled output into the display buffer. For a 1920 × 1200 image with four bytes per pixel that copy logically reads and writes 9,216,000 bytes each way. It avoids a full CPU copy. A scanout-compatible allocation could in principle avoid that transfer. This experiment did not test such an allocation.

The [diagnostic run](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-diagnostics.txt) measured 5.741 W for Weather at 20 frames per second. Reducing the rate to five gave 5.620 W. Substituting a nearly flat, time-dependent shader at 20 gave 5.688 W. In all three cases graphics RC6 residency was zero. RC6 records time the graphics hardware spends in its low-power idle state. The processor package also recorded no time in any of the measured package idle states.

The decisive [control](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-nodraw.txt) acquired the same screen canvas and woke the service on the same timer. Neither variant submitted a picture. The experimental variant additionally opened the render engine and held the session. We ran the conditions in both orders on external power.

| Graphics session | Pictures | Package W | Graphics RC6 | Package C6 |
|---|---:|---:|---:|---:|
| Closed | 0 | 2.403 | ≈100% | 52.39% |
| Open | 0 | 5.755 | 0% | 0% |
| Open | 0 | 5.588 | 0% | 0% |
| Closed | 0 | 2.386 | ≈100% | 53.58% |

The [measurement script](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/25-saver.py) waits two seconds before taking readings ten seconds apart, matching the other saver measurements. The processor's RAPL package energy register (0x611) counts increments in units of 1/16,384 joule on this machine, from exponent 14 in 0x606. The script takes the difference modulo 2³² and divides the converted joules by elapsed seconds. These are processor estimates on AC power. They exclude some laptop loads and have no independent meter calibration in this test. The [surrounding saver runs](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-saver.txt) recorded 49.1% panel brightness. The no-draw controls did not resample brightness. Background services continued to run. Every control logged 199 or 200 timer iterations at a requested 50 ms interval. The two open readings differed by 0.167 W, so fine differences such as the shader comparison deserve caution. RC6 has its own counter, sampled at slightly different instants. Sampling skew can explain why a reading near 100% can exceed it slightly. We excluded a first attempt whose output file was replaced during collection.

The mean difference was 3.28 W of processor package power. Only about 0.59 W appeared on the graphics energy counter in the open controls. The rest includes the effects of preventing deeper package states. The experiment cannot divide that remainder among specific circuits or establish how much can be recovered under load.

## Driver policy and CPU drawing

In the [kernel graphics driver](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/kernel/gpu/graphics.c), `graphics_open` calls `begin`. That function includes the Copy engine alongside Render and calls `awake` for the required domains. The driver requests wakefulness and checks the acknowledgement. Ownership keeps the requests active between pictures. Functions `leave` and `last` release the engines when ownership ends. The driver also protects stalled engines from losing register access during recovery.

A useful next experiment would separate the lifetime of a graphics allocation from the lifetime of a wake request. Keep command storage and mappings resident. Acquire wakefulness before register access or submission, and release it after verified completion of queued jobs, copies and recovery. The simplest alternative, closing the session after each picture, would discard the pool and repeat allocation and mapping. First test a retained session with zero commands. Then measure missed targets, recovery and power under animation. Introduce a delay before release only if immediate release causes measurable deadline problems.

The original Poster follows a different path. Of 95 active Saver samples, 45 were in `paint_ground` and 18 in `cover` in the [CPU painter](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/book/kern/devloop/js/paint.c). We changed only the cadence of the rotating rays. The runner continued to update at about 20 Hz. In the [paired run](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-rays.txt), reducing the rays to 5 Hz reduced CPU time from 1166 and 1184 ms in the surrounding controls to 839 ms. Package power fell from about 2.99 to 2.80 W. This changes the appearance of the background. The regular animation was left intact. The [final status](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/notes/hw-runs/2027-01-01-cycle56-i-restored.txt) shows the built-in Saver running on the restored desktop.

To reproduce the software comparison, run `python3` on [script 23](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/23-analysis.py) from the repository root. It operates entirely on saved traces. For the hardware control, run [script 25](https://github.com/wesen/2026-12-24--f12-os/blob/5059628bbbde516e129a865946cf2e9233205ed1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/25-saver.py) with the F12 address and `free hold hold free`. It temporarily replaces Saver. Check zero pictures and similar timer counts before comparing the two pairs.
