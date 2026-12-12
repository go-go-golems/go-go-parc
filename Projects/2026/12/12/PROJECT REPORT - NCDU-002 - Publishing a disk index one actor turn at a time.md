---
title: "Publishing a disk index one actor turn at a time"
aliases: ["NCDU-002 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/2026-12-13--ncdu-agent
branch: main
tickets: [NCDU-002]
tags: [project, slop, ncdu, filesystem, security]
status: active
---

# Publishing a disk index one actor turn at a time

A directory contains three filenames. Two are hardlinks to an 8,192-byte file, and the third describes a sparse file with a length of 65,536 bytes and 4,096 bytes allocated. How many bytes should a disk usage application display? To answer that question reliably, we first have to ask which rows are visible, when they became visible, and what each row represents.

Commit `448ddca` in the ncdu-agent repository implements the consumer of [[SLOP3-044 report]]. It runs in a private Slop instance and publishes the result of a scan after three separate operations. The operations enumerate names, account for files and propagate directory totals. Each operation can take more than one actor turn. This article explains which facts must be durable at the end of each turn.

## 1. A generation is an attempt

A Slop actor handles events against the SQL database of a store. It can schedule an alarm, a durable request for a future event. The constructor `scanner(sql, alarm, disk)` receives the existing SQL and alarm modules and the scoped filesystem module. This keeps the same accounting code executable in the Node test harness against real SQLite migrations.

A generation identifies a particular scan attempt. To see why it differs from the current result, suppose generation 7 is complete and the owner begins generation 8. The progress display should immediately reflect generation 8. The file list should still show generation 7, since a list that currently lacks the largest subdirectory would be misleading.

```text
time       latest attempt         readable result
start      7 complete             7
rescan     8 walking              7
cancel     8 cancelled            7
rescan     9 accounting           7
publish    9 complete             9
```

The distinction appears in two short SQL queries in `ncdu-app/lib/disk.js`. The latest attempt is selected by descending generation. The readable result uses the same ordering after restricting state to complete. That final restriction is the publication rule. It also makes an interrupted attempt inspectable without mixing its rows with the previous result.

## 2. Persist enough state to continue

In the fixture app, one alarm constructs an array of all entries, groups hardlinks and inserts rows. A loop that slices the array into smaller parts still runs in one event. In a large real directory the cost includes every object constructed before the loop starts.

The new migration `004_walk.sql` adds a table keyed by generation and directory path. Each row stores depth, a position in that directory and a completion flag. The index ordering supports two operations. First, find a directory that still needs enumeration. Later, visit completed directories deepest first. The application does not maintain a second in-memory list of all pending paths.

```mermaid
flowchart TD
    A[Insert root into fs_work] --> B[Pick pending directory]
    B --> C[Await metadata page]
    C --> D{Attempt and cursor still current?}
    D -->|No| E[Discard page]
    D -->|Yes| F[Write names and child directories]
    F --> G[Advance cursor and schedule next alarm]
    G --> B
    B -->|No pending work| H[Account for names]
    H --> I[Roll up deepest directories]
    I --> J[Publish root]
```

The interesting interval starts at await. The directory request can finish after the owner cancels the scan and starts another. Alarm names are unique within a store. Reusing the same name replaces its previous schedule. An obsolete continuation could therefore interfere with a newer attempt even if its SQL writes were correctly restricted to the old generation.

The continuation rechecks the generation, running state, pending path and cursor. If any differ it returns before touching the schedule. Page writes, position updates and the next alarm belong to the same resumed turn. The cancellation test holds a promise unresolved while it advances the store to the next attempt, then resolves the obsolete promise and asserts that no stale entry was written.

## 3. Account for names after discovering the set

Return to the opening example. Assume z appears first, then a on a later page. Both names have identity 1:9. Choosing the first name seen would charge storage to a directory based on enumeration order. The private index instead uses SQLite's binary path ordering. It can only decide ownership after collecting all the candidates.

For a name e with a link identity, look for another name f satisfying these conditions.

```sql
f.gen = e.gen
AND f.link_key = e.link_key
AND f.path < e.path
```

If such a row exists, e contributes a name but no unique bytes. Otherwise e contributes both length and allocation. A file with no link key always owns its own contribution. An index covering generation, key and path supports this lookup without a JavaScript array for every group.

| Name | Length | Contribution | Allocated contribution |
|---|---:|---:|---:|
| a | 8192 | 8192 | 8192 |
| sparse | 65536 | 65536 | 4096 |
| z | 8192 | 0 | 0 |
| Total | 81920 | 73728 | 12288 |

The experiment in NCDU-003's `scripts/01-index-proof.cjs` runs the arithmetic against the actual schema. The private scanner pages over entries ordered by path. Its saved accounting cursor is the last processed path. The SQL update adds direct contributions to each parent. Keeping the cursor and additions in the same transaction matters because addition is not idempotent.

The application counts encountered non-directory names. A symlink or a special file has no charged file length under this policy. Directory metadata overhead is excluded. Unique totals describe these accounting rules. They cannot predict how much space a deletion would release on a copy-on-write filesystem.

## 4. A directory can be processed and still be incomplete

Suppose the walk cannot list /demo/x/y. The application knows the directory exists. The contents are unknown. The correct answer for /demo/x is a partial total even if all its other children were readable.

An experiment against the original indexer returned coverage flags 1, 2, 2 at /demo, /demo/x and /demo/x/y. The root was visited before x learned about y. Changing that pass to deepest-first fixes the fixture. The real scanner uses the same order for totals and coverage together.

There is a second ordering issue within a single SQL batch. If we load every directory's totals in one initial query, updating a parent does not change the earlier JavaScript copy of that parent's row. The implementation selects the ordered paths first and reads a directory's current totals immediately before adding them to its parent. By the time the root is processed all descendants have contributed. That turn can publish.

## 5. Querying the result without executing an expression as code

The original workbench accepts a JSON representation of queries, including JavaScript functions serialized as source. The private actor validates each expression from its outer operation to its source and rejects executable predicates and computed grouping keys. It uses the shared SQL planner and refuses plans with residual JavaScript operations. Each request in a batch takes the same path.

A less obvious error appears in a directory named a_%. Using that string in a SQL LIKE prefix interprets both characters as pattern operators. Binding a parameter protects the SQL syntax but leaves wildcard semantics intact. The shared compiler now compares a literal prefix including the directory separator. The regression fixture places abX next to a_% and proves that querying the latter does not include the former.

The React workbench in `private-app/main.tsx` uses RTK Query to call Slop. It keys results by path, sort field and published generation, and requests immediate directories and files together. The browser renders the existing SVG treemap and byte formatter. The private actor has no file-read, synthetic verification, agent or plan actions. Its result cache lives in the page for the active query. There is no persisted copy in q_results.

## 6. What the tests establish

Run `node ncdu-app/test/disk.test.js`. The suite covers cross-page ownership and partial ancestry, a cancelled request resolved after a new scan starts, and an artificial tree of 401 directories. That last count crosses two complete 200-row accounting batches and forces a remaining row. It tests the continuation boundary rather than measuring host throughput.

The TypeScript check and browser bundle build run with `pnpm --dir private-app build`. The Node tests use the production schema, but invoke scheduled work directly. They cannot prove that a real Slop server will deliver each alarm or that owner login protects the mounted page. Those questions require the private profile in [[NCDU-003 report]].
