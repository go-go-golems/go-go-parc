---
title: "gated's elastic jobs and two timing CPUs: workers granted from capacity nobody waits for, batches that wind down, and an L3 group held only while its run runs"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-042/two-timing-cpus
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/42
tickets: [CTK-041, CTK-042, CTK-040, CTK-037, CTK-036]
tags: [compiler-toolkit, testing, scheduling, ci, tooling, timing, benchmarks, linux, project-report]
status: open
---

# gated's elastic jobs and two timing CPUs

Pull request #42 (`ctk-042/two-timing-cpus`) changes how gated, the test gate's server, uses uu. It carries three tickets. CTK-040, described in its own report, makes a job count what its suite was measured to use rather than the cores it declares. This report covers the other two. **CTK-041** lets a suite declare a range of workers: a job starts with its least, takes more when its host has capacity that no waiting job could use, and gives them back when work arrives. **CTK-042** gives uu two timing CPUs, 15 and 11, each in an L3 cache group of its own, so two timed benchmark runs measure at once; each group is taken from the gate only while its timed run runs, and the timed family's timeout goes from 20 to 60 minutes. The three tickets travel in one pull request because each needed its gate code deployed on the live server before its own `pr` gate could run against it.

The report builds the vocabulary first, then follows each ticket from the request that started it, through the design and the code, to what the live server and the job database showed. Every number is from the tickets' diaries and design documents on the branch, the pull request's body, or the code; times are UTC, and most of the work happened in the evening of 2026-12-08 local time, which is the early hours of 2026-12-09 UTC.

**Headline numbers:**

| | |
|---|---|
| pull request | #42, open; head 2d7ae1e; 75 files, +3,446 −212 against `main` (35 files in `tools/gate`, +1,821 −123), CTK-040 included |
| elastic suites | torture corpus 2–12 workers in batches of 100; c-testsuite 2–8 in batches of 40; libc-test 1–4 in batches of 30; the `npm test` suites up to 8, fixed at their start |
| batched torture on the laptop | 300 programs: 40.44 s in one process, 24.99 s in three batches of 100; 292 pass and 8 fail either way |
| `node --test` before `CTK_TEST_JOBS` | up to 23 test files at once on uu (jobs floating over 24 CPUs); one at a time on bling (pinned to 2 CPUs) |
| elastic jobs in a busy gate (r1714) | no job grew beyond its least; the torture corpus took 205 s at 2 workers, against a mean of 128 s at 4 cores before |
| the timed family's timeout | 20 → 60 minutes; 20 had killed four full runs once each (r1379, r1454, r1661, r1672) |
| uu's gate cores | 12 before; 8 under the first, fixed reservation (01:51–02:24 UTC); since 02:24 UTC, 16 with no timed run, 12 beside one, 8 beside two |
| two timed runs at once (r1710, r1712) | CPUs 15 and 11; the same build measured fib at 676 and 693 ms, sieve at 268 and 269 ms |
| the hold, checked live (r1805) | `may use 12 of 16 cores (timed runs hold 4)` during the run, 16 of 16 after; CPU 15's group at most 0.7 % busy beside about 6 cores of other work |
| tests | `elastic.test.ts` 7, `timing.test.ts` 7, a batched job end to end in `remote.test.ts`; the gate's suite 256 of 256 on the final tree |
| `pr` gates | r1714 PASS after 26:13 (5,989 items); r1884 PASS after 18:45 (5,989 items, 765 already proven); r1939 PASS after 27:36 on the code's final tree (5,991 items, all run); r2096 PASS after 12:41 after a one-line doc fix (5,991 items, 3,902 already proven) |

> [!summary]
> - **A job may have a range of workers.** A suite declares its least (`jobs:`) and its most (`upTo:`). Extra workers are granted only from capacity that no ready job of the host's architecture could use, on a host that is neither under CPU pressure nor quiet for a timed run, and within the memory plan.
> - **Batched suites grow and shrink while they run.** With `batch:`, a job's items run in several processes of the same runner, each on a subset named by `GATED_ITEMS`. The executor writes the job's grant into a file; `batches.ts` starts no new batch beyond it, and after 60 s over it stops the youngest batch and puts that batch's unreported items back in the queue. The scheduler takes extra workers back before it preempts anything.
> - **A busy gate grants nothing extra.** In r1714 every elastic job ran at its least, because x64 work was queued for the whole gate. The torture corpus's least had been lowered from 4 cores to 2, so it took 205 s instead of a mean of 128 s. Elastic jobs gain on an idle machine and lose on a busy one.
> - **Two timing CPUs, each in its own L3 group.** `tools/uu/timed.sh` takes the first CPU whose lock is free; CPU 15 keeps the old lock file, so a tree's older script never measures beside a new one on the same CPU.
> - **A group is held only while its timed run runs.** Each running timed job takes 4 cores off uu's capacity (16, 12, 8). The executor starts new jobs outside the groups whose lock is held, and `timed.sh` moves other work off them every 5 s.

The CTK-040 report explains charges, memory planning, CPU pressure and quiet timing by phase, all of which this report uses: [[PROJECT REPORT - compiler-toolkit - gated Overcommit - Jobs Charged Their Measured Bursts, Memory Planned, and Quiet Timing That Follows the Measurement - A Technical Deep Dive]]. The figures measured on uu come from CTK-037's job database: [[PROJECT REPORT - compiler-toolkit - gated's Job Database - Every Job's CPU and Memory in SQLite, and Jobs That Use a Third of the Threads They Are Given - A Technical Deep Dive]]. The 20-minute timeout's effect on one agent's timed runs is described in [[PROJECT REPORT - compiler-toolkit - No Exception Poll Where None Can Be Pending - Imports That Cannot Throw, Checked at Link Time, and ours Back to 0.998 of Pre-EH Main - A Technical Deep Dive]] (§9.2 there).

## 1. The vocabulary

Both tickets add terms to a scheduler that already has many. They are defined here in the order the later sections need them.

**The machine.** uu is an AMD Ryzen 9 3950X with 16 cores and 2 hardware threads per core, 32 CPUs as Linux numbers them. CPU *n* and CPU *n*+16 are the two **hardware threads** (SMT siblings) of core *n*. The chip has four **L3 groups** of four cores; the cores of a group share a 16 MB L3 cache. Group 3, for example, is cores 12–15, which are CPUs 12–15 and 28–31.

**Gate work.** A **suite** is a test runner the gate knows; its **items** are the tests it can run one by one (the torture corpus has 1,644 programs). A **family** is the scheduler's name for one suite's work on one architecture (`corpus/torture`). A **job** runs some items of one family on one **host** (uu, bling, or the laptop). A **request** (`pr`, `test`, `checkpoint`, `timing`, …) is what an agent submits; it creates jobs.

**What a job counts.** A host has a number of **cores** the gate may use, its capacity. A job's **width** is the cores it is given, from its suite's `jobs:`; its **charge**, since CTK-040, is the cores it counts against the capacity: 1.1 × the threads its family was measured to keep busy at its bursts, divided by the host's threads per core. The **headroom** is a sixth of a large host's cores, kept free for short `test` work. A host's **spare capacity** is its capacity, less the charges of its running jobs, less the headroom.

**Elastic jobs (CTK-041).**

- A **worker** is a unit of a job's parallelism. For a batched suite it is one runner process; otherwise it is one unit of the runner's own parallelism, passed as `{jobs}` in its command line (`--jobs {jobs}`).
- A suite's **range** is its least, `jobs:`, always granted, and its most, `upTo:`. A suite without `upTo` is fixed, as before.
- A job's **grant** is the number of workers it has now, within its range. The workers above the least are its **extras**, and only extras are ever taken back.
- A **batch** is a subset of a job's items run by one runner process, with `GATED_ITEMS` naming them and a work directory of its own. A suite opts into batches with `batch:`, the most items one process takes.
- The **allowance file** is `DIR/workers` in the job's directory on the host. It holds the grant; the executor rewrites it when the scheduler changes the grant, and the job's harness reads it.

**Timing (CTK-042).**

- A **timed run** is a job of the `bench/timed` family, created by a `timing` request (`tools/bench/uu.sh LABEL …`). It first builds the benchmarks, then runs `tools/uu/timed.sh`, which measures them pinned to one **timing CPU** while the rest of that CPU's L3 group stays idle.
- The **timing lock** is a file that `timed.sh` takes with `flock` after the build and holds until it exits. The executor reads `/proc/locks` to see it, so the lock marks exactly the measuring phase. Since CTK-042 there is one lock per timing CPU.
- The **`timing` resource** is the scheduler's count of timed runs a host may hold at once; on uu it now has two units.
- A **hold** is the number of cores a running timed job takes off its host's capacity: `timing.holds`, 4 on uu, one L3 group.
- The **quiet rule** (CTK-029, refined by CTK-040) limits other work on a host while a timed run measures: at most `quietCores` cores of other work, no job of a `memoryHeavy` suite, and preemptible work above the cap stopped. **Preemptible** jobs are those the scheduler may stop for more urgent work; jobs of `pr`, `integrate`, `sweep` and `campaign` requests are, those of `test` and `checkpoint` are not.

# Part I — Elastic jobs (CTK-041)

## 2. The request, and what the database showed

CTK-040's overcommit was live, and its quiet timing by phase had just been deployed, when the user looked at another agent's `test` request, r1564, and wrote:

> so r1564 also just seems to use one core, is that expected / is that something the requester could update, and also, can we have jobs that say "hey, i want 2, but if you have more free, i can start some more process" and then depending on we can kill those when we again need more, or somehow wind them down / let them run out (with a timeout or so), so that we can benefit from an empty machine when we have access

The first half of the question had an answer in the job database. r1564's jobs measured:

- `test/apps/js` on uu: 1.86 threads on average, a 90th percentile of 2.9;
- `test/apps/js` on bling: 1.08, a 90th percentile of 1.16;
- `test/tools/gate` on uu: 2.17, a 90th percentile of 5.2.

`node --test` runs `os.availableParallelism() - 1` test files at once, and that number follows the process's CPU affinity: `taskset -c 0,1 node -e …availableParallelism()` prints 2. On bling, where a job is pinned to its 2 cores, that is one test file at a time. On uu, where CTK-040 lets jobs float over all 24 of the gate's CPUs, it is up to 23. The same suite therefore ran one file at a time on one host and nearly two dozen on the other. It also exposed a flaw in CTK-040: the charge was clamped to the width, so `test/tools/gate`, measured at 2.9 cores, was charged 2. That flaw was fixed in CTK-040 (commit f1b1a5b, the CTK-040 report's update). The suites' side of it, taking their parallelism from `{jobs}`, became part of CTK-041 (§7).

The second half, a job that takes more when the machine is empty, is CTK-041. The user's reply to the proposal was "yes. and make sure the docs and user guide and all that are up to date". The job database supported the idea in three ways (CTK-041 design §1):

- **uu is often idle.** CTK-037's analysis counts long stretches with no gate job at all, and stretches where a lone `pr` runs its last jobs on 2 of 12 cores.
- **The long jobs have a serial phase inside the runner.** The torture corpus (`apps/c/corpus/gcc-torture.ts`, 1,644 items) compiles every program in `compileAll`, a synchronous loop on the runner's main thread, and only then runs them `--jobs` at a time. Given 4 cores it averaged 1.75 threads. `realworld/zstd` spends 94 % of its 12 minutes outside its items, building the program on about one thread.
- **Coarse suites size themselves from the CPUs they see,** as r1564 showed.

## 3. Why the elasticity lives in the job contract

The first proposal was a worker pool inside each runner that rereads an allowance before each item. Reading the runners changed that. `gcc-torture.ts` compiles all programs before it runs any (`corpus.ts:138`, a synchronous `map`), so a pool that grows would widen only the run phase and leave the compile phase on one thread. The corpus runners and `realworld.ts` also cap their workers at 4 (`Math.min(4, …)`), with no stated reason.

The design instead uses a property every item runner already has. The gate's **job contract** (user guide §3.1) says that a runner runs exactly the items named in the file `GATED_ITEMS` and appends one JSON line per finished item to `GATED_RESULTS`. If that holds, then several processes of the same runner, each on a different subset of the items, produce the same lines as one process on all of them. The gate can therefore parallelise a job by starting more runner processes, without changing the runner. Each process compiles only its own programs, so the compile phase becomes parallel as well. A process can be left to finish when the grant falls (nothing is lost), or stopped and its unreported items run again later (nothing is reported twice, because only reported items are removed from the queue).

Not every runner can be run that way, and not every runner gains from it, so the design has two kinds of elastic suite:

| | sized at start | resized while running |
|---|---|---|
| declared | `upTo` | `upTo` and `batch: N` |
| for | any runner that takes `{jobs}` (`--jobs {jobs}`, `--test-concurrency={jobs}`), coarse ones included | item runners whose processes can run side by side, each in its own work directory |
| `{jobs}` | the grant at start | 1: one runner process is one worker; the parallelism is the number of batches running |
| grows | no | yes: the harness starts more batches when the allowance rises |
| shrinks | no: its extras end with it | yes: no new batch beyond the allowance; after 60 s over it, the youngest batch is stopped and its unreported items go back into the queue |

A sized-at-start job holds its extras until it ends, and they are part of its charge, so a job that arrives later may wait behind them. A batched job gives them back as its running batches finish, and the harness stops a batch that stays over the allowance for 60 s. The scheduler treats the two differently for that reason (§4.3).

## 4. The scheduler's side

### 4.1 When extras may be granted

Extras come only from capacity that nothing else could use now. `Scheduler.extrasAllowed` states the conditions:

```ts
/** whether a job may be granted workers beyond its least on a host now: overcommit on, the host neither paused nor
 * quiet for a timed run (or building for one), and no other job of its architecture queued and ready (CTK-041 §4.1) */
private extrasAllowed(j: Job, h: HostState): boolean {
  if (!this.policy.overcommit.enabled || h.paused || this.quiet.has(h.spec.name) || this.preparing.has(h.spec.name)) return false;
  for (const x of this.jobs.values()) if (x !== j && x.state === 'queued' && x.arch === h.spec.arch && this.depsReady(x)) return false;
  return true;
}
```

In words, a job may get extras on a host only when all of these hold:

- Overcommit is on. Extras are charged by measurement, so a policy without measurement grants none.
- The host is not paused by CPU pressure (CTK-040: above 20 % of `/proc/pressure/cpu`'s `some avg10`, until it falls to 10 %).
- The host is not quiet for a timed run that measures, nor preparing for one that builds.
- No other job of the host's architecture is queued with its dependencies done. Anything queued gets the capacity first.
- At a job's start, in addition, no backfill reservation is on that host, and the memory plan has room for the extras.

The fourth condition is the one that matters most in practice. It means that extras are a way to use an idle machine, never a way to take capacity from another request; §9 shows its consequence in a busy gate.

### 4.2 Charges per worker

CTK-040 charges a job its family's measured threads at its bursts. An elastic job's use grows with its workers, so a figure that mixes grants would be meaningless. CTK-041 keeps the model's figures per worker. When a job ends, its 90th-percentile threads and its peak memory are divided by the largest grant it had (`workersMost`, stored in the new column `jobs.workers`, schema 3), or by its cores for a fixed suite (`use.ts`):

```ts
add(family: string, variant: string, host: string, at: number, threads: number | null | undefined, memKb: number | null | undefined, workers = 1): void {
  …
  const w = Math.max(1, workers);
  list.push({ at, threads: threads == null ? null : threads / w, memKb: memKb == null ? null : Math.round(memKb / w) });
```

`Scheduler.predict` multiplies back by the number of workers it is asked about:

```ts
// the model's figures are for `u.workers` workers (per worker, CTK-041 design §4.2), or for the job's cores
const n = Math.max(1, workers) / Math.max(1, u?.workers ?? j.cores);
const m = u?.threads !== undefined ? Math.min(h.spec.cores, Math.max(o.minCharge, Math.round(((o.margin * u.threads * n) / (h.spec.threadsPerCore ?? 1)) * 100) / 100)) : undefined;
```

A fixed suite's workers are its cores, so dividing and multiplying by the same number leaves CTK-040's charge unchanged. The test checks exactly that: a 2-core family measured at 1.7 threads is still charged 0.94 core (1.1 × 1.7 / 2) after passing through the per-worker model.

### 4.3 A grant at a job's start

When `tryStart` finds that a job's least fits on a host, it tries one more worker at a time, up to `upTo`, while the charge and the memory plan still fit and `extrasAllowed` holds:

```ts
// elastic (CTK-041 design §4.3): its least fits; extras from what is spare, if nobody else waits
let workers = j.cores;
let grown = { width, charge, memKb };
if (!this.policy.slots && j.upTo && j.upTo > j.cores && reserved.get(j.arch)?.host !== h.spec.name && this.extrasAllowed(j, h))
  for (let w = j.cores + 1; w <= j.upTo; w++) {
    const ww = Math.min(w, capH);
    const p = this.predict(j, h, ww, w);
    // a job sized only at its start holds its extras until it ends: it gets them only when its family was
    // measured, and at most half of what is spare beside its least, so that work arriving later finds room; a
    // batched one gives them back when work waits, and may take all of it (CTK-041 design §4.3)
    const startOnly = !j.batch;
    if (startOnly && (!p.measured || p.charge - charge > (free - keep - charge) / 2)) break;
    if (free - keep < p.charge || this.memoryShort(j, h, p.memKb)) break;
    workers = w;
    grown = { width: ww, charge: p.charge, memKb: p.memKb };
  }
```

The rule for sized-at-start jobs was not in the first design. While building it, the design's line that "a later arrival is still admitted beside it" turned out to be wrong: a job sized at start keeps its extras and their charge until it ends. The rule became "only when its family was measured, and only up to half of what is spare beside its least", and the design document was corrected after the code (CTK-041 diary §2).

The first scheduler test walks through the arithmetic on a small host with uu's shape, 4 cores of 2 hardware threads, and a model that says one worker bursts to 1 thread.

1. One worker is charged 1.1 × 1 / 2 = 0.55 core. The job's least, 2 workers, is charged 1.1 cores.
2. Alone on the host, the spare capacity beside the least is 4 − 1.1 = 2.9 cores. A sized-at-start job may add at most half of it, 1.45 cores.
3. A third worker adds 0.55 (total extras 0.55), a fourth adds another (1.1). A fifth would make the extras 1.65, above 1.45, so the loop stops.
4. The job starts with 4 workers, charged 2.2 cores, given 4 cores.

The same test checks three more cases. With two other jobs ready on the host, the job gets its least, 2 workers. A family never measured, sized at start, gets its least as well, since its extras could be charged only by its width and could not be taken back. A family never measured but batched gets all 6 workers it asks for and is charged its width, the whole host: unmeasured work is charged as before, and a batched job can give the extras back.

### 4.4 Growing and shrinking a batched job

A batched job's grant also changes while it runs. After each scheduling pass has tried the queue, a new `resize` pass looks at each host's running batched jobs, and the pass order is fixed: queue, then resize, then preemption.

```ts
for (const { j } of queue) this.tryStart(j, now, reserved);
// elastic jobs that run in batches grow into what nobody waits for, and give extras back when work waits; what they
// gave back is admitted in the same pass (CTK-041 design §4.3)
if (this.resize(now)) for (const { j } of queue) if (j.state === 'queued') this.tryStart(j, now, reserved);
if (this.policy.preempt.enabled) this.preempt(now);
```

`resize` does one of three things on each host:

```ts
private resize(now: number): boolean {
  let shrunk = false;
  for (const h of this.hosts.values()) {
    if (h.state !== 'up') continue;
    const elastic = h.running.map(id => this.jobs.get(id)!).filter(x => x.state === 'running' && x.batch && x.upTo && x.upTo > x.cores);
    if (!elastic.length) continue;
    const extras = (x: Job) => (x.workers ?? x.cores) - x.cores;
    const name = h.spec.name;
    if (!this.policy.overcommit.enabled || h.paused || this.quiet.has(name) || this.preparing.has(name)) {
      for (const x of elastic)
        if (extras(x) > 0) {
          this.regrant(x, h, x.cores);
          this.note(now, 'job', `${x.id} back to ${x.cores} workers: ${h.paused ? 'CPU pressure' : 'a timed run'} on ${name}`);
        }
      continue;
    }
    const waiting = [...this.jobs.values()].filter(x => x.state === 'queued' && x.arch === h.spec.arch && this.depsReady(x) && x.needs.every(n => this.has(h, n)));
    const blocked = waiting.filter(x => x.blockKind === 'cores' || x.blockKind === 'memory');
    if (blocked.length) {
      // the first that waits for this host's cores or memory gets them back from the extras, most extras first: one
      // worker at a time, until it fits by both
      …
      continue;
    }
    if (waiting.length) continue;
    // nobody waits for this host: one more worker at a time, to the job with the least of its range
    for (;;) {
      const x = elastic.filter(e => (e.workers ?? e.cores) < e.upTo!).sort((a, b) => extras(a) / (a.upTo! - a.cores) - extras(b) / (b.upTo! - b.cores))[0];
      if (!x) break;
      const n = (x.workers ?? x.cores) + 1;
      const p = this.predict(x, h, Math.min(n, this.cap(h)), n);
      const room = this.cap(h) - (this.busy(h) - this.chargeOf(x, h)) - this.headroom(h, x, p.charge, now);
      if (p.charge > room || this.memoryShortGrowing(x, h, p.memKb)) break;
      this.regrant(x, h, n);
    }
  }
  return shrunk;
}
```

The three cases, in the order the code checks them:

| the host | what `resize` does |
|---|---|
| paused by CPU pressure, quiet for a timed run, or preparing for one | every batched job goes back to its least |
| a job waits there for cores or memory | extras are taken back one worker at a time, from the job with the most extras first, until the waiting job fits by both cores and memory; the queue is tried again in the same pass, before preemption |
| nobody waits | the batched job with the smallest share of its range gets one more worker, repeatedly, while its charge and memory fit |

The capacity given back counts as free at once, though the batches above the new allowance are still running. CPU is compressible: the batches above the new allowance finish, or are stopped one at a time, each after 60 s over the allowance (§5), and until then the host runs above its charges. Memory was the case that needed care. The first shrink counted only cores, and a scheduler test with no measured memory then left the late job waiting for memory: without a measurement, the plan books a job's share of the memory budget by its width, so the grown job held all of it. The shrink now takes workers back until the waiting job fits by cores and by memory (CTK-041 diary §2).

Every change of a grant is an action, `{type: 'resize', job, host, workers}`, which the driver (`remote.ts`) sends to the host's executor and logs as `resize ${a.job} on ${a.host}: ${a.workers} workers`.

The second scheduler test runs the whole cycle on the same 4-core host, with one worker measured at 1 thread and 1 GiB:

1. Under CPU pressure (30 %), a batched job with a least of 1 and a most of 6 starts with 1 worker.
2. The pressure falls to 5 % and nobody waits: the job grows one worker per step, `[2, 3, 4, 5, 6]`, to 6 workers charged 3.3 cores.
3. Another requester's job of 2 workers (1.1 cores) arrives. 0.7 core is free, so one worker (0.55) goes back, and the job starts beside the batched one, which now has 5. The list of killed jobs is empty: nothing was preempted.
4. CPU pressure returns: the batched job goes back to 1 worker.

```mermaid
flowchart TD
  A["scheduling pass: queue tried"] --> B{"host paused, quiet<br/>or preparing a timed run?"}
  B -- yes --> C["every batched job<br/>back to its least"]
  B -- no --> D{"a ready job waits here<br/>for cores or memory?"}
  D -- yes --> E["take extras back, one worker at a time,<br/>most extras first, until it fits"] --> F["try the queue again"]
  D -- no --> G{"any other ready job<br/>of this architecture?"}
  G -- yes --> H["no change"]
  G -- no --> I["grow the job with the smallest share<br/>of its range by one worker, while it fits"]
  C --> P["preemption pass"]
  F --> P
  H --> P
  I --> P
```

## 5. The harness: `batches.ts`

The scheduler decides grants on uu's server; the job runs on a host, under `job.ts`, from the tree under test. The two are connected by the allowance file. The executor (`hostd.ts`) writes it when the job starts and on every `resize`:

```ts
case 'resize': {
  // an elastic job's grant changed: its allowance file, which its job.ts reads every half second (CTK-041)
  const dir = join(this.jobsDir, String(m['id']));
  const n = Number(m['workers']);
  if (existsSync(dir) && Number.isInteger(n) && n >= 1) writeAllowance(join(dir, 'workers'), n);
  return;
}
```

`writeAllowance` writes `DIR/workers.tmp` and renames it over `DIR/workers`, so a reader sees the old number or the new one and never a partial file. `readAllowance` returns the grant at start while the file is missing or does not hold a positive integer.

`job.ts` calls `runBatches` for a suite with `batch` and more than one item. Such a job's `{jobs}` is 1, since each runner process is one worker; any other job's `{jobs}` is its grant:

```ts
// a batched job's runner is one worker; parallelism is its batches at once (CTK-041 design §3)
const batched = !!(j.batch && suite && !j.coarse && j.items.length > 1);
const jobs = batched ? 1 : (j.workers ?? suite?.jobs ?? 1);
```

Each batch runs under the same wrapper as a whole job would: `taskset -c` with the job's CPUs, and for an enforced job `strace` in the copy of the suite's declared inputs. `runBatches`'s main loop reads the allowance every tick (500 ms by default), starts batches up to it, counts time spent over it, and copies each batch's complete result lines to the job's results file, which is the file the executor follows:

```ts
for (;;) {
  const stopping = o.stopped() || Date.now() >= o.deadline;
  if (stopping) {
    …
    break;
  }
  const allowed = readAllowance(o.allowance, o.workers);
  const active = [...running.values()].filter(b => !b.shrunk);
  if (active.length < allowed && queue.length) {
    // the batches started together are the same size: at most `batch`, smaller near the end so the last ones finish
    // together
    const n = Math.min(o.batch, Math.max(1, Math.ceil(queue.length / allowed)));
    for (let free = allowed - active.length; free > 0 && queue.length; free--) start(n);
    over = null;
  } else if (active.length > allowed) {
    over ??= Date.now();
    if (Date.now() - over >= grace) {
      // the youngest has done the least: it goes, and its unreported items run again
      const y = active.sort((a, b) => b.started - a.started)[0]!;
      y.shrunk = true;
      y.g.stop(2000);
      over = Date.now();
    }
  } else over = null;
  for (const b of running.values()) forward(b);
  if (!running.size && !queue.length) break;
  await Promise.race([new Promise(r => setTimeout(r, tick)), ...[...running.values()].map(b => b.done)]);
}
```

The behaviour follows from this loop and from what happens when a batch ends:

| event | what the harness does |
|---|---|
| the allowance rises | more batches start on the next tick, each of `min(batch, ⌈items left / allowance⌉)` items, so the last batches are smaller and finish together |
| the allowance falls | no new batch starts while as many batches as allowed, or more, are running. This is the **wind-down**: the running batches finish their items |
| the batches stay above the allowance for 60 s (`graceMs`) | the youngest batch, which has done the least, is stopped (its process group); its items without a result line go back to the front of the queue and run again in a later batch; after another 60 s the next youngest goes |
| a batch fails on its own (an exit code other than 0, a signal) | its unreported items stay unreported, as with one runner process; the job's end reports them as not reported, and the job fails |
| the job is stopped (preemption, cancellation) or reaches its deadline | every batch is stopped, and nothing is requeued |

Each batch has its own results file, log and work directory, so lines of different processes never interleave. A batch's log is appended to the job's log when it ends, after a line such as `batch 1: 3 of 3 items reported, exit 0, …` or `batch k: stopped for the allowance after 0 of 1 items; 1 back in the queue`, and the job ends with `batches: N runner processes, at most M at once`. Because each line reaches the job's results as soon as its batch writes it, a preempted batched job keeps every item it finished, as a single runner process does.

The whole path from a scheduling decision to a runner process:

```mermaid
sequenceDiagram
  participant S as scheduler (server on uu)
  participant D as driver (remote.ts)
  participant E as executor (hostd.ts)
  participant F as DIR/workers
  participant H as job.ts / runBatches
  participant R as runner processes
  S->>D: start job, workers 2, batch 100
  D->>E: op start (workers, batch)
  E->>F: write 2
  E->>H: start agent.ts --job DIR
  H->>F: read 2 (every 500 ms)
  H->>R: start 2 batches, GATED_ITEMS each
  S->>D: resize job, 5 workers (nobody waits)
  D->>E: op resize
  E->>F: write 5 (rename)
  H->>F: read 5
  H->>R: start 3 more batches
  S->>D: resize job, 3 workers (a job waits)
  D->>E: op resize
  E->>F: write 3
  Note over H,R: no new batch while 5 run, after 60 s over the allowance the youngest is stopped and its unreported items requeued
```

`batches.ts` was added to the harness files (`HARNESS_FILES` in `inputs.ts`), the code every job runs through. They are part of every suite's input fingerprint, so a change to `batches.ts` means no earlier pass is reused. The test that keeps that list equal to the import closure of `agent.ts` and `job.ts` (`test/enforce.test.ts`) failed in the first full run until the file was added.

## 6. The suites that are elastic, and their batch sizes

A batch should spend most of its time on items, not on starting the runner. The batch sizes were chosen from the runners' start-up, measured on the laptop as rough sizing figures, not timings:

- `gcc-torture.ts --engines native --jobs 1` took 2.09 s wall on one program and 3.28 s on forty: about 2 s to start and about 30 ms a program, compile and native run.
- `libc/test.ts --engines native` took 6.58 s on one test.

| suite | items | least (`jobs`) | most (`upTo`) | `batch` | processes for all items |
|---|---|---|---|---|---|
| corpus/torture | 1,644 | 2 (was 4) | 12 | 100 | 17 |
| corpus/c-testsuite | 220 | 2 | 8 | 40 | 6 |
| libc-test | 120 | 1 | 4 | 30 | 4 |
| the `npm test` suites | one per workspace (coarse) | the suite's `jobs` (2 by default) | 8 | none: sized at start | one |

The torture corpus's configuration in `.gate.d/30-suites-c.ts` records the reasoning beside the numbers:

```ts
// elastic (CTK-041): 1,644 programs in runner processes of 100, 2 to 12 at once. A process costs about 2 s of
// start-up, then about 30 ms a program (compile and native run, on the laptop): a batch compiles only its own, so
// the compile, serial in one process, now runs in parallel too
jobs: 2,
upTo: 12,
batch: 100,
```

The corpus runners' cap of 4 workers stays in their code. A batch runs with `{jobs}` 1, so the cap no longer limits the gate, and it still bounds a run by hand. The spec suites could also be batched, but take about 0.6 minutes each; the real-world runner builds a program per process and gains nothing from batches. The configuration loader checks the declarations: `upTo` must be at least `jobs`, and `batch` needs a lister (items) and `report: 'records'` (a line per item).

## 7. `CTK_TEST_JOBS`: the `npm test` suites take their width from the gate

r1564's `test/tools/gate` job ran up to 23 test files at once on uu and burst to 5.2 threads on 2 cores given. The suites' own fix is to take their parallelism from `{jobs}`. For `node --test` that is `--test-concurrency`, and the obvious place to put it, `NODE_OPTIONS`, is refused:

```text
$ NODE_OPTIONS=--test-concurrency=3 node -e …
node: --test-concurrency= is not allowed in NODE_OPTIONS
```

The option therefore has to be on each workspace's command line. The 14 workspaces' test scripts (15 after `main` was merged and `apps/js` gained it too) now include a shell expansion that adds it only when a variable is set:

```text
${CTK_TEST_JOBS:+--test-concurrency=$CTK_TEST_JOBS}
```

and the `npm test` suites in `.gate.d/10-suites-packages.ts` set the variable to the job's grant and make the suites elastic at their start:

```ts
// elastic at its start (CTK-041): up to 8 test files at once when the host has room nobody waits for; each
// workspace's test script passes CTK_TEST_JOBS to node --test as --test-concurrency
upTo: 8,
env: { CTK_TEST_JOBS: '{jobs}' },
```

Run by hand, with the variable unset, a script behaves as before. The check used six test files of 400 ms each, through the scripts' expansion. Unset, they started at 0, 0, 7, 12, 15 and 15 ms; with `CTK_TEST_JOBS=2`, at 0, 5, 444, 447, 889 and 902 ms, two at a time.

Does limiting the files cost these suites anything? The job database, split at CTK-040's deployment (23:11 UTC), compares jobs of 30 s or more that ran pinned to their cores with those that floated over every gate CPU, where `node --test` ran up to 23 files at once:

| family | CPUs | jobs | mean s | min s | mean p90 threads |
|---|---|---|---|---|---|
| test/apps/c | floating | 3 | 306 | 290 | 11.58 |
| test/apps/c | pinned | 41 | 232 | 43 | – |
| test/apps/wasm | floating | 3 | 81 | 74 | 12.76 |
| test/apps/wasm | pinned | 29 | 81 | 60 | – |
| test/apps/workbench | floating | 2 | 243 | 220 | 2.92 |
| test/apps/workbench | pinned | 21 | 164 | 146 | 2.64 |
| test/tools/gate | floating | 5 | 44 | 41 | 3.36 |
| test/tools/gate | pinned | 19 | 39 | 30 | 2.68 |

The floating runs are few and ran beside more work, so they compare loosely, but none was faster. `test/apps/c` and `test/apps/wasm` kept about 12 threads busy at their bursts and took as long or longer. Running nearly two dozen files at once bought nothing measurable and took threads from every other job, so `--test-concurrency={jobs}` with a most of 8 gives up nothing these numbers can see.

## 8. Checks before deploying

**The real torture runner in batches.** The harness was tested with a fixture runner (§17), and then with the real one on the laptop: 300 programs, lines 400–699 of the native list, once in one process (`--jobs 1`) and once through `runBatches` with batches of 100, three at once.

- One process: 40.44 s.
- Batched: 24.99 s, ending with `{"code":0,…,"batches":3,"most":3,"requeued":0}`.
- Both wrote 300 lines, with the same keys and the same outcomes: 292 pass, 8 fail.

The times are a rough laptop figure. What the check establishes is the correctness claim of §3: the batched run reports every item once, with the outcome one process gives.

**The baseline on uu.** Before deploying, the job database gave each batched suite's history (native jobs of the last week with more than 100 items):

| family (native) | jobs | mean s | min s | max s | mean p90 threads | cores | mean peak RSS GiB |
|---|---|---|---|---|---|---|---|
| corpus/c-testsuite | 34 | 65 | 51 | 91 | 1.59 | 2 | 0.71 |
| corpus/torture | 36 | 128 | 1 | 230 | 2.08 | 4 | 1.77 |
| libc-test | 20 | 176 | 64 | 266 | 1.37 | 1 | 1.28 |

The server was restarted on CTK-041's code at 01:38 UTC, with the gate idle (gate code `cd2e0a858c86`). The job database migrated to schema 3, and the server loaded the measured use of 41 families.

## 9. What a full gate showed: r1714 granted nothing extra

The first full `pr` gate with elastic jobs was r1714, on the combined branch (CTK-040 to CTK-042) while uu had CTK-042's first configuration, 8 gate cores (§13). No elastic job grew beyond its least: every job's `workers` equals its `cores`. From the job database (`created_for='r1714'`):

| family | cores | workers | s | p90 threads | mean threads | peak GiB |
|---|---|---|---|---|---|---|
| corpus/c-testsuite | 2 | 2 | 74 | 2.92 | 2.71 | 1.08 |
| corpus/torture | 2 | 2 | 205 | 2.88 | 2.69 | 2.40 |
| libc-test | 1 | 1 | 273 | 1.48 | 1.31 | 0.95 |
| test/apps/c | 4 | 4 | 221 | 5.87 | 4.66 | 3.53 |
| test/apps/wasm (x64) | 4 | 4 | 75 | 5.55 | 3.03 | 1.43 |
| test/apps/workbench | 2 | 2 | 173 | 2.54 | 1.69 | 1.62 |
| test/tools/gate | 2 | 2 | 100 | 1.38 | 0.96 | 0.82 |

This is the rule of §4.1 working as designed. Extras come only from capacity that nothing of the architecture is queued for, and x64 work was queued for the whole gate. A grant needs a host with nothing waiting for it, and r1714 never left one.

The cost is in the least. The torture corpus's least went from 4 cores to 2, so in a busy gate it ran on 2 workers: 205 s, against a mean of 128 s over 36 jobs at 4 cores. libc-test took 273 s against a mean of 176. The batched suites do use what they are given: about 2.7 threads on average for 2 workers (2.69 torture, 2.71 c-testsuite), above the 90th percentiles the old single-process runs reached, 2.08 for torture at 4 cores and 1.59 for c-testsuite at 2. They need an idle machine to go faster than before.

The comparison is loose. These are single jobs, on a host with 8 gate cores and both timing groups reserved, beside the rest of a `pr` gate; the baseline means come from a week of jobs on 12 cores. What the table does establish is the direction: an elastic suite whose least is lower than its old fixed width gains on an idle machine and loses on a busy one. The diary's own conclusion was that the 16-core configuration and later runs would show more; §20 lists it as unfinished.

# Part II — Two timing CPUs (CTK-042)

## 10. Why timed runs queued

Before CTK-042 every timed run of every agent measured on one CPU, uu's CPU 15, one run after another. A full run (40 workloads, 3 builds, 5 rounds) takes about 36 minutes: about 5½ to build the benchmarks and about 30½ to measure. At 01:00 UTC on 2026-12-09 three runs of CTK-039 and one of CTK-038 were queued behind each other; CTK-038's timing request r1693 was later cancelled by its agent after waiting 43.9 minutes. Meanwhile the gate's cores were mostly free: uu's jobs used 34 % of the threads they were given (CTK-037 §9).

A second cost was the timed family's timeout of 20 minutes. A full run takes 36, so every full run was killed once and run a second time. The job database shows it four times:

| request | first job | second job |
|---|---|---|
| r1379 | j1380, killed at 20 min | j1420, 36.5 min |
| r1454 | j1455, killed at 20 min | j1456, 36.8 min |
| r1661 | j1662, killed at 20 min | j1671, 36.1 min |
| r1672 | j1673, killed at 20 min | j1695 |

Each first job held the timing CPU for 20 minutes and produced nothing: 80 minutes in all.

The user's request, on the queue of timed runs:

> can't we have like, 2 timing cpus? out of our 16 cores

The answer offered three options, in this order: a second CPU in the reserved group, a second group reserved, and a second group borrowed. The user chose the second: "let's not worry about boost clock, do B".

## 11. The machine: four L3 groups

The kernel describes uu's caches in `/sys/devices/system/cpu/cpuN/cache/index3/shared_cpu_list`. For the two CPUs that matter:

```text
cpu15 L3: 12-15,28-31
cpu11 L3: 8-11,24-27
```

| group | cores | hardware threads | before | after |
|---|---|---|---|---|
| 0 | 0–3 | 0–3, 16–19 | gate | gate |
| 1 | 4–7 | 4–7, 20–23 | gate | gate |
| 2 | 8–11 | 8–11, 24–27 | gate | timing CPU 11 while its run runs, the gate's otherwise |
| 3 | 12–15 | 12–15, 28–31 | timing CPU 15, reserved | timing CPU 15 while its run runs, the gate's otherwise |

A timed run measures on one hardware thread and keeps the rest of its group idle: its SMT sibling, which shares the core's execution units, and the group's other three cores, which share its L3. That is why the second timing CPU is in a second group. The first option, CPU 13 beside CPU 15 in group 3, would have kept the gate at 12 cores, but both runs would share one L3, which matters for the cache-sensitive workloads: zstd, xz, MicroPython and Doom.

Two runs in two groups still share the memory controller and the chip's power budget. The gate's own work shares them too: CTK-029's calibration timed clang kernels on the reserved CPU beside 4 and 12 cores of gate work, the torture corpus included, and found the timings moved no more than uu's own drift (at most 2.7 %). Two CPUs of one chip may also boost to slightly different clocks. The user chose not to calibrate this ("let's not worry about boost clock"). Every run's state file already records its CPU and that CPU's clock before and after, so whoever compares runs from the two CPUs can check it.

## 12. Which CPU a run gets: one lock per CPU

The scheduler does not choose the CPU. It needs only to know how many timed runs a host may hold at once, and whether one of them measures. `timed.sh` chooses, by locks: one lock file per timing CPU, tried in order without waiting.

`hostd.ts` names the locks the same way the script does:

```ts
/** the lock file of each timing CPU, as tools/uu/timed.sh takes them: the first CPU's is `.timing.lock` (every timed run's
 * before CTK-042, so a tree's older script and a new one never time on it at once), another's `.timing.CPU.lock` */
export function timingLocks(cpus: number[], dir: string): string[] {
  return cpus.map((c, k) => join(dir, k === 0 ? '.timing.lock' : `.timing.${c}.lock`));
}
```

and `timed.sh` takes the first that is free:

```bash
cpu=""
for k in "${!timing[@]}"; do
  exec {fd}> "$(lockfile "$k")"
  if flock -n "$fd"; then cpu=${timing[$k]}; break; fi
  exec {fd}>&-
done
if [ -z "$cpu" ]; then
  echo "waiting for $(lockfile 0): every timing CPU (${timing[*]}) is timing a run"
  exec {fd}> "$(lockfile 0)"
  flock "$fd"
  cpu=${timing[0]}
fi
```

The list of CPUs comes from `CTK_UU_TIMING_CPUS` (`15 11`), which the executor puts into the environment of every job on a host with timing CPUs, and which `~/ctk-uu/env` exports for work started by hand; without it the script uses `15`. Each CPU's group comes from sysfs, so the script names no group itself.

Keeping CPU 15's lock at its old path, `~/ctk-uu/.timing.lock`, is what makes the change safe while old trees exist. A worktree from before CTK-042 carries the old `timed.sh`, which knows only CPU 15 and that lock. An old script and a new one therefore never measure on CPU 15 at once. One gap remains in the transition, and the design records it: the old script's re-pinning moves other processes onto CPUs 0–11 and 16–27, which includes CPU 11's group. While an old-tree run and a new run on CPU 11 time at once, the old loop can put gate processes into CPU 11's group. The new run's state file then shows the interference, and its own re-pinning moves the processes back within 5 s. The gap closes as worktrees rebase onto `main`.

Three smaller changes complete the change:

- The `timing` resource has one unit per timing CPU (`hostSpec` in `deploy.ts`: `[TIMING]: h.timing.cpus.length`), so the scheduler lets two timed jobs run on uu at once and makes a third wait with `timing on uu is held by j…, j…`.
- The executor watches every lock (CTK-040's watcher read one) and reports the host as measuring while any of them is held.
- The clock probe, `calib`, is now compiled to a name of its own and then renamed, since two runs may build it at once.

The configuration became `timing: { cpus: [15, 11] }` instead of `timing: true`; the loader refuses anything else with `timing is { cpus: [...] }, the CPUs reserved for timed runs, at least one, each once`.

## 13. The first deployment: a fixed reservation

The first version reserved both groups permanently, as option B said: uu's host had `cores` 8, `timing: { cpus: [15, 11] }` and `quietCores: 8`, and `tools/uu/setup.sh` rewrote the env file to pin work started by hand to CPUs 0–7 and 16–23 and to export `CTK_UU_TIMING_CPUS="15 11"`. The timed family's timeout went to 60 minutes in the same commit (6ce458b; §16).

It was deployed at 01:51 UTC (gate code `eb1be4c838e4`), after CTK-038's checkpoint r1696 had passed and the gate was idle: `server down`, `tools/uu/setup.sh`, `server up`. `server down` left the previous server's two executors running, reparented to init (pids 1948270 and 1948271); they exited on their own after the orphan grace of 30 s, since `hostd.owner` names the new executor.

Two timed runs were then started at once, each with two small workloads, one build and two rounds:

```text
npm run gate -- timing --label ctk042-two-a --detach -- --workloads fib,sieve --builds clang --rounds 2
```

and the same with `-b`. They became r1710 and r1712, ran as j1711 and j1713 at the same time, and passed after 0:24 and 0:25. Their state files show the two CPUs and their groups (the diary shortened the CPU lists with `…`):

```text
before: load 1.19 3.18 3.31; cpu 15 at 3797 MHz (its group 12 13 14 15 28 29 30 31; throughput CPUs 0,…,7,16,…,23); 2026-12-08T20:52:23-05:00
other CPUs of CPU 15's group during the run: cpu12 0.3% cpu13 0.0% cpu14 0.1% cpu28 0.1% cpu29 0.5% cpu30 0.0% cpu31 0.1%
before: load 1.19 3.18 3.31; cpu 11 at 3796 MHz (its group 8 9 10 11 24 25 26 27; throughput CPUs 0,…,7,16,…,23); 2026-12-08T20:52:25-05:00
other CPUs of CPU 11's group during the run: cpu10 0.0% cpu24 0.0% … cpu9 0.0%
```

Each run took a different CPU. CPU 15's group stayed idle, at most 0.5 % busy on any of its other CPUs, and the CPUs of CPU 11's group that the diary quotes were at 0.0 %. The two clocks were 3797 and 3796 MHz. The same build measured fib at 676 ms on CPU 15 and 693 ms on CPU 11, a difference of 2.5 %, and sieve at 268 and 269 ms. Two rounds are too few to separate a difference between the CPUs from run-to-run noise; the numbers are recorded, not interpreted.

`main` (PR #35) was merged into the branch (8418f75), and the branch's `pr` gate was submitted as r1714.

## 14. "Why do I only have 8 cores allocatable now?"

Option B's cost was visible at once. With r1714 running, the user asked:

> why do I only have 8 cores allocatable now? even if no timing job is running?

and then:

> can we now do it that we block a timing cpu only when a timing job is scheduled? that way we have 16, until a timing job comes which would then block a cpu?

followed by "ok, implement C", which the design document records as a timing group held only while a timed job runs on the host. The design document gained a §0 and a §3.6 describing the change, and its §3.2–3.4 were amended, before any code (CTK-042 diary §3). r1714 was left running: it checked option B and gave CTK-041's measurements, and nobody was waiting for uu.

### 14.1 Two levels: how many cores, and which CPUs

The change works at two levels, and they are easy to confuse. The scheduler counts cores; it does not know which group a run will take, because `timed.sh` picks the CPU. The executor and `timed.sh` place processes on CPUs; they know which locks are held. A group is therefore "held" in two senses at two different moments:

| | from | to | what it does |
|---|---|---|---|
| **the hold** (scheduler) | the timed job's start | its end | `holds` cores (4) come off the host's capacity for each running timed job: new work is admitted against a capacity of 12 (or 8) cores |
| **the group** (executor, `timed.sh`) | `timed.sh` takes the CPU's lock, after the build | `timed.sh` exits | new jobs start on CPUs outside the group; other work on the group is moved off every 5 s |

Between the two moments, while a timed job builds its benchmarks, the capacity is already reduced but the group's CPUs are still usable. A job started then may run on them, and it is moved off when the measurement begins.

### 14.2 The scheduler: capacity less the holds

`timing.holds` reaches the scheduler as `timingHolds`, and three small functions use it:

```ts
private holds(h: HostState): number {
  return h.spec.timingHolds ? h.running.filter(x => this.jobs.get(x)!.needs.includes(TIMING)).length * h.spec.timingHolds : 0;
}

/** what other work may use: the host's cores, its limit, less what running timed jobs hold (CTK-042) */
private cap(h: HostState): number {
  return Math.max(0, Math.min(h.spec.cores, h.limit ?? h.spec.cores) - this.holds(h));
}

/** the cores other work keeps to beside timed jobs: quietCores, and the capacity their holds leave; a timed job about
 * to start counts its own hold */
private quietCap(h: HostState, starting: boolean): number {
  return Math.min(h.spec.quietCores!, this.cap(h) - (starting ? (h.spec.timingHolds ?? 0) : 0));
}
```

`cap` is the capacity every admission rule already used, so a reduced capacity needs no new rule: jobs stop fitting. `quietCap` is the quiet rule's cap. On uu `quietCores` is 16, all of the gate's cores, so the holds alone set the cap. A timed job about to start counts its own hold: if more than 12 cores of other work are running, the timed job waits for the host to quiet, and preemptible work above the cap is stopped, as it was stopped above `quietCores` before.

uu's configuration in `.gate.d/01-hosts.ts`:

```ts
// all four L3 groups; the last two are a timed run's while it runs (timing.holds)
cores: Array.from({ length: 16 }, (_, c) => `${c},${c + 16}`),
…
// CTK-042: two timed runs at once, each on a CPU of its own L3 group (CPU 15: cores 12-15; CPU 11: cores 8-11),
// tools/uu/timed.sh taking the first whose lock is free. A run holds its group's 4 cores while it runs, and only
// then: the user, 2026-12-09, "block a timing cpu only when a timing job is scheduled"
timing: { cpus: [15, 11], holds: 4 },
…
quietCores: 16,
```

The loader checks that `holds` is a whole number from 1 and that all the timing CPUs' holds together fit within the host's cores. `hosts` reports the hold beside the capacity: `may use 12 of 16 cores (timed runs hold 4)`.

The scheduler test for the hold runs the whole sequence on a 16-core host with two timing units:

1. With no timed run the capacity is 16. Three 4-core jobs start: 12 cores in use.
2. Timed run *a* starts. The capacity is 12, `held` is 4. A fourth 4-core job waits.
3. Timed run *b* would leave 8, so it waits: `waiting for uu to quiet: 12 cores of other work running, at most 8 beside a timed run`.
4. One of the 4-core jobs ends. Run *b* starts; the capacity is 8, and the fourth job still waits.
5. Both runs end. The capacity is 16, `held` is 0, and the fourth job starts.

### 14.3 The executor: new jobs start outside held groups

The scheduler's count keeps the total right, but a job started while a run measures should not land on that run's group even for the few seconds before `timed.sh` would move it. The executor therefore removes the held groups from a job's CPU list when it writes the job file:

```ts
/** the CPUs that share a CPU's L3 cache, itself included (sysfs); just the CPU where sysfs does not say */
export function l3Group(cpu: number, sys = '/sys/devices/system/cpu'): number[] { … }

/** a job's CPU list less the CPUs of the groups timed runs hold (CTK-042); the list as it was if nothing is left */
export function withoutHeld(cpus: string, held: number[]): string {
  if (!held.length) return cpus;
  const out = cpuList(cpus).filter(c => !held.includes(c));
  return out.length ? out.join(',') : cpus;
}

/** the CPUs of the timing groups whose lock is held now */
heldGroups(): number[] {
  return this.lockPaths.flatMap((p, k) => (this.groups[k] && readLockHolder(p) !== null ? this.groups[k] : []));
}
```

and, at a job's start:

```ts
// a timing group whose run holds its lock now is not the job's: timed.sh would move it off within 5 s (CTK-042)
if (j.cpus && this.groups.length) j = { ...j, cpus: withoutHeld(j.cpus, this.heldGroups()) };
```

`this.groups` is filled only on a host whose runs hold their groups (`host.timing?.holds`), so a host configured with permanently reserved groups is unaffected. Since uu's gate cores now include both groups, the driver's floating CPU list is all 32 CPUs, and this is the step that takes the measuring groups out of it.

### 14.4 `timed.sh`: moving other work off only the held groups

Before the hold, `timed.sh` re-pinned every process of the user that is not a timed one onto a fixed set of CPUs, before the run and every 5 s during it: 0–11 and 16–27 before CTK-042, 0–7 and 16–23 under the fixed reservation. With groups held only while their runs measure, the target set must be computed each time. `away()` lists the online CPUs outside the groups whose lock is held at that moment, reading `/proc/locks` the way the executor does: it collects the inode of every `FLOCK` line (a waiter's line has `->` in its second field and is skipped by the `$2 == "FLOCK"` test) and compares the lock files' inodes against them:

```bash
# where other work goes now: outside the groups whose lock is held (/proc/locks: "N: FLOCK ADVISORY WRITE PID
# MAJ:MIN:INODE 0 EOF"; a waiter's line has "->" in the second field)
away() {
  local held="" k ino locks
  locks=" $(awk '$2 == "FLOCK" { n = split($6, f, ":"); printf "%s ", f[n] }' /proc/locks) "
  for k in "${!timing[@]}"; do
    ino=$(stat -c %i "$(lockfile "$k")" 2> /dev/null) || continue
    case "$locks" in *" $ino "*) held+="${groups[$k]} " ;; esac
  done
  local out
  out=$(outside "$held")
  echo "${out%,}"
}
…
# every process of this user except timed ones off the groups timed runs hold now
repin() {
  local to
  to=$(away)
  for d in /proc/[0-9]*; do
    [ -O "$d" ] || continue
    grep -qz '^CTK_UU_TIMING=' "$d/environ" 2> /dev/null && continue
    taskset -apc "$to" "${d#/proc/}" > /dev/null 2>&1 || true
  done
}
```

The run's own lock is held by then, so its own group is always among the held ones. When the other run ends, its group drops out of `away()` on the next pass, and processes may spread back onto it. The idle check (under 3 % busy over 2 s, at most 2 minutes) and the interference report cover only the run's own group less its CPU, since the other group may be measuring at the same time.

The script is not run whole on the laptop: its re-pinning would move every process of the laptop's user. The functions were extracted into a test script with fake groups and real `flock`s in a temporary home directory:

```text
none held: 0,1,2,3,4,5,6,7
second held: 0,2,3,4,6,7
both held: 0,2,4,6
```

The life of one timing group, as the scheduler, the executor and `timed.sh` together treat it:

```mermaid
stateDiagram-v2
  [*] --> Gate
  Gate --> Counted: a timed job starts on uu
  Counted --> Measuring: timed.sh takes this CPU's lock
  Measuring --> Gate: timed.sh exits, the job ends
  note right of Gate
    16 cores of capacity less 4 per other running timed job
    jobs may run on the group's CPUs
  end note
  note right of Counted
    capacity reduced by 4
    the group's CPUs still usable
    the timed job builds its benchmarks
  end note
  note right of Measuring
    new jobs start outside the group
    other work moved off every 5 s
    idle check, then the measurement
  end note
```

## 15. Checked live: r1805

At 02:24 UTC the server was restarted on 83b96dc, once CTK-038's `test` requests had ended (r1769 PASS, and r1778 FAIL in its own `test/import.test.ts`, where a committed V8 bytecode listing differed from a fresh capture). Two jobs submitted just before the restart were carried over (`2 job directories, 2 still ours`). `hosts` then said `may use 16 of 16 cores`. `setup.sh` was not rerun: the env file was unchanged.

The live check was one small timed run:

```text
npm run gate -- timing --label ctk042-hold --detach -- --workloads fib,sieve --builds clang --rounds 3
```

which became r1805. While it ran, `hosts` said (the diary shortened the line with `…`):

```text
uu (x64): … may use 12 of 16 cores (timed runs hold 4), 5.86 charged
```

and after it, 16 of 16. Its state file:

```text
before: load 6.30 5.89 6.73; cpu 15 at 3795 MHz (its group 12 13 14 15 28 29 30 31; other work on CPUs 0,1,2,3,4,5,6,7,8,9,10,11,16,17,18,19,20,21,22,23,24,25,26,27); 2026-12-08T21:24:24-05:00
other CPUs of CPU 15's group during the run: cpu12 0.6% cpu13 0.6% cpu14 0.7% cpu28 0.2% cpu29 0.2% cpu30 0.4% cpu31 0.2%
cpu 15 clock: 3795 MHz before, 3791 MHz after
```

Three things can be read from it:

- The run took CPU 15, the first free lock, and "other work" was sent to every CPU except CPU 15's group. CPU 11's group, whose lock was free, stayed available to the gate: only the measuring group was held.
- Other agents' work was running, a load of about 6, and the group's other CPUs stayed at most 0.7 % busy during the run. The re-pinning moved that work off the group.
- The scheduler's capacity followed the run: 12 of 16 while it ran, 16 of 16 after.

## 16. The timed family's timeout: 20 to 60 minutes

The change to `.gate.d/50-campaigns.ts` is one number:

```ts
// a full run (40 workloads, 3 builds, 5 rounds) takes about 36 minutes: 20 killed every one once (CTK-042)
timeout: 60,
```

The estimate stays `minutes: 6`, which is the figure for the quick runs agents usually submit. Estimating a run's time from its arguments is a separate change (CTK-036's D5). The plan snapshot test, `same-plans.test.ts`, failed on the change (`timeoutMin: 60` against 20, and the timed demand's `timeoutMs: 3600000`) until it was listed as one of the snapshot's accepted differences.

# Part III — Tests, deployments and gates

## 17. Tests, and the failures on the way

**New tests.**

- `test/elastic.test.ts`, 7 tests: grants at start (§4.3's arithmetic); growth and shrink before preemption (§4.4's cycle); the per-worker model, with a fixed job predicted as before; batches split into runner processes, each with its own work directory and every item reported once; an allowance raised (4 at once) and lowered (the youngest stopped after the grace, its item run again, each item reported once, the log line `stopped for the allowance after 0 of 1 items; 1 back in the queue`); a batch that crashes on an item (its unreported items stay unreported, the job fails with the batch's exit code) and a stop (no more than 3 batches started); and the allowance file.
- `test/remote.test.ts`: a batched job end to end through a `Remote` and a real executor and `job.ts`, enforced and traced, 20 items, 4 at once. The fixture runner gained the ability to crash on an item (`die…`).
- `test/timing.test.ts`, 7 tests: the configuration (two units of `timing`; `timing: true`, empty lists, duplicates and strings refused; `holds` checked); the lock names; the executor seeing a real `flock` on the second lock and its release; `l3Group` and `withoutHeld`; `heldGroups` with a real lock, on a host that holds and one that does not; the scheduler at 16 → 12 → 8 → 16 cores (§14.2); and two timed runs at once with a third waiting and memory-heavy work held while either measures.

**Failures, with the messages.**

- **A preemption test under load.** In the full suite, "remote: a preempted job keeps what it finished" failed twice with `AssertionError [ERR_ASSERTION]: the slow suite ran in 1 jobs`. It passed alone and with four test files at once. Its slow job was 20 items of 400 ms; under the full suite's load, heavier now with the batch tests' runner processes, it ended before the test job preempted it 2 s after its first line. The items are now 800 ms, which doubles the margin; the suite then passed 248 of 248 in three runs.
- **The harness closure.** The test that checks the harness's file list failed until `batches.ts` was added to `HARNESS_FILES`.
- **The plan snapshot.** `same-plans.test.ts` accepts only listed differences from a recorded snapshot. CTK-041's changes (the elastic families, the torture families' cores, the demands' `upTo` and `batch`) and CTK-042's (the timeout) were added. Two merges of `main` collided with other tickets' differences of the same number; each time `main`'s numbering was kept and this branch's moved up, ending as differences 6 and 7.
- **Lock tests that took 30 s.** Killing `flock` left its `sleep` child holding the lock, so a lock test waited for the `sleep` to end. The tests now kill the holder's process group: 0.2 s instead of 30.
- **A flaky elastic test.** In the first full run after `main`'s last merge, `remote: an elastic job runs its items in batches…` failed with `alone on the host: its most`, `1 !== 4`. The executor in that test reports the laptop's real CPU pressure, and another agent's tests had pushed it to `some avg10=61.96` in `/proc/pressure/cpu`, past the 20 % at which grants stop. The test is about batches, so it now runs with a policy that puts the pressure guard out of reach (`pressureHigh: 2`); `elastic.test.ts` tests the guard itself. It then passed three times in a row at 62 % pressure.

The gate's full suite passes 256 of 256 on the final tree. `apps/js`'s tests, after its script gained the `CTK_TEST_JOBS` expansion, pass with `CTK_TEST_JOBS=2`: 156 pass, 0 fail, in both modes.

## 18. Deployments and gates, in order

Each change ran on the live server before the pull request opened. The order matters for reading the gates: r1714 ran on the fixed reservation, r1884 on the final code before `main`'s last merge, r1939 on the final tree.

| UTC, 2026-12-09 | what |
|---|---|
| 01:38 | server restarted on CTK-041's code (gate code `cd2e0a858c86`); database migrated to schema 3; measured use of 41 families loaded |
| 01:51 | CTK-042's fixed reservation deployed (`eb1be4c838e4`): uu's gate 8 cores; `setup.sh` rewrites the env file |
| shortly after | r1710 and r1712 time at once on CPUs 15 and 11; both PASS after 0:24 and 0:25 |
| — | `main` (PR #35) merged in (8418f75); r1714 submitted |
| — | the user's question about 8 cores; design §0 and §3.6; the hold implemented (83b96dc) |
| — | r1714 passes on the fixed reservation |
| 02:24 | server restarted on 83b96dc: `may use 16 of 16 cores` |
| — | r1805 checks the hold live; r1828, the `pr` gate on 83b96dc, submitted |
| — | PR #36's review fix (1e62d68) arrives through a merge of `ctk-037/gate-db` (40407a8); r1828 cancelled after 7.5 minutes; server redeployed on 40407a8 after CTK-038's checkpoint r1807 passed |
| — | r1884 passes on 40407a8 |
| — | the user merges PR #36; `main` (with PRs #37 and #38) merged in (309d12f); r1939 accepted without a redeploy, since the merge changed no gate code |
| 03:28 | PR #42 opened |

PR #36's own `pr` gate could not run on its tree alone, because the live server ran this branch's gate code and refused it: `gate: pr: this branch changes tools/gate and the server runs other gate code 758b6adcb362; this tree's is dc1d6fc66874`. Merging `ctk-037/gate-db` into this branch, which already contained all of PR #36, was the way to gate both.

The three `pr` gates, as `wait` printed them:

```text
PASS  pr ctk-042/two-timing-cpus (r1714) on tree aeedcd0c16b5755a after 26:13: 5989 items, 5989 run, 0 shared, 0 already proven
PASS  pr ctk-042/two-timing-cpus (r1884) on tree f041386fd83914cc after 18:45: 5989 items, 5224 run, 0 shared, 765 already proven
PASS  pr ctk-042/two-timing-cpus (r1939) on tree 1c671223dbd61c75 after 27:36: 5991 items, 5991 run, 0 shared, 0 already proven
```

Nothing in r1939 counted as already proven: `main`'s merge changed the inputs of every item. All three ran native only, as by default. The gates are correctness gates; their wall times are not a measurement of the changes, since each ran beside other agents' work on a host whose configuration differed between r1714 and the other two.

## 19. Alternatives considered

**For elastic jobs (CTK-041 design §8):**

- **A pool inside each runner that reads the allowance before each item.** Every runner would change, and the corpus runners' compile phase would stay serial. Batches need no runner change and parallelise every phase.
- **Kill on shrink, at once.** This loses the work of every item in flight. Letting batches finish costs nothing when items are short, and the 60-s stop bounds the overrun when they are not.
- **A lower CPU priority for extras** (`nice`, `SCHED_IDLE`). With autogroup on, as it is on uu, a nice value orders processes only within one session, and `SCHED_IDLE` tasks in a job's own autogroup still get that group's full share. The cgroup CPU controller that would make priorities work is not delegated to the user on uu (CTK-040 §5). Taking extras back is the mechanism that works.
- **Always grant `upTo`, and preempt when work arrives.** Preemption stops a whole job and loses its in-flight items; extras are cheaper to take back.

**For two timing CPUs (CTK-042 design §5):**

- **A second CPU in group 3** (CPU 13 beside 15). The gate keeps 12 cores, but the two runs share one L3.
- **Group 2 borrowed only while two runs are queued.** This needs running jobs moved off the group and the host's capacity changed mid-run. The hold that was built does both, for every timed run rather than only the second.
- **The scheduler assigns the CPU.** That needs another field in the job and an executor that tells `timed.sh`. The locks already decide, and they also cover runs started outside the gate.

CTK-036's design, written the same day, had listed a second timed lane (its term for a second timing CPU) as its D7, "an option, with its cost": the gate's share of uu dropping from 12 cores to 8, and a calibration first, timing the same workloads on CPU 15 with the second lane idle and measuring. CTK-042 took the option, and the hold removes the permanent cost. The calibration D7 asked for was not run; the user also chose not to calibrate the two CPUs' boost clocks (§11).

## 20. What is left

- **Elastic grants are rarely made in a busy gate.** In r1714 none was, and the lowered least made the torture corpus and libc-test slower than their old fixed widths. The design's last step, measuring jobs' run times and requests' latency on an idle uu before and after (CTK-041 design §10, step 5), has not been done on the 16-core configuration, and §9's comparison with the old fixed widths is loose.
- **No per-job memory cgroups.** Memory is still planned from summed RSS, which counts shared pages per process. CTK-040's deferral stands: uu delegates the memory controller, and a scope per job would give exact accounting, but a limit turns a misprediction into a killed test.
- **Proposed, not done:** an approximate timing class, and building a timed run's benchmarks while the previous run measures. Neither is part of PR #42. The second matches CTK-036's D1, which moves the build out of the timed job into an ordinary job that does not hold `timing`, so that other timed runs may measure meanwhile.
- **Comparisons across the two timing CPUs are not refused.** The results record the CPU (`timing.cpu`, printed in the report's Timing line), and the state file its clock. The one measurement of the same build on both CPUs so far, two rounds, put fib 2.5 % apart on CPUs 15 and 11. Nothing in `tools/bench` keeps two runs from different CPUs out of one comparison; the reader of a comparison checks the CPUs.
- **The transition window.** Until every worktree has rebased past CTK-042, an old tree's timed run can re-pin gate processes into CPU 11's group while a new run measures there (§12).

## Key points

- An elastic job is granted workers beyond its least only while no other ready job of its architecture waits; a job sized at its start takes at most half of what is spare, since a later arrival may wait behind its extras. In a busy gate no extras are granted at all.
- A batched suite is parallelised by running several processes of its unchanged runner, each on a subset of `GATED_ITEMS`, which also parallelises a serial phase such as the torture corpus's compile.
- A shrink starts no new batch, then after 60 s stops the youngest and requeues only its unreported items, so no item is lost or reported twice; the scheduler shrinks before it preempts.
- `node --test` sizes itself from the CPUs it can see, so a floating job ran up to 23 files at once; `CTK_TEST_JOBS` passes the gate's grant as `--test-concurrency`, because `NODE_OPTIONS` may not carry it.
- uu's two timing CPUs are in different L3 groups so two runs do not share a cache; the lock file decides the CPU, and CPU 15's lock keeps its old path so old and new scripts exclude each other.
- A timed run takes 4 cores off the gate's capacity for as long as its job runs, and its group's CPUs only from when it takes its lock; the gate has 16 cores the rest of the time.
- Every full timed run had been killed once by a 20-minute timeout; the timeout is now 60 minutes.

## Sources

- Pull request: `gh pr view 42 --repo go-go-golems/compiler-toolkit` (summary and gates).
- Worktree `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/elastic`, branch `ctk-042/two-timing-cpus` at 2d7ae1e. Commits after `origin/main`: e32ff3f (CTK-041 design), 1027018 (elastic jobs, 45 files, +902 −87), 41809df and 843353a (CTK-041 diary: baseline, batched torture), 7025744 (CTK-042 design), 6ce458b (two timing CPUs, 17 files, +292 −92), 83b96dc (the hold, 19 files, +327 −74), 8722866 and 2d7ae1e (diaries), merges 8418f75, 40407a8 and 309d12f; CTK-040's commits are in the CTK-040 report.
- Tickets under `ttmp/2026/12/08/`: `CTK-041--elastic-jobs-…/design-doc/01-elastic-jobs-design-and-implementation-guide.md` and `log/01-diary.md` (§1–4); `CTK-042--two-timing-cpus-…/design-doc/01-two-timing-cpus-design-and-implementation-guide.md` (§0–6) and `log/01-diary.md` (§1–7).
- Code: `tools/gate/src/scheduler.ts` (`extrasAllowed`, `tryStart`'s elastic loop, `regrant`, `resize`, `holds`, `cap`, `quietCap`, `held`, `predict`), `tools/gate/batches.ts`, `tools/gate/job.ts`, `tools/gate/src/use.ts`, `tools/gate/src/hostd.ts` (`timingLocks`, `l3Group`, `withoutHeld`, `heldGroups`, the `resize` op, the job start), `tools/gate/src/remote.ts`, `tools/gate/src/deploy.ts`, `tools/gate/config.ts`; `tools/uu/timed.sh` (`away`, `repin`, the lock loop), `tools/uu/setup.sh`; `.gate.d/01-hosts.ts`, `.gate.d/10-suites-packages.ts`, `.gate.d/30-suites-c.ts`, `.gate.d/50-campaigns.ts`.
- Tests: `tools/gate/test/elastic.test.ts`, `test/timing.test.ts`, `test/remote.test.ts`.
- Docs: `tools/gate/docs/user-guide.md` (§3.1, §7.2, §7.5, §9.3), `scheduler.md`, `config-api.md`, `db.md`, `cli.md`; `tools/uu/README.md`.
- CTK-036's design (branch `ctk-036/timing-design`, `ttmp/2026/12/08/CTK-036--…/design-doc/01-…md`): D1 (§10) and D7 (§16).
