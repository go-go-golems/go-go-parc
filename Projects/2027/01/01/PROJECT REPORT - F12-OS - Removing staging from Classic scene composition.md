---
title: Removing staging from Classic scene composition
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234
ticket: F12-SKIA-BROWSER
---

# Removing staging from Classic scene composition

The [installed Classic status line](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-final-classic.txt) read `Draw · 6 windows · 1 source · 49 ms` before the two effects tested below. The distinction explains why the local browser can implement window effects without copying every window into a separate texture.

Glimmung uses Browser for its local HTML desktop and Page for external documents. Classic is the tiled desktop environment. Paper uses the same local browser with a different layout. A scene describes which images to show and where to place them. This report covers Classic's scene request, where the project removed redundant copying and rendering code. It also describes the remaining writes in ordinary desktop painting.

## Image identity and placement

A placement names an input and gives its destination rectangle, clip, opacity and effect. Multiple placements can reference different regions of the same backing image. In Classic, ordinary HTML content is already present in a desktop image. A program that renders independently can supply another surface. A same-origin child that requires projection without its siblings can supply a separately painted application image.

The [layout builder](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/js/www/desktop/classic/scene-layout.js) selects inputs and serializes placements. Browser installs the geometry and returns its output surface handle as `parent`. Classic increments the plan epoch whenever viewport, field, inputs or options change. Browser accepts reuse only while the output exists, the handle and epoch match and the panel dimensions still agree. This reuse saves request construction. It cannot freeze the image versions because producers may have continued drawing.

The [executor](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/user/browser/scene_executor.h) resolves current versions before each submission. Four values identify a particular input.

| Value | Purpose |
|---|---|
| Surface | Names the producer's image |
| Allocation | Distinguishes replacement storage after resize |
| Slot | Selects a physical buffer within the allocation |
| Revision | Identifies the published contents |

An output grant limits the inputs that the drawing service may acquire. Looking up the current front with `peek` gives the caller an identity. The lookup alone does not protect storage from reuse. When Draw acquires the inputs, [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/kernel/surface/surface.c) checks the grant and the actual identities and holds the storage for the job. The existing [ownership tests](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/host/surfacetest.c) cover wrong allocations, old revisions, writer conflicts and retirement. A stale read causes the scene client to schedule another attempt.

## Removed operations

The simplest way to keep the previous implementation would have been to force the direct flag on every request. That would still leave the old executor branches, separate resource lifetimes and a kernel method that could copy whole windows. Earlier work had established direct rendering for opaque images, uniform opacity, masks and ordered groups. Retaining two ways to render these same placements made the behavior harder to verify.

The change removed four operations from this path.

- Browser no longer copies the desktop crop and independent child windows into a private CPU buffer.
- The kernel no longer offers `surface.sample`, which flattened a granted front into scratch memory.
- Browser no longer uploads those private pixels into a second set of linear textures.
- Classic no longer selects a software scene renderer or a synchronous Draw call through request flags.

The remaining submission is asynchronous. Browser supplies the ordered drawing steps and resumes the scene when the reply arrives. [Publication](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/user/browser/scene.h) attaches a display label and retains the corresponding input geometry. A new placement can change the hit target even when it displays an unchanged source revision.

## Remaining CPU and GPU writes

A precise zero-copy claim needs endpoints. From an eligible published source to its acquisition by Draw, Classic passes identities and grants. There is no intermediate Browser texture upload or kernel scratch copy. This says nothing about the following work.

- Blink and Skia still render changed HTML into a writable slot. A reused slot can need repair in areas unchanged since the most recent frame.
- In the [child reuse experiment](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-track-app.txt) a mounted opaque child was rasterized once and sampled into the desktop while Draw also used that image for a projection. Sampling writes pixels into the desktop destination.
- Video can require conversion. The independent Page process retains its own document renderer. The standalone Viz experiment also has a separate consumer.
- GPU composition writes the output. Some effects need a temporary image. The display may require additional presentation work.

The old transfer counters were removed with the functions they instrumented. An absent counter cannot demonstrate a zero measurement. The [earlier comparison](https://github.com/go-go-golems/go-go-parc/commit/ec74ebf) accounts for transfers while both implementations still existed. The final evidence combines the code deletion, a positive trace of the remaining operations and pixel checks.

## Reading the installed trace

In [generation 9](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-final-classic.txt) two selected windows use the following inputs.

| Mode | Label | Output and slot | Sources | Child replays | GPU time |
|---|---:|---|---:|---:|---:|
| Overlap | 4 | 1028 / 0 | 1 | 0 | 4,074 µs |
| Embed | 5 | 1028 / 1 | 2 | 1 | 3,860 µs |

The first request reads rectangles from the desktop. The second also imports surface 1285 at revision 74. The `imports` list gives the surface and revision of each additional input. The `readers` field counts distinct input surfaces referenced by the job, including the base when used. Embed reported 125,944 logical paint bytes and a 178,676-byte repair region. Those regions can overlap. Adding the two numbers would overstate distinct pixels, and neither measures physical memory traffic. These are two different requests. This removal test did not compare their speed.

Classic's [trace recorder](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/book/kern/devloop/js/www/desktop/classic/scene-trace.js) now records the source count, GPU time and child replay and sample counts. The original status label incorrectly displayed [Software](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-no-copy-label.txt) when the old response field disappeared. The revised test reads the visible label and matches recorded values to the response with the same serial.

## Validation and deployment

[Host pixel tests](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/single-labels.txt) compared incremental updates with full playback in Browser and Page using both Skia and Chromium compositing. Each six-edit comparison checked 385,200 RGB pixels. [QEMU](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/ttmp/2027/01/01/F12-SKIA-BROWSER--zero-copy-skia-output-for-the-glimmung-browser/sources/no-copy-guest.txt) passed 62 checks including document repaint, application reuse, revocation and Text takeover. These tests address software behavior.

On the F12, [group readback](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-single-05-groups.txt), [synthetic input](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-single-34-picks.txt), [video](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-single-36-film.txt), [Paper](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-single-paper.txt) and [Page](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-single-page2.txt) exercised the new binaries. After kernel removal and the label correction we verified [Browser and Page activation](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-final-check.txt) and the final Classic trace. [The card status](https://github.com/wesen/2026-12-24--f12-os/blob/9ee1c5b7e2dcff0afe52bdcbb95d53d38cc8f234/notes/hw-runs/2027-01-01-cycle56-final-status.txt) records generation 9 with CRC `83870a03`. A warm handover and verified card write leave a cold boot as a separate observation.

To inspect the result, open the Classic Log layout, enable recording in the compositor tile and compare Overlap and Embed in Scenes. Check the source count and imported revision before comparing durations. The selected windows determine whether an independent source is needed.
