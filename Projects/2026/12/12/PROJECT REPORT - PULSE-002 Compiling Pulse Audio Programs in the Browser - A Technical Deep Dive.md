---
title: "PULSE-002 – Compiling Pulse audio programs in the browser"
aliases:
  - PULSE-002 report
  - Pulse audio workbench
date: 2026-12-12
created: 2026-12-12
type: project-report
project: pulse-ir
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
branch: main
tickets: [PULSE-001, PULSE-002]
tags: [project-report, compiler-toolkit, javascript, webassembly, audio, slop]
status: active
---

# Compiling Pulse audio programs in the browser

A feedback processor with a delay of 128 samples compiled to 223 bytes of WebAssembly. I doubled the delay and compiled it again. The module still occupied 223 bytes, and the verifier still charged 2,950 units of work per block. The second processor needed 512 additional bytes of state. How do we know that it actually delayed the sound twice as long?

We can answer that question by passing a single nonzero sample through each module. We can also follow the calculation from the JavaScript expression that describes it, through two intermediate representations, to the multiplication instruction that executes in the browser. This article develops both arguments using the same program. The final sections explain how a coding agent performs experiments with that compiler and what it took to deploy the application on two Slop servers.

> [!summary]
> - [Try Pulse in a browser](https://apps.slop.yolo.scapegoat.dev/pulse). Guests can edit, compile, inspect and listen. Signed-in viewers with model access can also use the coding agent.
> - A live parameter changes a value in an existing Wasm instance. A structural parameter changes the program that will be loaded next.
> - The compiler records where operations came from. The audio experiment records what the resulting code did. These measurements answer different questions.
> - The implementation discussed here is [commit 3cea23d](https://github.com/wesen/2026-12-13--pulse-ir/tree/3cea23d/workbench). The impulse experiment is in [9fd5373](https://github.com/wesen/2026-12-13--pulse-ir/commit/9fd5373).

## 1. An experiment with a predictable answer

A discrete audio signal is a sequence of numbers. Write $x[n]$ for the input at sample index $n$ and $y[n]$ for the output. A feedback delay adds a scaled copy of an earlier **output** to the current input. Its two parameters are a positive integer delay $D$ and a gain $g$.

$$
y[n] = x[n] + g y[n-D], \qquad y[n]=0\text{ for } n<0.
$$

For an impulse, $x[0]=1$ and every later input is zero. The initial output must be one. Until sample $D$, the processor reads only preexisting zeros. At sample $D$, it reads the first output and returns $g$. At sample $2D$ it reads that return and produces $g^2$. By induction, the only possible nonzero values are $y[kD]=g^k$ for nonnegative integers $k$.

This distinction is audible. If we accidentally save the dry input in the delay buffer, the response has a single echo. If we erase state at the start of every 128-frame block, a 128-sample delay loses every echo. A test that checks only the first block cannot distinguish any of these implementations.

### The measured response

The experiment in `scripts/08-impulse.mjs` builds the actual Resonator example with two values of $D$. It creates one Wasm instance per delay, writes 0.44 into the resolved feedback slot, and processes five consecutive blocks. This covers the first three expected nonzero samples of the longer delay, including the return at index 512. The program records every nonzero output so it can also reveal unexpected values between echoes.

| Sample | Time at 48 kHz | D = 128 | D = 256 |
|---:|---:|---:|---:|
| 0 | 0 ms | 1 | 1 |
| 128 | 2.667 ms | 0.439999998 | 0 |
| 256 | 5.333 ms | 0.193599999 | 0.439999998 |
| 384 | 8 ms | 0.085184000 | 0 |
| 512 | 10.667 ms | 0.037480962 | 0.193599999 |

All other outputs in the first 640 frames were zero. The first return in the capture is `0.4399999976158142`. The source specifies a decimal value. The feedback slot stores a binary 32-bit float. Reading the slot back as a JavaScript number exposes the rounding that took place when the value was stored.

The delay also affects the frequency response. For a sinusoid of frequency $f$ at sample rate $F_s$, a delay of $D$ samples advances the phase difference by one complete cycle when $f$ increases by $F_s/D$. For positive feedback, the peaks therefore repeat every 375 Hz at $D=128$ and every 187.5 Hz at $D=256$. The Controls panel computes that spacing from the configured sample rate. It does not estimate it from the current spectrum.

![The Resonator source, live controls, waveform and selected Pulse multiplication](_assets/pulse-resonator.png)

*Figure 1. The selected line multiplies the delayed sample by Feedback. The blue selection below the monitor identifies the corresponding Pulse value. The screenshot shows the synth experiment, which uses a musical input instead of an impulse.*

### Reproduce the listening experiment

Open the [cloud instance](https://apps.slop.yolo.scapegoat.dev/pulse) or [local instance](http://apps.localhost:18300/pulse). Select Resonator, start at low volume and choose **Load & play**. The default source repeats a short sequence. Switch between Wet and Dry to hear how the processor changes the decay. Then move Feedback to 0.44. Leave the sound running and set Delay to 256.

Observe the two revision numbers. The new build has its own memory requirements and trace. The monitor still names the previous revision. Press **Load & play** to replace the active instance. If you hear the old spacing before the second load, the application is doing what its revision labels describe.

## 2. What the browser compiles

A browser can compute samples in JavaScript. For the purpose of this experiment we need additional information about each program. We want to inspect its memory accesses, identify the source of a generated instruction and give an upper bound on the amount of work represented by one block. These requirements motivate an explicit intermediate representation, usually abbreviated IR.

Pulse has two inputs. A raw preset provides a JSON document in the Pulse/1 language. A JavaScript draft constructs such a document and additional editor metadata. Both inputs reach the same verifier. The workbench does not ask the verifier to analyze arbitrary JavaScript.

```mermaid
flowchart TD
  JS[JavaScript draft] --> A[Author Worker]
  A --> W[Pulse/1 JSON]
  J[Raw preset or edited JSON] --> W
  A --> S[Locations, parameters, docs, source sequence]
  W --> V[Decoder and verifier]
  V --> P[Pulse SSA in compiler-toolkit]
  P --> M[Mid SSA and control flow]
  M --> E[Wasm emission and encoding]
  E --> B[Module and bytes]
  S --> UI[Workbench]
  P --> I[Inspection report]
  M --> I
  E --> I
  I --> UI
  B --> L[AudioWorklet instance]
  B --> T[Offline instance]
```

Three details of this diagram affect everyday use.

1. The JSON representation contains a processor. A slider label, documentation function and editor position have no meaning to a raw processor. Editing the wire form directly drops the JavaScript bindings.
2. A compiled module describes code that can be instantiated more than once. The player and the benchmark can start with independent delay buffers even when they execute identical instructions.
3. The inspection report contains references between operations. The frontend can draw graphs and update selections without asking the compiler to run again for each click.

### The scope of the prototype

The implemented audio path handles a mono processor with 128 samples per call, an input region, an output region and private state. Scalar expressions have `f32`, `u32` or `bool` types. Control flow uses explicit block arguments, acyclic calls and a bounded repetition operation. A patch connects processors in a mono chain. The source can be a generated phrase or a file decoded by the browser. JavaScript drafts and evaluator bodies are trusted executable inputs.

The repository began with the Pulse textbook, the CTK experiment archive and the Form Skate reference workbench. The first ticket preserves those inputs under `ttmp/2026/12/12/PULSE-001--pulse-browser-workbench/sources/`. The current application lives in `workbench/`. The compiler toolkit is a Git submodule at `3d992083636851c43c436425178d47c0ee950d98`. The path on the development machine is `/home/manuel/code/wesen/2026-12-13--pulse-ir`. The directory name carries December 13. The tickets and this report were created on December 12.

## 3. Writing a program that constructs a program

Begin with a gain control. The draft below is ordinary JavaScript. The methods on the parameter builder configure a control, and the callback passed to `process` creates the operations of a sample function.

```js
pulse.program("Gain")
  .param("level", p => p.slider(0, 2).default(0.7).runtime())
  .process(({input, output, params}) => {
    const x = input.read()
    output.write(x.mul(params.level))
  })
```

Suppose the first input sample is 0.25. The JavaScript variable `x` never contains 0.25. During construction it refers to the result of a symbolic read. Calling `mul` records a second operation that takes that result and a parameter as operands. The numerical value appears only when the generated program executes. The test in `check.ts` sets the live level to two, fills a block with 0.25 and measures a peak of 0.5.

This difference explains why the API uses methods. JavaScript's ordinary numerical multiplication would try to compute an immediate number. The workbench needs to preserve the identity of each operand. A symbolic method has both operands and can emit a typed operation, remember its location and return a new value. JavaScript loops and helper functions remain available to construct larger programs.

### Parameters, state and the order of effects

Here is the processor used in the first experiment. The choice of delay participates in state allocation. Feedback is read from a mutable slot. The distinction is explicit at the point where the author declares each parameter.

```js
pulse.program("Resonator")
  .doc({summary: "Feed a delayed sample back into a ring."})
  .param("feedback", p => p.slider(-0.95, 0.95)
    .default(0.72).runtime())
  .param("delay", p => p.choice([32, 64, 128, 256, 512])
    .default(128).unit("samples")
    .doc(d => d.title("Delay length")
      .computed("Resonance spacing", ctx =>
        (ctx.sampleRate / ctx.value).toFixed(1) + " Hz")))
  .state("ring", (s, {params}) =>
    s.ringBuffer().length(params.delay))
  .process(({input, output, params, state}) => {
    const x = input.read()
    const old = state.ring.oldest()
    const echo = old.mul(params.feedback).name("echo")
    const y = x.add(echo)
    state.ring.push(y)
    output.write(y)
  })
```

The order of reads and writes is significant. The cursor identifies the oldest sample. The program must read that sample before replacing it with the newly computed output. A graph with only arithmetic dependencies would omit this ordering constraint. Pulse retains ordered operations inside each basic block, including memory stores. The feedback dependency across samples passes through memory.

A documentation callback has yet another execution time. `Documented.doc` in `builder.ts` records fields such as title, arguments, equation and examples. A `computed` field keeps a function in the author worker. When controls change, the page sends updated values to that worker and receives serializable text. There is no need to ship a JavaScript closure to the audio thread. The editor uses the method reference and draft metadata for completion, hover and navigation.

### Three ways to compose

A component gives a definition a name, typed ports and state. Instantiation gives it a specific path. In **Two poles**, two uses of a smoothing definition allocate two memories. Sharing one previous sample would change the equation because the second stage would read the result just written by the first. The builder prefixes parameter names with the instance path and allocates state when instantiating each part.

A fragment adds vocabulary to existing values. The **Harmonic drive** example defines a method whose implementation emits two multiplies. The signature and documentation travel with that extension.

```js
const math = pulse.fragment("math")
  .method("f32", "cube", m => m
    .signature("() → f32")
    .doc({summary: "Third power of a sample."})
    .implement(function () {
      return this.mul(this).mul(this)
    }))

pulse.program("Drive").with(math)
  .param("drive", p => p.slider(0, 2).default(1))
  .process(({input, output, params}) => {
    const x = input.read().mul(params.drive)
    const y = x.sub(x.cube().div(3))
    output.write(y.name("shaped").watch())
  })
```

The verifier already understands the resulting operations. Adding `cube` requires no new wire opcode or Wasm instruction. In contrast, an operation with genuinely new semantics would need a representation, type rule, work rule and lowering. A useful design test is to ask whether the proposed method can be defined in terms of the existing operations.

A project composes processors at a larger scale. In **Patch / edge**, a difference component remembers the previous input and a second component multiplies the difference by a gain. Its connection expression records the order of stages for both construction and display.

```js
pulse.project("Edge")
  .processor("edge", edge)
  .processor("amp", level)
  .patch(({sources, processors, output}) => {
    sources.input
      .connect(processors.edge)
      .connect(processors.amp)
      .connect(output)
  })
```

These uses of composition have different costs. A fragment expands to operations. A component may allocate memory for each instance. A patch determines how values move between processors. The Graph view exposes the latter organization while the IR view shows the resulting computations.

## 4. The verifier assigns memory and bounds work

The compiler receives a string. Decoding it yields operation names, scalar types, function names and region declarations. Accepting offsets supplied by the author would allow one region to overlap another. Instead, `pulse/src/verify.mjs` constructs a layout from the lengths it has checked. The first two regions are fixed. Subsequent regions are allocated consecutively.

Every scalar slot used in this layout occupies four bytes. For the first measured run, `08-impulse.txt` records the following addresses. The upper endpoint of each byte interval is excluded.

| Region | Permission | Element count | Byte interval | Meaning |
|---|---|---:|---|---|
| input | read | 128 | [0, 512) | current input block |
| output | write | 128 | [512, 1024) | current result |
| v0 | read/write | 1 | [1024, 1028) | feedback coefficient |
| v3 | read/write | 128 | [1028, 1540) | delayed outputs |
| v4 | read/write | 1 | [1540, 1544) | unsigned cursor |

The state charge excludes the two audio regions. It is $4+4D+4$ bytes. Substitution yields 520 and 1,032 bytes for our two configurations. The module declares a fixed page of 65,536 bytes in both cases. The state charge describes which private locations the program can use. It does not measure the size of a browser allocation.

### Proving the ring index

For a power-of-two ring length $D=2^k$, the low $k$ bits of the cursor give its residue modulo $D$. The builder emits a bitwise AND with $D-1$. The verifier reasons about integer intervals. If the cursor is completely unknown and the mask is 127, the result of the AND lies between zero and 127. The upper bound follows because AND cannot introduce a set bit outside the mask.

For the measured ring the largest element start is $1028 + 4 \times 127 = 1536$. A four-byte load starting there ends immediately before the cursor at byte 1540. This is a stronger statement than saying that the address fits inside a Wasm page. Reading the cursor as a delayed sample would fit the page and still be a processor error.

The verifier handles a memory site conceptually as follows. The implementation keeps one access record per function, block and operation index. When an operation is analyzed in several call contexts it combines the ranges for display.

```text
region = layout[operation.region]
index  = facts[operation.index]
require index.low >= 0
require index.high < region.length
record(site, region, index.low, index.high)
```

Integer arithmetic deserves special attention. A wrapped unsigned sum may be smaller than both operands. The interval analysis in `analysis.mjs` widens the range when it cannot exclude wraparound. The additional mask on the cursor restores the bound needed by the array read. A builder that accepted arbitrary lengths and used the same bit mask could pass the bounds check while visiting the wrong positions. That is why the builder separately checks the power-of-two requirement. Memory safety alone does not establish the delay equation.

### Definitions, edges and repetition

In static single assignment form, abbreviated SSA, each value has one definition. An instruction can refer to a parameter or an earlier local definition. Pulse makes transfers between blocks explicit. A branch carries arguments to the parameters of its destination. The verifier checks the number and types of those arguments. A helper call has a similar check against the target function signature.

Pulse requires the graph of calls and the control-flow graph of each source function to be acyclic. Repetition is an explicit operation with a finite count and a helper. This choice makes the amount of work calculable without inferring the termination condition of an arbitrary loop.

Consider **Block energy**. A sample callback cannot know the mean square of the complete block when it sees the first sample. A block program can first accumulate squared samples and then write the result to every output location.

```js
pulse.program("Block energy")
  .block(({input, output, repeat, f32}) => {
    const sum = repeat(128).initial(f32(0))
      .body(({index, acc}) => {
        const x = input.read(index)
        return acc.add(x.mul(x))
      })
    const energy = sum.div(128)
    repeat(128).each(({index}) => {
      output.write(index, energy)
    })
  })
```

The second callback refers to `energy`, a value defined outside it. `helper` in `builder.ts` records a capture when that reference is used and passes it explicitly. A repetition helper receives an index, an accumulator and any captures. The verifier can give the index a range derived from the count. The accumulator has to be safe on later iterations too, so analysis cannot assume it always equals the initial zero.

### What 2,950 means

Each operation is assigned an abstract charge. The source verifier visits callees before their callers and successor blocks before their predecessors. A branch executes one successor, so the bound uses the largest successor charge. The following pseudocode preserves the constants in the existing verifier.

```text
cost(ordinary operation) = 1
cost(call f)              = 1 + cost(f)
cost(repeat n, helper f)  = 2 + n * (4 + cost(f))

cost(block) = 1 for the terminator
            + sum of operation costs
            + maximum successor cost, or zero at exit

cost(function) = cost(entry block)
```

The arithmetic saturates at one more than the allowed work. Once the bound is above the limit the verifier need not calculate the exact larger number. The configured Pulse profile admits 20,000 units per call, 4,096 private bytes, 2,048 operations and a repeat count up to 1,024. It also limits analysis to 100,000 steps. These are inherited language settings in `model.mjs`, not performance numbers derived from the Chrome run.

Both delays execute the same pattern of reads, arithmetic and writes per sample. Changing the size of a ring changes the mask and addresses but leaves the repeat count and operation charges unchanged. This accounts for the unchanged work number. To find the actual execution time we need a separate experiment.

## 5. Lowering the same operation twice

Lowering translates a program into a representation with more explicit implementation choices. Pulse values refer to named regions. The toolkit's Mid representation uses ordinary address arithmetic and loads. WebAssembly instructions then encode the computation for a stack machine.

`installCTK(wire)` verifies the wire and passes the locally verified object to `compileCTK`. The verifier registers accepted objects in a private `WeakSet` and freezes their contents. Reconstructing a report from JSON does not grant it permission to enter this path as a verified module. Lowering builds the graph internally from the verified object.

### From regions to addresses

Here is a shortened version of the lowering rule for a scalar read. In the actual code the region type selects the load operation.

```text
p.read(index, region)
    base   = i32.const(layout[region].base)
    stride = i32.const(4)
    bytes  = i32.mul(index, stride)
    addr   = i32.add(base, bytes)
    result = f32.load(addr)
```

The region proof justifies the address calculation. The multiplication by four expresses the size of a scalar in bytes. It has no role in the feedback equation. A reader who searches the disassembly for “mul” will find several such integer operations as well as the one floating-point multiplication of interest. This is one reason the UI records origin relations.

A bounded repeat becomes an actual control-flow cycle in Mid. The header receives the current index and accumulator. A call computes the next accumulator, then a comparison determines whether execution should return to the header or continue at the exit.

```mermaid
flowchart TD
  A[Entry] -->|zero and initial value| H[Repeat header]
  H --> C[Call step with index, accumulator and captures]
  C --> N[Increment index]
  N --> Q{Next index below count?}
  Q -->|yes, pass next values| H
  Q -->|no, pass final accumulator| X[Exit]
```

There is no contradiction between the acyclic source graph and this cyclic graph. The explicit repeat carried the information needed to establish the bound before introducing the back edge. The toolkit then applies SSA and Mid verification. `shellFor` supplies a module description with one memory and two exports, `memory` and `process`. The entry function has no parameters or return value. All sample exchange occurs through memory.

### From Mid to Wasm

The backend emits structured instructions from a clone of the Mid graph. A value may be computed directly as part of an operand tree, materialized in a local or reconstructed at a use. Coalescing values or introducing structural instructions makes one-to-one source mapping an unreliable assumption.

The implementation adds provenance at the backend through `wasm-origins.patch`. The change scopes an origin to the creation of an instruction after building its operands. Otherwise an operand built recursively could be marked as if it were the operation using it. The emitter exposes contributors alongside each function's instruction sequence. `inspection.ts` resolves those contributors to earlier rows, walking through intermediate objects when necessary.

The build applies the patch to temporary copies and supplies the changed units to esbuild at the original module paths. The submodule stays at a fetchable commit. The cost is that future toolkit updates may require rebasing the patch. A natural permanent home is the backend itself. Any other language frontend that needs to trace Wasm emission would use the same contributor data.

### A measured provenance chain

The following rows were captured from the 128-sample Resonator. They share the source site `step/entry/6`. The second column contains dense IDs assigned by this particular report. The Wasm reference 33 is a function-local instruction ordinal.

| Stage | Row | Text | Origin row | Operand rows |
|---|---:|---|---:|---|
| Pulse | 14 | `%v14 = p.fmul %v13, %v15` | — | 13, 7 |
| Mid | 67 | `%v14 = f32.mul %v13, %v15` | 14 | 66, 48 |
| Wasm | 155 | `f32.mul` | 67 | stack operands |

To explain **why** instruction 33 exists, go from 155 to 67 to 14. To explain **what** it multiplies, follow the operands of 14. Row 13 reads the delayed sample from region `v3`. The other operand comes through a helper parameter. To explain **where that parameter came from**, inspect the incoming call argument. The feedback read from `v0` is in the caller. Treating the formal parameter as a value with no explanation would hide the connection to the knob.

The UI preserves five relationships that are easy to confuse.

| Question | Relation | Example |
|---|---|---|
| What produced this value? | inputs | the two operands of a multiply |
| Who consumes the result? | users | a later add |
| Where did the formal get its value? | incoming | a call argument or edge argument |
| Which earlier operation caused this instruction? | origins | Wasm 155 to Mid 67 |
| What can execute next? | control-flow successors | repeat header or exit |

The report first assigns IDs to toolkit objects. A second pass builds operand links and their reverse uses. Another pass handles function calls and arguments on block edges. This avoids equating two values merely because their printers chose the same name. Direct source locations use the function, block and operation position. The editor associates construction sites with JavaScript lines and maps raw JSON through its syntax tree. JavaScript stack positions depend on the browser and the generated wrapper. A reused helper may produce several sites on the same line.

The Trace interface offers local inputs and users, control flow, a patch view, navigation history and a pinned selection. Clicking a row can expand a set of related source sites. This is a browsing aid. A row with no contributor should remain unlinked. The listing does not promise byte offsets or a complete reversible WAT document. The download contains the encoded binary.

## 6. Keeping the editor and the audio thread independent

Compilation and playback have different schedules. A user might type several characters while a previous compilation is still running. An audio callback must keep processing even when the editor contains an unfinished expression. The unit connecting these two activities is a **revision**, an identifier attached to a build and its results.

`session.ts` stores the draft and serializable report in a Redux Toolkit slice. The compiled module, worker handles and binary bytes live outside it. The player keeps the revision it loaded. Editing terminates the previous author worker and clears the available build. An already running player retains its own instance.

```mermaid
sequenceDiagram
  participant U as Editor
  participant A as Author worker
  participant C as Compiler worker
  participant W as AudioWorklet
  U->>A: Build revision 2
  A-->>U: Wire, sites, controls, docs
  U->>C: Install revision 2
  C-->>U: Report, module and binary
  U->>W: Load revision 2
  W-->>U: Ready
  U->>W: Set feedback for revision 2
  U->>A: Build revision 3 with larger delay
  U->>C: Install revision 3
  C-->>U: New report and module
  Note over W: Still processing revision 2
  U->>W: Load revision 3 into a fresh player
```

A result from a previous draft is useless for explaining a line in the current draft. The author callback checks both worker identity and revision. The compiler callback checks the revision before publishing the report. The player checks the ID on parameter messages. These checks solve related problems at different boundaries.

For a live control, the UI updates its serializable value and asks the author worker to refresh documentation. If the playing revision matches, the UI also posts a parameter message to the player. The player stores the latest value. On the next audio block the worklet writes the control into the verified memory slot. No ring data is moved. In contrast, the delay choice determines region lengths and cursor placement. Reusing the old instance for that choice would require a policy for moving the delay history to the new layout. This prototype creates a fresh instance when the user loads the change.

### The audio callback

At 48,000 samples per second, a block of 128 samples occupies $128 / 48000$ seconds, or approximately 2.667 ms. That interval includes the rest of the audio graph and any scheduling delays. It is useful for interpreting measurements even though the DSP function does not own the entire interval.

`pulse/processor.worklet.mjs` instantiates a module without imports. It checks the exported memory size and the presence of `process`, creates typed views, initializes declared state and acknowledges readiness before the source starts. The per-block work is small enough to describe directly.

```text
inputView[0 .. 128) = incoming mono samples, or silence
clear outputView
for each live control
    floatMemory[control.base / 4] = control.value
call exported process()
for each output sample
    replace nonfinite values with silence and count them
    count magnitudes above one
    clamp finite values to [-1, 1] and copy them out
```

The worklet clears the output region because a processor can leave elements unwritten. Clearing all memory would destroy feedback and parameter smoothing. A trapping processor is disabled and the worklet reports the error. Routine counters are sent in response to requests from the page. The monitor draws a waveform or a spectrum from the input and output analysers.

The audio graph has a dry branch and a processed branch. Both feed the same master volume. Bypass changes the two gains over one render quantum. The wet processor stays connected, which means the delay line continues to advance while the listener hears the dry signal. Switching back to wet therefore differs from starting the program again.

```mermaid
flowchart LR
 S[Looped source] --> I[Mono input analyser]
 I --> D[Dry gain]
 I --> P[Pulse AudioWorklet]
 P --> A[Output analyser]
 A --> W[Wet gain]
 D --> M[Master gain]
 W --> M
 M --> O[Destination]
```

### Two kinds of input

The default synth generates sixteen eighth notes. At 120 quarter notes per minute one quarter note lasts half a second, so an eighth note lasts a quarter second. The phrase is four seconds long. At 48 kHz that is 192,000 samples, exactly 1,500 complete blocks. This makes the phrase useful when checking the profiler.

A JavaScript program can supply its own source definition. The **Sequenced bass** example describes pitches, rests and velocities separately from the processing function.

```js
pulse.source("Bass")
  .sequence(s => s.division("1/8")
    .notes(["C2", "G2", null, "C3", "Eb2", "G2", "Bb2", "G2"])
    .velocity([1, .6, 0, .8, 1, .4, .7, .4]))
  .voice(({note, synth}) =>
    synth.saw(note.hz).mul(synth.decay(2)))
```

The voice callback produces event descriptions. `phrase` in `audio.ts` renders them into an audio buffer. The simple oscillator choices include sine, triangle, square and saw. The waveform and decay are computed before playback. This path is suitable for testing a processor with repeatable input. It does not implement a sample-accurate live instrument or band-limited oscillators.

A local WAV enters through the file chooser and is decoded into an audio buffer. It then uses the same loop transport. In the WAV check a generated 440 Hz file produced a measured input peak of approximately 0.305 and a processed peak of 0.453. This shows that a decoded file traversed the processing path. It says little about musical quality. A proper listening evaluation would use several recordings with distinct attacks, dynamic ranges and spectra.

## 7. Measuring the right quantity

The Perf panel contains three kinds of evidence. **Static work** is an upper bound in the verifier's units. **Profile counts** describe how often parts of one actual input path ran. **Benchmark time** is elapsed time for offline execution including copies. None gives a direct reading of the fraction of a physical CPU consumed by a live audio thread.

### Counting executions

`measure` in `inspection.ts` uses a separate lowering for profiling. It calls the toolkit's `profileMid` with block instrumentation, emits and encodes that instrumented program and creates a new instance. After rendering, `readProfile` decodes the counter region. These writes would perturb a timing measurement and have no role in playback.

In Chrome the 120 BPM phrase processed by Resonator with feedback 0.44 and delay 256 gave the following results.

| Observation | Value | Expected reason |
|---|---:|---|
| Audio duration | 4.000 s | 16 eighth notes |
| Calls to process | 1,500 | one per 128 frames |
| Calls to step | 192,000 | one per input sample |
| Entries to process / `$repeat0` | 192,000 | one iteration per step |
| Entries to process / `$end0` | 1,500 | one exit per block |
| Peak before live clamp | 0.9210 | maximum absolute sample |
| RMS | 0.2019 | square root of mean squared samples |
| Over-range / invalid | 0 / 0 | no samples of either kind in this render |

The equality $1500 \times 128 = 192000$ checks a property of the lowering. A loop that executed 127 or 129 iterations would change the step and header counts without necessarily changing the number of exported calls. Counts give a way to localize that error. They do not prove that each step read the correct address. The impulse experiment supplies independent evidence about addressing.

### Timing a short program

For benchmarking, the worker instantiates the ordinary module, renders once to warm it up and clears memory before starting measured trials. On each additional pass it resets memory and restores initial state. Every trial copies complete input blocks, clears output, writes the chosen controls, runs the function and copies the output into a render buffer. The reported time includes these copies and the repeated initialization work inside the measured interval.

If the observed smallest positive clock increment is $q$, two timestamp readings can contribute approximately $2q$ of quantization uncertainty. The implementation repeats until the measured interval is at least $200q$. Under that simple resolution model the two endpoint increments correspond to at most one percent. This is a reason for the stopping rule. It does not bound scheduling noise, CPU frequency changes or compiler warmup effects.

For audio duration $A$ seconds and average render time $t$ milliseconds, the displayed throughput is $1000A/t$. The estimated share of the block budget is $100t/(1000A)$ percent. In two runs of this short example the displayed speed was about 3,846 and 6,305 times realtime. Such a large spread rules out treating either value as a stable speed rating. A long stall in a real callback could be inaudible to this benchmark and obvious to a listener.

An offline WAV render averages decoded channels and processes whole blocks only. Fewer than 128 trailing samples are omitted. The live path loops its buffer and lets the browser's audio graph convert to mono. Use a mono file with a whole number of blocks when investigating a discrepancy. The offline run starts from declared initial state, whereas a looping live player has the history of all previous loops.

### What the small test suite covers

The check in `workbench/check.ts` processes five consecutive blocks of deterministic input in the interpreter and the generated Wasm for each of 17 raw presets. The longest test ring has 512 elements. Four blocks fill it and the fifth reads past the wrap. The comparison checks sample equality on this input. Additional checks inspect provenance and block counts for two graphs, compile all eight JavaScript examples and measure the gain control at a known input. A browser exercise follows the slider, compiler rows, JSON selection and proposal path.

The tests have intentionally different purposes. A reference interpreter can expose a semantic mismatch. An exact response derived from the equation can expose a mistake shared by both implementations. A browser run can expose errors involving asynchronous state, file URLs or worklet setup that would never occur in a Node-only test.

## 8. A coding agent with one JavaScript tool

An author may ask for a quieter resonator, a smoother transition or an explanation of a load. Such questions require different combinations of inspection, edits and measurements. The initial model contract supplied three commands for reading an example, replacing text and proposing a draft. A parameter sweep would have required additional commands or another turn for every trial.

The current contract registers exactly one Slop tool, `eval`, with an object containing a required string field named `code`. Its value is an async JavaScript function body. JavaScript supplies local variables, loops and functions. A workbench object named `lab` supplies operations that depend on the application. This design follows the Form Skate agent's single-tool interface and uses the existing Pulse compiler for every experiment.

### A sequence of increasingly involved calls

These snippets are function bodies. In a session, the model sends one of them as the `code` property. The first locates the coefficient in the staged source.

```js
return lab.draft.grep(/feedback/)
```

A second query relates all Pulse multiplications to their arguments. The arrow function passed to `where` runs on the current report. Calling `follow` traverses a named relation and removes repeated IDs. The final projection keeps the result small.

```js
return lab.rows()
  .stage("Pulse")
  .where(r => r.op === "p.fmul")
  .follow("inputs")
  .list(r => ({id: r.id, text: r.text, site: r.site}))
```

An edit should be based on the exact text observed in the current draft. With the original Resonator source, the next call stages a unique replacement, computes a review note and compiles the candidate in isolation.

```js
lab.draft.edit(".default(0.72)", ".default(0.44)")
  .doc(({source}) => ({
    summary: "Reduce initial feedback. Draft length " + source.length
  }))
const {report} = await lab.compile()
return {work: report.work, bytes: report.wasmBytes,
        controls: report.controls.map(c => [c.name, c.value])}
```

The current control values are applied when previewing a draft. Changing a default does not by itself prove that the preview used that number. For a controlled comparison, specify the override for every trial. The next call defines a fragment local to this evaluation. The benchmark renders the candidate's synth, independently of any file the listener may have opened.

```js
lab.fragment(l => ({
  trial: async feedback => {
    const {metrics} = await l.benchmark({feedback})
    return {feedback, peak: metrics.peak, rms: metrics.rms,
            over: metrics.clips}
  }
}))
const trials = []
for (const gain of [0.2, 0.44, 0.72]) {
  trials.push(await lab.trial(gain))
}
return trials
```

Trials are awaited sequentially. The evaluator permits one pending test at a time. Each uses a fresh instance so one choice does not inherit the preceding choice's delay history. The author can separately request a change to an existing live control.

```js
lab.set("feedback", 0.44).display("Graph")
return lab.rows().stage("Pulse")
  .where(r => r.op === "p.fmul").select().first().text
```

This last operation affects the current editor revision. The control update reaches a playing instance only if its revision matches. A newly staged candidate lives separately. To hear a change to its program structure the user applies it, compiles and loads it.

![The coding panel after a simulated model requested a real compilation and profile](_assets/pulse-agent.png)

*Figure 2. In the fixture the approved body selected a multiplication, staged the Gain example and rendered its profile. The result gives the Wasm size and number of blocks. The preview below is the separately requested human review. The model and conversation names in this screenshot are test data.*

### Execution, authority and lifetime

The Slop session holds conversation history. Each message supplies a fresh context with source, docs, selection, control settings, relevant IR rows, a diagnostic and the latest measurement. Source and metadata can contain private information. A measurement may include a selected file's name. The application does not include its WAV sample array in the model context.

The live application opens the session with the selected model and thinking effort. Slop retains those choices and the system prompt for the session key. The tool implementation resolves the current turn when called because the session can outlive any particular draft. Changing from the old three-tool system to the current instruction set required a new family of keys. Earlier threads remain stored separately. The tabs show the current family.

```mermaid
sequenceDiagram
 participant M as Slop session
 participant P as Agent panel
 participant E as Eval worker
 participant A as Author worker
 participant C as Compiler worker
 M->>P: eval with code
 P->>P: Ask for approval by default
 P->>E: Snapshot and staged draft
 E->>P: Request profile of candidate
 P->>A: Construct candidate
 A-->>P: Wire and metadata
 P->>C: Preview on private channel
 C-->>P: Report and metrics
 P-->>E: Result of awaited call
 E-->>P: Selected data and staged effects
 P-->>M: Tool result
```

The evaluator receives a fresh worker for each step. The workbench bundles its runtime and appends the function body to the worker script. This avoids compiling arbitrary strings in the main page and lets the host terminate a synchronous loop. The 25-second execution deadline follows the Form Skate reference. It is separate from time spent waiting for a human to approve a step.

The evaluator posts requested graph selection, panel and parameter changes back to the host. The host checks revision identity, control bounds and panel names. Changes to the candidate source become a reviewable proposal. The preview uses a separate message channel and does not replace the installed artifact. Only the user-facing load action creates a new player.

**Ask** displays each proposed JavaScript body before execution. **Auto** executes steps immediately. **Read-only** blocks the workbench effects handled by the host but still permits computation. These controls are for a trusted prototyping session. A worker can call browser APIs and consume resources. Verifying the resulting Pulse program does not verify the JavaScript that produced it. Restricting the number of model tools does not reduce the generality of JavaScript.

The browser fixture supplied a simulated Slop API and checked the actual eval implementation, including the model picker, restored thread, approval, graph selection, proposal, compilation and profiling. It returned `{"op":"p.fmul","bytes":144,"blocks":1500}`. No authenticated live provider was called. Model choice, real provider tool selection and delivery through the authenticated event stream remain unverified.

## 9. Packaging and deploying the application

An offline demonstration should keep working after its development server stops. For this reason the build creates a single HTML document. The Slop deployment adds a manifest and a small policy change. Keeping both variants in one build means the code that produces audio locally is the code tested in the mounted application.

### Build from a checkout

The development checkout used Node 24 and pnpm 10. From the root of the Pulse repository, initialize the submodule before installing the packages that link to its sources.

```sh
git submodule update --init compiler-toolkit
cd workbench
pnpm install --frozen-lockfile
pnpm typecheck
pnpm check
pnpm build
```

The build bundles React, Redux Toolkit, CodeMirror, the compiler toolkit workbench and the application. It packs the author, evaluator, compiler and audio processor sources into the document. `session.ts` obtains their text at startup or on demand. The worklet is represented as a data URL for local Chrome playback. The standalone HTML produced by this build was 1,051,795 bytes. JavaScript, the presets and compiler are present even when the network is unavailable.

Opening `dist/pulse.html` directly provides the editor, compiler, playback, graphs and offline commands. Those commands are a small local implementation for tasks such as a gain proposal. The file has no model service. The hosted variant is `dist/slop/pulse.html` beside this manifest.

```json
{
  "title": "Pulse / Audio workbench",
  "page": "pulse.html",
  "capabilities": { "agent": {} }
}
```

The offline page disallows network connections through its content security policy. The hosted page permits same-origin connections so that the injected Slop runtime can use its RPC and event endpoints. The script hash remains intact. The server provides the surrounding shell and the authenticated capability. No model key is embedded in the page.

### Why there are two stores

The store called `pulse-app` holds an application snapshot. The store called `pulse` is an instance of that application. A live host maps the URL path `/pulse` to the instance. This distinction matters because a code update should leave a viewer's private session history in place. Update the snapshot without replacing the instance.

```mermaid
flowchart TD
  URL[Mounted URL] --> S[Live shell]
  S --> I[Store pulse]
  I --> A[Application pulse-app]
  A --> H[Snapshot with page and manifest]
  S --> F[Application iframe]
  H --> F
  I --> G[Guest view grant]
  A --> P[Member sample policy]
  P --> L[Viewer model access and budget]
```

The CLI default on the development machine pointed to yolo. The initial request concerned the local server. Begin with `slop remote ls` and pass an explicit server on every command that changes a deployment. The local control origin is `http://slop.localhost:18300`. Its live application host is `apps.localhost:18300`. The cloud control origin is `https://slop.yolo.scapegoat.dev`. The live cloud app uses the additional `apps.` prefix.

Here is the creation sequence for a **fresh** local installation. Check for existing stores and mounts first. For the existing deployment skip directly to the update commands.

```sh
slop --server local store ls
slop --server local mount ls
slop --server local store new pulse-app
slop --server local push dist/slop --store pulse-app
slop --server local store new pulse --app pulse-app
slop --server local policy set pulse-app sample @member on
slop --server local mount set apps.localhost:18300 /pulse pulse
slop --server local grant set pulse @guest view
```

For the cloud installation the corresponding target is `--server yolo` and the mount host is `apps.slop.yolo.scapegoat.dev`. Once the two installations exist, a build can be published from `workbench/` with the two commands below. The directory is intentionally limited to the deployment files because push replaces the target tree.

```sh
slop --server local push dist/slop --store pulse-app
slop --server yolo push dist/slop --store pulse-app
```

Following the eval change, local reported snapshot 4 at revision 8 and yolo reported snapshot 3 at revision 6. The server histories differ because the local installation was created earlier. Both uploads contained the same two files. Git commit IDs identify repository content independently of these server counters.

### Access is the intersection of separate decisions

A guest needs to read the instance to open the page. A member needs access to the model capability, a model backend and a remaining allowance to send a message. Slop groups include more privileged audiences. A guest view grant therefore also allows members to view the page.

| Decision | Where to inspect it | Pulse configuration |
|---|---|---|
| Can the visitor open the instance? | `grant ls pulse` | guest view |
| Does the page request a conversation? | `app.json` | agent declared |
| Does this audience receive it? | `policy ls pulse-app` | sample on for members |
| Can this person spend tokens? | `llm usage` and `llm ls` | member allowance and any individual rules |
| Is a configured model usable now? | `agent.limits()` | inspect available models for this viewer |

The name of the policy is worth emphasizing. **Agent and sample use the same sample cell.** A member policy on the app does not create a server budget. Conversely a server allowance for guests does not give guests this app's member-only capability. The cloud already had a monthly allowance of two million tokens per member. The local server initially allowed only administrators. The operator authorized the same member allowance on local. That change affects all local applications that enable model use for members. It belongs in a separate administrative decision, outside the build.

The first anonymous browser check returned the sign-in shell. After granting view, the page played audio but showed an unhelpful model-policy error. The application now asks the Slop capability for `visitor()` before requesting the agent. Guests see a sign-in action. Signed-in members see their model choices when available. This separation is observable without sending a paid model request.

### Evidence from the mounted pages

A Chrome script opened both public shells, entered their application frames, waited for compilation and clicked **Load & play**. Both reported `Playing #2 · Resonator · 48000 Hz` and showed **Sign in to chat**. This exercises the embedded code, worker creation, Wasm compilation and worklet readiness. It does not verify physical sound at a speaker or provider access after authentication.

A useful improvement to the Slop CLI would be a single read-only explanation of the effective result for a particular audience and mount. Current diagnostics are split across stores, policies, model access and the page runtime. The deployment reference in PULSE-002 records the commands, observations and proposed changes, including where the difficulties came from local tooling.

## 10. Reading and extending the implementation

The repository contains several representations of the same computation. The fastest way to investigate a discrepancy is to identify the transition at which the expected fact disappears. If the wire already contains the wrong operands, disassembling Wasm will provide little additional information. If the offline impulse is correct but the listener hears the previous delay, compare revision numbers before examining the arithmetic.

| Start with this question | Inspect these files under `workbench/` | Evidence to look for |
|---|---|---|
| What did the user express? | `examples.ts`, `builder.ts`, `author.worker.ts` | control declarations, emitted operations and source sites |
| Is the processor valid? | `pulse/src/model.mjs`, `verify.mjs`, `analysis.mjs` | types, intervals and work |
| Which code runs? | `pulse/src/ctk.mjs`, `toolkit.mjs`, `wasm-origins.patch` | lowering rules, module shape and contributors |
| Why are two lines linked? | `inspection.ts`, `Editor.tsx`, `Trace.tsx` | sites, incoming values, origin rows |
| What is playing? | `app.tsx`, `session.ts`, `audio.ts`, `pulse/processor.worklet.mjs` | revision, source and active control slots |
| What did the experiment measure? | `Panels.tsx`, `inspection.ts`, `pulse/compiler-ctk.worker.mjs` | sample input, instance lifetime, counters |
| What authority does the agent have? | `agent.ts`, `AgentPanel.tsx`, `evaluate.ts`, `eval.worker.ts` | tool registration, approval, snapshot and effect checks |
| What was published? | `build.mjs`, `app.json` | two distinct CSP settings, packaged entry page |

### A short exercise in diagnosis

Choose Gain and predict the output of a block filled with 0.25 at a level of two. Check the expected 0.5 peak in `check.ts`. Then replace the gain with the original Resonator and use the impulse script. Compare the first return for both delays. The first experiment is a test of multiplication and slot binding. The second adds persistent memory, address arithmetic and the transition between blocks.

To repeat the second experiment after installing dependencies, run this from `workbench/`.

```sh
node ../ttmp/2026/12/12/PULSE-002*/scripts/08-impulse.mjs
```

The first and final records contain sparse responses. The intervening JSON contains the regions, verified accesses and selected rows. Try a delay of 64 samples, which is one of the declared choices. Predict the state size from $4D+8$, the first return and the number of echoes in a single block. Then compare the prediction with the actual module. This variation distinguishes a program that wraps its cursor at the right position from one accidentally tied to a block boundary.

### Later work

- **Exact byte positions.** The current origin table identifies instruction ordinals. Byte-accurate navigation would require recording offsets during binary encoding.
- **State migration.** Preserving delay history across structural edits requires a rule for mapping the previous ring and cursor to the new length.
- **Audio scheduling evidence.** Offline timing cannot explain missed live deadlines. Collect callback timing separately before attributing an audio glitch to a specific operator.
- **Authenticated model evaluation.** Run the single-tool scenario under a provisioned ordinary member and compare a real provider's choice of experiments with the deterministic fixture.
- **Backend integration.** Move the contributor change into the shared compiler toolkit once another frontend has checked the same origin semantics.

## Sources and reproduction material

This account describes a running implementation. The program listings, measurements and deployment records are the primary sources. The initial design documents also contain proposed features. The implementation and captured results specify which parts reached this prototype.

- [Pulse repository](https://github.com/wesen/2026-12-13--pulse-ir) and [workbench code at the eval change](https://github.com/wesen/2026-12-13--pulse-ir/tree/3cea23d/workbench).
- [PULSE-001 source collection](https://github.com/wesen/2026-12-13--pulse-ir/tree/3cea23d/ttmp/2026/12/12/PULSE-001--pulse-browser-workbench/sources) contains the Pulse textbook, experiment archive and Form Skate UI excerpts. `formskate/app/ui/agent.jsx` is the single-tool reference.
- [PULSE-002 experiments](https://github.com/wesen/2026-12-13--pulse-ir/tree/9fd5373/ttmp/2026/12/12/PULSE-002--programmable-pulse-workbench-and-interactive-compiler-graphs/scripts) include the Chrome runs, impulse script and full trace capture. The sibling `reference/` directory contains the diary and Slop deployment findings.
- [Compiler toolkit](https://github.com/go-go-golems/compiler-toolkit/tree/3d992083636851c43c436425178d47c0ee950d98) supplies SSA, lowering, Mid analysis, profiling, the Wasm backend and workbench components.
- The Slop reference implementation on the development machine is `/home/manuel/code/wesen/slop-computer`. See `apps/pinboard/js/agent.js` for session ownership and `pkg/doors/pages/assets/claude.js` for runtime history. The CLI pages `slop help capability-agent`, `slop help capability-slop`, `slop help page-runtime` and `slop help llm-access` describe the operator and browser APIs.
- The layout and interaction references were `form-skate-workbench-full.zip` and `form-skate-agent-design-system(2).zip`, particularly the thread view and approval pattern. Both figures in this article are captures of Pulse.

The original question concerned two programs with equal code size. The answer required three independent observations. The verifier accounted for the additional memory. The source trace identified the instruction that scaled the delayed sample. The impulse response showed when that value returned to the output. Together these provide a repeatable way to explain a change in sound from the program that produced it.
