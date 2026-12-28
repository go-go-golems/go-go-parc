---
title: "F12-OS - How Noise reached 10.54 FPS with indexed geometry"
aliases: ["Noise at 10.54 FPS"]
tags: [project, glimmung, graphics, performance]
type: project
status: experimental
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How Noise reached 10.54 FPS with indexed geometry

In a test on the development computer, we asked the drawing service to draw three rectangles twice. Each decoded to 45 bytes. For the first, the service wrote zero bytes of geometry into graphics memory. For the second, it wrote 180. Both requests described exactly the same triangles. What changed between them?

This small experiment isolates a problem in Noise, a synthesizer on the Glimmung operating system. Its Room view draws the instruments as figures that move and change shape while a composition plays. To draw the next picture, the program needs to decide which parts of the previous drawing it can use again. The answer depends on **what the drawing means, who still has its data, and where those data are stored**.

> [!summary]
> On a Framework Laptop 12 playing the three-instrument composition *Sleep*, the full Room went from 7.09 to 10.54 presented frames per second. The drawing service used about 44.4 milliseconds of processor time per presentation before the change and 9.3 afterward. Most of that reduction appeared as soon as the graphics engine could read the new data format directly. Keeping geometry between frames made a large difference for an unchanged picture. In the moving Room, only about 6% of the geometry bytes could be reused in place.

## What counts as a frame?

On the experimental build of 28 December, open Paper, launch Noise and select **GPU test** in Room. This sends the triangles to the graphics processing unit (GPU). The earlier recorded pose, the set of visible outlines at one instant, took about 83 ms to present. The GPU itself needed about four. The service had to convert every triangle before the GPU could start. That made the conversion loop a useful first target.

The local browser runs the Paper desktop and Noise. For each drawing it orders the room surfaces, effects and occupants so that nearer figures can cover farther ones. It converts filled outlines and strokes into triangles. A **mesh** is the collection of triangles that represents a drawing. Noise divides its mesh into ordered sections so that a change to one instrument can leave another section intact.

The browser program and the drawing service are separate. A request goes through the browser's local `/browser/room` route. The request begins with placement information, then a newline and a text encoding of the binary mesh. The encoding, Base64, uses four characters for three bytes. This matters whenever we compare a request length with an amount of binary data.

```mermaid
flowchart TD
    A["Noise computes a pose and builds triangles"] --> B["Browser sends placement and encoded mesh"]
    B --> C["Native browser selects a surface and a free image"]
    C --> D["Drawing service reconstructs and checks the mesh"]
    D --> E["Service writes geometry where needed"]
    E --> F["Graphics engine clears and draws the image"]
    F --> G["Browser asks the desktop to show the image"]
    G --> H["Reply reports whether the image was seen"]
```

A **surface** is an area of the desktop for which the browser supplies images. A free image lets the engine draw while another image is on display. Noise waits for the outstanding request before preparing another mesh. A successful drawing can become the basis for the next mesh even if the image was never shown. The browser therefore tracks two facts separately. It acknowledges which mesh the service accepted and increments `seen` for presentations. We use the difference between two readings of `seen` to measure the visible frame rate.

## Six references to four corners

Draw a unit square with corners A, B, C and D in order around its boundary. The triangles ABC and CDA share the diagonal AC. The engine needs this sequence of references to the corners.

```text
A-------B       vertices    0=A   1=B   2=C   3=D
| \     |
|   \   |       triangle    0     1     2
|     \ |       triangle    2     3     0
D-------C
```

The old browser sent each occurrence of a corner separately. Two signed 16-bit coordinates measured position in eighths of a pixel. One byte selected an ink and one byte specified coverage, the fraction of the ink applied there. The service expanded each six-byte record into seven floating-point numbers for the engine. Three specified position and four specified red, green, blue and opacity. The square required 36 bytes from the browser and 168 bytes of writes by the service.

An **index** is the number of a record in an array. The new browser writes four vertex records and six 16-bit indices. It still rounds positions to the same eighth-pixel grid. Each vertex stores two 32-bit floating-point positions followed by four bytes of color. The engine looks up each vertex and converts the color bytes to values between zero and one. The graphics driver specifies where the fields begin and supplies zero for depth and one for the fourth position coordinate.

| Square, excluding headers and padding | Browser geometry | Geometry written for a fresh drawing |
|---|---:|---:|
| Six separate corners | 6 × 6 = 36 B | 6 × 28 = 168 B |
| Four vertices and six indices | 4 × 12 + 6 × 2 = 60 B | 60 B |

Here the browser sends **more** data. With V vertices and R references, the browser saves space only when 12V + 2R < 6R, or R > 3V. The service gains even on this square because it can write the arrays directly. The driver selects 16-bit indices in `3DSTATE_INDEX_BUFFER` and indexed access in `3DPRIMITIVE`. The shader, a program running on the graphics engine, still receives positions and colors in the form it expects.

Moving the conversion changes the precision of color. Suppose a red channel has value 240 and the effective opacity is 128 out of 255. The browser stores the color multiplied by opacity, a convention called **premultiplication**. It writes round(240 × 128 / 255) = 120. The engine reads 120 / 255. The rounding error before interpolation is at most half a byte level. The host comparison checked 55 drawings, including 643,332 references to 195,306 vertices. It checked coordinates, opacity and the expected rounded colors. These checks leave open whether every final display pixel agrees.

## Why moving a rigid shape can change its indices

In 21 moving requests on generation 12, the browser could leave out just 177,456 of 18,119,760 geometry bytes. Why so little? The first implementation assigned one vertex number to every distinct combination of rounded position and paint. Consider two points at the same height with the same paint. Their horizontal coordinates are 0.01 and 0.05 pixels. Both round to zero on the eighth-pixel grid. Translate the whole figure by 0.03 pixels. The new positions, 0.04 and 0.08, round to zero and 0.125 respectively.

The two points now require separate numbers. If the program encounters them early in the drawing, later vertices may all receive different numbers. A rigid translation has changed the list that says how to connect the vertices.

The revised builder shares an endpoint when the construction of the shape uses the same point object twice. This is safe only when the point has one transformation, color and coverage. A faint edge and an opaque center at the same position need separate records. Adjacent rows of a stroke share endpoints. Two adjoining filled trapezoids can share the endpoint of a continuing edge. The builder numbers points anew in each section of each frame. Repeating the same construction in the same order produces the same sequence of numbers. Distinct points that happen to coincide keep their separate numbers.

In a host experiment, each of 54 poses moved by one third of a design unit at two backing pixels per unit. Time and animation level stayed fixed within each pair. The experiment counted the bytes in index arrays that remained identical in their entirety.

| Numbering method | Complete second packets | Repeated index bytes out of 1,249,920 | Estimated bytes after omission |
|---|---:|---:|---:|
| Rounded position and paint | 3,075,804 | 159,624 | 2,916,180 |
| Shared construction endpoints | 3,541,266 | 1,249,920 | 2,291,346 |

The last column subtracts repeated arrays from full packets. It ignores changes to padding and matches covering only the beginning of an array. We accepted a larger first drawing because the second could omit so much more. Playing music changes the construction itself, so the translation experiment gives a favorable case.

## A retained array can still require a copy

The service keeps a copy of the last accepted mesh in ordinary memory. It also has an allocation that the graphics engine can read. A new request can refer to the previous mesh by serial number on the same target. A section can reuse its entire vertex array and a matching **prefix**, the consecutive words at the start of its index array. The service reconstructs the new arrays and checks them before it lets the engine read them.

In generation 13 the service packed the arrays consecutively. On 21 moving frames the browser omitted 426,708 bytes of indices, but writes fell by just 248,532 bytes. When an earlier section grew, later arrays had to move.

Generation 14 packs the vertices into the first 3 MiB of the allocation. Each section gets a fixed place for its indices after that. A section can contain up to 65,535 references, each two bytes long. Rounding the space to a whole number of four-byte words gives 131,072 bytes per section. Fifteen slots add 1,920 KiB to keep those addresses stable. The vertex addresses can still change.

The rectangle test runs the service's upload code with a byte array standing in for graphics memory. It records every write. Begin with a square in each of two sections. Add one more independently built square to the first section and repeat that drawing twice.

| Operation | Decoded packet | Vertex writes | Index writes |
|---|---:|---:|---:|
| One square in each section | 171 B | 96 B | 24 B |
| Grow the first section | 153 B | 144 B | 12 B |
| Repeat | 45 B | 0 B | 0 B |
| Discard graphics allocation, repeat | 45 B | 144 B | 36 B |
| Change the ink | 189 B | 144 B | 0 B |

Follow the growth row. The first section sends all 96 bytes of its new vertex array. Its first six indices are unchanged, so it sends just 12 additional bytes. The service writes those at offset 3,145,728 + 12. The second section sends neither array. Its indices still begin at 3,276,800. Its vertices used to start at offset 48 and now start at 96. The service copies those 48 bytes from ordinary memory. That explains how 108 incoming bytes of geometry require 156 bytes of writes.

The frame header holds four 32-bit words giving the background color, section count, required previous serial and new serial. Each section adds three words giving its vertex count, reference count and flags. The lowest flag bit tells the service to reuse all vertices. The other bits count retained four-byte words of indices. In the growth row, three retained words give a flag value of 6 for the first section and 7 for the second, which also reuses its vertices.

On a repeat, only headers remain. The two-section description occupies 4 × (4 + 2 × 3) = 40 bytes. This version of the browser accepts sizes of the form 9 + 18n, so the encoder pads that to 45 bytes before Base64 conversion. On the first repeat, the engine can use every array in place. The next repeat simulates the loss of the graphics allocation during a power transition. The ordinary copy survives. The service restores all 180 bytes from that copy. Both times the engine still clears the image and draws all the triangles.

### What makes a retained reference safe?

The service chooses the memory addresses. The browser supplies counts, records and indices. The service checks the target, base serial, sizes and available bytes. Each index must select a vertex in the current section. Validating just the newly transmitted bytes would miss two cases.

* If a section loses vertices, an index that used to fit may now be out of range.
* A four-byte word contains two indices. When a triangle has three indices, its last word contains one index and two padding bytes. If the section grows, those padding bytes may become a real index.

The service can skip checks only for references that it already validated against an equal or smaller vertex array. In pseudocode, after checking the retained prefix length, it does the following.

```text
already_checked = 0
if retained_bytes > 0 and vertex_count >= previous.vertex_count
    already_checked = min(retained_bytes / 2, previous.reference_count)
for k from already_checked up to but excluding reference_count
    require indices[k] < vertex_count
```

The minimum excludes old padding. The vertex count condition handles a shrinking array. Both rules concern the meaning of the bytes even when the bytes themselves have stayed unchanged.

## Freezing the picture and then letting it move

We can now ask two different questions on the laptop. How quickly can the system present a mesh it already knows? How often does music playback give it such a mesh?

For the first question, the test captured one 875 × 983 image's drawing instructions. It stopped the ordinary animation from submitting another request and replayed the captured pose in four groups of ten. The two full groups surrounded the two retained groups so a steady change in machine speed would affect both conditions. The timer started with the request ready. It excluded constructing the pose and included the wait for the presentation reply.

| Replay in order | Request characters | Geometry written per frame | Median reply |
|---|---:|---:|---:|
| Full | 1,098,181 | 823,476 B | 33.30 ms |
| Retained | 229 | 0 B | 16.70 ms |
| Retained | 229 | 0 B | 16.75 ms |
| Full | 1,098,181 | 823,476 B | 33.30 ms |

All forty presentations succeeded. The graphics engine took roughly 3.5 ms in either condition. A retained request could still take 31.5 ms. The medians include display scheduling, so their difference cannot tell us how long a memory copy took. They show that the work surrounding the engine can determine when an image becomes visible.

For the second question, a separate test counted bytes during 21 changing requests. The complete arrays comprised 11,800,116 vertex bytes and 6,969,720 index bytes. No complete vertex array matched. The browser could omit 1,126,960 index bytes, about 16.2% of the indices. The service wrote exactly 18,769,836 − 1,126,960 = 17,642,876 bytes. Fixed addresses allowed every omitted byte to remain in place. The saving across both arrays was 6.0%.

## Which processor work remains?

A third test measured playback without the extra accounting for individual arrays. Each generation is a build of the drawing software. Each row spans four polls of the laptop. The browser column measures the busiest individual browser thread. The drawing column sums processor time across the drawing service. Dividing these totals by presentations lets us compare samples that produced different numbers of pictures.

| Build | Seconds | Seen | FPS | Drawing CPU ms per presentation | Busiest browser CPU ms per presentation |
|---|---:|---:|---:|---:|---:|
| 10 · expanded corners | 6.346 | 45 | 7.09 | 44.40 | 67.07 |
| 12 · indexed by rounded values | 6.256 | 57 | 9.11 | 8.12 | 78.32 |
| 13 · shared endpoints | 6.233 | 65 | 10.43 | 9.34 | 65.16 |
| 14 · fixed index addresses | 6.263 | 66 | 10.54 | 9.34 | 63.68 |

For generation 14 the presentation counter advanced from 12 to 78. The clock advanced from 3,641,018,304 to 3,647,281,799 microseconds. This gives 66 / 6.263495 = 10.54 FPS, about 95 ms between pictures on average. The drawing service used 616,145 microseconds over the same sample, or 9.34 ms per presentation. The counter readings and browser state came from adjacent queries, so these are interval estimates.

The busiest browser thread went from 3.018 to 4.203 seconds of CPU time across the first and last samples. Was each picture more expensive? The thread ran more often per second of elapsed time while consuming slightly less time per presented picture. It also did other work. These totals cannot identify the cost of a particular browser function. Nor can we add those two CPU columns to the graphics time to reconstruct the interval between pictures. Different processors can work concurrently and a request can spend time waiting.

The largest change in drawing CPU time had already happened in generation 12. The fixed index addresses in generation 14 have a measurable effect on writes. Its single extra presentation over generation 13 gives little evidence of an independent speed gain. The approximately 49% increase from the first to the last sample describes the combined experiment on this laptop.

## Playback quality and the next measurement

As of the 28 December run, the full Room remained experimental. The sound service inserts silence when samples arrive too late. Its counter for the playing stream advanced by 135,674 missed stereo frames during the generation 14 sample. An audio frame is a simultaneous pair of left and right samples. That count says nothing about how many separate interruptions occurred. It also leaves their cause unresolved. Fluid, the reduced-detail drawing mode, remained the playback default.

If starting again, I would keep the direct vertex format and measure a changing scene before reserving extra memory for fixed slots. For playback, the deciding test is whether full detail can sustain the regular frame cadence and continuous sound together.

The next useful question is where the browser spends those 63.68 ms per presentation. Time the creation of outlines, conversion to triangles, encoding and submission separately. Repeat a known pose with and without encoding, then test a moving composition under the same processor placement. Count both presentations and missed sound frames. A faster replay of a frozen picture alone cannot establish better playback.

## Check the measurements

The source and evidence are in `/home/manuel/code/wesen/2026-12-24--f12-os`. Use revision `19fea12` for this report. In particular the browser transport and test scripts can change together. Ticket `F12-NOISE-IR`, guide 04, records the proposal. The earlier [[PROJECT REPORT - F12-OS - Why the Room takes 83 ms when its GPU takes four|analysis of the original Room]] explains the initial timing experiment. That experiment compared a full pose with one triangle. Here we keep the triangles identical and vary what the browser resends.

From the repository root these commands read saved results without contacting the laptop.

```sh
I=$(echo ttmp/*/*/*/F12-NOISE-IR--*)
P=notes/hw-runs/2026-12-28
python3 "$I/scripts/18-live.py" "$P-room3.txt" "$P-gen12-indexed.txt" \
  "$P-gen13-indexed.txt" "$P-gen14-indexed.txt"
python3 "$I/scripts/14-times.py" "$P-gen14-indexed.txt"
```

For a source-level reading, start under `book/kern/devloop/`.

| Question | Where to look |
|---|---|
| Which drawing can the browser refer to? | `js/services/desk/ui/noise.js`, `tuner.js` and `room-mesh.js` in that directory, especially `finish` and `accepted` |
| How does a completed image become visible? | `user/browser/dial.h`, `Frame` and `Answer` |
| Which bytes are checked and copied? | `js/services/draw/service.js`, `roomPacket` and `paintRoom` |
| How does the engine find a color? | `js/drivers/render.js`, mesh vertex elements and indexed draw |
| What does missed audio mean? | `js/services/sound/service.js`, stream counters |

The ticket's `scripts/15-indexed.mjs` contains the rectangle experiment. Its `scripts/17-motion.mjs` and `sources/stable-checks.txt` pair the translation test with its output. Compare commits `b8ac39f`, `a452745` and `5e7babc` to follow the three separate decisions about vertex representation, point sharing and index placement.

Try dividing `busiestBrowser` first by `seconds` and then by `seen`. The first quotient tells you how much of one processor the thread occupied. The second gives its seconds of work per presentation. Check which one increased. Then inspect `upload/frame` in the replay results. Even when it reaches zero the graphics engine has work to do. The counters alone leave the cause of the sound interruptions unresolved.
