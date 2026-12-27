---
title: "F12-OS: When drawing the sound room interrupts audio"
aliases: [F12-NOISE2 report, Noise room and browser scheduling]
tags: [project, operating-systems, web-audio, scheduling, wasm, graphics]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When drawing the sound room interrupts audio

In one interval of 5.643 seconds, the browser on the Framework Laptop 12 ran 247 animation callbacks. The audio clock advanced by 139 milliseconds. The callbacks themselves took 894 milliseconds. Where did the remaining time go, and why did a computer capable of drawing 44 pictures per second have difficulty playing a prepared sound?

We encountered this problem while integrating the second edition of Exquisite Noise into Glimmung. The application lets a person construct a sound by assembling illustrated creatures, placing them in a room and specifying when each one acts. One of its outputs is a short sound for the desktop. Another is a complete recording of a moving group. It exercises the graphics system, the JavaScript engine, the browser's audio implementation and the operating system scheduler in a single interaction.

> [!summary] Results on the laptop
> - The local desktop ran the supplied synthesis engine in a dedicated Worker. CTK generated two stateful stereo filters as WebAssembly SIMD. An AudioWorklet measured the live output.
> - A browser wake could prevent the application from reading queued messages during continuous drawing. After changing the polling rule, a warmed room played approximately five seconds of audio in five seconds of wall time. Short gaps remained.
> - Moving the browser to the other performance core reduced the load reported on the first processor. It also produced fewer pictures and more missing samples in the measured pair.

This report covers cycle 53, generations 8 and 9, on 27 December 2026. [[F12-NOISE report]] describes the first studio. [[F12 Web Audio and JIT report]] explains how the desktop obtained Web Audio and executable memory. Here we examine what occurs when an application uses those capabilities continuously.

## 1. Where the application runs

![The room with three independently timed creatures and a grid of 26 movements](../../../../Attachments/f12-room-studio.png)

*Figure 1. A desktop Chromium capture of the integrated page. The movement grid selects a score. Each named row below it controls one contributor to the mix.*

A **service** in Glimmung has a name and receives messages. A page is a document interpreted by a browser. The distinction matters because a developer can open a new interface without creating a new unit of execution that the kernel can schedule.

The desk service remembers arrangements and pins. Its page offers two presentations. Classic uses windows, tabs and workspaces. Paper presents full-screen activities and illustrated Blocks. The function showPaper in desk.js imports paper.js and creates the second view once. Switching views changes the visible part of the document. The text console is a separate display choice.

In Paper, show in paper-apps.js creates an iframe the first time someone selects Noise. An iframe has a document, a JavaScript global object and a coordinate system of its own. The surrounding document retains the frame when the user selects another activity. Noise can therefore keep an edited room while the user goes to Ink. The two documents have the same origin and can share an object called paperSound.

The local browser is an operating system program. It presents the desktop and runs scripts. The sound service is another program. It combines streams, manages output selection and mute, and arranges for the audio controller to read samples. A separate browser program called page handles websites. Its ability to create a worker did not imply that the local desktop had the same ability.

```text
desk service                         browser program
  arrangements and pins  <-------->  desktop document
                                       Classic view
                                       Paper view
                                         Noise iframe
                                           controls and Canvas 2D
                                           synthesis Worker
                                         shared AudioContext
                                           studio and desktop cues
                                           peak observer in AudioWorklet
                                              |
                                      browser speaker submission
                                              |
                                      sound service
                                         mixer -> device buffer -> codec
```

A thread is an execution context that the scheduler can run independently. Two functions called in sequence on the same thread cannot run concurrently merely because a second processor is free. That observation determined which changes could help Noise.

## 2. A movement, a voice and a recording

A movement is a sequence of timed events. A creature supplies the sound made in response. The head supplies an attack, one to three bodies transform or sustain it, and the legs select a spatial effect. A joint specifies how one part acts on the next. A short hit, a sustained hum and a sequence of muttered sounds have different generation procedures. The studio can combine up to five creatures. Its 26 movements range from Tap to Warp.

![Close-up of a single creature and its synthesis controls](../../../../Attachments/f12-room-close.png)

*Figure 2. Close-up editing. A change to one part changes the synthesis recipe. Pitch, bite, grain, motion, space and chaos vary how that recipe is evaluated.*

The serialized scene contains a list of creatures, the room size and the chosen movement. Runtime objects include active source nodes, positions used for animation and buffers awaiting playback. The application stores these separately. A WeakMap associates temporary state with a creature object. When the application snapshots the scene for export, it can copy the editable values without attempting to clone live browser objects.

The synthesis engine returns two arrays of samples and lower-rate amplitude envelopes used for drawing. An envelope describes how an amplitude changes over time. For a drawing envelope, envOf groups 480 frames at 48 kHz. Each group represents ten milliseconds. It sums squared samples from the two channels, takes a square root, scales the groups relative to the maximum and applies a power of 0.7. The resulting values drive visible motion. They are unsuitable as a calibrated sound-level measurement.

Player.toBuffer copies a render into an AudioBuffer and can release its original arrays. Code that tries to assign the raw arrays later can encounter missing data. Even if those arrays were retained, they would omit other creatures and the shared room. The assignment operation therefore uses the same offline graph that makes recordings.

### Stereo position has several independent components

A strip is the part of the mixing graph associated with one source. In player.js the position has a horizontal coordinate x and a depth z. Let s denote room size. The implementation computes

```text
distance = z × (0.5 + 1.15 × s)
direct gain = 1 / (1 + 2.3 × distance)
low-pass cutoff = 19000 × 2^(-2 × distance) Hz
pan = clamp(x × (0.95 - 0.2 × z), -1, 1)
```

Consider the creature at x = 0.3 and z = 0.7 in a room of size 0.45. Its distance parameter is 0.71225. The direct gain is about 0.379 and the cutoff is approximately 7.08 kHz. Pan is 0.243. The left channel is delayed by 0.3 × 0.00062 seconds, or 186 microseconds. At 48 kHz this corresponds to 8.928 sample intervals. A delay node can represent that fractional delay.

The signal also feeds a shared convolution effect. Convolution adds a scaled copy of the room's response for each input sample. Consequently a room can still be producing audible output when the original source has ended. The live player keeps the context available for the response time. Offline rendering allocates time beyond the nominal ends of the voices. A compressor after summing reduces peaks when several contributors play together.

The room and close-up supply different selections to Use in Paper. The room supplies all creatures. Close-up supplies the selected one. Save this sound makes a complete mix and, in a multi-creature room, one recording per creature. Save all 26 makes a mix per movement. Separately rendered tracks can differ from a sum of the original voices because gain depends on the number of contributors, compression is nonlinear and walking can involve random choices.

### A file tests a different property from playback

The local application writes a ZIP in successive 262144-byte pieces to the Files service. Each reply names the accumulated length. The last must also report completion. An ordinary browser downloads the same kind of Blob. In generation 8 we read the laptop's file back and checked its ZIP checksums, WAV headers, payload lengths and nonzero samples.

| Device recording | Stereo frames | Seconds at 48 kHz |
|---|---:|---:|
| Off, full room | 240,958 | 5.020 |
| First creature | 168,929 | 3.519 |
| Second creature | 242,421 | 5.050 |
| Third creature | 156,385 | 3.258 |

Each WAV used two 24-bit channels. One frame therefore occupied six bytes of sample data. The full mix contained 1,445,748 bytes of samples. The entire ZIP measured 4,852,784 bytes. Separate host checks covered 30 files across the two export modes. Only the four-member pack was read back from the F12. A correct file can take any amount of time to generate. Live output has a deadline for each block.

## 3. Why the desktop clicks were faint

The first version took the initial 50 milliseconds for a tool and 100 milliseconds for navigation. It multiplied the samples by 0.16 and attenuated the waveform progressively from the start. Off had a second attack around 92 milliseconds. That attack could not appear in the tool sound and came very late in the navigation envelope.

Two measurements of the earlier Off assignment gave peaks of −34.59 and −24.68 dBFS. The unit dBFS expresses a level relative to a digital full-scale amplitude of one. For peak amplitude p greater than zero the formula is 20 log₁₀(p). A digital peak says nothing by itself about the acoustic level at the listener's ear.

![The two independent length sliders, peak control and the Stop using in Paper action](../../../../Attachments/f12-room-cues.png)

*Figure 3. The host test set navigation to 620 ms while leaving tools at 180 ms. The assignment can be cleared without changing the slider values.*

A useful first duration needs to include enough of the sound to identify it. Yes places an event at 148 ms. A Drip contribution can add 12 ms. Allowing one more 20 ms device block gives 180 ms. Navigation initially receives twice that interval. The ratio is a design choice inherited from the earlier interface. Both lengths are editable from 20 to 1000 ms. These values are specific to this set of movements and the transport. They are not a general rule for sound design.

The player finds a common onset where the sum of the absolute channel amplitudes reaches 0.0004, the silence criterion used by the WAV writer. It keeps up to one second from there. For each requested duration it takes the available frames, fades the last block to zero, finds the largest absolute sample across both channels and scales both by the same factor. Using one gain preserves the interchannel level difference. A silent input stays silent. A setting of 40 percent gives a peak near −7.96 dBFS. Two sounds with equal peaks can still differ considerably in perceived loudness.

| Action | Frames observed | Duration | Peak |
|---|---:|---:|---:|
| F12 tool preview | 8,640 | 180 ms | 0.400000006 |
| F12 navigation preview | 17,280 | 360 ms | 0.400000006 |
| Host navigation after editing | 29,760 | 620 ms | 0.400000006 |

The last digits are the binary32 representation of 0.4. Peak normalization applies to each prepared clip independently. Overlapping clips can sum above that value. The service's speaker level remains a separate setting. We increased it by one standard mixer step, from −30 to −27 dB, after the user requested louder output.

Use in Paper performs a capture. Replace in Paper repeats it with the current scene. Stop using in Paper returns to the default desktop clicks while retaining preferences. Mute cues affects automatic feedback. The preview buttons deliberately allow auditioning a muted setting. Reset cues also restores the defaults. The assigned excerpt lives in the current desktop session. The scene and preferences use local storage. An ordinary movement button in the studio does not use the excerpt. A studio voice that breaks up needs a different diagnosis.

## 4. Compiling useful work

The compiler-toolkit checkout contains a circuit compiler with a small JavaScript kernel language. A kernel processes one sample at a time. Variables retained between calls represent state. A parameter that can vary without changing the operations is stored in knob memory. The compiler can then move expressions that depend only on those parameters outside the sample loop.

We first tested a recurrence taken from the coil instrument. For each input x and coefficient a, update a previous value v as follows.

```js
v = v + (x - v) * a
```

With an initial state of zero and input samples 1, 0, 0, the two settings give different outputs.

| Sample | a = 0.5 | a = 0.25 |
|---|---:|---:|
| First | 0.5 | 0.25 |
| Second | 0.25 | 0.1875 |
| Third | 0.125 | 0.140625 |

Each column depends on its own preceding value. The columns are independent of each other. A SIMD instruction performs the same operation on several values. The circuit compiler's time-domain SIMD target puts two double-precision values in a 128-bit vector. Assigning an independent state to each lane preserves the dependence along time. Treating adjacent samples of one filter as independent would give the wrong answer.

The generated test module contained 157 bytes. The desktop executed its three input frames and returned the six expected values exactly. That proved that this compiler and the restored V8 execution path could run a stateful SIMD program on the laptop.

### From a test to the engine

The shipped code uses two different operations from the real render path. The first is the high-pass filter that removes low-frequency energy before gain adjustment. The second weights both channels before the loudness calculation. Each lane receives the appropriate channel through a lane selector. The filter coefficients come from the existing state-variable filter implementation. The compiled program processes blocks of up to 1024 frames, the layout supplied by CTK. State survives across consecutive blocks and is cleared for each new sound.

A small rounding detail matters. The original weighting pass wrote the left channel's squared result to a Float32Array. It then added the right channel's result to that rounded value. A stereo implementation that adds two double-precision squares before the first rounding changes the result. The replacement uses Math.fround on the first square, then adds the second and stores the sum. That preserves the original order.

The host generator in book/kern/devloop/host/noise-dsp.mjs emits two modules of 499 and 351 bytes plus their memory layouts. The page and worker instantiate them at runtime. Changing data is inexpensive. The compiler itself runs on the development host. The design does not yet compile arbitrary new user graphs on the laptop.

We compared a fixed Zip, Drum, Void, Off render with the version before compilation. Both stereo arrays and the drawing envelopes matched exactly over 169,117 frames. We then timed only the loudness routine on the development machine in the order JavaScript, SIMD, SIMD, JavaScript.

| Implementation | First observation | Second observation |
|---|---:|---:|
| JavaScript | 1.464 ms | 1.536 ms |
| Wasm SIMD | 1.290 ms | 1.428 ms |

The means differ by about 0.14 ms per invocation. This test includes the transfer into Wasm memory. It measures one stage of one sound on the host. It provides no basis for estimating a whole-room speedup on the laptop. A change of this size cannot by itself explain the seconds missing from the audio clock.

## 5. Two kinds of browser thread

A dedicated Worker accepts jobs from the page. Noise already had a queue that could send a recipe to engine.js, receive typed arrays and transfer ownership of the two channel buffers. With no Worker constructor, the queue used a timer. That yielded before starting a job. Once the timer callback entered the synthesis code, the page had to wait for the entire computation.

The external browser in Glimmung already used Chromium's dedicated-worker host. The local browser removed the constructor, returned no host and provided no fetch context for a worker. Removing only the line that hid the constructor would have exposed an unusable API.

The revised implementation shares the worker host and thread context. The external program retains its network loader and its origin-specific broker. The local worker obtains a Mojo connection to a loader on the page thread. Mojo is Chromium's mechanism for sending calls across execution boundaries. The local loader accepts installed UI resources through Glimmung's existing Exchange request path. That matters because the map of pending requests is owned by the page thread. A worker must not mutate it concurrently. The top document and initiating frame must have the local origin. An arbitrary Internet site cannot obtain the same permission by choosing a similar server name.

The first run returned three completed worker jobs and zero page jobs. The distinction is observable in Player.workerJobs and Player.pageJobs. A successful constructor is weaker evidence. A worker can be created and fail while loading a dependency. A useful test must reach the result handler.

### Why the worklet failed after the worker succeeded

An AudioWorklet is a way of running a JavaScript processor as part of audio rendering. It can examine each block of samples. The browser exposes processor registration through the audioWorklet object of an audio context. Before the change AudioWorkletNode existed, the desktop reported an insecure context and audioWorklet was undefined. We enabled trust for the exact service origin inside the local program, whose requests go to local services. The external web browser retains its network security rules.

The first attempt to open the meter terminated the browser. The operating system log identified Linux system call 144. On x86-64 this is sched_setscheduler. Chromium 122's platform_thread_linux.cc requests the round-robin real-time scheduling class for a real-time audio thread. It already handles refusal by falling back to its ordinary priority path. Glimmung's Linux compatibility layer terminated programs making an unknown call. We taught it to return EPERM for this unsupported request. The worklet now runs under normal scheduling. It has no real-time guarantee.

The test connected a buffer containing 9600 frames of constant amplitude 0.25 to an observer with no audio outputs. A port delivered two readings of 0.25. The source ended and the context closed. The final message arrived after the ended notification in this run. An event on the page and a message arriving from the rendering thread can be observed in a different order from the computations that produced them.

![Physical F12 display with the stereo peak meter and movement controls](../../../../Attachments/f12-room-meter.png)

*Figure 4. The local desktop during generation 9. We briefly held animation requests for this capture because the display reader had sampled a partially drawn frame. The meter shows the latest reported interval during decay.*

The actual meter observes the shared output through a parallel connection. It consumes the current channel arrays, accumulates the largest absolute value and posts a nonzero observation approximately once per 100 ms of rendered audio. It leaves the speaker connection direct. It shows the latest reported interval, so a very low final reading can be the decaying tail. It cannot report acoustic pressure or the number of missing output frames.

A second problem involved the lifetime of the audio context. A gesture could resume an existing context without scheduling another suspension. Opening a silent settings panel was enough to leave the device running. The revised player routes a repeated wake through the parent's context method, which arms the idle timer when there are no tracked voices. A subsequent check found a suspended context before pressing Try tool.

## 6. The two deadlines

At 60 refreshes per second a new display interval begins every 16.67 ms. At 48 kHz the speaker consumes 960 stereo frames in 20 ms. The browser aims to queue 4800 frames, or 100 ms, ahead of playback. The queue is finite. If it contains 1920 frames when the producer stops, the remaining margin at that moment is only 40 ms.

The sound service reports heard and missed for each stream. Heard identifies the stream position at the codec. Missed counts frames of silence inserted when the source supplied no data in time. Those frames have no stream position. Generation 8 recorded the following pair while the room was active.

| Counter | First read | Second read | Change |
|---|---:|---:|---:|
| heard | 1,377,149 | 1,433,787 | 56,638 |
| missed | 217,861 | 1,788,883 | 1,571,022 |

At 48 kHz the increase in missed represents 32.73 seconds of accumulated silence. These readings covered interaction over an extended interval. They do not establish the duration of any one gap. Nor do they establish which part of the producer was delayed.

### What a picture costs

The browser records the elapsed time of the paint operation and four phase totals. The elapsed measurement uses the host clock. Most of the phase measurements in the local path use the first thread's CPU clock. Time spent waiting to be scheduled contributes to the first measurement and need not contribute to the second. The browser can also do work outside the four named intervals.

| Generation 9 counter before the polling change | Total |
|---|---:|
| Pictures with changed pixels | 7,139 |
| Passes returning no changed rectangle | 348 |
| Elapsed paint time | 136,494.452 ms |
| Animation | 22,094.92 ms |
| Lifecycle work labeled layout | 72,757.33 ms |
| Comparison | 884.27 ms |
| Drawing | 33,803.20 ms |

Dividing the elapsed time by 7487 passes gives 18.23 ms. If the page immediately requests another frame and this workload persists, there need be no idle interval between pictures. The application can saturate the first processor while callback execution itself accounts for only a fraction of each picture.

The name layout led to an overly specific initial explanation. In the desktop's paint path, the timer starts after Page::Animate and stops after UpdateAllLifecyclePhases and RunPostLifecycleSteps. These calls include processing changes to style and geometry, preparing paint and updating the page's recorded drawing operations. A changed canvas can require work in this interval even with an unchanged document structure. The drawing interval later replays recorded work into pixels.

A second run varied two sources of visual change. Transparent controls over moving creatures follow the figures so they can be selected and dragged. We temporarily prevented writes to their transform property, then also hid the main canvas while leaving the application running. Each interval lasted about two seconds.

| Condition | Passes | Animation ms/pass | Lifecycle ms/pass | Draw ms/pass |
|---|---:|---:|---:|---:|
| Normal | 101 | 1.18 | 6.50 | 3.46 |
| Fixed target transforms | 96 | 1.76 | 8.41 | 4.39 |
| Fixed targets and invisible canvas | 124 | 2.01 | 1.53 | 0.42 |

Freezing transforms alone produced no reduction in this trial. Hiding the canvas markedly reduced the two presentation-related intervals. Even then, the main thread consumed about 1.43 CPU seconds over 2.02 seconds of wall time. Something else still demanded substantial work. The test does not isolate path construction, antialiasing, paint recording or memory copies individually. It does establish that eliminating target motion alone would be a weak first optimization.

### A wake that postponed queued work

The desktop browser does more between pictures than call Chromium. It exchanges messages with services. To display a frame it asks the screen service to copy the changed regions and waits for a numbered reply. While waiting for this specific reply, it may receive a wake request from a browser thread. The wrapper records that it owes the event loop another turn.

The earlier win_next handled this flag by returning immediately. The caller could then run another frame. If the next synchronous screen operation also encountered a wake, the browser could repeat this sequence without polling its inbox for other messages. Sound replies and interactive requests shared that inbox. Even a request for the browser's counters timed out once after five seconds.

The change in user/browser/glimmung.cc is small. A pending wake changes the deadline for the next receive to zero. The kernel operation in kernel/ucall.c checks for an eligible message before it tests the deadline.

```text
when the loop needs another event
    if a wake was recorded during a synchronous request
        set the receive deadline to zero
    look for an ordinary message
    if one is ready, process it
    if none is ready and the deadline has arrived, return to Blink
```

This preserves both responsibilities. A wake does not make the loop sleep. A queued answer can still be consumed. The application can now acknowledge audio writes even when the next picture is already due.

Before that change we varied how quickly the page requested another callback. With a zero-delay timer the audio clock advanced 139 ms in 5643 ms. With 100 ms spacing it advanced 5419 ms in 5553 ms, and the service's missed counter did not increase between the surrounding observations. The latter setting limited visual updates to about ten per second. We removed the experimental pacing override. The final measurements below use the ordinary animation loop.

## 7. What moving the browser accomplished

Glimmung can send eligible user threads to other logical processors. System calls and other kernel work still return to the first processor. The kernel can permit helper threads to leave or allow the main thread to leave as well. The setting is a policy about eligibility. It is not a guarantee that a particular thread occupies a dedicated core continuously.

With only helper threads eligible, CPU 4, an efficiency core, reported 2.4 percent active and 97.5 percent in C1 in one observation. CPU 0 reported 99.9 percent active. C1 is a shallow idle state. It describes the processor's behavior when there is nothing ready to execute there. A thread blocked on a response can coexist with a fully occupied processor running other work. The per-core sample named the browser program. It could not distinguish synthesis, worklet execution and browser housekeeping.

For a placement comparison we used the same three creatures and replayed Think. The count of completed worker jobs stayed at eleven and the fallback count stayed at zero. There was no new synthesis job in either interval. We observed the new polling build for about five seconds per placement.

| Measurement | Helpers eligible for CPU 4 | Entire browser eligible for CPU 2 |
|---|---:|---:|
| Browser audio clock advance | 4.920 s | 4.960 s |
| Wall time around playback | 5.056 s | 5.020 s |
| Nonempty pictures | 205 | 167 |
| Secondary processor time over the counter interval | 0.110 s | 4.132 s |
| Inserted silence | 706 frames | 2,966 frames |
| Silence at 48 kHz | 14.71 ms | 61.79 ms |
| Final first-processor awake sample | 99.9% | 25.9% |

The measured pairs show why processor utilization alone is a poor objective. In the second trial the first processor was free much more often. The application still had a relatively expensive paint path. It produced fewer pictures and the service supplied more silence. In this experiment we changed the type of secondary core and main-thread eligibility together. A single ordered pair cannot tell us the independent effect of either change. We restored helper-only placement after the comparison.

The audio clock advanced near wall time in both trials. Brief gaps persisted. Later the Blink log recorded internal PushPullFIFO underflows after we enabled the meter. An empty browser FIFO and missing frames in the OS mixer are observations at different boundaries. Their counters have different units and must be examined separately. The placement comparison preceded the final meter check.

## 8. Temperature, frequency and scheduling policy

The processor can be awake for a fraction of the sample interval and operate at high frequency throughout those active periods. One sample showed 62.3 percent awake, 4420 MHz while active, 12.56 W average package power and an 81 °C reading. The frequency was close to the processor's maximum performance-core turbo frequency of 4.5 GHz. A percentage of time awake is not a fraction of a temperature limit.

The power service reads the temperature target from bits 23 through 16 of register 0x1a2. It subtracts the distance reported in bits 22 through 16 of register 0x1b1. This machine returned a 100 °C target, consistent with [Intel's specification for the Core i3-1315U](https://www.intel.com/content/www/us/en/products/sku/232136/intel-core-i31315u-processor-10m-cache-up-to-4-50-ghz/specifications.html). The firmware settings read by the service were 15 W over a longer window and 40 W over a short window. Those limits apply to the package.

The observation that the processor slowed itself came from a separate status check. Bit zero records an active thermal condition. Bit one remembers a condition since the record was cleared. The hottest of 150 periodic samples was 89 °C. A brief event between samples is consistent with both observations. The record contains no event duration. Glimmung's optional power-reduction steps were disabled. Changing their threshold could not explain the observed event.

A scheduler review should begin with a distinction between runnable work and work waiting on a dependency. One retained record showed that the browser main thread waited 13.52 ms after its last turn. About 7.24 ms were attributed to kernel work associated with an embedded controller command and 4.83 ms to the tasks program. One other processor was free. The placement rule prohibited that browser thread from leaving. This is direct evidence of a scheduling constraint. There is no aligned trace proving that this particular wait caused an audible gap.

By contrast, when a ready browser thread paints another picture while a reply remains unread, giving it more processor time can permit it to paint more pictures without improving delivery. Both conditions are worth investigating. They demand different evidence and different corrections. The background on runnable threads, wakeups and the current dispatch policy is in [[PROJECT REPORT - F12-OS - Who gets the processor next, and how threads wait for each other]].

## 9. Reproducing the evidence

The F12-OS repository keeps the design, diary, scripts and screenshots under ticket F12-NOISE2. The two hardware records are notes/hw-runs/2026-12-27-cycle53-gen8-noise2.txt and notes/hw-runs/2026-12-27-cycle53-gen9-noise-workers.txt. In the source tree, begin at book/kern/devloop.

| Question | Implementation or experiment |
|---|---|
| What is assigned to Paper? | js/services/desk/ui/noise.js, bounce and run, then paper-sound.js |
| What ran in a worker? | player.js Cook, the worker handler in engine.js and user/browser/blink/workers.cc |
| How were the filters generated? | host/noise-dsp.mjs with compiler-toolkit at 658cdd1, ticket scripts 03 and 04 |
| How is the worklet checked? | peak.js, paper-sound.js meter and ticket script 07 |
| What is timed? | user/browser/main.cc Report, blink/document.cc PaintFrame and ticket script 05 |
| Which work moved? | kernel/spread.c, js/bench.js, ticket script 06 and the two counter snapshots |
| Where does silence enter? | blink/media.cc Speaker, user/browser/glimmung.cc win_next, js/services/sound/service.js and js/drivers/mixer.js |

The scene integration is in aabc665. Commit ca1bd37 records the initial hardware verification. The compiled filters, assignment controls and meter are in a5f6a4e. The shared worker machinery, scheduling fallback, inbox change and placement measurements are in f3a412c. The final browser and development kernel were running from memory. The trial did not install a persistent boot image.

The next useful result would be a common timeline for one input event, a runnable thread, a completed picture, a submitted audio block and its consumption at the device. That would let a developer identify the dependency that used the last available milliseconds. The present measurements already explain why compiling the filters, enabling another core and reducing time spent drawing answer three distinct questions.
