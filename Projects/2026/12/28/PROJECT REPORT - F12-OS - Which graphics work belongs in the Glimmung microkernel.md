---
title: "F12-OS - Which graphics work belongs in the Glimmung microkernel"
aliases: ["F12-MICROKERNEL-DESIGN"]
tags: [project, glimmung, architecture, graphics, scheduling]
type: project
status: research
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which graphics work belongs in the Glimmung microkernel?

When the graphics processor draws a picture, why can the first CPU still be awake for 92% of playback? Would moving more code into services let that processor sleep?

We can answer part of the first question with a change to one argument. The second question requires us to follow an image from the code that produces it to the last device that reads it.

Glimmung is our operating system for the Framework Laptop 12. Its microkernel design gives programs called services separate address spaces. Services communicate by messages, a form of interprocess communication (IPC). A processor running privileged kernel code can change mappings and control devices. A service runs in user mode and requests privileged operations through the kernel. We must check the actual permission tests on each call before treating a service boundary as a security boundary. That distinction matters most when a program fails halfway through a hardware operation.

> [!summary]
> Move the choice of **what to show and when** into a compositor service. Keep the power to change GPU address mappings, start privileged execution and recover a stuck device behind a narrow, checked interface.
>
> Preserve the ability to present a completed drawing while its producer is busy. Measure the CPU cost of each handoff before extracting another service.

This is a proposed redesign for the local desktop, a single internal panel and Room’s existing GPU path. The timing experiment ran on the laptop. The service decomposition has yet to be implemented. The development kernel, the browser and the device configuration all matter to the result.

## 1. What did the first processor do?

Noise is the desktop music application. Its Room view draws animated instruments. In GPU test mode the browser computes their outlines. A WebAssembly program built with Compiler Toolkit (CTK) converts the painted areas into triangles. The drawing service prepares commands for the GPU. While Sleep, a piece of music, is playing, sound also has to reach the speakers on time.

A logical processor is one execution context reported by the CPU. C0 is its active state. Our Processors page (js/services/processors/service.js, function one) divides the change in its awake counter by the change in its time counter. That ratio includes programs, interrupts, kernel work and active waiting. The label for the primary processor explicitly includes all programs. A high C0 reading alone cannot locate the work.

There is a reason to investigate CPU0 in particular. In `kernel/spread.c` the first processor runs the kernel’s main work. Other processors can execute application threads. A thread needing a system call or exception handling comes back to the first processor. Two services with independent address spaces can therefore compete for time on precisely the same CPU. Giving them different names and separate heaps does nothing to remove that contention.

### One experiment with a known cause of active waiting

In generation 40, a boot of the development kernel, the drawing service requested an initial wait of up to 2,000 microseconds. When the request becomes current immediately, the kernel calls `settles`. It reads the clock, checks whether the engine has finished and executes a processor pause instruction between checks. The pause keeps the processor in the loop. At 46 such submissions per second, spending the entire requested interval on each would account for about 92 ms of active waiting per second. That is an estimate of the scale. We did not measure time inside this loop directly.

Generation 41 set Room’s initial wait to zero. The kernel already has a function named `graphics_due`. When a running engine still has work, it proposes another check after approximately one sixteenth of elapsed running time, with a minimum interval of 200 microseconds for this calculation. Other work can bring the loop around sooner. Near four milliseconds of elapsed time this expression yields 250 microseconds. The service still awaits a completion report. This is deferred checking, with potential timer wakeups. An interrupt-only completion path would be a different experiment.

The following intervals lasted about six seconds each. The visible rate counts changes reported by the surface. It cannot identify the instant light changed on the panel. The energy column divides processor package energy by visible updates. Package power includes other activity and measures a different quantity from whole-machine battery drain.

| Sleep playback | CPU0 awake | Visible updates/s | Mean interval | Package W | mJ/update |
|---|---:|---:|---:|---:|---:|
| 40, initial wait | 92.13% | 46.11 | 21.69 ms | 18.02 | 394 |
| 40, repeat | 92.22% | 43.57 | 22.95 ms | 15.08 | 349 |
| 41, deferred | 85.38% | 48.99 | 20.41 ms | 18.40 | 379 |
| 41, repeat | 85.91% | 49.49 | 20.20 ms | 15.74 | 321 |

All four intervals recorded zero missed audio frames. The average of the two awake percentages fell by about 6.5 percentage points. The average package watts rose slightly. Fewer active cycles on one processor can coexist with more completed pictures, different processor frequencies and changes in other processors’ work.

Before playback, while the animated Room was silent, C0 changed from 84.08% and 82.17% to 65.05% and 68.88%. In the first pair that is a 19.03 percentage point difference. The first silent run submitted 300 requests over about six seconds. Even using the full initial budget each time would request about 600 ms, or ten percent of one processor. Workload, timing and overlap also changed. In the first deferred silent window the rate dropped to 43.41 updates per second. The two generations ran in sequence, with changing poses and no randomized order. These readings support eliminating the unconditional request for an initial wait in this workload. They do not tell us where the remaining 85% went.

### How to read a timing breakdown

In the first generation 41 playback interval the average service request took 6.898 ms. The service spent 6.455 ms inside its run operation, including 4.198 ms measured on the GPU. Adding these three numbers would count GPU work three times. The service can be descheduled during the run interval. Subtracting GPU time from elapsed time would still include queueing and delayed observation of completion.

The same interval contained 298 drawing requests, 295 visible updates and 659 desktop composition operations. The last count covers the desktop. At 1.719 ms per operation those operations encompassed about 1.13 seconds of elapsed time. That makes composition worth investigating. It does not establish 1.13 seconds of CPU execution or assign all of it to Noise.

The next measurement should record **what CPU0 executed** and **what each frame was waiting for** separately. A service waiting on a GPU can overlap another service executing on the same CPU. Both facts belong in the trace.

For the geometry changes held constant in this comparison, read [[PROJECT REPORT - F12-OS - Why the main processor stayed awake while the GPU drew Room]].

## 2. Follow the last reader of a picture

A surface is an area updated independently of the rest of the desktop. A slot is memory for one picture belonging to that surface. Suppose the previous picture occupies slot 0 and the producer has permission to draw into slot 1. In this example the desktop copies the selected content into a separate display image. Scanout is the display engine reading that image to refresh the panel. A flip switches the image it reads.

```text
Browser            submit slot 1 ───────────── prepare next pose
Draw service           check mesh → issue commands → completion
Kernel messaging                                    request show
Desktop composition                                      read slot 1 → finish copy
Display engine                                                          read display image
```

The completion of rendering establishes that the compositor may read slot 1. Finishing the copy can remove one reader of slot 1. If the compositor still needs the slot to repaint the current picture, it retains a reference. The display image has its own lifetime. If a future display plane reads a surface directly, the surface itself must stay valid for that scanout. A release rule that works in the copy case can corrupt a directly displayed picture.

The current system already separates some of these decisions.

- The desktop specifies where windows belong. `kernel/surface.c` manages the images and can leave out an older update when two are due for the same frame.
- `kernel/console.c` chooses a display image, obtains GPU-drawn regions through `surface_bring`, gathers changed areas, places the pointer and requests a display flip. The flip makes the new display image the source for scanout.
- `kernel/message.c` knows a detail of the Room application. The request contains a surface and slot pair followed by a zero byte and the mesh. The kernel saves the pair. After a successful draw reply it queues a show operation with the same question number, the identifier the caller uses to match a reply to its request. The kernel checks which service took the question before accepting its reply.

This last mechanism removed a dependency on the browser reaching a callback. See [[PROJECT REPORT - F12-OS - How a drawing reaches the display while the browser is still painting]]. Simply moving the second request back to the browser would reintroduce the scheduling delay that prompted the change.

### Which authority does the caller have?

Today the combined call in `kernel/ucall.c` checks that the caller may request both draw.room and surface.show. In `kernel/surface.c`, `surface_lend` lets an owner grant access. For a restricted surface, `surface_enter` checks the owner or designated drawer and maps the surface for the device. In the draw service, `request` checks the requested grant type even on a cached mapping and uses `pictureOf` to select a picture. These checks rely on the drawing service to use the right picture within that surface. A surface mapping alone does not enforce a per-slot write restriction.

### A replacement protocol

Keep the browser’s one outstanding drawing and one replaceable pending pose. Have the compositor grant the drawing service permission to complete a particular submission on a particular slot. A capability here means a reference whose authority is checked by the system. A number chosen by a client does not confer that authority. A generation distinguishes a new use of a slot from a previous use with the same number.

A fence is a completion record for an asynchronous operation. A notification wakes someone to inspect the record. Several completions can share a wakeup if the receiver can determine exactly which operations finished. The proposed protocol uses the existing request and reply mechanism for control and a shared image for data.

```text
acquire      compositor gives producer a writable slot and generation
submit       producer authorizes drawing into that exact slot
complete     draw service publishes the result of the matching GPU job
select       compositor picks a completed image for the next refresh
release      owner grants reuse once all readers have finished
```

The following two sequences describe proposed enforcement.

1. **An ordinary submission.** The trusted owner records the authorized drawer, surface, writable slot and generation. On submission it checks the caller and all four fields, consumes the write grant and binds the resulting job identifier to the slot. If the device mapping spans multiple slots, the drawing service must remain trusted to respect the selection until the mapping or a validated command interface actually limits writes. The compositor can select the result only after the owner records successful completion. It returns the slot after the last reader releases it.
2. **A compositor restart.** The owner revokes the old compositor’s authority and advances its generation before accepting replacement requests. It rejects an old flip request even when the slot number has been reused. A flip already accepted by hardware remains outstanding until confirmed or safely cancelled. The new service receives a snapshot distinguishing writable, submitted and displayed slots.

Begin with a completion message and an authoritative per-slot record. The current message system bounds outstanding questions and can discard old unread events. A disposable event alone cannot be the only evidence that a slot is safe to reuse. A coalesced wakeup should cause the compositor to inspect every outstanding slot. Register the wait and recheck the record before sleeping to cover a completion racing with registration.

The producer must not have permission to declare its own GPU operation complete. On successful device completion, the trusted submission component records the job outcome. The compositor verifies the surface generation and the job association before accepting the slot. A failed job cannot supply a new picture. Keep the last complete image, as the current surface code already does when a producer stops.

[Android’s BufferQueue](https://source.android.com/docs/core/graphics/arch-bq-gralloc) describes the producer and consumer lifetimes. [Linux’s buffer and fence documentation](https://docs.kernel.org/6.13/driver-api/dma-buf.html) separates storage sharing and asynchronous completion. We can adopt those distinctions using Glimmung pages and messages without importing file descriptors or a Unix driver interface.

## 3. Draw the privilege boundary through the driver

The most important constraint appears in the first paragraphs of `kernel/graphics.c` and `kernel/iommu.c`. The input/output memory management unit (IOMMU) can restrict the physical addresses a device reaches. The graphics unit for that purpose is off in this system. A device can access memory independently of instructions running on the CPU. This is direct memory access, or DMA. CPU address-space protection alone cannot constrain it.

The GPU has its own address translation. Glimmung maintains a global table for privileged engine data and a program-specific table for each client’s pool. Unassigned program addresses lead to a sink page. A sink page is a reserved destination shared by otherwise unmapped addresses. The kernel controls the tables and registers and submits unprivileged command lists. That arrangement is the current protection boundary. A driver process with unrestricted authority to rewrite those tables would remain trusted with memory outside its own address space.

The [Linux VFIO description of DMA isolation](https://www.kernel.org/doc/html/latest/driver-api/vfio.html) explains why device assignment depends on hardware topology and remapping. Its hardware assumptions must be checked on the actual device. Here the first service extraction can proceed while the existing privileged mapping code stays intact.

| Responsibility | Proposed owner | Why this boundary |
|---|---|---|
| Scene, paths, animation time | Browser and CTK output | They know which pending poses can be replaced. |
| Packet validation, GPU command construction | Existing draw service | It already has the typed geometry and rendering interface. |
| Layer order, changed regions, frame selection | Compositor service | These operations need image grants and display timing, with no general register access. |
| Queue ordering across GPU clients | Initially the existing selector, later a GPU service if contention warrants it | It already takes a table of candidates and makes a pure choice. |
| GPU mappings, checked submission, interrupt routing, reset and scanout authorization | Narrow privileged component | These operations can affect memory or other clients. |
| Processor dispatch, bounded waits, IPC and accounting | Microkernel | Competing services cannot enforce limits on each other. |

A first compositor can operate on a read-only snapshot of surfaces and produce a validated list of source and destination rectangles. The existing privileged code can execute the copy and flip. This smaller first step measures the scheduling cost of moving the decision, while retaining memory and device authority. It may save very little CPU time if pixel copying dominates. Measure that before moving the copy itself. [Android’s division between SurfaceFlinger and hardware composition](https://source.android.com/docs/core/graphics/surfaceflinger-windowmanager) illustrates how a component choosing layers can negotiate which operations hardware performs.

### What happens when the new service dies?

Suppose the producer exits after submitting slot 1 and before the GPU writes its final pixels. Closing the producer’s mapping prevents new CPU writes. The device may still have outstanding writes. The privileged owner must stop new work for that generation, wait for completion or quiesce the engine, invalidate the device mapping as required, and only then let an allocator give the physical pages to another client. A stale completion must not make a replacement service’s new slot writable.

If the compositor dies, retain the last authorized scanout image and start a new compositor from a fresh ownership snapshot. The restart path must know which hardware operations remain outstanding independently of the dead service’s heap. If reset cannot establish that the device has stopped, keep the affected pages reserved and suspend further submissions on that device. A timeout proves that a reply is late. It cannot prove that DMA has stopped. Exercise both failure points before calling this an improvement in isolation.

## 4. Three resources need separate schedules

### Select by presentation time

A hypothetical 60 Hz display has a 16.67 ms interval. The first deferred playback window averaged 20.41 ms between visible updates. The difference of about 3.75 ms is a target for the mean only. Sustaining 60 Hz also requires meeting individual presentation deadlines. Even a good average could conceal a late response to input.

Work backwards from the next refresh. Estimate the time to compose from recent whole operations, including the delay between waking a compositor and running it. At the latest feasible selection time choose the newest completed picture eligible for that refresh. Keep the last complete one if necessary. An unfinished drawing should never hold up another window.

A first-in, first-out queue is simple, but a producer consistently getting ahead can add a full refresh of age per picture waiting. A pending pose can be replaced. A submitted operation still owns its memory even if the result is no longer desirable. Audio samples carry a time sequence, so the same replacement rule would introduce gaps.

For example, assume the next refresh is at 100 ms and the measured time needed to wake, compose and submit is 3 ms. These are illustrative values. A selection at 97 ms can use a completed update from 96 ms. A newer update completing at 98 ms misses that decision. Waiting for it might delay every surface to the following refresh. The compositor needs a policy for which picture to select and a record of which buffers are still in use. The decision to skip the late picture does not authorize recycling its storage.

### Order GPU commands

Glimmung already has a device scheduler in `kernel/gtturns.c`. Requests waiting at least 100 ms have precedence, oldest first. Otherwise lists with a requested time come first in time order. Other clients take turns. This combines aging, deadline ordering and round robin. The threshold comes from `gtturns.h`. It changes precedence at selection time and cannot bound an earlier list’s duration.

How much CPU time goes into queue handling and interrupt delivery remains unmeasured. Keep that selector while recording queue delay and list length. If long lists block urgent work, try shorter submissions and measure the added setup. A change in CPU priority cannot interrupt an already running GPU list.

Investigate interrupts after confirming reliable signaling of the required event. The privileged handler should acknowledge the device according to its rules, publish the result and wake the waiting service. The service drains the completion records. Compare wakeups and latency with deferred checking. The [seL4 interrupt tutorial](https://docs.sel4.systems/Tutorials/interrupts.html) demonstrates the notification interface. The actual F12 device still requires validation.

### Protect the sound service

The mixer stores samples in a circular buffer. At 48,000 frames per second 480 frames cover ten milliseconds, the scale of the margin in `js/drivers/mixer.js`. The relevant quantity is time until the device consumes the last prepared sample. The margin itself is not a scheduling budget. Subtract production and publication time from the remaining buffered duration to find how long dispatch can wait.

If audio repeatedly waits behind other tasks, begin with a bounded service turn and an explicit wake deadline. For competing periodic jobs study earliest deadline first with a constant bandwidth server. The former chooses the eligible task due soonest. The latter limits how much CPU time a task consumes per period. Admit reservations only after checking capacity including blocking and interrupt work. [Linux’s deadline scheduler](https://docs.kernel.org/6.13/scheduler/sched-deadline.html) illustrates runtime, period and deadline.

A high-priority task can wait for a low-priority server while unrelated tasks run. [seL4 scheduling contexts and passive servers](https://docs.sel4.systems/Tutorials/mcs.html) illustrate how an execution budget can follow a synchronous call. A compositor serving many clients per refresh needs its own accounted budget. Charging the whole desktop to whichever application woke it first would be arbitrary.

## 5. The next experiment sequence

Begin with deferred completion as the baseline. Source paths below start at `book/kern/devloop`.

1. **Attribute CPU0.** At dispatch, GPU submission and completion, composition entry and exit, and flip, record timestamps in preallocated per-processor buffers. Include thread, CPU, surface generation, slot, job and outcome where applicable. Use a common clock. Separate nested interrupt time from interrupted work. Check dropped records and the cost of tracing.
2. **Test decisions in parallel.** Give a compositor service a snapshot of the same inputs used in `kernel/surface.c`. Compare selected slots, order and changed rectangles without presenting a second picture. Exercise a late drawing, two updates for one refresh, an obscured window and a stopped producer. Explain every disagreement.
3. **Transfer selection and completion routing together.** Preserve the original caller’s permissions checked in `kernel/ucall.c`. Have the compositor observe verified results and request a checked flip. Remove the Room-specific operation in `kernel/message.c` after testing with an intentionally busy browser. Measure completion-to-selection delay and age of the displayed pose.
4. **Move expensive work where justified.** If gathering regions occupies CPU0, try a compositor worker on another processor with explicit image grants or an existing GPU copy operation. Freeing the main loop can increase aggregate CPU time and energy.
5. **Prove recovery.** Stop a client before submission, during rendering and after completion. Restart the compositor during a pending flip. Verify that the old picture remains displayable, obsolete results cannot release a new generation and pages remain reserved while a device can access them.

Compare identical recorded poses for pixels and live animation for scheduling, with audio on and off. Alternate build order. Keep display mode, thread placement and window layout constant. Record input-to-visible latency, long gaps, missed deadlines, audio underruns, aggregate CPU time, wakeups, watts and energy per update. The project’s practical thresholds of 1 ms and 0.1 W differ from statistical confidence. A recovery advantage can justify a service extraction even with little performance change.

### Later

- General multicore kernel dispatch needs evidence that returns to CPU0 dominate after extraction.
- Device assignment needs proof of graphics DMA confinement, firmware handoff and reset isolation.
- A general job graph needs another dependency chain beyond drawing followed by display.

## A reading path and a check to try

Start with *[Operating Systems: Three Easy Pieces](https://pages.cs.wisc.edu/~remzi/OSTEP/)* by Remzi and Andrea Arpaci-Dusseau, especially CPU scheduling, condition variables and I/O devices. Explain a missed wakeup before designing the slot protocol. Study seL4 to distinguish notification authority from a budget to execute. Read Android’s graphics architecture alongside Linux’s fence documentation and draw the lifetime of a copied picture and one read directly by a display.

For the mathematics, use Mor Harchol-Balter’s *[Performance Modeling and Design of Computer Systems](https://www.cambridge.org/core/books/performance-modeling-and-design-of-computer-systems/743BEBB137B781EDBAFD807D8F7965DF)* to study queueing, utilization and response time. Compare serving every job with dropping superseded poses. For periodic tasks, use Giorgio Buttazzo’s *[Hard Real-Time Computing Systems](https://link.springer.com/book/10.1007/978-1-4614-0676-1)*. Start with the difference between a task’s execution time and its response time. Then work through the Linux deadline model for recurring tasks. For the audio example above, list all the reasons a ten-millisecond margin might expire even if the mixer itself ran for only one millisecond.

The repository is `/home/manuel/code/wesen/2026-12-24--f12-os`. Read generation 40 at `25141f5`, especially `kernel/spread.c`, `kernel/graphics.c` lines 1–35, 1673–1714 and 2624, `kernel/message.c` lines 273–315, `kernel/console.c` lines 322–360, and `js/drivers/graphics.js` around the call to engines. The experiment changed the initial wait in `js/services/draw/service.js`.

From the repository root, try this comparison.

```sh
study=$(echo ttmp/2026/12/28/F12-ROOM-SUBPATH--*)
for run in spin spin2 deferred deferred2; do
  echo "$run"
  grep -E '^C0 |^seen=|^heard=' "$study/sources/$run.txt"
done
```

The second C0 line and second visible count in each file describe playback. Check `scripts/03-cpu.py` in that ticket and the underlying `notes/hw-runs/2026-12-28-room-subpath-*.txt` intervals. Both deferred playback readings should be below both initial-wait readings. Now try to infer how many milliseconds the compositor spent executing on CPU0. The files cannot answer that question. That missing attribution is the first measurement the redesign needs.
