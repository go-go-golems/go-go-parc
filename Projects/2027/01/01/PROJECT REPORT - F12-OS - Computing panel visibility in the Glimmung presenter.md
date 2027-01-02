---
title: Computing panel visibility in the Glimmung presenter
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: d1e95677bc14de1e13c05172dd3b69eec66bb4fe
ticket: F12-COMPOSITOR-FINAL
---

# Computing panel visibility in the Glimmung presenter

A window can have a valid grant for every pixel in a rectangle while another window covers it completely. The grant determines which memory may enter a composition. Visibility determines which work will contribute to the result. Separating the two lets a user process compute the second answer while the kernel enforces the first.

This article follows a panel job through the Framework Laptop 12 implementation at milestone E of F12-COMPOSITOR-FINAL. It covers the local desktop, its opaque rectangular output layers and the supported upright and rotated panel modes. A producer can have performed much more complicated rendering inside one of those rectangles.

## Ownership of a panel job

A surface owns storage for successive pictures. The front is the slot selected for reading. A placement gives that picture a position and a clip. An epoch identifies a particular layout of those placements. Finally a ticket identifies one temporary right to fill an output. Two tickets can use the same epoch and different front slots.

| Operation | Owner | Result |
|---|---|---|
| Admit sources and constrain child clips | Kernel Surface | Ordered, bounded list of layers |
| Take a short loan of an available output | Kernel Screen | Ticket and a read-only job description |
| Determine visible spans and damage | Native Presenter | Repaired destination, piece count and visible layer mask |
| Check the loan and submit | Kernel Screen | Display request and accepted visibility |
| Use visibility to pace new work | Producers and Compositor | Further requests where needed |

[Surface](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/kernel/surface/surface.c) builds an ordered list in `lay`. A parent may expose child pictures within its own clip. [cover_sources](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/shared/graphics/cover.c) intersects the child's clip with the parent and translates it into panel coordinates. Sending unclipped children would allow a client to use a child placement to escape a restriction imposed by its parent. A hidden region and a forbidden region therefore need different treatment.

The old descriptor carried nested placements. Presenter now receives a [flat descriptor](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/shared/graphics/panel.h) with the admitted layers and source addresses for the duration of the loan. Its x86-64 size falls from 61,280 to 56,608 bytes. Rounding each up to a multiple of 4,096 yields 15 and 14 pages respectively. This reduces the descriptor range by one page. The experiment did not measure the cost of establishing the mapping. It says nothing about how many cache lines the processor reads.

## Visible spans and repair

[Presenter](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/user/graphics/panel.c) divides the output at layer boundaries. Within each band it sweeps left to right, selecting the highest opaque layer at each interval between boundaries. Adjacent intervals with the same source merge within that band. Each band has its own list. A bit in the visibility mask corresponds to a layer index. Suppose two layers cover identical rectangles and the higher layer is number one. The visible runs select layer one, giving the mask `0b10`. If the upper rectangle moves far enough to expose the one below it, the mask becomes `0b11`. An uncovered part of the desktop uses the base, which has no layer bit.

The same geometry answers which portions of a damaged source require copying. Damage is a record of changed pixels. When a destination slot returns after several refreshes it may lack more changes than the last update alone describes. Presenter accumulates all changes owed to each destination slot until that slot is successfully repaired. The [damage bitmaps](SRC/shared/graphics/marks.c) represent the union of those regions, so their size is independent of the number of missed refreshes. Rotation uses a fresh staging area and must populate every row.

For large eligible rectangles Presenter requests an accelerated copy. The request names source indices and rectangles. Surface checks the coordinates against the loan, binds the pinned GPU addresses and submits the protected patch. Moving arbitrary address construction into an application would defeat these checks. A refusal before execution permits CPU repair. Losing the engine during execution requires quarantining a possibly incomplete destination.

## Acceptance and pacing

The [present call](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/user/presenter/main.c) sends the ticket, piece count and visibility mask. [scan_present](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/kernel/screen/scanout.c) checks the presenter identity, outstanding ticket, display generation and mode. A successful submission restricts the mask to the admitted layer count. Surface accepts visibility for its current epoch. Replaying bits from an earlier layout could turn off a different window now occupying the same index.

Before the first accepted report, admitted layers are provisionally eligible. Otherwise a new producer could wait for visibility while Presenter waits for the first picture. In `surface_seen`, the `watch_has` predicate also gives an observed surface a consumer. The panel recording below exercises capture, leaving the pacing of a hidden watched surface unmeasured. The kernel can still compute a protected cover on demand for recording, cursor reads and diagnostics. The simpler alternative of always calculating that cover in both processes would duplicate the common traversal.

A successful submission establishes what software requested. To determine when a particular image became active one must also inspect the live display label. A later stress run found a separate ownership race in which two clients could replace the layer list itself. Validating the returned visibility for that list cannot repair an incorrect list. Milestone F addresses the writers.

## Display measurements

The [rotation experiment](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/26-route.py) changes orientation, causes a repaint and reads the receipt again. On the physical F12 the [trace](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/notes/hw-runs/2027-01-01-cycle56-fe-route.txt) shows the following sequence.

| Panel | Ticket after paint | Route | Cumulative staging copies |
|---|---:|---|---:|
| 1920 × 1200 | 54 | mapped | 0 |
| 1200 × 1920 | 56 | rotation | 2 |
| 1920 × 1200 | 59 | mapped | 3 |

For ticket 56 the cumulative copy time was 1,774,523 ns across two copies. The return to upright began with three copies already counted. The next paint left that count unchanged. This small experiment establishes route selection. It provides too little evidence for a general speed or power claim.

The upright destination is a mapped display slot. It still costs work to compose the sources into that slot. [display_memory](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/kernel/display/display.c) obtains a physical range from a reserved base plus a numbered slot times `PICTURE_STEP`. The current loan and flip code can use those slots. An arbitrary producer allocation has no such display identity. This is a restriction of the present driver and allocation scheme. It does not establish a general limitation of Intel display hardware.

## Tests and reproducibility

The [capture trial](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/notes/hw-runs/2027-01-01-cycle56-fe-watch.txt) associated a 160 × 96 photo with ticket 115 and a two-picture recording with ticket 118. The Globe transition presented 24 pictures in each direction between desktop and Text. This exercises the observation and return paths. Verifying the content of every encoded frame requires a separate comparison.

No external monitor was connected. The [QEMU monitor run](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/sources/e-text.txt) therefore tests the software path only. The first build omitted the display engine model. The second exposed a stale screenshot decoder. A 1920 × 1080 screen with eight-pixel margins and 8 × 10 cells fits 238 columns and 106 rows. The BMP averages each two-by-two block. The [test](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/host/monitortest.py) computes those averages from known glyphs and palette values, then recovers four randomly selected words from the external image. All 26 checks passed, including removal and return. Physical cable timing remains unmeasured.

To reproduce the software checks from the repository root on a configured build host, run the following commands.

```sh
tools/far.sh run 'sh host/scenecheck.sh'
bash ttmp/2027/01/01/F12-COMPOSITOR-FINAL--*/scripts/31-output.sh
```

Read the [ticket and stale-mode tests](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/book/kern/devloop/host/scanouttest.c) alongside the [capture script](https://github.com/wesen/2026-12-24--f12-os/blob/d1e95677bc14de1e13c05172dd3b69eec66bb4fe/ttmp/2027/01/01/F12-COMPOSITOR-FINAL--compositor-and-draw-ownership-and-kernel-reduction/scripts/25-watch.py). The critical distinction is between a producer obtaining credit, a display submission being accepted and a panel slot actually becoming active. Each requires different evidence.
