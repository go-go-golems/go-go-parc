---
title: "gated: a planner and one scheduler; 681 against 1,103 core-minutes on the phase 4c day, a PR gate in 5:38 with 3,052 of 5,957 items already proven"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
pr: https://github.com/go-go-golems/compiler-toolkit/pull/28
ticket: CTK-029
tags: [compiler-toolkit, testing, scheduling, ci, tooling, project-report]
status: pr-open
---

# gated

**PR #28** (`ctk-029/gated`, 56 commits, 158 files, +19,635 −2,765) replaces how this repository decides what to test, where, and when. Until now every `npm run gate` was its own scheduler and its own planner: an agent chose a tier, the run took slots on uu and bling, and nothing knew about any other run. After this PR:

1. **A planner** turns an *event* (`test`, `checkpoint`, `pr`, `integrate`, `timing`, `sweep`, `campaign`) and a change into the checks that event requires. The policy is a table in code, not a sentence in an agent's brief.
2. **One scheduler** on uu, called gated, takes every request from every agent and runs it on uu and bling, with ranks, fair share, backfilling, preemption and a rule for keeping timed runs quiet.
3. **Every runner reports per item**, so evidence, sharing and preemption work on single programs, scripts and test files instead of whole suites.
4. **Every suite declares what it reads**, and each job runs in a copy of only those files under `strace`. A read outside the declaration fails the job by name.
5. **Results are reused across trees** when their input fingerprints are equal, with a 5% audit at `pr` and a 7-day expiry.
6. **The gate is a self-contained tool.** It imports nothing from this repository; the repository describes itself in numbered scripts under `.gate.d/`. The legacy in-process runner is removed.

The work started from a prototype the user wrote (`gated.zip`, about 4,000 lines: a scheduler core, a simulated cluster with 23 scenarios, a socket server). It was built in seven phases by several agents in parallel and lands as one PR, at the user's request: "we just need one PR for all of CTK-029 once it's all done".

**Headline numbers:**

| | before | after |
|---|--:|--:|
| the phase 4c day replayed in simulation: core-minutes | 1,103 | **681** |
| the phase 4c day: the register-allocator bug found at | 74:12 | **31:11** |
| one changed test file (`packages/mid/test/opt.test.ts`): suites selected | 37 | **2** |
| a change to `tools/uu/timed.sh`: suites selected | 49 | **0** |
| this PR's own gate: the run after phase 7 (r129), then the final run (r184) | 20:21, every item run | **5:38, 3,052 of 5,957 items already proven** |
| items the audit re-ran in r184, and disagreements | – | **161, 0** |

> [!summary]
> - **Policy moved into code.** The overtesting of 2026-12-07 came from agents choosing how much to test. The planner's table makes "one full gate per PR" mechanical: nothing below `pr` may select every suite.
> - **One scheduler for everyone.** Ranks put an agent's short `test` ahead of a forty-minute `pr`; fair share and a weight for combined PRs order equals; a timed run gets a quiet host.
> - **Declared, enforced inputs make reuse safe.** A fingerprint of what a suite reads, checked under `strace` on every job, lets one tree's passes stand for another's. The fingerprint also had to cover how a suite runs, a gap found while wiring.
> - **A tool, configured by its repository.** `.gate.d/NN-name.ts` scripts declare suites, hosts, events and campaigns; a worktree adds its own through git-ignored `.local` links. All 124 families and 133 plans were identical before and after the move.

The previous report in this series covers phase 4c of the optimizer, whose day of testing is this PR's main motivating case: [[PROJECT REPORT - compiler-toolkit - Phase 4c - Vector Loops That Count Bytes, Rematerialization, always_inline and AArch64 Timing - Kernels at 1.07 Times clang on x86-64 and AArch64 - A Technical Deep Dive]].

## 1. Why: what went wrong on 2026-12-07

Everything in the table below happened in this repository on one day. The user asked about it three times: "are we overtesting again?", "are we still overtesting? what's going on?" and "are we overtesting? what's up".

| What happened | Cost |
|---|---|
| Three phase 4c agents, all feeding one future PR, each ran an `affected` gate. Each gate selected every suite, because a change to mid or the backend reaches everything. Their trees differed only in each agent's own files. | three 30–45 minute full gates of uu and bling, plus the combined branch's own |
| The vectorizer agent ran four 440-program Csmith campaigns, one per intermediate tree. | about two campaigns' worth of uu |
| CTK-027's timed run waited 50 minutes in uu's timing lock queue, behind about seven agents' timing runs, and was cancelled. | no precise overhead number for that PR |
| The uu half of the RV32 agent's gate never got a slot in 45 minutes. | a gate record made of "not run: interrupted" |
| The `always_inline` agent's baseline ran at uu load 37: clang's chibicc took 1,238 ms, against 482 ms when uu was quiet, even on the reserved CPUs. | a discarded baseline, 2.5× off |
| CTK-027 started a full gate thirty minutes into its work. | a full gate of uu, mid-work |
| PR #24's smoke runs skipped Doom, and a bug reached main; the next PR's full run caught it. | a bug in main |

The design doc names the common cause: **every `npm run gate` was its own scheduler and its own planner.** Agents decided how much to test, and the coordinator's briefs were the only policy. The briefs said "if affected selects everything, it is the gate", without "per PR, not per agent", and they were read in a way that cost a full gate twice. A policy that each agent has to remember and interpret is not enforced by anything.

Two separate problems hide in that table. The first is *over-asking*: an agent requests more checks than its event needs. The second is *poor sharing*: identical work runs several times, a short request waits behind a long one, and a timed run shares its machine with heavy jobs. A scheduler alone addresses the second problem. It cannot address the first, because an agent that asks for everything still costs everything, minus whatever another agent happens to share. On 2026-12-07 most of the cost was over-asking. That is why the planner was built in this ticket, not left as a follow-up.

## 2. The vocabulary and the shape of the system

A few terms carry the rest of this report.

- **Suite.** A check the repository defines: `spec/native` (the WebAssembly spec suites on the native backend), `corpus/torture/native`, `test/apps/c`, `realworld/sqlite/native`, and so on. A suite has an argv, a working directory, expectations (minimum counts per record key), and, after this PR, declared inputs.
- **Family.** The scheduler's name for a suite, with variants for engines (`corpus/torture` with `engine=native`), plus things that are not suites, such as the Csmith campaign and the timed benchmark run.
- **Item.** The smallest unit a runner reports on: a spec script (`v1/address`), a corpus program (`native/00040`), a real-world run (`zlib/native/example/run`), a benchmark cell (`ours/fib`).
- **Event.** Why a request is made: `test` while iterating, `checkpoint` at a milestone, `pr` on a pull request's final tree, `integrate` on a combined branch, `timing` for a timed run, `sweep` and `campaign` for scheduled long work.
- **Demand.** What the planner produces: a family, a variant, an architecture, a list of items, a strength (`required`, `recommended`, `diagnostic`) and a fingerprint of the family's inputs on the tree.
- **Evidence.** A record that an item passed on inputs with a given fingerprint, kept by the scheduler and usable by a later request whose demand has the same fingerprint.

The path of one request:

```mermaid
flowchart LR
  A["npm run gate -- pr<br/>(client, in the worktree)"] -->|"loads .gate.d/,<br/>plans demands,<br/>fingerprints them"| B["upload the tree<br/>to uu (and bling)"]
  B --> C["gated server on uu<br/>(scheduler + snapshot)"]
  C -->|"jobs"| D["executor on uu<br/>(hostd)"]
  C -->|"jobs, over ssh"| E["executor on bling<br/>(hostd)"]
  D --> F["agent.ts --job<br/>enforced under strace"]
  E --> G["agent.ts --job<br/>enforced under strace"]
  F -->|"ctk-records/2 lines"| C
  G -->|"ctk-records/2 lines"| C
  C -->|"ledger, records"| H["verdict by the client,<br/>with its configuration"]
  style C fill:#e8f0ff
  style H fill:#eaf7ea
```

The client plans locally, because the plan depends on the worktree's configuration and changed files. The server is a long-lived user process on uu, reached through an ssh-forwarded unix socket. uu was chosen because it is always on and holds the corpora; the laptop may sleep. Each host runs an executor that starts one agent per job, detached into its own process group, and streams that agent's item lines back. uu's server starts bling's executor over ssh, with a dedicated key that bling accepts only from uu's address and only with `restrict`. The verdict is computed by the client, with the requesting tree's expectations.

## 3. The planner: events decide what is tested

### 3.1 The table

The planner's policy is a table with one row per event. It lives in `.gate.d/90-events.ts` (after phase 7; in phase 2 it was `tools/gate/events.ts`). The design deliberately made it data rather than code, so that it can be read and argued over, and a test checks it.

| Event | Sent by | What it runs | Csmith |
|---|---|---|---|
| `test` | an agent, while iterating | type-checks of every workspace the change reaches; the tests of the workspaces it changed; for a compiler change, spec natively and the benchmarks' checksums | no |
| `checkpoint` | an agent, at a milestone | everything in `test`, plus the tests of every workspace the change reaches, the representative real-world programs natively (SQLite, Lua, zstd, Doom), and the conformance corpora of a changed front end | no |
| `pr` | the coordinator or the user | every suite the change reaches, required; the others recommended, within a 30-minute budget | once, 440 seeds |
| `integrate` | the coordinator, on a combined branch | as `pr`; items proven on the parts' trees with unchanged inputs count as evidence | none extra if every part ran its own |
| `timing` | an agent or the coordinator | a timed run through `tools/uu/timed.sh` on the reserved CPUs | no |
| `sweep`, `campaign` | a schedule or the user | the slow engines when asked for; long fuzzing | `campaign` is the campaign |

Each row picks suites with *takes*. A take names suite patterns, a condition and a strength. The conditions are:

- **`own`:** suites of a workspace the change edits itself;
- **`reached`:** suites of a workspace the change reaches (it, or a workspace it depends on, changed);
- **`rest`:** the suites the change does not reach.

The `test` row, as it stands in the configuration:

```ts
const TEST_TAKES: Take[] = [
  { suites: ['typecheck/*'], when: 'reached', strength: 'required', why: 'the type-check of every workspace the change reaches' },
  { suites: ['test/*'], when: 'own', strength: 'required', why: 'the tests of the workspaces it changed, checks off and on' },
  { suites: ['spec/native', 'bench'], when: 'reached', strength: 'required', why: 'for a compiler change: the spec suites natively and the benchmarks\' checksums' },
];
```

Every take carries a `why`, so the table documents its own reasons. (Correction, 2026-12-08: an earlier version of this report said the planner prints the `why` beside each demand. It does not: `plan.ts` collects it with each choice, but neither `plan`'s table nor its `--json` output includes it. `plan` prints each event's `runs` sentence instead.)

### 3.2 The rules

The table obeys rules that the planner enforces rather than trusts:

- **Nothing below `pr` selects everything.** `test` and `checkpoint` carry `mayTakeEverything: false`, and the planner refuses a plan that would take every suite without it. A mid change at `checkpoint` gets the middle tier, however far it reaches. This one rule makes "one full gate per PR" mechanical.
- **Slow engines only on request.** The interpreter and the RV32 emulator are planned only with `--engines`.
- **A campaign runs once, at `pr`, on the final tree.** This applies to every declared campaign, not to Csmith by name (phase 7 replaced the Csmith special case with this general rule).
- **A `pr` verdict lists every required item.** The scheduler's `ledger` lists every item of a request with its outcome. An item a job ended without is `error`, or `not-run` after a failed predecessor; it is never silently missing. PR #24's skipped Doom smoke step would have appeared there as `not-run`.

One choice in the table is worth a sentence of justification. `checkpoint` includes the tests of every workspace the change *reaches*, not only those it edits. Phase 4c is the reason: the rematerialization bug broke a test of apps/c, the RV32 agent's targeted gate had not run it, and only the combined gate found it. The planner's checkpoint for that agent runs `test/apps/c`.

### 3.3 What the table selects for the PRs of 2026-12-07

The planner's tests replay the pull requests of 2026-12-07 with their expected demand sets. The table below gives suites / core-minutes (uu's declared minutes × cores) per event, as measured in phase 2:

| case | `test` | `checkpoint` | `pr` required + recommended | today's `affected` |
|---|---|---|---|---|
| #21 workbench | 17 / 37 | 24 / 82 | 49 + 0 / 199 | 49 / 199 |
| #24 profiling, Doom | 11 / 36 | 18 / 78 | 40 + 9 / 193 | 40 / 193 |
| #26 sema/lower | 4 / 19 | 11 / 64 | 31 + 18 / 174 | 31 / 174 |
| #27 phase 4c | 8 / 30 | 16 / 78 | 37 + 12 / 190 | 37 / 190 |
| #27 rv32-remat (one agent) | 7 / 18 | 12 / 64 | 36 + 13 / 190 | 36 / 190 |

The last column is the finding. **Today's `affected` equals the `pr`'s required set in every case.** Each of the three phase 4c agents' gates was a pull request's gate. For the RV32 agent, the planner gives `test` 18 and `checkpoint` 64 core-minutes, where `affected` cost 190.

## 4. The scheduler

The prototype's scheduler core (`src/scheduler.ts`, 1,029 lines as received, 1,243 now) is a state machine with no clock and no processes of its own. It takes `submit`, `schedule`, `jobEnded`, `hostLost` and `hostBack`; it answers `explain` (why a job is not running); and it can `snapshot` and `restore` itself, so a restart loses nothing. Because it has no clock, the simulation drives it with a virtual one, and the scenarios are deterministic.

### 4.1 Ranks and aging

Each event has a rank; a lower rank is served first:

| event | rank |
|---|--:|
| `timing` | 0 |
| `test` | 1 |
| `checkpoint` | 2 |
| `integrate`, `pr` | 3 |
| `sweep` | 5 |
| `campaign` | 6 |

Every 5 minutes of waiting raises a job one rank (`agingMs`), so a `pr` cannot starve behind a stream of tests. About a sixth of a large host is held back for `test` work (`headroom.share: 0.17`: two of uu's twelve gate cores, none of bling's four), so an agent waiting on a short answer finds cores free.

### 4.2 Fair share, and the weight of a combined PR

Among jobs of equal rank the scheduler uses start-time fair queueing. Each requester has a virtual finish tag that advances by the work it is given; the requester with the earliest tag goes next.

Phase 2's simulation exposed a consequence. Among requests submitted together, ties are broken by the work left, so the smallest request goes first and a combined branch, which reaches almost everything, goes last. The fix was a weight: an `integrate` with *n* parts has weight *n*, and both the tie-break and the finish tag divide work by it. Ordering by work divided by weight is Smith's rule, which minimizes the weighted sum of completion times; with the combined branch weighted by its parts, that is the mean time to a verdict per pull request merged.

The `combined-pr` scenario, all requests submitted at once:

| weight of the combined branch | eve (apps/query) | bo (backend) | cy (apps/c) | combined |
|---|--:|--:|--:|--:|
| 1 | 7:14 | 18:37 | 35:32 | 53:23 |
| 3 | 7:14 | 36:03 | 53:21 | **27:45** |

The mean per merged pull request, with the combined one counting three, falls from 36:55 to 29:59. The small request is unaffected; the two large ones wait for the combined branch, which is the intended trade.

### 4.3 Backfilling and preemption

The scheduler uses EASY backfilling: a wide job reserves its start time, and narrower jobs may fill the gap before it only if they do not delay that start.

A `test`, `checkpoint` or `pr` job that has waited 2 seconds may stop preemptible jobs of a worse rank. Those jobs keep the items they finished; only unfinished items run again. This was checked live in phase 4. A `pr` request (r21) held 10 of uu's 12 cores; a probe `test` request took the 2 headroom cores for its first job, and its second job waited 2 s. The server log then said:

```
stop j27 on uu: preempted for j31 (probe test)
```

j27 was r21's bench job on x64. The probe passed in 23 s. Bench's 169 items then ran again as a new job, because bench writes its lines per kernel only at its last round, so the stopped job had finished none. Per-item records (§5) make preemption cheap only for runners that report as they go.

### 4.4 Quiet timing, and the calibration that relaxed it

In the prototype, `timing` was an exclusive resource that used none of the gate's cores, so gate jobs kept running beside a timed run. The 2.5× baseline of 2026-12-07 showed why that could be insufficient. The rule added in phase 5: while a `timing` job holds a host,

- other work on that host is capped at `quietCores`;
- no job marked `memoryHeavy` (the torture corpus, xz, MicroPython) is admitted;
- running jobs above the cap are preempted if they can be, or waited for if they cannot.

The cap must hold *before* the timed job starts. Otherwise a stream of short jobs keeps the host above the cap forever. The host is marked as quieting while the timed job waits, and takes no new work above the cap. In the `quiet-timing` scenario (model cap 4), the jobs beside the timed run held at most 4 cores instead of 10, no memory-heavy job overlapped it, and it started 3 s after it was asked for, after 4 preemptions; the cost was a `pr` that ended at 22:38 instead of 18:42.

The design's starting value of 4 was a guess, so phase 5 measured it. `scripts/02-quiet-calibration.sh` timed four clang kernels on uu's reserved CPU, 5 rounds each, in four conditions (medians):

| kernel | alone | beside 4 cores | beside 12 cores (with torture) | alone again |
|---|--:|--:|--:|--:|
| matmul | 471.33 ms | 471.23 ms | 470.29 ms | 471.55 ms |
| jacobi2d | 502.88 ms | 502.05 ms | 502.46 ms | 503.16 ms |
| sieve | 267.80 ms | 270.91 ms | 265.46 ms | 274.99 ms |
| fib | 687.32 ms | 701.33 ms | 701.47 ms | 679.89 ms |

The medians beside work were within 2.1% of alone's, and "alone again" was within 2.7% of the first alone run. Gate work moved the timings by no more than uu drifted on its own. The reserved L3 group of `tools/uu/timed.sh` already isolates a timed run from gated's 12 cores, and the load of 37 that produced the 2.5× is not reachable by gated, which holds uu to 12 cores. **uu's `quietCores` is therefore 12**: in effect no cap on core count there. The memory-heavy exclusion remains, and the cap stays in the scheduler for hosts that need it. The diary records the measurement's limit: real-world programs, with more memory traffic, were not measured as the timed workload.

Each timed job also records the host's load and the other jobs' cores at its start and end. That paid off at once: the first timing request through gated showed load 9 with "0 cores of other work", which was an old-driver gate another agent had started outside gated.

## 5. Per-item records

The scheduler's evidence, sharing and preemption are per item, but the runners reported per suite. Phase 3 gave every runner one contract. A runner reads its items from `GATED_ITEMS` and appends one JSON line per finished item to `GATED_RESULTS`:

```json
{"schema":"ctk-records/2","item":"v1/address","key":"v1","outcome":"pass","ms":412,"passed":95,"failed":0,"skipped":1}
```

- `item` is the runner's own name, exactly as its lister prints it (`--list-items` prints the items and runs nothing).
- `key` is the expectation key the item counts toward. The gate sums lines per key into the old records, so every existing minimum and verdict is unchanged.
- `outcome` is `pass`, `fail`, `timeout`, `error`, `not-run`, or `skip`. A `skip` is an item that does not apply on this target; it is counted as skipped, never as a pass.
- A spec script carries counts, because its unit of success is the assertion: v1 is 18,830 assertions in about 240 scripts.

| runner | item | lister |
|---|---|---|
| spec | `v1/address` (suite, script) | 221 scripts |
| c-testsuite | `native/00040` | yes |
| gcc torture | `native/20000112-1` | 1,644 native |
| wasi-libc's tests | `native/libc_test_functional_argv.wasm` | 120 |
| real-world harness | `zlib/native/example/run` | yes |
| bench check | `ours/fib` (build, kernel) | 169 |
| package tests, type-checks, `gb/*` | the whole suite | no |

The package tests stay one item each. `npm test` is each workspace's own script, a type-check followed by `node --test` over its globs, and making it run selected files would mean rewriting fourteen scripts. A coarse item is honest: it proves one thing, at a coarser grain.

The environment variables are read only in the runners' command-line mains. A package test that calls a runner's library (apps/c's real-world test calls `campaign()`) inside a gated job would otherwise inherit the job's `GATED_RESULTS` and write into it.

## 6. Declared inputs, enforced

### 6.1 Why the fingerprint has to be enforced

Evidence reuse is only as sound as the fingerprint. If a suite reads a file that its fingerprint does not cover, two trees that differ in that file get the same fingerprint, and one tree's pass is taken for the other's. The design states the priority directly: "a false pass is worse than any amount of overtesting." Reuse across trees was therefore switched on last, behind enforcement.

### 6.2 What a suite declares

A suite declares its own workspaces' paths, the dependency workspaces it reads (by what dependents read of them), root files, other paths, the npm workspace list, data by name, and tools. The spec suite's declaration:

```ts
workspaces: ['apps/wasm'],
// the runner and the compiler it drives (and the P4 board's host side, which the runner imports for --rv32-board),
// not apps/wasm's tests, benchmarks or P4 firmware
inputs: { own: ['package.json', 'src/**', 'p4/host/**'], tools: engine === 'native' ? ['node', 'cc'] : ['node'] },
```

Two older rules came in from CTK-017's set-aside branch. Ticket folders (`ttmp/`) reach nothing, by a checked rule: the suite `check/ticket-references` fails when a workspace's code names `ttmp/`. Root files (`package.json`, `package-lock.json`, `.gitignore`) reach by precise rules; a lockfile change that adds a third-party package reaches everything, while one that only changes a workspace's own entry does not.

### 6.3 How enforcement works

With enforcement on, a job runs in a sparse copy of the tree that holds only the suite's declared inputs, with a `node_modules` link farm in which an undeclared workspace's link dangles. The job runs under:

```
strace -ff -qq --seccomp-bpf -Z -y -s 4096 -e trace=%file -o <dir>/t <job argv>
```

`-Z` logs only failed calls, so a long job's trace stays small, and `--seccomp-bpf` stops the tracee only on file calls. After the job, every failed call on a path that is a file or directory of the *whole* tree, and not declared, is a read outside its inputs. Checking against the whole tree's file list means node's module probing, which tries many paths that exist nowhere, is not a finding. The job fails with:

```
<suite> on <host>: read outside its inputs: <files>
```

The copy lives under the host's root, not inside the worktree. Inside the worktree, node's module resolution would climb to the real `node_modules` for a missing package and read the real tree.

Enforcement found undeclared reads on its first runs, each a dependency a workspace-level rule had hidden:

- npm reading every workspace's `package.json` (declared as `inputs.npm`: the fingerprint takes the workspace list, not the files' contents);
- the real-world projects' shared `apps/c/realworld/wasi/missing.c`, named by the manifests of Doom, Lua and QuickJS;
- the spec runner's import of `apps/wasm/p4/host/serial.ts` for `--rv32-board`;
- a patch named in chibicc's manifest outside `patches/`;
- the gate's end-to-end test reading apps/typed;
- the simulation's model listing other workspaces' test files (now a committed snapshot, `sim/test-files.json`).

One blind spot is recorded in the diary. The trace sees failed opens, stats, accesses and execs; a directory listing that returns fewer entries is invisible to it. A suite that enumerates a directory it declares only part of can pass with less.

### 6.4 The fingerprint

The fingerprint (`ctk-inputs/4`) is a sha256 over:

- the git object ids of the declared files;
- the npm workspace list, when declared;
- the data's pins (sha256s from `.gate.d/02-data.ts`'s provider);
- the declared tools' versions, from the executors of that architecture;
- **the suite's definition** as the configuration resolved it: argv, lister, environment, cwd, report, jobs, timeout, engine, prefix; not its expectations, which the client applies to the records afterwards;
- **the harness**: the code every job runs through (`HARNESS_FILES`: the import closure of `agent.ts` and `job.ts`, and the reporter);
- the hosts' job environment for the architecture, and the hash of the worktree's `.local` configuration files when there are any.

A fingerprint missing a part (unpinned data, an unknown toolchain) ends in `?`. The scheduler keys such a demand by tree, whatever the policy:

```ts
private keyOf(d: Demand, tree: string): string {
  const params = d.params && Object.keys(d.params).length ? `|${JSON.stringify(Object.entries(d.params).sort())}` : '';
  // a fingerprint that misses a part (`?`) says nothing about another tree: keyed by tree
  return `${d.family}|${d.variant}|${d.arch}|${this.policy.keyBy === 'tree' || d.inputs.endsWith('?') ? `tree:${tree}` : d.inputs}${params}`;
}
```

A suite's fingerprint holds only the tools it declares, so a clang upgrade re-runs the native suites but not apps/query's tests. A Node upgrade still re-runs everything.

### 6.5 Selection follows the declarations

The same declarations drive selection: a changed file reaches a suite when the suite reads it. For the six pull requests of 2026-12-07 this changes little, because they change shared compiler code (#21: 49 suites before, 50 after, the extra one being the new `check/ticket-references`). For single-file changes the difference is large (suites / runs / core-minutes of `affected`):

| one changed file | before (2a09639) | after |
|---|--:|--:|
| `apps/c/test/realworld.test.ts` | 31 / 32 / 174 | 2 / 2 / 12 |
| `apps/c/realworld/zstd/manifest.json` | 31 / 32 / 174 | 9 / 10 / 61 |
| `apps/c/corpus/gcc-torture.ts` | 31 / 32 / 174 | 4 / 4 / 24 |
| `packages/mid/test/opt.test.ts` | 37 / 42 / 190 | 2 / 2 / 1 |
| `apps/wasm/test/remat.test.ts` | 35 / 40 / 189 | 2 / 3 / 8 |
| `tools/uu/timed.sh` | 49 / 54 / 199 | 0 / 0 / 0 |
| `.github/workflows/test.yml` | 49 / 54 / 199 | 0 / 0 / 0 |

Before, a change to a test file reached its whole workspace and every dependent; after, it reaches the suites that read the file. A change outside every workspace used to reach everything; now it reaches the suites that declare it, which for `timed.sh` and the CI workflow is none.

## 7. Evidence reuse, the audit and expiry

Two named policies decide whether evidence crosses trees. `SERVING` keys evidence by tree; it is what the server ran before enforcement. `REUSE` keys it by fingerprint and adds the audit; the server runs it now. Both expire evidence after 7 days.

**The audit.** A `pr` request re-runs a random 5% (at least one item) of the required items it would take from *another tree's* evidence. A re-run that does not pass fails the request with a message naming the proof it contradicts (`audit: <job> proved it on <tree>, with the same inputs; here it is fail`) and drops that work's evidence. Two scenarios show what the audit does and does not do:

- **`audit`:** every torture program is made to fail on bo's tree with the fingerprint unchanged (a planted false input). Under `REUSE`, the first `pr` re-runs 259 of the 5,179 items it would take from main's evidence; 85 torture programs among them fail; the request fails, the evidence is dropped, and the next request runs all 1,518 programs. Under the prototype's default (reuse without an audit) the same request passes: a false green.
- **`undeclared-input`:** apps/query's tests read apps/typed without declaring it, and cy breaks apps/typed. Without enforcement, cy's `pr` passes, taking apps/query's 6 test files from main's evidence. A 5% sample catches 6 bad items among 5,180 about 26% of the time, and the scenario states that chance instead of pretending the audit always catches it. With enforcement, main's own `pr` fails on the undeclared read, so nothing becomes evidence.

The two scenarios divide the labour. Enforcement prevents the false fingerprint; the audit catches what enforcement cannot see, with a known probability.

**Evidence must outlive its jobs.** The client judges a request from the item lines, and an evidence item's line lives with the job that proved it. Phase 4's `prune()` dropped jobs after two days, which would have left a request reusing three-day-old evidence with items and no lines, a failing verdict. `prune()` now drops evidence past its 7 days and keeps the jobs that live evidence names. The store remains the scheduler's snapshot, written whole at most once a second; after the first full `pr` it was 2,388,412 bytes holding 5,791 proven items.

**Reuse, live.** After r122 passed three suites, the same request on the same tree (r126) took 0:00 with 3 items already proven. After a diary commit made a new tree (r127), every fingerprint was equal; two items came from r122's evidence and the audit re-ran the third, which agreed.

## 8. The gate as a self-contained tool

### 8.1 Why phase 7

After phases 1 to 6 the engine was generic, but its boundary was not. `catalogue.ts` imported `SUITES` from `tools/gate/suites.ts`; the Csmith and timed-bench families were hard-coded; `plan.ts` special-cased Csmith; `inputs.ts` held per-workspace exclusions and read this repository's pin files. The user asked for the boundary back: "ultimately i will want to make them a self contained tool. They should be able to load testing scripts from .gate.d/...js", with worktree overrides "symlinked as ....local.js (which is git ignored), and order of the files 01-... 02-... determines loadnig order". `tools/gated` merged into `tools/gate` as one workspace, `@go-go-golems/ctk-gate`.

### 8.2 The loader and the API

The loader takes every file directly in `.gate.d/` whose name matches:

```ts
const NAME = /^(\d+)-(.+?)(\.local)?\.(js|ts|mjs|mts)$/;
```

Files load by their number compared as a number, so `2-x` comes before `10-y`, and shared and `.local` files form one sequence; a tie is broken by the rest of the name. Node strips TypeScript types itself, so there is no build step. This repository's configuration:

```
.gate.d/
  01-hosts.ts              laptop, uu, bling; the server on uu, which starts bling's executor over ssh
  02-data.ts               the data-pin provider, the spec fetch, ttmp/ inert
  10-suites-packages.ts    type-checks and package tests (29 suites)
  20-suites-wasm.ts        the spec suites
  30-suites-c.ts           corpora, libc-test
  35-suites-bench.ts       bench
  36-suites-realworld.ts   the real-world ladder (72 suites)
  40-suites-gb.ts          the Game Boy checks
  50-campaigns.ts          Csmith as a campaign, the timed run, two proposed families
  60-inputs.ts             input rules per workspace, on-request engines
  90-events.ts             the event table
  lib.ts                   a helper the scripts import; not numbered, so not loaded
```

Each script exports one function that receives the configuration so far and changes it through `g.suite`, `g.host`, `g.event`, `g.campaign`, `g.timing`, `g.inputRule`, `g.dataPins`, `g.onRequest`, `g.inert` and a few more. Each declaration kind has `.replace`, `.remove` and `.get` by name, so a later file can override an earlier one. The API refuses unknown keys, a suite without inputs (unless marked `unenforced` with a reason), and an event table that breaks the planner's rules, each refusal naming the file.

### 8.3 Worktree overrides as `.local` links

A worktree's own gate scripts live in its ticket's folder, committed with the ticket. `npm run gate -- link ttmp/…/gate` creates a relative symlink such as `.gate.d/55-eh-spec.local.ts` for each, and `.gate.d/*.local.*` is git-ignored. When the branch merges, the ticket's files reach main but no link does, so main's gate loads only the shared files. To keep an override, a PR moves it into `.gate.d/` as a regular numbered file.

Three safeguards keep overrides visible and contained:

- every command prints the loaded files first, so an override never acts silently;
- `pr` and `integrate` refuse a configuration that loads any `.local` file, so a pull request's gate is always the tracked configuration;
- the `.local` files' hash enters every fingerprint, so a request with an override never shares results with one without.

The toy repository's test shows the first line with an override linked:

```
config: .gate.d/ 01-hosts.mjs, 10-suites.ts, 50-only-a.local.ts -> ticket/gate/50-only-a.ts, 90-events.ts (1 .local: this worktree's own)
```

and `plan pr` then exits 2 with `pr: the configuration loads .gate.d/50-only-a.local.ts, a worktree's own`.

### 8.4 The server never runs configuration code

Design-doc/02 first had the server load the configuration from files sent with the request. The built version is stricter. The server is shared by every worktree, so a worktree's script (a `.local` file, or a branch's change) must never execute there. The client loads `.gate.d/` and attaches to each demand what its job needs, already resolved: `run: {tool, suite, inputs, fetch}`. The executor starts that tree's `<tool>/agent.ts --job`, and the job runs from the job file. Hosts and the server's own settings reach uu and bling as `deploy.json`, written by `server up` from the client's configuration. The request also carries the configuration's identity (a hash, and each file's name, `local` flag and sha256), which the server logs.

The whole configuration is deliberately *not* in every fingerprint; only the suite's own definition is. A tracked `.gate.d/` change reaches, through selection, the families its file declared, and a change to an unnumbered helper such as `lib.ts` reaches everything. Putting the whole configuration in every fingerprint would make a change to one suite's minimum rerun every suite, with no change to any job's work.

### 8.5 Proving it generic

- **`test/selfcontained.test.ts`** scans the package's imports and fails on anything outside the package and Node's standard library.
- **`test/toy.test.ts`** builds a two-workspace git repository in a temporary directory, with its own `.gate.d/`, a runner that passes when `src/answer.txt` says 42, and the gate copied to `vendor/gate`. It runs `plan` for each event, a `--here` run enforced under strace, a failing run (the answer changed to 41: exit 1, `FAIL` naming `test/b`), and `link`/`unlink`.
- **`test/same-plans.test.ts`** compares the planner after the move with a fixture taken before it: the nine PR cases of 2026-12-07 and phase 6's ten single files, times seven events. **All 124 remaining families and 133 plans are identical**, Csmith's campaign requests included. The stated exceptions are the gate's own suites (tools/gated's families merged away; tools/gate's and `check/ticket-references`' inputs and definitions changed, picked in the same places with the same strength).

The toy repository found a rule in the wrong place. Its plans first failed with `policy: test selects every suite, which only pr and above may`: in a repository of two suites, a change to one workspace reaches both. The guard itself was right; what was wrong was that `config.ts` refused `mayTakeEverything: true` for `test`, `checkpoint` and `timing` by name, which is this repository's policy, not the tool's. The rule moved into this repository's `90-events.ts`.

## 9. Removing the legacy runner

The old driver (`npm run gate -- --local quick|affected|full`) is gone: `gate.ts`, its packing (`schedule.ts`), its reports, its slots, its per-run copies, its result cache and their tests. `agent.ts` shrank from 384 lines to its `toolchain()` and the `--job`/`--list` dispatch. The one way in is `tools/gate/bin/gate.ts`.

A local run, for the laptop or for CI, still exists, but not as a second code path. `npm run gate -- EVENT --here` joins the same planner, the server's scheduler driver (`Remote`) and the executor (`Hostd`) in one process, with the worktree itself as the tree and the state in a temporary directory. It needed nothing new in the scheduler or executor: `Hostd` already accepts a map from tree ids to paths and treats a mapped tree as complete.

Before the old driver was removed, phase 4 ran the same five suites through gated and through it on one tree (`ca3ad4886bd8173d`): **37 of 37 records equal**, and PASS from both.

## 10. The measurements

### 10.1 The phase 4c day, replayed

Phase 2 added a scenario of the phase 4c day to the simulation (it needs the planner), on the catalogue generated in phase 1 from the real suites. It runs the day four ways: as it happened and as the planner would have had it, under today's scheduling (the `TODAY` policy: first come first served, two slots per host, a cache keyed by tree) and under gated.

| | core-min | Csmith seeds | requests below `pr` asking for every suite | bug found at | combined verdict at |
|---|--:|--:|--:|--:|--:|
| as it happened, today's gate | 1,103 | 2,200 | 2 | 74:12 | 90:44 |
| as it happened, gated | 1,062 | 2,200 | 2 | 78:14 | 96:32 |
| planned, today's gate | 692 | 440 | 0 | 40:09 | 73:49 |
| planned, gated | **681** | **440** | **0** | **31:11** | **63:21** |

The table separates the two problems of §1. With the agents' requests as they were, gated alone saves little (1,062 against 1,103 core-minutes) and delivers the combined verdict later, because fair queueing serves the agents' smaller requests first. The planner carries most of the gain: 1,103 to 692 under the old scheduling. The two together find the register-allocator bug at 31:11 instead of 74:12.

These are simulation numbers on a model of the hosts. The prototype's README calls its own figures "directions, not measurements", because the slowdown model is coarse.

### 10.2 This PR's own gates

The PR was gated three times through gated, every job enforced:

| request | tree | time | items | run | already proven | result |
|---|---|--:|--:|--:|--:|---|
| r62 (phases 1-6) | `3cd21d50cca1dcf7` | 21:48 | 5,958 | 5,958 | 0 | FAIL: `check/ticket-references` (§11.2) |
| r129 (phase 7) | `405af80a4890d9ea` | 20:21 | 5,957 | 5,957 | 0 | FAIL: `test/tools/gate` 137 < 139 (§11.5) |
| r184 (final) | `fba289379364074a` | **5:38** | 5,957 | 2,905 | **3,052** | **PASS** |

- **r62** was the first run of every suite in enforced form. No job read outside its inputs, so the twenty suites that had never run enforced (the gb checks, the corpora, libc-test, the checked and round-trip spec suites, the real-world suites, apps/workbench's tests) needed no new declaration. Its counts matched main's last records for 50 suites and differed for 3, each explained: packages/toolkit's count grew on main after the record; tools/gate gained tests; torture's 57 skipped programs are never listed under the item contract, so none is counted. 2 suites had no record on main.
- **r129** ran every item again, correctly: phase 7 changed the job code, so every harness hash and every fingerprint changed. The diary records the decision not to bend the harness list to keep r62's evidence.
- **r184** reused 3,052 items. The audit checked 161 of them; none disagreed. The ledger: 4,952 passed, 1,005 known failures in suites that allow them; 54 of 54 demands pass. The server reported about 62.5 minutes of job time not spent.

The 2,905 items r184 still ran are not a failure of reuse. c-testsuite, the torture corpus and gb's image check read data without a pin, so their fingerprints end in `?` and are keyed by tree, and a new commit made a new tree. Known failures are never evidence. Pinning those data sets is on the list of what is left.

The gate's own tests end at 140 on the laptop, and the simulation's 128 scenario expectations all hold.

## 11. What went wrong and was fixed

### 11.1 A stack overflow reading a trace

The first `pr` request of the integrated branch (r1) ran for five minutes before the server log said:

```
j36 realworld/micropython/native on uu: 782 item lines dropped (no enforced end: its end does not say it was enforced); they run again
```

The job's agent had died with `RangeError: Maximum call stack size exceeded at readTraces (…/tools/gate/enforce.ts:150:71)`. `readTraces` collected missed paths with `out.push(...missedPaths(…))`. A whole-program build's include search misses paths by the hundred thousand, and spread arguments are passed on the stack. No suite that large had run enforced before. The fix collects paths in a `Set`, each once, and a job whose trace cannot be read ends `infra`. A 300,000-line trace test fails on the old code and passes on the new.

Two things worked as designed here. The server's `vet` refused the dying job's 782 streamed passes, because only an end that says the job ran enforced and read nothing outside may turn lines into evidence. And the cleanup cost became visible: the crashed jobs left traces of 377 MB and 376 MB, which a normal job deletes at its end.

The same request exposed a second bug: `wait r1` never returned after `cancel r1`. `Scheduler.endRequest` (cancel, supersede) did not call `onReport`, so the waiters were never resolved. It does now, with a test.

### 11.2 The merge's stale ticket reference

r62 failed one suite:

```
FAIL  check/ticket-references @x64  uu  ok 0 (1 failed)
stale: tools/bench/uu.sh no longer has "--exclude 'ttmp/**/sources'" (refs.ts NAMES)
```

Phase 6 had declared `tools/bench/uu.sh`'s rsync exclude as the one line of workspace code allowed to name `ttmp/`, and the list fails on a stale entry. Phase 5, in parallel, had replaced that rsync with a gated `timing` request. The two branches merged without a textual conflict but with a semantic one. The fix dropped the stale entry. The rerun covered only the suites the fix reaches (`test/tools/gate`, `test/tools/gated`, `check/ticket-references`): r118, then r122 after §11.3's change, each PASS in 0:24.

### 11.3 The fingerprint gap

Wiring the reuse switch found that the fingerprint covered the declared files, the data pins and the tool versions, but not the suite's own definition and not the gate's harness. Under `REUSE`, a change to a suite's argv, or to the reporter that counts its tests, would have produced an equal fingerprint and reused another tree's passes. `ctk-inputs/3` added a hash of the definition (without expectations, which the client applies afterwards) and the git ids of the harness.

The first version of the harness was every `tools/gate/*.ts` except `suites.ts` and `events.ts`. That made the fix of §11.2, a change to `refs.ts`, stale every suite's evidence for a file no job loads. The harness became `HARNESS_FILES`, the import closure of `agent.ts` and `job.ts` plus the reporter, with a test that keeps the list equal to the closure. Phase 7's `ctk-inputs/4` added the hosts' job environment and the `.local` hash.

### 11.4 `server up`'s relative paths

The first `server up` of phase 7 failed:

```
bash: line 1: ctk-uu/gated/server.log: No such file or directory
the server did not start: see the log above
```

The ssh helper strips `~/` from paths, and the start command changes into `app/` first, so the log, pid and state paths were relative to the wrong directory. The old code wrote `~/ctk-uu/gated` and let the shell expand it. The fix writes `"$HOME"/<dir>` (c9debee).

### 11.5 The miscounted minimum

r129 failed one suite: `test/tools/gate/checks-off on uu: 137 passed, expected at least 139, 3 skipped`. Three of the gate's tests skip inside a gated job: the enforced test in `remote.test.ts` (strace does not nest) and two planner tests that read git history (the uploaded tree is not a git checkout). The minimum had counted only the first. It is 137 now (87fbfbf), and r184 passed.

### 11.6 Smaller findings

- **`private declare` in TypeScript.** `tsc` accepts a method named `declare` after `private`, but Node's type stripping reads `private declare` as the field modifier: `SyntaxError: Unexpected identifier 'declare'`. tsc passing is not proof that Node will load a `.ts` file. The method was renamed.
- **An import cycle.** `job.ts` imported helpers from `agent.ts`, whose evaluation was waiting on its own `await import('./job.ts')`. The cycle never settled, and Node warned `Detected unsettled top-level await`. The helpers moved to `prepare.ts`.
- **Late results.** A job that finishes during its executor's 30-second grace, after the server has called the host lost, is thrown away and run again. Live in phase 4, spec/native on bling finished all 221 items in the grace, and the server ran its 163 unreported items again. The fix needs a new scheduler entry and is on the list below.

## 12. What is left

From `tasks.md` and the PR:

- **Csmith's runner in `.gate.d/50-campaigns.ts`.** The campaign is declared and planned, but it has no `argv`, so at `pr` it is noted (`csmith: no runner in the configuration`) and not submitted.
- **Keeping the results of jobs that ended while their host was lost** (§11.6). This needs a scheduler entry for late results, the executor not forgetting such jobs on hello, and under enforcement the end's trace verdict.
- **Pinning c-testsuite, torture and the gb ROMs,** so those suites' fingerprints stop ending in `?` and their evidence can be reused.
- **Building each corpus once across its per-engine suites.** Each engine's suite compiles the corpus itself; sharing one build needs a build job with `after` ordering and a build directory the engine jobs can read.
- **The P4 board as a runner**, and the laptop as a host for `test` events (open question 5).
- **Agreement with the old driver on two more trees** stays unchecked in tasks.md; the driver it would compare against was removed in phase 7.
- **The open questions of design-doc/01 §10**, among them whether `checkpoint` should include one real-world round trip.
- **CTK-030**, a dashboard for gated (HTTP and server-sent events on uu's loopback), was designed during phase 7 at the user's request. It has no code yet.

## Sources

- PR #28: https://github.com/go-go-golems/compiler-toolkit/pull/28
- Designs: `ttmp/2026/12/07/CTK-029--…/design-doc/01-gated-from-the-prototype-to-the-scheduler-every-agent-s-tests-go-through.md` (phases 1-6, with "As built" notes) and `02-phase-7-the-gate-as-a-self-contained-tool-configured-by-gate-d.md`
- Diaries: `ttmp/2026/12/07/CTK-029--…/log/01` (the prototype and the planner), `02` (per-item records), `03` (the server, the executor, quiet timing), `04` (declared inputs, enforced), `05` (integration and the PR gate), `06` (phase 7)
- The prototype's README and scenario report: `ttmp/2026/12/07/CTK-029--…/reference/`
- Scripts: `ttmp/2026/12/07/CTK-029--…/scripts/02-quiet-calibration.sh`, `04-selection-before-after.ts`, `05-counts-vs-main.ts`, `06-plans-before-phase7.ts`
- Code, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit` on `ctk-029/gated`:
  - `.gate.d/` (this repository's configuration; `90-events.ts` is the planner's table)
  - `tools/gate/config.ts`, `load.ts` (the API and the loader)
  - `tools/gate/src/plan.ts`, `catalogue.ts` (the planner)
  - `tools/gate/src/scheduler.ts`, `policy.ts` (ranks, fair share, the cap, evidence, the audit)
  - `tools/gate/src/remote.ts`, `hostd.ts`, `server.ts`, `deploy.ts`, `here.ts` (the server, the executors, `--here`)
  - `tools/gate/job.ts`, `enforce.ts`, `inputs.ts` (enforced jobs and the fingerprint)
  - `tools/gate/README.md`, `tools/gate/docs/scheduler.md`
  - `tools/gate/test/same-plans.test.ts`, `selfcontained.test.ts`, `toy.test.ts`
