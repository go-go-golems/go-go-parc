---
title: "Consolidation phase 0: a composable core, its laws, the file-structure track and a spike on two chains"
aliases:
  - IR Workbench, report 17
  - IR Workbench consolidation phase 0 (IRWB-079 to IRWB-082)
tags: [project, compiler, ir, translation-validation, framework-design, agents]
type: project
status: active
created: 2026-11-28
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-079
tickets: [IRWB-079, IRWB-080, IRWB-081-A, IRWB-081-B, IRWB-081-C, IRWB-082]
branch: research/r5
design_revision: d931a3e
base_revision: e2741f5
source_revision: a8eba20
bookkeeping_revision: caf493d
---

# Consolidation phase 0: a composable core, its laws, the file-structure track and a spike on two chains

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate. The framework publishes the candidate only after a check has established that the candidate means what its input meant, and it records how each entity of the input became entities of the output. Two compilers run on the framework and serve as its test cases: **Typed**, a small scalar language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Round 6 - Exact Selection Checking, the Meaning Check's Cost, Split-K and FMA Contraction - A Technical Deep Dive]], ended with round 6 merged and a consolidation design waiting for phase 0. This report covers that design and its first phase: ticket IRWB-079 and its cells IRWB-080 to IRWB-082, as merged on the branch `research/r5`. The design was written against `d931a3e`. Phase 0's cells started from `c0-base` (`e2741f5`), the last merged cell commit is `a8eba20`, and the coordinator's bookkeeping is `caf493d`, 14 commits after the base.

The report has two halves. Sections 1 to 3 explain the design: why the round exists, the six concepts it proposes with their theory and laws, and a second track about file size. Sections 4 to 6 explain phase 0 as built: the law tests written before any code, a census of what the domains import, the move of two generated tables out of the TypeScript source, three independent prototypes of the core's types (one merged), and the five places where the prototypes showed the design to be wrong. Section 7 says what phases 1 to 5 must do and which decisions are still the user's.

> [!summary]
> - **The round exists because concepts were added faster than they were merged.** The framework exports 404 names; by a word match the two domains together mention 142 and both mention only 58. One real chain, `mlp` through `inline ; split-sum ; lower-cuda`, has an end-to-end claim (the kernel's output is within a derived bound of what the source means) that no value in the system records.
> - **The design proposes six concepts with laws.** Kleene verdicts with a strength and three combinators, relations with an anchor and a five-row composition table, one transformation spelling with an outcome as a value, strategies run in two modes with a certificate, queries for every cache, and a dividing rule for the standard library. Its measure is deletion: a third fewer exported names.
> - **Phase 0 built the laws as tests first, then three prototypes against them.** All three cells passed all nine law tests by changing only names and import paths. Only the Opus cell (IRWB-081-A, merged) turned the hard question, whether a function check, a differential and a v6 contract can be one `Check` without losing the manager's records, into a mechanism: a publication handle in the check's context. A test shows the manager's records equal today's field by field in both modes.
> - **Fused mode failed the 5% cost gate in all three cells, and the merged cell profiled why.** Against `lowerImageValidated` with the same checks, fused costs 1.42× (sum of medians) and 1.25× (geometric mean) in CPU time, because it turns every machine stage into a hashed artifact with a completed correspondence. The checks cost the same on both sides. The prototypes also corrected the design in five places, among them that `firstDecided` is not monotone in the stated order and that a failed conjunction takes its strength from its strongest refutation.

## 1. Why consolidate

### 1.1 Seven rounds of additions

Each research round of the workbench answered a question by adding a mechanism: a differential check with case reuse, an assurance scale, correspondences and their composition, derivations, a strategy-plan language, a query runtime, staged launch choice, a v7 runner beside the v6 contract layer. Each addition was reviewed, but few were merged with what was there. The design agent (a Claude Fable cell, whose diary is steps 1 to 5 of `ttmp/2026/11/28/IRWB-079--*/reference/01-diary.md`) measured the result with three probes in the ticket's `scripts/`.

Probe `01-export-usage.mjs` lists every exported name of `src/framework/**` and counts, for each, the files in each area that mention it as a word:

```text
== framework: 404 exported names
used by both domains: 58
used by exactly one domain: 84
used by neither domain: 262
  of those, used outside the layer only by tests: 23
  of those, mentioned by no other file at all: 75
```

A word match over-counts use (a domain with its own `walk` counts as a user of the framework's `walk`), so 262 is a lower bound on unused names. Two files stand out: `contracts/types.ts` exports 45 names of which 40 have no domain user, and `strategy/ir.ts` exports 46 of which 36 have none.

Probe `03-verdict-vocabularies.mjs` lists every declared union of string literals in `src/` that names a verdict, a strength or an outcome. It finds 22 distinct vocabularies in 25 declarations. A sample shows the problem:

| Declaration | Values |
|---|---|
| `contracts/differential.ts:84` `Decided` | `agree \| inconclusive \| disagree` |
| `contracts/types.ts:169` `Assurance` | `declared \| checked \| checked-sampled \| checked-exact \| transferred \| proof` |
| `tensor/contract.ts:32` `Verdict` | `agree \| differ \| inconclusive` |
| `typed/rules/verify.ts:61` | `pass \| fail \| n/a` |
| `typed/rules/verify.ts:74` `Strength` | `proof \| exhaustive \| reduced-width+argument \| sampled \| by-construction` |
| `stdlib/flow/solve-for.ts:17` | `stable \| exhausted` |
| `workbench/checked.ts:30` | `accepted \| rejected \| error` |

Each of these says "how did the check end, and how much does that result mean" in its own words. The diary notes that the regular expression misses unions written across object members (for example `CudaRun.lowering` and `PassError`'s codes), so the true count is higher.

The inventory (design section 3.1) also counts nine distinct entry points by which a domain reaches a checked application: `applyTransformation`, `applyTransformationSync`, `passAlgorithm` with `execute`, `passAlgorithm` with `executeSync`, `meaningGate` (a check built per call), `runDifferential` run without the runner, `manager.checkInvariant`, the v6 `applyPass` and `applyNativePassSync` (used only by tests), and a hand-written loop over `apply` in four places.

### 1.2 One chain whose claim no record can express

The design's argument starts from one compilation. Take the corpus program `mlp` (`corpus/tensor/mlp/main.tix`) and compile it for the GPU with `inline` and `split-sum`:

```text
origin (b9c0b911)
   │  tensor.inline        relation 'exact'      checked against the revision before it, f32 words
   ▼
r1 (a5ab646c)
   │  tensor.split-sum     relation 'tolerance'  checked against the ORIGIN's f64 result, within a bound
   ▼
r2
   │  tensor.lower-cuda    relation 'exact'      checked against r2's f32 result, on the GPU, bit for bit
   ▼
CUDA unit
```

`split-sum` regroups a sum into blocks of four, which changes the f32 rounding, so it cannot be exact; its check compares the candidate's f32 result with the origin's result computed in f64. The lowering is exact: the kernel must produce the split program's f32 words. The claim a user cares about is the composition of the three: *the kernel's output is within the derived bound of what the source program means.*

Probe `02-chain-claim.mjs mlp` runs these three steps and prints what each returns. Its output, abridged:

```text
origin b9c0b911 current (after inline) a5ab646c
optimizeTix steps: [{"pass":"split-sum","accepted":true,"changed":true}]
split-sum relation: tolerance | obligations: [ 'ensures:tix.meaning-gate' ]
split-sum evidence: {"method":"sampled","invariant":"tensor.meaning.tolerance","total":30,"agree":30,"inconclusive":0}
split-sum assuranceOf(evidence): checked-sampled
lower-cuda relation: exact | pending: the unit only; tensor.cuda-meaning runs on the GPU in checkLowering
composeCorrespondence(split, lower): ok, 8 entries, a5ab646c -> ee9c71d3
split result mentions the origin revision outside `before`: false
lowering result mentions the origin revision: false
framework/passes exports with "compose" or "chain" in the name: []
```

Four observations follow, and each becomes a part of the proposed core.

1. **The relation is a bare word, and its reference is not recorded.** `split-sum`'s result says `relation: 'tolerance'`, and no field names the origin `b9c0b911` it is within tolerance *of*. The reference exists only as a closure argument: `meaningGate` picks it with `const baseline = relation === 'exact' ? before : origin` (`src/tensor/contract.ts:172`), and the origin reaches the check through an untyped record of named inputs, `inputs.origin`.
2. **Nothing composes the relations.** `composeCorrespondence(split, lower)` succeeds with eight entries: the framework composes *which entity came from which*. No function composes *what was established*. `CudaRun.lowering.relation` reports `'exact'`, which is true of the last step and false of the chain.
3. **The evidence is dropped or dug out.** `optimizeTix` returns `steps: [{ pass, accepted, changed }]`: no relation, no evidence, no strength. Where a consumer wants the evidence, it reconstructs it. A rejection is a thrown `PassError('contractRejected')`, and three consumers search the manager's snapshot for the verdict afterwards (`workbench/checked.ts:73-79`, `tensor/cuda-contract.ts:393-397`, `typed/program.ts:305-313`).
4. **"How strong" has many spellings.** The split step says `method: 'sampled'`, from which `assuranceOf` derives `'checked-sampled'`. The lowering is "pending". Typed's register-allocation validator is a proof per function and says so in a comment.

The probe's first version used `matmul`, where the program `split-sum` receives *is* the origin, so the line "mentions the origin" was meaningless; the agent switched to `mlp` with `inline` first so that the two revisions differ (diary step 3). That correction is the reason the probe prints two revision hashes before anything else.

### 1.3 The same gaps on Typed

Typed's backend is four checked steps: `rv32.select` (instruction selection), `rv32.coalesce`, `rv32.allocate` (register allocation) and `rv32.encode`. `src/typed/backend/steps.ts` contains two hand-written compositions of them. `lowerImageStepped` (lines 937–1014) applies each step through the runner and folds the correspondences with `reduce`. `lowerImageValidated` (1030–1113) builds one transformation whose `prepare` calls the four step functions on plain values and whose `ensures` lists their validators. They are the same chain under two execution disciplines, each with its own error translation, and `lowerImageValidated` cannot run selection's own check at all: it finds a selection bug "by elimination", when the end-to-end check fails and the other three steps' validators pass.

### 1.4 What the round counts as elegant

The user asked for "a proper pass on consolidation around a core composable elegant framework". The design reads *elegant* in one way only: **fewer concepts, each used by both domains, that compose under stated laws.** It adds two rules for every proposal. A proposal that adds an abstraction without deleting two things is out of scope. And each concept must be justified by at least two existing uses (in different domains or different lanes) and tied to the standard theory it comes from. The round's measure is therefore a number: the framework's exported names should fall by at least a third, from 404 to at most 269, and the lines of `src/framework` plus both domains should fall too (design sections 4.8 and 7.1).

## 2. The proposed core

### 2.1 Six concepts

The design proposes that six concepts express everything the inventory found. Four exist and are kept; two (a verdict with a strength, and a relation with an anchor) exist in fragments and are made whole; and the composition of transformations, written three times by hand, becomes one operator.

| Concept | One sentence | Status before the round | Theory |
|---|---|---|---|
| **Artifact** | An immutable revision of a value of one IR, with enumerable entities | exists, unchanged | — |
| **Query** | A function of tracked inputs whose result is cached and reused while those inputs are unchanged | exists as the runtime; proposal: every cache is one | Salsa, Adapton, *Build Systems à la Carte* |
| **Check** | For a claim about artifacts, returns evidence: a three-valued verdict, a strength, premises and counts | fragments | Kleene's strong three-valued logic; translation validation |
| **Relation** | What a transformation claims about its output: a comparison of observations, anchored at the step's input or at the chain's origin | a string | relational composition; simulation relations; forward error bounds |
| **Transformation** | Versioned code from one IR to another with `eligible`, `prepare` and obligations, applied by one runner that returns an outcome | exists; proposal: one spelling, outcome as a value | translation validation |
| **Strategy** | A term that composes transformations: sequence, left choice, repetition, choice by cost | exists as plans; proposal: built from transformations directly, with laws | strategic rewriting (Stratego, ELEVATE) |

```mermaid
flowchart LR
  A["Artifact<br/>a revision of an IR value"] --> T
  Q["Query<br/>a cached function of tracked inputs"] --> C
  Q --> T
  C["Check<br/>claim → Evidence<br/>(verdict, strength, premises)"] --> T
  R["Relation<br/>anchor + comparison"] --> C
  R --> T
  T["Transformation<br/>eligible, prepare, obligations<br/>→ Outcome"] --> S
  S["Strategy<br/>seq, orElse, repeat, choose<br/>→ Outcome with a certificate"]
```

Correspondence, derivation and attribution are not counted as separate concepts: they are the provenance part of an outcome, they already compose, and the design leaves them alone except to carry them along a strategy. The subsections below take the concepts in the order a reader needs them: evidence first, because relations and strategies both produce it.

### 2.2 Evidence: a verdict, a strength, premises

**The problem, by example.** J1, round 6's symbolic selection check, decides each block of a function by normalizing terms. For a block whose terms normalize equal, the check is a proof. For a block containing a backward branch (the `zero` loop of sha-chacha, lz-roundtrip and regex-nfa), it cannot decide, and the function's sampled check runs instead. For a block where a range fact let the selector drop a division test, the proof holds *given that fact*. The evidence J1 has to report is therefore "these blocks proved, these sampled, under these premises", and no type in the framework could hold that sentence.

**Verdict.** A check answers one of three values:

```ts
type Verdict = 'holds' | 'fails' | 'unknown';
```

`unknown` means the check did not decide: a step limit, an expression outside a decision procedure, an infinite bound, an unreachable GPU, an obligation left owed. This is Kleene's strong three-valued logic (*Introduction to Metamathematics*, 1952, §64), where the third value is read as "not yet computed". Its *information order* is `unknown ⊑ holds` and `unknown ⊑ fails`: a better check may turn `unknown` into either decision, and never turns one decision into the other.

**Strength.** A verdict of `holds` says nothing about how it was reached, so a second field orders the methods totally:

```ts
type Strength = 'proved' | 'sampled' | 'declared';      // proved > sampled > declared
```

`proved` means the claim holds for every input in the stated domain; a decision procedure, an exhaustive enumeration and a translation validator all give it. A translation validator proves the claim for *this* input and output pair (Pnueli, Siegel and Singerman, 1998; Necula, 2000), which is all a transformation application claims. `sampled` means the claim held on every generated case that was decided. `declared` means nobody checked. The method (`'symbolic'`, `'equations'`, `'differential'`) stays as a free string beside the strength. Today's `Assurance` maps onto the scale: `proof` and `checked-exact` to `proved`, `checked-sampled` to `sampled`, `declared` to `declared`, and a bare `checked` with no known method to `sampled`, which is the existing rule (BACKLOG F34) that unknown evidence never counts as exact.

A failure has an asymmetry the scale must respect. A counterexample is a proof of failure, so a sampled check that finds a disagreeing case has `verdict: 'fails', strength: 'proved'`. That holds only where the comparison is itself sound: Tix's `fixed` tolerance rule can reject a correct pass on an ill-conditioned case (BACKLOG F15), so a `fails` under `fixed` is `sampled`, while under `running`, whose bound holds for every evaluation order, it is `proved`.

**Evidence.** One record for every check:

```ts
interface Evidence {
  readonly claim: string;                    // the check's id, e.g. 'rv32.equations'
  readonly verdict: Verdict;
  readonly strength: Strength;               // of the verdict that was reached
  readonly method: string;
  readonly premises: readonly string[];      // range facts, a validator's stated assumptions
  readonly counts?: { unit: string; holds: number; fails: number; unknown: number };
  readonly witness?: unknown;                // a counterexample when verdict is 'fails'
  readonly parts?: readonly Evidence[];      // what this was combined from
  readonly reason?: string;                  // why unknown, or how it failed
}
```

`counts` is the *decided share*: cases for a differential, blocks for J1, elements for the running bound.

**Three combinators.** They are the whole of "verdict strength" as an interface.

```text
all(e1, ..., en)            every claim must hold (a transformation's obligations; a chain's steps)
  verdict   = fails if some ei fails; holds if every ei holds; unknown otherwise
  strength  = min over the parts that decided the verdict
  premises  = union

firstDecided(c1, ..., cn)   checks of ONE claim, strongest first; stop at the first that is not unknown

byParts(parts, check)       one claim per part (function, block, case); all(...) over the parts, with counts
```

The design states their laws. `all` is Kleene conjunction: associative, commutative and idempotent, with unit `holds/proved` and absorbing element `fails`. `firstDecided` is associative with unit `unknown` and not commutative: the order states the author's preference, strongest first, and its soundness condition is that every listed check is a check *of the same claim*. The design also claimed both are monotone in the information order. Phase 0 showed two of these statements to be wrong as written (section 6, corrections 1 and 2).

J1 in these terms is one expression:

```ts
byParts('rv32.select', blocksOf, firstDecided('block', symbolic, sampled), 'block')
```

A block whose terms normalize equal yields `holds/proved` with its range premises; a loop block yields `unknown` from the symbolic check and then `holds/sampled` from its function's cases; the whole selection step's evidence is `all` over the blocks with `counts: { unit: 'block', ... }`, and its strength is `sampled` if any block needed the fallback.

**What this replaces.** `Decided`, `DifferentialEvidence.status`, tensor's `Verdict`, the rule verifier's `MethodResult.verdict` and `Strength`, the workbench's `ImageVerdict.status`, `CudaRun.lowering.status`, `assuranceOf`, the `Assurance` type, and the three hand tallies that duplicate the differential's (`program.ts:637`, `mutate.ts:607`, `steps.ts:911`). The same `unknown` also covers `solveFor`'s `'exhausted'` and `solve`'s thrown `noFixpoint`, which today report one fact in two ways.

### 2.3 Relations with an anchor

Write ⟦a⟧ for the *observation* of an artifact: what a run of it shows. For Typed that is the result, the trap class and the memory of each function on each input; for Tix, the f32 words of the returned tensor. A transformation `t : A → B` claims that its input and output are related, (⟦a⟧, ⟦t(a)⟧) ∈ R. Relations compose in the ordinary way, `R ; S = { (x, z) | there is y with x R y and y S z }`, which is associative with the identity relation as unit. That is how CompCert assembles a whole-compiler theorem from one simulation per pass (Leroy, CACM 52(7), 2009).

Two relations are in use, and one of them needs an *anchor*: the revision the relation is stated against.

- **`exact`:** the observations are equal. Equality is transitive, so a chain of exact steps is exact end to end, and the anchor (input or origin) records what was done without changing what it means. Typed checks every optimization pass against the origin, so the origin's outcomes can be computed once and reused; Tix checks `inline` against its input.
- **`within(bound)`:** the candidate's f32 result is within a derived bound of the *origin's* result in higher precision. This cannot be chained step to step: "within ε of the previous step" composes only by adding bounds (the triangle inequality), and the bound would grow with every pass. Tix avoids that by judging every tolerance step against the origin directly. So `within` is a claim about two artifacts that are not adjacent in the chain, and its anchor is always the origin.

```ts
type Relation =
  | { readonly kind: 'exact'; readonly observe: string; readonly anchor: 'input' | 'origin' }
  | { readonly kind: 'within'; readonly observe: string; readonly anchor: 'origin'; readonly bound: string };
```

`observe` names the observation (`'tix.f32-words'`, `'typed.run'`) and `bound` names the rule that derives the bound. The composition of the relation established so far, `r`, with the next step's, `s`, is a table:

| `r` (origin to current) | `s` (the step) | `r ; s` | Why |
|---|---|---|---|
| `exact` | `exact` | `exact` | equality is transitive |
| `exact` | `within(b)` at the origin | `within(b)` | the step's check is already about the origin |
| `within(b)` | `exact`, same `observe` | `within(b)` | the bound is a predicate on the observation; equal observations satisfy it equally |
| `within(b)` | `within(b′)` at the origin | `within(b′)` | the later check is about the origin and the new revision; it does not need the earlier one |
| any | a relation on a different `observe` | undefined | the claim must be checked end to end |

On one observation this is a monoid with `exact` as unit, where a later `within` replaces an earlier one. The last row is the honest part: the law is partial. Typed's selection step is checked on the machine interpreter's observation and the end-to-end check on the emulator's; where two steps share no observation, the chain's claim is established only by a check that spans them, which is what `rv32.end-to-end` is.

For the `mlp` chain the table gives `exact ; within(b) ; exact = within(b)`, anchored at `b9c0b911`: exactly the end-to-end claim of section 1.2, now computed instead of stated in prose.

The design records one caution. Typed's `agrees` treats any two traps as agreeing and a step limit as undecided (BACKLOG F8). On terminating runs without a trap it is equality; a pass that turns one trap into another is "exact" twice and never noticed. Naming the observation makes that weakness visible; fixing it is outside this round.

### 2.4 One transformation spelling, and an outcome as a value

A transformation stays what v7 made it, `from`, `to`, `needs`, `relation`, `eligible`, `prepare`, obligations, applied by one runner under two drivers. The design proposes three changes.

**One spelling.** The v6 spelling, `PassSpec`, `PassLike`, `asTransformation`, `definePass`, `applyPass`, `applyNativePassSync` and `gatedBy`, has no caller in `src/` outside the framework by the design's reading, and about 107 mentions in `tests/`. It is deleted, and the tests are rewritten mechanically. (Phase 0's census refines "no caller": see section 4.3.)

**An obligation is a check.** Today an `ensures` is either a function returning `CheckResult { ok: boolean }` or a v6 `TransformationDefinition` wrapping an invariant that the analysis manager verifies and records. Every checked lowering is written with both, a v6 definition and a v7 transformation of the same id, the first listed among the second's `ensures` (`tensor/cuda-contract.ts:318` and `:350`; `typed/backend/run.ts:424` and `compile.ts:553`; `steps.ts:523` and `:694`). The proposal is one type: an obligation is a `Check` on `(before, candidate, origin)` that returns `Evidence`, and the paired v6 definitions disappear. Whether that can be done without losing what the manager records was the hard question of phase 0's spike (section 4.7).

**An outcome is a value.** The runner returns one of five statuses:

```ts
type Outcome<Out> =
  | { status: 'accepted'; artifact: Artifact<Out>; evidence: Evidence; ... }
  | { status: 'unchanged'; artifact: Artifact<Out> }           // the identity
  | { status: 'ineligible'; reason: string }                   // eligible or requires said no
  | { status: 'rejected'; evidence: Evidence }                 // verdict 'fails'
  | { status: 'undecided'; evidence: Evidence; candidate?: Artifact<Out> };   // verdict 'unknown', owed included
```

A thrown error then means a fault: a bug, a bad parameter, a stale head. This removes the thirteen sites in the domains and the workbench that match `code === 'contractRejected'` as a string (eight in Typed) and the three that search the manager's snapshot for a verdict.

### 2.5 Strategies, the two modes and the certificate

The inventory's answer to "how many concepts are passes, transformations, strategy algorithms, plans and staged choice" is two: the step and the term. A pass is a transformation. A strategy algorithm is a transformation, analysis or metric wrapped so the plan interpreter can call it (`passes/bridge.ts`); the wrapping exists only because the interpreter's leaves are `StrategyAlgorithm`s. A plan is a term that composes steps.

Composing rewrite steps with a small set of operators is *strategic rewriting* (Visser, Benaissa and Tolmach, ICFP 1998; Hagedorn et al., ICFP 2020, for the same operators as a scheduling language). A strategy succeeds with a result or fails:

```text
id                      succeeds, unchanged
seq(s1, s2)             s1, then s2 on its result; fails if either fails
orElse(s1, s2)          s1; if it does not succeed, s2 on the same input      (Stratego's <+)
attempt(s) = orElse(s, id)                                                     (Stratego's try)
repeat(s)  = attempt(seq(s, repeat(s)))
choose(s1..sn, cost)    run each on the same input; the accepted result of least cost
bind(name, analysis, s) compute a value and give it to s as its parameter
```

"Succeeds" means `accepted` or `unchanged`. `seq` is associative with unit `id`, and three things compose along it, each associatively: artifacts (function composition), relations (section 2.3) and correspondences (`composeCorrespondence` is relational composition). Evidence combines with `all`.

**Two interpretations of `seq`.** The two hand compositions of section 1.3 are two ways to run the same term:

- **stepwise:** each step goes through the runner, each accepted step is published, and a failure names its step;
- **fused:** one application whose `prepare` runs the steps in memory and whose obligations are the steps' obligations, with one publication.

The design states the law between them: both give the same output artifact, the same composed correspondence as a set of pairs, and the same evidence. With `seq` in the framework, `lowerImageStepped` and `lowerImageValidated` become `run(chain, blocks, { mode: 'stepwise' })` and `{ mode: 'fused' }`. Phase 0 found a precondition missing from this law (section 6, correction 3).

**The certificate.** A strategy's outcome carries, besides the artifact, the record that today no value in the system holds:

```ts
interface Certificate {
  readonly origin: RevisionRef;
  readonly result: RevisionRef;
  readonly relation: Relation | undefined;          // composed; undefined where the law is partial
  readonly evidence: Evidence;                      // all(...) over the steps; parts are the steps'
  readonly correspondence: EntityCorrespondence;    // composed lazily, as today
  readonly steps: readonly { id: string; status: Outcome<unknown>['status'] }[];
}
```

For the `mlp` chain the design writes it out: origin `b9c0b911`; relation `within` at the origin on `'tix.f32-words'`; evidence `holds`, strength `sampled`, no premises. For Typed's backend after J1: relation `exact`; strength `proved` or `sampled` according to whether every block was decided; premises, the range facts selection used.

Two decisions go with strategies. The plan-node kinds that no domain uses (`conditional`, `forEach`, `scope`, `parallel`, `verify`, `checkpoint`) move to `src/labs/` if a census finds no domain user. And the tensor domain's `planPass` (28 lines, nothing of tensors in it: an untrusted function computes a plan, `eligible` validates it, a `conforms` check confirms the candidate realizes it) moves into the framework as `decision({ eligible, prepare, conforms })`. Staged choice (`LaunchSelect`) stays in `src/tensor/` until round 7's autotuning shows whether a second client needs it.

### 2.6 Queries for every cache

The query runtime (`core/runtime.ts`) runs tasks: a task names a registered function and its parameters, the function reads named inputs through its context, and the runtime reuses a result while the fingerprints of what it read are unchanged. Because a revision is a content hash, a recomputed task that gives the value it gave before does not invalidate its dependents; this is *early cutoff*. F44 put Typed's six analyses on it, one query per function part, and measured 8 to 146 times less analysis work per edit.

Everything else that is cached is cached by hand, each with its own key, its own bound and no record of why it was reused: the differential's cases, baseline outcomes and verdicts (`REUSE`, `IN_FLIGHT`, `SPECS`), nine module-level maps in Typed whose only purpose is to keep one definition object per parameter set (because the contract registry compares definitions by object identity), and three result memos in tensor (the schedule of a function, the CUDA manifest, the GPU checkers per host). The proposal treats a cache outside the runtime as a defect to report, and adds three things so the runtime can hold them: a query body written as steps (so it runs under both drivers and on worker threads), one evaluation in flight per key, and definitions identified by content, so the nine memo maps have no reason to exist.

The laws are the correctness conditions of *Build Systems à la Carte* (Mokhov, Mitchell and Peyton Jones, ICFP 2018): a query's result equals what a clean run computes (the test runs with reuse on and off and compares), early cutoff holds, and *key honesty* holds by construction because a query depends on nothing it did not read through its context. The differential's `baselineKey` is an honesty promise by its author; a tracked read is honesty by construction, which is why J2's per-hit verification in round 6 could eventually go.

### 2.7 The standard library's dividing rule

The library's existing admission rule is kept: *a named algorithm or law, two clients, an executable test* (`src/stdlib/index.ts:4-5`). The design adds a rule for where a general thing goes:

- **Library** (`src/stdlib/`): a pure, synchronous function of plain data, read through a small shape interface (`Signature<T>`, `Digraph`, `Lattice<V>`). It knows no artifact, revision, record, manager or cache, and it is named in the literature.
- **Framework** (`src/framework/`): anything that mentions artifacts, revisions, evidence, publication or caching, and is independent of any domain.
- **Domain:** semantics (evaluators and their observations), IR types, rule tables, cost models, case generators, emitters.

The test of the rule is one question: *could the function be handed to another compiler project as a file with its tests?* If yes it is library; if it needs the framework's records it is framework. The moves it implies (design section 6.2), as updated after round 6:

| Code | Today | Proposal | Status after round 6 |
|---|---|---|---|
| Polynomial normal forms over Z/2ᵏ, shift congruence | `typed/rules/decide.ts`, over rule patterns | `stdlib/term`, over any term through a `Signature<T>` | done by J1 (`stdlib/term/poly.ts`); lane 4A shrinks to S |
| Running error bound | `tensor/error-bound.ts` | `stdlib/num/error-bound.ts` with a format `{ u, eta, max }` | T11 added `fma` rules; D4 unblocked |
| Correctly rounded binary32 `fma` | — | `stdlib/num` | done by T11 (`stdlib/num/fma.ts`) |
| E-graph | `typed/egraph.ts` (487 lines, imports only `stdlib/term`) | `stdlib/term`, only with a second client | J1 built a hash-consed term table: the shared piece may be a hashcons, not the e-graph (D3) |
| Strongly connected components | `typed/backend/frequency.ts` | `stdlib/graph/scc.ts`, also for four copied call-graph walks | lane 4B |
| Solver statuses | `solve` throws, `solveFor` returns `'exhausted'` | both return a status | lane 4D |
| Equation validator | `typed/backend/equations.ts` | stays: one client | — |

### 2.8 What would be deleted, and alternatives that were rejected

The design lists the deletions: the v6 spelling and its adapters (about 110 lines of `transformation.ts` and most of `define-pass.ts`'s 356), `bridge.ts` (106), the five paired v6 contract definitions and nine memo maps, three hand tallies (about 120 lines), four pass loops (about 130), two hand compositions of the backend chain (about 180), the verdict-digging in three consumers (about 40), and `REUSE`, `IN_FLIGHT`, `caseDigest` and `prepare` (about 100 lines of `differential.ts`). Section 10 of the design labels these as estimates from cited line ranges, not a diff.

Four simpler alternatives were considered and rejected. Adding a field `against` to the string relation records the anchor but gives no composition law, so T10, T11 and tensor cores would each state their end-to-end claim in prose again. Adding `inconclusive?: boolean` to `CheckResult` leaves strength as an unordered string with no combinators. Deleting strategy plans in favour of loops would follow three of four pipelines, but the loops are where evidence is dropped and error codes matched, and v7's F27 had already chosen plans after a probe showed a loop losing a gate. And a general algebra of relations with composition by search is more than any use needs: two relation kinds and a five-row table cover every chain in the backlog through round 7.

## 3. The file-structure track

### 3.1 Where the size is

The core reduces the number of concepts. It does not by itself reduce the size of the files that hold them, and size has its own cost here: an agent that must change one method of `analysis-manager.ts` reads 2,130 lines, and two lanes that touch one file cannot run in parallel. After round 6 the user asked "what large files could be split and how, and why are they so big, and do they need to be that big?" The coordinator measured and wrote design section 12.

`src/` held 56,514 lines in 184 files, and the ten largest files held 13,807 of them, a quarter of the total. Probe `04-function-lengths.mjs` walks every function, method and arrow body with the TypeScript parser (`createSourceFile`) and prints those above a threshold. The longest bodies at 120 lines:

| Lines | Where | Body |
|---:|---|---|
| 1,082 | `workbench/workbench.ts:87` | `createWb` |
| 737 | `framework/strategy/interpreter.ts:161` | `executeSteps` |
| 728 | `typed/backend/select.ts:141` | `select` |
| 659 | `labs/lab.ts:329` | `runIRLab` |
| 571 | `workbench/projects.ts:159` | `makeProjects` |
| 474 | `workbench/programs.ts:533` | `makeProgramHandle` |
| 446 | `framework/core/runtime.ts:653` | `executeSteps` (a method) |
| 362 | `framework/contracts/analysis-manager.ts:1648` | `beginFrom` |
| 162 | `framework/contracts/analysis-manager.ts:1843` | `verifySteps` |

### 3.2 Why each large file is large

The size has four causes, and the right response differs for each.

| Cause | Files (lines) | Needs to be that large? |
|---|---|---|
| Generated data stored as source | `typed/rules/evidence.ts` (2,086), `evidence-algebra.ts` (1,496) | as data yes, as TypeScript no |
| One class that owns every responsibility of a layer | `analysis-manager.ts` (2,130; the class is about 1,900) | no |
| A subsystem written as one factory function | `createWb` (1,082, 32 inner functions), `runIRLab` (659), `makeProjects` (571), `makeProgramHandle` (474) | no |
| An interpreter with one dispatch over a closed set of kinds | the strategy interpreter (737, 19 node kinds), the runtime's `executeSteps` (446), `select` (728, 37 cases) | the first two no, the third mostly yes |

**Generated data.** The two evidence files are written by verifier scripts and say "do not edit by hand". Each record names a rule, its version and the fingerprint of its canonical data, and a test fails when a rule no longer matches its record. As TypeScript they count toward every measure of the source, appear in every search an agent makes over `src/`, and inflate the line count the round uses to measure progress.

**One class per layer.** `AnalysisManager` holds, in source order, the analysis cache with epochs and the queries by function part (lines 219–990), properties, facts and proofs (990–1240), preservation (1242–1407), objectives, correspondence validation (1441–1527), invariants (1527–1633), and the v6 transaction path (1633–2108), whose `beginFrom` alone is 362 lines. The v6 contract layer was one object owning all shared state (frames, records, caches, epochs), so each new concept became another method on it.

**Factories.** `createWb` returns the workbench's API, and every helper it uses is an inner function that closes over the same mutable state (the focus, the snapshot, the pass registry). The state is private, but the whole subsystem is one function: no group of helpers can be tested alone, and the smallest change requires reading the factory.

**Interpreters.** A dispatch over a closed set of kinds is a reasonable form for an interpreter, and its size follows the number of kinds. The strategy interpreter dispatches over 19 plan node kinds, six of which have no domain user. The runtime's `executeSteps` performs every phase of running a task in one method: the replay check, policy, hooks, dependency validation, canonicalization, derivations and storage. `select` has one case per IR operation, which is the classical shape of instruction selection; its size follows RV32's operations, and it stays.

### 3.3 Delete before splitting

Most of the oversize is code that phases 1 to 5 delete: the transaction path (D7), the unused node kinds (lane 5C), the two backend compositions (2B), the pass loops (2D). Splitting that code first would move lines that are about to disappear, and every move is a merge conflict for the lanes running beside it. The track therefore follows two rules:

1. **Delete first.** A file whose oversize is scheduled for deletion is split, if at all, after that deletion.
2. **Split early only where a split removes an ordering between lanes, or where the file is pure data.** `analysis-manager.ts` is the first kind: split after D7's removal and before phase 3, lanes 3B and 3C can run in parallel. The tensor emitters are a second: T10 and T11 collided in `cuda-source.ts` and `cuda-contraction.ts` in round 6, and round 7's tensor-core lane will touch the same two files.

Every split is a move, not a rewrite: the baselines print `no differences`, the suites pass, the public exports stay (re-exported where they moved), and the lane reports line counts before and after.

### 3.4 The lanes

| Lane | What | When | Size, cell |
|---|---|---|---|
| **S1** | the two evidence tables as JSON with typed loaders; the verifier scripts write JSON | phase 0 (done, section 4.4) | S, Codex Terra low |
| **S2** | `analysis-manager.ts` split by responsibility into modules sharing an explicit state object | after D7's removal of the transaction path, before 3B | M, Sol or Astra medium |
| **S3** | the strategy interpreter as a table of handlers, one function per node kind; unused kinds to `src/labs/` | with 5C, after the census | S, GLM 5.3 high |
| **S4** | the runtime's `executeSteps` as named phase functions, each testable | with 3A | S, Terra low |
| **S5** | the workbench factories: the closed-over state as one explicit object; groups of inner functions as modules | after 2D and 1D, which edit `programs.ts` | M, GLM 5.3 high and DeepSeek xhigh, by review |
| **S6** | the tensor emitters: launch and host code, kernel bodies and reductions as separate modules | before round 7's tensor-core lane | S, Sol low |
| — | `typed/backend/steps.ts`, `typed/passes.ts` | fall out of 2B and 4A | — |
| — | `typed/backend/select.ts`, `equations.ts` | left as they are: one algorithm each | — |

## 4. Phase 0 as built

### 4.1 The plan

The user asked to launch the round after the design. The decisions of design section 9 were taken as working defaults, since phase 0 depends on only two of them: D2 (three strengths) fixes the spike's types, and D9 says phase 0 starts now. Phases 1 to 5 begin after the spike reports and the user has seen its result. Phase 0 had four lanes:

| Lane | Ticket | Cells | What |
|---|---|---|---|
| 0A | IRWB-079 | coordinator | the law tests as `todo` (`tests/framework/c0-laws.test.mjs`); the surface count as a reported number |
| 0B | IRWB-080 | Codex Terra low | the census of what the domains import, by imports, with the TypeScript checker |
| 0C | IRWB-081-A, -B, -C | Claude Opus; Codex Sol low; Codex Astra low | the spike on the core's types, on two chains, with a 5% cost gate |
| S1 | IRWB-082 | Codex Terra low | the evidence tables as JSON |

Every cell worked in its own git worktree cut from `c0-base`, with a brief that pointed at the design, required a design note committed before code and an investigation-format diary, and forbade broad process kills, leftover background processes, `git stash` and the GPU. The spike ran without the GPU on purpose: the Tix chain ends in the lowering *left owed*, so its certificate must be `unknown` with an owed reason, which is a case the certificate has to express anyway. The spike is the one place where a choice is copied by everything after it, which is why it had three cells; its winner writes lanes 1A and 2A.

### 4.2 The law tests, written first

The law tests exist before any implementation so that the spike is judged on the design's laws, not on tests of its own. The coordinator wrote them in the names of the design's API sketch, as `todo` tests that import modules not yet in the tree (`dist/framework/check/index.js`, `dist/framework/relation.js`, `dist/framework/strategy/index.js`). A cell may rename what it must and say so, but may change nothing else.

The tests quantify exhaustively over the nine verdict and strength pairs. The first one checks Kleene conjunction on every pair, and the unit:

```js
const VERDICTS = ['holds', 'fails', 'unknown'];
const STRENGTHS = ['proved', 'sampled', 'declared'];
const every = () => VERDICTS.flatMap(v => STRENGTHS.map(s => ev(v, s, [`${v}/${s}`])));
...
for (const a of every())
  for (const b of every()) {
    const r = all('c', a, b);
    const want = a.verdict === 'fails' || b.verdict === 'fails' ? 'fails'
      : a.verdict === 'holds' && b.verdict === 'holds' ? 'holds' : 'unknown';
    assert.equal(r.verdict, want, `${a.verdict} ∧ ${b.verdict}`);
    assert.deepEqual(new Set(r.premises), new Set([...a.premises, ...b.premises]), 'premises are the union');
  }
for (const a of every()) assert.deepEqual(core(all('c', a, ev('holds', 'proved'))), core(a), 'unit');
```

The file holds nine law tests and two about the surface:

| # | Law | What the test asserts |
|---|---|---|
| 1 | `all` is Kleene conjunction | verdict table over 81 pairs; premises are the union; `holds/proved` is the unit |
| 2 | `all` takes the weakest strength | for two `holds`, the strength is the minimum of the two |
| 3 | `all` is associative, commutative, idempotent | over all 729 triples, on verdict and strength |
| 4 | `firstDecided` stops at the first decision | with checks (unknown/proved, holds/sampled, fails/proved), the result is holds/sampled and the third check never runs |
| 5 | `byParts` reports the decided share | four blocks, one unknown: verdict unknown, counts `{ unit: 'block', holds: 3, fails: 0, unknown: 1 }` |
| 6 | `composeRelation` follows the five-row table | each row, and `undefined` across observations |
| 7 | `composeRelation` is associative where defined | over five relations, all triples |
| 8 | the Tix chain's certificate | `mlp` through inline, split-sum and the owed lowering: origin named, relation `within` at the origin, evidence `unknown` with an owed reason, the first two steps accepted |
| 9 | Typed's backend as one term | on three projects, stepwise gives `lowerImageStepped`'s image; fused gives the same artifact, pairs and evidence as stepwise; relation `exact` |
| 10 | the surface is reported | counts exported names of `src/framework` by declaration; passes and prints the number |
| 11 | the surface is a third smaller | at most 269 names; `todo` until the end of phase 5 |

At `c0-base`, test 10 printed **405** exported names, against the design probe's 404 before round 6. The two counts use different methods (a declaration regex in the test, a word match in the probe), and round 6 added one export (coordinator's diary, step 6).

### 4.3 The census

Lane 0B (IRWB-080, Codex Terra low) replaced the design's word match with a measurement by imports. Its script (`scripts/01-census.mjs`) uses the TypeScript compiler API to resolve every import, re-export and alias to its *defining symbol*, maps test imports of `dist/` back to `src/`, and follows destructured dynamic `import()` and `require()` calls (the third step of its diary added these after finding them in `tools/`). It emits a JSON file and Markdown tables with the importing file for every symbol.

Its headline: **348 of 516 defining symbols in `src/framework` and `src/stdlib` are imported by neither Typed nor Tix.** The design's 262 of 404 was a word-match count of exported names at an earlier revision; the units, the revision and the method all differ, so the two numbers are not a before-and-after measurement. Splitting the census's JSON by area (a count made for this report from `reference/02-census.json`): 403 of the 516 symbols are defined in `src/framework`, of which 304 have no import from either domain and 35 are imported by both; 113 are in `src/stdlib`, of which 44 have no domain import.

What the census confirms:

- **The six plan node kinds** of design section 2.5, `parallel`, `conditional`, `forEach`, `verify`, `checkpoint` and `scope`, have no builder call in either domain. Tests exercise all six; `verify` and `checkpoint` are also used by labs.
- **The v6 transaction path is used by labs and tests only.** `beginTransformation` is called in `labs/conformance/03-strategy-contracts.ts`, `labs/lab.ts` and `tests/framework/contracts.test.mjs`; `verifyTransformation` likewise. That is D7's premise.
- **Effects and objectives have no domain user.** `defineEffect` and `defineObjective` are imported by labs and tests only.
- **The query runtime has no domain user.** `Compiler` is imported by `src/conformance`, `src/labs` and tests; the domains reach it only through the manager's separable path, as design lead 4 said.

What it refines, from its rows: the design said the v6 spelling has no caller in `src/` outside the framework. The census shows `PassLike` imported as a type by `src/tensor/index.ts` (the signature of `tixAlgorithm` at line 76) and `applyPass` imported by `tools/mutation-score-candela.mjs`. Neither is a call from a domain pipeline, but lane 5A must rewrite both, not only the tests.

The cell calls its census **preliminary, not deletion-grade**. Computed and dynamic namespace accesses are listed in the JSON (2,109 of them) but not resolved; member references such as `execute` or `why` are syntactic candidates whose receivers must be checked (the manager's `execute` and the strategy interpreter's `execute` share a name); literal `kind` values may describe objects that are not plan nodes. Lane 5C must review the rows before it deletes anything by them.

### 4.4 The evidence tables as JSON

Lane S1 (IRWB-082, Codex Terra low) moved the two generated tables out of TypeScript. Each `.ts` file became a JSON file next to the rules, holding the records *and* the options they were generated with, plus a six-line typed loader with the original export names and literal option types:

```ts
// src/typed/rules/evidence.ts after IRWB-082
/** Generated verification records; regenerate evidence.json with the IRWB-006 verifier. */
import evidence from './evidence.json' with { type: 'json' };
import type { RuleEvidence } from './verify.js';

export const EVIDENCE_OPTIONS = evidence.options as {
  readonly random: 1000000;
  readonly seed: 7;
  readonly exhaustive32: true;
};
export const RULE_EVIDENCE = evidence.evidence as Readonly<Record<string, RuleEvidence>>;
```

`tsconfig.json` gained `resolveJsonModule`, which makes `tsc` copy imported JSON into `dist/`; the cell confirmed that with a minimal probe under Node 24 before changing anything. Only the verifiers' output steps changed (the IRWB-006 rule verifier and the IRWB-072-B algebra script), and neither verifier was run: the first run took about 67 minutes. The cell converted the values by importing the *committed* original tables, transpiled from git, and compared them by deep equality with the JSON and with the rebuilt loaders: **67 rule records and 40 algebra records, and both option objects, are identical.**

TypeScript under `src/` went from 56,514 to 52,952 lines (−3,562). All files under `src/`, JSON included, went from 57,340 to 57,301 (−39), which is the expected result of moving data rather than deleting it. The baselines printed `no differences`, the three rule test files passed 36 of 36, and the coordinator checked on the merged branch that the JSON reaches `dist/typed/rules/`.

### 4.5 The spike: what was asked

The spike's brief asked three cells, independently, to do five things: prototype the new types additively (new modules under `src/framework/check/`, `src/framework/relation.ts`, and a new strategy file, with no change to any existing behaviour); port two chains onto them (Tix `inline ; split-sum ; lower-cuda` on `mlp` with the lowering owed, and Typed's four backend steps run in both modes, with J1's selection check as `byParts` over blocks with `firstDecided(symbolic, sampled)`); settle one question with evidence; flip the law tests they satisfy; and measure stepwise against `lowerImageStepped` and fused against `lowerImageValidated` on every corpus project at r0, with a gate of 5%.

The question was the one design section 2.4 left open: **can a function check, a differential and a v6 contract definition all be one `Check` without losing what the analysis manager records today**, namely its executions, their checks, and the correspondence requirement each execution verified?

### 4.6 The merged prototype

The Opus cell (IRWB-081-A) wrote its design note first, with one probe to settle one decision. That probe (`scripts/01-baseline-timings.mjs`) found that composing the four backend correspondences is most of today's stepped lowering: 7,262 ms of 11,797 ms on chess-search, 1,524 of 2,896 on sha-chacha, while `coverEntries` (building the same program-to-image pairs from the image's cover table) costs 46 and 6 ms. So the certificate's correspondence had to be composed on first read, never eagerly.

The prototype is four framework files and two domain files, with export lines elsewhere:

| File | Lines | What |
|---|---:|---|
| `src/framework/check/evidence.ts` | 184 | `Verdict`, `Strength`, `Evidence`, `Check`, `all`, `firstDecided`, `byParts`, `declared`, `strengthOfMethod` |
| `src/framework/check/application.ts` | 296 | `Application`, `Publication`, and the three obligation forms as one `Check`: `functionCheck`, `differentialCheck`, `contractCheck` |
| `src/framework/relation.ts` | 55 | `Relation`, `exact`, `within`, `composeRelation`, `relationOf` |
| `src/framework/strategy/chain.ts` | 461 | `step`, `seq`, `attemptStep`, `spanning`, `run`, `runSync`, `Outcome`, `Certificate` |
| `src/typed/backend/chain.ts` | 200 | `backendChain(options)`, `symbolicSelection(check)` |
| `src/tensor/chain.ts` | 21 | `inlineStep`, `splitStep`, `lowerStep`, `TIX_OBSERVATION` |

With `check/index.ts` (3 lines) and one export line in `strategy/index.ts`, the framework grew by exactly 1,000 lines.

`composeRelation` is the table of section 2.3 in six lines:

```ts
export function composeRelation(soFar: Relation, step: Relation): Relation | undefined {
  if (soFar.observe !== step.observe) return undefined;
  // a later `within` is a claim about the origin and the new revision: it does not need the earlier relation
  if (step.kind === 'within') return step;
  // `exact` after anything keeps what was established: equal observations satisfy a bound equally
  return soFar;
}
```

The domain declares the observation, and that choice decides whether the law is defined. Tix declares `'tix.f32-words'` for all three steps, because the lowering's check compares f32 words bit for bit. Typed declares `'typed.run'` (result, trap class and memory per function and input) for all four backend steps, since the machine interpreter, the equation validator and the decoder each establish equality of that observation. The design note rejects naming the observation after the IR (`'tensor.tix'`, `'tensor.cuda-source'`): the composition would then be undefined at every lowering, which is not what the checks establish.

```ts
// src/tensor/chain.ts
export const TIX_OBSERVATION = 'tix.f32-words';
export const inlineStep = step(inlinePass, { relation: exact(TIX_OBSERVATION, 'input') });
export const splitStep = step(splitPass, { relation: within(TIX_OBSERVATION, 'tix.fixed/binary32') });
export const lowerStep = step(cudaLowering, { relation: exact(TIX_OBSERVATION, 'input'), external: 'gpu' });
```

**How a chain runs.** `run` flattens the term into steps and makes each candidate with today's runner as a *pending* application: `runTransformation` with `pending` already runs needs, requires, eligible, prepare and the writes check, then stops before the `ensures` and publishes nothing. That is the "make the candidate in memory" half of both modes, and no runner logic had to be copied for it. Each step's obligations then run as `Check`s on that step's own `Application` (its `before`, `candidate`, correspondence, facts and ports). The two modes differ only in order and publication:

```mermaid
sequenceDiagram
  participant R as run (chain.ts)
  participant T as today's runner (pending)
  participant C as the step's checks
  participant S as store and manager
  Note over R: stepwise
  loop each step
    R->>T: make candidate
    R->>C: check on the step's Application
    C-->>R: Evidence
    R->>S: publish the step, commit its held records
  end
  Note over R: fused
  loop each step
    R->>T: make candidate on the previous candidate
  end
  loop each made step, in chain order
    R->>C: check on the step's Application
    C-->>R: Evidence (records held, not committed)
  end
  R->>S: publish the last artifact once, commit every held record
```

So the two modes give the same evidence by construction, and the law "same artifact, same pairs, same evidence" becomes a test of the runner rather than a coincidence. An `attemptStep` whose check fails is skipped in stepwise mode; in fused mode the later steps were already made on its output, which is the boundary section 6 describes.

**The Tix chain, traced.** The law test and the cell's own `tests/tensor/chain.test.mjs` run `seq(attemptStep(inlineStep), attemptStep(splitStep), lowerStep)` on `mlp` with `owed: 'no GPU in this test'`. In both modes:

```text
outcome.status                 undecided
outcome.candidate.revision     = lowerTixCuda(optimizeTix(mlp, ['inline','split-sum']), 'mlp').artifact.revision
certificate.origin.revision    = mlp.origin.revision
certificate.relation           { kind: 'within', observe: 'tix.f32-words', anchor: 'origin', bound: 'tix.fixed/binary32' }
certificate.steps              tensor.inline accepted | tensor.split-sum accepted | tensor.lower-cuda undecided
certificate.evidence           unknown, reason 'owed: no GPU in this test'
  parts[0] tensor.inline       holds / sampled, counts in unit 'case', fails 0
  parts[1] tensor.split-sum    holds / sampled, counts in unit 'case', fails 0
  parts[2] tensor.lower-cuda   unknown / declared
certificate.correspondence     every kernel comes from a statement of mlp (composed on read)
```

This is the record section 1.2 found missing. Two details differ from the design's example. The bound is `tix.fixed/binary32`, because `optimizeTix` runs its gate under the `fixed` rule by default, and the cell declared the rule that actually runs; cells B and C selected the `running` rule for their chains instead. By the design's own rule a refutation under `fixed` would be `sampled`, not `proved`. And the evidence is `unknown`, not `holds`, because the lowering is owed.

**The Typed chain.** `backendChain` is `seq(select, attemptStep(coalesce), allocate, encode)` over the existing `backendSteps`, each step exact on `typed.run`, optionally with a check that spans the chain:

```ts
// src/typed/backend/chain.ts, abridged
const chain = seq(
  step(steps.select, { relation, params,
    ...(o.selection === 'symbolic' ? { obligations: [symbolicSelection(o.check)] } : {}) }),
  attemptStep(step(steps.coalesce, { relation, params })),
  step(steps.allocate, { relation, params }),
  step(steps.encode, { relation, params }),
);
return o.endToEnd
  ? spanning(chain, contractCheck(loweringContract(o.check), {
      bind: app => ({ inputs: { program: app.before }, outputs: { image: app.candidate } }),
      correspondence: covered,
    }))
  : chain;
```

`spanning` exists because `rv32.image-agrees`, the emulator check, is a claim about the program and the image that no single step's observation establishes. J1's check is the design's expression: `byParts('rv32.select', app => validation(app).blocks, firstDecided('rv32.select.block', symbolic, sampled), 'block')`. The symbolic part reads one block's outcome from a single `validateSelection` of the selected code; the sampled part is `rv32.mach-agrees`' own differential restricted to that block's function, run once per function. That removes J1's hand loop over cases (one of round 6's findings), and the facts come from `Application.facts`, the step's declared `needs` computed on its input, instead of a `WeakMap` keyed by the selected value. The cell found one behavioural difference while testing it: the hand loop counted a function whose every case hit the step limit as passing, while the differential reports it as `unknown` (diary step 3).

### 4.7 One `Check` for three obligation forms: the publication handle

The obstacle is in how a v6 contract records itself. When the runner applies a transformation whose `ensures` lists a v6 `TransformationDefinition`, the manager verifies the contract on the application's ports and correspondence and writes an *execution*: the contract's id and version, its status (`prepared`, then `accepted` or `rolled-back`), every check it ran (phase, definition, verdict, assurance), and every correspondence requirement it verified (id, relation, number of entity pairs). The execution is committed at the runner's one publication point, inside the store's atomic publication, so a candidate that is not published leaves no `accepted` record. Today's runner allows one contract per application, bound to that application's ports and correspondence. That is exactly why `lowerImageValidated` cannot carry selection's contract: its one application is the whole chain, whose ports are the program and the image.

A `Check` returns `Evidence`, which is data. If the check committed the execution when it answered, a fused run that later rejected would leave an `accepted` record for an unpublished candidate. If the commit handle were put inside the `Evidence`, `all` would copy it into every conjunction that contains it. The cell's answer is a third place: the **check's context** carries a publication object, and a contract check gives its prepared execution to it.

```ts
// src/framework/check/application.ts
export class Publication {
  private readonly held: PreparedTransformation[] = [];
  hold(prepared: PreparedTransformation): void { this.held.push(prepared); }
  commit(): void { for (const p of this.held) if (p.execution.status !== 'accepted') p.commit(); }
  rollback(reason: string): void { for (const p of this.held) discardEvidence(p, reason); }
}
```

`contractCheck(def)` verifies the contract through `manager.verifyTransformationSteps(..., { deferCommit: true, invocationId })` on the step's own ports and the step's own correspondence (restricted to each port's declared entities across IRs, as the runner does), calls `app.publication.hold(prepared)`, and returns `all` over the execution's recorded checks as evidence. The chain runner commits every held publication inside `publishAccepted`'s acceptance at the one publication point, and rolls them back on any other exit. In stepwise mode that point is after each step; in fused mode it is once, after the last step and the spanning checks.

The cell's test (`tests/typed/backend-chain.test.mjs`, "question 3") projects what the manager records, without the serial ids:

```js
const records = manager =>
  manager.snapshot().executions.map(x => ({
    contract: `${x.transformation.id}@${x.transformation.version}`,
    status: x.status,
    checks: x.checks.map(c => [c.phase, c.definition.id, c.ok, c.assurance]),
    correspondence: x.correspondence.map(c => [c.id, c.relation, c.entities.length]),
  }));
```

For `first-steps` and `regalloc-lab`, with and without the end-to-end check, the records of `run(backendChain({ endToEnd }), blocks, { mode })` equal those of `lowerImageStepped` in both modes, and every execution checked its correspondence requirement. The fused chain also records `rv32.select`'s contract beside `typed.lower-rv32`, which `lowerImageValidated` cannot do. A second test plants each of the backend's step bugs and asserts, in both modes, that the chain is rejected by exactly the step that made the bug, that no execution is left `prepared`, and that in fused mode nothing is `accepted`. Fused mode now names a selection bug by selection's own check, not by elimination.

The mechanism needs four things a bare `run(ctx): Evidence` does not give: the publication object; the step's own ports and correspondence in the context; the rejected execution, which the manager does not return when it throws `ContractError` (the prototype finds it in `manager.snapshot()` by its `invocationId`, and the report asks lane 1A to make `verifyTransformationSteps` return it); and strength from the manager's `assurance`, through `strengthOfMethod`.

**Where it breaks.** A differential run directly as a `Check` (`differentialCheck`) is recorded nowhere in the manager. On these two chains that loses nothing, because J1's sampled fallback had no record before either. But a lane that unwraps a v6 contract into a bare differential would lose the execution record, and the other two cells showed concretely what that record enforces (section 6, correction 4).

### 4.8 The three spikes compared

All three cells passed all nine law tests, changed only names and import paths in them, kept the baselines at `no differences` and passed every CPU suite. They differ in what they built around the types and in how they answered the question.

| | A (Opus, merged) | B (Sol low) | C (Astra low) |
|---|---|---|---|
| Name for `attempt` (taken by the plan builders) | `attemptStep` | `attemptChain` | `tryStep` |
| One `Check` for all three forms | yes, with a publication handle in the check's context; manager records equal `lowerImageStepped`'s field by field in both modes | not without the v6 transaction: the contract runs in the runner and its execution is projected into evidence afterwards; a bare evidence-returning check reports the same verdict but drops the correspondence requirement | yes for invoking a check, no for an evidence-only publication protocol; the context's `stage(prepared)` holds the execution; records compared field by field |
| `all` strength on `fails` | strongest failing part | weakest failing part | weakest deciding (failing) part |
| How a check gets the step's facts | `Application.facts` | a `WeakMap` keyed by the input artifact | looked up through the manager |
| Outcome as a value | five statuses | five statuses | a required rejection still throws the plan interpreter's error |
| Tix split bound in the certificate | `tix.fixed/binary32` (the rule `optimizeTix` runs) | the `running` rule | the `running` rule |
| Control flow | its own chain runner over today's runner in `pending` mode | its own loop over `applyTransformation`, with a private staging store in fused mode | the existing plan interpreter |
| Lines added to `src/framework/` | +1,000 | +382 | +420 |
| Framework exported names | 448 | 424 | 423 |

Sources: the three cells' reports (`IRWB-081-A/reference/02-report.md`, `IRWB-081-B/reference/02-spike-report.md` on branch `c0-spike-sl/irwb-081-b`, `IRWB-081-C/analysis/01-spike-report.md` on branch `c0-spike-al/irwb-081-c`) and `git diff --stat c0-base` on each branch.

The Sol cell's probes are the clearest evidence of what the v6 record enforces. It left the selected code unchanged and ran the differential directly: `holds`. It then bound the contract's program port to a byte-identical artifact with a different id, and the v6 execution rejected with "Correspondence must identify exact input/output artifact revisions". A separate probe showed that a later function check's rejection turns the staged selection execution to `rolled-back`. Its conclusion: "Replacing a contract with its invariant alone loses both mechanisms." The Astra cell made the same point with a different input: correct machine code with an empty mapping, which the manager rejected with "Correspondence mapping is empty" while recording the requirement. It also avoided a lookup that A's prototype makes: finding the execution in a manager snapshot would make concurrent applications ambiguous, so C read the execution directly from the prepared handle.

The Sol cell found a second, quieter boundary of the `all`/`firstDecided` design: J1's fallback evidence counts cases of the whole *function*, while `byParts` counts *blocks*, so a block decided by the fallback is supported only by samples of its function, which may never reach that block. The Astra cell reported the same and asked lane 1A to keep the two scopes visible when a report prints block counts.

### 4.9 Why A was merged

The coordinator merged A for two reasons (design section 13.1, diary step 7). It is the only cell that turned the hard question into a mechanism that keeps every record the manager makes today, with a test that proves it field by field in both modes, and its cost numbers are the better-founded ones: a stepwise mode no slower than today's, and a fused overhead measured with the same checks on both sides, with a profile that names its cause. B and C compared fused mode against `lowerImageValidated` while the two sides ran different checks (the chain checks selection with `rv32.mach-agrees`; `lowerImageValidated` runs `rv32.image-agrees` instead), so their +55% and +60% mix the cost of the representation with the cost of a different check.

The cost of the choice is size. The round's measure is deletion, and A starts phases 1 to 5 one thousand framework lines further from it, against 382 and 420 for the other two, with 448 exported names. The coordinator's diary asks lane 1A to take A's mechanism (the publication handle and `contractCheck`) and to review whether all of `strategy/chain.ts` is needed before the strategy operators are built in lane 2A. A's own report draws the same line: take `check/evidence.ts` whole, `relation.ts` whole, `Application` with `facts` and the step's own ports and correspondence, `Publication`, `contractCheck`, the two modes as one runner over one prepare path, `spanning`, and J1 as `byParts(firstDecided(symbolic, sampled))`; do not take making candidates through today's runner with `pending`, `contractCheck`'s copy of the runner's port restriction, its snapshot lookup, the two `WeakMap` memos in `symbolicSelection` (per-application memos are queries, phase 3), `external` as a string flag, or fused mode as built.

### 4.10 The cost gate, and its profiled cause

**A's method.** Probe `scripts/03-cost.mjs` runs every corpus project at r0 with default options and a fresh `AnalysisManager` per call. Per project, one warm-up run of every configuration also asserts that paired images are equal and every chain run is accepted; then N rounds follow, each running every configuration once in an order rotated by the round, after a forced GC. It reports medians per configuration, and over the corpus two aggregates: the ratio of the summed medians (dominated by chess-search) and the geometric mean of the per-project ratios (every project weighted alike). Run A used five rounds and wall time; run B used three rounds and recorded wall and CPU time (`process.cpuUsage`). A third, partial re-run was discarded because chess-search's `lowerImageValidated` moved from 1,583 to 4,931 ms under it: the machine's load changed mid-run.

| Pair (today → chain) | Checks on both sides | A: wall, sum / geomean | B: wall, sum / geomean | B: CPU, sum / geomean |
|---|---|---:|---:|---:|
| `lowerImageStepped` → stepwise | the same | 0.759 / 0.756 | 0.853 / 0.787 | **0.897 / 0.893** |
| `lowerImageValidated({ selection: 'symbolic' })` → fused, symbolic + end to end | the same | 1.629 / 1.422 | 1.670 / 1.370 | **1.419 / 1.254** |
| `lowerImageValidated()` → fused, default chain | not the same | 1.166 / 0.863 | 1.089 / 0.969 | 1.232 / 1.130 |
| `lowerImageValidated()` → fused + end to end | the chain runs both checks | 1.918 / 1.098 | 1.777 / 1.311 | 1.899 / 1.435 |

Source: IRWB-081-A report, section 5 (`various/03-cost-table.md`, `various/03c-cost-table-{wall,cpu}.md`; 50 projects). The summed CPU medians for the gate pair are 8,208 ms today against 11,645 ms fused.

**Stepwise passes.** It does the same work as `lowerImageStepped` and is at or below it by every measure. Under the CPU profiler on sha-chacha (8 runs each) the two total 12.81 s and 12.97 s, so the cell claims "no slower", not the 10 to 24% gain the tables show.

**Fused fails, and the profile says where.** On sha-chacha, 8 runs each, inclusive time:

| Function | fused (same checks) | `lowerImageValidated` |
|---|---:|---:|
| `prepareCross` | 2,286 ms | 1,303 ms |
| `createIRArtifact` | 1,461 ms | 813 ms |
| `makeCorrespondence` | 1,642 ms | a share of `prepareCross` |
| `verifyTransformationSteps` (the checks) | 879 ms | 875 ms |

The checks cost the same. The excess is representation: fused makes each machine stage an artifact (validated, deep-frozen, hashed) and completes its correspondence, because every step runs through today's runner as a pending application, while `lowerImageValidated` calls the step functions on plain values and builds one correspondence from the image's cover table. The fix belongs to the runner, not to `seq`: complete a step's correspondence when it is first read (only a contract's requirement reads it; `rv32.equations` and `rv32.decodes` do not), and in fused mode give the checks the stages as values, making an artifact only when a check asks for one. Both are changes to `transformation.ts`, which the spike was not allowed to edit; they are lane 2A's.

**One cost is unattributed.** The spanning end-to-end check first rebuilt its correspondence by projecting the program and the image again; the cell changed it to reuse the entity lists the first and last steps' correspondences already hold (`Application.chain`). The excess remained: on chess-search (run B, CPU) fused with the end-to-end check takes 7,400 ms against 3,645 ms without it, so `rv32.image-agrees` costs 3.75 s inside the chain, while `lowerImageValidated` runs everything including that same check in 2,501 ms. The cell's unverified guess is GC pressure from four stages and their correspondences (14,267 pairs on chess-search) held live while the emulator runs. It is lane 2A's first profiling target.

**B and C measured differently.** Both took per-project medians of wall time and applied the gate to every project:

| Cell | Rounds | Stepwise: median per-project change | Stepwise within 5% | Fused: median per-project change | Fused within 5% |
|---|---|---:|---:|---:|---:|
| B (Sol low) | 5 | +1.79% | 37 of 50 | +55.32% | 3 of 50 |
| C (Astra low) | 4 rotations | +3.77% | 27 of 50 | +60.31% | 0 of 50 |

Under that per-project reading, C's report concludes that "a gate applied to every project fails for both modes", and B's stepwise mode exceeded the budget on 13 projects. A's stepwise mode passes by its two aggregates and by the profile. The coordinator's records state the result as "fused mode failed it in all three cells", which is true; the per-project reading adds that only A's stepwise mode was shown to pass. C's three sweeps also moved (+6.39%/+64.42%, then +4.52%/+59.64%, then +3.77%/+60.31%) under varying host load, so it does not attribute its own code change between them.

### 4.11 The merge and the validation

The coordinator scored each of the five cells on its last commit against `c0-base` with the round's scoring script (`07-score-lanes.sh`): clean build and `tsc`, no new format issues, zero baseline differences, every suite passing, no oracle file touched, nothing uncommitted. No cell left a background process. A's diary records that one of its timing runs detached a node process from its task; it noted the two process ids and checked that they had exited. The coordinator cherry-picked the census (3 commits), S1 (3) and spike A (7) onto `research/r5` without conflicts.

| Check on the merged branch | Result |
|---|---|
| build, `tsc` | clean |
| typed | 248 of 248 |
| framework | 232, plus 1 todo (the phase 5 surface target) |
| workbench | 31 of 31 |
| tensor CPU | 94 of 94 |
| stdlib | 70 of 70 |
| labs | 67 of 67 |
| baselines | `no differences` |
| framework exported names | 448 (405 at `c0-base`; the prototype adds 43: evidence 13, application 8, relation 5, chain 17) |

Source: IRWB-079 diary, step 7; the per-module split of the 43 is from A's diary, step 2. The surface number moved the wrong way, as an additive spike must; reaching the target of 269 now means deleting about 180 names in phases 1 to 5.

## 5. The five corrections

Phase 0 changed five statements of the design's section 4. Each came from a prototype that tried to satisfy the statement and found an input on which it is false.

### 5.1 `firstDecided` is not monotone in the plain information order

**The claim (design 4.3):** `all` and `firstDecided` are both monotone in the order of information; replacing a check by one that decides more can change `unknown` to a decision and nothing else.

**The counterexample** (found independently by B and C; C's probe `05-information-order.mjs`):

```js
for (const proof of ['unknown', 'fails']) {
  const e = await firstDecided('same claim',
    check('proof', proof, 'proved'), check('finite cases', 'holds', 'sampled')).run({});
  console.log(proof, 'then sampled holds ->', e.verdict, e.strength);
}
// unknown then sampled holds -> holds sampled
// fails then sampled holds -> fails proved
```

The proof check improved from `unknown` to `fails`, which is upward in the information order, and the combined result moved from `holds` to `fails`, which are incomparable in that order. So the combinator is not monotone there. The behaviour is intended: a sampled `holds` is not knowledge that the claim holds, and a later proof of failure should override it. The coordinator's restatement (design 13.1) is over an order in which evidence of lower strength lies below evidence of higher strength whatever the verdicts: `unknown ⊑ x/sampled ⊑ y/proved`. In the example the result moved from `holds/sampled` to `fails/proved`, which is upward in that order.

One condition is implicit in the restatement, and this report adds it from the code rather than from a test. A check's strength is fixed by its method, so improving one check can only move it from `unknown` to a decision at that strength. If an earlier check now decides, the result is that check's evidence; it lies at or above the old result only if the earlier check is *stronger* than the one that decided before, or of equal strength and agreeing with it. That is the design's "strongest first" ordering. With two checks of equal strength that can disagree (two sampled checks over different case sets), the restated order does not make the combinator monotone either. Lane 1A should state the law with that precondition.

### 5.2 A failed conjunction takes the strength of its strongest refutation

**The claim (design 4.3):** the strength of `all` is the minimum over the parts that decided the verdict, the rule that a chain of three proofs and one sampled step is a sampled chain.

**The counterexample** (A's design note, decision 7): `all(fails/proved, fails/sampled)`. Read literally, the rule gives `fails/sampled`. But one proved counterexample refutes a conjunction whatever the other failing parts say, so the conjunction is refuted with proof: `fails/proved`. The prototype takes the minimum for `holds` and `unknown` and the maximum over the failing parts for `fails`:

```ts
const deciding = failing.length ? failing : open.length ? open : parts;
const strength = !deciding.length ? 'proved'
  : failing.length ? deciding.map(p => p.strength).reduce(strongest)
  : deciding.map(p => p.strength).reduce(weakest);
```

Both readings satisfy every law test of 0A: test 2 only checks two `holds`, and the maximum over a set is as associative, commutative and idempotent as the minimum. The difference appears only with two failing parts of different strength, which is exactly why the tests did not distinguish them. B and C both kept the literal minimum; C's diary argues only against taking the minimum over *all* parts, which would let an unrelated declared `holds` weaken a proved failure.

### 5.3 The two modes agree only when every step that runs is accepted

**The claim (design 4.6):** stepwise and fused give the same output artifact, the same composed correspondence and the same evidence.

**The counterexample** (A, `tests/tensor/chain.test.mjs`, "the law's boundary"): replace split-sum's obligation with a check that always answers `fails/proved` with reason `planted`, and run `seq(attemptStep(inlineStep), attemptStep(failing))` on `mlp`.

```text
stepwise   status accepted   artifact = optimizeTix(mlp, ['inline']).current
           steps: accepted, rejected       relation: exact (the skipped step contributes none)
fused      status rejected   evidence.reason 'planted'
```

Stepwise checks each step before making the next, so a failed attempted step is skipped and the chain continues from its input. Fused has already made every later step on the attempted step's output before any check runs, so it cannot skip; it rejects the whole run. The law holds wherever every step that runs is accepted, which is the only case the 0A law test exercises. The design must state the precondition, or fused mode must discharge an attempted step's obligations before making the next step. A's report lists the second as later work ("a fused mode that recovers stepwise when an attempted step's check fails").

### 5.4 A differential run as a bare `Check` is recorded nowhere in the manager

**The claim (design 4.5):** an obligation becomes a `Check`, `differential(spec)` returns a `Check` directly, and what the manager recorded for the paired v6 definition "is recorded by the runner from the evidence".

**The counterexample:** A's `differentialCheck` returns evidence with case counts, and the manager's snapshot has no execution for it. On the two chains this loses nothing against today, because J1's sampled fallback was a hand loop with no record. But the v6 execution is more than a record: section 4.8's probes from B and C show that it *enforces* the correspondence requirement. A bare differential returned `holds` on a binding that the contract rejected for naming the wrong artifact revision (B), and on an empty mapping (C). So "the runner records it from the evidence" would need the evidence to carry the requirement, or the runner to check it. Lane 1A must decide between two designs: the runner records every obligation's evidence itself (a new record in the manager, keyed by the application), or the certificate becomes the record and the manager keeps executions only for contracts.

### 5.5 `owed` applies only to steps declared external

**The claim (design 4.7):** `run(..., { owed })` leaves "the obligation" owed, after today's `options.pending`, which owes the whole application.

**The counterexample:** in the Tix chain, owing every step would leave `tensor.inline` and `tensor.split-sum` unchecked too, and the certificate would be `unknown` for reasons that have nothing to do with the GPU. The law test requires the first two steps to be accepted with `holds/sampled` evidence and case counts. A therefore marks a step as needing an outside resource, `step(cudaLowering, { external: 'gpu' })`, and `owed` leaves only the obligations of external steps owed, each as `unknown/declared` with reason `owed: <reason>`. A's report adds that a string flag is enough for "the GPU is absent" but that a check's input specification as data (the design's finding 3.4.5) is the general form.

## 6. What phases 1 to 5 must do

### 6.1 The phases, as phase 0 left them

```mermaid
flowchart TB
  P0["Phase 0 (merged)<br/>law tests, census, S1, spike A"] --> P1
  P1["Phase 1: evidence (F48)<br/>1A takes evidence.ts, Publication, contractCheck"] --> P2
  P1 --> P3
  P2["Phase 2: relations and seq (F49)<br/>2A: lazy correspondence, stages as values,<br/>the mode-law precondition"] --> P5
  P3["Phase 3: queries (F50)<br/>J2's keys start 3B"] --> P5
  P0 --> P4["Phase 4: library moves (F47)<br/>4A is S after J1; 4C unblocked"]
  P4 --> P5
  P5["Phase 5: deletions (F51)<br/>by the census, reviewed row by row"]
  style P0 fill:#e8f0ff
```

| Phase | Lanes | What phase 0 changed for it |
|---|---|---|
| 1, evidence | 1A framework types and runner; 1B Typed adopts (rule verifier, `Program.check`, mutants, J1's fallback); 1C Tix adopts (`unknown` for inconclusive elements and for the GPU check that cannot run, `optimizeTix` returns evidence); 1D consumers stop digging | 1A starts from `check/evidence.ts` with corrections 1 and 2 written into its laws, `Application` with `facts` and the step's own ports and correspondence, and the publication handle; it decides correction 4; `verifyTransformationSteps` should return the rejected execution |
| 2, relations and `seq` | 2A relation, `seq`, two modes, certificate; 2B Typed backend on `seq`; 2C Tix chain with T10 and T11; 2D Typed pipelines; 2E `decision` | 2A owns the fused cost fix (correspondence on first read, stages as values) and the 3.75 s spanning-check excess; it states the mode law's precondition or builds recovery; it reviews how much of `strategy/chain.ts` to keep before the strategy operators exist |
| 3, queries | 3A runtime; 3B differential caches as queries; 3C definitions by content; 3D Tix memos | the two `WeakMap`s in `symbolicSelection` are per-application memos and join 3B's scope |
| 4, library | 4A normal forms and a rewrite driver; 4B SCC; 4C error bound and `fma`; 4D solver statuses; 4E e-graph | unchanged by phase 0; round 6 had already shrunk 4A and unblocked 4C |
| 5, deletions | 5A v6 spelling; 5B bridge and registries; 5C unused surface; 5D compatibility views | 5A must also rewrite `PassLike` in `tensor/index.ts` and `applyPass` in `tools/`; 5C deletes only census rows a reviewer has checked; the target is 448 → 269 names |

The acceptance of every lane stays v7's: the baselines print `no differences`; the five suites pass file by file; `npm run check` is clean; the site builds; the lane's own `todo` tests, written first by the coordinator, flip; and two numbers are reported, the framework's exported names and the lines of `src/framework` plus both domains. The design's stop rule applies after phase 2: if those two numbers have not gone down, stop and review before phases 3 and 5.

### 6.2 The decisions still with the user

Phase 0 ran on the design's recommendations as working defaults. None is settled by the user yet; the IRWB-079 task list still has "User decisions D1–D9" open.

| # | Decision | Recommendation | What phase 0 and round 6 add |
|---|---|---|---|
| D1 | Scope: all five phases, or phases 0–2 only | all five, with a stop-and-review after phase 2 | phases 1–5 start one thousand framework lines and 43 names further from the target |
| D2 | Three strengths, or more (exhaustive against symbolic, reduced width with an argument) | three; an argument is a premise | all three cells built three strengths with no case that needed a fourth |
| D3 | The e-graph and the two-client rule | keep it in `src/typed/` until a second client | J1's hash-consed term table makes the shared piece a hashcons, not the whole e-graph |
| D4 | The error bound and the two-client rule | move it after T11 with a format parameter | T11 added `fmaBound` and `fusedSumBound`; unblocked |
| D5 | `unknown` instead of rejection in Tix's `running` rule | adopt in 1C, updating two pinned tests | spike A's Tix certificate runs under `fixed`; B and C chose `running` |
| D6 | Staged choice | leave `LaunchSelect` in `src/tensor/`; decide with T7 | — |
| D7 | The v6 contract layer | obligations become `Check`s; effects, objectives and the transaction path go to labs | the census confirms the premise; the spike shows the v6 execution enforces the correspondence requirement, so the record must survive somewhere (correction 4) |
| D8 | Rename the runtime's `Pass` and `Compiler` | `QueryDefinition`, `QueryRuntime` | — |
| D9 | When to start | 0A and 0B now, 0C on the merged base | done |

## 7. What was measured

| Quantity | Value | Source |
|---|---|---|
| Framework exported names, word match, before round 6 | 404; 58 used by both domains, 262 by neither | IRWB-079 probe 01 |
| Verdict, strength and outcome vocabularies in `src/` | 22 in 25 declarations (a lower bound) | IRWB-079 probe 03 |
| Entry points to a checked application | 9 | design §3.1 |
| `src/` size; ten largest files | 56,514 lines in 184 files; 13,807 | design §12.1 |
| Longest function bodies | `createWb` 1,082; strategy `executeSteps` 737; `select` 728 | IRWB-079 probe 04 |
| Framework exported names, by declaration | 405 at `c0-base`; 448 after the merge | law test 10; IRWB-079 diary steps 6–7 |
| Census: defining symbols not imported by either domain | 348 of 516 (`src/framework` and `src/stdlib`) | IRWB-080 report |
| Evidence tables as JSON | 67 + 40 records identical; TypeScript lines 56,514 → 52,952 | IRWB-082 report |
| Law tests flipped by each spike cell | 9 of 9, names and import paths only (A: 6 insertions, 13 deletions) | each cell's report |
| Composing the stepped backend's correspondences | 7,262 of 11,797 ms on chess-search; `coverEntries` 46 ms | IRWB-081-A diary, step 1 |
| Stepwise / `lowerImageStepped`, CPU | 0.897 sum, 0.893 geometric mean | IRWB-081-A report §5 |
| Fused / `lowerImageValidated`, same checks, CPU | 1.419 sum, 1.254 geometric mean | IRWB-081-A report §5 |
| Fused, B and C, median per-project change | +55.32% (B), +60.31% (C); different checks on the two sides | IRWB-081-B, -C reports |
| Fused excess on sha-chacha | `prepareCross` 2,286 vs 1,303 ms; `createIRArtifact` 1,461 vs 813 ms; checks 879 vs 875 ms | IRWB-081-A report §5 |
| Unattributed end-to-end cost on chess-search | 3.75 s CPU inside the chain against 2.50 s for all of `lowerImageValidated` | IRWB-081-A report §5 |
| Lines added to `src/framework/` | A 1,000; B 382; C 420 | `git diff --stat c0-base` per branch |
| Suites on the merged branch | typed 248, framework 232 + 1 todo, workbench 31, tensor CPU 94, stdlib 70, labs 67; baselines `no differences` | IRWB-079 diary, step 7 |

All timings are from one machine shared with other agents (A records a load average of 4 to 6 on 8 cores). Within one run the ratios between paired arms are the figures to read; A's discarded re-run shows absolute times moving by a factor of three.

## 8. Who did the work, and what the process showed

The design itself was written by a Claude Fable cell, read-only on the code: it ran three probes, sent two read-only search agents over the domains, and spot-checked fourteen of their table entries against the source, all of which matched (its diary, step 4). It recorded where its own first readings were wrong. A fixed-string call-site count reported `transformation(` as never called because the domains write `transformation<Module>({...})`; the same count matched `resolve(` as `solve(`; a regular expression missed `dataflow<…>(` with nested angle brackets. None of those counts entered the design. Its reread pass corrected two counts in the draft (13 string matches of `contractRejected`, not nine; five paired `defineTransformation` blocks, not seven) and restricted "a counterexample is a proof of failure" to sound comparisons. Sections 12, 13 and 13.1 and diary steps 6 and 7 are the coordinator's.

Phase 0's five cells ran in parallel worktrees: the Opus spike through the Agent tool, the four Codex cells through the round's launcher with no network access. By the coordinator's diary, the Codex cells took under two hours and the Opus spike 48 minutes of agent time. Three process notes recur across the cells' diaries:

- **The sandbox.** Every Codex cell hit `Read-only file system` on git's index lock and retried with escalation. The census, S1 and Sol cells also hit `EPERM` on spawned `node`, `git` or `esbuild` processes, and the Astra cell a refused tmux socket. The census cell's suite reported four failing files inside the sandbox that passed outside it.
- **zsh word splitting.** A, B and the coordinator each passed a file list as one unsplit word to `node --test` under zsh at least once, and reran under `bash -c` or with an array.
- **Formatting.** S1, A and B each reported the same six pre-existing `format:check` warnings in files they had not touched. A reverted Prettier's reformatting of the law test file, since that file could change only in names and import paths.

The spike was where the three configurations differed most. All three cells built the same types and passed the same nine laws, so the laws as tests did their job: they made the prototypes comparable. The cells differed on what the laws did not pin down. A treated the v6 record as something the new `Check` must preserve and built the mechanism to preserve it; B and C each found and probed the boundary of that record, and reported more precisely than A what a bare differential loses. A measured the cost with the same checks on both sides and profiled it; B and C measured per project, which exposed stepwise variance that A's aggregates hide. One of the five corrections came from B and C independently, the other four from A.

## 9. Open questions

- **Where should a check's record live?** Correction 4 leaves two designs for lane 1A: the runner records every obligation's evidence, or the certificate is the record and the manager keeps executions only for contracts. B's and C's probes show that whichever is chosen must still enforce the correspondence requirement, not only record a verdict.
- **Can fused mode be cheap?** The profile says the excess is stage artifacts and completed correspondences. Whether stages as values plus a correspondence completed on first read bring fused within 5% of `lowerImageValidated` is untested, and the spanning check's 3.75 s on chess-search has no attributed cause.
- **Is the restated monotonicity law right?** Section 5.1 argues that it needs checks ordered strictly by strength. No cell tested two checks of equal strength that disagree.
- **Is a block decided by its function's samples a block-level claim?** B and C both note that the fallback's cases may never reach the block. `byParts` counts it as a decided block.
- **Does `within ; exact` survive NaN?** The design's diary flags that the lowering compares NaN as a class and the gate treats it as inconclusive; whether that can make the composed claim false for a NaN-producing program was reasoned, not tested.
- **The census's precision.** 2,109 computed accesses and every member-name row are unresolved. A receiver-aware pass would make it deletion-grade.

## Related notes

- [[PROJECT REPORT - IR Workbench - Round 6 - Exact Selection Checking, the Meaning Check's Cost, Split-K and FMA Contraction - A Technical Deep Dive]] (report 16: J1, J2, T10 and T11, whose results the design's section 7.5 records, and the first summary of this design)
- [[PROJECT REPORT - IR Workbench - Round 5 - Incremental Checking, a Checked Backend, Equality Saturation and a Derived Error Bound - A Technical Deep Dive]] (report 15: the backend steps, the query runtime on the checking path, and the concepts its cells asked for)
- [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]] (report 14: the runner, derivations, the baselines and the acceptance this round reuses)
- [[PROJECT REPORT - IR Workbench - What Forty Implementations Say About the Framework - R3 Synthesis - A Technical Deep Dive]] (report 12: the earlier framework synthesis)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):
- **IRWB-079:** the design (`ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, sections 12, 13 and 13.1 the coordinator's), its diary (steps 1–5 the design agent's, 6–7 the coordinator's) and probes 01–04 in `scripts/`;
- **the law tests:** `tests/framework/c0-laws.test.mjs`;
- **the merged cells:** IRWB-080 (census), IRWB-082 (JSON tables), IRWB-081-A (spike), each with a design note, diary, report and scripts in `ttmp/2026/11/28/`;
- **the spike's code:** `src/framework/check/`, `src/framework/relation.ts`, `src/framework/strategy/chain.ts`, `src/typed/backend/chain.ts`, `src/tensor/chain.ts`, and its tests `tests/typed/backend-chain.test.mjs` and `tests/tensor/chain.test.mjs`;
- **the unmerged spike cells:** branches `c0-spike-sl/irwb-081-b` and `c0-spike-al/irwb-081-c`, with worktrees under `.claude/worktrees/`;
- **BACKLOG.md:** F48 (phase 0 done), F47 and F49 to F51 for the later phases.
