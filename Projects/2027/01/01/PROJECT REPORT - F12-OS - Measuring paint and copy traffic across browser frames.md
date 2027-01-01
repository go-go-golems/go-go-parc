---
title: Measuring paint and copy traffic across browser frames
tags: [project, f12-os, compositor, browser, profiling]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: cbcbe7d9ab2b89c405089c9e017c527862421541
ticket: F12-SKIA-BROWSER
---

# Measuring paint and copy traffic across browser frames

Consider a retry that the Classic desktop code permits. The browser chooses a published image revision to include in an overview. Draw reserves an output slot, creating a rendering job. Before Draw obtains the input, a newer revision becomes visible. The kernel's Surface service checks the requested revision against the current one and refuses the import. Draw cancels the reservation. The browser can then copy the current image into temporary storage and request a second reservation for the same frame.

In this example one visible update involves two jobs. Counting only the final display update conceals the first attempt. The example describes a possible execution. Identifying its frequency on the laptop requires a recording that connects both jobs to their frame.

This report describes the instrumentation added for B1 of the Glimmung browser project. It connects the user-space compositor, the kernel's Surface service and the host trace reader. It also describes a check of paint accounting in two actual Blink programs. The next experiment will change where the browser paints. The measurements here establish what can be checked before making that change.

For the storage and permission model, see [[PROJECT REPORT - F12-OS - Controlling CPU writers and GPU readers for a desktop frame]].

## Image production and consumption

Glimmung uses two programs built with Blink. Browser draws the local desktop and its HTML applications. Page handles Internet documents in a separate process. Both exercise [the main paint loop](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/user/browser/main.cc). The local browser also constructs Classic's overview, where a single output contains reduced images of several programs.

Three operations matter when an overview changes.

1. Blink reports the rectangles that it painted. These are logical regions of the destination.
2. The [Classic executor](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/user/browser/scene_executor.h) prepares inputs. A supported opaque image can be referenced by its published identity. Some content has to be copied into a packed buffer, or uploaded into the texture used for the drawing.
3. [Draw](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/js/services/draw/service.js) reserves an output and asks [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/kernel/surface/surface.c) for the inputs. The grant and the exact published contents still have to match when Surface admits the job.

A direct input can coexist with uploaded HTML around it. A description such as “this frame is zero-copy” would require a definition of the boundary being measured. For example, avoiding a copy of the contents of a video window says nothing about the cost of preparing the surrounding HTML or updating the final display image.

## What the original recordings establish

The [baseline script](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/01-input-paths.py) replays six saved recordings. It matches display receipts with Classic's list of expected input images. Each frame of interest has two sources. The old events described which surface and revision were read, while the cancellation event described an output job. The script inferred the connection from their order in these particular recordings.

| Recording family | Matched frames | Direct pattern | Cancel then stage | Unresolved |
| --- | ---: | ---: | ---: | ---: |
| cd-c | 97 | 89 | 5 | 3 |
| ef-strip28 | 98 | 66 | 30 | 2 |

In the [recorded output](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/input-paths.txt), the second family contains 30 cancellation patterns across three recordings. That observation motivates the instrumentation. The recordings do not specify the rejection branch. They cannot establish why the frequencies differ, or which implementation would consume less energy. The five unresolved frames also illustrate the limit of reconstructing causality from event order.

## Frame identity and drawing identity

A **serial** identifies a Classic frame attempt in one browser lifetime. A **job** identifies a write reservation created by Surface. An **allocation** identifies the current backing storage of a surface. A **revision** identifies a published version of the content. These values have different lifetimes. In particular, two jobs may write the same allocation in succession.

[Classic](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/user/browser/scene.h) now reserves its serial before execution. A serial may therefore have no eventual presentation. The executor carries the serial through a deferred Draw reply and any staging retry. It supplies the value to the sampling request and to the drawing request. The [driver](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/js/drivers/graphics.js) passes this diagnostic label separately from the request number that authorizes publication.

The [Surface handlers](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/kernel/surface/rpc.c) associate a successful output reservation with the kernel-assigned job. Staging happens before that reservation, so its event refers directly to the serial. A refusal of the output has the same constraint. No job exists yet.

| Event in [owners.h](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/kernel/owners.h) | First value | Second value |
| --- | --- | --- |
| `T_FRAME_JOB` | Job | Frame serial |
| `T_JOB_READ` | Job | Imported revision |
| `T_FRAME_STAGE` | Frame serial | Sampled revision |
| `T_JOB_FLUSH` | Job | Bytes in the requested flush range |
| `T_REJECT_READ` | Job | Reason at input validation or mapping |
| `T_REJECT_WRITE` | Frame serial | Refused output handle |

The existing start and finish events carry the job and output allocation. A change of allocation between these events is inconsistent. The [host reader](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/host/displaysync.py) checks for that case, rejects a capture reporting lost events and counts unmatched events at capture boundaries. It treats a trace as one Classic browser lifetime. A capture spanning a restart would also need a producer generation to disambiguate reused serials.

### Worked trace with overlapping jobs

The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/host/framejobtest.py) deliberately interleaves two frames. It is a constructed test of the reader. The numbers below are test identifiers.

```text
Frame 7    Job 41    Reserve allocation 10
Frame 8    Job 42    Reserve allocation 11 and read revision 63
Frame 7    Job 41    Read revision 60
Frame 7    Job 41    Import rejected, job cancelled
Frame 7              Stage revision 60
Frame 8    Job 42    Flush 4096 bytes
Frame 7              Stage revision 62
Frame 7    Job 43    Start replacement job
Frame 8    Job 42    Finish
Frame 7    Job 43    Finish
```

Grouping reads by the next completed job would place the staged images in frame 8. The job number instead locates the direct import of revision 63 and its flush in job 42. The two staging events belong to frame 7, even though its replacement job starts later.

The [linked Surface test](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/host/surfacetest.c) checks the producing side of this scheme. It supplies a stale revision in the final input and verifies that no import occurred. In a separate experiment it fails the second mapping after the first succeeded. The refusal reasons distinguish these cases. The latter test also verifies release of the first mapping. The job and reason are recorded before the service returns its ordinary error to the caller.

## Byte accounting

[Traffic](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/user/browser/traffic.h) holds cumulative totals on the main browser thread. The service statistics call and the Classic submission path each retain their own prior values. Taking a statistics reading during an in-flight frame cannot reset the frame's counters.

| Field under `traffic` | Meaning and limit |
| --- | --- |
| `paintBytes` | Four times the area of each reported Blink rectangle, including ahead painting. Repeated or overlapping regions contribute for each report. |
| `repairBytes` | Bytes explicitly copied by [Bring](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/user/browser/glimmung.cc) from the retained page to an older slot. A repaint incorporated into Blink's damage remains part of paint. |
| `stagedBytes` | Browser copies into packed scene inputs, plus extra repacking reported by the profiled Viz path. Kernel flattening is a separate operation. |
| `uploadBytes` | Bytes in the CPU's vector stores to texture storage. A partial final vector can include row padding. |

The Classic interval ends when a new show request is submitted. It can include work from an earlier unsuccessful attempt. The first interval includes work since startup. The existing fields on a particular drawing describe that attempt. The traffic object reports the interval across attempts. A flush range is recorded separately. A request to flush a page does not imply that an entire page of dirty bytes reached DRAM.

These are logical quantities. A renderer may touch one pixel several times during a single paint. Caches can absorb writes. Even precise rectangle and upload counts therefore cannot establish memory bus traffic or watts.

## Browser experiment

The [test script](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/05-accounting.mjs) starts a loopback server, loads a small document and changes the background from red to blue. A width of 321 pixels leaves a partial group of four pixels. The Linux browser uses packed rows in this test. The experiment checks the logical paint count. It does not exercise the Intel upload path.

| Reading | Browser pixels | Page pixels | Paint bytes in each program |
| --- | ---: | ---: | ---: |
| Initial interval | 128,400 | 128,400 | 513,600 |
| Background change | 64,200 | 64,200 | 256,800 |
| Immediate reread | 0 | 0 | 0 |

The initial count corresponds to twice the viewport area. For the controlled change, `321 × 200 × 4 = 256,800`. The [observed values](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/real-blink.txt) agree with that calculation. Both programs returned zero on the immediate reread. The interval test in [traffictest.cc](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/book/kern/devloop/host/traffictest.cc) separately verifies that a frame and a service reading can overlap.

## Reproduction and limitations

Run from the Glimmung repository root on the configured build setup. The browser linking step requires the existing Chromium engine on the build host.

```sh
ticket=$(echo ttmp/2027/01/01/F12-SKIA-BROWSER--*)
bash "$ticket/scripts/02-job.sh"
bash "$ticket/scripts/03-browsers.sh"
bash "$ticket/scripts/05-accounting.sh"
bash "$ticket/scripts/04-guest.sh"
```

As a short exercise, move the flush event earlier in the fixture while keeping it between the start and finish of job 42. The assertions should still pass. Then change the job number of the flush to 43. The assertion on the byte count for job 42 should fail.

The first [host run](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/trace.txt) failed when a test expected a positional Boolean after Draw had switched to named options. The corrected fixture checks the actual restriction flag and the forwarded serial. The [initial browser link](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/browser-build.txt) could not find the default engine. Using the previously compiled `f12-build/browser-main` engine produced [all four binaries](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/browser-main.txt). The static linker warned about runtime dependencies of glibc routines in third-party objects. The two Linux trials cover the specific local page used here.

The [guest run](https://github.com/wesen/2026-12-24--f12-os/blob/cbcbe7d9ab2b89c405089c9e017c527862421541/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/guest-trace.txt) passed 35 render checks. These exercise the graphics stack in QEMU. The browser byte readings came from the Linux binaries, and the interleaved trace came from the host fixture. A complete new Classic capture on the physical laptop remains outstanding. It should identify how frequently each refusal occurs and how much browser staging remains after a change to the destination layout.

The next correctness test is a rotating set of browser destinations. Give each slot a distinct initial pattern, change only a small label and skip one displayed revision. Compare the resulting visible pixels with a complete paint. Measure the bytes required to repair the chosen slot separately from the newly damaged region. This checks both correctness and the specific copy the new design is intended to eliminate.
