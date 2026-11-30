---
title: "Consolidation phase 3: the lean phase, definitions by content, two checks of one claim, and a stop for review"
aliases:
  - IR Workbench, report 21
  - IR Workbench consolidation phase 3 (IRWB-108 to IRWB-112)
tags: [project, compiler, ir, translation-validation, framework-design, caching, agents]
type: project
status: active
created: 2026-11-30
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-108
tickets: [IRWB-108, IRWB-109, IRWB-110, IRWB-111, IRWB-112-A, IRWB-112-B]
branch: research/r5
git_tags: [p3-base, p3w2-base, p3-done]
base_revision: f7704f1
guide_revision: d1957cf
guide_written_against: 2a3c25d
wave_bases: [f7704f1, 5903748]
source_revision: 5d873d5
done_revision: 590f0e5
---

# Consolidation phase 3: the lean phase, definitions by content, two checks of one claim, and a stop for review

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after its obligations, the checks that compare the candidate with what it was made from, have established that it means what its input meant. Two compilers run on the framework and serve as its test cases: **Typed**, a small statically typed language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Consolidation Phase 2 - The Chain on the Runner, Certificates, and Both Domains on One Composition - A Technical Deep Dive]], ended phase 2 at 377 exported framework names and 42,106 lines. This report covers phase 3: the ticket IRWB-108 and its cells IRWB-109 to IRWB-112, on the branch `research/r5`. Three tags mark it. `p3-base` (`f7704f1`) is the start; this time the base was tagged on the commit that holds the guide and the wave 1 briefs, so the guide (`d1957cf`) is inside the phase. `p3w2-base` (`5903748`) is the base of wave 2, and `p3-done` (`590f0e5`) is the end, 16 commits after `p3-base`. The last commit that changes source is `5d873d5`, the memo maps' deletion.

Phase 3 was designed as the *query phase*: move every hand-written cache of the framework and the two domains onto the framework's query runtime. Its intern guide found that the runtime cannot yet hold what the phase wanted to put in it, that the biggest cost the phase was meant to remove was already gone, and that one of its deletions was a change to the obligation model rather than to caching. The user then chose a lean phase: deletions first, the query work deferred. Four cells were merged and one timed out. Section 1 explains the design and what the guide found, with its probes. Section 2 is the user's decision. Sections 3 to 6 are the four merged lanes: the registry's content-identity rule (3C-1), `either` for two checks of one claim (3E), Tix's side tables and the CUDA verdict keyed by host (3D′), and the memo maps deleted (3C-2). Section 7 is how the phase was run, section 8 the numbers, and section 9 the stop rule and what it means for the round's target. Sections 10 and 11 are the measurements and the open questions.

> [!summary]
> - **The query phase was not built, on evidence.** The guide's probes showed that J2 had already removed the per-hit regeneration of the meaning check's cases on Typed's path (a warm chess edit runs no generation and no digest), that the runtime stores only canonical JSON while the values to cache hold `Uint8Array`, `Float64Array` and accessors, that the proposed `structuredClone` fix breaks `canonical` and `immutable`, and that deleting the five paired v6 contracts changes what the runner records. The user chose "Lean: deletions first"; 3R, 3B, 3D's queries and S2 were deferred, and the paired contracts moved to phase 5.
> - **Definitions are now identified by content.** The contract registry accepts a second definition whose canonical descriptor equals the first's and keeps the first. The rule is sound only when a definition's version names every value its closures capture; `createCudaLowering` does not, and is safe today only because no manager registers it twice. With the rule in place, eight memo maps in Typed were deleted (−33 lines), and five identity assertions in four test files became version assertions.
> - **Two checks of one claim are joined as alternatives.** `either` takes fails over holds over unknown, then the strongest strength. It is commutative, associative and idempotent, and it is not monotone in `firstDecided`'s graded order; the counterexample is a law test. A spanning check that declares the chain's composed relation now makes the backend certificate `holds/sampled` under elimination (was `holds/declared`) and `holds/proved` under symbolic selection (was `holds/sampled`).
> - **A real bug was fixed, and both measures rose slightly.** CUDA verdicts were replayed across GPU hosts; the host is now an input port and part of the verdict key, and the manifest side table and the per-host checkers are gone. Names went 377 → 378 → 378 and lines 42,109 → 42,175 → 42,142. The census found sixteen unimported framework names, all public types, and unexporting them was refused as gaming the measure. Both numbers above the base: **stop and review before phase 5**, which must remove 109 names to reach the round's target of 269.

## 1. What phase 3 was designed to do, and what the guide found

### 1.1 The vocabulary

The rest of the report depends on the following terms, defined in dependency order with where each lives at `p3-done`.

| Term | Definition | Where |
|---|---|---|
| **query runtime** | The framework's one general cache. A *query* is a registered function (`QueryDefinition`) whose reads through its context are recorded; its result is reused while what it read is unchanged, and a recomputed result with the same content hash does not invalidate its dependents (*early cutoff*). | `src/framework/core/runtime.ts` |
| **canonical value** | A value the runtime can store: plain records and arrays, finite numbers, no accessors. `immutable` freezes such a value and rejects anything else; `canonical` prints its canonical text. | `src/framework/core/data.ts` |
| **attribute memo** | A `WeakMap` keyed by an immutable object, holding something computed from that object alone. It cannot go stale and needs no record. Phase 3 keeps them. | e.g. `TEXT` in `core/data.ts`, `HASHES` in `typed/parts.ts` |
| **content-keyed table** | A module-level `Map` keyed by a string the author computed from some inputs. Its correctness rests on the author's promise that the key covers everything the value depends on; it has no record of why it reused anything. The round's design calls these defects. | e.g. `REUSE` in `contracts/differential.ts` |
| **definition** | A v6 contract object: a type, IR, analysis, property, invariant or transformation, with an `id`, a `version`, a `description`, a `category`, ports, and closures. | `contracts/definitions.ts`, `contracts/types.ts` |
| **descriptor** | `describeDefinition(d)`: the id, version, description, category, and the rest of the definition with every function replaced by `'[implementation]'` and every nested definition by `{id, version}`. | `definitions.ts` |
| **registry** | `ContractRegistry`: the manager's table of definitions keyed by `[id, version]`. Every manager call registers what it is given. | `contracts/registry.ts` |
| **definition memo** | A content-keyed table in a domain factory that returns the same definition object for equal parameters, so that the registry sees one object per id and version. | eight sites in `src/typed`, section 6 |
| **differential** | A check that runs a baseline artifact and a subject artifact on the same generated cases and compares their outcomes. Its cases, baseline outcomes and per-case verdicts are cached in the module-level `REUSE` map. | `contracts/differential.ts` |
| **`Evidence`** | What a check established: a claim, a verdict (`holds`, `fails`, `unknown`), a strength (`proved` > `sampled` > `declared`), a method, premises and parts. `all` conjoins evidence; `firstDecided` runs checks of one claim in order and keeps the first that decides. | `check/evidence.ts` |
| **chain, certificate, spanning check** | A chain runs a composition of steps; its certificate records the composed relation and the evidence for it. A spanning check is a check on the chain's input and result together. | `strategy/chain.ts` |

Two measures come from the round. The **exported names** are what `exportedNames()` in `tests/framework/c0-laws.test.mjs` counts: per `.ts` file under `src/framework`, the distinct names declared with `export const|let|function|class|interface|type|enum` or listed in an `export { … }` clause. The **lines** are the lines of every `.ts` file under `src/framework`, `src/typed` and `src/tensor`. The **baselines** are the regression oracle `ttmp/2026/11/27/IRWB-039--*/scripts/02-baselines.mjs check`: for every corpus program it compares RV32 image hashes, instruction counts, edit records per pass, CUDA source hashes and `optimizeTix` revisions with a recorded file. It must print `no differences`. It records no evidence and no cache state.

### 1.2 The design's phase 3: caches as queries

The round's design (IRWB-079, section 4.2) states the position phase 3 was to implement: *every cache is a function of tracked inputs*, and a cache outside the runtime is a defect to report. When the design was written, only Typed's analyses used the runtime (one query per function, from F44). Everything else was cached by hand: the differential's cases, baseline outcomes and verdicts, with an honesty check that regenerated and digested every case on every hit (F45, then measured at 56% of the meaning check); the schedule of a Tix function; the CUDA manifest; nine definition memos. The design's laws are those of *Build Systems à la Carte* (Mokhov, Mitchell and Peyton Jones, ICFP 2018): agreement with a clean run, early cutoff, and *key honesty*, a query's result depends on nothing it did not read through its context. The design's argument for deleting the per-hit check rests on the last law: "The differential's `baselineKey` is an honesty *promise* by the author; a tracked read is honesty *by construction*, which is why the per-hit verification can go."

Its phase 3 table (section 7.2) has four lanes. 3A, the runtime's step bodies and renames, was done in phase 1. **3B** puts the differential's cases, outcomes and verdicts on queries and deletes `REUSE`, `IN_FLIGHT` and `caseDigest`; its gate is E1, the cost of checking one edit, against J2's numbers. **3C** identifies definitions by content and deletes the nine memo maps and the five paired v6 contracts. **3D** puts Tix's memos on queries. The file-structure track (section 12.3) adds **S2**, the split of `analysis-manager.ts`, before 3B.

### 1.3 The guide, and its five probes

The phase's intern guide (`IRWB-108/design-doc/01-phase-3-intern-guide-caches-as-queries-on-the-runtime.md`, 15,637 words, by an Opus cell) was written against `2a3c25d`, `p2-done` plus one fix that forwards `split` in `checkLowering`. It lists 28 findings, 8 of them blocking, and ran five probes against a fresh build at a load average of about 1.3:

| Probe | What it shows |
|---|---|
| `01-memo-census.mjs` | every module-level `Map` and `WeakMap`, counted while three workloads run (chess-search at O2 with its image; one E1 edit; Tix `mlp`), and the hit and miss cost of each definition memo |
| `02-e1-one-arm.mjs` | E1 at the checkout with J2's method, one arm only, with a CPU profile of the warm edits |
| `03-open-items.mjs` | the fused stage under nine operations and the proposed replacement; the elimination certificate; whether the values phase 3 would store are canonical |
| `04-surface-of-phase-3-files.mjs` | exported names, line counts, and the names of every framework file phase 3 touches |
| `05-manager-growth.mjs` | the cost and content of `manager.snapshot()` after one to three pipeline runs |

Four of its findings changed the plan. They are sections 1.4 to 1.7.

### 1.4 J2 had already removed the per-hit regeneration

J2 (round 6's lane IRWB-076) added an optional `caseInputsKey` to the differential's reuse key. A spec that declares it promises that its cases are a function of that key, so a `REUSE` hit no longer regenerates the cases to compare their digest. Typed's `typed.meaning-kept` declares it. Probe 02 shows what a warm edit on the 29-function chess program costs at `2a3c25d`:

```text
{"seed":7,"cold":true,"a3Ms":47.4,"meaningMs":297.1,"cases":1160,"stats":{"baselineRuns":1160,"subjectRuns":1160,"replayed":0}}
{"seed":7,"edit":1,"fn":"fn:chessPerft","a3Ms":12.5,"meaningMs":49.2,"stats":{"baselineRuns":0,"subjectRuns":40,"replayed":1120}}
{"seed":7,"edit":2,"fn":"fn:chessPerft","a3Ms":12.2,"meaningMs":46.1,"stats":{"baselineRuns":0,"subjectRuns":40,"replayed":1120}}
E1 chess-controlled/29 seed 7: 60.0 ms per edit (mean of 2)
```

The cold check runs both sides on all 1,160 cases. A warm edit runs no baseline, replays 1,120 verdicts and runs the subject on the 40 cases whose call closure contains the edited function. The profile of the warm edits names the evaluator (`ev` and `call` in `typed/evaluate.js`), store reads (`get` in `model.js`) and the validator of the new candidate; `differentialSteps` itself is 0.7% of the samples, and neither case generation nor `caseDigest` appears. The largest line, `post node:inspector`, is the profiler's own session.

The design's problem statement was therefore already met on Typed's path. It remained on `tensor.cuda-meaning`, which declares no `caseInputsKey`, and in one place on every miss: `prepare` computed `caseDigest(cases)` for a new `REUSE` entry even when the spec declared a `caseInputsKey` and the digest would never be read (finding 3). The guide also found that J2's absolute E1 numbers could not serve as 3B's gate (finding 4):

| Program | J2 base (ms/edit) | J2 final | Today, one arm (probe 02, seed 7) |
|---|---:|---:|---:|
| chess, 29 functions | 670.8 | 257.5 | 60.0 |
| chess, 40 functions | 949.1 | 296.0 | 68.5 |
| chess, 50 functions | 1,128.5 | 320.2 | 80.1 |
| Candela, 332 functions | 45,834.3 | 1,257.7 | 429.2 |

The code path was the same; J2 had run two builds in one process on a loaded host. A gate for 3B would need a paired run against `p3-base`.

### 1.5 The runtime cannot store typed arrays or accessors

A query's result becomes an artifact, and the runtime's `canonicalize` calls `immutable(result)`, which rejects typed arrays, `Map`, non-finite numbers and accessors. Probe 03, part 3, put the values phase 3 wanted to cache through it:

```text
(3) meaning-check cases (80) are made of: Object, Array, Uint8Array; immutable -> THREW Error: IR data must be plain records or arrays
(3) a baseline outcome is made of: Object, Uint8Array; immutable -> THREW Error: IR data must be plain records or arrays
(3) Scheduled: immutable -> THREW Error: IR data cannot contain accessors ; schedule artifact canonical -> 9147
(3) a Tix gate's samples (30): reference.data is Float64Array; immutable -> THREW Error: IR data must be plain records or arrays
```

Every value 3B and 3D would store is rejected (finding 2, blocking for both). A second gap: the runtime shares an evaluation in flight only within one run (`CompilationRun.pending`), while the differential's `IN_FLIGHT` is process-wide, and a test pins that two concurrent CUDA checks with two managers send one batch (finding 1). The guide proposed a new lane, **3R**, to come first: an `IRKind` may declare a `fingerprint`, so that values of that kind are stored as given and identified by a content hash (the tagged encoding `caseDigest` already uses, moved to `core/data.ts`), and in-flight sharing per runtime keyed by inputs and registry version. It also found that a tracked read makes the *cases* honest by construction but not the *verdicts*, which must read the subject's part by fingerprint with the content passed beside it, as the analysis manager's part queries do; their honesty is then `closureKey`'s law, which a test checks (finding 5).

### 1.6 The getter fix for `structuredClone` breaks `canonical`

Phase 2 had left an open item: in fused mode the intermediate stage is a `Proxy` (`deferredRecord` in `passes/define-pass.ts`) that `structuredClone` cannot copy. The proposed fix was a real frozen object whose expensive fields are getters. Probe 03, part 1, ran nine operations on both:

| Operation | the Proxy (exists) | frozen record with getters (proposed) |
|---|---|---|
| `Object.freeze`, `JSON.stringify`, `Object.keys`, spread, `hasOwn`, reading `revision` | works | works |
| `canonical` | works (537 characters) | **throws** `IR data cannot contain accessors` |
| `immutable` | works | **throws** `IR data cannot contain accessors` |
| `structuredClone` | **throws** `DOMException: #<Object> could not be cloned` | works |

`canonical` and `immutable` reject accessors by design, and the analysis manager calls `immutable` on every subject and every contract port, so a v6 contract or an analysis on a fused stage would break (finding 19, blocking as specified). The key order also differs: the getter record lists keys in definition order, the Proxy in the materialized artifact's sorted order, which changes `JSON.stringify`'s text. The guide gave a working variant (a `WeakMap` in `core/data.ts` that `canonical` and `immutable` consult) and recommended not building it, since no check in `src/` clones a candidate.

### 1.7 The five paired contracts belong to phase 5

Five `defineTransformation` blocks exist only to wrap one differential as a transformation's obligation: `typed.optimization`, its version 2, `typed.lower-rv32`, `rv32.select` and `tensor.lower-cuda`. Deleting them, as the design's 3C says, means an obligation becomes the differential itself run as a `Check`. That changes what the runner records: no manager execution (four test files read them), no correspondence requirement (`covers` with coverage `nonempty` on the two Typed lowerings, `kernels` with coverage `partial` on the CUDA one), and a different evidence shape for the two `tallyOf` consumers. It also leaves `verifyTransformation` with labs and framework tests as its only callers, which is phase 5's question. The guide's finding 13: an obligation-model change, not a memo change, recommended for phase 5.

The other findings that shaped the lean plan:

- **The nine memo maps are eight** (finding 10). The ninth went with phase 2's lane 2B. Each is consulted about once per pipeline run, and a hit costs nearly a miss because the key is computed either way: probe 01 measured 1.03 ms against 1.43 for `meaningKept`, 0.90 against 0.92 for `optimizationContract`, 1.80 against 1.84 for `imageLowering`. They exist only for the registry's identity rule.
- **Content identity must be defined** (finding 12, blocking for 3C-1): the descriptor erases functions, so equality is sound only when versions carry captured parameters.
- **CUDA verdicts are shared across hosts** (finding 18): section 5.
- **The manifest side table has no reader in `src/`** (finding 15): section 5.
- **S2 as the design writes it adds about thirty names** (finding 28), because every private member of the class that moves into its own module becomes an export.
- **Phase 3 as designed does not reduce names by itself** (finding 25). The guide estimated −9 to +4 names and −105 to +185 lines for the full phase, and both numbers move down only if a deliberate cleanup at the end finds candidates.

## 2. The user's decision: a lean phase

The coordinator put the scope to the user as three options: lean deletions first, the full phase as the guide proposed it (3R and S2 in wave 1, then 3B, 3C-2, 3D and F1), or skip to phase 5. The answer was "Lean: deletions first (Recommended)" (IRWB-108 diary, step 2). The plan that followed:

| Wave | Lane | Ticket | Cell |
|---|---|---|---|
| 1 | **3C-1**, registry content identity; the unread digest | IRWB-109 | Codex Terra low |
| 1 | **3E**, `either` for two checks of one claim | IRWB-110 | Codex Sol medium |
| 1 | **3D′**, the manifest table and per-host checkers deleted; the host in the CUDA verdict key | IRWB-111 | Pi DeepSeek Flash xhigh |
| 2 | **3C-2**, the eight memo maps deleted, `meaningChecks` included | IRWB-112-A, IRWB-112-B | Pi GLM 5.3 high; Pi DeepSeek Flash xhigh |
| 3 | census and cleanup | — | coordinator |

What was deferred, and the reason recorded for each:

- **3R, 3B and 3D's queries** wait until a client needs honest caches, such as Candela specialization (backlog item B2). Without 3R they cannot store their values (section 1.5), and with J2's key the cost 3B was meant to remove is already gone on Typed's path (section 1.4).
- **S2** unblocks nothing in a lean phase. The design's rule is to "split where it unblocks lanes" (section 12.2), and the only lane that needed the verification module was 3B. A full split would also add about thirty names (finding 28).
- **The five paired contracts** move to phase 5 (finding 13).
- **F1**, the `structuredClone` fix, is not built (finding 19).
- **Accepted in advance:** under 3E, the symbolic selection's certificate rises from `sampled` to `proved` (finding 20).

`meaningChecks`, which the guide had given to 3B because 3B owned `typed/evaluate.ts`, went to 3C-2, since 3B was deferred. The briefs were written by `IRWB-039/scripts/34-write-briefs-p3w1.py` and `36-write-briefs-p3w2.py` and launched by `35-launch-p3w1.sh` and `37-launch-p3w2.sh`.

```mermaid
flowchart LR
  G["guide: 28 findings,<br/>5 probes"] --> U{"user: lean,<br/>deletions first"}
  U --> W1
  subgraph W1["Wave 1 (p3-base)"]
    C1["3C-1 registry rule<br/>IRWB-109, Terra low"]
    E["3E either<br/>IRWB-110, Sol medium"]
    D["3D′ side tables, host key<br/>IRWB-111, DeepSeek xhigh"]
  end
  C1 --> C2
  subgraph W2["Wave 2 (p3w2-base)"]
    C2["3C-2 memo maps<br/>IRWB-112-B DeepSeek (merged)<br/>IRWB-112-A GLM (timed out)"]
  end
  W1 --> Z
  C2 --> Z["Wave 3: census<br/>(nothing to delete)"]
  Z --> S["stop rule: both numbers up<br/>stop and review"]
  U -.deferred.-> X["3R, 3B, 3D queries, S2, F1;<br/>paired contracts to phase 5"]
  style S fill:#f4d6d6
  style X fill:#eeeeee
```

## 3. Lane 3C-1: definitions identified by content

### 3.1 The old rule, and why the memo maps existed

Before phase 3, `ContractRegistry.register` keyed a definition by `JSON.stringify([id, version])` and refused any second *object* under a key it held:

```ts
// registry.ts at p3-base
if (existing) {
  if (existing !== definition)
    throw new Error(`Definition ${definition.id}@${definition.version} cannot be redefined`);
  return definition;
}
```

Every manager call registers the definitions it is given, and a transformation registers its conditions' invariants. So a domain factory that built a new check object for equal parameters, say `meaningKept({ inputs })` called once by a pipeline and once by a test on the same manager, broke the second time. The eight definition memos in Typed existed for that reason alone: a module-level `Map` per factory returning the first object built for a key.

### 3.2 What a descriptor is

The registry cannot compare closures. What it can compare is the descriptor:

```ts
// definitions.ts
function shape(v: unknown): unknown {
  if (typeof v === 'function') return '[implementation]';
  if (Array.isArray(v)) return v.map(shape);
  if (v && typeof v === 'object') {
    if ('category' in v && 'id' in v && 'version' in v) return definitionRef(v as VersionRef);   // {id, version}
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]));
  }
  return v;
}
export function describeDefinition(d: AnyDefinition): DefinitionDescriptor {
  const { id, version, description, category, ...other } = d;
  return immutable({ id, version, description, category, schema: shape(other) });
}
```

Two properties of `shape` matter. Functions vanish, so two invariants whose `cases`, `run` or `subjectKey` closures differ have equal descriptors if everything else is equal. Nested definitions become references, so a transformation's descriptor contains its `ensures` invariant's id and version, which is where the factories put their parameter hash.

### 3.3 The new rule

IRWB-109 implemented the rule the guide sketched (section 7.2): a second definition is accepted when its descriptor's canonical text equals the first's; the registry keeps and returns the first, and registers the second's dependencies.

```ts
// registry.ts at p3-done
if (existing) {
  if (existing === definition) return definition;
  if (canonical(describeDefinition(existing)) !== canonical(describeDefinition(definition)))
    throw new Error(`Definition ${definition.id}@${definition.version} cannot be redefined`);
  for (const dependency of this.dependencies(definition)) this.register(dependency);
  return existing as T;
}
```

The same-object branch stays first: it keeps the fast path, and the cell's diary records that it also stops the dependency walk from recursing through cycles. The second definition's dependencies are registered because they may be distinct objects with equal descriptors too, and each must pass the same test.

The existing test `contracts.test.mjs:18` asserted that `registry.register({ ...positive })` throws "redefined". A spread copy has the same descriptor, so under the new rule it is accepted; the test now changes the description before expecting the refusal, and a new test, "registry accepts equal descriptors and returns the first definition", checks registration and lookup identity.

### 3.4 When the rule is sound

The rule treats equal descriptors as equal definitions. Because the descriptor erases functions, that is true exactly when **a definition's version names every value its closures capture**. The Typed factories meet the condition by construction. `meaningKept`, for example, computes a key from its parameters and puts its hash in the version:

```ts
// typed/evaluate.ts (abridged)
const key = configurationKey(roots ? { count, seed, inputs, limit, roots } : { count, seed, inputs, limit });
const configFingerprint = sha256(key);
const caseInputs = structuredClone(inputs);
return differential({ id: 'typed.meaning-kept', version: `1+${hash(key)}`, /* closures read count, seed,
                      caseInputs, limit, roots, configFingerprint */ … });
```

Every value a closure reads is a function of `key`, so two calls with equal parameters give one version, and two with different parameters give two. `configurationKey` is J2's encoding that keeps `-0` apart from `0` and the non-finite numbers apart from `null`, which plain JSON conflates.

**The factory that does not.** `createCudaLowering(profile, executeBatch)` builds `tensor.cuda-meaning` and `tensor.lower-cuda`. Its closures capture `profile` (in `subjectKey`) and `executeBatch` (in `decide`), and neither is in the version. Two lowerings built with different profiles or batch functions have the same id, the same version and, functions erased, the same descriptor. If one manager registered both, the registry would accept the second as the first. The definition objects themselves would still run their own closures, since the manager executes the object it is given, but every table keyed by id and version would treat them as one definition. The differential's `REUSE` is such a table: its key begins with `spec.id` and `spec.version`. Section 5.2 shows that the bug 3D′ fixed was this failure, already present before 3C-1 made the rule explicit. The factory is safe today only because each CUDA check makes its own manager. The cell reported it rather than fixing it, as the brief asked, and recorded a second weak key: `meaningKeptStrong` hashes `canonicalJson` of its parameters, which conflates `-0` with `0` and the non-finite numbers with `null`, so its version can fail to distinguish inputs that change its cases.

### 3.5 The unread digest

The lane's second item was one line in `differential.ts`. On a `REUSE` miss, `prepare` computed `caseDigest(cases)` for the new entry. The digest's only reader is the hit path, which reads it only when the spec declares no `caseInputsKey`:

```ts
if (reuse) {
  if (caseKey === undefined) {                       // the only read of caseDigest
    const current = spec.cases(inputs, random(seed), spec.count);
    if (reuse.caseDigest !== caseDigest(current)) throw new ContractError('baseline-key', …);
  }
} else {
  reuse = { key, cases, caseDigest: caseKey === undefined ? caseDigest(cases) : undefined, … };   // IRWB-109
}
```

The `Reuse` interface's field became `string | undefined`. Behaviour is unchanged; a declared check no longer hashes cases nobody reads.

### 3.6 Numbers

Names 377 → 377; lines 42,109 → 42,112 (+3: seven lines added, four removed, in `registry.ts` and `differential.ts`). The baselines printed `no differences`; the cell ran five CPU suites (typed 271, framework 247 with one `todo`, workbench 35, stdlib 93, tensor 106) and the scorer added labs 73. The lane deleted nothing, because neither change made any machinery unused. The cell took about ten minutes (section 7.1).

## 4. Lane 3E: two checks of one claim

### 4.1 The gap

Phase 2 left this open (report 20, section 11.1). `lowerImageValidated` runs Typed's backend as a chain of three steps, `rv32.select`, `rv32.allocate` and `rv32.encode`, with a spanning check, `rv32.image-agrees`, that compares the input program and the final image on generated cases. The certificate's evidence was `all('chain', ...stepParts, spanning)`, and `all` gives a holding conjunction the weakest strength of its parts. Under selection by elimination, the select step has no obligation and contributes `holds/declared`. Probe 03, part 2, on `first-steps`:

```text
validated selection=elimination: holds/declared parts=[rv32.select:holds/declared, rv32.allocate:holds/proved,
                                  rv32.encode:holds/proved, spanning:holds/sampled]
validated selection=symbolic:    holds/sampled  parts=[rv32.select:holds/proved, rv32.allocate:holds/proved,
                                  rv32.encode:holds/proved, spanning:holds/sampled]
```

The spanning check checks exactly the chain's relation, exact on `typed.run` from the chain's input to its result, and it held at `sampled`. The steps and the spanning check are two pieces of evidence *for one claim*. Treating them as conjuncts throws away the stronger one.

### 4.2 `either`

IRWB-110 added the join for that case:

```ts
// check/evidence.ts
const PRIORITY: Record<Verdict, number> = { unknown: 0, holds: 1, fails: 2 };
export function either(claim: string, ...parts: readonly Evidence[]): Evidence {
  let best: Evidence | undefined;
  for (const part of parts)
    if (!best || PRIORITY[part.verdict] > PRIORITY[best.verdict] ||
        (part.verdict === best.verdict && RANK[part.strength] > RANK[best.strength]))
      best = part;
  return { claim, verdict: best?.verdict ?? 'unknown', strength: best?.strength ?? 'declared', method: 'either',
           premises: union(parts.map(p => p.premises)), parts, ...(best?.reason !== undefined ? { reason: best.reason } : {}) };
}
```

`either` is the maximum in a total preorder: verdicts ordered unknown < holds < fails, and within a verdict, strengths ordered declared < sampled < proved. A failure from any part wins, at the strongest failing strength; otherwise the strongest hold wins; otherwise the result is unknown at the strongest unknown strength. The premises are the union, and the parts are kept in order, so a reader of the certificate can see both routes.

The precedence of `fails` is a choice. The design note states the alternative and why it was rejected: "Selecting strength before verdict would avoid this particular drop but would let stronger holding evidence override a reported failure." For a checker, a sampled counterexample from a direct check must not be overridden by a proof of the composed steps: if the two disagree, one of the checks is wrong, and the conservative answer is `fails`. The guide cites Belnap's four-valued logic and Ginsberg's bilattices for joining independent sources in the knowledge order, noting that the rule here resolves a conflict to `fails` rather than to a fourth value; it marks the citation as from memory.

### 4.3 Its laws

The brief asked for the laws to be stated and tested. The test in `c0-laws.test.mjs` enumerates the nine verdict–strength pairs and checks every pair and every triple:

| Law | Holds? | On what |
|---|---|---|
| commutative | yes | verdict, strength and premise set (the `parts` list keeps input order) |
| associative | yes | verdict, strength and premise set (regrouping changes the nesting of `parts`) |
| idempotent | yes | `either(c, a, a)` equals `a` in verdict, strength and premises |
| unit | `unknown/declared` | `either(c)` is `unknown/declared`; `either(c, a, unknown/declared)` equals `a` for every `a` |
| unknown is neutral against a decision | yes | any `unknown` part loses to any `holds` or `fails` part |
| monotone in `firstDecided`'s graded order | **no** | the counterexample in section 4.4 |

The unit is the literal pair `unknown/declared`, not every `unknown`. `either(c, unknown/sampled, unknown/declared)` is `unknown/sampled`: when every part is undecided the join keeps the strongest unknown strength, which the design note chose because it keeps idempotence of the verdict–strength pair literal.

### 4.4 Monotonicity, refuted

`firstDecided`'s documentation defines a *graded order* on evidence, in which lower strength lies below higher whatever the verdict:

```text
e ⊑ e'  iff  e is unknown,
             or both decide and e.strength < e'.strength,
             or both decide at equal strength with equal verdicts
(so unknown ⊑ x/sampled ⊑ y/proved, for any verdicts x and y)
```

`firstDecided` is monotone in it under a stated precondition. The brief asked whether `either` is. It is not, and the test pins the counterexample:

| | part 1 | part 2 | `either` |
|---|---|---|---|
| before | `holds/proved` | `unknown/sampled` | `holds/proved` |
| after | `holds/proved` | `fails/sampled` | `fails/sampled` |
| order | unchanged | before ⊑ after (an unknown lies below every decision) | after ⊑ before, and not before ⊑ after |

Improving one argument in the graded order lowered the result. The reason is that the two orders disagree on what matters first: `either`'s selection order puts the verdict first (a failure beats any hold), the graded order puts the strength first (a proof lies above any sampled answer). Choosing strength first would restore monotonicity for this pair at the price section 4.2 names. The coordinator recorded the refutation and its reading: a conflict between two checks of one claim resolves to `fails` (IRWB-108 diary, step 3).

### 4.5 The `establishes` declaration

`either` is sound only when every part checks the same claim, and the chain has to know when that is so. IRWB-110 lets a spanning check state the relation it establishes, as an optional field on the check object, local to the strategy module so the shared `Check` interface is unchanged:

```ts
// strategy/chain.ts
type SpanningCheck = Check<Application<any, any>> & {
  /** The relation checked from the chain's input to the candidate. */
  readonly establishes?: Relation;
};
```

When the chain finishes, it compares every spanning check's declaration with the relation the steps compose:

```ts
const alternatives =
  spanningEvidence && composed &&
  (composed.anchor === 'input' || same(ref(origin), ref(input))) &&
  spans.every(({ establishes: r }) =>
    r?.kind === composed.kind && r.observe === composed.observe && r.anchor === composed.anchor &&
    (r.kind !== 'within' || (composed.kind === 'within' && r.bound === composed.bound)))
    ? either('chain', all('steps', ...parts), spanningEvidence)
    : undefined;
```

The match requires the same kind (`exact` or `within`), the same observation (`typed.run`, `tix.f32-words`), the same anchor, and for `within` the same bound name. The anchor must resolve to the chain's input: an origin-anchored relation qualifies only when the origin is the input's revision, because a `within` relation is always stated against the origin. A missing declaration, a mismatch, or a relation that does not compose leaves today's `all('chain', ...)`. The design note gives the reason for comparing relations rather than anything cheaper: "Comparing only check strength or description would allow unrelated evidence to strengthen the certificate."

Typed's backend declares the relation its steps already share:

```ts
// typed/backend/chain.ts
return o.endToEnd
  ? spanning(term, { establishes: relation, ...contractCheck(loweringContract(o.check), { bind, correspondence }) })
  : term;
```

`relation` is the exact, input-anchored `typed.run` relation of the three steps.

**Refusals.** The runner's rules for discharge and publication did not change: a spanning check that fails or cannot decide still stops the chain and determines the outcome, and the outcome's evidence stays the conjunction. Only the certificate takes the alternatives. That has one visible consequence the report records: with a matching but undecided spanning check, the certificate can record a decision supported by the steps (for example `holds/proved`) while the outcome is `undecided` and the candidate is not published. The design note's reason: "Performing the alternative merge as the publication gate would weaken required validation."

```mermaid
flowchart TB
  S["step parts<br/>select, allocate, encode"] --> A["all('steps', …)"]
  P["spanning checks"] --> B["all('spanning', …)"]
  A --> Q{"every spanning check<br/>establishes the composed<br/>relation, anchored at input?"}
  B --> Q
  Q -- yes --> E["certificate: either('chain', steps, spanning)"]
  Q -- no --> C["certificate: all('chain', …steps, spanning)"]
  B --> R{"spanning refused?"}
  R -- yes --> O["outcome rejected/undecided,<br/>evidence = all('chain', …)"]
  style E fill:#d6ecd6
  style O fill:#f4d6d6
```

### 4.6 Certificate strengths, before and after

Probe 03, part 2, rerun after the change:

| Selection on `first-steps` | Steps (`all('steps')`) | Spanning | Before (`all`) | After (`either`) |
|---|---|---|---|---|
| elimination | `holds/declared` | `holds/sampled` | `holds/declared` | **`holds/sampled`** |
| symbolic | `holds/proved` | `holds/sampled` | `holds/sampled` | **`holds/proved`** |

Elimination now certifies what the chain established: the direct check sampled the whole input-to-output claim. Symbolic selection rises to `proved` because selection, allocation and encoding each prove their step and exact relations compose by transitivity; the sampled direct check supports the same claim but does not lower it. This is correct within the caveat the round's design already records for Typed's `exact` (any two traps agree, a step limit is undecided; design section 8). If symbolic selection needs its sampled fallback for a block it cannot decide, the composed steps are sampled, and the chain stays `sampled`. No existing test's expected strength changed: the one strength assertion in `backend-chain.test.mjs` is on a chain without a spanning check.

### 4.7 Tests and numbers

Five tests, written as `todo` in a commit before the implementation and enabled with it: two law tests in `c0-laws.test.mjs` (the algebra over all pairs and triples, and the graded-order counterexample), two in `c2-chain.test.mjs` (exact and bounded matches, fallback to conjunction for absent or mismatched declarations, both execution modes, failing and unknown refusals), and one in `backend-chain.test.mjs` pinning both `first-steps` strengths. Names 377 → 378 (`either`); lines 42,109 → 42,160 (+51: `evidence.ts` +31, `chain.ts` +20, `backend/chain.ts` 0). The baselines printed `no differences`, as expected, since no baselined path reads a certificate.

## 5. Lane 3D′: Tix's side tables, and the CUDA verdict keyed by host

3D′ is the deletion half of the design's 3D; the query half waits with 3R. It had two defects to remove.

### 5.1 The manifest side table

Every emitted CUDA source recorded its kernel list (the *manifest*: which kernels are gated, which launch arms exist, how many contraction variants) in a module-level map keyed by the source's hash:

```ts
// cuda-source.ts at p3-base
const manifests = new Map<string, CudaKernel[]>();
export const emittedKernels = (source: string): CudaKernel[] | undefined => manifests.get(sha256(source));
// … in emitProgram:
manifests.set(sha256(source), manifest);
return { source, kernels: manifest };
```

Its one reader in `src/` was the fallback in `runCudaBatch` when a caller passed no `kernels`, and every caller in `src/` passed them. The other readers were tests, which used it because `cudaSource` returns the text alone. The table was unbounded, unrecorded, and answered for a text only on the promise that the text was printed in this process.

IRWB-111 deleted `manifests`, `emittedKernels` and the `sha256` import they alone used (−8 lines), made `runCudaBatch`'s options and its `kernels` field required, and kept one runtime check for JavaScript callers:

```ts
const kernels = (options as { kernels?: readonly CudaKernel[] } | undefined)?.kernels;
if (!kernels)
  throw Error("runCudaBatch needs the CUDA program's manifest: pass the kernels emitScheduleProgram returns");
```

The error is raised before any request is encoded or any file written. The tests that read the table now take the manifest from the object that carries the source beside it (`emitScheduleProgram(...)` or `lowerTixCuda(...).artifact.value`) and add an assertion that the two sources are equal, which ties the manifest to the text by identity of the emission instead of by a hash lookup. One assertion was deleted: `emittedKernels('some other text') === undefined` tested only the table.

### 5.2 The bug: CUDA verdicts replayed across hosts

`runCudaUnit` checks a CUDA unit on the GPU before running it. It chose the checker per host:

```ts
// tensor/index.ts at p3-base
const checkers = new Map<string, typeof checkCudaLowering>();
const checkerFor = (host: string | undefined): typeof checkCudaLowering => {
  if (host === undefined) return checkCudaLowering;
  let c = checkers.get(host);
  if (!c) checkers.set(host, (c = createCudaLowering('cuda-remote:sm_121:-O3', (source, f, cases, o) =>
    runCudaBatch(source, f, cases, { ...o, host }))));
  return c;
};
```

Each checker sent its batch to its own host. But every checker carried the same profile string, and the verdict key of `tensor.cuda-meaning` was `subjectKey: JSON.stringify([subject.revision, profile])`. The differential's reuse is process-wide: `REUSE` is keyed by `[spec.id, spec.version, seed, count, baselineKey, caseInputsKey]`, and each entry keeps per-case verdicts under `${index}\0${subjectKey}`. For two hosts every component was equal. The host was captured only in the batch function's closure, which neither the version nor any key named: the condition of section 3.4, violated.

```mermaid
sequenceDiagram
  participant U as runCudaUnit
  participant A as checker for gpu-a
  participant B as checker for gpu-b
  participant R as REUSE (process-wide)
  participant G as GPU runner
  U->>A: certify(unit, {host: gpu-a})
  A->>R: key [tensor.cuda-meaning, 2, seed, count, baselineKey, —]
  R-->>A: miss
  A->>G: batch --host gpu-a
  G-->>A: outcomes
  A->>R: verdicts under i\0[revision, profile]
  U->>B: certify(unit, {host: gpu-b})
  B->>R: same key
  R-->>B: hit: every verdict known
  Note over B,G: no batch is sent to gpu-b;<br/>a fault on gpu-b goes unseen
```

So the second host never ran the batch, and a fault or a different architecture on it went unseen. The guide had found this from the code and could not run it (its section 13 lists the GPU paths as read, not run). The `checkers` map was also, separately, an unbounded content-keyed table of whole definition objects that no lane of the design owned.

### 5.3 The fix: the host as an input port

IRWB-111 made the GPU host an input port of both CUDA definitions, so that it is a declared input of the check and part of the verdict key:

```ts
// cuda-contract.ts
const CudaHost = defineType<string>({ id: 'tensor.cuda-host', version: '1',
  description: "The GPU the batch runs on; '' is the runner's default", validate(host) { … } });
const inputs = { baseline: TixIR, fn: FunctionName, fuse: Fuse, split: Split, host: CudaHost };
const ports  = { baseline: TixIR, fn: FunctionName, host: CudaHost, ...outputs };
// the invariant, tensor.cuda-meaning version 2 → 3
subjectKey: (_artifact, _case, { subject, host }) => JSON.stringify([subject.revision, profile, host]),
async decide({ baseline, fn, subject, host }, cases, todo) {
  … executeBatch(source, f, batch.map(c => c.inputs), { ...mode, kernels, ...(host ? { host } : {}) }); … }
// the transformation, tensor.lower-cuda version 4 → 5
bind: ({ before, candidate, params }) => ({
  inputs: { baseline: before, fn: params.fn, fuse: params.fuse, split: params.split ?? false, host: params.host ?? '' },
  outputs: { subject: candidate } }),
```

`checkers` and `checkerFor` were deleted, and `runCudaUnit` calls the module's one checker, `checkCudaLowering.certify(program, fn, unit, options)`, which now decides for the host in `options`. The baseline key was left as it was: it covers the cases and the baseline outcomes, which are Tix evaluations on the CPU and identical on every host. The verdict key, the `IN_FLIGHT` batch key computed from it, and the reuse entry all carry the host through `subjectKey`.

Before designing around it, the cell probed the one mechanism the fix depends on (`IRWB-111/scripts/01-probe-string-port.mjs`):

```text
OK   the manager accepts a string input port bound to an invariant port
OK   subjectKey sees the host: ["gpu-a","gpu-a","gpu-a","gpu-b","gpu-b","gpu-b"]
OK   decide sees the host in its inputs: ["gpu-a","gpu-b"]
OK   a third check on a known host replays instead of deciding again: 0 new decides
OK   an undefined port value is refused before the check: refused: IR data cannot contain undefined
OK   an empty string port value is accepted: accepted
OK   a missing port is refused: refused: Port names do not match contract
```

The last three lines decided the encoding of an absent host. A port cannot be optional (the manager refuses a missing port) and its value cannot be `undefined` (`immutable` refuses it), so the absent host is the empty string, which `runCudaBatch` already treats as "no `--host`".

The design note lists the alternatives it rejected:

| Decision | Chosen | Rejected, and why |
|---|---|---|
| D1. How the host travels | an input port | a checker per host whose profile names the host: the smallest diff, but the memo survives, and the verdict's identity would be a string concatenation rather than a declared input; an optional port: the manager refuses it |
| D2. The absent host | `''` | `null`, or a `{ host }` record: both work; `''` is one value the batch call can test |
| D3. The versions | both bumped (`tensor.cuda-meaning` 2 → 3, `tensor.lower-cuda` 4 → 5) | leaving them: it would work today, but the version is the only content name a definition has, and a definition whose port set changed under an unchanged version is what 3C-1's rule cannot trust |
| D4. The manifest | a required argument | a flag that keeps the table, or parsing the manifest back out of the source: a second implementation of what the emitter knows |

The first build failed at module load with `Error: Missing invariant binding host` in `defineTransformation`: the port had been added to the invariant and to the transformation's inputs but not to the binding in `ensures`. A v6 transformation's ports are checked against every invariant it ensures, so a new port is a three-place change (diary step 4).

### 5.4 Tests

The new CPU test file `tests/tensor/cuda-host.test.mjs` has three tests: one subject on two hosts gives two verdict keys, and `''` is a key of its own; one checker serves two hosts, both batches really go out, and the second host's disagreement is reported rather than hidden by the first host's verdict; and `certify`, the path `runCudaUnit` takes, passes its host to the check. The cell checked that the tests bite by editing the compiled `dist/tensor/cuda-contract.js` back to the old key: all three failed (`pass 0 fail 3`), and passed again with the built module. One pinned literal moved: `lowering.test.mjs` asserted `contract.version === '4'`, now `'5'`, with a new assertion that `host` is a declared input. The GPU test `terms-gpu.test.mjs` relied on the fallback and now passes `kernels` from `lowerTixCuda(...)`; the coordinator ran it at the merge.

### 5.5 The concept the lane found missing

The cell's report names a cost of its own fix. The host is not a semantic input of the lowering: it changes nothing about the CUDA unit, only where the check runs. Yet it now appears in the transformation's declared inputs and in every execution record's `inputs`, because an input port is the one channel a v6 contract gives a check. The framework concept that would replace it is a *check context*: an environment record passed to a contract's invariants beside the port values and drawn into the differential's verdict key. Its second client would be Typed's `rv32.image-agrees`, whose runner is likewise an environment fixed at construction. That is a change to `src/framework/contracts/`, outside the lane's scope, so it was reported and not built. The default profile string `'cuda-remote:sm_121:-O3'` still names a host family that the port now names separately, and `tensor.cuda-meaning@3`'s version still names neither its profile nor its batch function.

### 5.6 Numbers

Framework names 377 → 377 (no framework file changed; `emittedKernels` was a Tix export). Lines 42,109 → 42,121 (+12), all in `src/tensor` (5,324 → 5,336). The report's own arithmetic: about 21 lines deleted against about 33 added, of which about 26 are comments. The baselines printed `no differences`, which they must, since the CUDA source depends on `fn`, `fuse` and `split` only. CPU suites: framework 246, typed 271, workbench 35, stdlib 93, tensor 109 (the 18 files before plus `cuda-host.test.mjs`). The cell took about 39 minutes.

## 6. Lane 3C-2: the memo maps deleted

### 6.1 Eight maps

With 3C-1 merged, the definition memos had no job left. IRWB-112-B deleted all eight, so each factory builds its definition on every call:

| File | Map deleted | Factory | Key it had | Lines |
|---|---|---|---|---:|
| `typed/evaluate.ts` | `meaningChecks` | `meaningKept` | `configurationKey({count, seed, inputs, limit, roots})` | +5 |
| `typed/passes.ts` | `contracts` | `optimizationContract` | the check's version | −3 |
| `typed/cases-strong.ts` | `strongChecks`, `contracts` | `meaningKeptStrong`, `strongOptimizationContract` | `canonicalJson` of nine parameters; the check's version | −12 |
| `typed/backend/run.ts` | `imageChecks`, `loweringContracts` | `imageAgrees`, `loweringContract` | `canonical({count, seed, inputs, limit, imageLimit})`; the check's version | −12 |
| `typed/backend/steps.ts` | `machContracts` | `selectionContract` | `canonical({…})` | −5 |
| `typed/backend/compile.ts` | `lowerings` | `imageLowering` | `` `${facts} ${contract.version}` `` | −6 |

The shape of every deletion is the same: the body of the factory had sat inside an `if (!memo.get(key))`, and it now returns its construction directly. From `passes.ts`:

```ts
// before
const contracts = new Map<string, TransformationDefinition<any, any>>();
export function optimizationContract(params: MeaningParams = {}) {
  const check = meaningKept(params);
  let c = contracts.get(check.version);
  if (!c) { c = defineTransformation({ id: 'typed.optimization', version: check.version, … }); contracts.set(check.version, c); }
  return c;
}
// after
export function optimizationContract(params: MeaningParams = {}) {
  const check = meaningKept(params);
  return defineTransformation({ id: 'typed.optimization', version: check.version, … });
}
```

No version string, key or closure changed, which is why no baseline moved. `evaluate.ts` grew by five lines because `configFingerprint`, `caseInputs` and `workerParams` were hoisted out of the old `if` and the key's call was reformatted. `caseCache` in `cases-strong.ts` stayed: it sits at a memo site but is a *result* cache, version 2's generated cases by origin revision and parameters, cleared past 64 entries, and version 2's only reuse because that check declares no `baselineKey`. Deleting it would regenerate 2,000 cases per check.

### 6.2 The two side effects

The guide named two things to check.

**A construction per call.** The cell re-measured probe 01's hit and miss costs at its base (script 02): a hit cost 0.65 to 1.00 of a miss; after the deletion both columns are a construction (ratio 0.99 to 1.00), 0.6 to 1.9 ms each. The census shows at most eight factory calls per O2 run with its image, so at most about 1 ms in a run of about four seconds. One new cost is the registry's descriptor comparison on every repeat registration (0.014 ms each) and the dependency walk of the accepting branch: script 03 shows 7 registrations in the second `lowerImageChecked` call against 4 at the base, all identity hits there. The wall times of one pipeline before and after (4,199 against 4,056 ms median) are run-to-run variance on a shared host, as the report says; the bound argument is the load-bearing number.

**A `WeakMap` keyed by a definition object.** Per-call construction loses any entry such a map keeps between calls. The only module-level one in the three directories is `SPECS` in `differential.ts`, which `differential()` fills for the invariant it returns and `differentialSpec(inv)` reads with the object the caller holds. Script 05 checked it: two `meaningKept` calls give distinct objects with one version, `differentialSpec` answers for each, and the second definition's run replays all 40 verdicts with 0 subject runs, because `REUSE` is keyed by content, not by object. The worker path, `differentialSpec(meaningKept(job.params))` per job, is covered by `parallel.test.mjs`, which passes.

### 6.3 The identity tests became version tests

The guide said "Tests: none should change" for this lane. That was wrong for the reason the lane exists: some tests pinned that a factory returns *the same object* for equal parameters, which is exactly what the memos provided. The cell's report counts five identity assertions in four test files (the brief had named one); the diff shows four test cases changed:

| Test | Was | Now |
|---|---|---|
| `meaning-memo.test.mjs`, "distinct f32 inputs select distinct case configurations" | five `meaningKept` objects for `0, -0, NaN, ±Infinity` are distinct; `meaningKept({x: -0}) === keys[1]` | the same over `.version` |
| `evaluate-analyses.test.mjs`, P2.2 | `check === meaningKept({inputs})`, "one definition per parameter set" | `.version` equality, "equal parameters, one version" |
| `lowering.test.mjs`, "typed.lower-rv32 is a cross-IR transformation…" | `contract === loweringContract()`; `invariant === imageAgrees()`; `imageLowering() === t`; `imageLowering({count:3}) !== t` | objects differ; versions equal **and** canonical descriptors equal; `{count: 3}` gives a different contract version; the two facts modes differ by descriptor |
| `backend.test.mjs`, P2.4 | `imageAgrees({count:5}) === imageAgrees({count:5})` | objects differ, versions equal; `{count:6}` gives a different version |

Why versions are the right thing to pin: after 3C-1 nothing in `src/` consumes definition identity. The registry compares descriptors, the manager keys its stores by `definitionRef` (id and version), and `SPECS` is read with the object the caller holds. The property the memo used to *witness*, that equal parameters name one definition and different parameters name different ones, is the version's job, and the registry's rule depends on it. The `meaning-memo` test keeps its purpose, which is J2's defect: `-0` and `0`, `NaN` and the infinities must not collapse into one configuration. Over objects it would have become vacuous, since five calls now give five distinct objects whatever their parameters. The design note rejects keeping identity by another means (an interned construction per factory, a per-manager cache, an identity wrapper) as "exactly the map this lane deletes, in a place the runtime cannot see".

A new test, "definitions built twice with equal parameters are accepted by one manager", builds `optimizationContract(params)` twice, asserts the objects differ, verifies both on one `AnalysisManager`, then calls `lowerImageChecked` twice with equal parameters on that manager and checks that two `typed.lower-rv32` executions were recorded. It fails at the base at its second line. Its first version was wrong, and the diary (step 5) records why: applying `constprop` to `blend` at r0 changes nothing, so the run ends `unchanged` before the `ensures` are checked, nothing is registered, and the test would have passed with the memo back.

### 6.4 Does each version name what its closures capture?

The brief asked the cell to verify 3C-1's soundness condition for every factory. Script 03 varies each parameter one at a time and compares versions and descriptors:

```text
factory                      equal params           descriptor  varies
meaningKept                  same version           equal  count seed inputs limit roots
optimizationContract         same version           equal  count seed inputs limit
meaningKeptStrong            same version           equal  count seed inputs limit coverage divergence layout roots
imageAgrees                  same version           equal  count seed inputs limit imageLimit
selectionContract            same version           equal  count seed inputs limit imageLimit
imageLowering(own)           version 1 vs 1: same; descriptor equal
imageLowering(needs)         version 1 vs 1: same; descriptor equal
```

Six check factories name their captures in the version. `imageLowering` does not: its transformation's version is the constant `'1'`, and its captures (the facts mode, the check) are in the descriptor instead, through `needs` and the reference to its `ensures` contract. It violates no rule, because a `category: 'cross'` transformation is never registered: script 03's part 3 lists the categories two `lowerImageChecked` calls register (`ir`, `type`, `analysis`, `invariant`, `transformation`), and `cross` is not among them. The manager verifies only the inner v6 contract `typed.lower-rv32`, whose version carries the check's hash. Trying to register a cross transformation directly found a latent framework gap: `ContractRegistry.dependencies` has no branch for `'cross'`, so registration throws `this.dependencies is not a function or its return value is not iterable` instead of a clear error. It is pre-existing and was reported, not fixed (the registry is not the lane's file). One more caveat is pre-existing and made smaller by the lane: `imageAgrees`, `selectionContract` and `meaningKeptStrong` key on the caller's `inputs` object and their closures read the same object later, so mutating it after construction changes the cases without changing the version. `meaningKept` clones (J2's fix); no caller in `src/` mutates its inputs.

### 6.5 Numbers

Names 378 → 378. Lines 42,175 → 42,142 (−33, all in `src/typed`, 24,396 → 24,363), inside the guide's estimate of −40 to −30. The baselines printed `no differences`. CPU suites on the last commit: typed 272, framework 251, workbench 35, stdlib 93, tensor 109 (760 tests in 119 files); the scorer's row adds labs 73 and counts typed at 273. The cell took 26 minutes.

## 7. How the phase was run

### 7.1 The timeline

The times below come from the commit dates and the kit's log and session files (`IRWB-039/various/kit/p3-*`).

| Time (2026-11-29/30) | Event |
|---|---|
| 20:42 | `p3-base` committed (the guide's findings, the user's decision, the wave 1 briefs); wave 1 launched |
| 20:52 | 3C-1 (Codex Terra low) finished, exit 0 |
| 20:54 | 3E (Codex Sol medium) finished, exit 0 |
| 21:21 | 3D′ (Pi DeepSeek Flash xhigh) finished, exit 0 |
| 21:34 | the three cells merged, no conflicts |
| 21:44 | wave 1 validated, `p3w2-base`; both 3C-2 cells launched |
| 22:10 | IRWB-112-B (DeepSeek) finished, exit 0, after 26 minutes |
| 00:24 | IRWB-112-A (GLM) committed its ticket and design note |
| 00:44 | IRWB-112-A stopped at the three-hour limit, exit 124; IRWB-112-B merged |
| 00:56 | the census; `p3-done` |

```mermaid
gantt
  dateFormat YYYY-MM-DD HH:mm
  axisFormat %H:%M
  section Wave 1
  3C-1 Terra low        :done, 2026-11-29 20:42, 2026-11-29 20:52
  3E Sol medium         :done, 2026-11-29 20:42, 2026-11-29 20:54
  3D′ DeepSeek xhigh    :done, 2026-11-29 20:42, 2026-11-29 21:21
  merge and validation  :2026-11-29 21:21, 2026-11-29 21:44
  section Wave 2
  3C-2 DeepSeek xhigh   :done, 2026-11-29 21:44, 2026-11-29 22:10
  3C-2 GLM high         :crit, 2026-11-29 21:44, 2026-11-30 00:44
  section Wave 3
  merge, census         :2026-11-30 00:44, 2026-11-30 00:56
```

### 7.2 The GLM cell's timeout, and why things took long

The two 3C-2 cells ran the same brief from the same base. The DeepSeek cell finished in 26 minutes. The GLM cell (IRWB-112-A, Pi GLM 5.3 high) ran its full three hours and ended with exit 124 and the last message `OpenAI Responses stream ended before a terminal response event`. Its branch, `p3-c2-g-h/irwb-112-a`, holds one commit (`489caeb`, at 00:24, 2 hours 40 minutes after launch): the ticket, diary step 1, a timing probe, and a design note. No source changed.

The design note is sound and close to DeepSeek's: the same eight maps, the same soundness table, the same finding that `imageLowering`'s version is constant and that it is safe because the cross transformation is never registered, and the same decision that the identity test should compare versions. It found three of the identity assertions, not five, and recorded a base measurement (pipeline 4,159.3 ms, `lowerToImage` 411.5 ms, `lowerImageChecked` 1,274.9 ms, medians of five rounds).

This report's reading of the two session files shows where the time went. The GLM session has 90 assistant turns across 180 minutes, and the gaps of more than a minute between consecutive messages add up to 170 minutes; its six longest gaps are 264 to 487 seconds. The DeepSeek session has 132 assistant turns in 26 minutes, and its gaps of more than a minute add up to 7 minutes. The difference is in the time between turns, not in their number: three hours of the GLM cell's turns covered reading and a design note, and 26 minutes of DeepSeek's covered the whole lane.

While the GLM cell was running, the user asked why things were taking long. The coordinator proposed merging DeepSeek's version and stopping GLM; the timeout settled it first (IRWB-108 diary, step 4). The comparison the two-cell lane was meant to give, a review between two implementations, did not happen: there was one.

### 7.3 The census found only public types

The guide had proposed a census and cleanup as a fixed last wave of every phase, because phase 2 passed its stop rule only through the coordinator's census (report 20, section 9.6). The coordinator ran phase 3's copy (`IRWB-108/scripts/06-census.mjs`, output `various/02-census.json` and `03-census-report.md`). The census resolves imports with the TypeScript checker and attributes each to its defining symbol, so aliases and barrel re-exports resolve to one row. It found 499 defining symbols in `src/framework` and `src/stdlib`, 373 of them framework rows.

Sixteen framework rows have no importer at all, and all sixteen are types:

| File | Types with no importer |
|---|---|
| `contracts/analysis-manager.ts` | `PartsReport`, `SeparableAnalysis`, `Separation` |
| `passes/bridge.ts` | `BridgeOptions` |
| `passes/define-pass.ts` | `Held` |
| `passes/transformation.ts` | `CrossSpec`, `EligibleContext`, `IRSide`, `Obligations`, `Requires`, `TransformationOptions` |
| `strategy/chain.ts` | `AttemptTerm`, `StepOptions`, `StepReport`, `StepTerm`, `Term` |

There was no value to delete. With `declaration: true`, `tsc` accepted unexporting 14 of the 16, since a declaration file may declare a type locally. The coordinator tried it and reverted all of them: most are the public vocabulary of exported functions. `TransformationOptions` is the type of `applyTransformation`'s options; `Term`, `StepOptions`, `StepReport` and `AttemptTerm` describe the chain a caller builds and reads; `Obligations`, `Requires` and `CrossSpec` are the spec types a domain writes a transformation in. A caller who cannot name them can still pass values of those shapes, but cannot write a signature that mentions them. The diary's reason: "Unexporting them would lower the count without narrowing the API." The measure counts exported names because they stand for the API's size; removing the `export` keyword from a type that every user of a function still sees in its signature would move the number and leave the API as it is. The measure would then no longer measure what it was chosen for, which is gaming it.

### 7.4 The coordinator's census mistake

The coordinator appended a run of *phase 2's* census script, `IRWB-099/scripts/06-census.mjs`, to the validation command. That script writes into IRWB-099's own `various/`, so the run overwrote phase 2's committed census report. It was restored with `git checkout` before anything was committed, and phase 3's census was run from its own copy (diary step 4). The lesson for the next phase's validation command is the one the census scripts already encode in their paths: a script copied into a ticket writes into that ticket, and the copy, not the original, is what a phase runs.

### 7.5 The timing line

The baselines script prints one informational line: the time of one `inline` application on `attention`, against a recorded 0.562 ms. After wave 1 it read 0.894 ms. A rise of that size would be the first sign of a runner that got slower, so the coordinator measured it instead of reading it, with phase 2's interleaved probe (`IRWB-099/scripts/07-inline-timing.mjs`: the same applications on a `p2-base` build and on the merged build, alternated, medians). The merged-over-base ratios were 0.933 and 1.003, which straddle 1: no overhead, and the 0.894 was machine load. The line read 0.743 ms in the DeepSeek cell's run and 0.62 ms at the wave 2 validation, with no source change in between, which agrees with the interleaved ratios.

### 7.6 Process notes from the diaries

- **The Codex sandbox.** `index.lock: Read-only file system` on `git add` and `Operation not permitted` from `tmux` in both Codex cells; `spawnSync … esbuild EPERM` in IRWB-110's `npm ci`. Each retried with escalation.
- **Path depth.** Two Pi cells wrote probes with one `..` too few: a ticket's `scripts/` is six directories below the repository root (`scripts`, the ticket, `28`, `11`, `2026`, `ttmp`).
- **A test that could not fail.** IRWB-112-B's first acceptance test applied a pass that changed nothing and so registered nothing (section 6.3).
- **Formatting.** The cells found five or six files unformatted at the base and left them alone.
- **The ticket date.** `docmgr`'s default path template would have put the 3C-2 tickets under `2026/11/29`; both cells used `--path-template` to put them under `2026/11/28`, as the brief asked.

## 8. The numbers

### 8.1 Names and lines, by wave and by lane

Names are the coordinator's validation runs and this report's count of the trees at the tags with the `c0-laws` rule; lines are this report's count of the trees (`git show` of every `.ts` file, then `wc -l`).

| | `p3-base` | after wave 1 (`p3w2-base`) | after wave 2, final (`p3-done`) |
|---|---:|---:|---:|
| exported names in `src/framework` | 377 | 378 | **378** |
| lines, framework + Typed + Tix | 42,109 | 42,175 | **42,142** |
| `src/framework` | 12,389 | 12,443 | 12,443 |
| `src/typed` | 24,396 | 24,396 | 24,363 |
| `src/tensor` | 5,324 | 5,336 | 5,336 |

| Lane | Cell | Names | Lines | Guide's estimate (names, lines) |
|---|---|---:|---:|---|
| 3C-1 | IRWB-109 Terra low | 0 | +3 | 0, +5 to +10 |
| 3E | IRWB-110 Sol medium | +1 | +51 | +1, +20 to +40 |
| 3D′ | IRWB-111 DeepSeek xhigh | 0 | +12 | 0, −10 to +20 (for all of 3D) |
| **wave 1** | | **+1** | **+66** | |
| 3C-2 | IRWB-112-B DeepSeek xhigh | 0 | −33 | 0, −40 to −30 |
| **wave 2** | | **0** | **−33** | |
| census | coordinator | 0 | 0 | −6 to −1, −30 to −5 |
| **phase 3** | | **+1** | **+33** | **−9 to +4 (full phase), −105 to +185** |

The per-lane changes sum to the wave totals, which is the disjoint-files rule seen in the numbers. Every lane landed inside or near its estimate; 3E ran 11 lines over, because its two match conditions and the refusal handling took more than the guide's sketch. The cleanup's estimate was the one that missed entirely: the guide expected one to six names from rows with no importer, and the rows the census found were all public types.

The net change in all of `src/` is +33 lines (`git diff p3-base p3-done -- src`: 15 files, +426 −393): the framework +54, Tix +12, Typed −33. Phase 3 added two framework concepts (`either` and the `establishes` declaration, and the registry's equality branch) and one Tix port, and deleted eight memo maps, a side table and a per-host memo. Its new concepts cost about what its deletions saved.

### 8.2 Tests

| Suite | `p3-base` | wave 1 | final | What changed |
|---|---:|---:|---:|---|
| typed | 271 | 272 | 273 | 3E +1 (`backend-chain`); 3C-2 +1 (`lowering`) |
| framework | 246 + 1 todo | 251 + 1 todo | 251 + 1 todo | 3C-1 +1 (`contracts`); 3E +4 (`c0-laws` 2, `c2-chain` 2) |
| workbench | 35 | 35 | 35 | |
| tensor (CPU) | 106 | 109 | 109 | 3D′ +3 (`cuda-host.test.mjs`) |
| stdlib | 93 | 93 | 93 | |
| labs | 73 | 73 | 73 | |
| **six CPU suites** | **824** | **833** | **834** | |

The `p3-base` column is phase 2's final validation (report 20, section 10.3), which `p3-base` does not change on the CPU side, and agrees with the scorer's rows; the other columns are the coordinator's validation runs (`various/01-validate-wave1.txt`, `02-validate-wave2.txt`). The `todo` is the round's surface target, at most 269 names.

### 8.3 The GPU suites

The cells were told not to run the GPU tests. The coordinator ran all eight GPU files on the GB10 at both validations, and all 31 tests passed both times: `cuda` 11, `fusion` 5, `fma` 3, `schedule` 3, `split-k` 4, `terms` 3, `gate-choice` 1, `run-checked` 1. `split-k` has four tests, one more than in phase 2, from the `checkLowering` fix that preceded the phase. `terms-gpu` is the GPU file 3D′ changed (it now passes `kernels`), and it passed at the wave 1 validation.

### 8.4 The baselines

Every cell's baselines printed `no differences`, and so did the merged branch at both validations. The baselines record no evidence and no cache state, so they say nothing about 3E's certificate strengths or about 3D′'s per-host keys; the tests of sections 4 and 5 do. What they do say is that the construction per call of 3C-2 builds the same definitions the memos returned, since a different construction would have moved an image or the census of edit records.

## 9. The stop rule, and the round's target

### 9.1 The rule, applied

The round's design (section 8) says: "The round's measure is deletion. If after phase 2 the two numbers of 7.1 have not gone down, stop and review before phases 3 and 5." Phase 2 passed it narrowly, and only through its cleanup. The phase 3 guide recommended applying the same rule at the end of phase 3, after the census. At `p3-done` both numbers are above `p3-base`: names by one (377 → 378), lines by 33 (42,109 → 42,142). The coordinator's conclusion (diary step 4): "both numbers did not go down, so stop and review before phase 5."

The review is not about phase 3's lanes. Each did what its brief asked, inside its estimate, and the phase removed real duplication and fixed a real bug. It is about the round's target.

### 9.2 What phase 5 must deliver

The round's surface target is a `todo` test in `c0-laws.test.mjs`: "the framework surface is a third smaller than at the round start (404 names by probe 01)", `exportedNames() <= 269`. The count's history:

| Point | Exported names | Source |
|---|---:|---|
| round start (probe 01) | 404 | the `todo` test's title |
| after the cleanup | 384 | report 20 |
| after phase 2 | 377 | report 20 |
| after phase 3 | 378 | this report |
| target | ≤ 269 | `c0-laws.test.mjs` |

Phase 5 must remove 109 names, 29% of the framework's exported surface, in one phase, after phases that each moved the count by a few names. The design's phase 5 lanes are where the names can fall: **5A**, the earlier spelling (`PassSpec`, `PassLike`, `asTransformation`, `definePass`, `applyPass`, `applyNativePassSync`, `gatedBy`, with about 107 test mentions rewritten); **5B**, the bridge and the domain registries, with `applyTransformation*` and `execute*` becoming `run` and `runSync`; **5C**, the unused surface moved to `src/labs/` or deleted (effects, objectives, the transaction body path, unused node kinds, the dataflow shims, duplicate names); **5D**, `CheckResult`, `Assurance`, `assuranceOf` and the compatibility views of phase 1. Phase 3 added one item: the five paired v6 contracts, whose deletion is an obligation-model change (section 1.7).

### 9.3 Why a census-based estimate comes first

The phase guides have estimated names and lines from cited line ranges and word matches, and the estimates have not predicted the outcome where it mattered. Phase 2's guide estimated −4 to −2 names and −600 to −400 lines; the phase delivered −7 names, only because of a cleanup nobody had estimated, and −114 lines. Phase 3's guide estimated −9 to +4 names with a cleanup expected to find one to six; the cleanup found none. A phase 5 that needs −109 cannot be planned on that method: the cells would be committed before anyone knew whether the lanes together can reach the target.

The census is the one count that resolves usage with the type checker rather than by text. Its report at `p3-done` already gives the shape a phase 5 estimate would start from. Of the 373 framework rows, this report's tabulation of `various/03-census-report.md` gives:

| Census category of a framework symbol | Rows |
|---|---:|
| no users outside `src/framework` (used only inside it, or not at all) | 153 |
| used only by `src/labs` | 37 |
| used only by tests | 35 |
| used by labs, the conformance examples and tests, by no domain | 24 |
| used by at least one of `src/typed`, `src/tensor`, `src/workbench` or `tools` | 124 |

These are not candidates as they stand. A name used inside the framework must stay exported while another framework file imports it, unless a module merge removes the boundary; a labs-only name moves with 5C only if its implementation moves too; a tests-only name goes only if its tests are rewritten. An estimate must therefore attribute each row to the phase 5 lane that removes its last importer, and count what each lane adds back (phase 2's 2A and phase 3's 3E both added names while deleting machinery). That is what the coordinator's last sentence of the phase asks for: "Phase 5 needs a census-based estimate before cells are committed."

## 10. What was measured

| Quantity | Value | Source |
|---|---|---|
| Guide | 28 findings, 8 blocking, 5 probes, 15,637 words, written against `2a3c25d` | `IRWB-108/design-doc/01-*.md` |
| Probe 02, warm E1 at `2a3c25d`, one arm, seed 7 | chess 29/40/50: 60.0, 68.5, 80.1 ms; Candela 429.2 ms; 40 subject runs and 1,120 replays per edit on chess 29 | `scripts/02-e1-one-arm.out.txt`, guide section 2.9 |
| Probe 03 | cases, baseline outcomes, `Scheduled`, Tix samples all rejected by `immutable`; getter record breaks `canonical` and `immutable`; elimination `holds/declared`, symbolic `holds/sampled` | `scripts/03-open-items.out.txt` |
| Probe 01, memo hit/miss (ms) | `meaningKept` 1.03/1.43; `optimizationContract` 0.90/0.92; `imageAgrees` 1.70/1.90; `loweringContract` 1.70/1.76; `selectionContract` 1.74/1.99; `imageLowering` 1.80/1.84 | guide section 2.5 |
| Guide's phase estimate | names −9 to +4; lines −105 to +185 | guide section 12 |
| 3C-1 | names 0; lines +3; 31 targeted tests; five CPU suites green | `IRWB-109/reference/02-final-report.md` |
| 3E | names +1; lines +51; elimination `holds/sampled`, symbolic `holds/proved`; 756 CPU tests in five suites | `IRWB-110/analysis/01-lane-3e-verification-report.md` |
| 3D′ | names 0; lines +12; three new CPU tests, which fail on the old key (`pass 0 fail 3`); versions 2 → 3 and 4 → 5 | `IRWB-111/reference/02-report.md` |
| 3C-2 | names 0; lines −33; eight maps; four test files changed; construction 0.6–1.9 ms; repeat registration 0.014 ms | `IRWB-112-B/reference/02-report.md`, `scripts/02`, `03`, `05` |
| GLM cell | exit 124 after three hours; one commit at 2 h 40 min (design note, no source); 90 assistant turns, 170 minutes in gaps over one minute | `IRWB-039/various/kit/p3-c2-g-h/`, branch `p3-c2-g-h/irwb-112-a`; this report's reading of the session file |
| DeepSeek 3C-2 cell | 26 minutes; 132 assistant turns, 7 minutes in gaps over one minute | `IRWB-039/various/kit/p3-c2-ds-x/`; this report's reading |
| Census at `p3-done` | 499 defining symbols, 373 framework rows; 16 with no importer, all types; 14 unexportable by `tsc`, all kept | `IRWB-108/various/03-census-report.md`, diary step 4 |
| Exported names | 377 → 378 → 378 | validation outputs; this report's count of the trees |
| Lines | 42,109 → 42,175 → 42,142 | this report's count of the trees; cells' reports |
| Tests, six CPU suites | 824 → 833 → 834 | validation outputs; scorer rows |
| GPU suites | 8 files, 31 tests, 0 failures, at both validations | `various/01`, `02-validate-*.txt` |
| Timing line | 0.562 → 0.894 (wave 1), 0.743 (3C-2 cell), 0.62 ms (wave 2); interleaved merged/base 0.933, 1.003 | validation outputs; IRWB-112-B report; diary step 3 |
| Scores | four rows `p3-…`, each: build and tsc ok, 0 `todo` left, 0 assertion lines removed, 0 baseline differences, 0 oracle files touched | `IRWB-039/various/results/lanes-scores.jsonl` |
| Commits | 16 from `p3-base` to `p3-done` | `git log p3-base..p3-done` |

Three rows are this report's own readings rather than recorded artifacts: the line and name counts of the trees at the tags, the pacing of the two 3C-2 session files, and the census categories of section 9.3. Each read git trees or files in the repository only; the scripts are outside the repository and not part of the record.

## 11. Open questions

- **Where does a check's environment belong?** 3D′ put the GPU host in an input port because a v6 contract has no other channel, and the host now appears in every execution record as if it were an input of the lowering. A check context, an environment record beside the ports that enters the verdict key, would serve the CUDA host and Typed's image runner. Whether it belongs in the framework before phase 5 deletes the v6 surface, or in whatever replaces it, is the prior question.
- **Should a definition's version be checked against its captures?** 3C-1's rule is sound only when versions name captures, and two factories do not (`createCudaLowering`, and `imageLowering`, which is safe only because cross transformations are never registered). The rule is now a promise by the author, the same kind of promise the design objects to in `baselineKey`. A debug mode that builds a definition twice and compares behaviour on a probe input would test it; nothing does today.
- **Is `either`'s failure precedence right for sampled checks over different cases?** Two sampled checks of one claim on different case sets can disagree without either being wrong in the sense the precedence assumes. The precondition `firstDecided` documents for its own monotonicity (two checks of equal strength never decide differently) is the same issue.
- **What should the stop review decide?** The options in the record are: plan phase 5 against a census-based estimate and accept the target if the estimate reaches it; change the target; or change the measure to the public surface, which the guide listed as option (iv) for S2 and called "the coordinator's call, not a lane's". The census's sixteen public types are the reason the last option is not a free one.
- **When does the query phase come back?** The deferred lanes (3R, 3B, 3D's queries) wait for a client that needs honest caches. Candela specialization is the named one; until it arrives, `REUSE` with J2's keys is a hand-written cache whose cost is already small.

## Related notes

- [[PROJECT REPORT - IR Workbench - Consolidation Phase 2 - The Chain on the Runner, Certificates, and Both Domains on One Composition - A Technical Deep Dive]] (report 20: the chain, certificates, the elimination gap that 3E closed, and phase 2's census and stop rule)
- [[PROJECT REPORT - IR Workbench - Consolidation Cleanup - Shrinking the Framework Before Phases 2-4 - A Technical Deep Dive]] (report 19: the cleanup, the census method, and K2)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 1 - Evidence in the Framework, Typed and Tix Adopt It, and Three Library Moves - A Technical Deep Dive]] (report 18: `Evidence`, `all`, `firstDecided`, and 3A)
- [[PROJECT REPORT - IR Workbench - Consolidation Phase 0 - A Composable Core, Its Laws, the File-Structure Track and a Spike on Two Chains - A Technical Deep Dive]] (report 17: the round's design and its law tests)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):

- **IRWB-108** (`ttmp/2026/11/29/IRWB-108--*/`): the intern guide (`design-doc/01-phase-3-intern-guide-caches-as-queries-on-the-runtime.md`) and its five probes (`scripts/01` to `05-*.mjs`, each with its `.out.txt`); the coordinator's diary (`reference/01-diary.md`, steps 1–4); the census (`scripts/06-census.mjs`, `various/02-census.json`, `03-census-report.md`); the validations (`various/01-validate-wave1.txt`, `02-validate-wave2.txt`);
- **the round's design:** `ttmp/2026/11/28/IRWB-079--*/design-doc/01-design-consolidating-around-a-core-composable-framework.md`, sections 4.2, 7.2, 8 and 12;
- **the merged cells** (all `ttmp/2026/11/28/`), each with a design note, a diary and a report: IRWB-109 (`reference/02-final-report.md`), IRWB-110 (report in `analysis/01-lane-3e-verification-report.md`), IRWB-111 (`reference/01-work-diary.md`, `02-report.md`, probe `scripts/01-probe-string-port.mjs`), IRWB-112-B (`reference/02-report.md`, probes `scripts/01` to `05`);
- **the unmerged cell:** IRWB-112-A on `p3-c2-g-h/irwb-112-a` (one commit, `489caeb`), its log and session in `ttmp/2026/11/27/IRWB-039--*/various/kit/p3-c2-g-h/`;
- **the scores and launchers:** `ttmp/2026/11/27/IRWB-039--*/various/results/lanes-scores.jsonl`, the four rows whose cell starts with `p3-`; the briefs `IRWB-039/scripts/34-write-briefs-p3w1.py` and `36-write-briefs-p3w2.py`, the launchers `35-launch-p3w1.sh` and `37-launch-p3w2.sh`;
- **the code:** `src/framework/contracts/registry.ts` (the equality branch), `src/framework/contracts/differential.ts` (the conditional digest), `src/framework/contracts/definitions.ts` (`describeDefinition`), `src/framework/check/evidence.ts` (`either`), `src/framework/strategy/chain.ts` (`SpanningCheck`, the match in `finish`), `src/typed/backend/chain.ts` (`establishes`), `src/tensor/cuda-contract.ts` (`CudaHost`, `subjectKey`, `decide`, `bind`), `src/tensor/cuda-runtime.ts` (`runCudaBatch`), `src/tensor/cuda-source.ts`, `src/tensor/index.ts` (`runCudaUnit`), and the Typed memo sites in `typed/evaluate.ts`, `passes.ts`, `cases-strong.ts`, `backend/run.ts`, `backend/steps.ts`, `backend/compile.ts`; the tests `tests/framework/c0-laws.test.mjs`, `c2-chain.test.mjs`, `contracts.test.mjs`, `tests/typed/backend-chain.test.mjs`, `lowering.test.mjs`, `meaning-memo.test.mjs`, `evaluate-analyses.test.mjs`, `backend.test.mjs`, `tests/tensor/cuda-host.test.mjs`, `plans.test.mjs`, `fusion.test.mjs`.
