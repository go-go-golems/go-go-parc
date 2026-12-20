---
title: "Editing and measuring live inference programs in Relay"
aliases: ["Programmable inference DC-022"]
tags: [project, project-report, inference, relay, observability, speculative-decoding]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "f596a06"
source_ticket: DC-022
---

# Editing and measuring live inference programs in Relay

A coding assistant had read `sum.py` and was waiting for permission to change one line. The chat identified its inference mode as `Trace@48`. The selector at the top of the same window showed `Live @51`. Both values were correct.

An external editor had changed the program that reports speculative decoding measurements. The workbench had compiled and published the change while the first tool request was waiting for approval. The assistant still needed three more model calls to finish the task. All three used revision 48. The next conversation started on revision 51.

![An edit awaiting approval under Trace revision 48 while the next turn is set to revision 51](_assets/dc022-approval.png)

*Figure 1. The turn has completed two model calls. Its original mode appears above the file diff and again in the inspector. The editor shows the new field name `duration`.*

> [!summary]
> DC-022 brings a coding conversation, an inference program editor and a measurement inspector into one local application. A turn selects an exact resident mode once. Every generation in that turn retains the selection across tool results and human approvals. The same Relay widgets display assistant-provided data and measurements collected inside the engine. A DGX Spark experiment verified both paths and measured the effect of changing the verification width.

## The units of execution

A **turn** starts when a person submits a message. It ends when the assistant finishes its response, the person stops it or execution fails. A turn can contain several **invocations**. Each invocation submits one prompt and generation request to the inference server. It has its own input tokens, output tokens, queue delay, execution time and program state.

An invocation can in turn contain many **verification rounds**. During speculative decoding, a draft model proposes tokens. The target model evaluates a group of positions together. The engine determines how many proposals match and which tokens to deliver. It can then begin another round with an updated history.

These distinctions determine how the workbench records data. An approval delay belongs to a turn. The time a generation spends waiting for the worker belongs to an invocation. The width of a verification operation belongs to a round. A single duration or output count cannot describe all three.

The implementation supports a local operator, a separate coding project, text conversations with function tools, and the single-slot Qwen4 CUDA inference service with DFlash2. The project used in the experiment has two Python files. The program sources are ordinary `.inference` files on the workstation. The model runs on the Spark. The browser needs neither the model weights nor the operator credential.

## What a mode controls

A **hook** is a point in the inference engine at which a verified program can inspect a defined set of fields or request one of the supported actions. A **program** associates handlers with hooks. A **mode** names a composition of programs. A **revision** identifies a particular registration during a server process's lifetime.

The file `tools/decoding-compiler/programs/trace.inference` contains a useful controlled example. Both modes include `RoundTrace`. The second adds `Narrow` to request a width of four.

```text
program Narrow {
  on select_verify_width(r) {
    return pick(4)
  }
}

mode TraceFour {
  use RoundTrace
  use Narrow
  output text stream
  output round stream
  output metrics final
}
```

`Trace` leaves the choice to the native implementation. The two modes have the same observation code. The following excerpt shows the original event definition before the external edit in Figure 1.

```text
on round_end(r) {
  evaluated += r.width
  accepted += r.matched
  latency[r.width].observe(r.elapsed_us)

  emit round {
    position: r.position,
    width: r.width,
    matched: r.matched,
    elapsed: r.elapsed_us
  }
}
```

Each round contributes its width to `evaluated`, its number of matches to `accepted`, and one duration sample to the histogram keyed by width. The event describes that individual round. At `request_end` the program returns the counters and histogram. A caller interested in aggregate work can use the final result even when the caller does not display individual events.

Renaming `elapsed` to `duration` changes the event schema while preserving the computation of the counters. It is a useful test edit because the event schema identifies the program version independently of the generated text. The default chart uses `width` and `matched`, which remain present in both versions.

DC-019 describes the compiler in [[PROJECT REPORT - DC-019 - Compiling a typed language for inference hooks]]. The workbench calls the same `compile` entry point in `tools/decoding-compiler/inference.mjs`. It uses the document's modes and supplies its own conversation, tools and generation settings. A named inference function in the document has a separate client execution model, described in [[PROJECT REPORT - DC-021 - Composing model calls with typed inference functions]].

## How a save becomes a selectable revision

The browser and an external coding agent can edit the same file. A browser save carries the name, source and digest of the version from which editing began. The local service checks the digest before replacing the file. An external editor may also replace a file by renaming a temporary file into place. Watching the directory lets the service observe that operation as well as in-place changes.

```mermaid
flowchart TD
  A["CodeMirror save"] --> B["Check the source digest"]
  B --> C["Watched program directory"]
  D["External editor"] --> C
  C --> E["Compile changed documents"]
  E --> F["Register changed programs"]
  F --> G["Publish modes with exact program references"]
  G --> H["Update the active and previous source"]
  E --> I["Show a diagnostic for invalid source"]
  H --> J["Refresh the browser catalog"]
  I --> J
```

The local catalog in `workbench/server/catalog.ts` serializes scans and saves. It tracks the source on disk, the last successfully deployed source and one previous deployment. These can differ. An invalid save remains on disk for diagnosis. The operator can correct the text or restore the last working source. An unsaved browser draft stays separate if a different writer changes the file. The operator can compare the draft with the new disk contents before reloading.

![A diagnostic for the unknown hook with the working revision still selected](_assets/dc022-invalid.png)

*Figure 2. The test appended a handler for a nonexistent hook. The diagnostic identifies the file and source position. Restore returns the editor to a working document.*

Registering everything after every save would suffice for a demonstration with a short-lived engine. It would consume new entries for unchanged code in a bounded resident catalog. The publisher instead hashes each compiled definition and reuses the reference associated with an identical definition. A mode is identified locally by its name and ordered list of exact program references. If one dependency changes, only compositions that depend on the changed reference require a new registration.

The service updates the browser's current deployment after publishing the complete set for a document. The upstream API registers each dependency separately, so this is a local publication decision. Other operator clients can observe the individual registrations. Directory changes reach connected browsers through `GET /api/changes`. RTK Query then refreshes `GET /api/state`.

## Why an invocation pin alone is insufficient

The server holds the references needed by an admitted invocation. When Qwen4 emits a tool call and finishes generating, the server has finished that invocation. A person can spend several minutes reviewing the tool arguments. During that period there may be no GPU work associated with the conversation. The next model call still needs the same program definitions.

Resolving the latest mode name for each call would allow one answer to contain measurements from several revisions. Keeping every revision indefinitely would exhaust the engine's capacity. The service uses a reference count for the lifetime of the turn and retains the dependencies of each held mode.

```text
ref = selected exact revision
release = catalog.hold(ref)
try
    repeat within the generation budget
        response = stream one invocation using ref and the current history
        record invocation start, events, results and completion
        if response contains no tool calls
            finish the turn
        append the assistant's calls to history
        for each call in its original order
            inspect the action and apply the tool policy
            append the tool result with its call ID
finally
    release()
```

Reclamation starts with active deployments, previous deployments and held references. The publisher removes unused modes it owns, computes the program dependencies of the remaining modes, then removes unused programs it owns. The order matters because a resident mode names specific program revisions. The catalog test replaces the source twice while a turn holds the initial revision, then checks which mode and program become removable after release.

A pin selected in the interface fixes what the next submission will request. Only an admitted turn acquires the lifetime guarantee. A manually selected revision can become unavailable after further publications. A restart of the engine also creates a new revision namespace. Reproducing an experiment later requires the saved source and model configuration in addition to the recorded numbers.

## A structured tool call from the Spark

The original programmable stream delivered text and program records. The existing chat service already knew how to recognize Qwen tool calls. Reimplementing that parser in the browser would make its behavior depend on the model's presentation of delimiters and on how token chunks arrive. The Rust change in `crates/serve/src/http/inference.rs` uses `drive_openai_chat_stream_inner` to produce the same structured deltas that the ordinary chat path uses.

A content delta becomes `text.delta`. A parsed tool call becomes `tool.call` with a name, an arguments object and a call identifier derived from the invocation and call index. The stream assigns every record an invocation identifier and a consecutive sequence number. The following is an abbreviated example of the wire representation.

```json
{
  "type": "tool.call",
  "id": "37",
  "call_id": "call_37_0",
  "name": "read_file",
  "arguments": {"path": "sum.py"}
}
```

The service sends program records through the same response. A `program.event` represents a value emitted by a handler. A `program.result` contains the final value of one program and its loss indicators. An `inference.complete` records the generation's finish reason, usage, mode revision and worker timings. Sequence numbers describe delivery order within the invocation. Recovering physical hook execution times requires explicit measurements in the program.

```mermaid
sequenceDiagram
    participant B as Browser
    participant L as Local service
    participant Q as Qwen4 on Spark
    B->>L: Submit turn with Trace@48
    L->>Q: Invoke 37 with tools
    Q-->>L: Propose read_file and finish
    L-->>B: Request approval
    B->>L: Approve the read
    L->>Q: Invoke 38 with file contents
    Q-->>L: Propose edit_file and finish
    L-->>B: Display the proposed diff
    B->>L: Approve the edit
    L->>Q: Invoke 39 with edit result
    Q-->>L: Propose run_command and finish
    L-->>B: Request command approval
    B->>L: Approve the test run
    L->>Q: Invoke 40 with test results
    Q-->>L: Deliver final text and measurements
    L-->>B: Finish the turn
```

In `workbench/server/engine.ts` the client checks the invocation ID and sequence while consuming server-sent events. The turn runner checks that the start record names the selected revision. After a call-producing generation it appends an assistant message containing the calls and one tool message for each result. The `tool_call_id` links the result to the request. The local stream to the browser also carries permission requests, file differences and execution outcomes as newline-delimited JSON.

The browser uses Relay's `RunReducer` from `slop-computer/apps/relay` at revision `7d1ce04c`. The reducer maintains text segments and tool parts. A proposal, approval, execution and result update a single tool part. In `src/run.ts` the workbench also records the program data under each separate invocation. Regeneration adds an answer version. Branching copies the selected conversation prefix. Both operations preserve the information needed to inspect the earlier answer.

## The project that the assistant may change

The workbench separates program authorship from project editing. The human operator and the external coding session can change the inference files. The assistant running inside the workbench receives tools that operate on a separate project. `server/main.ts` checks the directory relationship at startup. The operator credential remains in the local service. The browser uses a fixed set of application routes.

The **Ask** setting requires a decision for each proposed tool call. The **Read-only** setting blocks commands and project writes. **Auto** permits both without individual approval. These settings apply independently of the selected inference mode.

An edit specifies an exact passage and its replacement. The service requires one match, constructs the proposed file and displays a line comparison using Relay's diff routine. After approval it checks that the original text is still current before installing the replacement. A command has different semantics. The service copies eligible project files into a disposable workspace and uses Bubblewrap to run the command with a separate network namespace and a clean environment. Writes made by that command disappear when the command exits. A persistent source change requires a file tool.

In the coding experiment the original implementation of `total(a, b)` returned `a - b`. The tests required `total(4, 3) == 7` and `total(-4, 3) == -1`. Before the edit, the same isolated test runner reported 1 and −7 respectively. The accepted edit changed the operator to addition. The subsequent `python3 -m unittest` result contained `OK`. The browser test checked the stored file and the actual command result independently of the assistant's explanation.

The supported setting is a private workstation and a trusted small project. The file filter excludes hidden paths, symbolic links, multiply linked files and selected sensitive suffixes. Ordinary source files can still contain private information. A model prompt can contain their contents, and browser history can retain excerpts and tool results. Projects that require external services or local dependency directories excluded from the snapshot will need a different test environment.

## Using the widget language to measure the engine

Relay originally exposed `show_widget` so an assistant could request a chart, table, set of statistics, meter, calculator or pricing control. The same normalizers and renderers can present an inference program's output. The important distinction is the origin of the values.

An assistant supplies literal arguments for its widget. An operator can instead write a widget definition that selects fields from a completed or currently streaming answer. The following definition produces a sortable table from the `round` event channel.

```json
[
  {
    "kind": "table",
    "title": "Custom trace",
    "when": "events.round",
    "props": {
      "columns": ["step", "width", "matched"],
      "rows": "$events.round"
    }
  }
]
```

`src/metrics.ts` groups received records by channel. Each row includes a one-based step in that channel, the program name and the invocation ID. The binding function resolves strings beginning with a dollar sign by following named fields. The optional `when` suppresses the table until the collection has rows. The resolved properties go through the same Relay normalization function as a chat widget. The operator can change this definition in the inspector and apply it to recorded data without running another generation.

![The model supplied a stats widget while the inspector rendered round events in a custom table](_assets/dc022-widgets.png)

*Figure 3. The prompt supplied the number 2 on the left. It demonstrates how a model requests a display. The 31 rows on the right came from the inference engine. To establish test success, inspect the earlier command result.*

The call selector changes the scope of the data. For a single invocation, `$results.RoundTrace.accepted` addresses that invocation's counter. Across all calls it addresses the latest reported value for that program. For a total over the turn use `$summary.accepted` and `$summary.evaluated`. Unknown event channels remain available in the Events view even when no display rule refers to them.

The dashboard aggregates execution time using the sum of worker durations. If invocation $i$ reports $n_i$ completion tokens and $u_i$ worker microseconds, the throughput is

$$
R = 10^6 \frac{\sum_i n_i}{\sum_i u_i}.
$$

An arithmetic mean of individual rates would give a short invocation the same weight as a long one. In the coding turn, 141 completion tokens divided by 2.060633 worker seconds gave 68.43 tokens per second. The invocations accumulated 1.959 milliseconds of queue time. The reported worker rate excludes approval waits and local test execution. It cannot predict the total time a person waits for a coding task to finish.

Histogram aggregation also depends on the number of samples. The implementation groups duration bins by verification width, sorts them by duration and locates the two central ranks by accumulating bin counts. For durations 10, 10, 30 and 40 microseconds the median is 20. The code obtains that result from three bins without expanding the counts into a sequence. Program loss, dropped updates, overwritten data and saturation are visible in Results. A missing record cannot be reconstructed from a chart.

## Comparing the same request under two policies

A preliminary comparison regenerated the bug-fixing request after the first answer had changed the project. The model saw an already correct file and proposed reversing the edit. Read-only mode prevented the reversal. The second attempt had a different input even though the visible user message was identical. Branching a transcript does not create a project snapshot.

For the recorded comparison both versions used the same read-only prompt requesting a statistics widget followed by a short confirmation. The temperature was zero, the seed was 42 and the output budget was 512 tokens per invocation. Each answer required two model calls and one `show_widget` action. Both produced the same visible response and the same count of completion tokens.

![The same prompt under the native and fixed-width selectors](_assets/dc022-compare.png)

*Figure 4. Both answers use the same renderer. The inspector is displaying the second answer. The solid line stays at four while the number of matches varies.*

| Observation | Trace@51 | TraceFour@52 |
| --- | ---: | ---: |
| Invocation IDs | 41, 42 | 43, 44 |
| Completion tokens | 70 | 70 |
| Observed widths | 4, 8, 16 | 4 |
| Round events | 31 | 31 |
| Evaluated positions | 172 | 124 |
| Matched proposals | 41 | 40 |
| Worker seconds | 1.160530 | 1.115449 |
| Tokens per worker second | 60.32 | 62.75 |

For the fixed-width run, 31 rounds times four positions gives 124, exactly the final counter total. The native run evaluated 48 more positions and matched one more proposal. A match count, an evaluated-position count and a completion-token count answer different questions. In particular, the ratio of matches to evaluated positions is sensitive to the number of positions attempted. It is insufficient as a measure of generation speed.

The experiment verifies that changing the mode reaches the width selection hook and that its effects can be measured while the same coding interface remains active. Each policy ran once, in a fixed order, with previously cached prompt data. The timing difference does not establish a general performance advantage. A performance study would need repeated paired prompts, balanced ordering, recorded cache conditions and independent checks of task correctness.

## Reproducing the work

The repository is `lunatic-local` on `research/decoding-compiler`. The stream change is in `8428eb6`, the local publisher and tools in `ba9e5cc`, and the browser application and dashboard in `f596a06`. The experiment and six screenshots are in `5c17899`. All file references below are relative to the repository root.

1. Follow `tools/decoding-compiler/INFERENCE.md` to prepare a dedicated Qwen4 server with an operator policy. Follow `tools/decoding-compiler/workbench/README.md` to initialize the compiler dependency, install the frontend and build the local application.
2. Copy `workbench/example` and `programs` from the decoding compiler directory into separate `project` and `programs` directories under a fresh fixture root. Start the workbench with those copies. Use a loopback port forward for a remote Spark.
3. From `ttmp/2026/12/20/DC-022--relay-workbench-for-programmable-inference`, run `python3 scripts/02-browser.py FIXTURE --chrome CHROMIUM` with Playwright installed. This exercise approves edits in the disposable project and changes the copied program. The fixture is restored at the end.
4. Inspect `various/browser-measurements.json`. Sum the completion records by answer and compare the widths with the emitted counters. Revision and invocation numbers will differ on another server.

The Rust serving library and pure integration suite passed 61 tests. The workbench passed six tests covering publication, approval, isolation, rendering contracts and aggregation. Chromium exercised live replacement, recovery from a compiler diagnostic, a conflicting editor draft, a manual pin, persistence, branching and comparison. The 390-pixel check covered horizontal layout only.

The present implementation unifies the rendering of operator measurements and assistant displays. Authorship remains separate. An assistant can request a widget and propose a code change in the selected project. The operator controls which inference program runs and which recorded fields count as evidence for that change.
