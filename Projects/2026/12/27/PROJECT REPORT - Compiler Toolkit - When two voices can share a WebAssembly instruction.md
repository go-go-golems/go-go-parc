---
title: "Compiler Toolkit - When two voices can share a WebAssembly instruction"
aliases: [CTK-OPT-001, Per-instance sample inputs, The Radio voice pair]
tags: [project, compiler-toolkit, wasm, simd, audio, glimmung]
type: project
status: complete
created: 2026-12-27
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
ticket: CTK-OPT-001
revision: "ba1abe7"
---

# When two voices can share a WebAssembly instruction

A sound editor called Exquisite Noise runs on Glimmung, the operating system for the Framework Laptop 12. In the editor, pressing **Sleep** on a character called Radio requests a sound made from six notes. Each note has its own pitch and duration. The last two notes in one recorded request required 34,752 and 38,592 internal sample steps respectively, at 96,000 steps per second. Can one instruction advance both notes? What should the program do when the shorter note ends?

A **voice** is the computation that generates the samples of one note. It carries values forward from one instant to the next. We changed the circuit compiler in Compiler Toolkit (CTK) so that two voices can supply different values to the same instruction at every instant. The host test compared both outputs and all six persistent values of each voice against separate computations. All 586,752 comparisons agreed.

> [!summary] What the experiment establishes
> A paired calculation can preserve these two voices through the point where their durations diverge. The test used Radio's actual arithmetic, recorded loop lengths and deliberately chosen control values. The compiler can also explain when to keep two computations in order. A separate test on the laptop measured a median saving of 13.6 ms for Radio Sleep over four matched requests. That number describes the complete worker request for one workload.

## Predict the second value before inspecting the compiler

An oscillator produces a repeating signal. Its **phase** records the position within the cycle. On each step the oscillator adds an increment that depends on pitch. A higher pitch traverses more of the cycle in the same interval. For now we only need the addition. We can leave phase unwrapped and use convenient numbers.

Suppose A starts at phase 0 and B starts at phase 10. At the first step A adds 2 and B adds 3. Their new phases are 2 and 13. At the second step A adds 5 and B adds −1. The answer is 7 and 12. A program that always uses the first voice's increment for both voices produces a different trace.

| What the program reads | Initial phases | After step 1 | After step 2 |
|---|---|---|---|
| The current pair of increments | 0, 10 | 2, 13 | 7, 12 |
| A's current increment for both voices | 0, 10 | 2, 12 | 7, 17 |
| The first pair of increments forever | 0, 10 | 2, 13 | 4, 16 |
| The original phases at the start of every step | 0, 10 | 2, 13 | 5, 9 |

The last two errors pass the first check. Changing both increments on the second call tests two independent properties. The old phase must survive a call. The old increment must give way to the next input.

In CTK, a **kernel** is the program for one such step. The circuit compiler accepts a restricted form of JavaScript. The top-level variable below declares persistent state. The function parameter receives a new value from the caller. The compiler reads the source text and uses the directive to identify the function to translate.

```js
let phase = 0
function tick(unused, step) {
  "use kernel"
  phase = phase + step
  return phase
}
```

The unused argument is deliberate. Imagine another calculation in the function that an optimizer proved unnecessary. A caller compiled separately can still pass that argument. If the compiler renumbers the remaining arguments by inspecting only the surviving operations, the value of `step` can arrive in the wrong slot.

In the API, **per-instance** means one value for each copy of the calculation, here one per voice. A single copy of the executable program in memory can process both. The computation proceeds in three stages. The compiler chooses how to represent the inputs of one step. The caller groups independent steps and supplies the correct histories. When one voice finishes, the caller converts the other history and continues from its last committed value.

## Where the second increment used to disappear

WebAssembly (Wasm) is the executable format used by the sound generator. Its `f64` type represents one double-precision number. A `v128` holds 128 bits. An instruction such as `f64x2.add` interprets those bits as two separate 64-bit numbers, called lanes. One instruction performs two additions. This is an instance of single instruction, multiple data, or SIMD.

The compiler already emitted this addition. In the earlier experiment in CTK-OPT-001, `scripts/02-trace.mjs` printed the following operations for a kernel with a single argument named `step`. Compiler Toolkit calls this lower-level program representation Mid. A name beginning with a percent sign denotes the result of a calculation or a function argument.

```text
%3 = v128.load %0, align=8
%4 = f64x2.splat %2
%5 = f64x2.add %3, %4
v128.store %1, %5, align=8
v128.store %0, %5, align=8
```

The first two arguments are byte addresses into an array of memory owned by the Wasm instance. Argument `%0` points at the old phases. Argument `%1` points at the results. The first operation reads both phases. The second copies the single increment in `%2` into each lane. That operation, called a broadcast, explains exactly how the first row of results could become the second row.

An ordinary stereo calculation has good reason to do this. The two lanes can represent the left and right channels of one sound. Both channels hear the same pitch. Two independent notes, however, may have different pitches. In the old calling convention there was only one number to supply. A more sophisticated arithmetic optimizer would still have only one number.

In the first prototype, the host stored two increments in a second state field. Holding the pair fixed at 2 and 3 gave the expected 4 and 16 after two steps. This established that the vector addition worked. It cost a persistent 16-byte field and left the caller responsible for changing state whenever a new input arrived. Changing the argument type directly lets the program express the different lifetimes of the two values.

## The change to the calling convention

The circuit front end builds a graph called CK. The nodes in this graph identify inputs, state reads, arithmetic, outputs and the next values of the state. The front end also records the names in the source signature. The optimizer can eliminate an unused node while keeping the ordered list of declared inputs.

In `apps/circuit/src/lower.ts`, `sampleBinding` now records the choice for each name. For the example with an unused input, the emitted function still takes four arguments.

| Function position | Role | Wasm type | Meaning |
|---|---|---|---|
| 0 | State address | i32 | Two persistent phases |
| 1 | Output address | i32 | Two returned phases |
| 2 | Ordinary input 0, unused | f64 | Slot retained from the declaration |
| 3 | Ordinary input 1, step | v128 | Increment A followed by increment B |

The following code runs from the Compiler Toolkit root with the workspace dependencies installed. Use Node with `--conditions=ctk-source --input-type=module` on standard input. The `compiler` call constructs a graph of compilation stages. Requesting `opt` runs the front end and optimizes CK. Inspecting the binding requires no code generation.

```js
import {compiler, sampleBinding, lowerSample}
  from "./apps/circuit/src/index.ts"

const js = `let phase = 0
function tick(unused, step) {
  "use kernel"
  phase = phase + step
  return phase
}`
const k = compiler({js, strictZero: true}).get("opt").kernel
const voices = {axis: "voice", perInstance: new Set(["step"])}
console.log(sampleBinding(k, voices).inputs)
const pair = lowerSample(k, voices)
const one = lowerSample(k, {...voices, shape: "f64"})
console.log(pair.midText, one.midText)
```

Both compilations use the same CK kernel. The paired version consumes the vector argument directly. Its state and output fields occupy 16 bytes each. The scalar version consumes doubles and uses eight bytes per field. The compiler reuses its existing arithmetic emitters for both forms. A calling program can choose to advance one complete stereo voice with scalar arithmetic, which gives us a useful comparison later.

### Why the test has two Wasm modules

JavaScript cannot directly supply a `v128` argument to this exported Wasm function. The design proposed generating a test wrapper alongside the sample in the same module. The implementation made a different choice. The wrapper imports the exported function from the actual production module. Its declaration is independent of the compiler's input binding. This allows the Wasm runtime to check the types before any samples are computed.

```mermaid
flowchart TD
  J["JavaScript test"] -->|write increments at byte 32| S["Caller staging memory"]
  J -->|initialize phases at byte 16| H["Kernel state"]
  S -->|load v128| W["Wasm test wrapper"]
  W -->|two addresses, one double, one vector| K["Imported sample function"]
  H -->|read old pair| K
  K -->|write phases at byte 16| H
  K -->|write results at byte 64| R["Kernel output"]
  R -->|compare both lanes| J
```

There are two memories. The wrapper reads the increment pair from its own memory. It passes the vector by value and the two byte offsets as integers. The sample function interprets those offsets in the kernel's memory. An offset has meaning only relative to the memory where a load or store executes.

Before the compiler change the new test stopped during instantiation.

```text
WebAssembly.Instance(): Import #0 "kernel" "sample":
imported function does not match the expected type
```

That failure is useful evidence. Both signatures had the same number of arguments. Their fourth arguments had different types. After the change the caller supplied both pairs and observed [2, 13] and [7, 12]. The same test passed with the optional Mid optimizer enabled and disabled.

A type check leaves one question open. A pair of channels and a pair of voices are both `v128`. The F12 build therefore also checks the axis, ordinary argument names and positions, state order and shape in `host/noise/link.mjs`, relative to `book/kern/devloop`. The generator on each side still has to place A before B.

## Changing the unit of parallel work

Radio computes a signal and then applies different filters to it for the left and right channels. Its carrier oscillator has a phase named `ph`. A second oscillator with phase `pm` changes the angle supplied to the first sine calculation. The amount of this modulation varies with a control named `I`. A simplified excerpt from `radio-pair.js` shows where both channels get their signal.

```js
ph += w
pm += w * r
const x = Math.tanh(1.7 * Math.sin(ph + I * Math.sin(pm))) * g
```

Here `w` is the phase increment, `r` sets the relative speed of the modulator and `g` scales the result. Each channel's filter reads `x`, two remembered values and three coefficients. Together the two channels require four filter histories. Each invocation now advances the two phases once and passes the same signal to both filters.

That sharing depends on the original two channels starting with identical phases, using identical increments and applying the same operations in the same order. Equal phases plus equal increments remain equal at the next step. By induction the channels agree up to the point where the filter coefficients differ. A design with deliberately detuned left and right oscillators would need distinct phases. CTK relies on the author of the kernel to express this sharing correctly.

With two voices the new state layout follows directly. Every row occupies 16 bytes.

| Offset | Field | First lane | Second lane |
|---:|---|---|---|
| 0 | Carrier phase | A.ph | B.ph |
| 16 | Modulator phase | A.pm | B.pm |
| 32 | Left history 1 | A.ls1 | B.ls1 |
| 48 | Left history 2 | A.ls2 | B.ls2 |
| 64 | Right history 1 | A.rs1 | B.rs1 |
| 80 | Right history 2 | A.rs2 | B.rs2 |

A pair of result vectors carries [A.left, B.left] followed by [A.right, B.right]. The original layout stored four vectors for each voice, including a duplicate of each phase across the stereo lanes. Two such histories take 128 bytes. Six vectors take 96 bytes. This difference describes the history fields alone. The paired caller also has to keep two output buffers live until it can mix them.

| Calculation | One call advances | State held for that call | Used for |
|---|---|---|---|
| Original stereo | One note with a left lane and a right lane | Four vectors, 64 bytes | Baseline and F12 suffix |
| Shared scalar | One note with two explicit filters | Six doubles, 48 bytes | Control and CTK probe suffix |
| Paired voices | Two notes, each with both filters | Six vectors, 96 bytes | Common prefix |

The ten per-voice arguments in declaration order are `w, r, I, g` and two triples of filter coefficients, left then right. Each argument in the paired call has the same orientation as the histories, [A, B]. Shared scalar uses one double for each of those ten arguments. The original stereo call also receives one set of controls but duplicates the phase calculation across channels.

There are two separable experiments. Computing one excitation per voice can save duplicate work even in scalar code. Packing two voices can then change how many instructions execute. Comparing the paired implementation only against the original stereo arrangement would leave us unable to say how much each change contributed.

## Deciding which operations may run together

The relevant dependency is the one crossing the proposed pair. A phase depends on the same voice at the previous instant. Putting two voices side by side preserves that order. Pairing successive instants of one voice would break it. Consider two points with coordinates (1, 2) and (4, 3). Scaling each coordinate by two and then adding (10, −1) gives (12, 3) and (18, 5). CTK's test supplied the two x values in one vector and the two y values in the other. It received x values [12, 18] and y values [3, 5]. Neither calculation used the other point.

Now compute each x by moving halfway from the previous result to the next input. Starting at zero, the first result is 0.5. The second depends on that 0.5 and gives 2.25. Using the original first input instead would give 2.5. This dependency is visible as a state field in CK. The planner conservatively keeps a point sequence with state in order.

The circuit application now exposes `sampleSchedule`, a lazy computation built with the toolkit's existing stage graph. It plans two finite runs of one solver-free step. Each voice owns private history. The caller supplies the two lengths, changing arguments, complete memory access ranges and any effects that must stay ordered. The planner checks for a write overlapping another copy's read or write in the same allocation. Two read-only uses of the same table are harmless. In the test, the two result records initially occupy byte ranges [0, 16) and [16, 32) of the same allocation. Moving the second record to [0, 16) produces the refusal `overlapping access to out`.

A random number generator illustrates why these declarations matter. If A and B take values from the same stream, alternating their draws changes which numbers belong to A. The caller can declare a shared generator as an ordered effect, or prepare all independent controls in their original order before entering the paired region. The compiler cannot discover arbitrary behavior in the enclosing application from the arithmetic kernel.

```mermaid
flowchart LR
  K["CK kernel"] --> D["Check history, effects and overlaps"]
  T["Trial with two runs"] --> D
  T --> B["Bind input options"]
  B --> I["Inspect variation on request"]
  K --> I
  D --> P["Choose spans and price them"]
  P --> V["Paired step if required"]
  P --> S["Scalar step if required"]
  B --> V
  B --> S
```

A developer can request the decision or a list of dependencies without generating either module. The name `trial` serves two purposes in the next example. The graph stage named `trial` holds the caller's request. Its field `packing: "trial"` asks to attempt every legal pair for measurement. The request uses an array of input names. The graph converts that array to the set consumed by the emitter.

The following continuation of the earlier JavaScript example models private phase storage and private result arrays. The increments arrive by value. The byte ranges describe the two callers' logical storage before packing and after unpacking.

```js
import {sampleSchedule} from "./apps/circuit/src/index.ts"

function run(name, steps) {
  return {steps, accesses: [
    {allocation: name, start: 0, end: 8, mode: "read"},
    {allocation: name, start: 0, end: 8, mode: "write"},
    {allocation: name, start: 8, end: 8 + 8 * steps, mode: "write"}
  ]}
}
const trial = {
  axis: "voice", copies: [run("A", 5), run("B", 3)],
  perInstance: ["step"], ordered: [], packing: "trial"
}
const schedule = sampleSchedule(k, trial)
console.log(schedule.get("decision"))
console.log(schedule.get("variation"))
console.log(schedule.runs("pair")) // 0
schedule.set("trial", {...trial, ordered: ["shared generator"]})
console.log(schedule.get("decision").reason) // shared generator
```

The first decision has `pair: 3` and `singles: [{copy: 0, first: 3, steps: 2}]`. The variation records for the state, input and addition all say `instance: true` and `time: true`. These values can differ between voices and across successive calls. The inspector derives that information from the declaration and operands. It runs independently of code emission. Declaring the shared generator on the next trial blocks pairing. Omitting that declaration would leave the original decision in place, even if the caller actually shared a generator.

The planner uses the original stage graph's invalidation rules. Changing the length of a run can change which voice owns the suffix. If the program still needs a paired step with exactly the same argument layout, the machine instructions for that one step remain reusable. Changing the set of per-instance inputs can change the Wasm signature and requires new code. The tests exercise both kinds of edit.

In F12-OS revision `8456d9f`, when the build enables the `voices` option, the linker uses `sampleSchedule` to request `pair` for the `voiceTick` function. It describes one step in each of two private histories. Each history reads and writes six doubles in a separate logical allocation. Preparation and ordered sums happen outside the step. If the graph declines the pair, the linker reports the reason. The selected function becomes part of the worker at build time. The C caller determines the actual note lengths at run time, when the score is available.

## What survives the shorter note

The final pair in the recorded Radio Sleep request has a common prefix of 34,752 iterations at the internal 96 kHz rate. At the end of local step 34,751 both histories have just been committed. A has no more steps. B must continue at index 34,752 for 3,840 more iterations. These are local indices within each note. Their placement in the final sound is a separate decision made by the mixer.

The host probe in `scripts/03-radio.mjs` copied the six fields from lane B into the scalar layout. The F12 caller in `radio-pair.h` instead resumes the original stereo implementation. To do that it duplicates B's carrier phase across the stereo lanes, duplicates its modulator phase and reconstructs the filter pairs [B.ls1, B.rs1] and [B.ls2, B.rs2]. It then calls the existing stereo loop with the original local index. Starting the loop at zero would restart the control schedule midway through a note.

```text
paired steps        0 through 34,751       advance A and B
remaining steps     34,752 through 38,591  advance B only
mix                 A, then B              use original onset positions
```

The host test used the kernel from F12-OS revision `bbd483f` and the lengths recorded at `c2fe067`. Its controls use different increments and asymmetric filters for the two lanes. One control changes at step 16. Two independent scalar calculations provide comparison values. Every local step checks two outputs and six state fields. The number of comparisons follows from the useful work done.

```text
2 × 34,752 + 3,840 = 73,344 voice steps
73,344 × (6 + 2)   = 586,752 comparisons
```

The script uses Node's strict numeric assertions. They distinguish positive and negative zero and treat two NaNs as equal. It does not separately count NaNs. This test would see a corrupted state value even if the next audible sample happened to agree. Both routes use the same CK arithmetic. An error common to the two translations could survive. A concrete reason for caution comes from `sources/trace.txt`. The existing CK implementation of sine gave positive zero for an argument of negative zero. JavaScript's built-in sine returned negative zero. The `strictZero` setting limits arithmetic rewrites. It cannot turn one implementation of a transcendental function into another.

The separate F12 test in `radio-pair.test.mjs` compared the linked stereo handoff for lengths (226, 226), (258, 226) and (226, 258) internal steps. Both channels and the final random seed agreed with the stereo control. Extending either note left the shorter note unchanged. These cases exercise both possible surviving lanes. F12 revision `7a607c3` records the test and the rejection of a deliberately incorrect scalar argument in the paired declaration.

## Which version should run by default?

The Radio probe decodes the first function body and counts its instructions. It measures the entire byte array for module size, including the module header and excluding the separate test wrapper. The paired step contained 337 decoded Wasm instructions and occupied 2,017 bytes as a module. The scalar step contained 346 instructions and occupied 1,059 bytes. Neither body included a call instruction. The paired module can be larger with fewer operations because the encoding of a vector operation or constant can occupy more bytes. These counts describe the emitted functions. They exclude the cost of preparing two sets of controls, constructing the vectors and writing separate buffers.

CTK separates permission to pair from the estimate of its cost. Suppose one ordered iteration costs one unit, and a paired iteration also costs one. A five-step run and a three-step run cost eight units in order. Pairing the first three steps costs three. If the two remaining steps cost two units each after conversion, the total becomes seven. A setup cost of one brings it back to eight. The test constructs this exact tie and checks that ordered evaluation wins.

The planner accepts a measured cost record for one candidate. Use the cost of the actual continuing loop for `tail`, including the stereo implementation when evaluating the F12 caller. With lengths a and b, its estimate is

```text
ordered = (a + b) × single
paired  = setup + min(a, b) × pair + abs(a − b) × tail
```

The estimate assumes equal ordinary step costs for the two runs. With different syllables or control branches, that assumption needs testing. The manual trial mode allows a legal experiment with no measurements. Estimate mode preserves the ordered path when observations are absent. Neither mode overrides an ordered effect.

## What changed when the whole worker ran

The F12 team also compiled and exercised the entire sound generator. In a host experiment recorded in F12 revision `226709f`, the same Radio Sleep request ran twice on each worker variant. The investigators then reversed the order of the variants. On the repeated request, the paired build took 266.14 ms versus 246.45 ms for the shared scalar build in one sweep. In the other sweep the order reversed, 204.20 ms versus 227.97 ms. Taking just one of those observations would have given an unreliable recommendation.

A second experiment on the Framework Laptop 12 timed a different interval. The page started its clock before sending a message to a background worker and stopped in the reply handler. Each worker had already processed a request. A seed determines the random choices for one sound. The test used a new seed for each comparison, kept the seed fixed across variants and reversed the variant order between comparisons. This interval includes dispatch, generation and reply. It ends before playback.

| Seed | Original stereo, ms | Shared scalar, ms | Paired voices, ms | Stereo minus paired, ms |
|---:|---:|---:|---:|---:|
| 2 | 150.4 | 150.2 | 143.3 | 7.1 |
| 3 | 174.7 | 166.3 | 161.2 | 13.5 |
| 4 | 171.5 | 167.7 | 157.8 | 13.7 |
| 5 | 180.1 | 165.2 | 159.2 | 20.9 |

For seed 3, sharing the excitation saved 8.4 ms against the original. Grouping voices saved another 5.1 ms against that scalar control. Across the four comparisons the middle two baseline savings were 13.5 and 13.7 ms. Their average gives the median of 13.6 ms. The paired build was also quicker than shared scalar in each of these four observations, by 5.1 to 9.9 ms.

The device script checked the frame counts. The separate host comparisons checked numerical content. A different seed can change the sound's work, so subtract the two times for the same seed before finding the median. These four comparisons describe Radio Sleep on this machine. Radio Tap has a single note. Its paired-build differences went in both directions and their median was only 0.2 ms. The sample counts, generated instructions and measured worker times answer three different questions.

The F12-OS ticket `F12-NOISE-OPT` contains `sources/host-ablations.md`, `scripts/06-device.js` and `scripts/07-summary.py`. The device rows are in `notes/hw-runs/2026-12-27-cycle54-gen5-noise-opt-timing.txt`. The measurements exercise the worker variants. They do not measure the time from a physical button press to a sound coming from the speakers.

## Reproduce the result

Use the Compiler Toolkit checkout at `ba1abe7` with its dependencies installed. The two compiler changes are in `bd8ab60` and `ba1abe7`. The targeted compiler tests and TypeScript checks passed. The remote cross-platform test and checkpoint remain outstanding. The tests use Node 24.18. The application code is in `apps/circuit/src/lower.ts` and `apps/circuit/src/schedule.ts`. The ticket stores the independent probe and its observations under `ttmp/2026/12/27/CTK-OPT-001--shared-optimization-for-stateful-computations`.

For the Radio check, give the script the path to an F12 checkout containing `book/kern/devloop/host/noise/radio-pair.js` and the F12-NOISE-OPT note-length log.

```sh
p=ttmp/2026/12/27/CTK-OPT-001--shared-optimization-for-stateful-computations
node --conditions=ctk-source "$p/scripts/03-radio.mjs" /path/to/f12-os
```

Look for the field count and the final refusal naming the shared generator. To test the smaller example without a second repository, run this from the Compiler Toolkit root.

```sh
cd apps/circuit
node --conditions=ctk-source --test --test-name-pattern='per-instance' test/sample.test.ts
```

Before running it, predict the second result if the caller keeps supplying the first pair of increments. The answer is [4, 16]. The test expects [7, 12]. Passing it shows that the compiled function received new, independent inputs and retained the two previous phases. To test a new instrument, first identify the fields that must survive its shorter note. Then compare the complete caller for the same input on the target machine.

## Qualification update · 27 December 2026

The cross-platform checks pending at publication subsequently passed. CTK test request `r12546` ran 33 items on the clean tree for `37aef44`. The circuit suite reported 141 tests with checks enabled and 141 with checks disabled on each of x64 and arm64. The x64 type check passed. Checkpoint `r12550` reused those 33 results for the same tree. It supplies a verdict on that run, without adding a second set of measurements. The receipts are in Step 4 of the circuit implementation diary in `CTK-OPT-001`.
