---
title: "F12-OS: Web Audio and V8 JIT inside the Glimmung desktop"
aliases: [F12 Web Audio and JIT report, Glimmung browser internals]
tags: [project, operating-systems, browsers, v8, web-audio, scheduling]
status: active
type: project
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Web Audio and V8 JIT inside the Glimmung desktop

A browser on the Framework Laptop 12 returned `undefined` for both `WebAssembly` and `AudioContext`. The computer already ran WebAssembly in another browser program. It also had a working audio driver, a mixer and a Web Audio output device linked into the desktop executable. Why could a local application use neither facility?

The answer starts before the first line of application JavaScript runs. The operating system decides which memory a program may execute. The browser chooses how V8 will run scripts. Blink prepares a set of objects for each document. Once the application starts, a separate set of decisions determines whether an audio buffer becomes audible. We can examine every one of these steps in Glimmung, down to the page table entry and the sample sent to the audio controller.

This report covers the Framework Laptop 12 project begun on 24 December 2026. The observations come from run 53, principally generations 6 and 7 on 27 December. The companion [[F12-NOISE report]] explains how the application creates its sounds. Here we follow the browser and operating system that execute it.

> [!summary] What the laptop demonstrated
> - The desktop ran a WebAssembly function that returned 42 after we enabled executable memory for its program and changed V8 startup.
> - A Web Audio source could finish while the selected speakers were muted. The mixer, browser and user supplied different evidence about playback.
> - Compiled JavaScript still occupied the desktop thread for up to 677 ms during one export. The machine had threads and synchronization, but the local browser lacked a working Web Worker host.

## 1. Identify the program that owns the document

Glimmung has a text console and two graphical desktops. Classic arranges windows in tiles. Paper presents full-screen applications and a grid called Blocks. Both graphical desktops run inside one process named `browser`. Meta+Esc cycles through Classic, Paper and text. Entering Paper changes what the local browser displays.

There is also a program called `page`. It runs on the same laptop and loads Internet documents. The distinction matters because the browser is responsible for supplying services that Blink expects another part of Chromium to provide. A shared engine does not imply identical behavior.

| Question | Local desktop, `browser` | Internet document, `page` |
| --- | --- | --- |
| Where does a document come from? | Glimmung's local `web` service | Chromium networking, with Glimmung DNS and connections |
| Which document can we inspect? | The page containing Classic and Paper | The currently opened Internet site |
| Who may generate code? | The new uploaded image when launched with `code` and a successful probe | Already used the same permission and probe |
| How does audio start? | Local output follows the sound service's controls | The host starts with audible output disabled until permission is given |
| Can a document create dedicated workers? | The constructor remains absent | The program supplies a worker host and fetch context |

Both builds use Chromium 122.0.6261.171. The source tree identifies V8 as 12.2.281.28. The local browser retains its local document restriction. The Internet browser has a separate list of service calls it may make. These distinctions become especially important when a process can create executable memory.

![Exquisite Noise on the F12, showing the movement controls and Use in Paper](../../../../Attachments/f12-noise-sharp.png)

*Figure 1. The application runs inside a frame in Paper. Its parent owns the shared audio context so that a navigation sound can continue when the editor is hidden.*

The first diagnostic is a feature query in the document of interest. In Glimmung's shell we used the desktop service to evaluate JavaScript in that document.

```js
await services.browser.run(`
  JSON.stringify({
    audio: typeof AudioContext,
    offline: typeof OfflineAudioContext,
    wasm: typeof WebAssembly,
    worker: typeof Worker
  })
`)
```

The four initial values were `undefined`. After the changes they were `function`, `function`, `object` and `undefined`, respectively. The result establishes which names the document can resolve. To test their implementations requires further work. In particular, we checked the offline constructor's presence but did not validate an offline render with it. Noise generates its own arrays of samples.

## 2. How V8 acquires permission to generate machine code

### What changes when the interpreter gives way to a compiler?

A JavaScript engine can translate source into bytecode, a sequence of operations for an interpreter. The processor executes the interpreter's precompiled machine instructions. The bytecode it reads can remain in ordinary data memory. A just-in-time compiler also produces instructions for the processor while the application is running. Those bytes must eventually reside at addresses from which the processor may fetch instructions.

The distinction explains why the desktop could run a large JavaScript application while refusing to execute generated code. The existing V8 executable contained the interpreter. The kernel had loaded that executable before the application supplied its script.

V8's tiering manager decides how to execute individual functions. Ignition interprets bytecode. Sparkplug can compile bytecode to baseline machine code. Optimizing compilers such as Maglev and TurboFan can use observations about earlier executions to specialize later ones. For example, an addition inside a loop may repeatedly see numeric operands. Specialized code can use those observations subject to checks, and the engine can return to a more general execution mode when an assumption fails. Which tiers actually run depends on the build, runtime flags and workload.

The flag `--jitless` has several consequences in this version. The flag definitions disable Sparkplug, Maglev and TurboFan where available, and force interpretation of regular expressions. In V8's process initialization, the ordinary jitless configuration also disables exposure of WebAssembly. This explains why looking for a missing JavaScript library would not have repaired the original WebAssembly failure.

### Reading the launch declaration

The active desktop service has one line of text.

```text
#!browsercanvas 1500 code
```

The service is still named `browser`. The first word selects an uploaded executable image named `browsercanvas`. The decimal field sets the process memory ceiling in MiB. The final word requests the ability to run generated code. A different word, `threads`, governs eligibility for execution on additional processors. The line above does not request it.

In `kernel/service.c`, `first_line` converts the memory field into units of 4,096 bytes. Each MiB contains 256 such pages. The requested ceiling is therefore 384,000 pages, or 1,536,000 KiB. The limit controls how much memory the process can acquire. Launching it does not populate all those pages.

The launcher rejects a request for `code` when the named engine is one of the kernel's built-in programs. The desktop is an uploaded image. During process creation, `kernel/proc.c` copies the launch permission into the process. Its threads share that decision.

```mermaid
flowchart TD
    A["Service line selects browsercanvas"] --> B["Parse memory limit and code permission"]
    B --> C["Set permission on the lead process"]
    C --> D["Browser requests one anonymous executable page"]
    D --> E["Linux call translation selects ACCESS_CODE"]
    E --> F{"Kernel permits the mapping and the probe releases it?"}
    F -->|Yes| G["Start V8 with code generation allowed"]
    F -->|No| H["Start V8 with --jitless"]
    style G fill:#d2ecd9,color:#172a1d
    style H fill:#f9dfc6,color:#38220e
```

### Follow one mapping to the page table

At startup, `MayRunItsOwnCode()` requests a private anonymous mapping of 4,096 bytes with read, write and execute permissions. Anonymous means there is no underlying file. The code releases the mapping immediately. Both operations must succeed for the probe to return true.

The implementation used to be conditional on the outside-browser build. In the local build the function simply returned false. Commit `bcdfd48` removed that distinction. With the new executable, withholding the launch permission still selects the interpreter.

A request for a mapping goes through the program's Linux call translation in `user/linux/linux.c`. The function `how` converts a request containing both write and execute into Glimmung's `ACCESS_CODE`. The kernel checks the permission of the lead process in `sys_access`. The hardware ultimately consults entries in a page table when it translates virtual addresses into physical addresses.

| Requested access in Glimmung | Writable bit on a present page | Execute-disable bit on a present page |
| --- | ---: | ---: |
| `ACCESS_READ` | 0 | 1 |
| `ACCESS_WRITE` | 1 | 1 |
| `ACCESS_RUN` | 0 | 0 |
| `ACCESS_CODE` | 1 | 0 |

There are two cases in `kernel/ranges.c`. For a present page the kernel updates the permission bits directly. For a page that has yet to acquire physical backing it records the intended rights for later. This is why a successful mapping probe alone cannot prove that a generated instruction has executed.

A processor can cache an earlier translation, including its access rights, in its translation lookaside buffer. When the rights on a present page change, the kernel invalidates the translation with `invlpg`. If it changed any such entries, it also calls `spread_forget` to account for other processors. A stale restrictive translation could reject a valid write. A stale permissive translation could continue to allow an operation whose permission has been removed.

The probe itself requests simultaneous write and execute access. It establishes what this host permits. It does not tell us how long any particular V8 code allocation remains writable. Establishing that would require tracing the subsequent mappings and protection changes throughout compilation.

### A second consequence of the same flag

The `code` bit affects CPU accounting too. In `kernel/proc.c`, the limit on processor time consumed by a thread without a qualifying pause is two seconds normally and ten seconds for a program with this permission. The scheduler can give other threads turns during that interval. The ten seconds are a termination threshold, not a scheduling quantum.

This matters to an interactive application. A 677 ms calculation can finish comfortably below both limits while delaying a touch callback in the same JavaScript thread for a visibly long time. The kernel can schedule a different program. It cannot choose the next statement inside an already executing JavaScript function.

### Proving that execution works

The startup log said `browser: V8 makes machine code`. That line is printed from the probe result before Blink finishes initialization. We also ran a small module in the live document. The following is the complete test expression, suitable for evaluation in the desktop browser.

```js
const bytes = Uint8Array.of(
  0, 97, 115, 109, 1, 0, 0, 0,
  1, 5, 1, 96, 0, 1, 127,
  3, 2, 1, 0,
  7, 5, 1, 1, 102, 0, 0,
  10, 6, 1, 4, 0, 65, 42, 11
)
const module = new WebAssembly.Module(bytes)
new WebAssembly.Instance(module).exports.f()
```

The first eight bytes identify WebAssembly version 1. The type section describes a function with no arguments and one 32-bit integer result. The function section selects that type. The export section gives the function the name `f`. Its body declares no locals and ends with the bytes `41 2a 0b` in hexadecimal. They encode a constant integer 42 followed by the end of the expression.

The F12 returned **42**. The result exercises module decoding, instantiation, the call from JavaScript and execution of the function. There was no trace of the optimization tier chosen for the Noise generator. That is a different measurement.

## 3. How a page gets a Web Audio device

Restoring Web Audio required a different change. During document initialization, `FrameClient::DispatchDidClearWindowObjectInMainWorld` runs host code before the first script in the page. The desktop branch deleted the audio constructors from the global object. It also removed other facilities whose supporting services were absent. The new version leaves the audio constructors in place.

That change works because the existing port implements `AppPlatform::CreateAudioDevice`. This function passes the requested channel count and a render callback to `CreateSound`. The resulting C++ object implements Blink's `WebAudioDevice` interface. The browser already had to communicate with Glimmung's mixer for media playback. The Web Audio device reuses the same `Speaker` implementation.

The browser advertises a hardware sample rate of 48,000 frames per second and a callback size of 960 frames. Noise requests an interactive latency preference. This port's device factory accepts that hint but does not use it to change the block size. The call to construct a context cannot by itself promise any particular response time.

### The graph and the samples have different lifetimes

Noise computes the attack, body and space in JavaScript. Its renderer returns two arrays of floating-point samples and three shorter histories used to animate the picture. These arrays exist before playback. Export can write a file directly from them, even if no loudspeaker is available.

The Web Audio graph describes the processing to perform when a sound is played. A source node reads samples from an audio buffer. A gain node scales those samples. A compressor reduces the range between quieter and louder parts according to its settings. The destination supplies the result to the browser's output device.

```mermaid
flowchart TD
    A["Engine.render returns left and right arrays"] --> B["AudioBuffer"]
    B --> C["New source for each audition"]
    C --> D["Per-voice gain"]
    D --> E["Studio compressor"]
    E --> F["Shared AudioContext destination"]
    A --> G["Use in Paper retains the selected mix"]
    G --> H["Copy onset, taper and attenuate"]
    H --> I["New cue buffer and source"]
    I --> F
    A --> J["24-bit WAV export"]
    F --> K["Blink Sound and Speaker"]
    K --> L["Glimmung sound service"]
    style F fill:#cee6f6,color:#142333
    style J fill:#f6e5b8,color:#382812
```

The graph explains a subtle difference between two sounds that came from the same selection. The studio's audition passes through the compressor. The Paper cue takes its samples from the rendered arrays, applies its own envelope and connects directly to the destination. Playing the complete movement at a comfortable volume does not establish that the cue will be equally audible.

The application copies the two channels into an `AudioBuffer` with `copyToChannel`. It can keep that buffer for subsequent plays. An `AudioBufferSourceNode` can be started only once, so every audition creates another node. When the editor hides, Paper retains the embedded frame and the parent context. The temporary nodes can end independently of the application's visibility.

### A frame contains one sample per channel

The word *frame* has two meanings in this experiment. A display frame is one picture. An audio frame contains the samples for all channels at one instant. At 48 kHz, stereo audio contains 48,000 frames and 96,000 individual samples per second.

Consider the On audition measured in generation 6. Its source held 171,351 stereo frames. At 48 kHz that corresponds to 3.570 seconds. Two arrays of four-byte floats occupy 1,370,808 bytes. The source had a left-channel peak of approximately 0.388 on a scale where 1.0 represents full scale. These measurements establish that the source contained a signal before the output stage.

| Representation | How one stereo frame is stored | Bytes per frame |
| --- | --- | ---: |
| Generator and Web Audio buffer | One 32-bit float in each of two channel arrays | 8 |
| Browser write to Glimmung | Left then right, signed 16-bit integers | 4 |
| Exported WAV data | Left then right, signed 24-bit integers | 6 |

The export preserves more bits per sample than the browser's device connection. It also bypasses the studio compressor and the system volume. A valid WAV and an inaudible preview can therefore coexist.

## 4. From the render callback to the audio controller

### Who asks for the next samples?

The application schedules a source with `start()`. It does not call the driver once per sample. In the Glimmung port, `Speaker::Write` decides when to request more data. Its `Render` method clears an audio bus, calls the browser's render callback and converts the floating-point channel data to interleaved signed 16-bit samples. For a mono source bus it uses the available channel for both outputs.

There are several different units of work in this path. It is worth calculating each one before interpreting the log.

| Quantity | Frames | Time at 48,000 frames/s | Purpose |
| --- | ---: | ---: | --- |
| Default Web Audio rendering quantum in this Chromium source | 128 | 2.67 ms | Unit of graph processing |
| Glimmung device callback | 960 | 20 ms | Unit the host requests |
| Blink Web Audio queue target | 4,800 | 100 ms | Requested lead over playback |
| Paper tool cue | 2,400 | 50 ms | Chosen length of a sound |
| Paper navigation cue | 4,800 | 100 ms | Chosen length of a different sound |

The equal numbers in the third and fifth rows have independent causes. The browser requests a 100 ms lead so that it can deliver the next audio before the device consumes the previous audio. Paper's author chose 100 ms of material for a navigation cue. Changing the cue duration leaves the queue target unchanged.

A single device block contains 960 × 2 × 2 = 3,840 bytes. If a render starts at stream frame zero, successive single-block writes begin at 0, 960, 1,920 and so on. The offset is measured in frames. Advancing it by the byte count would place successive blocks four times as far apart as intended.

### Why the browser sometimes writes several blocks together

The browser's main thread shares its time with other work. `Speaker::Write` avoids issuing another write while a previous one is outstanding. It also keeps a time before which it should not submit the next batch. The initial pacing interval is half a block, or 10 ms. This lets the browser build a lead while the controller consumes audio.

Once it has a clock reading, the browser estimates how much material is still queued. In the running case it uses the time of the last observation and the number of frames between the position reported by the mixer and the next frame to submit.

```text
unheard_frames = next_frame - reported_heard
predicted_end  = observation_time + unheard_frames / sample_rate
delay          = max(0, predicted_end - current_time)
```

For example, suppose the browser has written through frame 9,599 and the mixer reports position 7,200. The next frame is 9,600. At the instant of observation there are 2,400 frames, or 50 ms, in the difference. If the stream continues at the expected rate and 12 ms elapse before the browser calculates the delay, the estimate falls to 38 ms. This is a worked example, not a timing observation from run 53.

When the browser is late, it can render up to five device blocks in one turn. The actual batch also depends on the estimated room. Queuing several blocks can recover the desired lead. It cannot recreate a sample at a physical time that has already passed.

### The message crossing the process boundary

In `user/browser/glimmung.cc`, `win_sound` converts the host's audio operations into six service calls. They are `open`, `write`, `pause`, `flush`, `volume` and `close`. Opening a stream supplies the rate, channel count and requested lead. The stream name is `film`, a consequence of sharing the implementation with media playback. That name appeared in the sound service while Noise was playing.

A write contains a short argument list, a zero byte and the raw sample bytes. The list carries the stream identifier and first frame number. The zero byte separates the textual fields from the binary data. Sending samples in this form avoids turning every integer into decimal text.

The host associates the service question number with Blink's tag, the operation and the stream. A reply can arrive after other work has run. The tag identifies the waiting operation. A separate generation number in the speaker prevents an old position report from replacing the current playback state after a flush. These are two different problems. A reply can belong to the correct object while describing an obsolete playback interval.

### The mixer has its own timeline

The sound service receives blocks from several programs. Each program numbers its own frames. The audio controller advances continuously through a shared circular buffer. The mixer has to map each program's local position to the controller's position. A piece in `js/drivers/mixer.js` records where a contiguous part of a stream starts in both coordinate systems and how many frames it covers.

If the next block arrives in time, the mixer extends the current piece. If the controller has already advanced beyond the position needed for a continuous join, the mixer schedules the new data at a position it can still modify. When the stream was due to continue, the intervening gap contributes to its `missed` counter. The service also delays its reply when too much data is queued. That delay limits how far ahead an eager producer can write.

The High Definition Audio driver allocates memory for a buffer descriptor list and a ring of periods. Direct memory access allows the controller to read sample data from that memory. The link position register counts bytes within the ring and wraps at the end. The driver divides by the frame width, follows the wrap and uses elapsed time and completion information to account for whole revolutions between observations. The mixer can then express progress as a cumulative frame position.

In this implementation `heard` is an estimate of stream position based on that machinery. The controller cannot report whether a listener heard a particular transient.

## 5. Why the editor was audible and the buttons were difficult to hear

### The first failure was mute

On the first trial, the browser had a running context, the mixer had a stream and the speakers were selected. The listener heard nothing. The sound service reported `mute=true` and `level=-30` for the internal speakers. Unmuting that output without changing its level produced clear playback, confirmed at the laptop.

The host's own permission to submit audible streams is an earlier decision. With the host flag off, the browser requests an `unheard` stream. The new local build permits ordinary output. The external build preserves its separate consent setting. Even an ordinary stream remains subject to the sound service's per-output mute and level.

There is also a fallback in Blink's device implementation. If it cannot open a mixer stream, a timer can continue consuming graph output into a scratch buffer. Some pages wait for the audio clock. This behavior lets their timelines advance. It also means a running context alone is particularly weak evidence of sound at the speakers.

### What Use in Paper actually assigns

In Noise, the eight play buttons are called movements. Each describes a schedule of events. **Use in Paper** takes the completed full mix for the selected movement from the editor's cache. If that mix is absent, the editor asks the user to play the movement first. A solo preview has a different cache key.

Assignment retains the rendered object in the parent page and auditions a navigation cue. It does not continually follow changes to a dial. Assign again to adopt a subsequent edit. The UI sounds switch controls these cues separately from studio playback. Reset clears the assignment, re-enables cues and plays the original navigation click. Restarting the desktop loses the assignment.

Paper listens for clicks during event capture. A matching button in the Ink top toolbar, such as Notes or Drawing, selects the short cue. App switches, blocks and matching navigation buttons select the longer one. Drawing a stroke produces no sequence of click sounds. The sound selection belongs to Paper and has no effect on Classic or the text console.

The duration came from an implementation choice. Glimmung's existing tone generator uses blocks of one twentieth of a second. We chose one such block for toolbar actions and two for navigation. There is no requirement in Web Audio, the mixer or the controller that a cue last either length.

For a selected mix, the implemented calculation for each output channel is

```text
N = min(source_length, 2400 for tools or 4800 for navigation)
for i from 0 through N - 1
    u = i / N
    cue[i] = source[i] × 0.16 × (1 - u²)
```

Both clips start at frame zero. A longer cue takes more material from the same source at the same speed. At 40 ms, the sample index is 1,920. The short window multiplies it by 0.16 × (1 − 0.8²) = 0.0576. The long window uses 0.16 × (1 − 0.4²) = 0.1344. Even a sample present in both clips can differ in amplitude by a factor of 2.33.

Now select Drip, Glass and Void and play **On**. With Chaos at zero, the second attack starts at 84 ms, frame 4,032. Drip gives the attack a 12 ms lead over the body. The second body therefore starts at 96 ms, frame 4,608. The toolbar cue ends before the second attack. The navigation cue contains 16 ms of the second attack and only 4 ms of the second body. At that body's start the gain is already down to 0.012544. Assigning On preserves little of the two-event pattern that makes it recognizable.

### A measurement with Off selected

A later listening question concerned the assigned **Off** sound. At that moment the editor displayed “Paper uses Off”, interface sounds were enabled, and the speakers were unmuted at −30 dB. We temporarily observed the buffers passed to `AudioBufferSourceNode.start`, switched to Ink, clicked Notes and Drawing, and returned to Noise. The instrumentation was then removed.

| Action | Frames | Peak in dBFS | RMS in dBFS | Source ended |
| --- | ---: | ---: | ---: | --- |
| Noise → Ink | 4,800 | −24.68 | −43.79 | Yes |
| Notes | 2,400 | −34.59 | −53.11 | Yes |
| Drawing | 2,400 | −34.59 | −53.11 | Yes |
| Ink → Noise | 4,800 | −24.68 | −43.79 | Yes |

Here dBFS expresses level relative to a sample magnitude of 1.0. Peak is 20 times the base-ten logarithm of the largest absolute sample across either channel. Root mean square, abbreviated RMS, is the square root of the mean squared sample value over both channels and the entire clip. RMS includes the quiet portions. It is a measure of signal amplitude, with no compensation for the ear's differing sensitivity to frequencies.

The toolbar clip peaked **9.91 dB below** the navigation clip. The common 0.16 multiplier alone removes approximately 15.92 dB relative to the source before the taper. The selected speaker setting then applies an amplitude factor of approximately 0.0316. Applying that factor alone to the measured toolbar peak gives an estimated −64.59 dBFS. This is arithmetic on digital levels. It does not predict sound pressure at the listener's ear.

All four sources began while the context still reported `suspended` and all four eventually emitted `ended`. The player requests a resume asynchronously. During the observation interval the mixer advanced from 1,402,701 to 1,438,177 heard frames. The cumulative missed count rose from 130,055 to 131,747. The difference of 1,692 frames corresponds to 35.25 ms at 48 kHz. The interval included several actions. We cannot assign that entire gap to any one clip.

These data explain why the answer to “does it work?” has several parts. The controls invoked the correct paths. The sources had nonzero data. The mixer advanced. The short cue contained much less energy, and playback also had measurable gaps. We did not record the acoustic output of these four actions.

### How to choose a duration

Short feedback is a common design recommendation. [Microsoft's Windows sound guidelines](https://learn.microsoft.com/en-us/windows/win32/uxguide/vis-sound) recommend effects shorter than one second and caution against frequent distracting sounds. That broad recommendation leaves the actual length open. Neither 50 nor 100 ms is a standard for arbitrary synthesized movements.

An appropriate next experiment would hold the selected render and speaker setting constant. First compare the existing cue with a longer excerpt at matched RMS. Then hold duration fixed and compare levels. Test whether a listener can identify the gesture and whether repeated use becomes intrusive. If both duration and gain change in the same trial, an improvement in audibility does not tell us which mattered.

## 6. Reading a warning about missing samples

The browser log from generation 7 included the following fields.

```text
PushPullFIFO: underflow while pulling
availableFrames=64, requestedFrames=960, fifoLength=16384
```

The first-in, first-out queue holds output from the Web Audio graph until the device asks for it. Its capacity was 16,384 frames. Only 64 were available for this request. In this version of Chromium, `PushPullFIFO::Pull` copies what is available and fills the rest with zeros. The shortage in that pull was 896 frames, approximately 18.67 ms.

The number 64 is interesting. With the default 128-frame graph quantum, eight quanta supply 1,024 frames. A pull of 960 would leave 64. Chromium's `AudioDestination` contains a priming path using the ceiling of the callback size divided by the graph quantum. This arithmetic gives a plausible origin for the remainder. It does not explain why the queue had not received another block when the next request arrived. Confirming that requires the order and times of pushes and pulls.

There are two separate places where a gap can arise.

- **Inside Chromium**, samples may be unavailable when the browser fills the next device block. The browser can still submit a correctly sized block containing zeros.
- **Inside the Glimmung mixer**, a block can arrive too late for a continuous join even if every submitted sample was valid.

Adding the two counters would count different events with no alignment in time. A useful capture would pair the timestamp of the graph pull, first stream frame, service submission, mixer placement and hardware position for the same block.

### Why silence still used the processor

An open audio context can continue requesting samples after its last audible source ends. The initial player left the stream running. Paper now counts active source nodes, including short grains created when a band scrolls. A new source cancels pending idle suspension. When the last source ends, the player waits 100 ms before asking the context to suspend. That interval matches the host's requested queue lead.

A later check showed the active stream paused, with `heard=30823` and `missed=17283`. The waiting interval is a choice based on the host configuration. It does not measure the tail of each sound. The underflow on resume is a reason to compare the first cue after idle with a second cue while the context is already running.

## 7. What compiling JavaScript changed, and what remains serial

The exported Drip, Glass and Void pack provides a useful distinction between throughput and responsiveness. We measured each call to `Engine.render` using the browser clock. The 18 calls produced 3,065,375 stereo frames, or 63.862 seconds of audio. Their recorded durations sum to 3.457 seconds. The median was 148.5 ms. The shortest call took 87 ms and the longest, Wake, took 677 ms.

The generator produced about 18.5 seconds of audio per second spent inside those calls. Yet the longest call occupied the document thread for the duration of roughly 41 display intervals at 60 Hz. A user can experience sluggish controls while the generator comfortably exceeds real-time throughput. These measurements exclude ZIP construction and file transfer. Fresh seeds and different movements also make the sequence unsuitable for estimating the improvement due to JIT alone.

We have a second observation from [[F12-INK report]]. The crowded Echo workload produced 157 drawing updates in 2.6101 seconds in generation 5 and 160 in 2.6048 seconds in generation 7. In the latter run the browser attributed 47.2 ms to animation callbacks and 1,860.45 ms to drawing across the polling interval. The host's frame scheduling also changed. These results motivate measuring painting separately before investing in another compiler for the brush.

### Three meanings of parallel work

The desktop application can put a calculation in a timer. That gives the event loop an opportunity to process earlier events before the calculation begins. During the calculation, other callbacks in the same document thread still wait.

A dedicated Web Worker supplies a second JavaScript execution context with its own event processing. Noise already knows how to send a render specification to a worker and transfer the finished channel buffers back. The desktop browser currently supplies neither a worker host factory nor a fetch context. Its outside counterpart uses a network loader. A local implementation needs to obtain scripts through the same local service boundary as the parent document.

The third question is where the kernel runs those threads. Glimmung can run eligible user threads on other processors. They return to the first processor for system calls. The kernel already supports waiting on a shared 32-bit word. A thread supplies an expected value. If the word has already changed, it can continue without sleeping. Otherwise it can park until another thread wakes it or a deadline expires. The Linux layer translates supported futex operations to those primitives. A browser can use thread synchronization without exposing shared JavaScript memory to the application.

During the recorded experiment, `bench.spread()` returned `on=false`, `starts=0`. The next controlled test should separate two changes. Run the same seeded job in a worker with processor sharing disabled. Then permit one additional processor for browser helper threads. Compare the longest input delay, job completion time and missed audio frames. The first comparison tests interleaving. The second tests simultaneous computation.

## 8. Reproducing the diagnosis

Start with a known selection and record the current service declaration. Keep the operating system's volume unchanged until the output and its mute state have been identified.

1. **Check the document.** Run the feature query in section 1. Record whether it was evaluated by the F12 desktop, the Internet program or a development browser.
2. **Check generated code.** Compare the startup log with the return value of the module in section 2. An absent WebAssembly object and a failed module invocation are different observations.
3. **Check the signal.** Inspect the frame count and maximum absolute sample before starting a source. For a Paper action, inspect the shortened buffer after its envelope, rather than inferring its level from the full audition.
4. **Check the selected output.** Read `await services.sound.status()`. Record the output name, level, mute and stream identifier. Compare the same stream's `heard`, `missed`, `paused` and `runs` before and after one action.
5. **Separate restart from steady playback.** Compare a cue after idle with a second one while the context is active. Record any FIFO warning with its requested and available frames. Ask the listener whether both were recognizable.
6. **Check memory independently.** A successful audition exercises one mix. Exporting all variants keeps more data live at once. A 256 MiB instance failed a 13,754,368-byte allocation during isolated export. The 1,500 MiB instance completed the export and all eighteen WAVs passed verification. The 253,076 KiB observed after export is a sample taken after completion, not a peak requirement.

The most useful distinction in this investigation was between a permission, a functioning implementation and an observed result. A process can have permission to generate code without optimizing a particular loop. A graph can complete without producing an audible sound. A renderer can exceed real-time throughput and still delay interaction. Each claim needs a measurement at the point where the claimed behavior occurs.

## Source map and evidence

The links below fix the [F12 project](https://github.com/wesen/2026-12-24--f12-os) at revision `6f92320`. The repository requires access. The measurements of assigned Off cues came from the follow-up live test described in section 5. The earlier run record covers the initial mute, export timings, allocation failures and Echo comparison.

| Question | Source to inspect |
| --- | --- |
| What was measured on the F12? | [Run 53, generations 6 and 7](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/notes/hw-runs/2026-12-27-cycle53-gen7-noise.txt) |
| Who can create executable mappings? | [Service declaration parser](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/kernel/service.c#L345-L431), [Linux mapping translation](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/linux/linux.c#L225-L272), [page permissions](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/kernel/ranges.c#L111-L151) |
| How is CPU time limited? | [Process accounting](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/kernel/proc.c#L590-L625) |
| How is V8 started? | [Mapping probe](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/main.cc#L694-L698), [startup flags](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/main.cc#L766-L777), [document initialization](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/frames.cc#L340-L370) |
| How do samples reach the mixer? | [Device factory](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/document.cc#L88-L100), [speaker loop](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/media.cc#L553-L689), [audio device](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/media.cc#L762-L835), [message encoding](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/glimmung.cc#L1780-L1819) |
| What do the counters mean? | [Mixer placement and clock](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/drivers/mixer.js#L210-L313), [output gain](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/services/sound/service.js#L246-L257), [controller position](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/drivers/hda.js#L349-L396) |
| Which sounds play? | [Paper click handling](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/services/desk/ui/paper.js#L112-L125), [cue generation](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/services/desk/ui/paper-sound.js), [studio playback](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/services/desk/ui/noise.js#L242-L337), [movement timing](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/js/services/desk/ui/engine.js#L1353-L1363) |
| What would a worker require? | [Worker host](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/workers.cc), [local hooks](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/browser/blink/frames.cc#L161-L170), [park and unpark](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/kernel/thread.c#L79-L105), [futex translation](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/user/linux/threads.c#L206-L229), [processor sharing](https://github.com/wesen/2026-12-24--f12-os/blob/6f923200dff71f566ec81153ccb94a065f13ce31/book/kern/devloop/kernel/spread.c#L1-L22) |

For the engine details, the inspected Chromium 122.0.6261.171 build tree contains `v8/include/v8-version.h` lines 11–14, `v8/src/flags/flag-definitions.h` lines 710–734, `v8/src/init/v8.cc` lines 193–205 and `v8/src/execution/tiering-manager.cc` lines 156–220. In `third_party/blink/renderer/platform/audio/`, consult `audio_destination.cc` lines 386–401 for priming and `push_pull_fifo.cc` lines 177–204 for the zero fill and diagnostic. See [[F12-V8 report]] for the earlier work that allowed the same engine to start on Glimmung.
