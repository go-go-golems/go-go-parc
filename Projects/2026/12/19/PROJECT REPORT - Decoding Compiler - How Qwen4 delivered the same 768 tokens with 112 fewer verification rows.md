---
title: "The decoding compiler — How Qwen4 delivered the same 768 tokens with 112 fewer verification rows"
aliases:
  - Decoding compiler implementation report
  - Compiling the Decoding Round on DGX Spark
tags: [project, project-report, inference, speculative-decoding, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: 0a3d1c450e08b91b55d6a2aff3cc5617db9912d2
tickets: [DC-001, DC-002, DC-003]
---

# How Qwen4 delivered the same 768 tokens with 112 fewer verification rows

Two controllers ran the same six requests on a DGX Spark. Each controller chose how many candidate tokens the Qwen4 language model should check at once. Both delivered 768 tokens in 202 speculative verification rounds. Every token ID agreed. One controller finished in 5.698 seconds and the other in 5.572 seconds. Measuring delivered tokens per round alone would show no difference.

Each verification round evaluates a batch of inputs to the target model. The size of that batch is the **verification width**. The original controller submitted 1,248 input rows for verification. A controller using the draft model’s confidence submitted 1,136. The reduction in work was concentrated in a single programming task. We can locate it precisely because the experiment records the sequence of verification widths as well as the output tokens and their delivery times.

This report follows the implementation of *Compiling the Decoding Round* from a finite probability model to a running Qwen4 decoder. The central engineering question is how much of decoding a compiler can change while preserving the behavior of the inference engine. The answer depends on which behavior we promise to preserve.

> [!summary]
> The project used Compiler Toolkit (CTK) to generate a Rust controller and instrumented the Qwen4 execution path in `lunatic-local`. The generated controller reproduced the original width choices in the warmed experiment. A different policy using current draft confidence improved aggregate throughput by 2.26% on the measured requests. The improvement is too small and workload-dependent to justify changing the server default. The experiments also identified a way to design a better test of how the decoder should finish a short request.

## 1. Read a round from the model’s point of view

A language model consumes a sequence of token IDs and produces scores for the next token. During **prefill** the model processes the prompt and selects its first output. At this point the application has received a token that the model has yet to consume as an input. In the following round that token is called the **anchor**.

Speculative decoding uses a second model to propose tokens ahead of the current output. Here that draft model is DFlash2. The target model decides which predictions to keep. Suppose it proposes seven tokens after the anchor. The target Qwen4 model can process the anchor and all seven drafts in a single batched forward pass. Each input occupies one row of the computation. This gives the verifier eight target predictions, each conditioned on a different prefix.

| Input row | Last input token | Target prediction | When that prediction can be used |
|---:|---|---|---|
| 0 | Anchor | First output of this round | Immediately |
| 1 | Draft 1 | Second output | Draft 1 matched |
| 2 | Draft 2 | Third output | Drafts 1 and 2 matched |
| 7 | Draft 7 | Eighth output | All seven drafts matched |

In greedy decoding the target chooses the highest-scoring token at each row. In sampled decoding this runner draws a target token using the request’s sampling parameters. At the first mismatch the target prediction corrects the draft. Later predictions were conditioned on a history the request did not take, so the verifier discards them. If the entire draft matched, the last prediction supplies a bonus token. In both cases $m$ consecutive matches yield $p=m+1$ produced tokens. The verification width $w$ bounds this count, $1\le p\le w$.

A wider block can make more progress, but that progress depends on agreement at all preceding positions. The controller must choose the width before seeing the target predictions. A measurement of one round therefore needs both the amount of work requested and how much of its result was useful.

### A complete request in four rows of trace output

The following is a natural greedy run from `DC-002/scripts/compiled.log`. The test did not inject any draft tokens in this request. The prompt occupies 38 positions and the request allows 18 generated tokens. Prefill delivers one, leaving 17 at entry to the first round.

| Position at entry | Output budget left | Recent matches | Width | Matched | Produced | Delivered | Device position after |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 38 | 17 | 3.5000 | 8 | 0 | 1 | 1 | 39 |
| 39 | 16 | 2.4500 | 8 | 7 | 8 | 8 | 47 |
| 47 | 8 | 3.8150 | 8 | 1 | 2 | 2 | 49 |
| 49 | 6 | 2.9705 | 16 | 14 | 15 | 6 | 64 |

At position 38 the first draft fails. The target provides the correction, which becomes the next anchor. At position 39 all seven drafts match and the target adds a bonus. At position 49 the runner finds a repeated sequence in the token history. It can use that history to supply additional candidates for a sixteen-row block. Fourteen proposals match. By then the application has room for only six more outputs.

Three totals describe different parts of this one request.

- The target evaluated $8+8+8+16=40$ verification rows.
- The device advanced by $1+8+2+15=26$ positions.
- The application’s output callback received $1+8+2+6=17$ tokens during verification, exactly the budget remaining after prefill.

Counting the device advance as delivered output would overstate verification yield by $9/17$, or about 53%. The difference arises even with a correct target and a successful request. The application's output limit takes effect after the device has completed the block.

## 2. Decide which equalities the compiler must preserve

The proposal represents a round by a transition kernel $K$. For every entry state, a kernel gives a probability distribution over exit states. Ordinary completion $W$ draws from the target until the transcript is complete. The equation

$$
K\,;W=W
$$

says that executing the round and then finishing normally gives the same distribution of completed transcripts as ordinary decoding. The semicolon in the expression denotes sequential composition. The equation quantifies over valid entry states. A round that satisfies it for an empty prompt may fail after a particular history.

The finite checker in `tools/decoding-compiler/calculus/proof.ts` tests this equation locally. Fix an entry state. Let $R(u)$ be the probability that a round reaches prefix $u$, and let $D(u)$ be the probability that it stops exactly there. The mass that continues is $R(u)-D(u)$. For each possible next token $x$ with target probability $P(x\mid u)$, the checker requires

$$
R(ux) = \bigl(R(u)-D(u)\bigr)P(x\mid u).
$$

For example, if a round reaches a prefix with probability one half, stops there with probability one quarter and the target assigns the next token probability one third, the required mass on that child prefix is one twelfth. Finishing the stopped paths with ordinary sampling restores the remaining one twelfth. Together they supply one sixth, the target share of all the mass that reached the prefix. This check sums over the exit flag. A transformation used inside a larger program has an additional obligation when that program reads the flag.

An implementation can ask for stronger or different observations. The distinction explains why this project uses several kinds of tests.

| Question | Observable | A discrepancy this test can reveal |
|---|---|---|
| Does the rewrite preserve what the next operation sees? | Exact probabilities of histories and match flags | The correct token is emitted with the wrong match flag. |
| Does the compiler reproduce the original decision? | Requested width, actual width and attention mode | A single-precision threshold is rounded differently. |
| Does this device run agree with ordinary generation? | Token IDs under a fixed seed and configuration | The selected token changes after a rejected proposal. |
| Does a later request see a valid prefix? | Checkpoint hit and continuation after replay | Extra speculative state affects the next prompt. |
| Did the alternative help the user? | Delivered tokens, elapsed time and callback intervals | More verified positions fail to produce useful output. |

Equality on a small seeded workload cannot establish distributional equality for every prompt. A proof of probability conservation also permits implementations that consume different random numbers. Such implementations can disagree on a particular seed while preserving the same distribution. For this project the generated width policy is intended to leave the sampled execution reproducible, so the GPU comparisons require exact token IDs.

### Why the match flag belongs in the semantics

Suppose the draft is fixed at token zero and the target is a fair distribution over zero and one. A single target draw produces a matched zero with probability one half and a rejected draft corrected to one with probability one half. In the finite interpreter these outcomes are written `+0` and `-1`. The sign tells the next operation whether it may verify another proposal.

A transformation that swaps the two signs preserves the immediate token distribution. It changes which outcome executes the next operation. The compiler checks the distribution over the complete signed states to catch this error.

The implementation uses a binary vocabulary and histories through four tokens. The two signs give $2(1+2+4+8+16)=62$ states. Rational arithmetic makes equality exact on this domain. The source program constructs a joint law for proposal and output. The compiler specializes a literal point proposal into `fixedDraw`, which samples the target and sets the sign by equality. A stochastic proposal retains separate common and residual probability calculations.

The distinction matters in the real implementation. The separate single-precision sampler had a discrepancy involving `min_p`, a filter that removes tokens with probability too small relative to the most likely token. For a fixed draft, drawing from the same filtered target distribution as ordinary sampling and then testing equality avoids a second implementation of that filter. The CUDA runner has its own target head and acceptance kernel. The compiler checks the example in its finite language and relies on GPU experiments to test the production operation. The sampler fix in [PR #108](https://github.com/lunaroute/lunatic-local/pull/108) was developed separately.

## 3. What the compiler actually emits

The project has two connected compilation tasks. The first checks an operation that verifies a known draft prefix. The second generates the rule that chooses how wide a prefix to verify. The output linked into the Rust engine is a decision function and a plan specifying the requested width, executable width and attention mode. The existing backend supplies the forward pass, acceptance logic and state updates. The finite check runs during code generation. It does not produce CUDA kernels.

```mermaid
flowchart TD
    A["Fixed proposal and continuation program"] --> B["Check semantic types and joint probabilities"]
    B --> C["Lower to finite matrices and compare signed exits"]
    D["Policy decision tree"] --> E["Check ready rows along every branch"]
    E --> F["Enumerate widths including clamped spans"]
    F --> C
    C --> G["Generate Rust and decision vectors"]
    E --> G
    G --> H["Runner applies position and graph constraints"]
    H --> I["Existing Qwen4 DFlash execution"]
    I --> J["Compare IDs, positions, widths and delivery times"]
```

CTK lives in the Git submodule `tools/compiler-toolkit` at version 0.2.0. The compiler imports the TypeScript source directly. Node runs during generation and checking. Cargo consumes the generated Rust in `crates/cuda/src/host/generated.rs`. This arrangement allows the same checkout to build the inference engine without launching a JavaScript runtime during generation of tokens.

### Following one decision through the compiler

The native controller maintains an exponentially weighted average $a$ of matched drafts. After observing $m$ matches, the next value is $0.7a+0.3m$. In the four-round example, the first rejection changes 3.5 to 2.45. Seven matches then change 2.45 to 3.815. These are the second and third entries in the trace.

When wider verification is enabled and $a$ is at least 2.0, the runner looks for a history extension. The policy requests sixteen or twelve rows when the corresponding extension is available. Otherwise it requests four rows when $a<2.15$ and eight when $a\ge 2.15$. Both thresholds come from the native implementation. The controller starts with eight initialized rows. An extension test can establish a larger lower bound on ready rows. A test of recent acceptance tells us nothing about what has been initialized. The compiler rejects a branch requesting sixteen rows on acceptance history alone.

That check cannot establish what actually happened in device memory. The backend must complete the proposal write before exposing the row count. The controller also cannot assume a requested width is a legal launch at every position. In a second recorded request, the attention implementation switches to its long-context indexing mode at position 2,048. The first two calls each reject their first draft. The third has room for only the anchor.

| Position | Ready | Requested | Executed | Launch |
|---:|---:|---:|---:|---|
| 2,045 | 16 | 16 | 3 | Direct, short context |
| 2,046 | 16 | 16 | 2 | Direct, short context |
| 2,047 | 8 | 4 | 1 | Direct, short context |
| 2,048 | 8 | 4 | 4 | Captured graph, long context |

The host function `verify_span` prevents one launch from crossing between attention modes. The runner can replay a previously recorded set of GPU operations, called a CUDA graph, for common widths. It issues the operations directly for the three smaller widths in this trace. The first three calls therefore execute widths absent from the policy's source literals. The compiler checks the smaller spans too. The finite horizon permits observing at most four candidate bits, so the generator checks the 31 binary prefixes of lengths zero through four. A sixteen-row hardware launch still requires independent qualification.

The project first compared the native and generated plans without giving the generated decision control over execution. It then repeated the test with compiled dispatch. There were 111 natural decisions in the archived trace. Another 192 first blocks were deliberately supplied by the harness. All 303 recorded rounds agreed on their common execution fields after excluding timing and the added test marker. The injected cases test execution, while the natural choices test the controller. In sampled mode the runner derives each row’s seed from the request seed and the output index, `sample_seed(seed, emitted + i)`. A change to the batching leaves the random input at a given output index reproducible. The batched arithmetic still has to yield the same token.

## 4. Why a completed round can leave unusable state

The last line of the short greedy trace ends at device position 64. The application received 18 outputs in total. If the last delivered token were retained as the pending anchor, the corresponding input position would be $38+18-1=55$. Moving a position counter from 64 back to 55 would leave recurrent state that had already incorporated the later inputs.

A slot holds the state for one active sequence. The single-slot CUDA backend executes target evaluation, acceptance, recurrent updates, draft state updates and preparation of the next proposal together. The result is available before the host starts calling the output sink. The supported reuse path goes through a saved prompt checkpoint or a reset. A caller cannot infer from the number of delivered tokens that the live device buffers hold the corresponding shorter state.

To test this distinction, the qualification harness computes an ordinary continuation, uses its IDs to supply known matching drafts and deliberately changes one position to force rejection. After a correction it consumes a further prediction. In a separate set of cases it stops delivery at every positive position of a fully matched block. The harness then repeats the prompt through the real checkpoint path and compares IDs.

Of the 192 forced cases in the first study, 88 produced more outputs than the callback received. The largest difference was fifteen. An appended request with a 2,045-token starting prompt reused 1,536 positions, the last complete boundary at a chunk size of 512. It agreed with a clean replay. That evidence supports the checkpoint protocol. Direct continuation from a partially delivered live block would be a new capability with a different state requirement.

## 5. Estimate the benefit of four more rows

The original rule uses recent agreement as an estimate for the next proposal. The draft model can supply more specific information. Consider a choice between widths four and eight for a block with no history extension. Width four can produce at most four tokens, even if the first three drafts are all correct. An eight-row verification produces a fifth token if the first **four** proposals agree. Producing a sixth requires the first five to agree, and so on.

Let $M$ count consecutive matches among the seven proposed tokens. At a fixed entry state, with the same target draws, the extra production available from width eight is

$$
(1+M)-\min(4,1+M)=\sum_{i=4}^{7}\mathbf{1}[M\ge i].
$$

Taking expectations turns each indicator into a probability. If $p_j$ were the conditional probability of matching proposal $j$ given agreement on every earlier proposal, the chain rule would give

$$
S=\sum_{i=4}^{7}\Pr(M\ge i)
 =\sum_{i=4}^{7}\prod_{j=1}^{i}p_j.
$$

The identity is exact. The estimate used by the controller is approximate. For the sixteen shortlisted tokens at position $j$, let $s_k$ denote the rescored draft logits and $s_*$ their maximum. The CUDA kernel writes the winning token’s probability within this shortlist, $1/\sum_k\exp(s_k-s_*)$. The controller substitutes this value for $p_j$. The target can assign very different probabilities. The score also omits output limits, early stops and changes in the starting states of subsequent rounds.

For example, seven draft confidences of 0.8 give $0.8^4+0.8^5+0.8^6+0.8^7=1.2091392$. Seven values of 0.9 give approximately 2.26. The fitted threshold of 1.6287 selects four rows for the first block and eight for the second. The policy still takes longer history extensions when available.

The threshold comes from 5,294 recorded decisions in the earlier GB10-041 experiment. Its evaluation kept each starting position fixed and used measured costs for widths four and eight. The estimated improvements on two other sets were 3.90% and 3.93%. In live decoding a different choice can change the next anchor and every subsequent proposal. The historical calculation also excludes the cost of producing the features. These are reasons to run the full request.

### Getting the estimate to the controller

`Qwen4DFlash2::propose_block8_async` can write seven single-precision values to a mapped buffer, a region the GPU writes and the CPU can read. The first proposal fills it during setup. Thereafter the preceding round prepares the next proposal and its confidence together. The host inspects both after the existing synchronization.

A captured CUDA graph retains its operation arguments. Capturing a proposal with an absent confidence pointer and replaying it for a policy that expects seven fresh values would invalidate the measurement. `run_df2_round` therefore includes the presence of the confidence output in the graph key alongside width, attention mode and target head. The runner keeps the allocation stable across requests.

### Does expert selection explain the cost?

Qwen4 uses a mixture of experts. A router selects a subset of feed-forward networks for each input row. The amount of work can depend on how many distinct experts the batch activates and how their inputs divide into groups. For an expert with $n_e$ assigned rows, the implementation packs work into groups of eight.

| Cost estimate | Count at one layer |
|---|---|
| Distinct experts used | $\sum_e \mathbf{1}[n_e>0]$ |
| Groups of rows dispatched | $\sum_e \lceil n_e/8\rceil$ |

For up to eight input rows the counts agree because a row can be assigned to a given expert at most once. They diverge on wider blocks when an expert receives a ninth row.

The scheduler has to act before target routing. The experiment uses repeated input token IDs as an observable predictor of repeated expert selection. The fitting script reads 566 blocks from GB10-028, averages the counts over 40 layers and subtracts the means at each width before fitting the effect of repetition. Pooling across widths lets the two estimates differ. Both historical studies come from the Tulip fork’s `rtx-pro-6000` branch at `46f3d82`.

Let $r$ count entries in the last four rows whose ID occurred earlier in the block. The adjusted score is $S/[1+\beta(r-0.36715)]$. Centering on the measured mean preserves the confidence rule at average repetition. The normalized slopes were approximately $-0.1462$ for distinct experts and $-0.1388$ for groups. More repetition therefore makes eight rows more attractive. This is a prediction of relative work. Only the live run can tell us how much elapsed time it saves.

## 6. Measure service time and account for the difference

An early run reported a 17.49% improvement from compiling the original controller. Its first prose request took 53 rounds under native control and 51 with generated control. With the order reversed, both took 51. The output IDs matched in all 70 trials. The unequal schedules disqualify the timing comparison because the experiment intended to isolate the cost of two implementations of the same rule.

The runner resets prompt checkpoints and attention buffers between requests. DFlash retains a changing shortlist of tokens used for draft prediction. The pilot warmed up on a separate prompt. Shortlist contents, graph capture and run order could all affect the result. The logs cannot assign the discrepancy to one cause.

The revised experiment warmed every policy on each of three prompts before measuring in forward and reverse order. It also required the native and generated width sequences to agree across both orders. All 90 requests matched the ordinary output for their prompt. The 30 warmups are excluded from timing. Each policy has six measured requests of 128 tokens, one pair for each prompt.

The run used a single slot on one GB10 DGX Spark, Qwen4 and DFlash2, an FP8 key/value cache, a 4,096-token context and prefill chunks of 512. Sampling used temperature 0.6, top-k 20, top-p 0.95, min-p zero and seed `7632647173703958409`. Time starts after reset and includes prefill, feature computation, verification and callback handling. Model loading and writing the trace are outside the interval.

### Aggregate measurements

Throughput is total delivered tokens divided by total elapsed seconds. The last column is the 95th percentile of the intervals between consecutive callbacks within a request. It excludes waiting for the first token. A fixed cap selects the largest supported width that fits both the cap and the available proposal.

| Policy | Tokens/s | Change from native | Callback gap p95 (ms) |
|---|---:|---:|---:|
| Ordinary target only | 57.948 | −57.00% | 17.246 |
| Native | 134.775 | — | 28.537 |
| Generated native rule | 134.495 | −0.21% | 28.514 |
| Cap at 4 | 114.474 | −15.06% | 25.294 |
| Cap at 8 | 125.563 | −6.84% | 29.463 |
| Cap at 12 | 128.708 | −4.50% | 29.453 |
| Cap at 16 | 131.762 | −2.24% | 29.394 |
| Draft confidence | 137.827 | +2.26% | 26.176 |
| Confidence adjusted by distinct experts | 137.758 | +2.21% | 27.338 |
| Confidence adjusted by groups | 137.775 | +2.23% | 27.286 |

Ordinary decoding has the lowest p95 gap even though it takes over twice as long to finish. Speculation delivers several callbacks rapidly after a longer wait for verification. An application concerned with the continuity of streaming should examine both measurements.

The two expert policies chose the same sequence of widths as each other on every measured request. Relative to confidence alone, each added eight input rows on code and removed eight on prose. Their nearly equal throughput offers no reason to prefer either adjustment here. Host control averaged 73 nanoseconds per round for native, 70 for generated and 110 for confidence, including proposal inspection. Multiplying that difference of 37 nanoseconds by 202 gives about 7.5 microseconds. Computing the confidence values on the GPU is accounted for in the request time separately from this host measurement.

### Where the 112 rows went

The following decomposition uses the individual width arrays from `dc3-warm.log`. Each row combines the forward and reverse measurement for one prompt. Positive time saved means the confidence policy finished sooner.

| Prompt | Rounds under each policy | Native rows | Confidence rows | Time saved (ms) | Throughput change |
|---|---:|---:|---:|---:|---:|
| Python priority queue | 82 | 480 | 376 | 128.684 | +6.04% |
| Consecutive shipment records | 18 | 288 | 288 | −10.926 | −1.30% |
| Daylight and twilight | 102 | 480 | 472 | 8.424 | +0.32% |
| **All six requests** | **202** | **1,248** | **1,136** | **126.180** | **+2.26%** |

For code the native schedule contained 44 calls at width four and 38 at eight. Confidence used 70 at four and 12 at eight. The difference in their totals is

$$
(44\cdot4 + 38\cdot8) - (70\cdot4 + 12\cdot8) = 104.
$$

Code accounts for 104 of the 112 saved rows. Both policies used eighteen sixteen-row calls on the repetitive records. Prose saved another eight rows despite introducing two sixteen-row calls. The comparison uses sums across each request. Equal round counts do not imply that every corresponding round began at the same anchor.

Each request got its first token during prefill. Thus both controllers delivered $(768-6)/202\approx3.77$ subsequent tokens per round. Total time to first token increased from 374.364 to 376.158 milliseconds across the six requests. Time after the first callback fell from 5,324.006 to 5,196.032 milliseconds. The measured advantage comes from the part of the request where the width controller operates.

The 8.97% reduction in verification rows translated to a 2.26% throughput improvement. A round also executes proposal preparation, acceptance and state maintenance. Their costs need not decrease in proportion to width. Moreover, the records prompt shows timing variation under an unchanged width sequence. Three prompts, two orders and one seed give a useful accounting of these runs and little information about the distribution of gains on new workloads.

## 7. Should the last round be shorter?

Return to the greedy request at position 49. Six output slots remain. Asking for sixteen rows creates ten target inputs whose predictions cannot reach the application. Of the fifteen outputs actually produced, nine went undelivered. In the sampled version the same position also had six slots left and a width of sixteen, yet a mismatch ended the round after three outputs. Both rounds have the same opportunity to reduce target work and different amounts of unused output.

The remaining token budget is known at dispatch time. The position of a future mismatch or stop token is unknown. A simple candidate rule is therefore to cap the executable width at the remaining budget $b$ after enforcing the attention boundary.

$$
w_{\mathrm{cap}}=\min(w,b).
$$

I applied this rule offline to the four unforced 18-token baseline requests in `compiled.log`, keeping their original starting positions fixed. Across 23 rounds the sum of widths fell from 140 to 103. Only five launches changed.

| Recorded width | Capped width | Calls | Rows removed |
|---:|---:|---:|---:|
| 16 | 6 | 2 | 20 |
| 8 | 2 | 2 | 12 |
| 8 | 3 | 1 | 5 |

Every affected call used a captured graph. The runner currently replays graphs for widths 4, 8, 12 and 16. Each proposed replacement would require direct dispatch. This distinction explains why counting saved rows alone is insufficient for selecting the next policy. Saving 37 rows could still increase latency if dispatching the smaller blocks costs more than the computation eliminated.

A useful next measurement would pair the two policies on these exact requests. For each affected position, record time through the last callback, check token IDs and replay the appended prompt. Compare direct dispatch against the existing graph before investing in graph capture for more sizes. The offline calculation establishes the work available to remove. It gives no timing or numerical parity result for the changed launches.

## 8. Reproduce the analysis

The project checkout is `/home/manuel/code/others/llms/lunatic-local` on `research/decoding-compiler` at `0a3d1c4`. The following checks read the existing GPU traces. They require an initialized `tools/compiler-toolkit` submodule at `77ed3c7`, Node 22.18 or newer and Python 3. Run them at the repository root.

```sh
node tools/decoding-compiler/calculus/test.ts
node tools/decoding-compiler/compile.mjs --check --replay \
  ttmp/2026/12/19/DC-001*/scripts/dc1-qual.log
python3 ttmp/2026/12/19/DC-002*/scripts/01-compare.py \
  ttmp/2026/12/19/DC-001*/scripts/dc1-qual.log \
  ttmp/2026/12/19/DC-002*/scripts/observe.log \
  ttmp/2026/12/19/DC-002*/scripts/compiled.log
python3 ttmp/2026/12/19/DC-003*/scripts/02-report.py \
  ttmp/2026/12/19/DC-003*/scripts/dc3-warm.log
```

The finite suite reports 15 passing tests. The compiler regenerates 363 decision vectors in memory, checks them against the saved file and reproduces 111 native choices. Each comparison reports 196 cases containing 303 rounds. The final command validates the order of each group, token equality and timing records before calculating rates.

The following Python program recovers the two main work counts directly. The first pair of lines should read `native 768 202 1248` and `confidence 768 202 1136`. The last two lines give the short-request totals and the five changed widths with their original graph flags.

```python
import json
from pathlib import Path

root = Path("ttmp/2026/12/19")

def records(pattern, prefix):
    path, = root.glob(pattern)
    for line in path.read_text().splitlines():
        if line.startswith(prefix):
            yield json.loads(line[len(prefix):])

trials = list(records("DC-003*/scripts/dc3-warm.log", "TRIAL "))
for arm in ("native", "confidence"):
    runs = [t for t in trials if t["arm"] == arm and not t["warm"]]
    widths = [w for t in runs for w in t["widths"]]
    print(arm, sum(t["delivered"] for t in runs), len(widths), sum(widths))

rows = [r for t in records("DC-002*/scripts/compiled.log", "TRACE ")
        if t.get("baseline") for r in t["rounds"]]
caps = [min(r["width"], r["remaining"]) for r in rows]
print(len(rows), sum(r["width"] for r in rows), sum(caps))
print([(r["width"], w, r["graph"]) for r, w in zip(rows, caps)
       if r["width"] > w])
```

For a new device run, `tools/decoding-compiler/README.md` gives the release build and invocation of `perf_qwen4_cuda --study-policies`. The prompts and timing boundary are in `crates/cli/src/bin/perf_qwen4_cuda/rounds.rs`. Follow `DflashRound::adaptive` in `crates/cuda/src/host.rs` to the launch in `crates/cuda/src/qwen4_runner.rs` and the acceptance kernel `q4_df2_accept_advance` in `crates/cuda/cu/qwen4_dflash2.cu`.

## What the project established

The compiler can check the behavior of a finite verification program, reject a request for uninitialized rows and emit a controller that reproduces the existing decisions on the recorded inputs. The GPU tests cover additional obligations, particularly what a later request sees after partial delivery. Keeping those claims separate makes it possible to change the controller and still know what must be measured again.

The native controller remains the server default. The apparent benefit of confidence depends almost entirely on one programming prompt. Even there a simple cap of eight achieved 121.56 tokens/s against 120.07 for confidence, while that same cap lost 28.73% against native on the shipment records. A useful controller has to predict when an extra row is worth evaluating. This experiment found a signal in the current draft, measured the cost of using it and localized nearly all the observed benefit to one prompt.

## Further reading in this vault

- [[PROJECT REPORT - Compiling the Decoding Round - Correctness and scheduling in lunatic-local|The original proposal]] develops the continuation equation and the proposed scheduling experiments.
- [[PROJECT REPORT - DC-001 - How Qwen4 resumes after a speculative stop|The execution study]] describes the forced stops and checkpoint replays.
- [[PROJECT REPORT - DC-002 - Compiling a checked DFlash decision into Rust|The compiler study]] follows the checked program through Rust generation.
- [[PROJECT REPORT - DC-003 - What draft confidence and expert routing buy on DGX Spark|The scheduling study]] documents the historical fit, pilot discrepancy and warmed trials.
