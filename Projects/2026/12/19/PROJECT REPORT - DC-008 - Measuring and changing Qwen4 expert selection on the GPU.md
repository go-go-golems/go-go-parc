---
title: "Measuring and changing Qwen4 expert selection on the GPU"
aliases: ["Programmable inference DC-008"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "03db0ed"
source_ticket: DC-008
---

# Measuring and changing Qwen4 expert selection on the GPU

A mixture-of-experts layer selects several feed-forward networks for each input row. Qwen4 on the DGX Spark selects eight. With the new hook we can measure those assignments inside inference, change the ranking before selection and verify which work actually ran.

> [!summary]
> A 129-row prefill produced 1,032 assignments in layer zero. A ranking adjustment increased selections of expert zero from 99 to 129 and changed the first output. Observation alone preserved the measured completions. Graph replay and direct execution agreed on all 13 scenarios.

## Defining the measured quantity

Let m be the number of input rows entering one target layer in one launch. For an expert e define n(e) as the number of selected row and expert pairs containing e. The router chooses eight distinct experts for each row, so the sum of n(e) over the layer must be 8m. This identity is useful even when the model output changes. It checks the number of assignments independently of their distribution.

Three useful statistics answer different questions.

- The sum of n(e) measures assignments. It depends directly on the row count.
- The number of positive n(e) measures distinct experts touched in the launch.
- The sum of ceil(n(e) / 8) measures how many groups of up to eight rows the corresponding packed path needs.

If nine rows choose the same expert, that expert contributes nine assignments, one distinct expert and two groups. The ceiling must be applied to each launch separately. Two launches with four rows for the same expert require two groups even though the combined count of eight would fit in one group.

The historical reconstruction in `scripts/01-route-groups.py` reads records preserved in commit `46f3d82`. At widths four and eight there were no differences between the distinct and grouped counts. At width sixteen the two measures differed in 5,071 layer observations and the grouped measure counted 8,838 additional groups. A predictor computed from draft IDs may use this relationship. The new measurements describe work that has already executed. A width policy cannot consult those future measurements when deciding the current launch.

## Where to instrument Qwen4

Read `launch_moe_and_shexp` in `crates/cuda/src/qwen4_runner.rs`. The shared expert executes independently of the routed set. For at most 64 rows the runner submits `ink2_moe_prep_fused`. Larger prefill batches compute gate scores, call `ink2_route_topk8`, build the offsets and quantize the activations. Both paths provide the selected IDs, their weights and the representation used to associate packed inputs with source rows.

```text
hidden activations
    |
    +-- small input --> fused gate, selection and packing --+
    |                                                     |
    +-- large input --> gate --> top eight --> offsets ----+
                                                          |
                                            read IDs and weights
                                            accumulate layer totals
                                                          |
                                            native expert projections
```

The new `q4_route_count` kernel in `crates/cuda/cu/inkling2_moe_sm120.cu` executes after either path on the same stream. Its argument layout is mirrored by `Q4RouteCountArgs` in `crates/cuda/src/params.rs`. One block initializes a shared histogram. Threads visit rows, validate the selected set and count assignments. After a barrier, threads divide responsibility by expert and add the hit counts and group counts to the request table. Different launches on this stream update the table in execution order.

The single-row packed specialization requires special treatment. It writes descriptors with an expert ID, a source position and a length. The ordinary offsets are not its source of truth. The diagnostic checks those descriptors directly. For the offsets path it compares each span with the independently counted assignments and checks that each packed entry points to an input selecting that expert. It also tests distinct IDs per row, admissible weights, the sum of the eight weights and the total number of assignments. These are structural checks. They do not independently evaluate the gate matrix or prove equality to a separately constructed permutation.

## Data movement and publication

A layer with E experts uses 2E + 3 unsigned 64-bit entries. Two arrays hold hits and groups. The final entries hold row count, split-path row count and diagnostic flags. For 40 layers with 256 experts the table occupies 164,800 bytes. The runner keeps a device table and a pinned host copy. Memory use is independent of how many verification rounds occur in a request.

`bind_routes` zeroes the device table before submission. `collect_routes` queues one asynchronous copy and waits for the stream before interpreting the numbers at request completion. This is a synchronous completion boundary for the request. No host wait is introduced between successive layers. Every nonempty layer and expert pair produces one `expert_dispatch` observation. The row total is repeated on each record for context. Summing it across expert records would count the layer multiple times.

`expert-count.ts` sums the hit and group values. `experts.ts` filters to the first layer and publishes a record per selected expert. `expert-flood.ts` deliberately emits every pair without a reader. Of 18,264 calls, the bounded event queue retained 256 and reported 18,008 lost. A saturated queue cannot supply a complete history. The aggregate counting trial independently recorded 158,720 assignments, 80,272 groups and zero diagnostic flags.

## Changing routing while preserving the native packing algorithm

```ts
on("before_route", r => {
  if (r.layer == 0) r.bias(0, 100)
})
```

The adjustment of 100 is a deliberate intervention chosen to make membership changes visible on this checkpoint. It is not a recommended inference setting. Both native selection paths already accept ranking bias. The program is evaluated for each layer when the revision changes. The runner supplies the resulting device vector to the existing kernels. They rank adjusted scores, compute normalized weights from the selected original scores and construct the associated packing. Editing just the output IDs after selection would leave incompatible weights and source mappings.

Two kinds of reuse need separate decisions. A captured graph contains device addresses and a sequence of launches. Turning a counter or bias binding on or off changes this structure and evicts the single-slot graphs. A new bias revision can use the same pointer and the same graph. The model's hidden activations still depend on the bias values. `begin_prompt` therefore invalidates the prefix when the active routing revision changes, including when a program is detached.

In the short test the unmodified and zero-bias runs both selected expert zero eight times in 94 rows. The active bias selected it 94 times. The same 32-token completion appeared in all three runs. Repeating the biased request reused all 30 prompt tokens and recorded only the 64 newly processed target rows. Removing the policy caused a fresh prefill and restored the original routing counts. The 129-row split prefill produced a different first token after the intervention. A change in selection can be detected even when a particular completion remains stable.

## Measurements and limitations

The exercise used a dedicated loopback server and the same synthetic request in both processes. The second process used `Q4_NO_GRAPH=1`. Each timing is the median of three warm 64-token HTTP calls in milliseconds.

| Mode | Graph enabled | Direct |
| --- | ---: | ---: |
| No observer | 486.30 | 489.51 |
| Count and validate | 489.94 | 492.87 |
| Emit into a saturated queue | 488.54 | 492.85 |
| Changed routing | 486.92 | 489.38 |
| After detach | 485.65 | 488.87 |

The counting difference was 3.64 ms with graphs and 3.36 ms with direct submission. These are whole-request measurements, including publication and scheduling effects. They do not isolate kernel time. The changed-routing trial produced a different answer. It cannot support a speed comparison at constant output. `scripts/02-compare.py` compares the two logs, including normalized message hashes and counts, and matched 13 scenarios containing eight detailed routing samples.

The device experiment covers single-slot CUDA. During the final build review I also rechecked the Vulkan proposer described in [[PROJECT REPORT - DC-006 - Choosing speculative work inside a running inference engine]]. The checksum-pinned CI shader compiler and Rust 1.90 completed the Vulkan model check. Physical Burst and MTP execution remains unmeasured. The next useful experiment on Spark is to join the measured groups to the earlier width predictions and evaluate the prediction error on held-out prompts.

## Source and further reading

The source for this study is `/home/manuel/code/others/llms/lunatic-local` at `03db0ed` on `research/decoding-compiler`. The ticket at `ttmp/2026/12/19/DC-008--programmable-gpu-execution-and-expert-routing` contains the implementation guide, diary and reproducible exercises. The preceding report is [[PROJECT REPORT - DC-007 - Defining the sampling distribution for speculative verification]].
