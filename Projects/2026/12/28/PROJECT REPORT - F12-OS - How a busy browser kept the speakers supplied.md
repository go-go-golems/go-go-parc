---
title: "F12-OS - How a busy browser kept the speakers supplied"
aliases: ["Noise audio delivery under Room load"]
tags: [project, glimmung, audio, performance]
type: project
status: experimental
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a busy browser kept the speakers supplied

At 48,000 stereo frames per second, a sound device consumes 2,400 frames in the time it takes a browser to draw one picture at 20 pictures per second. A stereo frame contains two sample values, one per channel. Our browser could supply 1,920 frames in a single late write. What would happen if it got just one chance to write during those 50 milliseconds?

The browser need not write exactly once per picture. A turn here means one opportunity for the browser thread to prepare and send sound. The relevant quantity is the measured time between sends.

We could have moved sound to a different thread. Before changing which thread owned playback, we measured a write that began at source frame 142,080. Its timing explained why increasing the amount of work the browser could finish in one turn was worth trying.

> [!summary]
> On the Framework Laptop 12, the original writer missed 1,089 frames in a six-second test. A change to its refill calculation brought that number to zero in two subsequent playback windows. The target remained 100 ms of queued audio.
>
> Combining that change with the new drawing schedule exposed another gap. The final browser schedules its own refills. Generation 24 recorded zero misses through rest, but one instrument was scheduled 388 ms late.

## What the laptop is doing

Glimmung is an experimental operating system. Its local browser runs Paper, a desktop that includes the Noise synthesizer. Each instrument in Noise has a figure in a view called Room. Select **Sleep** and the instruments play a score while their figures move. Sleep is the name of the score. The laptop stays awake.

The [[PROJECT REPORT - F12-OS - How a binary request brought Noise to 20 FPS|earlier graphics experiment]] made it possible to draw this scene at about twenty pictures per second with the experimental GPU renderer. A stream of sound has a different timing requirement. If the next picture takes longer, the previous picture remains visible. If a sound sample reaches the device after its scheduled position has passed, the device has already produced the output for that instant.

Follow one instrument through the system.

```text
Noise synthesizes samples in workers
        ↓
Player.voice schedules a buffer on the shared Web Audio clock
        ↓
Blink, the browser engine, mixes all active sources
        ↓
Speaker::Write sends whole blocks on the first browser thread
        ↓
sound service assigns samples to positions in the device buffer
        ↓
the audio controller reads the repeating buffer and drives the speakers
```

A worker can finish a note late. In that case the page starts partway into the note. A different delay can occur after every note is ready. The first browser thread, which also serves page work, must still ask the engine for mixed samples and deliver them. Measuring one delay tells us little about the other.

## Two sequences of frame numbers

Suppose the browser has already delivered 142,080 stereo frames. The next frame in its stream has number 142,080, counting from zero. The physical output can be much further along. It may have played other streams or spent time sounding silence. The sound service therefore keeps pairs of numbers recording where each section of a stream begins in the output.

The device repeatedly reads a fixed region of memory. Software reuses the memory after the device passes each position. To distinguish successive passages through the same address, the mixer uses increasing frame counts. Its driver reports a position called `over` that is known to have passed and a position called `may` that the device may already have reached. The mixer reserves a further 480 frames for making a change safely. This existing margin lasts 10 ms.

For a stream expected to continue, consider its previous end, the first position still free after the last section. The mixer computes the following quantities in output frames.

```text
safe   = ceil(may + 480)
slack  = previous_end - safe
start  = max(previous_end, safe)
gap    = start - previous_end
```

If slack is zero, playback can continue exactly on time. If slack is negative, the device must advance through a gap before the next section can start. The stream's cumulative `missed` counter increases by the gap. Another stream could still play during that time. The number describes this stream's missing contribution.

A pause changes the calculation. When a paused stream resumes, buffered sound may be assigned a fresh output position. Counting the entire pause as a delivery failure would produce an incorrect result. We exercised exact placement, one frame late and 240 frames late with controlled device positions, then checked pause, flush and restart separately.

## Read the last gap from the trace

The diagnostic browser recorded when a write was due, when the first thread ran, how many samples it rendered, when it sent the request and when the reply arrived. The sound service recorded its own placement decision. We paired the records by stream identifier, first source frame and frame count. Intervals crossing a fresh placement were excluded. Otherwise one intentional pause would have appeared to be a delay exceeding 800 ms.

The following row comes from the generation 21 baseline on the built-in speakers.

| Quantity | Frames |
|---|---:|
| First source frame | 142,080 |
| Frames sent | 1,920 |
| End of previous output | 312,236 |
| Device position called `may` | 312,353 |
| Earliest safe continuation | 312,833 |
| Gap | 597 |

Adding the 480-frame margin to 312,353 gives 312,833. Subtract the previous end to get 597 frames. Dividing 597 by 48 frames per millisecond gives 12.4375 ms. The preceding three gaps were 92, 221 and 179 frames. Together the four account for all 1,089 additional misses measured between the first and last polls.

A complete buffer arrived too late. The browser reported 1,920 frames filled out of 1,920 requested. The preceding interval shows where the time went.

| Event | Elapsed since preceding event |
|---|---:|
| Browser sends previous write | 0 ms |
| Browser handles its reply | 6.199 ms |
| Browser begins the next write | 39.576 ms |
| Browser finishes preparing samples and sends | 6.700 ms |
| Mixer records the new placement | 0.976 ms |

The time between sends was 52.475 ms. Most of it elapsed after the browser had handled the reply. In all four failing cases, this part of the interval occupied between 36.9 and 39.6 ms. Moving only reply handling to another thread would leave that time unexplained. We measured when the thread ran. The trace cannot assign those milliseconds to individual drawing functions.

## How the refill calculation constrained recovery

The browser renders 960 frames per block. The target for Web Audio is 4,800 frames. To build a reserve, the writer permits one additional block per 10 ms when it falls behind. The upper bound on each turn is five blocks. A further rule limited the writer to half the estimated free space, rounded down to whole blocks, with a minimum of one block when due.

Consider the most favorable case for catching up under that rule. Even if all 4,800 frames are available, half gives 2,400 frames. Only two whole blocks fit. Repeated intervals above 40 ms therefore consume the existing reserve faster than this writer can restore it. Once the reserve is exhausted, writing more on the next turn cannot repair a gap already played.

Commit `c7af7dc` changed the free space used by the calculation. This is the resulting policy in pseudocode.

```text
room = target_frames - estimated_frames_still_queued
budget = room / 2 for film, room for Web Audio
due = 1 + floor(time_past_due / 10 ms)
blocks = clamp(min(due, floor(budget / 960)), 1, 5)
```

The first write still sends one block. When an established stream needs to catch up, it can now use all the estimated space. In the new trio trace we saw writes as large as three blocks, enough for 60 ms. Films keep their previous policy and their 900 ms target.

Why reserve half in the first place? The service assigns the incoming samples to the output, then waits until sufficient room is available before answering. For this 48 kHz stream the service waits until the remaining lead, adjusted for device delay, falls to the larger of half the target and the target less the new write. A 2,880-frame write therefore sets the threshold at 2,400 frames. Both quantities refer to the existing 4,800-frame target. The browser permits one outstanding write. A large request can therefore postpone the next turn. In this experiment the median delay between send and reply grew from 8.255 to 27.434 ms. The samples in the larger request were already scheduled during that wait.

The new policy raised the smallest observed slack from −12.438 to +14.333 ms. Median slack actually decreased from 50.979 to 47.688 ms. A continuous stream fails at an individual deadline. A comfortable median cannot compensate for one late arrival.

## Generation 21 with and without browser instrumentation

We ran the same three-instrument fixture on the same laptop, using the experimental GPU surface at 875 × 983 pixels, the built-in speakers and the same temporary processor placement. Each window contains four polls, periodic requests for stream positions, picture counts and processor measurements. Baseline and release started in fresh browser processes. The instrumented refill ran after reloading the saved trio in the baseline process. To hold the room still we temporarily withheld the page's next draw callback and checked that its picture counter stopped advancing. The release browser omitted the timing recorder. The generation 21 service retained a disabled diagnostic hook.

| Configuration | Seconds | Pictures seen | Frames heard | Added misses |
|---|---:|---:|---:|---:|
| Original refill, trio | 6.155 | 127 | 274,553 | 1,089 |
| New refill, trio | 6.224 | 131 | 277,478 | 0 |
| New refill, Room drawing held still | 6.241 | 0 | 281,946 | 0 |
| New refill, solo | 6.206 | 193 | 282,925 | 0 |
| Release browser, trio | 6.145 | 127 | 274,806 | 0 |

The first poll precedes the first scheduled Sleep voice and catches a suspended context. A paused stream does not advance at 48,000 frames per second of wall time. That is why multiplying the duration by the sample rate gives a larger number than the observed progress. The missed counter and the placement records provide independent checks on continuity.

During the release window, browser threads present at both endpoints consumed 4.80 seconds of processor time and the drawing service consumed 0.49 seconds. Baseline values were 5.03 and 0.50 seconds. We have one window per condition and different amounts of cached work. These measurements do not establish a processor or energy saving.

The first attempt to switch from the still test to the solo fixture ended in a fatal browser log handler. The address identifies the handler only. Reopening Paper and running the solo fixture succeeded. The cause of that restart is unresolved.

## What the listener still has to wait for

The release stream already had 139 missed frames before the script enabled GPU drawing. By the first poll it had 515. The change of 376 occurred across setup and startup on a context shared with desktop sounds. We cannot assign those frames specifically to the score. All four playback polls then read 515. After **Hush**, the context suspended and the sound service reported zero active engines at the seven-second check. The processor reading at that point was 10.24 W with Room drawing again.

The first call to schedule a voice came 923.3 ms after the release test clicked Sleep. It requested a start 12 ms ahead on the audio clock. A later instrument was already 228 ms behind its intended start. The original trace had one late instrument too, at 246.7 ms, and the refill trace had one at 326.7 ms. We cannot infer an improvement in source timing from these samples.

There is a further delay between scheduling and output. In the original trace, the requested first start at 0.692 seconds corresponds to frame 33,216 if the context and native stream share their origin. Its block began at frame 32,640. Add the offset of 576 to the assigned output position of 202,304 and subtract the observed device count of 198,911. The result is 3,969 frames, or 82.69 ms ahead of that device count at placement. The same projection for the refill trace gives 94.5 ms. Neither is a recording of acoustic onset. Measuring that requires an independent recording synchronized with the input.

A separate startup experiment should start with the instrument buffers already available and compare their requested and actual start times. If lateness disappears, investigate preparation and worker scheduling. If it persists, inspect when the page can schedule each source. An independent audio writer would introduce further obligations for pause, cancellation, replay and replies arriving after a flush. We can reconsider it if longer or different workloads show recurring delivery failures within the existing 100 ms target.

## Reproduce the calculation

In the F12-OS repository, ticket `F12-AUDIO-RT` contains the run harness and reducer. The temporary diagnostic code is preserved at `a6acfe1`. The final policy lives in `book/kern/devloop/user/browser/blink/media.cc`, in `Speaker::Write`. Follow the request to `place` and the wait after placement in `book/kern/devloop/js/drivers/mixer.js`. The deterministic test is `sound.placement` in `book/kern/devloop/js/tests/sound.js`.

From the repository root, this command recalculates the timing and placement statistics from the saved laptop runs.

```bash
python3 ttmp/2026/12/28/F12-AUDIO-RT--*/scripts/04-summary.py \
  notes/hw-runs/2026-12-28-audio-rt-{baseline,refill,still,solo,release}.txt
```

To check the boundary by hand, move the earliest safe continuation of the worked example back to 312,236. The previous output ends at exactly that position. No gap is necessary. Move the safe continuation forward by one frame and the mixer must count one missed frame, even if all 1,920 samples in the new block are ready.

## What changed when we combined graphics and audio?

The previous sections describe generation 21. The drawing schedule then
changed. In [[PROJECT REPORT - F12-OS - How early should Noise prepare the next picture|the Room experiment]]
the browser prepared another picture during the previous submission.
That work shares the thread that renders Web Audio. On generation 23
the isolated success no longer held.

| Generation 23, three instruments | Seconds | Visible pictures | Additional missed stereo frames |
| --- | ---: | ---: | ---: |
| Refill up to 100 ms, original pacing | 6.166 | 147 | 367 |
| Raise the target to 120 ms | 6.170 | 155 | 680 |
| Browser schedules the refill at 100 ms | 6.173 | 155 | 0 |

The first run used the graphics harness with a period of motion before
Sleep. The last two used the audio harness on fresh browser starts.
Each row is a single observation. The 367 missing frames represent
7.65 ms. The smallest extra block lasts 20 ms. Adding it did not
solve the problem, and would also have changed the assumption behind
the 100 ms suspension timer in `paper-sound.js`.

### When can the mixer answer?

Suppose a writer has just filled its queue to 4,800 frames by sending
a packet of 1,920. The mixer knows how much space the previous packet
needed. It waits until a similar packet can fit, subject to a lower
limit of half the queue. With native-rate audio, ignoring the physical
output delay, the condition is

```text
remaining <= max(limit - packet, limit / 2)
          =  max(4800 - 1920, 2400) = 2880
```

It can take 40 ms to consume the difference. If the browser is then
busy drawing, it may handle the reply even later. A single outstanding
write prevents the producer from sending the next packet in the meantime.

The final implementation separates two quantities that previously
shared the same value.

- The browser aims for 4,800 frames of audio. It schedules work when
  the estimated remainder falls to 3,840, leaving room for one block.
- The service gets a limit of 9,600. Half of that is already 4,800.
  Even the largest ordinary refill can receive an immediate reply
  at the target. This does not ask the browser to render 200 ms.

```text
if a write is pending or playback has stopped
    return
if the Web Audio clock is running
    estimate the remaining time from the last device position
    if more than 80 ms remain
        schedule the next attempt when 80 ms remain
        return
    render the whole blocks that fit up to 100 ms
submit one packet
```

In `Speaker::Ask`, only Web Audio opens with the doubled limit.
`Speaker::Write` retains the existing film policy. The service and
its wire protocol did not change. Run `node` on the ticket's
`scripts/07-watermark.mjs` to see all five packet sizes. The simulated
first fill includes a 480-frame start margin. With the old limit the
wait was 30 to 60 ms. With the new one none of the five writes waited.
This is a result for a controlled clock. It cannot bound time spent
in the browser or in message delivery.

Generation 23's last run still recorded 1,321 misses between opening
the fixture and the first poll on a shared stream. It recorded no
additional misses while the heard count advanced by 274,304. The first
voice was scheduled at 969.3 ms and one voice was 209.3 ms late.
These are separate limitations. See `253ccf9`, the gen23 flow, lead
and pace logs under `notes/hw-runs`, and the ticket's
`sources/combined.txt`.

## Why could sound restart after Hush?

In the generation 23 browser-paced run, the context was suspended
one second after Hush. Six seconds later its clock was advancing again.
A suspended context can resume when another source arrives. The
`paperSound.track` method in `desk/ui/paper-sound.js` explicitly does
this when a sound begins.

Follow the path in `desk/ui/noise.js`. A moving pair can trigger
two taps for 45 seconds after interaction. If a sample needs synthesis,
`hit` saves a callback in the `later` map. When `P.ready` runs, the
callback can start a voice. Stopping the current voices covered neither
that pending work nor a future collision. We did not trace which source
resumed the context in this particular run.

Hush now clears those callbacks and expires the collision interval.
The next normal interaction sets `lastTouch` again. Synthesis already
in progress can still finish and populate the sample cache.

On generation 24 with the revised Hush handler, the monitor observed
146 visible pictures in 6.165294 seconds, or 23.68 FPS. Stream 1
advanced by 274,442 frames with zero misses. It also had zero misses
at setup. The first poll still showed a suspended context. The first
voice was scheduled after 954.8 ms. One source was 388 ms late. This
was a busier score, with seven voice calls including four short-lead
calls. The original architecture control produced 21.90 FPS. The
difference is about 8%, with variation in the workload and no basis
for claiming a power reduction.

Seven seconds after Hush, the sound service reported zero running
engines and 144 interrupts. At 45 seconds both counters were unchanged
and the audio context still read 8.28 seconds, suspended. Graphics
continued in Fluid mode. This test concerns the audio device only.
For the sequence, read `notes/hw-runs/2026-12-28-gen24-hush.txt`
beside `scripts/08-hush.py` in F12-AUDIO-RT.
