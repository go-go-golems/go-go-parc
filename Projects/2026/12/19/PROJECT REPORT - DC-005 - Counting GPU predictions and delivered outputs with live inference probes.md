---
title: "Counting GPU predictions and delivered outputs with live inference probes"
aliases: ["Programmable inference DC-005"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "0fdda54"
source_ticket: DC-005
---

# Counting GPU predictions and delivered outputs with live inference probes

A request for 64 tokens triggered 66 target sample events and prepared 19 drafts. Only 18 drafts reached verification. The response contained exactly 64 generated tokens. To explain these measurements, we need to identify which component of the server owns each count and when that component can publish it.

> [!summary]
> A program attached to Qwen4 can aggregate measurements in the engine or emit selected observations to a local reader. A bounded event queue permits a slow reader to lose records without losing the corresponding histogram updates. The distinction is visible in both the execution model and a reproducible saturation test.

## Following a request through the queue

The HTTP service owns the request before a GPU worker begins processing it. A caller may disconnect during that interval. A probe placed only in the model's decoding loop can never account for a request removed from the queue.

In `crates/serve/src/http.rs`, construction of `QueuedGenReq` creates a request observer. Its program snapshot records which revisions apply. The request owns its start time and identity. Moving an item through the queue moves the owner of its eventual completion event. Dropping the request produces the end observation, including in the case where it never ran.

On the single-slot text path `drain_generation_queue` installs a scoped binding for the synchronous runner. The generation code acquires the same program revisions and request ID without looking up the current operator configuration again. The guard restores the previous binding on scope exit. A replacement submitted while a request waits therefore cannot silently change its measurements when execution starts.

The outcome attached to the final event describes this instrumented service path. In particular, a request with no recorded single-slot completion is distinguishable from a completed single-slot generation. More detailed attribution for other service paths requires instrumentation at their own delivery sites.

## Why there are more samples than delivered tokens

Prefill consumes the prompt and produces the first token. A subsequent speculative round consumes that token and a set of draft inputs. The target supplies a sequence of predictions. The verifier keeps consecutive matches and one correction, or one additional token if all drafts matched.

Suppose the first three proposals match and the fourth does not. The verifier has produced four tokens. If only two output positions remain, two reach the callback. The device has already completed the work by the time the host enforces that limit. The following three observables have different owners.

| Observable | Where the count becomes known |
|---|---|
| Produced IDs | Acceptance kernel result read by the runner |
| Callback attempts | Completion of the host delivery loop |
| Sent IDs | Successful delivery into the service channel |

An attempt can include an ID that causes a stop. A successful channel send still does not establish that the client displayed a particular character. An application measuring rendered text needs to instrument its decoding and output boundary.

A second detail explains the number of proposals. The DFlash2 runner prepares an initial proposal. Each verification launch also prepares another proposal for the next round. When the callback terminates the request, the prepared proposal can remain unused. On the measured path the relationship is one initial proposal plus one for each completed verification. It need not hold for a request satisfied by prefill.

## Write the question as a program

The `acceptance.ts` example records how many drafts match under each executed width. It also records the difference between the produced count and the number of callback attempts.

```ts
const hits = histogramMap("matches", "width", "matched")
const missing = counter("uncalled")
on("round_end", r => {
  hits[r.width].observe(r.matched)
  if (r.produced > r.callback_count) {
    missing.add(r.produced - r.callback_count)
    emit(r.width, r.produced, r.callback_count)
  }
})
```

An exact histogram uses integer values as bins. In a block with four inputs there are at most three draft matches. A histogram for width eight has a different support. Keeping separate histograms allows an operator to distinguish two explanations for a lower average match count. The draft may have become less accurate, or the controller may have chosen shorter blocks.

The update and event have different units. A single round with fifteen outputs and six attempts increments the counter by nine and selects one record for publication. Replaying 303 archived rounds gave 161 selected records and 883 uncalled IDs. The qualification suite deliberately exercises partial stops. Its event frequencies describe test coverage.

## What happens when the reader is slow

A program owns a bounded queue and its aggregate maps. Emission assigns a sequence number before checking capacity. A full queue increments the loss counter. The next successful insertion can therefore leave a gap in the observed sequence. The map update is independent of availability of an event slot.

The pressure test in `crates/inference-programs/tests/registry.rs` performs 303 updates with no reader until the end. The histogram contains 303 observations, the queue contains 256 records and the loss count is 47. These figures satisfy the accounting identity for the test. Lost events and dropped map updates have distinct fields because a high-cardinality map can also exhaust its own capacity.

The operator command `drain` consumes one page. The `watch` command repeatedly drains pages. Two watchers share a consuming queue. They will divide the records between them. A reader requiring an exact aggregate should inspect the corresponding map or arrange a single consumer. A page is removed under the statistics lock and formatted after releasing it. Inference does not wait for a watcher to read the page.

## Two experiments on Spark

The client in `scripts/live5.py` launched one-token and 64-token requests with separate observers for each lifecycle event. Every record of a request carried the same request identity.

| Observation | One token | 64 tokens |
|---|---:|---:|
| Prefill | 1 | 1 |
| Draft ready | 0 | 19 |
| Verification | 0 | 18 |
| Resolved sample | 1 | 66 |
| Round complete | 0 | 18 |
| Partial delivery | 0 | 1 |

The second request produced two IDs beyond the callback budget. The filtered observer selected exactly one record. The short request terminated after prefill. A single verification-based statistic would have omitted that entire request.

The timing experiment used the same warmed prompt in forward and reverse configuration order. Wall times in milliseconds were 503.12 and 499.87 with probes detached, 502.95 and 501.55 with a width counter, and 514.10 and 502.66 with event emission. The reader drained after each request. Two observations per configuration are insufficient for a precise overhead estimate. In particular the emission measurements exclude a continuously competing reader.

## Using the results

Start with the compiler commands in `tools/decoding-compiler/PROGRAMS.md`. Compile `acceptance.ts` and use the Rust replay example to inspect the historical aggregate before attaching it to a live server. When interpreting a live record, check revision, hook, request identity and loss counters together. These measurements provide a baseline for a more consequential experiment. A program can now observe which decision the engine made before it is authorized to choose an alternative.

## Source and further reading

The source for this study is `/home/manuel/code/others/llms/lunatic-local` at `0fdda54` on `research/decoding-compiler`. The ticket at `ttmp/2026/12/19/DC-005--programmable-observability-and-inference-tracing` contains the implementation guide, diary and reproducible exercises. The preceding report is [[PROJECT REPORT - DC-004 - Loading an inference probe into a running Qwen4 server]].
