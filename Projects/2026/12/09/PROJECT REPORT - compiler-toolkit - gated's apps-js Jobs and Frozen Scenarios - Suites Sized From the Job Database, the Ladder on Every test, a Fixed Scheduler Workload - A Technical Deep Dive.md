---
title: "gated's apps/js jobs and frozen scenarios: suites sized from the job database, the ladder on every test, and a fixed workload for the scheduler's tests"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch:
  - ctk-js/gate-jobs
  - ctk-js/gate-scenarios
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/44
  - https://github.com/go-go-golems/compiler-toolkit/pull/45
tickets: [CTK-JS-001, CTK-JS-002, CTK-JS-003, CTK-JS-005, CTK-040, CTK-041]
tags: [compiler-toolkit, testing, scheduling, ci, tooling, simulation, measurement, project-report]
status: open
---

# gated's apps/js jobs and frozen scenarios

Two small pull requests change how the compiler-toolkit's test gate treats apps/js, the repository's JavaScript engine, and how the gate's own scheduler is tested. **PR #44** (`ctk-js/gate-jobs`, one commit, dbe38b8) rewrites the declared cost of apps/js's two suites from what the gate's job database measured, and moves apps/js's package ladder into every `test` request. **PR #45** (`ctk-js/gate-scenarios`, one commit, a9f007b) makes the scheduler's simulated scenarios read a frozen snapshot of the gate's configuration instead of the live `.gate.d/` directory, because a suite added on one branch had made two of those scenarios fail without any change to the scheduler.

Both changes are a few lines of configuration or loading code. What makes them worth a report is the reasoning behind each line: what a suite's `jobs:` and `minutes:` mean once jobs are charged by measured use, why a check that interprets and a check that compiles belong under different rules in the event table, and what a scheduler's test should hold fixed. The report builds the vocabulary first (§1–2), then follows each pull request from the evidence to the change (§3–4 for #44, §5–7 for #45), and ends with the gates and what is left (§8–9). Every number comes from the pull requests, the two tickets' diaries, the code on the two branches, or queries against the job database run on 2026-12-09 (times UTC).

**Headline numbers:**

| | |
|---|---|
| `test/apps/js`, declared before #44 | `jobs: 2` (elastic to 8), `minutes: 2` |
| measured before #44, uu | 70–296 s at 6.0–9.5 threads (90th percentile) in the unbounded runs the diary queried; up to 3,355 MB peak |
| measured before #44, bling | 110–290 s at about 1.2 threads (the same runs) |
| declared after #44 | `jobs: 4`, `minutes: 3` |
| measured after #44 (r2203) | uu: 4 workers, 136 s, 4.65 threads, 1,609 MB; bling: 4 workers, 120 s, 3.87 threads, 1,313 MB |
| `ladder/js` | declared 2 min, timeout 20; ran 4–16 s; now `minutes: 0.3`, `timeout: 10`, and in every `test` of an apps/js change |
| scenarios that failed on CTK-JS-005's branch | merge-day: 3 of 5 pull requests earlier (claim: at least 4); no-class-starves: the campaign's first batch at 38:53 (claim: 30–37 min), 250 seeds (claim: at least 500) |
| the snapshot | `sim/config.json`: main at ba858da, 123 suites, 7 events, 3 hosts, 15 workspaces; 9,973 lines |
| gates | #44: `pr` r2203 PASS, 6,005 items (1,883 run, 3,460 from other requests' jobs, 662 already proven); #45: `pr` r2366 PASS after 3:49, 6,005 items (1,885 run, 4,120 already proven) |

> [!summary]
> - **A suite's `jobs:` became a real bound in PR #42.** Before, `node --test` sized itself from the CPUs it could see, so apps/js's tests ran 6–10 files at once on uu whatever the suite declared. Since #42 passes the grant to it as `--test-concurrency`, a declared 2 would have held a growing test suite to two files at a time. #44 sets 4, and its own gate ran the suite in about two minutes on both architectures.
> - **The ladder runs on every `test`, as `own`.** It takes seconds and is how the engine's progress is measured. While it only interprets, only an edit to apps/js can change its result, so a change elsewhere does not select it. PR #46 (CTK-JS-003) later made it `reached`, because its compiled columns run code from apps/c, mid and the backends.
> - **The scheduler's scenarios simulate a fixed configuration.** They make claims about ranks, aging and fair queueing on one workload. Reading `.gate.d/` live made every branch's new suite part of that workload. They now read `sim/config.json`, refreshed only on purpose; the configuration's own tests still read `.gate.d/` live.
> - **One coupling is left.** A catalogue test still compares the frozen catalogue's size with the live one. With CTK-JS-005's suite added it fails, `127 !== 128` (§7).

This report builds on four earlier ones. The gate's events, planner and scenarios were introduced in [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]]. The job database whose rows appear below is described in [[PROJECT REPORT - compiler-toolkit - gated's Job Database - Every Job's CPU and Memory in SQLite, and Jobs That Use a Third of the Threads They Are Given - A Technical Deep Dive]]. PR #42's charges and elastic workers are in [[PROJECT REPORT - compiler-toolkit - gated Overcommit - Jobs Charged Their Measured Bursts, Memory Planned, and Quiet Timing That Follows the Measurement - A Technical Deep Dive]] and [[PROJECT REPORT - compiler-toolkit - gated's Elastic Jobs and Two Timing CPUs - Workers Granted From Capacity Nobody Waits For, Batches That Wind Down, and an L3 Group Held Only While Its Run Runs - A Technical Deep Dive]].

## 1. The gate: suites, events and takes

The gate decides which checks a change must pass before it lands, and runs them on two shared machines: uu, an x86-64 Ryzen with 16 cores the gate may use, and bling, an AArch64 GB10 of which the gate uses at most 4 cores. The server that schedules the work, `gated`, runs on uu.

A **suite** is one test runner the gate knows, declared as data in a `.gate.d/NN-name.ts` script: a command, how it reports, the architectures it runs on, its cores, its expected minutes, its timeout, the workspaces whose code it runs, and the minimum number of tests that must pass. Its **items** are the units it can run one by one: rungs for the package ladder, the whole `npm test` run for a workspace's test suite. A **family** is one suite's work as the scheduler sees it, and a **job** runs some items of one family on one host.

An agent does not choose suites. It sends an **event**, and the event's row in the **event table** (`.gate.d/90-events.ts`) chooses them. Three events matter here:

- **`test`** is sent by an agent while it iterates. It should take minutes and covers what the change most directly touches.
- **`checkpoint`** is sent at a milestone. It adds the tests of workspaces that depend on the change, representative real-world programs, and the conformance corpora of a changed front end.
- **`pr`** is sent by the coordinator on a pull request's final tree. It takes every suite the change reaches, as required.

Each row is a list of **takes**. A take names suite patterns and says which of the matching suites it selects, relative to the change. The table's header defines the three kinds:

```ts
// `own`, suites of a workspace the change edits itself (a workspace's own tests also when one of its
// Markdown files changed); `reached`, suites of a workspace the change reaches (it, or a workspace it depends on,
// changed; a change outside the workspaces reaches the suites that declare it); `rest`, the suites it does not reach.
```

The difference between `own` and `reached` is the subject of §4, so a concrete case helps. apps/js depends on packages/mid. An edit to packages/mid *reaches* apps/js, because apps/js runs mid's code, but it does not edit apps/js; for that change apps/js's suites are `reached` and not `own`. An edit inside apps/js makes them both. `test`'s row, before PR #44, was three takes:

```ts
const TEST_TAKES: Take[] = [
  { suites: ['typecheck/*'], when: 'reached', strength: 'required', why: 'the type-check of every workspace the change reaches' },
  { suites: ['test/*'], when: 'own', strength: 'required', why: 'the tests of the workspaces it changed, checks off and on' },
  { suites: ['spec/native', 'bench'], when: 'reached', strength: 'required', why: 'for a compiler change: the spec suites natively and the benchmarks\' checksums' },
];
```

The **planner** turns an event and a change into demands: for each selected suite and architecture, the items to run and an estimate of how long they take, computed from the suite's `minutes`. The **scheduler** turns demands into jobs on hosts. It chooses by rank (`timing`, `test`, `checkpoint`, `integrate`/`pr`, `sweep`, `campaign`, in that order), uses fair queueing among equal ranks, and raises a waiting job one rank every five minutes (aging). The **job database** (`state/gate.db` on uu) records every job's wall time, CPU time, peak resident memory, the 90th percentile of its busy threads over 10-second windows (`cpu_p90`), its workers and the cores it was charged.

## 2. What a suite's numbers mean after PR #42

Every workspace's `npm test` becomes a suite through one loop in `.gate.d/10-suites-packages.ts`. The fields this report is about are `jobs`, `upTo`, `env`, `minutes` and `timeout`:

```ts
for (const t of TESTS)
  g.suite({
    name: `test/${t.ws}`,
    what: `npm test in ${t.ws}`,
    cwd: t.ws,
    argv: ['npm', 'test'],
    report: 'node-test',
    arch: t.arch ?? ['x64'],
    jobs: t.jobs ?? 2,
    // elastic at its start (CTK-041): up to 8 test files at once when the host has room nobody waits for; each
    // workspace's test script passes CTK_TEST_JOBS to node --test as --test-concurrency
    upTo: 8,
    env: { CTK_TEST_JOBS: '{jobs}' },
    minutes: t.minutes ?? 0.3,
    timeout: 20,
    ...
```

PR #42 gave three of these fields new meaning.

**`jobs` is the least a job is granted, and `{jobs}` is what it is granted.** With `upTo: 8` the suite is elastic: a job starts with at least `jobs` workers and may be granted up to 8 when its host has capacity no waiting job could use. The grant replaces `{jobs}` in the suite's environment, and apps/js's test script passes it on:

```json
"test": "npm run check && node --conditions=ctk-source --test ${CTK_TEST_JOBS:+--test-concurrency=$CTK_TEST_JOBS} test/*.test.ts && TK_CHECKS=1 node --conditions=ctk-source --test ${CTK_TEST_JOBS:+--test-concurrency=$CTK_TEST_JOBS} test/*.test.ts"
```

Without `--test-concurrency`, `node --test` runs one fewer test file at once than `os.availableParallelism()`, which follows the process's CPU affinity. A job pinned to bling's 2 cores therefore ran one file at a time, while a job on uu, where CTK-040 lets jobs float over all the gate's CPUs, ran as many files as it had ready. Before PR #42, the declared `jobs: 2` described neither host. Since PR #42, a tree whose configuration sets `CTK_TEST_JOBS` runs exactly its grant.

**A job is charged what its family was measured to use, not its width.** The scheduler counts a job against its host's capacity by its **charge**: 1.1 × the largest 90th-percentile thread count over the family's last five jobs of 30 s or more, divided by the host's hardware threads per core (2 on uu), with the figure taken per worker for an elastic suite so that the charge follows the grant. A family that runs unbounded is charged for it, whatever its `jobs:` says.

**`minutes` is the planner's price.** It is the expected wall time on uu, and it becomes the demand's estimate, which the scheduler uses for packing and for its forecasts. `timeout` is when the job's process group is killed.

## 3. PR #44: apps/js's suites, sized from the database

When PR #42 merged, the user asked every agent with gate jobs to revisit them:

> We update the gate tool on main after merging #42, rebase / merge main and see what you need to adjust / improve your gate jobs to be perfect, not too much, just enough.

CTK-JS-001's diary, step 7, records the answer, starting from the job database. The rows below come from that query, rerun for this report with each job's request; a blank `workers` means the job's tree had no elastic configuration yet, so `node --test` was unbounded.

| request (branch, event) | arch | workers | wall s | CPU s | p90 threads | peak MB | planner's estimate s |
|---|---|---|---|---|---|---|---|
| r1996 (ctk-js-002, checkpoint) | x64 | | 70 | 244 | 6.01 | 1,332 | 60 |
| r2017 (ctk-js-002, checkpoint) | x64 | | 114 | 525 | 8.73 | 2,270 | 120 |
| r2080 (ctk-js-002, pr) | x64 | | 132 | 592 | 8.68 | 2,333 | 120 |
| r2129 (ctk-js-003, test) | x64 | | 296 | 1,254 | 9.52 | 3,355 | 240 |
| r2017 | arm64 | | 288 | 310 | 1.17 | 609 | 120 |
| r2080 | arm64 | | 289 | 310 | 1.19 | 612 | 120 |
| r1939 (ctk-042, PR #42's pr) | x64 | 2 | 90 | 154 | 2.35 | 673 | 60 |
| r2144 (ctk-042, pr) | x64 | 2 | 268 | 514 | 2.50 | 986 | 120 |

The suite is CPU-bound. Its slowest tests are differential tests that run random inputs through mid's interpreter, Wasm and native code: the diary lists the generic versions on mid, Wasm and native at 85 s, `longjumps.js` compiled at 76 s and the random-arguments test at 66 s, measured locally. Every file runs twice, checks off and on, and a run costs about 300 CPU-seconds on bling.

Against those rows, the declaration `jobs: 2, minutes: 2` was wrong in both directions:

- **On uu it understated the parallelism.** Unbounded, the suite kept 6 to 9.5 threads busy at its 90th percentile and peaked at 3.3 GB, while declaring 2 cores. CTK-040's charges absorbed part of this (those jobs were charged 3.78 to 4.8 cores), but the declaration itself was false.
- **Once bounded, 2 would have been too few.** After PR #42, `{jobs}` is the bound, and the least is what a job gets on a busy host. r2144's job at 2 workers took 268 s on uu. Later that morning, branches that carry more apps/js tests ran at 2 workers on uu in 660 s (r2310, ctk-js-006), 678 s (r2325, ctk-js-003) and 625 s (r2358, ctk-js-003), and on bling in 553 and 570 s (r2325, r2358). Those trees have more tests than the one #44 was sized on, but they show what a least of 2 costs as the suite grows.
- **The planner's price was too low.** The estimates were 60 to 240 s for jobs that ran up to 296 s unbounded and longer bounded.

The package ladder had the opposite problem. `ladder/js` runs seven pinned npm packages (ms, fast-deep-equal, cookie, semver, picomatch, acorn, React's `renderToString`) on apps/js's interpreter and compares each one's output with node 22's. It was declared at 2 minutes with a 20-minute timeout, and ran in 4–16 s on one core at about 400 MB.

PR #44 sets both from the measurements:

```ts
  // ... CPU-bound differential tests (random inputs on
  // mid's interpreter, Wasm and native code), each file twice (checks off, on): about 5 CPU-minutes a run on bling, more
  // on uu, where node --test ran 6 to 9 files at once before CTK_TEST_JOBS bounded it (the job database, 2026-12-09):
  // 4 workers, about 3 minutes
  { ws: 'apps/js', expect: { 'checks-off': at(224), 'checks-on': at(224) }, arch: ['x64', 'arm64'], jobs: 4, minutes: 3, fetch: ['node-22.23.5'], inputs: { tools: NATIVE_TOOLS } },
```

```ts
    jobs: 1,
    // 5 to 16 s for the seven rungs, about 400 MB (the job database, 2026-12-09); compiled columns will add to it
    minutes: 0.3,
    timeout: 10,
```

Four is a least, not a fixed count: the suite keeps `upTo: 8`, so an idle uu may still grant more. The diary gives no derivation of the 4 beyond the measurements. It lies between the 2 that the bounded runs showed to be slow and the 6 to 9.5 threads of the unbounded runs, and it is all of bling's 4 gate cores, so both architectures can grant it in full. The diary's `plan test --base origin/main` for an apps/js edit priced the result at 3.0 minutes on 4 cores for `test/apps/js` and 18 s for `ladder/js`, on each architecture.

### What the new settings did

The pull request's own `pr` gate, r2203, ran the new settings. Its jobs, found through the database's `job_requests` table:

| job | family | arch | workers | wall s | CPU s | p90 threads | peak MB | estimate s | charge |
|---|---|---|---|---|---|---|---|---|---|
| j2205 | test/apps/js | x64 | 4 | 136 | 423 | 4.65 | 1,609 | 180 | 10.97 |
| j2206 | test/apps/js | arm64 | 4 | 120 | 316 | 3.87 | 1,313 | 180 | 4 |
| j2208 | ladder/js | x64 | | 8 | 10 | | 433 | 18 | |
| j2281 | ladder/js | arm64 | | 5 | 3 | | 371 | 18 | |

(A first arm64 ladder job, j2209, was preempted and replaced by j2281; `pr` jobs are preemptible.)

The bounded job on uu kept about half the threads busy that the unbounded runs did, used about half their memory, and finished in about two minutes, as did bling's. The planner's estimates are now 180 and 18 s.

One number in this table shows how charges follow history. j2205 was charged **10.97 cores** for a job that then kept 4.65 threads busy. The family's last five measured jobs on uu included r2213's unbounded run, 9.97 threads on a nominal 2 workers, which is 4.985 threads per worker; four workers at that rate, × 1.1, ÷ 2 threads per core, is 10.97. The next apps/js `pr`, r2374 on CTK-JS-003's branch (which had taken #44's settings), started at 05:40 with 4 workers and was charged 3.09 cores. By then the window held five bounded jobs, the largest per worker at 2.81 threads on 2 workers, and 1.405 × 4 × 1.1 ÷ 2 is 3.09. The charge corrected itself once five bounded jobs had run.

> [!note] The pull request's comment and the database
> The comment that reports r2203's result says bling granted 2 workers and took 155 s, and that `ladder/js` on x64 took 11 s. In the database those figures belong to jobs of other requests that ran beside it: the arm64 `test/apps/js` job of r2310 (ctk-js-006's `test`) and the x64 ladder job of r2290. r2203's own jobs are the ones in the table above: 4 workers and 120 s on bling, 8 s for the ladder on uu. The verdict is unaffected.

## 4. The ladder on every `test`, and why `own`

Before PR #44, the ladder ran from `checkpoint` on, in the row for front ends' conformance corpora. PR #44 moves it into `TEST_TAKES`, which `checkpoint`'s row also includes:

```ts
const TEST_TAKES: Take[] = [
  ...
  { suites: ['ladder/*'], when: 'own', strength: 'required', why: "apps/js's package ladder (seconds; the measure of its progress): real npm packages against node" },
];
```

and removes it from the corpora row:

```ts
      { suites: ['corpus/*', 'libc-test/*', 'spec/native-checked'], when: 'own', strength: 'required', why: "the conformance corpora of a changed front end (apps/c: c-testsuite, torture, libc-test; apps/wasm: the spec suite checked; apps/js's package ladder is already in test)" },
```

There are two reasons. The ladder costs seconds, so adding it to every `test` of an apps/js change costs about 18 s per architecture. And it is the measure the JavaScript engine is judged by: the work of the CTK-JS tickets is to make more real npm packages run, and an agent that sees the ladder only at a checkpoint learns of a rung that broke, or one that now runs, a milestone late.

The take is `own`, not `reached`, because of what the ladder ran at the time. Every rung was interpreted by ign, apps/js's own SSA form of V8's bytecode, whose ops each have an evaluator over host values (`apps/js/src/ir.ts`, `src/translate.ts`). The suite's declared inputs are apps/js's own files:

```ts
inputs: { own: ['package.json', 'src/**', 'ladder/**', 'tools/node22.*'], tools: ['node'] },
```

A change to packages/mid or a backend reaches apps/js as a workspace, but it cannot change what an interpreted rung prints. Selecting the ladder for such a change would spend 18 s per architecture to prove nothing new; `own` names exactly the changes that can move it. The diary states when this stops being true: "when it gains compiled columns (CTK-JS-003 on), it becomes `reached`."

That happened the same day. PR #46 (CTK-JS-003, `ctk-js-003/strings-functions`) adds the columns `mid`, `wasm` and `native` to the ladder: each rung's program compiled whole and run on mid's interpreter, as Wasm and natively. Its diff to the same take reads:

```ts
  // apps/js's package ladder compiles whole programs since CTK-JS-003 (its columns mid, wasm, native run apps/c's WASI
  // runners, mid and the backends): a change to any of them changes what it measures, so `reached`
  { suites: ['ladder/*'], when: 'reached', strength: 'required', why: "apps/js's package ladder (the measure of its progress): real npm packages against node, interpreted and compiled whole" },
```

It also adds `runtime/**` and the native toolchain to the suite's inputs. #44's `minutes: 0.3` and `timeout: 10` carry over into #46, with #44's caveat that the compiled columns will add to the time.

## 5. PR #45: the scheduler's scenarios

`tools/gate/sim/` is a second, simulated gate. It runs the real scheduler core (`src/scheduler.ts`, a state machine with no clock of its own) against a model cluster with a virtual clock, simulated job durations and injected faults. A **scenario** is a script of requests submitted to that cluster over virtual time, together with expectations about what the scheduler does with them. There are 28, in `sim/scenarios/`, run by `test/scenarios.test.ts`. They test scheduling decisions: who goes first, whether a waiting class eventually runs, whether two requests share a job, what happens when a host disappears.

A scenario needs a workload, and the model built it from the repository's configuration. `sim/model.ts` loaded `.gate.d/`, generated the catalogue of families from it (each family's cores, minutes, architectures and the workspaces its result depends on), and listed items for each family: test files from a separate snapshot (`sim/test-files.json`), 240 scripts for the spec suites, and as many items as a records suite expects to pass. When a scenario has an agent edit packages/mid and send `integrate`, the model's planner selects every suite that edit reaches under the live event table, priced at the live `minutes`.

Two scenarios carry claims tuned to that workload. **merge-day** (`sim/scenarios/day.ts`) runs five agents through a day of iterations, checkpoints and pull requests, with a Csmith campaign in the background, once under gated and once under a model of the old gate. Among its expectations:

```ts
// with inputs declared per workspace (design §6.6 makes them finer), a change to mid, the backends or apps/c reaches
// most of the ladder, so four of the five pull requests are large; fair queueing serves the smaller ones first
const earlier = Object.keys(agents).filter(who => (pr(agents[who]!)?.finishedAt ?? Infinity) < (pr(old.agents[who]!)?.finishedAt ?? Infinity));
c.expect(lastPr(old) > lastPr({ sim, agents, fuzz }) && earlier.length >= 4, ...);
```

**no-class-starves** (`sim/scenarios/fairness.ts`) keeps uu saturated for forty minutes with `integrate` requests from three agents (edits to packages/mid, apps/c and packages/toolkit), while a Csmith campaign waits at the lowest rank. With aging at five minutes per rank, the campaign outranks everything after thirty minutes:

```ts
const { sim, done } = script(5 * MIN);
const never = script(0);
c.expect(done >= 500, `with aging, ${done} of the campaign's 2,000 seeds have run after forty minutes`);
c.expect(never.done === 0, `without it, ${never.done}: there is always an integrate job to run first`);
const first = sim.runs.find(r => r.family === 'csmith');
c.expect(!!first && first.start >= 30 * MIN && first.start <= 37 * MIN, `its first batch starts at ...`);
```

The scenario's real claim is the second expectation: without aging, nothing of the campaign runs. The first and third measure one workload: how much of uu the integrate stream leaves free, and when cores come free after the thirty-minute mark.

### What broke

CTK-JS-005 (`ctk-js-005/collector`) adds a garbage collector to apps/js and a stress suite for it, `stress/js-gc`: every corpus program compiled whole, with a collection at every allocation and the heap verified, on Wasm and native code, measured at 264 s on uu. On that branch apps/js also depends on apps/c, whose WASI runners execute its whole programs. An edit to packages/mid or apps/c therefore reaches apps/js's suites, the new stress suite among them, and the requests in both scenarios grew. With that branch's `.gate.d/`, two scenarios failed:

- **merge-day:** 3 of the 5 pull requests finished earlier under gated; the claim is at least 4.
- **no-class-starves:** the campaign's first batch started at 38:53 instead of between 30 and 37 minutes, and 250 seeds ran instead of at least 500. Without aging, 0 seeds ran, so aging still worked.

Nothing in the scheduler had changed. A suite declared on a branch had changed the scenarios' workload, and with it numbers that were only true of the old workload. Every branch that adds or slows a suite reached by mid, apps/c or the toolkit would meet the same failures.

### The decisions

The user's first instruction, for merge-day, was "just delete that test". The coordinator then explained that these scenarios are the scheduler's tests, not gates that compiler work should have to pass, and proposed simulating a frozen configuration. The user answered "go ahead, do it, PR", and then asked: "does that mean we can restore merge-day config?" It did: on the frozen configuration merge-day holds again, so it stays. The quotes are from CTK-JS-002's diary, step 10.

## 6. The change: a snapshot, loaded in place of `.gate.d/`

`sim/freeze-config.ts` loads the configuration as the gate does and writes it to `sim/config.json`:

```ts
// Frozen from main at ba858da (2026-12-09, after PR #42).

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findRoot, loadConfig } from '../load.ts';

const config = await loadConfig(findRoot(fileURLToPath(new URL('.', import.meta.url))));
const { root: _root, origin, ...rest } = config;
const out = new URL('./config.json', import.meta.url);
writeFileSync(out, JSON.stringify({ ...rest, origin: [...origin] }, null, 1) + '\n');
console.log(`${fileURLToPath(out)}: ${config.suites.length} suites, ${Object.keys(config.events).length} events, ${Object.keys(config.hosts).length} hosts, ${config.workspaces.length} workspaces (config hash ${config.hash.slice(0, 12)})`);
```

Two fields need care. `root` is the absolute path of the checkout that ran the script and would be wrong in any other, so it is dropped. `origin`, a `Map` from each declaration to the script that made it, does not survive `JSON.stringify`, so it is written as an array of entries. `sim/model.ts` reverses both:

```ts
/** the configuration the scenarios simulate: a snapshot of .gate.d/ (sim/config.json; see the header), with the root
 * of the repository this copy of the gate is in */
const FROZEN = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8')) as Omit<Config, 'root' | 'origin'> & { origin: [string, Config['origin'] extends Map<string, infer O> ? O : never][] };
export const CONFIG: Config = { ...FROZEN, root: findRoot(fileURLToPath(new URL('.', import.meta.url))), origin: new Map(FROZEN.origin) };
```

The rest of the model is unchanged; the catalogue is built from `CONFIG` exactly as before. The snapshot holds the loaded configuration whole: the scripts' texts and hashes (`files`), 123 suites, 7 events (`test`, `checkpoint`, `pr`, `integrate`, `timing`, `sweep`, `campaign`), 3 hosts, 15 workspaces with their dependencies, the campaigns and the input rules. Its configuration hash, `25caddba529c`, is the one r2366 recorded for #45's tree, whose `.gate.d/` is main's.

A frozen configuration does not follow later changes to main, PR #44 included. In the snapshot, apps/js's tests are still the pre-#44 suite:

```json
"name": "test/apps/js", ... "jobs": 2, "upTo": 8, "env": { "CTK_TEST_JOBS": "{jobs}" }, "minutes": 2, "timeout": 20,
```

That is the intent. The scenarios' claims were tuned on this workload, and they should change when someone decides the workload should change: by running `node sim/freeze-config.ts` and reviewing what each scenario then reports (`npm run report` writes every scenario's story, expectations and timeline to `out/SCENARIOS.md`). `docs/scheduler.md` now says so in its scenarios section.

### What stays live

The snapshot is for the scenarios only. The tests whose subject is the configuration itself still load `.gate.d/` live, through `test/repo.ts`:

```ts
export const CONFIG = await loadConfig(findRoot(fileURLToPath(new URL('.', import.meta.url))));
export const catalogue = () => catalogueOf(CONFIG);
```

`plan.test.ts` checks the planner on this repository's configuration, and `same-plans.test.ts` replays recorded pull requests' changes through the live event table and compares the plans with recorded ones; PR #44's description notes that its event-table change was checked this way. A branch whose new suite has a mistake in it, a pattern that names no suite or an input it does not declare, should fail these. The split follows the question each test answers: the configuration's tests ask whether this branch's configuration is right, and the scenarios ask whether the scheduler decides well on a known configuration.

### Why there is no npm script for the freeze

The obvious convenience is a `"freeze"` script in `tools/gate/package.json`. It was left out because of how the gate decides whether a branch changes the gate itself. `src/code.ts` hashes the gate's code so that a request records which scheduler ran it:

```ts
/** directories under the gate's that no server or executor runs: a change there changes nothing the hash stands for */
const SKIP = new Set(['node_modules', 'out', 'test', 'docs', 'examples', 'sim']);

export function isGateCode(rel: string): boolean {
  const parts = rel.split('/');
  return !SKIP.has(parts[0]!) && !rel.endsWith('.md') && !parts.some(p => p.startsWith('.'));
}
```

`sim/`, `test/` and `docs/` are outside the hash; `package.json` is inside it. A `pr` or `integrate` request whose change touches gate code is refused while the server runs other code (`codeCheck`: "this branch changes … and the server runs other …: npm run gate -- server down, then server up from this tree"), because its verdict would otherwise come from a scheduler that is not the one under review. A one-line script would have required redeploying the server to gate a change that alters nothing the server runs. Without it, every file #45 touches is outside the hash, and its `pr` ran on the deployed server.

## 7. Checks, and the coupling that is left

The diary and the pull request report `npm test -w tools/gate` at 258 passing, and a decoupling check: with CTK-JS-005's `.gate.d/37-suites-js-gc.ts` copied in, the live configuration has 124 suites, and all 29 tests of `test/scenarios.test.ts` pass, merge-day and no-class-starves included.

I repeated that check for this report in a scratch copy of the branch (`git archive origin/ctk-js/gate-scenarios`, with the stress suite's file taken from `origin/ctk-js-005/collector`), and it holds:

```
✔ scenario no-class-starves: The lowest rank still gets its turn (378.31872ms)
✔ scenario merge-day: Five agents, five kinds of work, one day (522.470821ms)
ℹ pass 29
ℹ fail 0
```

The automated review on #45 (Codex, on a9f007b) found one place the coupling survives. `test/catalogue.test.ts` checks that the simulation's catalogue covers every family, and its first line compares the frozen catalogue with the live one:

```ts
test('the simulation reads the catalogue: its hosts have the data of every suite of their architecture', () => {
  assert.equal(CAT.families.length, catalogue().families.length);
```

`CAT` is now built from the snapshot and `catalogue()` from `.gate.d/`, so a branch that adds a suite fails this test although every scenario passes. In the same scratch copy, with the stress suite added:

```
✖ the simulation reads the catalogue: its hosts have the data of every suite of their architecture (0.906804ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  127 !== 128
```

Without the added file the same test file passes, 6 of 6. The review suggests checking the frozen catalogue on its own terms, every family's data present on some host of its architecture, rather than against the live catalogue's size. At a9f007b the branch has no commit addressing it.

## 8. The gates

Both pull requests passed their `pr` gate on their final trees, native only:

- **#44, r2203** (tree e8083ef3ee0f): 6,005 items, 1,883 run for this request, 3,460 taken from other requests' jobs, 662 already proven. Its 32 required items, from the database's `demands` table, were the tests of all fifteen workspaces (apps/js's and apps/wasm's on both architectures), the ladder's 7 rungs on each architecture, and the ticket-reference check; all passed.
- **#45, r2366** (tree 2bff804fd022), after 3:49: 6,005 items, 1,885 run and 4,120 already proven. A change confined to `tools/gate/sim`, `tools/gate/docs` and a ticket's diary required two items, which in the `demands` table are `test/tools/gate` and `check/ticket-references` (the pull request's comment names the second as the type-check); both passed.

## 9. Key points and what is left

- **A declared cost is a claim the database can check.** `jobs:` and `minutes:` were set once, when apps/js's tests were few, and stayed while the tests grew and while PR #42 changed what `jobs:` controls. One query showed both errors.
- **Since PR #42, `jobs:` bounds an `npm test` suite.** Before, it bounded nothing on uu. A least that is too small now costs wall time on a busy host, as the 2-worker runs of 550–680 s on later branches show.
- **Charges follow the last five measured jobs.** The first bounded apps/js job on uu was charged 10.97 cores because its family's history was unbounded; within the hour the charge was 3.09.
- **`own` and `reached` should match what can change a suite's result.** An interpreted ladder depends on apps/js alone; a compiled one depends on apps/c, mid and the backends. The take moved from one to the other when the suite's content did, in #46.
- **A scheduler test should hold its workload fixed.** The scenarios now simulate main at ba858da. Updating the snapshot is a deliberate step with a review of the scenarios' output; the configuration's own tests still see every branch's `.gate.d/`.

Three things are left. The catalogue test's comparison with the live family count (§7) will fail on the first branch that adds a suite after #45 merges, starting with CTK-JS-005's. The snapshot predates #44, so once #44 merges the scenarios simulate apps/js's old costs until someone refreshes it. And the 4-worker least for `test/apps/js` was sized on CTK-JS-002's 224 tests; PR #46 raises the suite to 301 tests at `minutes: 4`, and the first bounded runs on those trees are the measurement to check it against.

## Sources

- PR #44, `origin/ctk-js/gate-jobs` (dbe38b8): `.gate.d/10-suites-packages.ts`, `.gate.d/90-events.ts`, `apps/js/README.md`, `tools/gate/README.md`; CTK-JS-001's diary, step 7: `ttmp/2026/12/08/CTK-JS-001--apps-js-real-npm-packages-on-the-ign-interpreter-the-package-ladder-and-the-front-end-s-gaps/log/01-diary.md`.
- PR #45, `origin/ctk-js/gate-scenarios` (a9f007b): `tools/gate/sim/freeze-config.ts`, `tools/gate/sim/config.json`, `tools/gate/sim/model.ts`, `tools/gate/docs/scheduler.md`; CTK-JS-002's diary, step 10: `ttmp/2026/12/08/CTK-JS-002--apps-js-a-baseline-compiler-for-every-function-on-numbers-tagged-values-generic-ops-speculate-nothing/log/01-diary.md`.
- Read for context: `tools/gate/sim/scenarios/day.ts`, `sim/scenarios/fairness.ts`, `tools/gate/src/code.ts`, `tools/gate/test/catalogue.test.ts`, `tools/gate/test/repo.ts`, `tools/gate/types.ts`, `tools/gate/docs/scheduler.md` (the charge); PR #46's diff to `.gate.d/` (`origin/ctk-js-003/strings-functions`); CTK-JS-005's `.gate.d/37-suites-js-gc.ts` (`origin/ctk-js-005/collector`).
- The job database: `npm run gate -- db "SELECT … FROM jobs …"`, and the same over `job_requests` and `demands`, run on 2026-12-09 around 05:45 UTC from `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-plan`.
