---
title: "Streaming a model response into Relay on Sculpt"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, blink, v8, relay, inference]
tickets: [GENODE-044]
---

# Streaming a model response into Relay on Sculpt

A Relay chat in a native Sculpt window asked Bling’s Qwen4 for a statistics card. Within 4.90 seconds the application had drawn the card, registered it as a workspace object and received a final sentence from the model. The callback ran in the guest document. Two provider calls ran through a Pi client on the Linux host. A separate JavaScript service inside Sculpt held the authorization for that connection.

This article follows the request through Blink, three JavaScript service roles, the QEMU operator connection and the configured providers. It compares a deterministic fixture, a live host browser control and three guest observations. The measurements explain why the time displayed below an answer includes more than the model request and why a working model picker gives only partial evidence of a successful port.

## One user message can contain several calls

The user asked Relay for a statistics widget. The three measurements in the prompt came from the first set of experiments in this article. The fastest of those observations was 1,132 milliseconds. The complete widget request took 3,943 milliseconds. These numbers describe different operations. The first asks what happened when a small test function returned a fixed string. The second includes a full application prompt, a catalog of sixteen tools and a callback that constructs an object in the application's workspace.

Look at the result in Figure 1. The selected model appears below the composer. The small line above the statistics names the JavaScript function that ran in the page. The object in the middle has an identity and a title. Its entry in the sidebar opens the same object. The last line beneath the widget is text produced after the application reported the result of the call. The events panel records the second provider call finishing. These details explain the requirement that drove the implementation. To port Relay, we needed a model request that could **suspend while the page performed work**, then continue with the outcome.

![Chrome running Relay on the host with a Qwen4 statistics widget](_assets/genode-044-host-bling-widget.png)

*Figure 1. Google Chrome on the Linux host, running the packaged Relay document with the original statistics widget, the two JavaScript service implementations and a live Bling Qwen4 request. The three values inside the widget came from the separate short-message tests. The 3.94 s shown below the reply is the elapsed duration of the widget request itself.*

The word *message* has several meanings here. In the conversation view, a user message and its reply form a pair. In the model's context, the same pair may include an assistant tool call, a tool result and another assistant message. At the transport level, a single model message may require many requests over the guest's channel. If we count all of them as equivalent units, an investigation of slow responses will quickly lead to incorrect conclusions.

We use the following vocabulary throughout this article.

| Entity | What determines its lifetime | What it identifies |
| --- | --- | --- |
| Chat | Created or deleted by the user | A conversation in the durable workspace |
| Session | Identified by chat, model, prompt version, effort and branch | The model context retained for a particular conversation configuration |
| Run | Begins on an accepted send, ends with completion, failure or cancellation | One reply in progress |
| Round | Begins when the model provider is called | One provider request and its stream |
| Tool call | Named by the provider within a round | A request for the page to perform a specific action |
| Transport request | Begins on one send to the service, ends on its direct reply | A single operation such as fetching the current events |

Suppose a user submits one question, Qwen requests one tool, and the result is sufficient to finish the answer. There is one run and there are two rounds. In the live browser example the page made eighty poll requests, plus a send, a result, an open and two catalog requests. The provider did not receive eighty copies of the prompt. The polls read parts of the response already available on the host. The distinction is important for both cost accounting and diagnosis.

## Which original code still runs?

The application is Slop Computer's Relay. Its source lives in `apps/relay`. The code that reduces a stream into objects in a conversation can run in either Node or a document. The code that creates a widget requires the page's workspace, its views and its store. We preserved those responsibilities. The change of operating system alters how the page obtains a model capability and how that capability reaches the configured providers.

It helps to start with the call site in Slop's `apps/relay/js/agent.js`. A chat has a selected model, a mode, a branch and an optional reasoning level. When a user sends a message, `sessionFor` looks for a local attachment. If none exists, it creates one with the tool declarations appropriate to that chat. The following abbreviated code retains the relevant arguments.

```js
const pick = RC.openOptions(models(), c.model, c.level)
const s = await AG.agent.open(key, {
  title: c.title,
  system: RC.SYSTEM,
  ...pick.opts,
  maxRounds: 30,
  toolTimeout: 30 * 60000,
  tools: toolsFor(c.id, !!c.parent),
})

const off = s.on(event => run.onEvent(event))
try {
  const result = await s.send(prompt, {context, images, signal: run.ctl.signal})
  run.truncated = result.truncated
} finally {
  off()
}
```

The application supplies a function with each tool. A JavaScript function cannot be represented faithfully in a JSON request, and the host process has no reference to the document objects the function uses. A tool declaration therefore divides into two parts. The name, description and input schema travel to the configured model. The callback remains in a map in the document. This permits the host to describe a function to a model without executing any application code on the Linux machine.

Consider the three forms of the same operation.

| Location | Representation of `show_widget` |
| --- | --- |
| `apps/relay/js/core.js` | A declared tool name, an explanation and a schema requiring `kind`, `title` and `props` |
| `apps/relay/js/agent.js` | A callback associated with a chat, a run, the caller's cancellation signal and a tool-call ID |
| Pi model request | A tool description with `parameters` set to the page's input schema |

The original web implementation of the capability in `web/runtime/src/agent.ts` relies on a chat service. A user has a view, permissions and an HTTP connection. The chat client keeps a timeline and associates a message with the result of its submit request. On Sculpt the trusted document uses a Report connection to its own worker. An existing independent model service cannot assume an ordinary browser origin or an HTTP stream. The parts we need from that implementation are the semantics the page observes, including keyed sessions, subscriptions, tool results and the promise returned by `send`.

The new browser capability implements that surface in `workspace/studio/relay/agent.js`. Slop itself remains unchanged. The build script in `workspace/studio/relay/build.mjs` inserts the capability before the original page scripts. Its binding makes `claude.use('agent')` return `window.relayAgent`. A student tracing a missing picker entry can start with `refreshLimits` in the original application, follow `agent.limits()` into the inserted script and stop at one call to `window.relayCall('agent', payload)`. Everything after that call belongs to the Sculpt side of the implementation.

## Tracing one operation through the operating system

Sculpt runs the page in a native Blink component and starts a standalone JavaScript worker for Relay. The two components have different resources. The document has a DOM and a GUI view. The worker has the application's private storage grant and an import of `vault.run`. A second worker, the vault, holds the grant that enables a model connection. The model client runs on the Linux host. The model itself runs at a provider selected from the operator's configuration.

This arrangement answers a frequent question about putting JavaScript applications on an operating system. Two services can both execute on V8 without any shared JavaScript objects. The manager knows which service sent each request through its Genode session label. The API at the receiving service operates on a serialized value. Sharing an engine implementation confers no automatic right to read another component's memory or execute its functions.

```mermaid
flowchart TD
  subgraph Guest["Sculpt guest on Genode base-hw"]
    P["Blink document: Relay and page tools"]
    W["Relay V8 worker"]
    D["Private Records database"]
    F["Fleet manager"]
    V["Vault V8 worker"]
    P -->|"Report, target agent"| W
    W -->|"store operations"| D
    W -->|"RPC vault.run"| F
    F -->|"call with request string"| V
    V -->|"inference request"| F
  end
  subgraph Host["Linux operator"]
    B["bridge.mjs"]
    A["agent.mjs and Pi SDK"]
    O["studio CLI"]
    B -->|"private stdin"| A
    O -->|"operator.ctl"| B
  end
  F -->|"QEMU operator socket"| B
  B -->|"correlated reply"| F
  A --> L["LunaRoute"]
  A --> Q["Bling Qwen4"]
  style V fill:#e3eee8,stroke:#416954,color:#202e26
  style A fill:#e8ecf2,stroke:#596f86,color:#212932
```

The request starts as a JavaScript value. For example, `{op:"limits"}` asks for the available models. The document's channel wraps it with a target name. The worker routes the request to the vault through the ordinary service RPC path. The manager checks imports, the provider identity and the method. The vault parses a string and issues an inference request. The manager assigns a number to the request and emits an unsolicited message to the operator.

The model process returns a restricted catalog. The bridge sends a reply containing the number assigned by the manager. The manager resolves its outstanding request. The vault returns the serialized result to Relay's worker. The worker parses that result and the document receives it through its state callback. The reply contains no SDK object, HTTP headers or provider credential.

The relevant code crosses several directories. In this article a path beginning with `workspace/` or `services/` is relative to `sculpt-lab/source/repos/gems/experiments/` unless marked otherwise.

| File | Function to inspect | What to observe |
| --- | --- | --- |
| `workspace/studio/relay/channel.js` | `relayCall` and `genode.onstate` | The document has one pending native reply |
| `workspace/studio/relay/service.ts` | `relay` | The agent target invokes `vault.run` with a JSON string |
| `workspace/studio/fleet/worker.js` | `control`, `rpc` and `api.transport` | A reserved control path is available to the vault |
| `workspace/studio/fleet/manager.js` | `invoke`, `handle`, `inference`, `bridgeReply` | The caller is checked before an inference message can leave |
| `services/js/runtime.js` | The operator message branch | A correlated model reply resolves a pending request |
| `workspace/studio/relay/host/bridge.mjs` | `incoming`, `infer`, `command` | Operator traffic is divided into two classes |
| `workspace/studio/relay/host/agent.mjs` | `receive` | Physical lines become authorized logical operations |
| `workspace/studio/relay/host/sessions.mjs` | `Sessions.dispatch` and `Run.execute` | One run can outlive several completed requests |

The separation between an application request and an operator request is particularly useful here. The user can run the Studio command-line tool while the document asks the model for an answer. Both actions ultimately pass through the same QEMU character channel. Preserving both uses required a specific change to the host process.

## Two kinds of traffic on a single operator connection

Before an inference service was connected, `studio/deploy.py` opened the operator Unix socket, wrote one JSON command and read one JSON reply. The connection could then close. The dispatcher did not need to identify a reply because the caller was waiting for exactly one. Model requests originate in the guest. They can arrive while the host is waiting for a response to a command. A permanent reader must distinguish them.

The bridge now owns that socket while it is running. It creates a second socket for the existing CLI at the operator path with `.ctl` appended. That local socket is created under a restrictive umask and has mode `0600`. Ordinary requests go through a single promise queue. At most one unnumbered reply is outstanding. The manager assigns each unsolicited model request a number. The associated reply goes back through a separate dispatch path, without waiting for the ordinary queue.

```text
Studio CLI                 Bridge                   Guest manager
    | list                    |                           |
    |------------------------>| list                      |
    |                         |-------------------------->|
    |                         |   inference 7, poll       |
    |                         |<--------------------------|
    |                         | ask local model process   |
    |                         | bridge 7, events          |
    |                         |-------------------------->|
    |                         | ordinary list reply       |
    |                         |<--------------------------|
    | list result             |                           |
    |<------------------------|                           |
```

The same rule matters at startup. A previous connection may already have provisioned the vault. Before replacing a grant, the service requests a lock and waits for it to complete. If processing the lock required the provisioning command to return first, both processes would wait indefinitely. Here the bridge can stop the old agent, answer the lock and then read the ordinary provisioning result.

A request from the CLI cannot supply an arbitrary `bridge` reply. The proxy also refuses direct `vault.run` or `vault.provision` calls. It accepts `status` and `lock`. These checks keep model transport separate from the ordinary control protocol. They do not protect the VM against an administrator who controls the host or who can replace trusted service code. This is a single-user experimental deployment.

A test in `scripts/check-bridge.mjs` exercised exactly the order shown above. A simulated QEMU peer accepted the real bridge connection. During provisioning it forced a lock. It later received a `list` from the actual Studio executable and withheld that reply while the fixture performed a model run. The CLI eventually received its own list result. Two other CLI requests returned to their matching callers. A lock followed by a second open of the same name produced a fresh session. These are tests of the transport and lifetime rules. A simulated operator peer cannot establish whether a specific guest image routes the request correctly.

## Why the model picker needs more than a list of names

The first provider experiment produced a useful failure. Calling `ModelRuntime.create()` on the installed Pi package returned Bling's Qwen4 entry. Neither of the two desired LunaRoute entries was available. The configured Pi CLI could list both. The difference was in the loading of provider extensions. A model identifier in a settings file did not establish that the program creating the request had a provider implementation for that identifier.

The operator uses an existing installation of Pi 1.8.0 and its matching `pi-ai` package. On the development host, the Pi executable resolves to `dist/bundle/cli.js` inside the installed package. The helper `installed` resolves that path and loads the SDK. It calls `createAgentSessionServices` with the package directory as its working directory. It disables the ordinary skills, prompt templates, context files, themes and built-in MCP extension for this use. The service initialization registers the configured provider extensions. It does not start a coding conversation with host shell commands.

These details affect reproducibility. A different Pi release may expose a different package layout. The providers configured on the operator's machine determine which of the three approved entries exist, which input types they accept and which effort values they report. The client deliberately restricts the public catalog to the configured routes for this experiment.

| Relay choice | Provider and model | Default effort here | Inputs reported by this installation |
| --- | --- | --- | --- |
| Fast | `lunaroute/glm-5.3-flash` | low | Text and images |
| Balanced | `lunaroute/deepseek-4.1-flash` | medium | Text and images |
| Deep | `bling/q4` | low | Text |

The third entry is a local deployment choice. This installation describes it as Qwen4 35B-A3B NVFP4 plus DFlash2. The host configuration determines the actual address for Bling. The page supplies neither a URL nor an authorization header. The two LunaRoute entries additionally use the three session metadata headers found in Slop's `pkg/llm/gepp/backend.go`. A freshly generated session identity associates requests from the model process.

The original page translates its choices using `RelayCore.openOptions`. The Fast tier becomes `quick`, Balanced becomes `default` and Deep becomes `complex`. An explicit provider selection has a different form. For example, `bling/q4:high` names a provider, a model and an effort. The selection logic checks whether the entry is in the restricted catalog and whether that model supports the effort. The direct model reference takes precedence over the tier when present.

![Relay lists the three model configurations in a native guest window](_assets/genode-044-guest-picker.png)

*Figure 2. The actual guest model picker. Three entries appear as named tiers and again as explicit provider choices. The open menu describes the supported inputs and efforts from the model catalog. The authorizing process has supplied a usable grant by this point.*

A model may appear in the installed SDK yet be unavailable to this copy of the desktop. The operator can start the bridge with a restricted provider list, and an operator who has locked the vault can leave the UI running without a model connection. The picker is evidence of discovery and access. A completed answer is separate evidence that the host could reach the provider.

### Who holds the credential?

The first implementation plan left the model credentials entirely on the operator's machine. The requested experiment subsequently added an isolated vault **inside Sculpt**. We retained the configured provider integrations and moved the decision to attach the model process into a separate JavaScript service. This changed the design of the first connection and of lock handling.

The operator calls `credentials(piPath)` in `host/import.mjs`. It asks the installed SDK for the credentials associated with the approved providers. The private result is passed to `vault.provision` over the operator route. No key belongs in the document, the application package manifest, the model picker, the log of an event or a shell argument. The vault service holds the grants in the worker's memory. On this guest a reboot produced an empty vault. Provisioning made the provider names available in the service's status. The first catalog request caused the service to attach.

The service in `relay/vault/service.ts` permits only the model operations used by the page. Upon the first authorized request it sends a private `authorize` message to the operator. The bridge starts a model subprocess and writes this message to its standard input. The first direct physical line is the only location that accepts authorization. A later operation or a request reconstructed from fragments cannot change the grant. When the service locks, it drops its grant and causes the bridge to terminate the process that held the active model sessions.

```mermaid
sequenceDiagram
    participant O as Operator
    participant V as Vault worker
    participant R as Relay
    participant A as Host model process
    O->>V: provision via private operator RPC
    V-->>O: accepted
    R->>V: run(limits)
    V->>O: authorize through Fleet
    O->>A: first private line
    A-->>O: ready
    O-->>V: ready
    V->>O: limits
    O->>A: limits
    A-->>O: picker entries
    O-->>V: picker entries
    V-->>R: picker entries
    O->>V: lock
    V->>O: lock active client
    O->>A: terminate process
    O-->>V: complete
```

The exact provider API matters. A general model runtime can consult its stored credentials and resolve alternate routes. Here we want the selected provider and the supplied grant to determine each call. The host looks up the configured model and its provider, then captures the approved key within the function that calls the provider. The request path uses the provider's stream API directly. The SDK's `normalizeContext` is still required. Its probe converted a context with a separate system prompt and one user message into a transcript beginning with system and user entries.

```js
const model = runtime.getModel(provider, id)
const backend = runtime.getProvider(provider)

function stream(context, {signal, reasoning, maxTokens}) {
  return backend.streamSimple(model, ai.normalizeContext(context), {
    apiKey, headers, signal,
    reasoning: reasoning === 'off' ? undefined : reasoning,
    maxTokens: Math.min(maxTokens, model.maxTokens),
  })
}
```

The trusted host has access to the configured Pi installation and to the VM's memory. The experiment separates the document's capability from the provisioning route. It does not make the operator unable to recover a credential. It also does not implement a persistent encrypted key store, user separation, independent provider billing or policy enforcement against a compromised host. Those are different goals and require a different trust model.

## Keeping history without making the model process the database

The model needs context from earlier exchanges. Relay also needs to restore the user's work when the guest reboots. The two needs have different representations. The host retains the provider's complete assistant messages, tool calls and results for a bounded set of sessions. The guest stores the application objects, messages and branches used to restore the workspace. Losing the host process clears the former. It need not erase the latter.

A session key identifies the conversation configuration. In this version of Relay, `RelayCore.sessionKey` combines a prompt version, a chat ID, a selected tier or model, a thinking level and a branch number. A typical key is `relay:p2:demo:default:auto:b0`. Reopening this key attaches to the existing context if that context is still retained. Changing the branch to `b1` asks for a different conversation state. Editing earlier messages in one branch should not insert the superseded response into the new branch's provider context.

The word `fresh` in the reply to `open` has a precise meaning. The host sets it when it creates a new session for the key. The page already knows what to do with this information. It constructs an abbreviated transcript of prior messages for the model, excluding the message being sent, and calls `RelayCore.seedContext` with a 60,000-byte limit. If the session is already present, the model can use its exact prior exchange. The page need not include an additional transcript copy on each turn.

The host keeps a map in order of attachment. Its capacity is derived from the page's largest declared connection budget. Six top-level runs with two children each and two idle attachments give twenty entries. A new key at capacity may evict an idle entry. Active sessions are protected. This bound is a maximum for the model process, separate from the smaller connection budget a document on this desktop might actually use. The durable transcript is the means of recovering from an eviction.

A run starts with the earlier history plus a new user message. Each successful provider round appends the actual assistant object, including model-specific metadata. Relay's text and visual parts are a projection of this object. They cannot reconstruct everything a provider might require to associate a tool result with an earlier invocation. Keeping the complete SDK message avoids reconstructing arguments from rendered text.

The operation that advances history is deliberately placed at the end of an accepted answer.

```text
messages = copy(previous completed history)
append user message and this turn's context

repeat while there is an available round
    ask the selected model to stream a reply
    publish the arriving segments
    append the provider's original assistant message
    if there are no tool requests
        publish completion
        retain messages as this session's history
        return
    for each declared call
        request work from the page
        append the matching result

if stopped or failed
    report that outcome to the page
```

Cancelling an answer leaves the earlier completed history available to the next run. This does not imply that a tool invocation is transactional. If a tool has already written a document, stopping the model does not reverse that write. A human who wants to reverse the write needs an application operation with its own semantics. The distinction matters for any tool capable of changing persistent state.

## How a stream becomes a conversation

A streaming provider reports events about a response under construction. A text part can begin before the provider knows how it will end. Tool-call arguments may arrive as pieces of a JSON string. A client that rendered every update as a new message would show several incomplete copies of the same response. Relay's original `RunReducer` solves this problem by associating successive events with stable identities.

The first event is `ChatRunStarted`. Its `messageId` has the prefix `chat-msg-` and a unique run ID. Segment IDs extend this value with the segment type, round and content position. Two different calls within one answer may both assign content index zero to a part. Including the round number prevents the second part from overwriting the first.

| Provider observation | Event sent to Relay | What changes in the page |
| --- | --- | --- |
| A new text segment | `ChatTextSegmentStarted` | A text part is created |
| A text delta | `ChatTextPatch` | The existing part gains text |
| Final text for a segment | `ChatTextSegmentFinished` | The segment is completed with the final value |
| A provider-supplied reasoning segment | `ChatReasoningSegmentStarted`, `ChatReasoningPatch`, `ChatReasoningSegmentFinished` | A separate collapsible entry is maintained |
| The beginning of a function call | `ChatToolCallStarted` | A tool card appears |
| An argument fragment | `ChatToolArgumentsPatch` | The card can display partial input |
| Completed tool arguments | `ChatToolCallRequested` | The reducer receives structured input |
| Page execution requested | `ChatFrontendToolCallRequested` | The matching JavaScript callback can run |
| Callback returned | `ChatFrontendToolResultReceived` | The tool result is recorded |
| Complete provider message | `ChatProviderCallFinished` | Round duration and token usage are added |
| Final outcome | `ChatRunFinished`, `ChatRunStopped` or `ChatRunFailed` | The running message settles |

The reducer distinguishes append operations from a completed value. A patch carries its delta. The final event can carry the complete segment contents. The reducer replaces the current value when final contents are supplied. It does not append the entire answer a second time. The promise returned by `send` independently collects the text patches, which is convenient to applications that need the final string.

Reasoning updates have their own event family. They appear only when the provider emits them. The tests counted such updates without recording their contents. A model response with zero reasoning updates can be successful. The counts below are a property of a particular transmitted response and its segmentation, not a measure of reasoning quality.

The implementation divides work at a second boundary. A send acknowledges the accepted run and immediately returns its ID. The browser repeatedly requests available events. The host's `Run.poll` takes the event array and replaces it with an empty one. A response with no events and an unfinished run tells the page to wait before another read. Resubmitting the original prompt would begin another operation and could have repeated a tool or a paid call.

```mermaid
stateDiagram-v2
    [*] --> Accepted
    Accepted --> Streaming
    Streaming --> PageTool: registered tool requested
    PageTool --> Streaming: results added for next round
    Streaming --> Finished: completed with no tools
    Streaming --> Stopped: abort
    PageTool --> Stopped: abort
    Streaming --> Failed: provider error
    PageTool --> Failed: wait expired
    Finished --> [*]
    Failed --> [*]
    Stopped --> [*]
```

The transport assumes a single trusted reader. Fetching the next batch consumes it. There is no durable acknowledgment cursor for replay after a lost connection. If the host fails after consuming a batch, the durable page state may contain only the portion delivered before the interruption. Recovering a partially streamed exchange with precise replay would require additional persistent state and a definition of when to repeat or suppress an externally visible tool call.

## The page executes its own tools

A tool invocation involves two callers that do not share an execution context. The model process receives a structured tool call from the provider. It verifies that the name occurs in the list registered for this session. The browser then resolves that name to its local callback. Only the browser has the original application function and references to the active chat and its objects.

The path for a statistics widget is short enough to follow completely. The model sends `show_widget` with a kind, a title and properties. The host emits the declaration and then requests page execution. On receipt of the latter event, the browser passes the parsed input and a context with `callId` and `signal` to the callback. Relay's `toolsFor` closure locates the running message. Its `callTool` function handles approval and visual status. The existing function in `apps/relay/js/tools.js` finally constructs the widget.

The significant operations in the page are as follows.

```js
const {props, state, summary} = RelayCore.normalizeWidget(input.kind, input.props)
const widget = {
  id: uid('w'), type: 'widget', kind: input.kind,
  title, props, state, location: 'inline', chat: run.c.id,
  created: Date.now(),
}
S.objs.set(widget.id, widget)
widget.part = run.insertAfter(ctx.callId, {t: 'widget', wid: widget.id})
ST.saveObj(widget)
emit('objs')
```

The tool result that returns to the host is a brief confirmation containing the new object's identity and a summary. The host appends a message of role `toolResult` with the provider's call ID, the function name, its content, the time and an error flag. The next round uses this message. A tool error can also be meaningful to the model. A declined operation and an unavailable function need not be presented to the user as an ordinary success.

### Subagents expose a scheduling constraint

A model can ask `spawn_subagents` to run independent work. A parent then awaits a callback whose implementation opens additional sessions, sends messages, waits for replies and collects them into a result. The original Relay code excludes this particular tool when constructing the list for a child. The model process therefore sees distinct tool catalogs for a parent and its children.

This case explains why a single promise queue around the whole send operation is incorrect. The parent would retain the queue until its tool returned. Each child would be waiting for permission to use the same queue. The queue in `agent.js` instead protects one logical request at a time. It remains held across all fragments of that request. It is released before the page executes a tool. A child can therefore obtain its own run ID, read events and finish while the parent is waiting.

```text
parent receives a tool request
    release the completed polling request
    execute the page tool
        child A opens its key and sends
        child B opens its key and sends
        both children poll, sharing the transport one request at a time
        the tool joins their results
    submit result with parent's run ID and tool call ID
parent continues with its next round
```

The fixture test issued two child requests in one `Promise.all` and checked that each reached its first turn. The parent completed two rounds and produced thirteen events for that exchange. Another tool on the same parent returned a large Unicode string. The first measurement helper kept counting events after its first assertion, leading to a misleading four-round total. Snapshotting the counters when the first promise resolved gave the intended two-round measurement. An event subscriber attached to a session can span multiple runs. A measurement of one run must end when that run does.

### Cancellation has two waiting points

During a provider request the host passes an AbortSignal to the SDK. During a pending tool request it holds a promise that the matching `result` operation will resolve. A cancellation must affect whichever wait is active. The browser also propagates its own signal to the page function so that an application waiting for a human can dismiss or resolve its prompt.

Two deterministic tests separate these paths. The first provider waits for an abort instead of answering. The second emits a tool request whose callback waits for the cancellation signal. Both terminate with a stopped event. Sending another prompt after each stop returns turn one in the fixture, which derives its turn number from the completed history plus the current message. A pre-aborted request and a second concurrent send on one attachment are checked independently.

There are limits to cancellation. A JavaScript function executing a long synchronous calculation cannot observe an abort until it yields to its event loop. A callback that ignores its signal may outlive its host run. The guest's disposable calculation workers, covered by GENODE-046, address a different part of this problem. The model service does not provide a mechanism for forcibly interrupting arbitrary code in the document.

## Moving long messages through bounded channels

The native channel has a capacity of sixteen 4 KiB pages, or 65,536 bytes. A lookup request occupies only a small fraction of this space. A practical model service must also carry tool schemas, previous conversation summaries and tool results. Estimating message size by counting user-visible characters is unreliable. JSON has its own escaping rules, UTF-8 has variable-width characters, and the worker can place a serialized request inside another JSON value.

The first size probe combined Relay's system prompt and tool schemas. It measured 11,437 bytes. Including the key and options used in the probe gave 11,522 bytes. The page can add a transcript seed of up to 60,000 bytes when it reconnects to a fresh model session. A synthetic request carrying that combined data measured 71,535 bytes. This exceeds the underlying channel before the outer application envelope is considered. The normal application sends settings and a prompt as separate operations. The combined example is a stress case that illustrates why the outer channel cannot be treated as an unlimited string transport.

The implemented wire budget is 24 KiB for each direct message. One extra enclosing string can double the size of a payload consisting of quotes and reverse solidus characters. Twice 24 KiB is 48 KiB, leaving 16 KiB within the native capacity for the surrounding protocol. Larger logical messages use 16 KiB raw blocks. Their maximum Base64 payload is

```text
4 × ceil(16,384 / 3) = 21,848 bytes
```

A fragment adds its operation, data field and final flag. The largest physical line observed in the stress test was 21,889 bytes, excluding the newline. The same rule applies to replies. The first large reply sends a chunk and a flag indicating whether more are available. The browser obtains subsequent chunks with `next` until the flag is false. The host retains a single partially reconstructed input and a single outgoing reply. This is the reason for holding the wire queue across all fragments.

```text
request bytes 0…16,383         fragment(final=false)    accepted
request bytes 16,384…32,767    fragment(final=false)    accepted
remaining bytes                fragment(final=true)     first reply chunk
                               next                     next reply chunk
                               next                     last reply chunk
```

The encoder splits bytes. A multi-byte code point can straddle a block boundary. The host concatenates raw blocks before decoding a complete request. The browser uses a streaming UTF-8 decoder for successive reply chunks. The test used 5,500 repetitions of a twelve-byte sequence containing emoji and accented letters. Its 66,000-byte prompt was combined with 60,000 bytes of additional context. A later callback returned the same 66,000-byte string as a tool result. The actual browser capability, host decoder and original reducer all reproduced the full value.

The test log records nineteen physical `fragment` requests and twenty `next` requests across the complete fixture suite. These are counts across several different operations, including a negative test for an excessive context. They are not the number of blocks needed for the 66,000-byte string alone. Taking the ceiling of the raw string length divided by the block size gives five blocks before its containing fields are counted.

### A bound is a resource decision

The host applies several independent limits. The source of each matters because increasing a value in one place need not change what the next component accepts. The provider's context window is measured in tokens. The transport budget is measured in bytes. A user who can transfer a message successfully can still receive a provider context error.

| Resource | Bound used by this client | Basis |
| --- | --- | --- |
| Prompt or system text | 256 KiB each | Slop page limits |
| Additional context | 64 KiB | Slop's agent context field |
| One batch of images | At most four, at most 8 MiB decoded | Slop prepared-image policy |
| Requested provider rounds | 30 by default, at most 60 | Existing Relay settings and Slop ceiling |
| Tool timeout | The page requests 30 minutes | Human-interaction mode in Relay |
| Entire run | At most 30 minutes | The same ceiling also bounds a run abandoned by a disconnected document |
| Logical fragmented request | 16 MiB | One Base64-encoded 8 MiB image set plus escaped input and framing |
| Unread events | 16 MiB of serialized events | Bounds retained output independently of the client's polling rate |
| History at the start of a round | 32 MiB serialized | Space for a previous and a new image-bearing exchange |
| Provider output | 16,384 tokens by default, clamped to the model maximum | Slop default and configured provider limit |

These numbers bound named structures. They do not imply that the process's resident memory stays below the sum of the listed figures. Objects, UTF-8 buffers, decoded strings and serialized replies can coexist. The history check happens at a round boundary. It is not an allocator quota. A production system would need a budget across sessions, clear handling of abandoned conversations and measured behavior under concurrent pressure.

The image path illustrates a platform-specific consequence. The original browser can obtain a Blob by fetching a stored image. The native Blink work for GENODE-043 and GENODE-046 encountered shared-memory problems during Blob conversion. The packaged page therefore keeps its stored data URL. The agent uses Relay's existing `loadImg` and `canvas` helpers, scales the image to a maximum dimension of 1,568 pixels, fills a white background and encodes JPEG at quality 0.85. These are the source page runtime's preparation settings. The final Chrome fixture sent one generated image with a prompt and another in a tool result. That check established the serialization and callback path. A live multimodal response from a guest attachment remains a separate test.

## What the host measurements show

The first experiment uses the original reducer, the browser capability and the actual model subprocess. Its single declared tool is `lookup_code`. The tool takes no arguments and returns the public test string `GARDEN-482`. A successful run calls the tool once, passes its result to the provider, completes a second round and returns text containing that string. The procedure checks the returned value as well as the number of function calls. A system that only displayed a request for a tool would fail this test.

All three providers passed the operation. The cold credential import and authorization together took 9,355 ms before the three trials. That interval includes starting the relevant SDK services in separate processes. It is excluded from the per-request observations below.

| Configured model | First event | First text | Completion | Rounds | Text patches | Reasoning patches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GLM 5.3 Flash | 191 ms | 2,077 ms | 2,077 ms | 2 | 2 | 0 |
| DeepSeek 4.1 Flash | 4 ms | 5,844 ms | 5,845 ms | 2 | 1 | 4 |
| Bling Qwen4 | 9 ms | 1,132 ms | 1,132 ms | 2 | 7 | 53 |

The first event is measured from attachment of the test listener. The earliest event is normally a start notification. It can arrive before the provider has generated any text. In all three cases the first visible answer arrived within one millisecond of completion. The prompt requested only the returned string, so most of the work belonged to choosing the tool, executing the second request and preparing the response. The table illustrates why a first-event counter should not be labeled time to first answer token.

The usage values also require care. The SDK reports ordinary input, output and cached input separately. The event reducer adds each category across rounds. In the DeepSeek experiment it reported 156 input, 49 output and 256 cached input tokens. In the Qwen4 experiment the corresponding counts were 403, 76 and zero. Provider-specific tokenization and cache accounting make these values unsuitable as direct comparisons of the semantic work performed.

A second experiment used the actual packaged application in Chrome. The model was given the three measured times and asked to render the statistics widget shown in Figure 1. The test used a fresh database backed by GENODE-043's native Records harness. It compiled the same Relay service and vault service used by the guest. The calls between those services ran inside the host test process. The parts substituted by the harness were the Genode signals, the Fleet dispatch and the QEMU connection.

| Browser observation | Offline fixture | Live Bling |
| --- | ---: | ---: |
| Time displayed for the widget run | 129 ms | 3,943 ms |
| Provider rounds in the widget run | 2 | 2 |
| Application object created | Statistics widget | Statistics widget |
| Page errors observed | 0 | 0 |
| Maximum page request size | 11,329 bytes | 11,322 bytes |
| Maximum reply size | 1,334 bytes | 972 bytes |

The maxima are across the entire corresponding browser test. The fixture also exercised a small image. The later revision of the image test, which added a tool-result image and used data URLs, recorded a maximum page request of 12,294 bytes and a 117 ms widget run. The first fixture and the live run above predate that image-path change. The observed timing differences between runs are not a performance claim about the revised code.

The complete live browser test submitted eighty reads for one answer. The browser waits 50 ms after an empty batch. A nonempty batch triggers another immediate read so that a stream can progress without an imposed delay for each group of events. The interval corresponds to three nominal 60 Hz display frames. It caps the empty-response polling frequency of one idle run at twenty per second. The throughput and latency of the native route need independent measurement before deciding whether a different interval or a notification mechanism would improve the guest.

## An answer in the running guest

The decisive experiment used the actual operating system. The guest ran Sculpt on Genode's base-hw kernel under QEMU. Its launcher supplied two virtual processors and 12,288 MiB of memory. Atlas displayed a 1,440 by 900 pixel Relay window on the guest desktop. The user-visible application ran in its native Blink component. A separate service retained the vault's grant. The operator connected with the live provider path.

The test entered this prompt through the guest's emulated PS/2 input.

> Use show_widget for a stats card showing 2 virtual CPUs, 12 GiB RAM and 1440 by 900 pixels. Then reply briefly.

The question supplies the values to display. The model did not measure the virtual hardware. The purpose was to verify that a model request could lead to an application object in a guest window. The source of the values is essential to interpreting the result. A hardware inventory experiment would require a tool that reads the actual system report and a test that deliberately varies the machine's configuration.

![Relay reports one active stream before the widget appears](_assets/genode-044-guest-stream.png)

*Figure 3. The user message in the running guest. The top toolbar reports one stream, the button below the composer has changed to Stop, and the Events view contains message submission and run start. The widget does not yet exist.*

The Events tile gives us local time measurements for two transitions. `message_send` appears at 34.935 seconds relative to this chat's starting time. `message_start` appears at 35.222 seconds. Their difference is 287 milliseconds. Relay logged the first after it had already prepared a session. It logged the second when the start event reached the reducer. The interval includes submitting the message and reading an event through the transport. It is not equivalent to the earliest provider token or to the latency of an individual Genode RPC.

![Bling Qwen4 completes a live show_widget call in Sculpt](_assets/genode-044-guest-bling.png)

*Figure 4. Bling Qwen4 requested the original `show_widget` tool. The guest rendered a statistics object called System specs, inserted it into the conversation and placed it in the sidebar. The final sentence follows the tool call. The Events tile identifies round two.*

The completed reply displays 4.90 seconds, 5,998 input tokens and 157 output tokens. The visible entry for round two gives 3,073 input tokens, 40 output tokens and 1,304 milliseconds. Subtracting the second round's displayed token counts from the run totals leaves 2,925 input and 117 output tokens attributed to the first round. The screenshot does not show the first round's complete duration. Subtracting the second round duration from 4.90 seconds would mix unrelated intervals and cannot recover that missing measurement.

The tool card shows approximately three milliseconds for the page callback. That value comes from the application's timer around its tool implementation. It excludes model generation and transport. It also need not include deferred persistence or the final framebuffer presentation. Even so, it tells us that the multi-second run cannot be explained by the synchronous construction of the three displayed values.

Two additional guest prompts tested the other model entries. Both were sent as ordinary questions through the same document and vault route.

![A DeepSeek answer on inter-process communication in the Sculpt guest](_assets/genode-044-guest-lunaroute.png)

*Figure 5. The Balanced tier selected LunaRoute's DeepSeek 4.1 Flash. The page received an answer to a short question about inter-process communication. The Events tile records one provider call of 897 milliseconds.*

![GLM answers the ambiguous capability question in the guest](_assets/genode-044-guest-fast.png)

*Figure 6. The Fast tier selected LunaRoute's GLM 5.3 Flash. The model interpreted “capability” in its general organizational sense. This proves the return path for a live request. It is not an accurate explanation of a capability in a capability-based operating system.*

| Guest prompt | Selected model | Displayed elapsed time | Input tokens | Output tokens | Outcome |
| --- | --- | ---: | ---: | ---: | --- |
| Statistics card | Bling Qwen4 | 4.90 s | 5,998 | 157 | One visible widget and a concluding sentence |
| IPC in one sentence | DeepSeek 4.1 Flash | 1.60 s | 63 | 104 | One textual reply |
| Define a capability | GLM 5.3 Flash | 3.44 s | 3,169 | 29 | Text returned, interpretation too general for an OS definition |

The single-round measurements allow one more calculation. The DeepSeek display shows 1.60 seconds for the run and 897 milliseconds for the provider call, a difference of approximately 703 milliseconds. The GLM display shows 3.44 seconds and 2,336 milliseconds, a difference of approximately 1,104 milliseconds. These gaps deserve instrumentation. They do not by themselves identify a slow kernel, a slow model server or a particular transport call.

Relay starts its run timer with `performance.now()` in the guest. The host surrounds provider iteration with `Date.now()`. The application timer covers obtaining a slot, opening or finding the session, preparing the context, forwarding the request, receiving intermediate events, calling page code and completing the answer. The provider duration covers a subset on a different clock. The elapsed values displayed by the application are also rounded. We need timestamps local to each component and a correlation ID to apportion that difference more precisely.

The three prompts have different lengths, expected results and tool behavior. The page's selected models may have different caches. One observation per model is enough to verify a functional path. It is insufficient to compare model speed or estimate a stable guest overhead distribution. The 963-millisecond arithmetic difference between the 4.90-second guest widget and the 3.943-second Chrome widget is especially tempting. The inputs and model outputs differ, and the two tests took place at different times. A controlled comparison must replay the same workload.

## Reproducing the checks

The experiments are divided by the components they exercise. Start with the offline fixture whenever the goal is to investigate message order or a page callback. It is deterministic, requires no provider grant and identifies itself as a fixture in model names and generated text. A successful offline run tells us nothing about network availability. Live tests exercise the installed configuration and can send data to the selected service. Use the public test prompts only with the appropriate operator authorization.

The paths below assume the lab checkout layout. The test scripts belong to GENODE-044 in the dated project repository. Production code lives under the Genode source checkout. The original Relay files come from a separate Slop Computer checkout.

```bash
project=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
ticket=( "$project"/ttmp/2026/12/19/GENODE-044--* )
relay=/home/manuel/code/others/sculpt-lab/source/repos/gems/experiments/workspace/studio/relay
slop=/home/manuel/code/wesen/slop-computer

node "$ticket/scripts/check-agent.mjs" "$relay" "$slop"
node "$ticket/scripts/check-bridge.mjs" "$relay"
node "$ticket/scripts/check-browser.mjs" "$relay" "$slop" fixture
```

The agent test imports the original reducer from Slop's `apps/relay/js/core.js`. The bridge test constructs an ephemeral local socket and starts the ordinary Studio CLI. The browser test uses the existing workspace's pnpm installation, esbuild, Playwright Core and Google Chrome. It also requires the native Records test binary built by GENODE-043 in that ticket's `sources/local/records`. The test creates a temporary empty database and checks that the application creates a widget and completes two rounds.

For the authorized live tests, the commands that select the provider path are explicit.

```bash
node "$ticket/scripts/check-agent.mjs" "$relay" "$slop" live
node "$ticket/scripts/check-browser.mjs" "$relay" "$slop" live
```

The Node test directly initializes the authorized model subprocess through its private interface. The Chrome test additionally exercises the compiled vault service. The complete guest run requires the built image and the operator socket supplied by the guest launcher. The guide and scripts in GENODE-042 describe staging the native image. Once that image has booted and the operator socket is available, the following command starts the inference operator. Substitute the actual socket path used by the launcher.

```bash
socket=/path/to/the/guest.operator
tmux new-session -d -s relay-models "node '$relay/host/bridge.mjs' --socket '$socket'"
"$relay/../studio" --socket "$socket.ctl" list
"$relay/../studio" --socket "$socket.ctl" call vault status 'null'
```

Wait for the bridge's readiness message before invoking the two CLI commands. The bridge waits for Fleet to report the vault ready and for provisioning to be accepted before exposing its control socket. Append `--fixture` to the bridge command for an offline guest. A fixture prompt such as `[tool:show_widget] {"kind":"stats","title":"Test","props":{"items":[{"label":"CPUs","value":"2"}]}}` sends a precise tool call without invoking any model. The `[wait]` prompt is useful for a manual stop test.

### Interpreting a partial result

The most useful observation when a run fails is the last transition known to have succeeded. Diagnostic records should identify an operation, a time and a run or tool identity. They should exclude the text of private prompts, the authorization message and the raw response of a provider.

| Observation | What has been established | Where to investigate next |
| --- | --- | --- |
| The vault is ready but has no providers | Fleet started the worker | Operator provisioning and configured client |
| The picker lists a named model | The catalog request completed | Actual model reachability and provider output |
| A run has started but no visible text arrives | The host accepted a send | Provider events, tool requests, pending human approval |
| A tool card appears but its object does not | The reducer received a tool declaration | Page callback, input schema, approval and workspace access |
| An object appears but the run never finishes | The callback executed far enough to insert the object | Result delivery and the next provider round |
| A reply survives a reload but the host returns `fresh` | Guest storage preserved the page's transcript | Context seeding and the lifetime of the host process |

This approach keeps a transport failure separate from a semantic failure. Figure 6 is a useful counterexample. The request, picker, provider, event stream and display all functioned. The question was ambiguous and the interpretation was unhelpful for this application. A test of technical answer quality should state the operating-system context and check a grading criterion independent of the provider's ability to return text.

## Sources and experiment records

The primary sources for this investigation are the local implementation and the observed runs. The preserved ticket and vault article contain the same figures. The recorded source revision of Slop Computer was `8314bd073966fc9846e1d12ee36723c3b5f9415c`. The following paths are relative to that checkout.

| Slop Computer source | Subject |
| --- | --- |
| `apps/relay/js/boot.js` | Capability discovery, workspace restoration and startup |
| `apps/relay/js/agent.js` | Session lifetime, connection budget, cancellation and event timestamps |
| `apps/relay/js/core.js` | Stable keys, model choices, system prompt, tool schemas and event reduction |
| `apps/relay/js/tools.js` | Widget insertion, approval-dependent tools and child sessions |
| `apps/relay/js/store.js` and `apps/relay/js/images.js` | Stored image representation and canvas helpers |
| `apps/relay/js/ui.js` | Application objects and the timer used by the message view |
| `web/runtime/src/agent.ts` | Application-facing agent API on the original platform |
| `web/runtime/src/images.ts` | Source JPEG preparation policy |
| `pkg/doors/pages/agent/agent.go` and `pkg/llm/validate.go` | Existing session and image limits |
| `pkg/llm/gepp/backend.go` | Configured provider integration and LunaRoute headers |

The implementation in the local Genode checkout can be reconstructed from the following commits. All paths in the second column are under `repos/gems/experiments/workspace/studio/`.

| Source revision | Files | Purpose |
| --- | --- | --- |
| `43824ad` | `relay/host/import.mjs`, `providers.mjs`, `fixture.mjs` | Privileged credential provisioning, live model bindings and explicit fixture |
| `a3e9d85` | `relay/agent.js`, `relay/host/agent.mjs`, `relay/host/sessions.mjs` | Document capability, framing, session storage and asynchronous runs |
| `bdb27aa` | `relay/host/bridge.mjs` | QEMU operator connection and restricted local CLI socket |
| `0b7d003` | `relay/vault/service.ts`, `relay/channel.js`, `relay/service.ts`, Fleet service integration | Guest-side grant and model dispatch |
| `ff40233` and `7c32875` | `relay/agent.js` and `relay/build.mjs` | Use the stored image data URL directly in the packaged model path |

The experiments used the installed Pi 1.8.0 SDK on Node 24.18.0. Inside `@earendil-works/pi-coding-agent`, inspect `dist/core/agent-session-services.js` for provider registration and `dist/core/model-runtime.js` for provider selection and request preparation. In its matching `@earendil-works/pi-ai` dependency, `dist/types.d.ts` defines `Context`, `TranscriptContext`, `Tool` and `AssistantMessageEvent`. The distinction between the last two context forms is essential to calling an SDK provider directly.

The reproducible evidence is in `ttmp/2026/12/19/GENODE-044--streaming-agent-sessions-with-lunaroute-and-bling/` under the dated project repository.

| Ticket path | Contents |
| --- | --- |
| `scripts/check-agent.mjs` | Original reducer, fixture stress tests, cancellation and optional live lookup |
| `scripts/check-browser.mjs` | Packaged page, private storage, compiled services and widget test |
| `scripts/check-bridge.mjs` | Real bridge and command-line client against a local operator peer |
| `sources/host-checks.jsonl` | Frame sizes, event counts, timestamps and provider outcomes |
| `sources/browser-checks.jsonl` and `sources/image-check.jsonl` | Browser observations before and after the native image adjustment |
| `sources/guest-observations.json` | Displayed guest counters transcribed from the screenshots |
| `sources/host-bling-widget.png` and `sources/guest-*.png` | The complete uncropped evidence used in this article |
| `reference/01-implementation-diary.md` | Investigation sequence, failed experiments, review guidance and commits |

## What remains to measure

The current implementation demonstrates that the model API can be separated from the operation of the browser and from the application's durable state. Its strongest evidence is the native guest object in Figure 4. The model supplied a structured request, the original application created a widget in the guest, and the result was incorporated into another provider call. It also shows where the implementation still depends on the host. Model network requests and provider extensions run on Linux, and the operator must provision the volatile guest vault after a cold start.

Three experiments would clarify the next design decisions.

- **Measure the transport.** Carry a run ID through the page, worker, Fleet, bridge and provider. Record elapsed time around each local operation. Replay identical fixture traces to separate polling overhead from network and model variability.
- **Exercise actual image inference.** Send a controlled image from a guest chat to a model whose catalog permits pictures. Check the result with a question that requires visual information and verify the size of the image-bearing request. The Chrome serialization fixture alone cannot answer this question.
- **Test interrupted work.** Disconnect the operator after a page tool has changed an object and before the model has received its result. Define how the page identifies a completed effect, then decide whether a replay cursor or an explicit user decision is required.

The scope of the current result is therefore specific. A native Sculpt window can run the original Relay interaction model, use the operator's configured LunaRoute and Qwen4 providers, publish incremental updates, execute page tools and continue a conversation. The measurements identify which parts of that sequence have been verified and which timings still require a controlled experiment.
