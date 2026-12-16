---
title: "Lunatic Local — Verifying Qwen4 and Restoring Prompts"
aliases:
  - Lunatic Local RTX study 1
tags: [project, project-report, playback, cuda, inference, blackwell]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-013
---

# How can two Qwen4 decoders disagree on a shared prefix?

A small head attached to a language model can guess the token after the one we are about to feed back. If the main network processes both inputs together, it can test the guess and, for a correct guess, produce one more answer. This is multi-token prediction (MTP). On Swift, running the original verification benchmark with one proposal matched the first five output IDs of the ordinary decoder. Then ordinary decoding emitted 9564 and MTP emitted 9338. The sentence changed. Which computation first changed, and can we remove that difference without losing all the time saved by processing two rows at once?

We will trace the two implementations and solve a related state problem. The same service reported zero reuse on a second copy of a 9,534-token prompt. One task compares the state of two executions at a token boundary. The other must preserve the state at a boundary and reuse it in a later execution.

## Supported experiment and decision

Use the pinned base Qwen4 and Swift two-shard GGUF files from RTX6-012, Linux CUDA on the single RTX PRO 6000 Workstation Edition, one rank and text within the allocated context. Greedy single-proposal generation is the MTP comparison. Cache tests cover ordinary chat with the same tokenized history, an extension and an edit, using one slot. The existing native NVFP4 path is a separate implementation. Data here concern the GGUF path in `crates/cuda/src/qwen4.rs`.

The simplest reliable reference is ordinary one-row decoding. It does not amortize the shared weights across simultaneous predictions. Try to retain the batched computation. Require complete equality with the ordinary target before recommending a speculative speedup. For reuse start with a complete interior prefill chunk. Saving the entire prompt looks simpler, but the checkpoint contains no pending next-token distribution and the restore API expects a nonempty suffix.

```mermaid
flowchart TD
    P[Prompt IDs] --> C[Complete prefill chunks]
    C --> S[Checkpoint before final chunk]
    C --> T[Final rows and first output]
    S --> R[Matching later prefix]
    R --> T
    T --> A[Ordinary step]
    T --> B[Anchor and proposal]
    B --> V[Target verification]
    A --> D{Same first target row?}
    V --> D
    D -->|no| E[Compare intermediate operations]
    D -->|yes| F[Check commit and next state]
```

## Work through a rejection

Suppose the model has consumed a prompt of length five. It emits ID 11751. Position five still awaits that input. If the draft proposes 13, the block consists of [11751, 13]. Row zero predicts the successor of 11751. Row one predicts the successor of 13, conditional on 13 having been correct. When row zero chooses 13, both input rows may be committed. When it selects a different ID, only row zero is committed. The target correction becomes the next input. The current token history excludes that correction until the engine consumes it.

```text
predictions = target([anchor, guess], start)
accepted = int(predictions[0] == guess)
keep = 1 + accepted
commit recurrent state at start + keep
record input_ids[0:keep] in the written KV history
emit guess if accepted and callback allows
emit predictions[accepted] within the output budget
```

Do not infer the first error from the first visibly different word. The output head can produce the same winning ID for two different hidden vectors. Replay the fixed prefix, record hashes of corresponding residual rows after each block and locate the first unequal hash. A mismatch proves different bytes. A match is a useful diagnostic but does not prove numerical equivalence.

## What a layer consumes

Open `crates/cuda/src/qwen4.rs` at `launch_trunk_body_ex`, then follow `launch_block_timed`. The horizontal axis of each intermediate matrix is the hidden dimension. Each row corresponds to a token position. A one-row decode and the first row of a two-row verification have the same causal inputs. That gives us a local test independent of the grammar of the answer.

1. The token and its position select the embedding and per-layer embedding (PLE) contribution. The hyper-connection (HC) residual stores several streams per position. The pre-mixer projection produces a normalized input and quantized codes plus scales.
2. A recurrent layer projects the input into queries, keys, values and gates. A short convolution keeps earlier rows. The gated delta network (GDN) updates a matrix state in token order. Attention layers instead consult keys and values of earlier tokens. The sparse index also has a short raw tail, needed while forming the next group.
3. The post-mixer residual feeds the router. It scores experts, chooses a subset and assigns combination weights. `QscMoeExperts::launch_prequant` in `crates/cuda/src/qsc_cuda.rs` consumes the assignments, activation codes and scales. A shared feed-forward network also runs. The CUDA kernel `q4_moe_shexp_combine` in `crates/cuda/cu/qwen4_ops.cu` combines those results into the residual for one rank.
4. The final vocabulary projection yields one score per token. Greedy selection returns the index of the largest score. A small change in a hidden value can survive rounding, change a routing decision or change the winner much later. Token equality and intermediate byte equality answer different questions.

The kernel dispatcher knows the number of rows before launch. The single-row and two-row variants can assign different groups of multiply-adds to each lane. Floating-point addition rounds after each instruction. Changing the partition can change the result even with the same weights and input. An exact speculative algorithm assumes that the target distribution used in verification is the desired target. See [Leviathan, Kalman and Matias](https://arxiv.org/abs/2211.17192) and [Chen and colleagues](https://arxiv.org/abs/2302.01318). Neither algorithm makes two different finite-precision evaluations identical.

### Reproducing the first difference

Use a disposable checkout of `982dca1` for the instrumentation. From that checkout, set `scripts` to the absolute directory containing this ticket's Python files. The scripts emit source so the input file stays intact until the generated copy is ready. Build the CUDA target on Linux. The probes explicitly synchronize CUDA and read device data. Keep graphs off and exclude this executable from timing comparisons.

```bash
python3 "$scripts/01-trace.py" crates/cuda/src/qwen4.rs |
    python3 "$scripts/03-stages.py" > /tmp/q4-instrumented.rs
cp /tmp/q4-instrumented.rs crates/cuda/src/qwen4.rs
CUDA_SM=sm_120a cargo build --release --locked --features cuda \
    --no-default-features -p lunatic-local --bin perf_qwen4
QWEN4_NO_GRAPH=1 target/release/perf_qwen4 --model "$SWIFT" \
    --tp 1 --ctx 8192 --gen 128 --n-draft 1 --parity > layers.txt 2>&1
python3 "$scripts/02-diff.py" layers.txt
```

At position five the ordinary residual hash after layer zero is `699e0d876768a899`. The corresponding first row of the two-row pass is `f77d18dc1e732276`. Compare only until the histories diverge. The same token occurring later at the same offset is insufficient evidence that two prefixes agree.

The first projection probe samples a prefix of the scratch buffer. Its hashes differed. The sampled mixer output and the intermediate normalized codes matched at this position. We therefore tested two changes in temporary builds.

| Experiment on Swift | Equal IDs in the 128-token run | Interpretation |
|---|---:|---|
| Disable only the post-verification graph | 79 | Capturing that graph is unnecessary for the failure |
| Skip the special one-row GEMV branch and disable `LUNATIC_GEMV_M4_FAST` | 127 | The projection probe agrees but the expert-stage residual still differs |
| Also disable the one-row HC split and GDN specialization, MoE ILP and constant-time expert lookup | 59 | Forcing more common code paths does not establish equality |

The latter two builds also alter the ordinary side of the comparison. They are interventions to isolate an effect. Their match counts cannot justify shipping a replacement for the original target. The combined expert output depends on more than the activation codes we hashed, including scales, router weights and residual inputs. No single kernel has been established as the sole cause.

### An exact one-row experiment

`Qwen4Cuda::generate_stream_mtp_synced` recognizes `LUNATIC_MTP_SERIAL_VERIFY=1` for one draft on a single rank and stage. It calls the same `generate_single_row` loop as plain generation. The draft head still executes. We count its matches but never condition the next target input on an unchecked prediction.

```text
anchor = prefill(prompt, capture_mtp = true)
while callback accepts anchor and another token is wanted:
    guess = run_mtp_step(anchor, position, kv_only = false)
    chosen = step_m1(anchor, position)
    count a match if guess == chosen
    copy target residual row zero into the next draft input
    record anchor in draft history and advance the draft length
    anchor = chosen
```

This measures proposal quality at the cost of an extra forward operation per input. The normal batched route still exists. Use plain decoding for ordinary single-row semantics at lower cost. Use serial verification to inspect the proposals themselves.

## What constitutes a reusable prefix?

A cache hit is a statement about input token IDs and the validity of the corresponding device state. A matching string alone is insufficient. A chat template may insert different control tokens, or the last word can tokenize differently after an edit. The KV arrays are shared across checkpoints. Their recorded IDs establish whether the bytes at the required positions still belong to this prefix.

```text
prompt length 9534, chunk length 2048

0       2048      4096      6144      8192        9534
|---------|---------|---------|---------|-----------|
                                        ^           ^
                                  interior       full prompt
                                  checkpoint     checkpoint
repeat                            restore here   replay 1342 rows
extension                                        eligible if IDs match
```

`save_prefix_ckpt` saves the live GDN and convolution states, PLE convolution, the sparse index tail, token IDs and, where valid, the hidden input of the draft head. `restore_prefix_or_reset` picks the longest strictly shorter matching checkpoint whose KV history is still intact. A draft request additionally requires matching draft state. Reusing all 9,534 rows would require caching the last distribution or replaying the last input from an earlier valid state.

We instead save one interior checkpoint when the remaining rows fit into the final chunk. This preserves the original chunk partition on a repeat. Saving every chunk costs more device copies and displaces useful checkpoints. Three slots suffice for the interior, full prompt and generated turn. The existing device budget in `crates/cuda/src/runtime.rs::default_prefix_slots` provides four here. Smaller budgets below three keep their existing policy. A one-chunk prompt has no such boundary. Both greedy and sampled prefill use this rule. The sampled entry point now reuses the existing implementation with its draft flag cleared.

The HTTP boundary is `POST /v1/chat/completions` with streaming usage enabled. Read `usage.prompt_tokens_details.cached_tokens`, time the first nonempty text or reasoning delta and hash the two output strings with a separating zero byte. A branch that changes the beginning must run from a cold prefix. A later edit may still reuse a valid earlier chunk.

## Measurements and implementation checklist

The HTTP server ran with one slot, context 16,384, draft disabled and reasoning disabled. The direct benchmark used context 8,192 and one draft. These differ in KV precision as well as the task. Compare observations only within a column.

| Checkpoint | Prior repeat ms | New cold ms | New repeat ms | Late edit ms | Plain tokens/s | Serial verification tokens/s |
|---|---:|---:|---:|---:|---:|---:|
| Qwen4 | 585.581 | 583.129 | 88.641 | 93.461 | 311.00 | 273.81 |
| Swift | 589.361 | 583.794 | 88.507 | 88.681 | 311.02 | 273.87 |

These are individual runs. A repeat reused 8,192 rows in each model, compared with zero in RTX6-012. A real continuation reused 9,537 of 9,554 input rows and a changed first line reused zero. All seven named HTTP cases per model preserved the prior token counts and output hashes. The serial check matched 24/24 and 128/128 IDs on both models. Of 127 proposals, 99 matched on base and 104 on Swift. Each still required the full target evaluation.

To repeat the experiment from the workspace that holds `slim`, `weights` and the release directories, compile `perf_qwen4` and `lunatic-local` with the CUDA features shown above, put them in `m1`, then run `bash slim/ttmp/2026/12/15/RTX6-013*/scripts/04-check.sh`. That driver uses the model paths and lifecycle from RTX6-012, including the memory estimate and loopback readiness probe. Copy the two `cache-*.txt` and two `serial-*.txt` outputs back into this ticket's scripts directory and run `python3 05-assert.py` there. The original traces are in `layers.txt`, `stage.txt`, `uniform.txt` and `unified.txt`. The first stage file used a two-rank partial buffer for the expert probe. Ignore its zero expert hashes. The two intervention files use the correct single-rank residual.

Before changing defaults, check the following.

- Verify exact history, actual device ownership and draft validity before every restore.
- Read the last output with a nonempty remainder. Check that changing an early token produces a miss.
- Compare whole ID sequences. The fraction of accepted proposals alone says nothing about agreement with ordinary generation.
- Exclude the instrumented binary from performance claims. Each diagnostic read introduces synchronization.

## Later

- Isolate the shared-expert intermediate, scales and router weights separately. The faster batched path still differs from ordinary decoding.
- Test sampled and multi-rank restores independently before extending the measured cache claim.
- Consider last-logit storage for single-chunk repeats if short requests justify the extra storage.

## Companion chapter

The preceding report is [[PROJECT REPORT - Playback - Lunatic Local - From DGX Spark to Workstation Blackwell|From DGX Spark to Workstation Blackwell]].
