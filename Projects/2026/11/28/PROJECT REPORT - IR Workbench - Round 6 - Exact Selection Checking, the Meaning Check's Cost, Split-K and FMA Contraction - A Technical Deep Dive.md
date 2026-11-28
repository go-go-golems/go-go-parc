---
title: "Round 6: exact selection checking, the meaning check's cost, split-K and FMA contraction"
aliases:
  - IR Workbench, report 16
  - IR Workbench round 6 (IRWB-074 to IRWB-078)
tags: [project, compiler, ir, translation-validation, gpu, floating-point, agents]
type: project
status: active
created: 2026-11-28
repo: /home/manuel/code/wesen/2026-11-24--compiler-workbench
ticket: IRWB-074
tickets: [IRWB-074, IRWB-075-A, IRWB-075-B, IRWB-076, IRWB-077-A, IRWB-077-B, IRWB-078-A, IRWB-078-B, IRWB-079]
branch: research/r5
base_revision: 0a6f5d6
source_revision: 88b3dee
bookkeeping_revision: 44fbdc9
---

# Round 6: exact selection checking, the meaning check's cost, split-K and FMA contraction

The IR Workbench builds compilers out of checked transformations. A transformation takes an IR revision and proposes a candidate; the framework publishes the candidate only after a check has established that the candidate means what its input meant, and it records how each entity of the input became entities of the output. Two compilers run on the framework and serve as its test cases: **Typed**, a small scalar language compiled to 32-bit RISC-V, and **Tix**, an index-notation tensor language compiled to CUDA and run on an NVIDIA GB10.

The previous report, [[PROJECT REPORT - IR Workbench - Round 5 - Incremental Checking, a Checked Backend, Equality Saturation and a Derived Error Bound - A Technical Deep Dive]], ended with three backend steps proved, one still sampled, a meaning check that cost far more than the edit it checked, and a derived error bound that made reordered and fused floating-point arithmetic checkable. The user then asked for round 6 to "do 1, 2": finish the justification chain on the Typed side, and run the two tensor stages the bound had unblocked. This report covers that round, ticket IRWB-074, as merged on the branch `research/r5` (head `88b3dee`, 27 commits after round 5's head `eccb7c9`; the coordinator's bookkeeping is `44fbdc9`). It has four lanes:
- **J1**, an exact symbolic check of RV32 instruction selection;
- **J2**, the meaning check's case cost (BACKLOG F45) and the Candela digest crash (F46);
- **T10**, split-K and parallel reductions, exact against the split program;
- **T11**, checked FMA contraction, with an exact f32 fused multiply-add.

For each lane the report gives the question, the theory, the merged design, the measurements and the design that was not merged. It ends with what the round means for the planned consolidation round (IRWB-079) and for round 7.

> [!summary]
> - **The last sampled backend step is now a proof on 99.85% of blocks.** J1's per-block symbolic validator decides 1,977 of 1,980 r0 blocks, rejects eight planted selection bugs at the planted instruction with a counterexample, and costs 0.196 of the sampled check it replaces. Two of the eight plants (an `lw` offset off by four, `slt` selected as `sltu`) pass today's sampled check on all of its cases.
> - **The meaning check's factor was in case preparation, and 35 lines recovered it.** J2 keyed the existing differential cache on a declared fingerprint of the case generator's inputs and digested cases one by one. E1 on Candela fell from 45,834 to 1,258 ms per edit (36.4×, against a target of 27×), and the gated 100-case Candela check, which crashed at the base, passes.
> - **Two tensor premises were wrong, and the cells said so.** FMA contraction halved the arithmetic instructions of a GEMM (431 `FFMA` for 431 `FMUL` plus 431 `FADD`) but sped 4096³ up by 1.33×, from 8.75 to 11.59 TFLOP/s, leaving 1.66× to cuBLAS; it was not "the last factor of 2". And the existing error bound already admits every contracted evaluation, which IRWB-073-B had denied. Split-K took attention's skinny GEMM from 0.0475 to 0.0301 ms, but nested splits for tree reductions cannot be written, because an extent's length must be affine in the shapes.
> - **Opus won all three two-cell lanes; the Codex cells were cheaper and narrower.** Each Codex cell (Sol or Astra at low effort) built a working, checked version of its lane in under two hours, and the single-cell J2 lane was Astra's. In the two-cell lanes each Codex cell lost on coverage or on whole-program speed, and the Sol T10 cell had the fastest single kernel of the round. The Astra T11 cell also guarded a signed-zero case at padded tile lanes that the merged kernel does not guard (section 6.7).

## 1. Where round 6 started

### 1.1 The justification chain after round 5

The *justification chain* is the record, for every step from source to machine code, of what was checked and how strongly. After round 5 the RV32 backend was four checked transformations over a machine IR, `rv32.mach`:

```text
rv32.select    typed.blocks -> mach (selected)    rv32.mach-agrees: machine interpreter against the evaluator (sampled)
rv32.coalesce  mach (selected) -> (coalesced)     rv32.equations (exact)
rv32.allocate  mach (virtual) -> (physical)       rv32.equations (exact)
rv32.encode    mach (physical) -> rv32.image      rv32.decodes (exact)
```

Three of the four checks were exact validators. Selection was checked by running 40 cases per function on the evaluator and on a machine-IR interpreter, which round 5 measured at 13.50 times `compileImage`. So the weakest link was also the most expensive check.

The Typed meaning check had the opposite shape. Round 5 had made Typed's analyses incremental by function, so after one edit they cost 8 to 146 times less, but E1, the benchmark for checking one edit, barely moved. The reason was in `src/framework/contracts/differential.ts`: on every reuse of a cached check, `prepare` regenerated every case of the program and digested all of them, to confirm that the cache key still described the same cases. On Candela (332 functions, 13,280 cases) that was 18 to 22 s of CPU per edit. A gated 100-case Candela check crashed outright in the same digest with `RangeError: Invalid string length`.

On the tensor side, round 5 had derived a sound error bound: next to each f64 reference value, a bound `e` that covers every f32 evaluation of the expression with its sums added in any order. That made two stages checkable for the first time. Split-K reorders a sum, and FMA contraction removes a rounding; both change f32 results, so neither can be exact against the original program, and both need a tolerance that a real bug cannot hide in.

```mermaid
flowchart LR
  subgraph Typed
    TB["typed.blocks"] -->|"rv32.select<br/>J1: symbolic, exact"| SM["mach selected"]
    SM -->|"coalesce, allocate<br/>equations, exact"| PM["mach physical"]
    PM -->|"encode<br/>decodes, exact"| IM["rv32.image"]
    MK["typed.meaning-kept<br/>J2: cases once"] -.->|"checks every pass"| TB
  end
  subgraph Tix
    O["origin"] -->|"T10: split-k<br/>tolerance, running bound"| SP["split program"]
    SP -->|"T11: contract<br/>tolerance, running bound"| CP["contracted program"]
    CP -->|"tensor.lower-cuda<br/>exact, bit for bit"| CU["CUDA unit"]
  end
  style SM fill:#e8f0ff
  style SP fill:#e8f0ff
  style CP fill:#e8f0ff
```

### 1.2 The plan and the cells

The coordinator opened IRWB-074, had a fork write an intern guide of about 10,000 words (one section per lane with the theory, today's code by line, a proposed design and the decision points), and wrote the briefs. The user had asked to "cut down on fable, you can use sol / astra if needed", so every cell was Claude Opus or a Codex model at low effort:

| Lane | Ticket | Question | Cells |
|---|---|---|---|
| J1 | IRWB-075 | Can selection be checked exactly on every run, by symbolic evaluation per block, and at what cost? | Opus (A), Sol low (B) |
| J2 | IRWB-076 | Can the meaning check stop regenerating and digesting every case on every check, stop crashing on Candela, and re-check only the closures an edit touches? | Astra low |
| T10 | IRWB-077 | Can split sums be lowered to split-K and to block- and warp-parallel reductions that are exact against the split program, and how much faster is that? | Opus (A), Sol low (B) |
| T11 | IRWB-078 | Can multiply-add pairs be fused by a checked pass, with an exact f32 meaning for the fused operation, and how much faster and how accurate is that? | Opus (A), Astra low (B) |

J2 had one cell because it was a performance fix with a target, not a research question. The standing rules held: O2, `speed` and the default backend options stay frozen, new behaviour goes behind options or into new passes, and the recorded baselines are the oracle. Every brief now required a design note committed before the first code change and forbade killing processes by name or pattern, two faults round 5 had recorded.

T10 and T11 shared one GPU. `tools/cuda-remote.mjs --timed` takes an exclusive `flock` on the GPU machine, so the rule was simple: correctness runs may overlap, and every timing run must hold the lock.

### 1.3 A change before launch: a per-extent split width

Before writing, the guide's fork read the code each lane would touch and reported seven findings. The coordinator checked the two line references and applied all seven (IRWB-074 diary, step 2). Three changed the scope of the tensor lanes.

The first was that **T10 could not express split-K at all.** A Tix sum can be split into blocks and lanes by the existing pass `split-sum`:

```text
before:  sum(k in 0..K)                         body(k)
after:   sum(s in blocks(K))  sum(l in tail(K, s))  body(4·s + l)
```

The block width was the global constant `width = 4` in `src/tensor/model.ts`, read by the evaluator, the CUDA source and the pass. Split-K needs chunks of 128 or 256 terms, and the files that would have to change belonged to T11. The guide offered three resolutions: land a small base change before launch, widen both scopes and merge by hand, or keep the scopes and let both lanes miss their main measurement. The coordinator took the first and committed it on `r6-base` (`0a6f5d6`):

```ts
// src/tensor/model.ts at r6-base
  | { kind: 'blocks'; dim: Affine; rounding: 'ceil' | 'floor'; width?: number }
  | { kind: 'tail'; dim: Affine; block: string; width?: number };
export function extentWidth(extent: Extent): number { ... }   // the width, or today's 4
```

`ir.ts` checks that a width is a positive integer and that a tail's width equals its block's. An absent field leaves the JSON unchanged, so the baselines did not move, and three tests cover it (`tests/tensor/split-width.test.mjs`). T10 then wrote its pass in a module of its own.

The second finding was that **T11's GEMM speed-up needs a fused accumulation, not only an `fma` operation.** In `sum(k) a[i,k] * b[k,j]` the addition is the reduction's own accumulation, so there is no `+` node to fuse with. T11's scope was widened to the accumulation line of `cuda-contraction.ts` (`acc = __fadd_rn(acc, __fmul_rn(a, b))`) and the `sum` fold in `cuda-source.ts`, and T10's brief was told to leave that line alone. The third finding was that **T11 might need no new bound rule for checking against the origin**: the guide argued it did not, IRWB-073-B's report said it did, and the brief asked the cell to settle it by a test first.

The other four were smaller. J2's closure-level reuse already existed, so the brief ordered its work: the cheap fix first, then a measurement, then the larger design only if needed. J1 needed a term-generic version of round 5's polynomial normal form, which reads rule patterns, not terms. J1 is exact only relative to the range facts that let the selector drop division tests, so the brief asked for those facts as recorded premises. And every brief's header named the wrong ticket.

### 1.4 The round in one table

All seven cells scored clean on their last commit against `r6-base`: build, `tsc`, no new format issues, zero baseline differences, every suite passing, no oracle files touched, nothing uncommitted. The coordinator chose one cell per lane by review and cherry-picked them onto `research/r5`.

| Lane | Merged | Headline | Source |
|---|---|---|---|
| J1 | Opus (IRWB-075-A) | 1,977 of 1,980 r0 blocks decided; 8 of 8 plants rejected at the planted instruction; 2.11× `compileImage`, 0.196× the sampled check | IRWB-075-A report |
| J2 | Astra (IRWB-076) | E1 on Candela 45,834 → 1,258 ms per edit (36.4×); chess 2.6 to 3.5×; the gated Candela check passes | IRWB-076 report |
| T10 | Opus (IRWB-077-A) | attention-out 0.0475 → 0.0301 ms (cuBLAS 0.0216); a lone row sum 0.1137 → 0.0224 ms; exact on the GPU 24 of 24 | IRWB-077-A report |
| T11 | Opus (IRWB-078-A) | 4096³ 8.75 → 11.59 TFLOP/s; `fmaF32` agrees with a `BigInt` oracle and `__fmaf_rn` on 50,788 cases | IRWB-078-A report |

On the merged branch: typed 243, framework 222, workbench 31, tensor CPU 91, stdlib 70 and labs 67 tests pass, the baselines print `no differences`, and the GPU suite passes 29 of 29 over eight files (IRWB-074 diary, step 4).

## 2. J1: checking instruction selection exactly

### 2.1 The question and the theory

Instruction selection turns each block of a Typed function into RV32 instructions on virtual registers. The selector tiles value trees: `x + c` with a 12-bit `c` becomes `addi`, `load32[x + c]` becomes `lw` with the offset folded in, `x * 2^k` becomes `slli`, a comparison that feeds a branch is fused into it and may be inverted, and a division by a constant becomes a multiply-high and shifts. The question was whether that step can be checked *exactly* on every run, and what it costs.

The theory is translation validation (Pnueli, Siegel and Singerman, 1998; Necula, 2000) by symbolic evaluation (King, 1976). Both sides of a block are run on symbols instead of numbers, and each computed value becomes a term over the block's inputs. Take a block entered with local `s` holding the symbol `S` and local `x` holding `X`. The source statement `s = s + x * 4` evaluates to `add(S, mul(X, 4))`. The selected code `slli t, x, 2; add s, s, t` evaluates to `add(S, shl(X, 2))`. The terms are not syntactically equal, so the validator normalizes both under 32-bit machine arithmetic: `shl(X, 2)` is `mul(X, 4)` modulo 2³², and both normalize to the polynomial `S + 4·X`. Equal normal forms mean the two computations agree for every value of `S` and `X`.

Per-block validation is enough because the selector moves no code across blocks. If every block's machine code computes, from the same entry state, the same exit state, effects and successor as the block, then by induction over executions the function is correct. The entry state has to be stated precisely: the values of the live-in locals, the memory, and the agreement that each local lives in its virtual register.

One property of the method decided the merged design. **Different normal forms do not prove different functions.** Over Z/2³² the polynomial `2³¹·x·(x−1)` is zero for every `x`, because `x·(x−1)` is always even, yet its normal form is not the zero polynomial. A validator that rejected on "normal forms differ" would reject correct code. The Opus cell therefore rejects only with a *counterexample*: a valuation of the entry symbols under which the two raw terms evaluate to different words.

### 2.2 The design that was merged

The Opus cell (IRWB-075-A) counted the constructs of the selected code first (probe 1: 1,845 blocks at r0; calls in 128, `caddr` guards in 18, `rem` in 25, `div` in 7, divide-by-constant in 3, f32 in 8, a zeroing loop in 3, no `floor`/`ceil`/`trunc` sequence). That told it which constructs the decided share would hinge on: calls, the calling convention and the trap guards, not division or rounding. Then it wrote the design note and built four pieces.

- **`src/stdlib/term/poly.ts`** (144 lines, domain-independent): polynomials over Z/2^w with the width as a parameter, read from any term through a `Signature`; idempotent atoms, so that 0/1 values satisfy `x·x = x` and conditions live in a Boolean ring inside the same polynomials (`and` is a product, `not x` is `1 − x`); and the shift-amount congruence modulo 32. Round 5's `polynomial` and `shiftAmountMethod` in `decide.ts` became thin clients of it, with their pinned outputs unchanged.
- **`src/typed/backend/symbolic.ts`** (575 lines): hash-consed terms in one operator vocabulary for both sides, the normalizer, and the concrete meaning of every operator for counterexamples. Each instruction is read through a definitional table: `slt` is `lt`, `addi` is `add` with a constant, `lui c` is the constant `c << 12`, `fadd.s` with round-to-nearest is `fadd`. A source `div(a, b)` is a total `divm(a, b)` plus two trap guards. Memory is a base symbol and the ordered list of stores on it; a call is an event whose results are fresh symbols shared by both sides once the calls are matched.
- **`src/typed/backend/select-check.ts`** (1,046 lines): `validateSelection`. The source side evaluates statements as `evaluate` does; the machine side runs the block's instructions forward with path conditions. A differing comparison searches 256 valuations of the entry symbols for a counterexample that also satisfies the block's range facts. The probability that 256 valuations miss a difference visible only when one symbol is 0 is (15/16)^256, about 7·10⁻⁸. A valuation that separates them rejects the block; none found leaves it inconclusive. The blame is the first tile-final instruction whose term differs, or the store, guard or branch at fault.
- **`src/typed/backend/steps.ts`**: an option `selection?: 'sampled' | 'symbolic'` on `backendSteps`, `lowerImageStepped` and `lowerImageValidated`, default unchanged. Under `'symbolic'`, `rv32.select` ensures `rv32.select-symbolic`, which reports `different` blocks as problems and runs the sampled comparison only for the functions that contain an inconclusive block.

```mermaid
flowchart TD
  B["block B of typed.blocks"] --> SE["source evaluator<br/>terms, traps, stores, calls, exit"]
  M["code from B's label<br/>to the next label"] --> ME["machine evaluator<br/>guard regions, path conditions"]
  SE --> N["normalize<br/>Z/2^32 polynomials, Boolean ring,<br/>shift congruence, divmagic lemma"]
  ME --> N
  F["range and liveness facts"] -->|premises| N
  N -->|equal| EQ["equal: a derivation step<br/>with its premises"]
  N -->|differ| CX{"counterexample<br/>in 256 valuations?"}
  CX -->|yes| DF["different: reject,<br/>blame the instruction"]
  CX -->|no| IN["inconclusive"]
  IN --> SA["sampled check<br/>for this function only"]
  style DF fill:#ffe8e8
  style EQ fill:#e8ffe8
```

Three details carry the design.

**Division by a constant is a proof per site.** `x / 7` becomes a multiply-high, an optional add, a shift and a sign correction, and no polynomial identity relates the two. The cell proved the Granlund–Montgomery condition for this sequence form itself. With `p = 32 + s` and `e = m·d − 2^p` (with `m` read unsigned), the sequence computes `trunc(x / d)` for every 32-bit `x` when `0 < e` and `e·2³¹ ≤ 2^p`. The validator checks that inequality with `BigInt` for the constant at each site, and it does not read the selector's `divisionMagic`. A test checks the lemma against `divisionMagic` for every `d < 5000`.

**Facts are premises, recorded as a derivation.** Where the range analysis lets the selector drop a division test, or divide a known-non-negative value by `2^k` with a bare `srai`, the proof holds only given the fact. The evidence carries a derivation labelled `rv32.select-symbolic`, one step per decided block, each with `by: { rule: 'symbolic-equal', table: 'rv32.select' }` and its premises in the derivation module's vocabulary: `fact:ranges(f)@<rev>: <value> in [lo, hi] before <stmt>`, and `fact:liveness(f)@<rev>: ... not live into <entry>` for the entry code, which zeroes only the locals live into the entry block. At r0, 12 blocks rely on a range fact and 106 entry codes on liveness. The range analysis itself is not checked; the evidence states that dependence instead of hiding it.

**The decided share is a framework coverage.** `checkCoverage` with policy `source` runs over all blocks as source entities, with the decided ones as entries. It is undefined exactly when every block is decided, and each block's outcome is named `equal`, `different` (with the instruction) or `inconclusive`.

The last two were not in the cell's first design note. They arrived as placement guidance from the coordinator mid-run (section 8.2), and the cell folded them into its design note as a dated section 9.

### 2.3 A worked example: why guards had to stop forking

The machine evaluator's first version forked the path at every intra-block branch. The first corpus run hung on sha-chacha. The cell instrumented the build output and located the hang to one block, `bb:sha256Block.42`, 187 instructions long, at a store.

The cause was combinatorial. Each `caddr` guard (an array capacity check) is a branch over an `ebreak`. Forking at each one produced one path per combination of guard outcomes, and the effect check ("is this store on every path that has not trapped?") multiplied the `k` survival conditions out in the Boolean ring: a disjunction of `k` conditions has up to 2^k monomials.

The fix has three parts:
- **A guard region:** a branch to a local label `L` with only computation and further branches to `L` before the `ebreak` that ends at `L`. It is read as a trap condition, the product of the negated branch conditions, and does not fork. The recognizer refuses a region that writes a register defined before it, so it cannot hide a clobber.
- **Traps between two calls compared as sets** of normal conditions, not as one disjunction. Equal sets have equal disjunctions, so the comparison is sound; it is sufficient, not necessary. Order matters only relative to calls, because a call may not return, and any trap agrees with any trap.
- **"On every path" made structural:** the effect's state is the only live one, and no path has left the block.

After the fix, `sha256Block` took 37 ms. The lesson is general for symbolic validators of compiled code: the guards a compiler inserts are not control flow in the program's sense, and treating them as control flow turns a linear check into an exponential one.

### 2.4 What was measured

**Decided share** (`scripts/02-decided.mjs`):

| Corpus | Blocks | Equal | Different | Inconclusive | Decided | Projects exact |
|---|---|---|---|---|---|---|
| r0 | 1,980 | 1,977 | 0 | 3 | 99.85% | 47 of 50 |
| O2 | 1,523 | 1,520 | 0 | 3 | 99.80% | 47 of 50 |

Source: IRWB-075-A report, "Measurements". The cell counts the entry code as one block per function, which is why its r0 total is 1,980 and probe 1's is 1,845 (135 functions). The three inconclusive blocks are the `zero` loop that clears an array of more than 64 bytes, in sha-chacha, lz-roundtrip and regex-nfa: a backward branch inside a block, which needs a loop invariant that per-block symbolic evaluation does not compute.

**Plants** (`tests/typed/select-symbolic-plants.mjs`; `scripts/04-plants.mjs` and `scripts/07-plants-sampled.mjs`):

| Plant | Where | Symbolic: blamed | Planted | Today's sampled check |
|---|---|---|---|---|
| `sub` selected as `add` | regalloc-lab/mixer | #14 `add v18, v4, v5` | #14 | rejected, #14 |
| `blt`/`bge` inverted | regalloc-lab/accum | #10 `bge v6, v1, bb:accum.3` | #10 | rejected, #10 |
| `addi` immediate +1 | regalloc-lab/step | #5 `addi v1, v2, 2` | #5 | rejected, blames #3 |
| shift amount +1 | regalloc-lab/accum | #12 `slli v13, v3, 2` | #12 | rejected, #12 |
| `lw` offset +4 | regalloc-lab/accum | #24 `lw v18, v0, 4` | #24 | **accepted** |
| `slt` as `sltu` | sort/sort | #40 `sltu v11, v21, v12` | #40 | **accepted** |
| dropped division test, no range fact | div-checks/share | #10 `div v2, v0, v1` | #10 | rejected, blames #4 |
| dropped store | bytecode-vm/runVm | #76 | #76 | rejected, blames #237 |

Source: IRWB-075-A report. Each symbolic rejection carries its counterexample; for the dropped division test, "the source traps when eqz(−1·L1) ... (source 1, code 0 in valuation 5)".

Two rows overturn a standing assumption. The sampled check's 40 cases per function never reach the input where an `lw` four bytes off, or a signed comparison read as unsigned, changes the result, so both plants pass it. The intern guide had called selection "the weakest link". For these two bugs it had no effective check at all. Three other rows show the sampled check's second weakness: it blames a statement start (#3, #4) or a later statement (#237), while the symbolic check names the planted instruction.

**Cost** (`scripts/05-cost.mjs --rounds 3`, r0, 50 projects, medians summed):

| Arm | ms | × `compileImage` | × `selectMach` |
|---|---|---|---|
| `compileImage` (facts given) | 201.4 | 1.00 | 1.82 |
| `selectMach` | 110.9 | 0.55 | 1.00 |
| sampled check (40 cases per function) | 2,169.6 | 10.77 | 19.56 |
| symbolic (`validateSelection`) | 424.7 | 2.11 | 3.83 |
| symbolic plus fallback | 485.3 | 2.41 | 4.37 |
| `lowerImageStepped`, default | 8,309.3 | 41.26 | 74.90 |
| `lowerImageStepped`, `selection: 'symbolic'` | 5,706.6 | 28.34 | 51.44 |

Source: IRWB-075-A report, `various/05-cost-r0.txt`. In this run the sampled check is 10.8× `compileImage`, against round 5's 13.5× on another day's machine load; the ratio between arms of one run is the comparable number. The symbolic check is a fifth of the sampled one, and the stepped lowering gets 31% cheaper. What remains of its cost is the runner and the equation validator, not selection.

### 2.5 What held and what did not

- **Held:** exactness on every decided block. Each normalization rule is an identity over 32-bit integers or holds under a recorded fact, and rejection requires a counterexample, so a false rejection is impossible; none occurred on the corpus.
- **Held:** blame at the planted instruction for all eight plants.
- **Did not hold at first:** forking at every branch. Guard regions fixed it.
- **Not decided:** loops inside a block. The `zero` loop needs an induction over the stored words.
- **Not checked:** the range analysis. Its facts are premises on 12 r0 blocks.
- **A framework gap, worked around:** an `ensures` check is not given the application's facts; only `prepare` is. The cell passes them through a `WeakMap` keyed by the selected value (`selectedWith`), with a fallback that solves them again if the runner ever copies the candidate.

### 2.6 The design that was not merged

The Sol cell (IRWB-075-B) built the same architecture from the same theory: a term-generic polynomial kernel in `src/stdlib/term/polynomial.ts` (55 lines), a block term arena, a validator (`selection-symbolic.ts`, 757 lines), range premises that record the analysis, statement, value, interval and excluded value, concrete witnesses for rejection, and a fallback rooted at the affected functions that reuses the differential invariant. Its first corpus run rejected clean code: five blocks in chess-search and strength used a bare `srai` for division by a power of two under a non-negative range, and the validator had tested inputs outside that premise. It added the signed power-of-two identity with a recorded range premise, which raised the exact count by 30 blocks.

| | Opus (A) | Sol low (B) |
|---|---|---|
| r0 blocks decided | 1,977 of 1,980 (99.85%) | 1,535 of 1,845 (83.2%) |
| what blocks the rest | the `zero` loop (3) | frame arrays (307), multiply-high division (3) |
| divide by a constant | proved per site (lemma) | inconclusive |
| plants | 8 of 8, in corpus programs, blamed at the instruction | 5 of 5, in a small fixture, blamed at the instruction |
| plants run against today's sampled check | yes: 2 of 8 pass it | not reported |
| check cost | 2.11× `compileImage`, 0.196× sampled | 0.99× `compileImage`, 0.088× sampled |
| with fallback | 2.41× `compileImage` | 2.33× `compileImage`, 0.206× sampled |
| premises and decided share | a framework derivation and a `checkCoverage` coverage | recorded in the evidence |

Source: IRWB-075-A and IRWB-075-B reports. The two cells' `compileImage` medians (201.4 against 575.5 ms) were measured under different machine loads, so only within-cell ratios compare.

The Sol check is cheaper per compile, partly because it decides less: every block of a function with a frame array is inconclusive without being evaluated far. The coordinator merged the Opus cell for its coverage (99.85% against 83.2%), for the proof of division by a constant, for plants in real corpus programs together with the comparison against the sampled check, and for the placement of normal forms, premises and coverage in shared framework and library concepts.

## 3. J2: the meaning check's cost

### 3.1 The problem

The Typed meaning check, `typed.meaning-kept`, is a `differential`: it generates 40 cases per function (seed 7), runs each case on the origin and on the candidate, and compares the outcomes. Since IRWB-004 the framework reuses work across checks through two promises the check's author makes:
- **`baselineKey(inputs)`:** the cases, and the baseline's outcome on each, are a function of this key alone (for Typed, the origin's revision);
- **`subjectKey(subject, case)`:** the candidate's outcome on a case is a function of the case and this key (for Typed, a hash of the functions the case's function can call).

An edit therefore re-evaluates only the call closures it touches. But on every cache hit, `prepare` did this:

```ts
// differential.ts at r6-base, on a reuse hit
const current = spec.cases(inputs, (spec.random ?? seededRandom)(seed), spec.count);
if (reuse.caseDigest !== caseDigest(current))
  throw new ContractError('baseline-key', `Differential baseline key ${bk} produced different cases`);
```

It regenerated every case of the program and digested all of them to verify the author's promise. `caseDigest` encoded every case, memory images included, as one nested value and fingerprinted the whole, so it was 56% of the meaning check in round 5's profile, and on the 100-case Candela check (33,200 cases) the single string exceeded what a JavaScript string can hold (F46).

### 3.2 The theory

Three standard ideas apply. *Memoization keyed by content*: a computation is reused while the fingerprints of its inputs are unchanged, and the fingerprint must cover everything the computation reads. *Digests by parts* (a Merkle construction): the hash of a large value can be the hash of its parts' hashes, so no step ever builds the whole encoding. And *key honesty*: a `baselineKey` is a promise, and the question is how often to check a promise. The guide proposed checking it once per key, on the reasoning that a wrong key is a bug in the check's definition, not in a revision.

### 3.3 The design

The Astra cell (IRWB-076) read the existing tests before taking the guide's step 1 and found that "verify once" would break one of them. `tests/framework/ext-e5.test.mjs` contains a check whose cases change outside its key between the second and third call:

```js
assert.equal(runDifferential(spec, inputs).status, 'agree');   // first call: generate
assert.equal(runDifferential(spec, inputs).status, 'agree');   // second call: hit, verified
outside = 2;
assert.throws(() => runDifferential(spec, inputs), /fixed-key/); // third call: must still be caught
```

A check verified on its first hit would miss the change on its third. So the cell kept per-hit verification for ordinary keys and added a stronger, optional declaration:

```ts
// differential.ts after IRWB-076
readonly caseInputsKey?: (inputs: PortValues<P>) => string;   // a complete fingerprint of the generator's inputs
...
const caseKey = spec.caseInputsKey?.(inputs);
const key = JSON.stringify([spec.id, spec.version, seed, spec.count, bk, caseKey]);
let reuse = REUSE.get(key);
if (reuse) {
  if (caseKey === undefined) { /* regenerate and compare digests, as before */ }
  ...
}
```

A check that declares the complete set of its generator's inputs no longer needs its cases regenerated to prove the key honest, because the key *is* those inputs. For Typed, the declaration is the origin's revision plus a SHA-256 of the canonical configuration (roots, parameter distributions, count, seed, step limit). The cell established the generator's dependencies by reading `casesFrom`: the origin's function order, signatures, locals and front-end tables, all covered by the revision. It also copies the configuration when the definition is interned, so a caller that later mutates its input objects cannot change what a cached definition means.

The digest became per case:

```ts
return sha256Parts(cases.map(c => fingerprint(encode(c))));   // was: fingerprint(encode(cases))
```

Temporary encoding space is now bounded by the largest single case plus 64 hex characters per case, independent of the total memory-image size. That fixes F46.

```mermaid
flowchart LR
  subgraph before["r6-base, every check after the first"]
    H1["REUSE hit"] --> G1["regenerate all cases<br/>13,280 on Candela"] --> D1["digest all cases<br/>as one value"] --> C1["compare with stored digest"] --> R1["replay verdicts<br/>by closure key"]
  end
  subgraph after["IRWB-076, a check that declares caseInputsKey"]
    H2["REUSE hit on<br/>id, version, seed, count,<br/>baseline key, case-input key"] --> R2["replay verdicts<br/>by closure key"]
  end
  R1 --> E1["evaluate only the<br/>edited closures"]
  R2 --> E2["evaluate only the<br/>edited closures"]
  style G1 fill:#ffe8e8
  style D1 fill:#ffe8e8
```

While reviewing the configuration snapshot the cell found a pre-existing fault in the definition interner. It keyed definitions by `JSON.stringify`, which writes `-0` as `0` and every non-finite number as `null`, so two meaning checks whose f32 input distributions differed only in a signed zero or an infinity were the same definition. The new `configurationKey` records the positions and representations of special numbers when present and keeps the old text otherwise, so the pinned contract versions stay the same. As the diary puts it, a cryptographic hash cannot recover distinctions already erased by serialization.

The source change is 35 inserted lines in three files (`differential.ts` 12, `core/data.ts` 1, `typed/evaluate.ts` 22). Tests compare every cached case with a fresh generation, count generator calls, check that the post-edit worklist is exactly the edited closures in original order, and check that a changed case-input key partitions both baseline outcomes and subject verdicts.

### 3.4 What was measured

E1 here is IRWB-069's real-path harness: both builds in one process, two successive operand swaps per program at seed 7, arm order alternating, E1 as the sum of CFG, dominators, loops and the meaning check.

| Functions | Decision point: base → case cache, ms/edit | Factor | Final: base → IRWB-076, ms/edit | Factor |
|---|---|---|---|---|
| chess 29 | 184.1 → 67.5 | 2.73× | 670.8 → 257.5 | 2.60× |
| chess 40 | 275.1 → 114.3 | 2.41× | 949.1 → 296.0 | 3.21× |
| chess 50 | 292.8 → 73.2 | 4.00× | 1,128.5 → 320.2 | 3.52× |
| Candela 332 | 35,559.2 → 1,036.7 | 34.30× | 45,834.3 → 1,257.7 | 36.44× |

Source: IRWB-076 report, `reference/e1.jsonl` and `reference/e1-final.jsonl`. An intermediate repeat measured 47,195.4 → 1,332.8 ms on Candela (35.41×). The absolute times moved by a factor of up to 3.6 between runs on the shared machine; within each run the arms are paired, and the ratios are the figures to read.

The target was the factor of IRWB-066's prototype, 18,454 / 684 = 26.98×. The decision point exceeded it, so the cell did not build item 3, a meaning check separable by call closure. That choice was correct under the brief and is honest about what remains. Absolute E1 on Candela is still above the prototype's 684 ms. The two final meaning checks took 869 and 596 ms, and the three analyses alone add 373 to 422 ms per edit. A separable invariant would not remove the analysis cost, so it would not have closed that gap either. On chess the factor is smaller because case preparation was a smaller share of E1.

The gated Candela 100-case check (`IRWB_CANDELA=1 node --test tests/typed/candela.test.mjs`) passes all three tests, and the coordinator reran it on the merged branch, where it also passes 3 of 3. F45 and F46 are done.

### 3.5 What J2 leaves to the consolidation round

The fix stays inside `differential.ts`'s hand-written cache: `REUSE`, `IN_FLIGHT` and a four-entry LRU, with a key the author composes. The consolidation design's phase 3 moves that cache onto the core runtime, where honesty holds by construction: a query's result depends only on what it read through its context. J2's keys are the starting point (BACKLOG F50; IRWB-079 lane 3B, gated on not being slower than J2 on any of the four programs).

## 4. Tensor background for T10 and T11

A Tix function is a list of statements, each defining a tensor by an index expression. The corpus matmul is:

```text
fn matmul(a: f32[M,K], b: f32[K,N]): f32[M,N] {
  y[i,j] = sum(k) a[i,k] * b[k,j];
  return y;
}
```

In f32 the evaluator rounds after every operation, and a `sum` starts its accumulator at `+0` and adds its terms in row-major order over its axes: `acc = round(acc + x)`. That fixed order is what "exact" means on the GPU: a kernel is exact if it performs these roundings in this order, which `tensor.cuda-meaning` checks by comparing 32-bit words, so even `+0` against `−0` is a difference and only NaN compares as a class.

A pass that reorders or fuses arithmetic declares relation `tolerance`. Its check compares the candidate's f32 result with the *origin's* f64 result, under either the fixed rule `|a − b| ≤ 2e-6 + 2e-5·|a|` or round 5's `running` rule `|a − b| ≤ e`. The bound `e` comes from Higham's standard model, `fl(x op y) = (x op y)(1 + d) + n` with `|d| ≤ u` and `|n| ≤ η`. For a sum of `n` terms it is `Σeᵢ + γ(n−1)·Σ(|xᵢ| + eᵢ)` with `γ(k) = k·u / (1 − k·u)`, a bound that holds **for every association order**. That property is what makes split-K checkable: any regrouping of a sum stays inside the bound by theorem, while a real bug does not.

The two lanes therefore share one shape of argument, a two-link chain:

```mermaid
flowchart LR
  O["origin<br/>f64 reference with bound e"] -->|"tolerance pass<br/>split-k or contract<br/>checked against the origin"| P["new program<br/>its f32 meaning states<br/>the new order or the fusion"]
  P -->|"tensor.lower-cuda<br/>exact, bit for bit"| K["CUDA kernel"]
  K -.->|"end to end: kernel within e of the origin<br/>stated in prose, not composed by the framework"| O
```

The second link being exact is what lets the first link's bound carry over: the kernel's words are the new program's f32 values, and the first check bounds exactly those. The framework composes correspondences but not relations, so both cells stated the end-to-end relation in their reports, as the coordinator had asked (section 8.2). This gap is BACKLOG F49.

## 5. T10: split-K and parallel reductions

### 5.1 The question and the theory

A sum of `K` terms computed by one thread takes `K` dependent additions. On a GPU it should be computed as partial sums on different threads or blocks, then combined. Two standard schemes apply:
- **Split-K GEMM:** when `M·N` gives too few output tiles to fill the GPU, the reduction dimension is cut into `S` chunks, each chunk's partial product is computed by its own block, and the partials are combined by a second kernel (CUTLASS's parallel split-K) or by blocks in turn. Atomics fix no order and so can never be exact; the other two can, if they add the partials in a fixed order.
- **Parallel tree reduction:** a block reduces `n` values in `log₂ n` steps, in shared memory (Harris, 2007) or within a warp by register shuffles (`__shfl_down_sync`; Luitjens, 2014).

The framework's answer has two halves. Express the new order *in the Tix program*, by a tolerance pass checked under the derived bound. Then lower that program *exactly*, so that the GPU check says precisely which order was computed. The question was whether the lowering can choose the mapping from the split structure alone, and how much attention's skinny GEMM (1024 × 64 × 1024, 65,536 outputs of 1,024 products, 64 tiles on a GPU the guide puts at 48 SMs) and the row reductions gain.

### 5.2 The design that was merged

The Opus cell (IRWB-077-A) first ran a probe that settled half the lane. A split row sum *already* lowered in two phases: a split sum's outer body is itself a reduction, so `fusion.ts` stages its terms, all threads of a block compute the chunk partials in order from `+0`, and thread 0 folds them in order. That is the split program's order exactly. No new emission was needed for fused rows; the split alone made them parallel. A row's critical path goes from `K` dependent additions to `C + ceil(K/C)`, smallest near `C = √K`, which is 32 for rows of 1,024.

The cell then built four things.

- **The passes** (`src/tensor/split-k.ts`, 170 lines): `tensor.split-k` (relation `tolerance`) and `tensor.split-max` (relation `exact`), with parameters `{ width, statements? }`. The rewrite is a `TermRule` matched by the term library (`indexRules`, `firstMatch`), as the existing `SPLIT_SUM` is. The split by max is exact because IEEE 754-2019 `maximum` is a semilattice join on f32, with NaN absorbing and `−0 < +0`: associative, commutative and idempotent, so `max(s) max(l) x` equals `max(j) x` bit for bit. Softmax and attention have a row max before their row sum, and without `split-max` thread 0's sequential max would remain.
- **Split contractions in the schedule IR** (`schedule.ts`): `contractionForm(…, { split: true })` accepts `sum(s in blocks) sum(l in tail(s)) X * Y` by making the chunk index the *last batch dimension* and the lane axis the reduction. That choice avoided a new legality rule. Each chunk's partial is a fresh accumulator over its lanes, so the existing dependence check (`accumulationViolation`, on direction vectors) judges phase 1 unchanged; binding the lane loop to a block index is still rejected, and a test says so.
- **The two-phase kernel** (`cuda-contraction.ts`): phase 1 is T6's tiled kernel with the chunk as a batch index, storing `partial[blockIdx.z][m][n]`. A second kernel, `<name>_fold`, adds the partials in chunk order from `+0` and then runs the kernel's epilogue members.
- **Warp lanes for one-statement reductions** (`warpPass` in `schedule.ts`, the emitter in `cuda-source.ts`), added after the first timings showed that a lone row sum gained nothing. In a one-statement kernel a split reduction was still printed as one thread per element.

```mermaid
flowchart TB
  subgraph p1["phase 1: 64 tiles x S chunks blocks"]
    A1["chunk 0<br/>lanes 0..C-1 in order from +0"] --> P0["partial 0"]
    A2["chunk 1<br/>lanes C..2C-1 in order from +0"] --> P1["partial 1"]
    A3["..."] --> P2["..."]
    A4["chunk S-1"] --> P3["partial S-1"]
  end
  subgraph p2["phase 2, _fold: one thread per output"]
    F["acc = +0<br/>acc += partial 0<br/>acc += partial 1<br/>...<br/>then the epilogue"]
  end
  P0 --> F
  P1 --> F
  P2 --> F
  P3 --> F
  F --> Y["y[i, j]<br/>the split program's f32 value"]
```

The warp emitter is short enough to show the order it computes:

```cuda
// generated by warpReduce (cuda-source.ts), one warp per output element
for (I base = 0; base < end_c; base += 32) {        // rounds of 32 chunks
  const I c = base + lane;                             // lane t takes chunk base + t
  float partial = 0.0f;
  if (c < end_c)
    for (I l = 0; l < end_l; ++l) partial = __fadd_rn(partial, body);   // the chunk, in order, from +0
  const I round = end_c - base < 32 ? end_c - base : 32;
  for (I t = 0; t < round; ++t) {                      // every lane folds the round's partials
    const float q = __shfl_sync(0xffffffffu, partial, t);                // in chunk order
    acc = __fadd_rn(acc, q);
  }
}
```

The shuffle here is not a tree. Every lane folds the round's partials in chunk order, so every lane ends up holding the program's value, and lane 0 stores it. That is exact against a one-level split, which is all the program can state (section 5.5).

The first measurements also showed that the launch rule picked the wrong tile variant for split kernels. Today's rule chooses the 32×32 register-tiled variant only from 256 terms, and a split kernel's terms are its lanes per chunk, so at widths 64 and 128 the rule took a slower variant. `splitSelection` chooses that variant from 64 lanes, the smallest measured width at which it won. A six-node strategy plan, `tix.schedule.split`, records the fusion, loop and warp decisions as data.

### 5.3 What was measured

Protocol: T6's harness, 5 `benchmark: true` calls per side, sides alternating, median, every timed call holding the GPU lock; inputs uniform in [−0.1, 0.1), seed 20. Each side's unit was checked by `tensor.cuda-meaning` before its timed calls. `today` is the origin under today's lowering, `split-today` the split program under today's lowering (the scalar fallback), `split` the split program under the split strategy. cuBLAS figures are T6's, not rerun.

**GEMMs (ms):**

| Kernel (M × N × K) | width (chunks) | today | split-today | split | cuBLAS |
|---|---|---:|---:|---:|---:|
| attention-out (1024 × 64 × 1024) | 256 (4) | 0.0475 | 0.0974 | **0.0301** | 0.0216 |
| attention-out | 128 (8) | 0.0473 | 0.0966 | **0.0300** | 0.0216 |
| attention-score (1024 × 1024 × 64) | 32 (2) | 0.0333 | 0.6197 | 0.0628 | 0.0177 |
| mlp-y (1024 × 256 × 1024) | 256 (4) | 0.0845 | 0.3812 | 0.0822 | — |
| gemv (4096 × 1 × 1024) | 256 (4) | 0.0681 | 0.1161 | **0.0447** | — |
| dot (1 × 1 × 4096) | 256 (16) | 0.0972 | 0.1028 | 0.1027 | — |
| attention, whole program | out 256, z 32, max 32 | 0.1838 | 0.1816 | **0.1633** | — |
| mlp, whole program | every sum 256 | 0.2182 | 0.8707 | 0.2533 | — |

**Row reductions (ms, `x: [4096, 1024]`):**

| Program | width | today | split | Note |
|---|---:|---:|---:|---|
| softmax, fused | 32 sums, 32 maxes | 0.3873 | 0.3822 | block mode, existing |
| layernorm, fused | 64 | 0.1397 | **0.1195** | block mode, existing |
| row sum, alone | 8 | 0.1137 | **0.0224** | warp lanes |
| row sum, alone | 32 | 0.1130 | 0.0464 | warp lanes |
| row max, alone | 8 | 0.1131 | **0.0291** | warp lanes |

Source: IRWB-077-A report, sections 4.1 to 4.3 (`scripts/05-bench.mjs`, `scripts/05-*.out.jsonl`). The report's full tables list more widths.

**Both relations on the corpus** (`scripts/03-corpus-relations.mjs 2,3,32,256`): six programs at four widths, every split accepted against the origin (split-k under `running`, split-max exact on softmax and attention), and every split unit exact on the GPU, 24 of 24, with every tile variant forced. T6's feature fixture (batch dimensions, transposed operands, epilogues, a chain) gave 12 of 12 exact, the warp kernels 16 of 16. Two planted fold errors, a reversed fold and a fold with chunks 1 and 2 swapped, were rejected. At width 1 and for every row max, the split kernels' words also equal today's words for the origin: a split by 1 is the sequential sum, and a max split is exact.

### 5.4 What the numbers say

- **The skinny GEMM gains 1.57×**, from 2.2 times cuBLAS's time to 1.39. This is the case split-K exists for: 64 tiles become 256 or 512 blocks.
- **A lone row sum gains 5.1×**, from 0.1137 to 0.0224 ms at width 8. The best width is not √K. With warp lanes, 32 lanes each take a chunk of 8 terms, so a round of 32 chunks covers 256 terms and four rounds cover the row.
- **Fused rows gain little.** Layernorm gains about 14%, softmax 1%. Softmax's time is in its 4M `exp` evaluations, which Tix computes in double for exactness (an IRWB-019 decision), not in its reductions.
- **Splitting where the grid is already full loses.** attention-score has 1,024 tiles and K = 64; split it and it goes from 0.0333 to 0.0628 ms. mlp with every sum split goes from 0.2182 to 0.2533. The width is a property of the program, chosen before shapes are known, so a pass that splits every sum is a bad default. The winning configuration splits per statement (attention's `out` and its row reductions, not its scores).
- **dot gains nothing.** Its 16 chunks are 16 blocks, under one per SM, so the launch rule takes the scalar variant; a one-output contraction would want warp lanes, which are built only for one-statement reductions.

### 5.5 What did not hold: trees cannot be written

The brief imagined a warp-level tree reduction as a nested split. The cell found it cannot be written in today's model, and the reason is precise. A Tix extent's length (`dim`) must be an affine form over the shape symbols (`ir.ts`, `checkForm(e.dim, shapes)`). Take a row of `K = 1024` split by `C = 32`:

```text
sum(s in blocks(K, ceil, 32))  sum(l in tail(K, s, 32))  x[i, 32·s + l]
       ^ 32 chunks                ^ length min(32, K − 32·s)
```

A second level would split either axis. Splitting the lane axis needs an extent whose length is `min(32, K − 32·s)`, which depends on the enclosing binder `s` and contains a `min`. Splitting the chunk axis needs a length of `ceil(K/32)`. Neither is affine over the shapes. The pass therefore rejects a named, already-split statement with an ordinary error, and the fold over chunks stays sequential. With one level the critical path is `C + ceil(K/C)`. Warp rounds make it `C·ceil(K/32C) + ceil(K/C)`, but not `log₂ K`.

The fix the cell proposes is an extent whose length is "the length of axis `l`", in model, evaluator and IR check. With it, nested splits express warp and block trees, and the emitters already print `blocks` and `tail` extents from a bound function. That is BACKLOG T16.

Two smaller limits are about the check, not the kernels. The CUDA cases have extents of at most 11, so a wide split has one chunk per case and no case reaches a second round of warp lanes. The cell added widths 2 and 3 to the corpus runs, and the multi-round path is covered only by the full-size runs, where the words equal the checked scalar lowering's.

The other limit is an escape. A planted `leaf-start`, with phase 1's accumulator initialized to `−0.0f` instead of `+0`, was *accepted*. Tile padding adds `+0` products after the real terms, and `−0 + (+0) = +0`, so every chunk whose length is not a multiple of the tile depth (8) is normalized. The `zero` case stream (`i % 2 ? −0 : 0`) gives alternating product signs, and the case sizes never pair a full 8-lane chunk with all products `−0`. A stream with all products `−0` along a chunk would close the gap. It belongs in `contract.ts`, which was not the lane's file. The consolidation design records it as a case-stream gap.

### 5.6 The design that was not merged

The Sol cell (IRWB-077-B) made the same split-K choice: a tiled phase 1 along `blockIdx.z` with a serial sum per chunk, then a second launch that folds partials from `+0` in chunk order. For rows it took a different and inventive route around the affine limit. It wrote the tree into the program with existing constructs: 32 strided leaf sums, lane `l` folding `x[l + 32·b]` for `floor((K + 31 − l)/32)` iterations, combined by a balanced tree of explicit binary additions. The schedule recognizes the tree from its first leaf, matches the whole expression, and binds it to warp shuffles with offsets 1, 2, 4, 8 and 16. Each leaf starts at `+0`. This is a real tree, neighbour-first, and exact against the program. As the cell's design note says, a *contiguous* multi-level tree with ragged tails would still need extents over several enclosing binders, so the two cells agree on the limit.

| Kernel (ms) | Opus: today → split | Sol low: today → split | cuBLAS |
|---|---:|---:|---:|
| attention-out | 0.0475 → **0.0301** (width 256) | 0.0475 → 0.0381 (width 64) | 0.0216 (T6); 0.0240 (Sol, fresh) |
| attention-score | 0.0333 → 0.0628 (width 32) | 0.0331 → 0.0485 (width 64) | 0.0177 (T6); 0.0217 (Sol, fresh) |
| row sum, alone | 0.1137 → 0.0224 (width 8) | 0.1132 → **0.0118** | — |
| softmax, whole | 0.3873 → **0.3822** | 0.3883 → 0.6947 | — |
| layernorm, whole | 0.1397 → **0.1195** | 0.1588 → 0.3177 | — |

Source: IRWB-077-A report; IRWB-077-B report, "GB10 measurements". Each cell measured its own `today`. Sol measured cuBLAS afresh with `cublasSgemm` in the same session, and its figures are higher than T6's.

The Sol cell had the fastest single kernel of the round: its explicit shuffle tree reduced a lone row sum 9.6 times, against Opus's 5.1. But its strategy replaced the fused groups around row reductions with one statement per group, and the whole softmax and layernorm programs got 79% and 100% slower. Its attention-out gain was 20% against Opus's 37%. Its report and design note also kept the empty docmgr template sections above their text. The coordinator merged the Opus cell for whole-program results that never regress where it splits, the exact `split-max`, the measured launch rule, and the plants and feature-fixture checks. The Sol tree is the strongest argument for T16: with a relative extent, the same shuffle tree could be stated as nested splits instead of 31 explicit additions.

## 6. T11: checked FMA contraction

### 6.1 The question and the theory

A fused multiply-add computes `a·b + c` with one rounding, `fma(a, b, c) = fl(a·b + c)`, where the f32 meaning rounds twice, `fl(fl(a·b) + c)`. It is one instruction instead of two, and BACKLOG T6 recorded that an exact kernel's ceiling was "about half of cuBLAS" because it issues two. Fusing changes results, so it must be a pass with relation `tolerance`, and the lowering must stay exact against the *contracted* program. That needs an exact f32 meaning for `fma` in JavaScript, which has no `fma`.

The obvious formula is wrong. For f32 `a` and `b` the product has at most 48 significant bits, so it is exact in binary64, but `Math.fround(a*b + c)` rounds the sum to binary64 and then to binary32. When the first rounding lands exactly on a binary32 midpoint, the second rounding ties to even and can go the wrong way.

The standard repair has two parts. **TwoSum** (Møller 1965; Knuth, TAOCP vol. 2) computes `s = fl(x + y)` and an exact error `t` with `x + y = s + t`, in six operations. **Rounding to odd** (Boldo and Melquiond, IEEE Trans. Computers 57(4), 2008) proves that rounding the exact value to binary64 *with rounding to odd* — truncate, and set the last bit if anything was lost — and then to binary32 to nearest gives the correctly rounded binary32 result. The proof needs binary64 to have at least two more bits than binary32, and it has 29 more. Rounding to odd is emulated from TwoSum: if `t ≠ 0` and the last significand bit of `s` is 0, move `s` one binary64 ulp toward `t`.

### 6.2 The design that was merged

The Opus cell (IRWB-078-A) built five pieces. The exact `fma` went to `src/stdlib/num/fma.ts`, domain-independent, on the coordinator's placement rule (section 8.2):

```ts
// src/stdlib/num/fma.ts
export function fmaF32(x: number, y: number, z: number): number {
  const p = x * y,                      // exact: two 24-bit significands
    s = p + z;                          // binary64, round to nearest
  if (!Number.isFinite(s)) return Math.fround(s);
  const zs = s - p,
    t = p - (s - zs) + (z - zs);        // TwoSum: p + z = s + t exactly
  if (t === 0) return Math.fround(s);
  bits[0] = s;                          // round s to odd through its two 32-bit words
  if ((words[LOW] & 1) === 0) {
    if (t > 0 === s > 0) words[LOW] += 1;
    else if (words[LOW] === 0) { words[LOW] = 0xffffffff; words[HIGH] -= 1; }
    else words[LOW] -= 1;
  }
  return Math.fround(bits[0]);          // one rounding to binary32
}
```

- **Two marks in the model:** `Op` gains a ternary `'fma'` for explicit pairs (layernorm's `… * gamma[j] + beta[j]`, mlp's `h + 0.044715·h·h·h`), and a `reduce` gains `fused?: true`, a sum whose body is a product and whose step is `acc = fma(x, y, acc)`. The flag is what reaches the GEMMs. Code that does not know it ignores it, so `contractionForm` still tiles a fused GEMM. In f64 the fused value is computed with the same binary64 operations as the unfused form, so the gate's reference does not change.
- **The pass:** `tensor.contract`, relation `tolerance`, three `TermRule`s over the Tix term signature (`fma-add` in both operand orders, and `fused-sum`). The signature names a fused sum `reduce:sum:fused`, so `split-sum` does not match it and silently drop the mark.
- **The emission:** `case 'fma'` prints `__fmaf_rn(x, y, z)`. A fused sum's scalar fold prints `acc = __fmaf_rn(x, y, acc)`, and so does the contraction kernel's accumulation line. Block mode does not stage a fused sum's terms, because the staged values would be rounded products, and a buffer of rounded products has already lost the bits the fusion keeps.
- **Bound rules for marked programs:** `fmaBound` (the propagated error of `x·y + z`, then one rounding with its absolute part) and `fusedSumBound` (`γ(n)` and `n·η`) in `error-bound.ts`.

```mermaid
flowchart LR
  O["origin"] -->|"split-sum<br/>tolerance vs origin"| S["split"]
  S -->|"contract<br/>tolerance vs the same origin"| SC["split + contracted"]
  O -->|"contract<br/>tolerance vs origin"| C["contracted"]
  C -->|"lower-cuda<br/>exact"| K1["CUDA, __fmaf_rn at the marks"]
  SC -->|"lower-cuda<br/>exact"| K2["CUDA"]
```

Both chains hold on the corpus. In chain B both tolerance steps are judged against the origin, not against the program before them, so the second does not add to the first's error budget, and the end-to-end relation is again "within the origin's bound".

### 6.3 The bound question, settled

IRWB-073-B's report had said that "a tolerance pass of another kind (FMA contraction, T11 …) needs its own rule in `error-bound.ts`". The guide's section 8.3 argued the opposite. The brief asked the cell to settle it by a test before writing a rule.

**The argument.** In the standard model, a product is `x̂·ŷ·(1 + d) + n` with `|d| ≤ u`, `|n| ≤ η`. A fused step `fl(x̂·ŷ + s)` is that model's two-rounding evaluation with `d = 0, n = 0` for the product, so the origin's bound, which allots each product `u·|x̂ŷ| + η`, includes allowances the fused evaluation never spends. The cell added one refinement. Unlike a binary32 `+`, the sum of an exact product and a binary32 value can underflow *inexactly*, because the product can have bits below 2⁻¹⁴⁹. That rounding is covered by the product's unused `η`. And `sumBound`'s `γ(n−1)` covers the additions in any order, because Higham's proof of the sum bound does not need the addends to be floating-point numbers.

**The test.** On the gate's running cases of all six corpus programs, every element of the contracted result, and of the split-then-contracted result, is within the origin's running bound. A constructed subnormal case, `2⁻¹²⁶ + (−(1 − 3·2⁻²⁴))·2⁻¹²⁶ = 3·2⁻¹⁵⁰`, rounded to 2⁻¹⁴⁸, is within it too. **No new rule is needed for the gate.** The guide was right and IRWB-073-B's section 6 was wrong.

**Why the FMA rules exist anyway.** `evaluateBounded` on a program that *contains* the marks needs them, for example when a contracted program becomes the origin of a later tolerance pass. They give the same bound as today's rules give the origin, to three digits on every program. That is not a weakness of the rules. For a bound that must hold in every order, a fused sum still lets each term pass through `n` roundings, `γ(n)` against `u + γ(n−1)`, so fusing tightens nothing a priori. An order-specific bound would be tighter, but it would not hold for every order, and that property is what lets the gate admit reassociations. The cell considered building it and did not.

### 6.4 What was measured

**The exactness of `fmaF32`** (`tests/stdlib/fma.test.mjs`, `scripts/02-gpu-fma-oracle.mjs`; eight families from `tests/stdlib/fma-oracle.mjs`, seed 78):

| Family | Cases | `fmaF32` ≠ oracle | GPU ≠ `fmaF32` | `fround(x·y + z)` wrong |
|---|---:|---:|---:|---:|
| midpoint | 4,096 | 0 | 0 | 2,035 |
| near-midpoint | 4,096 | 0 | 0 | 753 |
| cancellation | 12,288 | 0 | 0 | 0 |
| subnormal | 8,192 | 0 | 0 | 0 |
| zeros | 100 | 0 | 0 | 0 |
| overflow | 5,120 | 0 | 0 | 0 |
| special | 512 | 0 | 0 | 0 |
| random | 16,384 | 0 | 0 | 0 |

Source: IRWB-078-A report, section 5.4. The oracle shares nothing with `fmaF32`: it works in exact integers and rounds by hand. The GPU's `__fmaf_rn` shares nothing with either. Each family is aimed at one place the argument could fail, so the counts are coverage, not a statistical claim. The naive formula fails about half the midpoint family, as expected: there the tie goes to even, and the right answer lies toward the addend's sign.

**Timing** (T6's protocol; each side checked on the GPU first, all 22 units accepted; cuBLAS from T6):

| Case | Exact ms | TFLOP/s | Contracted ms | TFLOP/s | Speed-up | cuBLAS ms | Contracted / cuBLAS |
|---|---:|---:|---:|---:|---:|---:|---:|
| matmul-512 | 0.0460 | 5.84 | 0.0369 | 7.27 | 1.247 | 0.0329 | 1.12 |
| matmul-2048 | 2.0675 | 8.31 | 1.7148 | 10.02 | 1.206 | | |
| matmul-4096 | 15.7083 | 8.75 | 11.8537 | 11.59 | 1.325 | 7.16 | 1.66 |
| attention-score | 0.0331 | 4.05 | 0.0328 | 4.09 | 1.009 | 0.0177 | 1.85 |
| attention-out | 0.0472 | 2.84 | 0.0483 | 2.78 | 0.977 | 0.0216 | 2.24 |
| mlp-h | 0.0782 | 6.87 | 0.0670 | 8.01 | 1.167 | 0.0424 | 1.58 |
| mlp-y | 0.0844 | 6.36 | 0.0700 | 7.67 | 1.206 | 0.0475 | 1.47 |
| conv2d | 0.0994 | 2.85 | 0.0905 | 3.13 | 1.098 | | |
| mlp, whole | 0.2171 | | 0.1906 | | 1.139 | | |

Source: IRWB-078-A report, section 5.1 (`scripts/03-bench.mjs`, `scripts/09-report-tables.mjs`).

**Accuracy.** Contraction changes 34% to 91% of output elements, mostly by a few ulps, and moves the error against f64 by a few percent, mostly down. On the GPU at T6's sizes the median componentwise error, `|ŷ − y| / Σ|aₖbₖ|`, drops by 1% to 7% on every GEMM (matmul-4096: 1.15e-8 exact, 1.10e-8 contracted), three to four orders of magnitude below `γ(K)` (2.44e-4 at K = 4096). Against the origin's bound the observed errors use at most 22% of it (layernorm on signed inputs, where centred values cancel) and at the median 0.01% to 2%.

### 6.5 FMA was not the last factor of 2

`scripts/08-sass-count.mjs` compiled matmul's unit for `sm_121` and counted instructions: the exact kernel has 431 `FMUL` and 431 `FADD`, the contracted one 431 `FFMA` and neither of the others. The arithmetic halves exactly. The time drops by a quarter at 4096³ (1.325×), and the kernel stays at 1.66 times cuBLAS's time. The kernel was not bound by FP32 issue alone: the shared-memory loads of the operand tiles and the accumulator's register traffic remain, and cuBLAS's FP32 path uses `FFMA` too. What separates the two is cuBLAS's tiling and memory pipeline. BACKLOG T17 records it as the GEMM memory pipeline: double-buffered tiles, vector loads, larger register tiles.

Attention's two GEMMs do not gain at all (1.01 and 0.98). attention-score has K = 64, a short loop dominated by tile loads, and attention-out launches 64 blocks, which is T10's problem. Split-K with fused accumulation in each chunk is the natural combination; neither cell built it.

### 6.6 The design that was not merged

The Astra cell (IRWB-078-B) built the same representation independently: a product contracted at either operand of an addition or immediately inside a sum, the sum's product kept as a child so the tiled schedule still recognizes the GEMM, TwoSum and a step to the odd neighbour before conversion, and the running gate selected by the pass even when a caller omits the rule option. It put the exact `fma` in `evaluate.ts` rather than the library. Its oracle aligns values at 2⁻²⁹⁸ and rounds the significand directly. It tested 131,072 perturbed midpoints (plain `fround` missed 65,536) and the Cartesian product of 18 signed edge values, 5,832 cases. It also noticed that the f64 reference product can itself round when an operand is not a binary32 value (`1.5000000000000002 × 1.5 − 2.25`), and allowed 2⁻⁵² for it.

| | Opus (A) | Astra low (B) |
|---|---|---|
| matmul-4096 | 8.75 → 11.59 TFLOP/s (1.325×) | 8.80 → 10.84 TFLOP/s (1.232×) |
| matmul-512 | 1.247× | 1.095× |
| mlp-h, mlp-y | 1.167×, 1.206× | 1.116×, 1.058× |
| conv2d | 1.098× | 0.970× |
| attention-score, -out | 1.009×, 0.977× | 0.998×, 0.971× |
| `fma` against oracles | 50,788 cases; `BigInt` oracle and the GB10 | 131,072 midpoints + 5,832 edges; integer oracle; a GPU edge probe |
| `fma` placement | `src/stdlib/num/fma.ts` | `src/tensor/evaluate.ts` |
| the bound question | settled by test first | the same conclusion; its report notes the rules were written before the corpus test ran |
| SASS count, tightness table | yes | tightness per program, no instruction count |

Source: IRWB-078-A report; IRWB-078-B report, "GB10 performance" and "Arithmetic and accuracy".

The coordinator merged the Opus cell for its larger speed-ups, its placement of `fmaF32` in the library (where Typed's RV32F `fmadd.s` would be its second client), its hardware oracle, and the instruction count that turned "the last factor of 2" into a measured claim.

### 6.7 A signed-zero case at padded tile lanes

The two cells' accumulation lines differ by one condition:

```ts
// IRWB-078-A (merged)
'  for (int j = 0; j < TN; ++j) acc[i][j] = __fmaf_rn(a[i], b[j], acc[i][j]);'
// IRWB-078-B
// Padded +0 products could change a negative underflow zero to +0.
'  for (int j = 0; j < TN; ++j) if (r0 + kk < extent_r) acc[i][j] = __fmaf_rn(a[i], b[j], acc[i][j]);'
```

The Opus design note justified the unguarded line with T10's padding argument: "tiles are zero beyond the extents and `fma(0, 0, acc) = acc` for every `acc` the fold can hold (an accumulator that starts at `+0` never becomes `−0` in round-to-nearest)". That holds for an unfused sum, where every addend is a rounded binary32 product. It does not hold for a fused one. A fused first step `fma(x, y, +0)` with a tiny negative exact product rounds that product directly to binary32, and it can round to `−0`. A padded step `fma(+0, +0, −0)` then gives `+0`. I checked both steps against the merged `fmaF32` while writing this report:

```text
fmaF32(-2^-80, 2^-80, +0)  = -0
fmaF32(+0, +0, -0)         = +0
```

So on a reduction whose length is not a multiple of the tile depth, and whose fused sum ends at `−0`, the merged tiled kernel would by this argument store `+0` where the contracted program's f32 meaning is `−0`, and `tensor.cuda-meaning` compares words. The Astra cell guarded exactly this case and probed it on the GB10: all four GEMM variants returned `0x80000000` on a partly padded tile with a final negative underflow zero. The merged kernel has not been run on such an input. No corpus case reaches it: the products would have to underflow below 2⁻¹⁴⁹. The 24-of-24 exactness on the corpus therefore says nothing about it either way. It is a second instance of the case-stream gap T10 found (section 5.5): the CUDA cases contain no stream whose products underflow.

> [!warning] Confirmed and fixed after the merge
> The coordinator reproduced this on the GB10 (probe `ttmp/2026/11/28/IRWB-074-*/scripts/01-fused-negative-zero.mjs`). At 300×200×77, with every product −2⁻¹⁶⁰, the meaning is −0 and **all 60,000 GPU outputs were +0**, while `tensor.cuda-meaning` accepted the unit on its generated cases. The fix (`2038a2a`) pads the A tile with −0 instead of +0 in a fused sum. Each padded step is then `fma(−0, +0, acc) = acc + (−0)`, which is `acc` exactly, including either zero, and the inner loop stays branch-free, so T11's timings stand. A GPU test now pins the case at three shapes, and the contraction GPU files pass (fma 3/3, schedule 3/3, split-k 3/3, fusion 5/5, cuda 11/11). See IRWB-074 diary step 5.

## 7. The merge

The coordinator cherry-picked the four cells in the order J2 (5 commits), J1 Opus, T11 Opus, T10 Opus.

There was one conflict, in `src/tensor/cuda-source.ts`, in the reduction fold of the scalar writer. T11 had added a fused-sum branch there, and T10 had wrapped the body step in a depth counter that tells the warp emitter it is inside a lane's own loop (a shuffle there would leave other lanes behind). The resolution was the union, with the counter around both branches:

```ts
// src/tensor/cuda-source.ts on research/r5 at 88b3dee
depth++;
// IRWB-078-A: a fused sum adds the body's product exactly, rounding once per step
if (e.fused) {
  const [x, y] = (e.body as Extract<Expr, { kind: 'op' }>).args.map(scalar);
  line(`${acc} = __fmaf_rn(${x}, ${y}, ${acc});`);
} else step(scalar(e.body));
depth--;
```

The conflict was where the guide's section 9 predicted the two lanes would meet, and the base change before launch kept it to one hunk. On the merged branch:

| Check | Result |
|---|---|
| build, `tsc` | clean |
| typed | 243 of 243 |
| framework | 222 of 222 |
| workbench | 31 of 31 |
| tensor CPU | 91 of 91 |
| stdlib | 70 of 70 |
| labs | 67 of 67 |
| baselines | `no differences` |
| GPU | 29 of 29 over 8 files (cuda 11, fma 2, fusion 5, gate-choice 1, run-checked 1, schedule 3, split-k 3, terms 3) |
| gated Candela check | 3 of 3 (failed at the base) |

Source: IRWB-074 diary, step 4. The private-string scan of the pushed branch found no hits.

## 8. Who did the work, and what the process showed

### 8.1 The cells

Seven cells ran in parallel git worktrees cut from `r6-base`: three Opus cells through the Agent tool, four Codex cells through the round's launcher (`scripts/18-launch-r6-codex.sh`), the GPU lanes' Codex cells with network access in the sandbox so that ssh to the GPU machine worked. The coordinator scored each cell on its last commit with a script, never on its final message, then read the reports and diffs.

| Lane | Opus | Codex | Merged |
|---|---|---|---|
| J1 | 99.85% decided; 8 of 8 plants, 2 that the sampled check passes; divmagic proved; 2.11× `compileImage` | Sol: 83.2% decided; 5 of 5 plants in a fixture; 0.99× `compileImage` | Opus |
| J2 | — | Astra: 36.4× on Candela E1; 35 source lines; F46 fixed; a signed-zero key bug found | Astra |
| T10 | attention-out −37%; layernorm −14%; split-max exact; warp lanes; launch rule | Sol: attention-out −20%; row sum 9.6× (fastest kernel); softmax and layernorm regress | Opus |
| T11 | 4096³ 1.325×; `fmaF32` in the library, three oracles; SASS count | Astra: 4096³ 1.232×; padded-lane `−0` guarded; reference-product allowance | Opus |

Source: IRWB-074 diary, step 4, with the cell reports.

The Codex cells, all at low effort, finished in under two hours; the Opus cells took 54 to 71 minutes of agent time each (IRWB-074 diary, step 4). The Opus reports were longer (1,688, 2,617 and 3,837 words for J1, T10 and T11, against 1,411, 1,372 and 1,258 for Sol, Sol and Astra), and they measured more of the comparison the coordinator would need: the sampled check run on J1's plants, `split-today` as a third side in T10, the instruction count in T11. The Codex cells' contributions were narrower but not lesser. Sol's strided shuffle tree is the round's fastest kernel and its best argument for relative extents. Astra's J2 found that the guide's cheapest fix would break a test, and built the stronger one in 35 lines. Astra's T11 is the only cell that handled the fused `−0` at padded lanes.

### 8.2 Steering mid-run

After launch the user asked whether the lanes were "consistent with framework use, or are they starting to diverge and need a consolidation pass". A short survey (greps over `src/`) found the lanes plugged in through the one runner, with three kinds of drift: general machinery inside domains (the e-graph, the normal forms in `decide.ts`, the error bound), framework gaps patched per lane (verdict strength and fallback, relation composition, caches outside the runtime), and duplicates (two solver result types, five entry points). The coordinator proposed steering the Opus cells and restarting J2 on the core runtime, and the user agreed.

The messages to the Opus cells were about *placement only*, with no change to the task or the acceptance (IRWB-074 diary, step 3):
- **J1:** term normal forms in `stdlib/term`; range facts as derivation premises; the decided share through `Coverage`, with a named outcome per block.
- **T10:** `split-k` as a term rule; state the end-to-end relation of each chain.
- **T11:** the exact f32 `fma` in `stdlib/num`; `contract` as a term rule; state the chain's relation.

All three absorbed the guidance without restarting. J1 recorded it as a section 9 of its design note, "received after the note was committed", and gave its polynomial code in `stdlib/term/poly.ts` a width parameter. T11 moved `fmaF32` and its tests into `stdlib` (diary step 4). T10's design note cites "coordinator rule 1" and "rule 2" at the two places they apply. Several items that the consolidation design's section 7.5 counts as delivered come from these messages: premises as derivations, the decided share as a coverage, and `fmaF32` in `stdlib/num`.

J2 was not restarted, although the coordinator had proposed it. By the time the coordinator looked, the Astra cell had committed a design note, cases reused and digested by part, and an edit-locality test, and was writing its report from a final E1 run. Restarting would have discarded nearly finished work whose keys carry over to the runtime version. Moving its cache onto the runtime became consolidation item F50.

### 8.3 Process notes

**An unquoted heredoc in the coordinator's own generator.** Writing the brief generator `17-write-briefs-r6.py` through an unquoted heredoc, so that one variable would expand, let the shell execute the contents of four backtick-quoted words as command substitutions. Two of them were `pkill -f` and `killall`:

```text
pkill: no matching criteria specified
Usage: killall [OPTION]... [--] NAME...
(eval):1: permission denied: tools/cuda-remote.mjs
(eval):1: command not found: --timed
```

With no pattern and no name, neither killed anything, and no process was affected. The effect on the file was four emptied phrases, which the coordinator repaired through a quoted heredoc and checked for. It was the same mistake as an earlier anchor failure in IRWB-064, and from then on generator scripts are written with quoted heredocs only (IRWB-074 diary, step 1).

**No broad process kills by the cells.** Round 5 had four cells run `pkill -f`. In round 6 every brief forbade killing by name or pattern, and no cell's diary records doing so. The J1 Opus cell's diary records the opposite discipline: it stopped "the one monitor I started (by its task id)".

**An orphaned probe.** After the J1 Opus cell finished, a run of its `02-decided.mjs` probe was still going: 35 minutes at 82% CPU. Its committed results were all older than that run. The coordinator stopped exactly its two process ids (3165587 and the parent shell 3165311) so it would not skew the scoring of the other cells. The cell's diary records that its first `02-decided.mjs` run hit the 120-s tool timeout during the exponential blow-up of section 2.3, and, for an earlier probe, that a timed-out command "continued in the background". That first run is the likely origin; the diary does not record stopping it. A process left behind by a tool timeout is a hazard of the agent harness, not a rule violation. A brief could ask cells to list their background processes before finishing.

**GPU transport under parallel load.** The T10 Opus cell's first corpus run sent all 24 GPU checks at once, and sshd on the GPU machine dropped most of them (`kex_exchange_identification: read: Connection reset by peer`). The tool reported these as `CUDA evidence unavailable`, which the current contract returns as `accepted: false`, a rejection, not as an undecided verdict. The cell serialized its checks. The consolidation design names this exact case as a reason for a three-valued verdict.

**Design notes before code.** All seven cells committed a design note first. The Codex notes are three or four short paragraphs, and the Sol T10 note sits below the empty template sections, but each records the rejected simple alternative, which is what the note is for: per-function fallback against whole-program fallback (Sol J1), checking every key on its first hit (Astra J2), atomics (Sol T10).

**One merge conflict**, in the hunk the guide had predicted (section 7).

## 9. Four claims that did not survive

Round 6 overturned four claims that earlier records stated as facts. Each is now a measured result with a source.

| Claim | Where it was made | What was found | Source |
|---|---|---|---|
| FMA is "the last factor of about 2" between an exact kernel and cuBLAS | BACKLOG T6 and T11; the T11 brief | The arithmetic instructions halve exactly (431 + 431 → 431 `FFMA`); 4096³ runs 1.325× faster and stays at 1.66× cuBLAS's time. The rest is the memory pipeline (T17). | IRWB-078-A report, sections 5.1 and 6 |
| A contraction pass needs its own rule in `error-bound.ts` to be checked against the origin | IRWB-073-B report, section 6 | Today's running bound admits every contracted evaluation, on the corpus and on a constructed subnormal case; the FMA rules are needed only for programs that contain `fma`. Both T11 cells agree. | IRWB-078-A report, section 4; IRWB-078-B report |
| A warp-parallel tree reduction "is a nested split" | BACKLOG T10; the intern guide, 7.4 | A second split level needs an extent of length `min(C, K − C·s)` or `ceil(K/C)`, and an extent must be affine over shapes. One level only; T16. | IRWB-077-A report, section 5 |
| Selection's sampled check is a weaker but working check | the intern guide, 4.1 ("the weakest link") | Two of eight planted selection bugs, an `lw` offset off by four and `slt` as `sltu`, pass all of its cases; three others are blamed on the wrong instruction. | IRWB-075-A report, plants table |

A fifth claim did not survive a comparison between cells. The merged T11 design note says "an accumulator that starts at `+0` never becomes `−0` in round-to-nearest". That is true of rounded sums and false of fused ones (section 6.7).

## 10. What was measured

| Quantity | Value | Source |
|---|---|---|
| Suites and baselines on `research/r5` (`88b3dee`) | typed 243, framework 222, workbench 31, tensor CPU 91, stdlib 70, labs 67; GPU 29/29; baselines `no differences` | IRWB-074 diary, step 4 |
| Selection blocks decided, r0 / O2 | 1,977 of 1,980 (99.85%) / 1,520 of 1,523 (99.80%) (Opus); 1,535 of 1,845 (83.2%) at r0 (Sol) | IRWB-075-A, IRWB-075-B reports |
| Selection plants | 8 of 8 rejected at the planted instruction; 2 accepted by the sampled check | IRWB-075-A report |
| Symbolic selection check | 2.11× `compileImage`, 0.196× the sampled check; stepped lowering −31% | IRWB-075-A report |
| E1 on Candela, base → J2 | 45,834.3 → 1,257.7 ms per edit (36.44×); target 26.98× | IRWB-076 report |
| E1 on chess 29/40/50 | 2.60×, 3.21×, 3.52× | IRWB-076 report |
| J2 source change | 35 inserted lines in 3 files | `git diff --numstat r6-base..r6-j2-al/irwb-076 -- src` |
| attention-out, today → split-K | 0.0475 → 0.0301 ms (cuBLAS 0.0216) | IRWB-077-A report |
| lone row sum, today → warp lanes | 0.1137 → 0.0224 ms (Opus); 0.0118 ms (Sol) | IRWB-077-A, IRWB-077-B reports |
| attention-score, split anyway | 0.0333 → 0.0628 ms | IRWB-077-A report |
| split units exact on the GPU | 24/24 corpus, 12/12 feature fixture, 16/16 warp kernels | IRWB-077-A report |
| `fmaF32` against oracles | 0 disagreements in 50,788 cases (`BigInt` oracle and `__fmaf_rn`); `fround` wrong on 2,035 of 4,096 midpoints | IRWB-078-A report |
| matmul 4096³, exact → contracted | 8.75 → 11.59 TFLOP/s; 2.20 → 1.66 times cuBLAS's time | IRWB-078-A report |
| SASS of matmul | 431 `FMUL` + 431 `FADD` → 431 `FFMA` | IRWB-078-A report, `scripts/08-sass-count.mjs` |
| contracted error against f64 | median componentwise −1% to −7% on every GEMM | IRWB-078-A report, section 5.2 |

Every timing comes from a shared machine, and the GPU timings from a GB10 shared between two lanes under an exclusive lock. The cells interleaved the arms they compared and gave medians. Within one run the ratios are the figures to read; across runs, absolute times moved by up to a factor of 3.6 on the CPU side (J2's two E1 runs).

## 11. What round 6 means for the consolidation round and round 7

### 11.1 The consolidation design

While round 6 ran, a Fable cell wrote the consolidation design (IRWB-079, `design-doc/01-design-consolidating-around-a-core-composable-framework.md`, 13,371 words), at the user's request for "a proper pass on consolidation around a core composable elegant framework". It reads *elegant* in one way only: fewer concepts, each used by both domains, composing under stated laws, and a proposal that adds an abstraction without deleting two things is out of scope. It starts from one chain, `mlp` through `inline ; split-sum ; lower-cuda`, and four facts its probe prints. The tolerance step's result does not name the origin it is within tolerance *of*. Nothing composes the relations. `optimizeTix` drops the evidence. And "how strong" is spelled 22 ways in `src/`. Its core has six concepts:

| Concept | One sentence | Theory |
|---|---|---|
| Artifact | an immutable revision of a value of one IR | — |
| Query | a cached function of tracked inputs; every cache becomes one | Salsa, Adapton, *Build Systems à la Carte* |
| Check | a claim → evidence: a three-valued verdict, a strength, premises | Kleene's strong three-valued logic; translation validation |
| Relation | a comparison of observations anchored at the input or at the chain's origin | relational composition; simulation relations; Higham |
| Transformation | `eligible`, `prepare`, obligations → an outcome that is a value | translation validation |
| Strategy | sequence, left choice, repetition, choice by cost, with laws | strategic rewriting (Stratego, ELEVATE) |

The migration runs in phases: 0 (census, law tests as `todo`, a three-cell spike on the types), 1 (evidence, F48), 2 (relations and `seq`, F49), 3 (caches onto the runtime, F50), 4 (library moves, F47), 5 (deletions, F51). Every phase adds the new form beside the old, adopts it per domain in disjoint file sets, then deletes the old form, with the baselines byte-identical throughout.

```mermaid
flowchart TB
  R6["round 6 merged<br/>J1, J2, T10, T11"] --> P0["phase 0<br/>census, todo law tests, spike"]
  P0 --> P1["phase 1: evidence<br/>Verdict, Strength, Outcome"]
  P1 --> P2["phase 2: relations and seq<br/>T10, T11 chains are 2C"]
  P1 --> P3["phase 3: queries<br/>J2's keys start 3B"]
  P0 --> P4["phase 4: library moves<br/>4A shrinks (J1); 4C unblocked (T11)"]
  P2 --> P5["phase 5: deletions"]
  P3 --> P5
  P4 --> P5
  P2 --> R7["round 7<br/>T7, T12, B2"]
  P3 --> R7
  style R6 fill:#e8f0ff
  style R7 fill:#e8f0ff
```

The design was written while round 6 ran, without reading its worktrees, so it planned against the guide's proposals. The coordinator's addendum, section 7.5, records what round 6 actually delivered and how each result changes the plan.

- **J1 shrinks lane 4A from M to S.** Term-generic polynomials over Z/2^w are already in `stdlib/term/poly.ts` with `decide.ts` as a client. J1's hash-consed `Terms` table is a second client of interning next to the e-graph, so decision D3 (keep the e-graph in Typed until a second client appears) can be revisited: the shared piece is a hashcons table, not the whole e-graph. J1's symbolic-then-sampled fallback is the first real client of the proposed `firstDecided` combinator, and its premises go into `Evidence.premises` unchanged.
- **J2 leaves lane 3B at full size.** It stayed inside `differential.ts`'s cache, so moving the cache onto the runtime starts from J2's keys, gated on not being slower than J2 on any of the four E1 programs.
- **T10 and T11 are the first clients of relation composition** (lane 2C): `within ; exact` twice, and `split ; contract ; lower` as a three-step chain. T10's lowering option lives in `split-lowering.ts` rather than as a parameter of `tensor.lower-cuda`, so its correspondence comes from the unit's manifest; that fix belongs in 2C.
- **T11 unblocks decision D4**, moving the error bound to `stdlib/num` with a format parameter, now with its `fma` rules (lane 4C).

The addendum also lists seven findings from the cells that the design had not anticipated:
- **A rewrite driver is missing from `stdlib/term`.** There is matching but no "rewrite everywhere, children first" schedule, so `passes.ts` holds three copies of the loop and `split-k.ts` a fourth.
- **`exprSig` is private,** so T10 copied it.
- **Checks need declared inputs.** J1's facts travel through a `WeakMap` because an `ensures` check cannot declare needs. This is the concrete case for "a check's input specification is data".
- **A fallback bypasses the contract.** J1's sampled fallback repeats `firstDisagreement`'s loop, so it gets no case reuse.
- **Staging policy is in the wrong file.** T11's refusal to stage fused terms sits in `emitGroup`, not in `fusion.ts`'s recorded policy.
- **A `−0` case-stream gap:** T10's `leaf-start` escape.
- **Width is a per-statement choice,** which is T7's `choose` with a measured cost.

This report adds an eighth, from section 6.7. The fused `−0` at padded lanes is a second instance of the same case-stream gap, now with a concrete input that would expose it.

### 11.2 Round 7

The user's order for round 7 is T7 (autotuning under noisy cost), T12 (tensor cores) and B2 (specializing Candela). Section 7.4 of the consolidation design says what each needs from the core, and round 6 sharpened each one.

- **T7, autotuning.** Round 6 produced its first concrete objective. A split width must be chosen per statement and per shape: split attention-out and it gains 1.57×, split attention-score and it loses 1.89×. Tile variants must be chosen per split width as well, since `splitSelection`'s threshold of 64 lanes was measured on one GEMM, attention-out. A choice by measured cost is the strategy's `choose` with a sampled metric, and its decision record should carry evidence of the same shape as a check's. T7 needs measurements cached by source hash and device (phase 3) and `decision` in the framework (lane 2E).
- **T12, tensor cores.** It is a `within` relation at the origin with a bound for another format (TF32 or BF16 inputs, f32 accumulation), then an exact lowering. It needs `Relation.bound` as data (2A), the error bound with a format parameter (4C), and the certificate, because its claim is meaningful only end to end. T11 delivered two of its inputs: the `fma` rules in the bound module that 4C will move, and the measurement that the 1.66× left to cuBLAS on FP32 is the memory pipeline (T17), not the arithmetic.
- **B2, specializing Candela.** A program specialized on its scene buffers is exact *given* that the static input equals the one it was specialized on, which is a premise in exactly J1's sense, recorded per use. The meaning check must then draw cases that satisfy the premise, and Candela's 332 functions make J2's per-closure reuse, and then 3B's queries, a precondition for checking it at all. J2's 36× is what makes that affordable.

### 11.3 Decisions and open questions

**Decisions for the user**, from IRWB-079 section 9. The scope of the consolidation round is D1: all five phases with a stop-and-review after phase 2, or phases 0 to 2 only. D2 is three strengths, `proved > sampled > declared`. D5 is `unknown` instead of rejection in Tix's `running` rule, which also settles round 5's open decision about `running` as the default. D9 is when to start: 0A and 0B now, the spike on the merged base. Round 6 adds two items for the coordinator:
- **The padded-lane guard of section 6.7.** Add T11-B's condition to the merged accumulation line, or a case stream whose products underflow, or both; and run the GPU edge probe against the merged kernel.
- **The symbolic selection check as the default for `lowerImageValidated`.** That path today has no selection check of its own and finds selection bugs by elimination; J1 recommends it, at 2.11× `compileImage`.

**Open questions the round raised.**
- **Is the range analysis correct?** J1's exactness holds relative to it, on 12 r0 blocks. A check of the analysis, or a symbolic re-derivation of the 12 facts, would close the chain.
- **Loops inside a block.** The `zero` loop needs a loop invariant. Recognizing it as "store zeros over [FP + off, FP + off + n)" would decide the last three blocks.
- **Relative extents (T16).** Sol's 31 explicit additions show the tree is worth having. Whether an extent "of the length of axis `l`" can be added to model, evaluator and IR check without moving any baseline is the next tensor-model question.
- **The case streams.** Both tensor lanes found inputs the CUDA check does not generate (all-`−0` products along a chunk; products that underflow), and round 5 had found the same for Typed's Candela inputs. The input specification as data, next to the relation, is now a consolidation item (1A's `Check` type) with three concrete clients.

## Related notes

- [[PROJECT REPORT - IR Workbench - Round 5 - Incremental Checking, a Checked Backend, Equality Saturation and a Derived Error Bound - A Technical Deep Dive]] (report 15: the machine IR and validators J1 completes, the meaning-check profile J2 acted on, and the derived bound T10 and T11 run under)
- [[PROJECT REPORT - IR Workbench - Framework v7 - Derivations, One Runner, Cross-IR Lowering, Decisions as Data and a Standard Library - A Technical Deep Dive]] (report 14: the runner, derivations and the standard library the round's placement guidance used)
- [[PROJECT REPORT - IR Workbench - Tensor Programs on the v6 Framework - Tix, CUDA on a GB10, and Four Codex Configurations on the Same Tasks - A Technical Deep Dive]] (report 11: the tensor track and the stages T10, T11 and T12)
- [[PROJECT REPORT - IR Workbench - What Forty Implementations Say About the Framework - R3 Synthesis - A Technical Deep Dive]] (report 12: the earlier framework synthesis the consolidation design continues)
- [[PROJECT REPORT - IR Workbench - How Strong Is the Meaning Contract - Mutation Scores, Equivalent Mutants, Boundary Cases and a Divergence Rule - A Technical Deep Dive]] (the meaning contract whose cost J2 reduced)
- [[PLAYBOOK - Briefing and Launching Coding Agents Without Over-Engineering]]
- [[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]]

In the repository (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`, branch `research/r5`):
- **IRWB-074:** the intern guide, the diary with the comparison and the merge (`ttmp/2026/11/28/IRWB-074--*/`);
- **the merged cells' tickets,** each with a design note, diary, report and scripts: IRWB-075-A, IRWB-076, IRWB-077-A and IRWB-078-A (`ttmp/2026/11/28/`);
- **the unmerged Codex cells,** on branches `r6-j1-sl/irwb-075-b`, `r6-t10-sl/irwb-077-b` and `r6-t11-al/irwb-078-b`, with worktrees under `.claude/worktrees/`;
- **the code:** `src/stdlib/term/poly.ts`, `src/typed/backend/symbolic.ts` and `select-check.ts` (J1); `src/framework/contracts/differential.ts` (J2); `src/tensor/split-k.ts`, `split-lowering.ts` and the split paths in `schedule.ts`, `strategy.ts`, `cuda-contraction.ts`, `cuda-source.ts` (T10); `src/stdlib/num/fma.ts` and the `fma` and `fused` paths in `src/tensor/` (T11);
- **BACKLOG.md:** T10, T11, F45 and F46 done; T16 and T17 new; F47 to F51 the consolidation items;
- **IRWB-079:** the consolidation design, with the round 6 addendum in section 7.5.
