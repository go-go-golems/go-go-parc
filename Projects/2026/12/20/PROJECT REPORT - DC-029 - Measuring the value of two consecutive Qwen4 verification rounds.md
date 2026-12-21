---
title: "Measuring the value of two consecutive Qwen4 verification rounds"
aliases: ["Programmable inference DC-029", "Can a GPU continuation speed up DFlash2?"]
tags: [project, project-report, inference, speculative-decoding, compilers, cuda, profiling]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "dbd1f03"
source_ticket: DC-029
---

# Measuring the value of two consecutive Qwen4 verification rounds

A worker running Qwen4 on one NVIDIA GB10 waits for the device after every speculative verification round. In a trace, that stream synchronization can account for most of the time in the CPU loop. What would happen to throughput if we could skip half of those waits?

We can answer a useful part of that question without changing the model. Consider a pair of consecutive rounds with known input and output IDs. Keep all the device work for both rounds, including the target forward passes. Suppose that the second round could start the instant the first finished. The interval between those two device times is the largest saving that removing that transition could explain. The CPU time spent waiting for the first forward pass is already accounted for by the execution of that pass.

> [!summary] Decision
> In 652 pairs at fixed width four, the total delay before the second graphs was 11.496 milliseconds across 31.223 seconds of decoding. Removing the entire delay would increase throughput by at most 0.0368 percent at fixed work. The measured opportunity falls well below the three percent target. We retained single-round replay.

## The boundary in an actual decoding loop

A DFlash2 **proposal** is a sequence of candidate tokens. The larger target model verifies several candidates with a single forward pass. The first input to that pass is the **anchor**, the most recent output token. In the single-slot runner it normally has already been delivered. Its effect as an input still needs to enter the target state. A width of four gives the target one anchor and three proposals.

Consider a cursor at position 43. These are the values before and after a partial match.

| Input position | 43 | 44 | 45 | 46 |
|---|---:|---:|---:|---:|
| Target input | 10 | 20 | 30 | 40 |
| Target next-token choice | 20 | 99 | 7 | 8 |
| Proposal to compare | 20 | 30 | 40 | none |
| Retain the input row | yes | yes | no | no |
| Produce an output | 20 | 99 | none | none |

The first comparison succeeds. The next comparison fails. The accepted prefix therefore has length one. The target supplies 99 as the correction. The two retained inputs are 10 and 20, and the outputs are 20 and 99. The next pass starts at 45 with anchor 99. An implementation that instead appends both outputs to the committed input history will process the wrong sequence at the next boundary.

If $m$ proposals match, the device produces $m+1$ tokens, including a correcting or bonus draw. The write cursor advances by $m+1$ rows. The callback can deliver fewer than $m+1$ IDs when a request reaches its limit or a client disconnects. DC-029's checks distinguish this delivery count from physical progress.

Read `launch_df2_round` in `crates/cuda/src/qwen4_runner.rs` alongside `q4_df2_accept_advance` in `crates/cuda/cu/qwen4_dflash2.cu`. The existing graph already performs the following work.

```text
                     one verification graph
    +----------------------------------------------------------+
    | target forward -> choose IDs -> accept and advance        |
    |                  -> commit retained recurrent state      |
    |                  -> update token and draft histories     |
    |                  -> propose the next block               |
    +----------------------------------------------------------+
                                |
                   mapped result and fence
                                |
          check progress, deliver, resolve next width
                                |
                         launch next graph
```

A CUDA graph records device operations and their dependencies for reuse. The runner caches graphs for the common widths of 4, 8, 12 and 16. For a warmed request, the host generally submits one graph per verification round. The graph also prepares the next proposal. An implementation that moves the acceptance comparison to CUDA would reproduce work already in this graph.

A single completion has bounded storage. In the mapped result, word zero carries the produced count, subsequent words carry output IDs, and word 63 carries the next cursor. The worker checks the completed advance and updates host history before reusing these addresses. A second graph submitted immediately to the same storage could overwrite the only copy of the first completion. A genuine continuation requires a distinct destination and preservation of the first retained input sequence.

## Defining a measurement that isolates a transition

Let $T$ denote the time from the first delivery of a request until generation returns. Let $s_i$ and $e_i$ denote the device start and end of verification graph $i$, in order. For $i>0$, the gap before graph $i$ is $g_i=s_i-e_{i-1}$. Number the graphs from zero. When we combine disjoint adjacent pairs starting at zero, only the gaps before odd-numbered graphs can disappear.

$$
H_{2}=\sum_{i\in\{1,3,5,\ldots\}} g_i
\qquad
G_{2}=\frac{T}{T-H_{2}}-1=\frac{H_{2}}{T-H_{2}}.
$$

Each sum restarts at a request boundary. A request with five rounds can remove the gaps before rounds one and three. Its fifth round has no partner. A single-round request contributes time to the denominator and zero savings to the numerator. The reducer adds nanoseconds across requests before computing the ratio. This measures a fixed amount of work and avoids giving a short request the same influence as a long one.

The same formula gives a feasibility condition. A target throughput gain of $p$ requires $H/T$ of at least $p/(1+p)$. DC-010 used three percent as the research target for this change. That requires a removable share of $3/103$, approximately 2.913 percent. This is a decision criterion for this experiment. It has no special status as an engineering threshold for other workloads.

The estimate is favorable to pairing. It assumes every pair is eligible, even if a width changes or the client refuses another token. It treats the complete charged interval as available, including any auxiliary work, and assigns no cost to saving another completion or delaying delivery. All conclusions concern an unchanged schedule of model operations. A different algorithm that reduces the number of target evaluations could improve throughput independently.

## Controls, clocks and exact comparisons

The earlier three-prompt trace contained 244 warmed graph executions. Pairing inside requests gave 120 pairs. Of these, 92 used equal realized widths. The gaps before second graphs totaled 2.522080 ms over 6,361.072366 ms of decoding. The implied gain was 0.039664 percent. A fresh control in [[PROJECT REPORT - DC-025 - Measuring Qwen4 from verification rounds to a working program]] charged all 244 gaps and found 5.082400 ms over 6,291.942983 ms. That more permissive calculation yielded about 0.081 percent.

Neither trace established the gap for an always-four policy. For this study I extended `perf_qwen4_cuda --study-gaps` with `--gap-prompts`, a file of pairs containing an identifier and the text of a first turn. The run script validates the benchmark file against DC-011's pinned digest and selects the thirteen held-out IDs. Each case runs with the native adaptive selector and with a requested width of four. The same tokenizer and chat template render each first turn. The run uses a single slot, a context capacity of 4,096, a prefill chunk of 512, the same Qwen4 target and DFlash2 draft, and greedy target draws.

Each request produces exactly 64 IDs except for the cancellation control. The benchmark keeps drawing through a stop ID. The HTTP benchmark honors stop IDs. A fixed-draw trace therefore measures a different quantity from an application completion, even when both begin with the same question. The post-first-token rate has 63 output intervals per full request.

Each combination of prompt and selector has seven passes. The first starts after a reset. A prime pass stabilizes repeated use of the prompt and draft vocabulary. The next four runs place marker-free and marked executions in both orders. The last pass refuses the first callback after prefill. The entire schedule runs under three conditions.

- **Graph replay** supplies the ordinary duration and an ordered stream of CUDA events when markers are enabled.
- **Direct submission** uses the same decisions with graph replay disabled. It detects changes in work or outputs introduced by capture.
- **Nsight Systems** records CUPTI device intervals and correlates graph execution with host launches. Its timings include profiler overhead, so its duration remains a separate denominator.

`crates/cuda/src/round_timing.rs` allocates events before generation. `Timeline::read` obtains elapsed device time only after synchronization. The profiler exporter from DC-010 identifies the producer preceding the first graph, then uses each prior graph end as the next ready time. It checks the stream and graph count. The DC-029 reducer joins by generation and round index and checks adjacent device timestamps.

For each aligned record the reducer compares prompt IDs, output IDs, requested and effective widths, context regime, matched and produced counts, retained input count, delivered count, physical anchor, and both cursor positions. Warm marked and unmarked runs must agree within a schedule. The two selectors are allowed to choose different schedules. Cold paths likewise remain separate. Matching text alone would hide an extra verification round. These records check physical advance and the final anchor, but cannot prove equivalence of every intermediate activation.

## Results on the thirteen first turns

There were 26 prompt and selector combinations, 182 generations in each of three conditions and 546 generations overall. The exporter identified 3,815 graph executions in the profiled condition, including setup and cancellations. Of those executions, 2,524 belonged to warmed measurements. For each selector there were 52 full warmed requests, half with stream markers.

The following rates use the interval after the first output. The first-output column is the median time from entry into the measured generation call. The callback interval is the 95th percentile over adjacent deliveries, including the short intervals between tokens produced by one verification batch. These times exclude model loading, tokenization, HTTP transport and rendering.

| Selector | Submission | Markers | Tokens/s | First output, ms | Callback p95, ms |
|---|---|---|---:|---:|---:|
| Native | Replay | Off | 109.330 | 3.036 | 28.387 |
| Native | Replay | On | 109.482 | 3.034 | 28.277 |
| Native | Direct | Off | 108.760 | 3.026 | 28.469 |
| Fixed four | Replay | Off | 104.449 | 3.036 | 24.313 |
| Fixed four | Replay | On | 104.653 | 3.032 | 24.152 |
| Fixed four | Direct | Off | 103.894 | 3.023 | 24.338 |

The native policy delivered more tokens per second. Width four had shorter long intervals between callbacks. The two metrics describe different parts of the interactive experience. The small difference between marked and unmarked rates is also significant for interpretation. Changes between these repeated measurements exceed the gain calculated for pairing. Subtracting two complete request durations would be a poor way to estimate the charged gap.

The profile provides the interval accounting below. A pair counts as equal-width when its two realized widths agree. We still give the hypothetical optimization credit for unequal-width pairs.

| Quantity | Native | Fixed four |
|---|---:|---:|
| Warm graph executions | 1,188 | 1,336 |
| Disjoint pairs | 576 | 652 |
| Equal-width pairs | 492 | 652 |
| Decode time, ms | 29,800.495523 | 31,223.014344 |
| Time before all graphs, ms | 23.630848 | 23.503776 |
| Time before second graphs, ms | 11.368960 | 11.496032 |
| Average saving available per pair, µs | 19.738 | 17.632 |
| Gain ceiling from pairs | 0.038165% | 0.036833% |
| Gain ceiling from every gap | 0.079360% | 0.075334% |

For the fixed-width schedule the calculation is

$$
G_2 = \frac{11.496032}{31223.014344-11.496032}
    \approx 0.00036833.
$$

Expressing the ratio as a percentage gives 0.036833 percent. The 17.632 microseconds per pair have a direct interpretation. If preserving two completion records and maintaining the intermediate state cost that much on average, those additions would consume the entire estimated saving.

A pooled estimate could obscure a particular question with unusual host delay. The reducer also takes the largest sum of *all* gaps from either the CUDA events or profiler for each case and divides it by that case's fastest marker-free replay. Even this deliberately favorable sensitivity test reached only 0.16006 percent of elapsed time for the native selector on question 122 and 0.09816 percent for fixed four on question 146. Both remain below the required removable share of 2.91262 percent.

## What the comparisons reveal about correctness

All corresponding generations agreed across the three conditions on their output IDs and recorded transition fields. The warmed outputs of the two selectors agreed on all thirteen prompts. The agreements are specific to these inputs, this checkpoint and the chosen greedy policy.

Only 23 of the 26 cold schedules agreed with their warmed counterparts. For questions 122, 156 and 342, the native path used 14, 26 and 28 rounds on the cold pass and 13, 25 and 27 rounds when warm. In each case the output IDs agreed. The state of the proposal process can change work even when the final text is identical. A benchmark that mixes these passes can misattribute a difference to graph submission.

The cancellation control exposes a second distinction. Each run receives the first output after prefill, then stops at the first delivery from the first verified block. The graph arm produced 36 additional undelivered IDs across the 26 cancellation cases. An interrupted request can have physically advanced past its delivered prefix even with only one round in flight. A continuation would have to account for a second physical completion if cancellation happened while it was executing.

### What a continuation would still need to prove

The measured bound triggered the stopping rule in the ticket. No two-round graph was added to the service. The following requirements explain the additional work that the estimate treated as free.

- **Eligibility.** At width four the first round can advance by one through four inputs. The verification shape and context condition at each possible second position must be known before submission. The runner can shorten a width at an indexer transition.
- **Availability of inputs.** Per-layer token embeddings may require host lookups. The draft's dynamic vocabulary may also depend on the newly accepted IDs. Delaying the shortlist update could change the next draft. A matching policy name alone does not guarantee the same work.
- **Ordered completion.** Both records need separate storage. Host history must use the retained inputs saved before the proposal operation overwrites them. A second completion must start at the first record's validated end cursor.
- **Delivery and reuse.** If a consumer stops in the first record, no output from the second can reach it. A future request must not inherit state advanced through a withheld suffix. A test should compare with an uninterrupted continuation of the same live state. [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round]] documents why a fresh prefill can give a different numerical trajectory.

The result limits the specific proposal to remove a host transition on a warmed single-device runner. It says little about admission queues, competing requests, long-context stalls or a different device. In this workload the more promising variable is the amount of target computation per delivered token. A selector that chooses a shorter verification when most candidates would fail changes that quantity. Its comparison must track both the verification work and the resulting IDs.

## Reproducing the decision

The benchmark change is `dbd1f03` in `lunatic-local` and the measurement archive is `dabf51c`. The executable was built from design checkpoint `fb032ae` plus the two benchmark file changes. That isolated the result from concurrent compiler and model-policy changes. A separate workbench service remained resident. No other ticket's timing job shared the measurement interval. Nsight reported that CPU context switch tracing was unavailable. The calculation uses its CUDA runtime and GPU execution tables.

To reproduce the arithmetic on a CPU, run the following from the checkout root.

```sh
s=$(echo ttmp/2026/12/20/DC-029*/scripts)
python3 "$s/01-pair-bound.py"
python3 "$s/04-bound.py" "$s/trace" | diff - "$s/trace/result.txt"
```

The first command reads the archived DC-010 sample. The second checks the full new series against the saved reduction. The four compressed inputs contain graph, direct and profiled generation records and their reduced graph intervals. The recorded first turns are public benchmark inputs.

For a fresh acquisition on the Spark, use an isolated build with the matching model and draft, the pinned first-turn benchmark file and Nsight Systems. Run the following in tmux, using a new directory for the run.

```sh
cargo build --release --offline --locked --no-default-features \
  --features cuda -p lunatic-local --bin perf_qwen4_cuda
bash "$s/03-profile.sh" "$s/fresh" ../dc11-questions.jsonl ../q4 ../draft
```

`crates/cli/src/bin/perf_qwen4_cuda/gaps.rs` defines the pass order. `ttmp/2026/12/19/DC-011*/scripts/paired.py` checks the question file against the pinned digest. `ttmp/2026/12/19/DC-010*/scripts/01-intervals.py` exports the CUDA intervals. A new trace can change the timing numbers. The test of the hypothesis remains the same. Establish the work that was actually performed, identify the exact device intervals that could disappear, and compare their sum with the saving required by the proposed change.
