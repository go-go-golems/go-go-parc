---
title: "Gate throughput: --arch narrows a checkpoint, the cores kept for tests lent to a checkpoint, elastic growth beside waiting work, CPU pressure read on the gate's own CPUs"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-044
branch: ctk-044/gate-throughput
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/71
tickets: [CTK-044]
tags: [compiler-toolkit, gate, scheduler, project-report]
status: open
---

# Gate throughput

Every test request in the compiler toolkit goes through **gated**, one scheduler that runs every agent's requests on
two machines: uu, a 16-core x86-64 Ryzen 9 3950X, and bling, an AArch64 NVIDIA GB10 whose 10 Cortex-A725 cores the
gate may use. On 2026-12-11 the user asked "what is taking time right now, how could we speed it up do you think?". The
coordinator found four causes and the user chose three of them for this ticket: a flag that did not narrow a request,
cores kept idle for a kind of request that came twice that day, and a pressure signal on bling that measured the
gate's own job and paused the gate. This report explains each mechanism, what changed, and what was measured.

The previous ticket on the same scheduler, CTK-043, made timed benchmark runs elastic:
[[PROJECT REPORT - CTK-043 Elastic Timing - A Timing Request as a Build and One Item per Workload, Spread over Timing Slots - A Technical Deep Dive]].

> [!summary]
> > - **`--arch` narrows:** a checkpoint asked with `--arch x64` now runs nothing on bling and says so in its verdict
>   (r4105, r4127); `pr` and `integrate` refuse the option.
> - **Idle cores while jobs waited:** over the day before the change, uu's cores were idle 12.57 core-hours while a
>   job waited for cores, and in 12.41 of them the waiting job would have fitted but for the 2 cores kept for tests.
>   Those cores are now lent to the first checkpoint in the queue while no test waits; elastic jobs grow into cores no
>   waiting job can use. On the simulator's recorded day the idle-while-waiting time fell from 57.9 to 24.4 core-minutes.
> - **CPU pressure on bling:** the overcommit is paused by the run-queue wait on the gate's own CPUs, read from
>   `/proc/schedstat`, instead of the host's PSI, and bling's jobs are no longer pinned. `test/apps/js` on bling then
>   used 7.93 cores on average and ran 18.3 minutes, against 3.9 cores and 40 minutes before.
> - **The tracer stays:** `strace` file tracing costs nothing measurable in wall time on two heavy test files.

## 1. Background: how gated decides what runs

A request names an **event** (`test` while an agent iterates, `checkpoint` at a milestone, `pr` on a pull request's
final tree, `integrate` on a combined branch, `timing`, `sweep`, `campaign`). The **planner**, which runs in the
client, turns the event and the change into **demands**: one per suite and architecture. A suite that runs on both
x86-64 and AArch64 becomes two demands. The server turns demands into **jobs** and places them on hosts.

Three of the scheduler's rules matter here.

1. **Ranks and order.** `timing` is rank 0, `test` 1, `checkpoint` 2, `pr` and `integrate` 3, `sweep` 5, `campaign`
   6. Among equal ranks, start-time fair queueing orders requests; within a request the longest job goes first. The
   first job that cannot start reserves its start (EASY backfilling).
2. **Charges.** Since CTK-040 a job counts against its host's cores by what its suite was measured to use (its
   **charge**), not by the cores it declared. This overcommits a host where suites leave cores idle. The guard is **CPU
   pressure**: above 20 % the host is **paused**, new jobs are charged their full width, and elastic jobs lose their
   extra workers, until it falls below 10 %.
3. **The kept cores.** A job of a rank worse than `test` leaves a sixth of a large host free: 2 of uu's 16 cores, 1 of
   bling's 10. These are the **cores kept for test work**, so that an agent's `test`, which an agent waits on, starts
   at once beside long work. Preemptible work at the lowest ranks may use them, since it can be stopped.

Since CTK-041 a suite may be **elastic**: `jobs:` is its least number of workers and `upTo:` its most. A batched elastic
suite such as `test/apps/js` (174 test files, 4 to 16 workers, one file per batch) changes its grant while it runs.

## 2. `--arch` did not narrow a checkpoint

### The problem

`--arch A` was read by the planner only at `timing`, where it names the architecture of the timed run. At `test` and
`checkpoint` the option was accepted and ignored. Agents who asked for an x86-64-only checkpoint got both
architectures: CTK-JS-018 track 1's checkpoint r4068 ran `test/apps/js` on bling for 37 minutes.

### The change

The planner keeps only architecture A's demands at `test`, `checkpoint`, `sweep` and `campaign`, and prints what it
left out:

```text
$ npm run gate -- plan checkpoint --changed apps/js/src/x.ts --arch x64
  …
  --arch x64 leaves out test/apps/js @arm64, ladder/js @arm64, bench-js @arm64, stress/js-gc @arm64, bench-js-programs @arm64
```

The client uploads the tree only to hosts of the remaining architectures. The request records the narrowing beside
`--suites` (`selection: { arch: 'x64' }`), and every place that shows a request says so: `status` and the verdict print
`narrowed to x64: part of checkpoint's plan`, and `status --head`, which reports what is proven about a tree, does not
count a narrowed request as its event's whole plan.

`pr` and `integrate` refuse the option:

```text
gate: --arch: pr is a verdict on every architecture the change reaches; narrow a test or a checkpoint instead
```

A pull request's verdict is the gate's statement that the change is correct on every target it reaches; a pass on one
architecture would say nothing about the other. The same two events already refused `--also` for the same reason.

## 3. Cores idle while jobs waited

### The evidence

The gate records every job, every change of a waiting job's reason, and every 10-second host sample in a SQLite
database (CTK-037). A script (`scripts/01-idle-while-waiting.ts` in the ticket) takes, for each sample, the host's
capacity (its cores, less its load-following limit on bling, less 4 cores per running timed item on uu), subtracts what
the running jobs were charged, and sums that idle capacity over the samples in which a job of the host's architecture
waited for cores. Over the 24 hours to 2026-12-11 22:22 UTC:

| host | hours with a job waiting for cores | idle capacity meanwhile | of it, enough for the smallest waiting job | enough with the kept cores counted |
|---|---|---|---|---|
| uu | 5.36 of 23.98 | 12.57 core-hours | 12.41 | 0 |
| bling | 1.38 of 21.85 | 2.10 core-hours | 1.07 | 0.03 |

The last two columns separate the causes. On uu, in 12.41 of the 12.57 idle core-hours, the smallest waiting job would
have fitted in the idle cores by its own need; in none would it have fitted together with the 2 kept cores. The rule
that keeps cores for tests was responsible for nearly all of uu's idle-while-waiting capacity. The same day the gate
received 2 `test` requests, 20 `checkpoint`, 1 `integrate` and 86 `timing`.

A concrete case is r4084, CTK-JS-018 track 2's checkpoint. Its `test/apps/js` job first waited 9.6 minutes behind the
quiet rule (two timed items held 8 of uu's 16 cores), then 4.8 minutes "waiting for 4 cores on uu (and 2 kept for test
work)" while 4 cores were charged of the 8 the gate could use. Its `typecheck/apps/js` job, 2 seconds of work on one
core, waited 11.9 minutes for "1 cores on uu (and 2 kept for test work)".

### Lending the kept cores

The change keeps the guarantee where it is needed and lends the cores otherwise:

- While a job the kept cores are for is queued and ready (a `test` job, or a timing request's build), they stay kept.
- While none is, they are **lent** to the first request in that architecture's queue whose rank urgent work does not
  stop: in practice the first checkpoint. Its jobs, tried longest first, may start in them; no other request's may.
- A job that starts in lent cores is marked `borrowed`. A `test` that arrives later and waits two seconds stops it, as
  it stops preemptible work. The stopped job keeps its finished items and a new job takes the rest.

Lending to the queue's first request keeps fair queueing's order: it changes how much the next request gets, never which
request is next.

The first version lent to the head of the queue whatever its rank. Four of the simulation's scenarios then failed. In
one, a `pr`'s sixth job started in the kept cores; when a timed run arrived and the host had to keep other work to 4
cores, that job was one of the two left, and a checkpoint's job on the ESP32-P4 board waited 7 minutes 10 seconds
instead of 3 seconds. Work of the ranks urgent work stops (`pr`, `integrate`, `sweep`, `campaign`) is therefore not lent
the cores.

Two narrower rules were measured against the database and rejected. Lending only to a request's last queued job would
have covered 0.5 of the 65 job-hours of waits that named the kept cores, because a checkpoint queues several jobs at
once; lending only to each request's longest queued job, 5.7 of 65.

### Elastic jobs beside waiting work

Before this ticket, an elastic job grew only while no job of its architecture waited, and any job waiting for cores or
memory made every elastic job give its extra workers back, one at a time, "until the waiting job fits", whether or not it
ever fit. When a 7-core job waited on a host where giving back every extra freed 6, the extras idled and nothing grew.

The new rule, applied per host after the queue has been tried:

1. Of the jobs waiting for the host's cores or memory, in rank and queue order, the first that would fit if every
   extra were given back gets workers back until it fits.
2. If one would fit already, it is waiting for something else (a reservation), and nothing changes.
3. If none would fit even with every extra back, the elastic jobs grow into the free capacity, a job that is its
   request's last first, then the one with least of its range.

The rules cannot oscillate: growth moves free cores into extras, so "would fit with every extra back" has the same
answer before and after a growth step.

### Simulated before and after

The gate's simulator drives the real scheduler with a virtual clock. `scripts/03-sim-idle-while-waiting.ts` ran its
scenarios with the scheduler before the change (7238e1e) and after:

| scenario | uu cores idle while a job waited | requests' mean time |
|---|---|---|
| phase-4c, a recorded day of several agents | 57.9 → 24.4 core-min | 6.96 → 6.76 min (tests 5.50 → 5.23, checkpoints 8.68 → 8.39) |
| merge-day | 124.4 → 112.6 core-min | 4.59 → 4.66 min (pr 13.21 → 11.82, checkpoints 3.84 → 4.44) |
| four others | unchanged | unchanged |

In merge-day, five of six checkpoints ended as soon as before or sooner (ada's 4.08 → 2.56 minutes). One, dax's two
7-minute jobs, ended at 12.58 minutes instead of 7.05: one job started in lent cores at once, and the other waited 6.7
minutes behind work that took the cores freed meanwhile. The simulator models neither elastic jobs nor measured charges,
so these numbers show only the lending.

On the live gate the "after" could not yet be measured: in the half hour after the deployment only this ticket's
requests ran, and none waited. The script measures it again over a day of traffic.

## 4. CPU pressure on bling came from the gate's own job

### The problem

When the coordinator looked, bling reported "CPU pressure 46 %; overcommit paused by CPU pressure". One job ran: one
`test/apps/js` job with 4 workers, each a node process with an `strace` tracer and node children. The load average was
about 7 of bling's 20 CPUs. The database's last samples agreed: 4.0 of the 10 gate CPUs busy, pressure 55-57 %.

Two mechanisms combined:

- **Pinning.** On a shared host the gate pinned each job to as many cores as it was wide (`taskset -c`). The job's
  runnable processes, more than 4, queued on 4 CPUs while the gate's other 6 idled. Pinning also capped an elastic job
  on bling at the CPUs it got at its start: its runner starts no more batches than it has CPUs.
- **The pressure signal.** The pause read `/proc/pressure/cpu`, the host's pressure stall information (PSI), whose
  `some avg10` is the share of the last 10 seconds in which some runnable task waited for a CPU. It is one number for
  the whole host: a task waiting anywhere counts, including a job's own processes queued behind each other on their own
  CPUs, and the user's other work on bling's Cortex-X925 cores, which the gate never uses.

The pause then took every elastic extra back, so the one job of the host ran at its least.

### The change

- Jobs float over the gate's CPUs on every host, as they have on uu since CTK-040: on bling over its 10 A725 CPUs.
- The pressure that pauses the overcommit is now read per CPU. `/proc/schedstat` gives, for each CPU, the cumulative
  time tasks spent waiting on its run queue (nanoseconds, the eighth number of each `cpuN` line on both kernels). Every
  10 seconds the executor computes, for each of the gate's CPUs (less the CPUs of timing groups held at that moment),
  the waiting time as a share of the interval, at most 1, and reports the mean over those CPUs as `cpuWait`.
  Thresholds are unchanged (20 % pauses, 10 % resumes). The host's PSI is still recorded (`cpu_some`) beside the new
  reading (`cpu_wait`, database schema 4), and acts on nothing.

### What happened on bling after the deployment

The first arm64 run of `test/apps/js` after the deployment (r4125) exposed a third problem. Granted 10 workers because
nothing else waited, the job oversubscribed all 10 gate CPUs: the new reading rose to 55-59 % at a load of 12-13, the
host paused, the job was taken back to 4 workers, and a minute later it grew to 10 again. It did this three times in
five minutes, and every shrink stops running batches, whose test files then run again.

Two facts explain the overshoot. The suite's model on bling said one thread per worker, measured while it was pinned
to 4 CPUs and could not use more. And a predicted charge is capped at the host's cores, so 10 workers at 1.1 cores each
read as 10, which fits. The fix is a damping rule: when CPU pressure takes an elastic job's extra workers back, the job
may never again be granted more than one worker less than it had.

With it (r4130), the job paused at 10 workers, at 8, then ran at 7 workers with the run-queue wait at 6-18 % (the host's
PSI at 4-13 %). Two later pauses, as heavier test files came, brought it to 6 and then 5. It passed after 18.3 minutes,
using 7.93 cores on average. The same suite's earlier jobs on bling used 3.9 cores, and the complete ones ran 25 to 40
minutes (r4068's took 40).

### The enforcement tracer

Every suite's job runs under `strace -ff --seccomp-bpf -e trace=%file -Z`: a seccomp filter stops the traced
processes only at file-system calls, and only failed ones are written. Its purpose is evidence: a job whose reads stay
within the files its suite declares has passes that other trees with the same declared inputs may reuse without running
them again. The brief asked what it costs on a heavy test file and whether it should run on every test.

`scripts/02-strace-cost.sh` ran one test file in a copy of a gate tree on uu, plain and traced alternately, with uu at a
load of 10 to 21 of 32 CPUs from other agents' work:

| file | rounds | wall, plain → traced (mean) | user + system CPU, plain → traced | system CPU alone |
|---|---|---|---|---|
| `apps/js/test/interp.test.ts`, checks on | 5 | 43.3 → 42.5 s | 57.8 → 57.9 s | 2.1 → 2.5 s |
| `apps/js/test/generic-programs-native.test.ts` (81 traced processes) | 5 | 41.2 → 42.5 s | 66.8 → 68.5 s | 3.8 → 4.7 s |

Round-to-round variation was larger than the difference (the native file's plain runs took 29 to 56 s). The tracer
adds about a second of system time on the heavier file and nothing measurable in wall time. Tracing stays on every
suite's job.

A side observation for a later ticket: the gate's own records of these two files show 147 s and 49 s per run, against
42 s and 29-35 s here. The tracer does not explain that gap.

## 5. What broke, on purpose

The user's rule for this work: "we can break any backwards compatibility that would make the design more elegant /
streamlined / composable / consistent".

- `--arch` at `pr` and `integrate` is an error; at `test` and `checkpoint` it narrows. Both were ignored before.
- `status --head`'s note for a narrowed request reads `narrowed to --suites …` (was `--suites …`).
- The load event's `cpuSome` no longer pauses the overcommit; `cpuWait` does.
- bling's jobs are no longer pinned to their own cores.
- `hosts` prints `CPU wait N % on the gate's CPUs (host PSI M %)`; the database report's `pressure_pct` column became
  `cpu_wait_pct` and `psi_pct`.

## 6. Verification

- The gate's own tests: 284 pass (`npm test` in `tools/gate`).
- The final tree's checkpoint, narrowed to the gate's two suites and to x86-64 (r4127): PASS after 57 seconds on uu.
  An earlier checkpoint with `test/apps/wasm` added (r4105) showed `--arch`: its arm64 half was left out and the tree was
  copied to uu only.
- GitHub Actions on the pull request: green.
- Deployed on uu and bling twice, each time with no request active (18:43 and 18:55 local); gate code 45541a11bc1f.

## 7. Open questions

- The damping ceiling only comes down within a job; a job that paused under a burst stays narrower until it ends.
- The take-back costs a checkpoint the in-flight work of a stopped job. For `test/apps/js` a single file can run 20
  minutes under checks, so a test arriving at the wrong moment can cost more than it gains. The live numbers will show
  how often a test arrives while a checkpoint borrows.
- A waiting job asks for preemption once (`preemptAsked`). In merge-day that is why dax's second job waited 6.7
  minutes after the cores it was promised went to other work.
- The gap between test-file times inside the gate and outside it (§4) is unexplained.
