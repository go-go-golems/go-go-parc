---
title: "F12-OS - Why a quiet animation sometimes takes longer to draw"
aliases: [F12-DEADLINE-ENERGY]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why a quiet animation sometimes takes longer to draw

In Glimmung, the operating system we are building for the Framework Laptop 12, open Paper and choose Noise. Three animated creatures represent instruments in a synthesizer. Press Sleep to play a passage and Hush to stop it. The creatures keep moving. Why would the browser sometimes spend longer drawing after the sound stopped?

The answer matters for a system that chooses how much power to spend on animation. A policy that always increases processor speed in response to long callbacks can waste energy. A policy that leaves every choice to the hardware can delay a picture past its intended refresh. We measured both the work inside the page and the result delivered to the display.

## Read the meter from the application outward

Generation 60 is the installed system build. In Noise select GPU test and Perf. The small meter occupies the header because the desktop can cover the page's picture rectangle with a separate native graphics surface. Here is a reading from the laptop.

```text
GPU  59.9 FPS  16.7 ms
2 voices  0 jobs  JS 5.7 ms
2 pending  0 failed
```

The first line counts new pictures that the display service reported visible. Dividing by the observation time gives frames per second. The reciprocal gives the average interval between pictures. In the Canvas view the page can only count drawing calls, so the label changes to draws/s.

A voice is a live playback source whose scheduled start has arrived and whose end event has yet to run. Offline synthesis and reverb tails are excluded. A job is a request to synthesize a buffer, including work in progress. A previously prepared sound can play with zero jobs. The meter showed two voices while the subsequent direct query found three. After Hush both read zero. The meter updates about twice a second during drawing, so the displayed and instantaneous counts can differ.

The JS number measures elapsed time inside the synchronous part of the drawing callback. It includes calls into compiled code and time when the thread loses the processor. Asynchronous work can continue after it returns. The final line shows outstanding requests and cumulative failures at the receiver.

## Locate the extra milliseconds

The browser can skip scene construction when its receiver is full. If more callbacks take this short path, their average falls. We wrapped the animation callback, entry to the walls routine and mesh finishing in the running page to check this explanation. An initial probe installed a worker submission method on a synchronous mesh and triggered Canvas fallback. We discarded that run. The corrected probe wraps an existing method and checks that the GPU surface remains available.

| Command | Callbacks | Mean ms | 95th percentile ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: |
| Hush | 151 | 11.77 | 17.9 | 20.2 |
| Sleep | 343 | 7.12 | 9.1 | 11.4 |

Every callback reached the walls routine in both six-second observations. The skipped path cannot explain this sample. For callbacks with an immediate mesh finish, time from entering the walls routine to starting the finish averaged 7.49 ms after Hush and 4.45 ms during Sleep. Finishing the mesh itself took 0.16 and 0.09 ms respectively. Work after finishing includes preparing the request and updating the page. Some packets finish later, outside the callback. These phase means describe the immediate subset.

## Change the preference and measure the response

Intel hardware-managed performance states let software express a preference between energy and speed. The energy performance preference field, EPP, takes a number. Zero favors performance. We normally use 128, the rounded midpoint of the 0–255 range. The processor can choose different clock rates at the same preference.

With sound hushed, we collected twelve short windows at 128, twelve at zero and twelve more at 128. Each combines mean callback duration with the rates measured for logical processors 0, 2 and 3. To estimate active MHz, divide the change in actual cycles by the change in reference cycles during active execution. Multiply by reference cycles per microsecond. This measures the processor over the interval, including other threads.

| Observation | CPU 0 MHz | CPU 2 MHz | CPU 3 MHz | Mean JS ms |
| --- | ---: | ---: | ---: | ---: |
| First 128, window 8 | 3592 | 3525 | 3563 | 3.63 |
| First 128, window 10 | 1685 | 1451 | 1459 | 14.37 |
| Zero, mean of window means | 4192 | 4186 | 4188 | 4.97 |
| Restored 128, window 4 | 2611 | 2264 | 3531 | 9.16 |

All twelve means at zero fell between 4.69 and 5.18 ms. Across the 24 windows at 128 the correlation between CPU 0 active MHz and callback duration was −0.979. The preference change and reversal support a substantial contribution from clock variation. These 24 windows were sequential and their order was fixed. Other package activity may change at the same time as frequency. The duration ratio between the first two rows is about four while the CPU 0 speed ratio is about two. We still need a trace of thread execution and interruptions to explain the remainder. The observations cannot establish garbage collection or thermal throttling as causes.

## Decide from completed pictures

A refresh is an opportunity to display a new picture. At 60 Hz those opportunities are about 16.67 ms apart. The kernel observes the refresh number when a Room picture becomes visible. It counts each forward transition once. For refresh numbers 20, 21, 21 and 23 the first reply establishes the baseline and counts as picture one. Two forward transitions add two pictures. The second 21 contributes nothing. The jump from 21 to 23 adds one gap because 23 − 21 − 1 = 1. Subtracting the baseline counters gives two new pictures and one gap for that interval. Hiding the surface clears continuity so a hidden interval cannot create a large charge on return.

```text
Noise → drawing service → desktop selection → visible completion
                                                      ↓
sound stream counters → heat service ← surface counters
                             ↓
                    processor preferences
```

Every 200 ms the heat service observes one visible GPU Room and the system sound streams when enabled. A new surface establishes a baseline. An interval without progress releases the request. A resumed animation gets a fresh baseline. During continuous progress the service multiplies skipped refreshes by the refresh period and divides by new pictures. One skip among eleven pictures at 60 Hz costs 1.52 ms per picture. Our project treats a difference of 1 ms per picture as material.

- A continuing stream with newly missed audio frames requests zero.
- Otherwise a penalty above 1 ms per picture requests 64.
- A clean or smaller penalty requests 128.

The service combines this request with timed work classes by taking the smallest active preference. Disabling the controller invalidates a pending sound observation and removes only the automatic request. Sound counters cover the system, so another stream could influence this decision. The controller reacts to past misses and cannot repair them.

## Compare the policies in both orders

The same playback fixture ran with CPU 0 and workers 2 and 3. We reversed the control order to see whether the result persisted. The first cold interval missed 10,450 audio frames. All warm observations below recorded zero missed audio frames and zero failed draws.

| Order | Policy | FPS | Package W | mJ per picture |
| --- | --- | ---: | ---: | ---: |
| First | Midpoint 128 | 55.51 | 14.20 | 257.4 |
| First | Automatic | 57.51 | 16.59 | 289.9 |
| First | Render 64 | 59.45 | 17.36 | 293.0 |
| First | Midpoint again | 56.70 | 14.77 | 262.7 |
| Reverse | Render 64 | 59.55 | 18.31 | 309.2 |
| Reverse | Automatic | 56.92 | 16.96 | 300.7 |
| Reverse | Midpoint 128 | 56.01 | 14.82 | 266.5 |

The meter itself ran at midpoint for one additional warm interval. We observed 57.41 FPS at 14.43 W, with zero missed audio frames. That observation gives no sign of a large overhead. It cannot resolve a small cost in the presence of the run-to-run variation.

The energy counter brackets the service calls around the page measurement. Dividing the package energy difference by visible pictures therefore gives a slightly different answer from dividing rounded watts by page FPS.

Automatic control saved 0.77 and 1.35 W against render. The reverse-order gain over midpoint was 56.92 − 56.01 = 0.91 FPS, smaller than the 1.19 FPS spread of the first midpoint controls. It changed preference 28 and 21 times across 35 decisions in each run, including the first selection. Frequent changes and the extra energy relative to midpoint leave little reason to make this the default. Enable the experiment with `await services.heat.deadlines(true)`, inspect it with no argument and pass false to stop.

## Read the placement map

Generation 59 supplied 36 measurements before automatic feedback. Each cell groups one command, one preference and one set of eligible browser workers. It records package power, delivery, energy per picture, reply durations, audio counters and processor activity. CPU 0 belongs to the first large performance core. Logical processors 2 and 3 share the other large performance core. CPU 4 belongs to a smaller efficiency core. Select Sleep in the interactive map and hold EPP at 64. Adding both logical threads of the second large core to CPU 0 delivered 59.73 FPS at 16.99 W. Allowing CPU 4 as well delivered 55.42 FPS at 17.62 W. CPU 4 was active 31.52 percent of that interval. The change affects scheduling across the package. The comparison cannot price one core independently.

Each cell has one observation. Seven Hush cells still advanced audio and carry an asterisk. The last six cells followed an interruption of the development host. The laptop still answered on generation 59. These limitations make the map useful for selecting the next controlled comparison.

## Reproduce the result

In F12-OS, commit `bd7a639` contains the controller and meter. Under `book/kern/devloop`, read `kernel/surface.h` and `kernel/surface.c` for refresh accounting, then `js/services/heat/service.js` for the decision. Under `js/services/desk/ui`, follow `player.js`, `noise.js`, `room-mesh.js` and `tuner.js` from live sources to display replies.

Commit `7abecbf` contains the observations. Open ticket `F12-DEADLINE-ENERGY` under `ttmp/2026/12/28`. Its `sources/map.html` works offline. Scripts 06, 09 and 11 regenerate the map, phase summary and clock table from `notes/hw-runs/2026-12-28-deadline-energy-*`. Use the phase log for script 09 and the clock log for script 11. Compare the eighth and tenth clock rows. How much time would the clock change alone explain if the same thread had executed exactly the same number of cycles on CPU 0?

Under that simplifying assumption the slower execution would take 3.63 × 3592 / 1685 ≈ 7.74 ms. The model predicts about 4.1 ms of the observed 10.74 ms increase, leaving about 6.6 ms unexplained. These are processor averages across different intervals. To assign the remaining time, record the callback thread's running intervals, its processor at each switch and the cycles it actually executed.
