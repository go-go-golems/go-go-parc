---
title: "F12-OS - Compiling the whole path with CTK C"
aliases: ["Room geometry with CTK C"]
tags: [project, graphics, glimmung, compiler]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Compiling the whole path with CTK C

Noise draws animated instruments in a room. A program chooses a head, a body and connecting parts, then changes their shapes as notes play. The GPU accepts triangles. How much time does the processor spend turning the program's curves into those triangles, and how much can our own compiler remove?

On the Framework Laptop 12, the original JavaScript encoder needed a median 98.30 ms to build packets for 135 fixed poses. Compiler Toolkit (CTK) reduced that to 34.35 ms. Clang compiled the same C source and reached 30.40 ms. To interpret the remaining difference we need to identify precisely what changed in each comparison.

## Where the compiled computation begins

A path records a sequence of points and curves. A stroke gives the path width. A fill covers its interior. A triangle is the unit that the graphics hardware can rasterize, meaning it can determine which samples of the picture the triangle covers. Tessellation produces the triangles. The drawing service checks the request and arranges the GPU work.

The first experiments sent individual coordinates to compiled arithmetic. By the time a coordinate reached that code, JavaScript had already decided which edges connected and how many triangles to make. We moved the boundary to include those decisions. In the deployed GPU test the division of work is as follows.

```text
JavaScript catalog, pose and sound state
    │  control points, style, transform
    ▼
CTK C → CTK Mid → WebAssembly running on the CPU
    │  sample curves and displace points
    │  build fills, strokes and triangle indices
    │  compare sections and encode a request
    ▼
drawing service → GPU → displayed image
```

The arrows inside the compiler line denote build steps. The browser receives an already compiled 8,972-byte module embedded in `room-mesh.js`. The generator `host/noise/mesh.mjs` runs `apps/c/bin/ctk-c.mjs` with `-nostdlib -O3 --verify-each`. CTK Mid is the compiler's intermediate representation of operations and control flow. It can express loops that append a variable number of vertices to an array. A circuit computing independent point positions left those loops in the caller.

This is a manual implementation of the geometry algorithms in C. The catalog still runs JavaScript callbacks. The host composes transforms, records reusable outlines and handles editor bounds. The module imports sine, cosine, inverse cosine and hypotenuse from JavaScript Math, plus a failure callback. Arbitrary edited JavaScript still needs the editor path. We have measured the installed Room vocabulary.

## From a stroke to indices

Take a horizontal stroke of width two. Its radius is one. At each end of a straight segment, move perpendicular to the segment by −1.5, −0.5, 0.5 and 1.5 units. The middle pair carries the stroke colour. The outer pair is transparent. Interpolation across each outer strip softens the boundary.

Connecting the rows gives three quadrilaterals. Each needs two triangles. Before adding round caps we already have eighteen references to corners. Storing all eighteen coordinates would repeat work. A section is a group of triangles with its own numbered list of corners. A vertex stores a position and colour once. An index identifies that vertex in the current section.

In `mesh.c`, `vertex` checks a point's section number, called its epoch. On first use in a section it transforms the position, rounds to the nearest eighth of a unit and writes the vertex. On later uses it appends the existing index. Two points at the same position can carry different colours. Merging them by position alone can remove the transparent edge.

The encoder inherits a cap of 65,535 references per section. Even if every reference introduces a different vertex, each identifier fits in 16 bits. The count is divisible by three. The next triangle can therefore start a new section without splitting the preceding one. A point shared across that boundary needs a fresh index.

## Which bytes can stay in the service?

Consider a ten-unit square at the origin. A call to `rect(0,0,10,10)` followed by a fill gave four vertices and six indices. Each vertex uses three 32-bit words. Two 16-bit indices share a word. The frame header consumes four words and the section header three more. Count the words in transmission order.

```text
frame header          4
section header        3
four vertices        12    4 × 3 words
six indices           3    6 ÷ 2 words
total                22    22 × 4 bytes = 88 bytes
```

| Request | Section header words | Bytes sent |
| --- | --- | ---: |
| Initial square | 4, 6, 0 | 88 |
| Change its colour | 4, 6, 6 | 76 |
| Draw it again | 4, 6, 7 | 28 |

The third header word encodes how much data the service may keep. Its low bit indicates that all vertices match. The remaining bits count matching initial index words. On recolouring, the same three index words still apply, so the field is 3 shifted left once, giving 6. The colour sits inside each vertex. Changing colour requires sending the whole vertex array. On repetition the vertices also match and the field becomes 7.

Which earlier request supplies the retained bytes? Picture A has been accepted. B has been submitted. JavaScript starts C before the acknowledgement for B arrives. If starting C overwrites B, the sender loses the data needed to compare C against B when the acknowledgement arrives.

```text
start C       base A      submitted B     building C
accept B      base B      spare A         building C
finish C      base B      submitted C     spare A
```

For a concrete failure, suppose A is a red square, B turns it blue and C turns it red again. Imagine a bug that correctly names B as the base but compares against A. It emits a 28-byte request with reuse word 7. The service retains B's blue vertices and the square stays blue. The correct packet carries the red vertices in 76 bytes with reuse word 6. This is a prediction from the protocol. The tested implementation passed the delayed acknowledgement case.

The implementation allows one outstanding submission. It rotates three frame slots. A separate wire buffer holds the compressed request. The previous encoder allowed 3 MiB per request. Reserving the same capacity for each slot and the wire buffer costs 12 MiB before point, vertex and edge storage. We have no measurement of peak resident memory. Fixed storage keeps the host's typed array views stable and costs memory even for a small scene. The service still validates requests independently.

## Establishing the reference

A performance result needs an output test that detects changed rendering. The archived JavaScript from F12-OS commit `9267c6a` defines the expected packet bytes. The second compiler provides another way to check the C implementation. Both compilers could reproduce the same error in the C source, which is why the JavaScript comparison matters.

The ticket's `13-build.sh` also builds a freestanding wasm32 module with Clang at O3, with floating point contraction disabled. Clang requested two extra mathematical imports, minimum and maximum. The first instantiation failed until the comparison harness supplied them. The production generator uses CTK alone.

The host tests compared 283 cases, totalling 17,861,548 bytes per encoder. They covered poses, crossing paths, strokes, splitting large sections, changing a palette and acknowledging a submission during construction. Byte equality tests the order of triangles and the reuse protocol. It cannot establish the final displayed pixels independently of the service.

## Measuring the difference on the laptop

Generation 27 ran each encoder in the same browser page with temporary multicore placement enabled. The fixed experiment painted 27 parts at five levels. It included two adjacent floating point values at 0.03 to exercise a branch boundary. Both compiled encoders matched all 8,400,436 bytes. The two comparison calls also executed JavaScript and checked the bytes. We excluded them from timing.

We then ran all six permutations of the three encoders. Each implementation occupied each position twice. The measured interval includes pose callbacks, geometry and full packet construction. It excludes module creation, service submission, display and sound.

| Encoder | Minimum ms | Median ms | Maximum ms | Wasm bytes |
| --- | ---: | ---: | ---: | ---: |
| JavaScript | 94.90 | 98.30 | 117.10 | — |
| CTK C | 30.30 | 34.35 | 40.00 | 8,972 |
| Clang | 29.30 | 30.40 | 33.40 | 11,291 |

Changing the algorithm's implementation and moving it into CTK-generated WebAssembly together gave a 2.86× speedup. The comparison with Clang holds the C source fixed. CTK took 13% longer while producing a 20.5% smaller binary. This saves 2,319 bytes in the module. Startup time was outside the experiment, so we cannot assign a loading benefit to that saving. The timing ranges overlap. The difference between medians averages 29 microseconds per pose in this particular mixture. A complete frame contains a different mixture and can reuse sections.

## Reading a compiler trace

The standalone [trace-repl](https://github.com/go-go-golems/trace-repl) program captured the LLVM passes for the reference build. A pass examines or transforms a compiler representation. Open the capture from the F12 checkout after running the ticket's `15-trace.sh`.

```sh
trace-repl passes -a out/geometry-trace --variant wasm32-o3 -f paint
trace-repl remarks -a out/geometry-trace --summary
```

At ordinal 90, LLVM's control-flow simplification left 116 intermediate instructions in `paint`. At 91, scalar replacement of aggregates reduced this to 57. This transformation can separate fields and eliminate temporary memory operations. The count concerns one intermediate function. Inlining can later add instructions while removing calls. The archive's 405 LoadClobbered remarks span the module. They describe missed opportunities to reuse loads when intervening writes might change memory.

The tool's CTK capture targets the JavaScript compiler. For CTK C we saved the Mid dump with `--trace` and compiler timings with `--time-passes`. For example, the first lines of the dump contain `%6 = stack.slot %4, size=12, align=4` followed by three `i32.store` operations at offsets 0, 4 and 8. The numbered value identifies storage for the three palette entries in `start`. A trace of their initial storage alone cannot show which stores survive optimization. A long compilation pass does not identify a slow function on the laptop. To test whether redundant loads matter, first measure where a complete frame spends time, then compare the generated code for the same hot loop.

## What the listener can try

Choose Paper → Noise → Room → GPU test → Sleep. In the first playback experiment the archived encoder read opacity through a closure bound to a different object from the one receiving style assignments. We discarded that control, rebound the factory to the receiver and checked its identity.

The corrected sequence gave 34.71 FPS with CTK, 24.19 with JavaScript and 31.07 with CTK. The missed audio counter stayed unchanged. The windows contained three, five and seven voice starts. They establish that the installed path exceeded 30 FPS twice under playback. A synchronized comparison of energy and visual quality remains open. Fluid stays selected for ordinary listening.

## Reproduction record

The ticket is `ttmp/2026/12/28/F12-NOISE-RENDERER--integrate-and-release-the-measured-room-renderer`. Implementation commit `51b1b4a` contains the geometry source under `book/kern/devloop/host/noise`. Evidence commit `229659f` includes the following.

- `scripts/12-packets.mjs` and `13-build.sh` generate the three-way comparison.
- `scripts/18-clang.py` and `notes/hw-runs/2026-12-28-geometry-clang.txt` give every timing and execution order.
- `scripts/14-live.py` and `06-summary.py` measure the intervals in `notes/hw-runs/2026-12-28-geometry-corrected.txt`.
- `sources/llvm-paint.txt`, `llvm-remarks.txt`, `ctk-passes.txt` and `ctk-mid.txt.gz` preserve compiler evidence.
- `notes/hw-runs/2026-12-28-geometry-keep.txt` records the installed card image with CRC `f44680a9`.
