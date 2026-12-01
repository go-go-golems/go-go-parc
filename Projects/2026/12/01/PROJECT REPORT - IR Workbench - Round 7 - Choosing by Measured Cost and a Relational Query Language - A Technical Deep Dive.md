---
title: "Round 7: choosing by measured cost and a relational query language"
aliases:
  - IR Workbench, report 23
  - IR Workbench round 7 (IRWB-122 to IRWB-141)
tags: [project, compiler, ir, translation-validation, framework-design, autotuning, query-optimization, agents]
type: project
status: active
created: 2026-12-01
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-122
tickets: [IRWB-122, IRWB-123, IRWB-124, IRWB-125, IRWB-126, IRWB-127, IRWB-128, IRWB-129, IRWB-130, IRWB-131-A, IRWB-131-B, IRWB-132, IRWB-133, IRWB-134, IRWB-135, IRWB-136, IRWB-137, IRWB-138, IRWB-139, IRWB-140, IRWB-141]
branch: research/r5
git_tags: [p5-done, q1w0-base, r7w1-base, r7w2-base, r7w3a-base, r7w3b-base, r7w4a-base, r7w4b-base, r7w5-base, r7-done]
base_revision: 328d70e
wave_bases: [1b9f7f6, c34050e, c8bcaaf, 1d73f5f, d926d62, 5b35ffa, e4afd7d, 5e71896]
source_revision: 2b93f08
done_revision: ceed59d
---

# Round 7: choosing by measured cost and a relational query language

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after its obligations, the checks that compare the candidate with what it was made from, have established that it means what its input meant. Steps compose into a *chain*, and a chain's *certificate* states which relation holds between the program the chain started from and the one it produced, and with what evidence. Until this round two compilers ran on the framework: **Typed**, a small statically typed language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Phase 5 - One Spelling per Concept, the Public Barrel, One Runner, Evidence Only and Obligations as Checks - A Technical Deep Dive]], closed the consolidation round at tag `p5-done` (`328d70e`). Its design said to stop consolidating there and let the round 7 clients pull in the deferred work. This report covers round 7: two clients built at the same time, from `p5-done` to `r7-done` (`ceed59d`), 95 commits on `research/r5` on 2026-12-01, under the coordinator tickets IRWB-122 and IRWB-123 and the lane tickets IRWB-124 to IRWB-141.

The first client is **T7**, autotuning Tix's CUDA schedules by measured GPU time. It needed three things the framework lacked: a chain term that runs several checked alternatives and keeps one by a cost (`choose`), a chain term whose parameter is decided from its input (`bind`), and evidence for a statement of the form "A is faster than B on this device for this workload". The second client is **Q1**, a small relational query language on the framework, which needed bag equality as the relation between plans, a cost-based plan choice and a view of plans in the workbench. The user asked for both in one sentence: "ok, buid both. Create docmgr ticket and design documents if necessary, then impement, commit at appropriate intervals and keep a detailed diary as you work".

Section 1 defines the vocabulary and the request. Sections 2 and 3 are the two intern guides; section 4 is the merged plan. Section 5 explains `choose` and `bind` as framework terms, including the blind review that chose between two implementations. Section 6 is the autotuner and its results on the GPU. Section 7 is Q1 end to end. Section 8 is the census and the cleanup wave, section 9 how the round was run, section 10 the numbers, and section 11 what comes next.

> [!summary]
> - **`choose` and `bind` are now framework terms.** `choose(id, alternatives, cost)` runs every alternative on the same input, drops and records the refused ones, measures the accepted ones together, and leaves the first accepted alternative (the *incumbent*) only for a comparison whose verdict is `holds`. Its record, a `ChoiceRecord`, sits in the certificate beside the meaning evidence, not inside it. Exact costs compare by value with `proved` evidence; sampled costs compare by a Hodges–Lehmann estimate with Moses' interval at looks of 5, 10 and 15 samples, alpha 0.05 and a 2% margin. Observations are stored by key, so a choice replays from its record alone. `bind` decides a step's parameter, or with C1's dependent form the whole step, from the step's actual input.
> - **The autotuner found gains in splits, never in fusion, at full shapes.** At the corpus's full shapes on the GB10 it kept today's default on softmax, mlp and matmul and chose a split on layernorm (`default+mean=8`, 0.915 of the default's time in a fresh 15+15 session) and attention (`default+out=256`, 0.909). The default greedy fusion was beaten at reduced shapes (mlp by 15%) but never at full shapes. A second layernorm split looked about 10% faster by median and stayed `unknown` through three looks, so it was not taken.
> - **Q1 runs end to end on the framework.** A SQL subset with three-valued NULL is bound to a logical IR, rewritten by nine verified rules, reordered by DPccp as a framework `decision`, lowered to a physical IR and executed with counted work. Bag equality is not a new relation: it is `exact` on one observation, `query.result`, with `within` for float sums added in arrival order. The cost table equals counted work exactly given true row counts. `choose` picks among three strategies by estimate or by counted work, and on the star schema the two costs chose differently. The workbench shows the plans, the certificate and the choices.
> - **The framework grew because two clients needed vocabulary.** Framework lines 12,723 → 13,797, declarations 369 → 397, public barrel 192 → 204; `src/query` is 6,169 new lines; tests 24,798 → 30,403 lines. Every CPU suite passed at every merge, the baselines printed `no differences` throughout, and the GPU suites passed 33 of 33 at the end.

## 1. What round 7 was for

### 1.1 The vocabulary

The report depends on the following terms. The new terms of the round (`choose`, cost, observation, session, incumbent, look, `ChoiceRecord`) are developed in section 5.

| Term | Definition | Where, at `r7-done` |
|---|---|---|
| **transformation** | Versioned code that turns an input artifact into a candidate, with declared `needs`, `requires`, `ensures` and `preserves`. An application of it publishes the candidate (`accepted`), changes nothing (`unchanged`), or refuses (`ineligible`, `rejected`, `undecided`). | `passes/transformation.ts` |
| **`Evidence`** | What a check established: a claim, a verdict (`holds`, `fails`, `unknown`), a strength (`proved` > `sampled` > `declared`), a method, premises, optional counts and `detail`. | `check/evidence.ts` |
| **relation** | What a step claims about its candidate: `exact` (an observation is equal) or `within` (within a named bound), on a named *observation*, anchored at the step's input or the chain's origin. | `relation.ts` |
| **chain term, certificate** | A `step`, a `seq` of terms or an `attemptStep`; round 7 adds `choose` and `bind`. `run` and `runSync` drive a term and return the outcome plus a certificate: origin, result, composed relation, evidence, one report per step and, new this round, `choices`. | `strategy/chain.ts` |
| **decision** | A transformation in which untrusted code proposes a plan, `eligible` validates it, `prepare` applies it and `conforms` checks the candidate realizes it. | `passes/decision.ts` |
| **analysis** | A cached computation on an artifact, computed through an `AnalysisManager` when a transformation names it in `needs`. | `contracts/` |
| **differential** | A check that runs a baseline and a subject on generated cases and compares outcomes. Its verdicts are reused process-wide under a subject key. | `contracts/differential.ts` |
| **lane, wave, cell** | A lane is one unit of work with its own ticket and files. Lanes that touch disjoint files run in parallel as a wave from a tagged base. A cell is one coding-agent configuration running one lane in its own git worktree; the coordinator merges cells by cherry-picking. | IRWB-039's launchers |
| **scorer** | The coordinator's script that checks a finished cell against its wave's base: build, `tsc`, formatting, assertion lines removed, baselines, every suite. | `IRWB-039/scripts/04-score-cell.sh` |
| **baselines** | The regression oracle `IRWB-039/scripts/02-baselines.mjs check`: RV32 image hashes, instruction counts, edit records, CUDA source hashes and `optimizeTix` revisions per corpus program. It must print `no differences`. | `ttmp/2026/11/27/IRWB-039--*/` |
| **census** | The end-of-round list of machinery the lanes found duplicated or in the wrong place, each item with a decision. | `IRWB-122/various/07-census.md` |

### 1.2 The request

At `p5-done` the user asked what to do next. The coordinator had listed the round 7 clients the consolidation design anticipated (T7 autotuning, T12 tensor cores, B2 Candela specialization) and had also suggested a third language as a test of whether the framework's concepts are general rather than shaped by Typed and Tix. The exchange, from the IRWB-122 diary, step 1:

> "what do you think is most interesting? adding new languages maybe? i remember you said something about a query language and oother things"
>
> "or the things you suggested above? T7 T12 etc..."
>
> "what's T7?"
>
> "ok, buid both. Create docmgr ticket and design documents if necessary, then impement, commit at appropriate intervals and keep a detailed diary as you work (using the diary format from the skill)"

The coordinator had recommended T7 first and the query language second, because the query language's cost-based plan choice is a second user of the `choose` that T7 must build, and a concept with two users from different domains is the standing test of whether it belongs in the framework. With both requested at once, the coordinator opened IRWB-122 for T7 and IRWB-123 for Q1 and divided ownership: T7's guide owns the framework additions, and Q1's guide states what it needs from them as requirements and designs its own domain and the bag relation.

Two standing rules shaped the round. **Framework first, theory-grounded:** each framework addition must be domain-independent and come from standard theory (here nonparametric comparison of noisy timings, relational algebra over bags, cost-based plan selection), and general machinery that a lane builds inside a domain is a finding to report, not a feature to keep. **The GPU is exclusive:** one GPU job at a time, run only by the lane or person named for it.

### 1.3 Two guides, one interface

As in every phase of the consolidation round, an intern guide came before any brief. Two Opus guide writers ran in parallel. T7's guide (18,231 words, four probes, 18 findings) took 34 minutes, running one GPU job at a time; Q1's (about 20,960 words, six probes, 18 findings) took 28.

The two guides had to agree on one interface for `choose`. Q1's guide listed ten requirements, I1 to I10; T7's guide committed to an interface in its section 6.9, which already met I2 (exact costs compared numerically, ties to the earlier alternative), I4 (alternatives fully discharged before the choice), I6 (speed beside meaning), I7 (`unknown` keeps the incumbent), I8 (a sampled cost with a domain key) and I10 (barrel names). The coordinator settled five more points for lane 7B before briefing it (diary, step 2): a refused alternative's record carries its refusing *evidence* (I3); the certificate's relation is the *chosen* alternative's, with each alternative's relation in the record (I5); `choose` runs under `runSync` when the cost is exact, because Q1 chooses by counted work, while a sampled cost is asynchronous only (I1); `bind` records the decided value in the step's report (I9); and 7B adds relation validation to `step()`, since it owns `chain.ts` (Q1's D9).

## 2. The T7 guide: what the measurements showed

### 2.1 What was hand-tuned

A Tix program is a few statements in index notation, such as `y[i,j] = sum(k) a[i,k] * b[k,j]`, and the compiler turns one function into one CUDA translation unit with one or more kernels. Between the program and the CUDA text sits a *schedule*: which statements share a kernel (*fusion*), how a contraction's loops are tiled, whether a reduction is split into chunks that run in parallel (*split-k*, and *split-max* for a maximum), and whether a split reduction uses a warp's 32 threads. None of these changes what the program computes beyond what its checks allow; all of them change how fast it runs. Before round 7 each was chosen by a hand-written rule whose thresholds came from earlier measurements copied into source comments, and the width of a split was not chosen at all. T7's guide fixed three properties of the task: correctness is never decided by time (every candidate passes the same `tensor.cuda-meaning` check a default lowering passes, bit for bit on the GPU, before it is timed); a choice is evidence, with a verdict, a strength and counts; and the mechanism belongs to the framework, because choosing among alternatives by a cost is not about tensors.

### 2.2 The four probes

| Probe | Where | What it found |
|---|---|---|
| 01, noise and cost | GPU | Most samples lie within 0.2–1.1% of the median, but about one sample in ten is 5–18% slow, and softmax drifted about 2% between two levels within minutes. One call costs 2.1–4.0 s, mostly transport; a meaning check costs 2–3 s, or 17 ms when cached. Twenty cases in one call take 4.4 s instead of 42 s. |
| 02, separation | CPU | Three samples per side can never decide at 95%; five to seven separate a 5% difference. |
| 03, the knobs | GPU, 39 candidates, all passing `tensor.cuda-meaning` | Today's greedy fusion was never beaten: other partitions were 1.26–2.26× slower, and `fuse: false` 2.1–5.7×. Split widths per statement gave layernorm 0.82, attention 0.89, softmax 0.99 and mlp 1.01 of the default; a split where the grid is already full lost 21–32%. Per-statement effects nearly add up. |
| 04, the rule | CPU | In null trials the proposed decision rule never left the default; it found a 5% faster alternative in 99–100% of trials. Replayed on probe 03's samples, it chose the split on layernorm and attention and kept the default on softmax and mlp. |

The diary summarizes: "Its probes changed what T7 is: the default schedule is hard to beat, and the gain is in split widths per statement." Two findings were blocking. **F1:** the lowering could not be given a schedule; `lowerTix` always ran the rule, and `fuse: false` also turned tiling off, so the alternative "every statement alone, tiled by rule" could not be expressed, and lane 7C-1 had to come first. **F15:** every CUDA hash in the baselines depends on the schedules, so moving the schedule onto the chain (7C-2) must leave the baselines at `no differences`. Other findings shaped the design: a sample is the whole program's time, so per-statement choices are visible only through it (finding 2); layernorm's fused rows kernel alternates between two levels within one process (finding 4); drift within minutes means samples may be compared only within one session (finding 5); and the meaning check's cases are small, so the acceptance must compare a chosen split unit's full-size output with the scalar lowering of the same program (finding 9).

### 2.3 The decisions

| # | Decision |
|---|---|
| T7-1 | A refused alternative is dropped and recorded; with none accepted, `choose` returns the incumbent's outcome. |
| T7-2 | The speed claim goes in `Certificate.choices`, beside the meaning evidence. |
| T7-3 | A Node-only framework entry, `src/framework/node.ts`, for the file store. |
| T7-4 | No per-kernel timing this round: per-statement effects are close to additive, so coordinate descent on program time is sound. |
| T7-5 | `bind` as a decided parameter. |
| T7-6 | Only Tix's schedule moves to a chain term; the plan interpreter stays for Typed's presets. |
| T7-7 | Staged choice (launch-time dispatch, `LaunchSelect`) stays in `src/tensor/`; the design's open item D6 is closed. |
| T7-8 | Hodges–Lehmann estimate with Moses' interval, a minimum effect, Mann–Whitney U as counts. |
| T7-9 | Margin 2%, looks 5/10/15, alpha 0.05, five cases per call. |
| T7-10 | The schedule memo is deleted if scheduling costs under 1 ms per corpus function, otherwise keyed by the plan. |

## 3. The Q1 guide: a third language as a test of the framework

### 3.1 Why a query language

Typed and Tix are weak evidence that the framework is domain-independent, because it was extracted from them and both have the same shape: compile a program, then check that the output computes the same function on generated inputs. Q1 differs in four ways. Its meaning is a *bag* of rows (a multiset, in which a row may occur several times and order does not matter). Its optimizer is cost-based: join order and join algorithm change running time by orders of magnitude and the result not at all. Its rewrites are identities of relational algebra with side conditions, some of which fail once a column can be NULL. And its checks are cheap, because a query and its plan run on small generated databases in microseconds.

### 3.2 The central result, and the probes

**Bag equality is not a new kind of relation.** It is the framework's existing `exact` relation on an observation that is a canonical bag: the result rows encoded as text and sorted. Sorting forgets exactly the order of rows, which is what a bag is, so equality of these observations *is* bag equality. Probe 03 built a logical and a physical plan IR in about 100 lines through the public barrel alone and certified `exact('query.bag')`, `holds/sampled`, for a pushdown followed by a lowering.

| Probe | What it found |
|---|---|
| 00 | The oracle printed `no differences` at the start. |
| 01 | Nine names a third domain needs were missing from the barrel, among them `within`, `composeRelation` and `Term`. |
| 02 | `transformation()` refuses unknown relation kinds, but `composeRelation` treated an unknown kind as `exact` and `step()` did not validate relations, so a chain could certify a relation nobody checked. Two different observations compose to `undefined`. |
| 03 | The bag certificate above. A wrong pushdown is rejected (56 of 200 cases), but reported `fails/sampled`, although a counterexample proves failure. |
| 04 | Relational identities through the standard library's rule verifier: 193,600 cases in 1.7 s. `σ_q(L) ⊎ σ_¬q(L) = L` holds without NULL and fails at the first NULL. |
| 05 | CPU timing at test sizes is noise (90th/10th-percentile spread 2–3×), so Q1's `choose` should use counted work, not wall time. |

A further point of the guide shaped the optimizer: **most of a cost-based optimizer is not `choose`.** Join ordering searches n! orders and physical planning chooses an operator per node; both are standard dynamic programs, and the framework's right shape for them already existed in the *decision*. What `choose` is for in Q1 is the small, top-level choice among a few complete strategies.

### 3.3 The decisions

| # | Decision |
|---|---|
| D1 | A SQL subset as the syntax; relational algebra as the printed form. |
| D2 | NULL with three-valued logic; no outer joins, no subqueries. |
| D3 | `hashagg` sums FLOAT in arrival order under `within`; `sortagg` sums exactly under `exact`. |
| D4 | `ORDER BY` made total by tie-break keys; `LIMIT` requires `ORDER BY`. |
| D5 | An interpreted backend. |
| D6 | Q-W included: a generic plan view in the workbench, plus a CLI. |
| D7 | Plan by estimated cost; `choose` by counted work; wall clock only optionally. |
| D8 | `rewriteInnermost` in the standard library. |
| D9 | The relation validation in `strategy/chain.ts` goes to IRWB-122's chain lane. |
| D10 | Opt-in strength options on the differential (`exhaustive`, `soundCompare`). |

The coordinator's reason for D6: "The user asked to build the language, and one view of plans makes it usable, not only testable."

## 4. The plan: eighteen lanes in seven waves

The coordinator merged the two guides' lanes into one sequence of round waves so that T7's framework lanes and Q1's domain lanes ran side by side. The plan was corrected once (diary, step 4): Q-F needs Q-E2's `cost` planner and Q-W needs Q-F, so they moved to later waves.

| Wave | Lane | Ticket | What it built | Cell |
|---|---|---|---|---|
| 0 | Q0 | IRWB-124 | `model.ts`, the logical IR's validator and adapter | Codex Terra low |
| 1 | 7A | IRWB-125 | `check/compare.ts`, the measured comparison | Codex Sol medium |
| 1 | 7M | IRWB-126 | `framework/measure/`, `framework/node.ts` | Codex Terra low |
| 1 | 7C-1 | IRWB-127 | `CudaLoweringParams.schedule` | Pi DeepSeek Flash xhigh |
| 1 | Q-FW | IRWB-128 | relation validation, differential strength options, `rewriteInnermost` | Codex Sol medium |
| 1 | Q-A | IRWB-129 | parser, binder, printer, 30-query corpus | Codex Sol medium |
| 1 | Q-B | IRWB-130 | values, evaluator, observation, generators, result checks, normal form | Opus |
| 2 | 7B | IRWB-131-A, -B | `choose` and `bind` on the chain | Opus (X); Codex Astra medium (Y); blind review |
| 2 | Q-D | IRWB-132 | rules R1–R9, four rewrite passes, rule verification | Opus |
| 2 | Q-E1 | IRWB-133 | physical IR, executor with counted work, `query.lower` | Codex Astra medium |
| 3a | 7B-P | IRWB-134 | six parts of X ported into Y | Codex Sol medium |
| 3a | Q-E2 | IRWB-135 | cardinality, cost table, DPccp, join order as a decision | Opus |
| 3b | 7C-2 | IRWB-136 | Tix's schedule as a chain term | Codex Sol medium |
| 3b | 7T | IRWB-137 | `src/tensor/autotune.ts` | Opus, with the GPU to itself |
| 4a | Q-F | IRWB-138 | pipeline with `choose`, CLI, star schema | Codex Sol medium |
| 4b | Q-W | IRWB-139 | the generic plan view, `query` projects | Codex Astra medium |
| 5 | C1 | IRWB-140 | framework follow-ups from the census | Opus |
| 5 | C2 | IRWB-141 | Q1 and standard-library cleanup from the census | Codex Sol medium |

The Opus cells ran as Claude Code subagents in worktrees the coordinator created at the wave's tag; the others ran through the Codex and Pi harnesses. The matrix since 2026-11-28 puts design-bearing work on Opus or Codex Sol or Astra at medium effort, small specified work on Codex Terra low, and specified moves on Pi DeepSeek Flash xhigh. 7B ran twice because both clients would be built on it.

## 5. Choosing by measured cost: `choose` and `bind`

### 5.1 The term and the record it leaves

A `choose` term names its alternatives and a cost. Alternatives are terms (a step, a sequence, another `choose`), given as a list or computed from the current artifact by a `Proposer`, untrusted code whose proposals are checked like anything else:

```ts
// src/framework/strategy/chain.ts at r7-done
export interface ChooseTerm {
  readonly kind: 'choose';
  readonly id: string;
  readonly alternatives: readonly Alternative[] | Proposer;   // Alternative = { name, term }
  readonly cost: Cost<any>;
  readonly options: ChooseOptions;                             // { margin?, alpha?, looks? }
}
export type Term = StepTerm | SeqTerm | AttemptTerm | ChooseTerm | BindTerm;
```

The guide designed the record before the interface, because every interface exists to produce it, and fixed three of its properties. **The meaning claim and the speed claim are separate.** If a comparison is `unknown`, the alternative is exactly as correct as before and only the choice falls back to the incumbent; putting the comparison inside the certificate's `all(...)` evidence would turn a correct but undecidedly faster unit into an `unknown` one. **Every alternative is recorded, including the refused ones.** **The record carries the samples**, so anyone can recompute every comparison without the device.

```ts
// src/framework/strategy/chain.ts at r7-done
export interface ChoiceRecord {
  readonly id: string;
  readonly cost: Pick<Cost<any>, 'id' | 'version' | 'unit' | 'kind'>;
  readonly provenance?: Readonly<Record<string, string>>;   // device, workload, protocol (C1)
  readonly proposer?: string;
  readonly options?: ChooseOptions;                          // only when the caller overrode the defaults
  readonly incumbent: string;
  readonly chosen: string;
  readonly reason: 'faster' | 'incumbent-not-beaten' | 'only-one-accepted' | 'none-accepted' | 'pending';
  readonly alternatives: readonly {
    readonly name: string;
    readonly status: Outcome<any>['status'];
    readonly result?: RevisionRef;
    readonly relation: Relation | undefined;
    readonly refusal?: string;
    readonly refused?: Outcome<any>['refused'];
    readonly evidence?: Evidence;
    readonly observation?: Observation;
  }[];
  readonly earlierLooks?: readonly (readonly Observation[])[];
  readonly comparisons: readonly Evidence[];
  readonly looks: number;
}
```

`Certificate` gained an optional `choices` list; `composeCertificate` concatenates the lists, nested records first. The certificate's relation and evidence are the chosen alternative's, composed after any prefix, as if the winner had been written in the chain directly.

### 5.2 What running a `choose` does

```mermaid
sequenceDiagram
  participant C as runChain
  participant R as runChoice
  participant A as each alternative (nested, no store)
  participant K as rank and decide
  participant S as cost.observe
  C->>R: choose on artifact x
  loop every alternative, in order
    R->>A: run term on x; records held in a Branch
    A-->>R: accepted, unchanged, or a refusal with evidence
  end
  alt pending, or an alternative owed
    R-->>C: first usable alternative, reason pending, nothing measured
  else none accepted
    R-->>C: incumbent's own outcome, reason none-accepted
  else one accepted
    R-->>C: that one, reason only-one-accepted
  else two or more accepted
    R->>K: rank(cost, accepted, options)
    K->>S: observe(candidates, n) at each look
    S-->>K: observations, stored or new
    K-->>R: winner, comparisons, looks
    R-->>C: winner's outcome plus ChoiceRecord
  end
  C->>C: winner's held records commit at publication; losers roll back once
```

Four details are deliberate. **Every alternative is fully discharged before any cost is observed**, so on the GPU a candidate is timed only after `tensor.cuda-meaning` held. **A refused alternative is dropped and recorded** with its refusing obligation's own `Evidence`, phase and id (T7-1): candidates come from an untrusted proposer, and a rejection is the checks working. **The incumbent is the first accepted alternative**; if the first proposed one is refused, the burden of proof passes down the list, and the record names the alternative the comparisons were actually made against. **Alternatives publish nothing until the choice is made.** Each runs as a nested chain without a store, its prepared executions held in a `Branch`; the winner's held records are transferred to the chain's normal publication and each losing branch rolls back once. In fused mode, where a chain prepares every step and discharges at the end, a `choose` is a discharge point: the prefix's deferred obligations are discharged before any alternative runs, so a refused prefix is found before any GPU time is spent on it, but nothing is published there, and a fused chain still publishes once. Section 5.8 explains how this design was arrived at.

### 5.3 The laws

The guide stated eight laws; `tests/framework/c7-choose.test.mjs` checks each. Write `a ≡ b` for equal status, result revision, relation and meaning evidence, and certificates equal except for `choices`.

| Law | Statement | What it means or forces |
|---|---|---|
| L1, unit | `choose(id, [a], c) ≡ a` | No measurement; reason `only-one-accepted`, or `none-accepted` with `a`'s refusal. |
| L2, incumbent | The incumbent stays unless a comparison "faster by at least the margin" `holds`. | With a sampled cost: never slower than the default beyond noise; a wrong switch is bounded by alpha. |
| L3, idempotence | `choose(id, [a, a], c) ≡ choose(id, [a], c)` | Equal results share an observation key and are measured once; a self-comparison `fails`. |
| L4, order | Not commutative. | The burden of proof is on the challengers. |
| L5, shared prefix | `seq(p, choose(id, [a, b], c)) ≡ choose(id, [seq(p, a), seq(p, b)], c)` for deterministic `p` | A shared *suffix* does not factor out, because the cost measures the alternatives' results. A GPU time exists only for a CUDA unit, so every Tix alternative must end at the lowering. |
| L6, flattening | With an exact cost and margin 0, nested and flat choices agree. | Fails in general for a sampled cost. |
| L7, modes | Stepwise and fused runs choose the same alternative, given the same observations. | Requires discharge before measurement in fused mode. |
| L8, replay | With a store that holds the session, no new measurement and the same `ChoiceRecord`. | The decision is a pure function of the observations. |

L5 constrained the autotuner most: a choice among fusion groupings or split widths has to be written as a choice among complete pipelines, each ending in its own lowering.

### 5.4 Exact and sampled costs

A cost is what `choose` ranks by:

```ts
// src/framework/measure/cost.ts at r7-done
export interface Cost<T> {
  readonly id: string;
  readonly version: string;
  readonly unit: string;
  readonly kind: 'exact' | 'sampled';
  readonly provenance?: Readonly<Record<string, string>>;
  observe(candidates: readonly Artifact<T>[], n: number): Steps<readonly Observation[]>;
}
```

`exactCost(id, version, unit, value)` wraps a deterministic function of an artifact. `sampledCost({ id, version, unit, device, workload, protocol, key, sample, store, fresh, seed, provenance })` wraps a domain's sampler: the domain writes `key(artifact)` and `sample(artifacts, rounds)`, and the framework owns sessions, interleaving and the store.

**Exact costs** are compared by `compareExact`, which answers `holds` when `a · (1 + margin) < b` and `fails` otherwise, with strength `proved`: the claim is about the cost model's computed value. Its premise names the model (`cost query.estimate@1`), because "proved cheaper by the estimate" is not "faster". The decision compares every challenger with the incumbent, and the least qualifying value wins, ties to the earlier alternative; repeated revisions are evaluated once.

**Sampled costs.** The claim is "A is faster than B by at least a margin m on device D for workload W": the speedup `t_B / t_A` is at least `1 + m`. Every pair of one sample of A and one of B gives a ratio; with 5 samples each there are 25. The *Hodges–Lehmann estimate* of the speedup is the median of these ratios, computed on logarithms so that a ratio and its inverse are treated symmetrically. *Moses' interval* takes the k-th smallest and k-th largest of the sorted log-ratios, with k from the exact distribution of the Mann–Whitney statistic; for 5 and 5 samples, k = 3 gives confidence 0.968 at 95%, and k = 2 gives 0.984 at the per-look confidence the decision uses. `compare.ts` computes the exact distribution by recursion up to 30 samples per side without ties, and a tie-corrected normal approximation otherwise. The verdict:

```ts
// src/framework/check/compare.ts at r7-done, compareSampled()
const sameObservation = a.key === b.key;
const speedup = sameObservation ? point(1) : hodgesLehmann(a.values, b.values, confidence);
const { less, greater, ties } = mannWhitneyCounts(a.values, b.values);
const threshold = 1 + margin;
const reaches = (ratio: number) => ratio > 1 && ratio >= threshold;
const verdict: Verdict = reaches(speedup.lower) ? 'holds' : reaches(speedup.upper) ? 'unknown' : 'fails';
// counts: { unit: 'pair', holds: less, fails: greater, unknown: ties }; strength 'sampled'; method 'hodges-lehmann/moses'
```

If the interval's lower end reaches `1 + m`, A is faster by at least m at this confidence; if even the upper end does not, A is not faster by m; otherwise the samples cannot tell. The pair counts are the Mann–Whitney U, so the test is visible in the record. The guide's reasons for this test come from probe 01: a mean is pulled by the one-in-ten slow sample, while one slow sample changes U by at most n; a bare Mann–Whitney test has no effect size, and a 0.3% difference is not worth a different schedule; a bootstrap interval is approximate at small n and depends on a seed, while Moses' interval is exact under its assumption and deterministic, which L8 needs. The assumption, that B's log-times are A's shifted by a constant, is listed as not verified beyond the programs measured.

**The decision procedure** takes samples in looks and compares only the best-looking challenger, the one with the least median, with the incumbent:

```ts
// src/framework/strategy/choose.ts at r7-done, decide(), the sampled branch
const medians = observations.map(o => median(o.values));
let challenger = 1;
for (let i = 2; i < medians.length; i++) if (medians[i] < medians[challenger]) challenger = i;
const evidence = compareSampled(observations[challenger], observations[0], {
  margin: options.margin ?? 0.02,
  confidence: 1 - (options.alpha ?? 0.05) / (options.looks ?? defaultLooks).length,
  premises,
});
return { winner: evidence.verdict === 'holds' ? challenger : 0, comparisons: [evidence],
         decided: evidence.verdict !== 'unknown' };
```

`rank` runs the looks at 5, 10 and 15 samples per alternative and stops at the first `holds` (switch) or `fails` (keep the incumbent); an `unknown` at the last look keeps the incumbent. Alpha is split over the looks by Bonferroni, so each look tests at 1 − 0.05/3 ≈ 0.983. The 2% margin comes from probe 01's drift between two levels 2% apart; it also absorbs the selection effect of testing the best of several challengers, and probe 04 found no wrong switch in its null trials even with eight challengers. Lane 7A replayed probe 02's 2,000 seeded trials per cell through the library: all 105 cells away from the 1% margin agreed with the guide's table within one trial.

Three real comparisons from the full-shape acceptance run (section 6.5) show the three verdicts. Each line gives the choice, the chosen alternative with its reason, the medians in ms, and the verdicts with their intervals:

```text
tix.autotune.softmax.schedule: default (incumbent-not-beaten, 1 looks) | default 0.38624; unfused+tiled 0.7889;
  p:m|e,s,y 0.53158; p:m,e|s,y 0.4823; p:m,e,s|y 0.488; p:m|e|s,y 0.69133; p:m|e,s|y 0.69846; p:m,e|s|y 0.58934
  | fails [0.788, 0.811]
tix.autotune.attention.width.out: out=256 (faster, 1 looks) | none 0.18368; out=8 0.41395; out=32 0.19552;
  out=64 0.17568; out=256 0.16522 | holds [1.068, 1.122]
tix.autotune.layernorm.width.variance: none (incumbent-not-beaten, 3 looks) | none 0.15594; variance=8 0.1431;
  variance=32 0.13962; variance=64 0.14317; variance=256 0.14451
  | unknown [0.931, 1.231] unknown [0.940, 1.166] unknown [0.994, 1.174]
```

For softmax the best challenger, `p:m,e|s,y`, has a speedup interval wholly below 1.02, so the comparison `fails` at five samples and the default stays. For attention, `out=256`'s interval lies wholly above 1.02 (estimate 1.108), so it `holds` at five samples and the split is chosen. For layernorm's variance split every interval straddles 1.02, so the choice ends `unknown` after fifteen samples and keeps the incumbent.

### 5.5 Observations, sessions, stores and replay

A GPU time violates the framework's law for a cached query, agreement with a clean run, because running it twice gives two samples. The guide took the standard treatment from *Build Systems à la Carte* (Mokhov, Mitchell and Peyton Jones, ICFP 2018), which calls such a task *volatile*: make its result an input. **Observations are inputs**, stored with a key saying what produced them and never recomputed. **Comparisons and choices are pure functions of observations**, which take microseconds and need no cache.

Because of drift, observations are compared only within a **session**: one interleaved measurement of one set of alternatives, one call per alternative per round in a seeded shuffled order. A session's key hashes the sorted observation keys with the workload, device and protocol strings:

```ts
// src/framework/measure/observations.ts at r7-done
export function sessionKey(keys: readonly string[],
                           context: { workload: string; device: string; protocol: string }): string {
  return sha256Parts([
    JSON.stringify([Array.from(new Set(keys)).sort(), context.workload, context.device, context.protocol]),
  ]);
}
```

`sampledCost.observe` finds the session, takes rounds until every candidate has at least `n` samples, and saves the session. A rerun of the same `choose` on the same device and workload takes no new sample; any change to a key's parts is a miss; `fresh: true` asks for new evidence. `memoryStore()` is the default, so tests and the browser never touch a disk. `fileStore(dir)` writes one JSON file per session atomically and is reachable only through the Node-only entry `src/framework/node.ts`, because the site bundles framework code (T7-3); 7M taught the public-API test that nothing the site reaches may import it.

**Replay** is L8 as a function. C1 added `replayChoice(record)` (census F3), after the autotuner's tests and its acceptance script had each reimplemented it with `decide`. It recomputes each look's comparisons from the first `n` samples of the accepted alternatives' observations, under the record's options or the defaults, and returns the chosen name and the comparisons for the caller to compare with the record. The `earlierLooks` field covers one case: with `fresh: true` each `observe` call starts a new session, the final observations are no longer prefixes of what earlier looks compared, and `rank` records the earlier inputs. C1 also added `Cost.provenance` (F5), copied into each record, because the device, workload and protocol had been visible only inside the session key's hash.

### 5.6 The synchronous driver, and why `pending` is the exception

`run` awaits each step; `runSync` refuses the first step that answers with a promise. Sampling a GPU is asynchronous, so a sampled `choose` must not run under `runSync`, while an exact one must (I1). Under `pending`, the mode in which every step is prepared, its obligations are left owed and nothing is published, the guide had a `choose` return the pending result with reason `pending`. Tix's `cudaSource`, the printer the baselines use, is `applyTransformationSync` with `pending`. A synchronous printer of a term containing a sampled `choose` would therefore fail if the sync refusal applied even when nothing is measured. Neither 7B cell allowed it, both following the brief literally, and the reviewer left it to the coordinator, who decided that a sampled `choose` is allowed under `runSync` when `pending` is set (diary, step 4):

```ts
// src/framework/strategy/chain.ts at r7-done, runChoice()
if (ctx.sync && cost.kind === 'sampled' && !ctx.pending)
  throw new Error(`Sampled cost ${cost.id} requires the asynchronous driver`);
// runSteps is also public: an external synchronous driver must stop before sampling.
if (cost.kind === 'sampled' && !ctx.pending) yield* wait(Promise.resolve());
```

The second line closes a gap the review found: `runSteps` is a public generator, and a caller driving it with `driveSync` directly would otherwise sample synchronously; yielding a promise first makes any synchronous driver refuse there. Under `pending` every alternative is prepared, each status recorded, nothing measured, and the chain continues with the first alternative that has a result. The review's probe now returns `undecided`, reason `pending`, zero samples.

### 5.7 `bind`, and C1's decided step

**The problem.** A decision computed from the *current* artifact becomes the next step's parameter. In Tix the loop plan is decided from the fused schedule, which exists only after the fusion step ran; before round 7 this was a plan with `require` and `binding`, because a chain step's `params` are fixed when the term is built. The guide weighed a continuation `bind(decider, value => term)`, which makes the rest of the term opaque; a named environment, which covers values read by several later steps; and a decided parameter, a step whose parameter is `decider(input)`. Every domain use was "decide from my input, apply with that plan", and no domain plan read a binding anywhere but in the next node (finding 14), so T7-5 chose the decided parameter:

```ts
// src/framework/strategy/chain.ts at r7-done
export interface Decider<S, P, N extends Needs = {}> {
  readonly id: string;
  readonly version: string;
  readonly needs?: N;
  decide(input: Artifact<S>, analyses: FactValues<N>): P | Promise<P>;
}
export function bind<S, P, N extends Needs>(decider: Decider<S, P, N>,
  t: Transformation<S, any, P> | CrossTransformation<S, any, any, P>,
  options?: Omit<StepOptions, 'params'>): StepTerm;
```

The decider is untrusted: the transformation's `eligible` and `conforms` check whatever it proposes. The step's report records `decided: { by, params: <fingerprint>, value }`, so the certificate says which grouping was applied and on whose proposal.

**Tix's schedule as a term.** Lane 7C-2 rewrote Tix's scheduling as `scheduleTerm(plan)`: a `seq` of up to three `bind`s, a fusion decider bound to `fusePass`, a loops decider to `loopsPass` and a warp decider to `warpPass`, run with `runSync`. `strategy.ts` went from 368 to 277 lines; the plan interpreter path, the two plans, the registry and its five algorithms left Tix, and `executeSync` and `StrategyExecutionError` left the public barrel because no domain imports them any more. The interpreter stays for Typed's presets (T7-6). Byte identity held: the baselines printed `no differences`, and the lane's probe hashed 2,640 schedule and CUDA cases to one SHA-256 on both builds. The schedule memo stayed, keyed by the plan, because 7C-1 measured scheduling one function at 0.47–12.1 ms (median 2.43) against 0.011–0.046 ms for a memo hit (T7-10).

**Deciders that read analyses.** Q-E2 found that a decider could not read the run's analysis manager (census F1), so the join planner recomputed cardinality estimates. C1 added `needs` to `Decider`: the chain computes the named analyses on the decider's input through the run's manager, as for a transformation. A decider is an analysis of its input, so this is the existing mechanism applied once more.

**C1's decided step.** Q1's lowering exposed a case the decided parameter cannot express. Its *relation* depends on the planner's choice (`within` when a hash aggregate sums FLOAT values in arrival order), so `lowerStep(module, planner)` builds a transformation whose relation is fixed when the step is built, from the module it will lower. In the optimizer that module is the output of the join-order step, which does not exist when the term is built. Q-F worked around this with a singleton proposer, a `choose` named `query.lower-ordered` with one alternative built at run time, which appeared in the plan view as a choice with one candidate (census W3). `bind(decider, t)` could not replace it, because it sets the parameter of a fixed `t`. C1 added a second form of `bind`, in which the decided value selects the whole step:

```ts
// src/framework/strategy/chain.ts at r7-done
export interface BindTerm {
  readonly kind: 'bind';
  readonly decider: Decider<any, any, any>;
  readonly body: (value: any, input: Artifact<any>) => StepTerm;
}

// src/query/index.ts at r7-done
const lowerOrdered = bind(costPlanner, (choice, input) =>
  lowerStep(input.value, 'cost', { ...planners, cost: () => choice }),
);
```

The diary calls it "the chain's form of monadic bind". The body must return one step, so what runs is still a recorded step with its own transformation, relation and report; the guide's objection to continuations, that they hide the rest of the term, applies only to a body that returns arbitrary terms. Across the four query projects, under both costs, the physical plans, relations and evidence trees were identical to the base; only the lowering's `decided` value and the removed singleton differ. It becomes a plain `bind` once `lower.ts` takes the decided choice as its parameter and claims its relation from it.

### 5.8 The blind review of 7B: Y merged, six parts of X ported

Two cells built 7B from one brief: X (IRWB-131-A, Opus) and Y (IRWB-131-B, Codex Astra medium). Both passed their own tests (15 of 15 and 20 of 20), both scored clean, and with no `choose` in a term both gave certificates identical to `r7w2-base` on 91 of 91 cases. A reviewer agent that did not see the key wrote probes against both builds and cross-ran each cell's tests on the other.

They differed most in publication. The guide had suggested re-running the winner with the store as "the simpler of the two". X did that, and in fused mode published the prefix at the `choose`, starting a new segment. Y held the winner's records and transferred them to the chain's publication. The decisive probes:

| # | Probe | X | Y |
|---|---|---|---|
| D1 | The winner contains a sampled `choose` with a `fresh` cost, with a store | **throws** `[badResult] choose outer: alternative inner gave another outcome when run again to publish it` | accepted, one session |
| D2 | `seq(P, choose([a, c]), REJ)`, fused, with a store | `rejected`, but revisions `["x","p","c+p"]`: **the refused chain left the prefix and the winner published** | `rejected`, revisions `["x"]` |
| D3 | Two alternatives whose obligations hold records | **the loser's record is committed**; the winner is checked twice | only the winner's commits |
| D4 | Recompute a `fresh` cost's comparisons from the record | look 2 **not reproducible** | all three, from `earlierLooks` |
| D5 | `seq(P, choose([inel, a, c]), Q)` under `pending` | continues with `a` | **`ineligible`**: only the incumbent prepared |
| D6 | Fused, refused prefix, sampled `choose` | `rejected`, 0 samples | `rejected` **after 10 samples** |

D1 to D4 follow from X's central choice: re-running the winner repeats every untrusted producer inside it, and a nondeterministic one chooses differently the second time. They mattered to both clients, since the autotuner's final stage is a `choose` over earlier measurements, `fresh: true` is how a caller asks for new evidence, and the acceptance requires choices reproducible from their records. Y's defects were local: D5 and D6, an explicit margin on an exact cost ignored, duplicate names accepted (after which `chosen` named another alternative's artifact), a refused alternative named as incumbent, and a `params` option on `bind` silently replaced. Cross-run after adaptation, X's tests passed 12 of 15 on Y and Y's 12 of 20 on X.

**The decision** (diary, step 4): merge Y, and port six parts of X in lane 7B-P (Sol medium): (1) discharge the fused prefix at a `choose` and stop on a refusal before any alternative runs, keeping records held so the single fused publication stays; (2) under `pending`, prepare every alternative and continue from the first with a result; (3) distinct, nonempty names; (4) an explicit margin on an exact cost; (5) `incumbent` as the first accepted alternative, with `refused` on each refused entry; (6) no `params` in `bind`'s options, and `decide` and `rank` exported for replay. The reviewer's reasoning was that Y's publication and replay machinery is the hard part and could not be ported into X without rewriting X's runner, while X's better edge choices were small. After the port `chain.ts` had 965 lines and `c7-choose.test.mjs` 28 passing tests, and the review's probes passed `fusedAtomicity`, `heldRecords`, `nested` and `L8`, X's D2, D3, D1 and D4. Because this was the last change to `chain.ts` before the autotuner, the coordinator validated with the GPU: every suite, baselines `no differences`, GPU 31 of 31.

## 6. The autotuner

### 6.1 The lowering takes a schedule (7C-1)

Lane 7C-1 (Pi DeepSeek Flash xhigh) fixed F1 with `CudaLoweringParams.schedule`:

```ts
// src/tensor/strategy.ts at r7-done
export interface SchedulePlan {
  readonly fusion?: FusionChoice | 'rule' | 'unfused';  // 'rule' is chooseFusion
  readonly loops?: 'rule' | 'none';                     // 'rule' is chooseLoops
  readonly warps?: 'rule' | 'none';                     // 'rule' is chooseWarps
  readonly split?: boolean;                             // the split-aware decisions
}
```

A plan left out is today's call, byte for byte (36 lowerings compared by content). `{ fusion: 'unfused', loops: 'rule' }` is "every statement in its own kernel, contractions tiled", which on attention measured 0.4171 ms against stage 2's 1.0498 in probe 03. An ineligible `FusionChoice` gives an `ineligible` outcome, which `choose` drops as a refusal. One deviation was documented: after `inline` plus `split-sum`, `warps: 'rule'` prints warp lanes that today's plain strategy never asks for; the lane kept the knobs independent, and the census left the difference (D5).

### 6.2 `gpuTime`

The cost is a framework `sampledCost`:

```ts
// src/tensor/autotune.ts at r7-done, gpuTime() (abridged)
return sampledCost<CudaUnit>({
  id: 'tensor.gpu-time', version: '1', unit: 'ms',
  device: options.device, workload, protocol,
  provenance: { device: options.device, workload: shapes, data, protocol },
  key: unit => sha256Parts([unit.value.source, canonical(unit.value.kernels), options.device]),
  ...(options.storeDir !== undefined && { store: fileStore(options.storeDir) }),
  *sample(candidates, rounds) {
    // one runCudaBatch(source, f, cases, { benchmark: true }) per alternative per round, sequentially,
    // each with `casesPerCall` (default 5) copies of the case; one sample per case
  },
});
```

The observation key is the SHA-256 of the CUDA source, the kernel manifest and the device, so two alternatives that lower to the same unit share an observation (L3). The workload names the shapes, the data generator (`seededRandom(20)` in [−0.1, 0.1]) and the SHA-256 of the encoded case. The protocol names `time_kernels` (CUDA events, one warm-up, the median of three launches) and five cases per call, because transport dominates a call's cost. The device string comes from one ssh call to `tools/cuda-remote.mjs --describe` and names the host, the GPU (NVIDIA GB10, driver 580.178.04) and the compiler (`nvcc` 13.0 V13.0.88, `-O3 -arch=sm_121`).

### 6.3 The search: stages S and W, and a final run

```mermaid
flowchart TB
  P["program, fn, shapes"] --> S["stage S: schedules of the same program<br/>default (incumbent), unfused+tiled, up to 8 partitions"]
  S --> W["stage W: one choose per reduction statement<br/>none (incumbent), split at 8, 32, 64, 256 below its extent"]
  W --> F["final: stage W result (incumbent) against stage S winner,<br/>from program.current"]
  F --> R["program revision, SchedulePlan, CUDA unit,<br/>certificate with every ChoiceRecord"]
```

Every alternative of every stage is a complete pipeline ending at `tensor.lower-cuda` (L5), so `choose` runs the GPU meaning check before the cost sees the unit. **Stage S** chooses a schedule for the unchanged program: `default` (the lowering with no plan, today's unit), `unfused+tiled`, and up to eight other contiguous fusion partitions, fewest kernels first; `p:m,e|s,y` names softmax with `m` and `e` in one kernel and `s` and `y` in another. **Stage W** is coordinate descent over split widths, one `choose` per reduction statement in order, from the current best program: `none`, or the statement split (`split-k` for a sum, written `mean=8`; `split-max` for a maximum, written `m^8`) at each width below its extent. That is |widths| + 1 alternatives per statement instead of (|widths| + 1)^statements, exact when per-statement times add, which probe 03 found close to true. **The final run** compares stage W's result with stage S's winner from `program.current`, and yields one certificate for the chosen path.

The stages cannot be one term: each alternative must end at a unit while the next stage needs the program, so each stage is a separate `run`, and the chosen program is read back from the winner's step reports. The earlier stages' records enter the final certificate by composition with C1's `identityCertificate`, the unit of `composeCertificate` (census F4; before C1 the autotuner copied the certificate's property descriptors). Every stage starts from the result of the one before, so today's default is the first incumbent and every move away from it needs a `holds`.

### 6.4 Results at reduced shapes

Lane 7T (Opus, with the GPU to itself) wrote `autotune.ts`, four CPU tests with a scripted cost, two GPU tests and the guide's acceptance script. The GPU tests passed 2 of 2 in 4 min 44 s: softmax `[1024, 256]` kept the default everywhere, and attention `[256, 64]` chose the partition `p:score|shift,e,z,weight,out` plus `shift^32`. Its acceptance at reduced shapes:

| Program | Autotune time | Chosen | Fresh 15+15, chosen/default | Rerun on the same store |
|---|---:|---|---:|---|
| layernorm `x [1024,256]` | 175.5 s | `default+variance=32` | 0.826 | no new sample, 20.9 s of checks |
| mlp `x [256,64]` | 63.7 s | partition `p:h\|g,y` | 0.849 | no new sample, 30.1 s of checks |

**The greedy fusion rule was beaten at smaller shapes**: on mlp a partition was 15% faster, confirmed in a fresh session, and on attention stage S left the default through a partition. The guide's finding 16 ("today's greedy fusion was never beaten") had been measured at full shapes, so whether it held there was left for wave 5.

### 6.5 Results at full corpus shapes

The coordinator ran the acceptance script at the corpus's full shapes on all five programs (diary, step 7), with the GPU to itself: 29 min 0 s, output and a 124 KB store in `IRWB-122/various/06-acceptance-full/`.

| Program | Autotune time | Chosen | Fresh 15+15, chosen/default (95% interval of the default's speedup) | Item 4: words at full size |
|---|---:|---|---|---|
| softmax `x [4096,1024]` | 367 s | default | — | not a split program |
| layernorm `x [4096,1024]` | 671 s | `default+mean=8` | 0.915 (0.855–0.980) | 4,194,304 elements equal to the scalar lowering |
| attention `q,k,v [1024,64]` | 190 s | `default+out=256` | 0.909 (0.901–0.910) | 65,536 elements equal |
| mlp `x [1024,256]` | 98 s | default | — | not a split program |
| matmul `a,b [512,512]` | 36 s | default | — | not a split program |

All five pass the guide's acceptance items 1, 2 and 5. Every alternative was checked before it was measured and none was refused (item 1). In a fresh session, "default faster than chosen by 2%" `fails` wherever the autotuner switched, and every switch rests on a `holds` comparison (item 2). Replaying the records gives the same choices and comparisons, and a second run on the same store took no new sample (item 5); those second runs took 12.9–68.5 s, spent re-running GPU meaning checks (census F6). Item 3 holds: the autotuner left the default on layernorm and attention, where probe 03 had found faster splits, and kept it elsewhere. Item 4 holds on both split programs.

**Stage S never left the default at full shapes.**

| Program | Best challenger | Its median (ms) | Default (ms) | Verdict, interval |
|---|---|---:|---:|---|
| softmax | `p:m,e\|s,y` | 0.4823 | 0.38624 | fails [0.788, 0.811] |
| layernorm | `p:mean\|centered,variance,y` | 0.24256 | 0.17536 | fails [0.609, 0.771] |
| attention | `p:score\|shift,e,z,weight,out` | 0.19376 | 0.18371 | fails [0.946, 0.962] |
| mlp | `unfused+tiled` | 0.24992 | 0.21786 | fails [0.862, 0.876] |
| matmul | `unfused+tiled` | 0.04592 | 0.04592 | fails [1.000, 1.000] |

The mlp partition `p:h|g,y`, 15% faster at the reduced shape, took 0.43091 ms here, about twice the default. So finding 16 holds at full shapes, and 7T's counterexample is a property of small shapes. The coordinator's reading: the fusion rule is a good default at the corpus's sizes and not at all sizes, so a shape-aware rule or a tuned choice per shape is worth something. **Stage W found the gains:** layernorm `mean=8` at 0.1416 against 0.17245 ms, and attention `out=256` at 0.16522 against 0.18368, each `holds` at the first look. The final run kept both; for layernorm it needed all three looks (`unknown [0.826, 1.112]`, `unknown [0.908, 1.022]`, `fails [0.907, 1.005]`).

### 6.6 Why the variance split stayed `unknown`

Probe 03 had found that splitting both of layernorm's sums gives 0.82 of the default (`mean` alone 0.928, `variance` alone 0.869). At full shapes the autotuner took `mean=8` first, then compared `variance` splits on the program that already had it. Their medians were about 10% lower (0.13962 for `variance=32` against 0.15594), but the comparison stayed `unknown` through all three looks, with intervals [0.931, 1.231], [0.940, 1.166] and [0.994, 1.174]: each upper end above 1.02, each lower end below. The diary's explanation is that at a 2% margin and alpha 0.05 the run-to-run spread is too wide to decide with fifteen samples; the guide had recorded that this kernel alternates between two levels within one process. So layernorm's measured gain is 0.915, not 0.82: one split was decided and the other was not. Attention's 0.909 is close to the probe's 0.89, and the diary reads it as reproducing the probe.

The diary states what this costs: "The sequential test is conservative by design: it left a probably real 10% on the table rather than switch on `unknown`. This is the behaviour guide 6.4 asked for (never slower beyond noise), and it is the cost of that guarantee." It also records the second lesson: an autotuner's verdict depends on the shape it is run at, so reduced shapes are fine for testing the machinery and wrong for drawing conclusions about the fusion rule.

## 7. Q1: a relational query language on the framework

```mermaid
flowchart LR
  SQL["main.sql"] --> P["parse, bind (Q-A)"]
  P --> L0["query.logical r0, the origin"]
  L0 --> RW["four rewrite passes, attemptStep (Q-D)"]
  RW --> CH{"choose query.strategy (Q-F)<br/>estimate or counted work"}
  CH --> OPT["optimizer: joinStep (Q-E2),<br/>then the decided cost lowering (C1)"]
  CH --> SYN["syntactic: cost lowering,<br/>binder's join order"]
  CH --> NAI["naive: nested loops"]
  OPT --> PH["query.physical, executed<br/>with counted work (Q-E1)"]
  SYN --> PH
  NAI --> PH
  PH --> V["plan view (Q-W)"]
```

### 7.1 The language and the catalog

A source file holds table declarations, statistics and named queries. The tables form a catalog shared by every query; the `STATS` lines describe the database the queries are *planned* for, not the generated databases they are *checked* on:

```sql
-- corpus/query/shop/main.sql at r7-done (excerpt)
CREATE TABLE customers (id INT NOT NULL, name STRING NOT NULL, city STRING, PRIMARY KEY (id));
CREATE TABLE orders (id INT NOT NULL, customer INT NOT NULL, amount INT NOT NULL, day INT NOT NULL,
                     PRIMARY KEY (id));
STATS customers ROWS 5000 NDV (city 40) NULLS (city 0.05);
STATS orders ROWS 200000 NDV (customer 4800, day 365) RANGE (day 1 365);

QUERY revenue AS
SELECT c.city, COUNT(*) AS n, SUM(o.amount) AS revenue
FROM customers c JOIN orders o ON o.customer = c.id
WHERE o.day >= 3 AND c.city <> 'Oslo'
GROUP BY c.city
ORDER BY revenue DESC;
```

The subset: `INT`, `FLOAT`, `STRING`, `BOOL`, nullable or not; `SELECT` with expressions, aliases, `*` and `DISTINCT`; `FROM` with comma-separated tables and inner `JOIN … ON`; comparisons, `AND`, `OR`, `NOT`, `IS [NOT] NULL` and `+ - *`; `GROUP BY` with `COUNT(*)`, `COUNT`, `SUM`, `MIN`, `MAX`, `AVG` and `HAVING`; `ORDER BY` and `LIMIT`. Subqueries, outer joins, set operations, window functions and division are deferred with reasons. SQL leaves the order of rows that tie on every `ORDER BY` key unspecified, and a specification that allows several answers needs a refinement relation, not `exact`. So `ORDER BY` is total by definition (D4): the binder appends every output column as an ascending tie-break key, and `LIMIT` requires `ORDER BY`.

Q-A (Sol) wrote the parser (377 lines), the binder (437) and the printer, and three corpus files of ten queries each: `shop`, `uni` (composite keys, a five-table join) and `graph` (self-joins, chains up to six tables). Q-F later added `star`, for 40 queries in four schemas. Q-A found that an integral FLOAT literal such as `3.0` became the number `3` in the IR, so `3.0 * a` with an INT column could be evaluated as INT arithmetic and overflow. The coordinator fixed it at the merge: `lit` gained an optional `type: 'float'`, set by the binder only for such literals, and a test checks that `3.0 * a` with `a = 2^52` evaluates to `3·2^52`.

### 7.2 Two IRs

The logical IR (Q0, `model.ts`) is a tree of relational operators named by node id. A rewrite that moves a node keeps its id, and a node a rule creates gets an id minted from its origin (`n4` gives `n4.1`), so correspondences between revisions follow the ids:

```ts
// src/query/model.ts at r7-done
export type LogicalNode =
  | { readonly op: 'scan'; readonly table: string; readonly alias: string; readonly columns: readonly string[] }
  | { readonly op: 'select'; readonly input: string; readonly pred: Expr }
  | { readonly op: 'project'; readonly input: string; readonly exprs: readonly { readonly id: ColumnId; readonly expr: Expr }[] }
  | { readonly op: 'join'; readonly left: string; readonly right: string; readonly cond: Expr } // inner; TRUE is a product
  | { readonly op: 'aggregate'; readonly input: string; readonly group: readonly ColumnId[]; readonly aggs: readonly Agg[] }
  | { readonly op: 'distinct'; readonly input: string }
  | { readonly op: 'sort'; readonly input: string; readonly keys: readonly SortKey[] }
  | { readonly op: 'limit'; readonly input: string; readonly count: number };
```

A `Query` has a root, its nodes, its output columns and an `ordered` flag: a list if `ORDER BY` is at the root, else a bag. The physical IR (Q-E1, `physical.ts`) renames each operator to its algorithm: `seqscan`, `filter`, `nljoin`, `hashjoin` with a build side, `mergejoin`, `hashagg`, `sortagg`, `hashdistinct`, `project`, `limit`, and `sort`, marked `enforcer` when inserted to give a merge join its order. Both are framework IRs with adapters, so the runner, correspondences and the workbench treat them as they treat Typed's and Tix's.

### 7.3 Reference semantics

Q-B (Opus) wrote the definitional interpreter, `evaluate.ts`, which *is* the meaning of a logical plan. Predicates use Kleene's strong three-valued logic (D2):

```ts
// src/query/values.ts at r7-done
export type Truth = 'true' | 'false' | 'unknown';
export const and = (a: Truth, b: Truth): Truth =>
  a === 'false' || b === 'false' ? 'false' : a === 'true' && b === 'true' ? 'true' : 'unknown';
export const or = (a: Truth, b: Truth): Truth =>
  a === 'true' || b === 'true' ? 'true' : a === 'false' && b === 'false' ? 'false' : 'unknown';
export const not = (a: Truth): Truth => (a === 'true' ? 'false' : a === 'false' ? 'true' : 'unknown');
/** SQL comparison: `unknown` when either side is NULL. */
export function compare(op: CmpOp, a: Value, b: Value): Truth { … }
```

`WHERE` keeps a row only when its predicate is `true`; aggregates skip NULL inputs; `GROUP BY` and `DISTINCT` treat NULLs as equal; `ORDER BY` puts NULL first ascending. In the worked example, a customer with `city` NULL fails `c.city <> 'Oslo'`, because `NULL <> 'Oslo'` is `unknown`. Two more choices matter for every rewrite. **Errors are strict**: INT arithmetic that overflows raises, and every operator evaluates its expressions on every row it is defined on, so a rule that changes which rows an expression sees can make a query raise where it did not. **Sums are exact**: SUM and AVG use `exactSum` (Shewchuk's algorithm with fsum's half-way correction), checked against the exact sum as a BigInt multiple of 2^−1074 on 2,000 random lists. The coordinator moved `exactSum` and a `BINARY64` format to `src/stdlib/num/` at the wave 1 merge: they are general numerics.

### 7.4 The relation: `exact` on `query.result`, `within` for arrival-order sums

The checks compare each query's *observation*: each row's output values as canonical JSON text, sorted for a bag, in order for a list. Equality of observations is bag or list equality, the framework's `exact` on `query.result`. One name for both cases keeps relations composable, since `composeRelation` returns `undefined` across two observations.

Q-E1's hash aggregate adds FLOAT values in arrival order, which is not bitwise equal to `exactSum`. Such a lowering claims `within` with the classical running bound `|fl(Σx_i) − Σx_i| ≤ γ_{n−1} Σ|x_i|` from the standard library's `sumBound` (D3):

```ts
// src/query/lower.ts at r7-done, lower(mode)
mode === 'within'
  ? within('query.result', 'query.sum-running/binary64')
  : exact('query.result', 'origin'),
```

Comparing bags within a tolerance requires pairing rows first. Rows pair by their exactly compared columns; when those identify each row on the reference side (always true for a `GROUP BY` output), each float aggregate is compared with its group's bound, and otherwise the case is inconclusive, never `holds`. Only the reference side decides pairability, so a candidate cannot make its own case inconclusive. This is Tix's `split-sum` arrangement, the origin computed exactly and the candidate within a bound anchored at the origin, applied to a bag observation for the first time.

### 7.5 Checking a step: the normal form first, then the differential

Every logical rewrite carries one obligation, `resultKept`: per query, a normal-form validator first, and the differential only where the validator cannot decide:

```ts
// src/query/contract.ts at r7-done
export const resultKept: Check<QueryApplication> = byParts('query.result', queryNames, {
  id: 'query.result.kept',
  version: '1',
  run: ([app, q]) => firstDecided(`query.result/${q}`, spjNormalFormOf(q), agrees(q, modeOf(app))).run(app),
}, 'query');
```

**The normal form** proves reorderings without running anything. A maximal sub-plan of scans, selections and inner joins (an *SPJ block*) equals, as a bag, `σ_C(S_1 × … × S_n)`: the product of its leaves filtered by the conjunction of all its predicates and join conditions, because the product is associative and commutative over named columns. Two plans whose blocks have the same leaves and the same conjunct set, and which agree elsewhere, observe the same result. The check answers `holds/proved` when the rendered skeletons are equal and `unknown` otherwise, never `fails`. This is translation validation per application: it proves each reordering the compiler made, not the rule in general. Q-B found the guide's version unsound in three places and guarded each, with a counterexample database per guard: a block with arithmetic in its conjuncts is rendered as its tree (a split conjunction evaluates its outer conjunct on fewer rows); a `distinct` renders every column its input produces; and a block whose row order can reach the observation, through a sort whose keys do not name every output column or through a `limit`, is rendered as its tree.

**The differential** generates 100 seeded databases per check from the origin's catalog and constants (pools of base values, constants ±1, unique keys, NULL rate 0.2, 0 to 6 rows), evaluates the origin, runs the candidate and compares observations. Q-FW added two opt-in options to the framework's differential: `exhaustive: { domain }`, under which a case list covering a bounded domain that agrees is `proved` with the domain as premise, and `soundCompare`, under which a disagreement found by an exact comparison is `fails/proved`, fixing probe 03's `fails/sampled`.

### 7.6 The rules, verified, and the unsound R4

Q-D (Opus) wrote the rewrite rules as term rules over the standard library's term machinery, driven by Q-FW's `rewriteInnermost`, in four passes (`query.normalize`, `query.push-selections`, `query.prune-columns`, `query.remove-distinct`). Each rule is verified once, independently of any query, by a *campaign*: its two sides run over a whole finite domain of small databases as a framework differential with `soundCompare`, and with `exhaustive` only where premises lift the domain to every database.

| # | Rule | Side condition | Recorded evidence |
|---|---|---|---|
| R1 | split a conjunction | ≥ 2 conjuncts; the outer one safe | holds/proved, 12,792 one-row cases |
| R2 | push a selection below a join | cols(p) ⊆ that side; p and the join condition safe | holds/proved, 41,000 and 16,400 |
| R3 | a selection into a join condition | p safe | holds/proved, 86,100 |
| R4 | push a selection below an aggregate | cols(p) ⊆ G; **G ≠ ∅**; **no SUM/AVG, safe aggregate arguments**; p safe | holds/sampled, 5,508 small-bag cases |
| R5 | below a projection | p and the projection safe | holds/sampled, 4,437 |
| R6 | below a sort | p and the keys safe | holds/sampled, 4,131 |
| R7 | fold predicates; drop a TRUE selection | `x = x` folds to TRUE only for a NOT NULL scan column | holds/sampled, 1,001 and 91 |
| R8 | prune columns | every column below a `distinct` is read | holds/sampled, 6,885 |
| R9 | remove a DISTINCT over a grouping | the projection keeps every grouping column | holds/sampled, 918 and 1,836 |

"Safe" means containing no arithmetic, the only expression that can raise. R1 to R3 are `proved`: their campaigns run over a one-row domain (values −3 to 3, 2^52 and NULL, plus a raising atom), and four premises (the domain, linearity, genericity, parametricity) lift that to every database. The others are `sampled`, because the domain does not cover the rule.

**The guide's R4 was unsound.** Its side condition was `cols(p) ⊆ G`. With an empty grouping, `G = ∅`, a predicate that reads no columns, such as FALSE, satisfies it. But an aggregate without grouping columns returns one row even for an empty input (`COUNT(*)` of nothing is 0), so `σ_FALSE(γ_∅(∅))` is empty while `γ_∅(σ_FALSE(∅))` is the one row `[0]`. Q-D added `G ≠ ∅`, and excluded SUM and AVG and unsafe aggregate arguments because an aggregate of a dropped group could raise. Six mutants are kept as tests, each refuted `fails/proved` with a counterexample: R2 without its side condition; `x = x → TRUE` on a nullable column; `σ_q ⊎ σ_¬q → E`, written in the IR as `q OR NOT q → TRUE`; R4 without `G ≠ ∅`; R1 with the raising conjunct outside; R2 without `p` safe.

On the first corpus, 40 applications rewritten only by R1, R2, R3 or R8 were `holds/proved` by the normal form, and all 89 normal-form decisions were also run through the differential, which agreed; after `star` was added, 63 and 119. The four passes on `shop` certify `exact('query.result', 'origin')`, `holds/proved`, and produce the guide's worked plan, mapping `revenue/n4` to `n4` and `n4.1`:

```text
query revenue (ordered)              -- after the four rewrite passes (IRWB-123 guide 2.3; checked by Q-D's test)
n6   τ revenue DESC
n5   └ γ group c.city; n = count(*), revenue = sum(o.amount)
n3     └ ⋈ o.customer = c.id
n4.1     ├ σ c.city <> 'Oslo'
n1       │ └ scan customers AS c      columns id, city
n4       └ σ o.day >= 3
n2         └ scan orders AS o         columns customer, amount, day
```

R1 split `n4`'s conjunction and minted `n4.1`, R2 pushed each conjunct onto the scan whose columns it reads, and R8 pruned the columns nothing above the scans reads.

### 7.7 Counted work, and a cost table that equals it

Q-E1 (Astra) wrote the executor. Besides rows it returns *work*, a deterministic count of rows touched: a nested-loop join charges |L|·|R|, a hash join twice its build side plus its probe side plus its output, a sort n·⌈log2 n⌉, a limit the rows it emits. On a 64×64 unique-key join the work was 4,224 for nested loops and 384 for a hash join. Strict errors reach the physical operators: a hash or merge join evaluates an arithmetic residual on every pair the logical join would have considered, charged as |L|·|R|, because skipping it would let the executor disagree with the reference where a skipped pair overflows.

Q-E2 (Opus) wrote the estimates and the cost table. Estimates follow System R with independence, with join cardinalities that do not depend on the join tree, which the dynamic program needs. The cost table is not a model of time but **what `execute(...).work` counts**:

```ts
// src/query/cost.ts at r7-done
export function joinCost(op: 'nljoin' | 'hashjoin' | 'mergejoin', l: number, r: number, out: number,
                         build: 'left' | 'right' = 'right', strictResidual = false): number {
  if (op === 'nljoin') return l * r;
  const strict = strictResidual ? l * r : 0;
  if (op === 'mergejoin') return l + r + out + strict;
  return (build === 'left' ? 2 * l + r : 2 * r + l) + out + strict;
}
```

**With every node's true row count, `planCost` equals the counted work exactly**, on every corpus query, 25 generated databases and four planners; estimated cost then differs from work only through estimated row counts. On one database per schema at 1% of the catalog's statistics (`IRWB-135/scripts/04-cost-vs-work.out.txt`), the ratio of estimated cost to counted work had median 1.00 and range 0.749 to 3.08; with true row counts it was exactly 1 on all 30 queries. The largest errors were `threshold` (3.08, a `LIMIT 0` above a sort) and `range_orders` (2.80, a range predicate without range statistics). The 30 queries' total counted work was 199,659 under the `cost` planner, 425,279 under `rule` and 15,499,716 under `naive`; `cost` did more work than `rule` on one query, `revenue` (6,397 against 6,362), where its estimates were 2% off. Q-E2 noted that these databases follow the estimator's own independence assumptions, so the comparison measures the arithmetic, not the model's fit to real data.

### 7.8 Join order: DPccp as a framework `decision`

The join-order search is DPccp (Moerkotte and Neumann, VLDB 2006), the dynamic program over connected-subgraph and complement pairs of the join graph: every pair of disjoint, connected, adjacent sets of tables is enumerated exactly once, so no cross product is built inside a connected block. C2 moved the enumeration, `csgCmpPairs(adj)` over bit-mask adjacency with vertices numbered breadth first, to `src/stdlib/graph/dpccp.ts`. The planner uses DPccp up to 10 tables and a greedy order above, costs each join by the cheapest operator of the cost table, and keeps a block's current tree unless another is cheaper by a relative margin of 1e-9. On 44 generated blocks of 2 to 5 tables, its tree cost the minimum over all 885 bushy trees.

The planner is untrusted. The join order is a framework `decision`, and the step binds the planner to it:

```ts
// src/query/reorder.ts at r7-done
export const joinOrder = decision<LogicalModule, JoinOrders>({
  id: 'query.join-order',
  version: '1',
  description: 'reorder the joins of each SPJ block, every conjunct at the lowest join covering it',
  ir: LogicalIR,
  adapter: logicalAdapter,
  writes: { entities: ['join', 'select'], relations: ['contains', 'input'] },
  eligible: validPlan,
  prepare(m, plan) { … },
  conforms: realizes,
});

export function joinStep(options: JoinStepOptions = {}) {
  return bind(options.decider ?? joinPlanner(), joinOrder, {
    relation: exact('query.result', 'origin'),
    also: [resultKept],
  });
}
```

The planner runs on the step's actual input, after the rewrites, and its proposal is the step's `decided` value. A block is refused, and left out by the planner, when a conjunct contains arithmetic or when its row order reaches the observation. These are the normal form's own soundness conditions, so every reordering the decision accepts is one the normal form proves: every accepted application was `holds/proved`, and the differential agreed 100 of 100. Q-E2 also found that on the first corpus only `uni.department_load` was reordered, because most blocks had two tables and four of `uni`'s five tables had no statistics; a `choose` among strategies would have had nothing to choose, so the coordinator's brief for Q-F required a richer corpus first.

### 7.9 The pipeline: `choose` among three strategies

Q-F (Sol) built the pipeline (`compileQuery`, `optimizeQuery`, `runQuery`, `explain` in `src/query/index.ts`), the CLI `tools/query.mjs`, statistics for every `uni` table, and `corpus/query/star/main.sql`: a snowflake with a 25,000-row `sales` fact table and six dimensions, and ten fact-first queries such as

```sql
QUERY coast_formats AS
SELECT s.format, SUM(f.units) AS units FROM sales f JOIN shops s ON f.shop = s.id
JOIN regions r ON s.region = r.id
WHERE r.label = 'coast' GROUP BY s.format ORDER BY units DESC, s.format;
```

The optimizer is one chain term run with `runSync`: the rewrites as attempted steps, then a `choose` among three complete strategies offered by a proposer:

```ts
// src/query/index.ts at r7-done, optimizeQuery()
const strategy = choose('query.strategy', {
  id: 'query.strategies', version: '1',
  alternatives: ({ value }) => [
    { name: 'optimizer', term: seq(joinStep(), lowerOrdered) },
    { name: 'syntactic', term: lowerStep(value, 'cost') },
    { name: 'naive', term: lowerStep(value, 'naive') },
  ],
}, cost);
const outcome = runSync(seq(...REWRITE_PASSES.map(pass => attemptStep(pass)), strategy), origin, {
  manager: new AnalysisManager(),
});
```

`optimizer`, the incumbent, reorders joins and lowers with cost-chosen operators; `syntactic` keeps the binder's join order; `naive` uses nested loops and sort aggregates. The cost is either the estimate, an `exactCost` summing `planCost` over the module, or counted work, each candidate executed on one seeded database sampled at the catalog's statistics. Both are exact costs, so the choice runs under `runSync` and its comparisons are `proved` with the cost model as premise, as I1 and D7 required.

With the richer corpus, 11 selected plans change the binder's join tree: all ten star queries and `uni.department_load`; `star.coast_formats` goes from `((f ⋈ s) ⋈ r)` to `(f ⋈ (s ⋈ r))`, joining shops with the filtered regions before the fact table. All 40 plans met the binder's estimate bound, and a held-out campaign of 1,000 databases per query printed `40000 comparisons agreed`.

**Under counted work the choice differed from the estimate.** Q-F measured both costs on scaled catalogs: graph and shop at 1% (a full naive comparison on shop could reach 38 billion input pairs in one join), star and uni at 10%. On graph, shop and uni both costs chose `optimizer`. On star the estimate chose `optimizer` and counted work chose `syntactic`, 62,011 against 69,079 for the module. For several star queries the estimate was off by up to 50%:

| Query (star, 10%) | `optimizer` estimate | `optimizer` work | `syntactic` estimate | `syntactic` work |
|---|---:|---:|---:|---:|
| coast_formats | 5,057 | 7,583 | 5,565 | 5,589 |
| coast_brands | 5,333 | 7,923 | 5,945 | 6,030 |
| member_shops | 6,310 | 8,861 | 6,818 | 6,867 |
| outdoor_brands | 5,319 | 5,292 | 5,918 | 5,942 |

On `coast_formats` the reordered plan is estimated cheaper and counts 36% more work; on `outdoor_brands` the estimate is right and the reordered plan wins by both. Summed over the module, work favours the binder's order. This is the case the Q1 guide expected `choose` to expose: an estimate wrong enough to pick the worse plan, and a second cost that measures what the first predicts. Two limits are recorded: the choice is per module, so the module's winner can lose on individual queries (census D6), and counted work is exact for one sampled database, not for the catalog. Q-F also fixed four integration defects: physical plans could not be printed; the generator could not produce a database at catalog size; an overflow aborted work counting; and `NOT` over an UNKNOWN operand was estimated as TRUE, which had put `uni.threshold`'s estimate at 111,600 instead of 24,000.

### 7.10 The plan view

Q-W (Astra) added a Plan tab. Its data functions, in `src/workbench/plan.ts` (123 lines), contain no reference to `src/query`: a plan is drawn from the IR adapter's ordered `dependency` relations and labelled by the adapter's `describe`, the certificate panel lists the steps, the composed relation and every `ChoiceRecord`, and selecting a node highlights its correspondents in another revision through the framework's `traceEntity` and `traceBack`. A test renders a Tix schedule artifact through the same function. `.sql` files are `query` projects that compile on the main thread, and the four schemas ship as built-in projects; `app.js` grew from 3,677,946 to 3,867,823 bytes (+5.2%).

The coordinator checked the view in a browser after the merge (IRWB-123 diary, step 9). The screenshots are from that check, before the cleanup wave changed three things they show: unrounded estimates, comparison claims printed as `faster:<hash>:<hash>`, and Q-F's singleton choice `query.lower-ordered`.

![The Plan tab in the default layout on star.outdoor_brands, with the certificate columns clipped](_assets/irwb-r7-plan-view-default-layout.png)

![The expanded Plan pane on star.coast_formats: logical and physical revisions, the certificate, the two choices and the sample result](_assets/irwb-r7-plan-view-coast-formats.png)

![Selecting the logical join n5 highlights the physical hashjoin n5](_assets/irwb-r7-plan-view-highlight.png)

In the second screenshot, the logical revision joins `sales` with `shops`, then `regions`; the physical revision joins `shops` with the filtered `regions` first (`nljoin`, 10 rows estimated) and then `sales` (`hashjoin`), so the reordering is visible. The certificate's composed relation is `exact` on `query.result` at the origin; `query.normalize`, `query.push-selections`, `query.prune-columns` and `query.join-order` are `holds/proved`, `query.remove-distinct` is unchanged, `query.lower` is `holds/sampled`, and the header reads `holds · sampled`. Under `query.strategy`, at the full statistics, `optimizer` is estimated at 664,846 units of work, `syntactic` at 1,421,581 and `naive` at 216,742,696; `optimizer` wins with `incumbent-not-beaten`. The sample result is one row, `a | 3`.

## 8. The census and the cleanup

### 8.1 The census

The coordinator collected every finding from the lane reports, plus four from the browser check, into `IRWB-122/various/07-census.md`, checked each against the code at `0fadbf8`, and recorded a decision per item. The check corrected two reports: F7 was already resolved by Q-FW's `exhaustive` option, and D4 was larger than reported, because expression typing existed three times.

| # | Item | Found by | Decision |
|---|---|---|---|
| F1 | A `Decider` cannot read the run's analysis manager | Q-E2 | C1: `Decider.needs` |
| F2 | `decision()` reports a `CheckResult` from `conforms` as `sampled` | Q-E2 | C1, last; reverted if the baselines move |
| F3 | Replaying a `ChoiceRecord` reimplemented in tests and scripts | 7T | C1: `replayChoice` |
| F4 | Earlier stages' records attached by copying property descriptors | 7T | C1: `identityCertificate` |
| F5 | `ChoiceRecord` does not show device, workload or protocol | 7T | C1: `Cost.provenance` |
| F6 | The differential's verdict reuse holds four entries | Q-B, Q-D, 7T | C1: the bound as an option |
| F7 | An exhaustive case list labelled `sampled` | Q-D | resolved already |
| F8 | `campaign` is a general case-campaign runner in the domain | Q-D | C2: to `stdlib/term/verify.ts` |
| F9, F10, F12 | No context for function right-hand sides; fingerprints miss captured values; no publication of a store-less result | Q-D, 7B | left |
| F11/S2 | A second `median` | 7B | C1: one in `stdlib/num` |
| S1 | DPccp's enumeration | Q-E2 | C2: to `stdlib/graph/` |
| D1, D2 | `orderReaches` restated; import cycles in the planner | Q-E2 | C2 |
| D3 | The `cost` planner's estimates uncached | Q-E2 | C1, following F1 |
| D4 | Expression typing three times | Q-B | C2: one `exprType` |
| D5 | `CudaCheckResult` has no `ineligible`; the warp difference after `split-sum` | 7C-1 | left |
| D6 | `choose` per module, not per query | Q-F | left |
| W1–W4 | Unrounded estimates; hash claims; the singleton choice; clipped columns | browser | W3 to C1; the others to C2 |

### 8.2 C1 and C2

**C1 (IRWB-140, Opus)** did every framework item; F1, F3, F4, F5 and the decided step are in sections 5.5 and 5.7. F6 became `reserveDifferentialReuse(n)`, process-wide because the cache is, and only able to raise the bound; `autotuneTix` reserves the number of alternatives proposed so far before each stage, and a second `autotuneTix` on the same store then makes 0 engine calls instead of 54. F2 stayed in: a bare `CheckResult` from a decision's `conforms` is now `proved`, method `conforms`, so Tix's `schedule.fuse` and `schedule.loops` decisions are `proved` instead of `sampled`; the baselines record no evidence and printed `no differences`. `decide` left the public barrel, since the tests now call `replayChoice`.

**C2 (IRWB-141, Sol medium)** left one `exprType` in `ir.ts` (the three copies had agreed on all 493 corpus expressions, now a recorded test) and one "row order reaches the observation" function in `normal-form.ts`; removed every import cycle (zero across 22 modules) through a new `planning.ts`; moved DPccp to `stdlib/graph/dpccp.ts` and the case campaign to `stdlib/term/verify.ts`, with a small adapter in Q1 because the standard library may not import the framework, and `rules-evidence.json`'s fingerprints byte-identical; and fixed W1, W2 and W4 (estimates to three significant digits, claims named by their alternatives as in `syntactic faster than optimizer`, tables that wrap and scroll).

**Left, with reasons:** F9 and F12, because the reports name no failing case to design against; F10, because Q-D's rules already add a captured function's text to their fingerprints and a changed captured value has not occurred; D5, because no caller needs it; and D6, because a per-query `choose` needs per-query alternatives and certificates, a design question rather than a cleanup.

## 9. How the round was run

### 9.1 The timeline

The times are commit author dates on 2026-12-01, which cherry-picking preserves.

| Time | Event |
|---|---|
| 05:26 | IRWB-122 and IRWB-123 opened; two guide writers launched |
| 05:55, 06:01 | Q1 guide, then T7 guide committed; Q0 briefed (`q1w0-base`) |
| 06:09 | Q0 merged; wave 1 briefed (`r7w1-base`) |
| 06:11–06:42 | wave 1: six cells |
| 07:16 | wave 1 merged and validated with the GPU (`r7w2-base`) |
| 07:20–07:55 | wave 2: 7B twice, Q-D, Q-E1; then the blind review |
| 08:14 | wave 2 merged, CPU validation (`r7w3a-base`) |
| 08:18–08:44 | wave 3a: 7B-P, Q-E2 |
| 08:57 | wave 3a merged, GPU validation (`r7w3b-base`) |
| 09:00–09:32 | waves 3b and 4a: 7C-2, 7T, Q-F; corpus counts updated |
| 09:50 | merged; GPU 33/33 (`r7w4b-base`) |
| 09:53–10:20 | Q-W, its merge and browser check; the full-shape acceptance recorded |
| 10:22 | census decided; wave 5 briefed (`r7w5-base`) |
| 10:26–11:00 | C2 and C1 |
| 11:20, 11:21 | wave 5 merged, final GPU validation 33/33; `r7-done` |

The round took about six hours from the tickets to `r7-done`. Every cell finished in one run.

### 9.2 Scoring, merging, validation and the GPU

Every cell was scored against its wave's base (build, `tsc`, formatting, no assertion lines removed, baselines, every suite, with the query suite added to the scorer and the merge validation at Q0's merge) and every cell scored clean. The coordinator cherry-picked each cell's commits onto `research/r5`. Lanes of a wave touched disjoint files, so merges were mostly conflict-free; the exceptions were one barrel line where Q-F and 7T both exported `choose`, and C1 against C2 in `planner.ts`'s imports, where both changes were kept. After each merge the coordinator ran the merge validation (`IRWB-093/scripts/02-validate-merged.sh`): build, `tsc`, every suite, the baselines, the site build, the declaration and barrel counts, and the GPU suites whenever the merge touched a GPU path: after wave 1 (31/31), after 7B-P (31/31), after 7T (33/33, with the autotuner's two tests) and at the end (33/33). Wave 2 and Q-E2 were validated on the CPU with the reason recorded.

One GPU job ran at a time throughout. The T7 guide writer ran its probes sequentially; during wave 3b 7T had the GPU to itself, the coordinator ran no GPU validation, and 7C-2's brief forbade the GPU tests; the full-shape acceptance ran with the GPU to the coordinator while Q-W, which is CPU only, ran beside it.

### 9.3 The coordinator's own changes

- **`exactSum` and `BINARY64` to the standard library**, and **the FLOAT literal's type** (section 7.1), at the wave 1 merge.
- **Five exact counts updated** (`f1881f4`). Q-F reported four query assertions failing after adding `star` and left them red, though the brief had said to report such a failure, not to leave it failing; a fifth surfaced after the merge. They are exact counts over the corpus that grow with a schema, and the coordinator set each to its new exact value with the old one in a comment: passes outcomes 9/3 → 12/4; applications proved 40 → 63; ordered queries 18 → 28; normal-form decisions confirmed 89 → 119; `joinStep` accepted/proved 4/40 → 6/60.
- **The cross-lane import.** After merging C1 and C2, `tsc` found that C2 had moved `PhysicalChoice` into `planning.ts` while C1's `index.ts` imported it from `lower.js`; the coordinator fixed the import inside the cherry-picked commit.
- **A redacted log.** The wave 1 merge commit included a Codex cell's log that had captured `git log` output with an `Author:` line; the secret scan matched, but the command printed the count and pushed in the same step. The coordinator redacted it forward (`3bd7e4c`) without rewriting history, and the scan is now its own step, with the push only when it prints 0.

### 9.4 Process notes

- **The guides changed the work before any lane ran.** T7's probes established that the default schedule is hard to beat and the gain is in split widths, which the full-shape run confirmed; Q1's probe 03 showed that bag equality needed no new relation kind.
- **The blind review measured behaviour.** The decisive 7B probes were short scenarios (a nested fresh choice, a refused fused suffix, held records), and cross-running each cell's tests on the other's build turned them into failing assertions.
- **Lanes reported framework gaps instead of filling them locally.** 7T did not add `replayChoice` because `choose.ts` was outside its scope, and Q-E2 did not change `decision()` because the change was visible in Tix's evidence; both went to the census and C1 did them.

## 10. The numbers

### 10.1 Lines

The coordinator's table (diary, step 9), `p5-done` to `2b93f08`, 93 commits of which 89 are lane commits (95 to `r7-done`, which adds the diaries and scorer logs):

| Tree | At `p5-done` | At the end | Change |
|---|---:|---:|---:|
| `src/framework` | 12,723 | 13,797 | +1,074 (`choose`, `bind`, measurement, observation stores, replay) |
| `src/stdlib` | 2,279 | 2,486 | +207 (`exactSum`, `BINARY64`, `median`, DPccp, `campaign`) |
| `src/tensor` | 5,265 | 5,721 | +456 (the autotuner, net of the schedule's simplification) |
| `src/query` | 0 | 6,169 | new language |
| `src/workbench` + `site-src` | 10,627 | 10,954 | +327 (the plan view, the query project kind) |
| `tests` | 24,798 | 30,403 | +5,605 |

This report's own count of the `.ts` files at the tags agrees with the first four rows and finds `src/typed` unchanged at 24,302 lines.

### 10.2 Declarations and the barrel

| | `p5-done` | wave 1 | wave 2 | 7B-P | Q-E2 | 3b + 4a | Q-W | end |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| framework declarations | 369 | 383 | 393 | 393 | 393 | 393 | 393 | **397** |
| public barrel names | 192 | 192 | 193 | 193 | 195 | 202 | 202 | **204** |
| `src/query` (`.ts` lines) | 0 | 2,424 | 4,862 | 4,862 | 5,927 | 6,211 | 6,211 | **6,169** |

7A added 5 declarations, 7M 9, 7B 10 and C1 4. The barrel grew only with a first importer outside the framework, by phase 5's rule: Q-E1 added `within`, Q-E2 `bind` and `Decider`, 7T eight names and Q-F two (sharing `choose`); 7C-2 removed `executeSync` and `StrategyExecutionError`; C1 added `identityCertificate` and `reserveDifferentialReuse` and replaced `decide` with `replayChoice`.

### 10.3 Tests

| Suite | `p5-done` | wave 1 | wave 2 | 7B-P | Q-E2 | 3b + 4a | Q-W | end |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| typed | 274 | 274 | 274 | 274 | 274 | 274 | 274 | 274 |
| framework | 291 | 311 | 331 | 339 | 339 | 339 | 339 | 350 |
| workbench | 35 | 35 | 35 | 35 | 35 | 35 | 41 | 43 |
| tensor (CPU) | 110 | 117 | 117 | 117 | 117 | 121 | 121 | 123 |
| stdlib | 93 | 98 | 98 | 98 | 98 | 98 | 98 | 100 |
| labs | 73 | 73 | 73 | 73 | 73 | 73 | 73 | 73 |
| query | — | 52 | 87 | 87 | 98 | 113 | 113 | 118 |
| **seven suites** | **876** | **960** | **1,015** | **1,023** | **1,034** | **1,053** | **1,059** | **1,081** |
| GPU | 31 | 31 | — | 31 | — | 33 | — | 33 |

The `p5-done` column is report 22's and the Q-W column is its score; no validation had a failure. The baselines printed `no differences` at every validation and in every cell's run. The oracle's informational timing line (one `inline` application on attention, recorded 0.562 ms) read 0.647, 0.724, 0.693, 0.752 and 0.681 ms at the validations, and once 5.409 ms at a load average of about 5, which two immediate re-runs (0.653, 0.724) showed to be noise.

### 10.4 Stated honestly

Round 7 was not a consolidation round, and its numbers went up: the framework by 1,074 lines and 28 declarations, the barrel by 12 names. That growth is the vocabulary two clients needed and could not build in their domains under the standing rule: a term that chooses by cost, a term that decides a parameter or a step, evidence for a measured comparison, observations, sessions, stores and replay. The census made sure nothing general stayed in a domain: the case campaign, DPccp, `exactSum` and `median` ended in the standard library, and analyses for deciders, replay and cost provenance in the framework. The two results that test the round's claims are on the GPU, where the autotuner kept the default on three of five programs and found 0.915 and 0.909 of the default's time on the other two, each confirmed in a fresh session, and in Q1, where 11 of 40 plans changed their join tree, every reordering was proved by the normal form, and 40,000 held-out comparisons agreed.

## 11. What comes next

The census left F9, F10, F12, D5 and D6, with reasons in section 8.2; D6, a per-query strategy choice, is the one with a design question behind it. C1's "Later" list adds: `lower.ts` taking the decided `PhysicalChoice` as its parameter and claiming its relation from it, so that Q1's lowering becomes a plain `bind`; `Proposer.needs`, since a proposer is an analysis of its input too; and provenance for Q1's `query.work` cost. From the guides and lane reports, three larger items remain. Typed's `chooseVariant` is a hand-written `choose` with an exact cost and the incumbent rule (T7 guide, finding 12); moving it moves every RV32 image hash, so it was left to a later round. The autotuner's stages are separate runs because L5 requires alternatives to end at a unit while the next stage needs the program; 7T listed a framework form for "measure through a checked suffix but continue from the prefix's result" as the way to make the search one term. And the full-shape run showed that the fusion rule is shape-dependent and that the sequential test left a probable 10% on layernorm undecided. T12 (tensor cores) and B2 (Candela specialization), the other clients the consolidation design named, were not part of this round.

After `r7-done` the user merged PR #1 (`irwb-001/import-v6-prototype` into `main`), asked for `research/r5` to go to `main` as the next pull request, and asked for the query work to be finished. That work is lane Q-G (IRWB-142, base `r7w6-base`). It covers four items: the lowering as a plain `bind`, a strategy chosen per query (D6), provenance for the work cost, and a measured-time cost for Q1 through the same `choose` the autotuner uses. Its results belong to the next report.

## 12. What was measured

| Quantity | Value | Source |
|---|---|---|
| Guides | T7: 18,231 words, four probes, 18 findings, 34 min; Q1: about 20,960 words, six probes, 18 findings, 28 min | coordinator diaries, step 2 |
| Scheduling cost | 0.47–12.1 ms per function (median 2.43); memo hit 0.011–0.046 ms | IRWB-127 report |
| 7B review | own tests 15/15 and 20/20; cross-run 12/15 and 12/20; no-`choose` certificates 91/91 identical | `review-7b/90-review.md` |
| Schedule as a term | 2,640 cases, one SHA-256 on both builds | IRWB-136 report |
| Autotuner, reduced shapes | layernorm 0.826, mlp 0.849 | IRWB-137 report |
| Autotuner, full shapes | 29 min 0 s; layernorm 0.915 (0.855–0.980), attention 0.909 (0.901–0.910) | IRWB-122 `various/06-acceptance-full/` |
| Reuse bound | second run: 0 engine calls with the reserve, 54 at bound 4 | IRWB-140 report |
| Cost against work | median 1.00, range 0.749–3.08; true rows exactly 1; totals 199,659 / 425,279 / 15,499,716 | IRWB-135 `scripts/04-cost-vs-work.out.txt` |
| DPccp | optimal over 885 bushy trees on 44 blocks | IRWB-135 report |
| Rules | R1–R3 proved, R4–R9 sampled; six mutants refuted `fails/proved` | IRWB-132 report |
| Q-F | 11 changed join trees; 40,000 comparisons agreed; star work 62,011 against 69,079 | IRWB-138 report |
| Lines, declarations, barrel, tests | sections 10.1–10.3 | IRWB-122 diary step 9; validations 02–05, 08 |
| Commits | 93 to `2b93f08`, 95 to `r7-done` | `git rev-list` |

## 13. Open questions

- **Does Moses' interval's shift assumption hold on these kernels?** The guide listed it as unverified; layernorm's two-level kernel is the case where it is least likely to hold, and it is the case the test could not decide.
- **Should coordinate descent compare joint splits where effects interact?** The probe's 0.82 was for both layernorm splits together; per statement, the second could not be decided.
- **What should a per-query strategy choice look like?** On star the module's winner loses on individual queries; per-query alternatives need per-query certificates.
- **Does counted work rank plans as CPU time does?** It is exact for one sampled database at one scale; its agreement with measured time at sizes where operators separate was not measured.
- **Where should an observation be declared?** The Q1 guide proposed declaring observations once, with their comparison and coarsenings (list equality implies bag equality); one `query.result` made that unnecessary this round.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Phase 5 - One Spelling per Concept, the Public Barrel, One Runner, Evidence Only and Obligations as Checks - A Technical Deep Dive]] (report 22: the one runner, `Evidence`, the public barrel, the decision to build round 7's clients)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 3 - The Lean Phase, Definitions by Content, Two Checks of One Claim, and a Stop for Review - A Technical Deep Dive]] (report 21)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`; tickets under `ttmp/2026/12/01/`):

- **IRWB-122 (T7):** `design-doc/01-t7-intern-guide-autotuning-by-measured-cost.md` and probes `scripts/01`–`04`; the diary `reference/01-diary.md`, steps 1–9; the blind review `scripts/review-7b/`; validations `various/02`–`05` and `08`; the full-shape acceptance `various/06-acceptance-full/`; the census `various/07-census.md`.
- **IRWB-123 (Q1):** `design-doc/01-q1-intern-guide-a-relational-query-language.md` and probes `scripts/00`–`05`; the diary, steps 1–10; screenshots `various/q-w-browser/`.
- **The lanes**, each with a design note, a diary and a report (`reference/02-*.md`; Q-FW's in `analysis/`): IRWB-124 to IRWB-141; X's ticket IRWB-131-A is on the unmerged branch `r7-7b-op/irwb-131-a`.
- **Briefs, launchers, scores:** `ttmp/2026/11/27/IRWB-039--*/scripts/46-` to `61-*`; `various/kit/r7w*-score.log`.
- **The code at `r7-done`:** `src/framework/strategy/{chain,choose}.ts`, `check/compare.ts`, `measure/`, `node.ts`; `src/tensor/{autotune,strategy}.ts`; `src/query/` (`index.ts`, `cost.ts`, `planner.ts`, `planning.ts`, `reorder.ts`, `lower.ts`, `normal-form.ts`, `rules.ts`, `rules-verify.ts`, `observe.ts`, `contract.ts`, `values.ts`); `src/stdlib/graph/dpccp.ts`, `src/stdlib/term/verify.ts`, `src/stdlib/num/{exact-sum,median}.ts`; `src/workbench/plan.ts`; `corpus/query/*/main.sql`; tests `tests/framework/c7-choose.test.mjs`, `c7-compare.test.mjs`, `c7-measure.test.mjs`, `c8-choose-followups.test.mjs`, `tests/tensor/autotune*.test.mjs`, `tests/query/*.test.mjs`.
