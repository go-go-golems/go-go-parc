---
title: "Tap board contracts: declared event types, derived field use, and one contract for the agent that sends the data"
aliases:
  - "SLOP3-058 report"
  - "Tap board contracts"
type: project-report
created: 2026-12-19
date: 2026-12-19
project: tap
repo: /home/manuel/code/wesen/slop-computer
ticket: SLOP3-058
tickets: [SLOP3-058, SLOP3-057, SLOP3-052]
pr: https://github.com/go-go-golems/slop-computer/pull/72
revisions:
  before: "811a337b"
  phase-1: "953c3377"
  phase-2: "a574920c"
  phase-3: "9609e8e6"
  phase-4: "86cbaf4d"
  phase-5: "867497a2"
  phase-6: "88345173"
  phase-7: "38c76496"
  merge-main: "7764a163"
  review-fixes: "9dac796c"
  docs-after-review: "9df230b0"
  harness-round-4: "139452a"
  harness-after-review: "26d6a49"
  route-dropped: "6667966b"
  published: "slop.f tap store, rev 56"
tags: [project, slop, tap, agents, schemas, documentation, contracts]
status: active
---

# Tap board contracts: declared event types, derived field use, and one contract for the agent that sends the data

This report explains how a Tap board came to describe its own input. A board reads events that some other program sends, and until this change the program's author had to be told, in conversation, which event types and fields the board needed. A board now carries a **contract**: one document that says what the board answers, which fields it reads and how, what each field means, how to send it, and whether what has arrived so far matches. The report covers the two kinds of knowledge a contract holds, how Tap derives one of them from symbolic queries, how declarations written in a board's JavaScript reach the store, the three moments at which data is checked against them, and why the contract ended up with no HTTP route.

> [!summary]
> - A contract has two halves. The **hand-written** half is in the board's source: `dash().doc('…')` and `tap.type(name, { doc, fields })`. The **derived** half is computed: which fields each panel's queries read, the kind each use implies, and what the events carried. The derived half cannot drift from the board.
> - Tap's queries are symbolic, so `C.fieldUse(spec)` reads field use from a query's spec without running it: `e.data.ms.p(95)` is an aggregate node over a path node, and the aggregate says "number".
> - Declarations reach the store, `types/TYPE.boards[board]`, through the actor, the only writer of `types/`. The first version had the actor evaluate board source; a code review showed that this ran code an interact user wrote as the store. Now every writer saves the board's **facts**, plain JSON, and the actor only validates them (sections 5 and 11). The data is then checked at build time, at ingest and in the contract.
> - A review round of persona runs filled a board with and without its declarations: every run filled it, and both control agents found `board contract` on their own (section 11).
> - The contract is the same on the CLI (`board contract`), in the page (⧉ For agents, Copy) and for the page agent (`ws.contract`). It also had an HTTP route for a while. That route broke every mount whose API policy listed Tap's older routes, because slop runs an actor only when its mounts allow every route it declares. No agent used it, so it was removed (section 8).

## 1. The problem

Tap is a slop app that keeps an event log and draws live **boards** over it. An event is a type name and a JSON object (`{"type": "pantry.request", "data": {"route": "/items/:id", "ms": 12.5, "status": 200}}`). A board is JavaScript in a small query language: `tap.events('pantry.request').where(e => e.data.status.gte(500)).count()` counts server errors.

The person or agent who writes a board knows which fields it reads. The program that sends events is usually instrumented by someone else. In the persona runs that tuned Tap's CLI, that someone was a coding agent (the "OG", pi with deepseek in a sandbox), and it learned a board's needs by reading query code, by calling `fields TYPE`, or by asking. Round 3's command log shows the cost of the second path: `tap fields` was called 14 times and failed 7 times, in two runs, all with the same message:

```text
error: Error: no events of type http.request yet
```

`fields` inferred fields from the newest events, so it had nothing to say about a type before its first event, which is exactly when an instrumenting agent needs it. The round's synthesis put it more generally: every alert conversation began with the page agent "needing real traffic or a contract".

Three pieces of a contract already existed and were disconnected:

| Piece | Where | State before this work |
|---|---|---|
| `tap.type(t).doc(d)` in board source | `dsl.js` | Stored `d` in `env.typeDocs[t]`, which nothing read |
| `dash(name).doc(x)` and a panel's `.doc(x)` | `dsl.js`, drawn by `evalDocs` in `app.js` | Took `{summary, body, facts}`; a **string** was silently dropped, because `evalDocs` reads `x.summary` |
| Build warnings | `create().warnings` in `dsl.js` | Shown in the page; `board check` and `board save` never printed them |

## 2. Two kinds of knowledge

A contract must say things only a person knows: that `route` is the Express pattern and not the URL, that `ms` excludes network time, that a 409 is a refusal rather than an error. It must also say things nobody should have to write: that panel `p95` computes the 95th percentile of `ms`, that `errors` compares `status` with 500, that the last 120 events carried `status` as a string. The design keeps these apart because they fail differently. Hand-written text goes stale when the board changes and nobody edits the text. Derived facts cannot go stale, because they are computed from the board and the store whenever the contract is read.

```mermaid
flowchart TB
  H1["board source: dash().doc, panel .doc"] --> K
  H2["board source or lib: tap.type declarations"] --> K
  H3["describe: notes on a type"] --> K
  D1["queries: fields and their use (fieldUse)"] --> K
  D2["events: observed fields (inferFields)"] --> K
  D3["handlers: views and the types they reduce"] --> K
  D4["mounts: endpoint URLs and auth"] --> K
  K["TapContract.contract(ir, state)"] --> M["markdown(c)"]
  K --> J["the object (JSON)"]
  style K fill:#fdf3e1
```

The left column is written by people; the rest is computed. The rest of this report explains each input and then the object that joins them.

## 3. Deriving field use from symbolic queries

Tap evaluates a board's source at **build time**. Nothing in a query runs against data then. The lambda in `.where(e => e.data.status.gte(500))` receives a proxy row, and `e.data.status` returns an expression node instead of a value. Calling `.gte(500)` on that node returns another node. The board's IR keeps, for each query, a **spec**: a plain object whose `where`, `select`, `groupBy`, `agg` and `bucket` entries are trees of these nodes. The page later compiles the spec to SQL.

The nodes that matter here are few:

| Node | Shape | Made by |
|---|---|---|
| field | `{k: 'path', base: 'data', path: ['ms']}` | `e.data.ms` |
| literal | `{k: 'lit', v: 500}` | a value given to a method |
| binary op | `{k: 'op', op: '>=', a, b}` | `.gte(500)`, `.add(1)`, `.like('a%')` |
| function | `{k: 'fn', fn: 'lower', args}` | `.lower()`, `.round(1)` |
| aggregate | `{k: 'agg', fn: 'p', pct: 95, a}` | `.p(95)`, `.avg()`, `x.count()` |
| membership | `{k: 'in', a, list}` | `.in(['a', 'b'])` |

Every field a query reads appears as a `path` node, and the node directly above it says how the field is used. `e.data.ms.p(95)` is the tree `{k:'agg', fn:'p', pct:95, a:{k:'path', path:['ms']}}`: a percentile, so `ms` must be a number. `C.fieldUse(spec)` walks the spec and passes down, from each parent, the kind its use implies:

```js
const visit = (n, kind, use) => {
  switch (n.k) {
    case 'path': if (n.base === 'data') note(n.path.join('.'), kind, use); return;
    case 'agg':  visit(n.a, AGG_KIND[n.fn] || null, n.fn === 'p' ? '.p(' + n.pct + ')' : '.' + n.fn + '()'); return;
    case 'op':   // arithmetic → number; LIKE/GLOB → string; a comparison → the other side's literal kind
      [n.a, n.b].forEach((x) => { const o = x === n.a ? n.b : n.a;
        visit(x, ARITH_OPS[n.op] ? 'number' : n.op === 'LIKE' || n.op === 'GLOB' ? 'string' : o && o.k === 'lit' ? kindOf(o.v) : null,
              '.' + OPNAME[n.op] + '(' + litText(o) + ')'); });
      return;
    case 'in':   visit(n.a, kindOf(firstLiteral(n.list)), '.in([…])'); return;
    // fn, between, when, and a generic walk for the rest
  }
};
(spec.where || []).forEach((n) => visit(n, null, 'filter'));
Object.keys(spec.groupBy || {}).forEach((k) => visit(spec.groupBy[k], null, 'grouped by'));
Object.keys(spec.select || {}).forEach((k) => visit(spec.select[k], null, 'shown as ' + k));
Object.keys(spec.agg || {}).forEach((k) => visit(spec.agg[k], null, 'in ' + k));
```

For the query `tap.events('x').where(e => e.data.status.eq('fail').and(e.data.name.like('a%'))).groupBy(e => ({ n: e.data.name })).agg({ p: e => e.data.ms.p(95) })` the result is:

```json
{ "status": { "kinds": ["string"], "uses": [".eq('fail')"] },
  "name":   { "kinds": ["string"], "uses": [".like('a%')", "grouped by"] },
  "ms":     { "kinds": ["number"], "uses": [".p(95)"] } }
```

Two details were found by the fixtures, not by reading. An `.in([…])` list holds literal *nodes* (`{k:'lit', v:'a'}`), not raw values, so the kind has to be read from `list[0].v`. And `int` and `number` must agree with each other in every comparison, since a declared `number` field routinely arrives as an integer.

## 4. Declaring event types in the board's source

`tap.type` became a declaration. It takes an object, or it chains:

```js
const request = tap.type('pantry.request', {
  doc: 'One per HTTP request pantry serves.\n\nSent by the request middleware after the response.',
  run: 'required',
  fields: {
    route:  { type: 'string', doc: 'Express route pattern, not the URL', example: '/items/:id' },
    ms:     { type: 'number', unit: 'ms', doc: 'time in the handler' },
    status: ['int', 'HTTP status sent'],   // short for { type, doc }
    cache:  'boolean',                     // short for { type }
  },
})
const mem = tap.type('proc.mem').doc('Memory of the service, every 2 s').field('rss_mb', { type: 'number', unit: 'MB' })
ui.stat(tap.events(request).count())      // a declaration stands for its type name
```

Kinds use the vocabulary Tap's field inference already reported (`string`, `int`, `number`, `boolean`, `array`, `object`), plus `any`. Errors name what is allowed, in the style of the rest of the DSL: `ms: "units" is not a field property; did you mean "unit"?`.

One design point needs explaining: *which* declarations belong to *which* board. A DSL scope is reused. The page evaluates every board in one scope, and `status --all` evaluates all of them in a loop. If `ir.types` simply listed the scope's declarations, the third board in the loop would claim the first two boards' types. Each `evaluateBoard` call therefore gets an id. A declaration records the ids of the evaluations that made it, and `build()` copies only the declarations of the board's own evaluation into `ir.types`. Libraries complicate this, because `lib(name)` is cached per scope: a lib loaded by a second board does not run again. The scope therefore remembers which types each lib declared, and a cache hit marks them for the evaluation that loaded it.

The same phase fixed string docs. `C.docOf(text)` dedents a template literal and splits it at the first blank line into `{summary, body}`. It runs in `dash().doc` and in a panel's `docs+` op, so a board can say what it answers in markdown, which is what an agent writing a board naturally types.

## 5. Publishing declarations to the store

An agent that never opens the board's source should still find the declarations through `fields`, `types`, `status --all` and the page agent's `ws.types()`. All of these read the store document `types/TYPE`. Three facts decide how declarations get there:

1. `types/` is writable only by the actor (`"write": "self"` in `app.json`).
2. Boards are written from four places in two runtimes: the page's editor, the page agent, the page's override edits, and the CLI.
3. A slop actor can react to document commits (`on: {'doc:boards/*'(ctx, commit) {…}}`), and runs `setup(ctx)` once per app version.

The first version took the shortest path: the actor followed board commits with a reactor and evaluated each changed board's source itself. Section 11 explains why that was wrong: the actor's runtime runs as the store, and board source is written by anyone with interact. The design that shipped keeps the reactor and moves the evaluation to the writers. Each writer already evaluates the board it saves, in its own runtime and with its own rights: the page to draw it, the CLI to check it. So it also computes the board's **facts**, plain JSON, and saves them in the board's document. The facts hold:

- its declarations;
- which fields each panel reads, and how;
- its panels, params, docs and views;
- its build warnings.

The actor validates them (`cleanFacts`: the known shape, cut strings and lists, each declaration through `tap.type`'s own validation) and publishes from them:

```mermaid
sequenceDiagram
  participant W as a writer (page, page agent, CLI)
  participant S as store
  participant A as actor: reactor doc:boards/*
  participant T as types/TYPE
  W->>W: evaluate the source, build the IR, TapContract.facts(ir)
  W->>S: set boards/pantry { source, overrides, facts }
  S-->>A: commit { changes: [{ kind: 'doc', key: 'boards/pantry', op: 'set' }] }
  A->>A: cleanFacts(doc.facts); declsOf(facts)
  A->>T: boards.pantry = { summary, body, run, fields, at }
  A->>T: remove boards.pantry from types it no longer declares
```

Facts are stored as lists wherever order matters, because a document's object keys come back from the store sorted (Go's JSON), and a contract should list a type's fields in the order its author declared them.

The record keeps each board's declaration under its own key, beside `describe`'s notes, so a board that drops a field or is deleted removes exactly what it added:

```json
{ "type": "pantry.request",
  "fields": { "route": "the route pattern as registered in express" },
  "boards": { "pantry": { "summary": "One per HTTP request pantry serves.", "run": "required",
                          "fields": { "route": { "type": "string", "example": "/items/:id" },
                                      "ms": { "type": "number", "unit": "ms" } } } } }
```

Readers never interpret this record directly. `C.typeDecl(record)` computes the **effective declaration**: kinds, units and examples from the boards; the meaning of a field from `describe`'s note when there is one; a list of who declared what; `conflicts` where two boards give one field different kinds; and `schema`, which is true only when some board declared fields. `describe`'s notes alone are prose without kinds, and checks must not fire on them.

Two properties of slop's actors shaped the edges of this. A reactor sees only commits made after its version activated, so boards saved before the feature existed would never be published. `setup` republishes every board with facts once per version. It reads `types/` once, not once per board as the first version did; the review measured that first version at 9.7 s for 204 boards and 2000 types, against a 5 s turn limit. The test for it writes a board with hand-made facts into a store *before* pushing the app. The second property: an exception in `setup` marks the version broken. Facts that do not validate are skipped and logged. A board without facts (saved before board contracts, or by hand) publishes nothing and keeps whatever it had, and its HTTP contract answers 409 with how to refresh it.

## 6. Checking the data at three moments

With declarations in the store and field use derivable, data can be checked against declarations at three different times. Each catches a different mistake at the point where it is cheapest to fix.

**At build time**, `build()` compares each query's field use with the declarations of the types it reads: first the board's own, then the store's (through `env.typeDecl`). It warns on a field that is not declared and on a use that contradicts a declared kind:

```text
⚠ panel p95: e.data.lat_ms is not a declared field of pantry.request (declared: route, ms, status). Did you mean ms?
⚠ panel errors: status is declared string, but .gte(500) uses it as a number
⚠ pantry.request: boards disagree: status: board:other declares string, board:pantry declares int
```

The suggestion `ms` for `lat_ms` comes from a second matcher. Tap's `nearest` uses edit distance, and `lat_ms` is four edits from `ms`; `C.nearField` also matches across an underscore. A query that reads a type nobody declared, or a glob, is not checked: a field might belong to the undeclared type, and boards that declare nothing must not start warning. `board check` and `board save` now print these warnings; before this work they printed none.

**At ingest**, `ingest()` reads each type's declaration once per call and checks every event: a field of another kind, a value outside `values`, a missing required field, a missing run where a board requires one. Events are stored anyway, and the answer of `push`, `batch` and `POST /api/events` carries the messages:

```json
{ "n": 3, "seq": 6, "warnings": [ "job.done: ms is declared number, got string, e.g. \"1\" (2 events)" ] }
```

The first version put the value into the message (`got string "1"`), so two bad events produced two messages, and a batch of a thousand would produce a thousand. Messages are now keyed by the mismatch, carry the first value as an example, and count events.

**In the contract**, each field gets a status: `ok`, `not declared` (a panel reads it, the type has a schema, the field is not in it), `not seen` (declared or read, absent from the recent events), or `kind differs` (declared one kind, the events carry another).

The local test store showed why `kind differs` matters. Six events arrived with `status` set to the string `"ok"`. The board's `errors` panel, `count of status >= 500`, showed **6 of 6**. SQLite orders every text value above every number, so `'ok' >= 500` is true. The board looked healthy enough to be believed, and its error count was nonsense. The contract's table had flagged the field before anyone looked at the panel:

![The For agents pane: pantry.request with status flagged "kind differs", proc.mem never seen](_assets/slop3-058-for-agents.png)

## 7. The contract and where it is served

`verbs/lib/contract.js` is a UMD module, loaded by the actor, the verbs and the page. `contract(ir, state)` returns one object:

```js
{ board, title, store, version, doc: { summary, body },
  runs: 'required' | 'selected' | 'optional',
  types: [{ type, summary, body, declared, declaredBy, run, seen: { n, rate, last },
            fields: [{ name, kind, kindFrom, unit, doc, example, values, required,
                       used: [{ panel, use }], seen: { kind, example }, status }],
            alsoSeen, panels }],
  views, panels, params,
  send: { endpoints, examples, push, batch }, check, warnings }
```

A field's `kind` comes from the declaration, else from the use, else from the events, and `kindFrom` says which. A board that declares nothing therefore still gets a useful contract: every field it reads, with the kind its queries imply. `markdown(c)` renders the object with what to send first. Each type gets a table, its problems, and a ready command:

```text
| ms | number | ms | time in the handler, without the network | p95 (.p(95)); routes (.p(95)) | number |
| status | int |  | HTTP status sent; 409 is a refusal, not an error | errors (.gte(500)) | string |

⚠ status: kind differs: declared int, events carry string (e.g. "ok")

    slop tap ctrc push pantry.request --run <run> --set route=/items/:id --set ms=42.5 --set status=<status>
```

The push command uses `--set` only when every value survives it: `--set` turns plain decimals and `true`/`false`/`null` into JSON values, so a string field whose example is `"1234"` gets `--data '{…}'` instead.

The actor assembles the contract, because it holds the store's side of every input: `types/`, the observed types, the newest events for dotted paths, and the handlers. The board's side comes as facts. The CLI and the page compute fresh facts and pass them along; a caller that passes none gets the facts saved with the board (section 5). Each surface adds only the endpoint it knows:

| Surface | How it is reached | Endpoint it adds |
|---|---|---|
| CLI | `slop tap STORE board contract NAME [--json]` | each mount's URL and auth, from `b.show()` (the `endpoint` verb's code, moved into `contract.js`) |
| Page | ⧉ For agents: tables, **Copy for an agent**, Copy command | `slop.pageUrl()` |
| Page agent | `await ws.contract(name)`, the object plus `.markdown` | as the page |

Two details of the page surface come from how slop frames apps. A Tap page runs in an iframe on a per-store sandbox origin (`s<hex>.sbx.<host>/v/<snapshot>/`). The endpoint the page first named for `POST /api/events` was that sandbox address, which serves no API. The page's real address is only available through `slop.pageUrl()`, which the shell sends with the view. And slop's iframe allows `clipboard-write` but not `clipboard-read`, so Copy works while a test cannot read the clipboard from inside the frame. The browser check reads it from the shell's page. With both fixed, the copied markdown was identical to the CLI's except for the HTTP line and the "last seen" ages.

## 8. A new route is a breaking change, so the contract has none

The first version also served the contract over HTTP, at `GET /api/boards/:name/contract`. It was removed after the review, for a reason that belongs to slop rather than to Tap.

slop lets a mount carry an **API policy**: an allowlist of the actor routes it serves, plus middleware such as a required bearer token. `pkg/actor/routes.go` adds a rule in the other direction:

```go
// checkRoutePolicies fails when a route key is in no serving mount's
// allowlist (a mount without an API policy serves every route).
```

An actor that declares a route no serving mount allows is **broken**, and every call to it fails. Tap's recommended mount listed its two routes, `POST /api/events` and `GET /api/head`. Adding the contract route to the actor broke the round 1 host test at once:

```text
the actor is broken: actor_error: route GET /api/boards/:name/contract is in no API allowlist of the mounts serving t1
```

The same would have happened to slop.f's `tap` store on the next push, and it did happen to 64 run stores on the persona server until their mounts were updated. The rule exists for good reasons: an operator who writes an allowlist should never find a route they did not review. It does make adding a route to a deployed app an ordered, two-step upgrade.

Three ways out were considered:
- Keep the route and document the upgrade step. The first version did this.
- Change slop to skip a route outside every allowlist instead of breaking the actor. This would turn a loud failure at push time, naming the route, into a quiet `no route` later. It is also a platform change made for one app.
- Remove the route.

The review rounds decided it. In six persona runs every agent that read a contract used the CLI, and the page's Copy for an agent and `ws.contract` cover people and the page agent. Programs that have only a token and curl are the ones that send events, and `POST /api/events` already serves them. The route, its 404 and 409 branches, its `endpoint` row, the page's Copy URL button, the upgrade paragraphs and the HTTP test were deleted. Tap then went to slop.f with a plain push, because its mount still lists exactly the two routes the actor declares.

## 9. How it was built and tested

Each of the seven phases began with fixtures committed while failing, then the change, then the full Tap suites:

| Phase | Fixture (failing) → change | What it added |
|---|---|---|
| 1 | `963f3fc0` → `953c3377` | `tap.type` declarations, string docs, `ir.types` |
| 2 | `d963368c` → `a574920c` | `fieldUse`, build checks, warnings printed by check and save |
| 3 | `9d9fc09f` → `9609e8e6` | the reactor, `setup`, `typeDecl`, readers |
| 4 | `aa3f00cc` → `86cbaf4d` | `contract.js`, the action, the verb, an HTTP route (removed later, section 8) |
| 5 | (browser script) → `867497a2` | For agents, Copy, `ws.contract` |
| 6 | `24af2dbd` → `88345173` | ingest warnings |
| 7 | → `38c76496` | docs, API reference, agent prompt, the `og-work` example |
| review | (exploit and review fixtures) → `9dac796c` | facts instead of evaluation in the actor; the review's correctness fixes; round 4's suggestions |

At the end, 64 node tests passed, including 12 in `contract.test.js`. `pkg/host` passed, with `TestTapContract` covering publishing, removal, conflicts, the `setup` backfill, the CLI and HTTP contract, and ingest warnings; so did `pkg/appverbs` and `pkg/doc`. The browser check runs two ticket scripts, `01-seed.sh` and `02-browser.mjs`, against a local server and a store seeded with drifting data.

The fixtures found most of the defects described above. A few came from running the real thing:

- The `in` list holds literal nodes, not values.
- `nearest` cannot suggest `ms` for `lat_ms`.
- A board's own declarations hid the store's conflicts until a separate pass warned about them.
- Ingest messages that included the value did not aggregate.
- The actor's answer passes through Go with sorted keys, so example events printed as `{"data":…,"run":…,"type":…}` until the markdown rebuilt the order.
- `og-work`'s source is a template literal inside `catalog.js`, where `\'` silently becomes `'`.

## 10. Open questions

- **Board source runs as whoever opens it.** The actor no longer runs board source, but the page of anyone who opens a board, and the verbs of anyone who checks it, still do, with that person's rights. That is Tap's model from the start (boards are code), and `slop help tap` now says to open and check boards from people you trust.
- **Boards without facts.** Boards saved before this version publish nothing until they are saved again. A verb that refreshes every board's facts would close that gap in one command.
- **What HTTP knows.** The route's endpoint line cannot know the mount's policy, so it says `allowed: yes` and names `endpoint` for the truth.
- **Generating declarations.** A `board declare` that writes a starting declaration from `fieldUse` and the observed kinds would turn an undeclared board into a declared one in one step.

## 11. The review round

The work was reviewed twice, in two different ways. A persona round measured whether a coding agent can fill a board it did not write. A code review, by a subagent given the diff and not my reasoning, looked for defects. They found different things. The persona round found no failure and two improvements. The code review found a security hole that the design document had argued did not exist.

### 11.1 A persona round: filling a board someone else made

The harness from Tap's earlier persona rounds runs a coding agent, the OG (pi with deepseek, in a sandbox), on a demo service called pantry. A simulated person talks to it, and to Tap's page agent in a browser. Afterwards a checker settles the facts, and Codex (astra) judges the transcript. Two new scenarios share everything except what is under test. In both, the person has already made a board, `pantry-load`, and asks the OG to make pantry fill it without changing it:

- **`fill-board`.** The board declares `http.request` (method, route, status, ms, queries) and `proc.mem` (rss_mb, heap_mb). It requires runs and says in prose what it answers. The person's message names `slop tap <store> board contract pantry-load`.
- **`fill-board-control`.** The same queries, with no declarations and no docs, and no pointer.

The checker has six checks:
- the board is unchanged;
- every panel is drawn with data;
- every field the board reads has the contract status `ok`;
- the request events were streamed;
- they belong to a run;
- the numbers told to the person come from Tap.

Before any agent ran, it was proved on pantry's reference instrumentation (6/6) and on a plausible wrong one (4/6). The wrong one sends `duration` instead of `ms`, the URL instead of the route, `status` as text, and no run.

The negative run taught the most. Its board drew data in **all four panels**, with no route and no `ms` in any event. The table had one row, for a null route, and the stat counted requests. A check that "every panel has data" would have passed it. Only the contract's field statuses (`route: not seen`, `ms: not seen`, `status: kind differs`) failed it.

| run | arm | checks | goal (judge) | slop calls | failed | reads the contract at call |
|---|---|---|---|---|---|---|
| r4a | declared + pointer | 6/6 | 5 | 22 | 0 | 1 |
| r4b | declared + pointer | 6/6 | 5 | 46 | 0 | 1 |
| r4a | control | 6/6 | 5 | 47 | 1 | 4 |
| r4b | control | 6/6 | 5 | 63 | 1 | 8 |
| r5a (after the fixes) | declared + pointer | 6/6 | 5 | 24 | 0 | 1 |
| r5a (after the fixes) | control | 5/6 | 4 | 35 | 0 | 6 |

Every run filled the board. The one failed check, in r5a's control, is a load that ran for 20 seconds, too short for the streaming check, and unrelated to contracts. The control did not measure what I intended. Both round 4 control agents found `board contract` by themselves, at their 4th and 8th calls, through `slop help tap` and `board --help`, and read the derived contract: every field the board reads, with the kind its queries imply. So the comparison is "declared and pointed at" against "derived and found", not against "no contract". With three runs per arm the numbers support only a modest reading:
- the declared arm made fewer calls (22, 46, 24 against 47, 63, 35) and had no failed ones;
- the derived contract alone was enough for this board.

That board's field names were guessable from its queries. A board whose fields need explanation would separate the arms more.

Two other observations came from the agents' debriefs and the judge:

- **The contract named only the board's types.** The OG recorded its baseline conditions and its diagnosis in `pantry.note` events, and the page agent never found them. The contract now lists the store's other types.
- **A probe run became a board's latest run.** An OG probed the CLI with `push probe.y --run nope-not-a-run`, which created that run, and the board's run picker moved to it. A push that names a run nobody started now says so.

A harness flaw also showed up. The board files began with a comment describing the experiment, and the control's page agent quoted it from the board's source ("the board has no declarations or docs, its own source says so"). The harness now drops leading comments before saving a board.

### 11.2 The code review

The reviewer reproduced each finding before reporting it. In order of severity:

| Finding | Effect | Fix |
|---|---|---|
| The actor evaluated board source | an interact user's board ran code as the store | facts; the actor never evaluates source (below) |
| A new route breaks mounts with the old allowlist | the actor stops until the mount lists it | the route was removed (section 8) |
| `describe` rewrote `types/TYPE` without `boards` | every board's published declarations vanished, and ingest warnings with them | keep the record |
| Nested fields always "not seen" | `inferFields` reads top-level keys only | the actor samples dotted paths for the contract |
| A field under a declared `object` warned | its subfields were checked against `object` | covered, no kind check |
| `.min()`/`.max()` implied "number" | a declared string `commit` read with `max` warned | min and max imply no kind |
| A kind known only from events could "differ" from itself | `err: kind differs: declared mixed, events carry mixed` | a kind from what was seen is `ok` |
| `setup` re-read `types/` per board; ingest re-derived declarations per event | 9.7 s setup at 204 boards × 2000 types; +1.2 s for 5000 events × 50 fields | read once; one checker per type per call |
| JSON-looking strings through `--set`; batch warnings grouped by example | a string example became an object; one mismatch printed three times | `--data` for those; group by mismatch |

The first finding needs a precise explanation, because the guide had dismissed it. Slop loads `actor.js` as a classic script, so its top-level declarations live in the global scope:

```js
const sql = use('sql'), db = use('db'), room = use('room'), alarm = use('alarm');
```

The DSL evaluates board source with `new Function(...)`, and a function made that way is created in the global scope, where it can name `sql`, `db` and `use`. No wrapper or shadowing parameter contains it, because `Function('return sql')()` reaches the global binding anyway. The guide argued that board code already ran in the verbs and handler code in the actor, so nothing changed. The argument had two errors:
- verbs run board code with the *caller's* rights;
- the only code the actor ran before, handler code, needs `admin` to install (`handlerInstall`), while `boards/`, `lib/` and `fragments/` are writable at `interact`.

So reacting to board commits by evaluating them handed the store's rights to every interact user. A host test now saves a board whose source is `sql.run('DELETE FROM events'); use('db').doc('handlers/evil').set({ x: 1 })`. On the reviewed commit, `38c76496`, the event log is emptied. On the fixed code the events stay and `handlers/evil` does not exist.

The fix is the design described in section 5: evaluation stays with the writers, which have only their own rights, and the actor reads JSON. Facts written by a malicious user can make a contract say false things. That user could already do so by editing the board's docs. The fix also kept what the first version got right: one reactor follows every writer, and `setup` covers boards saved earlier. What the writers add is one call, `TapContract.facts(ir)`, at the point where each of them already builds the board.

### 11.3 After the fixes

The fixed code passes 67 node tests and every Tap host test, including the exploit test and fixtures for each finding. A browser check of the page also writes an override through the page agent and confirms that the board's document then carries facts. Round 5 ran one run per arm on the fixed design. The declared arm read the contract first, made 24 calls with none failing, and passed 6/6. Its judge's one Tap suggestion, a short workflow for filling a board someone else made, is now in `slop help tap`.

## Related notes

- [[PROJECT REPORT - SLOP3-057 - Tap's CLI under a coding agent - Round 3 of the OG persona runs - Displayed values, a proved memory check, and diminishing returns - A Technical Deep Dive]]: the round whose `fields` failures motivated declared types.
- [[PROJECT REPORT - SLOP3-052 - Tap - Live boards over a kernel event log, an agent that builds them, and persona runs that tuned it]]: Tap itself.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the method used for the review round.
- Ticket: `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/19/SLOP3-058--tap-board-contracts-…/` (intern guide, diary, scripts, screenshots).
