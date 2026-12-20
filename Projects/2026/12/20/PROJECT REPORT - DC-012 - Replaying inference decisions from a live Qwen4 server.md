---
title: "Replaying inference decisions from a live Qwen4 server"
aliases: ["Programmable inference DC-012"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-012
---

# Replaying inference decisions from a live Qwen4 server

A Qwen4 server on the DGX Spark generated a 64-token answer to a programming question. The model reported 66 predictions, the server recorded 64 successful sends, and the operator collected 373 events. All three counts are correct. Each belongs to a different part of the computation.

DC-012 records enough information to reconstruct how a request progressed from its prompt to its last output. We can follow a decision made by a small program inside the inference engine, identify which work the GPU performed and check whether the recording is complete. We can then ask a separate question about the experiment itself. Were the requests used to compare two programs doing the same work under comparable conditions?

> [!summary]
> The feedback program chose four rows explicitly twice. The native scheduler had already chosen four on both occasions. A fixed-width program changed the first launch and reduced the total number of target rows from 124 to 76 on this prompt. All three requests returned the same text. In a separate benchmark, controlling prompt reuse reduced an apparent 10.29% advantage for a program delegating to the native scheduler to a difference of −0.01%.

## What a width decision controls

The workload asks Qwen4 to implement a stable priority queue in Python and provide tests. Formatting and tokenizing the request produces 36 prompt tokens. The experiment first runs the same request to populate the prefix cache. This cache stores model state after processing a known sequence of tokens. The next request can resume from that state when the prefix and execution settings agree. All three measured requests reused the entire prompt.

Processing the prompt is called **prefill**. Its final hidden state lets Qwen4 select the first output token. That token has a second role. It must be processed as an input before the target model can predict its successor. We call it the **anchor**. Its input position is 36 because the prompt occupied positions 0 through 35.

DFlash2, the draft model, proposes tokens that might follow the anchor. The target can evaluate the anchor and several of those candidates together. Each input produces one row of scores over the vocabulary. The number of input rows in this launch is the **verification width**. A width of eight contains the anchor and seven candidates.

In greedy decoding, the target selects the highest-scoring token in each row. The runner compares these predictions with the successive candidates in order. It accepts the matching prefix and emits the target prediction at the first mismatch. When all candidates match, the last target prediction supplies one additional token. Either way, a round with $m$ matches produces $m+1$ tokens.

This rule explains how a width-eight launch can produce only one usable token. A mismatch on the first candidate invalidates the assumptions under which the later rows were evaluated. The GPU has already done the work for those rows. An operator trying to reduce wasted computation needs to observe both width and progress.

## A decision has several observable values

The scheduler in `DflashRound::choose` in `crates/cuda/src/host.rs` computes a native width from proposal availability and recent matches. A program attached to `select_verify_width` can delegate to that choice or request a specific width. The runner supplies the set of eligible actions. The interpreter records the action that survived this check. The runner then restricts the launch to the rows that fit before an indexer transition, where attention processing changes mode.

The recording distinguishes four quantities.

| Field | Question answered |
| --- | --- |
| `native` | Which width would the built-in scheduler choose now? |
| `proposed` | What did the active program request? Zero denotes delegation. |
| `applied` | Which eligible width did the runner accept as its request? |
| `width` | How many rows actually entered the target launch? |

`Session::select` in `crates/inference-programs/src/lib.rs` publishes `width_decision` after resolving the action. This lets the observatory monitor a live selector without competing for control of the same hook. The observer also records whether proposal scores were available. If no selector requested the score computation, the timeline labels the scores unavailable. Treating the zero placeholders in that case as measured confidences would change the interpretation of the trace.

```mermaid
flowchart TD
    A["Prepared request and pinned programs"] --> P["Restore prefix and finish prefill"]
    P --> D["Anchor and available draft rows"]
    D --> W["Native width and program proposal"]
    W --> E["Resolve eligible action and clip launch"]
    E --> V["Target predictions and accepted prefix"]
    V --> S["Offer outputs to the service"]
    S --> R["Resolve round and update program state"]
    R -->|Continue| D
    R -->|Finish| F["Publish route totals and completion"]
    W -.-> T["Bounded queue for the trace revision"]
    V -.-> T
    S -.-> T
    R -.-> T
    F -.-> T
    T --> C["One collector writes ordered JSONL pages"]
    C --> L["Timeline, replay and comparison"]
```

The dotted edges show selected observation points. The observer in `tools/decoding-compiler/programs/observatory.ts` also records request admission, prefill, draft availability and individual predictions. Each handler publishes a sequence of scalar fields. The collector records the field names in the manifest so the reader can associate each number with its meaning.

## Reconstruct the decision at position 61

The feedback controller in `tools/decoding-compiler/programs/feedback.ts` remembers the number of matches in the previous completed round. It requests four rows after a round with no matches. It delegates on the first round and after any positive match count. The distinction between the first call and zero matches matters because the request starts with no observations.

The following rows come from the measured feedback request. The moving average is the value available to the scheduler before the launch. The printed values are rounded.

| Position | Moving average | Native | Proposed | Applied | Rows | Matches | Produced | Callbacks | Next position |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 57 | 2.23685 | 8 | 0 | 8 | 8 | 2 | 3 | 3 | 60 |
| 60 | 2.16580 | 8 | 0 | 8 | 8 | 0 | 1 | 1 | 61 |
| 61 | 1.51606 | 4 | 4 | 4 | 4 | 3 | 4 | 4 | 65 |
| 65 | 1.96124 | 4 | 0 | 4 | 4 | 3 | 4 | 4 | 69 |

At position 60 the target rejects the first candidate. The round produces a single replacement and advances to position 61. The runner updates its estimate of recent acceptance using

$$
a_{t+1}=0.7a_t+0.3m_t.
$$

Substituting the observed values gives $0.7 \times 2.16580 + 0.3 \times 0 = 1.51606$. Eight rows are available. At that availability, the native rule selects four when the moving average is below 2.15. The feedback handler has also observed zero matches. It explicitly requests four.

The corresponding native trace records a proposal of zero. The comparison therefore reports a proposal difference at position 61. Both launches used four rows. At position 65 the feedback rule delegates again because the previous round matched three candidates. The moving average still lies below the native threshold. Four rows run again.

The reader implements the feedback rule independently. Its essential loop is small.

```text
previous_matches = unknown
for each verified decision and resolution in request order
    proposal = 4 if previous_matches equals 0 else 0
    if proposal is positive and fits the available rows
        applied = proposal
    else
        applied = recorded native choice
    compare proposal and applied with the recorded decision
    previous_matches = resolution.matched
```

The replay matched all 18 decisions. At position 84 the program again requested four explicitly, with the same outcome as delegation. These observations explain why the two traces have the same sequence of applied widths despite different proposals.

The reader uses the recorded native choice and observed histories. Evaluating a different rule on those histories can identify its first disagreement. Once the alternative changes a launch, it may also change the next anchor, the accepted prefix and subsequent proposal availability. Measuring the later effects requires another execution.

## Follow the last two predictions

The last feedback launch begins at position 93. All seven candidates match. The target produces eight outputs and advances its position to 101. Only six more outputs fit the 64-token request limit. The callback loop ends after the sixth.

The runner publishes `sample_end` for every produced prediction before the callback loop. Including the first prediction from prefill, the recording contains indices 0 through 65. That accounts for the two extra predictions. The same launch has eight retained inputs, eight produced outputs and six callbacks. Requiring equality of all three fields would incorrectly reject this trace.

In `crates/serve/src/lib.rs`, the service checks for cancellation and stop tokens and tries to send each accepted ID into the response channel. It publishes `delivery` after a successful send. The 64 sends provide 63 successive time intervals. Their nearest-rank 95th percentile in this request was 28.301 ms.

The HTTP collector uses another clock. It timestamps nonempty content chunks as they arrive and hashes the concatenation of their text. A content chunk can represent multiple model tokens. The service interval describes progress inside the server. The client interval includes formatting, buffering and transport. A send does not acknowledge consumption by the client.

## Decide whether a timeline is usable

A request receives a snapshot of the attached programs at admission. The snapshot gives the worker the revisions and request-local state that belong to this request, even if an operator subsequently replaces a program. The trace revision owns a bounded event queue. Its sequence counter advances on every attempted emission, including emissions that arrive when the queue is full.

`capture.py` launches one HTTP request and drains the trace through the local operator socket. A drain removes up to 32 events. A second reader running `watch` on that same attachment would consume part of the evidence. The collector instead writes a start record, a series of event pages in receipt order and a final record after the request and remaining drains finish. Multiple readers can use this file without affecting the measurement.

Let $Q_0$ and $Q_1$ denote queue occupancy at the beginning and end, $G$ the increase in attempted emissions, $D$ the number drained and $L$ the increase in the loss counter. After the producer stops,

$$
Q_0 + G = D + L + Q_1.
$$

The collector requires an empty initial queue. The feedback capture had $G=D=373$ and $L=Q_1=0$. Its 373 events include 167 expert records, 66 predictions, 64 sends, 19 draft events, three records for each of 18 rounds, and the admission, prefill and completion records.

A balanced equation can still describe a lossy run. `Capture.close` treats losses or undrained records as incomplete. The reader also checks revision continuity, sequence order, request identity, the final output digest and agreement between the server's usage and the recorded prefill. A missing final record remains visible while a live capture is still in progress.

`Capture.join` checks that the decision, verification and resolution agree on position and occur in the expected order. Each next draft must describe the position reached by the preceding verification. The reader checks that the applied width became the requested width, that retained inputs equal matches plus one, and that the callback count fits both the output count and the remaining budget. These checks detect inconsistent records even when the total number of events is plausible.

## What survived the queue limit

The observer filters expert records to layer zero. Each processed row selects eight experts, so summing the assignment counts over the layer provides an independent row-count check. The feedback request processed 124 rows and reported $124 \times 8=992$ assignments. These totals summarize a request. They cannot attribute a particular expert's work to position 61.

| Policy | Rounds | Target rows | Layer-zero assignments | HTTP time | Service send gap p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 18 | 124 | 992 | 491.46 ms | 28.347 ms |
| Feedback | 18 | 124 | 992 | 491.71 ms | 28.301 ms |
| Fixed four | 19 | 76 | 608 | 461.70 ms | 24.558 ms |

Fixed four changed the first launch at position 36 from eight rows to four. It required an additional round and processed 48 fewer target rows. The three requests returned the same content digest, 64 completion tokens and a length finish. A single observation per policy on this prompt cannot establish a general latency advantage.

The full expert observer exposed a different constraint. The GPU accumulates route counts and the host publishes many events together at request completion. Each full recording attempted 4,566 emissions. With no reader until completion, 256 remained and 4,310 were lost. In one continuous trial the collector managed to free a single page during publication. It drained 288 events in total and lost 4,278. The queue equation balances in both cases. Neither recording contains enough information to reconstruct every assignment.

Two measurements per mode gave mean HTTP durations of 490.866 ms detached, 489.489 ms with aggregate counters, 490.201 ms with the undrained queue and 490.485 ms with continuous draining. The counter handler itself averaged 0.292 ms of interpreter time. That measurement excludes the GPU reduction and the collector. The small panel cannot resolve a submillisecond difference in end-to-end cost. It does establish that a continuously running reader can lose most of a concentrated burst.

## Audit the benchmark denominator

The second reader in `observatory.py` reduces the archived DC-011 workload panels independently of their original analysis. It groups requests by workload ID and traversal direction, requires all six experimental configurations in each group and excludes the designated warmup or priming phases. The 13 workloads in two directions yield 26 matched groups and 156 measured requests per panel.

For each configuration the pooled rate is the sum of completion tokens divided by total elapsed seconds. Every configuration generated 1,456 tokens in each panel. Two configurations used the native scheduler. The label `base` denotes the engine without an attached width policy. The label `native` denotes a loaded program that delegates to the engine.

| Measurement | Full hits, base | Full hits, delegated | Base tokens/s | Delegated tokens/s |
| --- | ---: | ---: | ---: | ---: |
| Original pilot | 13 of 26 | 26 of 26 | 96.778 | 106.736 |
| Primed immediately before each measurement | 26 of 26 | 26 of 26 | 105.394 | 105.387 |

In the original pilot, none of the 26 groups had equal cached lengths across all six configurations. In the primed panel, all 26 did. The apparent 10.29% gain for delegation disappeared when prefix reuse was controlled. Output identities agreed with ordinary decoding in both panels. This is why the benchmark reader retains cache evidence even for identical answers.

## Reproduce the analysis

Run these commands from `/home/manuel/code/others/llms/lunatic-local`. They read archived files and require no model.

```bash
tool=tools/decoding-compiler
ticket=$(echo ttmp/2026/12/19/DC-012*/scripts)
logs=$ticket/captures
python3 -B "$tool/observatory.py" timeline "$logs/feedback.jsonl"
python3 -B "$tool/observatory.py" compare "$logs/native.jsonl" "$logs/feedback.jsonl"
python3 -B "$tool/observatory.py" compare "$logs/native.jsonl" "$logs/four.jsonl"
python3 -B "$tool/observatory.py" panel ttmp/2026/12/19/DC-011*/scripts/paired.jsonl
python3 -B "$ticket/reduce_overhead.py"
(cd "$tool" && python3 -B -m unittest test_observatory)
```

The tests remove individual records, change selector revisions and proposals, and alter a delivery index. They also compare independently computed benchmark rates with the original reports. The full-pressure files contain only counter or expert data. Use the accounting reducer for them and the three named policy captures for the timeline.

The source checkout for this report is `d5e4754` on `research/decoding-compiler`. The ticket `ttmp/2026/12/19/DC-012--live-inference-observatory-and-benchmark-replay` contains the guide, diary, captures and `scripts/results.md`. Its live workload uses one Qwen4 CUDA slot on GB10, DFlash2, FP8 key/value storage, a 4,096-token context and a prefill chunk size of 512. The archived manifest identifies the measured binary and configuration files. It does not hash the complete model weights.

At position 61, the feedback program responded to a zero-match round at the intended time. It made the same choice the engine would have made independently. Establishing both facts required recording the proposal, the native decision and the applied width at the same position. Measuring the cost of that choice required another observation, the number of prompt tokens the engine actually reused.

## Related reports

[[PROJECT REPORT - DC-009 - Sharing request state across inference hooks|The feedback controller]] defines the state update at the end of a round. [[PROJECT REPORT - DC-011 - Choosing verification width from confidence and expert history|The held-out study]] applies the cache control and timing checks to 14 configurations. For a suspected failure with too many events to retain continuously, see [[PROJECT REPORT - DC-014 - Recording the rounds that precede an inference failure|conditional recording]].
