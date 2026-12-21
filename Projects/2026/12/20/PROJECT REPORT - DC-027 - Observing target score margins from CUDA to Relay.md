---
title: "Observing target score margins from CUDA to Relay"
aliases: ["Programmable inference DC-027", "GPU score probes in Relay"]
tags: [project, project-report, inference, speculative-decoding, cuda, observability]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "19d5f3b"
source_ticket: DC-027
---

# Observing target score margins from CUDA to Relay

In speculative decoding, a smaller draft model proposes a sequence of tokens. The target model evaluates several positions together in a **verification round**. Consider a greedy decoder that accepts a proposal only if it agrees with the target's highest-ranked token. In a four-position round, the target disagrees with the first proposal. The decoder delivers one token. How often were the two best candidates close in score?

The question has two possible populations. We can study decisions that led to a delivered token, or we can study the work the target model performed. The observation in DC-027 describes the second population. It includes all four positions. The later positions used a proposed continuation that the decoder subsequently discarded. Treating them as predictions on the accepted continuation would change the meaning of the measurement.

A **probe** is a read-only operation attached at a specified point in inference. This one runs on the GPU after the target computes its candidate scores. An operator writes the reduction, the boundaries of a histogram and a condition for sending individual observations. Relay, the interactive inference workbench, displays the distribution alongside the conversation.

> [!summary] What the measurements establish
> On the DGX Spark, a 32-token reply involved 33 projected rows. The worker reported their distribution and sent selected margins on the same HTTP stream as the text. With CUDA graph replay and all 33 margins included, the measured rate fell from 161.55 to 158.11 tokens/s. Direct and graph execution agreed across 54 completed request pairs on this counting workload.

## What is a close choice?

The target model projects a hidden vector onto its vocabulary. The resulting scores, called **logits**, form one row. A column identifies a candidate token. Within a row, order columns by decreasing score, using the lower token ID first on a tie. Write $z_{(1)}$ and $z_{(2)}$ for the two highest scores at distinct column indices. Their **margin** is

$$
d = z_{(1)} - z_{(2)}.
$$

The margin is always nonnegative for finite inputs. It can be zero even if the winning ID is deterministic. Consider four small rows. We use histogram boundaries of 0.25 and 1, and request an individual detail when the margin is below 0.25.

| Row | Scores in token ID order | First two IDs | Margin | Bin | Detail emitted |
|---:|---|---|---:|---:|---|
| 0 | 4, 8, 8, 2 | 1, 2 | 0 | 0 | Yes |
| 1 | 4, 3.75, 2, 0 | 0, 1 | 0.25 | 1 | No |
| 2 | 1, 4, 3, 0 | 1, 2 | 1 | 2 | No |
| 3 | 5, 2, 3, 1 | 0, 2 | 2 | 2 | No |

The first interval contains margins below 0.25, the second contains $0.25 \le d < 1$, and the third contains $d \ge 1$. The count vector is $[1,1,2]$. The strict predicate $d < 0.25$ selects only row 0. The table includes IDs to make the arithmetic checkable. Only the margin and its location leave the probe as detail.

The location of the computation matters. A later bias can reverse a ranking. A grammar mask can exclude the raw winner. A nonzero sampling temperature can give a lower-ranked candidate substantial probability. This probe measures score separation at the target projection. Estimating the probability of a wrong answer would require an outcome definition and labeled data.

## Writing and binding the observation

The complete example lives in `tools/decoding-compiler/programs/margins.inference`. A **mode** is a named composition of programs. The workbench publishes the file and makes its `ScoreMargins` mode available for selection in the chat.

```text
program ProjectScores {
  on before_sample(s) { s.temperature(s.temperature) }
}

program Margins {
  device counter rows
  device histogram gap(0.25, 1.0)
  on logits(r) {
    let d = margin(top2(r.values))
    rows += 1
    gap.observe(d)
    if d < 0.25 {
      emit closeChoice { row: r.row, gap: d }
    }
  }
}

mode ScoreMargins {
  use ProjectScores
  use Margins
  output text stream
  output closeChoice stream
  output metrics final
}
```

The supported execution path is a Qwen4 target in Hugging Face format on one CUDA device with one generation slot. The probe requires contiguous, finite 32-bit floating-point (FP32) score rows, at least two vocabulary entries and between one and `MAX_VERIFY_W` rows per head invocation. The current maximum is 32. Here the **head** is the projection that produces candidate scores, and a head invocation can evaluate several rows together.

`ProjectScores` preserves the requested temperature. Its presence tells the runner to use the programmed sampling path. That path produces a full row of scores even for greedy generation. The native fused greedy head can select a winner without storing such a row. The runner rejects a bare probe on that path with `logits probe requires materialized target scores`. A native sampled request already produces the required rows. When measuring probe cost on greedy requests, use `ProjectScores` in both arms to keep the projection constant.

The companion report [[PROJECT REPORT - DC-026 - Compiling read-only score reductions for Qwen4]] develops the row reduction in detail. The authoring compiler in `tools/decoding-compiler/rows.mjs` uses Compiler Toolkit to lower the observer. The boundary values are stored as the high and low 32-bit words of each binary64 value. For example, the two words of 0.25 are `[1070596096, 0]`. Each word survives JSON's numeric representation exactly. In Rust, `RowPlan::check` reconstructs the bits, requires finite strictly increasing edges and checks that the writes refer to the declared destinations. The server checks these conditions even for a caller that submits a serialized definition directly.

`Resident::compile` in `crates/inference-programs/src/catalog.rs` verifies the public interface. The row count is an ordinary counter. The histogram is a map indexed by bin number. The event schema adds the host's head ordinal to the declared row and margin. The complete field list must be `head, row, gap` in that order. A host instruction in the same program cannot also write either reserved aggregate. Composition admits one logits probe per mode.

This validation determines the memory budget. With $k$ boundaries, there are $k+1$ bins and one row counter. The per-program budget of 256 statistic slots therefore allows at most 254 boundaries. `Program::instance` reserves the slots before host handlers run. A host map with dynamic keys can then fill the remaining space without preventing the device totals from being returned.

## Counting rows during graph replay

The target score path begins in `Qwen4Cuda::launch_sampled_head`. The call to `launch_rows` follows the FP32 projection and precedes both the dense logit transform from [[PROJECT REPORT - DC-024 - Compiling inference programs to CUDA with CTK]] and the sampler. This ordering lets the same observation accompany two different sampling policies. It also means that an observer-local multiplication, such as `top2(r.values * 0.0)`, changes only the measurement.

```mermaid
flowchart TD
    P["Target projection"] --> R["Read each FP32 row"]
    R --> G["Top two scores and gap per row"]
    G --> F["Fold rows in order"]
    F --> C["Cumulative counts for this request"]
    F --> D["Selected details for this head"]
    D --> H["Copy to host memory when detail is enabled"]
    P --> M["Logit transform and sampling"]
    M --> S["Head completion fence"]
    H --> S
    S --> E["Publish ordered events"]
    C --> T["Read final counts at request end"]
    E --> A["Relay invocation"]
    T --> A
```

The diagram shows data dependencies. The operations execute in order on the same CUDA stream. A **fence** is a synchronization point at which the host can consume work submitted earlier to that stream. The worker already waits for the sampled IDs at each head or verification round. The detail page becomes readable at this same fence.

Two generated kernels in `crates/cuda/src/logit_jit/rows.rs` separate parallel computation from ordered updates. `reduce_rows` assigns a 256-thread block to each row. Each thread scans a disjoint subsequence of the vocabulary and retains its two best candidates. A candidate discarded locally has at least two candidates ahead of it under the same ordering. It cannot be one of the global top two. This fact permits a shared-memory reduction over the local pairs. The winning thread widens both scores to binary64 before subtraction, which avoids overflow when two extreme finite FP32 values have opposite signs.

`fold_rows` uses a single thread to process the resulting small array in row order. It counts each row, locates the first edge strictly greater than the margin and increments that bin. It also writes the selected row numbers and margins into a reusable buffer called the **detail page**. The following pseudocode specializes the fold to the example program.

```text
selected = 0
for row in projection order:
    d = summaries[row].gap
    increment_checked(state.rows)
    index = upper_bound([0.25, 1.0], d)
    increment_checked(state.bins[index])
    if d < 0.25:
        page.entries[selected] = (row, d)
        selected += 1
page.length = selected
```

The reset points differ. A CUDA graph records a sequence of device operations and their arguments for replay. The runner clears the cumulative state when binding a new request, outside that sequence. It writes the page length on every fold, including zero when no rows match. Replaying a graph twice thus adds two sets of counts. An empty second page cannot repeat the first page's details.

The distinction also determines the transfer size. With $m$ rows and detail enabled, the runner queues a fixed copy of $8(1+2m)$ bytes. One 64-bit word holds the page length. Each candidate detail occupies a row word and a margin word. A four-row head copies 72 bytes even if only one row qualifies. At the maximum width the copy is 520 bytes. The totals-only variant omits this per-head copy. For three bins, finalization reads another 40 bytes for the row count, saturation flag and three bin counts. These are payload sizes. They exclude launch latency, synchronization time and HTTP framing.

## Following one observation to the browser

The server assigns each model invocation an ID and pins its program revisions during admission. A revision identifies an immutable published definition within the running server. If an operator changes the boundaries during generation, the original call keeps its publication. `inference.start.probes` carries the descriptor, including the site, observer map, counter and histogram names, edge values, channel and threshold. The matching `program.result.probe` repeats it because the retained invocation API stores the results and completion record without the start record.

Suppose the four-row example above is the second completed projection in the call. The head ordinal is 1, and the matching detail is `{"head":1,"row":0,"gap":0}`. `Qwen4Cuda::completed_rows` counts completed heads, so graph capture does not advance the ordinal. `Session::publish_probe` appends the event to the program instance. The HTTP sink drains that queue as it sends text and partial tool arguments. A final drain before the result covers the case in which no additional text appears.

Transport sequencing records the order in which the client receives events. Multiple rows can become available at the same synchronization point. A client computing a time difference between those event arrivals would measure buffering and scheduling as well as any underlying GPU work.

The final record makes several independent claims.

| Field | Interpretation |
|---|---|
| `probe_complete` | Device totals were finalized without device saturation. If bins are present, their length and checked sum agree with the declared layout and row count. |
| `device_lost` | Number of details omitted from the device page. The current allocation covers every row in an admitted head. |
| `lost` | Number of events that could not enter the bounded host queue for this program instance. |
| `dropped` | Number of rejected host statistic updates, including attempts to allocate a new key after the slot budget was exhausted. |
| `saturated` | A counter reached its limit and an increment overflowed. The program-level flag can also describe host counters. |

A host test exercises the distinctions directly. It fills the 256-event queue without draining it, publishes a further event, injects two omitted device details and attempts to create 256 host map keys. Four statistic slots were already reserved for the probe. The result reports one lost host event, two device omissions and four dropped statistic updates. The device histogram still accounts for all 259 rows. This is a controlled test of the accounting logic. The CUDA implementation itself provisions a page large enough for all selected rows.

## Combining calls in Relay

A **turn** can contain several model calls. For example, the first call can ask Relay to run a tool and the second can interpret its result. The general widget binding `$results.Margins.rows` returns the most recent selected result. The distribution for a whole turn requires a different operation.

`src/probes.ts` in `tools/decoding-compiler/workbench` groups the selected invocations by program, exact revision, site and ordered edges. It accepts final rows from calls with a completion record, finalized device totals, safe integer counts and a conserved bin sum. The reducer preserves live details for a pending call and lists its ID. It excludes invalid totals. No numeric zero is substituted for an unavailable distribution.

The browser qualification uses two synthetic distributions with row counts taken from earlier DC-024 runs. The second call's page omits one detail by construction.

| Scope | Evaluated rows | Below 0.25 | From 0.25 to below 1 | At least 1 | Visible details |
|---|---:|---:|---:|---:|---:|
| Call 1 | 49 | 1 | 3 | 45 | 1 |
| Call 2 | 57 | 2 | 3 | 52 | 1 |
| Whole turn | 106 | 3 | 6 | 97 | 2 |

The share below 0.25 is $3/106$, approximately 2.83%. Counting visible details alone would give $2/106$. Using the latest result alone would give $2/57$. Both are wrong for the whole turn.

![Relay shows 106 evaluated rows, three small margins and two received details.](_assets/dc027-probe-aggregation.png)

The bars have equal visual width because each is a category. The first and last intervals are open-ended. Hovering a bar reports its count. Selecting call 1 changes the count vector to $[1,3,45]$. The Chrome test exported the full report and the selected chart, reopened each HTML file offline, checked their counts and detached the selected chart into a tile. The chart retained its revision, call scope, boundaries and loss caption. The test also verified that the synthetic prompt and reply were absent. Including the conversation is a separate export option.

## Quantifying the observation cost on the DGX Spark

The Spark experiment ran a Qwen4 HF target with a DFlash2 draft on one GB10. The private release binary contained the DC-026 device implementation at `0cc2691` and the DC-027 host changes at `abb767f`. It predates the subsequent sampler specialization. The worker used a 4,096-token context, a 512-token prefill chunk and one slot. The launcher ran a separate service for each execution policy. In **direct execution** the worker submits operations on each round. In **graph execution** the worker can reuse a captured sequence.

The prompt asks the model to list the integers from 100 through 200. A trace program requests width four when available and records the accepted count, callback count, position and width for each verification round. It records each delivered token ID independently. The driver limits timed replies to 32 tokens and checks output and round identity before comparing elapsed times. This experiment isolates the cost of observing one fixed computation. It does not estimate a rate across unrelated prompts or coding tasks. The workload distinction is developed in [[PROJECT REPORT - DC-025 - Measuring Qwen4 from verification rounds to a working program]].

Three controls help identify what the observer changes.

1. The unchanged-temperature program establishes the materialized greedy baseline. The totals variant adds the reduction and histogram. The detail variant adds a per-head transfer and conditional publication.
2. A zero multiplier in the observer makes every margin zero. Every evaluated position must then appear in bin zero and in the detail table, while the target continues to see its original logits.
3. Native sampled generation at temperature 0.7 uses the same seed in both arms. A separate attempt on the fused greedy path checks the materialization requirement.

The driver warms both members of each timing comparison, then runs each order three times. This repeats the six-pair protocol used in DC-024. The worker clock `run_us` covers execution and request finalization. The service reports queue time separately. The end-to-end clock starts before the local HTTP request and stops after consumption of the terminal event. Aggregate rates divide the total number of delivered IDs by the sum of times in the selected clock. The paired time difference subtracts the control time from the observed time within each pair. Its median need not equal the difference between two independently computed medians.

### A request with 33 rows and 32 deliveries

The first `warm-A` record in `06-graph.jsonl` contains one single-row projection after a 43-token prompt, followed by eight width-four verification rounds. The first and last rounds have the following values.

| Round | Position | Width | Matched proposals | Delivery callbacks |
|---|---:|---:|---:|---:|
| First | 43 | 4 | 3 | 4 |
| Last | 71 | 4 | 3 | 3 |

The request stopped at its output limit. The last round therefore delivered only three IDs. The worker made $H=9$ head invocations. Replacing each verification head's single-row contribution with its actual width $w_i$ gives the row count

$$
R = H + \sum_i (w_i - 1) = 9 + 8(4-1) = 33.
$$

The actual output count is $1 + 7 \times 4 + 3 = 32$. This example shows that a delivery limit alone suffices to separate rows from deliveries, even when every draft proposal matches. The device returned `{"gap":{"0":0,"1":0,"2":33},"rows":33}`. All margins were at least 1. The zero-multiplier run returned `[33,0,0]` with 33 ordered details and the same delivered IDs and verification rounds.

The first graph run spent 54.946 ms compiling the observer and 0.078 ms loading it. Capture and instantiation of the whole verification graph took 1.934 ms, with another 0.329 ms for upload and synchronization. The driver invoked `Margins@2`, switched to the all-tie probe, returned to `Margins@2` and republished the original program as `Margins@15`. Returning and republishing each reported zero compilation and load time. Reusing a plan does not reuse its accumulated observations. Both calls reported exactly 33 rows. A one-token request following a deliberately disconnected stream reported one row.

The native sampled and programmed sampled probes preserved the delivered IDs and rounds of their respective seeded controls. For native greedy generation without a materializing program, both workers logged `logits probe requires materialized target scores`. The HTTP caller saw the existing generic terminal error `generation did not finish`. An operator diagnosing that error needs the worker log.

### What the detail stream costs

The first paired trial exposed an experimental omission. None of the counting prompt's margins satisfied $d < 0.25$. The detail-enabled observer therefore measured the page copy and filter with an empty selection. It could not establish the cost of serializing events over HTTP. A second experiment changed only the selection threshold to $10^{39}$. The largest possible difference of two finite binary32 scores is less than $2 \times 3.403 \times 10^{38}$, so every row qualifies. This version retains the original score values and the same histogram edges.

Each timed reply from the observer produced 33 details. In the graph worker's initial `prime-Detail` call, the first projection gave a margin of 6.9044 score units. The first four-row verification yielded 10.3873, 12.6561, 6.4155 and 11.8110. The minimum, median and maximum across all 33 rows were 6.4155, 13.1960 and 16.6190. This distribution explains why the original threshold selected no rows. An operator interested in finer distinctions on this workload could use a preliminary recording to choose new boundaries and then evaluate them on fresh prompts.

| Execution | Observation | HTTP control tokens/s | HTTP observed tokens/s | HTTP rate change | Paired worker time change, median |
|---|---|---:|---:|---:|---:|
| Graph | Totals only | 162.21 | 158.84 | −2.08% | +4.050 ms |
| Graph | Filter enabled, no matches | 163.73 | 160.45 | −2.00% | +4.153 ms |
| Graph | Every margin | 161.55 | 158.11 | −2.13% | +3.994 ms |
| Direct | Totals only | 160.28 | 158.04 | −1.40% | +3.090 ms |
| Direct | Filter enabled, no matches | 160.57 | 155.83 | −2.95% | +4.136 ms |
| Direct | Every margin | 158.99 | 155.91 | −1.94% | +4.305 ms |

The paired worker differences for direct execution with the empty selection ranged from +3.574 ms to +15.519 ms. That largest result remains in the table's pooled HTTP rate. Six pairs per condition support a description of this workload. The differences between the totals and detail arms also include changes in machine conditions between separately primed experiments. Subtracting two rows of the table would give a poor estimate of the cost of one event.

Graph and direct execution agreed on all 54 completed request pairs, including delivered IDs, round positions, matched counts, delivery callbacks, usage, finish reason and the reported details. Each policy also had one deliberate disconnect and one rejected greedy request. Reconstructing the Relay input from the saved all-detail records gave 231 evaluated rows and 231 details across seven observed calls per worker. This replay groups calls from one worker at a time. Different workers can issue the same revision number for different source definitions.

## Reproducing the results

The checkout is `/home/manuel/code/others/llms/lunatic-local` on `research/decoding-compiler`. The device implementation is in `0cc2691`. The catalog and stream work is in `abb767f`, and the Relay implementation and browser fixture are in `19d5f3b`. The design, diary, raw measurements and reduction scripts are in `ttmp/2026/12/20/DC-027--program-gpu-probes-and-stream-metrics-into-relay`.

The following commands use the saved records and require no model. The Node examples use the repository's TypeScript-capable Node installation. The final command requires Python Playwright and the installed Google Chrome binary used in the browser experiment.

```sh
s=$(echo ttmp/2026/12/20/DC-027*/scripts)
node "$s/01-relay-merge.mjs"
python3 -B "$s/09-compare.py"
node "$s/11-replay.mjs"
(cd tools/decoding-compiler/workbench && pnpm run build && pnpm test)
python3 -B "$s/08-relay.py"
```

For the device experiment, `scripts/03-live.inference` extends the public example with controls and an all-tie probe. The checked-in `04-live.json` and `12-all.json` are the standard and all-detail deployments. The driver `05-live.py` starts a private worker using `target/release/lunatic-local`, the sibling model directories `../q4` and `../draft` and loopback port 18827. Run `graph` and `direct` as separate acquisitions on a prepared Spark, then repeat each with `--all-details`. The ticket index includes compiler and execution commands. The driver creates its own short-lived operator access file. It leaves the interactive workbench process alone.

A useful extension would record the decision to accept or reject each speculative position alongside a stable projection identifier. That would make it possible to compare the margin distribution over all evaluated rows with the distribution over the accepted continuation. The current probe deliberately counts the first population. Knowing which observations contribute to a statistic is a prerequisite for using it to evaluate a decoding policy.
