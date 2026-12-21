---
title: "Compiling read-only score reductions for Qwen4"
aliases: ["Programmable inference DC-026", "Parallel inference programs and request-local device state"]
tags: [project, project-report, inference, speculative-decoding, compilers, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "0cc2691"
source_ticket: DC-026
---

# Compiling read-only score reductions for Qwen4

A target model evaluates four possible next tokens with scores 4, 8, 8 and 2. The largest score occurs twice. A sampler may choose the token at index 1, leaving the application unable to tell whether that token won by a large margin or tied with another candidate. A measurement of the two highest scores would resolve the question.

The **logits** are the scores that the model assigns to vocabulary entries before normalization. A **row** contains the scores for a single evaluated position. Define the **margin** as the difference between the highest and second-highest scores of distinct tokens in the row. A tie produces zero. A large positive margin describes separation under the score function observed at that point. Interpreting it as a probability of correctness would require separate calibration.

The Qwen4 target used here projects 248,320 scores per row. A host implementation that copied every 32-bit score would transfer 993,280 bytes for one row and 15,892,480 bytes for 16 rows. The DC-026 compiler generates CUDA code that reads the projected scores where they already reside. A second operation updates a count and, optionally, a histogram that counts how often margins fall in each chosen interval. The client can receive a small number of aggregate values even when the target evaluates millions of scores.

> [!summary] What the measurement covers
> The observer runs after the target projection and before score edits or sampling filters. Each evaluated row contributes once, including speculative positions later discarded. A cached execution can serve multiple requests while the measured counts restart from zero for each request.
>
> On the DGX Spark the observer preserved the returned token IDs and verification histories in the tested controls. For 32-token counting requests, the median extra server time for a histogram was 4.050 ms with CUDA graph replay. Fusion saved time at some row counts and cost time at others.

## What exactly gets counted?

The model computes a hidden vector for each input position. Its output **head** projects each vector onto the vocabulary. An invocation of that head can produce one row for the first generated token or several rows during speculative verification. In speculative decoding a draft model proposes a continuation. The target evaluates multiple proposed positions at once. Once a proposal disagrees with the target, later positions in the same round may no longer apply to the chosen continuation. Their projected rows still exist and the observer includes them.

Suppose an initial projection produces one row. The next projection evaluates four positions, of which the decoder uses two. Another four-position projection uses three. The final count is nine rows, while the delivered token count is six. A cost per evaluated position uses nine as its denominator. A cost per output token uses six. This distinction matters when comparing alternative speculation policies that complete the same answer with different verification widths.

The implementation supports one active request slot on one CUDA device in the runner for Qwen4 Hugging Face checkpoints. The head must store contiguous finite 32-bit floating-point (FP32) scores with at least two vocabulary entries. A native greedy head can select a token without storing the complete scores. An operator who wants to observe greedy generation can explicitly select a programmed head by applying an unchanged temperature in `before_sample`. Both arms of a controlled comparison should select that same head.

## From the handler to the executable

[[PROJECT REPORT - DC-024 - Compiling inference programs to CUDA with CTK]] introduced an operation that edits every score before sampling. DC-026 reuses its arithmetic grammar to express a calculation private to the observer. This is the complete program from `tools/decoding-compiler/programs/rows.inference`, followed by the two modes that specialize it.

```text
program Scaled {
  param factor: f32 = 0.5
  device counter rows
  on logits(r) {
    let pair = top2(r.values * factor)
    rows += 1
    observe margin(pair)
  }
}
mode HalfScale { use Scaled }
mode QuarterScale { use Scaled(factor=0.25) }
```

A mode binds programs and their parameter values to a request. These two example modes need a positive request temperature because neither explicitly selects a programmed head. For a complete greedy example, see `tools/decoding-compiler/programs/margins.inference`.

The expression `r.values * factor` denotes a **map**, a scalar operation applied independently to each score. The `top2` operation is a **reduction**, which combines a row of scores into two candidates. Its result includes the column indices so equal scores remain distinguishable. The final observation stores a private per-row summary. This example exports only the counter. A histogram declaration and an event predicate can consume the same margin when clients need more detail.

Take the opening row and a second row with scores 6, 2, 0 and 4. For the first mode, the two calculations are as follows.

| Row | Scores visible to the sampler before edits | Private scores | Winning IDs | Margin | Running count |
|---|---|---|---|---:|---:|
| 0 | 4, 8, 8, 2 | 2, 4, 4, 1 | 1, 2 | 0 | 1 |
| 1 | 6, 2, 0, 4 | 3, 1, 0, 2 | 0, 3 | 1 | 2 |

For the second mode the margins become 0 and 0.5. The scores in the second column and the running counts stay the same. The order in which the observer executes makes this property explicit.

```mermaid
flowchart TD
    P["Target projection"] --> R["Read-only row calculation"]
    R --> S["One private summary per row"]
    S --> C["Ordered count and optional histogram"]
    C --> D["Optional copy of selected details"]
    D --> E["Dense transform, sparse edits and sampling"]
    P -. "Original FP32 scores" .-> E
    E --> F["Completion fence"]
    F --> H["Publish selected margins in row order"]
    style S fill:#dfeef5,stroke:#417794,color:#132a38
    style C fill:#dff0e8,stroke:#487d64,color:#163527
```

The solid arrows indicate execution order. A CUDA stream is an ordered sequence of operations submitted to the device. The GPU work in this diagram uses one stream. Host publication occurs after the completion wait. The dotted arrow identifies the data consumed by the sampler. The observer takes a read-only pointer to the original projection. Multiplication and clamping happen inside the reduction when each thread loads a score. This combination of operations is called **fusion**. The observer needs no second full-sized row buffer.

### Specialization and admission

The author runs the compiler on the machine that holds the source program. `inference.mjs` substitutes each mode's parameter values. `rows.mjs` checks the binding, local names and expression shapes. `logit.mjs` uses Compiler Toolkit (CTK) to represent the typed operations and lower them into a compact deployment. The source and target each pass CTK's check that every value is defined exactly once. The parser enforces which expressions can yield a row or pair.

Here are the instructions for `HalfScale`, shown as the sequence of `op` values from the wire artifact.

```json
[
  {"rows_state":["rows",null]},
  {"mul_bits":1056964608},
  "top2",
  "margin",
  {"rows_count":"rows"}
]
```

The number 1056964608 is the unsigned representation of the FP32 bit pattern for 0.5. Preserving the pattern also distinguishes the two signs of zero. The first instruction declares one counter and no histogram. The last names the destination that receives the update. The compiler places the pure margin calculation before the state effect even though the source updates the count between binding the pair and observing its margin.

An operator can submit a deployment directly, so the worker must check the instructions independently. In `crates/inference-programs/src/rows.rs`, `RowPlan::check` reconstructs the input state, verifies the pointwise operations, requires a pair followed by a margin and matches each effect to its declared destination. A multiplier must be finite with magnitude at most one. Clamp limits must be finite and ordered. These constraints keep a finite FP32 input finite through the map. They also permit a negative multiplier, which can change the order of the private scores.

The runtime checks an aggregate limit of 256 instructions and an artifact size of 65,536 bytes. A deployment contains no memory addresses or operator-authored CUDA source. The worker generates code from a trusted template and numeric bit patterns. On a cache miss, NVIDIA's runtime compiler (NVRTC) builds a binary module for the active GPU. The generated template in `crates/cuda/src/logit_jit/rows.rs` defines `reduce_rows` for parallel reduction and `fold_rows` for the ordered updates.

## Selecting two distinct winners in parallel

Define a total order on finite scores with unique token indices. Candidate $a$ precedes $b$ if its score is greater or if their scores agree and its index is smaller. This tie rule is necessary for an exact result that does not depend on which CUDA thread happens to process a candidate.

Let $T(S)$ denote the first two members of a set $S$ under this order, or the entire set if it has fewer than two entries. For disjoint thread partitions $A$ and $B$, the reduction uses

$$
T(A \cup B) = T(T(A) \cup T(B)).
$$

Any candidate discarded from one partition already has two distinct candidates ahead of it in that partition. Both will remain ahead of it in the union. Therefore a discarded candidate cannot be among the two global winners. The same reasoning applies at every merge. The disjointness condition is important because the device insertion routine assumes that it never receives a duplicate ID.

The kernel assigns one block of 256 threads to each projected row. This is the block size used by the existing row sampler. At the checkpoint vocabulary size each thread visits exactly $248{,}320 / 256 = 970$ columns. Adjacent threads read adjacent elements of each group. For smaller or uneven rows some threads have fewer valid elements, including zero when the row contains only two scores.

```text
for each row j in parallel
    each thread t starts with zero valid candidates
    for i = t, t + 256, ... while i < vocabulary
        x = apply_ordered_map(scores[j,i])
        insert candidate (x,i) into this thread's best two
    publish each thread's pair and valid count to shared memory
    synchronize threads
    for stride = 128, 64, ..., 1
        threads t below stride merge the valid pair at t + stride
        synchronize threads
    thread zero stores the winning IDs and widened margin for j
```

The valid count prevents an inactive thread from contributing a fabricated candidate. For example, filling empty lanes with zero scores would cause them to beat real negative scores. Even assigning them a very low score could duplicate a valid ID when all values equal the chosen minimum.

The winning scores are widened to binary64 **before** subtraction. With a two-column row containing the largest finite FP32 value and its negative, their difference exceeds the FP32 range. Performing the subtraction first would lose information that a later conversion cannot restore. A binary64 subtraction of those widened values yields a finite margin. Histogram boundaries are also binary64. The deployment carries each boundary as two unsigned 32-bit words so serialization preserves its bits.

## Request state and graph replay

A **CUDA graph** records operations and their launch arguments for repeated execution. The row observer uses this mechanism for verification. It must keep the recorded function handles and storage addresses valid across all replays. At the same time a request must never include another request's count.

In `crates/cuda/src/qwen4_runner/rows.rs`, `bind_rows` allocates the following buffers once, before the first capture. Each size follows from the allocated capacity of 32 verification positions and the statistic budget. The graph dispatcher specializes widths 4, 8, 12 and 16. The fixed storage capacity is larger than any of these four graph widths.

| Storage | Capacity | Bytes | Lifetime of contents |
|---|---|---:|---|
| Private device summaries | 32 × one binary64 gap and two 32-bit IDs | 512 | One projection |
| Device counts | 256 unsigned 64-bit counters and one saturation word | 2,056 | One request |
| Device detail page | One length and 32 row and gap pairs | 520 | One projection |
| Pinned host detail page | Same layout as the device page | 520 | Until the next copy |

The counter reset is enqueued at binding, outside graph capture. Putting the reset inside the graph would erase the preceding projection's contribution on every replay. Conversely, the length of the detail page is set by each execution of the fold. A head with no selected events must publish length zero even if the previous head selected every row.

One thread in `fold_rows` walks the completed summaries in ascending row order. This avoids competing writes to a popular histogram bin. The stream dependency makes all preceding blocks' summaries visible before the fold begins. An optional binary search selects the first boundary strictly greater than the margin. A margin equal to a boundary enters the higher interval. For boundaries 0.25 and 1, the two rows in the worked example would give bin counts of 1, 0 and 1. The second row belongs in the upper interval because its margin is exactly 1. Each histogram consumes one counter per interval, and the evaluated-row count consumes one additional counter. The maximum is therefore 254 boundaries.

A **completion fence** is a host wait for all preceding work on the stream. After the stream reaches the existing fence, the runner can read the copied page, assign a zero-based head ordinal and publish events. Only a finished head increments that ordinal. Capturing the operations without executing them produces no observation. At request completion the runner reads the cumulative counters once, compares the row count against the number of rows in completed heads and passes the totals to the invocation's statistics. A disconnected request also has to finish outstanding device work before the storage can be reused.

The two-entry graph cache in `crates/cuda/src/mode_graphs.rs` uses the checked operation plan, route configuration and activation choices to identify compatible executions. It excludes the invocation ID, publication revision and counter contents. On eviction the runner destroys graph executables before their referenced functions. The storage belongs to the runner and outlives the cache.

## Qualification on the DGX Spark

The tests distinguish three properties that a single throughput measurement cannot establish. The reduction should select the right winners. The observer should leave the model's data and behavior intact. Its cost should be measured against a control that performs comparable work.

### Exactness and isolation

The isolated device tests used vocabulary widths 2, 255, 256, 257 and 248,320. These cover the minimum row, cases on both sides of the block size and the actual target width. The row counts were 1, 4, 8, 12, 16 and 32. A CPU reference independently sorted the candidate list by descending score and ascending ID. The comparison included the ordered IDs and the bit pattern of the widened margin.

Direct execution and graph replay matched all 4,380 reference summaries. The test compared 218,203,560 input and guard words after execution. All retained their original bits. Test inputs included negative scores, equal scores, signed zeros, a subnormal, opposing finite extremes and tail winners. An inactive summary slot kept its guard pattern. For every specialization a fully qualifying page was followed by an empty one and then a mixed batch. Counts accumulated across those three launches and restarted for the next specialization.

The last counter deserves a separate check. A histogram with 254 boundaries uses the whole budget. The test preloaded both the row counter and the final histogram cell with the largest unsigned 64-bit value. One row whose margin equaled the last boundary reached that final cell. The values stayed at the maximum and the saturation word became one. After reset, a 32-row invocation recorded exactly 32 in both cells and zero in the saturation word.

### Does fusion save device time?

This experiment isolates a single arithmetic decision. Each row contains ascending FP32 values from 0 to 248,319. Both methods multiply every score by 0.5, compute the top pair and count the rows. The fused method performs the multiply inside the reduction. The staged method first runs the DC-024 map over private scratch, then reduces the mapped values with an identity observer. Both methods produced a 0.5 margin with IDs 248,319 and 248,318. Input initialization occurs before the timing interval. A production implementation of the staged method would also have to preserve the model's original scores.

CUDA events measured elapsed device time. For each row count and execution mode, each arm had one excluded warm-up followed by 31 observations. The order alternated within pairs. The table shows medians under graph replay in microseconds. The final column is the median of the paired differences, computed before summarizing. A positive value favors fusion.

| Rows | Fused | Staged | Staged minus fused |
|---:|---:|---:|---:|
| 1 | 165.440 | 165.472 | +0.032 |
| 4 | 165.440 | 170.080 | +4.896 |
| 8 | 166.752 | 174.880 | +8.480 |
| 12 | 278.880 | 188.800 | −90.112 |
| 16 | 403.008 | 217.792 | −184.608 |
| 32, synthetic capacity check | 405.216 | 604.192 | +198.976 |

At width one the differences spanned −1.824 to +2.208 µs. At widths 12 and 16 every measured pair favored separate passes. Direct launches showed the same direction at these widths. Removing a full pass through the array therefore gives an incomplete prediction of elapsed time. One block per row limits the available parallelism, and generating the multiply inside the selection loop changes the instructions in that loop. These measurements do not identify which hardware resource determined the transitions.

The fused implementation preserves the read-only contract with fixed storage. Selecting the staged approach from this table alone would overlook the cost and lifetime of a full-sized private buffer. A useful next experiment would partition a row across multiple blocks, merge their partial winners and measure the extra synchronization and storage at each width. The total-order proof already applies to that partitioning. Its speed remains an empirical question.

### Live inference and code reuse

The live comparison used the Qwen4 target and DFlash 2 draft on the Spark, with one slot, a 4,096-token context and a prefill chunk of 512. The prompt asked the model to list integers from 100 through 200. The normal calls stopped after 32 delivered tokens. The initial projection plus eight four-row verifications produced nine heads and 33 evaluated rows. The last round delivered only three positions because the token limit was reached.

The initial observer saw 33 margins of at least one and emitted zero details under a strict threshold of 0.25. A second observer multiplied each private score by zero. Every row then tied, so it emitted 33 ordered details. Both requests delivered the same tokens. Returning to the first observer recovered its previous distribution and a fresh total of 33. This checks the independence of the observation and the sampler even when the observation erases all observed separation.

| Graph execution | Program revision | NVRTC compilation, µs | Module load, µs | Graph capture and instantiation, µs | Upload and wait, µs | Final count readback, µs |
|---|---:|---:|---:|---:|---:|---:|
| Original observer | 2 | 54,946 | 78 | 1,934 | 329 | 18 |
| Zero multiplier | 5 | 44,068 | 82 | 1,700 | 314 | 18 |
| Return to original | 2 | 0 | 0 | 0 | 0 | 13 |
| Republish original | 15 | 0 | 0 | 0 | 0 | 15 |

Graph preparation covers the whole verification graph, including model work. The module interval ends before function lookup. The final readback timer starts after the stream wait. These boundaries keep the intervals distinct. A deliberate disconnect after initial delivery followed by a one-token call returned a fresh count of one. A native sampled head at temperature 0.7 accepted the observer and matched its seeded control. The unsupported native greedy head produced the worker diagnostic `logits probe requires materialized target scores`.

Graph and direct execution each completed 40 calls alongside the deliberate disconnect and unsupported-head check. The comparison matched token IDs, verification histories, usage, termination reasons and observations across corresponding calls. These are checks on a particular prompt and the recorded settings.

For the timing comparison, both the observed and control calls used the programmed projection. Each pair used the same cached 43-token prompt, with six pairs per condition and the order reversed on alternate pairs. The count condition accumulated the histogram. The detail condition also tested the threshold and copied a page on every head. The threshold selected no events for this particular prompt, so that condition measures page handling with no event payloads.

| Execution | Observation | Median paired server cost, ms | Aggregate control tokens/s | Aggregate observed tokens/s |
|---|---|---:|---:|---:|
| Graph | Histogram | +4.050 | 163.64 | 160.26 |
| Graph | Histogram and predicate | +4.153 | 164.84 | 161.46 |
| Direct | Histogram | +3.090 | 161.72 | 159.21 |
| Direct | Histogram and predicate | +4.136 | 161.98 | 157.19 |

The rates divide total delivered tokens by total server execution time for each arm. The graph histogram cost ranged from 1.811 to 5.506 ms per pair. Final counter readback alone had a median of 11.5 µs for that arm. The observed reduction in aggregate throughput was 2.07 percent. The 160 tokens/s figure is meaningful here because the control used the same projection, token sequence and verification widths. It measures the cost of adding observation to that computation. A comparison against a different prompt or a native fused greedy head would combine multiple effects.

## Reproducing and interpreting the measurements

The repository is `/home/manuel/code/others/llms/lunatic-local`. The frontend and independent checks entered in `edbcda8`. The measured runner corresponds to `0cc2691`, with the test module added in `159e9b4` and extended in `3b1ffd7`. The private build used Cargo 1.100.0 and CUDA 13.0 and isolated the observer from the later sampling policy changes. The other benchmark jobs were stopped during this run. Another long-lived inference process remained resident on the Spark, and the measurements do not independently establish device exclusivity. The operator-facing syntax and projected-head requirements are documented in `tools/decoding-compiler/PROGRAMS.md`.

From the repository root, with the pinned Compiler Toolkit submodule and the Node dependencies available, compile the example and compare it with the admission fixture.

```sh
node tools/decoding-compiler/inference.mjs tools/decoding-compiler/programs/rows.inference |
    diff - crates/inference-programs/tests/rows.json
node tools/decoding-compiler/inference.test.mjs
cargo test --offline --locked -p inference-programs --lib rows::tests
cargo test --offline --locked -p cuda --lib mode_graphs::tests
```

The ticket directory `ttmp/2026/12/20/DC-026--compile-parallel-operations-and-device-state-with-ctk` contains `scripts/03-device.sh` for the opt-in release tests on an idle Spark, `scripts/04-device.txt` for the measured output and `scripts/05-intervals.py` to recompute the timing table. The first command below consumes the saved log. The second runs new GPU work and prints the results without replacing the recorded evidence.

```sh
python3 ttmp/2026/12/20/DC-026*/scripts/05-intervals.py
bash ttmp/2026/12/20/DC-026*/scripts/03-device.sh
```

The model experiments use `ttmp/2026/12/20/DC-027*/scripts/05-live.py` and the corresponding graph and direct JSONL records. The driver publishes programs, pins modes and compares token IDs and verification rounds across requests. Run `python3 ttmp/2026/12/20/DC-027*/scripts/09-compare.py` against the saved records for the service comparison. Its measures include host and service work that the CUDA event measurements deliberately exclude. The two kinds of evidence answer different questions. The device interval estimates the cost of computing the summary. The model experiment establishes whether the observation changes generated sequences and whether that extra work is visible in completed request time.
