---
title: Retained Classic layouts and damage across rotating pictures
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 2b6494d413377e35a42e80678a9019ea03afacc0
ticket: F12-COMPOSITION
---

# Retained Classic layouts and damage across rotating pictures

The Classic desktop in Glimmung can show a large view of a program beside a strip of thumbnails. The large view and its thumbnail consume the same image. On the Framework Laptop 12, a scene containing Pattern and Shaders therefore had three placements and two independent producers. When Pattern stopped moving, the compositor could update just one of those placements.

This report covers phase D of F12-COMPOSITION. It examines the cost of sending geometry, the lifetime of the images selected for a frame, and the consequences of drawing successive frames into different memory. The change reduced repeated uploads. The median native time in the measured live trial increased. These results answer different questions.

## Ownership and placement

Browser is the local Blink service hosting Classic. Draw runs GPU commands. A surface is a kernel-managed set of image buffers with a numeric identifier. Each buffer has a slot number. The producer publishes a slot and a reader can acquire the selected image. A placement describes where a source should appear. A placement can outlive many published pictures, including pictures stored in different slots.

The Classic JavaScript frontend constructs an ordered list of source windows and a list of placements. For the strip, the host test installs two source keys in order 9, 8. Placement indices 0, 1, 0 put window 9 in the large area and again in the second thumbnail. Browser converts the CSS coordinates of both edges to panel coordinates. Rounding a width and an origin independently can produce a one-pixel disagreement between adjacent regions.

In `js/www/desktop/classic/scene-layout.js` the frontend compares a layout with its predecessor. On a change it sends the field, source boxes, constituent surfaces, ordered placements, rendering options and a new epoch. The epoch identifies one layout of the current output. Browser validates this information in `user/browser/scene.h`. It checks the panel bounds, total source area, placement references, opacity and effect identifiers, and retains the converted geometry. Its reply identifies the Browser-owned output.

A later request can consist of two numbers. This is an example for output 771 at epoch 1.

```json
{"reuse":1,"parent":771}
```

The same request after output closure cannot select a new layout. Browser checks the output, epoch and current panel size before composing. These numbers locate an existing record. They do not grant access to a producer's memory. For each drawing Browser still resolves the current input images, and Draw checks the allocation, revision and front slot when acquiring a direct GPU read. See [[PROJECT REPORT - F12-OS - Image ownership and GPU completion in Glimmung]] for the retirement rules.

## From a source notification to a set of rectangles

A damage notification means stored pixels may be obsolete. In `kernel/surface.c` the kernel sends the changed surface number to its viewer. A small reverse index in `user/browser/scene_layout.h` associates each surface with all of its placements. The existing Classic interface limits the layout to 32 placements, so one unsigned mask can represent the whole set.

Consider four rectangles in back-to-front order. The first and third use the same image. The second touches the first at an edge. The fourth overlaps the third. When the repeated image changes, bits 0 and 2 are initially set. Repainting the third rectangle could overwrite pixels belonging to the fourth, so bit 3 must also be set. The result is binary 1101, decimal 13. The second rectangle needs no repair because the common edge encloses no area.

The scan runs in paint order. Each newly affected rectangle can require repainting a later overlapping one. Translucent material or a filter with a wider sampling footprint requires more information. The incremental path is limited to eligible opaque direct drawings. Other paths use conservative updates. A flattened child absent from the index also invalidates the whole output.

## Why every slot needs its own state

Browser rotates through three output slots. One may contain a displayed image while another awaits a show reply and a third is being written. An update written into slot 0 leaves the old pixels in the other two. Clearing a single global damage mask after the first write would lose the pending update to those slots.

| Event | Slot 0 pending | Slot 1 pending | Slot 2 pending |
|---|---|---|---|
| Repeated source changes | 0, 2 | 0, 2 | 0, 2 |
| Repair slot 0 including overlap | Empty | 0, 2 | 0, 2 |
| Second source changes | 1 | 0, 1, 2 | 0, 1, 2 |
| Repair slot 1 | 1 | Empty | 0, 1, 2 |

`Repairs::Take` consumes one slot's current mask before dispatch. Changes arriving while the GPU runs accumulate for a subsequent pass. A failed asynchronous drawing invalidates the retained contents conservatively. The current allocation and revision are also compared when binding each direct input. This catches a replacement whose revision has the same numeric value as its predecessor.

A separate decision concerns the HTML pixels surrounding an application's own drawing. Browser retains the uploaded borders and controls while the backing paint remains valid. A new paint or layout invalidates that reuse. Even if every application advances on every frame, the HTML upload can often be skipped.

## Publication and delayed input

Browser associates the ordered hit rectangles with the frame label before requesting show. The label sampled at input publication selects the historical map. In an overlap the last painted eligible rectangle wins. The history is bounded. A missing label cannot select a new occupant of the same rectangle. The tests in `host/scenehit.cc` cover historical picks, expiry, half-open edges, rotating repairs and overlapping occurrences.

## Laptop observations

The same ticket script, `scripts/03-classic.py`, sampled Pattern and Shaders in strip mode on kernel builds 8 and 9. Both ran at 60.002 Hz with the panel backlight at raw setting 16224 and display memory sleep allowed. The package counter unit was 2⁻¹⁴ joule. Each snapshot interval includes the measurement calls and is slightly longer than the interval between first and last submission.

| Observation | Earlier build | Retained build |
|---|---:|---:|
| Submitted frames in sample | 236 | 240 |
| Distinct live labels observed | 236 | 240 |
| Direct GPU drawings | 224 | 235 |
| Submissions per second | 58.79 | 59.60 |
| Median native work | 8.043 ms | 9.147 ms |
| Package energy | 36.58 J | 36.18 J |
| Average package power | 9.01 W | 8.83 W |

Native work measures elapsed time from the Browser scene request handler to entry into Present, using win_now. It includes drawing and waiting for completion. It excludes the following publication and physical scanout. Direct drawings sample the producer surface on the GPU. The alternative copies pixels into scratch storage.

All 240 retained requests were 26 bytes. In 229 the HTML upload counter was zero. The synthetic layout in the host test separately measured a reduction from 477 to 24 bytes. Its exact field values differ from the live session. With both inputs moving the live sample still repainted all three placements. In the sparse trial Pattern stopped at revision 3661. The seven completed records from labels 592 to 598 each painted only the Shaders placement. A stationary pair of HTML tiles remained at label 624 over four seconds.

This was a short comparison with live producers, different initial temperatures and different direct-path hit rates. The observations support a reduction in repeated transport and staging. They leave the cause of the higher native median unresolved. They also cannot establish a power improvement. A live label observed by Browser is a sample of the displayed identity. It cannot measure the instant a pixel changed on the panel.

## Reproduction

Run `node host/scene-layout.mjs` and build `host/scenehit.cc` with C++20 from the devloop kit. On the F12, use the Classic engineering scene, select Strip and inspect the request and painted-placement counts. The ticket’s `14-sparse.py` pauses Pattern and tries an expired reference after close. `07-quiet.py` checks the stationary case.

The raw records are [the baseline](https://github.com/wesen/2026-12-24--f12-os/blob/2b6494d/notes/hw-runs/2026-12-30-composition-hw-d0.txt), [the retained strip](https://github.com/wesen/2026-12-24--f12-os/blob/2b6494d/notes/hw-runs/2026-12-30-composition-hw-d1.txt) and [the sparse and idle trials](https://github.com/wesen/2026-12-24--f12-os/blob/2b6494d/notes/hw-runs/2026-12-30-composition-hw-d2.txt). The next problem is a producer whose controls and geometry must refer to a single simulation state.
