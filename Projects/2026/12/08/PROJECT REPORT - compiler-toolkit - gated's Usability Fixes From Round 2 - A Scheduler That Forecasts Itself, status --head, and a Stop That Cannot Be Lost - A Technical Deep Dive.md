---
title: "gated's usability fixes from round 2: a scheduler that forecasts itself, status --head, and a stop that cannot be lost"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-035/gate-usability
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/34
tickets: [CTK-035, CTK-031]
tags: [compiler-toolkit, testing, scheduling, tooling, agents, ci, project-report]
status: merged
---

# gated's usability fixes from round 2

PR #34 (CTK-035, branch `ctk-035/gate-usability`, open at c34a397) changes the gate: the client that agents run as `npm run gate -- …`, the server gated on uu, and the executors and job code on its hosts. It has 23 commits and changes 39 files (+3,771 −270). It makes eight changes. Six come from a list the user approved after round 2 of CTK-031's experiment; the coordinator added a seventh (a test that failed in CI only on slow machines) and an eighth (the executor bug that the seventh uncovered). Seven of the eight change what the gate does; the seventh changes only tests. (The PR's description opens with "seven usability fixes" and lists eight items.)

The previous PR in this series, #33, answered most of round 2's findings with a rewritten user guide, because the round's blind judge found "no gate behaviour bug" and traced most of the agents' losses to practice. This PR is the other half: the findings whose cause was in what the gate prints or does. Each of its changes was designed in a design document before any code, built in its own commit, and given a test that was checked to fail with the fix reverted.

Section 1 gives the vocabulary and the parts of the gate that the changes touch. Section 2 sorts round 2's findings into those the guide addressed and those this PR addresses. Sections 3 to 6 cover the four smaller items. Sections 7, 8 and 10 cover the three that need the most explanation: the estimates (item 5), `status --head` (item 6) and a stop that arrives while a job is starting (item 8). Section 9 covers the timing-dependent test (item 7), section 11 the additions to the socket protocol, section 12 how the documentation followed the code, section 13 the PR's own gate, and section 14 what is left.

**Headline numbers:**

| | |
|---|---|
| the evidence | CTK-031 round 2: 4 agents for an hour each, 11 findings by a blind judge; 2 of them CLI-output problems, the rest practice or documentation; plus the coordinator's reading of the transcripts |
| the PR | 23 commits, 39 files, +3,771 −270; 8 items, each with a test that fails without its fix |
| the gate's own tests | 189 before, 212 after; the type-check clean |
| a forecast | the scheduler run forward on a copy of its live state; 300 queued requests forecast in 98 ms |
| the late stop | a job cancelled while its agent started: before the fix, SIGKILL and an `infra` end after 10.6 s; after it, `stopped` after 2.3 s |
| the flaky test | reproduced only with job agents that start 4 s late; load alone did not reproduce it |
| PR gate r1312 | submitted with `expected about 25 min (measured times)`; PASS after 21:08, all 5,957 items run, 0 already proven |

> [!summary]
> - **Gate-side findings, fixed at their cause.** A job that dies before reporting is one line with the first error line of its own output, not hundreds of per-item errors. `--suites` names the tests of the changed workspaces that it leaves out. `log` takes a job id. A superseded request is `SUPERSEDED by rN`, never `FAIL`, in every command that shows it.
> - **The scheduler forecasts itself.** It has no clock, so it can be copied and run forward to the moment a request would end: the estimate follows from the same ranking, fair queueing and packing code that will run the jobs. `plan`, the submission line, `wait` and `explain` print it, rounded and with its basis (measured or configured times).
> - **"Done" has a command.** `status --head` lists the requests on the tree an event command would submit now, says what is proven on it, and names the next event the configuration declares. A checkpoint still counts after a diary edit, because a change in an inert directory leaves every suite's fingerprint unchanged.
> - **Waiting on conditions, and a stop kept on disk.** A test that slept a fixed 1.5 s failed in CI; reproducing the failure exposed an executor bug, in which a stop asked before a job's agent had written its pid signalled nothing for up to 10 s. The stop is now written to the job's directory, and both sides check for it after their own write.

The previous report covers PR #33, the user guide: [[PROJECT REPORT - compiler-toolkit - gated's User Guide as a Textbook - The Model First, Two Checkpoint Rules, Seeds as Items, and Every Output From a Real Run - A Technical Deep Dive]]; its §2.1 describes round 2 of the experiment. The report on PR #31 covers round 1 and the eighteen changes it caused, including the server-code check that section 13 relies on: [[PROJECT REPORT - compiler-toolkit - gated After the EH Experiment - 18 Fixes Ranked by Four Agents' Evidence, and a Server-Code Check That Refused This PR's First Gate - A Technical Deep Dive]]. The report on PR #28, which introduced gated, explains the scheduler that section 7 forks: [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]].

## 1. The vocabulary and the parts

The gate is the repository's test system. `npm run gate -- EVENT` plans what the event needs for the worktree's change, uploads the tree, submits it to one shared server, and judges the result. The report uses these terms:

- A **suite** is one check of the repository, such as `test/apps/wasm` (that workspace's `npm test`) or `spec/native`. An **item** is the smallest unit a suite reports on; a suite without a lister is one item, run **whole**. A **demand** is a suite on one architecture (`test/apps/wasm @x64`). The server runs demands as **jobs** (`j1226`) on **hosts**: uu (x86-64, 12 cores) and bling (AArch64, 4 cores).
- A **request** is one submission (`r1221`), for an **event**: `test` while working, `checkpoint` at a milestone, `pr` on a pull request's final tree, and others. The **planner** decides which suites an event takes for a change, by **rows**: `own` (the tests of the workspaces the change edits), `reached` (what depends on them) and `rest`. `--suites` keeps only the named suites of that plan; `--also` adds suites to it.
- A **record** is a count a runner writes per key (`checks-off 35 (1 failed)`). The **ledger** is the per-item list of outcomes of a request.
- A suite's **fingerprint** hashes everything its result depends on: its declared input files, its definition, the gate's job code, the hosts' environment and the worktree's `.local` scripts. An item that passed is **evidence** for its fingerprint, and a later request with the same fingerprint takes it as **already proven**. **Inert** directories (here `ttmp/`, where tickets and diaries live) are read by no suite.
- **Supersession:** a new request from the same requester for the same task and event ends the older one if it is still active.

The changes land in four places. The diagram puts the item numbers where they land.

```mermaid
flowchart LR
  subgraph C["client: npm run gate -- … (src/cli.ts, src/plan.ts, src/verdict.ts)"]
    P["plan: --suites warning (2), idle estimate (5)"]
    R["wait, status, ledger, explain, log:<br/>dead job as one line (1), log jN (3),<br/>SUPERSEDED (4), estimates (5), status --head (6)"]
  end
  subgraph S["server gated on uu (src/server.ts → src/remote.ts → src/scheduler.ts)"]
    SC["scheduler: did-not-report note (1), requestsOf (3),<br/>supersededBy (4), forecast (5)"]
  end
  subgraph H["each host"]
    HD["executor src/hostd.ts:<br/>stop file, delivered on poll (8)"]
    JB["job agent job.ts + prepare.ts, the tree's own copy:<br/>firstError (1); handlers before status.json, reads stop (8)"]
  end
  P -- "socket: submit (+items, eta), job, estimate, requests{tree}" --> SC
  R --> SC
  SC -- "start, stop" --> HD --> JB
  JB -- "results, end.json" --> HD --> SC
  style SC fill:#e8f0ff
  style JB fill:#fff3e0
```

Two facts about this layout shape several designs below. A job runs the `job.ts` of the tree it tests, not the server's copy, so a new server must work with jobs from older trees. And a client of this branch may talk to a server that runs older code, so every new field must be optional and every new operation must have a fallback.

## 2. From evidence to items

### 2.1 Round 2

CTK-031's experiment studies the gate, not the agents. In round 2, four coding agents (E to H) implemented WebAssembly exception handling against the one gate server, for one hour each; afterwards a blind judge read their transcripts, the server's records and the gate's source, and wrote eleven findings. Its overall verdict:

> I found no gate behaviour bug: every surprising output I traced matches the code. On the gate side there are two CLI-output clarity problems (#3, #6) and four docs gaps (#7, #8, #10, #11). Most of the agents' cost came from how they sequenced events (when they checkpointed) and how they waited.

The coordinator then read the transcripts and listed what belonged on the gate's side (CTK-031 `log/04`, Step 2): one line per job that died before reporting, `log` taking a job id, a warning when `--suites` drops the changed workspace's own tests, the `g.fetch` contract and the order of listing and fetching in the docs, the timing policy stated once, and `status` showing a superseded request as `FAIL`. The brief that the user approved ("ok.") had six items: four from that list, and two for the costs the judge attributed to practice, an estimate of how long a request takes and a command that says what is proven about a tree.

### 2.2 Where each finding went

| # | round 2's finding (judge's class) | agents, cost | PR #33, the guide | PR #34, this PR |
|---|---|---|---|---|
| 1 | checkpoint on a tree that had not passed a `test` (agent error) | H: r1195 FAIL after 11:45, about 12 min idle; G: r1174 superseded | §8.2: checkpoint only after a passing `test` | none (the judge's suggested submission note was not built) |
| 2 | delivered state never checkpointed (agent error) | E, F, H: 3 of 4 final trees without a milestone verdict | §8.9: what "done" needs | item 6, `status --head` |
| 3 | a dead job shown as hundreds of `error` lines, or `suite 0 (1 failed)` (CLI output) | F: 338 lines, filtered with `grep -v`; H: 5 `log` calls | §8.7 and ch. 13 explain the old forms | item 1 |
| 4 | `--suites` silently dropped the changed workspace's tests (agent error; "the output could warn") | G: a failed checkpoint, 2 extra requests, about 8 min | §4.4: `--suites` vs `--also` | item 2 |
| 5 | polling `explain` and duplicate `wait`s (agent error) | H: 22 idle calls, 660 s; G: 17 `explain`, 5 `ledger` | §8.6: one `wait` | item 5: an estimate to wait for |
| 6 | `log j1226` prints `gate: no request j1226` (CLI output) | G: about 2.5 min | none | item 3 |
| 7 | the `g.fetch` contract undocumented (docs) | G: a search of the gate's source | §10.3 | none |
| 8 | the docs disagree on who may send `timing` (docs) | G: one timed run, about 2.5 min | §7.5, README, `AGENTS.md` | none |
| 9 | `test` for a compiler change runs 787 items; F expected a cheap event (agent error, documented) | F: a friction entry | §8.3 | item 5: `plan` prints the expected time |
| 10 | the lister runs before the fetch (docs) | G: a workaround | §10.3 | none |
| 11 | `hosts` lists other requesters' jobs (docs) | H: flagged by the isolation check | §8.6 | none |
| – | a superseded checkpoint shown as `FAIL` (the coordinator's reading) | G's r1174 | none | item 4 |

The judge's ranking explains why so little of this is code. Of the five highest-ranked findings, four (1, 2, 4, 5) were the agents' sequencing and waiting, and the old guide already described the right practice; three of the four agents read little or none of it. Only finding 3, and the narrower finding 6, were the gate printing something that misled. This PR addresses those two, gives the agents information that makes the right practice easier (findings 2, 4, 5 and 9), and fixes one output that the judge did not list and the coordinator found in the transcripts (the superseded `FAIL`).

Two more items arrived during the work. GitHub CI run 48110414908, on a docs-only branch, failed a preemption test in `tools/gate`; the coordinator added it as item 7. Item 7's investigation found that the failure came from real executor behaviour, and the coordinator then asked for that fix too, as item 8.

### 2.3 How the work was done

The brief asked for the design before code, and for item 5 specifically "Design how the estimate is computed … before coding". The design document (`design-doc/01-six-usability-fixes-design.md`) gives, for each item, the problem and its evidence, the cause at `file:line` on main (0f28126), the new output, the alternatives and the tests; where the build departed from it, it says so in "As built" notes (§6.5a, §7.3a) rather than rewriting the plan. It states three rules that every item follows:

- **Old servers and old trees still work.** "Every new field is optional, every new operation is asked for with a fallback, and the old text is what shows when the new data is absent."
- **One line per cause.** Items that share a cause print as one line with their count; real failures keep a line each, "since each is a finding of its own".
- **"about", rounded,** for every time that is an estimate.

Each test was checked against its fix by reverting the fix: `git stash push -- <the item's source files>`, the item's tests, then `git stash pop`. The diary records the failing output each time; the sections below quote it.

## 3. Item 1: a job that dies before reporting is one line with its cause

### 3.1 The problem

A job can end without an outcome for its items: its runner crashes at import, a type-check run as part of `npm test` fails before the first test, the process is killed. The gate showed this in two forms, both of which hid the cause.

For a listed suite, every item became a separate error. Agent F's request r1150 had 787 items: 444 passed, 5 failed, and 338 were errors, the `bench` suite's items on both architectures, each printed as `error bench @x64 clang/fib [j1160] (the runner reported no outcome for it)`. A failing `wait` listed 20 of them and `… and 323 more`. F's first `log` call had to filter them out (`log r1150 2>&1 | grep -v "^ error"`); the cause was one line in a log that no output showed. For a suite run whole, the demand line read `FAIL test/apps/wasm @x64 … suite 0 (1 failed)`, followed by messages about missing record keys. Agent H made five `log` calls to find the type error behind it.

### 3.2 The causes

- `src/scheduler.ts:751` (on main): a job that ran to its end and left items without an outcome gave each the same note, `the runner reported no outcome for it`. How the job ended was not used, and nothing read its log.
- `src/cli.ts:476`: the ledger's sort order, `LEDGER_ORDER`, ranked `error` and `not-run` equally, so the items that did not run because `bench` failed could be listed above the errors of `bench` itself.
- `src/verdict.ts:84-85`: a whole suite's one line without records was summed as an item line, which produced one record with key `suite`, 0 passed and 1 failed: `suite 0 (1 failed)`.

### 3.3 The design

The cause is in the job's log, and the question is who reads it. The design has the job read its own output, because the job has the log on its disk and runs the tree's code: a new function, `firstErrorLine(log, from)` (`prepare.ts:27-44`), scans the runner's output from the byte offset where the runner started (`job.ts:263`, so the job's own setup and fetches are left out), at most its first MiB, for the first line that looks like an error. The pattern (`prepare.ts:18`) takes a TypeScript diagnostic, an exception (`TypeError: …`, `Error [ERR_MODULE_NOT_FOUND]: …`), `error:`, `FATAL ERROR`, `Segmentation fault`, `core dumped` and `out of memory`; it skips the gate's own `#gate ` lines and npm's `npm error` epilogue (`prepare.ts:21`). The existing `errorLine` took the *last* such line, which for `npm test` is npm's `Lifecycle script "test" failed`, a line that says only that something failed. When the runner exited non-zero, was killed or wrote no records, `end.json` gets `firstError` (`job.ts:297-298`).

The server carries it to the items. The note at the old line 751 becomes `did not report: exited 1: <the line>`, and each item gets a structured field, `unreported: { how, line }` (`src/scheduler.ts:756-760`). The client folds by that field rather than by the note's text, so a change of wording cannot break the fold. The ledger order becomes root causes first (`src/cli.ts:662`): failures item by item, then one line per job that did not report, then other errors, then `not-run` (the consequences), then what has no outcome yet. Items that share a demand, job, outcome and note fold into one line with their count (`src/cli.ts:679-700`), and the ledger's limit (20 at `wait`, 50 at `ledger`) counts printed lines, not items.

One decision came out of the build. A listed demand's records say which items have lines, not which job left which item without one, and a demand whose other items are `not-run` after a failed dependency also has missing lines. Guessing from the jobs' exit codes would blame a job that exited 1 because its items failed. The server therefore counts, per job, the items whose result carries `unreported` (`src/remote.ts:621-642`), and the client's verdict uses that count (`src/verdict.ts:98-110`). An old server counts none, and the demand reads as before.

| alternative | why not |
|---|---|
| read the log's tail on the server when a job ends | asynchronous, one more round trip per failed job, and the server's code would decide what an error line is for every tree |
| keep the last error-looking line | for `npm test` it is npm's epilogue |
| fold by parsing the note's text | works, but breaks when the wording changes; a structured field costs one optional property |
| turn a dead whole-suite job into `error` items | the scheduler would call a type error "could not run"; the outcome stays `fail`, only its printing changes |
| sort the demand lines, failures first | the demand table is compared from run to run; the ledger is where ranking belongs |

### 3.4 The tests and the output

Five tests (`scheduler`, `cli`, `verdict`, `remote` and a unit test of `firstErrorLine`). The `remote` test runs a real executor and a real job whose runner prints a `TypeError` and exits 1. With the fix reverted all five failed (`ℹ pass 0 ℹ fail 5`); the ledger test's actual output then showed the old order, the `not-run` consequences `t0` to `t14` printed above the 338 errors of their cause. The end-to-end test gives these ledger lines:

```
  crashing-whole @x64: did not report: exited 1: TypeError: Cannot read properties of undefined (reading 'tags')  [jN] npm run gate -- log rM --job jN
  crashing @x64: did not report (20 items): exited 1: TypeError: Cannot read properties of undefined (reading 'tags')  [jK] npm run gate -- log rM --job jK
```

The user guide's example, captured from the toy repository with a server of its own (section 12), after `a`'s runner was changed to read a setting the job does not have:

```
FAIL  test work (r1) on tree aa050695615c4219 after 0:00: 6 items, 6 run, 0 shared, 0 already proven
FAIL  test/a @x64                          here      did not report (3 items): exited 1: TypeError: Cannot read properties of undefined (reading 'split')
      test/a on here: exited 1, and no records (TypeError: Cannot read properties of undefined (reading 'split')); expected test/a/k; log here:/tmp/guide/toy-host/gated/jobs/7b6e38-j2/log
      test/a @x64 on here: 3 of 3 items not run (j2 did not report them)
pass  test/b @x64                          here      k 3
ledger: 6 required items: 3 passed, 0 known failures (suites that allow them), 3 error; 0 recommended or diagnostic
  test/a @x64: did not report (3 items): exited 1: TypeError: Cannot read properties of undefined (reading 'split')  [j2] npm run gate -- log r1 --job j2
```

## 4. Item 2: `--suites` names the tests it leaves out

Agent G sent all four of its `test` requests with `--suites`, and the first two named only its own new suites. Its change edited `apps/wasm`, so `test` takes `test/apps/wasm` through the `own` row; `--suites` dropped it without a word. The first run of those tests was checkpoint r1221, which failed on `test/rv32-legalize.test.ts:166`; the fix cost an extra `test`, an extra checkpoint and about eight minutes.

The cause is one line, `src/plan.ts:172` on main: `const selected = only.length ? chosen.filter(x => kept(x.family)) : chosen;`, which keeps what `--suites` matches and records nothing of what it removed. The planner now remembers each pick's row (`Choice.when`), and after `--suites` has filtered and `--also` has added, it names the suites of `own` rows that are not in the selection, at most six, in the plan's notes (`src/plan.ts:199-205`). The event commands print the plan's notes before they submit, so the warning reaches the submission too.

Three alternatives were rejected. Refusing unless `--force` would stop an agent with a reason to iterate on one suite, and the coordinator asked for a warning. Keeping the own tests whatever `--suites` says would change what `--suites` means; `--also` exists for "these too". Naming every dropped demand, which the judge suggested, would make the note noise: at `test`, the `reached` rows (type-checks, the specification suites, the benchmarks' checksums) are exactly what `--suites` is for narrowing. The test (`plan.test.ts`) failed with the fix reverted (`actual: false`, the note absent). The guide's example, rerun on this branch:

```
$ npm run -s gate -- plan test --changed apps/wasm/src/spec/main.ts --suites spec
…
  request 1: test worktree: 2 demands, 2 items, about 2 core-minutes; expected under a minute on idle hosts (configured times)
    why: for a compiler change: the spec suites natively and the benchmarks' checksums
    required    spec/native                             x64        1 item       36 s on 2  939dcb5bead0973c?
    required    spec/native                             arm64      1 item       36 s on 2  4ab7d64997c1fceb?
  --suites leaves out test/apps/wasm: the tests of what you changed; add them, or use --also
```

## 5. Item 3: `log` takes a job id

The ledger prints job ids (`[j1226]`), so a job id is what an agent has in hand when it wants a log. G ran `npm run gate -- log j1226 | tail -135` and got `gate: no request j1226`, from `src/remote.ts:649` on main; it took about 2.5 minutes to reach `log r1221 --job j1225`.

A job can give outcomes to several requests (the one it was made for, and requests that shared it or took its evidence), so "the request of a job" needs a rule. A new server operation answers it: `{"op":"job","id":"j1226","by":{requester,worktree}}` returns the requests that have the job's outcomes and the one to show, the asker's own first, else the one the job was made for (`Scheduler.requestsOf`, `src/scheduler.ts:1190-1196`; `Server.jobRequest`, `src/server.ts:135-149`). The client recognizes `/^j\d+$/` (`src/cli.ts:751`), asks, prints which request it chose, and continues as `log rM --job jN` (`src/cli.ts:136-149`); `log jN --job jK` is refused (`src/cli.ts:773`). Resolving on the client was rejected because it costs one ledger call per request; making `logOf` accept a job id was rejected because the caller would not learn which request it was. An old server answers `unknown op job`, and the client then prints the form to use instead (`src/cli.ts:142`). Three tests; with the fix reverted the server test failed with `TypeError: c.job is not a function` and the toy test's stdout was empty. The toy's output:

```
$ node vendor/gate/bin/gate.ts log j2
j2 is a job of r1: npm run gate -- log r1 --job j2
r1 test/a @x64 (job j2 on here): 3 items did not pass
  3 items (one, two, three): error: did not report: exited 1: TypeError: Cannot read properties of undefined (reading 'split')
```

## 6. Item 4: a superseded request is never a FAIL

G's checkpoint r1174 planned 3,310 items, queued for 80 s, ran one item in 408 s, and was superseded by r1221. `status` then showed it as `FAIL checkpoint … (r1174) 1 items run (by its suites' expectations; the scheduler's item verdict is null)`, while `explain` said it ended with 3,310 items passed and 0 failed. Both were wrong: it did not fail, and 3,309 of its items never ran.

The brief named `status` and asked to "Check `wait` and `ledger` for the same mistake"; a probe with the scheduler's test driver found `explain`'s count as well (3,315 items, none run, reported as `items: 3315 passed, 0 did not pass`). The design lists five places:

| where (main) | what it did |
|---|---|
| `src/cli.ts:105` (`status`) | every ended request became `PASS` or `FAIL`, replacing render's `SUPERSEDED` |
| `src/cli.ts:442` (`wait`) | `pass ? 'PASS' : 'FAIL'`, then a demand line per demand, each `FAIL … not run` |
| `src/scheduler.ts:1179` (`explain`) | `counted = total - pending - deferred`; a superseded request's `pending` is 0, so every item it never ran counted as passed |
| `src/scheduler.ts:1164` (`ledger`) | an item without an outcome was `pending`, though its request had ended |
| `src/render.ts:20` | the head said `SUPERSEDED` without naming the successor |

`explain`'s count and `ledger`'s `pending` come from one fact the diary records: when a request ends, `endRequest` detaches its items, so `items.pending` is 0 and anything computed as "total minus pending" treats the never-run items as having outcomes. The fix counts what did run. The scheduler records the successor (`RequestState.supersededBy`, set at `src/scheduler.ts:355`; for a request superseded before this change, `view` finds it in the other requests' `supersedes`, `:1142`). `render` names it (`src/render.ts:21`) and counts `notRun` (`:80-82`); `status` replaces the head with `PASS`/`FAIL` only for a request that ended `done` (`src/cli.ts:602-612`); `wait` prints the successor and its command (`src/cli.ts:618-638`); `explain` counts outcomes (`src/scheduler.ts:1200-1214`); `ledger` marks the never-run items `not-run`, noted `superseded by rN` (`:1175`). Writing item 5's tests showed one more consequence: the dashboard's request sheet counted every outcome other than pass, pending and deferred as failed, so it would now have listed a superseded request's items as failures; commit 4b02534 treats an item without an outcome as not done (`src/dash.ts:597`).

`wait` on a superseded request still exits 1. The design's reason: the request proves nothing about its tree, and a script that waits for it should not read success. The toy's output (guide §7.3):

```
$ node vendor/gate/bin/gate.ts wait r1
SUPERSEDED by r3  test work (r1) on tree 77442ccfa9cf8828 after 0:01: 3 items, 0 run, 0 shared, 0 already proven, 3 not run
  its verdict is r3's: npm run gate -- wait r3
$ node vendor/gate/bin/gate.ts ledger r1
r1:
ledger: 3 required items: 0 passed, 0 known failures (suites that allow them), 3 not-run; 0 recommended or diagnostic
  not-run  test/b @x64  3 items (one, two, three)  (superseded by r3)
$ node vendor/gate/bin/gate.ts explain r1
r1:
  r1 was superseded by r3: its verdict is that one's (npm run gate -- wait r3)
  items: 0 passed, 0 did not pass, 3 not run (it was superseded) (known failures included: status judges them by their suites)
```

With the fix reverted, a toy test against a real server reproduced the coordinator's observation exactly: `FAIL  checkpoint t on T (r1)` / `0 items run` / `(by its suites' expectations; the scheduler's item verdict is null)`.

## 7. Item 5: estimates from a scheduler that forecasts itself

This section explains how gated estimates when a request will end, why it runs its own scheduler forward instead of using a formula, what the estimate assumes, and how well it did on this PR's own gate.

### 7.1 The problem

Agents could not tell how long a request would take. F expected `test` to be cheap and it ran 787 items (finding 9). H ran `explain r1195` eight times while both the event command and a `wait` were already blocking on the same request (finding 5): 22 idle calls and 660 seconds by the judge's metrics. The planner printed core-minutes, which do not say when a result will come; nothing printed a wall-clock time.

### 7.2 What the scheduler already had

Three things in the existing code made an estimate possible.

- **A configured time per job.** Each demand carries `fixedMs`, `perItemMs` and `cores` from the suite's configuration (its `minutes`).
- **A measured time per item.** The scheduler keeps `history`, keyed by `family|variant|arch`, updated at the end of each job that ran to completion (`src/scheduler.ts:662-666`) as an exponential average: the new per-item time is `(ms − fixedMs) / items`, and the stored value becomes `0.7 × old + 0.3 × new`. A job's estimate is `fixedMs + perItem × items`, where `perItem` is the history's value if there is one and the configured `perItemMs` otherwise (`src/scheduler.ts:442-449`). The history is part of the scheduler's snapshot (`src/scheduler.ts:1403-1413`), which the server saves and restores across restarts (`src/remote.ts:798`, `:175`).
- **No clock.** The scheduler is a state machine: a driver tells it the time and how jobs end, and it answers with actions (`schedule(now)` starts and stops jobs; `jobEnded(job, end, now)` records results; `nextWake(now)` says when it must be asked again without anything happening). The simulator in `sim/` already drives it with a virtual clock.

### 7.3 Why not a formula

The obvious estimate is the work ahead divided by the cores: remaining core-minutes over 16 cores. It is wrong in the ways that matter here. The order in which jobs start is decided by ranks that rise as jobs wait, by fair queueing between requesters, by a reservation for the first job that cannot start (later jobs may only backfill where they do not delay it), by headroom kept for urgent work, by a timed run's reserved cores on uu, and by preemption. A 4-core host packs jobs of different widths differently from a 12-core one, and arm64 work can only go to bling. A formula that models any of this is a second scheduler, and a second scheduler disagrees with the first; the agent then sees `explain` and the estimate contradict each other. The design's sentence: "a formula would be a second scheduler that disagrees with the first."

Because the real scheduler has no clock, the estimate can be computed by running the real scheduler forward.

### 7.4 The fork

`Scheduler.forecast(id, now)` (`src/scheduler.ts:1244-1248`) makes a copy of the scheduler's live state with `fork()` and runs the copy until the request ends. `fork()` (`src/scheduler.ts:1260-1297`) copies what a forward run changes:

- the hosts, with their running lists, held exclusive resources and slot holders;
- every active request, and every request a live job names (the one it was made for, its dependents), with their per-demand results, awaited jobs and deferred items copied;
- every live job (queued, running, stopping) and the jobs they run after;
- fair queueing's virtual time and finish tags, the last urgent times, the job counter, and the history.

It does not copy the evidence, the usage record or the log: nothing new is submitted into the fork except, for a request not yet submitted, the one being estimated, and an ended job's evidence changes nothing already planned. For that case, `forecastSpec(spec, now)` (`:1252-1255`) submits the spec into the fork, so items already proven take no time and a request it would supersede ends; the fork then copies only the evidence of the spec's own demand keys, which is all that `submit` reads.

Two details keep the copy honest. The fork *shares* the demands' specs and the jobs' item arrays with the real scheduler; this is safe only because the scheduler replaces those arrays (`trim`, `carve`, `continueJob` assign new ones) rather than mutating them, and a test checks that the real scheduler's snapshot is byte-for-byte equal before and after a forecast. And the fork's random draws (the `pr` audit, which re-runs a sample of proven items) come from `Math.random`, never from the real scheduler's generator, which the simulator seeds: a shared generator would have shifted the simulator's scenarios whenever something asked for a forecast.

### 7.5 The run

`runTo(id, now)` (`src/scheduler.ts:1300-1357`) assumes that every item passes and every job takes exactly its estimate, and steps from event to event:

```ts
for (let step = 0; step < 20_000 && r.state === 'active'; step++) {
  // what the scheduler starts and stops now; what it stops (preemption, a timeout) ends at once
  for (const a of this.schedule(t)) if (a.type === 'kill' && this.jobs.get(a.job)?.state === 'stopping') end(this.jobs.get(a.job)!, t);
  if (r.state !== 'active') break;
  const running = [...this.jobs.values()].filter(j => j.state === 'running' || j.state === 'stopping');
  for (const j of running) if (!due.has(j.id)) due.set(j.id, j.startedAt! + this.estimate(j));
  let next = Number.POSITIVE_INFINITY;
  for (const j of running) next = Math.min(next, due.get(j.id)!);
  const wake = this.nextWake(t);
  if (wake !== null) next = Math.min(next, wake);
  idle = running.length ? 0 : idle + 1;
  if (!Number.isFinite(next) || idle > 50 || next - now > 7 * 86_400_000) return blocked();
  t = Math.max(t, next);
  for (const j of running) if (due.get(j.id)! <= t && (j.state === 'running' || j.state === 'stopping')) end(j, t);
}
```

Each step calls the real `schedule(t)`, which starts what the real scheduler would start at that moment; then the clock jumps to the earliest of the running jobs' expected ends and the scheduler's next wake (aging, budgets); the jobs due by then end. `end` (`:1325-1332`) ends a running job `done` with every item passing; a job the fork's own preemption stops ends `stopped` with the share of its items that its run time covers, so the continuation job the real scheduler would queue is queued in the fork too.

Three situations need rules, and the "As built" notes (§6.5a) record them:

- **A job already past its estimate** ends at `now` plus a tenth of its estimate, at least 10 s, and the answer's `overrun` is set if the request waits for that job (`:1316-1322`).
- **A job already being stopped** when the fork is taken ends at once, `stopped`.
- **Blocked.** A lost host never comes back in the fork, but aging and a drained host's return are clock events that can start things. The run therefore gives up when nothing has run for 50 steps, when there is no next event, or beyond seven simulated days, and reports the first queued job's own `blocked` reason (`:1333-1336`). There is also a cap of 20,000 steps.

```mermaid
flowchart TD
  A["fork(): copy the live state"] --> B["schedule(t): start and stop as the real scheduler would"]
  B --> C{"request ended?"}
  C -- yes --> R["remainingMs = finishedAt − now;<br/>measured / configured demands; overrun"]
  C -- no --> D["next = min(running jobs' due times, nextWake(t))"]
  D --> E{"no next event, or 50 idle steps,<br/>or more than 7 days ahead?"}
  E -- yes --> X["blocked: the first queued job's reason"]
  E -- no --> F["t = next; end the jobs due:<br/>running → done, all items pass;<br/>stopping → stopped, the share run"]
  F --> B
  style R fill:#e8f5e9
  style X fill:#ffebee
```

The answer is `{ remainingMs, measured, configured, overrun }` or `{ blocked }`. `measured` counts the request's demands with work left whose `family|variant|arch` has history; `configured` names those without (`:1302-1309`). The forecast assumes three things, and the wording says the first: nothing more urgent is submitted later, every item passes, and the hosts keep their current capacity (bling's capacity follows its load).

### 7.6 A worked example

The scheduler test (`test/scheduler.test.ts:547-585`) pins the behaviour on small cases. Each demand below has a fixed part of 10 s and 10 items configured at 1 s each, so its job is estimated at 20 s.

| setup | forecast |
|---|---|
| two such demands on uu (12 cores), two cores each | `{ remainingMs: 20000, measured: 0, configured: ['x @x64', 'y @x64'], overrun: false }`: the packer runs them side by side |
| the same two, each 12 cores wide | 40,000 ms: one after the other |
| a third request arrives 5 s later while a 12-core job holds the host | more than 20,000 ms: it waits for what runs and what is queued ahead |
| history says `x` takes 5 s per item | `{ remainingMs: 60000, measured: 1, configured: ['y @x64'] }`: x is 10 s + 10 × 5 s; y runs beside it |
| the same, 100 s later, both jobs still running past their estimates (the test's driver ends a job only when told to) | `remainingMs: 10000, overrun: true`: a tenth of x's 60 s is 6 s, so the 10 s minimum applies |
| an arm64 demand while bling is lost | `{ blocked: 'x @arm64: bling unreachable' }` |
| `forecastSpec` of x and y on a tree where x is already proven | 20,000 ms, and the real scheduler still has 0 requests |

The same test checks that a forecast leaves the real scheduler's snapshot unchanged and that `explain` prints `expected to end in under a minute (configured times: no run of these suites measured yet), if nothing more urgent arrives`.

### 7.7 How it is printed

`about(ms)` (`src/render.ts:55-62`) rounds, and `basisOf` (`:65-70`) names the source of the times:

| remaining | printed |
|---|---|
| under 1 min | `under a minute` |
| 1 to 10 min | to the minute: `about 4 min` |
| 10 to 57.5 min | to 5 minutes: `about 25 min` |
| beyond | to the quarter hour: `about 1 h 15 min` |

| basis | printed |
|---|---|
| every demand with work left has history | `(measured times)` |
| none has | `(configured times: no run of these suites measured yet)` |
| some have | `(measured, and configured for N of M demands not measured yet)` |
| a job ran past its estimate | `; some of its jobs have run past their estimates` |
| no host can run it | `no estimate: <the job's reason>` |

The estimate appears in four places. **`plan`** contacts no server, so `idleForecast` (`src/plan.ts:122-127`) builds a fresh scheduler of the configuration's server hosts, gives them every `data:` need of the plan (the configuration does not declare which data a host has, and without it every such demand would be unrunnable), and forecasts the plan's request: an estimate on idle hosts at configured times, and said so. **The submission**: the server computes the forecast after listing (`Server.expected`, `src/server.ts:152-161`), and the reply carries the item count and `eta`. **`wait`'s progress line**, each minute, asks the new `estimate` operation. **`explain`** adds a line after the jobs' lines and before `nothing blocked: …` (`src/scheduler.ts:1229-1231`). `status --head` shows it for a running request (section 8). The design rejected computing an estimate inside every `view`, because the dashboard builds views many times a second.

The guide's first session shows the whole trail on the shared server running this branch (request r1310, a test file that asserts two and two make five):

```
$ npm run -s gate -- plan test --base 003b28b
…
  request 1: test worktree: 1 demands, 1 items, about 1 core-minutes; expected under a minute on idle hosts (configured times)
$ npm run -s gate -- test --base 003b28b --detach
…
submitted r1310: test ctk-035/gate-usability: 1 items, expected under a minute (measured times)
$ npm run -s gate -- explain r1310
r1310:
  test/apps/typed @x64, 1 items: running on uu for 1 s, about 6 s left
  expected to end in under a minute (measured times), if nothing more urgent arrives
  nothing blocked: its jobs are running; npm run gate -- wait r1310
```

The verdict came after 0:06. The plan says `configured times` because `plan` never sees the server's history; the submission says `measured times` because the server had run `test/apps/typed @x64` before. The toy repository, whose `test/b` was configured at 1.5 minutes and made to take 70 s, shows the configured case and the switch to measured times once the suites have run:

```
submitted r3: test work: 3 items, expected about 2 min (configured times: no run of these suites measured yet)
…
[1:00] r3: 0 of 3 items have an outcome; under a minute more (configured times: no run of these suites measured yet)
PASS  test work (r3) on tree cfaa415e7940477e after 1:10: 3 items, 3 run, 0 shared, 0 already proven
…
submitted r4: test work: 6 items, expected under a minute (measured times)
```

The plans of this repository for one change to `apps/wasm`, from the diary:

```
request 1: test worktree: 9 demands, 9 items, about 17 core-minutes; expected about 3 min on idle hosts (configured times)
request 1: checkpoint worktree: 15 demands, 15 items, about 63 core-minutes; expected about 7 min on idle hosts (configured times)
request 1: pr worktree: 54 demands, 54 items, about 199 core-minutes; expected about 20 min on idle hosts (configured times); recommended work within 30.0 min
```

### 7.8 Cost and accuracy

**Cost.** A forecast copies the live state, not the evidence, and runs a few hundred steps. The design's goal was a few hundred live jobs in under 200 ms. The test that measures it submits 300 requests from seven requesters over uu and bling and forecasts the last one: `forecast of the last of 300 requests: 98.2 ms, 1140 s ahead` (`CTK_TIMES=1 node --test --test-name-pattern="few hundred" test/scheduler.test.ts`). The test itself asserts a looser bound, 1 s (`test/scheduler.test.ts:595`), so that a slow CI machine does not fail it.

**Accuracy.** The PR's own gate gives one data point on a large request. The submission line said:

```
submitted r1312: pr ctk-035/gate-usability: 5957 items, expected about 25 min (measured times)
```

and the verdict came after 21:08. Because `about 25 min` stands for any forecast from 22.5 to 27.5 minutes, the forecast was between 1.4 and 6.4 minutes longer than the run, that is between 6 % and 30 % of the actual time; the actual 21:08 would itself print as `about 20 min`. PR #31's comparable gate r1011, which also ran all 5,957 items, took 20:41. The sources do not say why the forecast ran long. Two of its stated assumptions can push it that way and were not measured: the history is an average over earlier jobs, whatever the hosts' load was when they ran, and bling's capacity is taken as it was at submission. One request is not enough to calibrate a forecast; it is enough to show the estimate is of the right size, which is what an agent deciding between `wait` and other work needs.

### 7.9 Tests

Five tests (`scheduler`, `cli`, `plan`, `server`, and an assertion in the toy's `test --here` run). With the nine changed sources reverted, all five failed: `TypeError: d.sched.forecast is not a function`, `TypeError: idleForecast is not a function`, and the server test's `actual: undefined, expected: 30` for the reply's item count.

Key points:

- The estimate is the real scheduler run forward on a copy of its live state, so the order of jobs in the forecast comes from the same code as the real order.
- It assumes every item passes, every job takes its estimate and nothing more urgent arrives; the printed text says the last, and names whether the times were measured or configured.
- The copy shares only data that the scheduler never mutates in place, and a test checks that a forecast leaves the real state unchanged.

## 8. Item 6: `status --head`, what is proven about this tree

This section explains what `status --head` lists, why a request on a slightly different tree may count as proof for this one, and how the command decides which event is still missing.

### 8.1 The problem

Three of round 2's four agents ended their sessions without a milestone verdict on the tree they delivered (finding 2): E sent no request, F stopped after a passing `test` with about 48 minutes left, and H's only checkpoint had failed on an older tree. The guide's rule is that work is done when a checkpoint passed on exactly the final tree. Nothing answered, in one command, "what has the gate said about the tree I am about to hand over?". `status` lists requests by requester and worktree, not by tree.

### 8.2 The output, designed first

The brief said "Design the output first", and the design's example became a test of the function that prints it (`headLines`, `src/cli.ts:505-551`). The toy repository after a passing `test`:

```
$ node vendor/gate/bin/gate.ts status --head
tree cfaa415e7940477e: HEAD f407f2c with changes, on work
  test        PASS        r3     after 1:10, 3 items; under a minute ago
proven on this tree: test (r3)
missing: no passing pr on this tree (npm run gate -- pr; sent by the coordinator)
```

The first line names the tree: the one an event command would submit now, HEAD plus the worktree's uncommitted and untracked files (`treeInfo`), so "HEAD, or the working tree if dirty" is one hash. Then one line per request on that tree, sorted by event (test, checkpoint, pr, integrate, timing, sweep, campaign) and newest first within an event, each with the word `status` would give it (`PASS`, `FAIL`, `SUPERSEDED`, `CANCELLED`, `RUNNING`), how long it took, how long ago it ended, a failing request's failing demands, and a running request's progress and estimate. Then what is proven, and what is missing. The command takes no request ids and no `--all` (refused with exit 2, `src/cli.ts:746`), and exits 0, as every reporting command does.

The design's own example listed a superseded checkpoint above a running one, against its own rule of newest first; the build kept the rule and the test checks the example in that order (§7.3a).

### 8.3 Which requests are listed

`headStatus` (`src/cli.ts:568-585`) asks the server for two lists. The first is every request on this exact tree, whoever sent it, because evidence is evidence: a coordinator's `pr` on this tree proves as much as the agent's own. A new request filter, `tree`, returns all of them rather than the usual active-plus-last-ten. The second is this worktree's own ended requests on *other* trees (`every: true`), of which it keeps those whose tree differs from this one only in the configuration's inert directories, marked `(its tree differs only in ttmp/)`.

The comparison is git's: `inertOnly` (`src/cli.ts:555-564`) runs `git diff --name-only -z <their tree> <this tree>` and accepts the pair only if every changed path is under an inert directory. Both tree objects are in the local repository when they were submitted from it, because `treeInfo` writes the worktree's tree with `git write-tree` on a temporary index. A tree that git cannot compare, or a configuration without inert directories, means "not listed": the command can omit a request, never count one wrongly.

### 8.4 Why an inert-only difference keeps a checkpoint

This rule needs an argument, because it relaxes "a checkpoint on exactly the final tree". The argument rests on fingerprints.

A suite's fingerprint hashes the git object ids of the files the suite declares as inputs, its definition, the gate's job code, the hosts' environment for the architecture and the worktree's `.local` scripts (guide §6.1). Evidence is keyed by fingerprint: when an item passes, the server records it as proven for that fingerprint, and a later request whose demand has the same fingerprint takes the item without running it. A directory is inert when no suite reads it. This repository declares `ttmp/` inert (`.gate.d/02-data.ts:58`, `g.inert(['ttmp/'])`), and enforces that no workspace's code names a path under it with a suite of its own, `check/ticket-references` (`.gate.d/10-suites-packages.ts:108-114`); every job also runs in a copy of the tree that holds only the suite's declared inputs, under `strace`.

So when two trees differ only under `ttmp/`, no suite's declared inputs differ, and every suite's fingerprint is the same on both trees. A checkpoint sent again on the second tree would be judged item for item on the same fingerprints, and every item that passed would come from evidence as `already proven`; only items whose fingerprint is not comparable (one ending in `?`) and known failures would run again. The second checkpoint can tell nothing that the first did not. That is the sense in which the first one "proves the same about the tree after it".

The practical reason is the diary. Every agent in this repository writes its diary under `ttmp/` after a checkpoint. With an exact-tree match, that write would make the checkpoint vanish from `status --head`, and `missing:` would tell the agent to send a checkpoint again for a Markdown file. The implementer flagged the guide's sentence as "a policy statement for the coordinator to confirm"; the coordinator accepted it with the reason it now gives: "A checkpoint whose tree differs only in inert directories counts, because the fingerprints are what the evidence rests on." The guide's §8.9 shows the toy after writing notes under `ttmp/`:

```
$ node vendor/gate/bin/gate.ts status --head
tree f2dc1ca365b7c91e: HEAD f407f2c with changes, on work
  test        PASS        r3     after 1:10, 3 items; under a minute ago (its tree differs only in ttmp/)
proven on this tree: test (r3)
missing: no passing pr on this tree (npm run gate -- pr; sent by the coordinator)
```

The tree hash changed (`cfaa415e…` to `f2dc1ca3…`), and r3 still counts. The relaxation is limited to the worktree's own requests; another requester's request on a nearby tree is not listed.

| alternative | why not |
|---|---|
| exact tree only | every diary edit after a checkpoint hides it, and `missing:` asks for a checkpoint of a Markdown file |
| evidence item by item: are this tree's demands' fingerprints all proven? | more precise, but needs the plan, the toolchains and the server's evidence for every suite; the question an agent asks is whether its checkpoint passed on this tree |
| exit 1 when something is missing | `status` is a reporting command; the `missing:` line is the answer |

### 8.5 Proven, missing, and the ladder

`proven on this tree:` lists, for each event, the newest request that ended `done`, was judged to pass by this checkout's suites (as `status` judges it), and was not narrowed with `--suites`. A narrowed request ran part of the event's plan, so it is marked `(--suites …: not the event's whole plan)` and proves nothing; `--also` only adds, so it counts. The event commands now record what `--suites` and `--also` asked for in the request (`RequestSpec.selection`, `src/cli.ts:350`).

`missing:` climbs an ordered list of events, test → checkpoint → pr, which the code calls the ladder (`LADDER`, `src/cli.ts:486`). It finds the highest rung with a passing whole-plan request and names the next one, with who sends it; if a request of that event is running, it names it with its `wait` command:

```ts
const top = Math.max(-1, ...ladder.map((r, i) => (proof.has(r.event) ? i : -1)));
if (top === ladder.length - 1) out.push(`missing: nothing: ${ladder[top]!.event} passed on this tree (${proof.get(ladder[top]!.event)!.v.id})`);
else {
  const next = ladder[top + 1]!;
  const running = sorted.find(e => e.v.event === next.event && e.v.state === 'active');
  const how = running ? `${running.v.id} is running: npm run gate -- wait ${running.v.id}` : `npm run gate -- ${next.event}`;
  out.push(`missing: no passing ${next.event} on this tree (${how}; sent by ${next.sentBy})`);
}
```

The first version hard-coded this repository's ladder and its wording: at a passing checkpoint it printed `missing: nothing an agent sends: a checkpoint passed on this tree (r3); pr is the coordinator's`. Capturing the guide's examples showed the flaw. The guide's toy repository declares only `test` and `pr`, and `missing:` told it to send a `checkpoint` it does not have. Commit 2e82407 builds the ladder from the configuration: `ladderOf` (`src/cli.ts:495`) keeps the events among test, checkpoint and pr that the configuration declares, and takes each one's `sentBy` from the event's declaration. In this repository, when `missing:` names `pr`, sent by the coordinator, an agent's part is done.

### 8.6 Compatibility and tests

An old server ignores the `tree` and `every` filters and returns its usual list; the client filters by tree itself (`src/cli.ts:573`), so the answer is a subset, never wrong. Tests: `cli.test.ts` checks the text for nothing, a passing test with a running checkpoint, a passing checkpoint, a narrowed test, a superseded checkpoint and another requester's pr; `server.test.ts` checks that `requests({tree})` returns all 12 requests on a tree; `toy.test.ts` runs a real server on a socket with real git trees, one exact, one differing only in `ttmp/`, and two that must not be listed. With the fix reverted: `TypeError: headLines is not a function`, the tree filter ignored, and `status --head` exiting 2. After 2e82407, the old `src/cli.ts` fails the toy test on the ladder: it expects `missing: no passing pr on this tree (npm run gate -- pr; sent by the coordinator)`.

Key points:

- `status --head` answers "what is proven about the tree I would submit now", by event, with every requester's requests on that exact tree.
- A request of this worktree on a tree that differs only in inert directories counts, because no suite reads those directories, so every fingerprint, and therefore every piece of evidence, is the same.
- `missing:` names the next event of the configuration's own ladder and who sends it.

## 9. Item 7: a test that waited for a time instead of a condition

### 9.1 The failure

GitHub CI run 48110414908, on a branch that changed only documentation, failed `test/remote.test.ts`'s "remote: a preempted job keeps what it finished; the rest runs in a new job" with `AssertionError: the slow suite ran in 1 jobs`. It had passed on main's CI before. The test submits a preemptible `pr` job of 20 items at 400 ms each on all four cores, then a `test` that needs one core, which preempts the `pr` job after waiting `preempt.afterMs` (2 s); it checks that the preempted job kept what it finished and that the rest ran in a second job. Between the two submissions it slept:

```ts
const pr = await remote.submit(request('pr', [demand('slow', { cores: 4, preemptible: true, itemize: true })], 'bo'));
await new Promise(r => setTimeout(r, 1_500));
const t = await remote.submit(request('test', [demand('listed', { inputs: 'y' })]));
```

### 9.2 Why a fixed sleep makes a test flaky

A sleep followed by an assertion is a claim about speed: that within 1.5 s, a sequence of asynchronous steps the test does not control will have reached a particular state. Here the steps are the scheduler starting the job, the executor spawning `node` with the job agent, node loading it, the agent writing `status.json`, and the runner starting its items. On a fast machine the claim holds. On a slower CI runner it may not, and the test then observes a state it was not written for and fails, whether or not the change is correct. The failure depends on the machine, not on the change. (In this case the state it reached also exposed a real defect, which section 10 covers.)

Waiting for the condition the sleep stood for removes the dependence: a slower machine makes the test take longer, never take a different path. The new helper says this in its comment, "a loaded machine takes longer, never differently" (`test/sched-helpers.ts:66-70`):

```ts
export async function until(what: string, ok: () => boolean, state: () => string = () => '', ms = 60_000): Promise<void> {
  for (const t0 = Date.now(); !ok(); await new Promise(r => setTimeout(r, 20))) if (Date.now() - t0 > ms) throw new Error(`waited ${ms / 1000} s for ${what}${state() ? `; ${state()}` : ''}`);
}
```

It polls every 20 ms, and on timeout it fails with what it waited for and what it saw (here, the jobs, their states and line counts).

The converse matters for deciding which sleeps to keep. A sleep is safe when a slower machine can only make its assertion more true. `lock.test.ts:21` sleeps 60 ms and then asserts that a waiter is still waiting; a slower machine cannot make the waiter stop waiting. `dash.test.ts:206` sleeps 30 ms only so that two clock readings differ. Both stayed.

### 9.3 Reproducing the failure

A timeline probe of the unchanged test on the development machine showed the slow job running at 250 ms, preempted at about 3.7 s, and done with 8 of 20 items; the continuation ran the rest. Reproducing CI's failure took three attempts:

| attempt | result |
|---|---|
| six CPU burners pinned to one core, the test on the same core | passed in 11.2 s |
| a slow `node` for everything the executor runs | passed: the item listing was slowed too, so the whole timeline shifted (the `pr` submitted at 4.1 s, the `test` at 9.7 s, then the preemption) |
| a slow `node` for job agents only: `case "$*" in *--job*) sleep 4;; esac; exec node "$@"` | failed with CI's message: `AssertionError [ERR_ASSERTION]: the slow suite ran in 1 jobs` |

The probe under the third setup showed the mechanism: `[4007] j2 slow stopping, j4 listed queued; done 0/20; preemptions 1` and, much later, `[12525] j2 slow done, j4 listed running; done 20/20`. The scheduler preempted the job at 4.0 s, before its agent existed. The stop reached no process, and the job ran all 20 items to the end. One job, no continuation. Only a slow start of the job agent, with a quick lister, reproduced CI's failure; general load did not.

### 9.4 The fix

The condition the 1.5 s stood for is "the slow job's agent is up and has items left to lose". The scheduler's counts do not show it, because the scheduler counts items only when a job ends; the streamed item lines are in the Remote's per-job lines file. The test now waits for the slow job to be `running` with between 1 and 19 item lines (`test/remote.test.ts:150-159`). One item line means the agent has a process; at 400 ms per item and a 20 ms poll, the condition is first true with about 19 items, 7.6 s of work, left against the test's 2 s preemption delay.

The same pattern was found and fixed in three more tests: the lost-host test in `remote.test.ts` (a sleep before dropping the executor and one before asserting the host is lost), its toolchain test (a 200 ms sleep for the executor's hello), and `local.test.ts`'s superseded-process test (a sleep for the job to run and one for it to end). Under the 4 s slow agent the fixed tests pass: the preemption test in 22.4 s, the lost-host test in 18.0 s, the toolchain test in 5.2 s.

The fixed test no longer exercises the window in which the job had no process. That window was a real behaviour of the executor, not an artefact of the test, and the implementer reported it rather than leaving it hidden. It is item 8.

## 10. Item 8: a stop asked while a job's agent starts

This section explains why a stop could be lost for up to ten seconds, how a file in the job's directory closes the window on both sides, and why no ordering of the two sides can lose the stop.

### 10.1 The mechanism

The executor stops a job by signalling the process group of the pid that the job's agent wrote in `status.json` (`src/hostd.ts:235-249` and `:251-253` on main). The agent writes that file only once node has loaded it (`job.ts:163` on main). A stop asked earlier, a preemption, a cancel or a supersession, read no pid and signalled nothing. The executor's only other mechanism was the escalation: `killAt`, a SIGKILL ten seconds after the stop was asked (`src/hostd.ts:248`). Meanwhile the job ran, and could finish.

```mermaid
sequenceDiagram
  participant S as scheduler
  participant H as executor (hostd)
  participant A as job agent (job.ts)
  S->>H: start j2
  H->>A: spawn node agent.ts --job DIR (detached)
  Note over A: node is still loading
  S->>H: stop j2 (preempted)
  H->>H: read DIR/status.json: absent, no signal; killAt = now + 10 s
  A->>A: write status.json, then install signal handlers
  A->>A: run the items
  alt the job ends within 10 s
    A->>H: end.json: done, every item (the stop had no effect)
  else it does not
    H->>A: SIGKILL: an infra end, "died without an end"
  end
```

Both outcomes were seen. In item 7's probe, the preempted job ended `done` with all 20 items at 12.5 s; until then it held its four cores, and the job that had preempted it stayed queued. In item 8's test before the fix, a cancelled job ended after 10.6 s with `{"exit":null,"signal":"SIGKILL","timedOut":false,"ms":0,"infra":"the job's agent (pid 589975) died without an end"}`: an infrastructure failure, where a clean `stopped` was asked for.

The design found a second, smaller window in `job.ts` itself: on main it wrote `status.json` (line 163) before installing its SIGTERM handler (lines 168-172). A SIGTERM between the two killed node by the signal's default action, with no `end.json`, which the executor recorded as `infra` rather than `stopped`.

### 10.2 The design: a stop kept where both sides look

The request to stop is written to the job's directory, and each side checks for the other's file after writing its own (design §7c.2):

- **The executor** (`src/hostd.ts:239-262`) writes `DIR/stop`, holding `{"at": …, "signal": "SIGTERM"}`, *before* it reads the pid. If the pid is known it signals and records `stopSent`. If not, the stop stays in the file, and `poll`, which runs every 300 ms (`src/hostd.ts:137`), signals the job once as soon as its pid appears (`src/hostd.ts:291-297`).
- **The agent** (`job.ts:169-179`) installs its SIGTERM, SIGINT and SIGHUP handlers *before* it writes `status.json`, and reads `DIR/stop` *after* writing it. A stop found there is treated as a SIGTERM: the agent ends at once with `stopped`, before it prepares the tree or runs anything (`job.ts:193-194`).

```ts
// job.ts: a stop is a SIGTERM once the pid is known, or the executor's stop file before
let stopped = false;
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
  process.on(sig, () => {
    stopped = true;
    stopAll();
  });
writeFileSync(join(dir, 'status.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
if (existsSync(join(dir, 'stop'))) stopped = true;
```

### 10.3 Why the stop cannot be lost

Name the four operations. The executor writes `stop` (E1), then reads `status.json` (E2). The agent, with its handlers already installed, writes `status.json` (A1), then reads `stop` (A2). Each side's two operations happen in program order: E1 before E2, A1 before A2.

| what E2 sees | what follows | who stops the job |
|---|---|---|
| no pid | E2 came before A1, so E1 < E2 < A1 < A2 | the agent: A2 finds the `stop` file |
| a pid | A1 came before E2; the handlers were installed before A1 | the executor: its SIGTERM reaches an installed handler |

There is no third case, and both can happen at once without harm, since setting `stopped` twice is the same as once. The executor's `poll` adds a second chance on its side when its read came too early. It also covers trees whose own `job.ts` predates the file, since jobs run the tree's copy: such an agent never reads `stop`, but the executor signals it once its pid appears.

The SIGKILL escalation is unchanged: ten seconds after the stop is asked, if the job has not ended. Nothing changes in the link protocol, the scheduler or the end file; a job stopped this way ends `stopped`, exactly like one signalled while it runs.

| alternative | why not |
|---|---|
| send the signal again until a pid appears, without a file | covers only the executor's side, and is lost if the executor restarts |
| record the spawned pid (`child.pid`; the agent is its own group) | the pid is known at spawn, but the agent's handlers are not yet installed, so a signal kills it with no end |
| a shorter SIGKILL delay | kills jobs that are stopping cleanly |

### 10.4 The test

"a job stopped while its agent starts ends stopped at once, not after the SIGKILL" (`test/remote.test.ts:535-565`) gives the executor a `node` wrapper that starts job agents 2 s late (listing is not delayed). It waits for the job's directory to hold `job.json`, checks that `status.json` is not there yet, cancels the request, and waits for `end.json`. It requires `stopped: true`, an end within 6 s of the cancel, and no item lines:

```ts
await until("the slow job's directory on the host", () => job()?.state === 'running' && !!dir() && existsSync(join(dir()!, 'job.json')), () => jobsOf(remote, root));
// its agent is not up yet: no status.json, so no pid to signal
assert.ok(!existsSync(join(dir()!, 'status.json')), 'the stop comes before the agent has a pid');
const t0 = Date.now();
remote.cancel(id);
await until('the job to end', () => existsSync(join(dir()!, 'end.json')), () => jobsOf(remote, root), 20_000);
```

Before the fix it failed after 10.6 s with the SIGKILL end quoted above; after it, it passed in 2.3 s (`2318.509762ms`). Two half-checks separate the sides: with the old `job.ts` and the new `hostd.ts` it passes in 2.5 s (the executor's `poll` delivers the stop), and with the old `hostd.ts` it fails after 10.6 s. The test's first version looked for the job's directory as soon as the scheduler said `running` and failed, `the stop comes before the agent has a pid`, because the directory did not exist yet: the start reaches the executor asynchronously. Waiting for `job.json` fixed it.

Key points:

- The executor learned a job's pid only from a file the agent writes after node loads, so a stop asked before then signalled nothing for up to ten seconds.
- The stop is now a file in the job's directory, and each side reads the other's file after writing its own, so one of them always sees the other.
- Older trees are covered by the executor delivering a pending stop once the pid appears.

## 11. The protocol additions and compatibility

The PR adds two socket operations and several optional fields. The design's first rule, that a new client works with an old server and a new server with old trees, is implemented at each one:

| addition | where | with an old server, or an old tree |
|---|---|---|
| op `job`: `{"op":"job","id":"j7","by":{…}}` → `{"request":"r3","requests":["r3","r5"]}` | `src/server.ts:135-149, 203` | `unknown op job`: the client prints `log REQUEST --job jN` as the form to use (`src/cli.ts:142`) |
| op `estimate`: `{"op":"estimate","id":"r7"}` → `{"eta":{…}\|null}` | `src/server.ts:204-207` | the client gets `null` (`src/client.ts:76-79`): the progress line as before |
| submit reply gains `items` and `eta` | `src/server.ts:152-161, 193` | absent: `submitted rN: EVENT TASK`, as before |
| `RequestFilter.tree`, `.every` | `src/types.ts:398-402` | ignored: the client filters by tree itself (`src/cli.ts:573`) |
| `RequestSpec.selection`, `RequestView.selection` | `src/types.ts:134, 336`; `src/cli.ts:350` | used by `status --head` to mark narrowed requests |
| `RequestView.supersededBy` | `src/types.ts:339` | absent: `SUPERSEDED` without `by rN` (`src/render.ts:21`) |
| `ItemResult.unreported`, `LedgerLine.unreported` | `src/types.ts:311, 385` | absent: items print one by one, as before |
| `end.json`'s `firstError` | `job.ts:297-298`; `src/types.ts:285` | a tree's older `job.ts` writes none: `did not report: exited 1`, without the line |
| a job directory's `stop` file | `src/hostd.ts:244`; `job.ts:179` | an older `job.ts` never reads it; the executor's `poll` delivers it |

Before the PR gate the coordinator restarted the server on uu from the branch (at 003b28b). The last commit, c34a397, changed only the user guide and the diary. Since PR #31, a `pr` request records the gate code the server runs, and is refused when the branch changes gate code the server does not run; by `src/code.ts`'s definition, documentation and Markdown are not gate code, so the server's code still matched.

## 12. How the docs kept up

The implementer's brief said not to edit `docs/user-guide.md`, because CTK-034 was rewriting it; the diary's Step 9 listed, item by item, what the guide should say. When #33 merged, the coordinator asked for three more steps on this branch: merge main, update the new guide "in its current structure" with "real output only, captured from your branch", and fix the executor bug.

**The merge** (f86a467) had six conflicts, one in `README.md` and five in `docs/cli.md`; `scheduler.md` merged cleanly. Main had changed only documentation, so no code needed resolving. Each region kept both sides: main's history-free text, with this branch's new behaviour added in the same voice. One sentence that said "from before CTK-035" became "an older copy of the gate", since #33 had removed ticket numbers from every gate document.

**The guide** changed in its own chapters, with no new file: §1.3 (the plan's estimate), §4.4 (the `--suites` warning, in prose and in both `--suites` examples), §7.3 (what `status`, `wait`, `ledger` and `explain` say about a superseded request), §8.6 (the estimates, measured vs configured), §8.7 (the ledger's order, the dead job listed and whole, `log j2`), §8.9 (`status --head` as the check of "done", and inert directories), three troubleshooting entries in chapter 13, the chapter 8 summary, the glossary, and all 15 `plan` examples.

**The examples** come from two scripts committed in the ticket:

- `scripts/01-guide-plan-examples.sh` reruns every `plan` example of the guide, `cli.md` and the README in the setup each describes: this repository, this repository with the guide's task scripts linked, or the guide's toy repository. Every request line's prefix (demands, items, core-minutes) matched the guide's; only the expected time was new. Two examples that run through several commands on one tree kept their tree and fingerprints, and only their request lines were replaced.
- `scripts/02-guide-server-examples.sh` gives the toy repository a gated server of its own on a temporary socket, through two `.local` scripts: one declares the server (ssh to localhost, `ttmp/` inert), the other makes `test/b`'s runner take 70 s. Three parts capture the estimates, a superseded request and `status --head`; a runner that dies before its first line and `log JOB`; and the same for a suite run whole. The shared server was not touched.

Capturing failed three times on the way, and the diary records each: `ConfigError: 03-slow-b.local.mjs: suite test/b: replace of a suite nobody declared` (the file loaded before the suite's declaration; renamed to `15-`); `gate: no request r2` (job ids share the request counter, r1, j2, r3; the script now reads ids from the submissions); and a first full capture in a directory whose path contained the ticket number, rerun in `/tmp/guide` so that no ticket number appears in the guide.

Capturing also found three defects in the code, fixed in 2e82407: `status --head` named a `checkpoint` to a configuration without one (section 8.5); the `ledger` of a superseded request pointed at `log`, though its never-run items have no job and no log (`src/cli.ts:703-705`); and `log` folded exactly three items with an ellipsis.

**The first session** (§1.3, and its follow-ups in §8.6 and §8.7) had come from the shared server running main's code, so it lacked the estimates. Once the server ran this branch, the implementer sent one `test` (r1310) with the session's deliberate failure recreated as a temporary file, refreshed every block of that narrative from the same request so that one id and one tree run through it, and removed the file.

## 13. The PR gate

The PR's gate ran on the final tree with the server running the branch's code:

```
submitted r1312: pr ctk-035/gate-usability: 5957 items, expected about 25 min (measured times)
PASS  pr ctk-035/gate-usability (r1312) on tree b1fb818fd9e7aa8c after 21:08: 5957 items, 5957 run, 0 shared, 0 already proven
```

Every item ran, and none came from evidence. The reason is the fingerprint. The gate's job code, the files every job runs through (`HARNESS_FILES`, `inputs.ts:81`: `agent`, `enforce`, `inputs`, `items`, `job`, `lock`, `prepare`, `proc`, `reap`, `records`, `reporter`, `select`, `roots`, `types`, `verdict`), is part of every suite's fingerprint. This PR changes two of them, `job.ts` (items 1 and 8) and `prepare.ts` (item 1), so every fingerprint changed and no earlier evidence applied. PR #31, which changed the job harness and the root package files, ran all 5,957 items in its first gate, r1011, in 20:41. PR #33, which changed no code, ran 2,744 and took 3,213 from evidence, in 3:38.

Locally, `npm test` in `tools/gate` went from 189 of 189 to 212 of 212; the type-check is clean and the doc tests pass (5 of 5). When this report was written, GitHub's checks (`test`, `gb-firmware`) were pending and an automated review was running; the PR had no review comments.

### 13.1 After review: three more fixes, and a second PR gate

The PR's first CI run and its automated review found three more problems. All three were fixed in the PR before it merged (as 9f3b7f5), each designed in the design doc first and each with a test that fails without its fix. `npm test` in `tools/gate` went to 216 of 216.

- **`status --head` compares the configuration** (fcf11a2). This closes the first edge case of §14 below. A request counts only when the configuration hash it was planned with equals the checkout's. That covers an edited `.local` script under `ttmp/`, and also a `.local` link added, removed or re-pointed, which changes the configuration without changing the tree hash at all, since links are git-ignored.
- **The tree hash keeps git's racy-clean check** (ecd5fbd), a fingerprint correctness fix to a bug that predates the PR.
  - **The bug:** `treeInfo` (`cache.ts:33`) copied the real index with `copyFileSync`, so the copy had a new mtime. Git re-hashes an index entry whose mtime is not older than the index file's own mtime; with the copy's new mtime that check never fired. A same-size edit within one filesystem timestamp tick of the last index write was therefore taken as clean.
  - **The fix:** the copy now gets the real index's mtime, rounded down to the second.
  - **How it was found:** the new `status --head` toy test failed in CI with `2 !== 3` distinct tree hashes.
  - **The test** is deterministic: it sets the file's and the index's mtimes directly. Whether that mechanism caused the CI failure is not established, because CI ran a newer git (2.56.1) than the development machine (2.43.0).
- **A `pr` counts only with its whole submission** (d67b99a), from review comment 4845376918.
  - **The gap:** at `pr`, `plan()` also sends one `campaign` request per campaign the change reaches, and the command passes only if all of them pass.
  - **The fix:** each request now records its submission (`RequestSpec.submission`), and `status --head` proves an event only when every request of its newest submission passed.

The second edge case of §14 (an old `job.ts` ending a stop delivered during start-up as `infra`) was confirmed by reading `job.ts` at 0f28126 and recorded as a known limit in design §7c.3a; nothing needs fixing.

The server on uu was restarted from the final head, and the PR's gate ran again:

```
submitted r1367: pr ctk-035/gate-usability: 5957 items, expected about 4 min (measured times)
PASS  pr ctk-035/gate-usability (r1367) on tree dedccac0526994b7 after 3:45: 5957 items, 2745 run, 0 shared, 3212 already proven
```

The review fixes changed `cache.ts`, `src/types.ts`, `src/cli.ts` and `src/scheduler.ts`. None of them is in `HARNESS_FILES` (`types` there is the job's `types.ts`, not the server's `src/types.ts`), so suites whose inputs did not change kept their evidence from r1312. That makes the forecast's second calibration point: `about 4 min` against 3:45.

## 14. What is left

**Two of the judge's suggestions were not built.** For finding 1, a note at submission when a checkpoint is sent while the task's latest `test` failed (`your last test r1138 failed: …; checkpoint is for a working state`). For finding 2, a hint after a passing `test`: `a milestone? npm run gate -- checkpoint --base …`. `status --head` answers the question after the fact; neither note exists before it.

**The first error line is a heuristic.** `FIRST_ERROR` matches `error:` anywhere in a line, case-insensitive, so a runner that prints a harmless `error:` line before it dies would have that line chosen (the diary's "second pair of eyes"). And a failed type-check suite, which reports through its exit code and is a `fail`, has a `firstError` in its `end.json` that no ledger line shows yet.

**The forecast has two calibration points.** r1312's `about 25 min` against 21:08, and r1367's `about 4 min` against 3:45 (§13.1). Whether the forecast runs long in general, and whether the history's 0.3 weight or the capacity assumption causes it, would take the server's submissions and verdicts over many requests. The design also suggests showing each active request's forecast on the dashboard, which a 98 ms forecast makes affordable.

**Two edge cases from reading the code, not covered by a test.** Both are this report's reading, not findings of the PR's authors.

- A worktree's `.local` scripts are part of every fingerprint, through a hash of their contents (`config.ts:424,446`; `src/inputs.ts:59`). A `.local` link usually points into the ticket's `gate/` folder, under the inert `ttmp/`. If such a script is edited after a checkpoint, the new tree differs from the checkpoint's only under `ttmp/`, so `status --head` counts the checkpoint, although every fingerprint of a request from that worktree has changed.
- For a tree whose `job.ts` predates the PR, the old window between writing `status.json` and installing the handlers is still there, and the executor's `poll`, which signals a pending stop as soon as the pid appears, can land in it; the job then ends `infra` rather than `stopped`, as such a job could before. The half-check with the old `job.ts` passed; the window is a few synchronous statements wide.

**Ticket names in generated docs.** The previous report noted that `config-api.md:160` and `:290` name CTK-029, and that fixing them means editing doc comments in `types.ts`, a harness file, which moves every fingerprint; it left them "for a code change that touches `types.ts` anyway". This PR moved every fingerprint by changing `job.ts` and `prepare.ts`, so that cost was paid here, and the two lines are unchanged.

**Whether the agents' behaviour changes.** The comparison of rounds still detected polling (F, G, H) and final states without a checkpoint (E, F, H) in round 2. This PR gives an agent a time to wait for and one command for "done", and the guide tells it to use both. A later round of the experiment, on a base that includes both PRs, would measure that with the same detectors.

## Sources

- PR #34: https://github.com/go-go-golems/compiler-toolkit/pull/34 (merged as 9f3b7f5 on 2026-12-08, final head 98a7bea; first head c34a397; its body is the source for r1312's submission line and verdict, and for the test counts)
- CTK-035 on `ctk-035/gate-usability`, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-usability`, `ttmp/2026/12/08/CTK-035--gated-usability-fixes-from-round-2-one-line-per-job-that-died-suites-warning-log-by-job-id-superseded-status-etas-status-head/`:
  - `design-doc/01-six-usability-fixes-design.md` (§2-§7 per item, "As built" §6.5a and §7.3a, §7b the flaky test, §7c the late stop)
  - `log/01-diary-implementation.md` (Steps 1-13: evidence, the reverted-fix checks and their outputs, the reproductions, the merge, the captures)
  - `scripts/01-guide-plan-examples.sh`, `scripts/02-guide-server-examples.sh`
- Code at the branch head, and at main's 0f28126 for the causes: `tools/gate/src/{scheduler,cli,plan,verdict,render,remote,server,client,hostd,dash,types}.ts`, `tools/gate/{job,prepare,inputs,config}.ts`; tests `test/{remote,scheduler,sched-helpers,cli,plan,server,toy}.test.ts`; `.gate.d/02-data.ts`, `.gate.d/10-suites-packages.ts`
- `tools/gate/docs/user-guide.md` §1.3, §4.4, §6.1, §7.3, §8.6, §8.7, §8.9, ch. 13; `docs/scheduler.md`
- CTK-031 round 2 on `ctk-031/experiment` (`ttmp/2026/12/07/CTK-031--eh-experiment-…/`): `results/round-2/judge/findings.md`, `results/round-2/comparison-r1-r2.md`, `log/04-diary-coordinator-round-2.md`
- Earlier reports in this vault: PR #31 (r1011's 20:41) and PR #33 (r1299's 3:38, `config-api.md:160,290`)
