---
title: "Sharing request state across inference hooks"
aliases: ["Programmable inference DC-009"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-009
---

# Sharing request state across inference hooks

At position 38 in a recorded Qwen4 generation, the engine verified eight input rows and matched none of the proposed tokens. At position 39 it chose eight rows again. Suppose we want to try a different rule. After a round with no matches, verify just four rows on the next attempt. The observation that motivates this decision becomes available at the end of one invocation. The code that can act on it runs at the beginning of another.

DC-009 implements this rule in a program that an operator can install on a running inference server. Its handlers share a small set of numeric values for the duration of one request. The same program also counts verification time by width and reports the final state when the request closes.

> [!summary]
> The interpreter agreed with a direct Rust implementation on 303 recorded decisions across 196 requests. The rule changed 20 of the recorded width choices. On the live Spark workload every explicit request for four rows agreed with the native controller. The experiment demonstrates state transfer, isolation and cancellation behavior. It leaves the performance value of this particular rule open.

## What a verification round tells the next decision

A speculative decoder evaluates several proposed successors to a known token in one target-model call. The known token is the **anchor**. The preceding call has already selected it for output. The target must still process it as an input to compute the next prediction. In a regular DFlash2 block of width eight, the anchor occupies the first row and seven proposed successors occupy the remaining rows.

At row zero the target predicts a successor to the anchor. If it agrees with the first proposal, row one represents the correct next input and its prediction is eligible for comparison. Continue until the first disagreement. At that point the target supplies the correction. If every proposal agrees, the final row supplies a bonus prediction.

Consider an anchor A followed by proposals B, C and D. Suppose the predictions are B, C, X and Y, where X differs from D. The target has consumed A, B and C along the selected path. It has produced B, C and X. The prediction Y was conditioned on D and has no use in continuing from X.

| Quantity at resolution | Value | Meaning for the following round |
| --- | ---: | --- |
| `width` | 4 | The target evaluated four rows. |
| `matched` | 2 | B and C agreed with the target. |
| `produced` | 3 | Two matches and the correction survived. |
| `retained_inputs` | 3 | The next position advances by three. |

The feedback program needs `matched`. It would behave very differently if it tested `produced == 0`. A successful speculative round with no matches still produces the first target prediction. A further distinction concerns `callback_count`. The engine can stop invoking the output callback before it has offered every result to the caller. The callback count therefore describes a later part of the execution.

In `crates/cuda/src/qwen4_runner.rs`, follow `Qwen4Cuda::generate_pinned` from `select_verify_width` through `run_df2_round` to the observation named `round_end`. The host resolves the device result, processes callback returns, then publishes the round fields. This last observation is the point at which the feedback handler can update the next decision.

## Expressing the rule as a single program

The file `tools/decoding-compiler/programs/feedback.ts` contains three handlers. A **hook** is a named point where the engine offers a defined set of fields to a program. A **handler** is the code installed for that hook. The example below preserves the declarations and logic of the checked-in program.

```ts
const seen = state("seen")
const last = state("last")
const latency = histogramMap("latency", "width")

on("round_end", r => {
  last = r.matched
  seen = 1
  latency[r.width].observe(r.elapsed_us)
})

on("select_verify_width", r => {
  if (seen == 0) return r.native()
  if (last == 0) return r.pick(4)
  return r.native()
})

on("request_end", r => emit(seen, last, r.outcome, r.sent))
```

A new state location reads as zero before its first assignment. At request admission, `last == 0` is already true. A controller using only that comparison would reduce the first block of every request. The separate `seen` value distinguishes an uninitialized measurement from a measured zero.

The selector delegates to the native governor after any positive match. Delegation matters because the governor also uses information about available history extensions and recent acceptance. Replacing `r.native()` with a constant eight would change decisions even on the branches where the experiment intends to preserve them.

The following sequence uses the first three recorded rounds of the DC-001 qualification log. Replay supplies the outcomes from that log even when the controller under test would have selected a different width.

| Input position | State before selection `(seen, last)` | Recorded request | Feedback request | Recorded matches |
| ---: | --- | ---: | ---: | ---: |
| 38 | `(0, 0)` | 8 | 8 | 0 |
| 39 | `(1, 0)` | 8 | 4 | 7 |
| 47 | `(1, 7)` | 8 | 8 | 1 |

The second line illustrates the limit of a trace experiment. The original width-eight operation matched seven proposals. A width-four operation can match at most three. Executing the alternative could change the next position, the draft model's next input and the remaining budget. Replaying this sequence answers whether the interpreter applies the intended decision function to a given history. A throughput experiment must execute the resulting actions.

## The lifetime of a shared value

The code must preserve two properties simultaneously. A write made by the model runner must reach the completion handler owned by the serving layer. A second request using the same program must begin with a fresh state. These properties determine where the state is allocated.

An installed program has a registry name and a numeric **revision**. A revision groups the admitted handlers with aggregate statistics. A **session** holds the programs pinned for a request and the mutable frames in which their handlers run. A frame contains the scalar state map and temporary program data.

```mermaid
flowchart TD
    R["Registry entry for feedback"] --> P["Program revision R"]
    P --> G["Revision counters and event queue"]
    A["Snapshot for request A"] --> P
    B["Snapshot for request B"] --> P
    A --> FA["Frame A"]
    B --> FB["Frame B"]
    W["Serving worker A"] --> FA
    C["CUDA runner A"] --> FA
    E["Completion handler A"] --> FA
    style FA fill:#cee8df,stroke:#357661,color:#153a31
    style FB fill:#e1e8fc,stroke:#446199,color:#172446
```

The important distinction in Rust is between taking a snapshot and cloning one. `Registry::snapshot` reads the live registry and allocates a fresh `Arc<Mutex<Frame>>` for each attached program. It retains a reference to the existing `Program`. Cloning the session increments references to those same frames. The earlier implementation copied the mutable values at a binding boundary. The model could update its own copy successfully while the completion handler read an older state.

For a normal HTTP job, `enqueue_prepared` in `crates/serve/src/http.rs` constructs a queued `Request` unless admission has already supplied one. The worker in `crates/serve/src/lib.rs` enters the binding with `item.programs.enter()`. `Session::begin` in `crates/inference-programs/src/lib.rs` can now inherit the bound session on that thread. The CUDA generation path and the serving layer operate on the same request frame.

When the worker finishes, `Request::finish` stores the sent count and outcome. The request's destructor publishes `request_end`. The event handler can still read the frame at that point. Dropping the final reference releases it. A separate process-wide map indexed by request ID would require explicit deletion on every exit path, including cancellation before a queued job starts.

The session also pins the earlier revision when the operator replaces a program. Replacement publishes a new set of handlers and statistics under the same name. A request admitted under the previous revision continues with the previous code and state. A subsequent snapshot receives the new revision and fresh frames. Looking up the live name after replacement therefore tells the operator about the new revision. It does not recover old counters from every in-flight request.

## Checking a program before publication

The TypeScript-like source is a restricted input language. In ordinary TypeScript, assigning a new number to a `const` binding is invalid. Here `state("last")` declares a named location. The compiler recognizes assignment to the declared location and emits a store instruction. Running the source as a JavaScript module would give it different semantics.

`tools/decoding-compiler/programs.mjs` parses the input and lowers handler expressions with Compiler Toolkit operations. Each handler has its own fields and registers. Shared values move through named loads and stores. The compiler emits a version-two envelope around the three version-one handler records.

The server can also receive a hand-written JSON artifact through its operator interface. The Rust code must therefore check what it actually receives. `decode`, `File::check` and `Registry::attach` divide that work.

```text
decode the whole artifact
check the combined instruction count
for each handler
    validate its hook, fields, jumps and register types
    reject a second handler for the same hook
    check access to shared values
acquire the registry write lock
verify the expected revision and action ownership
publish all handlers in one revision
```

At the recorded checkout an artifact can occupy at most 65,536 bytes and contain at most 256 instructions across its handlers. Each invocation has 32 registers. Forward-only branches keep the number of executed instructions bounded. The aggregate limit prevents a bundle from multiplying the instruction budget by the number of hooks.

The cross-hook rules apply when the artifact contains multiple handlers. They make the origin of each shared input reviewable.

| Hook | Read shared scalars | Write shared scalars |
| --- | --- | --- |
| `request_start` | Yes | Yes |
| `round_end` | Yes | Yes |
| `select_verify_width` | Yes | No |
| `request_end` | Yes | No |
| Other handlers in the bundle | No | No |

A handler can count a private observation without publishing it into state used by an active selector. A scalar that records the result of a tentative prediction would create a different dependency. The consequence can be statistical. DC-013 gives an exact example with a fair draft and a fair target. Suppose the controller keeps a perfectly coupled result when the draft is one and otherwise draws independently from the target. The probability of one becomes `1/2 + (1/2)(1/2) = 3/4`. Each constituent sampling method has a fair marginal when used alone. The conditional choice changes the result.

The access table closes one such communication channel. Each scheduling action still needs its own correctness argument for the fields already present in its view. The runtime separately checks whether an action is available. `Session::select` resolves the requested value against the host menu. An ineligible choice falls back to native. A shadow handler records its proposal while the native selection remains in effect for that handler. The CUDA runner subsequently applies the context boundary, which can reduce the effective width.

## Comparing the interpreter with Rust

The reference in `crates/inference-programs/examples/feedback.rs` keeps an optional previous match count. It resets that value before each recorded request. The interpreter path takes a registry snapshot at the same boundary, invokes the selector, then supplies the recorded resolution. Both paths also construct latency histograms.

The implementation diary for commit `053ca4c` records 196 requests and 303 checked decisions after filtering forced rounds. All decisions agreed. Of the 52 returned choices of four, 28 came from delegation to an existing width-four decision. The handler explicitly asked for four on 24 occasions. Four already had a native request of four. Ten replaced a recorded eight, and ten replaced a recorded sixteen. These counts can be recovered from consecutive `matched` and `requested` fields in `dc1-qual.log`.

The recorded release run took 188 ns per selection and resolution pair in the direct Rust loop and 1,615 ns in the interpreter loop. The latter includes snapshot allocation amortized over the recorded requests, statistics and synchronization. Neither loop executes an alternative GPU schedule.

The exact-microsecond histogram also exposed a resource limit. A revision shares 256 occupied counter keys across its maps. Each distinct combination of width and elapsed microseconds can require a new key. The replay reported 52 dropped updates, and the retained histogram counts agreed with the reference. Existing keys can still accumulate increments after the table reaches capacity. A missing duration therefore cannot be interpreted as zero occurrences. Check `dropped` and `saturated` before interpreting a long-running aggregate.

## Reading the Spark control

The live driver issued the same greedy priority-queue request with a 64-token limit to a single Qwen4 DFlash2 slot. It primed each condition with an identical call and reversed the condition order for the second pass. Each measured request reported all 36 prompt tokens cached.

| Condition | First measured call, ms | Second measured call, ms |
| --- | ---: | ---: |
| Detached | 486.11 | 494.37 |
| Shadow | 480.79 | 481.46 |
| Active | 481.73 | 493.16 |

All six returned the same serialized message digest prefix, `c577cc4f19eb8b95`. Each attached pair, including its prime, reported 36 histogram observations and zero dropped updates. The action counters explain the lack of a useful treatment difference. On four calls to the selector the active rule explicitly chose four where native had already chosen four. Six further decisions delegated to a native four, and 26 delegated to a native eight. The three conditions exercised different instrumentation with the same observed schedule.

The cancellation trial supplies a different check. Request 13 closed with `[1, 1, 2, 1]`. In the field order of the completion handler this means a round was seen, the final match count was one, the outcome indicated cancellation and one token had been sent. Request 14 reused the slot and closed with `[1, 7, 1, 64]` and the original message digest. Its prompt cache count was zero. The test shows completion and reuse under that cancellation sequence. The stronger check that the new frame initially reads zero comes from the interleaved snapshot test.

## How to verify the two lifetimes

Start in `crates/inference-programs/tests/bundles.rs` with `bound_history_and_atomic_replacement`. It updates request A through a clone, checks that B retains the initial decision, replaces the revision and detaches its successor. A continues to read its original history. `untrusted_flows_and_total_budget` checks prohibited writers and a pair of handlers whose combined instruction count exceeds the budget.

From the source checkout with the parser dependencies installed, the following checks require no GPU.

```sh
node tools/decoding-compiler/programs.test.mjs
cargo test --locked --offline -p inference-programs
node tools/decoding-compiler/programs.mjs \
  tools/decoding-compiler/programs/feedback.ts > /tmp/dc-feedback.json
cargo run --release -p inference-programs --example feedback -- \
  /tmp/dc-feedback.json < ttmp/2026/12/19/DC-001*/scripts/dc1-qual.log
```

The replay prints decision totals and local timing. Compare the decision counts before comparing elapsed times. The trace records past outcomes, so a changed choice still receives the original result. To measure an adaptive policy, first find requests on which the action actually changes, then run both controllers to completion and compare the delivered outputs.

## Source and evidence

This report uses `research/decoding-compiler` at `d5e4754`. The ticket directory is `ttmp/2026/12/19/DC-009--stateful-programs-across-inference-hooks`. Its `reference/01-diary.md` records the release replay. The files `scripts/live9.py` and `scripts/results.txt` identify the priming order, decision counts and cancellation records. The finite visibility counterexample is executable in `ttmp/2026/12/19/DC-013--round-contracts-and-differential-state-verification/scripts/01-coupling.mjs`.

## Related reports

[[PROJECT REPORT - DC-004 - Loading an inference probe into a running Qwen4 server|Installing a program on a running server]] explains how the operator publishes a revision. [[PROJECT REPORT - DC-012 - Replaying inference decisions from a live Qwen4 server|The replay study]] follows the feedback rule through a live request and shows where its proposal and the engine's own choice coincide.
