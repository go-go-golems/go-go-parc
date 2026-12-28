---
title: "F12-OS - How a drawing service learns that the GPU has finished"
aliases: [F12-ASYNC-GPU]
tags: [project, glimmung, graphics, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a drawing service learns that the GPU has finished

In one experiment on a Framework Laptop 12, clearing a small picture took the graphics processor 47.39 microseconds on average. The operating system learned of completion after 243.76 microseconds. The program waiting for its answer measured 518.27 microseconds. Which value should a driver engineer try to reduce?

A driver engineer studying completion checks should start with the 243.76 microsecond observation interval. A program waiting to use its picture cares about the full 518.27 microseconds. That elapsed time includes intervals when CPU0 might be doing unrelated work. We also need a fourth measurement if our goal is to save processor time. We need to count the time CPU0 actually spends executing the driver.

Glimmung is our operating system on this laptop. In generation 43 we changed how ordinary drawing requests wait. The main processor, CPU0, can leave the submission call after handing over the work. A later kernel pass checks the device. Callers waiting for a reply can check published software state without repeatedly asking the device. We verified the returned pictures and measured the delay this introduces into observation. The experiment leaves the effect on energy open.

## A picture must stay owned until the last write

A browser window needs a new picture. The browser asks a separate program, the drawing service, to draw into one of its available images. The service prepares commands in memory the graphics processor can read. A group of commands submitted together is called a batch. The GPU has several units called engines. The render engine executes this batch.

Two independent events matter to the caller.

- **Submission** assigns the batch a request number. Work can still be queued behind another client.
- **Retirement** records a terminal outcome. Success permits the image to be used. A stopped request also needs a reply, even though its output may be incomplete.

The JavaScript driver keeps the command buffer reserved while the operation is pending. The drawing service retains the destination and waits to reply. Their promises already expressed the required ordering. The implementation below those promises determined whether CPU0 was occupied.

```text
Drawing service          Kernel                         Render engine
build batch
submit ---------------> validate memory and limits
                         queue request
                         begin when available --------> read commands
receive serial <------- return request number              |
ask for result -------> keep pending message               | write pixels
                         other work or rest                 |
                         inspect completion word <------ write engine marker
                         verify queue and context
                         record outcome
receive report <------- answer pending message
check outcome
release list
```

The drawing program can start waiting before the engine begins. The engine can also finish before the program asks. A stored result covers either order. The kernel keeps a place for each client on each engine, and the ordinary driver allows one outstanding list per engine for that client. It waits to reuse that place and command memory. The diagram shows an immediately scheduled batch.

Two counters identify different stages. The kernel assigns a request serial while queuing the list. When the engine starts the work, the driver uses a separate engine sequence number in the completion word. The kernel checks this marker and the remaining hardware conditions before retiring the associated request. Queue order can differ from execution order.

## Where the processor used to wait

The batch accepts two timing options. The execution budget, `ms`, limits how long the engine may work after starting. The initial wait budget, `us`, lets the processor check repeatedly inside submission if the work starts immediately. The earlier sketch path passed `{ms: 200, us: 2000}`, permitting a 2 ms initial wait. This repeated checking inside one call is busy waiting. A short list might finish before submission even returned.

The earlier Room experiment in Noise, our music application, already set that second value to zero. The result is discussed in [[PROJECT REPORT - F12-OS - Why the main processor stayed awake while the GPU drew Room]]. The new default extends that policy to ordinary batches and removes the explicit waits for sketches, film conversion and shader work. Clients can still request an initial wait explicitly. The driver's execution limits and film scheduling deadline remain separate.

There was a second reason to inspect the code. Glimmung delivers a request to a named kernel operation as a message. An operation that cannot yet answer returns an internal WAIT result. The kernel saves the caller's message until another pass. The old path from that pass to a device read was short.

```text
names_turn -> g_done -> graphics_over -> graphics_done
                                    -> settled -> fresh(completion word)
```

The graphics scheduler could independently inspect that same word. Even a client requesting zero initial wait could therefore contribute repeated device reads. The source establishes the possibility. We did not count those reads on the laptop.

## One schedule for ordinary checks

The pending message now stores two numbers identifying the engine and the request. Each pass first handles a caller that has gone away. For a live caller, a software check looks up the request's published state. If it is still pending and the caller's wait has time left, the kernel skips the call. A timed-out wait can still receive a progress report. Explicit progress probes and recovery retain the ability to inspect the device.

The graphics code uses an existing policy that once governed how long the idle kernel could sleep. The same policy now spaces routine checks on an active processor. Let *a* be the elapsed time from engine submission to the last unsuccessful check. Initially the submission time itself supplies that starting point.

```text
interval = max(200 microseconds, a / 16)
next check = last unsuccessful check + interval
```

After an unsuccessful check at age 8 ms, one sixteenth is 500 microseconds. If networking wakes the kernel at age 8.2 ms, the appointment stays at 8.5 ms. A fresh interval starting at each unrelated wakeup could keep moving that time forward. The execution timeout remains an independent reason to inspect the engine sooner.

The device writes a completion word. The driver verifies its value, checks that the hardware queue emptied and examines the saved position in the command stream. There is an existing allowance for a delayed position update. Once the completion word appears, the remaining checks can proceed without waiting a full new ordinary interval. The kernel continues to own address translation, timeouts and reset. A client exiting while an engine might still write requires the existing cleanup and memory protection rules.

### The last request has no successor

In the kernel's main loop, pending messages can be processed before the graphics turn. Suppose a message sees an unfinished list. Later in that same pass the graphics turn retires it. If nothing is queued behind the list, no new work starts. A loop counting only newly started work might now rest despite having a reply to send.

The graphics turn therefore reports the transition from busy to idle as progress. The loop gets another opportunity to answer the message. Starting a successor also counts as progress. This is a software notification through the pending request. Glimmung still checks device memory on a schedule. It has no new GPU completion interrupt.

## Testing both the ordering and the time

The host test uses simulated graphics hardware and a virtual clock. It submits one list and asks for the next check. Advancing the clock a quarter of the 200 microsecond minimum and running the graphics turn must leave the appointment unchanged. Much later, inspecting the pending request must still see the old software state until the graphics turn publishes completion. That turn must indicate progress and the following deadline query must find no outstanding work.

Two groups initially failed because the old test measured 200 microseconds from the deadline query. The new code measures from inside submission. We bracket the expected appointment between the clock readings before and after submission, each advanced by 200 microseconds. All 440 host checks passed, including the existing reset and queue cases.

On the laptop we used two commands that clear a 64 by 64 picture to different colours. The first two renders supplied reference images. We alternated colours for the remaining 240 submissions, reading back the picture after every reply. A stale image from the previous request would have the wrong colour. All 983,040 pixel comparisons agreed. Each report indicated completion and adjacent request numbers differed. This test checks the timing of access relative to the two references. An error shared by a reference and its measured drawings could remain undetected.

Two reference renders precede the measurements. This accounts for the first block ending at request 62 after 60 measured clears. The log records only the last serial of each block. Every block below contains 60 commands issued back to back. Times are means in microseconds. The two outside blocks request the old 2 ms initial wait budget. The two middle blocks use the new default. All blocks use the same generation 43 kernel.

| Initial wait | Last serial | GPU execution | Kernel observation | Caller elapsed |
|---|---:|---:|---:|---:|
| Up to 2 ms | 62 | 46.82 | 108.02 | 1169.00 |
| None | 122 | 47.39 | 243.76 | 518.27 |
| None | 182 | 47.34 | 276.91 | 537.22 |
| Up to 2 ms | 242 | 46.78 | 107.92 | 365.05 |

The GPU measures the span between device timestamps. The kernel measures from handing over the list to first observing its completion word. The caller times the JavaScript batch call through its resolved promise. Readback follows outside that interval.

For the first deferred block the kernel interval exceeds device execution by 196.37 microseconds. That difference includes both start delay and the wait to observe completion. The caller interval adds another 274.51 microseconds beyond the kernel interval. That includes work on either side, such as preparing commands, delivery and scheduling. Neither subtraction isolates CPU time.

Pooling the blocks, deferred observation took 260.34 microseconds against 107.97 with an explicit initial wait. Caller elapsed time averaged 527.75 versus 767.03 microseconds. The apparent caller advantage is smaller than the variation between the two control blocks and below the project's 1 ms investigation threshold. **A speedup remains unproven.** The virtual clock test establishes when ordinary checks become due. The readbacks establish that each measured reply let its caller read the expected pixels.

In a separate integrated Noise playback window the browser recorded 240 visible replies in about 6.15 seconds. The drawing failure counter stayed at zero. The sound stream's missed-frame count stayed at 67, so there were no additional misses during the interval. This run included concurrent changes to browser placement and desktop composition. It checks integration and cannot attribute a rate change to this driver.

## What to inspect next

The most useful next measurement would pair CPU0 execution accounting with the same repeated list workload. That would help decide whether the current interval is worth changing. Measuring power would require a separate run over a suitable observation window. More buffers per client would also require the service to track ownership of each image until its particular list retired.

## Reproducing the checks

The changes are in F12-OS commits `d0bc223` and `fae955d`. Commit `4932e48` records the hardware run and adds the exercise in section 23.7. Under `book/kern/devloop`, start with `js/drivers/graphics.js` at `handed`, then `kernel/names.c` at `g_done` and `kernel/graphics.c` at `check_at`, `settled` and `graphics_turn`. Read `host/graphicstest.c` at `looked_at` for the virtual clock test.

The ticket directory is `ttmp/2026/12/28/F12-ASYNC-GPU--separate-gpu-submission-from-asynchronous-completion`. Run its `scripts/02-host.sh` from the repository root. Its `scripts/01-live.py` takes the laptop host address. The original measurements are in `notes/hw-runs/2026-12-28-async-gpu.txt` and the sleep interval of `notes/hw-runs/2026-12-28-frame-ownership-all.txt`.
