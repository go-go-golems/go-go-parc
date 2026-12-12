---
title: "Disk usage assessment on slop — cached indexes, fluent APIs and agent-generated UI"
aliases:
  - NCDU-001 report
  - ncdu-agent deep dive
tags: [project, slop, disk-usage, javascript, api-design, agent, sqlite, ui]
status: active
type: project-report
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/2026-12-13--ncdu-agent
ticket: NCDU-001
---

# Disk usage assessment on slop

This report describes a working application that answers a narrow question — *why is this
disk full, and which of the large files on it are actually valid* — on a platform that was
not built for reading disks. The interesting content is not the application. It is the set
of decisions forced by the platform's constraints, and the way those decisions propagated
upward into a query language, a generated user interface, and an agent that has exactly one
tool.

The system is implemented. It runs on a local slop server at
`http://apps.localhost:18300/ncdu`, seeds a 1,094-file index of 117 GB, answers queries
from a cache, classifies seven kinds of damaged file, renders a dock of movable tiles,
places generated tiles into that dock, renders live cards inside chat answers, and lets a
real model drive all of it through a single `eval` tool. Sixty-five automated tests cover
the layers that can be tested without a browser.

Everything below is stated in the terms the implementation uses. Where a claim is an
estimate, it says so; where a claim is measured, the measurement is quoted.

## 1. The question, and why it is not `du`

A disk-usage tool has to answer four different questions with four different numbers, and
most tools answer only one of them. The distinctions matter because the wrong number leads
to the wrong delete.

| Number | Formula | The question it answers |
| --- | --- | --- |
| apparent size | `Σ st_size`, hardlinks counted once | how large does this look |
| allocated size | `Σ st_blocks × 512` | how much disk does this cost |
| duplicate bytes | allocated bytes of `nlink > 1` entries beyond the first path | what deleting the extra links frees |
| exclusive size | allocated, minus everything shared with another path | what deleting exactly this path frees |

A 40 GB disk image with 512 MB allocated is not a 40 GB problem. A directory whose apparent
size is 900 GB may free nothing when deleted, if the bytes are hardlinked elsewhere. And a
directory that cannot be read must not be reported as zero bytes; it must be reported as
unknown. These three cases are the reason the index has a fixed schema rather than a
generic key-value store, and they are each protected by a test.

The second half of the question is validity. A 40 GB file is worth keeping only if it is
what its name claims. The system cannot answer that from metadata alone, so it also reads
bytes — but only after stating what that read will cost. That requirement, cost before
bytes, is the single strongest influence on the entire design.

## 2. The platform, and the limits it imposes

slop hosts applications as *stores*. A store holds documents (JSON at paths such as
`tiles/big-files-7db6`), files (a versioned tree), SQL tables, a commit log and alarms. An
application is a store whose tree contains `app.json`: a page (`index.html`, running in a
browser frame on a per-store sandbox origin), an actor (`actor.js`, running on the server
in a goja JavaScript runtime), and optionally command-line verbs.

The same verb table serves the CLI, HTTP and `slop eval`. The actor is the server side of
one store, handling one event at a time, each in one transaction.

Three limits determine the shape of everything that follows.

| Limit | Value | Consequence |
| --- | --- | --- |
| one actor turn's JavaScript | 5 s, then interrupted | a filesystem walk cannot be one loop; it must be resumable |
| actor idle retirement | 60 s | nothing durable may live in module globals |
| an awaited I/O ends the turn | — | code after an `await` runs in a new turn and must re-read what changed |
| agent tool result | cut at 16,000 characters | every list the API can produce must be bounded by construction |

There is also a capability the platform does not have: the actor's `fs` module is an
in-memory tree, documented as *"never the host's disk"*, and neither `slop eval` nor
application verbs expose a filesystem. The platform cannot read a disk. That fact shapes
section 11 and the first design decision.

```mermaid
flowchart TD
    subgraph Browser["browser: sandbox origin s&lt;label&gt;.sbx/v/&lt;n&gt;"]
        UI["dock + tiles<br/>ui/*.js"]
        RUNTIME["API runtime<br/>components → IR → cache key"]
        WORKER["eval worker<br/>no DOM, no claude, RPC only"]
        UI --> RUNTIME
        WORKER --> RUNTIME
    end
    subgraph Server["slop server: actor (goja, one turn at a time)"]
        ACTIONS["actions<br/>scan · q.run · q.runMany · file.verify · tile.* · plan.*"]
        SQL[("SQLite<br/>fs_entries fs_dirs q_results findings tiles-as-documents")]
        ACTIONS --> SQL
    end
    RUNTIME -->|"claude.use('slop').call"| ACTIONS
    WORKER -->|"RPC → page → actor"| RUNTIME
    AGENT["agent capability<br/>server-held session, tools run in the page"] --> UI
```

## 3. The index

The index is one generation of one tree. A generation is written once, then read. Reads
default to the newest *complete* generation, so a scan in progress never serves half a
tree, and two generations can coexist so "what grew since yesterday" is a join rather than
a second walk.

```sql
CREATE TABLE fs_entries (          -- one row per file, symlink or unreadable directory
  gen INTEGER, path TEXT, name TEXT, parent TEXT, ext TEXT, kind TEXT,
  size INTEGER,      -- apparent
  alloc INTEGER,     -- st_blocks * 512
  mtime INTEGER, mode INTEGER, dev INTEGER, ino INTEGER,
  nlink INTEGER, link_key TEXT,   -- "dev:ino" when nlink > 1
  err TEXT,                       -- EACCES, ELOOP, ...
  PRIMARY KEY (gen, path));

CREATE TABLE fs_dirs (             -- rolled up bottom-up, once per scan step
  gen INTEGER, path TEXT, name TEXT, parent TEXT, depth INTEGER,
  bytes INTEGER, alloc INTEGER, nfiles INTEGER, ndirs INTEGER,
  dup_bytes INTEGER, scanned INTEGER, err TEXT,   -- scanned: 0 no, 1 walked, 2 partial
  PRIMARY KEY (gen, path));
```

The rollup happens in three passes, and the order is not optional. Files add into their
own directory. Directories are then folded deepest-first into their parents. Only after
that is `scanned = 2` propagated upward, because a partial child makes every ancestor
partial, and computing that during the fold gives parents the wrong state. That bug existed
in the first implementation and is now the subject of a test:

```js
test('an unreadable directory is a row with err and scanned=2, and marks ancestors partial', () => {
  const idx = buildIndex(hand([f('/x/ok/a.bin', 100, 4096),
                               f('/x/private', 0, 0, { isDir: true, err: 'EACCES' })]));
  assert.equal(idx.dirsByPath['/x/private'].scanned, 2);
  assert.equal(idx.dirsByPath['/x'].scanned, 2, 'the ancestor cannot claim to be complete');
});
```

Hardlink ownership is decided once, by sort order: the first path for a `dev:ino` owns the
bytes, and later paths add to `dup_bytes` instead of `bytes`. This is the difference
between a directory total that is true and one that double counts. The test that protects
it builds two paths sharing an inode and asserts that the parent's `bytes` equals one
copy while `dup_bytes` equals the other.

Sparse files need no special code: `alloc` is read from `st_blocks`, so a 40 GiB file with
512 MiB allocated simply has two very different numbers in two adjacent columns, and the
renderer flags the ratio.

### 3.1 The provider seam

The index is fed by a *provider*, and there are two of them. The first is a deterministic
fixture generator: a PRNG (mulberry32), log-normal size distributions, pareto-distributed
mtimes, three hardlink pairs, one 40 GiB sparse image, one `EACCES` directory, a symlink
loop, and seven named anomalies (a truncated MP4/PNG/JPEG, a bad gzip trailer, a zip
without a central directory, a PDF without `%%EOF`, a zero-byte ISO, and a `.js` whose
bytes are a zip). The same seed produces byte-identical output, so tests assert exact
numbers rather than ranges.

The second provider is not written: reading a real disk requires a platform module, which
section 11 specifies. The generator exists because the platform cannot read a disk — and it
turned out to be the better first step for a second reason: it forced the scanner's
turn discipline before any slow filesystem could hide the problem.

## 4. The query language, and the boundary inside it

The query language is a tree of plain JSON nodes, called the IR. Every node names its
input, so the IR is a pipeline:

```json
{"op":"limit","n":3,
 "of":{"op":"orderBy","field":"size","dir":"desc",
       "of":{"op":"where","field":"size","cmp":"gt","value":1000000000,
             "of":{"op":"files"}}}}
```

Two things happen to that tree on the server. First it is compiled to SQL, one `SELECT`
wrapped around the previous one, with field names checked against a whitelist per row type
and every value passed as a bound parameter. Then — and this is the design decision that
matters — if the tree contains a JavaScript predicate, the compilation *stops* at that
node. The SQL below it runs; the predicate runs in the actor's own JavaScript engine over
the rows that SQL produced; everything above the predicate runs in JavaScript as well.

```mermaid
flowchart LR
    IR["IR tree"] --> SPLIT{"first JS op?"}
    SPLIT -->|"none"| SQLONLY["one SQL statement<br/>filter · fold · order · limit"]
    SPLIT -->|"a pure() predicate"| SQLPART["SQL up to the predicate"]
    SQLPART --> JSPART["JS: predicate → fold → order → limit"]
    SQLONLY --> ROWS["rows"]
    JSPART --> ROWS
```

This boundary cannot be avoided without lying. A JavaScript predicate cannot be translated
to SQL in general, and fetching every row into JavaScript to filter it discards the index.
Splitting the pipeline keeps both halves honest, and it is only defensible because the cost
is reported (section 5).

The predicate itself travels as source text. `pure(fn)` stores `String(fn)` and a hash, so
the IR stays serializable, cacheable and replayable; the actor reconstitutes the function
with `new Function`. A bare function is refused with an error that states the fix:

```
PureRequired: where() takes a pure() predicate: where(pure(f => f.size > 1e8)).
A bare function cannot be serialized, hashed or replayed.
For a transform on a bounded result use map(pure(...)).
```

### 4.1 Parameters travel with the IR

A component can declare a parameter, and a bound parameter changes the IR:

```js
const big = files()
  .param('minMB', { type: 'range', min: 1, max: 50000, default: 500, unit: 'MB' })
  .where(pure((f, cfg) => f.size >= cfg.minMB * 1e6));

big.bind({ minMB: 5000 }).id() !== big.id();   // the cache key changes
```

The resolved values are attached to the predicate node at execution time, not captured when
`where()` was called. That ordering is what makes a slider honest: the same component
object can be rendered with six different values, and each produces a distinct cache entry
and a predicate that sees the value the author saw. Capturing at call time would have made
`bind()` a no-op for anything already built.

## 5. Cost as a first-class output

`explain()` is not a debugging aid; it is part of the API's contract. Its shape records
four separate quantities because they answer four different questions:

```
{ rows: null, rowsUpper: 5, exact: false,
  matched: 1094, scanned: 1094, bytes: 0,
  filteredInJs: true, jsOps: 2,
  plan: ['files: every file in the index', 'whereJs: a JS predicate, over rows from the index', …] }
```

`scanned` is what the source produced. `matched` is what survived filters and folds before
a limit. `rows` is the result size, and it is `null` — with `exact: false` — whenever a
JavaScript predicate makes it unknowable without running. The alternative, reporting the
pre-limit count as `rows`, is the kind of small lie that makes an agent's answer wrong in a
way nobody catches.

This matters more for the agent than for a person. The system prompt says to call
`explain()` before anything that reads bytes, and the tool result of a query carries the
explain block, so a model that reports "17 files" has, in the transcript, the numbers that
support it.

## 6. The API as values

The public API is a fluent builder over immutable values. `tree('/home/manuel')` returns a
component; every method returns a *new* component; nothing mutates. Three properties follow
from that choice and each has a visible consequence.

Immutability makes the cache key honest. A component can be hashed (`id()`) and its hash is
a function of the whole pipeline, so two independently written identical queries share one
cache entry, and a stored view can be re-run exactly.

Documentation becomes a value rather than a comment. `doc()` returns a `DocNode`: a derived
summary from the IR, the parameter schema, the completions legal at this point, the cost,
and optionally authored text. It has three forms:

```js
q.doc()                       // derived from the IR
q.doc({ summary, details })   // authored, merged over the derived
q.doc(cfg => ({ … }))         // dynamic, called with the resolved parameters
```

The same `DocNode` feeds four consumers: the help panel, the autocomplete list, the error
messages (a mistyped member suggests the nearest legal one by edit distance, then by prefix
containment, which is how `barchart` finds `bar`), and the model's reference. One source of
truth, four readers.

Fragments extend components without editing the grammar, and a fragment may add verbs but
never redefine one:

```js
fragments.define('media', { methods: { clips() { return this.ext('mp4', 'mkv'); } } });
install(fragments.use('media'));
tree(p).clips().top(5);
```

## 7. The generated user interface

The interface is a dock of tiles. The dock is a tree of two node kinds:

```js
{t:'tile',  id, views:['nav','files'], active:'nav'}
{t:'split', id, dir:'row'|'col', kids:[…], sizes:[0.34,0.66]}
```

Six operations act on it — move a tab, split a tile on an edge, close, activate, add a view
near its neighbours, and normalize. `normalize` restores every invariant in one pass:
duplicate views removed, the active tab made to exist, empty tiles and single-child splits
collapsed, same-direction splits merged, sizes renormalized. Because every mutation ends
there, an arbitrary sequence of drags cannot produce an invalid tree — which matters more
once a model also mutates it.

One departure from the reference implementation this dock is based on: an unknown view
reference is **parked**, not dropped. A dynamic tile's document may simply not have arrived
yet, and a person's report must not disappear because a fetch was slow. The tab keeps its
place; the panel renders a placeholder; the reference is recorded in the layout document so
it can be restored.

### 7.1 Tiles are data

A tile is a JSON document, not a component. That is what lets the same object be rendered in
the dock, in a dialog, and inside a chat message, and what lets a model create one.

```json
{ "v": 1, "title": "Big files",
  "blocks": [
    { "kind": "stats", "span": 12, "items": [
      { "label": "over 1 GB", "bind": { "saved": "big" }, "field": "count()" } ] },
    { "kind": "table", "span": 12, "bind": { "saved": "big" },
      "columns": ["path", "size"], "limit": 8 } ] }
```

The rule that gives the format its integrity is that **`bind` is mandatory**: every block
names the query (or saved view, or literal rows, or literal value) whose result it renders.
A specification where every number is a literal validates, but warns with the code
`literal_only`. Sixteen block kinds implement that rule; each carries a `DocNode` with the
binds it accepts, its field map, its caps and a runnable example.

Validation is strict and returns a fix, not a complaint:

```
spec at blocks[2].kind: kind "barchart" — did you mean "bar"? — known: stats, stat, table,
list, tree, bar, histogram, spark, timeline, treemap, verdicts, keyvals, markdown, query,
actions, divider
```

The renderer is pure. It never fetches: one `q.runMany` call resolves every bind in the
tile, deduplicated, inside a 3.5-second budget, and each block renders independently with
its own error boundary. A tile with one broken block renders the other five.

### 7.2 Inline in chat

A chat answer is markdown, and four fences inside it become live UI:

| fence | body | becomes |
| --- | --- | --- |
| ` ```stat ` | `92.4 GB · files over 1 GB · 17 of 1094` | a one-line chip |
| ` ```tile ` | a specification ≤ 30 lines | the tile, height-capped, with "open as tile" |
| ` ```query ` | `{"saved":"big"}` or an IR | a five-row preview plus its explain line |
| ` ```svg ` | SVG source | a figure |

The distinction the prompt enforces is between presentation and state: a fence is *look at
this now* and is never saved; `ui.tile(...)` is *keep this* and writes a document. A fence
that is still streaming renders as a skeleton, never a half-rendered table, and hydration
is keyed by a hash of the body so a re-render reuses fetched data.

A transcript from the build, where the answer contains both kinds:

```
agent  The biggest wins are in Downloads; here is the number first:
       ▸ 92.4 GB   FILES OVER 1 GB · 17 OF 1094
       and the shape of the index by extension:
       ▸ By extension   iso 41.1 GB · img 40.0 GB · mp4 12.2 GB · mkv 10.6 GB
                        [open as tile ↗] [copy spec]
```

## 8. The agent with one tool

The agent has one tool, `eval(code)`, which runs the body of an async function against the
same API a person uses. The reasons are not aesthetic. A single tool with a rich argument
(a program) has one tool schema to maintain, one permission surface to check, and one
transcript to audit; a dozen narrow tools each need their own schema, their own validation
and their own failure modes. The model writes a program, and the program is the audit
record.

The code runs in a Web Worker with no DOM, no `localStorage` and no `claude`. Data reaches
it through a small RPC to the page, which calls the actor. The worker keeps a `vars()` bag
of JSON values between evals, so a model can hold a query and refine it.

The first-contact transcript is the most useful artifact this project produced, because it
records three API gaps that no design review would have found:

```
eval  explain before reading top-5 — return {exp: explain(q), top: files()…}
      Error: explain is not defined
eval  return files().orderBy("size","desc").top(5).run?.()
      rows: [ … 5 rows … ]     (it had printed the component object first)
eval  ui.tile({ title:"…", blocks:[{ kind:"table", bind:{ q: files().top(5) } }] })
      Error: spec at blocks[0].bind.q: bind.q is a string, not a query
```

Each line is a missing affordance rather than a model error. The API had `q.explain()` but
a model reaches for `explain(q)`; it had no way to verify a file at all, so "is it broken?"
was unanswerable; and a specification says `{q: <IR>}` while the natural thing to write is
`{q: <component>}`. All three were fixed inside the sandbox — a component is converted to
its IR before serialization — and the prompt was rewritten around "components are lazy, call
`.run()`" plus the `verify` call.

The bound that keeps this from degenerating is the 16,000-character tool result. It is
generous for one number and small for a table, which is exactly the pressure that produced
`.top(n)`, `withTotal`, and an API whose every list is bounded by construction.

## 9. Five claims the build corrected

A design document written before the code is a hypothesis. Five of its claims were wrong,
and each is now recorded next to the evidence in the ticket's guide 02 §14.

1. **A per-person document is `layout/{self}`.** Two rules combine: a document path is
   `collection/doc`, so it has an even number of segments, and a rule's `{self}` must be
   the last segment. `ui/layout/<id>` fails both.
2. **A guest cannot write a `{self}` document.** The write answers
   `this viewer cannot write "layout/vis_…"`, so the layout falls back to `localStorage`
   for guests and uses the document for signed-in people.
3. **`slop.visitor()` returns `{}`** in this runtime; the visitor's id, level and audience
   come from `(await claude.use('user')).me()`.
4. **A cached query must still return `explain`**, or every line that reads
   `r.explain.matched` breaks on the second call — the first bug a cache introduces.
5. **A `count()` stat must not default to a bytes format**, or "17 files" renders as
   "17 B". The default format is derived from the selector.

Two further corrections came from the validity engine: a non-container file with no magic
is not broken (a `.img` has no header by definition), and a patch that multiplies by a
binary unit produces a float size, which must be rounded because sizes are integers.

## 10. What generalizes

Seven rules survived translation from the design into code, and they apply to any system
that puts a model in front of an expensive data source.

**Cost before bytes.** Any operation that reads expensive data reports its cost first, and
the report distinguishes what was scanned from what was matched from what will be returned.

**Bind, or it is a lie.** A generated view may not contain a number that is not attached to
a query. The mandatory `bind` field is what enforces it, and `literal_only` is a warning
rather than an error only because a headline number legitimately has no query.

**One tool, rich argument.** A program is a better tool interface than a catalogue of
verbs, provided the program's environment is curated and its output is capped.

**Errors are the documentation inverted.** A misuse produces the correct usage, derived
from the same value the help panel renders. That is why `q.wher(...)` suggests `where` and
also prints its signature.

**Park, do not drop.** Any structure a person arranged must survive a reference that
temporarily cannot be resolved.

**The seam is the deliverable.** Because the provider is one function, replacing a
deterministic fixture with a real disk changes nothing above it, and the fixture is also
the test harness.

**A diary of failures is engineering data.** The five corrections above were found by
running the thing; the transcript of the model's first four evals was more informative than
any review of the prompt.

## 11. The platform question

Since the platform cannot read a disk, one change is required for real data: a `scoped`
module in the actor catalogue. The mechanics already exist. `pkg/actor/catalog.go` defines
the four module classes, and `catalogModule` returns `null` unless the app holds a *current*
grant, decoding the grant's configuration into the module's own struct with unknown fields
rejected. No module in the tree currently uses that class, so the path is correct by
inspection and unexercised in practice.

The API to expose is a **walk that returns batches**, not a mirror of Node's `fs`:

```ts
walk(root, { cursor, maxEntries, crossDevices, follow, sniff })
  → Promise<{ entries, cursor, done }>
```

The reasoning is a boundary argument. A home directory has 10⁵ to 10⁷ entries; if each entry
costs an `await` across the JavaScript/Go boundary, the cost is the boundary, not the disk.
A batch of 5,000 entries per call turns that into 200 turns instead of a million promises,
and it keeps every JavaScript allocation bounded. The traversal state lives in Go, so the
actor's 5-second budget is spent on SQL inserts rather than on `getdents`.

```mermaid
sequenceDiagram
    participant A as actor turn A
    participant G as Go walker
    participant T as actor turn B
    A->>G: hostfs.walk(root, maxEntries=5000)
    Note over A: the await ends turn A
    G-->>T: 5000 entries + cursor
    T->>T: insert rows, commit
    T->>T: if !done, alarm.at(now+1, 'scan.step', {cursor})
```

Confinement is resolved-path containment: clean the argument, resolve every symlink, then
require the result to be equal to a root or to start with `root + separator`. That refuses
`..`, refuses a symlink pointing outside, and permits `readlink` inside. It does not stop a
directory being renamed between the check and the open; that is stated in the module's
documentation rather than papered over.

What the change cannot fix is worth naming. The 5-second turn remains, so the scanner stays
alarm-driven. The grant is per app, for fixed roots, given by an admin; there is no
per-person consent gesture, which is why the smaller alternative — an `openDirectory` picker
plus `readdir` on a picked directory — is worth considering as a complement rather than a
substitute. And `st_blocks` is a POSIX notion: on a network filesystem it is an estimate.

A separate platform merge changed the surface without changing this conclusion. The current
slop release adds Slop Desktop and a `desktop` capability: tray icons, menus, windows,
global shortcuts, drop targets and file associations, driven by a fluent builder over a
closed grammar that has signals, parameters, fragments, proxy diagnostics located at the
author's line, a goja plan evaluator with a golden IR, and a simulator. Its file model is
consent per file: the open dialog is `showOpenDialog({properties:['openFile']})`, writes are
allowed only to a path chosen in a save dialog, and only files the person picked, dropped or
opened are readable. That cannot enumerate a tree, so it does not replace the module. It does
give this application a tray label fed by the actor's index totals, menu items that call
`file.verify`, and drop-a-file-to-verify, none of which needs a platform change.

## 12. What is deliberately not done

The system is honest about its unfinished parts, and each is recorded where the next person
will look. Plan application writes the audit trail and performs the drift check, but moves
no bytes, because the fake provider has none to move. Duplicate detection is specified as a
two-pass design (size buckets, then hashes with a budget) and not implemented. Block-kind
fragments exist in the reference document but not in the registry. The specification editor
with autocomplete is designed around `DocNode` and not built. The Playwright suite is planned
and the browser was exercised by hand.

The one part that exceeded the plan is the number of corrections the build produced, which
is the normal outcome of writing a design before touching the system.

## 13. Repository map and status

```
ncdu-app/
  app.json  index.html  actor.js
  lib/   fake.js index.js query.js ir.js components.js guard.js docs.js spec.js dock.js md.js
  ui/    bridge.js tile.js treemap.js views.js agent.js eval-worker.js layout.js main.js
  sql/   001_index.sql 002_results.sql 003_findings.sql
  test/  65 tests across six suites, run with node --test
  scripts/local-up.sh
```

The application runs locally at `http://apps.localhost:18300/ncdu` against the server at
`http://slop.localhost:18300`, with an isolated credentials file. The index reports 1,094
files and 117 GB; the cache answers a repeated query with `cached: true`; `file.verify`
classifies all seven declared anomalies; and a signed-in owner drives the real agent, which
produces answers that cite their queries and can place a generated tile in the dock.

## 14. Related notes

- `ttmp/2026/12/12/NCDU-001--…/design-doc/01…` — the engine: platform orientation, limits,
  provider contract, index semantics, the API design, fourteen examples from one line to a
  full investigation.
- `design-doc/02…` — the interface: dock grammar, the tile DSL, the renderer pipeline, and
  §14 which records the five corrections.
- `design-doc/03…` — the hostfs specification summarised in section 11.
- `reference/01…` and `reference/02…` — the query API and the tile DSL, as reference tables.
- `reference/03…` — the platform asks, with file and line evidence.
- `diary/01…` — steps 8 through 14: each failure with its exact diagnostic.
