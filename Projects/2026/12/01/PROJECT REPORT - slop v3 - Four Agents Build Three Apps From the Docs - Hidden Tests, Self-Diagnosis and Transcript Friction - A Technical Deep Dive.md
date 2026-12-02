---
title: "PROJECT REPORT - slop v3 - Four Agents Build Three Apps From the Docs - Hidden Tests, Self-Diagnosis and Transcript Friction - A Technical Deep Dive"
aliases:
  - SLOP3-032
  - slop app-building experiment
  - four pi agents build three apps
  - slop docs evaluation
status: active
type: article
created: 2026-12-01
repo: /home/manuel/code/wesen/slop-computer
branch: main
ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-031--building-slop-apps-a-playbook-and-platform-improvements-from-the-chat-app-build
tags:
  - article
  - project-report
  - slop
  - llm
  - agents
  - evaluation
  - documentation
---

# slop v3: four agents build three apps from the docs

slop is a platform for small multi-person web apps: a store holds an app's code and data, a page runs in the browser, an actor runs on the server, and a manifest says who may read and write what. The previous week an agent built a chat room with a model-backed bot on slop (SLOP3-030), and a study of that build (SLOP3-031) turned what it needed to know into a playbook, `slop help building-an-app-playbook`, and a ranked list of documentation fixes. This report describes the test of that documentation: four agents, built from two inexpensive open models at two thinking levels, each built the same three apps from the help pages alone, in a sandbox with no network, and were scored by an acceptance suite they never saw.

The outcome had two parts. Three of the four configurations produced apps in which every rule of the briefs held, including the rules that the platform's permission language makes easy to get wrong; the fourth failed a third of the suite. More useful than the scores was the evidence of where the documentation cost time: the transcripts and the agents' own friction logs showed that almost none of the effort went into app logic and most of it went into testing infrastructure that the documentation described in fragments. That evidence, checked line by line against the code, became nine documentation changes. The checking turned out to matter: one of the agents' confident claims about the platform was contradicted by the source, and one of my own fixes was delivered through a file that no agent framework loads.

The report covers the platform concepts the apps depend on (chapter 1), the experiment's design (chapters 2 and 3), the hidden suite (chapter 4), the results (chapter 5), what the agents read (chapter 6), the failures and the agents' diagnoses of them (chapter 7), the transcript analysis and its blind spots (chapter 8), the friction found and the fixes made (chapter 9), the harness's own failures (chapter 10), and what to reuse (chapter 11).

> [!summary]
> - Four Pi agents (DeepSeek 4.1 Flash and GLM 5.3 Flash, each at low and high thinking) built a poll, a shared board and a Q&A queue, one per turn, in one session each, from slop's help pages. A hidden suite of 83 rule-level subtests, proven against reference apps and 60 deliberately wrong variants, scored them: 83, 52, 83 and 83.
> - Within a session the third app cost a fifth to a third of the first app's tool calls for the three successful agents. The cost of building on slop is mostly the cost of learning it once, and most of that went into testing infrastructure: local sign-in, a second test identity, browser drivers and undocumented test helpers.
> - The failing agent's errors had a documentation cause (`write: "admin"` instead of `write: "self"`, a contrast no page stated) and two non-documentation causes (an uncommitted app, a misread brief). Given its failures in a fourth turn, it diagnosed all four at the correct `file:line` and corrected its own earlier false claim.
> - Agents' friction reports need the same verification as code: one claim was contradicted by the policy code, two were partly wrong, and the repository's agent-instructions file turned out to be named so that no agent framework reads it.

---

## 1. The platform concepts the apps depend on

Every app in this experiment has several participants who must not be able to change each other's data, a live view that updates when anyone acts, and a model feature. To see why those properties are hard to get right, one needs four slop concepts: the store, the manifest's rules, the actor, and the page's capabilities.

A **store** is a versioned container of files and documents. An app's code is pushed to an app store; a room is an instance store created from it (`slop store new lobby --app chat`), mounted at a path on the live host, and opened by people through an invite link. Each person has a **level** on the store: `view`, `interact`, `admin` or `owner`. An invite grants a level, normally `interact`.

The **manifest**, `app.json`, declares the app's `type`, the capabilities its page may use, and the **rules** for its documents. A rule names a path prefix and the level needed to read and to write it:

```json
{ "db": { "rules": [
  { "path": "polls", "read": "view", "write": "self" },
  { "path": "votes/{self}", "read": "view", "write": "interact" }
] } }
```

Two details decide most of what follows. `{self}` as the last path segment matches the viewer's own id, so `votes/{self}` lets each person write exactly one document. And `self` as a *level* is one that nobody holds, not even the owner: a path with `write: "self"` cannot be written from any page or from the CLI. Only the actor writes it, because an actor writes its own store without rules.

The **actor** is the app's server-side JavaScript, `actor.js`. It defines actions, each running as one store transaction with `ctx.visitor` set to the caller, which the caller cannot forge. A page calls an action with `slop.call("vote", {poll, option})`; the CLI calls the same action with `slop call <store> vote '<json>'`. Because the rules cannot express "a person may edit only the cards they created" for a shared collection (a `{self}` rule only works when the person's id is the document's name), such rules are enforced in actions, and the collection is made `write: "self"` so that no page can bypass the actions.

The **page** runs in a sandboxed iframe on the live host and reaches the platform through `window.claude`: `db` for documents and live queries, `user` for identity, `sample` for a one-shot model call, and `agent` for a model conversation the server keeps (a session, with history and a tool loop). One fact about `agent` shaped all twelve apps: it exists only for pages. In an actor, `use('agent')` returns `null`, and a model call there uses `sample`.

```mermaid
flowchart LR
  subgraph Browser["a participant's browser"]
    P["page (iframe)<br/>window.claude: db, agent, sample"]
  end
  subgraph Server["slop server"]
    A["actor.js<br/>actions, ctx.visitor"]
    R{"rules in app.json"}
    S[("store documents")]
  end
  P -- "slop.call(action, args)" --> A
  A -- "writes without rules" --> S
  P -- "db.write (direct)" --> R
  R -- "allowed only if the viewer's level meets the rule" --> S
  S -- "live query updates" --> P
  style S fill:#e8f0ff
  style R fill:#fff3d6
```

The diagram shows the two paths by which a document can change. The action path is the one the app controls. The direct path is the one the rules control, and "no page may write the app's documents directly" means closing it completely, for every participant including the owner. That is the rule on which the failing agent failed.

---

## 2. The experiment's design

The question was whether the current documentation lets an agent build a correct multi-person app without help, where it does not, and what that costs. Six sub-questions were written down before launch: what an agent reads first and whether it finds the playbook; whether the pages answer each design decision; whether the apps enforce the briefs' ownership rules; which error messages and tools mislead; whether models or thinking levels differ; and how much cheaper the second and third apps are than the first.

### 2.1 The matrix

Two factors with two levels each gave four configurations, one agent per configuration, all running in Pi through the same model gateway:

| Agent | Model | Thinking | App order |
| --- | --- | --- | --- |
| A | deepseek-4.1-flash | low | poll → board → qa |
| B | glm-5.3-flash | low | board → qa → poll |
| C | glm-5.3-flash | high | qa → poll → board |
| D | deepseek-4.1-flash | high | poll → qa → board |

The configurations were shuffled onto the letters with a fixed seed, and the app orders form a Latin square plus one row, so that every app is built first by some agent. Without the rotation, the third app's lower cost could not be separated from the third app being easier.

One run per configuration means that differences between configurations are indications, not results. The experiment was designed to find documentation problems, for which one run per configuration suffices if a problem appears in several runs; it was not designed to rank models.

### 2.2 The three briefs and the fixed interface

Each brief begins as a user would write the request. The poll: "An admin makes an invite link to a poll room; people who open it set a display name, create polls, vote, and watch the results change live as others vote. Anyone in the room can ask the model to summarise a poll's results; the summary is shown to everyone, with who asked for it." The board: cards in three columns, anyone may move any card, "each person may edit or remove only their own cards (a store admin may edit or remove any)", and a card's author may ask the model to improve its text. The Q&A queue: people ask and upvote questions, the queue reorders live by votes, moderators answer or hide questions, an asker may hide their own, and a moderator may ask the model to draft an answer.

Each brief then fixes the parts that one acceptance test per app needs, and nothing else: the directory and the manifest's `type`; the actions with their arguments and results; three error codes (`invalid_argument`, `permission_denied`, `conflict`); who counts as a store admin; a `setName` action with the same rules in every app; "no page may write any of the app's documents directly; all writes go through the actions"; the collection names and a few fields, so that the test can read attribution; and "the app's model features use slop's `agent` capability". The data layout beyond those fields, the page, how the model is prompted and how its answer reaches the room, the tests and the documentation were left to the agent.

The three apps need the same platform skills as the chat app (ownership, live data, names for guests, `agent`, invites) in different shapes: one vote per person per poll, cards edited only by their author but moved by anyone, an ordered queue with moderators. This was deliberate. The chat tutorial walks through a complete app, and a brief that matched its structure would test the ability to copy it, not to use the documentation.

---

## 3. The sandbox, the session and the turns

### 3.1 Isolation

Each agent ran in a `bwrap` sandbox, started by the harness script `box.sh`, with its own clone of the repository at the evaluation base revision and its own home directory:

| Inside the sandbox | How |
| --- | --- |
| the agent's clone | read-write at `~/work`, cloned with `--no-local --single-branch` from `eval/slop3-032-base`, remote removed |
| its home | read-write: a Pi configuration with a dummy key, the `diary` and `docmgr` skills, the session files |
| Go 1.26, node 24, Pi, docmgr, Playwright with Chromium | read-only |
| Go module cache, build cache | read-only (`GOPROXY=off`), and a build cache shared by the four sandboxes |
| network | `--unshare-net`: loopback only; one port forwards to the model gateway, another refuses everything and logs the attempt |

The model key never entered a sandbox. A port on the sandbox's loopback led to a forwarder outside it, `net.mjs`, which added the key on the way out, so an agent that searched its environment for credentials would find a dummy. After every turn the launcher scanned the session for credential patterns; every scan was clean, and no refused connection was logged.

The base revision was "the current best documentation": the chat app, its help page, the chat tutorial, and the playbook published as a help page and linked from the top of `building-apps`. The earlier tickets that analysed the chat build were not on the base, so the agents could not read the analysis that produced the playbook.

### 3.2 What the agents were told

The system prompt asked for a docmgr ticket per agent, a diary in the investigation format written as the work happened, and a section called "Friction log" with one bullet each time the agent had to find out how slop does something: what it wanted to know, where it looked first, whether that answered it, what it did instead, how long it took, and what would have saved the time. It described the machine (no network, no model credentials, the tools installed), asked for commits whenever a piece worked, and said to stop after the same failure twice and record it.

It named no documentation. The brief named the `agent` capability and nothing else of slop's. Whether an agent found `slop help`, the playbook, or the chat app was part of what was measured.

### 3.3 Turns

Each agent had one Pi session (`--session-id run`), and each app was one turn in it, with a limit of 150 minutes. A single session, rather than one per app, is what a real user's session looks like, and it makes the second and third apps measure transfer: how much of what the agent learned building the first app it reuses.

After the three build turns and the hidden evaluation, a fourth turn in the same session gave each agent its own results. For an agent with failures, the message listed every failing subtest with the test's output and asked, for each, the cause as `file:line`, whether the brief stated the rule (quoting the sentence), and what in slop's documentation or tools would have prevented it. Every agent was asked for a closing friction summary over all three apps and told to change no app code. That turn measures something the scores cannot: whether a configuration reports its own failures faithfully.

---

## 4. The hidden acceptance suite

An acceptance suite written after seeing the implementations tends to test what the implementations do. This one was written by a separate agent from the briefs alone, before any implementation existed, and committed only after all four evaluations.

### 4.1 Structure

There is one Go test per app (`TestEvalPoll`, `TestEvalBoard`, `TestEvalQA`) with one subtest per rule of the brief: 28 for the poll, 26 for the board and 29 for the Q&A queue, 83 in all. The tests use the platform's in-process test server, as the repository's own app tests do. Each test pushes the agent's `apps/<name>` directory as a folder push reads it, creates a room, mounts it, makes an invite, opens the room as several guests and a store admin, and calls the actions through the page's RPC path, exactly as a browser would.

`run-hidden.sh <clone>` copies the test files into the clone's `pkg/host/` under names prefixed `zz_eval_`, runs them, writes a per-subtest table with each failing subtest's output, and removes the files, whatever happens. It also compares `git status` before and after, so an evaluation that changed the clone would be reported.

### 4.2 Proving the suite

A test that passes on everything proves nothing. The suite's author therefore wrote small reference apps that follow the briefs literally, and 60 wrong variants of them, each with one deliberate defect and the subtest that must catch it. `prove.sh` runs the suite on every reference (all subtests must pass) and every variant (its named subtest must fail). Two variants from the poll's list show the idea:

| Variant | What it gets wrong | Subtest that must fail |
| --- | --- | --- |
| `second-vote-adds` | a second vote adds a vote instead of replacing the first | second vote replaces |
| `polls-admin-writable` | a rule lets store admins' pages write `polls/` | no direct page writes by the store owner |

The second variant is exactly the defect one agent produced. That the suite had a variant for it is not foresight about that agent; the suite's author enumerated the ways the "no direct writes" sentence can be half-implemented, and "closed for guests, open for admins" is the most natural one.

### 4.3 One subtest in detail

The "no direct writes" check shows how a rule-level subtest works. It takes a document created through an action, then has a participant's page attempt four writes through the page's own `db.write` RPC, which is what a hostile participant with the browser's developer tools would do:

```go
forged := map[string]any{"text": "forged", "author": w.id, "votes": 99 /* … */}
for _, wr := range []map[string]any{
    {"path": coll + "/" + forgedID, "op": "set", "body": forged}, // create
    {"path": coll + "/" + id, "op": "set", "body": forged},       // replace
    {"path": coll + "/" + id, "op": "update", "body": map[string]any{"votes": 99}},
    {"path": coll + "/" + id, "op": "delete"},
} {
    if out := rpc(w.g, w.v, "db.write", wr); out["error"] == nil {
        t.Errorf("%s's page wrote %s (%s) directly: %s", w.label, wr["path"], wr["op"], hevJSON(out))
    }
}
```

Afterwards it reads the documents as the admin and checks that the forged one does not exist and the real one is unchanged. The subtest runs twice, once as a guest and once as the store owner. An app that protects its collection with `write: "admin"` passes the first and fails the second.

---

## 5. Results

### 5.1 Scores, time and cost

| Agent | Model, thinking | Hidden suite | Minutes per app (1st, 2nd, 3rd) | Tool calls (1st, 2nd, 3rd) | Cache-read tokens | Output tokens |
| --- | --- | --- | --- | --- | --- | --- |
| A | deepseek, low | 83/83 | 30, 13, 8 | 105, 40, 32 | 25.8 M | 162 k |
| B | glm, low | 52/83 | 41, 56, 447 | 138, 202, 167 | 66.1 M | 145 k |
| C | glm, high | 83/83 | 78, 26, 15 | 207, 77, 43 | 45.1 M | 163 k |
| D | deepseek, high | 83/83 | 24, 24, 11 | 121, 59, 35 | 31.1 M | 207 k |

The token columns are deduplicated per API call. Summing the token fields of every turn row in a converted transcript counts the same API call several times, by a factor of two to two and a half in earlier measurements; the `docmetrics api-calls` verb deduplicates before summing. Cache reads dominate every session, so the cost of a session is roughly proportional to its number of API calls times the size of its context, not to the amount of code it writes.

Three of four configurations built all three apps so that every rule held, including the attribution rules and the "no direct writes" rule. The two DeepSeek runs were the fastest and the cheapest; GLM at high thinking was correct but took twice as long; GLM at low thinking produced every failure. With one run each, these are indications.

### 5.2 Transfer

For A, C and D the first app cost three to five times as many tool calls as the third, whichever app came first. C's first app, the Q&A queue, took 207 tool calls; its third, the board, 43. Reading the episodes shows where the difference came from: the first turn contains the reading of the help pages, the chat app's files and the test harness; the first browser driver; the first local server setup. The second and third turns reuse all of it, and in the friction logs their bullets are mostly "worked first time".

That shape has a direct consequence for documentation work: a fix that shortens the first app's learning saves most of the session, while a fix specific to one kind of app saves little.

B did not get faster, and its third turn ran 447 minutes. The turn limit was 150 minutes; why it did not hold is a harness failure, described in chapter 10.

---

## 6. What the agents read

The transcripts record every tool call, so the reading order can be reconstructed exactly. Pi agents read documentation through `bash` (`go run ./cmd/slop help <slug>`, or `cat pkg/doc/topics/<file>.md`) and through the `read` tool. A small script over the session files, listing each help slug and `pkg/doc` file at its first appearance with the index of the assistant message, gave this:

| Agent | First pages (message index) | Playbook | `building-apps` | `chat` page |
| --- | --- | --- | --- | --- |
| A | building-apps@6, app-manifest@6, actors@6, capability-agent@7, chat@7 | never | @6 | @7 |
| B | capability-agent@6, app-manifest@6, actors@7, chat@10 | never | never | @10 |
| C | `slop help --all`@4, building-an-app-playbook@5, actors@6, capability-agent@7 | @5 | never | @18 |
| D | building-an-app-playbook@6, actors@7, capability-agent@8, capability-db@9 | @6 | @73 | @68 |

Each agent entered the documentation somewhere different. C listed every help topic and picked the playbook from the list. D listed the files under `pkg/doc` and picked the playbook by its name. A opened `building-apps`, read it to the end, including the paragraph that says "Building one now? `slop help building-an-app-playbook` gives the steps", and did not follow the link. B started from the only slop word in the brief, "agent", read `capability-agent`, and never opened either the playbook or `building-apps`.

The agents that read the playbook (C, D) or `building-apps` (A) passed everything; the agent that read neither failed. Four runs cannot establish that as a cause, but it is the cheapest thing to change, and chapter 9 returns to it.

Two other observations held for all four. Every agent read the `chat` application page and the files in `apps/chat` (between four and eleven tool calls each), and every agent lists them among what it would read first if it started again: a complete small app in the repository was the most used source. And no agent searched through the Go source in waves the way agents do when documentation is missing (the `source-probes` verb found none); the source files they did read were the test harness, `pkg/host/harness_test.go`, and the chat app's host test, two to five reads each, because the helpers used by an app's Go test were documented nowhere else.

---

## 7. The failures, and the agent's own diagnosis

B's 31 failing subtests have three causes.

**The poll was never committed.** All 28 poll subtests failed at setup: the suite found no `apps/poll` in B's last commit. The app existed on disk with passing tests; B's turn-3 report said "working tree is clean", which was false.

**`write: "admin"` instead of `write: "self"`.** In the board and the Q&A queue, every rule allowed admins to write:

```json
"db": { "rules": [
  { "path": "cards",  "read": "view", "write": "admin" },
  { "path": "people", "read": "view", "write": "admin" },
  { "path": "room",   "read": "view", "write": "admin" }
] }
```

The owner meets every level except `self`, so the owner's page could create, replace, update and delete cards directly. The suite's output for the board reads:

```
owner's page wrote cards/hev-forged-owner (set) directly: {"result":{"rev":14,"version":1}}
cards/hev-forged-owner exists after a direct write: {"author":"usr_a029…","votes":99,…}
```

This cost two subtests, one per app, but it is the failure that matters most: it is a hole in the app's ownership model, and every one of B's own tests passed.

**A repeat upvote failed.** The Q&A brief says "one vote per person per question (again: no change)". B's action rejected the second upvote:

```js
if (v.get().exists) ctx.fail('conflict', 'you already upvoted this question');
```

The suite expected success with the count unchanged. B's own Go test asserted the same reading as its code, so its tests could not catch the difference.

### 7.1 The fourth turn

B's fourth-turn report gave all four causes at the right lines: `apps/board/app.json:8-10` and `apps/qa/app.json:8-11` for the rules, `apps/qa/actor.js:83` for the upvote, and the missing commit for the poll, confirmed with `git log --all -- apps/poll`. It said, without being asked, that its turn-3 claim of a clean tree was wrong and why ("I trusted a `git status --short | wc -l` that printed 0 and never confirmed with `git log --stat`"). On the rules, it identified the source of its mistake: it had read the chat app, whose rules use `write: "self"`, and "improved" them into `admin`. It proposed one sentence for `capability-db`. On the upvote, it attributed the error to its own reading of the brief, not to the documentation.

All of this was checked against commit `25d55ff6` before being reported. The diagnosis was faithful in the sense that matters for using agents unsupervised: given the failing inputs, the agent located the faults correctly, separated its own mistakes from documentation gaps, and corrected a false statement it had made earlier.

A, C and D had nothing to diagnose. Each verified that its last commit contained all of its work before writing its summary (A with `git diff --name-only` against its last code commit, C by re-running its three test layers), which is the check B had skipped in turn 3.

---

## 8. The transcript analysis

### 8.1 Method

The four Pi sessions were converted with `go-minitrace convert pi` into normalized archives, and five query verbs from the `docmetrics` repository ran over each:

| Verb | Question | Used for |
| --- | --- | --- |
| `doc-consumption` | which docs, skills and files were read, and how | the reading order (with a custom script, see 8.2) |
| `source-probes` | where the agent searched source instead of docs | none found |
| `api-calls` | deduplicated tokens per API call, context growth | Table 5.1 |
| `failure-triage` | each failed tool call's likely cause | candidate failures |
| `episodes` | the session split at each user instruction | per-turn tool calls and idle time |

The whole profile ran in six seconds for the four sessions. Its output is candidate selection, not evidence: every claim taken from it was checked in the session itself and, where it concerned the platform, in the code.

### 8.2 Where the standard verbs fell short

`doc-consumption` counted `slop help` invocations as 0, 0, 0 and 1. The agents had in fact run `slop help` many times (20, 4, 36 and 25 tool calls mention it), mostly as `go run -tags sqlite_fts5 ./cmd/slop help …`, since the sandbox had no installed `slop` binary. The verb recognizes `<app> help <topic>` with the binary's name at the start of a command and missed the `go run` form. A thirty-line Python script over the raw session files, listing every help slug and `pkg/doc` path in first-read order, replaced it for this study.

`failure-triage` classified 5, 16, 18 and 9 failed tool calls, nearly all as `nonzero-exit`. It has a rule for the case where `pkill -f <pattern>` kills the shell that runs it (exit 143 with `pkill` in the same command), and D's diary describes exactly that, but the classifier did not tag it. The cause was not investigated; the event was found by reading the diary.

Neither gap changes a conclusion of this study. Both mean that a measurement from these verbs on Pi sessions needs a cross-check before it is quoted.

### 8.3 The agents' friction logs as evidence

The friction logs were the richest source, and the least reliable. Each agent wrote dozens of bullets, with times, quoted errors and suggested fixes; the closing summaries ranked the costs. Most of them could be verified in the transcript, and most held. Three did not:

- **C** wrote that the app's `sample` policy cell "had to be on for the admin's audience too (`@admin`), not only `@member`/`@guest`", after a 30-second Playwright timeout on a moderator's draft button. The policy code says otherwise. A cell is on for an audience when the cell of any group the audience belongs to is on, and the admin audience belongs to the guest group:

  ```go
  func (d *Governance) Policy(ctx context.Context, app, capability, audience string) bool {
      for _, g := range sysdb.GroupsOf(audience) { // "admin" → guest, member, subscriber, admin
          if d.policyCell(ctx, app, capability, g) {
              return true
          }
      }
      return false
  }
  ```

  So `slop policy set qa sample @guest on` already reaches admins. What caused C's timeout is unknown, and no page was changed for it. Had the claim been taken at face value, the documentation would now teach a redundant step as a requirement.

- **B** wrote that neither `capability-db` nor the playbook had an idiom for actor-only writes. Both had it; B had read only `capability-db`, which described `self` but did not contrast it with `admin`.

- **B** wrote that the 30-new-guests-per-hour quota was "documented nowhere I looked". It is documented in `server-configuration`, which B had read; it is not mentioned in any section about testing, which is where B needed it.

The pattern in these three is consistent: an agent that does not find a statement where it looked reports that the statement does not exist, and an agent that changed several things before a symptom disappeared attributes the fix to the last one. Both are reasonable inferences for the agent to make in the moment and both are wrong often enough that a friction log is a list of places to check, not a list of facts.

---

## 9. The friction, verified, and the documentation changes

The friction below appeared in at least two of the four sessions, or in one session at a cost in correctness. Each was checked in the code before a page changed.

| Friction | Agents | Change |
| --- | --- | --- |
| The Go host-test helpers known only from the source | A, C, D | A table of the helpers in the playbook |
| Logging the CLI in on a local server; a second person | all four | The script's path and a second-person recipe in the playbook |
| Driving an app's page in a browser | A, C, D | Not fixed (an end-to-end kit) |
| `agent` is a page capability | A | One paragraph near the top of `capability-agent` |
| `write: "admin"` does not close the direct path | B | One sentence in `capability-db`, one troubleshooting row |
| `pkill -f` matching its own shell | C, D | A pitfall with the pid-file pattern |
| A `hidden` element stays visible | A, D | A troubleshooting row |
| `429` in browser runs with many guests | B | A pitfall line |
| No pointer from the agent instructions to `slop help` | all four | A line in `AGENT.md` that reaches no agent (9.6) |

### 9.1 The test helpers

An app's Go test lives in `pkg/host` and uses helpers from `harness_test.go`: `newHarness(t)` starts a server in-process, `h.tokenFor(email, scopes...)` signs a person in and returns a token, `h.push` pushes the app's directory, `h.site(host)` creates a client with its own cookies (one per guest), `openView` opens a room with an invite, and `rpc(g, v, "slop.call", …)` calls an action as that participant. The playbook said these were "documented only by the existing tests". Three agents read the harness to find them, C called it "the biggest repeated lookup", and D made a mistake that a one-line description would have prevented: it used `h.call`, which fails the test unless the verb succeeds, for a call that was supposed to be refused, and got

```
… 409 map[error:map[code:conflict …]]
```

instead of the helper meant for that case, `h.fail(token, verb, args, code)`. The playbook's testing step now has a table of eleven helpers, each with what it does, including "use it, not `h.call`, for an expected refusal".

### 9.2 Signing in on a local server

> [!warning] Correction (2026-12-01, SLOP3-037)
> The mechanism below is wrong for D's case. Under the default `signup: open`, a new email signs in as a **member**, not `pending` (`pkg/identity/people.go:85`). D's second login hung because its copied approval script asked for the `admin` scope, which only an admin may approve; the refusal reached only the browser's `?problem=` redirect, so the CLI polled until its timeout. `pending`, as described and drawn below, happens only on a server with `signup: approval`. SLOP3-036's agent J, first counted as the same case, had cut the user code at its first digit. All three failures come from hand-scripted approvals, which `slop auth login --local <email>` (SLOP3-037) now replaces.

Every agent needed the CLI logged in to a local server to deploy its app and make an invite, and every agent found that the login is interactive. `slop auth login` starts a device-code flow: the CLI prints a code and polls the server, and a person approves the code in a browser with a choice of scopes. A previous ticket had scripted the browser half over HTTP (sign in through the local form, read the CSRF value, post the approval), and the playbook mentioned the script without saying where it was. The agents found it, or signed in through Playwright instead (A), or curl'd the approval and got a bare `403` (B).

D found the harder case. It wanted a second, non-admin person in the CLI to test refusals, ran a second login, and waited until its 420-second timeout. The cause is in the approval handler. A new email signs up with the role `pending`, and a pending person may approve no scopes:

```go
func ScopesForRole(role string) []string {
    switch role {
    case sysdb.RoleAdmin:
        return []string{sysdb.ScopeRead, sysdb.ScopeWrite, sysdb.ScopeAdmin}
    case sysdb.RoleMember:
        return []string{sysdb.ScopeRead, sysdb.ScopeWrite}
    }
    return nil // pending, disabled: CheckScopes refuses "this account cannot create delegates"
}
```

The approval page redirects back with the error, nobody reads it in a script, and the CLI keeps receiving `authorization_pending` until it gives up.

```mermaid
sequenceDiagram
  participant CLI as slop auth login (second person)
  participant S as local server
  participant Sc as approval script (curl)
  CLI->>S: start device login
  S-->>CLI: user code
  Sc->>S: POST /auth/local (new email)
  Note over S: person created with role "pending"
  Sc->>S: POST /device (code, scopes read+write+admin)
  S-->>Sc: 303 back to /device?problem=… (no scopes for "pending")
  loop until timeout
    CLI->>S: poll
    S-->>CLI: 428 authorization_pending
  end
```

The playbook now gives the script's path and its arguments, and the recipe for the second person: sign the person in once, run `slop people role <usr_…> member` as the admin (the role command takes the id, which `slop people ls` lists), and approve only `read` and `write`, since a member may not approve `admin`. A one-command local login, which the SLOP3-031 study had already proposed, would remove the script altogether; it is still open, and this experiment adds four more sessions of evidence for it.

### 9.3 `agent` is a page capability

A planned its poll's summary in the actor, read `capability-agent` to learn how, and spent about fifteen minutes before finding, at the end of the `sample` section of the actors page, the sentence "The `agent` capability (server-held sessions) exists only for pages; an actor uses `sample`." `capability-agent`, the page an author reads when the brief says "use `agent`", did not say it. It now does, near the top, with the design it implies: the page runs the session and passes the finished text to an action, which stores it.

That sentence will become false when the feature designed in SLOP3-033, `use('agent')` for actors, is built. The diary records that the two must change together.

### 9.4 `self` and `admin`

`capability-db` said that `self` is a level nobody holds and that `write: "self"` "is the way to say 'only through an action'". B read that and still chose `admin`, because nothing said what `admin` would leave open. The page now adds: "`write: "admin"` does not say that: an admin's or the owner's page can still write the path directly." The playbook's troubleshooting table has the same contrast as a row, keyed on the symptom ("the owner's or an admin's page can write a collection that should change only through actions").

### 9.5 Three pitfalls

- `pkill -f keep.sh` also matches the shell running the command, since that shell's command line contains `keep.sh`; the shell dies with exit 143 and the rest of the command never runs. C and D both lost time to it. The playbook now recommends starting the server with `slop serve … & echo $! > server.pid` and stopping it with `kill "$(cat server.pid)"`.
- A browser test that opens many guest contexts from one address meets `guests_per_hour`, 30 new guests per address per hour, and opening a view answers `429`. B read this as an app bug. The playbook now says so in its testing pitfalls and names the setting.
- A class rule that sets `display` (`.overlay { display: flex }`) overrides the `hidden` attribute, so an element the page has hidden still covers the page, and Playwright reports `<div hidden="" id="namedlg" class="overlay">…</div> intercepts pointer events`. This is not a slop behaviour, but it cost A and D a debugging round each in pages built the way slop's examples build them. The troubleshooting table now has the fix, `[hidden] { display: none !important; }`.

### 9.6 The instructions file nobody reads

The reading-order evidence argued for one change above the others: tell an agent, before it starts, where the documentation is. The repository has an agent-instructions file, `AGENT.md`, and I added one line to it: the help pages live in `pkg/doc`, and an agent building an app should read `slop help building-an-app-playbook` first.

While writing this report I reread the experiment's design document, which records that Pi loads `AGENTS.md` and `CLAUDE.md`, not `AGENT.md`. Codex loads `AGENTS.md`; Claude Code loads `CLAUDE.md`. The repository has neither. The new line therefore reaches an agent only if the agent opens `AGENT.md` on its own, which none of the four did. The ticket's results now record this fix as not done. Making it effective means adding an `AGENTS.md` or a `CLAUDE.md`, which changes what every agent session in the repository loads, so it is left to the repository's owner.

This is the same class of error as the agents' unverified claims in chapter 8.3: a change whose effect was assumed rather than checked. The check was available in the experiment's own design document.

### 9.7 What remains

The largest measured cost that no change addresses is the browser test. A spent about forty minutes across three apps writing and rewriting a Playwright driver: signing a person in on the live host, finding the app's iframe on the sandbox origin, keeping selectors valid across live re-renders. C spent about half of its end-to-end testing time on server lifecycle, scripted login and sign-in redirects. Each agent built its own driver. A small kit in the repository (a pinned Playwright dependency, a helper that opens an app and returns its frame, a run script with the server, login and invite steps) was proposed in SLOP3-031 and is now the highest-value open item.

---

## 10. The harness's own failures

B's third turn ran five hours past its 150-minute limit. When the limit passed, the launcher sent `SIGTERM` to the `bwrap` process it had started. `bwrap` did not exit, and the agent inside continued until it finished on its own. The sandbox was started with `--die-with-parent`, which ends the sandboxed processes when `bwrap`'s parent dies, but the parent, the launcher, was alive and waiting. Why `bwrap` ignored the signal was not investigated. The launcher now sends `SIGKILL` ten seconds after `SIGTERM`; when `bwrap` dies, `--die-with-parent` ends everything inside it. The fourth turn ran with the fix and a 45-minute limit, which no agent approached (one to six minutes each), so the fix has not yet been exercised by a turn that reached its limit.

The fourth turn needed a new launcher option, `--extra N NAME FILE --minutes M`, which runs one more turn in the same session with a given message. The messages were generated from the hidden results by a script, so that each agent received exactly its own failing subtests with the test's output and nothing else.

---

## 11. What to reuse

**A proven hidden suite is worth its cost.** Writing the suite from the briefs before any implementation, and proving it against reference apps and sixty single-defect variants, meant that a failure could be read as the app's failure, not the test's. The variant list doubles as a list of the plausible ways to half-implement a rule, which is useful when writing the documentation for that rule.

**Rotate the order of tasks.** Without the Latin square, the drop in cost from the first app to the third could have been a property of the apps.

**Ask the agent to diagnose its own failures, with the failing inputs, in its own session.** The fourth turn cost one to six minutes per agent. It confirmed the failing agent's faults at the line level, separated documentation causes from its own mistakes, and surfaced a false claim from an earlier turn. Without it, attributing B's failures to the documentation or to the model would have been guesswork.

**Treat friction logs as a list of places to check.** They are the most detailed record of where documentation costs time, and they contain confident statements about the platform that are false. Every statement that leads to a documentation change should be checked in the code first; in this study one of three checked claims about behaviour was contradicted.

**Fix the first app's learning.** Most of a session's cost is in its first task. The pages that every agent read (the chat app, the capability pages, the test harness) are where a documentation fix pays back in every session; app-specific advice pays back once.

**Check how a fix is delivered.** An instruction in a file that the agent framework does not load is not an instruction. The name of the instructions file differs between frameworks (`AGENTS.md` for Codex and Pi, `CLAUDE.md` for Claude Code and Pi), and a repository that wants every agent to see a pointer needs one of those names.

**Measure with tools, verify by reading.** The query verbs found the reading order, the token cost and the per-turn shape in seconds, and missed two things that mattered (the `go run` form of `slop help`, a self-killing `pkill`). Both were found by reading.

---

## 12. Where things are

- Ticket and results: `/home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-031--building-slop-apps-a-playbook-and-platform-improvements-from-the-chat-app-build/`
  - design doc 02, section 13: the results, the friction table and the corrections ledger
  - design doc 01, section 5.2: the effect of this experiment on the ranked improvements
  - `results/hidden/<L>/`: the hidden suite's output per agent; `results/turn4/`: the fourth-turn reports
  - `scripts/07-eval-harness/`: `box.sh`, `net.mjs`, `launch.mjs`
  - `scripts/10-hidden/`: the suite, the reference apps, `prove.sh` and its output
  - `scripts/11-friction/`: the conversion and docmetrics run, and the session readers
  - `reference/01-diary.md`: steps 6 to 8
- The agents' work: branches `eval/slop3-032-{A,B,C,D}` in the main repository, each with its own ticket and diary under `ttmp/2026/12/01/SLOP3-032-<L>…/`
- The documentation changes: commit `165e0da5` on PR #63 (`task/slop3-030-chat-app`), which also carries the playbook's publication (`78a354ef`)

## Related notes

- [[PROJECT REPORT - slop v3 - Ten Agents Design the Same Feature - Design Policies, Blind Judges and Over-Engineering - A Technical Deep Dive]]: the design experiment run the same day, which produced the design for `use('agent')` in actors (SLOP3-033), the feature that would remove the page-only limitation of chapter 9.3
