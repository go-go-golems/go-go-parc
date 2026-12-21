---
title: "Compiling sampling and model policies for Qwen4"
aliases: ["Programmable inference DC-028", "Fused sampling and constrained decoding on the DGX Spark"]
tags: [project, project-report, inference, speculative-decoding, compilers, cuda, sampling]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "8a3d122"
source_ticket: DC-028
---

# Compiling sampling and model policies for Qwen4

Consider two target logits, 1 and 3, at token IDs 0 and 1. A program multiplies every score by 0.5, clamps it to the interval $[-2,2]$ and then increases the score of token 0 by one. The resulting scores are 1.5 and 1.5. The greedy selection rule chooses the lower ID on a tie, so the output is token 0.

It is tempting to add the sparse adjustment at the beginning and then apply the same operation to every score. The intermediate scores would be 2 and 3. After the dense transform they become 1 and 1.5. The selected token is now 1. All the values in this calculation are exactly representable in binary32. The change in the answer comes entirely from changing operation order.

The compiler in DC-028 combines a dense score transform, sparse edits and token selection into one CUDA launch. The numerical example establishes a constraint on that optimization. Combining operations is valid only when the resulting kernel preserves their order and the dependencies between threads. Similar constraints arise in expert ranking, activation edits and the projection of a finite output grammar.

> [!summary] Experimental result
> The specialized sampler preserved the checked IDs, including all 672 draws in the large-vocabulary comparison. With a warm prompt and greedy graph replay, the staged sampler delivered 136.09 tokens per second and the fused sampler delivered 133.28. The compiler exposes fusion as an explicit choice. The existing sampler remains the default.

## Where policy can affect a token

The target produces a hidden vector at each evaluated position. An output projection computes one real-valued score, or **logit**, for each vocabulary entry. Sampling converts those scores into a choice of token. A policy at the sampling stage can affect the next token without altering the initial computation of the prompt.

A policy *inside* the target acts earlier. A mixture-of-experts layer, for example, computes a score for each expert, chooses a set of experts and combines their outputs. Changing the ranking can change a hidden vector before the output projection. An edit to a head or residual contribution has the same dependency on the model's internal state. Reusing the cached prompt after one of these changes could start a request from a state that its policy would never have computed.

```text
prompt and retained history
        |
        v
target forward     <-- authorized activation operation
        |          <-- expert ranking and dispatch
        v
FP32 vocabulary projection
        |
        +------------> read-only observer
        |
        v
dense score operation -> sparse edits -> grammar -> draw
                                                     |
                       verify proposals and commit <-+
                                   |
                         deliver selected IDs
```

The observer described in [[PROJECT REPORT - DC-026 - Compiling read-only score reductions for Qwen4]] sees the original projection. The program below changes the sampling scores after observation. A histogram of the original margins would therefore answer a different question from a histogram of the edited scores.

## A concrete inference program

The supported path is the single-device, single-slot Qwen4 CUDA runner with a materialized FP32 target head. The measurement uses a Qwen4 target with 248,320 vocabulary entries and a DFlash2 draft on a GB10. Here is the essential program from the qualification suite, without its delivery recorder.

```text
program Scale {
  on transform_logit(x) { return x.value * 0.5 }
}
program Fused {
  on before_sample(s) {
    s.fuse()
    s.min_p(0.1)
    s.top_k(20)
    s.bias(0, 1.0)
    s.mask(1)
    s.square()
  }
}
mode Combined { use Scale use Fused }
```

`fuse()` is an execution choice. It must precede the sampling logic so that the worker can determine the executable before graph capture. Removing this statement gives the staged control. The same program can explicitly leave temperature and nucleus probability to the individual request. A positive temperature makes the filtering operations and the random draw relevant. At zero temperature the greedy shortcut applies after the edits and grammar.

The two front ends in `tools/decoding-compiler/inference.mjs` and `programs.mjs` lower the policy to the existing instruction forms. The dense transform uses the typed Compiler Toolkit lowering described in [[PROJECT REPORT - DC-024 - Compiling inference programs to CUDA with CTK]]. For sampling, the deployment contains checked register operations and edits. The worker verifies those instructions independently. It never accepts a CUDA source string from the request.

### Deciding which values can become code

`Session::sample_policy` distinguishes two cases. An unconditional edit sequence with no field reads can be evaluated once at binding. The ordinary interpreter performs arithmetic in binary64 and converts the resulting controls and biases to binary32 at the plan boundary. The compiler retains the exact 32-bit patterns of the parameters explicitly written, the ordered token and delta pairs, and the choice of probability transform. An untouched parameter stays a request input. The resulting `SamplePolicy::Fixed` participates in the graph cache key.

A policy with a field read or a jump uses `SamplePolicy::Packed`. For example, an adjustment to `s.previous_id` depends on a hypothetical prior token during speculative verification. A single embedded ID could only describe one row. The worker interprets the program for each live tentative prefix and validates its effective parameters and token IDs. The generated kernel consumes these rows through the same argument layout as the static sampler. This form still permits a dense operation to be fused. Dynamic control flow continues to execute on the host.

Each packed row contains four sampling controls, the square flag, an edit count and a pair of values per possible edit. The instruction budget of 256 therefore gives a stride of $6+2\times256=518$ FP32 elements. In the fixed form only the effective controls need to be written. The generated edit body contains the checked sparse updates in source order. Repeated IDs remain distinct operations. No traversal of the dynamic edit list is required in this form.

## A shared selection algorithm

`crates/cuda/cu/sample_rows.cuh` contains the row algorithm. The ordinary CUDA build uses the packed policy. `crates/cuda/src/logit_jit/sampler.rs` builds a translation unit for NVIDIA's runtime compiler, NVRTC, from the same device routines and a generated policy. The argument type, CTA reduction, floating-point ordering key, shortlist construction and draw are shared. A cooperative thread array (CTA) is a CUDA thread block. The existing sampler uses 256 threads per row and assumes that shape in the candidate reduction.

The translation unit includes declarations for the integer types and device intrinsics needed by the headerless compiler. The initial compile-only test for the shared body produced a 78,472-byte cubin for `sm_121`. A **cubin** contains executable GPU code. Module loading and function lookup occur at binding, before the worker captures a graph.

```text
one block per projected row
    if the row is beyond the live grammar prefix, return
    each thread maps its own columns in the scratch row
    synchronize the block
    thread zero applies ordered sparse operations
    synchronize the block
    each thread excludes disallowed grammar tokens
    synchronize before reduction
    compute the maximum with the established tie rule
    report empty support before using a winning index
    take the greedy shortcut or filter and draw
```

The map step is omitted when no dense operation was declared. A mask is represented by negative infinity. The barrier before sparse edits prevents a late writer from overwriting an edit. The barrier after those edits prevents another thread from reducing a stale score. The existing algorithm uses a relative floor for min-p, constructs candidates in score order, applies the probability-mass cutoff and optionally squares retained weights. The row seed is derived from the logical output position. Replays and changes in the number of proposed tokens must not silently assign a different random number to the same logical row.

Fusion removes a kernel launch, but it still materializes the edited row. The distributed standalone map can use many blocks per vocabulary. The generated fused map uses the 256 threads already assigned to its row. At this vocabulary size that is exactly 970 scores per thread. This difference in available parallelism is one reason to measure the complete head in addition to counting launches.

## Rendering the grammar without committing a proposal

A profile is an operator-authorized finite set of prefix-free byte strings. The compiler in `crates/inference-programs/src/application.rs` builds a graph of token transitions. A state's distance is the least number of tokens needed to reach a terminal state. Consider a vocabulary with entries for `true`, `tr` and `ue`. With one draw remaining, the first token can complete the word. Choosing `tr` would require an additional draw.

For $b$ remaining draws, an outgoing edge is eligible when the distance of its destination is less than $b$. Selecting that edge consumes one draw, leaving at most $b-1$. The comparison handles tokenizations that use different numbers of tokens for the same byte string.

The actual implementation divides the work by dependency. The host follows the short tentative prefix once with `Cursor::walk`. Both the host reference and the GPU path use the same early stop at an impossible proposal, a terminal state or an exhausted budget. The host needs the live count before evaluating any row-dependent edit. Producing that count only on the GPU would introduce a new synchronization before preparing the dynamic plan.

Each active row supplies a node number and its remaining budget. The immutable device table associates each node with a range of sorted token IDs and their destination distances. `q4_grammar_mask` clears one bitset per row and filters the relevant edges. The first edge in each group of 32 consecutive token IDs owns the corresponding mask word. Its thread collects all eligible bits for that word. Distinct threads write distinct words, avoiding atomic updates to mapped host memory. A width of four requires $4\times\lceil248320/32\rceil\times4=124160$ bytes of masks.

The prepass runs on the existing stream outside capture. The table belongs to the request and its pointer never enters the graph. The sampler sees a stable mapped address. A grammar with zero live rows is rejected at preparation because the sampler reserves a zero header for the absence of a grammar. Only `Session::deliver` advances the committed state after the consumer accepts the ID. The distinction is essential when the first rejected draft token invalidates later tentative rows. [[PROJECT REPORT - DC-015 - Constraining Qwen4 generation with request-scoped programs]] describes how the operator binds these profiles to the model.

## Expert selection and activation authorization

A routing program can compute coefficients by layer and expert. In the following example only expert zero of layer zero receives an intervention.

```text
program Attenuate {
  on before_route(r) {
    if r.layer == 0 {
      r.rank_scale(0, 0.5)
      r.bias(0, 2.0)
    }
  }
}
```

If $l_e$ is the original router logit for expert $e$, the ranking score is $g_e l_e+b_e$. Repeated gains multiply and repeated biases add in their respective source orders. Identity coefficients are one and zero. The gain is restricted to the interval from zero to one, so the multiplication can attenuate the magnitude of a finite score. The GPU rounds multiplication and addition separately. The original scores remain available for computing softmax weights over the selected experts.

The host specializes the program to an array of coefficients for the loaded target. The native CUDA code evaluates the affine expression at each active ranking site through `q4_rank`. For at most 64 rows, `ink2_moe_prep_fused` includes gate projection, ranking and dispatch setup. It has both a fast selection branch and a general one. For larger batches an independent gate projection feeds `ink2_route_topk8` and the offset builder. All three Qwen4 selection sites consume the same coefficient representation. The number of experts selected per token remains eight.

Activations use a different specialization strategy. The permitted operations are a small finite set, so the native CUDA build instantiates the shared body for observation, steering and zeroing. The host first checks the target, layer, point, expert or head, and any permitted steering vector and scale. Only an approved plan can select an operation. The runtime still supplies the full row stride, selected subrange and storage format. Reading or editing just one head requires preserving neighboring columns when moving to the next row.

The two-entry graph cache retains compiled functions for as long as a graph can call them. Forward-state reuse has a separate check. The policy revision for a route or activation edit invalidates incompatible prompt state. An observer or a change limited to the final draw can preserve a compatible prompt. The numerical qualification therefore needs to check both cache behavior and outputs.

## Numerical qualification

The tests compare intermediate values before using end-to-end output as evidence. They use a public synthetic workload and the same NVIDIA GB10 as the benchmark in [[PROJECT REPORT - DC-025 - Measuring Qwen4 from verification rounds to a working program]]. The timing jobs from the other tickets did not run concurrently. The existing workbench process stayed resident. The baseline for each site uses the same input at the same shape.

### Edited scores, error words and draws

The small sampler fixture starts with four copies of the row $[-6,1,3,8]$. The dense operation halves the values and clamps them to $[-2,2]$. A bias adds one to token zero and a mask removes token two. The first row permits every token in the grammar. The second excludes the last token. The third permits only the token that the sparse policy has already masked. The fourth exercises a seeded draw.

| Row | Eligible IDs after both filters | Selected ID field | Error word |
|---|---|---:|---:|
| Greedy | 0, 1, 3 | 3 | 0 |
| Restricted | 0, 1 | 1 | 0 |
| Empty support | none | 0 | 1 |
| Seeded | 0, 1, 3 | 3 | 0 |

The zero in the third ID field is not a successful choice. The worker checks the error words before accepting IDs. The static selection routine with a precomputed input, the two-stage CUDA path, the fixed specialization and the packed specialization all returned identical edited score bits, IDs and errors. Both direct execution and graph capture were exercised.

The larger fixture uses 248,320 ascending scores per row, a map, a bias, a mask, temperature 0.8, top-p 0.95, min-p 0.1, top-k 20 and probability squaring. It varies the seed for each row of each replay. One warmup and 31 measured replays at each of three shapes produce $32(1+4+16)=672$ comparisons. All selected IDs agreed.

| Projected rows | Staged median, µs | Fused median, µs | Additional time, µs |
|---:|---:|---:|---:|
| 1 | 203.136 | 233.984 | 30.848 |
| 4 | 207.072 | 233.856 | 26.784 |
| 16 | 260.864 | 474.752 | 213.888 |

These are stream-event times for the mapped sampling operation over a prepared score matrix. Input initialization and model projection are outside the interval. The two implementations were timed in separate groups within each shape. At all three shapes the combined launch took longer. The width-sixteen result in particular merits inspecting the GPU instruction and memory profile before further optimization. The timings alone cannot assign the increased cost to occupancy, memory traffic or a particular instruction.

### Grammar projection

The small grammar has seven token entries for representations of `true` and `false`. It includes duplicate token byte strings at distinct IDs and IDs on either side of a 32-bit word boundary. Testing each pair of proposals under three budgets gives $7\times7\times3=147$ projections. Each live count and each output word, including dead rows, matched the host reference. The host tests also compare projected rows with serial committed delivery and cover a refused callback.

The second test keeps this sparse vocabulary subset but reserves the full production stride. There are four tentative positions, three live rows and one dead row. With an already uploaded table, the median time measured around the host projection was 0.592 µs. Ordered device events around the mask prepass gave 4.832 µs. The CPU elapsed clock covers the host walk and writes. The device interval can include submission delay and excludes the initial table upload. These numbers describe the isolated operations at one sparsity. They do not imply an end-to-end speedup for a larger grammar.

The service comparison ran a profile with two permitted JSON results and a profile with exactly one possible output token. The reference and generated profiles returned the same legal strings and stop reasons. The first graph request to the compiled JSON profile took 349.436 ms. Its two subsequent requests had a median of 109.917 ms, compared with 111.110 ms for the host profile's repeated requests. Two repetitions give a useful functional check but cannot establish a small performance difference.

### Expert ranking and activation storage

The synthetic gate test uses 256 experts and a hidden width of 2,048. Each expert's first coefficient is $e/256$ and the other coefficients are zero. Multiplying by an all-ones input produces an exactly representable logit. Identity coefficients must preserve the native output. For the edited pair, expert zero receives a bias of two. Expert 255 either receives a bias equal to the negative of its score or a gain of zero. Both interventions give expert 255 rank zero. In both arms the original logit for expert zero is still below that of expert 254, so its softmax weight must be smaller despite ranking first.

The initial assertion compared the entire packed dispatch array byte for byte. At 64 rows, 432 of the 512 packed positions differed while the ordered IDs, weights and offsets agreed. Inspection of `inkling2_moe_sm120.cu` showed that the kernel uses an atomic increment to reserve the next position within an expert's range. Different thread arrival orders can place the same assignments at different offsets.

The corrected test checks that the packed array is a permutation of all source pairs. It verifies that every index in each span belongs to its declared expert. It then sorts only within that span for comparison. The ordered top-eight IDs per input and their FP32 weights still require exact equality. All checks passed at 1, 64 and 65 rows.

| Rows | Native median, µs | Identity table, µs | Bias, µs | Affine, µs |
|---:|---:|---:|---:|---:|
| 1 | 10.624 | 12.672 | 12.672 | 12.672 |
| 64 | 63.872 | 67.872 | 67.744 | 67.840 |
| 65 | 10.752 | 10.720 | 10.688 | 10.656 |

Compare the columns within one row. The 65-row fixture begins with prepared logits and times the selector and offset builder. The smaller fixtures include projection and quantization inside the fused kernel. The change in included work explains why this table cannot determine the best crossover point.

The activation test used two data columns followed by two guard columns per row. Steering, observation, head removal and expert removal preserved the guards and produced the expected raw storage and before-and-after summaries. A missing expert selected zero entries. The service-independent model study then exercised eight configurations in both edit orders. It recorded 16 diagnostic score comparisons and 64 generation calls.

| Operation | Maximum absolute logit change |
|---|---:|
| Observation, zero-scale steering or restored baseline | 0 |
| Unit-scale steering | 20.0780 |
| Zero head | 6.0490 |
| Zero expert | 5.9075 |
| Zero layer updates | 19.9061 |

The authorized interventions changed the computation. The magnitudes quantify a difference in scores for this prompt. They do not evaluate answer quality. The read-only observer reused all 65 cached prompt tokens. Editing the model forced a new prompt computation even for a zero-scale vector. This conservative identity rule avoids relying on an equivalence proof for arbitrary edits.

## End-to-end service results

The service used one slot, a 4,096-position context and a prefill chunk of 512. The prompt asks for an implementation and tests of a stable Python priority queue. The same 36-token prompt, output limit of 64, seed 42 and width-four policy apply to the paired trials. Each condition was primed and measured in four pairs, with the order reversed on alternate repetitions.

The table reports the sum of delivered IDs divided by the sum of client request times. The fixed comparison uses the program printed above. The dynamic comparison applies a small adjustment to the previous ID after the first draw. It exercises a field read and a branch without a separate dense map. Rates across these two policies describe different work.

| Execution | Policy | Temperature | Control tokens/s | Compiled tokens/s | Change |
|---|---|---:|---:|---:|---:|
| Replay | Fixed | 0 | 136.093 | 133.279 | −2.07% |
| Replay | Fixed | 0.7 | 126.064 | 124.224 | −1.46% |
| Replay | Dynamic | 0 | 141.414 | 140.322 | −0.77% |
| Replay | Dynamic | 0.7 | 126.759 | 126.382 | −0.30% |
| Direct | Fixed | 0 | 140.241 | 137.142 | −2.21% |
| Direct | Fixed | 0.7 | 125.971 | 124.010 | −1.56% |
| Direct | Dynamic | 0 | 140.021 | 139.164 | −0.61% |
| Direct | Dynamic | 0.7 | 125.700 | 125.672 | −0.02% |

The first graph-side fused binding spent 253.664 ms compiling and 0.111 ms loading a 76,256-byte image. This cost was excluded from the warmed pairs. The two-entry cache reused the first policy when the runner returned to it after the alternate policy. A queued invocation also finished under its pinned revision after the mode and program were removed and the preceding stream was disconnected.

The routing sequence started from a primed speculative checkpoint. The worker credited 36 cached tokens to the unedited request, zero to the first ranked request, 36 to its repetition and zero on restoration. An ordinary request without the draft does not establish the same checkpoint. An early version of the test missed that distinction and incorrectly expected the first speculative request after ordinary decoding to hit.

There were 64 completed calls per submission method in the main schedule. A separate seven-call schedule tested a sampler together with the projection observer and a request near the context boundary. The observer used boundaries of 0.25 and 1. [[PROJECT REPORT - DC-027 - Observing target score margins from CUDA to Relay]] explains how Relay displays these bins and checks the completeness of a measurement. Staged and fused generation produced identical bin counts of $[1,11,65]$ across 77 evaluated positions at zero temperature and $[9,7,69]$ across 85 positions at temperature 0.7. Each request delivered 64 IDs. The context-tail test separately supplied a 4,092-token prompt and produced the same three IDs, leaving the runner's reserved position. These comparisons check composition and state transitions. They do not establish distributional equivalence for every prompt or seed.

## Reproduction and decision

The implementation is in `lunatic-local` at `c1ac53e` and `72d0a05`. The test harness and measured records are at `3845d2c` and `8a3d122`. The design, diary and exact acquisition commands are under `ttmp/2026/12/20/DC-028--compile-sampling-routing-and-activation-policies-to-cuda`. Run the following checks from the repository root.

```sh
s=$(echo ttmp/2026/12/20/DC-028*/scripts)
node tools/decoding-compiler/inference.mjs "$s/04-panel.inference" | cmp - "$s/05-panel.json"
python3 "$s/07-compare.py" | diff - "$s/08-results.txt"
cargo test --offline --locked -p inference-programs
cargo test --offline --locked -p cuda --lib
```

The Python reducer reads the recorded graph, direct, composition and activation series. The GPU tests in `crates/cuda/src/logit_jit/tests.rs` and `crates/cuda/src/qwen4_runner/policy_tests.rs` require CUDA and NVRTC. The corresponding logs are `retest.log` and `mask.log`. The operator reference in `tools/decoding-compiler/PROGRAMS.md` documents how to request the generated path.

For the measured workload there is no performance argument for enabling fusion by default. The opt-in provides a way to run a checked policy at the selection point, compare its numerical behavior and measure the result under an unchanged model. A plausible next experiment is a multi-block vocabulary reduction. It would have to preserve the ordering proof, candidate mass, logical seeds and graph storage lifetime. Its comparison must include the cost of merging partial results.
