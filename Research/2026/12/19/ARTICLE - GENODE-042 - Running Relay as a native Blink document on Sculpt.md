---
title: "Running Relay as a native Blink document on Sculpt"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, relay]
tickets: [GENODE-042]
---

# Running Relay as a native Blink document on Sculpt

The first version of Relay that could answer a message inside Sculpt appeared to ignore it. I typed *hello from sculpt* into the composer and pressed Enter. The conversation pane continued to display its starting instructions. At the left of the same window, the chat acquired a new title and a preview of the answer. Both pieces of text belonged to the same JavaScript object. The two views had different rules for updating the document.

This observation localized an important problem in the port. The keyboard, model transport and message reducer had all worked. One path updated the document immediately. The other waited for a browser animation callback. A browser embedder can parse the complete page, execute scripts and display a valid first frame while omitting work needed for subsequent frames.

![The first typed exchange. The sidebar contains the reply while the center still shows starter instructions.](_assets/genode-042-hello.png)

The experiment in GENODE-042 gives a complete local HTML application a window and a service on a Genode desktop. I used Relay from Slop Computer as the first application. The source includes chat, tiled documents, a tool registry, widgets, image processing, persistence and an event inspector. This combination makes it possible to test several independent assumptions about what a web application expects from its host.

## The machine used in this experiment

Sculpt is a system built from Genode components. This run used the PC version of Genode's base-hw kernel under KVM, two virtual CPUs and 12 GiB of configured guest memory. Atlas is our HTML desktop shell. The shell receives a list of native windows and uses the Genode window manager's interfaces to position their views. Atlas itself has a Blink document.

The application runtime sits below a dedicated init component. Fleet is a JavaScript program running in a standalone V8 service that manages this init component's configuration. Installing an application records a package in a catalog. Starting an application builds a configuration from the running set and its dependencies. A windowed package normally contributes two child entries.

| Component | Program | The state it owns |
| --- | --- | --- |
| Fleet manager | Standalone V8 in js_service | Installed packages, running epochs, import checks and pending jobs |
| relay | Standalone V8 in js_service | Store operations and dispatch to approved services |
| relay_ui | Native blink_window | The document, its JavaScript realm, layout and raster surface |
| vault | Standalone V8 in js_service | Current model grants and transport state |
| Atlas | desktop_shell | Window placement, activation, minimization and the launcher |

There are two independent V8 execution environments in the application pair. Blink's V8 runs the original page code, including the event reducer and tool handlers. The worker's V8 runs a TypeScript service compiled into JavaScript. The worker has no document. A call from the page to the worker crosses a Genode service boundary. The left and right tiles of the Relay dock remain elements of one document.

The native libraries come from the lab's earlier source builds of V8 and the Chromium 122 Blink code. I recompiled the Genode integration unit and linked blink_window and desktop_shell against the prepared archive. The services were built from source against the standalone runtime. The deployment reuses the prepared Sculpt depot and toolchain. There is no Qt runtime in this application path. There is also no commitment here to provide the complete Chromium browser, its network stack or arbitrary site navigation.

## Dividing the application between ROM and a package

The existing Studio compiler bundles a worker module and a React view. A small catalog entry can carry both pieces of code. The service channel has a 65,536 byte capacity, and a package must still fit when serialized inside its request envelope. Relay's first local document occupied 860,438 bytes. Even a hypothetical wire format with zero overhead would have needed fourteen full or partial messages. The scripts also depend on the order in which the browser evaluates them.

I chose a fixed ROM for the page and the existing Studio package format for the service. A ROM here is a named read-only module delivered to a component by a Genode session. The module can be many times larger than the request used to select it. This division makes document changes a disk staging operation. A general asset service would allow installation of arbitrary pages at runtime, at the cost of a resource loader and a policy for resolving names. This test needs three known document roles, so the fixed set serves the experiment.

```text
Slop checkout                         Genode checkout
  apps/relay/index.html                 workspace/studio/relay
  style.css, js/*.js, vendor/           bindings and build.mjs
                |                               |
                +---------------+---------------+
                                |
                          staged relay.html
                                |
                   Fleet runtime ROM requirements
                                |
        +-----------------------+----------------------+
        |                                              |
 relay_ui opens /index.html                   relay starts from catalog
 Blink and page V8                            service.ts and schema.sql
        |                                              |
        +------------ Report session "call" -----------+
```

The initial Slop inspection used revision `a96d1eb5`. The upstream checkout advanced during the experiment. Comparing the two application directories against `6932c8d6` yielded no file changes. The package builder reads those directories at build time. A copy of the Slop repository is therefore a build input even though the running desktop reads no files from the host source tree.

### The document builder

The source is in [relay/build.mjs](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/build.mjs). Follow one entry point from the original HTML. A classic script may declare a top-level constant consumed by a later script. Combining the scripts as individually wrapped modules changes the lexical scope of those declarations. Relay's inline initialization of STARTERS, for example, expects RelayCore to exist. The builder preserves the original execution order and keeps the classic scripts in their original realm.

For explicitly marked module inputs the builder uses esbuild to resolve local imports at build time. I tested local module bundling separately. The live Relay entry uses classic scripts. The supported input is a reviewed local app with the tag forms used by this source revision. The implementation reads the known stylesheet, includes the PDF library and embeds source text required by the HTML exporter. The builder has no general HTTP resource fetcher.

Two kinds of escaping are significant. A closing script tag in an embedded JavaScript string can terminate the HTML element, even while the JavaScript parser would still consider it part of the string. The builder escapes such occurrences. Text intended for the exported viewer is serialized as JSON with less-than characters escaped. Additionally, the replacement function used to insert an entire script returns a string from a callback. JavaScript string replacement otherwise interprets special dollar sequences in the replacement.

A second change selects the original light colors. The upstream stylesheet uses `light-dark()` inside custom properties. The embedded build applied the geometry correctly but dropped the color values. The builder resolves the particular hexadecimal and RGB forms used by this stylesheet and checks for any unresolved calls. The current package therefore has a fixed light theme. The two images below show the effect on the separation between the sidebar, tabs and command buttons.

![The first package beside Tasks. Only the Relay window received the custom entry document.](_assets/genode-042-two.png)

![The final image after a clean launch with the light palette, active controls and Quick note in the Atlas bar.](_assets/genode-042-clean-desktop.png)

### Resolving the two ROM labels

The usual Studio page and Relay both read a file called `/index.html`. The Genode worker creating the configuration can choose their contents independently. In [fleet/policy.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js), the graph builder emits the specific ROM routes before the general route. For the Relay UI it maps `index.html` to `relay.html` and `role` to `relay.role`. Desktop Notes and the isolated preview get corresponding names. A conventional app such as Tasks retains the Studio page.

The native program reads the role, selects the window dimensions, initializes the GUI buffer and starts Blink. Relay uses 1440 × 900 on a 1920 × 1080 display. This leaves room for the Atlas bar and the window title while allowing the default three-pane layout. The pixel dimensions of the preview and Notes window are 800 × 768.

The desktop screenshot showing Tasks beside Relay matters because it exercises both policies in the same configuration. A successful Relay frame alone would also be consistent with replacing Studio's default page for every app.

## What crosses the Report session

The document sees a small native binding with a request function and an asynchronous state callback. A single outstanding request occupies the window's Report client. The page can issue several promises during initialization. Loading the workspace and refreshing model limits, for example, do not have to be programmed as one serial operation in upstream Relay.

[relay/channel.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/channel.js) serializes physical requests. It stores the resolver for the active call. A state response is parsed and delivered to that resolver, and the queue can advance. The next request still runs if a previous promise was rejected. A separate change notification has no response payload and must leave the pending resolver untouched.

```text
call(target, payload)
    append work to the page queue
    encode the complete JSON envelope
    check byte count against the native channel
    remember the active request's completion functions
    call genode.request and wait for topic "state"

on a response
    remove the active completion functions
    parse the reply
    resolve the value or report the error to that caller

on a change notification
    tell the subscribed application its state changed
```

The contents are data. A request names a destination from a small set and a payload for that destination. The worker chooses the implementation. A page-provided string cannot select a raw SQL operation or a native session by naming it. Fleet separately checks provider calls against the worker's imports. The ordinary page channel is also distinct from the private operator socket that installs code.

The first cold start failed before the client could exercise that protocol. Serial output reported a script failure at the manager's first call to publish the graph. The script had captured the global native function at evaluation time. The native Agent constructor binds that function after evaluating the script and before delivering the start event. Capturing the function when handling start fixed the order. This also lets the disposable computation worker remove its global binding before evaluating generated code.

## From a layout update to a displayed answer

The [Blink integration unit](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/blink/renderer/document.cc) owns a Page and a LocalFrame. Painting starts with a caller-provided surface. The integration advances the document lifecycle, retrieves the paint record and plays it back through Skia. A separate native step compares the raster against the GUI buffer and publishes changed rows.

The original loop ran pending Chromium tasks and updated layout. In upstream Relay, `touch(id)` adds a dirty object ID and schedules `flush` with requestAnimationFrame. Running the general task queue and asking the layout engine to paint left this callback pending. The sidebar used a direct event listener, which explains the partial result at the start of the article.

I added the page's normal animation service call before the lifecycle update. The critical ordering is visible in this excerpt.

```cpp
app->page->Animate(base::TimeTicks::Now());
auto& view = *app->frame->View();
if (!view.UpdateAllLifecyclePhases(DocumentUpdateReason::kInspector))
  return 0;
cc::PaintRecord record = view.GetPaintRecord();
```

The window also needs a reason to present a frame when no fresh input or service message arrives. For these document roles, the existing quarter-second guest timer now requests a paint. Input and application responses can still trigger earlier paints. This is an intentionally modest idle cadence. It allows delayed UI work to become visible at the cost of raster work on an otherwise quiet desktop. A future implementation can react to Blink's scheduling requests and measure missed frames and idle CPU time.

![A document at revision two and the chat that wrote the Boot section. The Events pane is being updated in the same document.](_assets/genode-042-r3doc.png)

## Reading measurements from the final build

The release image passed the packer's file readback. Its first launch started from an empty catalog, installed the services and page packages, started the fixture and opened Relay. I matched the marker printed by the guest to the marker computed by the build, then captured the entire QEMU framebuffer.

| Observation | Value | Interpretation |
| --- | ---: | --- |
| Release entry document | 862,234 bytes | Includes the viewer and PDF library |
| First paint | 273 operations | Recorded Blink paint operations |
| Raster time | 33,113 µs | First measured rendering interval |
| Publication time | 8,749 µs | Compare, copy and presentation interval |
| Changed rows | 900 | First full window presentation |

These intervals cover one frame. They exclude earlier process construction and later asynchronous restoration. Adding them gives 41.862 ms of measured first-frame work. Treating that number as the application's launch latency would omit the wait for the worker and model limits. The browser's ready marker follows the first presentation. The document digest is computed before the logging statement is inserted, so the marker identifies the payload used to construct the file. The disk image has a separate digest.

## Reproducing the result

The prepared checkout uses the image and operator harness under GENODE-042. Run these commands from the Genode source root. The launch script starts QEMU and the private bridge in tmux, reopens the retained desktop disk if present, installs missing trusted packages and selects the explicitly labeled fixture by default.

```sh
lab=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
scripts=$(echo "$lab"/ttmp/2026/12/19/GENODE-042--*/scripts)
bash "$scripts/07-launch.sh" fixture gtk
repos/gems/experiments/workspace/studio/studio --socket ../desk42.operator.ctl list
bash "$scripts/08-stop.sh"
```

Use `none` in place of `gtk` for the headless test. The tested live configuration requires the operator's explicitly authorized Pi configuration. Live mode imports the two provider grants into the guest's memory-only vault. A private Linux process still performs the network operation and receives credentials while authorized. The model client, privileged operator and VM host remain part of the trusted system. Local page delivery does not make the entire inference path autonomous.

For the source build, `03-build.sh` operates in a prepared Genode tree. The fast adapter rebuild uses the existing thin GN archive and the original compile command for document.cc. The normal Chromium build remains necessary on a new checkout. The optional diagnostic script joins test inputs from the workbench, storage, compute and dashboard tickets. The release path omits those probes. The actual desktop test used the fixture only after a separate sequence of live provider tests on the preceding diagnostic image.

The separation between package delivery, service execution and frame scheduling is observable at each boundary. A matching document marker checks selection. A second application checks routing. A correct sidebar with a stale conversation identifies the point where the application expects an animation tick. An interactive answer after a cold restart then tests how those mechanisms work together.
