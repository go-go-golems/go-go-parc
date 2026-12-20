---
title: "Composing model calls with typed inference functions"
aliases: ["Programmable inference DC-021"]
tags: [project, project-report, inference, compiler-toolkit, python]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "e8f736e"
source_ticket: DC-021
---

# Composing model calls with typed inference functions

The first request in the DGX Spark experiment asked Qwen4 to write a Rust function that squares an `i32`. The model returned 25 tokens. The second request repeated the question, reused all 46 prompt tokens and produced the same text. The client then read a counter from that second request, selected a different inference mode and sent the draft back for review.

The application made two function calls. One asked for a draft alone. The other asked for a draft and a review. The inference server therefore handled three independent requests, each with its own measurements.

> [!summary]
> DC-021 lets an application define a sequence of model requests with named string inputs and a typed return object. A completed request can supply both the text and the measurements used to construct the next request. In the Spark test, 23 matched draft proposals selected `ReviewCode@14`. A separate counter confirmed that the server ran the intended version of the measurement program.

## What a function adds to a model request

The server already supports programs that run at selected points during inference. A **hook** identifies one such point. For example, `round_end` runs when the target model finishes checking a block of proposed tokens. A **mode** names a compatible group of programs. Selecting a mode establishes which handlers the engine will run for that request.

An **inference function** describes work across requests. It constructs prompts, selects modes, collects results and specifies the fields the caller receives. The function runs on the client. Each generation within it goes through the same `POST /v1/infer` endpoint available to a caller using the Python SDK directly.

A short Python loop would suffice for a single fixed request. A second generation introduces dependencies worth checking before either request runs. Does the selected mode report the counter that determines the next mode? Can both branches return the requested fields? Which text should become the second user message? The compiler checks the names and types involved in these decisions. The client supplies the values when the corresponding requests finish.

## Measure a quantity the next step can use

The application calls its first Rust answer a draft. The inference engine uses a draft model for a different job. In speculative decoding, that smaller model proposes several tokens at a time. The target model checks the proposed sequence and accepts a matching prefix. A verification round with three matching proposals contributes three to the field `matched`. The next round can add more. The first generated token can be selected directly after prompt processing, and the target can supply its own token after a mismatch.

The experiment uses a program called `ReviewStats`. It declares three counters and the parameter `tag`. Each request gets fresh counters. The parameter is fixed when a mode selects the program.

```text
program ReviewStats {
    param tag: u32 = 1
    counter sent
    counter accepted
    counter path

    on round_end(r) {
        accepted += r.matched
    }
    on request_end(r) {
        sent += r.sent
        path += tag
        return {sent, accepted, path}
    }
}
```

The three fields have different interpretations.

- `accepted` sums the matched proposal counts over the verification rounds. A value of zero is possible even when generation succeeds.
- `sent` counts token IDs the worker successfully passed to its output channel. The server may combine several IDs into a single piece of decoded text.
- `path` receives the configured tag once at request completion. This lets the experiment compare the version that ran on the server with the version the client requested.

The two modes in `scripts/review.inference` both use `ReviewStats`. `DraftCode` takes the default tag of one. `ReviewCode` supplies two. Both request streamed text and final metrics. The tag changes only the value reported at the end of the request. The measurement program leaves the model's token selection unchanged. A difference in text between the draft and the review could follow from their different prompts.

## Write a two-stage function

The fixture defines `Draft` for a single generation and `Revise` for a draft followed by a review. Here is the complete second function.

```text
inference Revise(input: string, instruction: string) {
    use DraftCode
    prompt {
        system "Write only Rust code."
        user input
    }
    generate draft {
        max_tokens = 32
        temperature = 0
        retry = 1
    }
    use if draft.ReviewStats.result.accepted > 0
        then ReviewCode else DraftCode
    prompt {
        system instruction
        user draft.text
    }
    generate revised {
        max_tokens = 32
        temperature = 0
    }
    return {
        original: draft.text,
        original_metrics: draft.ReviewStats.result,
        original_usage: draft.usage,
        text: revised.text,
        metrics: revised.ReviewStats.result,
        usage: revised.usage
    }
}
```

`input` supplies the programming task. `instruction` tells the model what to do with the draft. A quoted prompt value supplies literal text. A bare input name supplies the string passed by the caller. The compiler treats these forms separately so braces, quotes and keywords inside a caller's string stay part of the message.

The first `generate` binds a completed result to the name `draft`. The expression `draft.ReviewStats.result.accepted` reads one numeric field from that generation. The predicate compares it with zero to ask whether any proposed token matched. Both outcomes run the second generation. The choice determines which mode that generation uses.

The second prompt contains exactly two messages. The system message is the supplied instruction, and the user message is the complete draft text. The original prompt and the previous system message are absent. An author who wants to include either one must specify it in the second prompt.

```mermaid
flowchart TD
    A["Caller supplies input and instruction"] --> B["Generate draft under DraftCode"]
    B --> C["Collect draft text, metrics and usage"]
    C --> D{"Any matched proposals?"}
    D -->|Yes| E["Select ReviewCode"]
    D -->|No| F["Select DraftCode"]
    C --> G["Build prompt from instruction and draft text"]
    E --> H["Generate revised answer"]
    F --> H
    G --> H
    H --> I["Return both generations and their measurements"]
```

The return object keeps each generation's usage alongside its text and metrics. This avoids a frequent accounting error. The final response's token count covers the review alone. The application also spent tokens producing the draft.

## Resolve names before sending requests

The authoring command `node tools/decoding-compiler/inference.mjs FILE` produces a JSON document containing programs, modes and functions. `parseFunction` in `tools/decoding-compiler/functions.mjs` reads each function using the same scanner that recognizes program and mode declarations. `validateFunctions` then resolves references in execution order.

A reference to `revised.text` in the first prompt would require a result that does not exist yet. The compiler rejects this forward reference. It also rejects a numeric comparison against a histogram because the program returns an object for that field. For a conditional choice, it checks every possible mode. Removing `ReviewStats` from either branch would make `revised.ReviewStats.result` unavailable on that branch.

The compiler also handles **specialization**, which produces distinct compiled versions of one program when its parameters differ. The source always uses the name `ReviewStats`. The review step in the compiled document contains the following mapping.

```json
{
  "DraftCode": {"ReviewStats": "ReviewStats"},
  "ReviewCode": {"ReviewStats": "ReviewStats__2"}
}
```

Suppose the predicate selects `ReviewCode`. The `program.result` event identifies the installed program as `ReviewStats__2`. The client looks up that name, takes the associated object and makes it available as `revised.ReviewStats.result`. The mapping is explicit because the compiler owns the choice of installed names. A client guessing names from suffixes would depend on declaration order and naming conventions.

The compiler infers that both metrics objects contain numeric `accepted`, `path` and `sent` fields. Text fields have type string. Usage includes integer prompt, completion, total and cached token counts. `Functions.call` in `tools/decoding-compiler/inference_functions.py` checks the named arguments before making a request and checks the projected object before returning it to the caller.

## Keep the selected program stable

`Client.install` in `tools/decoding-compiler/infer.py` registers programs and publishes modes containing exact program references. It returns a mapping from each mode name to a particular revision. The function definitions remain on the client. The application supplies `base_url` and an authorized credential `token` separately from the compiled document.

```python
import json
from pathlib import Path
from infer import Client
from inference_functions import Functions

document = json.loads(Path("review.json").read_text())
client = Client(base_url, token)
pins = client.install(document)
runner = Functions(client, document, pins)

pair = runner.call(
    "Revise",
    input="Write a Rust function returning the square of an i32.",
    instruction="Return the corrected Rust implementation without commentary.",
)
```

A **pin** is a revision-qualified reference such as `DraftCode@13`. The runner copies the pins when it is constructed. An operator can subsequently publish a new version of `DraftCode`. The next step and any eligible retry still request the captured revision. If that revision is unavailable, the request fails. The caller can explicitly install a new document to choose different revisions.

Mode revisions and invocation IDs identify different things. A mode revision describes the installed configuration. An invocation ID identifies one execution with its own events, counters and result. Two invocations can use the same revision and share cached prompt state while retaining separate measurements.

## Decide when a result is complete

`InvocationStream::run` in `crates/serve/src/http/inference.rs` sends an `inference.start` record and then streams decoded text and program observations. After the worker finishes, the server flushes any remaining text, emits program results and supplies usage in `inference.complete`. The SDK checks that the records belong to one invocation and that sequence numbers start at zero and advance without gaps.

The function runner concatenates `text.delta` values without inserting separators. It reads the final `program.result` for each required program. An intermediate `program.event` may describe one verification round. Using that value as the final aggregate would omit the other rounds.

A transport interruption can occur after the program result but before the completion record. At that point the runner still lacks final usage. It discards the incomplete attempt and propagates the failure. In particular, the second prompt cannot receive a fragment of the first answer.

`retry = 1` permits one additional attempt only for a transport failure before the first stream event. Even `inference.start` closes that opportunity. A rejected HTTP request, an explicit generation error or a malformed result does not trigger another attempt. A failure before the client sees an event still leaves open the possibility that the server performed work.

For `Revise`, the draft allows two attempts and the review allows one. Each requests at most 32 output positions. The maximum requested output across attempts is therefore $2 \times 32 + 32 = 96$ positions. This bound excludes prompt processing and the additional rows evaluated during speculative verification.

Cancellation is cooperative. A caller can supply `cancelled=stop.is_set` when constructing `Functions`. The runner checks the callback between attempts, while processing events and before returning. Cancellation closes the active iterator. A pending socket read can delay the next check, so applications that require bounded waiting must also configure the client's timeout.

## Read the three Spark records

The driver first ran `Draft` alone, then called `Revise` with the same programming task. The following rows come from `various/spark.jsonl`. The run used temperature zero and a 32-token output limit for each generation.

| Invocation | Stage | Mode | Prompt | Cached | Sent | Matched | Tag |
|---|---|---|---:|---:|---:|---:|---:|
| 11 | Standalone draft | `DraftCode@13` | 46 | 0 | 25 | 23 | 1 |
| 12 | Draft in `Revise` | `DraftCode@13` | 46 | 46 | 25 | 23 | 1 |
| 13 | Review in `Revise` | `ReviewCode@14` | 61 | 0 | 32 | 28 | 2 |

Invocations 11 and 12 produced identical text fingerprints. The second request reused the prompt but still reported 23 matches and 25 sends for its own execution. Accumulating those counters across the two invocations would have produced 46 matches and 50 sends.

The predicate in `Revise` read 23 from invocation 12. Since $23 > 0$, the client requested `ReviewCode@14`. Invocation 13 reported the specialized program `ReviewStats__2` and tag two. The driver checked that the messages the client submitted for invocation 13 contained exactly the review instruction and invocation 12's text. These checks establish that the selected branch ran and received the intended draft.

For `Revise` alone, the client accounted for $46 + 61 = 107$ prompt tokens and $25 + 32 = 57$ completion tokens, totaling 164. The 46 cached tokens are already included in the prompt count. Subtracting them would answer a different question about how much prompt processing remained.

Dividing the 23 matches by 25 sends would give 92 percent. That number cannot establish the probability that a proposal was accepted. The denominator for that calculation is the number of proposed tokens, which this program never recorded. Likewise, the 32-token review reached its output limit. The experiment neither compiled the generated Rust nor tested whether the review improved it. Evaluating this routing rule would require comparing it with fixed modes on programming tasks with executable tests.

## Verify the result

The compiler and function parser were committed at `2d99512`. The Python runner and Spark fixture are in `e8f736e`. From the repository root, run the following checks.

```sh
node tools/decoding-compiler/functions.test.mjs
python3 -B tools/decoding-compiler/test_inference_functions.py -v
```

Three parser tests and ten Python tests passed. The deterministic cases cover both routing outcomes, a missing result, stream identity changes, a sequence gap, retries and cancellation. The Spark run exercised the positive branch. Its driver, `scripts/live21.py`, compares the returned text with the joined stream deltas. It checks the metrics and usage against the records retrieved through `client.invocation(id)`.

The source, driver, diary and measurement file are under `ttmp/2026/12/20/DC-021--programmable-orchestration-and-inference-functions`. Compile `scripts/review.inference` to `review.json` and place it with `live21.py`, `infer.py` and `inference_functions.py` on an isolated server with the programmable inference API enabled. Run `python3 -B live21.py BASE_URL SYNTHETIC_TOKEN review.json` with a test credential authorized to install the document. Compare the selected modes, result names and counters. Invocation numbers and revision numbers belong to that server's lifetime.
