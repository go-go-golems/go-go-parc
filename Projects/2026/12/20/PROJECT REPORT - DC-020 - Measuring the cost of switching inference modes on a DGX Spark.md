---
title: "Measuring the cost of switching inference modes on a DGX Spark"
aliases: ["Programmable inference DC-020"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "02bf152"
source_ticket: DC-020
---

# Measuring the cost of switching inference modes on a DGX Spark

Two requests on the DGX Spark used the same Qwen4 model, the same 36-token prompt and the same CUDA graph. The first request used a neutral routing adjustment. The second increased the ranking score of one expert. The runner recomputed all 36 prompt tokens for the second request, even though it could replay the graph. At output index seven the selected token changed from 32 to 550.

DC-020 separates two decisions a server makes when clients change inference programs. Which GPU operations can the server replay? Which values computed on the previous request remain valid? The answers let us account for the time clients spend running different programs and waiting for the engine.

> [!summary]
> On a single Qwen4 execution slot, alternating two warmed modes produced 129.696 tokens per second. Keeping the first mode fixed produced 130.268. The alternating trials required no additional captures. Overlapping the two clients sustained 130.163 tokens per second, with an average queue delay of 123.513 ms. All 114 requests matched their direct-execution counterparts on token IDs, rendered text, verification widths, probe values and program aggregates.

## The work associated with a mode

A program supplies handlers that the inference engine invokes at selected points in a request. A **mode** groups particular revisions of those programs under a name. Installing a replacement creates a new revision. The client can select an exact revision such as `A@11`, and the worker retains that selection until the request ends.

The test uses a model with a mixture of experts. Each participating layer selects eight feed-forward networks, called experts, for each input row. A program can count those selections. Another program can intervene in the ranking that determines which experts run. Both programs affect the operations the engine performs. Only the latter can change the selected experts.

The distinction becomes important during **prefill**, the initial computation over the prompt. The model retains attention, recurrent and token history state so it can continue generating. If the next request begins with a previously processed prompt, the runner may be able to restore a checkpoint of that state. Changing the computation that produced the state can invalidate the checkpoint even when every input token is identical.

After prefill the model chooses the first output token. DFlash2, a smaller draft model, proposes tokens that might follow it. The target model evaluates the current token and several candidates together. The number of input rows in that operation is the **verification width**. The target can reject an early candidate, so the number of computed rows can exceed the number of useful outputs.

All four modes in the first experiment request width four. Each also records delivered token IDs and completed rounds. Their additional behavior comes from the programs in `tools/decoding-compiler/programs`.

| Mode in the recording | Additional work | Source |
| --- | --- | --- |
| A | Use the width rule alone | `four.ts` |
| B | Count expert selections, groups and errors | `expert-count.ts` |
| C | Add zero to the ranking score of expert zero in layer zero | `zero.ts` |
| D | Add 100 to that same ranking score | `router.ts` |

The large perturbation in D is an experimental control chosen to make a change in expert selection observable. The runner uses the original scores to weight the selected experts.

## Two decisions at a request boundary

A **CUDA graph** records GPU operations, their dependencies and the arguments supplied to their kernels. The runner captures the operations, creates an executable graph and uploads it. It can later launch the executable with new values stored at the same memory addresses. A scalar passed directly as a kernel argument retains the value supplied at capture.

For instance, the ranking kernel in modes C and D reads a table of adjustments. Both requests use the same table layout and device address. The worker can write new values into that allocation before replaying the graph. Mode B adds a reduction that counts the selected experts. Replaying A's graph for B would omit the reduction entirely.

The CUDA changes in commit `5b05cdf` implement these decisions in `crates/cuda/src/qwen4_runner.rs`. `generate_inner` binds the routing and activation programs before selecting an execution configuration. An activation is an intermediate value produced by the model. An activation probe reads such values at a specified layer and reports a summary.

```mermaid
flowchart TD
    R["Request with pinned program revisions"] --> B["Bind routing and activation programs"]
    B --> G["Select compatible GPU configuration"]
    G --> P["Check routing and intervention revisions"]
    P --> H{"Matching prompt and checkpoint?"}
    H -->|Yes| S["Restore saved state"]
    H -->|No| F["Process prompt and save state"]
    S --> V["Select actual decode or verification variant"]
    F --> V
    V --> C{"Executable already present?"}
    C -->|Yes| L["Launch existing graph"]
    C -->|No| U["Capture, upload and launch"]
    U --> T["Resolve predictions and report progress"]
    L --> T
    T -->|Continue| V
    T -->|Finish| E["Collect summaries and worker counters"]
```

The diagram shows the graph-enabled path for supported shapes. `ModeGraphs::select` in `crates/cuda/src/mode_graphs.rs` checks three routing properties. They indicate whether the graph reads a bias table, counts dispatches or records per-launch routing information. The key also includes the activation descriptor and the exact bits of a steering scale. For example, a different layer changes where the probe runs, and a different scale changes a captured scalar.

The runner keeps the selected configuration and one previous configuration. Two entries suffice for repeated A, B, A alternation. Each can own several executables. `ensure_graph_m1` distinguishes short and long contexts for ordinary greedy decoding. `run_df2_round` also distinguishes the actual width, output kernel and presence of proposal scores. Four supported widths, two context choices, three output kernels and two choices for scores allow 48 verification variants. Including the two ordinary variants gives a bound of 100 retained executables across both entries. The experiment observed at most four.

Prompt validity follows a different rule. `begin_prompt` invalidates checkpoints on a change to the routing adjustment revision or an activation edit revision, including removal of an edit. A read-only probe can reuse a checkpoint. `PromptCacheKeys::lookup` in `crates/cuda/src/host.rs` then checks the prompt tokens and whether scoring and draft participation match. The graph cache retains no prompt state.

## Follow seven requests through the cache

The client first warmed two activation probes using a different prompt. Both configuration entries were occupied when the following sequence began. Each request then asked for a Python implementation of a stable priority queue with tests and generated 32 tokens. Subtracting consecutive counter readings gives the captures and replays for each request. The first launch of a newly captured graph counts once under captures.

| Worker sequence | Mode | Captures | Replays | Restored prompt tokens | Worker time, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 3 | A | 1 | 9 | 0 | 313.403 |
| 4 | B | 1 | 9 | 36 | 250.757 |
| 5 | A | 0 | 10 | 36 | 244.636 |
| 6 | C | 1 | 9 | 0 | 300.329 |
| 7 | D | 0 | 11 | 0 | 318.752 |
| 8 | D | 0 | 11 | 36 | 275.917 |
| 9 | B | 1 | 9 | 0 | 303.362 |

Request 4 restored the full prompt and captured a graph that included counting. Its ten verification launches processed 40 rows. The program recorded 12,800 expert assignments, or 320 per row. Request 5 returned to A and reused both its graph and the prompt.

Request 6 introduced a third configuration. The runner evicted B, the less recently used entry. The zero adjustment in C left the answer unchanged, but the new routing revision conservatively forced a prefill. Request 7 changed the table contents and reused C's executable. This is the transition where the eighth output changed. Request 8 repeated D and restored the prompt computed under that adjustment.

When B returned, its old graph was gone and the previous prompt had been computed with D's routing bias. The engine captured B again and processed the prompt. This time the program counted 24,320 assignments. We can account for the difference exactly.

$$
(36\text{ prompt rows}+40\text{ verification rows})\times 320
=24{,}320.
$$

The extra 11,520 assignments came from prefill. This is also why a probe attached to a warm request cannot report intermediate values for the restored rows.

A separate control measured the sum of squared inputs to the feed-forward block. The layer-zero probe reported 3,820.627 over 40 verification rows. A layer-one probe reported 4,126.599. A different program revision requesting the original layer-zero computation then reported 3,820.627 again without a capture. The worker had selected the correct graph and cleared its summary storage for the new request.

## Measure the cost of alternating

The study ran on NVIDIA GB10 with one execution slot, greedy decoding, a 4,096-token context and prefill chunks of 512. It used the same Qwen4 and DFlash2 checkpoints for two server invocations. The second started with `Q4_NO_GRAPH=1` to launch the kernels directly. The Python driver in `scripts/switch.py` used `tools/decoding-compiler/infer.py` to submit requests over loopback. Both `/v1/infer` and `/v1/modes/<name>/warmup` executed real requests. The operator's `inference.complete` event supplied usage, timing and the worker's CUDA counters.

Each invocation served 114 jobs. The first 18 established the controls. Each of the next 32 groups contained a priming request and two measured requests. That leaves 64 measured requests per server. The second pass reversed both the order of the groups and the submission order within each pair. Each table entry below therefore represents four measured requests. The host-only observer records the prompt length, output limit and temperature at admission.

A warm pair repeated the priming prompt. A cold pair used two distinct prompts for a deque and an iterative mergesort. The reducer checked the actual restored lengths. The cold and warm panels differ in prompt content as well as reuse, so their time difference combines both effects.

| Serial submissions | Warm graph tokens/s | Warm direct tokens/s | Cold graph tokens/s | Cold direct tokens/s |
| --- | ---: | ---: | ---: | ---: |
| A twice | 130.268 | 127.057 | 104.590 | 106.462 |
| B twice | 128.788 | 127.020 | 105.671 | 105.567 |
| Alternate A and B | 129.696 | 127.953 | 107.211 | 105.143 |
| A and a host-only observer | 130.387 | 128.609 | 107.626 | 106.606 |

Alternating A and B was 0.44% slower than repeating A in the warm graph panel. That comparison includes the work of B's counting kernel. A more informative control uses an equal mixture of the two fixed-mode worker times. Their mean is $(243.854+246.591)/2\approx245.223$ ms. The alternating requests averaged 245.129 ms. The difference of about 0.094 ms is smaller than the spread of individual observations within either control.

The evidence for reuse is stronger than the timing comparison. No measured pair required a capture or eviction. This experiment does not resolve a general per-switch latency or establish a speed advantage for every prompt.

## Account for time spent waiting

Two client threads can submit requests concurrently even though the worker executes one at a time. `pop_next` in `crates/serve/src/lib.rs` preserves queue order for named invocations. The worker assigns `sequence` at completion while it still holds the engine lock. That number orders the execution snapshots. It does not measure when the network delivered each request.

In the first warm mixed pair, B waited 0.372 ms and ran for 246.676 ms. A waited 247.032 ms and ran for 242.935 ms. The first nonempty text reached the two clients after 4.590 and 250.787 ms respectively.

| Warm graph panel | Mean queue, ms | Mean worker, ms | Mean client duration, ms | Pooled tokens/s |
| --- | ---: | ---: | ---: | ---: |
| Serial A and B | 0.101 | 245.129 | 246.692 | 129.696 |
| Concurrent A and A | 122.402 | 244.137 | 368.530 | 130.546 |
| Concurrent B and B | 123.353 | 246.351 | 370.994 | 129.503 |
| Concurrent A and B | 123.513 | 244.821 | 369.906 | 130.163 |

The first mixed pair occupied 491.692 ms from the earliest client submission to the final completion. Adding the two client durations gives 740.085 ms because one client's queue delay overlaps the other's execution. The throughput calculation counts each elapsed interval once. The two mixed pairs delivered 128 tokens in a combined 983.379 ms, yielding 130.163 tokens per second. The same-mode pairs also spent about 123 ms waiting on average. The single execution slot explains most of the observed queue delay.

## Verify the result and its limits

Each path delivered 3,648 tokens. Across the entire graph run the runner recorded 46 configuration switches, 12 captures and 1,193 replays. The cache evicted eight entries. Five captures repeated an earlier configuration and variant after eviction. The direct run recorded 1,205 launches. The arithmetic also follows from 1,112 verification rounds and three ordinary requests that each needed 31 steps after prefill.

The published reducer reports counter differences **after the first request**. That first job captured once and replayed nine times. Adding those contributions to the reported 11 captures and 1,184 replays recovers the full totals. Free device memory ranged from 15.37 to 15.58 GiB with graphs and 15.39 to 15.74 GiB with direct execution. These samples include other activity on the integrated device and cannot isolate the bytes owned by graph executables.

Run the checks from the repository root.

```bash
cd ttmp/2026/12/20/DC-020--gpu-execution-reuse-and-concurrent-mode-scheduling
python3 -B scripts/switch.py check various/graph.jsonl various/direct.jsonl
(cd scripts && python3 -B -m unittest test_switch)
```

The reduction reproduced `various/switching.txt`. The negative controls reject stale prompt reuse, an incorrect revision or sequence, a changed token hidden by equal text and a measurement from the wrong layer. For these requests the worker kept two distinct GPU configurations available while independently enforcing prompt validity. Longer generations, more frequent evictions and simultaneous GPU execution across multiple slots require separate measurements.
