---
title: "What draft confidence and expert routing buy on DGX Spark"
aliases: ["Decoding compiler DC-003"]
tags: [project, project-report, inference, cuda, compiler-toolkit, speculative-decoding]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
source_ticket: DC-003
---

# What draft confidence and expert routing buy on DGX Spark

A compiler reproduces the engine's own scheduling rule and appears to improve throughput by 17.49%. Both implementations emit identical token IDs. Before accepting that result, compare the number of verification rounds. On the first prose trial the original implementation took 53 rounds and the generated implementation took 51. The two implementations had been given different execution histories.

This report examines how to measure a compiler for speculative decoding when the drafter itself maintains state. The experiment compares ten ways of executing the same sampled requests on one DGX Spark. It separates three questions. Does the compiler preserve the original decisions? Can current draft confidence improve on recent acceptance? Does an estimate of additional expert work improve on confidence alone?

> [!summary]
> The corrected run matched ordinary token IDs on 90 requests, including 30 warmups. The generated baseline reproduced the native width sequences. Confidence improved aggregate throughput by 2.26%, with most of the improvement on code. The two expert predictors selected identical sequences. Keep the native default.

## What width buys

Qwen4's single-slot DFlash runner starts with an anchor and seven proposed tokens. A four-row target call can verify three of those drafts and supply a correction or bonus. An eight-row call can evaluate the entire original proposal. If a mismatch occurs in the first three predictions, both calls produce the same number of tokens. An eight-row call pays for additional rows even when the first draft is wrong.

Let $a_i$ be the conditional probability of matching draft $i$ given that every earlier draft matched. The probability of reaching at least $i$ consecutive matches is the product of the first $i$ conditionals. The expected number of additional tokens available at width eight is

$$
\Delta N = \sum_{i=4}^{7}\prod_{j=1}^{i}a_j.
$$

This expression assumes room to finish the block. At the output cap, some of the predicted progress may be discarded. The live trial measures actual deliveries, including this effect.

The target match probabilities are unknown at decision time. The CUDA selector already computes a set of corrected draft scores. For the chosen candidate it can return a confidence estimate by subtracting the maximum, exponentiating the other scores and normalizing over the shortlist of sixteen. This is a relative probability within the draft candidates. Target sampling and its filters can produce a different distribution. The controller uses this quantity as a predictor.

## How the earlier Spark work informed the experiment

GB10-041 recorded proposals at fixed starting histories and reconstructed how many tokens a shorter call would have delivered at each start. With width-eight progress $n$, the shorter result is bounded by $\min(n,4)$. The recorded graph costs were 24.6492 and 29.72104 milliseconds. Fitting on the first group gave a cutoff of about 1.6287 expected additional tokens for choosing eight rows.

| Historical group | Eligible starts | Acceptance history | Confidence | Separate cutoffs by history |
|---|---:|---:|---:|---:|
| Fit | 5,294 | 102.97 | 107.53 | 107.49 |
| Test | 5,216 | 103.09 | 107.11 | 107.05 |
| Longer continuation | 7,584 | 100.75 | 104.71 | 104.56 |

These are modeled positions per second. Splitting the training observations at the engine's recent-acceptance threshold of 2.15 gave two fitted cutoffs, approximately 1.629 and 1.722. It changed only 26 decisions on the test group and 59 on the longer continuation. The simpler rule won on both. We retained its original threshold for the live experiment.

There is a limit to this calculation. A shorter block changes the starting history of the next call. That alters the next proposal, available history extensions and acceptance statistic. Even a perfect reconstruction of the first decision leaves the remainder of the trajectory unobserved. A live comparison must time a complete request under each policy.

## Collecting confidence in a captured graph

The first proposal is submitted during generation setup. Subsequent proposals are prepared inside the previous verification graph. Both paths must write the same seven-element host-mapped buffer. A buffer populated only during setup would leave the controller repeatedly scoring the first proposal.

```mermaid
flowchart TD
    A["Submit first proposal"] --> B["Synchronize existing stream"]
    B --> C["Read seven scores and proposal IDs"]
    C --> D["Select a ready width and clamp at the indexer boundary"]
    D --> E["Run target and commit result"]
    E --> F["Prepare next draft and overwrite confidence buffer"]
    F --> B
```

CUDA graph capture binds the addresses supplied to the kernels. A native graph captured with a null confidence pointer cannot populate the buffer simply because a later request wants those values. The runner allocates the output once on demand and keys the graph cache by width, attention mode, target head and whether the confidence output is bound. Two policies can share a graph if they use the same stable buffer and binding mode.

The host reads the values after the existing synchronization. No extra stream wait is needed. The CPU timer covers proposal inspection, history extension and width choice. The cost of producing confidence on the GPU is included in end-to-end time. Measuring only the CPU branch would omit that work.

## Predicting how much expert work a wider call requires

In a mixture-of-experts layer, eight input rows may select many of the same experts. Let $n_e$ count assignments to expert $e$. The earlier GB10-028 instrumentation recorded both the number of distinct active experts and the number of groups of up to eight assignments required by the profiled kernel.

$$
U=\sum_e [n_e>0],\qquad G=\sum_e\left\lceil n_e/8\right\rceil.
$$

For four or eight rows, a particular expert receives at most eight assignments. Consequently $U=G$. A sixteen-row block can send nine or more rows to one expert and require a second group. The distinction between the two labels is observable in the historical wide blocks.

| Width | Recorded blocks | Mean repeated IDs | Distinct experts per layer | Groups per layer |
|---:|---:|---:|---:|---:|
| 4 | 244 | 0.057 | 19.46 | 19.46 |
| 8 | 106 | 0.425 | 34.52 | 34.52 |
| 12 | 1 | 3.000 | 46.65 | 46.90 |
| 16 | 215 | 2.940 | 57.07 | 58.10 |

To obtain an inexpensive feature, count each input whose token ID has already appeared in this block. This value is available before the target forward pass. The fit subtracts each width's mean from both the repetition count and the work label, then estimates one common slope across widths. That controls for the higher base cost of long blocks and allows the wide observations to influence the slope. Fitting an independent model to the single twelve-row observation would provide essentially no information.

The fitted change per repeated ID was −2.202 active experts or −2.090 groups per layer. The association is observational. Repetition can correlate with prompt type, and the same ID can have very different hidden states in different contexts.

### Turning the estimate into a decision

Let $r$ count repeated IDs among the four additional positions, looking back through the entire block. The fitted difference of mean repetition counts between eight and four rows is about 0.367. Divide the fitted slope by the mean increase in work between the two widths. The resulting coefficients are −0.1462 for distinct experts and −0.1388 for groups. The policy computes

$$
C(r) = 1 + \beta(r-0.367), \qquad S=\Delta N/C(r).
$$

It applies the confidence cutoff to $S$. With no repeated IDs the estimated cost exceeds one, so selecting eight rows requires stronger confidence. Repetitions reduce the estimate. The compiler checks that both endpoints of the possible count range give positive finite costs. The affine function is then positive throughout that range.

This scaling assumes the change in grouped work is informative about incremental time. It does not account directly for residency, dispatch changes or overlap. The policy keeps the native twelve- and sixteen-row history extensions. It never changes an expert selected by the target.

## Why the first benchmark was rejected

The pilot used a separate warmup followed by three evaluation prompts. All 70 token sequences matched, including warmups. Yet the first prose comparison produced unequal width sequences, and the first native code run took 1,582 ms against 1,124 ms for its compiled equivalent. In reverse order those times were 1,133 and 1,123 ms. An aggregate comparison would have credited the compiler for much of this difference.

In `qwen4_dflash2.rs`, the reset operation clears the draft attention rings. The dynamic vocabulary updated by `note_tokens_async` persists. Later arms can therefore encounter a different shortlist. Graph creation and other first-use costs also depend on order. The pilot does not isolate how much each mechanism contributed.

We repeated the study with one full warmup per arm and prompt. The prompt checkpoint was reset for each request. The draft shortlist and graphs stayed warm. Each prompt then ran in forward and reverse arm order. The harness required the native and generated sequences of verification widths to agree across both measured passes. This condition held. The result describes a repeated workload with warm process state. It cannot be extrapolated to cold startup.

## Results on the DGX Spark

The three evaluation prompts requested a Python priority queue, repetitive JSON shipment records and a technical discussion of daylight. None was used to fit the policies. Each arm delivered 128 tokens per prompt in each order, or 768 measured tokens. Total throughput divides those tokens by the sum of request times. The interval statistic uses the nearest-rank 95th percentile of gaps between consecutive delivered callbacks, excluding the first token. Several callbacks from one block can be almost simultaneous.

| Policy | Delivered tokens/s | Relative to native | p95 gap, ms | Mean host control, ns/round |
|---|---:|---:|---:|---:|
| Ordinary | 57.948 | −57.00% | 17.246 | n/a |
| Native | 134.775 | baseline | 28.537 | 73 |
| Generated native | 134.495 | −0.21% | 28.514 | 70 |
| Cap at 4 | 114.474 | −15.06% | 25.294 | 73 |
| Cap at 8 | 125.563 | −6.84% | 29.463 | 66 |
| Cap at 12 | 128.708 | −4.50% | 29.453 | 76 |
| Cap at 16 | 131.762 | −2.24% | 29.394 | 68 |
| Confidence | 137.827 | +2.26% | 26.176 | 110 |
| Distinct estimate | 137.758 | +2.21% | 27.338 | 111 |
| Group estimate | 137.775 | +2.23% | 27.286 | 109 |

A fixed cap means the largest ready supported width no larger than that cap. For example, a sixteen-row cap still selects eight when no extension is ready. The measured time includes prefill, scheduling, feature collection, target computation and callbacks. It excludes explicit reset, model loading and log serialization.

### Which workload changed the conclusion?

| Workload | Native tokens/s | Confidence tokens/s | Change | Explanation from measured widths |
|---|---:|---:|---:|---|
| Code | 113.239 | 120.073 | +6.04% | Eight-row launches fell from 38 to 12 across the two passes. |
| Records | 307.396 | 303.415 | −1.30% | Both policies took eighteen sixteen-row rounds. |
| Prose | 98.278 | 98.597 | +0.32% | Both took 102 rounds, with different width mixtures. |

Code accounted for most of the improvement. Even there, the eight-row cap reached 121.560 tokens/s. It performed worse on the other two workloads. A single aggregate rate conceals this dependence on prompt structure.

The two cost predictors produced exactly the same width sequence as each other for each measured request. Their small timing difference cannot demonstrate an advantage for either predictor. Their decisions differed from confidence on code and prose but yielded no aggregate improvement. At the level of all three prompts combined, even the totals by width were identical across the three adaptive variants. Looking at individual sequences is essential.

## Deployment decision

Keep the native controller. The experiment supports generated selection as a practical research interface. It provides insufficient evidence to recommend enabling a different policy by default. The proposal asks for a 5% throughput improvement and an additional 3% from route information. Neither point estimate reached the relevant target. One forward and reverse pair on each of three prompts cannot establish a reliable lower confidence bound for a broader workload.

All three adaptive controllers also passed 192 forced cases each in the earlier qualification harness. The current evidence supports the tested output behavior, including the indexer transition, but remains limited to one checkpoint configuration, one Spark and the tested histories. An evaluation of novel vocabulary should isolate the initial shortlist independently of the model's recurrent state.

## Running the study

The implementation is `d7caf05` and the evidence is `0a3d1c4`. The live command uses the sampled parity configuration with seed 7632647173703958409, temperature 0.6, top-k 20, top-p 0.95 and min-p zero.

```bash
target/release/perf_qwen4_cuda --model ../q4 --draft ../draft \
  --ctx 4096 --chunk 512 --study-policies --iters 128
bash ttmp/2026/12/19/DC-003*/scripts/01-reproduce.sh
```

The second command uses NumPy and the pinned Tulip history at `46f3d82`. It reproduces the earlier policy comparison, fits the route coefficients, checks the generated sources and reduces the recorded GPU results. The corrected run is `dc3-warm.log`. The rejected pilot remains in `dc3-panel.log`. The existing Qwen4 service stayed available on the Spark, so these timings describe a shared machine.

## Sources and reproduction

The source checkout is `/home/manuel/code/others/llms/lunatic-local`, branch `research/decoding-compiler`. The experiment record, executable checks and investigation diary are in `ttmp/2026/12/19/DC-003--measure-adaptive-verification-and-expert-costs-on-spark/`.

[[PROJECT REPORT - DC-002 - Compiling a checked DFlash decision into Rust]]
