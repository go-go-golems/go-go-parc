---
title: GPU session lifetime and idle power on the Framework 12
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 38e624f3d4fec37e572771d0781112ec7db2a8df
ticket: F12-COMPOSITOR-FINAL
---

# GPU session lifetime and idle power on the Framework 12

## Experimental question

Glimmung's graphics services keep compiled commands and GPU mappings between frames. This improves reuse, but the old driver also kept the graphics device awake until the last client closed its session. On a Framework Laptop 12 an open session with no drawing cost about 3.28 W of processor package power. This report describes the driver change in F12-COMPOSITOR-FINAL A, how we tested it, and why a failure during the browser workload required a separate experiment.

## Session state and hardware state

A session gives a program storage and permission to submit work to particular engines. A command list references that storage. The processor can finish submitting a list long before the engine finishes executing it. The display can still be reading a picture when the engine has stopped. These intervals require different evidence.

| Question | Evidence used by Glimmung |
|---|---|
| Can a client submit a command? | Ownership of the engine and permitted memory range |
| Can the driver access engine registers? | Hardware acknowledgement of the requested wake domain |
| Has the list retired? | Completion record and the driver's checks of engine state |
| Can a picture be reused? | Release of its last writer and readers, including display use |
| Did the GPU actually sleep? | Difference between two readings of the RC6 residency counter |

Intel graphics hardware supports explicitly keeping parts of the device awake for register access. The driver writes a request and waits for acknowledgement. Dropping that request allows power management to act. RC6 is a low-power state of the graphics hardware. A released request alone says nothing about how much time the device spent in RC6.

The [engine driver](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/book/kern/devloop/kernel/gpu/graphics.c) retains the configured engines and their command storage. Its `parked` mask identifies configured domains whose requests have been withdrawn. For example, the first retained session in [generation 17](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-pairs.txt) has 4096 pages of graphics pool storage and mask 5. Generation 17 identifies the running kernel image in this test sequence. Bit 1 covers Decode, which the saver did not request. Copy has bit 0 and Render bit 2, so both requests have been withdrawn. The client still owns its session.

## Release and reactivation

The [kernel loop](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/book/kern/devloop/kernel/bench.c) calls `graphics_idle` after processing work. The following pseudocode summarizes the decision.

```text
if the driver is inactive or already parked, return
if an explicit register inspection or recovery holds the device, return
for each configured engine
    if a list is queued, executing, lost or under recovery, return
release the configured domains together
record the released mask
```

An application idle signal cannot establish this condition. Another client might have work queued, or the kernel might be using Copy to update the display. Closing and reopening each frame would also discard resources needed for subsequent frames. The driver already knows who is waiting and which lists have retired. Checking there requires no inactivity timer.

When the next request arrives, `resume_domains` uses the same acknowledgement procedure as initial setup. It withdraws earlier requests and checks the acknowledgement transition before use. If acquisition fails, it releases the partial set, retains the parked mask and counts the failure. Submission acquires before placing the list in the queue. An idle session can also need a wake for a display copy, an explicit register probe, a reset or teardown. Those reasons have separate counters. Reading ordinary status leaves the device parked.

The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/book/kern/devloop/host/graphicstest.c) forces an acknowledgement failure, retries a list, tries to park during execution and inspects the retired engine. Other tests park before a display copy, an explicit reset and the last owner's exit. The [driver run](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/a-lifetime.txt) passed 459 C checks and 32 JS graphics checks. The [QEMU run](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/a-sim.txt) passed 90 checks including desktop, Page, rendering and saver behavior. The simulator cannot establish physical residency.

## Matched idle controls

The [collector](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/04-saver.py) replaces the saver temporarily. The retained variant opens Render. The closed variant runs the same wait loop without it. Each interval starts after two seconds of settling and measures approximately ten seconds. Counter deltas exclude initialization. The picture count should remain zero. One [pre-change attempt](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-before.txt) recorded 200 pictures in the closed trial, so we excluded that pair.

| Session order | [Generation 16 package W](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-i-nodraw.txt) | [Generation 17 package W](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-pairs.txt) |
|---|---:|---:|
| Closed | 2.403 | 2.449 |
| Retained | 5.755 | 2.363 |
| Retained | 5.588 | 2.324 |
| Closed | 2.386 | 2.341 |

Compute the retained mean minus the closed mean within each generation. The earlier result is +3.277 W. The new result is −0.052 W, below the project's 0.1 W decision threshold. We cannot distinguish a remaining idle cost at this resolution. Both new retained trials measured essentially 100% RC6 (100.01% and 100.00%), compared with zero previously. The collector multiplies the wrapped tick difference by 128 microseconds and divides by elapsed time. Separate counter and clock reads explain why a ratio may differ slightly from 100% at full residency.

These observations are for the processor package on AC. The battery gauge reported zero current. The energy registers cannot measure total laptop consumption.

## Active workloads

[Earlier diagnostics](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-i-diagnostics.txt), [earlier desktop measurements](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-i-energy.txt), [new saver measurements](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-pairs.txt) and [new desktop measurements](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-loaded.txt) give the following single-window comparisons.

| Workload | Earlier W | New W | Earlier and new counts |
|---|---:|---:|---|
| Weather | 5.741 | 3.208 | 200 and 201 saver pictures |
| Paper Clock sweep | 6.470 | 4.883 | 617 and 618 panel submissions |
| Pattern and Shaders strip | 7.274 | 6.236 | 623 and 622 panel submissions |

Weather spent 89.48% of its interval in RC6. Its submission wake counter advanced from 33 to 233, and its display copy wake counter from 32 to 205. This is direct evidence of repeated reactivation. The additional wakes have a cost. In three short instrumented strip runs, 32, 31 and 31 outputs were observed with zero reported skips. These results support immediate release for these workloads. They do not establish a worst-case wake latency or guarantee every workload will meet its targets.

## Browser allocation failure

The Room segment in the same desktop run recorded only 23 panel submissions. The collector subsequently failed to decode the missing app's response. The [service log](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-restart.txt) records `std::bad_alloc`, signal 6 and exit 70. Browser restarted. The engine counters report zero failed wakes and zero resets. The low power during this interval cannot be attributed to efficient Room rendering.

A [second run](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-room.txt) reproduced the failure. [Browser's trim logic](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/book/kern/devloop/user/browser/main.cc#L195-L203) sets the next reclamation threshold one sixteenth of the process limit above the post-trim value. At 245 MiB with a 256 MiB limit, the threshold becomes 245 + 256/16 = 261 MiB. The process cannot reach the next trim before it runs out of room. [The diagnostic](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/08-budget.py) doubled the limit for the same Browser image. Over [three windows](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/notes/hw-runs/2027-01-01-cycle56-fa-budget2.txt), Room reached 1,235 frames, 1,234 seen and zero reported failures. Promised storage ended those windows at 249,804, 251,860 and 251,860 KiB. This quantity counts address space charged to the service and differs from the resident memory reading. The trial establishes sensitivity to allocation headroom. It cannot exclude a slower leak.

## Reproduction and follow-up

On the project build host run [the model suite](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/02-driver.sh) and [guest checks](https://github.com/wesen/2026-12-24--f12-os/blob/38e624f3d4fec37e572771d0781112ec7db2a8df/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/05-sim.sh). On the F12 with the verified kernel and AC connected, run the following command from the repository root. Substitute the current F12 address for the address used here.

```sh
python3 -u ttmp/2027/01/01/F12-COMPOSITOR-FINAL--*/scripts/04-saver.py 192.168.0.152 free hold hold free weather
```
 The test takes over the display. Use a fresh output name for the CPU recording. Check frame counts, wake failures and resets before averaging energy.

The next planned change transfers frame scheduling to a native compositor. That service can decide when another picture is required. The driver must retain the release decision because only it observes every engine, including work outside the compositor. The browser allocation limit and reclamation policy need their own check when Browser relinquishes scene execution.
