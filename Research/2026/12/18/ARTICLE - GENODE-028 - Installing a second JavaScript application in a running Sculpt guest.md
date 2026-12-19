---
title: "Installing a second JavaScript application in a running Sculpt guest"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-028]
---

# Installing a second JavaScript application in a running Sculpt guest

Studio booted with one choice in its application selector. A browser created a task called *Keep the board separate*. A developer then sent the guest a package containing a second service, a schema, and a view. The browser offered **Tally** 496 milliseconds after the developer command started. The original board stayed selected. When the guest later booted from the same writable disk, its catalog still contained Tally and the counter still held three observations.

That sequence tests four operations with distinct effects. Installation changes which applications are available. Launch changes which one answers commands. Restart constructs fresh service state from the current package. A cold boot discards the running components and requires the guest to reconstruct the catalog from disk. This chapter follows the data that survives each step.

![The Atlas desktop after switching back to the installed counter](_assets/genode-028-atlas.png)

## The component graph stays fixed

The Studio deployment describes a fixed set of Genode children. A **child** is a component started with resources and service routes supplied by its parent. The `application` child hosts a standalone V8 isolate. A separate `http` child handles requests from the host browser. The child named `notes` runs the local Blink window, a name retained from the earlier editor experiment. Only `records` opens the files that back the application databases.

There is one active application in this deployment. Both views observe that selection. In the experiment, switching from the browser also changed the window on Atlas. To run the two applications concurrently with independent Genode resource budgets, a parent would have to manage additional children and their routes. A single supervisor suffices to study installation, replacement and durable state.

```text
Host                                     Sculpt
deploy.py -> Unix socket -> QEMU COM2 -> pc_uart -> Terminal -> application
Chrome    -> 127.0.0.1:8081            -> http    -> Report   -> application
                                          Blink   -> Report   -> application
                                                                 |
                                                               Report
                                                                 v
                                                              records
                                                                 |
                                                          private volume
```

Two paths enter the supervisor. Ordinary clients can request a snapshot, invoke a named action, choose an installed application or restart it. Installing a package conveys the ability to execute developer code. Giving every browser client that ability would change the meaning of opening the page.

## Delivering a package

The simplest installation test would place both programs in the disk image and add one to the menu on demand. That test would say nothing about delivering source after boot. A second possibility is adding an HTTP upload route. It would require a separate authorization mechanism. The lab already has a local QEMU control interface and a serial console. A second emulated serial port provides a separate channel with a familiar Genode implementation.

The launcher binds a Unix socket beside the monitor socket under a restrictive file creation mask. The first serial port continues to carry the system console. The stock x86 `pc_uart` driver owns the second port. Its policy matches a terminal session labelled `application`, selects UART index 1 and sets 115200 baud. In the log, the driver opened IRQ 3 before the supervisor printed `Studio operator connected`. These two lines distinguish a started driver from a successful client connection.

The host command runs the Studio compiler with an explicit application directory and output path. This mode builds only the package. The resulting JSON contains the manifest fields, compiled service and view, HTML fragment, stylesheet and SQL initialization program. In this run the package occupied 2,501 bytes. The JSON command occupied 2,528 bytes before its terminating newline.

```sh
sdk=repos/gems/experiments/workspace/studio
python3 -B "$sdk/deploy.py" ../life28.operator "$sdk/apps/tally"
```

The terminal supplies a stream of bytes. A single read may end in the middle of the JSON object. The native `Agent::Operator::drain` handler appends bytes across reads until a newline terminates the frame. Its storage bound comes from the 64 KiB service channel. JSON escapes newlines inside strings. The handler passes the complete command to the V8 runtime as an operator event. A promise resolves into an acknowledgement naming the installed identifier and version. The measured time to a visible choice includes the compiler, delivery, catalog update, notification and browser refresh. One sample cannot determine the contribution of each stage.

## Persistence and execution

A package identifier selects one SQLite file in the storage component. The application name grammar requires a lowercase initial letter. The supervisor reserves `_studio`, which begins with an underscore, for its catalog. SQLite stores each complete package as text.

```sql
CREATE TABLE IF NOT EXISTS apps(
    id TEXT PRIMARY KEY,
    package TEXT NOT NULL
);
INSERT INTO apps(id,package) VALUES(json_extract(?1,'$.id'),?1);
```

The bound parameter holds the serialized package. The SQL expression extracts its identifier from the same value. A separate query constructs a list of identifiers and titles ordered by identifier. The browser needs this list and the current view. It has no use for the service source or the database initialization program. The replay inspected the snapshot for both fields.

At startup the supervisor creates the catalog table, looks up the built-in Tasks package and inserts it only when absent. It then selects Tasks. This explains why the recovery test explicitly selects Tally again. The catalog persists the installed programs. Initial selection is a startup policy.

The application database for Tally contains a single counter row. Its schema uses `CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE`, so launching the package repeatedly leaves an existing count in place. The service factory also declares a local variable called `clicks`. Its count is meaningful only for that particular factory invocation.

```ts
async count() {
  await query('UPDATE counter SET value=value+1 WHERE id=1 RETURNING value')
  clicks++
}
```

The two quantities start at zero and initially move together. Their divergence after restart is the important observation. A display showing three after a restart could simply be an old rendering. A display showing three durable entries and zero local entries, accompanied by a new instance number and an independent service read, provides much stronger evidence.

![The browser before restart, with three durable observations and three entries in the current session](_assets/genode-028-tally.png)

## Sequencing a switch

The supervisor uses one promise chain for operator commands and ordinary requests. This also matches the existing runtime interface, which has one outstanding database call per client. A command that targets the active application carries the instance number seen by its sender. The supervisor compares it with the current number when the command reaches the head of the chain. A comparison made only at the time the command arrived would miss a switch already waiting in the queue.

The React shell keys the application subtree by instance. The shell keeps its event subscription while the selected view acquires fresh local state. The supervisor publishes a generation after installation even though Tasks remains active. This detail lets the selector discover the new choice without discarding the existing application.

| Observed point | Instance | Generation | Durable total | Local clicks |
|---|---:|---:|---:|---:|
| Initial Tasks | 1 | 0 | — | — |
| Task saved and Tally installed | 1 | 2 | — | — |
| Three Tally actions | 2 | 6 | 3 | 3 |
| Restart | 3 | 7 | 3 | 0 |
| Tasks and then Tally | 5 | 9 | 3 | 0 |
| Cold boot and select Tally | 2 | 1 | 3 | 0 |

The last row belongs to a new supervisor lifetime. Instance numbers can repeat across boots. They protect against stale commands within the running supervisor. A system allowing clients to retain pending commands across boots would also need an identity for the supervisor lifetime.

## Reading the evidence

The replay first tried installing through the ordinary API and observed rejection. It then delivered Tally over the operator socket, exercised the browser controls and submitted an action with the pre-restart identity. The supervisor reported `stale instance`. Reading Tasks again returned exactly the saved board entry. After stopping QEMU, the recovery run reused the writable overlay and skipped the upload command. It recorded zero application writes and recovered both data sets.

The test establishes functional data separation for cooperative packages. A trusted package runs inside the shared supervisor and can execute arbitrary JavaScript there. The packaging rules and per-identifier files do not constitute a hostile-code sandbox. The experiment also leaves power-loss testing, simultaneous applications and independent failure containment for separate investigations.

To reproduce the experiment, build the Studio profile in a prepared checkout, use the GENODE-026 boot script with a new overlay, open Atlas with the replay helper and run `04-lifecycle.mjs life28 install` with Node. Stop that VM before starting a second process with a new monitor name and the same overlay argument. Run the replay with the new monitor name and `recover`. The evidence file below contains the backing image digest, guest messages and host assertions for the measured run.

## Source and evidence

- [genode/repos/gems/experiments/workspace/studio/supervisor.js](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/genode/repos/gems/experiments/workspace/studio/supervisor.js) — Supervisor and catalog queries
- [genode/repos/gems/experiments/services/include/agent.h](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/genode/repos/gems/experiments/services/include/agent.h) — Native terminal handler
- [genode/repos/gems/sculpt/deploy/studio](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/genode/repos/gems/sculpt/deploy/studio) — Genode service routes
- [genode/repos/gems/experiments/workspace/studio/apps/tally/service.ts](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/genode/repos/gems/experiments/workspace/studio/apps/tally/service.ts) — Counter state
- [ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/scripts/01-uart.sh](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/scripts/01-uart.sh) — Driver packaging and policy
- [ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/scripts/04-lifecycle.mjs](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/scripts/04-lifecycle.mjs) — Replay and assertions
- [ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/sources/evidence.txt](https://github.com/wesen/sculpt-lab/blob/5734e96fd8becc5c42fa442032da96cfd54314aa/ttmp/2026/12/18/GENODE-028--dynamic-application-installation-launch-and-restart/sources/evidence.txt) — Boot and recovery measurements
