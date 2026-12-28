---
title: "F12-OS - Compiling a Noise path from JavaScript to pixels"
aliases: [Noise path compiler, From a Radio ring to WebGL]
tags: [project, glimmung, graphics, compilers, webgl]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
ticket: F12-NOISE-IR
revision: "58ada79"
---

# Compiling a Noise path from JavaScript to pixels

The loudspeaker on the Radio figure has five rings. One line of JavaScript draws all five, once per loop iteration. Select the outer ring in the compiler studio and the inspector identifies stroke 7, source line 11, and a radius called `v[0]`. None of those numbers is the radius you see. Each identifies a different step in the process that produces it.

We can follow that single radius from its definition to the colored samples at the edge of the ring. Along the way we can account for the work done once per edit, once per frame, once per line segment and once per covered fragment. That division determines what the drawing compiler can save.

> [!summary] What runs today
> The offline host studio compiles the Spark, Radio, Room and Sits drawings. One Tap has 102 ordered shapes and 53 changing numbers. A frame takes 129 WebGL draw calls. These are counts from Chromium on the development host. The F12 desktop still has its own rendering path.

![Radio source and the five rings in the host studio](_assets/f12-ir-radio.png)

*The five iterations share a center, level and clock. Look at the varying radii on the left and the single call to `p.circle` on the right. This is the unedited program.*

## 1. What a drawing callback has to preserve

In Exquisite Noise a character has a head, a body and legs. Each occupies a local drawing area 360 units wide and 160 high. An additional drawing can connect adjacent parts. Tap places the legs at vertical offset 320, the body at 160, the head at zero, and the Sits joint at 160. The order of those four calls determines which marks cover earlier ones.

A **path** describes the geometry of a mark. A **stroke** paints an outline centered on the path. A **fill** covers its interior. A radio case needs both. A filled light bulb must obscure parts of earlier lines, so a renderer that groups every fill together and then draws every outline can produce the wrong picture.

The original implementation in `book/kern/devloop/js/services/desk/ui/figures.js` samples paths and supplies them to a pen. Recording one execution is useful for answering “which points did the pen receive?” At zero volume the outer radius is 37. Recording that number loses the dependence on both time and volume. The next frame would require another execution of the author code.

The studio takes the callback's source as input. It preserves **how to calculate** each changing field alongside the ordered description of **what to paint**. That pair is the drawing intermediate representation, or IR. We can inspect it before choosing how to rasterize the paths.

```js
for (let i = 5; i > 0; i--) {
  const r = i * 7.4 + level * 4 * Math.sin(t * 60 + i);
  p.circle(138, 80, r).stroke(i === 5 ? 2.2 : 1.5);
}
```

Here `level` is the normalized amplitude of the body layer. The studio supplies `t` in seconds from the animation clock. At level zero the radii are 37, 29.6, 22.2, 14.8 and 7.4. At level one each can move by four drawing units in either direction. The phase offset `i` keeps the five rings from expanding in unison.

## 2. Two kinds of information come out of the parser

The studio runs the compiler in a worker, a separate JavaScript execution context that can process the source while the page handles input. Acorn, a JavaScript parser, turns the source into a tree of declarations, loops, calls and expressions. The front end in `scripts/lab/draw.js` recognizes a drawing declaration and visits the statements of its callback. It can count a loop with fixed integer bounds before any sound plays. The five calls therefore have stable positions in the paint order. A loop bounded by `level` would change the number of records at runtime. The current compiler reports that it needs a build-time bound.

```mermaid
flowchart TD
    S["Radio callback source"] --> A["Acorn syntax tree"]
    A --> P["Ordered paints and source lines"]
    A --> N["Numeric assignments to output slots"]
    N --> C["CTK expression graph and optimization"]
    C --> K["Fixed values"]
    C --> D["Changing values and GLSL"]
    K --> P
    P --> T["Argument texture"]
    D --> F["Per-frame geometry pass"]
    T --> V["Shared pen vertex shader"]
    F --> V
    V --> R["Triangles and fragment coverage"]
    style P fill:#ffdf72,color:#1c1b1f
    style F fill:#a1d9cd,color:#1c1b1f
```

A shader is a program executed by the graphics pipeline. The studio generates shader code in the OpenGL Shading Language (GLSL) and submits it through the WebGL 2 browser API.

The compiler replaces the numeric arguments of each recognized paint with writes to a temporary output array. The arithmetic still contains expressions involving `i`, `level` and `t`. Compiler Toolkit (CTK) can now analyze those expressions without needing to understand a circle or a stroke. The shape record keeps the kind, color, optional fill and source location.

The following pseudocode shows how the two outputs come back together. A root is a value that a caller needs from the expression graph. Two fields can refer to the same root.

```text
for each paint in source order
    retain the operation and the positions of its numeric arguments
optimize the numeric function
for each argument of each paint
    resolve its position to an optimized root
    if constant, store its value directly
    otherwise, assign or reuse a numbered varying field
emit a geometry function with one output per distinct varying field
```

The first six Radio records draw four connectors and two rounded rectangles. The next two records are the first two iterations of the speaker loop.

```text
07  circle(138, 80, v[0])  stroke ink 2.2    // L11
08  circle(138, 80, v[1])  stroke ink 1.5    // L11
```

Both have the same source location. Their widths differ because the compiler could resolve `i === 5`. The varying fields are numbered within a part. Looking up `v[0]` in Spark's shader would identify an unrelated value.

![Hovering stroke 7 highlights the outer speaker ring](_assets/f12-ir-stroke.png)

*Hovering a record makes the pen use the accent color for that particular stroke. Clicking it selects the statement in the editor. The selected row and the highlighted circle are two views of the same compiled record.*

## 3. How a curve becomes data

A circle has a compact formula. The outline of a shoe needs a series of points. In `room.js` the author supplies fixed knots to a closed spline. A knot is a point the curve passes through. The build reuses the original `sp` and `el` samplers from `figures.js` for splines and arcs. Sampling a fixed curve can happen when the worker compiles the callback.

For each interval between spline knots, the original sampler uses the neighboring knots to compute a cubic curve. It chooses at least two samples per interval. With the default step it uses the integer part of the chord length divided by five when that is larger. The result is a flat sequence of coordinate pairs. **IR → Path vertices** exposes those pairs.

The right foot is a useful test of the boundary. The original mirror operation reflects each horizontal coordinate about the center line and reverses point order. Reversing matters because the pen later displaces points according to their index. The compiler performs that fixed reflection once. It keeps the rotation about the heel as a separate operation. At playback the right shoe turns through `0.3 × level` radians around `(222, 147)`. Every point shares that angle.

| Part in paint order | Shapes | Shapes with fill | Changing fields |
|---|---:|---:|---:|
| Room | 38 | 4 | 2 |
| Radio | 33 | 5 | 11 |
| Spark | 25 | 3 | 40 |
| Sits | 6 | 0 | 0 |
| **Total** | **102** | **12** | **53** |

The left shoe explains one surprising count. Its source expression contains `0 * level * 0.3`. The current generated program retains this expression, so Room has two output fields even though only the right shoe visibly rotates. The field count measures what the compiler emitted.

## 4. Where the radius lives during a frame

The Radio shader shares two expressions across all five rings. The original outer-ring calculation reduces to the following operations.

```glsl
float t1 = level * 4.0;
float t2 = t * 60.0;
float r_1 = 37.0 + t1 * sin(t2 + 5.0);
v[0] = r_1;
```

Running these four lines independently for every point would repeat the same work. WebGL 2 can capture the outputs of a vertex shader in a buffer. This feature is called **transform feedback**. The studio submits one point for Radio and disables rasterization for this pass. The point causes one invocation of the geometry shader. The invocation writes eleven numbers. No point appears on screen.

```mermaid
flowchart TD
    U["Level and time"] --> G["One geometry invocation for Radio"]
    G --> B["Feedback buffer, 11 floats"]
    B -->|"Bind as pixel unpack buffer"| V["R32F texture of changing values"]
    A["RG32F texture of arguments"] --> Q["Read argument pair"]
    Q -->|"Index below zero"| L["Use stored constant"]
    Q -->|"Index zero or greater"| V
    V --> P["Compute pen point"]
    L --> P
    P --> W["Apply pose and displacement"]
    W --> C["Convert to clip coordinates"]
    style B fill:#a1d9cd,color:#1c1b1f
    style A fill:#ffdf72,color:#1c1b1f
```

The renderer binds the same buffer as a pixel unpack buffer and updates a one-row texture. The zero passed to `texSubImage2D` is a byte offset into that buffer. No JavaScript array receives the eleven numbers. The browser or driver can still perform a transfer internally.

The pen uses two textures. The format `RG32F` stores two 32-bit floating-point values per entry. The format `R32F` stores one. The first texture describes where to get an argument. The second contains the changing results. For stroke 7 the argument entries are particularly simple.

| Field | Argument pair | Pen operation |
|---|---|---|
| Center x | `(138, −1)` | Take 138 directly |
| Center y | `(80, −1)` | Take 80 directly |
| Radius | `(0, 0)` | Fetch changing field 0 |
| Stroke width | `(2.2, −1)` | Take 2.2 directly |

The three varying parts produce 53 floats, or 212 bytes of numeric results per frame. That number excludes the fixed path textures, shader instructions, geometry work, pixel writes and driver overhead. It describes one interface between two GPU passes.


## 5. How a mathematical circle acquires an ink edge

The second vertex shader is shared by all parts. It evaluates points on each path. For circles the segment count is the larger of eight and the integer part of `2r × 2π / 9`. This is the sampling rule inherited from the original ellipse helper with equal horizontal and vertical radii. An outer radius of 37 gives 51 segments. A point with index `j` has angle `2πj / 51`. At index zero the ideal coordinate is `(175, 80)` before offsets and pen motion.

The radius alone cannot account for the motion visible at rest. The pen adds a displacement to the sampled points. The displacement uses a time step `floor(7 × now)` and the point index within the current stroke. A second, faster term grows with the part's amplitude. Rotation happens before the pen adds displacement. Applying it afterward would rotate the displacement itself and change the outline of the moving shoe.

The vertex shader transforms each segment into a strip of two triangles. The strip extends beyond the endpoints so the fragment shader can round both ends. A **fragment** is a candidate contribution to a pixel produced by rasterizing a triangle. To compute its coverage the shader expresses its position in a local coordinate system where the segment begins at zero and runs horizontally.

```text
nearest = clamp(local.x, 0, segmentLength)
distance = length(local.x - nearest, local.y)
alpha = clamp(0.5 - (distance - halfStrokeWidth), 0, 1)
```

The two lengths in the last subtraction are in backing pixels. At the ideal edge the alpha is one half. At half a pixel inside it is one. At half a pixel outside it is zero. Clamping the nearest point to the segment produces circular ends even where a fragment lies beyond either endpoint.

A filled shape requires a different operation. The boundary of Spark's bulb can be concave. A triangle fan drawn directly in the fill color can cover the wrong region. The renderer first disables color writes and counts signed triangle coverage in the stencil buffer, incrementing for one orientation and decrementing for the other. A second pass colors locations with a nonzero count and clears those counts as it goes. The outline follows the fill.

This accounts for every draw in the browser capture.

| Work submitted | How to count it | Calls |
|---|---|---:|
| Evaluate changing numbers | One point each for Room, Radio and Spark | 3 |
| Paint outlines | One instanced strip draw per shape | 102 |
| Fill closed regions | Two passes for each of 12 fills | 24 |
| **Total** | **3 + 102 + 24** | **129** |

The 51 segments of the first ring fit in a single instanced draw. The host reserves a maximum number of instances for varying shapes. The vertex shader sends the surplus outside the visible area. This removes the need to read the radius back into JavaScript merely to count segments. It also incurs work for unused instances.

## 6. One edit that tests the entire route

Open **Tap → JavaScript → Radio** in the offline studio. Change `i * 7.4` to `i * 5` and press **Run**. The outer radius at rest must change from 37 to 25. Its new segment count is 34. The center, stroke width, source line and paint order should stay unchanged.

![The edited Radio shader and the smaller rings it drew](_assets/f12-ir-geometry.png)

*The regenerated shader contains `25.0 + t1 * sin(t2 + 5.0)`. Compare the space between the largest ring and the case with the first screenshot. The other four radii changed in the same compilation.*

The source text goes to a worker. The worker can reuse unchanged drawing results and the last compiled sample kernel. The page accepts the latest request number, compares the returned geometry with the active geometry, and links new WebGL programs if it changed. A failed link leaves the previous programs available. The current Run command also renders the hit again on a drawing-only edit. Its cache is still coarser than the dependencies would permit.

During playback, the page uses the audio clock to select one of the stored level bins. The Radio geometry uses the body level. The first bin of the captured Tap was approximately 0.838 and its peak was bin 5. The geometry shader's clock continues to follow display time. Two plays of identical audio can therefore produce different instantaneous shapes. The [[PROJECT REPORT - F12-OS - Compiling a Noise Tap from JavaScript to stereo samples|companion report]] follows those values back to the samples.

## 7. Where the evidence stops

The host tests answer three different questions.

1. **Did the compiler preserve the paths?** `check-draw.cjs` compares each part's shape count and its fixed sampled path coordinates at rest with the original figure functions. It cannot establish the equality of every animated coordinate.
2. **Did the GPU draw the intended pose?** `ink/check.js` renders matching inputs with both pens. It sums absolute byte differences and divides by the contrast between the reference and a blank picture. It also checks that a rendered pose is closer to its own reference than to the alternative pose. This catches a frozen level or clock that a single screenshot could miss.
3. **Did an edit reach the target?** `check.js` follows the source link, changes the radius, checks the emitted expression and deliberately submits an unsupported pen operation. The capture in `10-report.js` records the resulting image and actual draw counts.

The comparison's whole-figure stress case uses **two** Sits joints, while Tap uses **one**. That accounts for the test's 108 shapes against the studio's 102. On the stress case, the relative color difference was 5.78% at rest and 8.08% at full level. For Spark alone at full level it reached 19.47%. An edge that moves one pixel contributes to the error in both the old and new positions.

The largest discrepancy has a concrete numerical cause. Spark multiplies a sine by 43,758.5453 and takes the fractional part. Small differences in the sine become large differences in the fractional result. Shader floats and JavaScript doubles can therefore yield different ray lengths. Edge coverage also differs. A useful follow-up would supply the same precomputed ray values to both pens and repeat the comparison. That would isolate the contribution of the rasterizer.

The next performance question is how much time the target browser spends submitting those 129 draws and presenting the finished image. The host count alone cannot establish a speedup. The earlier [[PROJECT REPORT - F12-OS - Drawing a crowd in the Noise room]] measured a different workload on the laptop.

## 8. Read and reproduce

The source snapshot is F12-OS `58ada79`. In the checkout, the ticket is `ttmp/2026/12/27/F12-NOISE-IR--two-programs-for-noise-drawing-and-synthesis`. Open `studio.html` directly in Chromium. The drawing source is `scripts/radio.js`. The other paths below are relative to `scripts/lab/`.

| Question | Read |
|---|---|
| Which layer receives which signal? | `tap.js`, then `worker.js` and `frame` in `studio.js` |
| How are loops and fixed paths represented? | `compileDrawing` in `draw.js` and the Room callback in `room.js` |
| Where is the shared pen? | `geometrySource`, `prepare`, `bind`, `fill` and `draw` in `ink/ink.js` |
| What is still done on the main thread? | `studio.js` for input, revision selection, playback, waveform and submission |
| Where are the comparison results? | `ink/01-diary.md` and section 14 of the ticket's second design document |

From the repository root, the following check uses a sibling checkout of compiler-toolkit at `658cdd1`. The generated file is a local build of the same compiler bundle that the studio embeds.

```sh
ticket=$(echo ttmp/2026/12/27/F12-NOISE-IR--*)
lab=$ticket/scripts/lab
node "$lab/fm/build.mjs" ../go-go-golems/compiler-toolkit >/tmp/noise-ctk.js
node "$lab/check-draw.cjs" /tmp/noise-ctk.js
SHORT=1 tools/careful.sh node tools/browse.mjs \
  "$lab/ink/check.js?bundle=/tmp/noise-ctk.js&lab=$lab"
```

A successful compile leaves the host with an ordered program, a small set of frame-dependent expressions and a shared renderer. The important test of that separation is the ring edit. The numeric program changed, the circle kept its identity, and the shared pen drew the new radius.
