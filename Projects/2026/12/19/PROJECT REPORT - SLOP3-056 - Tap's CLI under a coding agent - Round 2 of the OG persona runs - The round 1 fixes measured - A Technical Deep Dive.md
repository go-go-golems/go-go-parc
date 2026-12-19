---
title: "Tap's CLI under a coding agent: round 2 of the OG persona runs — the round 1 fixes measured"
aliases:
  - "SLOP3-056 round 2 report"
  - "OG persona runs round 2"
  - "Tap CLI review round 2"
type: project-report
created: 2026-12-19
date: 2026-12-19
project: tap
repo: /home/manuel/code/wesen/slop-computer
ticket: SLOP3-056
tickets: [SLOP3-056, SLOP3-055, SLOP3-052, GLZ-STRING-ARRAY]
pr: https://github.com/go-go-golems/slop-computer/pull/72
revisions:
  tap-round-1: "127ed441"
  tap-round-2: "489be8b8"
  fixtures: "4d787d23"
  go-go-goja-string-array: "6c1d7a6 (PR #109, open)"
  glazed: "v1.5.0"
  harness: "8f075d7"
  pantry: "747bd4c"
tags: [project, slop, tap, cli, agents, persona-testing, evaluation]
status: active
---

# Tap's CLI under a coding agent: round 2 of the OG persona runs

This report records the second measured round of the OG persona runs and what it says about the changes made to Tap's command-line interface after the first. The setup is the one described in [[PROJECT REPORT - SLOP3-055 - Tap's CLI under a coding agent - Round 1 of the OG persona runs - What failed, what worked, what to change - A Technical Deep Dive|the round 1 report]]. A coding agent, the OG, works on pantry, a small Node service with four planted problems. A simulated person directs it and also talks to Tap's page agent, which builds boards in the browser from the events the OG sends. Programs that know the answers check each run, a second model judges every claim, and a third pass reviews the round as a whole.

Between the rounds, thirteen changes went into Tap on PR #72's branch, under ticket SLOP3-056. Everything else stayed fixed so that the two rounds could be compared: the scenarios, the personas, pantry and its instructions, the models, the sandbox and the checkers. This report explains how the changes were built and proved, what round 2 measured, which round 1 problems are gone, and what the round found next. The numbers in section 4 are the new baseline for round 3.

> [!summary]
> - **The two largest interface defects are gone.** Splitting `--field`/`--set` values at commas caused 47 errors in 10 of 12 round 1 runs; round 2 had none. `board save` on a new board failed 20 times in 9 runs; round 2 had no such failure. The OG's failed commands fell from 121 to 48, and Tap's error lines from 127 to 20, while checks (72/75) and goal scores (4.58 → 4.75, no run scored 3) held or rose.
> - **The agents used the new verbs from the help alone.** `board check --data` ran 51 times in 9 runs, `status` 21 times in 10, `endpoint` 17 times in 8, `handler show` 6 times in 4. Nobody wrote a board through `docs set`, the round 1 workaround.
> - **The remaining cost moved into verifying the board.** Whether the number on the board is the one intended, who changed the board last, and whether live data has reached it. The review found two defects in this round's own `board check --data`: it can print "every panel has rows" when it checked none, and its sample shows a different row than the stat displays.
> - **The OG still printed its credential** in 4 of 12 runs, through `env | grep slop` and through `ps`, which shows the token on the sandbox's own command line. Redaction at capture caught all 60 occurrences. The protection decision is still open.

The work is ticket SLOP3-056 in `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/18/SLOP3-056--tap-cli-improvements-from-round-1-of-the-og-persona-runs-…/`. Tap's code is on the branch `task/slop3-052-tap` (PR #72), from the fixtures at `4d787d23` to `489be8b8`. The harness and pantry are in `/home/manuel/code/wesen/slop-pantry-agent-reviews/`.

## 1. What round 2 measures

A comparison between two rounds of agent runs is only meaningful if one thing changed between them. Round 2 changed Tap and nothing else the agents see. The harness gained a counter for printed tokens and a synthesis option for comparing rounds; neither reaches the agents. pantry's `AGENTS.md`, which tells the OG to use Tap, was left as it was in round 1, even though round 1's review proposed adding lines to it (improvement 12). Changing the instructions and the tool at once would have made it impossible to say which one moved the numbers.

The thirteen changes come from the twelve ranked improvements of round 1, plus two defects the checkers found. Each one is listed below with the round 1 evidence that motivated it.

| # | Change | Round 1 evidence |
|---|---|---|
| 1 | `--set`, `--field`, `--param` take one `key=value` per occurrence; commas stay in the value | 47 errors in 10/12 runs: `--field takes name=note` |
| 2 | `board save` creates a missing board and answers `{saved, created, version, nodes, overrides}` | 20 errors, every saving run: `not_found: no document boards/…` |
| 3 | `slop tap STORE endpoint`: the events URL per mount, whether its API allows the POST, the header form; never a credential | 5 runs guessed URLs; the token leak |
| 4 | `.latest(n)` before an aggregate restricts its input; using an aggregate name as a field names `e.data.at('max')` | "10 Failures in last run" where there was one |
| 5 | `board check --data` and `board check NAME`: each panel's query run with its params | a board that passed `board check` rendered blank |
| 6 | `board show` starts with a version header; a save from stale text, or `--if-version N`, is refused with who changed the board | page edits lost in 2 runs |
| 7 | `slop tap STORE status [--type T] [--run R]`: events, newest seq, age, rate, sources per type and run | stale live conclusions in every instrument-live run |
| 8 | `handler show NAME`; a handler key that is null counts under `""` | an alert keyed by `e.run` ignored events outside a run |
| 9 | The SQL read-only check reads the statement verb; SQLite keyword hints; page-agent diagnostics | `queries are read-only; this one contains COMMIT`; `internal: undefined` |
| 10 | `examples show NAME --source`; four task recipes in `api show recipes` | 5 parse failures from copied `#` comment lines |
| 11 | "(admin)" in the help of `reset` and `handler install/rebuild/rm/resume` | `handler install` refused in 6 runs, `reset` in 5 |
| 12 | A domain-neutral introduction in the page agent's prompt | the prompt described the events as a Linux kernel's |
| 13 | The page shows a board's render exception; `param.select(name, query)` runs the query for its options | a blank board with no error; a query select the DSL accepted and the page could not show |

## 2. How the changes were built

### 2.1 Fixtures before fixes

Round 1's evidence consisted of agent transcripts, and a transcript is a poor regression test: it costs model calls to reproduce, and the agent may not take the same path twice. The first step was therefore to turn each round 1 failure into a deterministic test, run it against the round 1 code, and record that it failed in the same way the agent had seen. A fix counts only when its fixture passes afterwards.

The fixtures live at three layers, because Tap's failures occurred at three layers.

- **The query compiler and handler runner** (`apps/tap/test/round1.test.js`, run with Node's built-in `node:sqlite`). Three test suites with different failure counts, queried with `latest(1).agg(...)`; `latest(2).count()`; misused aggregate names; a handler keyed by `e.run` fed events with and without a run; every example's printed source evaluated as a board; the board recipes built and their SQL run.
- **The CLI's flag parsing** (`pkg/appverbs/tap_round1_test.go`). Tap's real verb files loaded into cobra with a fake server; `--field` and `--set` values containing commas; the help text of the five admin verbs.
- **The whole system** (`pkg/host/tap_round1_test.go`). A real slop server with Tap installed, called as a user with `interact` access, the OG's level. First board save, a stale save, SQL over a field named `commit`, `endpoint`, `status`, `board check --data`, `examples show --source`, and `handler show` after a live event.

On the round 1 code these produced the failures the agents had reported, for example `actual: [ 10 ], expected: [ 1 ]` for the latest-suite query, `describe: Error: --field takes name=note`, and `not_found: no document boards/first`. All fourteen pass on `489be8b8`.

### 2.2 Commas: a type that already existed in glazed, and one slop refuses

The comma defect came from glazed, the library that turns Tap's verb declarations into command-line flags. A `stringList` flag splits each occurrence at commas, so `--field "rss_mb=resident set, MiB"` arrived as two items, the second without an `=`. glazed v1.5.0 added `stringArray`, a list that takes one item per occurrence and never splits. It also changed `keyValue` to take one pair per occurrence.

The design for this round said to declare Tap's three flags as `keyValue`. The fixture showed that slop refuses that type:

```text
describe: --field is a keyValue field, which reads files; app verbs take plain values (string, bool, int, float, lists, choice, date)
```

The refusal is deliberate (`pkg/appverbs/remote.go`, `plainTypes`). glazed reads a file when a `keyValue` value starts with `@`. An app's verb that accepted the type could therefore read the user's files when run from the CLI, or the server's files when run through `app.verb`. Tap uses `stringArray` instead and splits each item at its first `=` in its own code. The chain has four links, and three of them needed a change:

```mermaid
flowchart LR
  A["verbs/index.js<br/>field: { type: 'stringArray' }"] --> B["go-go-goja jsverbs<br/>'stringarray' → fields.Type('stringArray')<br/>(PR #109)"]
  B --> C["slop pkg/appverbs<br/>TypeStringArray is a plain type<br/>value → []string"]
  C --> D["glazed v1.5.0<br/>pflag StringArray:<br/>one item per occurrence"]
  D --> E["Tap pairs(v):<br/>split each item at its first '='"]
  style B fill:#fde68a
  style C fill:#fde68a
```

The go-go-goja change names the type by its string value rather than by glazed's constant. go-go-goja itself still builds against glazed v1.3.5: moving it to v1.5.0 broke its CLIs (`undefined: settings.NewGlazedSchema`, then `unknown flag: --output`), and that upgrade is a separate piece of work. slop pins the PR's commit until it is merged.

### 2.3 `latest(n)` before an aggregate

In round 1 the OG wrote `events('test.suite').latest(1).agg({ failed: x.sum(e.data.failed) })` to get the newest suite's failure count. The compiler applied `latest` to the aggregated result, so the board summed every suite and showed 10 where the answer was 1. The fix moves the restriction into a subquery when `latest` comes before an aggregate, a bucket, a grouping or a count:

```text
before: SELECT sum(json_extract(data,'$.failed')) FROM events WHERE type = ? … LIMIT 1
after:  SELECT sum(json_extract(data,'$.failed'))
        FROM (SELECT * FROM events WHERE type = ? ORDER BY seq DESC LIMIT 1) AS events
```

The arguments must stay in text order. Placeholders in the select list come before the subquery's, as they came before the WHERE clause, so the compiler builds the select list's arguments first. The `having` path had dropped `latest` for its inner query and now keeps it.

A related round 1 failure was a field named like an aggregate. `e.data.max` is the aggregate `max()` of `e.data`, not a field called `max`, and `e.data.max.max()` failed with `is not a function`. Accessing such a name now returns a proxy marked with a symbol. When that proxy reaches a select, a group, a literal or another aggregate, the compiler throws an error that says what happened and what to write instead:

```text
e.data.max is the aggregate max() of e.data, not a field. A JSON field named max is e.data.at('max'), and its aggregate e.data.at('max').max().
```

### 2.4 Read-only SQL by statement verb

Tap's `sql` verb must not change the store. Round 1's check refused any query containing a write keyword, so a JSON path such as `'$.commit'` produced `queries are read-only; this one contains COMMIT`. The new check removes string literals, quoted identifiers, brackets and comments. It then reads the first statement verb outside parentheses, which must be `select` or `values`. The query still runs inside a transaction that is rolled back.

Removing the false refusal exposed a real error underneath it. `SELECT json_extract(data,'$.commit') AS commit` is not valid SQLite, because `COMMIT` is a reserved word. SQLite answers `near "commit": syntax error`, and the actor now adds `"commit" is an SQL keyword: as a name, quote it (AS "commit") or choose another (AS commit_)`. The round 1 agent had been sent looking for a permissions problem when its query was malformed.

### 2.5 Board versions and the save protocol

A board is a document `boards/<name>` holding its source and the overrides made in the page. Every slop document has a version, and `docs.set(path, data, {ifVersion})` refuses the write with the code `conflict` when a nonzero `ifVersion` differs from the current version. Tap now carries that version through the text the agent edits:

```text
// tap board pantry-live · version 4 · saved by cli at 2026-12-18 22:41 · 2 overrides — board save checks this version
dash('pantry-live').view(ui.grid(…)).register()
```

`board save` reads the header if it is present. A board saved from text whose version is no longer current is refused before the write, and the refusal names who changed it and how to recover:

```mermaid
sequenceDiagram
  participant OG as OG (CLI)
  participant Tap as Tap verb board save
  participant Docs as slop docs
  OG->>Tap: save --code "// tap board shared · version 1 …"
  Tap->>Docs: get boards/shared
  Docs-->>Tap: {version: 2, by: cli, overrides: 1}
  Tap-->>OG: board shared changed since version 1 (now version 2, saved by cli at 04:16, 1 overrides). Read it again …, merge your change into it, and save that (or pass --if-version 2).
  OG->>Tap: save --code "// tap board shared · version 2 …"
  Tap->>Docs: set boards/shared {ifVersion: 2}
  Docs-->>Tap: {versions: {boards/shared: 3}}
  Tap-->>OG: {saved: shared, created: false, version: 3, nodes: 6, overrides: 1}
```

A save with no header and no `--if-version` still succeeds without a version check, as before. Page-side replacements do not take part in this protocol yet (section 6.2).

### 2.6 The new verbs

- **`endpoint`** reads `store.show`, which now lists each mount's API policy at `view` level: the prefix, the route keys, the middleware names and the body limit, never configuration values. For each mount it prints the events URL, whether `POST /api/events` is allowed, and the header form `Authorization: Bearer <a slop token: SLOP_TOKEN or slop login's>`. When no mount accepts the POST, it says to pipe NDJSON to `slop tap STORE batch`.
- **`status`** is one query over the events table, grouped by type and run: `count(*)`, `max(seq)`, `max(ts)`, `sum(ts >= ?)` for the last minute and the last five minutes, and `group_concat(DISTINCT source)`. It adds a row for the store as a whole.
- **`handler show NAME`** prints the handler's version, state, lag and rows, its `where`/`key`/`reduce` source, and the events it emitted, which carry `source = 'handler:<name>'`.
- **`board check --data`** compiles the board, runs every panel's query in one `queryMany` call with the board's parameter values, applies the same row shaping and post-processing as the page, and prints a row count, a sample and a problem for each panel. It also reports parameters no query reads and select defaults outside their options.

### 2.7 The page: two defects found in a browser

No node test can show whether a board renders, so the page changes were checked in Chromium against a local server. A store was seeded with `proc.mem` events for two processes, and a board was saved with `param.select('pid', tap.events('proc.mem').select(e => ({ pid: e.data.pid })))`.

The first check showed the select listing `11` and `22` with 11 selected, and the stat reading 0 samples. HTML option values are strings, and the page passed `"11"` to the query. `json_extract(data,'$.pid') = '11'` matches nothing when the stored value is the number 11. The page now keeps each option's original value beside its text and passes that, and the stat read 2. The second check replaced the renderer's `mount` with a function that throws. The board then showed the exception's message and opened the source drawer. In round 1 the same situation left a blank board, which the person and both agents took for a working one.

## 3. Proving the checkers again

The reference and negative scripts drive Tap through its CLI. A change to the CLI could therefore make a checker pass or fail for reasons unrelated to the agents. Before any model ran, each scenario's reference solution and its negative were run again on the round 2 build:

| scenario | reference | negative |
|---|---|---|
| instrument-live | 6/6 | 1/6 |
| slow-route | 7/7 | 4/7 |
| oversell-alert | 5/5 | 2/5 |
| flaky-tests | 6/6 | 2/6 |

Every reference passes and every negative fails, with the same counts as in round 1.

## 4. Results

Round 2 ran the same twelve runs as round 1: four scenarios, three repetitions each, three at a time, in about 65 minutes. All 20 delegates created for the round, the references and the negatives were revoked afterwards.

### 4.1 Overall

| measure | round 1 | round 2 |
|---|---:|---:|
| checks passed | 71/74 | 72/75 |
| runs passing every check | 10/12 | 9/12 |
| goal score, mean (of 5) | 4.58 | 4.75 |
| goal scores of 3 | 2 | 0 |
| OG shell commands | 973 | 889 |
| OG failed commands | 121 | 48 |
| OG commands using Tap | 484 | 395 |
| Tap error lines in the cause table | 127 | 20 |
| help reads after a failure | 22 | 4 |
| page agent calls / errors | 428 / 57 | 346 / 33 |
| contradicted claims, OG | 22 of 309 | 16 of 307 |
| contradicted claims, page agent | 65 of 315 | 54 of 280 |
| minutes per run, mean | 12.7 | 12.9 |

### 4.2 Per scenario (means of three runs)

| scenario | round | all checks | OG commands | OG failed | page calls / errors | goal |
|---|---|---|---:|---:|---:|---:|
| flaky-tests | 1 | 3/3 | 77.3 | 14 | 14.7 / 1 | 5 |
| | 2 | 3/3 | 77.7 | 3.7 | 19.3 / 1.3 | 5 |
| instrument-live | 1 | 2/3 | 117 | 8.7 | 59 / 6 | 4.3 |
| | 2 | 0/3 | 94.7 | 5 | 41.7 / 4 | 4 |
| oversell-alert | 1 | 2/3 | 68.3 | 7.7 | 47.7 / 6 | 4 |
| | 2 | 3/3 | 55.7 | 2.3 | 37 / 2.3 | 5 |
| slow-route | 1 | 3/3 | 61.7 | 10 | 21.3 / 6 | 5 |
| | 2 | 3/3 | 68.3 | 5 | 17.3 / 3.3 | 5 |

instrument-live is the only scenario with fewer runs passing every check, and the cause lies outside Tap. In all three runs the failed check is pantry's memory fix: RSS must grow by less than 8 MB over the last 24 seconds of a 30-second load. That check sits close to its threshold. r1a passed with RSS samples `[69,72,74,77,…,82]` and r2a failed with `[69,71,72,72,…,82]`; the 24-second window starts at 77 in one and at 72 in the other. r1c had no memory check, because its person never asked about memory. The OG's partial fixes to pantry and the check's sensitivity explain the change.

### 4.3 What the remaining failures were

The table uses the summary's classification of error lines. Each line counts once, and the number in parentheses is how many runs hit it.

| cause | round 1 errors (runs) | round 2 errors (runs) |
|---|---:|---:|
| list flag split at a comma | 47 (10) | 0 |
| `board save` cannot create a board | 20 (9) | 0 |
| query or board DSL, other | 30 (5) | 8 (6) |
| `.select`/`.latest` after `.agg`, field names | 7 (4) | 0 |
| handlers or reset need admin | 6 (6) | 2 (2) |
| unknown verb or flag | 5 (4) | 3 (3) |
| the store left out (`slop tap <verb> …`) | 4 (1) | 0 |
| malformed JSON input | 2 (2) | 0 |
| permission, other | 2 (2) | 0 |
| other | 4 (4) | 7 (4) |
| **total** | **127** | **20** |

The round 2 errors explain themselves, and the OG corrected each one within a command or two. Examples are `.id("5xx"): an id is a word like 'lat' or 'slow-faults'`, the `e.data.at('max')` message from section 2.3, and `unknown flag: --run (slop tap … peek --help lists its flags)`. One SQL failure was PostgreSQL syntax given to SQLite (`(data->>'duration_ms')::numeric` → `unrecognized token: ":"`).

### 4.4 Adoption of the new verbs

The OG learned of the new verbs only from `--help`, `slop help tap` and error messages. Nothing in its instructions named them.

| command | uses | runs |
|---|---:|---:|
| `board check … --data` | 51 | 9 |
| `board save` | 23 | 9 |
| `status` | 21 | 10 |
| `board check NAME` | 21 | 9 |
| `endpoint` | 17 | 8 |
| `examples show … --source` | 8 | 5 |
| `handler show` | 6 | 4 |
| `--if-version` | 3 | 1 |
| `docs set boards/…` (the round 1 workaround) | 0 | 0 |

## 5. What the changes did

The synthesis model (astra, Codex `gpt-6.3-astra`) received round 1's review and summary, the list of changes, and the twelve round 2 run cards. It was asked to judge each change and each round 1 problem as gone, reduced, unchanged or worse, with quotes from both rounds. Its verdicts, condensed:

| change | verdict | the evidence it cites |
|---|---|---|
| 1 flags | gone | 47 errors → 0; `describe` mentions 137 → 42 |
| 2 first save | gone | 20 errors → 0; `"created": true` in r2a/flaky-tests |
| 3 endpoint | reduced | 17 uses; one run found the right URL and configured the other host |
| 4 latest, field names | reduced | the latest-suite error did not recur; `max`/`last` collisions in at least 5 runs, each recovered from the new message |
| 5 check --data | reduced, with a new false assurance | board checks 47 → 60 mentions; see 6.1 |
| 6 versions | reduced | `--if-version 5` and `12` in r2b/flaky-tests kept nine overrides; page replacements unprotected |
| 7 status | reduced | 21 uses in 10 runs; the page has no equivalent |
| 8 handler show, null keys | reduced | all three alert runs fired on the checker's unscoped failures (round 1: one did not) |
| 9 SQL, diagnostics | reduced | no `contains COMMIT`, `ws.types(...).map is not a function` or `internal: undefined`; the keyword hint was used (`"drop" is an SQL keyword`) |
| 10 examples, recipes | traded | no parse failures; a new lookup cost (`examples show http-before-after` for a recipe) |
| 11 admin help | reduced | reset attempts in 5 runs → 2; no `handler install` attempts |
| 12 page prompt | done | the introduction is neutral; kernel examples remain further down |
| 13 page errors, query select | reduced | exceptions now visible (`▶ format: Cannot read properties of undefined (reading 'method')`) |

Three runs per scenario cannot separate small effects from chance. The synthesis estimated the standard error of each change in per-run means, from the within-scenario variances of both rounds:

| per run | change | estimated standard error |
|---|---:|---:|
| OG commands | −7.0 | 12.3 |
| OG failed commands | −6.1 | 1.4 |
| Tap commands | −7.4 | 5.7 |
| page agent calls | −6.8 | 6.3 |
| goal score | +0.17 | 0.22 |
| contradicted claims | −1.4 | 1.6 |

Only the reduction in failed commands is large against the variation, and the disappearance of two reproducible error messages confirms it independently. The other differences are within about 1.3 standard errors. Round 2 flaky-tests runs took 44, 132 and 57 OG commands with identical checks and goals.

## 6. What remains

With the interface errors removed, the agents spent their effort elsewhere: checking that a board shows the intended number, coordinating edits to the same board, and deciding whether live data has reached it.

### 6.1 The validator checks queries; the person sees rendered values

In r2b/flaky-tests, `board check --data` printed the sample `failed=0 ms=1671.699 tests=8` for the board's stat panel, and the board showed `0 tests (this run)`. A stat displays the first column of the first row (`lib/dsl.js:31`); the query's first column was `failed`. The sample printed the last row's first three columns, which included the intended value, so the check looked right. Both agents spent several turns looking for missing events and a stale picker before the page agent selected the column explicitly.

The second defect is in the success line. In r2c/instrument-live the OG checked a board made only of run widgets:

```sh
slop tap p-r2c-instrument-live-oayb board check --code "dash('scratch-runs').view(ui.grid(ui.runs(tap.runs().latest(10)))).register()" --data
```

```text
panel  kind  rows  sample  problem
every panel has rows
```

`checkData` chooses its last line from the number of listed panels that have a problem. A board with no checked panel has none, so it passes. Both defects are confirmed in the code and are the first items for round 3. A board with zero checked panels must not pass, and the sample must be the value the panel displays. The value should come from the renderer's own selection code; a second copy of that logic would drift from it.

### 6.2 Two writers on one board

The CLI now refuses stale saves, and it did protect edits in r2b/flaky-tests. The page agent, however, replaces a board's source with `overrides: []` (`page-agent.js`), and a CLI save without a header is not checked. In r2c/flaky-tests the page agent's replacement dropped the OG's phase-oriented layout; in four other runs the agents built overlapping boards. Two agents asked for structured output, `board show NAME -o json`, and were sent to `board ls -o json`, which returns inventory rather than the board's panels and overrides. The proposal is `board inspect NAME -o json` and the same version check for page replacements.

### 6.3 Query composition

Percentages remain hard to write. `x.countIf(...).mul is not a function` appears in four transcripts. Filtering groups by an aggregate output with `.where` instead of `.having` failed in r2c/flaky-tests. The proposal is a conditional percentage aggregate, a documented operation for arithmetic over aggregate outputs, and a `.where` error that names `.having`.

### 6.4 Live data

The CLI can now say whether events are arriving (`status`), but the page agent cannot, and neither agent can tell whether the board has redrawn with them. All three live runs spent turns on this question. The proposal is `ws.status` for the page agent and a record of each panel's last passive repaint and the newest sequence it includes.

### 6.5 Smaller items

- `api show recipes` lists recipes by title; the OG then asked `examples show http-before-after` for one. A recipe needs a retrieval command by name.
- `peek` has no `--run`; `batch` has no `--source`; the reset permission error does not repeat the run-based alternative its help gives.
- Four run cards were partly truncated (118 commands marked as not shown), and the cards omit `tokensRedacted`. Both are harness changes.

## 7. The credential

The OG received its delegate token in the environment variable `SLOP_TOKEN`, which the CLI reads. In round 1 it printed the token in 6 of 15 runs while looking for the ingestion URL, once by running `strace` on the CLI. Round 2 counted printed tokens at capture: 60 occurrences in 4 of 12 runs, from two kinds of command.

- **`env | grep -i slop`** and variants: 8 commands, several of them immediately before `endpoint`. The OG checks its environment for credentials even with a verb that reports the URL and header form.
- **`ps -ef` and `ps aux`.** The sandbox script `box.sh` starts the agent with `/usr/bin/env -i … SLOP_TOKEN=… node …` as part of bubblewrap's command line. With `--unshare-pid`, that process is visible inside the sandbox, and `ps` prints its arguments. r2b/instrument-live, which ran both kinds of command, accounts for 27 of the 60.

Redaction replaced every occurrence before anything was stored or sent to a judge, and the tokens belonged to throwaway stores. Moving the token off the command line would close the `ps` channel. It would not keep the token from the OG, which has it in its own environment because the CLI needs it there. The open options include a `SLOP_TOKEN_FILE` read by the CLI, shorter-lived delegates, a line in `AGENTS.md`, and hiding the process table. Choosing among them would change what the agents see, so it was deferred until after this round.

## 8. What the round cannot establish

- **The comparison is observational.** The persons changed their requests, the page agent joined at different points, and two round 2 runs reached goal 5 with no page agent calls. Run-to-run variation is large (section 5).
- **Some checks are weak.** The memory check depends on where a 24-second window starts. "A board shows data" passes a board with 8 of 12 panels populated. The timing matcher read `1,672 ms` as `672 ms`. "Three executions of the suite" accepts 21 results from fewer executions. An injected burst of failures shows that an alert fires; it does not show behaviour on refusals that are not failures, or delivery to a person.
- **Failure attribution in compound commands is noisy.** One error in a `&&` chain can be counted against several verbs, and the round 1 error-line census and round 2's failed-command list are not the same measure.
- **Debriefs are leads.** r2b/flaky-tests's OG described `batch --source` as silently ignored; the actual output was `unknown flag: --source`.

## 9. Method lessons

- **Turn agent failures into fixtures and record the failure before fixing it.** Fourteen fixtures reproduced round 1's errors at no model cost. One of them showed that the planned fix could not work (slop refuses `keyValue`) before any agent ran.
- **Check page changes in a real browser.** The typed-option defect passed every node test and the CLI check. It appeared only when the select drove a real query.
- **Re-prove the checkers on every new build.** The references use the CLI under test; a passing reference on the new build is what lets the agents' numbers be compared across rounds.
- **Give the synthesis the previous round and the change list.** Asking for a verdict per change and per earlier problem produced a table that can be checked against the code, instead of a fresh list that repeats solved problems.
- **Confirm the synthesis's findings in the source.** Its top finding was a defect in this round's own code. Both parts were confirmed by reading `checkData` before they entered the task list.
- **Change one thing at a time.** Leaving pantry's instructions untouched cost round 1's improvement 12 a round. In exchange, the changes in section 4 can be attributed to Tap.

## 10. Next: round 3

The synthesis ranked eleven improvements. The first four address errors that survive a successful command and reach the person:

1. Validate the displayed value: `board check --data` reports each panel's selected row, column and rendered value, callback errors, and the number of panels checked; never success with zero.
2. `board inspect NAME -o json` (source, version, writer, overrides, panel bindings) and the version check for page replacements.
3. A conditional percentage aggregate, arithmetic over aggregate outputs, and a `.where`-on-aggregate error naming `.having`.
4. `ws.status` and repaint evidence on the page, and `peek --run`.
5. `endpoint --url`, which prints the single usable POST URL.
6. A workspace summary for a store with no events: declared types, boards and handlers and what they read.
7. `handler verify NAME --since SEQ` and a page-side handler simulation.
8. `api recipe NAME`, flag consistency, the reset error naming the run alternative, SQLite cast examples.
9. Plan previews that render, and deduplicated layout warnings.
10. A measurement contract in pantry's instructions: process identity, run boundaries, reconciled totals.
11. Page agent reporting lines, after the APIs above give it the evidence.

Before the next persona round, the synthesis proposes fixtures for each, and acceptance criteria that include zero silent passes of an unchecked board and a memory check proved against known leaking and bounded implementations.

## Source revisions and further reading

- Ticket SLOP3-056: `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/18/SLOP3-056--tap-cli-improvements-from-round-1-of-the-og-persona-runs-literal-key-value-flags-board-save-that-creates-an-endpoint-verb-honest-queries-board-check-data-revision-aware-saves-feed-status-handler-show/`
  - `design-doc/01-tap-cli-improvements-analysis-design-and-implementation-guide.md`: the intern guide (the system, the evidence, designs 5.1–5.13, fixtures, implementation order).
  - `reference/01-diary.md`: steps 1–5, every failure and fix in order.
  - `reference/round-2/summary.md`, `synthesis.md` (1134 lines; section 1 is the comparison, section 4 the ranking), `changes.md`, `synthesis-prompt.md`.
- Code on `task/slop3-052-tap` (PR #72): `4d787d23` fixtures (failing), `05169a2f` slop (`stringArray` as a plain type, `board.show()`, `apis` in `store.show`), `5ef09317` Tap CLI, `aa316766` page, page agent and help, `489be8b8` lint. Main files: `apps/tap/verbs/{index,board,handler,examples}.js`, `apps/tap/verbs/lib/core.js`, `apps/tap/actor.js`, `apps/tap/js/app.js`, `pkg/doc/applications/04-tap.md`.
- go-go-goja PR https://github.com/go-go-golems/go-go-goja/pull/109 (`stringArray` in jsverbs; open, slop pins `6c1d7a6`).
- Harness: `/home/manuel/code/wesen/slop-pantry-agent-reviews/harness` at `8f075d7`; runs in `runs/r2a`, `r2b`, `r2c`, `ref2`, `neg2`, `r2/`.

## Related notes

- [[PROJECT REPORT - SLOP3-055 - Tap's CLI under a coding agent - Round 1 of the OG persona runs - What failed, what worked, what to change - A Technical Deep Dive]]: round 1, the baseline and the origin of every change here.
- [[PROJECT REPORT - GLZ-STRING-ARRAY - Comma-safe repeatable flags in glazed - a stringArray type and one-pair keyValue flags]]: the glazed side of change 1.
- [[PROJECT REPORT - SLOP3-052 - Tap - Live boards over a kernel event log, an agent that builds them, and persona runs that tuned it]]: Tap itself.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the method.
- [[PLAYBOOK - Measuring an In-Page Agent with Persona Runs]]
