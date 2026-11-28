---
title: "Round 5: incremental checking, a checked backend, equality saturation and a derived error bound"
aliases:
  - IR Workbench, report 15
  - IR Workbench round 5 (IRWB-068 to IRWB-073)
tags: [project, compiler, ir, translation-validation, equality-saturation, floating-point, agents]
type: project
status: active
created: 2026-11-28
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-068
tickets: [IRWB-068, IRWB-069, IRWB-070, IRWB-071-A, IRWB-071-B, IRWB-072-A, IRWB-072-B, IRWB-073-A, IRWB-073-B]
branch: research/r5
base_revision: 700e686
source_revision: eccb7c9
---

# Round 5: incremental checking, a checked backend, equality saturation and a derived error bound

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate. The framework publishes the candidate only after it has checked that the candidate means what its input meant, and it records how each entity of the input became entities of the output. Two compilers run on the framework and serve as its test cases: **Typed**, a small scalar language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]], ended with v7 merged as pull request #1, two decisions left to the user, and a list of research directions. The user approved both decisions and asked for a research round with Claude Opus and Claude Fable as the implementers. This report covers that round, ticket IRWB-068, as merged on the branch `research/r5` (head `eccb7c9`, 55 commits after the v7 head `700e686`). It explains each of the five lanes:
- **F44**, incremental analyses on the checking path;
- **F43**, the checked lowering on the default paths;
- **R-A**, the RV32 backend as checked machine-IR steps;
- **R-B**, equality saturation over value trees;
- **R-C**, a tolerance derived from the computation instead of a fixed one.

For each lane it gives the question, the theory, the merged design and, for the research lanes, the design that was not merged, with measurements and their sources.

> [!summary]
> - **Three lanes came back with negative or surprising answers, and said so.** F44's brief expected incremental analyses to make checking an edit several times cheaper; the analyses got 8 to 146 times cheaper, but an edit's checking cost stayed at 0.92 to 1.02 of the base, because the meaning check digests every case of the program on every check. R-B's e-graph gained nothing with the existing rules, since saturating directed rules reaches the fixpoint that greedy rewriting already reaches. R-C found that a loose fixed tolerance hides small numerical bugs, not gross ones, and that the structural bugs it does hide are a missing input stream, not a tolerance problem.
> - **The backend now has a proof per function for allocation.** A Rideau–Leroy equation validator checks register allocation, spilling and coalescing without running a case. It rejected all ten planted bugs at the step that made them, including a value left in a caller-saved register across a call, which today's sampled image check passes on all 120 of its cases. It accepted no allocation mutant that a run refutes, out of 961.
> - **A derived error bound replaces a guessed one, behind an option.** A first-order bound carried beside the f64 reference (Higham's order-free bound for sums) halves the miss rate of Tix's meaning gate, from 22.1% to 10.4% of 867 live mutants. It misses no mutant whose real effect exceeds the bound, and it rejected no legal form in 24,130 evaluations. The default stays `fixed` until the coordinator decides.
> - **Fable won all three research lanes on review, but the comparison is closer than that.** In R-A and R-C the Opus cell reached the same theory and the same headline numbers, and in R-C the two cells disagree on what counts as an equivalent mutant; that disagreement is the round's most useful finding about the gate. Two process faults recurred: broad `pkill -f` patterns (four cells, two of each model), and design notes written after the first working code (two Fable cells).

## 1. Where round 5 started

### 1.1 The state after v7

At the end of v7 every change in both compilers ran through one runner, synchronously or asynchronously, with a lifecycle of `eligible → prepare → obligations → derivation → correspondence → publication`. Both lowerings, Typed → RV32 and Tix → CUDA, were cross-IR transformations with their own `ensures` checks. Three gaps remained open, and the v7 report named them.

- **F44, the core runtime.** v7's E1 benchmark had measured the salsa-style query runtime, keyed by function part, checking an edit in 138, 201 and 223 ms on a controlled chess program of 29, 40 and 50 functions, against 390, 493 and 817 ms for today's manager; on Candela, 684 ms against 18,454 ms. The runtime had nevertheless been moved to `src/labs/`, and the user was asked whether to bring it back.
- **F43, the checked lowering.** `lowerImageChecked` and `tensor.lower-cuda` with its GPU check existed, but no default path called them. The compiler's own output was checked only in tests.
- **The backend as one opaque step.** A planted spill-reload bug was caught by sampling the final image, which says the image is wrong but not which step made it wrong.

Three research items were also ready: an e-graph over Typed's value trees (BACKLOG A1), the tensor track's tolerance calibration (T4, with F15's request for a derived bound), and the backend split above.

### 1.2 The plan

The coordinator cut a new integration branch, `research/r5`, at `700e686`, so that pull request #1 stays exactly v7. Ticket IRWB-068 holds the plan, an intern guide and the coordinator's diary. Reviewing the guide produced six scope fixes before launch. One corrected BACKLOG A1, which had called the existing rules' evidence "sampled": of the 70 rules, 16 are proved, 6 are exhaustive, 8 rest on a reduced-width check plus an argument, and 40 hold by construction (IRWB-068 diary, step 2).

| Lane | Ticket | Work | Cells |
|---|---|---|---|
| F44 | IRWB-069 | the runtime back in `core`; analyses keyed by function part on the real checking path | Fable |
| F43 | IRWB-070 | the checked lowering on default paths | Opus |
| R-A | IRWB-071-A, -B | the backend as checked machine-IR steps | Opus (A), Fable (B) |
| R-B | IRWB-072-A, -B | an e-graph over value trees with verified rules, as a new pipeline | Opus (A), Fable (B) |
| R-C | IRWB-073-A, -B | tolerance calibration with mutants; a derived bound or "inconclusive" | Opus (A), Fable (B) |

Research lanes got two cells because a second design is evidence about the first; the follow-ups got one each. The standing rule from IRWB-001 held throughout: O2, `speed` and the default backend options stay frozen, new behaviour goes into new pipelines or behind options, and the recorded baselines are the oracle.

All eight cells scored clean on their commits, with zero baseline differences and nothing touched in the coordinator's ticket. The coordinator chose one cell per research lane by review and cherry-picked five cells onto `research/r5` without conflicts. On the merged branch the suites pass (typed 233, framework 221, workbench 31, stdlib 67, labs 67, tensor CPU 72), the baselines print `no differences`, the site builds, and the GPU suite passes 24 of 24 (IRWB-068 diary, step 3).

## 2. F44: incremental analyses, and the premise that was wrong

### 2.1 The theory

Demand-driven incremental computation (Adapton, Hammer et al., PLDI 2014; the salsa library) records, for each derived value, which inputs and which other derived values it read. When an input changes, a request recomputes only the values whose dependencies changed. *Early cutoff* stops the recomputation from spreading: if a recomputed value is equal to the one recorded before, everything that depends only on it is still valid.

A compiler's analyses fit this shape when an analysis of a program is assembled from analyses of its parts. Liveness of a function depends on that function's code, not on another function's. An edit to one function then changes one part's fingerprint. The part's analysis is recomputed, the others are cache hits, and the combining step runs again only if the recomputed part's result differs.

### 2.2 What was built

The Fable cell (IRWB-069) moved the runtime back from `src/labs/` to `src/framework/core/` and gave it a synchronous path: one generator over `core/steps.ts`, driven by `driveAsync` or `driveSync`, with one definition of cache validation for both.

The framework addition is one declaration in the analysis manager:

```ts
// an analysis of a subject assembled from analyses of its parts
separable(definition, { partition, part, combine })
```

The manager answers a separable analysis with one runtime query per part, which reads the part's fingerprint as a tracked input, and one combining query that requires the part queries. Typed declares `functionsPartition`, which names each function with a content hash (`partHash`), and all six of its analyses are separable: `cfg`, `dominators` and `loops` through one `fact` function each, and liveness, reaching definitions and ranges through a per-region solve (`solveRegion`) that the framework's dataflow module now exports. Nothing in `src/typed/` duplicates a framework concept; the partition is the domain's naming of its parts, and the queries, keys and cutoff are the framework's. The framework test also exercises a second partition, by call closure, in which an edit to a callee recomputes the callee and its callers and not an unrelated function (`tests/framework/separable-analysis.test.mjs`).

### 2.3 What was measured

The cell ran v7's E1 edit stream (swap the operands of one i32 addition) on both builds in one process, alternating, on a quiet machine. The facts of all six analyses and every verdict were equal between the arms on all 42 edits. E1 is the three cheap analyses plus the meaning check; the cell also reported the three dataflow analyses, which a pass needing liveness or ranges pays for.

| Program | Functions | E1 wall ms, base → new | Dataflow CPU ms, base → new | All six + meaning, new / base |
|---|---|---|---|---|
| chess-controlled | 29 | 166.9 → 161.7 | 194.8 → 24.9 | 0.541 |
| chess-controlled | 40 | 205.8 → 199.4 | 217.9 → 21.0 | 0.543 |
| chess-controlled | 50 | 317.1 → 290.8 | 319.9 → 23.7 | 0.533 |
| chess-search, intact | 50 | 374.1 → 350.8 | 348.9 → 10.1 | 0.514 |
| Candela | 332 | 12,586.8 → 12,861.0 | 8,992.6 → 61.4 | 0.775 |

Source: IRWB-069 report, "E1 on the real path" (`scripts/06-e1-real-path.mjs`, `various/14-…jsonl`, `various/15-…jsonl`).

After one edit, the dataflow analyses cost about the same at every program size in the new build (25, 21 and 24 ms at 29, 40 and 50 functions), which is 8, 10 and 13 times less than the base. On intact chess-search the factor is 35, and on Candela 146. A pass that needs every analysis plus the meaning check pays 0.51 to 0.54 of the base on chess and 0.78 on Candela. The corpus compile time did not change: the 49 projects other than chess-search took a median of 19.20 s of CPU in the base and 19.17 s in the new build, and chess-search alone 38.13 against 38.22 s, both well inside the base's own run-to-run spread. Analyses are about 10% of one compile, and each one's first request computes every function, so per-part reuse pays only when one manager checks many revisions of a program: an edit stream, or a search over pass orders.

### 2.4 Why E1 did not move

E1's wall time stayed at 0.92 to 1.02 of the base. The meaning check is 89 to 99% of E1's CPU in both builds, and it grows with the program in both.

The cell profiled it on 12 edits of chess-search: digesting cases (`caseDigest`'s encoding, hex conversion and SHA-256) was 56% of the meaning check, and the evaluator running the edited function's 40 cases 19%. The cause is in `src/framework/contracts/differential.ts`. On every check with a baseline key, `prepare` calls `spec.cases(...)` for the whole program (40 cases per function, each with its memory image) and digests all of them, to confirm that the key still gives the same cases. Outcomes are memoized per closure key since IRWB-004, so only the edited closure is evaluated again. The digest is what scales: 13,280 cases on Candela, 18 to 22 s of CPU per edit.

That also explains the v7 number the brief had quoted. IRWB-066's prototype arm called `meaningKept({ roots: [fn] })` for the one invalidated root, so `prepare` digested 40 cases instead of the whole program's. Run unchanged against the final build, IRWB-066's own script still shows the gap: 212.9, 226.1 and 398.3 ms per edit on the default path against 69.3, 102.6 and 111.2 ms for the prototype at 29, 40 and 50 functions (IRWB-069 report, `scripts/01-e1-irwb066-original.mjs`, `various/16-…jsonl`).

So the brief rested on a wrong premise, and the coordinator's diary records it as the coordinator's own error: the advantage the user approved came mostly from asking the meaning check about one root, not from part-keyed analysis queries. The factor is still available, in a part of the code the lane was not allowed to change. The cell named two routes: digest the cases once per baseline key and inputs, or make `meaningKept` a separable check over a partition by call closure, so that an unaffected root is a recorded cache hit and is not prepared at all. Both became BACKLOG F45 and round 6's lane J2.

The cell also found that the gated Candela 100-case check (`IRWB_CANDELA=1`) throws `RangeError: Invalid string length` in `caseDigest`. It reproduced the failure at the base commit (`scripts/21-candela-100-case-check.mjs`), so it predates F44; it had stayed hidden because the test is skipped by default. That is BACKLOG F46.

### 2.5 What it costs

A request that can reuse nothing costs 0.1 to 0.2 ms more than the whole-program run it replaces, mostly because a result is now hashed about five times instead of once; a cache hit costs about 40 µs per part (IRWB-069 report, "Fixed costs"). Two changes went beyond the brief's file list, and the report names both: a layering test, and the `solveRegion` refactor of the framework's dataflow module.

## 3. F43: the checked lowering on the default paths

The Opus cell (IRWB-070) switched every default caller of an unchecked lowering to the checked one, or left it pending with a stated reason. The check is the lowering's own `ensures`, run by the one runner. Nothing checks images by a second route any more; `tools/reference-check.mjs` lost its own.

| Path | Now | Why |
|---|---|---|
| workbench images (`WbProgram.compile`) | checked, once per cached image, one host turn after the image is made | `compile` stays synchronous; the check runs off the caller's turn |
| `tools/reference-check.mjs --o2` | checked, 100 cases per function | its totals are now the lowering's evidence |
| `tools/candela-render.mjs --engine image` | checked before rendering; `--unchecked` renders the pending image | a command-line render pays the minute once |
| `runTixCuda` | checked on the GPU before it runs; a rejection throws | one lowering, one check, one run |
| Candela's project and its image engine in the workbench | pending, with a reason | 69 s on the thread that renders |
| `cudaSource`, `lowerTixCuda`, Typed's research tools | pending, unchanged | baselines and CPU tests read the text; other lanes own nearby files |

On the corpus all 150 checked lowerings (50 projects under r0, O2 and `speed`) were accepted and produced `lowerToImage`'s image. The median added cost is about 3 ms and the median ratio 1.7×. Two projects add more than 100 ms: sha-chacha (143 to 185 ms) and chess-search (1.0 s at r0, 0.73 s at O2, 3.9 s at `speed`). Candela takes 8.1 s to lower unchecked, 17.1 s checked at 3 cases per function and 69.4 s at 40 cases. Those 13,280 cases gave 13,258 agreements, 22 inconclusive results and no disagreement. A first checked GPU run of a Tix unit costs about 6 to 7 s against about 3 s unchecked; repeats add 0.1 to 0.5 s (IRWB-070 report, section 1).

`reference-check --o2` now checks all 135 functions of the image instead of the 83 entry functions: 13,486 cases against 8,286, all decided cases agreeing.

A planted wrong image is caught on every switched path (`tests/workbench/checked-lowering.test.mjs`, and `tests/tensor/run-checked-gpu.test.mjs` on the GB10). Building those tests turned up a finding that belongs with R-C's. A dropped spill reload in lz-roundtrip, regex-nfa or sha-chacha is *not* caught through `candela-render`, while the same plant in lz-roundtrip is caught by `reference-check`. The render tool checks with `candelaInputs`, which give every buffer parameter 512 floats in [0, 4]: right for Candela, meaningless for those programs, whose cases then never reach the reload or trap alike. A sampled check is only as good as its input specification. The cell's test for that path therefore uses a program with scalar parameters.

The cell named what it built inside the domain: a revision comparison in the workbench, needed because `lowerImageChecked`, unlike `checkCudaLowering`, cannot check a supplied image. It proposed that option and did not build it, since `src/typed/backend/` belonged to R-A.

## 4. R-A: the backend as checked machine-IR steps

### 4.1 The question and the theory

The question: can each backend step be a checked transformation on a machine IR, with a small validator grounded in standard theory, so that a planted bug is rejected by the step that made it and traced to its source statement, at a cost that allows running it?

The theory is *translation validation* (Pnueli, Siegel and Singerman, 1998; Necula, 2000). Instead of proving the compiler correct once, a validator checks each run: given an input and an output, it decides that this output is a correct translation of this input. The validator can be much smaller than the step, and it does not trust the step.

For register allocation the standard validator is Rideau and Leroy's (CC 2010, "Validating register allocation and spilling"), used in CompCert. It reads two programs with the same control flow: the code before allocation, over virtual registers, and the code after, over physical registers and stack slots. It computes, backwards, sets of *equations* `v = l`, each meaning "virtual register `v` and location `l` must hold the same value here". Each instruction transforms the set:
- an instruction that uses `v` where the output uses `l` requires `v = l` before it;
- an instruction that defines `v` into `l` discharges the equation and kills every equation on `l` for another register;
- a move `l₁ ← l₂` substitutes `l₂` for `l₁`;
- a call kills every equation on a caller-saved location.

The facts are the least fixpoint of this backward dataflow: at each point, the smallest set of equations that the code after it requires. A conflict, such as a location killed while an equation on it is still needed, is an allocation error. Spill code is just more moves between registers and stack slots. Coalescing, which deletes copies by merging registers, is the same check with virtual registers as locations.

### 4.2 The design that was merged

The Fable cell (IRWB-071-B) split the backend into four cross-IR transformations over a new IR, `rv32.mach`, which holds one function's machine instructions at three stages: selected (virtual registers), coalesced, and physical.

```mermaid
flowchart LR
  B[typed.blocks] -->|rv32.select<br/>ensures rv32.mach-agrees<br/>sampled| S[rv32.mach<br/>selected]
  S -->|rv32.coalesce*<br/>ensures rv32.equations<br/>exact| C[rv32.mach<br/>coalesced]
  C -->|rv32.allocate<br/>ensures rv32.equations<br/>exact| P[rv32.mach<br/>physical]
  P -->|rv32.encode<br/>ensures rv32.decodes<br/>exact| I[rv32.image]
  style I fill:#e8f0ff
```

The coalescing step runs only when a function's variant chose coalescing. Each step calls the existing backend code, so the image stays byte-identical with `compileImage`'s, and the existing entry points keep their signatures.

- **`rv32.equations`** checks that the two control-flow graphs agree, then runs the backward dataflow of equations on `stdlib/flow/solve` with the set lattice, under five rules: main instruction, move, call, `ret` boundary and trap. From the producer it takes only `origin`, which aligns output with input instructions, as an untrusted witness. Each equation remembers the instruction that first demanded it, so a rejection names the instruction that breaks the equation and the one that needed it.
- **`rv32.decodes`** reads every word of the image with the existing disassembler and requires the instruction the physical code predicts: `decode(encode(x)) = x`, exhaustive over the image.
- **`rv32.mach-agrees`** checks selection by running a machine-IR interpreter (`mach-interp.ts`) on the selected code against the evaluator. A read of an undefined value is a fault. On allocated code the interpreter is step for step the emulator: 1,349 cases agree exactly and 1 hits a limit.
- **Two arrangements.** `lowerImageStepped` applies the four steps through the runner and publishes each stage; a rejection names the step, the check, the blamed instructions and the statements they trace to. `lowerImageValidated` runs the same step functions inside one transformation, with `rv32.equations` and `rv32.decodes`, then today's `rv32.image-agrees`. It finds a selection bug by elimination: allocation is proved and encoding checked word by word, so an image that still disagrees with the evaluator was selected wrongly, and the interpreter then locates the statement.

The change is large for a research lane: 2,270 lines in four new files (`steps.ts` 1,130, `equations.ts` 500, `mach-interp.ts` 430, `mach.ts` 215), 670 lines of tests and plants, and about 200 lines changed in five existing backend files.

### 4.3 A worked example: the call-clobber plant

The plant that shows what a proof adds is in regalloc-lab's function `accum`. The plant changes the allocator so that a value that lives across a call is put in a caller-saved register, `t4`. The calling convention lets the callee overwrite `t4`, so the program is wrong whenever the callee happens to use that register.

Read backwards, the validator's reasoning is short:

```
add  t0, t4, t0     needs v0 in t4              equations: { v0 = t4, ... }
call step           kills caller-saved t4       v0 = t4 cannot survive the call
...                 v0 was defined before the call, and is needed after it
→ reject: "`call step` the call may destroy t4, which still holds v0
           (needed by `add t0, t4, t0`)"     traced to s:accum.14
```

The check runs no case. It rejects the allocation because the equation `v0 = t4` must hold after the call, and the call rule removes every equation on a caller-saved location.

Today's check, `rv32.image-agrees`, runs the image on the emulator against the evaluator, 40 cases per function, and on this image all 120 cases agree: `step` does not write `t4`, so the value survives by accident on every input. No input can reveal the bug while `step` is the callee; the check would start failing only after someone changed `step`. Of the ten plants this is the one today's check misses (IRWB-071-B report, "Planted bugs").

The Opus cell planted the same class of bug in another program (`calls`), where the callee does write the register; the end-to-end check catches it on 39 of 120 cases. Whether sampling sees this bug depends on the callee.

### 4.4 What was measured

**Images.** On 150 compilations under default options and 150 under `{chains, coalesce, homes}` (405 functions each time), the stepped image equals `compileImage`'s and both validators accept. Through the runner, 100 lowerings gave the same image revision and a composed correspondence relating the same entity pairs as `imageCorrespondence`; relation names differ, so equality is on pairs.

**Plants.** Ten of ten plants (two in selection, one in coalescing, five in allocation, two in encoding) were rejected by the step that made them, never by a later one. Allocation and encoding rejections name single instructions; selection rejections name a statement, the finest unit the evaluator has values for.

**Random allocation mutants.** A seeded generator made three mutants of each kind per corpus function, judged by the validator and by the emulator on the encoded mutant:

| Kind | Mutants | Both reject | Validator only | Both accept | Validator accepts, a run refutes |
|---|---|---|---|---|---|
| reassign one virtual register | 403 | 81 | 38 | 284 | **0** |
| drop one reload, store, save or restore | 153 | 111 | 38 | 4 | **0** |
| replace one operand | 405 | 309 | 88 | 8 | **0** |

At 400 cases per function the last column stays at 0. The 284 accepted reassignments are other valid allocations. The 164 mutants that the validator rejects and the runs do not refute mix bugs on unreached inputs, different computations with the same result, and possibly incompleteness; the two read by hand were real bugs (`chessDense`, a shift of the wrong register that differs only for negative arguments; `chessAttacked`, a register overwritten on a path the cases do not take).

**Forced merges.** Each of the 59 copies the coalescer kept was merged anyway. The validator rejected 48 that a run refutes and 8 that 400 runs do not; it accepted 3, none refuted. One of the 8 merges an insertion sort's inner index into its outer one (`heat-lab/sort`): the outer loop resumes where the inner one stopped, and the array still ends sorted, a different computation with the same result. The 3 accepted merges are ones the coalescer's conservative interference graph refused.

**Cost** at r0 (50 projects, 135 functions, 7,541 instructions; sum of per-project medians over three interleaved rounds on a loaded machine):

| Arm | × `compileImage` |
|---|---|
| liveness and ranges (`facts`) | 5.48 |
| `compileImage`, facts given (445 ms) | 1.00 |
| select / allocate / encode | 0.47 / 0.59 / 0.17 |
| `rv32.mach-agrees` by hand | 13.50 |
| `rv32.equations` | 0.53 |
| `rv32.decodes` | 0.12 |
| `lowerToImage`, unchecked | 6.90 |
| `lowerImageChecked`, today's checked lowering | 22.41 |
| `lowerImageStepped`, no checks | 20.58 |
| `lowerImageStepped`, every check | 36.79 |
| `lowerImageValidated`, static validators only | 13.34 |
| `lowerImageValidated` | 24.97 |

Source: IRWB-071-B report, "Cost" (`scripts/05-cost.mjs`, `various/05-cost-r0.txt`).

Against the bare `allocate` and `finish`, the equations cost 1.22 times in sum and 1.53 at the median function, falling from 1.56 below 50 items to 1.10 above 200: fixed setup, not growth. The two static validators together cost 0.65 of one `compileImage`. Publishing the stages, not validating them, is what makes `lowerImageStepped` expensive: with nothing checked it already costs 3.0 times the unchecked lowering. `lowerImageValidated` costs 1.11 times today's checked lowering at r0. After O2 it came out at 0.89, which the cell reads as equal within noise, not cheaper.

**The decision point.** Asked which validators are worth keeping when one costs more than its step, the cell kept the equations on every checked compile and `rv32.decodes`, kept `rv32.mach-agrees` off the default path (29 times selection, repeating the image check's cases), published stages only on demand, and recommended `lowerImageValidated`.

### 4.5 The design that was not merged

The Opus cell (IRWB-071-A) built the same architecture from the same theory: four cross-IR transformations on `rv32.mach`, one Rideau–Leroy validator for coalescing and allocation on the library solver, and a disassembler check of encoding. Its images were byte-identical over 400 stepwise lowerings, and 1,620 validations of real allocations were all accepted. The validator rejected 272 of 272 swapped source registers, 17 of 17 dropped saves, 145 of 190 dropped reloads and 259 of 299 merged registers, and all 85 accepted mutants agreed on 100 cases per function. Seven of seven plants were rejected at their own step, and for the exact validators each rejection traced to the statement that the blamed instruction covers.

The difference is selection. Opus checked it with a *reference allocation*: the selected code under spill-everything (every virtual register in its own slot), which the equation validator itself proves correct, then run on the emulator. That localizes a selection bug only to the function and its failing cases. Fable's interpreter of the machine IR locates it to a statement. Opus measured its selection check at 37 times selection and recommended keeping it off by default, as Fable did at 29 times. The other cost ratios are not comparable: Opus's `compileImage` includes the facts (about 95% of its 3,614 ms at O2), so its allocation check reads as 3.7 times its step and 8% of the compile, where Fable's reads as 1.22 times.

Fable's cell was merged for three things Opus's did not have: statement-level location of selection bugs, a plant that today's check misses, and the `lowerImageValidated` arrangement that makes the proofs affordable on the default path.

### 4.6 What the framework could own

Both cells listed the same missing framework concepts: `EnsuresContext` lacks the step's correspondence, so the validator's witness travels inside the candidate (`MachFn.origin`) and is published twice; there is no relational equality of correspondences, so each cell wrote its own pair comparison; and a backward trace (`traceBack`) is three lines attribution also needs. Opus added that an `ensures` cannot reach the manager. The equation validator stays in `src/typed/backend/`, because the library admits a module only with two clients.

## 5. R-B: equality saturation over value trees

### 5.1 The question and the theory

The question: does equality saturation over Typed's value trees, with the verified rules and extraction by an RV32 cost model, execute fewer instructions than today's greedy `simplify` and `fold`? And what share of its value edits rest on proofs?

An *e-graph* represents many equivalent terms at once. Its nodes are operators whose children are *e-classes*, sets of terms known to be equal. It keeps three structures:
- a union-find over class ids;
- a hashcons, so that the same operator over the same classes is one node;
- a rebuild step, *congruence closure*: if `a ≡ b` then `f(a) ≡ f(b)`.

*Equality saturation* (Tate et al., POPL 2009; the egg library, Willsey et al., POPL 2021) applies every rewrite rule everywhere, adding the right-hand side to the left-hand side's class instead of replacing it, until nothing new appears or a budget runs out. *Extraction* then picks, from each class, the cheapest term under a cost model.

A greedy pass commits to the first rule that matches, so it can never take a step that makes the tree larger first and pays off later. An e-graph keeps both terms, so it can. That is the claimed advantage. It has a precondition that this lane measured directly: the rules must include laws that a greedy pass cannot use. If every rule is a directed simplification, one that shrinks the tree or keeps its size, then saturation reaches the same normal form that greedy rewriting reaches, and extraction picks it.

### 5.2 The design that was merged

The Fable cell (IRWB-072-B) added an e-graph (`src/typed/egraph.ts`, 487 lines), a pass `eqsat` (`eqsat.ts`, 417 lines), a table of 40 new laws (`rules/algebra.ts`) and two decision procedures (`rules/decide.ts`), plus two pipelines, `O2+egraph` and `speed+egraph`. O2 and `speed` are unchanged.

- **Regions and effects.** The e-graph is built over the pure part of one statement's tree. An impure value or a tuple is an opaque leaf, one e-node named by its value id. The impure values are call, load, load16u, div, rem, caddr and result. Each leaf's operands are regions of their own, and rules reach a leaf only through variables. Every rule passes the verifier's structural check, which requires `pure` for a variable that is dropped, duplicated or reordered. By induction, every term in a class therefore has the effects of the original.
- **Explanations.** Every union records an edge in a proof forest: the rule application, or congruence, and the equalities it relied on. `explainExtraction` returns the rule applications that prove the original tree equal to the extracted one. With `replay` on, the pass saturates a fresh graph with only the cited rules and checks that the two terms end in one class.
- **The cost model.** `rv32Cost` restates `backend/select.ts`: the instructions a value costs in its consumer's context (register, immediate, fused branch condition, address). A region is rewritten only on a predicted gain.
- **Proofs without a solver.** Of the 40 laws, 32 are proved and 8 (the comparison laws) rest on a reduced-width check plus an argument; none is merely sampled. A polynomial normal form over Z/2³² proves 12 ring laws, the verifier's own method at width 1 proves 17 bitwise laws, and congruence modulo 32 proves 3 shift-amount laws. Without the two procedures, 10 of the laws could only be sampled. No downloaded solver was used, which was the brief's condition.

### 5.3 A worked example: a rewrite that grows the tree first

chess-search contains expressions of the shape `18 - (d - 2) * 36`. After O2 they take five instructions (registers illustrative):

```
addi  t0, d, -2        # d - 2
li    t1, 36
mul   t0, t0, t1       # (d - 2) * 36
li    t2, 18
sub   t0, t2, t0       # 18 - ...
```

The algebra says the expression equals `d * -36 + 90`:

```
18 - (d - 2) * 36
  = 18 + (d - 2) * 36 * -1        subtraction as addition    (tree grows)
  = 18 + (d*36 - 2*36) * -1       distribution               (tree grows)
  = 18 + d * -36 + 72             associativity, constant folding
  = d * -36 + 90                  commutativity, constant folding
```

That is three instructions: `li -36`, `mul`, `addi 90`. The first two steps make the tree larger, which a greedy pass never does and which, as a directed rule, would not terminate. In the e-graph both forms stay in one class, and extraction chooses the cheaper one only after the folding has made it cheaper. The edit cites `sub-as-add`, `mul-add-dist`, `mul-assoc`, `fold-mul`, `add-assoc-left`, `add-comm` and `fold-add`. The order above is an illustration: the derivation records the set of rules an explanation used, not the order of the proof, and the report lists proof order as left out.

The Opus cell found the same shape independently, as `c - x * k → c + x * -k`, and explained why no greedy rule could do it. The template language for rule right-hand sides has a literal, `log2 k`, or an operator over constant variables, but no negated constant. `-k` cannot be written, the same limit `identities.ts` already records for `-1 << k`. The e-graph reaches the form by composing three rules: one writes `* -1`, associativity regroups, and folding computes `-k`.

### 5.4 What was measured

| Variant | Seed 7, 10 cases | Change | Held-out seed 1103, 20 cases | Change |
|---|---|---|---|---|
| O2 | 1,090,271 | | 2,366,832 | |
| `O2+egraph` | 1,073,462 | −1.54% | 2,333,942 | −1.39% |
| `O2+egraph`, existing 70 rules only | 1,090,079 | −0.02% | 2,366,528 | −0.01% |
| O2 without `fold` and `simplify`, `eqsat` instead | 1,073,392 | −1.55% | 2,333,802 | −1.40% |
| O2 + a directed table of 24 rules | 1,076,871 | −1.23% | 2,340,599 | −1.11% |
| `speed` | 789,710 | | 1,764,291 | |
| `speed+egraph` | 781,905 | −0.99% | 1,749,408 | −0.84% |
| `speed` + the directed table | 785,728 | −0.50% | 1,756,974 | −0.41% |

Source: IRWB-072-B report, sections 5.1 and 5.3 (`scripts/05-measure.mjs`, `scripts/10-greedy-baseline.mjs`, `various/results/`).

Read line by line, the table carries the lane's answer.

- **With the existing rules, saturation gains nothing.** The 0.02% is four edits from one rule of the `identities` table, which O2 does not run. The precondition of section 5.1 holds as predicted: the existing rules are directed simplifications, so their saturation is the fixpoint `fold` and `simplify` already reach.
- **The gain comes from the 40 new laws:** commutativity, associativity, distribution, subtraction as addition, and shift amounts modulo 32.
- **The simplest alternative gets most of it.** A directed first-match table of 24 rules, written from the same hot shapes and run by the existing table machinery, gets 80% of the gain under O2 and 51% under `speed`. The report states this baseline's limits. It needs four variants of each factoring law where the e-graph needs one law and commutativity. It cannot produce `d * -36 + 90`. And it was written after seeing which shapes pay.
- **The gain is narrow.** 4 projects improve under O2 and 7 under `speed`, and none gets worse. sha-chacha and chess-search carry 88% of the O2 saving. Most of sha-chacha's comes from three shift-amount laws: `x << (32 − n)` becomes a shift by `0 − n`, because RV32 shifts read only the low five bits of the amount.
- **`eqsat` could replace `fold` and `simplify`**, with equal or better counts on every project and 82 rule edits where O2 has 183, with one caution. Without `fold` the divisor `0 - 3` stays unfolded (both forms cost one instruction), so the backend emits a `div` instead of the multiply-and-shift sequence for a constant divisor: fewer executed instructions, slower code. Any cost model tuned to executed instructions would learn to avoid constant divisors.

**Evidence.** Each of the 129 `eqsat` edits (36 under `O2+egraph`, 93 under `speed+egraph`) was replayed: a fresh e-graph saturated with only the cited rules proved the original equal to the result in every case. All of them cite only rules of strength `proof` or `by-construction` (the evaluator's own constant folding). 31% (O2) and 28% (`speed`) cite only `proof` rules, against 38.8% and 51.2% for the greedy passes. The greedy passes' weak edits are the comparison rules: 69 of O2's 183 rule edits rest on a reduced-width argument, and no `eqsat` edit does.

**The cost model** predicted the change exactly on 35 of 36 rewritten statements under `O2+egraph` and 93 of 93 under `speed+egraph`. **The budget** of 300 nodes and 8 iterations is the smallest tested at which no count changes; at it 20 of 4,317 and 39 of 6,836 regions stop early, and the rest saturate at about 7 e-nodes per region.

**Compile time** grows by about 12% under O2 and 8% under `speed` (CPU time; wall time measured the machine's load). Most of it is the meaning check of `eqsat`'s revisions: of 8.2 s of `eqsat` applications under O2, the pass body is 2.5 s.

**Soundness.** A test plants an unsound rule, `x + y → x`. Alone, the meaning gate rejects the application. Together with the tables, saturation derives `3 = 6` from it, and the e-graph refuses the merge before anything is extracted.

### 5.5 The design that was not merged

The Opus cell (IRWB-072-A) answered the literal question more cleanly. Its pipelines `O2-eq` and `speed-eq` replace each `fold, simplify` pair with one `eqsat` over the same two tables, and they execute *exactly* as many instructions as O2 and `speed` on all 50 projects at both seeds. Saturation needed at most 3 iterations and 27 e-nodes per tree. With a third table of 16 algebraic laws, all proved, it gained 1,823 instructions under O2 (−0.17%) and 1,689 under `speed` (−0.21%). All of it came from chess-search, from 10 rewrites of two shapes.

It also found a failure the merged cell does not report. Its first version broke extraction ties toward the input; `x * 2^k` and `x << k` cost the same, so extraction kept `mul`, and the later `identities` pass, which matches `shl`, no longer fired. `speed-eq` lost 3,275 instructions until ties went to the oriented tables' normal form. When other passes follow, the tie-break must prefer the form they expect.

The designs differ most at effects. Fable cut trees at impure values, as the brief said, which cost it the division rules (`div-one`, `fold-div`, `fold-rem` never fire). Opus kept an impure value as an opaque *occurrence* that rules may still match by operator, never hashconsed, and checked that each extracted tree keeps each occurrence once and in order; it had considered cutting at impure nodes and rejected it for that loss. Fable's report reached the same conclusion afterwards.

The source sizes are nearly equal (Opus: e-graph 573, pass 471, algebra 43, ring procedure 98 lines; Fable: 487, 417, 124, 162). Fable's cell was merged for its larger law table, which includes the shift-amount laws behind most of sha-chacha's gain, for the directed-table baseline, and for the replayed citations.

### 5.6 What R-B means

The negative result is the durable one. On this IR, equality saturation beats greedy rewriting only when given laws a greedy pass cannot hold, and then a directed table recovers half to four fifths of the gain. Value trees are small, about 7 e-nodes per region, and most statements are copies, calls, loads or branches, about which algebra has nothing to say. Both cells pointed to the same next experiment: one e-graph per block, with versioned locals, so that equal subterms of different statements share a class. There saturation would hold `lvn`, `subst` and `simplify` in one fixpoint, which is where the known pass-ordering effects live. Opus added a cheaper first step: extend the template language with a negated constant and see whether two greedy rules reach chess-search's gain without saturation.

## 6. R-C: a tolerance derived from the computation

### 6.1 The question and the theory

Tix's `split-sum` changes the order of a reduction, so its f32 result legitimately differs from the original's. The meaning gate therefore compares the candidate's f32 result with the origin's f64 result under a fixed tolerance, `|a − b| ≤ 2e-6 + 2e-5·|a|`. The question: which bug classes does a tolerance loose enough for legal reassociation also accept? How does the miss rate depend on the tolerance and on the number of cases? And does a bound derived from the computation do better while accepting everything accepted today?

Two pieces of standard theory answer it.

**Mutation analysis** (DeMillo, Lipton and Sayward, 1978) measures a check by seeding small faults and counting how many it misses. A mutant that computes the same function as the original is *equivalent* and must be excluded, because no check should reject it. Deciding equivalence is the method's known weak point, and in this lane it decided the most interesting result.

**Forward error analysis.** For f32 with unit roundoff `u = 2⁻²⁴`, Higham (*Accuracy and Stability of Numerical Algorithms*, 2nd ed., 2002) bounds the error of a sum of `n` terms computed in *any* order:

```
|fl(Σ xᵢ) − Σ xᵢ|  ≤  γ(n−1) · Σ |xᵢ|,      γ(k) = k·u / (1 − k·u)
```

The bound holds for every association order, because a split sum's terms pass through at most `(k−1) + (m−1) ≤ n−1` roundings. That property is what makes it a usable tolerance: any legal reassociation stays inside it, by theorem. For the other operations a first-order bound propagates beside the value: each operator's propagated error is bounded, plus one rounding. A value whose bound cannot be established gets `e = ∞`, which means no claim; a possible overflow and a divisor that may be zero are the cases. As Opus's report notes, the rule is called `running` because its bound is carried beside the evaluation, but for reductions it uses the order-free a-priori bound, not Higham's running bound over partial sums, which belongs to one order and would reject legal splits.

### 6.2 The design that was merged

The Fable cell (IRWB-073-B) put the bound in its own module, `src/tensor/error-bound.ts`. The reference evaluation carries, next to each f64 value `v`, a bound `e` such that every f32 evaluation of the expression, with every sum added in any order, is within `e` of `v`. A sum gets `Σeᵢ + γ(n−1)·Σ(|xᵢ| + eᵢ)`. The only constant is the unit roundoff, widened by `2⁻²⁶` because the reference is f64 and not exact.

The rule is chosen with `meaningGate(origin, 'tolerance', { rule })`, where `rule` is `'fixed' | 'running'` and the default is `fixed`. Under `running`, per element:
- a non-finite reference agrees only with an identical candidate, and is otherwise inconclusive;
- `e = ∞` is inconclusive;
- otherwise the candidate must be finite and within `e`.

The gate requires one conclusive case per function. A tracked f64 reference costs 1.15 to 1.30 times an untracked one, once per case.

The mutants (`tests/tensor/mutants.mjs`) are `split-sum` outputs of the six corpus programs with one change at one site, which is to say a tolerance pass with one bug. There are 903, of which 36 are equivalent and 867 live. The case sets are:
- **today's**, the gate's own cases judged by the gate itself;
- a **random pool** of the gate's three input streams over random shapes;
- a **scale pool** of four streams the fixed bound was not tuned on: inputs × 2⁻²⁰, × 2²⁰, 1024 + noise, and ±(1024 + noise).

### 6.3 What was measured

| Class | Live | Missed, `fixed` | Missed, `running` |
|---|---|---|---|
| drop-term | 61 | 3.3% | 3.3% |
| dup-term | 21 | 9.5% | 9.5% |
| off-by-one | 166 | 0.0% | 0.0% |
| wrong-op | 55 | 7.3% | 7.3% |
| sign | 45 | 8.9% | 8.9% |
| swap | 133 | 2.3% | 2.3% |
| perturb (a value × `1 + 2⁻ᵏ`) | 386 | 45.9% | 19.4% |
| all | 867 | 22.1% | 10.4% |

Source: IRWB-073-B report, section 5.1 (`scripts/results/03-tables.md`).

The structural classes are missed at the same rate under both rules: 15 of 481 mutants, and the same 15 mutants. The two rules differ only on perturbations. The derived bound misses nothing larger than itself. Measured by a mutant's real effect in units of the bound, `running` misses 0 of the 783 mutants whose effect exceeds 1, while `fixed` misses 94 of them, up to an effect of about a thousand times the origin's own rounding error.

| Effect, in units of the bound | Live | Missed by `fixed` | Missed by `running` |
|---|---|---|---|
| (0, 1] | 84 | 84 | 76 |
| (1, 4] | 46 | 43 | 0 |
| (4, 16] | 38 | 24 | 0 |
| (16, 64] | 38 | 18 | 0 |
| (64, 1024] | 76 | 9 | 0 |
| above 1024 | 585 | 0 | 0 |

**Against the number of cases**, the structural miss rate on the random pool falls from 12.0% at one case to 4.2% at four and 3.2% at sixteen, and its floor of 3.1% is the 15 survivors. Today's set, 21 to 30 cases per function, already sits at the floor, so more cases of the same streams buy nothing.

**Against the tolerance**, the structural miss rate does not move over four orders of magnitude. The fixed bound has no setting right for every input scale: on the scale pool it rejects 29 of 33 legal variants at scale 1, and still 7 at scale 256. The derived bound has no slack: at half its size it rejects 19 of 33.

**Soundness.** The origin's own f32 result and every legal form stayed within the derived bound on all 780 evaluations of today's cases, 9,990 of the random pool and 13,360 of the scale pool, with a worst ratio of 0.998 (`matmul`, where a sum of one or two products gets one or two roundings and a rounding can be a full half-ulp). On the scale pool the fixed bound rejects a legal form, the origin's own f32 result among them, in 912 of the 13,360. On the corpus, all 24 pass sequences get identical verdicts and identical revisions under both rules.

**The price of soundness.** Where the origin is ill-conditioned, the derived bound is large or absent, and a bug smaller than the origin's own rounding error is accepted: on the scale pool `running` misses 3.5% of structural mutants against `fixed`'s 2.1%.

### 6.4 A worked example: where the threshold lies, and what hides below it

The two cells measured the detection threshold in two ways that agree. The Opus cell (IRWB-073-A) scaled one read or literal by `1 + k·2⁻²³`, a bug of `k` ulps, and counted survivors on today's cases:

| Bound | k = 1 | k = 8 | k = 64 | k = 512 |
|---|---|---|---|---|
| fixed | 100% | 100% | 66% | 9% |
| running | 89% | 37% | 9% | 0% |

Source: IRWB-073-A report, section 5.1 (scaled reads, rounded).

The Fable cell scaled whole statements, sums and literals by `1 + 2⁻ᵏ`. The fixed bound misses most relative errors up to `1.5e-5`, which is its relative term `2e-5` showing through. The derived bound rejects nearly all at `3.8e-6` and most at `1e-6`, about 16 times finer. Neither bound can see a 1-ulp bug, because one ulp is one f32 rounding, which every legal reassociation is allowed to make. What survives `running` at 8 ulps is reads whose perturbation is small against the bound where it lands: conv2d's sums of up to 63 terms, where `γ(n−1)` is about `62u`; attention's scores, damped by the exponential; layernorm's variance under a square root.

So the first half of the lane's answer is that a tolerance loose enough for reassociation hides *small* numerical bugs, the kind a wrong scale factor makes. It does not hide gross ones. Opus measured the gross ones directly: each of its 348 structural mutants has a case whose difference is at least 7×10³ times the fixed bound's allowance.

The second half is the 15 structural mutants that survive under both rules, and here the cells disagree. All 15 are in `softmax` and `attention`, and all 15 change the stabilizing shift:

```
softmax(x)ᵢ = exp(xᵢ − m) / Σⱼ exp(xⱼ − m),     m = maxⱼ xⱼ
```

A softmax is invariant under any shift `m` in real arithmetic, so a mutant that replaces `max` by `sum`, negates the read, transposes it, or drops the subtraction computes the same function on paper. On inputs of magnitude 1 it differs from the origin by about `1e-9` of the bound. The shift is there for a numerical reason: without it, `exp` overflows when the inputs are large. These mutants are numerical-stability bugs, and they are invisible on the gate's three streams.

- **Fable counted them as live.** Its equivalence test asks for agreement within `2⁻²⁰` of the bound on every case of all three sets, *including the scale pool*, and the scale pool has large inputs. The cell then traced survivors by stream. Under `running`, one stream of alternating large values, ±(1024 + noise), rejects all 15; `huge` (× 2²⁰) rejects only 7, because attention is inconclusive there. The recommendation followed: make `running` the rule, and add one large-magnitude stream to the gate's cases. The stream was measured and not added.
- **Opus counted them as equivalent.** Its equivalence test asks for agreement within `2⁻⁴⁰(1 + |r|)` on its large set, which has more draws and a tiny stream but no large one. It excluded 30 mutants of the shift, 15 in each program, and wrote: "Every rule accepts them, which is correct."

Both cells applied their own definition correctly. The disagreement is what "equivalent" means for floating-point code: equal on the inputs tested, or equal in f32 on every input the program may receive. On the second reading the gate has no input that tells a stable softmax from an unstable one, and the gap is in the case generator, not the tolerance; F43 found the same from the other side (section 3). The coordinator's review recorded that "in R-C both cells reached the same result". On the headline numbers that is true; on this point it is not.

### 6.5 The design that was not merged

The Opus cell's bound is the same theory with the same constants, placed inside `src/tensor/evaluate.ts` (`referenceWithBound`, sharing one interpreter with `evaluate`). It measured more of the outside world: on 823 correct split-sums of random programs (78,538 cases) `running` accepted all 823, while `fixed` rejected 73 (7 on ill-conditioned inputs, 66 with every reference NaN). Its miss rate fell from 21.2% to 10.7% of 504 non-equivalent mutants (19.2% to 10.1% on its large set), the gate's cost ratio was 0.92 to 1.10, and switching the default to `running` changes no baseline.

Both cells recommend `running` as the default. Fable's was merged mainly for the separate `error-bound.ts`: T11 (FMA contraction, one rounding per multiply-add) extends that module next round, and a bound module separate from the interpreter is the shape a second numeric client would need.

## 7. What was measured

| Quantity | Value | Source |
|---|---|---|
| Suites and baselines on `research/r5` | typed 233, framework 221, workbench 31, stdlib 67, labs 67, tensor CPU 72, GPU 24/24; baselines `no differences` | IRWB-068 diary, step 3 |
| Dataflow analyses per edit, new vs base | 8×, 10×, 13× less (chess 29/40/50); 35× (chess-search); 146× (Candela) | IRWB-069 report |
| E1 wall time per edit, new / base | 0.92 to 1.02 | IRWB-069 report |
| Meaning check's case digest | 56% of the meaning check; 18–22 s CPU per edit on Candela | IRWB-069 report, `scripts/09-profile-meaning.mjs` |
| Checked lowering on the corpus | 150 of 150 accepted; median +3 ms, 1.7× | IRWB-070 report, section 1 |
| Candela lowering | 8.1 s unchecked; 17.1 s at 3 cases; 69.4 s at 40 cases | IRWB-070 report |
| Stepped images | byte-identical on 300 compilations (405 functions each) | IRWB-071-B report |
| Backend plants | 10 of 10 rejected at their step; 1 missed by `rv32.image-agrees` | IRWB-071-B report |
| Allocation mutants accepted and refuted | 0 of 961 (40 and 400 cases) | IRWB-071-B report |
| `lowerImageValidated` / `lowerImageChecked` | 1.11 (r0); 0.89 after O2, read as equal | IRWB-071-B report |
| `O2+egraph`, `speed+egraph` | −1.54% / −0.99% instructions (held-out −1.39% / −0.84%) | IRWB-072-B report |
| e-graph with existing rules only | −0.02% (Fable); exactly equal (Opus) | IRWB-072-B, IRWB-072-A reports |
| Directed 24-rule table | 80% (O2) and 51% (`speed`) of the e-graph's gain | IRWB-072-B report |
| Meaning-gate miss rate, fixed → running | 22.1% → 10.4% of 867 (Fable); 21.2% → 10.7% of 504 (Opus) | IRWB-073-B, IRWB-073-A reports |
| Mutants above the bound missed by `running` | 0 of 783 (`fixed`: 94) | IRWB-073-B report |
| Derived bound, worst ratio | 0.998 on 24,130 evaluations (Fable); 1.000 on 78,538 random cases (Opus) | IRWB-073-B, IRWB-073-A reports |

Every timing in this round comes from a shared machine with load averages between 5 and 32. The cells interleaved the arms they compared, used CPU time where wall time measured the load, and gave ranges; the ratios are the figures to read, at a precision of a few percent.

## 8. Who did the work, and what that showed

### 8.1 The cells

Eight Claude cells ran in parallel git worktrees cut from the tag `r5-base`, each with a generated brief, its own diary and a report. The coordinator scored each cell on its commit with a script, never on its final message, read the reports and diffs, and merged by cherry-pick.

| Lane | Opus | Fable | Merged |
|---|---|---|---|
| R-A | 7 plants; exact checks for coalescing, allocation and encoding; 1,620 real allocations accepted; 85 harmless mutant survivors; selection sampled, blamed to a function | 10 of 10 plants, one that today's check misses; a machine-IR interpreter locates selection to a statement; `lowerImageValidated` at 1.11× today's checked lowering | Fable |
| R-B | equal to O2 and `speed` with the same rules; 16 proved laws, −0.17% O2, −0.21% `speed`; the tie-break failure; a ring decision procedure | 40 laws, −1.54% O2, −0.99% `speed`; the directed-table baseline at 80% of the gain; two decision procedures; 129 of 129 citations replayed | Fable |
| R-C | 504 mutants; 21.2% → 10.7%; 823 random programs all accepted; recommends `running` as the default | 903 mutants; 22.1% → 10.4%; survivors traced to a missing large-magnitude stream; the bound in its own module | Fable |

Source: IRWB-068 diary, step 3, with the cell reports.

Fable won all three research lanes on review. The table should not be read as a ranking of the models on this kind of work, for three reasons.

- **The same theory, twice.** In R-A the Opus cell built the same validator on the same solver and ran a mutation study as careful as Fable's; the deciding differences were scope.
- **The cleaner answer to the question asked.** In R-B, Opus's "exactly equal with the same rules" answers the literal question with less noise than Fable's 0.02%. Opus also found the tie-break failure, which the merged design does not report.
- **A different definition, not a lesser result.** In R-C the cells differ in what they called equivalent, and the merged cell's definition happened to be the one that exposes the missing input stream.

The Fable reports were longer (4,807, 4,843 and 4,250 words in the research lanes against Opus's 2,648, 2,812 and 2,862). Where the brief was wrong, the Fable reports said so specifically: F44's that its premise was wrong and why, R-B's that "with the verified rules" cannot come out positive with the rules as they are, and that the opaque-leaf rule for `div` and `rem` was stricter than soundness needs.

### 8.2 The premise that was wrong was the coordinator's

F44's brief quoted IRWB-066's numbers as the effect of part-keyed analysis queries. The cell measured that they were mostly the effect of asking the meaning check about one root. It reported this in its first paragraph and measured what the right change is worth, without making the change, because the file was outside its scope. The coordinator's diary records the error as its own. This is the same lesson as the v7 report's section 5, from the other direction. There, a gate written as a phrase was read two ways. Here, a measured number was attributed to the wrong cause. A brief that quotes a measurement should name the code path that produced it.

### 8.3 Process faults

**Broad process kills.** The standing rule is to kill only exact process ids. The coordinator's diary records two violations, both by Fable cells:
- IRWB-073-B ran `pkill -f "02-mutant-kills.mjs"` at about 10:06;
- IRWB-072-B ran `pkill -f "node --test --test-concurrency=2"` at about 11:08.

Both cells reported it themselves, found no sign of hitting another lane, and asked the coordinator to watch for a run that ended without a result at that time. All eight cells finished.

The cells' own diaries show two more. IRWB-073-A ran `pkill -f 02-bound-soundness` and IRWB-072-A ran `pkill -f 02-measure.mjs`. Both Opus cells' patterns matched their own shell's command line, so each killed its own shell (exit 144). Both recorded it in their diaries as a mistake about their own shell. A third Fable cell, IRWB-071-B, tried `pkill -f "tests/typed/.*test.mjs"`, and the permission system refused it. So four of the eight cells ran a broad `pkill -f`, two of each model; the coordinator's count covers the two whose reports flagged it. From round 6 the briefs forbid `pkill -f` and `killall` by name.

**Design notes after code.** The briefs ask for a design note before the code. Two Fable cells, IRWB-069 and IRWB-072-B, wrote theirs after the first working version and said so; in IRWB-069 the first design had failed when run. Both notes are accurate, but a note written afterwards cannot record which simple alternative was rejected *before* committing, which is what the note is for.

**Scope.** Every cell kept to its file list or named where it did not, and no cell touched the coordinator's ticket or baselines, v7's phase-1 failure mode.

## 9. Open questions and next steps

**Decisions for the coordinator and the user.**
- **`running` as the default tolerance rule.** Both R-C cells recommend it, and Opus checked that it changes no baseline. Two `passes.test.mjs` assertions that pin today's rejections of an ill-conditioned and an all-NaN program would change. The large-magnitude stream is a separate decision: Fable measured that one stream lets `running` reject all 15 stability mutants, but it adds cases to every tolerance check.
- **`lowerImageValidated` as F43's checked lowering.** It gives the same image and correspondence text as `lowerImageChecked`, adds a proof of allocation and coalescing, names the faulty step, and costs 1.11 times as much at r0. It has not been measured on Candela's 332 functions.
- **`eqsat` stays an optional pipeline.** Both cells advise keeping it out of the default pipelines; the cheaper route to the same instructions is a directed table plus a negated constant in the template language.

**Round 6** (IRWB-074, under way):
- **J1**, a symbolic per-block check of instruction selection. That would turn the last sampled step of the backend into a proof, and it needs a term language for RV32 with the division-by-magic and rounding identities.
- **J2**, meaning-check cases generated and digested once per revision (F45), the Candela `caseDigest` crash fixed (F46), and the meaning check made separable by call closure. This is where E1's factor actually is.
- **T10**, split-K and parallel reductions, now under the derived bound.
- **T11**, FMA contraction, which extends `error-bound.ts` with a rounding model of one rounding per multiply-add.

**Round 7:** T7 autotuning, T12 tensor cores, and B2, specializing Candela.

**Open questions the round raised.**
- **Is the equation validator complete on this backend?** 164 of 961 mutants are rejected by the validator and not refuted by 40 runs. Those read by hand were real bugs or same-result computations, but the rest are undecided. A path-exhaustive oracle on small functions would settle it.
- **The common mode in selection checking.** The machine interpreter and the evaluator share `stdlib/num/binary32`, so a wrong float primitive agrees on both sides. `lowerImageValidated` keeps `rv32.image-agrees`, whose emulator has its own arithmetic, partly for that reason.
- **Framework concepts the R-A cells asked for:** the step's correspondence in `EnsuresContext`, relational equality of correspondences, a backward trace, and (Opus) the manager in an `ensures`.
- **The input specification as part of a check.** F43's `candelaInputs` and R-C's missing stream are the same fault. A differential check's verdict means "no disagreement on these inputs", and nothing in the framework records what those inputs could not reach. A check could state its input streams as data next to its relation, as `relation` already states the tolerance.
- **Larger e-graphs.** One per block with versioned locals is the experiment that would show whether saturation can absorb the pass-ordering effects (`O2+`). Per-tree regions are too small in this IR.

## Related notes

- [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]] (report 14: v7, the E1 benchmark and the two decisions this round acted on)
- [[PROJECT REPORT - IR Workbench - What Forty Implementations Say About the Framework - R3 Synthesis - A Technical Deep Dive]] (report 12: the design v7 implemented, and the decision point E1 tested)
- [[PROJECT REPORT - IR Workbench - Rewrite Rules as Verified Data and a Single-Assignment View - Rule Tables With Identical Revisions, Evidence per Rule, and SSA Checked Against Reaching Definitions - A Technical Deep Dive]] (the rule tables and their evidence, which R-B saturates)
- [[PROJECT REPORT - IR Workbench - How Strong Is the Meaning Contract - Mutation Scores, Equivalent Mutants, Boundary Cases and a Divergence Rule - A Technical Deep Dive]] (the earlier mutation study of Typed's meaning check; R-C applies the method to Tix's tolerance)
- [[PROJECT REPORT - IR Workbench - Tensor Programs on the v6 Framework - Tix, CUDA on a GB10, and Four Codex Configurations on the Same Tasks - A Technical Deep Dive]] (report 11: the tensor track and the stages T4, T10, T11 and T12)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):
- **IRWB-068:** the plan, the intern guide, the diary and the cell table (`ttmp/2026/11/28/IRWB-068--*/`);
- **the merged cells' tickets,** each with its design note, diary, report and scripts: IRWB-069, IRWB-070, IRWB-071-B, IRWB-072-B and IRWB-073-B (`ttmp/2026/11/28/`);
- **the unmerged Opus cells,** in their worktrees under `.claude/worktrees/r5-ra-op-irwb-071-a/`, `r5-rb-op-irwb-072-a/` and `r5-rc-op-irwb-073-a/`, on their `r5-*` branches;
- **BACKLOG.md:** F43 and F44 done, F45 and F46 new;
- **IRWB-074:** round 6.
