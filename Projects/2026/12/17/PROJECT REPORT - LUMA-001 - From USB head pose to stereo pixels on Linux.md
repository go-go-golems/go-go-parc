---
title: From USB head pose to stereo pixels on Linux
aliases: [LUMA-001 report, VITURE Luma Ultra on Linux]
type: project-report
created: 2026-12-17
date: 2026-12-17
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: main
tickets: [LUMA-001]
tags: [project, viture, linux, threejs, tracking, stereo]
status: active
---

# From USB head pose to stereo pixels on Linux

A point sits two metres directly in front of the wearer of a VITURE Luma Ultra. In a 1920-pixel-wide view its horizontal coordinate is 960. When we ask the glasses to show a separate image to each eye, where should we draw the point? The answer for this project is approximately 978 in the left image and 942 in the right. Those coordinates are local to each eye. The second point occupies column 2862 of the desktop window. A head turn changes both coordinates even if the point stays fixed in the room.

Getting those numbers onto the two displays required a Python process, a native tracking library, a browser, and coordination with the Linux display server. An early hardware test produced a particularly useful failure. The library accepted a stereo command and returned the old mode. Linux advertised a new 3840-pixel timing but continued to scan out a 1920-pixel image. Chrome correctly filled the old rectangle. A program that treated any one of these observations as a description of the whole system would have drawn the wrong picture.

> [!summary]
> The attached Ultra produced a continuous stream of real poses. In one sample of 120 messages, the device marked all 120 stable. A separate display test established a 3840×1200 Chrome window on DP-2. A numerical test of the installed Three.js cameras establishes which pixels should differ between eyes. Each measurement answers a different question.

This report describes the Linux experiment on 17 December 2026 in `/home/manuel/code/wesen/2026-12-17--luma-linux`. It follows the supplied Web 3D scene through the working host integration. The final section develops the design for a second, head-controlled game. At the time of this experiment that game was a proposed application. The measured results here concern the original scene, native bridge and display.

## What a head-tracked display has to compute

A pose is the position and orientation of an object relative to a coordinate system. Position has three components, measured here in metres. Orientation has three independent degrees of freedom, even when represented with four numbers. Tracking just orientation is called 3DoF. Tracking position as well gives 6DoF. A user who turns left exercises both systems. A user who keeps looking straight ahead and moves ten centimetres sideways distinguishes them.

Use a coordinate system whose positive X points right, positive Y points up and negative Z points forward. Place a point at (0, 0, −2). With the head at the origin looking forward, the point is centered. Move the head to (0.1, 0, 0) without rotating it. The point is now at (−0.1, 0, −2) in head coordinates. Its horizontal angle has changed by approximately 2.86 degrees. An object at four metres changes by only 1.43 degrees under the same motion. This depth-dependent change in apparent direction is motion parallax.

A renderer needs the inverse of the head transform to compute the new view. Let p be the measured head position, R the rotation from head coordinates to world coordinates and X a point in the world. First subtract p, then rotate into head coordinates.

```text
head coordinates = transpose(R) × (X − p)
world coordinates = R × head coordinates + p
```

The transpose works because R is a rotation. Three.js performs the inversion when it constructs the view matrix. The application therefore assigns the measured pose directly to the camera. Inverting the pose first in JavaScript would invert it twice. A quick diagnostic is to move right while watching a stationary point. It should move left within the field of view.

The scene includes a second kind of object. A reticle should stay in the center of the wearer's view. Giving it a fixed transform relative to the camera makes its world transform change with the head. The view transform then cancels that movement. The distinction between objects attached to the scene and objects attached to the camera determines which information remains visible as the wearer looks around.

## Two connections through one physical cable

The term side-by-side (SBS) means that the host transmits one wide image whose left half goes to the left eye and whose right half goes to the right eye. This requires the application and the display to agree on the split.

The glasses expose a display to the graphics system and a USB device to the tracking application. The graphics driver can read a list of supported video timings even when the user lacks permission to open the tracking device. Conversely, a process can read poses while the display has no active desktop area. We observed both kinds of state independently.

The diagram separates data that describes movement from pixels generated using that data. The HTTP request loads executable code and assets once per navigation. Pose messages continue for the duration of a connection.

```mermaid
flowchart TD
  subgraph Headset
    S[Tracking sensors]
    E[Left and right displays]
  end
  subgraph Linux
    S -->|USB 35ca 1104| N[libglasses and Carina VIO]
    N -->|Seven floats and status| P[Python polling worker]
    P --> A[asyncio WebSocket server]
    H[Loopback HTTP server] -->|HTML and Three.js| B[Chrome]
    A -->|Current pose| B
    B -->|Recenter and display requests| A
    A -->|SDK calls| N
    B -->|WebGL canvas| X[X11 and i3]
    X -->|DP-2| E
  end
  style P fill:#cee6fa,color:#112233
  style X fill:#fce5b8,color:#112233
```

The host's USB enumeration identified the control device as 35ca:1104. The same vendor exposed a microphone at 35ca:1102. Both VITURE hidraw entries described that microphone. Selecting the first matching vendor string in the HID list would have selected a different device. In `find_glasses_pids` the bridge reads idVendor and idProduct from the same sysfs directory, filters for the supported Ultra product IDs, then asks the loaded SDK to validate the product ID.

The Linux device file for this session was /dev/bus/usb/003/017. Enumeration worked before the file was writable. The owner and group were root and the mode was 0664. After the user granted an access control list entry, getfacl reported `user:manuel:rw-` with a read/write mask. That observation explains why a normal user could subsequently start the native provider. The numbers 003 and 017 identify an enumeration instance. A new connection can receive a different address. The vendor and product identify what to search for after reconnecting.

On the video side, the monitor's Extended Display Identification Data, or EDID, contained VITURE. It identified DP-2 as the intended output. Initially xrandr showed the word connected for DP-2 but only one active monitor. A connected output has a physical sink. An active output also has an assigned video timing and desktop rectangle. With the internal eDP-1 occupying 2880×1920 at the origin, the following command put the external output immediately to its right.

```sh
xrandr --output DP-2 --mode 1920x1200 --rate 60 --right-of eDP-1
xrandr --listmonitors
```

The resulting rectangle began at (2880, 0). Its last column was 4799. These are desktop coordinates. A full-screen WebGL canvas on that output still starts at its own local column zero. Adding 2880 to an eye's viewport would apply the desktop offset a second time.

## Establishing a browser baseline

The downloaded ZIP contained a static HTML page, a Python bridge, a requirements file and a README. The separately downloaded HTML and the page inside the ZIP had identical SHA-256 digests. Keeping one page eliminated a possible source of misleading results when editing one copy and running the other. Commit 5040b6a preserves the imported starter.

The starter used a browser import map to associate the module name three with an external URL. The local installation uses pnpm to resolve exactly version 0.187.0. Its postinstall step copies three.module.js and three.core.js to web/three. The second file matters because the first imports it. The served directory contains only the assets the browser needs. Native libraries and the separate Chrome profile remain outside that directory.

There are two independent simulation options. The in-page simulator computes a pose on the browser's animation clock and accepts keyboard and pointer input. The Python simulator implements the same methods as the native source. It exercises the server, WebSocket handshake, command routing, JSON serialization and reconnect behavior. The difference determines which fault a successful test can exclude.

| Experiment | Computation exercised | What remains unknown |
|---|---|---|
| Browser simulator | Input handling, scene and cameras | Server operation and device state |
| Python simulator | Network protocol, browser integration and command replies | SDK loading, permissions and physical motion |
| Native 3DoF | Provider initialization, orientation and recenter | Visual tracking quality and displacement |
| Native 6DoF | Position, orientation and reported stability | Absolute accuracy and end-to-end latency |
| Physical stereo output | Desktop mode and window geometry | Eye order, optical alignment and wearer comfort |

The original simulation selected stereo automatically. On a display still in 2D this showed two views next to one another. The implementation now starts the simulator in 2D and leaves the hardware mode unchanged unless asked. Entering fullscreen changes presentation without forcing a stereo projection. A display request and a request to hide browser controls are distinct operations.

## Loading a native tracking implementation

The x86_64 Linux download contains the SDK headers, libglasses.so, libcarina_vio.so, libusb and OpenCV 4.2 libraries. The version macros in include/viture_version.h identify 2.4.3. The loader must be able to resolve both the main library and dependencies requested later by the tracking implementation. VIO stands for visual-inertial odometry. It estimates motion using visual observations and inertial measurements. Its dependencies enter the process even though the JavaScript application consumes only the resulting pose.

Opening a shared object by absolute path determines which object to open. Dependencies of that object may be recorded as library names without absolute paths. The launcher sets LD_LIBRARY_PATH to the SDK architecture directory before starting Python. A direct ctypes probe loaded both libcarina_vio.so and libglasses.so under that configuration. The native libraries stay in the ignored sdk directory. They do not need to be installed globally or published with the source.

Python's ctypes interface requires a declaration for each called function. A native handle is an opaque pointer. If a function returning it were interpreted as returning a C int, a 64-bit address could be truncated. The same issue arises for arguments whose machine representation differs from the default conversion. The real signatures in `bind_sdk` use a void pointer for the handle, a pointer to float for the pose, a double for prediction and a pointer to int for status.

The following abbreviated declarations show where each result is returned. The handle is a function result. The pose and status occupy caller-supplied storage. The integer returned from the pose function describes the success of the call itself.

```c
XRDeviceProviderHandle xr_device_provider_create(int product_id);

int xr_device_provider_get_gl_pose_carina(
    XRDeviceProviderHandle handle,
    float *pose,
    double predict_time,
    int *pose_status);
```

The supplied header viture_device_carina.h describes the third argument as “Prediction time in seconds, 0 for current pose data”. The original Python code multiplied a millisecond argument by one million to obtain nanoseconds. The function still received a valid double. Its value for a 16 ms prediction would have been 16,000,000 instead of 0.016. The declaration alone cannot encode the time unit. This is why the mock test records the numeric arguments to both the ordinary poll and the recenter read.

## From a handle to the first valid pose

Creating the provider establishes which device family implements the calls. The bridge checks that the returned type is Carina, the family used by this Ultra. It selects tracking dimensionality after creation and before initialization. The Linux call to initialize receives two null arguments after the handle. Start begins processing. Calling the getter immediately may still fail because a sample has yet to become available.

```mermaid
sequenceDiagram
  participant M as Python owner
  participant N as Native provider
  participant W as Polling worker
  participant B as Browser
  M->>N: create product 0x1104
  M->>N: verify Carina and select 3DoF or 6DoF
  M->>N: initialize and start
  loop While service is active
    M->>W: schedule one poll
    W->>N: get GL pose with prediction in seconds
    N-->>W: return code, seven floats, status
    W-->>M: copied values or no sample
    M-->>B: publish successful samples
  end
  M->>W: finish outstanding work
  M->>N: stop, shutdown, destroy
```

During the first rotation-only run two initial calls failed. Later intervals showed 120 successful reads and zero failures. A failed call leaves no usable sample for that period. A successful call with status 1 has a different meaning. The SDK has supplied values but considers tracking unstable. The initial 6DoF window contained 120 distinct quaternions and no stable samples. Counting different numbers in the output would have classified it incorrectly.

The starting point for a stable consumer is therefore a decision with three branches. This pseudocode specifies a policy for interactive use. The starter displays a warning and continues drawing, which is appropriate for diagnosis.

```text
if the native call failed
    publish no pose for this poll
else if the device says unstable
    show tracking state and suspend precision-dependent interactions
else
    use the current pose and resume eligible interactions
```

A second failure can arise when the browser receives no new messages. The last message can still contain status zero. A receiver needs both the status of the last sample and its age measured locally. The demo uses the time of receipt to detect silence. That clock is useful even though the sender and receiver do not share a time origin.

## Scheduling and lifetime

The public [VITURE SDK guide](https://www.viture.com/developer/glasses-sdk/glasses) requires pose polling on a dedicated background thread. The original bridge called the native getter inside its asyncio stream coroutine. That coroutine runs on the same thread as WebSocket handlers. A slow read would delay work on all clients. Moving the getter into a one-worker executor satisfies the native threading requirement and leaves the event loop available while it awaits the result.

A recenter command needs a second pose read. It samples the current pose with zero prediction and passes the resulting seven values to reset_origin_carina. The SDK resets position and heading while keeping pitch and roll referenced to gravity. Sending this read to the same worker ensures it cannot overlap a poll. The native source also has a lock because operations such as reading display mode still execute outside the polling worker.

There is a limit to the concurrency improvement. If the event loop executes a synchronous display call that waits on that lock, the event loop can still block. The worker arrangement guarantees a single polling thread. It does not turn every native operation into asynchronous I/O. A useful next measurement would timestamp display changes and message gaps before moving more work off the event loop.

The scheduler advances a target time by 1/120 second on each iteration. A loop which sleeps for a full period after each read accumulates the duration of the read on every iteration. With an illustrative two-millisecond read, that implementation takes 10.33 ms per sample, or about 97 samples per second. Advancing a target time allows the same read to consume part of the 8.33 ms period.

```text
deadline = monotonic_time()
while running
    result = await worker.poll()
    if result exists
        broadcast a copy to connected clients
    deadline += period
    sleep until deadline if it is still in the future
    resynchronize after a prolonged delay
```

Only one read is outstanding because the coroutine awaits it before scheduling another. A broadcast does not wait for each browser to draw the frame. With a slow consumer, WebSocket data can still accumulate. The browser replaces its current pose when it processes each message. This limits retained application history but cannot remove bytes already queued in the transport. Measuring resumed motion after a stalled tab would test that remaining risk.

Shutdown has a similar distinction. Cancelling an awaitable cannot terminate a native call already executing on another thread. The service first ends the stream and exits the executor context. That exit waits for outstanding work. Only then does the owner close the handle, stopping a started provider, shutting it down and destroying it. Reversing this order risks a read using released native state.

## The message the browser actually receives

The Python process listens on 127.0.0.1. Its HTTP server supplies the page on port 8000. A second listener on port 8765 accepts WebSocket connections from the page's configured origins. The origin check matters because another site open in the same browser could otherwise attempt a connection to the local device service. An origin allowlist checks the browser's declared origin. A local program can choose its own headers. This design assumes a trusted local desktop and does not provide user authentication for a network service.

A connection begins with a hello. The following message was captured from the attached device in the successful 6DoF test. The display mode here is the provider's report at connection time.

```json
{"type":"hello","source":"viture","dof":6,"display_mode":"2d60","rate":120.0,"predict_ms":16.0}
```

The next example is constructed to make the geometry easy to verify. A sample with an identity orientation and a 10 cm shift to the right produces the motion-parallax example from the opening. The value of t illustrates the format. It is not a recorded sensor timestamp.

```json
{"type":"pose","t":42.125,"p":[0.1,0,0],"q":[1,0,0,0],"s":0}
```

The bridge creates t using Python's monotonic clock after the poll. In the browser, performance.now() measures elapsed milliseconds relative to the browser context's time origin. Subtracting these two numbers directly would combine different units and origins. Within the sender's sequence, differences in t estimate emission spacing. Within the receiver's sequence, differences in arrival time estimate delivery spacing. Neither measurement alone establishes how long it took a physical head motion to change the displayed light.

The four components of q represent a unit quaternion. For a rotation through angle θ about a unit axis u, the scalar is cos(θ/2) and the three vector components are u times sin(θ/2). The native pose places the scalar first. Three.js expects it last when calling Quaternion.set. The conversion in applyPose can be checked with the identity sample.

```js
const [x, y, z] = pose.p
const [w, qx, qy, qz] = pose.q
camera.position.set(x, y, z)
camera.quaternion.set(qx, qy, qz, w)
```

Passing the original four numbers straight to set would produce the Three.js quaternion (1, 0, 0, 0). Its scalar component is zero. It represents a half-turn about X. Its length is exactly one, so a normalization test would still pass. An orientation test needs at least one known physical direction in addition to a check of numerical validity.

There is also a sign ambiguity. The quaternions q and −q represent the same rotation. Counting distinct component arrays measures variation in the serialized data. A rotation magnitude between two normalized samples requires the absolute value of their dot product, clamped to one before taking twice the inverse cosine. A physical movement test needs a known motion and a comparison between the measured and expected angles.

## Sampling one second of real motion

A diagnostic client joined the live bridge using the HTTP page's origin. It read the hello, requested recenter and collected 120 pose messages, ignoring command replies in the sample count. At the requested rate this is approximately one second of data. It records a fixed count rather than guaranteeing a one-second wall-clock interval.

| Run | Stable samples | Distinct orientations | Distinct positions | Largest absolute quaternion length error |
|---|---:|---:|---:|---:|
| Native 3DoF before suppressing translation | 120 | 120 | 87 | 5.90 × 10⁻⁷ |
| Native 6DoF during acquisition | 0 | 120 | 88 | 6.49 × 10⁻⁷ |
| Native 6DoF after acquisition | 120 | 120 | 119 | 6.11 × 10⁻⁷ |

The position count in the first row was unexpected. The API writes the same seven-element structure in either mode. A consumer that forwards every element will move the camera in rotation-only mode. The project now explicitly returns (0, 0, 0) for that case. The mock test writes a nonzero position to the buffer so that a regression cannot pass simply because the buffer started at zero.

The other two rows explain why testing only the numeric range of the data is insufficient. During acquisition all the quaternion lengths were close to one. The device still indicated instability for every sample. The later reading establishes that stable tracking was achieved in this session. It provides no distribution of acquisition times across starts. We also observed an unstable interval again after restarting the provider.

The bridge rounds quaternion components to six decimal places. For an exactly normalized input and nearest rounding, each component can move by at most half a unit in the sixth decimal place. The Euclidean length of the resulting four-component error is at most twice that component bound, or 0.000001. The reverse triangle inequality bounds the change in length by the same amount. The observed deviations are consistent with this scale. That arithmetic concerns representation error, not sensor accuracy.

Recenter succeeded in both modes. The reply confirms that the SDK accepted a new reference position and yaw. Testing the geometric effect requires the wearer to hold a reference direction, recenter, turn away and return. The original browser displayed a success toast immediately after sending the command. The revised page waits for a bridge reply when using hardware, keeping immediate feedback for its own simulator.

## Deriving the per-eye projection

The page models a 52-degree diagonal field of view per eye and a four-metre plane of zero disparity. These are parameters inherited from the supplied scene. No optical calibration was performed in this experiment. The following calculations predict the software's output under those assumptions.

The field of view supplied to PerspectiveCamera is vertical. Let a be image width divided by height, v the vertical field angle and d the diagonal field angle. In a projection plane a unit distance from the eye, the half-height is tan(v/2) and the half-width is a times that quantity. Applying the Pythagorean theorem to the half-diagonal gives

```text
tan(d/2) = sqrt(1 + a²) × tan(v/2)
v = 2 × atan(tan(d/2) / sqrt(1 + a²))
```

For 1920×1200 the aspect ratio is 1.6. The result is 28.9871 degrees vertically. A stereo signal carries two such images horizontally, so its full aspect ratio is 3.2. Using 3.2 in the calculation would treat each eye as if it saw the whole desktop. The page divides the width by two before calculating its camera aspect, and sets StereoCamera.aspect to one to avoid a second division.

A horizontal distance of one metre in the plane one metre ahead projects to f pixels, where f equals 600 divided by tan(v/2). Here f is about 2321 pixels. Our earlier 10 cm head translation therefore shifts the two-metre point left by about 116 pixels. At four metres it shifts by about 58. A rendering test can reproduce those displacements without a USB device.

### Why each eye has a different center

Let b be the distance between the eyes, set to 0.063 m in the starter. The left eye is b/2 to the left of the head center. A point on the head's forward axis, at positive distance z, therefore lies b/2 to the right relative to the left eye. In a symmetric projection its displacement would be f times b/(2z). We want the two eye images to coincide at the focus distance F. Subtract the same displacement evaluated at F from the left image and apply the opposite correction to the right image.

```text
offset(z) = f × (b/2) × (1/z − 1/F)
left local x  = 960 + offset(z)
right local x = 960 − offset(z)
right canvas x = 1920 + right local x
```

This is an off-axis projection. The two eyes look in parallel directions and the projection windows shift horizontally. Three.js implements this by translating each eye and shifting the left and right bounds of each near plane. The sign of the disparity reverses across F. Compare the measured coordinates from the installed Three.js package.

| Depth | Left x | Right x within its eye | Right x on canvas | Left minus right locally |
|---:|---:|---:|---:|---:|
| 1 m | 1014.84 | 905.16 | 2825.16 | 109.67 |
| 2 m | 978.28 | 941.72 | 2861.72 | 36.56 |
| 4 m | 960.00 | 960.00 | 2880.00 | 0.00 |
| 8 m | 950.86 | 969.14 | 2889.14 | −18.28 |

The four-metre row makes a useful diagnostic. Its two centers differ by exactly 1920 canvas pixels even though their disparity is zero. Subtraction must use the two local coordinate systems. A screenshot containing two copies with arbitrary horizontal separation is insufficient evidence of correct projection.

### A numerical test that initially gave a wrong answer

The first Node test constructed a StereoCamera and called update(head), then projected each point using the eye's existing world matrix. It returned approximately 941.72 and 978.28 at every depth. An identical difference at one and eight metres contradicts the inverse-depth term above. Inspecting the installed implementation located the missing step.

In Three.js 0.187.0, StereoCamera.update writes the eye's local matrix and sets matrixWorldNeedsUpdate. WebGLRenderer normally updates an unparented camera's world matrix before drawing. In a numerical test there is no renderer. Calling updateMatrixWorld on each eye before projecting the point performs the missing operation. The corrected test produced the table. The initial failure was in the experiment, with no change required to the renderer.

```js
stereo.update(head)
for (const eye of [stereo.cameraL, stereo.cameraR]) {
  eye.updateMatrixWorld()
  const ndc = new THREE.Vector3(0, 0, -2).project(eye)
  const localPixel = (1 + ndc.x) * 960
}
```

Here ndc denotes normalized device coordinates. The left and right edges have X coordinates −1 and +1. Adding one changes that interval to zero through two. Multiplication by half the eye width converts the interval to image coordinates. To rerun the experiment from the project directory, enter viture-web3d and feed the ticket script to Node so it resolves the installed three package from that directory.

```sh
cd viture-web3d
node --input-type=module < ../ttmp/2026/12/17/LUMA-001*/scripts/01-project.mjs
```

## Rendering two views at the same simulated time

The renderer computes one world state per animation callback. It updates the head pose, moves any animated objects, derives two cameras and draws twice. Updating the moving objects separately for the two eyes would introduce a time-dependent difference in image position. The wearer would receive a disparity that included the object's motion between the two updates.

The drawing surface is one canvas. The viewport maps coordinates to the desired half of the canvas. The scissor test limits which pixels can be affected by operations such as clearing the target. If a second scene render clears the whole canvas, the left eye's completed image can disappear. The implementation sets both rectangles for each eye and disables the scissor test afterward.

```text
desktop starts at x = 2880 for DP-2
canvas starts at x = 0

          0                 1920                 3840
          +-------------------+--------------------+
          |      left eye     |      right eye     |
          |         +         |          +         |
          +-------------------+--------------------+
local               960                 960
canvas              960                2880
desktop            3840                5760
```

A conventional HTML interface overlays the whole canvas exactly once. In stereo, a button drawn at the left of the desktop may be seen by only one eye. For an application whose interface must remain legible during play, render critical text on a camera-attached plane or duplicate a correctly placed overlay for each view. The original page already draws a reticle in the 3D scene and provides a mode that hides its HTML controls.

The browser smoke test draws a frame into a preserved buffer and counts pixels with a nonzero green component in each half. One test recorded 94,856 and 93,458 such pixels in stereo. This test catches an empty half and exercises the actual WebGL code. A pair of identical copies could also pass. The projection calculation tests the difference that the pixel count leaves unspecified. A wearer still has to verify the physical eye mapping and perceived alignment.

## When a successful display command leaves the wrong picture

The most informative integration failure occurred after tracking already worked. A second client sent a display_mode request for sbs90. The SDK constant in viture_protocol_public.h is 0x45. The bridge called the setter, then the getter. The following two records describe the same transition.

```json
{"cmd":"display_mode","mode":"sbs90"}
{"type":"ack","cmd":"display_mode","ok":true,"display_mode":"2d60"}
```

A later connection still received 2d60 in hello. At that point the graphics driver listed only 3840×1200 at 90 Hz as the available timing on DP-2. Its active output rectangle remained 1920×1200. This observation distinguishes a capabilities change from applying a mode. We could establish the mismatch without determining why the getter retained the old value.

| Observation | Before the request | After the ACK | After applying XRandR |
|---|---|---|---|
| Available DP-2 timing | Multiple 2D timings | 3840×1200 at 90 Hz | 3840×1200 at 90 Hz requested |
| Desktop rectangle | 1920×1200 | 1920×1200 | 3840×1200 |
| Chrome window | 1920×1200 | 1920×1200 | 3840×1200 |
| SDK report | 2d60 | 2d60 | 2d60 on the next connection |

The host command which changed the active rectangle was

```sh
xrandr --output DP-2 --mode 3840x1200 --rate 90 --right-of eDP-1
```

The window manager supplied another independent constraint. Chrome's requested starting position was ignored under i3. A generic wmctrl move also left the application on the internal monitor. i3-msg accepted a selector containing the newly started window's numeric ID followed by move container to output DP-2 and fullscreen enable. Waiting for the correct Chrome process and page title before moving it made the next clean launch reproducible.

A robust application on this host should use the SDK request as the start of a transition. Wait until the target timing is advertised, apply it to the known VITURE output, then verify the active window. Derive the number of views from the confirmed full-screen geometry for the supported 2D and SBS modes. This last condition matters. A wide browser window on another monitor carries no reliable information about which pixels reach each eye. An ultrawide single-image mode could also have the same dimensions. The recommendation applies to this specific pair of modes and output.

```mermaid
flowchart TD
  A[Select SBS on the Ultra] --> B[Read available DP-2 timings]
  B --> C{Target timing present?}
  C -->|No| D[Keep current layout and show pending state]
  C -->|Yes| E[Apply XRandR mode]
  E --> F[Measure output and fullscreen window]
  F --> G{Both 3840 by 1200?}
  G -->|Yes| H[Render two 1920 wide views]
  G -->|No| I[Report the mismatched dimensions]
  style I fill:#f8d5cc,color:#112233
```

The software also has to handle multiple connections. The browser performing the rendering and the program issuing a switch can be different clients. A reply sent only to the requester leaves the renderer unaware of the transition. The bridge now broadcasts successful mode replies to connected clients. This improves distribution of information, while the observed stale value still requires independent confirmation of the display layout.

## A second application built from the same measurements

Consider a game in which the wearer aims at a formation of approaching spacecraft. A head-controlled game needs two coordinates for distinct purposes. The direction the wearer faces defines an aiming ray. The measured position of the head relative to the starting location determines whether an incoming projectile passes beside the player. If turning the head moved the player sideways, the natural action of tracking a target would also dodge an attack. The game would be difficult to interpret.

Given head position p and orientation R, the forward ray has origin p and direction R times (0, 0, −1). For an enemy centered at C, project the vector C − p onto that direction to get the distance along the ray. A negative distance places the center behind the player. Subtract the projected component from C − p. The length of the remainder is the closest distance between the center and the ray. Comparing it with the enemy's collision radius yields a simple targeting test.

```text
direction = head_rotation × forward
for each visible target
    relative = center − head_position
    depth = dot(relative, direction)
    miss = length(relative − depth × direction)
    if depth > 0 and miss <= radius
        consider this target at distance depth
select the nearest qualifying target
```

Take a target at (0.1, 0, −2) with radius 0.08. With an identity pose at the origin the miss is 0.1 m. Slide the head right by 0.05 m and the miss is 0.05 m. The target now qualifies even though the head did not rotate. Both projected images must refer to this one target selection. Running collision detection separately for each eye could score twice or disagree at the edge of a target.

An incoming shot introduces a different time dependence. If its depth changes from beyond the player to behind the player in one animation callback, testing only the final position can miss the collision. A plane-crossing test can interpolate the lateral position at the crossing. A game that suspends play when tracking is lost must also reset its time reference on resume. Otherwise the first frame can advance an entire paused interval.

These choices define an application of the tracking system. Their acceptance criteria are observable. One aligned target yields one score event, a lateral move changes the dodge outcome, tracking loss suspends penalties, and a stereo frame shows the same event in both eyes. A stable orientation-only path still needs a separate lateral input. The game should identify the active control mode explicitly.

## Reproduction and evidence

The working tree is organized around a small number of boundaries. These files contain the decisions needed to reproduce the measurements. The SDK archive is a local prerequisite. The project repository records the integration code and tests.

| Local source relative to viture-web3d | What to inspect |
|---|---|
| bridge/viture_bridge.py | bind_sdk, find_glasses_pids, VitureGlasses, serve_source and stream |
| bridge/test_bridge.py | Native argument order, prediction units, zeroed 3DoF position and recenter |
| web/index.html | BridgeGlasses, applyPose, vfovForAspect, render and the test hook |
| package.json and pnpm-lock.yaml | Installed module versions and local asset copying |
| show.sh and track.sh | Desktop selection, process identity and SDK loader path |
| smoke.mjs | Browser-level assertions against the simulator |
| sdk/include/viture_device_carina.h | Local 2.4.3 polling, reset and stability contracts |
| sdk/include/viture_protocol_public.h | Standard display constants and separate native display constants |
| node_modules/three/src/cameras/StereoCamera.js | Eye translations and projection shifts |
| node_modules/three/src/renderers/WebGLRenderer.js | The world-matrix update normally performed at render time |

The [vendor SDK guide](https://www.viture.com/developer/glasses-sdk/glasses) describes device families and the provider lifecycle. The installed versioned headers govern calls on this machine. The [developer download](https://www.viture.com/developer) provides the architecture-specific archive. The project ticket is `ttmp/2026/12/17/LUMA-001--run-web-3d-on-luma-ultra-under-linux`. Its diary records failed experiments as well as the working commands. Commit 0104942 contains the local renderer and first i3 integration. Commit ad26fb0 records the earlier testing boundary, before the user supplied SDK access.

For a fresh checkout, install the locked pnpm dependencies and bridge/requirements.txt, then extract the x86_64 directory from the Linux SDK into sdk. Confirm the current USB address and access before starting the real bridge. With no other bridge bound to the two ports, start the tracking session, wait for the local page URL and start the display session.

```sh
cd viture-web3d
tmux new-session -d -s luma-web './track.sh'
tmux capture-pane -pt luma-web
tmux new-session -d -s luma-display './show.sh'
xrandr --listmonitors
xdotool search --onlyvisible --name '^VITURE Web 3D$' getwindowgeometry
```

The result worth retaining is the separation of evidence. A successful native call establishes that the API returned a sample. The stability field qualifies that sample. The browser's camera transform defines the apparent direction of a point. Eye projection determines its two pixel coordinates. The active display mode and window placement determine where those pixels go. A wearer can then assess whether the image appears single and remains fixed during movement. This experiment reached stable device samples and verified the desktop geometry. Optical fusion, tracking accuracy over a known trajectory and motion-to-light latency remain unmeasured.
