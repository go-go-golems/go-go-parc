---
title: "Consolidation phase 2: the chain on the runner, certificates, and both domains on one composition"
aliases:
  - IR Workbench, report 20
  - IR Workbench consolidation phase 2 (IRWB-099 to IRWB-107)
tags: [project, compiler, ir, translation-validation, framework-design, strategies, agents]
type: project
status: active
created: 2026-11-29
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-099
tickets: [IRWB-099, IRWB-100-A, IRWB-100-B, IRWB-101, IRWB-102, IRWB-104, IRWB-105, IRWB-106, IRWB-107-A, IRWB-107-B]
branch: research/r5
git_tags: [p2-base, p2-2a-sol, p2w2-base, p2-done]
base_revision: 2b32508
guide_revision: 3879b3f
wave_bases: [3879b3f, 717f183]
source_revision: 85b4c35
done_revision: a5f66c1
---

# Consolidation phase 2: the chain on the runner, certificates, and both domains on one composition

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after its obligations, the checks that compare the candidate with what it was made from, have established that it means what its input meant. Two compilers run on the framework and serve as its test cases: **Typed**, a small statically typed language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Cleanup - Shrinking the Framework Before Phases 2-4 - A Technical Deep Dive]], ended with the framework at 384 exported names after a cleanup that deleted, before phase 2, every part of the round's planned deletions that nothing still had to replace. This report covers phase 2, the ticket IRWB-099 and its cells IRWB-100 to IRWB-107, on the branch `research/r5`. Four tags mark it. `p2-base` (`2b32508`) is the start. The phase's intern guide was committed afterwards, in `3879b3f`, and section 9.2 explains why that order mattered. `p2-2a-sol` (`edb66cc`) is the merged chain of lane 2A before its port, `p2w2-base` (`717f183`) is the base of wave 2, and `p2-done` (`a5f66c1`) is the end, 42 commits after `p2-base`. The last commit that changes source is the coordinator's cleanup, `85b4c35`.

Phase 2 had one goal: **make the composition of checked steps a framework operation, and have both domains use it.** A compilation is a chain of steps, and each step's check establishes a claim about that step. Before phase 2, nothing in the system held the claim about the whole chain: that the CUDA kernel's output is within a rounding bound of what the Tix source program means, or that a RISC-V image behaves exactly as the Typed program it was lowered from. Section 1 explains what the phase found when it looked: a prototype of the composition already existed, but as a second runner that skipped checks, and its two execution modes disagreed on a planted bug. Section 2 is the framework lane, 2A: the runner split into phases and the chain rebuilt as a loop over them. Section 3 is the comparison of the two cells that built 2A, which was decided by a blind review with probes. Sections 4 to 8 are the four adoptions and the `decision` move: Typed's backend (2B), Tix's lowering policy (2C-1), Tix's optimizer and CUDA runs (2C-2), Typed's pipelines (2D) and `decision` (2E). Section 9 explains how the phase was run, including one coordinator mistake that stopped every cell of the first wave. Section 10 collects the numbers, section 11 the gaps and phase 3, and sections 12 and 13 the measurements and the open questions.

> [!summary]
> - **The chain is now a loop over the runner's own phases.** `runApplication` was split into `prepareApplication` and a `PreparedApplication` with `discharge`, `publish`, `rejected` and `close`; a chain runs those phases step by step (stepwise) or prepares every step before discharging any (fused). Every check the runner makes, the preservation claims and the per-application meaning contract included, now runs in both modes, and both modes reject the planted coalescing bug that the spike's stepwise mode silently accepted.
> - **A chain's result carries a certificate**, the value that states what the whole chain established: the composed relation, `all` over the steps' evidence, the correspondences, and where the run started and what its bounds are anchored at. `composeCertificate` is `seq` stated on certificates. The guide's first rule for it was wrong; the Opus cell found why, and its rule was ported onto the merged code.
> - **Both domains run on it.** Typed's two hand-written backend compositions are the two modes of one term (`steps.ts` 1,414 → 1,022 lines); Typed's four pipeline loops are one term with a per-step observer; `optimizeTix` is a chain, and `TixProgram` and `CudaRun` carry certificates. The baselines show no differences at every cell and every merge, and the 30 GPU tests pass.
> - **Both of the round's measures ended below the start, narrowly.** Exported framework names went 384 → 384 → 386 → 377 across the three waves, and the lines of framework, Typed and Tix 42,220 → 42,358 → 42,125 → 42,106 (the coordinator's record says 42,107; section 10.1). Without the wave 3 cleanup the names would have been 386 and the design's stop rule would have halted the round. The lines fell by 114, against the guide's estimate of 400 to 600.

## 1. The problem phase 2 found

### 1.1 The vocabulary

The rest of the report depends on a dozen terms. They are defined here in dependency order, each with where it lives at `p2-done`.

| Term | Definition | Where |
|---|---|---|
| **transformation** | Versioned code that makes a candidate from an input artifact. Same-IR (an optimization: `ir`, `adapter`, `writes`) or cross-IR (a lowering: `from`, `to`). Declares `needs`, `relation`, `prepare`, optionally `eligible`, and `obligations: { requires, ensures, preserves }`. | `src/framework/passes/transformation.ts` |
| **obligation** | A check attached to a transformation. `requires` is a condition on the input; `ensures` compares the candidate with the input or the origin (a function check, or a v6 contract verified by the analysis manager); `preserves` lists analyses whose results the transformation claims not to change. | same |
| **application** | One run of a transformation on one input, with options: a manager, a store, parameters, an origin, and obligations the caller adds (`options.ensures`). The value every obligation is checked on is an `Application`. | `transformation.ts`, `check/application.ts` |
| **runner** | The code that applies a transformation: needs, requires, eligible, prepare, writes, ensures, preserves, publish. | `prepareApplication` and `runApplication` |
| **`Outcome`** | The runner's result as a value, with one of five statuses: `accepted`, `unchanged`, `ineligible`, `rejected`, `undecided`. Each carries `evidence` and `obligations`, and a refusal carries `refused: { phase, id }`. | `passes/outcome.ts` |
| **`Evidence`** | What a check established: a claim, a three-valued verdict (`holds`, `fails`, `unknown`), a strength (`proved`, `sampled`, `declared`), a method, premises, optionally counts and parts. `all` conjoins evidence: a `holds` is as strong as its weakest part. | `check/evidence.ts` |
| **relation** | What a transformation claims about its output: `exact` (equal observations, anchored at the input or the origin) or `within` (within a named bound of the origin's observation). `observe` names the observation, e.g. `typed.run` or `tix.f32-words`. | `src/framework/relation.ts` |
| **origin** | The artifact a `within` claim is measured against: for Tix, the program as compiled from source; for Typed's meaning contract, revision r0. | `TransformationOptions.origin`, `RunContext.origin` |
| **term** | A composition of transformations: `step(t)`, `seq(...terms)`, `attemptStep(step)` (the step or the identity), and `spanning(seq, ...checks)` (checks on the chain's input and result). | `src/framework/strategy/chain.ts` |
| **stepwise, fused** | The two modes of running a term. Stepwise checks and publishes each step before preparing the next. Fused prepares every step on the previous candidate in memory, then checks them all, then publishes the result once. | `chain.ts` |
| **mode law** | Both modes give the same artifact, the same composed correspondence as a set of pairs, and the same evidence. It holds only when every step that runs is accepted (design §13.1, correction 3). | `tests/framework/c0-laws.test.mjs`, `c2-chain.test.mjs` |
| **certificate** | The value a chain returns beside its result: origin, input, result, the composed relation, `all` over the steps' evidence, each step's report, the steps' correspondences and their composition. | `chain.ts` |

Two more terms come from the round itself. The **baselines** are the round's regression oracle, `ttmp/2026/11/27/IRWB-039--*/scripts/02-baselines.mjs check`: for every corpus program it recomputes the RV32 image hash, byte size and instruction counts, the edit records per pass, the CUDA source hashes and the `optimizeTix` revisions, and compares them with a recorded file. It must print `no differences`. It records no evidence, so a lane that changes what is checked but not what is produced is invisible to it. The **exported names** are what `exportedNames()` in `c0-laws.test.mjs` counts: per `.ts` file under `src/framework`, the distinct names declared with `export const|let|function|class|interface|type|enum` or listed in an `export { … }` clause.

### 1.2 What phase 2 was for

The consolidation round (IRWB-079) rewrites the framework around six core concepts without changing what either compiler produces. Phase 1 gave every check a verdict and a strength and every application an `Outcome`. What the framework still could not state was what a *chain* established. The guide (IRWB-099 `design-doc/01-*.md`, section 1) gives one example per domain.

Tix's `mlp`, compiled with `inline` and `split-sum`, has three checked steps. `split-sum` is checked against the origin within a rounding bound, and the lowering to CUDA is checked bit for bit against `split-sum`'s output. The claim a user wants is the composition: the kernel's output is within the bound of what the source program means. No value held it. Typed's backend had the mirror problem: its four checked steps (selection, coalescing, allocation, encoding) were composed twice by hand, once publishing each stage (`lowerImageStepped`) and once in memory (`lowerImageValidated`).

The design's phase 2 has five lanes (IRWB-079 §7.2):

- **2A**, in the framework: `Relation` with `observe`, `anchor` and `bound`; `composeRelation`; `origin` as a field of the application; `seq` with a stepwise and a fused mode; the `Certificate`.
- **2B**: Typed's backend on `seq`, its two lowerings as the two modes of one term.
- **2C**: Tix's optimizer and lowering as one strategy, a certificate on a CUDA run, and two smaller items (the split lowering as a parameter, a staging refusal moved into the fusion policy).
- **2D**: Typed's four pipeline loops on `seq`.
- **2E**: `decision`, a constructor for transformations that apply an untrusted choice, moved from Tix into the framework.

### 1.3 The spike's chain: a second runner

Phase 0's spike (IRWB-081-A) had already built most of 2A's types: `src/framework/relation.ts` with `exact`, `within`, `composeRelation` and `relationOf`, and `src/framework/strategy/chain.ts` (461 lines at `p2-base`) with `step`, `seq`, `attemptStep`, `spanning`, both modes and a `Certificate`. All passed the law tests. The guide's headline (section 1) is that the part that did not exist was the part that mattered: the chain was built *beside* the runner, not on it. Its loop, as the guide transcribes it (`chain.ts:284-444` at `p2-base`):

```text
for each step s of the flattened term (attempt marks a step optional):
  made = make(s)            // runTransformation(t, current, { pending }): the runner, in its owed mode
                            // re-reads the needs facts from the manager, builds an Application itself
  if stepwise:
    evidence = checkAll(s.obligations, made.app)      // s.obligations defaults to t.obligations.ensures
    settle: holds -> publish(made)                    // a PreparedTransformation faked by a cast
            fails and optional -> skip the step, go on
            otherwise -> end the chain rejected or undecided
  current = made.after
if fused: checkAll for every made step in order, then publish the last candidate once
spanning checks, if any, on (input, current)
certificate = { origin, result, relation: composeRelation over kept steps, evidence: all(...), steps }
```

`make` calls the runner with `pending`, the mode in which the runner makes the candidate, records each `ensures` as owed and checks nothing. The chain then re-implements, in `checkAll` and `publish`, the parts of the lifecycle the pending mode skipped. It re-implemented them incompletely. The runner's discharge has three sources of obligations: the transformation's own `ensures`, the `ensures` the application adds through `TransformationOptions.ensures`, and the `preserves` claims. The chain's `step()` took only the first. The consequences differ by domain, and two probes show them.

### 1.4 Probe 02: on Typed's passes, the chain checked nothing

Typed's optimization passes are built by `typedPass` with **no `ensures` of their own**. Their meaning check, `typed.optimization`, is a v6 contract added per application, because it compares with r0, which only the caller knows (`src/typed/passes.ts:279-302`). Each pass also declares the analyses it preserves. Probe 02 (`scripts/02-chain-drops-obligations.mjs`) takes every pass of O2 that changes `start-here`, applies it once with the runner as `Program.apply` does and once on the chain as `runSync(step(pass), cur, { manager, origin })`, with every preserved analysis computed on the input first so that the claims have something to check. Its output at `p2-base`:

```text
fold      preserves [typed.cfg, typed.dominators, typed.loops, typed.liveness, typed.reaching]
  runner accepted  typed.optimization:holds/sampled  preserves:typed.cfg:holds/proved  preserves:typed.dominators:holds/proved
                   preserves:typed.loops:holds/proved  preserves:typed.liveness:holds/proved  preserves:typed.reaching:holds/sampled
  chain  accepted  typed.fold:holds/declared
  same artifact: true
simplify  preserves [typed.cfg, typed.dominators, typed.loops]
  runner accepted  typed.optimization:holds/sampled  preserves:typed.cfg:holds/proved  preserves:typed.dominators:holds/proved
                   preserves:typed.loops:holds/proved
  chain  accepted  typed.simplify:holds/declared
  same artifact: true
```

Read the two lines of `fold` side by side. The runner checked six claims: the meaning contract on sampled cases and five preservation claims, four by recomputing and comparing and one by a transfer rule. The chain made the same artifact and recorded one claim, `typed.fold:holds/declared`: the producer's own assertion, which is what `all` over zero obligations evaluates to. On the chain, O2 checks nothing. This was the guide's central blocking finding for 2D (findings 5 and 6), because 2D's job was to put O2 on the chain.

### 1.5 Probe 05: the two modes disagreed on a planted bug

The test suite has a set of *plants*: step functions with a deliberate bug, used to show that each backend check catches the bug of its step. The coalescing plant, `coalesce-interfering` in `tests/typed/backend-steps-plants.mjs`, coalesces a copy although its two registers interfere. Probe 05 (`scripts/05-coalesce-plant.mjs`) runs it through today's `lowerImageStepped` and through the spike's backend term in both modes:

```text
regalloc-lab: the plant did not strike
bytecode-vm: lowerImageStepped StepRejected at rv32.coalesce
    stepwise accepted d8c525f5 [select:accepted coalesce:rejected allocate:accepted encode:accepted]
    fused rejected [select:accepted coalesce:rejected allocate:undecided encode:undecided]
sha-chacha: lowerImageStepped StepRejected at rv32.coalesce
    stepwise accepted 667e1d17 [select:accepted coalesce:rejected allocate:accepted encode:accepted]
    fused rejected [select:accepted coalesce:rejected allocate:undecided encode:undecided]
lz-roundtrip: lowerImageStepped StepRejected at rv32.coalesce
    stepwise accepted c4518ca1 [select:accepted coalesce:rejected allocate:accepted encode:accepted]
    fused rejected [select:accepted coalesce:rejected allocate:undecided encode:undecided]
```

Three behaviours on one input. The hand-written stepped lowering throws `StepRejected` at coalescing, which is right: coalescing was chosen and its check found the bug. The chain's stepwise mode *accepts* an image, with coalescing skipped, because the spike's `attemptStep` tolerated a `rejected` step in stepwise mode and moved on without it. The chain's fused mode rejects the run, because it had already prepared allocation and encoding on coalescing's output and cannot drop the middle step afterwards.

The disagreement is exactly the precondition phase 0 had recorded for the mode law (design §13.1, correction 3): the two modes agree only when every step that runs is accepted. An `attempt` that tolerates a rejection breaks that precondition by construction, and the existing test of the backend term skipped this plant with the comment "regalloc-lab does not coalesce" (`backend-chain.test.mjs:161`). The guide traced the cause to a fixed tolerance in the attempt (`chain.ts:357` and `:375`) that matched none of its three clients (finding 4): Typed's pipeline loops tolerate `rejected` and `undecided` from the meaning contract but throw on `ineligible` and on a false preservation claim; `optimizeTix` tolerates `rejected` and `undecided`; the backend's coalescing should tolerate only `ineligible`.

### 1.6 Probe 01: the fused mode's cost

The design gives each mode a cost gate against the hand-written lowering it replaces. Probe 01 (`scripts/01-mode-cost.mjs`, run with `node --expose-gc`) times four configurations on all 50 Typed corpus projects, interleaved by rotation, and takes CPU-time medians. At `p2-base`, three rounds:

| Pairing | Ratio of summed medians | Geometric mean | Projects over 1.05× |
|---|---:|---:|---:|
| chain stepwise / `lowerImageStepped` | 0.945 | 0.994 | 19 |
| chain fused / `lowerImageValidated` | 1.271 | **1.201** | 41 |

The fused mode was 20% slower by geometric mean, and on chess-search, the largest project, 3,936 ms against 2,786 ms. Phase 0's profile had attributed the excess to representation rather than checking: fused made every intermediate machine stage a full artifact (validated, frozen, hashed) with a completed correspondence, where `lowerImageValidated` keeps the stages as plain values (design §13.1). The guide confirmed the mechanism in the code: `make` ran `prepareCross` (`define-pass.ts:238-276`), which creates and hashes each stage's artifact and completes its correspondence eagerly. The stepwise mode's 19 projects over 5% were mostly projects under 100 ms, where three rounds are noise; the guide marked that cause as not verified.

### 1.7 The findings and the decisions

The guide (Opus, about 11,240 words by the coordinator's count, 748 lines) lists 24 findings and marks seven as **blocking**, meaning a brief must settle them before its lane launches:

| # | Finding | Blocks |
|---|---|---|
| 2 | No `todo` law test is left in `c0-laws.test.mjs` for phase 2: ten of eleven tests pass, and the one `todo` is the round's surface target. Phase 2's tests must be written new. | every lane |
| 4 | The attempt's tolerance is fixed and matches none of its clients. | 2B, 2C-2, 2D |
| 5 | The chain drops preservation claims (probe 02). | 2D |
| 6 | The chain drops per-application obligations; on the chain, O2 checks nothing (probe 02). | 2D |
| 7 | The mode law fails on the planted coalescing bug (probe 05). | 2B |
| 8 | The cost: fused 1.201× by geometric mean, 41 projects over 5%. The coordinator must say whether the gate is per project or aggregate. | 2A |
| 16 | `split-k`'s behaviour on a fused sum changes a pinned test (`split-k.test.mjs:200-226`); the brief must state which answer it wants. | 2C-1 |

Several of the non-blocking findings changed the scope of a lane. Most of 2A existed already (finding 1), so its premise changed from "add these types" to "make the chain the runner's". The design's file list for 2A was wrong (finding 3): `seq` lives in `strategy/chain.ts`, not in the plan interpreter. `lowerImageStepped` and `lowerImageValidated` have no caller outside tests (finding 9), so 2B is a cleanup of research API with no baseline exposure. 2C splits into a part that needs 2A and a part that does not (finding 15). Typed's `variants.ts` choice does not fit `decision` (finding 20), and `planPass` has three users, not the design's two (finding 21). And finding 23 named the duplicates 2A could delete: the chain's `RevisionRef`, `Outcome` and `Status`, and three check constructors no domain or test imported.

The coordinator checked the two probes that carried the blocking findings, ran probe 01 again, and took the guide's recommendations as decisions (diary step 2):

| # | Decision |
|---|---|
| 2A-1 | The chain stays in `strategy/chain.ts`, on phases split out of `runApplication`; the plan interpreter is not touched. |
| 2A-2 | One `Outcome` plus `certificate`; callers read `result.artifact`, no compatibility getter. |
| 2A-3 | `attemptStep` keeps its name and takes `tolerate`, default `['ineligible']`. |
| 2A-4 | Fused intermediate artifacts and correspondences are made lazily. |
| 2A-5 | The cost gate: at most 1.05× geometric mean per mode, at least 5 interleaved rounds; every project reported, any over 1.5× flagged. |
| 2C-1a | The lowering contract gets a `split` port and a new version. |
| 2C-1b | `split-k` leaves fused sums alone; the pinned test changes, and the brief names it. |
| 2E | Typed's `variants.ts` is dropped from the lane (finding 20). |
| finding 23 | 2A's deletions of the chain's duplicate types and the three unused check constructors are an acceptance item, because the stop rule depends on them. |

The last decision deserves a word. The guide's estimate (section 11) put phase 2 at −4 to −2 exported names. If 2A left the duplicates in place, 2B's two moved functions and 2E's `decision` would raise the count by three, and the design's stop rule (section 9.4) would then halt the round. A deletion that is optional in a brief tends not to happen; making it an acceptance item makes the scorer check it.

## 2. Lane 2A: the runner in phases, and the chain as a loop over them

### 2.1 Where the modes differ

The runner at `p2-base` was one generator, `runApplication` (`transformation.ts:303-654`), driven synchronously or asynchronously. Its lifecycle was already ordered as three groups of work:

1. **Prepare:** read the `needs` facts, run `requires` and `eligible`, call `prepare`, return `unchanged` if nothing changed, enforce the declared `writes`, and build the `Application`.
2. **Discharge:** run every `ensures` (the transformation's own, then the application's added ones), then every preservation claim whose analysis is cached on the input.
3. **Publish:** commit the held contract records and advance the store's head, at one publication point. Any other exit rolls the records back and invalidates the analyses computed on the candidate.

The two modes of a chain differ in exactly two places: *when* step k+1 is prepared relative to step k's discharge, and *which* candidate is published. Stepwise is prepare₁, discharge₁, publish₁, prepare₂, and so on. Fused is prepare₁, prepare₂, …, prepareₙ, then discharge₁ … dischargeₙ, then one publication of the last candidate with every step's held records. If the runner exposes its three groups as separately callable phases, a chain is a loop that calls them in one of two orders, and nothing else. The guide drew it as a sequence diagram, and the merged code follows it:

```mermaid
sequenceDiagram
  participant C as runChain(term)
  participant P as prepareApplication
  participant D as prepared.discharge
  participant U as prepared.publish / close
  Note over C: stepwise
  loop each step
    C->>P: transformation, current, options
    P-->>C: PreparedApplication, or an Outcome (ineligible, unchanged, owed)
    C->>D: discharge()
    D-->>C: Outcome over ensures, added ensures, preserves
    C->>U: publish() if accepted; close() always
  end
  Note over C: fused
  loop each step
    C->>P: transformation, current candidate (made on first read)
  end
  loop each prepared step, in order
    C->>D: discharge()
  end
  C->>U: last.publish(held records of every step); close(published) for each
```

### 2.2 `prepareApplication` and the prepared application

The merged split (IRWB-100-B, Codex Sol medium) keeps one exported generator for the first group and returns the other two as methods of the value it produces:

```ts
// src/framework/passes/transformation.ts, at p2-done
export interface PreparedApplication<S> {
  readonly app: Application<S, any>;
  discharge(): Steps<Outcome<S, any>>;          // ensures, added ensures, preserves: accepted (not yet published), rejected, undecided
  publish(publication?: Publication): Artifact;  // the one publication point; a chain passes the records of all its steps
  rejected(error: unknown): void;                // keep the reason of a fault for the cleanup
  close(publishedWithChain?: boolean): void;     // roll back and invalidate, unless published
}
export function* prepareApplication(t, before, options, phase = {}):
  Steps<Outcome<S, any> | PreparedApplication<S>>;
```

`prepareApplication` returns an `Outcome` when the application ends before discharge: `ineligible` when a `requires` check or `eligible` refuses, `unchanged` when the candidate equals the input, and `undecided` with a pending `result` when the caller asked for the obligations to be owed. Otherwise it returns the prepared application. The `phase` argument carries what only a chain needs: the step's claimed relation, an explicit replacement for the declared checks, the fused base and generation, and the `lazy` and `deferView` flags of section 2.4.

`runApplication`, the single-application runner every existing caller goes through, is now the composition of the phases:

```ts
function* runApplication(t, before, options = {}) {
  const prepared = yield* prepareApplication(t, before, options);
  if ('status' in prepared) return prepared;          // ineligible, unchanged, owed
  try {
    const outcome = yield* prepared.discharge();
    if (outcome.status === 'accepted') prepared.publish();
    return outcome;
  } catch (error) {
    prepared.rejected(error);
    throw error;
  } finally {
    prepared.close();                                 // rollback and invalidation, unless published
  }
}
```

The `finally` is the one subtle part, and the guide flagged it before any code existed. The synchronous driver, `driveSync`, abandons a generator that yields a promise by calling its `return()`, which runs `finally` blocks and skips `catch` blocks. If the cleanup lived in a `catch`, a check that answered asynchronously under the synchronous driver would leave a contract execution held and the candidate's analyses cached. The Sol cell's diary records the same observation from the other side (step 8): "Abandoning a generator at a promise runs its finally block. It bypasses the catch that labels an ordinary error." So `rejected` only keeps a reason, and `close` does the work.

The split was built and checked against the oracle before the chain was touched: the cell's diary records the baselines after the split alone and again after the lazy stages, both `no differences`. The split changes `runApplication`, which every pass application in every baseline goes through, so 2A carried the full risk of a runner refactor even though no baselined entry point used the chain (guide §4.6).

### 2.3 The chain on the phases

`runChain` (`chain.ts:222-439`) now calls `prepareApplication` once per step and never calls the runner in its owed mode. The core of its loop, abridged:

```ts
for (const term of items) {                              // the flattened term: steps and attempts
  const step = term.kind === 'attempt' ? term.term : term;
  const pending = ctx.pending ?? (step.external && ctx.owed !== undefined ? { reason: ctx.owed } : undefined);
  const phase = yield* prepareApplication(step.transformation, current,
    { origin, inputs: ctx.inputs, manager: ctx.manager, params: step.params ?? ctx.params,
      ensures: step.also, store: pending ? undefined : store, pending, ... },
    { claimed: step.relation, checks: step.obligations,
      fusedBase: fused ? input : undefined, lazy: fused, deferView: fused || store === undefined, ... });
  if (fused && (prepared, or changed)) {                 // fused: discharge later
    deferred.push(item); current = candidate of phase; continue;
  }
  try {                                                  // stepwise: discharge, publish, close now
    failure = yield* check(item);
    if (prepared && accepted) phase.publish();
  } catch (error) { phase.rejected(error); throw error; }
  finally { phase.close(); }
  if (failure) return finish(failure);
}
for (const item of deferred) {                           // fused: discharge every prepared step in order
  const failure = yield* check(item);
  if (failure) return finish(failure);
  for (const record of item.phase.app.publication.prepared) held.hold(record);
}
// spanning checks on (input, current) through dischargeChecks, then:
if (fused && owes === undefined && lastPrepared) current = lastPrepared.publish(held);
```

Notice three things. First, the step's added obligations reach the runner as `options.ensures: step.also`, the same field `Program.apply` uses for the meaning contract, so a chain step discharges exactly what a single application would. Second, the stepwise branch is `runApplication`'s body inlined, with the same `try`/`catch`/`finally` shape, so the cleanup rule of section 2.2 holds per step. Third, the fused branch collects every step's held records into one `Publication` and hands it to the last step's `publish`, so a fused run commits its contract executions at one publication point, and a run that ends earlier commits none of them. (Within that one point the manager still commits the held executions one at a time; section 2.9 shows the case where that matters.) The outer `finally` closes every deferred step, passing `published` so that a step whose records went out with the chain's publication does not roll them back.

What the rebuild deleted (IRWB-100-B report): the pending-run adapter `make`, the duplicate check loop `checkAll`, the separate `publish` with its copied head-and-generation logic, the `PreparedTransformation` faked by a cast, the chain's own `Outcome`, `Status` and `RevisionRef`, and from `check/application.ts` the three constructors `functionCheck`, `differentialCheck` and `fromEnsures`, which only the old chain used. The re-read of the `needs` facts went too: the prepared application already holds them.

### 2.4 The fused mode's lazy stages, and the cost gate

Decision 2A-4 asked for a fused intermediate stage's artifact and correspondence to be made only when a reader needs them. The reason is in the checks themselves: `rv32.equations` and `rv32.decodes` read only `candidate.value`, so for them the artifact's validation, freezing and content hash, and the completed entity correspondence, are pure overhead.

The Sol cell's mechanism is in `define-pass.ts`. `prepareCross` gained a `lazy` flag. When it is set, the candidate is a *deferred record*: a `Proxy` over an empty target that answers reads of the fields it already has (`id`, `kind`, `schemaVersion`, and the immutable `value`) from a small stage object, and on any other read (`revision`, `contentHash`, `Object.keys`, a property descriptor) builds the real artifact with `createIRArtifact`, freezes it into the target and answers from it:

```ts
// src/framework/passes/define-pass.ts, at p2-done (abridged)
function deferredRecord<T extends object>(stage: Partial<T>, materialize: () => T): T {
  const target = {} as T;
  let ready = false;
  const finish = () => { if (!ready) { Object.freeze(Object.assign(target, materialize())); ready = true; } return target; };
  return new Proxy(target, {
    get: (target, key) => Reflect.get(ready || !Object.hasOwn(stage, key) ? finish() : stage, key),
    ownKeys: () => Reflect.ownKeys(finish()),
    getOwnPropertyDescriptor: (_t, key) => Reflect.getOwnPropertyDescriptor(finish(), key),
    // has, isExtensible, preventExtensions, defineProperty: on the finished record; set, delete: refused
  });
}
```

The correspondence is a deferred record of the same kind whose stage holds two getters, `sourceEntities` and `targetEntities`, computed from the graph projections of the two endpoints without building the mapping between them. The publication phase forces the artifact before it commits (Sol diary step 10: "The compiler must still validate the final artifact even when there is no store or check that reads its metadata"). A native same-IR step's correspondence is also completed on first read, through a getter on the result of `prepareNative`.

The gate was not met on the first try, and the cell kept the negative result. The sequence, all five interleaved rounds over 50 projects:

| Build | Stepwise / stepped (geomean) | Fused / validated (geomean) | Fused projects over 1.05× | What changed |
|---|---:|---:|---:|---|
| `p2-base` (guide, 3 rounds) | 0.994 | 1.201 | 41 | — |
| first lazy build | 1.034 | **1.227** | 45 | each correspondence deferred as a whole |
| endpoint trial | 0.990 | 1.016 | 22 | the spanning check's endpoint lists read without completing the mappings |
| final (`edb66cc`) | **1.029** | **0.996** | 16 | the same, with the result assembly change |

Deferring each correspondence as a whole did not help, because the fused backend term's spanning check (the end-to-end contract on the finished image) asks the first and last correspondences for their entity lists, and reading any field of the deferred record completed it. The profile of chess-search before any change (`scripts/02-profile-check.out.txt`) had shown where the time went: 4,044 sampled ms in `prepareCross` through the chain against 2,851 for the single application, 2,741 against 1,575 in `makeCorrespondence`, and 627 ms in the spanning check's `covered` function. The endpoint getters removed that cost; chess-search moved from 1.413× fused in the first trial to 1.106× in the final run (2,066 ms against 1,867 ms). No project exceeded 1.5× in the final run, and the final numbers are the ones the gate was judged on.

### 2.5 `attemptStep`: what a step tolerates, and why the default is `ineligible`

An attempt is "the step, or the identity when it refuses in a way the caller tolerates". The merged term records the tolerance as data:

```ts
export interface AttemptTerm {
  readonly kind: 'attempt';
  readonly term: StepTerm;
  readonly tolerate: readonly ('ineligible' | 'rejected' | 'undecided')[];        // default ['ineligible']
  readonly refusedBy?: readonly ('requires' | 'eligible' | 'ensures' | 'preserves')[];
}
```

`tolerate` filters by the outcome's status; `refusedBy` filters by which obligation refused, using the runner's new `Outcome.refused.phase`. The whole decision is one predicate in the chain's `check`:

```ts
if (term.kind === 'attempt'
    && term.tolerate.includes(outcome.status)
    && (!fused || outcome.status === 'ineligible')
    && (!term.refusedBy || (outcome.refused && term.refusedBy.includes(outcome.refused.phase))))
  return;                                   // tolerated: the identity, and the chain goes on
return outcome;                             // otherwise the chain ends with this outcome
```

Why is the default `['ineligible']`? Because it is the only tolerance under which the mode law holds unconditionally. An ineligible step is refused during preparation, before it makes a candidate, so no later step was prepared on its output and both modes simply go on from the same artifact. A rejected or undecided step has made a candidate, and in fused mode the later steps have already been prepared on it; dropping it would mean re-preparing them, which neither cell built. With the default, a tolerated rejection can only occur when the caller asked for one, and the mode law's precondition becomes the caller's own statement. That is why fused mode tolerates `ineligible` only, whatever `tolerate` says: the second clause of the predicate.

The three clients then state what they need, which section 1.5 found the fixed tolerance could not:

| Client | Term | Effect |
|---|---|---|
| Typed's backend, coalescing (2B) | `attemptStep(step(coalesce))` | skipped when no function chose it (`eligible` refuses); a failing check rejects the run in both modes |
| Typed's pipelines (2D) | `attemptStep(step(pass, { also: [contract] }), { tolerate: ['rejected', 'undecided'], refusedBy: ['ensures'] })` | a meaning check that fails or cannot decide skips the pass; `ineligible` and a false preservation claim end the run, and the caller throws their error |
| `optimizeTix` (2C-2) | `attemptStep(tixStep(pass, rule), { tolerate: ['rejected', 'undecided'], refusedBy: ['ensures'] })` | a gate refusal skips the pass, as the old plan's `contract-rejected` tolerance did |

`refusedBy` was not in the merged cell. It came from the other 2A cell through the port (section 3.4), and section 3.2 shows the probe that made it necessary: without it, a pipeline that tolerates `rejected` also tolerates a false preservation claim, because a preservation refusal has status `rejected` too.

### 2.6 `also`, `pending`, `origin`, `claimed`, `Evidence` answers, and `Outcome.refused`

The remaining additions are each small, and each answers one finding.

- **`step(t, { also })`** adds obligations after the transformation's own, passed to the runner as `options.ensures` (finding 6). `step(t, { obligations })` replaces the declared ensures instead; the backend uses it with an empty list for selection by elimination (section 4.6).
- **`RunContext.pending: { reason }`** owes every step's obligations and publishes nothing (finding 11). `RunContext.owed` still applies only to steps declared `external`, such as Tix's GPU lowering. A pending chain given a store throws `PassError('badResult', 'A pending chain publishes nothing; give it no store')`, as the runner does; the merged cell had silently dropped the store, and the port changed it.
- **`TransformationOptions.origin`** makes the origin a field of the application instead of a key in the untyped `inputs` bag: `Application.origin = options.origin ?? inputs.origin ?? before`. The default contract ports put `origin` beside `input` only when the contract declares that port, so a v6 contract with an `input` port alone keeps its valid bindings (Sol diary step 9: the manager's port validator checks exact names).
- **`EnsuresContext`** gained `origin`, `facts`, `correspondence` (a getter) and `claimed` (finding 18). Before, an `ensures` function saw only `before`, `candidate`, the relation's string spelling, `params` and `inputs`, which is why Typed's symbolic selection check kept the facts of its step in a side `WeakMap`.
- **`transformation({ relation })`** accepts a `Relation` object as well as the strings `'exact'` and `'tolerance'`. The frozen transformation keeps the string in `t.relation`, which `isTransformation` and the Tix gate read (finding 22), and the normalized object in `t.claimed`.
- **An `ensures` function may answer `Evidence`** as well as a `CheckResult`. Before, `fromCheckResult` rebuilt the evidence with `premises: []`, so a validator that stated its assumptions lost them on the way into the record (finding 17; probe 04 showed `rv32.equations holds/proved method=exact premises=0`). Answering `Evidence` directly keeps the premises without changing fact ids, which fingerprint the `CheckResult`.
- **`Outcome.refused: { phase, id }`** says which obligation refused: `'requires'` with the check's id, `'eligible'` with the transformation's id, `'ensures'` with the obligation's id, or `'preserves'` with the analysis id. The `'eligible'` phase was the Opus cell's, ported. This is the field that let 2D delete the four copies of `lyingAboutPreservation`, each of which had searched the failing evidence part for a claim starting with `preserves:` (section 7.1).

### 2.7 The certificate, and its composition

The merged `Certificate`:

```ts
export interface Certificate {
  readonly origin: RevisionRef;        // what `within` claims are anchored at (RunContext.origin; default the input)
  readonly input: RevisionRef;         // where the run started
  readonly result?: RevisionRef;       // absent when the chain refused
  readonly relation: Relation | undefined;                // composed; undefined where composition is undefined
  readonly evidence: Evidence;                            // all('chain', ...each contributing step's evidence)
  readonly correspondence: EntityCorrespondence | undefined;  // the composition, computed when first read
  readonly chain: readonly EntityCorrespondence[];        // the kept steps' correspondences, in order (lazy)
  readonly steps: readonly StepReport[];                  // each step's id, status, evidence, Outcome, correspondence
}
```

Three fields are new relative to the design's sketch (IRWB-079 §4.6): `input`, `chain`, and the full `Outcome` in each step report. `chain` serves 2B's error traces, which need the list of correspondences rather than their composition (section 4.3). The step report's `Outcome` makes `result.obligations` of the chain equal, field by field, to what the application would have recorded alone; the ninth law test pins it.

`input` exists because the guide's first rule for composing two certificates was wrong. The guide (§4.2 (g)) proposed `composeCertificate(a, b)`, "b.origin must be a.result": the second run must start where the first ended. The Sol cell built that rule. But `origin` is not where a run starts. It is the anchor of a `within` claim, and a caller that runs a Tix chain in two pieces gives both pieces the same origin, the program as compiled from source, because the meaning gate of every tolerance pass compares with it. Take `mlp`, `inline` run first and `split-sum` run on its result, both with `{ origin: mlp.origin }`. The first certificate has `origin = mlp.origin` and `result = r1`; the second has `origin = mlp.origin` and `input = r1`. Under the guide's rule `b.origin` (`mlp.origin`) is not `a.result` (`r1`), so the composition is undefined, although `seq(inline, split-sum)` from `mlp.origin` gives a well-defined certificate with a `within` relation. That is lane 2C-2's exact case, and the reviewer's probe P4 shows it on the Sol build:

```text
P4 origin given: true  a accepted b accepted composed: undefined | seq: {"kind":"within","observe":"tix.f32-words","anchor":"origin","bound":"tix.fixed/binary32"}
P4 origin given: false a accepted b accepted composed: {"kind":"within",...,"anchor":"origin",...} | seq: {"kind":"within",...}
```

The second line shows the rule is wrong in the other direction too. Without an explicit origin, each run's origin defaults to its own input, so `b.origin = r1 = a.result` and the old rule composes. But `b`'s `within` claim is a bound on the distance from `r1`, not from `mlp.origin`, and a bound about one anchor does not become a bound about another without adding bounds, which the relation algebra does not do (a later `within` replaces what came before because it is a claim about the origin directly; IRWB-079 §4.4). The old rule composed a claim the two runs had not established.

The Opus cell found the first half while writing the eighth law test (its diary step 3, item 4) and designed the rule the port moved onto the merged code:

```ts
// src/framework/strategy/chain.ts, at p2-done
export function composeCertificate(a: Certificate, b: Certificate): Certificate | undefined {
  if (!same(a.result ?? a.input, b.input)) return undefined;                    // b starts where a ended
  if (b.relation?.kind === 'within' && !same(a.origin, b.origin)) return undefined;   // b's bound is about a's anchor
  return certificate({
    origin: a.origin, input: a.input,
    ...(a.result && b.result ? { result: b.result } : {}),                       // seq(a, b) has no result if b refused
    relation: !a.chain.length ? b.relation : !b.chain.length ? a.relation
            : a.relation && b.relation && composeRelation(a.relation, b.relation),
    evidence: all('chain', ...partsOf(a.evidence), ...partsOf(b.evidence)),      // flat, as seq's
    steps: [...a.steps, ...b.steps],
  }, lazyChain([...a.chain, ...b.chain]));
}
```

Two more details are deliberate. The evidence is *flat*: a chain's evidence is `all('chain', ...stepEvidence)`, and `partsOf` opens a chain certificate's own conjunction, so the composed evidence has the same parts as `seq(a, b)`'s, part for part. The merged cell had nested it as `all('chain', a.evidence, b.evidence)`, which has the same verdict and strength but a different shape. And the result is `b.result` only when both certificates have one. The Opus cell had written `b.result ?? a.result`, which reports `a`'s result when `b` refused; the port's author kept the law instead, because `seq(a, b)` has no result when its second part refuses (IRWB-104 design note). On the merged build the reviewer's P4 now reads: with an explicit origin, composed and `seq` both `within` at the origin; without one, undefined.

The law the eighth test states is `composeCertificate(run(a).certificate, run(b).certificate)` equals `run(seq(a, b)).certificate` on relation, evidence core, premises, pairs, origin, input, result, chain length and steps. It is `seq`'s associativity, written on certificates.

### 2.8 What 2A measured

The Sol cell's acceptance (`report/02-lane-2a-implementation-and-acceptance.md`): the nine law tests of the guide's §4.5, committed first as `todo` tests in `08283f3` and passing at the end; the baselines `no differences` after the split and after the lazy stages; every CPU suite passing (typed 263, framework 243, workbench 34, stdlib 93, Tix 101); 383 exported names (−1) and 12,286 framework lines (+87). The exported names that changed in wave 1 as a whole, read from the trees at `p2-base` and `717f183`:

| Removed | Added |
|---|---|
| `functionCheck`, `differentialCheck`, `fromEnsures` (`check/application.ts`) | `ensuresContext` (`check/application.ts`) |
| `Outcome`, `Status`, `RevisionRef` (`strategy/chain.ts`) | `prepareApplication`, `PreparedApplication`, `dischargeChecks` (`passes/transformation.ts`) |
| | `composeCertificate` (`strategy/chain.ts`) |
| | `decision` (`passes/decision.ts`, lane 2E) |

### 2.9 A boundary the lane found and left

The Sol cell probed a case the guide had not named (`scripts/04-stale-held-record.mjs`): a fused run whose two steps each hold a contract execution, with one contract's analysis dependency invalidated after both discharged and before the publication. The output:

```text
publication error: A semantic dependency changed before commit
head unchanged: true
executions: [ [ 'first.contract', 'accepted' ], [ 'second.contract', 'rejected' ] ]
```

The store's head did not move, so no unchecked revision became visible. But the first contract's execution had committed before the second refused. The analysis manager validates and commits one prepared execution at a time and has no batch preflight or rollback of an accepted execution. The fix, a transactional batch commit of held executions with one dependency check, belongs in `analysis-manager.ts`, which phase 3 owns (section 11.4).

## 3. Two cells for 2A, a blind review, and a port

### 3.1 Both cells met every gate

Lane 2A ran in two cells because every wave 2 lane calls the API it defines: its design is the one choice the other lanes copy (diary step 2). The cells were IRWB-100-A (Opus, an Agent with its own worktree) and IRWB-100-B (Codex Sol at medium effort). Both started from `3879b3f` after the restart of section 9.2, both wrote the nine law statements as failing tests first, and both ended green:

| | IRWB-100-B, Sol medium ("X") | IRWB-100-A, Opus ("Y") |
|---|---|---|
| Head | `5510df3` (merged as `edb66cc`) | `7ed9a9f` |
| Nine law tests, suites, baselines | pass, pass, `no differences` | pass, pass, `no differences` |
| Fused / validated, geometric mean | 0.996 (5 rounds) | 0.984 (7 rounds); 1.031 (5-round confirmation) |
| Stepwise / stepped, geometric mean | 1.029 (5 rounds) | 1.015 (7 rounds); 0.998 (5-round confirmation) |
| Projects over 1.5× | 0 | 0 in the 7-round run; `algebra` (19 ms) in the confirmation |
| Exported names | 384 → 383 | 384 → 383 |
| Lines, framework + Typed + Tix | +87 | +342 |
| Lines added in `src/framework` (scorer) | +689 | +945 |
| Phase API | `prepareApplication` returning `PreparedApplication` with methods | `prepareSteps`, `dischargeSteps`, `Prepared.publish`/`release`, `realize` |

The Opus cell's profile of chess-search before any change (its report, section 4) found the same cause as the Sol cell's, in finer detail: two intermediate machine-stage artifacts at 410 and 388 ms of `createIRArtifact`, three completed step correspondences at 543, 281 and 282 ms, and the cover correspondence at 571 ms, which the chain computes inside the end-to-end check and `lowerImageValidated` inside its `prepare`: "the same work booked to different frames". Its lazy stage is a `Proxy` too (`onDemand`), described in its report as "call-by-need (lazy evaluation with sharing)".

When two cells build the same design and prove it equally, the round's rule from the earlier phases is to merge the smaller or tighter change (report 19, section 9.2). The two cells differed by 255 lines, most of it, by the reviewer's count, comments (about 155 lines of code for X, 252 for Y; diary step 4). But both met every gate, and the scorer cannot see the properties that would matter to the three lanes that build on 2A: what happens on the exits that no acceptance test exercises. So the coordinator asked an independent Opus reviewer to compare the two builds blind, as X and Y, and to probe both.

### 3.2 What the review found, with its probes

The reviewer's probes are in `IRWB-099/scripts/review-2a/`. Each takes a worktree as its argument and imports that worktree's `dist/`, so the same probe runs against both builds. The outputs below are this report's run of `01-probe.mjs` and `02-probe.mjs` against the two cells' worktrees (heads `5510df3` and `7ed9a9f`); they reproduce the findings the coordinator recorded.

| Probe | What it does | X (Sol) | Y (Opus) |
|---|---|---|---|
| P1 | a stepwise chain whose publication throws (another writer moves the store's head during the check): is the analysis the step computed on its unpublished candidate still cached? | `still cached: false` | **`still cached: true`** |
| P2b | a v6 contract with only an `input` port, on a chain step | accepted in both modes | **rejected: `Port names do not match contract`**, both modes |
| P3 | `attemptStep(lying, { tolerate: ['rejected', 'undecided'], refusedBy: ['ensures'] })` on a false preservation claim | `rejected {"phase":"preserves","id":"p.count"}` | **`unchanged`**: no `refusedBy`, so the claim is tolerated |
| P4 | `composeCertificate` for 2C-2's case: `inline` then `split-sum` on `mlp`, with and without an explicit origin | **with origin: `undefined`**; without: composes | with origin: composes; without: `undefined` |
| P5 | a pending chain given a store | **`undecided revisions=0`**: the store silently ignored | throws `A pending chain publishes nothing; give it no store` |
| P6 | an `eligible` refusal: does `Outcome.refused` say so? | **`refused = null`** | `{"phase":"eligible","id":"p.inel"}` |
| P7 | a check in a fused chain that freezes, clones, serializes, lists and spreads its cross-IR candidate | freeze, JSON, keys, spread work; `structuredClone` throws | **freeze, JSON, keys and spread throw `TypeError`**; `structuredClone` throws |

The P7b variant of `02-probe.mjs` names Y's freeze failure exactly: `'ownKeys' on proxy: trap returned extra keys but proxy target is non-extensible`. A Proxy whose target is frozen empty must not report keys the target lacks; X's `deferredRecord` avoids the invariant by assigning the materialized fields into the target before freezing it.

The coordinator's summary of the review (diary step 4) sorts these by who they hurt:

- **Y's findings:** the cleanup bug of P1 (the chain popped the step from its open list before `publish()`, `chain.ts:400` in Y's build, so a throwing publication skipped the invalidation); the `origin`-port rejection of P2b, which would hit any v6 contract with an `input` port on a chain; the stage proxy that breaks `Object.freeze` (P7); and no `refusedBy` (P3), "so 2D's loops would silently skip a false preservation claim".
- **X's findings:** the certificate rule of section 2.7 (P4), which fails whenever an explicit origin is given; the nested evidence; the silent store drop (P5); no `eligible` phase (P6); and weaker law tests. The reviewer ran Y's nine tests against X's build (`y-tests-on-x.test.mjs`): 7 passed and 2 failed, item 4 (`Missing expected exception`, `/publishes nothing/`) and item 8 (`assert.ok(composed)` on `undefined`). The probe directory also holds the other direction, X's tests against Y's build (`x-tests-on-y.test.mjs`); the diary does not record its result.

### 3.3 Why X was merged

The decision (diary step 4) was correctness first, weighted by the path of the lanes to come. Y's P1 cleanup bug and its missing `refusedBy` both sit on 2D's path: Typed's pipelines publish stepwise to a manager that later passes read, and they must tolerate a rejected meaning check without tolerating a false preservation claim. Y's P2b rejection would hit any v6 contract on a chain. X's gaps, by contrast, were a small rule that Y had already written and tested (P4), a throw where X dropped silently (P5), and one enum value (P6). X was tagged `p2-2a-sol` and merged; three things were ported from Y.

Notice what decided it. Neither cell's acceptance tests reached P1, P2b, P3 or P7. The scorer's columns, which had separated cells in earlier phases, were identical here: both builds clean, both suites passing, both baselines `no differences`, no assertion removed, no oracle file touched (`lanes-scores.jsonl`, rows `p2-a-sm-irwb-100-b` and `p2-a-op-irwb-100-a`). The difference was found only by probing exits each design handles implicitly, and the review wrote those probes as runnable files rather than as judgements.

### 3.4 The port, and how its tests were shown to bite

The port was its own ticket, IRWB-104, run by an Opus agent in a worktree the coordinator created at `p2-2a-sol` (worktree `p2-a-port-irwb-103`, branch `p2-a-port/irwb-103`), so that it started from the right base (section 9.2 and report 19, section 9.3, explain why the coordinator no longer lets an isolated agent make its own worktree). It moved, by its report:

| File | Change |
|---|---|
| `strategy/chain.ts` | `Certificate.input`; `composeCertificate` on `b.input = a.result ?? a.input` with the `within`-anchor rule, flat evidence and the result rule; a pending chain with a store throws; the module header restored |
| `passes/outcome.ts` | `Outcome.refused.phase` may be `'eligible'` |
| `passes/transformation.ts` | an `eligible` refusal carries `refused: { phase: 'eligible', id: t.id }` (one line) |
| `tests/framework/c2-chain.test.mjs` | X's nine tests replaced by Y's nine, item 8 extended, items 10 (`refusedBy`) and 11 (`eligible`) added |

Y's tests are stronger in a specific way: they use real Typed and Tix programs where X's used toy steps. X's item 1 checked one false preservation claim on a toy; Y's runs `typed.fold`'s five true claims in both modes and a lying `lvn` on `value-numbering` that claims `typed.loops`. X's item 3 used `bytecode-vm` only; Y's adds `sha-chacha`, checks the mode law on the evidence core and the certificate's parts, and asserts that the plant actually strikes. X's item 8 composed two exact toy steps without an explicit origin, the one case the old rule handled; Y's composes `inline` and `split-sum` on `mlp` with an explicit origin, and the port added both of X's cases back as further statements.

A test that passes proves little about a test suite. The port therefore checked that each new or strengthened statement fails on the code it guards. `scripts/02-mutations.sh` edits the built `dist/framework/strategy/chain.js` with `sed` one mutation at a time, runs only the relevant test by name, restores the file, and at the end runs the whole file:

```bash
echo "== nested evidence (X's old form)"
sed -i "s/evidence: all('chain', ...partsOf(a.evidence), ...partsOf(b.evidence)),/evidence: all('chain', a.evidence, b.evidence),/" $F
grep -c "all('chain', a.evidence, b.evidence)" $F; run '^8\.'
cp $F.orig $F
echo "== X's old rule (a.result is b.origin)"
sed -i 's/if (!same(a.result ?? a.input, b.input))/if (!a.result || !same(a.result, b.origin))/' $F
...
```

The `grep -c` line before each run prints 1, which shows the substitution actually applied; a mutation probe whose pattern silently fails to match would report a pass that means nothing. The output:

| Mutation | Test run | Result |
|---|---|---|
| nested evidence (X's old form) | item 8 | 0 pass, 1 fail |
| X's old rule (`a.result` is `b.origin`) | item 8 | 0 pass, 1 fail |
| no `within`-anchor rule | item 8 | 0 pass, 1 fail |
| pending ignores the store (X's old form) | item 4 | 0 pass, 1 fail |
| `refusedBy` ignored | item 10 | 0 pass, 1 fail |
| restored | all | 11 pass, 0 fail |

The reviewer's `y-tests-on-x` probe, copied into the port's ticket with its paths rewritten, went from 7 pass and 2 fail on `edb66cc` to 9 pass and 0 fail after the port. The port's acceptance: framework 246 pass and 1 todo, typed 263, workbench 34, stdlib 93, labs 73, Tix 103, baselines `no differences`, 384 exported names before and after (the new `Certificate.input` is a field, not a name). The brief had said 385 names at the base; the port measured 384 and reported the measured value. Both are consistent: 2E's `decision` had raised the count to 385 on the branch, and the Sol cell's −1 brought it back.

On the merged build at `p2-done`, the reviewer's probe reads P1 `false`, P2b accepted, P3 `rejected` at `preserves`, P4 composed with an origin and undefined without, P5 throws, P6 `{"phase":"eligible",...}`: every finding of the review closed in X's favour. P7's `structuredClone` of a fused cross-IR candidate still throws `DOMException`, which neither cell reported (section 11.5).

## 4. Lane 2B: Typed's backend as one term

### 4.1 The term

Typed's backend lowers a `typed.blocks` artifact to an RV32 image in four cross-IR steps on a machine IR, `rv32.mach`, built by `backendSteps` in `src/typed/backend/steps.ts`:

| Step | From → to | Obligation | Strength |
|---|---|---|---|
| `rv32.select` | `typed.blocks` → mach, virtual registers | v6 contract `rv32.mach-agrees` (the machine interpreter against the evaluator, sampled), or J1's `rv32.select-symbolic` (by blocks) | sampled; per block proved or sampled |
| `rv32.coalesce` | mach → mach | `rv32.equations` (translation validation) | proved |
| `rv32.allocate` | mach → physical | `rv32.equations` | proved |
| `rv32.encode` | physical → `rv32.image` | `rv32.decodes` (every word disassembles) | proved |

Coalescing is `eligible` only when some function's variant chose it. The production lowering used everywhere outside tests is a different transformation, `typed.lower-rv32` (`compile.ts`), which 2B did not touch; `lowerImageStepped` and `lowerImageValidated` are the backend's research form, called only by tests (finding 9). So 2B had no baseline exposure, and its value was the deleted lines and the certificate.

The lane (IRWB-105, Opus) wrote the term in `src/typed/backend/chain.ts`, which had held the spike's prototype:

```ts
// src/typed/backend/chain.ts, at p2-done
export function backendTerm(o: BackendTermOptions = {}): SeqTerm {
  const steps = backendSteps(o.check, { ...stepFunctions, ...o.fns }, o.selection === 'symbolic' ? 'symbolic' : 'sampled');
  const params = { options: o.options ?? {} };
  const relation = exact(TYPED_RUN, 'input');                     // every step exact on 'typed.run'
  const term = seq(
    step(steps.select, { relation, params, ...(o.selection === 'elimination' ? { obligations: [] } : {}) }),
    attemptStep(step(steps.coalesce, { relation, params })),      // the default tolerance: ineligible only
    step(steps.allocate, { relation, params }),
    step(steps.encode, { relation, params, outputId: o.id }),
  );
  return o.endToEnd ? spanning(term, contractCheck(loweringContract(o.check), { bind, correspondence })) : term;
}
```

The relation `exact('typed.run', 'input')` names the observation every step is exact on: the result, trap class and memory of each function on each input. `selection` chooses selection's obligation: `'sampled'` (the default, the transformation's own `rv32.mach-agrees`), `'symbolic'` (J1's per-block check), or `'elimination'`, which gives selection no check of its own so that a refusal of the spanning check blames it. The spanning check is the lowering's own contract, `rv32.image-agrees`, run on the emulator against the evaluator, with the image's `covers` correspondence built from the entity lists the first and last steps' correspondences already hold (the endpoint getters of section 2.4).

### 4.2 The two lowerings as the term's two modes

```ts
export async function lowerImageStepped(blocks, options = {}, opts) {
  const o = await run(backendTerm({ options, check, fns, selection, endToEnd, id }), blocks, {
    manager,
    ...(opts.validate === false ? { pending: { reason: 'lowerImageStepped: validate is off' } } : { store: opts.store }),
  });
  if (!('result' in o)) throw rejection(o, blocks, check, 'rv32.end-to-end');
  return { image: o.result.artifact, get correspondence() { ... }, steps, chain: certificate.chain, certificate };
}
export async function lowerImageValidated(blocks, options = {}, opts) {
  const selection = opts.selection === 'symbolic' ? 'symbolic' : 'elimination';
  const o = await run(backendTerm({ options, check, fns, selection, endToEnd: opts.endToEnd !== false, id }),
                      blocks, { manager, store, mode: 'fused' });
  if (!('result' in o)) throw rejection(o, blocks, check, 'rv32.select');
  return { image, get correspondence() { return (correspondence ??= imageCorrespondence(blocks, image)); }, result: o.result, certificate: o.certificate };
}
```

Both keep their signatures and their errors and now also return the certificate. `validate: false` became `pending` (the reason the guide's finding 11 asked for an "owe everything" mode). What was deleted from `steps.ts` (IRWB-105 report): both hand compositions and their helpers (`rejected`, `Refused`, `endToEnd` and `endToEnds`, `locateRejectedSelection`, the `failed` tagging of evidence), and `selectedWith` and `factsFor`, the side map through which J1's check had read its step's facts. The file went from 1,414 to 1,022 lines. One behaviour moved rather than vanished: the stepped lowering's end-to-end check had been a fifth application, `rv32.end-to-end`, and is now the chain's spanning check. The one test whose assertions changed in substance (`backend-steps.test.mjs`, the `endToEnd` test) now reads three steps and the spanning part from the certificate, where it had read a fifth step. The design note's decision 4 gives the reason: synthesizing a fifth `steps` entry from the chain's result would be "a faked record, which 2A removed from the chain itself".

### 4.3 `StepRejected` from the certificate

A refused lowering throws `StepRejected(step, check, traces, evidence, cause)`: which step was refused, which check refused it, and for each blamed instruction the source statements it came from. Before 2B, the two lowerings built it in different ways, and the validated lowering traced through no correspondences at all. The cell's second new test failed at the base "on substance, not only on a name: the two lowerings trace a coalescing problem to different entities" (IRWB-105 diary). Now one function, `rejection(o, blocks, check, spanned)`, reads it off the outcome:

- **step:** the step report whose status is `rejected` or `undecided`; when none, the spanning check refused, and the wrapper's blame applies (`rv32.end-to-end` stepped, `rv32.select` by elimination validated).
- **check:** `o.refused.id`; when the refusing obligation is a v6 contract (evidence method `contract`), the claim of its failing part, which is the invariant's id (`rv32.mach-agrees`, `rv32.image-agrees`).
- **problems:** that obligation's `detail.problems`; when selection is blamed without any, the first disagreeing case, located on the selected stage the outcome already holds.
- **traces:** `traceBack` over the certificate's `chain` up to the refused step.

The guide's sketch had said the location "still re-runs `locateRejectedSelection`". The cell did not follow that literally (report, finding 2): the step functions are deterministic, so the stage the outcome holds is the one re-selection would produce, and the helper was deleted. The cell noted that restoring it is three lines.

`traceBack` and `correspondencePairs` are domain-independent (an inverse trace through a list of correspondences, and the pairs of one correspondence), so they moved verbatim to `src/framework/ir/correspondence.ts` and are re-exported by the backend barrel. That is the lane's +2 framework names.

### 4.4 The coalescing plant, in both modes

Section 1.5 showed the spike's stepwise mode accepting an image with the planted coalescing bug. With the default tolerance, a coalescing step whose check fails ends the run in both modes. This report's run of probes 02 and 05 inverted against the `p2-done` build (a script kept outside the repository; section 12):

```text
bytecode-vm
    stepwise rejected refused={"phase":"ensures","id":"rv32.equations"} [select:accepted coalesce:rejected]
    fused rejected refused={"phase":"ensures","id":"rv32.equations"} [select:accepted coalesce:rejected]
    lowerImageStepped: StepRejected step=rv32.coalesce check=rv32.equations statements=["s:runVm.12"]
    lowerImageValidated: StepRejected step=rv32.coalesce check=rv32.equations statements=["s:runVm.12"]
sha-chacha
    ...                                                                  statements=["s:sha256Block.123"]
lz-roundtrip
    ...                                                                  statements=["s:compress.45"]
```

Both modes refuse at the same obligation, and both lowerings name the same step, the same check and the same source statement. In fused mode the step list stops at coalescing: allocation and encoding were prepared but never discharged, and their report slots stay empty. The mode law holds on this input because no step that ran was tolerated after a refusal. The same run puts O2's `fold` on the chain with the meaning contract as `also`, probe 02 inverted, and the chain's evidence now has the runner's six claims in both modes: `typed.optimization:holds/sampled` and the five `preserves:` claims, four `proved` and `typed.reaching` `sampled`.

### 4.5 Premises in the certificate

With 2A's `Evidence` answers, the validators' `ensures` return `equationsEvidence`, `encodingEvidence` and `symbolicSelection(check).run(ctx)` directly, and their premises reach the record and the certificate. The cell's probe at its base (`scripts/01-probe-assumptions.out.txt`) shows the chain's certificate with 3 premises and the equation and decoding premises missing; the third new test checks that `lowerImageValidated`'s certificate after J1 lists a range-fact premise and the validators' premises, equal to the stepped lowering's.

### 4.6 The cost, and the gap the lane reported

The wrappers cost what the chain costs. The cell's probe 03, five interleaved rounds against a fresh base build at machine load 5 to 8: stepwise / stepped 1.007× by geometric mean (0.996 by sum, 15 projects over 1.05×), fused / validated 1.021× (0.984, 21).

The lane's first finding is a framework gap. Under selection by elimination, the select step has no obligation, so its evidence is `declared`, and `all` takes the weakest holding part:

```text
validated selection=elimination: holds/declared parts=[rv32.select:holds/declared, rv32.allocate:holds/proved, rv32.encode:holds/proved, spanning:holds/sampled]
validated selection=symbolic:    holds/sampled  parts=[rv32.select:holds/proved, rv32.allocate:holds/proved, rv32.encode:holds/proved, spanning:holds/sampled]
```

(This report's run on `first-steps` at `p2-done`; the cell's report states the same parts.) The end-to-end claim was established by the spanning check, at `sampled`. The certificate reads `declared` because the chain cannot say that a spanning check discharges a step's claim: elimination is an inference ("the static validators held, the image agrees, so selection is right on these cases"), and the evidence algebra has no form for it. The cell reported it as "a framework concept, not built here", and the coordinator recorded it for phase 3 or 5 (diary step 6). Section 11.1 returns to it.

The lane's numbers: names 384 → 386 (the two moved functions; "no framework name became unused through this lane, so none could be deleted to offset them"), lines 42,358 → 42,181 (−177: Typed −205, framework +28). Suites: typed 266 pass and 2 skipped, framework 246 and 1 todo, workbench 34, stdlib 93, Tix 103, baselines `no differences`.

## 5. Lane 2C-1: the split lowering as a parameter, and the fused-sum policy

The guide split lane 2C into two parts (finding 15), because three of its five items need nothing from 2A and could run in wave 1. Lane 2C-1 (IRWB-102, Codex Astra medium) did those three, each followed by a build and the baselines.

### 5.1 The split strategy as a parameter of the lowering

T10's split-k strategy had its own entry point, `lowerSplitCuda` (`split-lowering.ts`), which called `scheduleSplitFunction` and wrapped the emitted source as a *supplied* unit. A supplied unit's correspondence is its manifest's, not the composed correspondence of the schedule chain, so a split kernel had weaker provenance than an ordinary one. The lane made the split strategy a parameter of the checked lowering itself: `CudaLoweringParams` gained `split?: boolean` (default false), `lowerTix` selects `scheduleSplitFunction` or the ordinary strategy and composes the schedule correspondences either way, and `lowerSplitCuda` and `runSplitCuda` now call the public lowering and run paths. The contract gained a `split` port, so its inputs changed, and both `tensor.lower-cuda` declarations went from version 3 to 4 (decision 2C-1a).

The evidence that nothing else changed is a comparison of source hashes. Before editing, the cell captured the SHA-256 of the old split entry point's CUDA source on six corpus programs and one warp row sum, each original and after split-k, fused and unfused (`scripts/01-split-source.before.txt`, 28 rows). After the change, both split routes reproduce all 28 digests.

### 5.2 The staging refusal moves into the fusion policy

The fusion planner (`fusionPlan` in `fusion.ts`) decides, per kernel, which reduction terms are *staged* (computed by idle threads into a float buffer before the row is folded), and records a refusal with a reason for every term it does not stage. One refusal lived elsewhere: the emitter filtered fused sums out of the staged terms, with a comment saying the refusal belonged in `fusion.ts`. A *fused sum* is a sum whose products T11's `contract` pass marked for fused multiply-add: its terms are exact products, rounded once each when the addition rounds, so storing them in a binary32 buffer would add a rounding the check's bound does not account for. The move is one line in the planner and one fewer condition in the emitter:

```diff
// src/tensor/fusion.ts
+          if (r.fused) return refuse("a fused sum's terms are exact products, not binary32 values");
// src/tensor/cuda-source.ts, emitGroup
-      .filter(t => t.statement === m.name && !outer[t.reduction].fused)
+      .filter(t => t.statement === m.name)
```

The plan now describes what the kernel computes: before the move, a plan could list a staged term that the emitter then silently did not stage. The cell's new test builds a costly product sum that would otherwise be staged beside a `max`, runs `contract`, and checks that the plan records the kernel, statement, reduction ordinal and the arithmetic refusal, keeps the `max` staged, and emits a fused multiply-add. Before the move the refusal list was empty.

### 5.3 `split-k` leaves fused sums alone, and a pinned test changes

`split-k` matched reductions with its own signature, `splitSig`, which read a fused sum as `reduce:sum`, a rule written before the `:fused` mark existed. So `split-k` after `contract` split every fused sum and dropped its mark. Phase 1 had pinned that as "today's behaviour" (decision 4A-1, `split-k.test.mjs:200-226`), with a comment that "the semantic choice belongs to lane 2C". The guide made it a blocking finding (16), and the coordinator chose (2C-1b): `split-k` leaves fused sums alone. The lane deleted `splitSig` and matches with the shared `exprSig`, which distinguishes a fused sum from an ordinary one, and advanced `tensor.split-k` to version 2 because its observable rewrite changed (`split-max` stays at version 1).

The pinned test changed as the brief named. Before, on `matmul`, `mlp` and `attention`, it asserted that the mark is dropped and every sum is split twice:

```js
assert.ok(s.changed, `${name}: split-k split the fused sums`);
assert.equal(after.fused, 0, `${name}: the mark is dropped, as today`);
assert.equal(after.sums, before.sums * 2);
```

After, it asserts that each fused expression is structurally unchanged, that `matmul` and `mlp` keep their revision, and that in `attention` only the ordinary normalization sum `z` gains `blocks` and `tail` axes:

```js
assert.deepEqual(fusedSums(after), fusedSums(before), name);
assert.equal(s.changed, name === 'attention', name);
if (name === 'attention') {
  const z = after.find(stmt => stmt.name === 'z').expr;
  assert.equal(z.axes[0].extent.kind, 'blocks');
  assert.equal(z.body.axes[0].extent.kind, 'tail');
} else assert.equal(s.artifact.revision, c.artifact.revision, name);
```

Why leave fused sums alone rather than split them and keep the mark? The cell's design note gives the reason: reconstructing the fused marks inside the split would introduce chunk partials and change the accumulation order, so the product would no longer stay exact until the one rounding `contract` claims. Leaving them alone keeps `contract`'s one-rounding-per-term claim and is the smaller change. No baseline covers it, because the corpus has no fused sum before `contract`, which no baseline runs.

### 5.4 Numbers, and a forwarding gap

Names 384 before and after; Tix lines 5,355 → 5,340 (−15). All three baselines checks `no differences` (`archive/baseline1.log` to `baseline3.log`); every CPU suite passing (727 tests, typed 263, framework 234, workbench 34, stdlib 93, Tix 103). The GPU suites were left to the coordinator, who ran them after merging 2C-1 and 2E (`various/01-validate-2e-2c1.txt`): 30 pass. The cell reported one gap at its ownership boundary: `checkLowering` and `runCudaUnit`'s checker rebuild their options with `fuse` alone, so `checkLowering` with `split` set checks an ordinary unit. At `p2-done`, `checkLowering` still passes `{ fuse }` only (section 11.5).

## 6. Lane 2C-2: `optimizeTix` on the chain, and certificates on programs and CUDA runs

### 6.1 The optimizer as a chain

`optimizeTix(program, passes)` applies Tix's two optimization passes, `inline` (exact) and `split-sum` (tolerance), to a program `{ origin, current }`. At `p2-base` it built a plan with `passSequence`, registered each pass through the bridge, ran it under the plan interpreter, and rebuilt each step's record from the interpreter's execution log. Lane 2C-2 (IRWB-106, Codex Sol medium) replaced that with one chain run:

```ts
// src/tensor/index.ts, at p2-done
export function optimizeTix(program, passes, { rule = 'fixed' } = {}) {
  const { origin } = program;
  const terms = passes.map(pass => {
    const definition = pass === 'inline' ? inlinePass : pass === 'split-sum' ? splitPass : undefined;
    if (!definition) throw Error('Unknown pass ' + pass);
    return attemptStep(tixStep(definition, rule), { tolerate: ['rejected', 'undecided'], refusedBy: ['ensures'] });
  });
  const result = runSync(seq(...terms), program.current, { origin, inputs: { toleranceRule: rule } });
  const current = orThrow(result).artifact;
  const certificate = program.certificate ? composeCertificate(program.certificate, result.certificate)! : result.certificate;
  const steps = result.certificate.steps.map(({ outcome }, i) => /* the legacy TixStep, from the outcome */);
  return { program: { origin, current, certificate }, steps, certificate };
}
```

The step builder answers finding 12. T10's and T11's passes cannot declare their bound, because the bound is chosen by the *application's* tolerance rule (`fixed` or `running`), not by the pass. So `tixStep` normalizes the pass's spelling with the bound of the selected rule:

```ts
// src/tensor/passes.ts
export const TIX_OBSERVATION = 'tix.f32-words';
export function tixStep<P>(pass: Transformation<Module, {}, P>, rule: ToleranceRule, params?: P) {
  return step(pass, { relation: relationOf(pass.relation, TIX_OBSERVATION, `tix.${rule}/binary32`), params });
}
```

An exact pass keeps its input anchor; a tolerance pass becomes `within('tix.f32-words', 'tix.fixed/binary32')` or `tix.running/binary32`. The builder also covers the stand-alone `split-k`, `split-max` and `contract` transformations without changing their declarations. The Tix meaning gate reads the origin from the ensures context, with the old `inputs.origin` as a fallback for callers that apply a pass directly.

### 6.2 A program that carries how it was reached

Finding 13 was that a `TixProgram` carried no record of how `current` was reached from `origin`, so a CUDA run could not state the end-to-end claim even in principle. `TixProgram` now has an optional `certificate`. `optimizeTix` composes a program's existing certificate with the new run's, which is exactly 2A's `composeCertificate` case with an explicit origin: two `within` runs anchored at the same origin, the second starting where the first ended. The cell's new test checks that optimizing in two partitions gives the same certificate as optimizing once. For a program whose `current` a caller supplied directly, with no certificate, the new certificate starts at `current` and names the supplied origin: "there is no recorded history before current" (design note).

### 6.3 A certificate on every CUDA run

`runCudaUnit` checks the unit it is about to run as an application of `tensor.lower-cuda` to the program's current revision, with that unit as the candidate, so that a run never returns the output of a unit the check rejected. The lane routed that check through the chain as a one-step asynchronous lowering run, shared by the checked and the owed path (the owed one uses `pending`). The design note gives the reason for checking the supplied unit rather than preparing a fresh one: "Preparing a fresh unit for this check would lose the guarantee that the unit which runs is the one checked." The checker's `certify` returns the legacy `lowering` field unchanged and the composed certificate:

```ts
return {
  lowering: options?.pending
    ? { status: 'pending', check: 'tensor.cuda-meaning', ...options.pending }
    : { status: 'accepted', check: 'tensor.cuda-meaning', relation: verdict.relation },
  certificate: program.certificate ? composeCertificate(program.certificate, certificate)! : certificate,
};
```

So `CudaRun.certificate` for `mlp` after `optimizeTix(['inline', 'split-sum'])` composes three steps: `inline` (exact at the input), `split-sum` (within the fixed bound at the origin) and the lowering (exact, bit for bit, checked on the GPU). The composed relation is the `within` claim at the origin that section 1.2 said no value held. A CPU test pins exactly this (`tests/tensor/chain.test.mjs`, "the CUDA run receipt composes optimization and supplied-unit lowering on CPU"): the steps are `tensor.inline`, `tensor.split-sum`, `tensor.lower-cuda`; the relation equals the program certificate's; the evidence is `holds/sampled`; and the owed variant has the same result and relation with evidence `unknown`, reason `owed: CPU only`.

### 6.4 Tests and numbers

Three new CPU tests in `tests/tensor/chain.test.mjs`, committed first as `todo` tests: split-sum anchored at the origin, partitioned optimization equal to a single run, and a CUDA-run-shaped result with checked and pending certificates computed with the CPU evaluator, so that the real CUDA differential runs without a GPU request. The rule tests pin the five pass relations and the `undecided` status under the running rule. `run-checked-gpu.test.mjs` gained origin, steps and verdict assertions beside its existing deep equality on `lowering`; the coordinator ran it after the merge.

| File | Line delta |
|---|---:|
| `src/tensor/index.ts` (the plan, registry, evidence queue and record scan replaced) | −27 |
| `src/tensor/passes.ts` (`TIX_OBSERVATION`, `tixStep`, the step constants) | +9 |
| `src/tensor/cuda-contract.ts` (one lowering chain shared by the check view and the run certificate) | +33 |
| `src/tensor/chain.ts` (kept as a 3-line re-export for the framework laws and the guide's probes) | −18 |
| **Lane** | **−3** |

Names 384 before and after. The cell's report says plainly what that means for the phase: "The phase-wide deletion gate still requires review on this worktree."

## 7. Lane 2D: Typed's four pipeline loops as one term

### 7.1 Four loops, four refusal tests

A Typed *pipeline* is a named list of passes (`PIPELINES` in `src/typed/passes.ts`; `O2` has 16 entries). Four loops applied one at `p2-base`, each 20 to 50 lines, each with its own record of a step (guide §2.8):

| Loop | Where | Per pass | On a refusal |
|---|---|---|---|
| `Program.pipeline` | `typed/program.ts` | `applyWithOutcome` with the meaning contract; on a change, push a revision onto `this.revisions` | rejected or undecided: recorded, continue; ineligible or a false preservation claim: thrown |
| `runPipeline` | `typed/project.ts` | `applyOutcome` with the contract, over artifacts; returns `PipelineStep`s | the same |
| `runPasses` | `typed/sccp.ts` | a host's `applyWithOutcome`, with the SSA passes resolvable | the same |
| the workbench's | `workbench/programs.ts` | `Program.pipeline` when every step is checked; otherwise its own loop | the same |

The refusal rule is the same in all four, and so was its implementation's weakness: `Outcome` did not say what refused, so each loop had its own copy of `lyingAboutPreservation`, which searched the failing evidence part for a claim starting with `preserves:` to tell a false preservation claim (thrown) from a failed meaning check (skipped). And `Program.applyWithOutcome` dug the meaning check's case count out of the contract's execution record (finding 24). Beside the four loops sat `typed/strategy.ts` (61 lines), the same pipeline as a plan, whose only callers were tests.

The guide called 2D the lane with the phase's largest baseline exposure, for a reason that is about order rather than about what is checked. The census the baselines record is read from `p.revisions` after `Program.pipeline`, and the image hashes are of the artifact it ends at. A preservation claim runs only when its analysis is cached on the input, and a transferred fact changes what later passes find cached. So the chain must call the analysis manager in the same order as the loop did, and the brief required the baselines after each loop was moved, in a fixed order: `runPipeline`, `Program.pipeline`, `runPasses`, the workbench's.

### 7.2 One term builder

The lane ran in two cells, IRWB-107-A (Codex Astra medium) and IRWB-107-B (Pi GLM 5.3 high), and both wrote the same term builder in `typed/project.ts`:

```ts
// src/typed/project.ts, at p2-done (the Astra cell's)
export function pipelineTerm<T>(names: readonly T[], { contract, resolve }) {
  return seq(...names.map(name =>
    attemptStep(step(resolve(name), { also: contract ? [contract] : [] }), {
      tolerate: ['rejected', 'undecided'],
      refusedBy: ['ensures'],
    })));
}
```

Read the tolerance as the loops' rule restated. A meaning check that fails (`rejected`) or cannot decide (`undecided`) refuses at `ensures`, which both filters accept, so the pass is the identity and the pipeline goes on. A false preservation claim also has status `rejected`, but it refuses at `preserves`, which `refusedBy` does not list, so the chain ends with that outcome. An `ineligible` pass is not in `tolerate` at all. In both cases each caller passes the chain's outcome to `orThrow`, which throws the runner's original error (`preserveViolated` or `illegal`), exactly the error the loops threw. The four `lyingAboutPreservation` copies are gone: at `p2-done`, a search of `src/` for the name finds nothing.

`runPipeline` keeps its signature and builds its `PipelineStep`s from the certificate's step reports. `runPasses` became one call of `program.pipeline(list, { resolve: passNamed, rejectionMessage: m => m.slice(0, 300) })`. The workbench's method delegates to a scratch `Program`, keeping its cache keys, replay, gate options and enable map. `typed/strategy.ts` was deleted with its one test (decision 2D-1), because the workbench's plan form is tested in `tests/typed/strategies.test.mjs`.

### 7.3 `onStep`: a per-step observer

`Program` records a revision for each pass that changed the program, with its edits, functions, correspondence, derivation, assumptions and the time it took (`ms`). A certificate replayed after the run has the reports but not the timing, and a run that faults after three passes has no certificate at all, though three revisions were published. The guide's decision 2D-2 was a per-step hook, the lane's one framework addition. The merged form:

```ts
export interface RunContext {
  /** Completed step reports in term order, with the time spent running each step (milliseconds). */
  readonly onStep?: (report: StepReport, ms: number) => void;
  ...
}
```

The timing is the subtle part, because the two modes interleave the phases differently. In stepwise mode, `runChain` starts a clock before `prepareApplication` and calls `onStep` after the step's publication and cleanup, so a step's `ms` covers prepare, discharge and publication, and the observer sees each revision published before the next step is prepared. In fused mode, the steps are prepared in one loop and discharged in another, with other steps' work between; the Astra cell times the two intervals separately and adds them (`elapsed[position] += …`), and calls `onStep` for every report in term order in the outer `finally`, after the chain's single publication (diary: "Preparation and discharge need separate timing intervals in fused mode to exclude time spent on other candidates"). A fused step's `ms` therefore excludes the shared final publication.

`Program.pipeline` then records revisions from the observer. The abridged code:

```ts
const active = names.flatMap((name, index) =>
  opts.enabled?.[name] === false ? [] : [{ name, index, pass: opts.resolve ? opts.resolve(name) : this.resolvePass(name) }]);
const steps = names.map(pass => ({ pass, skipped: true }));       // a disabled name keeps its position
const term = pipelineTerm(active, { contract: this.meaningContract(opts), resolve: entry => entry.pass });
let next = 0;
orThrow(await run(term, this.head, {
  origin: this.origin, manager: this.manager,
  onStep: ({ outcome }, ms) => {
    const { name, index, pass } = active[next++];
    steps[index] = 'result' in outcome
      ? this.recordStep(pass.typed.name, outcome.result, ms)        // the writer single applications use too
      : { pass: name, rev: `r${this.rev}`, edits: 0, changed: false,
          rejected: opts.rejectionMessage?.(outcome.error.message) ?? outcome.error.message.split('\n')[0] };
  },
}));
```

`recordStep` is the revision writer `applyWithOutcome` uses, so a pass applied alone and a pass applied in a pipeline produce the same revision record. The meaning check's case count is read from the `typed.optimization` part of the step's evidence, which carries `counts`, not from the contract's execution record (finding 24).

### 7.4 Manager-call parity

The baselines show that the artifacts, censuses and images are unchanged. They cannot show that the analysis manager was called in the same order, which is what the guide's reasoning about cached facts depends on. The Astra cell measured it directly (`scripts/02-manager-order.mjs`, `reference/manager-order.log`): on `first-steps` O2 with `typed.loops` cached on r0, repeated `Program.apply` and one `Program.pipeline` made identical ordered sequences of calls:

| Manager call | Count |
|---|---:|
| `analyseSteps` | 27 |
| `verifyTransformationSteps` (contract verifications) | 4 |
| `hasAnalysis` (cache lookups) | 13 |
| `preserveSteps` | 7 |
| **total, identical in order** | **51** |

The five revisions had identical hashes (digest `084c7889…`). The first run of the probe, on `blend`, had matched but made zero `preserveSteps` calls, because its first changed step did not keep the primed fact; the cell switched to `first-steps` and asserted that preservation ran, so the trace would discriminate the behaviour the brief identified (diary).

The baselines ran after each loop moved, in the brief's order, and each printed `no differences` (`reference/baseline1.log` to `baseline4.log`, commits `cf46ccd`, `3f138f3`, `9566788`, `8bcebec` on the cell's branch).

### 7.5 The two cells compared

Both cells built the same design and met every gate (`lanes-scores.jsonl`, rows `p2-d-am-irwb-107-a` and `p2-d-g-h-irwb-107-b`: clean build and `tsc`, no assertion removed, baselines `no differences`). They differ in what they deleted, what they tested and what they recorded:

| | IRWB-107-A, Astra medium (merged) | IRWB-107-B, GLM 5.3 high |
|---|---|---|
| Counted lines (framework + Typed + Tix) | 42,358 → 42,305 (**−53**) | 42,358 → 42,352 (**−6**) |
| All of `src/` | −82 (workbench −29) | −33 (workbench −27) |
| Exported names | 384 → 384 | 384 → 384 |
| Refusal tests | one test per entry point (artifact, `Program`, SSA, workbench), each with a real meaning counterexample, a planted undecided ensures, an ineligible requirement and a false `loops` preservation claim | a new `pipeline-chain.test.mjs`, one test per loop on the refusals that loop can reach; ineligible and false preservation through `Program.pipeline` only |
| `onStep` tests | `program.test.mjs`: a mixed accepted, ineligible and unchanged sequence in both modes under both drivers; and that the next step already sees a published revision | `c2-chain` item 12: once per step, in order, both modes, including a refused step |
| Manager-call parity | recorded: 51 calls, identical in order | argued from the baselines |
| `runPasses` rejection text | keeps the 300-character slice | the first line |
| Per-step `ms` | stepwise: prepare through publication; fused: prepare + discharge | prepare + discharge |
| An unknown pass name | fails before any pass runs | the same |
| Suites | typed 268, framework 246, workbench 35 | typed 266, framework 247, workbench 34 |

The Astra cell was merged because it deleted more, tested each refusal through every entry point, and recorded the manager-call parity (diary step 6). The GLM cell's report is candid about its line count: "The guide estimated this lane at −190 to −140: two of the four loops collapse into one-line delegations, and the step records' fidelity … is the code the loops' records did not have", and it warned that at its last commit the phase total was still above `p2-base`.

The cells shared one small behaviour change, which neither pinned: the term resolves every pass name before running, so a list with an unknown name now fails before an earlier valid pass runs, where the loops failed on reaching it. Both deferred the guide's decision 2D-3, a certificate of `Program`'s timeline, for the same reason: `revisions` can be undone and checked out, so a per-run composition would need an invalidation policy, and nothing reads it.

## 8. Lane 2E: `decision` in the framework

A *decision* is a choice an untrusted function makes, passed to a transformation as its parameter. The transformation's `eligible` validates the plan, `prepare` applies it, and an `ensures` check, `conforms`, confirms that the candidate realizes it. This is translation validation's division of labour (Pnueli, Siegel and Singerman, TACAS 1998; Necula, PLDI 2000): the producer of the choice need not be trusted, because the checker is. Tix's schedule IR had a 28-line constructor for such transformations, `planPass` in `tensor/schedule.ts`, with nothing tensor-specific but its parameters, and three users (`fusePass`, `loopsPass` and T10's `warpPass`; the design had counted two).

Lane 2E (IRWB-101, Codex Terra low) moved it into `src/framework/passes/decision.ts` with the IR, adapter, writes and ids as parameters:

```ts
export function decision<S, P>(spec: {
  id: string; version?: string; description: string;
  ir: IRType<S>; adapter: IRAdapter<S>; writes: { entities: readonly string[]; relations: readonly string[] };
  eligible(s: S, plan: P): CheckResult;
  prepare(s: S, plan: P): NativeResult<S>;
  conforms(candidate: S, plan: P, before: S): CheckResult;
  conformsId?: string;                        // default `${id}.conforms`; Tix passes 'tensor.schedule.conforms'
}): Transformation<S, {}, P> {
  return transformation({ ...spec, version: spec.version ?? '1', relation: 'exact',
    eligible: ({ before, params }) => spec.eligible(before.value, params),
    prepare: ({ before, params }) => spec.prepare(before.value, params),
    obligations: { ensures: [{ id: spec.conformsId ?? `${spec.id}.conforms`,
      check: ({ before, candidate, params }) => spec.conforms(candidate.value, params, before.value) }] } });
}
```

It returns an ordinary transformation, so it needs nothing from 2A, and it is a separate file so that 2A and 2E did not collide in `transformation.ts`, where the design's table had put it (guide §9). The three Tix passes keep their ids, parameters, callback shapes, writes and the `tensor.schedule.conforms` obligation, so their CUDA source is byte-identical and the baselines showed `no differences`. A new framework test runs `decision` on a toy IR: `eligible` refuses, `conforms` rejects a rogue `prepare`, and a correct plan is accepted. No existing test changed, including `split-k.test.mjs:191`, which calls `warpPass.eligible` directly and which the guide had told 2E to leave as it was.

Typed's `variants.ts` was dropped from the lane (finding 20). Its choice is made inside a cross-IR lowering, among option variants that are all correct, by a static cost estimate no check sees; a `decision` there would validate nothing that the lowering's own checks do not already validate. The design's real next client is a measured choice in round 7. The lane's numbers: 384 → 385 names (`decision`), 42,220 → 42,243 lines.

## 9. How the phase was run

### 9.1 The guide before the briefs

As in phase 1, an Opus agent wrote an intern guide against the code at `p2-base` before any brief, with a brief that asked, per lane, for what already exists (with file and line), what is missing, whether the premise holds, a disjoint file set and its collisions, waves, numbered findings with the blocking ones marked, and the two measures with the design's stop rule (diary step 1). The coordinator's reason was the record of the two earlier phases: in phase 1 the guide's 20 findings changed four lanes' scope and deferred one, and in the cleanup three briefs had wrong premises that only the cells found. Phase 2 started from three merged layers of change, so the risk of a stale premise was higher.

This guide's findings changed the scope of three lanes (2A, 2C, 2E) and the file list of two (2A, 2B), and its probes became tests. Probe 02 and probe 05, inverted, are items 2 and 3 of the nine law statements the 2A brief made each cell commit as failing tests before writing code. The guide also stated what it had not verified (section 12 of the guide): no proposal was built, the suites and baselines were not run for it, and the GPU paths were read, not run.

### 9.2 The base tagged before the guide

The coordinator tagged `p2-base` (`2b32508`) and pushed it while the guide writer was still working, then committed the guide, its probes and the briefs afterwards, in `3879b3f`. The launcher built every worktree from `p2-base`. All three Codex cells of wave 1 stopped within minutes with the same report. IRWB-102's final message: "IRWB-102 is blocked before implementation. The required IRWB-099 intern guide and its probes are absent from this worktree." IRWB-100-B and IRWB-101 said the same; each made only a ticket, a diary and (IRWB-100-B, IRWB-102) starting measurements: 384 names, 42,220 lines, baselines `no differences`, suites green (diary step 3). IRWB-101's diary records the failing command: `rg -n '^#{1,3} ' ttmp/2026/11/29/IRWB-099*/design-doc/01-*.md` → `zsh:1: no matches found`.

The recovery, by the diary (step 3); the guide's commit carries the time 15:17 and the restart's diary entry 15:26:

1. The Opus cell received a message: fast-forward to `3879b3f`, which differs from `p2-base` only in `ttmp/`, and continue from the brief's start if it had stopped.
2. The three Codex branches were rebased onto `3879b3f` (their commits touched only their own tickets), and the guide was checked to be present in each.
3. A continuation note went into each cell's prompt file: why the first session stopped, the new base, "read your ticket and continue".
4. The first run's logs were kept (`IRWB-039/various/kit/p2-*-run1/`), and the cells were relaunched with `31-relaunch-p2w1.sh`, a copy of the launcher with `BASE=3879b3f`.

The rule the coordinator wrote down: tag a wave's base only after its guide and briefs are committed, and check one worktree for the guide before launching. Wave 2 followed it: `p2w2-base` is the commit that holds the wave 2 briefs (`717f183`), and the coordinator checked one worktree for the guide and the briefs before launching. The diary also records what the stop meant: "The cells' refusal to proceed without the guide is the behaviour the brief asked for ('Read the intern guide first'); a cell that had improvised from the brief alone would have built 2A without probe 05's plant or the nine test statements."

### 9.3 Waves by file ownership

Cells of one wave run in parallel worktrees from one base and are cherry-picked onto one branch, so the waves were chosen so that no two lanes in a wave edit the same source file (guide §9). The guide's split of 2C into two parts was what made wave 1 three lanes wide:

| Lane | Wave | Owns | Cells (merged in bold) | Time |
|---|---|---|---|---|
| 2A | 1 | `strategy/chain.ts`, `strategy/index.ts`, `passes/transformation.ts`, `passes/define-pass.ts` (prepare and publish helpers), `passes/outcome.ts`, `check/application.ts`, `relation.ts` | **Codex Sol medium** (IRWB-100-B), Opus (IRWB-100-A); port **Opus** (IRWB-104) | 5 h |
| 2E | 1 | `passes/decision.ts` (new), `passes/index.ts` (one line), `tensor/schedule.ts` | **Codex Terra low** (IRWB-101) | 2 h |
| 2C-1 | 1 | `tensor/cuda-contract.ts`, `split-lowering.ts`, `split-k.ts`, `fusion.ts`, `cuda-source.ts`; `tensor/index.ts` (`LoweringOptions`, `lowerTixCuda` only) | **Codex Astra medium** (IRWB-102) | 3 h |
| 2B | 2 | `typed/backend/steps.ts`, `chain.ts`, `index.ts`; `framework/ir/correspondence.ts` (two additions) | **Opus** (IRWB-105) | 5 h |
| 2C-2 | 2 | `tensor/index.ts` (the rest), `tensor/passes.ts`, `tensor/chain.ts` | **Codex Sol medium** (IRWB-106) | 4 h |
| 2D | 2 | `typed/project.ts`, `program.ts`, `sccp.ts`, `strategy.ts` (deleted), `workbench/programs.ts` (`pipeline` only); `strategy/chain.ts` (`onStep` only) | **Codex Astra medium** (IRWB-107-A), Pi GLM 5.3 high (IRWB-107-B) | 5 h |
| cleanup | 3 | `strategy/builders.ts` and the census's rows | coordinator | — |

```mermaid
flowchart LR
  B["p2-base 2b32508"]
  G["3879b3f<br/>guide, probes, briefs"]
  subgraph W1["wave 1, from 3879b3f"]
    A1["2A Sol"]
    A2["2A Opus"]
    E["2E Terra"]
    C1["2C-1 Astra"]
  end
  R["blind review<br/>scripts/review-2a"]
  S["p2-2a-sol edb66cc"]
  P["IRWB-104 port, Opus"]
  W["p2w2-base 717f183<br/>384 names, 42,358 lines"]
  subgraph W2["wave 2, from 717f183"]
    B2["2B Opus"]
    C2["2C-2 Sol"]
    D1["2D Astra"]
    D2["2D GLM"]
  end
  K["85b4c35<br/>wave 3 cleanup"]
  F["p2-done a5f66c1<br/>377 names, 42,106 lines"]
  B --> G --> A1 & A2 & E & C1
  A1 & A2 --> R --> S --> P --> W
  E & C1 --> W
  W --> B2 & C2 & D1 & D2
  B2 & C2 & D1 --> K --> F
  style S fill:#e8f0ff
  style W fill:#e8f0ff
  style F fill:#e8f0ff
```

Wave 2 waited for 2A's merge, as the guide required: "A brief for any of them written before 2A merges would name an API that may still change." The wave 2 briefs name the merged API rather than the guide's proposal, and say so, because the two differed: the merged chain had no `onStep` yet, had `refusedBy`, had `Certificate.input`, and tolerates only `ineligible` in fused mode (diary step 5). `onStep` went to 2D as its one framework addition because no other wave 2 lane edits `chain.ts` (decision 2D-2).

Cell choices followed the round's matrix: Opus and Codex Sol or Astra at medium for design-bearing work, Codex Terra low for small moves, and fewer Fable cells. 2A got two strong cells because its design is copied by every lane after it. 2D's second cell was Pi GLM 5.3 high instead of the design's GLM-and-DeepSeek pairing, because the guide judged 2D no longer a specified move once findings 4 to 6 were known.

### 9.4 The stop rule, and how it shaped the briefs

The design's stop rule (IRWB-079 §8): *if after phase 2 the two numbers have not gone down, stop and review before phases 3 and 5.* The two numbers are the exported framework names and the lines of framework, Typed and Tix. At `p2-base` they were 384 and 42,220.

After wave 1 the lines stood at 42,358, 138 above the start, and the names at 384, equal to it. Wave 1 added the runner's phases, the certificate and `decision`; its only large deletion was the chain's second runner, and it was smaller than what replaced it. So the coordinator wrote one sentence into every wave 2 brief's numbers paragraph (`IRWB-039/scripts/32-write-briefs-p2w2.py`):

> Phase 2 must end with both numbers lower than at `p2-base` (384 names, 42,220 lines) or the round stops for review (design section 8): **this lane is a deletion lane as much as an adoption,** so delete every hand composition, loop and helper the chain replaces.

Each brief then listed its deletions by name: for 2B, `selectedWith`, `factsFor` and the two hand compositions with their helpers; for 2C-2, "**Delete** the plan in `optimizeTix` and whatever the chain replaces"; for 2D, `typed/strategy.ts` and its test (decision 2D-1), the loops and the four refusal tests. The cells' reports show the sentence was read. 2C-2's: "The phase-wide deletion gate still requires review on this worktree. The export count equals the phase baseline and the combined tree exceeds it by 135 lines." 2D-A's: "To finish below p2-base the merged tree needs at least one fewer export and 86 fewer counted lines than this checkout." 2B's, on why its names rose: "no framework name became unused through this lane, so none could be deleted to offset them."

### 9.5 Scoring and picks

Every cell was scored with `07-score-lanes.sh` (rows in `IRWB-039/various/results/lanes-scores.jsonl`, cells starting `p2-`): build and `tsc` clean, no new format issues, no assertion lines removed, baselines without differences, nothing uncommitted, no oracle file touched, the suites, and lines added per area.

| Cell | Head | Suites (typed / framework / workbench / tensor) | Lines added in `src/` | Picked |
|---|---|---|---|---|
| 2A Sol | `5510df3` | 263 / 243 + 1 todo / 34 / 101 | framework +689 | **yes**, by review; port from Opus |
| 2A Opus | `7ed9a9f` | 263 / 243 + 1 todo / 34 / 101 | framework +945 | no; three items ported |
| 2E Terra | `987696e` | 263 / 235 + 1 todo / 34 / 101 | framework +39, tensor +20 | **yes** |
| 2C-1 Astra | `e1fdca7` | 263 / 234 + 1 todo / 34 / 103 | tensor +39 | **yes** |
| 2B Opus | `adf1a31` | 266 / 246 + 1 todo / 34 / 103 | typed +286, framework +28 | **yes** |
| 2C-2 Sol | `5e8b217` | 263 / 246 + 1 todo / 34 / 106 | tensor +107 | **yes** |
| 2D Astra | `04141f6` | 268 / 246 + 1 todo / 35 / 103 | typed +126, framework +22, workbench +8 | **yes** |
| 2D GLM | `6a59047` | 266 / 247 + 1 todo / 34 / 103 | typed +160, framework +12, workbench +8 | no |

Every row has zero removed assertion lines, zero baseline differences, zero uncommitted files and zero oracle files touched, and stdlib 93 and labs 73. The two two-cell lanes were decided on different grounds: 2A by properties no row shows (section 3), 2D by deletions, test coverage and a recorded parity check (section 7.5).

### 9.6 The wave 3 cleanup

After wave 2 the counts stood at 386 names and 42,125 lines: lines below the start, names two above it. The guide's third wave had planned one deletion, `passSequence`, whose two callers (`typed/strategy.ts` and `optimizeTix`) were gone after 2C-2 and 2D. The coordinator did the wave alone, from a fresh census rather than from the guide's list (`scripts/06-census.mjs`, a copy of IRWB-093's copy of IRWB-080's census; `various/03-census-report.md`).

The census resolves imports with the TypeScript checker and attributes each to a defining symbol: 507 in `src/framework` and `src/stdlib`, 381 of them in `src/framework`. Twenty-five framework rows had no importer at all. Sixteen were types (among them `TransformationOptions`, `Requires`, `StepReport`, `StepTerm` and the three `Separation` types report 19 had already listed), and they stayed, on the coordinator's reading that exported signatures name them, which `declaration: true` requires: the compiler must be able to name every type an exported signature uses. The nine values were each decided by reading their file:

| Value | File | Action |
|---|---|---|
| `passSequence` | `strategy/builders.ts` | deleted (18 lines): its callers went with 2C-2 and 2D |
| `atLeast` | `check/evidence.ts` | deleted: no use at all |
| `strongest`, `weakest` | `check/evidence.ts` | unexported: used only in their file |
| `metricsAlgorithm` | `passes/bridge.ts` | unexported |
| `undeclaredWrites` | `passes/define-pass.ts` | unexported |
| `runApplication` | `passes/transformation.ts` | unexported, all three signatures |
| `executeSteps`, `StrategyCancelled` | `strategy/interpreter.ts` | unexported |

One step failed on the way (diary step 6). `runApplication` has two overload signatures and an implementation signature. Removing `export` from the two overloads alone gave `TS2383: Overload signatures must all be exported or non-exported`; the implementation signature had to lose its `export` too. Nine names went, 386 → 377, in commit `85b4c35`.

### 9.7 The timing line

The baselines script prints one informational line, the time of one `inline` application on `attention`, against a recorded 0.562 ms. During phase 2's merges it read 0.644 ms (after 2E and 2C-1), 0.673 (wave 1), 0.728 (wave 2) and 0.674 (final); one of the Astra cell's runs read 1.744. A runner refactor that made every application slower would show here first, so the coordinator measured it instead of reading it (`scripts/07-inline-timing.mjs`): the same 50 applications on a `p2-base` build (a worktree at `.claude/worktrees/p2-base-ref`) and on the merged build, interleaved, with medians. Three runs gave a merged-over-base ratio of 1.084, 1.026 and 0.978. A ratio that straddles 1 across runs is noise, and the rise in the informational line was machine load, as it had been in the cleanup (report 19, section 8.3).

### 9.8 Process notes from the diaries

- **The Codex sandbox.** `index.lock: Read-only file system` on `git add` and `git rm` (IRWB-100-B, IRWB-107-A); `Operation not permitted` on `tmux new-session` (the same two); `spawnSync … EPERM` from subprocesses (`npm ci`'s esbuild in IRWB-107-A, and four test files that spawn Node in IRWB-101, which passed on an escalated rerun). Each cell retried with escalation.
- **zsh.** An unquoted `$files` in a `node --test` loop was passed as one newline-joined path in IRWB-104 ("zsh does not word-split an unquoted parameter"); the loop was rerun under `bash -c`. Glob patterns that matched nothing failed with `no matches found` rather than passing through, which is how IRWB-101 and IRWB-102 first saw the missing guide.
- **Formatting.** Every cell reported the same six files failing `format:check` at the base and left them alone. `npx prettier --write` on `tests/framework/c0-laws.test.mjs` reformatted 250 lines in IRWB-105, because that file was never formatted; the cell restored it and reapplied its three edits by hand.
- **A semicolon.** IRWB-107-A's build failed with `TS1345: An expression of type 'void' cannot be tested for truthiness`: a newline after `return` in `meaningContract` triggered automatic semicolon insertion.
- **Fixtures.** The Opus 2A cell's first fixture read `p.source.meta.inputs`, but `Program.source` is the text; and it expected a step id without the `typed.` prefix `typedPass` adds. Its first lazy correspondence, an object with `get` accessors, failed in `composeCorrespondence` with `IR data cannot contain accessors`, which is what led it to the `Proxy` form.
- **The port's base.** The coordinator created the port's worktree and 2B's itself at the tag, rather than letting an isolated agent make one, after the cleanup's follow-up cell had found its worktree on `main` (report 19, section 9.3).

## 10. The numbers

### 10.1 Exported names and lines, by wave and by lane

The two measures at each wave boundary. Names are the coordinator's validation runs (`various/02-validate-wave1.txt` to `04-validate-phase2-final.txt`) and this report's count of the trees at the tags with the `c0-laws` rule; lines are this report's count of the trees (`git show` of every `.ts` file, then `wc -l`), which agrees with the guide's probe 03 run on the working tree.

| | `p2-base` | after wave 1 (`717f183`) | after wave 2 (`5b1252e`) | final (`p2-done`) |
|---|---:|---:|---:|---:|
| exported names in `src/framework` | 384 | 384 | 386 | **377** |
| lines, framework + Typed + Tix | 42,220 | 42,358 | 42,125 | **42,106** |
| `src/framework` | 12,199 | 12,368 | 12,408 | 12,389 |
| `src/typed` | 24,666 | 24,666 | 24,396 | 24,396 |
| `src/tensor` | 5,355 | 5,324 | 5,321 | 5,321 |
| `src/workbench` (not in the measure) | 4,542 | 4,542 | 4,513 | 4,513 |

The coordinator's diary and commit message give the final line count as 42,107. The wave 3 commit's numstat is −19 lines in the measured directories (`builders.ts` −18, `evidence.ts` −1, the other four files 0), not −18, and both this report's count and probe 03 (`03-surface-by-file.mjs`, run at `p2-done`) print 42,106. Either way the count is below `p2-base`.

The per-lane changes, each measured by the cell against its own base (for wave 1 also checked against the commits' numstat):

| Lane | Cell | Names | Lines | Guide's estimate (names, lines) |
|---|---|---:|---:|---|
| 2A | IRWB-100-B Sol | −1 | +87 | −6 to −4, −100 to −40 |
| 2A port | IRWB-104 Opus | 0 | +43 | (in 2A) |
| 2E | IRWB-101 Terra | +1 | +23 | +1, +5 |
| 2C-1 | IRWB-102 Astra | 0 | −15 | 0, −40 to −25 |
| **wave 1** | | **0** | **+138** | |
| 2B | IRWB-105 Opus | +2 | −177 | +2, −220 to −160 |
| 2C-2 | IRWB-106 Sol | 0 | −3 | 0, −40 to −20 |
| 2D | IRWB-107-A Astra | 0 | −53 | 0, −190 to −140 |
| **wave 2** | | **+2** | **−233** | |
| cleanup | coordinator | −9 | −19 | −1, −15 |
| **phase 2** | | **−7** | **−114** | **−4 to −2, −600 to −400** |

The per-lane changes sum to the wave totals, names and lines both, which is the disjoint-files rule seen in the numbers. Read the last column against the others. 2B landed inside its estimate. 2A ended 128 lines above where the guide put it, because the phases, the lazy stages and the new API needed more than the deleted second runner; the Opus cell's report says the same of its own build ("The deletions of the chain's runner copy (~110 lines) were smaller than what the phases, the stand-ins and the new API need"). 2D's −53 is a third of the low end of its estimate, and the GLM cell's −6 is a twentieth: two of the four loops became one-line delegations, and the rest of the lines went into step records that keep each pass's time, edits, functions and decided share, which the loops' records had not all kept. The names went further than estimated only because of the wave 3 cleanup.

The net change in all of `src/` is −143 lines (`git diff p2-base p2-done -- src`: 29 files, +1,397 −1,540), of which −29 are the workbench's. The files that carry the phase:

| File | `p2-base` | `p2-done` |
|---|---:|---:|
| `framework/passes/transformation.ts` | 767 | 914 |
| `framework/passes/define-pass.ts` | 344 | 407 |
| `framework/check/application.ts` | 362 | 292 |
| `framework/strategy/chain.ts` | 461 | 462 |
| `framework/passes/decision.ts` | — | 38 |
| `typed/backend/steps.ts` | 1,414 | 1,022 |
| `typed/backend/chain.ts` | 105 | 287 |
| `typed/strategy.ts` | 61 | — |
| `tensor/index.ts` | 234 | 209 |
| `tensor/split-lowering.ts` | 46 | 28 |
| `tensor/chain.ts` | 21 | 3 |

`chain.ts` is one line longer than the spike's and does what the spike's did not; the framework grew by 190 lines in all, and Typed and Tix shrank by 304.

### 10.2 The names that changed

| Wave | Removed | Added |
|---|---|---|
| 1 | `functionCheck`, `differentialCheck`, `fromEnsures`, the chain's `Outcome`, `Status`, `RevisionRef` | `ensuresContext`, `prepareApplication`, `PreparedApplication`, `dischargeChecks`, `composeCertificate`, `decision` |
| 2 | — | `traceBack`, `correspondencePairs` (moved from Typed) |
| 3 | `passSequence`, `atLeast` (deleted); `strongest`, `weakest`, `metricsAlgorithm`, `undeclaredWrites`, `runApplication`, `executeSteps`, `StrategyCancelled` (unexported) | — |

Wave 1 removed six names and added six. The round's other target, a third fewer exported names than its start (at most 269, a `todo` in `c0-laws.test.mjs`), is 108 names away.

### 10.3 Tests

| Suite | `p2-base` | 2E + 2C-1 merged | wave 1 (`717f183`) | wave 2 and final | What changed |
|---|---:|---:|---:|---:|---|
| typed | 263 | 263 | 263 | 271 | 2B +3; 2D +5 (four entry-point refusal tests, two `Program` tests, one test removed with `typed/strategy.ts`) |
| framework | 234 + 1 todo | 235 + 1 todo | 246 + 1 todo | 246 + 1 todo | 2E +1 (`decision.test.mjs`); 2A +11 (`c2-chain.test.mjs`, nine plus the port's two) |
| workbench | 34 | 34 | 34 | 35 | 2D +1 (an unchecked object-form pipeline) |
| tensor (CPU) | 101 | 103 | 103 | 106 | 2C-1 +2; 2C-2 +3 |
| stdlib | 93 | 93 | 93 | 93 | |
| labs | 73 | 73 | 73 | 73 | |
| **six CPU suites** | **798** | **801** | **812** | **824** | |
| GPU, 8 files | 30 | 30 | 30 | 30 | `cuda` 11, `fusion` 5, `fma` 3, `schedule` 3, `split-k` 3, `terms` 3, `gate-choice` 1, `run-checked` 1 |

The `p2-base` column is the cleanup's final validation (report 19, section 8.2) and the scorer's rows for cells that changed no suite's count; the other columns are the coordinator's validation runs. The `todo` in the framework suite is the round's surface target. The cells were told not to run the GPU tests; the coordinator ran all eight GPU files after each merge, and all 30 tests passed every time.

### 10.4 The baselines

Every cell's baselines printed `no differences`, several of them more than once: IRWB-100-B after the runner split and after the lazy stages, IRWB-102 after each of its three items, IRWB-107-A after each of its four loops, IRWB-106 after the optimizer and again after the CUDA change. So did the merged branch at every validation. The baselines record no evidence, so they say nothing about the new claims a run now checks; the tests of sections 3 to 7 do.

## 11. Gaps, and what comes next

### 11.1 Elimination certifies `declared`

Section 4.6 showed it: `lowerImageValidated`'s certificate reads `holds/declared` under selection by elimination, although the spanning end-to-end check established the end-to-end claim at `sampled`. The cause is general. A chain's evidence is `all` over the steps' evidence and the spanning checks', and `all` is a conjunction: a `holds` is as strong as its weakest part. A step with no obligation contributes `declared`. What elimination actually establishes is different: "every other step was proved, and the end-to-end observation agrees on these cases, so this step is right on these cases." That is a rule by which a check on the composition discharges a component's claim, and the evidence algebra has no form for it. Neither does the certificate: it cannot record that one obligation discharged another's claim. The coordinator recorded this as "a framework concept to design (phase 3 or 5), not a 2B bug" (diary step 6). Two consequences follow until it is designed. A consumer that reads only the certificate's strength sees `declared` for the fused backend under elimination, and must look at the parts to find the `sampled` spanning check. And a certificate composed from it, for example a pipeline's followed by the backend's, inherits `declared`.

### 11.2 Fused mode tolerates only `ineligible`

The mode law now holds on every input where no tolerated refusal occurs, and fused mode enforces it by refusing to tolerate anything but `ineligible` (section 2.5). The cost is that a fused run with `tolerate: ['rejected']` rejects where a stepwise run would skip, so the two modes still differ under a caller-chosen tolerance, deliberately. Making the law unconditional needs fused mode to re-prepare the steps after a tolerated refusal, from the refused step's input. The Opus cell named it as "Fused re-planning after a tolerated refusal … not built", and the port's report notes a second detail of the same predicate: `refusedBy` also filters `ineligible` refusals, so an attempt with `refusedBy: ['ensures']` does not tolerate an ineligible step even when `tolerate` lists it. No current client combines the two.

### 11.3 The `Program` timeline certificate, deferred

Decision 2D-3 asked whether `Program` should keep a certificate of its timeline, composed per pipeline run. Both 2D cells deferred it for the same reason: `Program.revisions` can be undone and checked out, so a composed certificate would need a policy for what an undo does to it, and nothing reads one yet. The pieces exist: each pipeline run's certificate, and `composeCertificate` to join them. The guide's plan to compose a pipeline's certificate with the backend's, for an end-to-end claim from Typed source to RV32 image, waits on this.

### 11.4 A batch commit for held executions

The stale-held-record probe of section 2.9 showed a fused publication that refuses after one contract execution has committed. The store's head is safe, but the manager's records are not atomic across a chain. The Sol cell proposed a transactional batch commit with one dependency preflight. It belongs in `analysis-manager.ts`, which the design gives to phase 3's lanes and to the file split S2.

### 11.5 Smaller items left

- **`checkLowering` ignores `split`.** It rebuilds its checker options with `fuse` alone (IRWB-102's handoff; still so at `p2-done`), so a split lowering checked through it is checked as an ordinary unit. `checkSplitLowering` checks the split schedule directly.
- **A fused cross-IR candidate cannot be structured-cloned.** The reviewer's P7, run on the merged build, shows `structuredClone` of the deferred record throwing `DOMException`. Freezing, JSON, key listing and spreading work. No current check clones its candidate.
- **`tensor/chain.ts` is a 3-line re-export** kept for the framework law tests and the guide's probes, which import it (IRWB-106).
- **`Application.chain` and `Certificate.chain` hold the same list** for the spanning check (noted by the Opus cell for its build; the merged code builds the spanning application's `chain` from the same kept steps).
- **The 2A brief's count was off by one.** IRWB-104's brief gave 385 names at its base; the measured count was 384. The cells reported the measured value in every such case.

### 11.6 Phase 3

The stop rule passed: both numbers are below `p2-base`. The design's next phase is the query phase (IRWB-079 §7.2): **3B**, the differential's cases and verdicts as queries keyed by tracked reads, with its private caches (`REUSE`, `IN_FLIGHT`, `caseDigest`) deleted; **3C**, definitions identified by content, with the nine memo maps and the five paired v6 contracts deleted; **3D**, Tix's memos as queries; and the split **S2** of `analysis-manager.ts` by responsibility, which 3B edits and which now also has the batch commit of section 11.4 waiting on it. Phase 3's lanes are where the names should fall: the remaining deletions of the round's phase 5 (the bridge and the registries, `CheckResult`, `Assurance`, `assuranceOf`, the caches) depend on phases 2 and 3, and phase 2 has done its part. The coordinator's next steps (diary step 6) are this report and then phase 3, with a guide first.

## 12. What was measured

| Quantity | Value | Source |
|---|---|---|
| Probe 01 at `p2-base` (3 rounds, 50 projects) | stepwise/stepped 0.994 geomean (0.945 sum, 19 over 1.05); fused/validated 1.201 (1.271, 41) | `IRWB-099/scripts/01-mode-cost.out.txt` |
| Probe 02 at `p2-base` | runner: `typed.optimization` + every `preserves` claim; chain: `typed.<pass>:holds/declared` only; same artifact | `02-chain-drops-obligations.out.txt` |
| Probe 05 at `p2-base` | 3 projects struck: stepped `StepRejected`, chain stepwise accepted, chain fused rejected | `05-coalesce-plant.out.txt` |
| Guide | 24 findings, 7 blocking, 5 probes, 748 lines | `IRWB-099/design-doc/01-*.md` |
| 2A Sol, cost (5 rounds) | first lazy build 1.034 / 1.227; endpoint trial 0.990 / 1.016; final stepwise 1.029, fused 0.996; 0 over 1.5 | `IRWB-100-B/scripts/01-mode-cost*.out.txt`, report |
| 2A Sol, chess-search profile | `prepareCross` 4,044 vs 2,851 sampled ms; `makeCorrespondence` 2,741 vs 1,575; `covered` 627 | `IRWB-100-B/scripts/02-profile-check.out.txt` |
| 2A Opus, cost | 7 rounds: fused 0.984, stepwise 1.015; 5-round confirmation: 1.031, 0.998 | `IRWB-100-A/reference/02-report.md` |
| 2A, names and lines | both cells 384 → 383; Sol +87, Opus +342 | the cells' reports |
| Blind review | P1, P2b, P3, P7 against Y; P4, P5, P6 against X | `IRWB-099/scripts/review-2a/`, this report's run against both worktrees |
| Port | Y's tests on X: 7 pass, 2 fail → 9 pass; 5 mutations, each failing its test; 11 tests in `c2-chain` | `IRWB-104/scripts/01-y-tests-on-x.*.out.txt`, `02-mutations.out.txt` |
| 2B | `steps.ts` 1,414 → 1,022; names +2; lines −177; cost 1.007 / 1.021 geomean | `IRWB-105/reference/02-report.md`, `scripts/03-mode-cost.out.txt` |
| 2B, elimination | `holds/declared` (symbolic: `holds/sampled`) | IRWB-105 report, finding 1; this report's run |
| 2C-1 | 28 split-source digests identical; `tensor.lower-cuda` v3 → v4; `tensor.split-k` v1 → v2; lines −15 | `IRWB-102/reference/02-lane-report.md` |
| 2C-2 | lines −3; 3 new CPU certificate tests; 742 CPU tests | `IRWB-106/report/01-*.md` |
| 2D Astra | lines −53 (src −82); 51 manager calls identical in order; baselines after each of 4 loops | `IRWB-107-A/reference/02-report.md`, `manager-order.log`, `baseline1-4.log` |
| 2D GLM | lines −6 (src −33) | `IRWB-107-B/reference/02-report.md` (branch `p2-d-g-h/irwb-107-b`) |
| 2E | names +1, lines +23 | `IRWB-101/reference/02-report.md` |
| Census before the cleanup | 507 defining symbols, 381 in the framework, 25 framework rows with no importer (16 types, 9 values) | `IRWB-099/various/03-census-report.md` |
| Exported names | 384 → 384 → 386 → 377 | validation outputs; this report's count of the trees |
| Lines, framework + Typed + Tix | 42,220 → 42,358 → 42,125 → 42,106 (coordinator: 42,107) | this report's count; probe 03 at `p2-done` |
| Tests, six CPU suites | 798 → 812 → 824 | validation outputs; scorer rows |
| GPU suites | 8 files, 30 tests, 0 failures, at every validation | `various/01` to `04-validate-*.txt` |
| Timing line | 0.562 → 0.644, 0.673, 0.728, 0.674 ms; interleaved merged/base 1.084, 1.026, 0.978 | validation outputs; `scripts/07-inline-timing.out.txt` |
| Commits | 42 from `p2-base` to `p2-done` | `git log p2-base..p2-done` |

Three rows are this report's own runs rather than recorded artifacts: the review probes against the two worktrees and against `p2-done`, the inverted probes 02 and 05 and the elimination certificate at `p2-done`, and the line counts of the trees. Each read the built `dist/` or the git trees only. The scripts are outside the repository and are not part of the record.

## 13. Open questions

- **How should a spanning check discharge a step's claim?** Section 11.1's gap is a question about the evidence algebra, not about the backend. One form is an evidence constructor that records "established by elimination from these parts", with the strength of the spanning check; another is a certificate field that says which obligation covered which step. Either must keep the property that a consumer reading only verdict and strength is not misled.
- **Is fused re-planning after a tolerated refusal worth building?** It would make the mode law unconditional, at the cost of preparing the suffix twice on a refusal. No current client needs a tolerated rejection in fused mode.
- **What should an undo do to a timeline certificate?** The simplest answer is to keep one certificate per revision and recompute on checkout; whether anything will read it is the prior question.
- **Is the deferred record the right shape for a lazy stage?** It satisfies freeze, JSON and spread, and fails structured cloning. A plain-value stage in a separate check context, the alternative decision 2A-4 rejected, would avoid the Proxy but change check signatures.
- **Why do the guide's line estimates miss?** The estimates came from the cited line ranges, and the guide said so. 2B's landed; 2A's and 2D's did not, in both cases because the replacement code preserved records the old code did not keep, or kept them in a new place. A guide could estimate the replacement as well as the deletion.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Cleanup - Shrinking the Framework Before Phases 2-4 - A Technical Deep Dive]] (report 19: the cleanup that brought the framework to 384 names, the census method, and the worktree lesson)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 1 - Evidence in the Framework, Typed and Tix Adopt It, and Three Library Moves - A Technical Deep Dive]] (report 18: `Evidence`, `Outcome`, the publication handle, and the gaps phase 2 closed)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]] (report 17: the design, the law tests and the spike whose chain phase 2 rebuilt)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):

- **IRWB-099:** the intern guide (`ttmp/2026/11/29/IRWB-099--*/design-doc/01-phase-2-intern-guide-relations-seq-and-the-certificate-and-the-four-adoptions.md`) and its five probes (`scripts/01` to `05-*.mjs`, each with its `.out.txt`); the coordinator's diary (`reference/01-diary.md`, steps 1–6); the reviewer's probes (`scripts/review-2a/`); the census (`scripts/06-census.mjs`, `various/02-census.json`, `03-census-report.md`); the timing probe (`scripts/07-inline-timing.mjs`); the validations (`various/01-validate-2e-2c1.txt` to `04-validate-phase2-final.txt`);
- **the round's design:** `ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, sections 4.6, 7.2, 8 and 13.1;
- **the merged cells**, each with a design note, a diary, a report and scripts: IRWB-100-B (`ttmp/2026/11/28/`, reports in `report/`), IRWB-104 (`ttmp/2026/11/29/`), IRWB-101, IRWB-102, IRWB-105, IRWB-106 (report in `report/`), IRWB-107-A (all `ttmp/2026/11/28/`);
- **the unmerged cells:** IRWB-100-A on `p2-a-op/irwb-100-a` and IRWB-107-B on `p2-d-g-h/irwb-107-b`, with worktrees under `.claude/worktrees/`;
- **the scores:** `ttmp/2026/11/27/IRWB-039--*/various/results/lanes-scores.jsonl`, the eight rows whose cell starts with `p2-`; the briefs `IRWB-039/scripts/29-write-briefs-p2w1.py` and `32-write-briefs-p2w2.py`, the launchers `30-launch-p2w1.sh`, `31-relaunch-p2w1.sh` and `33-launch-p2w2.sh`;
- **the code:** `src/framework/passes/transformation.ts` (`prepareApplication`, `PreparedApplication`, `dischargeChecks`), `src/framework/passes/define-pass.ts` (`prepareCross`, `deferredRecord`), `src/framework/strategy/chain.ts` (`attemptStep`, `RunContext`, `Certificate`, `composeCertificate`, `runChain`), `src/framework/passes/outcome.ts`, `src/framework/passes/decision.ts`, `src/framework/ir/correspondence.ts` (`traceBack`, `correspondencePairs`), `src/typed/backend/chain.ts` (`backendTerm`, `rejection`, the two lowerings), `src/typed/project.ts` (`pipelineTerm`), `src/typed/program.ts` (`Program.pipeline`), `src/tensor/index.ts` (`optimizeTix`, `runCudaUnit`), `src/tensor/passes.ts` (`tixStep`), `src/tensor/cuda-contract.ts` (`certify`); the tests `tests/framework/c2-chain.test.mjs`, `decision.test.mjs`, `tests/typed/backend-chain.test.mjs`, `outcome-consumers.test.mjs`, `program.test.mjs`, `tests/tensor/chain.test.mjs`, `split-k.test.mjs`, `fusion.test.mjs`, `lowering.test.mjs`.
