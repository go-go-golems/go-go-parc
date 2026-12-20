---
title: "Recording the rounds that precede an inference failure"
aliases: ["Programmable inference DC-014"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-014
---

# Recording the rounds that precede an inference failure

The last verification round of a 64-token Qwen4 response produced eight predictions. The serving code attempted to deliver only six of them. An operator looking at the difference has several questions. Did the request run out of output budget? Did the caller cancel? Did the model advance to the wrong position? The difference alone cannot distinguish these cases.

DC-014 adds two instructions to the inference program interpreter. A handler can retain recent observations with `remember` and publish them with `trigger`. The condition for publication is part of the program. An operator can collect the steps preceding a suspected failure without continuously sending every round to an external reader.

> [!summary]
> On the Spark, a delivery-gap program captured all 18 speculative rounds of a request, including the terminal round that produced eight predictions and attempted six callbacks. A separate consistency program accepted the same behavior. In offline replay, seven injected inconsistencies triggered a capture. A deliberate queue overflow demonstrated that the row which caused a trigger can itself be lost.

## Choose the observation point first

A DFlash2 verification round starts with the last selected token, called the anchor. The model has already produced this token for the caller and must still process it as an input. A width-eight verification evaluates the anchor and seven proposed successors. At each row the target predicts a successor. The first disagreement with a proposed token supplies the correction. If all proposals agree, the final prediction provides an additional token.

Successful verification gives three useful counts.

- **Evaluated rows** measure the width of the target computation. The engine may shorten the requested width at a context boundary.
- **Produced predictions** count the agreeing proposals and the correction or bonus. The device has already advanced model state when the host receives this count.
- **Callback attempts** count the outputs the host offers to the next stage. A callback can decline further progress, and the request can reach its configured output limit.

The first count is available when the engine launches verification. The second becomes available when the device completes the result. The third requires the outcome of the callback loop. To inspect their relationship, the recorder needs an observation after that loop.

Read `Qwen4Cuda::generate_pinned` in `crates/cuda/src/qwen4_runner.rs`. The runner obtains the result of `run_df2_round`, updates the logical position and processes the produced tokens. It then constructs a `RoundTrace` and invokes the `round_end` hook before leaving the verification loop on a terminal round. Moving that observation below the terminal exit would remove the very case the operator wants to capture.

```mermaid
flowchart TD
    A["Verify the anchor and proposals"] --> B["Resolve outputs and device position"]
    B --> C["Attempt callbacks until a stop or the limit"]
    C --> D["Publish round_end to the handler"]
    D --> E["Remember a scalar row in the request frame"]
    E --> F{"Trigger condition true?"}
    F -- Yes --> G["Offer retained rows to the revision queue"]
    F -- No --> H["Keep recent rows private"]
    H --> I{"Continue this request?"}
    G --> I
    I -- Yes --> A
    I -- No --> J["Release remaining private history"]
    G --> K["Operator drains available events"]
    style E fill:#d8e8fc,stroke:#355e94,color:#172745
    style G fill:#f8e8b9,stroke:#99701d,color:#4a3613
```

The callback counter advances when a token is attempted, including the attempt that returns false. A successful text-channel send is observed separately in `crates/serve/src/lib.rs`. A client may disconnect after that send. An investigation into what the client received needs client-side observations as well.

## Reconstructing the terminal round

The file `tools/decoding-compiler/programs/delivery.ts` records exactly six scalar fields. The file also defines their order. A capture consumer needs the matching program revision to interpret the values.

```ts
on("round_end", r => {
  remember(r.position, r.width, r.matched,
           r.produced, r.callback_count, r.elapsed_us)
  if (r.produced > r.callback_count) trigger("delivery_gap")
})
```

The first triggered Spark run reported the following final row.

| Field | Value |
| --- | ---: |
| Input position | 93 |
| Verification width | 8 |
| Matched proposals | 7 |
| Produced predictions | 8 |
| Callback attempts | 6 |
| Host-observed round interval | 27,390 µs |

Every proposed token matched. The seventh agreement allowed the target to produce the eighth prediction as a bonus. The program recorded this row first, then tested the condition. Capture 2 identified it as index 17 in a sequence of length 18. Reversing those two instructions would have published the earlier rounds while omitting this final observation from that capture.

For each valid round, the following two differences partition unused work.

```text
rejected rows    = width - produced
uncalled outputs = produced - callback_count

width = rejected rows + uncalled outputs + callback_count
```

The final row had zero rejected rows and two uncalled outputs. Another width-eight round could match just two proposals, produce three predictions and attempt three callbacks. That round would have five rejected rows and zero uncalled outputs. The first case concerns publication at the end of the request. The second concerns the quality and cost of the draft proposals. Reducing the two cases to a single count of wasted rows would discard that distinction.

The live trial used a 64-token output limit and returned 64 completion tokens. The gap is consistent with that limit. The six fields in the example omit the remaining budget, cancellation status and client receipt. If the operator needs the cause of a gap on an unknown request, include `remaining` from `round_end` and correlate the request with `request_end`. The latter distinguishes ordinary completion from cancellation or failure. A complete diagnosis may also need the response finish reason.

## Checking a physical invariant

A trigger specifies when a history is interesting. A consistency check specifies which observations the implementation promises can occur together. The program in `tools/decoding-compiler/programs/diagnostics.ts` tests the following relationships for the Qwen4 DFlash2 path.

```text
1 <= produced <= width
matched + 1 == produced
0 <= callback_count <= produced
next_position == position + retained_inputs
retained_inputs == produced
```

The last condition requires an explanation. Suppose the target begins at input position 11 and matches two proposals. It processes the anchor and the two matching inputs. The correct next position is 14. Its three new outputs include a correction or bonus that has yet to be processed as an input. The **number** of retained inputs equals the number of outputs, while their token sequences differ by one position.

The host now calculates `retained_inputs` from `new_pos - position`. Comparing that difference with `produced` checks two reported quantities, the position advance and the prediction count. Setting both fields to the output count would make this comparison succeed even when the device advanced incorrectly.

Several of the remaining identities are related by construction. The current runner obtains `matched` from `produced.saturating_sub(1)`. Likewise, adding the host-computed retained count back to the original position reconstructs the reported next position. These checks can detect inconsistent externally supplied observations. They cannot establish that the GPU compared every proposal correctly or that every recurrent state update agrees with a fresh prefill. That distinction matters when interpreting the injected faults.

The diagnostic resets its local anomaly value on each call. It tests each condition in sequence, so the last failed test determines the numeric marker if several conditions fail together. It increments the anomaly counter once and records the original measurements. For valid rows it also accumulates rejected rows, callbacks and uncalled predictions. This avoids interpreting an impossible observation as a normal contribution to those counters. The diagnostic never edits a position or samples another token.

## Bounding the history before and after a trigger

The implementation uses the request-local frame introduced in DC-009. Each snapshot has one frame per attached program. Within that frame, `history` is a double-ended queue of owned vectors of numbers. A remembered value must remain readable after the interpreter reuses its registers and the device overwrites the scratch storage for the next round.

There are two distinct capacity limits. The private history retains the latest 32 rows, corresponding to one operator drain page. Each row can hold up to 32 eight-byte scalar values. The maximum private numeric payload is therefore `32 × 32 × 8 = 8,192` bytes per recording request and attachment. The delivery example uses just six fields, so its maximum numeric payload is 1,536 bytes. These figures exclude the vector and queue allocations and their metadata.

After a trigger, events enter the program revision's existing public queue. It can hold 256 events across all requests using that revision. A full queue of maximum-size records contains 65,536 bytes of numeric values before metadata. A slow consumer can therefore cause later publications to fail even when each request individually stayed within its private history limit.

The code in `Program::run` and `Stats::publish` in `crates/inference-programs/src/lib.rs` implements the following algorithm.

```text
remember(values)
    increment recorded
    if the frame already contains 32 rows
        discard the oldest row
        increment overwritten
    append an owned copy of the selected scalars

trigger(reason)
    allocate the next capture ID in this revision
    length = number of retained rows
    for each retained row, oldest first
        remove the row from the private history
        assign its index, length, reason and capture ID
        increment the revision event sequence
        if the public queue has room
            append the event
        else
            increment lost
```

The interpreter drains the retained interval as it publishes. A second trigger sees only rows remembered since the first. When a request ends silently, any remaining private history is released with its frame. The operator cannot reconstruct this unpublished history by querying the revision counters.

The program compiler in `tools/decoding-compiler/programs.mjs` reuses the argument handling of `emit`. The loader independently validates the resulting instructions in `File::check`. It accepts recording and triggering at `round_end`, requires initialized numeric arguments, checks the literal reason name and permits at most one instruction of each kind in the handler. The forward-only control flow bounds how many times the instructions can execute on a call. A bundle still shares the total budget of 256 instructions.

## How to detect an incomplete capture

A reader receives the revision with the drain page. Events carry a request identifier and a revision-wide sequence number. A captured event also carries `capture.id`, `reason`, a zero-based `index` and the intended `length`. Use the revision and request together with the capture ID when associating rows. The ID counter belongs to the revision and can restart when the name is replaced.

A consumer should check the sequence of indices against the announced length. A capture can span pages if other events already occupy the queue. A page can also contain parts of several captures. A single destructive reader simplifies accounting because it can count all rows removed during the observation interval.

For a fixed revision, take counter differences between the start and end of the interval and retain the initial and final queue sizes.

```text
initial queued + change in generated
    = rows drained + change in lost + final queued
```

`generated` includes attempts to publish ordinary `emit` events as well as captured rows. `lost` counts events that could not enter the queue. `overwritten` counts private rows evicted before a trigger. An overwrite never reaches publication and belongs outside this equation. The separate `dropped` statistic concerns aggregate map updates.

The test `capture_survives_ring_wrap_and_exposes_partial_publication` in `crates/inference-programs/tests/recorder.rs` makes the distinction observable. It records positions 0 through 34 and triggers at 34. Three private rows were overwritten. The first drain returns exactly positions 3 through 34.

The test then publishes 255 single-row captures and attempts one two-row capture. Only one queue position remains. The reader eventually obtains index zero of a capture whose declared length is two. The record at index one, which contains the triggering observation, was lost. At that point the revision has generated 289 events. The earlier drain removed 32, the public queue contains 256, and one publication failed. The accounting closes exactly as `289 = 32 + 256 + 1`. Receiving a reason string alone would have been insufficient to establish that the reader saw the event that satisfied the condition.

## Testing the conditions and their cost

The offline driver `scripts/faults.py` supplies a valid observation followed by a modified observation to the existing replay interpreter. The reference row has width eight, position 11, next position 14, two matches, three predictions, three retained inputs and three callback attempts. Reducing callback attempts to one is a legal partial delivery. It produces no invariant capture.

Seven further cases independently change one field. They set the retained count to four, the match count to zero, callbacks to four, the next position to 15, width to two, production to zero or callbacks to negative one. Each case produces one anomaly and queues two records. The preceding valid row survives alongside the faulty row. These are deliberately injected scalar observations. They test detection at the program boundary without introducing a device fault.

On the GB10, `scripts/live14.py` issued a greedy priority-queue prompt on a one-slot Qwen4 DFlash2 service with context 4,096 and prefill chunk 512. Each measured call immediately followed an identical prime. The program remained attached across each pair. The following values are whole HTTP durations for the measured calls in the forward and reversed orders.

| Condition | Forward, ms | Reverse, ms |
| --- | ---: | ---: |
| Observer disabled | 486.19 | 488.62 |
| Invariant recorder armed | 499.68 | 486.34 |
| Gap triggers, drain after completion | 487.37 | 487.64 |
| Gap triggers, continuous drain | 494.70 | 487.34 |

All eight measured responses had 64 completion tokens and the same message digest prefix, `c577cc4f19eb8b95`. For each invariant-recorder pair, the prime and measured request together supplied 36 rounds. The program counted 248 evaluated rows, 118 rejected rows, 126 callback attempts and four uncalled outputs. The earlier identity holds across the pair, since `118 + 126 + 4 = 248`. Each request also produces a first token before the speculative loop. Adding those two initial tokens accounts for 128 total outputs.

The invariant recorder reported zero captures. The delivery recorder published two captures per pair with 36 rows and no loss. Inspection before the final drain found 36 queued records for deferred collection and zero for continuous collection. The measurements establish that both collection paths worked on this workload. Two timed calls per condition cannot resolve a small overhead reliably. The host's `elapsed_us` field covers the round through the callback loop. `control_ns` covers a shorter planning interval. Neither is an isolated GPU timing measurement.

## Verification and source

From the repository root, run the following checks with the parser dependencies and Rust crates available locally.

```sh
node tools/decoding-compiler/programs.test.mjs
cargo test --locked --offline -p inference-programs --test recorder
python3 ttmp/2026/12/19/DC-014*/scripts/faults.py
```

Review `cancel_and_replace_discard_private_history` as well as the overflow test. The former records an old request, replaces the attachment, drops a new request before its trigger and verifies that a later capture contains only its own row. When investigating a live revision, drain it before replacing its name. The operator commands in `crates/inference-programs/src/control.rs` address the current attachment. Unpublished rows from an older pinned request do not migrate to its replacement.

The implementation entered the branch in `b250014`. This report follows `research/decoding-compiler` at `d5e4754`. The ticket directory `ttmp/2026/12/19/DC-014--programmable-inference-diagnostics-and-flight-recording` contains the guide, `reference/01-diary.md`, the fault fixtures and the recorded Spark results in `scripts/results.txt`. The scalar captures explain the order of observed decisions and counts. Reproducing a model continuation still requires the original inputs, numerical execution mode and model state.

## Related reports

[[PROJECT REPORT - DC-009 - Sharing request state across inference hooks|Request-local state]] explains why histories from concurrent requests stay separate. [[PROJECT REPORT - DC-012 - Replaying inference decisions from a live Qwen4 server|The continuous trace experiment]] measures queue pressure, and [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round|the continuation study]] examines a class of physical differences that can pass every scalar bookkeeping check.
