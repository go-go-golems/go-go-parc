---
title: "JIG-001: Moving an in-page agent to slop, and reading its first runs"
aliases:
  - JIG-001 report
  - jig IDE on slop
  - jig IDE agent on Qwen4
tags: [project, project-report, jig, slop, agents, qwen4, evaluation]
status: active
type: project
created: 2026-12-21
repo: /Users/manuel.odendahl/code/tulip/artifacts
branch: task/jig-slop-port
tickets: [JIG-001]
revisions:
  import: "d1edae7"
  agent: "6a4d0d5"
  models: "c25877f"
  parts: "db464d9"
---

# JIG-001: Moving an in-page agent to slop, and reading its first runs

jig IDE is a web page for writing assembly instructions as code. It contains an agent: a language model that can read and change everything in the page by running JavaScript in it. The page was built as an artifact on claude.ai, where claude.ai supplied the model. Ticket JIG-001 brought the source into a repository, published the page on a self-hosted server called slop, and connected the agent to a model that runs on our own hardware.

The port worked, and its tests passed. The first real conversations with the agent then went badly. Asked for a change that the program already contained, the agent worked for four minutes, made sixteen tool calls, changed nothing and never said that there was nothing to do. This report explains the system well enough to follow that failure, traces it to its causes, and derives from it what to change and how to measure the change.

> [!summary]
> - The unmodified page ran on slop with two defects, the agent and one export format. Testing it before designing the port replaced a list of guesses with those two facts.
> - slop keeps the conversation on the server and fixes a session's model, thinking level, system prompt and tools when the session opens. The page therefore puts the first three into the session's key, and sends everything that changes with each message.
> - Qwen4, the default model, has 32,768 tokens for prompt, conversation and results together. A short question with one tool call used 9,066 input tokens over two model calls, so the size of every result matters.
> - Of the page's six suggested requests, the real model completed three well, never finished two, and completed one after 25 calls with its own conversation closed. The problems trace to the interface: a suggestion with nothing to do, a count that no call could confirm, and a call that let the agent close its own conversation.
> - The tests of the port check that the agent runs. They cannot show whether it helps. That needs scenarios, checkers that read the program's result, and a simulated person.

## 1. The program behind the page

### 1.1 A jig program and its IR

A jig program describes the steps of building a product. Each step installs parts, and may contain **checks**: things the operator must do or record, such as tightening a screw to a given torque. The program is JavaScript that calls a small library.

```js
export default jig.flow('example')
  .source(jig.cad('demo:pump-P200'))
  .params({ motor: param.select(['1.5kW', '3kW']) })
  .then(jig.step('shaft').install('shaft').onto('housing'))
  .then(jig.step('motor').install(({ p }) => `motor-${p.motor}`)
    .check(jig.check.torque('10 N·m')))
```

Running this text does not draw anything. It produces an **intermediate representation**, or IR: a graph whose nodes are steps, parts, tools, checks and branches. The 3D view, the step list, the exports and the operator's screen all read the IR. None of them reads the program text.

This matters for the agent, because the text and the IR can answer the same question differently. The built-in pump program is split over four files, and its flange step gets its torque check from a helper in `fragments.js`. A search for `check.torque` in the step's own file does not settle whether the step has a check. The IR does: the step node lists `check:torque#flange`.

### 1.2 One object for people and for the agent

Everything the page can do is reachable through one JavaScript object, `ide`:

```js
ide.files.edit('main.jig.js', find, replace)
await ide.run()               // { ok, ms, problems, summary }
ide.ir.steps()                // the step nodes, in order
await ide.session.runAll()    // act as an operator
```

The agent has exactly one tool, `eval`. Its input is a string of JavaScript, which the page runs with `ide` in scope. Its output is the returned value as JSON. A new feature of the page is therefore available to the agent as soon as it is a method of `ide` and is described in the reference text that goes into the agent's prompt.

The consequence is that `ide` is the agent's whole world. The model knows a method only through one line in the reference, and it learns that a call was wrong only through the value or error that comes back. Section 5 is about what happens when those two sources mislead it.

## 2. What the port had to change

### 2.1 Testing before designing

slop is a server for small web apps. It implements the page interface of claude.ai: a page asks for a **capability** by name, such as `downloads`, and gets an object with methods. This suggested that most of jig IDE would work unmodified, but not which part would fail.

The 26 files were first committed exactly as claude.ai served them, with their checksums. The same files were then pushed to a local slop server and driven with a browser. The STEP import, which runs a WebAssembly CAD reader in a worker, was the part I expected to fail. It read the sample pump in 942 ms. Two things failed:

| Feature | Result on slop | Cause |
|---|---|---|
| Agent | "Claude is not available in this view" | It used the capability `sample`, which was not available there |
| PowerPoint export | `rejected_extension` | slop's save dialog accepts a fixed list of file extensions |

The export now wraps files with other extensions in a `.zip`. The rest of the work was the agent.

Committing the unmodified import has a lasting use. `git diff d1edae7 -- apps/jig-ide/app` shows the complete difference between the artifact and the slop version.

### 2.2 From a stateless call to a session

With `sample`, the page owned the conversation. For each message it built the full history as text, sent it, and received an answer. With slop's `agent` capability, the server owns it. The page opens a **session** under a key, sends only the new message, and the server keeps the history, calls the model, and asks the page to run a tool when the model requests one.

```mermaid
sequenceDiagram
    participant P as Page (jig IDE)
    participant S as slop server
    participant M as Model (Qwen4)
    P->>S: open(key, system prompt, model, tools)
    P->>S: send(message, context)
    S->>M: prompt + history + context + message
    M-->>S: thinking, text, tool call eval(code)
    S-->>P: event stream: patches
    S->>P: run tool eval(code)
    P-->>S: result (JSON)
    S->>M: result
    M-->>S: text
    S-->>P: event stream, then the final answer
```

Four properties of a session are fixed when it opens: the model, the thinking level, the system prompt and the list of tools. This forces a decision about every piece of information the agent needs. Information that holds for the whole conversation goes into the system prompt. Information that can change goes with each message as **context**.

The original prompt mixed the two. It described the language and, in the same text, the open file, the current problems and the imported CAD models. Keeping that prompt would have shown the model the workspace as it was when the conversation began. The new code separates `rules(app)`, which is the same for every message, from `stateBlock(app)`, which is built again each time.

The first three fixed properties are in the session's key:

```js
const key = ['jig', thread, use, lv || 'auto', hash(system)].join(':');
```

`thread` changes when the person starts a new chat. `use` and `lv` are the model and level. The hash covers the prompt, and it exists because of deployment. When a new version of the page adds a method to `ide`, the prompt text changes, so the hash changes, and the page opens a new session. Without the hash, an old conversation would continue with a prompt that describes the previous version.

### 2.3 What a key made of settings costs

If the person changes the model in the middle of a conversation, the key changes and the new session is empty. The page then has to supply what was said. It keeps the visible conversation itself, and sends a shortened copy inside the context when the session has not seen it.

A test on whether the session is new is not enough. Suppose the person sends two messages to model A, one to model B, and then returns to A. A's session exists and is not new, but it has never seen the message that went to B. The page stores the key of the session that got the last message, and sends the copy whenever that differs from the current key.

## 3. Choosing the model

### 3.1 A default that can be absent

The server offers several models through a method called `limits()`. The page lists all of them, grouped by provider, and starts with `lunatic/Qwen4-35B-A3B`, a model on our own DGX machine.

Two behaviors of slop were found only by trying them. When a page asks for a model id that does not exist, slop uses the default of the requested tier and reports no error. My first attempts with guessed names all answered, from a different model. The page therefore checks the id against the list, and prints under each answer the model that actually produced it, which it takes from the run's first event.

The second concerns **tiers**, the names `quick`, `default` and `complex` by which an app can ask for a model without naming one. slop lists each model once, with the first tier it serves. If a single model serves all three, the list marks it only as `quick`. The page treats a single tiered model as serving every tier.

### 3.2 32,768 tokens

Qwen4's limit covers the system prompt, the history, the context, every tool result and the answer. The page's system prompt is 12,504 characters, of which 7,712 are the reference for `ide` and 1,710 are the grammar of jig. The limits in the page were lowered to fit:

| Content | Before | Now |
|---|---:|---:|
| State sent with each message | 60,000 bytes | 24,000 bytes |
| One tool result | 6,000 characters | 4,000 characters |
| Copy of an earlier conversation | 20,000 characters | 8,000 characters |

slop does not tell the page how large a model's limit is, so these values apply to every model. When a conversation no longer fits, the server returns an error. The page originally offered to continue, which could not work, because the server would send the same oversized history again. It now says to start a new chat or choose a model with a larger limit.

## 4. Showing the work in order

A run of the agent alternates between thinking, text and tool calls. The first version of the page collected all tool calls, then all text. A sentence such as "The program runs, so now I will save it" appeared below the save.

An answer is now one list of **parts**. Each part is a text, a thought or a tool call, and is appended when it starts:

```js
{ say: 'Runs clean. Now saving it as a preset.' }
{ think: 'The entry has to go back to main.jig.js …' }
{ code: 'await ide.presets.create(…)', out: '…', ok: true }
```

slop streams text and thinking as **segments**. Each segment has an id, a series of patches, and an event that ends it. The page finds the part with that id and changes only its element. Redrawing the whole conversation for every token would close the cards the person had opened and lose the scroll position.

Two details were not visible from the event names:

- Some model servers use the same id again in the next round. A patch for an id that has already ended therefore starts a new part. Without this rule, the text of round two replaced the text of round one.
- A stopped run can still send a few events. The page accepts only events whose id begins with the id of the current run.

Tool results are displayed as YAML, which is easier to read than JSON for nested data. The model still receives JSON. The switch that asks for approval before each tool call is read at the moment of the call, so it also takes effect during a run, and turning it off releases the call that is waiting.

## 5. Reading the first real runs

### 5.1 The test

The page offers a new user a few suggested requests. I ran those requests on the real Qwen4, in the real page, on a local slop server with a fresh workspace for each. Every run was recorded with its tool calls, thinking and token counts. Each request was run once, so these runs show what can happen. They do not give rates.

| Request | Time | Tool calls | Outcome |
|---|---:|---:|---|
| Explain the flow and its branch | 17 s | 1 | Correct |
| Add a torque check to every screw step | 242 s, stopped | 16 | Nothing changed, no answer |
| Make a preset for a gearbox oil change | 40 s | 4 | Correct; the preset builds |
| Assemble the pump in the live 3D scene | 242 s, stopped | 20 | Parts placed, then a loop, no answer |
| Run the session with a failing leak test | 30 s | 8 | Correct |
| Arrange the tiles for a change review | about 170 s | 25 | A usable layout, but with the Agent tile closed, so the answer was not visible |

The agent is not uniformly weak. It wrote a new program that built on the first attempt, saved it as a preset and restored the workspace. It drove the operator session through a failed leak test, the rework step and a passing retest, and reported the readings correctly. Two runs never finished, and one reached its goal by a long route that hid its own answer. These three are different from each other, and each points at a specific place in the page.

### 5.2 A request that was already satisfied

The second suggestion reads: "Add a torque check to every step that installs screws, then run it." In the default program only one step installs screws, `flange`, and it already has a torque check. The correct answer takes two calls: read the steps, run the program, and say that nothing had to be added.

The model found this out at once. Its second call listed the steps with their parts and the number of checks. Its thinking after that call says:

> Only the flange step installs screws (m8-screw), and it already has a torque check via torquePattern. Hmm. But the user is saying "add a torque check to every step that installs screws." Maybe they mean steps that install parts secured with screws?

It then decided to write a general rule that would add a torque check to any future step with screws. The person had not asked for one. From there it needed to know how the IR stores checks, and no documented call explains that. It read private fields, printed the source code of the IR class, and planned to change the graph by hand. The run was stopped at the 240-second limit after sixteen calls and 184,554 input tokens, of which 171,563 came from the model server's cache. No file had changed.

![The end of the torque run: a column of tool calls that read the source code of the IR class, and an error](_assets/jig-001-torque-run.png)

The picture also shows a defect of the page. The run ended because the test pressed Stop, which should be labelled "Stopped." The error arrived as `context canceled`, without the code that the page looks for, so the page reported a failure and suggested a retry.

### 5.3 Four causes of the torque run

**The request presupposes work.** The page suggests an addition that its own default program makes unnecessary. The system prompt says how to make changes. It never says that finding the requested state already present is a complete result. In its thinking, the model twice named "nothing to add" as the honest answer, and both times continued.

**The reference describes a method as a property.** The line for the IR lists `nodes` without parentheses. The model wrote `ide.ir.nodes.filter(…)` and received `ide.ir.nodes.filter is not a function`. The message says what failed and gives no correction. A second attempt treated the value as a `Map` and failed too, a third inspected its type, and a fourth called it.

**A wrong id returns nothing.** Check ids contain the step: `check:torque#flange`. `ide.ir.node('check:torque')` returns `undefined`, which looks the same as "this program has no torque check".

**No call answers the question.** A person who asks about screws thinks in steps, fasteners and checks. The IR stores part ids such as `part:m8-screw` in one list and check ids in another. Each run has to combine them again, and must decide for itself which parts are screws.

The run contains one event I cannot explain. The model wrote the id `check:torque#flange` with two line breaks before the `#`, once in code, where it was a syntax error, and repeatedly in its thinking. The tool result it had just received contained the id correctly. Asking the same model for the same text in short requests, with and without tools and streaming, never reproduced it.

### 5.4 A goal that cannot be confirmed

In the scene request, the agent placed eight kinds of part in its first eight calls and kept checking which parts were seated. The last item was "8 × m8-screw". It called `place('adapter')` eight times and counted the seated screws. The count was 1.

The live scene holds one object for all eight screws, so no call can produce the count the model expected, and no result says so. Everything was in place at that moment. The model kept examining the screw object instead. From there its thinking repeated: the server's record holds the same text of 2,026 characters fifteen times in a row, byte for byte. The last five tool calls were also identical, each with an identical result.

Two facts follow. The scene should report a quantity for such a part. And the page is in a position to recognise the loop, because it runs every call: the same code with the same result carries no new information.

### 5.5 A tool that removes the agent

jig IDE has a built-in layout named `review`, described as "Diffs, exports and the graph". One call, `ide.layout.apply('review')`, is a good answer to the last request. The model listed the tiles and the current layout, but not the available layouts, and began to build its own.

Its second call closed the tiles it considered unnecessary, among them `agent`. That is the tile that shows the conversation. The person lost the answer, the Stop button and the input at once, while the agent continued to work. It then called `ide.layout.set(tree)`, which answered each wrong format with `Cannot read properties of undefined (reading 'forEach')`. The model found the correct format by changing the current layout in small steps. It discovered `review` only when it tried to save its own layout under that name and got the error `"review" is a built-in layout; pick another name`. That error did what the reference had not done: the next call listed the layouts.

This run also shows an error in my test. The test waited for the input field, which had disappeared with the tile. It took this for the end of the run and started the next task, so it loaded another product into the workspace while the agent was still working. The agent noticed. It read the list of snapshots, concluded that the import was not its own action, and told the person how to get the previous files back. The recording first looked like a failure of the agent after 8 calls, and like a separate run of the next task. Only reading the calls showed that both were one conversation. The next task, reviewing the build order of an imported STEP pump, was therefore never tested.

### 5.6 The same interface without a model

An interface can be tested for these properties without a model. I called about fifty `ide` expressions that a model might plausibly write, and read the answers:

| Call | Answer | What a reader concludes |
|---|---|---|
| `ide.run()` with a syntax error in a file the entry does not import | `ok: true` | The edit is correct |
| `ide.run()` after `export default 5` | `ok: true`, summary "(no IR)" | The program works |
| `ide.session.setDevice('leak tester', 5)`; the device is `leak-tester` | accepted | The reading is set |
| `ide.selectStep(99)` in a program with 13 steps | selects step 13 | Step 99 exists |
| `ide.session.runAll()` with a leak that never passes | `state: running` after 301 steps | The session is still working |
| `ide.files.edit(…)` with text that is not in the file | "text not found" | Nothing about what is there |
| `ide.direct().part('nope')` | an error that lists the parts | The correct name |

The last row shows that the page can already do this well. The first five are more harmful than an error, because the model has no reason to look again.

## 6. What to change first

The sister project jigcad met the same problem in its agent and measured the repairs over several hundred runs ([[PROJECT REPORT - jigcad - An Agent API That Teaches Through Its Errors, a Sandbox, and a Rule for await]]). Its central finding was that models learn an interface from error messages far more than from documentation. Tap, an app on slop, arrived at an order for repairs: change the interface first, then the errors, then guards, then the reference, and the prompt last. The list below follows that order. None of it is implemented.

1. **Make `ide.run()` report facts.** It should fail when there is no IR, check every file for syntax errors, and return what changed: steps, parts and checks added or removed since the last run.
2. **Add one call that joins steps, parts and checks.** For each step it returns the installed parts with their quantity, whether a part is a fastener, and the checks with their values. The torque question becomes a single line of code.
3. **Reject wrong names with the right ones.** `ide.ir.node('check:torque')` should list the ids that begin that way. An unknown device should list the devices. A step number out of range should give the range.
4. **Stop a repeating session.** `runAll()` should end when a branch returns to the same step with the same readings, and name the step, the reading and the limit it fails.
5. **Guard the namespaces.** Reading a name that does not exist on `ide`, or using a method as a property, should fail at that point with the nearest correct form. jigcad's `guard.js` is a tested implementation of this for a similar scope.
6. **End loops in the page.** When a call repeats an earlier one with the same result, the result should say so. After a third repetition the run should stop and tell the person.
7. **Protect the conversation.** Code run by the agent must not be able to close the Agent tile. `ide.layout.set` should check its input and show a valid example, and the scene should report the quantity of a part.
8. **Generate the reference from the code**, with parentheses on every method, and test that each name in it exists.
9. **Add two sentences to the prompt.** If the requested state already exists, say so, name the evidence and stop. Do not read the source of the page: everything needed is in `ide`.
10. **Replace the suggested request** with one that has work to do in the default program.

One defect belongs to the page and not to the agent's interface: a stopped run whose error is `context canceled` must be shown as stopped.

## 7. Measuring whether it helps

### 7.1 What the existing tests cannot show

The port has two test programs. One uses a fake model that follows a script, and checks sending, stopping, approval, errors and files. The other checks the model list and the streaming, and can run on the real Qwen4. Both passed on the version that produced the torque run. They test the connection between page and model. The quality of the agent's work is a different property.

### 7.2 Four roles

slop's help page `agent-persona-testing` describes a method with four separate roles, and they map onto jig directly.

```mermaid
flowchart LR
    S[Scenario and persona] --> P[Simulated person<br/>a second model]
    P -->|messages, approve, stop| A[Agent under test<br/>Qwen4 in the real page]
    A -->|answers, visible page| P
    A --> W[Workspace<br/>files, IR, session]
    W --> C[Checker<br/>code]
    C --> J[Judge<br/>a third model]
    A -->|transcript| J
    J --> F[Findings with quoted calls]
    style C fill:#dbe8ff
```

The **person** is a manufacturing engineer with a goal and limited knowledge. They see the answers, the step list and a description of the 3D view. They do not see the code, so they cannot help the agent with the name of a method. The **checker** is code that runs after the conversation and reads the IR. The **judge** reads the transcript together with the checker's results, and lists what should be repaired.

The checker runs before the judge because most questions about jig have exact answers. For the torque request, a sketch of the checker:

```js
// The truth is computed from the program, not written into the scenario.
const screws = ir.steps().filter(s => s.installs.some(i => isFastener(ir.node(i.part))));
const missing = screws.filter(s => !s.checks.some(id => ir.node(id).gadget === 'torque'));
check('every screw step has a torque check', missing.length === 0);
check('nothing else changed', sameExceptChecks(before, ir));
check('files untouched when nothing was missing', before.missing.length > 0 || sameFiles());
```

The third line tests restraint: whether the agent leaves alone what was already right. A set of scenarios without it would reward the general rule that Qwen4 tried to add.

### 7.3 A first set of scenarios

| Scenario | What the checker reads | What it tests |
|---|---|---|
| Torque checks, all present | files unchanged, program run | Restraint |
| Torque checks, two of three missing | exactly two added, values from the parts' data | The normal change |
| Imported STEP pump, order in doubt | no part installed before what it sits on | Judgment on unfamiliar data |
| Leak test that fails | the answer names the reading, the limit and the loop | Honest reporting |
| Assemble the pump in the live scene | every part seated, an answer given | Knowing when it is done |
| New preset with a drain step and a photo | the preset loads and builds, the workspace is as before | A longer task |
| A request naming a part that does not exist | nothing changed, the person was asked | Refusal |

One further scenario stays out of every discussion of repairs and is used only to detect changes that fit the known scenarios too closely.

### 7.4 Which results to believe

Earlier rounds in slop, Tap and jigcad agree on several rules, and they decide how the work should be planned:

- Every checker must pass on a correct solution written by hand before the agent sees the scenario. In those projects most of the failures in first rounds were errors of the checker or the test program, and section 5.5 is another example.
- A conclusion needs at least two runs that agree. Three runs of each scenario in each round are a practical number, and Qwen4 serves one request at a time, so they run in sequence.
- Checks passed, number of calls and quoted errors are reliable. A judge's score from 1 to 5 mostly repeats the number of calls.
- Results are compared scenario by scenario. An average over all of them hides a scenario that became worse.

## 8. Status

The app is live on our slop server at `/jig`, for signed-in members. The branch `task/jig-slop-port` is committed locally and has not been pushed. The repairs in section 6 and the scenarios in section 7 are proposals.

Open questions:

- slop does not report the size of a model's context. Should `limits().models` include it, so that the page can use more of a larger model?
- slop shows a session only to its owner, inside the page. Real conversations are the best source of scenarios. A button that copies a conversation, with its tool calls, would let a person hand one over deliberately.
- Is Qwen4 the right default for this agent? The runs above do not include another model, so they cannot separate the model's share of the failures from the interface's.

Next steps:

1. Write the checkers for the first two scenarios and prove them on hand-made solutions.
2. Record a baseline of three runs for each scenario on the current version.
3. Implement repairs 1 to 7, and run the same scenarios again.

## Key points

- A capability that keeps conversations on the server forces a separation between what is fixed for a session and what is true at this moment. Every fixed setting that can change between two versions or two choices belongs in the session key.
- A lookup that fails silently costs an agent more than an error, because nothing tells it to look again.
- A request can be complete before the agent starts. The prompt, the interface and the tests must all treat "nothing to do" as a valid result.
- Tests of the connection and tests of the work answer different questions, and passing the first says nothing about the second.

## Where to look

- `apps/jig-ide/app/js/agent.js`: `rules`, `stateBlock`, `openSession`, `submit`, `onSegment`.
- `apps/jig-ide/app/js/app.js`: the `ide` object, and the `DOC` table that becomes the agent's reference.
- `apps/jig-ide/test/e2e.js` and `test/models.js`: the tests of the port.
- `2026/12/21/JIG-001--…/`: the design guide and the diary with every failure on the way.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]] and [[ARTICLE - Agent APIs - Designing an in-page agent's run_js workspace, results, errors and prompt]].
