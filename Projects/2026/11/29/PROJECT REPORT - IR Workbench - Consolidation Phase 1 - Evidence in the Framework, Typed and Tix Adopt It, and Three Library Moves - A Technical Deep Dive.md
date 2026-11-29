---
title: "Consolidation phase 1: evidence in the framework, Typed and Tix adopt it, and three library moves"
aliases:
  - IR Workbench, report 18
  - IR Workbench consolidation phase 1 (IRWB-083 to IRWB-092)
tags: [project, compiler, ir, translation-validation, framework-design, agents]
type: project
status: active
created: 2026-11-29
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-083
tickets: [IRWB-083, IRWB-084, IRWB-085-A, IRWB-085-B, IRWB-086-A, IRWB-086-B, IRWB-087-A, IRWB-087-B, IRWB-089-A, IRWB-089-B, IRWB-090-A, IRWB-090-B, IRWB-091, IRWB-092-A, IRWB-092-B, IRWB-093]
branch: research/r5
guide_revision: e85d23b
base_revision: 8bf72fc
wave_bases: [8bf72fc, 88c1a88, 00b1f9b]
source_revision: 372b805
bookkeeping_revision: 5d0b369
---

# Consolidation phase 1: evidence in the framework, Typed and Tix adopt it, and three library moves

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate. The framework publishes the candidate only after a check has established that the candidate means what its input meant, and it records how each entity of the input became entities of the output. Two compilers run on the framework and serve as its test cases: **Typed**, a small scalar language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]], ended with phase 0 of the consolidation round merged: law tests, an import census, and a prototype of the core's evidence types that lived beside the framework without the framework using it. This report covers phase 1, ticket IRWB-083 and the cells IRWB-084 to IRWB-092, as merged on the branch `research/r5`. The phase's intern guide was written against `e85d23b`. The cells started from three bases, one per wave: `c1-base` (`8bf72fc`), `c1w2-base` (`88c1a88`) and `c1w3-base` (`00b1f9b`). The last merged cell commit is `372b805`, and the coordinator's bookkeeping is `5d0b369`, 41 commits after `c1-base`.

The phase had one goal: **evidence as a value the framework owns**, so that every check says what it established and how strongly, and every application of a transformation says how it ended without throwing. Section 1 explains why that was missing and defines the vocabulary. Section 2 is the framework lane, 1A. Section 3 is the three library moves that ran beside it, and the fourth that was deferred. Sections 4 to 7 are the adoption lanes: Typed (1B), Tix (1C), the query runtime (3A) and the consumers (1D). Section 8 explains how the phase was run. Section 9 explains why the two numbers the round measures itself by got worse, and what is planned to make them better. Section 10 collects the framework gaps the cells reported, and sections 11 and 12 list the measurements and the open questions.

> [!summary]
> - **The framework now owns evidence.** Every obligation of every application records an `Evidence` (a three-valued verdict, a strength, a method, premises and counts), and the runner returns an `Outcome` with one of five statuses. `runTransformation` is one line, `orThrow` over the new runner, so every existing caller sees the same error as before: identical in type, code, message, evidence and cause on all 16 non-accepted cases compared against the base build.
> - **The laws phase 0 corrected are stated and tested.** `all` takes the strongest failing part's strength on a failure. `firstDecided` is monotone in a graded order (lower strength below higher, whatever the verdict) under a stated precondition, checked by enumerating every list of up to three checks; a weakest-first list and two disagreeing sampled checks are kept as counterexamples.
> - **Typed and Tix speak it, and so do the consumers.** Typed's five rule strengths map onto three, with the width argument as a premise; the merged cell proved parity on 100 selection results and 286 tally results against a saved base build. Tix's running rule now answers `unknown` where it rejected (decision D5), and no consumer outside the framework matches a `PassError` code as a string any more.
> - **The surface went the wrong way, as planned, and a cleanup follows.** Exported framework names rose from 448 to 459, all from 1A, and the lines of the framework and both domains from 42,244 to 43,202. Phase 1 adds and adopts; deletion was planned for phase 5. A census on the merged branch found 91 of 457 framework symbols with no user at all, and IRWB-093 deletes, before phase 2, the half of phase 5 that nothing still has to replace.

## 1. Where phase 1 started

### 1.1 What a check could not say

Every check in the framework answered the same record:

```ts
// src/framework/contracts/types.ts, at e85d23b
interface CheckResult { readonly ok: boolean; readonly reason?: string; readonly evidence?: unknown }
```

The intern guide (IRWB-083, section 2.1) traces one application to show what that loses. Tix's `split-sum` on the corpus program `mlp` is a same-IR transformation with one obligation, `tixMeaning`, the Tix meaning gate. The runner (`runTransformation`, a generator of steps driven synchronously or asynchronously) goes through `needs`, `requires`, `eligible`, `prepare`, `writes`, `ensures`, `preserves` and then publishes. The obligation is a *differential check*: it generates cases, runs the origin and the candidate on each, and compares. Its tally has this shape (the guide's numbers are illustrative; the fields are the code's):

```ts
{ method: 'sampled', invariant: 'tensor.meaning.tolerance', seed: 20, total: 24,
  agree: 24, disagree: 0, inconclusive: 0, status: 'agree', counterexamples: [] }
```

`status` already had three values, and the `CheckResult` around it collapsed them to two: `ok: evidence.status === 'agree'` (`differential.ts:117-126` at `e85d23b`). A check that could not decide and a check that found a counterexample both said `ok: false`. The third value survived only inside an untyped `evidence` field, which each consumer had to know to open. Nothing recorded whether a `holds` was a proof or forty samples, nothing combined two checks, and a rejection was an exception, `PassError('contractRejected')`, after which three consumers searched the analysis manager's records to find out why.

An `ensures` obligation also had three forms, and the runner treated them differently (guide 2.2):

| Form | What it is | What the analysis manager recorded |
|---|---|---|
| a function check (`EnsuresCheck`) | a function returning `CheckResult`; Tix's `tixMeaning` and Typed's `rv32.equations` are of this form | nothing |
| a differential | reached only through the other two forms: a function check that calls `runDifferential`, or a v6 contract wrapping it as an invariant | whatever the wrapping form recorded |
| a v6 contract (`TransformationDefinition`) | verified by the manager's `verifyTransformationSteps` | an *execution*: its checks with an `Assurance` each, and the correspondence requirement it verified; committed at the runner's one publication point |

So a function obligation's result was recorded nowhere, and a contract's was recorded in a vocabulary (`Assurance`: `declared | checked | checked-sampled | checked-exact | transferred | proof`) that the rest of the system did not share.

### 1.2 The vocabulary phase 1 builds on

Phase 0's spike (IRWB-081-A) had built the types in `src/framework/check/evidence.ts` and tested them on two chains. Phase 1 made them the framework's own. The terms below are used throughout the report.

- **Verdict.** `type Verdict = 'holds' | 'fails' | 'unknown'`. `unknown` means the check did not decide: every case hit a step limit, a bound was infinite, a GPU was unreachable, an obligation was left owed. The logic is Kleene's strong three-valued logic (*Introduction to Metamathematics*, 1952, §64): `fails` absorbs in a conjunction, `holds ∧ x = x`, and `unknown ∧ unknown = unknown`.
- **Strength.** `type Strength = 'proved' | 'sampled' | 'declared'`, totally ordered. `proved` means the claim holds on every input in its stated domain; a decision procedure, an exhaustive enumeration and a translation validator give it, the last for the one input and output pair it checked (Pnueli, Siegel and Singerman, TACAS 1998; Necula, PLDI 2000). `sampled` means the claim held on every decided generated case. `declared` means nobody checked. A method not known to be exact never counts as proved (BACKLOG F34), which `strengthOfMethod` encodes by defaulting to `sampled`.
- **Evidence.** One record per check: `claim`, `verdict`, `strength`, `method`, `premises` (the facts the verdict rests on), optional `counts` (the decided share, `{ unit, holds, fails, unknown }`), `witness` (a counterexample), `parts` (what it was combined from), `reason`, and `detail` (the producing check's own record, unchanged).
- **Check.** `interface Check<Ctx> { id; version; run(ctx): Evidence | Promise<Evidence> }`.
- **The three combinators.** `all(claim, ...parts)` is the conjunction of claims that must all hold (a transformation's obligations, a chain's steps). `firstDecided(id, ...checks)` runs checks *of one claim* in order and keeps the first that decides. `byParts(id, parts, check, unit)` checks one claim per part (a block, a function) and conjoins them, with the decided share as `counts`.
- **Outcome.** The value an application returns instead of throwing, with five statuses: `accepted`, `unchanged`, `ineligible`, `rejected`, `undecided`. A thrown error then means a fault: a bug, a bad parameter, a stale store head.

The spike had built an `Outcome` only for chains (`strategy/chain.ts`). The single application, which every domain uses, had none. That was lane 1A's work.

### 1.3 Lanes, cells and waves

The round's process has a few terms of its own (IRWB-079 design, section 7.1). A **lane** is one task with its own brief and its own set of files. A **cell** is one agent configuration (a model, a harness, an effort level) working on a lane in its own git worktree; a lane may have several cells, and the **coordinator** (the Claude session running the round) merges one. A **wave** is a set of lanes launched together from one base commit. Every lane follows the same three moves, in order, so that the baselines stay byte-identical: **add** the new form beside the old, **adopt** it in each domain with one disjoint file set per lane, and **delete** the old form once no caller is left. Phase 1 adds and adopts; deletion belongs to phase 5.

The **baselines** are the round's regression oracle: `ttmp/2026/11/27/IRWB-039--*/scripts/02-baselines.mjs check` compares RV32 image hashes, instruction counts, edit records per pass, CUDA source hashes and `optimizeTix` revisions for the corpus against a recorded file, and must print `no differences`. They record no evidence, so changing the shape of evidence cannot move them; every lane still ran them. Each lane also reported two numbers: the exported names of `src/framework` (the diagnostic in `tests/framework/c0-laws.test.mjs`) and the lines of `src/framework` + `src/typed` + `src/tensor`.

Phase 1 had nine lanes, eight merged:

| Lane | Ticket | Wave | Cells (merged in bold) | What it delivered |
|---|---|---|---|---|
| 1A | IRWB-084 | 1 | **Opus** | evidence in the runner; `Outcome`; the publication handle |
| 4A′ | IRWB-085-A, -B | 1 | **GLM 5.3 high**, DeepSeek Flash xhigh | a children-first rewrite driver in `stdlib/term`; Tix's four rewrite loops on it |
| 4B | IRWB-086-A, -B | 1 | GLM 5.3 high, **DeepSeek Flash xhigh** | Tarjan SCC in `stdlib/graph`; one call graph in Typed |
| 4C | IRWB-087-A, -B | 1 | GLM 5.3 high, **DeepSeek Flash xhigh** | the running error bound in `stdlib/num`, over a format parameter |
| 4D | — | — | — | deferred (section 3.5) |
| 1B | IRWB-089-A, -B | 2 | **Opus**, Codex Sol medium | Typed's checks answer `Evidence` |
| 1C | IRWB-090-A, -B | 2 | **GLM 5.3 high**, DeepSeek Flash xhigh | Tix's checks answer `Evidence`, with D5 |
| 3A | IRWB-091 | 2 | **Codex Astra medium** | query bodies as steps; the runtime's phases; renames |
| 1D | IRWB-092-A, -B | 3 | Codex Terra low, **GLM 5.3 high** | consumers read `Outcome` |

"GLM 5.3 high" is a Pi cell running GLM 5.3 at high effort; "DeepSeek Flash xhigh" a Pi cell running DeepSeek Flash at extra-high effort; Sol, Astra and Terra are Codex configurations. The suffixes `-A` and `-B` on a ticket name are the two cells of one lane, and each cell's diff in `src/` below is from `git diff --shortstat` against its wave's base.

```mermaid
flowchart LR
  subgraph W1["Wave 1, from c1-base 8bf72fc"]
    A1["1A evidence in the framework<br/>check/, differential.ts, transformation.ts"]
    A4["4A′ rewrite driver<br/>stdlib/term, tensor/passes.ts, split-k.ts"]
    B4["4B SCC and one call graph<br/>stdlib/graph, typed/parts.ts, mutate.ts …"]
    C4["4C error bound<br/>stdlib/num, tensor/error-bound.ts"]
  end
  subgraph W2["Wave 2, from c1w2-base 88c1a88"]
    B1["1B Typed adopts"]
    C1["1C Tix adopts, D5"]
    R3["3A runtime: steps bodies, phases, renames"]
  end
  subgraph W3["Wave 3, from c1w3-base 00b1f9b"]
    D1["1D consumers read Outcome"]
  end
  A1 --> B1
  A1 --> C1
  B4 -- "typed/mutate.ts" --> B1
  A4 -- "tensor/passes.ts" --> C1
  A1 -- "runner types" --> R3
  B1 --> D1
  C1 --> D1
  style A1 fill:#e8f0ff
```

The labelled arrows are file dependencies, not concept dependencies: 1B edits `typed/mutate.ts` after 4B did, and 1C may edit `tensor/passes.ts` after 4A′. Section 8.1 explains why the waves were drawn that way.

## 2. Lane 1A: evidence in the framework

One Opus cell (IRWB-084) did the lane, from `c1-base`. The design gives 1A to the winner of phase 0's spike, and the prototype it builds on was merged, so a second architecture would have had nothing to build from (coordinator's diary, step 1). The cell wrote a design note before any code (`design-doc/01-design-note-evidence-in-the-framework.md`), kept a six-step diary, and wrote three probes. Its change to `src/` is +581/−214 lines in eight files, in six commits.

### 2.1 The laws, corrected and tested

Phase 0 found two of the design's laws wrong (IRWB-079 design 13.1, corrections 1 and 2), and report 17 added a precondition to one of them (its section 5.1). Lane 1A had to state the corrected laws in the code and test them.

**`all` and the strength of a failure.** The verdict of `all` is Kleene conjunction. Its strength depends on which verdict was reached:

| Verdict of `all` | Strength | Why |
|---|---|---|
| `holds` | the weakest over all parts | a chain of three proofs and one sampled step is a sampled chain |
| `unknown` | the weakest over the `unknown` parts | the undecided part limits what is known |
| `fails` | the **strongest** over the `fails` parts | one proved counterexample refutes a conjunction, whatever the other failing parts say |

The design had said "the minimum" for all three rows. The spike's code already implemented the table, but phase 0's law test checked only the first row. The new test, `tests/framework/c1-evidence.test.mjs`, enumerates every pair of the nine (verdict, strength) combinations and checks all three rows, then two three-part cases:

```js
// all(fails/sampled, unknown/proved, fails/proved)    -> fails/proved
// all(unknown/proved, holds/declared, unknown/sampled) -> unknown/sampled
```

The second line shows the `unknown` row: the `holds/declared` part does not weaken the result, because it did not decide the verdict.

**`firstDecided` and monotonicity.** The design claimed that `firstDecided` is monotone in the plain information order, in which `unknown` lies below both decisions and the two decisions are incomparable: improving a check could change `unknown` to a decision and nothing else. Phase 0's B and C cells found the counterexample independently. The test keeps it:

```text
checks, in order:          a proof check (proved)        a sample check (sampled)
before: the proof is undecided   -> unknown                    holds          => result holds/sampled
after:  the proof finds a failure -> fails                     holds          => result fails/proved
```

The proof check moved up the information order, from `unknown` to `fails`, and the combined result moved from `holds` to `fails`, which are incomparable. So the combinator is not monotone in that order. The behaviour is intended: a sampled `holds` is not knowledge that the claim holds, and a later proof of failure should override it. Design 13.1 restated the law over a **graded order**, which 1A wrote into `firstDecided`'s doc comment in exactly this form:

```text
e ⊑ e'  iff  e is unknown,
             or both decide and strength(e) < strength(e'),
             or both decide with the same verdict and the same strength

so  unknown  ⊑  x/sampled  ⊑  y/proved      for any verdicts x and y
```

```mermaid
flowchart BT
  U["unknown (any strength)"] --> HS["holds/sampled"]
  U --> FS["fails/sampled"]
  HS --> HP["holds/proved"]
  HS --> FP["fails/proved"]
  FS --> HP
  FS --> FP
```

The diagram omits `declared`, which sits between `unknown` and `sampled` the same way. In the example, the result moved from `holds/sampled` to `fails/proved`, which is upward in this order.

The graded order alone is not enough. Report 17 argued that the law also needs the checks to be ordered by strength and the checks of equal strength to agree, and 1A made that the stated precondition: *each check decides at one strength only, the checks are listed in non-increasing strength, and two checks of equal strength never decide differently.* The proof sketch in the doc comment is short. Improving a check of fixed strength can only turn its `unknown` into a decision, so the first deciding index can only move earlier. It moves to a check of greater strength, which lies strictly above the old result, or to one of equal strength, which by the precondition gives the same verdict, so the result is equal.

The test checks the law by enumeration. A check is described by three things: its strength, the verdict it reaches when it decides, and whether it decides. For every list of one, two or three checks with non-increasing strengths, every assignment of verdicts that agrees at equal strength, every set of deciding checks, and every superset of that set (an improvement only decides more), it asserts that the old result lies below the new one in the graded order. The test requires more than 100 such improvements to have been checked. It also keeps the two cases that show the precondition is needed:

```js
// weakest first: a sampled check that will fail, then a proved check that holds.
// Improving the sampled check hides the proof: holds/proved  ->  fails/sampled, which is downward.
// two sampled checks over different case sets: holds, then fails.
// Improving the first changes fails/sampled to holds/sampled: equal strength, different verdict.
```

Report 17 listed as an open question that no cell had tested two checks of equal strength that disagree. This test answers it: they break the law, and the law's statement excludes them. The precondition is documented, not asserted at run time (decision 1A-7): no client needs the assertion yet, and asserting it would add a declared strength to `Check`, an interface three modules import.

### 2.2 The differential's evidence

The differential's tally became an `Evidence` that keeps every field it had:

```ts
// src/framework/contracts/differential.ts
interface DifferentialEvidence extends Evidence {
  readonly method: 'sampled'; readonly invariant: string; readonly seed: number; readonly total: number;
  readonly agree: number; readonly disagree: number; readonly inconclusive: number;
  readonly status: 'agree' | 'disagree' | 'inconclusive';
  readonly counterexamples: readonly { readonly case: unknown; readonly reason: string }[];
}
```

`tally` now also fills `claim` (the spec's id), `verdict` (from `status`), `strength: 'sampled'`, `premises: []`, `counts` (`{ unit: 'case', holds: agree, fails: disagree, unknown: inconclusive }`), `witness` (the first counterexample, when there is one) and `reason`, whose texts are moved byte for byte from the old `result`, because a tool (`tools/mutation-score.mjs`) matched them. The invariant's `CheckResult` is now built by `toCheckResult(tally)`, so `ok` is `verdict === 'holds'` by construction, and the result carries the verdict:

```ts
// src/framework/contracts/types.ts
interface CheckResult { readonly ok: boolean; readonly verdict?: Verdict; readonly reason?: string; readonly evidence?: unknown }
// src/framework/check/evidence.ts
function toCheckResult(e: Evidence): CheckResult;  // { ok: verdict === 'holds', verdict, reason, evidence: detail ?? e }
function verdictOf(r: CheckResult): Verdict;       // r.verdict, else today's inference from ok and the tally
```

A domain's hand-written `CheckResult` without a verdict stays valid; `verdictOf` reads it as before. The guide had proposed the name `checkResult`; the cell found a module-local helper of that name in `analysis-manager.ts:214` and named the public function `toCheckResult`, since the round is removing duplicate names, not adding them.

The strength of a differential's `fails` stays `sampled` (decision 1A-4). The design argues that a counterexample under a sound comparison is a proof of failure, but deciding which comparisons are sound needs a field on the differential's spec, and phase 1 left that to a later lane (section 10).

### 2.3 Evidence for every obligation

Correction 4 of design 13.1 says that a differential run as a bare `Check` is recorded nowhere in the analysis manager, and neither, before phase 1, was a function obligation. The guide offered two places for the record: (a) a new record in the manager, keyed by the application, or (b) the application's own result. 1A took (b). It stays inside 1A's files, while (a) needs `analysis-manager.ts`, which phase 3 restructures; it loses nothing, since the manager recorded nothing for function obligations; and v6 contracts stay contracts, so the correspondence requirement that their execution *enforces* (report 17, section 5.4) is still enforced.

Two fields carry it:

```ts
// src/framework/passes/transformation.ts
interface ObligationEvidence {
  readonly phase: 'requires' | 'ensures';
  readonly id: string;
  readonly evidence: unknown;        // the obligation's own record, as before IRWB-084
  readonly status?: 'pending';       // present when the obligation was not run
  readonly check: Evidence;          // IRWB-084: an owed one is unknown, 'owed: <reason>'
}
interface TransformationResult<S, Out = S> extends PassResult<S, Out> {
  // ...
  readonly evidence: Evidence;       // all() over the ensures and the preservation claims that ran
}
```

Three rules decide what goes into `result.evidence`:

- **With no obligation, the evidence is `declared`**, `declared(t.id, 'holds', 'no obligation: the producer declares it')`, not `all()` of no parts, whose unit is `holds/proved` and would claim a proof nobody made.
- **A `requires` check is recorded but is not a part.** It is a condition of applicability on the input, not a claim about the candidate. Including it would make every application with a hand-written `requires` check `sampled` at best, by F34's default.
- **Preservation claims are parts.** A claim `preserves:<analysis>` that was recomputed and compared is `proved` with method `recompute` (equal canonical values decide the claim for this pair, decision 1A-5); a transferred one takes the strength `strengthOfMethod` gives its transfer's method. A claim skipped because its fact is absent contributes nothing.

Every `Outcome` also carries `obligations`, the refusing obligation included, so a rejection is recorded too. Before phase 1, a rejected function check was recorded nowhere.

### 2.4 `Outcome`, with `runTransformation` as a wrapper

The brief's decision point was how to return an `Outcome` without duplicating the runner. A second generator beside the throwing one would have copied about 280 lines of lifecycle (design note 2.4). 1A made the outcome-returning generator *the* runner, and the old entry point a wrapper:

```ts
// src/framework/passes/transformation.ts
export function* runApplication(t, before, options): Steps<Outcome<…>> { /* the lifecycle */ }
export function* runTransformation(t, before, options) {
  return orThrow(yield* runApplication(t as Transformation<S, N, P>, before, options));
}
export function applyOutcome(t, before, options)     { return driveAsync(runApplication(t, before, options)); }
export function applyOutcomeSync(t, before, options) { return driveSync(runApplication(t, before, options), `Pass ${t.id}`); }
```

The type, as merged in `src/framework/passes/outcome.ts`:

```ts
interface Recorded { readonly evidence: Evidence; readonly obligations: readonly ObligationEvidence[] }
export type Outcome<S, Out = S> =
  | (Recorded & { readonly status: 'accepted' | 'unchanged'; readonly result: TransformationResult<S, Out> })
  | (Recorded & { readonly status: 'ineligible'; readonly reason: string; readonly error: PassError })
  | (Recorded & { readonly status: 'rejected' | 'undecided'; readonly candidate: Artifact<Out>; readonly error: PassError })
  | (Recorded & { readonly status: 'undecided'; readonly candidate: Artifact<Out>; readonly result: TransformationResult<S, Out> });

export function orThrow<S, Out = S>(o: Outcome<S, Out>): TransformationResult<S, Out> {
  if ('result' in o) return o.result;
  throw o.error;
}
```

`undecided` appears twice. An application run with `options.pending` makes the candidate, runs no `ensures` and publishes nothing; it is `undecided` *with a result*, because today's callers of the pending path receive one. Any other `undecided` is a refusal and carries the error. The cell first wrote one member with status `'rejected' | 'undecided'` and an optional `result`, and `tsc` refused the returned objects: a union-typed `status` field does not distribute over the union's members. The two-member form is what compiles.

Each non-accepted outcome carries the exact `PassError` today's runner throws, with its code, message, `evidence` and `cause`, because callers read all four (`tensor/cuda-contract.ts` read `thrown.cause`; tests match messages). The mapping from the old exits:

| Exit in the runner | Outcome | Evidence |
|---|---|---|
| a `requires` check or `eligible` refuses (`'illegal'`) | `ineligible` | `declared(t.id, 'unknown', reason)` |
| no operations, or the same revision | `unchanged` | `declared(t.id, 'holds', 'unchanged')` |
| `options.pending` | `undecided`, with `result` | `all` over the owed ensures, each `unknown/declared`, reason `owed: <reason>` |
| a contract rejected | `rejected` if its evidence `fails`, `undecided` if `unknown` | the contract's evidence |
| a function check answers `ok: false` | `rejected` if its verdict is `fails`, `undecided` if `unknown` | `fromCheckResult` of its result |
| a false preservation claim (`'preserveViolated'`) | `rejected` | `preserves:<id>`, `fails`, `proved`, method `recompute` |
| `undeclaredWrite`, `badResult`, a store refusal, a contract fault before verification began | thrown, as before | — |

An all-inconclusive differential is therefore `undecided` as a value, and `orThrow` still throws `contractRejected` for it, as before. Changing what callers *do* with `undecided` was 1C's and 1D's work.

Keeping the cleanup identical took care. A synchronous driver abandons a run at an asynchronous step by calling `return()` on the generator, which runs no `catch`, so the runner's rollback lives in a `finally`. Each non-accepted outcome is returned from inside the same `try`, after setting the same rollback reason the `catch` sets for a throw (`Pass <id> rejected: <message>`), so the `finally` rolls back the publication with the same text and invalidates the preservation analyses exactly when the old throw would have.

`strategy/chain.ts` (phase 2's file) calls `runTransformation` with `pending` and catches `PassError('illegal')`. Because `runTransformation` still throws, that code runs unchanged. The chain keeps its own `Outcome` type for one phase; the doc comments of both types say so, and no barrel exports both.

### 2.5 The publication handle

Phase 0's spike showed that a v6 contract can be one `Check` beside a function check without losing the manager's records, by putting a **publication handle** in the check's context: a contract check verifies the contract with its commit deferred and gives the prepared execution to the handle, and the runner commits the handle at its one publication point or rolls it back on any other exit. The spike built this for chains. 1A made the runner itself work that way.

After `prepare`, the runner builds one `Application`, the value every obligation is checked on:

```ts
const app: Application<any, any> = {
  step: t.id, before, candidate: after,
  origin: (inputs.origin as Artifact | undefined) ?? before,
  relation: relationOf(t.relation, cross ? cross.to.ir.id : same!.ir.id),
  spelling: t.relation, correspondence, params, inputs, facts,
  ...(options.manager ? { manager } : {}),
  cross: !!cross,
  ports: () => cross?.bind?.({ before, candidate: after, relation: t.relation, params, inputs })
               ?? { inputs: { input: before, ...inputs }, outputs: { output: after } },
  publication: new Publication(),
};
```

Each `ensures` then runs through one of two shared step functions in `check/application.ts`, which the spike's `Check` constructors are now made of too:

- `functionSteps(e, app)` calls the `EnsuresCheck` with today's context and returns its raw `CheckResult` together with its `Evidence`.
- `contractSteps(def, app)` restricts the contract's ports to their declared entities (one copy of that code, where there were two: the runner's and the spike's `contractCheck`), calls `verifyTransformationSteps` with `deferCommit: true`, hands the prepared execution to `app.publication.hold(...)`, and returns `{ evidence, prepared?, error? }`.

```mermaid
sequenceDiagram
  participant C as caller
  participant R as runApplication
  participant A as Application + Publication
  participant M as analysis manager
  participant S as IR store
  C->>R: t, before, options
  R->>R: needs, requires, eligible, prepare (candidate, correspondence)
  R->>A: build the Application (fresh Publication)
  loop each ensures
    alt a v6 contract
      R->>M: contractSteps: verifyTransformationSteps(deferCommit, invocationId)
      M-->>A: prepared execution held
    else a function check
      R->>R: functionSteps: CheckResult and Evidence
    end
  end
  R->>M: preserves (transfer, or recompute and compare)
  alt every obligation holds
    R->>S: publishAccepted(..., app.publication)  (commits the held executions)
    R-->>C: { status: 'accepted', result, evidence, obligations }
  else an obligation fails or is unknown
    R->>A: finally: publication.rollback(reason)
    R-->>C: { status: 'rejected' | 'undecided', candidate, evidence, obligations, error }
  end
```

`publishAccepted` (`define-pass.ts`) now takes any `Held`, `{ commit(); rollback(reason?) }`, instead of a `PreparedTransformation`; a `PreparedTransformation` still fits, so the chain's fake one in `strategy/chain.ts` keeps working until phase 2 removes it.

**The one record that changed.** To tell a rejected contract (`fails`) from an undecided one (an all-inconclusive differential inside it, `unknown`), the runner must read the rejected execution's checks. `verifyTransformationSteps` does not return the execution it rejected; it throws. So contract executions now carry an `invocationId` (`check:<contract id>:<n>`), and `contractSteps` finds the rejected execution in `manager.snapshot()` by that id. Two choices kept the change small. The id is numbered per manager (a `WeakMap` from manager to counter), not by a module-global counter as in the spike, because `tests/framework/one-runner.test.mjs:266` deep-compares the executions of two runs on fresh managers, and a global counter would make them differ. And the snapshot, a deep copy of every record, is taken only on a rejection. The concept missing is `verifyTransformationSteps` returning the execution it rejected (decision 1A-6); that edits `analysis-manager.ts`, so it was left to lane 3B.

### 2.6 What 1A measured

The cell measured its claims against a build of the base commit rather than against itself, because inside the lane `applyTransformation` goes through `orThrow`, and comparing the two would be circular.

| Claim | Measurement | Source |
|---|---|---|
| errors are unchanged | probe 02: the thrown error's type, code, message, `evidence` and `cause` on the 8 non-accepted cases of the new test, under both drivers, base build against lane: equal in all 16 | `scripts/02-error-shapes.mjs`, `02b-compare-error-shapes.out.txt` |
| records change only by addition | the same probe's manager snapshots differ in 24 lines, every one a tally field added inside a check's `evidence` (`claim`, `counts`, `premises`, `reason`, `strength`, `verdict`), in the one case with a differential inside a contract | the same |
| fact ids are unchanged | probe 01: heads, fact ids (`fact-2e02712e…`, `fact-10a58aad…`) and analysis ids equal before and after, on four Typed projects after `O2` and the labs expression contract (the only property in `src/`) | `scripts/01-manager-records.{base,lane}.out.txt` |
| no measurable cost | probe 03: Tix `inline` on `attention`, alternating base and lane builds, 6 rounds of 2,000 applications: median 1.949 ms (base) against 1.956 ms (lane), +0.4%; the rounds ranged from 1.6 to 5.6 ms at load average 17 | `scripts/03-runner-cost.out.txt` |
| the baselines | `no differences` | `scripts/00-baseline-final.out.txt` |
| the suites | typed 248, framework 239, workbench 31, stdlib 70, tensor 94 (no GPU files), labs 67, all passing | `scripts/04-suites.out.txt` |

One existing test changed: `tests/framework/cross-transformation.test.mjs` pinned the exact shape of a result. Its key list gained `evidence` (`:148`), and two literal `obligations` lists gained each entry's `check` (`:217`, `:276`). The updated assertions state the new fields in full and keep every old field, so they are stronger, not weaker; the coordinator reviewed them as an extension.

The surface grew by the eleven names the lane added: `toCheckResult`, `verdictOf`, `functionSteps`, `contractSteps`, `ContractRun`, `Held`, `Outcome`, `orThrow`, `runApplication`, `applyOutcome`, `applyOutcomeSync`. That is 448 to 459. Section 9 returns to this number.

## 3. The library lanes

### 3.1 What moves into the library, and the one shared file

The design divides general code from domain code by one question: *could the function be handed to another compiler project as a file with its tests?* If so, it belongs in `src/stdlib/`: a pure, synchronous function of plain data, read through a small shape interface (`Signature<T>`, `Digraph`), named in the literature, knowing no artifact, revision, record or cache. The library's admission rule asks for a named algorithm or law, two clients and an executable test (`src/stdlib/index.ts:4-5`). Phase 4's lanes move such code out of the domains. Three of them ran in phase 1's first wave because their files are disjoint from 1A's and from each other's, except for one.

That one is `src/stdlib/index.ts`, the library's *barrel*: the index module that re-exports every library module, and from which the library's tests import. Every library lane that adds a module wants an export line in it and a line in its "What exists now" comment. The guide's finding 1 marked this as blocking, and the coordinator adopted the guide's merge rule before the briefs went out: each lane adds its lines only in its own directory's block (term, graph, num), its new test file imports the module path directly (`dist/stdlib/term/rewrite.js`, not the barrel), and the coordinator resolves the barrel at merge. The rule was in every wave 1 brief. At the merge, wave 1's four lanes were cherry-picked in the order 1A, 4A′, 4C, 4B with no conflict: the barrel took each lane's lines in its own block (coordinator's diary, step 3). The 4B DeepSeek cell had written a ninth test that imported the barrel and removed it under the rule, noting in its diary that the removed test would have been the only automated check of its barrel line, and that such a check belongs in a barrel-level test such as `tests/stdlib/layering.test.mjs`.

Each library lane had two cells, GLM 5.3 high and DeepSeek Flash xhigh, and the coordinator picked one by review, as in v7's phase 2.

### 3.2 4A′: a rewrite driver in `stdlib/term`

**The problem.** `src/stdlib/term/terms.ts` could rewrite one node: read a term through a `Signature`, find the first matching rule of a table (`firstMatch`), and build a template's replacement (`instantiate`). It had no driver that rewrites *everywhere in a term*, so Tix wrote that loop four times, each as a callback to its own tree map `mapExpr`:

| Copy | Where (at `e85d23b`) | Rules | Right-hand side |
|---|---|---|---|
| `rewriteWith` (split-sum) | `src/tensor/passes.ts:104-111` | one, with a guard | a function |
| `inline`'s substitution | `:176-182` | one per producer, no guard | a function |
| `contractExpr` | `:310-317` | three | a template or a function |
| `split` (split-k, split-max) | `src/tensor/split-k.ts:106-131` | one, with a guard; counts sites, detects nested splits | a function |

The design's original 4A, moving polynomial normal forms out of Typed, had already been done by round 6's J1 (`src/stdlib/term/poly.ts`, with two clients). What remained was the driver, exporting Tix's term signature `exprSig`, and exporting `poly.ts` from the barrel, which nobody had done (guide finding 9). The lane is called 4A′ because it is what remained of 4A.

**The theory.** Rewriting with a strategy separates *which rule* from *where and how often* (Visser, Benaissa and Tolmach, ICFP 1998). The four loops implement one strategy, Stratego's `bottomup(try(s))` with `s` = "the first rule of the table that matches here": children are rewritten before their parent, the table is tried once per node, and a rewrite's output is not revisited. That is not `innermost`, which rewrites a result again until no rule applies. The difference matters: a rule whose output matches its own pattern loops under `innermost` and terminates under `bottomup`. Split-sum's output contains a new `reduce:sum`, and only its guard (the extent must be `dim`) would stop `innermost` from splitting it again.

The guide gives a worked instance with the contraction rules on `a*b + c*d`. The children `a*b` and `c*d` are visited first, and no rule's root is `*`, so they are unchanged. Then the `+` node: the first rule, `+(*(x, y), z)`, matches with `x = a`, `y = b`, `z = c*d`, so the result is `fma(a, b, c*d)`. The second rule, `+(z, *(x, y))`, also matches, but `firstMatch` takes the table's first, and the driver must keep that order. No baseline runs `contract`, so `tests/tensor/fma.test.mjs` is what pins its output.

**The merged driver** (GLM, `src/stdlib/term/rewrite.ts`, 72 lines):

```ts
export interface Rebuild<T> { withArgs(t: T, args: readonly T[]): T }   // called only when some child changed
export interface RewriteOptions<T, G, C> {
  readonly holds?: (g: G, b: Bindings<T>, t: T) => boolean;            // guards; default: every guard holds
  readonly build?: Build<T, C, T>;                                      // needed when a rule's rhs is a template
  readonly onRewrite?: (m: RuleMatch<T, G, C>, from: T, to: T) => void; // split-k counts its sites
}
export function rewriteBottomUp<T, G, C = number>(sig, rebuild, index, t, options = {}): T {
  const args = sig.args(t);
  let node = t;
  if (args.length > 0) {
    let changed = false;
    const mapped = args.map(a => { const out = rewriteBottomUp(sig, rebuild, index, a, options);
                                   if (out !== a) changed = true; return out; });
    if (changed) node = rebuild.withArgs(t, mapped);
  }
  const m = firstMatch(index, sig, node, options.holds ?? (() => true));
  if (!m) return node;
  const { rhs } = m.rule;
  if (typeof rhs === 'function') { const to = rhs(m.bindings, node); options.onRewrite?.(m, node, to); return to; }
  if (!options.build) throw Error(`rewrite: rule ${m.rule.name} has a template right-hand side and no build was given`);
  const to = instantiate(rhs, m.bindings, options.build);
  options.onRewrite?.(m, node, to);
  return to;
}
```

Three details are deliberate. `withArgs` is an argument, not a `Signature` method, because `terms.ts` states that building is a callback. A node is rebuilt only when a child changed (decision 4A-2), so "no rule applied" is observable as `result === input`, and since artifacts are hashed by content the output revision is the same either way. And a template right-hand side without `build` is an error named by the rule, thrown at the rewrite that needs it. Each of the four call sites became a rule index and one call; `split-k`'s site count became an `onRewrite` counter, and its nested-split detection, which reads nodes that did *not* match, became a separate walk over the input.

**The fused-sum decision.** This was the guide's second blocking finding (finding 8), from its probe `02-split-k-after-contract.mjs`, which applies `contract` and then `split-k` at width 4:

```text
{"program":"matmul","contracted":{"sums":1,"fused":1,"split":0},"splitChanged":true,"afterSplit":{"sums":2,"fused":0,"split":2}}
{"program":"mlp","contracted":{"sums":2,"fused":2,"split":0},"splitChanged":true,"afterSplit":{"sums":4,"fused":0,"split":4}}
{"program":"attention","contracted":{"sums":3,"fused":2,"split":0},"splitChanged":true,"afterSplit":{"sums":6,"fused":0,"split":6}}
```

Round 6's T11 had renamed a fused sum's operator in `exprSig` to `reduce:sum:fused`, so that rules over `reduce:sum` leave the fused mark alone. `split-k.ts` held a private copy of the signature that predated that change and still named it `reduce:sum`. So `split-k` matched a fused sum, split it, and its right-hand side built a fresh unfused `reduce`: the mark was silently dropped. With the shared `exprSig`, `split-k` would not match fused sums at all. No baseline or test applied `split-k` after `contract`, so either behaviour passed acceptance. The coordinator's brief told the lane to keep today's behaviour with a pinned test and a separate matching signature, and to leave the semantic choice (leave fused sums alone, or split them and keep the mark) to phase 2's lane 2C; BACKLOG F49 records it. Both cells wrote the same two lines, derived from the shared signature, so that the two can differ only in the one overridden read:

```ts
// src/tensor/split-k.ts
const splitSig: Signature<Expr> = { ...exprSig, op: e => (e.kind === 'reduce' ? `reduce:${e.op}` : exprSig.op(e)) };
```

The pinned test asserts the probe's counts: after `contract`, `{sums, fused, split}` is `{1,1,0}`, `{2,2,0}` and `{3,2,0}`; after `split-k`, `{2,0,2}`, `{4,0,4}` and `{6,0,6}`.

**Evidence.** The GLM cell's probe `01-driver-equals-old-loop.mjs` ran the driver against the historical `mapExpr` loop on every expression of every Tix corpus program, at r0 and after `['inline', 'split-sum']`, under three rule tables (a guard with a function right-hand side, a template right-hand side, and a repeat): 585 term and table pairs, 23 rewrites, 0 differences in outputs or site counts. Its seven driver tests check children first, first rule wins, no revisit (a chain, a node and a self-matching rule), identity and rebuild on change, guards, the template refusal, and `onRewrite`. The DeepSeek cell ran an experiment the GLM cell did not: it swapped `splitSig` for `exprSig`, rebuilt, and ran the file.

```text
✖ IRWB-085-B: split-k after contract still splits the fused sums and drops the mark (pinned)
  AssertionError: matmul: contract leaves a sum for split-k — actual: false, expected: true
ℹ pass 8  ℹ fail 1
```

The pinned test fails at exactly the change the shared signature would make, and no other test in the repository fails on it. DeepSeek also timed the deleted loop against the driver in one process: the driver is 5–33% slower per statement, which is 2–4 µs for a corpus program's statement list, against about 20 ms for an `inline` application. The GLM cell's report attributes a move of the baselines' informational timing line (`inline on attention 0.562 -> 1.031 ms`) to "the driver's per-call overhead". The other cells' diaries show why that reading does not hold: the same line read 1.24 to 1.56 ms on three of 1A's runs, base build included, and 0.612 to 1.62 ms on three of 4B's runs of identical code. The line is dominated by the load of the shared machine.

**The pick.** The two cells built the same design: `rewriteBottomUp` as `bottomup(try(s))`, the four loops ported, `split-k` pinned, `splitSig` with a comment naming 2C. They differ in one option: DeepSeek added an `onVisit` hook to the driver for `split-k`'s nested-split check, where GLM kept that check as a walk over the input in the domain. The coordinator took GLM, the smaller change: +132/−59 in `src/` against +149/−60.

### 3.3 4B: Tarjan SCC and one call graph

**The problem.** Typed copied two kinds of graph code. Block frequencies (`src/typed/backend/frequency.ts`) carried their own Tarjan strongly connected components and their own reverse postorder. And the *call graph*, which function calls which, was computed by five walks: inline's cycle test `cyclic`, `dfe`'s `callees`, `mutate.ts`'s `callGraph`, `parts.ts`'s `calleesOf`, and inline's call-site counter, which the design had not counted (guide finding 10). Inline's `cyclic` ran, for each function, a search from its callees for a way back, which is quadratic, and which is exactly the question "is its strongly connected component a cycle".

**The theory.** A strongly connected component is a maximal set of nodes each reachable from every other. Tarjan's algorithm (SIAM J. Computing 1(2), 1972) finds all of them in one depth-first search in linear time, emitting a component when its root's low-link equals its index. A component is *cyclic* when it has more than one node or a self-edge. Both clients need that flag: frequencies, to tell "stays in the loop" from "leaves it" (strongly connected components rather than natural loops, because a rotated loop can be irreducible), and inline, to refuse a callee in a call-graph cycle.

**The question the lane had to answer** was whether one definition of "the callees of `f`" gives the same graph as all five walks. The walks start from statements and follow value trees; `calleesOf` scans every `call` value record of a function part. They could differ if a function held a `call` value no statement reaches. The guide's probe had compared callee *sets* on 5,940 function graphs with no difference, but not *multiplicities*. Multiplicities matter: inline's `maxSingle` rule reads `sites.get(name) === 1`, so a change in call-site counts would silently change which callees are inlined.

**The sets-and-multiplicities proof.** The DeepSeek cell extended the guide's probe into `scripts/01-call-graphs-counts.mjs` and ran it before and after the change, on all 50 corpus projects at r0 and after every pass of the `O2` and `speed` pipelines. It compares, per function, the callee sets, the per-callee call-site counts, the cycle sets, `mutate.callGraph`, and, after the change, the shipped forms and the cycle flags from the library's SCC:

| Pipeline | Program states | Function graphs | Call sites | set | count | cycle | mutate | scc | shipped |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `O2` | 850 | 2,295 | 3,298 | 0 | 0 | 0 | 0 | 0 | 0 |
| `speed` | 1,350 | 3,645 | 3,287 | 0 | 0 | 0 | 0 | 0 | 0 |

Every column after the counts is a number of differences. A second probe, `02-scc-and-rpo.mjs`, runs the old `components` and the old postorder loop verbatim against the library, comparing component *indices* exactly (not only the partition), the cycle flags, the reverse postorder node for node, and the frequencies: 0 differences on 2,295 functions at `O2` (952 with a cyclic component) and 3,645 at `speed` (1,615 with one). The library's `stronglyConnected` is the iterative Tarjan moved from `frequency.ts` with its stack, low-link arithmetic, edge order and rooting order unchanged, which is why the indices agree and not just the partition. The GLM cell's own probes found the same: 0 differences in sets, per-function counts and program-wide counts at `O2` and `speed`; its block-graph comparison covered the 135 functions of the corpus at r0 only.

```ts
// src/stdlib/graph/scc.ts
export interface Components<N> {
  readonly component: ReadonlyMap<N, number>;   // component index per node, in Tarjan's completion order
  readonly members: readonly (readonly N[])[];
  readonly cyclic: readonly boolean[];           // more than one node, or a self-edge
}
/** Over every node, roots taken in `nodes` order; no entry. */
export function stronglyConnected<N>(graph: Pick<Digraph<N>, 'nodes' | 'succ'>): Components<N>;
```

The input is the library's `Digraph` without its `entry`, because frequencies need a component for an unreachable block too.

**The cost finding that decided the pick.** The call graph has two forms in the merged code: `callGraph(v)` over a frozen Typed value, and `callGraphOf(st)` over a store, mapping each value record's function record id to its name through `st.fns` (decision 4B-3). DeepSeek measured both against the old walk (`scripts/03-call-graph-cost.mjs`, chess-search at `O2`, the largest project: 50 functions, 3,427 value records; milliseconds per call, best of three runs of ten):

```text
walk (old definition)   0.81 – 2.7
callGraphOf(store)      0.57 – 1.1
callGraph(cold value)   1.4 – 3.1
```

The store form was never slower than the walk it replaced, on every run; the value form on a cold frozen value was slower, because `Object.values` over a deep-frozen 3,427-key table costs 0.84 ms on its own. The cell's first version of `callGraph(v)` built `partsOf` to name the `call` values, and `partsOf` alone costs about 5.9 ms on that program, an order of magnitude above the walk. So DeepSeek's `callGraph(v)` does not build `partsOf`, and both passes, `inline` and `dfe`, read the store form, since both already hold a store of exactly their input revision. The figures move by a factor of two between runs on the shared machine, so the report gives ranges; the ordering held on every run.

The GLM cell also measured, on a different path: Typed's inline on sha-chacha (2,678 records) costs about 0.77 ms with the old walks and about 0.75 ms with the new code when `partsOf` is already built, which the meaning check does for every candidate, plus a one-time `partsOf` build of about 1.6 ms on a value nothing has checked yet. Its `dfe` reads the value form. GLM also reported a behaviour change outside the corpus: `dfe` used to throw `unknownFunction` for a callee naming an undefined function, and with the value-form graph such a name simply has no successors.

The coordinator's reason for DeepSeek (diary, step 3): both proved the same graphs with 0 differences in sets and multiplicities, and DeepSeek *measured* the cost of the two forms and made its passes read the one that is never slower than the old walk. Its change is larger, +204/−159 against +172/−157. The coordinator's diary also credits DeepSeek with moving `frequency.ts`'s reverse postorder onto the library's `depthFirst`; GLM's report says it did the same.

DeepSeek left one thing unbuilt and said why. A `reachableFrom(roots, succ)` in `stdlib/graph` (decision 4B-2) would make two of the four remaining reachability loops one-liners and not the other two, so the guide's condition for adding it was not met.

### 3.4 4C: the error bound with a format parameter

**The problem.** `src/tensor/error-bound.ts` (115 lines) gave, for an expression's value in higher precision, a number `e` such that every binary32 evaluation of it is within `e`. Its header called it "a candidate for src/stdlib/num once a second client exists". Decision D4 counts round 7's tensor-core lane, which needs the same rules for another format, as that second client; the user's "go ahead as you suggest" made the recommended decisions the working defaults.

**The theory.** The model is Higham's (*Accuracy and Stability of Numerical Algorithms*, 2nd ed., 2002, §2.2): `fl(x op y) = (x op y)(1 + δ) + η` with `|δ| ≤ u`, `|η| ≤ η_min`, and `η = 0` for addition and subtraction. Each rule bounds the propagated error and adds one rounding; a sum of `n` terms in any order is within `γ(n−1)` times the sum of magnitudes, with `γ(k) = ku/(1−ku)` (§4.2). An infinite bound means "no claim". The guide found that the format enters in four places, not the three of the design's sketch `{ u, eta, max }`: the unit roundoff `u`, the absolute error of a subnormal result `η`, the largest finite value (the overflow test), and the rounding of a constant to the format, which `constantBound` did with `Math.fround`. Hence:

```ts
// src/stdlib/num/error-bound.ts
export interface FloatFormat { readonly u: number; readonly eta: number; readonly max: number; round(x: number): number }
export const BINARY32: FloatFormat;   // u 2^-24, eta 2^-150, max (2 - 2^-23)·2^127, round Math.fround
export function opBound(format: FloatFormat, op: BoundOp, a: number, ea: number, b: number, eb: number, y: number): number;
// constantBound, sumBound, fmaBound, fusedSumBound likewise, the format first
```

**The widening.** Tix's checker does not use binary32's `u`. It uses `U = 2^-24 · (1 + 2^-26)`, widened because the reference is computed in binary64, the target's `exp`, `log` and `tanh` are within one ulp, and the bound is itself computed in binary64. Those are properties of Tix's checking setup, not of binary32. Both cells kept the library's `BINARY32.u` plain and put the widened value in Tix's own format value, `const CHECKING: FloatFormat = { u: U, eta: ETA, max: FLT_MAX, round: … }`, with the old comment. `src/tensor/error-bound.ts` stayed as that binding: every name the tests and `evaluate.ts` import, with the same values and signatures, as one-line wrappers. So `evaluate.ts`, a file 1C and phase 2 want, did not change. Both cells noted that the brief's sentence "keep the widening as part of the binary32 format value" reads two ways, and both followed the guide's reading.

**The second format, and the mutants.** Both cells tested the parameter with IEEE binary16 (`u = 2^-11`, `eta = 2^-25`, `max = 65504`, rounding through Node's `Float16Array`), checking each returned bound against a binary64 evaluation. The DeepSeek cell's test header states why binary64 is a valid reference with no tolerance factor: one binary64 operation errs by at most `2^-53` relative, 42 bits below binary16's smallest claim. Then it asked whether its validity test could fail at all, and built mutant formats, each wrong in one field (`scripts/01-error-bound-mutants.out.txt`, 22,000 generated cases each):

| Format | Decided cases | Bound violations | Caught by |
|---|---:|---:|---|
| binary16, correct | 17,617 | 0 | — |
| binary32, correct | 16,693 | 0 | — |
| `u` of binary32 (too small) | 9,036 | 158 | the random validity check |
| `eta` of binary32 | 9,036 | 3 | the random check, and the `*` subnormal pin |
| `eta = 0` | 9,036 | 5 | the random check, and the `*` subnormal pin |
| `max` of binary32 | 9,068 | 0 | the "no claim" pins only |
| `round` of binary32 | 11,110 | 0 | the `constantBound` pin only |

The last two rows are the finding. The random check sees `u` and `eta`, because they change how large a finite claim is. A too-large `max` only turns a "no claim" into a finite claim, and a wrong `round` only moves a constant, so the random check cannot see either. The cell added overflow pins per format (`*(300, 300)`, `/(1e5, 1e-5)`, `exp(12)`, `constantBound(1e9)`) that carry those two fields. The same test found a mistake in its own first version: it had passed the format-rounded result as `y`, and `exp(-219)` underflows to 0 in binary16, so the propagated term `y · expm1(ea)` vanished. The rules take the reference value. `evaluate.ts` does pass the rounded value, which differs from the reference by at most `u|y|` and matters only when a result underflows while its operand error is enormous; the cell listed that as a pre-existing corner, unchanged, because fixing it would change binary32 bounds that must stay bit-identical.

**Cost.** DeepSeek's probes: per call in a tight loop, `+` costs 17.1 ns with the old body, 35.6 ns through the binding and 37.3 ns calling the library directly; `*` 23.6 against 47.7 ns; `sumBound` 28.0 against 28.4 ns. The library call without a wrapper costs the same as the wrapper, so the cost is the format argument, not the extra call level. End to end, `evaluateBounded` over the six tensor corpus programs took 1,661 and 1,737 ms of CPU with the binding against 1,720 and 1,725 ms with the old body: inside the noise, changing sign between rounds. GLM's interleaved probe found about 110 ns per bound call before and 145 ns after.

**The pick.** Both cells built the same `FloatFormat` module with binary16 as the second format. The coordinator took DeepSeek: more tests (8 against 5), the mutant probe of the validity check, and a smaller net change (+162/−79, net +83, against +158/−59, net +99). The coordinator's diary describes the probe as "four mutant formats"; the probe's output lists five mutants of the four fields, two of them for `eta`.

### 3.5 4D: deferred, and why

Lane 4D was to make the library's two fixpoint solvers report an unfinished run the same way. `solve`, the worklist solver, throws `DataflowError('noFixpoint')` past its iteration limit; `solveFor`, the demand-driven solver SCCP uses, returns `status: 'exhausted'` when its budget runs out. The design read both as the same `unknown` and asked both to return a status, citing SCCP ignoring `solveFor`'s status.

The guide checked the premise (finding 14). SCCP passes `{ evaluations: Infinity }` (`sccp.ts:152`) over a finite-height lattice, so the solver always reaches `stable` there, and reading its status would be an assertion, not a fix. The real behaviour is `solve`'s throw, and no test exercises `noFixpoint`. The lane would have changed one throw that nothing measures, across six files (finding 15 added three to the design's list: `framework/dataflow/analysis.ts`, `stdlib/flow/liveness.ts`, `typed/backend/equations.ts`), one of them a framework file. The coordinator deferred it and recorded the reason in BACKLOG F51.

## 4. Lane 1B: Typed adopts the framework's evidence

Lane 1B replaced Typed's own verdict and strength vocabularies with `Evidence`, from `c1w2-base` (wave 1 merged). It started after 4B because both edit `typed/mutate.ts`. Two cells ran it, Opus (IRWB-089-A, merged) and Codex Sol medium (IRWB-089-B). The design had assigned "Sol or Astra medium"; the coordinator ran an Opus cell beside a Sol medium one. The lane changes checks the baselines do not cover: the baselines record images and edit records, not the answers of the rule verifier or the backend validators (1B report, section 4).

### 4.1 The rule verifier and the strength mapping

Typed's rule verifier (`typed/rules/verify.ts`) checks each rewrite rule of its tables by a sequence of methods and reported a verdict per method (`'pass' | 'fail' | 'n/a'`) and a five-valued strength per rule (`proof | exhaustive | reduced-width+argument | sampled | by-construction`). Decision D2 keeps the framework at three strengths and turns the distinctions into methods and premises. The Opus cell wrote the mapping once, as `fromRuleRecord`, which reads a stored record, and made the verifier's own final classification produce the same evidence directly:

| Recorded strength | verdict | strength | method | premises |
|---|---|---|---|---|
| `proof` | holds | proved | the first passed of `symbolic-linear`, `bitwise-w1`, `symbolic-polynomial`, `shift-amount-congruence` | — |
| `exhaustive` | holds | proved | `exhaustive-32` | its method's detail, if any (bool variables range over {0, 1}) |
| `reduced-width+argument` | holds | proved | `exhaustive-w8` | the width argument |
| `by-construction` | holds | proved | `by-construction` | `BY_CONSTRUCTION_PREMISE` |
| `sampled` | holds | sampled | `random-32` or `f32-special` | — |
| `unsound` | fails | proved | the counterexample's method, else the failed method | — |

Each row has a reason in the cell's design note. `reduced-width+argument` is a proof *under a premise*: the 8-bit enumeration is complete at 8 bits, and the stated argument carries it to 32. `by-construction` means the right side is the evaluator's own function of the left side's constants, so equality holds by definition relative to the evaluator; the premise states the guard's trap exclusion, which is checked on 8-bit exhaustive and 32-bit boundary inputs that contain every trapping input of the operators the fold table matches. An `unsound` record is `fails/proved`, because the comparison is exact equality of outcomes, which is sound, so a counterexample at 32 bits proves failure. Over the 110 recorded rules the mapping gives: 40 by construction, 17 symbolic-linear, 21 bitwise-w1, 7 symbolic-polynomial, 3 shift-amount-congruence, 6 exhaustive-32 and 16 exhaustive-w8 under the argument. Every one is proved.

The stored tables stay in their format, renamed `RuleRecord`, because the fingerprint tests and the listing read them. Renaming the type forced one `import type` line in four files outside the lane's list (`listing.ts`, `evidence.ts`, `evidence-algebra.ts`, `evidence-identities.ts`); nothing else in them changed.

### 4.2 `verifyAlgebraRule` as a `firstDecided`

`verifyAlgebraRule` (`decide.ts`) was a hand-written `firstDecided`: run the verifier; if unsound, return it; otherwise run two decision procedures, and if the verifier had only sampled and a procedure proves the rule, report a proof. The cell's diary records why the obvious rewrites are wrong. `firstDecided(verifier, poly, shift)` would stop at the verifier's sampled `holds` and never run the procedures. `firstDecided(poly, shift, verifier)` would skip the verifier's structural check, and a rule that drops an impure variable is a polynomial identity that the structural check must reject. So the verifier appears twice:

```text
firstDecided('rule:<name>',
  proofOf(verifier),            // the verifier's evidence when its strength is proved (a proof, or a counterexample); else unknown
  symbolic-polynomial,          // holds/proved or unknown
  shift-amount-congruence,      // holds/proved or unknown
  verifier)                     // the verifier itself, sampled
```

`verifyRule` runs once and is shared by both uses. The precondition of section 2.1 holds: strengths are non-increasing, and the three proved checks cannot disagree, since all are sound and `proofOf(verifier)` answers only when the verifier decided. One consequence is visible in a test: the decision procedures now run only when the verifier did not prove the rule, so 5 of the 40 algebra records, which list a `symbolic-polynomial` pass beside a verifier proof, no longer list it on a re-run. Their verdict and strength are unchanged.

### 4.3 The backend validators, and J1 by blocks

`rv32.equations` (the register-allocation validator) and `rv32.decodes` (the encoder check) already reached the runner as `proved`, but only because their records named a method `strengthOfMethod` recognizes. Their early refusals ("the functions differ", "the image lays out other functions") carried no record and were read as `fails/sampled`. The cell gave both an evidence function, `equationsEvidence` and `encodingEvidence`, whose every answer is `holds/proved` or `fails/proved` with the files' stated assumptions as premises (`EQUATIONS_PREMISES`; for the decoder, that the disassembler is correct and the encoder is not trusted). `checkEquations` and `checkEncoding` are their `toCheckResult` views, so the obligations' records are the old ones plus `verdict`.

J1, round 6's exact check of instruction selection, decides each block symbolically and falls back to sampling the block's function. It had two implementations: the runner's `checkSelectionSymbolic` with its own fallback loop (a copy of `firstDisagreement`'s case loop), and the spike's `symbolicSelection` in `typed/backend/chain.ts`, built from the framework's combinators. The cell kept one: `symbolicSelection` moved to `steps.ts` as

```ts
byParts('rv32.select', blocks, firstDecided('rv32.select.block', symbolic, sampled), 'block')
```

and `checkSelectionSymbolic` became its view. The sampled part and `firstDisagreement` both now run the `rv32.mach-agrees` differential (`machAgrees`), so both copied loops are gone, and `chain.ts` went from 200 to 105 lines.

### 4.4 The tallies

`Program.check` had its own case loop. It now runs one `runDifferential` per function, on a spec with exactly the old rules (the step limit is inconclusive, `agrees` compares), reads its row counts from the tally's `counts` and `status`, and returns `evidence`, the `all` over the functions. `compareOn` in `mutate.ts`, which compares a mutant with its baseline, could not become a differential: it stops at the first witness (`stopAtWitness`, used by `tools/mutation-classify.mjs`), it skips the subject when the baseline hit the step limit, and it reports *divergence* (the subject hit the limit where the baseline finished), which needs both outcomes of a case. The differential has no early stop and no two-sided observation. So `compareOn` decides each case with the differential's own `decideCase` and answers `Comparison extends Evidence` with `counts`, and keeps its loop. Section 10 lists the missing framework concepts.

### 4.5 The parity proof that decided the lane

The coordinator's reason for merging Opus over Sol was one piece of evidence (diary, step 4). Both cells did the same work, and both kept the `selectedWith` `WeakMap` (section 10). Opus ran the old and the new checks side by side on the same inputs, the old ones from a saved build of the base commit:

- **Probe 03** (`scripts/03-j1-old-and-new.mjs`): `checkSelectionSymbolic` of the base build and of the lane on the same selected code, for all 50 corpus projects at r0 and after `O2`. Of 100 `CheckResult`s, 100 are equal in every old field (the new one adds `verdict`). 94 are proved block by block; the other 6, lz-roundtrip, regex-nfa and sha-chacha at both revisions, hold by the sampled fallback for one function each. Total time 768 ms (base) against 849 ms (lane).
- **Probe 04** (`scripts/04-tallies-old-and-new.mjs`): `Program.check` after `O2` on 50 projects (50 equal), and `Program.check` plus three `compareOn` variants on 59 mutants of five projects, of which 47 disagree, 1 diverges and 11 agree (236 equal). That is 286 of 286 results identical in every old field.

The cell also named its two intended behaviour changes, on inputs no corpus program reaches: a J1 fallback function whose every case hits the step limit is now `unknown` (before, it was accepted having decided nothing), and when one block is proved different and another function's fallback finds a case, both problems are reported (before, only the first). It wrote 10 new tests against Sol's 6. Its change is +633/−341 in ten files of `src/`, against Sol's +547/−370 in six.

The two cells differed on the first of those behaviour changes, which the coordinator's comparison does not mention. Sol's report says that reporting an all-limit fallback as a sampled agreement would overstate the observation, and that passing `unknown` through the runner would change publication; so Sol's gate records `holds/declared` for that case, keeping the old acceptance, and attaches the actual `unknown/sampled` evidence beside it. Opus made the case `unknown`, so the application is `undecided` and `orThrow` refuses it, which no corpus program reaches.

### 4.6 The test changes, reviewed

1B changed three existing rule tests, and the coordinator read the diff (diary, step 4). Almost every change is a one-for-one vocabulary rename: `pass` to `holds`, `n/a` to `unknown`, `unsound` to `fails`, `proof` to `proved`, `counterexample` to `witness`. The re-run comparisons became stronger: they now also check the deciding method and the premises, against `fromRuleRecord` of the stored record. One assertion was relaxed, with a reason: in `eqsat.test.mjs`, the list of methods that passed no longer includes the decision procedures when the verifier itself proved the rule, which is the 5-of-40 consequence of section 4.2. The record assertions of the fingerprint tests are unchanged. The brief's "keep the fingerprint tests passing unchanged" could not hold literally for one line: `guards.test.mjs`'s identities test also re-runs `verifyRule` and asserted `verdict === 'sound'`, the vocabulary being replaced.

## 5. Lane 1C: Tix adopts evidence, with D5

### 5.1 What D5 changes

Tix's meaning gate (`tensor/contract.ts`) compares a candidate's f32 result with the origin's result in higher precision. Under the `running` tolerance rule, each output element gets a derived bound, and an element is judged by `runningVerdict` as `agree`, `differ` or `inconclusive`; it is inconclusive when its bound is infinite, which is the bound's way of saying "no claim". Before phase 1, two things followed. The comparison counted an inconclusive element as agreeing, because only `differ` failed a case. And a function with no case whose reference was conclusive was rejected with "No conclusive case for f". Decision D5, recommended by the design and taken as a working default, makes both `unknown`: an element that cannot be judged decides nothing, and a function with no conclusive case leaves the application `undecided`, not rejected. Published revisions cannot change, because `undecided` does not publish either.

Two cells ran the lane, GLM 5.3 high (IRWB-090-A, merged) and DeepSeek Flash xhigh (IRWB-090-B), from `c1w2-base`, after 4A′ because `tixMeaning` lives in 4A′'s `tensor/passes.ts`.

### 5.2 The gate after D5

The GLM cell put the element rule into the differential's `inconclusive` hook, which the differential's `decideCase` calls after running both sides and before `compare`:

```ts
// src/tensor/contract.ts, under the running rule
inconclusive: (outcome: BufferValue) => {
  const s = byReference.get(outcome);
  if (!s) return false;                         // called with the subject's value: compare decides
  const got = subjects.get(s), ref = s.reference;
  if (!ref.bound || !got || got.data.length !== ref.data.length || ref.shape.some((n, i) => n !== got.shape[i]))
    return false;                               // no bounds, or a shape mismatch: compare rejects it, as before
  let inconclusive = false;
  for (let i = 0; i < ref.data.length; i++) {
    const v = runningVerdict(ref.data[i], ref.bound[i], got.data[i]);
    if (v === 'differ') return false;           // a counterexample: compare reports it
    if (v === 'inconclusive') inconclusive = true;
  }
  return inconclusive;
},
```

A case is the Kleene conjunction of its elements: one `differ` makes it a disagreement, and only without one does an inconclusive element make the case inconclusive. The candidate's buffer is stored per case during `run`, so the hook costs one elementwise scan and no extra evaluation. The "no conclusive case" guard stays, and now answers `unknown` with evidence:

```ts
if (running && !group.some(c => c.shapeValues.every(v => v > 0) && conclusive(c.reference)))
  return { ok: false, verdict: 'unknown', reason: 'No conclusive case for ' + fn.name,
           evidence: noConclusiveCase(claim, fn.name, group.length) };
```

The cell explains why the guard must stay even though the hook exists. In the all-NaN program, every element of reference and candidate is `Inf` or `NaN`, identically, so the elements agree vacuously and, without the guard, the candidate would be *published*. The rule-independent guard ("No comparable case", no case with every extent nonempty) keeps its decided `fails`; it gained evidence, strength `declared` because nothing was sampled, so that every refused `optimizeTix` step carries evidence. The gate's `reason` stays the first counterexample's: the tally now has its own summary reason ("12/15 sampled cases disagree"), and using `toCheckResult` verbatim would have put that text into the `PassError` message and `optimizeTix`'s step reason, which a test and a tool read.

The GLM cell's probe (`scripts/01-gate-verdicts.out.txt`) shows the new answers on constructed programs:

```text
inconclusive-el/running {"ok":true,"verdict":"holds","tally":{"agree":12,"disagree":0,"inconclusive":3,...}}
inconclusive-el/fixed   {"ok":true,"verdict":"holds","tally":{"agree":12,"disagree":0,"inconclusive":0,...}}
no-conclusive/running   {"ok":false,"verdict":"unknown","reason":"No conclusive case for f","tally":{"agree":0,"disagree":0,"inconclusive":21,...}}
no-conclusive outcome   {"status":"undecided","evidence":{"claim":"tensor.split-sum","verdict":"unknown","strength":"sampled",...}}
no-conclusive throws today's error {"code":"contractRejected","message":"[contractRejected] No conclusive case for f","verdict":"unknown"}
F15 accept/running      {"status":"accepted","changed":true}
F15 reject/running      {"status":"rejected","verdict":"fails",...}
```

The first program is the origin `x*(x/x)`, which is NaN exactly at the zeros, against the candidate `x`. Under `running`, 3 cases are now inconclusive where before all 15 agreed, and the verdict is still `holds` because the 12 zero-free cases agree. The ill-conditioned program of BACKLOG F15 (`tolerance.test.mjs:103-120`) has conclusive elements, so its acceptance and its decided rejection under `running` are unchanged, as the brief expected, and its test passes unedited.

### 5.3 The pinned test, before and after

The design placed D5's pinned tests in `tests/tensor/passes.test.mjs`; the guide's finding 17 corrected that to `tests/tensor/tolerance.test.mjs:132-142`, the all-NaN program `(sum)/(x-x)`. The merged diff:

```diff
-  // a function with no conclusive case has no coverage
+  // D5 (IRWB-090-A): a function with no conclusive case does not reject the transformation; the check is
+  // `unknown`, the application is undecided, and the candidate is not published (a rejection publishes nothing
+  // either, so the published revisions are the same)
   const never = compileTix('fn f(x:f32[N,K]):f32[N]{y[i]=(sum(k)x[i,k])/(x[i,0]-x[i,0]);return y;}');
+  const outcome = applyOutcomeSync(splitPass, never.current, {
+    inputs: { origin: never.origin, toleranceRule: 'running' },
+  });
+  assert.equal(outcome.status, 'undecided');
+  assert.equal(outcome.evidence.verdict, 'unknown');
+  assert.match(outcome.evidence.reason, /No conclusive case for f/);
+  // today's driver still throws the same error, now carrying the unknown verdict on its evidence
   assert.throws(
     () => checked(never, splitPass, 'tolerance', 'running'),
-    e => /No conclusive case for f/.test(e.message + JSON.stringify(e.evidence ?? '')),
+    e =>
+      /No conclusive case for f/.test(e.message + JSON.stringify(e.evidence ?? '')) &&
+      e.evidence?.verdict === 'unknown',
   );
```

Before, the test asserted one thing: the application throws with that reason. After, it asserts the outcome's status, its verdict and its reason, and still asserts that the throwing driver throws the same error, now carrying the verdict. Three `deepEqual`s in `passes.test.mjs` and the pass-by-pass oracle in `tests/framework/one-runner.test.mjs` changed because every `optimizeTix` step now carries evidence; each keeps the fields it asserted and adds the verdict, and the new fields are pinned in the new `tests/tensor/evidence.test.mjs`.

### 5.4 The GPU check's `undecided` state

The CUDA lowering's check (`createCudaLowering` in `tensor/cuda-contract.ts`) runs the kernel on the GB10 and compares it bit for bit with the split program's f32 result. A check that could not run (no GPU, a transport failure) was a rejection. 1C gave its answer a status:

```ts
export interface CudaCheckResult {
  readonly accepted: boolean;
  readonly relation: 'exact' | 'tolerance';
  readonly reason?: string;
  /** rejected: the checks decided against the unit; undecided: they could not run. Absent on the accepted answer. */
  readonly status?: 'rejected' | 'undecided';
}
```

The GLM cell classified by cause. A `ContractError` from the manager (a GPU counterexample, code `postcondition`, or a correspondence the unit's manifest does not satisfy) is `rejected`; anything else is `undecided` with the old message "CUDA evidence unavailable: …". The accepted answer keeps exactly `{ accepted: true, relation: 'exact' }`, the shape four GPU test files compare with `deepEqual`. The cell flagged its own judgement: a transaction-fault `ContractError` would also be labelled `rejected`, and it argued, without proof, that those are unreachable on this path.

Lane 1D then probed what the framework's `Outcome` says for the same three paths (IRWB-092-B, `scripts/01-cuda-outcome.mjs`). A counterexample is `rejected`, with the tally inside the evidence, and an accepted unit is `accepted`. An unavailable engine is also **`rejected`**, not `undecided`. The reason is in `contractSteps`: when a contract's check throws before recording itself, the contract still rejects, and its evidence is forced to `fails/sampled`:

```ts
// src/framework/check/application.ts, contractSteps, on a rejected execution
...(e.verdict === 'holds' ? { verdict: 'fails' as const, strength: 'sampled' as const } : {}),
```

So the GPU check's `undecided` lives only in `CudaCheckResult.status`, derived from the type of the error's cause, and the application's own outcome calls the same event a refutation. 1D kept the split on `outcome.error.cause instanceof ContractError`, a type test rather than a code match, and reported the gap (section 10).

### 5.5 `optimizeTix` returns each step's evidence

`optimizeTix` used to return `steps: [{ pass, accepted, changed }]`, dropping every check's result. A step is now:

```ts
export interface TixStep {
  readonly pass: string; readonly accepted: boolean; readonly changed: boolean; readonly reason?: string;
  readonly evidence?: Evidence;   // accepted: the application's all() evidence; refused: the failing check's record
}
```

An accepted, changed `split-sum` step carries `holds/sampled` with the pass's id as its claim; an unchanged one `holds/declared` with reason `unchanged`; a rejected one `fails` with its counterexamples. `accepted` keeps its meaning, "a revision was published", so a step whose check was `unknown` has `accepted: false`, and the verdict tells the two refusals apart.

### 5.6 The DeepSeek cell, and the pick

The DeepSeek cell built the same verdicts by a different route: the candidate's evaluation returns its elements' verdicts as a record (`Judged`), which both the hook and `compare` read, so one predicate still decides what an element is. Its CUDA check applies the lowering through `applyOutcome`. It measured the corpus: 6 programs under 5 pass sequences, 780 cases and 29,820 elements under `running`, **0 inconclusive elements**, so D5 cannot move a published revision, and a test of the element rule needs a program the corpus does not have. Its program is `p[i] = x[i]*1e38; y[i] = p[i]*1e38` on `f32[8]`: before D5 its 3 cases agreed; after, all 3 are inconclusive and the verdict is `unknown`. The fixed shape is load-bearing, because with a shape symbol the zero-extent cases agree vacuously and keep the check `holds`. DeepSeek also reported that the evidence's `counts` are in cases, not elements, as design 4.3 asked, because the differential counts cases and cannot see elements.

The coordinator merged GLM (diary, step 4): the same verdicts, the same four test files changed, D5 implemented, and a smaller change, +193/−29 against +248/−56. DeepSeek listed "no case decides gives `unknown`" as new behaviour of its gate; the coordinator notes that it comes from 1A's tally in both cells.

## 6. Lane 3A: query bodies as steps, and the runtime's phases

### 6.1 The problem

The query runtime (`src/framework/core/runtime.ts`, 1,122 lines at the start) runs tasks: a task names a registered query and its parameters, the query reads named inputs and other tasks through its context, and the runtime reuses a result while the fingerprints of what it read are unchanged. Phase 3 is to move the framework's hand-written caches onto it, and lane 3A's row of the design (section 7.2) asks for three things first: a query body written as steps, so it runs under both drivers; one evaluation in flight per key; and the renames of decision D8, `Pass` to `QueryDefinition` and `Compiler` to `QueryRuntime`. The design's file-structure track adds split S4: the runtime's `executeSteps`, one 446-line method that performed every phase of running a task, as named phase functions. The coordinator gave 3A and S4 to one Codex Astra medium cell (IRWB-091) in wave 2, not wave 1, because 3A renames types that 1A's runner code touches (diary, step 1).

### 6.2 Steps-bodied queries

A query now has exactly one of two bodies, distinguished by the field, not by inspecting the returned value:

```ts
// src/framework/core/types.ts
export type QueryDefinition<P = unknown, T = unknown> = {
  readonly id: string; readonly version: string; readonly kind: string; readonly description: string;
  readonly role?: 'transform' | 'analysis' | 'strategy'; readonly cache?: boolean;
} & (
  | { run(context: PassContext, params: P): T | Promise<T>; steps?: never }
  | { steps(context: PassContext, params: P): Steps<T>; run?: never }
);
// the context gains:  requireSteps<T>(task: Task): Steps<Artifact<T>>   // a child request under the caller's driver
```

The cell rejected detecting an iterator returned by `run`, because that would mix choosing the body with validating caller-owned output. The first test of `tests/framework/query-steps.test.mjs` shows the form:

```js
runtime.register({
  ...query, id: 'sum',
  *steps(ctx) {
    calls++;
    const artifact = yield* ctx.requireSteps(leaf);    // the child, under whichever driver runs this body
    const addend = yield* wait(ctx.read('n'));
    ctx.derive(artifact);
    return artifact.value + addend;
  },
});
const sync = runtime.runSync('sync', run => run.requireSync(root));
const async = await runtime.run('async', run => run.require(root), { cache: false });
// calls === 2; equal values; equal dependency records; a third, warm request is 'cached' and calls stays 2
```

The seven tests establish: the same body cold under both drivers with equal artifacts and dependency records; two requests for one task in flight sharing one evaluation and one artifact object (one invocation, one body entry, one recorded metric after resumption); a synchronous refusal running the body's `finally` and publishing nothing; two overlapping analysis-manager calls on different revisions of one subject, released in reverse order, each getting its own values; a synchronous replay that meets a newly asynchronous child running the parent's fallback once; failed invocation evidence kept for a refused part and a rejected promise; and a query that both launches and delegates children needing the same leaf, which runs once.

The design note gives the reason for running a body inside its caller's driver rather than starting a promise for every query: a promise per query would make a purely synchronous caller fail, and running an adaptive job independently while handing its promise to a synchronous driver would let a refused job keep running. The analysis manager drives its part and combining queries as steps, and keeps per-request part state keyed by a run id separate from the cache key, because the old manager-wide slot, held across an `await`, would let independent analyses interfere.

### 6.3 The phase split

`executeSteps` is now 45 lines that call named phases. The cell measured each span with the TypeScript syntax tree (`scripts/01-phase-sizes.mjs`); for code that was inline at the base, the base column is the equivalent block:

| Function | Base lines | Final lines |
|---|---:|---:|
| `executeSteps` | 446 | 45 |
| `beginInvocation` | 59 inline | 79 |
| `withContext` | 127, with the dependency methods | 76 |
| `dependencyContext` | 52 inline | 72 |
| `checkReplay` | 153 inline | 53 |
| `replayChanges` | 84 inline | 91 |
| `publishReplay` | 26 inline | 24 |
| `canonicalize` | 14 inline | 22 |
| `storeResult` | 38 inline | 48 |
| `accept` | 10 | 14 |

The body that remains reads as the lifecycle: begin the invocation, run the policy's `before`, check replay, run the body (`pass.steps ? pass.steps(ctx, params) : wait(pass.run(ctx, params))`), canonicalize, accept, store. The whole runtime grew from 1,122 to 1,270 lines, because extracted functions carry signatures and the steps form adds code. The cell checked the renames mechanically: for each of the five existing test files and both non-framework importers, replacing the class identifier in the starting revision reproduces the working file byte for byte. A text search still finds the transformation `Pass`, a different type that stays, and the product name "Compiler Workbench".

### 6.4 One evaluation in flight, and its scope

The guide's finding 19 had found that in-flight deduplication already existed for tasks: `resolve` returns the pending promise of a task being computed. 3A verified it with the gated test above and left `CompilationRun.resolve`'s source byte for byte unchanged. Its probe `02-gates.mjs` measured the scope: the reuse is per compilation run. Two overlapping runs with the same key and inputs, result caching off, made two evaluations. The differential's module-level `IN_FLIGHT` map, which phase 3's lane 3B is to replace, has a wider scope, so 3B must arrange a shared run for requests meant to join one evaluation.

## 7. Lane 1D: consumers read `Outcome`

### 7.1 The sites

With `applyOutcome` in the framework, a consumer can ask for an application's outcome as a value. Lane 1D converted the consumers that still caught `PassError`s and matched their codes as strings, or searched the manager's records for a verdict. Its sites were re-found on the merged branch before the brief: 12 string matches of error codes in nine files, two of them tools, and two places that dig verdicts out of records; `strategy/chain.ts:203` stayed out of scope as phase 2's (coordinator's diary, step 4). The guide's finding 16 had shown that the design's four-file list for 1D missed most of these, because they sit in files of 1B, 1C and 2A and in `tools/`; running 1D in a third wave after 1B and 1C gave it those lines. Two cells ran it, Codex Terra low (IRWB-092-A) and GLM 5.3 high (IRWB-092-B, merged).

| Site | Before | After |
|---|---|---|
| `typed/sccp.ts` `runPasses` | catch, rethrow unless `'contractRejected'` | status switch through the host's `applyWithOutcome` |
| `typed/program.ts` `Program.pipeline` | catch around `this.apply` | `applyWithOutcome`; refusals recorded from `outcome.error.message` |
| `typed/project.ts` `runPipeline` | catch around `applyTransformation` | `applyOutcome`; `'result' in o` is the success path |
| `typed/backend/steps.ts`, four sites | catch, code match | `applyOutcome`; the same `StepRejected` and location logic on `outcome.error` |
| `workbench/checked.ts`, a match and a record dig | catch, code and cause match; `manager.snapshot()` | `CheckedLowering` answers the `Outcome`; the verdict from the ensures obligation's evidence |
| `workbench/programs.ts` | catch, code match | `applyWithOutcome`; status switch |
| `tensor/cuda-contract.ts`, a match and a record dig | catch, code match; `manager.snapshot()` | `applyOutcome`; the counterexample from the outcome's evidence |
| `tools/mutation-score.mjs` | `e.code` and a `/no decided case/` message test | `undecided` → killed-inconclusive, `rejected` → killed |
| `tools/audit-preservation.mjs` | `e.code !== 'preserveViolated'` | the refused outcome's failing `preserves:<analysis>` part |

After the change, a `grep` for `'contractRejected'` or `'preserveViolated'` outside `src/framework/` finds no match that decides behaviour. Two hits remain: a doc comment in `typed/backend/compile.ts:607`, another lane's file, which describes `lowerImageChecked`'s throwing behaviour, still true; and the key of the workbench's error-code-to-hint table in `workbench/base.ts:186`, which is data read by key lookup.

`Program` gained one method, `applyWithOutcome(x, opts)`, returning the step beside the outcome, because the hosts' consumers cannot call `applyOutcome` themselves (the host builds the contract from program state). `apply` became a thin wrapper that throws `outcome.error`, byte for byte the old throw.

### 7.2 Three decisions

**A refusal's kind is not on `Outcome`.** A false preservation claim and a failed `ensures` are both `rejected`, but the pipeline consumers threw the first and recorded the second. Since reading `error.code` is what the lane removes, each consumer reads the evidence: a refused outcome whose `evidence.parts` contain a `fails` part with a claim starting `preserves:` is a preservation refusal. That test is inlined in five places:

```ts
// src/typed/project.ts (IRWB-092-B)
(o.evidence.parts ?? []).some(p => p.verdict === 'fails' && p.claim.startsWith('preserves:'))
```

The claim prefix is the framework's own convention (`preservation()` in `transformation.ts`), but the cell's report calls a first-class `refused: 'ensures' | 'preserves'` on `Outcome` the honest fix, and leaves it to a framework lane.

**The checked lowering's injection parameter inverts.** `workbench/checked.ts`'s `checkedImage` needs the outcome of the `typed.lower-rv32` application, and `lowerImageChecked` (in `compile.ts`, another lane's file) throws it away. So `CheckedLowering`, the parameter through which tests inject a planted lowering, now returns the application's `Outcome` instead of the lowered image, and `checkedImage` derives everything from it. The differential tally is the ensures obligation's evidence part whose `detail` carries `agree`: the same object the old record dig found, so `assuranceOf` and every count are identical. Because the manager verifies the correspondence requirement before the `ensures` conditions, "the tally is in the evidence" holds exactly when the old cause code was `postcondition`. The one existing test edited is `tests/workbench/checked-lowering.test.mjs`, whose planted lowerings now return outcomes; its assertions are unchanged.

**The CUDA check keeps its cause split**, for the reason of section 5.4.

### 7.3 Evidence

New tests cover every non-accepted outcome per consumer: `tests/typed/outcome-consumers.test.mjs` (a gate rejection through `applyWithOutcome`, `apply`, `pipeline`, `runPasses` and `runPipeline`, with nothing published and the old messages; a false preservation claim refused with a `fails` part claiming `preserves:typed.loops` at strength `proved`), `tests/workbench/outcome-consumers.test.mjs`, and `tests/tensor/cuda-outcome.test.mjs`. `ineligible` is unreachable for Typed passes and for the CUDA lowering, since none declares `requires` or `eligible`; it is covered through the checked lowering's planted transformations.

The two tools were compared against their pre-change copies run on the same built `dist/`. `mutation-score.mjs` on `start-here` (10 sites, 8 killed) and on `blend` with the `const` operator (80 sites, one killed-inconclusive, the case IRWB-005 recorded) gave identical tables and JSONL records once timing fields are stripped: the status switch reproduces the old `/no decided case/` classification exactly. `audit-preservation.mjs` on the full corpus gave `applications 4050 / no false preservation claims` for both. It ran out of memory at the default heap about nine minutes in and completed with `--max-old-space-size=12288`; the cell did not spend a second run confirming that the old tool fails the same way at the default heap. The cell's suites gave typed 263, workbench 34 and tensor 101 (coordinator's diary, step 5); 116 test files passed and none failed.

### 7.4 The Terra cell

The Terra low cell converted one of the nine files, `typed/project.ts` (+23/−19), and stopped after two commits. Its report calls itself a partial result and names where it stopped: the checked lowering's application is in the out-of-scope `compile.ts`, and existing tests inject its throwing API. That is the decision the GLM cell resolved by inverting the injection parameter. The design had sized 1D as S for Terra low; the guide's finding 16 had already shown its sites spread over nine files of three other lanes. The GLM cell's change is +298/−192 in `src/` and `tools/`.

## 8. How the phase was run

This section covers the decisions that shaped the phase as a whole: how the waves were drawn, what the guide changed before any brief was written, how one cell of each lane was chosen, and the 12 hours lost at the end. Two further process decisions are explained with their lanes: the barrel merge rule in section 3.1, and the deferral of 4D in section 3.5.

### 8.1 Waves, chosen by file ownership

A wave is a set of lanes whose file sets are disjoint, so their cells can run in parallel worktrees and their branches can be cherry-picked onto one base without conflicts. The coordinator drew phase 1's three waves from the files each lane must edit, not from which concept depends on which. The guide's section 3.3 is the ownership table for wave 1:

| Lane | Owns (edits) | Creates |
|---|---|---|
| 1A | `src/framework/check/*`; `contracts/differential.ts`; `contracts/types.ts` (`CheckResult` only); `passes/transformation.ts`; `passes/define-pass.ts` (`publishAccepted`, `PassResult`, `discardEvidence` only) | `passes/outcome.ts`; `tests/framework/c1-evidence.test.mjs` |
| 4A′ | `src/tensor/passes.ts`; `src/tensor/split-k.ts` | `src/stdlib/term/rewrite.ts`; its test |
| 4B | `typed/backend/frequency.ts`; `typed/parts.ts`; `typed/inline.ts`; `typed/passes.ts` (`dfe` only); `typed/mutate.ts` (the call-graph functions only) | `src/stdlib/graph/scc.ts`; its test |
| 4C | `src/tensor/error-bound.ts` | `src/stdlib/num/error-bound.ts`; its test |
| shared | `src/stdlib/index.ts`: export lines from each library lane | — |

No wave 1 lane edited `src/framework/strategy/`, `analysis-manager.ts`, `tensor/evaluate.ts`, `tensor/contract.ts` or any workbench file; a lane that found it needed one was to stop and report. Wave 2 then took the files wave 1 had released: 1B Typed's checking files (including `mutate.ts`, after 4B), 1C `tensor/contract.ts`, `cuda-contract.ts` and `index.ts` (after 4A′ owned `passes.ts`), and 3A the runtime, `analysis-manager.ts`'s query path, labs and conformance. 3A's own row in the design depends only on phase 0, and it could have run in wave 1 by concept; the coordinator held it for wave 2 because it renames types that 1A's runner touches. Wave 3 was 1D alone, because its sites sat in 1B's and 1C's files. Both merges were conflict-free: wave 1 in the order 1A (six commits), 4A′, 4C, 4B; wave 2 in the order 1B, 1C, 3A.

Every merged cell scored clean before it was compared: `tsc` clean, no new format issues, baselines with 0 differences, suites passing, no oracle file touched, nothing uncommitted (diary, steps 3 and 4). The merged branch was validated after each wave:

| After | typed | framework | workbench | tensor (no GPU) | stdlib | labs | baselines | surface |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| wave 1 (`88c1a88`) | 250 | 239 + 1 todo | 31 | 95 | 93 | 67 | no differences | 459 |
| wave 2 (`00b1f9b`) | 260 | 246 + 1 todo | 31 | 100 | 93 | 67 | no differences | 459 |

The one `todo` is phase 0's surface target, `exportedNames() <= 269`, which fails by design until the deletions land. The site built after both waves.

### 8.2 The guide before the briefs

The coordinator had an Opus agent write the intern guide before any brief, as in round 6, where the guide's seven findings changed three lanes' scope (diary, step 1). The brief asked it to verify every claim against the code, to give each lane its own file set and say where file sets would collide, and to report every finding that should change a lane. The guide (`IRWB-083/design-doc/01-*.md`) is 9,057 words with code, tables and mermaid diagrams, about 7,900 of them prose. It marks each statement as **exists**, **proposal** or **not verified**, and backs two of its claims with probes in the ticket's `scripts/`: `01-call-graphs.mjs` (5,940 function graphs, 0 differences between the four set-valued call-graph walks) and `02-split-k-after-contract.mjs` (section 3.2).

Its section 9 numbers 20 findings, two of them blocking. The coordinator's diary and the commit that added the guide count 17, and the diary's numbering runs one behind the guide's from the `split-k` finding on; the content is the same. By effect:

| Findings | What they changed |
|---|---|
| 1 (blocking) | the barrel collision; the merge rule of section 3.1 went into every brief |
| 2–7 | 1A's scope: it gains `contracts/types.ts` and `define-pass.ts`; `runTransformation` must keep throwing because `strategy/chain.ts` catches `PassError('illegal')`; nothing in `check/` is renamed and `check/` stays out of the `contracts/` and `strategy/` barrels; three name clashes (`Check`, `Evidence`, `Relation`) stay harmless until a barrel re-exports both of a pair; the `fails` row of `all` has no test |
| 8 (blocking) | `split-k` on fused sums: 4A′ keeps today's behaviour with a pinned test, and the semantic choice goes to 2C (F49) |
| 9 | 4A′'s remaining scope: the driver, `exprSig`, and exporting `poly.ts`; J1 had done the normal forms |
| 10–11 | 4B: five call walks, not four; multiplicities were never compared; `mutate.ts`'s call graph takes a `Store` that two tools reach, so a store variant is needed |
| 12–13 | 4C: the format needs `round`, and the checker's `u` is not binary32's; the `fma` move is already done |
| 14–15 | 4D: SCCP's budget is `Infinity`, so its premise is weak; and it needs three more files. The lane was deferred |
| 16–18 | later waves: 1D's sites are spread over 1B's, 1C's and 2A's files and two tools; 1C's pinned test is `tolerance.test.mjs:132-142`; 1B starts after 4B and 1C after 4A′ |
| 19 | 3A: in-flight deduplication exists (`runtime.ts:595-615`), and the rename touches `analysis-manager.ts:3` and three test files outside its list |
| 20 | no wave 1 lane depends on an unmerged lane |

The guide's section 10 lists what it did not verify, and phase 1 settled most of it: call-site multiplicities (4B measured them), that `depthFirst(...).rpo` equals `frequency.ts`'s reverse postorder (4B's probe 02, node for node), that adding fields to `DifferentialEvidence` breaks no reader (1A's suites; one shape test was updated), whether property fact ids change (1A's probe 01: none do), D5's effect on F15 (1C: none), and the cost of 4C's binding (4C's probes 02 and 03). The guide's prediction that fact ids *would* change, because a `CheckResult` built by the new constructor carries a verdict, did not come true on the code that exists: the only property in `src/` has a checker that is not a differential.

### 8.3 How the cells were picked

| Lane | Merged | Against | Deciding evidence |
|---|---|---|---|
| 4A′ | GLM | DeepSeek | the same design; the smaller change (+132/−59 against +149/−60) |
| 4B | DeepSeek | GLM | the same proofs; DeepSeek measured the two call-graph forms and its passes read the one never slower than the old walk |
| 4C | DeepSeek | GLM | more tests (8 against 5), the mutant probe of the validity check, the smaller net change (+83 against +99) |
| 1B | Opus | Sol medium | the parity proof against a saved base build: 100 of 100 and 286 of 286; 10 tests against 6 |
| 1C | GLM | DeepSeek | the same verdicts and test files; the smaller change (+193/−29 against +248/−56) |
| 1D | GLM | Terra low | all nine files against one |

Two rules show in the table. Where both cells built the same design and proved it equally, the smaller change was merged. Where one cell produced evidence the other did not (a measurement that chose between two forms, a probe that showed whether a test can fail, a comparison against the old code on the corpus), the evidence decided. Several unmerged cells did work the merged one did not: DeepSeek's 4A′ experiment showing the pinned test is load-bearing, GLM's 4B note on `dfe`'s changed refusal of an undefined callee, DeepSeek's 1C census of 29,820 elements with no inconclusive one, and Sol's 1B choice to keep the old acceptance of an all-limit fallback while recording the `unknown`.

### 8.4 The missed notification

Both 1D cells finished about 12 hours before the coordinator looked (diary, step 5). By commit times, the GLM cell's last commit is at 22:39 on 2026-11-28 and the merge at 10:30 on 2026-11-29. The coordinator had started wave 3's launcher with a shell `&` inside a command, instead of as a tracked background task, so no notification came when it ended. The user's question "how far are we?" made the coordinator look. The lesson the coordinator recorded is a rule: launchers always go through the tool's background mode, never `&`.

### 8.5 Process notes from the diaries

- **Shared scratch space.** The 1A cell's first build of the base commit went into an existing scratchpad directory, `base/`, that held another agent's files from 2026-11-27, and overwrote its `src/`. The cell noticed when the exported-name count read 509, rebuilt in a fresh `irwb-084-base/` (checked absent first) and reran its probes. Nothing depends on the overwritten directory.
- **Machine load.** Every timing in this report comes from one machine shared with other agents. 1A measured at load average 17; the 4C GLM cell watched the load rise from about 1 to 15.10 on 8 cores during its session. The cells that measured cost alternated base and lane builds in one process or reported ranges, and three of them showed that the baselines' informational timing line moves by a factor of two or three on unchanged code.
- **The sandbox.** The Codex cell of 3A hit `EPERM` on spawned `esbuild` and `git` processes, a refused tmux socket, and `Read-only file system` on git's index lock, and retried each with escalation.
- **Formatting.** Every cell reported the same six files failing `format:check` (`core/data.ts`, `ir/store.ts`, `typed/candela-render.ts`, `typed/evaluate.ts`, `typed/ir.ts`, `typed/model.ts`), unformatted at the base already, and left them alone.
- **Tooling slips that the diaries record.** 1A's first splice of the runner body read the body from `/dev/stdin` inside a heredoc whose script came from stdin, and inserted the script's own text; `grep` caught it before a build. 1A's first wait loop waited for bash's `real` line under zsh, which prints `total`. 4B DeepSeek deleted a closing `};` with an over-eager edit match.

## 9. The numbers that did not improve

The round measures itself by deletion (design 7.1): the framework's exported names should fall by at least a third, to at most 269, and the lines of `src/framework` plus both domains should fall too. Phase 1 moved both the wrong way.

| Quantity | Start of the round | `c1-base` (`8bf72fc`) | after wave 1 | after wave 2 | after wave 3 (`5d0b369`) |
|---|---:|---:|---:|---:|---:|
| exported names of `src/framework` | 404 (design probe) | 448 | 459 | 459 | 459 |
| lines of `src/framework` + `src/typed` + `src/tensor` | — | 42,244 | 42,506 | 43,130 | 43,202 |
| lines of `src/framework` | — | 12,646 | — | — | 13,181 |
| lines of `src/stdlib` | — | 1,973 | 2,279 | 2,279 | 2,279 |

The name counts are the lanes' reports and the coordinator's diary; the line counts at the four commits are this report's own, counted over the `.ts` files at each commit, and they agree with the lanes' figures where a lane reported one (42,244 at the base; 42,506 at 1B's start; 43,202 in 1D's report). The 404 is the design's word-match probe at an earlier revision, and phase 0's own test counted 405 at its base and 448 after its merge (report 17, section 7).

**Why the surface grew.** All eleven new names are 1A's (section 2.6), and no other lane changed the count: the library lanes add to `src/stdlib`, which the count excludes; 1B, 1C and 1D added no framework export; 3A's renames replaced two names with two. The lines grew for the same structural reason. The round's discipline is add, adopt, delete, and phase 1 is the first two: 1A added the evidence path beside the old one (+367 lines in the framework and domains), 1B added the stored-format types, the strength mapping and the premises beside the code they replace (+292), 3A's phase functions carry their own signatures (the runtime from 1,122 to 1,270 lines), and every adoption lane kept every old field beside the new. The library lanes went the right way inside the domains (4A′ −18, 4C −48 by their reports) and added their modules to `src/stdlib`. Phase 1 also deleted the copies it could delete without a later phase: J1's second implementation, two copied case loops, the spike's second contract path, Tix's four rewrite loops and signature copy, Typed's five call walks, its private SCC and postorder, and twelve string matches of error codes. Nothing in the framework's public surface was scheduled for deletion before phase 5.

**What the cleanup changes.** After phase 1 the user asked whether the framework could be shrunk before phases 2 to 4, and then said "ok, then cleanup now". The coordinator re-ran phase 0's census on the merged branch (IRWB-093, `scripts/01-census.mjs`). It resolves imports with the TypeScript checker, so a name counts as used only where a file imports it. Of the 457 defining symbols in `src/framework`:

| Used by | Symbols |
|---|---:|
| nobody outside the defining file | 91 |
| other framework modules only | 151 |
| labs and tests only | 65 |
| tests only | 28 |
| at least one domain (Typed, Tix, workbench) | 122 |

The census counts defining symbols, a different unit from the exported-name diagnostic's 459. Its caveats stand: computed and dynamic uses are listed but not resolved, so it selects candidates, and each deletion is confirmed by the compiler and the suites. IRWB-093's design sorts phase 5's deletions by one test: a deletion can happen early only if nothing that replaces it still has to be built.

| Deletion | Waits for | IRWB-093 lane |
|---|---|---|
| the old pass spelling: `PassSpec`, `PassLike`, `asTransformation`, `definePass`, `applyPass`, `applyNativePassSync`, `gatedBy` (1 source caller, 2 tools, about 107 test mentions in 27 files) | nothing | K1 (IRWB-094): Sol medium, GLM high |
| the labs-only contract surface: effects, objectives, the v6 transaction path (decision D7) | nothing | K2 (IRWB-095): Opus |
| the six plan node kinds no domain builds; the interpreter as a table of handlers (split S3) | nothing | K3 (IRWB-096): Astra medium |
| dead exports, four duplicate type names, the two dataflow re-export shims | nothing | K4 (IRWB-097): GLM high, DeepSeek xhigh |
| the strategy bridge (`passes/bridge.ts`) and the domain registries; `applyTransformation*` and `execute*` as `run`/`runSync` | phase 2's 2A | — |
| `CheckResult`, `Assurance`, `assuranceOf` | 2A, 2C and the workbench, which still read them | — |
| `differential.ts`'s private caches, the nine memo maps, the paired v6 contracts | 3B, 3C | — |
| the two hand-written backend compositions; Typed's pipeline loops | 2B, 2D | — |

The additions of phases 0 and 1 are protected from the cleanup: `strategy/chain.ts`, `relation.ts`, `check/*` and `passes/outcome.ts` were built for phase 2 to adopt, and their names are unused because phase 2 has not run. So are tests-only names that test real behaviour, such as `differentialStats`.

**What phase 2 changes.** Phase 2's lane 2A owns relations and `seq` (design 7.2). For the numbers above it does three things that phase 1 set up. It makes the chain's `Outcome` the application's plus a certificate, so the two exported `Outcome` types of section 2.4 become one, and it removes the fake `PreparedTransformation` the chain hands to `publishAccepted`. It is the precondition for 5B, which removes the strategy bridge and the domain registries and turns `applyTransformation*` and `execute*` into `run` and `runSync`, and, with 2C and the workbench, for 5D, which removes the compatibility views `CheckResult` and `Assurance`. Lanes 2B and 2D replace the two hand-written backend compositions and Typed's pipeline loops with `seq`, which the design estimates at about 180 and 130 lines, estimates from cited line ranges rather than a diff. The design's stop rule applies after phase 2: if the two numbers have not gone down, stop and review before phases 3 and 5.

## 10. The framework gaps the cells reported

The round's working rule asks every cell to report machinery that should be the framework's and is not. Phase 1's cells reported these:

| Gap | Reported by | What it costs now | Proposed owner |
|---|---|---|---|
| `verifyTransformationSteps` does not return the execution it rejected | 1A | the runner records an `invocationId` on contract executions and finds a rejected one in a deep copy of the manager's records | 3B |
| two exported `Outcome` types (the application's and the chain's) | 1A | documented in both; no barrel exports both | 2A |
| `firstDecided`'s precondition is documented, not asserted | 1A | a caller can list checks weakest first without an error | when a client needs it (1A-7) |
| a differential's `fails` is always `sampled`, even under a sound comparison such as the `running` rule | 1A, 1C DeepSeek | a proved refutation is reported as sampled; the soundness field belongs on `DifferentialSpec`, in the framework | later |
| `PreservationOutcome` has no evidence field | 1A | preservation evidence is only in `result.evidence.parts` | later |
| `fromCheckResult` takes a function obligation's strength from its method string and sets `premises: []` | 1B | the validators' and J1's premises are in their own evidence but not in the runner's record | a one-function change in `check/application.ts` |
| `EnsuresContext` has no `facts` | 1B (both cells) | J1 keeps the `selectedWith` `WeakMap` keyed by the selected value, although the runner computes the facts | 1A's file, later |
| the differential has no early stop, no two-sided observation, and no exported tally | 1B | `compareOn` keeps its own counting loop beside the differential's | later |
| the differential counts cases, not elements | 1C DeepSeek | the running bound's element verdicts are visible only through their effect on cases | later |
| `Outcome` does not carry the kind of a refusal | 1D | five consumers test `p.claim.startsWith('preserves:')` on the failing part | a framework lane |
| a contract check that throws before recording itself is `fails/sampled` | 1D (probed), 1C (the consumer) | an unavailable GPU is `rejected` in the outcome and `undecided` only in `CudaCheckResult.status`, by the cause's type | open (section 12) |
| no helper for "the differential tally behind this evidence" | 1D | `workbench/checked.ts` and `tensor/cuda-contract.ts` each keep a local `tallyOf` | later |
| in-flight reuse is scoped to one compilation run | 3A | two overlapping runs with the same key evaluate twice; the differential's `IN_FLIGHT` is wider | 3B |
| no `reachableFrom` in `stdlib/graph` | 4B DeepSeek | four reachability loops stay; the admission condition (two one-liners) is not met | when a third client appears |
| the library's `BoundOp` repeats Tix's `Op` | 4C DeepSeek | eleven operator names in two places, because the layering test forbids the library importing a domain type | `stdlib/num`, if a second domain needs the union |
| `split-k` on fused sums | 4A′ (from the guide) | a fused sum is split and loses its mark after `contract` | 2C (F49) |

Three of these are the same observation from different sides: the runner computes more than it hands to an obligation (facts, premises, the kind of refusal), so domain code reconstructs it. The first two rows are the ones phase 3's 3B and phase 2's 2A already own.

## 11. What was measured

| Quantity | Value | Source |
|---|---|---|
| The intern guide | 9,057 words, about 7,900 prose; 20 findings in its section 9, 2 blocking (17 by the coordinator's count) | IRWB-083 diary step 2; the guide |
| Call-graph walks compared by the guide | 5,940 function graphs, 0 differences in callee sets | guide §6.3, probe 01 |
| `split-k` after `contract` | fused sums matmul 1 → 0, mlp 2 → 0, attention 2 → 0 | guide probe 02 |
| 1A: errors against the base build | 16 of 16 identical (8 cases, 2 drivers) in type, code, message, evidence, cause | IRWB-084 report §4 |
| 1A: runner cost | 1.949 ms (base) against 1.956 ms (lane) per application, +0.4%, load average 17 | IRWB-084 probe 03 |
| 1A: fact ids | unchanged | IRWB-084 probe 01 |
| 1A: monotonicity enumeration | every list of up to 3 checks under the precondition; more than 100 improvements | `tests/framework/c1-evidence.test.mjs` |
| 4A′: driver against the old loop | 585 term and table pairs, 23 rewrites, 0 differences | IRWB-085-A probe 01 |
| 4A′: driver overhead | 5–33% per statement, 2–4 µs per program, against about 20 ms per `inline` application | IRWB-085-B report |
| 4B: one call graph | `O2` 2,295 graphs, 3,298 call sites; `speed` 3,645 graphs, 3,287 call sites; 0 differences in sets, counts, cycles, both forms | IRWB-086-B probe 01 |
| 4B: SCC and reverse postorder | 0 differences in component indices, flags, order and frequencies on 2,295 and 3,645 functions | IRWB-086-B probe 02 |
| 4B: call-graph cost on chess-search | walk 0.81–2.7 ms, store form 0.57–1.1, cold value form 1.4–3.1; `Object.values` 0.84; `partsOf` about 5.9 | IRWB-086-B probe 03, diary step 4 |
| 4C: mutant formats | `u`: 158 violations; `eta`: 3; `eta = 0`: 5; `max` and `round`: 0, caught only by pins | IRWB-087-B probe 01 |
| 4C: binding cost | `+` 17.1 → 35.6 ns per call in a loop; end to end inside noise | IRWB-087-B probes 02, 03 |
| 1B: rule strengths | 110 rules, all proved: 40, 17, 21, 7, 3, 6, 16 by method | IRWB-089-A report §1 |
| 1B: parity | J1 100 of 100; tallies 286 of 286 (50 checks, 236 mutant comparisons) | IRWB-089-A probes 03, 04 |
| 1C: inconclusive elements in the corpus under `running` | 0 of 29,820 (780 cases) | IRWB-090-B probe 01 |
| 3A: `executeSteps` | 446 → 45 lines; runtime 1,122 → 1,270 | IRWB-091 report |
| 1D: string matches outside the framework | 12 code matches and 2 record digs → 0 behavioural matches | IRWB-092-B report §1 |
| 1D: tool output | `mutation-score` identical on two samples; `audit-preservation` 4,050 applications, identical | IRWB-092-B report §2 |
| Surface and lines | 448 → 459 names; 42,244 → 43,202 lines; `src/stdlib` 1,973 → 2,279 | lanes' reports; this report's count |
| Census after phase 1 | 457 symbols: 91 nobody, 151 framework only, 65 labs and tests, 28 tests, 122 a domain | IRWB-093 design §2 |
| Time from wave 3's end to its merge | about 12 hours | IRWB-083 diary step 5; commit times |

## 12. Open questions

- **Is a check that throws before recording itself a refutation?** `contractSteps` says yes (`fails/sampled`), and so the GPU that cannot run is `rejected` in the application's outcome, while the round's own vocabulary says a check that could not run is `unknown`. Changing it is a one-line framework change with a consumer, `cuda-contract.ts`, that today compensates by the cause's type.
- **Should `Outcome` say what refused?** 1D's five copies of the claim-prefix test are the evidence for a `refused: 'ensures' | 'preserves'` field.
- **Which comparisons are sound?** The design argues that a counterexample under the `running` rule is a proof of failure; phase 1 kept every differential `fails` sampled, so `all`'s corrected `fails` row has had no proved differential refutation to act on.
- **What should `split-k` do with a fused sum?** Leave it alone, or split it and keep the mark on the inner sum. 2C must choose, and the pinned test is the one to change.
- **Is a block decided by its function's samples a block-level claim?** Report 17 raised it; 1B moved J1 onto `byParts(firstDecided(symbolic, sampled))` without changing the answer, and the three sampled functions on the corpus (lz-roundtrip, regex-nfa, sha-chacha) are where it matters.
- **Are decisions D4, D5 and D8 the user's?** The coordinator read "go ahead as you suggest" as accepting the design's recommendations as working defaults, and phase 1 implemented D4, D5 and D8 on that reading. The IRWB-079 task list still shows "User decisions D1–D9" open.
- **Can fused mode be cheap?** Phase 0's fused cost excess (1.42× by sum, 1.25× by geometric mean against `lowerImageValidated`) is untouched by phase 1; it is phase 2's first profiling target.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]] (report 17: the design, the law tests, the census, the spike, and the five corrections phase 1 starts from)
- [[PROJECT REPORT - IR Workbench - Round 6 - Exact Selection Checking, the Meaning Check's Cost, Split-K and FMA Contraction - A Technical Deep Dive]] (report 16: J1, whose fallback 1B moved onto the combinators; T10 and T11, whose `split-k` and `contract` meet in 4A′'s fused-sum decision)
- [[PROJECT REPORT - IR Workbench - Round 5 - Incremental Checking, a Checked Backend, Equality Saturation and a Derived Error Bound - A Technical Deep Dive]] (report 15: the query runtime on the checking path, and the running error bound 4C moved)
- [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]] (report 14: the runner, the baselines and the acceptance this round reuses)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):
- **IRWB-083:** the intern guide (`ttmp/2026/11/28/IRWB-083--*/design-doc/01-intern-guide-evidence-in-the-framework-and-the-library-moves-of-phase-1.md`), the coordinator's diary (`reference/01-diary.md`, steps 1–5) and the guide's two probes in `scripts/`;
- **the round's design:** `ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, sections 4.3, 4.5, 7, 12, 13.1 and 13.2;
- **the merged cells:** IRWB-084 (1A), IRWB-085-A (4A′), IRWB-086-B (4B), IRWB-087-B (4C), IRWB-089-A (1B), IRWB-090-A (1C), IRWB-091 (3A), IRWB-092-B (1D), each in `ttmp/2026/11/28/` with a design note, a diary, a report and its probes;
- **the unmerged cells:** IRWB-085-B, IRWB-086-A, IRWB-087-A, IRWB-089-B, IRWB-090-B and IRWB-092-A, on the branches `c1-*` and `c1w2-*`, `c1w3-*`, with worktrees under `.claude/worktrees/`;
- **the code:** `src/framework/check/evidence.ts` and `application.ts`, `src/framework/passes/outcome.ts` and `transformation.ts` (`runApplication`), `src/framework/core/runtime.ts`, `src/stdlib/term/rewrite.ts`, `src/stdlib/graph/scc.ts`, `src/stdlib/num/error-bound.ts`, `src/typed/rules/verify.ts`, `src/tensor/contract.ts`; the tests `tests/framework/c1-evidence.test.mjs`, `query-steps.test.mjs`, `tests/typed/c1-typed-evidence.test.mjs`, `outcome-consumers.test.mjs`, `tests/tensor/evidence.test.mjs`, `cuda-outcome.test.mjs`;
- **the cleanup:** `ttmp/2026/11/29/IRWB-093--*/` (design, census, lanes K1–K4);
- **BACKLOG.md:** F47 to F51, with F49 carrying the fused-sum choice for 2C and F51 the reason 4D was deferred.
