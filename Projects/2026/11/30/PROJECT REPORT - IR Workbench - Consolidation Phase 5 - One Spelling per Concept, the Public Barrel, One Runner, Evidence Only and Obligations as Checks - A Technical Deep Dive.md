---
title: "Consolidation phase 5: one spelling per concept, the public barrel, one runner, evidence only and obligations as checks"
aliases:
  - IR Workbench, report 22
  - IR Workbench consolidation phase 5 (IRWB-113 to IRWB-121)
tags: [project, compiler, ir, translation-validation, framework-design, api-design, agents]
type: project
status: active
created: 2026-11-30
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-113
tickets: [IRWB-113, IRWB-114, IRWB-115, IRWB-116-A, IRWB-116-B, IRWB-117, IRWB-118, IRWB-119, IRWB-120, IRWB-121]
branch: research/r5
git_tags: [p5-base, p5w2-base, p5w3-base, p5w4-base, p5-done]
design_revision: c6fa016
guide_written_against: c6fa016
base_revision: 5e4df2e
wave_bases: [5e4df2e, c09039b, e4e49eb, cae92ec]
source_revision: 7bb96ef
done_revision: 328d70e
---

# Consolidation phase 5: one spelling per concept, the public barrel, one runner, evidence only and obligations as checks

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after its obligations, the checks that compare the candidate with what it was made from, have established that it means what its input meant. Two compilers run on the framework and serve as its test cases: **Typed**, a small statically typed language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Phase 3 - The Lean Phase, Definitions by Content, Two Checks of One Claim, and a Stop for Review - A Technical Deep Dive]], ended phase 3 with both of the round's measures slightly up (378 exported names, 42,142 lines) and a stop for review. This report covers what followed: the review, a revised measure, and phase 5, the ticket IRWB-113 and its lanes IRWB-114 to IRWB-121, on the branch `research/r5`. There is no report on phase 4: its library moves (4A, 4B, 4C) had already been done inside phase 1, 4D was dropped because its premise did not hold, and 4E stays in Typed, so the user judged the phase mostly done and the coordinator recorded it as such in the design's new section 14.

Five tags mark phase 5. `p5-base` (`5e4df2e`) is the commit that holds the intern guide and the wave 1 briefs; `p5w2-base` (`c09039b`), `p5w3-base` (`e4e49eb`) and `p5w4-base` (`cae92ec`) are the bases of waves 2 to 4; `p5-done` (`328d70e`) is the end, 42 commits after `p5-base`. The last commit that changes source is `7bb96ef`, the coordinator's cleanup. The design revision that started the phase is `c6fa016`, which is `p3-done` plus documents only.

Phase 5 is the phase where the round's older forms were deleted. Four earlier phases had each added a new form beside an old one, so that the regression baselines would stay byte-identical, and had planned to delete the old form once nothing called it. At `p3-done` three concepts still had two spellings: running a transformation, a check's result, and an obligation. Phase 5 left each with one. Section 1 explains why the phase's measure changed before it started. Section 2 is the intern guide and the plan it produced. Sections 3 to 6 are the four waves, section 7 the runner as it now stands, section 8 the evidence that behaviour was preserved and the list of behaviour that was changed on purpose, section 9 the numbers, section 10 how the phase was run, and section 11 what comes next.

> [!summary]
> - **The measure changed before the phase began.** The target of at most 269 exported framework names was dropped as arbitrary (the user: "the 269 was whatever"). Two measures replaced it: a public barrel, `src/framework/index.ts`, that is the only path by which code outside the framework may import it, and the count of *duplicate paths*, the spellings per concept. Lines remain the second number, and declarations are now counted once by a new rule.
> - **Each of the three concepts now has one spelling.** Running a transformation: one loop (`runChain`), entered through `run`/`runSync`, with `applyTransformation*` as two throwing aliases of a one-step chain and the plan interpreter's leaf on the same loop. A check's result: `Evidence`; `CheckResult { ok, reason?, evidence? }` survives only as the shape a hand-written check may answer, converted in one place by `evidenceOf`. An obligation: a `Check`; the five paired v6 contracts are `differentialCheck`s whose claim is the contract's old id.
> - **Behaviour was preserved where it was meant to be.** The baselines oracle printed `no differences` at every cell and every wave, the GPU suites passed 31 of 31 at all four validations, and every CPU suite passed. A short list of behaviour changed on purpose (section 8.2): an unreachable GPU now makes a CUDA lowering `undecided`, a false preservation claim at a plan leaf is a rejected candidate, and the origin comes only from the `origin` option.
> - **Phase 5 removed duplicate spellings, not lines.** Framework declarations went 373 → 369, the barrel holds 192 names, and lines rose by 148 (42,142 → 42,290), because the barrel itself is 304 lines; without it the three trees shrank by 156. Framework import declarations outside the framework fell from 353 to 135. Consolidation stops here: round 7's clients pull in the deferred work.

## 1. Why phase 5 exists, and why its measure changed

### 1.1 The vocabulary

The rest of the report depends on the following terms. They are listed in dependency order; each is defined in terms of the ones above it.

| Term | Definition | Where, at `p5-done` |
|---|---|---|
| **transformation** | Versioned code that turns an input artifact into a candidate, with declared `needs`, `requires`, `ensures` and `preserves`. A *cross* transformation goes from one IR to another (for example Tix to CUDA). | `passes/transformation.ts` |
| **application** | One transformation applied to one input with options: a manager, a store, parameters, an origin, added obligations. Its record, `Application`, is what every obligation is checked on. | `check/application.ts` |
| **origin** | The revision a candidate's meaning is compared with, usually r0, the program as the front end produced it. A tolerance (`within`) relation is always stated against it. | `RunContext.origin`, `Application.origin` |
| **outcome** | The value an application ends in: `accepted` or `unchanged` with a `result`; `ineligible`, `rejected` or `undecided` with an `error`. Every outcome carries `evidence` and one `ObligationEvidence` per obligation that ran. `orThrow` turns a refusal into a thrown `PassError`. | `passes/outcome.ts` |
| **steps and drivers** | Application code is written once as a generator that yields where an `async` function would `await`. `driveAsync` awaits each yielded value; `driveSync` refuses the first yielded promise with `<label>: a step answered asynchronously`. | `core/steps.ts` |
| **chain** | Phase 2's composition: a *term* is a `step`, a `seq` of terms with optional *spanning* checks on the chain's input and result, or an `attemptStep` that tolerates chosen refusals. `run`/`runSync` return the outcome plus a *certificate* (origin, input, result, composed relation, evidence, one report per step). | `strategy/chain.ts` |
| **plan** | Serializable JSON in the strategy language: `apply`, `sequence`, `fork`, `chooseBest`, `repeatUntilStable`, `require`, `attempt`. Its leaves name *algorithms* by id and version in an `AlgorithmRegistry`; `execute`/`executeSync` interpret it. The workbench's presets and Tix's scheduling rule are plans. | `strategy/ir.ts`, `interpreter.ts` |
| **`Evidence`** | What a check established: a claim, a verdict (`holds`, `fails`, `unknown`), a strength (`proved` > `sampled` > `declared`), a method, premises, optional counts, witness, parts and `detail`. | `check/evidence.ts` |
| **`Check`** | `{ id, version, run(subject): Evidence }`, the framework's one form of a check. | `check/evidence.ts` |
| **`CheckResult`** | The older result shape, `{ ok, reason?, evidence? }`, which phase 1 had extended with an optional `verdict`. | `contracts/types.ts` |
| **differential** | A check that runs a baseline artifact and a subject on the same generated cases and compares their outcomes. Its *tally* (`DifferentialEvidence`) counts agreements, disagreements and inconclusive cases and keeps the first counterexamples. Per-case verdicts are memoized process-wide in `REUSE` under a subject key. | `contracts/differential.ts` |
| **v6 contract** | A `TransformationDefinition` built with `defineTransformation`: ports, conditions, correspondence requirements, verified by the `AnalysisManager`, which records a `ContractExecution`. A *paired* contract is one whose only content is one differential. | `contracts/` |
| **barrel** | An `index.ts` that re-exports other modules. Each framework directory has one; phase 5 adds a top-level one, the *public barrel*. | `src/framework/index.ts` |
| **lane, wave, cell** | A *lane* is one unit of work with its own ticket and its own files. Lanes that touch disjoint files run in parallel as a *wave*, from a tagged base commit. A *cell* is one coding-agent configuration (a model, a harness, an effort level) running one lane in its own git worktree; the coordinator merges cells by cherry-picking. | IRWB-039's launchers |
| **scorer** | The coordinator's script that checks a finished cell against its wave's base: build, `tsc`, formatting, assertion lines removed, `todo` left, baselines, oracle files touched. | `IRWB-039/various/kit/p5w*-score.log` |
| **census** | A script that resolves every import in the repository with the TypeScript checker and attributes it to its defining symbol, so that a name re-exported through barrels is one row. It classifies each framework symbol by who imports it. Every phase now ends with one. | `IRWB-113/scripts/01-census.mjs`, `07-census.mjs` |
| **baselines** | The regression oracle `IRWB-039/scripts/02-baselines.mjs check`: per corpus program, RV32 image hashes, instruction counts, the number of edit records per pass (which the script calls its census), CUDA source hashes and `optimizeTix` revisions, compared with a recorded file. It must print `no differences`. It records no evidence, no manager record and no import path. Lanes may not edit it. | `ttmp/2026/11/27/IRWB-039--*/` |

### 1.2 The stop, and the review

The round's design (IRWB-079, section 8) has a stop rule: if the round's two measures, exported framework names and lines of the framework plus the two compilers, have not gone down after a phase, stop and review before the next. Phase 3 ended with names 377 → 378 and lines 42,109 → 42,142, so the rule applied (report 21, section 9). The question for the review was the round's surface target, a `todo` test in `c0-laws.test.mjs` asking for at most 269 exported names, which would have meant removing 109 names (29% of the surface) in one phase after phases that had each moved the count by a few names.

The coordinator put the question to the user with a recommendation. The user's answer is in the IRWB-113 diary, step 1:

> "phase 4 is mostly done, right? phase 5 is about reducing the exports. What do you thinik? the 269 was whatever, just an arbitrary target from a while ago. What wouldl you do ?"

The coordinator recommended dropping the exported-name count as the measure, for two reasons that phase 3 had made concrete. First, the count can be lowered without narrowing the API: phase 3's census found sixteen framework types with no importer, all of them public vocabulary that appears in exported signatures, and `tsc` accepted unexporting fourteen of them. Doing so would have moved the number and left the API as it was. Second, 153 of the 378 names are used only between framework modules, and TypeScript requires a name to be exported for another module to import it, so a large share of the count measures the framework's internal wiring rather than what a domain can reach. The user agreed ("ok, update design doc, and implement"), and the coordinator wrote the design's section 14 (`c6fa016`).

### 1.3 The measures that replaced the target

Section 14.2 of the design replaces the target with two measures and keeps lines as the second number.

**The public barrel.** `src/framework/index.ts` exports exactly the domain-facing API: what `src/typed`, `src/tensor`, `src/workbench`, `src/labs` and `tools/` use. Every file outside the framework imports it only through that file, and a test checks that. The barrel's size is the API's size, and a change to it is a change to the API that a reviewer sees as a changed line in one file. This measure answers the objection to the old count directly: a type used in a public signature is in the barrel because a domain names it, and a name that only another framework module imports is not.

**Duplicate paths.** For each concept, the number of spellings that still exist. A *spelling* here is one way of writing the same thing that has its own callers: two functions that both run a transformation, two record shapes that both say what a check found. Each extra spelling costs every reader, because a reader of results that come in two shapes must handle both. Three concepts had two spellings at `p3-done`:

| Concept | The spelling that stays | The spelling that goes |
|---|---|---|
| running a transformation | the chain's `run` / `runSync` over the runner's phases | the bridge (`passes/bridge.ts`), and `applyTransformation*` / `execute*` as separate entry points |
| a check's result | `Evidence` | `CheckResult`, `Assurance`, `assuranceOf` and phase 1's compatibility views |
| an obligation | a `Check` | a paired v6 contract wrapping one differential (`typed.optimization` and its version 2, `typed.lower-rv32`, `rv32.select`, `tensor.lower-cuda`) |

**Declarations, counted once.** The old counting rule in `c0-laws.test.mjs` counted a name again in every file that re-exported it, so it printed 378 while the census found 373 framework symbols (five re-exports were counted twice), and it would have counted the new barrel's 186 names a second time. The guide's finding 8 replaced it with a rule that counts every name declared with `export const|let|function|class|interface|type|enum` in a file under `src/framework`, once, and does not count `export { … } from`, `export type { … }`, `export *` or any `index.ts`. At `p5-base` the new rule gives 373, the census's figure. The test prints two diagnostics, `framework declarations` and `public barrel names`, and the 269 `todo` was deleted.

The design also says what happens after phase 5, and this shaped how the phase was read. Section 14.4: stop consolidating, and build the three round 7 clients the core was designed for. Because the round ends after phase 5 whatever the numbers, the guide recommended that the phase's acceptance be the duplicate-path table reaching its right-hand column, with the two numbers reported both ways, rather than a stop rule on lines.

## 2. The guide and the plan

### 2.1 The guide's headline: the three concepts are not symmetric

As in phases 1 to 3, an intern guide came before any brief. The guide (`IRWB-113/design-doc/01-phase-5-intern-guide-one-spelling-per-concept.md`, 20,676 words, written by an Opus cell against `c6fa016`) inventoried the barrel and the duplicate paths, ran five probes, and listed 32 findings, 8 of them blocking. Its probes:

| Probe | What it shows |
|---|---|
| `01-census.mjs` | phase 3's census, copied: every framework and library symbol classified by who imports it (499 symbols, 373 framework) |
| `02-barrel-inventory.mjs` | every import of a framework module from outside `src/framework`: name, defining symbol, import path, whether type-only |
| `03-runner-equivalence.mjs` | nine applications through the runner's drivers and through a one-step chain, compared field by field |
| `04-barrel-draft.mjs` | a draft `index.ts` from probe 02, formatted by prettier, and the import lines each domain file would have |
| `05-barrel-table.mjs` | the per-name table of the barrel inventory |

Probe 02 found 1,335 import bindings of framework symbols from 161 files outside the framework; the 74 non-test files among them imported from 37 different framework paths. The domains imported 186 distinct framework names: 125 by Typed, Tix, the workbench or tools, and 61 by labs only. 66 of the 186 arrived by two paths, for example `AnalysisManager` through both `contracts/analysis-manager` and `contracts/index`.

The guide's main result is that the three concepts differ in cost. Running a transformation had two loops over the runner's phases, `runApplication` and `runChain`, behind four entry points per driver, and probe 03 showed that a one-step chain already produced the same artifacts, statuses, errors and manager records as the runner's own drivers in all nine cases; only three record fields and the handling of the origin differed. So "one runner" was cheap. The bridge that lets a plan run a transformation was not, because the plan language has operators the chain lacks. A paired contract did five things beyond running its differential, each needing a replacement or a decision. And `CheckResult` could not be deleted, because the baselines oracle itself answers one.

### 2.2 The findings that changed the plan

- **5B cannot delete the plan registries or fold `execute*` into `run`** (finding 1, blocking). A plan is data that names its leaves by id and version, so something must map names to code. And plans use `fork`/`chooseBest` (the workbench presets `fastest`, `smallest`, `fastest-all`), `repeatUntilStable` (`cleanup`) and `require`/`binding` (Tix's scheduling rule, where a decision's result becomes the next transformation's parameter), none of which the chain has. The plan interpreter stays; only the bridge can move onto the chain.
- **The oracle is a client of the framework** (finding 2, blocking). `02-baselines.mjs` imports `applyTransformationSync` from `dist/framework/passes/index.js` and times 50 applications of Tix `inline` whose `ensures` answers `{ ok: true }`, a `CheckResult`. If that directory barrel, that function, or `CheckResult` as an answer disappears, the acceptance script throws before printing anything. Every brief kept all three.
- **A one-step chain is not yet its step** (finding 3, blocking). Probe 03's three differences, shown in section 3.2, had to go before the drivers could become exact aliases.
- **5P done first would collide with every lane** (finding 4). The rewrite touches the import lines of 74 files that 5B, 5D and 5E also edit, and a barrel written first lists names the later lanes remove. The lane was split (section 2.4).
- **The counting rule double counts** (finding 8, blocking). Section 1.3.
- **A paired contract does five things besides its differential** (finding 11): port validation, a correspondence requirement, a manager execution record, contract-shaped evidence that four readers depend on, and a `ContractError` cause that Tix's `byCause` branches on. 5E needed framework checks before the domain sites could move (5E-1 before 5E-2).
- **The claim `typed.optimization` is a key** (finding 18, blocking). `Program`'s step record finds the evidence part with that claim to print its `40/40`, and four Typed tests pin the string.
- **`CheckResult` cannot be deleted outright** (finding 24). It is the answer of seven callback kinds, 52 test literals in 17 files, and the oracle's gate; a property fact's id is a fingerprint of its checker's `CheckResult`.
- **Removing the origin's old channel too early changes what the meaning check compares** (finding 21, blocking for 5B-2 and 5E-2). About a dozen callers passed the origin only as `inputs: { origin }`. If the fallback that reads it there were removed before they moved, an application's origin would become its input, and the meaning check would compare each candidate with the previous revision instead of with r0.
- **Six further concepts have two spellings** (finding 27, the guide's M1 to M6): the relation (a string on every transformation, a record on every step), the origin (a field and `inputs.origin`), an application's result (`PassResult`, `TransformationResult`, and `Pass` as an alias of `Transformation`), composition (plans and chain terms, with two different operators both named *attempt*), a refusal (`Outcome.status`, `PassError.code`, and the type of an error's cause), and colliding names (`Check` as an interface and as a value type; `diff` in two modules). M2, M3, M5 and M6 were assigned to lanes; M1 and M4 were deferred with reasons.

### 2.3 The decisions

The coordinator took the guide's recommendation on every decision point (diary, step 2). The decision numbers are the guide's; 5P-1 and 5P-2 as decision numbers are not the lane parts of the same names.

| # | Decision | Chosen |
|---|---|---|
| 5P-1 | order of the barrel work | (b) the barrel and its tests first, the import rewrite last |
| 5P-2 | how tests import | R2: a domain test imports like a domain (through the barrel); `tests/framework` and `tests/stdlib` stay white-box |
| 5P-3 | counting rule | (b) declarations once, barrel separately |
| 5P-4 | directory barrels | (a) kept, internal (the oracle and framework tests import them) |
| 5B-1 | a one-step chain's outcome | (a) the step's own outcome plus the certificate |
| 5B-2 | the four drivers | (b) `applyTransformation*` kept as throwing aliases; `applyOutcome*` replaced by `run`/`runSync` |
| 5B-3 | the bridge | (ii) moved to `strategy/leaves.ts`, running the chain |
| 5B-4 | `execute*` | (a) kept as the plan language's entry |
| 5E-1 | where a differential's check form lives | (a) `contracts/differential.ts`, beside the spec |
| 5E-2 | the coverage requirement | (a) a `coverage` check (later reversed: section 3.4) |
| 5E-4 | the differential check's claim | (a) the paired contract's id |
| 5E-5 | an executor that cannot run | (a) `unknown` |
| 5D-1 | scope of evidence-only | (b) `CheckResult` kept as an input shape, converted at one place |

### 2.4 Lanes, waves and cells

The phase has four lanes, named after the design's section 14.3: **5P**, the public barrel; **5B**, one runner; **5D**, evidence as the only result shape; **5E**, obligations as `Check`s. The guide split three of them into parts and ordered the parts into four waves by what each needs and which files each edits.

```mermaid
flowchart LR
  subgraph W1["Wave 1: framework additions (p5-base)"]
    P1["5P-1 barrel, counting rule,<br/>public-api test<br/>IRWB-114, Terra low"]
    B1["5B-1 unit law of a<br/>one-step chain<br/>IRWB-115, Sol medium"]
    E1["5E-1 differentialCheck,<br/>onUnavailable, coverage, tallyOf<br/>IRWB-116-A Opus / -B Astra"]
  end
  subgraph W2["Wave 2: adoption (p5w2-base)"]
    E2["5E-2 five paired contracts<br/>deleted<br/>IRWB-117, Opus"]
    B2["5B-2 drivers as aliases;<br/>runApplication, runTransformation deleted<br/>IRWB-118, Sol medium"]
  end
  subgraph W3["Wave 3 (p5w3-base)"]
    B3["5B-3 bridge into<br/>strategy/leaves.ts<br/>IRWB-119, DeepSeek xhigh"]
    D["5D evidence only<br/>IRWB-120, Astra medium"]
  end
  subgraph W4["Wave 4 (p5w4-base)"]
    P2["5P-2 applyOutcome deleted;<br/>every import through the barrel<br/>IRWB-121, DeepSeek xhigh"]
    Z["cleanup and census<br/>coordinator"]
  end
  B1 --> B2
  E1 --> E2
  E2 --> D
  B2 --> D
  B2 --> B3
  E2 --> B3
  P1 --> P2
  B3 --> P2
  D --> P2
  P2 --> Z
  style Z fill:#eeeeee
```

**Why the barrel was split, and its rewrite went last.** The guide's file-ownership table (section 9.1) gives every file one owner per wave. Three framework files have several owners across the phase: `passes/transformation.ts` (5E-1's one line widening `Ensures`, then 5B-2's loops and drivers, then 5D's callbacks and records, then the cleanup's origin fallback), `strategy/chain.ts` (5B-1, 5B-2, 5D), and `check/application.ts` (5E-1, then 5D). The waves are arranged so that each has one owner at a time. A rewrite of every domain file's imports cuts across all of this: it edits the top of 74 non-test files and 57 domain test files, and 5B, 5D and 5E each edit the imports of the files they change. Done first, it would either have to wait for every lane or collide with every lane; done in the middle, it would have to be redone after the lanes that remove names. So 5P-1 adds the barrel and its tests in wave 1 and changes no domain file, and 5P-2 rewrites the imports once, in wave 4, against the final names. Between them, a lane that deletes or renames a public name edits that name's line in the barrel, which is one name per line so that two lanes rarely touch the same line.

**The cells.** The cell matrix since 2026-11-28 uses Opus and Codex Sol or Astra at medium effort for design-bearing work, Pi DeepSeek Flash at xhigh effort for specified moves, and Codex Terra at low effort for small fixes. DeepSeek was chosen for the moves because it had finished phase 3's 3C-2 in 26 minutes while the GLM cell on the same lane timed out after three hours (report 21, section 7.2). 5E-1 ran twice, on Opus and on Codex Astra, and the coordinator chose between them by blind review, because the two check forms it adds would be copied by every 5E-2 site.

| Wave | Lane | Ticket | Cell |
|---|---|---|---|
| 1 | 5P-1, the barrel, its test, the counting rule | IRWB-114 | Codex Terra low |
| 1 | 5B-1, the unit law | IRWB-115 | Codex Sol medium |
| 1 | 5E-1, two `Check`s, `onUnavailable`, `tallyOf`, `Ensures` | IRWB-116-A, IRWB-116-B | Opus; Codex Astra medium; blind review |
| 2 | 5E-2, the five paired contracts deleted | IRWB-117 | Opus |
| 2 | 5B-2, the drivers as aliases | IRWB-118 | Codex Sol medium |
| 3 | 5B-3, the bridge on the chain | IRWB-119 | Pi DeepSeek Flash xhigh |
| 3 | 5D, evidence only | IRWB-120 | Codex Astra medium |
| 4 | 5P-2, the import rewrite | IRWB-121 | Pi DeepSeek Flash xhigh |
| 4 | census and cleanup | — | coordinator |

The briefs were written by `IRWB-039/scripts/38-`, `40-`, `42-` and `44-write-briefs-p5w*.py` and launched by `39-`, `41-`, `43-` and `45-launch-p5w*.sh`. Each brief told the cell to read the guide's sections 1, 2, 9, 10 and its own lane, to write a design note and commit it before changing code, to keep a diary, to put probes in its ticket's `scripts/`, to leave the oracle and the GPU tests alone, and to stop and ask if a file outside its scope blocked it.

## 3. Wave 1: three framework additions

Wave 1 adds new forms beside the old ones and changes no domain file. Its three lanes are independent of each other.

### 3.1 5P-1: the barrel and the counting rule (IRWB-114, Terra low)

The Terra cell generated `src/framework/index.ts` from the inventory: 186 names, 108 values and 78 types, grouped by defining module, values and types in separate blocks, sorted, one name per line. The types need `export type` lines because the repository compiles with `verbatimModuleSyntax` (finding 7). Two names collide among the domains' imports, and a barrel cannot `export *` both members of a collision (TypeScript error TS2308), so each got one public name: `strategy/editing`'s `diff` is exported as `diffPlans`, and the contracts' value `Check` (a `ValueType<CheckResult>`, not the `Check` interface) is exported under the name 5D would give its declaration, `CheckResultType`.

```ts
// src/framework/index.ts at p5-done (opening lines)
// Public framework surface, grouped by defining module.

// ./check/application.js
export { fromDifferential } from './check/application.js';
export { tallyOf } from './check/application.js';

// ./check/evidence.js
export { all } from './check/evidence.js';
export { byParts } from './check/evidence.js';
export { declared } from './check/evidence.js';
export { firstDecided } from './check/evidence.js';

// ./check/evidence.js
export type { Check } from './check/evidence.js';
export type { Counts } from './check/evidence.js';
export type { Evidence } from './check/evidence.js';
…
```

The lane also changed the counting rule (section 1.3), deleted the 269 `todo`, and added `tests/framework/public-api.test.mjs` with four tests: every value the barrel names exists at runtime; outside the framework, imports use the barrel; the barrel exports exactly what the domains import; no framework module imports the barrel. The last one prevents an evaluation cycle, since a framework module that imported the top-level barrel would import every other framework module through it. The middle two were committed as `todo: '5P-2'`, to be turned on by the rewrite.

The barrel came to 285 lines, not the 164 the guide's probe 04 had estimated: one `export` line per name with a comment and a blank line per group. The lane changed no behaviour and ran in about twelve minutes.

### 3.2 5B-1: the unit law of a one-step chain (IRWB-115, Sol medium)

**The law.** A sequence of one step should be that step. The design writes it `seq(s) = s`, the unit law of composition. For the runner it means something testable: running one transformation through the chain must give the same outcome as running it through the runner's own driver, so that the drivers can be rewritten as thin aliases of a one-step chain without any caller noticing.

Probe 03 ran nine applications both ways at `c6fa016`: a Typed pass that is accepted and one that changes nothing, the deliberately wrong `div-to-shift` that is rejected, the pending and the checked `typed.lower-rv32`, Tix `inline`, an ineligible application, a check that returns a promise under the synchronous driver, and the oracle's own timing gate. The artifacts' revisions, the statuses, the refusals' error codes and messages, and the manager's execution records were equal in all nine. Three record fields differed, and a fourth difference was in the code:

| Field | Runner's driver | One-step chain at `c6fa016` | Cause in `chain.ts` |
|---|---|---|---|
| `evidence.claim` | the transformation's id, e.g. `typed.cfg` | `chain`, with the step's evidence as its one part | `finish` built `all('chain', …)` for every term |
| an unchanged application | `result.pass` is `typed.cfg@1`; evidence `holds/declared` | `result.pass` is `chain@1`; evidence `holds/proved` | `finish` made its own result when no step was kept |
| a promise under the synchronous driver | `Pass tensor.inline: a step answered asynchronously…` | `run: a step answered asynchronously…` | `driveSync(…, 'run')` |
| `inputs` of the application | what the caller passed | the caller's `inputs` plus `origin` | `originInInputs: true` on every step |

**The change.** `finish` now returns a bare step's own outcome with the certificate attached, the synchronous driver labels a bare step's promise error with the step's id, and the generator behind both drivers is exported as `runSteps` so that other entry points can delegate to it:

```ts
// strategy/chain.ts, finish() at p5-done
if (term.kind === 'step') return { ...steps[0].outcome, certificate: cert };
if (failure && !('result' in failure)) return { ...failure, obligations, evidence, certificate: cert };
… // a seq: the chain's own result, as before

/** Run a term (or one transformation) as steps for either driver. */
export function* runSteps(term: Term | AnyTransformation, input: Artifact, ctx: RunContext = {}) {
  return yield* runChain(asTerm(term), input, ctx);
}
export function runSync(term: Term | AnyTransformation, input: Artifact, ctx: RunContext = {}) {
  const normalized = asTerm(term);
  return driveSync(runSteps(normalized, input, ctx), normalized.kind === 'step' ? `Pass ${normalized.id}` : 'run');
}
```

Three points about the scope of the law matter. It applies to the bare `step` term only, which is what an alias builds. A singleton `seq`, and in particular `seq(attemptStep(t))`, which `optimizeTix(p, ['inline'])` and a one-pass pipeline build, keeps the sequence semantics, so tolerated refusals still become `unchanged` there and the baselined paths are untouched. An unchanged bare step now reports `pass: t@version` and its own `declared` evidence, as the drivers did. And the chain no longer adds `origin` to a step's `inputs` (the `originInInputs: true` flag is gone); it still *reads* the old channel, `ctx.origin ?? ctx.inputs?.origin ?? input`, because of finding 21. The removal of that read came only in the cleanup (section 6.2).

The law became a table test in `c2-chain.test.mjs`: the nine cases under both drivers, 18 tests plus one origin test, committed as `todo` first and enabled with the change. Each compared the two sides' status, every result key (with correspondences compared by pairs), evidence, obligations, refusal fields and error code and message. Framework declarations went 373 → 374 (`runSteps`).

### 3.3 5E-1: two checks in the framework, chosen by blind review (IRWB-116-A Opus, IRWB-116-B Astra)

**What the lane adds.** A paired contract existed because a differential was a v6 invariant, and the only way to make an invariant a transformation's obligation was to wrap it in a contract that the manager verified. 5E-1 gives a differential a second form, a `Check` on an application, beside the invariant form, which tools, tests and the worker pool still use:

```ts
// contracts/differential.ts at p5-done
export interface DifferentialCheck<A> extends Check<A> {
  readonly invariant: DifferentialInvariant<any>;     // the spec stays reachable (machAgrees, the workers)
}
export function differentialCheck<P extends Ports, A = Application<any, any>>(
  invariant: DifferentialInvariant<P>,
  bind: (ctx: A) => PortValues<P>,
  { claim = invariant.id }: { readonly claim?: string } = {},
): DifferentialCheck<A> {
  const spec = differentialSpec(invariant);
  const seed = spec.seed ?? 1, maxCx = spec.maxCounterexamples ?? 5;
  const evidence = (tally: DifferentialEvidence): Evidence => fromDifferential(claim, tally);
  return Object.freeze({
    id: claim, version: invariant.version, invariant,
    run(ctx: A): Evidence | Promise<Evidence> {
      const tally = drive(differentialSteps(spec, bind(ctx), seed, maxCx, { onUnavailable: 'unknown' }));
      return tally instanceof Promise ? tally.then(evidence) : evidence(tally);
    },
  });
}
```

The check runs the invariant's own generator, `differentialSteps`, on the ports `bind` names. It therefore uses the same generated cases, the same `REUSE` keys, the same per-case verdict memo, the same in-flight batch sharing (`IN_FLIGHT`) and the same `decide` hook that sends a batch to a GPU. Two calls on equal ports, one through the invariant and one through the check, share verdicts. `drive` returns a value when nothing was delegated, so a synchronous driver can run the check, and a promise when `decide` took the cases.

The lane also added `tallyOf(evidence)`, which finds a differential's tally in an evidence tree (the evidence's `detail` if it is a tally, else the first tally among its parts, depth first) and replaces two domain copies; `coverage(req)`, a correspondence requirement as a check (section 3.4); `correspondenceFailure`, the manager's correspondence validation moved to `ir/correspondence.ts` and made to return a reason instead of throwing, so that the manager and the check share it; and one line that widens `Ensures` to admit a `Check<Application>`, which the runner already discharged but the type did not allow.

**`onUnavailable`.** The design (section 4.3) lists "a GPU that is unreachable" as `unknown`: the check could not be run, so it established nothing either way. Before phase 5 the CUDA check made it a failure in the outcome (`fails/sampled`, outcome `rejected`) and `undecided` only in Tix's own `CudaCheckResult`, through `byCause`'s test of the error's type (report 18, section 12). 5E-1 adds an option to `differentialSteps`. Under `onUnavailable: 'unknown'`, which only the check form sets, a rejected `decide` promise is caught; the cases it held are counted as `undecided`; none of their verdicts is memoized, so a later run retries them; and the tally's reason is the error's message. A fault in `cases`, `run`, `compare`, or a `decide` answer of the wrong length still throws, because those are bugs, not an absent executor. The invariant keeps the old behaviour, so the manager and the tools see no change.

The one subtle case is what the tally's verdict should be when the executor is gone but some cases were decided before. The status rule at `p5-done`:

```ts
// contracts/differential.ts, tally()
// a case decided elsewhere before (a replayed disagreement) still refutes; otherwise an undecided case leaves it open
status = disagree ? 'disagree' : agree && !undecided ? 'agree' : 'inconclusive';
```

A differential's claim is a conjunction over its cases: every sampled case agrees. Under Kleene's strong three-valued logic a conjunction with one false conjunct is false whatever the unknown conjuncts are, and a conjunction with no false conjunct and at least one unknown is unknown. So a memoized disagreement, which is a recorded counterexample for exactly this subject, makes the claim `fails` even when the other cases could not be run; only when no decided case disagrees does an undecided case leave the claim open. The brief had said the verdict is `unknown` when the executor rejects. The Opus cell kept `fails` for the case where a replayed verdict disagrees, explained why in its report, and tested both cases.

**The blind review.** The two cells, Opus (IRWB-116-A) and Codex Astra (IRWB-116-B), built the same lane from the same brief and both scored clean: build, `tsc`, suites, baselines `no differences`, no assertion lines removed, oracle untouched. The coordinator had them compared without names, as X (Opus) and Y (Astra), with probes in `IRWB-113/scripts/review-5e1/`:

| Probe | Result |
|---|---|
| `p1-unavailable.mjs`: an executor that rejects after case 0 was memoized as a disagreement | **X answers `fails`. Y answers `unknown` while its own evidence carries `counts.fails: 1` and a witness**: Y's `differential.ts:441-449` overrides the verdict to `unknown` unconditionally when the executor is unavailable |
| each cell's tests on the other's build (`cross/`) | Y's 7 tests pass on X's build; X's 9 tests fail 3 on Y's: the coverage record test, the "nothing memoized" test, and the replayed-disagreement test (`'unknown' !== 'fails'`) |
| `e1-manager-msgs.mjs`: the manager's refusals | byte-identical to `p5-base` on both, 17 cases |
| `p2-lowering.mjs`: the 5E-2 shape of `typed.lower-rv32` | agrees with `loweringContract` on four projects, 8 of 8, on both |

The first probe decided the review. In 5E-2 the CUDA lowering's obligation becomes this check, and Tix reads an `undecided` outcome as "CUDA evidence unavailable". Under Y's rule, a CUDA unit that had already been refuted on some cases would be reported as undecided whenever the GPU was then unreachable, and the counterexample in the evidence would be ignored by every reader that looks at the verdict. X was merged.

The probe in question is short enough to show:

```js
// review-5e1/p1-unavailable.mjs, case (a)
const key = (v, n) => (n === 0 ? 'shared' : `a${v}:${n}`);           // case 0 shares one subject key
const first = C.differential(spec('p1.a', (_i, _c, todo) =>
  Promise.resolve(todo.map(i => (i === 0 ? { v: 'disagree', reason: 'case 0 differs' } : { v: 'agree' }))), key));
await C.differentialCheck(first, x => x).run({ a: 0, b: 0 });         // memoizes case 0 as a disagreement
const second = C.differential(spec('p1.a', () => Promise.reject(new Error('GPU unreachable')), key));
const e = await C.differentialCheck(second, x => x).run({ a: 0, b: 1 });   // case 0 replays; 1–3 are undecided
```

The helper `spec` builds a differential with four cases, baseline port `a` and subject port `b`. The subject-key function gives case 0 the same key in both runs and the other cases different keys, so the second check replays the first check's disagreement for case 0 and sends cases 1 to 3 to an executor that rejects. The correct answer is `fails` with one counterexample; Y's answer was `unknown`.

### 3.4 Coverage, found vacuous and dropped

The guide's plan for the paired contracts' correspondence requirements (`covers` with coverage `nonempty` on the two Typed lowerings, `kernels` with coverage `partial` on the CUDA lowering) was a `coverage` check. The guide had already found the requirement mostly tautological on the runner's path (finding 13): the runner builds the correspondence record from the requirement's own id and relation, so those always match, and what remained substantive was that the mapping is not empty (`nonempty`) and that every entity the IR type declares appears in the adapter's projection.

The Opus cell's probe `03-empty-mapping.mjs` narrowed it further. The runner completes a producer's correspondence over both entity lists: an entity the producer did not map gets a `removed` or `inserted` entry. So a record built by the runner is never empty, `checkCoverage`'s `empty`, `source` and `target` failures cannot occur, and with a producer that returns an empty list all five coverage values (the levels a requirement may demand, among them `nonempty` and `partial`) accept, in the manager and in `coverage` alike. The review confirmed it on four projects with a producer returning `correspondence: []`. Every `EntityCorrespondence` the framework builds goes through `makeCorrespondence`, which accounts for every source and target entity, so no coverage value can refuse one.

The coordinator's decision (diary, step 3): "a check that cannot fail is not evidence." Coverage was not ported in 5E-2. What substance was left, that each IR type's entities appear in its adapter's projection, became one domain test per lowering. 5E-2 then found that even that half checked nothing on the Typed side (section 4.1), and the cleanup deleted `coverage()` from the framework once nothing called it (section 6.2).

### 3.5 Wave 1 merged

The coordinator merged 5P-1 and 5B-1 (disjoint files) and then X, and validated with the GPU suites (`various/07-validate-wave1.txt`): build and `tsc` ok; typed 273, framework 281 with 2 `todo`, workbench 35, tensor 109, stdlib 93, labs 73; baselines `no differences`; GPU 31 of 31. Framework declarations 379 (373, plus five from 5E-1's checks and one for `runSteps`), barrel 186, lines 42,620. Of the 478 new lines, 285 are the barrel. From this wave on, the validation script printed the declarations and the barrel instead of the old count.

## 4. Wave 2: adoption

### 4.1 5E-2: the five paired contracts deleted (IRWB-117, Opus)

Each factory kept its name and now returns a `differentialCheck` instead of a contract, so that call sites changed little. Before and after, for the optimization contract:

```ts
// typed/passes.ts at p5-base
export function optimizationContract(params: MeaningParams = {}): TransformationDefinition<any, any> {
  const check = meaningKept(params);
  return defineTransformation({
    id: 'typed.optimization', version: check.version,
    description: 'an optimization keeps the meaning of the original program',
    inputs: { input: BlocksIR, origin: BlocksIR }, outputs: { output: BlocksIR },
    ensures: [{ invariant: check,
                bindings: { origin: { from: 'inputs', port: 'origin' }, candidate: { from: 'outputs', port: 'output' } } }],
  });
}
// typed/passes.ts at p5-done
export function optimizationContract(params: MeaningParams = {}) {
  return differentialCheck(
    meaningKept(params),
    app => ({ origin: app.origin as Artifact<TypedBlocks>, candidate: app.candidate }),
    { claim: 'typed.optimization' },
  );
}
```

The `bind` function replaces the contract's port bindings. Where the contract read the origin from an input port named `origin`, the check reads `app.origin`, the application's own field. That is why finding 21 mattered: once the meaning check reads `app.origin`, the application must have the right origin, which during waves 2 and 3 still came from either the `origin` option or the fallback to `inputs.origin`.

**The claim is the contract's old id** (decision 5E-4). The evidence part the check produces has claim `typed.optimization`, so `Program`'s step record still finds it and prints `40/40`, and the four Typed tests that pin `40/40` and `160/160` passed unchanged. The invariant's own id, `typed.meaning-kept`, stays in the tally's `invariant` field. The same pattern was applied to `strongOptimizationContract` (claim `typed.optimization`, version 2's differential), `loweringContract` (claim `typed.lower-rv32`, `rv32.image-agrees`), `selectionContract` (claim `rv32.select`, `rv32.mach-agrees`), and the CUDA lowering's obligation (claim `tensor.lower-cuda`, `tensor.cuda-meaning`).

**The readers moved to `tallyOf` and to the outcome's status.** Tix's `byCause` decided whether a refused CUDA application was rejected or undecided by testing the *type* of the error's cause; without a contract there is no `ContractError`, and every refusal would have read as undecided (finding 12). Its replacement reads the outcome's status:

```ts
// tensor/cuda-contract.ts at p5-base
const byCause = (error: unknown, tally: DifferentialEvidence | undefined): CudaCheckResult => {
  if (!(error instanceof ContractError))
    return cudaUndecided(error instanceof Error ? error.message : String(error));
  const first = tally?.counterexamples[0];
  return { accepted: false, relation: 'exact', status: 'rejected',
           reason: first ? `${JSON.stringify(first.case)}: ${first.reason}` : error.message };
};
// tensor/cuda-contract.ts at p5-done
const refusal = (o: Exclude<Outcome<Module, CudaUnit>, { readonly result: unknown }>): CudaCheckResult => {
  if (o.status === 'ineligible') return cudaUndecided(o.error.message);
  const tally = tallyOf(o.evidence);
  const reason = tally?.reason ?? o.error.message;
  if (o.status === 'undecided') return cudaUndecided(reason);
  const first = tally?.counterexamples[0];
  return { accepted: false, relation: 'exact', status: 'rejected',
           reason: first ? `${JSON.stringify(first.case)}: ${first.reason}` : reason };
};
```

This is concept M5 reduced to one spelling for this consumer: a refusal is read by the outcome's status, not by an error's type. With `onUnavailable: 'unknown'`, an unreachable GPU now gives an `undecided` outcome directly, and `refusal` maps it to the same `CudaCheckResult` that `byCause` produced, so `tests/tensor/evidence.test.mjs` and `cuda-outcome.test.mjs` passed unchanged.

The other readers: the workbench's `tallyOf` copy and Tix's were replaced by the framework's; the Typed backend's `rejection` names the failing check from `tallyOf(evidence)?.invariant`; `machAgrees` reads the spec from the check's `.invariant` instead of digging it out of `selectionContract(check).ensures[0].invariant`; the backend's spanning check is `...loweringContract(o.check)` instead of `contractCheck(loweringContract(…))`; and `tools/candela-o2.mjs` reads the `typed.optimization` part of the result instead of the truthiness of `result.contract`.

**What the runner records instead of the manager.** These five obligations no longer produce a `ContractExecution`, so the dozen test files that read `manager.snapshot().executions` for them now read the outcome: `obligations` (one entry per obligation, whose `check` is `Evidence` with the tally as `detail`) and `evidence`. Every changed test is listed in the cell's report with what it asserted and what it asserts now; the strings and verdict tests the brief listed as fixed did not change. One test changed for a reason the guide had already flagged: `passes.test.mjs:26` asserted `s.result.contract.status ?? 'ok'`, which was vacuous because a prepared execution has no `status` field (finding 19). It now asserts that each revision's `typed.optimization` part holds with no failing case.

**What the cell found that the guide had wrong.**

- **The Typed half of the projection test checks nothing.** `typed.blocks`, `rv32.mach` and `rv32.image` declare no `entities`, and `correspondenceFailure` skips a type without them, so the dropped `covers` requirements had never checked a single Typed entity. Only Tix's `kernels` requirement had substance, because both Tix types declare entities. The cell wrote one projection test per domain; the Typed one pins the absence and checks any type that does declare entities.
- **Finding 20 is narrower than stated.** After 5E-2, `result.contract` is still a truthy view (the function check's `CheckResult`), so `candela-o2`'s old line still reported `agree` correctly; it would have gone silent only when 5D removed the field. The cell fixed the tool in advance and showed old and new agree on every step of blend's O2.
- **The bridge's `contract` option is typed `TransformationDefinition`**, so `typed/strategies.ts` had to pass the check `as never`. 5B-3's `also` removed the cast.
- **`app.origin` is `Artifact<unknown>`**, so each meaning check's `bind` casts it. The cell did not propose an origin type parameter on `Application` for two casts.

Numbers: Typed −68 lines, Tix −62, framework +1; barrel 186 → 187 (`contractCheck` out; `differentialCheck` and `tallyOf` in). `defineTransformation`, `TransformationDefinition` and `ContractError` stay in the barrel because labs imports them. The cell took 28 minutes.

### 4.2 5B-2: the drivers as aliases, a scope stop and a relaunch (IRWB-118, Sol medium)

With the unit law in place, the four driver functions could become aliases of a one-step chain, and the runner's own loop could go. The target shape, from the guide:

```ts
// strategy/chain.ts at p5-done (abridged): the remaining driver aliases, next to the one loop
function* applySteps(t, before, { params, ensures, outputId, manager, store, origin, inputs, pending,
                                  auditPreservation }: TransformationOptions = {}): Steps<Outcome> {
  if (pending && store)
    throw new PassError('badResult', `Pass ${t.id}: a pending application publishes nothing; give it no store`);
  const { certificate, ...outcome } = yield* runSteps(step(t, { params, also: ensures, outputId }), before,
    { manager, store, origin, inputs, pending, auditPreservation, params });
  return outcome;                                               // exactly the runner's Outcome
}
export async function applyTransformation(t, before, options?) {
  return orThrow(await driveAsync(applySteps(t, before, options)));
}
export function applyTransformationSync(t, before, options?) {
  return orThrow(driveSync(applySteps(t, before, options), `Pass ${t.id}`));
}
```

`TransformationOptions.ensures` becomes the step's `also`, which `prepareApplication` appends after the transformation's own ensures, as the old option was. The aliases live in `chain.ts` so that the import direction stays one way (`strategy/chain.ts` imports `passes/transformation.ts`, never the reverse), and `passes/index.ts` re-exports them so that the oracle's `dist/framework/passes/index.js` still has `applyTransformationSync`. The pending-with-store check keeps the runner's message text, because a test matches it. `runApplication` and `runTransformation` were deleted, and `ApplicationCheck`, which 5E-1 had made equal to `Ensures`, went with them. In wave 2 the two outcome-returning aliases, `applyOutcome` and `applyOutcomeSync`, were still there in the same form without `orThrow`; wave 4 deleted them (section 6.1).

**The scope stop.** The Sol cell's first run exited 0 without making the move. Deleting `runApplication` and `runTransformation` and moving the drivers into `chain.ts` left unresolved imports in three files the brief had not named: `src/typed/program.ts` and `src/typed/backend/compile.ts`, which import `applyTransformation`/`applyTransformationSync` from `passes/transformation.js`, and `src/framework/passes/bridge.ts`, which imports `runTransformation`. The brief said to stop and ask if a file outside the scope blocked the lane, and the cell did that: it left the move as an unapplied patch (`IRWB-118/scripts/01-framework-driver-move.patch`, 4 files, +129 −146) and recorded a verified checkpoint, with the law extended to the throwing aliases in `c2-chain.test.mjs` and every suite green.

The coordinator's decision (diary, step 4) was that the three files are the move's own callers, so the scope extends to them, narrowly. The two Typed files change only their import lines, because 5E-2 was editing the `ensures` line of `compile.ts` in parallel and any further change would collide at merge. The bridge is routed through `runSteps` with the smallest change that keeps its tests, since 5B-3 would move it in the next wave. The coordinator wrote this as a continuation note into the lane's item file, kept run 1's logs as `various/kit/p5-b2-sm-run1`, and relaunched the cell, which continued on the same worktree and branch. The second run applied its patch and stayed inside the extension: two import blocks and a three-line change in the bridge, `orThrow(yield* runSteps(t, …))`.

Numbers: framework −13 lines, Typed −5; declarations 379 → 378 (`runTransformation`); barrel unchanged.

### 4.3 Wave 2 merged

5E-2 and 5B-2 shared two files, `typed/backend/compile.ts` and the barrel, in different hunks. The coordinator cherry-picked 5E-2 and then 5B-2 without conflicts and validated (`various/09-validate-wave2.txt`): typed 274, framework 284 with 2 `todo`, workbench 35, tensor 110, stdlib 93, labs 73; baselines `no differences`; GPU 31 of 31. Declarations 378, barrel 187, lines 42,473.

The baselines saying `no differences` after this wave is the most informative result of the phase, because wave 2 moved every baselined path onto the chain's loop. `lowerToImage`'s pending lowering (the RV32 image hashes) and `cudaSource`'s pending lowering (the CUDA hashes) now go through `applyTransformationSync` → `applySteps` → `runSteps`; `Program.pipeline`'s edit census depends on `typed.optimization`'s decisions, which now come from a `differentialCheck`.

## 5. Wave 3: the bridge on the chain, and evidence only

### 5.1 Two changes to the guide's ownership

Before briefing wave 3, the coordinator changed two items of the guide's ownership table to keep 5B-3 and 5D off each other's files (diary, step 5). The guide gave 5B-3 the deletion of `applyOutcome*` and the rewrite of their callers; but their nine test files overlap 5D's tests, so **the `applyOutcome*` deletion moved to wave 4**, where 5P-2 would rewrite those files' imports anyway. And the guide had `PassResult` deleted by 5D if 5B-3 merged first, else by the cleanup; since the two lanes ran in parallel, **`PassResult` was deleted by the coordinator** after 5B-3 moved its importers.

### 5.2 5B-3: the plan leaf on the chain (IRWB-119, DeepSeek xhigh)

The bridge was a second runner: `passAlgorithm` in `passes/bridge.ts` called `runTransformation` (after 5B-2, `orThrow` over `runSteps`) and caught the resulting `PassError`. The lane moved it to `src/framework/strategy/leaves.ts`, a 96-line file in which a plan leaf yields `runSteps(step(t, …))` directly and reads the outcome:

```ts
// strategy/leaves.ts at p5-done
export interface TransformationLeafOptions {
  readonly manager?: AnalysisManager;
  readonly store?: IRStore;
  readonly origin?: Artifact<any>;                         // replaces contractInputs: () => ({ origin })
  readonly also?: readonly Ensures<any, any, any>[];       // replaces contract: added, not substituted
  readonly onResult?: (result: TransformationResult<any>) => void;
}
export function passAlgorithm<S>(pass, options: TransformationLeafOptions = {}): StrategyAlgorithm {
  function* steps(ctx: AlgorithmContext, input: unknown, args: unknown): Steps<unknown> {
    if (!isArtifact(input)) ctx.reject('not-an-artifact', `${pass.id} needs an artifact as its current value`);
    const o = yield* runSteps(step(pass, { params: args, also: options.also }), input as Artifact<S>,
                              { manager: options.manager, store: options.store, origin: options.origin });
    if ('result' in o) {
      options.onResult?.(o.result);
      ctx.record('pass', { pass: pass.id, changed: o.result.changed, edits: o.result.edits,
                           revision: o.result.artifact.revision });
      return o.result.artifact;
    }
    if (o.status === 'rejected' || o.status === 'undecided')
      ctx.reject('contract-rejected', o.error.message, o.error.evidence);
    throw o.error;   // ineligible: no candidate, so the plan fails
  }
  return { id: pass.id, version: pass.version, kind: 'transform', description: pass.description, steps,
           run: (ctx, input, args) => driveAsync(steps(ctx, input, args)) };
}
```

The old bridge's refusal handling, for comparison:

```ts
// passes/bridge.ts at c6fa016 (abridged)
try {
  const result = yield* runTransformation(t, input, { manager, store, params: args, inputs: contractInputs?.(input) });
  …
} catch (e) {
  if (e instanceof PassError && e.code === 'contractRejected')
    ctx.reject('contract-rejected', e.message, e.evidence);   // a rejected candidate, not a fault
  throw e;                                                    // anything else fails the plan
}
```

A plan distinguishes two kinds of trouble at a leaf. A *rejection* (`ctx.reject`) means the candidate is not acceptable, and the plan operators that try alternatives (`attempt`, `fork`, `chooseBest`) discard it and keep the leaf's input. A *thrown error* fails the whole plan. The old bridge decided which by the error's code: `contractRejected` (both rejected and undecided obligations threw that code) became a rejection, and everything else became a failure. One case fell on the wrong side. A false preservation claim, a pass that says it keeps an analysis valid but changed what the analysis depends on, refuses with code `preserveViolated`, so it failed the plan. On the chain, the outcome of that application is `rejected`, the same status as an obligation's refusal, and the leaf maps by status. **A false `preserves` claim is now a rejected candidate, not a failed plan.** This was the one intended behaviour change of the lane (the guide's finding 30), and the test that pins it failed before the move with `actual: 'failed'`. An `ineligible` input still fails the plan (decision 5B-5 (a)), because Tix's `scheduleWith` relies on a refused decision failing the plan execution.

The other changes of the lane:

- **`contract` became `also`.** The bridge's `contract` option *replaced* a pass's obligations, but it was only ever used to add Typed's meaning check to passes that have none of their own. `also` adds instead of substituting, takes any `Ensures`, and so needs no cast: both `as never` casts in `typed/strategies.ts` are gone.
- **`contractInputs` became `origin`** (M2): Typed's registry passes `origin: p.origin`, and `tixAlgorithm` passes `origin`. `typed/program.ts`'s `applyWithOutcome` now calls `run(step(pass, { also: [contract] }), this.head, { manager, params, origin: this.origin })` with no `inputs: { origin }`.
- **`PassResult` lost its four importers** (`typed/project.ts`, `typed/strategies.ts`, `tensor/strategy.ts`, `tensor/index.ts`), which now name `TransformationResult` (M3).
- **`metricsAlgorithm`** (neither exported nor called) was deleted with the file, and the `passes → strategy` import that the bridge created is gone.
- **`run` takes added obligations through the term.** `applyOutcome(t, input, { ensures })` accepted them as an option; `run(t, input, ctx)` takes a `RunContext`, which has none, so a caller moving to `run` writes `run(step(t, { also: […] }), input, ctx)`. `program.ts` was the one call site where the move changed a call's shape rather than a name.

The schedule plan, the workbench presets and `tixAlgorithm`'s public test passed unchanged, and the baselines, which check every CUDA source hash and so every schedule, printed `no differences`. The cell also found that `tools/audit-preservation.mjs` runs out of memory at Node's default 4 GB heap after 435 seconds, and showed with a probe that its retained heap is the same under `run` and `applyOutcome` (11.4 to 21.0 MB over the first five projects either way), so the tool's memory use is not caused by the lane; with `--max-old-space-size=8192` it finishes (4,050 applications, no false preservation claims).

### 5.3 5D: evidence as the only result shape (IRWB-120, Astra medium)

**Option (b), and why.** The design allowed two finishes for 5D: delete `CheckResult` and every compatibility view, or keep `CheckResult` only as the shape a hand-written check may answer, converted at one place. The guide recommended (b), and the coordinator took it, for reasons that come down to who writes a `CheckResult` and who reads one:

- **The oracle writes one.** Its timing gate is an `ensures` that answers `{ ok: true }`, and the oracle may not be edited. Under (a) it would be refused, and the acceptance script would throw before printing.
- **Fact ids are fingerprints of one.** A v6 property fact's id is a fingerprint of its checker's `CheckResult`, so changing what a property checker answers changes fact ids. Only labs defines properties, but (a) would change labs' records for no reader's benefit.
- **It is short to write.** 52 test literals in 17 files, the domains' `eligible` functions and the oracle's gate use `{ ok }`, which is two fields against `Evidence`'s five required ones (claim, verdict, strength, method, premises).

The cost of a second spelling is paid by readers, because every reader must handle both shapes. Writers pay nothing for a shorthand that is converted before anyone reads it. Option (b) therefore reaches one spelling where results are read and keeps a two-field shorthand where checks are written.

**The one conversion.** `fromCheckResult`, `verdictOf` and `toCheckResult` were merged into `evidenceOf`:

```ts
// check/application.ts at p5-done
/** Normalize a hand-written callback answer before it enters an application record. */
export function evidenceOf(claim: string, answer: CheckResult | Evidence | undefined): Evidence {
  if (answer && 'strength' in answer) return { ...answer, claim: answer.claim ?? claim };
  const r = answer ?? { ok: false };
  const ev = r.evidence as (Partial<DifferentialEvidence> & { problems?: readonly unknown[]; method?: string }) | undefined;
  const verdict: Verdict = r.ok ? 'holds' : ev?.status === 'inconclusive' ? 'unknown' : 'fails';
  const witness = verdict === 'fails' ? (ev?.problems?.[0] ?? ev?.counterexamples?.[0]) : undefined;
  return { claim, verdict, strength: strengthOfMethod(ev?.method), method: ev?.method ?? 'function', premises: [],
           ...counted(ev as DifferentialEvidence | undefined),
           ...(witness !== undefined ? { witness } : {}),
           ...(r.reason !== undefined && verdict !== 'holds' ? { reason: r.reason } : {}),
           ...(r.evidence !== undefined ? { detail: r.evidence } : {}) };
}
```

An answer that is already evidence passes through with its claim filled in. A `CheckResult` becomes evidence: `ok` holds; a tally in `evidence` whose status is `inconclusive` makes the answer `unknown`, which is how a two-field shape can still express "no decided case"; anything else fails. The strength comes from the method the answer names (`strengthOfMethod`: an unknown method is `sampled`, phase 1's F34 rule). `CheckResult` itself is two-valued again: its `verdict` field is gone, and the one domain that answered `verdict: 'unknown'`, Tix's meaning gate, now answers `Evidence` for its three-valued cases.

`evidenceOf` is called at the callback boundary only: the runner's `requires`, `eligible` and function `ensures`, and `decision`'s two callbacks. A function `ensures` is lifted into a `Check<Application>` (`functionCheck`) when the runner assembles its obligations, so `dischargeChecks` has one branch for function checks and `Check`s. Every obligation record is exactly `{ phase, id, check: Evidence }`; the pre-phase-1 `ObligationEvidence.evidence` and `.status` fields are gone, and so are `TransformationResult.contract`, the public `assuranceOf`, the `Pass` alias of `Transformation`, and three Typed views (`checkEquations`, `checkEncoding`, `checkSelectionSymbolic`) that turned evidence back into `CheckResult`s. The contracts' `ValueType` named `Check` was renamed `CheckResultType`, removing the last name collision. The workbench's `ImageVerdict.assurance`, a string such as `checked-sampled`, became `strength` (decision 5D-2 (a): a value mapped from the strength would be a compatibility view again).

A new test walks every value of the outcomes and certificates of the nine probe cases and asserts that none holds a `CheckResult`:

```js
// tests/framework/c2-chain.test.mjs
function assertNoCheckResult(value, path = 'outcome', seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  assert.notEqual(typeof value.ok, 'boolean', path + ' holds a CheckResult');
  for (const [key, field] of Object.entries(value)) assertNoCheckResult(field, path + '.' + key, seen);
}
```

What stays, and why: `Assurance` and `CheckEvidence` inside the manager's records, which no domain imports and which after 5E-2 no compiler check produces; they are the v6 layer's vocabulary, used by labs and framework tests. `DifferentialEvidence`'s own fields (`status`, `agree`, `disagree`, `inconclusive`, `total`) stay as the differential's record of its method (decision 5D-3 (a)), because four tools and the workbench read them and one tool matches their reason texts byte for byte.

The cell checked one real pipeline end to end: Candela (a 332-function program in the Typed corpus) compiling its `blend` function at O2 through `tools/candela-o2.mjs`, before and after, matched on all 16 step reports, six agreement markers and the 100/100 final tally, comparing every JSON field except elapsed time.

**The missed labs test.** 5D scored clean except one test: `tests/labs/effects-objectives.test.mjs:16`, `output: C.Check`, failed with `Expected type type with runtime validator (portType)`. The lane had renamed the value type and fixed its use in `src/labs/contracts.ts`, but its brief listed five suites to run, not labs, so the cell never ran this file. The coordinator fixed it, and the same name in `src/framework/contracts/README.md`, in `8328455`. The scorer also flagged two "assertion lines removed" in `r3-defects`; the coordinator read them and the three largest test diffs, and found the removed lines asserted on the deleted views (`checkEquations`, `checkSelectionSymbolic`, `.ok`, `.evidence.status`) while the same facts are asserted on the evidence (`.detail`, `.counts`, `.strength`), and the two public `assuranceOf` calls became reads of the manager's own record of the same three invariants.

### 5.4 Wave 3 merged; `PassResult` deleted

The two lanes shared only the barrel. The coordinator cherry-picked 5B-3 and then 5D without conflicts. In `8328455` the coordinator also deleted `PassResult`: after 5B-3 its only importer was `TransformationResult`'s `extends` clause, so its ten fields moved into `TransformationResult` and the declaration left `define-pass.ts`. Validation (`various/10-validate-wave3.txt`): typed 274, framework 290 with 2 `todo`, workbench 35, tensor 110, stdlib 93, labs 73; baselines `no differences`; GPU 31 of 31. Declarations 373, barrel 184, lines 42,347.

## 6. Wave 4: the import rewrite, the cleanup and the census

### 6.1 5P-2: `applyOutcome` deleted, and every import through the barrel (IRWB-121, DeepSeek xhigh)

The cell ran once, for about 50 minutes, in the two parts the brief specified.

**Part 1** deleted `applyOutcome` and `applyOutcomeSync`, the deletion moved here from wave 3. The eight test files that still called them (the guide had counted nine) got a three-line local helper, `outcomeOf`, that runs one step of the chain and destructures the certificate away, so every assertion that compared a whole outcome still compares the same thing. The unit-law table in `c2-chain.test.mjs` lost its subject on one side: it had compared `applyOutcome*` with `run*` field by field. It now asserts the chain's own law for each case (the status, one certificate report) and the agreement of the throwing alias with the chain's result or error. The coordinator read both trimmed diffs before merging.

**Part 2** rewrote imports. The cell reran probes 02 and 04 on the merged tree: 1,413 framework import bindings from 162 files, 220 distinct symbols, 184 imported by a domain area, 0 unresolved, and the committed barrel already exported exactly those 184 names, so the barrel needed no regeneration. Under rule R2 it gained a commented group of eight names that only domain tests import (`PassError`, `semanticCorrespondence`, `isCross`, `deserializeIR`, `project`, `correspondenceFromDerivation`, `validateDerivation`, `attempt`), taking it to 192. Three differential measurement hooks (`setDifferentialReuse`, `differentialStats`, `runDifferentialAsync`) were deliberately kept out; tests reach them through `dist/framework/contracts/differential.js`, the one path `public-api.test.mjs` allows.

The rewrite script (`IRWB-121/scripts/03-rewrite-imports.mjs`) uses the TypeScript checker rather than regular expressions. Every file in `src/typed`, `src/tensor`, `src/workbench`, `src/labs`, `src/conformance`, `tools/`, `site-src/engine-worker.js` and the 57 domain test files got one declaration from the barrel; namespace imports (`import * as S`) became named imports with their property accesses rewritten; tools and tests import `dist/framework/index.js`, and the site's worker imports `'../src/framework/index.ts'`, since the site bundles TypeScript sources. `typed/backend/index.ts` lost its two re-exports of framework functions (decision 5P-5 (b)). Two function-local dynamic imports stayed where they were, because merging them would move a binding out of its function's scope, and `src/labs/strategy-leaves.ts` keeps a `declare module '../framework/strategy/ir.js'`, a module augmentation that must name the module it augments.

| Area | Files | Import lines before | after | Declarations before | after |
|---|---:|---:|---:|---:|---:|
| `src/typed` | 35 | 173 | 196 | 116 | 34 |
| `src/tensor` | 9 | 88 | 95 | 36 | 9 |
| `src/labs` | 16 | 172 | 189 | 61 | 16 |
| `src/workbench` | 4 | 14 | 12 | 14 | 4 |
| `src/conformance` | 2 | 5 | 2 | 5 | 2 |
| `tools` | 7 | 12 | 7 | 12 | 7 |
| `site-src` | 1 | 1 | 1 | 1 | 1 |
| domain tests | 57 | 124 | 129 | 108 | 62 |
| **total** | **131** | **589** | **631** | **353** | **135** |

Import *declarations* fell from 353 to 135, while import *lines* rose by 42, because prettier wraps a merged import list one name per line. Both `todo: '5P-2'` tests became real tests. The third, "the barrel exports exactly what domains import", had to widen its input set to the domain test directories, since under R2 the barrel carries the domain-test group; with that, a name added to the barrel that nobody imports fails the test.

The site bundle was measured before and after, as the guide asked, since every domain module now imports the whole barrel: the main chunk `app.js` shrank by 418 bytes, and the on-demand Candela worker grew by 3,671 bytes, because its bundle now pulls in the barrel's module graph. The cell also found that rerunning its script corrupted two already rewritten files; it made the script idempotent (a file already through it is skipped), and a dry run on the committed tree reports no file to change.

It scored clean against `p5w4-base`: no `todo` left anywhere, no assertion lines removed.

### 6.2 The cleanup (`7bb96ef`)

**`coverage()` and `contractCheck` deleted.** After 5E-2 neither had a caller outside `c5-obligations`' own test. `coverage` could refuse only a supplied correspondence, and the spanning check that supplied one was removed in 5E-2; `contractCheck` had wrapped a v6 contract as a `Check` for that spanning check. Both went with `CoverageRequirement` and the coverage test (`check/application.ts` −83 lines).

**The origin only from the `origin` option.** With every caller moved in 5B-3 and the 35 test call sites still to move, the three fallbacks to `inputs.origin` could go:

```diff
// passes/transformation.ts, prepareApplication
-    origin: options.origin ?? (inputs.origin as Artifact | undefined) ?? before,
+    origin: options.origin ?? before,
// strategy/chain.ts, runChain
-  const origin = ctx.origin ?? (ctx.inputs?.origin as Artifact | undefined) ?? input;
+  const origin = ctx.origin ?? input;
// tensor/passes.ts, tixMeaning
-    return meaningGate((origin ?? inputs.origin) as Artifact<Module>, relation, { rule })(before, candidate);
+    return meaningGate(origin as Artifact<Module>, relation, { rule })(before, candidate);
```

`IRWB-113/scripts/06-origin-option.py` moved 35 test call sites in 14 files from `inputs: { origin }` to `origin`; `split-k-gpu` was edited by hand. The coordinator's first version of the script dropped the comma after a closed `inputs: { origin: X }, …` at one site (`transformation-drivers:132`), which was fixed by hand; the script is left as it ran. Two tests changed to the new behaviour on purpose: the fallback's own test in `c2-chain`, where an `origin` key inside `inputs` is now an input like any other and the chain's origin is its input; and a synchronous meaning check in `transformation-drivers`, which now reads the context's `origin`. The `needsOrigin` test was kept as it is, because its subject is that a caller's `inputs` pass through unchanged.

**The one place the chain still puts the origin into `inputs`.** `runChain` still computes `const inputs = { ...ctx.inputs, origin }`, but at `p5-done` that bag reaches only the *spanning* application, the record a spanning check sees, whose ports are the chain's input, origin and result. A step's application receives `inputs: ctx.inputs` unchanged. This is the framework putting the origin there for the spanning check's ports, not a caller's second spelling, and the coordinator kept it.

Validation (`various/11-validate-wave4-cleanup.txt`): build, `tsc`, site ok; typed 274, framework 291, workbench 35, tensor 110, stdlib 93, labs 73, no failures and no `todo`; baselines `no differences`; GPU 31 of 31.

### 6.3 The census

The coordinator reran the census as the phase's fixed last step (`IRWB-113/scripts/07-census.mjs`, a copy of phase 3's that writes into this ticket; outputs `various/12-census.json` and `13-census-report.md`). It resolves imports with the TypeScript checker and attributes each to its defining symbol, so aliases and barrel re-exports resolve to one row. It found 495 defining symbols. In `src/framework`, sixteen exports have no importing file, and all sixteen are types that appear in exported signatures: `Term`, `StepTerm`, `AttemptTerm`, `StepOptions`, `StepReport`, `Requires`, `Obligations`, `EligibleContext`, `IRSide`, `CrossSpec`, `Held`, `DifferentialCheck`, `SeparableAnalysis`, `Separation`, `PartsReport` and `TransformationLeafOptions`. They are public vocabulary, so they stay exported, by the rule phase 3 set: unexporting a type that every caller still sees in a function's signature would lower a count without narrowing the API. Every other framework export has at least one importer, so the census found nothing further to delete.

## 7. The runner after phase 5

The three concepts now have one spelling each. This section draws the runner, which is the concept whose structure changed most.

Before phase 5 there were two loops over the runner's phases, `runApplication` (the runner's own) and `runChain` (the chain's), and five entry points: `applyOutcome*` and `runTransformation` on the first loop, `applyTransformation*` through `runTransformation`, `run*` on the second, and the bridge's plan leaf through `runTransformation`.

```mermaid
flowchart TB
  subgraph before["at p5-base"]
    AO["applyOutcome / applyOutcomeSync"] --> RA["runApplication"]
    AT["applyTransformation / Sync"] --> RT["runTransformation"]
    BR["passes/bridge.ts passAlgorithm"] --> RT
    RT --> RA
    R0["run / runSync"] --> RC0["runChain"]
    RA --> PH0["prepareApplication, discharge, publish, close"]
    RC0 --> PH0
  end
  style RA fill:#f4d6d6
  style RT fill:#f4d6d6
  style BR fill:#f4d6d6
```

After phase 5 there is one loop. `run` and `runSync` are the chain's drivers over `runSteps`; `applyTransformation` and `applyTransformationSync` are throwing aliases that build a one-step term and strip the certificate; and the plan interpreter, which stays as the entry of the plan language, runs its transformation leaves through the same `runSteps`.

```mermaid
flowchart TB
  subgraph after["at p5-done"]
    R["run (driveAsync) / runSync (driveSync)"] --> RS["runSteps(term, input, ctx)"]
    A["applyTransformation / applyTransformationSync<br/>(orThrow over applySteps)"] --> AS["applySteps: step(t, also: ensures),<br/>certificate removed"]
    AS --> RS
    EX["execute / executeSync<br/>(plan interpreter)"] --> L["strategy/leaves.ts passAlgorithm:<br/>step(t, also), reads o.status"]
    L --> RS
    RS --> RC["runChain: one loop"]
    RC --> PH["per step: prepareApplication,<br/>discharge (obligations: Check, function check via evidenceOf),<br/>publish, close"]
    RC --> U{"term is a bare step?"}
    U -- yes --> O1["the step's own outcome + certificate<br/>(unit law)"]
    U -- no --> O2["the chain's outcome + certificate"]
  end
  style RS fill:#d6ecd6
  style RC fill:#d6ecd6
```

Three properties follow from this structure.

- **The aliases are exact by the unit law.** Because a bare step returns its own outcome, `applySteps` is `runSteps(step(t))` with the certificate removed, and `applyTransformation*` is `orThrow` of that. Nothing in the aliases decides anything; they translate an options record into a term and a context.
- **There is one place where obligations are discharged.** A `Check`, a function `ensures` lifted by `functionCheck`, and (for labs) a v6 contract all reach `dischargeChecks` through one loop, and every obligation record is `{ phase, id, check: Evidence }`.
- **The plan interpreter is a second *term language*, not a second runner.** Plans and chain terms both exist, because plans are data with `fork`, `chooseBest`, `repeatUntilStable` and `require`, but a plan's transformation leaf is an application on the chain's loop and is refused by the same statuses. Folding plans into chain terms needs the design's `choose`, `repeat` and `bind`, whose first real client, T7's choice by measured cost, is in round 7 (decision 5B-4).

## 8. Evidence that behaviour was preserved, and what changed on purpose

### 8.1 What was checked at every merge

| Check | Result | Where |
|---|---|---|
| baselines oracle | `no differences` in every cell's run and at all four validations | `various/07`, `09`, `10`, `11-validate-*.txt`; each lane's report |
| GPU suites on the GB10 | 8 files, 31 tests, 0 failures, at all four validations: `cuda` 11, `fusion` 5, `fma` 3, `schedule` 3, `split-k` 4, `terms` 3, `gate-choice` 1, `run-checked` 1 | the same |
| six CPU suites | no failures at any validation; 834 → 864 → 869 → 875 → 876 tests | the same |
| build, `tsc`, site build | ok at every validation | the same |
| the scorer | every cell: build and `tsc` ok, no new format issues, baselines no differences, oracle files untouched; the only flags were 5D's labs test and two `r3-defects` lines, both read and resolved (section 5.3) | `IRWB-039/various/kit/p5w*-score.log` |

The baselines matter differently at each wave. Waves 1 and 3 could not move them except through a decision (5D's re-wrapped Tix meaning gate decides `optimizeTix`'s revisions). Wave 2 moved every baselined path onto the chain's loop and the optimization contract onto a `differentialCheck`, so its `no differences` is the evidence that the one runner and the check form decide the same as what they replaced. Wave 3's 5B-3 moved `scheduleWith`'s leaves onto the chain, and every CUDA source hash depends on the schedules. The oracle records no evidence, no manager record and no import path, so it says nothing about the intended changes below; the tests do.

**The timing line.** The oracle prints one informational number, the time of one `inline` application on `attention`, against a recorded 0.562 ms. At the four validations it read 0.653, 0.639, 0.587 and 0.884 ms; in the cells' own runs it read between 0.719 and 2.985 ms, and 5D's 1.715 ms was taken during a concurrent suite run. Phase 3 had checked a similar rise with an interleaved probe against a base build and found merged-over-base ratios of 0.933 and 1.003; phase 2's three runs gave 1.084, 1.026 and 0.978. The coordinator's diary first described the final reading as inside "the 0.93–1.08 ms spread measured at `p2-base`"; that range is the earlier phases' interleaved *ratios*, not times, so the claim had no evidence behind it. After this report's first draft the coordinator ran the same interleaved probe (IRWB-099's `07-inline-timing.mjs`, 15 alternating rounds of 50 applications) on a `p5-base` build against `p5-done`, three times: the ratios were 1.062, 1.025 and 1.001, with medians between 0.54 and 0.61 ms on both builds (IRWB-113 `various/14-timing-p5-base-vs-p5-done.txt`, diary step 8). That is inside phase 2's spread of 0.978–1.084, so the one-runner move added no cost this probe can see, and the 0.884 ms validation reading was machine load.

### 8.2 The behaviour changes that were intended

| Change | Lane | Pinned by |
|---|---|---|
| A bare one-step chain reports the step's own evidence claim, its own `pass` and `declared` evidence when unchanged, and the label `Pass <id>` for a promise under the synchronous driver | 5B-1 | the unit-law table in `c2-chain` |
| The chain no longer adds `origin` to a step's `inputs` | 5B-1 | the origin test in `c2-chain` |
| An unreachable GPU makes the CUDA lowering's outcome `undecided` instead of `rejected` (`CudaCheckResult` unchanged) | 5E-1, 5E-2 | `c5-obligations`; `tests/tensor/lowering.test.mjs` |
| A refusal by a former paired contract has no `ContractError` cause, and its message is the check's reason (`[contractRejected] 20/20 sampled cases disagree`) instead of `Pass X output rejected: …` | 5E-2 | `lowering`, `outcome-consumers` |
| Counterexample cases keep `describeCase`'s key order (the manager used to sort them), visible in `candela-render`'s message | 5E-2 | `checked-lowering:167` |
| The CUDA lowering no longer needs a manager; the check's version is the differential's (`3`), the lowering's stays `5` | 5E-2 | `tests/tensor/lowering.test.mjs` |
| The five former paired contracts record no manager execution; their records are the outcome's `obligations` | 5E-2 | `one-runner`, `backend-chain`, `lowering`, `fusion` |
| A false `preserves` claim at a plan leaf is a rejected candidate, not a failed plan | 5B-3 | `ext-e3-e6` (failed before the move) |
| `CheckResult` has no `verdict`; Tix's meaning gate answers `Evidence`; obligation records hold only `check` | 5D | `c1-evidence`, `tensor/evidence`, `c2-chain` test 7 |
| The workbench's image verdict shows `strength` instead of an assurance string | 5D | `checked-lowering`, `workbench/outcome-consumers` |
| An `origin` key inside `inputs` is an ordinary input; the origin comes only from the `origin` option | cleanup | `c2-chain`, `transformation-drivers` |

Two removals change nothing observable: the dropped `covers` and `kernels` requirements, which on the runner's path could not refuse (section 3.4), and port validation of the paired contracts, which re-checked what artifact construction already guarantees. The 5E-1 cell checked the second (decision 5E-7 (a)): a candidate its IR's validator rejects is refused by `createIRArtifact` before any obligation runs, under every driver and a stepwise chain. In a *fused* chain the candidate is lazy, so a check may see the unvalidated value before publication materializes it and throws; a malformed candidate is still never published, and the cell reported the fused case rather than changing `strategy/`.

## 9. The numbers

### 9.1 By wave

| | `p5-base` | wave 1 (`p5w2-base`) | wave 2 (`p5w3-base`) | wave 3 (`p5w4-base`) | end (`p5-done`) |
|---|---:|---:|---:|---:|---:|
| framework declarations (new rule) | 373 | 379 | 378 | 373 | **369** |
| public barrel names | — | 186 | 187 | 184 | **192** |
| lines, framework + Typed + Tix | 42,142 | 42,620 | 42,473 | 42,347 | **42,290** |
| `src/framework` | 12,443 | 12,921 | 12,909 | 12,829 | 12,723 |
| `src/typed` | 24,363 | 24,363 | 24,290 | 24,260 | 24,302 |
| `src/tensor` | 5,336 | 5,336 | 5,274 | 5,258 | 5,265 |

The lines are this report's count of the `.ts` files in each tree at each tag; they agree with the coordinator's figures. The end column is after the cleanup; 5P-2 alone left the declarations at 371 and the lines at 42,373.

### 9.2 By lane

| Lane | Cell | Declarations | Barrel | Lines | Guide's estimate (lines) |
|---|---|---:|---:|---:|---|
| 5P-1 | IRWB-114 Terra low | 378 → 373 (the rule) | 186 | +285 | +164 |
| 5B-1 | IRWB-115 Sol medium | +1 | — | +13 | +10 to +25 |
| 5E-1 | IRWB-116-A Opus | +5 | — | +180 | +70 to +110 |
| **wave 1** | | **379** | **186** | **+478** | |
| 5E-2 | IRWB-117 Opus | 0 | +1 | −129 | −90 to −140 |
| 5B-2 | IRWB-118 Sol medium | −1 | 0 | −18 | −40 to −60 |
| **wave 2** | | **378** | **187** | **−147** | |
| 5B-3 | IRWB-119 DeepSeek xhigh | 0 | −2 | −7 | −15 to −50 |
| 5D | IRWB-120 Astra medium | −4 | −1 | −118 | −35 to −90 |
| `PassResult` | coordinator | −1 | 0 | −1 | |
| **wave 3** | | **373** | **184** | **−126** | |
| 5P-2 | IRWB-121 DeepSeek xhigh | −2 | +8 | +26 | +24 |
| cleanup | coordinator | −2 | 0 | −83 | −6 to −11 |
| **wave 4** | | **369** | **192** | **−57** | |
| **phase 5** | | **373 → 369** | **192** | **+148** | **−85 to +140** |

5E-1's 180 lines exceeded its estimate because of doc comments and the structural parameter types of the moved validation (`correspondence.ts` +108 against the manager's −79). 5D's 118 exceeded it on the deletion side, since the suites contained more direct readers of the removed fields than the brief's list. 5B-2 and 5B-3 deleted less than estimated: the aliases kept both of their overload signatures (same-IR and cross-IR), and the leaf file is nearly as long as the bridge it replaced (96 lines against 106). The cleanup's 83 lines are mostly `coverage` and `contractCheck`, which the guide had not expected to delete.

### 9.3 Tests

| Suite | `p5-base` | wave 1 | wave 2 | wave 3 | end |
|---|---:|---:|---:|---:|---:|
| typed | 273 | 273 | 274 | 274 | 274 |
| framework | 251 + 1 todo | 281 + 2 todo | 284 + 2 todo | 290 + 2 todo | 291 |
| workbench | 35 | 35 | 35 | 35 | 35 |
| tensor (CPU) | 109 | 109 | 110 | 110 | 110 |
| stdlib | 93 | 93 | 93 | 93 | 93 |
| labs | 73 | 73 | 73 | 73 | 73 |
| **six CPU suites** | **834** | **864** | **869** | **875** | **876** |

The `p5-base` `todo` is the dropped 269 target; the two `todo` of waves 1 to 3 are 5P-1's import tests, turned on by 5P-2. Wave 1 added the 19 unit-law tests, 5E-1's nine tests in `c5-obligations` and the public-API tests; the cleanup removed the coverage test.

### 9.4 The final measures, stated honestly

The coordinator's table at the close (diary, step 7), with this report's notes:

| Measure | `p5-base` | End | Note |
|---|---:|---:|---|
| framework declarations (5P-1's rule) | 373 | 369 | −4 |
| public barrel | — (186 at 5P-1) | 192 | 184 without the domain-test group |
| lines, framework + Typed + Tix | 42,142 | 42,290 | +148; 41,986 without the 304-line barrel, −156 |
| runners | `runApplication`, the chain | the chain | `run*` its drivers; `applyTransformation*` two throwing aliases (wave 2 had four aliases; wave 4 deleted `applyOutcome*`); plans keep their interpreter over the same leaf |
| result shapes | `CheckResult` and `Evidence` both read | `Evidence` | `CheckResult` only as what a hand-written check may answer, converted by `evidenceOf` |
| obligation forms | paired v6 contracts and checks | checks (`differentialCheck`) | v6 contracts remain only in labs and framework tests |
| framework imports outside the framework | 353 declarations by module path | 135, all through the barrel | |

**Phase 5 removed duplicate spellings, not lines.** The lines rose by 148 because wave 1 added the barrel and its test support (+285 in `src/framework` from 5P-1 alone, and the barrel is 304 lines at the end), and the deletions of waves 2 to 4 took back less than that. Counted without the barrel, the three trees shrank by 156 lines and the framework by 24. The guide had predicted this shape (finding 32: "Phase 5 will probably not lower the lines measure"), and its range of −85 to +140 was close; the result is 8 lines above its upper end.

The duplicate-path table, which the guide proposed as the phase's acceptance, against its target column:

| Concept | At `c6fa016` | At `p5-done` |
|---|---|---|
| loops over the runner's phases | 2 | 1 |
| entries per driver | 4, plus the bridge | `run*`; `applyTransformation*` as a throwing alias; `execute*` the plan language's entry, its leaves on the one loop |
| a check's result, as read | `Evidence`, `CheckResult`, `assuranceOf`, `ObligationEvidence.evidence`, `TransformationResult.contract` | `Evidence` (the v6 manager's records stay, for labs) |
| a check's result, as written | `Evidence`, `CheckResult` with `verdict` | `Evidence`, or `CheckResult { ok }` converted by `evidenceOf` |
| an obligation in Typed and Tix | `Check`, `EnsuresCheck`, five paired contracts | `Check`, and `EnsuresCheck` as the function shorthand |
| import paths per framework name | 1 to 2 (66 of 186 names had two) | 1, the barrel |
| M2, the origin | field and `inputs.origin` | field |
| M3, an application's result | `PassResult`, `TransformationResult`, `Pass` | `TransformationResult`, `Transformation` |
| M5, a refusal as consumers read it | status, `PassError.code`, the cause's type | status (`PassError` for faults and the throwing alias) |
| M6, domain-visible name collisions | 2 (`Check`, `diff`) | 0 |
| M1, the relation; M4, composition | 2; 2 | unchanged, deferred (decisions 5B-6, 5B-4) |

Every row reached its target column.

## 10. How the phase was run

### 10.1 The timeline

The times are the commits' author dates on 2026-11-30, which cherry-picking preserves.

| Time | Event |
|---|---|
| 16:23 | design section 14 (`c6fa016`); IRWB-113 opened; the guide writer launched |
| 17:00 | the guide committed with the wave 1 briefs: `p5-base` |
| 17:12 to 17:23 | 5P-1 (17:12), 5B-1 (17:15), both 5E-1 cells (17:23) finished |
| 17:58 | blind review done; wave 1 merged and validated: `p5w2-base` |
| 18:12 | 5B-2 run 1 stopped on scope; 18:14 relaunched with the extension |
| 18:21, 18:26 | 5B-2 run 2 and 5E-2 finished |
| 18:44 | wave 2 merged and validated: `p5w3-base` |
| 19:01, 19:24 | 5D and 5B-3 finished |
| 19:43 | wave 3 merged, `PassResult` deleted, validated: `p5w4-base` |
| 19:49 to 20:38 | 5P-2 |
| 21:00 | cleanup, validation, census: `p5-done` |

```mermaid
gantt
  dateFormat YYYY-MM-DD HH:mm
  axisFormat %H:%M
  section Guide
  guide (Opus)                 :done, 2026-11-30 16:23, 2026-11-30 17:00
  section Wave 1
  5P-1 Terra low               :done, 2026-11-30 17:00, 2026-11-30 17:12
  5B-1 Sol medium              :done, 2026-11-30 17:00, 2026-11-30 17:15
  5E-1 Opus and Astra          :done, 2026-11-30 17:00, 2026-11-30 17:23
  blind review, merge          :2026-11-30 17:23, 2026-11-30 17:58
  section Wave 2
  5E-2 Opus                    :done, 2026-11-30 17:58, 2026-11-30 18:26
  5B-2 Sol run 1               :crit, 2026-11-30 17:58, 2026-11-30 18:12
  5B-2 Sol run 2               :done, 2026-11-30 18:14, 2026-11-30 18:21
  merge, validation            :2026-11-30 18:26, 2026-11-30 18:44
  section Wave 3
  5D Astra medium              :done, 2026-11-30 18:44, 2026-11-30 19:01
  5B-3 DeepSeek xhigh          :done, 2026-11-30 18:44, 2026-11-30 19:24
  merge, PassResult            :2026-11-30 19:24, 2026-11-30 19:43
  section Wave 4
  5P-2 DeepSeek xhigh          :done, 2026-11-30 19:43, 2026-11-30 20:38
  cleanup, census              :2026-11-30 20:38, 2026-11-30 21:00
```

From the guide's commit to `p5-done` the phase took four hours, about half of it in the cells and half in review, merge and validation. No cell timed out. The longest cells were the two moves given to DeepSeek (5B-3 about 35 minutes, 5P-2 about 50) and Opus's 5E-2 (28 minutes); the shortest was Terra's 5P-1 (about 12).

### 10.2 Process notes

- **A brief's scope rule worked as written.** 5B-2's first run hit three files outside its scope and stopped with a patch and a checkpoint instead of editing them; the coordinator extended the scope in a continuation note naming exactly what each file may change, chosen to avoid the parallel lane's hunk. The relaunch reused the worktree and finished in seven minutes.
- **A brief's suite list was incomplete.** 5D's brief named five suites; labs was the sixth, and a renamed value type broke one labs test the cell never ran. The scorer caught it. Later briefs should name all six suites, or the scorer's list should be the brief's.
- **The coordinator changed the guide's ownership when lanes ran in parallel.** The `applyOutcome*` deletion moved from wave 3 to wave 4, and `PassResult` was deleted by the coordinator, so that 5B-3 and 5D shared only the barrel. Both waves merged without conflicts.
- **Two scripts had first-run bugs.** 5P-2's rewrite corrupted two files on a rerun and was made idempotent; the coordinator's origin script dropped one comma and the site was fixed by hand. Both were caught by `tsc` and the suites.
- **The blind review measured behaviour, not style.** The decisive probe was eight lines that set up one memoized disagreement and one rejected executor. The cross-run of each cell's tests on the other's build turned the probe's finding into three failing assertions.

## 11. What comes next

The design's section 14.4 ends the consolidation round here. The core was designed for three round 7 clients, and building them is the test of the core: **T7**, autotuning, which needs `decision` with a measured cost and is the first real client of the chain's `choose`; **T12**, tensor cores, which needs a `within` relation with another number format's bound; and **B2**, Candela specialization, which needs premises and per-closure caches. The work deferred during the round is pulled in by those clients rather than pushed in ahead of them: 3R and 3B, caches as queries on the runtime, with B2; fused tolerance when a fused caller tolerates a refusal; the file splits S2, S5 and S6 when a lane needs them; the relation's string spelling (M1) when T12 changes the relation records; and plans compiled to chain terms (M4) with T7.

The user has also raised whether a third language should be built on the framework, as a test that its concepts are general rather than shaped by Typed and Tix. A small relational query language was suggested as that test. It is an open question, not a planned phase.

## 12. What was measured

| Quantity | Value | Source |
|---|---|---|
| Guide | 32 findings, 8 blocking, 5 probes, 20,676 words, written against `c6fa016` | `IRWB-113/design-doc/01-*.md` |
| Barrel inventory at `c6fa016` | 1,335 bindings from 161 files; 186 domain names (125 by Typed, Tix, workbench, tools; 61 labs only); 66 by two paths | probe 02, `various/05-barrel-inventory.md` |
| Probe 03 | nine cases equal in revision, status, error and manager records; three fields and the origin differ | `scripts/03-runner-equivalence.out.txt` |
| Blind review | X (Opus) `fails`, Y (Astra) `unknown` with `counts.fails: 1`; Y's 7 tests pass on X, X's 9 fail 3 on Y; manager refusals identical in 17 cases | `scripts/review-5e1/`, diary step 3 |
| Coverage | every coverage value accepts on runner-built records; Typed IR types declare no entities | IRWB-116-A `scripts/03-empty-mapping.mjs`; IRWB-117 report finding 1 |
| Declarations | 373 → 379 → 378 → 373 → 369 | validation outputs |
| Barrel | 186 → 187 → 184 → 192 | validation outputs |
| Lines | 42,142 → 42,620 → 42,473 → 42,347 → 42,290; 41,986 without the barrel | this report's count of the trees at the tags |
| Import declarations outside the framework | 353 → 135 | IRWB-121 `various/01-import-lines.txt` |
| Site bundle | `app.js` −418 B; Candela worker +3,671 B | IRWB-121 report |
| Tests, six CPU suites | 834 → 864 → 869 → 875 → 876 | validation outputs |
| GPU | 8 files, 31 tests, 0 failures, four validations | the same |
| Baselines | `no differences` at every cell and validation | the same; lane reports |
| Timing line | 0.653, 0.639, 0.587, 0.884 ms at validations (recorded 0.562); interleaved `p5-done`/`p5-base` 1.062, 1.025, 1.001 | the same |
| Census at `p5-done` | 495 defining symbols; 16 framework exports with no importer, all public types, kept | `various/13-census-report.md` |
| Commits | 42 from `p5-base` to `p5-done`; `src` diff 84 files, +1,327 −1,176 | `git log`, `git diff --shortstat` |

Two rows are this report's own readings rather than recorded artifacts: the line counts of the trees at the tags (`git show` of every `.ts` file, then `wc -l`), and the commit count and diff size.

## 13. Open questions

- **Should a fused chain materialize a candidate before its checks run?** In fused mode a check can see a candidate its IR's validator would reject, before publication throws. No compiler check is known to misbehave on such a value, but the property "no obligation sees an invalid artifact" holds only in stepwise mode.
- **Is the runner's cost unchanged?** Wave 2 moved every driver call onto `runChain`. The interleaved comparison against `p5-base` (ratios 1.062, 1.025, 1.001) says yes for a single `inline` application; a chain of many steps or a fused run was not timed.
- **Where does a check's environment belong?** Report 21's question is still open and now sharper: with the CUDA contract gone, the GPU host is a parameter that the check's `bind` reads from `app.params.host` and passes into a port, because a differential has no other channel for an environment that is not an input of the transformation.
- **What should the barrel's domain-test group become?** Under R2, eight names are in the public barrel only because domain tests import them. They are API in the sense that a test written against the domains uses them; whether they are API for a future client is not settled.
- **Do the v6 contracts stay?** After phase 5 they are used only by labs and framework tests, with their own manager records (`Assurance`, `CheckEvidence`, `ContractExecution`). Their removal belongs with the rest of the v6 layer, which the design defers (its item D7) and which no round 7 client needs.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Phase 3 - The Lean Phase, Definitions by Content, Two Checks of One Claim, and a Stop for Review - A Technical Deep Dive]] (report 21: the stop rule that led to this phase's review, `either`, the CUDA host port, the census rule about public types)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 2 - The Chain on the Runner, Certificates, and Both Domains on One Composition - A Technical Deep Dive]] (report 20: the chain, certificates, the runner's phases, the plan interpreter left alone)
- [[PROJECT REPORT - IR Workbench - Consolidation Cleanup - Shrinking the Framework Before Phases 2-4 - A Technical Deep Dive]] (report 19: the old pass spelling, 5A and 5C done early, the census method)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 1 - Evidence in the Framework, Typed and Tix Adopt It, and Three Library Moves - A Technical Deep Dive]] (report 18: `Evidence`, the compatibility views, the unreachable-GPU open item)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]] (report 17: the round's design and its law tests)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):

- **IRWB-113** (`ttmp/2026/11/30/IRWB-113--*/`): the intern guide (`design-doc/01-phase-5-intern-guide-one-spelling-per-concept.md`) and its probes (`scripts/01` to `05-*.mjs`, outputs in `scripts/` and `various/02` to `08`); the coordinator's diary (`reference/01-diary.md`, steps 1–7); the blind review's probes (`scripts/review-5e1/`); the origin script (`scripts/06-origin-option.py`); the census (`scripts/07-census.mjs`, `various/12-census.json`, `13-census-report.md`); the validations (`various/07-validate-wave1.txt`, `09-validate-wave2.txt`, `10-validate-wave3.txt`, `11-validate-wave4-cleanup.txt`);
- **the round's design:** `ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, section 14;
- **the lanes** (under `ttmp/2026/11/28/` unless noted), each with a design note, a diary and a report: IRWB-114 (`reference/02-report.md`), IRWB-115 (`reference/02-lane-5b-1-verification-report.md`), IRWB-116-A (`reference/02-report.md`, probes `scripts/02` and `03`), IRWB-116-B on the unmerged branch `p5-e1-am/irwb-116-b` (`reference/02-implementation-and-acceptance-report.md`), IRWB-117 (`reference/02-report.md`), IRWB-118 (`analysis/01-5b-2-report.md`, the patch `scripts/01-framework-driver-move.patch`), IRWB-119 (`analysis/01-report.md`, `scripts/01-audit-memory.mjs`), IRWB-120 (`reference/02-report.md`), IRWB-121 under `ttmp/2026/11/30/` (`analysis/01-report-lane-5p-2.md`, `scripts/03-rewrite-imports.mjs`);
- **the briefs and launchers:** `ttmp/2026/11/27/IRWB-039--*/various/prompts/p5-*/common.md`; `IRWB-039/scripts/38-` to `45-`; the scorer's logs `IRWB-039/various/kit/p5w2-score.log`, `p5w3-score.log`, `p5w4-score.log`;
- **the code at `p5-done`:** `src/framework/index.ts` (the barrel), `src/framework/strategy/chain.ts` (`runSteps`, the unit law in `finish`, `applySteps`, the throwing aliases), `src/framework/strategy/leaves.ts` (the plan leaf), `src/framework/check/application.ts` (`evidenceOf`, `functionCheck`, `tallyOf`), `src/framework/contracts/differential.ts` (`differentialCheck`, `onUnavailable`, the tally's status rule), `src/framework/passes/transformation.ts` (`Ensures`, `ObligationEvidence`, the origin), `src/tensor/cuda-contract.ts` (`gpuCheck`, `refusal`), `src/typed/passes.ts` (`optimizationContract`); the tests `tests/framework/public-api.test.mjs`, `c0-laws.test.mjs`, `c2-chain.test.mjs`, `c5-obligations.test.mjs`, `ext-e3-e6.test.mjs`, `c1-evidence.test.mjs`.
