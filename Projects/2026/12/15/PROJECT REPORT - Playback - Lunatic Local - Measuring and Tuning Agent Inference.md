---
title: "Lunatic Local — Measuring and Tuning Agent Inference"
aliases:
  - Lunatic Local RTX study 3
tags: [project, project-report, playback, cuda, inference, blackwell]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-015
---

# How to measure a coding agent's inference workload

A coding session sends more than a list of independent prompts. The second request repeats instructions, the original task, a model response and a new observation such as a test failure. When the next edit changes an earlier instruction, part of that history ceases to be reusable. A fast token loop may make little difference if every turn processes a long prefix again.

Use text requests to one loopback server and the model files admitted in the previous chapters. The workload is taken from the implementation of this project, with real source excerpts and test observations. Use a fixed transcript so that one variant cannot make later requests shorter by generating less text. This is a replay of inference work. No generated command or patch from a model should run merely because it was returned as text.

## Who controls the experiment?

```mermaid
flowchart TD
    T[Fixed task and tool observations] --> R[Replay driver]
    P[Proposed setting] --> B[Start isolated server]
    B --> R
    R --> C[Compare outputs and cache use]
    C -->|match| M[Measure complete requests]
    C -->|difference| X[Record first mismatch]
    M --> A[Compare with reversed run order]
    A --> P
```

The simplest alternative is an independent fixed-prompt benchmark. Retain it for diagnosing arithmetic. The agent replay adds conversation history and user-visible timing. A separate proposal interface lets a coding model suggest changes without giving it control of the test or permission to run arbitrary commands. Use existing environment flags and release binaries first. Their effects are easy to reverse and require no new compiler service.

```text
freeze task transcript, expected control and allowed settings
evaluate control, candidate, candidate, control
for each process:
    wait for model readiness
    replay tool turns and cache edits in the same order
    collect hashes, usage, first output and elapsed time
reject mismatched work before comparing timings
feed measured observations into the next proposal
```

Review the objective with a small example. If three dependent requests take 1.0, 0.6 and 0.9 seconds, the service contributed 2.5 seconds. A second configuration taking 0.7, 0.7 and 1.2 seconds wins the first turn but loses the whole sequence. Use the sum of complete request times and expose the individual turns for diagnosis.

## What the transcript preserves

The task is the prefix-reuse investigation from RTX6-013. `scripts/01-capture.py` reads the original `crates/cuda/src/qwen4.rs` from Git at `982dca1`. It extracts the actual definitions of `save_prefix_ckpt`, `restore_prefix_or_reset`, `prefill` and `generate_stream`. The script then takes the seven final release chat observations from RTX6-012 and the seven changed rows from RTX6-013. It runs the existing cache comparison script and includes that result in the final tool observation.

The two assistant turns are fixed, concise summaries of the diagnosis and proposed change. They are deliberately authored inputs. This reconstructs a real engineering task without requiring an export of private chat history. Every policy sees the same messages, including any summary it would have written differently. The measurements therefore apply to replayed inference, not the ability of an agent to finish a task autonomously.

| Turn | What changes in the request | What to inspect |
|---|---|---|
| diagnose | Original source and measured cache miss | Initial prefill and first output |
| retry | Identical request | Whether a nonempty suffix can reuse earlier state |
| implement | A fixed answer and a question about the checkpoint boundary | Which part of the generation template survives the append |
| verify | Proposed repair, actual HTTP measurements and assertion results | Cost of a new tool observation |
| branch | Replace the initial system instruction | Whether a stale prefix leaks across branches |

An HTTP client supplies message objects. The engine converts them into its own tokens before comparing the history. Even an append can replace the previous assistant-generation marker. Record the actual cached count rather than estimating it from character counts. A complete retry also has a subtle constraint. The original Qwen4 checkpoint stores recurrent and convolution state, but no last logits. That is precisely the situation in which the interior checkpoint from the first milestone can help.

The serialized fixture is `scripts/turns.json`. Its SHA-256 is `19a57f790031aa4c2c2482019643cab98299ffc3b5a67580301407028599be09`. Rebuilding from the same pinned sources reproduced that digest. A change in the task should have its own result directory so timings from different transcripts cannot be merged.

## Measuring the stream

The live driver targets the base Qwen4 GGUF checkpoint on the one-rank RTX PRO 6000, one slot and a 16,384-token context. It uses the existing RTX6-012 model inventory and server lifecycle. The explicit model identifier comes from `GET /v1/models`. Each `POST /v1/chat/completions` carries a sequence of text messages with `temperature=0`, `reasoning_effort="none"`, `stream=true`, `stream_options.include_usage=true` and the same 32-token completion budget used in GB10-061. The task asks for one sentence. Full source patches and multi-page completions have different performance requirements.

```text
client timestamp t0    send POST
                       role event with no text
client timestamp t1    first nonempty reasoning or content delta
                       remaining deltas
                       finish reason
                       usage including cached token count
client timestamp t2    [DONE]

time to first output = t1 - t0
complete request     = t2 - t0
session objective    = sum of complete requests
```

A stream can start with a role announcement. Timing that event as visible output would understate latency. Conversely the last text may arrive before the usage record. `02-turns.py::consume` keeps reading to the terminal event. It concatenates content and reasoning separately, serializes those strings with stable keys and hashes the result. Hashing the response body directly would penalize different HTTP chunk boundaries or request identifiers. Hashing only the text would miss a change in the reasoning channel.

The recorded row contains the model ID, turn name, input tokens, cached tokens, generated tokens, finish reason, digest, first-output duration and full duration in nanoseconds. Durations use the same monotonic clock in one process. No server timestamp is subtracted from a client timestamp. The experiment intentionally excludes startup from the objective. It measures a sequence observed by a client after the server is ready. Each trial uses a fresh server to avoid inheriting another policy's in-memory checkpoints. The model sidecar remains on disk.

## Separating a proposed change from its evaluation

An optimization agent can propose a policy and a short explanation. The operator owns the exact executable, flags and commands. `03-search.py::proposals` accepts a nonempty JSON list of distinct named proposals. A proposal consists of two fields. For example, the first supplied candidate can be expressed as follows.

```json
[
  {
    "policy": "interior",
    "hypothesis": "The retry can restore an interior checkpoint and project only the final chunk."
  }
]
```

The hypothesis is saved as text. It is never used as a shell command. The following mapping is compiled into the evaluator.

| Name | Trusted binary directory | Setting |
|---|---|---|
| baseline | ordered | Disable the interior checkpoint on the corrected server |
| interior | ordered | Interior prefill checkpoint from RTX6-013 |
| one_stream | ordered | Set `QWEN4_NO_AUX_STREAM=1` to measure the cost of mixer synchronization |

The second proposal is a joint configuration of the checkpoint repair and the stream policy. If the first wins, the second comparison isolates the stream change. If it fails, the second comparison is against baseline and cannot isolate the stream contribution. Read the order field in the receipt before attributing a difference to one mechanism.

These are two concrete hypotheses supplied by the coding assistant. A separate model service is unnecessary to run them. An unrestricted program generator would require additional isolation, independent compilation and checks that the objective cannot be altered. Keeping proposal authority separate from measurement follows the evaluation concerns discussed by [FlashInfer-Bench](https://arxiv.org/abs/2601.00227) and [Robust-KBench](https://arxiv.org/abs/2509.14279). This controller changes a small set of inference choices. It never executes arbitrary generated CUDA.

### What can change a decision?

For each candidate run the incumbent, the candidate twice and the incumbent again. This gives one comparison in each order. One run per side would confound the change with a monotonic trend in clocks or caches. Two orders are the minimum needed to check the direction both ways. The result is a screening decision, without a claim of statistical significance.

```text
incumbent = baseline
for proposal in validated_list:
    logs = execute([incumbent, proposal, proposal, incumbent])
    compare every ordered turn with the first control
    require the same model, prompt count, output count, finish and digest
    check cache counts within each policy and zero reuse after the branch
    if any check fails:
        reject and report the first affected run, turn and field
    else if both candidate totals beat the corresponding control totals:
        incumbent = proposal
    else:
        keep the previous incumbent and mark the result inconclusive
    append the order, decision and incumbent to feedback.jsonl
```

Different policies may reuse different numbers of tokens. Requiring equality of that field between policies would disallow the intended optimization. The two runs of the same policy should agree on cache behavior for a deterministic transcript. The fixture's branch changes the first system instruction, before any stored long checkpoint, so a nonzero hit there needs investigation.

A candidate can win a latency comparison by truncating an answer, changing the work or corrupting a later turn. The identity check runs before the timing rule. Output parity with an existing control still does not prove the control is correct. When repairing a known bug, first establish the intended output with a trusted target and version that expectation separately.

## Run and inspect the experiment

The capture step needs repository history. The execution step consumes the already frozen JSON. The remote layout expected by the shared wrapper has `slim` for sources and scripts, `weights/q4gg` for the two-shard model, and `ordered/lunatic-local` for the checked server. Build the server from revision `b7f6d09` with `CUDA_SM=sm_120a cargo build --release --locked --no-default-features --features cuda -p lunatic-local --bin lunatic-local`. The server is limited to loopback port 18678. The helper prints version and help, runs the memory estimator, shows actual GPU headroom, polls readiness and sends SIGTERM to its own process when finished. Check that the GPU is idle and has space for the printed allocation before timing.

```bash
# From the source root
s=$(echo ttmp/2026/12/15/RTX6-015*/scripts)
python3 "$s/01-capture.py"
git diff --exit-code -- "$s/turns.json"
python3 "$s/04-test.py"

# From the workstation parent directory
s=$(echo slim/ttmp/2026/12/15/RTX6-015*/scripts)
python3 "$s/03-search.py" "$s/proposals.json" agent-results
cat agent-results/feedback.jsonl
```

The controller creates a new directory. `manifest.json` contains the task digest, proposals and policy mapping. The per-run logs hold the binary digest, device observations and complete TURN records. `feedback.jsonl` contains one decision per proposal. The next proposal inherits the current winner. This makes it possible to audit which policy each reported ratio actually compares.

## What the recorded tests show

While workstation access was interrupted I ran the evaluator against the four-run CUDA traces already captured under RTX6-012, using the same ordering and decision rule. These particular inputs are direct model calls on prose and code, each in greedy and seeded modes. Each archived duration is time to first callback plus time from first to last callback. They do not include the streaming transport. The ratios below test the evaluator on real device observations. They are not new measurements of the HTTP transcript.

| Archived checkpoint | First control / candidate | Reverse control / candidate | Decision |
|---|---:|---:|---|
| Dense Qwen3.5 | 1.0619 | 1.0635 | Keep |
| Routed Qwen3.6 | 1.0442 | 1.0435 | Keep |
| Flint | 1.0115 | 1.0123 | Keep |
| Qwen4 GGUF | 1.0008 | 0.9999 | Hold |
| Inkling with draft | Output mismatch | Comparison stopped | Reject under the equality rule |

For example the Qwen4 control took 1.790534 seconds and the first candidate 1.789077 seconds. In the reverse order the candidate took 1.791081 seconds against 1.790983 seconds for the control. The direction reversed. A decision based solely on the first pair would have promoted a result too small to reproduce even on the second pair.

The Inkling row illustrates the need to specify the target. An earlier draft implementation had a correctness issue. Changing it can cause the new version to disagree with the prior implementation. A strict old-output comparison correctly detects a difference. It cannot tell which implementation was right. The target comparisons in the earlier project report address that separate question.

The first five local test groups passed. They cover the archived decisions, malformed proposal names, a truncated or incomplete stream, a changed answer, the branch check and the propagation of the winner to a subsequent evaluation. The search test substitutes fixture observations only for transport. It explicitly makes a wrong candidate faster and verifies that the controller rejects it.

## The first live run exposed an unstable control

The workstation completed two searches on the same 3,620-token opening prompt. The first search, in `scripts/agent-results`, used the earlier release as control and the milestone-one executable for the candidates. It rejected both. Comparing only the first candidate with the first control would have blamed the checkpoint. In fact, the opening request had no cache hit, and the two unmodified control processes returned different diagnosis digests beginning with `32d39` and `1d008`. One alternate process even answered the identical first and second request differently. The HTTP parser in `crates/serve/src/http.rs::sample_of` returns greedy selection for temperature zero. There is no sampling draw to seed in that case.

### How sparse prefill changed the answer

Inspect `crates/cuda/src/qwen4.rs::launch_block_timed`. Beyond the dense prefix, the sparse-attention indexer scores pools of four neighboring token positions. The target selects a subset of those pools for attention. The single-row selector receives floating-point scores. On this checkpoint the tensor-core prefill selector receives their packed, nonnegative half-precision representations. Both selectors find a cutoff with a histogram of high bits followed by a histogram of low bits within the selected range.

The final pass writes block IDs. For example, take scores [2, 1, 1, 3] and a budget of three blocks. The cutoff is one. Blocks zero and three exceed it. Block one is the first eligible tie and fills the last place. The sorted output is [0, 1, 3]. A thread racing to claim the last slot might choose block two or reorder the first two winners. These are separate issues. Changing membership changes the keys and values read by attention. Changing order can change a finite-precision reduction even when membership agrees.

The packed implementation in `crates/cuda/cu/qwen4_ops.cu` used atomic increments to allocate output positions. Atomic increments give unique positions. They do not establish a deterministic order among competing warps. The float implementation already had an ordered pass. I moved it to `q4_emit_idx_topk` and called it from both `q4_qsa_idx_topk` and `q4_qsa_idx_topk_fp16`. Different input readers preserve the two score layouts. Reusing that pass avoids an extra sort and avoids a second tie policy.

```text
quota = top_k - number_of_scores_strictly_above_the_cutoff
visit groups of 256 blocks in ascending ID order
    form a bit mask of equal scores in each 32-lane warp
    tie_rank = earlier group ties + preceding warp ties + earlier lane ties
    take = score > cutoff or (score == cutoff and tie_rank < quota)
    use a second mask and prefix counts to assign each taken ID its output rank
    advance both counts before the next group
```

The existing selector launches 256 threads. The implementation therefore has eight warps per group. The output rank depends only on the logical input order. Idle lanes in a partial group do not contribute. The same reasoning holds when the cutoff is zero.

I extended `qwen4_qsa_idx_topk_deterministic_ties_and_sorted` in `crates/cuda/tests/qwen4_kernels.rs` to run the existing fixtures through both score representations. The original packed path failed on the first repetition, returning block 872 first where the reference starts at zero. The revised path passed the positive and zero-cutoff cases on the actual GPU. Compare `packed-before.txt`, `packed-after.txt` and `ordered-tests.txt`. This establishes a concrete ordering bug and a repeatable repair on the measured inputs. It does not prove the absence of every other source of nondeterminism.

## The matched workstation search

The second search used the corrected binary from `b7f6d09` for all eight processes. The control disables the interior checkpoint with `QWEN4_NO_INTERIOR_CHECKPOINT=1`. This isolates the cache change from the selector fix. The evaluator now checks the two control responses against each other first. The workload, server limits and proposal order stayed fixed.

| Comparison | First control ms | Candidate ms | Candidate again ms | Final control ms | Decision |
|---|---:|---:|---:|---:|---|
| Interior checkpoint against no interior save | 1,353.67 | 1,234.99 | 1,241.83 | 1,356.97 | Keep interior |
| One stream against interior with auxiliary work | 1,240.45 | 1,296.16 | 1,299.80 | 1,233.81 | Keep auxiliary streams |

The first comparison reduced complete session time by 8.8% and 8.5% in the two orders. The first repeat waited 222.53 ms for text on the control and 107.43 ms with the interior save. The reverse comparison was 226.03 ms against 109.44 ms. The new checkpoint restored 2,048 of 3,620 input tokens. The append and verification turns reused 3,620 and 3,660 tokens respectively under both policies. The branch restored zero. The improvement is concentrated on the identical retry. It will be smaller in sessions that never retry an identical prompt.

All 40 final HTTP responses had matching digests for each corresponding turn across the eight processes. The model reached the 32-token length cap in every final turn. This is a finite-budget inference measurement. It makes no claim about the completeness of a generated patch or the quality of the diagnosis. The two fixed summaries keep the subsequent requests independent of those truncated model replies.

Inspect `scripts/ordered-results/manifest.json` and `feedback.jsonl` alongside the eight raw logs. The sixth local test checks the fixture digest, a single executable hash, the output digest by turn, the retry count and the recomputed decisions. Use `python3 04-test.py` in the scripts directory. The earlier records are deliberately preserved to show how the rejected control led to a kernel test.

## Later

- Add independent transcripts for long edits and test failures before generalizing the workload.
- Consider a separate isolated build worker only when the experiment moves beyond the named policies.

## Companion chapter

The preceding report is [[PROJECT REPORT - Playback - Lunatic Local - Sampling and Expert Execution on Blackwell|Sampling and Expert Execution on Blackwell]].
