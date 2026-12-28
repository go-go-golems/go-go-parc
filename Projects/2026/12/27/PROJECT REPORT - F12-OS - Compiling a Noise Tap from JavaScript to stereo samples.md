---
title: "F12-OS - Compiling a Noise Tap from JavaScript to stereo samples"
aliases: [The Noise audio compiler, The schedule and the FM kernel]
tags: [project, glimmung, audio, compilers, wasm, simd]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
ticket: F12-NOISE-IR
revision: "58ada79"
followup: F12-DSP-IR
followup_revision: "d4add1a"
---

# Compiling a Noise Tap from JavaScript to stereo samples

> [!summary] Two versions of the compiler
> Sections 1–9 follow the original host studio at `58ada79`. Sections 10–14 follow the one-module compiler on Glimmung, including the F12 measurements, tests and limits of the current port.

The Exquisite Noise studio displays a duration of 375 milliseconds for its default Tap. Open **Wasm → Schedule** and the entire program for that sound fits on one screen. It contains 17 calls, five floating-point constants and no loop over audio samples. Where does the sound come from?

A useful way to answer that question is to follow the call named `radio`. It takes no arguments in the schedule. By the time its oscillator runs, it has ten numerical inputs per sample, two channels of filter history and 19,232 frames to process. The difference between those two interfaces explains both the design of the compiler and the cost of connecting its parts.

> [!summary] The boundary of the original compiler
> The host studio generates a WebAssembly schedule and a stereo sample kernel from edited JavaScript. The other synthesis stages arrive as compiled libraries. The HTML contains all their code, but the binaries remain separate and exchange data. The default Tap ends with 18,015 stereo frames and three animation envelopes.

![Decoded schedule with seventeen calls and the 357 byte size in the studio](_assets/f12-ir-schedule.png)

*The schedule for the default score. The two constants before call 3 supply Bite and Motion. The next call enters Radio, which reads the control arrays that call 3 just filled.*

## 1. Define the sound before compiling it

A **frame** contains the samples for all channels at one instant. At 48,000 frames per second, a stereo frame contains a left and a right sample, and successive frames are about 20.83 microseconds apart. A **hit** is the complete sound of one trigger. The host studio prepares a whole hit in a worker and plays the finished buffer through Web Audio.

This distinction matters when evaluating the compiler. The time it takes to produce the buffer contributes to the delay after an edit. The duration of the sound describes how long the finished buffer plays. Neither quantity alone establishes whether a continuous audio callback would meet its deadline.

The current host compiler lives in the F12-OS ticket `ttmp/2026/12/27/F12-NOISE-IR--two-programs-for-noise-drawing-and-synthesis`. The starting point in `scripts/lab/tap.js` is a character declaration. Its sliders provide four control values. The argument `s` names the sound builder, and `tick` names the editable sample function. The sound portion of the declaration reads as follows.

```js
.sound((s, bite, motion, grain, space) => s
  .score()
  .spark().headLevel()
  .controls(bite, motion)
  .radio(tick).decimate()
  .motion(motion).bodyLevel()
  .mix().grain(grain).saturate()
  .room().space(space)
  .highpass().outputLevel().limit()
  .envelopes())
```

This composition fixes the attack to Spark, the body to Radio and the reverberation to Room. The Sits joint permits the attack and body to mix directly. The test composition uses seed 1, pitch 0 and chaos 0.5. The four adjustable controls range from zero to one and default to 0.5.

The fixed composition has a practical consequence. The C program allocates arrays for the lengths it derives from this seeded event. It checks those lengths when constructing the score and Radio controls. Adding another instrument or an arbitrary event duration requires a corresponding storage plan.

## 2. Make the data dependencies visible

A **bus** is a named array that carries samples from one stage to another. A filter can read samples and replace them in the same array. An inspector that prints the same name for each operation makes it difficult to tell which state of that array a later computation needs.

The parser in `program.js` reads the builder calls in source order. The stage declarations in `audio/runtime.js` specify the inputs, outputs, controls and optional passes. Each read gets the current version of its name. Each write advances the version. This produces an intermediate representation (IR) that describes the successive values without requiring a separate allocation for each one.

![Versioned buffer names for the full Tap, the random stream and the published levels](_assets/f12-ir-buses.png)

*Read the last five lines from left to right. The Space control creates `master1`. The high-pass stage reads it and writes `master2`. Output normalization writes `master3`, which the limiter consumes.*

Try deleting `.highpass()` and pressing **Run**. The input of `outputLevel` becomes `master1`. The generated schedule loses a call. The test in `check-program.cjs` checks the new dependency and verifies that the output samples change. The underlying master array still has the same address inside the stage library.

The versioned names also expose a less obvious dependency. Spark and Radio draw numbers from the same seeded sequence. Spark consumes a value during note construction even though it ignores the resulting Bite setting. Removing that draw shifts Radio's later choices. A compiler that considered only the two audio arrays might schedule the two sources independently and change the sound. The `rng` versions make the order explicit.

```mermaid
flowchart TD
    E["Seeded event"] --> S["Spark attack"]
    E --> C["Radio control planes"]
    S -->|"Next random state"| C
    S --> H["Normalize head"]
    C --> R["FM and stereo filter at 96 kHz"]
    R --> D["Decimate to 48 kHz"]
    D --> B["Motion and body level"]
    B --> M["Mix, grain and saturation"]
    H --> M
    M --> W["Room convolution at 24 kHz"]
    W -->|"Wet signal at 48 kHz"| X["Mix dry and wet"]
    M -->|"Dry signal"| X
    X --> O["High-pass, level and limit"]
    O --> P["Stereo PCM"]
    H --> V["Animation envelopes"]
    B --> V
    W --> V
    P -->|"Final length"| V
    style R fill:#ffdf72,color:#1c1b1f
    style V fill:#a1d9cd,color:#1c1b1f
```

The current checker accepts the stage order of this composition, with a defined set of optional operations. It can omit Grain when its argument is at most 0.01. The first statement in that stage returns at the same threshold, before any random draw. A similar transformation would be wrong for Motion. Even when its modulated filter is inactive, the stage changes stereo width.

## 3. What the HTML contains and what Run generates

Digital signal processing, abbreviated DSP, covers the numerical operations that generate or transform the samples. WebAssembly, abbreviated Wasm, supplies executable modules. A module declares its imported functions and exported entry points. An instance binds those imports to actual functions and provides the storage used during execution.

The compiler uses single instruction, multiple data (SIMD) operations where one instruction can operate on several values. Each position in such a group is called a lane. The default Tap uses five Wasm binaries. The sizes below come from inspecting the emitted bytes. They exclude the compiler, source text, impulse samples, linear memory and the browser's native code.

| Binary | Bytes | Produced by | Its job |
|---|---:|---|---|
| Schedule | 357 | CTK encoder on each render | Call the selected stages with concrete controls |
| Radio kernel | 1,987 | CTK when the sample source changes | Compute oscillator, nonlinearity and filter recurrence |
| Stage library | 20,604 | Clang at packaging time | Own the buses and run Spark, controls, mixing, effects and finalization |
| Loudness weighting | 499 | Existing CTK build | Compute weighted channel energy |
| High-pass | 351 | Existing CTK build | Filter the master channels |

**Embedding** puts the bytes in the offline file. **Linking** supplies the functions named by the imports. **Inlining** replaces a call with the implementation of the callee inside the calling program. The studio embeds the libraries and links them. Inspecting the schedule's import table reveals all 17 calls still present. This establishes the boundary in the emitted Wasm. It does not predict the machine code a particular browser might produce later.

```mermaid
flowchart TD
    A["Editor text and settings"] --> J["Worker parses the score"]
    J --> Q["Schedule module"]
    A --> T["CTK compiles tick to Wasm SIMD"]
    Q -->|"Direct Wasm imports"| L["Stage library and its linear memory"]
    L -->|"env.fm"| F["JS block transfer"]
    F --> T
    T -->|"Interleaved output via JS"| L
    L -->|"env.stereo"| K["JS block transfer"]
    K --> U["Weight or high-pass module"]
    U -->|"Filtered block via JS"| L
    L --> P["Planar audio and envelopes"]
    P --> B["Page and Web Audio"]
    style Q fill:#ffdf72,color:#1c1b1f
    style F fill:#ffd0b8,color:#1c1b1f
    style K fill:#ffd0b8,color:#1c1b1f
```

The distinction between the two types of call is important. The worker supplies the stage library's Wasm exports directly as the schedule's `dsp` imports. The schedule has no memory of its own. The stage library has linear memory, a contiguous range of byte addresses used for its arrays. Its imports include `env.fm`, `env.stereo` and scalar math functions. Those two named imports use JavaScript to move blocks between separate memories.

The C entry point for Radio is only one line.

```c
stage(radio)(void) { fm(nr, inputs, voice); }
```

Here `nr` is the frame count, `inputs` is the address of the ten input arrays and `voice` is the destination. The stage can find these values because `controls` populated them earlier in the same instance. This is why the outer schedule can use a zero-argument call.

## 4. Follow one frame through the Radio kernel

Radio first constructs a short series of syllables. Each has a pitch target, a modulation index, a frequency ratio, a duration and a filter target. The control stage smooths several of those values every 16 high-rate frames. It writes the resulting values into ten **planes**. A plane holds one quantity over successive instants, so the worker can copy a contiguous range of a single control.

| Inputs to `tick` | Meaning |
|---|---|
| `w` | Carrier phase advance in radians for this frame |
| `r` | Modulator frequency divided by carrier frequency |
| `I` | Modulation index, which scales the phase displacement |
| `g` | Amplitude applied to the shaped oscillator |
| `l1, l2, l3` | Three left-channel filter coefficients |
| `r1, r2, r3` | Three right-channel filter coefficients |

![Editable Radio sample function with phase updates, coefficient choice and state commits](_assets/f12-ir-kernel.png)

*The complete editable FM kernel. The controls arrive from the stage library. The four persistent quantities are the two oscillator phases and two filter state values per lane.*

The name FM denotes frequency modulation. The actual equation adds a sinusoid to the phase of a carrier. For a constant index, the changing phase displacement produces a changing instantaneous frequency. The distinction matters when translating the equation. Replacing the inner sine with an increment of the carrier phase would implement a different recurrence.

```js
ph += w;
pm += w * r;
const x = Math.tanh(1.7 * Math.sin(ph + I * Math.sin(pm))) * g;
```

Both phases advance before the sample is evaluated. The factor 1.7 controls the input to the saturating function. The gain `g` is applied after saturation. Multiplying by `g` before the nonlinear operation would also alter the waveform.

The subsequent state-variable filter uses two values carried from the preceding frame. Both new values must be computed from the correct old history.

```text
v3 = x - s2
v1 = a1 × s1 + a2 × v3
v2 = s2 + a2 × s1 + a3 × v3
next s1 = 2 × v1 - s1
next s2 = 2 × v2 - s2
emit 0.5 × x + 0.9 × (v1 / 2.4)
```

The output mixes the direct oscillator with a band-pass contribution. A component described only as a band-pass filter would drop the direct contribution. The filter state also explains the choice of parallelism. The next frame depends on this one. The left and right channels at a given instant can progress independently because each has its own state.

Compiler Toolkit (CTK) reads the numerical callback, constructs an expression graph and separates values used throughout a block from expressions needed for each sample. The optimized listing moves the comparison `0 < lane` outside the sample loop. It retains the updates to `ph`, `pm`, `s1` and `s2` inside. The intermediate instruction form called **Mid** makes the loop, memory loads and vector operations explicit before encoding.

![Decoded SIMD instructions with broadcast loads, lane selection and double precision multiplication](_assets/f12-ir-simd.png)

*One `v128.load64_splat` broadcasts a scalar input into both lanes. A mask selects channel-specific coefficients with `v128.bitselect`. The instruction `f64x2.mul` multiplies two pairs of doubles.*

The compiled Radio module has no imports. The oscillator, nonlinearity and filter run in one generated sample loop. This is an actual example of **fusion**. Intermediate oscillator values feed the filter without an intervening full-length oscillator buffer. The same argument cannot yet be made for the boundary between Radio and the following decimator.


## 5. Count the data that crosses the module boundary

The Radio controls describe 19,232 frames at 96 kHz. The linked kernel has space for blocks of 1,024 frames, so it runs 18 full blocks and a final block of 800. A single call from the C library enters the JavaScript bridge for the note. The bridge calls the numeric kernel 19 times.

```text
reset phase and filter state for this note
set the right lane selector to one
for each block of up to 1,024 frames
    copy the matching range of each of ten input planes
    execute the SIMD loop for the actual number of frames
    copy interleaved results to the stage library as Float32 pairs
```

The reset belongs outside the block loop. Moving it inside would restart both oscillators and erase the filter history every 1,024 frames. At 96 kHz this would happen roughly every 10.67 milliseconds. The test in `fm/check.mjs` uses 1,025 frames so it can compare the very first frame after the boundary. It also plays the entire test a second time to check that history resets at the start of the next note.

The cost of the transfer can be described without a timer. Each of the ten controls is an eight-byte double. Each destination voice frame has two four-byte floats. The bridge therefore writes 1,538,560 bytes to the kernel input planes and 153,856 bytes back to the stage library. The sum is **1,692,416 destination bytes per default Radio note**. It excludes source reads, the kernel's own stores, the two other filter bridges and any processor cache effects.

The follow-up experiment in `F12-DSP-IR` asked whether using a single large block would eliminate these copies. It compiled the same kernel for the full length of this note, linked it to the same stages and compared both channels and every envelope against the original engine.

| Default seeded Tap | Usual block | Whole note |
|---|---:|---:|
| Frames per block | 1,024 | 19,232 |
| Kernel calls derived from block length | 19 | 1 |
| Kernel module bytes | 1,987 | 1,988 |
| Kernel linear memory bytes | 131,072 | 1,900,544 |
| Destination bytes copied | 1,692,416 | 1,692,416 |
| Output frames | 18,015 | 18,015 |
| Exact reference comparison | Passed | Passed |

Increasing the block length changes how often the bridge calls the kernel. It leaves the two memories separate. The larger kernel instance needs almost 1.9 MB to hold a full note at once. The experiment measured sizes and equality. It gives no timing result.

There is another opportunity in the inputs themselves. The six filter coefficient planes occupy 923,136 bytes. The experiment counted 1,202 consecutive runs of identical coefficient tuples. Keeping one tuple per run would require 57,696 bytes for the values, plus any run indexing. Generating coefficients at their update rate inside a fused loop could avoid the expanded arrays. Both approaches still have to preserve precisely which frame receives each new tuple.

## 6. From the high-rate voice to a complete hit

The Radio loop runs at twice the playback rate. Reducing the rate requires removing frequencies above the new representable range before discarding samples. The stage library uses a 63-tap half-band filter. It combines symmetrical pairs around each retained position. The resulting 9,616 stereo frames enter the body bus at 48 kHz.

The Spark attack was built separately at the output rate. It combines 26 short panned oscillations with a brief filtered noise burst. The head and body have different normalization targets. Their shared working length of 42,618 frames allows room for the generated sources and silence. It does not determine the final playback duration.

The remainder of the program has several distinct data access patterns.

| Operation | Required information | Consequence for compilation |
|---|---|---|
| Mix and trim | Both normalized buses and the last significant sample | The dry length must be available before planning grains |
| Grain | Short windows sampled at different rates and sometimes backward | Preserve access to neighboring dry samples for cubic interpolation |
| Saturation | The sample, the fade position and dry length | Pointwise arithmetic can combine with neighboring operations when rounding permits |
| Room | Dry signal and an impulse response | The current convolution uses working arrays and multiple transform passes |
| Output level | Largest weighted energy window across the hit | The final gain becomes known after the analysis pass |
| Limit and fade | Shaped output and the last sample above the trim threshold | The final length determines which samples receive the fade |

Room is a useful example of a stage whose working rate differs from both the oscillator and the output. The packaged impulse holds 20,160 stereo frames at 48 kHz. The implementation reduces the rate to 24 kHz for convolution. It places the two real channels in the real and imaginary parts of one complex array, performs a fast Fourier transform, separates their spectra for multiplication, then transforms back and reconstructs the 48 kHz result. The Space control sets how much of that wet signal is added to the dry one.

The final gain calculation explains a real verification failure. The first port agreed with the original through high-pass filtering across 31,200 working frames. Immediately after normalization, every frame differed. The first left sample was approximately −0.00350784 in the port and −0.00278637 in the original. The ratio of magnitudes was about 1.259. Computing `20 log10(1.259)` gives 2 dB.

The port used a target of −17. The original expression evaluated to −19. Correcting the target fixed the samples and the trim position. A small gain error had also changed the *length* of the sound because the limiter searches for the final frame above a fixed absolute threshold. A comparison of duration alone would have pointed the investigation toward the wrong operation.

## 7. How the sound moves the drawing

After limiting, the default hit contains 18,015 frames. Dividing by 48,000 gives 0.3753125 seconds. The worker copies the two channels into separate Float32 arrays. These arrays hold pulse-code modulation (PCM) values, the sampled waveform Web Audio will play.

The worker also derives three short arrays from the head, body and wet signals. An **envelope** describes how amplitude changes over time. Each bin summarizes 480 stereo frames, or 10 milliseconds at the output rate. The stage sums squared channel values, divides by 480, takes the square root, normalizes against the largest bin and applies a power of 0.7. The final partial bin keeps the same divisor. For this hit, rounding 18,015 divided by 480 upward gives 38 bins.

```mermaid
flowchart TD
    W["Worker completes the hit"] --> P["Two Float32 channels"]
    W --> E["Head, body and wet envelopes"]
    P --> B["Web Audio buffer source"]
    B --> C["Playback position on audio clock"]
    C --> I["Select envelope bin"]
    E --> I
    I --> G["Per-part shader level"]
    T["Display clock"] --> G
    G --> R["Ring radius and pen displacement"]
    style E fill:#ffdf72,color:#1c1b1f
```

The page receives the channels and envelopes together. It copies the channels into an AudioBuffer and starts playback. During Tap playback the display uses `floor((elapsed − 0.020) × 100)` to select a bin. The 20 ms offset is an explicit studio setting. The physical speaker delay remains unmeasured here. Hiss uses no such offset.

The captured Radio body reaches its maximum in bin 5, selected from about 70 to 80 milliseconds into Tap playback. The separate display clock supplies the sinusoidal phase. The [[PROJECT REPORT - F12-OS - Compiling a Noise path from JavaScript to pixels|path compiler report]] follows that level to the outer speaker ring.

## 8. Reproduce a numerical change

In `studio.html` choose **Tap → JavaScript → FM kernel**, change 1.7 to 0.7, and press **Run**. Inspect **IR → Sample math**, **IR → SIMD Mid** and **Wasm → FM kernel**. The numeric program and the sample values change. The outer schedule still calls Radio at the same point.

For a smaller test choose **Hiss**. It has a seeded random stream per channel, a low-pass recurrence and a decay. The worker compiles one kernel that emits the audio and its gain. It skips the Tap schedule. Set Tail to 1.5 seconds and export. The browser check decoded two channels lasting 1.5 seconds. The WAV contains 72,000 frames, four bytes per frame and a 44-byte header, giving 288,044 bytes.

The more demanding check compares the Tap implementation with the original `Engine.render`. The stage test checks every float of both channels and all three envelopes for eight runs. These include both control endpoints, two settings around the Grain threshold and a repeat of the default. All matched on the host. A separate test compares the default generated schedule against direct stage calls and checks what changes when removing a stage. This evidence covers these fixtures on the tested engine. It does not guarantee identical transcendental arithmetic across browsers.

The source checkout is F12-OS `58ada79` and the toolkit revision is `658cdd1`. From the repository root with Node 24 and a wasm32-capable Clang, run the following commands.

```sh
ticket=$(echo ttmp/2026/12/27/F12-NOISE-IR--*)
lab=$ticket/scripts/lab
ctk=../go-go-golems/compiler-toolkit
node "$lab/fm/build.mjs" "$ctk" >/tmp/noise-ctk.js
node "$lab/audio/build.mjs" >/tmp/noise-stages.js
node "$lab/fm/check.mjs" /tmp/noise-ctk.js
node "$lab/audio/check.mjs" /tmp/noise-ctk.js /tmp/noise-stages.js
node "$lab/check-program.cjs" /tmp/noise-ctk.js /tmp/noise-stages.js
```

The [[PROJECT REPORT - F12-OS - Web Audio and V8 JIT inside the Glimmung desktop|earlier browser report]] covers playback on Glimmung. The worker here runs on the development host. Shared browser features do not establish that these modules have been deployed to the F12.

## 9. What one module would change

The design in `F12-DSP-IR` starts from an ordinary function call in the authoring language. Imagine invoking `radio(s, controls)` while constructing a graph. The function would contribute the phase equations, saturation, direct and filtered mix, state updates and decimation to the surrounding program. The compiler could inspect every use of the oscillator output before deciding whether to allocate the `voice` array.

There are three independent decisions here.

- **Expansion** makes a library operation's implementation available for analysis. The compiler can discover that the decimator is the next consumer of the high-rate voice.
- **Fusion** puts compatible producers and consumers into a shared loop. A decimator still needs neighboring high-rate samples. It may be possible to retain a bounded history and delay output until the required samples are available.
- **Storage planning** assigns physical offsets to values. One Wasm memory allows compatible stages to share an array directly. A single module can still waste bandwidth if it materializes every intermediate result.

A useful first comparison would keep the existing signal order and rounding, remove the FM bridge copies and repeat the parity tests. Only then would a loop change need to explain any new difference. The convolution and loudness passes illustrate why one module can still contain several loops.

For the actual size experiment see F12-OS commit `d8db626`, `F12-DSP-IR/scripts/01-boundary.mjs` and `sources/boundary.json` in that ticket. For the original linkage read `worker.js`, `fm/runtime.js` and `audio/runtime.js` together. The most informative line in the implementation remains `fm(nr, inputs, voice)`. It identifies the call that transfers the note to another Wasm memory, computes it in double precision and returns stereo floats to the same worker.

## 10. A complete Tap on the Framework Laptop 12

The experiment proposed in section 9 now runs on Glimmung. Open Paper, select Noise and choose **Compiler → Tap**. The character is the one we have been following. The implementation beneath the editor changed in F12-OS revision `6e597db`. The test records and the two framebuffer captures below belong to run 54, generation 3, recorded at `d4add1a`.

A useful first question is what “one module” means. A module describes functions, imports, memory and initialization data. Instantiating it produces an executable instance with its own state. For this Tap the worker creates one instance, writes controls into that instance's memory and calls its exported function `render()`. This function returns the valid frame count. Its other export, `memory`, holds both channels and the three envelopes. The program still contains several loops. Their dependencies determine where each loop must finish.

![The expanded Tap graph on the F12 with the Spark, head level and control regions visible](_assets/f12-dsp-graph.png)

*Read the left margin as source locations. The two regions labelled L10 came from separate calls on the same source line. The entry for the random generator makes the ordering of those calls observable. The blue-green numbers within the listing include rates and frame counts.*

### 10.1 Two kinds of code generation

The author supplies a composition and numerical functions. The build also supplies implementations of bounded operations, including the transform used for convolution. The compiler uses two different representations before it can put these pieces together.

```text
package time                                 edit time in the worker

audio/tap.c                                  JavaScript declaration
     │ Clang                                      │ Acorn
     ▼                                            ▼
Wasm loops with sample calls                 typed signal graph
     │                                            │
     │                          editable tick ────┤
     │                               │            │
     │                         CTK circuit        │
     │                               │            │
     │                         SIMD Mid           │
     │                               ▼            ▼
     └───────────────→ Wasm instructions + ordered regions
                                     │
                            inline, relink, encode
                                     │
                         one instance, one memory
```

The first representation answers questions about signals. Which operations read the previous state? How many samples does each input contain? At what rate is a coefficient updated? Which value does the drawing read after the mixer finishes? The second describes computation in executable terms, including vector operations, addresses, local variables and branches.

A signal name alone cannot answer the first set of questions. Suppose an operation scales the body in place. A later consumer must know whether it needs the original or the scaled value. In `graph.js` each write defines a new version. The graph records each version's producer and readers. The version names are logical. Two versions can occupy the same memory if no remaining read requires the earlier contents.

The default declaration expands to 17 scheduled regions and 75 internal operations. Some describe numerical expressions that CTK can simplify. Others describe the contract of a precompiled loop. For example, the compiler can see that a convolution consumes a signal and produces a room response. Its representation of that dependency does not let the algebraic optimizer rearrange the butterfly arithmetic inside the Fourier transform. The current implementation still gets that arithmetic from a C template.

### 10.2 When two equal expressions are different computations

Consider two uses of `x * 0.5` for the same input at the same instant. The compiler can compute the product once. An inspector still needs both source locations because either occurrence may have been selected in the editor. The shared expression retains the set of its origins. The lexical expansion also records which component invocation produced it.

Now consider two calls of the same state-variable filter. Each call reads two values saved from a previous step and writes its own next values. Equality of the incoming samples says nothing about equality of those histories. The front-end test constructs both cases. It finds two origins on the common product and four distinct history cells on the two filter calls.

Even a pure rewrite needs a numerical policy. Evaluate `-(x - y)` at `x = y = 1`. The subtraction yields positive zero, and negation produces negative zero. Reversing the operands to obtain `y - x` yields positive zero. Ordinary equality cannot distinguish the results. JavaScript's `Object.is` can. The CTK circuit extension uses `strictZero` for the sample computation. It suppresses sign-changing simplifications. Each test can therefore ask whether the resulting bits preserve the particular computation the author supplied.

## 11. Remove a complete array without changing the sample sequence

In section 5 we counted 19 calls across the FM boundary. Increasing the block length to the entire voice reduced the count to one. The input still occupied 1,538,560 bytes, and the larger block increased the kernel's own memory from 131,072 to 1,900,544 bytes. This experiment separates invocation overhead from the cost of materializing a signal.

A different transformation removes the need for that representation. Examine the order of reads. The controller computes the current phase increment, modulation ratio, index and gain. It also has both current triples of filter coefficients. Radio consumes those ten values in order. No later operation reads an old control frame. The compiler can put Radio inside that same loop.

```text
for i in 0 .. 19231
    advance the current syllable if its interval has ended
    if i modulo 16 equals 0
        update the pitch, modulation index and cutoff
        calculate left and right coefficient triples
    calculate this frame's pitch and gain
    advance carrier and modulator state
    evaluate the oscillator and the two filter lanes
    store the rounded stereo sample at voice[i]
```

The oscillator history advances at every step. Its coefficients advance at a lower rate. Both facts matter. A coefficient update at the end of the sixteenth iteration can be correct only if initialization and update order produce exactly the required values at frame zero and frame sixteen.

### 11.1 Inlining the actual instructions

The template contains a call whose operands already occupy the Wasm operand stack. The most recently pushed argument is on top. `inline` in `one/link.js` saves the operands into fresh local variables in reverse order. It then remaps the sample program's references into the caller's local space. The function call disappears. Its arithmetic executes while the loop still has the current control values.

An early implementation failed with `A control was overwritten.` The sample emitter can reuse a parameter's local slot after its last read. A control with a constant initial value can therefore need a writable slot. Replacing every access by a constant would change the meaning of subsequent reads. The corrected linker initializes a local and maps all reads and writes to it.

The linker follows direct calls from the generated entry, removes unused functions, assigns new indices and rewrites call operands. It encodes the result and decodes the resulting binary for inspection. Tap imports seven scalar mathematical functions, `pow`, `cos`, `sin`, `exp`, `tan`, `log10` and `tanh`. Hiss imports none. The application no longer sends blocks to separate FM or weighting instances. The scalar imports still involve the host. Stereo SIMD also still runs on a CPU.

### 11.2 Which arrays must survive?

The decimator produces output frame `j` around input position `2j`. Its half-band filter reads the centre and odd offsets through 31 in both directions. Computing the centre sample is insufficient to produce an output until its future neighbours are available. The implementation retains the high-rate stereo voice through this pass. It can release that range after the last decimator read.

Later a grain operation accumulates samples into temporary storage. The moving loudness calculation also needs a window. The compiler verifies that these uses of the same scratch range do not overlap. Each use has to initialize its own data. Clearing a grain accumulator before writing the Radio voice would leave the next grain operation adding samples to the old voice.

![Memory ranges and imports in the F12 studio after a Bite edit](_assets/f12-dsp-memory.png)

*The scratch range starts at byte 683,096. Its length is 340,944 bytes, enough for 42,618 stereo frames of four-byte samples. The Radio voice uses 153,856 bytes of that space. The inspector shows allocated capacity. The caption below the listing shows the 18,015 valid frames of this performance.*

The complete Tap occupies 60 pages of 65,536 bytes, or 3,932,160 bytes. The previous stage library alone occupied 90 pages. The reduction is at least 1,966,080 bytes of Wasm linear memory. These counts exclude the JavaScript compiler, browser heap, display buffers, operating system and any final sample arrays retained by the player.

## 12. Test what the compiler emitted

The test in `F12-DSP-IR/scripts/04-edges.mjs` decodes a copy of the generated program and gives the test access to four internal functions. The production module keeps its two original exports. This allows a test to observe the signal before normalization and reverb can obscure the first wrong sample.

| Frame at 96 kHz | Left coefficient returned through the sample output |
| ---: | ---: |
| 0 | 0.9775070548 |
| 15 | 0.9775070548 |
| 16 | 0.9773858786 |
| 17 | 0.9773858786 |

The first diagnostic sample program returns the coefficient selected for its lane. A second returns the phase increment, which changes within the same interval. The original sample function then runs against the previous block renderer at block sizes 15 and 16. One split falls before the last frame with the old coefficient and the other just before the update. All 19,232 pairs of rounded samples agreed in each comparison.

A separate experiment sets every input sample to zero except one. For an impulse in the left channel at position 31, the first output receives the last positive-offset tap of the filter. Moving the impulse to 32 puts it outside the first window. The test calculates each expected output from the original filter coefficients, the stored Float32 result of filtering, the gain and the stereo mixing rule. It checks all 9,616 pairs for ten impulse locations, including the right edge. A block boundary inside the signal must never acquire the zero padding used at the physical ends.

Finally, the host tests compare both channels and all three animation envelopes across eight Tap settings, including a repeated setting. The four Hiss cases check both channels and the sampled gain. An incorrect reset can pass the first comparison and fail the repeated one.

## 13. What changed for the person using the editor?

| F12 action | Worker preparation | Rendering and output copies | Frames |
| --- | ---: | ---: | ---: |
| First default Tap | 375.2 ms | 37.3 ms | 18,015 |
| Change Bite to 0.61 | 4.1 ms | 29.4 ms | 18,015 |
| Switch to Hiss at 0.55 seconds | 16.3 ms | 0.8 ms | 26,400 |
| Reload the compiler view and open Tap | 352.9 ms | 37.4 ms | 18,015 |

The worker retains the previous sample source, job kind and ordered region names. If those still match, a control edit can write new values directly into memory. Each render resets the histories and makes transferable copies of the valid output ranges. Transferring the underlying instance memory would deprive the next edit of the storage it expects to reuse.

The first two rows measure different actions. They quantify the importance of reuse for this editor. They cannot tell us whether the new renderer is faster than the original one. For that question the host test runs both implementations on the same inputs, alternating order. After the first pair, the old render and copy times ranged from 15.77 to 19.05 ms and the new times from 16.22 to 17.97 ms. The timing evidence is inconclusive. The reduction in allocated memory is directly observable.

These worker timings exclude startup, queuing, transfer, paint and the time until the speaker produces sound. During Hiss the Web Audio clock advanced, the button changed to Stop and the context subsequently suspended. A microphone or a listener would be needed to measure the final acoustic result.

## 14. Why the full Noise room is a separate port

The compiler currently handles a finite Spark, Radio, Sits and Room Tap with seed 1, pitch zero and chaos 0.5, plus the Hiss example. In the F12 compiler view the existing Canvas pen still draws the character. The main Noise room creates a worker from `engine.js`. Opening Compiler changes which program runs.

The next experiment holds the character and controls fixed and changes just the movement. `F12-NOISE-PORT/scripts/01-coverage.cjs` reports 18,015 frames for Tap, 55,380 for Scan and 73,601 for Sleep. The current compiled template holds at most 62,778. The application also allows three bodies, which require a head, three body envelopes and a space envelope. Both storage dimensions must become functions of the composition.

To repeat the analysis, begin with `F12-DSP-IR` guide 01 section 10. The compiler sources are under `F12-NOISE-IR/scripts/lab`. Read `worker.js` for the lifetime of a compiled program, `graph.js` for the lifetime of a signal, `one/link.js` for the physical memory assignment and `audio/tap.c` for the loop that writes the actual samples. Compare `sources/edges.txt` with the device record `notes/hw-runs/2026-12-27-cycle54-gen3-dsp.txt`. The two measurements answer different questions.
