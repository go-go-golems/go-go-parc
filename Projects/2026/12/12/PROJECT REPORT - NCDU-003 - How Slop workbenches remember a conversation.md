---
title: "How Slop workbenches remember a conversation"
aliases:
  - "Slop agent workbenches"
  - "NCDU-003 agent architecture"
tags: [project, slop, ncdu, agents, sqlite, workbench]
type: project-report
status: active
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/2026-12-13--ncdu-agent
tickets: [NCDU-003]
revisions:
  ncdu: "1fbac79"
  slop_apps: "2c208c71"
  slop_runtime: "c55d8711"
---

# How Slop workbenches remember a conversation

Suppose you ask a disk usage agent which file is largest. The agent says it will check, runs a query and reports the result. The next day you remove the file, rescan the directory and open yesterday’s conversation. What should the application display?

The saved answer should still name yesterday’s file. The saved query, if you choose to run it, should find today’s largest file. Both operations begin with the same expression in the same window. They differ in which data they read and whether they execute code. An implementation that loses this distinction can silently change the evidence for an earlier answer.

This report follows that example through the ncdu disk workbench and three applications in Slop Computer. **Bench** is Slop’s development environment for authoring and testing apps. **Grove** organizes work into lab presets. **Pinboard** lets people arrange and edit clips on a board. Each presents an agent beside the material it works on. Their differences are easiest to understand by following one question from the composer to storage and back to the screen.

> [!summary]
> - Slop owns the model conversation. An application decides how to organize threads, what to send with a prompt and what to retain for its own interface.
> - The ordered timeline preserves where each tool call occurred. Concatenating the assistant’s text discards that information.
> - Bench implements summaries, recall, proposals and delegation in application code. Which of those features affects a particular request depends on the execution path.
> - ncdu reads historical records from Slop and keeps the authority to execute new queries separate. Auto changes when the page asks for consent. The model’s list of permitted operations stays fixed.

This is a source study of the December 12 implementation. The ncdu project directory carries the date December 13. The earlier [[PROJECT REPORT - NCDU-003 - Running a private disk workbench under Slop Desktop authentication|NCDU-003 report]] describes Desktop authentication and the first private viewer. The present report covers the docked workbench that replaced that viewer. [[PROJECT REPORT - NCDU-002 - Publishing a disk index one actor turn at a time|NCDU-002 report]] explains index publication, and [[PROJECT REPORT - SLOP3-044 - Granting one Slop actor a directory without granting file reads|SLOP3-044 report]] explains the host filesystem grant. All filenames in the examples below are invented.

## 1. What a thread identifies

A **thread** is the conversation a person can select, rename and revisit. A **session** is the server record that holds the model conversation. A thread may use several sessions over its lifetime. This becomes observable when someone changes models and asks a follow-up question.

An **actor** is a server-side component that exposes named operations over its own state. The **provider** is the model service that receives the prompt and any tool results. A **run** begins when the server accepts a prompt. During the run the provider may produce reasoning, assistant text and a request to execute a tool. A **tool** is a function the application has registered for the model to request. In these applications the primary tool is called `eval`. It accepts code, runs that code with an application-specific API and returns a result. One run may involve several provider requests. A **part** is one ordered item in the displayed answer, such as a text segment or a tool call. Slop’s timeline pairs a user question with its answer to form a displayed turn.

Consider the following illustrative identifiers. The values are deliberately short so that the same identifiers are easy to recognize later.

| Identifier | Example | What uses it |
|---|---|---|
| Application session key | `ncdu:disk:medium:abc` | The page asks Slop to resume or create a particular conversation. Actual new keys end in a UUID. |
| Server session ID | `s7` | Slop lists, retrieves and deletes a persisted conversation by ID. |
| Run ID | `r` | The runtime associates a particular send with its evolving answer. |
| Text segment ID | `r:text:1` | The timeline applies successive patches to the same piece of text. |
| Tool call ID | `c` | Argument updates, execution, approval and the result refer to the same call. |
| Index generation | `1` | The disk actor chooses the completed scan against which to execute a query. |

The generation belongs to the data source. It is independent of the session. One session can contain measurements from several scans, and several threads can ask questions about a single scan. A transcript that says “the biggest file” without preserving a measurement or a generation can leave a genuine ambiguity.

In the source, there are two distinct model interfaces. `claude.use('agent')` gives the page a session API. The page supplies the current prompt and context, and the service retains earlier exchanges. `claude.use('sample')` lets an application construct a model request directly. An application using that interface must decide which prior messages to include. This difference explains much of the code in Bench’s history management.

```mermaid
flowchart TD
    P["Person selects a thread"] --> A["Application chooses a session key"]
    A --> S["Slop session for this person and app"]
    S --> R["Run for one accepted prompt"]
    R --> M["Provider request"]
    M --> T["Text or reasoning segment"]
    M --> C["Tool call with an ID"]
    C --> E["Assigned page executes the permitted operation"]
    E --> O["Result associated with the call ID"]
    O --> M
    T --> L["Ordered timeline"]
    C --> L
    O --> L
    L --> V["Current answer or saved transcript"]
```

The return from a tool to the provider is a consequential data transfer. A filesystem query can be read-only and still disclose a private path. The page can permit the query, show the result locally and withhold it from the provider. That choice affects what later appears in the persisted conversation.

## 2. A complete run, followed by a replay

Use a directory with two regular files. In completed generation 1, `/demo/a` has an apparent length of 8,192 bytes and `/demo/b` has a length of 4,096 bytes. There are no hard links. We ask “Which file has the greatest apparent length?” Asking about apparent length matters because the allocated block count can give a different ordering for sparse files.

The private agent could request the following JavaScript. The explicit return determines what the page offers to send back.

```js
const result = await files().top(1).run()
return {
  generation: result.explain.gen,
  matched: result.total,
  largest: result.rows.map(({path, size}) => ({path, size}))
}
```

`files()` constructs a query. `top(1)` adds descending size order and a one-row limit. The call to `run()` initiates execution. The builder can represent the query as a plain object that crosses the worker boundary. The private actor validates it and compiles the supported operations to SQL. The following is the relevant query shape, with incidental fields omitted.

```json
{
  "op": "limit",
  "n": 1,
  "of": {
    "op": "orderBy",
    "field": "size",
    "dir": "desc",
    "of": {"op": "files"}
  }
}
```

The actor selects the latest completed generation and returns one row. The count before the outer limit is two. Counting the returned array alone would give the wrong answer to “how many files matched?” The fluent builder in `ncdu-app/lib/components.js`, the validation in `lib/disk.js` and the planner in `lib/query.js` each handle a different part of that distinction.

I ran this example with the scanner, the SQLite test helper and the fluent runtime. For the second scan the synthetic directory provider omitted `a`. The two calls executed identical JavaScript.

| Generation | Matched | Returned path | Apparent bytes |
|---|---:|---|---:|
| 1 | 2 | `/demo/a` | 8,192 |
| 2 | 1 | `/demo/b` | 4,096 |

The raw actor result carries `gen` at the top level. The component returns a smaller object and retains the generation in `explain.gen`. This is why the example reads it there. A separate call to `fx.status()` could observe a newer scan if publication occurs between the two calls.

The expression also illustrates a limit on historical evidence. A model that returns only a path has omitted the generation from its result. The workbench cannot later infer that generation from the session ID. When a measurement needs to be reproducible, include the generation, units, selection criteria and the measured values in the returned data.

### How the runtime preserves order

The server sends events as a run progresses. A patch supplies new content for an existing segment. An ordinal supplies the event’s position in the stream. Several events can refer to one part, so the number of events rarely equals the number of rows a reader should see.

I tested the runtime’s `Timeline` class directly with an eight-event synthetic sequence. The test used a simplified result containing just the largest row. No model request or disk scan was involved.

| Ordinal | Event | Effect on the display |
|---|---|---|
| 1 | `ChatUserMessageAccepted` | The question has ID `r-user`. |
| 2 | `ChatRunStarted` | The answer has ID `r`. |
| 3 | `ChatReasoningPatch` | A provider thinking segment appears under `r`. |
| 4 | `ChatTextPatch` | The first text segment reads “Checking.” |
| 5 | `ChatFrontendToolCallRequested` | Call `c` requests `eval`. |
| 6 | `ChatFrontendToolResultReceived` | The result names `/demo/a` and 8,192 bytes. |
| 7 | `ChatTextSegmentFinished` | A second text segment reads “a is largest.” |
| 8 | `ChatRunFinished` | The run reaches its terminal state. |

The measured order was `thinking → text → tool → text`. The combined text contained only “Checking.” and “a is largest.” separated by a blank line. Delivering event 6 again after event 8 made `apply` return `false`. I then constructed a snapshot from the final entities and their creation ordinals, loaded it into a second timeline and compared the serialized results of `answers()`. They were identical.

This test isolates two properties. First, an already applied ordinal is ignored. Second, in this trace the snapshot retained enough information to recover the ordering without replaying every patch. The test did not contact an HTTP server or prove exactly-once execution of an external action. A renderer can deduplicate a card even when an external action would require its own safeguards.

The implementation in `web/runtime/src/chatapp/timeline.ts` maintains entities by kind and ID. Updating an entity preserves its creation order. `answers()` groups text and reasoning under their parent run, merges related tool records by call ID and sorts the resulting parts by creation order. Text segments have a parent encoded in their IDs. Reasoning and frontend tool records also carry parent references. Sorting by the last update would move a slow tool to the end of the response.

### Where the old scrolling problem came from

An early ncdu renderer created one answer element and appended subsequent tool cards below it. Every text update replaced the contents of the original answer and scrolled to the end. Once a tool had returned a long result, the newest sentence could appear above the visible part of the transcript. The browser had scrolled to precisely the location the code requested.

Bench’s `paintChat` in `web/bench/src/ui/threads.js` schedules work with `requestAnimationFrame`. It remembers whether the reader is near the end and which step disclosures are open. Its `stepsEl` groups completed steps so that a long sequence of evals can be folded. Pinboard’s `addStep` inserts a step before the text node. Both approaches suit a presentation that emphasizes the final answer. The ncdu requirement was to keep the text on either side of a call in its original position.

The runtime extension at `09122140` adds `onAnswer` to `Session.send`. The existing `onText` callback runs when the combined text changes. The ordered callback can report a tool or reasoning change while that text stays constant. Both callbacks derive from the same timeline. An application trying to reconstruct the missing order from `onText` alone has already lost the required information.

The page uses `startTurn` in `ncdu-app/ui/agent.js` to preserve an existing element for each part. This abbreviated pseudocode describes the important operations.

```text
on answer update
    remember the newest answer
    schedule one paint if no paint is pending

on paint
    for each part at position i
        find or create the element for (kind, id)
        update changed content
        keep local approval controls on an executing tool
        move the element to position i if necessary
    if the reader is following the end
        scroll to the new bottom

on completion
    flush a pending paint
    show failure or truncation if present
    keep the completed parts
```

The execution callback can create a tool card before the next scheduled paint. Both paths look up the same call ID. A second card would risk presenting two independent controls for one decision. Replacing the original card would discard its pending button handlers. Stable identity solves both problems.

The transcript watches changes in its own size and the size of its viewport. The reader can pause following by scrolling upward and resume with **Latest ↓**. The end check allows one CSS pixel because the height measurements are rounded and the scroll offset can be fractional. **Expand** changes the size of the pane. It leaves the conversation and its active controls in place.

## 3. What survives when the page closes

An application can preserve a conversation at several levels. It can retain the messages the provider needs to continue, the records that describe what the user saw, or the controls and preferences that make a particular project convenient to reopen. The three kinds of state have different owners and lifetimes.

Slop’s page service constructs the agent service under the server’s data directory. For this private launcher the directory is `private-app/state/data/agent/`. Its contents have distinct roles.

| Store | Meaning in this installation | Consumer |
|---|---|---|
| `sessions.db` | Session identity, ownership, application labels, settings and usage | Session lookup, listing and authorization |
| `turns.db` | Persisted conversation turns and their constituent blocks | Model conversation storage |
| `timeline.db` | Ordered events and projected entities for sessions | Live event delivery and saved snapshots |
| Application database document `threads/{self}` | Selected session ID and viewer-assigned titles | ncdu thread controls |
| Application database document `layout/{self}` | Dock tree, open views, proportions and parked views | ncdu layout restore |
| Actor SQL tables `fs_gen`, `fs_entries` and `fs_dirs` | Scan publication, named entries and directory totals | Current disk queries |

A **projection** here is the current state obtained by applying events to a particular entity. A series of text patches may update one message many times. A snapshot can retain the resulting message and its creation position without requiring the page to process all the intermediate text again.

During the original investigation, a count in the private databases found one session and six rows in the turn table. Applying Slop’s timeline code to the saved entities recovered seven questions, 33 thinking parts and 35 calls. The run records showed six finished runs and one failure. These measurements count different things. The counts alone do not establish which model blocks were committed at the instant a particular run failed. They do establish that counting rows in `turns` is an unreliable way to decide how many questions to draw.

### Reading history without executing it

Opening a live session gives the browser an event stream. It may also register the page as a tool executor. Viewing an old conversation requires neither operation. The runtime’s older `session.history()` reads message entities and returns role and text. That is sufficient for a simple text log. It omits the tool records that explain how the agent obtained its answer.

The runtime at `c55d8711` exposes `agent.transcript(id)`. It uses the existing session detail endpoint and passes the returned snapshot to the same `Timeline` implementation used during live delivery. The result is an ordered array of question and answer pairs. Either side can be absent. This is a shared runtime operation because Bench’s transcript viewer and a Grove history viewer would also need to reconstruct the order without registering tools.

```mermaid
sequenceDiagram
    participant U as Thread tabs
    participant A as Page agent API
    participant S as Slop session service
    participant T as Timeline
    participant V as Transcript view
    U->>A: list sessions for this page
    A->>S: GET sessions
    S-->>U: Session IDs, keys, titles and running state
    U->>A: transcript with selected ID
    A->>S: GET session by ID
    S-->>A: Authorized snapshot
    A->>T: reset with saved entities
    T-->>V: Ordered questions and answer parts
    V->>V: Render saved results and literal card specifications
```

The session service checks ownership and the app associated with the requesting view. The list operation is also constrained to the app. The client’s prefix filter separates families of ncdu keys for presentation. The server performs access control independently of that filter.

In `ncdu-app/ui/agent.js`, `restore` creates completed turns using the replay branch of `startTurn`. Previously saved tool code appears as text. The page can display a returned path and byte count without running the code. An inline Markdown card needs special treatment because the ordinary live renderer can fetch the rows for its query. Replay substitutes the saved card body for that live binding. In our example a historical query specification still says `top(1)`. Only a separately recorded result can tell us that it produced `a` yesterday.

This separation has an important consequence for export. A Markdown file contains literal blocks for the saved inputs, reasoning, answers and results. The JSON export retains the ordered turn structure and removes executor assignment metadata. Both use `claude.use('downloads')` and the host save dialog. A withheld result can be visible in the current page while the model conversation contains only a withholding notice. A subsequent export reads the server record. Manual `/eval` commands, unsent drafts and local results withheld from the model do not become a second stored transcript.

### Thread identity and the consequences of switching

The original private page chose a key from the reasoning effort. Two requests at medium effort therefore resumed the same conversation even when the user intended to start a new investigation. The revised key includes a UUID. Existing keys remain discoverable by their prefix.

| User action | Operation in `ncdu-app/ui/threads.js` | State affected |
|---|---|---|
| Open the workbench | `init` reads preferences, `refresh` lists sessions, `choose` fetches one transcript | The last selected ID is preferred when still present. |
| Start a thread | `createThread` constructs a key and calls `agent.open` | A new server conversation is available immediately. |
| Switch tabs | `choose` fetches the selected snapshot and closes the former page session | Draft text stays in a page-local map. Auto resets. |
| Continue an old thread | `connect` opens its stored key and checks the returned ID | The existing model conversation supplies prior turns. |
| Rename | `remember` writes the title override by session ID | The title in this workbench changes. The session key stays stable. |
| Change effort | The selector creates a new thread when one is active | The new session receives new inference settings. Earlier text is not copied. |
| Delete | The page asks for confirmation and calls `session.delete()` | The selected server session is deleted and the page removes its preference entry. |

Two details often explain confusing observations. First, the active session is opened lazily when continuing an older conversation. Reading the thread and sending a new message have separate code paths. Second, the saved preference covers the selected ID and titles. An unsent draft survives switching between tabs on the page, but a reload discards it. A run active in another tab appears as a snapshot here. **Actions → Reload threads** refreshes that view.

The viewer document path has two segments. `threads` identifies the collection and `{self}` resolves to the viewer’s document ID. The same convention applies to `layout/{self}`. A rule that adds a suffix after `{self}` violates Slop’s rule grammar. A three-segment document path also ends at a collection position. The two preferences use separate documents so that saving a resized pane cannot overwrite a thread title.

## 4. Bench keeps a project record alongside the session

A person working in Bench wants to answer questions that the generic model transcript cannot resolve. Which project version did the agent inspect? Which files changed? Did a proposal get accepted? Which preview frame had the failing control? Bench records application-specific information with messages and steps so it can reconstruct the work performed in a project.

The implementation spans three directories. `web/bench/src/model/project.js` owns the page’s project objects. `web/bench/src/ui/threads.js` presents them. `apps/bench/actor.js` implements persistence. The agent coordinator in `web/bench/src/agent/agent.js` connects those project objects to model calls and evals.

### Saving the suffix of a changing conversation

The initial project load returns thread metadata and message counts. `loadThread` requests individual messages when needed. After loading, it keeps a serialized copy of each message in `t.saved`. A growing reply ordinarily changes only the most recent element.

Suppose a saved thread contains four messages. A tool returns while the fourth message is streaming, so the fourth message gains a step. The first three serialized strings still compare equal. The page finds a common prefix of length three. The actor uses one-based message positions, so the request begins at position four.

```text
previous = [Q1, A1, Q2, A2_partial]
current  = [Q1, A1, Q2, A2_with_result]

prefix = length of longest equal serialized prefix
if messages changed or the list became shorter
    send metadata, from = prefix + 1, messages = current[prefix ...]
otherwise
    send metadata only

after the actor accepts the save
    remember the serialized current list
```

The actor checks ownership, upserts the thread metadata, deletes the old message suffix starting at `from` and inserts the replacement rows in order. A shortening from four messages to three requires `from = 4` and an empty replacement. Omitting the replacement in that case would leave the old fourth message in storage. A rename can send only metadata.

The optimization reduces transferred and rewritten message bodies. It still serializes the loaded thread to find the first difference. A reader evaluating the cost should distinguish the browser work from the SQL work. The algorithm also assumes a writer knows which earlier messages it retained. Comparing serialized values locally cannot resolve conflicting edits from two independent pages.

Bench’s **Download transcript** uses `transcriptMd` in `web/bench/src/ui/archive.js`. It includes project context, eval steps, logs and effects recorded by the application. The Bench actor’s `dropThread` removes its `messages` and `threads` rows. That operation alone does not demonstrate deletion of a Slop model session. The private ncdu implementation calls the session deletion API because its transcript is the session projection itself.

### What the agent receives before each turn

Bench’s `context` function inspects the current workspace, project files, active instances, visible frames, selected element, unresolved annotations called pins, check results, saved library functions and the thread’s saved variables. A **frame** is a running preview of the application at a particular route and size. A selected element can supply its tag, source position, route and a short text extract. The composer shows removable context controls in `paintChips`.

For example, asking “why is this button clipped?” is more precise when the request carries the selected element, source location and frame dimensions. The page can recalculate those facts for a new message even when the same model session continues. The selected element may have changed since the previous message.

In ncdu, a direct translation of Bench’s selection mechanism would transmit part of a private directory listing. The current private send path supplies a fixed description of the read-only index. Selecting a row in Inspector does not automatically attach the path to the next message. A future implementation could expose an explicit selection control showing the exact fields that would leave the page. This possible extension remains outside the reviewed revision.

## 5. When a summary changes what the model sees

A long conversation creates two different costs. A reader must find the relevant exchange in a growing transcript. A provider must process enough context to answer the next question. Collapsing old messages in the UI reduces the reader’s immediate workload. It changes the provider’s input only when the code constructing that input uses the collapse boundary.

This distinction is easy to miss in Bench. The thread menu offers commands to summarize earlier messages, edit a summary and forget it. To determine what those commands change, read `Agent.turn` before reading `Agent.compact`. The control flow matters more than the presence of the menu.

```mermaid
flowchart TD
    T["Bench begins a turn"] --> B{"Agent capability selected?"}
    B -->|Yes| K["Open or reuse session for project, thread and model"]
    K --> F{"Fresh session?"}
    F -->|Yes| H["Include earlier messages and any saved summary once"]
    F -->|No| C["Build current project context"]
    H --> C
    C --> S["Session sends prompt and context"]
    B -->|No| A["Sample path checks whether to compact"]
    A --> M["Build message list from summary and retained messages"]
    M --> P["Sample receives the constructed list"]
```

### How the cut is chosen

`compact` starts at the previous summary’s `upTo` position. It estimates the cost of each subsequent message using the length of its rendered form. In the reviewed source, the automatic check permits up to 28,000 rendered characters and 30 messages. Crossing either value makes the history eligible for compaction. These are Bench’s implementation constants. They measure JavaScript string length and message count. They do not predict a provider’s exact token count.

For automatic compaction the code walks backward, retaining at least four recent messages and aiming to keep the recent portion within 12,000 rendered characters. It adjusts the boundary to start the retained portion at a user message. A forced summary uses a shorter retention rule. With eight alternating messages and a forced cut that keeps the newest pair, the coverage is easy to inspect.

| Message numbers | Content | Treatment after the cut |
|---|---|---|
| 1–2 | First question and reply | Included in the summary |
| 3–4 | Follow-up and reply | Included in the summary |
| 5–6 | Investigation and result | Included in the summary |
| 7–8 | Latest question and reply | Available in full |

Here `upTo = 6`. JavaScript’s `slice(6)` starts at the seventh message. A later summary can use the previous text and the newly covered range. Bench also includes relevant marks from the project timeline. The quick model receives a request for a short structured summary. When there is no usable model answer, `plainSummary` assembles requests, opening reply lines and changed filenames. The saved record includes its coverage boundary and a field describing who produced it.

The sample path calls `compact` before assembling its request. The session path returns earlier in the function. When the session is fresh, `earlier` can prepend a saved summary and a portion of the prior conversation. On subsequent sends the same session already has history. Editing a Bench summary does not rewrite that existing session’s stored turns. This is the key qualification to any claim that Bench “automatically compacts agent sessions.”

An unlimited monthly Slop grant has no bearing on this distinction. Monthly accounting determines whether another request may spend tokens. A provider’s context limit determines what fits in one request. A run’s round limit bounds repeated provider calls, and Bench’s eval budget bounds the code executions within a turn. Each is checked in a different place.

### Recovering the evidence behind a summary

The practical loss in summarizing “the largest file was a” is that the phrase may omit the scan, units and query that made it true. Bench retains the original messages and exposes two complementary operations in `web/bench/src/agent/api/session.js`.

`session.recall` splits a query into searchable words, loads the selected threads and looks in message text, step code and step output. A result includes the message number, a short excerpt and whether the message lies in the summarized range. The score is the fraction of query words found. More recent hits break ties. The default search stays within the current thread when one exists, and the caller can explicitly broaden it.

`session.message` takes a message number and optionally a thread ID. It returns the message text and a structured list of evals with status, effects and bounded code and result excerpts. A reader who needs the complete original tool payload should inspect the stored source record. The code truncates fields returned through this interface.

The difference matters for ncdu. A user-facing search of local history could be implemented without sending matches anywhere. A model-callable search across every thread would give the model access to earlier paths and results unrelated to its current task. The current private worker has no transcript search action. Adopting Bench’s search algorithm and deciding who may invoke it are separate decisions.

## 6. What an eval is allowed to do

The model sees a tool name, a description and an input schema. From those three items alone, a reader cannot determine which operations are possible. The answer depends on the runtime that evaluates the code, the functions the application exposes to it and the checks performed by the receiving service.

### Bench’s execution path

Bench’s `Agent.turn` creates a step before executing code. Its budget check accounts for parent delegations. In Ask mode the step waits for a decision. A declined step returns a structured refusal. For TypeScript input the page can strip the types before evaluation. That transformation does not establish type correctness.

The worker in `web/bench/src/worker/worker.js` supports QuickJS and a fallback implementation in the worker’s own JavaScript environment. The page-side `agent/sandbox.js` passes host calls back to a registered API. `core/api.js` validates and guards those calls. In particular, `guard` examines the operation’s declared write category. Read mode rejects operations marked as writes. Tests mode restricts file writes to scenario and fixture paths. Reviewing a new API method therefore requires checking its registration as well as its function body.

For project file edits, `agent/eval.js` accumulates writes in a transaction. A successful eval can commit the changed files together. The effects record includes the commit reference and changed paths. This permits the UI to explain what a step changed. A failed or conflicting file commit has a different meaning from a successful commit that a person later declines to accept into the draft.

A **proposal** is a separate workspace reference in which a change can be inspected. `workspace` chooses a draft or proposal according to the thread’s settings. `proposalDone` determines what changed and can discard an empty proposal. The thread UI can direct the person to Review or invoke the project’s accept operation. The acceptance handler distinguishes an applied change from a conflict caused by intervening draft edits. This explains why a transcript alone cannot establish the current contents of the draft.

### Variables that survive an eval

A Bench worker can keep a JavaScript context for a thread so a name defined in one evaluation remains available in the next. The thread also receives a snapshot of variables that can be saved. The next worker can restore those values from `th.scope.vars`. The scope display distinguishes saved names from values skipped during serialization. A live function or another nonserializable object may exist in a running worker without being reconstructible after a reload.

Suppose an eval remembers the array returned by the first scan. Even if the array survives a worker restart, its measurements still describe generation 1. Storing a query definition instead allows the workbench to compute fresh measurements when requested. A disk tool that retains both should identify which value is a recorded observation and which is executable.

The private ncdu worker deliberately has a different lifetime. Manual commands can use `vars` and `forget` in the page’s reused worker. Each private model call gets a new worker. The manual worker is page-scoped, so switching conversation tabs does not create independent manual variable sets. An agent session can remember the text returned by a previous tool even when the JavaScript variable that produced it no longer exists.

### Private disk permissions and data disclosure

The private deployment stages the workbench with its own actor and manifest. `private-app/worker.py` assembles the worker’s dependencies for an isolated frame. The frame uses an opaque origin and a content policy that denies network connections. The page receives the worker’s requested actions over a message channel. Its dispatch code chooses the allowlist from the invocation’s origin.

| Operation | Model eval | Manual console or owner UI |
|---|---|---|
| Run or explain declarative queries | `q.run`, `q.explain` | Same |
| Inspect published metadata | `scan.status`, `scan.errors`, `file.stat` | Same |
| List saved tiles | `tile.list` | Same |
| Save a query or change a tile | No worker permission | `q.save` and tile create, update or delete |
| Start or cancel a scan | No worker permission | Owner controls call the actor directly |
| Read file contents, run a shell or modify host files | No private actor action | No private actor action |

There are two decisions in a reviewed model call. The person can decline the code before execution. If it runs, the person can inspect the result and decline to send it. **Auto** skips those two prompts. The same read action list remains in force. The model can still request a result containing names and sizes, which Auto will send to the configured provider. The **Stop** action cancels the send and resolves pending decisions. It cannot recall information already sent.

A significant difference from Bench follows. A Bench proposal is useful because the authoring application has a legitimate write target. In ncdu a model can propose a declarative tile in its reply. The owner can choose to save that view. This operation writes a document in the application store. It requires no filesystem write capability.

## 7. Delegation and the cost of a child thread

Two tabs containing independent conversations are sufficient for two unrelated investigations. Delegation has additional requirements. The caller gives another agent a task, determines what data and workspace it can see, limits its work and receives an answer that can affect the caller’s next step.

Bench defines its roles in `web/bench/src/agent/roles.js`. The `delegate` method in `agent/agent.js` uses the role to create a child thread with a parent reference. It records the relationship with the caller’s step and writes a project event. The UI can therefore open the child investigation from the parent’s transcript.

| Role | Intended task | Workspace consequence |
|---|---|---|
| Explorer | Inspect code, instance data and frames | Reads through the constrained API |
| Reviewer | Examine a proposal, changes and preview checks | Reads the selected proposal and reports a verdict |
| QA | Exercise scenarios and record failures | File changes are restricted to test material |
| Builder | Implement a requested change | Works in its own proposal for review |

The child receives a budget linked to its parent. Bench computes the smallest amount remaining among the ancestors, reserves room for the caller and caps the child’s allowance by the requested amount. Each attempted eval that passes the budget check increments the counters up the chain. The implementation also limits delegation depth. A long sequence of children cannot each obtain an independent copy of the parent’s full allowance.

The implementation distinguishes a child that owns a proposal from a child working inside its caller’s transaction. A parent cancellation propagates through an abort signal. Together these details make delegation substantially more involved than opening another tab. For the private disk workbench an independent new thread already provides a clean model conversation. There is no parent-child request protocol, shared eval budget or automatic return of findings between threads.

## 8. Two more implementations worth reading

Grove and Pinboard address a problem that Bench’s project model can obscure. The user expects continuity even when the model configuration changes. The server fixes several settings when it creates a session. An application must therefore choose what remains constant when opening a session under different settings.

### Grove includes the instructions in the identity

In `apps/grove/agent.js`, `session(th)` computes a key from the preset ID, visible thread ID, model tier, effort and a hash of the system instructions. The hash distinguishes versions of the instructions. A session opened with an earlier guide would otherwise continue using that guide even after the app updated its code.

`sendAgent` tests whether the session is fresh and whether it has already received earlier turns. It excludes the current question and its pending reply from the earlier history, renders the remaining turns, retains the most recent 20,000 string units of that text and adds the current lab context. `fitBytes` then uses a UTF-8 encoder to bound the complete context. After a successful send the entry is marked as primed.

For example, changing from medium to high effort in the same Grove thread creates a different key. The person can keep reading the same local conversation. The new server session receives a bounded representation of what preceded it. Returning to a previously used key can resume a different server history. A local thread that spans settings therefore cannot be reconstructed by fetching one arbitrary session.

Grove’s `persist` keeps the most recent 30 entries of each thread’s turn list and shortens saved step results. Its purpose is to reconstruct the lab interface. The application also records that the person stopped a prior request and includes a direction against continuing that work on the next send. The ncdu implementation makes a different choice. Changing effort opens a separate visible thread and carries no prior transcript across automatically.

### Pinboard distinguishes an attachment from its label

Pinboard’s composer accepts dropped or pasted images and can include selected clips. The application prepares labels so a person can inspect the selected material. In the reviewed revision, the agent branch calls `s.send` with text and context. The sample branch can add `opts.images` containing image blobs when image support is available.

This distinction corrects an easy misreading of the UI. A filename in a message establishes that the application supplied a label. It says nothing about whether the provider saw pixels. Conversely, Slop’s runtime already supports images on agent sends through `SendOptions.images` and the preparation functions in `web/runtime/src/images.ts`. The Pinboard behavior follows from that application’s call site. A reader deciding whether another app needs a runtime change should inspect both ends.

Pinboard also records the board’s history index when a step starts. For a completed step that changed the board, `A.revert` can ask `PB.revertTo` to restore the earlier position. Later board operations may lie after that position. The meaning is “return to before this step,” which differs from selectively applying the inverse of a single edit.

Pinboard’s `save` retains a bounded local representation with up to 12 threads and the last 40 messages per retained thread. It shortens step code and result strings. This makes the local panel convenient to restore while leaving a separate question about what the model service has retained. In ncdu, deleting a thread and undoing a filesystem action are unrelated. The private agent has no operation that could restore or delete a host file.

## 9. The dock has its own persistence model

A conversation must remain usable when its view changes position. The full Form Skate workbench supplies the reference interaction in `formskate/app/ui/dock.jsx`. The companion design-system archive illustrates thread tabs, the composer, steps and approvals. The ncdu application already had a tree representation for split panes. The missing behavior was visible feedback during a move and a reliable commit of the final geometry.

A **tile** in this layout is a tab group with an active view. A **split** stores an orientation, child nodes and proportional sizes. A saved analysis tile is a different object. It is a document describing a visualization, which the dock can display as a view named `tile:<id>`. Closing its tab removes the view from the layout. Deleting its document changes the saved analysis.

Suppose the left side contains Navigator and Docs as tabs. The right side contains Agent. Drag Docs to the right edge of Agent. The operation removes Docs from its old group, places it beside Agent and normalizes the tree. Adjacent splits with the same orientation can be combined while preserving their relative proportions.

```mermaid
flowchart TD
    subgraph A["Before"]
      R["Horizontal split"] --> L["Navigator and Docs"]
      R --> M["Agent"]
    end
    subgraph B["After dropping Docs on the right edge"]
      S["Horizontal split"] --> N["Navigator"]
      S --> P["Agent"]
      S --> D["Docs"]
    end
```

With equal halves initially, Navigator retains half the width and the two views on the right receive one quarter each. Flattening the intermediate split must multiply the parent share by each child share. Assigning equal thirds would resize an unrelated pane. The normalization logic in `ncdu-app/lib/dock.js` also removes empty groups, collapses single-child splits, repairs colliding IDs and preserves references to temporarily unavailable views.

`targetAt` in `ncdu-app/ui/layout.js` measures the pointer relative to the tile body. The normalized distances to its four sides are `x`, `1 − x`, `y` and `1 − y`, where each coordinate is a fraction of the corresponding dimension. The smallest distance determines the nearest edge. The outer 22 percent and five-pixel drag threshold follow the reference implementation. A point at `(0.80, 0.04)` is closer to the top than to the right. A chain that checked the right side first would give a different answer.

The tab strip has a separate insertion rule. The pointer crosses each tab’s midpoint to change the insertion index. A body-center drop joins a group. A drag toward an edge previews the target half. Escape and pointer cancellation discard the proposed move. No action in this sequence requires the model.

Resizing uses the two adjacent cells. Let their shares of the parent be `a` and `b`. If the pointer moves the boundary to a fraction `f` of their combined span, the new shares are `(a + b)f` and `(a + b)(1 − f)`. Their sum remains unchanged. The implementation updates the adjacent flex weights during the drag and passes the final sizes to `setSizes` on release. This corrects the earlier release handler that submitted the original tree.

The layout renderer can rebuild its DOM after a move. The Agent view reuses its existing chat node when it returns to the layout. That preserves pending approvals and unfinished text during rearrangement. A full page reload takes a different path through `threads.init` and the persisted transcript. Unsaved input illustrates the difference immediately.

## 10. A feature index for the next investigation

The following table identifies the first function to inspect for each behavior. Paths beginning with `agent/`, `model/`, `core/`, `ui/` or `worker/` in the Bench rows are relative to `web/bench/src/`. The last column describes the private ncdu workbench at the recorded revision.

| Behavior | Implementation to read | Private ncdu behavior |
|---|---|---|
| Visible threads and title changes | Bench `model/project.js`, `newThread`, `saveThread` and `loadThread` | Session tabs and per-viewer title overrides |
| Transcript and JSON export | Bench `ui/threads.js`, `threadMenu` and `ui/archive.js`, `transcriptMd` | Both formats come from the authorized snapshot |
| Ordered live answer | Slop `web/runtime/src/agent.ts`, `#derive` and `chatapp/timeline.ts`, `answers` | Thinking, text and tool parts retain their positions |
| Summaries and retained history | Bench `agent/agent.js`, `compact`, `messages` and `earlier` | No app-level summary editor or automatic handoff |
| Searchable earlier steps | Bench `agent/api/session.js`, `session.recall` and `session.message` | No model-callable transcript search |
| Selection, pins and bookmarks | Bench `ui/threads.js`, `paintChips` and `msgEl`, plus `Agent.context` | No automatic attachment of selected disk paths |
| Restorable variables | Bench `worker/worker.js` and `agent/agent.js`, `th.scope` | Manual variables live in the page worker. Private model executions are isolated. |
| Review and mutation policy | Bench `core/api.js`, `guard`, `agent/eval.js` and `acceptProp` in `ui/threads.js` | Two consent decisions, a read-only model and user-saved views |
| Child investigations | Bench `agent/roles.js` and `Agent.delegate` | Independent threads only |
| Settings and instruction version changes | Grove `apps/grove/agent.js`, `session` and `sendAgent` | Separate thread on effort change, no instruction hash in the key |
| Image delivery and step reversal | Pinboard `apps/pinboard/js/agent.js`, `imagesToSend`, `A.revert` and the two send branches | Text and metadata only, no host undo operation |
| Tile arrangement | ncdu `ui/layout.js`, `targetAt` and `lib/dock.js`, `splitWith` | Preview, split, join, reorder and persisted sizes |

### Three questions that distinguish future work

The first question is **which evidence should survive a rescan?** The current system preserves the outputs that reached the session. A future investigation record could additionally retain a query definition, generation, units and a bounded result chosen by the owner. Re-executing that query could then produce a separately labeled comparison with the current generation.

The second question is **which context may leave the machine?** Bench’s selection controls and Grove’s history transfer are useful precedents. A private disk selection may contain confidential project names. A local preview of exactly what would be attached would let the person decide whether a count, extension histogram or named path is appropriate. An explicit choice would also make a summary transfer between sessions visible.

The third question is **which operations need independent authority?** Search, bookmarks and per-thread draft recovery are local data-management features. A model-driven search across all conversations, delegated work and automatic transfer of earlier results expand the information available to a provider. Project editing and undo introduce a different class of effects. These are distinct decisions, even if each would appear in the same Actions menu.

## 11. Reproducing the observations

The most useful verification exercises isolate a single transformation. A basic query can prove that data changed between generations. A timeline test can prove that order survives reconstruction. Neither verifies browser scrolling. The following checks separate the evidence by layer.

| Observation | Evidence and limits |
|---|---|
| A rescan changes the largest result | Two controlled scans using `ncdu-app/test/helpers/db.js` and the real scanner and query builder. The input provider returned synthetic entries. |
| Ordered parts survive snapshot reconstruction | Eight synthetic events passed directly to Slop’s `Timeline`. The original and reconstructed turn arrays serialized identically. |
| Viewing history need not register a tool | `web/runtime/test/agent.test.ts` asserts that transcript retrieval makes a single GET and checks the recovered thinking, tool and text parts. |
| The UI distinguishes review from Auto | `private-app/check-ui.cjs` exercises model RPC restrictions, withheld output and automatic read-only execution with synthetic code. |
| Reopening a thread leaves old code inert | The same harness restores an old eval, checks for unexpected writes, switches sessions and exercises both export formats. |
| Layout geometry and persistence | `ncdu-app/test/dock.test.js` tests the tree operations. The DOM harness supplies rectangles and synthetic pointer events. It does not measure browser-native touch, wheel or dialog behavior. |

The helper below reproduces the two-scan experiment from the `ncdu-app` directory using Node and the repository’s SQLite test helper. It supplies directory entries directly and never opens a real directory for scanning.

```js
const { open, sqlApi } = require('./test/helpers/db')
const { scanner } = require('./lib/disk')
const { makeRuntime } = require('./lib/components')

async function measure() {
  const db = open()
  const ctx = { now: 1 }
  let scheduled
  let entries = ['a', 'b'].map((name, i) => ({
    name, kind: 'file', mtime: 1, nlink: 1, linkKey: '',
    size: 8192 / (i + 1), alloc: 8192 / (i + 1)
  }))
  const alarm = { at(time, name, data) { scheduled = data } }
  const disk = { walk: async () => ({ entries, next: '' }) }
  const index = scanner(sqlApi(db), alarm, disk, { sleep: async () => {} })
  const { files } = makeRuntime({
    exec: ir => index.run(ir), gen: index.current, now: () => 1
  })
  try {
    for (const remaining of [entries, entries.slice(1)]) {
      entries = remaining
      index.start(ctx)
      await index.step(ctx, scheduled)
      const r = await files().top(1).run()
      console.log(r.explain.gen, r.total, r.rows[0].path, r.rows[0].size)
    }
  } finally {
    db.close()
  }
}
measure().catch(error => { console.error(error); process.exitCode = 1 })
```

Expected output is `1 2 /demo/a 8192` followed by `2 1 /demo/b 4096`. If the first answer in an old transcript changes after this second scan, inspect the replay renderer for an unintended live query. If the saved query continues to show the first answer, inspect how the actor selects the generation and how the page refreshes the result. The two symptoms identify different defects even though both concern the same visible filename.

## Source revisions and further reading

The project references below identify the revisions examined. Paths in the text are relative to these checkouts. The two Slop revisions matter because the ordered answer and read-only transcript APIs were added after the example applications were written.

- **ncdu-agent** at `1fbac793718b94b3bc1cf7c59da6cdbe46c87e0e` in `/home/manuel/code/wesen/2026-12-13--ncdu-agent`. Start in `ncdu-app/ui/` with `threads.js`, `agent.js`, `eval-worker.js` and `bridge.js`. The actual deployment is specified by `private-app/run.sh`, `private-app/app.json`, `private-app/worker.py` and `private-app/actor.js`. The integration diary is in `ttmp/2026/12/12/NCDU-003--private-local-ncdu-on-slop-desktop/diary/01-implementation-diary.md`.
- **Slop applications** at `2c208c71c2f9eaffe1a189fb3b7356fb04a15f34` in `/home/manuel/code/wesen/slop-computer`. Read [Bench’s coordinator](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/web/bench/src/agent/agent.js), [project persistence](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/web/bench/src/model/project.js), [the actor](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/apps/bench/actor.js), [thread controls](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/web/bench/src/ui/threads.js), [Grove](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/apps/grove/agent.js) and [Pinboard](https://github.com/go-go-golems/slop-computer/blob/2c208c71c2f9eaffe1a189fb3b7356fb04a15f34/apps/pinboard/js/agent.js).
- **Slop runtime** at `c55d87116bed828714ebbd0d783486b44b223e70` in `/home/manuel/code/wesen/slop-worktrees/ncdu-hostfs`. See [the page agent API](https://github.com/go-go-golems/slop-computer/blob/c55d87116bed828714ebbd0d783486b44b223e70/web/runtime/src/agent.ts), [timeline projection](https://github.com/go-go-golems/slop-computer/blob/c55d87116bed828714ebbd0d783486b44b223e70/web/runtime/src/chatapp/timeline.ts), [session delivery](https://github.com/go-go-golems/slop-computer/blob/c55d87116bed828714ebbd0d783486b44b223e70/web/runtime/src/chatapp/session.ts), [service authorization](https://github.com/go-go-golems/slop-computer/blob/c55d87116bed828714ebbd0d783486b44b223e70/pkg/doors/pages/agent/agent.go), [the runtime tests](https://github.com/go-go-golems/slop-computer/blob/c55d87116bed828714ebbd0d783486b44b223e70/web/runtime/test/agent.test.ts) and [Slop PR 69](https://github.com/go-go-golems/slop-computer/pull/69).
- **Form Skate**. The supplied `form-skate-workbench-full.zip` contains `formskate/app/ui/dock.jsx`. The supplied `form-skate-agent-design-system(2).zip` contains the `ThreadTabs`, `Composer`, `Step` and `Approval` examples under `form-skate-agent/components/`.
- **Earlier project reports**. [[PROJECT REPORT - NCDU-001 - Disk usage assessment on slop - A Technical Deep Dive|The initial disk workbench]], [[PROJECT REPORT - NCDU-002 - Publishing a disk index one actor turn at a time|Index publication]], [[PROJECT REPORT - NCDU-003 - Running a private disk workbench under Slop Desktop authentication|Private Desktop authentication]] and [[PROJECT REPORT - SLOP3-044 - Granting one Slop actor a directory without granting file reads|The host filesystem boundary]].
