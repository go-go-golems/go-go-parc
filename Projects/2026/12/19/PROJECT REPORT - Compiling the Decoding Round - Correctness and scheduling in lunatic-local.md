---
title: "Compiling the Decoding Round — Correctness and scheduling in lunatic-local"
aliases:
  - Compiling the Decoding Round
  - A compiler for speculative decoding
tags: [project, project-report, inference, speculative-decoding, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
revision: cb8c05dc068c5e5a7c48a97255cc36aa849c8873
---

# Compiling the Decoding Round

A language model assigns probability zero to a token after filtering. During speculative generation the verifier accepts that token about 27% of the time. Both operations receive the same two scores and the same sampling parameters. Where should a compiler check that they agree?

The December 19 proposal *Compiling the Decoding Round* asks which decisions in a local inference engine can be programmed independently of the model implementation. Its unit of execution is a **round**. Starting from a token history, the engine proposes a continuation, evaluates the target model, commits some output and prepares the state for the next call. Ordinary single-token generation is one possible round. A batched verification of several predictions is another.

Two conditions determine whether we can substitute one round for another. The resulting distribution of completed token sequences must agree with the requested distribution. The next call must also read model state consistent with the committed history. Only after establishing both conditions can we choose an implementation on the basis of execution time.

> [!summary]
> - The proposal gives a local probability test for finite rounds and a way to describe intermediate operations that require a particular continuation.
> - The companion archive implements a finite checker and a separate compiler for one CUDA policy. The proposed runtime would connect proofs about output to actual device state.
> - The first practical experiment on DGX Spark should establish what state survives a partial commit. The performance question is whether predicting the cost of additional experts improves on the existing controller.

## What a verifier is required to sample

A model produces a vector of scores called logits. A sampler transforms these scores into probabilities using temperature and the configured filters. We write $p_h(x)$ for the resulting probability of token $x$ after history $h$. The filters belong to the definition of $p_h$. A verifier using the unfiltered probabilities implements a different request.

Consider the example from §5.2. There are two tokens with logits $[0,-1]$. Temperature is one, top-k is two and top-p is one. Subtracting the largest logit and exponentiating gives weights $1$ and $e^{-1}$. A min-p setting of one half retains weights at least half the largest. Since $e^{-1}\approx0.368$, the resulting distribution is $(1,0)$.

Now fix the draft token at 1. In the [reviewed sampler](https://github.com/lunaroute/lunatic-local/blob/cb8c05dc068c5e5a7c48a97255cc36aa849c8873/crates/model/src/sample.rs#L44-L100), the ordinary path applies the minimum probability filter. The [FP32 verification helper](https://github.com/lunaroute/lunatic-local/blob/cb8c05dc068c5e5a7c48a97255cc36aa849c8873/crates/model/src/sample.rs#L289-L376) reconstructs probabilities separately. Omitting the filter gives the draft a probability of $1/(1+e)\approx0.26894$.

| Operation, seed 42 | Token 1 in 100,000 draws | Evidence |
|---|---:|---|
| Ordinary sampler | 0 | Local run against the reviewed checkout |
| FP32 helper with fixed draft 1 | 26,806 | Same local experiment |
| Replacement in the proposal | 0 | Companion archive, `results/replay.log` |

The analytical calculation establishes the discrepancy. The experiment identifies which distribution the implementation follows. Neither count estimates how often a deployed server encounters these inputs. The helper has direct callers in `crates/model/src/qwen4_gpu.rs` and `crates/model/src/inkling_gpu.rs`. The CUDA runner examined later has a separate sampling path.

### Why a single draw suffices

A **coupling** is a joint distribution $J(d,y)$ for draft $D$ and output $Y$ with prescribed marginal distributions $q$ and $p$. Its row sums must equal $q(d)$ and its column sums must equal $p(y)$. The probability of a match is the sum of the diagonal entries. A match lets verification continue down the drafted sequence.

For a draft fixed at $d$, all rows except row $d$ have zero mass. The column constraints therefore determine the entire row, $J(d,y)=p(y)$. The proposal implements this case directly.

```rust
let y = sample(logits, cfg, rng);
(y == draft, y)
```

The draft must be fixed before drawing fresh target randomness. Reusing the ordinary sampler also reproduces its random generator state given the same initial state and logits. Historical speculative runs can change because the old helper consumed randomness differently.

The general case explains why a compiler needs to know the proposal distribution. For a random draft with $q=p=(1/2,1/2)$, independent draws match with probability $1/2$. Setting $Y=D$ matches with probability one and preserves the same output distribution. More generally each diagonal entry is bounded by $\min(q(x),p(x))$. Assigning this much to the diagonal leaves the excess draft mass to be paired with the remaining target deficit. This construction maximizes the probability of a match. The fixed-candidate fix alone cannot select that construction for a stochastic drafter.

## What equality of two rounds means

Fix a finite vocabulary, a bounded output length, a stopping rule and a valid entry state. In the finite model a round can append tokens and change private state. A completed transcript records model tokens through termination. A service that hides an end token or renders several tokens into a string applies a separate observation to that transcript.

Let $W(s,t)$ be the probability that ordinary decoding from state $s$ finishes with transcript $t$. Let $K(s,s')$ describe a round. At a point where ordinary decoding may resume, exactness requires

$$
\sum_{s'} K(s,s') W(s',t)=W(s,t)
$$

for every admitted entry and transcript. The proposal abbreviates this as $K\,;W=W$. If two rounds each satisfy it on the states they can reach, associativity gives $K\,;L\,;W=K\,;W=W$. An adaptive controller can choose between valid rounds using information available at entry. Choosing again after observing an unfavorable sample changes the selection probabilities.

Exactness also admits a round that always returns its input without producing anything. A driver that repeats this operation indefinitely never completes. The driver needs a separate progress argument. The distinction matters whenever a failed speculation attempt can return control without committing a token.

### When ordinary decoding cannot resume

Consider a fair first token. Operation $K$ emits zero with probability one half and otherwise leaves the history empty. If ordinary decoding resumes immediately, the probability of zero becomes

$$
\frac12+\frac12\cdot\frac12=\frac34.
$$

Operation $L$ emits one if the history is still empty and leaves a nonempty history alone. Executing $K$ followed by $L$ restores the fair split. A scheduler that substitutes an ordinary draw on the deferred branch introduces the bias.

The proposal assigns an **observer** to an intermediate state. An observer maps each state to the distribution of completed transcripts required from that point. Here the observer after $K$ is $B=L\,;W$. At the empty history this observer requires a one. The general judgment $[A]\,K\,[B]$ means $K\,;B=A$. Two adjacent judgments compose when they agree on the intermediate observer.

```mermaid
flowchart TD
    S["Empty history, fair target"] --> K["Execute K"]
    K -->|"1/2"| Z["Committed 0"]
    K -->|"1/2"| E["Empty history, observer requires 1"]
    E --> L["Execute L, commit 1"]
    Z --> W["Ordinary completion permitted"]
    L --> W
    E -.-> F["Ordinary draw here gives total P of zero = 3/4"]
```

A compiler may fuse the two operations or implement $L$ differently while preserving $B$. A generic fallback to ordinary completion is valid only where the required observer agrees with $W$. The example also explains why a token count alone cannot identify every safe interruption point.

## Checking a round one prefix at a time

Enumerating complete transcripts becomes expensive even for a short vocabulary. Section 2.6 derives a local test for a bounded append-only round with valid exits where ordinary continuation uses the same conditional distribution at a given history. Fix the entry history $h$ and let $U$ denote the suffix produced by the round. For each relative prefix $u$ define

- $r(u)$ as the probability that $U$ starts with $u$.
- $d(u)$ as the probability that $U$ ends exactly at $u$.
- $c(u)=r(u)-d(u)$ as the probability that the round itself writes another token after $u$.

The distinction between reaching and continuing is essential. Suppose half the calls stop at the empty suffix and half produce one fair token. The round reaches each child with probability one quarter. Ordinary completion supplies the other quarter for each child. Requiring the round itself to reach each child with probability one half would reject a correct implementation.

The local condition, called FLOW in the proposal, is

$$
r(ux)=c(u)\,p_{hu}(x).
$$

To derive it, let $M(u)$ denote the probability of reaching prefix $hu$ in the completed transcript. The round itself traverses the edge to $ux$ with probability $r(ux)$. Among completed paths reaching $u$, mass $M(u)-c(u)$ has already returned to ordinary decoding. Consequently

$$
M(ux)=r(ux)+\bigl(M(u)-c(u)\bigr)p_{hu}(x).
$$

Substitution of FLOW gives $M(ux)=M(u)p_{hu}(x)$. The root has mass one, so induction gives the reference probability at every leaf. Conversely the reference recurrence forces FLOW by subtraction. An implementation can accumulate exit weights along their paths and check every outgoing edge, including children absent from the observed exits. The multiplication form avoids division at zero continuing mass.

### An independent enumeration

The archive compares two tests on an output horizon of two binary tokens. A round has seven possible exits, $\epsilon,0,1,00,01,10,11$. Distribute twelve identical units of probability among these exits. Choosing six separators among eighteen positions gives $\binom{18}{6}=18{,}564$ possible rows.

I repeated the enumeration with rational arithmetic. Write $e,z,o$ for the counts at the empty, zero and one exits and $t_{ij}$ for the four two-token counts. The initial probability of one is $p$. After zero the probability of one is $1/3$, and after one it is $3/4$. The local test reduces to three equalities.

$$
\begin{aligned}
o+t_{10}+t_{11}&=(12-e)p\\
3t_{01}&=t_{00}+t_{01}\\
4t_{11}&=3(t_{10}+t_{11}).
\end{aligned}
$$

For the independent completion test, take leaf $01$. Its mass in units of twelfths is $t_{01}+z/3+e(1-p)/3$. Compare this with the reference $12(1-p)/3$ and repeat for the other leaves. The two calculations gave the following counts.

| Entry | Rows tested | Exact rows | Disagreements |
|---|---:|---:|---:|
| Empty history, $p=1/2$ | 18,564 | 19 | 0 |
| History `0000`, $p=1/3$ | 18,564 | 13 | 0 |

The different counts in the archive's Python and TypeScript experiments follow from the entry history. A row with $z=o=6$ and all other counts zero passes the first experiment and fails the second. This is a useful regression case for a compiler that specializes a policy to particular entry conditions.

The enumeration checks an implementation of the criterion on a finite grid. The derivation establishes why the criterion works within its assumptions. If two exits with the same prefix require different future behavior, summing out their private state can lose information. The observer judgment retains that distinction.

## Two compilers, two different claims

The proposal distinguishes a **semantic program**, which specifies probabilities, a **timed plan**, which specifies dependencies and state ownership, and a **backend program**, which binds those operations to buffers, numerical modes and kernels. Consider evaluating two target positions together. The semantic program can specify that a second match matters only if the first draft matched. A timed plan can start both evaluations immediately and discard the second result on failure. A backend must establish that computing the extra position leaves the first position correct. Causal masking, floating-point reductions and writes into a shared cache all affect that claim.

The archive implements two smaller translations using [Compiler Toolkit](https://github.com/go-go-golems/compiler-toolkit) 0.2.0. Understanding their different inputs explains what remains to be built.

### From probability operations to matrices

In `calculus/ir.ts`, `compile(src)` first verifies static single assignment, which checks the structure of definitions and uses. A custom pass then checks semantic types and proof conditions. For example, verification takes a joint distribution and two continuation plans. A proposed coupling must have the requested marginal distributions. The program lowers to operations on finite transition matrices. Here is the lowering rule for verification.

```typescript
.op('verify', (_, b, [j, yes, no]) => b.matmul(j, b.select(yes, no)))
```

The selected continuation depends on the outcome of the joint draw. Matrix multiplication sums the probabilities of the possible intermediate outcomes. The compiler can remove unused operations and check the resulting definitions again. The finite implementation uses rational arithmetic, so an incorrect marginal has a nonzero exact discrepancy. A direct call to the interpreter bypasses the source checking pass. Editing the mutable module after checking also requires a new check.

This representation makes small counterexamples inspectable. Its state space grows with the number of histories. The proposed Rust integration would need reusable facts about individual operations and checks of their composition. Materializing a matrix over the histories of a production model would be infeasible.

### From a width decision to Rust

The second compiler, `lunatic/policy/compile.mjs`, extracts one decision from the single-slot Qwen4 CUDA runner. DFlash supplies a block of predicted tokens. Width includes an input called the **anchor**, so width eight permits seven draft positions. The extension count `ext_w` describes available rows, and `ema_acc` is a moving estimate of accepted drafts per round. The generated Rust preserves the following decision.

```rust
if ext_w >= 16 {
    16
} else if ext_w >= 12 {
    12
} else if ema_acc < 2.15_f32 {
    4
} else {
    8
}
```

The compiler assumes eight ready rows on entry. Along the true branch of an extension test it raises the known lower bound on ready rows. On the false branch it retains the previous bound. A comparison of acceptance statistics supplies no information about row readiness. A rule that selects sixteen rows on low acceptance alone therefore fails even though sixteen is a supported width.

The runner still calls `verify_span` in [host.rs](https://github.com/lunaroute/lunatic-local/blob/cb8c05dc068c5e5a7c48a97255cc36aa849c8873/crates/cuda/src/host.rs#L268-L274). For position 29, budget 32 and requested width 12, the short-context path has room for three rows. At position 32 the same request selects the long-context path with width 12. A trace containing only the policy result would record identical decisions for different executions.

The archive compares 33 extension values with eight floating-point inputs, including the neighbors of the FP32 threshold, signed zeros, infinities and a NaN. All 264 results agree across the interpreter, generated Rust and a transcription of the original expression. Applying the context calculation at 34 positions gives 8,976 further comparisons. These results establish agreement on those inputs. They assume that the producer really initialized the reported rows and that the consumer can read them.

The handwritten conditional is simpler for a single fixed policy. The compiler becomes useful when several policies must satisfy the same readiness constraint and a reviewer needs to identify which branch justified each requested width. The first integration should evaluate the generated function alongside the existing decision and leave dispatch under the existing runner's control.

## Following one round through device state

Suppose the previously emitted token is `the`. Its model input has yet to be processed. This is the anchor. The draft proposes `red bicycle`. In one forward call the engine processes inputs `the`, `red` and `bicycle`. Each row predicts the token following its input. Matching `red` validates the second row's history. Rejecting `bicycle` means that the third row describes a continuation the request did not take.

| Outcome | Committed output | Retained model inputs | Next anchor |
|---|---|---|---|
| Stop after the first match | `red` | `the` | `red` |
| Reject the second draft | `red door` | `the red` | `door` |
| Match both, emit a bonus | `red bicycle opened` | `the red bicycle` | `opened` |

The last committed output has no retained input row of its own. If $j$ positive tokens are committed, the retained inputs are the old anchor and the first $j-1$ committed tokens. The last committed token becomes the next anchor. The archive checks 120 combinations of draft length, matches and positive commit count, including 84 early endings. This verifies the count calculation. Reading the correct values back from each state buffer is a separate experiment.

### What the current CUDA loop tells us

The [Qwen4 runner at the reviewed revision](https://github.com/lunaroute/lunatic-local/blob/cb8c05dc068c5e5a7c48a97255cc36aa849c8873/crates/cuda/src/qwen4_runner.rs#L2680-L2763) runs verification, synchronizes its stream and reads the produced count, token IDs and new position. The host then updates input history, the suffix predictor and the slot position before delivering individual tokens. This abbreviated extract preserves the relevant ordering.

```rust
for &t in &block[..produced] {
    self.slots[0].ple_prev = [Some(t), self.slots[0].ple_prev[0]];
}
self.suffix.push_tokens(&out_toks[..produced]);
self.slots[0].pos = new_pos;
// Statistics are updated here.
for &t in &out_toks[..produced] {
    emitted += 1;
    if !sink(t) || emitted == max_new {
        finished = true;
        break 'verify;
    }
    cur_tok = t;
}
```

The input block and output slice play different roles, just as the table predicts. Now suppose the GPU produces three tokens and delivery ends after one. The host has already used the full produced count. Whether this affects a future request depends on whether the slot is discarded, rebuilt or reused and which history is retained. The ordering identifies a testable question. It does not establish a state corruption bug.

An informative test forces each possible stop, then continues from the retained state and independently replays the committed history from a clean state. Compare positions, token histories, the pending anchor, model-specific state and next logits. Record the first divergence. A final text comparison can miss a wrong position if both runs happen to choose the same next token.

### What the proposed runtime would add

A slot can be reassigned while asynchronous operations are outstanding. A generation number identifies the particular use of that slot. A completion event records when a device writer has finished. The proposed runtime would require both pieces of information before permitting access to speculative state.

```mermaid
flowchart TD
    A["Acquire slot generation and record entry state"] --> B["Enumerate legal actions and select width"]
    B --> C["Submit verification and record writer event"]
    C --> D["Read completed result for this generation"]
    D --> E["Resolve committed prefix and pending anchor"]
    E --> F["Publish reusable state or invalidate slot"]
    C --> G["Cancellation before any commit"]
    G --> H["Restore entry or invalidate slot"]
    H --> I["Reclaim only after outstanding writes finish"]
    F --> I
```

The proposed ticket associates speculative buffers with their last writer and is resolved once. A stale generation prevents publication into a reassigned slot. Waiting for outstanding writes prevents the old writer from modifying memory after it has been allocated again. Each rule covers a different failure. A generation comparison alone cannot stop a device write already in progress.

For incremental delivery, the runtime also needs a record of irrevocable output. A suppressed end token may advance model history without adding rendered bytes. Cancellation before any commit, termination after a positive prefix and a client disconnect after publication therefore require distinct test cases. Retrying a sampled outcome simply because it is inconvenient would introduce the probability error illustrated by the private continuation example.

## When more accepted tokens reduce throughput

The existing `SpecGovernor` in `crates/model/src/burst_draft.rs` accumulates elapsed time and token counts on the lookup path. The Qwen4 DFlash loop updates a separate moving estimate of matches using $0.7$ times the previous estimate plus $0.3$ times the latest accepted count. A fair comparison preserves the native controller for each path.

In a mixture-of-experts layer the router assigns each input row to a subset of feed-forward networks. Adding a verification row can reuse experts already selected by previous rows or require additional weights. Let $U_\ell(k)$ be the union of experts selected at layer $\ell$ by the anchor and the first $k$ draft rows. With expert weight sizes $b_{\ell e}$, a candidate measure of additional bytes is

$$
\Delta B(k)=\sum_\ell\sum_{e\in U_\ell(k+1)\setminus U_\ell(k)} b_{\ell e}.
$$

This expression assumes ideal reuse. It omits arithmetic on repeated experts, memory residency, load imbalance and changes in kernel selection. The actual future target routes also become known only after doing the computation whose cost we wish to predict. They can label training examples. An online decision must use information already available, such as recent routes or computed draft features.

### Deriving the crossover in the proposal

Take successive conditional match probabilities $4/5$, $3/4$ and $2/3$. With sufficient remaining context and no early stop, each round emits one correction or bonus token plus the matched prefix. By summing the probabilities of matching at least $i$ candidates,

$$
E[N_k]=1+\sum_{i=1}^{k}\prod_{j=1}^{i}a_j.
$$

The third draft contributes only $0.4$ expected tokens because it matters only after both preceding matches. In the proposal's example the first two draft rows together introduce one additional expert. The third introduces two more. Charge one unit for the base computation, $0.1$ per draft and $x$ per additional unique expert.

| Drafts | Expected output | Cost | Output per unit cost at $x=0.1$ |
|---:|---:|---:|---:|
| 0 | 1 | 1 | 1.000 |
| 1 | 1.8 | $1.1+x$ | 1.500 |
| 2 | 2.4 | $1.2+x$ | 1.846 |
| 3 | 2.8 | $1.3+3x$ | 1.750 |

Equating $2.4/(1.2+x)$ with $2.8/(1.3+3x)$ gives $x=3/55$. Above this price the two-draft plan beats the three-draft plan even though the latter retains its higher yield. These are dimensionless assumptions from §5.5. No value of $x$ has been measured on the Spark.

A deployable policy also changes which histories it encounters next. A longer successful block skips decisions, alters cache residency and updates the moving estimate differently. Replaying a trace from one deterministic policy cannot tell us the full request time under another. A useful pilot varies the legal actions, records the probability of each choice and uses the resulting data to select candidates for online comparison.

## What the earlier DGX Spark work already establishes

The [Tulip research branch](https://github.com/manuel-tulip/lunatic-local/tree/46f3d82cd2b28ed7eeeefd98a8303e6bd1c2ac9d/ttmp) contains an earlier experiment on the very decision extracted by the compiler. Its name is `rtx-pro-6000`, but its history includes the intermediate Spark studies. I verified the remote revision and replayed two of its analyses on the archived inputs. Both outputs matched their saved text byte for byte. These are historical device traces analyzed locally. The December 19 proposal has yet to run its own device experiments.

### The confidence policy provides a stronger comparator

[GB10-041](https://github.com/manuel-tulip/lunatic-local/tree/46f3d82cd2b28ed7eeeefd98a8303e6bd1c2ac9d/ttmp/2026/12/14/GB10-041--use-current-draft-confidence-to-select-qwen4-verification-width-on-gb10) asks whether the current draft tells us more than recent acceptance. At width four, the first three matches plus a target output exhaust the available rows. The value of width eight therefore depends on survival through draft positions four to seven. The earlier study estimated this extra output by summing products of current candidate confidence scores. These scores were relative to the top sixteen rescored candidates. Their products are a prediction of survival, with no guarantee of calibration.

The study used median graph spans of 24.6492 ms and 29.72104 ms for widths four and eight, respectively, calculated across matched prompts. It fitted a threshold on one seed and applied it unchanged to two further groups. The replay produced the following modeled positions per second.

| Group | Eligible starts | Recent acceptance | Predicted extra output | Relative change |
|---|---:|---:|---:|---:|
| Fit | 5,294 | 102.966 | 107.531 | +4.43% |
| Test | 5,216 | 103.093 | 107.112 | +3.90% |
| Longer continuation | 7,584 | 100.755 | 104.714 | +3.93% |

The test group explains how this policy wins in the model. It selects eight rows on 1,194 starts instead of 1,831. Projected output rises from 14,212 to 14,420 positions, while modeled time falls from 137.857 to 134.626 seconds. The rule selects fewer wide rounds and concentrates them at starts where the later rows are more likely to contribute. The calculation keeps the original starting positions and excludes the cost of collecting confidence. It cannot establish a live throughput gain.

The compiler should first reproduce this decision with the original domain restrictions. The study excludes the irregular context transition and the extended widths twelve and sixteen. Keeping the native decision in those cases would isolate the effect of replacing the four-versus-eight choice. A comparison with recent acceptance alone would leave open whether a new expert predictor adds anything beyond draft confidence.

### Expert multiplicity changes the cost estimate

[GB10-028](https://github.com/manuel-tulip/lunatic-local/tree/46f3d82cd2b28ed7eeeefd98a8303e6bd1c2ac9d/ttmp/2026/12/14/GB10-028--reduce-qwen4-verification-time-on-dgx-spark) recorded expert IDs and grouped work for forty layers. Its analysis checks the input and output prefix relation for each round and counts how many rows each expert receives. In this implementation a group accommodates eight rows. If expert $e$ receives $n_e$ assignments, it contributes $\lceil n_e/8\rceil$ groups. Nine rows assigned to one expert require two groups even though the union contains a single expert.

| Archived `code` workload | Rounds | Mean active experts per layer | Mean groups per layer | Mean time in expert projections |
|---|---:|---:|---:|---:|
| Width 4 | 18 | 19.64 | 19.64 | 6.775 ms |
| Width 8 | 17 | 31.87 | 31.87 | 10.900 ms |
| Width 16 | 2 | 53.23 | 54.43 | 17.924 ms |

The timing data came from a separate matched graph run. The reducer checks the sequence of produced counts before combining the groups. These are observations at different starts, and the width-sixteen row has only two rounds. They support including group count in a cost model. They cannot tell us how much faster the same request would have run at another width. Logical bytes computed from group sizes also differ from measured memory traffic.

A useful extension to E3 is to compare three predictors on the same held-out requests. Start with width, context, recent acceptance and draft confidence. Add predicted distinct experts, then predicted groups. At widths up to eight the last two counts coincide under this grouping rule. Include eligible wider runs to distinguish them, and record the dispatch variant because another kernel may group work differently.

### Replaying the evidence

From the local repository, the following commands select the needed files from the historical commit in a separate directory. The scripts use Python and NumPy. Preserve the ticket paths because the analyses import helpers from neighboring studies.

```bash
set -euo pipefail
rev=46f3d82cd2b28ed7eeeefd98a8303e6bd1c2ac9d
work=$(mktemp -d)
git archive "$rev" 'ttmp/2026/12/14/GB10-028*/scripts/*' \
    'ttmp/2026/12/14/GB10-034*/scripts/*' \
    'ttmp/2026/12/14/GB10-041*/scripts/*' | tar -xf - -C "$work"
cd "$work"
base=ttmp/2026/12/14
python3 "$base"/GB10-028*/scripts/04-analyze.py \
    | cmp - "$base"/GB10-028*/scripts/04-account.txt
python3 "$base"/GB10-041*/scripts/00-model.py \
    "$base"/GB10-034*/scripts/00-record.txt \
    | cmp - "$base"/GB10-041*/scripts/00-results.txt
```

The historical instrumentation edits copies of the runner using exact source matches. For current development, reuse the trace definitions, inputs and comparison logic. Recheck insertion points and buffer sizes against the current runner before collecting new data.

| Existing material under `ttmp/2026/12/14/` | First use in the proposed runtime |
|---|---|
| `GB10-034…/scripts/01-choices.py` | Reconstruct proposal decisions from the saved candidate scores and absolute sample positions. |
| `GB10-041…/scripts/01-check.py` | Record the difference between produced and delivered counts. The saved 128-token Python example reports three extra positions. Force a resume there to check state. |
| `GB10-041…/scripts/03-compare.py` | Preserve the first differing token and reject incomplete trial groups. Include the GB10-033 helper it imports when moving the harness. |
| `GB10-042…/scripts/04-profile.py` | Account for graph intervals once and separate expert work, sampling, commit and gaps. It depends on GB10-028 accounting. |
| `GB10-061…/scripts/01-matrix.py` | Exercise repeated prompts, appended turns, branch misses and decisions over HTTP. Extend the matrix with early-stop histories. |

## How to decide whether to build the full runtime

The proposal requests four full-time roles for twelve months covering semantics, Rust integration, GPU execution and evaluation. The month-three decision should depend on a reproducible baseline and a demonstrated way to reconstruct valid state. The historical evidence changes the first deliverable. We can begin with recorded width choices, route assignments and examples of early termination, then add the state observations needed to test resumption.

The first target is single-slot Qwen4 DFlash on the DGX Spark. The reviewed CUDA build selects `sm_121a` for Spark and the runner has a single-device path for it. Freeze the checkpoint, draft, tokenizer, quantization, numerical mode, context and engine revision. Run the existing policy and the generated reproduction on the same inputs, recording requested width, clamped width, selected graph, actual ready rows, output IDs and retained state. A mismatch at this stage has a narrower explanation than a mismatch after changing the policy.

The proposal gives four experiments and preliminary adoption criteria. The percentages are engineering targets to review against pilot variance and service requirements before the held-out evaluation.

| Experiment | Comparison and reason to stop |
|---|---|
| E1. State and probability | Force stops and compare clean replay with resumption. Require every deliberately introduced error to be detected. An unexplained discrepancy excludes the affected mode. |
| E2. Policy selection | Compare ordinary generation, fixed legal widths, native selection, generated reproduction and adaptive selection. The proposal budgets under 1% overhead for reproduction and seeks at least 5% additional throughput for adaptation. |
| E3. Expert prediction | Compare matched predictors with and without route information including feature collection time. The proposed gain is at least 3%. Shuffle route features within comparable widths and contexts to test whether the apparent gain depends on expert identity. |
| E4. Device execution | Compare device-side selection with warmed CUDA graphs under the same sampling and cancellation requirements. The proposed gain is at least 3%. |

For E4, if fraction $f$ of elapsed time could be removed at zero cost with unchanged yield, the maximum throughput ratio would be $1/(1-f)$. Reaching 1.03 requires $f\geq1-1/1.03\approx 2.91\%$. Measure only intervals that delay dependent device work and count overlaps once. A long host synchronization may consist almost entirely of waiting for necessary GPU computation. Moving the branch to the device cannot recover that time.

For the online trials, pair complete requests and randomize execution order. Separate training and evaluation by prompt family. State whether prefixes are warm, reset controller history between independent trials and report throughput as total delivered tokens divided by total elapsed time. Keep the request or workload block as the statistical unit because rounds within one request share state. Require the appropriate confidence bound to clear the adoption threshold and report the proposal's limit of a 5% increase in p95 inter-token latency for each primary service workload.

## Current status and conclusion

The most useful result so far is a precise separation of the questions we can answer. The finite checker can establish conservation of probability for its supported programs. The width compiler can reject a request for more rows than its assumptions justify. The Spark traces can tell us how much grouped expert work occurred. Each result leaves a specific question for the next experiment.

- Can the live runner demonstrate the row readiness that the compiler assumes?
- After partial delivery, can the runtime resume with the same next-token distribution as a clean replay?
- Does predicting additional expert groups improve on the existing confidence policy after charging for prediction?

The fixed-candidate sampler change is now proposed in [lunatic-local PR #108](https://github.com/lunaroute/lunatic-local/pull/108). Both new regression tests failed before the change. All 48 CPU library tests passed afterward. GPU behavior remains unqualified by those tests. The complete timed runtime and the proposed device scheduler remain research work.

I would implement the forced-stop comparison first, then reproduce the native and confidence decisions under observation. That sequence can produce a useful result even if no new policy meets the performance targets. It establishes exactly which intermediate states the engine can expose to another decoder and identifies the measurements needed to justify a more expensive implementation.

## Sources and related work

The primary source is the December 19, 2026 laboratory edition of *Compiling the Decoding Round*, held locally at `/home/manuel/Downloads/Compiling-the-Decoding-Round.md`. The identically named ZIP contains the same Markdown, the PDF, `calculus/`, `studies.py`, `lunatic/DESIGN.md`, both experimental patches and `results/replay.log`. Chapters 2 and 3 define the semantics and execution model. Chapters 4 through 7 describe integration, evidence, evaluation and staffing.

The proposal targets `e3c9f6a`. The reviewed checkout at `/home/manuel/code/others/llms/lunatic-local` was `cb8c05d` before the sampler change. Both archived patches passed `git apply --check` there. The earlier Spark evidence comes from the separately pinned Tulip branch above.

- [[PROJECT REPORT - Playback - Lunatic Local - Sampling and Expert Execution on Blackwell]]
- [[PROJECT REPORT - Playback - Lunatic Local - Verifying Qwen4 and Restoring Prompts]]
- [[PROJECT REPORT - Playback - Lunatic Local - Measuring and Tuning Agent Inference]]
