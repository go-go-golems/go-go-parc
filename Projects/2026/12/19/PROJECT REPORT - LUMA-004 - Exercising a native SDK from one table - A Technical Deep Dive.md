---
title: Exercising a native SDK from one table
aliases: [LUMA-004 report, Sensor Lab, VITURE SDK test bench]
type: project-report
created: 2026-12-19
date: 2026-12-19
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: main
tickets: [LUMA-004, LUMA-001]
tags: [project, viture, linux, ctypes, usb, testing, websocket, threejs, hand-tracking, mediapipe]
status: active
---

# Exercising a native SDK from one table

At 21:08:45 a program asked a pair of VITURE Luma Ultra glasses to set their brightness to level 5. The library function returned 0, its success code, after 108 milliseconds. A second function read the level back and returned 5. The program also recorded the longest interval between two head positions during the call, and that number was 0 milliseconds. Head positions were being read 120 times a second, so the shortest interval it could have observed was about 8.

The call had worked and the measurement had failed. After a correction, the same call reported an interval of 107 milliseconds. Changing the brightness stops head tracking for about a tenth of a second, which is nine or ten refreshes of the display at 90 Hz. The library's header files do not mention this.

This report explains how that program, called Sensor Lab, is built. Its purpose is to call every function in a vendor's native library, show what came back, and keep enough evidence to separate four different claims: the call returned, the device accepted it, the device is now in the requested state, and the person wearing the device saw the change. Several sections follow a measurement that was wrong at first, because the correction is what reveals how the system behaves.

> [!summary] Principal results
> - All 46 library functions that apply to the Luma Ultra have been called on real glasses. Each one is described once, in a table that produces the native binding, the control on the page and the coverage record.
> - Setting brightness or volume stops head tracking for about 105 ms. Setting a manual camera exposure stops it for about 240 ms.
> - A display mode change involves two parties. The glasses change what they accept, and the desktop must then change what it sends. Until both have happened, the library keeps reporting the old mode.
> - The color camera and six-degree tracking run at the same time over one USB 2 hub, with no lost camera frames and no failed pose reads in an 18-second test.
> - A hand detector runs on the camera pictures in its own local process and returns 21 points per hand. It has been tested on a sample photograph, and not yet on hands seen by the real camera.

## 1. What has to be exercised

### The library and its functions

VITURE distributes a Linux library, `libglasses.so`, with C header files that declare its functions. The version used here is 2.4.3. A program creates a *handle*, which is a pointer identifying one open connection to the glasses, and passes it to most other functions. Some functions set or read a value. Others register a *callback*, which is a function belonging to the program that the library calls later, from one of its own threads, when data arrives.

The library exports 69 functions. Reading the headers divides them into three groups.

| Group | Functions | Treatment |
|---|---:|---|
| Apply to the Luma Ultra | 46 | Called, with results recorded |
| Written for other VITURE models | 21 | Called only on request, with "not supported" as the expected answer for most |
| Send usage reports to VITURE's servers | 2 | Never bound and never called |

The earlier browser bridge in this repository, described in [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]], used 14 of them. That was enough to draw a stereo scene. It left open what the remaining functions do on this device.

### Why the monitoring design was set aside

A design document for this ticket already existed. It described a monitor that would run beside a game, record synchronized sensor data and replay it. Reading it against the code raised two problems. The game pauses when its window loses focus, so clicking a button in the monitor would have stopped the activity being monitored. The game also never reports which head position it used for a frame, so the monitor could not have answered the document's own opening question, whether the game had drawn an old result.

The goal then changed from observing a game to exercising the library. That removed both problems. A program that exercises the library has to own the connection to the glasses, because only one process should hold the tracking handle. Sensor Lab therefore replaces the bridge while it runs. It listens on the same network ports, so the two cannot run at the same time.

## 2. One description per function

### The cost of describing a function several times

Consider what the program needs to know about `xr_device_provider_set_brightness_level`. The foreign-function layer needs its C argument types. The page needs a label, a slider and the slider's limits. The server needs the same limits again, to reject a value before it reaches native code. The result display needs to know which other function reads the value back. The coverage record needs to know whether the function applies to this model.

If each component keeps its own copy of these facts, then 69 functions produce several hundred facts that can disagree. A wrong C type is the most serious case. Python's `ctypes` module assumes that an undeclared function returns a 32-bit integer, and a 64-bit pointer returned through that assumption is truncated. The program then passes an invalid address back into the library.

Sensor Lab keeps one entry per function in `bench/sdk_table.py`:

~~~python
Fn("xr_device_provider_set_brightness_level",
   row="brightness",                        # where it appears on the page
   does="Set brightness",                   # the button label
   sig="h,i", ret="code",                   # C arguments and the meaning of the result
   args=(Arg("level", 0, 8, 5, max_from="brightness"),),
   setting="brightness",
   reads="xr_device_provider_get_brightness_level",
   eye="Did the picture get brighter or dimmer?")
~~~

The signature uses short tokens in C argument order. `h` is the handle and `i` is an integer supplied by the person. Other tokens cover values the person does not supply: `p` is the product ID, `F*` is a float the library writes into, `T` is a text buffer followed by its length, and a token beginning with `@` is a callback. One loop turns tokens into `ctypes` declarations, and a second loop turns them into actual arguments at call time.

The return kind matters as much as the argument types, because the library uses an integer for three purposes. For a setter, 0 means success and a negative number is an error. For `get_brightness_level`, 5 is the answer and only negative numbers are errors. For `is_product_id_valid`, 0 means no. The table names these `code`, `value` and `flag`, and a single function interprets all of them.

### Checking the table against the headers

A table removes disagreement between components, but it can still be wrong. One test parses the vendor's headers, extracts every declaration, and compares each argument and return type with what the table produces. It also requires the two sets of function names to be equal, so a later library version that adds a function will fail the test until someone describes the new function. This test ran before the program first opened the real device.

The key points of this section are:

- Each function is described once, and every component derives what it needs from that description.
- The meaning of an integer result belongs in the description, because the library gives the same type three meanings.
- A test compares the description with the vendor's declarations, so the table is not trusted merely because it is the only copy.

## 3. Isolating native code

### Three processes with different responsibilities

A fault inside a native library ends the process that loaded it. A Python exception handler cannot intercept an invalid memory access in C. A program whose purpose is to call every function, including some that release memory, should expect this to happen eventually.

~~~mermaid
flowchart LR
    G["Glasses"] <-->|USB| L["libglasses.so"]
    subgraph W["Worker process"]
        L <--> B["Bindings, pose loop, callbacks"]
    end
    subgraph S["Server process"]
        R["Validation, supervision, record"]
    end
    B <-->|"JSON lines"| R
    B -->|"JPEG pictures"| R
    R <-->|"WebSocket"| P["Laptop page"]
    R <-->|"WebSocket"| V["Page in the glasses"]
    R --> F["runs/*.jsonl, coverage"]
    style W fill:#3b2a63,color:#fff
~~~

*Figure 1. Only the worker loads the vendor library. If it ends, the server and both pages continue to run.*

The worker owns the handle, reads the head position 120 times a second and receives the callbacks. The server starts the worker, checks every request against the table, and writes each result to a file. The laptop page contains the controls. A second page is displayed inside the glasses and shows something suited to the selected function, such as a series of grey bars for brightness.

### Naming the function that crashed

When the worker ends unexpectedly, the useful information is which function it was executing. The worker announces each call before making it, and the server remembers the most recent announcement that has no matching result.

The first version of this failed its test. The worker sends messages from a separate thread, so that a callback arriving on a library thread never waits for a socket. The announcement was placed in that thread's queue, the native call began, and the process aborted before the queue was sent. The server reported a crash and could not name the function. The correction is to wait for the queue to empty before entering native code:

~~~python
self.out.put({"type": "calling", "fn": name, "id": ident})
self.out.flush()          # returns once the bytes are in the socket
raw = getattr(self.lib, name)(*args)
~~~

A requested function that never returns is handled by the same announcement. The server waits 12 seconds, names the function that is still outstanding, and offers to replace the worker. Tests cover both cases by making a substitute library abort or sleep inside a chosen function.

### Releasing the glasses when the terminal closes

The shutdown sequence is `stop`, `shutdown`, `destroy`. After one restart the record contained none of them. The program handled the interrupt signal sent by Ctrl+C, but not SIGHUP, the signal that every process in a terminal session receives when the terminal closes. The most likely sequence is that Ctrl+C also ended the shell hosting the session, the terminal closed, and both processes ended without releasing the device.

The server now treats SIGHUP as a request to close in order. The worker ignores both signals, because the server decides when the handle may be released. If the server itself disappears, the worker sees its socket close and runs the same sequence. A test sends each signal to the whole process group and then requires the last three recorded calls to be the three release functions.

## 4. Measuring how long tracking stops

### Why the first measurement reported zero

The worker reads positions in one thread and makes requested calls in another. To learn whether a call disturbs tracking, it records the longest interval between consecutive successful reads while the call is in progress. The first implementation reset a maximum before the call, let the reading thread update it, and copied it when the call returned.

The following timeline shows what happens if a read cannot finish until the other call does.

~~~text
time (ms)          0        8                              108  109
requested call     |------------ set_brightness_level -------|
pose reads     P0      P1 begins ......... waits ............... P1 ends
maximum            0                                         0    ~107
                                                             ^ copied here
~~~

The maximum is updated only when a read completes. During the call none completed, so it still held its initial value when it was copied. The interval was recorded a moment later, after the report had been sent. The measurement was least reliable in exactly the situation it was meant to detect.

The corrected version waits for the next successful read before copying the maximum, with a limit of 250 milliseconds:

~~~python
def pause_during_call(self):
    seen, limit = self.poses, time.monotonic() + 0.25
    while self.poses == seen and time.monotonic() < limit:
        time.sleep(0.001)
    return round(self.gap_in_call, 1) if self.poses != seen else 250.0
~~~

### What the glasses do

The table lists calls on the real glasses after the correction. The normal interval between reads is 8.3 ms, so a value between about 7 and 13 ms shows no disturbance.

| Function | Calls | Duration, range (ms) | Longest pose interval, range (ms) |
|---|---:|---:|---:|
| `set_manual_exposure_carina` | 3 | 209 to 268 | 209 to 271 |
| `set_brightness_level` | 7 | 90 to 108 | 100 to 112 |
| `set_volume_level` | 1 | 100 | 103 |
| `set_duty_cycle` | 4 | 1 to 33 | 7 to 33 |
| `set_film_mode` (lens tint) | 6 | 3 to 21 | 8 to 25 |
| `set_auto_exposure_carina` | 6 | 0.1 to 0.7 | 7 to 12 |

For the slow functions, the interruption lasts as long as the call. This is consistent with the library allowing only one of these operations at a time. It does not establish which internal lock or queue is responsible, and the sample sizes are small. The practical consequence does not depend on the mechanism. An application that renders from head position should not change brightness, volume or manual exposure while the wearer is moving. The page now displays this next to the brightness and volume controls.

## 5. Changing the display mode

### A switch that appeared to fail

The glasses can accept one picture for both eyes, or two pictures placed side by side for stereo. The library selects between them with `set_display_mode`. During testing, each accepted command was followed by a readback of the old mode. Two further commands, sent within a few seconds of a previous one, were refused with −3, a USB transfer failure. This is one accepted attempt:

~~~text
21:38:06  set_display_mode(0x45)     returned 0
21:38:06  get_display_mode()         returned 0x41     old mode, 1920x1200 at 60 Hz
21:38:10  callback: display mode     0x41
~~~

The wearer answered "No" to the question of whether the picture had switched. Both the library and the person agreed that the change had not happened.

A third source disagreed. Displays describe the picture sizes they accept in a data block called EDID, which Linux exposes under `/sys/class/drm`. After the last of these commands, which asked for stereo at 1080 lines, the glasses' EDID offered a single size, 3840×1080. The glasses had changed. The X11 desktop was still sending 1920×1200, a size the glasses no longer listed.

Setting the desktop to 3840×1080 changed the library's answer immediately. `get_display_mode` returned `0x32`, the stereo mode, without another command to the glasses. The observations are consistent with one interpretation: while a picture is connected, this function reports the mode of the signal being received. The header describes it only as the current display mode. The LUMA-001 report had recorded the same pair of observations two days earlier, an accepted command followed by an old mode, without this explanation.

### Performing both halves

A mode change is therefore complete only after two steps by two different parties. Sensor Lab now performs both and delays the readback until the end.

~~~mermaid
sequenceDiagram
    participant P as Page
    participant S as Server
    participant G as Glasses
    participant X as X11 desktop
    P->>S: Switch to 3840x1200, 90 Hz
    S->>G: set_display_mode(0x45)
    G-->>S: 0 (accepted)
    Note over G: Disconnects, then offers new sizes
    loop until the requested size is offered
        S->>G: read EDID and modes from /sys
    end
    S->>X: xrandr --mode 3840x1200 --rate 90
    X->>G: new signal
    S->>G: get_display_mode()
    G-->>S: 0x45
    S-->>P: confirmed
~~~

*Figure 2. The server waits for the glasses to offer the new size before asking the desktop to send it.*

Two details are easy to get wrong. The output's name is not stable: the glasses appeared as DP-2 on one USB-C port and DP-3 on another, so the server finds them by searching each EDID for the vendor's name. The size may also never appear, for example if the cable is loose. The server then reports which sizes are offered, and does not apply a different one.

Four consecutive switches on the real glasses, between two stereo modes and one flat mode, each completed in 5.0 to 5.4 seconds with a matching readback. The wearer then repeated the test and confirmed the result.

![The page shown in the glasses in stereo mode. The left half contains a green L and the right half a pink R.](_assets/luma-004-glasses-3d.png)

*Figure 3. A capture of the picture sent to the glasses at 3840×1200. Each letter is drawn for one eye only. Closing one eye should remove one letter, which verifies that the halves reach the correct eyes.*

## 6. The color camera

### Can it run at the same time as tracking?

Six-degree tracking uses two cameras and a motion sensor inside the glasses. The separate color camera is a second USB device. Both are attached to the same internal USB 2 hub, with a shared nominal rate of 480 Mb/s. If the combined traffic disturbed tracking, hand tracking on this device would need a different design. That question was answered with a small C++ program before any of the interface was written.

| Run 3, real glasses | Tracking only, 12 s | Tracking and color camera, 18 s |
|---|---:|---:|
| Successful pose reads | 1442 | 2160 |
| Failed pose reads | 0 | 0 |
| 99th percentile interval between reads | 9.06 ms | 9.82 ms |
| Reads marked unstable | 0% | 0% |
| Color frames | none | 533 (29.6 per second) |
| Missing color sequence numbers | none | 0 |

The median compressed picture was 157 to 190 KB across the two camera runs, or about 5 to 6 MB per second.

This result has a limit. In the first run, tracking became unstable near the end of the camera phase and did not recover. The wearer reported taking the glasses off at times, which can cover the tracking cameras. In the third run, the head was almost still. No run combined the camera with sustained, recorded head movement, so the first run's failure is explained plausibly but not conclusively.

### Ownership of a picture

The library delivers each picture by calling a function with a pointer to a structure. The structure contains the address and size of a JPEG image. The header states that this memory is valid only during the callback. A program that stores the pointer and reads it later will see a different picture, part of one, or an invalid address.

~~~python
def on_color(self, frame, user):
    f = frame.contents
    if not f.data or not 4 <= f.size <= 8 << 20:
        self.counts["missed"] += 1
        return
    self.pictures.put(f.sequence, ct.string_at(f.data, f.size))   # copies now
~~~

`ct.string_at` copies the bytes before the callback returns. The substitute library used in tests overwrites its buffer after every callback, so an implementation that kept the pointer would deliver a block of zeros and fail at once.

### Delivering the newest picture

The camera produces pictures at a fixed rate, and a browser page may consume them more slowly. If every picture were queued, the delay between the camera and the screen would grow for as long as the page was open. For a live view, an old picture has no value once a newer one exists.

Each stage therefore holds at most one waiting picture and replaces it when another arrives. The page requests a picture, receives the newest one it has not shown, and requests the next. A slow page skips pictures and stays current. A test requests three pictures, waits one second, requests a fourth, and requires its sequence number to have advanced by more than 15.

Pictures also travel over their own connections between the worker, the server and the page. A 190 KB picture placed in front of a head position on a shared connection would have to be delivered first.

![The camera panel showing a test pattern, with a three-dimensional model of the glasses below it.](_assets/luma-004-camera.jpg)

*Figure 4. The camera panel with the fake glasses and a generated test pattern. The panel reports what the camera sends and what the page shows as separate numbers.*

The camera opens only when someone presses a button. The server closes it about two seconds after the last page stops displaying it, and the program never writes a picture to disk. On the real glasses, opening took 444 ms in `start`, and closing took 163 ms in `stop`. The longest pose interval during those two calls was 23 ms.

The color camera's timestamp field was 0 in the first and last frames examined, although the header describes it as nanoseconds. The motion sensor's timestamps, by contrast, use the computer's monotonic clock and were within 0.1 ms of the time the callback ran. Relating a color picture to a head position must currently rely on the picture's arrival time, which includes an unknown transfer delay.

## 7. Finding hands in the pictures

### What the detector returns

Hand detection uses MediaPipe Hand Landmarker, a pretrained model published by Google. The model file is 7.8 MB and contains two networks. The first finds the regions of a picture that contain hands. The second places 21 points on each hand: one at the wrist and four along each finger, ending at the fingertip. In video mode, the detector uses the points from one picture to choose where to look in the next, and repeats the full search when it loses a hand.

Each hand is described in two coordinate systems. *Image points* are fractions of the picture's width and height, and they are what the page draws. *World points* are in metres, with their origin at the center of the hand. The second set is an estimate made from a single picture. It describes the shape of a hand and does not say how far the hand is from the camera.

### Choosing where the detector runs

The same model is available as a WebAssembly package for browsers and as a native Python package. The browser version was built first, because it adds one dependency to a page that already receives the pictures. It was too slow on this laptop, so both were timed on the same 30 pictures, with two hands present and other programs keeping all eight processor threads busy.

| Detector, two hands | Picture width | Median (ms) | 90th percentile (ms) |
|---|---:|---:|---:|
| Browser, processor | 960 | 258 | 317 |
| Browser, processor | 640 | 271 | 334 |
| Browser, graphics chip | 960 | 107 | 215 |
| Browser, graphics chip | 640 | 100 | 133 |
| Native, processor | 960 | 64 | 108 |

For one hand, the native version took 32 ms at the median. Reducing the picture's width had little effect in the browser, which suggests that resizing the input was not the main cost. The two packages have different version numbers, 1.4.0 and 1.5.0, and the machine's load varied between runs, so the table supports the choice between them and not a precise ratio.

The native version has a cost of its own. Its Python environment occupies 566 MB, because the package requires OpenCV, NumPy and Matplotlib. It is therefore an optional installation, performed by `setup-hands.sh`, which also compares the model file with a known SHA-256 checksum.

### A local model that contacted a server

Running a model locally does not establish that the program around it is silent. MediaPipe installs `certifi`, a list of certificate authorities used for secure internet connections, which a detector that reads a local file does not need. The native library contains the address `https://play.googleapis.com/log` and message types named `SolutionSessionStart` and `SolutionInvocationReport`.

A system call trace of 15 seconds of detection on the sample photograph confirmed the connection. The process opened an encrypted connection to a Google address and sent about 2 KB, including the connection setup. That is too small to contain a camera picture, and the message names indicate a usage report. The content was encrypted and has not been read. No option to disable the report was found in the Python interface.

The detector now removes its own access to the network before it loads any library:

~~~python
os.unshare(os.CLONE_NEWUSER | os.CLONE_NEWNET)
~~~

This Linux call moves the process into a new network namespace that contains no usable interface. A second trace recorded the same connection attempts, all refused with "Network is unreachable", and the detector still found both hands in every picture. If the system does not permit the call, the detector does not start. One exchange remains possible: the library can still ask the operating system's resolver for the address of Google's server. A test verifies that a process which has made this call cannot connect even to a server on the same computer.

This treatment matches the one given to VITURE's two usage reporting functions in section 1. No camera picture from the real glasses had been given to the detector before the change.

### Keeping a skeleton with its picture

The detector needs tens of milliseconds per picture, and the camera delivers a new one every 33. If the page drew each picture immediately and added the points when they arrived, the points would describe an earlier picture. On a moving hand, the skeleton would appear beside the fingers.

~~~mermaid
flowchart LR
    W["Worker process"] -->|"newest JPEG"| S["Server"]
    S -->|"number, JPEG"| H["Detector process"]
    H -->|"number, hands"| S
    S -->|"number, hands, JPEG in one message"| P["Page"]
    style H fill:#3b2a63,color:#fff
~~~

*Figure 5. While hands are being found, a picture is sent to the page only after its own points are known.*

The server holds each picture until the detector has answered, then sends the picture and its points as one message. The page cannot combine a picture with the wrong points, because it never receives them separately. This choice delays the view by the detection time and limits its rate to the detector's rate. In single one-second samples, the page showed about 20 pictures a second while finding one hand and 14 while finding two. Pictures that arrive while the detector is busy replace one another, as described in section 6.

The detector is a separate process for the same reason as the vendor library: its failure must not end anything else. If it stops, the page reports this and the camera view continues without points. A test supplies a small program that answers six pictures and then exits. It checks that every answer carries the number of the picture it arrived with, and that the failure is reported.

Two details of the native package required care. It writes messages to standard output, which the process also uses for its answers, so the program keeps a private copy of that output and redirects the original to standard error. The package also requires strictly increasing timestamps, so each one is at least a millisecond later than the previous one.

### From points to a pinch

A pinch is the first gesture derived from the points. The program measures the distance between the thumb tip and the index fingertip in world points. A single limit would cause rapid changes when the distance stays near it, because the estimate varies from picture to picture. Two limits avoid this: a pinch begins below 1.8 cm and ends above 3 cm.

~~~python
gap = gaps.get(side)
self.held[side] = gap is not None and gap < (OPEN_CM if self.held[side] else CLOSE_CM)
~~~

A hand that leaves the picture has no distance, so its pinch ends.

The first limits were 2.5 and 4 cm, and they were wrong. In the sample photograph, the right hand is open and foreshortened. Four readings of its estimated distance lay between 2.8 and 3.9 cm, and at least one estimate between those readings fell below 2.5 cm, because the page reported a pinch that was not there. The error did not recur in the later readings with the narrower limits, all on the same photograph. They are a starting value until they have been tested on deliberate pinches in front of the real camera.

## 8. A substitute library that tests the real path

Tests for a hardware program often replace the native library with a Python object. Such a test cannot detect a wrong C type, because no C function is called. Sensor Lab uses a substitute written in C, `bench/fake_glasses.c`, which compiles to a shared library with the same exported names. The worker loads it through the same bindings as the vendor's library.

Its source includes the vendor's headers when they are present. A substitute function whose signature disagrees with the vendor's declaration fails to compile. Where real behavior was measured, the substitute reproduces it: a motion sensor at 1000 Hz, tracking cameras at 25 Hz, an unstable period after starting, and pose reads that wait for 100 ms while brightness changes. That last behavior was added after the measurement in section 4, so the corrected interval calculation now has a permanent test.

The substitute also reproduces faults on request:

~~~sh
FAKE_CRASH=xr_device_provider_get_thread_id ./lab.sh --fake
FAKE_HANG=xr_device_provider_set_duty_cycle ./lab.sh --fake
~~~

There are 15 tests of the worker, the server and the hand detector's process, and one script that drives both pages in Chrome. The substitute has an important limit. It encodes what has already been observed or read, so it cannot reveal a new property of the device. The display mode problem in section 5 passed every test, because the substitute's readback changed immediately.

## 9. Evidence that only the wearer can provide

A return value of 0 from `set_film_mode` means that the library accepted a request to darken the lenses. A matching readback means that the glasses report the new state. Neither shows that the lenses darkened. No sensor available to the program can observe that, so the page asks the wearer a question and stores the answer beside the function's other results.

![The laptop page with the brightness control, a model of the glasses and a list of calls.](_assets/luma-004-bench.jpg)

*Figure 6. The laptop page with fake glasses. The result beside the slider separates the readback, the duration of the call and the interruption to tracking. The question below it records what the wearer saw.*

The three-dimensional scene displays measured values. The model follows the reported head position. Its lens brightness, lens darkness and the number of arcs at its sides represent brightness, tint and volume, and the lenses take two different colors in stereo modes. The hills on the horizon are drawn from motion sensor samples, with acceleration on the left and rotation rate on the right. The sun is fully raised only while the library reports stable tracking.

Two further findings came from observation and not from the tests. The wearer changed the tint with a button on the glasses, and the page continued to show the old value. The library had reported the change through its state callback, and the server had ignored it because the units were uncertain. The callback reports a level and the getter reports a fraction, so the server now converts between them. The second finding concerned type. The page's serif typeface has very thin strokes, and in a capture of the glasses view "3840" was readable only as "38 10". Text in the glasses now uses a typeface with strokes of even weight.

## 10. What remains uncertain

- **Camera use during movement.** Tracking and the color camera have run together for 18 seconds with a nearly still head. A longer recording with deliberate movement would settle the question left by the first run.
- **Functions for other models.** Four of the 21 were called on the Ultra, and all four returned −4, "not supported". The other 17 have only been called on the substitute.
- **Hands seen by the real camera.** The detector found both hands in a sample photograph moved across the frame. Its accuracy on the wearer's own hands, at arm's length, in motion and in ordinary room light, is unknown. The pinch limits and the left and right labels need the same check.
- **The mechanism of the pauses.** The measurements show that pose reads do not complete during certain calls. They do not show whether the library, the USB protocol or the firmware imposes the order.
- **Picture rate on the page.** The camera delivers 30 pictures a second. In tests on a heavily loaded machine, the page displayed 10 to 15. Replacing `createImageBitmap` with Chrome's `ImageDecoder` reduced the median decoding time from 30 to 13 ms. The wearer judged the real picture smooth enough to continue, but its rate was not recorded.
- **Processor use.** The worker, which includes the vendor's tracking code, used about one and a half to two processor cores in two samples. The hand detector competes with it. The effect of detection on tracking has not been measured on the real glasses.

## 11. Running and extending it

The program lives in `sensor-lab/` in the project repository. This report describes commit `1d226fa`.

~~~sh
cd /home/manuel/code/wesen/2026-12-17--luma-linux/sensor-lab
./lab.sh --fake      # no hardware
./lab.sh             # real glasses
./glasses.sh         # the page inside the glasses, from a second terminal
./setup-hands.sh     # once, to install the hand detector
pnpm test
~~~

Real glasses need write access to two USB devices, `35ca:1104` for tracking and `0c45:636b` for the color camera. A udev rule tagging both with `uaccess` grants it to the person logged in at the computer and survives reconnection. A permission set directly on the device file is lost when the glasses are unplugged.

| File | Responsibility |
|---|---|
| `bench/sdk_table.py` | One entry per library function |
| `bench/worker.py` | Bindings, pose loop, callbacks, camera copies |
| `bench/server.py` | Supervision, validation, display changes, the record |
| `bench/hands.py` | The hand detector's process and the pinch rule |
| `bench/fake_glasses.c` | The substitute library |
| `bench/test_bench.py`, `smoke.mjs` | Tests of the processes and of both pages |
| `ui/lab.tsx`, `ui/stage.ts`, `ui/twin.ts` | The laptop page and its scene |
| `ui/camera.worker.ts` | Decoding pictures and drawing hands over them |
| `ui/view.ts` | The page shown in the glasses |

The next step is to try the hand detector on the real camera and adjust the pinch limits. After that, hands can be placed in the room. The points drawn today are positions in an image. Placing a fingertip in the room additionally requires the camera's lens parameters, its position relative to the tracked head, and a measurement of distance. Those are separate experiments, and the missing color timestamp will affect all of them.

## Working rules

- Record the return value, the readback, the interruption and the wearer's answer as separate facts. Each of them was wrong or incomplete on its own at least once during this project.
- When a measurement of a delay returns zero, check whether the delay can prevent the measurement from completing.
- Treat a display mode change as finished only when the glasses offer the size, the desktop sends it and the readback agrees.
- Add each newly measured behavior of the device to the substitute library, together with the test that depends on it.
- Trace the system calls of a third-party library before stating that it works offline.

## Related notes

- [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]]
- [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]]
- [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]]
