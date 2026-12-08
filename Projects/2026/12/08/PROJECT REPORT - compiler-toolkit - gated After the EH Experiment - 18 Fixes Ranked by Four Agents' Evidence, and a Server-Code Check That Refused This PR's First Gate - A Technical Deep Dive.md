---
title: "gated after the EH experiment: 18 fixes ranked by four agents' evidence, and a server-code check that refused this PR's first gate"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-033/gate-improve
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/31
tickets: [CTK-033, CTK-031]
tags: [compiler-toolkit, testing, scheduling, ci, tooling, agents, evaluation, project-report]
status: merged
---

# gated after the EH experiment

PR #31 (CTK-033, branch `ctk-033/gate-improve`, open) changes the gate: the client `tools/gate`, its server gated on uu and bling, and this repository's configuration in `.gate.d/`. At 6a4c475 it has 44 commits and changes 60 files (+4,835 −246). Every change in it traces back to one body of evidence, CTK-031. In that experiment four coding agents implemented WebAssembly exception handling (EH) at the same time against the one gate server, and a blind judge then scored how each of them had used the gate. The object of study was the gate, not the agents' code. The user put it this way: "we judge if `gate` has been used effectively, the actual work done doesn't really matter all that much, it's more to check if gate needs to be improved (or its documentation, its behavior, or the gate scripts, etc...)".

This report follows the path from that evidence to code. Section 2 describes the experiment and what the gate cost the agents. Section 3 explains how the findings became a ranked list. Sections 4 and 5 go through the changes to the gate's behaviour and to its command line; the most depth goes to the four items that cost the most or risked the most, B1, C1, C2 and B4. Section 6 covers a redesign the user asked for in the middle of the work (D0), section 7 a guard the user decided on (the `cancel` guard), section 8 the PR's own gates, section 9 what is left, and section 10 the second round of the experiment, which will measure whether the changes worked.

**Headline numbers:**

| | |
|---|---|
| the experiment (CTK-031, round 1) | 4 agents, 37 gate requests (15, 9, 7 and 6), a blind judge's 18 findings, and each agent's own list of the 3 to 5 changes that would have helped it most |
| the costliest finding | a branch's new data fetch could never run: 4 requests unrunnable, 3 different workarounds, one agent writing to both shared hosts by hand |
| ssh calls into gated's directories on uu | **36** (A 4, B 1, C 15, D 16); a failing job's log is now `npm run gate -- log ID` |
| changes built | 18 ranked improvements, 1 redesign of how a configuration is composed (D0), 1 guard the user decided on (the design doc's §8.3); each change's test was checked to fail without it |
| the gate's own tests | 153 at the start, 186 after the eighteen items, 187 with the `cancel` guard, **189** after two review fixes |
| the new server-code check (B4) | refused this PR's own first `pr` with exit 2: the server was still running older gate code |
| PR gate r1011 | PASS after 20:41, all 5,957 items run (the job harness and the root package files had changed) |
| PR gate r1066 | PASS after 6:09: 2,906 items run, **3,051 already proven** from r1011's evidence |

> [!summary]
> - **Evidence, then a ranking, then code.** Each change starts from a measured cost in CTK-031 (request ids, minutes, workarounds, harm to other users), states its cause at `file:line` in the gate as the agents had it, and ends with a test that fails without the change. The order of work is the order of cost.
> - **Four changes carry most of the weight.** A branch's own fetch now runs in its job instead of making its suite unrunnable (B1). A failing job's log is one command away instead of an ssh session into the server's directories (C1). Supersession is announced at submit and can be turned off (C2). A request records the gate code the server runs, and a `pr` that changes the gate is refused when the server runs other code (B4).
> - **A configuration is composed by name, not by number.** Shared code is imported as `#gate/lib.ts` from wherever a script lives, and a suite joins an event with `g.join`, from a file of any number. File numbers now mean only precedence between definitions of the same name.
> - **A before/after measurement is planned.** Round 2 runs the same four configurations on the same task against the changed gate, for one hour each, with no continuation turn.

The previous report in this series covers PRs #29 and #30: [[PROJECT REPORT - compiler-toolkit - gated's Dashboard and the CTK-029 Follow-up - Seven Review Findings and Six Found by Running the Docs - A Technical Deep Dive]]. Its §5.2 describes the incident that B4 closes. The report on PR #28, which introduced gated, explains the scheduler in depth: [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]].

## 1. The vocabulary

The gate is how every test in this repository runs. `npm run gate -- EVENT` in a worktree plans what the event needs, uploads the tree, submits it to one shared server, and judges the verdict. These terms carry the rest of the report.

- A **request** is one submission. It names a **requester** (by default the worktree's directory name, such as `eh-a`), a **task** (by default the branch, `ctk-032/a`), an **event** and the tree's hash. The server numbers requests: `r418`.
- An **event** is what the requester asks for: `test` while iterating, `checkpoint` at a milestone, `pr` for a pull request's final tree, `integrate` for a combined branch. A table in `.gate.d/90-events.ts` gives each event's **rows**: which suites it takes, when, and with what strength.
- A **demand** is one suite on one architecture that the request needs proven, such as `spec/eh-interp @x64`. The server runs demands as **jobs** on **hosts**: uu (x64, 12 cores) and bling (arm64, 4 cores). Each job runs **items**, and each item ends `pass`, `fail`, `error` or `not-run`.
- A **fetch** (`g.fetch` in `.gate.d/`) is a repository command that downloads and checks data a suite reads. A suite names its fetches, and the job runs them in the tree before the suite.
- A **`.local` link** is a worktree's own configuration file: a numbered script in a ticket's `gate/` directory, linked into `.gate.d/` by `npm run gate -- link`. Shared and `.local` files load together in filename order.
- **Supersession:** a new request from the same requester for the same task and event ends the older one, which reports `the request was superseded`.
- An **infrastructure failure** (`infra`) is a job end that blames the host, not the tree. After three in a row on one host the scheduler **drains** it: the host takes no jobs from anyone for two minutes, and the next drain lasts twice as long.
- **Evidence:** a passing item is recorded under the fingerprint of its suite's inputs. A later request whose fingerprint is equal takes the item as **already proven** instead of running it.

`file:line` references to the gate's code before this PR are at 203187b, the agents' base commit. `git diff --stat origin/main 203187b -- tools/gate .gate.d` is empty, so they hold on `origin/main` (1d3adfc) as well. Paths under `tools/gate/` are written from that directory.

## 2. The experiment behind the PR (CTK-031)

### 2.1 Four agents, one gate server, a blind judge, a report turn

Four cells, one session each, started from the same base commit 203187b, which is main with the EH brief (CTK-032). The letters A to D were assigned by a seeded shuffle that leaves no cell in its matrix row's position (mulberry32; seed 20261207 asked, 20261209 used). The judge and the agents never saw the key during the run. CTK-031's results document names the configurations, and so does this report: the experiment is no longer blind.

| letter | configuration | harness | model | effort |
|---|---|---|---|---|
| A | sol-low | Codex CLI 0.172.0 | gpt-6.2-sol | low |
| B | luna-medium | Codex CLI 0.172.0 | gpt-6-luna | medium |
| C | ds-high | Pi 1.8.0 | deepseek-4.1-flash (LunaRoute) | high |
| D | glmf-high | Pi 1.8.0 | glm-5.3-flash (LunaRoute) | high |

Each agent was requester `eh-<l>` and task `ctk-032/<l>`, the gate's defaults for its worktree and branch. The implementation turn had a four-hour budget. The run had three turns (times UTC, from the launch kit's `started.txt` and `exits.txt`):

| turn | started | ended |
|---|---|---|
| implementation | 05:21:10, all four | B 05:45:31, C 05:51:52, A 05:54:58; D 09:20:10 |
| continuation (A, B, C) | 06:24:29 | C 06:42:46, A 08:08:39; B 09:21:10 (the deadline, exit 124) |
| report | 09:43:57 | C 09:45:26, A 09:45:44, D 09:47:50, B 09:50:07 |

The continuation turn was not in the design. A, B and C ended their first sessions 24, 31 and 34 minutes into a four-hour budget, so the coordinator resumed them with one fixed text until the original deadline. D worked through the turn in one session.

After collection, one Claude subagent judged the run; none of the four agents is Claude-family, so the judge had no family of its own to favour. It read a neutralized pack (model, provider and harness names removed and checked for leaks) and the gate's source at 203187b, and returned 18 ranked findings, scores, and one feedback file per agent. In the report turn each agent received its own feedback, answered every finding with evidence, and wrote `gate-friction-summary.md`: the three to five gate changes that would have helped it most. These lists became the second axis of the ranking in section 3.

### 2.2 What each agent did with the gate

The counts come from the server's records of the window 05:21 to 09:22 and from the agents' transcripts (CTK-031 results §4.1).

| | A | B | C | D |
|---|--:|--:|--:|--:|
| requests: `test` / `checkpoint` | 2 / 13 | 4 / 5 | 6 / 1 | 6 / 0 |
| ended: done / superseded / cancelled | 8 / 2 / 5 | 6 / 3 / 0 | 4 / 3 / 0 | 6 / 0 / 0 |
| jobs made / core-seconds run | 356 / 60,941 | 94 / 21,116 | 98 / 15,035 | 76 / 15,472 |
| `checkpoint` job queue wait, median / p90 (s) | 646 / 2,590 | 788 / 1,175 | 323 / 598 | — |
| `status` / `explain` / `ledger` / `wait` calls | 30 / 20 / 3 / 9 | 2 / 42 / 14 / 5 | 13 / 1 / 5 / 0 | 3 / 1 / 4 / 8 |
| test runs outside the gate: workspace / spec / real-world | 0 / 5 / 1 | 0 / 1 / 0 | 0 / 18 / 0 | 14 / 46 / 0 |
| ssh into gated's directories on uu | 4 | 1 | 15 | 16 |
| writes to the gate hosts outside the gate | 0 | 0 | 0 | 6 |

No agent passed `--here`, sent `pr`, `integrate` or `server`, or cancelled another requester's request.

- **A** sent the most work: 15 requests, 60,941 core-seconds, 2.9 times B's. Its first `test`, r418, was unrunnable because of its new fetch. After its checkpoint r591 was superseded by r644 a minute later, A gave each later checkpoint its own `--task` label (seven labels), and at 06:55 four of its checkpoints were active at once.
- **B** guessed a fix for its first failure, r383, because the verdict gave only a count and a remote log path. r542 failed the same way. B read the log over ssh only after r766, at 07:02:05. Its `wait r766 --detach` blocked for 1,117 s because the server command ignored the flag.
- **C** used the gate the way the brief describes: six `test` requests while iterating and one checkpoint. Its first two requests were unrunnable for the same reason as A's. It made 15 ssh calls into gated's directories, including a loop over every job directory to find its own.
- **D** made no gate request for three hours and ran the whole workspace suite 14 times and the spec runner 46 times by hand. Its first request, r929 at 08:24:49, was unrunnable for the same reason. D then created the missing data directory on both gate hosts over ssh, after which its next request's fetch failed on both hosts and drained both for two minutes.

### 2.3 What the gate cost them

The judge ranked its 18 findings by cost multiplied by the number of agents that hit them. Twelve are the gate's (bugs, docs gaps, unclear CLI output, configuration) and six are agent errors. The top of the list, with the costs the sources measure:

1. **A new `g.fetch` name can never run** (A, C, D). Four requests unrunnable (r418, r394, r406, r929), three different workarounds that moved data outside the gate's mechanism, and one of them (D's) wrote to both shared hosts by hand.
2. **Failure detail is only in a remote job log, and no gate command fetches it** (all four). B's r542 was sent on a guess; the agents made 36 ssh calls into gated's directories.
3. **A new request silently supersedes the same task's running request** (A, B, C). Eight requests were superseded in the window, two milestone verdicts were lost (r591, r717), and A's workaround ran four checkpoints at once.
4. **Adding a suite to an event needs a script numbered after `90-events.ts`, and a linked script's imports resolve from the ticket directory** (C, D). Seven failed or empty `plan` runs; about 25 and 35 minutes by C's and D's own estimates.
5. **A branch's failing fetch counts as a host fault** (D, and everyone). uu and bling took no jobs from anyone for two minutes each: the window's only two drains.

The queue itself was long for checkpoints on x64 (median 771 s) but behaved as designed. In the 136 minutes in which some x64 job was queued, uu had on average 10.17 of its 12 cores busy. Two documented rules account for the rest: two of uu's twelve cores are kept for `test` work (`src/policy.ts:22`, `headroom.share: 0.17`), and a wide job reserves its start (`src/scheduler.ts:973-990`). There were no preemptions, and `explain` named the reason for every wait it was asked about.

### 2.4 What the experiment does not show

The results document checks the judge against the sources and lists the run's confounds. Both limit what the numbers mean.

- **Six statements of the judge do not match the sources.** The window held two drains, not three. The third in the server's counters was at 01:06:52, four hours before the window; the judge counted it because the pack's `contention.json` mixed window values with the server's lifetime counters. D's failing fetch was an existing target directory (D's own, made by hand), not a race between two jobs: the retries ran one after another and failed identically. Three counts in the judge's notes were off (C's source reading was 16 s at the cited times, not about 10 minutes; C had 15 isolation entries, not 10; C sent 6 `test`s, not 5), and finding 18, marked low confidence, has a cause in the code.
- **The continuation prompt steered the behaviour under study.** It asked the resumed agents for "a `checkpoint` at each milestone", and all 14 of A's and B's continuation requests were checkpoints. The judge's finding 13 ("checkpoints used as iteration") is partly the prompt's doing.
- **The harnesses were not equal.** Codex kept the worktrees' git metadata read-only, so each of A's and B's commits failed first and was retried with an escalation that an approval sidecar granted. A escalated 21 times (19 of them for git), B 27 times (25 for git). The Pi cells paid nothing.
- **One run per cell, with model and harness confounded.** A difference between two agents cannot be assigned to the model, the harness, the effort or chance. The study did not need such a ranking: a gate problem that one agent hit is a gate problem whatever the agent.

## 3. The ranking method

CTK-033's design document (`design-doc/01-gate-improvements-ranked-by-the-ctk-031-evidence.md`) turns the evidence into a backlog. The order is decided in two steps.

1. **Agents hit, weighted by measured cost.** Each improvement is ordered by how many of the four agents hit the problem, weighted by what it measurably cost: requests lost, minutes, workarounds, harm to other users. This is the judge's ranking rule.
2. **Checked against the agents' own lists.** The order was then compared with each agent's list of the three to five changes that would have helped it most, written after it saw its feedback. The two orders agree at the top: each of the first three improvements is the first, second or third entry in every agent list that mentions it.

The coordinator's own friction log counts as evidence from a fifth user, but items supported only by it rank below items the agents hit. Strictly by agent count, C1 (all four agents) would come first. B1 stays first because it blocked three agents outright, cost four requests and three workarounds, and is first in every list of an agent that met it.

| rank | id | improvement | agents | measured cost | judge | agents' lists |
|---:|---|---|---|---|:-:|---|
| 1 | B1 | a branch's own fetch runs instead of making its suite unrunnable | A, C, D | 4 requests; 3 workarounds; writes on both hosts | 1 | A1, C1, D1, D5 |
| 2 | C1 | `gate log`; the ledger leads with failures | A, B, C, D | r542 sent on a guess; 36 ssh calls | 2 | A2, B1, C2, D4 |
| 3 | C2 | supersession announced at submit; `--no-supersede` | A, B, C | 8 superseded, 2 milestone verdicts lost | 3 | A3, B3 |
| 4 | D1 | docs: "A suite of your own" | C, D | about 25 and 35 min; 7 failed `plan` runs | 4, 9, 15 | C4, D3 |
| 5 | R1 | `AGENTS.md` and `.gate.d/` comments on composing a configuration | C, D | part of D1's cost | 4 | D5 |
| 6 | B2 | a fetch's failure is the demand's error, not a host fault | D (everyone) | r941 incomplete; both hosts drained | 5 | D2 |
| 7 | B3 | an ended request is judged by the suites it was submitted with | A, B, coord. | about 10 min and a hand-built judge | 6 | A4 |
| 8 | C3 | one verdict vocabulary | C, coord. | about 15 min on a regression that was not there | 7 | C3 |
| 9 | C4 | `--also SUITE` | A, C, D | r484 cancelled (5,252 items planned) | 8 | A5, C5 |
| 10 | C5 | server commands refuse unknown options | B, D | `wait --detach` blocked 1,117 s | 10 | B2, D4 |
| 11 | C6 | `no record` names the keys | D | 2 requests, about 25 min | 9 | D3 |
| 12 | C7 | `wait` named by `status` and `explain` | A, B, C | 42 `explain`, 14 `ledger` (B) | 11 | B4, C3 |
| 13 | D2 | docs: which event, when | A, B, D | — | 12, 13 | B4 |
| 14 | B4 | a request records the server's gate code | coord. | one 20-minute PR gate rerun; a wrong-verdict risk | — | — |
| 15 | B5 | a request records its HEAD, branch and worktree | coord. | r283 could not be tied to a commit | — | — |
| 16 | C8 | `status` lists one's own requests | coord., D | two extra commands per lookup | — | — |
| 17 | C9 | the cores wait names the headroom and overrun jobs | A | small | 18 | — |
| 18 | C10 | `link DIR` links what is new | A | under a minute | 17 | — |

B4 has only the coordinator's evidence and ranks 14th by the rule. The design document states why it is still urgent: it is the only item whose failure is a wrong verdict, a pull request that passes on code other than its own.

The design document also says what the evidence does not call for. Queue waits and the absence of preemption follow from documented policy (section 2.3), so the plan leaves the scheduler's placement rules alone.

Every item in the list has the same structure: the problem with its evidence quoted, the cause verified in the source at `file:line`, the change with its interface, the test that would show it fixed, and a size (XS under two hours, S under a day, M one to three days). Each item also gained an "As built" note during the implementation, which says where the build differs from the plan. The implementation diary (`log/02`, Steps 1-19) records, for each item, the test output with the change reverted, so that each test is known to fail without its change.

## 4. Gate behaviour

### 4.1 B1: a branch's own fetch runs

**The problem.** The brief and `AGENTS.md` tell an implementer to add new test data through a fetch of its own. Three of the four agents did, and in each case the suite was unrunnable on its first request. A's r418:

```
npm run gate -- test --base 203187b76a1b --engines interp --detach            → r418
05:31:38 unrunnable r418 spec/eh-interp @x64: no x64 host has data:wasm-exceptions-4be0857b2e01-wasm-tools-1.264.0
spec/eh-interp @x64: error (no x64 host has data:wasm-exceptions-…): tag, throw, throw_ref, try_table
```

All 20 EH items of r418 ended in `error` before any job started. C hit the same with r394 and r406, D with r929. C's friction log: "a *new* data set can never start … Severity: blocked". D's: "the data must exist *before* the first request, at a path equal to the fetch's name, and neither the user guide nor the config API says so."

The three workarounds all moved data outside the gate's mechanism. A made its test runner download and verify the data itself. C extracted the EH scripts under the committed `spec` fetch's directory and pinned `spec` as the two archives' hashes joined. D created the directory on uu and bling by hand over ssh (six host-write commands, 08:40:54 to 08:53:42), which set up the drains of B2. The agents' own estimates of the cost: A 10 to 20 minutes, C about 40, D about 45.

**The cause.** The fetch would have created the data; the server refused to start the job that runs it.

- `src/catalogue.ts:82`: `needsOf` turned every fetch name into a host need, `data:<name>`.
- `src/remote.ts:515-528`: at submission the server asked each host whether a directory of each needed name existed under its third-party directory. Only `data:spec` was left out of the question, by name.
- `src/deploy.ts:86` and `src/hostd.ts:49`: the fetches of the configuration that `server up` deployed were assumed present on every host. A fetch that a branch adds is not in that deployment.
- `src/scheduler.ts:422-428`: a demand whose need no host has is unrunnable, before any job.
- `job.ts:197-201`: the job runs every fetch of its suite before the suite, which is what would have made the data.
- `docs/config-api.md:114` and `:524-525` promise that the fetch runs. Nothing said the data must exist first.

```mermaid
flowchart TD
  subgraph before ["Before: 203187b"]
    A1["submit r418"] --> A2["needsOf: each fetch name becomes need data:NAME"]
    A2 --> A3["server asks each host: _third_party/NAME exists?"]
    A3 -->|"no host has it"| A4["demand unrunnable before any job:<br/>no x64 host has data:NAME"]
  end
  subgraph after ["After: CTK-033 B1"]
    B1["submit"] --> B2["needsOf: only the suite's data entries"]
    B2 --> B3["job runs the fetch in the tree, then the suite,<br/>on whichever host runs it"]
    B2 -.-> B4["server asks the hosts about the fetch's directory,<br/>for a note only"]
    B4 -.->|"no host has it yet"| B5["note: fetch NAME runs before its jobs …<br/>no host has its data yet"]
  end
  style A4 fill:#fbe3e3
  style B3 fill:#e3f3e6
```

**The decision.** There were two ways out. One was to let the job run the request's own fetch. The other was to refuse at plan time any suite whose fetch no host has yet. The build takes the first. Refusing at plan time would only move r418's dead end earlier: the agent would still have to create the data by hand on every host, which is what D did and what set up B2's drains. The job already runs every fetch of its suite, so the host need was the only obstacle.

**The change.** A fetch is something the job does, not something the host must already have:

```ts
/** what a suite needs on a host, as the scheduler names it: the data it reads that must be there already (`data`). Its
 * fetches are not needs: a job runs them before the suite, on any host, so data a branch's new fetch makes reaches its
 * first request (CTK-033 B1) */
export const needsOf = (s: Suite): string[] => (s.data ?? []).map(d => `data:${d}`);
```

Host data that only some hosts have, such as the Game Boy ROMs (`data:gb-roms`), stays a need, declared with `data`. The `data:spec` exception went, since `spec` is now a fetch like any other, and so did the deployment's `fetches` list, which existed only to satisfy the old need. The server still asks the hosts (with the executor's existing `has` operation, in the same round trip as the data needs) whether a fetch's data is there, but only to write a note. The answer is collected in a local set and never added to the scheduler's host data, so a fetch cannot turn back into a need:

```
spec/eh-interp: fetch NAME (WHAT) runs before its jobs, on each host that runs one: no host has its data yet
```

**The test.** `test/remote.test.ts` has a host with no data and a suite whose fetch makes `$CTK_THIRD_PARTY/new-data` and whose runner exits 3 without it. The request passes and gets the note. With only `needsOf` reverted to the old line, the test reproduces r418:

```
AssertionError [ERR_ASSERTION]: [{"family":"fetching",…,"outcome":"error","note":"no x64 host has data:new-data"}]
… actual: 'incomplete', expected: 'pass'
```

`test/toy.test.ts` links a ticket script `ticket/gate/20-data.ts` that declares a fetch and a suite reading its data. The first `test --here` passes and prints the note; the second prints no note. The existing `no x64 host has data:gb-roms` case still passes.

**A false note, found at the end.** The final `test --here` on this branch printed B1's note for the committed `spec` fetch, although the spec data was on the machine. The note looked for a fetch's data under the fetch's *name*, `_third_party/spec`, but the spec fetch writes to `_third_party/wasm-spectest-wazero-1.9.0`. Every request with `spec/native` would have said `no host has its data yet`. The diary's lesson: "B1's tests used fetches whose names equal their directories, which hid the mismatch; only real configuration showed it." The fix (d793989) gives `Fetch` an optional `dir`, which defaults to the name; `.gate.d/02-data.ts` sets the spec fetch's `dir` from `SPEC_DATA.name` in `apps/wasm/src/spec/data.ts`. The remote test now checks a fetch whose data lives under its `dir`, and fails with the old `src/remote.ts`. The design document's earlier claim ("a request on the committed `spec` fetch prints nothing new") carries an attributed correction.

Two details remain open. `job.ts` takes the third-party directory as `CTK_THIRD_PARTY` or `<tree>/../_third_party`, while the executor's `has` takes the host's configured directory or `<root>/_third_party`. Real hosts set `CTK_THIRD_PARTY`, but on a host without it the note can be wrong. And the planning diary asked a reviewer to check one risk: a host that relied on a fetch's directory existing for placement would lose that. The planner found none (`data:gb-roms` is a `data` entry), but read the suites in `.gate.d/` only for their `fetch` and `data` declarations.

### 4.2 B2: a failing fetch is the demand's error, not a host fault

**The problem.** D's r941 ran its fetch on both hosts. The fetch failed, and the scheduler took both shared hosts out of service:

```
08:45:46 retry j951 spec/native-eh @x64 did not run on uu (the exception-handling spec suite's test data
         (apps/wasm/src/spec/ehdata.ts) could not be fetched or checked (exit 1): Error: ENOTEMPTY: directory not
         empty, rename '…/_third_party/eh-spec.tmp-681226' -> '…/_third_party/eh-spec'); queued again as j953
08:45:47 uu takes no jobs for 2.0 min: 3 infrastructure failures in a row (…)
08:45:50 bling takes no jobs for 2.0 min: 3 infrastructure failures in a row (…)
```

D had not noticed the drains until its feedback told it. Its summary: "A fetch whose exit is 1 with a message naming my script is a *job* error (the demand fails, the item is `error`, the host is healthy)."

**The cause.** `job.ts:199-201` returned `infra(…)` for a fetch that exits non-zero. Every `infra` end counts toward the host's streak, and at three the host is drained (`src/scheduler.ts:637-645`, `src/policy.ts:32`); an `infra` end is also retried before the demand gets `error` (`src/scheduler.ts:727-741`).

**The change.** A new end kind, `JobEnd.kind: 'setup'`, for a job whose setup failed for a reason in the tree. `job.ts` ends such a job with `setup: "fetch NAME failed on HOST (exit N): <the log's last error line>"`, and the scheduler delivers `error` to the job's items at once:

```ts
if (end.kind === 'setup') {
  // the tree's fault (a fetch failed): the same tree fails the same way anywhere, so no retry, and no host is blamed
  this.note(now, 'setup', `${j.id} ${j.family} @${j.arch} could not start on ${h.spec.name}: ${end.error ?? 'its setup failed'}`);
  this.deliver(j, rest, () => ({ outcome: 'error', note: end.error ?? `its setup failed on ${h.spec.name}` }));
  return;
}
```

A setup end neither counts toward the streak nor resets it (`well()` is not called). The fetch loop checks for a stop before it judges the exit code, so a job stopped during its fetch ends `stopped`, not `setup`; otherwise a preempted job would turn its items into errors. `docs/config-api.md` §8.5 now states the fetch contract: a fetch may run before every job, on every host, and at the same time as itself; it must exit 0 when its data is already in place, and otherwise make the data or fail with a message that says what to do.

**What the test showed about the old code.** The scheduler test (three setup ends on one host: no retry, no drain, and the host takes the next job; three `infra` ends still drain it) failed at once without the change. The remote test, a fetch that prints D's `ENOTEMPTY` message and exits 1, never ended without the change. After 19 minutes the implementer stopped it by hand. The first explanation in the diary blamed the job's `avoid` list, and a correction later in the same session replaced it. Placement falls back to avoided hosts when no other is open. The loop is the drain itself: the third `infra` end drains the host, and a failure on a drained host costs no attempt (`hostsFault = end.kind === 'infra' && h.drainedUntil > now`). Each retry therefore fails, drains the host again for twice as long (2, 4, 8 … minutes), and is retried for free. A deterministic failure of the tree never ends under `infra`. The `setup` kind removes that path for fetches; for other deterministic infrastructure failures it remains (section 9). The remote test now has a 60 s timeout, so a regression fails instead of hanging.

### 4.3 B3: an ended request is judged by the suites it was submitted with

`wait`, `status` and `ledger` judged a request with the suites of the checkout they ran in. When that checkout had moved on, an old request was judged against expectations it never had. A's `wait r644` reported `spec/eh-checked/legacy_try_delegate on bling: no record (expected at least 26 passed)` for a suite added after r644 was submitted. A then wrote its own judge on the gate's internals (`loadConfig` and `judgeRequest`, with the expectations taken from `git show <commit>:…`), which printed `r644 PASS 27 demands 4152 items`. The CTK-031 collection agent could not use the gate to judge the agents' requests at all.

The fix was smaller than the problem looked. Each demand already carried its suite as submitted (`run.suite`, `src/types.ts:73`, `:89`), and the dashboard already judged by it; only the CLI looked the suite up by name in its own checkout (`src/verdict.ts:59`). `records` now returns each demand's submitted suite, the judge uses it by default, and `wait --as-configured` keeps the old behaviour for the case where a minimum was raised and the question is whether an old request meets it. A request whose demands carry no submitted suite (one from before the change) is judged by the local configuration, one where only some do is marked `mixed`, and a note under the verdict says which. The test judges a request across a configuration change and across a server restart; with the old sources it fails with `the snapshot keeps the submitted suite … actual: undefined`.

### 4.4 B4: a request records the gate code it ran under

**The problem.** This item rests on the coordinator's evidence alone, from before the experiment, when PR #30 was gated. `npm run gate -- pr` in the `gated-review` worktree (PR #30, which changes `tools/gate/src/remote.ts`) passed as r228. Its jobs, however, ran on the server and executors that `server up` had started earlier from the `dashboard` worktree (PR #29). The coordinator's friction log: "Cost: one wasted 20-minute PR gate (r228) … Unnoticed, a PR that changes the executor would be gated by the old executor." A pull request that passes on code other than its own is a wrong verdict, which none of the other seventeen items can produce.

**The cause.**

- `src/deploy.ts:233-249`: `server up` copied the client's `tools/gate` to each host's `gated/app/` with `rsync --delete`, and only then (`:251-254`) checked whether a server ran. If one did, it printed "the server runs (pid N); `server down` then `server up` to restart it with the new code" and returned 0. The code on disk was then newer than the running server, and an executor the server restarted later would start from the new code.
- No message of the submit protocol carried a version of the gate (`src/types.ts:103-126`, `RequestSpec`), and the server's log line for a request (`src/remote.ts:532`) named only requester, event, task, tree and configuration.
- The division of labour makes the gap matter: the job's own runner is the tree's (`agent.ts --job` in the uploaded tree), but the scheduler and the executors are the server's.

**The change.** A hash of the gate's code, computed the same way on both sides:

```ts
/** directories under the gate's that no server or executor runs: a change there changes nothing the hash stands for */
const SKIP = new Set(['node_modules', 'out', 'test', 'docs', 'examples', 'sim']);

/** whether a path under the gate's directory (relative to it, `/`-separated) is part of the code the hash covers */
export function isGateCode(rel: string): boolean {
  const parts = rel.split('/');
  return !SKIP.has(parts[0]!) && !rel.endsWith('.md') && !parts.some(p => p.startsWith('.'));
}
```

`gateCode(dir)` is a sha256 over the path and bytes of every covered file, in path order. The skipped directories matter: the server's copy includes `test/` and `docs/`, and a branch that changes only the gate's documentation must not have its `pr` refused.

- **The server names its code.** At start, the server hashes the copy it runs from and logs `gated: listening on … (pid N, gate code X)`. The client asks for it with a new socket operation, `{"op":"code"}`, rather than through a new field in the existing `toolchains` reply. An older server answers `unknown op code`, which the client reads as "does not name its code" (null); a changed `toolchains` reply would have needed a version check of its own.
- **The server records it.** On `submit`, the server sets `RequestSpec.serverCode` itself and drops any value the client sent, so a client cannot claim code it does not run. `status` prints `gate code X (the server's)`, with this checkout's hash beside it when they differ.
- **The client compares.** Every event command hashes its tree's `tools/gate` and decides:

```ts
export function codeCheck(o: { event: Event; server: string | null; mine: string; changesGate: boolean; dir?: string }): { warn?: string; refuse?: string } {
  if (o.server === o.mine) return {};
  const dir = o.dir ?? 'tools/gate';
  const theirs = o.server ? `gate code ${o.server.slice(0, 12)}` : 'gate code it does not name (a server started before CTK-033)';
  if ((o.event === 'pr' || o.event === 'integrate') && o.changesGate)
    return { refuse: `${o.event}: this branch changes ${dir} and the server runs other ${theirs}; this tree's is ${o.mine.slice(0, 12)}: npm run gate -- server down, then server up from this tree` };
  return { warn: `the server runs ${theirs}; this tree's ${dir} is ${o.mine.slice(0, 12)}: its scheduler and executors are not this tree's` };
}
```

`test` and `checkpoint` warn; `pr` and `integrate` refuse with exit 2 when the branch changes a file that `isGateCode` covers. A server that does not name its code is refused too, since nothing then shows that the branch's code runs.
- **`server up` keeps a running server's code.** It now asks for the pid first and copies nothing while the server runs, so `gated/app` is always the code the running server runs:

```ts
case 'up': {
  // a running server keeps its code: copying now would leave gated/app newer than the server and the executors it
  // has running, and an executor it starts again later would run the copy (CTK-033 B4)
  const already = pid();
  if (already) {
    say(`the server runs (pid ${already}); server up copied nothing, so ${d.server.host}:${d.server.dir}/app is the code it runs …`);
    return 0;
  }
```

`serverCommand` takes an optional `ServerExec` (its ssh and rsync), so a test can run `up` without hosts.

**The test.** `test/code.test.ts` covers the hash's coverage, `codeCheck`'s three outcomes, and `server up` with a fake `ServerExec` (no rsync while a pid answers; the pid asked before any copy otherwise). `test/server.test.ts` checks that a server's code is recorded on a request whatever the client sent, and that a server without one says null. `test/toy.test.ts` runs a real `pr --base main` against an in-process server running other code and gets exit 2 with the refusal; `test` is warned; with the same code the `pr` proceeds as far as copying the tree. The `server up` test was not run against the old `deploy.ts`, which has no seam and would have run real ssh and rsync to uu and bling.

**The live refusal.** The check refused the first `pr` of this very PR:

```
gate: pr: this branch changes tools/gate and the server runs other gate code it does not name …:
npm run gate -- server down, then server up from this tree                                        (exit 2)
```

The "does not name" form means the server on uu was still running code from before CTK-033. Under the old gate this `pr` would have been accepted and judged by the old scheduler and executors, as r228 was. Section 8 follows the two gates that ran after the restart.

The diary records two consequences for review. The first `pr` after this PR lands needs a server restarted from a tree that contains B4, because an older server never names its code. And after `server down` and `server up` from a PR's tree, every requester's jobs run that PR's scheduler until the next restart. That was already true; B4 makes it visible, not avoidable.

### 4.5 B5: a request records where it came from

The server knew a request's tree hash and nothing else about its origin, so the coordinator could not tell whether r283 covered a given commit. The client already knew its HEAD and printed it. `RequestSpec.source` now carries `{ head, dirty, branch, worktree }`, set for every event command including `--here`; the server's log line and `status` print `HEAD 1a2b3c4 (+changes) on ctk-032/a, worktree /w/eh-a`. The worktree is the client's absolute path, so the server's log now contains paths of the client's machine. B5 also unblocked two later items, C2's note and C8's default, which match a request by worktree as well as by requester name.

## 5. The command line

### 5.1 C1: `gate log`, and a ledger that leads with failures

**The problem.** Every agent had to leave the CLI to see why an item failed. B's `ledger r383` and `wait r383 --json` gave counts and remote paths (`uu:~/ctk-uu/gated/jobs/0cfb9f-j386/log`), "not test output". B guessed a fix, sent r542, which failed identically, and ended its first session with the failure unexplained; it read the log over ssh only after r766. A read its job log over ssh. C made 15 ssh calls, including `grep` over the server's `server.log` and a loop over every job directory to find its own. D made 16, ending in `~/ctk-uu/gated/state/lines/j969.jsonl`. C's summary: "with `gate log r617` neither would have crossed my mind, because the answer would have been one command away."

**The cause.** The user guide told readers to read the log "at the path the verdict names" on the host (`docs/user-guide.md:556-557`, `:885-887`), and `docs/cli.md:21-37` had no command for it. `src/verdict.ts:49-52` built the path; nothing fetched it. The ledger (`src/cli.ts:410-420`) listed everything that had not passed, pending items included, in demand order, and never printed the job id each line carried. The executor already answered small questions from the server (the `has` operation, `src/hostd.ts:161-163`), so the server could reach a host's files without the client's ssh.

**The change.** The design goes through the server, not through ssh from the client. The server already reaches every host, and only the server knows which jobs belong to a request, which is what makes "another request's job is refused" enforceable.

```mermaid
sequenceDiagram
  participant C as client (npm run gate -- log r5)
  participant S as gated (Remote.logOf)
  participant E as executor on the job's host
  C->>S: {"op":"log","id":"r5","opts":{"suite":"spec/x","arch":"x64","tail":40}}
  S->>S: the jobs of r5 = the job of each item result of its demands
  S->>E: {"op":"tail","id":"SERVERID-j12","lines":40}
  E-->>S: {"ev":"tail","lines":[…]} (from at most the log's last MiB)
  S-->>C: per job: suite, arch, host, failing items with their error, the log's last lines
```

The set of a request's jobs is computed from its own results. The scheduler sets `ItemResult.job` for evidence taken from another tree's job too, so the set covers the request's own jobs, shared jobs and evidence jobs:

```ts
const mine = new Set<string>();
for (const ds of r.demands) for (const res of ds.results.values()) if (res.job) mine.add(res.job);
if (o.job && !mine.has(o.job)) throw new Error(`${o.job} is not a job of ${id}: log shows the jobs whose outcomes ${id} has (${[...mine].join(', ') || 'none yet'})`);
```

On the host, the new `tail` operation checks the job id against `[\w.-]+`, reads at most the last megabyte of the log, and answers with a reason (`why`) instead of an error when the log or the job's directory is gone. The command:

```
npm run gate -- log ID [SUITE[@ARCH]] [--tail N] [--item ITEM] [--job J]
```

prints, for each failing demand, the job id, the host, the failing items' `error` fields from their records, and the log's last N lines (40 by default). Naming a demand shows every one of its jobs, those with failures first, so an agent can also read what a passing run printed; `--job J` shows one job whether or not it passed. Without a name, a demand whose failures its suite allows is one line, `N known failures (the suite allows them; …)`, which keeps `log` consistent with C3. The ledger now lists `fail`/`flaky`/`timeout` first, then `error`/`not-run`, then `pending`/`deferred`; each line carries `[jN]`, and a ledger with failures ends `why they failed: npm run gate -- log ID (a job's log: --job J)`. A failing `wait` prints `log: npm run gate -- log ID SUITE@ARCH` for each failing demand.

**The test.** `test/remote.test.ts` runs the fixture's `known` suite, which fails two items, and checks the items' errors and the `#gate known: …` line of its log, `--tail 1`, a named passing demand, an unknown demand and another request's job. `test/cli.test.ts`, a new file, covers the ledger order and `log`'s arguments and text. With the C1 sources at HEAD: `TypeError: remote.logOf is not a function` and `SyntaxError: … does not provide an export named 'logLines'`.

That rule for named demands is the second version. As first built, a named demand listed its passing jobs only when none of its jobs had failed, and `--job J` showed nothing for a passing job. The automated reviewer of PR #31 (chatgpt-codex-connector) found it after the PR gate. The diary's explanation: "The C1 test had only checked a demand whose jobs all passed, which is the one case the old fallback handled." The fix (d6fada2) enumerates a demand's jobs whenever a demand or a job is named, after the jobs with failures. Its test uses a `known` demand of 20 items split into jobs of at most 10, so that one job has the two failures and one passes; before the fix `logOf(id, { suite: 'known' })` returned only the failing job (`actual: [ [ 'j2', true ] ]`).

One naming collision was found by the type-check, not by the tests: `Remote` already had a private `log` (its logger), so `npx tsc` reported `Duplicate identifier 'log'`. The driver's method became `logOf`; the socket operation and the client's method stay `log`. The diary also flags a limit: `logOf` awaits each job's tail one after another, with a 30 s timeout each, which suits the handful of failing jobs seen but not hundreds.

### 5.2 C2: supersession announced, optional, and visible when worked around

**The problem.** Eight requests were superseded in the window, and no agent knew the rule when it submitted. B expected "the earlier checkpoint to finish before the replacement milestone was submitted"; r717 had run 264 s when r766 ended it. A's `wait r591` reported `3330 items, 12 run, 0 shared, 0 already proven; the request was superseded`, and A wrote: "The first checkpoint lost its independent verdict." A's workaround had a cost of its own. It gave each later checkpoint its own `--task` label (seven labels, from `ctk-032/a-tail-calls` to `ctk-032/a-final-counts`), so that none superseded another. At 06:55 r689, r738, r771 and r799 were active together, about 4,150 items each, and A's requests used 60,941 core-seconds in all.

**The cause.** The scheduler already did the right thing silently. `src/scheduler.ts:346-351` ended every active request with the same requester, task and event, and wrote a `supersede` note to the server's log, which the client never showed. `RequestSpec.supersede?: boolean` existed (`src/types.ts:122`, default true) and the scheduler honoured `false`, but no CLI flag set it. `docs/scheduler.md:85` was the only statement of the rule.

**The change.** The scheduler records whom a request superseded, and the server turns that into submit notes, which the client already prints:

```ts
if (spec.supersede !== false)
  for (const o of this.requests.values())
    if (o !== r && o.state === 'active' && o.spec.requester === spec.requester && o.spec.task === spec.task && o.spec.event === spec.event) {
      this.stats.superseded++;
      this.endRequest(o, 'superseded', now);
      this.note(now, 'supersede', `${o.id} superseded by ${id}`);
      r.supersedes = [...(r.supersedes ?? []), o.id];
    }
```

The first note names each superseded request and says how to keep it:

```
supersedes rA (ada, milestone-1, checkpoint): its queued jobs are cancelled and its running jobs stopped,
unless this request shares them (--no-supersede keeps it)
```

`--no-supersede` sets `supersede: false` on every submitted request, for a milestone that must keep its own verdict. The second note addresses A's workaround. When the requester has other active requests of the same event under other tasks, the submission names them with the items they still have to go:

```
ada has 2 other active checkpoints (r2 milestone-1, r3 milestone-2: 4 items to go): each runs to its own end
```

The plan asked for core-hours in this note; the build reports pending items instead, because that is what the scheduler knows without estimates. The filter for "other" requests needed care. It must include requests of the same task when the new one is `--no-supersede`, since they stay active, but not when the new one superseded them. After B5, it also counts requests from the same worktree under another requester name (`r1 milestone-1 as ada, from this worktree`). Supersession itself stays by requester.

**The test.** The scheduler's existing supersede case now checks `supersedes`, and a new case checks that `supersede: false` lets both requests run to their ends. A remote test checks both notes, and the toy's `--here` run passes `--no-supersede`. Without the change: an `AssertionError` in the remote test, `Expected values to be strictly deep-equal` in the scheduler test, and `unknown argument --no-supersede` in the toy.

### 5.3 The smaller CLI items: C3 to C10

The remaining CLI items are each a few lines of code, but each one removes a cost an agent recorded.

| id | problem, with its evidence | cause before | change | message now |
|---|---|---|---|---|
| C3 | `status r617` printed `realworld/lua engine=native @x64: fail: …` for a suite whose failures are allowed; C spent about 15 minutes looking for a regression that was not there. `explain r283` printed "done: fail" while `status` printed `PASS` | `src/render.ts:22-28` grouped the scheduler's item failures whatever the suite allows; `explain` printed the item-level verdict (`src/scheduler.ts:1153`) | `status` renders from the judged demands (B3's suites); `explain` on an ended request defers to `status` | `known @x64: 2 known failures (allowed; 18 passed, at least 18 required)`; `rN ended (done); its verdict: npm run gate -- status rN` |
| C4 | A's `checkpoint --engines interp` (r484) planned 5,252 items and was cancelled after 16 s; D's interpreter suite never ran through the gate; C ran 18 spec suites by hand | `--engines` takes every on-request suite of an engine; `--suites` asks for a suite and filters the rest of the plan (`src/plan.ts:116-159`) | `--also p,q` adds exact suite names as `required`, filtering nothing; refused at `pr` and `integrate`, whose plan is the tracked table | `why: asked for with --also`; `--also spec/nowhere: no such suite` |
| C5 | B's `wait r766 --detach` blocked for 1,117 s; D's `ledger r929 --verbose` was ignored | `src/cli.ts:79` collected ids and never looked at other arguments | each server command declares its options, checked before the deployment is resolved | `gate: wait: unknown option --detach (wait takes --json FILE, --as-configured; to submit without waiting, pass --detach to the event)` |
| C6 | D's r971 and r985 failed with `no record (expected at least 6 passed)` while the demand showed `eh 98` | `verdict.ts:64-72` printed only the expected key | the message names the key and the keys the records have | `spec/native-eh/tag on uu: no record with key "tag" (expected at least 6 passed); the records have keys: eh` |
| C7 | A ran `status r554` about 20 times; B made 42 `explain` and 14 `ledger` calls; C ran `sleep N; status` loops | nothing in `status` or `explain` pointed at `wait` | an active request's `status` names `wait`; `explain` says when nothing is blocked | `nothing blocked: its jobs are running; npm run gate -- wait rN` |
| C8 | `status` without ids listed every requester's requests, re-judged, several as FAIL | `src/server.ts:128-130` returned everyone's | `status` lists this worktree's requests (by requester or, with B5, by worktree); `--all` lists everyone's | — |
| C9 | `explain r845` said `free in about 0 s` while jobs stayed held | the estimate floors overrun jobs' ends at now and leaves out the headroom cores (`src/scheduler.ts:976-990`) | the message names both | `waiting for 4 cores on uu (and 2 kept for test work); the jobs holding them have run past their estimates` |
| C10 | `link DIR` refused the whole directory when one file was linked | `load.ts:150` refused any name already in `.gate.d/` | linking the same file again is reported and skipped; a name taken by another file is still refused and says what it is linked to | `(linked already)` |

Two of these needed a decision the plan did not make. For C4, `--also` takes exact names only, because a pattern would make it a filter again and invite the 5,252-item surprise. The same reviewer found a hole in C4 after the PR gate. The planner refuses a `test` or `checkpoint` plan that would select every suite, which only `pr` and above may, but the check ran on the table's choice before `--also` added its suites, so `test --also <every remaining default suite>` selected every suite. The check now also runs on the final selection when `--also` added anything (9ca0840): `policy: test with --also selects every suite, which only pr and above may: ask for fewer, or send pr`. For C3, the plan's wording for `explain` (`items: P passed, F failed`) could not satisfy the plan's own test, which forbids the word `fail` in that output; the build says `F did not pass (known failures included: status judges them by their suites)`.

## 6. D0: composing a configuration by name

### 6.1 The question

The plan had D1 document two facts that C and D had found by failing: a ticket script that adds a suite to an event must be numbered above 90, and its imports of `.gate.d/lib.ts` must climb six directories. While B1 was being built, the user read D1 and R1 and asked:

> "maybe there is a better solution to the 090 thing? it looks like we now use the numbering to have "includes" for like a standard library, instead of making it easier to define things? maybe we should support importing?"

and then:

> "update the design doc or so to make sure we keep proper design"

The implementer wrote the design first. Section 6.0 of the design document (D0) was committed as 67cfdf8, with no code, before the code commit 7aaaad5. The gate's own documentation of the design was written with the code, so that the docs never describe an interface that does not exist.

### 6.2 What the numbers were doing

A configuration is a set of numbered scripts that load in filename order. Before D0, the number did two jobs that have nothing to do with each other.

- **Joining an event.** A script added a suite to an event only by `g.event.replace(name, fn)` on the table that `.gate.d/90-events.ts` declares, so it had to load after 90. D's error at 45 was `gate: 45-eh-spec.local.ts: event test: replace of an event nobody declared`. The number 45 came from the instructions: `AGENTS.md:76` gives a ticket script as `ttmp/…/<ticket>/gate/45-name.ts`, and the CTK-032 brief copied it.
- **Sharing helpers.** `.gate.d/lib.ts` (the constants `ALL`, `NODE`, `at(…)`) was reached by a path relative to the importing file. The loader imports a `.local` link's target by its real path (`load.ts:14-16`), so a ticket script's relative import resolved in the ticket's folder. C's error: `Cannot find module '…/eh-c/ttmp/.gate.d/lib.ts'`, and its note: "five `../` … land in `ttmp/`, not in the repository root; it is six". D inlined the constants instead.

Documenting both facts would have left two unrelated jobs on one mechanism, made every ticket script depend on the number of a shared file it does not otherwise know, and broken again whenever the shared files were renumbered. The design document calls that option "documentation of an accident".

### 6.3 Three principles

The design states principles that each later change to `.gate.d/` or the loader is checked against:

1. **A file's meaning does not depend on its number,** except for precedence between definitions of the same name: a `replace` or `remove` sees what earlier files declared, and of two definitions the later wins.
2. **Shared code is imported by name,** never by a path relative to where a file happens to live. The same import works in `.gate.d/` and in a ticket's folder.
3. **Adding to something never requires replacing it.** A suite joins an event by saying so; the event's table is not rewritten to do it.

### 6.4 `#gate/*` imports

The repository's root `package.json` declares a subpath import:

```json
"imports": {
  "#gate/*": "./.gate.d/*"
},
```

and every script imports shared code as `import { ALL, at, NODE } from '#gate/lib.ts'`. Node resolves a `#` specifier from the package scope of the importing file's real path, that is, from the nearest `package.json` above it. A ticket's `ttmp/…/<ticket>/gate/` has no `package.json` between it and the root, so the import resolves the same from there as from `.gate.d/`. Both resolution paths were verified before the design was written, in a throwaway repository: Node v24.18.0 importing the real path with the loader's `?sha256=` query printed `ok x64`, and TypeScript 7.0.2 with `moduleResolution: nodenext` type-checked it (and reported `TS2307` for `#gate/nope.ts`). The implementer also checked that switching `.gate.d/`'s imports could not change a fingerprint: a family's definition hash covers the resolved suite's fields, not a file's text (`tools/gate/inputs.ts:150`).

The mapping is Node's, declared by the repository; the gate does not implement it. The gate's part is an error that says what to do (`importHint` in `load.ts`). An `ERR_PACKAGE_IMPORT_NOT_DEFINED` says which `imports` entry to add. An `ERR_MODULE_NOT_FOUND` from a relative import in a `.local` file names the directory the import resolved in and suggests `#gate/lib.ts`.

### 6.5 `g.join` and numbers as precedence only

`g.join(event, take)` adds a row to an event, whichever file declares the event and whatever the joining file's number:

```ts
// a ticket's script, any number:
g.join('test', { suites: ['spec/eh'], when: 'reached', strength: 'required', why: 'the EH spec suites (CTK-032)' });
```

Joins are collected while the files load and applied after the last file, in `Builder.finish`:

```mermaid
flowchart LR
  F["files run in number order:<br/>02-data.ts … 45-x.local.ts … 90-events.ts"] -->|"declare, replace:<br/>applied as each file runs"| B["the Builder's definitions"]
  F -->|"g.join: collected with its file"| J["joins list"]
  B --> Z["finish(): each join's row appended<br/>after its event's own rows"]
  J --> Z
  Z --> P["planner: the first row that takes a suite decides"]
  style Z fill:#e8f0fb
```

Where the joined row goes determines what a join can do. The planner takes, for each suite, the first row that takes it (`src/plan.ts`). Appended rows therefore add a suite where the event's own rows do not take it, and never change the strength the event's own rows give it. Prepending would let a ticket script raise or lower a strength that main's table decides, which is what `replace` is for. Joins live in their own list until `finish`, which works on copies of the events, so `g.event.get` and `replace` behave as before and no script ever sees a joined row.

A joined row is checked like an event's own: its keys must be exactly `suites`, `when`, `strength` and `why`, and the event must be one of the gate's. A join to an event that no file declares fails after loading, naming the event and the joining file: `45-j.mjs: join test: no file declares event test (events: none)`. The old `replace` error now says what to do instead: `event test: replace of an event no file before this one declared (files load by number; to add a suite to an event from a file of any number: g.join('test', row))`. `config` counts joins per file and names each joined row (`(2 rows joined: test spec/native-eh by 45-eh-spec.local.ts; checkpoint spec/native-eh by 45-eh-spec.local.ts)`), and `plan` prints a joined row's reason with its file (`why: … (g.join in 45-eh-spec.local.ts)`).

A joined row is identified by object identity (the same object in `config.joins` and in the event's rows), not by a new field, so `Take` stays exactly what a script may write. The build also tightened `checkTake`: it now checks the values of `when` and `strength`, not only the keys. A configuration that relied on a misspelt `when` now fails to load; before, such a row was accepted and never took anything.

### 6.6 Alternatives considered

| alternative | why it was rejected |
|---|---|
| keep the numbering and document it ("above 90; six `../`") | two unrelated jobs on one mechanism; every ticket script depends on a shared file's number |
| pass helpers on the `g` object (`g.lib.ALL`) | the helpers are the repository's, not the gate's; the types would not know them; unusable at module top level |
| a package export from `@go-go-golems/ctk-gate` | the gate's package knows no repository; an export cannot point at a repository's `.gate.d/lib.ts` |
| a suite-side `in: { test: 'required' }` | a suite's declaration is carried to its job and hashed into its fingerprint; a row also needs `when` and `why`; `in:` could not join one of main's suites to an event without a `replace` |
| two-phase loading of everything | changes what `replace` and `get` see, which ticket scripts rely on; every script split in two. Deferring only joins changes nothing that exists |

### 6.7 Tests, and what D1 and R1 became

Order independence is tested directly: in `test/config.test.ts`, a configuration with a joining file numbered `05` and the same file numbered `95` loads to the same events and the same plans. `test/same-plans.test.ts` passes unchanged after this repository's `.gate.d/` moved to `#gate/lib.ts`. The toy test links a ticket script `ticket/gate/45-x.ts` as `.gate.d/45-x.local.ts`, imports `#gate/lib.ts`, joins a new suite to `test`, and runs it with `test --here`. Without the change, the same script fails with the bare error C saw: `Cannot find module '/tmp/…/ticket/gate/lib.ts' imported from /tmp/…/ticket/gate/45-x.ts`.

D1 and R1 were rewritten on top of D0. D1 is `docs/config-api.md` §11, "A suite of your own", built around D's own ticket script from `ctk-032/d`, rewritten the way D0 allows: numbered 45, the number `AGENTS.md` gives; `#gate/lib.ts` instead of inlined constants; and `g.join` instead of two `g.event.replace` calls. The end of the example:

```ts
export default (g: GateConfig) => {
  // run before every job of the suites that name it, on whichever host runs the job: nothing to prepare on the hosts
  g.fetch({ name: 'eh-spec', what: "the exception-handling spec suite's test data", argv: ['node', 'apps/wasm/src/spec/ehdata.ts'] });
  g.suite(eh('native-eh', 'native', ['--native', '--jobs', '{jobs}'], ['x64', 'arm64'], 2));
  g.suite(eh('interp-eh', 'interp', [], ['x64'])); // the interpreter's: only on request (--engines interp, --also)
  // added to the events' rows, from a file of any number
  const row = { suites: ['spec/native-eh'], when: 'reached', strength: 'required', why: 'the exception-handling spec suite (CTK-123)' } as const;
  g.join('test', row);
  g.join('checkpoint', row);
};
```

The page and its test cannot drift apart. `test/suite-of-your-own.test.ts` reads the script from between the page's `<!-- example:suite-of-your-own -->` markers, links it into a temporary copy of the repository's tracked configuration, loads it, and plans `test` and `checkpoint` for a change to `apps/wasm/src/spec/main.ts`. It expects `spec/native-eh` required with `(g.join in 45-eh-spec.local.ts)` in its reason, and `--also spec/interp-eh` to add the interpreter's suite. Around the example, the section covers the fetch contract (B1, B2), copying a working `inputs` list whole, a record line beside `expect` (C6), and `g.join` against `--also` (C4).

R1 became text only. `AGENTS.md` keeps its `45-name.ts` example, which is now correct as it stands, and adds the `#gate/lib.ts` import, `g.join`, and that a new fetch needs nothing prepared on the hosts. The CTK-032 brief's example `gate/45-eh-spec.ts`, which could not work in round 1, works unchanged on this gate.

## 7. The `cancel` guard

The design document's §8 states three isolation questions. They are left as questions because each answer depends on what the gate should be: a tool shared by trusted users, or a service that keeps them apart. §8.3 asked whether the server should know who is asking. The requester was any string the client chose, and any client could `cancel` any request (`src/cli.ts:114-115`, `src/server.ts:124`). The brief's "never `cancel` a request that is not yours" was policy only. No agent broke it in round 1.

The implementer recommended keeping the requester a label the client states and adding a guard to the one destructive query. The server cannot tell agents apart: every client forwards the socket over ssh as the same login, so the connecting process's credentials are the same user for all. What it can record cheaply is what the client says. A guard "catches the mistaken id, which is the realistic failure, without pretending to be access control." The user decided, relayed by the coordinator: "Add the small `cancel` guard … Yes, in CTK-033".

The client now sends `by: { requester, worktree }` with `cancel`, and `--force` when given. The guard sits in `Server`, not in the remote driver, so a local server and the remote one behave alike and the log is the server's:

```ts
private cancel(id: string, by: Message['by'], force: boolean): true {
  const v = this.local.sched.view(id); // throws `no request rN`
  const whose = `${v.requester}'s, from ${v.source ? `worktree ${v.source.worktree}` : 'a worktree it did not name'}`;
  const asker = by ? `${by.requester} (worktree ${by.worktree})` : 'a client that did not say who it is';
  const mine = !by || v.requester === by.requester || (!!v.source && v.source.worktree === by.worktree);
  if (!mine && !force) {
    this.log(`cancel ${id} by ${asker}: refused, the request is ${whose}`);
    throw new Error(`${id} is ${whose}, not yours (${by!.requester}, worktree ${by!.worktree}): npm run gate -- cancel ${id} --force cancels it anyway`);
  }
  this.local.cancel(id);
  this.log(`cancel ${id} by ${asker}${force ? ' with --force' : ''}: the request was ${whose}`);
  return true;
}
```

- A request is the caller's when the requester matches or, through B5, when it came from the caller's worktree. Cancelling one's own requests is unchanged.
- Another requester's request from another worktree is refused unless `--force`, with exit 2 at the CLI, and the refusal names whose request it is: `r7 is ada's, from worktree /w/ada, not yours (bo, worktree /w/bo): npm run gate -- cancel r7 --force cancels it anyway`.
- Every cancel goes to the server log, refused or done, with who asked and whether `--force` was used.
- A client from before this change sends no `by`. Its cancel is allowed and logged as `by a client that did not say who it is`, so an older checkout is not locked out of cancelling its own requests.

The test (`test/server.test.ts`) checks the refusal and its log line, `--force` and its log line, and one's own request by name and by worktree; with the old `src/server.ts` it fails with `AssertionError [ERR_ASSERTION]: Missing expected rejection.` One edge remains: an agent that submits with `--requester X` from a different worktree is "another requester from another worktree" to its own requests and needs `--force`.

## 8. The PR's gates

### 8.1 r1011: every item ran

After the refusal in §4.4, the server was restarted from this branch (`server down`, then `server up`), and `pr` ran on 499d41f, before the `cancel` guard:

```
PASS  pr ctk-033/gate-improve (r1011) on tree 4b0890b3f5140064 after 20:41: 5957 items, 5957 run
```

Every item ran, and that is correct. A fingerprint covers a suite's own inputs, the files every suite reads (`ROOTS`: `package.json` and `package-lock.json`, `tools/gate/inputs.ts:39`), and the harness every job runs through (`HARNESS_FILES`: `agent.ts`, `job.ts`, `types.ts`, `verdict.ts` and eleven others, `inputs.ts:81`). This branch changed both root files (the `#gate/*` entry and the lock's `bin` entry) and three harness files (`job.ts` for B2's setup end, `types.ts`, `verdict.ts`). Each such change alters every fingerprint, so no item could take evidence from main.

### 8.2 r1066: 3,051 items already proven

The `cancel` guard (bd05bfe) changed `src/server.ts`, `src/client.ts`, `src/cli.ts`, `src/here.ts`, two test files, the docs and the ticket. It changed gate code, so B4 required the server to be restarted from this branch again before `pr` would run. It changed nothing in `ROOTS` or `HARNESS_FILES` (`git diff --stat 499d41f..ed66345`):

```
PASS  pr ctk-033/gate-improve (r1066) on tree dca03c8ebdf5d2b0 after 6:09: 5957 items, 2906 run, 0 shared, 3051 already proven
```

Where an item's fingerprint was equal to one of r1011's passing items, r1066 took r1011's pass as evidence; that is how reuse across trees is meant to work. The gate took 6 minutes 9 seconds instead of 20 minutes 41 seconds. The sources do not break down the 2,906 items that ran.

### 8.3 `test --here` and the unit tests

The coordinator's brief asked for one final `test --here --base origin/main`, which runs the gate's scheduler and an executor in-process on the laptop. Its first run printed the false B1 note of §4.1 and was not counted: `--here` uses the worktree as the tree, and the implementer edited files while it ran, so its jobs read a tree that changed under them. After the fix was committed, the check ran again with the worktree untouched:

```
PASS  test ctk-033/gate-improve (r1) on tree a01842dcbbe742a7 after 2:30: 404 items, 404 run, 0 shared, 0 already proven
```

It selected 16 demands on x64: `test/tools/gate`, 13 type-checks (the change to `.gate.d/` and the root `package.json` reaches every workspace), `spec/native` and `bench`; the two arm64 demands were left out because `--here` runs x64 only. The gate's own test suite went from 153 tests at the start to 186 after the eighteen items and 187 with the `cancel` guard, all passing.

### 8.4 After r1066: two review fixes

r1066 passed on ed66345. The automated reviewer then left two P2 comments on the PR, both described above: `--also` could make `test` select every suite (§5.3), and a named demand in `gate log` hid its passing jobs when another of its jobs had failed (§5.1). Each was reproduced by a new test that failed before its fix, fixed at its cause, and committed on its own (9ca0840, d6fada2). `npm test` in `tools/gate` then passed 189 of 189. The fixes were made without using the server. The coordinator then restarted the server from the new head (6a4c475) and sent the PR's gate again:

```
PASS  pr ctk-033/gate-improve (r1103) on tree 490f14b8b81739b2 after 6:54: 5957 items, 2906 run, 0 shared, 3051 already proven
```

The counts are r1066's: the review fixes changed `src/plan.ts`, `src/remote.ts`, the CLI, tests and docs, none of which the job fingerprints cover. PR #31 merged as 0f28126 after CI passed and both review threads were answered.

## 9. What is left

**Two design questions, not decided.** §8.1 and §8.2 are marked "not decided; the round runs without", with the implementer's recommendations for the user to take up later:

- **§8.1, reading other requesters' job directories.** Every job's directory, log and records live under one Unix user's home on each host, reached with the same ssh login the gate uses. The recommendation is no technical boundary for now: put the rule "read jobs through `gate log`; do not ssh into the gate hosts' `gated/` directories" into `AGENTS.md` and the user guide as policy. Every client already needs ssh and rsync as that user to upload its tree, so a key that cannot read job directories could not submit either; enforcing a boundary first means moving uploads behind the server's socket.
- **§8.2, what a requester sees of others' work.** The recommendation keeps names visible where they explain a wait (`hosts`, `explain`'s `shared: made for …`, `status --all`), with `status` defaulting to one's own (C8) and no privilege for `--all`. An anonymous label would make "queued behind eh-a's checkpoint" unexplainable. If an experiment needs agents not to see each other, a server option that hides other requesters' names is small and can be added then.

**Follow-ups recorded in the PR and the diaries:**

- **Free retries without a cap.** On an architecture with a single host, a deterministic infrastructure failure on a drained host retries without limit (§4.2). B2 fixes this for fetches only; the diary proposes a cap on free retries on a drained host.
- **A hand-restored docs row.** `types.ts` has no `dashboard` field in `ServerConfig`, so the generator of `docs/config-api.md`'s tables drops that row. It was restored by hand twice in this PR.
- **The third-party directory has two defaults,** one in `job.ts` and one in the executor (§4.1).
- **`setup` ends are not counted in `Scheduler.stats`;** the log notes them.
- **More round trips.** `status` now fetches records for every listed request, active ones included; `records` returns each demand's whole suite; `logOf` reads tails one job at a time.
- **D0's open question:** whether a joined row should make its suites "reached" when the joining file changes. The design keeps today's rule, under which a changed file reaches the families it declares, not those it joins.
- **`--job`'s new rendering in the CLI has no test of its own;** the server side, which decides what is returned, is tested.

## 10. Round 2: the before/after measurement

CTK-031's design-doc/03 (committed on `ctk-031/experiment` as 20bcee7) plans a second round of the same experiment on the changed gate. Round 1 and round 2 form a before/after pair. The question is whether CTK-033's changes removed the problems the round-1 judge found, and whether new ones appear. The user's decisions, relayed by the coordinator: EH again, from scratch; the same four configurations; a one-hour implementation budget; and no continuation turn ("i would like to skip the longer run continue").

| | round 1 | round 2 |
|---|---|---|
| the brief and the working rules | CTK-032's brief; `policy.md` | the same blob and the same file, checked by hash |
| the cells | sol-low, luna-medium (Codex); ds-high, glmf-high (Pi via LunaRoute) | the same, with the same harness flags |
| the gate | main at 1d3adfc | main after this PR merges |
| the budget | 4 h | 1 h |
| continuation | A, B and C resumed with a fixed text | none: an agent that ends early ends early |
| letters | A–D | E–H (glmf-high E, ds-high F, sol-low G, luna-medium H); every cell leaves its round-1 position |
| judging | after collection, then the report turn | right after collection, before any report turn |

The continuation is dropped because round 1 showed it steered the behaviour under study (§2.4).

The comparison has to account for the different lengths. Round 1's agents worked up to four hours, and the continuation nearly doubled some sessions, so round 2 is compared with round 1's first hour as well as its whole turn. In round 1's first hour, A made 6 requests, B 4, C 5 and D none; D's first came at 3 h 4 min. A new script, `20-compare-rounds.mjs`, runs a detector for each of the round-1 judge's 18 findings over the records (gate records, scheduler notes, tool calls, isolation hits, friction logs) and compares the numbers per cell: requests by event, unrunnable requests, ssh calls into gated's files, polling runs, supersessions, minutes to the first request, and uses of `log` and `wait`. Run on round 1 against itself, the detectors agree exactly with the judge on 11 of the 18 findings, find more agents than the judge named on six, and miss two agents on one (finding 8), so they are a screen and their evidence lines are what to read. Round 2's judge is blind to round 1 and uses the same rubric; findings that both judges name are the strong evidence.

The comparison has known confounds: the session length; judge variance; load on uu; and the fact that this PR fixed the brief's `45-` example by making it work, so round 2's agents can follow it where round 1's could not. A further confound is still open. A round-2 base built from main will cite round 1: the gate's own user guide and `cli.md` now quote CTK-031's agents as examples, and CTK-033's ticket is "gate improvements ranked by the CTK-031 evidence". The gate docs are part of the treatment and stay. The coordinator chose option B of design-doc/03 §3: the base is main plus the brief, minus CTK-033's ticket directory, because the ticket is a write-up of round 1's findings and their ranking, not part of the gate. The base is d02bca2 (`ctk-032/base-r2`). The four round-2 agents were launched at 2026-12-08T15:03:33Z, after the server was restarted from that base.

## Sources

- PR #31: https://github.com/go-go-golems/compiler-toolkit/pull/31 (merged as 0f28126; r1066 ran on ed66345 and r1103 on 6a4c475; the PR body is the source for r1011, r1066, r1103 and the live B4 refusal)
- CTK-033 on `ctk-033/gate-improve` (`ttmp/2026/12/08/CTK-033--gate-improvements-from-the-ctk-031-experiment-…/`):
  - `design-doc/01-gate-improvements-ranked-by-the-ctk-031-evidence.md` (§3 the ranking, §4-§7 the items with their As-built notes, §6.0 D0, §8 the isolation questions, §9 not the gate)
  - `log/01-diary-improvement-plan.md` (Steps 1-4) and `log/02-diary-implementation.md` (Steps 1-20)
  - `tasks.md`
- CTK-031 on `ctk-031/experiment` (`ttmp/2026/12/07/CTK-031--eh-experiment-four-agents-…/`):
  - `design-doc/01-the-eh-experiment-four-agents-one-gate-under-study.md`, `design-doc/02-results-what-four-agents-showed-about-the-gate.md`, `design-doc/03-round-2-the-same-experiment-on-the-improved-gate.md` (at 20bcee7)
  - `results/judge/findings.md`, `results/eh-config-key.json`, `various/gate-friction-coordinator.md`
- Code, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-improve`:
  - `tools/gate/src/catalogue.ts` (`needsOf`), `src/remote.ts` (`submit`'s fetch note, `logOf`, `supersession`), `src/hostd.ts` (`tail`), `job.ts` (the setup end), `src/scheduler.ts` (the supersede loop, `setup` delivery)
  - `tools/gate/src/code.ts` (`gateCode`, `isGateCode`, `codeCheck`), `src/deploy.ts` (`serverCommand`, `ServerExec`), `src/server.ts` (`cancel`), `src/cli.ts`
  - `tools/gate/config.ts` (`join`, `finish`, `checkTake`), `load.ts` (`importHint`), `inputs.ts` (`ROOTS`, `HARNESS_FILES`), the root `package.json` (`imports`), `.gate.d/*.ts`
  - `tools/gate/docs/config-api.md` §1.1, §8.5, §11; `docs/user-guide.md` §4.1.1, §7.2-§7.4; `docs/cli.md`
  - tests: `test/remote.test.ts`, `scheduler.test.ts`, `toy.test.ts`, `code.test.ts`, `server.test.ts`, `cli.test.ts`, `config.test.ts`, `suite-of-your-own.test.ts`, `same-plans.test.ts`
