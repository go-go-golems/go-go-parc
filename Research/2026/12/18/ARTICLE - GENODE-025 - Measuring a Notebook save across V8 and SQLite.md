---
title: "Measuring a Notebook save across V8 and SQLite"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-025]
---

# Measuring a Notebook save across V8 and SQLite

An editor that displays Saved has observed the outcome of a write. To explain the cost of that write, we need to know when each component started working, what its measurement includes and how the result can be associated with the initiating request. This experiment adds that information to Notebook, a shared editor running in a native Blink window and in a host browser.

The guest runs Sculpt on base-hw under QEMU/KVM with two virtual CPUs and 8 GiB of RAM. There are three service components. The HTTP child accepts requests through lwIP. The application child serializes commands in a standalone V8 isolate. The records child runs SQLite with a private filesystem connection. The editor running inside Atlas contacts the application directly.

![Live service activity from the host browser](_assets/genode-025-activity.png)

The web view above contains both HTTP and Atlas operations. Each row is a completed application command. A background search from the desktop can appear between two foreground actions from Chrome. The counters cover the lifetime of the application process. The table contains just the most recent twelve completions.

## Choose a boundary before choosing a timer

The application can measure work between receiving a command and obtaining a database response. It cannot observe a TCP packet before the HTTP child accepts it. The records component can measure how long a database operation takes, including waits for its filesystem. It cannot measure how long a request waited in the application's Promise queue.

The instrumentation therefore uses separate local intervals. Each native timer connection exposes elapsed_us. The V8 host provides a narrow time operation to the trusted service script. The SQL host calls the timer directly. The implementation never subtracts an absolute reading from one component from a reading in another.

```text
host browser       send ----------------------------------------- receive
HTTP service              before call ---------------- after reply
application                 arrival -- start -------- finish
storage                                      run ---- return

queue interval              |----------|
application interval        |--------------------------|
storage interval                             |----------|
```

The diagram describes containment. It is not a calibrated timeline. The HTTP interval starts just before calling the application and ends when its Promise resumes. It excludes parsing, waiting for input, transmitting the final reply and repainting the browser. The application interval starts when its handler accepts the command. It includes the queue interval, the database session call, the database operation and the return to JavaScript. The storage interval surrounds Database::run. It includes statement preparation, execution, commit or rollback where applicable and construction of the database result.

Adding the four columns would count much of the same work repeatedly. A useful comparison looks at the size of the storage interval relative to the application interval for one completion. Even the difference includes several things, among them transport, scheduling and timer calls. It cannot be assigned to a kernel operation from these data.

## Correlating completions

The application owns a monotonically increasing command number for the life of its isolate. A command obtains its number before entering the serialized Promise chain. The database response returns on the single outstanding session call. The continuation that receives this response still holds the assigned number, operation and starting time. This association avoids a second lookup in the database.

The native database host attaches storageUs to its JSON result. The application removes the measurement from the document before returning the result and places it in the corresponding history row. For HTTP calls it also returns the trace identifier to the gateway. The gateway consumes the identifier and retains its own duration against that key. When a browser requests the history, the gateway joins the two short lists by ID.

```text
receive a non-inspection request
    choose a name from the supported operation vocabulary
    allocate an identifier and read the arrival time
    enqueue one continuation
        read the start time
        await the database result
        read the completion time
        increment the matching outcome counter
        prepend a record of identifiers, labels and durations
        discard the oldest record beyond the display history
        return the document result
```

An Atlas client bypasses the HTTP component. Its snapshots contain the application and storage intervals. Even for an HTTP-originated command in this view the HTTP column remains empty because the join lives in the gateway. A dash means the view has no measurement. A measured zero would have a different meaning.

![The native guest inspector after a host write and conflict](_assets/genode-025-updated.png)

## Read a measured save

The scripted test first filled the history beyond its capacity. It then created a note, retrieved an accepted revision through a save, sent a stale version, searched for a unique term and submitted an unsupported operation. The following numbers come from that run. The image at the beginning of this chapter comes from a later interactive pass. Identifiers distinguish the two sets of observations.

| ID | Action | Result | Queue ms | App ms | SQLite ms | HTTP ms |
|---|---|---|---:|---:|---:|---:|
| 21 | Create | Accepted | 0.098 | 14.891 | 14.553 | 15.367 |
| 22 | Save | Accepted | 0.093 | 13.436 | 13.124 | 13.766 |
| 23 | Save | Conflict | 0.106 | 2.266 | 1.913 | 2.565 |
| 24 | Search | Accepted | 0.077 | 1.446 | 1.151 | 1.752 |
| 25 | Unknown | Error | 0.104 | 0.173 | — | 0.581 |

For command 22 the database component measured 13.124 ms out of 13.436 ms at the application boundary, about 98 percent. The remaining 0.312 ms includes 0.093 ms of queue delay. The first place to investigate this particular write is the database and its filesystem path. A stale save took less time here. Its conditional update found no matching revision and the service returned the current document. This small set of examples cannot estimate a typical speedup or isolate a storage device latency. A separate Chromium compilation was active during the run.

## Measure inspection traffic

The editor refreshes the current search about once per second. Entering Activity substitutes a request for a snapshot. Snapshot requests increment a separate inspection count and skip both the application command history and SQLite. Otherwise a running dashboard would steadily replace the events the user came to inspect.

We compared three-second windows, enough for three scheduled refresh opportunities per active view. A probe took a snapshot at each boundary. The difference in inspection counts includes the final measurement request. Subtracting that single request gives the client snapshot counts below.

| Active views | Application commands | Client snapshots |
|---|---:|---:|
| Atlas editor alone | 3 | 0 |
| Atlas editor and Chrome editor | 6 | 0 |
| Atlas editor and Chrome Activity | 3 | 3 |
| Atlas Activity and Chrome editor | 3 | 3 |
| Two Activity views | 0 | 6 |

The idle editors perform real work. Both Activity views still use service calls, JSON serialization and painting even when the command count stays constant. This experiment measures request volume. A CPU overhead estimate would additionally require scheduling or utilization measurements and repeated controlled trials.

## Confirm the resource graph

Atlas already consumes Sculpt's component reports. Its Components panel can identify a selected child, its configured providers and clients, and its reported RAM and capability use. Selecting application showed the HTTP child and Notes as clients, records as a provider, 31.9 MiB of RAM and 79 capabilities.

![Application component and the two clients](_assets/genode-025-graph.png)

Selecting records showed the private recall filesystem among its providers, the application as its client, 12.5 MiB of RAM and 60 capabilities.

![The SQLite component and its filesystem route](_assets/genode-025-storage.png)

These are separate samples of component accounting. They do not identify live V8 objects, SQLite cache bytes or host physical residency. The graph describes configured relationships. It gives no timing for an individual call. Reading the graph alongside a completion record lets a reviewer verify which provider the code actually depends on without exporting the whole desktop state to the network.

## Bound the retained data

The history contains two groups of six rows, enough to retain a complete test sequence next to the preceding operations. A longer history would occupy more response space and extend the time during which activity is visible. The wrap test submits more records than the configured depth and verifies contiguous descending identifiers. Counters survive eviction. A fresh process starts with a new history.

Only a fixed vocabulary of operations and outcomes enters a row. An unknown operation is labeled unknown. The test put one generated marker in a note body, a query and an unsupported operation name. The marker was absent from the inspection responses and the guest serial log checked during the test. This check covers those outputs for the exercised commands. It says nothing about the confidentiality of a note returned through the editor API. The prototype has a loopback listener and no account authentication.

## Restart and review

After the test we stopped QEMU and reused the same writable overlay. SQLite opened three retained documents with a successful integrity check. The first inspection returned five accepted operations from startup, zero conflicts, zero errors and an inspection count of one. A subsequent HTTP regression run fetched the 331,925-byte page and passed the fragmented request, origin and recovery checks.

To reproduce the run, use 01-image.sh to update the prepared notebook image under a new name, boot it with the loopback forward and run 02-trace.py with the guest name. Run 03-activity.mjs while the local editor is open. Switch the guest to Activity with 04-atlas.py and repeat the host script with the inspecting argument. The graph and storage actions use the calibrated Atlas desktop. After reboot run the trace script with reset. The timing log preserves the raw microsecond values and unadjusted snapshot counts used above.

## Source and evidence

- [genode/repos/gems/experiments/services/js/app.js](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/genode/repos/gems/experiments/services/js/app.js) — Operation IDs, queue and counters
- [genode/repos/gems/experiments/services/js/http.js](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/genode/repos/gems/experiments/services/js/http.js) — Gateway duration and correlation
- [genode/repos/gems/experiments/services/src/app/records/store.cc](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/genode/repos/gems/experiments/services/src/app/records/store.cc) — SQLite interval
- [genode/repos/gems/experiments/workspace/notebook/main.tsx](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/genode/repos/gems/experiments/workspace/notebook/main.tsx) — Activity table
- [ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/scripts/02-trace.py](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/scripts/02-trace.py) — Bounded-history and disclosure test
- [ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/scripts/03-activity.mjs](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/scripts/03-activity.mjs) — Live browser workload
- [ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/sources/timing.txt](https://github.com/wesen/sculpt-lab/blob/0d17a8eb40776c253f83ef1b46f41d690a227ff3/ttmp/2026/12/18/GENODE-025--live-inspection-for-javascript-services/sources/timing.txt) — Recorded measurements
