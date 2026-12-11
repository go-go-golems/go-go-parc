---
title: "Elastic timing: a timed benchmark run as a build and one item per workload, spread over timing slots that open when the gate is idle"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/gate-043
branch: ctk-043/elastic-timing
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/63
tickets: [CTK-043]
tags: [compiler-toolkit, gate, scheduler, benchmarks, timing, project-report]
status: open
---

# Elastic timing

The compiler toolkit's benchmarks are measured on uu, a 16-core Ryzen 9 3950X that is also the machine every agent's
tests run on. The test scheduler there, gated, gives a timed benchmark run a **timing CPU**: one hardware thread whose
L3 group (four cores sharing a 16 MB L3 cache) is kept free of other work while the run measures. Before this ticket
uu had two such CPUs, 15 and 11 (CTK-042), and a timed run was one job that held one of them from its first compile to
its last measurement. On 2026-12-11, with three build agents each sending several timed runs, those runs waited a mean
of 17.8 minutes for a timing CPU while most of uu's other cores were idle. CTK-043 makes timing elastic: a timing
request is now a build, run once on the gate's ordinary cores, followed by one short job per workload, and each of
those jobs takes whichever **timing slot** is free. A third slot, CPU 7, opens only when the gate has nothing else to
run.

> [!summary]
> - **Wall time:** the same selection (13 kernels and 8 program projects, three builds, three rounds) ran 30.2
>   minutes as one job on one timing CPU earlier the same day (r3700, after 36.6 minutes in the queue) and 11.8
>   minutes as an elastic request on an idle gate (r3849): a 6.1-minute build on a gate core, then 21 items on three
>   slots. Its 120 cells were all correct, and its clang kernels agree with r3700's within 2.2 % on every slot.
> - **What changed in gated:** a host's timing CPUs are slots grouped by L3 group; the first two groups are *firm*
>   (a timed item takes them whenever it is first in the queue, as before), the third is *elastic* (taken only while
>   no other job waits and its four cores fit beside the gate's work). A timing request is a build demand and a
>   measure demand of one job per item.
> - **Two calibrations decided the slots:** two timed processes in one L3 group were rejected (C1: the
>   memory-streaming `sieve` kernel ran 11.8 % slower beside one loop in its group and 16.5 % beside three, against
>   uu's drift threshold of 2.7 %); the three slots in three groups were kept (C2: every C cell within 1.6 % across
>   CPUs 15, 11 and 7).
> - **bling is unchanged:** its X925 cores are reserved by the user for other work, and gated has no timing there.

## 1. Why timed runs queued while uu was idle

A timed run must not share its cache or its core with other work, because the numbers it produces are compared against
runs made on other days. CTK-029 and CTK-042 established the rule that gives this guarantee on uu: a timed run holds
its timing CPU's whole L3 group, so 4 of the gate's 16 cores leave the gate's budget while it runs, and the run itself
uses one hardware thread of those four cores. With two timing CPUs, two runs measure at once and every further run
queues.

The gated job database (CTK-037) shows how that rule behaved as the number of agents grew:

| day (UTC) | timed jobs | mean wait | longest wait | mean run |
|---|---:|---:|---:|---:|
| 12-08 | 11 | 1.0 min | 7.1 min | 13.3 min |
| 12-09 | 11 | 2.0 min | 22.3 min | 10.4 min |
| 12-10 | 20 | 6.4 min | 53.1 min | 28.9 min |
| 12-11 | 40 | 17.8 min | 47.5 min | 9.0 min |

Three facts in the same data shaped the design. First, a third of every timed job was not timing. Of 33 timed jobs
whose logs show when `tools/uu/timed.sh` started measuring, 221 of 604 minutes (37 %) went to compiling the benchmarks
first, and during that time the timing CPU and its group sat idle but held. Second, one workload measures in seconds to
minutes: the median per workload was 7 to 80 s, and the longest single workloads (`coremark`, `js/picomatch-many`,
`micropython`) took 374 to 458 s. Third, the rest of uu was mostly idle while timed runs waited: in 1,916 ten-second
samples taken while at least one timed job was queued, the gate's running jobs were charged 4.8 cores on average, and
in 14 % of the samples at least 8 cores were spare.

The agents had already started splitting their own runs by hand (`-k` for kernels, `-p1`, `-p2`, `-p3` for program
groups), and those parts then queued behind each other on the same two CPUs. The splitting was the right instinct; it
needed more places to run and a build that did not hold a timing CPU.

## 2. The shape of a timing request

A timing request is now two demands, which gated's planner makes from the timing family in `.gate.d/50-campaigns.ts`:

```ts
g.timing({
  name: 'bench/timed', minutes: 2, timeout: 30, needs: ['timing'],
  list:  ['bash', 'tools/bench/timing.sh', 'items', '{args}'],
  build: { argv: ['bash', 'tools/bench/timing.sh', 'build', '{label}-{tree}', '{args}'], jobs: 1, minutes: 8, timeout: 90 },
  argv:  ['bash', 'tools/bench/timing.sh', 'measure', '{label}', '{commit}', '{label}-{tree}', '{item}', '{args}'],
  …
});
```

The client runs `list` in the agent's worktree before it submits; each output line is an **item**. For the C
benchmarks an item is one kernel (`kernel/fib`) or one real-world program project (`embench`, `coremark`, `zlib`); for
the JS benchmarks it is one workload (`js/richards`). A project is one item rather than one item per program because
its programs share sources and generated files, and two of them building or running at once in one directory would
interfere.

```mermaid
flowchart LR
  C["client: list → 21 items"] --> B["bench/timed:build<br/>1 job, a gate core<br/>needs timing-host"]
  B --> M1["bench/timed kernel/fib<br/>slot 15"]
  B --> M2["bench/timed kernel/sieve<br/>slot 11"]
  B --> M3["bench/timed embench<br/>slot 7 (elastic)"]
  B --> M4["… one job per item"]
  M1 & M2 & M3 & M4 --> R["~/ctk-uu/results/LABEL.json<br/>merged after each item"]
  style B fill:#eef
  style R fill:#efe
```

The build demand is one job on the gate's ordinary cores. Its need, `timing-host`, only says "a host that has timing
slots", so that the build lands on the machine where the items will run; it holds no slot. It compiles every workload
of the selection into `~/ctk-uu/timing/LABEL-TREE/work`. The measure demand has `maxItems: 1`, so each item is its own
job, and `after: ['build']`, so no item starts before the build has passed. Each item runs
`timed.sh … bench.ts run --no-build --workloads ITEM` against the build's directory, writes
`~/ctk-uu/results/LABEL/ITEM.json`, and then, under a file lock, merges every item finished so far into
`~/ctk-uu/results/LABEL.json` (with `.md`, `.csv` and `.state.txt`). The last item's merge contains all of them, and the
client copies those four files back as before.

Every build and every round of one workload run inside one item, on one CPU, in the same order as before. The ratios a
report is read for (our build against clang's, ours against node's) therefore compare times taken on the same core.
Two different workloads of one request may run on different CPUs; the merged results record that in each cell's `cpu`
field and in each round's `cpu` and `workloads`.

## 3. Slots, firm groups and the elastic group

The host configuration names the timing CPUs by L3 group:

```ts
// .gate.d/01-hosts.ts
timing: { groups: [[15], [11], [7]], firm: 2, holds: 4 },
```

Each CPU is a **slot**; one timed item measures on a slot at a time. A **group is held** while any of its slots is in
use, and a held group takes `holds` cores out of the gate's capacity. The scheduler, not `timed.sh`, now picks the
slot, because it has to know which group an item holds in order to count the cores correctly. Its choice, in
`slotFor()` in `tools/gate/src/scheduler.ts`, is ordered by cost:

1. a free slot in a group that is already held (it costs no further cores);
2. otherwise the first free slot of a **firm** group, one of the first `firm` groups. The host quiets for it exactly as
   it did for a timed run before: preemptible work above the cap is stopped and memory-heavy jobs wait;
3. otherwise a slot of an **elastic** group, only if the group is open.

An elastic group is open when four conditions hold at the moment of the decision: no job of the host's architecture
other than a timed one is queued and ready to run; the host is not paused for CPU pressure; no memory-heavy job runs on
it; and the group's four cores fit beside what the gate is using plus the share kept for tests:

```
max(charged, given) + holds × (groups held + 1) + keep ≤ min(cap, quietCores)        keep = floor(16 × 0.17) = 2
```

Nothing is ever stopped or quieted to open an elastic group, and nothing is stopped to close one. An elastic group
closes by not being refilled: when gate work arrives, the item on CPU 7 finishes its minute or two and no further item
starts there. That is why the items had to be short. When a timed item waits, `explain` says why in these terms:
`timing on uu: every open slot is in use (15: j1, 11: j2); 7 is elastic and closed: j9 test/apps/c waits`.

uu has a fourth L3 group, CPUs 0-3, and the first draft of the design gave it a slot too. The inequality above rules it
out: with three groups held the gate keeps 4 cores, and a fourth group needs its 4 plus the 2 kept, so it could never
open. It was left out of the configuration rather than configured to be always closed.

Two timing requests share the slots through gated's ordinary fairness: each item is a rank-0 job, and among equal ranks
the request with less work done goes first (start-time fair queueing). One detail had to change for that. A timed job is
declared with `cores: 0`, because its slot is not one of the gate's cores, so fair queueing counted no work for any
timed request and broke every tie by request id: the older request took every free slot. The scheduler now counts a
timed job's work as `max(1, cores)`, one slot. The test `two timing requests share the slots` checks that two requests
of eight items each alternate once both have started.

## 4. On the host: the slot variable and the lock

The executor starts a timed item with two environment variables: `CTK_UU_TIMING_CPUS`, every timing CPU in the
configuration's order (`15 11 7`), and `CTK_UU_TIMING_CPU`, the slot the scheduler gave this item. `tools/uu/timed.sh`
takes that CPU's lock file (`~/ctk-uu/.timing.lock` for CPU 15, `~/ctk-uu/.timing.11.lock`, `.timing.7.lock`), waiting
for it only if a run started outside gated holds it. Without the variable it behaves as before and takes the first free
lock. The lock files remain the protocol that the executor reads (from `/proc/locks`) to know which groups are
measuring, so that it starts new jobs on the other CPUs, and that `timed.sh` uses to move running processes off its
group every 5 seconds.

`timed.sh`'s check that its group is idle before it starts now leaves out every timing CPU, not only its own. With one
slot per group this changes nothing; it keeps the check correct if a group ever has two slots.

## 5. Calibration C1: two timed processes in one L3 group

The cheapest way to add slots would have been to put two or four of them in each group already held, since the gate
gives up those cores anyway. Whether that is acceptable depends only on whether a timed process is disturbed by another
one on a different core of the same L3. Calibration C1 measured exactly that, as a gated timing request (r3772, 12:08
to 12:22 local time, CPU 15): a probe set of 8 C kernels (clang -O2) and 6 JS workloads (node and the toolkit's own
compiler), 5 rounds each, timed alone, beside the same workloads looping on one other core of the group, beside them on
all three other cores, and alone again. The SMT siblings stayed idle throughout. The acceptance rule, written before
the run: every cell's median within uu's measured drift of 2.7 %.

| cell | alone ms (spread) | 1 loop | 3 loops | alone again |
|---|---:|---:|---:|---:|
| kernel/sieve clang | 266.2 (5.1 %) | 1.118 | 1.165 | 0.973 |
| kernel/fib clang | 688.8 (1.2 %) | 1.018 | 0.999 | 0.998 |
| kernel/nbody clang | 824.9 (0.0 %) | 1.000 | 1.000 | 1.000 |
| kernel/sha256 clang | 488.6 (0.2 %) | 1.000 | 0.999 | 0.999 |
| js/closures ours | 251.8 (3.1 %) | 0.996 | 1.038 | 0.997 |
| js/arrays ours | 2499.8 (23.6 %) | 0.999 | 1.045 | 1.002 |
| js/richards node | 187.7 (3.1 %) | 0.996 | 1.035 | 0.986 |
| js/splay node | 658.4 (15.1 %) | 0.877 | 1.000 | 0.912 |

The last column is the control. Cells that drift by more than 2.7 % between the two alone runs (`js/splay`,
`js/startup`, `binary_trees`, whose spread alone is 13 to 26 %) cannot decide anything. Among the cells that are stable
alone, the compute-bound kernels do not move at all: they live in L1 and L2, which are per core. `sieve` moves a great
deal. It streams through an array larger than L2, so it depends on the shared L3, and it was 11.8 % slower with one
neighbour and 16.5 % slower with three, while its two alone runs agreed within 2.7 %. The clock stayed between 3775 and
3795 MHz in every condition, so the cause is the cache, not the boost budget. The rule rejected two slots per group,
and each group keeps one.

## 6. Calibration C2 and the demonstration

After the deployment, calibration C2 compared the three slots directly (r3872): the same probe set six times, two
repetitions on each slot, all three slots measuring at once, the gate otherwise idle. The question was whether a
workload's absolute time depends on which slot it lands on, since a split request may put two workloads on different
CPUs.

| cell | median over all (ms) | CPU 15 | CPU 11 | CPU 7 |
|---|---:|---:|---:|---:|
| kernel/fib clang | 688.8 | 1.001 | 0.994 | 1.016 |
| kernel/sieve clang | 270.5 | 1.000 | 1.005 | 0.993 |
| kernel/matmul clang | 470.9 | 0.996 | 1.001 | 1.000 |
| js/richards ours | 1767.4 | 0.999 | 1.000 | 1.000 |
| js/closures ours | 247.6 | 0.996 | 0.989 | 1.005 |
| js/splay node | 473.0 | 1.012 | 0.992 | 1.031 |
| js/splay ours | 916.6 | 1.004 | 1.004 | 0.953 |

Every C cell is within 1.6 % across the slots, and every JS cell whose own spread is under 2.7 % within 1.1 %. Only
`js/splay` is further off on CPU 7, and its two repetitions on that one CPU differ by up to 9 % (466.3 and 509.2 ms for
node), so the deviation is the cell's noise, which the same rule as in C1 sets aside. The three slots stay.

The demonstration was the same selection as a run from earlier that day. r3700, track A's
`--workloads kernels,programs --builds clang,ours,ctkc --rounds 3`, had waited 36.6 minutes and then run 30.2 minutes
as one job on CPU 11: 7.8 minutes of build on the timing CPU and 22.4 minutes of measurement. The elastic request r3849
listed 21 items, built for 6.1 minutes on one gate core, and then ran its items three at a time:

```
uu (x64): up, executor connected; may use 4 of 16 cores (timing holds 12: slots 15, 11, 7), 0 charged; …
  j3851 bench/timed @x64, 1 items, timing slot 15, 0 cores, 7 s, for gate-043
  j3852 bench/timed @x64, 1 items, timing slot 11, 0 cores, 7 s, for gate-043
  j3853 bench/timed @x64, 1 items, timing slot 7, 0 cores, 7 s, for gate-043
```

The 21 items took 10 to 92 s each, 16.9 minutes in all, and about 5.7 minutes of wall time on the three slots. The
request ended `PASS after 11.8 min` with 120 cells, all correct, and its clang kernels within 2.2 % of r3700's on each
of the three CPUs. On a busy gate, with only the two firm slots open, the same request would run for about
6.1 + 16.9 / 2 ≈ 14.5 minutes; that is still half of r3700's 30.2, because the build no longer holds a slot.

C2 also showed something outside this ticket's scope. C1's "alone" condition ran on CPU 15 with its group idle, but
while the gate ran about 10 cores of other agents' tests in the other groups; C2 ran with the gate otherwise idle. The
C kernels agree between the two within 2.4 %. The JS cells do not: they were 2 to 39 % slower in C1 (`js/splay` 1.39
and 1.35, `js/startup` 1.21 and 1.27, `js/arrays` ours 1.135), with the clock unchanged. JS timings depend on load
outside the L3 group, which the group rule does not isolate; memory bandwidth, the shared I/O die and the SMT siblings
outside the group are the candidates. This has been true of every timed run since CTK-029, and it needs a calibration
of its own.

## 7. Compatibility breaks

The user's rule for this work was to break compatibility wherever that made the design simpler, with every break
listed:

1. A host's `timing: { cpus, holds }` is now `timing: { groups, firm, holds }`; the old form is refused when the
   configuration loads.
2. The scheduler's `HostSpec.exclusive.timing` and `HostSpec.timingHolds` are gone; `HostSpec.timing` replaces them.
3. A timing request is a build job and one job per item, not one job. The job database's older `bench/timed` jobs (one
   per request) are not comparable with the new ones (one per item); the first estimates are therefore too long (r3849
   was predicted at 1 h 45 min).
4. The timing family's inline shell script is gone; `tools/bench/timing.sh` replaces it, and the family declares
   `list`, `build` and an `argv` with `{item}` and `{tree}`.
5. Results are `~/ctk-uu/results/LABEL/ITEM.*` plus their merge `LABEL.*`, with `cpu` on cells and rounds; the CSV the
   dashboard reads is unchanged.
6. `bench.ts run --no-build` reuses program builds instead of rebuilding them.
7. Trees from before the change still submit the old single-job request. It runs, but its `timed.sh` ignores
   `CTK_UU_TIMING_CPU` and takes the first free lock of `15 11 7`, which may not be the slot gated counted for it. The
   locks still keep two runs off one CPU, and the re-pinning still keeps other work off the group it measures on.

## 8. What went wrong on the way

- The enforced checkpoint caught an undeclared read: `test/timing.test.ts` runs `tools/bench/timing.sh` with a stub
  `node`, and tools/gate's suite did not declare that file, so all 29 of its items failed with
  `read outside its inputs: tools/bench/timing.sh` (r3796). The suite declares it now.
- The first request on the deployed gate (r3823) never started its build: the planner gave the build demand no `run`
  (where the gate is in the tree), the server refused it as an infrastructure failure three times, and uu took no jobs
  for 2 minutes. The gate had no other request at the time. The scheduler tests drive `Scheduler` directly and never
  pass through the server's start, which is how the omission got past them; the planner test now checks that every
  demand carries its family's run.
- At the deployment bling.local stopped resolving. `server up` copies the code to every host before it starts the
  server, so it stopped with the server down; the server was started on uu with `server up`'s own command line, from
  the code already copied there. bling's executor runs its previous copy of the code until the next `server up`.

## 9. bling

bling's timed AArch64 runs use CPU 7, a Cortex-X925, under `~/ctk-arm64/.timing.lock`, started by hand. Gated has no
timing on bling, and the X925 cores (CPUs 5-9 and 15-19) are reserved by the user for other work and for timing. Adding
elastic slots there would give the gate cores the user kept out of it, which is the user's decision rather than this
ticket's. Nothing in the new design is specific to uu: the item split and the build off the slot apply unchanged on
the day bling gets gated timing.

## 10. Verification

- tools/gate's tests: 279 of 279 locally; `test/timing.test.ts` has 16 tests (the configuration, the slot environment,
  firm groups quieting the host, elastic groups opening and closing, items of one request spread over three slots, two
  requests alternating, a two-slot group held once, a restored job without a slot, build before items, the planner's
  demands and their runs, the client's lister, the repository's timed commands with a stub node).
- tools/bench: two new tests, for `combine(…, { parts: true })` and `items`.
- The narrowed checkpoint on the final code, `test/tools/{gate,bench,bench-js}` and `typecheck/tools/{gate,bench,bench-js}`
  on x86-64: r3880 PASS, 34 of 34 required items.

## 11. Where things are

- Design and implementation guide: `ttmp/2026/12/11/CTK-043--elastic-timing-…/design-doc/01-elastic-timing-design-and-implementation-guide.md`
- Diary: `ttmp/2026/12/11/CTK-043--…/log/01-diary.md`
- Scheduler: `tools/gate/src/scheduler.ts` (`slotFor`, `elasticClosed`, `slotUse`, `width`)
- Planner and client: `tools/gate/src/plan.ts`, `tools/gate/src/cli.ts` (`timingItems`)
- Executor: `tools/gate/src/hostd.ts` (`CTK_UU_TIMING_CPU`)
- Timed commands: `tools/bench/timing.sh`, `tools/uu/timed.sh`
- Results merge: `tools/bench/results.ts` (`combine(…, { parts: true })`)
- Calibration scripts: the ticket's `scripts/01-calib-in-group.sh`, `04-calib-across-slots.sh`, `05-calib-across-slots-report.js`
