---
title: "Atlas in Sculpt — Window management with Blink and independent Genode views"
aliases: [Atlas desktop]
tags: [article, genode, chromium, blink, window-management]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-019, GENODE-020]
---

# Atlas in Sculpt — Window management with Blink and independent Genode views

A click at screen position (100, 500) reached a drawing application at (250, 216). The application was partly outside the display. Its title bar came from a Chromium layout engine running in a different process. The drawing surface belonged to a native Genode client that had no HTML document. The two coordinate pairs let us check how those systems worked together.

**Atlas** is the name of the experimental desktop shell built in GENODE-019. It runs in Sculpt on Genode's base-hw kernel. An HTML document defines the desktop, the application switcher, the title bars, and the controls for moving, hiding and resizing windows. A TypeScript program selects the stacking order and focus. The native window manager, `wm`, retains the application sessions. Nitpicker, Genode's GUI compositor, combines the visible regions of their buffers on the display.

![Atlas with Web and Folio side by side and a drawing in Sketch](_assets/genode-019-drawing.png)

*The three application bodies have separate owners. Web displays its local start page. Folio displays an empty library. The foreground Sketch window has already acknowledged a resize and received a sequence of native pointer events. This is an unmodified QEMU capture.*

> [!summary]
> - The document supplies layout and interaction policy. A native GUI service associates each client with a view and the compositor displays its pixels.
> - A test of clipping can check the delivered coordinates as well as the visible image. A restart test can compare the surviving window IDs.
> - The Components panel makes the running deployment inspectable from the same document. Its resource figures and dependency edges answer different questions.

Sections 1–6 follow the original desktop experiment, GENODE-019, from window registration through removal and recovery. Sections 7–8 examine the GENODE-020 inspector and a reported redraw problem. The measurements identify their guest profiles because the inspector changed the shell executable and the system manager. For the loader and boot media, see [[ARTICLE - Booting Atlas from USB - Diagnosing a UEFI memory conflict in Sculpt|Booting Atlas from USB]].

## 1. Define what the shell should own

The original question asked whether an application could occupy an element in a desktop document much as an embedded page occupies a rectangle. The essential operations were placement, independent updates, occlusion and input. An application should keep rendering when the desktop document is idle. If a menu covers the application's upper left corner, that region should display the menu and accept menu input. Moving the window should leave the application's own coordinate system intact.

A literal HTML `iframe` would be the simplest choice for a set of web pages managed by one browser. It creates a nested browsing context. Sketch has a Genode GUI session and a framebuffer. It supplies neither a URL nor a browsing context. Web already runs a browser of its own. Turning both applications into pages would change the system being tested.

A second option would transfer each client image into a canvas in the shell. This would give Blink direct access to the pixels and permit CSS effects on the result. It would also require a transport for the pixels, a way to signal damage, and input dispatch back to the original application. Genode already implements view placement, clipping and event delivery. Atlas uses those facilities and transfers a description of layout.

The supported configuration is deliberately specific. The demonstration runs on a single 1920 × 1080 output at one physical pixel per CSS pixel. It handles rectangular, opaque, unscaled regions and one top-level window for each of three configured application identities.

| Component | What it executes | What it supplies |
|---|---|---|
| `shell` | `desktop_shell` with Blink, V8 and a local React document | Chrome pixels, an ordered scene, focus and size requests |
| `browser` | `web_browser` with Chromium browser code | A 1024 × 992 GUI window including a 1024 × 932 page viewport |
| `panel` | `blink_window` with Folio's own document | An 800 × 992 library, console and system interface |
| `pad` | `sketch`, a native C++ client | A resizable drawing region initially 560 × 360 |
| `wm` | Genode's window manager with a desktop role | Window identities, client associations and input routing |
| `gui` | Nitpicker | Composition of views and GUI session selection |

The existing standalone V8 service components still run alongside the applications. The shell has its own JavaScript context in Blink. Folio and Web have their own execution environments. Running JavaScript in several components does not give them a common heap, common globals or shared DOM access.

### What actually changed in Sculpt

Sculpt normally assigns layout policy and decoration to components that use `wm`. The Atlas profile replaces the stock layouter and themed decorator. It retains the service that understands the native windows and adds one privileged association operation to it. The rest of Sculpt, including the management screen reached with F12, remains available.

```text
              window_list ROM, including activation
       +-------------------------------------------------+
       |                                                 |
       v                                                 |
  desktop_shell                                          |
  +-------------------------------+                      |
  | Redux state -> React -> Blink |                      |
  | ordered rectangles + pixels   |                      |
  +-------------------------------+                      |
       | desktop GUI session, focus and resize reports    |
       v                                                 |
      wm  <------- GUI sessions from Web, Folio, Sketch --+
       |                each client presents its own pixels
       v
  Nitpicker  --->  display
```

The deployment in `repos/gems/sculpt/option/atlas_wm` routes the shell's GUI sessions, window-list ROM and reports to the selected window manager. A ROM session supplies readable data and signals when the data changes. A Report session lets a component publish a new document. The shell receives the current set of windows from ROM and sends focus and resize decisions through reports. GUI commands carry placement and stacking operations.

The shell starts from a local package. It has no network session in this profile. Public content belongs in Web. The shell can place a surface over another one and direct keyboard focus, so the code of the shell is trusted. Letting an arbitrary visited page run as the shell would give that page desktop control. The absence of client framebuffer reads in the shell addresses one information path. It does not make a malicious shell harmless.

## 2. From a GUI client to a document element

A client opens a GUI session and creates a top-level view. The window manager records the client and its reported geometry. Atlas needs to maintain three kinds of identity while the client draws and while asynchronous notifications arrive.

| Value | Lifetime | Purpose |
|---|---|---|
| Window ID | One window in a running `wm` | Select the intended client when mounting, focusing or resizing it |
| Registry serial | One window-list update observed by this shell | Detect proposals based on an older snapshot |
| Frame counter | One accepted presentation by this shell | Correlate the order of presentations with input and registry changes |

The first replay assigned Sketch ID 1, Folio ID 2 and Web ID 3. A different creation order can change these numbers. The IDs belong to the window manager. They are distinct from the application's name and from an operating system process identifier.

The Genode registry already maintains a bounded allocation of 1,024 slots. Reusing a slot immediately as a public identity would let a delayed callback refer to a replacement. In the desktop profile the allocator advances an epoch by the size of the slot array each time the cursor wraps. The low slot number can be recovered for release using the remainder modulo 1,024. The public ID includes the epoch. The upper half of the 32-bit view-ID range is reserved for shell slices. This scheme is scoped to one running registry. A complete restart of `wm` would require fresh association state.

### Authority and lookup

The package staging script installs exact session policies for `shell -> desktop` and `shell -> layouter`. The first session is used for presentation. The second supplies shell input. A client-selected label suffix alone cannot establish the privileged route. An early boot also exposed a more mundane naming issue. The deployed window list contained `browser ->` including the arrow. Matching just `browser` produced a visible shell with no browser body, even though the browser had successfully started.

For the configured clients, `Desktop::changed` translates the session labels into the fixed names `web`, `folio` and `pad`. It emits numeric IDs and dimensions and those known names to JavaScript. Arbitrary window titles never become executable source in the shell. The reducer removes retired IDs, updates existing entries and inserts new ones at their configured initial positions. A new Sketch is initially hidden.

The bridge reuses the existing `Gui::Session_client::associate` RPC. On the privileged desktop route, a call with an empty view capability and a positive window ID asks the server to look up the registered native view. The private interpretation is confined to that role. The server checks the association in its own registry. Knowing an integer from a trace does not confer the GUI capability needed to make this call.

A separate surface service could expose the same decision with a new RPC type. It would need a second route, lifetime coordination and a mapping back to the same registry. Keeping the lookup in the existing decorator session allowed the experiment to exercise the native view path directly. This specialization of `associate` is one of the first interfaces to review before adding another shell implementation.

## 3. Turn layout into a scene

The desktop document uses ordinary elements for the title, application slot, controls, taskbar and menu. The `section` for a client establishes its size and position in layout. It does not display the client's pixels. The `data-layer` attribute identifies each rectangle that native composition must consider. Zero means a region of the shell's buffer. A positive value names the corresponding application.

The React component emits windows from back to front. Within a window it emits the header, client body, lower edge and any resize grip. The outline, taskbar and open menu come later. The state reducer implements raise by moving the selected entry to the end of the stack. Minimize retains the entry and omits its visible regions. Search filters the running entries, including minimized ones.

The program explicitly commits the React update before measuring the resulting geometry. Reading rectangles before the commit would report positions from the previous render. The scene below summarizes `render` in `ui/main.tsx` and `Desktop::present` in `main.cc`.

```text
After a state change
    commit the new desktop DOM synchronously
    start a scene with the current serial and desired keyboard target
    for each data-layer element in document order
        measure its bounding client rectangle
        append its ID and rounded nonempty rectangle
    publish the scene to the local host

When the native input or registry batch finishes
    take the last published scene
    check its serial, dimensions, client IDs and focus membership
    associate the visible clients that need a mount
    paint the desktop document into one screen-sized buffer
    place its background
    remove mounts that have become hidden
    place each client or shell slice in scene order
    execute GUI commands and refresh the shell buffer
    report any change in keyboard target
```

The native implementation checks that each client occurs once at most, that its dimensions equal the current client report, and that a nonzero focus target belongs to the scene. It checks the extents and allowable coordinates before placement. These rules separate a requested layout from a client's actual ability to provide pixels. The host stores only the latest published scene in an input batch. A paint is therefore not guaranteed for every reducer action.

This document keeps DOM order consistent with the intended native stacking order. It would be incorrect to infer the general CSS painting order of an arbitrary website by traversing elements in document order. CSS stacking contexts, transformations, masks and partially transparent effects require additional information. The current UI avoids those effects where live surfaces intersect.

### Why one background and a row of clients failed

The simplest composition rule paints the entire HTML desktop first, then places all native clients above it. A menu that overlaps a client disappears under that client. A foreground title bar can disappear underneath a background application for the same reason.

The first host experiment divided five arrangements into cells at rectangle boundaries. Within each cell the set of covering rectangles is constant. It compared the expected top owner with the owner selected by each placement rule. This measures geometric disagreement. It says nothing about the rate at which pixels can be drawn.

| Arrangement | Cells checked | Wrong area with all clients on top, CSS pixels | Wrong cells with ordered regions |
|---|---:|---:|---:|
| Menu over overlapping windows | 63 | 18,384 | 0 |
| Overlapping windows | 35 | 8,448 | 0 |
| Raise the first window | 35 | 0 | 0 |
| Clip and resize | 28 | 0 | 0 |
| Minimize | 12 | 0 | 0 |

Atlas therefore uses several native views of the same shell buffer. A title bar exposes one rectangle of that buffer. The menu exposes another. A client can sit above one of these rectangles and below the next. Increasing the number of visible controls adds views and commands without requiring another full-sized pixel buffer for every control.

![Launcher drawn above both the clipped Sketch canvas and Web](_assets/genode-019-overlap.png)

*The menu covers part of Web and part of Sketch. The clipped drawing remains visible immediately below the menu. The host geometry experiment predicted the need for this order. The guest capture checks the result on actual clients.*

## 4. Keep clipping and event coordinates consistent

The drawing experiment gives a numerical check of both sides of the GUI protocol. In the main replay, Sketch started at desktop position (630, 250). Its title occupied 34 pixels, so its content origin was (630, 284). A horizontal drag moved the window 780 pixels to the left. Its new content origin was (−150, 284). After the resize the client area measured 699 × 441.

Use half-open intervals to describe the covered pixels. Call the requested client rectangle `R`, the screen bounds `S` and their intersection `C`. The client covers horizontal positions −150 through 548. Its visible part covers positions 0 through 548. Clipping discards the first 150 columns of the client. Merely shortening the destination rectangle would display the wrong part of the drawing.

```text
R = [−150, 549) × [284, 725)
S = [   0,1920) × [  0,1080)
C = [   0, 549) × [284, 725)

GUI geometry = C
GUI offset   = origin(R) − origin(C) = (−150, 0)

client point = screen point − origin(R)
             = (100, 500) − (−150, 284)
             = (250, 216)
```

`Desktop::place` enqueues geometry, offset and a command to bring the view to the front. For a shell slice the source is the full display-sized image, so its source origin is (0, 0). For an application the source origin is the requested, unclipped position. The window manager reconstructs the content origin by adding the offset to the visible geometry's origin. The drawing application logs the client point it actually receives. In the main run it recorded `SKETCH pen 250,216`.

This test would expose a common implementation mistake. Using the clipped rectangle as the basis for input would send (100, 216). A screenshot could still look correct until the user drew a mark. The independent client log lets us check the mapping without relying on visual judgment about cursor position.

### Input ownership and activation

A press in an application body belongs to its GUI session. The window manager observes activation of the associated top-level view and includes a numeric activation in the registry update. The shell can then raise the window. Passing a fabricated press and release to the document as well would risk operating a control that moved underneath the pointer between the two deliveries. Atlas separates the activation message from a shell button press.

A press on a title or resize grip begins in a shell region. The document records the selected ID, the initial pointer offset and the operation. Pointer motion updates the position or the proposed extent until release. Escape cancels the document's drag state. If a registry update removes the selected client, the next render discards the drag and outline. The trace exercises a long drag across live content. Loss of a client during that exact gesture is a separate fault case.

The launcher requests keyboard focus for the desktop while it is open. This appears as `focus=0` in the presentation log. Enter activates the first matching running client. Escape dismisses the launcher and returns to the visible stack. After the clipped click, Delete was handled by Sketch, which cleared the drawing. The test observes selected event recipients. It is not a proof about every key sequence, shortcut or device.

![Searching for Sketch in the running application list](_assets/genode-019-search.png)

*The search control belongs to Atlas. Sketch already exists as a process at this point. Pressing Enter mounts its view. The launcher does not start a new process.*

### Resize is a request followed by an acknowledgement

A web developer can change the dimensions of an element immediately. A Genode application has a particular framebuffer and a particular reported view size. Resizing its placeholder before the client can supply the new region would leave the two descriptions inconsistent.

Atlas draws the four edges of an outline as shell slices during a resize. The application remains at its acknowledged size. On release, the host sends a `resize_request` report with the client ID, width and height. Sketch observes its GUI information signal, reads the requested window area, updates its top-level view and refreshes the region. A later registry update carries the accepted extent into React.

![The resize outline extends past the still-visible original client](_assets/genode-019-outline.png)

*Frame 9 had 15 declared layers. Four edges account for the increase from the ordinary three-window scene's 11. The replay subsequently recorded a request and acceptance of 699 × 441.*

Sketch allocates its maximum drawing buffer once. It can change the exposed extent without reallocating or discarding its earlier ink. Its visible area is smaller than its allocation. Web and Folio remain fixed-size clients in this build. Their application hosts would have to propagate a size change into layout and presentation. Providing a CSS grip alone would give misleading behavior. Only Sketch exposes the grip.

Minimization is also distinct from process exit. Removing the mount hides the view while leaving its owner running. Restoring the task obtains a new association to the same live window. A zero-size close request to Sketch resulted in `SKETCH close` and removal from the registry. The launcher can no longer restore that instance.

## 5. Read the evidence in presentation order

The following observations come from one normal replay, `g19full`. The logs distinguish a change to the shell's scene from an independent update to application pixels. The latter can occur between two shell frames without producing a new shell frame number.

| Frame | Registry serial | Keyboard target | Observation |
|---:|---:|---|---|
| 3 | 3 | Folio 2 | Web and Folio have both been mounted |
| 4–6 | 3 | Desktop | The launcher receives the query |
| 7 | 3 | Sketch 1 | The hidden drawing client becomes visible |
| 9 | 3 | Sketch 1 | The user sees a proposed resize |
| 11 | 4 | Sketch 1 | The new size has reached the registry |
| 13 | 5 | Folio 2 | Sketch is hidden |
| 14 | 5 | Sketch 1 | The same drawing is visible again |
| 15 | 5 | Web 3 | Web rises above the overlapping application |
| 24 | 5 | Desktop | The menu overlaps the clipped client |
| 25–26 | 5–6 | Sketch 1 | Escape, the translated click and Delete return control to Sketch |
| 27 | 7 | Web 3 | The closed drawing client is absent |

The main run is supplemented by a smaller native test. A test client changed its own image after clicks while the shell painted once. An observer verified 268,800 pixels in each of four frames, including the frame after removal. The server rejected a second association of the same ID and an attempt to use a retired ID. The test filled the GUI command buffer with 64 commands before placement, exercising rollover, and requested a buffer without adequate funding before proceeding with a funded request. These checks cover specific resource and lifetime boundaries. They do not establish stability under continuous memory pressure.

### Can a stylesheet really change the window manager?

The CSS trial began with a copy of the verified image. The test appended a rule for the active header to the packaged HTML. It replaced that one file on the private filesystem image, read it back and booted the result. No application binary or shell executable was relinked.

```css
.front header { background: #703f51 }
```

In both captures Folio was active. At (1400, 60) its background changed from RGB (40, 89, 78) to (112, 63, 81), the exact value requested. The inactive Web header at (700, 60) remained (237, 240, 235). Sampling the inactive header controls for a global color change. The title text, controls and application pixels can be inspected in the original captures.

![Plum active Folio header in the CSS-only image](_assets/genode-019-css.png)

*The active header is now plum. This test establishes a packaging boundary. A developer can change a style in the desktop asset without compiling Blink, Web, Folio or the native window manager.*

### Failure of a client and failure of the shell

Two distinct faults were injected into a disposable image. The ordinary image contains neither trigger. In the first fault, the Sketch entrypoint stopped servicing events when it received Delete. Sculpt replaced the unresponsive client. The original window disappeared, the shell continued to produce frames, and a new Sketch registered as ID 4. It was initially hidden according to the same policy used at boot. A new process cannot recover unsaved ink from a terminated process's buffer.

The second fault blocked the shell inside a JavaScript key handler. The deployment asks for restart after four skipped heartbeats. The runtime heartbeat period is configured as 2,000 ms. The sandbox checks whether the number skipped exceeds the configured value. An outstanding request and a skipped reply are different quantities. The configuration should not be read as a promise of recovery exactly eight seconds after the last useful frame.

An initial handler that polled `Date.now()` for 20 seconds returned. The next frame number was 13 after frame 12, with no second shell startup marker. This observation alone cannot tell us which heartbeat requests were serviced. In a separate run, a handler that never returned or called the clock caused a second Blink initialization. The external replay process controlled the lifetime of the disposable VM.

```text
Before the shell stopped       After the new shell initialized
Sketch replacement 4           Sketch replacement 4, hidden
Folio 2                        Folio 2, mounted
Web 3                          Web 3, mounted
frame 9, registry 4            frame 1, registry 1
```

![The new shell has mounted the surviving Web and Folio views](_assets/genode-019-shell-back.png)

*The restarted shell reconstructed the document from the current registry. The earlier open menu and the shell's previous stack were not persisted. The registration trace supplies the evidence for the surviving window identities.*

The bounded trial is a useful negative result. Heartbeat monitoring tests service of a particular signal. A desktop can remain unusable for an interval without meeting the supervisor's restart condition. A future responsiveness measurement should record time from an input event to a corresponding visible change even when a component continues to answer heartbeats.

## 6. Measure the cost of the new desktop

The comparison used the lab's previous base-hw image with the stock layout and decoration components as a control. Both profiles used QEMU with KVM, a q35 machine, the host CPU model, two virtual CPUs, 8 GiB of memfd-backed memory, a 1920 × 1080 VGA display and disposable disk writes. The Atlas image includes Sketch as well as the new shell. This measures a profile change. It cannot assign the difference to Blink alone.

### Startup and CPU time

The host started a monotonic clock before launching QEMU. It waited for Web's first content frame and Folio's first Blink frame. Atlas additionally had to report that both views had been mounted. The host polled serial output every 100 ms. The endpoint measures when the host observed the markers. A human might see the applications or interact with them at a different time. CPU time is aggregate QEMU process time including guest execution. Two virtual CPUs can accumulate more than one CPU second per elapsed second.

| Run in order | Desktop | Observed readiness, s | QEMU CPU, s |
|---|---|---:|---:|
| stock19a | Stock | 40.941 | 37.96 |
| atlas19c | Atlas | 45.737 | 42.21 |
| atlas19d | Atlas | 30.901 | 31.68 |
| stock19b | Stock | 26.777 | 28.95 |

Pairing adjacent stock and Atlas boots gives two differences in elapsed time. Atlas took 4.796 seconds longer in the first pair and 4.124 seconds longer in the second. The two stock samples themselves differ by 14.164 seconds. A concurrent Chromium compilation was active, and the Atlas image was in shared memory while the stock image was read from the lab directory. Computing a stable overhead from these four observations would require assumptions about host contention, caching and the cost of the additional readiness condition. The measurements do establish that launch still takes tens of seconds on this setup.

### From a key to a changed page

The GENODE-015 harness served a fixed canvas page through QEMU user networking. It sent each key through the QEMU monitor, took repeated QMP screen dumps and compared the RGB page region against its previous contents. The page origin is (32, 114) in the stock image and (30, 141) under Atlas. Both crops are 1024 × 932. Comparing the complete display would mix intentional changes to the desktop with browser output.

The harness records the start time of the last request that returned an unchanged crop and the reply time of the first request that showed a change. These observations bracket the first detected difference at the sampling resolution. It then waits one second outside the timing interval and hashes the settled crop. The table gives the upper observation in milliseconds, rounded to the nearest millisecond. The event file retains both observations and QEMU CPU time for every key.

| Page operation | Stock A | Atlas C | Atlas D | Stock B |
|---|---:|---:|---:|---:|
| Change the first row | 2,243 | 735 | 1,360 | 790 |
| Change the last row | 438 | 292 | 227 | 295 |
| Change both edge rows | 588 | 239 | 494 | 333 |
| Scroll 60 pixels and fill the exposed region | 436 | 500 | 428 | 462 |
| Fill the page and draw a label | 236 | 298 | 163 | 373 |

For example, the last-row update in Atlas D had observations at 187.000 and 227.007 ms. The first-row update on that same boot had observations at 1,297.015 and 1,360.291 ms. A one-row change can be expensive. The first event is also the first use of this input path in the fixture sequence. The present experiment does not isolate compilation, event dispatch, rendering and screen capture from each other. The polling itself consumes resources.

**All four settled RGB hashes matched for each of the five page states.** Twenty captures therefore agree in five groups. The result rules out a persistent displacement or a missing edge row in this fixture at the sampled positions. It cannot establish that a complex public site, a font fallback sequence or an animated page will render correctly.

One rejected trial illustrates the importance of checking the initial state. A large relative PS/2 motion left focus in Folio. The harness typed the test URL into its console and accepted the local browser start page's HTTP 200 response. No fixture key changed the page. The corrected sequence divides the motion into smaller reports and waits for a new navigation. The extraction script also checks the host's HTTP request log and the successful guest navigation for every retained run. The original failed trial is excluded.

### Account for the buffers separately

At four bytes per pixel the shell's 1920 × 1080 color buffer requires 8,294,400 bytes, or 7.91 MiB. Sketch's maximum canvas requires the same amount, even while only 560 × 360 pixels are exposed. Together those two explicit color allocations total 15.82 MiB. A 1024 × 992 image of Web occupies 4,063,232 bytes at that format. An 800 × 992 Folio image occupies 3,174,400 bytes. These calculations describe one image per listed surface. They exclude renderer backing stores, executable mappings, JavaScript heaps, compositor buffers and allocator metadata.

The shell calls `blink_paint` into its mapped buffer and requests a full-screen refresh when it presents a new scene. The additional slices reference that one buffer. Client repainting does not require JavaScript to copy the client image into it. A single buffer also means that validation of the scene and a sequence of GUI commands do not constitute an atomic graphics transaction. Tearing and transient mismatches require separate measurements.

The Atlas packaging script increases the reservation for the depot ROM service from 416 to 576 MiB to accommodate the separate shell executable and additional assets. During the normal replay the manager reported 540,815,360 bytes for `depot_rom`. This service supplies packaged content to multiple consumers. Its accounting cannot be attributed to the JavaScript heap or treated as a measurement of physical host residency. The serial sampler used in the GENODE-019 comparison included Web and Folio but omitted the new shell. An incremental memory-cost claim would require measuring the shell and comparable service allocations in both profiles.

## 7. Let the desktop inspect the system that runs it

The screenshot below shows a second application of the same design. The user has clicked **Components** in the Atlas taskbar. The selected component, `wm`, has four providers and four clients. One of those clients is `shell`, the process drawing the diagram. The selection therefore gives us a concrete way to investigate the relationship between the two programs involved in moving a window.

![Atlas showing the window manager between its providers and its four clients](_assets/genode-020-view20-wm.png)

*The ordinary inspector run reported 42 children. The selected window manager reported 652 KiB of RAM usage and 39 capabilities. The Web task was active before the inspector took keyboard focus. The counters belong to the selected component.*

Sculpt already has a component graph in its system management interface, Leitzentrale. It answers practical questions about the running deployment. Which driver supplies a service? Which applications use a particular server? Where would a change in service availability have a direct effect? F12 still reaches this independent interface even when the Atlas document is unavailable. We kept administrative controls there. The desktop provides a read-only way to follow the relationships during ordinary application use.

The most important distinction is between **a configured dependency** and **an observed operation**. A route specifies where a component can obtain a service under the given policy. A line in the diagram does not tell us whether the client opened that session, when it last called the server, how long the call took or whether the server is currently responsive. Those questions require session or execution traces. This distinction determines how we collect the data and how we label the interface.

### Combine configuration with the runtime state report

The manager receives two independently updated inputs. Its runtime configuration describes how children should be connected. The runtime state report describes children known to the running system and includes resource measurements. A configuration entry can exist while deployment is still in progress. A child can remain in a state report with an exit status. Counting configuration entries would give a different answer from listing reported children.

`Sculpt::Main::_handle_init_config` maintains the existing `Runtime_config` model. Its route classifier takes the name of a child destination, groups selected parent hardware services under `hardware` and excludes services such as CPU, PD, Timer, LOG and TRACE. The native component graph uses this model. Parsing the deployment again inside JavaScript would create a second definition of the graph and require access to deployment details that the display does not need.

`Sculpt::Main::_handle_runtime_state` updates the runtime model. The new `_report_components` method then iterates the children in the incoming state document. For each reported name it asks `_cached_init_config.for_each_dependency` for the destinations. It also reads the original `used` values exposed by the child's RAM and capability reports. The name supplies the join key. The code deliberately does not use the numeric window ID. A service such as `js_bus` can have clients without ever opening a window.

```mermaid
flowchart TD
  A["Runtime configuration"] --> B["Runtime_config cache"]
  C["Runtime state with child PD statistics"] --> D["Sculpt manager"]
  B -->|"dependencies by start name"| D
  D -->|"atlas_components report"| E["Model filesystem"]
  E -->|"child/atlas_components as read-only ROM"| F["Atlas native host"]
  F -->|"components event containing JSON"| G["Redux inspector state"]
  G --> H["React and Blink"]
  H -->|"one foreground chrome slice"| I["Nitpicker"]
```

This join has a timing consequence. A state notification uses the configuration snapshot available at that moment. The two sources have no shared transaction number. During reconfiguration, a dependency can point to a name absent from the current child list. The inspector can display that destination but disables navigation to it. The grouped hardware destination also need not have a corresponding runtime row. An absent peer is insufficient evidence of a server failure.

### Limit what crosses the component boundary

The manager constructs the reporter when the runtime contains `shell`. The Leitzentrale routing policy sends the named report to `model_fs_report` with destination `child -> atlas_components`. The Atlas deployment gives the shell a ROM session named `components` for the resulting file. These are three names at different points in one path. They make it possible to check a missing connection against the actual deployment.

| At this boundary | Name to inspect | Information transferred |
|---|---|---|
| Manager to Report service | `atlas_components` | Reported child names, usage, exit indication and destination names |
| Model filesystem | `child/atlas_components` | The current projection of those fields |
| Atlas package to ROM service | `components` | A readable snapshot and update notification |
| Native host to the local document | `blink_state("components", …)` | An array of component records |

The projection omits arbitrary inline configuration and session labels. The shell still holds the privileges needed for window management. Calling the inspector read-only describes the new data route. It does not reduce the privileges of code already able to direct focus or cover the screen.

The document uses a compact record. This declaration matches the TypeScript fields consumed by the panel.

```ts
type Child = {
  name: string
  deps: string[]
  bytes?: number
  caps?: number
  exited?: boolean
}
```

The two metrics are optional. A report that omits a measurement is different from one that explicitly reports zero. The UI displays an em dash for the missing measurement. Likewise, a record with `exited` remains inspectable while present in the state document. The list count describes reported children. It should not be interpreted as a count of healthy applications or a count of open windows.

### Derive the visible part of the graph

A system with dozens of children can have many more edges than a useful single-screen diagram can display. The Atlas inspector answers a local question first. Given a selected component, which components supply it, and which clients name it as a destination? The left column is computed from the selected row. The right column is computed by examining the other rows.

```ts
function neighbors(selected: Child, children: Child[]) {
  const providers = [...new Set(selected.deps)].sort()
  const clients = children
    .filter(child => child.deps.includes(selected.name))
    .map(child => child.name)
  return {providers, clients}
}
```

Two service routes may point to the same provider. Removing duplicate destinations keeps the diagram about component relationships. It loses the number and type of individual services carried by those routes. If two clients share one provider, each client still appears once when that provider is selected. A cycle poses no traversal problem because the program follows only one edge at a time.

For a list of *V* reported children and *E* dependency entries, scanning for clients examines at most *V* rows and *E* entries. The display also sorts the directory and the selected provider names. With 42 rows in this replay, a direct scan keeps the computation close to its definition. A persistent reverse index would require coordinated updates when children or destinations change. We have no measurement showing that such an index would materially reduce the cost of this panel.

![The Web client selected from the window manager diagram](_assets/genode-020-view20-web.png)

*After a click on Web, the direction of the same relationship is visible from the other end. The window manager now appears among Web's five providers. Web also has configured routes to package data, the service bus, networking and the system clock.*

The search field accepts both the display name and the runtime name. Typing `Atlas` finds `shell`. Searching for `pad` finds Sketch. The directory filter leaves the dependency computation over the full list intact. A filtered directory with one row can therefore show several peers. This is helpful when the user knows the name of a single component and wants to find out what else it uses.

### Trace focus and refresh through one interaction

The inspector is part of the existing desktop document. It adds a foreground region identified as shell chrome. The mounted applications remain in the scene. The panel requests focus zero while it is open. In [the disk-profile replay](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/view20.serial), frame 4 showed seven declared layers and focus 3. Opening Components produced frame 5 with eight layers and focus zero. Frame 15 returned to seven layers and focus 3. The registry serial remained 4 through these transitions. The user changed the desktop view without creating or destroying an application window.

When the panel opens, JavaScript sends an `inspect` request with `open: yes`. The host schedules a local update so the first view can read an existing report even if no new signal arrives. Subsequent ROM notifications call `Desktop::component_update`. The host checks the open flag, updates the ROM, converts the fields to JSON and calls the existing Blink state bridge. The document checks that the inspector still exists before accepting the update. Escape clears the state and tells the host to stop forwarding updates.

There are two consequences for performance. A closed panel avoids conversion into JavaScript and recomposition for those notifications. The manager can still generate reports while the shell exists. Opening the panel changes the workload being observed because rendering a new report uses the same synchronous document update and full shell refresh as other desktop actions. A resource measurement taken with the panel open should record that condition.

### Interpret a number in the inspector

The guest provides an independent check of the unit conversion. Its existing serial sampler emitted the following line in the disk-profile run.

```text
[init -> runtime -> leitzentrale -> manager] duo browser bytes=735465472 caps=204
```

Dividing 735,465,472 by 1,048,576 gives approximately 701.3945 MiB. The Web details panel displayed **701.4 MiB** and **204** capabilities. The serial logger and inspector use the same underlying PD statistics. Agreement checks the transfer, component selection and units. It does not independently validate the kernel's accounting.

![The Atlas shell selected through its display name](_assets/genode-020-view20-shell.png)

*In a later frame of the same replay the shell reported 147.9 MiB and 154 capabilities. The component name is `shell`. The displayed usage includes native allocations attributed to its protection domain.*

This number fills a gap in the earlier desktop experiment. The earlier serial sampler did not include the shell. We can now inspect its aggregate charge. We still cannot subtract 147.9 MiB from a host memory reading to determine the cost of replacing the original decorator. A protection domain can be charged for buffers, allocator reservations and other resources that have different relationships to physical host memory. Previous desktop components also consumed resources. A comparison needs measurements of both sets of components at corresponding points in their lifetimes.

## 8. Diagnose a transient redraw during a drag

A user reported brief visual corruption while moving windows. The static captures and the settled browser hashes in this chapter cannot resolve that observation. A final screenshot can be correct even when one intermediate refresh contained the wrong pixels. The relevant question is which image the compositor could read at each point during a move.

In `blink_paint`, Skia wraps an existing pixel address using `SkSurfaces::WrapPixels`. The implementation clears the canvas to white and plays back Blink's recorded painting operations. In `Desktop::present`, the supplied address belongs to the mapped GUI framebuffer. After painting, the host updates view geometry and order and requests a full refresh. Separately, the Web browser startup arguments include `--use-gl=disabled`, `--disable-gpu` and `--disable-gpu-compositing`. These observations establish a software rendering path for this build. They do not identify the cause of any particular bad frame.

Three different mechanisms can produce visibly different results. They call for different measurements.

| Observation to look for | Candidate explanation | Discriminating measurement |
|---|---|---|
| A blank area appears briefly in the new title position | Composition read a partially repainted buffer | Record paint begin, clear, paint end and the compositor read interval for the affected buffer |
| The application body and its title move on different frames | Placement and the visible chrome image correspond to different scene revisions | Record the scene revision when applying geometry and when consuming the corresponding pixels |
| The whole window remains internally consistent but follows the pointer late | Input waits for layout, paint, command execution or display | Timestamp the input, completed paint, applied scene and first visible frame separately |

At 1920 × 1080 the shell's output surface contains 8,294,400 bytes. Rewriting that surface once per presentation at a hypothetical 60 presentations per second would account for 497,664,000 output bytes per second. This is a calculation for one full write per frame. It excludes additional painting and reading and makes no claim about achieved frame rate. The existing code performs an explicit clear and may paint the same pixel again.

The smallest useful experiment is to replay the same drag while recording the stages in the table. If the compositor samples an incomplete buffer, a candidate correction is to draw into a second buffer and make the completed image visible together with its intended placement. That approach needs a rule for when the old buffer can be reused. If the problem is queuing delay, a second buffer alone could increase latency. No corrective change to the drag path is claimed here.

## 9. Build and run the experiment

The image is a base-hw development build. It uses a previously built Chromium-derived Blink archive from this lab. The thin archive referenced 10,376 existing object members. The new desktop host linked those objects into its own executable. The experiment compiled the window manager and Sketch, built the TypeScript document, staged the packages and packed the selected Sculpt profile. It reused the prepared kernel, Web, Folio and V8 service artifacts. The independent GENODE-016 build was still in progress during the original tests. It subsequently stopped on a libphonenumber compile error. Neither desktop result depends on that incomplete build.

The Chromium source used by this project came through a Qt WebEngine source distribution. The image inspection checked 28 ELF files and the depot paths for Qt. The recorded dependency lists for the shell, Folio host, Web and JS service contain no Qt libraries. The historically named `vfs_qtwebengine_shm.lib.so` is a Genode shared-memory VFS plugin with no dynamic dependencies in this image. The Blink host still uses Genode libc and the project's Chromium platform code. This experiment did not eliminate the C library or the POSIX interfaces used by that code.

### Inspect the installed image

In the prepared lab, run the following from a graphical terminal.

```sh
cd ~/code/others/sculpt-lab
./try-atlas
```

Press **F12** to switch from Sculpt's management screen to the desktop. Open **Atlas**, type **ske** and press **Enter**. Drag the striped lower-right grip to resize Sketch. Draw with the left mouse button. Click the selected Sketch task to hide the window, then click again to recover it. Raise Web and drag Sketch by the exposed part of its title. Open the launcher over the overlap. Press **Escape**, click the canvas and press **Delete** to clear it.

**Arrange** restores the default positions and hides Sketch. Closing a running client removes it from the launcher. Restart the disposable guest to recreate a client that has exited. The separate `try-web` command still launches the earlier desktop. The automated runs used the headless path and monitor input. The interactive GTK shortcut was checked without opening a window.

On the inspector build, choose **Components** on the right of the taskbar. Choose **Web** from the clients of the window manager. Type `atlas` and press Enter. Press Escape to return to the previously focused application. The original F12 supervisor is still available.

### Identify the build before comparing results

The lab retains three files. The first two were used for separate disk-profile experiments. The third is the subject of the companion boot chapter. Short prefixes in the table identify the locally verified SHA-256 values.

| File in `sculpt-lab` | SHA-256 prefix | Evidence in this chapter |
|---|---|---|
| `atlas-hw-019.img` | `63815ccdee7d` | Original overlap, resize, restart and comparative timing measurements |
| `atlas-hw.img` | `458a158cca7c` | Components, serial counter comparison and focus restoration in the current launcher |
| `atlas-usb-uefi.img` | `585331521458` | Separate UEFI bootstrap placement with the same inspector document |

### Rebuild in the prepared source tree

These are incremental lab commands. They assume the existing x86-64 Genode toolchain, depot packages, Blink object tree, cached pnpm dependencies and base-hw build directory. Run the sequence in tmux. Allow packing to complete after all links have finished. A trial that packed during relinking failed the payload readback comparison.

```sh
cd ~/code/others/sculpt-lab/source
project=~/code/wesen/2026-12-15--genode-falkon-sel4
ticket="$project/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications"
scripts="$ticket/scripts"
bash "$scripts/04-build.sh" wm
bash "$scripts/04-build.sh" host
bash "$scripts/04-build.sh" ui
bash "$scripts/05-pack.sh"
sha256sum /dev/shm/desk19/pack/atlas.img
```

The archived GENODE-019 reference image has SHA-256 `63815ccdee7d9b284539fb3f35a06a0623eb9705ae61b6fe33da6fdab174d89c`. A repacked filesystem can differ at the byte level. The image checks compare the staged payloads with files read back from the image. Use the generated image explicitly when testing a new build. The interactive shortcut uses the installed copy in the lab directory.

For the inspector, run `node test.mjs` from `repos/gems/experiments/desktop_shell/ui` after the UI build. On the guest, `GENODE-020/scripts/02-replay.sh` takes a monitor name and expects Sculpt's supervisor screen with both Web and Folio already mounted. Its `01-refresh.sh` stages the document and starts that headless guest from the prepared source directory. Use separate tmux panes for the guest and monitor.

The following GENODE-019 sequence creates two private test images and exercises the three guest scenarios. Each run name must be fresh. Keep the fault variant separate from the installed image. Its test key deliberately blocks the desktop.

```sh
bash "$scripts/10-variants.sh" css
bash "$scripts/10-variants.sh" recovery
bash "$scripts/11-trials.sh" review
bash "$scripts/08-compare.sh" stock reviewStockA >"$ticket/sources/local/reviewStockA.out" 2>&1
bash "$scripts/08-compare.sh" atlas reviewAtlasA >"$ticket/sources/local/reviewAtlasA.out" 2>&1
bash "$scripts/08-compare.sh" atlas reviewAtlasB >"$ticket/sources/local/reviewAtlasB.out" 2>&1
bash "$scripts/08-compare.sh" stock reviewStockB >"$ticket/sources/local/reviewStockB.out" 2>&1
```

The raw captures, serial output and per-event data go under `sources/local`. The committed extraction script reads comparison logs named after the runs, including stdout and stderr from `08-compare.sh`. For the example above, the extraction command is `python3 -B "$scripts/13-evidence.py" review reviewStockA reviewAtlasA reviewAtlasB reviewStockB`. The extractor replaces the compact ticket evidence, so run it in a separate checkout when preserving the published dataset.

## 10. Source and experimental record

The original desktop is pinned at Genode commit `9cc350f6f4`. The second table records the changes through `0ebdac6` that added the inspector. This distinction matters when reproducing measurements or comparing the application lists in two captures.

| Read in order | Question to answer |
|---|---|
| [Sculpt deployment](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/sculpt/option/atlas_wm) and [package staging](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/experiments/desktop_shell/stage) | Which children are present and which session labels receive desktop authority? |
| [React document and store](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/experiments/desktop_shell/ui/main.tsx) | How are state changes converted to measured regions? |
| [Desktop host](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/experiments/desktop_shell/src/app/desktop_shell/main.cc) and [local Blink document](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/experiments/blink/renderer/document.cc) | When do state, input, paint and native presentation occur? |
| [View association](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/src/server/wm/decorator_gui.h), [registry](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/src/server/wm/window_registry.h) and [application GUI sessions](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/src/server/wm/gui.h) | Who resolves an ID, applies geometry and reports activation? |
| [Sketch client](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/gems/experiments/desktop_shell/sketch/src/app/sketch/main.cc) | How does a client acknowledge a new extent and report a translated click? |
| [Sandbox heartbeat handling](https://github.com/wesen/genode-sculpt/blob/9cc350f6f431c2a74ac095a86e3db228d432b8d4/repos/os/src/lib/sandbox/child.h) | What condition schedules a restart? |
| [Replay](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/scripts/09-replay.py), [test image changes](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/scripts/10-variants.sh) and [extraction](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/scripts/13-evidence.py) | Which actions ran in each image and how were their results checked? |
| [Host geometry](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/host-rectangles.csv), [native observer](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/mount19-qualified.serial) and [desktop trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/full.serial) | Which evidence checks geometry, recipient events and removal? |
| [CSS trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/css.serial), [bounded stall](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/bounded-stall.serial) and [recovery trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/recovery.serial) | Which process survived each test? |
| [Boot data](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/desktop-boots.csv), [event intervals and hashes](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/desktop-events.csv) and [image inspection](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/26712de51b8f16dc038c39c9caca236d9004c917/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/sources/atlas-readback.txt) | Which results are observations and which are calculated from dimensions? |

The inspector has a second evidence path. Start at the source of the names and counters, then follow the signal to the UI and compare the display with the guest trace.

| Implementation and observations | What to check |
|---|---|
| [Route classification](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/src/app/sculpt_manager/model/runtime_config.h) and [report generation](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/src/app/sculpt_manager/main.cc) | Services excluded from the graph, the join by child name and the use of PD counters |
| [Manager routing](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/sculpt/leitzentrale/default), [Atlas policy](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/sculpt/option/atlas_wm) and [package staging](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/desktop_shell/stage) | Report, model file and ROM names at each boundary |
| [Desktop host](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/desktop_shell/src/app/desktop_shell/main.cc), [Redux state](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/desktop_shell/ui/main.tsx) and [component view](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/desktop_shell/ui/components.tsx) | Open state, delivery of updates, filtering, focus and derivation of reverse edges |
| [Skia playback](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/blink/renderer/document.cc) and [browser configuration](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/web_browser/gn/browser.cc) | Which renderer owns each surface and where software rendering is selected |
| [Host test](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/experiments/desktop_shell/ui/test.mjs), [asset refresh](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/01-refresh.sh) and [guest replay](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/02-replay.sh) | Distinguish the injected host fixture from the live guest test |
| [Component trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/view20.serial), [test results](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/verification.txt) and [image comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/ea27ab41541624cc7854a0f4e69d763692893567/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/installed-images.txt) | Numeric observations, artifact identity and the measurements absent from the original comparison |

## Later

- **GENODE-016** can make the new profile selectable from a clean build without depending on the prepared engine tree.
- **GENODE-017** can measure the shell directly, equalize storage and CPU conditions and separate first-input costs from repeated updates.
- **GENODE-018** can supply a persistent document service for a test in which a replacement view reopens saved data.
- **Client resizing** needs browser viewport and framebuffer changes before Web or Folio can expose a resize grip.
- **Recovery during gestures** needs explicit tests for client removal, lost focus and restart while a button is held.
- **Richer composition** would require additional compositor support for transformed or translucent live surfaces and multiple display scales.

The central result is a division of responsibility that the guest tests exercise directly. A change to a stylesheet altered the native desktop's visible decoration. A native client received correctly translated input through a clipped surface. A new instance of the shell acquired the same surviving browser and library views. Together these observations show how far an HTML document can control this desktop while the applications retain their own rendering and execution state.
