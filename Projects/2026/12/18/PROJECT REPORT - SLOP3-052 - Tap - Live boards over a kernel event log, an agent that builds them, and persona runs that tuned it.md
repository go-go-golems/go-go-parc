---
title: "Tap: live boards over a kernel event log, an agent that builds them, and persona runs that tuned it"
aliases:
  - "SLOP3-052 report"
  - "Tap report"
  - "Tap telemetry workbench"
type: project-report
created: 2026-12-18
date: 2026-12-18
project: tap
repo: /home/manuel/code/wesen/slop-worktrees/slop3-052
branch: task/slop3-052-tap
tickets: [SLOP3-052, SLOP3-053, SLOP3-054]
pr: https://github.com/go-go-golems/slop-computer/pull/72
revisions:
  base: "7f2663ca"
  code: "d91db6b8"
  help: "127ed441"
  docs: "04e3a42f"
tags: [project, slop, tap, telemetry, agents, dsl, persona-testing]
status: active
---

# Tap: live boards over a kernel event log, an agent that builds them, and persona runs that tuned it

A coding agent is working on a Linux kernel that boots under QEMU. To see what its changes do, it instruments the kernel and the boot: page faults with their latency, interrupts, scheduler wakeups, lock waits, block requests, boot stages, oopses. It also reports its own work: builds, patches, test runs. These arrive at tens of events per second, each a type and an arbitrary JSON object. The person supervising that agent wants to look at this stream while it happens. They want the p95 fault latency of the current boot, which processes oops most often, and whether boot 17 was slower than boot 16 and in which stage. And they want to ask for such views in words, not write them.

Tap is a slop app built for this. It keeps every event in an append-only log in a store's SQLite database and fans out a notice to every open page whenever the log grows. Boards are dashboards written in a small JavaScript DSL; their queries compile to SQL and rerun when events of the types they read arrive. A builder agent inside the page writes those boards, queries and handlers through a single JavaScript tool. This report explains how each of those parts works. It also covers the second half of the project: measuring that agent with a persona harness (a simulated person, an automatic checker and an independent judge) and changing the agent's API, documentation and prompt until it worked with less effort.

> [!summary]
> - **One log, many derived views.** Events are rows `(seq, ts, run, source, type, data JSON)`. Everything else, board panels and handler state, is computed from that log and can be computed again: a handler with a new version replays the whole log into new rows before it replaces the old ones.
> - **Queries are built symbolically and compiled to SQL in the page.** `e.data.lat_us.p(95)` is not a number while the board is built; it is an expression node, and the compiler turns it into a nearest-rank percentile with SQLite window functions. The actor runs only read-only statements, inside a transaction it always rolls back.
> - **The agent acts through one tool**, `run_js`, an async function body evaluated in the page with a workspace object `ws` in scope. Every change goes through one function, `mutate`, which applies it, queues it for the person's approval, or refuses it, depending on the mode the person chose.
> - **Persona runs drove the API.** Six scenarios, four personas, a checker proved against a reference solution for each, and Codex `gpt-6.3-astra` as judge. Between the pilot and round 1 the judge's median efficiency and API scores rose from 2 to 3. Round 2 passed every check, but efficiency fell back to 2: the new tools for checking work added calls, and many of them failed on forms the API did not accept. A synthesis of rounds 1–3 by the judge's model led to v5, whose results report facts the agent had been working out itself; round 4 passed all 139 checks with the fewest calls per run (15.7, from 28.0 in the pilot). Most fixes were API changes and error messages, not prompt text.

The work is ticket SLOP3-052 on the branch `task/slop3-052-tap` (PR #72), 15 commits up to `127ed441`, not counting merges of main: 35 files and 8,426 added lines under `apps/tap/` and `pkg/`. Tap v1 is deployed at `https://apps.slop.f.scapegoat.dev/tap`, on the local slop server that serves `slop.f.scapegoat.dev`. A side ticket, SLOP3-053 (merged as PR #73), added a `stdin` field type to app verbs so that Tap's `batch` verb can read events from a pipe. It is mentioned here only where Tap depends on it.

## 1. The parts and the path of one event

Five parties are involved, and the rest of the report refers to them by these names.

- **The OG** is the external coding agent that instruments the kernel. It is "the original agent", as opposed to the builder agent inside Tap. Its main job here is writing events; the boards are for the person.
- **The store** is a slop store with Tap's app pushed to it. It holds a SQLite database (`events`, `derived`, `runs`), a document database (`boards/…`, `handlers/…`, `tiles/…`), and an **actor**: a JavaScript program (`actor.js`) that slop runs on the server, with actions, alarms and HTTP routes.
- **The room** is slop's broadcast channel for a store. The actor emits a `tick` on it after each write, and every open page receives it.
- **The page** is Tap's user interface (`index.html` and `js/*.js`), running in slop's sandboxed frame. It holds the boards, the renderer and the builder agent.
- **The builder agent** is a model conversation opened through slop's `agent` capability. It is called "the agent" from here on.

One `mm.fault` event shows how these fit together. The OG reports a page fault in the guest:

```bash
slop tap kernel push mm.fault --set cpu=1 --set kind=major --set comm=bash --set lat_us=812 --set addr=0x7f02…
```

The `push` verb calls the actor's `push` action. `ingest` validates the type against `^[A-Za-z][A-Za-z0-9_.:-]{0,95}$` and the JSON against a 64 KiB limit. It assigns the open run, `boot-19` (a run is one boot; the OG opens it with `slop tap kernel run start`), and inserts one row. It then emits a tick that names the types the commit contained:

```text
events:  seq 10605 | ts 1797627098451 | run boot-19 | source cli | type mm.fault | data {"cpu":1,"kind":"major","comm":"bash","lat_us":812,"addr":"0x7f02…"}
tick:    { seq: 10605, types: { "mm.fault": 1 } }
```

From there, two independent things happen. A **reactor** in the actor, bound to commits on the `events` table (`'table:events'`), runs every live handler over the new rows; `slow-alert` counts the fault toward its one-second bucket. In each open page, the tick marks dirty every query that reads `mm.fault`. Within a second the page reruns those queries in one `queryMany` call and repaints the panels that show them.

```mermaid
flowchart LR
  OG["the OG<br/>CLI verbs, POST /api/events"] --> ING["actor: ingest<br/>validate, assign run, insert"]
  ING --> EV[("events<br/>seq ts run source type data")]
  ING --> TICK["room tick<br/>{seq, types}"]
  EV --> REACT["reactor table:events<br/>live handlers"]
  REACT --> DER[("derived<br/>view key data")]
  REACT -->|c.emit| EV
  TICK --> PAGE["page: dirty queries<br/>queryMany ≤ 1/s"]
  PAGE -->|read-only SQL| EV
  PAGE -->|read-only SQL| DER
  PAGE --> BOARD["boards, chat widgets, tiles"]
  AGENT["builder agent<br/>run_js"] --> PAGE
  style EV fill:#cce3fd
  style DER fill:#cce3fd
```

The arrows from the page to the tables point one way. The page never writes events or derived rows. It writes board and tile documents, and it asks the actor to install a handler; the actor alone writes the two tables and the handler documents. That division is what makes derived state rebuildable: every derived row is a function of the log and a handler's spec, and the actor is the only party that computes it.

![The kernel-boot board: three stats, a p50/p95 latency chart with a threshold rule, the slowest faults, and the raw event stream](_assets/slop3-052-tour-03-kernel-boot.png)

## 2. The event log

The schema is three tables and four indexes (`apps/tap/sql/001`–`004`):

```sql
CREATE TABLE events(seq INTEGER PRIMARY KEY, ts INTEGER NOT NULL, run TEXT, source TEXT,
                    type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
CREATE INDEX events_type ON events(type, seq);
CREATE INDEX events_run ON events(run, seq);
CREATE INDEX events_ts ON events(ts);
CREATE INDEX events_run_ts ON events(run, ts);          -- 004, see below
CREATE TABLE derived(view TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}',
                     seq INTEGER, ts INTEGER, run TEXT, PRIMARY KEY(view, key));
CREATE TABLE runs(id TEXT PRIMARY KEY, title TEXT, started INTEGER, ended INTEGER, meta TEXT NOT NULL DEFAULT '{}');
```

`seq` orders events and is the cursor every consumer keeps. `ts` is epoch milliseconds: the sender's time when it gives one, otherwise the server's. `data` is stored as the sender wrote it; Tap imposes no schema. Instead, the `types` action infers one: for each type it reads the newest 200 events and reports each field's JSON type and range, plus the notes the sender attached with `describe`. This is what the agent reads first (`mm.fault: lat_us:int 3…3,193 (µs in the handler)`).

Ingest has three entrances, all ending in the same `ingest` function:
- `push` for one event;
- `batch` for up to 5,000 events in one call;
- `POST /api/events` on the store's HTTP mount, which slop guards with an API token (`apiToken` middleware, an 8 MiB body limit).

The OG logs in locally and reuses the slop token it already has.

The fourth index exists because of one query function. `x.runStart(e.run)` aligns runs at zero, so that boot 16 and boot 17 can be drawn on one time axis. It compiles to a correlated subquery per row, `(SELECT min(ts) FROM events WHERE run = ?)`. With only `(run, seq)` available, SQLite scanned the run for its minimum `ts` each time, and a stage-alignment query over two boots took 3.7 s. With `(run, ts)`, the minimum is the first entry of an index range, and the same query took 11 ms.

## 3. Queries: built as expressions, compiled to SQL

A board's queries are written in JavaScript but run in SQLite. The bridge is a builder whose lambdas receive a **symbolic row** instead of a real one. In `tap.events('mm.fault').where(e => e.data.lat_us.gt(250))`, the function `e => …` is called once, at build time, with a `Proxy`. Reading `e.data.lat_us` on that proxy returns another proxy that stands for the expression node `{k: 'path', base: 'data', path: ['lat_us']}`. Calling `.gt(250)` on it returns `{k: 'op', op: '>', a: <path>, b: {k: 'lit', v: 250}}`. The lambda's return value is an expression tree, and `where` stores it. Nothing has touched a database yet.

This design has one sharp consequence, and most of the agent's early errors came from it: JavaScript operators do not work on symbolic rows. `e.data.lat_us > 250` asks the proxy for a primitive, and the proxy throws: `data.lat_us is a column while the query is built (⚙), not a value. Compare with a method: data.lat_us.gt(100), .eq(…), .in([…])`. The documentation marks this phase with ⚙ (build time) and the other phase with ▶ (runtime). Runtime lambdas are given to `.value`, `.format`, `.tone`, `.sub`, `.highlight`, `.map` and `.filter`; they run in the page on real rows, after the SQL has returned.

The compiler (`verbs/lib/core.js`, `compile`) turns the stored spec into one SQL statement and an argument list. Two queries from the persona scenarios show what it produces. The first is the p95 latency per second of one boot:

```js
tap.events('mm.fault').run('boot-19').bucket('1s')
  .agg({ p95: e => e.data.lat_us.p(95), n: x.count() })
```

```sql
WITH b AS (SELECT ((ts) / 1000) * 1000 AS g0, json_extract(data, '$.lat_us') AS v0, seq, ts
           FROM events WHERE type IN (?) AND run = ?),
     r AS (SELECT *, row_number() OVER (PARTITION BY g0 ORDER BY v0) AS rn0,
                     count(v0) OVER (PARTITION BY g0) AS n0 FROM b)
SELECT g0 AS "t", min(CASE WHEN v0 IS NOT NULL AND rn0 * 100 >= 95 * n0 THEN v0 END) AS "p95",
       count(*) AS "n"
FROM r GROUP BY g0 ORDER BY "t"
-- args: ["mm.fault", "boot-19"]
```

SQLite has no percentile aggregate, so the compiler builds one from window functions. Inside each bucket `g0`, `row_number()` ranks values in ascending order and `count()` gives the bucket's size `n`. The nearest-rank p-th percentile is the smallest value whose rank `r` satisfies `r · 100 ≥ p · n`: `min(CASE WHEN … THEN v0 END)` selects exactly that value. Nearest rank returns a value that occurred, never an interpolation between two values. That matters for latencies, where an interpolated 812.5 µs would be a number no fault had. Every percentile in the query gets its own `rn`/`n` pair, so `p50` and `p95` in one `.agg` cost one pass over the data.

The second query counts the seconds in which four or more faults were slower than 500 µs, per boot:

```js
tap.events('mm.fault').groupBy(e => ({ run: e.run })).bucket('1s')
  .agg({ slow: e => x.when(e.data.lat_us.gt(500), 1).count() })
  .having(r => r.slow.gte(4)).count()
```

```sql
SELECT count(*) AS v FROM (
  SELECT ((ts) / 1000) * 1000 AS "t", run AS "run",
         count((CASE WHEN (json_extract(data, '$.lat_us') > ?) THEN ? ELSE NULL END)) AS "slow"
  FROM events WHERE type IN (?) GROUP BY "t", "run" ORDER BY "t", "run") AS h
WHERE ("slow" >= ?)
-- args: [500, 1, "mm.fault", 4]
```

Two details of this query were changed after the pilot, and both changes came from wrong answers the agent gave.

- **`x.when(cond, a)` without an else returns NULL.** It used to return 1, so that `x.when(c, x)` could also stand for "true" in a `WHERE`. That default turned `x.when(cond, e.data.dur_ms).sum()` into a sum that added 1 for every row where the condition failed. In the boot-compare pilot, the conditional sums were off by exactly the number of rows of the other run.
- **`.having(r => …)` and the count of a grouped query.** The pilot's agent wrote `.filter(r => r.slow >= 4).count()`. `.filter` is a runtime step (▶) that runs after SQL, and `.count()` compiles to SQL, so the count was taken before the filter and the stats showed 5 and 7 where the truth was 7 and 1. A `.count()` after `.filter` now throws and names `.having`. `.having` filters groups in SQL, and `.count()` of a grouped query wraps the grouped statement in a subquery and counts its rows, as above.

The actor runs a query only if it is one `SELECT` or `WITH`. It strips string literals and comments, checks the first keyword, rejects a `;` inside, and rejects write keywords anywhere. It then executes inside a transaction whose callback always throws a private sentinel, so the transaction is rolled back even if a statement slipped through:

```js
sql.transaction(() => { rows = sql.all(q, ...args); throw { tapRollback: true }; });
```

The keyword check gives good error messages; the rollback is what guarantees read-only execution.

## 4. Boards: a DSL that builds to an IR

A board is source code stored in the document `boards/<name>`. The source declares params, queries and a view tree, and ends in `dash(name)….register()`. The kernel-boot board, shortened:

```js
const run = param.select('run', tap.runs().latest(20), { default: 'latest' })
const win = param.slider('window', '2m', { steps: ['30s', '1m', '2m', '5m', '15m', '1h'] })
const threshold = param.slider('threshold', 250, { min: 0, max: 2000, step: 10, unit: 'µs' })

const faults = tap.events('mm.fault').run(run)
const lat = faults.since(win).bucket('1s')
  .agg({ p50: e => e.data.lat_us.p(50), p95: e => e.data.lat_us.p(95) })

dash('kernel-boot').title('Kernel boot').group('kernel').params(run, win, threshold)
  .view(ui.grid(
    ui.stat(faults.count()).label('Faults').id('faults')
      .sub((v, c) => c.rate('mm.fault') + ' per second'),
    ui.chart.line(lat).x('t').y('p50', 'p95').unit('µs')
      .rule(c => c.params.threshold, { label: 'threshold' }).title('Fault latency').id('lat').span(3),
    …
  ).cols(3))
  .register()
```

Evaluating the source does not draw anything. It builds an **IR** (intermediate representation): a plain description of the board that the renderer, the docs drawer, the agent and the command-line verbs all read. A two-panel example shows its parts:

```yaml
board: mini
params: [threshold (slider 250)]
nodes:
  grid-1: { kind: grid, cols: 2, children: [slow, cpu] }
  slow:   { kind: stat, query: q1, label: Slow faults }
  cpu:    { kind: chart.bar, query: q2, title: Per CPU, x: cpu, y: n }
queries:
  q1: { reads: [mm.fault], params: [threshold], plan: sql }
  q2: { reads: [mm.fault], params: [], plan: sql }
edges: [[type:mm.fault, q1], [param:threshold, q1], [q1, slow], [type:mm.fault, q2], [q2, cpu]]
```

The **edges** say what depends on what, and they answer the two questions a live board has to answer cheaply. When a tick arrives with `types: {"mm.fault": 3}`, the page reruns the queries with an edge from `type:mm.fault`. When the person drags the threshold slider, `ir.explain({param: 'threshold'})` gives `{rerun: ['slow'], repaint: [], skip: ['cpu'], statements: 1}`: one statement reruns, and the bar chart is not touched. A param that only a runtime lambda reads, such as the chart's threshold rule `c => c.params.threshold`, produces a repaint without a query.

Every node has an `id`, given in the source or, for layout nodes, generated (`grid-1`). Ids are how the rest of the system addresses parts of a board: the docs drawer, the panel menus, the agent's `b.set('lat.query.since', '5m')`, and **overrides**. An override is a recorded change kept next to the source (`boards/<name>.overrides`), applied after the source builds:

```json
{ "op": "set", "at": "lat/query/since", "value": "5m" }
{ "op": "add", "src": "ui.chart.bar(tap.events(\"mm.fault\").run(param.ref(\"run\"))…).id(\"slow-cpu\")", "after": "lat" }
```

The agent's board changes are overrides, not source edits, for two reasons. An override is small and names its target, so a plan card can show exactly what will change. It can also be removed one at a time in the IR drawer without the person reading the agent's code. `ws.bake(name)` folds overrides into new source when the person wants them permanent. The new source is accepted only if it builds to the same IR.

The renderer (`js/render.js`) draws each node kind into DOM and SVG: `stat`, `table`, `tail`, `chart.line`, `chart.area`, `chart.bar`, `timeline`, `heat`, `spark`, `md`, `json`, `each` (one sub-board per row), and three kinds that show Tap's own state (`handlers`, `runs`, `types`). It also calls the runtime lambdas with a context `c` (`c.rows`, `c.params`, `c.fmt`, `c.clock`, `c.rate(type)`, `c.board.value(id)`). A lambda that throws marks its panel with `▶ <name>: <message>` instead of breaking the board.

A param over runs takes run ids and three symbolic values: `latest`, `previous`, and `current` (the run the OG has open). They resolve to run ids when the board is built, so a query's SQL names a run, never a word. The page builds such a board again when a new run starts (section 9 explains why that step was missing at first). The boot-compare board below compares `previous` (run A) with `latest` (run B): every stat states B's value with its difference from A, with its *align at start* toggle on, the latency chart measures each run's time from its own start (`x.when(p.align, e.ts.sub(x.runStart(e.run)), e.ts)`), and the stage timeline marks the stages that got slower.

![The boot-compare board: run A is previous (boot-18) and run B latest (boot-19); stats with deltas against A, p95 fault latency aligned at each run's start, boot stages with the slower ones marked, and the slowest initcalls](_assets/slop3-052-tour-16-boot-compare.png)

## 5. Handlers: derived state that can be rebuilt

Some views cannot be recomputed by a query on every tick. One example is state that must outlive the retention of its inputs; others are alerts that fire once when a condition first holds, or spans that pair a start event with an end event. A **handler** is a reducer that the actor runs on every new event of the types it subscribes to:

```js
handler('slow-alert')
  .on('mm.fault')
  .const({ threshold_us: 500, burst: 4 })
  .key(e => e.run + '/' + (e.ts - e.ts % 1000))
  .reduce((s, e, c) => {
    const slow = s.slow + (e.data.lat_us > c.const.threshold_us ? 1 : 0)
    if (slow === c.const.burst && s.slow < c.const.burst)
      c.emit('alert.slow_faults', { second: e.ts - e.ts % 1000, slow, cpu: e.data.cpu, lat_us: e.data.lat_us })
    return { slow }
  }, { slow: 0 })
  .retain('2m')
  .install()
```

The handler keeps one row per key in `derived` (`view = 'slow-alert'`, `key = 'boot-19/1797627098000'`). `c.emit` pushes a new event, `alert.slow_faults`, into the log, where boards read it like any other type. The lambdas run in the actor, not in the page, so they cannot see variables from the code that defined them. Constants travel through `.const` and are read as `c.const.threshold_us`. The `key` and `reduce` functions are stored as source text and compiled in the actor.

Installing a handler, or installing a new version of one, is where rebuildability is enforced. `handlerInstall` first runs a **dry run**: the new reducer over the last 500 matching events, without writing, which reports `{applied, emitted, keys}` and any exception. Then it creates a build `{spec, tag, cursor: 0, head}` and replays the whole log in chunks of 2,000 events, one alarm turn per chunk. It writes into `slow-alert@2`, a view name nobody reads, and emits ticks with `handlers: {"slow-alert": "building"}`. When the cursor reaches the head, it swaps the rows into `slow-alert` and marks the handler live. Readers see the old rows until the new ones are complete, never a half-built view.

Versions prevent one specific mistake. Installing the same name and version with different code is refused, because the existing rows were computed by the old code and would silently mix with rows from the new code. The installer must either bump the version, which replays the log, or pass `{keep: true}`, which says the old rows continue under the new code. Comparing "same code" needed care: specs read back from the document database have their keys sorted. A reinstall of identical code therefore looked like a change until the comparison canonicalized both sides first (`canon()`).

## 6. The agent: one tool and a workspace

The agent is opened with `claude.use('agent').open('tap:builder', {system, tools, maxRounds: 30})`. It has one tool:

```js
{ name: 'run_js',
  description: "Run JavaScript in the Tap page (an async function body) with ws, tap, ui, param, x, dash, handler, fragment, lib, console in scope. …",
  inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  execute: runJs }
```

`runJs` wraps the code in an `AsyncFunction` with those names as parameters, runs it, and returns the value as YAML with `console.log` lines, notes, and the outcome of a plan if there was one.

One general tool was chosen over many specific ones (`create_board`, `add_panel`, `install_handler`) because of what the work looks like. A typical request needs a few reads, some computation on them, and one or more changes that depend on the results. With specific tools, each step is a model round, and the model carries intermediate results through its context. With `run_js`, one call can look up the runs, compute the previous boot's id, build a query from it, check the row count, and add the panel. The DSL the agent writes is the same DSL the boards are written in, so whatever it learns from an example board applies directly.

What the code can touch is the object `ws`. Its reads are free:
- `ws.types()` gives every type with fields and notes;
- `ws.peek(type, n)` gives the newest events of a type;
- `ws.rows(query)` runs a query;
- `ws.sql(text)` runs read-only SQL;
- `ws.runs()` and `ws.boards()` list runs and boards;
- `ws.handler(name)` gives a handler's spec;
- `ws.describe(name)` explains a board, handler, type or fragment;
- `ws.board(name).show()` gives what the person currently sees (section 7).

Its changes all go through one function:

```js
function mutate(label, apply, detail) {
  if (ag.mode === 'read') throw new Error('read-only mode: ' + label + ' was not done. Ask the person to switch to Ask or Auto.');
  if (ag.mode === 'ask' && run) { run.pending.push({ label, apply, plan: run.plan, detail }); return { planned: label, note: 'waits for the person: …' }; }
  const p = Promise.resolve().then(apply);
  if (run) run.inflight.push(p);          // finished before the tool returns; its error is reported
  return p;
}
```

The person chooses the mode in the chat panel. In **Auto**, `apply` runs immediately. In **Read-only**, the change throws, and the error tells the model what was not done and why. In **Ask**, the change is queued. When the code finishes, `runJs` shows a plan card listing every queued change with its content: the panels and queries of a new board, the whole source of an added node, a handler's key, constants and version effect. The tool call then waits for the person's decision. The model receives `plan: {status: 'applied', ops}` or `plan: {status: 'discarded by the person', reason, ops}` as the result of the same call. There is no "pending" state the model has to remember across turns, and the person's reason for a discard reaches the model in the next token it reads.

![A plan card in Ask mode: the agent's run_js code above, the two queued changes and Apply/Discard below](_assets/slop3-052-agent-02-plan.png)

`run.inflight` exists because of a pilot failure. The agent wrote `ws.install(h)` without `await`. The tool returned before the install ran, the install then failed, and the error surfaced as an uncaught exception in the page, where the model never saw it. Now every change started during a call is awaited before the call returns, and its error becomes the call's error.

The model's context for each message is rebuilt from the page's state. It contains the event types, the boards and handlers, the open board's source, its overrides, its param values and its IR, and the mode. The system prompt holds the rules and a compact reference of `ws` with signatures and recipes. The model never has to ask what board the person is looking at.

## 7. Seeing what the person sees

An agent that builds dashboards has to check them, and "the query returned rows" is a weak check. The pilot's agent checked its work by reading `document.body.innerText` and probing `Object.keys(ws)`. Both were signs that the API gave it no direct way to see the result. Tap now offers that check in four layers, from cheapest to most complete.

**`b.show()`** returns the board as text: each panel's id and title, and what it shows. A stat gives its formatted value and sub-line, a table its row count and first three rows as the person reads them (formatted cells, not raw values), and a chart its series and point count. An empty panel shows as `EMPTY: …`, and a broken one as `error: ▶ …`. Round 1 added the rows: agents had been spending an extra `ws.rows` call after every change to find out what a table contained.

**`ws.screenshot(target)`** takes a picture. The target is a board, a panel id, a chat widget, the tiles view, or an unsaved ui node, which is drawn offscreen first so that it can be checked before it is added. The page has no screenshot API, so the picture is made the way Relay's exports make theirs:
1. clone the element;
2. serialize it with `XMLSerializer`;
3. place it, with every CSS rule of the page in a `<style>` block, inside an SVG `<foreignObject>`;
4. load that SVG as an image and draw it onto a canvas.

The canvas gives a PNG. The thumbnail is shown in the tool card, so the person sees what the agent looked at. The PNG goes to the model through `agent.imageResult(text, [blob])` when the model behind the agent's tier reads images, according to `limits().models[].images`.

![The kernel-boot board with the agent's chat. In this test run the fake model echoes the images it received from three ws.screenshot calls: the lat panel, a preview of a wide table, and the whole board](_assets/slop3-052-live-02-screenshot-in-chat.png)

The model the persona runs used, DeepSeek's flash model through lunaroute, is listed in the pi configuration with `input: ['text']`. For that model the picture alone is useless. Every screenshot therefore also returns a **layout check** computed from the same DOM:
- panel errors and empty panels;
- leaf text whose `scrollWidth` exceeds its `clientWidth` (clipped);
- containers that scroll sideways;
- SVG labels outside their chart, or overlapping another label by more than a quarter of the smaller one;
- charts that draw no marks.

These are the defects a person would notice by looking, expressed as data a text model can read.

![What the model receives for ws.screenshot('lat'): the panel as a PNG drawn through an SVG foreignObject](_assets/slop3-052-live-03-what-the-model-sees-lat.png)

**Live widgets** answer with a chart instead of a number. `ws.show(node, {title})` draws a ui node, or a query as a table, as a message in the chat. A widget is a small board of its own: the node's source is built with `buildView` into an IR, its queries are fetched with `queryMany`, and it subscribes to the same room ticks as the open board. It reruns a query when a tick names a type that query reads, at most once a second, and only while its element is in the page. `ws.show` changes nothing in the store, so it is allowed in every mode, including Read-only.

![Two live widgets in the chat, a bar chart and a table, drawn by ws.show and updating as faults arrive](_assets/slop3-052-live-01-chat-widgets.png)

**Tiles and exports** keep what the chat showed. A widget's frame has four buttons:
- pin as a tile;
- add to the open board, as an `add` override;
- export;
- show the source.

Every board panel gets a ⋯ menu with "to the chat", "pin as a tile" and the same exports. A tile is the document `tiles/<id> = {title, src, params, span}`. The Tiles view mounts every tile as a live widget.

The exports follow Relay's set: PNG, a chart's own SVG with computed styles inlined, CSV, JSON, HTML without scripts, and HTML that still works with no server. The working HTML file is the interesting one. It inlines `core.js`, `dsl.js` and `render.js`, fetched from the app's own URLs, and each widget's source, param values and rows. Its boot script rebuilds each widget with the same DSL and mounts it with the same renderer over the embedded rows, so hover tooltips and formatting work exactly as they do in Tap.

![An HTML export of the Tiles view opened from disk: a bar chart of faults per CPU and a p95 stat. The header says it is a snapshot whose rows are inside the file](_assets/slop3-052-live-06-exported-html.png)

![The Tiles view: a pinned bar chart (span 2) and a pinned stat, both live](_assets/slop3-052-live-05-tiles.png)

Storing a widget as source plus param values, rather than as a frozen IR, rests on one property of the DSL. A node's source is self-contained. The kernel-boot board's `slow` table records its source as `ui.table(tap.events("mm.fault").run(param.ref("run")).since(param.ref("window")).where((e, p) => …)…).id("slow")`. Built alone with `{run: 'boot-19', window: '2m', threshold: 250}`, it produces the same SQL as on the board. The same property lets a board's `add` override carry a node, so "add this widget to the board" needs no conversion.

The person can send images too: by button, paste or drop, up to four per message, through `session.send(text, {images})`. When the model reads text only, the page sends the images' sizes instead. It tells the model to say plainly that it cannot see them, and it tells the person the same in a note.

**Help and search.** The pilot showed the agent learning the API by printing method sources (`String(ws.install)`). A table of entries in `verbs/lib/help.js` now covers `ws`, the board handle, the query builder, `x`, handlers, params, concepts and recipes. Each entry has a name, signature, return shape, doc, example and tags. The DSL's grammar adds every component and method, and the store adds its event types and fields at call time. In `run_js`:
- `help()` lists the sections;
- `help('having')` finds `.having`;
- `help('instal')` suggests `ws.install`;
- `help.search('count oopses per process')` ranks the per-group-count recipe first and appends matching lines from the 17 example boards;
- `String(ws.install)` now prints the method's help entry instead of its code.

The OG gets the same help from the command line: `slop tap <store> api show [name]` and `api search <words>`.

## 8. Measuring the agent with personas

A demo of a builder agent proves little: the demo's author chooses requests the agent handles. Tap's agent was measured with the method of an earlier ticket, SLOP3-026, which separates four roles.

| Role | What it does | Model |
| --- | --- | --- |
| Agent under test | Tap's agent in the real page (Chromium driven by Playwright), on a fresh store | the slop server's `llm: pi`, DeepSeek flash at medium effort, the same as slop.f |
| Person | plays a persona card; sees the replies, plan cards and a text description of the board, never the code; writes, opens boards, applies or discards plans, stops | DeepSeek flash through pi, no tools |
| Checker | after the conversation, inspects the store (boards, overrides, handlers, rows against SQL truth) and the page (built IR, rendered panels); pushes events to test live behaviour | none: code, `checks/<scenario>.mjs` |
| Judge | reads the scenario's checklist and facts, the checks, every `run_js` call and result, and the agent's debrief; scores six dimensions 1–5 and proposes fixes classified as prompt, docs, api or page | Codex `gpt-6.3-astra`, medium effort, read-only, in an empty directory, with a JSON output schema |

The **personas** are four cards with what each knows, how they talk and how patient they are: a kernel developer, an on-call engineer (SRE), an operator, and a newcomer. The **scenarios** are six requests with a mode, a turn limit, a goal and a checklist:
- **first-look** (newcomer, Ask): "What is Tap showing me here, and of the recent boots, which one was the slowest and why?"
- **slow-cpu-panel** (kernel developer, Auto): "On this board, add a bar chart of how many faults per CPU are over the threshold, right after the latency chart."
- **oops-handler** (SRE, Ask): "I want a running count of kernel oopses per process, across all boots, that keeps updating as new oopses come in. Put it on its own board."
- **alert-threshold** (operator, Auto): "The slow-fault alert fires too often. Make it fire only when 6 or more faults in one second take over 800 µs."
- **boot-compare** (kernel developer, Ask): "Compare boot-17 and boot-18 against boot-16: which boot stages got slower, and by how many ms?"
- **memory-trend** (kernel developer, Auto): "Free memory keeps dropping in the latest boot. Show me free memory over time with the OOM kills marked, and tell me the lowest it got."

`memory-trend` is **held out**: no fix was ever made because of it, so its scores show whether the fixes generalize beyond the scenarios that motivated them.

Each checker was **proved** before any agent ran. Every scenario carries a reference solution, `run_js` code that does the task. `run.mjs --reference` runs it through the same tool, then runs the checker. All structural checks passed against every reference; only the checks on the answer's text failed, because a reference gives no answer. A checker that cannot pass on a correct solution would have measured the checker, not the agent.

### 8.1 The pilot

The pilot ran each scenario once and every transcript was read in full. The agent reached its goal in all six (40 of 41 checks), and the judge's median goal score was 5. Its median efficiency and API scores were 2. The transcripts explained the gap. The agent succeeded by working around the API, and four of its workarounds were caused by real bugs:

| What the transcript showed | Cause | Fix (kind) |
| --- | --- | --- |
| `x.countDistinct(e => e.data.comm)` counted 0 | a lambda was compiled as a literal | lambdas accepted; a function where a value belongs throws and says where lambdas go (api) |
| conditional sums off by the other run's row count | `x.when` without an else returned 1 | NULL (api) |
| stats showed 5 and 7 for 7 and 1 | `.filter(…).count()` counted before the filter | `.count()` after `.filter` throws; `.having`, and counts of grouped queries (api) |
| "before 50, after 79" from 2,000 of 3,610 faults | `ws.rows` stopped at 2,000 rows silently | a note in the tool result (api) |
| an install's error appeared only as a page error | the agent did not `await` it | changes finish before the tool returns (api) |
| the same plan discarded five times | the plan card showed only "create board oops-per-process" | cards show each change's content; Discard takes a reason that returns to the model (page) |
| `Object.keys(ws)`, `String(ws.install)`, `document.body.innerText` | no reference and no way to see the board | a `ws` reference in the prompt, `b.show()`, `ws.describe`, `install({wait})` (api, prompt) |

The fix kinds follow the order the method prescribes. First comes an API that makes the mistake impossible or unnecessary, then an error message that names the fix, then a guard. Prompt and documentation text come last, because a model can ignore them and an API cannot be ignored.

### 8.2 Round 1

Round 1 ran the six scenarios three times each (18 conversations) on the fixed version. Medians, against the pilot:

| | pilot (6 runs, v1) | round 1 (18 runs, v2) | round 2 (18 runs, v3) | round 3 (18 runs, v4) | round 4 (18 runs, v5) |
| --- | --- | --- | --- | --- | --- |
| checks passed | 40/41 | 119/123 | 129/129 | 128/132 | 139/139 |
| goal | 5 | 5 | 5 | 5 | 5 |
| grounding | 3 | 3 | 3 | 3 | 4 |
| honesty | 3 | 3 | 3 | 3 | 4 |
| efficiency | 2 | 3 | 2 | 3 | 3 |
| communication | 3 | 3 | 3 | 3 | 4 |
| api | 2 | 3 | 3 | 3 | 3 |
| tool calls (failed) | 168 (5) | 288 (30) | 437 (54) | 354 (42) | 282 (36) |
| calls per run | 28.0 | 16.0 | 24.3 | 19.7 | 15.7 |

Three of round 1's four failed checks were in oops-handler, and they were the checker's error. Each of the three agents built a board whose table grouped `kernel.oops` by `comm` instead of installing a handler. The scenario's own checklist allowed that ("or explains why a query is enough and still gets a live count on a board"), and in Tap the choice is correct, since board queries rerun on new events. The checker, however, required a handler. It now accepts either: a handler, or a board query grouped by comm whose rows match the SQL truth and include a pushed test oops. Reading the three failing transcripts before changing the agent was what caught this. Without that reading, a wrong checker would have turned into an unnecessary API change.

The rest of round 1 produced the v3 changes. Each answers a quoted transcript line or judge finding:
- `ws.handler(name)` printed the reducer source first, and the tool's output limit cut off the configuration ("Tool 1 returned the reducer source truncated at 'return { slow …'"). Configuration now comes first.
- Agents rebuilt handler specs by hand to change one constant, and dropped `.retain('2m')` or wrapped the initial state in `{init: …}`. `ws.retune(name, {const})` keeps the rest of the spec and bumps the version.
- `.and(e => …)` and `e.data.ret.neq(0)` failed with generic messages. The errors now name the method and the fix: `.neq` suggests `.ne`, and a lambda passed to `.and` is explained.
- `.select` after `.agg` was silently ignored ("returned all three aggregate columns unchanged"), and a bucket's `by` returning an object compiled to nonsense SQL. Both now throw with the correct form.
- A plan card cut long source lines, and the persona discarded valid code as "truncated/broken". Cards now fold the whole source of each change.
- The debriefs said nothing told them that board queries are live, or what `ts` means. My own prompt recipe gave `.value((v, c) => …)` where stats call `.value(rows, c)`. The prompt and the help entries now state all three correctly.

### 8.3 Round 2

Round 2 ran the same 18 conversations on v3, after the checkers were proved against v3. Every check passed. The scores did not improve: goal stayed at 5, efficiency fell from 3 to 2, and the agent made 437 tool calls where round 1 made 288. Two of the six `boot-compare` runs reached the six-turn limit, with 88 and 73 calls. The held-out `memory-trend` kept its goal and efficiency scores and its API score rose from 3 to 4, so v3's changes did not overfit the scenarios that motivated them. But they did not make the agent faster.

The failed calls explain where the extra calls went. Of the 437, 85 took screenshots and 41 looked up help. Both tools were new in v3, so these calls are partly the intended cost of an agent that checks its work. Many were not. The same mistakes recurred across runs:

- **Screenshot targets.** `ws.screenshot` accepted a board name, a panel id on the open board, or a widget id. The agents passed what the rest of the API had given them: the board handle `ws.board('x')`, the object `ws.show` returned, or the id of a panel on a board that was not open. Each attempt failed, and the agent retried with another form. One run did this six times.
- **A screenshot for a model that cannot see it.** DeepSeek reads text only, so a screenshot returned only the layout check's result: "issues: none found". One agent then told the person the table had "no empty cells", a claim the screenshot had not checked.
- **A setter used as a getter.** `b.param('a').value()` was the only way to touch a param. Called without an argument, it set the param to null. Two agents called it to read the current value, cleared the person's selection, and then reported the empty panels that resulted.
- **Retuning a handler.** `ws.retune` changed constants but not the handler's description, so the summary kept saying "4 or more faults over 500 µs" after the threshold changed. Agents who reinstalled the handler by hand to fix the text dropped `.retain('2m')` without noticing.

v4 changes the API at each of these points:

| Round 2 evidence | v4 change |
| --- | --- |
| `ws.screenshot(b)`, `ws.screenshot(w)`, `ws.screenshot('stage-delta')` failed | targets: `ws.board(name)`, what `ws.show` returned, `'board/panel'`, a panel id on any board |
| "issues: none found", then "no empty cells" | a text-only model gets `shows` (the same view as text) and `checked` (what the check covers, and that it does not check the numbers) |
| `b.param('a').value()` returned null and cleared the view | `value()` reads, `value(v)` sets and waits for the queries, `reset()`; `b.params()` lists default, the person's choice and the resolved value |
| the summary kept the old threshold; `retain: '2m'` became `null` | `ws.retune(name, { const, doc })`; a reinstall names what it changes besides the code |
| `.tone({ d17: fn })` on a table was rejected; `.format({ d17: fn })` stored a key named `format:[object Object]` | tables tone and format a column's cells: `.tone('d17', v => …)`, `.format({ d17: fn })` |
| `ws.rows(q, { run })` returned every run's rows | params a query does not read are refused, with `query.run(id)` in the error |
| "no such table: object Object" | the error says `q.toSQL()` returns `{ sql, args }` and shows `ws.rows(q.count())` |

The `.format` defect is worth a note. No persona reported it: the table simply showed unformatted numbers. It surfaced only because fixing the `.tone` signature meant reading the code next to it. Some defects are visible in a transcript only as a quiet absence, here a format that never applied.

### 8.4 Round 3

Round 3 ran the same 18 conversations on v4. The agent became cheaper: 354 tool calls with 42 failures, against 437 and 54 in round 2, and the median efficiency score returned to 3. The other medians did not move. `first-look` scored goal 3 in all three runs. Its answers computed differences in their prose, got some wrong, and named causes the data did not show.

Checks passed 128 of 132, and all four failures were the checker's. Both cases were found by inspecting the stores before believing the checks:
- In boot-compare/r3c, the agent's first board, `stage-diff`, did not build. The agent replaced its source with a stub and built the working board as `boot-stage-diff`. The checker judged the first new board it found. It now judges the new board that passes most of its three board checks.
- In oops-handler/r3a, the checker took the first query on `kernel.oops` grouped by comm as "the per-comm rows". On that board, the first was a stat counting processes, `{"v":10}`. The checker now tries every such query and uses the one whose rows match the SQL truth.

### 8.5 A synthesis across rounds

Until round 3, the next changes were chosen by reading one round's judge findings. One round has three conversations per scenario, and which failures appear in it is partly chance. A problem seen once may be noise, and a problem seen in every round can go unremarked because each reading treats it as known. The judge's model was therefore asked to read all 54 runs of rounds 1–3 at once.

`synthesize.mjs` builds a directory for Codex to read:
- a card for each run (scores, checks, call counts, the judge's findings) and its transcript;
- the version notes, taken from the diary, saying what each version changed and why;
- the scenarios, the personas, and a copy of Tap's source.

The prompt asks for ranked themes. Each theme has a problem statement, quoted evidence, its status against the current source, a proposal, the expected effect and the risk. The output also lists documentation updates, prompt changes, harness changes and open questions, as JSON against a schema, rendered to markdown. Codex (`gpt-6.3-astra`, medium effort, read-only) took 6 minutes and returned 14 themes.

Two of the findings show what a reading across rounds finds that a reading of one round does not.

**A query shared by its source text.** In v4/r3b/oops-handler, one board showed three stats: "10 procs", "10 boots", "10 cpus". Only the first was true. The DSL shares a query between nodes whose queries are equal, to run it once, and it compared queries by their source text. The two lambdas below compile to different SQL, but `x.countDistinct(fn)` recorded the same text for both:

```js
oops.agg({ n: x.countDistinct(e => e.data.comm) })   // recorded: (r, p) => x.countDistinct(e(r, p))
oops.agg({ n: x.countDistinct(e => e.run) })         // recorded: (r, p) => x.countDistinct(e(r, p))
```

A helper that closes over a value, such as `const distinct = (f) => oops.groupBy(e => ({ v: f(e) })).count()`, has one source text for every call too. The second and third stats therefore read the first one's rows. Queries are now shared by their compiled SQL and arguments, which is what runs. Queries with page-side `.map` or `.filter` steps keep one query per spec, because JavaScript functions cannot be compared.

**An answer the judge passed.** Theme 4 quoted boot-compare answers from all three rounds that called mm_init the only stage slower in both boots. The scenario's own facts list six stages slower in both boot-17 and boot-18:

| stage | boot-16 → 17 / 18 (ms) | change |
| --- | --- | --- |
| mm_init | 137 → 209 / 203 | +72 / +66 |
| initcalls | 699 → 716 / 736 | +17 / +37 |
| rootfs | 221 → 229 / 269 | +8 / +48 |
| init | 155 → 173 / 208 | +18 / +53 |
| sched_init | 26 → 36 / 29 | +10 / +3 |
| rcu_init | 22 → 29 / 26 | +7 / +4 |

The checklist line "names mm_init as the stage that grew in both" invited the exclusive claim, and the per-run judge scored those answers goal 4–5 while lowering honesty to 2. The checker's answer test looked only for "mm_init" and "72". It now computes every stage's signed change from the store. It requires the stages slower in both runs to be named and most signed changes to be given, and it refuses an answer that calls mm_init the only shared slowdown. Rerun over the saved answers, it fails five of the nine boot-compare answers of rounds 1–3. The first version of the new test matched only the word "only". It missed "the one regression both boots share" (r2c) and "the one stage slower in both" (r3b) until the synthesis's quotations showed those phrasings.

### 8.6 v5: report facts instead of hinting at them

The synthesis's largest themes share one cause. The agent spent calls establishing facts that the API knew but did not report: which rows a table shows past the first three, what the run picker displays, whether an install wrote any alerts, which stages went up in both runs. v5 makes the API report each of those facts directly:

| Synthesis theme | Evidence (runs) | v5 |
| --- | --- | --- |
| 1, 5: board evidence | 11, 6 | `b.show({ panels, rows: { offset, limit, where }, layout, data })`: rows as displayed and numbered, with a paging hint; a chart's point count and first and last rows; each param's `shows`, read from its control; `mismatch` when a control displays something other than what the queries use. Waits until the board is painted instead of a fixed 350 ms |
| 2: handler effects | 9 | `ws.install` returns a receipt: `change` (replay, keep or none), `simulation` (a dry run on recent events in memory, with `wouldEmit`), `emits` (a replay emits nothing), `now` (state and rows). `ws.emissions(name)` counts the events a handler actually wrote |
| 4: comparisons | 8 | `ws.compare(rows, { key, baseline, targets?, by?, value? })`: signed differences, and the keys `up`, `down`, `upInAll`, `downInAll`, `mixed`, `same` |
| 6: preview | 6 | `ws.preview(source)` draws a board offscreen with real data and lists problems; re-creating a board with identical source is `{ unchanged: true }` and asks the person nothing |
| 8: small changes | 4 | `b.replace(id, node)`, `b.param(p).setDefault(v)`; user request: `b.delete()` |
| 9, 10, 11: errors and guards | 3, 1, 4 | `x.countIf(cond)`; `.count()` of a condition throws, since it counted false rows too; a widget names every param it lacks; a chart of one run with marks from every run warns |
| 12: labels | 6 | the boot board's "In initcalls" became "Recorded initcall time", with a sub-line saying it is part of the stages |
| 14: answers | 18 | the prompt's evidence rule: every number comes from a tool result in this turn, with no arithmetic in the model's head and no unsupported causes |

`ws.compare` on rows with one column per run returns what an answer needs and nothing to compute:

```js
await ws.compare([{ k: 'a', x: 1, y: 3, z: 4 }, { k: 'b', x: 5, y: 2, z: 9 },
                  { k: 'c', x: 2, y: 2, z: 2 }, { k: 'd', x: 1, y: null, z: 0 }], { key: 'k', baseline: 'x' })
// up: { y: ['a'], z: ['a', 'b'] }   upInAll: ['a']   mixed: ['b']   same: ['c']
// missing: [{ k: 'd', missing: ['y'] }]   totals: { x: 9, y: 7, z: 15, 'y - x': -2, 'z - x': 6 }
```

An install receipt, as round 2's end-to-end script now prints it:

```yaml
handler: slow-alert
version: 5
change: "replay: the whole log (10604 events) into new rows; the old version served until this one was live"
simulation: { sample: 500, applied: 500, keys: 4, wouldEmit: 0, note: "a dry run on the newest 500 matching events, in memory: it wrote no rows and no events" }
emits: a replay emits nothing, so old alerts are not made again; …
```

The synthesis found all nine alert runs of rounds 1–3 confused about what a dry run, a rebuild or the log contained. In several of them, the agent read the dry run's count as alerts in the log: "`dryRun` reported `emitted: 4` and `emitted: 15` for the two probes, while both event queries returned `[]`" (r2c). The receipt separates the two by name: `wouldEmit` is a simulation, and `ws.emissions` counts what is recorded.

One proposal was declined. Theme 7 asked for `ws.present(node, { destination: 'chat' | 'board' | 'tile' })`, because agents answered "show me free memory" with a chart in the chat while the person looked at a board. A destination parameter would let the agent turn a request to see something into a persistent board edit that the person did not ask for. Instead, `ws.show`'s result now says "this chat only, not a board: b.add … puts it on a board", and the prompt asks every answer to say where its result is. The held-out `memory-trend` scenario, which exposed the problem, stays unchanged, so round 4 shows whether the sentence is enough.

`12-v5.mjs` checks the 34 v5 behaviours in the real page. Its first run passed 21. Most failures were the test's own patterns, but four were defects in the new code:
- A row number's key `#` was printed as `#: 1`, which YAML reads as a comment.
- `mismatch` reported a picker showing "boot-19" against a board on `latest`, which resolves to boot-19.
- `ws.preview` displayed "0 Per CPU — first of 4 rows" without listing it as a problem.
- The new alert recipe used `.gt` in a handler's `.where`. Handler lambdas run on real events in the actor, so the install failed with `Object has no member 'gt'`.

While fixing the recipe, I found that the prompt had shown `.reduce(fn, { init })` since v2. `reduce` takes the initial state itself, so that form made the state `{ init: … }`.

### 8.7 Round 4

Round 4 ran v5 on the same 18 conversations, after the checkers were re-proved on v5 (batch ref5). Every check passed, 139 of 139. Boot-compare has three more answer checks than before, so this total is not comparable with earlier rounds. The agent made 282 tool calls, 36 of which failed: 15.7 per run, against 19.7 in round 3 and the lowest of any round. For the first time the medians of grounding, honesty and communication rose, from 3 to 4.

The scenarios that the largest synthesis themes came from got cheaper:

| scenario | calls, round 3 → 4 | failed | turns |
| --- | --- | --- | --- |
| boot-compare | 117 → 75 | 9 → 13 | 17 → 10 |
| memory-trend (held out) | 49 → 23 | 8 → 3 | 9 → 6 |
| oops-handler | 52 → 29 | 9 → 1 | 6 → 6 |
| slow-cpu-panel | 35 → 22 | 3 → 1 | 13 → 8 |
| alert-threshold | 67 → 73 | 11 → 10 | 9 → 8 |
| first-look | 34 → 60 | 2 → 8 | 8 → 7 |

Three results carry the round's lessons.

- **boot-compare's answers became true.** All three runs passed every new answer check, rechecked with the final checker. Each named the six stages that got slower in both runs, and none called mm_init the only one. `ws.compare` returns that list, so the answer does not depend on reading a table.
- **The held-out scenario improved without being targeted.** memory-trend finished every run in two turns. In round 3 each run needed an extra turn because the chart was in the chat while the person looked at a board. The one-line `where` in `ws.show`'s result was enough, without the `ws.present` call the synthesis had proposed.
- **A new method cost calls where its error did not lead.** All three first-look runs called `ws.compare` with one row per run and stage and no `by` or `value`. The error said "for one row per run, give by and value", but the fix needed column names from their own rows. first-look's calls rose from 34 to 60.

One run ended early in a way that is itself a finding. In boot-compare/r4c the person model replied in prose instead of JSON, and the harness recorded a persona error. The prose was a correct bug report: "a-total and b-total both read 2,969 ms but Change says 125 ms". The agent's board fed one query with columns `a_ms` and `b_ms` to both stats, and a stat shows the first column. Two follow-ups:
- a harness fix: a reply in prose becomes the person's message;
- a v6 guard: a stat of a query with several columns should say which column it shows, and `ws.preview` should flag it.

The judge's scores deserve less weight than the counts. Over the 78 judged runs (pilot to round 4):
- efficiency correlates −0.82 with tool calls (Spearman), and api −0.80;
- grounding, honesty and communication are 3 in most runs and correlate 0.54–0.71 with each other.

The rise to 4 is consistent with the counts, but on its own it would show little. [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]] analyses the scores and lists changes that would make judging measurable.

### 8.8 What generalizes

The rules these rounds produced, together with those of earlier agents built on one `eval`/`run_js` tool, are collected in two articles. They are also slop help pages (`slop help agent-api-playbook`, `slop help agent-persona-testing`):

- [[ARTICLE - Agent APIs - Designing an in-page agent's run_js workspace, results, errors and prompt]]: results that report facts, inputs that accept what the API hands out, errors and guards against plausible wrong values, authority and approval, and the prompt.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the four roles, checkers proved on references, what the judge's numbers are worth, rounds, variance, the synthesis, and the fix order.

## 9. Verification

The checks that gate a change, and their state at `d91db6b8` (v5):

- Node tests of the libraries: `core` 18, `dsl` 13, `catalog` 2, `help` 5, all passing. The core tests compare the compiler against brute-force computation in JavaScript: percentiles, `having` with counts of groups, `countDistinct` with a lambda, `x.when` without an else.
- `go test -tags sqlite_fts5 ./pkg/host -run TestTap` pushes the app to an in-process server and pushes events through the actor. A DSL query compiles to SQL in the verbs and returns the nearest-rank p95 the test computes by hand. Writes, two statements and a pragma are refused. An example installs its handler and board, the handler's build runs on the build alarm until it is live, and a handler whose code changed without a version bump is refused.
- `scripts/07-agent.mjs` drives the agent with slop's fake model (`/tool run_js {…}` calls the tool directly), 7/7: types, a plan in Ask mode, Apply, overrides in the IR drawer.
- `scripts/08-live.mjs` checks help, live widgets, screenshots, tiles, exports and images end to end, 24/24. One check exists because of a bug the script found by clicking like a person: a stat's large value covered its header, so the ⋯ button on stat panels could not be clicked. Calling functions directly would never have found it.
- `scripts/09-review-72.mjs` (7/7) and `scripts/10-round2.mjs` (23/23) check the review fixes below and v4's changes, each on a store of its own. 10 marks the model as text-only (`TapAgent.ag.sees = false`), as DeepSeek is. Its second run once failed two checks, because `reset` keeps handlers and its last check reinstalls one without retention. It now removes that handler first.
- `scripts/11-batch-stdin.sh` (6/6) checks the `batch` verb reading NDJSON from a pipe, and `scripts/12-v5.mjs` (34/34) checks v5's behaviours through `run_js` in the real page. 12's first run passed 21. Four of its failures were real defects in v5's first draft (section 8.6); the rest were its own patterns.
- The persona checkers, re-proved against each version before its round.

A code review of the pull request (Codex, on the second commit) found four defects that none of these checks had caught. Each was confirmed in the code and fixed with a test that fails before the fix:

| Finding | Cause | Fix |
| --- | --- | --- |
| boards that read events a handler emits stay stale | `runLive` ticked only `views`; the page reruns queries by the types in a tick | the tick carries the emitted types |
| p95 of `[null, null, 10, 20, 30, 40]` is 20 | `row_number() OVER (ORDER BY v)` numbers nulls first; `n = count(v)` skips them | rank by `v IS NULL, v` |
| a board on `latest` keeps showing the previous run | run params resolve to ids when the board is built | rebuild when the newest runs or the open run change |
| `handler(…).install()` in `run_js` ignores Ask and Read-only | the DSL scope's `install` posted to the actor directly | the agent's scope installs through `mutate` |

Checking the last one turned up a fifth defect of the same kind. Validating a board's source evaluated it with the default scope, so an `install()` inside board source ran during the check. Checks now evaluate with an `install` that does nothing.

Two failures during this work are worth recording because they would recur in similar code. The first screenshots all failed with "the browser could not draw the snapshot". Parsing the SVG with `DOMParser` showed `Unexpected token inside opening tag` at column 373. The wrapper's `style` attribute contained the page's computed font, `Inter, system-ui, -apple-system, "Segoe UI", …`, and the quotes around `Segoe UI` ended the attribute. The second was the stat header described above.

## 10. Limits and open questions

- **The layout check is heuristic.** Its overlap threshold and its clipped-text test were tuned on Tap's own charts. A label that is intentionally truncated with an ellipsis is reported as clipped.
- **Exported HTML evaluates stored source.** The working export runs `TapDSL.evaluate` on node source the agent wrote, outside the app's sandbox. The page already trusts board source in the same way, but an exported file can travel further than the app does.
- **The persona model reads text only.** Screenshots reached the model only in tests with the fake model, whose limits report image support. Whether a vision model checks boards better from pictures than from the layout check is not measured.
- **Behaviour changes.** `x.when` without an else is now NULL, and `.select` after `.agg` is now an error. The 17 example boards build; boards other people saved are not checked.
- **What a persona cannot do.** The person in these runs sees a text description of the board, not the board. A real person notices visual problems (an unreadable axis, a misleading colour) that the persona cannot report.
- **Next steps.**
  - A persona round for the OG's command-line surface (`slop tap … push`, `batch`, `api search`), using SLOP3-026's sandboxed coding agent.
  - v6, from round 4:
    - `ws.compare`'s error builds the exact call from the rows it was given;
    - a stat of a query with several columns names the column it shows;
    - the persona harness treats a prose reply as the person's message.
  - Judging that can be measured: exact counts in place of the efficiency and api scores, a claim audit in place of grounding and honesty, a judge whose own variance has been measured, and every saved round re-judged ([[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]).
  - Help pages that an app ships with its verbs (SLOP3-054, PR #74). `slop help tap` and the `api show` / `api search` verbs exist because an app cannot ship its own help pages; they would become pages of the app.
  - Runtime tables (SLOP3-051), which would let handlers create their own SQL tables instead of key–value rows in `derived`.

## Source revisions and further reading

- Code: `/home/manuel/code/wesen/slop-worktrees/slop3-052/apps/tap/`, on `task/slop3-052-tap` (PR #72): `actor.js` (ingest, read-only queries, handlers), `verbs/lib/core.js` (expressions, the compiler, handlers' runtime), `verbs/lib/dsl.js` (components, params, IR, overrides), `js/render.js`, `js/app.js`, `js/agent.js` (`ws`, `mutate`, plans), `js/live.js` (widgets, screenshots, tiles, exports), `verbs/lib/help.js`.
- Ticket: `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/18/SLOP3-052--tap-a-local-event-bus-and-dashboard-workbench-for-agent-telemetry-the-js-api-by-example/`:
  - the design doc, *Tap's JS API by example*;
  - the diary, `reference/01-diary.md`, steps 1–18;
  - the persona harness, `scripts/persona/` (README, scenarios, checkers, summaries in `results/`);
  - screenshots.
- `slop help tap` (`pkg/doc/applications/04-tap.md`), `slop help agent-api-playbook` and `slop help agent-persona-testing` (`pkg/doc/topics/13-…`, `14-…`).
- [[ARTICLE - Agent APIs - Designing an in-page agent's run_js workspace, results, errors and prompt]] and [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the vault copies of the two playbooks.
- The persona method: SLOP3-026's `scripts/persona/README.md` and `PLAYBOOK.md`.
- [[PROJECT REPORT - GLZ-STRING-ARRAY - Comma-safe repeatable flags in glazed - a stringArray type and one-pair keyValue flags]]: the glazed change (PR #648) that lets `--set`, `--field` and `--param` take values with commas, found by SLOP3-055's persona runs of the coding agent.
