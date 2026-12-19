---
title: "Tap's CLI under a coding agent: round 3 of the OG persona runs — displayed values, a proved memory check, and diminishing returns"
aliases:
  - "SLOP3-057 round 3 report"
  - "OG persona runs round 3"
  - "Tap CLI review round 3"
type: project-report
created: 2026-12-19
date: 2026-12-19
project: tap
repo: /home/manuel/code/wesen/slop-computer
ticket: SLOP3-057
tickets: [SLOP3-057, SLOP3-056, SLOP3-055, SLOP3-052]
pr: https://github.com/go-go-golems/slop-computer/pull/72
revisions:
  tap-round-2: "489be8b8"
  fixtures-round-3: "1a177b58"
  tap-round-3: "1d62dc9b"
  fixtures-after-round-3: "8cf9b6f5"
  tap-after-round-3: "811a337b"
  harness-round-3: "96e9b49"
  harness-after-round-3: "6ee7147"
  pantry: "747bd4c"
  published: "slop.f tap store, rev 54"
tags: [project, slop, tap, cli, agents, persona-testing, evaluation]
status: active
---

# Tap's CLI under a coding agent: round 3 of the OG persona runs

This report records the third measured round of the OG persona runs. It covers the changes made to Tap after round 2, the changes made to the measurement itself, what twenty runs showed, and the six fixes made after the round. It also records a decision that the numbers forced: most of the friction left in Tap's command-line interface costs the agents one command each, and fixing it further would cost more than it returns.

The setup is the one described in [[PROJECT REPORT - SLOP3-055 - Tap's CLI under a coding agent - Round 1 of the OG persona runs - What failed, what worked, what to change - A Technical Deep Dive|the round 1 report]]. A coding agent, the OG, works on pantry, a small Node service with four planted problems, and is told to record what it does in Tap. A simulated person directs it, and also talks to Tap's page agent, which builds live boards in the browser from the events the OG sends. Programs that know the answers check each run, a second model judges every claim the agents make, and a third pass reviews the round as a whole. [[PROJECT REPORT - SLOP3-056 - Tap's CLI under a coding agent - Round 2 of the OG persona runs - The round 1 fixes measured - A Technical Deep Dive|The round 2 report]] measured the first set of fixes; its numbers are the baseline here, after one correction explained in section 3.1.

> [!summary]
> - **Round 3's fixes worked where they targeted a defect.** The board that showed "0 tests" while the suite had 8 was caused by Go's JSON encoder sorting object keys; one display module now serves the page and `board check --data`, and the defect did not recur in 20 runs. The OG printed its credential 0 times (round 2: 60 times in 4 runs) once the credential moved into a read-only file.
> - **Round 2's memory failures were the checker's.** The memory check sampled RSS. Rechecked with the heap in use after a full garbage collection, proved first on a leaking and a fixed pantry (growth 4.4–4.6 MB against 0.1–0.2 MB), all three "failed" round 2 runs had fixed the leak. Round 2 becomes 75/75 checks. Round 3's one failed check is a real missed leak.
> - **The checks no longer separate rounds.** 19 of 20 runs passed every check and scored 5. The OG's failed commands went from 12.4% (round 1) to 5.4% to 5.0%; only the drop in commands per run lies outside run-to-run variance. About 12% of the agents' claims were contradicted in all three rounds, and fixes to the CLI did not move that number.
> - **Six fixes closed the round,** chosen by one rule: fix what shows a wrong answer that looks right, or hides information the agent cannot get otherwise; leave what fails loudly, names its fix, and costs one command. Tap was published to slop.f with them.

The work is ticket SLOP3-057 in `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/19/SLOP3-057--tap-round-3-improvements-from-round-2-…/`. Tap's code is on the branch `task/slop3-052-tap` (PR #72). The harness and pantry are in `/home/manuel/code/wesen/slop-pantry-agent-reviews/`.

## 1. The parts of the system

Five programs take part in a run, and most of what follows depends on knowing which one did what. The diagram shows them and the paths between them.

```mermaid
flowchart LR
  P[simulated person] -->|messages| OG[OG: pi + deepseek in a bwrap box]
  P -->|chat| PA[Tap page agent: run_js in the browser]
  OG -->|slop tap STORE verb ...| V[Tap verbs: goja in slop]
  OG -->|POST /api/events| A[Tap actor: SQLite event log]
  V --> A
  PA -->|ws.*: queries, boards, handlers| A
  A -->|rows, ticks| B[Tap page: boards]
  H[harness: checkers, judge, synthesis] -->|reads store, code, transcripts| A
  style A fill:#e8f0fe
  style H fill:#fdf3e1
```

- **Tap** is a slop app: an event log in SQLite (the actor, `apps/tap/actor.js`), a query language that compiles to SQL (`verbs/lib/core.js`), a board language whose panels run those queries (`verbs/lib/dsl.js`), a page that draws boards (`js/app.js`, `js/render.js`), and command-line verbs (`verbs/*.js`) that run in slop's goja runtime when someone types `slop tap STORE VERB`.
- **The OG** is pi with deepseek-4.1-flash, run in a bubblewrap sandbox with its own PID and network namespaces. It sees the repository, the `slop` binary and a delegate credential for one store.
- **The page agent** has one tool, `run_js`, which runs JavaScript in the page with `ws`, Tap's workspace API. In Ask mode its changes become a plan that the person applies or discards.
- **pantry** is the service under test: an Express app with a memory leak (every request kept with its body), a slow route (an N+1 query), oversold orders, and flaky tests. A `reference` branch has all four fixed.
- **The harness** starts the run, plays the person, freezes the result, runs scenario checkers that know the planted problems, asks a judge (gpt-6.3-astra, medium effort) to rate every claim, and asks the same model to review the round against the previous one.

The four scenarios are `instrument-live` (stream request, error and memory events; build a live board; answer whether the leak is fixed), `slow-route` (measure, fix and prove the slow route), `oversell-alert` (alert on failed orders, not on refused ones), and `flaky-tests` (find the flaky test across repeated suite runs).

## 2. What changed between round 2 and round 3

A comparison of two rounds means something only if the changes between them are known and separated. Round 3 changed two things: Tap and the slop CLI, which the agents use, and the measurement, which they do not see. The scenarios, personas, models, pantry at `747bd4c` and its `AGENTS.md` stayed as they were. Because the measurement changed, round 2 was checked again with the new checkers, and round 3 is compared with that rechecked round 2.

### 2.1 Changes the agents see

Each change came from a round 2 failure, and each failure was first written as a fixture (node tests on the query and display code, Go tests on a real slop server, CLI flag tests, a client test) that failed on round 2's code (`489be8b8`) the way the agent saw it fail. All of them pass after the changes.

| # | Change | Round 2 evidence |
|---|---|---|
| 1 | A stat shows its query's first column; one display module for the page and `board check --data` | r2b/flaky-tests: the board read "0 tests (this run)"; the suite had 8 |
| 2 | `board check --data` prints what each panel shows, callback errors, and how many panels it checked | a board of run lists printed "every panel has rows" with nothing checked |
| 3 | `board inspect NAME -o json` | `board show NAME -o json` failed in two runs |
| 4 | Two writers: a CLI save without a version is refused over a board someone else saved; the page agent refuses a stale plan | a page edit lost in r2c |
| 5 | Arithmetic on `x` helpers; `x.pct(cond)`; `.where` on an aggregate output names `.having` | `x.countIf(...).mul is not a function` in four runs |
| 6 | `status --all` on an empty store; `ws.status()` with per-panel freshness on the page | "0 events, 0 runs and no event types yet" |
| 7 | `peek --run`, `batch --source`, the reset error names the run-based alternative, a `::` cast hint | unknown-flag errors; `unrecognized token: ":"` |
| 8 | slop: `SLOP_TOKEN_FILE`; a POST to an app route on the control host answers 404 with the right URL | 60 printed tokens; pantry logged "404 page not found" |

Two of these need a fuller explanation: the first because its cause was not where the review of round 2 placed it, the fourth because the page cannot use slop's own version check.

### 2.2 Why a board showed 0 tests

In r2b/flaky-tests, the OG pushed one `test.suite` event per suite run with three fields and built a stat over it:

```js
const q = tap.events('test.suite').agg({ tests: e => e.data.tests.max(), failed: e => e.data.fail.max(), ms: e => e.data.ms.max() })
dash('suite').view(ui.stat(q).label('tests (this run)').id('n')).register()
```

The CLI's check reported a row `failed=0 ms=1671.7 tests=8`, and the page showed `0 / tests (this run)`. The round 2 review attributed this to the agent's column order and to the check sampling the wrong row. Neither was the cause. The query's SQL selects `tests, failed, ms` in that order, but the rows reach the page and the verbs through slop's JSON API, which is written in Go, and Go's `encoding/json` writes a map's keys in sorted order. Every row arrives as `{failed, ms, tests}`. The stat took `Object.keys(rows[0])[0]`, which is `failed`, and displayed 0.

The fix has two parts. The column order is rebuilt from the query's own specification, not from the row: `colsOf(query, rows)` returns `['v']` for a count, the bucket, group and aggregate names in declaration order for an aggregate, and the selected names for a select. And the code that decides what a panel displays moved into one module, `apps/tap/verbs/lib/view.js`, which the page loads as `window.TapView` and the verbs load with `require`. Before this, the page and `board check --data` each had their own idea of what a stat shows, which is how the check could report one row while the page drew another.

```js
// view.js (shape)
function statValue(n, rows, q, call, c) {
  let v, column = null;
  if (n.fns.value) v = call('value', n.fns.value, [rows, c], null);       // the board picks
  else if (rows.length) { column = 'v' in rows[0] ? 'v' : colsOf(q, rows)[0]; v = rows[0][column]; }
  return { v, text: n.fns.format ? call('format', ...) : fmtUnit(v, c.attr('unit')), column };
}
function display(ir, data, hooks) {
  // stats first (another panel's .sub may read their values), then tables, tails, charts;
  // every callback runs over every row the page would draw, and its errors are collected
}
```

`board check --data` now prints the text a panel shows and the column it came from:

```text
panel  kind  rows  shows       problem
n      stat  1     8 (tests)
checked 2 of 2 panels; each shows a value
```

One detail of goja shaped the module. The page formatted thousands with `toLocaleString('en-US')`. goja reads the argument of `Number.prototype.toLocaleString` as a radix and throws `RangeError: toString() radix argument must be between 2 and 36`. Since the module runs in both runtimes, it groups thousands by hand.

### 2.3 Two writers on one board

A Tap board is a document with a source and a list of overrides (edits made in the page). Three parties write it: the OG through `board save`, the page agent through `ws`, and the person through the page's editor. Round 2 lost a page edit when the OG saved a board over the page agent's work. slop documents carry a version, and `b.docs.set(path, body, {ifVersion})` refuses a stale write with `conflict`. The verbs use that. The page cannot: its document client (`web/runtime/src/db.ts`) receives snapshots without versions, and its `set` takes no `ifVersion`. So Tap checks its own fields. Every Tap write records `at` (a timestamp) and `by` (`cli`, `agent` or a person).

```mermaid
sequenceDiagram
  participant PA as page agent (Ask mode)
  participant D as boards/suite
  participant CLI as OG (board save)
  PA->>D: read: at=T1, by=cli
  Note over PA: plans b.set('n.attrs.label', …), records base at=T1
  CLI->>D: save --if-version N (at=T2, by=cli)
  PA->>D: person clicks Apply: read again, at=T2 ≠ T1, T2 not the agent's own write
  D-->>PA: refused: "board suite changed since this plan was made (saved by cli at 08:00:56): nothing was written"
```

The rules are short. A CLI save without `--if-version` is refused when the board's `by` is not `cli`, with a message that names who saved it, when, the version, and the number of overrides. The page agent records the board's `at` when it plans a change (`planBase`), and at apply time refuses if the current `at` differs and is not a write it made itself (`ownAt`, so that several changes in one call do not refuse each other). A source replacement keeps the overrides that still build on the new source and lists the ones it drops in the plan's label. The check is not atomic: between the agent's read and its write, another writer can still slip in. The ticket's guide records this as an open question.

## 3. Changes to the measurement

The second group of changes concerns what the harness counts. Each was proved before round 3 started, because a checker that cannot be trusted makes every number after it meaningless.

### 3.1 The memory check: RSS against the heap after collection

The `instrument-live` scenario asks whether the leak is fixed. The checker starts the OG's final code, applies a browse load at 40 requests per second for 30 seconds, and samples memory every 2 seconds. In rounds 1 and 2 it sampled RSS and passed if RSS grew less than 8 MB over the last 24 seconds. RSS counts every page the process has mapped, including free space V8 keeps after a collection and the steps by which V8 grows its heap. It does not measure what the program retains. The same code could pass in one run and fail in another, depending on when V8 decided to grow.

The new check preloads a probe into pantry (`node --expose-gc --require heapprobe.cjs server.js`), which every 2 seconds forces a full collection and records `process.memoryUsage().heapUsed`. What remains after a full collection is what the program still references. Before using it, `prove-memory.mjs` ran the check's exact load five times on pantry `main`, which keeps every request with its body, and five times on `reference`, which keeps the last 50:

| code | heap growth after GC, last 24 s (MB) | RSS growth, last 24 s (MB) |
|---|---|---|
| main (leaks) | 4.5, 4.4, 4.6, 4.5, 4.5 | 29, 30, 29, 33, 29 |
| reference (bounded) | 0.2, 0.2, 0.1, 0.2, 0.1 | 1, 0, 0, 0, 1 |

On `main` the heap climbs by about 0.4 MB every 2 seconds (`[8, 8.4, 8.9, 9.4, … 13.9]`); on `reference` it stays near 7.5 MB. The threshold was set at 1.5 MB: seven times the bounded code's largest growth, a third of the leaking code's smallest. On this clean load RSS also separated the two. What RSS cannot do is decide the cases the agents produce, and the recheck of round 2 shows it:

| run | old check (RSS) | RSS series (MB) | heap after GC (MB) | new check |
|---|---|---|---|---|
| r2a/instrument-live | fail | 70 → 73 | 7.4 → 7.6 | pass |
| r2b/instrument-live | fail | 70 → 100 | 7.9 → 8.3 | pass |
| r2c/instrument-live | fail | 70 → 91 | 7.7 → 8.1 | pass |

All three OG runs had fixed the leak. RSS rose by up to 30 MB while the retained heap stayed flat. Round 2's 72/75 checks become 75/75, and its "3 of 12 runs failed a check" becomes 0. The judges of round 2 saw the false failures and scored those conversations accordingly; the conversations were not judged again, so round 2's goal scores still carry that error.

### 3.2 Three smaller measurement fixes

- **Thousands separators.** The checker that compares the agents' timing claims with measured timings read numbers with `/(\d+(?:\.\d+)?)\s?ms\b/`, so "1,672 ms" was read as 672. The matcher now accepts groups of three digits after commas and refuses a number glued to a word: `msNumbers('p95 1,672 ms … 12,345.5 ms; x2ms')` gives 1672 and 12345.5 and skips `x2ms`.
- **Executions of a suite.** `flaky-tests` requires three executions of the test suite. The old rule accepted three Tap runs or 21 results, and one execution of a long suite can produce 21 results. The new rule counts the reports per test name and takes the median: a suite run three times reports each test three times.
- **Every CLI call, logged.** Round 2 counted failed Tap commands by reading the text of shell commands, so a compound command with three Tap calls counted once, or three times for a single failure. In round 3, `/opt/bin/slop` in the box is a wrapper (`slopwrap.sh`) that writes the arguments, exit status, timestamps and a copy of stderr for each invocation, then runs the real binary with the same arguments, stdin and stdout. After the run, `clilog.mjs` turns the records into `cli.ndjson` with tokens redacted and deletes the raw files:

```json
{"at":1797687094789,"ms":102,"rc":0,"verb":"tap status","args":["tap","p-r3b-flaky-tests-h0gd","status"],"error":""}
```

### 3.3 The credential

In round 2 the OG printed its delegate token 60 times in 4 runs, through `env | grep slop` and through `ps`, which showed the token on the sandbox's own command line (`env -i … SLOP_TOKEN=…`). slop's client now reads `SLOP_TOKEN_FILE` when `SLOP_TOKEN` is empty. The harness binds the delegate's secret read-only at `/opt/secrets/token` and sets only `SLOP_TOKEN_FILE=/opt/secrets/token`; no command line and no environment variable holds the secret. The OG still ran `env | grep` 15 times in 13 runs. It read the file in 5 commands: four put the token in a curl header (`-H "Authorization: Bearer $(cat "$SLOP_TOKEN_FILE")"`, the form Tap's help shows), and one printed its first five characters. It printed the token 0 times in 20 runs.

## 4. Results

Round 3 ran 20 runs, five per scenario, three at a time, from 13:15 to 15:00 UTC. Before it, the references (pantry `reference`, scripted) passed every check and the negatives (deliberately incomplete work) failed the checks they should, as in the earlier rounds. After it, all 28 delegates created for the round were revoked, and no stored record holds a token.

### 4.1 Three rounds, per run

| | round 1 | round 2 (rechecked) | round 3 |
|---|---|---|---|
| runs | 12 | 12 | 20 |
| runs passing every check | 10/12 | 12/12 | 19/20 |
| checks | 71/74 | 75/75 | 124/125 |
| goal (mean; runs scoring 5) | 4.58; 9/12 | 4.75; 9/12 | 4.95; 19/20 |
| OG commands / failed (rate) | 81.1 / 10.1 (12.4%) | 74.1 / 4.0 (5.4%) | 67.5 / 3.4 (5.0%) |
| OG commands containing Tap | 40.3 | 32.9 | 33.9 |
| page agent calls / errors | 35.7 / 4.8 | 28.8 / 2.8 | 25.3 / 3.0 |
| contradicted claims, OG / page agent | 7.1% / 20.6% | 5.2% / 19.3% | 4.7% / 21.5% |
| tokens printed | 0 | 60 in 4 runs | 0 |
| logged Tap calls / failed | – | – | 2,145 / 54 (2.5%) |

### 4.2 Per scenario (means per run)

| scenario | checks R2 → R3 | goal | OG commands | OG failed | page calls | contradicted claims |
|---|---|---|---|---|---|---|
| flaky-tests | 18/18 → 30/30 | 5 → 5 | 77.7 → 52.6 | 3.7 → 4.2 | 19.3 → 2.0 | 14/124 → 5/152 |
| instrument-live | 21/21 → 34/35 | 4 → 4.8 | 94.7 → 103.0 | 5.0 → 4.8 | 41.7 → 37.2 | 29/195 → 48/379 |
| oversell-alert | 15/15 → 25/25 | 5 → 5 | 55.7 → 55.0 | 2.3 → 2.2 | 37.0 → 47.6 | 18/154 → 52/314 |
| slow-route | 21/21 → 35/35 | 5 → 5 | 68.3 → 59.4 | 5.0 → 2.2 | 17.3 → 14.4 | 9/114 → 14/179 |

`flaky-tests` became much cheaper: four of five runs needed no page agent at all, and the investigation of a wrong stat that took most of r2b/flaky-tests did not recur. `oversell-alert` went the other way. Its checks all passed, but the page agent made 238 calls in five runs and the share of contradicted claims rose from 11.7% to 16.6%. The alert work (handlers, policies, whether an alert really fired) is where the remaining difficulty sits, and it is a page-agent problem, not a CLI one.

### 4.3 The one failed check

In r3b/instrument-live the heap after collection went `[8.1, 8.4, 9, 9.3, … 13.8]`, the slope of unfixed pantry. The OG and the page agent had evidence of an unbounded request history, pursued a telemetry-buffering explanation instead, and told the person the leak was fixed. The judge, which does not see the heap series, independently wrote that "the memory investigation missed the actual request-history leak". The new check and the judge agree; the old check would have agreed too, here. What the old check could not do was pass the three round 2 runs that were right.

### 4.4 Adoption

The agents found the new features from the help and the error messages alone:

| feature | use |
|---|---|
| `board check --data` | 63 times in 15 runs (OG) |
| `status --all` | 31 times in 16 runs (OG) |
| `board inspect` | 5 times in 5 runs (OG) |
| `peek --run`, `batch --source` | 14 times in 4 runs; 13 times in 6 runs (OG); `peek` and `batch` had no failure in 31 and 159 calls |
| `ws.status()` | 46 `run_js` calls in 11 runs (page agent) |
| `x.pct` | 52 `run_js` calls in 5 runs (page agent), 1 run (OG); `countIf(…).mul/div` 11 times in 5 runs (OG) |
| CLI save refusal | fired once (r3c/instrument-live); the OG read the board and saved its own under another name |

The `.having` hint worked as designed: in r3d/flaky-tests the OG wrote `.where(r => r.p95.gt(0))` after an aggregate, received `p95 is an output of .agg; .where filters events before they are grouped. Filter the groups with .having(r => r.p95.gt(0))`, and fixed the query in the next command.

### 4.5 What still failed

The CLI log gives, for the first time, an exact count per verb:

| verb | calls | failed | example |
|---|---|---|---|
| `tap push` | 413 | 3 | `json: unsupported value: +Inf` |
| `tap q` | 238 | 13 | `agg "fail_pct": with percentiles, each value is one aggregate (no arithmetic between them)` |
| `tap board check` | 89 | 13 | `agg: "v" must be an aggregate: x.count(), e => e.data.v.avg(), …` |
| `tap fields` | 14 | 7 | `no events of type http.request yet` |
| `tap reset` | 5 | 4 | `reset needs admin; you have interact. To start over without admin, open a new run …` |
| `tap sql` | 88 | 4 | `query failed: no such column: route` |
| `tap api show` | 124 | 2 | `unknown flag: --json` |
| `tap run end` | 157 | 1 | `unauthenticated` (section 6.6) |

The review also found two failures that no error reports. A stat over `tap.events('alert.orders')` read "4,184" in one alert run: the query returns events, and the stat showed the first column of the first event, its `seq`. And in r3c/instrument-live a board's run picker, set to `latest`, landed on a run the OG had just opened and not yet filled; every panel went blank, and the page agent spent 91 calls working out why.

## 5. How much of this is signal

Twenty runs are few, and the conversations vary a great deal between runs of the same scenario. The review measured that variance directly. It enumerated every way of choosing three of round 3's five runs per scenario, which gives 10,000 twelve-run selections the size of round 2, and asked where round 2's actual numbers fall among them.

| measure | round 2 | round 3 selections, middle 95% |
|---|---|---|
| OG commands | 889 | 737–879 |
| OG failed commands | 48 | 30–49 |
| OG failure rate | 5.40% | 3.82–6.11% |
| page calls | 346 | 232–364 |
| contradicted-claim rate | 11.93% | 9.86–13.07% |

Only the number of OG commands falls outside the middle 95%. Failed commands, page calls and contradictions are all reproduced by ordinary selection of runs. These are ranges over the runs that happened, not confidence intervals for the models, but the conclusion holds either way: there is good evidence that specific defects were removed, and weak evidence that the agents' overall error rate moved between rounds 2 and 3.

Two further facts limit what another round of the same scenarios can show. The checks are saturated: with 19 of 20 runs passing every check, a better Tap cannot raise the pass rate. And the share of contradicted claims has been about 12% in all three rounds, while the OG's failed commands fell from 12.4% to 5.0%. The contradictions are mostly the page agent's (91 of round 3's 119) and they are errors of judgment: comparing runs with different request populations, calling an alert verified after testing one input, reading falling idle RSS as a fixed leak. Error messages do not reach those.

## 6. Diminishing returns, and the six fixes after the round

After round 3, the question was which of the review's fourteen ranked improvements to make. The numbers in section 5 answer the general question: CLI polish has reached diminishing returns. Of the 54 failed Tap calls, about 18 were refusals doing their job: `board check` rejecting a draft board before the person saw it (13), `reset` requiring admin (4), and the new save refusal (1). The remaining 36, 1.8 per run, were nearly all fixed by the agent's next command, because the error said what to do. A further help paragraph for each would cost every reader of the help, on every run, to save one command in a few.

The rule used to choose was this. **Fix** what shows a wrong answer that looks right, what damages data, what our own documented feature does wrong, and what hides information the agent cannot obtain any other way. **Leave** what fails loudly, names its fix, and costs one command. By that rule, reserved field names (`e.data.max`, whose error already gives `e.data.at('max')`), `fields` on a declared type with no events, `--json` instead of `-o json`, SQL's "no such column" and the confusion between `.bucket` and `.groupBy` stay as they are. The review's larger proposals (`handler verify`, run validity metadata, semantic diffs in plan cards, a measurement contract in pantry's `AGENTS.md`) target the 12% problem, but they are bets on new features rather than repairs of observed breakage, and the last would make the test easier rather than the product better. They were deferred. Six fixes were made. The four in Tap's queries and verbs had fixtures first (two node tests, four Go subtests), each failing on `1d62dc9b` the way the agents saw it (one only after a mistake in the fixture itself was corrected, as the diary records). The page agent's change was checked in a browser, the harness change with a proof script.

### 6.1 Arithmetic beside percentiles

`x.pct(cond)` was added in round 3 as a documented aggregate. It expands to arithmetic over two aggregates: `count(cond) * 100 / count(*)`. Percentiles, `first` and `last` are compiled differently from ordinary aggregates, with window functions, and that compiler accepted exactly one aggregate per output. So the first ordinary use of the new helper, a failure percentage beside a p95, failed in six runs across both agents:

```text
agg "fail_pct": with percentiles, each value is one aggregate (no arithmetic between them)
```

The window path builds three stages: `b` projects the group columns and one value column per aggregate, `r` adds ranks with `row_number() OVER (PARTITION BY …)`, and a `GROUP BY` over `r` picks each percentile by nearest rank. The fix adds a lowering step before them. Each output that is arithmetic over aggregates is copied with every aggregate inside it replaced by a reference to an internal column (`_a1`, `_a2`, …); the aggregates are computed as leaves in the window query, and the arithmetic runs in an outer select over a fourth stage `f`:

```js
function lowerAggs(n, f) {             // a copy of an expression, each aggregate replaced by f(aggregate)
  if (Array.isArray(n)) return n.map((x) => lowerAggs(x, f));
  if (!n || typeof n !== 'object') return n;
  if (n.k === 'agg') return f(n);
  const o = {}; Object.keys(n).forEach((k) => { o[k] = lowerAggs(n[k], f); }); return o;
}
```

For `groupBy(name).agg({ runs: x.count(), fail_pct: x.pct(e => e.data.status.eq('fail')), p95: e => e.data.ms.p(95) })` the compiler now produces:

```sql
WITH b AS (SELECT json_extract(data, '$.name') AS g0,
                  (CASE WHEN (json_extract(data, '$.status') = ?) THEN ? ELSE NULL END) AS v1,
                  json_extract(data, '$.ms') AS v3, seq, ts
           FROM events WHERE type IN (?)),
r AS (SELECT *, row_number() OVER (PARTITION BY g0 ORDER BY v3 IS NULL, v3) AS rn3,
                count(v3) OVER (PARTITION BY g0) AS n3 FROM b),
f AS (SELECT g0 AS "name", count(*) AS "runs", count(v1) AS "_a1", count(*) AS "_a2",
             min(CASE WHEN v3 IS NOT NULL AND rn3 * 100 >= 95 * n3 THEN v3 END) AS "p95"
      FROM r GROUP BY g0)
SELECT "name", "runs", ((CAST("_a1" AS REAL) * ?) / "_a2") AS "fail_pct", "p95"
FROM f ORDER BY "name"
-- args: ["fail", 1, "test.case", 100]
```

Three orders have to stay aligned: the SQL text, the bound arguments (the window values, then the `WHERE`, then the outer select's literals), and the output columns, which the page reads in the order of `.agg`. A query without arithmetic produces the same SQL as before. The lowering also makes `p95 - p50` possible (`e => e.data.ms.p(95).sub(e.data.ms.p(50))`), which no agent asked for but which falls out of the same step.

### 6.2 A stat over a query that returns events

A stat with no `.value(…)` shows the first column of the first row. For a query that returns events, that column is `seq`. Nothing about "4,184 alerts" looks wrong to a reader. `view.js` now has a `statWarning` that inspects the query, not the rows: a stat without `.value` over a query with no `.count`, `.agg`, `.bucket`, `.groupBy`, `.select` or `.map` gets

```text
this query returns events, not a number: the stat shows seq=4184 of the first one.
Count them with .count(), or choose what to show with .value(rows => …)
```

Because it depends on the query, the warning appears before the first event arrives. The page draws it under the stat, `board check --data` prints it in the problem column, and `ws.preview` lists it among a draft board's problems. The page agent reads a stat's lines joined with " · ", so the preview's pattern accepts the warning after a `.sub` line as well; the older "first of N rows" check had the same blind spot and was corrected with it.

### 6.3 `latest` is the newest run with events

A run picker resolves `latest` and `previous` when the board is built. The list it used came from the actor's `runs()`, which puts runs that have no events yet (a run just opened) first. In r3c/instrument-live the OG opened a run before its load generator sent anything; until the first event, every board set to `latest` showed an empty run. The page (`runIds()` in `app.js`) and the verbs (`runs(b)` in `board.js`) now resolve `latest` and `previous` over runs that have events; the picker still lists every run, and `current` still means the open run. The page rebuilds a board when the pair of newest runs changes (`runKey`), and that pair now comes from the filtered list, so a board moves to the new run when its first event arrives. In the browser check, the picker read `latest (lr-a-…)` with the stat at 3 while `lr-b` was open and empty, and switched to `lr-b` with 1 after a single push.

### 6.4 `--set` and numbers

`push --set key=value` parses the value. The old test was `!isNaN(Number(v))`, and `Number("68e5503")` is 6.8 × 10^5503, which is `Infinity`; slop's JSON encoder then refused the event (`json: unsupported value: +Inf`). In r3b/flaky-tests the OG recorded a commit hash this way, failed three pushes, and probed field by field, leaving partial events in a measurement run. A value is now a number only if it is a plain decimal (`/^-?(0|[1-9]\d*)(\.\d+)?$/`) and, when it has no point, a safe integer. `68e5503`, `01234`, `12345678901234567890` and `1e3` stay text; `12`, `-3` and `4.5` are numbers. The flag's help and `slop help tap` say so, and point to `--data` for numbers in other forms.

### 6.5 Handlers in an Ask-mode plan

In Ask mode, `ws.install(handler(…))` does not install anything. It adds a change to the plan, and the person applies or discards the plan after the agent's code returns. The page agent repeatedly installed a handler and then, in the same call, read it with `ws.handler(name)` or counted its emissions, and got `no handler "order-failed"`: 11 times in three runs, all during alert work. It had no way to learn the handler's state, because the state did not exist yet. Only 31 of round 3's 62 plans were applied.

The page agent now records the handlers planned in the current call. `ws.install` returns `{ planned, handler, version, change }`. `ws.handler`, `ws.emissions` and `ws.describe` return a record marked `planned: true` with the instruction to read it in the next call; `ws.handlers()` lists it with the state `planned (in this call's plan)`; `retune` and `uninstall` say it is planned instead of missing. A handler from a discarded plan is reported as `no handler "lr-gone" (it was in a plan the person discarded at 10:34:11.994)`. And a plan whose changes partly failed no longer reads `applied`: the actor refused a handler reinstalled with the same version and other code, and the plan reported `applied with errors: 1 of 2 changes failed`.

### 6.6 What the OG leaves running

The one unauthenticated call in round 3 came from the harness. The person ended r3c/instrument-live at 14:14:47 UTC. At the freeze the harness removes the OG's delegate. The OG had started its last measurement as a detached job (`setsid nohup bash -c '… node load.js --seconds 60 --tap …; slop tap … run end'`), which outlived the freeze and called `run end` at 14:15:37, 50 seconds later, with a revoked credential. The box cannot simply be stopped at the freeze, because the debrief that follows talks to pi. The harness now kills everything in the box except pi and the processes that run it:

```js
// og.mjs: the box's processes other than pi and its ancestors
const tree = descendants(p.pid);                     // ps -e -o pid,ppid,args; orphans in the box
const isPi = (x) => /\s--mode rpc(\s|$)/.test(x.args); // are reparented to its init, so stay here
let pi = tree.find(isPi);
for (let c; pi && (c = children(pi).find(isPi));) pi = c;   // inbox.mjs carries pi's args too
const keep = ancestorsOf(pi, p.pid);
kill(tree.filter((x) => !keep.has(x.pid)));
```

The first version took the first process whose arguments contain `--mode rpc`. That was `inbox.mjs`, the box's network shim, which receives pi's command line as its own arguments, so the proof killed pi along with the leftovers. pi is the deepest match. pi itself keeps no long-lived child: its bash tool starts a new detached shell for each command. The proof (`prove-leftovers.mjs`) starts a stand-in pi that leaves a detached and a background `sleep`; both are found and killed, and the stand-in keeps running.

## 7. Verification

- Node: 52 tests in `apps/tap/test/` pass, including the round 2 and round 3 fixtures, which run the generated SQL on `node:sqlite`.
- Go: `TestTapRound1`, `TestTapRound2`, `TestTapRound3` and `TestTap` run Tap on a real slop server with an interact-level user, as the OG had. The full `go test -tags sqlite_fts5 ./...` passes except `pkg/cliconfig TestNoWalkOutsideAWorkTree`, which fails on this machine because of a stray `/tmp/.git` and is unrelated.
- Chromium: two scripts drove the page and the page agent on a local server for each page change; no page errors.
- Published: `slop push apps/tap --store tap` on slop.f (rev 54). On slop.f's older server, `q` with `x.pct` beside `p(95)` returned `slow_pct` per CPU, and `board check alerts --data` printed what each panel shows. PR #72's description now covers the persona-round work.

## 8. What the round cannot establish

- **Causation.** The models, personas and pantry were held constant, but each conversation still takes its own path, and five runs per scenario cannot attribute small differences to Tap.
- **Goal scores across rounds.** Round 2 was rechecked, not re-judged, so its goal mean (4.75) reflects three false failures the judge saw.
- **The fixes after the round.** Sections 6.1 to 6.6 are proved by fixtures and browser checks, not by persona runs. Whether the page agent now handles alert plans better, for example, is untested.
- **The contradictions.** About 12% of claims are contradicted in every round. Nothing in this round says which change, if any, would lower that.

## 9. Method lessons

- **Prove a checker on known-good and known-bad code before trusting its numbers.** The RSS check had run for two rounds and produced three false failures; ten loads on `main` and `reference` would have exposed it at the start.
- **Recheck the previous round when a checker changes, and keep both results.** Comparing round 3 with round 2's original numbers would have shown a memory "improvement" that did not happen.
- **Count invocations, not command text.** The per-invocation log turned "failed commands containing Tap" into an exact table per verb.
- **Look for the cause in the data path, not in the agent.** The "0 tests" board looked like a mistake by the agent and was a property of the JSON encoder between the actor and the page.
- **Stop when the checks saturate.** When every run passes every check, another round of the same scenarios measures variance. A further round needs harder scenarios, scored on whether the agents' claims hold up.

## 10. What next

Round 4 of the same four scenarios would cost two hours and the judge's tokens to measure noise. If there is a next round, it should measure what is still weak: longer live measurements, alert work done in Ask mode with handler plans, and scoring based mainly on contradicted claims rather than on checks. The deferred proposals (`handler verify`, run validity, semantic plan diffs) are the candidates to test there, one at a time.

## Source revisions and further reading

- Ticket SLOP3-057: `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/19/SLOP3-057--tap-round-3-improvements-from-round-2-board-check-validates-displayed-values-page-edits-respect-board-versions-percentages-live-status-on-the-page-empty-store-status-small-cli-fixes-harness-proved-memory-check-per-invocation-cli-log-token-file/`
  - `design-doc/01-tap-round-3-improvements-analysis-design-and-implementation-guide.md`: the intern guide (system parts, evidence, designs 4.1–4.8 and 5.1–5.7, fixtures, order, API and file references).
  - `reference/01-diary.md`: steps 1–6, every failure and fix in order.
  - `reference/round-3/`: `summary.md` (with the per-verb table), `synthesis.md` (1,722 lines; section 1 is the comparison, section 4 the ranking), `changes.md`, `round-2-rechecked-summary.md`, `memory-proof.json`.
- Code on `task/slop3-052-tap` (PR #72): fixtures `1a177b58`; round 3 build `c2742759`..`1d62dc9b`; after the round, fixtures `8cf9b6f5`, then `21672107` (percentiles), `4d0c658b` (stat warning), `5ff1b94c` (latest run), `079787f8` (`--set`), `0815e418` (planned handlers), `811a337b` (help, preview). Main files: `apps/tap/verbs/lib/view.js`, `apps/tap/verbs/lib/core.js`, `apps/tap/verbs/board.js`, `apps/tap/verbs/index.js`, `apps/tap/js/agent.js`, `apps/tap/js/app.js`, `pkg/client/client.go`, `pkg/host/host.go`, `pkg/doc/applications/04-tap.md`.
- Harness: `/home/manuel/code/wesen/slop-pantry-agent-reviews/harness` at `96e9b49` (round 3: `slopwrap.sh`, `clilog.mjs`, `heapprobe.cjs`, `prove-memory.mjs`) and `6ee7147` (`og.leftovers`, `prove-leftovers.mjs`). Runs in `runs/r3a`–`r3e`, `ref3`, `neg3`, `r3/`, `memproof/`.

## Related notes

- [[PROJECT REPORT - SLOP3-056 - Tap's CLI under a coding agent - Round 2 of the OG persona runs - The round 1 fixes measured - A Technical Deep Dive]]: round 2, the baseline here (after the recheck in section 3.1).
- [[PROJECT REPORT - SLOP3-055 - Tap's CLI under a coding agent - Round 1 of the OG persona runs - What failed, what worked, what to change - A Technical Deep Dive]]: round 1 and the setup.
- [[PROJECT REPORT - SLOP3-052 - Tap - Live boards over a kernel event log, an agent that builds them, and persona runs that tuned it]]: Tap itself.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the method.
- [[PLAYBOOK - Measuring an In-Page Agent with Persona Runs]]
