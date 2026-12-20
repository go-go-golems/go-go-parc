---
title: "Compiling a typed language for inference hooks"
aliases: ["Programmable inference DC-019"]
tags: [project, project-report, inference, compiler-toolkit, compilers]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "2d99512"
source_ticket: DC-019
---

# Compiling a typed language for inference hooks

A speculative decoder can choose how many proposed tokens to verify together. Suppose we want it to use a smaller verification batch after a round in which the very first proposal disagreed with the target. The choice depends on a measurement from the preceding round. We also want a record of each failure and a summary of the work performed during the request. Those three operations require access to the engine at three different times.

A *hook* is a point in the engine where a program can inspect specified fields and perform specified actions. DC-019 gives the operator a language for writing handlers at these points, declaring the state that connects them and naming the results that a client receives. A *mode* names the combination of programs that should run together for a request. The compiler runs on the authoring machine. The inference server receives instructions and data descriptions in JSON.

> [!summary]
> The compiler checks which facts are available at each hook, binds numeric parameters and resolves the programs in a mode. On a DGX Spark, two sampled requests produced the same rendered text as their respective controls with the observer removed. The recorded histograms independently account for all 108 and 116 evaluated rows.

## The time at which a value becomes available

In the Qwen4 DFlash2 decoder, a draft model proposes a sequence of tokens. The target model evaluates several positions together. The number of rows in this evaluation is the *verification width*. A width of eight includes the last known token, called the anchor, and seven proposed successors. Each row supplies a target prediction.

The engine compares predictions with successive proposals until the first disagreement. It retains the matching prefix and uses the target prediction at the disagreement as the next token. If all seven match, the last row supplies an additional prediction. A round with $m$ matches therefore produces $m+1$ predictions. A zero-match round still advances generation.

The width decision precedes this comparison. The handler at `select_verify_width` can read the number of available rows and a confidence score derived from the draft. The eventual match count becomes available during resolution. At `round_end`, after the engine has attempted delivery, a handler can save that count for the next decision.

```mermaid
flowchart TD
    A["Draft proposals and confidence"] --> B["select_verify_width"]
    S["Request state"] --> B
    B --> C["Engine resolves the legal width"]
    C --> D["Target verifies and resolves a prefix"]
    D --> E["Deliver predictions up to the request limit"]
    E --> F["round_end"]
    F -->|Save matches and increment rounds| S
    F -->|Update| G["Counters and histogram"]
    F -->|Zero matches| H["Rejection event"]
    G --> I["Final request result"]
```

The field lists in `crates/inference-programs/schema.json` make this order explicit. Writing `r.matched` inside the width selector produces a source diagnostic. A program can instead read a state variable whose previous value came from a completed round. The compiler permits shared state writes at `request_start` and `round_end`. The width selector and `request_end` may also read that state. This prevents tentative computations from publishing observations as completed history.

## Expressing a decision over two rounds

The first program in `tools/decoding-compiler/programs/code.inference` declares one installation parameter and two per-request variables.

```text
program AdaptiveSpeculation {
  param threshold: f32 = 1.6
  state last_matches: u32 = 0
  state rounds: u32 = 0

  on select_verify_width(r) {
    if r.has(16) { return pick(16) }
    if rounds > 0 && last_matches == 0 {
      return pick(4)
    }
    if r.confidence < threshold { return pick(4) }
    return native
  }

  on round_end(r) {
    last_matches = r.matched
    rounds += 1
  }
}
```

Both variables begin at zero. The test on `rounds` distinguishes an empty history from a previous round with zero matches. Its position in the program matters. A ready width of sixteen takes precedence over either reason to request four. The expression `r.has(16)` compiles to a comparison of `available` with sixteen. The engine checks the proposed action against its current menu and computes the effective span for the position. Returning `native` delegates the choice to the engine's existing policy.

A threshold greater than one makes sense because `confidence` is a sum. Let $p_i$ denote the draft score for successor $i$. In `crates/cuda/src/host.rs`, `DflashRound::score` computes the following quantity for the confidence policy.

$$
C = \sum_{j=4}^{7}\prod_{i=1}^{j}p_i
$$

Reaching an additional prediction requires the preceding proposals to agree. Each product estimates how likely it is that a prefix survives that far. The sum scores the additional predictions available when going from width four to eight. Its maximum is four. The example uses this quantity as a decision feature. Its calibration against target matches remains an empirical question.

The `FastCode` mode overrides the threshold with 1.5. Consider a first decision with eight ready rows, confidence 1.8 and native width eight. The selector delegates. Suppose the target matches no proposals at position 38. The engine produces one correction, and the handler stores zero matches and one completed round. With eight rows ready at position 39, the next decision requests four. Assume that two proposals match this time.

| Quantity | First round | Second round |
|---|---:|---:|
| Position | 38 | 39 |
| Evaluated width | 8 | 4 |
| Matches | 0 | 2 |
| Predictions produced | 1 | 3 |
| Elapsed microseconds | 30,000 | 24,000 |
| Cumulative evaluated rows | 8 | 12 |
| Cumulative matches | 0 | 2 |

These are constructed inputs to the CPU observation test. The selector decisions above follow from the source. The test supplies the resolved rows directly to the observer, so it can check the measurements independently of the decision rule.

## Compiling an observation into instructions and names

The second program, `AcceptanceMetrics`, declares two counters and a histogram indexed by width. Its handlers specify the following work.

```text
on round_end(r) {
  evaluated += r.width
  accepted += r.matched
  latency_by_width[r.width].observe(r.elapsed_us)
  if r.matched == 0 {
    emit rejection {
      position: r.position,
      width: r.width,
      elapsed: r.elapsed_us
    }
  }
}

on request_end(r) {
  return {evaluated, accepted, latency_by_width}
}
```

The first row contributes an event with values `[38, 8, 30000]`. The second contributes no event. Both contribute histogram observations. Someone reconstructing a latency distribution from the event stream alone would measure only rounds with zero matches.

The compiler in `tools/decoding-compiler/inference.mjs` builds operations using the same Compiler Toolkit definitions as the restricted TypeScript compiler in `programs.mjs`. The shared `compileHandler` checks references between operations, allocates numbered registers and emits instructions with source line numbers. The update to `evaluated` becomes three instructions, shown here in abbreviated form.

```text
const  register 0, 0
field  register 1, "width"
add    "evaluated", register 0, register 1
```

A counter is a map with one key, zero. The first register holds the key and the second holds the increment. The Rust catalog checks that the key of a declared scalar counter comes from a constant zero. The histogram uses a different operation. At width eight it updates the map `latency_by_width[8]` at key 30000. Its value counts occurrences of that duration.

For a conditional emission, the compiler first reserves a forward branch. After emitting the body it fills in the destination with the instruction index after the skipped block. A conjunction nests the second test inside the first successful branch. This gives `rounds > 0 && last_matches == 0` its short-circuit behavior using only comparisons and forward jumps.

The event instructions carry positional values. The compiler records the channel and ordered field names for each emitting hook. Several branches can emit the same record layout. The compiler requires the same names, order and numeric types on those branches. The server checks the number of values in each emission and associates the names with the positional registers when draining events.

For instance, the first rejection recorded on the Spark had `position = 30`, `width = 4` and `elapsed = 27776`. The last field is a duration in microseconds. A client can inspect that named event as the request proceeds.

The final return selects aggregates for export. A handler containing only this declaration generates result metadata and no executable instructions. The accompanying `result_types` distinguish a counter from a map or histogram even when no observations arrived. A completion handler that increments a counter before returning still generates executable code.

## Checking types and binding modes

The scanner in `source.mjs` uses TypeScript's tokenizer to read the document as data. The parser implements arithmetic, comparisons, short-circuit conditions and a finite set of hook actions. It has no production for arbitrary JavaScript calls. A condition requires a boolean, a counter increment requires an unsigned expression, and a tentative sampling transform cannot emit an event or update an aggregate.

Source types also determine how constants survive serialization. The virtual machine encodes constants in single precision and computes with double-precision registers. The decimal default 1.6 becomes approximately 1.600000024. The unsigned integer 4,294,967,295 would round up if encoded as one single-precision constant. The compiler constructs it from two exact halves using `65535 * 65536 + 65535`. This preserves the declared input. Register arithmetic retains the interpreter's ordinary scalar semantics.

```text
mode FastCode {
  use AdaptiveSpeculation(threshold = 1.5)
  use AcceptanceMetrics
  use CodeSampler
  output text stream
  output rejection stream
  output metrics final
}
```

The third program, `CodeSampler`, sets top-k to 16 and top-p to 0.95. It changes how the target samples a token. Holding it fixed is necessary when testing whether the observer affects generation.

For each `use`, the compiler binds arguments in declaration order, applies defaults and checks their types. Equal bindings reuse a compiled definition. A different threshold requires a separate definition containing the new constant. The compiler reserves source names before assigning suffixes and records the actual name selected in each mode. This allows the client-side function `GenerateCode` to refer to `AcceptanceMetrics.result` by its source name. Output declarations check the availability of channels and final metrics.

The server independently checks the JSON. Each handler has 32 registers. The program as a whole has a limit of 256 instructions across its handlers and a 65,536-byte artifact limit. A mode can include up to 16 programs. Two active selectors cannot own the same decision. A shadow selector can record a proposed choice while leaving the action to its active counterpart. The relevant checks are in `crates/inference-programs/src/lib.rs` and `catalog.rs`.

## What the Spark experiment establishes

The ticket script `scripts/live19.py` added an `Unobserved` mode containing the same selector and sampler to the compiled document, then installed both modes through `Client.install`. The client registers each program and publishes a mode referring to the returned program revisions. The experiment invoked the pinned mode `FastCode@9` and its control on Qwen4 with temperature 0.6, seed 17 and a maximum of 64 tokens. These were direct mode invocations. The function declaration in the example has its own prompt and a 2,048-token budget.

| Recorded quantity | Rust parser prompt | Prime numbers prompt |
|---|---:|---:|
| Width-four rounds | 27 | 27 |
| Width-eight rounds | 0 | 1 |
| Evaluated rows | 108 | 116 |
| Matched proposals | 39 | 36 |
| Rejection events | 7 | 10 |
| Completion tokens | 64 | 64 |

Each histogram permits an independent check of the evaluated counter. For the second prompt, twenty-seven observations at width four and one at width eight give $27\times4+8=116$. Its width-eight observation took 29,246 microseconds. The elapsed interval in `crates/cuda/src/qwen4_runner.rs` includes host preparation, verification, synchronization and delivery callbacks. It cannot isolate GPU execution time.

The first prompt shows why a client needs a separate delivery count. Its 27 rounds produced $39+27=66$ predictions. Including the initial token from prefill gives 67, three more than the reported completion length. The engine resolves a complete prefix before the delivery loop checks the generation limit. The second prompt likewise accounts for 65 predictions including its initial token. A consumer interested in delivered output should use the completion usage or examine `callback_count` alongside `produced`.

Both pairs had equal SHA-256 digests of concatenated text deltas. The observed requests reported zero lost events and zero dropped updates. The controls reused 30 and 29 cached prompt tokens respectively, while both observed requests reported zero cached tokens. This order and cache difference preclude an estimate of observation overhead. Equal rendered text in two cases also leaves token identity and distributional equivalence untested.

## Reproducing the checks

At revision `2d99512` in `/home/manuel/code/others/llms/lunatic-local`, initialize the Compiler Toolkit submodule and install the dependencies described in `tools/decoding-compiler/PROGRAMS.md`. Run the following commands from the repository root.

```sh
npm --prefix tools/decoding-compiler test
node tools/decoding-compiler/inference.mjs \
  tools/decoding-compiler/programs/code.inference > code.json
cargo +1.90.0 build --locked --offline -p inference-programs --example replay --example feedback
python3 ttmp/2026/12/20/DC-019*/scripts/replay.py
```

`code.json` is the deployment document used by the live script. The CPU replay recompiles the fixtures, admits the three compiled artifacts and checks the constructed example. Changing a field read in the compiled artifact to `missing` causes the Rust loader to reject it. A separate `feedback.inference` program uses previous matches because the archived DC-001 records lack draft confidence. Its decisions agreed with the host calculation on all 303 eligible rounds across 196 requests.

The archive also exposes a limit that the short Spark runs did not reach. The replay kept a single revision's histogram across requests. Its 256-key budget filled and 52 updates were dropped. Decision agreement remained complete. Consumers of long traces must inspect the loss counters before deriving a latency distribution.

The ticket directory `ttmp/2026/12/20/DC-019--typed-language-for-inference-programs-and-modes` contains the guide, the reproduction scripts and both Spark records in `various/spark.jsonl`. Those records preserve the distinction that motivated the language. A width measures work, a match measures agreement, and a delivered token measures output. Each quantity becomes available at a different point in the request.
