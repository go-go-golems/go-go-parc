---
title: "F12-OS - Hearing the attack before the score is ready"
tags: [project, glimmung, audio, performance, wasm]
type: project
status: measured
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Hearing the attack before the score is ready

On one press of Play, the synthesizer took 229 milliseconds to return
a complete sound. A tap on its stereo output detected a signal after
64.7 milliseconds. Both measurements came from the same press on the
Framework Laptop 12. To understand the difference, we need to examine
which samples the player received first and which clock it used to
start the next sound.

> [!summary]
> Early attack lets one live instrument play its initial sound while
> the worker calculates the rest. In four trials with the instrument
> open, the mean time to the first active output callback fell from
> 226.0 to 72.2 ms. The opening timbre changes. The option starts off.

## Which part of a note can stand alone?

Noise is a synthesizer in Paper, the desktop on Glimmung. A player
chooses components for an instrument and a movement that specifies
how it plays. In this experiment Spark supplies a brief sound at the
beginning of the note, Glass supplies the ringing body, and Sleep
specifies the sequence of notes. The initial rise of a sound is called
its attack. Noise calls the component that contributes to this part
of the sound the head.

The implementation in `book/kern/devloop/host/noise/room.c` already
calculates the head separately. It has a left channel, a right channel
and a frame count. One stereo frame holds the two samples for one
instant. At the point where the program calls `sendHead`, the head has
already received its level adjustment. The worker can hand it to the
player without waiting for the oscillators in Glass.

This choice changes what reaches the listener. The body can contribute
to the very first frame of a finished score. Final level adjustments
and effects can change that frame again. A sequence of exact blocks
would require the renderer to know those contributions before releasing
each block. The simpler option here sends one isolated component, then
the entire completed result. It gives the player a response to a press
while preserving the existing export calculation. It cannot promise
the same opening as the export.

## Two messages from one job

The browser runs synthesis in a worker, a separate JavaScript execution
context. A job identifier associates each reply with the request that
produced it. Previously a successful reply meant the worker was free.
That rule would allow another job to take its place while Glass was
still running.

```text
Player                         Worker
  |---- id, hit, stream --------->|
  |                               | calculate Spark
  |<--- id, head -----------------| copy both channels
  | start head at T0              | calculate Glass and the mix
  |                               |
  |<--- id, result, statistics ---|
  | cache result, release worker  |
  | join the mix at elapsed time  |
```

Read `host/noise/runtime.js` under the same source root. The worker
exposes a function to WebAssembly through the import table. Its inputs
are two addresses and a length. Views into linear memory let JavaScript
read the samples, but the remaining calculation still uses that memory.
The worker copies the two ranges with `slice` and transfers ownership
of those copies with `postMessage`. On the first early trial the head
held 172,800 frames. Two arrays of four-byte samples therefore cost
1,382,400 bytes of copying even though the player soon replaces them.

In `js/services/desk/ui/player.js`, follow the handling of a matching
reply. An intermediate message leaves the timeout running and the job
assigned. The cache and callers waiting for a completed score see only
the final message. The first measurement to check after changing this
code is whether an ordinary export ever receives the temporary sound.

## Where to begin the completed sound

The clock used to schedule audio counts seconds in the audio context.
It has a different origin from the clock used to measure elapsed time
after a press. Subtracting readings from different clocks gives a
meaningless offset. The player records the scheduled start on the
audio clock and keeps that value with the pending performance.

```text
when the head matches the pending performance
    T0 = audio.currentTime + schedulingLead
    play the head at T0

when the full mix arrives for that performance
    now = max(T0, audio.currentTime)
    elapsed = now - T0
    fade the head down over schedulingLead
    if elapsed < duration of the mix
        start the mix at elapsed seconds and fade it up
```

The first early trial scheduled the head at 2.532 seconds. At the
second start the audio clock read 2.69867 seconds. The difference
amounts to about 8,000 frames at 48 kHz. Starting at frame zero would
repeat the attack. The existing late-start calculation in `voice`
selects the offset. The two linear gain changes reuse the player's
12 ms scheduling lead, or 576 frames here. This is a practical choice.
The trial did not establish an optimal overlap or constant perceived
loudness.

The cue in `js/services/desk/ui/noise.js` identifies the instrument
and requested sound. A replacement press, Hush or disabling Early
attack can end the preview. A failed worker must also release the
preview so an ordinary retry can complete. A short head can fall
quiet before the mix arrives. Fading cannot supply missing sound
during that interval.

## Measuring the output

The test in F12-NOISE-STREAM, `scripts/03-onset.py`, opens Paper and
warms the graph with Tap. It forces a fresh variation for each Sleep
request and holds the random choice fixed. Otherwise the second press
could return a cached score. One instrument stays open throughout.

A ScriptProcessor observes Paper's output in blocks of 256 frames,
about 5.33 ms at this sample rate. The first block containing a frame
where the sum of absolute channel values reaches 0.0004 counts as
active. This is Paper's existing silence criterion. The timestamp
records delivery of the callback to JavaScript. Scheduling jitter,
device buffering and the listener's hearing limit what we can infer.

| Press | Early attack | Head reply (ms) | Complete reply (ms) | Active callback (ms) |
|---|---|---:|---:|---:|
| 1 | Off | — | 231.6 | 233.2 |
| 2 | On | 49.5 | 229.0 | 64.7 |
| 3 | On | 48.9 | 225.9 | 79.7 |
| 4 | Off | — | 216.0 | 218.8 |

The average callback arrived 153.8 ms earlier. Completion times still
overlap. Each early trial and the last control had one quiet block
after the first active block. These observations cannot establish a
seamless transition or the time at which a speaker produced sound.

The original test reloaded the instrument repeatedly. Twice the browser
restarted. The recorded address falls in Chromium's fatal logging code.
The log omits the check that failed. Keeping the page open separates
the playback measurement from the reload failure. The cause of the
restarts remains open.

## Reproducing the result

Use generation 11 and commit `91e3111`. Choose one Snaps instrument,
zero delay, zero rise and a natural end. Enable **Early attack** and
request a fresh sound. Groups, loops, cached sounds and jobs already
running without the option keep their existing behavior.

- Inspect `scripts/01-worker.cjs` for the ownership test across six
  heads and `scripts/02-browser.js` for cancellation and worker loss.
- Check `sources/host-checks.txt` for 65 release comparisons with zero
  differences. These compare completed samples.
- Compare `notes/hw-runs/2026-12-28-gen11-steady.txt` with the two
  reload logs in the same directory. The starts use audio seconds.
  The reply and callback fields use milliseconds since the press.

A useful next experiment would record the speaker and a synchronized
press marker together. That measurement would include the output
device and let us check how much of the observed gain reaches a listener.
