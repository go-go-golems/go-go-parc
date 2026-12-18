---
title: "A private SQLite database for Genode components"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-022]
---

# A private SQLite database for Genode components

The first boot reported a database containing zero documents. Two JavaScript processes created documents and revised them. We stopped the virtual machine and started a new one with the same writable disk overlay. The native storage service reported two documents and a successful integrity check. Each JavaScript process recovered its own document at revision 2.

The experiment combines three independent mechanisms. Genode routes give one component access to a writable file system. SQLite implements the transaction and maintains a full-text index. A pair of Report sessions exposes operations to JavaScript clients. Understanding the result requires examining the guarantees of each mechanism separately.

## Why one process owns the file

SQLite is a library. Calling `sqlite3_open` makes the calling program responsible for the database connection and its file operations. In a conventional installation several processes may open the same file. Correctness then depends on the operating system implementing the locking protocol used by the SQLite VFS.

Read the cases for F_GETLK, F_SETLK and F_SETLKW in `repos/libports/src/lib/libc/file_operations.cc`. The source explicitly says “file lock operations always succeed”. An application can receive an apparently successful lock result even when another component has access to the file. SQLite's [discussion of file locking](https://www.sqlite.org/howtocorrupt.html#file_locking_problems) explains the consistency risk.

We put one connection inside the native records component and give only that component a writable recall file system. It runs each operation on its own entrypoint. The JavaScript clients receive a Report session and have no route to the database directory. Restricting the file-system topology is part of the correctness argument. Opening the same file through a second independent path would invalidate it.

```mermaid
flowchart LR
    A[Standalone V8 alpha] -->|call| R[Records entrypoint]
    B[Standalone V8 beta] -->|call| R
    R --> D[One SQLite connection]
    D --> T[docs table]
    D --> X[terms FTS5 index]
    D --> J[Rollback journal]
    T --> F[Private recall volume]
    X --> F
    J --> F
```

A Script can issue named operations. It cannot supply a database path or dynamically load an extension. This is a deliberately small service API for a particular application. An unrestricted SQL session would require a policy for statements, schema changes, transaction ownership and resource budgets. The editor needs none of that authority.

## Selecting the source

The Genode tree includes a SQLite speed test. Its run file selects a different kernel target and a RAM-backed file system. We needed a database on a persistent volume on base-hw. The prepared Chromium source tree already contained SQLite 3.44.2 as an amalgamation, a C translation unit generated from SQLite's individual source files. Building this file for Genode allowed us to reuse a pinned input.

The first host build failed with undefined parser tokens, including TK_FILTER. An amalgamation can include parser tables generated for a specific feature set. Chromium's configuration omits window functions. Compiling with `SQLITE_OMIT_WINDOWFUNC` matched those tables. The host probe then reported version 3.44.2 and one FTS5 match in a JSON result.

| Build decision | Consequence |
|---|---|
| Enable FTS5 | The guest can create a full-text virtual table. |
| Omit dynamic extension loading | The endpoint does not need a loadable extension mechanism. |
| Set SQLITE_THREADSAFE to zero | One serialized connection owner must remain responsible for every call. |
| Keep temporary data in memory | Temporary work consumes the component budget. |
| Request DELETE journal mode and FULL synchronization | SQLite uses the ordinary journal path. The guest reported the selected mode as delete. |

The host and guest tests use the same amalgamation. They have different operating systems and file systems. In particular the host control opens an in-memory connection, so its journal mode is memory. A passing host control establishes the SQL behavior before the first cross-compilation. The guest test establishes more about the deployed VFS.

## A revision belongs to one row

The document table has an integer primary key, an integer revision, a folder, a title and a body. Each new document begins at revision 1. The revision becomes useful when a client supplies the version it read with its next edit. The following SQL illustrates the operation. In the implementation the parameters are extracted from one bound JSON value.

```sql
UPDATE docs
SET title = ?, folder = ?, body = ?, revision = revision + 1
WHERE id = ? AND revision = ?
RETURNING id
```

The predicate and the modification are part of the same statement. If two requests present the same previous revision, the first can advance it. The second finds no matching row. The component rolls back that attempt, reads the current row and returns a conflict. A caller can show the current document beside the user's draft and let the user decide how to proceed.

The first experiment used two distinct documents. Each writer deliberately repeated its own previous revision. It tested stale-write detection across two independent sessions. It did not rely on the timing of a race. The editor experiment uses two clients editing the same document.

The service prepares fixed SQL text and binds the entire JSON value through `sqlite3_bind_text`. A title containing an apostrophe consequently travels as data. The statement wrapper reads the returned column, copies the bytes and steps the statement to completion. The wrapper finalizes the statement using a C++ ownership object. The text returned by SQLite cannot remain borrowed across that finalization.

## Maintaining a search index

An application might update its document table, commit and then submit a separate search update. An interruption between those steps would leave search results inconsistent with the document. Here the index changes are driven by SQLite triggers in the same transaction. Inserting a document inserts an FTS row with the document ID as its row ID. Updating a document changes that row's searchable fields.

The writer searches for the original phrase after the update as well as the new phrase. A test that checks only the new phrase could miss an obsolete duplicate. The old phrase had zero matches and the new phrase had one. The query quotes the search text as an FTS phrase and doubles embedded quotation marks. The service offers literal phrase search instead of exposing the full search expression language.

The API separates document summaries from the body. A list page contains up to eight summaries. Their serialized title and folder budgets are 128 and 64 bytes respectively, excluding the surrounding JSON quotation marks. A body is limited to 2,048 encoded bytes under the same convention. These conservative limits reserve space for identifiers and JSON structure even when the earlier local editor is used. The native transport has a separate 65,536-byte bound. They are application limits for this prototype. They are not limits imposed by SQLite.

## What crossed the disk boundary

The guest has a private mount at `/data`. The records component opens `/data/notes.db`. The first run used the channel image with the records executable and the two test scripts replaced. The refresh script reads the partition offsets, writes the three files, reads each back for a byte comparison and runs a read-only file-system check before booting the derived image.

The first run created a writable qcow2 overlay. After the test completed we stopped QEMU. The second invocation used the same backing image and the same overlay. No process or JavaScript object survived the restart.

| Observation | First run | Second run |
|---|---|---|
| Count at service startup | 0 | 2 |
| Journal mode | delete | delete |
| Integrity check | ok | ok |
| Alpine writer | Saved revision 2 | Restored revision 2 |
| Tidal writer | Saved revision 2 | Restored revision 2 |

Each first-run client also tried to save a body containing 2,049 ASCII characters. The table constraint rejected it. The next valid observation and the cold read both showed the accepted revision. On the second run the test located each row by search, fetched the body and compared it with the generated Unicode text. A count alone would not detect an incorrect title-to-body association.

The measured disk image had SHA-256 `096c18417cea165852f1a7488c481bcd6aba5903b2db21530b8ff051f8d44d5a`. The logical database contents live in the overlay. Keeping only the backing image would lose the changes made by the guest.

## Reproduction and limits

In the prepared Genode tree, run the ticket's `01-probe.sh` and `04-model.sh`. The latter compiles a small host program around the same Database class. It runs a create, a conditional update, a conflict and two searches. The output in model.txt illustrates the full response shapes.

Build the GENODE-021 channel base first. Run `02-database.sh store22b` in tmux. The harness stages the SQLite variant, updates the test image and boots it. Look for the two SQL PASS messages before stopping the guest. Use GENODE-021's `02-boot.sh` with the image stem store22b, a fresh run name and the absolute path to the original store22b.qcow2. Each role should emit SQL RESTORE PASS.

The successful second boot verifies persistence after completed operations. We did not interrupt a physical storage controller during synchronization. We did not test multiple writers opening the same file, WAL recovery or a concurrent schema migration. The most useful property for the next application is narrower and directly measured. A V8 process can obtain a durable, searchable document through an ordinary Genode service without a local SQL library or a writable filesystem connection.

## Source and evidence

- [genode/repos/gems/experiments/services/include/database.h](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/genode/repos/gems/experiments/services/include/database.h) — Schema, constraints and conditional transactions
- [genode/repos/gems/experiments/services/src/app/records/store.cc](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/genode/repos/gems/experiments/services/src/app/records/store.cc) — Native connection owner
- [genode/repos/gems/experiments/services/js/store-test.js](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/genode/repos/gems/experiments/services/js/store-test.js) — Run and restore assertions
- [ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/scripts/02-database.sh](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/scripts/02-database.sh) — Guest setup
- [ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/sources/model.txt](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/sources/model.txt) — Host control
- [ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/sources/recovery.txt](https://github.com/wesen/sculpt-lab/blob/15ec93240d40de1594e182999e4453fbc8d2b754/ttmp/2026/12/18/GENODE-022--sqlite-as-a-genode-service/sources/recovery.txt) — Two boots on the retained overlay
