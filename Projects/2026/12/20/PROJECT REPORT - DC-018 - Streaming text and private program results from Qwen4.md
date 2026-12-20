---
title: "Streaming text and private program results from Qwen4"
aliases: ["Programmable inference DC-018"]
tags: [project, project-report, inference, compiler-toolkit, http]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "20a9d47"
source_ticket: DC-018
---

# Streaming text and private program results from Qwen4

Two clients submitted the same prompt to the same Qwen4 server. Each received the same 32 generated tokens as measured by its usage record, and the two decoded strings had the same digest. One caller received an additional 32 records, each carrying the ordinal of a token delivered by the worker. The other received no such records. The callers had selected different revisions of the same named inference mode.

The difference illustrates the contract of the programmable inference endpoint. Its unit of execution is an *invocation*. Each invocation combines one generation, a set of authorized programs, a stream of observations and a final set of measurements. A caller can identify the exact deployment that produced a result and inspect the measurements after closing the stream.

> [!summary]
> DC-018 adds a loopback HTTP API, an operator-controlled access policy and a Python client. The implementation uses the existing generation queue and the single-slot Qwen4 CUDA runner. On a DGX Spark, inline and resident observers preserved the baseline text. Concurrent clients received separate events. Closing the response during generation stopped the test request after one delivered token. A new invocation then returned the complete baseline again.

## A request with two kinds of output

The model computes token IDs. The tokenizer converts those IDs to bytes, and an incremental decoder assembles text. An inference program observes values at particular points in the computation. Its output consists of numeric records or final aggregates. A measurement can describe a speculative verification round that produced several tokens, or it can describe preparation before the first token exists.

This distinction rules out an interface that associates exactly one observation with each piece of text. A server-sent events connection can carry records of different types, with one sequence number for each record it delivers. The type identifies how to interpret the payload.

| Record type | What the reader learns |
|---|---|
| `inference.start` | Invocation identity, loaded model and the exact program references |
| `text.delta` | Newly available decoded text |
| `program.event` | A value emitted by a specified program at a hook |
| `program.result` | Final aggregates, execution counts and loss information |
| `inference.complete` | Token usage, worker timing and the selected mode revision |
| `inference.error` | The worker did not complete generation successfully |

The stream's `seq` starts at zero. A program also has its own observation sequence. The former counts records sent to the caller. The latter describes attempted emissions in the interpreter. A complete transport sequence can coexist with dropped internal observations. The program result reports the loss explicitly.

## Establishing authority and ownership

The server enables the additional endpoints when the operator passes `--inference-access FILE`. The supported configuration is a loopback listener, a Qwen4 safetensors model on CUDA and one execution slot. Text generation uses reasoning disabled. The access document contains operator credential digests, a mapping from client credential digests to permitted mode names and a capacity chosen for the deployment.

The server reuses the bearer credential calculation from the existing decoding profile implementation. The identity stored with a summary is the digest associated with that request. A second client authorized to invoke the same mode does not acquire access to the first client's summary.

A grant to a mode name authorizes the published revisions of that name. In the test, both clients had permission to invoke `Audit`. Selecting `Audit@2` requested an observer installed by the operator. Selecting the bare name after publication of `Audit@3` requested a collection with no observer. The operator therefore controls which collections can be used under a grant. A client that must reproduce an experiment should retain the exact reference returned by publication.

| Operation | Authority required |
|---|---|
| Register or remove programs and publish or retire modes | Operator |
| Submit inline definitions or an arbitrary list of program references | Operator |
| List modes and invoke a named revision | Operator or client with a grant for that mode |
| Run a warmup and read detailed GPU execution telemetry | Operator |
| Read a retained invocation | The caller that submitted it |

The policy governs the new service. Existing chat and decision endpoints continue to use their own access rules. The policy is loaded at startup. The SDK uses HTTP on the intended local connection. These choices matter when deciding where to expose the server.

## How the invocation reaches the GPU

The HTTP handler parses an input string or an array of text messages, resolves the sampling parameters and prepares the model prompt with the existing tokenizer. It derives the remaining output budget from the model context after tokenization. The catalog binds the requested programs before work enters the queue.

The binding creates two objects. The worker receives a `Request` that contains the interpreter session. The HTTP task retains an `Output` handle referencing just the invocation's private program instances. The previous report describes the reason for this separation in [[PROJECT REPORT - DC-017 - Keeping inference programs resident across requests]].

```mermaid
sequenceDiagram
    participant Client
    participant HTTP
    participant Queue
    participant Worker
    participant Stats as Private program state
    Client->>HTTP: POST /v1/infer
    HTTP->>HTTP: Authorize and pin mode
    HTTP->>Queue: Enqueue prepared prompt and request
    HTTP-->>Client: inference.start
    Queue->>Worker: Transfer request
    loop While generating
        Worker-->>HTTP: Token ID
        Worker->>Stats: Record delivery and round observations
        HTTP-->>Client: Decoded text when available
        HTTP->>Stats: Drain available records
        HTTP-->>Client: Program events
    end
    Worker->>Stats: Final request_end observation
    Worker-->>HTTP: Completion signal
    HTTP->>Stats: Final drain and projection
    HTTP-->>Client: Program results
    HTTP->>HTTP: Retain caller-owned summary
    HTTP-->>Client: inference.complete
```

There is one engine lock. Separate clients can submit work concurrently, and their HTTP tasks can run concurrently. Only one generation at a time owns the model in this configuration. When a programmable invocation is queued, the worker uses first-in, first-out selection. This rule also applies if the server has enabled shortest-job scheduling for other work.

The first record confirms admission. It does not establish that the GPU is executing that request. The worker measures time waiting in the queue independently of the time spent running generation. A client measuring the interval from its own submission to the first text delta also includes transport, prompt processing and the time required to obtain decodable bytes.

## The terminal observation needs a completion signal

Consider a program that produces its only counter at `request_end`. The worker sets the number of delivered tokens using `Request::finish`. The destructor of the request then invokes the terminal handler. Reading the counter after the last token can be too early. At that point the worker may still be updating the request outcome.

The solution in `crates/serve/src/lib.rs` makes the ordering explicit. The worker owns a one-use completion sender in addition to the existing token sender. The essential operations are as follows.

```text
worker:
    run generation with the bound session
    finish request with sent count and outcome
    publish the number of cached tokens
    drop request to run request_end
    capture timing and permitted execution statistics
    signal completion

HTTP task:
    consume token IDs and drain available observations
    require successful completion from the worker
    flush remaining decoded bytes and observations
    project program results
    store final summary under the caller identity
    send the terminal usage record
```

The explicit signal carries success independently of the token channel. A closed channel could otherwise mean that the worker failed before producing a token, or that the model terminated immediately. A client that receives an interrupted stream cannot infer successful completion from the text prefix alone.

The timing of individual observations is less constrained. The worker can send an ID before the corresponding delivery callback records its observation. The HTTP task might initially find no observation and receive it at the next drain. The final drain after worker completion covers this case. To associate records with a particular token, include an index in the program output.

## A delivery observer with an independent check

The integration fixture uses a version-two bundle. The handler for `delivery_id` reads the zero-based delivery index and emits it. A channel definition gives that value the field name `n`. A second handler reads `request_end.sent` and adds it to the scalar counter `sent`.

The first three observations can be represented by the following values.

```json
[{"n":0},{"n":1},{"n":2}]
```

For a generation of length $N$, the expected sequence is the integer interval from zero through $N-1$. The test separately checks the count reported by the terminal handler and the number of token IDs consumed by the HTTP task. It also verifies zero loss. Counting decoded text deltas would be an incorrect substitute. One Unicode character can require bytes from several token IDs.

The existing interpreter bounds its per-program queue. The HTTP layer uses the server's bounded SSE sender, with a maximum of 128 pending frames and the existing send timeout. The generation worker does not wait for an HTTP write while holding the engine. The existing token channel can accumulate IDs up to the output budget. Slow consumers can therefore experience event loss even when every token fits in the request's generation budget. Accumulating a counter directly inside the handler avoids a dependency on how frequently the reader drains records.

The access document's capacity limits the admitted streams, the number of retained summaries and each resident revision table. The oldest retained summary leaves the table when a later completion needs space. The retained form contains final program records and the completion record. It omits the generated text and intermediate observations. An application that needs those values must consume and save them as they arrive.

## Results on the DGX Spark

The experiment used an isolated Qwen4 DFlash2 server with a context of 4,096 tokens, a prefill chunk of 512 and a single slot. The fixture compiled the observer as explicit JSON instructions to test the server independently of the new language frontend. The prompt occupied 35 tokens. All five completed requests returned 32 tokens.

| Invocation | Selection | Cached prompt tokens | Named events |
|---|---|---:|---:|
| 1 | Empty inline collection | 0 | 0 |
| 2 | Inline observer | 35 | 32 |
| 3 | Latest `Audit@3` | 35 | 0 |
| 4 | Pinned `Audit@2` | 35 | 32 |
| 6 | Pinned `Audit@2` after cancellation | 0 | 32 |

The two concurrent submissions were invocations three and four. Their event counts follow from their separate mode bindings. Each completed output had the same SHA-256 digest of decoded text. This comparison checks rendered text. A separate GPU study compares raw token IDs.

Invocation five used a different prompt and a larger output budget. The client closed the iterator after the start record and the next available observation or text delta. The worker's log recorded one generated token and a disconnected client. The next invocation produced the complete baseline with a fresh prompt evaluation. The number of tokens generated before cancellation depends on scheduling and transport. One token is the observation in this test.

The fixture also attempted an unauthorized registration, an inline submission by a client, a forbidden warmup, an ungranted mode, access to another client's summary, an inconsistent event schema and retirement of a program still referenced by a mode. It removed the published modes before retiring the component program.

## Using the result from Python

The SDK returns a generator. It checks the first record, the invocation identity, consecutive transport numbers and the terminal record. An application can process partial text immediately and wait for a final aggregate before starting another generation.

```python
from infer import Client

def generate(url, token, pin, prompt):
    client = Client(url, token)
    results = {}
    for event in client.infer(mode=pin, input=prompt, max_tokens=32):
        if event["type"] == "text.delta":
            print(event["text"], end="", flush=True)
        elif event["type"] == "program.result":
            results[event["program"]] = event
        elif event["type"] == "inference.complete":
            return event["id"], results, event["usage"]
```

If a caller exits early, it should close the iterator. A consumer that intends to route another request based on a result should inspect the aggregate's loss fields. The meaning of a partial measurement depends on the program collecting it.

At revision `20a9d47`, the practical starting points are `tools/decoding-compiler/INFERENCE.md`, `tools/decoding-compiler/infer.py` and `crates/serve/src/http/inference.rs`. The ticket includes `scripts/live18.py`, `various/spark.jsonl` and `various/cancel.txt`. The local verification covered thirty server library tests, thirty pure integration tests and three focused client tests.

The supported execution boundary remains one model slot. Preserving an exact mode across a queue and safely interleaving two independent model states are separate engineering problems. The former is exercised by the concurrent authorization test. The latter still requires proof of slot isolation before the server can support concurrent GPU execution for these requests.
