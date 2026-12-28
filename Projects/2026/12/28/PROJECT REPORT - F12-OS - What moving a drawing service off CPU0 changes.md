---
title: "F12-OS - What moving a drawing service off CPU0 changes"
aliases: [F12-SMP-SERVICES]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What moving a drawing service off CPU0 changes

During six seconds of animated playback the drawing service ran for 376.72 milliseconds in user mode on processor zero. After a placement change that number fell to 4.10 milliseconds. The user saw fewer completed frames. To understand how both observations can hold, we need to distinguish the service's execution time from the time at which its client gets a result.

This experiment used Noise on a Framework Laptop 12 running generation 47 of Glimmung. Sleep is the name of the sound experiment in Noise. The laptop was awake, drawing an animated room and playing audio.

## Follow one request

Start in the desktop browser. Noise updates the positions of the creatures, prepares geometry and submits a drawing request. The drawing service receives the message, processes the drawing commands and arranges GPU execution. The desktop must select a surface to display. The code that sent the request can observe a reply. The sound service has a different deadline, determined by how quickly audio frames are consumed.

```text
browser       prepare and submit ────────────────────── observe reply
                         │                                    ↑
draw                     receive → submit GPU work → completion
                                        │                 │
GPU                                     execute ──────────┘
desk                                  select a ready surface
sound         supply audio as the device consumes previous frames
```

The diagram omits queuing and shows responsibilities. It does not establish the order of display and reply for a particular frame. Each row can refer to a different frame at the same instant. In particular, the time a user thread spends waiting on GPU execution need not appear in its user CPU time.

Moving draw changes which processor can execute the receiving thread. It leaves the request protocol intact. A second processor can run independent work while the first prepares another frame. A client waiting on a result still depends on the service getting scheduled, submitting the work and observing its completion.

## How a user choice becomes a scheduling decision

The service in `book/kern/devloop/js/services/processors/service.js` translates a named choice into existing kernel placement rules. A program has a leader and may create additional threads. The rule `threads` makes helpers eligible for secondary execution. The rule `all` includes the leader. This distinction matters for services that do most of their work on one thread.

| Choice | Eligible threads from these services | Secondary limit |
|---|---|---|
| Off | None | Disabled |
| Films | Helpers of page, the Internet browser | One small processor |
| Desktop | Helpers of browser, all of draw, desk and sound | Two large processors |

These limits count logical processors. Two eligible processors may share a physical core. The policy neither reserves a processor for each service nor guarantees that a particular thread will run immediately. We retained the two-processor limit used in the browser comparison to hold the available set constant.

The simpler choice of enabling all programs would change both the browser leader and the drawing service at once. Earlier measurements in F12-MULTICORE-SCHED found that including the browser leader could reduce the visible reply rate. Its frequent first writes required work on CPU0. [[PROJECT REPORT - F12-OS - Resolving a first write on the processor that issued it|F12-SMP-MEMORY]] revisits that cost separately. This experiment held browser eligibility fixed.

From the bench, inspect the requested mode, enable it, then inspect the underlying rules.

```js
await services.processors.desktop()
await services.processors.desktop(true)
bench.spread()
await services.processors.desktop(false)
```

Calling the method without an argument reads the current state. In `mayShare`, setting a mode constructs one update containing the program rules, processor type and maximum count. An inactive managed rule receives null. Otherwise a previously selected film helper could remain eligible when the user switched to desktop mode. The service clears its recent activity samples and reads the kernel state back. The returned `desktop` field describes the configured rules. The `used` field reflects observed activity. Immediately after a switch the first can be true while the second is false.

The Processors page in `ui/index.html` and `ui/page.js` calls this same service. Turning on Films replaces Desktop. A reboot clears placement. The process selection mechanism is described in [[PROJECT REPORT - F12-OS - How a secondary processor chooses its next thread|F12-SMP-SCHED]]. It lets a secondary choose between assignments authorized by CPU0. It cannot make a blocked drawing thread runnable before the event it awaits.

## Design a comparison that can detect displacement

The first and last trials made browser helpers eligible. The middle trial also included the three desktop services. Each measured silent animation and then Sleep. The table uses only the Sleep intervals. Repeating the first condition helps identify changes over time, particularly when estimating energy.

The sampler in F12-SMP-MEMORY `scripts/01-live.py` reads two sets of counters. The bench.threads snapshots identify a thread by pid and report cumulative microseconds in us and allow subtraction across processors. The programs rows of bench.owners() attributes user execution and calls separately. Compare the changes over the same observation interval. Adding the CPU0 user number to total thread time would count some execution twice.

Helpers means the browser-only bench control, absent from the two named sharing choices. Desktop means the user setting above. Helpers again repeats the control later. A visible reply increments `counts.seen` in `desk/ui/paper-clock.js` when the result reports seen. It is a software observation, with no optical measurement. Browser timestamps bracket those counts. In the desktop run the difference was 50,386 minus 44,368.4 ms. Divide by 1,925 minus 1,674 replies to obtain 23.975 ms per reply.

The service mean uses separate outer snapshots. In `draw/service.js`, `paintRoom` records time from arrived through completion of the awaited batch. Add preparation, decoding, setup and run time and divide by the change in roomCost.frames. Engine time overlaps run time. The energy ratio divides total package energy during the outer sample by visible replies. It includes unrelated work on the package.

| Sleep measurement | Helpers | Desktop | Helpers again |
|---|---:|---:|---:|
| Browser interval ms | 6,016.0 | 6,017.6 | 6,016.3 |
| Service requests | 267 | 256 | 270 |
| CPU0 draw user ms | 376.72 | 4.10 | 392.58 |
| Draw thread ms across processors | 395.22 | 445.43 | 411.58 |
| Visible replies | 264 | 251 | 267 |
| Replies per second | 43.883 | 41.711 | 44.379 |
| Mean service ms | 7.760 | 10.236 | 7.690 |
| Package mJ per visible reply | 391.065 | 366.364 | 339.375 |
| Missed audio frames | 0 | 0 | 0 |

The first change released 372.62 ms of CPU0 user time over about six seconds, roughly six percentage points of one logical processor. Across processors draw used 50.21 ms more thread time while delivering fewer replies. Dividing 445.43 by 251 gives 1.77 ms of thread time per visible reply. The service interval of 10.236 ms covers elapsed time and has a different population of requests. Subtracting the two means cannot isolate scheduler wait.

The desktop interval took 23.975 ms per reply against 22.788 and 22.533 in the two controls. We can see a cost in this run. We cannot assign that cost to migration, GPU execution or delayed wakeup from these totals alone. The energy estimate falls between the controls. Claiming a saving by using only the first control would ignore the lower estimate at the end.

## What ships and how to verify it

Commit 3add5a0 exposes the optional setting. The service transitions were tested again on generation 48 with the updated browser. The generation 47 rates above belong to the earlier browser. A later experiment reached about 50 replies per second with the entire browser eligible and local page installation enabled. That experiment left the three desktop services out of the secondary set. Selecting Desktop does not reproduce that configuration.

In the F12-SMP-SERVICES ticket, read `sources/roadmap.md` for the dependency order and linked readings. Run `scripts/01-modes.py` with Python and the laptop address from a clean boot. It checks eight reads and transitions, including switching directly between modes. The headless page test in `scripts/02-ui.js` exercises the controls. The measured inputs are in `notes/hw-runs/2026-12-28-smp-{workers,desktop,workers2}.txt`. Compare `sources/distribution.txt` with each frame summary.

As an exercise, take request 95583 on surface 1026 from the Sleep sample in sources/desktop-cpu.txt and identify the missing timestamps needed to explain when it could resume. Record when its message becomes available, when the receiving thread becomes runnable, when it first executes, and when the reply is delivered. Associate those times with the same request identifier. This would separate waiting for a runnable thread from waiting for GPU completion. Until that distinction is measured, the strongest reason to select desktop sharing is the observed reduction in CPU0 drawing work.
