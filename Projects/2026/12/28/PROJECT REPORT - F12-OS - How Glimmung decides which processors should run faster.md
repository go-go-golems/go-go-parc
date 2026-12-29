---
title: "F12-OS - How Glimmung decides which processors should run faster"
aliases: [F12-POWER-POLICY]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How Glimmung decides which processors should run faster

A browser thread asks for a higher execution speed. By the time the request reaches the operating system, the browser may have moved to another logical processor. A drawing service may also be preparing its image on the first processor. Which processor should change its request?

In generation 59 of Glimmung, the operating system for the Framework Laptop 12, we used the scheduler's current selection of workers. A JavaScript service combined simultaneous requirements, applied a preference on the participating processors and restored their previous requests on release. In Noise, a synthesizer with an animated Room, the two adjacent windows in this run showed a change from 56.22 to 59.23 visible pictures per second. Package power increased from 14.41 to 18.44 W. The higher setting has a measurable cost, so its duration matters.

## What a workload can ask for

The previous project, [[F12-HWP]], introduced Intel hardware-controlled performance states. Each logical processor has a request containing an allowed range and a byte called Energy Performance Preference, or EPP. Hardware chooses an operating point. A smaller EPP favors performance. A processor constrained by power or temperature can still deliver less performance than software requested.

The Glimmung bench exposes the privileged request through `bench.hwp`. A program using that interface directly would have to know which logical processors participate, which requests were already in effect and when to restore them. If two programs saved and restored the same field independently, the final value would depend on their completion order.

Consider two overlapping requests on CPU0. The starting preference is 128. Animation requests 128. Rendering requests 64. Animation then ends while rendering continues. If the animation caller restored its own saved 128, it would override rendering. The appropriate value at that point is still 64. This example is the one we ran on the laptop.

## One place to combine temporary requests

The existing heat service in `book/kern/devloop/js/services/heat/service.js` already responds to charger and thermal conditions. It asks the kernel to enforce package power limits. We added a separate performance method to this service. A client declares a work class and the number of milliseconds it expects to need that class.

```js
await services.heat.performance({work: "animation", ms: 6000})
await services.heat.performance({work: "render", ms: 1000})
await services.heat.performance({work: "animation", ms: 0})
```

The last request withdraws animation. A zero duration has a useful meaning even for a class with a future expiry. The caller can finish early. An inspection without arguments returns the current classes, the selected preference and the target processor indices.

| Class | EPP | Intended work |
|---|---:|---|
| background | 255 | Computation that may take substantially longer |
| animation | 128 | Routine animation |
| render | 64 | A request for faster rendering |
| audio or interactive | 0 | A temporary preference for fast completion |

These choices came from the measured range of [[F12-HWP]]. At EPP 255 the active synthesizer recorded 5,719 missed sound frames and 18.51 pictures per second. A background request alone applies that preference to CPU0 and every selected worker, so it can slow kernel and service work too. The background class therefore requires explicit use. It affects the shared pool, including unrelated work that runs there. Callers cooperate through these system modes. Two clients using the same class replace its expiry. The implementation does not track an independent lifetime for each client.

## The scheduler supplies the set

CPU0 runs central kernel and service work. When placement is enabled, the scheduler can send eligible threads to other processors. The queue on a worker is called a seat in this API. The selected flag is named `used`. A selected worker can have an empty queue at the instant we inspect it. CPU3 could be waiting for the next geometry packet between pictures. Sampling only the processors executing at that instant would miss the next dispatch.

The service leaves scheduling rules unchanged. Each time it reconciles the requirements, it asks the scheduler which workers are selected. It adds CPU0, then processes the difference between the old and new sets.

```text
remove requirements whose expiry has passed
choose the smallest preference among those left
if any remain, target CPU0 and the selected workers
otherwise the target set is empty

for each released CPU:
    restore its saved preference and ceiling
for each newly selected CPU:
    remember its current preference and ceiling
for each selected CPU:
    apply a changed preference with its existing ceiling
```

Saving the ceiling matters because an earlier experiment may have limited just one worker to a lower maximum performance level. An application can ask for a preference without taking ownership of the maximum. For example, CPU2 can keep its ceiling of 40 while its preference changes from 128 to 64. A worker leaving the pool recovers its original pair. If it later returns, the service captures the then-current pair, including any change made while it was outside the pool.

A processor parked between jobs can have a pending hardware readback. The service compares the preference already published by the kernel with the desired preference. Repeating the same request while waiting for a local write would add work without making that processor run any sooner.

## Expiration after the caller stops

An explicit request triggers immediate reconciliation. The service also checks for outstanding work every 200 ms using the existing service timer mechanism. A class whose deadline passes between checks can remain effective until the next service turn. A request ending just after a check can remain for nearly 200 ms plus scheduling delay. The timer is a way to remove abandoned requests during ordinary operation. It does not guarantee immediate restoration if the service itself fails.

In the single-processor test the host issued the three calls above. It then read the HWP request directly. CPU0 reported 64. Two seconds later the host read the kernel again before asking the service for its state. CPU0 reported 128. That ordering matters because asking the service would itself reconcile expired work. The direct read demonstrated that restoration occurred independently of a later query. It did not measure the precise expiration delay.

## What happened with three processors

We enabled the GPU in Noise, allowed the browser to use two large logical processors and played the Sleep preset for each measurement. The first interval recorded 342 new missed audio frames. The following three six-second windows had no additional audio misses or drawing failures. The display flagged each visible reply. We divided the increase in those replies by elapsed page time.

| Warm window | EPP on CPUs 0, 2, 3 | Pictures/s | Package W | mJ per picture |
|---|---:|---:|---:|---:|
| Before | 128 | 56.22 | 14.41 | 258.1 |
| Render | 64 | 59.23 | 18.44 | 313.3 |
| After | 128 | 57.50 | 14.43 | 252.9 |

The package energy readings enclose the separate page timing interval. Divide the energy delta by the number of visible pictures to reproduce mJ per picture. Dividing watts by page rate instead uses a slightly shorter interval. The host checked the local readback of all three processors. The package limits remained 15 W sustained and 40 W peak. The short window can exceed the longer power average. Each row is a single measurement. It illustrates how the request changes observable performance under this workload. It cannot establish a universal cost for rendering.

The immediate lesson is that the service can deliver and release a temporary preference. Whether the application needs it is a separate question. A controller can use the display's presentation history and the sound stream's missed frames to request faster execution only during pressure. That is the subject of [[F12-DEADLINE-ENERGY]].

## Check the release rule

Implementation commit `03d373e` and measurement commit `e225339` are in F12-OS. The F12-POWER-POLICY ticket holds the host test, live runner and summary. Compare the files ending in `power-policy-probe.txt` and `power-policy-expiry.txt` in `notes/hw-runs`. In the second one, read the first object before the list of active classes. Its readback is 2147498497. Shift that value right by 24 bits without sign extension. The result is 128. That confirms the recorded preference. Delivered MHz still requires the active cycle counters.
