---
title: "gated's user guide as a textbook: the model first, two checkpoint rules, seeds as items, and every output from a real run"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-034/user-guide
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/33
tickets: [CTK-034, CTK-031]
tags: [compiler-toolkit, testing, documentation, tooling, agents, ci, project-report]
status: pr-open
---

# gated's user guide as a textbook

PR #33 (CTK-034, branch `ctk-034/user-guide`, open) rewrites one document: `tools/gate/docs/user-guide.md`, the user guide of the gate through which every test of the compiler-toolkit repository runs. The new guide has 2,050 lines in fourteen chapters and a glossary. It replaces a guide of 1,017 lines in eleven sections, in place. The PR changes 17 files (+2,911 −703) and no code. Besides the guide, it removes history from the gate's other documents (`README.md`, `cli.md`, `config-api.md`, `scheduler.md`, `dashboard.md`), corrects the places where they disagreed with the code, changes one rule in the repository's `AGENTS.md`, and adds the ticket's design, diaries and the scripts that produced the guide's examples.

The work had two causes. The user asked for a "generic" guide written as a textbook. And round 2 of CTK-031's experiment, in which four coding agents worked against the gate after PR #31 had changed it, ended with a blind judge's finding that the gate itself behaved correctly: "every surprising output I traced matches the code". Most of what the agents lost came from when they sent which request and how they waited for it. That is knowledge about a workflow, and its place is the user guide.

Section 1 gives the vocabulary. Section 2 explains why the guide was rewritten rather than amended. Section 3 describes the guide's design: its reader, the order of its chapters, what it leaves to the reference pages, and the constraints the code put on it. Section 4 walks through the chapters, with the most depth on chapter 8 (the working loop) and chapter 10 (task-specific gate setups). Section 5 explains how every example was produced by running it, section 6 lists the disagreements between the docs and the code and how each was settled, section 7 covers the PR's gate, and section 8 what is left.

**Headline numbers:**

| | |
|---|---|
| the guide | 2,050 lines: 14 chapters and a glossary of 34 terms; the old guide had 1,017 lines in 11 sections |
| the PR | 17 files, +2,911 −703, 11 commits; no change to the gate's code |
| the evidence behind it | CTK-031 round 2: 4 agents, 1 hour each, 11 findings by a blind judge, "no gate behaviour bug"; the costliest findings were a checkpoint sent on a failing tree (one agent waited 11:45 for it, about 45 % of its session) and three of four final trees left without a milestone verdict |
| real output | 3 requests to the shared server (r1265, r1293, r1297), a toy repository run with `--here` on the laptop, and `plan` (which contacts no server) |
| doc/code disagreements | 8 found by reading the code (7 in the author's list, plus the `timing` rule), and 3 claims of the first draft corrected; 5 settled by changing the docs or the toy's script, 3 left where they live in code or configuration |
| the doc tests | `selfcontained`, `suite-of-your-own`, `refs` in `tools/gate`: 8 of 8 |
| PR gate r1299 | PASS after 3:38: 5,957 items, 2,744 run, 0 shared, **3,213 already proven** |

> [!summary]
> - **Workflow knowledge, not gate bugs.** Round 2's judge traced every surprising output to code that was working as written. The agents' costs came from checkpointing before a passing `test`, never proving the final tree, using `--suites` where `--also` was meant, and polling instead of waiting. The guide states each as a rule with its reason, in one chapter (8), and both its opening and `AGENTS.md` tell a newcomer to read chapters 1 and 8 first.
> - **A textbook, not a history.** The model comes first (chapters 1 to 7), the daily practice after (8 to 13). The guide has no ticket numbers, dates, run numbers or stories of past agents: a rule carries its reason, not the incident that taught it. Reference material goes to the existing reference pages, which lost their history too. No new document was created.
> - **A configuration is a program.** Chapter 10, written at the user's request, teaches task-specific gate setups: a ticket script with a regression suite, a computed conformance subset, a joined row, pinned data, and randomized checks in which the seed is the item.
> - **Every output is real.** Each command output in the guide was captured by running the command, and the scripts that set up the examples are committed in the ticket.

The previous report in this series covers PR #31, whose changes round 2 measured: [[PROJECT REPORT - compiler-toolkit - gated After the EH Experiment - 18 Fixes Ranked by Four Agents' Evidence, and a Server-Code Check That Refused This PR's First Gate - A Technical Deep Dive]]. Its §2 describes round 1 of the experiment and its §10 the design of round 2. The report on PR #28, which introduced gated, explains the scheduler in depth: [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]].

## 1. The vocabulary

The gate is the repository's test system. `npm run gate -- EVENT` in a git worktree plans what the event needs, uploads the worktree, submits it to one shared server, and judges the result. The rest of the report uses these terms, which are also the guide's.

- A **suite** is one check of the repository: a command, the directory it runs in, the architectures it runs on, what it reads, and what it must pass. `test/apps/c` (apps/c's `npm test`) and `spec/native` (the WebAssembly specification's scripts compiled by the native backend) are suites.
- An **item** is the smallest unit a suite reports on: a specification script, a corpus program, a seed. A suite's **lister** prints its items. A suite without a lister is one item.
- A **record** is the counts of one *record key* (`checks-off`, `v1`, `seeds`), summed from the item lines a runner writes. A suite's expectations are minimum counts per key.
- An **event** is the reason for a request: `test` while iterating, `checkpoint` at a milestone, `pr` on a pull request's final tree, `integrate` on a combined branch, and `timing`, `sweep` and `campaign`. The repository's event table (`.gate.d/90-events.ts`) says what each event runs.
- A **demand** is one suite on one architecture that a request needs, such as `test/apps/typed @x64`. The server runs demands as **jobs** on **hosts**: uu (x86-64, twelve cores) and bling (AArch64, four cores, shared with other projects).
- A **request** is one submission, numbered by the server (`r1265`). It names a **requester** (by default the worktree's directory name) and a **task** (by default the branch).
- A suite's **fingerprint** hashes everything its result depends on. An item that passed is **evidence** for its fingerprint for seven days, and a later request with the same fingerprint takes it as **already proven**. A trailing `?` on a fingerprint means a part of it is unknown.
- Every job runs **enforced**: in a copy of the tree that holds only the suite's declared inputs, under `strace`. A read of any other file of the tree is a **read outside its inputs** and fails the job.
- `.gate.d/` holds the repository's configuration: numbered TypeScript scripts that declare suites, hosts and events through a `GateConfig` object conventionally named `g`. A **`.local` link** is a worktree's own script, kept in a ticket's `gate/` folder and linked into `.gate.d/` for the life of a branch.
- **Supersession:** a new request from the same requester for the same task and event ends the older one if it is still active.
- `--here` runs a request on the local machine without the server. The **coordinator** is the agent (or person) who opens pull requests and sends `pr`; the other agents send `test` and `checkpoint`.

## 2. Why a rewrite

### 2.1 Round 2: what PR #31 fixed, and what remained

CTK-031's experiment studies the gate, not the agents. Four coding agents, each in its own worktree, implement WebAssembly exception handling against the one gate server; afterwards a blind judge reads their transcripts, the server's records and the gate's source, and reports what the gate cost them. Round 1 produced 18 findings, and PR #31 (CTK-033) changed the gate to address them. Round 2 repeated the experiment on the changed gate with the same four configurations (letters E to H this time), the same brief, a one-hour budget and no continuation turn. A comparison script (`20-compare-rounds.mjs`) ran a detector for each of round 1's findings over both rounds.

The comparison shows what PR #31 removed. These round-1 findings appear in no round-2 cell (round 1's agents, whole turn, by the comparison's detectors):

| round-1 finding | round 1 | round 2 |
|---|---|---|
| a new `g.fetch` name can never run | A C D | none |
| failure detail only in a remote job log | A B C D | none |
| adding a suite to an event needs a script numbered after `90-events.ts` | C D | none |
| a branch's failing fetch counts as a host fault | D | none |
| `no record (expected …)` does not name the keys there are | A B D | none |
| server commands ignore unknown flags | A B D | none |

Two per-cell counts from the same detectors show the same thing. Round 1's agents made 17, 15, 4 and 2 ssh calls into gated's state directories on the test machines to read job logs; round 2's made none, because `npm run gate -- log ID` now reads them. Round 1 had requests that could never run (1, 2, 1 and 0 per cell); round 2 had none.

What remained is different in kind. The round-2 judge's summary:

> I found no gate behaviour bug: every surprising output I traced matches the code. On the gate side there are two CLI-output clarity problems (#3, #6) and four docs gaps (#7, #8, #10, #11). Most of the agents' cost came from how they sequenced events (when they checkpointed) and how they waited.

Four of the five highest-ranked findings were about practice (the fifth, the form in which a job that died before reporting is shown, is about the CLI's output):

- **A checkpoint on a tree that had not passed a `test`** (finding 1, agents H and G). H's `test` r1138 failed, among others on `typecheck/apps/c`, and H never read its log. At 15:11:26, two minutes after that verdict, H sent checkpoint r1195, which ran 1,326 items and failed after 11:45; by H's own friction log, the type-checks of apps/c and two other workspaces failed because `WasmModule.tags` was now required and the C front end's synthetic module did not initialize it. H spent about twelve minutes waiting for it, about 45 % of its session. G's first request of the session was a checkpoint, r1174, sent before any `test`; a later request superseded it after one item had run in 408 seconds.
- **A final state never proven** (finding 2, agents E, F and H). E sent no request at all. F's last request was a passing `test`, after which F ended its session with about 48 minutes left. H's only checkpoint had failed on an older tree. Three of the four final trees had no milestone verdict: no dependents' tests, no real-world programs.
- **`--suites` where `--also` was meant** (finding 4, agent G). All four of G's `test`s used `--suites`, and the first two named only its own new suites. `--suites` keeps only what it names, so the changed workspace's own tests never ran at `test`. Their first run was checkpoint r1221, which failed on both architectures; the fix cost an extra `test` (r1248), an extra checkpoint (r1263) and about eight minutes.
- **Polling instead of waiting** (finding 5, agents H and G). H ran `explain r1195` eight times while both the event command and a `wait r1195` were already blocking on the same request: 22 idle calls, 660 seconds, by the judge's metrics. G ran `explain` 17 times and `ledger` 5 times.

The four docs gaps were narrower: the contract of a data fetch (`g.fetch`) was undocumented, which sent G into the gate's source (finding 7); `README.md` and `AGENTS.md` said agents send only `test` and `checkpoint`, while the event table and the old guide said `timing` is sent by "an agent or the coordinator" (finding 8); nothing warned that a suite's lister runs before any fetch and so cannot read fetched data (finding 10); and `hosts`, which `AGENTS.md` recommends, lists other requesters' jobs (finding 11).

The judge added one observation that limits what any guide can do. Of the two practices that cost most, sequencing and waiting, it wrote: "the docs already describe the right practice for both (user-guide.md §4.1.1 and §7.3), but three of the four agents read little or none of them: E and H opened no gate docs; F read the README's first 40 lines." The old guide even told the story of a round-1 agent that "sent a checkpoint 2.5 minutes into a turn, on a tree with six failing package tests". A rewrite cannot make an agent read. What it can do is put every rule of practice in one chapter, state each with its reason, and make that chapter the one the opening and `AGENTS.md` point a newcomer to. Section 8 returns to whether that is enough.

### 2.2 The user's three requests

The user's request came first, and round 2's findings arrived while the guide was being written. The coordinator briefed an author agent with the user's words (CTK-034 `log/01`, Step 1):

> "you should write a "generic" user guide, in a textbook authoring style, so that a new developer or new agent learns what gate is for, how it works, how to write tests, where to look for proper reference and more info, and how to use it in its workflow. don't index it on our test runs and all that. Just make a good user guide documentation."

Two additions followed while the author worked, relayed verbatim:

> "and also how agents should not hesitate to create "task specific" gate setups / scripts to really benefit from its power and JS API and stochastic capabilities etc..."

> "i guess we already had a user guide, so i hope we're overhauling it, not creating more documents"

The first request fixes the reader (a new developer or agent), the style (a textbook), the scope (purpose, model, writing tests, the reference, the workflow) and one prohibition: no history ("don't index it on our test runs"). The second adds a chapter. The third withdrew something: the coordinator's original brief had allowed a new `docs/internals.md` for material that left the guide, and after this message nothing new could be created under `tools/gate/` (CTK-034 `log/02`).

When round 2's findings came in, the coordinator relayed nine of them to the author "as plain guidance without stories": checkpoint only after a passing `test`; "done" is a passing checkpoint on exactly the final tree, and how to check it; `--suites` replaces the selection while `--also` adds; one `wait`, no polling; `g.fetch`'s contract; listing happens before the fetch; who may send `timing`; `hosts` shows everyone's jobs; reading a failure when a job died before reporting. The author checked each against the code before writing it (section 6).

### 2.3 The old guide: a reference mixed with a history

The old guide was organised by component: the model, configuring a toy repository from nothing, suites and records, events and the planner, declared inputs, fingerprints, the server, quiet timing, `.local` links, `--here`, troubleshooting. It was accurate and detailed, and it had three properties that worked against a newcomer.

**The practice was scattered.** Which event to send when was §4.1.1, a subsection of the planner's chapter. Waiting, supersession and the commands to follow a request were in §7.3, "Submitting and following", inside the server's chapter. There was no chapter on reading a failure as a procedure, none on what makes a suite good, and none on what evidence finishes a piece of work.

**It was a history.** A search of the old guide for ticket ids, run numbers, PR numbers and dates finds `CTK-029` nine times, `r184` three times, `PR #28` three times, `r127` and `CTK-031` twice each, two dates twice each, and single mentions of `r122`, `r126`, `r228`, `r617`, `r859` and `CTK-033`. The planner's chapter opened with an incident:

> On 2026-12-07 three agents working toward one pull request each ran a full gate, because each one's change reached every suite and each agent decided for itself how much to test (CTK-029 design §2).

The troubleshooting chapter had entries for bugs that no longer exist ("Fixed in c9debee", "Fixed in 37410ff"), and an example of `hosts` carried the note "(uu's `quietCores` was 4 then; it is 12 now)". A reader had to reconstruct the rule from the story, and every quoted run aged as the configuration moved on.

**Its toy came from another ticket.** The worked example began with `bash ttmp/2026/12/07/CTK-029--*/scripts/07-toy-repository.sh`, and that script did not build what the guide described (section 6, item 4).

The history also mattered to the experiment. The previous report noted that the gate's docs quoted CTK-031's agents as examples, so any base built from main for a later round would cite the round before it. The new guide names no experiment.

## 3. The guide's design

The author wrote a design document before the first draft, `design-doc/01-the-user-guide-outline-and-principles.md`, "written before the draft, and kept true while drafting". It fixes the reader, the principles, the chapter order, the split between the guide and the reference pages, and where every piece of the old guide goes.

### 3.1 The reader

> A developer or a coding agent who has never seen the gate and will use it tomorrow, in this repository or in another one that has a `.gate.d/`. They know git, Node, TypeScript and what a test suite is. They do not know this repository's history, its machines, or why the gate is shaped as it is.

After reading, that reader should be able to say what the gate is for; explain its model (suites, items, records, verdicts; events and the planner; the server, hosts and executors; declared inputs; fingerprints and evidence); work with it daily, including what "done" needs; write suites and build a task-specific setup "without hesitating"; share the machines with others and run without the server; and find the reference for everything else.

### 3.2 The principles

| principle | what it means in the guide |
|---|---|
| generic, not a history | no ticket numbers, dates, PR numbers or stories of what an agent did; "a rule is stated with its reason, not with the incident that taught it. The tickets keep the history." |
| real output only | every command output was produced by running the command for this ticket; long output is shortened at a marked `…`; no example depends on a past run being remembered |
| the code is the authority | every command and option checked against `--help` and the source; every rule against the code that enforces it; a doc that disagrees is fixed, and the diary lists each disagreement |
| textbook style | each chapter opens with what the reader will understand, builds the model in prose before the commands, grounds it in real output, uses a table or diagram where prose cannot do the work, uses no analogies, and ends with a summary |
| overhaul, no new documents | reference material leaves the guide only for an existing reference page, or stays in compact form |
| no code changes | the code points into the guide by section number (3.4 below), so those numbers keep their meanings |
| a task-specific setup is normal | the guide says plainly that a configuration is a program and that building one for the task is the intended use |

### 3.3 The order of the chapters: the model first

The design doc gives the order and its reason in two sentences: "The model comes first, because the commands only make sense against it; but chapter 1 ends with a short first session, so a reader sees the whole loop before the parts." The guide's opening tells a reader in a hurry where to start: "If you must send a request today, read chapter 1 and chapter 8, then come back for the rest." `AGENTS.md` now says the same: "read chapters 1 and 8 before your first request".

```mermaid
flowchart LR
  subgraph M["the model: chapters 1 to 7"]
    C1["1 what the gate is for"] --> C2["2 .gate.d/"] --> C3["3 suites, items, records"] --> C4["4 events and the planner"] --> C5["5 declared inputs"] --> C6["6 fingerprints and evidence"] --> C7["7 the server and its hosts"]
  end
  subgraph W["the work: chapters 8 to 13"]
    C8["8 the working loop"] --> C9["9 writing suites"] --> C10["10 task-specific setups"] --> C11["11 sharing the machines"] --> C12["12 --here"] --> C13["13 troubleshooting"]
  end
  subgraph R["the reference"]
    C14["14 where to look next"] --> G["glossary"]
  end
  C7 --> C8
  C13 --> C14
  C1 -.->|a reader in a hurry| C8
  style C1 fill:#e8f0ff
  style C8 fill:#e8f0ff
```

The model has to come first because the gate's output is written in the model's terms. The verdict of the guide's first example reads:

```
FAIL  test/apps/typed @x64                 uu        checks-off 35 (1 failed)
```

Reading that line needs a suite (`test/apps/typed`), a demand (the suite on `@x64`), a host (`uu`) and a record key (`checks-off`, which counted 35 passes and one failure). A later example prints `suite 0 (1 failed)` for the same suite; that form means the job died before its runner wrote anything, and an agent who does not know what a record is cannot tell the two apart. The round-2 judge found exactly this confusion (finding 3). The working chapter can be short because it can rely on these terms.

### 3.4 Section numbers that the code depends on

One constraint came from the code before any drafting. The gate's source points into the guide by section number, and a test, `test/selfcontained.test.ts` ("the gate points at documentation that exists"), checks that every `user-guide.md §N` in the gate's files names a heading of the guide. Two of the pointers are in messages a user sees: `load.ts:46`, the error when there is no `.gate.d/`, names §2, and `verdict.ts:37` names §5.3 in the verdict on a read outside the declared inputs. The toy's enforced run shows the second:

```
test/a on here: read outside its inputs: b/src/answer.txt (declare them in the suite's inputs in .gate.d/, the file `npm run gate -- config` names; docs/user-guide.md §5.3)
```

Renumbering the guide would mean editing those files, and editing them is expensive. `inputs.ts` lists the harness every job runs through, `HARNESS_FILES` (`agent`, `enforce`, `inputs`, `items`, `job`, `lock`, `prepare`, `proc`, `reap`, `records`, `reporter`, `select`, `roots`, `types`, `verdict`), and those files are part of every suite's fingerprint. A one-character comment change in `verdict.ts` changes every fingerprint, so no item of any suite could take evidence from before the change. And `src/code.ts` counts every file of the gate except `test/`, `docs/`, `examples/`, `sim/` and Markdown as gate code, so `pr` would refuse the branch until the server was restarted from it (PR #31's server-code check). The author decided on no code change, and the guide keeps these sections with their meanings:

| § | old title | new title | pointed at by |
|---|---|---|---|
| 2 | Configuring a repository from nothing | A repository describes itself: `.gate.d/` | `load.ts:46` (an error message), `config.ts` |
| 3 | Suites, items and records | Suites, items and records | `items.ts`, `records.ts`, `types.ts:14` |
| 3.2 | How a suite reports | How a suite reports | `reporter.ts` |
| 3.3 | Verdicts | Verdicts | `verdict.ts:1` |
| 4.2 | Rows: `own`, `reached`, `rest` | What a change reaches, and which rows take a suite | `roots.ts` |
| 5 | Declared inputs and enforcement | Declared inputs and enforcement | `inputs.ts`, `enforce.ts`, `types.ts:28` |
| 5.3 | What a read outside looks like, and how to fix it | A read outside the declared inputs, and how to fix it | `verdict.ts:37` (the verdict's message) |

This is why chapters 2 to 5 sit where they do. The using chapters come after the model, which the design wanted anyway.

### 3.5 The guide and the reference pages

| question | where |
|---|---|
| why a thing exists, when to use it, what it looks like in use | the guide |
| every command, option, exit code, output form | `cli.md` |
| every `g.*` function and field, defaults, checks | `config-api.md` |
| how gated orders, preempts, retries; the simulation | `scheduler.md` |
| the dashboard | `dashboard.md` |
| this repository's configuration (files, suites, hosts, runners) | the gate's `README.md` |

The design doc's table assigns every piece of the old guide. Most of it went into the new chapters, re-captured and without its history. Three pieces moved out: the table of this repository's runners and what an item is for each (`v1/address`, `native/00040`, `zlib/native/example/run`, `ours/fib`) went to the README, which is the reference for this repository's configuration; the server's state files went to `cli.md`'s `server` section; and the quiet-timing calibration kept its conclusion in the guide (§7.5) and `scheduler.md`, while its history stays in the comment of `.gate.d/01-hosts.ts`. The README lost its "History" section, `dashboard.md` its pointer to CTK-030's design, `scheduler.md` its ticket and phase references (a scenario once described as "the phase 4c day of 2026-12-07" is now "a recorded day of several agents' work"), and `cli.md` its run anecdotes, with examples recaptured where the command could be run. After the PR the reference pages are `cli.md` 457 lines, `config-api.md` 755, `scheduler.md` 273, `dashboard.md` 127 and the README 145.

## 4. A walk through the chapters

### 4.1 Chapter 1: the problem, three parts, a first session

Chapter 1 begins with the situation that makes a gate necessary: many checks (each workspace's tests in two modes, the WebAssembly specification's scripts, two C corpora, real-world programs, benchmark checksums, on two architectures and several engines), hours of machine time to run all of it, several agents and a person working at once, and two shared test machines. From that situation it derives three questions:

> - **How much to test?** An agent that decides for itself either runs too little, and misses the regression a dependent workspace's tests would have shown, or runs everything for a one-line fix and holds the machines for an hour.
> - **Who runs what, where, and when?** Runs started independently on one machine slow each other down until none finishes soon. …
> - **Can a result be trusted, and reused?** Two worktrees that differ only in a diary file should not both spend minutes on the specification suite. But reusing a pass is safe only if you know everything that pass depended on.

Each question has a part of the gate: the planner decides how much, gated (the server) decides who runs what where and when, and evidence makes a pass reusable. The chapter then follows one request from start to finish, on a test file written to fail (it asserts that two and two make five): `plan test` shows one demand, `test --base 0f28126 --detach` submits r1265, and `wait r1265` returns the verdict with its ledger and the exact command that shows why it failed:

```
FAIL  test ctk-034/user-guide (r1265) on tree 732674303ffde7c3 after 0:07: 1 items, 1 run, 0 shared, 0 already proven
FAIL  test/apps/typed @x64                 uu        checks-off 35 (1 failed)
      test/apps/typed on uu: exited 1; log uu:~/ctk-uu/gated/jobs/0cfb9f-j1266/log
      test/apps/typed/checks-off on uu: 1 failed (35 passed)
ledger: 1 required items: 0 passed, 0 known failures (suites that allow them), 1 fail; 0 recommended or diagnostic
  fail     test/apps/typed @x64  test/apps/typed  [j1266]
  why they failed: npm run gate -- log r1265 (a job's log: --job J)
  log: npm run gate -- log r1265 test/apps/typed@x64
```

The same request is read again in chapter 8, so the reader meets one example twice rather than two unrelated ones.

### 4.2 Chapters 2 and 3: the configuration and the job contract

Chapter 2 explains `.gate.d/`: each file named `NN-name.EXT` is a script whose default export receives `g`; the scripts load in the order of their numbers; other files (a helper, a README, a `tsconfig.json`) are not loaded. Three rules keep many small files composable, and the guide states them as rules: a file's number is only precedence between definitions of the same name; shared code is imported by name (`#gate/lib.ts`, through the root `package.json`'s `"imports"`), never by a relative path; and adding a suite to an event never requires replacing the event (`g.join`). Configuration code runs only on the client; the server never runs a worktree's scripts.

The chapter then shows the toy repository's whole configuration, four short files (a helper and three numbered scripts), and `config`'s output for it and for this repository (11 files, 120 suites, 7 events). Chapter 3 gives the contract between the gate and a suite's runner, which is small enough to show whole:

- `GATED_ITEMS` names a file with one item per line; the runner runs those, and everything when the variable is unset;
- `GATED_RESULTS` names a file to which the runner appends one JSON line per finished item, schema `ctk-records/2`;
- the lister prints the items and runs nothing.

The toy's runner implements it in a dozen lines, and a single record line from the randomized example of chapter 10 shows every field:

```json
{"schema":"ctk-records/2","item":"seed7","key":"seeds","outcome":"fail","ms":0,"error":"rev(rev([29,54,98,67,52,86,91])) is not the list"}
```

§3.3 lists when a demand fails (a non-zero exit, no records, a missing key, a count below its minimum, a failure in a suite without `failuresAllowed`, a read outside its inputs) and the outcomes a ledger can show, then breaks the toy on purpose (`echo 41 > b/src/answer.txt`) and shows the failing verdict.

### 4.3 Chapter 4: events and the planner

Chapter 4 explains why the gate takes the decision of how much to test away from the requester. The old guide opened this chapter with the incident of three agents each running a full gate. The new one states the principle: "If each requester decides how much to test, every one of them decides differently, and the cautious ones each run everything their change might touch, several times over, on the same machines."

§4.2 gives the rules by which a changed file reaches a suite (a workspace's file reaches that workspace's suites and its dependents', except tests and documents; the root `package.json` is read precisely; a `.local` script's suites are always reached; an inert path such as `ttmp/` reaches nothing) and how an event's rows take a suite: the first row whose pattern matches and whose condition (`own`, `reached`, `rest`) holds decides. §4.3 shows real plans for real changes: a test file of `packages/mid` is one demand; one line in the x86-64 backend is 9 demands (about 10 core-minutes) at `test` and 14 (about 61 core-minutes) at `checkpoint`; a change to the C front end is 54 demands at `pr`, plus a Csmith campaign of 440 items.

§4.4 answers round 2's finding 4 with a table and two real plans:

| option | what it does | use it for |
|---|---|---|
| `--also NAME,…` | adds these suites (exact names), required, beside everything the event takes; filters nothing | one suite more: a suite of your own, an on-request suite, a suite no row takes for this change |
| `--suites PAT,…` | keeps only the suites of the plan that match; everything else is dropped, the changed workspace's own tests included | rerunning one suite of the plan alone, quickly, when you know nothing else matters for this question |
| `--engines E,…` | also takes the suites on these on-request engines that the event's rows take | a change to an engine itself |

For a change to the specification runner, `--also spec/interp` gives 10 demands (the nine `test` takes and one more), while `--suites spec` gives 2 and drops the workspace's own tests. "`--also` adds; `--suites` replaces." Agent G's four requests in round 2 were the second form used where the first was meant.

### 4.4 Chapters 5 to 7: inputs, evidence, the server

Chapter 5 is the enforcement chapter. It lists what a suite's result depends on, explains why a declaration that misses a file is dangerous (a change to that file would neither select the suite nor change its fingerprint), and shows the toy's runner reading its neighbour's file, the failing verdict, the line at the end of the job's log, and the fix: one script that adds the file to the suite's `inputs.paths`, after which a change to that file also selects the suite. A table says where to declare a read depending on who reads it. The kinds of reads a first enforced run finds, which the old guide gave as a ticket's list, are now given as kinds.

Chapter 6 covers the fingerprint and its `?`, evidence and reuse (with r1293's `test/packages/mid` taken from evidence: "1 already proven", "about 18 s of job time not spent"), the 5 % audit at `pr`, and a list of what is never evidence. Chapter 7 covers who does what (the client plans, uploads and judges; the server lists, schedules and keeps evidence; an executor per host runs jobs), how the server orders work (ranks, aging, fair share, backfilling, headroom, preemption, in one table that says what each rule means for the reader), supersession and its submission message, what happens when something goes wrong, quiet timing, and the server's gate code. §7.5 is where the `timing` rule is settled (section 6).

### 4.5 Chapter 8: the working loop

Chapter 8 is the chapter the round-2 evidence was about. It opens with the loop as a diagram:

```mermaid
flowchart TD
  E["edit"] --> H["run the one test file you are editing, by hand"]
  H --> T["npm run gate -- test --base START"]
  T --> V{"verdict"}
  V -->|FAIL| L["read it: status → ledger → log → --job"]
  L --> E
  V -->|PASS, not a milestone| E
  V -->|PASS, a milestone| C["npm run gate -- checkpoint --base START"]
  C -->|FAIL| L
  C -->|PASS on the final tree| D["done: record the request, its tree and its verdict"]
```

**By hand versus through the gate (§8.1).** Only the one test file being edited runs by hand. Everything bigger goes through the gate, for two reasons the guide gives: "A whole suite run by hand on a shared machine is invisible to the scheduler and competes with its jobs; on your own machine, it proves nothing anyone else can reuse."

**Which event, when (§8.2),** with the two rules that round 2's findings 1 and 2 called for:

> Two rules keep a checkpoint from being wasted:
>
> - **Send a `checkpoint` only on a tree whose `test` passed.** A checkpoint is minutes of shared machine time. On a tree with a known failure, it fails the same way after its full run.
> - **Read a failed `test`'s log before sending anything bigger.** The log usually names the cause in its last lines (§8.7); a bigger request on the same tree only repeats it.

Both rules follow from the model rather than from taste. A checkpoint is `test` plus the tests of every workspace the change reaches, representative real-world programs and a changed front end's corpora; for one line in the backend that is 14 demands and about 61 core-minutes against `test`'s 9 demands and about 10. A checkpoint ranks below every `test` (rank 2 against 1), so its jobs queue behind everyone's iterations: in round 2, `test` jobs waited a median of 2 seconds and checkpoint jobs a median of 230. A tree with a known failure fails the checkpoint for the same reason after all of that. H's r1195 is the case the first rule describes, and the second rule is the step H skipped: by the judge's estimate, `npm run gate -- log r1138 typecheck/apps/c@x64` "would mostly have given" the answer in seconds.

**A request's size follows what the change reaches (§8.3).** "The size of a request depends on which suites read the changed files, not on how large the change is." A five-hundred-line change to a test file of `packages/mid` is one demand; one line in the backend is nine. The consequences are stated: a change to a shared package is expensive however small, so plan it and batch edits to it; unrelated changes cost the union of what each reaches; a change to a workspace's documents reaches its own tests only. Round 2's finding 9 (an agent surprised that `test` for a compiler change ran `spec/native`, `bench` and type-checks) is answered here and in §4.3.

**`--base` and supersession (§8.4, §8.5).** The change is measured from the merge base of `--base`, so a branch cut from an unmerged branch passes the commit it started from. Each new `test` from the same worktree and branch supersedes the previous one; a checkpoint that must keep its verdict goes with `--no-supersede`; and the guide forbids the workaround one round-1 agent used: "Do not invent a new `--task` per request to escape supersession: every such request then runs to its end beside the others, on the same shared machines."

**Waiting (§8.6).** The old guide had "Wait, do not poll" in its server chapter. The new one keeps the rule and adds the case that produces most polling by coding agents, a shell tool whose time limit is shorter than the request:

> **When your shell returns before the command ends.** A coding agent's shell tool often has a time limit shorter than a request. When it stops the command, the request goes on running on the server; nothing is cancelled. Run `npm run gate -- wait ID` again (if you lost the id, `npm run gate -- status` lists your active requests), or give the tool a longer time limit, or run the `wait` in the background where the tool supports that. Do not send the event again instead: that uploads the tree again and submits a second request, which supersedes the first.

The rule rests on a fact the author checked in the code: the server "outlives the ones who ask it" (`src/server.ts:1`), and nothing cancels a request when its client's socket closes. The same section shows `explain` and `hosts` for r1265 and answers finding 11: "`hosts` lists every requester's running jobs under each host. It is for understanding capacity and why your job waits; what you read and act on are your own requests."

**Reading a failure (§8.7)** is a procedure from the outside in: `status` for the verdict, `ledger` for the items, `log` for the reasons, `log --job` for one job's whole log, all through the server, with no need to log in to a test machine. The section reads r1265 with each command. The ledger can only say that `test/apps/typed` failed, because a package suite is one item to the scheduler; `log` shows the end of the job's log, which names the test:

```
    | test at test/example.test.ts:5:1
    | ✖ two and two (1.801385ms)
    |   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
```

Then it shows the form round 2's finding 3 was about, from r1293, where a type error stopped `npm test` before any test ran. The client sums the job's one `suite` line into a record `suite`, so the demand reads `suite 0 (1 failed)` and the expected key is missing:

```
FAIL  test/apps/typed @x64                 uu        suite 0 (1 failed)
      test/apps/typed on uu: exited 1; log uu:~/ctk-uu/gated/jobs/0cfb9f-j1294/log
      test/apps/typed/checks-off on uu: no record with key "checks-off" (expected at least 35 passed); the records have keys: suite
      test/apps/typed/suite on uu: 1 failed (0 passed; no expectation)
```

A suite with a lister shows the same situation differently, as `error` items noted `the runner reported no outcome for it` (`src/scheduler.ts:751`). Either way, the guide says, the cause is in the job's log; `log r1293 test/apps/typed --tail 30` shows `error TS2322: Type 'string' is not assignable to type 'number'.`

**Cancelling (§8.8).** Only one's own requests. The server's refusal of another requester's request is shown in the form the gate's tests check, and the guide says what it is: "a guard against a mistyped id, not access control".

**What "done" needs (§8.9).** The second rule round 2 called for:

> A piece of work is done when **a `checkpoint` passed on exactly its final tree**. A `test` on the final tree is not milestone evidence: it runs only what you changed, not what the change reaches. A checkpoint on an earlier tree does not cover a later one.

The coordinator also asked how to check "exactly". The author found that today's commands already answer it. An event command with `--dry-run` prints the worktree's tree hash and contacts no server (`src/cli.ts:300` forwards only when not `dry`). `status` adds `this checkout is tree …` to an ended request whose tree is not the current one (`judgedNote`, `src/cli.ts:393-405`), so a passing checkpoint without that note ran exactly the current tree. The guide shows the two captured back to back, with the same hash, `04c2959871419fb8`:

```
$ npm run -s gate -- checkpoint --dry-run
…
checkpoint ctk-034/user-guide for user-guide on tree 04c2959871419fb8 (HEAD 299d172 + changes): 1 demands, 1 items before listing
…
$ npm run -s gate -- status
FAIL after 7.1 s  test ctk-034/user-guide on 732674303ffde7c3 (r1265)
  …
  (judged by the expectations it was submitted with, config 4c5465a6fc81; this checkout is tree 04c2959871419fb8)
```

The section ends with why re-checkpointing after a small change is cheap (items whose inputs did not change come from evidence; only fingerprints ending in `?` and known failures run again) and what to record: the request id, its event, its tree and its verdict line.

### 4.6 Chapter 9: writing tests and suites

§9.1 lists what makes a suite good for this gate, each with its reason in the gate's terms:

- **Items fine enough that a failure names the test.** A suite with a lister gets one ledger line and one evidence entry per item, and resumes where it stopped when preempted.
- **Deterministic and fast.** "A test that passes by luck is reused for seven days by everyone whose change does not touch its inputs, and the audit may catch it later, in someone else's `pr`." A suite that belongs in `test` runs on every iteration of every agent it is reached by.
- **Declared inputs as small as true,** pinned data, expectations as minimum counts (start a new suite at 1, read the real count from the first verdict, pin it), known failures with reasons, and the right event.

§9.2 gives the steps for adding a suite: a script in the ticket's `gate/` folder that imports by name and joins events with `g.join`; `gate link`; `config`; `plan test` (whose `why:` line names the joining file); `test`, fixing any read outside; and before the pull request, either moving the file into `.gate.d/` or leaving it in the ticket, then `gate unlink`. The toy shows a ticket `T-1` with an override of `test/b`'s timeout, linked, planned, refused at `pr`, and unlinked. §9.3 is the runner's side of the contract: the lister prints and runs nothing and runs before any fetch; the runner runs exactly what `GATED_ITEMS` names; it appends a line per item as it finishes, so a stopped job keeps its work; record keys are per variant, not per test; and only the runner's command line writes `GATED_RESULTS` (this repository's runners read the two variables in one place, `apps/wasm/src/items.ts`, for that reason).

### 4.7 Chapter 10: task-specific gate setups

Chapter 10 exists because of the user's second message. Its opening states the position the user asked for:

> Do it without hesitating: a ticket script that adds the suites, data and randomized checks a task needs is the intended way to use the gate, not an exception to justify. It costs main nothing, since it lives in the ticket and `pr` refuses it, and it puts the task's own checks under the same planner, scheduler and evidence as everything else.

**A configuration is a program (§10.1).** The repository's own scripts already compute their configuration: `30-suites-c.ts` makes six corpus suites from a table of two corpora and three engines, `02-data.ts` reads the pins of third-party data from the manifests that fetch it, `10-suites-packages.ts` makes a test suite and a type-check for every workspace from one list. A task script can do the same for the task: a regression suite, a conformance subset computed in a loop, a probe that pins a count, a fetch with a pinned sha256, randomized checks, a different timed command.

**A worked setup (§10.2).** The guide's example is a real script, `gate/45-task.ts` in CTK-034's ticket, for a hypothetical task on the optimizer of `packages/mid` that also touches memory instructions. Its core:

```ts
/** a subset of the WebAssembly spec suite: the memory scripts, on one engine */
function memory(engine: 'native' | 'interp', arch: Arch[]): Suite {
  const words = ['v2', 'memory', 'memory_grow', 'memory_copy', 'memory_fill'];
  const flags = engine === 'native' ? ['--native', '--jobs', '{jobs}'] : [];
  return {
    name: `task/spec-memory-${engine}`,
    cwd: 'apps/wasm',
    argv: [...NODE, 'src/spec/main.ts', ...words, ...flags, '--work', '{work}'],
    list: [...NODE, 'src/spec/main.ts', ...words, '--list-items'],
    fetch: ['spec'],
    expect: { v2: at(1) },
    // … what, engine, report, arch, jobs, minutes, timeout, workspaces, inputs, tiers
  };
}

export default (g: GateConfig) => {
  g.suite({ name: 'task/mid-opt', cwd: 'packages/mid', argv: [...NODE, '--test', 'test/opt.test.ts'], report: 'node-test', /* … */ });
  for (const engine of ['native', 'interp'] as const) g.suite(memory(engine, engine === 'native' ? ['x64', 'arm64'] : ['x64']));
  g.join('test', { suites: ['task/mid-opt', 'task/spec-memory-native'], when: 'reached', strength: 'required', why: 'this task: the optimizer regression and the memory scripts' });
  g.campaign({ name: 'task/fuzz-mid', items: { prefix: 'seed', count: 500 }, argv: [...NODE, 'packages/mid/scripts/fuzz.ts'], maxItems: 50, /* … */ });
};
```

(Abridged here; the guide and the ticket show it whole.) The specification runner takes script names as words, so the subset is the same runner with four more arguments, and one function makes a suite per engine. Both minimums start at 1, a probe whose first verdict reports the real count.

The plans that follow teach three properties of a linked setup. `config` shows what it declared: `45-task.local.ts -> … (this worktree's own): 3 suites, 1 join, 1 campaign`, and `(1 row joined: test task/mid-opt,task/spec-memory-native by 45-task.local.ts)`. A change that reaches nothing still takes the joined suites, because a `.local` file's suites are always reached (`src/plan.ts:132-135`: their definition is not main's; and a `.local` file enters every fingerprint, §9.2):

```
$ npm run -s gate -- plan test --changed ttmp/x.md
…
  changed: none
  request 1: test worktree: 3 demands, 3 items, about 1 core-minutes
    why: this task: the optimizer regression and the memory scripts (g.join in 45-task.local.ts)
    required    task/mid-opt                            x64        1 item       12 s on 1  b96e462d8015e2ec?
    required    task/spec-memory-native                 x64        1 item       12 s on 2  57cb0ca64421a7e1?
    required    task/spec-memory-native                 arm64      1 item       12 s on 2  a2f17d6b7892380b?
```

So every `test` of the worktree runs the task's checks, which is what a task wants. The interpreter's subset, on an on-request engine and joined to nothing, is asked for with `--also task/spec-memory-interp` (13 demands). And `plan pr` refuses the configuration: `gate: pr: the configuration loads .gate.d/45-task.local.ts, a worktree's own; a pull request's gate is the tracked configuration …`. That refusal is what makes a setup safe to write freely.

**Data (§10.3).** Round 2's findings 7 and 10 are answered here, from the code (`job.ts:200-207` and `job.ts:107-114` for the fetch, `job.ts:285-311` for listing). The fetch's contract: before every job of a suite that names it, on whichever host runs the job, the gate runs the fetch's `argv` in the root of the job's tree (the host's copy of the whole tree, so the command can be part of the branch), with the job's environment (which on this repository's hosts sets `CTK_THIRD_PARTY`), with no placeholder substitution, and with a time limit of `timeout` minutes, default 10. The fetch puts its data in a directory of its own under `$CTK_THIRD_PARTY`; it must exit 0 when the data is already there, must be safe to run twice at once, and must fail with a message that says what to do. A failing fetch makes the job's items `error` with `fetch NAME failed on HOST (exit N): …`, is not retried, and does not blame the host. Then the ordering fact that tripped round 2's agent G:

> **Listing comes before fetching.** The server lists a request's items before any job, and so before any fetch. A lister that reads fetched data works only on a host that already has the data; elsewhere the suite runs whole (§9.3).

Pinning is shown with a throw-away probe script: with the hosts' tool versions supplied (`--toolchains FILE`), a suite fetching pinned data has a full fingerprint (`8bcadc547b9a30ba`) and one fetching unpinned data ends in `?` (`c10f32dccb1f8f91?`), which keeps its evidence to its own tree.

**Randomized testing: the seed is the item (§10.4).** The user asked for the gate's "stochastic capabilities". The guide's answer is one principle: "A randomized test is reproducible when **the seed is the item**. Each item names a seed (`seed1`, `seed2`, …), the runner derives everything random from it, and a failure in the ledger names the seed that reproduces it." The toy demonstrates it with a list-reversing function that has a planted bug (a list of exactly seven elements loses one):

```js
// rev.mjs — reverse a list (with a planted bug: a list of exactly 7 loses its last element)
export const rev = xs => (xs.length === 7 ? xs.slice(1) : xs.slice()).reverse();
```

and a runner, `seeds.mjs`, whose lister prints `seed1` … `seedN` (computed, so it needs no data) and which checks `rev(rev(xs))` against `xs` for a list drawn from a small deterministic generator seeded by the item's number. A ticket script declares 40 seeds as a suite joined to `test`. The `test` fails with three seeds named in the ledger:

```
FAIL  seeds/a-rev @x64                     here      seeds 37 (3 failed)
      seeds/a-rev/seeds on here: 37 passed, expected at least 40; 3 failed
ledger: 46 required items: 43 passed, 0 known failures (suites that allow them), 3 fail; 0 recommended or diagnostic
  fail     seeds/a-rev @x64  seed7  [j4]
  fail     seeds/a-rev @x64  seed9  [j4]
  fail     seeds/a-rev @x64  seed11  [j4]
```

and one of them reruns by hand through the job contract itself, with no gate involved:

```
$ echo seed7 > /tmp/items; GATED_ITEMS=/tmp/items GATED_RESULTS=/dev/stdout node a/seeds.mjs
{"schema":"ctk-records/2","item":"seed7","key":"seeds","outcome":"fail","ms":0,"error":"rev(rev([29,54,98,67,52,86,91])) is not the list"}
```

Making the seed the item gives four things at once: each seed is a ledger line, each passing seed is evidence on its own, a failure names its reproduction, and the reproduction uses the same two environment variables the gate uses.

The guide then separates the two ways to run seeds, because the code separates them. A **seeded suite** is an ordinary suite with expectations; it runs at `test` and its passes are evidence. A **campaign** (`g.campaign`) is a family that is not a suite: many items, an `argv`, `maxItems` per job, no expectations; its demand passes only when every item passed (`src/verdict.ts:76-80`), and its verdict names the first failing items. The toy's campaign, run with `--seeds 200`, reports `182 of 200 items passed; seed7 fail: …`. Which events run campaigns is each event's `campaigns` setting (`none`, `once` at `pr`, `unless-parts` at `integrate`, `all` at the `campaign` event), and `--also` takes suites only (`src/plan.ts:123`). The guide draws the conclusion: while working, run seeds as a seeded suite; to run a campaign at the task's own milestones, change the event in a script that loads after the one declaring it. That is the ticket's second script:

```ts
// 95-task-checkpoint.ts — this task's checkpoints also run its campaign once, with 50 seeds. It changes an event that
// 90-events.ts declares, so its number is above 90.
export default (g: GateConfig) => {
  g.event.replace('checkpoint', p => ({ ...p, campaigns: 'once', campaignItems: 50 }));
};
```

Its plan shows a second request, `campaign worktree/task/fuzz-mid: 1 demands, 50 items`, why `a campaign the change reaches (packages/mid), once at checkpoint`, and the guide adds the cost: "Keep `campaignItems` small: every checkpoint of the worktree pays for it." The file number matters here and only here. PR #31 made adding a suite to an event independent of numbers (`g.join`); replacing an event's settings is a `replace` of another file's definition, and of two definitions the later file wins.

**Flaky results.** The guide states what the code does, which is less than the old `scheduler.md` implied. An item that fails and then passes on the same inputs is `flaky`, never a pass and never evidence. The scheduler can produce that outcome by running a failed item once more on another host, but only for a request that sets `confirmFailures`, and no client sets it today; so a failed item is a failure. A pass becomes evidence at once. The consequence is stated plainly: "A nondeterministic test therefore costs everyone: its lucky pass is reused until its inputs change, and its unlucky failure fails someone else's request. Make randomized tests deterministic by seed, and the failure you see is the failure anyone can reproduce."

**Timing families, proposals, life cycle, limits (§10.5 to §10.8).** There is exactly one timing family (`src/plan.ts:195`); the probe declared a second and got `gate: timing: a timed run needs one timing family (g.timing), and the configuration has 2`, so a task that needs a different timed command replaces the family in a later file, and most need only different arguments after `--`. A proposal (`g.proposal`) is a family nothing runs, which the gate's simulation uses to model a check's cost. A setup's life cycle has three steps: start in the ticket, iterate with `plan`, `--also` and `test`, and before the pull request move what main should keep into `.gate.d/` and unlink. §10.8 draws the line: a setup may add its own suites, campaigns, fetches and pins, raise its own minimums, and override a shared definition visibly for the life of the branch; it must not lower a shared suite's minimum, drop a shared suite from an event, add `failuresAllowed` to a shared suite, read outside its inputs, mark a suite `inputs.unenforced`, or leave a link in place for a pull request.

The round-2 judge had seen what a setup can do. Under "What the gate did well" it recorded that "the §11 worked example matched the task. G's linked `.local` suite runs enforced, with sha256-pinned sources and tool, `g.fetch` plus `g.dataPins`, and joins to `test` and `checkpoint`." Chapter 10 turns what one agent assembled from a reference page into the guide's normal practice.

### 4.8 Chapters 11 to 14 and the glossary

Chapter 11 collects the rules for sharing the machines in one list: everything heavier than one test file goes through the gate; send the event, not a selection; plan before an expensive request; let supersession work; wait once; look without disturbing (`hosts`, `explain`, the dashboard); read logs through the gate; cancel only your own; no timed runs by hand or on the laptop; bling is shared with other projects; the server is the owner's to run.

Chapter 12 covers `--here`: the planner, scheduler and executor in one process, on this machine's architecture only, with no lasting evidence. Its example shows the x64-only note (`--here runs x64 only: 3 demands of other architectures left out (test/apps/wasm, spec/native, bench)`), and it records one oddity of the code: a `--here` verdict prints `log` commands that no server can answer after the run, so the guide tells the reader to read the log at the path the verdict names.

Chapter 13, troubleshooting, keeps only generic entries, each a symptom, its cause and what to do. Several came from the author's own work: `gate: no merge base with origin/main: give the changed files (--changed)` was hit on the toy, and the two Node entries (`SyntaxError: Unexpected identifier 'declare'` from type stripping, and `[MODULE_TYPELESS_PACKAGE_JSON]`) were reproduced in `/tmp` before being written down. Chapter 14 maps questions to reference pages and to source files (`src/plan.ts` for how a plan is made, `job.ts` and `enforce.ts` for a job on a host, `src/code.ts` for the server-code check, and so on). The glossary defines 34 terms in one line each, with the section that introduces it.

## 5. How the examples were made real

The guide's opening makes a promise: "Every command output in this guide was produced by running the command; long output is shortened at a marked `…`." Keeping it required three sources of output with different costs.

| source | what it produced | load on the shared machines |
|---|---|---|
| `plan` in this repository | the plans of §1.3, §4.2-§4.4, §8.3, §10.2-§10.4 | none: `plan` contacts no server (with `--toolchains FILE` it also has the hosts' tool versions) |
| a toy repository with `--here` on the laptop | `config`, plans, a pass and a fail, a read outside and its fix, a configuration typo, a `.local` link and `pr`'s refusal, the seeded suite and the campaign | none |
| requests to gated | r1265, r1293, r1297 | three requests, the brief's allowance |

### 5.1 The toy repository

The toy is built by a committed script, `scripts/01-toy-repository.sh DIR [GATE]`, adapted from the earlier ticket's version so that it builds exactly what the guide shows. It writes a root `package.json` with two workspaces and the `#gate/*` import entry, two workspaces `a` and `b` (`b` depends on `a`) each with a `run.mjs` runner and a `src/answer.txt` holding `42`, and a `.gate.d/` of a helper and three scripts. It then makes `node_modules` as npm leaves it for two linked workspaces, without running npm:

```bash
# node_modules as npm leaves it for two linked workspaces (no third-party packages)
mkdir -p "$dir/node_modules"
ln -s ../a "$dir/node_modules/a"
ln -s ../b "$dir/node_modules/b"
cp "$dir/package-lock.json" "$dir/node_modules/.package-lock.json"
```

The author checked that `npm install` builds the same links and lock file, which is why the guide can tell its reader to run `npm install` while the script does not. The script copies the gate to `vendor/gate` (leaving out `node_modules`, `out` and `test`), initialises git on `main`, commits, and checks out a branch `work`. The toy has no `origin/main`, so its commands take `--base main`. A `plan campaign` on the toy without it failed with `gate: no merge base with origin/main: give the changed files (--changed)`, and the message became a troubleshooting entry.

Everything the toy shows ran with `--here` on the laptop, so breaking a suite cost nobody else anything. The guide's §5.3 read outside, for instance, is a one-line change to `a/run.mjs`; its job log is at the path the `--here` verdict printed, under the toy host's root.

### 5.2 Three requests to the shared server

The brief allowed three requests. Each was designed to produce output the guide needed, and the two failing ones used a test file added to `apps/typed` on purpose and removed afterwards.

| request | the deliberate change | command | result | used in |
|---|---|---|---|---|
| r1265 | `apps/typed/test/example.test.ts`, one test asserting `2 + 2` equals 5 | `test --base 0f28126 --detach`, then `explain`, `status`, `wait`, `ledger`, `log`, `log --job j1266 --tail 15` | FAIL after 0:07; `checks-off 35 (1 failed)`, job j1266 on uu | §1.3, §8.6, §8.7, §8.9 |
| r1293 | a type error in the same file | `test --base 0f28126 --also test/packages/mid` | FAIL after 0:38: 3 items, 2 run, 0 shared, 1 already proven | §6.2, §8.7, §8.9; `cli.md` |
| r1297 | none: the finished guide on a clean tree | `test --base 0f28126` on f3c6959 | PASS after 0:37: 1 item, `test/tools/gate` `checks-off 184 (5 skipped)` | the final test before the PR |

r1293 was built to give three outputs from one request. The type error stopped `npm test` before any test ran, which produced the `suite 0 (1 failed)` form of a job that died before reporting. `--also test/packages/mid` asked for a suite whose inputs the branch had not changed; its fingerprint was the same as on main's tree, and the server took it from evidence (`checks-off 63, checks-on 63`, "1 already proven"). And the branch's change to the guide reached `test/tools/gate`, so the server ran the gate's own tests on the draft guide: 184 passed and 5 skipped against a minimum of 137, including the test that checks the code's `§` pointers.

### 5.3 The task scripts and a probe

Chapter 10's examples come from linking the ticket's two scripts into the author's worktree and running `config` and `plan` with them. A third, throw-away probe (`gate/46-probe.ts`, deleted afterwards) declared a fetch with a pin, one without, and a second timing family, to capture the fingerprints with and without `?` and the timing refusal. `npm run gate -- unlink` then removed all three links (`removed .gate.d/45-task.local.ts, .gate.d/46-probe.local.ts, .gate.d/95-task-checkpoint.local.ts`). The task plans were captured twice. After the first draft they were recaptured with only the scripts each example shows linked, so that each command matches its output; the early capture had also used `--changed packages/mid/src/opt.ts`, which is not a file (the planner accepts a path that does not exist and reported `changed: packages/mid` all the same), and the recapture uses `packages/mid/src/opt/sccp.ts`.

### 5.4 What was tricky

The guide is part of the tree whose output it quotes. Every request uploads the worktree, so every edit to the guide changes the tree hash the next output prints. The author quoted each output from the moment it was captured, and captured §8.9's `checkpoint --dry-run` and `status` back to back so that the hash the first prints is the one the second compares against. The real outputs also contain this branch's name (`ctk-034/user-guide`) and the worktree's path; the author left them, as values in real output rather than references to history.

Some steps failed on the way, and the diary records them:

- A loop over `plan` arguments passed each set as one zsh word, so `plan` printed `gate plan: an event first: test, checkpoint, pr, integrate, timing, sweep, campaign` (exit 2) three times; `G="node vendor/gate/bin/gate.ts"; $G config` failed with exit 127 for the same reason. Both were rerun under bash.
- `plan … --toolchains /tmp/ctk034/tc.json` before the file existed: `gate: ENOENT: no such file or directory`.
- The first scripted fill of the draft's three output placeholders raised `ValueError: substring not found` and wrote nothing; the second used the next heading as its anchor.

## 6. Disagreements between the docs and the code

The principle was that the code is the authority. The author read the source that decides what the docs describe (the CLI, the planner, the scheduler's policy, the verdict, records, inputs, selection, enforcement, `--here`, the server-code check) and listed each disagreement in the diary.

| # | the docs said | the code does | settled |
|---|---|---|---|
| 1 | `scheduler.md`: `stopOnFail` and `flaky` as behaviour of a request | they are request fields (`src/types.ts:116-120`) that the scheduler honours, but no client sets them; `src/cli.ts` and `src/plan.ts` have no option | `scheduler.md` now says so for `stopOnFail`, `confirmFailures` and `deadlineMs`; the guide's "Flaky results" states what a real request gets |
| 2 | a comment in `roots.ts:2-3`: a changed file outside the workspaces "reaches everything" | `select.ts:116-121` reaches only the suites that declare such a file | a code comment, so not changed; the guide's §4.2 states the code's rule |
| 3 | `.gate.d/10-suites-packages.ts:7` points at a README section "Declared inputs" | the README has no such section | not changed: an edit to a `.gate.d/` file reaches the suites it declares |
| 4 | the old guide: the toy imports `#gate/lib.ts` through the root `package.json`'s `"imports"` | the earlier ticket's toy script imported `./lib.ts` and wrote no `"imports"` | the new toy script builds what the guide shows |
| 5 | `cli.md`'s option table for the event commands: no `--dashboard`, `--dashboard-port` | `src/cli.ts:17-18, 264-265` accept them | added (port 8731, from `src/deploy.ts:126`) |
| 6 | `cli.md`: `plan`'s requester and task default to the worktree's directory and the branch | `src/plan.ts:293-294`: `$USER` and `worktree`; only the event commands use the worktree and branch | corrected; it is why every plan in the guide reads `request 1: test worktree` |
| 7 | (undocumented) | a `--here` verdict prints `log` hints (`src/cli.ts:446-448`) that no server can answer after the run | documented in chapter 12; not changed |
| 8 | `README.md` and `AGENTS.md`: agents send `test` and `checkpoint`, "nothing else" | `.gate.d/90-events.ts` gives `timing`'s sender as "an agent or the coordinator" | settled in the guide and README; `AGENTS.md` changed by the coordinator (below) |

The author also checked the first draft against the code before sending anything, and corrected three of its own claims:

- The draft said a verdict asks you to raise a suite's minimum. The hint exists (`verdict.ts:66`), but it is in a *passing* verdict's messages, and `renderVerdict` prints only failing ones; the count is on the demand's line and the hint only in `--json FILE`. The guide now says that.
- The draft said that sending an event again starts its jobs over. A new request first attaches to running jobs with the same key, then supersedes the old one (`src/scheduler.ts:340-355`).
- The draft said a Markdown file reaches its workspace's own tests only. `select.ts:159-163` reaches every suite whose inputs hold the file; dependents and type-checks exclude Markdown by default, so the guide says "usually".

The second reading also checked every message the guide quotes against the line that prints it: the policy refusals (`src/plan.ts:170,179`), the configuration refusal (`config.ts:224`), the cancel refusal (`src/server.ts:119`), the audit note (`src/scheduler.ts:542`), the fetch failure (`job.ts:207`), the progress line (`src/cli.ts:424`), the sweep's 200-item pieces (`.gate.d/90-events.ts:105`), bling's ten-second load sample (`src/hostd.ts:31`), the three-day log pruning (`src/hostd.ts:183`), and others.

### 6.1 The `timing` rule

Disagreement 8 was round 2's finding 8, and it had cost something: agent G sent a `timing` request (r1244, 74 seconds on uu's reserved CPUs) that measured a workload unrelated to its change, after about 2.5 minutes of workarounds. Three documents gave two answers. `AGENTS.md` said agents send `test` and `checkpoint`, "Nothing else", and the README said the same; the event table said `timing` is sent by "an agent or the coordinator"; and `AGENTS.md` itself asks for speed to be "Reported, not gated", measured through `tools/bench/uu.sh`, which sends a `timing` request.

The resolution separates two kinds of request. `test` and `checkpoint` are the only events an agent sends for a *verdict*. A `timing` request is not a verdict but a *measurement*. The guide's §7.5:

> `test` and `checkpoint` are the only events an agent sends for a verdict. A `timing` request is not a verdict but a measurement: an agent or the coordinator sends one when the work calls for speed numbers, through the bench's wrapper, `tools/bench/uu.sh LABEL [bench options…]`, which runs `npm run gate -- timing --label LABEL -- …`.

The README's "Who sends what" says the same. `AGENTS.md` is the repository's policy, not the guide's, so the author left it to the coordinator, who changed one bullet:

```diff
   - **agents:** `npm run gate -- test --base <the commit your branch started from>` while working, and `npm run
-    gate -- checkpoint --base …` at a milestone. Nothing else: neither selects every suite, however far a change
-    reaches (`--base` keeps a parent branch's changes out);
+    gate -- checkpoint --base …` at a milestone. No other verdict event: neither selects every suite, however far a
+    change reaches (`--base` keeps a parent branch's changes out). A `timing` request (`tools/bench/uu.sh`) is a
+    measurement, not a verdict: send one when the work needs a number;
```

and added the pointer to the guide. The coordinator's diary asks a reviewer to check that the wording "is a clarification of existing policy, not a new permission". The judge's suggested wording was narrower ("only for a before/after measurement the work calls for"); the PR's wording ties a `timing` request to a number the work needs, without the before/after condition.

## 7. The PR's gate

The author's last request, r1297, was a `test` of the finished guide on a clean tree: its plan took one demand, `test/tools/gate`, because the branch changed only the gate's documentation and files under `ttmp/`, and it passed. The coordinator then committed the `AGENTS.md` change and merged main into the branch (PR #32 had merged meanwhile), and the pull request's gate ran on the final tree:

```
PASS  pr ctk-034/user-guide (r1299) on tree dc8d82b75487907d after 3:38: 5957 items, 2744 run, 0 shared, 3213 already proven
```

Three facts about the PR explain why it could run at once and reuse most of its evidence. It changes no gate code by `src/code.ts`'s definition (documentation, Markdown and `test/` are excluded), so the server-code check that refused PR #31's first `pr` had nothing to refuse. It changes neither of the root files every suite reads (`package.json`, `package-lock.json`) nor any of the harness files, so no change moved every fingerprint. And its changes reach little: the gate's docs reach `test/tools/gate`, `ttmp/` is inert, and `AGENTS.md` is a root file outside the workspaces, which reaches only the suites that declare it.

For comparison, PR #31's last two gates (r1066 and r1103) ran 2,906 items and took 3,051 from evidence. r1299 ran 2,744 and took 3,213: 162 more items came from evidence. The sources do not break down the 2,744 items that ran. By the guide's own rules (§6.1, §6.4, §8.9), an item runs again although its inputs did not change when its fingerprint ends in `?`, when it is a known failure (never evidence), when its evidence is older than seven days, or when `pr`'s 5 % audit picks it.

Locally, the gate's doc tests (`selfcontained`, `suite-of-your-own`, `refs`) passed 8 of 8; on the server, r1293 (the draft) and r1297 (the finished guide) ran the gate's whole test suite, `checks-off 184 (5 skipped)` both times.

One consequence of the "done" rule applies to this report. Its diary is committed on `ctk-034/user-guide` after r1299, as the previous report's was on PR #31. The commit touches only `ttmp/`, an inert path, so it changes the tree's hash and no suite's fingerprint.

## 8. What is left

**Two generated field descriptions still name a ticket.** `config-api.md:160` (`memoryHeavy`: "… (CTK-029 design §6.4)") and `config-api.md:290` (`timing`: "gated (CTK-029): …") are generated from doc comments in `types.ts`, which is one of the harness files. Editing those comments changes every suite's fingerprint and is a change of gate code, which `pr` would refuse until the server is restarted from the branch. They are left for a code change that touches `types.ts` anyway. Disagreements 2 and 3 (a comment in `roots.ts` and a pointer in `.gate.d/10-suites-packages.ts`) and 7 (`--here`'s `log` hints) are left for the same reason: they live in code or configuration.

**CTK-035 changes output the guide quotes.** CTK-035 (branch `ctk-035/gate-usability`, in progress, four of its six items committed when this report was written) implements gate fixes from round 2's findings: a job that dies before reporting becomes one line with its cause; `--suites` names the tests of the changed workspaces it leaves out; `log` takes a job id; a superseded request is shown as `SUPERSEDED`, never `FAIL`; plans, submissions, `wait` and `explain` show expected durations; and `status --head` reports what is proven about the current tree. The first two change outputs the guide quotes (the dead job's form in §8.7 and chapter 13, the `--suites` plan in §4.4), the fifth adds to output it shows (plans, `wait`, `explain`), and the sixth would give §8.9's check of "done" a command of its own. The coordinator's diary records the plan: when CTK-035 merges, the guide's examples for those commands are updated from its diary's list. Until then the guide's examples match main's gate.

**Whether agents read it.** Round 2's judge found that the old guide already stated the two practices agents broke most, and that three of four agents read little or none of the gate's docs. PR #33 makes the practice easier to find: one chapter instead of subsections in two component chapters, a short path in the opening, rules stated with their reasons, and an `AGENTS.md` line that names chapters 1 and 8. No measurement yet shows whether that changes what agents do. A later round of the experiment, on a base that includes this guide, would answer it with the same detectors (polling runs, checkpoints before a passing `test`, final trees without a checkpoint).

**Length.** The guide is about twice the old one's length (2,050 lines against 1,017), which the coordinator's diary flags for review. The design's answer is the reading order: a reader who must send a request today reads chapters 1 and 8, and the rest is there when they need it.

## Sources

- PR #33: https://github.com/go-go-golems/compiler-toolkit/pull/33 (open; the body is the source for r1299 and the doc tests' 8 of 8)
- CTK-034 on `ctk-034/user-guide` (`ttmp/2026/12/08/CTK-034--gated-s-user-guide-a-generic-textbook-on-what-the-gate-is-for-how-it-works-how-to-write-suites-and-how-to-use-it-in-a-workflow/`), in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/user-guide`:
  - `design-doc/01-the-user-guide-outline-and-principles.md` (the reader, the principles, the chapter order, the guide vs the reference, where the old guide went)
  - `log/01-diary-user-guide.md` (the author, Steps 1-7: the code read, the real output, the disagreements, the draft's corrections) and `log/02-diary-coordinator.md` (the brief, the nine topics, the review, `AGENTS.md`)
  - `scripts/01-toy-repository.sh`, `gate/45-task.ts`, `gate/95-task-checkpoint.ts`
- The guide: `tools/gate/docs/user-guide.md` on the branch; the old guide, `git show origin/main:tools/gate/docs/user-guide.md`; the other docs and `AGENTS.md` via `git diff origin/main...ctk-034/user-guide -- AGENTS.md tools/gate`
- CTK-031 round 2 on `ctk-031/experiment` (`ttmp/2026/12/07/CTK-031--eh-experiment-four-agents-…/results/round-2/`): `judge/findings.md`, `comparison-r1-r2.md`
- CTK-035 on `ctk-035/gate-usability` (`/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-usability`): `git log` and the headings of `design-doc/01-six-usability-fixes-design.md`
- Code, in the user-guide worktree: `tools/gate/inputs.ts` (`HARNESS_FILES`), `test/selfcontained.test.ts` (the pointer check), `load.ts:46` and `verdict.ts:37` (the pointers users see), `docs/config-api.md:160,290`
