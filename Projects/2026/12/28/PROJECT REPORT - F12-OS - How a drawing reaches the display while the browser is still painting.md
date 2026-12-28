---
title: "F12-OS - How a drawing reaches the display while the browser is still painting"
aliases: ["F12-ROOM-PIPELINE"]
tags: [project, graphics, glimmung, scheduling]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a drawing reaches the display while the browser is still painting

When the graphics engine finishes a picture, which program has enough information to request its display?

On the Framework Laptop 12, the answer determined how quickly a room of animated musical instruments could move. In the first two playback windows with our original browser, we counted 373 visible updates in 12.032 seconds. After the kernel took over requesting display on successful drawing, we counted 462 in 12.062 seconds. The rate rose from 31.0 to 38.3 visible updates per second. The compiler, mesh format and shader programs stayed the same.

This is a study of the local desktop of Glimmung, our operating system. Its music application, Noise, has a view called Room. We ran the GPU version while playing the piece Sleep. Each instrument has a pose that changes during playback. The processor computes triangles from those poses, and the graphics engine draws them into memory. A third operation makes the resulting picture available to the display.

## When can the next picture start?

The browser owns a surface, an area of the desktop whose pictures can change independently of the surrounding page. Room has two slots in that surface. A slot is enough memory for one complete picture. Suppose the display is reading slot 0 and the drawing service has permission to write slot 1.

1. The browser sends a mesh, the surface number and slot 1 to the drawing service.
2. The service checks the packet, prepares graphics commands and waits for the drawing to finish.
3. Someone must ask the kernel to present slot 1.
4. The kernel returns the number of a writable slot. Only then can the producer reuse that memory.

The browser already knows the surface and slot when it submits the mesh. It can specify the third step in advance. We first tried checking for completion more frequently, then moved a check inside the animation and layout sequence. Both approaches still depend on the browser reaching a check. The final design lets the kernel act as soon as the service answers. Completing the second step establishes that the new picture is ready. It says nothing about whether the display has finished reading the old one. Keeping those facts separate is essential when drawing and presentation overlap.

The kernel also reports whether the surface was visible. A covered surface can return a slot without showing a picture. We count only positive visibility acknowledgements for throughput. This measures progress at the operating system's display interface. Measuring when pixels emit light would require a different experiment.

## The cost of asking the browser twice

In [[PROJECT REPORT - F12-OS - Why a 56-millisecond picture arrives every 34 milliseconds]], we followed a request through the local browser, the drawing service and the kernel. Request 1124 spent 7.414 ms between the drawing handler finishing and the browser handling its answer. The browser's main thread also runs animation callbacks, computes page layout and paints the desktop. It can be occupied with those tasks when the drawing answer becomes available.

Across 171 complete requests, the browser spent an average 10.161 ms inside painting or desktop submission during the two reply intervals combined. This includes time after the kernel released a slot, when the browser had yet to read the final answer. Advancing the first reply cannot directly remove the second wait. Even within the first interval, the instant at which the browser checks for messages matters.

Consider a drawing that finishes during a page animation.

```text
time increases to the right

browser    check    animate page    layout    paint    check    submit desktop
draw         [ render ] done
                        |                               |
                        +----- answer waiting ----------+
```

The first check is too early. At the second, most of the interval has already elapsed. To quantify that distinction we replayed the recorded phase transitions from the earlier study. For each request we found the first check between handler exit and the original browser receive. We counted the time from that check to receipt, assigning zero if there was no check. The previous study's timestamps give an optimistic estimate because a service can exit its handler before its answer is queued.

Of 185 complete requests in the callback trace, 163 first encountered a check at desktop submission, two before paint and twenty at neither point. The mean time remaining across all requests was 1.976 ms. The 10.161 ms overlap and the 1.976 ms estimate describe different runs and different intervals. Neither predicts the change in frame rate.

## Testing two places to check

The kernel can retrieve a specific numbered answer without dispatching other messages. In the first browser build we used that facility before page painting and before desktop submission. A zero deadline prevents a wait. A zero question number would select unrelated traffic, so we skipped the call unless a drawing was pending. The browser continued to process the final release in its ordinary event loop.

This took 32.618 ms per visible update during playback. The original browser took 32.196 ms before the experiment and 32.317 ms when we switched back. The two extra checks gave us no reason to keep the implementation.

The earlier trace also recorded when the Noise animation callback finished. At that point we estimated 3.82 to 3.92 ms remaining, depending on the alignment of the page and native clocks. We added a callback to Blink immediately after it had run the page's animations and before computing layout. It could run later than the end of the individual Noise callback. This version reached 32.88 and 33.19 updates per second.

We could now identify a restriction shared by both implementations. If drawing completes just after a check, presentation must still wait for the browser. Yet the browser chooses both the surface and the slot before it sends the mesh. Neither depends on the returned drawing statistics.

## Encoding the dependency in the kernel

Generation 33 is the kernel boot in which we tested the new protocol. That kernel introduces a send operation, `MSG_DRAW_SHOW`. Its meaning is narrow. Run the existing `draw.room` request and, on success, ask `surface.show` to present the same pair. Return the final answer to the caller. The browser sends the operation once.

Here is the beginning of the host test packet. The mesh in this test is a four-byte placeholder because the test exercises message delivery. The real drawing service validates the full mesh on the laptop.

```text
byte offset     0    1    2    3    4    5    6    7     8 ...
hex            5b   32   35   37   2c   31   5d   00    6d ...
text            [    2    5    7    ,    1    ]   NUL    m ...
```

In `[257,1]`, 257 identifies the surface and 1 selects its second slot. The kernel retains offsets 0 through 6, including both brackets. The zero byte separates this text from the mesh. The drawing service receives the entire packet. The kernel keeps only the seven bytes needed for the next request. Two unsigned 32-bit numbers can each have ten decimal digits. The two brackets and comma bring the maximum length of this compact pair to 23 bytes.

A pending question in `kernel/message.c` records its number, original caller, receiving service, deadline and the program that took it. The new fields hold the destination of the second operation and its arguments. In the following example Q is one question number for the entire operation.

```text
browser                kernel                         drawing service
   |   draw and show Q    |                                  |
   |--------------------->|   draw.room Q with full packet   |
   |                      |--------------------------------->|
   |   free to paint      |                    draw succeeds |
   |                      |<---------------------------------|
   |                      | queue surface.show Q with [257,1]
   |                      | wait for a writable slot
   |   Q, seen, free      |
   |<---------------------|
```

The kernel checks the caller's permissions for both operations in `kernel/ucall.c`. The drawing service still checks the local browser identity, drawing grant and packet. The surface handler still checks ownership. The drawing service gains no ability to present another application's surface.

When a successful answer arrives, `msg_answer` checks who took the question. The function `present` accounts for the completed drawing, clears the saved argument length, changes the destination and starts the presentation deadline. Clearing that length matters. Otherwise the answer to presentation could trigger another presentation. The second request goes through the ordinary message queue, including its capacity limit.

A failed draw produces an error answer. A timed-out question no longer accepts the late drawing reply. If the page cancels after submitting the pair, the already requested picture can still be presented. The browser retires the surface on completion and suppresses delivery to the cancelled request. The host tests exercise these transitions in the kernel queue and browser separately.

## What changed on the laptop?

Each row covers about six seconds of Sleep. The two original runs bracket the first experiment. The post-animation and direct versions each have a second playback window. We kept the GPU rendering mode and music selection fixed. The poses, packet sizes and exact number of audio samples varied. These are short measurements of live playback. FPS and energy per update use visible answers. The gap column uses successive page acknowledgements.

| Build | Visible FPS | ms per update | 95th percentile gap, ms | Package W | mJ per update |
|---|---:|---:|---:|---:|---:|
| Original | 31.06 | 32.196 | 38.3 | 17.63 | 573 |
| Two checks | 30.66 | 32.618 | 39.5 | 17.95 | 589 |
| Original again | 30.94 | 32.317 | 40.5 | 17.90 | 582 |
| After animation | 32.88 | 30.415 | 37.9 | 17.00 | 521 |
| After animation again | 33.19 | 30.126 | 37.1 | 17.14 | 519 |
| Direct | 37.33 | 26.789 | 34.5 | 18.80 | 507 |
| Direct again | 39.27 | 25.462 | 33.7 | 17.77 | 459 |

For example, the first direct run counted 225 visible answers in 6027.6 ms. Dividing elapsed time by count gives 26.789 ms per update. For the gap column we sorted the intervals between successive page acknowledgements for complete requests within the window and selected the first value at or above the 95th percentile. These are different populations. That first direct run contained 224 complete measured requests and 227 kernel presentation answers across slightly wider sampling boundaries.

The slowest gap in the first direct run was 58.4 ms, longer than either original maximum of 51.0 and 54.4 ms. The repeat peaked at 44.6 ms. The lower 95th percentile therefore does not guarantee uniformly smooth motion. All seven playback windows recorded audio progress and zero additional missed frames.

Power and energy answer different questions. The first direct run used 18.80 watts of package power, higher than either original measurement. It completed enough additional updates that each cost less energy. We divide the package energy counter change by visible count. The counter readings surround the page samples, so dividing the displayed watts by the page rate yields a slightly different result. Battery life at a fixed animation rate remains unmeasured.

## Where the next frame waits

The first direct run averaged 9.036 ms inside the drawing service and 10.542 ms in presentation. The page request averaged 25.560 ms. The difference of 5.982 ms includes transport and delivery. These are aggregate means over slightly different windows. We did not instrument the new build with per-request native timestamps.

The display still took 10.425 ms on average to release a slot after selection. Faster geometry alone cannot remove that wait. At 45 updates per second the interval would have to fall to 22.22 ms. The first direct run would need another 4.57 ms per visible update, and the faster repeat would need 3.24 ms.

The next compiler experiment can use this distinction. CTK could identify geometry that depends only on a snapshot of the pose and precompute it in independent storage. Packing a change against the last accepted mesh still needs the receiver's acknowledgement. The runtime must preserve that dependency. A useful comparison would hold the sequence of poses fixed and count how many bytes can stay resident on the GPU while an instrument bends. This study changed scheduling alone.

## Reading and reproducing the experiment

The F12-OS repository is at `/home/manuel/code/wesen/2026-12-24--f12-os`. From `book/kern/devloop`, follow `user/browser/glimmung.cc` and `user/browser/dial.h` into `kernel/ucall.c`, `kernel/message.c`, `kernel/names.c` and `kernel/surface.c`. Commit `7d20367` contains the two checks, `19c2de6` the Blink callback and `6d9a1eb` the direct operation. The last version removes both polling experiments.

The F12-ROOM-PIPELINE ticket has the guide, detailed diary and host fixture. Run these commands from the repository root to check the measurements without a laptop.

```sh
study=ttmp/2026/12/28/F12-ROOM-FRAME--where-does-a-room-frame-spend-its-time
ticket=ttmp/2026/12/28/F12-ROOM-PIPELINE--present-room-drawings-before-the-next-browser-paint
log=notes/hw-runs/2026-12-28-room-pipeline
python3 "$study/scripts/04-summary.py" "$log-chain.txt"
python3 "$study/scripts/04-summary.py" "$log-repeat.txt"
python3 "$ticket/scripts/05-gaps.py"
```

On the F12, open Paper → Noise → Room → GPU test → Sleep. The installed browser image is `browserchain` with kernel generation 33. Fluid remains the ordinary listening mode.
