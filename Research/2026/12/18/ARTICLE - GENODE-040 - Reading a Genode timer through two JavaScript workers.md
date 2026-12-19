---
title: "Reading a Genode timer through two JavaScript workers"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-040]
---

# Reading a Genode timer through two JavaScript workers

A host request for `http://127.0.0.1:8082/samples` reaches a small HTTP server in a Sculpt virtual machine. The response contains three records. Each has a sequence number, an elapsed time in microseconds and a flag named `done`. There is no request timestamp in the response. Every measurement in the body was made by a different process from the one that accepted the TCP connection.

This distinction matters when interpreting the two intervals between those records. If a packet is delayed, the receiver sees the timestamps later. The timestamps themselves were recorded while the receiver was absent. Conversely, a delayed timer callback increases one of the measured intervals even if the eventual network request completes promptly. A test of this system needs separate observations of the producer, the interprocess calls and the network response.

![The host Chromium JSON viewer displays a GET response from the guest Web service](_assets/genode-040-samples.png)

*Figure 1. Host Chrome displaying a separate request to the guest. The browser's built-in formatter expanded the JSON. The screenshot script checked that the formatted data and the original response parsed to the same value.*

## The programs behind the response

Genode constructs a running system from components. A component receives access to other services through sessions. A parent supplies the routing rules that decide which requests can reach which providers. In our experiment one of these parents is an instance of Genode init configured by Fleet. Fleet stores packages and translates their manifests into a configuration for init.

Both Pulse and Web run as instances of `js_service`. Each instance embeds standalone V8 and receives its application code from Fleet. Pulse has no database, NIC or graphical window. Its [manifest](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/pulse/manifest.json) asks for the minimum Fleet worker budget of 64 MiB and 1,024 capabilities. Those quantities describe assigned resources. Reading the application's actual heap usage requires another measurement. Web owns the network session. It also imports three operations, one each from Pulse, Tasks and Notebook.

```text
Host                                      Sculpt guest
                                     ┌───────────────────────┐
HTTP GET /samples ── QEMU 8082 → 80 ─┤ Web                   │
                                     │ registered GET route  │
                                     └───────────┬───────────┘
                                                 │ control
                                     ┌───────────▼───────────┐
                                     │ Fleet manager         │
                                     │ grants and signatures │
                                     └───────────┬───────────┘
                                                 │ job / reply
                                     ┌───────────▼───────────┐
                     Genode Timer ──►│ Pulse                 │
                                     │ up to 60 observations │
                                     └───────────────────────┘
```

The rectangles correspond to separate processes. An ordinary JavaScript reference to an object in Pulse has no meaning in Web. The Fleet API therefore distinguishes two kinds of communication. An event listener executes in the same JavaScript environment as the code calling `emit`. A worker handle identifies a provider for a brokered call. Obtaining a handle does not start a process or create a grant. The caller needs an installed provider and the corresponding entry in its own manifest.

The packages in this lab are trusted code installed by the operator. They run with access to the JavaScript host binding in their own component. The SDK organizes that access. The stronger boundary is at the component routes and the manager, which can identify the sender from the Report session label. An API property in an ordinary JavaScript object would be insufficient to enforce isolation.

## What wakes a standalone JavaScript service?

The service has no DOM, Node event loop or browser timer global. The native [agent](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/agent.h) creates a Genode Timer connection. On the control-enabled worker path it connects the session signal to `Agent::wake`. The handler calls `event("alarm","")`. The [runtime dispatcher](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/js/runtime.js) recognizes that topic and calls the worker's `background()` function. After returning from an event, the native agent performs a V8 microtask checkpoint. This is where a promise continuation can resume once its input has become available.

The distinction between a signal and a microtask is important. Calling `Promise.resolve().then(tick)` repeatedly would keep asking V8 to run more JavaScript while draining continuations. A future observation requires a reason to return to the native event dispatcher and a reason for the dispatcher to wake later. The timer signal supplies the latter.

Two pre-existing host calls are sufficient for the scheduler.

| Host call | Meaning in a worker |
| --- | --- |
| `host('time', 0, '')` | Read elapsed microseconds from the timer session. |
| `host('alarm', delay, '')` | Ask the same session for one signal after an unsigned 32-bit delay in microseconds. |

A second application already needed this mechanism. Notebook saves a local revision and subsequently offers that revision to the indexer. If the indexer is unavailable, Notebook tries again after a delay. Two independent calls to program the same one-shot alarm could replace one another. The scheduler in [worker.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/worker.js) takes responsibility for the alarm on behalf of both the background routine and the new `after` API. Each worker has its own scheduler. Notebook and Pulse run in different processes and do not compete for a single shared alarm.

### From an absolute deadline to a native request

A service calls `after(ms, run)` using a nonnegative delay in milliseconds. The scheduler converts the request to an integer absolute time in microseconds, rounding a fractional microsecond upward. The time and the callback form an entry in a set. Removing the entry cancels a pending callback. The scheduler programs the native alarm for the earliest entry.

```text
at       = now() + ceil(ms × 1000)
first    = smallest outstanding at
delay_us = max(1, min(4294967295, first − now()))
```

The maximum delay follows from the native argument type. The minimum follows from the existing positive-delay alarm convention. If a requested deadline exceeds the representable interval, a wakeup at the limit causes another comparison with the original deadline. An early signal or a signal for an entry since removed is harmless as long as delivery checks both time and membership.

At a wakeup the scheduler takes a single reading, selects all entries due at that reading and orders them by deadline. It deletes each entry immediately before running the callback. A preceding callback can cancel a later entry from that same group. A callback that schedules another callback creates a new entry for a subsequent turn. The implementation uses a linear search to find the first deadline and sorts only the due callbacks. The examples usually have one or two pending entries. A separate native connection per entry would require more sessions and teardown code. No higher-volume scheduling benchmark was performed.

The worker serializes application operations through the promise named `work`. A timer callback can await a broker reply because the control port completes that promise independently. Awaiting another timer callback on the same worker would instead require the next turn to run before the current one completes. Application authors should return from the current callback before depending on the following turn.

### Why a timer belongs to a release

A service can be replaced while its process remains alive. During preparation Fleet constructs a candidate and verifies that its declared methods exist. Candidate initialization can itself schedule a timer. At that moment the old service still handles requests.

Each call to `prepare` therefore creates a scheduler, listener map and route table for that release. Scheduling records the deadline but only the active release may arm the native timer. Activation switches the active reference, then arms the selected scheduler. A pending native signal checks whichever release is active when its turn runs. If the candidate deadline passed during preparation, its callback becomes eligible on the first subsequent wakeup.

The [host test](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/scripts/01-host.mjs) exercises this sequence with an injected clock. It registers two timers, cancels a third and removes a listener. It then prepares a replacement and advances time beyond the candidate's first deadline. No candidate callback appears until activation. Advancing time beyond the original release's remaining deadline produces no additional event from the retired service.

## A producer with a finite history

Pulse is a small application because the existing service provides the scheduler and the broker. The TypeScript [service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/pulse/service.ts) separates production from storage. A timer emits a timestamp. A synchronous listener assigns the next sequence number and retains the record.

```ts
on<number>('sample', us => {
  samples.push({seq: ++seq, us, done: false})
  if (samples.length > 60) samples.shift()
})

function tick() {
  emit('sample', now())
  after(1000, tick)
}
after(1000, tick)
```

The observation period follows the one-second cadence of the desktop monitor. Sixty rows cover about a minute at this rate. The producer retains a count of observations, so a busy worker can cover a longer period with the same number of rows. Sixty timestamps define fifty-nine adjacent intervals.

There is an important consequence of where the scheduling call appears. Let $t_i$ denote the timestamp emitted on turn $i$. The call to `after` reads the clock again after the event listener returns. Let $c_i$ be the time from the observation to that second reading. Let $w_i$ be the time between the new deadline and the next observation. All quantities below are in microseconds.

$$
t_{i+1}-t_i = 1{,}000{,}000 + c_i + w_i.
$$

The two terms include JavaScript execution, scheduling, signal processing and any other outstanding worker activity. With this fixed-delay approach a late callback shifts future deadlines. A fixed-rate producer would instead compute its next target from an initial origin and a period index. That design also needs a rule for missed periods. Here the application wants the actual observations in order and has no use for a burst of compensating readings.

## Transferring a record across a component boundary

A consumer passes a cursor to the exported method `next`. A cursor of zero requests the oldest retained observation. Otherwise the provider returns the first retained record whose sequence exceeds the cursor. When no such record exists the provider sets `done` and returns the supplied cursor with a placeholder time of zero. The client tests `done` before interpreting the timestamp. A sequence gap can identify eviction. A cursor has meaning only within one execution of the producer.

Fleet's original method signatures described scalar arguments and results. The older Web summary still requests strings from Tasks and Notebook and decodes their JSON. A broker checking the type of such a return value can verify that a string was supplied. It cannot distinguish a well-formed application summary from a different string. Pulse prompted a small extension to the manifest language.

```json
{
  "next": {
    "args":   {"after": "number"},
    "result": {"seq": "number", "us": "number", "done": "boolean"}
  }
}
```

The [policy implementation](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js) accepts a scalar signature or a nonempty record of scalar field declarations. Field names follow the existing manifest naming rules. At invocation the validator checks an object's own keys, the number of fields and each required scalar value. Numeric values must be finite. The producer applies the additional application rule that its cursor must be a nonnegative safe integer. Restricting the schema to flat records keeps both declarations and the runtime check small. The [SDK declarations](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/api.ts) help a TypeScript caller express the expected row shape. The manager still has to inspect the actual values crossing the session.

The control protocol has a specific order. It enables the recipient to wait for work and to acknowledge the previous result in a single message.

```text
Web                         Fleet                          Pulse
                             ◄──────────────────────────── wait
call next({after:0}) ──────►
                             check grant and argument
                             assign job token ───────────►
                                                           select a row
                             ◄──────────────────────────── wait(token,row)
                             update profile
                             check result
                 row ◄──────
```

In [manager.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js), `invoke` checks a worker's grant, checks the input, awaits `dispatch` and then checks the result. The receive path updates the profile before the final type check in `invoke`. A completed provider job can therefore still produce a caller-visible type error. Conversely an invalid argument rejected before dispatch has consumed no provider job. Counting replies and checking returned values answer different questions. The test does both.

### How many messages should three rows require?

A worker has a single outstanding operation on its control connection. A push protocol would need a policy for the case where a receiving worker is still consuming an earlier row. The pull client uses an async generator. Each time the consumer asks for another row, the generator issues a single request with the latest cursor.

```js
async function* stream(method, after = 0) {
  for (;;) {
    const row = await call(method, {after})
    if (row.done) return
    if (!Number.isSafeInteger(row.seq) || row.seq <= after)
      throw Error('cursor did not advance')
    after = row.seq
    yield row
  }
}
```

The progress condition matters even with exact record types. A provider returning the previous cursor forever would satisfy the field declaration on every call. A negative host test returned that sequence and saw the client stop on the first row. A provider returning unbounded increasing sequence numbers would make progress indefinitely. The consumer still needs its own limit if it requires a bounded result.

The [Web service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/web/service.ts) registers a handler for exactly `GET /samples`. It asks for three rows and breaks as soon as the third arrives. The early break avoids even a fourth call to check for end of stream. With a newly started provider the result can contain fewer rows. This endpoint always starts at zero, so successive requests can return the **same** three observations until the oldest row is evicted. The endpoint is useful for studying transport and timing. A consumer that wants newer data must advance its cursor.

```ts
const pulse = worker('pulse')
get('/samples', async () => {
  const samples: Sample[] = []
  for await (const row of pulse.stream<Sample>('next')) {
    samples.push(row)
    if (samples.length === 3) break
  }
  return {samples}
})
```

The HTTP response is a single JSON document. The incremental stream runs between Web and Pulse. The [native listener](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/http.h) accepts the connection, parses the request, checks its host and forwards a route to JavaScript. Web serializes the route handler on the same work chain as other application methods. The host caller can ask for this particular projection of the observations. The HTTP handler supplies the provider name, method name and cursor protocol. The administrative channel that can select arbitrary installed methods remains a separate local operator socket.

## The guest experiment

The x86-64 development image ran Sculpt on Genode's base-hw kernel in QEMU with KVM, two virtual CPUs and 12 GiB of guest RAM. This was the GENODE-036 desktop integration run named `desk36`, using the `run1` image with a writable overlay. It reused the lab's previously source-built standalone V8 and Blink components. The integration build compiled the service executable. The Studio package builder compiled Pulse and Web from TypeScript. The [host test log](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/sources/host.txt) records package sizes of 1,140 and 1,164 bytes, respectively. Those sizes describe a manifest and bundled service program. They exclude the native executable and engine.

The integrated [installation script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/05-exercise.py) registered Pulse before Web, then asked the manager to start Web. Fleet resolved its imports. In the [serial excerpt](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/sources/serial.txt), Pulse becomes ready at epoch 3 and Web at epoch 5. The [operator transcript](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/sources/guest.txt) identifies Pulse as init child 4 and Web as child 7. Epochs are issued by the manager. Child IDs come from init. Their numerical values need not match.

An initial call deliberately supplied a string in the `after` field. The manager returned `argument type`. A valid direct call returned the first observation. The test also read the existing root route, which reported zero tasks and zero documents on this fresh system. A request for an unregistered path returned 404. Only then did the test take the first profile reading and ask Web for its sample response.

### Accounting for one network request

The following data came from one HTTP response. The interval column is computed by subtracting successive producer timestamps.

| Sequence | Pulse time in µs | Interval in µs | Excess over one second in µs |
| ---: | ---: | ---: | ---: |
| 1 | 1,041,540 | | |
| 2 | 2,042,050 | 1,000,510 | 510 |
| 3 | 3,043,216 | 1,001,166 | 1,166 |

A first timestamp of 1,041,540 microseconds does not establish a first timer error of 41,540 microseconds. It includes the unknown interval between creation of the timer session and scheduling the callback. The comparison between adjacent observations avoids that initial offset.

The manager supplied another pair of readings around this request.

| Pulse profile field | Before | After | Difference |
| --- | ---: | ---: | ---: |
| Completed jobs | 1 | 4 | 3 |
| Failed jobs | 0 | 0 | 0 |
| Accumulated dispatch duration in µs | 635 | 1,990 | 1,355 |

The serial log contains the three durations in order. They were 1,065, 160 and 130 microseconds. Their sum is 1,355 microseconds. These observations verify that the consumer stopped after the third row. The first call in this group took substantially longer than the other two. The transcript contains no scheduler or CPU trace to explain why.

What exactly does this duration include? The manager reads its own timer when it creates a provider job and again when it receives the reply. The difference can include time waiting for the worker to run, its application code and the message transfer. The HTTP parsing, socket polling and the caller's remaining JavaScript work lie outside those two readings. Host network latency cannot be inferred from their sum.

### Checking all retained observations

The next step used a [separate history reader](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/scripts/04-history.py) on the operator socket. It requested successive rows until it reached the end marker, checked every adjacent sequence number and verified that epoch and release were unchanged before and after the scan. The [recorded history](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/sources/history.json) contained seventeen rows. Its first three matched the HTTP observations.

| Statistic | Value |
| --- | ---: |
| Adjacent intervals | 16 |
| Shortest interval | 1,000,237 µs |
| Median interval | 1,000,475.5 µs |
| Longest interval | 1,001,166 µs |
| Elapsed time from row 1 to row 17 | 16,008,453 µs |
| Accumulated excess over sixteen seconds | 8,453 µs |

The fractional microsecond in the median arises from averaging the two central integer intervals. The clock readings themselves were integers. The accumulated excess is the last timestamp minus the first timestamp minus sixteen seconds. The longest observed interval is also the third row's interval in the HTTP response. This short sequence during a desktop launch establishes the behavior of this particular service on this run. It supplies no bound on scheduling delay under other workloads.

### Reconciling the desktop monitor

The browser issued one more HTTP request to produce Figure 1. After that request the desktop Monitor showed 25 calls attributed to Pulse. We can account for the entire count from the operations described above.

| Operation | Completed provider jobs |
| --- | ---: |
| Direct valid cursor request | 1 |
| Profiled HTTP request | 3 |
| History scan, including the end marker | 18 |
| [Chrome screenshot request](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/sources/browser.txt) | 3 |
| **Total** | **25** |

![Guest Monitor shows Pulse and Web in the same running desktop](_assets/genode-040-monitor.png)

*Figure 2. The guest desktop at 68.3 seconds of manager uptime. Pulse is child 4. Web is child 7. Monitor had joined the system after the first inspection, adding its worker and view to the earlier eleven children.*

Pulse used 31.75 MiB and 70 capabilities at this observation. Web used 34.52 MiB and 89 capabilities. These are the child resource figures reported by init. They include costs beyond JavaScript objects. Web's call count is zero even though it has served HTTP requests. The table counts jobs dispatched to each provider through Fleet. Requests accepted by Web's HTTP socket have a separate entry path. When Web reads a sample, the provider whose counter advances is Pulse.

## Repeating the measurement

The [image build](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/03-build.sh) embeds a copy of the Fleet program in ROM. Changing the shared worker or manager requires refreshing that image. Application package code can subsequently be installed through the operator. Web's import list has changed, so a fresh catalog avoids trying to apply an incompatible hot replacement. For an existing checkout with the workspace dependencies installed, run the host test from the Genode source root. Set `TICKETS` to the absolute path of the lab repository's `ttmp/2026/12/18` directory.

```sh
scripts=$(echo "$TICKETS"/GENODE-040--*/scripts)
node "$scripts/01-host.mjs"
```

The [host fixture](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/scripts/01-host.mjs) injects clocks and message ports. It exercises the real compiled application packages, the worker event dispatcher and the manager's call logic. The Tasks and Notebook summary providers are fixed test responses in this fixture. Sixty-one synthetic timer deliveries check eviction without waiting a minute. A separate long delay crosses the unsigned 32-bit native request boundary. The test verifies that a simulated unavailable indexer can retry while the long timer remains pending.

For the integrated experiment use a running [Fleet guest](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/02-boot.sh) with the applications installed and the operator socket free. Wait for at least three Pulse observations. The [measurement script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/scripts/05-run.sh) records its own output under the ticket's sources directory. A rerun replaces the local evidence files. The final step uses host Google Chrome through the workspace's Playwright package.

```sh
bash "$scripts/05-run.sh" desk36
```

The technical changes are in Genode commits `1dbb897` for record validation, `9b9d6ec` for the scheduler and worker API and `6963912` for Pulse and Web. The [intern guide](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/design-doc/01-intern-guide-to-javascript-system-apis-and-typed-messaging.md) maps the code to the native sessions. The [diary](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-040--javascript-system-apis-and-typed-messaging/reference/01-implementation-diary.md) records the build and qualification steps.

## Scope of the result

This experiment implements local synchronous events, scheduled asynchronous work, a pull protocol between existing workers and exact read-only HTTP handlers. Three delivered rows produced three completed provider jobs, and all twenty-five jobs from the run could be accounted for. A service author can now combine these operations without changing the native agent.

A continuously updated consumer would need its own cursor and a rule for detecting producer replacement. A history that survives restarts would also need durable sequence identity and storage. Arbitrary outbound sockets would require a separate network policy. None of those properties follows from the bounded read demonstrated here.
