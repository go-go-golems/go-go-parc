---
title: "Compiling a checked DFlash decision into Rust"
aliases: ["Decoding compiler DC-002"]
tags: [project, project-report, inference, cuda, compiler-toolkit, speculative-decoding]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
source_ticket: DC-002
---

# Compiling a checked DFlash decision into Rust

At position 2,045, a Qwen4 policy requests verification of sixteen rows. The runner launches three. Both decisions are correct, and a compiler test that expects a sixteen-row launch would report a spurious failure. Understanding the distinction requires following the decision from a probability model through the policy program to the actual CUDA launch.

In DC-002 we built an offline compiler that checks a finite speculative verifier, analyzes the width policy and generates a Rust function. The benchmark can compare its decision to the native one before dispatch or use the generated decision to execute a real GPU round. This report explains what each check establishes and why the original runner still has work to do after compilation.

> [!summary]
> Fifteen semantic tests passed in both CTK checking modes. The policy matched 264 source vectors and 111 unforced decisions in archived Spark traces. Observation and compiled execution each reproduced the common execution fields in all 303 recorded rounds. A finite probability check, a policy comparison and a GPU replay answer different questions.

## The contract of a fixed proposal

A draft proposes token $d$. A target model defines the conditional probability $p(y)$ of the next token. To keep verifying the block, we need to know both the token and whether it equals the proposal. The caller can read a second prediction only if the first token agreed with the input history used to compute that prediction.

In the finite model, each state contains a binary history and a sign. A positive sign means the proposal matched. A negative sign means the verifier took the correction branch. Ordinary generation ignores the sign. A program that checks the sign in its next operation can distinguish two states with identical history. This makes equality of transition probabilities over the signed states a stronger test than equality of final transcripts alone.

For a proposal distribution concentrated at $d$, the joint probability of a draft and a target result has only one nonzero row. The target marginal determines every entry. An implementation can draw once from the target distribution and set the flag by comparison. At a fair binary root with fixed draft zero, the transition produces `+0` and `-1` with one half probability each. On a match the interpreter may execute another operation. On a miss the correction has already been appended.

## How the compiler implements that argument

The TypeScript code in `tools/decoding-compiler/calculus/` uses Compiler Toolkit at the pinned Git submodule revision `77ed3c7d`. The source language represents a proposal, a joint distribution and two continuation plans. Verifying the single-assignment structure checks that operands have definitions. A separate semantic pass checks what those definitions denote. A proposal passed directly where a joint distribution is required fails that check.

The source represents a point proposal with a literal probability of zero or one for the binary token one. The matrix lowering examines that literal.

```typescript
const d = v.args[0]
if (d.is('draft') && (d.p === '0' || d.p === '1'))
    return b.fixedDraw(d.p)
return b.sum(b.common(q), b.residual(q))
```

The final branch handles a stochastic proposal. Consider a draft and target that both assign probability one half to either token. A coupling that always sets the output equal to the draft is correct and matches every time. Independent draws match half the time. Replacing the general branch with the fixed-candidate rule would change the program's behavior, even if it preserved the one-token output frequencies. The new test checks both deterministic literals and the stochastic example.

### Checking the result after lowering

The interpreter represents probabilities as ratios of integers. It compares the source and matrix programs on every entry in the finite state space, including both values of the auxiliary sign. There are $2(1+2+4+8+16)=62$ entries through four binary tokens. The comparison catches changes in the exit flag that would disappear if we examined text alone.

The generator also constructs a verification chain for every proposal prefix observable at that horizon. Starting with the bonus draw, it builds the chain backwards. A match executes the remainder and a rejection stops after the correction. For each possible positive width after clamping, it checks the corresponding finite chain. A width of one has no drafts. A width of five already fills the four-token observation horizon. Consequently only $1+2+4+8+16=31$ distinct binary proposal prefixes need to be checked in this model.

For each chain the local conservation test compares probability flowing to a child prefix with the probability of continuing at its parent times the target conditional probability. The suite separately examines 18,564 candidate rows at a fair root and accepts 19. A private continuation example demonstrates that two individually biased operations can compose correctly. Replacing the intermediate obligation with ordinary completion is rejected.

The finite result has a precise scope. It concerns the interpreter's binary conditionals, finite horizon and observer. The real device has a larger vocabulary, floating-point evaluation, seeded draws and recurrent state. The compiler uses an existing fused implementation for that execution. Its correspondence to the finite operation is an assumption tested through the benchmark.

## Proving readiness before choosing a width

The policy receives a moving average of recently matched drafts and the number of ready rows. Eight input rows are available after the ordinary proposal has completed. A successful history extension supplies more. The compiler propagates a lower bound on readiness down the decision tree.

```mermaid
flowchart TD
    E["Eight rows ready"] --> A{"At least sixteen?"}
    A -->|Yes| B["Request sixteen"]
    A -->|No| C{"At least twelve?"}
    C -->|Yes| D["Request twelve"]
    C -->|No| F{"Recent matches below 2.15?"}
    F -->|Yes| G["Request four"]
    F -->|No| H["Request eight"]
```

The moving average is useful for cost prediction. It provides no evidence about initialized buffers. A negative test selects sixteen rows when acceptance is low without checking an extension. All literals are supported widths, but the path to sixteen establishes only eight ready rows. The compiler rejects the program before generating Rust.

The policy interpreter rounds comparison inputs to FP32. Tests transfer values by their bit patterns, including adjacent values around 2.15, signed zeros, infinities and a NaN. For each of 33 extension values the generator records eight expected decisions. The Rust test compares the native and generated results at 34 positions around a synthetic budget of 32. This gives 8,976 checks of how policy selection interacts with the actual host function `verify_span`.

## The last decision belongs to the runner

The generated plan contains the requested width, actual width and attention mode. Before the indexer boundary the execution width is bounded by the remaining short-context rows. At the boundary the long-context path becomes eligible. The mode therefore matters even when two actual widths agree.

The existing `run_df2_round` uses width, context mode and head to select a CUDA graph. A width of three uses a direct launch. In either path the backend performs target evaluation, acceptance, recurrent updates and next-proposal preparation as a unit. Keeping this operation intact avoids adding synchronization to a graph whose inputs and output locations already have established lifetimes.

We ran the instrumented benchmark twice. In observation mode the native action executes after a comparison with the generated plan. A disagreement stops the experiment at the decision point. In compiled mode the generated plan drives the launch. The normal server continues to use the original policy.

| Check | Result | Interpretation |
|---|---:|---|
| Archived natural decisions | 111 matched | The source interpreter recovers native requests. |
| Forced cases in each GPU run | 192 passed | Injected blocks cover stops and rejections. |
| Recorded rounds in each GPU run | 303 matched | All common execution fields agree after excluding the clocks and the new forced marker. |
| Append checks in each run | 4 passed | Restored and clean outputs agree for both prompt lengths and sampling modes. |

The forced blocks must be counted separately. A test that supplies fifteen known draft IDs has already chosen a width. It tells us about verification and state updates. Only the unforced rows test which width the controller chose.

## Reproducing the comparison

The code commit is `76edc00` and the evidence commit is `b32be3c`. From the checkout run the commands below with the submodule initialized.

```bash
node tools/decoding-compiler/calculus/test.ts
node tools/decoding-compiler/compile.mjs --check \
  --replay ttmp/2026/12/19/DC-001*/scripts/dc1-qual.log
cargo test --locked -p cuda --lib round_tests
python3 ttmp/2026/12/19/DC-002*/scripts/01-compare.py \
  ttmp/2026/12/19/DC-001*/scripts/dc1-qual.log \
  ttmp/2026/12/19/DC-002*/scripts/{observe,compiled}.log
```

The GPU command is the DC-001 invocation with `--round-policy observe`, then `--round-policy compiled`. Both ran on the same Spark with a 4,096 context and a 512-token chunk. Comparing throughput between these records and the earlier study would be misleading because two resident services had stopped between studies. The scheduling experiment should time all alternatives in one process with identical workload order controls.

The useful outcome is a controlled substitution point. We can now change which valid width the program requests and attribute any difference in target IDs, throughput or delivery latency to a specific experiment. We also have a way to reject a proposed decision before it reads beyond the available draft.

## Sources and reproduction

The source checkout is `/home/manuel/code/others/llms/lunatic-local`, branch `research/decoding-compiler`. The experiment record, executable checks and investigation diary are in `ttmp/2026/12/19/DC-002--compile-checked-decoding-rounds-with-ctk-and-rust/`.

[[PROJECT REPORT - DC-001 - How Qwen4 resumes after a speculative stop]]
