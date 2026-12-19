---
title: "Restoring interactive workbench updates in Relay on Sculpt"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, relay, rendering]
tickets: [GENODE-045]
---

# Restoring interactive workbench updates in Relay on Sculpt

The first message in the guest produced an unusual result. Relay's sidebar displayed the title *hello from sculpt* and the beginning of the fixture answer. The active tab had the same title. The central chat pane still said *New chat* and offered to start the first conversation. All three pieces of the interface belonged to one HTML document.

![The tab and sidebar show hello from sculpt while the central pane still shows New chat](_assets/genode-045-hello.png)

*Figure 1. The first guest capture after submission. The sidebar contains the returned fixture text. The main view still shows its empty-state prompts, and the Events view shows zero entries.*

The discrepancy identified a missing step in the native Blink host. The sidebar used a synchronous JavaScript notification. The chat pane waited for a callback registered with `requestAnimationFrame`. The Genode application was updating Blink's layout and replaying its paint operations, but its custom page host had never supplied the animation tick required to run those callbacks.

This article traces that fault from the application's state model to the renderer. It then follows a complete conversation through the agent service, an interactive tool call, the workbench and a guest reboot. The two experiments answer separate questions. Can a fresh response update the correct view? Can a fresh guest reconstruct the correct conversation from persistent storage?

## 1. Identify the components that own a visible result

Relay is an application from Slop Computer. It presents conversations, widgets, documents and generated applications in a single workbench. On Sculpt, the original page runs in a Blink client named `relay_ui`. A second process called `relay` contains a standalone V8 worker. The page draws the chat. The worker receives requests for application services. The two processes can communicate through a Genode Report request and a response signal.

Atlas provides the outer desktop. It allocates a native view to this application and can raise it, move it and send it input. The conversations and tools inside the Relay view remain DOM elements of the same Blink page. A tab switch inside Relay therefore has no requirement to launch another process. Running a generated application in a separate preview window is a distinct operation.

```text
  Atlas desktop
    │
    └── Relay window, 1440 × 900
          │
          ├── Blink page, relay_ui
          │     ├── sidebar and tab strip
          │     ├── active chat, composer and message parts
          │     └── document, widget and event panels
          │
          └── Report requests to relay
                ├── store → Records → SQLite
                ├── agent → Vault → provider transport
                ├── compute → calculation or preview service
                └── desktop → reviewed operations in Fleet
```

The build reads Slop's HTML, JavaScript and stylesheet. It inlines local dependencies and adds a page binding before the original boot script runs. The binding supplies the agent, store, local identity, assets and downloads that Relay requests. The HTML is delivered as a read-only memory object in the prepared image. The package metadata and worker supply a separate unit of installation.

There are two meanings of capability in this arrangement. A page capability is a JavaScript object offering operations such as opening a session or saving a document. A Genode capability authorizes access to a service through a particular session. Returning a JavaScript object to the page does not grant a new native session. The worker and the routes installed by Fleet determine which service handles an operation.

## 2. Why the sidebar updated first

The main in-memory object in Slop's `apps/relay/js/ui.js` is `S`. Its `objs` map contains chats, widgets and documents. The `tabs` map and layout tree determine how these objects appear in the workspace. Several views can depend on one object.

Relay maintains subscriptions by topic. The function `emit` calls subscribers immediately. The sidebar subscribes to the collection-level topic `objs` in `boot.js`. When the first message gives an automatically titled chat its name, the sending code emits this topic. The callback can redraw the sidebar immediately.

The individual chat view has a different subscription. In `chat.js`, the view installs its synchronization function under the topic `obj:` followed by the chat ID. Object changes pass through `touch(id)` in `ui.js`. The following pseudocode preserves the scheduling behavior.

```text
touch(id)
    add id to the set of changed objects
    if no callback is outstanding
        request one animation frame for flush

flush()
    clear the pending frame handle
    take the current set of changed IDs
    clear that set
    for each ID
        notify the subscribers of this object
    notify subscribers of the full list
```

A stream of text fragments can change one chat many times before the next paint. Accumulating the object IDs allows the renderer to update that chat once per supplied frame. For the mechanism to work, the host has to service the scheduled callback. If it never does, the pending frame handle remains set. A later call to `touch` adds another ID but sees the existing handle and schedules nothing new.

The initial screenshot provided a useful diagnostic. The returned fixture text in the sidebar showed that input had arrived and a response was available to the page. A tab title and a chat pane displaying different states directed attention to the two notification paths. The next question was whether the host was advancing the animation lifecycle.

## 3. Supplying a frame tick to a standalone Blink page

A full browser has machinery that schedules compositor frames. The Sculpt Blink client draws into a CPU-accessible raster supplied by a Genode application. It creates a page and a frame view and explicitly requests a paint record. The code in `blink/renderer/document.cc` is therefore responsible for steps normally driven by the browser's frame scheduler.

There are three relevant operations.

| Operation | Effect in this integration |
| --- | --- |
| `blink_pump()` | Runs pending tasks in the Chromium base run loop until idle |
| `Page::Animate(now)` | Advances the page's animation work for a supplied time and services frame callbacks |
| `UpdateAllLifecyclePhases(...)` | Brings style, layout and paint information up to date for the current document state |

The old paint routine already ran the lifecycle update. This could repaint the DOM repeatedly while the JavaScript callback that should have changed the DOM remained pending. The corrected routine advances the page before updating layout. The key sequence in commit `a3c073c` is the following.

```cpp
app->page->Animate(base::TimeTicks::Now());
auto& view = *app->frame->View();
if (!view.UpdateAllLifecyclePhases(DocumentUpdateReason::kInspector)) {
  app->Log("Blink lifecycle did not reach paint");
  return 0;
}
cc::PaintRecord record = view.GetPaintRecord();
```

The order matters. A frame callback can append message elements and change their dimensions. Running it before the lifecycle update allows the current paint record to include the resulting layout. The host then clears the Skia surface and replays the record. The application's native window compares the newly rendered raster with the previously presented image, copies changed rows and issues a framebuffer refresh covering their vertical range.

The entry points that trigger a paint are also observable in the code. A completed application response reaches `Window::response`, which delivers state to Blink and calls `paint()`. Incoming document updates can trigger a similar path. The HTML client also has an idle timer so DOM timer callbacks need not wait indefinitely for a new application response. The Studio interval is 250,000 microseconds. An idle page driven only by that interval has four scheduled opportunities to paint per second. Input and service activity can cause additional paints. This experiment establishes that callbacks run during these paints. It does not establish a fixed display refresh rate.

### 3.1 Correcting a separate color problem

Figure 1 also shows a mostly white interface with unusually little separation between the panels. The original stylesheet uses `light-dark()` to select colors. The Blink build used by the experiment did not resolve the required declarations. The builder now extracts the light value from each supported pair and checks that the generated stylesheet contains no unresolved `light-dark(` calls.

That change affects the visual presentation of an already rendered element. Supplying the animation tick changes whether the application gets a chance to create or update the element. Keeping the two mechanisms distinct helps a reviewer choose an appropriate test. A successful text update does not by itself verify contrast or the background of a selected tab.

## 4. Following a conversation through the worker

The user entry point in Relay is `sendUser(c, text, ...)`. The parameter `c` identifies the chat. If the chat is persisted but its messages have not yet been loaded, the function loads them before appending anything. The next message number depends on the current length of the transcript. Starting from an empty array for a saved chat could reuse an existing message number.

When the chat already has an active run, another submission enters the chat's queue. Otherwise the application constructs a user message, adds it to the conversation, saves it and starts an agent run. The agent message contains an array of alternative branches. Each branch contains typed parts such as text or a tool invocation. These structures let the UI combine text and structured results in one answer.

Relay computes the key for a session from the chat identifier, the selected model, the fitted reasoning level and the branch number. The key matters when switching between conversations or regenerating a reply. If a matching page session already exists, the application can reuse it. A fresh session can be seeded from the earlier transcript. Restoring persisted messages does not restore an active request to the provider.

In the Sculpt integration, the page's agent object performs a sequence of bounded requests. Its `open` method passes the session key and tool descriptions to the worker. The actual JavaScript tool functions remain in the page. The worker forwards the agent request to the Vault service. Vault handles the provider connection through its designated transport. A response returns as application events.

```text
Relay page            Relay worker          Vault and provider
    │ open(key, schemas)   │                        │
    ├─────────────────────▶├───────────────────────▶│
    │◀─────────────────────┤ session ID, fresh flag │
    │ start run            │                        │
    ├─────────────────────▶├───────────────────────▶│
    │ poll for events      │                        │
    │◀─────────────────────┤ text or tool request   │
    │ execute page tool    │                        │
    │ return result        │                        │
    ├─────────────────────▶├───────────────────────▶│
    │◀─────────────────────┤ final text, end event  │
    │ touch(chat ID)       │                        │
    │ next frame → flush   │                        │
```

A tool request is a particularly useful test of the round trip. The page must recover the declared tool by name, invoke it with the supplied input and return a result associated with the correct call ID. The implementation releases the physical request while the tool runs. That permits a tool to make another request, including one for storage, before returning the result to its original run.

## 5. A reproducible test using a deterministic provider

The diagnostic page script in GENODE-045 uses the fixture provider to exercise the same named functions repeatedly. The fixture makes it possible to specify the intended tool and arguments. It removes model variation when checking whether an object was created, a previous response was retained or the correct pane received an update.

| Step | Application action | Expected observation |
| --- | --- | --- |
| 1 | Send “Measure the current guest” | A user message and one completed agent response |
| 2 | Regenerate that response | Two branches in the first agent message |
| 3 | Request `show_widget` | A statistics widget named Experiment configuration |
| 4 | Request `create_doc` | Sculpt field notes with Boot and Presentation sections |
| 5 | Request `write_doc_section` | Revision two with text in Boot |
| 6 | Create Second session and send a separate prompt | Another chat object and a separate agent session |
| 7 | Reopen Guest inspection | The original transcript and document remain accessible |

Regeneration has a precise effect on the count. The function increments the chat's branch sequence and appends a new branch to the existing agent message. It starts a new run with the existing message as the target. The original user message remains in place. Four ordinary submissions to the first chat therefore yield eight messages, even though one answer was generated twice.

![The updated central transcript with document creation and a revision in the right pane](_assets/genode-043-r3doc.png)

*Figure 2. The central pane now shows completed tool calls and their results. The document view displays the Boot section immediately. The blank Presentation section agrees with the test input. Second session is visible both in the sidebar and in the tab strip.*

The serial transcript reports this progression.

```text
G045 turn=2 done
G045 regenerate=2
G045 turn=4 done
G045 widget=true
G045 turn=6 done
G045 turn=8 done
G045 workbench chats=2 doc=true
```

The values two virtual CPUs, 12 GiB and 1,440 × 900 pixels in the statistics tool input were supplied by the test. The widget verifies that the requested values can travel through the tool protocol and appear in a structured view. It is not a measurement of CPU or memory consumption.

## 6. Repeating the tool call with a live provider

A fixture can demonstrate deterministic execution. It cannot establish that a real model will select a tool from its description, produce usable arguments and continue after the page returns a result. A separate guest run selected the live Bling provider and asked for a statistics card.

![A live Bling response invokes the statistics tool and produces an inline widget in the Relay chat](_assets/genode-045-live-bling.png)

*Figure 3. The guest displays the provider identifier bling/q4. A show_widget invocation appears above a System specs card, followed by the completed textual answer. The right panel still displays the document from the earlier fixture run.*

Several observations distinguish this from a provider selection screen. The chat contains a returned tool call, a widget with the three values from the prompt and final prose after the tool result. The Events pane shows a second provider call and a terminal message event. The status line displays 4.90 seconds for this turn. That is the application timing for one request on this configuration. It cannot be used as a throughput benchmark for the model or the operating system.

The provider test exercises one live route. Model access is configured independently of saved application documents. A chat restored from the private store can be inspected while a new provider connection is still unavailable. This separation is especially useful when diagnosing which state has been lost after a restart.

## 7. Booting again and checking the restored workbench

The original guest ran with a writable disk overlay. After the fixture completed, a later application test added a third conversation and a generated artifact named Observatory. The next boot retained that same disk. The diagnostic script detected the existing Guest inspection conversation, loaded its messages and inspected the first agent response.

```text
G045 restore messages=8 branches=2 widget=true doc=true
```

![The restored Observatory tab, sidebar entries and revised document in Relay](_assets/genode-043-restored-workspace.png)

*Figure 4. The workspace after reboot includes three conversations, a versioned artifact and a document at revision two. The Notes card behind Relay belongs to a separate application. The Events panel is empty in the new page.*

A later image, r4, repeated the same sequence and then sent a dashboard proposal through the tool interface. That extra user message and reply raised the count from eight to ten. The next boot reported `G045 restore messages=10 branches=2 widget=true doc=true`. Comparing counts against the exact exercise in each image matters when several tests share a conversation.

The two saved branches answer a question that a screenshot of the active answer cannot settle. The interface could have displayed a regenerated response after overwriting the original. Inspecting the branch count after reboot establishes that two alternatives survived. The document flag only asserts that a document exists. The visible Boot text and revision number in the restored pane provide additional evidence about its contents.

The event panel has a shorter lifetime. Its contents describe operations observed by the current page. The recovered workspace should therefore have the older conversation while its new event list starts at zero. A useful test specifies which portions of a page are expected to survive before interpreting the screenshot.

## 8. A diagnostic procedure for future ports

When a page reports a response but a pane appears stale, start by inspecting the actual state, the relevant view subscription and the event that schedules it. A sequence of checks helps separate application logic from browser embedding.

1. Confirm that the worker received the request and that the page obtained a response. A matching title, message summary or event can supply a first observation.
2. Find the code that updates the affected view. Determine whether the application calls it immediately, on a timer or through an animation frame.
3. Trace the native path from a state delivery or input event to the frame callback, lifecycle update and paint record. Count changed framebuffer rows only after establishing that the expected DOM update ran.
4. Exercise a deterministic tool call, inspect the resulting object and verify that the current frame contains the corresponding view.
5. Restart on the same disk. Inspect the saved object and its visible rendering again using a fresh worker and page.
6. Check a live provider independently. Record the selected model ID, the tool result and the terminal event when drawing conclusions about the provider path.

The present implementation selects the light palette at build time and advances animation callbacks whenever the host paints. It does not provide automatic switching between light and dark styles or an independently scheduled high-frequency compositor. Measuring interaction latency and idle CPU cost under sustained animation would require separate instrumentation.

### Source references

- Slop Computer revision `8314bd07` contains the source in `apps/relay/js/`. Read `ui.js` for subscriptions, `boot.js` for initialization, `chat.js` for per-chat synchronization and `agent.js` for submission and regeneration.
- The [Relay integration](https://github.com/wesen/genode-sculpt/tree/0b7d003/repos/gems/experiments/workspace/studio/relay) in commit `0b7d003` contains the page builder, channel and service. GENODE-044 describes the provider and agent transport.
- The [Blink paint implementation](https://github.com/wesen/genode-sculpt/blob/a3c073c/repos/gems/experiments/blink/renderer/document.cc) and [native window](https://github.com/wesen/genode-sculpt/blob/a3c073c/repos/gems/experiments/blink/src/app/blink_window/main.cc) show the animation, page lifecycle, raster and framebuffer steps. Commit [a3c073c](https://github.com/wesen/genode-sculpt/commit/a3c073c5e10e146ed181ad76885ba6210bc59419) also resolves the source palette for this Blink target.
- The GENODE-045 ticket contains `scripts/workbench.js`, the deterministic exercise and the associated captures. GENODE-042 assembles the image. GENODE-043 records the database recovery tests, and GENODE-046 covers the generated application in its own window.
