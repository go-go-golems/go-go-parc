---
title: "Choosing verification width from confidence and expert history"
aliases: ["Programmable inference DC-011"]
tags: [project, project-report, inference, speculative-decoding, benchmarks, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-011
---

# Choosing verification width from confidence and expert history

On the first round of question 84, Qwen4 produced two tokens in 24.025 milliseconds when it checked four input positions. Checking eight took 28.222 milliseconds and produced the same two tokens. On both runs, the second proposed successor disagreed with the target. All the work beyond that disagreement could affect the cost of the round, but it could contribute nothing to the answer.

A useful scheduling program must decide how many positions to check **before** it observes this disagreement. DC-011 asks how well a program can do with the draft model's scores and the history of earlier rounds, then measures the additional value of knowing which parts of the target model executed.

> [!summary]
> In 364 measured requests on one DGX Spark, the best fitted rule delivered 115.58 HTTP completion tokens/s against 110.87 for native DFlash2. The estimated gain was 4.25% with a paired 95% interval from 0.95% to 8.17%. Adding counts of previously selected experts reduced throughput by 1.52% relative to that rule. The study retained the native default.

## Comparing the work and the yield of a round

After processing a prompt, the target model selects the first output. That token becomes the **anchor**, the first input to the next model evaluation. DFlash2, a smaller draft model, proposes seven successors. The target can evaluate a prefix of this block in a single pass. The number of input rows sent to the target is the **verification width**.

A width of four uses the anchor and three guesses. If all three agree with the target, the prediction from the last row supplies a fourth output. A width of eight can yield up to eight outputs. At the first disagreement, the target prediction replaces the incorrect guess and ends the round. A stop token or the requested output limit can reduce the visible count further.

Let Y be the number of useful tokens and T the time spent in a round. A program that always maximizes Y can waste time verifying an expensive suffix whose expected contribution is small. The service ultimately measures the ratio of total useful outputs to total elapsed time. Even the arithmetic mean of the individual round rates answers a different question because it gives a short round as much influence as a long one.

The relevant control in `crates/cuda/src/host.rs` is `DflashRound::choose`. The built-in rule takes an available history extension of sixteen or twelve rows first. For an ordinary eight-row block, it requests four if its exponentially weighted mean of previous matches falls below 2.15 and eight otherwise. The update after each resolved round is

$$
a_{t+1} = 0.7 a_t + 0.3 m_t,
$$

where $m_t$ counts consecutive matches. The new target prediction that ends the round contributes one output but zero additional matches. The numerical constants describe the existing implementation, which serves as the reference throughout this comparison.

Three width fields matter when reconstructing a decision. Available width describes the current input, requested width records the selection and effective width is the number of rows actually dispatched. A requested width can be clipped at the model's indexer boundary. An arm labeled “cap sixteen” can spend much of its time running eight rows simply because only eight are available.

## What can the drafter tell us about the next four rows?

Suppose $p_i$ is the draft confidence for successor i. The confidence rule uses the running product $s_i = \prod_{j=1}^{i} p_j$ as a score for agreement through position i. A width-four round can already return four tokens. To get a fifth token the first four guesses must agree. A sixth requires agreement through the fifth guess, and so on. The corresponding score for the extra outputs from width eight is

$$
C = s_4 + s_5 + s_6 + s_7.
$$

If all seven confidences are 0.9, C is about 2.2563. The interpretation as an expected output count would require the confidence values to estimate the relevant conditional probabilities of target agreement. The implementation uses the expression as a predictor. A highly confident draft model can still disagree with the target.

A second rule uses the smallest confidence among proposals one through four. The experiment fits its cutoff on tuning questions by trying the observed minima and the endpoints of the probability range. The selected cutoff was about 0.52980. Question 84 had a minimum of 0.41347, so this rule requested four.

By the time `select_verify_width` reads that value, DFlash2 has computed the whole block. Choosing four can reduce target verification. A sequential draft model could also stop proposing further tokens, which changes the amount of draft computation. The minimum-confidence experiment tests a block adaptation of dynamic lookahead. It cannot measure savings from early termination of sequential drafting.

## Measuring expert work at the right time

A mixture-of-experts layer assigns each input row to a subset of its feed-forward networks. The Qwen4 path under study selects eight distinct experts per row in each routed layer. If $n_e$ rows choose expert e in a particular layer and launch, the assignment count for W rows is $8W$. Two other quantities vary even when W stays fixed.

- The distinct count D is the number of experts with at least one assigned row.
- The group count G is the sum of $\lceil n_e/8 \rceil$ over experts. It describes packing into groups of at most eight rows.

For the first eight rows of one launch an expert can receive at most eight assignments, so D and G coincide. With sixteen rows they can differ. Aggregating assignments over a request before applying the ceiling would erase launch boundaries and undercount groups.

For the width-eight run on question 84, the first four rows touched 799 distinct layer–expert pairs. All eight touched 1,090. The extra four rows thus added 291 pairs. An expert numbered 5 in one layer and an expert numbered 5 in another represent different weights and count separately.

The measurement comes from `q4_route_count` in `crates/cuda/cu/inkling2_moe_sm120.cu`. With launch diagnostics enabled, each layer writes six 32-bit words containing prefix counts, full-width counts, assignments and consistency flags. The runner retains the mapped storage across graph replays. After the existing completion wait, `launch_footprint` reads the records, checks the assignment count against the actual width, and can publish individual `expert_layer` observations or the aggregate `expert_launch` event.

```mermaid
flowchart TD
    A["Ready draft block and earlier history"] --> B["Choose a legal width"]
    B --> C["Run target and count expert assignments"]
    C --> D["Resolve matches and observe elapsed time"]
    D --> E["Save the completed launch summary"]
    E --> F["Next width decision"]
    C --> G["Compare four and eight row prefixes offline"]
    D --> G
    G --> H["Fit coefficients on tuning questions"]
```

The event produced at the end of a launch can inform the **next** launch. Its four-to-eight increment is unavailable when selecting the current width. The experiment consequently distinguishes the previous footprint, which a running program can read, from a future footprint used only for retrospective analysis. An older score named `groups` estimates work from repeated token IDs in the candidate block. That score has a different information source from the measured routing counts.

## Pairing two observations of the same prefix

The data come from a pinned 480-question Spec-Bench file. There are 13 raw categories, eight of them MT-Bench subcategories. The first question in each category was already exposed during the pilot. The experiment sorted remaining question IDs within each category by the digest of the decimal ID, assigning one to tuning and one to held-out evaluation. Only the first turn was used. The resulting 39 first-turn texts are distinct.

The diagnostic phase measures both width caps on the 26 tuning and evaluation questions, yielding 52 requests after priming. A width-four trajectory can reach a position after a different number of rounds from a width-eight trajectory. Pairing by round number would compare unrelated model inputs. The reducer joins by question and logical position, checks delivered IDs through the anchor and requires the same ordinary eight-row menu and actual widths four and eight.

The two histories can have different preceding widths and moving averages. Both observed feature vectors share one pair of outcomes. On the held-out questions, 233 positions coincided, 13 had a different shape and 220 passed the pairing checks. The resulting 440 feature vectors represent 220 paired outcomes. Even identical delivered prefixes do not establish bitwise equality of hidden state. The physical handoff tests in DC-013 make that limitation concrete.

## Fitting a program that the engine can run

For each pair, the estimator records two differences, $\Delta Y = Y_8 - Y_4$ and $\Delta T = T_8 - T_4$. A stop callback may consume a target prediction without sending a token. The estimator limits the output count to the delivered suffix still present in the request. Time comes from the recorded round duration in microseconds.

The design guide proposes comparing the rates predicted separately for each width at a particular state. The implementation uses a simpler conversion. It computes one reference rate $r$ from the sum of four-row outputs divided by the sum of their times over the tuning views. That rate was approximately 0.00009549 tokens per microsecond, or 95.49 tokens/s. It fits two least-squares regressions on the same input features, then uses a single score

$$
S(x) = \widehat{\Delta Y}(x) - r\,\widehat{\Delta T}(x).
$$

At that rate, an extra 4 ms would have to produce about 0.382 additional tokens on average to justify the expense. Positive S selects eight rows. A zero or negative score selects four. A common reference rate permits the compiler to combine the two sets of coefficients into a single linear expression. It also assumes that the opportunity cost of an extra microsecond is constant across prefixes.

For question 84 the fitted rule without routing information saw a confidence score of 0.37764, an initial match average of 3.5, position 62 and no preceding launch. The fitted increments were −0.103 outputs and +4,730 microseconds. The resulting score was about −0.555. A linear fit can predict a negative increment even though extending an otherwise identical greedy block would preserve the shorter prefix. Here the observed increment was exactly zero tokens, and the additional time was 4,197 microseconds. Both comparisons favored four rows. One correct decision says little about the rate over a full conversation.

The essential program generated by `scripts/estimate.py` has the following form. The sketch omits the fitted numeric coefficients and the verified bytecode representation.

```text
previous_width = 0 at request start

on round_end(round):
    previous_width = min(round.width, 8)

on select_verify_width(input):
    if 16 is available: choose 16
    if 12 is available: choose 12
    score = intercept + weighted_sum(
        input.confidence, input.ema, input.position, previous_width)
    if score > 0: choose 8
    choose 4
```

Remembering the previous width in request-local state avoids enabling device-side expert counting for the baseline. The second fit adds the preceding distinct count. A third fit shuffles that count during training within groups having the same previous width and 512-position context range. At run time this third program still acquires the actual previous count. This preserves the collection cost while weakening the learned relation to the training outcome.

## How the pilot produced a misleading 10% gain

An early comparison rotated the starting policy and reversed the order on the second pass. The native controller nevertheless obtained a full prompt-cache hit on only 13 of 26 calls. The loaded implementation obtained 26. Switching the proposer altered which prompt checkpoints could be reused. The apparent 10.29% advantage disappeared when each measurement immediately followed an identical request using the same policy.

The final experiment applies this preparation to every arm. It also replaces the measured attachments between prime and measurement so their counters begin empty. The benchmark verifies actual invocation counts, queue loss, policy identity and the number of prompt tokens reused. A digest proves which artifact was installed. Invocation counts establish whether the relevant code executed.

The 14 configurations each ran on all 13 held-out questions in two orders. All 364 measured calls reported full prompt hits. Each arm delivered 1,554 tokens, with four early stops and 22 length-limited responses. The token sequences, message digests, counts and finish reasons agreed with ordinary decoding in every comparison.

## Reading the service measurements

The run used one Qwen4 slot, greedy selection, a 64-token limit, disabled reasoning, a 4,096-token context and a prefill chunk of 512 on a GB10. Each HTTP rate divides total completion tokens by total elapsed streaming request time. Decode rate excludes the first send of each request and divides the remaining token count by the intervals from first to last server send. The p95 column measures the 95th percentile of consecutive send intervals within requests.

| Configuration | HTTP tokens/s | Decode tokens/s | Send p95 ms |
| --- | ---: | ---: | ---: |
| Ordinary | 60.62 | 60.08 | 17.86 |
| Native DFlash2 | 110.87 | 110.64 | 28.91 |
| Generated plan through selector | 111.22 | 110.94 | 28.86 |
| Loaded equivalent | 111.21 | 110.87 | 28.85 |
| Loaded with events | 111.22 | 110.87 | 28.84 |
| Cap four | 106.12 | 105.73 | 24.45 |
| Cap eight | 108.16 | 107.91 | 28.91 |
| Cap twelve | 108.25 | 108.08 | 29.29 |
| Cap sixteen | 108.03 | 107.78 | 29.20 |
| Accumulated confidence | 113.17 | 112.97 | 28.11 |
| Minimum confidence | 114.28 | 114.23 | 28.50 |
| Fitted without expert counts | 115.58 | 115.53 | 28.41 |
| Fitted with previous count | 113.83 | 113.63 | 29.06 |
| Fitted with shuffled counts | 113.51 | 113.37 | 29.02 |

The native, generated, loaded and event-emitting implementations selected identical ordered widths in 536 rounds per arm. The loaded equivalent spent approximately 80 ns per round in the interpreter. Emitting an event increased that figure to 302 ns. The corresponding whole-request time differences against native were −0.30% and −0.32%, with upper 95% interval endpoints of +0.12% and +0.59%. The data support a low dispatch cost under the shared measurement protocol. All arms had an active recorder.

The interval calculation draws 13 question families with replacement and applies the same multiplicities to both orders and every configuration. It recomputes the pooled rates and their ratio after each draw. The 3,900 replicates follow from choosing the simulation standard deviation of a 2.5% tail frequency to be at most one tenth of that frequency. Additional resampling reduces simulation noise. It cannot increase the number of independent questions.

![Paired throughput gains against native DFlash2 and against the fitted selector without routing data](_assets/dc-011-throughput.png)

The optimization criterion E2 calls for an equivalent-policy time overhead below 1% and an adaptive gain of at least 5% over native, with the corresponding interval bounds clearing those targets. The best measured gain of 4.25% has a lower endpoint of 0.95%. Its pooled callback p95 improved 1.71%, but the writing question's p95 rose 8.90%, exceeding the proposed 5% per-workload limit. One writing question cannot characterize the broader writing workload.

E3 asks for another 3% over the matched fitted controller without expert information. The previous-count program changed six of the 26 width schedules and lost 1.52% throughput, with an interval from −1.90% to −1.16%. Shuffled training lost 1.80%. These comparisons include feature acquisition and the resulting change in work. They cannot apportion the loss between the counting kernel and the decisions.

## Two checks on the interpretation

First, allow a retrospective predictor to see the true incremental footprint of the pending extension. It reached 106.59 tokens/s on the recorded paired rounds, compared with 105.77 without expert information. That is a gain of roughly 0.78%. The predictor changed 32 of 440 choices. This calculation reuses fixed recorded histories, whereas a changed decision in a running model alters the starting state of subsequent rounds. The result estimates the usefulness of one fitted predictor under replay. It supplies no general upper bound on routing-aware policies.

Second, remove expert dispatch altogether. The dense Qwen3.5-4B control used the two endpoints of its supported verification range, two and four rows. Each trial reused a serially generated greedy input after resetting and prefilling the same prompt. All 104 verification results agreed with the reference. Four rows took longer in all 26 timed pairs, with a median paired increase of 1.262 ms. Width alone affects cost. Differences in architecture, width and input construction prevent using this number as a correction to the Qwen4 timings.

The cold-prefix Qwen4 panel provides a separate check on the engine itself. All 90 outputs matched ordinary generation. With the first callback excluded, the native and compiled rates were 140.36 and 140.03 tokens/s on three built-in prompts. The higher rates relative to the HTTP panel involve different text and timing boundaries. Pooling the panels would obscure the comparison.

## What the evidence supports

The native controller remains the default. The experiment establishes that the loaded program can reproduce native decisions at low measured cost and that a different program can produce a measurable gain on these warm requests. It leaves the general state-equivalence condition unresolved. There was one in-flight request at a time, one tested device and one held-out question per category. Concurrent service latency, independent hardware replication and a sequential proposer all require separate measurements.

The checkout is `/home/manuel/code/others/llms/lunatic-local` at `d5e4754`. The measured engine was built from `65568f6`. The frozen artifacts are in `9bba9a3`, the full held-out comparison in `e36bdbd` and the supplementary controls in `478f810`. The subsequent feature-flag correction in `0175caa` ensures that a selector reading only the minimum probability also reports score acquisition to observers.

From the repository root, Python with NumPy can reproduce the archived estimates without loading a model.

```sh
cd ttmp/2026/12/19/DC-011--evaluating-adaptive-speculation-and-expert-cost/scripts
python3 -B test_paired.py
python3 -B paired.py report . | diff -u report.json -
python3 05-controls.py | diff -u controls.txt -
```

Read `03-protocol.md` beside `schedule.json`, `probe-manifest.json` and `evaluate-manifest.json` for the input revision, hashes and run order. `probes.jsonl` supplies the worked example. `fit.json` contains the regression and policy coefficients. `evaluations.jsonl` and `report.json` supply the service results and the plotted intervals. The ticket's design guide and `reference/01-diary.md` document the original design and the cache imbalance that changed the experiment.

## Related reports

[[PROJECT REPORT - DC-008 - Measuring and changing Qwen4 expert selection on the GPU|The expert-routing measurements]] explain how Qwen4 counts assignments in packed inputs. [[PROJECT REPORT - DC-009 - Sharing request state across inference hooks|The stateful program model]] provides the preceding-width feature. [[PROJECT REPORT - DC-012 - Replaying inference decisions from a live Qwen4 server|The replay study]] shows how to check the decision sequence, and [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round|the continuation tests]] document why matching delivered tokens alone cannot qualify every execution shape.
