---
title: Painting a browser page directly into a protected surface slot
tags: [project, f12-os, compositor, browser, kernel]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: e60e3aca0092b37d9769d3db490ec0a9a04d267d
ticket: F12-SKIA-BROWSER
---

# Painting a browser page directly into a protected surface slot

Glimmung runs separate instances of Chromium's Blink engine for local desktop HTML and external documents. The external document service, Page, now paints its main image directly into the memory it publishes. The kernel selects a writable buffer and revokes permission after the paint. Page determines which parts of the image need drawing. This report covers that division of responsibility and the tests that distinguish correct incremental painting from a full redraw.

The result removes the transfer from a private Skia image to Page's shared output. Rasterization still uses the CPU. The Browser service renders the local desktop into a mutable canvas provided by Screen, Glimmung's privileged display interface. Other stages can still read, compose, stage or upload pixels. The tests ran on Linux and in a Glimmung guest under QEMU. There is no measurement of laptop frame time, energy or scanout here.

The earlier reports [[PROJECT REPORT - F12-OS - Controlling CPU writers and GPU readers for a desktop frame]] and [[PROJECT REPORT - F12-OS - Measuring paint and copy traffic across browser frames]] introduce the kernel ownership model and the accounting intervals. The implementation described here connects a real producer to that model.

## Image ownership

A **surface** is a kernel object through which a producer publishes pictures. A **slot** is a region of its allocation large enough for one picture. The **front** is the currently selected picture. The window may keep its public identity while a resize replaces every byte of storage behind it.

| Value | What it identifies | Example from the guest |
|---|---|---|
| Surface handle | The window other components refer to | 257 |
| Allocation | A particular set of storage slots | 257 initially, 514 after resize |
| Slot | One position within the allocation | 1, then 0 |
| Revision | A published version of the content | 2, then 3 |
| Lease | Permission for one paint operation | Returned only to the producer |

The two occurrences of 257 are coincidental. A client that used the public handle as the allocation identity would submit the wrong value after the resize. Inspect the [guest log](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/page-regions.txt) and the [exchange implementation](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/kernel/surface/surface.c) together.

Page requests three XRGB slots. This preserves its existing buffer count. It can accommodate a front, a waiting picture and a writer when those roles occupy separate slots. At any given instant fewer slots may be free. Reconstructing that availability in Page would require duplicating the kernel's queue and ownership information.

```text
Page                         Surface                       Blink
open(w,h,3,"xrgb","paint") → allocate, map read-only
beginPaint(handle,alloc)   → select a free slot
                           ← lease, slot
target = {address[slot], stride, missing[slot]}
paint(target)                                            → draw current page
                                                         ← logical changes
publishPaint(handle,lease,...) → revoke writes, queue picture
                           ← receipt
```

These are the relevant calls in [Page's window code](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/glimmung.cc), [the service permission list](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/page.line) and [the Surface RPC table](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/kernel/surface/rpc.c). Page can also display video in [separate film surfaces](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/films.h). Draw combines decoded frames and overlaid content for those surfaces. This change leaves their publication path in place. The ordinary document uses `beginPaint`, `publishPaint` and `abortPaint`.

The kernel checks ownership and allocation, excludes the front and waiting slots, and enables writes over exactly one page-aligned slot. A lease belongs to the process. Other threads in the same address space can write during the lease, so permission changes must reach their cached address translations too. The managed allocation also excludes ordinary GPU writing. That rule is stronger than checking whether a GPU happens to be busy right now.

## Correctness of incremental repainting

Suppose a document moves through images A, B and C. Let D₁ be a region containing every pixel that changes from A to B. Let D₂ cover the changes from B to C. A slot containing A can hold C after drawing the **current** document over D₁ ∪ D₂. Outside that union no pixel changed during either step. This argument only needs conservative bounds. A bounding rectangle can include more pixels than required.

The distinction that matters is between the region reported to other consumers and the region needed by this particular destination. [The small host test](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/host/pagedamagetest.cc) makes both visible. It uses seven useful columns, three rows and a 64-byte pitch. One row contains seven four-byte pixels and nine padding words.

| Operation | Contents available before painting | Repair to include | New change to report |
|---|---|---|---|
| Fill slot 0 | Unknown | Whole image | Whole image |
| Paint slot 1 | Unknown | Whole image | Two left pixels on row 0 |
| Return to slot 0 | Original image | Two left pixels on row 0 | Two right pixels on row 1 |

The consumer may skip displaying slot 1. Its edit remains part of the current document. When slot 0 returns, reporting the repair as another change would needlessly mark the left pixels stale in slot 1. Over repeated frames this mistake can spread full-window damage to every slot.

[PageDamage](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/page_damage.h) stores a single conservative rectangle for each slot. The essential update after a successful submission follows this rule.

```text
missing[written] = empty
for each other slot i:
    for each logical change r:
        missing[i] = bounding_rectangle(missing[i], r)
```

A new allocation starts with every slot entirely missing. A list of disjoint repairs might avoid redrawing the area between two distant edits. The rectangle already fits the compositor's destination interface and has fixed storage. This choice is easy to verify. The host test also gives a concrete upper bound for this pair of edits. The smallest enclosing box covers seven columns and two rows, or 14 pixels. The two edits cover four pixels. If both accumulate on a third slot, its single repair rectangle includes ten intervening pixels. This is a geometric result, independent of the Linux byte totals below.

## Rendering and publication

A `Blink_target` contains an address, a byte stride and the selected slot's missing rectangle. [The interface](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/blink/document.h) passes them together. The posted paint task retains the target by value. [The main loop](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/main.cc) can normally update scrolling in response to input before Blink completes other work. It suppresses that early paint while the posted paint task owns the destination. The application no longer sets a mutable repair rectangle separately before drawing.

Two implementations consume this target.

- **Paint record playback.** [PaintFrame](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/blink/document.cc) wraps the supplied pixels with `SkSurfaces::WrapPixels`. It saves the logical changes before adding the clipped repair region. For each resulting clip it clears the background and plays the current drawing commands. Previously this path rendered to a separate retained image and transferred rectangles into the output.
- **Chromium layer composition.** The `cc` path builds render passes for the software renderer. [Pieces::Damage](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/blink/pieces.cc) expands damage for edges and effects, saves the logical result in `target_.changed` and then includes `target_.lacks`. Damage expansion runs again so a repair that intersects a filter gets the coverage it needs.

An empty paint returns the lease with `abortPaint`. For a normal update Page advances its local history when the publication request is sent. It records the question number and lease while awaiting the reply. A failed reply resets the history and requests a full redraw. A successful send alone cannot establish that a picture was displayed. For a resize Page waits for a front on the replacement before exchanging handles. The old public handle then refers to the new allocation.

## Testing the amount of damage

A comparison against full playback answers a question about the resulting pixels. A renderer that repaints the whole page every time could pass that test. The first measurements showed precisely why we also needed evidence about the regions.

The [document](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/07-labels.html) has two 51 × 17 pixel labels. The [driver](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/07-labels.mjs) changes one background color on each of six successive updates. Its first configuration uses the default styling. The second sets `will-change: transform` on each label to encourage separate compositor layers. No position or color in the reference image depends on that hint.

Here are the totals for six updates in **one** Linux program. The two programs, `browser-linux` and `page-linux`, produced the same values. The [run log](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/layers-final.txt) includes both. Each pixel occupies four bytes in the target.

| Renderer and label configuration | Logical paint bytes | Requested repair region in bytes |
|---|---:|---:|
| Paint record, default | 20,808 | 544,880 |
| Paint record, layer hint | 20,808 | 544,880 |
| cc, default | 1,540,800 | 1,540,800 |
| cc, layer hint | 24,168 | 549,168 |

For record playback the calculation is 51 × 17 × 4 × 6 = 20,808. For cc with the hint, the one-pixel expansion around each edge in `Pieces::Damage` is consistent with 53 × 19 × 4 × 6 = 24,168. Without the hint the logical total equals six complete images, 321 × 200 × 4 × 6. The default result is useful evidence about this fixture. It does not establish how often real websites invalidate entire frames.

[Traffic](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/traffic.h) counts the logical rectangles returned by Blink and the requested repair rectangle on nonempty paints. The latter can include an entire previously unused slot. A full rectangle is 256,800 bytes here. The 544,880-byte total exceeds two full rectangles even though the document changes are small. The first use of slots and the bounding of distant edits both matter. The aggregate alone cannot separate them.

These columns overlap. For example, a newly allocated slot needs a full image, including the newly edited label. Adding the label a second time would overcount that area. Nor does the accounting describe every internal raster operation, cache line or hardware transaction. Replacing the original copy counter made the cost of reconstructing older pictures visible even after the explicit copy disappeared.

## Pixel and permission checks

The [Linux window](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/browser/linux.cc) allocates rows on the same 64-byte boundary as the linear Surface configuration. At 321 pixels, 1,284 bytes are useful and 60 bytes remain in a 1,344-byte row. Fresh storage contains `0xdeadbeef`. Each returned slot is checked for overwritten padding. An independent image retains only the announced changes. Its RGB values are compared with the selected slot, so an unannounced change fails even if another path can reconstruct the intended image.

For each configuration the driver forces a complete record playback for the reference and compares six incremental pictures from each renderer against it. Across two programs, two configurations and two renderers, this gives 2 × 2 × 2 × 6 × 321 × 200 = **3,081,600 RGB pixels**. All matched. The test also requires a visible change at every edit and checks that the hinted case reports less than six full images of logical damage. Alpha is outside this opaque XRGB comparison.

The ownership checks cover a different set of conditions.

1. [The guest worker](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/user/threads.c) writes a known value while authorized. Its peer reads that value and ends the lease. The worker attempts another store. [The harness](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/host/enginetest.py) requires different CPU numbers and a write fault at the exact recorded address. Both abort and publication produced a fault at `0x200000000000`. The run covered CPU 2 revoking access previously exercised on CPU 1. Other CPU arrangements were outside this experiment. The expected faults belong to the probe programs.
2. [The Page test](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/host/resumetest.py) sends the linked service to the guest, serves a static HTML body, checks its identity, edits its color and inspects the selected revisions. A 641 × 401 resize replaces the allocation under the original handle. The three window observations and the two fault probes passed. The guest observations concern metadata. The Linux harness supplies the pixel comparison.
3. In a separate [host ownership test](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/book/kern/devloop/host/surfacetest.c) a competing GPU reservation and write request fail before a job is issued, with the CPU lease intact. [The host checks and normal build](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/slots-permissions.txt) succeeded. No physical GPU was submitted work by this test.

## Reproduction and remaining work

The ticket scripts assume the project's build host, Chromium checkout, fonts and QEMU setup. Run them from the repository root. The isolated `browser-slots` checkout was prepared once with [08-engine-copy.sh](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/scripts/08-engine-copy.sh) from the existing complete browser checkout. Skip that step if it already exists.

```bash
b=ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser
bash "$b/scripts/09-engine.sh"
bash "$b/scripts/10-relink.sh"
bash "$b/scripts/06-slots.sh"
bash "$b/scripts/12-padded.sh"
bash "$b/scripts/14-count.sh"
bash "$b/scripts/13-permissions.sh"
bash "$b/scripts/11-page-guest.sh"
```

Match the Page SHA-256 in the [link log](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/link-traffic.txt) to the first hash in the [guest log](https://github.com/wesen/2026-12-24--f12-os/blob/e60e3aca0092b37d9769d3db490ec0a9a04d267d/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/page-regions.txt). Both begin with `f9723958017b`. This connects the guest observations to the linked executable. It establishes image identity only. To explore the geometry separately, move the right edit one column left in a scratch copy of the seven-column test, adjust the expected bounding box and predict its area before running it.

The next integration concerns the desktop background. Classic and Paper, the two graphical desktop environments, currently share a mutable canvas owned through Screen. A window that uncovers a label needs the matching published background revision. An explicit base image should make that dependency visible to the presenter. The first test should change a partly obscured label, move the window, then repeat across resize and a switch to Text. That work will determine whether the producer contract used here also suffices for the local desktop.
