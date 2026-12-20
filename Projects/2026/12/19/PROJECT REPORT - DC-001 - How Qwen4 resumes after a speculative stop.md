---
title: "How Qwen4 resumes after a speculative stop"
aliases: ["Decoding compiler DC-001"]
tags: [project, project-report, inference, cuda, compiler-toolkit, speculative-decoding]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
source_ticket: DC-001
---

# How Qwen4 resumes after a speculative stop

A Qwen4 request ends after the application receives one token from a verification round. The device position has advanced by sixteen. Which history should the next request use? The answer depends on what the service actually saves. In this experiment the runner restores a prompt checkpoint. We can test that behavior directly by deliberately ending generation inside a block whose full output is already known.

This is the first implementation study for *Compiling the Decoding Round*. The compiler will eventually change how much work a verification round requests. Before allowing it to do so we need to know which observations must remain invariant when a wider round computes more than its caller consumes.

> [!summary]
> All 192 forced cases passed on the GB10. In 88 cases the GPU produced more tokens than the callback received. The largest difference was 15. Repeated prompts and appended prompts agreed with the corresponding replay checks. These observations establish token agreement for the tested checkpoint protocol. They do not establish that a caller can resume directly from arbitrary live recurrent state.

## Why the first input matters

The first target token comes from prefill. The application receives it immediately, but the model has yet to process it as an input. We call this token the anchor. A verification block of width $w$ begins with the anchor and contains $w-1$ predictions from DFlash. Each input row yields a target prediction for the next position. The last row can therefore supply an extra token when every draft agrees.

Let $m$ count consecutive matching drafts. The target emits these matches followed by either the correction at the first mismatch or the extra prediction after the last match. Both cases have the same device progress equation.

$$
p=m+1,\qquad \mathrm{position}_{out}=\mathrm{position}_{in}+p.
$$

The CUDA kernel `q4_df2_accept_advance` writes $p$ to a field named `d_accepted`. Using that value as the number of matched drafts introduces an error of one even on a first-position rejection. The host already derives the match count by subtracting one. The study retains both values and checks the raw device count before a clamped value can conceal a discrepancy.

## The two points at which a round ends

In `crates/cuda/src/qwen4_runner.rs`, `launch_df2_round` submits the target forward pass, head, acceptance and recurrent updates. It also asks DFlash to prepare the next proposal. After synchronization the CPU reads the result, updates its position and suffix history, and calls the sink once for each output until the sink declines further delivery or the token budget runs out.

```mermaid
flowchart TD
    A["Prompt checkpoint and first output"] --> B["Input anchor plus draft rows"]
    B --> C["Target forward and prefix comparison"]
    C --> D["Advance device position by p and prepare next draft"]
    D --> E["Invoke sink for up to p tokens"]
    E -->|Continue| B
    E -->|End request| F["Next prompt lookup"]
    F -->|Hit| G["Restore matching saved prompt state"]
    F -->|Miss| H["Reset and prefill"]
```

Delivery here counts callbacks, including the one returning false. It does not count rendered bytes. A stop token can reach the callback and contribute no user-visible text. The trace field `retained_inputs` measures the device position delta, which describes physical progress before the callback. It says nothing by itself about which rows a later request may reuse.

Consider this recorded greedy case from `dc1-qual.log`.

| Observation | Value |
|---|---:|
| Prompt length and starting position | 38 |
| Requested and executed width | 16 |
| Matched drafts | 15 |
| Produced model tokens | 16 |
| Delivered to callback | 1 |
| Device position after verification | 54 |

The callback had already seen the prefill token. It now has two outputs in total. Continuing directly with the device anchor at position 54 would skip fifteen outputs. Subtracting fifteen from a position counter would leave the recurrent state representing the longer history. The runner can instead restore a checkpoint saved during prefill and recompute from a known prefix.

## How to make a rare stop reproducible

The original sampled parity benchmark compared the ordinary and speculative token streams for math, code and prose. All three matched. That benchmark cannot guarantee a long sequence of matches at a chosen position. To control the first block, the new harness obtains an ordinary target continuation and uses part of it as draft input.

```text
reference = ordinary(prompt, 18)
drafts = reference[1:width]
if testing_rejection:
    change exactly draft j
run verification using these drafts
compare delivered IDs with the reference prefix
restore the prompt and run again with genuine DFlash proposals
```

Eighteen outputs cover the prefill anchor, the largest sixteen-row result and a further prediction. The harness modifies only proposed input IDs. The target still computes its predictions and chooses the first mismatch. For a rejection, we request one further token after the correction. This checks the next round's position and output. For a stop, we let the target match all drafts and end delivery at each possible positive output count. The subsequent unforced replay also exercises exhaustion of the output budget.

For each width $w$, there are $w$ stopping positions and $w-1$ possible draft rejections. Widths 4, 8, 12 and 16 give 76 cases on the short prompt. A second synthetic input repeats the prompt IDs to length 2,045. Only three rows fit before the model's 2,048 indexer boundary. Each requested width now has three stops and two rejection cases. The four requests contribute 20 more cases. Running both greedy and seeded sampling gives $2(76+20)=192$.

## What we learned from the boundary

`verify_span` reduces a requested block so it cannot cross the transition between attention paths. The actual width of three requires a direct launch. A new round starting at 2,048 can use a captured long-context graph. One greedy trace requested sixteen rows at 2,045, executed three, matched two, delivered one and advanced exactly to 2,048.

The saved traces include 233 short-context graph rounds, 62 direct short-context rounds and eight long-context graph rounds. These counts include the recorded natural baseline and continuation rows. They exclude unlogged checkpoint replays. One requested width therefore corresponds to several distinct device executions. A compiler that records only its requested action cannot explain which code actually ran.

## Restoring a prefix after an append

A repeated prompt can use the saved end checkpoint. An appended prompt has a different ending, so the runner selects a saved complete chunk boundary when available. With chunk size 512 the prompt of length 2,045 retains a boundary at $3\times512=1536$. The 38-token prompt contains no complete chunk. We appended the first two reference outputs, generated eight tokens with the cache enabled, reset, and generated again. In both sampling modes the warm and clean outputs matched. The observed hits were 1,536 and zero respectively.

A token comparison can miss numerical differences that have yet to affect token choice. These tests cover observable continuation through this specific API and these inputs. They leave a separate question for any future interface promising mid-block resumption without replay. Such an interface would need to establish the contents of each reusable state component at the shorter prefix.

## Repeating the experiment

The code checkpoint is `39a94e6`. Build `perf_qwen4_cuda` with the CUDA feature and use the ticket's `scripts/00-run.sh` with the native HF target and DFlash directories. The companion `01-check.py` checks coverage and progress equations independently of the Rust harness. The recorded runner used a 4,096-token context, one slot, FP8 KV, driver 580.178.04 and CUDA 13.0. Sampled generation used temperature 0.6, top-k 20, top-p 0.95, min-p zero and seed 7632647173703958409.

This was a correctness run on a shared Spark. Inkling and a rendering service were still resident during the run. They were stopped afterward while the Qwen4 service stayed live. Timing comparisons across those machine states would confound the effect of the compiler with changes in memory pressure.

## Sources and reproduction

The source checkout is `/home/manuel/code/others/llms/lunatic-local`, branch `research/decoding-compiler`. The experiment record, executable checks and investigation diary are in `ttmp/2026/12/19/DC-001--trace-and-qualify-qwen4-decoding-on-dgx-spark/`.

[[PROJECT REPORT - Compiling the Decoding Round - Correctness and scheduling in lunatic-local]]
