---
title: "Building a task board on the Studio JavaScript SDK"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-026]
---

# Building a task board on the Studio JavaScript SDK

What does a second graphical application cost after a system already runs Notebook? We can answer by drawing a boundary around the code that changes. A task has a title and a Boolean completion state. Its operations differ from the document revisions and full-text search of Notebook. The second application therefore has to replace the database schema, the command implementation and the user interface. Reusing the virtual machine alone would tell us little.

The experiment produced a 3,483-byte application package and a 319,815-byte shared HTML document. We built the native runtime for this experiment, staged the application a second time without invoking a native compiler, and compared the hashes of four executables. All four matched. The measured result establishes a reusable packaging path for this program. A later test has to establish that a package absent at boot can enter the running system.

![The task board in a native Blink surface under Atlas](_assets/genode-026-atlas.png)

## Locate the operating system boundary

A Genode session connects a client to a service selected by the parent. The parent knows which children may request network access, mutate persistent data or draw a window. The Studio deployment retains the separate nodes introduced for Notebook. One node runs standalone V8 for application logic. A second runs standalone V8 for HTTP routing and has the network session. A third component opens SQLite databases. A fourth provides Blink with a native surface.

```mermaid
flowchart LR
    B[Chrome on Linux] -->|HTTP| H[Gateway V8]
    A[Atlas surface] --> V[Blink view]
    H -->|Report| S[Studio supervisor]
    V -->|Report| S
    S -->|Report| D[SQLite owner]
    D --> F[Recall filesystem]
```

The browser and the guest view run copies of a common HTML document. The browser uses fetch. The local view calls genode.request and receives a response through genode.onstate. These environments share neither object identity nor a JavaScript heap. Each consumes JSON produced by the same application service.

The desktop still has a fixed underlying child label, notes. That label selects a recognized surface and participates in the existing close and restart policy. Studio gives the surface a new desktop caption. Selecting the task board requires no new Atlas entry for Tasks. This distinction matters if we later want an arbitrary number of simultaneous application windows. The current implementation supplies one Studio surface.

## Split the build by lifetime

A native executable changes when its host gains a new facility. A service module changes when the author changes an operation. An editor stylesheet changes when a designer adjusts a control. Requiring a complete Genode rebuild to combine those changes would make each small experiment depend on the most expensive step.

The package compiler uses the existing esbuild toolchain in the workspace. It bundles service.ts and view.tsx independently, gives each output a known module export and reads the manifest, schema, header fragment and CSS. The React implementation, Redux Toolkit store, RTK Query command path and transport remain in the common document.

| Source | Result | Consumer |
|---|---|---|
| manifest.json | Stable ID, title, version and private storage declaration | Supervisor |
| schema.sql | Idempotent table creation | SQLite owner |
| service.ts | Factory creating snapshot and action functions | Standalone V8 |
| view.tsx | React component using state, act and busy | Blink or Chrome |
| header.html and style.css | Trusted presentation resources | Shared shell |

The split has a quantitative reason. Our Report connection maps 65,536 bytes. The common document exceeds that capacity by 254,279 bytes. Keeping it in a ROM and sending the smaller module representation allows the existing connection to continue carrying commands. The compiler also checks a serialized database envelope. String quoting consumes space a second time when a package is placed inside a JSON argument.

The first image includes the initial package in the application service program. The view receives its presentation code and state. Neither the schema nor the service source is needed to render the page. A rendered task title is text supplied to React. The header fragment is trusted code from the package author. Mixing those channels would give ordinary task data a new interpretation in a browser.

## Follow a command into SQLite

A service factory takes a query interface and returns a snapshot method and a table of actions. The supervisor creates that interface with the package identifier already bound. This is the principal SDK decision. The package describes its own tables. The storage owner knows how to open a database, bind a JSON parameter and produce a JSON result. It contains no task-specific native branch.

```typescript
export type Database = {
  query<T>(sql: string, values?: object): Promise<T>
}
```

An input form sends a method name, an argument object and the instance number the user saw. The gateway checks that the top-level operation is one of the view operations. The supervisor enqueues the command on the same Promise sequence as earlier work. It checks the active instance and tests that the requested method is an own property of the action table. Inherited JavaScript properties are not application commands.

For an add operation the service trims and bounds the title. It supplies the SQL as program text and the title as a field in the separate values object. SQLite receives the serialized values through sqlite3_bind_text. The statement obtains the title with json_extract. The tests included both a straight apostrophe and a typographic apostrophe. The exact titles survived round trips.

```text
click Add task
    dispatch the RTK Query mutation
    serialize the action and the instance the editor observed
    enqueue the service method
    execute INSERT with a bound JSON argument
    return the inserted identifier
    read the sorted tasks
    return the application snapshot to the requesting view
```

The task list is deliberately small. The implementation admits forty rows with titles of at most 120 JavaScript string units. At six bytes for an escaped unit, the worst-case titles alone need 28,800 bytes. That leaves room for the task objects and measured view module in one response. This is a bound for this demonstration. A larger application should page the data and budget its own response size.

## Storage ownership and the trust model

The records component opens a file named from the validated application ID under its private data mount. It restricts attached databases, applies the current journal settings and uses the SQLite JSON functions already available in the source build. A package command runs through a connection scoped to that operation. Opening a file for each operation is simple to inspect and makes switching files straightforward. It has an additional cost on every read.

The native owner still starts its earlier Notebook database. The generic SDK request selects a separate application file. This is an incremental implementation. The service program and SQL are supplied by a trusted developer. The SDK is not designed to contain hostile code executing in the supervisor's own isolate. The browser-facing gateway rejects raw database operations, and the native storage capability remains in the records component.

## Qualification on the desktop

The prepared source tree supplied the locally built standalone V8 archive and Blink renderer. We linked the affected native hosts and reused existing Sculpt packages for the surrounding system. The image verifier checked 27 ELF files and the depot paths for Qt dependencies. The isolated full Chromium rebuild was a separate experiment and did not supply the browser for this run.

We booted base-hw on QEMU/KVM with two virtual CPUs and 8 GiB. Port 8081 on loopback served Studio while Notebook continued to use 8080. Playwright drove host Chrome to create three tasks. The same test sent an unavailable database operation and attempted an inherited JavaScript method. Both were rejected. The desktop view displayed all three titles. We delivered a PS/2 click through the QEMU monitor to the top row and checked the resulting completion field through the HTTP API.

![A new host browser reading the completed task after cold boot](_assets/genode-026-recovered.png)

A fresh QEMU process then opened the same writable overlay. The service's in-memory write count was zero, and the database still contained all three tasks with the selected one complete. A separate package-only staging command ran the workspace checks and rebuilt the document. The hashes of js_service, records, blink_window and desktop_shell compared equal before and after that command.

The remaining cost is visible even when the user stops typing. The two idle editors requested six snapshots in three seconds. Each request enters the application and runs a database query. That measurement provides a concrete reason for the next change. A view needs a way to wait for a committed change without occupying the connection it needs to edit.

## Source and evidence

- [genode/repos/gems/experiments/workspace/studio/build.mjs](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/genode/repos/gems/experiments/workspace/studio/build.mjs) — Package compiler
- [genode/repos/gems/experiments/workspace/studio/supervisor.js](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/genode/repos/gems/experiments/workspace/studio/supervisor.js) — Command and database binding
- [genode/repos/gems/experiments/workspace/studio/apps/tasks](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/genode/repos/gems/experiments/workspace/studio/apps/tasks) — Application sources
- [genode/repos/gems/experiments/services/include/database.h](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/genode/repos/gems/experiments/services/include/database.h) — Database implementation
- [ttmp/2026/12/18/GENODE-026--javascript-service-sdk-and-application-packaging/scripts/03-host.mjs](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/ttmp/2026/12/18/GENODE-026--javascript-service-sdk-and-application-packaging/scripts/03-host.mjs) — Chrome qualification
- [ttmp/2026/12/18/GENODE-026--javascript-service-sdk-and-application-packaging/sources/qualification.txt](https://github.com/wesen/sculpt-lab/blob/180180be05f352563ccb69c29acf02c4b33d5fc2/ttmp/2026/12/18/GENODE-026--javascript-service-sdk-and-application-packaging/sources/qualification.txt) — Measurements and executable hashes
