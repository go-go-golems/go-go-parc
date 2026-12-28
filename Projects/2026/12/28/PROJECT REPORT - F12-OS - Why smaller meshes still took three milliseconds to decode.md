---
title: "F12-OS - Why smaller meshes still took three milliseconds to decode"
aliases: ["F12-ROOM-RESIDENT"]
tags: [project, graphics, glimmung, compiler]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why smaller meshes still took three milliseconds to decode

How much work can we avoid when two successive pictures contain the same musical instruments? In a recording of 265 pictures, the drawing service found 1,405 groups of triangles. **Zero groups kept their shape under translation.** Some color and index bytes stayed identical at the beginning of their arrays even as the positions changed. The installed system draws the scene more frequently, with less traffic between the browser and the drawing service.

The experiment ran on the Framework Laptop 12 under Glimmung, our operating system. Noise is the music application on its local desktop. In Room, each instrument has a figure whose pose changes with the sound. We chose the GPU test renderer and played Sleep. In the control interval we saw 229 visible updates at 38.05 per second. The installed version showed 258 at 42.86 per second. The largest change we could locate in a timed stage was a reduction from 3.272 to 0.166 milliseconds in the drawing service’s decoder.

## What has to finish before the picture changes?

The browser evaluates the scene in JavaScript. It issues paths, including lines and curves. A compiled program divides their painted areas into triangles. The resulting collection is a mesh. A vertex gives a position and a color. Three indices into the vertex array specify a triangle. Consecutive triangles can share vertices by repeating indices.

The application sends a packet containing several ordered groups of triangles, called sections. The drawing service checks the packet and updates the buffers the GPU reads. The GPU draws into a writable image. The kernel then requests presentation and later releases an image for the next drawing. This last step was developed in [[PROJECT REPORT - F12-OS - How a drawing reaches the display while the browser is still painting]].

```text
page       sample pose → generate geometry → submit → prepare next pose
service                                      check → upload → draw
kernel                                                         show → release
```

A browser callback measures the time spent inside a particular invocation of page code. It can end while other tasks are still outstanding. Our playback measurement counts advances of the surface’s visible counter over elapsed time. It cannot tell us when a pixel changed brightness on the panel. The service also records completed requests, which can fall on opposite sides of the measurement boundary from their visible updates.

## Which numbers have to cross the process boundary?

Previously each vertex occupied twelve bytes. Two floating-point numbers described its position and four bytes described its color. An equality test on the combined record failed whenever the position changed. We made positions and colors independently addressable and preserved the separate index list.

Once curves have been divided into triangles, the vertex emitter applies the pose and calls grid on each resulting coordinate. The earlier encoder rounded these values to eighths of a pixel and converted them back to floating point. The new encoder stores the rounded integers directly. Consider a point at (12.375, −2.5). Multiplying by eight produces (99, −20). In two signed 16-bit fields stored low byte first the position occupies four bytes.

```text
63 00  ec ff
   99    −20
```

Intel vertex format 246 reads the pair as signed numbers. The placement supplied to the vertex shader multiplies both by 0.125 and adds a displacement. If the entire figure moves one pixel to the right, the old point can stay in memory and the horizontal displacement becomes one. The reconstructed x coordinate is 99 × 0.125 + 1 = 13.375. The renderer stores displacement in eighths until it constructs the shader input.

The encoder checks the difference at **every** vertex. A bent outline can move its first point by exactly one pixel and still require new positions elsewhere. In the test with one translated triangle the packet occupied the single-section minimum of 40 bytes. Four 32-bit words identified the frame and six described the section. The service also wrote 32 bytes of placement data to graphics memory. Packet bytes and GPU writes measure different transfers.

In the live run only the starts of the other arrays could be reused. A prefix here means consecutive equal words starting at offset zero. After the first difference the encoder sends the rest. A fixed address for each section means a change in the length of one section leaves the next section’s addresses intact. The reservation grew from 4.875 MiB to approximately 9.38 MiB including the placement page. This is a deliberate space cost. If the device allocation is lost, the service can repopulate it from its reconstructed arrays.

| Stream in the separate reuse run | Bytes represented | Bytes retained |
|---|---:|---:|
| Position | 57,880,204 | 0 |
| Color | 57,880,204 | 11,839,516 |
| Index | 105,502,716 | 17,607,328 |

The 29,446,844 bytes saved by reuse exclude the smaller representation of each position. These counts include the warm-up. They describe this animation and this choice of section boundaries. A smaller group inside a figure may still move rigidly.

## Why did the decoder still take milliseconds?

With the split layout and the original JavaScript checks, the page runs took 2.893 and 3.726 ms per decode. Cutting bytes per vertex had left the number of indices to examine unchanged. An index supplied by a different process must lie below the vertex count before the GPU uses it.

Suppose a packet has three indices and stores two per 32-bit word. The fourth halfword is padding. A later section with six indices reuses the first two words. The decoder now needs to inspect the fourth halfword even though its bits have not changed. It must also revisit all previously valid indices if the vertex count decreases.

```text
safe = 0  # count of previously checked 16-bit indices
if new vertex count >= old vertex count
    safe = min(reused halfwords, old index count)
scan the half-open byte range [2 × safe, 2 × new index count)
```

Padding never establishes the validity of an index. Each halfword occupies two bytes, which accounts for the factors of two in the range. The service computes that range. A native function in the JavaScript runtime reads the specified byte view and compares each 16-bit value with the count. This confines the native work to the repeated operation. The service still checks surface identity, the previous frame number, sizes and packet boundaries. Tests promoted an invalid padding value into an index and reduced the vertex count below an old index. Both packets were rejected.

## What can the compiler move to a worker?

Compiler Toolkit (CTK) compiles Room’s geometry program to WebAssembly. The application’s build step reads the typed C functions from CTK and compares their names with the module’s exports. It generates a recording function and a matching replay case for each of ten drawing operations. This pass relies on knowledge of this program. A function returning no value can still affect the caller, so the return type alone would be insufficient for a general compiler.

For example, the pen operation reads a span of coordinate pairs. The recorder copies those pairs before the page can overwrite them. Curve samplers whose results the page needs immediately stay local. The worker replays the recorded commands in order in its own instance of the same module. A hand-written second set of drawing routines would require maintaining two implementations of the geometry.

The worker may start the following picture before the service accepts the current one. It keeps three versions of the mesh.

- The **base** is the most recently accepted picture.
- **Sent** is the picture awaiting acknowledgement.
- **Building** is the new picture, which another edit can replace.

The worker can prepare a difference against sent and transfer it early. Only the later commit advances the submitted state. A new surface can request a complete definition. An abandoned preview cannot become the basis of the following drawing. A headless test compared 270 packets totaling 11,555,568 bytes, then discarded a preview while a reply was outstanding and reopened the worker.

## How did the alternatives compare?

Each row covers approximately six seconds of Sleep. A generation identifies a kernel boot. The control and worker in generation 34 used the earlier interleaved format. Generation 35 introduced the split buffers. Generation 36 included native validation and early worker transfer. Generation 37 selected page execution for GPU test.

| Generation and path | Visible FPS | Decoder ms | Package mJ per update |
|---|---:|---:|---:|
| 34 page | 38.05 | 3.272 | 472 |
| 34 worker | 34.91 | 3.024 | 541 |
| 35 page | 40.68 | 2.893 | 464 |
| 35 page repeat | 36.40 | 3.726 | 413 |
| 35 worker | 33.02 | 4.050 | 464 |
| 36 worker | 42.90 | 0.174 | 402 |
| 36 page | 42.72 | 0.185 | 365 |
| 36 page repeat | 48.15 | 0.164 | 370 |
| 36 worker repeat | 45.93 | 0.202 | 332 |
| 37 installed page | 42.86 | 0.166 | 435 |

The first worker shortened the mean browser callback from 4.966 to 2.472 ms. Visible throughput fell. After early transfer, the two execution modes came within one millisecond of each other on average per visible update. Their energy ranking reversed on repetition. We chose the simpler page execution. The worker remains available to the measurement script.

From control to installation, average packet size fell from 995,322 to 706,830 bytes. Average GPU uploads fell from 991,237 to 706,856 bytes. The small excess in uploads is expected. For a resident frame with N sections the GPU receives 32N placement bytes while the packet carries 16 + 24N header bytes. The visible interval fell from 26.283 to 23.329 ms. Package power rose from 17.78 to 18.57 W while energy per update fell. With Room animating before we started playback, the installed silent interval reached 49.01 FPS. During playback the longest installed gap was 52.1 ms and the audio counter showed zero missed frames. Motion varied across intervals, so the observed 12.7% throughput gain is a comparison of runs. The more reproducible result is the low decode time across all five final windows.

## How to check the result

The F12-OS ticket is `ttmp/2026/12/28/F12-ROOM-RESIDENT--keep-moving-room-geometry-in-graphics-memory`. Run the following checks from the project root with its normal build controls.

1. Read `book/kern/devloop/host/noise/worker.mjs` and `mesh.c`. Commit a2fbaab introduced worker generation. Commit 328d502 changed the stream layout. Commit b262d3d split preview and commit and added the runtime scan.
2. Run the ticket’s `scripts/03-exact.mjs` with Node. It reconstructs 275 cases covering 876,185 vertices against the encoder from a2fbaab. The hardware test in `04-pixels.py` compared Clunk in three poses. Zero pixels differed from the float path in any pose. Consecutive images changed at 2,685 and 2,899 pixels.
3. Inspect `js/services/draw/service.js`, `js/drivers/render.js` and `js/jsvm.c` under `book/kern/devloop`. The format number comes from `reference/mesa/mesa-26.3.3/src/intel/isl/isl.h`, line 191.
4. On the F12 use Noise → Room → GPU test → Sleep. Fluid remains the initial selection. For instrumentation run `python3 "$ticket/scripts/02-live.py" HOST open local` with ticket set to the directory above and HOST set to the laptop address. Omit local for worker execution. Omit open when Room is already open with GPU test off.
5. Compare the ticket’s `sources/control.txt` and `sources/final.txt`. Raw logs start with `notes/hw-runs/2026-12-28-room-resident-`. The keep log records generation 37 and CRC 09e72dfd.

The next experiment should count rigid subpaths, the individual contours inside a section, before allocating any new GPU buffers. For each candidate partition record the bytes it would avoid and the additional draw commands it would require. The current measurements tell us why the existing sections fail. They leave open whether finer ones would save time.
