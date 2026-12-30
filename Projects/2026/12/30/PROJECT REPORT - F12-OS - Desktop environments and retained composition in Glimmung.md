---
title: Desktop environments and retained composition in Glimmung
aliases:
  - Glimmung desktop environments
  - F12-COMPOSITION implementation report
tags: [project, f12-os, graphics, compositor, desktop]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 977f120d23aa8e01df7cc5f4ac8e44d89c5d2374
ticket: F12-COMPOSITION
---

# Desktop environments and retained composition in Glimmung

Glimmung is an operating system for the Framework Laptop 12. It offers three ways to work with the same running services. Text combines a command prompt with service tiles. Classic arranges windows in a tiled workspace. Paper presents illustrated workspaces and applications that can occupy the whole screen. The first part of this report explains how those environments share a machine and what happens when the user switches between them.

The second part follows a live window through Classic's compositor, the code that combines several pictures into one. A window can appear twice, once at large scale and once as a thumbnail. Its contents can change between two requests to draw the same layout. That gives us a precise question about **retained composition**. Which results from the first request can the system safely keep for the second?

> [!summary]
> In a four-second run on the laptop, Classic reused one prepared layout for all 235 submissions. Of those submissions, 226 reported reading application buffers directly and 219 reported reusing previously encoded GPU commands. The counts overlap. Each counts submissions, even if one submission reads two buffers. Two consecutive submissions used the same layout and the same input revisions yet took different rendering paths.

This is an implementation report on the first part of F12-COMPOSITION at revision `977f120`. The desktop split, retained layout request, output slot controller and inspector are the new work. View tickets, direct reads, command caching and label-based input handling already existed. They determine what a retained plan may safely do. The larger migration remains open.

Source paths below start in `book/kern/devloop/` in the repository named above. Run records start at the repository root.

## Desktop environments and execution boundaries

A **service** is a named destination for requests. Many services run as separate programs. The kernel itself implements some destinations, including the interface to picture storage. An environment determines how a person finds and operates those services. Consider a service with a panel that reports a measurement. Text can put the panel in its list of tiles. Classic can open the service's web page in a window. The program taking the measurement can keep running through the switch.

The distinction matters when deciding where to put new code. An alternate way to present a measurement belongs in a view. Code that reads the hardware still belongs to the service that controls it. Even a common piece of presentation policy, such as which menu group contains a service, need not require another running program.

| Environment | What the user operates | Code that implements it |
|---|---|---|
| Text | A menu, service panels and an editable prompt | `js/services/tiles`, `js/services/shell`, `js/services/session` |
| Classic | Windows, splits, tabs, saved arrangements and the Scenes controls | `js/www/desktop/classic` |
| Paper | A launcher, illustrated panels, workspaces and full-screen apps | `js/www/desktop/paper` |

Text divides its work three ways. Tiles draws the upper part of the screen. Shell edits the command line and routes input to a selected tile or the menu. Session evaluates expressions and retains variables. Replacing the prompt need not lose the session. A command that runs indefinitely need not prevent Shell from accepting the command to stop it. The kernel's `console.c` can draw text into the framebuffer independently of the browser.

Classic and Paper share a local instance of Blink, Chromium's browser engine. The local browser renders Glimmung's own pages. A separate program handles external web pages. The web service serves the same entry document at the root and at the Desk service's UI address. That document loads `js/www/desktop/main.js`. Classic starts first. Paper loads on first use. Switching to Paper leaves Classic's frames mounted, so returning to Classic preserves a running page and its window state.

One source file crosses these boundaries in a particularly simple way. `js/www/desktop/groups.js` describes how to group and search the menu. Classic imports it. The build also embeds it through `js/files.S`, and Text calls `bench.menu(typed)` in `js/services/tiles/service.js`. This shares an algorithm without sending a request to Classic every time someone types a character into the text menu.

## Switching input and presentation

Switching environments involves two decisions. Which program receives the next key? Which picture should the panel show while the destination prepares its first frame? A browser can be busy enough that these decisions occur at visibly different times.

For a keyboard switch, `switch_view` in `kernel/keys.c` examines whether the graphical desktop owns the foreground and whether Paper was selected. The normal Meta + Escape sequence goes from Text to Classic, from Classic to Paper, then back to Text. Classic and Paper have the same browser process, so naming the process alone cannot select the correct view.

A transition that needs the graphical destination to paint carries a **ticket**, a number identifying the pending switch. The event travels through the Desk service to the browser. The browser changes the view and waits across two animation callbacks. The first callback runs before layout and paint. The next gives the preceding update a chance to commit. The browser then acknowledges the ticket if the requested view still agrees with the event. Desk forwards that acknowledgement through `screen.view(ticket)`. A late acknowledgement for an older ticket cannot release a newer hold.

```mermaid
flowchart TD
    K["Keyboard switch in kernel/keys.c"] --> I["Route input to destination"]
    K --> V["Select view and issue ticket when needed"]
    V --> D["Desk relays the view event"]
    D --> B["Desktop entry point in local browser"]
    B --> C["Classic"]
    B --> P["Paper"]
    C --> A["Acknowledge matching paint ticket"]
    P --> A
    A --> H["Complete the pending view change"]
    K --> T["Independent return to Text"]
    style T fill:#d1eadf,stroke:#32735b,color:#132a23
```

A paint acknowledgement is evidence about browser progress. The panel still has to read the resulting image. The kernel separately bounds the time a transition may obscure the destination. In `kernel/passage.c` the first transition picture has 50 ms and the normal animation has a 500 ms limit. The keyboard switch does not wait inside the browser's event handler. This separation preserves a way back to Text when the browser cannot make progress.

The hardware check used `services.browser.hide()` and `show()`. With the browser hidden, `screen.desk()` returned false and the system returned the tile list and eight populated menu groups. Showing the browser restored Classic at the saved Inspect arrangement. The record in `notes/hw-runs/2026-12-30-composition-hw-text.txt` tests the software path. We traced the keyboard and ticket logic in source. Verifying physical escape from a hung browser would require a separate failure test.

## Application packaging and the desktop interface

Before the split, `js/services/desk/ui` contained 44 files. Alongside the window manager were a sound worker, generated geometry code, a drawing application, clock controls and the page that exports power measurements. That organization made a mundane question difficult to answer. If the Noise application changes how it builds a mesh, which files belong to it and which belong to the desktop that opens it?

The existing build already walks `js/www` recursively. The web service resolves an asset against the set of built-in files. Moving an app there gives it a stable address independent of a particular desktop. The service catalogue can still find Desk's one remaining UI file, `index.html`. A second web router would have duplicated the existing lookup.

```text
js/
  services/
    desk/                 Saved arrangements, pins, view events, entry document
    compositor/           Picture selection and engineering tile
    draw/                 Rendering and GPU command management
    shell/ tiles/ session/    Text environment
  www/
    desktop/
      main.js             View changes and paint acknowledgements
      placement.js        Surface geometry shared by both graphical views
      programs.js         Publish window placement and recording exclusions
      classic/            Window manager and scene planner
      paper/              Workspaces, launcher and app hosting
    apps/
      clock/ ink/         Components in the desktop document
      noise/ powerlab/    Documents loaded in frames
    glimmung-surface.js   Local browser interface to a drawing
    save.js               Shared export operation
```

The choice between a component and a document has practical consequences. Clock and Ink can mount elements directly into the desktop document. Noise creates workers by relative URL. Power Lab reads its own HTML, script and stylesheet to construct an offline report. Keeping each document beside its assets preserves those relative lookups. The generators in `host/noise` also have to write to the new directory. Otherwise the next rebuild of a worker can update a file the application never loads.

Noise used to handle Escape by finding a particular button in its parent's document and clicking it. Its audio code looked up a global object on the parent. That made the app depend on the host's markup and the name of a shared global. Paper now puts the two operations on the frame before inserting it into the document. The order matters because the app reads the audio object as its scripts start.

```js
// js/www/desktop/paper/paper-apps.js, inside show(name)
if (name === "noise") {
  frame.sound = paperSound;
  frame.leave = () => open("blocks");
}
frames.set(name, frame);
deck.append(frame);
```

Noise can request an exit with `window.frameElement?.leave?.()`. Paper decides that the destination is its Blocks view. An alternative host could return to a list of windows. The host chooses what to supply, and the scripts still run with same-origin access. A security boundary would require independent enforcement of what a client can read or change.

## Classic scene preparation

A **surface** is storage managed by the system for pictures a producer publishes. A **slot** is one physical buffer in that storage. A **revision** identifies which version of a producer's contents was selected. A **placement** says where to draw an input in the output image. This distinction lets two placements share one selected revision.

The word *composition* covers several operations. Glimmung distributes them across the following components. The service named Compositor handles only part of that work.

| Component | What it decides or executes |
|---|---|
| Classic JavaScript in Blink | Which windows appear, how to place them and when to ask for another scene. |
| Native browser, `classic::Desktop` | Which output to write, which inputs to request and when to ask for presentation. |
| Chromium Viz inside that browser | Resolve the scene into drawing operations. Glimmung can translate a supported result to a GPU batch or use Viz's software renderer. |
| Draw, a separate service | Obtain current readers and execute drawing commands into the browser's destination. |
| Compositor, a separate service | Choose among eligible pictures offered by the kernel. It also schedules the clock face and coordinates transitions. |
| Kernel surface and display code | Enforce buffer ownership, manage outstanding reads and report which labelled picture is live on the internal panel. |

The offer protocol illustrates the difference between selecting and drawing. In `kernel/surface.c`, `surface_offer` supplies a surface number, a token for this offer and the submission orders of eligible pictures. In `js/services/compositor/service.js`, `presentPictures` chooses the newest order and sends it back with the token. The kernel checks that the offer is current, the deadline has not expired and the order is one of the candidates. This decision requires no pixel addresses. See [[PROJECT REPORT - F12-OS - Choosing pictures in a userspace compositor]].

The initial proposal would put scheduling and scene planning in Compositor and prepare whole rendering jobs in Draw. Consolidating the services into one process would simplify some calls, but it would also put GPU submission and picture selection in the same program. This first step keeps their distinct permissions and lifetimes. A smaller change in Classic can answer whether its layout description stays useful while applications animate.

For the measured workload we opened two graphics producers, Pattern and Shaders, side by side and chose the thumbnail strip. Pattern occupied the large area. The strip contained thumbnails of both windows. The browser also drew the HTML surrounding the application pictures.

The setup record in `notes/hw-runs/2026-12-30-composition-hw-enabled.txt` describes submission 275, just before the four-second sample. The following table rounds its CSS coordinates to two decimal places. The source indices are local to this one prepared request.

| Placement | Source index | Selected surface and revision | Left, top | Width × height |
|---|---:|---|---|---|
| Large Pattern | 0 | 3586 @ 2555 | 383.25, 64 | 1281.50 × 1456 |
| Pattern thumbnail | 0 | 3586 @ 2555 | 2048, 138.23 | 496 × 563.54 |
| Shaders thumbnail | 1 | 1795 @ 2558 | 2048, 882.23 | 496 × 563.54 |

The native browser converts coordinates to panel pixels by scaling and rounding both edges. It divides the browser picture width in pixels by the viewport width in CSS pixels to obtain `scale`. C++ `std::round` rounds a halfway value away from zero. The compact log omits the scale for this run. For a rectangle that begins at `x` and has width `w`, the resulting width is `round((x + w) * scale) - round(x * scale)`. Two adjacent rectangles that share an edge then agree on its location. Independently rounding a width can move that edge by a pixel.

### What invalidates a plan

A surface notification can mean that Pattern has drawn again. It need not mean that a window moved. Classic accumulates reasons to redraw in a set. One animation callback consumes the current reasons. Here *damage* means a notification that some visible content may have changed. If damage arrives during an asynchronous submission, the new reason remains for the next callback.

On every attempt, `desktop/placement.js` inspects the visible frames, checks for private windows and projects the embedded surfaces and controls into desktop coordinates. Classic passes fresh numeric snapshots to `prepareScene` in `desktop/classic/scene-layout.js`. The following pseudocode describes the reuse decision.

```text
if viewport, output rectangle and options match the previous request
   and ordered window keys, rectangles and part lists match:
    return the previous plan

arrange the sources for the selected mode
for each placement in paint order:
    assign an input index on first use of its source
    emit that index with the destination rectangle and effects
serialize the compact input list and placements
retain the plan for the next attempt
```

Changing a projected clip rectangle, replacing a frame at the same coordinates, changing the selected large window or advancing an overview animation can invalidate the plan. A new revision of the same application surface can leave the plan valid. The distinction is visible in the two messages used to produce a frame.

1. **Classic to the native browser.** The retained text is the JSON body of a request to `/browser/scene`. It describes the viewport, output rectangle, ordered window keys, source rectangles, part lists, placements and execution options. A part includes an identifier and its projected rectangle. Identifier zero denotes browser-drawn content. A nonzero identifier names a surface. The request carries no selected input revisions.
2. **Browser to Draw.** When the native browser selects a direct GPU path, it inspects each surface and constructs a new `sketch` request. This message names the output slot, drawing steps and the exact input versions the browser expects. Reusing the first message grants no permission to read these versions.

The inspector assigns a local plan number whenever Classic builds a new plan. The number labels a prepared request within this desktop session. It has no meaning to the kernel.

The original guide proposed a reverse index from each source to the placements it affects. This implementation compares the whole set of source descriptions. It saves arrangement and serialization work on a hit. It still walks the document, compares the sources, sends the request and parses it in native code. For a small scene this gives a direct correctness test before attempting incremental updates.

## Reading a picture and reusing GPU commands

The same layout admits several execution paths. To understand the trace, separate how pixels reach the renderer from how the browser waits for a result.

- On a **direct** draw the GPU reads a published application buffer under a temporary read permission. Browser-drawn regions still have to be supplied separately.
- On a **copied** draw the browser builds an image of the tile in its own storage. It copies the browser background, samples current application pictures through a scratch surface and restores HTML controls in paint order. It can upload that assembled image for Draw or use Viz to render in software.
- **Deferred** describes how the browser waits. It can send a drawing request, handle other messages and finish the scene when Draw replies. Turning off deferral makes it wait for that answer in the current call.

The translator in `user/browser/echo.cc` checks the resolved Viz frame before selecting a batch. It accepts a narrow case including one pass, opaque tiles and nearest-neighbour sampling. A request to try direct drawing cannot force arbitrary content through that path.

### The interval between inspecting a picture and using it

The following failure is a possibility identified in the code. Suppose the browser sees Pattern surface 3586 at revision 2555. Pattern can publish another picture while the browser prepares its request to Draw. If Draw merely looks up surface 3586 when it starts, the GPU might read a picture different from the one the browser inspected.

The direct path handles that interval in two stages. First, `surface_peek` identifies the current picture and associates the source with the output that wants it. Second, Draw requests a **hold**, a temporary right to read a particular published slot. The kernel checks that Draw is the designated drawer of the destination, that the source is eligible and associated with that output, and that its allocation, front slot and revision still match. The allocation identifies the backing storage. The slot identifies a buffer within that allocation. The revision distinguishes successive contents even when a slot is reused.

```mermaid
sequenceDiagram
    participant B as Local browser
    participant S as Kernel surfaces
    participant D as Draw
    B->>S: Inspect current source for this output
    S-->>B: Allocation, slot, revision and dimensions
    B->>D: Submit placements and expected source versions
    D->>S: Hold the specific source picture
    alt Source still valid
        S-->>D: Read-only mapping
        D->>D: Execute drawing commands
        D->>S: Release reader
        D-->>B: Drawing result
    else Selection changed
        S-->>D: Scene source changed
        D-->>B: Direct submission rejected
        B->>B: Retry with copies
    end
```

The diagram shows one input of the deferred path. A real request can have several. In `js/services/draw/service.js`, the function `classic` builds a map by surface number. Two references to one surface must agree on allocation, revision and slot. A contradictory pair fails before drawing. Matching references require one hold. A `finally` block releases acquired readers even if acquiring another reader or running the drawing fails. The kernel can defer retirement while graphics hardware still refers to storage.

In the deferred case, `Desktop::Complete` in `user/browser/scene.h` handles a source-change rejection by disabling direct and deferred execution for that retry and resolving current pictures again. No GPU commands from the rejected request have run. The retry can therefore select fresh contents without publishing a partially drawn scene. Other failures have their own handling. The compact trace does not record enough information to ascribe every copied draw to a rejected hold.

### Two different cache keys

The JavaScript layout key answers whether the same source descriptions still belong in the same rectangles. Draw's command key answers whether the same encoded instructions can operate on the storage made available for this drawing.

Draw obtains current mappings **before** looking up the commands. The key includes the destination surface and slot, the ordered drawing steps, and the resolved input addresses and layouts, including width, height and stride. A new revision at the same address can use the same commands. The new hold is what makes that read valid. Conversely, a change of destination slot selects a different cache entry even if both input revisions stay unchanged.

The distinction is visible in the corrected hardware sample. All five rows below reused plan 42. The two revision columns refer to the same Pattern and Shaders surfaces throughout.

| Submitted label | Pattern | Shaders | Output slot | Direct reads reported | Command hit reported |
|---:|---:|---:|---:|---|---|
| 291 | 2595 | 2598 | 1 | Yes | Yes |
| 292 | 2600 | 2603 | 2 | No | No |
| 293 | 2600 | 2603 | 0 | Yes | Yes |
| 294 | 2604 | 2606 | 1 | Yes | Yes |
| 295 | 2609 | 2612 | 2 | No | Yes |

Rows 292 and 293 have identical input revisions. They differ in output slot and execution. The command hit on 293 refers to an entry for slot 0. The different slot on 292 means the two lookups, if both attempted, would consult different entries. This does not explain why 292 lacked a direct read. Row 295 is particularly informative. Draw can reuse commands that sample upload storage as well. A command hit alone tells us nothing about how the application pixels reached the GPU.

The benchmark records the truth values of `direct` and `hit`. A missing hit flag becomes false, including on a path that never attempted a command lookup. Counting false flags as proven cache misses would overstate what we measured.

### What direct reading still costs

The detailed record for submission 275 reports two direct readers, zero browser staging bytes and **2,345,328 uploaded bytes**. All three observations can be true.

The application owns the animated region. The browser draws the surrounding page and may draw controls above the application. On the direct path, `Tile::Borders` partitions the HTML around the first opaque application rectangle. `Chrome` uploads the remaining browser-owned regions. The GPU can then combine those regions with the held application picture.

The staging counter measures writes in the browser's `Copy` routine. The upload counter measures writes into upload storage. `Upload` writes four 32-bit pixels per vector and includes padding at the edges. Neither counter measures total memory bus traffic. Even the kernel can have additional work, for example making CPU-written storage coherent before importing it.

This narrows the next experiment. Record which browser-owned rectangles changed between two submissions, then count how many upload bytes belong to unchanged rectangles. A high byte count alone cannot tell us how much can safely be skipped. Controls above an animated window can themselves change, and reusing an old control image would be a visible error.

## Output ownership, presentation and input

The previous discussion concerned buffers the GPU reads. Classic also needs a buffer it can write while an earlier picture remains visible. `user/browser/scene_slots.h` gives the browser one object tracking three facts about its three-slot output.

| Field | Meaning |
|---|---|
| `writer` | The slot being filled for this submission. |
| `spare` | A distinct slot available for the next drawing, if known. |
| `pending` | The request number of a previous show that still needs a reply. |

Initially the writer is 0 and the spare is 1. After submitting slot 0, the browser takes 1 as its writer and marks the spare unknown. The previous show may reply while the browser is filling slot 1. A valid offer of slot 2 then supplies a spare. It must not change the current writer. On submitting slot 1, the browser can advance to slot 2. This is an example of a legal sequence. Real code uses the offered slot, never arithmetic on the frame number.

A **label** is a serial number the native browser assigns to an output submission. A slot can carry a different label each time it is reused. Draw writes the pixels and reports completion to the browser. The browser requests presentation. In `Desktop::Present` the order is significant.

1. Increment the browser's serial, skipping zero. Collect any outstanding reply to the previous show. The reply supplies available slots.
2. Ask the kernel to label the current writer. The kernel checks ownership and that the slot is free.
3. Read the live label. For submission 275 the result was 274.
4. Send an asynchronous show request. Once the send succeeds, save the hit rectangles under 275 and advance the writer.

The browser sends the request **before** installing the hit rectangles. The two actions are separate. The code calls `history.Keep` immediately after a successful send, with no intervening receive or input dispatch on this path. This ordering relies on the browser's message loop. It would need reconsideration if another thread could dispatch picks concurrently.

The kernel records scene labels on display buffers in `kernel/console.c`. In `kernel/display.c`, `display_scene()` reads the internal panel's live plane address, identifies the buffer and looks up its label. When `kernel/message.c` publishes a pointer event to the local browser, it attaches that observation. The hardware address tells us which buffer the display selected. It cannot establish when a particular pixel changed brightness.

The detailed record for 275 gives 7,061 microseconds of elapsed native work up to the start of presentation and 6,754 microseconds waiting for the previous show reply. The first interval can include GPU work and time awaiting messages. The second is a separate wait inside `Present`. Adding them gives 13,815 microseconds for those two intervals. It excludes unmeasured portions of the request and cannot establish the time at which the panel displayed 275.

### Delayed input

Suppose a pointer event was published with label 274 while 275 was being prepared. If the window moved, testing that pointer against the latest rectangles could select the wrong window. `scene::History` in `user/browser/scene_hits.h` looks up the event's label and walks that frame's hit rectangles in reverse paint order. The topmost matching placement supplies the window key. An expired label yields no selection. While the scene is active, `Desktop::Select` consumes a pick inside its field even when history has expired, preventing a click from reaching the unrelated page underneath.

The history holds 64 entries, matching the input queue bound. The optional Classic inspector also retains 64 attempts, but serves a different purpose. Turning off recording cannot turn off correct hit testing. For the earlier input experiment see [[PROJECT REPORT - F12-OS - Which window was under the pointer]].

## Deployment failure and measurement controls

The first native browser trial passed film playback. Its Classic strip submitted 239 pictures in about four seconds. After the application move, Clock and Ink appeared, Power Lab displayed its input form and Noise opened in its normal canvas mode. Pressing **GPU test** produced no surface.

The Room counters showed zero frames and zero failures. There was no GPU error to interpret because execution had stopped before the first request. Calling the button handler directly exposed the exception recorded in `notes/hw-runs/2026-12-30-composition-hw-noise-csp.txt`.

```text
ReferenceError: WebAssembly is not defined
    at roomMesh (http://glimmung/apps/noise/room-mesh.js:325:15)
    at setGPU (http://glimmung/apps/noise/noise.js:1046:24)
```

The HTTP response already permitted WebAssembly compilation. The missing prerequisite was in the process launch. I had selected the native image with `#!browserlayout`, omitting the arguments used by the working configuration. In `user/browser/main.cc`, `MayRunItsOwnCode` tests whether the process can create executable memory. Without that permission Glimmung starts V8 in interpreter-only mode. This build exposes no WebAssembly in that configuration.

Restoring `#!browserlayout 1500 code` for the trusted local browser restored the runtime. External page policy stayed unchanged. Room then published surface 1026 and Tuner published 1282. The save script now checks for WebAssembly. The app test goes further by using the compiled module and observing an actual surface.

A playback test exercises the decoder and presentation path. It cannot establish that an unrelated runtime can compile an application's geometry program. If repeating this deployment, I would exercise one real consumer of each required runtime facility before recording a performance baseline.

### Interpreting the runs

The collection script selects strip mode, lets it settle, then records submissions for approximately four seconds. It computes the rate from the intervals between the first and last observations. The stationary control uses separate HTML tiles. These are short observations of the same laptop across changes in code and launch configuration.

| Run | Submissions | Submissions/s | Direct flag | Layout reuse | Stationary label over four seconds |
|---|---:|---:|---:|---:|---|
| Before the change | 238 | 59.09 | 230 | Uninstrumented | 385 → 385 |
| First trial, interpreter only | 239 | 59.39 | 238 | 239 | 386 → 386 |
| Revised desktop, WebAssembly enabled | 235 | 58.51 | 226 | 235 | 548 → 548 |

Compare stationary labels within each run. The browser assigns them locally, so their absolute values do not measure differences between runs. The evidence files share the prefix `notes/hw-runs/2026-12-30-composition-hw-`. The table uses `before.txt`, `film.txt` and `enabled.txt`. The additional `quiet.txt` check left the label at 1037 for four seconds with recording enabled. The hidden Pattern producer could still advance. An unchanged desktop label establishes neither zero CPU activity nor a power saving.

In the corrected sample the selected revision pair changed on 227 of 234 consecutive intervals. All 234 later rows observed the preceding submission's label as live, with zero exceptions. Those observations establish repeated use of the plan while the inputs changed. They do not measure physical scanout. The browser configuration changed between trials, so the table also cannot isolate a throughput effect of retaining the plan.

A separate earlier test compared 25 output pictures with software rendering across all three slots. I initially read zero in the background-difference column as zero differences overall. The total difference count had a median of 509 pixels per frame and a 95th percentile of 514. The counts consistent with nearest-neighbour sampling ties had the same median and 95th percentile. A destination pixel centre can fall exactly between source pixels, allowing two samplers to choose different neighbours. The saved `pixels.txt` contains percentile summaries. It cannot establish that all differences in every frame were ties. This sampling test concerns how source colours are chosen inside a rectangle, a separate operation from rounding its destination edges.

## Remaining architectural work

The source split answers where to change the desktop or an app. It leaves three concrete design questions for the next iteration.

1. **Who enumerates visible content?** Shared placement code still recognizes Classic's window container and Paper's launcher. Each environment could supply its visible frames and overlays while a common implementation projects coordinates and clips. A new layout should be testable without adding another desktop selector to shared geometry code.
2. **Who owns the scene lifetime?** The browser still owns Classic's output, input history and much of its execution policy. Moving execution to another process requires a narrowly delegated right to use the intended destination and source versions. Moving a directory does not transfer that authority.
3. **What work survives a content-only update?** Prepared render graphs, a shared visibility-aware scheduler and an index of affected placements remain proposals. The retained request gives us a point of comparison. Any change must preserve the checks on source revisions and slot ownership as well as produce the right picture.

The source snapshot spans `eb25378` (output ownership), `d9f6f2c` (layout reuse and tracing), `3de4a1b` (application packages) and `977f120` (desktop separation). The deployment and app evidence is in `notes/hw-runs/2026-12-30-composition-hw-code.txt`. The original design and the investigation diary are under `ttmp/2026/12/30/F12-COMPOSITION--a-unified-retained-graphics-and-composition-architecture/`. The guide's sections 14.1 and 14.2 distinguish the measurement work from the wider migration. For the preceding experiments, see [[PROJECT REPORT - F12-OS - What it costs to draw a live thumbnail]] and [[PROJECT REPORT - F12-OS - When reusing the drawing saved no work]].

## Reproduce the distinction between layout and command reuse

On the laptop, expand the Compositor engineering tile in Classic and enable **Record frames**. Open two live applications side by side, choose **Scenes**, select the strip, then choose **Done**. Return to Compositor and press **Read trace**. Expand two rows. Look for the same plan number with changing revisions. The trace also shows the output slot and the previously live label. The exact numbers depend on the running desktop.

For a deterministic check, run this Python fragment from the root of the F12 repository at the recorded revision. It reads the saved sample without contacting the laptop. The sample starts at label 277 and ends at 511. The zero-based column indices come from `scripts/03-classic.py` in the ticket.

```python
import json
from collections import Counter
from pathlib import Path

log = Path("notes/hw-runs/2026-12-30-composition-hw-enabled.txt")
line = next(s for s in log.read_text().splitlines() if s.startswith("samples "))
rows = json.loads(line.removeprefix("samples "))
assert len(rows) == 235
assert all(row[8] == 42 and row[9] for row in rows)
# Compare each pair of successive observations.
pairs = list(zip(rows, rows[1:]))
assert sum(a[5] != b[5] for a, b in pairs) == 227  # revision pairs
assert all(a[1] == b[2] for a, b in pairs)        # submitted, then live
# Column 10 records direct reading. Column 7 records a command hit.
print(Counter((row[10], row[7]) for row in rows))
```

| Direct flag | Command hit flag | Submissions |
|---|---|---:|
| Yes | Yes | 218 |
| Yes | No | 8 |
| No | Yes | 1 |
| No | No | 8 |

A “No” means the flag was false or absent. All four combinations occur under one plan. To explain why row 292 took a different path from 293, the next capture would need the native decision that rejected or bypassed direct execution. The retained plan and the observed revisions alone cannot answer that question.
