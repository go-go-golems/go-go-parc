---
title: Replaying compositor decisions on the Framework Laptop 12
tags: [project, f12-os, graphics, compositor, testing]
status: active
type: project
created: 2026-12-31
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 3e978b7b6539d0180c97f7ff1c08dd0ddc9d8e65
ticket: F12-COMPOSITOR-CORE
---

# Replaying compositor decisions on the Framework Laptop 12

Glimmung is an operating system for the Framework Laptop 12. Its Classic desktop can show a large animated preview and two smaller live windows. If an application supplies two pictures in quick succession, a compositor has to decide which picture to use. If the same application appears twice, both placements should show the same version. A test of these decisions should run without a display, a browser or an Intel graphics device.

This report covers phases A and B of F12-COMPOSITOR-CORE. We added observations to the running system, implemented a small C library and compared one of its decisions with the JavaScript service that still controls the desktop. The executable used for offline tests and the native Glimmung service compile the same source.

> [!summary]
> On the laptop, the native service agreed with 550 accepted JavaScript choices. A shorter instrumented interval captured 86 offers. Each of two independent runs reproduced the saved answers byte for byte. Each recorded offer contained just one candidate. The evidence for choosing between competing submissions comes from 540 generated host cases, including ties and counter wrap.

## Scope of the decision

An application supplies images through a **surface**, a set of reusable buffers. The application can write into one buffer while a previous image is in use. A buffer position is a **slot**. A picture submitted from that slot receives an **order**, a number assigned by the kernel across all surfaces. When that picture becomes the current image, its order identifies the **revision** that readers can request.

A **placement** specifies where to draw one image. A window and its thumbnail can share a revision while occupying different rectangles. The desktop has its own destination buffers. Each completed desktop picture has a serial number, which is also its output label.

```text
Pattern and Shaders → Surface → current source revisions
                        ↕
                 JS compositor → native observer

Browser layout + source revisions → Draw → desktop destination
                                                ↓
                                  Surface → display controller
```

The existing kernel decides which pending submissions qualify for consideration. It freezes that list and gives the JavaScript compositor an **offer** containing a surface number, a token and candidate orders. The token identifies this particular request. The compositor chooses an order. Surface checks that the answer still belongs to the outstanding offer and that the order is a member of the list. If the deadline expires, the kernel can select a picture itself.

This division defines the experiment. Replaying an offer tests the ranking rule conditional on the candidates the kernel admitted. It cannot show how a new eligibility rule would change that list. The [Surface implementation](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/kernel/surface.c) still implements admission, deadlines and promotion.

## Separating the observer from the display owner

A second program must be able to disagree without changing what the user sees. We kept the existing service registered as `compositor`. The native service registers separately as `compshadow`. The kernel continues to recognize the built-in compositor as the only service allowed to request and answer offers.

```text
Surface                 JavaScript compositor         Native observer
   |--- token + orders --------->|                           |
   |<-- token + chosen order ----|                           |
   |--- accepted --------------->|                           |
   |                             |--- candidate orders ----->|
   |                             |<-- independent choice ----|
   |                             |    compare locally         |
```

The [JavaScript service](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/js/services/compositor/service.js) sends the candidate list after acceptance. The native observer returns only an order. JavaScript compares it with its accepted answer, keeps the counters and never forwards the second answer to Surface. The native process receives neither the JavaScript answer nor a grant to read image memory. It checks the sender and accepts up to eight orders, the existing number of pending turns per surface. Its [entry point](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/user/compshadow/main.c) uses Glimmung's ordinary C service dispatch and argument reader.

Waiting for a comparison before taking the next offer would change the scheduling path under study. The observer therefore has at most one request in flight. A new offer arriving while that request is outstanding increments a skipped-comparison counter. In the [delayed reply test](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/host/compositortest.mjs), all three live decisions completed before the observer returned a deliberately wrong answer. The counters reported two skipped comparisons and one disagreement.

An asynchronous comparison still costs CPU time and messages. We disabled it after the run. This experiment supplies no estimate of the speedup from replacing the JavaScript service.

## Reconstructing output 1255

Pattern paints a window with the CPU. Shaders draws a second window on the GPU. Classic displayed Pattern twice, once as the large preview and once as a thumbnail. The browser combined both sources into one output. Each composite has a serial identifying the desktop picture independently of source orders.

Here is one line from the [recorded replay inputs](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/sources/pair.events).

```text
86865982920712 O 771 3559 1 3560
```

The first number is boot time in nanoseconds. The letter O introduces an offer. Surface 771 received token 3559 with one candidate, order 3560. The expected action is stored separately as `771 3559 3560`. In the first two offers in the file the token and the order happen to agree. This third offer detects an implementation that returns the token by mistake.

The accepted revision of Shaders became one input of output 1255. The other came from Pattern. The [raw recording](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/notes/hw-runs/2026-12-31-core-pair.json) identifies both.

| Producer | Surface | Storage allocation | Revision | Slot |
|---|---:|---:|---:|---:|
| Pattern | 1026 | 1284 | 3559 | 0 |
| Shaders | 771 | 771 | 3560 | 0 |

The browser recorded this row. The first three fields are the output serial, output surface and destination slot. The nested pairs are the two surface and revision identifiers. The remaining fields contain timing information and the previous live serial.

```json
[1255, 1538, 0, 9395, 6912, 1254, [[1026, 3559], [771, 3560]], 9642]
```

The output submission has its own request number, 94280. The kernel records that number with label 1255 at submission and with the target frame at the flip. This connects the browser row to the display observations below.

Both images used slot zero because slot indices are local to each surface. Pattern’s surface 1026 used allocation 1284. Glimmung can exchange backing storage, so a stable surface name alone cannot identify the memory a reader expects. The drawing service must hold the correct image while its GPU commands can still read it.

The following times use the acceptance of Pattern revision 3559 as the origin. They are rounded from the boot clock. The final column explains the evidence supplied by each event.

| Elapsed ms | Event | Meaning |
|---:|---|---|
| 0.000 | Pattern submission | Surface accepted order 3559 |
| 1.146 | Shaders submission | Surface accepted order 3560 |
| 3.812 | Shaders promotion | Revision 3560 became current |
| 13.388 | Pattern promotion | Revision 3559 became current |
| 18.460 | First direct reservation | Draw obtained Pattern 3559 |
| 18.503 | Second direct reservation | Draw obtained Shaders 3560 |
| 31.208 | Combined submission | Request 94280 carried output label 1255 |
| 33.225 | Flip association | The target hardware frame was 5211948 |
| 46.531 | Counter observation | The hardware frame counter read 5211948 |
| 46.531 | Active plane observation | The sampled active buffer carried label 1255 |

The smaller submission order became current later. Each surface has its own eligibility and outstanding work. Sorting all submissions across windows and treating that sequence as display order would give the wrong history.

The target frame, the counter observation and the active label answer different questions. The first records intent. The counter says how far the display has advanced. The label identifies the buffer the internal panel was reading when sampled. The measured refresh period was about 16.666 ms. The counter identifies the current refresh at the timing check. The two trace markers are 460 ns apart. The counter and label are sampled separately, so they cannot establish an atomic association. These observations do not establish when an individual pixel changed brightness. Neither source timestamp includes the producer's earlier computation.

## Interpreting incomplete and cancelled work

The [trace join](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/host/scenejoin.py) uses the kernel's existing per-CPU timeline. It checks event loss, CPU counter restoration, the ordering of publication records, the two imported revisions reported by the browser, and the sampled output label. It preserves the order of events with equal timestamps. The relevant Surface events run on CPU 0.

| Population | Count | Scope |
|---|---:|---|
| Live comparisons | 550 | From enabling comparison before strip setup through collection, with zero skipped or failed calls |
| Timeline events | 1848 | Requested 0.5 s inside the longer comparison, zero lost entries |
| Frozen offers | 86 | Includes source and output surfaces |
| Browser rows | 55 | Browser collection started earlier and ended later |
| Complete output histories | 33 | 27 direct and 6 staged |

The [collection log](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/notes/hw-runs/2026-12-31-core-pair.txt) reports aggregate comparison counters for the longer interval. Candidate counts were saved only in the shorter interval. Of the 55 browser rows, output 1252 was already underway when recording began. Output 1286 was incomplete at the end. The remaining 20 browser rows fell outside the complete kernel interval. Across the matched outputs, three references were to pictures submitted before the recording began. Those pictures can be identified, but their ages cannot be calculated from this capture.

A direct read lets Draw import the source storage. A staged read copies the source into temporary storage first. Counting successful direct reservations alone gave a misleading result. The trace contained six cancelled output jobs. Three had already reserved one input before the renderer switched to staged copies. The join discards those abandoned reservations when attributing reads to an output. Two trailing reads had no label yet when capture stopped, so they contribute to neither route count. One write completed just after recording began. Its start is unavailable, so it cannot supply a duration.

These checks are specific to a stable two-source layout with serialized output construction. A future renderer with several simultaneous output jobs will need explicit job identities on every read. Matching adjacent events would then be ambiguous.

## Retained state and replay without hardware

The [core](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/user/graphics/scene.c) receives events with explicit times. The caller supplies tables for sources, output slots and planned reads. The build compiles the implementation in freestanding mode and checks for unresolved symbols. It requires no browser, GPU register access, allocator or service runtime.

The live observer uses only the offer operation. The [separate scene fixture](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/book/kern/devloop/host/scene.events) exercises the rest. In this model one source can have one pending publication. A bit in a placement mask names a location. Mask 3 sets bits zero and one, meaning that two locations use the same image. Damage identifies locations that must be redrawn.

Both destinations can show both placements. A repair mask records which placements have changed since that destination was last drawn. A destination stays busy until retirement, the event that ends use of a particular output serial. Times below are synthetic. The earliest time is a producer constraint. The deadline is the next time at which the core needs to reconsider a completed image.

1. At time 4, output slot 0 takes revision 16 for both placements. One planned read covers both.
2. Revision 17 arrives with a different allocation and an earliest time of 10. At time 6 a completion names the old allocation 771 instead of the pending allocation 772. The core rejects that completion. At time 7 slot 1 still receives revision 16.
3. The correct completion arrives at time 8. The core reports a deadline of 10. When that time arrives, both destinations accumulate damage for both placements.
4. Destination 0 still holds output serial 202. Slot 1 can draw revision 17. Clearing the repair mask for slot 1 leaves slot 0's mask intact.
5. A retirement naming the wrong serial cannot free slot 0. After the matching retirement, slot 0 receives the accumulated repair at time 13.

A single global damage mask would lose the repair needed by slot 0. This example explains why damage belongs to each physical destination. The test tracks placement bits and intended reads. Enforcing an immutable GPU read across processes remains work for phase C.

The fixture also exercises competing orders across 32-bit wrap. Starting from 4294967295, subtracting that value from zero in unsigned 32-bit arithmetic yields one. The test treats a positive distance below half the counter range as forward. This matches the existing chooser for offers whose orders lie within that range.

The one-pending-image limit applies to the scene fixture. Ranking is a separate operation accepting a complete offer. The [differential test](https://github.com/wesen/2026-12-24--f12-os/blob/3e978b7/book/kern/devloop/host/offercompare.mjs) starts with a known winner, constructs orders at decreasing unsigned distances and rotates the list through every position. It also reverses the order and tries all ties. Five winner values cover ordinary numbers, the signed boundary and unsigned wrap. The three list forms across all rotations of lengths one through eight give 540 cases, including intentional repetitions. The production JavaScript function and the C replay executable each matched the constructed answers.

## Reproduction and next step

The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/index.md) contains the build-host commands, fixture, capture script and separate action file. From the kit directory on a development host with Clang, the smallest standalone test is

```sh
clang -std=c11 -O2 host/compositoreplay.c user/graphics/scene.c -o /tmp/replay
/tmp/replay <host/scene.events | diff -u host/scene.expected -
```

The [capture test](https://github.com/wesen/2026-12-24--f12-os/blob/5ccc1a1/ttmp/2026/12/31/F12-COMPOSITOR-CORE--a-standalone-userspace-compositor-for-glimmung/scripts/03-replay.py) also removes records deliberately. It rejected loss and missing readiness, display feedback, candidate, promotion, slot and read evidence. A trace that lacks one of these facts cannot establish agreement for this workload.

The verified development kernel, generation 23 with CRC 3100935586, was saved to the laptop’s boot card. Comparison is off by default. To observe the comparison while a Classic window is updating, call `await services.compositor.shadow(true)` on the Glimmung bench and then `await services.compositor.shadow(false)` to stop and inspect the counters. The production selection rule remains unchanged.

Phase C will connect a planned read to an enforceable grant. The decisive test will change a source after planning but before Draw acquires the image. The system must either retain the selected revision or build a new snapshot with the correct label. Give each test revision a distinct pixel pattern and compare the rendered region with the pattern for its recorded revision. A matching label attached to the wrong pixels would invalidate the result even if the frame arrived on time.
