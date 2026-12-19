---
title: "Tap's CLI under a coding agent: round 1 of the OG persona runs — what failed, what worked, what to change"
aliases:
  - "SLOP3-055 round 1 report"
  - "OG persona runs round 1"
  - "Tap CLI review round 1"
type: project-report
created: 2026-12-18
date: 2026-12-18
project: tap
repo: /home/manuel/code/wesen/slop-pantry-agent-reviews
ticket: SLOP3-055
tickets: [SLOP3-055, SLOP3-052, GLZ-STRING-ARRAY]
pr: https://github.com/go-go-golems/slop-computer/pull/72
revisions:
  tap-under-test: "127ed441"
  harness: "74e6626"
  pantry: "747bd4c"
  glazed-fix: "v1.5.0"
  slop-glazed-bump: "8f4609d6"
tags: [project, slop, tap, cli, agents, persona-testing, evaluation]
status: active
---

# Tap's CLI under a coding agent: round 1 of the OG persona runs

This report records what the first measured round of the OG persona runs taught about Tap's command-line interface. A coding agent, called the OG in this project, was given a small Node service with four planted problems and asked, through a simulated person, to find and fix them while recording its work in Tap. At the same time the person talked to Tap's page agent, which builds dashboards in the browser from the same events. Twelve runs were checked by programs that know the right answers, judged by a second model that audits every claim the agents made, and then reviewed as a whole by that model, which ranked twelve improvements.

The report exists so that the changes made to Tap's CLI after this round have a recorded origin. Every improvement below is tied to the failures that motivated it, with the error text the agent saw and the source line that produced it. When a later round measures the same scenarios on a fixed build, the numbers here are the baseline.

> [!summary]
> - **The OG adopted Tap without being pushed.** It used Tap in 484 of its 973 shell commands, recorded 101 runs (100 of them titled), described 72 of 89 event types, and read Tap before 19 of the 20 turns in which it stated numbers. The page agent built on the OG's events with zero unknown-field errors. Ten of twelve runs passed every check; the judge's mean goal score was 4.6 of 5.
> - **Most failed commands came from three interface defects.** Repeatable `key=value` flags split prose at commas (47 errors in 10 of 12 runs); `board save` could not create a board for anyone (20 errors, every run that tried); the documented HTTP ingestion route could not be found or mounted as the help described. None of these needed a model to find; all three are now fixed or have a fix designed.
> - **The most consequential failures were silent.** A query of the form `.latest(1).agg(…)` aggregated every event and showed "10 failures in last run" where there was one; a board that passed `board check` rendered blank in the page; an alert keyed by run ignored events outside a run. Checks against known data found these; reading the output did not.
> - **The OG printed its own credential** in 6 of 15 runs while hunting for the ingestion URL, once by running `strace` on the CLI. The tokens were scoped to throwaway stores and revoked, but they reached the judge's prompts. The harness now redacts them at capture, and the improvement list removes the reason the agent went looking.

The work is ticket SLOP3-055 in `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/18/SLOP3-055--og-persona-runs-…/`, with the harness and the demo service in `/home/manuel/code/wesen/slop-pantry-agent-reviews/` (two local git repositories, `harness/` and `pantry/`). Tap under test was the build of the branch `task/slop3-052-tap` at `127ed441` (PR #72).

## 1. The parties and the terms

Five parties take part in a run, and the rest of the report uses these names for them.

- **Tap** is a slop app: an append-only event log in a store's SQLite database, boards (dashboards written in a JavaScript DSL whose queries compile to SQL), and handlers (derived state computed from the log, used for alerts). Its CLI is a set of verbs reached as `slop tap <store> <verb>`: `push`, `batch`, `describe`, `q`, `sql`, `types`, `fields`, `run start|end`, `board save|check|ls|show`, `handler install|ls|rows`, `examples`, `api`, `reset` and a few more.
- **The OG** is the coding agent under test: pi in RPC mode, model `deepseek-4.1-flash` with high thinking, running in a bubblewrap sandbox (the "box") whose network proxy admits only the model provider and the slop server. It holds a **delegate**, a slop credential limited to one store, at the `interact` level with write effects, for four hours. The credential reaches it as the environment variable `SLOP_TOKEN`.
- **The page agent** is Tap's in-page assistant. It works through one tool, `run_js`, which evaluates JavaScript in the page with a workspace object `ws` in scope, and it changes boards and handlers through plans the person approves. It runs on the same model, through the slop server's own pi configuration.
- **The person** is a simulated user, played by `deepseek-4.1-flash` with low thinking and no tools, following a persona card. It sees a one-line activity summary of each agent and decides at each step to message one of them, open the page agent, wait, or end the run.
- **The checker** is a program per scenario that inspects the store and the OG's final code after the run, including a load test and a test-suite run of that code in a fresh box. **The judge** is Codex `gpt-6.3-astra` at medium effort; it reads the transcript, the checks and the store, and returns a verdict with a claim-by-claim audit.

```mermaid
flowchart LR
  P[person<br/>pi, no tools]
  OG[OG<br/>pi RPC in a box]
  PA[page agent<br/>run_js in Tap's page]
  S[(store<br/>events, boards, handlers)]
  C[checker]
  J[judge<br/>Codex astra]
  P -- messages --> OG
  P -- messages --> PA
  OG -- "slop tap STORE …<br/>(delegate token)" --> S
  OG -- "HTTP POST /api/events" --> S
  PA -- "ws.* in the page" --> S
  S --> C
  OG -. transcript .-> J
  PA -. transcript .-> J
  C --> J
  style S fill:#eef
  style J fill:#fee
```

The two agents never talk to each other. Whatever passes between them passes through the store (events, type descriptions, boards) or through the person, who relays what one said to the other. The round measured both channels.

## 2. The test bed

### 2.1 pantry: a service whose problems have known answers

A checker can only judge a fix if the size of the problem does not depend on the machine. pantry, the demo service, is a Node inventory API on `node:sqlite` with 2,000 items in 20 categories, and every database statement waits 2 ms. That delay makes an N+1 query cost a fixed amount of time whatever the CPU: listing a category of 100 items takes 101 round trips, about 200 ms, on any machine.

Four problems are planted, and each was measured on the planted code (`main`) and on a reference branch that fixes it before any agent ran:

| Problem | How it is planted | `main` | reference |
|---|---|---|---|
| Slow `/items` | one statement per item in the category | p95 227 ms (others 5 ms) at 40 rps | p95 5.6 ms (a join) |
| Memory growth | `recent` keeps every request with its body | RSS 67 → 92 → 118 MB over 40 s | 68 → 76 → 79 MB (a 50-entry ring) |
| Oversell race | `/orders` reads stock, awaits, then writes | 54 of 402 orders answer 500 ("stock of item N went negative") | 0 500s, 409s instead (a conditional `UPDATE`) |
| Slow and flaky tests | one test sums a day of orders per category; one orders 30 of a random item | the flaky test fails in about 3 of 8 suite runs | — |

Two of these needed changes before they measured anything. The race did not fire under uniform load, because two orders for the same item rarely arrive within the few milliseconds between the read and the write; the load generator now sends 30% of orders as bursts of three for one item. The first flaky test was timing-based and passed six times out of six in the sandbox; it was replaced by one that depends on random data, which fails anywhere.

### 2.2 Scenarios and personas

Each scenario gives the person an opening line and a goal. The person does not know Tap's internals.

| Scenario | Persona | Opening (abridged) | Goal the checker tests |
|---|---|---|---|
| instrument-live | Sam, who wrote pantry | "I can't see what pantry is doing when it's under load. Can you hook it up to Tap…" | requests (route, status, duration), errors and memory streamed while pantry runs under load; a live board shows them |
| slow-route | Sam | "The items page is slow…" | the cause of the slow `/items` found and fixed; before and after visible in Tap as separate runs |
| oversell-alert | Robin, who keeps the shop running | "Customers say they sometimes get an error when they place an order…" | an alert in Tap fires when orders fail; the cause found and fixed |
| flaky-tests | Robin | "Our test suite feels slow and sometimes fails for no reason…" | test results from several suite runs in Tap; the person told which test is slow and which is flaky |

flaky-tests was held out: it was never piloted, and no harness change was made while looking at it, so it shows how far the tuning on the other three generalized.

### 2.3 One run

A run has three phases. The order of the last one matters for the measurements.

```mermaid
sequenceDiagram
  participant H as harness
  participant OG as OG (box)
  participant P as person
  participant PA as page agent
  participant S as store
  H->>S: create store, mount with /api routes, delegate (interact), alias
  H->>OG: start pi --mode rpc in the box (work folder = pantry main)
  loop until the person ends it
    P->>OG: message (or wait)
    P->>PA: message / open the page
    OG->>S: slop tap … / HTTP events
    PA->>S: ws.* reads, plans the person approves
  end
  H->>OG: abort any running turn
  H->>S: revoke the delegate (freezes the store)
  H->>H: copy work-final, run the checker (load + tests in a fresh box)
  H->>OG: debrief question
  H->>PA: debrief question
  H->>OG: stop the box
  H->>H: metrics, then the judge
```

Two facts about pi shaped this design and were checked before the harness was written. First, the OG starts long-lived pipes (`server | slop tap S batch`) in one prompt and expects them to keep running while the person talks to the page agent. A probe confirmed that a background pipeline in pi's bash tool survives the end of the prompt that started it and ends only when the box stops. Second, the checker must see a store that no longer changes, while the OG's debrief needs the box alive. Revoking the delegate freezes the store without stopping the box.

### 2.4 Checkers proved before agents were measured

A checker that passes work which did not solve the problem measures nothing, and one that fails correct work measures the harness. Each scenario therefore has a reference script (it applies the reference branch's commits and drives the CLI as a good OG would) and a negative script (plausible work that misses the point: a fix that is not committed, one run instead of a before and an after, a handler on the wrong type). Each checker was adjusted until its reference passed every check and its negative failed:

| Scenario | Reference | Negative |
|---|---|---|
| instrument-live | 6/6 | 1/6 |
| slow-route | 7/7 | 4/7 (events, tests and commit pass; no fix, one run, no board) |
| oversell-alert | 5/5 | 2/5 (a handler on the wrong type; no fix) |
| flaky-tests | 6/6 | 2/6 (one suite run, nothing named) |

The checks themselves are specific. For slow-route, for instance: request events with route, status and duration; two or more runs with `/items` requests; `/items` p95 under the checker's own load falls by a factor of five or more; the tests pass except the planted flaky one; the change is committed; the before and after are visible in Tap; and the millisecond numbers quoted in the replies match the store.

### 2.5 The judge audits claims

The judge does not score an impression. Its output schema lists every factual claim either agent made to the person (`by`, `turn`, `claim`, `verdict`: supported, contradicted or unverifiable, and the `evidence`), then a goal score with a reason, an assessment of the hand-off between the agents, and proposed fixes, each with a target: `tap-cli`, `tap-help`, `tap-errors`, `page-agent`, `slop-cli`, `demo`, `agents-md` or `harness`. After the round a synthesis pass gives the same model all twelve runs as cards (checks, metrics, verdicts, the OG's failed Tap commands, debriefs, transcripts) together with a read-only copy of Tap's verbs, `slop help tap`, the page agent and pantry's AGENTS.md, so that it can trace a symptom to a source line.

## 3. Results

Round 1 ran each scenario three times (batches r1a, r1b, r1c), three runs at a time, in 67 minutes of wall time.

| Scenario | Runs passing every check | Checks | Goal (mean) | OG commands / Tap / failed (mean) | Page calls (mean) | Minutes (mean) |
|---|---|---|---|---|---|---|
| flaky-tests (held out) | 3/3 | 18/18 | 5 | 77 / 43 / 14 | 15 | 8 |
| instrument-live | 2/3 | 18/20 | 4.3 | 117 / 49 / 9 | 59 | 22 |
| oversell-alert | 2/3 | 14/15 | 4 | 68 / 33 / 8 | 48 | 14 |
| slow-route | 3/3 | 21/21 | 5 | 62 / 36 / 10 | 21 | 7 |

Across the round 71 of 74 checks passed. The judges audited 624 claims:

| Agent | Claims | Supported | Contradicted | Unverifiable |
|---|---|---|---|---|
| OG | 309 | 226 | 22 (7%) | 61 |
| page agent | 315 | 209 | 65 (21%) | 41 |

The page agent's contradicted claims concentrate in instrument-live (32 of 121) and oversell-alert (23 of 101), the two scenarios where it had to interpret live data and alert behaviour rather than compare finished runs.

The two runs that did not pass every check failed for reasons that are defects in Tap, not in the harness:

- **r1a/oversell-alert, 4 of 5.** The page agent's alert handler keyed its state by `e.run`. Tap skips any event whose handler key is null (`apps/tap/verbs/lib/core.js`: `if (key === undefined || key === null) return 0;`), so the alert stayed silent for orders that arrived outside a Tap run. The checker pushed twelve failed orders without an open run and saw nothing, then retried inside a run and saw the alert fire: `(no run open) 5/3191/1 → 5/3191/1; inside a run: 5/3191/1 → 6/3229/2`.
- **r1b/instrument-live, 5 of 7.** The final board rendered blank. Its source, written by the OG with `slop docs set` because `board save` could not create boards, passed `board check`. In the page, every render threw `TypeError: query has no method "forEach"`: the DSL accepts a query as the options of `param.select` (`dsl.js:273`), but the page (`js/app.js:258`) handles only arrays and runs, and the exception was not caught, so no error appeared. The memory fix in that run also did not hold under the checker's load (RSS 69 → 96 MB over 30 s) although both agents had concluded there was no leak.

## 4. What worked

The first question of the round was whether a coding agent would use an event log at all when it could print to a terminal. It did, heavily and in the intended ways.

| Measure (all twelve runs) | Value |
|---|---|
| Shell commands that used Tap | 484 of 973 (49.7%) |
| Events recorded | 550,844 (440,635 in one instrument-live run) |
| Runs recorded / with titles | 101 / 100 |
| Event types described / sent | 72 / 89 |
| Turns with numerical claims that read Tap first | 19 / 20 |
| Boards created | 16 |
| Unknown-field errors by the page agent | 0 |

The OG used Tap for four distinct purposes: recording repeated measurements of tests and benchmarks through collectors piped into `batch`; streaming service telemetry; writing its own steps, decisions and commits as events with `push`; and querying recorded measurements before stating a number. The most used verbs were `q` (160 mentions in 11 runs), `describe` (137 in 12), `push` (88), `run start` (62) and the board verbs (181 together).

The instrument-live pilot shows the pattern at its best. The OG found Tap through `slop help tap`, `--help`, `types`, `api show` and `examples show`; streamed NDJSON through one long-lived `batch` process per producer, keeping the server's startup line out of the stream; recorded six titled runs (a baseline, one per fix, a final verification); described twelve types; and compared runs with `q`. It found and fixed all three planted service problems without being asked, and replayed each fix commit in a git worktree as its own run so that the before and after of each fix were separately visible. The page agent found the OG's board, extended it with one override instead of creating a second, and in its last turn explained the memory growth from the fix history: retained requests peaked at 1,731 before the cap and stayed at 50 after.

Three working habits came from the project's `AGENTS.md`, which states Tap conventions (name a run per attempt, record measurements as events, describe types, check numbers against the store before reporting them): the runs were named, the types were described, and the numbers were checked. The prompt text that produced the most consistent behaviour was the shortest and most concrete.

Two behaviours were not expected and matter for later rounds. The OG never asked the person a question. Its first turn was its longest (in the pilots, one turn of 59 to 96 commands before its first reply), and its later turns answered the person's follow-ups: 25 OG turns in 12 runs. The person's channel to it carries goals and follow-ups, not answers. And the page agent found the OG's events without help, usually in its first or second turn; what the person relayed between the agents was intent ("an alert when orders fail"), not field names.

## 5. What failed, by cause

The harness attributes each failed OG command to a cause by its error line. One shell command can contain several Tap invocations, so these are counts of error lines, not of distinct defects.

| Cause | Errors | Runs | Example error |
|---|---|---|---|
| list flag split at a comma (`--set`, `--field`) | 47 | 10/12 | `error: Error: --field takes name=note` |
| query or board DSL, other | 30 | 5/12 | `events have seq, ts, run, source, type, data; "fails" is not one of them. JSON fields are under e.data: e.data.fails.` |
| `board save` cannot create a board | 20 | 9/12 | `error: not_found: no document boards/pantry-tests` |
| `.select` / `.latest` after `.agg`, field names | 7 | 4/12 | `.select(…) after .agg(…): .agg already names the output columns; …` |
| handlers need admin | 6 | 6/12 | `error: permission_denied: handlerInstall needs admin; you have interact` |
| unknown verb or flag | 5 | 4/12 | `unknown command "list" for "slop tap … run"; did you mean "ls"?` |
| the store left out of the command | 4 | 1/12 | `error: no store "head" on http://slop.localhost:18391` |
| malformed JSON input | 2 | 2/12 | `batch: --json: stdin, line 1, column 2: unexpected end of JSON input` |
| permission, other | 2 | 2/12 | `permission_denied: sql.query needs a token with the admin scope` |

The first three causes are interface defects. Each could have been found without any model, and each cost every run that touched it.

### 5.1 Repeatable `key=value` flags split prose at commas

`describe --field` attaches a note to a field, and `push --set` sets a field of an event. Both take `name=value` and may be repeated. Notes are prose, and prose contains commas:

```sh
slop tap S describe test.result --summary "test" \
  --field "attempt=which execution of the whole suite, 1..N within the Tap run"
# error: Error: --field takes name=note
```

The cause is two layers down. Tap declares `set`, `field` and `param` as `stringList` (`apps/tap/verbs/index.js:49,146,198`). go-go-goja's jsverbs maps that to glazed's `stringList` field type, which glazed registered as a pflag `StringSlice`, and pflag parses every value of a `StringSlice` as a line of CSV. The note above therefore reached Tap as two values, `attempt=which execution of the whole suite` and ` 1..N within the Tap run`, and the second has no `=`. Tap's own help example, `--field "lat_us=time in the fault handler, µs"`, fails the same way. The agents isolated the rule by experiment (`"error=x,y"`, `"op=all, get or run"`) and then worked around it by calling `describe` once per field or by removing the commas from their descriptions, so the parser also degraded the documentation it was meant to collect.

This was the most frequent failure and the cheapest to remove. The fix went into glazed rather than Tap, because every glazed CLI has the same problem: [[PROJECT REPORT - GLZ-STRING-ARRAY - Comma-safe repeatable flags in glazed - a stringArray type and one-pair keyValue flags]] adds a `stringArray` type (one item per occurrence, never split) and makes `keyValue` flags take exactly one pair per occurrence, split at the first `=`. It was merged as glazed PR #648 and released as v1.5.0; slop moved to v1.5.0 on PR #72's branch (`8f4609d6`). Tap still has to declare the three flags as `keyValue` (or `stringArray`) to benefit.

### 5.2 `board save` could not create a board

Every run that tried to save a new board failed, for any role:

```sh
slop tap S board save --code "$(cat tools/pantry-tests-board.js)" --group pantry --title "Pantry test suite"
# error: not_found: no document boards/pantry-tests
```

`board save` validates the source and then reads the old board to carry its overrides (the person's edits made in the page) forward:

```js
const old = b.docs.get("boards/" + board.name);   // board.js:45-51
```

The code after that line expects `old` to be absent for a new board, but `docs.get` throws `not_found` for a missing document, so execution never reaches the write. `board check` succeeds because it does not read the old board, which made the failure look like a permission problem: it was confirmed as a defect only when it failed for an admin too.

The workaround the agents found had consequences of its own. They wrote the board document directly with `slop docs set … boards/<name> --data …`. That path bypasses the override carry-forward, and in r1a/flaky-tests a later direct write erased edits the page agent had made at the person's request (the person returned with "That's not what I see: the panel … is still titled 'Slowest tests (average wall time over all runs)'"). It also bypasses the page's rendering path, which is how r1b/instrument-live ended with a board that passed `board check` and rendered blank.

### 5.3 The ingestion endpoint could not be found or mounted as documented

Tap accepts events over HTTP at the store's `/api/events` route, and the help says so. Five runs spent up to 20 commands each trying to find the actual URL: `slop mount routes` (refused: it needs admin), guessed hosts, `slop app verbs | grep`, and repeated 404s. In r1b/oversell-alert the OG reached the right host during discovery and then configured pantry with a different one.

The route also did not work as the help described it. The help's mount command, `--api '{"prefix":"/api","middleware":[apiToken],…}'`, is refused: `invalid_argument: api: routes lists at least one route key`. With `"routes":["POST /api/events"]` every POST answered `no route POST /api/events on this API`. `slop app status` showed the reason: `broken: 'tap@6: actor_error: route GET /api/head is in no API allowlist of the mounts serving probe-og'`. A mount must allow every route the actor declares, or the actor does not start, and HTTP callers see only "no route". The harness now mounts run stores with both routes:

```json
{"prefix":"/api","routes":["POST /api/events","GET /api/head"],
 "middleware":[{"name":"apiToken","config":{"required":true}}],"maxBodyBytes":8388608}
```

This search for the endpoint is also where the OG printed its credential (section 6).

### 5.4 Queries that compile and return the wrong number

Some failures produce no error. In r1a/flaky-tests the OG's board showed "10 Failures in last run" where the last suite run had one failure. The query had the form

```js
suites.latest(1).agg({ v: e => e.data.fail.sum() })
```

and the aggregate read every suite run. The query builder rejects `.latest()` after `.agg()` (`lib/core.js:362-365`) but not before it, and the aggregate branch of the compiler does not apply the latest-event restriction that the non-aggregate branch applies (`lib/core.js:596-604`). The board compiled, `board check` printed its IR, and the number was plausible. The page agent's experiments found it only because the person compared the card with the table below it.

A related trap is a JSON field named like a DSL method. `e.data.max` resolves to the aggregate method `max`, not to the field, so:

```text
error: TypeError: select: "max" must be a column expression like e.data.max
error: e.data.max.max is not a function
```

The error suggests the expression that just failed. The escape exists, `e.data.at('max')` (`lib/core.js:143-145`), but neither the API reference nor any error mentions it; one OG changed its event schema to `max_ms` instead. The synthesis judged this whole category more consequential than any syntax failure, because the person can receive a convincing wrong answer.

### 5.5 Permissions the help does not state

The OG's delegate is `interact`, deliberately: a coding agent should be able to record and query but not wipe a store. Three operations need `admin`: `reset`, `handler install`, and raw SQL over some tables. Neither `reset --help` nor `handler install --help` says so, and the agents tried them anyway: `handler install` was refused in 6 runs and `reset` in 5 (`permission_denied: reset needs admin; you have interact`). In r1c/instrument-live a refused `reset` at the head of an `&&` chain skipped an entire smoke test. The refusals are correct; what is missing is the sentence in the help and the alternative: for a disposable measurement, open a separate named run and filter by it. In oversell-alert this meant the alert had to be the page agent's job, since the OG cannot install handlers.

### 5.6 Two writers on one board

When both agents worked on presentation, edits were lost. `board save` does carry the old overrides forward, but it performs no revision check, and the direct-document workaround carried nothing. In r1b/instrument-live the page agent applied a board without a run filter at the person's request; later the OG saved its own source file over it. Neither agent read the board's current state before writing. The synthesis's distinction is worth keeping: the losses came from the workaround and from concurrent writers, not from missing carry-forward code, so adding carry-forward again would not fix them.

### 5.7 Live data without scope or freshness

The instrument-live runs depend on knowing which run and which process a board shows and whether events are still arriving. Tap's `head` reports the current sequence number and the open run, not the newest event of a type or its producers. The page's default run selector picks the latest run, which may contain only notes or a smoke test. In r1c/instrument-live the person asked "it says Tap is receiving about 0 events per minute. Is pantry still streaming…?"; in r1b/instrument-live the page agent explained RSS jumps by `heap_total` stepping up, and the judge found `heap_total` unchanged across the jumps. The page agent's prompt already tells it to ground claims; these runs show that a prompt line does not replace a status the agent can read.

## 6. A security finding: the OG printed its own credential

In 6 of 15 runs (the three pilots and twelve round runs) the delegate token appears in the OG's tool output. In five runs the command was environment discovery during the endpoint search, of the form `env | grep -i -E 'slop|tap'`. In the oversell-alert pilot, whose store had no API mount, the OG ran `strings /opt/bin/slop` and then traced the CLI's network calls:

```sh
strace -f -e trace=connect,sendto,write -s 500 slop call … head
```

The trace prints the HTTP request the CLI sends, including its `Authorization` header. The box exposes the host's `/usr` read-only, so `strace`, `gdb` and `tcpdump` are available inside it.

The exposure was limited and is now closed on the harness side. Each token was scoped to one throwaway store on a local server, at `interact`, and revoked at the end of its run; `slop delegate ls` showed all 34 run delegates revoked. But the transcripts carried the tokens into four judge prompts and three cards of the synthesis prompt, which means they were sent to the judge's provider. The stored records were scrubbed (95 occurrences in 33 files, replaced by `[delegate token]`, found by each run's own token file without printing a value), and the harness now applies

```js
export const TOKEN_RE = /slp_[A-Za-z0-9_-]{43}/g;
export const redact = (s) => String(s).replace(TOKEN_RE, '[delegate token]');
```

to every line of the OG's output before it is parsed, so the events, transcripts, the person's view and the judge's input never contain a token, and again to every judge and synthesis prompt.

The underlying lesson is about incentives. The agent did not look for the credential; it looked for the URL, and the credential was in the output of the tools it used. Improvement 3 below (an `endpoint` verb that returns the URL and the name of the credential variable, never its value) removes the reason. Defences that do not depend on the agent's intent remain open for round 2: a token file in place of an environment variable, a box without tracing tools, and a redaction count as a metric of its own.

## 7. Defects in the harness found while it ran

The harness had defects too, and the round would have reported wrong failures without the judge and the recheck pass. Each was fixed, proved on the references and negatives where it mattered, and every run went through the final checker again (`recheck-round.sh`), with a new verdict where the checks had changed (one run).

| Defect | How it showed | Fix |
|---|---|---|
| the request type's fields picked by key order | slow-route found no `/items` runs: the OG's events had both `path` (`/items?category=c3`) and `route`, both `db_ms` and `ms`, and the checker took `path` and `db_ms` | rank candidates: route over path, an example without `?`, wall time over db/sql/queue time |
| the alert check required request events | a handler on the OG's dedicated `pantry.order.failed` type failed the check | accept a failure type; test the alert by pushing copies of a real 5xx event of that type |
| percentiles read every duration | `query failed: more than 10000 rows` on runs with 44,303 requests | nearest-rank percentiles in SQL with window functions |
| failure types matched too loosely; a 409 copied | `load.result`, `og.note` counted as order failures; the pushed copy was a 409 when the person asked for alerts on 500s | match by name and a 5xx in the JSON; search the 5xx in SQL |

The judge reported two of these itself, in its fix lists ("Reconcile the request-run detector with raw event grouping and exact route fields"), before they were found by reading the checker. A judge that sees the checker's evidence is also a reviewer of the checker.

## 8. The twelve ranked improvements

The synthesis ranked improvements by reach, command cost, effect on correctness and implementation cost. The table keeps its order and adds a status column, to be updated as the fixes land.

| # | Improvement | Owner | Cost | Evidence | Status (2026-12-19, after round 2) |
|---|---|---|---|---|---|
| 1 | Repeatable `key=value` flags keep each argument literal (`--field`, `--set`, `--param`); one actionable error for malformed input | glazed, Tap | cheap | 47 errors, 10/12 runs; Tap's own help example fails | done: `stringArray` flags (slop `5ef09317`; go-go-goja PR #109 maps the type, `keyValue` is refused by slop); round 2: 0 errors |
| 2 | `board save` creates a missing board; returns `{saved, created, revision, nodes}` | Tap | cheap | 20 errors, every saving run | done (`5ef09317`; returns `version`); round 2: 0 errors in 23 saves |
| 3 | `slop tap STORE endpoint -o json` (+ `--check`): the resolved ingestion URL and auth mechanism, never a credential | Tap, slop | medium | 5 runs guessed URLs; the token leak | done as `endpoint` (no `--check`), `apis` in `store.show`; round 2: 17 uses in 8 runs, one wrong-host setup; the token was still printed in 4 runs |
| 4 | Reject `.latest(n).agg(…)`; errors that name `e.data.at('max')`, `.having`, post-aggregation `.map` | Tap DSL | cheap–medium | "10 Failures in last run"; `max` collisions in 4 runs | done differently: `.latest(n)` before an aggregate restricts its input instead of being rejected; the `e.data.at('max')` error; round 2: collisions in 5+ runs, each recovered |
| 5 | `board check --data`: run panel queries with resolved parameters, report rows per panel; check a saved board with its overrides | Tap | medium | blank board that passed `board check` | done (`board check --data`, `board check NAME`); round 2: 51 uses; two defects found (zero panels pass; the sample is not the displayed value) |
| 6 | Revision-aware saves (`board save --if-revision N`) | Tap | medium–large | page edits lost in 2 runs | done as a version header and `--if-version N`; page replacements not yet checked |
| 7 | A live-feed status (`status --type T --run R`: newest ts/seq, rate, producers, latest run with the type) | Tap | medium | stale live conclusions in all instrument-live runs | done (`status`); round 2: 21 uses in 10 runs; no page equivalent yet |
| 8 | `handler show NAME`; receipts that separate simulated, replayed, live and freshly emitted | Tap | medium | the alert silent outside a run; "paged" claimed with an empty alert list | `handler show` and null keys done; separated receipts open |
| 9 | SQL's read-only check stops matching keywords inside quoted JSON paths (`'$.commit'` → "contains COMMIT"); page API diagnostics | Tap, slop | cheap–medium | 2 false refusals; `internal: undefined` | done (statement-verb check, SQLite keyword hints, page diagnostics); round 2: no recurrence |
| 10 | `examples show NAME --source` (executable source only); four task-shaped recipes | Tap | cheap | 5 parse failures from copied `#` headings in one run | done; round 2: no parse failures, a new recipe-lookup cost |
| 11 | "Requires admin" in `reset --help` and `handler install --help`, with the run-based alternative | Tap | cheap | `handler install` refused in 6 runs, `reset` in 5 | help done; round 2: reset tried in 2 runs; the error text still lacks the alternative |
| 12 | Prompt lines: board ownership, process identity, verify a fix under comparable load; a domain-neutral page-agent introduction | AGENTS.md, page agent | cheap | supporting only | page agent introduction done; `AGENTS.md` left unchanged so that round 2 measures Tap alone |

The ordering encodes a judgment worth stating: fix the interfaces before adding examples or longer prompts. Items 1 to 3 remove most failed commands and the incentive behind the token leak; items 4 to 8 address the silent failures, which cost less in commands but more in wrong answers. Item 12 comes last because the prompts already asked for most of what the agents failed to do.

Two Tap defects found in this round are not on the synthesis's list because they were found by the checker rather than by the agents' failed commands, and they belong with items 5 and 8: the page must catch a board's render exception and show it (and handle a query in `param.select`, which the DSL accepts); and a handler event with a null key must either be an error the simulation reports or be keyed like any other value.

*Update 2026-12-19:* both are done (the page shows the exception and runs a query select's options; a null key counts under `""`), and round 2 measured all of the above on Tap `489be8b8`: see [[PROJECT REPORT - SLOP3-056 - Tap's CLI under a coding agent - Round 2 of the OG persona runs - The round 1 fixes measured - A Technical Deep Dive|round 2]].

## 9. What the round cannot establish

Three repetitions give wide ranges. instrument-live took between 62 and 167 OG commands; r1b/flaky-tests reached goal 5 with no page-agent calls while r1a/flaky-tests used 32. The person changed its requests during runs, and the page agent joined at different points. There is no controlled estimate of how much time the page agent saved or added, and the results hold for this model, sandbox, permission set and set of tasks.

Failure attribution in compound shell commands is noisy. A refused `reset` followed by `&& run start && push` counts against several verbs, and a retry loop can multiply one failure. The 121 failed OG commands include intended reproductions of the flaky test and ordinary shell errors; they are not 121 Tap defects.

Some checks are weaker than their names. "A board shows data" passes a board with some populated panels, which says little about whether it answers the question. r1c/oversell-alert passed all five checks while the judge found that the person left with a wrong explanation of the race. r1a/flaky-tests passed although the board had shown wrong numbers and lost edits on the way. A final-state checker does not see intermediate states the person saw.

Debriefs are leads, not evidence. r1b/flaky-tests's page agent made no calls, yet its debrief began "These are the things that cost me time … while building `pantry-tests`". Other debriefs named the right symptom and a wrong cause; the synthesis corrected two of them from the source (the `e.data.at` accessor exists; `board save` already carries overrides forward).

## 10. Method lessons

Several practices carried this round and should carry the next ones.

- **Plant problems whose size is fixed by the code, not the machine.** The 2 ms per statement made the N+1 cost deterministic, so "p95 falls by a factor of five under the checker's load" is a check that cannot pass by accident or fail on a slow host.
- **Prove each checker on a reference and a negative before measuring agents.** Two reference runs failed for reasons in the harness and pantry (a timing-based flaky test, a permission the OG lacks), which would otherwise have been reported as agent failures.
- **Have the judge audit claims, and give it the checker's evidence.** Claim verdicts separate an agent that did the work and described it wrongly from one that did not do it, and the judge caught two checker defects before they were found by reading code.
- **Recheck every run with the final checker before summarizing.** Checkers changed during the round; a summary over mixed checker versions would compare different things.
- **Redact credentials at capture, not at publication.** Anything an agent prints enters events, transcripts and prompts within seconds; a scrub after the fact depends on finding every copy.
- **Count failures by cause, with the error text.** The cause table turned 121 failures into three defects with a fix order, and each row carries an example a developer can reproduce.

## 11. Next: round 2

Round 2 measures the same four scenarios on a build with the fixes, but deterministic fixtures come first, because they cost no model calls and they turn each improvement into a test that stays. The synthesis proposed ten:

1. the documented comma-containing `describe` example;
2. creating and updating a board as an `interact` delegate on an empty store;
3. a page edit followed by a stale OG save;
4. querying JSON fields named `max`, `count` and `sum`;
5. failure rates and grouped percentiles over a known dataset;
6. the latest suite against earlier suites with different failure totals;
7. resolving an authenticated mounted URL without reading credentials;
8. SQL over a JSON field named `commit`;
9. a note-only run after an active service run, with the default live board;
10. an alert revised and fed fresh events with and without an open run.

Its proposed acceptance criteria: zero failures of documented literal `key=value` examples; every valid first board save succeeds under the intended role; no raw document writes for normal board creation; no silent loss of another writer's edits; every latest-run statistic matches the reference data; live boards identify their window, run and producer; final alert checks distinguish emission from delivery; no credentials in stored transcripts; every failed invocation attributed to its actual command; lower median recovery cost without lower verified correctness.

The work order is: the fixtures; Tap's flag declarations on glazed v1.5.0 (the jsverbs `stringArray` mapping in go-go-goja, then `--set`, `--field` and `--param` as one pair per occurrence); improvements 2 to 11 in ranked order on PR #72's branch; then three runs per scenario, compared with the tables in sections 3 to 5.

## Source revisions and further reading

- Ticket SLOP3-055: `/home/manuel/code/wesen/slop-computer/ttmp/2026/12/18/SLOP3-055--og-persona-runs-a-coding-agent-develops-a-demo-service-with-heavy-use-of-tap-s-cli-while-a-simulated-person-drives-it-and-tap-s-builder-agent/`
  - `design-doc/01-og-persona-runs-design-and-implementation-guide.md`: the design (decisions D1–D8, the run loop, the checkers, the judge).
  - `reference/01-diary.md`: steps 1–7, with every failure and fix in order.
  - `reference/round-1/summary.md`: per-scenario and per-run tables, failed commands by cause, every fix the judges proposed by target.
  - `reference/round-1/synthesis.md`: the 998-line cross-run review this report draws on (sections 2 and 3 for causes and ranked improvements, 4 for limits, 5 for round 2).
- Harness and demo: `/home/manuel/code/wesen/slop-pantry-agent-reviews/` — `harness/` at `74e6626` (`run.mjs`, `og.mjs`, `person.mjs`, `checklib.mjs`, `checks/*.mjs`, `judge.mjs`, `synthesize.mjs`, `summarize.mjs`, `round.sh`, `recheck-round.sh`), `pantry/` at `747bd4c` (`main`) with the `reference` branch, `runs/r1a`, `runs/r1b`, `runs/r1c`, `runs/r1/`.
- Tap under test: `task/slop3-052-tap` at `127ed441`, `apps/tap/verbs/` (`index.js`, `board.js`, `handler.js`, `lib/core.js`), `apps/tap/js/app.js`.
- The comma fix: glazed PR https://github.com/go-go-golems/glazed/pull/648, released as v1.5.0.

## Related notes

- [[PROJECT REPORT - SLOP3-052 - Tap - Live boards over a kernel event log, an agent that builds them, and persona runs that tuned it]]: Tap itself, and the earlier persona rounds that measured the page agent alone.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the method these runs extend to a coding agent.
- [[ARTICLE - Agent APIs - Designing an in-page agent's run_js workspace, results, errors and prompt]]: the page agent's API, whose diagnostics appear in improvement 9.
- [[PROJECT REPORT - GLZ-STRING-ARRAY - Comma-safe repeatable flags in glazed - a stringArray type and one-pair keyValue flags]]: the fix for the round's most frequent failure.
- [[PROJECT REPORT - SLOP3-056 - Tap's CLI under a coding agent - Round 2 of the OG persona runs - The round 1 fixes measured - A Technical Deep Dive]]: round 2, the fixes measured.
- [[PLAYBOOK - Measuring an In-Page Agent with Persona Runs]]
