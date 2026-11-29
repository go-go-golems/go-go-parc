---
title: "Consolidation cleanup: shrinking the framework before phases 2-4"
aliases:
  - IR Workbench, report 19
  - IR Workbench consolidation cleanup (IRWB-093 to IRWB-098)
tags: [project, compiler, ir, framework-design, refactoring, agents]
type: project
status: active
created: 2026-11-29
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-093
tickets: [IRWB-093, IRWB-094-A, IRWB-094-B, IRWB-095, IRWB-096, IRWB-097-A, IRWB-097-B, IRWB-098]
branch: research/r5
git_tags: [k-base, k-merged, k-done]
base_revision: 5d0b369
merged_revision: df6aeba
source_revision: 715cf80
done_revision: cf7d72e
bookkeeping_revision: 36881ab
---

# Consolidation cleanup: shrinking the framework before phases 2–4

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after a check has established that it means what its input meant, and it records how each entity of the input became entities of the output. Two compilers run on the framework and serve as its test cases: **Typed**, a small scalar language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA. A third client, `src/labs/`, holds the framework's tutorials and experiments.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Phase 1 - Evidence in the Framework, Typed and Tix Adopt It, and Three Library Moves - A Technical Deep Dive]], ended with phase 1 of the consolidation round merged and the framework *larger* than when the round began: 459 exported names against a target of at most 269. This report covers what happened next, the cleanup ticket IRWB-093 and its cells IRWB-094 to IRWB-098, on the branch `research/r5`. Three tags mark it. `k-base` (`5d0b369`) is the start, the commit that merged phase 1 and wrote the cleanup's design. `k-merged` (`df6aeba`) is the four lanes merged. `k-done` (`cf7d72e`) is the follow-up merged. The last commit that changes source is `715cf80`, and the coordinator's last bookkeeping commit is `36881ab`, 21 commits after `k-base`.

The cleanup asked one question, and answered it with four lanes: **which of the deletions that the round had planned for its last phase depend on nothing that is still to be built?** Section 1 explains the question and the test that answers it, and what was protected from the answer. Section 2 is the census that selected the candidates, and what a census of this kind cannot see. Section 3 lays out the lanes. Sections 4 to 7 take the lanes one at a time: the old pass spelling (K1), the labs-only contract surface (K2), the strategy interpreter (K3, with its follow-up IRWB-098), and the sweep of dead exports, duplicate names and shims (K4). Section 8 collects the numbers, section 9 explains how the cleanup was run, and section 10 says what remains between 384 names and 269. Sections 11 and 12 list the measurements and the open questions.

> [!summary]
> - **Half of phase 5 ran early, because nothing replaced it.** The old pass spelling, the labs-only contract surface, the plan node kinds no domain builds, and the dead exports, duplicate names and shims all had their replacements already, or needed none. The bridge, the compatibility views, the private caches and the hand-written compositions wait for phases 2 and 3, and phase 2's inputs were protected.
> - **The framework's exported names fell from 459 to 384, and its lines from 13,181 to 12,199.** The lanes removed 8 (K1), 21 (K2), 16 (K3) and 26 (K4) names, each measured alone against `k-base`, and the follow-up 4 more; the per-lane counts sum to the merged total, so no name was removed twice. Every suite passes, the 30 GPU tests included, and the baselines show no differences.
> - **Two lanes found that the brief was partly wrong, and the code was the authority.** The v6 transaction path was the runner's own contract check, so K2 folded it into `verifyTransformationSteps` rather than deleting it. The interpreter had 13 node kinds, not 19, and one of the "unused" kinds had a consumer that no builder census could see: a `case 'parallel':` in the workbench's plan renderer.
> - **The comparisons turned on one property each.** K1's two cells built the same change; K4's two cells looked the same by diffstat, but one renamed the duplicate names in the framework and then aliased them back to the old names in labs, which kept the duplicate the lane existed to remove. The other cell's tests for the deleted shims were better, and were merged on top.

## 1. Why the framework could shrink before phases 2–4

### 1.1 The measure the round set itself

The consolidation round (IRWB-079) is a rewrite of the framework around six core concepts, done in place, without changing what either compiler produces. Its design measures progress by deletion (section 7.1): at least a third fewer exported names in `src/framework` than at the start, which the design put at 404, so at most 269; and fewer lines in `src/framework`, `src/typed` and `src/tensor`. A `todo` test in `tests/framework/c0-laws.test.mjs` encodes the first target, `exportedNames() <= 269`, and fails on purpose until it holds.

The round's discipline makes the count rise before it falls. Every phase follows three moves in order: **add** the new form beside the old, **adopt** it in each domain with one disjoint set of files per lane, and **delete** the old form once no caller is left. The baselines (below) stay byte-identical through all three. Phases 0 and 1 added and adopted; deletion was scheduled for phase 5, after phases 2 to 4. So after phase 1 the count stood at 459, and the user asked: *"can we shrink the framework already? or are phase 2-4 necessary first?"*, and after the coordinator's answer, *"ok, then cleanup now."* (IRWB-093 diary, step 1).

Two terms recur. An **exported name**, for the round's count, is what `c0-laws.test.mjs`'s `exportedNames()` counts: per `.ts` file under `src/framework`, the distinct names declared with `export const|let|function|class|interface|type|enum` or listed in an `export { … }` clause. An `export * from` line counts nothing, so a barrel that re-exports a module adds no names, and a re-export shim made of `export *` lines is invisible to the count. The **baselines** are the round's regression oracle: `ttmp/2026/11/27/IRWB-039--*/scripts/02-baselines.mjs check` recomputes, for every corpus program, the RV32 image hash, byte size and instruction counts, the edit records per pass, the CUDA source hashes and the `optimizeTix` revisions, and compares them against a recorded file. It must print `no differences`. It also times one pass application, a line marked informational and never compared; that line matters in section 4.4.

### 1.2 The test: does anything still have to be built?

Phase 5 of the design (IRWB-079 §7.2) has four lanes: 5A deletes the earlier pass spelling, 5B the strategy bridge and the domain registries (turning `applyTransformation*` and `execute*` into `run` and `runSync`), 5C the unused surface by the census, and 5D the compatibility views that phase 1 kept (`CheckResult`, `Assurance`, `assuranceOf`). They were placed last because a deletion is safe only once nothing calls the deleted thing, and the callers are moved by phases 2 and 3.

That reasoning holds for some of phase 5 and not for the rest. The cleanup's design (IRWB-093 §1) applies one test to each deletion: **a deletion can happen early only if nothing that replaces it still has to be built.** If the replacement exists (or the deleted thing has no user that needs one), the deletion can run now; if the replacement is phase 2's or phase 3's work, the deletion waits for it.

| Deletion | Its replacement | Waits for |
|---|---|---|
| the old pass spelling: `PassSpec`, `PassLike`, `asTransformation`, `definePass`, `applyPass`, `applyNativePassSync`, `gatedBy` (5A) | `transformation` and `applyTransformation`, which exist since v7 | nothing |
| effects, objectives, the v6 transaction path (`beginTransformation`, `TransformationTransaction`) (part of 5C, decision D7) | none needed: no domain uses them; labs and tests do | nothing |
| the six plan node kinds no domain builds (part of 5C, with split S3) | none needed: the domains build plans from `sequence`, `attempt`, `apply`, `fork`/`chooseBest`, `repeatUntilStable` and `require` | nothing |
| dead exports, duplicate type names, the two dataflow re-export shims (part of 5C) | none needed: a name no file imports can lose its `export`; a duplicate name is a rename; the shims' target is `src/stdlib` | nothing |
| the bridge and domain registries; `applyTransformation*` and `execute*` as `run`/`runSync` (5B) | `run` and `seq` | **2A** |
| `CheckResult`, `Assurance`, `assuranceOf` (5D) | the consumers reading `Evidence` | **2A, 2C and the workbench** |
| the private caches of `differential.ts`, the nine memo maps, the paired v6 contracts | queries keyed by tracked reads, content-identified definitions | **3B, 3C** |
| the two hand-written backend compositions; Typed's pipeline loops | `seq` | **2B, 2D** |

The table splits phase 5 roughly in half, and the halves differ in kind. The first four rows remove things that were already *dead or duplicated*: code with no domain user, or a second spelling of something the framework already had. The last four rows remove things that are *live*, because domain code reaches them today, and that only stop being needed when phase 2 or 3 builds the form that replaces them. The cleanup is the first half. The second half is the payoff of phases 2 and 3, and stays there.

### 1.3 What was protected, and why

A census of unused names (section 2) cannot distinguish dead code from code that has not been adopted yet, and phases 0 and 1 built exactly such code. Two groups were therefore declared protected in the design (§2) and in every brief:

- **Phase 2's inputs.** `src/framework/strategy/chain.ts` (the spike's `seq`, `run`, `Certificate`), `src/framework/relation.ts`, `src/framework/check/*` and `src/framework/passes/outcome.ts`. Their names are unused because phase 2, which adopts them, has not run. At `k-done` these five files hold 50 of the 384 exported names (17 in `chain.ts`, 15 in `check/evidence.ts`, 11 in `check/application.ts`, 5 in `relation.ts`, 2 in `outcome.ts`; this report's count, with the `c0-laws` rule applied to the files at `k-done`).
- **Test-only entry points that test real behaviour.** For example `differentialStats` and `setDifferentialReuse`, which the meaning-check tests use to observe the differential's cache. The rule: a tests-only name stays unless the test exists only to test the thing being removed.

The design also limits what a lane may do with what it keeps (§3). A lane moves code; it does not rewrite it. The baselines print `no differences`, every suite passes, `npm run check` is clean and `node tools/build-site.mjs` builds. A changed test is reported with its before and after, and may change only names, import paths and call shapes, never what it asserts. A candidate from the census is deleted, or loses its `export`, only when `tsc` and the suites still pass without it. What labs use and no domain uses moves to `src/labs/` with its users, or labs are ported to the framework's current API, and labs' tests pass. Each lane reports the exported names and the lines of `src/framework` before and after, and the census's "nobody" count for its files.

## 2. The census

### 2.1 How a symbol is found

The candidates came from a census of imports, first written by phase 0's lane 0B (IRWB-080, Codex Terra low) and re-run by the coordinator on the merged branch after phase 1 (`IRWB-093/scripts/01-census.mjs`, a copy that writes into the cleanup ticket's `various/`). It is 120 lines of TypeScript-compiler API, and its unit is the **defining symbol**: one row per declaration in `src/framework` or `src/stdlib`, however many barrels re-export it.

The script builds one TypeScript program over every `.ts`, `.mjs` and `.js` file under `src/`, `tests/` and `tools/` (352 files at `k-base`, by IRWB-096's diary). Tests import the built `dist/` tree, so the module resolver is wrapped to read `/dist/` as `/src/`, and a test's import resolves to the source declaration. For each module in the library directories it asks the checker for the module's exports and follows each alias (`checker.getAliasedSymbol`) to the symbol that declares it; that symbol is the row. It then visits every file and records a *user* of a row for each of these:

- a named, default or `import … =` import whose symbol resolves to the row;
- a destructured dynamic `import()` or `require()` of a string literal, matched by name against the imported module's exports;
- a property access or element access with a literal name, when the checker resolves it to the row.

A user is recorded by its **area**, the first two path segments for files under `src/` (`src/typed`, `src/labs`, …) and the first segment otherwise (`tests`, `tools`). A use inside the defining file does not count. The output, `various/02-census.json`, holds 583 rows, of which 457 are defined in `src/framework`.

### 2.2 The five classes

The cleanup's design classifies the 457 framework symbols into five classes. The design states them in words; the rule below, applied to `02-census.json`, reproduces all five of its numbers (this report's check):

```text
users(s)    = the set of areas that hold a file using s, other than s's defining file
external(s) = users(s) − { src/framework, src/stdlib }

class(s) = nobody          if users(s) = ∅
           framework only  if external(s) = ∅
           domain          if external(s) contains src/typed, src/tensor or src/workbench
           tests only      if users(s) = { tests }
           labs and tests  otherwise (labs, conformance, tools and tests, in any mix)
```

| Class | Meaning | Symbols at `k-base` |
|---|---|---:|
| nobody | no file outside the defining file uses it | 91 |
| framework only | only other framework or library modules use it | 151 |
| labs and tests | no domain uses it; labs, tools or tests do, possibly with framework modules | 65 |
| tests only | tests use it and nothing else does, not even another framework module | 28 |
| domain | at least one of Typed, Tix or the workbench uses it | 122 |

Two details of the rule matter for reading the numbers. "Tests only" is strict: a symbol that tests and another framework module both import falls into the "labs and tests" class, so 41 symbols have tests as their only *external* users but only 28 are "tests only". And the census script's own `category` column does not separate the first two classes: it writes `no external users` for both, which K2's diary noted when it wrote a per-file summary (`IRWB-095/scripts/02-file-census.mjs`) that derives the design's classes from the `users` field.

The classes map onto actions. A **nobody** symbol either loses its `export` (if its own file still uses it) or is deleted (if nothing does). A **framework only** symbol is used and stays. A **labs and tests** symbol is the candidate for a move to `src/labs/` or a port of labs. A **tests only** symbol stays if its test covers real behaviour. A **domain** symbol is out of the cleanup's reach.

### 2.3 What the census cannot see

The census states its own caveats: computed and dynamic uses are listed but not resolved (2,189 computed accesses at head), and a type imported only to be re-exported counts as used. So it selects candidates, and each lane confirms each deletion with the compiler and the suites. The lanes found four further blind spots, each of which mattered once:

1. **Files outside its roots.** The census scans `src/`, `tests/` and `tools/`. The baselines script lives in a ticket folder, `ttmp/2026/11/27/IRWB-039--*/scripts/`, and its timing loop called `applyNativePassSync`. No census row recorded that user, and the first run of the oracle after K1 crashed (section 4.4).
2. **Consumers that are not builders.** The census's table of strategy node kinds counts calls to the builder functions in `strategy/builders.ts` and literal `kind: '…'` properties outside the framework. A `switch` over `node.kind` with a `case 'parallel':` label is neither, and the workbench's plan renderer has one (`src/workbench/workbench.ts:797`). The compiler found it when K3 deleted the kind (section 6.4). K3's diary puts the distinction in one sentence: "Zero domain builder calls and zero domain consumers are different."
3. **A count that moves under the lane's own edits.** K4's DeepSeek cell removed a dead import of `CacheExplanation` from `core/runtime.ts`, which made `CacheExplanation` a new "nobody" row. It could not then lose its `export`, because two methods whose return types are inferred (`Queries.compare` and `CompilationRun.explainCache`) mention it, and declaration emit must name it from another module: `tsc` refuses with `TS4053 … but cannot be named`. The after count must therefore come from a re-run census, not from subtracting.
4. **Different units.** The census counts defining symbols; the round's target counts exported names per file. One symbol re-exported under two names is one census row; one file's `export { a, b }` is two names; an `export *` shim is no names at all. K3 measured both and reported both: −16 exported names, −18 "nobody" rows in its files.

### 2.4 The census at the end

Re-running a copy of the census on the tree at `36881ab` (this report's run; the copy writes into a scratch directory and resolves `typescript` from the repository's `node_modules`) gives 379 framework symbols, against 457 at `k-base`:

| Class | `k-base` | `36881ab` |
|---|---:|---:|
| nobody | 91 | 32 |
| framework only | 151 | 132 |
| labs and tests | 65 | 72 |
| tests only | 28 | 22 |
| domain | 122 | 121 |
| **total** | **457** | **379** |

The one domain symbol that left is `PassLike`, which `src/tensor/index.ts` imported until K1 retyped `tixAlgorithm`. Of the 32 "nobody" rows that remain, 15 are in protected files (10 in `strategy/chain.ts`, 3 in `check/evidence.ts`, 2 in `check/application.ts`). The other 17 are types that exported signatures mention (`TransformationOptions`, `EnsuresContext`, `Obligations` in `passes/transformation.ts`; `Separation`, `SeparableAnalysis`, `PartsReport` beside `separable` in `analysis-manager.ts`) and a few functions (`runApplication`, `metricsAlgorithm`, `undeclaredWrites`, `executeSteps`). The "labs and tests" class grew because K2 and IRWB-098 made labs import framework names they had reached through framework functions before (`ContractError`, `PreparedTransformation`, `registerStrategyLeaf`, `StrategyFault`).

## 3. The lanes

The design (§4) split the early half of phase 5 into four lanes with **disjoint source files**, so that their cells could run in parallel worktrees from one base and be cherry-picked onto one branch. Test files that mention two lanes' names were allowed to conflict textually; the coordinator would resolve those at merge. A lane that found it needed a file outside its set was to stop and report.

| Lane | Ticket | What | Owns | Cells (merged in bold) |
|---|---|---|---|---|
| K1 | IRWB-094-A, -B | delete the old pass spelling (design lane 5A) | `passes/define-pass.ts`, `transformation.ts` (the old spelling), `index.ts`, `bridge.ts` (the parameter type); `tensor/index.ts` (`tixAlgorithm`); two tools (call sites); the tests' mentions | **Codex Sol medium**, Pi GLM 5.3 high |
| K2 | IRWB-095 | effects, objectives and the v6 transaction path out of the framework (5C, D7) | `contracts/analysis-manager.ts`, `definitions.ts`, `types.ts`, `effects.ts`, `index.ts`; `src/labs/*`; the tests that use the moved names; `tests/labs/` | **Opus** |
| K3 | IRWB-096 | the strategy interpreter as a table of handlers, without the unused kinds (5C, S3) | `strategy/interpreter.ts`, `ir.ts`, `builders.ts`, `validation.ts`, `editing.ts`, `index.ts` (not `chain.ts`); new files in `src/labs/`; the strategy tests | **Codex Astra medium** |
| K4 | IRWB-097-A, -B | dead exports, duplicate names, the dataflow shims (5C) | `core/*`, `ir/*`, `dataflow/*`, `contracts/differential.ts`; importers' import lines | **Pi GLM 5.3 high**, Pi DeepSeek Flash xhigh (two test files merged) |
| K3 follow-up | IRWB-098 | `verify` and `checkpoint` to labs, `parallel` deleted | the strategy files; `src/labs/`; `workbench.ts` (one case label); the strategy README | **Opus** |

The cell choices follow the design's reasons (§5): K1 is wide and mechanical, so two execution cells; K2's labs decision is a judgement in a 2,143-line file, so Opus; K3 is an interpreter refactor with an extension point, so a Codex design cell; K4 is many small independent edits, so two cheap cells. "GLM 5.3 high" is a Pi cell running GLM 5.3 at high effort, "DeepSeek Flash xhigh" a Pi cell running DeepSeek Flash at extra-high effort; Sol and Astra are Codex configurations. The briefs (`IRWB-039/scripts/27-write-briefs-k.py`) gave three hours, four for K2, and added three standing rules to every brief: write the design note before changing code and commit it first; put probes in the ticket's `scripts/`; never kill processes by name, never `git stash`, and do not run the GPU tests.

```mermaid
flowchart LR
  B["k-base 5d0b369<br/>phase 1 merged, IRWB-093 design, census, briefs"]
  subgraph cells["six cells, one worktree each, from k-base"]
    K1A["K1-A Sol"]
    K1B["K1-B GLM"]
    K2["K2 Opus"]
    K3["K3 Astra"]
    K4A["K4-A GLM"]
    K4B["K4-B DeepSeek"]
  end
  S["scored with 07-score-lanes.sh<br/>two-cell lanes compared file by file"]
  M["k-merged df6aeba<br/>cherry-picks K2, K3, K4-A, K1-A<br/>+ coordinator: oracle port, K4-B tests"]
  F["IRWB-098 Opus<br/>from k-merged"]
  D["k-done cf7d72e<br/>384 names"]
  B --> K1A & K1B & K2 & K3 & K4A & K4B
  K1A & K1B & K2 & K3 & K4A & K4B --> S --> M --> F --> D
  style M fill:#e8f0ff
  style D fill:#e8f0ff
```

## 4. K1: the old pass spelling

### 4.1 What the old spelling was

Since v7, a transformation is written with `transformation({...})` and applied with `applyTransformation` or `applyTransformationSync`. Its fields have one meaning each: `prepare` computes the candidate, `eligible` decides whether the transformation applies to this revision, and `obligations` holds what must be checked: `requires` before, `ensures` after, `preserves` for the analyses the transformation claims to keep. Before v7 the same thing was a **pass**, written with `definePass({...})` in a spelling where the body was `run`, the eligibility check `legal`, the claims `preserves` beside the body, and the one checking contract `contract`. v7 kept the old spelling alive as a constructor and two wrappers over the one runner, and `transformation.ts` carried the adapter that converted one spelling into the other:

```ts
// src/framework/passes/transformation.ts, at k-base (deleted by K1)
export type PassLike<S, N extends Needs = Needs, P = unknown> =
  | Transformation<S, N, P>
  | (Partial<TransformationSpec<S, N, P>> & PassSpec<S, N, P>);

const EARLIER = ['run', 'legal', 'preserves', 'contract'] as const;
export function asTransformation<S, N extends Needs, P>(pass: PassLike<S, N, P>): Transformation<S, N, P> {
  if (!EARLIER.some(k => k in pass) && isTransformation(pass as Transformation<S, N, P>))
    return pass as Transformation<S, N, P>;
  const { run, legal, preserves, contract, ...rest } = pass as Partial<TransformationSpec<S, N, P>> &
    PassSpec<S, N, P>;
  if (legal !== undefined && typeof legal !== 'function')
    throw new Error(`Pass ${rest.id}: legal must be a function`);
  if (run === undefined && rest.prepare === undefined) throw new Error(`Pass ${rest.id} needs run`);
  return transformation<S, N, P>({
    ...rest,
    relation: rest.relation ?? 'exact',
    prepare: run ?? rest.prepare!,
    eligible: legal ?? rest.eligible,
    obligations: {
      requires: rest.obligations?.requires,
      ensures: contract ? [contract] : rest.obligations?.ensures,
      preserves: preserves ?? rest.obligations?.preserves,
    },
  });
}
```

`PassLike` is the important type. It accepts a transformation, an old-spelling pass, or a transformation with old-spelling fields laid over it (`{ ...pass, run }`, `{ ...pass, preserves }`), which is how tests built variants of a pass. Every entry point that took a `PassLike` called `asTransformation` first. The three entry points were `definePass` (the constructor, `asTransformation` of a `PassSpec`), `applyPass` (`applyTransformation` with the old option names `contract` and `contractInputs`) and `applyNativePassSync` (`applyTransformationSync` with a caller-supplied gate function as the third argument).

The design counted the users: one source caller (`src/tensor/index.ts`, `tixAlgorithm(pass: PassLike<Module>)`), two tools (`tools/mutation-score.mjs` and `tools/mutation-score-candela.mjs`), and "about 107 mentions in 27 test files". Both cells measured it on the code: 19 test files (K1-A counted 108 mentions including comments). K1-B traced the design's 27 to its counting method, which included source files and grep hits on `TypedPassSpec`, a Typed type of a different name.

### 4.2 Replace versus append

The port would be a rename if the old and new entry points meant the same thing. They do not, in one respect, and the respect is the whole difficulty of the lane. The old entry points named *the* gate of an application: `applyPass`'s `contract`, `applyNativePassSync`'s third argument and the bridge's `contract` option all went through `gatedBy`, which **replaced** the transformation's own `ensures` obligations:

```ts
// src/framework/passes/transformation.ts, at k-base (deleted by K1)
export function gatedBy<S, N extends Needs, P>(t: Transformation<S, N, P>, gate: Ensures<S, P> | undefined) {
  return gate ? { ...t, obligations: { ...t.obligations, ensures: [gate] } } : t;
}
```

The new entry point's option of the same purpose **appends**. Its documentation says so: `TransformationOptions.ensures` holds "obligations of this application, after the transformation's own". The difference is observable whenever the transformation has an `ensures` of its own. Tix's passes do: each carries `tixMeaning`, the meaning gate, which needs `inputs.origin`. An appended gate would run `tixMeaning` first, and a test that passed no origin would fail for a reason unrelated to what it tests. The tensor tests go further: `checked(sum, splitPass, 'exact')` judges a pass declared under `tolerance` with an `exact` caller gate, so it cannot be ported to "the pass's own gate with other inputs" either. Typed's passes declare no `ensures` of their own, and there appending is the same as replacing.

So the faithful port replaces the obligation explicitly. In the bridge, which keeps its `contract` option because `optimizeTix` relies on it, the merged cell inlined `gatedBy`'s three lines:

```ts
// src/framework/passes/bridge.ts, at k-done
export function passAlgorithm<S>(pass: Transformation<S, Needs, any>, options: BridgeOptions = {}): StrategyAlgorithm {
  const t = options.contract
    ? { ...pass, obligations: { ...pass.obligations, ensures: [options.contract] } }
    : pass;
  // …
```

Both cells reached the same conclusion independently (K1-A's design note: "The existing application option `ensures` appends checks, so it would run checks that those calls previously replaced"; K1-B's diary step 1, the Tix case above). The rest of the deletion is mechanical. `PassSpec` survived only as a bag of field types for `TransformationSpec`, which now declares `ir: IRType<S>`, `adapter: IRAdapter<S>` and `writes` directly. The deleted code is `PassSpec`, `PassLike`, the `EARLIER` list, `asTransformation`, `definePass`, `gatedBy`, `applyPass`, `applyNativePassSync`, and an eighth exported name the brief did not list, `ApplyOptions`, `applyPass`'s options interface, which nothing else used. `publishAccepted` and `Held` in `define-pass.ts` stay, because the runner uses them. `tixAlgorithm` takes a `Transformation<Module>`.

### 4.3 The tools and the tests

The two tools needed only the rename: neither passed a `contract`, and `applyPass` without a `contract` was the same call as `applyTransformation`. Both cells showed the tools' output unchanged on a sample. K1-A compared full stdout, stderr, JSON and JSONL with run-dependent timing and memory removed (`scripts/02-compare-evidence.mjs`): `mutation-score` on `strength`, 3 of 3 default-gate kills before and after; `mutation-score-candela` on `acosf`, 48 of 60 before and after. K1-B ran `--projects start-here`, 55 sites and 42 of 55 killed on both sides.

The 19 test files changed in four patterns: `definePass({…, run, legal})` became `transformation({…, relation: 'exact', prepare, eligible})`; `{ ...pass, run }` overlays became `{ ...pass, prepare }`; top-level `preserves` overlays moved under `obligations`, because the new spelling ignores a top-level `preserves`; and every call that named a gate became an explicit replacement of `obligations.ensures`. One test in `native-pass-sync.test.mjs` shows all four:

```js
// tests/framework/native-pass-sync.test.mjs, before (k-base)
const pass = definePass({ id: 'increment', /* … */ run: () => ({ native: { n: 2 } }) });
const gate = (a, b) => ({ ok: a.value.n + 1 === b.value.n });
assert.equal(applyNativePassSync(pass, before, gate).artifact.value.n, 2);
assert.throws(() => applyNativePassSync(pass, before, () => ({ ok: false })), /contractRejected/);
assert.throws(() => applyNativePassSync({ ...pass, preserves: [{}] }, before, gate), /analysis manager/);

// after (k-done, K1-A)
const pass = transformation({
  id: 'increment', /* … */ relation: 'exact',
  prepare: () => ({ native: { n: 2 } }),
  obligations: { ensures: [{ id: 'gate', check: ({ before, candidate }) => ({ ok: before.value.n + 1 === candidate.value.n }) }] },
});
assert.equal(applyTransformationSync(pass, before).artifact.value.n, 2);
assert.throws(() => applyTransformationSync(
  { ...pass, obligations: { ...pass.obligations, ensures: [{ id: 'gate', check: () => ({ ok: false }) }] } }, before),
  /contractRejected/);
assert.throws(() => applyTransformationSync({ ...pass, obligations: { ...pass.obligations, preserves: [{}] } }, before),
  /analysis manager/);
```

One assertion's text changed, and both cells reported it: a test that checked the constructor's rejection of a non-function `legal` now checks the same invalid value under `eligible`, and expects `/eligible must be a function/` instead of `/legal must be a function/`. The scorer's count of removed assertion lines in the defect tests is 1 for both cells, which is this line. The merged cell's 19 changed test files pass 107 tests.

### 4.4 The oracle that used the old spelling

Both cells' first run of the exact acceptance command failed. The baselines script, which every lane of the round must leave unchanged, ended with a timing probe written in the old spelling:

```js
// ttmp/2026/11/27/IRWB-039--*/scripts/02-baselines.mjs, at k-base, lines 66-73
{
  const { applyNativePassSync } = await imp('dist/framework/passes/index.js');
  const { inlinePass } = await imp('dist/tensor/passes.js');
  const p = T.compileTix(readFileSync(resolve(tdir, 'attention', 'main.tix'), 'utf8'));
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) applyNativePassSync(inlinePass, p.current, () => ({ ok: true }));
  out.timing.inlineAttentionMs = +((performance.now() - t0) / 50).toFixed(3);
}
```

The script recomputes all the compared quantities first, then runs this loop, then compares. After K1, the destructured `applyNativePassSync` is `undefined`, the loop throws `TypeError: applyNativePassSync is not a function` at line 71, and the comparison never runs. The census had not listed this user because the script lives under `ttmp/`, outside its roots (section 2.3). The lane scorer (`04-score-cell.sh`) counts every line of the oracle's output that does not start with `no differences`, so it recorded the eight lines of the stack trace as "8 baseline differences" for both cells.

Both cells did what the rules require of a read-only oracle: they left it alone and ran a ticket-local copy in which only the timing loop was ported (K1-A `scripts/04-baselines.mjs`, K1-B `scripts/02-baselines-check.mjs`), against the coordinator's unmodified `main.json`. Both printed `no differences`. The coordinator then ported the loop in the original at merge (`df6aeba`), with the same always-accepting gate expressed as a replacement:

```js
// the same block, after df6aeba
const { applyTransformationSync } = await imp('dist/framework/passes/index.js');
// …
const unchecked = {
  ...inlinePass,
  obligations: { ...inlinePass.obligations, ensures: [{ id: 'gate', check: () => ({ ok: true }) }] },
};
for (let i = 0; i < 50; i++) applyTransformationSync(unchecked, p.current);
```

The comparison code is unchanged, and the timing line is never compared, so the port cannot change the oracle's verdict. The coordinator's diary records the cause in one line: "The cause was my own oracle script calling the API the lane deletes."

### 4.5 Two cells, near-identical

| | K1-A, Sol medium (merged) | K1-B, GLM 5.3 high |
|---|---|---|
| exported names | 459 → 451 | 459 → 451 |
| lines of `src/framework` | 13,181 → 13,053 | 13,181 → 13,061 |
| `src/` diff against `k-base` | 4 files, +19 −147 | 4 files, +25 −145 |
| `writes` type in `define-pass.ts` | `TransformationSpec<unknown, Needs>['writes']`, `Pick<TransformationSpec, 'writes' \| 'id'>` | the structural type written inline |
| gate replacement in tests | an explicit `obligations` spread at each call | a three-line local `gated(pass, gate)` helper in seven test files; Typed's calls pass `ensures: [contract]` in the options, where appending equals replacing |
| census "nobody" in the lane's files | 14 of 55 → 12 of 47 | 32 → 28 "no external users" rows in `passes/` (the census's merged column) |
| tools' output | identical on two samples | identical on two samples |
| baselines | `no differences` on a ported copy | `no differences` on a ported copy |

The coordinator's diary describes the two source diffs as differing "in comments and in type spelling only", and judges A "the tighter of the two". The source diff between the two branch heads bears that out, with one addition: A also removed three imports that the deletion left unused in `define-pass.ts` and corrected a doc comment that still said "used when `run` returns nothing", both of which B left. The tests differ more (147 lines added and 146 removed between the two heads), in the way the table shows: B's `gated` helper is a shorter port, A's spreads repeat the replacement at each site. Both removed the old-spelling assertions by porting them, not by deleting the checks.

## 5. K2: the labs-only contract surface

### 5.1 The brief's premise, checked

Before v7's runner, the framework had a contract layer (the "v6" layer) whose central object is `AnalysisManager`, in `src/framework/contracts/analysis-manager.ts`. It caches analyses, holds facts and proofs, checks preservation and correspondences, and records executions. It also had a **transaction path**: `beginTransformation` opened a `TransformationTransaction` after checking the contract's preconditions; a body could then run in the transaction's context, read versioned resources and stage writes; and `verify` checked the postconditions on the body's outputs and returned a `PreparedTransformation`, a handle with `commit`, `rollback` and `fail`. Two further features rode on it: **effects** (declared resource reads and writes, with a resource port that commits staged writes atomically) and **objectives** (an analysis with a finite-number check, evaluated by `evaluateObjective`).

The brief said these had no domain user, which the census confirmed, and that "the runner discharges contracts through `verifyTransformationSteps` and the publication handle (lane 1A), not through the transaction path", asking the cell to confirm this before deleting. The cell's design note found the premise **half right**. The runner does call `manager.verifyTransformationSteps(…, { deferCommit: true, invocationId })` (`check/application.ts:294`). But at `k-base` that function was written *on* the transaction path:

```ts
// src/framework/contracts/analysis-manager.ts, at k-base, lines 2051-2066
*verifyTransformationSteps<I extends Ports, O extends Ports>(
  before: PortValues<I>, after: PortValues<O>, contract: TransformationDefinition<I, O>,
  correspondence: readonly Correspondence[] = [], options: ExecutionOptions = {},
): Steps<PreparedTransformation<O>> {
  before = immutable(before);
  after = immutable(after);
  correspondence = immutable(correspondence);
  options = immutable(options);
  const transaction = yield* this.beginFrom(contract, before, options);
  const prepared = yield* transaction.verifySteps(after, correspondence, { cached: options.cached });
  if (!options.deferCommit) prepared.commit();
  return prepared;
}
```

`beginFrom` (362 lines, from line 1661) checks the preconditions and builds the transaction; its inner `verifySteps` (162 lines, from line 1856) checks the postconditions and builds the handle. They are the runner's contract check, not dead code. What the runner never used is the transaction as an object *handed to a caller between the two halves*: `beginTransformation`, the `TransformationTransaction` interface, the body context, `settle`, `importBodyDependencies`, the transaction's second `verify`, and `execute`, which ran a definition's own `run` body inside that context and cached it. Those exist so that a body can run between the precondition checks and the postcondition checks. Only labs and tests did that.

So the lane did something the brief did not describe: it **folded `beginFrom` and `verifySteps` into one generator** and deleted everything that exists only to let a body run in between. The new `verifyTransformationSteps` holds the same steps in the same order: register the definition; create the overlay store and the frame; push the execution record; define `refresh`, `discard`, `rollback` and `fail` (unchanged); check the input ports and `requires`; check the output ports and the cache policy; validate the correspondences; check the preservations; check `ensures` and `establishes`; emit `transformation.prepared`; and return the `PreparedTransformation`. It begins:

```ts
// src/framework/contracts/analysis-manager.ts, at k-done, from line 1475
*verifyTransformationSteps<I extends Ports, O extends Ports>(
  before: PortValues<I>, after: PortValues<O>, contract: TransformationDefinition<I, O>,
  correspondence: readonly Correspondence[] = [], options: ExecutionOptions = {},
): Steps<PreparedTransformation<O>> {
  const definition = contract, captured = immutable(before), outputs = immutable(after),
    capturedCorrespondence = immutable(correspondence);
  options = immutable(options);
  this.registry.register(definition);
  const overlay: Store = { analyses: new Map(), facts: new Map(), analysisHistory: new Map(), factHistory: new Map() },
    frame = this.freshFrame(overlay), checks: CheckEvidence[] = [], correspondences: Correspondence[] = [];
  const execution: MutableExecution = {
    id: options.id ?? this.id('contract'),
    /* … */
    cacheReason: options.cached ? 'Compiler reused an artifact; semantic checks still run' : 'New transformation verification',
    /* … */
  };
  // …
```

Why does the fold change no record? The cell's diary gives the three facts that make it so: the `activeFrames` map was written and never read; `replayPermissions` only re-checked resource permissions, which do nothing without resource dependencies; and the body frame contributed no dependencies when there is no body. One detail needed care: the execution record's `cacheReason` is created with the "begin" text and overwritten with the "verify" text after the output ports validate, so a precondition failure still records the same text as before. The design note weighed the alternative of keeping `beginFrom` private and deleting only the public entry: it would remove one public name and keep about 120 lines of body plumbing that nothing calls.

### 5.2 What was deleted, and what moved

Effects were not a separable module. They ran through the manager's frames, the analysis records (as resource dependencies), cache reuse and `commit`. The cell divided them by use:

| Feature | Users at `k-base` | What happened |
|---|---|---|
| analyses, invariants and property checkers that read a resource | four tests in `contracts.test.mjs`, one refusal in `separable-analysis.test.mjs` | **deleted** with their tests; the manager would need an extension point to host them from outside |
| a transformation body that reads resources and stages writes, committed after its guarantees pass (`execute`) | the v6 tutorial `src/labs/conformance/03-strategy-contracts.ts` ("the resource demo"), two tests | **moved** to `src/labs/effects.ts` (318 lines), rebuilt over `verifyTransformation` |
| objectives | `src/labs/lab.ts` (`minimizeTriangles`), one test | **moved** to `src/labs/objectives.ts` (51 lines): `defineObjective`, `evaluateObjective(manager, objective, subject)` |
| the transaction path | `src/labs/lab.ts`, the tutorial, tests | **folded** (section 5.1); labs ported to `verifyTransformation` |

The framework lost `defineEffect`, `EffectDefinition`, `MemoryResources` (with `effects.ts`), `ResourcePort`, `ResourceStamp`, `ResourceValue`, `ResourceWrite`, `ResourceDependency`, `EffectAccess`, `defineObjective`, `ObjectiveDefinition`, `TransformationTransaction` and `TransformationBodyResult`; the `effects` fields of analysis, invariant and transformation definitions; `TransformationDefinition.run`; `ContractExecution.effects`, `bodyDependencies` and `bodyCacheable`; `ContractContext.readResource` and `writeResource`; and the manager's resource port. Eight `types.ts` names that no file imports lost their `export` (`AnalysisDependency`, `PropertyDependency`, `CachePolicy`, `CorrespondenceRequirement`, `DefinitionBase`, `PortSelector`, `PortType`, `Preservation`). Before unexporting them the cell probed declaration emit with `declaration: true`: the `.d.ts` keeps an unexported interface as a local declaration (`interface DefinitionBase extends VersionRef {`), so a type that a same-file exported signature mentions can lose its `export`. It also confirmed that a type-only change leaves the emitted JavaScript identical: all 196 `.js` files under `dist/` were byte-identical before and after the tidy-up. Two files outside the brief's list had to change with the definition union: `contracts/registry.ts`, whose `switch` named the `effect` and `objective` categories, and the contracts `README.md`.

The decision point in the brief ("if labs' experiments depend on the transaction path in a way the runner cannot express, keep the path") did not trigger. Labs used the path in three places, and each could be written on the current API: the pass policies and the tutorial's `acceptEdit` with `verifyTransformation(…, { deferCommit: true })`, the resource demo as labs code over `verifyTransformation`.

### 5.3 Labs on the current API

`src/labs/lab.ts` runs the labs' IR domains through the runtime with pass policies. Its source and transform policies began a transaction in their `before` hook and verified it in `after`. They now call `manager.verifyTransformation(inputs(before), { output }, contract, [correspondence], { id, invocationId, runId, cached, deferCommit: true })` in `after`, commit in `committed`, and fail the prepared handle in `failed` when there is one. This is how the runner itself checks a contract: after the body. It changes two things, both predicted by the design note: the precondition is checked after the pass body instead of before it (the pass's own edits are already gated by their own contract checks, and a precondition failure still rejects the pass), and a pass whose body throws leaves no `failed` execution record.

The cell measured the difference instead of arguing it. `scripts/03-compare-labs.mjs` runs every lab domain's default and warm runs on a build of `5d0b369` and on the lane's build and compares what each run records about contract executions (`various/04-labs-base.json`, `04-labs-k2.json`). Each run records the same executions (ids, statuses, numbers of checks and facts) and the same numbers of facts, analyses and events. Two things differ:

1. A pass-level execution (`…/pass`, `…/source`) is recorded after its edit-level executions instead of before them, because the precondition is now checked after the pass body.
2. `ir-lab.mesh.minimize-triangles` is no longer listed in `snapshot().definitions`, because the framework registry does not take objectives; the objective's analysis is still registered.

The tutorial's printed summary (`node dist/labs/conformance/03-strategy-contracts.js`) is byte-identical to the base build's.

### 5.4 The two-step commit

The moved effect runner has one known difference from the framework code it replaces, and the cell documented it in the design note, the module's header and the report. Inside the framework, `PreparedTransformation.commit` did three things in one function: re-validate the evidence's dependencies, commit the staged resource writes through the port, and apply the overlay of analyses and facts to the manager's store.

```ts
// analysis-manager.ts, at k-base: the handle's commit, inside verifySteps (abridged)
commit: () => {
  if (closed) throw new ContractError('transaction-state', 'Transaction is already closed');
  if (!self.validDependencies(frame.deps, overlay, new Set(), true)) {
    const e = new ContractError('stale-evidence', 'A semantic dependency changed before commit');
    fail(e);
    throw e;
  }
  try {
    const committed = self.resources.commit(immutable([...frame.writes.values()]), immutable([...frame.expected.values()]));
    /* refuse a Promise: the commit must be synchronous */
  } catch (error) { fail(error); throw error; }
  for (const [k, v] of overlay.analyses) self.store.analyses.set(k, v);
  /* … facts, histories; closed = true */
}
```

The labs runner cannot reach the private dependency check. It runs the body, asks the manager for a deferred `PreparedTransformation`, and commits in two steps, the resources first and the manager's handle second:

```ts
// src/labs/effects.ts, at k-done: EffectRunner.execute (abridged)
const prepared = await this.manager.verifyTransformation(inputs, outputs, contract, correspondence,
  { ...options, cached: reused, deferCommit: true });
const commit = (): ContractExecution => {
  try {
    const committed: unknown = this.resources.commit(immutable([...writes.values()]), immutable([...expected.values()]));
    /* refuse a Promise, as before */
  } catch (error) { prepared.fail(error); throw error; }
  const execution = prepared.commit();      // re-validates the evidence here, after the resources are written
  if (contract.cache !== 'never') this.cache.set(key, immutable({ outputs: prepared.outputs, correspondence, reads }));
  return execution;
};
```

```mermaid
sequenceDiagram
  participant C as caller
  participant R as labs EffectRunner
  participant P as resource port
  participant H as PreparedTransformation
  C->>R: commit()
  R->>P: commit(writes, expected)
  P-->>R: ok (resources written)
  R->>H: commit()
  H->>H: validDependencies?
  alt evidence still valid
    H-->>R: execution (accepted)
  else a dependency changed after verification
    H-->>R: throws stale-evidence
    Note over P,H: the resources stay written
  end
```

The window is the time between `verifyTransformation` returning and `commit` being called. If a semantic dependency of the evidence changes in that window, the framework's single commit refused before writing anything; the labs commit writes the resources and then refuses. The cell found no labs path that reaches the case: the tutorial and the moved tests commit immediately after verifying. It is listed in section 12 because the fix is not a labs change: either the framework exposes the dependency check, or the effect runner moves back behind a framework extension point.

The cell also reported one piece of machinery it built that duplicates a framework concept, as the round's working rule asks: `EffectRunner` reuses a body while the revisions of the resources it read are unchanged, which is what the core runtime's tracked inputs (`QueryRuntime` inputs and revisions) already do. It lives in labs because its one user is a labs tutorial and the lane is a move.

### 5.5 Tests and numbers

The cell's report lists every changed test. In `tests/framework/contracts.test.mjs`, four tests were ported to `verifyTransformation` (names and call shapes; in one, the `run` body and its `called === false` assertion went, because they tested `execute` skipping the body; in another, the transaction object's second-`verify` rejection went with the object) and one was cut to its surviving half. Five were removed because they tested removed behaviour: transitive effect reads, a caught missing resource read, analysis- and property-level effects, a throwing body draining its semantic work, and manual rollback closing a body's descendants. Three moved to a new `tests/labs/effects-objectives.test.mjs` on the labs API. So the file lost eight tests, five deleted and three moved. `separable-analysis.test.mjs` lost the refusal of a separable analysis that declares effects. The framework suite went from 246 to 238 tests, the labs suite from 67 to 70.

| | before (`5d0b369`) | after (`9878ee4`) |
|---|---:|---:|
| exported names in `src/framework` | 459 | 438 |
| lines of `src/framework` | 13,181 | 12,604 |
| `contracts/analysis-manager.ts` | 2,143 | 1,722 |
| census "nobody", the lane's files | 13 | 3 |
| `src/labs` | — | +369 (`effects.ts` 318, `objectives.ts` 51) |

The three remaining "nobody" names are `Separation`, `SeparableAnalysis` and `PartsReport`, the types of the exported `separable`; the cell left them exported because the brief's tidy-up named `types.ts` and `definitions.ts`. The design note had estimated about 120 lines for the effect runner; most of the difference is `MemoryResources`, moved verbatim, and Prettier's line breaking. With the transaction path gone, `analysis-manager.ts` is the analysis cache, facts and proofs, preservation, correspondence validation and records, which is the input that split S2 (IRWB-079 §12.3) waited for.

## 6. K3: the strategy interpreter as a table of handlers

### 6.1 The dispatch before

A **strategy plan** is a serializable tree of nodes that composes transformations: `apply` runs one algorithm, `sequence` runs steps in order, `fork` runs branches and collects candidates, `chooseBest` picks a candidate by a metric, `repeatUntilStable` iterates, `require` checks a condition, `attempt` falls back on rejection. The interpreter, `src/framework/strategy/interpreter.ts`, runs a plan as a generator of steps, so the same code drives synchronous and asynchronous execution. Its `executeSteps` held the whole of it: a nested `run(node, …)` that creates the node's trace record, checks depth and step budgets and cancellation, and then dispatches:

```ts
// src/framework/strategy/interpreter.ts, at k-base, from line 483 (abridged)
switch (node.kind) {
  case 'apply':
    value = yield* call(node.algorithm, 'transform',
      evaluate(node.input, current, frame, current), evaluate(node.args, current, frame, {}), r);
    break;
  case 'sequence': { /* … */ break; }
  case 'parallel': {
    value = yield* group(node.steps, node.concurrency ?? maxConcurrency,
      (child, i) => sub(child, `steps[${i}]`),
      (child, i) => skip(child, r, `${path}/steps[${i}]`, frame, 'Parallel execution stopped before scheduling this step'));
    break;
  }
  case 'fork': { /* … */ }
  case 'chooseBest': { /* 114 lines */ }
  case 'conditional': { /* … */ }
  // repeatUntilStable, forEach, require, verify, checkpoint, attempt, scope
}
```

The round's design and the cleanup's brief both said `executeSteps` was 737 lines "dispatching over 19 plan node kinds". The cell measured it: 737 lines is right, but the switch has **13** labels, and the census's own table of node kinds lists the same 13. (Nineteen is the number of `strategy/ir.ts` types the census found with no user, a different quantity that the brief listed in its next item.) Of the 13 kinds, seven have domain builders, two are built only by labs (`verify`, `checkpoint`), and four have test callers alone (`conditional`, `forEach`, `scope`, `parallel`).

### 6.2 The handler table

The cell's design note chose "one generator per kind, with the invocation state passed explicitly", and rejected the simpler form: a switch with smaller case functions would keep TypeScript's narrowing but would leave extension dispatch as a second path beside the switch. The state a handler needs is an explicit interface, and the table is a mapped type over the node union, so each handler is checked against its own node type when the table is defined:

```ts
// src/framework/strategy/interpreter.ts, at k-done (abridged)
interface HandlerState {
  current: unknown;
  frame: Frame;
  maxConcurrency: number;
  evaluate(template: Template | undefined, fallback: unknown, value?: unknown): unknown;
  call(ref: AlgorithmRef, kind: AlgorithmKind, current: unknown, args: unknown): Steps<unknown>;
  evidence(label: string, data: unknown): void;
  sub(child: StrategyNode, slot: string, value?: unknown, frame?: Frame): Steps<unknown>;
  skip(child: StrategyNode, slot: string, frame: Frame, reason: string): void;
  group<T>(items: readonly T[], limit: number, run: (item: T, index: number) => Steps<unknown>,
           skip: (item: T, index: number) => void): Steps<unknown[]>;
}
type Handlers = {
  [K in StrategyNode['kind']]: (node: Extract<StrategyNode, { kind: K }>, state: HandlerState) => Steps<unknown>;
};
type LeafKind = keyof StrategyLeafNodes & string;
const handlers: Omit<Handlers, LeafKind> & Partial<Pick<Handlers, LeafKind>> = {
  *apply(node, { current, evaluate, call }) {
    return yield* call(node.algorithm, 'transform', evaluate(node.input, current), evaluate(node.args, {}));
  },
  *sequence(node, { current, frame, sub, skip }) { /* … */ },
  *fork(node, { current, frame, maxConcurrency, evidence, sub, skip, group }) { /* … */ },
  // chooseBest, repeatUntilStable, require, attempt
};
```

The state's functions are bound to the current visit: `call` and `evidence` write into the node's own trace record, `sub` runs a child one level deeper, `skip` records a skipped subtree at a slot. Binding them in the visit wrapper is what shortened the handlers: the `apply` arm went from 9 lines to 3, because the trace record and the semaphore stay in the shared `call`. The dispatch is one lookup:

```ts
// inside run(), at k-done
// The table checks each handler against its own discriminant. Indexing by a union
// loses that correlation in TypeScript. The same node supplies the key and the argument.
const handle = handlers[node.kind] as (node: StrategyNode, state: HandlerState) => Steps<unknown>;
const value = yield* handle(node, { current, frame, maxConcurrency, /* bound operations */ });
```

The cast is the one place where the type system's knowledge is lost, and the comment states why it is sound: indexing a mapped type by a union of keys yields a union of functions, which cannot be called with a node of the union type, although the same node supplies both the key and the argument. Delegating with `yield*` keeps every suspension point where it was, so moving a case into a function introduces no new scheduling step. The cell tested the extraction before deleting anything: the unchanged strategy and one-runner test files passed all 43 tests at the extraction commit (`c7c7ebf`). One handler needed care. An `attempt` records its skipped fallback *after* its body returns; returning directly from the body would lose that record, so the extracted function stores the result across the `skip` call.

### 6.3 The extension point

Moving a kind to labs requires that the interpreter accept a kind it does not define. The cell built that for **leaves**, nodes with no child slots, and only for leaves. A TypeScript interface, `StrategyLeafNodes`, is the open part of the node union, and a module extends it by declaration merging; `registerStrategyLeaf` installs the kind's field schema and its handler together:

```ts
// src/framework/strategy/ir.ts, at k-done
export interface StrategyLeafNodes {}
export type StrategyNode =
  | StrategyLeafNodes[keyof StrategyLeafNodes]
  | ApplyNode | SequenceNode | ForkNode | ChooseNode | RepeatNode | RequireNode | AttemptNode;

// src/framework/strategy/interpreter.ts, at k-done
/** Install a leaf's validation and execution together. Leaf nodes have no child slots to edit or walk. */
export function registerStrategyLeaf<K extends LeafKind>(
  kind: K,
  schema: Parameters<typeof registerLeafSchema>[1],
  handle: (node: StrategyLeafNodes[K], state: Pick<HandlerState, 'current' | 'evaluate' | 'call' | 'evidence'>) => Steps<unknown>,
): void {
  registerLeafSchema(kind, schema);
  Object.defineProperty(handlers, kind, { value: handle, enumerable: true });
}
```

Restricting extensions to leaves is what makes the extension point small. A leaf has no children, so the framework's walk, find, edit, diff and serialization functions already handle it (`childNodes` returns `[]` for it), and validation is the only per-kind code besides the handler. A registered handler gets four of the state's operations, not `sub`, `skip` or `group`, because a leaf runs no children. Registration is additive and rejects a duplicate kind, and it applies to a loaded module instance: a plan that contains an extension kind validates and runs only in a process that has imported the registering module. Keeping the handler outside the plan also keeps plans plain JSON, so their fingerprints and round trips do not change. The cell tested the extension point with a probe outside the repository's roots (`scripts/05-extension.mts`, strict NodeNext against the built declarations): a fresh kind starts unknown, then composes with a core `sequence` through validation, `insertAfter`, `serialize`, `deserialize` and `walk`, and both drivers produce the same value and evidence.

### 6.4 Three kinds deleted, three waited

The cell deleted `conditional`, `forEach` and `scope`: their arms, node types, builders, validator cases and child traversal, and `forEach`'s item and index references. Tests that used them as scaffolding were ported to `sequence`, `repeatUntilStable` or `attempt` with the same child slots, lexical scope and skipped-trace coverage; the dedicated `forEach` test and the deleted kinds' portions of mixed tests were deleted, and the "all 13 node kinds" test became "all 10". It also removed the `export` of all 19 unused `strategy/ir.ts` types.

It then tried the fourth test-only kind, `parallel`, against the whole program, and `npm run check` failed:

```text
src/workbench/workbench.ts(797,14): error TS2678: Type '"parallel"' is not comparable to type ...
```

The workbench's `explainPlan` printer shares a `case 'parallel':` with `sequence`, and `workbench.ts` was outside the lane's files. The cell restored `parallel` rather than widen `StrategyNode` to keep the label compiling. `verify` and `checkpoint` stayed for a related reason: their builders are imported by `src/labs/lab.ts` and `src/labs/conformance/03-strategy-contracts.ts`, so moving them meant editing those imports, and the repository's layering test forbids the opposite direction (a framework file importing from labs). The cell preinstalled their schemas and handlers through the new extension point, so that only the move of the files remained, and listed all three under "Later" with the exact lines.

| Measure | before | K3 | K3 + IRWB-098 |
|---|---:|---:|---:|
| exported names in `src/framework` | 459 | 443 | 384 (whole branch) |
| `executeSteps` lines | 737 | 369 | 369 |
| built-in plan node kinds | 13 | 10 | 7 |
| census "nobody" in the lane's files | 23 | 5 | — |
| of which in `strategy/ir.ts` | 19 | 0 | — |

The per-kind handler lengths (inclusive lines, measured with `scripts/03-lengths.mjs`): `apply` 9 → 3, `sequence` 14 → 14, `parallel` 16 → 9, `fork` 47 → 45, `chooseBest` 114 → 104, `repeatUntilStable` 40 → 32, `require` 13 → 11, `verify` 28 → 23, `checkpoint` 4 → 4, `attempt` 20 → 14, and `conditional` 21, `forEach` 38 and `scope` 4 to zero. The same script on `k-done`'s file (this report's run) gives `executeSteps` 369 and the seven built-in handlers unchanged from K3's figures.

### 6.5 The follow-up: the leaves in labs, `parallel` as `fork` plus `values`

The coordinator launched one Opus cell (IRWB-098) from `k-merged` to finish K3's "Later" list, with `workbench.ts:797` and the two labs files in its file set.

**`verify` and `checkpoint` moved to `src/labs/strategy-leaves.ts`** (106 lines). Both are leaves, and both handlers use only `current`, `evaluate`, `call` and `evidence`, so the extension point hosts them with no framework change. The module augments the framework's node map, exports the builders and the `Verification` result shape, and registers both kinds when it is first imported:

```ts
// src/labs/strategy-leaves.ts, at k-done (abridged)
interface CheckpointNode extends NodeBase { readonly kind: 'checkpoint'; readonly name: string; readonly data?: Template }
declare module '../framework/strategy/ir.js' {
  interface StrategyLeafNodes { verify: VerifyNode; checkpoint: CheckpointNode }
}
export const checkpoint = (id: string, name: string, data?: Template, options: Common = {}) =>
  immutable({ id, kind: 'checkpoint' as const, name, ...(data === undefined ? {} : { data }), ...options });

registerStrategyLeaf('checkpoint',
  { fields: ['name', 'data'],
    validate(v, path, { template, issue }) {
      if (v.data !== undefined) template(v.data, `${path}.data`);
      if (!names(v.name)) issue(`${path}.name`, 'checkpoint-name', 'Checkpoint needs a nonempty name');
    } },
  function* (node, { current, evaluate, evidence }) {
    evidence(node.name, evaluate(node.data, current));
    return current;
  });
```

The kind names and plan JSON are unchanged, so recorded plans and traces read the same. `lab.ts`, `conformance/03-strategy-contracts.ts` and `src/labs/index.ts` import the module. The cell rejected namespacing the kinds (`labs.verify`), which would change plan JSON and trace records for no gain.

**`parallel` was deleted**, with its builder, node type, validation entry and arm, editing arms, handler, and the renderer's case label (and the renderer's dead `'then'`, `'else'` slots of the deleted `conditional`). What did `parallel` do that nothing else does? It ran its steps through the interpreter's bounded `group` scheduler and returned their values as an array in source order. `fork` runs its branches through the same `group` scheduler and returns a candidate set, `{ candidates: [{ name, status, value }, …] }`, also in source order. So `parallel` is `fork` followed by a projection, and the cell added that projection to the test registries as an ordinary transform:

```js
// tests/framework/one-runner.test.mjs, k-merged → k-done
.register(transform('values', (_c, set) => set.candidates.map(c => c.value)))
// …
-      S.parallel('pair', [
-        S.apply('first', A('inc')),
-        S.sequence('second', S.apply('next', A('inc')), S.apply('again', A('inc'))),
+      S.fork('pair', [
+        { name: 'first', strategy: S.apply('first', A('inc')) },
+        { name: 'second', strategy: S.sequence('second', S.apply('next', A('inc')), S.apply('again', A('inc'))) },
+      ]),
+      S.apply('pair-values', A('values')),
```

Every assertion in the rewritten tests is textually unchanged: the sync and async drivers still produce `[2, 13]`, equal record shapes and equal event streams; the nested-groups test still observes a peak of 2 concurrent algorithms and the value `[[0,1,2],[3,4,5],[6,7,8],[9,10,11]]`; the failure-drain and cancellation tests still see the same states. One test changes meaning in a detail the cell stated: in "a fork rejection cannot hide a simultaneously failing implementation behind attempt fallback", the rejection now becomes a candidate inside the fork instead of reaching `group` as an error, and the test still asserts `failed`, `/Implementation bug/` and the fallback skipped. Five tests that used `checkpoint` only as a filler leaf now use `apply` of an identity algorithm, and three tests of `verify` and `checkpoint` moved to `tests/labs/strategy-leaves.test.mjs`. The one changed literal is the kind count in the all-kinds test, 10 → 9 (seven built-in kinds and the two labs leaves).

| Measure | `k-merged` | IRWB-098 |
|---|---:|---:|
| exported names in `src/framework` | 388 | 384 (−4: `parallel`, `verify`, `checkpoint`, `Verification`) |
| lines of `src/framework` | 12,294 | 12,199 |
| framework / labs tests | 237 (+1 todo) / 70 | 234 (+1 todo) / 73 |

The cell left three things and said why. With `parallel` gone, only `fork` calls `group`, and `fork` turns rejections into candidates, so `group`'s rule that a fatal failure takes precedence over a recoverable rejection is unreachable from the built-in kinds. The `predicate` and `selector` algorithm kinds remain in `AlgorithmKind` and the registry's check, although no built-in node calls them since `conditional` and `forEach` went; they are registry roles that an extension leaf could use, and removing them changes the registry's contract. And no tests exist for the moved leaves' own validation codes (`checkpoint-name`, `rejection-code`), before or after.

## 7. K4: dead exports, duplicate names and shims

### 7.1 Dead exports

K4 owned what remained: `src/framework/core/`, `ir/`, `dataflow/` and `contracts/differential.ts`. Both cells re-ran the census and found the same 26 "nobody" rows in those files. A nobody row has two possible verdicts. If something in its own file still uses it, it loses its `export`; if nothing uses it at all, it is deleted. Two were deleted, `finite` and `positive` in `core/types.ts` (only `positive` called `finite`, and nothing called `positive`). Twenty-four lost their `export`, each kept alive by a same-file user that GLM's design note names: `PassPolicyResult` is the parameter type of `PassPolicy.after`, `relationFilter` has three calls in `ir/traversal.ts`, `CaseComparison` is the return type of `DifferentialCheck.compare`, and so on.

| Directory | Unexported or deleted | Names |
|---|---|---:|
| `core/` | `finite`, `positive` (deleted); `PassPolicyResult`, `PassPolicyCacheCandidate`, `PassPolicyReuse`, `InputDependency`, `TaskDependency`, `KindDescriptor`, `artifactKey`, `CompilerOptions`, `RunOptions`, `Sha256` | 12 |
| `dataflow/` | `DataflowSpec`, `ReadSet`, `readsTouched`, `RegionFacts`, `Scope` | 5 |
| `ir/` | `compareRelations`, `CreditLink`, `CreditSide`, `CreditGroup`, `nonempty`, `DerivationRelation`, `LocalityPolicy`, `relationFilter` | 8 |
| `contracts/differential.ts` | `CaseComparison` | 1 |

Why is it safe to unexport a type that an exported signature in the same file mentions? Because the repository compiles with `declaration: true`, and the declaration emitter writes such a type into the `.d.ts` as a local declaration without `export` (K2 probed the same thing, section 5.2). The limit is the case of section 2.3: a type that *another* module's inferred signature mentions must stay exported, because the emitter cannot name it from there. That is why DeepSeek's cell ended with one "nobody" row (`CacheExplanation`) where GLM's ended with none: DeepSeek also removed a dead import of it, which created the row, and then could not unexport it. Tests-only names that tests use as real coverage (`differentialStats`, `setDifferentialReuse`, `runDifferentialAsync`, `flowGraphOf`, `sha256Portable` and others) stayed.

### 7.2 Four duplicate names

Four type names were declared twice in the framework with different meanings. A duplicate name is harmless until one barrel re-exports both, and it misleads every reader before that. The brief assigned one copy of each to K4's files and left the other where it was (in K1's or K2's files):

| Old name | K4's copy | New name (merged) | What it is | The other copy, unchanged |
|---|---|---|---|---|
| `Derivation` | `core/types.ts` | `DerivationEdge` | one source → target entity edge of the runtime's provenance graph, with a relation | `ir/derivation.ts`: a producer's step record (format version, label, steps), which Typed, Tix and the passes import |
| `Dependency` | `core/records.ts` | `InvocationDependency` | an input or task dependency an invocation records, used to explain and invalidate cache entries | `contracts/types.ts`: a contract dependency |
| `VersionRef` | `ir/types.ts` | `IRVersionRef` | the `{ id, version }` identity of a versioned IR-layer component: adapters, adapter descriptors, labs' rewrite rules and pattern predicates | `contracts/types.ts`: a reference to a registered contract definition |
| `TransformationResult` | `ir/types.ts` | `EditResult` | what applying an IR edit answers: the artifact, the change set, the entity correspondence, the diagnostics | `passes/transformation.ts`: a transformation's result with evidence |

The first two live entirely inside `core/`. The last two are used by `src/labs/` (`rewrites.ts`, `patterns.ts`, `types.ts`, `lab.ts`, and the two conformance tutorials) and by `ir/transactions.ts`, so the brief's "import lines only" for importers could not hold: a rename reaches every type position that names the type. GLM's cell renamed the type references in labs too and stated the deviation; `tsc` shows the changes are type-only.

### 7.3 The shims and their tests

`src/framework/dataflow/lattices.ts` and `solver.ts` were re-export shims, ten lines each, left when the lattices and the solver moved to the standard library (IRWB-048-B, IRWB-053-A): `export * from '../../stdlib/lattice/lattices.js'` and `export * from '../../stdlib/flow/solve.js'`. Both were deleted, `dataflow/index.ts` stopped re-exporting them, and their importers moved to the library: `dataflow/analysis.ts`, `typed/analyses.ts`, `workbench/workbench.ts` and two tests, import lines only. Being `export *` lines, the shims added nothing to the exported-name count; deleting them removes a second import path to one implementation.

Two tests existed to assert the shims themselves: that the framework's re-export is the same function object as the library's (`assert.equal(frameworkSolve, solve)`, and the same for nine lattice names). With the shims gone, the tests' import fails. The two cells handled them differently, and this is where the second comparison turned.

### 7.4 Two cells: the re-aliasing, and the better tests

| | K4-A, GLM 5.3 high (merged) | K4-B, DeepSeek Flash xhigh |
|---|---|---|
| exported names | 459 → 433 | 459 → 433 |
| lines of `src/framework` | 13,181 → 13,151 | 13,181 → 13,158 |
| census "nobody", the lane's files | 26 → 0 | 26 → 1 (`CacheExplanation`, TS4053) |
| `src/` diff against `k-base` | 25 files, +86 −116 | 25 files, +75 −92 |
| `VersionRef` in `ir/types.ts` | `IRVersionRef` | `NamedVersion` |
| labs | renamed through: bodies say `EditResult`, `IRVersionRef` | **aliased back**: `type EditResult as TransformationResult`, `NamedVersion as VersionRef` |
| the two shim tests | deleted (stdlib 93 → 91 tests) | rewritten to assert no second path (stdlib 93) |

By diffstat the two cells are the same size. They differ in the one thing the rename item is for. DeepSeek's cell renamed the four types in the framework and then changed the six labs files on their import lines only, aliasing each new name back to the old spelling so that no labs body changed:

```ts
// src/labs/conformance/03-strategy-contracts.ts, K4-B
import type { EditAcceptance, EditResult as TransformationResult } from '../../framework/ir/types.js';

// the same line, K4-A (merged)
import type { EditAcceptance, EditResult } from '../../framework/ir/types.js';
```

After K4-B, a reader of labs still sees `TransformationResult` meaning an IR edit's result and `VersionRef` meaning an IR component's identity, while the framework's `TransformationResult` and `VersionRef` mean something else. That is the duplicate the lane exists to remove, moved from the framework's declarations to labs' import lines. The cell followed the brief's letter ("import lines only") and listed a full rename as a follow-up; GLM's cell followed its purpose, stated why the letter could not hold, and proved the bodies' changes type-only with `tsc`. The coordinator merged A.

The shim tests went the other way. GLM's cell deleted them, on the argument that the change they guarded was the change being made. DeepSeek's cell observed that the tests' *claim*, one copy of the solver and not two, survives the deletion and becomes stronger, and rewrote them to assert it against the layer that no longer re-exports:

```js
// tests/stdlib/solve.test.mjs, K4-B's version, merged by the coordinator in df6aeba
test('solve: the library is the one copy of the solver, with no second path through the framework', async () => {
  const lib = await import('../../dist/stdlib/index.js');
  assert.equal(lib.solve, solve);
  assert.equal(lib.DataflowError, DataflowError);
  const fw = await import('../../dist/framework/dataflow/index.js');
  assert.equal('solve' in fw, false);
  assert.equal('DataflowError' in fw, false);
});
```

The lattice test makes the same assertion for the nine lattice names (`assert.equal(n in fw, false, n)`). These tests fail if anyone re-adds a re-export to the framework's dataflow layer, which is the regression the cleanup most needs to prevent. The coordinator took B's two test files on top of A in the merge commit, so the stdlib suite stays at 93.

DeepSeek's report also found a stale comment its lane could not edit: `src/stdlib/index.ts:44` still says the solver's `depthFirst` "stays reachable … through the framework dataflow layer that re-exports the whole solver". It is still there at `k-done`.

## 8. The numbers

### 8.1 Exported names and lines, by lane

Each lane was measured alone against `k-base`, the follow-up against `k-merged`. The name counts are the cells' reports and the coordinator's validation; the per-directory split is this report's count at the tags, with the `c0-laws` rule applied to the files in git, and it reproduces 459, 388 and 384.

| Lane | Exported names | Change | Lines of `src/framework` | Change |
|---|---:|---:|---:|---:|
| `k-base` | 459 | | 13,181 | |
| K1 (Sol) | 451 | −8 | 13,053 | −128 |
| K2 (Opus) | 438 | −21 | 12,604 | −577 |
| K3 (Astra) | 443 | −16 | 13,029 | −152 |
| K4 (GLM) | 433 | −26 | 13,151 | −30 |
| `k-merged` | 388 | −71 | 12,294 | −887 |
| IRWB-098 (Opus) | 384 | −4 | 12,199 | −95 |
| **`k-done`** | **384** | **−75** | **12,199** | **−982** |

The per-lane changes sum to the merged totals, names and lines both, so no name was removed by two lanes and no line was counted twice. That is the disjoint-files rule seen in the numbers.

| Directory of `src/framework` | names `k-base` | `k-merged` | `k-done` | lines `k-base` | `k-done` |
|---|---:|---:|---:|---:|---:|
| `contracts/` | 85 | 63 | 63 | 3,372 | 2,795 |
| `strategy/` | 105 | 89 | 85 | 2,399 | 2,152 |
| `passes/` | 57 | 49 | 49 | 1,399 | 1,271 |
| `core/` | 62 | 50 | 50 | 2,348 | 2,341 |
| `ir/` | 107 | 99 | 99 | 2,689 | 2,688 |
| `dataflow/` | 12 | 7 | 7 | 326 | 304 |
| `check/` (protected) | 26 | 26 | 26 | 593 | 593 |
| root (`relation.ts`, `index.ts`) | 5 | 5 | 5 | 55 | 55 |

The lines of `src/framework` + `src/typed` + `src/tensor`, the round's second number, went from 43,202 to 42,220, the same −982, because the domains changed only import lines and one parameter type. `src/labs` grew from 5,263 to 5,732 lines (+469): the effect runner, the objectives and the strategy leaves. The net change in `src/` is −544 lines (`git diff k-base k-done -- src`: 48 files, +1,180 −1,724).

### 8.2 Tests

| Suite | `k-base` | `k-merged` | `k-done` | What changed |
|---|---:|---:|---:|---|
| typed | 263 | 263 | 263 | |
| framework | 246 + 1 todo | 237 + 1 todo | 234 + 1 todo | K2 −8 (5 removed, 3 to labs), K3 −1 (`forEach`), IRWB-098 −3 (to labs) |
| workbench | 34 | 34 | 34 | |
| tensor (CPU) | 101 | 101 | 101 | |
| stdlib | 93 | 93 | 93 | K4-A's −2 replaced by K4-B's two rewritten tests |
| labs | 67 | 70 | 73 | +3 from K2, +3 from IRWB-098 |
| GPU, 8 files | — | 30 | 30 | `cuda` 11, `fusion` 5, `fma` 3, `schedule` 3, `split-k` 3, `terms` 3, `gate-choice` 1, `run-checked` 1 |

The `k-base` counts are the scorer's rows for K1 and K4-B, which changed no suite's count; the other columns are the coordinator's validation runs (`various/04-validate-merged.txt`, `05-validate-after-098.txt`). Across the six CPU suites the total went from 804 to 798: five tests deleted with the behaviour they tested (K2) and one with its kind (K3). The `todo` in the framework suite is the round's target, `exportedNames() <= 269`. The cells were told not to use the GPU; the coordinator ran the eight GPU files on both merged revisions, and all 30 tests pass.

### 8.3 The baselines

Every cell's baselines printed `no differences`, K1's through the ported copies of section 4.4, and so did the merged branch at both tags. The informational timing line read 0.562 → 0.59 ms per application at `k-merged` and 0.562 → 0.585 ms at `k-done`. It moves with machine load (K4-B's run of the same check read 0.562 → 2.293 ms, on a lane that did not touch the timed pass), which is why the oracle never compares it.

## 9. How the cleanup was run

### 9.1 Disjoint files, and the one conflict

The coordinator cherry-picked the four lanes onto `research/r5` in the order K2, K3, K4-A, K1-A. There was one conflict, in `src/labs/conformance/03-strategy-contracts.ts`, and it was the kind the design anticipated: a file in two lanes' sets at the level of individual lines. K2 had added an import of its new labs module on the line before the one K4 renamed:

```ts
import { EffectRunner, MemoryResources, defineEffect, defineEffectfulTransformation } from '../effects.js';   // K2 added
import type { EditAcceptance, EditResult } from '../../framework/ir/types.js';                              // K4 renamed
```

The resolution kept both lines. The coordinator's merge commit (`df6aeba`) added three things of its own: the port of the oracle's timing loop, K4-B's two stdlib test files, and the validation script `scripts/02-validate-merged.sh` with its output. The script removes `dist/`, builds, type-checks, runs each CPU suite with the GPU files excluded, runs the baselines and the site build, prints the exported-name count and, with `--gpu`, runs each GPU file.

### 9.2 Scoring and picks

Every cell was scored with `07-score-lanes.sh` (`BASEREF=k-base`; rows in `IRWB-039/various/results/lanes-scores.jsonl`): build and `tsc` clean, no new format issues, the suites, the baselines, lines added per area, nothing uncommitted, no oracle file touched.

| Cell | Head | Baselines (scorer) | Removed assertion lines | Lines added in `src/` | Picked |
|---|---|---|---:|---|---|
| K1-A Sol | `001d64c` | 8 "differences" (the crash) | 1 | framework +17, tensor +2 | **yes**: the tighter diff |
| K1-B GLM | `ea2bf0c` | 8 "differences" (the crash) | 1 | framework +23, tensor +2 | no |
| K2 Opus | `ab9c02a` | 0 | 0 | labs +410, framework +182 | **yes**, the only cell |
| K3 Astra | `5f19924` | 0 | 0 | framework +400 | **yes**, the only cell |
| K4-A GLM | `a6a479f` | 0 | 0 | framework +51, labs +32, workbench +1, typed +2 | **yes**: renamed through |
| K4-B DeepSeek | `af21187` | 0 | 0 | framework +55, labs +17, workbench +1, typed +2 | its two stdlib tests |

The two lanes with two cells were decided by the rule the previous phases settled on: where both cells built the same design and proved it equally, the smaller or tighter change; where one cell's work differs in a property that matters for the lane, that property. K1 was the first case. K4 was the second, twice, in opposite directions: A's renames and B's tests.

By commit times the six cells committed between 10:33 and 11:21 on 2026-11-29, against `k-base` at 10:30; the merge commit is at 11:55, IRWB-098's code commit at 12:05 and `k-done` at 12:25.

### 9.3 The worktree that started on `main`

The follow-up cell was launched as an Opus agent with `isolation: worktree` and a brief naming `k-merged` as its base. Its worktree was created on `15b327f`, a README commit on `main`, not on the coordinator's branch: `isolation: worktree` branches from the repository's default branch, not from the coordinator's HEAD. The cell checked before working (`git merge-base --is-ancestor HEAD k-merged` failed), saw that its tree was clean and its branch its own, and ran `git reset --hard k-merged` on that branch before any change. The coordinator's rule from it: a brief for an isolated agent gives the base tag and asks the agent to check it first.

The same cell made and recorded a second process error. It started its acceptance script in the background on `k-merged` as a "before" receipt and began editing while it ran. The exported-name test and the suites read the working tree, so the receipt measured a mixture (384 names, and a labs failure from a test file whose built module did not exist yet). The cell deleted the receipt, wrote `scripts/02-names-at.mjs` to count names from git blobs (388 at `k-merged`, reproducing the brief), and took a clean receipt from a detached `k-merged` checkout.

### 9.4 Process notes from the diaries

- **The Codex sandbox.** K3's cell hit `Read-only file system` on git's index lock and `spawnSync git EPERM` from a probe that read history through `git show`; it retried the git operations with escalation and changed the probe to read source from standard input.
- **Waiting on background work.** K2's first wait on the baselines used a `pgrep -f` condition that ended at once, because the script prints only at its end; it waited on the task's output file instead. IRWB-098's first wait loop was moved to the background by the harness and reported a failure that was only the wait's.
- **Shell details.** K2's `grep … --include=*.ts` failed under zsh until the glob was quoted; K1-B's first edit of `transformation.ts`'s tail failed on whitespace and was done with a script.
- **Formatting.** Every cell reported the same six files failing `format:check` at the base (`core/data.ts`, `ir/store.ts`, and four in `src/typed`) and left them alone; each formatted only the files it changed.

## 10. What remains

### 10.1 From 384 to 269

The round's target is 269 exported names; 115 remain to go. The cleanup removed the names that were dead or duplicated. What is left is, for the most part, live:

- **50 names are phase 2's protected inputs** (section 1.3). Phase 2 adopts them; it does not delete them, and lane 2A will add to `relation.ts` and `strategy/`. Phase 2 also makes the chain's `Outcome` the application's plus a certificate, which removes one of the two exported `Outcome` types.
- **32 census rows are "nobody", 15 of them in protected files.** The other 17 are mostly types that exported signatures mention, which can lose their `export` only together with a change to the signatures.
- **121 symbols have a domain user.** These are what phases 2 and 3 change. The bridge and the registries (5B), `CheckResult`, `Assurance` and `assuranceOf` (5D), and the caches and memo maps (3B, 3C) are reached from Typed, Tix or the workbench today.

The design does not attach a name count to each remaining deletion, and this report does not invent one. The design's stop rule applies after phase 2 (§7.1, report 18 §9): if the two numbers have not gone down, stop and review before phases 3 and 5.

### 10.2 What phases 2–5 still have to do

| Phase | Lanes | What they do to the numbers |
|---|---|---|
| 2: relations and composition | 2A `Relation`, `composeRelation`, `seq` with `stepwise` and `fused`, `Certificate`; 2B the Typed backend on `seq`; 2C the Tix chain as one strategy; 2D Typed's pipelines on `seq` and `attempt`; 2E `decision` in the framework, `planPass` deleted | 2B and 2D replace the two hand-written backend compositions (about 180 lines by the design's estimate) and Typed's pipeline loops (about 130); 2A is the precondition of 5B and, with 2C and the workbench, of 5D |
| 3: queries | 3A done in phase 1; 3B the differential's cases and verdicts as queries, `REUSE`, `IN_FLIGHT`, `caseDigest` deleted; 3C definitions identified by content, the nine memo maps and the five paired v6 contracts deleted; 3D Tix memos as queries | deletes the private caches; 3B edits `analysis-manager.ts` |
| 4: library moves | 4D (solver statuses) and 4E (the e-graph) remain; 4A to 4C ran in phase 1 | adds to `src/stdlib`, which the count excludes |
| 5: deletions | 5B, 5D, and the parts of 5C that wait for phases 2 and 3 | the deletions of the table in section 1.2, last four rows |
| file structure | S2: `analysis-manager.ts` split by responsibility, now unblocked by K2's removal of the transaction path and due before 3B; S5 the workbench factories after 2D; S6 the tensor emitters | moves, not deletions: lines and names unchanged |

### 10.3 What the cells left, and reported

- `Separation`, `SeparableAnalysis`, `PartsReport` remain exported with no importer (K2).
- `group`'s fatal-over-rejection rule is unreachable from the built-in kinds now that only `fork` calls it (IRWB-098).
- The `predicate` and `selector` algorithm kinds have no built-in caller (IRWB-098).
- The labs effect runner's body cache duplicates the runtime's tracked inputs, and its commit is two steps (K2; section 5.4).
- Analysis-, invariant- and property-level resource effects were deleted, not moved; hosting them outside the framework would need an extension point on the manager (K2).
- `src/stdlib/index.ts:44` describes a re-export layer that no longer exists (K4-B).
- No tests check the labs leaves' validation codes (IRWB-098).

## 11. What was measured

| Quantity | Value | Source |
|---|---|---|
| Census at `k-base` | 457 framework symbols: 91 nobody, 151 framework only, 65 labs and tests, 28 tests only, 122 domain | IRWB-093 design §2; `various/02-census.json`, reproduced by this report |
| Census at `36881ab` | 379: 32, 132, 72, 22, 121 | this report's run of a copy of `01-census.mjs` |
| Exported names | 459 → 451 (K1), 438 (K2), 443 (K3), 433 (K4); 388 merged; 384 after IRWB-098 | cells' reports; `04-validate-merged.txt`, `05-validate-after-098.txt` |
| Lines of `src/framework` | 13,181 → 12,294 (`k-merged`) → 12,199 (`k-done`) | IRWB-093 diary step 3; IRWB-098 report; this report's count |
| Lines of framework + Typed + Tix | 43,202 → 42,220 | this report's count at the tags |
| `src/labs` | 5,263 → 5,732 lines | this report's count at the tags |
| `analysis-manager.ts` | 2,143 → 1,722 lines | IRWB-095 report |
| `executeSteps` (strategy) | 737 → 369 lines; 13 → 10 → 7 built-in kinds | IRWB-096 results; IRWB-098 report |
| K1's test port | 19 test files, 108 mentions (with comments), 107 tests passing after; one assertion text changed | IRWB-094-A report |
| K1's tools | `mutation-score` 3/3 and Candela 48/60 default-gate kills, identical before and after | IRWB-094-A report |
| K2's labs comparison | same executions, facts, analyses and events per run; two ordering and registry differences; tutorial output byte-identical | IRWB-095 report |
| K2's tidy-up | 196 emitted `.js` files byte-identical | IRWB-095 diary step 4 |
| K3's extraction | 43 of 43 strategy and one-runner tests at the extraction commit | IRWB-096 results |
| K4 | 26 nobody rows: 2 deleted, 24 unexported; 4 renames; 2 shims deleted | IRWB-097-A report |
| Tests, six CPU suites | 804 → 798; framework 246 → 234, labs 67 → 73 | scorer rows; validation outputs |
| GPU suites | 8 files, 30 tests, 0 failures, at both tags | validation outputs |
| Baselines | no differences at every cell and both tags | scorer rows; cells' reports; validation outputs |
| Merge conflicts | 1, in `labs/conformance/03-strategy-contracts.ts` | IRWB-093 diary step 2 |

## 12. Open questions

- **Should the labs effect runner's commit be one step again?** The stale-evidence window of section 5.4 is unreachable today. Closing it needs either a framework function that re-validates a prepared handle's dependencies, or an extension point on the manager through which a labs feature commits inside the framework's `commit`. The second would also give the deleted analysis-level effects a way back, if anyone wants them.
- **Is a leaf-only extension point enough?** It hosted both lab kinds without a framework change, and it keeps the walk, edit and serialization functions free of extension cases. A composite extension kind would need child slots the editor can see, which K3 chose not to build.
- **When should the unreachable branch of `group` go?** IRWB-098 left it for phase 2's runner work. A test of the rule exists only through `fork`, which never reaches it.
- **What do the remaining "nobody" types want?** Seventeen rows outside the protected files are types that exported signatures mention. Each can lose its `export` with its signature, or the signatures can stop exporting their parameter types' names; the census cannot decide which.
- **How far does a census of imports reach?** It missed the oracle's caller and the renderer's case label, and both were found by running the code. The next deletion lanes in phase 5 start from a census too, and their briefs could name the two blind spots.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Phase 1 - Evidence in the Framework, Typed and Tix Adopt It, and Three Library Moves - A Technical Deep Dive]] (report 18: phase 1, why the surface grew to 459, and the census that started this cleanup)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]] (report 17: the design, the law tests, the first census and the spike whose types are protected here)
- [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]] (report 14: the one runner that made the old spelling a wrapper, and the baselines)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):
- **IRWB-093:** the design (`ttmp/2026/11/29/IRWB-093--*/design-doc/01-design-shrinking-the-framework-before-phases-2-4.md`), the coordinator's diary (`reference/01-diary.md`, steps 1–3), the census (`scripts/01-census.mjs`, `various/02-census.json`, `03-census-report.md`) and the validation (`scripts/02-validate-merged.sh`, `various/04-validate-merged.txt`, `05-validate-after-098.txt`);
- **the round's design:** `ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, sections 7, 12 and 13;
- **the merged cells:** IRWB-094-A (`ttmp/2026/11/28/`), IRWB-095 (`ttmp/2026/11/28/`), IRWB-096 (`ttmp/2026/11/28/`, results in `analysis/01-strategy-handler-results.md`), IRWB-097-A (`ttmp/2026/11/29/`, report in `report/01-report.md`), IRWB-098 (`ttmp/2026/11/29/`), each with a design note, a diary, a report and scripts;
- **the unmerged cells:** IRWB-094-B on `k-k1-g-h/irwb-094-b` and IRWB-097-B on `k-k4-ds-x/irwb-097-b`, with worktrees under `.claude/worktrees/`;
- **the scores:** `ttmp/2026/11/27/IRWB-039--*/various/results/lanes-scores.jsonl`, the six rows whose cell starts with `k-`; the briefs `IRWB-039/scripts/27-write-briefs-k.py` and launcher `28-launch-k.sh`;
- **the code:** `src/framework/contracts/analysis-manager.ts` (`verifyTransformationSteps`), `src/labs/effects.ts`, `src/labs/objectives.ts`, `src/framework/strategy/interpreter.ts` (`handlers`, `registerStrategyLeaf`), `src/framework/strategy/ir.ts` (`StrategyLeafNodes`), `src/labs/strategy-leaves.ts`, `src/framework/passes/transformation.ts`, `bridge.ts`, `src/framework/ir/types.ts`; the tests `tests/labs/effects-objectives.test.mjs`, `tests/labs/strategy-leaves.test.mjs`, `tests/stdlib/solve.test.mjs` and `lattice.test.mjs`.
