---
title: "F12-OS - Optimizing Noise from a button press to a stereo file"
aliases: [F12-NOISE-OPT, Measuring Noise voice pairing, A repeatable Noise export]
tags: [project, glimmung, audio, compilers, wasm, simd]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
ticket: F12-NOISE-OPT
revision: "8456d9f"
evidence: "772e89c"
---

# Optimizing Noise from a button press to a stereo file

The first time we pressed **Sleep**, the number of completed synthesis jobs rose from three to six. The second time it stayed at six. We could see the audio clock advancing and the sound device consuming frames on both occasions. If a change to the oscillator cut its execution time in half, which press could become faster?

Sleep in this experiment is a short sound in Exquisite Noise, the sound editor on Glimmung's Paper desktop. It has no effect on the laptop's power state. Each animated figure has a sound generator. Pressing a button asks the figures to perform a pattern of notes called a movement. The same movement can produce quite different computations depending on which figures are present, how the user has edited them and which sounds the editor has already generated.

A synthesis job computes sound samples in a background thread called a worker. The page counts the replies. A press can start work, wait for work already in progress or find a complete sound. Only the first two cases can benefit from faster synthesis. In the opening run, the three-character room finished the first round of work and the queue was empty before the second press. The editor could play the finished sounds again. We will use a separate, single-character experiment to measure the Radio oscillator.

> [!summary] What shipped on the Framework Laptop 12
> The worker can run two Radio notes in a single vector, retain part of a calculation across compatible edits and prepare independent sounds on two browser workers. The final worker saved about 12 ms on a fresh six-note Radio Sleep in two comparisons. No consistent saving emerged for the single-note Tap. The change that made the exported file reproducible was in the browser's mixer.

![The three-character Noise scene during the controlled browser replay](_assets/f12-noise-opt-room.png)

*The Chromium replay of the Paper panel. Tap is selected. The three characters produce a hit, a sustained sound and a repeated utterance. The lines in each button depict a movement. The caption below the cue controls gives the current durations and peak level. Use in Paper assigns a rendered sound to the desktop. The device measurements below come from separate runs on Glimmung.*

## What did a press request?

Start with the simplest arrangement, a single character with a Spark attack, a Radio body and a Room effect. The attack determines how the sound starts. The body supplies its pitched content. The effect adds the response of an acoustic space. These are choices in a recipe. A recipe specifies a family of sounds. To compute one member of the family we also need the particular sequence of random choices used for that performance.

All kit paths below start at `book/kern/devloop/` in F12-OS. In `js/services/desk/ui/noise.js`, `recipe` constructs a lookup key. It includes the job kind, relevant movement, solo selection and a signature of the character. The signature includes its parts, the connections between them, rounded weights and dial positions. `spec` also supplies a random seed. The seed determines a reproducible stream of choices once synthesis begins. It is absent from the finished sound's key. Even a call that constructs a new specification can end up playing an earlier result.

That distinction explains the three outcomes of a request in `player.js`.

1. A finished packet may already be available. The player moves it to the recent end of a bounded collection and returns it. The packet contains two sample arrays, a sample rate, data for the animation and, for certain sounds, an indication that playback repeats.
2. A request for the same key may be queued or running. A consumer can wait for that job. Raising the job's priority can change when it starts. The original dispatched seed still determines the answer.
3. A new job receives a numeric ID. An available worker receives the job type and resolved controls. The worker computes the samples and transfers ownership of the resulting arrays to the page.

These are the existing selection rules. A variation request through `cook` bypasses the finished lookup. It can still meet pending work for the same key. In the controlled replay, two additional requests joined job 8. A timing experiment that labels the return from every request a new synthesis would count three calculations where the worker executed one.

```mermaid
flowchart TD
    A["Press a movement"] --> B["Look up the character recipe"]
    B -->|finished| C["Packet on the page"]
    B -->|pending| D["Join the existing job"]
    B -->|absent| E["Send a resolved job to a worker"]
    E --> F["Run one WebAssembly instance"]
    F --> G["Transfer channels and animation arrays"]
    D --> H["Resolve waiters for this key"]
    G --> H
    H --> C
    C --> I["Schedule playback through Web Audio"]
    C --> J["Drive the figure from its amplitude envelopes"]
```

The player can keep up to 48 finished recipes. Each worker also has private memory. A result in one worker's memory is invisible to the other. A third form of reuse occurs when the page plays an existing audio buffer through Web Audio. Each layer answers a different question about identity. The first measurement must identify which layer supplied the result.

| Owner | What identifies a match? | What can be reused? |
|---|---|---|
| Player, finished | Recipe key, excluding seed | A complete performance including its level arrays |
| Player, pending | The same recipe key | The eventual reply to the original job, with its original seed |
| Individual worker | Identical source parameters **including seed**, plus valid storage | The attack and all body signals before the final mix |
| Audio playback | A reference to an existing audio buffer | Sample data, with new scheduling or volume settings |

A variation arriving during synthesis may therefore receive the pending performance. We preserved this behavior to compare the same application across builds. A policy in which the newest variation cancels its predecessor would need a separate decision about existing waiters.

We tested a different failure in a headless browser with simulated worker endpoints. One endpoint stopped with job 1 in flight. A late message from that endpoint left the finished collection unchanged. After the other endpoint completed job 2 it accepted job 1 with the original seed. The consumers received their own answers. When the remaining endpoint stopped, three outstanding promises rejected and the queue emptied. This test used the actual page queue and no synthesizer. Its trace is in `sources/worker-failure.json`.

## Follow one job into the generated program

The host is the development computer on which we compile Noise. The target is the browser running on Glimmung. The host reads the reference movement definitions and generates tables, compiles the signal processing code and packages a WebAssembly module with a JavaScript runtime. Opening the page requires none of the development tools.

The worker turns the character's movement into a score, an ordered set of timed events. An event can trigger a note. A layer collects a body's notes and applies its chosen connection to the preceding signal. The final mix determines what arrives at the output. An envelope records how the level of a signal changes over time so that the picture can follow it.

Consider the fixed Radio Sleep request with seed 1, neutral pitch, one body and a single layer. Its output has 73,601 stereo frames at 48,000 frames per second, or about 1.53 seconds. Each character part receives a sequence of levels measured over windows of 480 frames. For this sound there are 153 complete windows and 161 remaining frames. A final partial window brings the total to 154. Checking the sound samples without checking the envelopes would miss a character that stopped moving too early.

The host compiler now records the operations that produce this result. An **intermediate representation** is a description that the compiler can inspect and transform before choosing executable instructions. The representation in `host/noise/regions.mjs` records named inputs, a result, the clock at which the work is organized and effects that can constrain reordering. The compiler checks that earlier operations supply the values each later operation requires. Operations such as preparing the score also consume a random stream. For example, the random draw for the second attack must come after the draws for the first Radio note’s syllables. Swapping those draws assigns different values to the notes even when they write to separate arrays.

```text
resolved job
  schedule       → event times, durations and pitches
  head           → attack samples
  layer          → body samples after connection and motion
  dry            → ordered sum, grain blend and saturation
  space          → effect contribution
  mix            → combined stereo signal
  master         → filtered and level-adjusted samples
  finish         → trimmed length and final fade
  envelope       → per-part level arrays for that length
```

The first three operations form the reusable prefix. With expansion disabled, a compiled function performs that group. With expansion enabled, the host emits the schedule directly into the calculation. The frame operations in `effects.mjs` expose more detail. Their input and rounding descriptions determine whether the compiler can generate one loop or needs two.

There is a deliberate limit to this representation. A region can still call a substantial C function. The compiler does not derive a complete arithmetic graph of the room simulation or of every instrument. The Radio sample calculation goes deeper. Its JavaScript function becomes a circuit in Compiler Toolkit, which can inspect the individual arithmetic operations, the states they read and the next states they commit. The linker inserts that generated code into the surrounding WebAssembly program. The worker executes one linked module. The full design of the sample interface is in [[PROJECT REPORT - Compiler Toolkit - When two voices can share a WebAssembly instruction]].

### Passing a resolved job to WebAssembly

The page sends a JavaScript object. Inside the worker, the runtime packs a resolved request into 24 double-precision slots. Slot 0 selects the job. For a hit, the next fields select a seed, movement and solo part. Slots 4 through 9 carry pitch, space send, motion, bite, grain and chaos. Slots 10 through 18 identify the head, effect, body count and up to three body and connection pairs. Five gain slots complete the record. The record represents one invocation. The code responsible for transforming it is shared across invocations.

A worker copies the slots into its module's linear memory, a byte array addressed by integer offsets. The exported function returns the address of a small result record. That record contains the left and right offsets, frame count, number of envelopes and their offsets. The runtime obtains the current memory buffer after execution because the module can grow it. It copies the output into arrays that the worker can transfer. Subsequent jobs can then reuse the module's scratch memory.

## What the profiler can distinguish

A clock around the exported function measures everything inside the module, including work done while other routines are active. Consider a convolution, the calculation that combines a signal with the response of a room. It calls a fast Fourier transform to express the signal in terms of frequency components. A transform also runs while preparing the room's response. Adding transform time to the full elapsed time of convolution and preparation would count some work twice.

In a diagnostic build, a region reports entry and exit to the worker. Every worker maintains its own stack of active calls and reads its own `performance.now()` clock. A call's **inclusive time** runs from its entry to its exit. Its **exclusive time** removes the inclusive times of its direct children. Those children are sequential within one worker, so their intervals do not overlap.

```text
on entry
    push a record containing the current time and zero child time
on exit
    remove the matching record
    elapsed = current time − start
    charge elapsed − child time to this operation
    add elapsed to the direct parent's child time
```

The sum of exclusive times should recover the outer interval, apart from floating-point rounding. The fixed-seed test in `host/noise/edits.test.mjs` checks this identity. Summing times from two workers would instead measure activity that may overlap. The time to receive both replies is a separate observation on the page.

In the instrumented host run, the most expensive named operation depended on the input. The table gives the two observations for each repeated request, in opposite build orders. Each number is exclusive wall time in milliseconds. Each Tap and Glass row is the sum for one repeated job. Each room entry sums the eight jobs in one repeated sequence, including the scene’s initial requests, a pitch edit and repeated work. The two columns show individual sweeps. Reversing the order of builds in the second sweep gives a simple check on whether the first build always pays the largest initialization cost.

| Request | Operation | First sweep | Reverse sweep |
|---|---|---:|---:|
| Radio Tap | Loudness weighting | 12.98 | 12.42 |
| Radio Tap | Motion | 11.90 | 12.16 |
| Radio Tap | Body | 5.68 | 5.97 |
| Glass Sleep | Body | 627.97 | 584.95 |
| Glass Sleep | Rate conversion down | 42.23 | 38.36 |
| Three-character room | Fourier transforms | 267.65 | 277.30 |

For Radio Tap, even eliminating the body entirely would leave both weighting and motion. Glass Sleep suggests a different next investigation. The earlier import counter recorded more than 21 million calls to sine on the repeated Glass job. The body timing narrows the location of the cost. Neither measurement establishes the cost of each sine call.

The diagnostic worker pays to cross the boundary to the clock. The installed worker omits the timing import. The on-device results below use ordinary workers. The Sound tab in **Program** lists the compiled regions and separately names the last reply, its paired step count and its memory extent. A selected recipe need not have produced the last reply.

## Two notes can advance together even when they begin at different times

A vector instruction applies an operation independently to several values. Each position is called a lane. WebAssembly's `f64x2` holds two double-precision values. The old Radio calculation used the lanes for the two stereo channels. The channels had different filters but the same input waveform. Both lanes advanced identical oscillator phases.

The revised calculation uses lane zero for one note and lane one for another. Each note computes one waveform and passes it through its own left and right filters. To see why that is legal, separate the calculation of a note from its placement in the final signal. The two notes need private histories. Their first samples do not need the same destination index. Each note advances from local step zero. Mixing later adds the two arrays at their respective offsets in score order.

The data below came from tracing the actual high-rate loops. The first column of numbers counts positions at the output rate of 48 kHz. The second counts iterations at the internal rate of 96 kHz. Adding an onset directly to a loop length would mix the two units.

| Radio Sleep event | Onset in output frames | Internal steps | Syllables |
|---|---:|---:|---:|
| 1 | 0 | 34,752 | 1 |
| 2 | 6,550 | 34,752 | 1 |
| 3 | 14,085 | 34,752 | 1 |
| 4 | 21,977 | 34,752 | 1 |
| 5 | 31,214 | 34,752 | 1 |
| 6 | 43,297 | 38,592 | 3 |

Pair adjacent events. The first two pairs finish together. The last pair runs 34,752 steps and leaves a further 3,840 for event six. The complete set has 212,352 original steps. Three common prefixes supply 104,256 paired iterations covering 208,512 original steps. About 98.2% of the work measured in **note iterations** can be paired. That percentage says nothing about the fraction of elapsed time saved. Both voices still need controls, two filters and output stores. The mixer and room continue to run.

One subtle dependency precedes all of this arithmetic. A note consumes a random draw while deciding its attack. Preparing the Radio syllables consumes further draws. Generating both attacks first would change the second note and the random state left for the next layer. The implementation finishes preparation of A before it constructs B. Only then does it run the independent steps together.

```text
prepare A, consuming the random stream
prepare B, continuing the same stream
for each index smaller than both local lengths
    obtain the two sets of controls
    update the two independent phases and four filter histories
    store a stereo result in each note's own buffer
if one note remains
    transpose its history and resume at the next local index
convert each note to the output rate at its own endpoint
add A at its onset, then B at its onset
```

Each channel filter carries two numbers from one step to the next. The paired step stores six vectors, with the same orientation in each. For instance, the left channel of B needs the second element of the third and fourth vectors. In the following layout A ends first.

```text
Paired state                       Surviving B in stereo layout
carrier      [phA, phB]       →    [phB, phB]
modulator    [pmA, pmB]       →    [pmB, pmB]
left first   [l1A, l1B]       ┐
right first  [r1A, r1B]       ┘    [l1B, r1B]
left second  [l2A, l2B]       ┐
right second [r2A, r2B]       ┘    [l2B, r2B]
```

The diagram groups fields by destination. In memory the left states are consecutive, followed by the two right states. A control update occurs every 16 local steps. The remaining note needs both filter states from the correct lane. The original stereo loop expects a different layout. `radioSuffix` takes the surviving carrier phase and modulator phase and duplicates each across channels. It places the two first filter states into one left-right vector and the two second states into another. It also resumes the existing local index. Restarting the index at zero would restart control updates and change the sound despite a correct copy of the histories.

The direct test in `radio-pair.test.mjs` uses internal lengths 226 and 258 in both orders, plus an equal pair. The difference leaves 32 steps, enough to exercise the 31-sample lookahead of the rate converter. The common length is not aligned to the 16-step control interval. The test can therefore expose mistakes hidden by a handoff exactly on a control boundary. It also presents a scalar argument in place of a paired one and checks that linking refuses it.

## What the other switches changed

The most useful unit of work for an optimizer is often smaller than an instrument. Consider the coefficient `1 − exp(−16 / (tau × 96000))`. The time constant `tau` belongs to a syllable. The other inputs are constants. Evaluating the coefficient at every control update repeats the arithmetic. We can compute it when that syllable is prepared and look it up at the original update time. The evolving filter state still advances at its original rate.

The rate analysis in `options.mjs` is deliberately small. It takes the latest availability of the inputs to this pure expression. It does not discover arbitrary loop invariants in C. A different optimization exploits knowledge of the selected body to call Radio directly. A zero decibel trim can also supply the exact linear multiplier one. Eliminating a muted layer wholesale would be unsafe because another layer can consume that signal through a connection before it reaches the final mix.

A second example concerns memory traffic. The grain process makes a separate buffer of fragments of the earlier sound. Once that buffer exists, blending and saturating a particular frame use no other frames. The compiler can place both calculations in one loop. The original blend stored a single-precision value. A temporary double retained until after saturation would silently change the input to the nonlinear operation. The generated loop therefore converts the intermediate to a float even when the intermediate array write disappears.

```text
blend = dry[i] × (1 − 0.55 × grain × ramp) + grains[i] × grain
rounded = float32(blend)
dry[i] = float32(tanh(rounded × 1.5) / 1.42 × fade)
```

At a value of one, the next larger representable single-precision number is one plus two to the power −23. Adding two to the power −25 to one rounds back to one in single precision. A double would retain the increment. This example explains why a strict compiler must know about the missing store even when a particular musical example happens to sound unchanged.

The vector math experiment keeps the existing definition of sine. Instead it computes two independent outputs of the half-band filter that reduces the sample rate. Each result uses its own center and neighbors up to 31 samples away. The vector loop runs only where both neighborhoods fit. The edges retain the scalar calculation, and the order of additions within each lane stays unchanged. The room convolution also releases the second spectrum after its final use and interpolates directly into the result arrays. These changes reduce scratch storage without keeping an aliased input alive past its last reader.

The compiler's switches and their limits are recorded alongside each named build. Here is how to interpret them.

| Switch | Observable change | Boundary that remains |
|---|---|---|
| `profile` | Nested region timings | Instrumentation changes cost |
| `expand` | Exposes score, attack and layers, plus frame operations | Several kernels are still compiled C calls |
| `rates` | Precomputes the Radio smoothing coefficient | Control phase stays local to each note |
| `specialize` | Uses direct Radio dispatch and constant unity gain | Other instruments retain their existing dispatch |
| `fuse` | Combines blend and saturation | Requires the frame descriptions and float conversion |
| `vectorMath` | Pairs neighboring conversion outputs | Retains scalar host math imports |
| `voices` | Packs independent Radio notes | Other bodies keep their own algorithms |
| `reuseStorage` | Writes interpolation results in place in their destination | Convolution input storage remains live through its final read |
| `incremental` | Retains the most recent hit's source buffers | Private to one worker and one exact set of source inputs |
| `parallel` | Uses two workers and requests export parts concurrently | The operating system decides where threads run |

A separate `sharePhase` control computes the shared excitation with scalar arithmetic. It lets us ask what pairing contributes after removing a duplicated oscillator. The release enables every row of this table except `profile`. The extra scalar control is outside the table. Profiling and the separate scalar control remain available in experimental builds.

## Why a gain edit can change the length of the result

After source generation, the worker has individual character signals. The dry mix reads their gains. Subsequent stages can trim the signal and recompute the level envelopes to the resulting length. If the user changes a gain while keeping the source calculation identical, the old signals can remain valid even when the previous output length is wrong.

In `room.c` the worker keeps the previous prefix above the permanent room responses. It saves the memory extent, pointers to the input signals and the random generator's value immediately after the last layer. The worker’s key includes the seed in slot 1. It uses the resolved input bits through slot 18, omitting solo, space send and grain. These controls and the remaining gain slots take effect downstream. The cache also checks that the area reserved for room responses ends at the same address. A new response can extend that area and occupy the old signal memory. Loop jobs and Hall invalidate the retained prefix before reusing the space.

```text
Increasing byte addresses →
[fixed responses][attack and layers][mix and temporary storage]
                 ^ saved base       ^ saved end

If another response extends into the old attack buffer, the
next base is different. The old pointers cannot be used.
```

The fixed-seed edit test shows the consequence. The first row retained 2,764,800 bytes. A later row with a different source pitch replaced that entry. Returning to the original pitch then required another render.

| Change from the fixed recipe | Reused sources | Output frames |
|---|---|---:|
| First Radio Sleep | No | 73,601 |
| Gains set to 0, −2 and 1 dB | Yes | 73,920 |
| Space send set to 0.1 | Yes | 70,093 |
| Grain set to 0.01 | Yes | 72,435 |
| Solo body | Yes | 67,412 |
| Original controls again | Yes | 73,601 |
| Pitch raised by one semitone | No | 72,859 |
| Original pitch again | No | 73,601 |

Every row was checked against the JavaScript reference, including the animation arrays. This demonstrates a legal reuse boundary. It does not show that an arbitrary mouse drag will receive that saving. The editor can request a new random variation, and the next job can go to another worker. The experiment preserved both behaviors. Reusing an earlier variation by dropping the seed from the worker's key would change what the user requested.

## How an unchanged mixer failed an exact comparison

In the first Chromium replay, the full mix differed even when we ran the original worker twice. The individual stereo tracks agreed. That observation narrowed the investigation to operations performed after the tracks were generated. It also eliminated a possible explanation that the new paired oscillator produced different sound samples.

A mixer adds contributions from several sources. Floating-point addition rounds intermediate sums. Suppose three single-precision inputs are 1, −1 and a positive value smaller than the distance from one to the rounding midpoint above it. Adding the first two gives zero and preserves the small value when it is added last. Adding the small value to one first can lose it. The final sum can then be zero.

The original offline graph permitted several connections to feed one input. The unchanged-control experiment did not disclose the browser's internal traversal order. It did show that the discrepancies disappeared when we constructed explicit two-input sums for the dry mix and the room send. The order in which we construct strips now determines the grouping. The live desk continues to use its existing connections. We did not test live playback for byte identity, and the offline result cannot establish it.

Export also has to preserve the mapping between a completed packet and the character that requested it. The page starts independent requests concurrently with `Promise.all`. The result array remains in request order. The test delayed a reply so the page observed IDs 1, 2, 3, **5, 4**, 6, 7, 8. Each worker retained its own memory and transferred the output arrays. The page still applied the correct position and delay to each character.

The final replay recorded 28 requests, eight worker dispatches and a 4,052,532-byte ZIP. All eight channel digests, covering the full stereo mix and three stereo tracks, agreed with the ordered control. The archive also agreed byte for byte by digest. This claim applies to the pinned Chromium replay. The laptop test checked that the Files service acknowledged the complete ZIP. Those observations test different boundaries.

## Separate the instruction, the worker and the processor

The host experiment built fifteen variants and checked 660 packets against the original JavaScript implementation. The four workloads were Radio Tap, Radio Sleep, Glass Sleep and the three-character room. The room contributed eight jobs per replay. Each build ran in two orders, each with an empty instance and a repeat. Thus 15 × 2 × 2 × (1 + 1 + 1 + 8) gives 660 comparisons. This experiment used an earlier snapshot of the optimization work. The later release had its own 65-job comparison and browser replay.

The 65-job release check in the F12-NOISE-PORT ticket's `scripts/03-room.cjs` covers all 26 movements, body and space choices, connections, solos, layers, loops and extreme control settings. For each resolved job it checks the sample rate, loop status, channel and envelope lengths, and every element with `Object.is`. Even a change from negative zero to positive zero would be visible to the checker.

### A host control with unchanged arithmetic

A direct worker benchmark cannot measure additional processors merely by setting a switch called `parallel`. In fact that row in the host comparison runs the same WebAssembly computation as the baseline. The parallel flag only changes what the page does. The host called a single instance synchronously. The baseline took 290.63 and 249.89 ms of thread CPU time for the repeated Radio Sleep. With the parallel flag the same arithmetic took 231.82 and 208.94 ms. This variation alone could make an inactive switch appear effective. Similarly, repeating the exact same input made incremental reuse look particularly good. In one sweep the Radio Sleep thread CPU time fell from 290.63 ms to 50.45 ms. On the complete room sequence, intervening requests could replace the retained signals. There was no similarly clear room-wide result.

### Compare the same request in the laptop browser

On the laptop we first kept the operating system's distribution of work disabled. A temporary service supplied the builds under separate URLs. The browser posted one request to a worker and stopped its clock when the reply arrived. We changed the random seed between trials and used the same seed in each build under comparison. The first request was separated from the subsequent four. Reversing the variant order on successive requests gave each build a turn on either side of the comparison.

The early paired Radio build reduced the six-note time by 7.1, 13.5, 13.7 and 20.9 ms relative to its baseline. Its median saving was 13.6 ms. The paired build also beat the control that merely removed duplicated phase arithmetic. Those comparisons concern one pass. To decide what to install, we compared the complete release with the asset that had been on the laptop, taken from F12-OS revision `b13e10a`.

| Request | First comparison, median saved | Second comparison, median saved |
|---|---:|---:|
| Radio Tap | −3.15 ms | −0.2 ms |
| Radio Sleep | 12.45 ms | 12.7 ms |
| Glass Sleep | 0.3 ms | 14.9 ms |

A positive number means the new worker replied sooner. The second experiment included additional candidate builds. Radio Sleep improved in all eight warm pairs. The other two workloads give less confidence. A developer interested mainly in Tap should investigate weighting, motion and worker startup before extending the Radio pairing algorithm.

We also saw an apparent startup regression. Both original comparisons created the workers together and put the previous build first for the first request. Its first Tap took 73.0 and 84.6 ms. The release took 119.1 and 131.6 ms. In a follow-up we created one worker at a time, alternated which build started first and terminated each worker after two requests. In that arrangement the release finished the first request sooner in all four pairs. The second request was slower in three pairs. Placement had also changed by then. We cannot assign the reversal to startup order alone. We can say that quoting either first measurement as the cost of compiling the new module would be unjustified.

### Where two browser workers actually ran

A browser worker is an independent execution context. It can run while the page handles input. The kernel decides which processor receives the corresponding runnable thread. In Glimmung, `bench.spread` controls whether eligible programs can compute on additional logical processors. The rule `browser: "threads"` permits the browser's helper threads to leave the first processor and keeps its main thread there. Helpers return for kernel work.

For the placement experiment we ran two independent Radio Sleep jobs. In the serial condition the second was sent after the first reply. In the concurrent condition each was sent to its own worker. Both conditions had the same two workers available. The values are medians of the elapsed time until both replies arrived.

| Kernel policy | Serial | Concurrent |
|---|---:|---:|
| Distribution off, first control | 324.7 ms | 324.4 ms |
| Two small logical processors eligible | 1,509.4 ms | 820.2 ms |
| Distribution off, second control | 327.9 ms | 322.4 ms |
| Two large logical processors eligible | 305.1 ms | 197.8 ms |

The small processors demonstrate why a speedup ratio can mislead. Concurrent execution there substantially improved on serial execution there. It still took more than twice as long as running the jobs one after another under the original policy. No measurements in this experiment isolate frequency, contention or the cost of returning to the kernel as the cause.

We enabled the large-processor rule for the running desktop. In the application check, the kernel charged browser activity to logical processors 2 and 3. The counters include other browser helpers. Two logical processors also need not mean two physical cores. We can verify use of both logical processors without attributing every interval to a particular job. The policy applies to browser helpers generally and expires at a kernel restart. A permanent change would require evidence about energy consumption and other browser tasks.

## The application check

The installed build is F12-OS `8456d9f` with the circuit changes through CTK `ba1abe7`. Generation 6 reported an 8,025,176-byte kernel with CRC `14bbd2db` on the card. HTTP reads of the worker, player and editor matched the local files byte for byte. The worker module itself contains 142,400 bytes of WebAssembly. Its JavaScript file also contains the score tables, runtime and encoded module.

On Paper, the application listed two workers and 26 movements. We opened both Program views, played Sleep, repeated it and assigned the result for desktop cues. Muting, restoring and clearing that assignment worked. Saving one movement and saving all 26 completed with the queue empty. The sound service's cumulative count of frames replaced by silence was 3,169 before playback and 3,169 after the test. Its output position advanced. This is evidence that the counter did not increase during the observed interval. There was no separate listening test or physical measurement of speaker onset.

If I were repeating this project, I would keep three controls from the start. First, replay an unchanged full export twice, before comparing any compiler changes. Second, compare a scalar implementation that already removes duplicated arithmetic before assigning a gain to vectorization. Third, compare the fastest serial placement against the proposed parallel one. All three controls changed what the results allowed us to conclude.

## Reproduce a decision

The device logs and release results are at F12-OS `772e89c`. Use the closed ticket on main for the revised timing script and the additional worker failure test. The project keeps compiler sources under `book/kern/devloop/host/noise`, application files under `book/kern/devloop/js/services/desk/ui` and experiments under `ttmp/2026/12/27/F12-NOISE-OPT--measure-and-optimize-noise-synthesis`. The principal records are `sources/host-ablations.md`, `sources/release-tests.txt`, `sources/replay/release.json` and the cycle 54 generation 5 and 6 logs in `notes/hw-runs`.

The following check uses the recorded laptop results. It needs Python 3 and the F12 checkout, and it sends no requests to the laptop.

```sh
p=ttmp/2026/12/27/F12-NOISE-OPT--measure-and-optimize-noise-synthesis
python3 "$p/scripts/07-summary.py" \
  notes/hw-runs/2026-12-27-cycle54-gen5-noise-opt-release.txt
```

Look for `radio sleep dispatch`. The four savings should be 6.5, 14.1, 10.8 and 17.9 ms. Sorting them puts 10.8 and 14.1 in the middle. The average of the two middle differences is 12.45 ms. The script computes this median before rounding the result for display. The extra decimal comes from averaging two values and does not indicate finer clock resolution. Comparing separately sorted times could combine different notes.

To inspect the reuse decision, run the following from the F12 root with the Compiler Toolkit workspace installed, Node 24 and Clang's WebAssembly tools available. Adjust the checkout path if needed. A named output keeps this experiment separate from the shipped worker.

```sh
h=book/kern/devloop/host/noise
ctk=../go-go-golems/compiler-toolkit
flags=profile,expand,rates,specialize,fuse,vectorMath,voices
flags=$flags,reuseStorage,incremental,parallel
SHORT=1 tools/careful.sh node "$h/build.mjs" "$ctk" /tmp/edit.cjs "$flags"
SHORT=1 tools/careful.sh node "$h/edits.test.mjs" /tmp/edit.cjs
```

Predict what will happen when the gain changes, then when the pitch changes. The gain row should retain the source signals, produce a new length and execute zero paired steps. The pitch row should execute the paired loop again. Together those observations explain which calculation was saved. They leave a separate question for an interactive test. How often does an actual editing session send the same resolved seed back to the same worker?
