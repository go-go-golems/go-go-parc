---
title: "Replacing periodic reads with Genode signals and browser events"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-027]
---

# Replacing periodic reads with Genode signals and browser events

During the first Studio experiment two idle editors performed six snapshot reads in three seconds. Each read crossed a component boundary, executed SQL and returned the application view and state. The cost grew with the number of open editors even when the underlying data remained constant.

In the second experiment we changed how a view learns that its data may be stale. The guest keeps one outstanding subscription for each native consumer. The HTTP gateway distributes its subscription to browser clients using server-sent events. With one guest window and two host tabs open, the number of snapshot reads during each of two three-second idle intervals was zero.

![A browser that joined after a sequence of writes](_assets/genode-027-events.png)

## Choose the information a subscriber needs

The task board shows the current contents of a database. If two writes occur before a client repaints, the board can render the latest result. No user action depends on observing the intermediate arrangement. An invalidation is sufficient. It states that a previously observed version may no longer be current. A snapshot supplies the actual user-visible data.

An audit log has different semantics. Discarding an intermediate event would change the meaning of that log. Our event transport retains the most recent generation and can coalesce several changes. It cannot reconstruct the history of a task. This choice keeps retained state independent of the length of time a client has been idle.

The application maintains a generation for accepted changes. It also counts snapshot reads and writes separately. Asking for statistics uses the supervisor but does not call the snapshot method. We can therefore examine the count without causing the database read we intend to measure.

## Why the original connection cannot wait

The Report client has a single shared dataspace. Submitting a request marks the client pending. The receiving server copies the data, arranges execution on its entrypoint and eventually places the result in the response buffer. The signal tells the client to obtain its response. A second request on that client cannot begin until the first completes.

Suppose the editor submits a request to wait until the next change. The editor may itself be the only writer. Its save now needs the same busy client. A Promise can suspend a JavaScript function, but suspending the function does nothing to free a protocol slot. The solution is to allocate a second Report session to the same provider. The editor can use one for ordinary reads and actions while the other waits for a generation change.

```mermaid
flowchart LR
    L[Local Blink] -->|actions| A[Application]
    L -->|watch| A
    G[HTTP gateway] -->|actions| A
    G -->|watch| A
    A -->|query| R[Records]
    G -->|event stream| C[Chrome tab 1]
    G -->|event stream| D[Chrome tab 2]
```

Each watch uses the existing 65,536-byte Report buffer. Only a small decimal generation is transmitted. Two additional sessions therefore require 131,072 bytes of shared payload capacity across the two subscribers, before object metadata. That is a cost of reusing the existing interface. A dedicated signal and a small shared word could reduce the memory requirement. The experiment prioritizes reusing the already exercised session and connection lifetime mechanisms.

## Registration, completion and disconnect

The difficult case occurs between a read and subscription. A client may have rendered generation 4 just as the application commits generation 5. A subscriber that merely asks to be notified of the next change can wait indefinitely with an obsolete view. Our request includes the generation the client has already observed. The provider compares that value with its current generation before deciding to wait.

```text
watch(token, seen)
    find the live session executing this token
    if seen equals current
        mark the session waiting
    otherwise
        return current immediately

changed(value)
    record the new generation
    complete every live waiting session with that generation
```

The first request uses a sentinel distinct from a decimal generation. The immediate reply supplies the first opportunity to fetch data. On subsequent replies the client arms its next watch before invoking view code. If a change occurs while the view renders, the comparison at the provider still applies.

The waiting flag belongs to the existing session. Closing the connection removes its link from the live list. A later change visits only the entries still present. The JavaScript supervisor does not keep an unbounded set of unresolved waiters. An ordinary command still enters the supervisor's serialized Promise queue. A watch is handled directly in the native request dispatcher and never occupies that queue.

## Delivering the result in two environments

The Blink host calls blink_state with the changed topic. The shared client starts an ordinary read. If a command is already outstanding it records that another refresh is due. The completion path clears the busy state and starts that read. The native renderer paints after the response has reached the React store.

A browser cannot receive the guest's native signal directly. The guest gateway records the latest generation. Each GET /events response begins with HTTP headers selecting text/event-stream. A message contains a decimal generation in a data field and an empty line. The stream stays open. Browser EventSource dispatches the message to the same refresh function used by the local view.

The gateway accepts two streams for the two-tab test and leaves two additional slots for an ordinary request and the speculative socket observed in the earlier HTTP experiment. It retains the offset of a partial send. A stream that has already sent a generation has no additional output until the value changes. A newly accepted stream receives the current value, allowing a replacement tab to obtain the current snapshot without replaying missed changes.

The socket loop still uses a timer. Eliminating periodic application reads does not establish that the guest is idle at the CPU level. The HTTP component still checks sockets. Browser reconnection, input handling, compositor activity and other system services also remain independent of the snapshot counter.

## Qualification with three views

We reused the source-built V8 and Blink archives on the two-vCPU base-hw guest and updated the affected executables and raw modules in a derived disk image. The verification script drove two independent Chrome pages. A QEMU monitor supplied guest input to the existing Atlas surface. The test read the supervisor counters before and after each idle interval.

| Observation | Result |
|---|---|
| Previous implementation with two editors | Six reads in three seconds |
| Two Chrome tabs and one native view after initial state | Three reads in total, then zero additional reads in three seconds |
| Rejected empty task | Generation unchanged |
| First accepted task | Visible in both host tabs after 125 ms |
| PS/2 click inside the guest | Both host tabs showed the selected task complete |
| Three further writes and a replacement tab | Both tabs reached generation 5 |
| Final idle interval | Read count stayed at 22 for three seconds |

![Native view after the browser burst](_assets/genode-027-changed.png)

The 125 ms interval starts at the host test's call and ends after Playwright observes the text in both pages. It includes request scheduling, storage, notification, two reads and the observation code. A single result cannot provide a latency distribution. It also does not time the guest paint. All timing for that interval comes from the same host clock.

There is a useful negative result in the native serial trace. The guest rendered generation 2 twice. The guest originated the command and obtained its result directly. Its subscription also observed the same commit and requested another read. The state converged, but the writer performed redundant work. Suppressing the second read requires comparing a completed response's generation with the invalidation already queued. This optimization is independent of eliminating periodic reads.

## Implications for package changes

A view can now respond to a committed transition without relying on a periodic database query. Launching a different application also changes what the view should render. The next experiment can reuse this signal with an additional instance identifier. The generation answers whether the display may be obsolete. The instance identifies which service is permitted to receive a command created by that display. Both are needed once applications can change during an editing session.

## Source and evidence

- [genode/repos/gems/experiments/services/include/channel.h](https://github.com/wesen/sculpt-lab/blob/2481663f5268b280db03955aabfb3080215c8d3a/genode/repos/gems/experiments/services/include/channel.h) — Live sessions and generation comparison
- [genode/repos/gems/experiments/services/include/http.h](https://github.com/wesen/sculpt-lab/blob/2481663f5268b280db03955aabfb3080215c8d3a/genode/repos/gems/experiments/services/include/http.h) — Stream framing and partial writes
- [genode/repos/gems/experiments/workspace/studio/client.tsx](https://github.com/wesen/sculpt-lab/blob/2481663f5268b280db03955aabfb3080215c8d3a/genode/repos/gems/experiments/workspace/studio/client.tsx) — Refresh control
- [ttmp/2026/12/18/GENODE-027--event-subscriptions-and-reactive-interprocess-communication/scripts/02-events.mjs](https://github.com/wesen/sculpt-lab/blob/2481663f5268b280db03955aabfb3080215c8d3a/ttmp/2026/12/18/GENODE-027--event-subscriptions-and-reactive-interprocess-communication/scripts/02-events.mjs) — Concurrent browser and guest test
- [ttmp/2026/12/18/GENODE-027--event-subscriptions-and-reactive-interprocess-communication/sources/traffic.txt](https://github.com/wesen/sculpt-lab/blob/2481663f5268b280db03955aabfb3080215c8d3a/ttmp/2026/12/18/GENODE-027--event-subscriptions-and-reactive-interprocess-communication/sources/traffic.txt) — Counters and native trace
