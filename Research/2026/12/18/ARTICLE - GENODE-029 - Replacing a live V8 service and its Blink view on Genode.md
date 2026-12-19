---
title: "Replacing a live V8 service and its Blink view on Genode"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-029]
---

# Replacing a live V8 service and its Blink view on Genode

The counter in Studio displayed three observations. While the application was running, a developer changed its service from adding one to adding five, edited the React view and HTML header, and changed the accent color from green to purple. The new button appeared in an existing Chrome document and in the Blink window on the Sculpt desktop. The value still read three. One click advanced it to eight.

The strongest result came from repeating the experiment. One replay stopped before the replacement even began. It had clicked an enabled button at the same time as a background read. The service never received the command. Reproducing that ordering required a different test from the one used to verify deployment. This article describes both tests and the two independent sequencing problems they exposed.

![Tally running in the original desktop window after service and view replacement](_assets/genode-029-atlas.png)

## What stays alive during a change

The application runs in a standalone V8 component on x86-64 Sculpt with the base-hw kernel. The guest has two virtual CPUs and 8 GiB of RAM. The browser on the host communicates with a separate V8 HTTP component. On the desktop, a Blink host owns the local document and its native GUI session. Both clients obtain a snapshot of the same active service. A fourth component owns the SQLite files.

A package supplies a service factory, a view component, an HTML fragment, stylesheet, schema and metadata. A factory invocation creates the service object and the closure containing its transient state. The package can be replaced without replacing the isolate. The shared document can replace the mounted React subtree while retaining the Redux store, transport callbacks and native bindings.

This choice determines which edits can be tested quickly. Changing the increment, button text or package CSS uses the live deployment path. Changing the shared transport code still requires a new shell document. The investigation used a new image for the shared client correction described later. The measured intervals for application replacement begin after the corresponding image has booted.

| Object | Lifetime in this experiment |
|---|---|
| QEMU process and Genode children | Run continuously during the update |
| Chrome document | Keeps its identity and event subscription |
| Active service | New instance for each launch or replacement |
| React package root | Remounts when the instance changes |
| Catalog record | Updated with the complete versioned package |
| Counter row | Remains in the database selected by the stable package ID |

## From source to a candidate

The developer runs the same compiler used by the original installation. The deployment command takes the active package directory and the Unix socket connected to the guest's second serial port. The switch `--reload` selects replacement. An explicit invocation makes the boundary between edits and publication observable. An automatic file watcher would have to decide when a related group of edits was complete.

```sh
sdk=repos/gems/experiments/workspace/studio
python3 -B "$sdk/deploy.py" --reload ../proof29.operator "$candidate"
```

Here `candidate` refers to a modified copy of the Tally directory. The replay creates it under the ticket's ignored local directory. It changes the manifest version from 1 to 2, keeps the identifier `tally`, and leaves the schema text unchanged. A type-only import in the TypeScript program disappears from the executable bundle. The workspace uses TypeScript for static checking and esbuild for packaging. The one-shot deploy command compiles the supplied source. It does not run a complete workspace type check for an arbitrary external directory.

The critical service edit changes a single SQLite expression.

```sql
UPDATE counter SET value=value+5 WHERE id=1 RETURNING value
```

The action still increments its closure-local click count by one. A single click should therefore yield a durable increase of five and a local increase of one. This makes a change in server behavior independently visible even if a new view displays misleading text.

![The original version in Chrome with the stored total of three](_assets/genode-029-before.png)

## Ordering the replacement

The native terminal handler delivers the operator command to the same supervisor that handles normal application requests. The supervisor serializes both sources on one promise chain. It checks the candidate against the active package when the operation reaches the front of that chain. A separate deployment queue would allow an ordinary save to run between inspection of the old state and publication of the new one.

```text
operator                  supervisor                   SQLite owner
   | complete package          |                            |
   |-------------------------->| validate id/version/schema |
   |                           | construct new service      |
   |                           | read candidate snapshot -->|
   |                           |<--------------------- data |
   |                           | replace catalog record --->|
   |                           |<------------------ success |
   |                           | select new instance        |
   |                           | publish generation         |
   |<--------------------------| acknowledge version        |
                               |
                       Blink and Chrome read
                       the new snapshot
```

The supervisor requires a strictly higher version of the active identifier. It compares schema strings exactly. Even a formatting change can prevent replacement. This deliberately small compatibility rule avoids running a migration inside a code update. Independent schema migration needs an explicit policy for old data and old clients.

The function `prepare` constructs a service using the query function for the same database. The supervisor calls its snapshot method before updating the catalog. This catches a service that requests a nonexistent column. The normal launch path can initialize the schema. Reload skips initialization because the active package has already opened the database.

After the catalog update completes, the supervisor updates the displayed choice, selects the new service, increments the instance number and publishes one change generation. The browser receives an event through the existing server-sent event connection. The native client receives a change callback through the existing Genode watch. The clients read the current snapshot and render the new package.

The implementation assumes trusted factories and read-only snapshot methods. A factory with side effects, a snapshot that writes data or a component that throws when React renders it would require additional containment. A successful preflight checks the exercised service read. It cannot validate all future actions or all possible view states.

## Three failed candidates

The replay deliberately changed the source in three ways before submitting the successful revision. After each rejected attempt it requested a complete snapshot and compared it to the original. It also checked that the running page still displayed three.

| Edit | Detection point | Observation |
|---|---|---|
| Unmatched closing parenthesis in the service | Host compiler | `Unexpected ")"` |
| Rename a table in the schema | Supervisor compatibility check | `schema change requires migration` |
| Read an absent column | Candidate snapshot in the guest | `database` in the guest log |

The operator tool reported rejection for the last two attempts. The guest log separated the causes. This distinction is useful when diagnosing a failed development cycle. A host compiler error occurs before opening the socket. A guest rejection demonstrates that a candidate reached the running supervisor.

## Measuring continuity

The host replay stored a random marker on the document object and counted frame navigation events after initial load. It inspected the header text, heading, computed CSS color and displayed value after replacement. The marker survived, and the navigation count stayed at zero. The view changed from RGB (44, 94, 84) to (97, 71, 128). A command using the previous instance produced `stale instance`.

| Point in the final live run | Package | Instance | Generation | Total | Session clicks |
|---|---:|---:|---:|---:|---:|
| Before deployment | 1 | 5 | 9 | 3 | 0 |
| New package selected | 2 | 6 | 10 | 3 | 0 |
| First action | 2 | 6 | 11 | 8 | 1 |
| Cold boot and selection | 2 | 2 | 1 | 8 | 0 |

![The unchanged browser document displaying the replacement service result](_assets/genode-029-after.png)

The identity script ran on each side of the live update. Both captures reported QEMU process 1547122, one supervisor startup and one local Blink startup. The SHA-256 digests of the backing image and five staged native executables matched byte for byte. The executable set comprised the V8 host, storage owner, Blink window, Atlas shell and UART driver. The writable overlay was expected to change. It contains the catalog and the application database.

The final command sent a 2,577-byte package in a 2,603-byte JSON frame before the delimiter. The host measured 1,156 milliseconds from starting the deploy command until the browser assertions completed. The earlier run measured 646 milliseconds. These samples include compilation, delivery, guest work, browser refresh and automation overhead. The shared client changed between runs and a separate Chromium compilation was active on the machine. These measurements establish working development cycles. They cannot isolate the cost of a particular component or establish a typical latency.

## A click during an outstanding read

The original client allowed one outstanding request. During an ordinary command it also marked the controls busy. A background subscription refresh could occupy the transport while the controls remained enabled. If the user clicked during that read, the original early return in `exchange` resolved the command as false. The application saw no write.

The regression test replaces the browser's fetch function for one read. An independent action first updates the database. Its change notification causes the page to request a snapshot. The test holds that request, clicks the button and explicitly releases the read. This creates the required ordering without estimating network latency.

```text
independent write -> notification -> hold read
                                      |
                                user clicks
                                      |
                                  release read
                                      |
                         send remembered command
                                      |
                             refresh if needed
```

In the failing run the original service advanced from zero to one on the independent write and stayed at one after the click. The corrected client retains one command with its original instance and promise resolver. It sets the busy state as soon as it accepts the command. On completion of the read it runs the saved command before any coalesced refresh. One slot matches the UI's existing rule that only one user command is pending. Keeping the original instance allows the supervisor to reject a click if a replacement intervenes.

After cold recovery, the new service started at eight. The independent write advanced it to thirteen. The concurrent click advanced it to eighteen. The different increments reflect the two package versions. The invariant is that both accepted actions contribute exactly once in this controlled test.

## Reproducing the result

Use a fresh Studio overlay and run the GENODE-028 lifecycle replay in install mode. It leaves Tally active with a total of three. Capture the identity script output, run the GENODE-029 reload replay and capture the identity again. Compare both outputs before ending QEMU. Start a new guest using the same overlay and pass `recover` to the reload replay. Finally run the overlap test, which intentionally changes the stored total.

The experiment covers trusted local developer packages, one selected service and a compatible database. Preserving unsaved edits across arbitrary revisions would require a transfer protocol between views. Changing a schema needs its own migration procedure. Running mutually untrusted packages would require stronger separation than a shared V8 supervisor provides.

## Source and evidence

- [genode/repos/gems/experiments/workspace/studio/supervisor.js](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/genode/repos/gems/experiments/workspace/studio/supervisor.js) — Preparation, catalog update and activation
- [genode/repos/gems/experiments/workspace/studio/deploy.py](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/genode/repos/gems/experiments/workspace/studio/deploy.py) — Package compiler invocation and serial transport
- [genode/repos/gems/experiments/workspace/studio/client.tsx](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/genode/repos/gems/experiments/workspace/studio/client.tsx) — Shared client and pending command
- [ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/01-reload.mjs](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/01-reload.mjs) — Application edits, negative tests and cold recovery
- [ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/02-identity.sh](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/02-identity.sh) — Process, executable and image measurements
- [ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/03-overlap.mjs](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/scripts/03-overlap.mjs) — Deterministic read and click ordering
- [ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/sources/evidence.txt](https://github.com/wesen/sculpt-lab/blob/4d3fca78b4d5f7b7fc95f8bdfaf8be41d6fffafc/ttmp/2026/12/18/GENODE-029--hot-reloading-javascript-and-html/sources/evidence.txt) — Host assertions, guest traces and digests
