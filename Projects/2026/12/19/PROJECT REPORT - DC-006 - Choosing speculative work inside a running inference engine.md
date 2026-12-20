---
title: "Choosing speculative work inside a running inference engine"
aliases: ["Programmable inference DC-006"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "65e7a27"
source_ticket: DC-006
---

# Choosing speculative work inside a running inference engine

A decoding policy determines which work the GPU performs before the next token reaches the caller. We can now replace that policy on a running Qwen4 server. The central correctness question is whether the replacement changes only execution cost or also changes the answer.

> [!summary]
> The loaded baseline reproduced 303 recorded rounds. On one 64-token workload a confidence policy reduced the number of verification rounds from 18 to 17. Forcing two-slot ordinary execution changed both greedy answers. The last result limits the use of batch switching when output reproducibility is required.

## How the decision arises

A speculative round starts with a token that the target model has already chosen. The draft supplies additional input IDs. The verifier processes the anchor and some of these IDs together. Each row predicts a successor. A matching successor permits the engine to retain another input. At the first disagreement the engine must use its target prediction and discard subsequent predictions. When the draft matches throughout, the last prediction supplies another output.

The time cost of an extra row depends on how the backend computes the block. The expected benefit depends on the probability that the row survives all earlier comparisons. A policy that increases width can increase work on every round while helping only on rounds with long matches. An appropriate measurement sums elapsed time and delivered tokens across the request. An average of per-round token rates would give short and long rounds the same weight.

Three code sites have different information.

- The proposer in `crates/cuda/src/qwen4_runner.rs` knows whether DFlash is loaded, whether the sampling mode is supported and whether the study explicitly requires ordinary decoding. A selector can choose plain generation when speculation is available.
- The width site knows how many initialized rows are available. The engine also owns the context bound and the short-context attention decision. A width requested by a program is an input to this planning step.
- The multi-slot queue in `crates/serve/src/lib.rs` knows which requests are still active. It can establish whether every row is greedy, whether the cooldown permits speculative execution and whether the CUDA runner has sufficient capacity.

The model-side path in `crates/model/src/qwen4_gpu.rs` has another choice involving retrieval and neural proposals. Pending MTP state belongs to that backend. A change of proposal source must account for this state before subsequent proposals consume it.

## An action and its authority

The compiler in `tools/decoding-compiler/programs.mjs` accepts an action literal. The artifact verifier checks the vocabulary for the named hook. The runner constructs the currently legal subset each time. The following example is the decision part of `native.ts`.

```ts
on("select_verify_width", r => {
  if (r.has(16)) return r.pick(16)
  if (r.has(12)) return r.pick(12)
  if (r.ema < 2.15) return r.pick(4)
  return r.pick(8)
})
```

The threshold comes from the existing baseline. This example tests whether the interface can express the current behavior. Its value has no claim to optimality. The same syntax permits a shadow trial. The engine records a proposed action and continues with its own choice. Comparing logged proposals against the native action measures agreement along the native execution history. A live policy can cause subsequent drafts and history to differ, so shadow data alone cannot estimate its end-to-end cost.

The `Session::select` implementation in `crates/inference-programs/src/lib.rs` records the native, proposed and applied action together. A proposal outside the menu falls back to native. Resolution occurs synchronously while the engine owns the current slot. No action is retained for a later assignment of that slot. A request captures its program revision at admission. The grouped scheduler uses the active selector only when the participants agree on its revision. The queue continues to own admission and aging.

The final launch may still be shorter than the applied width. In the archived replay, natural choices included 40 widths of sixteen, 63 of eight and eight of four. Some choices encounter a prompt or context boundary. Comparing only GPU row counts to the program's chosen integers would incorrectly classify a legitimate clamp as a compiler error.

## Experiments on the GB10

The first experiment replayed 111 natural choices. The second installed the artifact in `perf_qwen4_cuda` and ran the forced-round suite. The DC-001 checker found 192 forced first rounds, 88 partial deliveries and a maximum difference of 15 between production and delivery. The DC-002 comparison against the archived reference matched 196 cases containing 303 rounds. This exercises the retained position and later replay as well as the current output. The raw file is `scripts/qual.log`.

The next experiment used the loopback server, the same loaded model, a fixed Python priority queue prompt, greedy sampling and a limit of 64 generated tokens. Each row summarizes three HTTP completions. The completion count and normalized message hash agreed for every row.

| Program | Decisions per request | Median ms |
| --- | ---: | ---: |
| Loaded baseline | 18 | 505.29 |
| Confidence | 17 | 437.25 |
| Distinct expert estimate | 17 | 436.14 |
| Grouped work estimate | 17 | 439.05 |
| Shadow baseline | 18 | 498.49 |
| Ordinary proposer | 1 | 1086.25 |

The ordinary proposer makes one request-level decision. The other rows count verification decisions. Confidence and both expert estimates produced the same aggregate choice counts. Their close timings cannot identify a benefit from estimating expert work. The workload was narrow and the trials were ordered. Even the difference between loaded and shadow baseline gives a reason to repeat the experiment across randomized prompt orders before drawing a throughput conclusion.

## A counterexample to scheduling equivalence

`scripts/batch6.py` issues two concurrent greedy requests for different algorithms. In the repeated test the control hashes began with `cf2db33c` and `1172fff7`. The forced ordinary outputs began with `2d6457d1` and `cf87e01b`. Both modes reproduced their own hashes on repetition. The scheduler counted 126 decisions with native speculative execution and an applied ordinary step. Every request returned 64 tokens.

This observation establishes a visible difference. The logs do not isolate a cause. A useful follow-up records active slot membership, input positions and the two largest logits at the first differing token. Comparing those values under fixed grouping can distinguish changes in numerical ranking from changes in state retention. Until then the batch selector is an explicit experiment. The single-slot comparison provides no guarantee for this mode.

The model-side experiment also remains open on physical hardware. The local Vulkan compiler rejected the integer dot product extension in the existing `gemv_l4t` shader. The CUDA results therefore establish coverage for the Spark implementation only.

## Source and further reading

The source for this study is `/home/manuel/code/others/llms/lunatic-local` at `65e7a27` on `research/decoding-compiler`. The ticket at `ttmp/2026/12/19/DC-006--programmable-speculation-and-execution-scheduling` contains the implementation guide, diary and reproducible exercises. The preceding report is [[PROJECT REPORT - DC-005 - Counting GPU predictions and delivered outputs with live inference probes]].
