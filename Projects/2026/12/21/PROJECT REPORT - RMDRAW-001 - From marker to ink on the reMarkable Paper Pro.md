---
title: From marker to ink on the reMarkable Paper Pro
aliases: [rmdraw, RMDRAW-001, Fast drawing on the Paper Pro, rmdrawd]
type: project
created: 2026-12-21
date: 2026-12-21
project: rmdraw
repo: /home/manuel/code/wesen/2026-12-21--remarkable-draw
tickets: [RMDRAW-001]
tags: [project, remarkable, eink, rust, linux, evdev, low-latency, reverse-engineering]
status: active
---

# From marker to ink on the reMarkable Paper Pro

A marker moving across a reMarkable Paper Pro reports its position about 570 times a second. A drawing program has to turn each report into pixels and ask the display to show them, and it has to finish before the reports pile up. This report explains how `rmdraw`, a small drawing program written in Rust, does that on OS 3.29.1. In one real drawing session it handed new ink to the display engine within 0.35 ms of the oldest report involved in half of all cases, and within 1.20 ms in 99% of them.

Those numbers cover the software only. They stop when the display engine accepts the request. The time until ink is visible on the glass is longer, and we have not measured it.

The report is written for a programmer who knows Linux and has not worked with electronic paper. It introduces the display and the input devices, follows one marker report through the program, and then examines four mistakes, because each of them exposed a rule about the system that is easy to miss.

> [!summary]
> - Writing pixels into the display buffer changes nothing on the glass. A separate call names a rectangle and a drive mode, and the choice of mode decides both speed and quality.
> - The fast path is one call in reMarkable's own library: mode 0 with flags 0. Four other pen variants exist in the library. In our test only one of the five variants showed ink.
> - Live ink is black or white. Pressure therefore controls width, and shading is made from a pattern of black pixels.
> - The display library replaces the program's stop-signal handlers when it starts. That detail cost us a drawing.

## 1. The display

### Electronic paper is driven, not refreshed

A pixel of electronic paper holds its state without power. To change it, the controller applies a sequence of voltages over many short steps. Such a sequence is called a *waveform*. A short waveform makes a mark visible soon, but it can leave a faint remainder of the previous picture, called *ghosting*, and it cannot produce accurate tones. A long waveform gives a clean result and takes correspondingly longer.

A program that draws live ink therefore needs two kinds of update: a fast one while the marker moves, and a clean one afterwards. Maxime Rivest's [display notes](https://github.com/MaximeRivest/rmpp-display-notes), made on OS 3.27, give the scale: a pen update was complete after about 372 ms and a content update after about 1086 ms. These are times until the pixels stop changing. Ink becomes visible before that.

### The layers between a program and the panel

The Paper Pro has no `/dev/fb0`, the framebuffer device that older reMarkable software wrote to. The panel is attached to the kernel's graphics interface, `/dev/dri/card0`, and the waveforms are computed in ordinary user-space code. That code is in a proprietary library, `libqsgepaper.so`, which reMarkable's own interface also uses. [[PROJ - Paper Pro E-Ink - Ghidra Reverse Engineering of libqsgepaper.so]] describes its classes.

```mermaid
flowchart TD
    M["Marker, /dev/input/event2"] -->|position, pressure, tilt| R[rmdrawd]
    R -->|writes 32-bit pixels| B["Page buffer, 1620 x 2160"]
    R -->|rectangle, mode, flags| Q[libquill.so]
    Q -->|swapBuffers| E[libqsgepaper.so]
    B -->|read by| E
    E -->|voltage steps| K["/dev/dri/card0"]
    K --> P[Panel]
```

Two paths leave `rmdrawd`. One carries pixels, the other carries a request. **The display engine does not watch the buffer.** A program that draws a line and never makes the request leaves the panel unchanged.

[`quill`](https://github.com/MaximeRivest/quill), also by Maxime Rivest, connects the two. The engine never publishes the address of its page buffer. The engine does create Qt image objects around that memory, so `quill` provides its own version of the Qt constructor, records the address when the engine calls it, and passes the call on. After that a C or Rust program can use a plain pointer.

### The call that moved

`quill` looks up one C++ function by its full exported name. In OS 3.28 reMarkable removed a parameter from that function, and the name changed with it:

| Exported by the library | On OS 3.29.1 |
|---|---|
| `swapBuffers(QRect, EPContentType, EPScreenMode, flags)` | missing |
| `swapBuffers(QRect, EPScreenMode, flags)` | present |

The released `quill` asks for the first. An open change, [pull request 5](https://github.com/MaximeRivest/quill/pull/5), asks for whichever exists. `rmdraw` carries a copy of that version in `tablet/quill/`. Its deploy command also compares the checksum of the tablet's library with the one we tested, and refuses to continue if an OS update has changed it.

### Five ways to drive a pen stroke

The screen mode selects a family of waveforms. Mode 0 is named *Pen*. Inside the library, the pen function branches again on the flags argument. The vendor's own debug text names the branches:

| Flags | Name in the library | Waveform | Pixel mode |
|---|---|---|---|
| bit `0x02` clear | pen (ui) | 1 | 16 |
| `0x02` | pen | 1 | 14 |
| `0x02` and `0x08` | pen (clamp) | 1 | 3 |
| `0x02` and `0x10` | pen (color) | 2 | 14 |
| `0x02` and `0x04` | pen (ghost) | 5 | 14 |

We wrote a probe that drew the same strokes in five rows, one per variant. All calls returned normally. The last four variants returned in 0.05 to 0.09 ms, against 0.30 to 0.53 ms for the first, and we first read that as an advantage. Then the person watching the tablet reported one visible row.

The short times meant the opposite of what we had assumed: those calls returned quickly while putting nothing visible on the glass. The watcher did not note which row had appeared. We take it to be the first, because another project, [newton-re](https://github.com/dparnell/newton-re), had recorded the same result on the smaller Paper Pro Move four days earlier: with flag 2 the ink "was not to be seen at all", and *pen (ui)* gave the best ink. What the other variants need is still unknown. **A display call that returns without an error is no evidence that anything was displayed.**

## 2. The input

### Reports, not positions

Linux delivers input as small records of type, code and value. A marker movement arrives as several records followed by a synchronisation record that marks the end of the group. The group is one *report*:

```text
EV_ABS  ABS_X         5590
EV_ABS  ABS_Y         7670
EV_ABS  ABS_PRESSURE  2048
EV_SYN  SYN_REPORT       0
```

The kernel sends only values that changed. A program must therefore remember the last value of every axis, and must read the current values once when it starts. Without that first read, a marker already leaning at start-up would be treated as upright until its tilt changed.

The marker's axes on this tablet are:

| Axis | Range | Used for |
|---|---|---|
| X, Y | 0 to 11180, 0 to 15340 | Position, about seven steps per panel pixel |
| Pressure | 0 to 4096 | Line width, or darkness when shading |
| Tilt X, tilt Y | -9000 to 9000, hundredths of a degree | Amount and direction of lean |
| Distance | 0 to 65535 | Not used |

No axis reports rotation of the marker about its own length, so a program cannot respond to that movement.

### Taking the devices exclusively

`rmdrawd` opens the marker, the touch screen and the power button, and *grabs* each one, which means the kernel delivers its events to no other program. It does this before it touches the display. If any device cannot be opened, there might be no way to leave the program, so it exits while the screen still belongs to the normal interface.

## 3. One report becomes ink

### The loop

The main loop has no fixed rate. It sleeps until a device has data, reads everything that is waiting, draws all of it, and makes one display request for the combined area:

```text
repeat:
    sleep until marker, touch or power button has data, or a timer expires
    for each complete marker report waiting:
        draw the segment from the previous point to this one
        enlarge the changed rectangle to include it
    if anything changed:
        request the rectangle with mode 0, flags 0
    check for the exit gesture and the power button
    if the marker has been up for 400 ms:  request a clean update of the drawn area
    if the marker has been up for 3 s:     save the page on another thread
```

Making only one request per round matters when a display request takes longer than usual. Reports that arrive during the request wait in the kernel and are handled together in the next round. The program catches up in one step and never works through a backlog one request at a time.

The clean update uses mode 4, *Content*, on the drawn rectangle only. It waits until the marker has been up for 400 ms so that it does not compete with a stroke in progress.

### A worked example

Take the report shown above, with the marker upright. The position is scaled to the panel's 1620 by 2160 pixels and keeps its fraction:

```text
x = 5590 * 1619 / 11180 =  809.5
y = 7670 * 2159 / 15340 = 1079.5
pressure = 2048 / 4096  =    0.5
```

Pressure sets the half-width of the line in pixels:

```text
radius = 0.7 + 6.3 * pressure^1.5 = 0.7 + 6.3 * 0.354 = 2.9
```

The line is about 5.9 pixels wide here, or 0.65 mm. The exponent keeps light writing thin and makes most of the width appear in the upper part of the pressure range. Over the whole range the line grows from about 1 to 14 pixels.

Each new pressure reading moves the value in use by only 35% of the difference. This removes lumps from the line. The position is not smoothed at all, because smoothing a position moves the ink behind the marker, which the writer perceives as delay.

The program then fills every pixel within that radius of the segment between the previous point and this one. Pixels become fully black or stay as they were. The pen drive shows only black and white, so softened edges would gain nothing while the stroke is live.

### Lean

The two tilt values are the lean of the marker as seen from two sides. They combine into an angle from upright and a direction on the page:

```text
lean      = atan( hypot( tan(tilt_x), tan(tilt_y) ) )
direction = ( tan(tilt_x), tan(tilt_y) ), scaled to length 1
```

With tilts of -45 and 45 degrees the lean is 54.7 degrees, which shows why the two values cannot simply be compared with a threshold one at a time.

Up to 55 degrees, lean has no effect. Between 55 and 68 degrees the round tip stretches into a line 52 pixels long, plus its thickness, lying in the direction of the lean. Every position of the marker then marks that whole line instead of a point. Moving across the lean gives a broad band. Moving along it gives a narrow one.

A band of solid black would not look like shading, and the pen drive has no grey. The program instead computes a fixed pseudo-random number between 0 and 1 for each pixel, and blackens the pixel only if that number is below the wanted darkness. Pressure sets the darkness. The number also depends on the stroke, so a second stroke over the same area blackens different pixels and the area gets darker.

![Strokes rendered on the laptop: pressure rising from left to right, lean rising from left to right, circles drawn with four lean directions, and shading at four pressures](_assets/rmdraw-nib-preview.png)

The first line of this preview varies pressure, the second varies lean. In the third row the same circle is drawn four times with the marker leaning in different directions: the band is narrow where the movement runs along the lean. The last row is shaded with increasing pressure. The picture was made on a laptop by the same drawing code that runs on the tablet, which let us judge the strokes before installing anything.

The thresholds are estimates. A single reading of a hand-held marker showed 49 degrees, close enough to 55 that some people may start shading without meaning to.

## 4. Taking the screen and giving it back

Only one program can drive the panel. `rmdraw` stops the reMarkable interface, called `xochitl`, and must bring it back in every case, including when `rmdraw` itself crashes.

```mermaid
sequenceDiagram
    participant S as systemd
    participant X as xochitl
    participant R as rmdrawd
    S->>S: hold the wakelock
    S->>X: stop
    Note over S: wait 2 s
    S->>R: start
    R->>R: draw until exit, stop or crash
    R-->>S: process has ended, for any reason
    Note over S: wait 3 s
    S->>S: clear the failure counter
    S->>X: start
    S->>S: release the wakelock
```

The restore step is registered with systemd as `ExecStopPost`, a command that systemd runs after a service ends, whatever the reason. A shell script that restores the interface in its own exit handler would not run if the script were killed.

Three details protect the tablet:

- **The failure counter is cleared before the interface starts.** The service allows `xochitl` four starts in ten minutes. Exceeding that triggers the tablet's emergency path, and the [zinc](https://github.com/Frulko/zinc) project recorded a reboot from it.
- **There is a pause on each side of the handover.** The previous owner of the display gets time to finish before the next one begins.
- **The wakelock keeps the tablet awake, so the program must end by itself.** It exits after 15 minutes without input.

## 5. What it measures

Every refresh is timed. The input timestamps come from the kernel and use the same clock as the program, so the interval covers waiting in the kernel, decoding, drawing and the display call.

| Session | Refreshes | Median | 95% | 99% | Maximum |
|---|---|---|---|---|---|
| Drawing by hand, first version | 10,086 | 0.35 ms | 0.86 ms | 1.20 ms | 360 ms |
| Automatic test, with lean | 2,700 | 1.05 ms | 1.46 ms | 1.71 ms | 2.73 ms |

*Time from the oldest marker report in a refresh to the return of the display call.*

The first session includes three automatic test strokes. The two rows differ in the program version, the strokes and the size of the rectangles, so they do not isolate the cost of any one feature. In the second, 0.83 ms of the median was spent inside the display call. The 360 ms maximum occurred in the first session and is unexplained.

Reports arrived every 1.75 ms in the hand-drawn session (median). The program was therefore usually idle before the next one came.

These figures say that `rmdraw` adds little delay of its own. They do not say how the ink feels, or how it compares with reMarkable's notebook. Software cannot see the glass. The comparison needs a camera at 240 frames per second pointed at both, and we found no published measurement of that kind for this tablet.

## 6. Testing without a hand

Linux lets a program with sufficient rights write events into an input device, and they reach whichever program holds the grab. A small tool, `inject`, uses this to play a spiral, a zigzag and an eraser stroke, followed by a five-finger touch.

If `rmdraw` were not running, the same events would go to the reMarkable interface and draw in the open notebook. `inject` therefore first tries to grab the marker itself. If that succeeds, nobody else holds it, and the tool exits without sending anything.

![Page saved by the automatic test on the tablet: a spiral with rising pressure and a zigzag with a gap where the eraser passed](_assets/rmdraw-device-test-page.png)

This is the page the tablet saved after that sequence. The gap in the zigzag is the eraser stroke. The grain appears because the tablet still held a lean of 60.5 degrees from an earlier use of the marker, and the tool sends no tilt.

The tablet test ends the program in three ways: five fingers, the stop command, and a forced kill. Each time it checks that a picture was saved and that the interface returned, and at the end that the tablet has not rebooted. A separate set of 14 tests runs on the laptop, from raw kernel records to finished pixels.

## 7. Four mistakes and the rules behind them

### Fast calls that drew nothing

Section 1 described this one. The probe measured how long each call took and whether it returned. Neither says anything about the panel. The missing check was to ask the person watching what they saw, and that is what corrected us.

### The exit gesture that worked the second time

Five fingers on the glass end the program. A hand resting on the glass while writing must not. The first version set an "ignore touches" state whenever the marker came near, and cleared it when all fingers had lifted.

The state was cleared by a touch event. Someone who writes without resting a hand produces no touch events, so the state survived until the next touch, which was the exit gesture itself. The first attempt to leave was always ignored. The unit test for this rule passed, because its simulated writer always rested a hand.

The corrected version ignores touches only if fingers are on the glass while the marker is near:

```rust
self.ignoring = fingers > 0 && (self.ignoring || self.marker_near);
```

The rule: a state that is set by one device and cleared by another can outlive its reason. Test the case in which the second device stays silent.

### The drawing lost on stop

To install a new version, we stopped the running program, having told its user that the drawing would be saved. The log shows what happened:

```text
rmdrawd: exit: asked to stop; 22 strokes
rmdraw.service: Main process exited, code=dumped, status=11/SEGV
```

The program had received the stop signal, left its loop, and crashed before saving. Three of the 22 strokes came from the automatic test. The others were real, and they could not be recovered.

The cause is in the display library. When it starts, it installs its own handlers for the signals `SIGTERM` and `SIGINT`, replacing any that exist, and remembers the previous ones. When a signal arrives, it later restores the old handlers and raises the signal again. The disassembly shows this much. The crash indicates that the library shuts the display down before passing the signal on, so that the page buffer no longer exists when our code tries to read it. We infer that last step. We did not observe it directly.

```mermaid
sequenceDiagram
    participant S as systemd
    participant L as libqsgepaper.so
    participant R as rmdrawd
    S->>L: SIGTERM
    L->>L: shut down the display (inferred)
    L->>R: restore handler, raise SIGTERM again
    R->>R: leave the loop, read the page buffer
    Note over R: the buffer is gone, SIGSEGV
```

Two changes followed. The program now installs its handlers after the library has started, so the library never sees the signal and shuts down later, when the process exits. The page is also saved whenever the marker has been up for three seconds. Another thread writes a temporary file and then renames it, so an interrupted save leaves the previous file intact.

The rule has two parts. A library loaded into a process can change process-wide state such as signal handlers, so the order of initialisation is part of the design. And a promise about saving is worth only as much as the test of that particular way out.

### A search path that is not inherited

The program links to `libquill.so`, which links to the vendor library in a directory the system does not search. We had recorded that directory in the main program. The Linux loader uses the search path stored in a file (its `RUNPATH`) only for that file's own dependencies, not for the dependencies of its dependencies. The path had to be recorded in `libquill.so` as well. We noticed this while inspecting the build, before it could fail on the tablet.

## 8. Current state and open questions

`rmdraw` runs on the tablet with pressure, lean shading, a pressure-sensitive eraser, a clean exit and automatic saving. It has been tested on one Paper Pro with OS 3.29.1.0. A saved page is a PNG picture. It cannot be reopened or undone.

Some questions are open:

- **How long does ink take to appear on the glass?** This needs the camera comparison described in section 5.
- **Is the lean direction right?** The program assumes the usual Linux convention for the signs of the tilt axes. If one were reversed, the shading band would lie mirrored. A person has to check this on the tablet.
- **Do the lean and pressure thresholds suit real hands?** The program now logs the distribution of both for every session, so they can be adjusted from data.
- **What caused the single 360 ms delay?**

The next stage stores strokes instead of pixels. A page then becomes a list of operations from which the picture can be rebuilt, and that one change makes undo, reopening and transfer to a laptop possible. After that comes color. Other projects draw live ink in black and apply the chosen color shortly afterwards. [REweread](https://github.com/nasonliu/REweread) does so about 105 ms behind the marker, and we expect to follow that approach.

## Key points

- The engine shows a rectangle only when asked, and the mode in the request decides how fast and how cleanly.
- Mode 0 with flags 0 is the working path for live ink on OS 3.29.1, confirmed by our use of it and by other projects.
- Draw everything that has arrived, then make one request. This keeps an occasional slow request from causing a growing delay.
- Smooth the pressure and leave the position alone.
- Install signal handlers after starting the display library, and test every way of ending the program.
- Submission time is measurable in software. Visible latency is not.

## Where things are

| Path in the repository | Content |
|---|---|
| `tablet/rmdrawd/src/run.rs` | The main loop |
| `tablet/rmdrawd/src/session.rs` | Pressure, lean, timing of clean updates and saves |
| `tablet/rmdrawd/src/canvas.rs` | Filling segments, grain |
| `tablet/session.sh` | Taking the screen and giving it back |
| `scripts/rmdraw.sh` | `deploy`, `start`, `stop`, `status`, `log`, `pull` |
| `scripts/device-test.sh` | The tablet test |
| `ttmp/2026/12/21/RMDRAW-001--*/` | Design guide, diary, probe and disassembly scripts |

Related notes:

- [[PROJ - Paper Pro E-Ink - Ghidra Reverse Engineering of libqsgepaper.so]]
- [[PROJ - Paper Pro E-Ink - DRM KMS Fast Mode Investigation]]
- [[ARTICLE - Key Findings - ReMarkable Paper Pro Platform Architecture]]
