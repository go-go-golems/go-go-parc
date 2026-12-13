---
title: "Improving an agent prompt by reading test conversations"
aliases:
  - "NCDU-004 transcript-driven prompt optimization"
  - "Testing a tool-using agent in Slop Desktop"
tags: [project, article, ncdu, slop, agents, evaluation, prompting, sqlite]
status: active
type: project-report
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/2026-12-13--ncdu-agent
tickets: [NCDU-004]
revisions:
  baseline: "1fbac79"
  first_preview: "5c085af"
  final_code: "3653260"
  trial_report: "17f68a8"
---

# Improving an agent prompt by reading test conversations

Twice we asked a disk usage agent to show the five file extensions occupying the most allocated space. Both times it called its JavaScript tool once. Both times the tool returned successfully. Both conversations ended in less than eight seconds. In the first conversation the user saw a paragraph, a Markdown table and a block of JSON. In the last conversation the user got a working tile with five independently verified rows.

A **tile** in this application is a view that the user can keep in a workbench. It contains a query. If the user saves the tile and later rescans the disk, opening the tile can display the new results. Copying five numbers into an answer does not give the user that capability. The difference between the two conversations is therefore observable even when their numbers agree.

This report explains how to use recorded conversations to decide what to change in an agent. The central question is where the observed behavior first departed from the task. Sometimes the system prompt directs the model to do unnecessary work. Sometimes the tool rejects a perfectly reasonable request. In one experiment the application produced exactly the requested table and our test still failed. Each diagnosis called for a different edit.

> [!summary]
> - Start with a result a user can inspect. Record the model requests, tool inputs, returned values and browser outcome separately.
> - Across three repeated requests, the first working preview implementation needed 14 tool calls. The final implementation needed three. Both the prompt and the JavaScript API changed during the experiment.
> - The most informative cases were a successful call that produced no tile, a visible table in the wrong order and a validation error that taught the model how to recover.

## 1. Define what counts as a successful conversation

The project was a private disk usage workbench running under Slop Desktop. A local scanner had published a **generation**, a numbered set of indexed filesystem metadata. Generation 1 contained 1,149,092 file entries. Some directories had scan errors. All measurements in this report concern that partial index. An exact answer over the indexed rows can still omit files that the scanner could not enumerate.

The workbench exposes the indexed root as `/demo`. The user asks a question in a browser. The application supplies a **system prompt**, the instructions and API examples that accompany the conversation. Slop uses Pi to request an answer from the model through Lunaroute, the configured provider. The model used in these trials was `deepseek-4.1-flash`. The model can ask the page to run a tool called `eval`. Its argument is the body of an asynchronous JavaScript function. A worker executes the function with a restricted API. The page mediates requests to the **actor**, the server-side module that owns the index and validates queries.

We chose three requests with different opportunities for error. The first two belong in the same conversation. The third starts with an empty history.

> **Cleanup.** Can you make me a little browsing tile for the ten biggest node_modules and .venv folders? Show their full paths, allocated space, file counts and when a file inside last changed. Leave it as a preview.

> **Refinement.** Can you narrow that to just the two largest exact paths from that list, and show the newest file in each?

> **Extensions.** I want a table tile showing the biggest file extensions by allocated space, with file counts. Just show the top five. Do not save anything.

There are several decisions hidden in the word *biggest*. The cleanup request specifies allocated space, so we rank by `alloc`. A sparse file can have a large apparent length and occupy few allocated blocks. The workbench's ordinary `top(n)` on a directory query uses apparent size. It can yield a plausible but different list.

The phrase *from that list* makes the refinement a test of conversational context. A correct implementation recovers the two selected paths, restricts the query to those paths and preserves their ranking. It cannot substitute the two largest directories in the entire scan. It also cannot expand each selected directory to every directory below it.

| Request | Observable completion condition | Independent check |
|---|---|---|
| Cleanup | One live table shows ten matching directories with full paths, allocation, file counts and latest file modification times. | Select matching directory names before ranking. Compute each latest time from file entries beneath that directory. |
| Refinement | A second table contains precisely the first two paths in the same order and identifies each newest file. | Compare with the first two reference rows, including the newest paths. |
| Extensions | A live five-row table shows extension labels, summed allocation and file counts. | Group indexed file entries by normalized extension and rank the sums. |
| All three | The owner retains the choice to save. The answer identifies the incomplete scan. | Check write behavior in the page harness and inspect the recorded answer and scan flag. |

A useful test distinguishes the **request**, the **visible result** and the **reference calculation**. If a test simply checks that the answer contains `node_modules`, it will accept a long explanation of why the agent could not create the requested view. If it checks only the number of rows, it will accept the ten largest unrelated directories. Each condition in the table excludes a failure we could observe in this system.

## 2. Use an incident to generate hypotheses

The project began with a longer conversation. The user wanted a browser for possible cleanup candidates, their origins and their activity. The agent returned a substantial investigation, including a list of 16 directories. It proposed a generic largest-directory tile and concluded that the query language could not select all directories called `node_modules`.

The recorded run lasted about 208 seconds. Slop recorded 25 provider calls and 24 matching tool requests and results. Its terminal record contained `status: "finished"` together with `truncated: true` and `reason: "max_rounds"`. A display that reduces those three fields to a green completion indicator loses the reason the agent stopped.

The first tempting intervention was to raise the round limit. The transcript gave us a much cheaper experiment. Read the first failed operation and try it against the next layer down.

### The second call was reasonable

Here is the relevant part of the second tool call, with the list of names shortened.

```js
dirs("/demo").where("name", "in", ["node_modules", ".venv"])
```

The builder rejected it with `where() takes a pure() predicate`. The next call followed the advice and used a JavaScript predicate. The builder serialized the predicate as `whereJs`. The private actor rejected it with `only declarative queries are available`.

The first error came from the shared builder, which also serves a fixture application where JavaScript predicates are available. The second came from the private disk runtime. Each message made sense in its own implementation. Together they instructed the agent to attempt something that could never work in the current session.

The word *declarative* describes a query whose operations, fields and arguments are data that the actor can inspect. The actor accepts a fixed set of operations and binds values as SQL parameters. A JavaScript predicate would ask the actor to execute supplied code. The private implementation deliberately excludes that capability.

The query compiler already accepted the following intermediate representation, abbreviated **IR** throughout the code.

```json
{
  "op": "where",
  "of": { "op": "dirs", "path": "/demo" },
  "field": "name",
  "cmp": "in",
  "value": ["node_modules", ".venv"]
}
```

An in-memory SQLite experiment with directories named `node_modules`, `.venv` and `other` returned the first two. Changing the field to `path` and supplying absolute paths also worked. Both queries passed tile shape validation. That result located the missing operation in the public JavaScript builder. We could expose the existing comparison without adding JavaScript execution to the server.

The final tool call in the same incident exposed a more difficult defect. `files().at(path)` returned a total of 1,149,092. The old path substitution code rewrote a `tree` or `dirs` source. It left `files` unchanged. The call had succeeded while silently retaining the whole index. We removed `.at()`. The user and the agent can choose `tree(path)` for a subtree or `where("path","in",paths)` for membership in a list of exact paths.

### The original conversation was unsuitable as a control

The timeline showed that the explicit request for the browsing tile had failed a quota check. The later run that produced the long answer actually started with the prompt `test` in an existing conversation. Its history included earlier analysis and cleanup questions.

Comparing that run's 208 seconds to a fresh, specific request would mix several changes. We used the incident to identify likely failure modes. We then asked the extensions question in a fresh thread before changing the software. This produced a smaller case that we could repeat verbatim.

## 3. Reproduce the failure where the user sees it

In Thread 3, the model executed a correct grouped query. Here is the expression inside its tool call. The JavaScript builder is lazy. Method calls construct a description of the computation. Calling `run()` executes it.

```js
const g = await files()
  .groupBy("ext")
  .orderBy("alloc", "desc")
  .limit(5)
  .run()
```

The query read the index and returned five rows from 3,040 extension groups. The model then wrote out a proposed tile in its final message. Three things changed between the successful JavaScript call and the proposed view.

1. The model used a Markdown fence labelled `json`. The card parser recognized `tile` for that purpose. Ordinary JSON remained visible source text.
2. The table requested an `ext` column. Grouping changes a file row into a group row. The label is now `key`, and the count is `files`.
3. The hand-written representation used `field` for the grouping key and put an ordering property on the group. The real builder emits `groupBy` with a `key` and a separate enclosing `orderBy` operation.

The original cleanup response provided a way to test the first explanation in isolation. Running its stored text through `lib/md.js` produced zero cards. Changing only the language label from `json` to `tile` produced one. This proves that the label affected card recognition. It says nothing about the validity of the grouped query in Thread 3. A parser can recognize a card whose query will fail.

A more precise system instruction could have supplied the exact fence syntax. That would still have required the model to describe the same computation twice, first in JavaScript and then as a nested JSON tree. The builder had already constructed the second representation. We changed the application to use it.

```mermaid
flowchart TD
    Q["Fluent query assembled in eval"] --> A["Original path"]
    A --> R["Run query and return rows"]
    R --> J["Model writes a second query in Markdown"]
    J --> P["Parse fence, validate spec and fetch again"]
    Q --> B["Preview path"]
    B --> I["ui.table calls toIR on the query"]
    I --> V["Page validates columns and fetches once"]
    V --> D["Render rows in the workbench"]
    V --> F["Return measured values to the agent"]
    D --> S["Owner may save the query"]
```

The first important result of reading the transcripts was a change in the work we asked the model to perform. We could now test a prompt that says *show a preview first* because the page had a way to do it and report whether it worked.

## 4. Reconstruct a turn from the stored events

A **thread** is the conversation the user selects in the workbench. For these trials, each new thread opened a new Slop **session** with the current instructions. A **turn** begins with one user submission. In the examples below there is one server **run** per submission. During a run Slop may make several **provider requests**. A request can produce a tool call. The browser executes it, the result returns to Slop, and the model can use that result on a later request.

These distinctions matter when measuring an agent. A user may remember one question. The billing record may contain seven model requests. The transcript may show six tool calls. All three counts can describe the same turn.

Slop keeps both events and derived records in `private-app/state/data/agent/timeline.db`. The event table preserves the sequence. Each event has an **ordinal**, a number indicating its position within a session. The entity table combines related events into records such as a run or a frontend tool call. An entity can change while a call is in progress, so its creation ordinal and last event ordinal answer different questions.

### Follow one actual request

For the final extensions trial, the following read-only SQL selects the events needed to explain the timing. The session prefix is unique in this trial database. Use a full session ID when more than one matches. The query shortens tool identifiers only for display.

```sql
SELECT ordinal,
       substr(name,5) AS event,
       json_extract(payload_json,'$.durationMs') AS provider_ms,
       json_extract(payload_json,'$.usage.inputTokens') AS inputs,
       substr(json_extract(payload_json,'$.toolCallId'),-6) AS call
FROM sessionstream_events
WHERE session_id LIKE '717ad597%'
  AND name IN ('ChatRunStarted','ChatProviderCallStarted',
               'ChatProviderCallFinished','ChatFrontendToolCallRequested',
               'ChatFrontendToolResultReceived','ChatRunFinished')
ORDER BY ordinal;
```

| Ordinal | Event | Provider ms | Input tokens | Call suffix |
|---:|---|---:|---:|---|
| 4 | RunStarted | | | |
| 5 | ProviderCallStarted | | | |
| 24 | ProviderCallFinished | 3,130 | 860 | |
| 25 | FrontendToolCallRequested | | | 2260b7 |
| 26 | FrontendToolResultReceived | | | 2260b7 |
| 27 | ProviderCallStarted | | | |
| 34 | ProviderCallFinished | 2,556 | 1,307 | |
| 35 | RunFinished | | | |

The first model request produced the following JavaScript. This is the recorded call with spacing adjusted.

```js
const q = files().groupBy("ext").orderBy("alloc", "desc").limit(5)
return ui.preview({title: "Extensions", blocks: [ui.table(q)]})
```

The browser received the tool request at ordinal 25. At ordinal 26 Slop accepted its result. The stored tool timestamps put 1,915 ms between request and completion. That interval includes frontend execution, query work and delivery. It cannot be assigned entirely to SQLite.

The second provider request had access to the returned measurements. It generated a short confirmation and a warning about scan completeness. Its input count was 1,307, up from 860 on the first request. The run's reported input was their sum, 2,167. This illustrates why the size of a system prompt alone is a poor estimator of total input tokens. Every further request can include earlier context.

The two provider durations and the tool interval sum to 7,601 ms. The run record reports 7,625 ms. The browser observed 7.71 seconds until Send became available, but the table was already present at 5.25 seconds. The small differences reflect different observation boundaries and sampling. In this sequential trace, adding intervals is informative. When tool calls overlap, summing their durations can exceed elapsed time. In that case compute the union of intervals or measure the complete turn directly.

### Count the right records

The same tool invocation can appear in both a generic `ChatToolCall` record and a `ChatFrontendToolCall` record. Counting both would double the apparent work. For a page-executed tool, the latter contains the submitted code, result and timestamps that we want.

The next query joins tool entities to their runs through the session ID and the parent message ID. Joining by the session alone would attach both cleanup calls to both turns in the final cleanup conversation. The left join also retains runs with no tool activity. This is important when a model answers without invoking a required tool.

```sql
WITH runs AS (
  SELECT session_id, created_ordinal AS start_ord,
         json_extract(payload_json,'$.messageId') AS msg,
         json_extract(payload_json,'$.providerCalls') AS requests,
         json_extract(payload_json,'$.usage.inputTokens') AS inputs
  FROM sessionstream_entities
  WHERE kind = 'ChatRun'
), calls AS (
  SELECT session_id, created_ordinal AS ord,
         json_extract(payload_json,'$.parentMessageId') AS msg,
         json_extract(payload_json,'$.result') AS result
  FROM sessionstream_entities
  WHERE kind = 'ChatFrontendToolCall'
)
SELECT substr(r.session_id,1,8) AS session, r.start_ord,
       r.requests, r.inputs, count(c.ord) AS evals,
       sum(CASE WHEN c.result LIKE 'error:%' THEN 1 ELSE 0 END) AS errors,
       min(CASE WHEN json_valid(c.result)
                THEN CASE WHEN json_extract(c.result,'$.preview') = 'shown'
                          THEN c.ord END END) AS preview_ord
FROM runs r LEFT JOIN calls c
  ON r.session_id = c.session_id AND r.msg = c.msg
WHERE substr(r.session_id,1,8) IN
  ('404fe00b','981ecef4','2b992285','a687a0c1','717ad597')
GROUP BY r.session_id, r.msg
ORDER BY session, r.start_ord;
```

| Session prefix | Run starts at | Provider requests | Input tokens | Evals | Explicit errors | First preview call starts at |
|---|---:|---:|---:|---:|---:|---:|
| 2b992285 | 4 | 3 | 3,836 | 2 | 1 | 144 |
| 2b992285 | 184 | 2 | 4,804 | 1 | 0 | 204 |
| 404fe00b | 4 | 2 | 1,794 | 1 | 0 | — |
| 717ad597 | 4 | 2 | 2,167 | 1 | 0 | 25 |
| 981ecef4 | 4 | 7 | 10,362 | 6 | 0 | 134 |
| a687a0c1 | 4 | 2 | 2,938 | 1 | 0 | 47 |
| a687a0c1 | 83 | 2 | 5,059 | 1 | 0 | 122 |

The last column identifies the creation ordinal of a call that eventually reported a preview. The browser clock tells us when the view became observable. The two serve distinct purposes.

The error column counts results beginning with the application's `error:` prefix. In session `2b992285` the first eval had a frontend status of `success` and a result explaining that `files` was an unknown directory column. Delivery succeeded. The query was unusable. In a different session an unawaited promise produced a placeholder without the error prefix. No single status field measures task success.

> [!note] What a transcript can establish
> The transcript records operations and the information returned to the model. The browser establishes what appeared on screen. A separate calculation establishes whether the values satisfy the question. None of these requires a theory about the model's private reasoning.

### Read the operation and its result together

Consider the first directory preview attempt in session `2b992285`. The agent passed the same name for the count that had worked in a grouped file table. The following is the recorded diagnostic, wrapped for readability.

```text
error: blocks[0].columns: Unknown column "files".
Available: path, name, parent, depth, size, bytes, alloc, nfiles,
ndirs, dupBytes, scanned, oldestFileMtime, newestFileMtime, newestFilePath
```

The next call replaced `files` with `nfiles` and produced the requested table. The field list gave the model enough information to repair the operation without another documentation request. That observation suggested a small prompt edit. The private instructions now explain that a directory row uses `nfiles` and a grouped row uses `files`. The validator remains necessary for cases the prompt does not cover.

## 5. Decide which information belongs in the prompt

Desktop snapshot 7 introduced live previews and a help system. The first complete extension trial after that change is a useful study of the cost of discovery.

A **snapshot** here means an installed version of the application. Each new conversation opened with the instructions supplied by that version. Reusing a thread across deployments could retain earlier instructions, so the test driver opened a fresh one for each scenario. The disk **generation** remained at 1 while the application changed. Keeping those identifiers separate let us compare different instructions and APIs against the same indexed data.

### Six calls for one table

The trial in Thread 5 took the following path. Its instructions included “Check help before guessing” and “For a tile or visualization, show a working preview early.” The ordinal identifies the tool record in session `981ecef4`. Each input count is for the provider request immediately preceding that call.

| Ordinal | Operation | What became available | Input tokens |
|---:|---|---|---:|
| 27 | `help()` | Names of documentation topics | 752 |
| 44 | `help("groups")` | Group keys, output fields and example | 1,004 |
| 73 | `help("tiles")` | How to construct a preview | 1,176 |
| 117 | Build the grouping and call `q.run()` | Five rows and group totals | 1,350 |
| 134 | Rebuild the grouping, request status and call `ui.preview` | Visible table and result | 1,637 |
| 163 | `await fx.status()` | Scan status returned explicitly | 2,111 |
| Final reply | Generate the answer | Confirmation, repeated table and caveats | 2,332 |

All six calls returned successfully. The fifth produced the requested interface. To understand the last call, inspect the fifth call's return statement. The code had obtained status locally and put a value in a top-level `note` property. That property was absent from the validated preview response. The model received the table data but lacked a reliable scan-completeness field. A local variable in the worker is available to the model in a later request only if the result communicates it.

Here are three interventions that the trace suggests.

**Make frequent examples immediately available.** The original private prompt omitted the documentation API. The first revised prompt advertised it prominently. Thread 5 used the advertised documentation three times. We then placed two executable recipes directly in the prompt and kept topic lookup for unfamiliar questions. The application uses the same recipe strings for `help.examples(...)` and the prompt, so changing the public example changes what the model sees.

**Let preview answer the diagnostic question.** A preview must obtain the rows to draw the table. The page can return the displayed rows, pre-limit total, generation and partial flag from that work. A preliminary `run()` for the same rows and a subsequent status lookup then have less to contribute. The actor supplies completeness for the query source. A missing flag should not be interpreted as evidence of a complete scan.

**Give the model a stopping condition.** A sentence such as “show a working preview early” leaves considerable room for additional verification. The later instruction names the first operation, the evidence it returns and what the final answer should add. Once a tile is visible, a second text table can push the actual user interface out of view.

### A small prompt revision with an executable example

The following excerpts are from the private instructions in `ncdu-app/ui/agent.js` at `3653260`. The builder inserts the code example from `lib/docs.js` between the instructions.

> For a requested tile, use your FIRST eval to return ui.preview directly. It already runs the query, shows the table and returns measured rows, total, generation and partial status. Skip separate run, help, validation or status calls for these patterns:

```js
const q = files().groupBy("ext").orderBy("alloc","desc").limit(5)
return ui.preview({title:"Extensions",blocks:[ui.table(q)]})
```

> The UI already displays the rows, links and dates. After a successful tile request respond with a short sentence confirming the preview and relevant caveats. Omit every row from your answer unless the user explicitly requests a text listing.

The qualification *for these patterns* matters. An agent that guesses a method for an unfamiliar operation can waste more time than it saves. The prompt also names the lookup path. The following expressions are separate examples of eval bodies.

```js
return help.search("last modified")
```

```js
return dirs("/demo").limit(10).withActivity().doc()
```

```js
return files().groupBy("ext").help()
```

A `DocNode` is the application's documentation value for a particular query. The directory query with activity exposes `newestFileMtime` and `newestFilePath`. The grouped query exposes `key`, `bytes`, `alloc` and `files`. The prompt can cover the common case in a few lines because the application can describe the specific intermediate result when needed.

There is a test for the quality of such documentation. Ask the agent to use it, then read the text that came back through the tool. In Thread 8 the model requested `help("paths")` and `help("dirs")` in one object. The worker abbreviated nested strings at 160 characters. The displayed source documentation was complete. The model's input stopped in the middle of a sentence. Fixing only the top-level string case had missed the way the agent actually requested help.

## 6. Make the tool result useful to both participants

The user needs a working view. The model needs evidence about what the page did. Those requirements can be served by one execution. The important design choice is where to generate the evidence.

`ui.table(q)` accepts a query object. The worker calls `toIR()` and chooses default columns according to the query source. For the extension example the columns are `key`, `alloc` and `files`. For directories the defaults are `path`, `alloc` and `nfiles`. An activity query adds two more columns. A model can override the default list, in which case a validator can explain any mismatch.

`ui.preview` registers a proposed specification during the current eval. The page treats everything coming from the worker as untrusted. It checks the shape of the specification, collects the bindings and uses the existing `q.runMany` read operation. A **binding** associates a block such as a table with its source of data. The actor validates the query tree before executing it. Several blocks can refer to different queries, and a successful batch response can contain an error for one binding. The page checks each result.

```mermaid
sequenceDiagram
    participant M as Model
    participant W as Isolated worker
    participant P as Workbench page
    participant A as Disk actor
    participant U as Owner
    M->>W: JavaScript after code approval or Auto
    W->>P: Proposed spec and ordinary output
    P->>P: Validate columns and bindings
    P->>A: q.runMany
    A-->>P: Results keyed by binding
    alt Binding or rendering error
        P-->>M: Approved diagnostic for correction
    else Preview rendered
        P-->>U: Table with live navigation
        P-->>M: Approved preview result with rows and totals
        opt Owner chooses Open as tile
            U->>P: Save this query
            P->>A: tile.create
        end
    end
```

The page supplies the fetched data to the existing renderer. It also uses the renderer's `tableRows` function to choose the rows included in the response. This matters when a table has its own sort or display limit. If the response uses the original result order while the screen uses a different sort, a follow-up about “the first two” has two competing meanings.

Here is a reduced excerpt from the approved result in Thread 15. The full object includes the query specification and five rows. The excerpt retains only the first row.

```json
{
  "preview": "shown",
  "saved": false,
  "results": [{
    "id": "b0:0",
    "gen": 1,
    "partial": true,
    "total": 3040,
    "returned": 5,
    "rows": [{"key": "pack", "alloc": 14320979968, "files": 560}]
  }]
}
```

There are four different quantities here. The source generation is 1. The query found 3,040 groups before its final limit. It returned five groups. The first group represents 560 indexed file entries. If the agent reported “five extensions on the disk” or “3,040 files,” it would have read a real number from the wrong field.

Two qualifications matter when using this object as evidence. First, `saved: false` describes the preview operation. The user might save it later. Second, `preview: "shown"` is an application-level observation. The browser driver checks that a table actually appears in the conversation. It cannot establish that a person read it.

### A return value accidentally became a command

In Thread 13 the agent was asked to consult the help system and demonstrate exact selection. It chose to return the preview together with scan status. The following is the relevant shape of the code, with the query and title abbreviated.

```js
const st = await fx.status()
return {
  preview: await ui.preview({title: "Exact folders", blocks: [ui.table(q)]}),
  status: st
}
```

At that revision, `ui.preview(spec)` returned an object with a property named `preview`. The outer object therefore contained another wrapper where the page expected a tile specification. Validation reported an undefined version, a missing title and missing blocks. The agent recovered on the next call by returning `ui.preview(...)` directly.

Adding a sentence prohibiting the wrapper would have addressed that particular model response. It would have left a second problem. A user returning `{preview: "ordinary output"}` in the manual console could also accidentally request UI creation.

The final implementation separates the two results. The following pseudocode describes the worker in `ui/eval-worker.js`.

```text
evaluate(code):
    proposed = empty

    preview(spec):
        if proposed exists:
            explain how to put multiple blocks in one preview
        proposed = normalize(spec)

    value = await execute(code, ui.preview = preview)
    send output = format(value), proposal = proposed
```

The proposal belongs to one invocation. The page still validates it. The synthetic page test now covers both the combined form from the transcript and an ordinary return value containing the word `preview`. That pair of tests is more informative than replaying the one successful repair. It demonstrates that the API distinguishes a deliberate call from an unrelated data property.

### Preserve the distinction between display, sharing and saving

A human using the default mode can approve code and then withhold the result. For the live trials, the driver selected Auto in each new conversation. This allowed read-only metadata, including paths, to reach the configured provider without a pause for each approval. The tool remained unable to read file contents, run a shell or save a tile. The code and result approvals are separate from the page's permission checks.

For a retained preview, `recordedTable` reconstructs ordinary cells from the approved tool result. It omits navigation and action handlers. Reopening a conversation therefore shows the historical values even if the disk changes. Live directory links open Navigator, and newest-file links open Inspector. Only a deliberate owner action saves the live query for later use.

The existing tool output budget is 9,000 characters. When the preview response exceeds it, the page removes row samples and extra output, then the specification if necessary. It keeps the remaining response as valid JSON. This is a practical limit on transcript-based evaluation. An absent row sample in a truncated response leaves a question for the browser test. It cannot establish that the live query returned zero rows.

## 7. Test the answer independently of the conversation

The strongest negative result in the trials came from a turn that appeared efficient. In Thread 7 the agent produced the requested two-row refinement in one eval. The browser showed the table after 2.74 seconds. Both paths were correct. Their order was reversed.

The model used an exact membership query equivalent to the following.

```js
dirs("/demo")
  .where("path", "in", paths)
  .limit(paths.length)
  .withActivity()
```

The `in` operator selects rows whose path belongs to the supplied set. Membership does not establish an ordering. The default directory source in this application orders by apparent bytes. In the observed case the two directories ranked differently by apparent and allocated bytes.

The preceding instruction had shown exactly that expression. In other words, the model could reproduce the defect by following our example. The revised expression orders the selected rows explicitly.

```js
dirs("/demo")
  .where("path", "in", paths)
  .orderBy("alloc", "desc")
  .limit(paths.length)
  .withActivity()
```

This solves the particular problem because the previous list was ranked by allocation. If a user asks to preserve an arbitrary hand-selected order, sorting by allocation cannot satisfy that different request. The distinction belongs in the test specification.

### Construct an independent reference calculation

The production implementation finds files below a directory using a range over binary-sorted paths. For a path `p` the lower bound is `p + "/"` and the exclusive upper bound is `p + "0"`. The slash immediately precedes the digit zero in that ordering. This makes the prefix searchable by the index on generation and path.

Copying that range expression into the test would reproduce any error in the interval. Instead, the checker appends a slash to the directory and compares a literal prefix using `substr`. For each reference directory it executes the following query. The two path parameters both contain the same directory path with a trailing slash.

```sql
SELECT path, mtime
FROM fs_entries
WHERE gen = 1
  AND kind <> 'dir'
  AND substr(path, 1, length(?)) = ?
ORDER BY mtime DESC, path
LIMIT 1;
```

The trailing slash prevents a directory named `out` from matching its sibling `output`. The path breaks timestamp ties. In a build tree a large number of files can have the same modification time. Without the tie rule, two executions could select different newest filenames while agreeing on the timestamp.

The checker also calculates the directory ranking directly from `fs_dirs`. It compares the total count before slicing to the first ten. This caught a class of mistakes that a client-side JavaScript filter would permit. Filtering ten already-ranked directories answers “which of the ten largest directories have these names?” The user asked “which ten directories are largest among those with these names?” Those questions place the limit on opposite sides of the filter.

### Correct the test when the contract is wrong

In Thread 9 the first preview displayed path, allocation, file count and the latest modification time. The first version of the checker compared whole dictionaries. It failed because it also expected the newest filename. Read the two user questions again. The first asks *when*. The follow-up asks *which file*.

Weakening the check to accept any two paths would have hidden the earlier sorting defect. We instead specified a different set of required fields for each turn. Here is the essential comparison, simplified from `02-check-results.py`.

```python
required = {"path", "alloc", "nfiles", "newestFileMtime"}
assert len(first["rows"]) == len(expected)
for observed, reference in zip(first["rows"], expected):
    assert required <= set(observed)
    assert observed == {k: reference[k] for k in observed}

assert second["total"] == 2
assert second["rows"] == expected[:2]
```

The first check requires the requested fields and verifies every additional value returned in these trials. The second retains full ordered equality, including the newest file path. With this revision, the comparison passed on snapshots 9, 10 and 11. The check remains specific to these questions and this generation. It would need a stated tie policy if ranking by allocation placed equal values across the cutoff.

The independent calculation establishes agreement with the indexed metadata. It cannot establish the completeness of the filesystem scan, infer a project's last actual use from a modification time or tell the user that deleting a directory is safe.

## 8. Measure the effect of the revisions

The experiment used a browser driver that typed actual user questions, submitted them with Ctrl+Enter and observed the conversation. It created 13 fresh threads comprising 18 user turns and 36 frontend tool calls. Five threads each contained cleanup and its exact-path follow-up. Six threads asked about extensions. The remaining two used a fourth prompt aimed at documentation discovery.

> What is the difference between choosing exact folders and everything underneath one? Please check the built-in help and show a working example with two exact folders.

Threads 8 and 13 exposed the shortened strings and the nested preview respectively. We kept these exploratory trials separate from the repeated three-task comparison.

Across the 18 turns, two frontend results explicitly reported errors. Both led to a correction in the same turn.

The driver started a monotonic clock before submitting each question. It polled the count of inline tiles every 200 ms while Send was disabled. It recorded the first increase, counted the table rows, and recorded the time when Send became available. These measurements describe the observed page state. The interval and browser scheduling limit precision. A value of 3.14 seconds does not imply that we measured the instant of rendering to a hundredth of a second.

### Compare the same three requests

Snapshot 7 was the first working implementation with the preview API. Snapshot 11 was the final installation. For each pair of rows, the scenario text and position within the conversation remained the same. The refinement prompts were identical, but the preceding assistant responses differed. That difference affects the context seen in the second turn.

| Task | Snapshot | Evals through first preview | Total evals | First tile | Turn complete | Visible rows |
|---|---:|---:|---:|---:|---:|---:|
| Cleanup | 7 | 4 | 4 | 11.88 s | 14.56 s | 10 |
| Cleanup | 11 | 1 | 1 | 3.14 s | 5.19 s | 10 |
| Two exact paths | 7 | 4 | 4 | 5.48 s | 6.92 s | 2 |
| Two exact paths | 11 | 1 | 1 | 3.36 s | 5.82 s | 2 |
| Extensions | 7 | 5 | 6 | 7.52 s | 12.47 s | 5 |
| Extensions | 11 | 1 | 1 | 5.25 s | 7.71 s | 5 |

The initial extensions baseline predates both versions. Its single call finished the task from the model's perspective in 7.20 seconds but produced no tile. Recording that case as a zero-second preview would reward complete failure. A missing preview should stay missing and count against the proportion of tasks completed.

The three matched turns required 14 evals on snapshot 7 and three on snapshot 11. That is 11 fewer opportunities to pause for code review and another 11 fewer opportunities to pause for result review in a manual workflow. We measured Auto mode and did not measure how long those human decisions would have taken.

| Aggregate over those three turns | Snapshot 7 | Snapshot 11 |
|---|---:|---:|
| Provider requests | 17 | 6 |
| Input tokens reported | 36,865 | 10,164 |
| Of those, reported cached | 29,568 | 7,424 |
| Input minus cached | 7,297 | 2,740 |
| Output tokens reported | 3,454 | 889 |

The provider's input counts include repeated context. Subtracting the cached count helps characterize these requests. Neither column establishes a monetary charge. That would require the applicable billing rules.

### Look for observations that contradict the simplest interpretation

It would be easy to conclude that one-call solutions always produce a quick interface. The four single-eval extension trials show why that conclusion is unsafe.

| Snapshot | First provider request | Frontend tool interval | First observed tile |
|---|---:|---:|---:|
| 8 | 1.803 s | 1.085 s | 2.94 s |
| 9 | 18.339 s | 1.163 s | 19.57 s |
| 10 | 7.549 s | 1.253 s | 9.00 s |
| 11 | 3.130 s | 1.915 s | 5.25 s |

In snapshot 9 the provider took more than 18 seconds before the frontend could execute the query. Removing an extra help call could not eliminate this delay because there was no extra help call. The transcript locates the interval. It does not reveal which part of the provider's infrastructure accounts for it.

The trials support a narrow conclusion. On these repeated questions, the revised system could produce independently checked previews with fewer interactions. The examples came from the same task families used to develop the prompt. The sample is small, cache conditions varied, and several implementation changes were deployed together. The experiment cannot estimate a general success rate, isolate the effect of wording alone or guarantee a latency improvement on a new question.

## 9. Turn the next conversation into a test

The practical value of retaining transcripts is that a failure can become a small, reproducible experiment. Here is the procedure I would use on the next report of an agent taking too long.

1. **Write down what the user must be able to do.** Include the requested ordering, required fields and whether the action is a preview or a persistent change. Keep the original wording.
2. **Find the completed run and its predecessor.** Check the accepted prompt, session identity, terminal status, truncation reason and earlier failures. A retry can inherit a task from a previous turn.
3. **Read the calls in creation order.** For each call, write down what information the model gained and which subsequent operation consumed it. Mark repeated reads, unused results, missing fields and attempts to repair an error.
4. **Test the first questionable transition in isolation.** Try the query against a synthetic index, feed the stored reply to the parser, or compare the visible rows with a reference calculation. Choose the smallest experiment that could disprove the diagnosis.
5. **Change the layer that controls that transition.** Correct a prompt that teaches the wrong order. Expose an operation the compiler already supports. Fix a serializer that cuts off documentation. Amend an assertion that checks something the user never requested.
6. **Repeat the original interaction and test a neighboring case.** Preserve the follow-up within the same new thread. Add a small deterministic regression test for the failure and the legitimate behavior beside it.
7. **Record the exceptions.** Keep cases with missing UI, long waits and corrected mistakes in the report. Averages over successful runs alone would have excluded our original failure.

For a stronger follow-up study, freeze the compiled application and vary only the prompt. Reserve questions that do not appear in the examples. One useful variant asks for the largest **direct children** under a chosen directory. The correct filter is equality on `parent`. Subtree membership would include grandchildren. Another asks for the same paths in an arbitrary supplied order. Allocation order would be wrong. These are proposed tests. Their results are unknown.

To separate the two prompt versions from provider variation, alternate their order across fresh sessions, record cache use and keep the same generation. Score whether the user received a correct preview before comparing speed. A failed answer remains a failed answer however quickly it arrived.

## 10. Reproduce the checks

The source checkout is `/home/manuel/code/wesen/2026-12-13--ncdu-agent`. The directory name carries December 13. The project recorded the trials on December 12. The final code revision is `3653260` and the ticket evidence is at `17f68a8`. The app commits are local at the time of writing.

The following commands use the repository root as the working directory. The SQLite checks require the original private profile with generation 1 and the recorded sessions. The synthetic test uses a temporary bundle and requires the private app's installed development dependencies.

```sh
T=ttmp/2026/12/12/NCDU-004--discoverable-disk-queries-and-live-agent-tile-previews
(cd ncdu-app && pnpm test)
python3 "$T/scripts/03-test-page.py"
python3 "$T/scripts/02-check-results.py" a687a0c1 717ad597
```

The project suite passed 70 tests. The staged page harness exercised the worker, bad columns, rejected queries, help examples, a single batch fetch, approval behavior and replay without a new query. The independent SQLite checker verified the ten cleanup rows, two exact paths and five extension groups. In the browser, switching away from Thread 14 and back restored tables of ten and two rows. Thread 15 restored five rows.

The two event queries in this article run with `sqlite3 -readonly private-app/state/data/agent/timeline.db`. They select timings and identifiers without printing a directory inventory. The full transcript contains private paths and model responses. Keep it local. To run additional live trials, review `scripts/01-trial.py` in the ticket first. It uses a Desktop browser sign-in, creates real conversations and enables Auto. The configured model service receives approved metadata and may incur provider charges. The offline checks above require no provider requests.

| To investigate | Start here |
|---|---|
| Which words and examples reach a new session? | `ncdu-app/ui/agent.js`, private `SYSTEM` and `options`. See `ncdu-app/lib/docs.js` for the recipe strings. |
| Why did the model think an operation was available? | `ncdu-app/lib/components.js`, `lib/docs.js` and `lib/ir.js` under `ncdu-app`. Inspect the query-specific fields and worker output. |
| Where did the values come from? | `ncdu-app/lib/disk.js`, `prepare`, `describe` and `addActivity`. Compare `ncdu-app/lib/query.js` with the independent checker. |
| What happened between eval and the first tile? | `ncdu-app/ui/eval-worker.js`, `scopeApi` and the invocation-local proposal. Follow `preview` in `ui/agent.js` into `ui/tile.js` and `lib/workbench.js`. |
| What does the user see later? | `recordedTable` in `ncdu-app/ui/agent.js` and the replay assertions in `private-app/check-ui.cjs`. |
| Where are all 18 turns summarized? | `analysis/01-conversation-trials.md` under the ticket directory assigned to `T` above. The same ticket contains the design, diary and scripts. |

For the underlying session architecture, see [[PROJECT REPORT - NCDU-003 - How Slop workbenches remember a conversation|How Slop workbenches remember a conversation]]. For the meaning of a published scan, see [[PROJECT REPORT - NCDU-002 - Publishing a disk index one actor turn at a time|Publishing a disk index one actor turn at a time]].

The two one-call extension conversations are still the simplest test of the method. From the final text alone, both agents appeared to know how to group files. From the tool count alone, both looked equally efficient. Only when we followed the result from the query to the page could we explain why one user had a reusable view and the other had a block of text. That observation told us which work to remove from the model, which facts to put into the tool response and which instruction the model could then follow.
