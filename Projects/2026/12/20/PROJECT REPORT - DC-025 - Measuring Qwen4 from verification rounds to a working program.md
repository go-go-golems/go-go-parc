---
title: "Measuring Qwen4 from verification rounds to a working program"
aliases: ["Programmable inference DC-025", "How fast is Qwen4 on the DGX Spark?"]
tags: [project, project-report, inference, speculative-decoding, compilers, cuda, benchmarking]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "5179ac4"
source_ticket: DC-025
---

# Measuring Qwen4 from verification rounds to a working program

The same Qwen4 server took 881 ms to produce 64 tokens for a writing request and 376 ms to produce 64 tokens for a coding request. Both prompts were already cached. Both used greedy generation, the same draft model, the same selector and the same GPU. To explain the difference, start with the number of times the target model had to verify a proposed continuation. The writing request needed 35 verification rounds. The coding request needed 13.

That observation matters when interpreting a compiler benchmark. [[PROJECT REPORT - DC-024 - Compiling inference programs to CUDA with CTK]] reported about 162 tokens per second on a counting task. An earlier evaluation of the same model on mixed prompts reported about 111. Comparing those two rates would attribute changes in the workload to the compiler. DC-025 repeats each experiment under matched conditions, then measures what happens when a chat application has to produce a working program and revise it.

> [!summary] What to expect on the measured machine
> On one NVIDIA GB10 with a single active request and a fully cached prompt, the current build produced 60.67 tokens/s with ordinary decoding, 110.44 with stock DFlash2 and 115.75 with a fitted width selector. The selector improved pooled throughput by 4.81 percent. A 95 percent interval from resampling the thirteen questions ran from 1.65 to 8.38 percent. This is a policy comparison on thirteen specific first turns.

## How a speculative round delivers tokens

After evaluating the prompt, the target model selects the first token. The remaining work is to extend the generated sequence. In ordinary greedy decoding the target evaluates one new position and selects a token with maximum eligible score. The following evaluation can then consume that token.

In speculative decoding a second model, the **draft model**, proposes several candidate tokens together. The target evaluates a batch containing the current input and the proposed continuation. The **verification width** counts target positions. A width of eight includes one current input and seven proposed inputs. Compare the first target prediction with the first proposed token, then continue while proposals match. If the next proposal differs, the next output is the target's choice. Every later proposal depended on the rejected continuation and must be discarded.

Consider the first stock verification round of the writing request, identified by question 84 and the forward pass in the saved data.

```text
First target draw                     1 output delivered
Output budget remaining              63
Requested and actual width            8 target positions
Draft proposals                       7
Matching prefix                       1 proposal
Target correction                     1 token
Outputs from this round               2
Remaining budget after this round    61
Recorded round duration              28.498 ms
```

For a matching prefix of length $m$, a successful round can produce $m+1$ values, including the next target choice. An output cap or stop condition can end delivery earlier. The coding request recorded 55 matches over 13 rounds. Adding one output per round and the first draw gives 69 potential outputs. The client had requested 64. The delivered token count therefore has to come from the delivery recorder or verified usage field. Summing the potential outputs would overstate useful work.

The two examples illustrate the effect of varying the matching fraction. The writing request matched 29 of 113 proposals, while the coding request matched 55 of 99. Model work and delivered output are distinct quantities. An expensive verification batch can be worthwhile when it avoids enough subsequent target evaluations.

## Clocks and experimental units

A request traverses a client, a worker and a device stream. The worker can enqueue GPU work and do other work until it needs a result. Several tokens can reach the application almost together after the same verification batch. Each level therefore requires its own timing definition.

```text
HTTP client    submit ----------------------------------------- final stream event
worker                 queue | prompt | first draw | verify | verify | return
token delivery                               1         2,3      4,5,6
GPU                                   projection   batch A  batch B
```

For the historical workload the primary statistic is pooled HTTP throughput. If request $i$ reports $n_i$ completion tokens and the client observes duration $t_i$, the serial throughput is

$$
R = \frac{\sum_i n_i}{\sum_i t_i}.
$$

This answers how many tokens a single caller would receive per second of request time. It excludes orchestration between calls. Averaging the separate rates $n_i/t_i$ gives every request equal weight regardless of duration. On the archived stock data that alternative gives 120.39 tokens/s for the exact rows whose pooled rate is 110.87. A reporting convention can change the apparent result by more than the policy being studied.

The worker clock excludes client transfer. A third statistic, post-first-send throughput, counts the last $n_i-1$ outputs and divides their pooled count by the sum of first-to-last send intervals. For the current stock arm those clocks produce 110.85 and 110.21 tokens/s respectively. For a user waiting for the next update, the 95th percentile of adjacent server send intervals is informative. Ordinary decoding measured 18.14 ms and stock DFlash2 measured 29.15 ms. A higher aggregate rate can coincide with longer waits between groups of outputs.

## Rebuilding the comparison

The public input is the pinned Spec-Bench file from DC-011. Each of thirteen categories contributes one held-out first turn. Eight of the categories come from MT-Bench. The original pilot and the questions used for fitting remain outside this selection. Category names identify particular questions here. One question cannot estimate the full population of programming, reasoning or writing tasks.

The historical executable had been replaced on the Spark. I rebuilt its source at `65568f6` with the locked CUDA release configuration. The SHA-256 digest of that executable begins with `aecc2cc8`. The archived digest begins with `ee439188`. The candidate at `5179ac4` reused the DC-024 executable, whose digest begins with `e5f7e40f`. The archived rows provide a third comparison against the rebuilt executable. Each run used the same eleven target shards, draft shard, tokenizer and configuration files, verified by digest.

The launcher used the loopback chat endpoint with one slot, 4,096 context positions, 512-token prefill chunks, temperature zero, seed 42, reasoning disabled and a 64-token maximum. Each **arm** is one complete policy configuration. For each question the runner rotates the fourteen arms and then traverses the list in reverse. Immediately before measuring an arm it issues the same request with that arm and replaces the recorder to reset its counters. The prefix cache survives this replacement. The measured HTTP clock excludes the prime, attachment changes and subsequent drain.

```text
for each held-out question:
    for each of the forward and reverse orders:
        for each policy in that order:
            install recorder and policy
            prime the exact request
            replace attachments to clear instrumentation
            time the streaming request
            drain and verify recorder sequences
            compare by question, order and policy
```

The reducer checks the schedule and compares delivered token IDs, text digests, finish reasons, prompt sizes and cache state. The chat endpoint supplies prompt lengths, while the frozen question bytes and tokenizer identify the request. Direct inspection of the encoded prompt vector is unavailable through this endpoint. A changed output prevents a fixed-output comparison. A failed or unmatched request remains visible in the report.

The current and historical runs were sequential, with the candidate first. A separate workbench service remained resident. Building the profiler overlapped the first portion of the candidate panel. Differences between builds therefore include possible machine load and thermal drift. The confidence interval across question families measures sensitivity to question composition. It cannot estimate a systematic change in machine conditions between sequential runs.

## What a policy change buys

Each arm contributed 26 measured requests. Four reached a stop and twenty-two reached the limit, for 1,554 completion tokens in total. The two passes over one question are repeated observations. The bootstrap samples thirteen whole questions with replacement, retaining both passes and every compared arm from each sampled question. For every sample the paired gain is $100(R_{new}/R_{old}-1)$ percent. With identical delivered token counts this simplifies to $100(T_{old}/T_{new}-1)$, where $T$ is summed duration. The published interval uses the 2.5th and 97.5th percentiles of 3,900 such samples, following the original protocol.

The following columns use pooled HTTP tokens per second. Only the last column changes the build while keeping the represented policy and fresh acquisition procedure fixed.

| Policy | Archive | 65568f6 rebuild | 5179ac4 | Fresh build change |
|---|---:|---:|---:|---:|
| Ordinary | 60.62 | 61.03 | 60.67 | −0.58% |
| Stock DFlash2 | 110.87 | 112.44 | 110.44 | −1.78% |
| Loaded native selector | 111.21 | 112.23 | 109.66 | −2.29% |
| Fixed width four | 106.12 | 107.07 | 105.45 | −1.51% |
| Confidence selector | 113.17 | 114.30 | 114.95 | +0.57% |
| Fitted width | 115.58 | 116.23 | 115.75 | −0.41% |
| Fitted with previous routing | 113.83 | 114.70 | 114.08 | −0.54% |

All 364 request keys matched across the archive and both fresh builds. The two new panels agreed on every delivered token, finish reason and sequence of requested and effective widths. The stock rate was 1.78 percent lower on the candidate, with a paired interval of −3.38 to −0.10 percent. For the fitted selector the change was −0.41 percent with an interval of −2.19 to +1.20 percent. These runs provide no evidence of a throughput improvement from the revision. The rebuild itself exceeded the archived stock rate by about 1.4 percent, which gives useful context for the size of the differences.

The fitted selector uses proposal confidence, the history of matches, position and the previous width to estimate whether checking additional positions justifies their cost. [[PROJECT REPORT - DC-011 - Choosing verification width from confidence and expert history]] develops that estimate. The current stock arm spent 14.071 s and used 536 rounds. The fitted arm spent 13.425 s and used 512 rounds. The number of verification positions fell from 3,168 to 3,128. Comparing the fitted selector with stock DFlash2, the sequence of requested widths changed in 24 of 26 paired requests. The effective width sequence also changed in 24 pairs.

The effect varied across questions. The two writing passes went from 75.79 to 74.22 tokens/s. Extraction improved from 93.40 to 107.71. The coding prompt moved from 170.42 to 173.59. These are useful regression cases for anyone changing the selector. The aggregate gain fell slightly below the original five percent adoption target.

A variant that uses the number of distinct experts from the preceding dispatch measured 114.08 tokens/s. That was 1.44 percent below the simpler fitted selector. The two programs chose different round sequences in four requests and happened to use the same aggregate number of verification positions. The differences include the cost of collecting features and the cost of changed decisions. This experiment cannot assign the entire difference to either source.

## Measuring the generated score operation

The historical chat endpoint can run both revisions. Only the current revision supports the generated score operation, so the next comparison holds the executable fixed and uses the programmable endpoint. A **logit** is a real-valued score assigned to a candidate token before sampling. The control program writes back the existing temperature. This keeps the same programmed sampling path. The identity variant additionally multiplies each logit by one, and the scaled variant multiplies it by one half. At zero temperature a positive multiplier preserves strict ordering in exact arithmetic. Checking the actual token sequences detects any consequential numerical differences on the measured inputs.

The first graph invocation in the counting fixture incurred 43.890 ms for runtime compilation, 0.084 ms for module loading, 1.835 ms for graph capture and instantiation and 0.337 ms for upload synchronization. This first invocation used a clamped score program. These are costs for the first binding of that specific configuration. A subsequent resident use can reuse both the compiled function and its graph.

The counting request asks for successive integers and stops after 32 generated tokens. The target makes the first draw and then evaluates eight rounds of width four. Across six warmed pairs, the control and scaled program each matched all 144 proposals. The median client rates were 161.81 and 161.26 tokens/s respectively. Direct submission gave 161.28 and 161.20. The warmed counting rates are close, and the program cannot be credited with the entire difference between those rates and the mixed-workload stock rate.

A second program halves the logits and clamps the results to the interval $[-2,2]$. Clamping can map several high scores to the same value. It changed every one of the six completions, produced 132 matches over 216 proposals and yielded a median of 115.66 tokens/s under graph replay. Comparing this with the control measures a combined change in generated work and the chosen continuation.

The typed mixed panel uses the same thirteen held-out questions, now with a fixed verification width of four on all three modes. It produced 610 rounds, 2,440 verification positions, 972 proposal matches and 1,554 delivered IDs per mode. All 78 measured calls used full prompt hits. The graph cache reported no new captures on those calls. Both generated variants were resident in all their measured calls.

| Typed mode | Pooled HTTP tokens/s | Change from programmed control | Paired question interval |
|---|---:|---:|---:|
| Programmed control | 106.294 | — | — |
| Identity | 106.993 | +0.66% | +0.23 to +1.11% |
| Scaled | 106.992 | +0.66% | +0.03 to +1.26% |

The identity and scaled arms agree to within 0.002 tokens/s. Although both slightly exceeded the control in this acquisition, the counting comparison had a small effect in the opposite direction for scaling. Two passes over a small set of prompts on one machine provide little evidence of a repeatable improvement from the multiplication. The large difference between counting and mixed performance persists with exactly the same programmed sampler and width.

## How much time could a GPU continuation remove?

A separate experiment measures whether moving the host's decision between verification rounds onto the GPU would reclaim substantial idle time. It uses three fixed workloads, a Python priority queue, sequential shipment records and a prose explanation. The target produces 64 tokens per completed request. The benchmark includes cold, priming and cancellation cases and measures repeated warm passes in opposite orders. The cold IDs agreed with the warm IDs in every case, but the sequence of verification decisions changed. Cold calls therefore stay separate.

A **CUDA graph** is a recorded sequence of GPU operations that the host can launch again. The direct control submits the operations individually. On warm unmarked calls, graph replay produced 120.64 tokens/s after the first output and direct submission produced 119.42. The marked graph calls produced 120.58. The timing markers themselves changed the observed decode duration by 0.048 percent.

| Time across 122 marked warm rounds | Graph replay | Direct |
|---|---:|---:|
| Host preparation to submission | 1.156 ms | 1.174 ms |
| Host inside submission | 0.845 ms | 172.558 ms |
| Host after submission through synchronization | 3,121.620 ms | 2,967.697 ms |
| Host after synchronization through callback and resolution | 0.042 ms | 0.043 ms |
| Device stream between start and end markers | 3,122.065 ms | 3,139.851 ms |

A tempting estimate would credit graph replay with nearly the entire 172 ms difference in submission time. The GPU is already executing part of the direct workload while the host submits later operations. When submission becomes shorter, more of the time appears in the subsequent wait. The device row overlaps the host rows. Adding the two clocks would double count most of the round.

To estimate exposed gaps, the NVIDIA profiler correlates each launch with the start of graph execution. The reducer joined 374 launches, including setup and cancellation. Its 244 warm intervals contained 5.0824 ms between successive ready and start points over 6,291.943 ms of decode. Of that interval, 4.330 ms preceded host submission. A second measurement using CUDA events gave 1.635 ms of gap over 3,134.761 ms of marked decode. Each ratio uses its own observed denominator.

If total time is $T$ and all removable work occupies an exposed interval $H$, eliminating it can improve throughput by at most

$$
\frac{T}{T-H}-1 = \frac{H}{T-H}.
$$

Charging the entire profiler gap to removable host work gives 0.0808 percent. Even pairing the largest observed charge for each question with its fastest unmarked duration yielded at most 0.0963 percent. A three percent gain at unchanged work would require a removable fraction of $3/103$, about 2.91 percent. The gap alone is too small. Optimizations that change the amount of work in a verification batch require a separate measurement. [[PROJECT REPORT - DC-010 - Measuring the time between Qwen4 verification graphs]] explains the original timing design.

## A coding task with an observable result

A coding user waits for a working application. That measurement begins at turn submission and includes every invocation needed to execute tools and finish the answer. A turn with two tool calls can require three separate generations. Streaming the tool arguments lets the application expose useful progress while the model is still generating the code.

I ran the production Relay workbench turn loop against a synthetic project. The first request specified a Sudoku board with fixed givens, keyboard entry, Backspace and duplicate rejection. The second requested a revision that retained these behaviors and added pencil marks. Each invocation used greedy sampling, the width-four recorder, a 32,768-position context and an 8,192-token output budget. I held the system header fixed and appended the previous answer, tool receipt state and artifact ID to the conversation. Relay normally rebuilds workspace metadata in the header. The fixed header makes the append-only condition explicit.

The harness invoked the checked-in artifact tools with in-memory storage. The ask policy automatically approved only creation, reading and updating of artifacts. This excludes human approval time and UI rendering. The first HTML timestamp marks receipt of the fragment completing the document type declaration in the streamed arguments. It is an application-side event. Rendering can begin later.

| Live turn | Calls | Output IDs | First HTML | Write receipt | Answer complete |
|---|---:|---:|---:|---:|---:|
| Create Sudoku | 2 | 1,509 | 2.165 s | 12.635 s | 13.532 s |
| Revise with pencil marks | 3 | 2,145 | 3.492 s | 17.081 s | 18.276 s |

The first code-producing invocation sent 1,504 tool fragments. The revision sent 2,113. A UI that only displayed completed tool calls would have hidden about 10.4 seconds of incoming code on the first turn and 13.6 seconds on the second. The revision included a preceding read operation whose successful receipt arrived at 1.772 seconds.

### What the cache actually retained

| Invocation | Prompt tokens | Cached tokens | Output tokens | Finish |
|---|---:|---:|---:|---|
| Create artifact | 3,382 | 0 | 1,507 | Tool call |
| Confirm creation | 4,924 | 3,072 | 2 | Stop |
| Read artifact | 3,486 | 0 | 26 | Tool call |
| Update artifact | 4,986 | 3,072 | 2,117 | Tool call |
| Confirm update | 7,136 | 4,608 | 2 | Stop |

The first invocation of the second turn reused zero prompt tokens despite retaining prior messages. The usage records establish that no prefix was credited. They do not identify which cache decision caused that result. Only the initial invocation reported capturing a verification graph. Prompt reuse and graph reuse are separate dimensions of execution.

A fresh process then replayed the five saved request bodies, including the tool definitions and earlier tool results. All five completions matched on delivered IDs, usage, tool names and arguments, and finish reasons. The recorder reported no lost observations. This checks repeatability for this specific sequence. No invocation exhausted its budget. The replay clock measures each individual model call, while the live clock includes the intervening tool work.

### Why a successful tool receipt can coexist with a failing task

I loaded each saved HTML document in an isolated Chrome frame with networking disabled. Both versions displayed the expected 81 cells and preserved the givens. The checker tried a row-only conflict, a column-only conflict and a box-only conflict. Both versions rejected all three and accepted a legal keyboard entry. In the revised version two pencil marks remained visible after the selection changed. Pressing one of the digits again removed just that mark.

Both versions failed Backspace. In the generated source, empty cells contain zero. The keyboard handler calls `enter(0)` for deletion. The entry function looks for a peer with the same value before performing the write. An empty peer therefore makes deletion appear to be a duplicate.

```text
current cell holds 4
Backspace requests 0
an empty peer also holds 0
duplicate test succeeds
entry returns without clearing the 4
```

The validation rule should apply to digits one through nine. Clearing a cell requires a separate operation or an explicit exclusion of zero from the duplicate check. The benchmark preserves the original generated documents. Under a criterion requiring every requested behavior, neither version passed. This is one synthetic conversation, so it supplies a concrete failure trace and no population estimate of coding quality.

## What the next optimization should demonstrate

The measurements support an experiment that reduces the cost of evaluating or selecting candidate rows, or increases the useful outputs per unit of verification work. The first requirement for a speed claim is to compare matched request bodies with the declared cache condition. A change to the sampling law or generated sequence needs its own quality and correctness tests. [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round]] explains why matching this finite set of greedy outputs cannot qualify all continuations.

The implementation and saved data are in `ttmp/2026/12/20/DC-025--reproduce-inference-baselines-and-profile-qwen4-on-spark/scripts/` in `lunatic-local`. Start with `03-runbook.md`. The paired launch code is in `panel.py`. The typed collector and live turn loop are in `05-typed.py` and `06-relay.mjs`. The browser test is `08-browser.py`. The complete per-question results, mismatches, timing breakdowns and replay checks are in `report.json`, generated by `measure.py`.
