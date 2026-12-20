---
title: "Defining the sampling distribution for speculative verification"
aliases: ["Programmable inference DC-007"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "b202fed"
source_ticket: DC-007
---

# Defining the sampling distribution for speculative verification

A program that changes a score changes the target distribution. To evaluate that program we need to compare ordinary and speculative execution under the same rule. We can now make that comparison with a running Qwen4 CUDA server and an independent set of small FP32 tests.

> [!summary]
> The FP32 reproducer went from 26,806 forbidden results to zero in 100,000 draws. Three CUDA programs each passed 192 forced cases. On the alternating-token task the draft increased median latency from 1,051 to 1,434 ms.

## A two-token test

Suppose the scores are zero and negative one, with temperature one, top-k two, top-p one and min-p one half. Relative to the largest unnormalized weight the two weights are 1 and exp(−1), approximately 0.368. A relative floor of 0.5 excludes the second token. The resulting distribution has exactly one element. A single occurrence of the second token is sufficient to disprove correct filtering.

The original reproducer in `scripts/01-filter.rs` exercised two implementations. The ordinary FP32 draw used `target_distribution`. The verification function built its own candidate list and omitted the relative floor. This explains the observed frequency near 0.269, the probability obtained by dividing exp(−1) by 1 + exp(−1). After the change, both functions use `sample`. The same script produced zero excluded IDs in 100,000 iterations.

For a deterministic candidate d the verifier can draw X from the full target, accept when X equals d, and use X as the correction otherwise. The probability of acceptance is p(d). Given rejection, the correction probability at another token i is p(i) divided by 1 − p(d). Combining the cases yields p(i) for every i. The construction also preserves the ordinary sampler's sequence of random draws, including its greedy behavior. It applies to the fixed proposal interface in `crates/model/src/sample.rs`. Random proposal distributions with a different coupling require their own analysis.

## The programmable distribution

The new `before_sample` hook exposes the logical index, previous ID and requested parameters. It provides a finite list of score changes and a choice of a post-filter weighting operation. The following program deliberately makes unconstrained language modeling a poor predictor of its outputs.

```ts
on("before_sample", s => {
  s.temperature(0)
  s.bias(32, 100)
  s.bias(33, 90)
  if (s.index > 0) s.mask(s.previous_id)
})
```

The bias magnitudes in this fixture are experimental inputs. They favor two specific vocabulary entries on this checkpoint. The mask removes the immediately preceding choice. A large bias alone cannot prove a universal ordering over arbitrary model scores. The mask is the part that enforces exclusion.

The engine applies sparse edits in source order, determines the eligible candidates and computes the temperature-scaled weights. It applies the relative floor and nucleus rule, then optionally squares the retained weights and renormalizes them. For example, weights 3 and 1 imply probabilities 0.75 and 0.25. Squaring and normalizing gives 9/10 and 1/10. Moving this operation ahead of nucleus selection could remove a token from the support. `crates/model/src/program_sample.rs` tests the 0.9 result, greedy exclusion and the empty-set condition.

The CPU API uses the existing FP32 distribution builder with its 64-candidate maximum. The CUDA implementation retains its own selection algorithm, including a shortlist of at most 256 and a low-temperature greedy shortcut. A meaningful seeded comparison holds backend, controls and program constant. CPU and GPU random streams and candidate limits differ.

## Projecting a prefix

Let t be the number of outputs already produced. Input row zero contains the last confirmed token. Input row j for j greater than zero contains a draft token. If row j is ever used, every prior proposal needed to reach it must have matched. Its previous ID is therefore exactly the token stored in input row j. This conditional statement permits parallel evaluation.

```text
for j in rows:
    index = t + j
    previous = block[j]
    rule[j] = transform(index, previous, request_controls)
    random_input[j] = sample_seed(request_seed, index)
run_target_head(rows, rule, random_input)
retain_through_first_disagreement()
```

Tentative rows cannot update state, counters or event streams through the transform. The runtime verifies this restriction before attachment. Discarding a suffix therefore discards its hypothetical history. The next call reconstructs the view from the actual predecessor. The request's first draw uses the last prompt ID as predecessor and index zero. A one-token ordinary continuation uses the same procedure. The interpreter's call count includes hypothetical rows, while output accounting belongs to the existing resolution hooks.

## Getting data into a CUDA graph

`prepare_sample_rows` in `crates/cuda/src/qwen4_runner.rs` packs four controls, a weighting flag, a count and a sequence of ID and adjustment pairs. The instruction limit bounds the number of pairs. The runner allocates mapped memory on first use and retains its address across launches. A separate verification head distinguishes graphs that refer to this storage. The engine writes new contents between synchronized rounds.

`q4_program_sample` in `crates/cuda/cu/inkling2_mtp.cu` specializes the existing sampler. One thread applies edits to the row's private FP32 scores. The block synchronizes before the maximum reduction. Edited greedy requests also require these materialized scores because removing the maximum may reveal any other entry. After filtering, the kernel uses the selected weighting operation in both the total mass and cumulative draw. The CPU receives the token IDs through the normal generation path.

A separate problem appeared at HTTP admission. Incoming temperature zero had caused the service to discard the seed. The square fixture sets temperature to 0.8 regardless of the original value. Before the fix, requests with seed 42 and different original temperatures produced different hashes. After delaying the greedy shortcut until the program revision was pinned, both produced `04efeb01b4118115`. The live script checks that condition.

## Qualification and cost

The forced-round harness constructs an ordinary oracle under the active rule and forces agreements and disagreements at known offsets. Each of the three program runs covered 192 cases including 88 partial first rounds. It also checked continuation after rejection and replay from an appended prompt. The HTTP exercise compared output lengths 1, 7 and 64 with incoming temperatures zero and 0.8. All 24 pairs across the three programs and control matched.

| Rule and incoming temperature | With draft, ms | Ordinary, ms |
| --- | ---: | ---: |
| Control, 0 | 483.26 | 1035.69 |
| Mask, 0 | 1434.16 | 1051.16 |
| Previous-token penalty and filters, 0.8 | 523.04 | 1060.17 |
| Squared weights, 0.8 | 563.35 | 1061.42 |

These are medians of three warm 64-token HTTP calls per cell. See `scripts/spark.log` for individual observations. The mask forces a sequence poorly predicted by the learned draft. Extra verification work can then exceed the cost of ordinary execution. Timing alone cannot separate changes in match rate from head overhead. The next experiment should hold the transformed target fixed and measure delivered tokens per verified row before changing the proposer. Longer history, FP16 and multi-slot sampling need separate qualification.

## Source and further reading

The source for this study is `/home/manuel/code/others/llms/lunatic-local` at `b202fed` on `research/decoding-compiler`. The ticket at `ttmp/2026/12/19/DC-007--programmable-sampling-and-inference-semantics` contains the implementation guide, diary and reproducible exercises. The preceding report is [[PROJECT REPORT - DC-006 - Choosing speculative work inside a running inference engine]].
