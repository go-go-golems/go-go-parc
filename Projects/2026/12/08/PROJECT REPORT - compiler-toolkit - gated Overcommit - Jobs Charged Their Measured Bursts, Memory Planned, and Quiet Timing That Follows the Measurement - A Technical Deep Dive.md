---
title: "gated overcommit: jobs charged their measured bursts, memory planned, and quiet timing that follows the measurement"
date: 2026-12-08
updated: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-042/two-timing-cpus
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/42
tickets: [CTK-040, CTK-041, CTK-042, CTK-037, CTK-036]
tags: [compiler-toolkit, testing, scheduling, ci, tooling, linux, psi, project-report]
status: open
---

# gated overcommit

> [!note] Updated 2026-12-09
> This report was written on 2026-12-08 while CTK-040 was still on its own branch. Five things have changed since, and each is marked where it appears below as **(updated 2026-12-09)**:
> - **The charge is no longer clamped to the width.** Commit f1b1a5b, "a job is charged what it was measured to use, even above its width": a job is charged its measured use, at most the host's cores. On a host paused by CPU pressure or quiet for a timed run it is charged the larger of its width and its measured use. §1, §4.1 (and a new §4.1a), §6, §10 and §12 are corrected.
> - **It shipped in PR #42, together with CTK-041 and CTK-042,** not in a pull request of its own. CTK-040's commits were made on `ctk-040/overcommit`; the branch that carries them to `main` is `ctk-042/two-timing-cpus`, because each of the three tickets needed its gate code deployed before its `pr` gate.
> - **The final gate is r1939**: `PASS  pr ctk-042/two-timing-cpus (r1939) on tree 1c671223dbd61c75 after 27:36: 5991 items, 5991 run, 0 shared, 0 already proven`. After a one-line doc fix, r2096 passed on the final tree: `PASS  pr ctk-042/two-timing-cpus (r2096) on tree 143e14897a396c58 after 12:41: 5991 items, 2089 run, 0 shared, 3902 already proven`. §14's first item is settled.
> - **uu's gate cores changed under CTK-042**: 16 cores, less 4 for each timed run while it runs (12 beside one, 8 beside two), instead of 12 with a reserved timing group. Jobs float over all 32 CPUs, less the groups whose timing lock is held when they start. §1, §8 and §9.2 are corrected.
> - **Quiet timing by phase was deployed** at 23:31:33 UTC on 2026-12-08, and the model's figures became per worker under CTK-041. §7.3 and §13 say so.
>
> CTK-041 (elastic jobs) and CTK-042 (two timing CPUs, each group held only while its run runs) are described in [[PROJECT REPORT - compiler-toolkit - gated's Elastic Jobs and Two Timing CPUs - Workers Granted From Capacity Nobody Waits For, Batches That Wind Down, and an L3 Group Held Only While Its Run Runs - A Technical Deep Dive]].

CTK-040 changes how gated, the test gate's server on uu and bling, decides whether a job fits on a host. Until now a job counted the cores its suite declares. CTK-037's job database showed that this wastes uu: while the scheduler had 62–83 % of uu's cores handed out, the kernel saw 24–29 % of the gate's hardware threads busy, and requests spent most of their time waiting in the queue. With CTK-040 a job is still *given* its declared cores, but it *counts* what its suite was measured to use, at its bursts, on that host. CPU pressure and free memory, measured live, keep that optimism in check, and nothing is overcommitted beside a timed benchmark. A second change came out of the first live run: the rule that keeps memory-heavy work off uu during a timed benchmark now holds only while the benchmark measures, not while it builds.

This report explains the evidence that led to the design, the design itself in the order a reader needs it (the unit a job is charged in, memory, the live guards, where the figures come from, CPU placement, and the timing phases), the alternatives that were rejected, the tests, and the first minutes of the deployment. The branch is `ctk-040/overcommit`, built on CTK-037's branch (PR #36); its pull request is not open yet, and its final `pr` gate has not run. This report will be updated when they have.

**(updated 2026-12-09)** They have. CTK-040 went to `main` in pull request #42, together with CTK-041 and CTK-042, on the branch `ctk-042/two-timing-cpus`. That branch took in PR #36's final state (40407a8) and, once the user had merged PR #36, `main` with PRs #36, #37 and #38 (309d12f). The final `pr` gate, r1939, passed on that tree after 27:36: 5,991 items, all run. The gate's own tests pass 256 of 256 there.

**Headline numbers:**

| | |
|---|---|
| the waste that started it (CTK-037, two `pr` gates) | slots given 62–83 % of uu's 12; hardware threads busy 24–29 % of the gate's 24; the jobs account for 97 % of the busy time |
| a two-worker job, measured | mean 1.3 threads, 90th percentile of 10-s windows 1.5–1.8, maximum 2.0 |
| a real-world job's charge on uu | 0.94 to 1.07 cores instead of 2 (torture: 1.24 instead of 4) |
| first live minute after deployment | 9 jobs on uu declaring 19 cores, charged 9.53 of 12; CPU pressure 8 %; 56.9 of 62.7 GiB free |
| before, on the same cores | at most 6 two-core jobs |
| the timing rule's cost (CTK-037) | 13 jobs held 59 min in two timed runs; one checkpoint's verdict 32 min late |
| code | 16 files in `tools/gate`, +627 −38 for overcommit (af32476), then 9 files, +238 −28 for quiet timing by phase (b32cfa0, with its docs and diary); **(updated 2026-12-09)** then 12 files, +125 −38 for a charge above the width and the docs (f1b1a5b) |
| tests | 12 new in `test/overcommit.test.ts`; the gate's suite 228 → 240, all passing; **(updated 2026-12-09)** 256 of 256 on PR #42's final tree, with CTK-041's and CTK-042's tests |
| gate | `pr` r1526 PASS on the overcommit commit (tree a1f4927731d61783) after 16:00: 5,957 items, 2,745 run, 3,212 already proven |
| final gate **(updated 2026-12-09)** | `pr` r1939 PASS on PR #42's final tree (1c671223dbd61c75) after 27:36: 5,991 items, 5,991 run, 0 already proven |
| a charge above the width **(updated 2026-12-09)** | a 2-core family measured at 5.2 threads at its bursts (r1564's `test/tools/gate` on uu): charged its width, 2, before f1b1a5b; 1.1 × 5.2 / 2 = 2.86 after |

> [!summary]
> - **Given and charged are different numbers.** A job keeps the cores its suite declares (`jobs:`, which is also its runner's `--jobs`) and is charged 1.1 × the threads its suite was measured to keep busy at its bursts, divided by the host's threads per core. On uu a real-world job is charged about one core instead of two. **(updated 2026-12-09)** The charge may also exceed the width, up to the host's cores, when a suite was measured to use more than it is given.
> - **The burst, not the mean.** Charging the mean (1.3 threads) would oversubscribe the threads whenever several jobs burst to 2 at once. The 90th percentile of 10-second windows covers the bursts; the capacity it finds comes from the second hardware thread of each core and from bursts that do not coincide.
> - **CPU is overcommitted, memory is planned.** CPU pressure above 20 % pauses the overcommit on a host until it falls to 10 %; memory is admitted against 80 % of the host's memory with 4 GiB kept free, using each suite's measured peak.
> - **Quiet timing follows the measurement.** The executor watches uu's timing lock in `/proc/locks`; memory-heavy work that can be stopped runs while a timed job builds its benchmarks and is stopped when the measurement begins.

The previous report in this series covers CTK-037's job database, the source of every measured figure here: [[PROJECT REPORT - compiler-toolkit - gated's Job Database - Every Job's CPU and Memory in SQLite, and Jobs That Use a Third of the Threads They Are Given - A Technical Deep Dive]]. The scheduler this report changes is described in [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]].

## 1. The vocabulary

The design depends on a handful of terms that are easy to blur. They are defined here in the order the later sections use them.

- A **hardware thread** is a CPU as Linux numbers it. uu is an AMD Ryzen 9 3950X with 16 cores and 2 hardware threads per core, 32 in all.
- The **SMT sibling** of a hardware thread is the other thread on the same core. Two siblings share the core's execution units, so two busy siblings do not deliver twice the work of one; each runs slower than it would alone.
- A **slot** is what the scheduler calls a core. On uu a slot is one physical core with its sibling, written `'0,16'`; the gate has 12 of them (CPUs 0–11 and 16–27). CPUs 12–15 and 28–31, one of the chip's four L3 groups, are reserved for timed benchmarks. On bling a slot is one CPU, and the gate has 4. **(updated 2026-12-09)** Since CTK-042 the gate has all 16 of uu's cores (CPUs 0–15 with 16–31). uu has two timing CPUs, 15 and 11, each in an L3 group of its own, and each running timed job takes its group's 4 cores off the gate's capacity while it runs: 16 cores with no timed run, 12 beside one, 8 beside two. The figures in this report from before that change (12 slots, 24 gate threads) describe the gate as it was.
- A **suite** is a test runner the gate knows, and a **family** is the scheduler's name for the work of one suite (`realworld/zstd`, `corpus/torture`). A **job** runs some items of one family on one host.
- The **width** of a job is the number of slots it is given. It comes from the suite's `jobs:` in `.gate.d/`, and the same number is passed to the runner as `--jobs {jobs}` (`catalogue.ts`: `cores: s.jobs`).
- The **charge** of a job is new in CTK-040: the number of slots it counts against its host's capacity. It may be a fraction and is never more than the width. **(updated 2026-12-09)** That last clause is no longer true: since f1b1a5b the charge may exceed the width, and is never more than the host's cores (§4.1).
- A **burst** is a stretch of time in which a job keeps more threads busy than its average. The measure of bursts used here is the **90th percentile of 10-second windows**: the job's busy threads are computed over every 10-second span of its samples, and the value below which 90 % of those spans fall is taken.
- **PSI** (pressure stall information) is the kernel's report of contention. `/proc/pressure/cpu`'s `some avg10` is the share of the last 10 seconds in which at least one runnable task waited for a CPU.
- **MemAvailable** is the kernel's estimate, in `/proc/meminfo`, of the memory that new work can use without swapping.
- The **quiet rule** keeps a host calm while a timed benchmark runs: at most `quietCores` cores of other work, no job of a `memoryHeavy` suite, and preemptible work above the cap stopped. **Preemptible** jobs are those the scheduler may stop for more urgent work; in this repository, jobs of `pr`, `integrate`, `sweep` and `campaign` requests are, those of `test` and `checkpoint` are not.

## 2. Where it started: cores handed out, threads idle

CTK-037 gave gated a SQLite record of every request, job and item, and, from the executor on each host, every job's CPU time and memory sampled once a second and the host's busy CPUs every 10 seconds. Its first live run covered two `pr` gates, 43 jobs on uu. The scheduler had 62–83 % of uu's slots handed out in each 10-minute window; `/proc/stat` saw 24–29 % of the gate's 24 hardware threads busy; and the jobs' own CPU accounted for 97 % of that busy time, so the idle capacity was not hidden in processes the sampler missed. At the same time, the history showed that requests waited in the queue far longer than they ran: a checkpoint's last job waited 19.4 of its 22.3 minutes on average.

The user's question after those numbers was direct:

> ok the cores were handed out but the actual cpu was apparently idle. do you record that as well? real core utilization?

and, once the per-job and per-host figures were in:

> ok, so yes. Can we also optimistically schedule / overcommit? What do you think algorithmically would be ideal here?

The answer proposed admission by measured use with a memory budget, a CPU-pressure guard, unpinned jobs and no overcommit beside timed runs. The user's reply was "yes, do both", the other half being CTK-039, a separate fix for a slowdown in the WebAssembly backend.

## 3. Mean or burst: what a job really needs

The first design question is what number to charge a job. Its mean is the obvious candidate, and it is wrong. CTK-037's samples allow a closer look: for each job, the busy threads over every 10-second window of its run.

| family (2 slots = 4 threads, `--jobs 2`) | mean threads | 90th percentile of 10-s windows | max 10-s |
|---|---|---|---|
| realworld/zstd, -rt | 1.31–1.33 | 1.64–1.68 | 2.0 |
| realworld/micropython, -rt | 1.25–1.32 | 1.67–1.79 | 2.0 |
| realworld/sqlite, -rt | 1.23–1.26 | 1.50–1.52 | 1.65 |
| realworld/xz, -rt | 1.26–1.9 | 1.58–1.95 | 1.96 |
| corpus/c-testsuite | 1.40 | 1.60 | 1.70 |
| test/apps/workbench | 1.71 | 2.64 | 3.15 |
| corpus/torture (4 slots) | 1.75 | 2.25 | 2.40 |
| gb/image-check (1 slot) | 1.17 | 1.39 | 1.59 |

A real-world job averages 1.3 threads but spends stretches at 2.0, which is its two workers both busy. Two consequences follow, and the design rests on both.

The first is that charging the mean oversubscribes the threads exactly when it matters. A host packed with jobs charged 1.3 threads each has no room for the moments when several of them run both workers. The 90th percentile of windows covers those moments and ignores the rare spike; it is the honest charge.

The second is less comfortable. Counted in physical cores, the bursts fill what a job is given: two busy threads spread over two cores occupy both. The capacity overcommit finds therefore does not come from cores that sit idle; it comes from the second hardware thread of every core and from bursts of different jobs not coinciding. That has a price. When both siblings of a core are busy, each runs slower, and a job placed beside another may take longer than it did alone. The price is accepted because the gain is on a different axis: a request's latency on uu is dominated by its jobs waiting to start, and a job that starts now and runs somewhat slower ends earlier than one that waits twenty minutes. The project's rules make this a measurement, not a gate: correctness is gated, speed is reported.

## 4. The charge

### 4.1 The formula and a worked example

The charge is computed when the scheduler considers a job for a host, in `Scheduler.predict` (`tools/gate/src/scheduler.ts`):

```ts
predict(j: Job, h: HostState, width: number): { charge: number; memKb?: number; measured: boolean } {
  const o = this.policy.overcommit;
  const u = o.enabled ? this.use?.(j.family, j.variant, h.spec.name) : undefined;
  let charge = width;
  let measured = false;
  const timed = j.needs.includes(TIMING);
  if (u?.threads !== undefined && !timed && !h.paused && !this.quiet.has(h.spec.name)) {
    charge = Math.min(width, Math.max(o.minCharge, Math.round(((o.margin * u.threads) / (h.spec.threadsPerCore ?? 1)) * 100) / 100));
    measured = charge < width;
  }
  const budget = this.memBudget(h);
  const memKb = u?.memKb !== undefined ? Math.round(o.margin * u.memKb) : budget !== null ? Math.round((budget / h.spec.cores) * width) : undefined;
  return { charge, ...(memKb !== undefined ? { memKb } : {}), measured };
}
```

**(updated 2026-12-09)** This is the first version of `predict` (af32476). Its `Math.min(width, …)` clamp was removed in f1b1a5b; §4.1a shows the code that shipped.

`u.threads` is the family's measured burst on that host (§7), `margin` is 1.1, `minCharge` is 0.25, and `threadsPerCore` is 2 on uu, derived from the slot list (`'0,16'` has two CPUs) by `deploy.ts`. A busy hardware thread therefore costs half a slot on uu and a whole one on bling.

Take `realworld/zstd` on uu. Its last measured jobs burst to 1.7 threads. The charge is 1.1 × 1.7 / 2 = 0.935, rounded to 0.94, below its width of 2. Twelve slots hold twelve such jobs instead of six; at their bursts they ask for 12 × 1.7 = 20.4 threads of the gate's 24. The torture corpus, given 4 slots and bursting to 2.25 threads, is charged 1.1 × 2.25 / 2 = 1.24. A family the model has never seen, a host paused by pressure, a host with a timed run, and the policies that model the old gate (`TODAY`, `slots`) all charge the width, so unknown work is never packed denser than before.

### 4.1a A charge above the width (updated 2026-12-09)

The code above is the first version (af32476), and its `Math.min(width, …)` was wrong. It assumed that a job never uses more than it is given. Once jobs float over every gate CPU (§8), a runner that sizes itself from the CPUs it can see does. `node --test` runs `os.availableParallelism() - 1` test files at once, and that number follows the CPU affinity: on bling, pinned to 2 CPUs, one file at a time; on uu, floating over 24, up to 23. Another agent's `test` request, r1564, showed it in the job database: its `test/tools/gate` job on uu, given 2 slots, burst to 5.2 threads (a 90th percentile of 5.2, a mean of 2.17), which is 2.9 slots, and was charged 2. The pressure guard alone would have caught such jobs only after they crowded the host. The user's reply to that finding was "yes. and make sure the docs and user guide and all that are up to date".

Commit f1b1a5b ("a job is charged what it was measured to use, even above its width") changed `predict` to this, after the design document's §3.1 was rewritten first:

```ts
predict(j: Job, h: HostState, width: number): { charge: number; memKb?: number; measured: boolean } {
  const o = this.policy.overcommit;
  const u = o.enabled ? this.use?.(j.family, j.variant, h.spec.name) : undefined;
  // what the family was measured to use here, in cores: it may exceed the width (a runner that sizes itself from the
  // CPUs it sees uses more than it was given once jobs float, design §3.1), never the host
  const m = u?.threads !== undefined ? Math.min(h.spec.cores, Math.max(o.minCharge, Math.round(((o.margin * u.threads) / (h.spec.threadsPerCore ?? 1)) * 100) / 100)) : undefined;
  const timed = j.needs.includes(TIMING);
  // a paused or quiet host does not overcommit, and never charges less than a job was measured to use
  const charge = m === undefined || timed ? width : h.paused || this.quiet.has(h.spec.name) ? Math.max(width, m) : m;
  const measured = charge !== width;
  const budget = this.memBudget(h);
  const memKb = u?.memKb !== undefined ? Math.round(o.margin * u.memKb) : budget !== null ? Math.round((budget / h.spec.cores) * width) : undefined;
  return { charge, ...(memKb !== undefined ? { memKb } : {}), measured };
}
```

The rules are now:

| the job or host | its charge |
|---|---|
| overcommit off, a family never measured on that host, or a timed job | its width |
| a host paused by CPU pressure, or quiet for a timed run | the larger of its width and its measured use |
| otherwise | its measured use: 1.1 × threads at its bursts / threads per core, at least 0.25, at most the host's cores |

A 2-core family measured at 5.2 threads is now charged 1.1 × 5.2 / 2 = 2.86 cores; one measured at 80 threads on a 4-core host is charged 4, the whole host. `explain`'s wording changed with it, from `(charged 0.94 of 2, as measured)` to `(charged 0.94, given 2, as measured)`, since "of" no longer holds when the charge is the larger number. The suites' side of the same problem, taking their parallelism from `{jobs}` instead of from the CPU count, is CTK-041's `CTK_TEST_JOBS`.

CTK-041 later added a number of workers to `predict` (`n`, the grant divided by the workers the model's figures are for), so that an elastic job's charge follows its grant; for a fixed job `n` is 1 and the charge is the one shown here. The CTK-041 report has the current code.

### 4.2 Which sums count charges

The scheduler adds up cores in several places, and each had to be decided. The table lists them.

| sum | counts | why |
|---|---|---|
| free capacity on a host (`busy`) | charges | admission is the point of the change |
| headroom kept for `test` work | charges | the same unit as what it protects |
| the backfill reservation (when will a waiting job fit) | charges | it predicts admission |
| preemption's "what must be free" | charges | it frees room for admission |
| utilisation account and fair-share billing | charges | a requester pays for what its jobs count |
| the quiet rule's "at most `quietCores` of other work" | widths (`declared`) | the rule's promise is about cores given, and it is a guard for timing |

The split is one function each, `busy(h)` summing `chargeOf` and `declared(h)` summing `widthOf`, so a later reader can see which rule uses which.

## 5. Memory

CPU and memory fail differently, and the design treats them differently. Too much CPU makes jobs slower; too much memory gets a process killed or the host swapping. CPU is therefore admitted optimistically and corrected by measurement; memory is admitted on a conservative prediction.

Each job carries a predicted peak, `memKb`: 1.1 × the largest peak resident memory of its family's last five jobs on that host. Peak resident memory, as CTK-037 samples it, sums the resident pages of every process in the job's tree, so pages shared between processes count more than once; the prediction is an upper bound already. A family never measured is predicted the memory budget per core times its width, which is the density the old gate implied.

A job starts only if two conditions hold, checked in `Scheduler.memoryShort`:

- **The plan fits.** The predicted peaks of the host's running jobs plus the new one must fit the budget, 80 % of the host's memory (`memShare`). On uu that is 50 of 62.7 GiB.
- **The measurement agrees.** The host's free memory as last reported, minus the job's prediction, must stay above 4 GiB (`memReserveKb`). This catches memory used by something the plan does not know.

A job that fails either waits with the new block kind `memory`, and `explain` says why, for example `waiting for memory on uu: 3.3 GiB predicted, 6.6 GiB of 8.0 GiB planned`. The test for this case uses a 10 GiB host, so its budget is 8 GiB and two jobs predicted at 3.3 GiB fit while a third waits with cores free.

## 6. Guards measured live: CPU pressure and free memory

A prediction is only as good as its history. A suite whose new code is more parallel than its last five runs will burst higher than its charge, and the scheduler needs to notice. The executor on each host now adds three figures to its 10-second load sample: `/proc/pressure/cpu`'s `some avg10`, and `MemTotal` and `MemAvailable` from `/proc/meminfo` (`usage.ts` `readHostSignals`).

CPU pressure pauses the overcommit on a host, with hysteresis so that it does not flap:

```ts
setSignals(name: string, s: Omit<HostSignals, 'at'>, now: number): void {
  …
  if (!h.paused && s.cpuSome >= o.pressureHigh) {
    h.paused = true;
    this.note(now, 'host', `${name}: CPU pressure ${pct(s.cpuSome)}, new jobs are charged their width until it is below ${pct(o.pressureLow)}`);
  } else if (h.paused && s.cpuSome <= o.pressureLow) {
    h.paused = false;
    …
  }
}
```

At 20 % a host is paused, and new jobs there are charged their width; at 10 % it resumes. **(updated 2026-12-09)** Since f1b1a5b, a paused host charges the larger of a job's width and its measured use (§4.1a), so a job measured above its width is not charged less on a paused host than on a calm one. Running jobs keep their charges: stopping them would waste work to fix a condition that new admissions alone will correct as jobs end. Pressure has one blind spot, and it is the one §3 accepted: PSI counts tasks waiting for a CPU, and a task running on a busy core's sibling is not waiting, only slower. The cost of SMT sharing does not show in PSI; it shows in run times, which the job database records (§14).

## 7. Where the figures come from

### 7.1 The 90th percentile of windows

The executor samples each job's process tree once a second: cumulative CPU time, resident memory, process count. `usage.ts` turns the samples into windows and the windows into one figure:

```ts
export function windowThreads(samples: readonly (readonly number[])[], windowMs = 10_000): number[] {
  const out: number[] = [];
  let i = 0;
  for (let k = 0; k < samples.length; k++) {
    const at = samples[k]![0]!;
    while (at - samples[i]![0]! > windowMs) i++;
    const span = at - samples[i]![0]!;
    if (span >= 0.9 * windowMs) out.push(Math.max(0, samples[k]![1]! - samples[i]![1]!) / span);
  }
  return out;
}
```

Each sample closes a window that starts at the earliest sample at most 10 s before it; the busy threads of the window are the CPU milliseconds it gained divided by its length. A window shorter than 9 s, the first seconds of a job, is left out. `p90Threads` sorts the windows and takes the value at 90 %, and returns nothing for a job with fewer than 5 windows: a job of a few seconds says nothing about bursts. The test feeds 61 one-second samples of a job that keeps 2 threads busy for 30 s and then 1: it yields 52 windows ranging from 1 to 2, and a 90th percentile of 2.

### 7.2 Schema 2

The figure is stored on the job's row in the database, `jobs.cpu_p90`, computed from the samples that arrive with the job's end. Three other columns record what the scheduler decided: `jobs.charge`, `jobs.mem_kb`, and on each host sample `charged`, `cpu_some`, `mem_avail_kb` and `mem_total_kb`. These are schema version 2. A version-1 file migrates when it opens: `openDb` adds every missing column from a list, and for a file that was version 1 it computes `cpu_p90` for each sampled job from its stored samples. The test builds a version-1 file by dropping the new columns from a fresh one and setting `user_version` to 1, reopens it, and checks that the columns are back and that a job whose samples gain 1.5 s of CPU per second has `cpu_p90` 1.5.

The migration is one-way. Older gate code refuses a file of a newer schema: it records nothing and the gate goes on. Before the deployment the version-1 file was copied on uu to `~/ctk-uu/gate-history/gate.v1-20261209.db`.

### 7.3 The model

`use.ts` keeps, per family, variant and host, the figures of the last five jobs of 30 s or more, and predicts the largest of them. The largest rather than the median, because a suite that once burst to 2 threads can do it again, and the cost of an underestimate (oversubscription) is higher than the cost of an overestimate (a slot left free). Five, because a suite whose code changes should be re-measured within a day's work.

```ts
get(family: string, variant: string, host: string): Use | undefined {
  const list = this.figures.get(key(family, variant, host));
  if (!list?.length) return undefined;
  const t = list.map(f => f.threads).filter((x): x is number => x !== null);
  const m = list.map(f => f.memKb).filter((x): x is number => x !== null);
  return { ...(t.length ? { threads: Math.max(...t) } : {}), ...(m.length ? { memKb: Math.max(...m) } : {}), n: list.length };
}
```

**(updated 2026-12-09)** Under CTK-041 the figures became per worker: `add` divides a job's threads and memory by the largest grant of workers it had (the new column `jobs.workers`, schema 3) or by its cores, `get` returns `workers: 1`, and `predict` multiplies by the workers it is asked about. For a fixed suite the two cancel, and the charge is what this section computes.

The driver (`remote.ts`) fills the model from the database once at the server's start, with a window function over `jobs`, and adds each ending job's figures as it ends. The scheduler sees only a function, `use(family, variant, host)`. It never reads the database: it stays a state machine that tests drive by hand, and a server started with `--no-db` charges every job its width.

The whole path is short enough to draw:

```mermaid
flowchart LR
  S["executor (hostd)<br/>samples each job's tree every 1 s<br/>PSI, MemAvailable every 10 s"] -->|usage, end| D["driver (remote.ts)"]
  D -->|rows| DB[("gate.db<br/>jobs.cpu_p90, peak_rss_kb")]
  DB -->|at start| M["UseModel<br/>last 5 jobs per family and host"]
  D -->|each end| M
  M -->|use(family, variant, host)| SC["scheduler<br/>predict: charge, memKb"]
  D -->|setSignals| SC
  SC -->|start| D
  D -->|start, cpus = every gate CPU| S
```

## 8. Placement: jobs float

Before CTK-040 the driver pinned each job to its own slots: `Cores.take(width)` chose the least-loaded slots, and `job.ts` ran the job under `taskset -c` with that CPU list. Once charges let the widths of running jobs add up to more than the host's slots, pinning works against the design. Two jobs pinned to the same two cores would burst onto the same siblings while other cores idled.

With overcommit on, the driver sends every job the host's whole gate CPU list (`h.cores.all`, on uu 0–11 and 16–27; the reserved timing group stays excluded as before). The Linux scheduler's load balancing prefers an idle core to a busy core's sibling, so a job's threads spread across the gate's cores. `Cores.take` still runs, and the slots it picks remain the job's lanes on the dashboard and its `held` column in the database, but they no longer restrict the job. bling is the exception: it is shared with other work whose CPUs the gate does not know, so its jobs stay on their own cores.

No change in `job.ts` was needed. The CPU list is the server's decision; `job.ts`, which runs from the tree under test, applies whatever it is sent.

**(updated 2026-12-09)** Under CTK-042, uu's gate cores are all 16, the two timing groups included, so `h.cores.all` is all 32 CPUs. A timing group is the gate's except while a timed run holds it, and the executor takes the groups whose timing lock is held out of a job's CPU list when the job starts (`withoutHeld(j.cpus, this.heldGroups())` in `hostd.ts`); `tools/uu/timed.sh` moves other work off a held group every 5 s. The sentence above about the reserved group being excluded describes the gate before CTK-042.

## 9. Quiet timing follows the measurement

### 9.1 What the first live run showed

A minute after the deployment, the branch's own `pr` gate (r1526) had nine jobs on uu. Then CTK-039's subagent started a timed benchmark run (j1539), and `explain r1526` read:

```text
r1526:
  corpus/torture engine=native @x64, 1517 items: queued 3.7 min, rank 3: memory-heavy: it waits while j1539 times on uu
  realworld/micropython engine=native @x64, 393 items: queued 3.7 min, rank 3: memory-heavy: it waits while j1539 times on uu
  realworld-rt/micropython engine=native @x64, 393 items: queued 3.7 min, rank 3: memory-heavy: it waits while j1539 times on uu
```

The three jobs had been running and were stopped when the timed job started, and `hosts` showed the timed job alone on uu at 0 cores. The user asked:

> so it's blocking everything but just using one core, why is that, and why is it expected?

It was not blocking everything: only the suites marked memory-heavy were held, and r1526's last three jobs happened to be exactly those. It was using one core because of how a timed job runs. The `bench/timed` family's command (`.gate.d/50-campaigns.ts`) first builds the benchmarks with `bench.ts build`, one at a time, on one gate core, which CTK-036 measured at about 6 minutes per run; only then does `tools/uu/timed.sh` take uu's timing lock and measure on CPU 15. The quiet rule held from the timed job's start to its end, so memory-heavy work was kept off uu during a build in which nothing was timed. "Expected" meant only that this was the rule as written. The rule's basis is thin: CTK-029's calibration ran the torture corpus beside timed kernels and found shifts within uu's own drift (at most 2.7 %), and the exclusion was kept anyway; CTK-037 measured its cost at 59 queue-minutes in two timed runs. Whether it is needed at all is CTK-036's recalibration (its D6). The change agreed for CTK-040 is narrower: keep the exclusion, but only while the timed job measures. The user's reply was "j1544 started actualy. yes." (j1544 being CTK-039's second timed run).

### 9.2 The lock marks the measurement

`timed.sh` takes `~/ctk-uu/.timing.lock` with `flock` after the build and holds it until it exits. After taking it, it waits at least 2 seconds for the reserved CPUs to go idle before it measures. The lock is therefore an exact marker of the measuring phase, with a short settling time built in.

The executor must observe the lock without touching it: `timed.sh` first tries `flock -n` and, if the lock is taken, prints a wait message and blocks, so even a momentary probe by the executor could disturb a run. It reads `/proc/locks` instead, where each line names a lock's type, holder and file:

```text
1: FLOCK  ADVISORY  WRITE 4242 08:02:777 0 EOF
1: -> FLOCK  ADVISORY  WRITE 4343 08:02:777 0 EOF
```

The first line is a holder (pid 4242) of the file with inode 777; the second, marked `->`, is a process waiting for it. `usage.ts` `lockHolder` matches the lock file's inode against `FLOCK` lines and ignores waiters. The executor of a host with `timing` checks every second and sends `{ev: 'timing', held}` on a change, and includes `timingLock` in every load sample in case a change event is lost.

**(updated 2026-12-09)** CTK-042 gave uu a second timing CPU, 11, with its own lock, `~/ctk-uu/.timing.11.lock`; CPU 15 keeps `~/ctk-uu/.timing.lock`. The executor now watches every timing CPU's lock and reports the host as measuring while any of them is held, so the phases below apply to the host as a whole.

### 9.3 Two phases

The scheduler records the reported state per host (`setMeasuring`) and keeps two maps for hosts with a running timed job: `quiet` when its lock is held or the executor does not report it, and `preparing` when the executor reports it free. The rules per phase:

| phase of the host's timed job | what the quiet rule does |
|---|---|
| building (lock reported free) | preemptible work runs as usual, memory-heavy included; memory-heavy work that is **not** preemptible waits, since it could not be stopped when the measurement begins |
| measuring (lock held), or an executor that does not report the lock | the old rule: at most `quietCores` of other work, no memory-heavy job starts, and `quietDown` stops running preemptible memory-heavy work and preemptible work above the cap |
| waiting to start | the timed job waits only for what could not be stopped later: non-preemptible memory-heavy jobs and non-preemptible work above the cap |

```mermaid
stateDiagram-v2
  [*] --> Waiting: timing request
  Waiting --> Building: no non-preemptible memory-heavy job on uu
  Building --> Measuring: timed.sh takes the lock (executor reports held)
  Measuring --> [*]: timed.sh exits, job ends
  note right of Building
    preemptible memory-heavy work runs
    non-preemptible memory-heavy work waits
  end note
  note right of Measuring
    memory-heavy work stopped and held
    other work up to quietCores
  end note
```

The guarantee the old rule gave is kept: no memory-heavy job runs beside a measurement, because any memory-heavy job allowed to start during the build is one the scheduler can stop when the lock is taken. What changes is that preemptible memory-heavy work, a `pr`'s torture or MicroPython job, uses the build phase. When it is stopped at the measurement's start, its finished items are kept and a new job continues the rest after the timed run, as with any preemption.

## 10. What users see

`hosts` now shows what the running jobs are charged, the host's CPU pressure and free memory, and whether the overcommit is paused or a timed run measures. The first live view, from the deployment:

```text
uu (x64): up, executor connected; may use 12 of 12 cores, 9.53 charged; load 2.63 0.68 0.87 of 32 CPUs, sampled 3 s ago; CPU pressure 8 %; 56.9 of 62.7 GiB free; 12 cores beside a timed run
  j1535 realworld-rt/micropython engine=native @x64, 393 items, 2 cores (charged 1.01, as measured), 9 s, for overcommit
  j1532 realworld/micropython engine=native @x64, 393 items, 2 cores (charged 0.98, as measured), 9 s, for overcommit
  j1536 realworld-rt/xz engine=native @x64, 16 items, 2 cores (charged 1.07, as measured), 9 s, for overcommit
  j1530 corpus/torture engine=native @x64, 1644 items, 4 cores (charged 1.24, as measured), 9 s, for overcommit
  j1537 gb/image-check @x64, 1 items, 1 cores (charged 0.77, as measured), 9 s, for overcommit
  j1533 realworld/xz engine=native @x64, 16 items, 2 cores (charged 1.07, as measured), 9 s, for overcommit
  j1529 corpus/c-testsuite engine=native @x64, 220 items, 2 cores (charged 0.89, as measured), 9 s, for overcommit
  j1527 test/tools/gate @x64, 1 items, 2 cores (charged 1.54, as measured), 9 s, for overcommit
  j1534 realworld-rt/lua engine=native @x64, 30 items, 2 cores (charged 0.96, as measured), 9 s, for overcommit
```

A waiting job's reason names its charge when it is a measured one (`waiting for 0.94 cores on uu (charged 0.94 of 2, as measured)`; **(updated 2026-12-09)** since f1b1a5b `(charged 0.94, given 2, as measured)`), or the memory it waits for, or the build it waits behind. The dashboard's job data carries the charge. CTK-037's hourly utilisation report, `db report`'s "Slots given against CPUs busy", gains columns for the cores charged and the average CPU pressure, so given, charged and used can be read side by side. The scheduler's rules are documented in `tools/gate/docs/scheduler.md`, the user guide's §7.2 and §7.5, and the new columns in `docs/db.md`.

## 11. Alternatives considered

- **One slot for single-threaded suites, by configuration.** This was the first proposal after CTK-037's numbers. It was rejected because a suite's `jobs:` is both its width and its runner's `--jobs`: halving it halves the runner's parallelism, and the measurements show two-worker suites do reach two threads. It is also a static guess per suite, while charges follow the measurement and change when the code does.
- **Charge the mean.** Rejected for the bursts (§3). Twelve slots of jobs charged 0.65 slot would run 18 jobs whose bursts want 36 threads of 24, and pressure would pause the host constantly.
- **Charge in physical cores**, a busy thread costing a whole slot even on uu. This is correct for each job's speed and gains almost nothing, because the bursts fill the width. The capacity is in the second hardware thread.
- **Per-job cgroups with memory limits.** uu delegates the memory and pids controllers to the user (`systemd-run --user --scope` works, and a scope has `memory.peak`, `memory.high`, `cpu.stat` and `cgroup.kill`), but not the CPU controller. A scope per job would give exact accounting, without the double-counted shared pages of the RSS sums, and a way to throttle a job that outgrows its prediction. It was deferred: a limit turns a misprediction into a slow or killed test, a correctness risk for a gate, and the predictions are new. The accounting half is the natural next step once these figures have been compared with `memory.peak`.
- **CPU weights for urgent jobs.** These need the CPU controller, which is not delegated, and `nice` is weak with autogroup on (it is, on uu). They are not needed while charges keep pressure low.
- **Detecting the measuring phase by a line in the job's output, or a marker file written by `timed.sh`.** Either would need the tree's code to cooperate, so a tree from before the change would not report its phase. The lock is already taken by every `timed.sh` since CTK-029, and reading `/proc/locks` lives entirely in the deployed executor.

## 12. Tests

`test/overcommit.test.ts` holds the twelve new tests. The scheduler tests drive `Scheduler` with a hand-cranked clock (`test/sched-helpers.ts`) on a 4-core host with 2 threads per core:

1. Charges: two jobs fill the host without a model; with every family measured at 1.7 threads, four run at 0.94 each and the fifth waits with the measured reason; an unknown family is charged its width; the charge is clamped to the width and to 0.25. **(updated 2026-12-09)** Since f1b1a5b: a family measured at 5.2 threads is charged 2.86, above its width of 2; one measured at 80 threads is charged 4, the host's cores; one at 0.01 threads 0.25.
2. CPU pressure: at 25 % the host is paused and jobs are charged their width; 15 % keeps it paused; 5 % resumes it; running jobs keep their charges. **(updated 2026-12-09)** Paused at 50 %, a family measured at 5.2 threads is still charged 2.86, not its width.
3. A timed run on the host: other jobs are charged their width.
4. Memory: the plan admits two jobs of 3.3 GiB into an 8 GiB budget and holds the third with cores free; 6 GiB free holds a job predicted at 3.3 GiB with 4 GiB kept; an unmeasured job is predicted the budget per core times its width.
5. Overcommit off in the policy: widths.
6. The windowed percentile, PSI and meminfo parsing.
7. The model: the largest of the last five, from ends and from a database, with jobs under 30 s left out.
8. The version-1 migration and its backfill.
9. A `Remote` end to end with a fake executor: the model read from a seeded database at start, every job sent every gate CPU, three jobs charged 0.55 on a 2-core host, an end of 60 s at 2 threads raising the family's figure, a load sample with 30 % pressure pausing the host and reaching the database.
10. The two timing phases: a `pr`'s memory-heavy job runs during the build and is stopped when the lock is taken; a `checkpoint`'s waits through both.
11. The timed job's start: it does not wait for preemptible memory-heavy work, it waits for non-preemptible work, and without a reported lock the old whole-job rule holds.
12. The lock reader against `/proc/locks` text and against a real `flock -x FILE sleep 30`.

The existing 125 scheduler, scenario, driver and database tests passed unchanged after the first commit, which is the evidence that a host without a model behaves as before. Tests 10 and 11 were checked to fail with `setMeasuring` made a no-op. The gate's whole suite passes: 237 tests after the overcommit commit, 240 after quiet timing by phase. **(updated 2026-12-09)** Still 240 after f1b1a5b, whose changes are new assertions in tests 1 and 2; 256 of 256 on PR #42's final tree, with CTK-041's and CTK-042's tests.

One mistake on the way is worth recording. The loop that stops memory-heavy work when the lock is taken first read the `quiet` map as job to host; it maps host to job. Three scenario tests failed with `Error: no host j54 (uu, bling)` until the destructuring was turned around.

## 13. Deployment and the first live minutes

The server was redeployed from `ctk-040/overcommit` at 23:11:12 UTC after `hosts` showed nothing running, with the version-1 database copied first. Its log:

```text
2026-12-08T23:11:11.613Z db: recording into /home/manuel/ctk-uu/gated/state/gate.db (1 ms to begin)
2026-12-08T23:11:11.614Z db: measured use of 23 families on their hosts (1 ms)
```

Twenty-three family-and-host pairs had measurements: the jobs of 30 s or more that CTK-037's live recording had seen in its first hour. The branch's `pr` gate followed. In the minute shown in §10, uu ran nine jobs that declare 19 slots, charged 9.53 of 12, with CPU pressure at 8 % and 56.9 of 62.7 GiB free; the old rule would have run at most six two-slot jobs. Averaged over the two minutes from 23:13, the host samples show 9.3 of the gate's 24 threads busy, against 6.6–6.9 in CTK-037's windows with 10 slots given. Then CTK-039's timed runs started, and the rest of r1526 waited behind them (§9.1); the quiet timing by phase was written, tested and committed during that wait and is not deployed yet (**updated 2026-12-09:** it was deployed at 23:31:33 UTC; see the table at the end of this section). r1526 ended PASS after 16:00 (5,957 items, 2,745 run, 3,212 already proven), against 14:04 for the same 2,745 items in CTK-037's r1502 with no timed run in its way.

These are minutes of data, not a result. They show the mechanism working as designed: charges taken from the measurements, pressure well under the pause mark, memory far from the budget.

**(updated 2026-12-09) What was deployed after.** The CTK-040 diary (§3) and the CTK-042 diary record the rest:

| UTC | what ran on the live server |
|---|---|
| 2026-12-08 23:31:33 | quiet timing by phase (pid 1605587, gate code `0d7839af49f6`), after another agent's `test` r1564 ended; `db: measured use of 26 families on their hosts (2 ms)`. The `pr` r1583 was submitted on that tree and later cancelled, since f1b1a5b made its tree stale |
| 2026-12-09 01:38 | CTK-041's code (gate code `cd2e0a858c86`), which includes f1b1a5b: from here a charge may exceed the width; the database migrated to schema 3 and the measured use of 41 families loaded |
| 01:51 | CTK-042's first version: two timing groups reserved, uu's gate at 8 cores |
| 02:24 | CTK-042's final version (83b96dc): 16 cores, less 4 for each timed run while it runs |
| later | 40407a8, with PR #36's review fix; r1939 then ran on the final tree without a redeploy, since `main`'s merge changed no gate code |

The `pr` gates of the combined branch passed three times: r1714 (26:13, 5,989 items) on the fixed reservation, r1884 (18:45, 5,989 items, 765 already proven) on 40407a8, and r1939 (27:36, 5,991 items, all run) on the final tree. The new report covers them: [[PROJECT REPORT - compiler-toolkit - gated's Elastic Jobs and Two Timing CPUs - Workers Granted From Capacity Nobody Waits For, Batches That Wind Down, and an L3 Group Held Only While Its Run Runs - A Technical Deep Dive]].

## 14. What is left

- ~~**The final gate.** r1526 passed on the overcommit commit; quiet timing by phase came after it, so the branch needs its `pr` on the final tree, and the server its redeployment, before the pull request opens.~~ **(updated 2026-12-09) Settled.** Quiet timing by phase was deployed at 23:31:33 UTC, and f1b1a5b at 01:38 UTC with CTK-041. The final `pr` gate ran on PR #42's final tree: `PASS  pr ctk-042/two-timing-cpus (r1939) on tree 1c671223dbd61c75 after 27:36: 5991 items, 5991 run, 0 shared, 0 already proven`. PR #42 is open.
- **The measurement the design asks for.** Over a day of ordinary work, the database can compare before and after for the same families: jobs running at once on uu; slots charged against threads busy; CPU pressure over time; each family's run time, which is where the cost of SMT sharing appears; and each request's wait and total time. A family whose run time grows more than its requests' waits shrink is a finding to explain.
- **Memory waits can be overtaken.** The backfill reservation protects a job waiting for cores, not one waiting for memory, so a stream of small jobs could keep a large one waiting. With a 50 GiB budget and real-world jobs of about 3 GiB this has not been seen.
- **Per-job cgroups for accounting** (§11), and comparing their `memory.peak` with the RSS sums.
- **CTK-036's recalibration of the memory-heavy rule.** Each timed job records the jobs beside it at its start and end, so the database can now compare timings with and without memory-heavy neighbours, and either drop the rule or keep it with numbers.
- **The build inside the timed job.** CTK-036's design moves it out of the timed job and makes it parallel; until then the build phase is at least no longer quiet.
- **(updated 2026-12-09) Still open after PR #42.** The before-and-after measurement above has not been made on the 16-core configuration; per-job cgroups are still deferred; and CTK-041's elastic grants were not made at all in a busy `pr` gate (r1714), which the CTK-041/042 report discusses.

## Sources

- Ticket `ttmp/2026/12/08/CTK-040--overcommit-in-the-gate-admit-jobs-by-their-measured-cpu-and-memory-not-their-declared-cores/` on `ctk-040/overcommit`: `design-doc/01-overcommit-design-and-implementation-guide.md` (§1–7, §3.6 quiet timing), `log/01-diary.md`.
- Commits on `ctk-040/overcommit` after CTK-037's branch: 0d097b1 and 2d4a9c2 (design), af32476 (overcommit), ae4819d (design §3.6), b32cfa0 (quiet timing by phase).
- **(updated 2026-12-09)** f1b1a5b (a charge above the width; docs); PR #42 (`gh pr view 42 --repo go-go-golems/compiler-toolkit`), branch `ctk-042/two-timing-cpus` at 2d7ae1e in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/elastic`; the CTK-040 diary §3, the CTK-041 diary §1–2 and the CTK-042 diary §2–7 under `ttmp/2026/12/08/`.
- Code: `tools/gate/src/scheduler.ts` (`predict`, `setSignals`, `setMeasuring`, `memoryShort`, `quietDown`, `busy`/`declared`), `src/use.ts`, `src/usage.ts` (`windowThreads`, `p90Threads`, `parsePressure`, `parseMeminfo`, `lockHolder`, `readLockHolder`), `src/hostd.ts` (`watchLock`, the load sample), `src/remote.ts`, `src/db.ts` (schema 2), `src/policy.ts`, `src/deploy.ts`; `tools/uu/timed.sh`; `.gate.d/50-campaigns.ts`, `.gate.d/90-events.ts`.
- CTK-037's design doc §9.6 and `scripts/02-utilization.py` for the utilisation numbers; CTK-036's design doc §8.1 for the timed job's build phase; `.gate.d/01-hosts.ts` for CTK-029's calibration note.
