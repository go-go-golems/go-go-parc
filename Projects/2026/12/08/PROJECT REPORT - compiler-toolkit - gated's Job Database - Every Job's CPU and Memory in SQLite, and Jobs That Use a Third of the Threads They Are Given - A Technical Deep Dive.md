---
title: "gated's job database: every job's CPU and memory in SQLite, and jobs that use a third of the threads they are given"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-037/gate-db
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/36
tickets: [CTK-037, CTK-036]
tags: [compiler-toolkit, testing, scheduling, tooling, sqlite, capacity, measurement, project-report]
status: merged
merged: 2026-12-09 (94188c8, with the review fix 1e62d68)
---

# gated's job database

PR #36 (CTK-037, branch `ctk-037/gate-db`, open; at 229195f its last code change is 2a22f06) gives gated, the gate's server on uu, a record of everything it runs. The record is a SQLite file beside the server's state, `state/gate.db`. It holds every request, demand, job, attempt, waiting reason, item and end; each host's load and busy CPUs; and the CPU time and resident memory of every job's process tree, sampled once a second on the job's host. The branch starts at 9f3b7f5, the merge of PR #34, and has seven commits changing 26 files (+3,040 −9). The user asked for it in one message:

> could we add sqlite support to log every job and its stats and all that? make a new docmgr ticket, design doc, then implement. then use that to get proper numbers and insights to the facts brought up in the design doc.

"The design doc" is CTK-036's, an analysis of two timed runs earlier that day which left placeholders where its data ran out. Two later messages shaped the rest of the work. After the first analysis the user asked: "ok the cores were handed out but the actual cpu was apparently idle. do you record that as well? real core utilization?" That question added each host's `/proc/stat` to the record. Then: "and yes you can deploy the server as many times as you want". With that permission the server was redeployed from this branch at 22:00 UTC, and the live record, CPU included, began the same evening.

The PR is a tool plus a measurement made with it, and this report puts the measurement first. Section 1 defines the units the numbers depend on. Section 2 presents what the record says: where request time goes, how uu's slots are booked, how much of a booked slot is used, what limits further concurrency, what two scheduling rules cost, and how far the scheduler's estimates are off. Sections 3 to 9 explain the design: why a record separate from the scheduler's state, the schema, how the record follows the scheduler without hooks, the executor's sampler and why it lives in the deployed code, failure isolation, the import of the past, and the `gate db` command. Section 10 lists the alternatives, 11 the tests, 12 the deployment and the gates, 13 what failed along the way (including a recorder bug found after the first deployment), and 14 what is left.

**Headline numbers:**

| | |
|---|---|
| the PR | 7 commits, 26 files, +3,040 −9; `src/db.ts` 595 lines before the fix, `src/usage.ts` 189, `src/db-cli.ts` 217, `docs/db.md` 188; the gate's tests 228 of 228 locally |
| the history imported | server 0cfb9f, 2026-12-08 01:00–21:22 UTC: 88 requests, 1,411 jobs (1,178 that ran), 130,686 items; 136,855 rows in 1.3 s, a 15 MB file |
| where request time goes | a checkpoint took 22.3 min on average; the job that ended last had waited 19.4 min and run 3.7. A pr: 9.7 min, 8.0 of it waiting |
| uu while jobs queued | 375 minutes with jobs queued for uu: 10–12 of its 12 slots handed out for 291 of them, exactly 10 (the headroom policy) for 259 |
| given against used (live, first 25 min, 43 uu jobs) | the jobs used **34 %** of the hardware threads they were given (138.6 of 413.7 thread-minutes) |
| uu's gate CPUs, from `/proc/stat` | 24–29 % of the 24 gate threads busy while 62–83 % of the 12 slots were handed out; the jobs' own samples account for 97 % of the busy time |
| memory | peak resident memory (an upper bound) of 2.4–3.3 GiB per real-world job; uu has 62 GiB |
| the memory-heavy and quiet rules | 13 jobs held for 59 queue-minutes in two timed runs, for 3 minutes of work; one checkpoint's verdict 32.0 min late |
| the scheduler's estimates | mean run over estimate from 0.4 to 4.3 by family |
| deployments | 22:00:18 UTC (gate code 3cad86064d00; its own state imported, 136,019 rows, 735 ms to begin) and 22:46:08 UTC with the recorder fix (gate code dc0bfc2aadee) |
| PR gate r1514 | PASS on the final tree 47c8549cea3de84b, after 4:03: 5,957 items, 2,745 run, 3,212 already proven (r1502 PASS after 14:04 on the tree before the recorder fix) |

> [!summary]
> - **The queue sets request latency, and the queue forms while uu is booked.** A checkpoint's last job waited five times as long as it ran. While jobs queued, uu had 10–12 of its 12 slots handed out for 291 of 375 minutes; the commonest state, 10, is the headroom policy keeping two slots for `test` work.
> - **Booked is not busy.** In the first live record, every family kept about 1.2–1.9 hardware threads busy whether it held 4 or 8, a third of what it was given. The hosts' `/proc/stat` agrees, and the jobs account for 97 % of the busy time, so the idle capacity is real. Memory, at up to 3.3 GiB per real-world job against uu's 62 GiB, is what limits how many more jobs uu could run.
> - **A record, kept apart from the scheduler.** The scheduler never reads it. It is filled from the scheduler's state at each save rather than through hooks, a failing write never stops the gate, and the past is imported through the same row builders as the present.
> - **Measured where every tree is measured.** The executor, which is the deployed gate code, samples each job's process tree from `/proc` every second and the host's CPUs from `/proc/stat` every 10 s, so every job is measured whatever tree it runs.

The previous reports in this series cover PR #34, the usability fixes whose forecast relies on the estimates that §2.7 measures: [[PROJECT REPORT - compiler-toolkit - gated's Usability Fixes From Round 2 - A Scheduler That Forecasts Itself, status --head, and a Stop That Cannot Be Lost - A Technical Deep Dive]]; and PR #31, whose server-code check (B4) decided when this branch's `pr` could run: [[PROJECT REPORT - compiler-toolkit - gated After the EH Experiment - 18 Fixes Ranked by Four Agents' Evidence, and a Server-Code Check That Refused This PR's First Gate - A Technical Deep Dive]]. Its §2.3 saw the headroom state of §2.3 below in CTK-031's window. The report on PR #28 explains the scheduler itself: [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]]. The user guide's report explains the gate's model for a newcomer: [[PROJECT REPORT - compiler-toolkit - gated's User Guide as a Textbook - The Model First, Two Checkpoint Rules, Seeds as Items, and Every Output From a Real Run - A Technical Deep Dive]].

## 1. The vocabulary and the units

The gate runs every test in this repository. `npm run gate -- EVENT` plans what the event needs for a worktree's change, uploads the tree, submits it to gated, and judges the verdict. The numbers in section 2 depend on the following terms, and most of all on the difference between a slot and a hardware thread.

- A **request** is one submission (numbered `r1502`) for an **event**: `test` while iterating, `checkpoint` at a milestone, `pr` for a pull request's final tree, `timing` for a measurement. Each event has a **rank**, lower first: timing 0, test 1, checkpoint 2, pr 3 (`src/policy.ts:15`). Requests and jobs share one id sequence, so `r1457` does not mean 1,457 requests; the history below holds 88.
- A **demand** is one suite on one architecture that a request needs. The server runs demands as **jobs** on **hosts**, and each job runs **items** (single tests, programs or files). A **family** names a suite's jobs, such as `realworld/xz` or `spec/native`.
- A **hardware thread** is a CPU as Linux numbers it. uu (an AMD Ryzen 9 3950X) has 32. Each physical core runs two hardware threads, and the second is its **SMT sibling**: the two share the core's execution units, so one busy thread out of two does not mean that half the core is idle.
- A **slot** is what the scheduler counts as a core. On uu a slot is a physical core with its SMT sibling, for example CPUs `0,16` (`.gate.d/01-hosts.ts:29`). The gate has 12 slots on uu, CPUs 0–11 with their siblings 16–27, which is 24 hardware threads; CPUs 12–15 and 28–31 are reserved for timed runs. On bling (AArch64) a slot is one CPU, and the gate has 4.
- A job is **given** `max(width, cores, 1)` slots, where `cores` is what its suite declares (`jobs:` in `.gate.d/`) and `width` what it received at its start. On uu, a job given 2 slots may run on 4 hardware threads.
- A job **uses** the CPU time of its process tree divided by its run time: the average number of hardware threads it kept busy. Used over given, both in hardware threads, is its **use**. This report says "threads" for hardware threads throughout.
- **Headroom** is a scheduling policy: `headroom: { share: 0.17, forRankAtMost: 1 }` (`src/policy.ts:22`) keeps 17 % of a host's slots, two on uu, free for work of rank 1 or lower while checkpoint and pr jobs wait. A job waiting in that state says `waiting for 2 cores on uu (and 2 kept for test work)`.
- A **timed run** holds uu's `timing` resource and measures on a reserved CPU. While it measures, a job declared **memory-heavy** may not start on uu (`memory-heavy: it waits while j1420 times on uu`, `src/scheduler.ts:920`), and other work is capped at `quietCores` slots.
- The **estimate** of a job is `fixedMs + perItemMs × items`. The scheduler uses it for reservations, for backfilling and for the forecast that PR #34 added.
- The **scheduler's state** is `state/scheduler.json`, which the driver (`src/remote.ts`) saves at most once a second after a change.

## 2. What the record says

### 2.1 Two sources, and what each can say

The numbers come from two databases, and their limits differ.

**The history.** Before writing the design, the server's state, the previous server's state, the job directories and `server.log` were copied on uu to `~/ctk-uu/gate-history/20261208T2123Z/` (303 MB), because the server prunes a job two days after it ends. The importer (§8) read the copy into a database:

```text
node tools/gate/src/db.ts import --db gate.db --state state.phase4-20261207 --state state --jobs jobs
  state.phase4-20261207: server fd8d59, 1993 rows in 0.0 s
  state: server 0cfb9f, 136855 rows in 1.3 s
python3 -I scripts/01-analysis.py gate.db              (output: scripts/01-analysis.out.md)
```

Server 0cfb9f ran 1,178 jobs from 01:00 to 21:22 UTC on 2026-12-08. Every figure from the history is a query over recorded times, slots and item lines. The history has no CPU or memory figures, no host samples, and no waiting reasons beyond each job's last one. For CPU it offers only a proxy: the sum of a job's item times over its own run time.

**The live record.** The server has recorded live since its redeployment at 22:00 UTC. `scripts/02-utilization.py`, run on a `db pull` copy (15.1 MiB), covers the first 25 minutes. In them two `pr` gates ran: r1465 of `ctk-032/eh` (PASS after 21:25, 5,989 items, 4,232 run, 1,757 already proven) and r1502 of this branch. That is 43 jobs of 34 families on uu, every one sampled, and three short jobs on bling. The sample contains no `test` or `checkpoint` traffic and no timed run. Peak memory is a sum of resident sets over processes, which is an upper bound (§6.2). The last 10-minute window holds 14 host samples, against 55 and 60 in the two before it. That is consistent with the recorder bug of §13.2, which kept host samples in memory once the gate went idle at about 22:22; while jobs ran, the driver saved every second and the rows were written.

### 2.2 Requests wait in the queue, not on their work

The latency of a request is the time from its submission to its verdict. The verdict waits for the request's last job, so the useful question is whether that job spent its time waiting for a slot or running. The history answers it for every request (`scripts/01-analysis.out.md` §7):

| event | requests | mean latency | the last job's mean wait | the last job's mean run |
|---|--:|--:|--:|--:|
| checkpoint | 16 | 22.3 min | 19.4 min | 3.7 min |
| pr | 19 | 9.7 min | 8.0 min | 1.7 min |
| test | 28 | 3.1 min | 0.7 min | 2.3 min |

A checkpoint's last job waited five times as long as it ran. Across all jobs the imbalance is larger: on uu, 968 jobs spent 9,138 minutes queued for 1,687 minutes of running; on bling, 210 jobs spent 450 minutes queued for 251 running. The waiting depends on when slots come free, which is a matter of how many jobs uu runs at once and how long each holds its slots; the next two sections look at both.

### 2.3 While jobs queued, uu was booked, and the headroom held the last two slots

The first `db report` seemed to contradict itself. Jobs had waited 7,187 minutes for "cores" on uu, yet the hourly average of slots handed out on uu was between 1.5 and 9.8 of 12. `scripts/01-analysis.py` resolved it minute by minute, counting the slots handed out in each of the 375 minutes in which some job was queued for uu:

| slots handed out (of 12) | minutes | of which a timed run held uu |
|--:|--:|--:|
| 1 or 3 | 36 | 36 |
| 7–9 | 48 | 1 |
| 10 | 259 | 2 |
| 11 | 5 | 2 |
| 12 | 27 | 2 |

- For 291 of the 375 minutes, 10 to 12 slots were handed out. In all, 76 % of uu's slot-minutes in those minutes were handed out; 1,066 slot-minutes (23.7 %) were not.
- The commonest state, 10 slots for 259 minutes, is the headroom policy. Jobs waiting in it said `waiting for 2 cores on uu (and 2 kept for test work)`. Of the waiting job-minutes in that state, pr jobs account for 4,338 and checkpoint jobs for 3,331, against 19 for test (design doc §9.3).
- The smallest waiting job needed one slot in 214 of the 375 minutes, two in 123 and four in 38. So in 337 minutes a job that needed one or two slots was waiting; in the headroom state such a job would have fitted, by slot count, in the two free slots, which the policy kept for work of rank 1 or lower.
- In 36 of the 43 minutes in which a timed run held uu and jobs waited, at most 3 slots were handed out: the memory-heavy and quiet rules at work (§2.6).
- The hourly averages look low because the queues come in bursts. Eight agents' checkpoints at once (the CTK-031 experiment) fill uu for an hour, and then it idles.

This is the state the PR #31 report described for round 1 of CTK-031, where uu had on average 10.17 of its 12 cores handed out while x64 jobs queued. The record shows it was the ordinary state of the day, not a feature of the experiment.

### 2.4 Booked is not busy: a third of the threads given are used

The history could only guess at CPU. Its proxy, item time over own time, was about 1 for most suites given 2 slots: spec/native 1.0 on both hosts, corpus/c-testsuite 1.1, bench 0.8. A value of 1 means one item at a time throughout; a value equal to the slots given would mean every slot kept busy. The user had observed the same thing from the other side: "we really spent so much time on jobs that were taking 30+ minutes and using only a single core". The live record measures it.

| host | jobs | run min | slot-min given | thread-min given | CPU-min used | used / given |
|---|--:|--:|--:|--:|--:|--:|
| uu | 43 | 101.1 | 206.9 | 413.7 | 138.6 | **34 %** |
| bling | 3 | 0.2 | 0.4 | 0.4 | 0.2 | 58 % |

Per family on uu (from `02-utilization.out.md`; threads used is the CPU time over the run time):

| family | jobs | slots (threads) given | run min | threads used | use | peak MiB |
|---|--:|---|--:|--:|--:|--:|
| realworld-rt/xz | 2 | 2 (4) | 14.3 | 1.31 | 33 % | 2,429 |
| realworld/zstd | 1 | 2 (4) | 11.1 | 1.31 | 33 % | 3,226 |
| realworld-rt/micropython | 2 | 2 (4) | 10.2 | 1.28 | 32 % | 3,341 |
| realworld/xz | 2 | 2 (4) | 7.9 | 1.47 | 37 % | 2,693 |
| corpus/torture | 2 | 4 (8) | 4.6 | 1.75 | 22 % | 1,706 |
| gb/image-check | 2 | 1 (2) | 4.0 | 1.18 | 59 % | 2,871 |
| realworld/sqlite | 1 | 2 (4) | 3.5 | 1.23 | 31 % | 3,171 |
| test/apps/workbench | 1 | 2 (4) | 2.6 | 1.71 | 43 % | 1,757 |
| corpus/c-testsuite | 2 | 2 (4) | 2.1 | 1.40 | 35 % | 719 |
| test/tools/gate | 1 | 2 (4) | 0.8 | 1.89 | 47 % | 978 |
| libc-test | 1 | 1 (2) | 0.4 | 1.29 | 64 % | 874 |
| spec/native | 1 | 2 (4) | 0.1 | 1.48 | 37 % | 232 |

The pattern does not depend on the family. Of the 34 families on uu, 32 kept between 1.18 and 1.89 threads busy on average, and 31 of them between 1.18 and 1.75; the gate's own tests were highest at 1.89. The two below the range, `spec/native-checked` at 0.87 and `check/ticket-references` at 0.66, ran for under a tenth of a minute. The torture corpus, given 8 threads, used 1.75; jobs given 2 threads used 1.2–1.3. The design doc reads this as one Node main thread plus V8's helper threads for compilation and garbage collection: the runners work one item at a time.

Two readings of the units keep the figure honest. In threads, the jobs used 34 % of what they were given. Per slot, they kept 0.67 threads busy (138.6 CPU-minutes over 206.9 slot-minutes). For any slot, the share of time in which at least one of its two threads is busy cannot exceed the sum of the two threads' busy shares, so this bounds the cores themselves: even counting a slot as fully in use whenever either of its threads runs, the slots given were in use at most 67 % of the time. The SMT caveat therefore does not rescue the idle third.

The proxy and the measurement disagree for one suite, and the disagreement is instructive. MicroPython's item times summed to 13.6 and 17.4 times its run time in the history, meaning many items were in flight at once, yet its process tree kept 1.27–1.28 threads busy. Item time is wall time inside the runner, not CPU, and the sources do not say what MicroPython's items wait on.

The host's own counters say the same as the jobs' samples:

| UTC (10 min) | slots handed out | of 12 | threads busy | of 24 | busy outside the gate's CPUs | load1 | samples |
|---|--:|--:|--:|--:|--:|--:|--:|
| 22:00 | 10.0 | 83 % | 6.6 | 28 % | 0.0 | 6.5 | 55 |
| 22:10 | 9.8 | 82 % | 6.9 | 29 % | 0.0 | 7.5 | 60 |
| 22:20 | 7.4 | 62 % | 5.7 | 24 % | 0.0 | 6.5 | 14 |

Over the same samples, the gate's CPUs were busy for 142.5 thread-minutes, and the jobs' sampled CPU accounts for 137.9 of them, 97 %. Processes that escaped a job's tree, the executor's own work and what the sampler misses together fit in the remaining 3 %, and the CPUs outside the gate's were idle. The idle capacity is real: it is neither hidden in processes the sampler missed nor taken by other users. (On bling the three jobs account for 0.2 of 0.5 busy thread-minutes, too little to read.)

CTK-036's summary says: "During the timed jobs, uu's twelve gate cores were 0–27 % busy." Its numbers are of slots handed out, not of CPU, because nothing measured CPU then. After this PR the two can be told apart, and in the live sample they differ by about a factor of three.

### 2.5 Memory is what limits more concurrency

If jobs use a third of their threads, the obvious change is to give them fewer slots and run more of them. Peak resident memory says how far that can go. Per job tree (an upper bound, since shared pages count once per process):

- 2.4–3.3 GiB for the real-world suites: zstd 3.2, MicroPython 3.3, sqlite 3.2, xz 2.4–2.7;
- 1.7 GiB for the torture corpus;
- 0.2–1.0 GiB for the spec suites and the gate's own tests.

uu has 62 GiB. Twelve real-world jobs at their peaks would need about 40 GiB (12 × 3.3); twenty-four, the number that one slot each would allow, would need about 79 GiB and would not fit. Halving the slots of the memory-heavy suites therefore needs a cap on how many of them run at once.

### 2.6 What the memory-heavy and quiet rules cost

Two rules protect a timed run's measurement: memory-heavy jobs wait while a timed job measures, and other work beside it is capped. The history lists every job whose last waiting reason named a timed job (`01-analysis.out.md` §2):

- **r1407's torture job (j1413)** waited 39.7 minutes for a 1.9-minute run, with the reason `memory-heavy: it waits while j1420 times on uu`. Its request's other jobs had ended at 19:31:41; the verdict came at 20:03:39, so the rule delayed it by 32.0 minutes.
- **Twelve jobs of r1383** (`test/packages/*`, `typecheck/*`, `test/tools/gate`) waited 1.5–1.9 minutes each under the cap on other work beside the timed j1380.

In all, the rules held 13 jobs for 59 queue-minutes, in exchange for 3 minutes of their work. CTK-036 found that the memory-heavy rule's own calibration never showed it to be needed (its F8) and proposed to recalibrate it with memory-bound workloads and then relax it (its D6). The record puts a measured price on leaving it as it is: any timed run that overlaps a checkpoint repeats this.

The record also confirms what the timed runs left idle. While the four long timed jobs ran, other jobs were given 64.5 of 240.1 gate slot-minutes during j1380, 14.9 of 438.1 during j1420, and none during j1455 (240.0) or j1456 (441.3): 1,280 of 1,360 slot-minutes were not handed to any job.

### 2.7 The estimates are off by factors, for every kind of job

CTK-036's F4 found that a timed run's estimate is fixed per family and wrong by tens of minutes. The record shows the problem is general. Mean run time over estimate (`01-analysis.out.md` §6; ranges per job in parentheses):

| family | host | jobs | run / estimate |
|---|---|--:|--:|
| realworld-rt/sqlite | uu | 9 | 4.3 (3.5–7.2) |
| bench/timed | uu | 5 | 3.8 (0.2–6.1) |
| realworld/sqlite | uu | 23 | 3.1 (0.3–4.0) |
| spec/native-checked | bling | 25 | 2.0 |
| spec/native | uu, bling | 41, 48 | 1.9 |
| realworld/micropython | uu | 25 | 0.7 |
| realworld/xz | uu | 25 | 0.4 |
| test/apps/workbench | uu | 23 | 0.4 |

The scheduler reserves slots, decides what may backfill in front of a wide job, and forecasts a request's end from these estimates. An estimate four times too short lets a backfilled job delay the job it was supposed to fit before; one 2.5 times too long makes a forecast pessimistic.

### 2.8 Preparing a job costs almost nothing

A job's run includes preparing its tree, its `node_modules` and the copy that input enforcement needs. The record separates that from the job's own work (`prep_ms = run_ms − own_ms`): 7.0 of 1,909 job-minutes, 0.4 %. The largest is MicroPython's, 2.8 s a job. Preparation is not where the time goes.

### 2.9 What this confirms and corrects in CTK-036

CTK-036 reconstructed one afternoon of timed runs. Two runs measured the cost of WebAssembly exception handling (CTK-032): r1379 of main and r1454 of the branch. Each lost a 20-minute first attempt to its timeout, then built for about 6 minutes on one core while holding `timing`, rebuilt for about 6 more on the reserved CPU, and measured for about 25. Its draft left placeholders for what the data did not yet hold. The database fills them (design doc §9.2):

| placeholder | value |
|---|---|
| `R1454_END`, `R1454_TOOK` | 21:14:58 UTC; 56.8 min from the submission at 20:18:12 |
| `J1456_BUILD`, `J1456_REBUILD`, `J1456_ROUNDS` | 5.9 min (20:38:12 → 20:44:08), 6.1 min (→ 20:50:12), five rounds of 296.7–297.7 s (24.8 min, → 21:14:58) |
| `BUILD_TOTAL` | 6.2 + 6.0 + 6.4 + 5.9 = 24.5 min of single-core build holding `timing` |
| `IDLE_TOTAL` | 1,280 of 1,360 gate slot-minutes handed to no job during the four timed jobs |
| `ACTUAL_J1456` | 36.8 min, against "about 11.2 min left" at its start |
| `TODAY_HELD`, `FIRST_TO_BOTH` | 56.5 + 56.8 = 113.3 min; 129.8 min from the first submission to both numbers |

CTK-036's own measured values agree with the database: j1380 beside 64.5 of 240.1 gate slot-minutes of other work, j1420 14.9 of 438.1, j1455 none; r1407's torture job waited 39.7 minutes and delayed its verdict by 32.0.

- **Confirmed:** F1–F3, the phases of each timed job (the build inside it, the second build, the job as one item), and F8's cost. The record has no CPU figure for a timed job's build, because no timed run ran in the live window, so "the build gets one core" remains a reading of the code.
- **Corrected:** CTK-036 called r1379's FAIL expected (main's decoder cannot read clang's EH-using MicroPython) and left open whether r1454's FAIL, a run-time trap in `micropython/micropython ours`, was a defect of the branch. It was a real bug. In the design doc's words, tools/bench "built clang's MicroPython without the manifest's `-fgc-roots=gc_collect`, so its collector freed live objects". It was fixed on `ctk-032/eh` in b9110ee, and r1465, the first `pr` of the live record, ran that fixed branch. CTK-036's F10 still holds: a measurement's FAIL prints the same line for an expected gap and for a real bug, which is why the second one was not looked at.
- **Generalized:** F4's estimate problem applies to every family (§2.7).
- **Added:** the headroom's share of the queue (§2.3) and the one-item-at-a-time pattern (§2.4). Both cost checkpoints more latency than timed runs do, and both are configuration, not code.

### 2.10 What follows, left to a decision

The design doc names two changes and makes neither, since both change how the shared host is used:

- **Give single-threaded suites one slot.** Their `jobs:` in `.gate.d/` would go from 2 to 1, and uu could then run up to twice as many jobs at once, which attacks the queueing of §2.2. The memory-heavy ones need a cap, through the existing `memoryHeavy` declaration or a per-host memory budget (§2.5).
- **Or make the long runners parallel inside a job.** The real-world runner already has a pool (`apps/c/realworld/run.ts`, `pool`), yet these jobs keep about one thread busy. A long job's wall time is its request's critical path, so this shortens requests, not only the queue.

Either way, the database measures the result: re-running `02-utilization.py`, or reading `db report`'s "Slots given against CPUs busy" table, shows whether the gap closes.

## 3. Why a record separate from the scheduler's state

The scheduler already saves a great deal. `state/scheduler.json` (about 48 MB on uu) holds requests with their times and verdicts; jobs with their family, items, slots, needs, queue, start and end times, attempt, host and last waiting reason; evidence; per-family history; and the scheduler's log. The job directories on each host hold each job's argv, CPU list, start, end and log. CTK-036 reconstructed its afternoon from exactly these files, with a script per question. Three properties of them make that approach unrepeatable:

| source | what is lost |
|---|---|
| `scheduler.json` and `state/lines/` | requests and jobs two days after they end, with their item lines (`Remote.prune`, `Scheduler.prune(now, 2 days)`, `src/remote.ts:834`) |
| `Job.lastBlock` | every waiting reason but the last; the scheduler overwrites `blocked` at every pass |
| everything | CPU time and memory, never recorded; the load average was kept only for the dashboard's window, and the load average counts runnable tasks, not busy CPUs |

`sar` is installed on uu but disabled, and enabling it needs root; it would give host totals, not jobs. The scheduler's state is the scheduler's working memory, shaped for deciding, and pruned so that deciding stays cheap. Questions about the gate, such as "why did that checkpoint take 45 minutes?" or "what did the memory-heavy rule cost this week?", need the opposite: everything kept, nothing overwritten, and measurements the scheduler never needed.

The design doc states six principles for the record:

1. **Record facts and compute in SQL.** Each table holds what happened (a time, a size, a reason, a sample), not a metric. "Cores used against cores given per family" is a query, not a column.
2. **The database never changes what the gate does.** The scheduler does not read it. A failed write is logged and skipped. Deleting the file loses history and nothing else.
3. **One writer.** Only the server process writes, in WAL mode; readers open it read-only.
4. **One path for the past and the present.** The importer and the live recorder use the same row builders, so a backfilled job and a live one have the same shape and a test can compare them.
5. **Measure where every tree is measured** (§6.4).
6. **No dependency.** `node:sqlite` is built into Node from 22.13; the gate requires 22.18. uu and the laptop run 24.18.0 (uu's SQLite is 3.53.1), bling 26.8.1.

## 4. The schema and the views

The database has 11 tables and 2 views (`src/db.ts`; `docs/db.md` documents each column and its source). Times are milliseconds since the epoch, durations milliseconds, memory KiB. Every key begins with `server`, the server's id (`0cfb9f`), which is also the prefix of its job directories: request and job ids start over with each new state, so `j1420` alone is ambiguous across servers.

| table | one row per | written |
|---|---|---|
| `servers` | recorded server state; `source` is `live` or an import's path | at the server's start, at an import |
| `requests` | request: requester, task, event, tree, source (head, branch, worktree, dirty), times, state, verdict, items (total, from evidence, shared, run) | at every save in which it changed |
| `demands` | demand of a request: family, suite, strength, items, cores, the estimate's parts, timeout, `memory_heavy`, needs | when the request is first seen |
| `jobs` | job (each attempt is a job): its work, slots (`cores`, `width`, `held`), estimate, state, host, times, end, last waiting reason, and the measured `cpu_ms`, `peak_rss_kb`, `peak_procs`, `samples` | at every save in which it changed, and at its end |
| `job_requests` | request (and demand) a job's items went to; a shared job has several | with the job |
| `job_blocks` | change of a queued job's waiting reason: `at`, `kind`, `why` | at every save while it is queued |
| `job_samples` | sample of a running job's process tree: cumulative `cpu_ms`, `rss_kb`, `procs` | from the host's `usage` events and the job's end |
| `items` | item outcome: `outcome`, `ms`, counts, `at` | as each line arrives |
| `host_samples` | 10-s host sample: load averages, `nproc`, `allotted` (slots handed to running jobs), `running`, and from `/proc/stat` `busy`, `busy_gate`, `gate_cpus`, `slots` | as it arrives |
| `events` | line of the scheduler's log: submit, done, retry, timeout, preempt, supersede, … | at every save |
| `imports` | import: its source, time and row count | at an import |

The views put each derived measure in one place, so a canned report and an ad-hoc query compute it the same way:

```sql
CREATE VIEW job_times AS
SELECT j.*,
  started_at - queued_at AS wait_ms,
  ended_at - started_at AS run_ms,
  CASE WHEN own_ms IS NOT NULL AND ended_at IS NOT NULL THEN MAX(0, ended_at - started_at - own_ms) END AS prep_ms,
  MAX(COALESCE(width, cores), cores, 1) AS given,
  CASE WHEN cpu_ms IS NOT NULL AND ended_at > started_at THEN CAST(cpu_ms AS REAL) / (ended_at - started_at) END AS used_cores,
  CASE WHEN cpu_ms IS NOT NULL AND ended_at > started_at
       THEN CAST(cpu_ms AS REAL) / (ended_at - started_at) / MAX(COALESCE(width, cores), cores, 1) END AS use
FROM jobs j;
```

The units of this view need care. `given` is in slots, but `used_cores` is CPU milliseconds per wall millisecond, which is hardware threads. On uu, `use` is therefore threads per slot and can reach 2.0. The 0.67 of §2.4 is this `use`; the 34 % divides by threads given (`02-utilization.py` multiplies slots by two on uu). `docs/db.md` says so beside the view.

`block_spans` turns the reason history into durations. Each `job_blocks` row with a time lasts until the job's next recorded change, else until its start, else until its end, so the time a job spent waiting for each reason is `sum(to_at − from_at)`. The history cannot fill it, since only the last reason of an imported job survives, with `at` NULL (§8).

The schema as built differs in detail from the design doc's sketch: `requests` gained `items_cached`, `items_shared`, `items_run`, `head`, `dirty` and `superseded_by`; `jobs` gained `held` and `argv`; `servers` has no `code` column; and the importer lives in `src/db.ts` rather than a separate `src/db-import.ts`. `docs/db.md` describes the built schema.

## 5. Recording live: syncing from the scheduler's state at each save

### 5.1 Five points in the driver

The scheduler (`src/scheduler.ts`) is a pure state machine with no clock and no I/O, shared with the simulator. The driver (`src/remote.ts`) owns the sockets to the executors, the files and the timers. The `Recorder` (`src/db.ts`) is given to the driver as `RemoteOptions.db`, and the driver calls it at five points:

| when | what it records |
|---|---|
| `save()`, at most once a second after a change | requests, demands, jobs and `job_requests` whose content changed since the last save; a `job_blocks` row for each queued job whose reason changed; the scheduler's log |
| an `item` event | the item's outcome, with the time it arrived |
| a `usage` event, every 10 s per running job | the job's new samples |
| a `load` event, every 10 s per host | a host sample, with the slots the scheduler had handed to running jobs and how many ran |
| a job's `end` | the job's row as it is now, its end columns and usage totals, and the samples the end carries; written at once |

```mermaid
flowchart LR
  subgraph H["each host (uu, bling)"]
    T["a job's process tree: agent.ts, runner, compilers"] -->|"/proc/PID/stat every 1 s"| X["executor: hostd.ts measure()"]
    P["/proc/stat"] -->|"every 10 s"| X
  end
  X -->|"usage, load with busy CPUs, item, end with usage"| D["driver: remote.ts"]
  S["scheduler state: scheduler.ts"] -->|"save(), at most once a second"| D
  D -->|"Recorder: sync, item, usage, load, end"| G[("state/gate.db, WAL, one writer")]
  C["npm run gate -- db"] -->|"db and db-snapshot ops"| V["read-only connection"]
  V --> G
```

### 5.2 Signatures: writing only what changed

At each save, `sync` walks every request and job in the scheduler's state. Rewriting all of them every second would rewrite about 1,500 rows at the size of 2026-12-08's state (88 requests, 1,411 jobs), nearly all unchanged, so the recorder keeps a short signature of each and writes a row only when the signature changes:

```ts
for (const j of sched.jobs.values()) {
  const sig = `${j.state}|${j.startedAt}|${j.endedAt}|${j.attempt}|${j.host}|${j.width}|${j.dependents.length}|${j.bad}|${j.preemptions}|${j.replacedBy}|${j.lastBlock?.kind}|${reasonOf(j.lastBlock?.why)}`;
  const k = `j:${j.id}`;
  if (this.seen.get(k) !== sig) {
    w.put(jobRow(this.server, j, held(j.id)), 'upsert');
    for (const d of j.dependents) w.put(row('job_requests', { server: this.server, job: j.id, request: d.request, demand: d.demand }), 'ignore');
    this.seen.set(k, sig);
  }
  if (j.state === 'queued') {
    const reason = `${j.blockKind ?? 'none'}|${reasonOf(j.blocked)}`;
    if (this.reasons.get(j.id) !== reason) {
      w.put(row('job_blocks', { server: this.server, job: j.id, at: now, kind: j.blockKind ?? 'none', why: j.blocked ?? '' }), 'ignore');
      this.reasons.set(j.id, reason);
    }
  } else this.reasons.delete(j.id);
}
```

The waiting reason needs one more step. The scheduler's text contains numbers that change at every pass ("free in about 79 s", then "61 s"), and recording each of those would bury the real changes. `reasonOf` replaces every number followed by a unit with `#`, so `waiting for 2 cores on uu, free in about 79 s` and `… 61 s` compare equal, while `j1420` and `j1421` in `memory-heavy: it waits while j1420 times on uu` do not, because a job id has no unit. `job_blocks` thus gains a row when the reason changes, and only then.

### 5.3 Why syncing, not hooks

A job's row changes in many places in the scheduler: when a job is carved, continued, confirmed, retried, preempted, superseded or cancelled. Recording each change at its source would need a hook in each of those places, in a state machine that the simulator shares and that has no I/O. Missing one hook would silently lose a kind of change. Syncing from the state compares what the state is with what was last written, so every change is recorded by construction, whatever caused it, at most a second late. One second is the granularity the scheduler already accepts for its own restarts, since the driver saves on the same timer. The cost is the walk over all requests and jobs at each save, bounded by the two days the state keeps.

### 5.4 Transactions, and the queue between saves

Writes are batched. `sync` runs in one transaction. An end is written at once in its own transaction, so that a job's measured CPU and memory are never waiting in memory when its row is final. Items, usage samples and load samples arrive between saves; the recorder queues them as closures, and the next transaction writes them first. In the first version, that next transaction was always a save or an end. §13.2 describes why that was a bug and how the queue is now also flushed by its own one-second timer.

At its start, the recorder checks whether the database has seen this server's state recorded live. If it has not, `begin` imports the state through the importer (§8) before recording, so the first deployment fills the database with everything the state still holds, without a separate step.

```mermaid
sequenceDiagram
  participant S as scheduler (in gated)
  participant R as Recorder
  participant X as executor (hostd.ts)
  participant G as gate.db
  S->>R: save(): j queued, "waiting for 2 cores on uu"
  R->>G: jobs upsert, job_blocks row (at, cores, why)
  S->>R: save(): j started on uu
  R->>G: jobs upsert (started_at, host, held)
  X->>R: every 10 s: usage with the samples taken each second
  X->>R: item, for each finished item
  R->>G: job_samples, items (within a second)
  X->>R: end, with usage totals and every sample
  R->>G: at once: end columns, cpu_ms, peak_rss_kb, job_samples
```

## 6. Measuring CPU and memory where every tree is measured

### 6.1 A job's process tree, every second

Each host runs an executor, `Hostd` (`src/hostd.ts`), which starts jobs, follows their files and reports to the server. This PR adds `measure()` on a one-second timer (`src/hostd.ts:155`); it does nothing unless a job is running. One pass reads `/proc/<pid>/stat` of every process once (`readProcs` in `src/usage.ts`), takes from each line the pid, the parent pid, `utime + stime + cutime + cstime` in clock ticks and the resident set in pages, and then, for each running job, sums over the job's agent and all its descendants:

```ts
for (const stack = [top]; stack.length; ) {
  const p = stack.pop()!;
  if (seen.has(p.pid)) continue;
  seen.add(p.pid);
  ticks += p.ticks;
  pages += p.rss;
  n++;
  for (const c of kids.get(p.pid) ?? []) stack.push(c);
}
return { cpuMs: Math.round((ticks * 1000) / m.hz), rssKb: Math.round((pages * m.page) / 1024), procs: n };
```

The root is the agent's pid, read from the job's `status.json`. Clock ticks per second and the page size come once from `getconf CLK_TCK` and `getconf PAGESIZE` (100 and 4,096 when it cannot say). Parsing a stat line has one trap: the command, field 2, is in parentheses and may itself contain spaces and parentheses, as in `4242 (node (worker) x) S 4241 …`. `parseStat` therefore reads the fields after the line's last `)`.

A job's `JobUsage` keeps the cumulative CPU **monotonic**, taking the maximum of each new value and the last one. A process that has exited but not yet been reaped has left the tree, and its time reaches its parent's `cutime` only when the parent waits for it, so for a moment the sum can drop. Every 10 s, with the host's load sample, the executor sends each running job's new samples as `{"ev":"usage","id","samples"}`. When a job's end appears, the executor takes one last sample, adds `usage: {cpuMs, peakRssKb, peakProcs, samples}` to the end it sends, and writes the same to the job's directory as `usage.json`. The server stores the end in `lines/jN.end.json` as before, so the usage also survives with the state.

### 6.2 What the figure includes, and what it misses

- **Included:** the agent (`job.ts`), `strace` and the traced runner of an enforced job, every compiler and test process, and a timed command. A compiler that ran and exited counts once its parent has reaped it.
- **Missed:** a process re-parented to init, such as a daemon a test starts and never waits for; and whatever ran after the last sample, at most about a second, since the agent has usually exited before the executor's 300-ms poll sees the end. A job shorter than about a second may have no sample, and its CPU is then NULL, not zero: of 47 jobs that ended in the first live window, one had none.
- **Memory is an upper bound.** The sum of resident sets counts shared pages once per process. Peak memory per process (`VmHWM`) is not summed, because the peaks of different processes fall at different times.

The sampling interval was 2 s in a first draft and is 1 s in the code: whatever runs after the last sample is lost, and halving the interval halves that loss. The design doc estimates a pass at one `readdir` of `/proc` and one small read for each of about 600–1,000 processes on uu, a few milliseconds a second. §2.4's 97 % shows that what the sampler misses is small: the jobs' samples and the host's own counters agree to within 3 %.

### 6.3 The host's CPUs, every 10 seconds

The per-job samples cannot show work that escaped a job's tree, the executor's own cost, or other users of the CPUs. The user's question, "do you record that as well? real core utilization?", asked exactly for that, and the load average, the only host figure recorded until then, does not answer it: it counts runnable and uninterruptible tasks, not busy CPUs. So with each 10-second load sample the executor now also reads `/proc/stat`. For each CPU:

- `busy = user + nice + system + irq + softirq + steal` (guest time is already inside user);
- `total = busy + idle + iowait`.

`HostCpu` (`src/usage.ts`) keeps the previous reading and returns, for the interval since then, the sum over CPUs of each one's busy fraction. The sum over all CPUs is `busy`, the average number of hardware threads kept busy. The sum over the gate's CPUs, the union of the host's `cores` lists (on uu CPUs 0–11 and 16–27, 24 threads in 12 slots), is `busy_gate`. The sample also carries `gate_cpus` and `slots`, so a reader can turn both into percentages. In the unit test, CPU 0 busy for all 100 jiffies, CPU 1 idle (iowait counts as idle) and CPU 2 busy for 75 of 100 give `busy` 1.75 over CPUs 0 and 2.

`busy_gate` against the running jobs' summed CPU tells how much of the busy time the jobs account for, and `busy − busy_gate` tells how busy the CPUs outside the gate were. Both are §2.4's last figures.

### 6.4 Why the sampler lives in the executor, not in the job's agent

There are two places where a job's CPU could be measured. The job's agent, `job.ts`, starts the runner and could read `/proc/self/stat`'s `cutime` once the runner exits; that would be exact for the runner's tree. But the executor starts the agent from the tree under test:

```ts
const child = spawn(this.node, [join(tree, j.run.tool, 'agent.ts'), '--job', dir], { cwd: tree, detached: true, stdio: ['ignore', log, log] });
```

A measurement in `job.ts` would therefore run only for trees that contain it: trees made after this PR lands, and never the older trees that agents keep submitting. It would also give one total, not a series. The executor, by contrast, is the deployed gate code: `server up` installs it on each host, and it is the same for every job whatever the tree. Putting the sampler there measured every job from the deployment on, which is what let the live record of §2.4 cover all 43 jobs of two `pr` gates on its first evening. An exact total from `job.ts` remains a possible later addition.

## 7. Failure isolation

The record must never cost the gate a verdict. Every write goes through one guard:

```ts
private guard(what: string, fn: (w: Writer) => void): void {
  if (!this.w) return;
  const t0 = performance.now();
  try {
    fn(this.w);
    this.failures = 0;
  } catch (e) {
    this.failures++;
    this.log(`db: ${what}: ${(e as Error).message}${this.failures >= 5 ? '; five failures in a row: recording stops until the server restarts' : ''}`);
    if (this.failures >= 5) this.close();
  } finally {
    this.spentMs += performance.now() - t0;
    this.writes++;
  }
}
```

- A failed write is logged (`db: …` in `server.log`) and skipped; the transaction rolls back, and the next one starts clean.
- After five failures in a row the recorder closes the file and records nothing until the server restarts. The scheduler is unaffected.
- A file that cannot be opened (the test uses a directory named `a-directory.db`) leaves the recorder inactive from the start, and requests still end with their verdicts.
- A file whose `PRAGMA user_version` is newer than the code's (`DB_VERSION = 1`) is refused: an older server records nothing and says so, rather than writing rows in a shape a newer reader does not expect.
- Reads go through a separate connection opened `readOnly: true`, so a statement a client sends cannot write: `DELETE FROM jobs` fails with SQLite's read-only error. A query returns at most 10,000 rows.
- `--no-db` starts the server without a recorder; `--db FILE` chooses another file. The default is `gate.db` in the state directory.

The file is opened with `journal_mode = WAL`, `synchronous = NORMAL` and `busy_timeout = 5000`. In WAL mode, readers do not block the writer, and `NORMAL` commits without an fsync at each transaction, which suits a record that may lose its last second in a power failure.

## 8. Importing the past

The importer fills a database from a saved state directory (`scheduler.json`, decoded as `Scheduler.restore` does, and `lines/`) and, optionally, the hosts' job directories (`<server>-jN/`: `job.json`, `end.json`, `usage.json`):

```text
node tools/gate/src/db.ts import --db FILE --state DIR [--state DIR2 …] [--jobs DIR …]
```

It uses the recorder's row builders and writes with `INSERT OR IGNORE`, so a row already present is never replaced and a second import adds nothing. Ends and usage from files are applied only where the record has none yet (`AND end_kind IS NULL`, `AND cpu_ms IS NULL`), so a live row always wins over a reconstructed one. What the past cannot have is recorded as absent, not invented:

- **waiting reasons:** one `job_blocks` row per job, from `lastBlock`, with `at` NULL;
- **CPU, memory, samples:** none before the executor sampled them;
- **host samples:** none, since the dashboard kept its load history in memory only.

The importer serves three uses. It produced the history of §2.1 on a copy, without touching the server. It runs inside the server at its first start on a state not yet recorded live (`begin`, §5.4), without job directories. And it brought the older history into the live file after the deployment (§12).

## 9. Reading it: `npm run gate -- db`

```text
npm run gate -- db "SELECT …" [--json]                  a read-only query on the server's database (at most 10,000 rows)
npm run gate -- db report [--since 24h|7d|ISO] [--md FILE]   the ten canned reports
npm run gate -- db pull [FILE]                         a consistent copy of the whole file (default gate.db)
npm run gate -- db schema                              the tables and views
… --file FILE                                          any of these on a local file, without the server
```

A query travels over the server's socket as a new op, `{"op":"db","sql":…}`, and runs on the read-only connection. `db pull` asks for `{"op":"db-snapshot"}`, which writes a consistent copy with `VACUUM INTO` as `state/gate.snapshot.db`, and then copies it with rsync over the deployment's ssh. The copy opens with `sqlite3`, Python's `sqlite3` module, Datasette or `node:sqlite`. `--here` runs keep no database and say so.

The reports (`REPORTS` in `src/db-cli.ts`) are plain SQL over the views: requests by event; where job time went, by host; waits by last reason; waits by recorded reason span; families by cost; the longest waits; the longest requests, with whether their last job was waiting or running; timed runs and the jobs that waited for them; slots given against CPUs busy, by hour; and given and used cores, by hour. The tables of §2.2, §2.3 and §2.4 are what these reports print, computed for a window and split minute by minute in the ticket's scripts. One unit caveat from §4 applies to the reports: their `use_pct` divides CPU by slots given, so on uu it reads 67 % where §2.4's thread-based figure reads 34 %.

## 10. Alternatives considered

| alternative | why it was not chosen |
|---|---|
| an append-only JSONL event log | simpler to write, but every question becomes a script over files; the user asked for SQLite, and SQL views keep the measures defined in one place |
| measuring in `job.ts` (`cutime` after the runner exits) | exact for the runner's tree, but `job.ts` runs from the tree under test, so only new trees would report, and it gives no time series (§6.4) |
| a cgroup per job (`systemd-run --user --scope`) | exact CPU, memory and I/O, but needs a delegating user systemd on both hosts and changes how jobs start and stop; too much for a record |
| host-wide metrics (sar, node-exporter) | need root, and give host totals, not jobs |
| hooks in the scheduler | exact to the millisecond, but a dozen hooks in a pure state machine shared with the simulator, and a missed one loses a kind of change silently; syncing from the state needs none (§5.3) |

## 11. Tests

The tests are in `tools/gate/test/db.test.ts` unless noted. Locally `npm test` in `tools/gate` passes 228 of 228.

- **Schema.** A new file gets `user_version` 1 and all 11 tables and 2 views; opening it again changes nothing; a read-only connection refuses an `INSERT`. A file of a newer schema makes the recorder inactive with a log line containing "newer than this gate's".
- **The reason normalizer.** `free in about 79 s` equals `… 61 s`; `j1420` differs from `j1421`; `expected in 1.5 min, 40 %` becomes `expected in #min, #%`.
- **Live recording through a `Remote` with a fake executor**, on a host of two slots. ada submits two demands; bob asks for the same work as ada's second while it waits, so one job serves both; carol's request is cancelled before it runs. The test sends a load sample, items, a usage event and an end that repeats the sample already sent. It then checks the rows of `requests`, `demands`, `jobs` (including `cpu_ms` 1,800, `peak_rss_kb` 61,440 and `held` `[0,1]`), the two requests in `job_requests` of the shared job, exactly one `cores` row in `job_blocks`, two `job_samples` (the repeated one kept once), `job_times` (given 2, `use` equal to used over 2), the host sample with its `busy` and `busy_gate`, the log's submit events, and that a snapshot reads the same.
- **The import agrees with the live record.** The state that run left is imported into a fresh file; jobs, requests, items and samples are equal. Its waiting reasons are each job's last, with `at` NULL, and there are two of them, the shared job's and carol's. A second import adds 0 rows.
- **Isolation.** A database path that is a directory leaves the recorder inactive with a `db:` log line, and a request still passes.
- **The sampler's parts.** A stat line whose command is `(node (worker) x)` parses to pid 4242, ppid 4241, 250 ticks and 2,560 pages. A synthetic tree sums from the agent down (4,500 ms, 7,168 KiB, 3 processes) and not into another job's agent. `JobUsage` stays monotonic when a sample drops. On Linux, `/proc` contains the test process with its CPU. `/proc/stat` parsing and `HostCpu` give the 1.75 of §6.3; `cpuList('0-3,16-17')` expands to six CPUs.
- **The command.** A query renders as a table and as JSON, every report runs on a small database, `job_times` gives 0.5 for an 8-minute run on 2 slots that used 8 CPU-minutes, `DELETE` is refused, and `--since` parses `2h` and ISO times.
- **A real executor** (`test/remote.test.ts`, Linux only). A new fixture mode runs twenty items, each a 120-ms busy loop, about 2.4 s of CPU. The test runs it through a real `Hostd` and checks that the database has between 1 and 20 s of CPU, at least 20,000 KiB, at least 2 processes and at least one sample; that `usage.json` in the job directory agrees with the database's `cpu_ms` and sample count; and that a second load sample carries `busy` with `slots` 4.
- **An idle server writes within a second** (added with the fix of §13.2). A load sample sent to a `Remote` with nothing submitted, so that nothing saves, must reach the file within 5 s. Against the previous recorder it fails after 6,229 ms; with the fix it passes.

## 12. The deployment and the PR's gates

A change to gate code needs the server redeployed from the branch before its `pr` can run: B4, from PR #31, refuses a `pr` whose tree changes the gate while the server runs other code. Redeploying is the user's decision, and the user gave it as a standing permission. Before the first deployment, `status --all` showed no active request and `hosts` no running job. Then, from the worktree:

```text
npm run gate -- server down   -> stopped the server (pid 1138559); its state is in ~/ctk-uu/gated/state
npm run gate -- server up     -> gated: listening on … (pid 1492134, gate code 3cad86064d00)   2026-12-08T22:00:18Z
server.log: db: …/gate.db: imported the state of 0cfb9f (136019 rows)
            db: recording into /home/manuel/ctk-uu/gated/state/gate.db (735 ms to begin)
```

The first start imported the server's own state, without job directories. The older history followed with the deployed code and uu's node: the previous server's state (fd8d59, 2,019 rows in 0.0 s) and this server's state with the job directories, live and copied (0cfb9f, 1,941 rows in 1.5 s). A few minutes in, the live file held 63 job samples from 8 jobs, 10 host samples with `busy`, and 40 live changes of waiting reason, and the dashboard's tunnel answered 200.

Two `pr` gates that were due anyway produced the first live numbers:

```text
r1465  pr ctk-032/eh      (tree c8b5366508b8a798)  PASS after 21:25: 5,989 items, 4,232 run, 1,757 already proven
r1502  pr ctk-037/gate-db (tree 4e14d0a07dc181dd)  PASS after 14:04: 5,957 items, 2,745 run, 3,212 already proven
```

r1502 was allowed because the server now ran this branch's code. The gate's own suite ran on uu in r1463: `test/tools/gate` PASS, 221 passed and 5 skipped.

After the recorder fix (§13.2) the server was redeployed again at 22:46:08 UTC (pid 1535064, gate code dc0bfc2aadee), again after `status --all` showed no active request. The old server, still on the previous recorder, wrote the rows it had queued in its shutdown save (`Remote.close` saves before it closes), raising `host_samples` from 266 to 556, and 25 s after the new start the newest sample was 5 s old with the gate idle.

r1502 ran on the tree before 2a22f06. That commit changes `tools/gate/src/db.ts` and its test, so `pr` ran again on the final tree: r1514, PASS on tree 47c8549cea3de84b after 4:03 (5,957 items, 2,745 run, 3,212 already proven). The PR description was corrected to say so. Speed is not gated, and the server's own cost of recording is not yet reported (§14).

## 13. What failed on the way

### 13.1 During the build

The diary records each failure with its error:

- `npx tsc` in the fresh worktree printed "This is not the tsc command you are looking for": there were no `node_modules` yet. `npm ci` at the root fixed it.
- `src/db.ts(235,15): error TS1294: This syntax is not allowed when 'erasableSyntaxOnly' is enabled`: a constructor parameter property, which the repository's erasable-TypeScript rule forbids. It became a `declare`d field.
- The first run of `db.test.ts` found two imported waiting reasons where the test expected one. Carol's cancelled job had also waited for cores; the test was wrong, and it now names both jobs.
- An edit script assigned `f=$T/design-doc/01-*.md`, which does not expand the glob, and failed with `FileNotFoundError`; it was rerun with `f=$(ls …)`.
- The first full `npm test` after the `/proc/stat` change failed in `db.test.ts` with `3 !== 2` job samples. The test called `Date.now()` twice for what was meant to be one sample; under the full suite's load the two calls differed by a millisecond, so the sample counted twice. It now takes one timestamp.

### 13.2 After the first deployment: a recorder that wrote nothing while the gate was idle

The working session crashed after the first live numbers; the server kept running. Afterwards, `db "SELECT count(*), max(at) FROM host_samples"` returned a newest sample 1,299 s old, while `hosts` said both executors had sampled 8 s before. The cause was in the recorder. It queued items, CPU samples and load samples and wrote them only in the next `sync` or `end` transaction (§5.4). But the driver saves only after it processes some activity, and an executor's 10-second load sample does not trigger a save. After the last request ended, at about 22:22 UTC, the load samples accumulated in memory, about 22 minutes of them, and a crash of the server would have lost them all.

The fix (2a22f06) gives the queue its own timer. The first row queued arms a one-second timeout, and `flush()` writes the queue in one guarded transaction:

```ts
private enqueue(fn: () => void): void {
  if (!this.w) return;
  this.queue.push(fn);
  if (!this.flushTimer) {
    this.flushTimer = setTimeout(() => this.flush(), 1_000);
    this.flushTimer.unref?.();
  }
}
```

A save still drains the queue first, so queued rows are written before the save's own, and `close()` now flushes as well. The old server, which ran the previous recorder, lost nothing only because `Remote.close` saves before it closes, and that save drained the queue (§12). The test of §11 reproduces the failure: it waits for a row on an idle `Remote` without ever calling `save()`. The lesson is general to this design. Syncing from the scheduler's state at each save is complete only for what the scheduler's state holds; anything that arrives from the hosts and never touches that state needs its own path to the file.

## 14. What is left

- **The decision of §2.10.** One slot for single-threaded suites with a memory cap, or parallel runners. The database measures either.
- **A day of ordinary work.** The live sample is 25 minutes of two `pr` runs. The design doc's §9.5 lists what needs more: CPU against slots for the families a `pr` does not run, how a wait splits between reasons (`block_spans` over checkpoint and test traffic), and host CPU against slots given over a day. `npm run gate -- db report --since 24h` answers all three once the day has passed. A timed run in the live record would also measure the CPU of its build, which CTK-036's F1 states from the code.
- **The recorder's own cost is unreported.** The design doc planned to log the time per save at the server's start and in `db report`. The recorder counts it (`spentMs`, `writes`), but nothing prints it yet. Each save also offers every line of the scheduler's log to `INSERT OR IGNORE` again, so its cost grows with the log the state keeps.
- **Growth.** Nothing is pruned. The design doc estimates a few million rows and a few hundred MB a week; if size matters, per-item rows of old jobs are the first to drop, keeping their counts on `jobs`.
- **Known gaps in the CPU figure.** Re-parented processes and the last second after the final sample are missed (§6.2); an exact total from `job.ts` is a possible addition for trees that carry it.

## Sources

- PR #36: https://github.com/go-go-golems/compiler-toolkit/pull/36 (head 2a22f06; the body is the source for r1502, r1463 and the summary figures)
- CTK-037 on `ctk-037/gate-db` (`ttmp/2026/12/08/CTK-037--a-job-database-for-the-gate-every-request-job-wait-item-and-its-cpu-and-memory-in-sqlite-and-the-facts-of-ctk-036-from-it/`):
  - `design-doc/01-the-gate-s-job-database-design-and-implementation-guide.md` (§1–8 the design; §9 the analysis, §9.2 CTK-036's placeholders, §9.6 the live CPU numbers)
  - `log/01-diary.md` (§1 the request; §2 the history copy; §3 implementation and failures; §4 the import; §5 host CPU and the deployment; §6 the first live numbers; §7 the idle-recorder bug and the second deployment)
  - `scripts/01-analysis.py`, `scripts/01-analysis.out.md` (the history); `scripts/02-utilization.py`, `scripts/02-utilization.out.md` (the live record)
- CTK-036 on `ctk-036` (`compiler-toolkit-wt/timing-design`, `ttmp/2026/12/08/CTK-036--…/design-doc/01-timed-runs-that-answer-fast-analysis-design-and-implementation-guide.md`): Summary, Part II (§5–7), Part III (§8, F1–F11); the draft with placeholders at c9f7a58
- Code, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-db` (`git log 9f3b7f5..2a22f06`):
  - `tools/gate/src/db.ts` (schema, views, row builders, `Recorder`, `importState`, `query`, `snapshot`), `src/usage.ts` (`parseStat`, `treeUsage`, `JobUsage`, `parseCpuStat`, `HostCpu`), `src/db-cli.ts` (`REPORTS`, `dbCommand`)
  - `tools/gate/src/hostd.ts` (`measure`, `sample`, the end's `usage`), `src/remote.ts` (the five recorder points, `save`, `prune`), `src/server.ts` (`--db`, `--no-db`, the `db` and `db-snapshot` ops), `src/cli.ts`, `src/client.ts`, `src/here.ts`, `src/policy.ts` (ranks, headroom), `.gate.d/01-hosts.ts` (slots)
  - `tools/gate/docs/db.md`, `docs/cli.md`, `docs/user-guide.md` §7.7, `README.md`
  - tests: `tools/gate/test/db.test.ts`, `test/remote.test.ts` (the spinning job), `test/fixtures/items-runner.mjs` (`spin`)
