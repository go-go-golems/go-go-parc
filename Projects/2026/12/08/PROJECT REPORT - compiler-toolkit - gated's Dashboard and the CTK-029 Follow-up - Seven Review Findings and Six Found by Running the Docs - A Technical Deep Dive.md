---
title: "gated's dashboard and the CTK-029 follow-up: a read-only view of the scheduler; seven review findings and six problems found by running the docs"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/29
  - https://github.com/go-go-golems/compiler-toolkit/pull/30
tickets: [CTK-030, CTK-029]
tags: [compiler-toolkit, testing, scheduling, ci, tooling, dashboard, project-report]
status: pr-open
---

# gated's dashboard, and the follow-up to PR #28

This report covers two pull requests that both build on gated, the test scheduler that PR #28 brought into the compiler-toolkit monorepo.

- **PR #29 (CTK-030, `ctk-030/dashboard`, open)** adds a dashboard: a read-only web page, served by the gate server on uu's loopback interface and reached through ssh. It shows each host's cores over time, the queue and why each job waits, and every request with its ledger. It has 11 commits and changes 34 files (+3,228 −33).
- **PR #30 (`ctk-029/review`, merged into main on 2026-12-08 as 6802d13)** is the follow-up to #28. #28 was merged before its three review comments were addressed, so #30 fixes them. It also fixes six problems that an agent found while documenting the gate, by running every command it documented. It has 13 commits and changes 34 files (+876 −119).

The two PRs are reported together because they share a theme beyond the gate itself. Most of the bugs fixed in this round were not found by tests. An automated reviewer found seven, and a documentation pass found six. Each finding was turned into a test that failed before its fix. Sections 3 and 4 go through the causes.

**Headline numbers:**

| | |
|---|---|
| #29's PR gate (r216) | PASS after 4.0 min: 2,745 items run, **3,212 already proven**, about 68.9 min of job time not spent |
| #30's PR gate | r228 PASS after 20.6 min, but it ran on #29's server code; **rerun as r283**: PASS after 20.6 min, all 5,957 items run |
| requests visible on one screen | 3 before the dense tables, **19** after |
| findings by automated review | **7**: three on #28, three on #29, one on #30; each reproduced by a test before it was fixed |
| problems found by running the documented commands | **6**; the stale-pointer check alone found **19** stale references |
| the gate's own tests | 145 of 145 on #29 after its review fixes; 148 of 148 on #30 after its review fix |

> [!summary]
> - **One slicing mechanism for history and replay.** The dashboard's state at any time *t* is computed from the times the scheduler already keeps for each job and item. The same function serves the live view, the history scrubber and a replay of a simulated scenario.
> - **Read-only, loopback-only, text-only.** Every method other than GET and HEAD gets 405. A Host header that is not a loopback name gets 421, which defeats DNS rebinding. Every string reaches the page as a text node.
> - **Colour chosen with a validator.** Four event hues failed the colour-vision checks on every pair, and three passed, so the page uses three. Every colour has a second cue: a word, a shape or a pattern.
> - **Reviews and documentation as bug finders.** The seven review findings and six documentation findings share a few causes. A rule was copied instead of shared, an option filtered results after the stage that needed it, or a message described something the code did not do.

The previous report in this series covers PR #28 itself: [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]].

## 1. The vocabulary

The rest of the report uses gated's terms, which the previous report introduces at length. A short version:

- An agent sends a **request** for an **event** (`test`, `checkpoint`, `pr`, `integrate`, `timing`, `sweep`, `campaign`) on a tree. The **planner** turns the event and the change into **demands**, each a suite on an architecture with a **strength** (`required`, `recommended` or `diagnostic`).
- The **scheduler** runs demands as **jobs** on **hosts**: uu (x64, 12 cores) and bling (arm64, 4 cores, shared with other projects). A job reports one line per **item**: a test file, a program or a seed.
- Each job runs **enforced**: in a copy of only the files its suite declares as inputs, under `strace`. A read outside those inputs fails the job by name.
- A pass becomes **evidence** keyed by the fingerprint of those inputs. Another tree with the same fingerprint takes it as **already proven** instead of running the item again.
- The server is one process on uu. Clients reach its unix socket through an ssh forward. Before this PR there was nothing to look at except CLI text: `status`, `hosts`, `explain ID` and `ledger ID`.

## 2. The dashboard

### 2.1 What was asked

The user asked for the dashboard while CTK-029's last `pr` request was running:

> "I see. Can we add a nice HTTP dashboard to view what is going on as things are scheduled. Use the style CSS / widgets of @~/Downloads/Scheduling Verification.zip . ? Make a new docmgr ticket and design document."

*Scheduling Verification* is the user's own book, built on a design system called Kiln: a white ground, `#1a1a1a` ink, one red (`#e2001a`), Arial in two weights, 1 px rules. The zip was treated as untrusted input. It was unpacked into an empty directory and read with `python3 -I` scripts kept outside that directory, and nothing in it was run. Its tokens and widget rules (`.bar`, `.pill`, `.seg`, `.chip`, `.ledger`, `.tl`, …) were copied into the dashboard by hand. The host lanes follow one of the book's sketches, `03-scheduling/backfill`: one row per core, and one rectangle per job across the cores it holds.

The design came first (CTK-030's design-doc/01), and implementation started on "start CTK-030". The page was then reshaped by three more requests from the user, quoted in §2.6.

### 2.2 Where it runs

The dashboard is served from inside the gate server's process on uu. The design considered a separate process that reads the server's `state/scheduler.json`, and rejected it for two reasons. That file is written at most once a second, and it lacks the executor's live facts (load samples and item counts). The design also rejected a page that polls `status --json` from the laptop, because the CLI does not print what the lanes need: the CPU ids each job holds and the start times.

```mermaid
flowchart LR
  B[browser on the laptop] -->|http://127.0.0.1:8731| F["ssh -N -L 127.0.0.1:8731:127.0.0.1:8731<br/>(npm run gate -- dashboard)"]
  F --> L["uu loopback :8731"]
  subgraph gated [the gate server process on uu]
    L --> H["serveDashboard (node:http)"]
    H -->|dashState / requestDetail| S[Scheduler]
    H --> R["Remote (the driver)"]
    R -->|"emit(kind, payload)"| W["watch → flush: diff, at most once a second"]
    W -->|"SSE: job / request / host / tick / state"| H
    S --- R
  end
  style H fill:#e8f0fb
  style S fill:#f6f6f6
```

- `npm run gate -- server up` starts the server with `--http 127.0.0.1:8731`. The configuration can choose another port (`g.server({ …, dashboard: { port } })`) or turn the dashboard off (`dashboard: false`). If the port is taken, the server logs that and runs without a dashboard.
- `npm run gate -- dashboard` runs `ssh -N -L 127.0.0.1:8731:127.0.0.1:8731` to the server's host, waits until the port answers, prints the address and keeps the forward open until Ctrl-C.
- A local run can serve its own dashboard (`npm run gate -- test --here --dashboard`). The simulator can serve a replay of a scenario (`node sim/run.ts NAME --serve`). The page can therefore be developed without the cluster, and most of it was.

The server uses `node:http` only. The page is three files (`dash/index.html`, `page.js` and `model.js`). There is no framework, no build step and no new dependency. `model.js` holds no DOM code, so `test/dash.test.ts` imports it directly.

### 2.3 The API: a snapshot, a request in depth, and a stream of events

| path | answer |
|---|---|
| `/api/state?window=15m\|1h\|6h\|24h&at=MS` | one snapshot of the window ending at `at` (default: now) |
| `/api/requests/ID?at=MS` | one request in depth: its demands, `explain` lines, failed and pending items (200 of each at most), configuration files |
| `/api/events?window=…` | Server-Sent Events: `state` on connect and every 30 s; `job`, `request` and `host` when one changed; `tick` |

A snapshot has the schema `ctk-gate-dash/1`:

```text
{ schema, now, rate, at, window, live, since,
  server: { name, mode: live|here|replay, pid, config, policy, stats },
  bar:    { running, queued, requests, itemsPerMinute, failing },
  hosts:  [{ name, arch, cores, capacity, why, executor, load, quietCores, timing, shared, cpus, others }],
  jobs:   [{ id, suite, host, cores, state, queuedAt, startedAt, endedAt, items, done, failed,
             blockKind, blocked, rank, outcome, requests, requesters, event, … }],
  requests: [{ id, requester, task, event, tree, state, verdict, judged, ledger, demands, config, … }],
  notes:  [{ at, kind, text }] }
```

The event stream does not forward the payloads that the scheduler's driver emits. `Remote` calls `emit(kind, payload)` in eleven places: a job's start, item line and end; a request's submission, end and cancellation; a host's connection, departure, loss, readiness and load sample. The HTTP side treats each call only as a signal that something changed. At most once a second, it computes the state of the entities that could have changed: every host, every job that has not ended or ended in the last two minutes, and every request that is active or just ended. It compares the JSON of each entity with what it last sent and sends only the entities that differ.

```ts
const diff = (kind: string, id: string, v: unknown): void => {
  const k = `${kind}:${id}`;
  const j = JSON.stringify(v);
  seen.add(k);
  if (last.get(k) === j) return;
  last.set(k, j);
  out.push(`event: ${kind}\ndata: ${j}\n\n`);
};
for (const h of s.hosts) diff('host', h.name, h);
for (const j of s.jobs) diff('job', j.id, j);
for (const r of s.requests) diff('request', r.id, r);
```

The diary gives the reason for this design: "The page's data go through the diff rather than per-place payloads, so nothing a payload forgot can go stale." Some state changes emit no event at all. A job's reason to wait and a host's capacity change during scheduling passes, so the server also flushes every 5 seconds without a signal. Every 30 seconds each client gets a whole `state`, which heals any event it missed. A client with more than 2 MB of unsent data is disconnected. It reconnects (the stream says `retry: 3000`) and starts again from a snapshot.

### 2.4 History and replay are one mechanism

The design needed two features that looked separate. One was a scrubber over the two days of history the server keeps. The other was a replay of a simulated scenario, so the page could be developed against a known busy day such as phase 4c's. The implementer found that the simulator cannot be stepped from outside, because `Scenario.run()` runs a scenario to its end. What it can do is run the scenario to completion and then let the API *slice* the finished run at a moving time *t*. The live server's scrubber needs exactly the same operation on its retained history, so both features are one function.

The slicing works because the scheduler already records the facts it needs. Every job keeps `queuedAt`, `startedAt`, `endedAt` and its host, and every item result names the job that produced it. A job's state at *t* follows directly:

```ts
/** a job as of time t: its state then, or null when it did not exist yet */
function stateAt(j: Job, t: number, live: boolean): Job['state'] | null {
  if (live) return j.state;
  if (j.queuedAt > t) return null;
  if (j.startedAt !== undefined && j.startedAt <= t && (j.endedAt === undefined || j.endedAt > t)) return 'running';
  if (j.endedAt !== undefined && j.endedAt <= t) return j.state === 'stopping' || j.state === 'running' ? 'done' : j.state;
  return 'queued';
}
```

An item's outcome counts at *t* once the job that produced it has ended. An item taken from evidence counts from its request's submission. Two facts were not kept per moment, and the implementation had to deal with each one:

- **Why a job waited.** The scheduler cleared `blocked` when a job started, so in a slice of the past every queued job had lost its reason. The fix adds `Job.lastBlock`: the last reason recorded, kept when the job starts. A past waiting job shows that reason, marked `reasonOfLast`. It is the last reason recorded, not necessarily the reason the job had at *t*.
- **Which cores a job held.** `Remote.cpusOf` forgot a job's cores when it ended. `Remote` now keeps `coresHeld` until the job is pruned, and saves it with the snapshot. Jobs without recorded cores, such as a replay's or a job from before a restart, are placed by the backfilling sketch's rule: the first cores free at the job's start, around the cores the server did name (`placeLanes` in `model.js`).

A running job's progress at a past *t* is estimated from its times and marked `estimated`. A replay's clock runs faster than the wall clock (`--speed`). The event window therefore grows with the rate (`Math.max(120_000, rate * 10_000)` ms), so that a job that starts and ends between two flushes still arrives.

### 2.5 Read-only and loopback-only

The dashboard has no access control of its own, so it is designed to have nothing worth protecting beyond the information it displays. ssh is the access control, as it already is for the socket. Four mechanisms keep it that way:

1. **The listener binds a loopback address or nothing.** `serveDashboard` throws if asked to listen on any host that is not `127.x.x.x`, `::1` or `localhost`. Nothing on the network reaches the port without ssh.
2. **Only GET and HEAD.** Every other method gets `405` with `allow: GET, HEAD`. The page cannot cancel or submit anything; the CLI keeps those operations.
3. **421 for a Host that is not loopback.** This defends against DNS rebinding. Suppose the user opens a page on `attacker.example` while the forward is running. The attacker's DNS server can answer a second lookup of `attacker.example` with `127.0.0.1`. The browser then treats `http://attacker.example:8731/` as the same origin as the attacker's page and lets its script read the responses, which come from the forwarded dashboard. Those requests still carry `Host: attacker.example:8731`. The server compares the header with `^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$` and answers anything else with `421 Misdirected Request`.
4. **Text only.** Task names, suite names and paths come from agents. `page.js` builds every element through a small `h()` helper that turns strings into `document.createTextNode`, never into HTML. The headers add `content-security-policy: default-src 'none'; script-src 'self'; …`, `x-frame-options: DENY` and `no-store`. A test reads `page.js` and fails if it finds an `.innerHTML =`, `.outerHTML =`, `insertAdjacentHTML(` or `document.write`. The first version of that check matched the file's own header comment ("never innerHTML"), so the test now looks for assignments and calls, not the word.

### 2.6 Colour, state markers and dense tables

The first version followed Kiln strictly: ink on white with one red. While it was being checked, three requests came from the user through the coordinator:

> "can we use a bit more colors (subtle) in the dashboard, so we can better understand the view in hosts and such"
>
> "things can also be made much tighter and a proper table so we can see enough information at once"
>
> "also coding for running / closed etc..."

The implementer read these as three encodings: colour by **event** (the kind of work a job serves), colour by **requester** (whose work it is), and one marker per **state** used everywhere on the page. Each colour has a second cue that does not depend on colour vision.

The hues were chosen by running the dataviz skill's palette validator (`scripts/validate_palette.js`) in both themes, not by eye. In the lanes any two event hues can sit side by side, so each set was checked on every pair:

| candidate | result |
|---|---|
| four event hues: `#257de0,#00b894,#6a4ce2,#f47230 --pairs all` | `[FAIL] CVD separation worst all-pairs #6a4ce2↔#257de0 ΔE 4.9 (deutan)`; normal-vision floor ΔE 12.4 |
| other four-hue sets (blue, aqua and orange with magenta, yellow, green or violet) | each failed |
| three event hues: `#257de0,#00b894,#f47230 --pairs all` | `ALL CHECKS PASS`, light and dark: normal ΔE ≥ 19.4, CVD ΔE ≥ 12.6 |
| requesters: blue, orange, aqua, yellow, magenta, green, violet (adjacent pairs) | pass: worst adjacent ΔE 11.8 light, 10.1 dark |
| requesters, a first order with the event hues last | `[FAIL] … worst adjacent #0aac23↔#d28e05 ΔE 2.9 (protan)` in dark |

The page therefore uses three event hues, for the events agents wait on: `test` blue, `checkpoint` aqua, and `pr`/`integrate` orange. Background work does not need a hue of its own. `sweep` and `campaign` are grey with hatching, and a timed run is ink with a `T`. Requesters get the seven hues in the order of their first request the scheduler still holds, so every viewer sees the same assignment. The eighth and later requesters are grey. Lane tints are the event hue at 30 % over the paper while a job runs and 15 % once it has ended (42 % and 22 % in the dark theme). The requester's hue is a 2.5 px left edge on the job. Text stays in ink everywhere; hue appears only on edges, chips and markers.

| marker | state (requests, queue and lanes alike) |
|---|---|
| hollow circle | waiting |
| filled circle, pulsing (still with `prefers-reduced-motion`) | running |
| amber dot or diamond | preempted, waiting again, incomplete |
| green check | passed |
| grey check | passed, with known failures |
| red square | failed |
| dashed circle | cancelled, superseded, stopped as no longer needed |

The requests and the queue became dense tables: 26 px rows, right-aligned monospace numbers, zeros in grey, the failed count in red only when it is not zero, and a sticky header under the bar. Open requests come first, with filters for open, all and failed. Nineteen requests fit on the screen where three did before, and the queue shows about 28 jobs. The first sticky header was drawn over the first row. Its wrapper had `overflow-x: auto`, which made the wrapper the header's scroll container, and `top: 52px` then pushed the header 52 px down into the table. The requests' wrapper no longer scrolls.

![The dashboard in the light theme, replaying the phase 4c day at 5× from minute 47: uu's 12 and bling's 4 cores as lanes, the queue with each job's reasons, and the requests table](_assets/ctk030-dashboard-overview-light.png)

*Figure 1. A replay of the phase 4c day (`node sim/run.ts phase-4c --serve --speed 5 --start 47`), 15-minute window. Lane tints give the event (aqua checkpoint, blue test, orange integrate, hatched campaign). The coloured left edges give the requester (`ia`, `rr`, `vz`, `coord`). The queue's chips say why each job waits (`cores 2`, `rank 3`).*

![The request side sheet for r141: its sixteen demands with strength and verdict, the explain line, the one item that did not pass, and the configuration section](_assets/ctk030-dashboard-request-sheet-light.png)

*Figure 2. The same replay in a 1-hour window, with r141's side sheet open: 16 demands, the one failed item (`test/native.test.ts` in `test/apps/c @x64`, job j142), `explain` for an ended request ("r141 is done: fail"), and the suites whose failures are allowed shown as chips.*

### 2.7 What the page showed that the CLI did not

During a local `test --here --dashboard` run, the page showed a scheduling effect at once that the CLI shows only through `explain`. A `bench` job overran its estimate. The backfilling reservation for the next large job, `j4` (4 cores), stayed "free in about 0 s" for minutes, and every other queued job waited "behind j4" while two of the laptop's four cores were idle. This is EASY backfilling (the policy PR #28 implements) working as designed on a stale estimate. The page now gives such a job the chip `behind j4` instead of `cores 2`. Fixing the cause belongs to the scheduler and is listed in §6.

### 2.8 The live check

The one live check ran on the real deployment. `server up` started the server on uu and the executors on uu and bling. `npm run gate -- dashboard` forwarded the page to the laptop. One small `test` request (r214) was watched from submission to `PASS … after 0:26`: its job j215 appeared on uu's cores 0 and 1 with the requester's hue and ended with a check. The page also showed the restored history of CTK-029's last requests as soon as it loaded. The diary records "history across a server restart works as designed". The first review comment in §3.3 shows that this held for the live view but not for the scrubber.

## 3. Reviews as a source of bugs

An automated reviewer (chatgpt-codex-connector) commented on all three PRs. Every comment was a P2 and every one was correct. The fixes followed a fixed procedure. The bug was first reproduced by a new test, written to the fixed behaviour, which failed on the old code with the comment's symptom. The fix was then made at the cause, with one commit per comment.

### 3.1 PR #28's three comments, fixed in #30

PR #28 was merged before its comments were addressed. #30 exists to fix them.

**1. `gcc-torture --compile-only` compiled nothing (e9157d1).** Phase 3 of CTK-029 added a per-item engine filter to the torture runner: `engines.some(e => wants(e, p.name))`. With `--compile-only` there is no engine (`engines` is the empty array), so `some` is false for every program, and the runner compiled zero tests and wrote an empty results map. The docs recommend exactly this command for counting compiler refusals. The fix: `const progs = engines.length ? applicable.filter(...) : applicable`. On the `nest` slice the output went from `compiling 0` to `compiling 4` with 3 refusals (`nested functions are not supported`). A new apps/c test compiles two fixture programs and checks both outcomes.

**2. A suite named exactly in `--suites` was not planned (0bbe17d).** The client filtered the planner's demands by `--suites` *after* planning. Some suites, those that run on a slow engine or are `optIn`, run only on request, and the planner had already left them out. A filter applied afterwards cannot add anything back. The reviewer's example, `pr --changed apps/c/src/index.ts --suites corpus/torture/interp --dry-run`, printed "nothing to submit". The fix moves `--suites` into the planner. A name without `*` now asks for that suite, the way `--engines` asks for an engine, and prefixes and globs still only filter. The example now plans `required corpus/torture/interp`. `test`, whose event table takes no corpora, explains why it does not.

**3. A campaign's `argv` never reached its demand (d7849af).** A campaign declared with `g.campaign({ …, argv })` was planned, but nothing copied `argv` into the demand's `params.argv`. The client's runner check then dropped the demand as having "no runner in the configuration", so a `pr` gate could pass without running a campaign it was configured to run. `Catalogue.demand()` now carries the command. The fix also exposed a second bug the reviewer had not seen. The executor ran every command job *whole*, with no `GATED_ITEMS` and one result line, which is correct for a timed run but not for a campaign runner. The contract in `types.ts` says a campaign runner gets `GATED_ITEMS`. An explicit `runner: 'items'` parameter now tells the two kinds apart, instead of a guess from the item count. With only the first half of the fix, a toy campaign reported `0 of 5 items passed; seed1 fail: exited 1, … 2 not run`. With both halves it passes 5 of 5.

### 3.2 PR #30's one comment: only enforced passes count as evidence

The third fix made campaign runners run, and the reviewer of #30 found the consequence. `Catalogue.run()` gave a campaign only `{ tool }`, with no inputs, and `Remote.enforced()` covered only jobs that have a suite. A campaign runner therefore ran in the whole tree, without `strace`. The scheduler still stored its passing seeds as evidence under the campaign's *declared-input* fingerprint. Suppose a runner reads a file that is not among its declared inputs. A change to that file leaves the fingerprint unchanged, and the next tree reuses the old passes without running the campaign.

The gate's documentation already stated the general rule: only enforced passes count as evidence. The scheduler did not apply it. b1ed7b3 applies both of the fixes the coordinator offered:

- **The general rule.** A job's end now carries `evidence: false` unless the job ran enforced and read nothing outside its inputs. The one exception is a suite that declares `inputs.unenforced`, whose fingerprint covers the whole tree. The scheduler gives the outcomes of such a job to the waiting requests but records no proof. This closes every unenforced path, not only campaigns: timed runs, and any server or `--here` run without `strace`.

  ```ts
  private evidence(j: Job, end: EndFile | undefined): boolean {
    return this.enforced(j) && !!end && !end.outside?.length && (!!end.enforced?.traced || !!end.unenforced);
  }
  ```

- **Enforced campaigns.** A campaign's run now carries its resolved inputs, and `enforced()` covers any job whose run has inputs. A runner that reads an undeclared file now fails each seed by name, and its passes are evidence that is safe to reuse.

The fix decides policy in `Remote` and leaves the scheduler policy-free. The scheduler is told whether a job's end proves anything; it does not judge that itself. Two new tests failed before the fix. In the first, a campaign whose runner reads `secret.txt` passed. In the second, a second request took all 20 items from a first job's unenforced passes (`actual: 20`). Campaign requests remain outside the 5 % audit, which covers `pr` only. Their evidence is now enforced, so it is as safe as a suite's, but it is not audited.

### 3.3 PR #29's three comments

**1. The dashboard disagreed with `gate wait` (23df1b8).** The dashboard judged an ended request by requiring every demand to pass its suite:

```ts
- const ok = r.state === 'done' && recs.every(d => judgeDemand(d, suites).ok);
+ const ok = r.state === 'done' && judgeRequest(recs, suites).ok;
```

That copied the per-demand rule and missed a request-level rule in `verdict.ts`: a `diagnostic` demand never decides a request's outcome. A request whose only failure was diagnostic was PASS for the scheduler and for `gate wait`, and FAIL on the dashboard. The fix calls `judgeRequest`, the function `gate wait` uses, so the rule exists in one place. The implementer's own summary: "The dashboard's request verdict and the CLI's must come from the same function; I had copied the per-demand part and missed the request-level rule."

**2. `--here --dashboard` hung when its port was taken (6e40895).** `startHere()` starts the in-process executor's polling, sampling and pruning intervals. `serveDashboard()` was awaited *before* the `try` whose `finally` closes the executor. When the bind failed, the error propagated past the cleanup and the process stayed alive on its intervals. The dashboard now starts inside the `try`. The test holds a port and runs `test --here --dashboard --dashboard-port <held port>`. Before the fix it failed with `it did not exit within 30 s`. After the fix the run exits non-zero, reports `EADDRINUSE` and leaves no `here-*` state directory.

**3. A restart hid the history before it (0c098f0).** The history's lower bound was computed as `Math.max(src.startedAt ?? 0, oldest(sched, now))`. After a restart, the server restores its requests and jobs from the snapshot, but `startedAt` is the new process's start. Every `at` earlier than that was clamped to the restart, so the scrubber lost everything before each deployment even though the scheduler still held it. The live check in §2.8 did not catch this because it looked only at the present: the window still contained the restored jobs, and only `at` queries were clamped. The bound is now `oldest(sched, now)`, the oldest time the scheduler retained (at most two days back), and `startedAt` is only displayed. The test runs a request on one `Remote`, starts a second `Remote` on the same state 30 ms later, and asks for the state at the request's submission. Before the fix: `the history starts at 1796703226379, after the restored request (1796703226347)`.

### 3.4 What the seven have in common

| finding | cause |
|---|---|
| #28-1 compile-only | a filter added for one mode applied to a mode with no engines |
| #28-2 `--suites` | an option applied after the stage whose decision it had to change |
| #28-3 campaign `argv` | a field declared in the API but never carried into the data the executor reads; a second path (whole-job execution) assumed one kind of command job |
| #30-1 evidence | a documented rule ("only enforced passes count") that no code enforced |
| #29-1 verdict | a rule copied in part instead of called |
| #29-2 hang | a resource acquired outside the region that releases it |
| #29-3 history | a bound derived from process uptime instead of from the retained data |

Four of the seven are disagreements between two places that should state one fact: the dashboard and `verdict.ts`, the docs and the scheduler, the API's `argv` and the demand, and the `--suites` filter and the planner. Tests written by the implementer did not find them. The tests checked each place against the implementer's understanding, not one place against the other.

## 4. Documentation as a test

After #28, the user asked:

> "does gate have a nice user-guide? Maybe potentially start the vault report writer to also write a nice README and user-guide to the gate, with examples and explanations and code snippets and API references, in a textbook authoring style."

The documentation agent's brief had one rule that made this pass a test: real output only, and a snippet that cannot run as shown is a bug. The agent wrote a script (`scripts/07-toy-repository.sh`) that builds `test/toy.test.ts`'s repository on disk: two workspaces, a runner, and a `.gate.d/` with hosts, suites and events, with the gate copied in. It then ran every command it documented, in the toy and in this repository. The field tables of `docs/config-api.md` are generated from `types.ts` by a second script, which also reports where the types and the loader's checks disagree. The output was a 142-line README, a 926-line user guide, a 559-line config API reference and a 308-line command reference.

Running the commands found five problems in the code, and the sixth turned up while the documents were checked against the code. The agent reported them and fixed none. They were fixed in #30, each with a test that fails when the fix is reverted:

1. **`plan` never showed why it chose a suite.** `plan.ts` collected each choice's reason in `Choice.why`, but neither the table nor `--json` carried it. The documentation pass found that the vault report on #28 had described this output, which did not exist, and the report was corrected (f626cb2). The fix (8e41fe3) adds `Demand.why`, which is displayed but is not part of the work's identity. The table prints a `why:` line above each run of demands with the same reason.
2. **A read outside the declared inputs was missing from the text verdict.** In the toy, a runner made to read its neighbour's file produced only `test/a on here: exited 1; log here:gated/jobs/j2/log`. `verdict.ts` built the job result it judges from the demand's jobs but never copied their `outside` list, so its `#inputs` line could never fire. The reason was present in `--json` and on the job log's last line.
3. **The verdict printed a wrong log path.** It printed `HOST:gated/jobs/<job id>/log`, but job directories are `<root>/gated/jobs/<server id>-<job id>/`. Only the server knows its id, and only the configuration knows each host's root. `Remote.records()` now gives each job's directory and the client adds the root. Problems 2 and 3 were fixed together (ea738de). The verdict now prints `read outside its inputs: b/src/answer.txt (declare them in the suite's inputs in .gate.d/…` and a log path that exists.
4. **An `optIn` suite without an engine could never be planned.** `plan.ts` admitted an on-request suite only when `--engines` named its engine. `types.ts` said such suites run "when named (`--with NAME` or the suite's name)", but `--with` did not exist (`gate: unknown argument --with`, exit 2), and `--suites` filtered after planning. This is the same root cause as #28's second review comment, and it got one mechanism: an exact name in `--suites` (0bbe17d, 3caf197). `--with` does not exist and `types.ts` now says so. An `optIn` suite that has an engine is no longer admitted by `--engines`.
5. **The "left out for their engine" hint listed name fragments.** It printed the last segment of each suite's name. The toy printed `--engines b`, and this repository printed `--engines interp,rv32,rv32-emu,rt-interp,rt-rv32-emu,rv32emu`, of which only `interp` and `rv32emu` are engines. `Plan.askFor` now keeps the engines of what was left out and the names of opt-in suites (3caf197).
6. **Stale pointers.** Messages still said "declare them in suites.ts" and "raise it in suites.ts", although `suites.ts` had become `.gate.d/`. Code comments and messages also pointed at README sections that had moved into the user guide. d43696e fixes them and adds a test in `selfcontained.test.ts` that resolves every such pointer: each named file must exist and each named section must be present. Run against the code before the fix, the test reported 19 stale entries.

The pattern differs from the review findings. Each of these problems was a message or option that said something the gate did not do. No test failed, because each test checked the code's behaviour while the problem was in the code's description of itself. Running the documented commands compared the two. The stale-pointer test turns that comparison into a check that runs with every `npm test`.

## 5. The gates

### 5.1 r216: #29 leaves the fingerprints alone

```text
PASS after 4.0 min  pr ctk-030/dashboard on 853acf3ecda5aa3c (r216)
  2745 items run, 3212 already proven; about 68.9 min of job time not spent
```

r216 ran 2,745 of the 5,957 items. According to the PR, the items that ran are mostly those that read unpinned data, which stays keyed by tree, plus the known failures. The other 3,212 were already proven. This happened because of a decision made before the first commit. The gate's `types.ts` is one of `HARNESS_FILES` (`inputs.ts`): it is part of every job's harness, so a change to it changes every fingerprint and resets evidence reuse across trees. The first version declared the dashboard's configuration field on `ServerConfig` in `types.ts`. It was moved to `config.ts` (`ServerDef = ServerConfig & { dashboard?: { port } | false }`) before the commit. One cost remains. `docs/config-api.md`'s field tables are generated from `types.ts`, so the `dashboard` row is written by hand and a regeneration would drop it.

### 5.2 r228 and r283: #30 changes the executor

```text
PASS after 20.6 min  pr ctk-029/review on beeaeb04cfb583c4 (r228)
  5957 items run
PASS after 20.6 min  pr ctk-029/review on cfec9db2e95295f7 (r283)
  5957 items run
```

Every item of #30's gate ran, which is correct. The fix to campaign runners changed the executor's job code, and that changes every fingerprint. The first run, r228, is the one quoted in PR #30's body. It was not valid evidence for the PR, and the coordinator's friction log explains why:

> "r228 passed, but its jobs ran on the dashboard branch's server and executor, not on #30's. `server up` does nothing when a server already runs: per cli.md it prints "the server runs (pid N); `server down` then `server up` to restart it with the new code". Nothing at request time compares the server's gate code with the requesting tree's `tools/gate`."

The server on uu had been started by `server up` from the dashboard worktree. The `pr` request from `gated-review` was accepted by that server and run by #29's executor. Nothing failed and nothing was reported. The coordinator noticed, stopped the server, started it again from #30's worktree, and reran the gate as r283. The cost was one 20-minute PR gate. The log names the larger risk: "Unnoticed, a PR that changes the executor would be gated by the old executor." It also names the missing check: a request from a tree whose gate code differs from the running server's should be refused or warned about, and the request should record which server code it ran under. Neither the diaries nor PR #30's body record r283, so its result above comes from the server's own `status`. The server identifies the run by its tree hash, cfec9db2e95295f7, and no record says which commit of `ctk-029/review` that tree corresponds to.

The same log records two smaller frictions from these gates. `status r216` printed the known failures of suites that allow them (Lua, xz, torture, c-testsuite) as `fail:` lines under a PASS. `status` without an id lists every retained request, including CTK-029's old ones, each judged again with the current checkout's configuration and several shown as FAIL.

## 6. What is left

From PR #29's "left for later" section:

- **An overrunning job keeps its reservation.** A job that runs past its estimate holds its EASY-backfilling reservation "in about 0 s", so other jobs wait behind it while cores are idle (§2.7). The diary suggests extending an overrunning job's estimate, for example to its elapsed time × 1.2.
- **The scheduler does not record how a job ended.** A job on a lost host ends as `done`, and its items run again elsewhere, so the page cannot mark the jobs of a lost host.
- **The `dashboard` row in `docs/config-api.md` is hand-written,** because the generator reads only `types.ts` (§5.1).

From #30's diary and review replies:

- **Csmith still has no runner.** The plumbing now works end to end for a toy campaign, but `.gate.d/50-campaigns.ts` has no `argv` for Csmith, so at `pr` it is still noted and not submitted.
- **Campaign requests are outside the audit.** Their evidence is now enforced, but the 5 % audit covers `pr` only.
- **An exact name in `--suites` that the configuration does not know is accepted silently,** as the old filter did.
- **test/apps/c's minimum stays 218** while it now passes 222. The fixer left raising the floor to the coordinator.

From the coordinator's friction log:

- **A request does not check which gate code the server runs** (§5.2), and the user guide does not yet say that `server up` keeps whatever code is already running.

## Sources

- PR #29: https://github.com/go-go-golems/compiler-toolkit/pull/29 (open; review comments 4835722393, 4835722397, 4835722401 and replies)
- PR #30: https://github.com/go-go-golems/compiler-toolkit/pull/30 (merged as 6802d13; review comment 4835871357 and reply)
- PR #28's review comments 4835325508, 4835325515, 4835325518 and replies
- CTK-030 (`ttmp/2026/12/07/CTK-030--gated-s-dashboard-…/`): `design-doc/01-the-gated-dashboard-a-read-only-http-view-of-the-scheduler.md`, `log/01-diary.md` (Steps 1-9), `tasks.md`, `various/01`-`05` (screenshots)
- CTK-029 (`ttmp/2026/12/07/CTK-029--gated-…/`): `log/07-diary-vault-report-for-pr-28.md` (Steps 3-4, the documentation pass) and `log/08-diary-pr-28-review-fixes.md` (Steps 1-7)
- The coordinator's friction log: `ttmp/2026/12/07/CTK-031--…/various/gate-friction-coordinator.md` on branch `ctk-031/experiment`
- r216, r228 and r283: `npm run gate -- status rN` against the server on uu
- Code, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit` (`ctk-030/dashboard` for #29, main for #30):
  - `tools/gate/src/dash.ts` (`dashState`, `stateAt`, `oldest`, `judgedOf`, `serveDashboard`)
  - `tools/gate/dash/index.html`, `page.js`, `model.js` (`placeLanes`, `reasons`, `requestRows`)
  - `tools/gate/src/remote.ts` (`emit`, `watch`, `coresHeld`, `enforced`, `evidence`), `src/scheduler.ts` (`lastBlock`, `JobEnd.evidence`)
  - `tools/gate/src/plan.ts`, `catalogue.ts`, `verdict.ts`, `cli.ts`
  - `tools/gate/docs/dashboard.md`, `docs/user-guide.md`, `docs/config-api.md`, `docs/cli.md`
  - `tools/gate/test/dash.test.ts`, `toy.test.ts`, `remote.test.ts`, `selfcontained.test.ts`
