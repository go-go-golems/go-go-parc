---
title: "F12-OS: Exquisite Noise and the Glimmung browser"
aliases: [F12-NOISE report, Exquisite Noise]
tags: [project, operating-systems, browser, audio, graphics]
status: active
type: project
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Exquisite Noise and the Glimmung browser

The first sound we tested on the Framework Laptop 12 advanced through hundreds of thousands of stereo frames in the mixer. The person at the laptop heard nothing. Later, when playback was clear, a second problem became apparent. The curved outline of the animated figure looked pixelated. Exporting the sounds then terminated the desktop browser.

Each observation involved a different part of Glimmung. To understand the results, we will follow one selection from the editor to the loudspeaker, to the display and finally to a file. Along the way we will examine how a browser embedded in an operating system gets permission to generate machine code, how it finishes a drawing task, and what the scheduler can do with a long JavaScript calculation.

![The complete studio in a headless browser, showing Drip, Glass and Void with Tap selected](../../../../Attachments/f12-noise-studio.png)

*Figure 1. The left side chooses the sound sources and space. The right side determines when they play and how they change. The strip at the bottom belongs to Paper.*

## A sound as an editable selection

Exquisite Noise arrived as an HTML document and two scripts. The original document defined the interface and scheduling. The scripts implemented synthesis and drawing. The most useful property of this division is that the generator takes an ordinary data object. It does not require an audio device to compute samples.

The new version lives in Paper, the full-screen desktop described in [[F12-PAPER report]]. Select Noise in the application strip or open it from Blocks. Swipe any of the three horizontal regions. The head controls the attack, which determines the beginning of the sound. The body produces the sustained component. The legs select the space, which processes the signal and can extend its duration after the sources stop. A tap on a region auditions its contribution in isolation.

The first automated check expected eighteen selectable parts. It failed. Counting the exported functions gave six heads, **seven** bodies and six spaces. Radio was the overlooked body. Since each choice is independent, the editor has 6 × 7 × 6 = 252 combinations before any of the six controls move. The number eighteen belongs to the archive of rendered files.

![Paper blocks with a separate orange Noise tile and the 252 possible combinations](../../../../Attachments/f12-noise-blocks.png)

*Figure 2. Tasks and Noise each occupy one column of the former two-column Tasks area. The other blocks retain their positions.*

Every job receives the part names, movement, optional solo index, random seed, pitch and five normalized controls. Pitch is in semitones. The remaining controls are stored in the interface as percentages. A Space value of 50 enters the synthesis engine as 0.5. This distinction matters when reproducing a job outside the interface.

The movement specifies an event schedule. Consider On. The first event begins at zero. The second is scheduled 84 milliseconds later and seven semitones higher. At 48,000 frames per second the nominal interval is 4,032 frames. Chaos can vary the timing. A seed supplies the variation for one job. Two consecutive versions of the same selection can therefore have different sample counts.

## From a movement to stereo samples

The implementation in `engine.js` allocates pairs of floating-point arrays for the attack and body. A stereo frame at index *i* consists of the values at that index in both arrays. For the default selection, Drip produces a short rising bubble sound. Glass uses four pairs of slightly detuned frequency modulation operators. In each pair one oscillator changes the instantaneous frequency of another. The FM bite control adjusts the resulting spectral content.

The renderer applies frequency weighting before comparing the levels of the attack and the body. A peak alone cannot distinguish a single large sample from sustained energy. The supplied generator estimates attack loudness over 30 ms and body loudness over 60 ms. It scales the two components separately and then combines them. Solo changes which components reach the result.

A grain is a short portion of a signal that can be played at a different time, speed or direction. The Grains control mixes many of these portions with the original. The space processor then receives the combined signal. Void uses convolution with a long response and adds higher-pitched grains. To hear the space alone, the engine still needs the original sources as input. It removes their direct contribution from the output after generating the effect.

The engine limits a render to 6.5 seconds. Two channels of four-byte floats at 48 kHz for that duration occupy 2,496,000 bytes. That number describes only the final channels. An export also uses temporary processing buffers, level histories, encoded files and the browser's own storage.

## Drawing the sound

The figure uses **Canvas 2D**. Its geometry is expressed as paths in `figures.js`. A pen function maps local coordinates to the output canvas. The drawing code places each part at the same connection points so that the outlines meet when any one selection changes.

The most important timing data returned with the audio are three arrays of levels. For each group of 480 frames, `envOf` sums the squares of both channels, divides by 480 and takes the square root. It normalizes each history by its own largest value and raises each result to the power 0.7. This makes smaller movements more visible. The histories represent relative motion within each part. They cannot be used to compare absolute loudness between parts.

At 48 kHz a group spans 10 ms. At 125 ms after playback begins, the drawing samples position 12.5. It interpolates halfway between entries 12 and 13. A late animation frame can obtain the current position directly. Counting one history entry for every screen update would make animation speed depend on the display refresh rate.

![The middle band auditioned alone with a different head, body and granular space](../../../../Attachments/f12-noise-solo.png)

*Figure 3. The Solo indication identifies the selected layer. The other two parts remain visible while their sound-driven movement is suppressed.*

### Why a curve became pixelated

A canvas has a displayed area and a backing array of pixels. On the panel the displayed area inside the frame measured 560 by 720 CSS units. The browser was at 75 percent zoom and reported a device pixel ratio of 0.75. Multiplication gave a backing size of 420 by 540.

The editor could see its own dimensions. Outside the frame, Paper transformed a 1,440-unit layout to fill a 2,560-unit viewport. That final enlargement applied to the previously rasterized pixels. The effective scale was 0.75 × 2560 / 1440, or four thirds.

| Dimension | First allocation | Corrected allocation |
| --- | ---: | ---: |
| Width | 420 | 747 |
| Height | 540 | 960 |
| Pixel count | 226,800 | 717,120 |

The correction in `noise.js` measures the outer frame with `getBoundingClientRect()` and divides its width by `offsetWidth`. The first measurement includes the transform. The second measures the layout before the transform. The editor multiplies their ratio by the device pixel ratio. It changes the backing array only if the rounded size has changed, since setting a canvas dimension clears its drawing state.

![Screenshot taken from the F12 after correcting the backing size and saving the sound pack](../../../../Attachments/f12-noise-sharp.png)

*Figure 4. The F12 after export. This screen capture is reduced to 960 × 600. The backing dimensions in the table came from the running page.*

## Two browser programs on one laptop

Glimmung builds two programs using Blink and V8. Blink handles layout and rendering. V8 executes JavaScript and WebAssembly. The program named `browser` hosts local system pages, including the desktop. Its requests go to the Glimmung web service. The program named `page` loads Internet documents and has a separate network implementation and restricted service access.

Before this work the local program always answered false in `MayRunItsOwnCode()`. V8 consequently started with `--jitless`. A probe in the local desktop returned undefined for WebAssembly, Worker and AudioContext. A page running in Chromium on a development machine had all three. Testing only that page would have missed the platform work.

The operating system already knew how to grant executable memory to an uploaded program. The first line of the active browser declaration is now

```text
#!browsercanvas 1500 code
```

The first word identifies the executable image. The number limits the process's memory in MiB. The last word grants permission to execute generated code. The browser tests an anonymous 4,096-byte mapping with read, write and execute permissions and immediately releases it. A successful probe allows V8 to generate machine code. A failed probe retains the interpreter option. The permission is significant because this process has access to desktop services. The external browser remains separate, and desktop documents remain local.

In the running program, the startup log reported `V8 makes machine code`. A small WebAssembly module returned the integer 42. This checks the complete path from the service declaration to the execution of a function. It does not establish that any specific JavaScript function has reached V8's optimizing compiler.

## From an AudioBuffer to the speakers

The initial design considered encoding samples for delivery through a JavaScript service call. Source inspection found an existing Web Audio device in Blink. The local program removed its constructors while initializing each document. Restoring the constructors and connecting local playback to the existing mixer let the original playback code work in both environments.

```text
Engine.render
  ├─ floating-point channels → AudioBuffer
  │    → source → gain → compressor → destination
  │    → Blink Sound → Speaker → win_sound → Glimmung mixer
  └─ three level histories → animation time → Canvas 2D
```

A buffer can be reused. Its source node can be started only once. Each audition creates a new source, connects it through gain and compression, and records the estimated start time for animation. The same context plays short grains while the user scrolls a band.

The first live stream was named film because it reused the media output implementation. Its frame count advanced. The sample buffer for one On audition contained 171,351 frames and had a left-channel peak of approximately 0.388. The service selected the internal speakers at −30 dB and reported mute enabled. Removing speaker mute at the same level produced clear sound, confirmed by the person at the laptop. The headphones retained their own setting.

**Use in Paper** assigns the current rendered mix to interface actions. The app takes the first 50 ms for a tool and 100 ms for navigation, attenuates it and tapers the end to zero. The short and long durations are one and two blocks of the existing tone generator. The player uses damped clicks before assignment. UI sounds can be disabled independently from studio auditions. Reset returns to the built-in clicks. The assignment lasts for the desk session.

A context left running also produces buffers during silence. The shared player counts active sources, including short scrub grains, and waits for the 100 ms already queued by Blink after the last source ends. The F12 subsequently reported a paused stream. The run also recorded an audio FIFO underflow at startup and another on resume. The mixer's missed-frame counter stayed at 17,283 across two later readings. Clear playback on this run leaves the cause of those initial gaps unresolved.

## Why export terminated the browser

The first failed run contained two independent observations. Chromium printed a canvas monitor diagnostic 3,040 times. The browser also approached its memory ceiling and exited. Combining the observations into a single explanation would have concealed the second failure.

Chromium's CanvasPerformanceMonitor registers an observer when drawing starts inside a task. It expects the completion of that task to be observed. In the Glimmung host loop, the program pumped Chromium tasks and then called the animation and painting code directly. The next task began with an observer still registered. In Chromium 122.0.6261.171, `CanvasPerformanceMonitor::WillProcessTask` identifies this situation at line 174 of `canvas_performance_monitor.cc`.

The correction in `blink/document.cc` posts the frame to the current thread's task runner. The caller owns a pixel buffer and an array of changed rectangles. Both must remain valid until painting finishes. The pump can yield when its time slice ends, so the caller checks for completion and pumps again if necessary. This is still one thread. The change supplies the task boundary required by Chromium.

The next run had zero instances of that canvas diagnostic. Export alone still failed while allocating 13,754,368 bytes. The browser reverted to the preceding version automatically. We then reused the 1,500 MiB process ceiling already used by the Internet browser. This time the archive reached the files service and passed independent verification. The memory reading after export was 253,076 KiB. A reading after completion cannot tell us the peak or the minimum sufficient ceiling.

### Verifying the result

The packer takes three seeded variations of Tap, On, Off, Yes and No, then one each of Ping, Scan and Wake. It snapshots the jobs before processing them so an edit to the live controls cannot change the remaining specifications halfway through export.

Each file uses two 24-bit samples per frame. The first Tap contained 128,111 frames. Its expected sample data length was 128,111 × 6 = 768,666 bytes. The verification script reads the WAV header, checks the sample width, channel count and rate, and compares the actual payload length with the declared frame count. It also verifies the ZIP checksums, the exact set of filenames and the presence of nonzero samples in every file.

A host browser downloads the archive as a Blob. The F12 posts pieces of the archive to its files service under `home:/`. Each reply confirms the cumulative byte count. The last reply must also indicate completion. We retrieved the archive from the F12 and ran the same verification on the copy. All eighteen entries passed in each environment.

## How much did JIT change?

The Noise export recorded individual render times between 87 and 677 ms. Even the shortest interval exceeds five 60 Hz frame intervals. Rendering a sound on the same thread that dispatches touch events can delay input for the entire calculation. A timer before the calculation permits earlier tasks to run. Once the function starts, the timer provides no further scheduling points.

We also repeated the controlled Ink test described in [[F12-INK report]]. The crowded Echo case produced 157 updates in 2.6101 seconds before these changes and 160 in 2.6048 seconds afterward. The updated browser recorded 47.2 ms in animation and 1,860.45 ms drawing across the corresponding polling interval. These are browser update counts, not physical scanout measurements. The task runner also changed, so the difference cannot be attributed solely to JIT.

The two programs suggest different next experiments. For Ink, measure painting costs with the same curves and fewer overlapping bands. For Noise, move the existing render job to a dedicated worker and transfer the finished arrays to the main thread. In both cases the useful measurement is the delay between input and visible response while the work is underway.

Glimmung already has shared-memory threads, atomic operations and a conditional wait on a word. The Linux layer translates futex waits and wakes to the kernel's park and unpark operations. The kernel can also lend other processors to eligible user threads, which return to the first processor for system calls. During this trial `bench.spread()` reported that sharing was off and no secondary processor had started through that facility.

The desktop's worker host and fetch context still return null. The implementation for Internet pages uses networking that the desktop must avoid. The next browser change would supply a local loader, exercise ordinary worker messages and transfer buffers, then compare one processor with one additional processor allowed for browser helpers. That experiment remains open.

## Source and evidence

The [project repository](https://github.com/wesen/2026-12-24--f12-os) contains the source under `book/kern/devloop`. Start in `js/services/desk/ui/noise.js` with `spec`, `Shop`, `fire`, `draw` and `pack`. Follow `engine.js` for signal processing and `figures.js` for geometry. The shared interface player lives in `paper-sound.js`.

The browser integration spans `user/browser/main.cc`, `blink/frames.cc`, `blink/document.cc`, `blink/media.cc` and `glimmung.cc`. Scheduling and synchronization are in `kernel/spread.c`, `kernel/thread.c` and `user/linux/threads.c`.

Ticket F12-NOISE contains the guide, screenshots, browser declaration and verification scripts. The raw measurements and failed attempts are recorded in `notes/hw-runs/2026-12-27-cycle53-gen7-noise.txt`. Commit `bcdfd48` restores the browser APIs, `dedccac` integrates the studio, and `c2df91c` places painting inside a Chromium task. The tested desktop browser image was saved alongside the original. The kernel containing the new application was running as a development image.
