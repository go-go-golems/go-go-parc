---
title: "Streaming code and verification events in Relay"
aliases: ["Programmable inference DC-023"]
tags: [project, project-report, inference, relay, observability, speculative-decoding]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "3fbb04c"
source_ticket: DC-023
---

# Streaming code and verification events in Relay

The prompt was “make a little sudoku game”. The assistant wrote one sentence, then the chat stopped changing. The Events pane showed a series of verification rounds with identical timestamps. A later attempt produced a working game whose first model call consumed 5,367 output tokens.

The source of the game explains the pause. Qwen generated the HTML inside the `code` argument of `create_artifact`. The server waited until it could parse that argument and the enclosing function before reporting a call. A second dependency made the delay visible in the measurements. The server used the same output callback to collect events from the inference program. While Qwen wrote the function arguments, the events accumulated on the server.

This report follows one invocation from the Qwen token decoder to a working browser application. [[PROJECT REPORT - DC-022 - Editing and measuring live inference programs in Relay]] describes program publication, revision selection and project file permissions.

## What the browser can observe

An **invocation** is one model generation. A **turn** includes every invocation required to answer one user message. When an invocation requests a tool, the next invocation receives the assistant's call and the corresponding tool result. The workbench pins the selected inference mode across the turn. Each invocation has its own sequence of events, counters and completion record.

A **verification round** is a speculative decoding operation. The inference program observes the number of positions evaluated, the number matched and the elapsed time. The round count and the token count use different units. One round can advance generation by several positions. A fragment of decoded text can also span token boundaries when the decoder is waiting for a complete UTF-8 character.

These distinctions determine what the interface should display. The tool card can display a growing string. The chart can plot completed rounds. The worker supplies its final token counts and execution time at completion. While that invocation is running, the throughput field cannot yet include it.

![A growing HTML argument and the verification rounds received while the model was writing it](_assets/dc023-live-code.png)

## Reading the stream before a call is complete

The Qwen chat state machine in `crates/serve/src/http.rs` recognizes the start, body and end of a function call. During the body, `Utf8Decoder` yields text suitable for display. The decoder still appends that text to `tc_buf`. At the end, `parse_tool_call_markup` in `crates/serve/src/qwen4_chat.rs` reads the function name and parameter values. It attempts JSON decoding on each value and falls back to a string. That conversion requires the complete parameter.

The private `ChatSink` interface lets the programmable endpoint observe the body as the decoder fills the buffer. The standard chat callbacks continue to receive complete calls. In `crates/serve/src/http/inference.rs`, `InvocationSink` emits a `tool.delta` record for each available piece, drains pending program events and uses the existing bounded server-sent event writer. The receiver checks the invocation ID and consecutive sequence numbers.

```text
Qwen token decoder
    │
    ├── text.delta ──────────────────────────► assistant paragraph
    ├── tool.delta ──────────────────────────► escaped source in the tool card
    │      └── drain program.event ──────────► verification chart and event list
    ├── tool.call ───────────────────────────► parsed arguments on the same card
    ├── program.result ──────────────────────► program counters and loss fields
    └── inference.complete ──────────────────► usage, finish reason and GPU execution
                                                  │
                                          permission check
                                                  │
                                        browser tool execution
                                                  │
                                           next invocation
```

A fragment contains a `call_id`, a `first` flag and `text`. A split can occur inside a parameter name or inside the tag that closes the source field. The Relay reducer in `public/js/core.js` finds the field associated with the tool, remembers its starting offset and checks new input for a closing delimiter. It withholds a possible partial closing tag from the displayed source. This is a display operation. Only the parsed `tool.call` supplies executable arguments.

The distinction matters at the output limit. A partial JavaScript function can contain valid statements before the point of truncation. Running that prefix could change the workspace despite an incomplete request. The workbench leaves the source visible and marks the draft incomplete. In Ask mode, only a complete proposal can produce an approval button. The browser creates the preview after approval.

![The Events pane shows tool fragments interleaved with round events](_assets/dc023-live-events.png)

## Measuring latency from the browser

The test selected Trace and Ask in Chromium, submitted the same prompt, observed the first HTML in the source card and waited for the first approval button. The timer started immediately before submitting the prompt. Each row below describes the first invocation of a separate browser session on the Spark. All three generated 5,367 tokens.

| Session | First observed HTML | Approval available | Verification events | Lost events | Dropped statistic updates |
|---|---:|---:|---:|---:|---:|
| Initial streaming test | 0.81 s | 30.82 s | 966 | 0 | 686 |
| YAML display test | 1.91 s | 32.22 s | 958 | 0 | 682 |
| Dock preservation test | 2.05 s | 32.75 s | 958 | 0 | 687 |

In the final session the browser displayed 2,831 source characters after 8.41 seconds. It had already received 225 round events. After 9.84 seconds the same card contained 3,451 characters and the event count had reached 266. No preview iframe existed at either observation. The application could display progress for about thirty seconds before it was ready to ask for approval.

The timings include scheduling, transport and browser observation. The sessions ran during development with different browser checks and cache histories. They establish the order of observable events. A claim about generation speed would require a controlled comparison with the old server.

## Why a complete event stream can have an incomplete histogram

The two loss counters describe independent operations in `crates/inference-programs/src/lib.rs`. Each program instance can queue 256 undrained events. `Stats::publish` increments `lost` when that queue is full. `Output::drain` takes the queued events so new records can enter. Repeated drains allowed the final session to deliver 958 rounds through the bounded queue.

`Stats::add` uses another budget of 256 distinct statistic entries. Counters and histogram entries share that allocation for the duration of the invocation. The sample Trace program observes elapsed microseconds grouped by verification width. Many distinct durations generate many distinct entries. An update to an existing entry can still succeed after the allocation is full. An update that requires a new entry increments `dropped`. Draining the event queue has no effect on these entries.

A latency median computed from the remaining histogram can therefore be biased toward values seen earlier. When all round events arrived, the operator can instead inspect the raw samples through **eval()**. The following expression checks how many rounds were recorded for each width in the selected Trace answer.

```js
const counts = {}
for (const round of env.inference.events("round")) {
  counts[round.width] = (counts[round.width] ?? 0) + 1
}
return counts
```

Select the same invocation when comparing a program result with individual events. The evaluator groups the selected answer's rows across its calls and includes an `invocation` field for filtering. The raw Events pane retains the latest 3,000 chat events, including text and tool fragments. The chart displays up to 500 recent rows. Those display limits are independent of the program's loss counters.

## Inspecting a result without interrupting the artifact

**Metrics → Results** groups the initial mode selection, each program result and the completion record by call. The same Relay YAML serializer used by browser tools formats the nested data. The existing highlighter distinguishes keys, strings and numeric values. The values retain their original units. For example, `run_us` measures worker service time in microseconds and `queue_us` measures the wait before service. The GPU execution object includes process-level graph counters, so a single receipt can show more than one request.

![An approved Sudoku application and its highlighted usage and GPU execution record](_assets/dc023-results-yaml.png)

Testing this view revealed a second issue. Rebuilding the dock detached a running preview iframe, unloading its document. Reconnecting the element could leave a blank preview. The dock now builds the destination layout while the previous layout remains connected. Chromium can move an existing view into the destination with `moveBefore`. The regression test marks the game's document, opens Metrics, expands the YAML and checks that the original marker remains. Reopening a previously hidden preview can still create a new browsing context. The saved artifact contains the source and version history. Transient game state belongs to the running document.

## The evaluator and the coding project

The original Relay scripts provide the dock, browser tools, versioned artifacts, chat cards, widget renderers and HTML viewer. The React views add the program editor, measurements, evaluator and comparison controls. The operator's `eval()` and the agent's `run_js` use the same disposable JavaScript worker with a copy of workspace data. The operator can return a widget specification and open it in a new tile. That tile records a snapshot. The live measurements view continues to follow incoming rounds.

![An operator evaluation and a chart detached into its own tile](_assets/dc023-tile.png)

A page operation passes through `server/turn.ts`. The browser executes the approved operation and returns the result to `/api/page-result`. The model can then request another action using the object ID. A separate project root limits the files available to the coding tools. The operator edits the inference programs. The model has no operation for editing its own inference sources.

The export test created a counter, requested an update and opened the exported HTML offline. Interacting with the counter verified that the exported viewer could run the saved application. The test also exercised an independent chart export. The live workspace stores conversations, versions and execution records in IndexedDB under the project identity. The earlier local-storage transcripts remain separate.

## Context allocation and reproduction

The Spark service advertises 204,800 context positions. The generation limit for each invocation is the smaller of the requested output allowance and the context remaining after the prompt and one reserved position. A coding session includes the tool schemas, project information, message history and earlier tool results in that prompt. The former 4,096-token output allowance was insufficient for the observed game even when there was ample context. The new default of 8,192 covers this example and matches the server's usual response allowance. Explicit chat settings remain in effect.

A separate test processed a 36,206-token prompt. The full 204,800-position limit has not been benchmarked. These measurements apply to the single-slot Qwen4 DFlash2 service with FP8 KV storage used for this work.

The checkout at `3fbb04c` contains the workbench instructions in `tools/decoding-compiler/workbench/README.md`. The test scripts and diary are under `ttmp/2026/12/20/DC-023--relay-workspace-and-javascript-for-inference/`. Run `scripts/01-relay.py` and `scripts/02-stream.py` with Python Playwright and a dedicated project on port 4175. The first checks tools, export and branching. The second records the pre-approval state, counts trace events and verifies the loaded document after changing views. Both tests require a live model, so the generated source and exact counts can vary.
