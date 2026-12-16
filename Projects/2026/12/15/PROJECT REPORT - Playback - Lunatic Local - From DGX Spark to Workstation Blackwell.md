---
title: "Lunatic Local — From DGX Spark to Workstation Blackwell"
aliases:
  - Lunatic Local RTX study 0
tags: [project, project-report, playback, cuda, inference, blackwell]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-001 through RTX6-012
---

# When does a faster decoder produce the same answer?

A language model on an RTX PRO 6000 produced 402 tokens per second in one run and 311 in another. A user asking it to complete a sentence about countries saw the second run name another capital. The faster run repeated a phrase about London. Both started from the same model and prompt. To decide whether to keep that change, we need to know which operation changed the sequence and how much of the reported speed came from doing different work.

This is a study of two rounds of work on the CUDA implementation of `lunatic-local`. The first moved a speculative decoder from NVIDIA's GB10 in DGX Spark to a discrete Blackwell workstation. The second tested how much of the implementation transferred to other model families. The experiments below follow a single user at a time. They leave other services resident on the card. A result in this chapter is a measurement of one configuration on that machine.

## What counts as a result

Suppose the client receives IDs [17, 8, 21, 3]. These example integers identify pieces of text in the tokenizer's vocabulary. After the prompt, the model produces the distribution that selects 17. Feeding 17 back into the model advances the state and produces the distribution for 8. The interval between the first and last callbacks therefore covers three decisions. Counting four would overstate the generation rate by one third. An implementation that emits several IDs per callback group still has to perform all the corresponding state transitions.

There are three separate tests. For a fixed prompt and deterministic policy, compare every emitted integer. For a stateful service, ask the same follow-up both with and without the saved prefix. For a performance claim, measure an interval whose endpoints have the same meaning in both implementations. A run can pass one of these tests and fail another.

```mermaid
flowchart TD
    A[Rendered prompt and policy] --> B[Ordinary target]
    A --> C[Candidate model execution]
    B --> D[Ordered IDs and state]
    C --> E[Ordered IDs and state]
    D --> F{Same continuation?}
    E --> F
    F -->|Yes| G[Compare callback time and HTTP time]
    F -->|No| H[Replay the first differing position]
    H --> I[Compare intermediate activations on identical inputs]
```

The diagram describes the reference used below. For a repair to an incorrect speculative implementation, both the old and new speculative sequences must be compared with plain target decoding. This distinction determined which Inkling result was usable.

## How to read the measurements

The first experiment concerns Qwen4's native directory loader. The second covers a different GGUF loader, Swift, two members of the Qwen3 family, Flint and Inkling. Their output distributions, sequence lengths and tokenizers differ. Comparisons in each table use the same checkpoint within a row. The chapter closes with the common replay method so that a reader can calculate each ratio independently.

## From Spark to RTX PRO 6000

### What we are building

Consider a request for a JSON array. After the first record the punctuation, field names and much of the structure are predictable. An expensive model can generate every token individually. A smaller model can instead guess several positions at once. If the expensive model checks the guesses in parallel and keeps only the valid prefix, it may spend less time per delivered token. This section follows that second design all the way from HTTP to CUDA thread blocks.

Our performance unit is a generated token delivered to one caller. Our correctness unit is the entire ordered list of token IDs returned by ordinary target generation on the same device. Faster proposal generation is useful only if the target still gives the right answer and the user waits less. Agreement cannot establish that the underlying language model knows the correct answer.

#### Supported experiment

- One NVIDIA RTX PRO 6000 Blackwell Workstation Edition, CUDA compute capability 12.0, Linux x86-64, one device and one active request slot.
- The native RadixArk Qwen4-35B-A3B-NVFP4 safetensors checkpoint and its block-eight DFlash2 checkpoint, pinned by GB10-011. Use the release fast options, including FP8 KV. Use valid tokenized prompts that fit the advertised context with the requested generation. The tested sampling cases are listed in the receipts.
- Measure text chat with greedy or explicitly seeded sampling. Keep the existing server protocol, tokenizer, sampler, context accounting and eviction behavior. The GGUF runner is a distinct path. Do not use a GGUF benchmark as the ordinary reference for this change.

The design starts from `gb10-research` at `d442d37`. The original milestone plan is in RTX6-001. The accompanying research survey evaluates external approaches. The experiments here use this repository's model files and launch paths.

### 1. Follow a single request

A token is an integer indexing the model vocabulary. The tokenizer may encode one word as several IDs. The chat template adds role delimiters and reasoning markers. Always compare the rendered IDs before diagnosing discrepancies between clients. A model's final layer maps each hidden vector to scores called logits, one per vocabulary entry. Greedy decoding selects the maximum. Sampling filters and rescales the distribution and chooses an ID from it.

```text
POST /v1/chat/completions
   | messages, temperature, seed, output budget
   v
serve/src/http.rs -> qwen4_chat.rs -> prompt IDs
   |                                    |
   |                           scheduler / engine
   |                                    v
   |                         Qwen4HfCuda::chat_stream
   |                                    |
   |                        begin_prompt / prefill
   |                                    |
   |                +-------------------+--------------+
   |                |                                  |
   |       ordinary target row                 DFlash2 proposal
   |                |                           verify + commit
   |                +-------------------+--------------+
   |                                    |
   +<--- text deltas, usage <--- sink(token_id)
```

The diagram omits the benchmark shortcut. `crates/cli/src/bin/perf_qwen4_cuda.rs` renders tokens with `serve::qwen4_chat::render_qwen4_tokens` and calls `generate_stream` directly. It uses `reset` between prompts. The server enters `chat_stream`, which can restore a prompt. Direct runs isolate the GPU worker, while HTTP adds rendering, scheduling, cache lookup and delivery. Use both because a server can bypass a correct optimization.

#### Open the right implementation

Paths in this table are relative to `crates/`. Search for the symbol names, which remain useful when line numbers change.

| File | Entry point and responsibility |
|---|---|
| cuda/build.rs | `compile_all_archs` builds architecture-specific CUDA binaries called cubins. |
| cuda/src/runtime.rs | `Sm::from_cc`, `Device::name`, `Context::memory_for_slots` and `Kernels::launch` identify the device, budget memory and submit work. |
| cuda/src/engine.rs | `Qwen4HfCuda` names the native runner. `Qwen4Cuda` here also refers to a different GGUF implementation. |
| cuda/src/qwen4_weights.rs | `Qwen4Weights` and `Qwen4PleTable` load the checkpoint and the n-gram embedding table. |
| cuda/src/qwen4_runner.rs | `finish_open` sizes slots and scratch. `generate_inner` drives a request. `forward_body` applies the target model. |
| cuda/src/qwen4_dflash2.rs | `Qwen4DFlash2::load_ex` allocates the draft. `propose_block8_batch_async` executes it. |
| cuda/src/params.rs and cuda/cu/params.h | Argument layouts shared by Rust and CUDA. Read these before changing a pointer or stride. |
| cuda/cu/qwen4_dflash2.cu | `q4_df2_attn_ring`, `q4_df2_attn_ring_g8` and `q4_df2_accept_advance` implement proposal attention and acceptance. |
| cuda/cu/qwen4_hc_ple.cu | `q4_hc_down_m1_fp8` gives the target reduction order for small row counts. |
| cuda/tests/qwen4_kernels.rs | Independent attention, tie handling, sampling, projection and state checks. |

### 2. What lives on the device

Read `finish_open` from top to bottom. The loader already holds target weights when it asks how much memory remains. It resolves the optional drafter, budgets fixed state per slot and variable state per position, then allocates scratch. Scratch is temporary storage reused by operations whose lifetimes do not overlap. A large prefill chunk increases temporary space even when little text is generated. Check actual capacity after loading.

A 35B-A3B mixture of experts has more stored parameters than it uses per token. A router chooses experts for each row. Batching guesses can amortize shared weight reads and can also touch more distinct experts. Multiplying a model's active parameter count by its nominal bit width does not predict all memory traffic. The native loader keeps some data in host mappings. GB10-023's integrated memory correction applies to Spark alone. On this discrete GPU use CUDA free memory and confirm with `nvidia-smi`. Linux reclaimable file pages cannot fund a GPU allocation.

The target's working state has several owners.

- **Attention.** Keys and values (KV) from earlier positions support queries at later ones. Qwen sparse attention (QSA) scores compressed pools to choose which older positions to read. Stable ties and traversal order matter. GB10-039 showed why comparing only the set of selected positions is insufficient.
- **Recurrent layers.** Gated DeltaNet (GDN) compresses the past into evolving state. A convolution also retains recent inputs. Cutting a KV length does not undo an update to either. During verification the runner records intermediate values called taps, then commits just the accepted progression.
- **Token history.** Per-layer embeddings (PLE) use preceding IDs to look up additional features. CPU history must advance by the committed input count. The suffix predictor also learns committed history.
- **Draft state.** The smaller model consumes selected target activations and holds a rolling KV window. Its proposed suffix is temporary. The target's output layer remains the authority, even if the draft scores only a shortlist.
- **Graph state.** A CUDA graph records operations that can be launched together. [NVIDIA's graph guide](https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/cuda-graphs.html) explains capture and replay. `run_df2_round` caches by width, attention regime and target head. Keep device addresses stable. Write changing positions and seeds into existing buffers before replay and synchronize before reading the result. GB10-052 found that a dependent consumer missing a wait could read partially written activations.

### 3. Verify one block by hand

After prefill the first output is already delivered. Call it A. Its effects as an input have yet to be committed. Suppose the drafter supplies B, C and D, and the target agrees until D.

```text
row                       0   1   2   3
input                     A   B   C   D
target after this input   B   C   X   Y
compare with proposal     B   C   D   -
commit input              A   B   C   .
deliver output            B   C   X   .
next anchor                       X
```

Y belongs to a history containing D. Discard it. The next round consumes X once. If all guesses match, the final target row supplies a bonus token. If the first guess fails, the round still delivers one token. The distinction between consumed and emitted IDs is essential for GDN, PLE, presence penalties and the draft ring.

```text
first = prefill_first(prompt, sampling)
emit(first)
while more_requested and a full round fits:
    block = anchor + guesses
    w, dense = verify_span(position, requested_width, budget)
    for i in rows_before(w):
        seed[i] = sample_seed(request_seed, emitted + i)
    stage first occurrences in the candidate inputs
    target = verify(block, w, dense, head)
    count = matching_prefix(guesses, target) + 1
    commit inputs block[0:count]
    emit target[0:count] until stop or limit
    anchor = target[count - 1]
finish remaining positions by ordinary decoding
```

This is explanatory pseudocode. The graph already starts the following proposal before the CPU observes the count. `sample_seed` uses wrapping arithmetic. Rejected rows consume no future draw. Presence penalties distinguish tokens already seen from tokens that first appear in the current block. `stage_presence` and `commit_presence` handle the two phases. `verify_span` shortens blocks at the indexer boundary so a single graph uses one attention reduction regime. Exercise those cases with the module tests.

The simplest sampled implementation is the existing one-row loop. It runs a target pass per token. Reusing GB10-024's seeded verifier avoids introducing a second sampler or requiring a proposal probability ratio. A correctly seeded comparison also needs evidence that verification ran. Before the change, `--verify-sampled` can show equal answers and still fail its rounds check.

### 4. Choose the work to move

#### Parallelize the causal window

The measured drafter has 16 query heads, two KV heads, 128 components per head and a 2,048-position causal window. Each KV head serves eight queries. A thread block is a group of GPU threads that can share temporary memory. The generic kernel launches two blocks per proposal position. With eight positions there are only 16 blocks and each warp walks history serially.

The existing G8 implementation assigns two query heads to a block and partitions time across sixteen groups. It launches 64 blocks of 256 threads. Each group computes a partial softmax with a local maximum, denominator and weighted value sum. To merge two groups, rescale both sums by the exponential of their maximum minus the combined maximum, then add and normalize. Using a common maximum prevents large logits from overflowing. Changing the addition order can change a rounded draft value.

For committed length `c`, query offset `t` and window `W`, visit positions from `max(0,c+t+1-W)` through `c+t` inclusive. With `c=2048` and `t=2`, visit 3 through 2050. The first 2045 rows come from the ring, then three from this block. A physical slot indexes history, while the packed batch index addresses current rows. Keep the existing noncausal Inkling dispatch separate.

| Committed length | Generic µs | G8 µs | BF16 components different |
|---:|---:|---:|---:|
| 0 | 4.128 | 3.232 | 0 |
| 150 | 47.197 | 6.171 | 5 |
| 1024 | 303.580 | 18.521 | 3 |
| 2048 | 602.602 | 34.904 | 10 |
| 8342 | 602.673 | 34.880 | 11 |

These are event medians from the production-symbol probe, with GB10-029's six positions, seeded inputs and nine groups of 32 launches. The positions cover growth, both sides of wrap and reuse after several wraps. At 2048 the two maximum absolute errors against double precision are both 0.000333633165. Ten of 16,384 values differ between GPU implementations. Only end-to-end ID comparison can qualify the change.

#### Reuse projection weights selectively

Hyper-connections mix four 2,048-component residual streams. A down projection reduces 8,192 components into 256 outputs, plus four injection values where needed. The small-row implementation splits the input into two halves. A warp reduces each partial. Preserve the component order within lanes, the warp reduction and the two output planes. GB10-020 showed why switching both reference and candidate to a different reduction can make an invalid change appear correct.

GB10-038's streaming test walks 80 injection projections and one final projection. The reverse pass helps expose order effects. In the RTX sweep the median microseconds per sequence across both passes were as follows. A tile is described by tokens and output rows per warp.

| Verification rows | Original | Spark 4 by 2 | 2 by 2, unroll one |
|---:|---:|---:|---:|
| 4 | 359.776 | 663.440 | 499.360 |
| 8 | 497.952 | 663.472 | 499.344 |
| 16 | 811.120 | 663.648 | 516.384 |

Use the original at four and eight. At sixteen test two by two, which doubles the number of independent token groups relative to four by two. Every candidate must match all 673,792 FP32 words at width sixteen. Preserve scalar handling for the unmeasured widths. Record the width histogram because a workload that never reaches sixteen cannot benefit from this launch.

### 5. Build a control before editing

Run these commands in a fresh Linux workspace. Use a checkout called `slim` with the pinned research files. The tested toolchain is rustc 1.100.1 and nvcc 13.0.88. The remote build uses project-local `cargo`, `rustup` and `cuda` directories. On a system installation use your normal PATH. The repository already links the CUDA driver dynamically. No new math library, daemon or Python model code is required.

```bash
export CUDA_SM=sm_120a
export CARGO_BUILD_JOBS=8
cd slim
git rev-parse HEAD > .probe-root
cargo build --release --locked --no-default-features \
  --features cuda -p lunatic-local \
  --bin lunatic-local --bin perf_qwen4_cuda
cargo test --release --locked -p cuda --features cuda \
  --lib --test kernels_smoke --test qwen4_kernels \
  --test tp2_qwen4_hf_parity -- --test-threads=1
cd ..
python3 slim/ttmp/2026/12/13/GB10-011*/scripts/02-fetch.py \
  draft q4
```

The downloader requires `slim/.probe-root`, verifies LFS objects by SHA-256 and small files by Git blob identity. The target revision starts `b5e5f103` and the draft `162f0a55`. Allow space for 47.7 GB of inputs. The eight build jobs use a third of this host's reported 24 logical CPUs. The single-image build avoids compiling unused Ampere kernels. Leave the normal desktop distribution defaults alone.

```bash
bin=slim/target/release
nvidia-smi
"$bin/lunatic-local" --version
"$bin/lunatic-local" --help
"$bin/lunatic-local" serve --help
"$bin/lunatic-local" info weights/q4 --ctx 16384 --slots 1
```

This version of `info` expects a GGUF file and fails on the native directory. For native checkpoints run a serial load with the actual context and inspect the returned capacity and free device memory before serving. 16,384 is the next power of two covering GB10-061's 9,534-token chat fixture plus its follow-up. Preserve the same chunk on both sides. A 64-token parity probe below is the existing CLI fixture, designed to cover math, code and prose. Run both modes.

```bash
export INK_LOG_SPEC=1
args=(--model weights/q4 --draft weights/draft --ctx 16384)
"$bin/perf_qwen4_cuda" "${args[@]}" --verify-parity
"$bin/perf_qwen4_cuda" "${args[@]}" --verify-sampled
```

For the isolated kernel study, run `bash ttmp/2026/12/15/RTX6-001*/scripts/01-kernels.sh` in the repo. When using an unpacked CUDA toolkit add its `lib` directory to `LIBRARY_PATH`. To replay the wider sweep compile GB10-038's original `scripts/01-bench.cu` with `nvcc -arch=sm_120a -std=c++17 -O3 -Icrates/cuda/cu -diag-suppress 177`. The generated probes instantiate measured shapes without changing the production build.

### 6. Review and diagnose the change

1. Restrict new behavior at the device and topology decision. Keep the ordinary path available with `--no-draft`. Preserve Spark's measured launch and all multi-device and multiple-slot choices. A capability number alone also identifies other desktop GPUs.
2. Use the existing target verification loop. Choose the causal ring only for the measured dimensions. Keep the noncausal kernel unchanged. When adding a tile, share the arithmetic body and export a dedicated symbol so graph replay has fixed launch dimensions.
3. Test the exported kernel directly. Poison both partial planes, launch with and without injection rows, and compare each word to a separate one-token call. In the last block for 260 rows, entire surplus warps must return before loading weights. Preserve the existing dependent launch wait and trigger.
4. Compare complete outputs first. If the first difference is at the dense boundary, inspect `verify_span`. At a rejection inspect position, committed state and absolute seed. At a repeat inspect prompt checkpoint validity. For a nondeterministic mismatch replay unchanged inputs before changing arithmetic.
5. Report elapsed seconds and output count together. For decode compute `(delivered - 1) / verify_secs`. The first token belongs to prefill. An accepted fraction ignores the cost per round and how much of the last block reached the caller. Warm graph replay and graph construction are different measurements.

#### HTTP contract

Start a private instance with `serve weights/q4 --draft weights/draft --host 127.0.0.1 --port 18677 --ctx 16384 --slots 1 --tp 1 --reasoning-effort none`. Check `GET /v1/models` for the model ID and maximum length. Submit this JSON to `POST /v1/chat/completions` with Content-Type application/json.

```json
{
  "model": "default",
  "messages": [{"role":"user","content":"Write a Python LRU cache."}],
  "temperature": 0.6, "top_k": 20, "top_p": 0.95,
  "seed": 7632647173703958409, "max_tokens": 512,
  "reasoning_effort": "none", "stream": true,
  "stream_options": {"include_usage": true}
}
```

Consume the first nonempty delta, the remaining content and the usage record. Log `usage.prompt_tokens_details.cached_tokens`. A replay should reuse the old input and draw a new first output from its hidden row. An append can recover a complete chunk if the tokens still agree. A changed first line should miss. GB10-061's checkpoint saves overwritten state while unchanged KV remains in place. GB10-062 describes concurrent reuse as future work. End the test with SIGTERM to your own server PID.

### 7. Integrated results

On the RTX host, `2e14c67` was faster in all six median comparisons. The comparison is against `496fba4`, which contains the original engine and the same benchmark instrumentation as the candidate. Both have the draft loaded. The old sampled path falls back to ordinary generation, while the old greedy path already speculates. These different starting points explain why the sampled gains are larger.

| Mode and workload | Before tok/s | After tok/s | Ratio |
|---|---:|---:|---:|
| Greedy code | 533.89 | 612.45 | 1.147× |
| Greedy JSON | 739.12 | 820.84 | 1.111× |
| Greedy prose | 283.58 | 327.60 | 1.155× |
| Seeded code | 228.33 | 579.32 | 2.537× |
| Seeded JSON | 229.56 | 837.33 | 3.648× |
| Seeded prose | 228.50 | 317.71 | 1.390× |

Use the register for commands and the reducer output for per-run counts and fingerprints. Each rate covers 511 decode positions after the first token. Per mode, run control, candidate, candidate, control. That puts each build first once. One candidate sampled prose run fell to 204.0 against 221.9 for the preceding control. Repeat sampled in the opposite order to see whether that finding persists. The table includes all four sampled runs per build and both greedy runs per build. The slow observation stays in the data. These medians describe this shared machine with three fixed prompts. They cannot establish a guaranteed gain on arbitrary requests.

The exploratory greedy control in `a.txt` ran at only 206.54 tokens/s on code. Using that as the denominator for the final code number would greatly exaggerate the gain. Neither host pages nor the other resident GPU clients were controlled. Initial and paired results have the same token fingerprints. The traces do not isolate the reason for the drift.

#### Which changes survived?

- **Keep the parallel ring and two-token tile.** The final exported tile measured 541.152 µs against scalar 821.408 at sixteen rows in production.txt. At eight it measured 499.424 against 497.936, so leave the original path. This is an operator comparison. The integrated comparison measures the combined policy.
- **Keep the shortlist.** A full proposal projection reduced sampled code rounds from 127 to 106. In the same exploration sampled prose cost rose from 1.754 to 2.036 seconds. The number of verified tokens per round is only half the performance equation.
- **Keep the small-batch expert kernel.** Setting `Q4_NO_MOE_M8=1` gave 366.10, 557.14 and 183.81 tokens/s for seeded code, JSON and prose. The single alternative run delivered identical tokens. It gives no reason to replace the existing default. It does not compare the external libraries discussed in the survey.

#### Acceptance evidence

The ID reducer checked 22 invocations of three prompts each, including the two no-draft controls. It compared complete arrays and checked the round conditions for each mode. The final short CLI checks separately produced 3/3 exact in each mode. No final numerical tolerance was used for emitted IDs.

On loopback the two servers agreed on all 15 cases per service. The new server reused 9,534 of 9,534 tokens on repeat and 8,192 of 9,554 on append. Time to first content went from 795.269 ms on the long initial call to 10.361 ms on repeat. That measures the existing prefix feature. The no-draft reference also got cache hits. Unrelated histories missed. Decisions and SystemOne agreed across builds.

With the same 46-token code prompt, 512 sampled outputs and no penalty, the first request took 2,260.77 ms on the plain server and 1,257.88 ms on the candidate. The repeated requests took 2,223.92 and 848.35 ms respectively. The response digests agreed within each of three penalty settings, and differed between settings. Inspect http.txt before interpreting these as single-request timings.

#### How to run or roll back

On the measured host change to `~/code/rtx6000-d442d37`. The retained optimized executable is `tile/lunatic-local`. The original is `control/lunatic-local`. Neither was installed system-wide. Use the command in section 6 after the device checks. Replace the draft argument with `--no-draft` for an ordinary target run. Use the control executable with the same draft argument to restore the old speculative policy. Do not point two servers at the same port.

#### Later

- Run the matched public corpus and competing engines on this GPU before claiming a ranking. The research document explains why public figures differ.
- Measure first-to-second token gaps, host embedding page faults and much longer reasoning traces to explain variance beyond this short suite.
- Test other device editions, model families, multi-slot serving and untested precision choices separately. This run establishes a single native Qwen4 profile.

## The looped Inkling target

A proposal can see all draft positions. Only the target can decide which tokens enter the committed sequence.

### Scope and first experiment

Inkling-2-Mini native HF plus Inco DFlash2 on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Compare full-block verification to single-step replay. Test grouped query reuse for the noncausal drafter. Sharing the causal kernel would silently mask positions visible during proposal.

```text
HF tensors -> loop schedule -> target hidden taps
     -> Inco block -> target verification -> commit prefix
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Trace the selected variant into `crates/cuda/src/runner.rs`. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### What the public Inkling experiments establish

The first useful comparison is the number of **committed tokens per millisecond of an entire speculative round**. Inkling repeats a block of layers, so some costs that look small in a physical parameter count recur several times on the critical path. The [Thinking Machines model card](https://huggingface.co/thinkingmachines/Inkling-2-Mini) describes the architecture. Six leading layers, three visits to the middle twelve and six trailing layers give 48 visits to 24 physical layers. Eight routed experts out of 128 are active per token in an expert layer. Visiting the same weights again can incur another memory read. Verifying several positions together also broadens the union of selected experts.

#### Single-card evidence and its limits

- The [Hugging Face coding-agent experiment](https://huggingface.co/blog/inkling-2-mini-inference-hillclimb) of 25 November 2026 is particularly useful because it records failed ideas. Across 46 valid runs on one RTX PRO 6000, SGLang without drafting reached 136 tokens/s, vLLM nightly without drafting reached 157, and vLLM with seven DSpark proposals reached 190.6. The incremental speculative gain against the same engine was about 21%. The eight-user figure of 716 tokens/s is aggregate. Tests used thinking, temperature 1 and six prompts. Greedy draft sampling hurt performance in that setting. A small apparent win disappeared on replication.
- [TensorFold's published measurements](https://github.com/MiaAI-Lab/Inkling-2-Mini-RTX-PRO-6000-TensorFold/blob/main/README.md) give another point on the same GPU family. Its single-stream prose DFlash2 result is 226.7 tokens/s at temperature 0.7, top-k 20, thinking enabled. Even within this project, prefill at 8,224 input tokens changes from 19,392.6 to 32,217.6 tokens/s between 300 and 600 W. Capture the observed power envelope alongside the model and sampler. Do not attribute the difference between projects to the drafter.
- The [Inco DFlash2 model card](https://huggingface.co/incoai/Inkling-2-Mini-DFlash2) compares two drafters on H200 with SGLang. For seven proposals and temperature 1, the authors report progress per round increasing from 2.95 to 3.90 on MT-Bench and 3.52 to 4.96 on GSM8K. These are workload-sensitive acceptance results. The [DFlash paper](https://arxiv.org/abs/2602.06036) explains why a single parallel block proposal can amortize drafting overhead. Neither source measures this runner's verification or state restoration cost.

#### Design an experiment that can disprove the optimization

Use a fixed Inkling-2-Mini checkpoint on one GPU. Establish a no-draft control with the same tokenizer and prompt IDs using `perf_inkling`. Keep GGUF and native weight results separate. For the native Inco weights use the explicit `--draft` path and record the selected implementation. A drafter silently absent from a run makes its acceptance statistics meaningless. Inspect `crates/cuda/src/qwen4_dflash2.rs` before reusing a Qwen4 optimization. Inkling's four-way grouped attention and noncausal draft block have a different masking contract from the Qwen4 path.

Instrument `verify_bs_device_body` and `commit_verify_round_device_body` in `crates/cuda/src/runner.rs`. Keep the existing `pick_calibrated_verify_width` as the simplest policy and replay the same prompts at each already-supported fixed width. Record draft time, verification time, selected expert counts, committed tokens including corrections, and replay time. The break-even condition is directly measurable.

```text
round_cost = draft + verify + commit + restore + host_gaps
useful_rate = sum(committed_tokens) / sum(round_cost)
a wider block wins when its progress ratio exceeds its cost ratio
```

Inspect the first disagreement with `--verify-parity` and compare held-out likelihood with `--ppl`. GB10-048 already showed that improving FP32 agreement on one probe can reduce exact task answers on another. Exercise a first-position rejection, full acceptance, and reuse of a saved prefix via `copy_prefix_state`. Compare deterministic paths token by token and stochastic paths against target probabilities. Only then let a coding agent tune one existing dispatch decision per trial, alternating candidate runs with the unchanged control. Defer a new drafter until these measurements distinguish low acceptance from a slow verifier.

### Two models, three different kinds of state

Start with the files in the data-only revisions recorded by RTX6-012/scripts/`01-fetch.py`. The target directory supplies the model tensors, tokenizer and the Markov prior in `mtp.safetensors`. The separate Inco directory supplies a five-layer draft model. The Inco model proposes tokens. The target retains authority over what enters the conversation. The `mtp.safetensors` file is useful as a prior even when the explicit Inco drafter is selected.

```text
real prompt -> target visits 5, 23, 41, 48 -> tapped features
                    |                             |
           target KV + short conv            pack and project
                    |                             |
                 anchor -----------------> draft ring, 2048 positions
                    |                             |
                    |                      noncausal block of 8
                    |                             |
                    +<--- verify [anchor, up to 7 proposals]
                    |
           commit matched prefix and correction
```

A tap is a saved intermediate activation from a particular visit to a layer. The visit number includes loop iterations. Looking up a physical layer index can take the correct shape from the wrong iteration. The convolution state has a short, ordered history. The KV cache stores keys and values by position. The drafter has its own bounded ring. On rejection, all three must describe the same committed prefix before another speculative round starts.

#### Walk the code

- `crates/cuda/src/runner.rs` opens the target with `InklingCuda::open_on_device_with_slots` and checks the draft geometry. `finish_open` allocates the slot, scratch, graph state and prefix cache. `runtime::rtx_workstation` restricts the workstation branch to the measured name, SM, slot count and single-rank topology.
- `crates/cuda/src/mtp.rs` loads candidate IDs with `df2_static_ids`. The existing Spark calibration used 61,440 rows. This is a proposal vocabulary. Verification uses the target vocabulary, with 200,058 valid IDs in this run. `INK_FULL_MTP=1` disables the compact prior.
- `crates/cuda/src/qwen4_dflash2.rs` selects `q4_df2_attn_ring_g4` only for 32 query heads, eight KV heads, head dimension 128, window 2048 and a noncausal block. The work group handles a pair of queries sharing keys. Read `crates/cuda/cu/qwen4_dflash2.cu` for the mask. The Qwen4 causal shape has 16 query heads and two KV heads.
- In `crates/cuda/cu/inkling2_attn.cu`, `ink2_gqa_decode_g3_splitk` and `ink2_gqa_splitk_reduce` handle target attention with three queries per KV head. The scratch allocation in `Scratch::allocate` already includes up to 32 partitions. The global verifier uses the same split geometry as decode. Sliding attention sets a per-query flag in `ink2_gqa_verify_tc_splitk` so the tile boundary moves with the query.
- `InklingCuda::generate_stream` in `runner.rs` enables speculation only for greedy generation with synchronized target and draft lengths. The positive-temperature cases use the host sampler. Check actual proposed counts before assigning a gain to drafting.

#### Why match the reduction order?

Parallel attention computes several partial weighted sums and combines them. Different summation orders round differently. The next layer may amplify a small difference, especially when the two best output scores are close. A faster multi-row tensor-core path is a reasonable first choice for prefill, where there is no single-step acceptance contract. For verification it failed the observed output test. Reusing the existing per-row arithmetic also avoids maintaining another CUDA implementation.

```text
anchor = target.prefill(prompt)
while output budget remains:
    proposal = draft(anchor, committed taps)
    rows = choose existing verification width(proposal, remaining context)
    result = verify_bs_device_body(rows, scratch capacity)
    match = longest prefix agreeing with target predictions
    consume only the verified input rows
    commit_verify_round_device_body(accepted input count, position mode)
    emit matched IDs and target correction within budget
    anchor = target correction
```

The correction is an output token that will become a later input. Advancing the target twice for it corrupts the next round. Test by injecting the same inputs into the verifier and into `step_m1_taps`, then comparing each saved activation bitwise. The unit fixture crosses the local-window boundary and uses the native controller rank. A first mismatch at a particular row and tap narrows the search before free-running generation causes unrelated differences.

### Reproduce and interpret the result

Run from the experiment parent with the release binaries staged as described in RTX6-012.

```sh
release/perf_inkling --model weights/ink --draft weights/inco \
  --ctx 8192 --verify-parity
release/cuda_replay weights/ink
release/cuda_replay weights/ink weights/inco
```

The unchanged Inco implementation agreed with the plain target on **zero of five** prompts. The revised path agreed on **all five**. One stopped after 34 tokens and four reached 96. In the independent 128-token replay the old draft diverged at zero-based positions 28 and 13. Both new greedy runs matched the separate no-draft reference on both prompts. The two positive-temperature cases also matched, with zero drafts. This is why `04-compare.py ab-inco.txt` deliberately reports differences against the old speculative output. Use the plain target for the correctness decision. Run `python3 09-check-inco.py` from the shared scripts directory.

| Mode | Greedy tokens/s | Seeded tokens/s |
|---|---:|---:|
| Original plain, one run | 209.32 | 189.56 |
| Original Inco, divergent | 390.01 | 189.63 |
| Revised Inco | 405.23 | 193.28 |

The 1.94× greedy comparison uses the correct plain reference and the measured two-prompt mixture. The earlier Inco rate describes a different continuation. The evidence does not isolate the contribution of shortlist, draft parallelism or target arithmetic. See `wave0-parity.txt`, `gqa-parity.txt`, `taps.txt`, `ab-ink.txt` and `ab-inco.txt`. Earlier logs used a generic DSpark label for any active draft. Check the explicit Inco load line. The final binary reports the actual variant.

#### Later

- Compare the compact draft prior with the full projection on a held-out suite. This run establishes agreement only on the documented traces.
- Evaluate temperature-dependent speculation separately. The current Inkling positive-temperature path takes no speculative rounds.

### Service cross-check

`http-ink.txt` pairs the old plain service with the revised Inco service. The repeated 8,040-token prompt reused 6,144 positions. The seeded 935-token continuation completed with 2,615 visible characters and the same digest. The cold one-token answer took 575 ms on the draft build versus 457 ms plain. A fast continuation cannot repay drafting overhead for a one-token response. Select the draft for longer greedy work and remeasure on the intended request mix.

## Qwen3.5 and the last projection

Sampling needs a score for every eligible token. Greedy decoding needs only the winning index.

### Scope and first experiment

Qwen3.5-4B Q4_K_M on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Capture a sampled single-row graph that evaluates the full head once. Reusing the greedy graph is simpler but can screen the vocabulary and then recompute it for sampling.

```text
GGUF -> QSC -> prompt chunks -> KV and recurrent state
     -> decode graph -> full output projection -> sampler
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Trace the selected variant into `crates/cuda/src/qwen35.rs`. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### A dense baseline that exposes recurrent-state costs

Use [Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B) as the first dense text case on one RTX PRO 6000. The model repeats a group of three Gated DeltaNet layers and one gated full-attention layer eight times. Full attention has 16 query heads sharing four key/value heads. Every layer has a dense feed-forward block. A token repeatedly reads dense weights without a choice of experts, which removes a source of variation present in Qwen3.6. Larger Qwen3.5 checkpoints need their own dimensions and measurements.

#### Two kinds of history

The [Gated DeltaNet paper](https://arxiv.org/abs/2412.06464) explains how a gate decays existing memory and a delta update corrects the stored prediction for the current key. Think of the state as a matrix mapping a key to a value. The following sketch omits convolution, normalization and output gating so the order of the state dependency is visible.

```text
S = decay * previous_S
error = value - S @ key
S = S + beta * outer(error, key)
output = S @ query
```

Full attention can discard a speculative suffix by shortening the visible key/value range. The recurrent update has already changed the matrix. Restoring only the token count leaves the next step reading a rejected history. In `crates/cuda/src/qwen35.rs`, trace `verify_batch`, the live slot and `Q35_STATE_SLOTS`. The MTP path has five slots for the original position and up to four verified rows. Compare the next ordinary token after an early rejection with a run that processed only the committed prefix. Exercise a wrap around the slot ring as well as full acceptance.

#### Public measurements give two different signals

The [Local LLM Advisor dataset](https://huggingface.co/datasets/LocalLLMAdvisor/local-llm-advisor-benchmarks), artifact revision `5ba2c50658119705162c7007f304daa860834a9c`, includes Q4_K_M llama-bench results from October 2026. The [generation table](https://gpucompare.com/benchmarks/localllmadvisor--tg-qwen3-5-4b-q4-k-m) reports 314.9 ± 2.0 tokens/s on the workstation and 313.6 on the RTX 5090. The [prompt-processing table](https://gpucompare.com/benchmarks/localllmadvisor--pp-qwen3-5-4b-q4-k-m) reports 17,980 tokens/s on the workstation with a one-standard-deviation interval spanning 14,060 to 21,890. Both use three repetitions. That dispersion makes small prefill rankings unconvincing. These are component measurements, without HTTP scheduling or task correctness. Repeat both phases locally on the same file before drawing a conclusion about engine speed.

A [1 December 2026 state compression preprint](https://arxiv.org/abs/2612.02307) reports 7.21× smaller recurrent state on Qwen3.5-4B at batch one using a calibrated basis and a rotating low-rank residual. Its RULER and LongBench scores decline by 0.04 and 0.12 points. The paper's separate throughput result concerns a smaller model at high batch. There is no basis here for predicting a sevenfold gain in decode rate or total memory. Defer this method until state storage actually limits capacity and an approximate mode is in scope.

#### A lower-cost experiment first

GB10-014 makes tied embeddings a useful regression case. Establish token identity with `qwen35_tied_embeddings_match_cpu_and_sharded_output` in `crates/cuda/tests/tp2_qwen35_parity.rs`. Record the actual output matrix, the `DevQ35Gu` fused or split gate/up layout, and the time in `QscLinear` projections versus recurrent updates. For a projection-dominated trace, compare the existing split-K choice with a single reduction where supported. Include scratch traffic and run `qsc_splitk_deterministic_and_scratch_clamp` in `qsc_parity.rs`.

For prefill, measure just below, at and above `QWEN35_DEFAULT_CHUNK` (512) to expose tail launches. Keep the allocated context fixed. On this card `default_qwen35_kv_q8` changes above 8,192 allocated tokens, so a context sweep can silently change precision. Record the selected KV and recurrent dtypes. Isolate graph effects with `Q35_NO_GRAPH` in a separate run. Keep the simpler existing path where timing variation spans the observed gain.

### Locate the weights and state

Read `Qwen3.5-4B-Q4_K_M.gguf` as a container. The metadata gives a 2560-element hidden vector, 32 layers, eight full-attention and 24 linear layers. The file's quantization label is a summary. Individual tensors can have different encodings. At context 16,384, `lunatic-local info` estimated 2.54 GiB weights, 0.50 GiB KV, 0.05 GiB state and 0.48 GiB fixed allocations. Check available memory separately.

A GGUF file stores packed blocks and their scale information. `open_or_build` in `crates/cli/src/main.rs` checks freshness and alignment, then calls `sidecar::build` when necessary. That function rearranges the data for GPU reads without a second quantization. Keep the resulting 426-tensor sidecar across runs. A warm sidecar reduces startup cost. Prefix reuse reduces work on a later prompt in the same engine.

```text
chat text -> tokenizer -> prompt [p0 ... pN]
                             |
                        chunked prefill
                  +----------+-----------+
                  |                      |
           attention K,V          convolution + GDN
           indexed by time        recurrent state
                  |                      |
                  +----------+-----------+
                             |
                        normalized row
                     /                  \
             greedy winner          full logits
                     \                  /
                      token -> next frame
```

A full-attention layer appends a key and value. A Gated DeltaNet layer updates a recurrent matrix plus short convolution history. Truncating the token vector alone cannot undo that update. `save_prefix_ckpt` copies the current convolution and GDN state only if the GPU KV token history agrees with the host. `restore_prefix_or_reset` requires a strictly shorter cached prefix and checks whether draft state is primed when needed. A suffix is replayed to obtain the next distribution.

### Implement one projection per sampled step

In `crates/cuda/src/qwen35.rs`, read `prefill`, `advance_m1`, `launch_trunk_body` and `generate_stream` in that order. The step function receives the token that was just emitted. Its result predicts the next token. The final emitted token need not be in the cache yet.

| Head mode | Caller | Result |
|---|---|---|
| Skip | Interior prompt chunk | State only |
| LastArgmax | Final prompt chunk or greedy step | Winner for the last row |
| VerifyAll | Verification batch | One winner per verified row |
| LastLogits | Sampled step | Scores for the last row |

```text
read prefill logits and sample the first token
while the callback accepts and budget remains:
    stage token and frame at current position
    replay LastLogits graph or warm and capture it
    synchronize and advance KV and history
    copy d_logits into the same host vector
    sample using the next draw from the same RNG
```

The final residual needs the normalization weights even when skipping argmax. For Q6_K screening, `QscLinear::launch_q6kp_screened_argmax` in `crates/cuda/src/qsc_cuda.rs` can decide a winner without populating a full row. Reusing that row would be incorrect. The sampled graph calls `launch_prequant` directly. There is no second call through `read_local_logits` during sampled steps. Greedy prefill and callers of `step_logits` retain their existing semantics.

A CUDA graph records device addresses and launches. It cannot infer the next request's sampling policy. Keep a graph and warm flag per output mode, but supply actual positions and tokens through the same frame buffers. The prefill vector remains CPU-owned and its address is never captured.

### Measurement and failure isolation

The scalar scan control gave 320.31 tokens/s sampled. Skipping blocks that cannot enter the top set gave 329.92. In the separate head comparison with the new scan fixed, 330.32 became 361.27 while greedy stayed at 395.9. Inspect RTX6-012/scripts/`scan-dense.txt` and `head-dense.txt`. Check the first differing ID before comparing speed. Run the same test with `Q35_NO_GRAPH=1` to distinguish a capture fault from head arithmetic.

The repeat reused 9,216 of 9,523 input tokens. The answer hash matched the cold prompt. A changed first line gave a miss, and a changed question produced a different answer despite the shared prefix. On the 512-token seeded HTTP case, median total time fell from 1,641 to 1,466 ms. Changing the requested presence penalty did not change the sampled text in either build. See `http-dense.txt` and the host selection code in `crates/cuda/src/runner.rs`.

#### Later

- Evaluate lossless recurrent snapshots at more boundaries only after measuring copy cost and extra memory.
- Qualify other head encodings separately. The 4B checkpoint cannot establish a 27B rate.

## Qwen3.6 and the cost after routing

The router selects experts inside each layer. The sampler selects a token after all layers. Optimizing the latter must preserve the exact next input to the former.

### Scope and first experiment

Qwen3.6-35B-A3B UD-IQ4_XS on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Measure the last projection and host selection before altering expert dispatch. Keeping the original routing and reduction order avoids confounding a vocabulary scan improvement with a changed set of experts.

```text
QSC trunk -> hybrid attention -> router -> selected experts
        -> weighted sum -> final norm -> vocabulary logits
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Trace the selected variant into `crates/cuda/src/qwen35.rs`. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### What makes this a small-matrix problem

The [Qwen3.6-35B-A3B model card](https://huggingface.co/Qwen/Qwen3.6-35B-A3B) describes ten groups of three gated delta network layers and one gated full-attention layer. Across the 40 layers the feed-forward path selects eight experts from 256 and also evaluates a shared expert. The 3B active parameter label describes roughly how much work a single token activates. It does not tell us how many weights a verifier reading several tokens will touch, or what fraction of a GPU tile contains useful rows.

Suppose eight positions chose eight distinct experts each, independently and uniformly across positions. For any expert, the probability of missing every position would be `(1 - 8/256)^8`. The expected union is therefore about 57.4 experts for 64 assignments. That leaves only about 1.1 rows per touched expert. This is a toy occupancy calculation, not a measured routing distribution. Language, position and neighboring tokens can produce much more reuse. Measure the histogram before deciding to pad each expert into a matrix multiply.

#### Which public results transfer

- [kelnei's vLLM deployment and measurements](https://github.com/kelnei/vllm-qwen36) report 348.4 streamed decode tokens/s on an RTX PRO 6000 Workstation versus 90.3 on DGX Spark for the same Unsloth NVFP4 model with multi-token prediction (MTP). The October 2026 comparison uses vLLM 0.30.0, FlashInfer CUTLASS, greedy decoding, a 1,024-token generation and the mean of three single-request runs. The 1,846 tokens/s result covers eight requests together. The GB10-016 UD-IQ4_XS GGUF has mixed tensor formats, so this is a hardware and algorithm lead, not an expected 3.86-fold migration gain.
- A [3 December 2026 vLLM backend study](https://github.com/vllm-project/vllm/issues/71480) reports a geometric mean 1.57× improvement for NVFP4 at one row on RTX PRO 6000 when comparing FlashInfer B12x to FlashInfer CUTLASS. Across all row counts it falls to 1.17×. The authors checked numerical results and flushed cache before iterations. Their matrix includes Qwen3.5-35B-A3B shapes, not a Qwen3.6 server run. This is a proposal with data, not confirmation of a released default.
- [Yotta Labs' Qwen3.6 DFlash experiment](https://github.com/yottalabsai/docs/blob/main/tutorials/inference-and-serving/running-dflash-with-qwen3.6-35b-a3b-on-rtx-pro-6000.md) reports markedly different acceptance lengths on MT-Bench and Math500 with a block of 16. The [DMTP preprint](https://arxiv.org/abs/2611.37561) of 30 November tests conditioning a block drafter on the native MTP first prediction, including Qwen3.6-35B. An early miss invalidates the rest of the block. Measure first-position agreement before pursuing a second model or combining proposal methods.

#### The first code experiment

Limit the first comparison to one resident text model with unchanged tensor formats. In `crates/cuda/src/qwen35.rs`, trace `launch_trunk_body` from the router through selected-probability normalization, `scratch.launch_routed` and `fl_moe_shexp_combine`. The shared branch is present even when the routed branch shrinks. In `crates/cuda/src/qsc_cuda.rs` inspect `QscMoeScratch` and retain the actual gate, up and down formats in the trace.

```text
for each sampled layer and invocation:
    counts = histogram(selected_expert_ids)
    log(input_rows, nonzero(counts), max(counts), formats)
    record elapsed time for routing, routed work, shared work and merge
```

Compare the existing dispatch with a candidate that only changes the observed slow shape. A per-assignment dot product avoids sorting and padding at low occupancy. A grouped kernel can reuse weight tiles when many rows reach each expert. Select a crossover only if observed latency including packing supports one. Preserve normalization dependencies from GB10-052. Under `crates/cuda/tests/`, run the routed CPU parity test in `tp2_qwen35_parity.rs` and the mixed gate/up and normalized-activation tests in `qsc_parity.rs`. Check full generation with fixed IDs after replay, including graph capture. Defer NVFP4 activation conversion and DMTP to separate experiments so a numerical or acceptance change cannot masquerade as a kernel improvement.

### Follow one routed token

The pinned file is `Qwen3.6-35B-A3B-UD-IQ4_XS.gguf`. Its header identifies `qwen35moe`, width 2048, 40 layers, ten full attention and thirty linear. The CUDA reader shares the dense Qwen runner. At a 16,384-token server context the budget tool reports 16.50 GiB of weights and 17.35 GiB total on one GPU. That estimate is useful for admission. It does not say how many bytes the GPU reads per step.

A mixture of experts (MoE) stores several feed-forward networks. The router assigns weights to a subset for each token. A shared feed-forward branch also runs. If a batch has one row, many expert matrices contribute no work at all. With more rows, multiple tokens may choose an expert and reuse the same weights. That is why a benchmark with many identical rows can give misleading results.

```text
normalized hidden vector [2048]
   |                                  |
   +-> router scores -> select IDs    +-> shared gate and up
             |           |                    |
             |       expert gate/up        activation
             |           |                    |
           weights    SiLU and multiply    shared down
             |           |                    |
             +------> expert down             |
                         +---- combine <------+
                                  |
                         residual and norm
```

Read these files in order.

- `crates/cuda/src/qwen35.rs` reads the expert tensor dimensions and shared gate in the model configuration. Check `ffn_gate_inp.weight` and `ffn_gate_inp_shexp.weight`. The expert ID indexes the weight array. A slot in the selected list is a different index.
- `Qwen35Cuda::launch_trunk_body` passes the activation and selected IDs into `QscMoeScratch::launch_routed` in `crates/cuda/src/qsc_cuda.rs`. Keep the launch dependency on the preceding normalization. A stale input can produce a plausible, incorrect answer.
- The `fl_moe_shexp_combine` launch merges the routed and shared contributions. Preserve the shared branch's FP32 intermediate. The last residual operation also writes the normalized representation for the vocabulary projection.
- `Qwen35Cuda::save_generation_prefix` leaves multi-chunk routed checkpoints at the prefill boundary. A partial tail changes the next call's row grouping. Compare a branch with a fresh replay before changing this policy.

### Implementation exercise

The router and the final output projection solve different selection problems. There is no need to strengthen a router approximation to test a faster output projection. Set a breakpoint in the Rust scheduling code or trace during capture. The host launch calls disappear from graph replay.

```text
sampled = temperature > 0
head = LastLogits if sampled else LastArgmax
slot = index of sampled in [false, true]
stage token, position, live state slot
run or capture graph[slot] with head
synchronize once and record history
if sampled:
    read full vocabulary into prefill's host vector
    return host sample using request RNG
return device winner
```

The previous `step_logits` returned a winner and the scores. With a screened Q6_K head the score read could run another projection. Commit fb371f7 retains the public API for callers needing both. Single-rank `generate_stream` asks directly for the needed result. The final norm remains enabled. The four head variants make skipping the head on intermediate prefill chunks explicit. The two graph entries avoid replaying a captured greedy head when a positive-temperature request arrives.

### Evidence and review

First, changing the host scan alone moved the sampled median from 278.53 to 285.47 tokens/s. Then, with that sampler fixed, changing the head moved it from 285.98 to 303.86. These are separate paired runs. Do not multiply their ratios. In RTX6-012/scripts compare `scan-moe.txt` and `head-moe.txt`. In each comparison, all four runs agree on 512 measured callbacks. The two greedy medians in the head comparison differ by 0.04 tokens/s.

The 512-token seeded HTTP request with no penalty took a median of 1,891 ms before and 1,739 ms after. See `http-moe.txt`. The 9,523-token repeat reused 9,216 tokens. Append and cold replay text hashes matched. The same seeded text appeared at all three requested presence penalties in both builds. The host sampler does not apply a presence adjustment. Matching these hashes does not validate penalty support.

#### Later

- Collect per-layer expert occupancy and timing before changing the sparse path. The measured improvement here is downstream of routing.
- Test real two-rank execution on a second GPU. A passing single-card expert fixture cannot establish collective progress.

## Flint and the next output token

A sliding window changes which keys a query may see. It does not change the absolute position of the token.

### Scope and first experiment

Flint v1.1 NVFP4 on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Test removing the unused host argmax read in sampled decode. Retain the existing NVFP4 projection arithmetic. Replacing the matrix kernel would require new quantization and reduction evidence.

```text
prompt -> cache and position -> attention -> routed FFN
       -> final projection -> sample -> token at next position
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Trace the selected variant into `crates/cuda/src/flint.rs`. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### Why Flint needs separate attention and expert experiments

[Recursive's Flint v1.1 architecture](https://huggingface.co/RecursiveSI/flint-v1.1) makes a useful test of which optimizations generalize. A 39.8B parameter model activates about 2.5B parameters per token. Its initial two dense layers precede 47 mixture-of-experts layers, each selecting six of 256 experts plus one shared expert. Attention follows a different division. Thirty-five layers use rotary positions and attend to the current token and 512 previous tokens. Fourteen use full attention without positional encoding. Once the local window fills, only the second group sees attention work continue growing with context.

#### Establish the right comparison

The [ggml-org GGUF distribution](https://huggingface.co/ggml-org/Flint-v1.1-GGUF) and [Recursive's NVFP4 safetensors](https://huggingface.co/RecursiveSI/flint-v1.1-nvfp4) give two different artifact lineages. Recursive describes weight-only FP4, per-16-weight scales and BF16 routers and embeddings. Dynamically quantizing activations to execute native FP4 instructions is an additional numerical decision. Record the actual GGUF tensor types and whether the native kernel ran before reporting an NVFP4 result.

I found no controlled public comparison matching this engine, v1.1 artifact and single workstation GPU. A [reproducible RTX 5090 test](https://niklaslenz.com/v2/flint-40b-5090-nvfp4-llamacpp/) measured in October and November 2026 uses the earlier Flint NVFP4 GGUF, revision `6ec43e19`, llama.cpp b11803, F16 KV, one slot, a 262,144-token capacity and no draft. It reports 224.8 tokens/s on code and 224.9 on prose. Those results illustrate a useful paired workload. They cannot establish a performance target for v1.1. Requests above one queued in that configuration, so its concurrency curve also includes waiting time.

#### Preserve the learned sink across a parallel reduction

Start with [Flash-Decoding's description of parallel attention](https://crfm.stanford.edu/2023/10/12/flashdecoding.html). Different blocks read disjoint ranges of the key/value cache. Each returns a maximum score, a scaled denominator and a scaled vector numerator. Flint adds a learned logit per query head with no vector contribution. Fold it into the denominator **once**, after the partial reductions. This is the operation in `crates/cuda/cu/flint_ops.cu` under `fl_attn_reduce_sink_q8`. In natural exponential units, for nonempty partitions:

```text
m = max(sink, max(part.max for part in partitions))
den = exp(sink - m)
num = zero_vector
for part in partitions:
    scale = exp(part.max - m)
    den += scale * part.den
    num += scale * part.num
return num / den
```

A tiny counterexample makes this observable. With one ordinary logit zero, its scalar value one and a zero sink, the result must be 1/2. Omitting the sink gives one and adding it twice gives 1/3. Check the first position where an old key exits the 513-token window against a full-attention layer on the same history. Run `flint_attn_sink_rope_swa_and_sigmoid_router_match_cpu_reference` in `crates/cuda/tests/flint_kernels.rs`. In `crates/cuda/src/flint.rs` separate the time of `fl_attn_decode_gqa8_part` or `fl_attn_splitk_part` from the final reduction. Try fewer partitions on the bounded window only if reduction dominates. Compare with unchanged global attention.

#### Retune the existing expert choice

In `crates/cuda/src/qsc_cuda.rs`, the grouped native SM120 NVFP4 path includes a threshold derived on a 5060 Ti. A 1,024-row chunk times six selections over 256 experts averages 24 assignments per expert, below the existing 64. The [CUTLASS SM120 FP4 example](https://github.com/NVIDIA/cutlass/blob/main/examples/79_blackwell_geforce_gemm/79a_blackwell_geforce_nvfp4_bf16_gemm.cu) explains the operand layout. It cannot predict the routing and packing cost. Compare eligible grouped shapes with the current default, `LUNATIC_FORCE_SM120_NVFP4_MOE` and `LUNATIC_NO_SM120_NVFP4` in separate processes. Confirm the actual dispatch and compare logits. Keep the existing cutoff unless measurements including quantization justify moving it. Isolate `FLINT_NO_AUX_STREAM` and `FLINT_NO_GRAPH` ablations afterwards. Combining them with a precision change would obscure which intervention helped.

### Reading the runtime as a new engineer

Use `weights/flint/Flint-v1.1-NVFP4.gguf` under the experiment parent. The source receipt is in `RTX6-012/scripts/wave-fetch.txt`. On this host the CLI estimated 21.91 GiB total with 16,384 tokens of context. It calls all 49 layers full attention because it partitions ordinary attention from linear recurrence. Use the per-layer configuration to distinguish windowed and global attention.

```text
absolute position p
     +-> global layer -> append K,V at p -> attend to [0,p]
     +-> local layer  -> update ring     -> attend to [max(0,p-512),p]
                            |
                    reduce with learned sink
                            |
                     residual, RMS norm
                            |
                  dense or routed SwiGLU
                            |
                   normalized vocabulary row
```

For an intern debugging state reuse, start in `crates/cuda/src/flint.rs` with `save_prefix_ckpt`. The GPU retains a history of written token IDs. Global keys from a different continuation are usable only where that history still matches. The rolling window is overwritten as tokens advance, so the prefix slot saves its own device copy of the window. In `restore_prefix_or_reset` read the longest eligible matching prefix, the strict length check and the GPU-history check together. Reusing a slot based solely on equal prompt length can resurrect the wrong keys.

#### The hot loop

Start at `CudaEngine::generate_stream` in `crates/cuda/src/engine.rs`, follow `FlintTp1` and inspect `FlintCuda::generate_stream`. The graph reads a staged token and position frame. Its final output includes logits and a winner. The old sampled path read the winner, allocated and copied a full score row, then discarded the winner. The existing `verify_secs` counter stopped before the second read and the CPU sample.

```text
prefill prompt and keep a host row if sampling
emit first ID
for each remaining position:
    start decode timer
    if sampling:
        advance_m1(token, position)
        copy all logits into the retained row
        choose next ID with the shared host sampler
    else:
        read the winner through step_m1(token, position)
    include the read and the choice in decode time
    emit the chosen ID
```

The implementation leaves the graph arithmetic unchanged. `advance_m1` binds the context, stages the frame, runs the graph, waits for completion and records the input ID. `step_m1` delegates to it before reading the winner. A second graph without the final argmax kernel might save a little more work, but introduces another capture and cache entry. Removing the host read and retaining the logit vector is a smaller first experiment. It works with the existing `FLINT_NO_GRAPH` diagnostic mode.

#### GPU code and verification

- `crates/cuda/cu/flint_ops.cu` implements the attention and combination kernels. `fl_attn_reduce_sink_q8` consumes partial sums. Inspect the sink contribution once per output.
- `crates/cuda/src/qsc_cuda.rs` selects the matrix kernel by tensor encoding, row count, dimensions and device. The one-row path and grouped path have different launch conditions. The engine label `flint nvfp4, kv=q8_0` identifies a weight family and cache representation. No hardware-counter trace establishes FP4 tensor-core utilization here.
- `crates/cuda/tests/flint_kernels.rs` compares attention, sink, rotary positions and routing with CPU calculations. The QSC and Flint parity suites also exercise quantization and cache state. Their raw results appear in the qualification ticket.

#### Measured decision

The paired sampled medians moved from **345.71 to 354.45 tokens/s**. The greedy medians were 367.09 and 367.11. In each build two process runs used separate prose and code cases. The 512 measured IDs per run matched across all runs. These data support leaving the sampled path enabled. The result combines the host scan and transfer changes. It does not apportion the gain between them.

Use `04-compare.py ab-flint.txt` from RTX6-012/scripts. The callback interval is a fair comparison across versions because the internal timing boundary changed. For HTTP use `05-http.sh flint wave0 release` from the experiment parent. The initial final-text-only client stopped at its content assertion. The expanded client accounts for reasoning and final text separately and checks the termination reason before interpreting the timing.

#### Later

- Capture a profile of the grouped expert path on long prefill before revising the existing crossover. One-token decode cannot inform it.
- Quantify changes in long-context answer quality before altering sink precision or the window.

### Completed HTTP reply

Both 1,024-token runs ended with `finish_reason=length`, 3,736 reasoning characters and zero visible text. A second run used `EXTENDED_REPLY=1 bash "$S/05-http.sh" flint wave0 release`. That option invokes `10-flint-answer.py` for the same seeded prompt with the normal 8,192-token budget. Both responses stopped after 2,388 generated tokens with **5,472 visible characters and the same SHA-256**. Time to first visible output was 3.266 versus 3.192 seconds. Total was 7.683 versus 7.518 seconds, one observation each. Read `flint-answer.txt` for the two digests. This checks delivery and equality, without executing the generated Python.

## Qwen4 and Swift in GGUF

Per-layer embeddings depend on the history of token IDs. A correct cache hit must restore that history as well as attention state.

### Scope and first experiment

Qwen4-35B-A3B UD-IQ4_XS and Swift-Qwen4-35B-A3B IQ4_XS on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Measure both GGUF variants independently. Start with the automatic per-layer embedding placement and vary the auxiliary stream schedule. Serial execution avoids events but can expose expert computation on the critical path.

```text
shard 1 + shard 2 -> QSC and embedding rows
   -> trunk and sparse attention -> output head -> next token
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Trace the selected variant into `crates/cuda/src/qwen4.rs`. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### Separate the target model, quantization and embedding placement

Swift changes the model being evaluated. [Ukisai's Swift release](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B) describes training intended to reduce wasteful reasoning. A correct answer in fewer tokens can lower time to completion even if the GPU processes fewer tokens per second. Record task correctness, generated reasoning length and wall time alongside throughput. Use independent no-draft references for base Qwen4 GGUF and Swift GGUF. Comparing Swift token IDs to the native NVFP4 base model would test several changes at once.

#### What is in the two files

The [Swift GSQ-RCO packaging notes](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B-GSQ-RCO-GGUF) identify 100 replacement attention tensors among 911 trunk tensors. The other 811 come from the corresponding [ISTA-DASLab quantization](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF). [GSQ](https://arxiv.org/abs/2604.18556) and [RCO](https://arxiv.org/abs/2605.00649) address the search for mixed-precision allocations. A tier label alone cannot select one matrix kernel for the entire trunk. Log the actual tensor types and the source revision of each shard and drafter.

The second file holds a per-layer n-gram embedding table (PLE). Its row addresses depend on both the current token and previous tokens. Ukisai lists 40.96 decimal GB for BF16 and 21.76 GB for Q8_0. At the IQ3_XXS trunk tier the authors report WikiText-2 KL divergence against Swift BF16 of 0.1451 ± 0.0021 with the BF16 table and 0.1447 ± 0.0021 with Q8_0 over 100 chunks of 512 tokens. The difference is small relative to the reported uncertainty. This does not certify equal logits or unchanged speculation acceptance. Compare placement with **identical table bytes** before changing precision.

#### Predict residency, then check it

For the one-GPU GGUF runner in `crates/cuda/src/qwen4.rs`, start at `default_ple_path` and `resolve_ple_path`. Use `--ple` to pin an external `.gguf_file` when several choices coexist. The existing `should_auto_vram_ple_tp1` rule estimates free space after checking total capacity and table presence.

```text
required_free = max(trunk_bytes, 22 GiB) + table_file_bytes
              + 24,576 * allocated_context + 2 GiB
```

For a trunk below that floor and the 16,384-token RTX6-001 control context, the cache allowance is 0.375 GiB. Converting decimal GB to GiB gives estimated requirements of 62.52 GiB with BF16 and 44.64 GiB with Q8_0. A shared workstation can have enough free memory for only the latter despite its nominal capacity. Use the real file size and current free memory. Read `ple_mode_label()` after loading. The counters in `ple_stats()` describe the HostPread cache only. Zeroes in VRAM or mmap mode reveal nothing about lookup locality.

#### Which overlap experiment deserves time

[Seppia's workstation table](https://github.com/sfumato-ai/seppia/blob/main/README.md) reports 331.2 short and 336.5 code tokens/s for base UD-IQ4_XS with FP8 KV. With DFlash2 those become 652.6 and 1,085.9. These are project-reported base Qwen4 measurements. The large change in relative speed between prompts makes code alone an unreliable Swift qualification.

A [14 December 2026 Basalt change](https://github.com/jesdga95/basalt/pull/2655) overlaps known anchor reads with drafting. On a 90 W RTX PRO 3000 laptop, host verification fell from 2.205 to 1.443 ms per window while warm decode stayed essentially flat. For host-resident tables, profile exposed wait after `launch_async_ple_prefill` and during verification. If draft overlaps are worthwhile, derive the anchor with `Qwen4CudaConfig::ple_row_indices_into` from committed history and recheck every requested row after rejection. Extend `qwen4_host_mmap_ple_matches_pread` in `crates/cuda/tests/qwen4_kernels.rs` with diverging histories. Prefer existing VRAM lookup when it fits. An extra host prefetch queue cannot shorten a path already resident on the GPU.

### Start with the two actual artifacts

The GGUF pairs here are Unsloth UD-IQ4_XS and ukisai Swift IQ4_XS. The GSQ-RCO packaging example above illustrates why tensor-level checks matter. It is a different distribution. Both measured second shards have 11,520,258,240 bytes and SHA-256 beginning `419b93856e79`. The first-shard hashes differ. Inspect `q4gg-fetch.txt` and `swift-fetch.txt` in RTX6-012/scripts for full provenance.

```text
 shard 1                                  shard 2
 trunk blocks + output + MTP              per-layer embeddings
        |                                           ^
        v                                           |
     sidecar    token + prior IDs -> n-gram row indices
        |                                |
      device <- VRAM gather or read and transfer rows
        |
    residual streams -> DeltaNet / sparse attention
        |              -> shared and routed FFN
        v
    mix streams -> vocabulary projection -> selection
```

The loader reports 41 blocks including the next-token prediction head. The trunk alternates recurrent Gated DeltaNet with sparse attention. Sparse attention scores candidate history positions before fetching selected keys. The recurrent layers update a fixed-size state and convolution buffer. Hyper-connections mix multiple residual streams. The PLE table adds token-history-dependent features. All of these need consistent positions after a rejection or prefix restore.

#### API walkthrough

1. `crates/cuda/src/engine.rs` routes `qwen4exp` through `open_qwen4_pp_tp_from_loaded`. `crates/cuda/src/qwen4.rs` resolves the sibling with `default_ple_path`. The first shard is the command-line argument. Keep the second in the same directory.
2. Read `should_auto_vram_ple_tp1`, then check `ple_mode_label` via the engine summary. Both loaded as `VramSharded`. For this pair the rough free-memory requirement at 8192 context is 22 + 2 + 0.1875 + 10.73, about 34.92 GiB. The budget tool's generic mmap annotation does not describe the CUDA selection.
3. `Qwen4CudaConfig::ple_row_indices_into` maps the current ID and history to row IDs. `stage_trunk_inputs_ex` updates pinned staging buffers only after the previous DMA has completed. The VRAM path copies indices. `HostPread` instead needs row data from the host.
4. `Qwen4Cuda::can_gpu_sample` admits positive temperature up to 1.5 and top-k up to 64, including the existing zero convention, when the device sampler is enabled. `generate_stream_sampled_gpu` handles that case. For the host comparison we explicitly used `LUNATIC_GPU_TP_SAMPLE=0` on both builds.
5. `advance_sampled` stages inputs, selects a graph and records the input history. `launch_output_logits` performs the final stream mixing and full projection. A host request stops there. A device request continues into the existing device sampler. The host vector is retained across steps.

```text
if host selection:
    graph = capture(trunk, final mix, full projection)
    replay graph at the staged position
    copy one complete row and draw from host RNG
else:
    graph = capture(trunk, final mix, full projection, GPU sample)
    replay graph with device sampling parameters
    read one winning ID
```

These graphs require separate capture keys. Replaying a graph with the wrong tail could return a stale winner or reuse an incomplete score row. The existing public greedy step and MTP verification retain their own arithmetic. The host change also includes the read and draw in the verification timer.

### Three experiments and the recommendation

#### Placement and overlap

`07-ple.sh` uses the same wave0 binary and changes one environment variable per process. All three configurations produced the same measured IDs for each model. These are single-run sensitivities, so use the differences to select follow-up work.

| Model | Auto greedy | Serial greedy | Host PLE greedy | Auto seeded | Serial seeded | Host PLE seeded |
|---|---:|---:|---:|---:|---:|---:|
| Base | 310.28 | 283.85 | 265.01 | 282.97 | 277.28 | 248.71 |
| Swift | 310.56 | 283.92 | 259.31 | 280.79 | 277.30 | 254.48 |

All values are tokens/s. Keep automatic table placement and auxiliary streams on this card when headroom permits. The CPU setting remains useful when capacity is the constraint.

#### Where to finish the step

A first experiment queued a four-byte copy to pinned host memory before stream synchronization. The base greedy medians were 310.54 and 310.80. Seeded medians were 280.84 and 280.86. The ranges overlap. Adding unsafe copy code for this result is unjustified. The rejected patch is archived as `08-readback.patch`, applicable to ae8e59b's `qwen4.rs` with the shared workstation predicate from RTX6-007. `ab-q4gg.txt` records that experiment.

The retained change avoids running a greedy head before obtaining host logits. `host-q4gg.txt` shows **266.44 to 291.63** sampled tokens/s. `host-swift.txt` shows **266.61 to 292.27**. The corresponding greedy controls were within 0.05 tokens/s. Four 512-ID traces agreed per model. Compare within each sampler. The change does not switch the default sampler or establish that a host draw and device draw give the same token.

#### Eligibility for speculation

On the original control run `perf_qwen4 --model FIRST_SHARD --ctx 8192 --tp 1 --gen 128 --n-draft 1 --parity`. In the attention explanation benchmark the MTP result reached 397.22 tokens/s on base but agreed in only **82/128** positions. Swift reached 402.38 and agreed in **79/128**. These are counts of equal positions, not common-prefix lengths. The short base fixture passed 24/24 and the corresponding Swift fixture matched 6/24. A short smoke case alone would have hidden this problem. See `mtp-q4gg.txt` and `mtp-swift.txt`.

Use `--no-draft` for the qualified GGUF service. The default policy was not changed globally. The earlier RTX6-001 native directory and its DFlash2 verifier have separate evidence.

#### Later

- Bisect the first MTP divergence by replaying identical row inputs and comparing recurrent snapshots before and after commit. The observed mismatch does not localize a kernel.
- Measure task completion length with Swift on representative workloads. Fixed token budgets cannot establish its effect on reasoning length.

### Serving behavior

The no-draft HTTP runs used ordinary GPU selection. Both GGUF builds matched their own control hashes and decision answers. Neither reported a cache hit on the 9,534-token repeat. The zero-penalty seeded 512-token medians were 1,788 to 1,792 ms on base and 1,792 to 1,768 ms on Swift. These observations support keeping default selection distinct from the forced-host experiment. The Swift server's reported model ID was `Src`. Confirm the selected weights by path and digest.

## How we qualified the combined changes

Reproduce the Spark discipline. Keep one observable change per comparison and publish regressions alongside improvements.

### Scope and first experiment

The five family guides and the two distinct Qwen4 GGUF checkpoints on a single RTX PRO 6000 Blackwell Workstation Edition, Linux CUDA sm_120a, one sequence, one rank. The direct workload uses text with a context capacity of 8192 tokens and a 128-token output budget from the existing short decode benchmark. The server checks exercise separate requests. Conclusions apply to these checkpoints and workloads.

Use the existing CudaEngine interface with an identical callback for each path. Timing each binary's internal verify counter alone mixes incompatible definitions of decode time.

```text
pinned checkpoint -> engine factory -> prompt token IDs
    -> control / candidate -> compare full callbacks -> HTTP
```

Start in `crates/cuda/src/engine.rs` at `CudaEngine::open_auto`. Find the enum variant and follow its `generate_stream` implementation. Follow one prompt and one emitted token before reading the performance tables. The runner owns mutable device state across callbacks. A timer around a kernel launch can stop while the GPU is still working.

### How to qualify a change across different model families

A shared GPU makes the experiment repeatable only if the amount of work is also controlled. Use a single RTX PRO 6000, one resident target at a time, fixed text requests and the actual checkpoint, drafter, template and context for each family. Compare the candidate against its own family control. Separate per-token speed from the time to obtain a correct answer. Different tokenizers and reasoning policies make a league table of raw tokens per second misleading.

#### What recent serving research adds

[AgentPerfBench](https://arxiv.org/abs/2609.34683) samples input size, output size and turn count from real agent workloads. [NVIDIA's TensorRT-LLM replay design](https://github.com/NVIDIA/TensorRT-LLM/blob/main/docs/source/blogs/tech_blog/blog27_Evaluating_Agentic_Serving_with_Trace_Replay_and_Job_Level_Metrics.md) preserves tool delays and task structure. The [September 2026 vLLM AgentX report](https://github.com/vllm-project/vllm-project.github.io/blob/main/_posts/2026-09-08-vllm-agentx.md) illustrates how child tasks can inherit part of a parent's context. The transferable idea is a trace with explicit shared history and request arrival times. Distributed optimizations in those studies do not predict single-card gains.

Start with the existing RTX6-001 scripts. Keep the simple serial test to identify kernel effects. Add a replay of the same history with an appended tool result and an edit to an earlier turn. Preserve the original request timings in a separate serving trial. Prompt lengths alone cannot distinguish an exact prefix hit from an expensive miss.

#### A worked reduction of this repository's measurements

In `RTX6-001/scripts/summary.txt`, the native Qwen4 sampled controls and candidates generate 512 tokens for each prompt. The reducer in `02-reduce.py` excludes the first token from its timed decode count. The medians yield the following **derived** estimate for a serial mix containing each prompt once.

| Prompt | Control tokens/s | Candidate tokens/s | Relative speed |
|---|---:|---:|---:|
| Code | 228.33 | 579.32 | 2.54× |
| Structured output | 229.56 | 837.33 | 3.65× |
| Prose | 228.50 | 317.71 | 1.39× |

```text
seconds[arm] = sum(511 / rate[arm, prompt] for prompt in prompts)
mix_rate[arm] = (3 * 511) / seconds[arm]
```

This gives 6.700 versus 3.101 seconds, or 228.8 versus 494.4 tokens/s and **2.16×** for this mix. Averaging speedup ratios would overstate the result. These are sums of estimated times from medians, not a measured concurrent replay or an uncertainty interval. The sampled control did no speculative rounds, so the result includes enabling speculation. It cannot isolate an attention kernel.

The same ticket's `http.txt` contains a useful second check. The candidate reused 8,192 of 9,554 prompt tokens on append. The matching cold request took 689.993 ms versus 109.635 ms warm with the same output digest. This one pair demonstrates why cache state matters. It supplies no stable estimate of tail latency.

#### Keep the optimization loop honest

Use `crates/serve/src/http.rs` and `crates/serve/src/lib.rs` to locate completion accounting and prefix telemetry. Extend the existing `06-check-http.py` checks where the endpoint supports them. Capture the following separately.

- Measure request arrival to first generated content, first visible answer, last content and final response. A streamed event may contain several tokens. Report event gaps separately from device inter-token time.
- Count actual completion IDs, cached prompt tokens, speculation rounds and committed positions. Report active slots alongside offered concurrency. Queuing eight clients at one slot does not exercise batch eight.
- Check deterministic IDs against the appropriate reference, compare sampled distributions when random draws differ, and hold back tasks for quality. Record truncation, wrong answers and unsupported routes separately.
- Alternate controls and candidates, recording device load, power, clocks, free VRAM, model digests and raw timings. Repeat ambiguous gains under quieter conditions. Retain regressions in the report.

[FlashInfer-Bench](https://arxiv.org/abs/2601.00227) connects generated kernels to trace-derived inputs and correctness checks. [VibeServe](https://arxiv.org/abs/2605.06068) extends agent search to whole serving stacks. For this repository, give the agent one measured hot shape and an immutable evaluator first. The [Inkling hill-climb](https://huggingface.co/blog/inkling-2-mini-inference-hillclimb) shows why replication matters even on the exact GPU family. Defer larger scheduling changes until the serial control and the replay identify queueing as the limiting cost.

### Map of the workstation study

The first wave, RTX6-001, measured the native Qwen4 NVFP4 path. This volume follows the remaining loaders. Read the chapter for the weights on disk before choosing a kernel. A GGUF checkpoint and a native directory can have similar marketing names while taking different routes through Rust.

| Ticket | Target | Main decision |
|---|---|---|
| RTX6-007 | Inkling Mini plus Inco | Can the target verify several rows without drifting from sequential decode? |
| RTX6-008 | Qwen3.6 MoE | Which work follows expert routing and can be removed exactly? |
| RTX6-009 | Flint v1.1 | Which synchronization and sampling costs remain after quantization? |
| RTX6-010 | Dense Qwen3.5 | Can a graph emit a full score row without screening it first? |
| RTX6-011 | Qwen4 and Swift GGUF | Is the table resident and is a separate host read on the critical path? |
| RTX6-012 | Qualification | Did the candidate do the same work, and did the service benefit? |

#### Trace one request

```text
POST /v1/chat/completions
  -> serve::Engine, render messages, encode IDs, restore prefix
  -> CudaEngine variant, prefill missing rows, choose first token
  -> loop
       stage device frame, run graph and update sequence state
       choose one ID or verify a proposed block
       call sink(ID) for every committed token
  -> decode visible text, emit SSE chunks and final usage
```

A token ID is an integer index into the model vocabulary. A logit is a score for one possible next ID. Greedy decoding chooses a maximum. The host sampled path ranks finite scores, scales by temperature, filters the probability mass and draws from a seeded generator. Speculation proposes several positions then asks the target to validate them. The count of accepted proposals alone omits the cost of generating and checking rejected work.

| File | API to trace | What to observe |
|---|---|---|
| `crates/cli/src/main.rs` | `open_or_build` | Sidecar path, alignment and freshness |
| `crates/tokenizer/src/lib.rs` | `Tokenizer::from_hf_dir`, `from_gguf`, `encode` | Prompt IDs and special tokens |
| `crates/cuda/src/engine.rs` | `CudaEngine::open_auto`, `reset`, `generate_stream` | Checkpoint dispatch, context and callback order |
| `crates/cuda/src/runner.rs` | `CudaOpts::fast`, `CudaSampleCfg`, `CudaSpecStats` | Precision flags, sampler and per-round counters |
| `crates/cuda/src/runtime.rs` | `DeviceBuffer::read`, `Stream::synchronize` | Where the host waits for actual device work |
| `crates/cli/examples/cuda_replay.rs` | `main` | Fixed prompts, seed, reset, warmup and complete output |

The example calls the existing engine. It does not launch a server or implement a second sampler. Each case uses a simple chat-like string. Inkling's native template is exercised separately by the server and its parity harness. Raw replay isolates execution and is not a task-quality evaluation.

### How the host scan changed

When a candidate enters a full top-k list it can only raise the lowest score. Thus a block whose values all fail the current strict cutoff cannot affect the list. Using bitwise OR over comparisons lets the compiler process lanes together. An early-return iterator is simpler but can introduce one data-dependent branch per element. We retain the scalar loop for every possible winner, including a partially filled list.

```text
for block in contiguous chunks of the score row:
    if top is full and no value is greater than the last score:
        continue
    for value, token in original order:
        ignore non-finite values
        fill or replace exactly as in the original selector
sample with the existing probability calculation and RNG
```

A tie at the cutoff cannot replace the earlier token. An infinite value may cause a redundant scan, then fails the original finite test. A final short chunk inherits its correct absolute index. This proof is local to the current strict comparison, not to arbitrary sorting rules.

On the host's Intel Core Ultra 9 285 the standalone median in nanoseconds per row was as follows. `scripts/scan.txt` includes every batch. The widths double to explore both sides of the SIMD versus redundant scan tradeoff. Each batch has the same 128 invocations as the decode budget. The seven repeated batches report a middle observation and the surrounding variation, without a statistical confidence claim.

| Entries | Original | 8 | 16 | 32 | 64 | 128 | 256 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 248320 | 127884 | 41299 | 23211 | 17387 | 16487 | 22953 | 27184 |
| 131072 | 68345 | 23098 | 13753 | 10886 | 10989 | 15569 | 19605 |

Use width 64. It wins on the wider row and loses only 103 ns to width 32 on the narrower row. Both are synthetic distributions. `02-scan.py` generates the sweep from the original source and checks token and RNG equality for 2,040 combinations including block boundaries, infinities, signed zeros, high tie density, increasing values and a short final block. Unit tests cover the production implementation. Real prompt measurements decide whether to retain it.

#### A reproducible coding-agent experiment

[FlashInfer-Bench](https://arxiv.org/abs/2601.00227) separates operator definition, workload and implementation. [Robust-kbench](https://arxiv.org/abs/2509.14279) explains why a small public correctness suite can be gamed. [Kernel Forge](https://arxiv.org/abs/2607.24762) reports experiments on Spark. [VibeServe](https://arxiv.org/abs/2605.06068) and its [implementation](https://github.com/uw-syfi/vibesys) explore optimization across a serving stack. These projects suggest an experiment a new engineer can run in this repository.

1. Give the coding agent the selector, a dated benchmark and a proof obligation covering ties. Keep test generation and final prompts outside the candidate diff.
2. Ask for one change to the loop. Inspect the proposed index formula and stop if it alters the RNG, skips a possible winner or changes the callback budget.
3. Check the candidate against the original on synthetic rows. Rebuild the full service and measure actual text requests, including the first output after a mode change.
4. Discard a change if it only shortens a counter while moving the work outside the timer. Preserve the patch and the measured negative result when that would save another investigator a repeat.

The first wave's research chapter in `RTX6-001/analysis/01-rtx-inference-research.md` surveys additional agent projects and the native Qwen4 experiments. Each family chapter in this volume identifies recent sources, the relevant hardware and the tests needed to apply them locally.

### Reconstructing the comparison

The example resets per case. It warms greedy and sampled paths with 32 output tokens to pass first-use graph capture, then generates exactly 128 per measured case. Both counts follow the short serving and direct controls in this repository. Sampling uses seed 42 as a reproducible input, temperature 0.6, top-k 20, top-p 0.95 and zero min-p and presence penalty. No stop-at-EOS filter is applied. Compare these IDs only with the same harness. The API driver uses actual stop behavior.

```text
CASE task mode input_count output_count first_seconds span_seconds
     rounds drafted accepted cached [all callback IDs]
for each build and process:
    require every measured case and compare IDs to the control
    rate = sum(output_count - 1) / sum(span_seconds)
report median rate by build and mode
```

The elapsed span runs from the first callback to the last. Two cases contribute 254 intervals. Pooling elapsed time gives more influence to a slower continuation than an arithmetic mean of rates. The minimum pair of opposite-order comparisons is A B B A. It checks order dependence but is too small to establish a confidence interval. A deliberate token mutation and a deleted case both failed the reducer. A consistently wrong reference can still pass. For the Inco repair use `09-check-inco.py` against plain IDs.

### Cross-model results

Each row has its own control and identical prompts within the comparison. A positive percentage describes the sampled path except for the first row. The Qwen4 GGUF host fallback is explicitly selected. The native NVFP4 Qwen4 target is covered in the first wave.

| Workload | Control tokens/s | Candidate tokens/s | Change | Evidence |
|---|---:|---:|---:|---|
| Inkling plain to Inco greedy | 209.32 | 405.23 | +93.6% | ab-ink, ab-inco, gqa-parity |
| Qwen3.6 MoE sampled | 278.28 | 303.35 | +9.0% | ab-moe |
| Flint sampled | 345.71 | 354.45 | +2.5% | ab-flint |
| Qwen3.5 dense sampled | 320.27 | 360.99 | +12.7% | ab-dense |
| Qwen4 GGUF host sampled | 266.44 | 291.63 | +9.5% | host-q4gg |
| Swift host sampled | 266.61 | 292.27 | +9.6% | host-swift |

All evidence names denote `.txt` files in this ticket's scripts directory. The Inkling plain control is one cross-check, and the two Inco candidate timings have matching output. The old Inco implementation generated different text. Greedy medians on the other five model files changed by at most 0.05 tokens/s in the final comparisons. No model weights were retrained or requantized for these changes.

### HTTP qualification

The HTTP surface under test is loopback-only, one slot, TP=1, 16,384 tokens of context. The longer context admits the Spark history and appended turn. Check `lunatic-local --version`, `--help`, `serve --help`, then `info MODEL --ctx 16384 --slots 1 --tp 1` and actual free GPU memory. Native HF directories do not pass the GGUF info reader. For Inkling the direct 16,384-token load succeeded first, with a device-wide used figure of 55.26 GiB. Do not add that number to the other resident processes a second time.

```bash
bash "$S/05-http.sh" dense wave0 release > http-dense.txt
bash "$S/05-http.sh" ink wave0 > http-ink.txt
bash "$S/05-http.sh" inco release >> http-ink.txt
python3 "$S/06-check-http.py" http-dense.txt http-ink.txt
```

`05-http.sh` probes the loopback port, starts one owned server, polls `GET /v1/models`, runs the two clients and stops that PID with SIGTERM. `GB10-061/scripts/01-matrix.py` exercises warmup, cold, repeat, append, branch miss, cold appended history and question edit. It also posts a predicate to `/v1/decisions` and two questions to `/v1/systemone`. The other driver sends six seeded streaming chat requests with equal and opposite penalty settings and a zero control. The checker compares the usage counts, reused tokens, decoded output digests and decision answers between builds. It deliberately ignores wall time and response timestamps.

| Checkpoint | Repeat hit / prompt | Zero-penalty response ms, old → new | Output tokens |
|---|---:|---:|---:|
| Inkling | 6144 / 8040 | 5004 → 4908 | 935 |
| MoE | 9216 / 9523 | 1891 → 1739 | 512 |
| Flint | 6144 / 7220 | 3198 → 3125 | 1024 |
| Dense | 9216 / 9523 | 1641 → 1466 | 512 |
| Qwen4 GGUF | 0 / 9534 | 1788 → 1792 | 512 |
| Swift | 0 / 9534 | 1792 → 1768 | 512 |

These are medians of two short observations per build, including prompt and transport. They are not latency percentiles. The Inkling comparison uses plain versus Inco for greedy requests. Seeded Inkling requests bypass drafting. Qwen4 GGUF requests use the default GPU sampler, so these timings are separate from the forced-host comparisons. The two Qwen4 GGUF runs reported zero repeat hits. This study did not improve prefix reuse on those files. The Swift GGUF advertised `Src` through the API. Use the file digest to identify it.

All six pairs matched under the recorded comparisons. Repeat hashes matched cold, appended hashes matched cold replay and both decision routes returned HTTP 200. No penalty-dependent output difference appeared within any of these sets. Matching a control does not prove support for an option. The short Flint result contains only reasoning at the length cap. It measures a stream of generated tokens and cannot be cited as a completed LRU implementation.

#### Final checks and limits

The final release ran the six CUDA test groups in the build recipe. Cargo reported 54 passed, zero failed. Some tests contain device-count gates. This machine does not establish dual-GPU operation. The native Qwen4 sampled regression `release/perf_qwen4_cuda --model weights/q4 --draft weights/draft --ctx 16384 --verify-sampled` matched plain on math, code and prose. See `final-tests.txt` and `native-regression.txt`.

- Use `wave0` for rollback comparisons. No server installation was changed. A real deployment should use the exact checkpoint revision, slots, precision and draft policy from its own test.
- The files under `scripts/` are execution receipts. `http-q4gg.txt` combines the original control and final release runs. `ab-q4gg.txt` describes the abandoned copy experiment.
- The test fixtures range from direct numerical oracles to short API answers. They provide no general accuracy guarantee or claim of a public speed record.

#### Later

- Concurrent serving and multi-rank scaling need a separate arrival trace and additional devices.
- Larger context and vision workloads need different memory and correctness controls.
- Presence-penalty semantics and the GGUF MTP discrepancies require separate correctness work before changing defaults.

### Extended reply check

The short Flint stream reached its cap before visible output. In the follow-up, `EXTENDED_REPLY=1 bash "$S/05-http.sh" flint wave0 release` completed the same seeded request on both builds. Both produced identical visible text, 5,472 characters, after 2,388 generated tokens. The first visible output arrived after 3.266 and 3.192 seconds respectively. Total duration was 7.683 and 7.518 seconds in this single pair. See `flint-answer.txt`. This avoids treating a reasoning-only truncation as a successful user response.

## What should change next?

The Swift example at the beginning is now easier to interpret. The ordinary target and the verifier share weights. They execute attention and recurrence with different row counts and commit state at different times. In the next experiment we can hold the token history fixed and compare the hidden activations after every layer. Once we find the first difference, later differences become evidence of propagation rather than additional independent faults.

A second result motivates an independent test. The GGUF API returned the same text after an exact repeat but reported no reused prefix. Correct output did not establish that the cache did useful work. We will inspect the last checkpoint before the end of the prompt and repeat the test with an edited suffix.

## Evidence and further reading

The reproducible source is the lunatic-local branch `rtx-pro-6000` through `982dca1`. The article integrates the two waves' technical chapters. The file names below are relative to the repository. The cited literature in each section supplies external comparisons. Only the local logs establish the measured rates.

| Question | Source in the repository |
|---|---|
| What changed in the native target? | `ttmp/2026/12/15/RTX6-001--rtx-pro-6000-inference-optimization/design-doc/01-from-spark-to-rtx-pro-6000.md` |
| How were the native rates computed? | `ttmp/2026/12/15/RTX6-001--rtx-pro-6000-inference-optimization/scripts/summary.txt` |
| Which exact model files were compared? | `ttmp/2026/12/15/RTX6-012--rtx-cross-model-qualification/scripts/` and its fetch logs |
| Where are the callback arrays, HTTP hashes and test logs? | The same directory, particularly `ab-*.txt`, `host-*.txt`, `http-*.txt` and `final-tests.txt` |
| How do I rerun the comparisons? | `ttmp/2026/12/15/RTX6-012--rtx-cross-model-qualification/design-doc/01-release-controls-and-reproducible-gpu-measurements.md` |

The original speculative decoding algorithms are described by [Leviathan, Kalman and Matias](https://arxiv.org/abs/2211.17192) and [Chen and colleagues](https://arxiv.org/abs/2302.01318). The source code in this project also implements a stricter seeded comparison in specific configurations. Equality in distribution and equality for a given random stream are distinct properties.
