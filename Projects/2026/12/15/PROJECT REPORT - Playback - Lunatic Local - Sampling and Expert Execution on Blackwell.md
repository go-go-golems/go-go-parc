---
title: "Lunatic Local — Sampling and Expert Execution on Blackwell"
aliases:
  - Lunatic Local RTX study 2
tags: [project, project-report, playback, cuda, inference, blackwell]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-014
---

# Where does the next token get chosen?

An inference request has two different kinds of selection. Within a mixture-of-experts layer a router selects the small set of feed-forward networks that will process the current activation. At the end of the model a sampler selects a token from the vocabulary. The first choice changes the vector carried to the next layer. The second changes the text and therefore every subsequent model input. Both can use a top-k operation, but the lists, dimensions, normalization and correctness requirements differ.

This chapter evaluates GPU-resident selection, speculative generation and quantized expert execution together. It follows the single-device text configurations in RTX6-012. We use fixed prompts and seeds, plus a separate candidate for each mechanism. The measurements apply to these checkpoints on the RTX PRO 6000 Workstation Edition. One measurement cannot establish a crossover for every precision or request length.

The final build enables a checked GPU shortlist on the single-device Qwen3 runner and sampled block verification on the measured Inkling DFlash2 configuration. It retains the existing Flint dispatch. The experiments below explain the decisions, including the routed Qwen proposal that failed the token comparison.

## The experiment

```mermaid
flowchart TD
    I[Activations] --> G[Router and selected experts]
    G --> M[Combine with shared expert]
    M --> L[Vocabulary logits]
    L --> D[GPU selection]
    L --> H[Full host row]
    D --> O[Committed token]
    H --> O
    O --> V[Propose and verify subsequent positions]
```

A logit is a score before normalization. For a positive temperature the selector ranks candidates, rescales the scores, computes probabilities and draws from a deterministic random sequence. Speeding up the scan can change the sequence if ties are broken differently. A device sampler is attractive because the host receives a single integer instead of one float per vocabulary entry. Its simplest alternative is the existing host implementation, which already defines the reference behavior for Qwen3, Flint and Inkling.

The technical questions for this milestone are separable.

- Can the GPU determine which parts of the vocabulary the host actually has to inspect, while retaining the exact original draw?
- Can Qwen3.6 reuse its existing proposal and verification interfaces with the selected checkpoint? If an embedded proposal layer is absent, measure a proposal drawn from committed history.
- Can Inkling use a block of eight inputs for sampling while preserving the ordinary target draw at each committed position?
- On Flint, how do grouped expert kernels compare when prefill creates many assignments but the assignments are spread across experts?

```text
for each proposed token at absolute position p:
    compute target logits on the verified prefix
    choose the ordinary target token using the next random draw
    accept the proposed token if it equals that choice
    otherwise stop and commit the target correction
```

This coupling preserves the ordinary sampled sequence if the row logits and draws match. The simpler greedy-only verifier cannot answer a positive-temperature request. A rejection sampler operating on probability ratios can preserve a distribution but would require the proposal probabilities and has a different seeded comparison. The first experiment uses target draws.

## Read a single request from the outside in

Start in `crates/cli/examples/cuda_replay.rs`. The example selects a tokenizer for the model format, opens a `CudaEngine` and resets it for each task. `CudaEngine::generate_stream` in `crates/cuda/src/engine.rs` selects a model-specific runner and invokes the callback for each output ID. An ordinary request with temperature zero uses argmax. The seeded request in this example uses temperature 0.6, top-k 20, top-p 0.95, no min-p filter and seed 42. These are the same workloads used to qualify RTX6-012.

The input is a nonempty text prompt within the context, with a positive generation budget. Each run uses a single CUDA rank and the existing single-stream entry point. The Inkling experiment uses the installed block-eight DFlash2 model and a synchronized target and draft position. The lookup experiment concerns routed Qwen3.6 GGUF. The candidate selector also runs on the dense Qwen3.5 path. The weight receipts in RTX6-012, under `scripts/wave-fetch.txt` and `scripts/inco-fetch.txt`, identify the dense Qwen3.5-4B Q4_K_M, routed Qwen3.6-35B-A3B UD-IQ4_XS, Flint v1.1 NVFP4 and the Inco drafter for Inkling-2-Mini. The measured inputs use the tokenizer vocabulary for each checkpoint. The shortlist operates on the finite logits in one unsharded row under the runner’s existing sampling policy. TP, multi-request batches, image encoders and new weight formats are outside these measurements.

There are three times to record.

- Start to first output includes prefill. Prefill computes all prompt activations and constructs the state used by the next token.
- First to last callback covers the remaining outputs. A 128-ID run contains 127 such intervals.
- Server response time also includes tokenization, queuing, serialization and stream completion. The next chapter measures that boundary.

For the two long cases the rate in this chapter is `254 / (prose_seconds + code_seconds)`. Never average the two rates directly. A slow task accounts for more of the time even when both have the same token budget. The extended workload adds an arithmetic-preserving code edit and structured JSON generation. Its numerator is 508 intervals per policy, excluding warm-up. Its second sampled seed, 7632647173703958409, is the seed used by the HTTP client. The direct example uses an 8,192-token context and resets the engine between cases.

## Inkling and the state of a sampled block

An Inkling layer can be visited more than once. A tap records a hidden activation at a specified visit. The loaded draft configuration takes taps at visits 5, 23, 41 and 48. The DFlash2 context projection consumes those features. The draft predicts continuations for the current anchor. It can be wrong, including on the first guess. The target is responsible for choosing every emitted ID.

The preexisting greedy path can project the vocabulary directly into winning IDs. Once that happens, the distribution needed by a stochastic policy is gone. For positive temperature the new path requests full target score rows. That costs memory traffic, but the existing scratch arena already reserves the rows. The code uses the allocated vocabulary size for the stride, then reads only the unpadded entries for sampling. The installed model has 200,058 valid IDs. A consumed score row therefore transfers 800,232 bytes of FP32 values.

```text
positions             p       p+1     p+2     p+3        ...
draft inputs          A       d1      d2      d3         ...
target draws          d1      X       unused  unused     ...
                               X != d2
state after commit    [ A       d1 ]   X is next anchor
random draws spent      1        2
```

Row zero describes the distribution after consuming A. Accepting d1 makes row one valid. A correction X at row one invalidates every row conditioned on d2. Exactly two input rows have been consumed, even though the callback has received d1 and X. The KV cache may contain later speculative bytes. The committed length excludes them. The pending anchor X will be consumed at the next forward pass.

### Implementation sequence

Read `crates/cuda/src/runner.rs` in the following order.

1. `prefill_logits(ids, capture)` fills the prefix, then projects its last row separately. When the candidate is enabled both pieces must commit taps. A draft with a shorter context would propose against the wrong prefix.
2. `propose_only_device_body` writes a block into the existing round buffer. The header holds the target and draft positions. The next words hold the anchor and proposed IDs. `embed_proposals` now supplies the common embedding step for greedy and sampled verification.
3. `forward_post_embed_body` requests verification convolution storage, captured taps and one logit row per input. The greedy graph can use a fused winner selection. The sampled path needs the rows and therefore cannot replay that graph unchanged.
4. `sample_host_logits` selects the next ID in the same order as ordinary sampling. Only the next eligible row is transferred. Stop at rejection, stop from the callback or the output budget.
5. `commit_verify_round` records the convolution and draft context for the consumed inputs and advances both positions. Near the end of the allocated context, `step_logits_inner` advances a single row with capture enabled.

```text
draw the first anchor from prompt logits
while another output fits:
    if there is no room for a complete verification block:
        consume anchor with the normal sampled step
        continue
    proposed = draft(anchor, committed_taps)
    rows = target_logits(proposed, save_intermediate_state = true)
    used = 0
    for each next eligible row:
        next_id = sample(row, current_random_state)
        used += 1
        emit next_id
        stop this block if streaming ended or the next guess differs
    commit_verify_round(used)
    anchor = next_id
```

This implementation uses a coupling to ordinary target draws. It differs from speculative rejection sampling with a correction distribution. The latter is useful when proposal probabilities are available and marginal distribution is the contract. Here the goal is direct comparison with the existing seeded decoder. Even identical random draws can yield different IDs if batched evaluation changes the finite-precision scores. Compare the entire trace. [Speculative decoding](https://arxiv.org/abs/2211.17192) explains why a verifier must account for proposals that were not accepted.

### What ran on the workstation

| Inkling with DFlash2 | Greedy tokens/s | Seeded tokens/s | Long-case accepted / proposed |
|---|---:|---:|---|
| Existing adaptive greedy schedule | 406.01 | 192.71 | 178 / 318 greedy |
| Fixed greedy width | 365.73 | 193.09 | 186 / 497 greedy |
| Sampled target blocks enabled | 407.14 | 295.59 | 172 / 574 sampled |

The sampled candidate produced the same IDs on the warm-up, prose and code prompts for both policies. Using the original adaptive control, the seeded speed ratio was 1.53. The two long seeded tasks took 1.3180 seconds between first and last callbacks in aggregate, compared with 0.8593 seconds for the candidate. In the reverse order, using the same executable for both settings, the candidate reached 295.10 and the control 192.92 tokens/s. Both orders preserved all six traces per comparison. The fixed greedy run accepted more tokens yet required more proposals and ran slower. Acceptance count alone does not select the schedule.

The sampled verifier uses eight inputs because the installed draft emits a block of eight. The adaptive width policy remains in the greedy branch. At load time `rtx_workstation` in `crates/cuda/src/runtime.rs` requires SM120a, one slot, an unsharded model and the exact device name `NVIDIA RTX PRO 6000 Blackwell Workstation Edition`. In `InklingCuda::generate_stream`, automatic sampled verification also needs the FP8 draft, vocabulary projection and KV settings, a compatible block-eight DFlash2 model and equal draft and target positions. Setting `INK_SAMPLE_VERIFY=0` restores ordinary sampled stepping. An explicit value of one can test other precision settings, subject to the runner’s block, position and rank checks.

## Qwen vocabulary reduction with a checkable bound

A vocabulary row has one score per candidate token. Transferring all scores for one draw can be expensive. An existing kernel in `crates/cuda/cu/tp_comm.cu`, `tp2_sample_topk_stage1`, divides the row into 64 contiguous ranges. Each thread block writes its four highest scores and their IDs. The ABI uses 256 score words followed by 256 ID words. A single result occupies 2,048 bytes. Reading only that buffer is attractive, but simply taking its largest 20 scores can be wrong. A single range can contain five of the true top 20.

Let c be the largest fourth-place score over the 64 ranges. Every omitted score is at most c. If at least k retained scores are strictly above c, no omitted score can enter the selected set. For instance, suppose two ranges report [9,7,6,4] and [8,5,3,2]. Their bound is 4. A request for three returns [9,8,7]. A request for six must inspect the full row because the sixth score lies at the bound.

```text
groups = gpu_top_four_per_range(logits)
ceiling = max(group.fourth for group in groups)
candidates = finite scores strictly above ceiling
sort candidates by descending score
if fewer than k remain or a tie touches the selected prefix:
    read full logits and run the host scan
else:
    use the common probability and random draw code on the first k
```

The strict comparison and tie fallback preserve the existing host visitation policy. This matters even for ties between two selected tokens, because cumulative sampling depends on their order. The fallback has consumed no random numbers. `host_sample_k` preserves the engine's current upper bound and zero convention. `sample_selected` in `runner.rs` computes the normalized sampling policy for both paths.

`Qwen35Cuda::launch_trunk_body` inserts the shortlist stage for the one-device full-logit head. The single-sequence runner enables it on the workstation identified above. Set `Q35_GPU_SHORTLIST=0` to force a full read, or `Q35_GPU_SHORTLIST=1` to explicitly request the optimization on an unsharded runner. The first draw remains on the host. Later rounds read the small result first. Set `Q35_SHORTLIST_STATS=1` to see how often the bound succeeds. The implementation reuses the argmax scratch allocation, enlarged to hold the kernel's output. A failed bound costs an extra read. It is essential to measure this fallback frequency on real vocabulary distributions.

### Changing the partition

In the first experiment the 64 contiguous ranges gave a useful bound on only 15 of 254 dense and 17 of 254 routed draws. Dense decode fell from 360.97 to 360.18 tokens/s. Routed decode fell from 304.54 to 302.80. The shortlist added a transfer to almost every ordinary read. If four strong scores occupy neighboring token IDs, the fourth becomes a high bound for the entire row.

The next version assigns token ID `i` to thread block `i mod 64`. This preserves the original stage-one result size and the proof above. Each nonnegative ID has a unique quotient and remainder on division by 64. Consequently every valid ID still belongs to exactly one block, including the final incomplete group. The cost is strided access. We measured whether fewer full-row transfers offset it.

```text
block b, thread t
    visit b + 64 * (t + 256 * j) for j = 0,1,... within the vocabulary
    keep four local winners
    reduce those winners over the block four times
    write scores at 4*b and IDs at 256 + 4*b
```

The implementation specializes `tp2_sample_topk_impl` in `crates/cuda/cu/tp_comm.cu`. Existing tensor-parallel callers retain their contiguous layout. The new symbol `q35_sample_topk_striped` shares their local reduction and uses the 256 threads per block required by that reduction. On receipt, `certified_top` checks the bound and ties before `sample_selected` can consume a draw. The host limit is 64, including the existing convention that a requested zero selects this limit. Unit tests cover every integer k from 1 to 64 and compare the resulting random state.

| Extended sampled run, seed 42 | Control first | Striped second | Striped first | Control second |
|---|---:|---:|---:|---:|
| Qwen3.5 dense, tokens/s | 359.10 | 380.07 | 380.06 | 360.62 |
| Qwen3.6 routed, tokens/s | 303.25 | 316.17 | 316.14 | 301.90 |

Both orders also improved at the second seed. In the final build, across both seeds and the four longer tasks, the dense run avoided 1,010 of 1,016 full reads and the routed run avoided 989. The denominator counts every output interval after the first draw. The remaining 6 and 27 draws were computed by the ordinary host scan. These counts explain why a kernel with less favorable memory access can reduce total time.

## Why the routed history proposal was removed

The following experiment describes revisions `e7618b1` and `85b843e`. The final runner has no `Q35_LOOKUP` option and allocates no extra history-verification slots for this model.

The routed configuration in `crates/cuda/src/qwen35.rs` excludes the dense next-token head. Requesting a draft count does not create the missing head. With `Q35_LOOKUP=1` the experimental single-rank greedy route built the existing `Q4SuffixTable` from the restored token history. The name refers to the original Qwen4 implementation in `crates/cuda/src/qwen4.rs`. Its input is just token IDs. A four-ID key and exact comparison retrieve a known continuation. No extra model weights are needed.

The non-speculative loader usually allocates one recurrent state. A verified pair needs a rollback point. The opt-in route allocates the same circular state slots as the existing Qwen MTP implementation. The frame sent to CUDA must describe that allocation in prefill, one-row execution and `verify_batch`. Changing the allocation alone would leave kernels writing the same slot.

- A miss performs one ordinary step and inserts the consumed anchor.
- A hit verifies the pair. If the first prediction equals the guess, keep both rows and emit the guess before the second prediction. Otherwise keep the anchor and use the first prediction as the correction.
- Advance the recurrent slot and append exactly the kept prefix to the written KV history and the lookup table. Check the remaining output and context budgets before requesting a pair.

A second drafter network would introduce a checkpoint dependency. Reusing history gives an immediate experiment with the installed routed checkpoint. It is most useful on repeated code. For prose, few keys may have a known continuation. A changed batched prediction is also a reason to reject the candidate even if the implementation commits the correct number of rows.

The first version accepted an exact four-ID suffix. On the code task its greedy output first changed at zero-based index 42, from ID 52589 to 10278. To exclude shorter ambiguous matches we also required six consecutive IDs, excluding both the original key length and its one-token extension. With this change both extended trials still diverged at index 42 on code and index 106 on JSON. The replay does not isolate whether the first numerical difference arose in the batched target or in state handling. The output mismatch is sufficient to retain single-row greedy execution. The sampled shortlist remains independent of proposal generation.

## Expert dispatch on the two routed models

The expert launcher has separate regimes. For a small number of token-expert pairs it uses specialized matrix-vector kernels and indexing schemes. For larger groups the implementation selects a matrix-matrix kernel based on the stored weight format, activation layout, device capability and average assignments per expert. Expert routing is sparse. An input of M rows with K selected experts per row generates M times K assignments, distributed unevenly over E experts. The average is M times K divided by E.

For the installed Flint model a 2,048-row prefill with six selections and 256 experts has 48 assignments per expert on average. The existing native grouping rule in `QscMoeExperts::launch_prequant` uses 64, based on a different GPU. The natural experiment is to force native SM120 NVFP4 at 48 and measure it directly. The alternative is the existing path using a higher precision activation representation. The [CUTLASS SM120 NVFP4 example](https://github.com/NVIDIA/cutlass/blob/main/examples/79_blackwell_geforce_gemm/79a_blackwell_geforce_nvfp4_bf16_gemm.cu) is a useful reference for the hardware operation. The local dispatcher and tensor shapes determine what actually runs here.

| Experiment from `scripts/01-experts.sh` | Control | Candidate | Decision |
|---|---:|---:|---|
| Qwen3.6, 2,048 prompt rows, disable expert instruction-level parallelism | 116.2 and 116.3 ms | 116.4 and 116.4 ms | Keep existing dispatch |
| Qwen3.6, 128 generated tokens | 296.07 and 296.08 tokens/s | 296.12 and 296.04 tokens/s | No consistent speed difference |
| Flint, 2,048 prompt rows, force native FP4 | 91.7 ms clean control | 99.6 and 99.6 ms | Reject forced setting |

The first Flint control overlapped another model load. It remains in `experts.txt` and is excluded here. The independent forced-path replay also differed from the archived ordinary trace in all six comparisons. On the long greedy prose input the first ID changed from 630 to 1978. On the code task it changed from 1978 to 27961. No change to the FP4 crossover is warranted by this evidence. The same-binary control in `flint-current.txt` reproduced all six disagreements against `flint-alt.txt`. Forced native FP4 was also slower on the prefill shape, so the existing rule remains in force.

The Qwen run loaded as plain one-row despite asking for one draft. Disabling `LUNATIC_MOE_ILP` exercises the existing policy toggle, whose applicability depends on format and pair count. It does not establish that every layer used an alternate kernel. Its measurements are independent of the new history verifier.

## Results with the automatic settings

The final comparison pairs the extended one-row controls with `f1dbdfc` using no policy overrides. Every direct trace matched, including the greedy and warm-up cases. There are five tasks, three modes and three models, giving 45 comparisons. Each of the following rates measures completed output intervals per second. The columns labeled A and B correspond to seed 42 and the HTTP seed.

| Model | Greedy control → final | A control → final | B control → final |
|---|---:|---:|---:|
| Qwen3.5-4B | 395.20 → 395.19 | 359.10 → 380.23 | 359.08 → 380.29 |
| Qwen3.6-35B-A3B | 326.67 → 326.87 | 303.25 → 316.77 | 303.25 → 316.67 |
| Inkling-2-Mini with Inco | 498.89 → 499.08 | 193.26 → 368.97 | 193.26 → 392.13 |

For Inkling the first seed accepted 382 of 896 proposals. The second accepted 391 of 840. Seven proposals fit in each eight-input block, so these counts imply 128 and 120 block calls respectively. A block that accepts a longer prefix consumes more outputs for the cost of one target pass. The exact benefit therefore depends on the text and seed. The four-task rates use a different prompt mixture from the earlier two-task comparison. Use the matched control in each row when computing speedup.

### Checking the server boundary

Run `POST /v1/chat/completions` with one slot and a context of 16,384. The streaming client in `RTX6-001/scripts/05-seeded.py` asks for a Python LRU cache with tests. It records the first nonempty delta, stream completion, usage and a SHA-256 digest. For Inkling this includes a separator between reasoning and visible text. For Qwen3 the digest covers the content field. HTTP equality here refers to these fields and counts. Only the direct replay records the complete token ID vector.

| Model | Completion tokens | First delta, ms | End of response, ms | Time saved |
|---|---:|---:|---:|---:|
| Dense Qwen | 512 | 23.2 → 23.2 | 1,459.0 → 1,388.8 | 4.8% |
| Routed Qwen | 512 | 26.2 → 26.3 | 1,739.5 → 1,668.3 | 4.1% |
| Inkling | 935 | 31.7 → 34.3 | 4,896.0 → 1,841.5 | 62.4% |

Times are medians of two penalty-zero requests per build, including server and client work. The controls ran first. Inkling’s initial delta took about 2.6 ms longer even as its full response became much faster. The server recorded a normal stop with 2,615 visible characters and no reasoning characters. Both Qwen3 requests filled their 512-token budgets. These measurements say little about tail latency under load.

Each build also repeated the prompt with presence penalties +0.5 and −0.5. The digests were unchanged across the three values within each model, so these cases cannot demonstrate a penalty effect. The comparison also covers seven cache scenarios and the returned answers from `/v1/systemone` and `/v1/decisions`. An identical repeat reused 9,216 prompt tokens on each Qwen3 checkpoint and 6,144 on Inkling. As a regression check, Qwen4 GGUF and Swift retained the RTX6-013 counts and digests in all seven cases, including the 8,192-row hit on a 9,534-token prompt, as well as both decision answers.

## Reproduction and review

### Inspect the saved evidence without a GPU

Start at the source root. The first command exercises the Rust selection and sampling functions extracted from the engine. The second replays the comparisons on the recorded evidence. It invokes the earlier server checker and the RTX6-013 cache assertions. The third command is a negative control and should report the two divergent greedy traces.

```bash
scripts=ttmp/2026/12/15/RTX6-014--cuda-sampling-speculation-and-expert-kernels/scripts
python3 "$scripts/04-host.py"
python3 "$scripts/07-check.py"
python3 "$scripts/02-compare.py" --extended \
    "$scripts/extended-moe-control.txt" "$scripts/extended-moe-trial.txt"
```

The release suite passed 56 tests across the CUDA library, quantization, Qwen4, Flint and Qwen3 integration targets. The workstation has one GPU. Conditional dual-device tests in the selected targets cannot demonstrate two-rank behavior here. The three isolated host tests cover the bounded scan, strict cutoff and draw equivalence. The historical `host-tests.txt` includes a fourth test of the removed lookup experiment.

### Reproduce on the workstation

The workstation parent directory is `~/code/rtx6000-d442d37`. The tree `slim` contains source, `weights` holds the pinned checkpoint subdirectories, and the existing model sidecars stay in place. Start from the parent with the workstation Rust and CUDA tools on PATH. The following build commands apply to one checked-out source revision at a time. Use `b7f6d09` for the server control named `ordered` and `f1dbdfc` for `qualified`. Archive each build separately before changing source. The `release` directory contains the RTX6-012 control.

```bash
cd slim
export CUDA_SM=sm_120a
cargo build --locked --release --no-default-features --features cuda -p lunatic-local
cargo build --locked --release --no-default-features --features cuda -p lunatic-local --example cuda_replay
cargo test --release --locked --no-default-features --features cuda -p cuda --lib --test qsc_parity --test tp2_qwen35_parity --test qwen4_kernels --test flint_kernels --test tp2_flint_parity -- --test-threads=1
cd ..
```

Place the CLI and example from `slim/target/release/lunatic-local` and `slim/target/release/examples/cuda_replay` in their corresponding build directory. Run one model at a time. Check available memory with `nvidia-smi`. For the native Inkling directory, `info` cannot give a GGUF budget. Use the measured 55.26 GiB at this context in `RTX6-012/scripts/ink-ctx.txt`. The original machine had 61,296 MiB free before the run. The shared HTTP driver checks the CLI, binds to loopback, polls `/v1/models` and terminates the process that it started.

```bash
scripts=slim/ttmp/2026/12/15/RTX6-014--cuda-sampling-speculation-and-expert-kernels/scripts
bash "$scripts/06-qualify.sh"
for key in dense moe inco; do
    python3 "$scripts/02-compare.py" --extended \
        "$scripts/extended-$key-control.txt" "qualified-$key.txt"
done
python3 slim/ttmp/2026/12/15/RTX6-012*/scripts/06-check-http.py \
    qualified-dense-http.txt qualified-moe-http.txt qualified-inco-http.txt
```

The driver writes fresh results in the workstation parent. The offline checker reads the archived copies under this ticket. Preserve the version and hashes when comparing new measurements. The qualified server SHA-256 begins with `99427e82ee0b`. The replay example begins with `c1266bbe5bfe`. Full hashes are in the investigation diary.

### Trace an earlier decision

- `01-experts.sh` uses the release performance binaries. Compare the separate `flint-clean.txt` control and `flint-current.txt` trace with the forced-path receipts.
- `03-q35.sh` uses the `m2` example built from `e7618b1` for the contiguous partition and four-ID suffix experiment. The Inkling reverse-order controls use the same binary with `INK_SAMPLE_VERIFY=1` followed by the ordinary setting.
- `05-extended.sh` uses `striped/cuda_replay` at `85b843e`. It reverses the order of the second Qwen pair to expose drift. A CPU test compilation overlapped the beginning of this series. The repeated measurements and later final run show the same direction.
- `02-compare.py` checks each output length and reports the first mismatching ID in each changed trace. It returns failure if any candidate differs. An improved rate on a failed comparison cannot qualify the candidate.

## Later

- Isolate the first differing routed verification score before reconsidering history proposals. The present traces identify the changed output only.
- Profile sample verification before capturing another CUDA graph. The existing greedy graph discards the required logits.
- Measure other devices, contexts, larger seed sets and concurrent requests separately. The present data cover a single workstation and one request at a time.

## Companion chapter

The preceding report is [[PROJECT REPORT - Playback - Lunatic Local - Verifying Qwen4 and Restoring Prompts|Verifying Qwen4 and Restoring Prompts]].
