---
title: "Measuring and changing activations inside Qwen4"
aliases: ["Programmable inference DC-016"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-016
---

# Measuring and changing activations inside Qwen4

When the experiment removed the output of one attention head in Qwen4, every generated token stayed the same. Yet the largest change in a next-token score was 6.049. Removing a particular expert's contribution produced a smaller maximum score change of 5.908 and changed the eighth token in every measured continuation.

The two measurements answer different questions. A model computes a score, or *logit*, for each possible next token. Greedy decoding chooses the token with the highest score. Many scores can move without a change in the winner. Conversely, two close competitors can exchange places after a small adjustment. To understand an intervention, we need to measure the computation where it changes, compare scores at an identical input and follow the generated sequence.

> [!summary]
> DC-016 added GPU measurements and operator-authorized changes at specific points in the Qwen4 target model. On a DGX Spark, direct CUDA launches and captured graphs agreed on the recorded score comparisons, token IDs, verification widths and activation summaries. Observation, zero-scale steering and detachment preserved the original scores and outputs. The main benchmark measured sensitivity to four changes on one synthetic prompt.

## What an activation probe measures

An *activation* is an intermediate value the model computes while processing an input. A *probe* reads selected activations and reports statistics. An *intervention* changes selected values before the next computation reads them. An *ablation* is the particular intervention that removes a contribution by setting it to zero.

Consider a mixture-of-experts layer. A router selects eight feed-forward networks for each token. The implementation stores their weighted outputs separately, then combines them with the output of a shared expert. Counting selections answers how often expert zero ran. Measuring its weighted output gives the magnitude of what it supplied. Removing that output and rerunning the model tests how subsequent computations depend on it.

Changing the routing score to discourage expert zero would ask a different question. Another expert could take its place, and the weights could change. To isolate the existing contribution, the experiment keeps the selected experts and their weights intact and zeros only the matching output vector at the merge.

## Locate the value between its producer and consumer

Qwen4 maintains several residual streams, the vectors carried forward and updated by successive blocks. A mixer combines them to produce an input for the next operation. The attention part of a layer can use Qwen Sparse Attention (QSA) or a recurrent Gated DeltaNet block. The two branches rejoin before their projected output is combined with the residual streams. The feed-forward part then consumes another mixed input.

```mermaid
flowchart TD
    A["Residual streams"] --> B["Attention input mixer"]
    B --> C["QSA head outputs"]
    C --> H["Head site before output projection"]
    H --> P["Projected block site"]
    B --> G["Recurrent block and projection"]
    G --> P
    P --> N["Residual combine and normalization"]
    N --> M["Feed-forward mixer"]
    M --> I["Mixed input site"]
    I --> R["Router and eight weighted expert outputs"]
    I --> S["Shared expert"]
    R --> E["Routed partials site"]
    S --> T["Shared output site"]
    E --> F["Residual combine and normalization"]
    T --> F
    F --> L["Next layer"]
```

The graph shows the two possible layer types and the positions of the measurements. Each layer executes its configured attention or recurrent branch. The residual inputs to the two combines are omitted for clarity.

A *physical row* is one token position the target model actually evaluates. During prompt processing, also called prefill, each uncached prompt token contributes a row. Ordinary decoding evaluates one new row at a time. During speculative verification the target evaluates a block of proposals from a smaller draft model. Even a rejected proposal can contribute work.

`forward_body` in `crates/cuda/src/qwen4_runner.rs` inserts the calls at these positions. `activation_site` in `crates/cuda/src/qwen4_runner/activation.rs` supplies the actual address, element type and stride. For $M$ physical rows and hidden width $H$, the device buffers have the following meanings.

| Site | Buffer | Values examined |
|---|---|---|
| Mixed input | `mixed_bf16` | $M$ vectors of width $H$ before the router and shared expert |
| Projected block | `blk_out` | $M$ vectors of width $H$ before the first residual combine |
| QSA head | `qsa_attn_out` | One head's output per row, before output projection |
| Routed partials | `moe_partials` | Up to eight weighted vectors of width $H$ per row |
| Shared output | `shexp_out` | One shared vector of width $H$ per row |

The routed partials use 32-bit floating point (FP32). The other sites use the 16-bit bfloat16 format (BF16). The same kernel argument name, `blk_out`, is used for different types in the two residual combines in `crates/cuda/cu/qwen4_hc_ple.cu`. A reader must follow the producer and the actual buffer binding to interpret the bytes correctly.

The QSA site lies after the attention computation and before the projection that mixes heads. This placement catches both dense and split attention paths. Zeroing a head here removes its output vector. The attention weights over context positions and the key and value cache writes have already been computed.

## Bound the work a program can request

The supported target uses a single Qwen4 CUDA device, one generation slot and eight routed experts per row. A server operator can install a program through the private `--program-socket`. The program describes one loaded model, one layer and one operation. For example, the steering experiment uses the following operation in its activation descriptor.

```json
{"steer": {"vector": "alternating", "scale": 1}}
```

The process owner supplies the actual coordinates through `--activation-policy FILE`. The loader verifies that the opened file belongs to the process user, is a regular file and cannot be written by group or other users. The local policy grants particular scales for one named vector at a specific layer and separately controls permission for ablations. With no edit policy, an operator can attach a read-only probe. The HTTP generation request has no interface for supplying the vector, a tensor address or a CUDA launch.

`Registry::resolve_activation` in `crates/inference-programs/src/activation.rs` checks the model, layer type, head and expert bounds. Registration validates the vector length against the hidden width and checks that its entries, scales and scaled entries are finite. A QSA head selection on a recurrent layer fails at admission. The runner also checks that the attachment references the exact loaded target object.

One registry supports one active activation descriptor. A queued request retains its resolved operation through replacement or detachment. This matters for a generation that first processes the prompt and then evaluates many successive tokens. Changing the operation between those phases would mix the state of two different model computations.

## Four operations with different meanings

The target in this study used hidden width 2,048 and a 65-token prompt. Layer, head and expert indices start at zero. The draft model continued to propose tokens using its existing implementation.

1. **Steer the feed-forward input at layer 0.** Add a scaled vector $v$ to every row of the mixed input. The study used alternating coordinates $+1,-1,+1,-1,\ldots$, which give the vector a root mean square of one at any width. The device evaluates each coordinate using a fused FP32 multiply-add and rounds once to BF16. At scale zero it skips the store entirely. The router and shared expert both consume the resulting vector.
2. **Ablate head 0 in layer 3.** Set the first head's output to zero at the first QSA layer. The experiment retains all other head outputs. On this target the prefill record covers $65 \times 256 = 16{,}640$ scalars for that head.
3. **Ablate expert 0 in layer 0.** Read `moe_ids` for every route slot. Set the weighted FP32 contribution to zero wherever the ID equals zero. Keep the other experts, the shared output and the original weights. A fixed slot number would affect different experts on different rows.
4. **Remove both updates from layer 0.** Zero the projected attention or recurrent output before the first residual combine. Before the second combine, zero all eight routed partials and the shared expert output. Normalization, recurrent state updates and cache writes still execute. This experiment retains the computation cost of producing the removed values.

## A 64-byte record describes a selected set of vectors

Copying entire activations to the host would make data volume grow with the number of evaluated rows. The kernel `q4_activation` in `crates/cuda/cu/qwen4_activation.cu` instead accumulates eight quantities. Five unsigned 64-bit integers count physical rows, selected vectors, finite scalars, zeros and nonfinite scalars. Three double-precision fields store the sum, sum of squares and maximum absolute value of the finite scalars.

Each invocation uses one block of 128 GPU threads. Threads traverse larger vectors in strides, so the measured 256-coordinate head takes two passes per vector. A fixed reduction tree combines the partial counts and sums. The runner's stream orders successive invocations that accumulate into the same record. One thread records each selection so the 128 workers do not multiply the row count.

```text
for each physical row:
    count the row once
    for each vector at the selected site:
        if an expert is specified and this ID differs:
            continue
        count the selection once
        for each coordinate assigned to this thread:
            x = load and widen the coordinate
            add x to the before statistics
            if an intervention is active:
                y = apply the operation at storage precision
                add y to the after statistics
reduce thread statistics and merge into the phase record
```

The host checks that the count of finite plus nonfinite scalars equals the number of selected vectors times their width. For the layer ablation, 65 prompt rows give 520 routed vectors and 1,064,960 FP32 coordinates. For the single expert ablation, the router chose expert zero on just two of the 65 rows, giving 4,096 coordinates. For both ablations, every selected scalar after the operation was zero.

Prompt processing, ordinary decoding and target verification have separate records. A read-only probe reports the before stage. Interventions report both stages. The runner allocates space for every combination of three phases, five sites and two stages, or $3 \times 5 \times 2 \times 64 = 1{,}920$ bytes. A successful instrumented run copies this fixed block once and emits populated records through `activation_summary`. The underlying activation values stay on the device.

### Two checks on the meaning of the statistics

The read-only record for layer 0 contains 133,120 finite inputs across the prompt and a sum of squares of 6,524.37246. For $N$ finite inputs, the root mean square is

$$
\operatorname{RMS}(x) =
\sqrt{\frac{\sum_i x_i^2}{N}} =
\sqrt{\frac{6524.37246}{133120}} \approx 0.22138.
$$

After unit steering the measured RMS was 1.02306. A unit-scale test is a substantial perturbation relative to this measured input. The experiment chose a vector with known magnitude to test the mechanism. It did not train a direction for a particular task.

An independent device fixture starts from `[3, 4, 0, 0]` and adds `[1, -1, 0, 0]`. The result `[4, 3, 0, 0]` has the same sum of 7, sum of squares of 25, two zeros and maximum magnitude of 4. Every stored statistic agrees despite the change in two coordinates. The fixture therefore reads the small vector itself and checks neighboring sentinel values. A second fixture moves a selected expert between route slots and checks exactly which FP32 values changed. The device test log identifies the Spark's GPU architecture as `Sm121a`.

## Separate graph reuse from prompt reuse

A CUDA graph retains a sequence of launches and their arguments for later execution. Adding a probe changes that sequence. `bind_activations` clears the short and long single-token graphs and the DFlash2 verification graphs whenever the attachment revision changes. The vector and summary allocations persist with the runner so their device addresses remain stable.

A prompt cache contains model state computed from previous tokens. A read-only probe can reuse that state, though it will see no activations for the skipped rows. An edit can change the state. `begin_prompt` checks both the routing revision and the activation edit revision. Replacing or removing an edit invalidates an incompatible prefix. A zero-scale edit follows the same rule as a nonzero one, which lets the experiment check the invalidation path while preserving the numerical computation.

The live HTTP test used a separate 29-token prompt. The observer reused all 29 tokens at revision 18. Zero-scale and unit-scale steering at revisions 19 and 20 both missed the cache. Detachment also missed and restored the original response. Revision numbers identify this particular server lifetime.

## Compare scores at a common prefix

The benchmark in `crates/cli/src/bin/perf_qwen4_cuda/activations.rs` used the same 65 input IDs across eight conditions. The Spark ran Qwen4 on one GB10 GPU with an FP8 key and value cache and a DFlash2 drafter. The benchmark repeated the panel in two orders, reversing the four nonzero changes on the second pass.

`study_activation_logits` resets the runner and obtains the full next-token score vector for the shared prompt outside the generation timing interval. For each condition the benchmark records the maximum absolute difference from the unedited scores. This single statistic leaves the identity of the most affected vocabulary entry unknown. Comparing this fixed prefix avoids attributing a later change in the input sequence to a direct effect on the model's scores.

For generation, each condition combines ordinary and speculative decoding, a cleared and a reused prompt, and the two experiment orders. That gives eight continuations of eight tokens per condition. Each launch mode therefore contributes 16 score comparisons and 64 measured generations. The archived comparator matched the recorded score panels, token IDs, verification widths and summaries across graph and direct execution.

| Condition | Max absolute logit change | Changed continuations per mode | Warm DFlash2 median with graphs |
|---|---:|---:|---:|
| Disabled | 0 | 0/8 | 32.968 ms |
| Input probe | 0 | 0/8 | 32.899 ms |
| Zero steering scale | 0 | 0/8 | 33.061 ms |
| Unit steering scale | 20.078 | 8/8 | 99.055 ms |
| Remove head 0 | 6.049 | 0/8 | 32.658 ms |
| Remove expert 0 | 5.908 | 8/8 | 33.312 ms |
| Remove layer 0 updates | 19.906 | 8/8 | 172.394 ms |
| Detached | 0 | 0/8 | 32.969 ms |

The unedited and head-ablated warm speculative runs generated `[2, 80466, 30871, 9139, 1101, 271, 550, 33214]`. The expert-ablated run matched the first seven tokens and ended with ID 3437. Its verification record includes one additional expert-zero selection during generation. The score table describes predictions for the first token. To explain the changed eighth token, a follow-up experiment would need scores after the seven shared output IDs and separate control over the prefill and generation edits.

### Why the generation times moved

The baseline used one verification block of width eight. Under unit steering the warm speculative continuation became `[198, 32, 198, 32, 198, 32, 198, 32]`. The corresponding verification widths were `[8, 8, 8, 4]`, or 28 evaluated target rows. Removing layer updates gave `[8, 8, 4, 4, 4, 4, 4]`, or 36 rows. All three runs delivered eight tokens. A row beyond the first rejected proposal still contributes to an activation summary, even when it cannot appear in the final continuation.

Changing the target also changes how closely the draft matches it. The elapsed time includes the resulting changes in verification work. The observed 172.394 ms therefore cannot be interpreted as the cost of zeroing three buffers. The unchanged controls provide a narrower comparison, with graph medians close to 33 ms on this prompt. Each timing cell contains two observations. Neither a speedup nor a general overhead bound follows from these samples.

## Reproduce the measurements

The evidence at revision `d5e4754` lives in `ttmp/2026/12/19/DC-016--gpu-activation-probes-and-model-interventions`. Run the following from its `scripts` directory to verify the stored comparison without a GPU.

```sh
python3 01-compare.py graph.txt direct.txt | diff -u results.txt -
```

The reducer reconstructs physical row counts from the prompt length, cache hits and verification widths. It checks all expected phases and stages, zero-scale identity, complete ablation of selected coordinates and restoration of the original IDs. The raw `ACTIVATION_SCORE` records supply the sum of squares and finite count for the RMS calculation.

For a fresh device comparison, run the following in an isolated Spark workspace beside the CUDA release binary and the same target and draft directories.

```sh
./perf_qwen4_cuda --model ../q4 --draft ../draft --ctx 4096 --chunk 512 \
  --study-activations --iters 8 > graph.txt 2>&1
Q4_NO_GRAPH=1 ./perf_qwen4_cuda --model ../q4 --draft ../draft \
  --ctx 4096 --chunk 512 --study-activations --iters 8 > direct.txt 2>&1
```

The device fixture is `qwen4_activation_summaries_and_selected_writes` in `crates/cuda/tests/qwen4_kernels.rs`. Check `scripts/kernel.txt` for evidence of actual GPU execution. `crates/inference-programs/tests/activation.rs` exercises the Unix socket and queued revisions. The ticket's `scripts/02-operator-example.py`, `scripts/03-live.py` and `scripts/operator.txt` document the live policy, request sequence and result.

The study establishes that the selected values can be changed and that the original computation returns after detachment on this workload. A claim about model quality needs several prompts, a prespecified task metric and interventions chosen for that task. Studying only accepted tokens would also require retaining per-row measurements until verification resolves. The current records describe the work the GPU performed.

## Related reports

[[PROJECT REPORT - DC-008 - Measuring and changing Qwen4 expert selection on the GPU|The routing study]] changes which experts execute. The intervention here changes selected outputs after routing. [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round|The continuation study]] supplies a related use for internal measurements, locating the first difference between two computations that initially generate identical tokens.
