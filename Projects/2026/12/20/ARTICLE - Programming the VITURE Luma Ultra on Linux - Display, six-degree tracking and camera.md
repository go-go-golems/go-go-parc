---
title: Programming the VITURE Luma Ultra on Linux
aliases: [Luma Ultra on Linux, VITURE SDK on Linux, Luma Ultra 6DoF]
type: article
created: 2026-12-20
date: 2026-12-20
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
tickets: [LUMA-001, LUMA-002, LUMA-003, LUMA-004, LUMA-005]
tags: [article, viture, linux, tracking, stereo, usb, camera, webgl]
status: active
---

# Programming the VITURE Luma Ultra on Linux

Connect a pair of VITURE Luma Ultra glasses to a Linux laptop with one USB-C cable, and within a second the kernel log reports three USB devices and the graphics driver reports a monitor:

~~~text
usb 3-4.1: Product: VITURE Luma Ultra XR GLASSES        35ca:1104
usb 3-4.2: Found UVC 1.00 device USB 2.0 Camera         0c45:636b
usb 3-4.3: Product: VITURE Microphone                    35ca:1102
card1-DP-3: connected, EDID names VITURE, 3840x1200 offered
~~~

None of them is "the glasses" in a form a program can use directly. The first is a USB device that only VITURE's library understands, and through it come head position, buttons and settings. The second is an ordinary webcam. The third is a microphone with a few HID interfaces. The last is a monitor. A program that draws a world fixed in the room has to combine the first and the last. A program that sees the wearer's hands has to add the second.

This article explains how each of these parts works, how to program it from Linux, and what we measured over five projects with one pair of glasses. It is written for a programmer who knows some graphics and has not worked with head-mounted displays. Every number in it was measured on this hardware unless the text says it comes from a vendor document.

> [!summary]
> - The glasses are a monitor with two halves, one per eye, plus USB devices. Depth comes only from drawing two different pictures side by side.
> - Six-degree tracking runs on the laptop, inside VITURE's library, from two cameras and a motion sensor in the glasses. A program asks for the pose whenever it needs one, with a prediction time.
> - Changing the display mode needs both the glasses and the desktop to change. Several settings stop tracking for about a tenth of a second while they change.
> - The color camera is a standard webcam that also works through VITURE's library. It delivers 1920×1080 at 30 frames a second alongside tracking, which is enough for hand detection on the laptop.

## 1. What is inside the cable

### A display with two halves

To Linux, the glasses are an external monitor on a DisplayPort output carried over USB-C. Each eye sees one panel of 1920×1200 pixels. In the *2D* modes both eyes receive the same 1920-pixel picture. In the *3D* modes the monitor is 3840 pixels wide, and the left half goes to the left eye. The video signal carries no other marker. A web page covering the monitor produces depth by drawing two pictures next to each other. This arrangement is called *side by side*, or SBS.

| Mode code | Picture | Refresh |
|---|---|---|
| `0x41`, `0x43`, `0x44` | 2D, 1920×1200 | 60, 90, 120 Hz |
| `0x42`, `0x45` | 3D, 3840×1200 | 60, 90 Hz |
| `0x31`, `0x33`, `0x34` | 2D, 1920×1080 | 60, 90, 120 Hz |
| `0x32`, `0x35` | 3D, 3840×1080 | 60, 90 Hz |

The display adds light to the room. It cannot remove any. A black pixel is therefore transparent, and a bright pixel covers what lies behind it. The lenses also contain an electronically darkened layer, which the SDK calls the *film*, so the room can be dimmed behind the picture.

The display output's name depends on the USB-C port. The same glasses appeared as DP-2 on one port and DP-3 on another. A script should find the output by reading the monitor's identification data, the EDID, which contains the word VITURE:

~~~sh
for edid in /sys/class/drm/card*-*/edid; do
    grep -aq VITURE "$edid" && connector=$(dirname "$edid") && break
done
output=$(basename "$connector" | cut -d- -f2-)        # for example DP-3
grep -x 3840x1200 "$connector/modes" && xrandr --output "$output" --mode 3840x1200 --rate 90 --right-of eDP-1
~~~

This is the core of `viture-web3d/layout.sh` in the project repository.

### Three USB devices behind one hub

The three USB devices share an internal hub in the glasses, at USB 2 speed, 480 Mb/s.

- **35ca:1104, the glasses.** Tracking, buttons, brightness, volume, tint and display mode all pass through this device. VITURE's library opens it directly.
- **0c45:636b, the color camera.** The kernel recognizes it as a UVC 1.00 device, the standard USB video class. It sits between the lenses and points forward.
- **35ca:1102, the microphone.** It also has HID interfaces. The kernel rejects one of them with "unbalanced collection at end of report description", which does no harm. We did not test audio.

A normal user cannot open the first two devices. A udev rule tagging them with `uaccess` gives access to whoever is logged in at the computer, and it survives reconnection. A permission set with `setfacl` on the device file is lost when the glasses are unplugged.

~~~text
# /etc/udev/rules.d/70-viture.rules
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="35ca", ATTR{idProduct}=="1104", TAG+="uaccess"
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="0c45", ATTR{idProduct}=="636b", TAG+="uaccess"
~~~

## 2. The SDK

### What VITURE provides

VITURE distributes a Linux SDK, version 2.4.3 in this work, after a registration form on its developer site. It is licensed, not open source, so the project keeps it in an ignored folder and does not publish it. The x86-64 folder contains:

| File | Purpose |
|---|---|
| `libglasses.so` | The public C interface |
| `libcarina_vio.so`, 55 MB | The tracking computation. *Carina* is VITURE's internal name for the Ultra. |
| OpenCV 4.2 libraries | Used by the tracking computation |
| `include/*.h` | Declarations, with useful comments |

The tracking library loads its OpenCV dependencies by name, so the process must start with `LD_LIBRARY_PATH` pointing at that folder.

### Sixty-nine functions

The library exports 69 functions. They fall into four groups:

- **Lifecycle:** `xr_device_provider_create`, `initialize`, `start`, `stop`, `shutdown`, `destroy`, and the same for the camera provider.
- **Reading and setting:** brightness and volume (levels 0 to 8 on this unit), duty cycle, film, display mode, firmware version, a hash of the serial number, and camera exposure.
- **Tracking:** `get_gl_pose_carina`, `reset_origin_carina`, `reset_pose_carina`, and callbacks for pose, inertial samples, display refresh and tracking camera images.
- **Other models and usage reporting:** 21 functions are written for other VITURE models. The four we tried on the Ultra returned −4, "not supported". Two functions send usage statistics to VITURE. Our programs never call those two.

Most functions return an integer. For a setter, 0 is success and a negative number is one of ten error codes. For a getter such as `get_brightness_level`, the same integer is the answer. A binding has to know which meaning applies to which function.

### A minimal program

The following Python program reads one second of head pose. It uses only the standard library. The comments mark the three mistakes that each cost time in this project.

~~~python
import ctypes as ct, time

lib = ct.CDLL("sdk/x86_64/libglasses.so")          # run with LD_LIBRARY_PATH=sdk/x86_64
lib.xr_device_provider_create.restype = ct.c_void_p  # 1. a handle is a pointer, not an int
lib.xr_device_provider_create.argtypes = [ct.c_int]
lib.xr_device_provider_initialize.argtypes = [ct.c_void_p, ct.c_char_p, ct.c_char_p]
lib.xr_device_provider_set_dof_type_carina.argtypes = [ct.c_void_p, ct.c_int]
lib.xr_device_provider_get_gl_pose_carina.argtypes = [ct.c_void_p, ct.POINTER(ct.c_float), ct.c_double, ct.POINTER(ct.c_int)]
for name in ("start", "stop", "shutdown", "destroy"):
    getattr(lib, "xr_device_provider_" + name).argtypes = [ct.c_void_p]

handle = lib.xr_device_provider_create(0x1104)                # on Android it also takes a file descriptor
lib.xr_device_provider_set_dof_type_carina(handle, 1)        # after create, before initialize
lib.xr_device_provider_initialize(handle, None, None)
lib.xr_device_provider_start(handle)
pose, status = (ct.c_float * 7)(), ct.c_int(1)
for _ in range(120):
    # 2. the prediction is in seconds: 0.016, not 16 and not 16,000,000
    if lib.xr_device_provider_get_gl_pose_carina(handle, pose, 0.016, ct.byref(status)) == 0:
        x, y, z, qw, qx, qy, qz = pose                       # 3. the quaternion starts with w
        print(f"{'stable' if status.value == 0 else 'settling'} {x:+.3f} {y:+.3f} {z:+.3f}")
    time.sleep(1 / 120)
for name in ("stop", "shutdown", "destroy"):
    getattr(lib, "xr_device_provider_" + name)(handle)
~~~

Three.js orders a quaternion as x, y, z, w. Passing the SDK's array unchanged gives a rotation of half a turn about X, and its length is still exactly 1, so a check for valid numbers does not catch it.

### Programs that do not crash with the library

A fault inside a native library ends the process that loaded it. Only one process can hold the glasses at a time. The project's tools therefore load the SDK in one small process and keep everything else in another. The browser receives poses over a WebSocket.

~~~mermaid
flowchart LR
    G["Glasses"] -->|USB| L["libglasses.so in its own process"]
    L -->|"pose 120 times a second"| S["Python server"]
    S -->|"WebSocket :8765"| B["Chrome page"]
    S -->|"HTTP :8000, the page itself"| B
    B -->|"3840 x 1200 picture"| D["DP output"] --> G
    style L fill:#3b2a63,color:#fff
~~~

`viture-web3d/bridge/viture_bridge.py` is the simplest version. `sensor-lab/bench` is the most complete: a table describes all 69 functions, and a fake `libglasses.so` written in C stands in for the hardware in tests. [[PROJECT REPORT - LUMA-004 - Exercising a native SDK from one table - A Technical Deep Dive]] explains it.

A pose message in the browser looks like this:

~~~json
{"type": "pose", "t": 8123.4417, "p": [0.012, -0.004, 0.031], "q": [0.9981, 0.0021, 0.0613, 0.0008], "s": 0}
~~~

## 3. How six-degree tracking works

### From images and accelerations to a pose

*Three degrees of freedom* means orientation only: the program knows where the head points. *Six* adds position: it also knows that the head moved 10 centimetres to the left. Position cannot be measured directly. The glasses contain two cameras for tracking and an inertial measurement unit, an IMU, that measures acceleration and rotation rate. The tracking library performs *visual-inertial odometry*. It follows visual features of the room between camera images, which fixes position, and integrates the IMU between images, which fills the gaps.

| Source | Rate measured | What it gives |
|---|---|---|
| IMU | about 1000 samples a second | Acceleration and rotation rate, `[ax, ay, az, gx, gy, gz]` |
| Tracking cameras | 25 image sets a second, 640×480 | Images for position. The SDK can hand them to a callback. |
| Pose callback | 25 a second, according to the header | A pose for every camera image |
| `get_gl_pose_carina` | any time, polled 120 times a second | The newest pose, moved forward by the prediction time |

The computation runs on the laptop, not in the glasses. It used one and a half to two processor cores in our measurements. A program should poll the pose from a dedicated thread, as VITURE's guide requires, and must not block that thread with other work.

### The coordinate system and the horizon

Poses use the OpenGL convention: X to the right, Y up and Z backward, in metres. The header makes a statement that matters for anything with a horizon: **pitch and roll are referenced to gravity**. Recentering can change the origin and the heading, but never the vertical.

- `reset_origin_carina(handle, pose)` moves the origin and heading to the given pose. Passing the current pose makes the wearer's present position and direction the new zero. Pitch and roll are not affected, whatever quaternion is passed.
- `reset_pose_carina(handle)` restarts the tracking computation. It took 571 ms on this unit and briefly interrupts tracking.

An application can also leave the SDK's origin alone and subtract its own reference, which is what the Reverie port does. It stores the position and the horizontal direction at the moment the wearer presses R, and keeps pitch and roll.

### Starting up and losing track

Tracking is not available immediately. In our measurements the first two polls failed, and then poses arrived with status 1, *unstable*, for 1.5 to 5 seconds. During that time the position jumped by up to 18 centimetres. A program should show the world only after status 0, or accept that it will move.

In one measurement, status 1 returned and did not recover. The wearer had taken the glasses off at times, which can leave the tracking cameras without a usable view of the room. An IMU alone cannot hold a position for long. The safe policy is to stop moving the world while status is 1 and to keep the last stable pose.

### When tracking pauses

Some settings stop the pose stream while they change. We measured the longest interval between two successful polls while each call ran. Normally the interval is 8.3 ms.

| Call | Duration | Longest pause in poses |
|---|---:|---:|
| `set_manual_exposure_carina` | 209 to 268 ms | 209 to 271 ms |
| `set_brightness_level` | 90 to 108 ms | 100 to 112 ms |
| `set_volume_level` | 100 ms | 103 ms |
| `set_duty_cycle` | 1 to 33 ms | 7 to 33 ms |
| `set_film_mode` | 3 to 21 ms | 8 to 25 ms |
| `set_auto_exposure_carina` | under 1 ms | no pause |

A world drawn from these poses stops for six or seven refreshes during a brightness change. An application should change these settings only while the wearer is still.

### Clocks

The IMU timestamps use the computer's monotonic clock and were within 0.1 ms of the time the callback ran. The tracking camera callback has no timestamp at all, although its comment documents one. The color camera's timestamp field, which the header describes as nanoseconds, was 0 in the frames we checked. Relating a color picture to a head pose must therefore use the time it arrived.

## 4. Drawing for the glasses

### The projection is fixed by the glass

VITURE specifies a 52-degree diagonal field of view. For one eye's 1920×1200 picture this gives a view 45 degrees wide and 29 degrees tall, and a focal length of 2321 pixels. One degree of head rotation moves the room by 40.5 pixels across the glass, and the drawn world must move by the same amount. A program may not choose a wider view or let the user zoom, or the world will swim when the head turns.

### Depth

Each eye's camera sits half the pupil distance to the side, 31.5 mm for a typical 63 mm. The project places zero disparity at 4 metres by shifting the projection, and keeps the cameras parallel. A point at distance `z` then appears shifted by `2321 × 0.0315 × (1/z − 1/4)` pixels in each eye: 54.8 pixels toward the nose at 1 metre, none at 4 metres, and 18.3 pixels outward at infinity. A browser test that draws a ball at known distances measured 27.4, 9.2, 0.0 and −8.5 pixels at half size against 27.4, 9.1, 0.0 and −8.5 expected.

The optics of the glasses and of the wearer's eyes add their own offsets. The project stores a per-wearer shift of the two pictures, a depth scale and the pupil distance in the browser, and all applications served from the same address share them. Why a target can look closer at infinity, and how to measure this, is the subject of [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]] and [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]].

### Changing the display mode takes two parties

`set_display_mode(0x45)` returns 0 at once, and `get_display_mode()` keeps returning the old mode. The glasses have changed: their EDID now offers 3840×1200. But the desktop still sends 1920×1200, and the library reports the mode of the signal it receives. Only after `xrandr` switches the output does the readback show `0x45`. A complete switch took 5.0 to 5.4 seconds. Sending another mode command before the first had completed returned −3, a failed USB transfer.

~~~text
set_display_mode(0x45)  ->  0
wait until /sys/class/drm/<output>/modes contains 3840x1200
xrandr --output <output> --mode 3840x1200 --rate 90
get_display_mode()      ->  0x45
~~~

The SDK's display refresh callback fired 60.3 times a second at 60 Hz and 90.4 at 90 Hz, and not at all while the glasses received no picture.

### Keeping up with the head

A world that lags behind the head appears to be dragged along with it. At 100 degrees a second, an ordinary glance, a picture shown one refresh late at 60 Hz is 68 pixels off. The laptop used here has integrated Intel graphics. Drawing the detailed world of Reverie for both eyes at full size took 23 to 29 ms, which exceeds a 16.7 ms refresh.

The Reverie port separates drawing from showing. It draws the world for each eye into a texture, an eye per refresh, about 30 times a second. At every refresh it shows the newest finished pair, rotated to the newest head orientation. For a pure rotation the correction is one 3×3 matrix per eye and one texture read per pixel. It took about 1 ms for both eyes. Rotation is the larger part of head motion. Position is corrected only when the world is drawn again.

![Above, drawn for this direction. Below, drawn for a direction 2.3 degrees away and rotated afterwards. The mean difference is 3.8 of 255 levels, against 39.6 without rotation.](_assets/luma-article-late-rotation.jpg)

With simulated head motion at 3840×1200, the page showed 52 to 60 refreshes a second and redrew the world 24 to 30 times a second at 60 to 90 percent of full size. These numbers were measured without the tracking process running, which takes processor time of its own.

![What the glasses receive from the Reverie port in The Blue Hour](_assets/luma-article-blue-hour.jpg)

Because black is transparent, a world can also leave out its sky. The following picture shows the same marsh with everything beyond 18 metres faded to black. On the glasses the plants and the rock then stand in the real room.

![The same scene with the room let through](_assets/luma-article-room.jpg)

## 5. The camera

### Two ways to read it

The color camera can be read through VITURE's camera provider or, since it is a UVC device, through the kernel's video interface. The SDK's way is what we measured. It delivers MJPEG frames to a callback:

~~~c
typedef struct {
    uint8_t *data; uint32_t size, width, height;
    XRCameraFormat format;          /* only MJPEG */
    uint64_t timestamp;             /* nanoseconds, but 0 in practice here */
    uint32_t sequence;
} XRCameraFrame;
typedef void (*XRCameraFrameCallback)(const XRCameraFrame *frame, void *user_data);
~~~

The comment states that `data` is valid only during the callback. A program must copy it before returning. The project's fake library overwrites its buffer after every callback, so a program that keeps the pointer fails its tests at once.

Opening the camera took 444 ms and closing it 163 ms. It delivered 1920×1080 at 29.6 frames a second, with a median frame of 157 to 190 KB, or 5 to 6 MB a second. We have not yet read the camera through the kernel's interface. The UVC classification suggests that `ffmpeg`, OpenCV or a browser's `getUserMedia` could read it without VITURE's library, but this is untested.

### Camera and tracking together

All three USB devices share one 480 Mb/s hub, so heavy camera traffic could plausibly disturb tracking. In an 18-second test with the camera running and the head nearly still, there were 2160 successful polls, none failed, 99 percent of intervals were under 9.8 ms, and no camera frame was missing by sequence number. A test with deliberate fast movement and the camera running remains to be done.

### Finding hands

Google's MediaPipe Hand Landmarker finds hands in a picture and returns 21 points for each: the wrist and four points along each finger. Each point comes in picture coordinates and in metres relative to the hand's center. The model is 7.8 MB. The project runs it in a separate process on the laptop.

| Detector | Two hands, 960 px wide | One hand |
|---|---:|---:|
| Browser, processor | 258 ms | |
| Browser, graphics chip | 107 ms | |
| Native Python package | 64 ms | 32 ms |

The native package opened a connection to `play.googleapis.com` while it worked and sent about 2 KB, apparently a usage report. The detector process now removes its own network access before loading the library:

~~~python
os.unshare(os.CLONE_NEWUSER | os.CLONE_NEWNET)      # no network interface left in this process
~~~

The Sensor Lab draws the points over the camera picture and reports a pinch when thumb tip and index fingertip come closer than 1.8 cm, until they separate by 3 cm. It has been tested on a photograph and not yet on the wearer's own hands. Placing a fingertip in the room additionally needs the camera's lens parameters, its position relative to the tracked head, and the hand's distance.

![The Sensor Lab's camera view with fake glasses](../19/_assets/luma-004-camera.jpg)

## 6. What the project built

| Folder | What it is |
|---|---|
| `viture-web3d/` | The pose bridge, a stereo Three.js demo, the shared stereo code `web/xr.js`, and Starfall, a head-aimed arcade game |
| `sensor-lab/` | A bench that calls every SDK function, shows the camera, finds hands and checks results with the wearer |
| `reverie/` | A procedural world with animals, ported to two eyes with late rotation, a menu and a laptop remote |

Each starts with one script: `viture-web3d/show.sh`, `sensor-lab/lab.sh` and `reverie/luma.sh`. All three use ports 8000 and 8765 and the Chrome profile `viture-web3d/.chrome`, so they share the wearer's alignment and cannot run at the same time.

![The menu of the Reverie port in both eyes](_assets/luma-article-menu.jpg)

## 7. Open questions

- **How accurate is the tracking?** We measured rates, gaps and stability, not the error of a known movement.
- **Does the camera disturb tracking during fast movement?**
- **What is the delay from a head movement to light?** Measuring it needs a camera filming the glasses.
- **Does reading the camera through the kernel's video interface work while the SDK holds the glasses?**
- **How does the Reverie port perform with tracking running on the same processor?**

## Working rules

- Find the display by its EDID and the USB device by vendor and product number. Names and bus numbers change.
- Pass prediction times in seconds, reorder the quaternion, and declare every native return type.
- Treat a display mode change as finished only when the glasses offer the size, the desktop sends it, and the readback agrees.
- Show the world only while status is 0, and do not change brightness, volume or exposure while the wearer moves.
- Draw with the glass's own projection, never a wider one, and correct the picture for the newest head rotation just before it is shown.
- Copy camera frames inside the callback.
- Trace the network traffic of any third-party library before calling a program offline.

## Related notes

- [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]]
- [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]]
- [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]]
- [[PROJECT REPORT - LUMA-004 - Exercising a native SDK from one table - A Technical Deep Dive]]
