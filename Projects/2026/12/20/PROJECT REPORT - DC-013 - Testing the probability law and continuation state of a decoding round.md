---
title: "Testing the probability law and continuation state of a decoding round"
aliases: ["Programmable inference DC-013"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-013
---

# Testing the probability law and continuation state of a decoding round

The Qwen4 runner had processed 44 inputs. Its next input was token 17169. Starting from that point, two executions generated exactly the same four tokens. On the fifth, one selected 8160 and the other selected 71093. Both used greedy decoding. Neither drew a random number.

One execution kept the live state of a speculative decoding round. The other rebuilt it by processing the same token history from the beginning. Both constructions satisfied the bookkeeping checks for position and token history. The difference appeared only when the model continued to generate.

DC-013 tests two requirements for a programmable inference engine. A new decoding algorithm must preserve the intended probabilities of the output sequences. An implementation that switches algorithms during generation must also leave the next algorithm a state from which it can continue correctly. The first requirement admits an exact test in a small model. The second requires an experiment on the actual runner.

> [!summary]
> Three verification algorithms preserved the output law of a four-token model from every entry state. On the DGX Spark, all 182 live single-slot continuations matched eight further tokens of ordinary decoding. Only 110 also matched both ways of rebuilding the state. A separate two-slot experiment found reproducible disagreements between ordinary and speculative decoding on both requests.

## Define the output law before changing the algorithm

A **target model** assigns probabilities to the next token given the history $h$ of tokens already generated. Ordinary decoding draws one token from this distribution, appends it to $h$ and repeats. A speculative decoder first obtains candidate tokens from a draft model. It can evaluate the target on several candidate prefixes together and then decide how many tokens to commit. Call one such transition a **round**.

Different rounds can commit different numbers of tokens even when they generate the same distribution of completed sequences. To compare them, we need a common endpoint. The model in `tools/decoding-compiler/calculus/model.ts` stops after four binary tokens. Its probability of drawing a one is

$$
P(1\mid h)=
\begin{cases}
1/2 & h \text{ is empty},\\
3/4 & h \text{ ends in }1,\\
1/3 & h \text{ ends in }0.
\end{cases}
$$

The probability of zero is the complement. For example, ordinary decoding produces `1011` with probability $(1/2)(1/4)(1/3)(3/4)=1/32$.

The internal state $s$ contains a history and a flag indicating whether a candidate matched. A controller can consult this flag when choosing a round. The reader of a completed sequence sees only the history. There are $2(1+2+4+8+16)=62$ possible entries, counting both flag values at every length.

Write $W(s,z)$ for the probability that ordinary decoding from $s$ finishes with sequence $z$. Write $K(s,t)$ for the probability that one proposed round ends in state $t$ when started from $s$. Running that round and completing the sequence with ordinary decoding must give

$$
\sum_t K(s,t)W(t,z)=W(s,z)
$$

for every entry $s$ and every completed sequence $z$. Checking both input flags separately prevents an error on one branch from disappearing in an average over the two branches. This equation concerns the distribution of completed sequences. A driver that repeats the round also needs a progress condition. A round that simply returns its input satisfies the equation and could run forever.

## Check the probability of every prefix

The ticket script evaluates the equation directly using exact arithmetic from `calculus/rational.ts`. A second check, `flow` in `calculus/proof.ts`, locates a failure at a particular prefix. For a fixed entry, let $R(u)$ be the probability that a round's exit history begins with $u$. Let $S(u)$ be the probability that this history ends exactly at $u$. Both quantities sum over the exit flag.

Of the mass that reaches $u$, only $R(u)-S(u)$ continues inside the round. The mass reaching each next token $x$ must therefore be

$$
R(ux)=(R(u)-S(u))P(x\mid u).
$$

For a concrete failure, take a fair draft bit $X$ at the root. The target is also fair. We have two valid ways to produce the first output. We can return $X$ itself or draw a new fair bit. Now let a controller inspect $X$, keep it when it equals one and draw again when it equals zero. The probability of one becomes

$$
P(X=1)+P(X=0)\cdot \tfrac12
=\tfrac12+\tfrac14=\tfrac34.
$$

The checker rejects the root transition. The mass reaching `0` has dropped to $1/4$. All the proposed outputs are legal tokens. The bias comes from the information available at the time of selection. The test also exercises a controller that chooses a verified algorithm using the entry flag, before seeing the new draft. That controller passes from each entry.

## Measure the progress of three valid rounds

The positive experiment uses a fair independent draft at each of three positions. It reserves room for an extra target token. A **coupling** specifies a joint probability for draft token $X$ and target token $Y$ such that each separately has the required distribution. A token verifier commits $Y$ and continues on equality. If the first mismatch occurs at the second candidate, the round commits two outputs. Three matches allow one further target draw, giving four.

**Independent draws.** Draw $Y$ from the target independently of $X$. A fair candidate matches with probability one half at every prefix, whatever the target probabilities are. The expected number of outputs is the sum of the probabilities of reaching each output position, $1+1/2+1/4+1/8=15/8$.

**Maximal coupling.** For each token $x$, assign $\min(P(x),Q(x))$ probability to the pair $(x,x)$, where $Q$ is the draft distribution. Pair the remaining mass to preserve the marginals. After a one, the common mass is $1/2$ on one and $1/4$ on zero. The remaining $1/4$ pairs draft zero with target one. The match probability at that prefix rises to $3/4$. The ticket script uses this construction to study the speculative sampling rule of Leviathan, Kalman and Matias.

**Block verification.** The implementation of Sun and colleagues' Algorithm 2 in `blockVerify` assigns probabilities to accepted prefixes of an entire candidate block. It needs the joint probability of each candidate sequence. The script enumerates all eight length-three sequences with mass $1/8$ each. A list of the three IDs observed on one execution cannot supply the probabilities needed for this calculation.

For a supported path of length $g$, let $P_i$ and $Q_i$ be the next-token distributions after its first $i$ candidates. The implementation derives each $Q_i$ by dividing a child prefix mass by its parent mass. It starts with $r_0=1$ and updates the capped likelihood ratio along the path,

$$
r_{i+1}=\min\left(1,r_i\frac{P_i(x_{i+1})}{Q_i(x_{i+1})}\right).
$$

At each shorter prefix it computes the positive residual $D_i(y)=\max(0,r_iP_i(y)-Q_i(y))$ and its sum $d_i$. The probability of passing the prefix test is one when $r_i=1$. Otherwise it is $d_i/(d_i+1-r_i)$. At the longest prefix the test probability is $r_g$. To obtain the distribution of the longest passing prefix, the checker processes the tests in descending order.

```text
for each supported draft path
    remaining = probability of this path
    for i from g down to 0
        winner = remaining * probability of passing test i
        remaining = remaining - winner
        if winner is zero, continue
        if i equals g, use the ordinary target distribution
        otherwise use the correction distribution D_i / d_i
        distribute winner over exits containing the first i
            candidates followed by one draw from that distribution
```

Skipping a zero-weight exit matters when the residual also vanishes. The test suite includes a draft whose conditionals match the target exactly. That case accepts the full block, leaving no correction mass to normalize at shorter prefixes.

| Algorithm | One output | Two | Three | Four | Mean outputs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Independent | 1/2 | 1/4 | 1/8 | 1/8 | 15/8 |
| Maximal | 0 | 5/24 | 1/6 | 5/8 | 41/12 |
| Block | 0 | 5/24 | 5/48 | 11/16 | 167/48 |

All three pass both checks from all 62 entries. The table starts at the empty history. Block verification moves $1/16$ of the probability from three outputs to four, gaining exactly $1/16$ of an output per root round over maximal coupling. The calculation assigns no cost to computing the proposal probabilities or executing the verifier on a GPU.

The production helper `accept_or_resample_f32` in `crates/model/src/sample.rs` takes a fixed candidate. It draws once from `sample`, compares the result with the candidate and returns the same draw in either case. The Rust test `fixed_candidate_uses_same_draw_and_next_seed` checks the selected ID and subsequent random state against ordinary sampling. The finite results above do not establish that other couplings produce identical tokens with a shared seed.

## Locate the exact point at which a round can hand off

The CUDA runner first processes the prompt to initialize the model state, a step called **prefill**. It distinguishes tokens visible to the application from tokens already processed as model inputs. The most recent visible output is the **anchor**. The target still has to consume it to predict the next token.

Consider a measured greedy run with a 38-token prompt. Processing the prompt produced the first output, token 2. Verification evaluated eight input rows beginning with 2. Five candidate tokens matched. The sixth prediction supplied the replacement token 17169. The runner now had seven visible outputs.

```text
Visible outputs       2  19471  5235  314  279  5339  17169
Retained inputs       2  19471  5235  314  279  5339
Next input                                            17169
Input positions      38     39    40   41   42    43     44
```

The runner advanced by six positions. Its two most recent input IDs, in reverse order, were 5339 and 279. The next output has index seven, starting at zero. In sampled decoding the generator uses this logical index to derive the next seed. Including 17169 in a fresh prefill and feeding it again on resumption would consume the same input twice.

`check_boundary` in `crates/cli/src/bin/perf_qwen4_cuda/rounds.rs` verifies these relationships. The calling code checks the visible prefix against an ordinary run. It also deliberately increments the position and requires the check to fail. `DflashRound::resolve` in `crates/cuda/src/host.rs` runs a one-shot completion callback. The runner holds exclusive access while it synchronizes the owning CUDA stream and reads the output count, IDs and device position. It requires a positive advance no larger than the width and checks the final position against the count.

## Execute four continuations from one logical history

`qualify_handoff` first generates an ordinary reference sequence from the original prompt. It constructs the first draft from that sequence and flips one bit of a selected candidate ID to force a mismatch. Moving the changed ID across the draft exercises every possible rejection point. An unchanged draft covers full acceptance. The actual target still evaluates the verification rows.

```mermaid
flowchart TD
    P["Original prompt"] --> O["Ordinary decoding through the comparison window"]
    O --> D["Choose candidate IDs and force an acceptance length"]
    D --> V["Verify one real round on CUDA"]
    V --> H["Check visible prefix and hold out its final token"]
    H --> L["Keep live state"]
    H --> F["Reset and prefill the retained history in one call"]
    H --> S["Reset and prefill prompt and retained inputs separately"]
    L --> A["Feed the same anchor at the same draw index"]
    F --> A
    S --> A
    A --> C["Compare eight ordinary successors by token ID"]
    O --> C
```

The eight successors follow the test in §6.2 of *Compiling the Decoding Round*. For the example at position 44, `handoff.txt` records these two sequences.

```text
Live         42451  1286  65313  271   8160    579  264  12654
One prefill  42451  1286  65313  271  71093  12305  198    727
```

Both fresh executions first disagree with the live execution at offset four. A one-step test would have passed. After the first disagreement the two histories differ, so the later differences cannot be attributed separately to the original handoff.

The full experiment used Qwen4 and DFlash2 on NVIDIA GB10 with FP8 key/value storage, a 4,096-token context and prefill chunks of 512. It ran greedy decoding and a fixed seeded sampler with temperature 0.6, top-k 20 and top-p 0.95. No additional inference programs were attached.

The regular prompt asked for a Python function returning the first ten positive squares. It exercised widths 4, 8, 12 and 16. Repeating its IDs up to three positions before an attention indexer transition forced a four-row request to run with width three. A launch of width $w$ can produce any count from one through $w$. This gives $3+4+8+12+16=43$ combinations of width and output count. Testing two samplers with both cold and restored prompts gives 172 runs. Ten more runs tested deliberate modifications to the cache.

| Comparison with the live continuation | Equal eight-token sequences | Cases |
| --- | ---: | ---: |
| Uninterrupted ordinary execution | 182 | 182 |
| Fresh history in one prefill | 142 | 182 |
| Fresh history in two prefills | 122 | 182 |
| Both fresh executions | 110 | 182 |

Forty traces disagree with the first reconstruction, sixty with the second and twenty-eight with both. The union contains 72 failures. Restricting the records to width four gives 18 successes out of 18 against both reconstructions. At width eight the corresponding count is 18 of 34. These counts describe forced test cases. Several cases repeat the same history, and the experiment provides no estimate of the failure rate under live traffic.

How long should a continuation test run? For each row in `handoff.txt`, take the earlier of the two first-disagreement offsets, ignoring comparisons that stayed equal. A test of length k detects the case if that offset is less than k. Comparing only the first successor would have detected four of the 72 cases. Comparing four successors would still have missed 44. Four cases first differed at the eighth successor, so even this test gives no reason to assume that a longer run could uncover nothing further.

![Cumulative count of disagreements detected when comparing one through eight successors](_assets/dc-013-handoff.png)

## Determine what changed in memory

Two sets of model inputs can be equal while their computed representations differ. `study_snapshot` in `crates/cuda/src/qwen4_runner.rs` reads one complete value head from each gated delta network layer, the convolution and per-layer embedding histories, and the last retained attention key/value row with its scale factors. The snapshot samples selected state that the next step can use. It omits other heads and earlier attention rows.

In the worked example, 7,778 of 10,320 bytes differed in the last retained attention rows and scales. The maximum absolute difference across the sampled recurrent heads was approximately 0.052. All 182 comparisons with a single fresh prefill had some physical difference, including the 142 with identical successor IDs. The experiment includes three controls.

- All 86 pairs comparing cold entry with entry restored from a prompt checkpoint agreed on the sampled state.
- In ten trials the runner inverted one retained key row, observed exactly 512 changed bytes each time and restored the original bytes before continuing.
- The same trials marked the first discarded key and value row. The next ordinary step wrote at that position. All ten continuations matched the ordinary reference.

Splitting the fresh prefill changed the sampled state in all 86 comparisons with the single prefill. Execution shape therefore matters even when both paths start from reset. Locating the first numerical difference requires measurements inside the layers before a token changes.

A separate test interrupted delivery after every possible number of callbacks for each forced result, including zero. It discarded the interrupted continuation and immediately reused the saved prompt. All 618 trials reproduced the first eight ordinary outputs. A host test delays the writer before completion. These checks leave asynchronous resumption on another stream untested.

## Keep the batch decision within the measured contract

The two-slot experiment keeps “List typical tree algorithms.” in slot zero and “List potential indexing algorithms.” in slot one. `diagnose_batch` prefills the slots and drives either `step_batched_slots` or `step_batched_spec_slots` to a limit of 64 outputs each. Two repetitions of each execution shape produced identical sequences within that shape. Comparing shapes gave the following first disagreements in both repetitions.

| Slot | Output index | Input position | Input ID | Ordinary ID | Speculative ID |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 7 | 34 | 8672 | 1124 | 2791 |
| 1 | 17 | 44 | 6330 | 593 | 332 |

The normal greedy output kernel returns IDs directly. For diagnosis, `study_batch_ranks` projects the hidden rows through the output weights again to recover scores. In slot zero the ordinary row scored 1124 at 23.458 and 2791 at 22.726. The speculative row scored 1124 at 23.541 and 2791 at 23.924. The ranking reversed. These scores come from a second projection and localize the disagreement to different model representations by the output stage. They do not identify the first operation responsible.

The service in `crates/serve/src/lib.rs` still exposes the `select_batch` decision to programs. Its eligible action set contains only the native choice. The first two-slot disagreement gives a concrete regression case for any change that would let a controller switch execution shapes.

## Reproduce the checks

Run the following from the repository root at `d5e4754`. The Node checks use the TypeScript sources directly. The Python reducer reads the archived CUDA records.

```bash
ticket=$(echo ttmp/2026/12/19/DC-013*/scripts)
node tools/decoding-compiler/calculus/test.ts
node "$ticket/01-coupling.mjs"
(cd "$ticket" && python3 -B reduce.py | diff - results.txt)
```

Node 24.18.0 passed all 19 tests. The reduction reproduced `results.txt` exactly. The evidence directory `ttmp/2026/12/19/DC-013--round-contracts-and-differential-state-verification/scripts` contains `finite.txt`, `handoff.txt`, `batch.txt` and `qualification.md`. The GPU driver `run.sh` expects a CUDA release build of `perf_qwen4_cuda` and sibling model directories `../q4` and `../draft`. Use a separate experiment directory because the script writes new records. Both GPU diagnostics returned nonzero status in the archived run. Those failures preserve the counterexamples that currently limit which implementations the scheduler can interchange.

## Related reports

[[PROJECT REPORT - DC-007 - Defining the sampling distribution for speculative verification|The sampling contract]] specifies the probability distribution used by a target draw. [[PROJECT REPORT - DC-014 - Recording the rounds that precede an inference failure|The diagnostic programs]] check observable round invariants during execution. [[PROJECT REPORT - DC-015 - Constraining Qwen4 generation with request-scoped programs|The constrained generation study]] applies these distinctions to speculative parser state.
