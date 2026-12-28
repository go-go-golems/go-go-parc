---
title: "F12-OS - Compiling the Noise room and measuring its playback"
aliases: [What costs a CPU after a Noise Tap is ready, The production Noise compiler]
tags: [project, glimmung, audio, compilers, wasm, simd, rendering, performance]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
ticket: F12-NOISE-PORT
revision: "081489f"
evidence: "95ad21c"
---

# Compiling the Noise room and measuring its playback

A three-second observation on the Framework Laptop 12 produced 189 browser pictures. The browser's main thread used 2.43 seconds of processor time. The synthesis worker completed zero jobs. The audio clock advanced exactly three seconds. To explain all four observations, we need to distinguish the computations that produce a sound from those that continue while it plays.

> [!summary] What changed in Glimmung
> The production Noise editor now uses compiled drawing programs and a WebAssembly sound library across the whole catalog. Fixed room responses survive between worker jobs. With cached playback on the F12, opening the Program dialog stopped the animated picture and reduced main-thread use from 79.7% to 2.8% of one processor. The next experiment concerns drawing the same moving picture at lower cost.

![The three characters in the Noise Room on the F12](_assets/f12-port-room.png)

*The controls on the right choose a movement. Each row selects a character. In this room a single action can start a short sound and two loops, each with its own visual response.*

## 1. A composition has two kinds of output

Noise lets a person construct a character from a head, one to three bodies and a pair of legs. The head supplies the attack, the short interval in which the sound begins. Each body supplies a sustained voice. A joint determines how that voice responds to the preceding part. The legs select the acoustic space. A movement supplies a score, which specifies events with times, durations, pitches and strengths.

The character has a second interpretation. Each selected part contributes ordered paths to a drawing. The energy of the sound changes the geometry of those paths. A full port must preserve both the signal we hear and the sequence of values the drawing reads. Applying a different filter to a body could change the speaker's motion even when the final mix obscures the difference.

The catalog has six heads, eight bodies, seven joints, six spaces and 26 movements. The supported inputs are compositions the editor produces or reopens, including saved part indices, per-part levels, solo choices, seeds and the existing controls. The two editable examples in **Compiler** were the subject of [[PROJECT REPORT - F12-OS - Compiling a Noise Tap from JavaScript to stereo samples|the first audio compiler study]]. They remain useful for inspecting a generated program. **Program** in the ordinary editor now follows the actual selection.

```mermaid
flowchart TD
    Q[Selected parts, movement and controls] --> K{Finished sound cached?}
    K -->|no| W[Worker runs the Wasm library]
    W --> R[Stereo samples and part envelopes]
    R --> C[Player cache]
    K -->|yes| C
    C --> A[Web Audio source and live mixer]
    C --> E[Per-part strengths at playback time]
    Q --> P[Drawing programs for selected parts]
    E --> P
    P --> D[Pose, curves and ordered paint operations]
    D --> B[Room canvas and browser paint]
    A --> S[Glimmung sound service]
```

The arrows identify data dependencies. The worker can finish before playback begins. The browser continues to sample the envelopes and redraw the room until motion stops.

## 2. What gets compiled and when

For a fixed catalog, the smallest runtime interface is a selection of algorithms and their parameters. Recompiling a movement each time the user changes pitch would spend time on the same instructions. The production build generates two assets in `book/kern/devloop/js/services/desk/ui/`. The names end in `.js`, although one file also contains an encoded Wasm module.

| Product | Build inputs in `book/kern/devloop/host/` | Work left at runtime |
| --- | --- | --- |
| `figures.js` | `noise-figures.js` and `noise-draw.mjs` | Evaluate pose and path expressions, issue paints |
| `room-audio.js` | `noise/build.mjs`, `noise/compile.mjs`, C routines and CTK sample functions | Select a job, set controls, execute Wasm and copy its result |

The host reads the original JavaScript library in `host/noise/reference/` to obtain catalog order, movement definitions and coefficients. It also serves as the numerical reference in tests. The page and its worker load the generated asset. This distinction matters when searching for a slow loop in the repository. A loop found in the reference files can be completely absent from the running application.

The audio build has two sources of instructions. **Clang** compiles the C implementation of the score, voices, filters, spaces and mix to WebAssembly with SIMD enabled and floating-point contraction disabled. **Compiler Toolkit (CTK)** lowers three sample computations from JavaScript. A sample computation defines the arithmetic for one step, including any state carried into the next step.

```text
noise/radio.js                 noise-circuits.mjs
      tick                      weight       high
         \                        |           /
          +--------- CTK sample operations --+
                             |
C tables + room.c -> Clang -> decoded Wasm -> link.mjs -> encoded module
                                                           |
                                          runtime.js + catalog -> room-audio.js
```

`compile.mjs` identifies the three operations by name. The shared linker substitutes generated code at their call sites. Radio's frequency modulation and filter update use `tick`. The high-pass filter and loudness weighting use `high` and `weight`. A vector operation on two double-precision numbers can advance left and right together. Consecutive samples of the same recursive filter depend on the preceding result. Keeping time in order avoids changing the recurrence.

The other instruments still have implementations in C. Compiling with SIMD enabled permits vector instructions but says little about how much time they occupy. The final module also imports ten scalar math functions. Calls to `sin`, `exp` and `tanh` remain substantial. A complete executable program and a compiler that can optimize across every algorithm are different milestones.

![The Sound inspector for Driglamo on the F12](_assets/f12-port-sound.png)

*The Yes movement has three events. Drip feeds Glass through Strikes. Bell follows through Calls. The inspector distinguishes the SIMD stages, other Wasm loops, the live Web Audio graph and module-wide imports. The list of imports describes availability. Invocation counts depend on the chosen voice.*

## 3. Follow a fresh Radio Tap

Start with Spark, Radio, Sits and Room. Set seed 1, pitch 0 and the remaining continuous controls to 0.5. The following is the essential call in the Noise frame. A distinct key requests a fresh calculation. A repeated key permits reuse.

```js
const q = {
  head: "spark", bodies: ["radio"], verbs: ["sits"], legs: "room",
  move: "tap", seed: 1, pitch: 0, motion: 0.5, bite: 0.5,
  grain: 0.5, chaos: 0.5, space: 0.5
}
const hit = await Player.need("report-radio-tap", "hit", q)
console.log(hit.L.length, hit.R.length, hit.env.map(x => x.length))
// 18015 18015 [38, 38, 38]
```

The player keeps up to 48 finished results, renewing an entry when it is read. A miss adds work to a priority queue. The Glimmung panel uses one synthesis worker. Several callers waiting for the same key can receive the same completed result.

The worker writes 24 double-precision numbers into the module's linear memory, a byte array shared by the compiled routines. `runJob` in `noise/room.c` reads the record. The first entry selects Hit, Hum, Mutter or Hall. The next twelve describe the selected movement, controls and part count. Six entries specify up to three body and joint pairs. Five hold the gains. Hall uses the second entry for size.

The score generator turns event times into sample positions. A seed fixes the order of random variations. The head renders first, followed by each body in order. Strikes still needs the individual attacks after their sum exists, so its temporary storage must survive until the joint runs. Other operations can release individual notes earlier. A change in lifetime can corrupt a result even if the arithmetic of each stage is correct.

The mixer combines the parts, trims the tail, applies any grain processing and saturation, and adds the selected space. Other space models can also contribute a quieter Room response. High-pass filtering, level adjustment and final limiting precede the result. Hum and Mutter use inner renders to make loops. The inner calls preserve the outer random state and retain only the channels they need. Hall produces the separate stereo response for the shared live mixer.

```text
Result words      0      1       2          3         4 ... 8
Meaning           L      R      frames   envelopes    envelope addresses
Tap               ptr    ptr    18,015       3         head, body, space
```

The worker reads the memory buffer again after rendering because growth can invalidate earlier typed views. It copies the output before the next job reuses temporary memory. At 48,000 frames per second, the Tap lasts 375.3125 ms. The two float32 channels require 144,120 bytes together.

Each envelope describes a part's strength over successive 480-frame intervals. A Tap has 37 full intervals and 255 frames left. The final partial interval produces a 38th value. Three arrays of 38 floats occupy only 456 bytes. The page can animate a part without scanning its audio samples every time it draws.

## 4. Why the first complete comparison failed

An isolated oscillator test can pass while the exported sound has the wrong duration. The first integrated matrix found a 73,601 versus 73,915 frame discrepancy on Sleep. The closing filter's cutoff followed a curve containing `pow(t, .8)` in the reference. Omitting the exponent changed how quickly the signal decayed. A later decision about trimming the tail then observed a different signal. The 314-frame difference is about 6.54 ms.

Restoring the curve allowed the expanded 65-case matrix to pass. Its comparison checks the result keys, sample rate, loop marker, channel and envelope lengths, and every element with `Object.is`. This is an exact comparison on the tested host. It covers all 26 movements, the voice families, joint and layer combinations, solo paths, spaces and loop jobs. It cannot establish equality for every possible setting or math-library implementation.

The browser check addressed a different failure mode. The page could have continued to call the old engine even with perfect worker tests. The test opened the inspector, edited and undid a change, assigned and replaced a Paper sound, muted it, cleared it and requested both exports. It observed 61 worker completions, zero page jobs and a worker URL ending in `room-audio.js`. The export check examined 30 nonempty stereo WAV files at 48 kHz and 24 bits per sample. Container validation and exact comparison of the source samples answer separate questions.

## 5. Reuse a room across different notes

There are two opportunities for reuse. The player can return a complete Tap for the same key. Changing pitch invalidates that result. The room's response to an impulse, however, remains the same at the new pitch.

An **impulse response** gives the output of a linear system for a single unit input followed by zeros. Convolution calculates a weighted sum of delayed input samples. With input `x` and a fixed response `h`, output frame `n` is

$$
y[n] = \sum_{k=0}^{M-1} h[k] x[n-k].
$$

Changing the note changes `x`. It leaves `h` available for the next job. Rebuilding the response in a temporary allocation saved memory between jobs but repeated the same expensive work.

Generation 5 keeps fixed responses in an initial region of each worker's allocation area. The region grows on first use of a space. `beginJob` in `space.h` rewinds to its end before making temporary arrays. The shared Room response can serve several space models. Echo uses Dust's response. The size of Hall can change, so its result stays temporary. The repeated 1,024-point analysis transform also reuses its sine and cosine constants.

```text
After Room     [ Room response ][ temporary channels and spectra ... ]
After Void     [ Room response ][ Void response ][ temporary work ... ]
Next job                                       ^ start here
```

`07-reuse.cjs` loaded the previous worker from revision `60cbc68` and the updated worker from `081489f`. It ran the six spaces in both directions, repeated the sequence, and alternated which implementation went first. Each comparison required equal result packets. The table gives the two repeat observations per space on the host.

| Space | Previous worker, ms | Retained responses, ms |
| --- | ---: | ---: |
| Room | 30.4, 29.8 | 22.9, 22.7 |
| Sheet | 77.1, 78.1 | 36.8, 36.9 |
| Tank | 91.7, 92.4 | 47.3, 47.6 |
| Echo | 89.4, 89.8 | 66.4, 64.6 |
| Void | 138.6, 137.1 | 61.3, 67.5 |
| Dust | 80.5, 79.5 | 53.9, 54.1 |

All 24 comparisons agreed. After this sequence the Wasm memory extent grew from 181 to 218 pages. The additional 37 pages occupy 2,424,832 bytes, or 2.3125 MiB per worker. That is the observed change in allocated extent. It includes allocation effects and excludes the page's separate cache of completed sounds.

Instrumenting imported math functions showed 453,369 calls for Spark with Radio before reuse and 198,860 afterward, when Room was warm. The latter included 93,105 sine calls. Glass, the first body in the sequence, made 1,142,205 imports with a cold Room. A call count cannot tell us the cost of each operation, and the different cache states preclude a fair ranking of voices from those two numbers alone.

### What reached the F12

A fresh result key forced each request through an already-running worker. The timer enclosed dispatch, computation and transfer to the page. The three jobs returned 18,015, 73,601 and 18,015 frames in each build.

| F12 image | Tap, ms | Sleep movement, ms | Tap, ms |
| --- | ---: | ---: | ---: |
| Generation 3, original Room | 73.6 | 261.7 | 84.0 |
| Generation 4, compiled Room | 57.0 | 247.5 | 49.5 |
| Generation 5, retained responses | 34.2 | 248.3 | 34.2 |

Both Tap observations improved. The six-event Sleep movement showed no convincing improvement from retaining the room. That result limits what we can claim for the change. To learn where Sleep spends time, the next measurement must separate its note generation, filtering, convolution and final mix. A single observation per build supplies no latency distribution.

## 6. Compiling a drawing still leaves work for each frame

![Drawing operations for a selected character on the F12](_assets/f12-port-drawing.png)

*The Drawing view lists operations in paint order. A source location identifies the operation that produced a stroke. Its arguments can still depend on time and signal level.*

The drawing build parses the trusted callbacks with Acorn. It records the operations and source locations, moves fixed geometry into shared arrays and emits a function for changing coordinates. A program binds each operation to its target. The pen can record paths or issue paint operations. Some scene programs also use Canvas and Path2D operations directly.

Consider `Figures.programs.radioScale`. Eleven tick marks have fixed geometry. The twelfth stroke is the needle. This shortened excerpt preserves the distinction.

```js
$[0](p, $fixed[35], 1.2)
// Ten more fixed ticks.
const angle = e > 0.02 ? p.now * 11 + 3 * sin(p.now * 7) : 1.1
const x = 193 + 55 * (0.5 + 0.5 * sin(angle))
$[11](p, ln(x, 36, x, 58), 2.6, 2)
```

Here `e` is the current signal strength. The original design holds the needle at a fixed angle below its activity threshold. The points describing a nominally straight stroke also pass through a pen that displaces them. Reusing a final raster image of the first pose would remove that motion. Other parts, such as Gut, can even change the number of points in a curve.

The drawing checks compared 22,220 paints over 448 poses and a further 3,106 scene operations with the reference. They compare the commands and coordinates supplied to the renderer. Anti-aliasing and the final pixels require a separate comparison when changing rendering targets.

![The dedicated Tuner on the F12](_assets/f12-port-tuner.png)

*Tuner uses the Radio drawing program to obtain the hand and the first tick. A dedicated surface draws the dial. The other ten ticks share the first tick's pen displacement.*

`tuner.js` calls `scalePoints`, runs the scale program into a path recorder and forwards selected coordinates through `/browser/tuner`. The Tuner check compared 18 poses. This is an existing GPU presentation path for a specific drawing. Ordinary Room still evaluates geometry in JavaScript and draws through Canvas 2D. The WebGL experiment in [[PROJECT REPORT - F12-OS - Compiling a Noise path from JavaScript to pixels|the drawing compiler study]] runs in the standalone studio.

## 7. A playback measurement needs two clocks

The kernel records how much time a thread spent executing. Web Audio's `currentTime` records how far the audio context advanced. Wall time alone cannot tell whether an audio context began running when the request was sent.

The first generation 5 trial illustrates the problem. Over 3.886 seconds of elapsed time, the browser produced 240 pictures, but the context advanced from 6.640 to 6.659 seconds. The cause of the delay remains open. We retained that observation and changed the probe to wait for a running context and an advancing clock. This deliberately excludes startup from the next comparison.

The same three characters remained in the room. The probe invoked Tap once with animation visible and again with Program open, which pauses drawing. The queue was empty at each endpoint. Both intervals began and ended with nine completed worker jobs.

| Measurement | Animated Room | Program open |
| --- | ---: | ---: |
| Elapsed time | 3.049400 s | 3.041855 s |
| Audio clock advance | 3.000 s | 3.000 s |
| Browser pictures | 189 | 0 |
| Browser main thread | 2,430.587 ms | 85.913 ms |
| Sound service main thread | 94.626 ms | 89.376 ms |
| Browser main thread as share of one CPU | 79.7% | 2.8% |
| Sound service main thread as share of one CPU | 3.1% | 2.9% |

The first percentage is `100 × 2,430,587 / 3,049,400`. This measures one thread against the capacity of one logical processor. It does not measure the utilization of the entire machine. The browser recorded approximately 62 pictures per second, which also does not establish that the display scanned out every one.

### What the browser counts as layout

Read `PagePart` and `PaintFrame` in `book/kern/devloop/user/browser/blink/document.cc`. They sample thread CPU time around groups of operations. The frame counters and the kernel thread counters are sampled by separate requests, so the intervals need not coincide exactly.

| Animated interval | Aggregate CPU time | Per recorded picture |
| --- | ---: | ---: |
| Animate | 676.99 ms | 3.58 ms |
| Layout and lifecycle | 723.67 ms | 3.83 ms |
| Compare | 16.69 ms | 0.09 ms |
| Draw | 953.25 ms | 5.04 ms |

The field named `layout` spans `UpdateAllLifecyclePhases` and post-lifecycle work. It includes preparing a changed page for painting. A canvas can retain the same CSS dimensions while the content requiring paint changes every frame. The counter alone cannot tell us how much time went into calculating element sizes or positions.

The comparison removes animation, geometry evaluation, invalidation and raster work together. It identifies a large cost associated with producing the picture. It does not predict how much a shader will save. It also does not establish that the speakers played without a gap. That requires an observation closer to the output device.

## 8. The next experiment

The next drawing experiment in `F12-NOISE-IR` should preserve the animation. Feed the same program, times, envelope values, viewport and drawing order to the existing Room and a GPU surface. Include the cost of preparing geometry, transmitting changes, rasterizing, composing the surface into the browser and responding to input. Compare edges and overlap at the same pose. Count audio gaps alongside pictures so that improving one stream cannot hide a regression in the other.

Tuner already demonstrates a useful interface for a small set of coordinates. A whole Room adds variable path lengths, overlapping fills, clips and motion. The simplest useful comparison is one complete character at a recorded pose followed by the same recorded motion. A silent, static picture cannot answer the performance question.

The other open task concerns new sounds. Time representative voice and effect stages with the same cache state before expanding the CTK sample library. The exact comparison can detect changes to the recurrence, the seed sequence and final rounding. Improving the cost of a cache miss matters when editing and exporting. It cannot eliminate the main-thread cost of drawing cached playback.

## 9. Reproducing the evidence

Use the F12-OS sources at `081489f` and the experiment records at `95ad21c`. Under `ttmp/2026/12/27/F12-NOISE-PORT--port-all-of-exquisite-noise-to-the-drawing-and-dsp-compilers/` the following files connect each observation to a procedure.

| Question | Starting point |
| --- | --- |
| Which compiler and build inputs produced the assets? | Guide 01, section 8 and `book/kern/devloop/host/noise/compile.mjs` |
| Which packets matched? | `scripts/03-room.cjs` and `sources/retained.txt` |
| Which views and exports used the worker? | `scripts/04-browser.js`, `scripts/draw-room.js` and `sources/browser.json` |
| Which paths matched before rasterization? | `scripts/draw-check.mjs` and `reference/02-drawing-diary.md` |
| What did response reuse change? | `scripts/06-math.mjs`, `scripts/07-reuse.cjs` and `sources/reuse.txt` |
| How was playback distinguished from startup? | `scripts/05-room-cpu.py`, `sources/gen5-*.jsonl` and `sources/playing-*.jsonl` |

The laptop record is `notes/hw-runs/2026-12-27-cycle54-gen4-5-noise.txt`. The running generation and the stored image matched after the delayed card write. The test did not include a cold power cycle. The Room, Drawing and Tuner screenshots show generation 4. Sound shows the updated generation 5 inspector.
